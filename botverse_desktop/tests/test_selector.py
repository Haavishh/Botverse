"""Unit tests for Botverse zero-latency Complexity & Tool Selector and tiered routing."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import brain
from db import BotverseDB
import knowledge
import selector


class SelectorClassifierTests(unittest.TestCase):
    def test_tier0_trivial_greetings_zero_tools_and_minimal_prompt(self) -> None:
        all_tools = ["files", "web_search", "python_eval", "terminal", "memory", "delegate"]
        for greeting in ("hi", "bro", "yo bro", "thanks!", "Good morning team"):
            decision = selector.classify_request(greeting, role="Specialist", available_tools=all_tools)
            self.assertEqual(decision["tier"], selector.TIER_TRIVIAL)
            self.assertEqual(decision["selected_tier"], "trivial")
            self.assertEqual(decision["tier_number"], 0)
            self.assertEqual(decision["recommended_model"], selector.MODEL_HYDROGEN)
            self.assertIn(selector.MODEL_FLASH_LITE, decision["fallback_models"])
            self.assertTrue(decision["minimal_system_prompt"])
            self.assertEqual(decision["active_tools"], [])
            self.assertEqual(decision["active_tools_summary"], "0 tools")
            self.assertEqual(set(decision["pruned_tools"]), set(all_tools))

    def test_tier0_simple_single_sentence_lookup(self) -> None:
        all_tools = ["files", "web_search", "terminal", "memory"]
        decision = selector.classify_request("What does HTTP 429 mean?", role="Specialist", available_tools=all_tools)
        self.assertEqual(decision["tier"], selector.TIER_TRIVIAL)
        self.assertEqual(decision["selected_tier"], "trivial")
        self.assertTrue(decision["minimal_system_prompt"])
        self.assertEqual(decision["active_tools"], [])

    def test_safe_local_ast_math_evaluates_safely_and_rejects_exploits(self) -> None:
        self.assertEqual(selector.evaluate_safe_local_math("2 + 2"), "4")
        self.assertEqual(selector.evaluate_safe_local_math("sqrt(144) * 3"), "36")
        self.assertEqual(selector.evaluate_safe_local_math("what is (15 + 5) / 4?"), "5")
        self.assertEqual(selector.evaluate_safe_local_math("2 ^ 10"), "1024")

        # Unsafe calls / attribute access / prose must never evaluate
        self.assertIsNone(selector.evaluate_safe_local_math("__import__('os').system('id')"))
        self.assertIsNone(selector.evaluate_safe_local_math("open('/etc/passwd').read()"))
        self.assertIsNone(selector.evaluate_safe_local_math("(1).__class__.__mro__"))
        self.assertIsNone(selector.evaluate_safe_local_math("10 / 0"))
        self.assertIsNone(selector.evaluate_safe_local_math("hi bro"))

        # With local_fast_answer=True, pure arithmetic populates local_answer and zero tools
        d = selector.classify_request(
            "6 * 7",
            role="Specialist",
            available_tools=["files", "python_eval"],
            local_fast_answer=True,
        )
        self.assertEqual(d["selected_tier"], "trivial")
        self.assertTrue(d["local_handled"])
        self.assertEqual(d["local_answer"], "42")
        self.assertEqual(d["active_tools"], [])

    def test_tier1_tool_schema_pruning(self) -> None:
        all_tools = ["files", "web_search", "fetch_url", "browser", "python_eval", "terminal", "memory", "delegate"]

        d_file = selector.classify_request("Fix the typo in src/App.tsx please", role="Specialist", available_tools=all_tools)
        self.assertEqual(d_file["tier"], selector.TIER_STANDARD)
        self.assertEqual(d_file["selected_tier"], "standard")
        self.assertEqual(d_file["recommended_model"], selector.MODEL_HYDROGEN)
        self.assertFalse(d_file["minimal_system_prompt"])
        self.assertIn("files", d_file["active_tools"])
        self.assertNotIn("web_search", d_file["active_tools"])
        self.assertNotIn("terminal", d_file["active_tools"])
        self.assertNotIn("browser", d_file["active_tools"])

        d_web = selector.classify_request("Look up latest Node.js LTS release version online", role="Specialist", available_tools=all_tools)
        self.assertEqual(d_web["selected_tier"], "standard")
        self.assertIn("web_search", d_web["active_tools"])
        self.assertNotIn("files", d_web["active_tools"])
        self.assertNotIn("terminal", d_web["active_tools"])

    def test_tier2_deep_reasoning_and_leader_vs_worker_escalation(self) -> None:
        all_tools = ["files", "web_search", "terminal", "memory", "delegate"]

        # Leader planning / team work turn -> Tier 2 Neon
        leader_d = selector.classify_request(
            "Coordinate the release pipeline across packaging scripts",
            role="Leader",
            available_tools=all_tools,
            team_work=True,
        )
        self.assertEqual(leader_d["tier"], selector.TIER_DEEP)
        self.assertEqual(leader_d["selected_tier"], "deep")
        self.assertEqual(leader_d["recommended_model"], selector.MODEL_NEON)
        self.assertEqual(leader_d["fallback_models"][0], selector.MODEL_CARBON)
        self.assertEqual(leader_d["active_tools"], all_tools)

        # Worker / Helper turn without deep keywords -> Tier 1 Hydrogen
        worker_d = selector.classify_request(
            "Update the README changelog note in README.md",
            role="Specialist",
            available_tools=all_tools,
            team_work=True,
        )
        self.assertEqual(worker_d["selected_tier"], "standard")
        self.assertEqual(worker_d["recommended_model"], selector.MODEL_HYDROGEN)
        self.assertIn("files", worker_d["active_tools"])

        # Worker hitting a multi-file refactor / architecture / security / >80-word prompt escalates to Tier 2 Neon
        complex_worker_d = selector.classify_request(
            "Refactor authentication middleware across multiple files and audit CSRF & SQL injection risks:\n```ts\nexport function auth() {}\n```",
            role="Specialist",
            available_tools=all_tools,
        )
        self.assertEqual(complex_worker_d["selected_tier"], "deep")
        self.assertEqual(complex_worker_d["recommended_model"], selector.MODEL_NEON)

    def test_synchronous_sub_millisecond_latency(self) -> None:
        all_tools = ["files", "web_search", "fetch_url", "browser", "python_eval", "terminal", "memory", "delegate"]
        sample_prompts = [
            "yo",
            "sqrt(144) + 8",
            "Edit src/App.tsx to fix button alignment",
            "Look up latest Vite release notes online",
            "Refactor the database layer across server/db.ts and botverse_desktop/db.py for concurrency safety",
        ]
        # Warm regex caches once, then verify average latency < 1ms
        selector.classify_request("warmup", role="Specialist", available_tools=all_tools)
        t0 = time.perf_counter()
        iterations = 200
        for i in range(iterations):
            selector.classify_request(sample_prompts[i % len(sample_prompts)], role="Specialist", available_tools=all_tools)
        avg_ms = ((time.perf_counter() - t0) * 1000.0) / iterations
        self.assertLess(avg_ms, 1.0)


class SelectorPipelineIntegrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.base = Path(self._tmp.name)
        os.environ["BOTVERSE_CONFIG_DIR"] = str(self.base / "config")
        os.environ["BOTVERSE_WORKSPACE_DIR"] = str(self.base / "workspace")
        self.db = BotverseDB(self.base / "config" / "memory.db")
        self.project = self.db.list_projects()[0]

    def tearDown(self) -> None:
        self.db.close()
        knowledge.close()
        os.environ.pop("BOTVERSE_CONFIG_DIR", None)
        os.environ.pop("BOTVERSE_WORKSPACE_DIR", None)
        self._tmp.cleanup()

    def test_local_fast_answer_skips_api_and_persists_metadata(self) -> None:
        self.db.update_settings({"local_fast_answer": True})
        bot = self.db.create_bot(
            {
                "project_id": self.project["id"],
                "name": "FastMathBot",
                "model_override": "Auto (Smart Tiered)",
                "tools": ["files", "python_eval", "terminal", "memory"],
            }
        )
        # Normalizing "Auto (Smart Tiered)" -> "" and provider_id -> None
        self.assertEqual(bot["model_override"], "")
        self.assertIsNone(bot["provider_id"])

        chat = self.db.get_or_create_chat(int(bot["id"]), int(self.project["id"]))
        with patch.object(brain, "_http_request", side_effect=AssertionError("API must not be called for local AST math")):
            res = brain.handle_chat_turn(
                db=self.db,
                chat_id=int(chat["id"]),
                active_bot_id=int(bot["id"]),
                project_id=int(self.project["id"]),
                prompt="6 * 7",
                allow_background=False,
            )

        msg = res["assistantMessage"]
        self.assertEqual(msg["content"], "42")
        self.assertEqual(msg["selected_tier"], "trivial")
        self.assertEqual(msg["active_tools"], [])
        self.assertEqual(msg["routed_model"], "local-ast")
        self.assertIn("Local AST", msg["model_trace"])

    def test_manual_override_keeps_pinned_model_while_pruning_tools(self) -> None:
        gemini_pro = next(p for p in self.db.list_providers() if p["model_id"] == "gemini-4-hydrogen")
        self.db.update_provider(gemini_pro["id"], {"api_key": "AIzaSy-test-key-123"})
        self.db.update_settings({"strict_free_only": False})

        bot = self.db.create_bot(
            {
                "project_id": self.project["id"],
                "name": "PinnedWorker",
                "role_tier": "Specialist",
                "provider_id": gemini_pro["id"],
                "model_override": "gemini-2.5-pro",
                "tools": ["files", "web_search", "terminal", "memory", "python_eval"],
            }
        )
        chat = self.db.get_or_create_chat(int(bot["id"]), int(self.project["id"]))

        captured_urls: list[str] = []
        captured_payloads: list[dict] = []

        def fake_http(method: str, url: str, headers: dict, json_body: dict | None = None, timeout: float = 35.0):
            captured_urls.append(url)
            captured_payloads.append(json_body or {})
            return (
                200,
                json.dumps(
                    {
                        "candidates": [
                            {"content": {"parts": [{"text": "Updated App.tsx cleanly."}]}}
                        ]
                    }
                ),
            )

        with patch.object(brain, "_http_request", side_effect=fake_http):
            res = brain.handle_chat_turn(
                db=self.db,
                chat_id=int(chat["id"]),
                active_bot_id=int(bot["id"]),
                project_id=int(self.project["id"]),
                prompt="Edit src/App.tsx to fix padding",
                allow_background=False,
            )

        self.assertEqual(len(captured_urls), 1)
        # Explicit pinned model_override was honored
        self.assertIn("gemini-2.5-pro", captured_urls[0])
        # Unused tool schemas were pruned from tool declarations sent to Gemini
        decls = captured_payloads[0].get("tools", [{}])[0].get("functionDeclarations", [])
        decl_names = [d["name"] for d in decls]
        self.assertIn("read_workspace_file", decl_names)
        self.assertNotIn("run_terminal_command", decl_names)
        self.assertNotIn("save_memory", decl_names)

        msg = res["assistantMessage"]
        self.assertEqual(msg["selected_tier"], "standard")
        self.assertEqual(msg["active_tools"], ["files"])
        self.assertEqual(msg["routed_model"], "gemini-2.5-pro")

    def test_auto_tiered_leader_vs_worker_and_429_fallback(self) -> None:
        # Configure Gemini key across Hydrogen / Neon / Carbon + strict_free_only=False so Neon is eligible
        for prov in self.db.list_providers():
            if prov["provider_type"] == "gemini":
                self.db.update_provider(prov["id"], {"api_key": "AIzaSy-test-key-999"})
        self.db.update_settings({"strict_free_only": False})

        leader = self.db.create_bot(
            {
                "project_id": self.project["id"],
                "name": "LeaderBot",
                "role_tier": "Leader",
                "tools": ["files", "delegate", "terminal"],
            }
        )
        worker = self.db.create_bot(
            {
                "project_id": self.project["id"],
                "name": "WorkerBot",
                "role_tier": "Specialist",
                "tools": ["files", "terminal", "memory"],
            }
        )
        leader_chat = self.db.get_or_create_chat(int(leader["id"]), int(self.project["id"]))
        worker_chat = self.db.get_or_create_chat(int(worker["id"]), int(self.project["id"]))

        called_urls: list[str] = []

        def fake_http_with_429(method: str, url: str, headers: dict, json_body: dict | None = None, timeout: float = 35.0):
            called_urls.append(url)
            if "gemini-4-neon" in url:
                return 429, json.dumps({"error": {"message": "Quota exceeded"}})
            return (
                200,
                json.dumps(
                    {
                        "candidates": [
                            {"content": {"parts": [{"text": "Done cleanly."}]}}
                        ]
                    }
                ),
            )

        with patch.object(brain, "_http_request", side_effect=fake_http_with_429):
            # 1. Leader planning turn tries Neon first, hits 429, transparently falls back to next configured Gemini provider
            leader_res = brain.handle_chat_turn(
                db=self.db,
                chat_id=int(leader_chat["id"]),
                active_bot_id=int(leader["id"]),
                project_id=int(self.project["id"]),
                prompt="Plan and architect the desktop packaging workflow across Linux and Windows",
                allow_background=False,
            )
            self.assertTrue(any("gemini-4-neon" in u for u in called_urls))
            self.assertEqual(leader_res["assistantMessage"]["selected_tier"], "deep")
            self.assertTrue(leader_res["assistantMessage"]["routed_model"])
            self.assertNotEqual(leader_res["assistantMessage"]["routed_model"], "gemini-4-neon")

            # 2. Worker normal coding edit routes to gemini-4-hydrogen directly
            called_urls.clear()
            worker_res = brain.handle_chat_turn(
                db=self.db,
                chat_id=int(worker_chat["id"]),
                active_bot_id=int(worker["id"]),
                project_id=int(self.project["id"]),
                prompt="Update helper.py comments",
                allow_background=False,
            )
            self.assertTrue(any("gemini-4-hydrogen" in u for u in called_urls))
            self.assertEqual(worker_res["assistantMessage"]["selected_tier"], "standard")
            self.assertEqual(worker_res["assistantMessage"]["routed_model"], "gemini-4-hydrogen")
            self.assertEqual(worker_res["assistantMessage"]["active_tools"], ["files"])


if __name__ == "__main__":
    unittest.main()
