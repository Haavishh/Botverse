"""Unit tests for Botverse native Python backend (paths, SQLite WAL/FTS5, sandbox, AST, routing)."""

from __future__ import annotations

import base64
import io
import json
import os
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import app as desktop_app
import brain
import browser
from db import BotverseDB
import paths
import plugins


class BotverseNativeBackendTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.base = Path(self._tmp.name)
        os.environ["BOTVERSE_CONFIG_DIR"] = str(self.base / "config")
        os.environ["BOTVERSE_WORKSPACE_DIR"] = str(self.base / "workspace")
        self.db = BotverseDB(self.base / "config" / "memory.db")

    def tearDown(self) -> None:
        self.db.close()
        os.environ.pop("BOTVERSE_CONFIG_DIR", None)
        os.environ.pop("BOTVERSE_WORKSPACE_DIR", None)
        self._tmp.cleanup()

    def test_blank_slate_defaults_and_wal_mode(self) -> None:
        self.assertEqual(len(self.db.list_bots()), 0)
        projects = self.db.list_projects()
        self.assertEqual(len(projects), 1)
        self.assertEqual(projects[0]["name"], "Default")
        providers = self.db.list_providers()
        model_ids = [p["model_id"] for p in providers]
        labels = [p["label"] for p in providers]
        self.assertIn("gemini-4-hydrogen", model_ids)
        self.assertIn("gemini-3.1-flash-lite", model_ids)
        self.assertIn("gemini-4-neon", model_ids)
        self.assertIn("Gemini Hydrogen", labels)
        self.assertIn("Gemini Flash-Lite", labels)
        self.assertIn("Gemini Neon", labels)
        self.assertIn("OpenRouter Auto", labels)
        self.assertIn("Nemotron 3 Ultra 550B", labels)
        self.assertIn("Nemotron 3.5 Lightning", labels)
        self.assertIn("Recursive Flint v1.0", labels)
        for p in providers:
            self.assertNotIn("(Free)", p["label"])
            self.assertNotIn("(Pro Tier)", p["label"])
            self.assertEqual(p["max_tokens"], 0)
        updated = self.db.update_provider(providers[0]["id"], {"max_tokens": 2048})
        self.assertIsNotNone(updated)
        self.assertEqual(updated["max_tokens"], 2048)
        self.assertEqual(self.db.get_settings()["max_output_tokens"], 0)
        saved_settings = self.db.update_settings({"max_output_tokens": 4096})
        self.assertEqual(saved_settings["max_output_tokens"], 4096)
        self.assertEqual(self.db.get_settings()["max_output_tokens"], 4096)
        self.assertEqual(paths.get_config_dir().resolve(), (self.base / "config").resolve())
        self.assertEqual(paths.get_workspaces_root().resolve(), (self.base / "workspace").resolve())
        mode = self.db.conn.execute("PRAGMA journal_mode;").fetchone()[0]
        self.assertEqual(str(mode).lower(), "wal")

    def test_strict_free_only_persists_across_restart(self) -> None:
        self.db.update_settings({"strict_free_only": True})
        self.assertTrue(self.db.get_settings()["strict_free_only"])
        db_file = self.db.db_path
        self.db.close()
        self.db = BotverseDB(db_file)
        self.assertTrue(self.db.get_settings()["strict_free_only"])

    def test_linux_webkit_gpu_workaround_sets_env_flags(self) -> None:
        prev_comp = os.environ.pop("WEBKIT_DISABLE_COMPOSITING_MODE", None)
        prev_dma = os.environ.pop("WEBKIT_DISABLE_DMABUF_RENDERER", None)
        try:
            with patch.object(desktop_app.platform, "system", return_value="Linux"):
                desktop_app._configure_linux_webview_env()
                self.assertEqual(os.environ.get("WEBKIT_DISABLE_COMPOSITING_MODE"), "1")
                self.assertEqual(os.environ.get("WEBKIT_DISABLE_DMABUF_RENDERER"), "1")
        finally:
            if prev_comp is None:
                os.environ.pop("WEBKIT_DISABLE_COMPOSITING_MODE", None)
            else:
                os.environ["WEBKIT_DISABLE_COMPOSITING_MODE"] = prev_comp
            if prev_dma is None:
                os.environ.pop("WEBKIT_DISABLE_DMABUF_RENDERER", None)
            else:
                os.environ["WEBKIT_DISABLE_DMABUF_RENDERER"] = prev_dma

    def test_fts5_memory_and_online_backup(self) -> None:
        self.db.add_memory("Use GTK3 WebKit2GTK backend on Debian XFCE", "architecture")
        self.db.add_memory("Target 85MB to 120MB total RAM budget", "performance")
        hits = self.db.search_memories_fts("Debian WebKit2GTK")
        self.assertEqual(len(hits), 1)
        self.assertIn("GTK3", hits[0]["fact"])
        backup_info = self.db.create_backup()
        self.assertTrue(Path(backup_info["path"]).exists())
        self.assertGreater(backup_info["bytes"], 0)

    def test_sandbox_blocks_traversal_and_unsafe_commands(self) -> None:
        ws = paths.ensure_project_workspace("DemoApp")
        plugins.write_workspace_file(ws, "notes/plan.txt", "line one\nline two\n")
        self.assertIn("line one", plugins.read_workspace_file(ws, "notes/plan.txt"))
        with self.assertRaises(ValueError):
            paths.resolve_sandboxed_path(ws, "../../etc/passwd")
        blocked = plugins.run_allowlisted_terminal(ws, "rm -rf /")
        self.assertIn("not permitted", blocked)
        ok_ls = plugins.run_allowlisted_terminal(ws, "ls")
        self.assertIn("notes", ok_ls)
        ok_grep = plugins.run_allowlisted_terminal(ws, "grep two notes/plan.txt")
        self.assertIn("line two", ok_grep)

    def test_ast_python_evaluator_security(self) -> None:
        self.assertEqual(plugins.evaluate_python_ast("round(sqrt(144) + mean([10, 20, 30]), 2)"), "32.0")
        with self.assertRaises(ValueError):
            plugins.evaluate_python_ast("__import__('os').system('id')")
        with self.assertRaises(ValueError):
            plugins.evaluate_python_ast("().__class__.__bases__")
        with self.assertRaises(ValueError):
            plugins.evaluate_python_ast("open('/etc/passwd')")

    def test_ssrf_url_guard(self) -> None:
        self.assertEqual(plugins.validate_public_url("https://example.com/docs"), "https://example.com/docs")
        for bad in ("http://127.0.0.1:8080", "http://localhost/admin", "http://169.254.169.254/latest", "file:///etc/passwd"):
            with self.assertRaises(ValueError):
                plugins.validate_public_url(bad)

    def test_routing_failover_subagent_and_mention(self) -> None:
        bots = [
            {"id": 1, "name": "Architect", "provider_id": None},
            {"id": 2, "name": "Writer", "provider_id": None},
        ]
        m = brain.parse_mention_target("@Writer Draft a release summary", bots)
        self.assertIsNotNone(m["target_bot"])
        self.assertEqual(m["target_bot"]["name"], "Writer")
        self.assertEqual(m["cleaned_prompt"], "Draft a release summary")

        # Zero host keys used by default even if GEMINI_API_KEY exists in os.environ
        os.environ["GEMINI_API_KEY"] = "host-secret-must-not-be-used"
        try:
            initial_providers = self.db.list_providers()
            self.assertTrue(all(not p["configured_on_server"] for p in initial_providers))
            none_sel = brain.select_eligible_provider(initial_providers, None, strict_free_only=True)
            self.assertIsNone(none_sel["provider"])
            self.assertIn("No API key configured", none_sel["reason"])
        finally:
            os.environ.pop("GEMINI_API_KEY", None)

        # Manually save user-provided API keys on free Gemini profiles
        for p in self.db.list_providers():
            if p["provider_type"] == "gemini":
                updated = self.db.update_provider(p["id"], {"api_key": "AIzaUserOwnKey1234"})
                self.assertTrue(updated["configured_on_server"])
                self.assertEqual(updated["key_hint"], "••••1234")

        providers = self.db.list_providers()
        # Subagent prefers gemini-3.1-flash-lite
        sub_sel = brain.select_eligible_provider(providers, None, strict_free_only=True, prefer_fast_subagent=True)
        self.assertEqual(sub_sel["provider"]["model_id"], "gemini-3.1-flash-lite")

        # Strict Free-Only blocks paid Neon (id=3)
        paid = next(p for p in providers if not p["is_free"])
        free_sel = brain.select_eligible_provider([paid], paid["id"], strict_free_only=True)
        self.assertIsNone(free_sel["provider"])
        self.assertTrue(brain.needs_rolling_compaction(15, 0))
        self.assertFalse(brain.needs_rolling_compaction(10, 0))

    def test_provider_autodetect(self) -> None:
        self.assertEqual(brain.detect_provider_config("gsk_123456")["model_id"], "llama-3.3-70b-versatile")
        self.assertEqual(brain.detect_provider_config("sk-or-v1-test")["model_id"], "openrouter/free")
        self.assertEqual(brain.detect_provider_config("http://127.0.0.1:11434/v1")["provider_type"], "local")
        self.assertEqual(brain.detect_provider_config("AIzaSyTest")["model_id"], "gemini-4-hydrogen")
        preset_ids = [p["model_id"] for p in brain.OPENROUTER_FREE_PRESETS]
        preset_labels = [p["label"] for p in brain.OPENROUTER_FREE_PRESETS]
        self.assertEqual(
            preset_ids,
            [
                "openrouter/free",
                "nvidia/nemotron-3-ultra-550b-a55b:free",
                "nvidia/nemotron-3.5-lightning:free",
                "recursive/flint-v1.0:free",
            ],
        )
        self.assertEqual(
            preset_labels,
            [
                "OpenRouter Auto",
                "Nemotron 3 Ultra 550B",
                "Nemotron 3.5 Lightning",
                "Recursive Flint v1.0",
            ],
        )

    def test_openai_tool_schema_conversion_uses_lowercase_json_schema_types(self) -> None:
        bot = self.db.create_bot(
            {
                "name": "SchemaBot",
                "tools": ["files", "python_eval", "memory", "terminal"],
            }
        )
        decls = brain._build_tool_declarations(self.db, bot, [bot], {})
        converted = brain._to_openai_tools(decls)
        self.assertGreaterEqual(len(converted), 6)
        write_tool = next(t for t in converted if t["function"]["name"] == "write_workspace_file")
        self.assertEqual(write_tool["type"], "function")
        self.assertEqual(write_tool["function"]["parameters"]["type"], "object")
        self.assertEqual(write_tool["function"]["parameters"]["properties"]["path"]["type"], "string")
        self.assertEqual(write_tool["function"]["parameters"]["properties"]["content"]["type"], "string")
        self.assertEqual(write_tool["function"]["parameters"]["required"], ["path", "content"])

    def test_openrouter_tool_calling_loop_executes_workspace_and_math_tools(self) -> None:
        openrouter_provider = next(p for p in self.db.list_providers() if p["model_id"] == "openrouter/free")
        self.db.update_provider(openrouter_provider["id"], {"api_key": "sk-or-v1-testkey1234"})
        bot = self.db.create_bot(
            {
                "name": "RouterBot",
                "provider_id": openrouter_provider["id"],
                "tools": ["files", "python_eval", "memory", "terminal"],
            }
        )
        project = self.db.list_projects()[0]
        ws = Path(project["workspace_path"])

        sent_payloads: list[dict] = []

        def fake_http_request(method: str, url: str, headers: dict, json_body: dict | None = None, timeout: float = 35.0):
            sent_payloads.append(json_body or {})
            if len(sent_payloads) == 1:
                return (
                    200,
                    json.dumps(
                        {
                            "choices": [
                                {
                                    "message": {
                                        "role": "assistant",
                                        "content": "",
                                        "tool_calls": [
                                            {
                                                "id": "call_math_1",
                                                "type": "function",
                                                "function": {
                                                    "name": "evaluate_math_logic",
                                                    "arguments": json.dumps({"expression": "sqrt(144) * 3"}),
                                                },
                                            },
                                            {
                                                "id": "call_write_2",
                                                "type": "function",
                                                "function": {
                                                    "name": "write_workspace_file",
                                                    "arguments": json.dumps({"path": "calc.txt", "content": "36.0"}),
                                                },
                                            },
                                        ],
                                    }
                                }
                            ]
                        }
                    ),
                )
            return (
                200,
                json.dumps(
                    {
                        "choices": [
                            {
                                "message": {
                                    "role": "assistant",
                                    "content": "Computed 36.0 and saved calc.txt.",
                                }
                            }
                        ]
                    }
                ),
            )

        with patch.object(brain, "_http_request", side_effect=fake_http_request):
            result = brain.run_single_turn_completion(
                db=self.db,
                bot=bot,
                all_bots=[bot],
                project_id=project["id"],
                workspace_dir=ws,
                user_prompt="Calculate sqrt(144)*3 and save it to calc.txt",
                history_messages=[],
                rolling_summary="",
                attachments=[],
                depth=0,
                strict_free_only=False,
                verbosity="concise",
            )

        self.assertEqual(len(sent_payloads), 2)
        self.assertIn("tools", sent_payloads[0])
        tool_names_sent = [t["function"]["name"] for t in sent_payloads[0]["tools"]]
        self.assertIn("evaluate_math_logic", tool_names_sent)
        self.assertIn("write_workspace_file", tool_names_sent)
        self.assertIn("inspect_workspace", tool_names_sent)
        self.assertIn("save_memory", tool_names_sent)
        self.assertEqual(result["text"], "Computed 36.0 and saved calc.txt.")
        self.assertEqual([t["tool"] for t in result["tools_used"]], ["evaluate_math_logic", "write_workspace_file"])
        self.assertEqual((ws / "calc.txt").read_text(encoding="utf-8"), "36.0")


    def test_project_rename_and_local_ai_limits(self) -> None:
        proj = self.db.create_project("Alpha Space")
        renamed = self.db.rename_project(proj["id"], "Alpha Studio")
        self.assertIsNotNone(renamed)
        self.assertEqual(renamed["name"], "Alpha Studio")
        self.assertEqual(renamed["folder_name"], proj["folder_name"])
        with self.assertRaises(ValueError):
            self.db.rename_project(proj["id"], "default")

        settings = self.db.get_settings()
        self.assertEqual(settings["local_max_ram_mb"], 4096)
        self.assertEqual(settings["local_max_concurrent"], 1)
        updated = self.db.update_settings({"local_max_ram_mb": 8192, "local_max_concurrent": 3})
        self.assertEqual(updated["local_max_ram_mb"], 8192)
        self.assertEqual(updated["local_max_concurrent"], 3)

        blocked = brain.evaluate_local_ai_guard(active_runs=2, max_concurrent=2, max_ram_mb=4096, free_mem_mb=4096)
        self.assertFalse(blocked["allowed"])
        self.assertIn("concurrency limit", blocked["reason"].lower())
        low_mem = brain.evaluate_local_ai_guard(active_runs=0, max_concurrent=2, max_ram_mb=4096, free_mem_mb=128)
        self.assertFalse(low_mem["allowed"])
        ok = brain.evaluate_local_ai_guard(active_runs=0, max_concurrent=2, max_ram_mb=8192, free_mem_mb=4096)
        self.assertTrue(ok["allowed"])
        self.assertEqual(ok["num_ctx"], 8192)

    def test_skill_import_zip_md_and_local_folder_drop(self) -> None:
        md_content = (
            "---\n"
            "name: Prompt Polish\n"
            "description: Refine copy into crisp, scannable prose.\n"
            "---\n\n"
            "# Prompt Polish\nAlways remove filler.\n"
        )
        imported_md = plugins.import_skill_package("SKILL.md", text_content=md_content)
        self.assertEqual(imported_md["slug"], "prompt-polish")
        self.assertEqual(imported_md["title"], "Prompt Polish")
        self.assertIn("crisp, scannable", imported_md["description"])

        # Build a valid .zip skill package with lowercase-hyphenated root folder and scripts/
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr(
                "amv-beat-sync/SKILL.md",
                "---\nname: AMV Beat Sync\ndescription: Align cuts to transient drum hits.\n---\nUse beat markers.\n",
            )
            zf.writestr("amv-beat-sync/scripts/detect.py", "print('ok')\n")
            zf.writestr("amv-beat-sync/references/guide.md", "# Timing Guide\n")
        b64_zip = base64.b64encode(buf.getvalue()).decode("ascii")
        imported_zip = plugins.import_skill_package("amv-beat-sync.zip", base64_data=b64_zip)
        self.assertEqual(imported_zip["slug"], "amv-beat-sync")
        self.assertEqual(imported_zip["title"], "AMV Beat Sync")
        self.assertEqual(imported_zip["subfolders"], ["references", "scripts"])

        # Reject zip-slip traversal
        bad_buf = io.BytesIO()
        with zipfile.ZipFile(bad_buf, "w") as zf:
            zf.writestr("../escape.txt", "pwned")
        with self.assertRaises(ValueError):
            plugins.import_skill_package("bad.zip", base64_data=base64.b64encode(bad_buf.getvalue()).decode("ascii"))

        # Reject archives without SKILL.md
        no_skill_buf = io.BytesIO()
        with zipfile.ZipFile(no_skill_buf, "w") as zf:
            zf.writestr("not-a-skill/README.md", "# No SKILL.md here\n")
        with self.assertRaises(ValueError):
            plugins.import_skill_package("missing.zip", base64_data=base64.b64encode(no_skill_buf.getvalue()).decode("ascii"))

        # Support real Claude Skill archives (uppercase folder, extra root docs/subfolders, and multi-skill repo zips)
        claude_buf = io.BytesIO()
        with zipfile.ZipFile(claude_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("skills-main/README.md", "# Repo readme\n")
            zf.writestr("skills-main/.git/HEAD", "ref: refs/heads/main\n")
            zf.writestr(
                "skills-main/skills/Docx_Helper/SKILL.md",
                "\ufeff---\nname: Docx Helper\ndescription: Edit Word docs cleanly.\n---\nUse ooxml.\n",
            )
            zf.writestr("skills-main/skills/Docx_Helper/LICENSE.txt", "MIT\n")
            zf.writestr("skills-main/skills/Docx_Helper/templates/doc.xml", "<w:document/>\n")
            zf.writestr(
                "skills-main/skills/pdf/SKILL.md",
                "---\nname: PDF Tools\ndescription: Fill PDF forms.\n---\nUse pdf.\n",
            )
        imported_multi = plugins.import_skill_packages(
            "skills-main.zip", base64_data=base64.b64encode(claude_buf.getvalue()).decode("ascii")
        )
        self.assertEqual(sorted(s["slug"] for s in imported_multi), ["docx-helper", "pdf"])
        docx_entry = next(s for s in imported_multi if s["slug"] == "docx-helper")
        self.assertEqual(docx_entry["subfolders"], ["templates"])

        # Direct local folder drop without zipping
        drop_dir = paths.get_skills_dir() / "my-dropped-skill"
        drop_dir.mkdir(parents=True, exist_ok=True)
        (drop_dir / "SKILL.md").write_text(
            "---\nname: Local Drop Skill\ndescription: Auto-discovered directly from disk.\n---\nReady.\n",
            encoding="utf-8",
        )
        discovered = plugins.list_skill_files()
        slugs = [s["slug"] for s in discovered]
        self.assertIn("my-dropped-skill", slugs)
        dropped = next(s for s in discovered if s["slug"] == "my-dropped-skill")
        self.assertEqual(dropped["title"], "Local Drop Skill")
        self.assertEqual(dropped["description"], "Auto-discovered directly from disk.")

        # Direct raw bytes and Path inputs to import_skill_package(filename, raw_bytes_or_path)
        raw_zip_buf = io.BytesIO()
        with zipfile.ZipFile(raw_zip_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr(
                "raw-bytes-skill/SKILL.md",
                "---\nname: Raw Bytes Skill\ndescription: Imported from raw bytes.\n---\nBody.\n",
            )
        imported_raw = plugins.import_skill_package("raw-bytes-skill.zip", raw_zip_buf.getvalue())
        self.assertEqual(imported_raw["slug"], "raw-bytes-skill")
        self.assertEqual(imported_raw["title"], "Raw Bytes Skill")

        md_file = self.base / "standalone-path.md"
        md_file.write_text(
            "---\nname: Path Skill\ndescription: Imported from a filesystem Path.\n---\nBody.\n",
            encoding="utf-8",
        )
        imported_path = plugins.import_skill_package(md_file.name, md_file)
        self.assertEqual(imported_path["slug"], "path-skill")
        self.assertEqual(imported_path["title"], "Path Skill")

    def test_workspace_scoped_unique_bots_hierarchy_and_shared_provider(self) -> None:
        proj_a = self.db.list_projects()[0]
        proj_b = self.db.create_project("Beta Lab")
        provider = self.db.list_providers()[0]

        leader = self.db.create_bot(
            {
                "project_id": proj_a["id"],
                "name": "Commander",
                "role_tier": "Leader",
                "team_label": "Alpha",
                "provider_id": provider["id"],
            }
        )
        subleader = self.db.create_bot(
            {
                "project_id": proj_a["id"],
                "name": "Scout",
                "role_tier": "Subleader",
                "team_label": "Alpha",
                "provider_id": provider["id"],
            }
        )
        # Multiple bots can freely share the exact same provider_id
        self.assertEqual(leader["provider_id"], provider["id"])
        self.assertEqual(subleader["provider_id"], provider["id"])
        self.assertEqual(leader["role_tier"], "Leader")
        self.assertEqual(leader["team_label"], "Alpha")

        # Case-insensitive duplicate inside the SAME workspace is strictly blocked
        with self.assertRaises(ValueError):
            self.db.create_bot({"project_id": proj_a["id"], "name": "commander"})
        with self.assertRaises(ValueError):
            self.db.update_bot(subleader["id"], {"name": "COMMANDER"})

        # Exact same bot name in a DIFFERENT workspace is allowed
        other_ws_bot = self.db.create_bot(
            {
                "project_id": proj_b["id"],
                "name": "Commander",
                "role_tier": "Teammate",
                "team_label": "Beta",
                "provider_id": provider["id"],
            }
        )
        self.assertEqual(other_ws_bot["project_id"], proj_b["id"])
        self.assertEqual(len(self.db.list_bots(project_id=proj_a["id"])), 2)
        self.assertEqual(len(self.db.list_bots(project_id=proj_b["id"])), 1)

        # System instruction injects role tier, team label, and same-workspace peers only
        sys_prompt = brain._assemble_system_instruction(
            bot=leader,
            workspace_dir=Path(proj_a["workspace_path"]),
            verbosity="concise",
            rolling_summary="",
            recalled_memories=[],
            skills_markdown=[],
            all_bots=self.db.list_bots(),
        )
        self.assertIn("Leader", sys_prompt)
        self.assertIn("Alpha", sys_prompt)
        self.assertIn("@Scout (Subleader · Alpha)", sys_prompt)
        self.assertIn("delegate_to_bot", sys_prompt)
        self.assertNotIn("Beta", sys_prompt)

    def test_brand_logo_and_desktop_launcher_icon(self) -> None:
        desktop_root = Path(__file__).resolve().parent.parent
        svg_path = desktop_root / "assets" / "botverse.svg"
        desktop_file = desktop_root / "scripts" / "botverse.desktop"
        self.assertTrue(svg_path.exists(), "botverse.svg brand logo must exist")
        self.assertIn("<svg", svg_path.read_text(encoding="utf-8"))
        self.assertIn("Icon=__BOTVERSE_DIR__/assets/botverse.svg", desktop_file.read_text(encoding="utf-8"))

    def test_markdown_api_keys_file_hand_edit_and_backup_isolation(self) -> None:
        # Save keys for Gemini, OpenRouter, Groq, and Ollama via Settings API -> writes api_keys.md
        self.db.save_vault_credential("gemini", api_key="AIzaSyFakeTestVaultKey9988")
        self.db.save_vault_credential("openrouter", api_key="sk-or-v1-fake-openrouter-7766")
        self.db.save_vault_credential("groq", api_key="gsk_fake_groq_5544")
        ollama_res = self.db.save_vault_credential("ollama", base_url="http://127.0.0.1:11434/v1", api_key="local-tok-3322")

        # UI-facing vault status and provider list must NEVER expose raw plaintext keys
        status_dump = json.dumps(ollama_res["vault"]) + json.dumps(ollama_res["providers"])
        for secret in ("AIzaSyFakeTestVaultKey9988", "sk-or-v1-fake-openrouter-7766", "gsk_fake_groq_5544", "local-tok-3322"):
            self.assertNotIn(secret, status_dump)

        # api_keys.md exists in readable Markdown format
        md_file = self.db.db_path.parent / "api_keys.md"
        self.assertTrue(md_file.exists())
        md_disk = md_file.read_text(encoding="utf-8")
        self.assertIn("# Botverse API Keys", md_disk)
        self.assertIn("- gemini: AIzaSyFakeTestVaultKey9988", md_disk)
        self.assertIn("- openrouter: sk-or-v1-fake-openrouter-7766", md_disk)
        self.assertIn("- groq: gsk_fake_groq_5544", md_disk)
        self.assertIn("- ollama_url: http://127.0.0.1:11434/v1", md_disk)
        self.assertIn("- ollama_token: local-tok-3322", md_disk)

        # SQLite database and backup must contain ZERO plaintext secrets
        backup_info = self.db.create_backup()
        backup_bytes = Path(backup_info["path"]).read_bytes()
        self.assertNotIn(b"AIzaSyFakeTestVaultKey9988", backup_bytes)
        self.assertNotIn(b"sk-or-v1-fake-openrouter-7766", backup_bytes)

        # Internal routing resolution reads keys cleanly from api_keys.md
        providers = ollama_res["providers"]
        gem = next(p for p in providers if p["provider_type"] == "gemini")
        or_p = next(p for p in providers if "openrouter.ai" in p["base_url"])
        groq_p = next(p for p in providers if "api.groq.com" in p["base_url"])
        ollama_p = next(p for p in providers if p["provider_type"] == "local")

        self.assertTrue(gem["configured_on_server"])
        self.assertEqual(gem["key_hint"], "••••9988")
        self.assertEqual(self.db.get_provider_secret(gem["id"]), "AIzaSyFakeTestVaultKey9988")
        self.assertEqual(self.db.get_provider_secret(or_p["id"]), "sk-or-v1-fake-openrouter-7766")
        self.assertEqual(self.db.get_provider_secret(groq_p["id"]), "gsk_fake_groq_5544")
        self.assertEqual(self.db.get_provider_secret(ollama_p["id"]), "local-tok-3322")

        # Hand-editing api_keys.md directly (with env-style or backtick syntax) is picked up immediately
        md_file.write_text(
            "# Botverse API Keys\n\n"
            "- **gemini**: `AIzaHandEdited1122`\n"
            "OPENROUTER_API_KEY=\"sk-or-hand-3344\"\n"
            "groq: gsk_hand_5566\n"
            "ollama_url: http://127.0.0.1:11434\n",
            encoding="utf-8",
        )
        self.assertEqual(self.db.get_provider_secret(gem["id"]), "AIzaHandEdited1122")
        self.assertEqual(self.db.get_provider_secret(or_p["id"]), "sk-or-hand-3344")
        self.assertEqual(self.db.get_provider_secret(groq_p["id"]), "gsk_hand_5566")

        # Clearing removes key from api_keys.md cleanly
        cleared = self.db.clear_vault_credential("gemini")
        gem_after = next(p for p in cleared["providers"] if p["id"] == gem["id"])
        self.assertFalse(gem_after["configured_on_server"])
        self.assertEqual(self.db.get_provider_secret(gem["id"]), "")

    def test_api_url_normalization_and_content_extraction(self) -> None:
        self.assertEqual(
            brain._build_chat_completions_url("http://127.0.0.1:11434", is_local=True),
            "http://127.0.0.1:11434/v1/chat/completions",
        )
        self.assertEqual(
            brain._build_chat_completions_url("http://127.0.0.1:11434/v1", is_local=True),
            "http://127.0.0.1:11434/v1/chat/completions",
        )
        self.assertEqual(
            brain._build_chat_completions_url("https://openrouter.ai/api/v1/chat/completions", is_local=False),
            "https://openrouter.ai/api/v1/chat/completions",
        )
        self.assertEqual(
            brain._extract_openai_message_text([{"type": "text", "text": "Line 1"}, {"type": "text", "text": "Line 2"}]),
            "Line 1\nLine 2",
        )

    def test_lightpanda_virtual_browser_ssrf_modes_and_fallback(self) -> None:
        prev_lp = os.environ.pop("LIGHTPANDA_PATH", None)
        try:
            # Host status returns valid engine state on any runner (installed or http-fallback)
            status = browser.get_browser_status()
            if status["installed"]:
                self.assertEqual(status["engine"], "lightpanda")
                self.assertTrue(status["binaryPath"].endswith("lightpanda"))
                self.assertTrue(bool(status["version"]))
            else:
                self.assertEqual(status["engine"], "http-fallback")
                self.assertEqual(status["binaryPath"], "")

            # Bot declaration includes virtual_browser when "browser" tool is enabled
            bot = self.db.create_bot({"name": "WebScout", "tools": ["browser"]})
            decls = brain._build_tool_declarations(self.db, bot, [bot], {})
            self.assertTrue(any(d["name"] == "virtual_browser" for d in decls))

            # SSRF URLs blocked before launching binary
            for bad in ("http://127.0.0.1:3000", "http://169.254.169.254/latest", "file:///etc/passwd"):
                with self.assertRaises(ValueError):
                    browser.browse_with_virtual_browser(bad)

            # Mock Lightpanda CLI script checks status detection, arguments, selector mode switching, and redirect SSRF
            args_file = self.base / "lp_args.json"
            mock_bin = self.base / "mock-lightpanda"
            mock_bin.write_text(
                "#!/usr/bin/env python3\n"
                "import json, sys\n"
                "args = sys.argv[1:]\n"
                "if args[0] == 'version':\n"
                "    print('1.1.0-mock')\n"
                "    raise SystemExit(0)\n"
                f"open({str(args_file)!r}, 'w').write(json.dumps(args))\n"
                "target = args[-1]\n"
                "if 'redirect-ssrf' in target:\n"
                "    print(json.dumps({'url': 'http://127.0.0.1/secret', 'http_status': 200, 'dump': 'markdown', 'content': 'blocked'}))\n"
                "else:\n"
                "    print(json.dumps({'url': target, 'http_status': 200, 'dump': 'markdown', 'content': '# Lightpanda Rendered'}))\n",
                encoding="utf-8",
            )
            mock_bin.chmod(0o755)
            os.environ["LIGHTPANDA_PATH"] = str(mock_bin)

            mock_status = browser.get_browser_status()
            self.assertTrue(mock_status["installed"])
            self.assertEqual(mock_status["engine"], "lightpanda")
            self.assertEqual(mock_status["binaryPath"], str(mock_bin))
            self.assertEqual(mock_status["version"], "1.1.0-mock")

            out_md = browser.browse_with_virtual_browser("https://example.com/docs", mode="markdown")
            self.assertIn("[lightpanda/markdown]", out_md)
            self.assertIn("Lightpanda Rendered", out_md)
            recorded_1 = json.loads(args_file.read_text(encoding="utf-8"))
            self.assertIn("--strip-mode", recorded_1)
            self.assertIn("markdown", recorded_1)

            # Selector auto-switches markdown -> semantic_tree_text
            browser.browse_with_virtual_browser(
                "https://example.com/spa",
                mode="markdown",
                wait_selector="#app",
                extract_selector="article",
            )
            recorded_2 = json.loads(args_file.read_text(encoding="utf-8"))
            self.assertIn("semantic_tree_text", recorded_2)
            self.assertIn("--wait-selector", recorded_2)
            self.assertIn("#app", recorded_2)
            self.assertIn("--dump-selector", recorded_2)
            self.assertIn("article", recorded_2)
            self.assertNotIn("--strip-mode", recorded_2)

            # Redirect to loopback IP is blocked
            with self.assertRaises(ValueError):
                browser.browse_with_virtual_browser("https://example.com/redirect-ssrf")

            # Missing binary falls back cleanly to static HTTP fetcher
            os.environ["LIGHTPANDA_PATH"] = str(self.base / "missing-lightpanda")
            self.assertIsNone(browser.find_lightpanda_binary())
            with patch.object(browser, "fetch_public_url_text", return_value="HTTP 200 (example.com):\nStatic Text"):
                fb = browser.browse_with_virtual_browser("https://example.com/static")
                self.assertIn("[http-fallback]", fb)
                self.assertIn("Static Text", fb)

            # httpx client matches environment availability in both brain and plugins
            import importlib.util
            if importlib.util.find_spec("httpx") is not None:
                self.assertIsNotNone(brain.httpx)
                self.assertIsNotNone(plugins.httpx)
            else:
                self.assertIsNone(brain.httpx)
                self.assertIsNone(plugins.httpx)
        finally:
            if prev_lp is None:
                os.environ.pop("LIGHTPANDA_PATH", None)
            else:
                os.environ["LIGHTPANDA_PATH"] = prev_lp

    def test_skill_folder_import_payload_and_brain_tools(self) -> None:
        src_folder = self.base / "docx-builder"
        (src_folder / "ooxml").mkdir(parents=True, exist_ok=True)
        (src_folder / "scripts").mkdir(parents=True, exist_ok=True)
        (src_folder / "SKILL.md").write_text(
            "---\nname: docx-builder\ndescription: Builds Word documents using OOXML helpers.\n---\nRead ooxml/spec.md first.\n",
            encoding="utf-8",
        )
        (src_folder / "FORMS.md").write_text("# Forms Guide\nFill placeholders carefully.\n", encoding="utf-8")
        (src_folder / "ooxml" / "spec.md").write_text("# OOXML Spec\nUse clean XML.\n", encoding="utf-8")
        (src_folder / "scripts" / "pack.py").write_text("print('packed')\n", encoding="utf-8")

        imported = plugins.import_skill_folder_from_disk(str(src_folder))
        self.assertEqual(len(imported), 1)
        skill = imported[0]
        self.assertEqual(skill["slug"], "docx-builder")
        self.assertIn("FORMS.md", skill["files"])
        self.assertIn("ooxml/spec.md", skill["files"])
        self.assertIn("scripts/pack.py", skill["files"])

        # Test payload import (from browser webkitdirectory / drag-drop)
        payload_imported = plugins.import_skill_files_payload(
            [
                {
                    "relativePath": "custom-ui/SKILL.md",
                    "textContent": "---\nname: Custom UI\ndescription: UI styling skill.\n---\nFollow references/tokens.md.\n",
                },
                {
                    "relativePath": "custom-ui/references/tokens.md",
                    "textContent": "# Tokens\nUse graphite dark theme.\n",
                },
            ],
            folder_name="custom-ui",
        )
        self.assertEqual(payload_imported[0]["slug"], "custom-ui")

        bot = self.db.create_bot({"name": "SkillBot", "tools": ["files"]})
        decls = brain._build_tool_declarations(self.db, bot, [bot], {})
        decl_names = {d["name"] for d in decls}
        self.assertIn("list_skill_files", decl_names)
        self.assertIn("read_skill_file", decl_names)

        proj = self.db.list_projects()[0]
        ws_dir = Path(proj["workspace_path"])
        list_rec = brain._execute_tool(
            db=self.db,
            name="list_skill_files",
            args={"skill_slug": "docx-builder"},
            bot=bot,
            all_bots=[bot],
            project_id=proj["id"],
            workspace_dir=ws_dir,
            depth=0,
            strict_free_only=False,
            verbosity="concise",
            local_py_plugins={},
        )
        self.assertEqual(list_rec["status"], "ok")
        self.assertIn("[dir] ooxml", list_rec["result"])
        self.assertIn("FORMS.md", list_rec["result"])

        sub_list_rec = brain._execute_tool(
            db=self.db,
            name="list_skill_files",
            args={"skill_slug": "docx-builder", "subpath": "ooxml"},
            bot=bot,
            all_bots=[bot],
            project_id=proj["id"],
            workspace_dir=ws_dir,
            depth=0,
            strict_free_only=False,
            verbosity="concise",
            local_py_plugins={},
        )
        self.assertEqual(sub_list_rec["status"], "ok")
        self.assertIn("spec.md", sub_list_rec["result"])

        read_rec = brain._execute_tool(
            db=self.db,
            name="read_skill_file",
            args={"skill_slug": "docx-builder", "path": "ooxml/spec.md"},
            bot=bot,
            all_bots=[bot],
            project_id=proj["id"],
            workspace_dir=ws_dir,
            depth=0,
            strict_free_only=False,
            verbosity="concise",
            local_py_plugins={},
        )
        self.assertEqual(read_rec["status"], "ok")
        self.assertIn("OOXML Spec", read_rec["result"])

        # Path traversal inside skill folder is rejected cleanly
        bad_rec = brain._execute_tool(
            db=self.db,
            name="read_skill_file",
            args={"skill_slug": "docx-builder", "path": "../../etc/passwd"},
            bot=bot,
            all_bots=[bot],
            project_id=proj["id"],
            workspace_dir=ws_dir,
            depth=0,
            strict_free_only=False,
            verbosity="concise",
            local_py_plugins={},
        )
        self.assertEqual(bad_rec["status"], "error")

    def test_background_task_status_steering_and_stop(self) -> None:
        self.db.save_vault_credential("gemini", {"api_key": "AIzaSyFakeBgTaskTestKey1234"})
        proj = self.db.list_projects()[0]
        gem = next(p for p in self.db.list_providers() if p["provider_type"] == "gemini")
        bot = self.db.create_bot({"name": "WorkerBot", "provider_id": gem["id"], "tools": ["files"]})
        chat = self.db.get_or_create_chat(bot["id"], proj["id"])

        round_one_started = threading.Event()
        allow_round_one_finish = threading.Event()
        seen_contents: list[list[dict]] = []

        def fake_http_request(method: str, url: str, headers: dict, json_body: dict | None = None, timeout: float = 35.0):
            call_num = len(seen_contents) + 1
            seen_contents.append((json_body or {}).get("contents") or [])
            if call_num == 1:
                round_one_started.set()
                allow_round_one_finish.wait(timeout=5.0)
                return (
                    200,
                    json.dumps(
                        {
                            "candidates": [
                                {
                                    "content": {
                                        "role": "model",
                                        "parts": [
                                            {"functionCall": {"name": "list_workspace_files", "args": {"subpath": ""}}}
                                        ],
                                    }
                                }
                            ]
                        }
                    ),
                )
            return (
                200,
                json.dumps(
                    {
                        "candidates": [
                            {
                                "content": {
                                    "role": "model",
                                    "parts": [{"text": "Finished build with dark slate update."}],
                                }
                            }
                        ]
                    }
                ),
            )

        with patch.object(brain, "_http_request", side_effect=fake_http_request):
            dispatch_res = brain.handle_chat_turn(
                db=self.db,
                chat_id=chat["id"],
                active_bot_id=bot["id"],
                project_id=proj["id"],
                prompt="Build a complete project dashboard and inspect workspace files",
            )
            self.assertTrue(dispatch_res["background"])
            self.assertIsNotNone(dispatch_res["activeTask"])
            task_id = dispatch_res["activeTask"]["id"]

            self.assertTrue(round_one_started.wait(timeout=3.0))

            # User checks status mid-task without blocking
            status_res = brain.handle_chat_turn(
                db=self.db,
                chat_id=chat["id"],
                active_bot_id=bot["id"],
                project_id=proj["id"],
                prompt="status",
            )
            self.assertEqual(status_res["assistantMessage"]["model_trace"], "Task Status")
            self.assertIn(f"Task #{task_id} is running", status_res["assistantMessage"]["content"])

            # User sends mid-task steering note
            steer_res = brain.handle_chat_turn(
                db=self.db,
                chat_id=chat["id"],
                active_bot_id=bot["id"],
                project_id=proj["id"],
                prompt="use dark slate theme",
            )
            self.assertEqual(steer_res["assistantMessage"]["model_trace"], "Task Inbox")

            # Unblock round 1 -> worker drains inbox before round 2
            allow_round_one_finish.set()
            deadline = time.monotonic() + 5.0
            while time.monotonic() < deadline:
                t = self.db.get_active_task(task_id)
                if t and t["status"] != "running":
                    break
                time.sleep(0.05)

            finished = self.db.get_active_task(task_id)
            self.assertIsNotNone(finished)
            self.assertEqual(finished["status"], "done")
            self.assertEqual(len(seen_contents), 2)
            second_round_text = json.dumps(seen_contents[1])
            self.assertIn("[User Mid-Task Steering Update]", second_round_text)
            self.assertIn("use dark slate theme", second_round_text)

        # Second scenario: mid-task "stop" cleanly aborts the background worker
        stop_gate = threading.Event()
        stop_entered = threading.Event()

        def fake_http_stop(method: str, url: str, headers: dict, json_body: dict | None = None, timeout: float = 35.0):
            stop_entered.set()
            stop_gate.wait(timeout=5.0)
            return (
                200,
                json.dumps(
                    {
                        "candidates": [
                            {
                                "content": {
                                    "role": "model",
                                    "parts": [{"functionCall": {"name": "list_workspace_files", "args": {"subpath": ""}}}],
                                }
                            }
                        ]
                    }
                ),
            )

        with patch.object(brain, "_http_request", side_effect=fake_http_stop):
            res2 = brain.handle_chat_turn(
                db=self.db,
                chat_id=chat["id"],
                active_bot_id=bot["id"],
                project_id=proj["id"],
                prompt="Analyze all files and build a comprehensive summary",
            )
            tid2 = res2["activeTask"]["id"]
            self.assertTrue(stop_entered.wait(timeout=3.0))

            stop_reply = brain.handle_chat_turn(
                db=self.db,
                chat_id=chat["id"],
                active_bot_id=bot["id"],
                project_id=proj["id"],
                prompt="stop",
            )
            self.assertEqual(stop_reply["assistantMessage"]["model_trace"], "Task Control")
            stop_gate.set()

            deadline = time.monotonic() + 5.0
            while time.monotonic() < deadline:
                t2 = self.db.get_active_task(tid2)
                if t2 and t2["status"] != "running":
                    break
                time.sleep(0.05)

            t2_done = self.db.get_active_task(tid2)
            self.assertIsNotNone(t2_done)
            self.assertEqual(t2_done["status"], "stopped")


if __name__ == "__main__":
    unittest.main()


