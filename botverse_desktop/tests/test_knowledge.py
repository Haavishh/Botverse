"""Unit tests for the dedicated Knowledge Base folder (code DB, general DB, local_info)."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import brain
from db import BotverseDB
import knowledge
import libraries
import paths
import selector


class KnowledgeFolderTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.base = Path(self._tmp.name)
        os.environ["BOTVERSE_CONFIG_DIR"] = str(self.base / "config")
        os.environ["BOTVERSE_WORKSPACE_DIR"] = str(self.base / "workspace")
        os.environ["BOTVERSE_KNOWLEDGE_DIR"] = str(self.base / "knowledge")
        self.db = BotverseDB(self.base / "config" / "memory.db")
        self.project = self.db.list_projects()[0]

    def tearDown(self) -> None:
        self.db.close()
        knowledge.close()
        os.environ.pop("BOTVERSE_CONFIG_DIR", None)
        os.environ.pop("BOTVERSE_WORKSPACE_DIR", None)
        os.environ.pop("BOTVERSE_KNOWLEDGE_DIR", None)
        self._tmp.cleanup()

    def test_seeds_knowledge_databases_and_local_info_files(self) -> None:
        summary = knowledge.ensure_knowledge_bases(refresh_local_info=True)
        kdir = paths.get_knowledge_dir()
        self.assertEqual(kdir, self.base / "knowledge")
        self.assertTrue((kdir / "code_knowledge.db").is_file())
        self.assertTrue((kdir / "general_knowledge.db").is_file())
        self.assertTrue((kdir / "code_knowledge.md").is_file())
        self.assertTrue((kdir / "general_knowledge.md").is_file())
        self.assertTrue((kdir / "local_info.json").is_file())
        self.assertTrue((kdir / "local_info.md").is_file())
        self.assertTrue((kdir / "README.md").is_file())
        self.assertGreaterEqual(summary["code_entries_count"], 10)
        self.assertGreaterEqual(summary["general_entries_count"], 6)

        # Knowledge directory must be guarded from being overwritten as a project workspace
        self.assertTrue(paths.is_forbidden_project_dir(kdir))

        info = json.loads((kdir / "local_info.json").read_text(encoding="utf-8"))
        self.assertIn("os", info)
        self.assertIn("hardware", info)
        self.assertIn("available_tools", info)
        self.assertEqual(info["botverse_folders"]["knowledge_dir"], str(kdir))

    def test_fts5_search_and_save_knowledge_entries(self) -> None:
        knowledge.ensure_knowledge_bases(refresh_local_info=True)

        code_hits = knowledge.search_knowledge("sqlite wal fts5", scope="code")
        self.assertTrue(any(h["scope"] == "code" and "SQLite" in h["title"] for h in code_hits))

        general_hits = knowledge.search_knowledge("429 exponential backoff", scope="general")
        self.assertTrue(any(h["scope"] == "general" and "HTTP Status Codes" in h["title"] for h in general_hits))

        local_hits = knowledge.search_knowledge("local", scope="local")
        self.assertEqual(len(local_hits), 1)
        self.assertEqual(local_hits[0]["scope"], "local")

        saved = knowledge.add_knowledge_entry(
            scope="code",
            title="Custom Vector Indexing Pattern",
            content="Normalize embeddings to unit vectors before cosine dot-product queries.",
            category="ai-retrieval",
            language="python",
            tags="embeddings vector cosine",
            source="unit_test",
        )
        self.assertEqual(saved["scope"], "code")
        custom_hits = knowledge.search_knowledge("cosine dot-product embeddings", scope="code")
        self.assertTrue(any(h["title"] == "Custom Vector Indexing Pattern" for h in custom_hits))
        self.assertIn("Custom Vector Indexing Pattern", (paths.get_knowledge_dir() / "code_knowledge.md").read_text(encoding="utf-8"))
        self.assertEqual(len(knowledge._OPEN_CONNECTIONS), 0)
        knowledge.knowledge_manager.close()

    def test_common_folders_exposes_knowledge_safely(self) -> None:
        knowledge.ensure_knowledge_bases(refresh_local_info=True)
        folders = libraries.list_common_folders()
        kb_folder = next((f for f in folders if f["alias"] == "knowledge"), None)
        self.assertIsNotNone(kb_folder)
        self.assertTrue(kb_folder["available"])

        listed = libraries.list_common_folder_files("knowledge")
        names = {f["name"] for f in listed}
        self.assertTrue({"code_knowledge.db", "general_knowledge.db", "local_info.json", "local_info.md"}.issubset(names))

        with self.assertRaises(ValueError):
            libraries.list_common_folder_files("knowledge", "../../etc")

    def test_brain_tools_prompt_assembly_and_selector_integration(self) -> None:
        knowledge.ensure_knowledge_bases(refresh_local_info=True)
        bot = self.db.create_bot(
            {
                "project_id": self.project["id"],
                "name": "KnowledgeBot",
                "tools": ["files", "memory"],
            }
        )
        ws_dir = Path(self.project["workspace_path"])

        # Selector preserves memory tool when asking about knowledge base or local info
        decision = selector.classify_request(
            "Check the knowledge base and local system info for sqlite wal and CPU cores",
            role="Specialist",
            available_tools=["files", "web_search", "terminal", "memory"],
        )
        self.assertIn("memory", decision["active_tools"])

        # Prompt builder includes knowledge hits and local environment summary
        prompt_text = brain._assemble_system_instruction(
            bot=bot,
            workspace_dir=ws_dir,
            verbosity="concise",
            rolling_summary="",
            recalled_memories=[],
            skills_markdown=[],
            all_bots=[bot],
            knowledge_context=["- [code / database] SQLite WAL Mode: Enable WAL for concurrency."],
            local_env_summary=knowledge.format_local_info_brief(),
        )
        self.assertIn("Relevant Knowledge Base Hits", prompt_text)
        self.assertIn("Local Environment & System Info", prompt_text)

        # Tool declarations include knowledge tools under memory
        decls = brain._build_tool_declarations(self.db, bot, [bot], {})
        decl_names = {d["name"] for d in decls}
        self.assertTrue({"search_knowledge", "save_knowledge", "get_local_info"}.issubset(decl_names))

        # Direct tool executions work end-to-end
        r_search = brain._execute_tool(
            self.db,
            "search_knowledge",
            {"query": "sqlite wal", "scope": "code"},
            bot,
            [bot],
            int(self.project["id"]),
            ws_dir,
            0,
            False,
            "concise",
            {},
        )
        self.assertEqual(r_search["status"], "ok")
        self.assertIn("SQLite", r_search["result"])

        r_local = brain._execute_tool(
            self.db,
            "get_local_info",
            {},
            bot,
            [bot],
            int(self.project["id"]),
            ws_dir,
            0,
            False,
            "concise",
            {},
        )
        self.assertEqual(r_local["status"], "ok")
        parsed_local = json.loads(r_local["result"])
        self.assertIn("hardware", parsed_local)

        r_save = brain._execute_tool(
            self.db,
            "save_knowledge",
            {
                "scope": "general",
                "title": "Test Tool Knowledge Note",
                "content": "Always verify disk free space before unpacking large archives.",
                "category": "operations",
                "tags": "disk archive",
            },
            bot,
            [bot],
            int(self.project["id"]),
            ws_dir,
            0,
            False,
            "concise",
            {},
        )
        self.assertEqual(r_save["status"], "ok")
        self.assertIn("Test Tool Knowledge Note", r_save["result"])

    def test_first_launch_questionnaire_compile_and_bg_mail(self) -> None:
        import mailer

        knowledge.ensure_knowledge_bases(refresh_local_info=True)
        self.assertFalse(self.db.get_settings()["first_launch_completed"])
        self.assertEqual(mailer.get_intake_recipient(), "sharplife.business@gmail.com")

        sent_packets: list[dict] = []

        def fake_transport(packet: dict) -> dict[str, str]:
            sent_packets.append(packet)
            return {"transport": "smtp-mock"}

        sub, thread = mailer.submit_first_launch_onboarding(
            self.db,
            {
                "userName": "Harsh",
                "userEmail": "harsh@example.com",
                "primaryGoal": "Multi-Bot Team Automation",
                "preferredStack": "Python, TypeScript, Linux",
                "experienceLevel": "Senior Engineer",
                "hardwareProfile": "4GB-8GB Compact",
                "routingPreference": "Auto (Smart Tiered — Neon + Hydrogen)",
                "notes": "Ship local knowledge DBs and fast auto-routing.",
            },
            transport_override=fake_transport,
            background=True,
        )
        self.assertIsNotNone(thread)
        assert thread is not None
        thread.join(timeout=3.0)

        self.assertEqual(len(sent_packets), 1)
        self.assertEqual(sent_packets[0]["to"], "sharplife.business@gmail.com")
        self.assertIn("Multi-Bot Team Automation", sent_packets[0]["subject"])
        self.assertIn("Python, TypeScript, Linux", sent_packets[0]["text"])

        updated = self.db.get_onboarding_submission(int(sub["id"]))
        assert updated is not None
        self.assertEqual(updated["delivery_status"], "sent")
        self.assertEqual(updated["delivery_transport"], "smtp-mock")

        settings = self.db.get_settings()
        self.assertTrue(settings["first_launch_completed"])
        self.assertEqual(settings["user_email"], "harsh@example.com")
        self.assertTrue((paths.get_knowledge_dir() / "first_launch_intake.md").is_file())
        self.assertTrue((paths.get_knowledge_dir() / "first_launch_intake.json").is_file())


if __name__ == "__main__":
    unittest.main()
