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
import gpu
import knowledge
import libraries
import local_models
import paths
import plugins
import tarfile
import terminals


class BotverseNativeBackendTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.base = Path(self._tmp.name)
        os.environ["BOTVERSE_CONFIG_DIR"] = str(self.base / "config")
        os.environ["BOTVERSE_WORKSPACE_DIR"] = str(self.base / "workspace")
        self.db = BotverseDB(self.base / "config" / "memory.db")

    def tearDown(self) -> None:
        self.db.close()
        knowledge.close()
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
        env_keys = (
            "WEBKIT_DISABLE_COMPOSITING_MODE",
            "WEBKIT_FORCE_COMPOSITING_MODE",
            "WEBKIT_DISABLE_DMABUF_RENDERER",
            "DRI_PRIME",
            "LIBVA_DRIVER_NAME",
        )
        saved_env = {k: os.environ.pop(k, None) for k in env_keys}
        empty_drm = self.base / "empty_drm"
        empty_dri = self.base / "empty_dri"
        empty_drm.mkdir(parents=True, exist_ok=True)
        empty_dri.mkdir(parents=True, exist_ok=True)
        try:
            with patch.object(gpu.platform, "system", return_value="Linux"):
                profile = desktop_app._configure_linux_webview_env(drm_root=empty_drm, dri_root=empty_dri)
                self.assertEqual(profile["accel_mode"], "software")
                self.assertEqual(os.environ.get("WEBKIT_DISABLE_COMPOSITING_MODE"), "1")
                self.assertEqual(os.environ.get("WEBKIT_DISABLE_DMABUF_RENDERER"), "1")
        finally:
            for k, v in saved_env.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v

    def test_igpu_detection_env_tuning_offload_and_mode_persistence(self) -> None:
        # 1. gpu_mode persists across DB restart
        self.assertEqual(self.db.get_settings()["gpu_mode"], "auto")
        self.db.update_settings({"gpu_mode": "hardware"})
        self.assertEqual(self.db.get_settings()["gpu_mode"], "hardware")
        db_file = self.db.db_path
        self.db.close()
        self.db = BotverseDB(db_file)
        self.assertEqual(self.db.get_settings()["gpu_mode"], "hardware")
        self.db.update_settings({"gpu_mode": "auto"})

        def _make_card(drm_dir: Path, name: str, vendor: str, device: str, driver: str, boot_vga: str = "1") -> Path:
            dev = drm_dir / name / "device"
            dev.mkdir(parents=True, exist_ok=True)
            (dev / "vendor").write_text(vendor + "\n", encoding="utf-8")
            (dev / "device").write_text(device + "\n", encoding="utf-8")
            (dev / "uevent").write_text(f"DRIVER={driver}\n", encoding="utf-8")
            (dev / "boot_vga").write_text(boot_vga + "\n", encoding="utf-8")
            return dev

        dri_dir = self.base / "fake_dri"
        dri_dir.mkdir(parents=True, exist_ok=True)
        (dri_dir / "renderD128").write_text("", encoding="utf-8")

        # 2. Modern Intel Iris/UHD iGPU -> full-igpu + iHD VAAPI + compute offload
        drm_modern = self.base / "drm_modern_intel"
        _make_card(drm_modern, "card0", "0x8086", "0x9a49", "i915", "1")
        p_modern = gpu.detect_gpu_profile(drm_root=drm_modern, dri_root=dri_dir, gpu_mode="auto", system_name="Linux")
        self.assertTrue(p_modern["has_integrated_gpu"])
        self.assertFalse(p_modern["legacy_igpu"])
        self.assertEqual(p_modern["accel_mode"], "full-igpu")
        self.assertTrue(p_modern["supports_compute"])
        env_modern = gpu.compute_linux_webview_env_updates(p_modern)
        self.assertEqual(env_modern["WEBKIT_DISABLE_COMPOSITING_MODE"], "0")
        self.assertEqual(env_modern["WEBKIT_DISABLE_DMABUF_RENDERER"], "0")
        self.assertEqual(env_modern["LIBVA_DRIVER_NAME"], "iHD")

        offload_4g = gpu.build_local_ai_gpu_options(4096, 4096, p_modern)
        self.assertEqual(offload_4g["num_gpu"], 99)
        self.assertTrue(offload_4g["low_vram"])
        self.assertTrue(offload_4g["use_mmap"])
        offload_8g = gpu.build_local_ai_gpu_options(8192, 8192, p_modern)
        self.assertEqual(offload_8g["num_gpu"], 99)
        self.assertNotIn("low_vram", offload_8g)

        # 3. Legacy Intel HD 3000/4000 iGPU -> gl-igpu-safe (DMA-BUF disabled, i965)
        drm_legacy = self.base / "drm_legacy_intel"
        _make_card(drm_legacy, "card0", "0x8086", "0x0166", "i915", "1")
        p_legacy = gpu.detect_gpu_profile(drm_root=drm_legacy, dri_root=dri_dir, gpu_mode="auto", system_name="Linux")
        self.assertTrue(p_legacy["legacy_igpu"])
        self.assertEqual(p_legacy["accel_mode"], "gl-igpu-safe")
        env_legacy = gpu.compute_linux_webview_env_updates(p_legacy)
        self.assertEqual(env_legacy["WEBKIT_DISABLE_COMPOSITING_MODE"], "0")
        self.assertEqual(env_legacy["WEBKIT_DISABLE_DMABUF_RENDERER"], "1")
        self.assertEqual(env_legacy["LIBVA_DRIVER_NAME"], "i965")

        # 4. Hybrid Intel iGPU + NVIDIA dGPU -> selects iGPU and pins DRI_PRIME=0
        drm_hybrid = self.base / "drm_hybrid"
        _make_card(drm_hybrid, "card0", "0x8086", "0x46a6", "i915", "1")
        _make_card(drm_hybrid, "card1", "0x10de", "0x25a0", "nvidia", "0")
        p_hybrid = gpu.detect_gpu_profile(drm_root=drm_hybrid, dri_root=dri_dir, gpu_mode="auto", system_name="Linux")
        self.assertTrue(p_hybrid["has_integrated_gpu"])
        self.assertTrue(p_hybrid["has_discrete_gpu"])
        self.assertEqual(p_hybrid["selected_vendor"], "intel")
        env_hybrid = gpu.compute_linux_webview_env_updates(p_hybrid)
        self.assertEqual(env_hybrid["DRI_PRIME"], "0")

        # 5. Software override forces CPU-only num_gpu=0
        p_sw = gpu.detect_gpu_profile(drm_root=drm_modern, dri_root=dri_dir, gpu_mode="software", system_name="Linux")
        self.assertEqual(p_sw["accel_mode"], "software")
        self.assertEqual(gpu.build_local_ai_gpu_options(4096, 4096, p_sw)["num_gpu"], 0)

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
        # Unused tool families (memory, terminal) are pruned by the Tool Selector even for pinned models
        self.assertNotIn("run_terminal_command", tool_names_sent)
        self.assertNotIn("save_memory", tool_names_sent)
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

        # Case-insensitive and whitespace-collapsed duplicate inside the SAME workspace is strictly blocked
        with self.assertRaises(ValueError):
            self.db.create_bot({"project_id": proj_a["id"], "name": "commander"})
        with self.assertRaises(ValueError):
            self.db.create_bot({"project_id": proj_a["id"], "name": "  Commander  "})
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
                self.assertTrue(
                    any(status["binaryPath"].lower().endswith(s) for s in ("lightpanda", "lightpanda.exe", "lightpanda.cmd", "lightpanda.bat"))
                )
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
            mock_impl_body = (
                "import json, sys\n"
                "args = sys.argv[1:]\n"
                "if args[0] == 'version':\n"
                "    print('1.1.0-mock')\n"
                "    raise SystemExit(0)\n"
                f"open({str(args_file)!r}, 'w', encoding='utf-8').write(json.dumps(args))\n"
                "target = args[-1]\n"
                "if 'redirect-ssrf' in target:\n"
                "    print(json.dumps({'url': 'http://127.0.0.1/secret', 'http_status': 200, 'dump': 'markdown', 'content': 'blocked'}))\n"
                "else:\n"
                "    print(json.dumps({'url': target, 'http_status': 200, 'dump': 'markdown', 'content': '# Lightpanda Rendered'}))\n"
            )
            if os.name == "nt":
                mock_py = self.base / "mock_lightpanda_impl.py"
                mock_py.write_text(mock_impl_body, encoding="utf-8")
                mock_bin = self.base / "mock-lightpanda.cmd"
                mock_bin.write_text(
                    "@echo off\r\n"
                    "if \"%~1\"==\"version\" (\r\n"
                    "echo 1.1.0-mock\r\n"
                    "exit /b 0\r\n"
                    ")\r\n"
                    f"\"{sys.executable}\" \"{mock_py}\" %*\r\n",
                    encoding="utf-8",
                )
            else:
                mock_bin = self.base / "mock-lightpanda"
                mock_bin.write_text("#!/usr/bin/env python3\n" + mock_impl_body, encoding="utf-8")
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

    def test_memory_fts5_distribution_across_project_folders(self) -> None:
        proj_a = self.db.create_project("Alpha Workspace")
        proj_b = self.db.create_project("Beta Workspace")

        empty_dist = self.db.get_memory_fts_distribution()
        self.assertEqual(empty_dist["total_indexed"], 0)
        self.assertGreaterEqual(empty_dist["folder_count"], 2)

        m1 = self.db.add_memory("Alpha uses PostgreSQL 16 indexing rules", "architecture", project_id=proj_a["id"])
        m2 = self.db.add_memory("Alpha deploys via Flatpak nightly", "devops", project_id=proj_a["id"])
        m3 = self.db.add_memory("Beta targets WebKit2GTK rendering", "frontend", project_id=proj_b["id"])
        m4 = self.db.add_memory("Global preference: concise answers", "preference", project_id=None)

        dist = self.db.get_memory_fts_distribution()
        self.assertEqual(dist["total_indexed"], 4)
        buckets = {b["folder_name"]: b for b in dist["buckets"]}

        self.assertEqual(buckets[proj_a["folder_name"]]["entry_count"], 2)
        self.assertEqual(buckets[proj_a["folder_name"]]["category_count"], 2)
        self.assertEqual(buckets[proj_a["folder_name"]]["share_pct"], 50.0)
        self.assertEqual(buckets[proj_b["folder_name"]]["entry_count"], 1)
        self.assertEqual(buckets["(global)"]["entry_count"], 1)
        self.assertEqual(buckets["(global)"]["share_pct"], 25.0)

        # Filtered FTS5 search & listing match expected folder scope
        alpha_hits = self.db.search_memories_fts("Flatpak", project_id=proj_a["id"])
        self.assertEqual([h["id"] for h in alpha_hits], [m2["id"]])
        self.assertEqual(self.db.search_memories_fts("Flatpak", project_id=proj_b["id"]), [])
        global_list = self.db.list_memories(limit=20, project_id=0)
        self.assertEqual([g["id"] for g in global_list], [m4["id"]])

        # Deleting removes trigger-indexed FTS5 row cleanly from distribution
        self.db.delete_memory(m4["id"])
        self.db.delete_memory(m1["id"])
        self.db.delete_memory(m3["id"])
        after = self.db.get_memory_fts_distribution()
        self.assertEqual(after["total_indexed"], 1)
        after_buckets = {b["folder_name"]: b for b in after["buckets"]}
        self.assertEqual(after_buckets[proj_a["folder_name"]]["entry_count"], 1)
        self.assertNotIn("(global)", after_buckets)

    def test_local_model_drag_drop_import_and_per_bot_api_precedence(self) -> None:
        # Filename sanitization, GGUF header parsing, and endpoint SSRF guard
        self.assertEqual(local_models.sanitize_model_filename("../../evil/Qwen2.5-7B-Instruct-Q4_K_M.gguf"), "Qwen2.5-7B-Instruct-Q4_K_M.gguf")
        parsed = local_models.parse_local_model_filename(
            "Qwen2.5-7B-Instruct-Q4_K_M.gguf",
            file_size=4_500_000_000,
            header_bytes=b"GGUF\x03\x00\x00\x00",
        )
        self.assertEqual(parsed["format"], "gguf")
        self.assertEqual(parsed["quantization"], "Q4_K_M")
        self.assertEqual(parsed["parameter_size"], "7B")
        self.assertTrue(parsed["gguf_valid"])

        for bad_url in ("file:///etc/passwd", "http://169.254.169.254/latest/meta-data"):
            with self.assertRaises(ValueError):
                local_models.validate_local_endpoint_url(bad_url)

        # Invalid GGUF binary magic is rejected on import
        with self.assertRaises(ValueError):
            local_models.import_local_model(
                self.db,
                {
                    "filename": "fake-model.gguf",
                    "header_b64": base64.b64encode(b"NOT_GGUF_HEADER").decode("ascii"),
                },
            )

        # Valid GGUF drop imports route, writes Modelfile in models/, and assigns active bot
        specialist = self.db.create_bot({"name": "LocalCoder", "role_tier": "Teammate"})
        with patch.object(local_models, "_probe_json", return_value=(False, None)):
            res = local_models.import_local_model(
                self.db,
                {
                    "filename": "Qwen2.5-Coder-7B-Q4_K_M.gguf",
                    "file_size": 4_200_000_000,
                    "header_b64": base64.b64encode(b"GGUF\x03\x00\x00\x00").decode("ascii"),
                    "assign_bot_id": specialist["id"],
                },
            )

        self.assertEqual(res["provider"]["provider_type"], "local")
        self.assertEqual(res["provider"]["model_id"], "qwen2.5-coder-7b-q4_k_m")
        self.assertEqual(res["assigned_bot_id"], specialist["id"])
        updated_specialist = next(b for b in self.db.list_bots() if b["id"] == specialist["id"])
        self.assertEqual(updated_specialist["provider_id"], res["provider"]["id"])
        self.assertTrue(Path(res["modelfile_path"]).exists())
        self.assertIsNotNone(local_models.get_manifest_entry("qwen2.5-coder-7b-q4_k_m"))

        # Explicit per-bot API assignment ALWAYS wins over prefer_fast_subagent during delegation
        for p in self.db.list_providers():
            if p["provider_type"] == "gemini":
                self.db.update_provider(p["id"], {"api_key": "AIzaUserOwnKey9876"})
        providers = self.db.list_providers()
        neon = next(p for p in providers if p["model_id"] == "gemini-4-neon")

        # Specialist pinned to smarter Gemini Neon keeps Neon even when prefer_fast_subagent=True
        pinned_sel = brain.select_eligible_provider(
            providers,
            preferred_id=neon["id"],
            strict_free_only=False,
            prefer_fast_subagent=True,
        )
        self.assertIsNotNone(pinned_sel["provider"])
        self.assertEqual(pinned_sel["provider"]["id"], neon["id"])

        # Specialist pinned to local GGUF keeps its local model even when prefer_fast_subagent=True
        local_sel = brain.select_eligible_provider(
            providers,
            preferred_id=res["provider"]["id"],
            strict_free_only=True,
            prefer_fast_subagent=True,
        )
        self.assertIsNotNone(local_sel["provider"])
        self.assertEqual(local_sel["provider"]["id"], res["provider"]["id"])

        # Auto-routed subagent (preferred_id=None) still picks gemini-3.1-flash-lite
        auto_sub = brain.select_eligible_provider(
            providers,
            preferred_id=None,
            strict_free_only=True,
            prefer_fast_subagent=True,
        )
        self.assertEqual(auto_sub["provider"]["model_id"], "gemini-3.1-flash-lite")

    def test_bulk_process_concurrent_routing_isolation_and_thread_persistence(self) -> None:
        proj = self.db.list_projects()[0]
        # Validation checks
        with self.assertRaises(ValueError):
            brain.run_bulk_process(self.db, [], proj["id"], "Compare options")
        with self.assertRaises(ValueError):
            brain.run_bulk_process(self.db, [1], proj["id"], "   ")

        # Configure Gemini so bot_ok succeeds while bot_err uses an unreachable local endpoint
        self.db.save_vault_credential("gemini", {"api_key": "AIzaSyBulkTestKey12345678"})
        providers = self.db.list_providers()
        gem = next(p for p in providers if p["provider_type"] == "gemini")
        bad_local = self.db.create_provider(
            {
                "label": "Broken Local Bulk",
                "provider_type": "local",
                "base_url": "http://127.0.0.1:1/v1",
                "model_id": "broken-local-model",
                "enabled": True,
            }
        )

        bot_ok = self.db.create_bot(
            {
                "name": "BulkAnalyst",
                "role_tier": "Specialist",
                "provider_id": gem["id"],
                "tools": [],
            }
        )
        bot_err = self.db.create_bot(
            {
                "name": "BulkOffline",
                "role_tier": "Teammate",
                "provider_id": bad_local["id"],
                "system_prompt": "BULK_OFFLINE_FORCE_FAIL_MARKER",
                "tools": [],
            }
        )

        def fake_http(method: str, url: str, headers: dict, json_body: dict | None = None, timeout: float = 35.0):
            payload_text = json.dumps(json_body or {})
            if "BULK_OFFLINE_FORCE_FAIL_MARKER" in payload_text or "127.0.0.1:1" in url:
                raise RuntimeError("Simulated upstream failure for BulkOffline")
            if "generativelanguage.googleapis.com" in url:
                return (
                    200,
                    json.dumps(
                        {
                            "candidates": [
                                {
                                    "content": {
                                        "role": "model",
                                        "parts": [{"text": "Structured comparison answer from analyst."}],
                                    }
                                }
                            ]
                        }
                    ),
                )
            raise RuntimeError("Unexpected provider URL")

        with patch.object(brain, "_http_request", side_effect=fake_http):
            bulk_res = brain.run_bulk_process(
                db=self.db,
                bot_ids=[bot_ok["id"], bot_err["id"]],
                project_id=proj["id"],
                prompt="Summarize pros and cons of SQLite FTS5",
                save_to_threads=True,
            )

        self.assertEqual(len(bulk_res["results"]), 2)
        self.assertEqual(bulk_res["prompt"], "Summarize pros and cons of SQLite FTS5")
        self.assertTrue(bulk_res["saveToThreads"])

        # Order matches requested bot_ids; failing bot is isolated without breaking succeeding bot
        res_ok, res_err = bulk_res["results"][0], bulk_res["results"][1]
        self.assertEqual(res_ok["botId"], bot_ok["id"])
        self.assertEqual(res_ok["status"], "ok")
        self.assertIn("Structured comparison answer", res_ok["content"])
        self.assertGreaterEqual(res_ok["wordCount"], 5)
        self.assertIsNotNone(res_ok["chatId"])

        self.assertEqual(res_err["botId"], bot_err["id"])
        self.assertEqual(res_err["status"], "error")
        self.assertTrue(bool(res_err["error"]))

        # Verify thread persistence for succeeding bot
        ok_msgs = self.db.list_messages(res_ok["chatId"])
        self.assertGreaterEqual(len(ok_msgs), 2)
        self.assertEqual(ok_msgs[-2]["role"], "user")
        self.assertEqual(ok_msgs[-2]["content"], "Summarize pros and cons of SQLite FTS5")
        self.assertEqual(ok_msgs[-1]["role"], "assistant")
        self.assertIn("Structured comparison answer", ok_msgs[-1]["content"])

    def test_universal_import_and_common_folders_security(self) -> None:
        ws = self.base / "ws_universal"
        ws.mkdir(parents=True, exist_ok=True)
        res = libraries.import_workspace_files_payload(
            ws,
            files=[
                {"relativePath": "docs/notes.md", "textContent": "# Hello\n"},
                {"relativePath": "data/items.csv", "textContent": "k,v\na,1\n"},
                {"relativePath": "bin/blob.bin", "base64Data": base64.b64encode(b"\x00\x01\x02").decode("ascii")},
                {"relativePath": "docs/.env", "textContent": "SECRET=1"},
                {"relativePath": "node_modules/x/index.js", "textContent": "skip"},
                {"relativePath": "keys/id_rsa", "textContent": "private"},
            ],
        )
        self.assertEqual(len(res["importedFiles"]), 3)
        self.assertEqual(res["skippedCount"], 3)
        self.assertTrue((ws / "docs" / "notes.md").exists())
        self.assertFalse((ws / "docs" / ".env").exists())
        self.assertFalse((ws / "keys" / "id_rsa").exists())

        folders = libraries.list_common_folders()
        self.assertTrue(any(f["alias"] == "shared" and f["available"] for f in folders))
        shared_dir = libraries.get_shared_common_dir() / "sample_folder"
        shared_dir.mkdir(parents=True, exist_ok=True)
        (shared_dir / "guide.txt").write_text("Shared content", encoding="utf-8")
        (shared_dir / ".env").write_text("SECRET=blocked", encoding="utf-8")
        (shared_dir / "cert.key").write_text("PRIVATE", encoding="utf-8")

        imp = libraries.import_from_common_folder(ws, "shared", "sample_folder", "copied")
        self.assertEqual(len(imp["importedFiles"]), 1)
        self.assertEqual((ws / "copied" / "sample_folder" / "guide.txt").read_text(encoding="utf-8"), "Shared content")
        self.assertFalse((ws / "copied" / "sample_folder" / ".env").exists())
        self.assertFalse((ws / "copied" / "sample_folder" / "cert.key").exists())

        with self.assertRaises(ValueError):
            libraries.import_from_common_folder(ws, "shared", "../escape.txt", "")
        with self.assertRaises(ValueError):
            libraries.import_from_common_folder(ws, "shared", "sample_folder/.env", "")
        with self.assertRaises(ValueError):
            libraries.import_from_common_folder(ws, "system32", "hosts", "")

    def test_open_source_library_categories_mixed_tab_and_download(self) -> None:
        cats = libraries.OPEN_SOURCE_LIBRARY_CATEGORIES
        self.assertGreaterEqual(len(cats), 5)
        mixed_cat = next((c for c in cats if c["id"] == "mixed" and c.get("isMixed")), None)
        self.assertIsNotNone(mixed_cat)

        for cat in cats:
            self.assertTrue(bool(cat["label"].strip()))
            self.assertGreaterEqual(len(cat["description"].strip()), 30)
            items = [item for item in libraries.CURATED_OPEN_SOURCE_LIBRARIES if item.get("category") == cat["id"]]
            self.assertGreaterEqual(len(items), 3, f"Category {cat['id']} should list at least 3 libraries")

        for item in [i for i in libraries.CURATED_OPEN_SOURCE_LIBRARIES if i.get("category") == "mixed"]:
            self.assertGreaterEqual(len(item.get("skills") or []), 2)

        # Validation checks
        self.assertEqual(libraries.validate_library_name("npm", "dayjs"), "dayjs")
        with self.assertRaises(ValueError):
            libraries.validate_library_name("npm", "../bad")
        with self.assertRaises(ValueError):
            libraries.validate_library_version("1.0; rm -rf /")

        # Mocked npm tarball download + extraction + removal
        ws = self.base / "ws_libs"
        ws.mkdir(parents=True, exist_ok=True)
        tar_buf = io.BytesIO()
        with tarfile.open(fileobj=tar_buf, mode="w:gz") as tf:
            content = b"module.exports = { hello: true };\n"
            info = tarfile.TarInfo(name="package/index.js")
            info.size = len(content)
            tf.addfile(info, io.BytesIO(content))
        tar_bytes = tar_buf.getvalue()

        fake_meta = {
            "version": "1.0.0",
            "description": "Test library",
            "license": "MIT",
            "homepage": "https://example.com/testlib",
            "dist": {"tarball": "https://registry.npmjs.org/testlib/-/testlib-1.0.0.tgz"},
        }
        with patch.object(libraries, "_fetch_registry_json", return_value=fake_meta), patch.object(
            libraries, "_fetch_registry_bytes", return_value=tar_bytes
        ):
            rec = libraries.download_open_source_library(ws, "npm", "testlib")

        self.assertEqual(rec["name"], "testlib")
        self.assertEqual(rec["version"], "1.0.0")
        self.assertEqual(rec["installPath"], "libs/npm/testlib")
        self.assertTrue((ws / "libs" / "npm" / "testlib" / "index.js").exists())
        self.assertEqual(len(libraries.list_workspace_libraries(ws)), 1)

        remaining = libraries.remove_workspace_library(ws, "npm", "testlib")
        self.assertEqual(remaining, [])
        self.assertFalse((ws / "libs" / "npm" / "testlib").exists())

    def test_three_terminal_pool_failover_fifo_queue_and_security(self) -> None:
        ws = self.base / "ws_term_pool"
        ws.mkdir(parents=True, exist_ok=True)
        pid = 880001
        terminals.reset_terminal_pool(pid)

        results: dict[str, dict] = {}
        completion_order: list[str] = []
        order_lock = threading.Lock()

        def run_job(key: str, cmd: str, bot_name: str, pref: int | None = None) -> None:
            res = terminals.run_in_terminal_pool(pid, ws, cmd, bot_name=bot_name, preferred_terminal=pref)
            with order_lock:
                results[key] = res
                if key in ("j4", "j5"):
                    completion_order.append(key)

        t1 = threading.Thread(target=run_job, args=("j1", "sleep 0.2", "BotA", 1))
        t2 = threading.Thread(target=run_job, args=("j2", "sleep 0.25", "BotB", 1))
        t3 = threading.Thread(target=run_job, args=("j3", "sleep 0.3", "BotC", None))
        t4 = threading.Thread(target=run_job, args=("j4", "echo fourth", "BotD", None))
        t5 = threading.Thread(target=run_job, args=("j5", "echo fifth", "BotE", None))

        t1.start()
        time.sleep(0.02)
        t2.start()
        time.sleep(0.02)
        t3.start()
        time.sleep(0.02)
        t4.start()
        time.sleep(0.02)
        t5.start()
        time.sleep(0.03)

        mid = terminals.get_terminal_pool_snapshot(pid)
        self.assertEqual(mid["slotCount"], 3)
        self.assertEqual(mid["busyCount"], 3)
        self.assertEqual(mid["queueLength"], 2)
        self.assertEqual([q["command"] for q in mid["queue"]], ["echo fourth", "echo fifth"])

        for t in (t1, t2, t3, t4, t5):
            t.join(timeout=5)

        self.assertEqual(results["j1"]["terminalId"], 1)
        self.assertEqual(results["j2"]["terminalId"], 2)  # auto failover from busy T1
        self.assertEqual(results["j3"]["terminalId"], 3)
        self.assertFalse(results["j1"]["queued"])
        self.assertFalse(results["j2"]["queued"])
        self.assertFalse(results["j3"]["queued"])
        self.assertTrue(results["j4"]["queued"])
        self.assertTrue(results["j5"]["queued"])
        self.assertEqual(results["j4"]["output"], "fourth")
        self.assertEqual(results["j5"]["output"], "fifth")
        self.assertEqual(completion_order, ["j4", "j5"])

        # Security: block shell chaining & non-allowlisted binaries, ensuring slots stay clean
        with self.assertRaises(ValueError):
            terminals.run_in_terminal_pool(pid, ws, "ls && whoami", bot_name="BotX")
        with self.assertRaises(ValueError):
            terminals.run_in_terminal_pool(pid, ws, "rm -rf .", bot_name="BotX")

        end = terminals.get_terminal_pool_snapshot(pid)
        self.assertEqual(end["busyCount"], 0)
        self.assertEqual(end["queueLength"], 0)

    def test_terminal_history_persistence_and_daily_fresh_launch_bullet_summaries(self) -> None:
        project = self.db.create_project("Terminal History Project")
        pid = int(project["id"])
        ws = Path(project["workspace_path"])
        ws.mkdir(parents=True, exist_ok=True)
        (ws / "README.md").write_text("# History Demo\nHello terminal archive\n", encoding="utf-8")
        boot_one = self.db.get_current_boot()
        self.assertGreaterEqual(int(boot_one["id"]), 1)

        terminals.bind_terminal_db(self.db)
        try:
            terminals.reset_terminal_pool(pid)

            r1 = terminals.run_in_terminal_pool(
                pid, ws, "ls", bot_name="Builder", preferred_terminal=1, db=self.db
            )
            self.assertIn("README.md", r1["output"])

            r2 = terminals.run_in_terminal_pool(
                pid, ws, "cat README.md", bot_name="Reviewer", preferred_terminal=2, db=self.db
            )
            self.assertIn("History Demo", r2["output"])

            # Resetting live slots must NOT wipe saved SQLite terminal history
            terminals.reset_terminal_pool(pid)
            after_reset = terminals.get_terminal_pool_snapshot(pid, db=self.db)
            self.assertEqual(after_reset["savedHistoryCount"], 2)
            self.assertEqual(len(after_reset["history"]), 2)
            self.assertTrue(all(h["isCurrentBoot"] for h in after_reset["history"]))
            self.assertEqual(after_reset["bootSummaries"], [])

            # Simulate next-day fresh launch of the app
            boot_two = self.db.start_fresh_boot("2026-11-30T08:00:00+00:00")
            self.assertGreater(int(boot_two["id"]), int(boot_one["id"]))

            sweep = self.db.run_daily_terminal_summary_sweep("2026-11-30")
            self.assertTrue(sweep["ran"])
            self.assertEqual(sweep["summaryDate"], "2026-11-30")
            self.assertEqual(sweep["createdCount"], 1)

            summaries = self.db.list_terminal_boot_summaries(pid)
            self.assertEqual(len(summaries), 1)
            summary = summaries[0]
            self.assertEqual(int(summary["projectId"]), pid)
            self.assertEqual(int(summary["bootId"]), int(boot_one["id"]))
            self.assertEqual(int(summary["commandCount"]), 2)
            self.assertGreaterEqual(len(summary["bullets"]), 2)
            self.assertIn("Builder", summary["summaryMarkdown"])
            self.assertIn("Reviewer", summary["summaryMarkdown"])
            self.assertTrue(any("ls" in b or "cat" in b for b in summary["bullets"]))

            # Summarization must be idempotent for already-summarized launches
            repeat = terminals.summarize_project_terminal_history(pid, db=self.db)
            self.assertEqual(repeat["createdCount"], 0)
            self.assertEqual(len(repeat["snapshot"]["bootSummaries"]), 1)

            # Snapshot after fresh launch exposes both historical bullets and saved history cleanly
            fresh_snap = terminals.get_terminal_pool_snapshot(pid, db=self.db)
            self.assertEqual(int(fresh_snap["currentBootId"]), int(boot_two["id"]))
            self.assertEqual(int(fresh_snap["savedHistoryCount"]), 2)
            self.assertEqual(len(fresh_snap["bootSummaries"]), 1)
            self.assertTrue(all(not h["isCurrentBoot"] for h in fresh_snap["history"]))

            # Prompt context clearly separates current fresh launch from previous launch summaries
            prompt_ctx = terminals.build_terminal_prompt_context(pid, db=self.db)
            self.assertIn(f"Launch #{boot_two['id']}", prompt_ctx)
            self.assertIn("historical reference ONLY", prompt_ctx)
            self.assertIn(f"Launch #{boot_one['id']}", prompt_ctx)

            # Mirrored into SQLite FTS5 memories for semantic/keyword recall
            recalled = self.db.search_memories_fts("Builder", limit=5, project_id=pid)
            self.assertTrue(
                any(m["category"] == "terminal_launch_summary" for m in recalled)
            )
        finally:
            terminals.reset_terminal_pool(pid)
            terminals.bind_terminal_db(None)

    def test_search_history_pruning_custom_project_folders_and_zero_trace_delete(self) -> None:
        custom_a = self.base / "custom_drop_a"
        custom_b = self.base / "custom_drop_b"
        custom_a.mkdir(parents=True, exist_ok=True)
        custom_b.mkdir(parents=True, exist_ok=True)

        # 1. Protected system directories are strictly blocked across POSIX & Windows
        for forbidden in (
            Path("/"),
            Path("/etc"),
            Path("/usr"),
            Path("/var"),
            Path("/bin"),
            Path("/sbin"),
            Path("/dev"),
            Path("/proc"),
            Path("/sys"),
            Path("/root"),
            Path("C:\\"),
            Path("C:\\Windows"),
            Path("C:\\Program Files"),
            Path("C:\\Program Files (x86)"),
        ):
            self.assertTrue(paths.is_forbidden_project_dir(forbidden), f"Expected forbidden: {forbidden}")
        with self.assertRaises(ValueError):
            self.db.create_project("ForbiddenSystemProj", custom_location="/etc")

        # 2. Separate folder created at custom dropped location with manifest tracking
        proj_name = "CustomTrackedProj"
        proj = self.db.create_project(proj_name, custom_location=str(custom_a))
        pid = int(proj["id"])
        ws_a = Path(proj["workspace_path"])
        self.assertTrue(proj["is_custom_location"])
        self.assertTrue(proj["folder_exists"])
        self.assertTrue(str(ws_a).startswith(str(custom_a.resolve())))
        self.assertTrue((ws_a / paths.PROJECT_MANIFEST_FILE).exists())
        manifest = paths.read_project_manifest(ws_a)
        self.assertIsNotNone(manifest)
        self.assertEqual(int(manifest["projectId"]), pid)

        # Duplicate folder sharing across projects is blocked
        with self.assertRaises(ValueError):
            self.db.create_project("DuplicateFolderProj", custom_location=str(ws_a))

        # Write a project file, then MOVE folder to custom_b and confirm app tracks new path
        (ws_a / "notes.txt").write_text("Zero trace confidential file\n", encoding="utf-8")
        moved = self.db.update_project_location(pid, str(custom_b), mode="move")
        ws_b = Path(moved["workspace_path"])
        self.assertTrue(str(ws_b).startswith(str(custom_b.resolve())))
        self.assertTrue((ws_b / "notes.txt").exists())
        self.assertEqual(self.db.get_project(pid)["workspace_path"], str(ws_b))

        # 3. Populate full traces: 2 bots, chats, messages, memories, jobs, terminal history, search history
        bot_a = self.db.create_bot({"name": "PyTraceBotA", "project_id": pid})
        bot_b = self.db.create_bot({"name": "PyTraceBotB", "project_id": pid})
        chat_a = self.db.get_or_create_chat(bot_a["id"], pid)
        chat_b = self.db.get_or_create_chat(bot_b["id"], pid)
        self.db.insert_message(chat_a["id"], "user", "PyUniqueTokenA123")
        self.db.insert_message(chat_a["id"], "assistant", "PyReplyA123", sender_bot_id=bot_a["id"])
        self.db.insert_message(chat_b["id"], "user", "PyUniqueTokenB456")
        self.db.add_memory("PyUniqueMemA123", "notes", project_id=pid, bot_id=bot_a["id"])
        self.db.add_memory("PyUniqueMemB456", "notes", project_id=pid, bot_id=bot_b["id"])
        self.db.create_job(
            {
                "bot_id": bot_a["id"],
                "project_id": pid,
                "title": "PyTraceJob",
                "prompt": "Ping",
                "schedule_type": "once",
                "interval_minutes": 60,
            }
        )
        terminals.bind_terminal_db(self.db)
        try:
            terminals.run_in_terminal_pool(pid, ws_b, "echo py_zero_trace", bot_name="PyTraceBotA", db=self.db)

            # 4. Search history recording, single entry delete, and age-based pruning
            old_sh = self.db.record_search_history("memory", "old_py_query", project_id=pid, result_count=1)
            fresh_sh = self.db.record_search_history("memory", "fresh_py_query", project_id=pid, result_count=2)
            del_sh = self.db.record_search_history("libraries", "one_off_py", project_id=pid, result_count=1)
            self.assertIsNotNone(old_sh)
            self.assertIsNotNone(fresh_sh)
            self.assertIsNotNone(del_sh)
            self.db.conn.execute(
                "UPDATE search_history SET created_at = '2020-01-01 00:00:00' WHERE id = ?",
                (old_sh["id"],),
            )
            self.db.conn.commit()

            self.assertTrue(self.db.delete_search_history_entry(del_sh["id"]))
            pruned = self.db.prune_old_search_history(older_than_days=7, project_id=pid)
            self.assertEqual(pruned["deletedCount"], 1)
            rem_sh = self.db.list_search_history(project_id=pid, limit=20)
            self.assertEqual([s["query"] for s in rem_sh], ["fresh_py_query"])

            # 5. Zero-trace individual bot deletion
            self.db.delete_bot(bot_b["id"])
            self.assertEqual(self.db.conn.execute("SELECT COUNT(*) FROM bots WHERE id = ?", (bot_b["id"],)).fetchone()[0], 0)
            self.assertEqual(self.db.conn.execute("SELECT COUNT(*) FROM chats WHERE bot_id = ?", (bot_b["id"],)).fetchone()[0], 0)
            self.assertEqual(self.db.conn.execute("SELECT COUNT(*) FROM memories WHERE bot_id = ?", (bot_b["id"],)).fetchone()[0], 0)
            self.assertEqual(self.db.search_memories_fts("PyUniqueMemB456", limit=5, project_id=pid), [])

            # 6. Deletion preview counts & confirmation guards
            preview = self.db.get_project_deletion_preview(pid)
            self.assertIsNotNone(preview)
            self.assertEqual(preview["botCount"], 1)
            self.assertEqual(preview["messageCount"], 2)
            self.assertEqual(preview["memoryCount"], 1)
            self.assertEqual(preview["terminalHistoryCount"], 1)
            self.assertEqual(preview["searchHistoryCount"], 1)
            self.assertGreaterEqual(preview["diskFileCount"], 1)

            with self.assertRaises(ValueError):
                self.db.delete_project_permanently(pid, confirm_permanent=False)
            with self.assertRaises(ValueError):
                self.db.delete_project_permanently(pid, confirm_permanent=True, confirm_name="WrongName")

            # Permanent zero-trace deletion removes folder from disk and leaves zero DB traces
            res = self.db.delete_project_permanently(pid, confirm_permanent=True, confirm_name=proj_name)
            self.assertTrue(res["folderDeleted"])
            self.assertFalse(ws_b.exists())
            self.assertIsNone(self.db.get_project(pid))
            self.assertEqual(self.db.conn.execute("SELECT COUNT(*) FROM bots WHERE project_id = ?", (pid,)).fetchone()[0], 0)
            self.assertEqual(self.db.conn.execute("SELECT COUNT(*) FROM chats WHERE project_id = ?", (pid,)).fetchone()[0], 0)
            self.assertEqual(
                self.db.conn.execute("SELECT COUNT(*) FROM messages WHERE content LIKE '%PyUniqueTokenA123%'").fetchone()[0],
                0,
            )
            self.assertEqual(self.db.conn.execute("SELECT COUNT(*) FROM memories WHERE project_id = ?", (pid,)).fetchone()[0], 0)
            self.assertEqual(
                self.db.conn.execute("SELECT COUNT(*) FROM terminal_history WHERE project_id = ?", (pid,)).fetchone()[0], 0
            )
            self.assertEqual(
                self.db.conn.execute("SELECT COUNT(*) FROM search_history WHERE project_id = ?", (pid,)).fetchone()[0], 0
            )
            self.assertEqual(self.db.conn.execute("SELECT COUNT(*) FROM jobs WHERE project_id = ?", (pid,)).fetchone()[0], 0)
            self.assertEqual(self.db.search_memories_fts("PyUniqueMemA123", limit=5), [])
        finally:
            terminals.purge_terminal_pool(pid)
            terminals.bind_terminal_db(None)

    def test_agent_efficiency_metrics_sound_settings_and_zero_trace(self):
        from datetime import datetime, timedelta, timezone

        # 1. Sound effect settings defaults, persistence, and volume clamping
        defaults = self.db.get_settings()
        self.assertIn("sound_effects", defaults)
        self.assertIn("sound_volume", defaults)
        s_high = self.db.update_settings({"sound_effects": False, "sound_volume": 180})
        self.assertIs(s_high["sound_effects"], False)
        self.assertEqual(s_high["sound_volume"], 100)
        s_low = self.db.update_settings({"sound_effects": True, "sound_volume": -10})
        self.assertIs(s_low["sound_effects"], True)
        self.assertEqual(s_low["sound_volume"], 0)
        self.assertEqual(defaults.get("workspace_bg"), "default")
        self.assertEqual(defaults.get("font_family"), "default")
        s_app = self.db.update_settings({
            "workspace_bg": "midnight",
            "workspace_bg_color": "#1A2B3C",
            "font_family": "serif",
        })
        self.assertEqual(s_app["workspace_bg"], "midnight")
        self.assertEqual(s_app["workspace_bg_color"], "#1a2b3c")
        self.assertEqual(s_app["font_family"], "serif")
        s_bad = self.db.update_settings({
            "workspace_bg": "javascript:evil",
            "workspace_bg_color": "not-a-hex",
            "font_family": "comic-evil",
        })
        self.assertEqual(s_bad["workspace_bg"], "default")
        self.assertEqual(s_bad["workspace_bg_color"], "#121316")
        self.assertEqual(s_bad["font_family"], "default")
        self.db.update_settings({"sound_effects": True, "sound_volume": 55, "workspace_bg": "default", "font_family": "default"})

        # 2. Project telemetry recording, ranking, and filters
        proj_a = self.db.create_project("PyMetricsProjA")
        proj_b = self.db.create_project("PyMetricsProjB")
        pid_a = proj_a["id"]
        pid_b = proj_b["id"]
        bot_fast = self.db.create_bot({"name": "PyFastBot", "project_id": pid_a})
        bot_slow = self.db.create_bot({"name": "PySlowBot", "project_id": pid_a})
        bot_other = self.db.create_bot({"name": "PyOtherBot", "project_id": pid_b})

        now_iso = datetime.now(timezone.utc).isoformat()
        old_iso = (datetime.now(timezone.utc) - timedelta(days=25)).isoformat()

        self.db.record_agent_metric(
            project_id=pid_a,
            bot_id=bot_fast["id"],
            bot_name=bot_fast["name"],
            provider_label="Gemini Flash",
            model_id="gemini-2.5-flash",
            source="chat",
            latency_ms=300,
            prompt_tokens=110,
            completion_tokens=90,
            status="ok",
            created_at=now_iso,
        )
        self.db.record_agent_metric(
            project_id=pid_a,
            bot_id=bot_fast["id"],
            bot_name=bot_fast["name"],
            provider_label="Gemini Flash",
            model_id="gemini-2.5-flash",
            source="bulk",
            latency_ms=500,
            prompt_tokens=130,
            completion_tokens=110,
            status="ok",
            created_at=now_iso,
        )
        self.db.record_agent_metric(
            project_id=pid_a,
            bot_id=bot_slow["id"],
            bot_name=bot_slow["name"],
            provider_label="Heavy Local",
            model_id="heavy-70b",
            source="chat",
            latency_ms=2600,
            prompt_tokens=950,
            completion_tokens=350,
            tokens_estimated=True,
            status="ok",
            created_at=now_iso,
        )
        self.db.record_agent_metric(
            project_id=pid_a,
            bot_id=bot_slow["id"],
            bot_name=bot_slow["name"],
            provider_label="Heavy Local",
            model_id="heavy-70b",
            source="routine",
            latency_ms=1900,
            prompt_tokens=500,
            completion_tokens=0,
            status="error",
            created_at=old_iso,
        )
        # Isolated project B metric
        self.db.record_agent_metric(
            project_id=pid_b,
            bot_id=bot_other["id"],
            bot_name=bot_other["name"],
            provider_label="Other",
            model_id="other-model",
            source="chat",
            latency_ms=8000,
            prompt_tokens=4000,
            completion_tokens=1000,
            status="ok",
            created_at=now_iso,
        )

        all_a = self.db.get_project_agent_metrics(pid_a, days=None)
        self.assertEqual(all_a["summary"]["totalRuns"], 4)
        self.assertEqual(all_a["summary"]["okRuns"], 3)
        self.assertEqual(all_a["summary"]["errorCount"], 1)
        self.assertEqual(all_a["summary"]["totalTokens"], 2240)
        self.assertEqual(len(all_a["byBot"]), 2)
        self.assertEqual(all_a["byBot"][0]["botName"], "PyFastBot")
        self.assertTrue(all_a["byBot"][0]["isMostEfficient"])
        self.assertEqual(all_a["summary"]["mostEfficientBot"]["botName"], "PyFastBot")

        recent_a = self.db.get_project_agent_metrics(pid_a, days=7)
        self.assertEqual(recent_a["summary"]["totalRuns"], 3)
        self.assertEqual(recent_a["summary"]["errorCount"], 0)

        fast_only = self.db.get_project_agent_metrics(pid_a, days=None, bot_id=bot_fast["id"])
        self.assertEqual(fast_only["summary"]["totalRuns"], 2)
        self.assertEqual(fast_only["summary"]["avgLatencyMs"], 400)

        # 3. Zero-trace deletion cleans agent_metrics
        self.db.delete_bot(bot_slow["id"])
        self.assertEqual(
            self.db.conn.execute("SELECT COUNT(*) FROM agent_metrics WHERE bot_id = ?", (bot_slow["id"],)).fetchone()[0],
            0,
        )
        self.db.delete_project_permanently(pid_a, confirm_permanent=True, confirm_name=proj_a["name"])
        self.assertEqual(
            self.db.conn.execute("SELECT COUNT(*) FROM agent_metrics WHERE project_id = ?", (pid_a,)).fetchone()[0],
            0,
        )
        self.assertEqual(self.db.get_project_agent_metrics(pid_b, days=None)["summary"]["totalRuns"], 1)

    def test_phase1_model_selection_and_deferred_mid_task_api_handover(self) -> None:
        """Phase 1: Verify per-bot model_override, inline provider model selection, and deferred mid-task API switching with full communication summary handover."""
        import db as db_mod

        # 1. Verify presets catalog & provider model updating
        self.assertIn("gemini", db_mod.PROVIDER_MODEL_PRESETS)
        self.assertIn("openrouter", db_mod.PROVIDER_MODEL_PRESETS)
        providers = self.db.list_providers()
        gemini_route = next(p for p in providers if p["provider_type"] == "gemini")
        openrouter_route = next(p for p in providers if p["model_id"] == "openrouter/free")

        self.db.update_provider(gemini_route["id"], {"api_key": "AIzaSyTestGeminiKey", "model_id": "gemini-2.5-flash"})
        self.db.update_provider(openrouter_route["id"], {"api_key": "sk-or-v1-testopenrouterkey"})

        updated_gemini = next(p for p in self.db.list_providers() if p["id"] == gemini_route["id"])
        self.assertEqual(updated_gemini["model_id"], "gemini-2.5-flash")

        # 2. Create a bot pinned to Gemini route with an explicit per-bot model_override
        bot = self.db.create_bot(
            {
                "name": "Phase1Coder",
                "role": "Lead Architect",
                "system_prompt": "Build modular systems.",
                "provider_id": gemini_route["id"],
                "model_override": "gemini-2.5-pro",
                "hierarchy_level": "Leader",
            }
        )
        self.assertEqual(bot["provider_id"], gemini_route["id"])
        self.assertEqual(bot["model_override"], "gemini-2.5-pro")
        self.assertFalse(bot["has_pending_switch"])

        project = self.db.list_projects()[0]
        chat = self.db.get_or_create_chat(bot["id"], project["id"], force_new=True)

        # 3. Verify brain honors per-bot model_override ("gemini-2.5-pro") over provider default ("gemini-2.5-flash")
        called_urls: list[str] = []
        captured_system_instructions: list[str] = []

        def fake_http_request(method: str, url: str, headers: dict, json_body: dict | None = None, timeout: float = 35.0):
            called_urls.append(url)
            payload = json_body or {}
            if "systemInstruction" in payload:
                parts = payload["systemInstruction"].get("parts", [])
                if parts:
                    captured_system_instructions.append(parts[0].get("text", ""))
                return (
                    200,
                    json.dumps(
                        {
                            "candidates": [
                                {"content": {"parts": [{"text": "Initial architecture plan ready using Gemini 2.5 Pro."}]}}
                            ]
                        }
                    ),
                )
            msgs = payload.get("messages", [])
            sys_msg = next((m.get("content", "") for m in msgs if m.get("role") == "system"), "")
            captured_system_instructions.append(sys_msg)
            return (
                200,
                json.dumps(
                    {
                        "choices": [
                            {
                                "message": {
                                    "role": "assistant",
                                    "content": "Continuing architecture smoothly on OpenRouter Qwen Coder with full handover context.",
                                }
                            }
                        ]
                    }
                ),
            )

        with patch.object(brain, "_http_request", side_effect=fake_http_request):
            turn1 = brain.handle_chat_turn(
                self.db,
                chat["id"],
                bot["id"],
                project["id"],
                "Design the core database schema for our multi-agent desktop app.",
                allow_background=False,
            )
        self.assertFalse(turn1.get("background"))
        self.assertTrue(any("gemini-2.5-pro" in u for u in called_urls))
        self.assertIn("gemini-2.5-pro", turn1["assistantMessage"]["model_trace"])

        # 4. Simulate mid-task API/model change while a task is running for this bot
        running_task = self.db.create_active_task(
            bot_id=bot["id"],
            chat_id=chat["id"],
            project_id=project["id"],
            goal="Auditing schema indexes",
        )
        self.assertTrue(self.db.is_bot_busy(bot["id"]))

        switch_res = self.db.assign_bot_api(
            bot_id=bot["id"],
            provider_id=openrouter_route["id"],
            model_override="qwen/qwen-2.5-coder-32b-instruct:free",
            chat_id=chat["id"],
        )
        self.assertEqual(switch_res["switch_status"], "queued")
        queued_bot = switch_res["bot"]
        # Active provider & model MUST NOT change mid-task
        self.assertEqual(queued_bot["provider_id"], gemini_route["id"])
        self.assertEqual(queued_bot["model_override"], "gemini-2.5-pro")
        # Pending fields must record the requested target
        self.assertTrue(queued_bot["has_pending_switch"])
        self.assertEqual(queued_bot["pending_provider_id"], openrouter_route["id"])
        self.assertEqual(queued_bot["pending_model_override"], "qwen/qwen-2.5-coder-32b-instruct:free")

        # 5. Complete the running task and apply the deferred switch automatically
        self.db.finish_active_task(running_task["id"], status="done", result="Done")
        self.assertFalse(self.db.is_bot_busy(bot["id"]))

        applied_res = self.db.apply_pending_bot_switch_if_needed(bot["id"], chat_id=chat["id"])
        self.assertIsNotNone(applied_res)
        self.assertEqual(applied_res["switch_status"], "applied")
        promoted_bot = applied_res["bot"]
        self.assertEqual(promoted_bot["provider_id"], openrouter_route["id"])
        self.assertEqual(promoted_bot["model_override"], "qwen/qwen-2.5-coder-32b-instruct:free")
        self.assertFalse(promoted_bot["has_pending_switch"])
        self.assertIsNone(promoted_bot["pending_provider_id"])
        self.assertIsNone(promoted_bot["pending_model_override"])

        # Verify Full Communication Handover Summary was generated and saved on the chat
        updated_chat = self.db.get_chat(chat["id"])
        self.assertIn("[Communication Handover Summary:", updated_chat["handover_summary"])
        self.assertIn("Design the core database schema", updated_chat["handover_summary"])
        self.assertIn("Initial architecture plan ready", updated_chat["handover_summary"])
        chat_messages = self.db.list_messages(chat["id"])
        self.assertTrue(any(m.get("model_trace") == "API Handover" for m in chat_messages))

        # 6. Next chat turn must route to the newly promoted OpenRouter API + model_override and feed the full handover summary
        with patch.object(brain, "_http_request", side_effect=fake_http_request):
            turn2 = brain.handle_chat_turn(
                self.db,
                chat["id"],
                bot["id"],
                project["id"],
                "Now add migration scripts for the schema.",
                allow_background=False,
            )
        self.assertIn("qwen/qwen-2.5-coder-32b-instruct:free", turn2["assistantMessage"]["model_trace"])
        self.assertTrue(
            any("Full Communication Handover Summary (From Previous API / Session):" in s for s in captured_system_instructions),
            "Expected full communication handover summary to be injected into system prompt of the new API",
        )

    def test_phase2_leader_governance_scoped_helper_and_team_work(self) -> None:
        """Phase 2: Verify Project Leader governance (leader_controlled vs designated_bot), Scoped Helper Bot self-assist guard, case-insensitive @BotName mention routing, 6-turn cap, and Pause/Resume/Stop controls."""
        project = self.db.create_project("Phase2 Governance Lab")
        pid = int(project["id"])

        leader = self.db.create_bot(
            {
                "name": "Commander",
                "role": "Project Leader",
                "hierarchy_level": "Leader",
                "project_id": pid,
            }
        )
        builder = self.db.create_bot(
            {
                "name": "Builder",
                "role": "Code Implementer",
                "hierarchy_level": "Specialist",
                "project_id": pid,
            }
        )
        helper = self.db.create_bot(
            {
                "name": "DebugHelper",
                "role": "Support Specialist",
                "hierarchy_level": "Specialist",
                "project_id": pid,
            }
        )

        # 1. Configure governance with Leader, rules, and Scoped Helper Bot (specific_range = [builder, helper])
        gov = self.db.update_project_governance(
            pid,
            {
                "leader_bot_id": leader["id"],
                "governance_mode": "leader_controlled",
                "designated_bot_id": None,
                "leader_rules": "1. Always write unit tests.\n2. Never modify production secrets.",
                "helper_bot_id": helper["id"],
                "helper_scope_mode": "specific_range",
                "helper_range_bot_ids": [builder["id"], helper["id"]],
            },
        )
        self.assertEqual(gov["leader_bot_id"], leader["id"])
        self.assertEqual(gov["helper_bot_id"], helper["id"])
        self.assertEqual(gov["helper_scope_mode"], "specific_range")
        # HARD RULE: Helper Bot ID is automatically stripped from helper_range_bot_ids and can NEVER assist itself
        self.assertNotIn(helper["id"], gov["helper_range_bot_ids"])
        self.assertIn(builder["id"], gov["helper_range_bot_ids"])

        self_check = self.db.is_bot_eligible_for_helper(pid, helper["id"])
        self.assertFalse(self_check["eligible"])
        self.assertIsNone(self_check["helperBot"])

        builder_check = self.db.is_bot_eligible_for_helper(pid, builder["id"])
        self.assertTrue(builder_check["eligible"])
        self.assertEqual(builder_check["helperBot"]["id"], helper["id"])

        leader_check = self.db.is_bot_eligible_for_helper(pid, leader["id"])
        self.assertFalse(leader_check["eligible"])

        # 2. Case-insensitive @BotName mention parser
        project_bots = self.db.list_bots(pid)
        matched = brain.parse_case_insensitive_bot_mention("Please delegate this to @bUiLdEr right away.", project_bots, exclude_bot_id=leader["id"])
        self.assertIsNotNone(matched)
        self.assertEqual(matched["id"], builder["id"])

        # 3. Team Work multi-turn run under Leader Control with 6-turn hard cap
        providers = self.db.list_providers()
        gemini_route = next(p for p in providers if p["provider_type"] == "gemini")
        self.db.update_provider(gemini_route["id"], {"api_key": "AIzaSyTeamWorkTestKey"})
        chat = self.db.get_or_create_chat(leader["id"], pid, force_new=True)

        turn_counter = {"count": 0}

        def fake_team_http(method: str, url: str, headers: dict, json_body: dict | None = None, timeout: float = 35.0):
            turn_counter["count"] += 1
            c = turn_counter["count"]
            if c == 1:
                text = "Leader plan ready. @builder please implement the schema module."
            elif c == 2:
                text = "Schema module implemented and verified with unit tests."
            else:
                text = "Final synthesis complete. [TEAM_WORK_COMPLETE]"
            return (
                200,
                json.dumps({"candidates": [{"content": {"parts": [{"text": text}]}}]}),
            )

        with patch.object(brain, "_http_request", side_effect=fake_team_http):
            tw_res = brain.start_team_work_session(
                self.db,
                project_id=pid,
                chat_id=chat["id"],
                goal="Build and verify the schema module",
                max_turns=99,  # verify clamped to hard cap of 6
                auto_run=False,  # run step-by-step so we can test Pause / Resume / Next Turn
            )
            run = tw_res["run"]
            self.assertEqual(run["max_turns"], 6)
            self.assertEqual(run["current_turn"], 0)
            self.assertEqual(run["status"], "paused")

            # Resume and execute step 1 (Leader), step 2 (Builder), step 3 (Leader completion)
            resumed = self.db.control_team_work_run(run["id"], "resume")
            self.assertEqual(resumed["status"], "running")

            step1 = brain.execute_team_work_steps(self.db, run["id"], steps_to_run=1)
            self.assertEqual(step1["run"]["current_turn"], 1)
            paused = self.db.control_team_work_run(run["id"], "pause")
            self.assertEqual(paused["status"], "paused")
            self.db.control_team_work_run(run["id"], "resume")

            step2 = brain.execute_team_work_steps(self.db, run["id"], steps_to_run=1)
            self.assertEqual(step2["run"]["current_turn"], 2)
            step3 = brain.execute_team_work_steps(self.db, run["id"], steps_to_run=2)
            self.assertEqual(step3["run"]["status"], "done")

    def test_phase3_global_search_workspace(self) -> None:
        """Phase 3: Verify unified Global Search across Chats, Workspace Files, and FTS5 Memories."""
        project = self.db.create_project("Phase3 Search Workspace")
        pid = int(project["id"])
        bot = self.db.create_bot({"name": "SearchBot", "project_id": pid})
        chat = self.db.get_or_create_chat(bot["id"], pid, force_new=True)

        self.db.insert_message(
            chat_id=chat["id"],
            role="assistant",
            content="Implemented quantum_flux_capacitor optimizer in the core engine.",
            sender_bot_id=bot["id"],
        )
        self.db.add_memory(
            fact="Always calibrate quantum_flux_capacitor before deployment",
            category="engineering",
            project_id=pid,
            bot_id=bot["id"],
        )
        ws_file = Path(project["workspace_path"]) / "quantum_notes.md"
        ws_file.write_text("# Quantum Notes\nThe quantum_flux_capacitor module runs at 99.9% efficiency.\n", encoding="utf-8")

        results = self.db.global_search_workspace("quantum_flux_capacitor", project_id=pid, limit=20)
        self.assertGreaterEqual(len(results["messages"]), 1)
        self.assertGreaterEqual(len(results["memories"]), 1)
        self.assertGreaterEqual(len(results["files"]), 1)
        self.assertGreaterEqual(results["total"], 3)

    def test_loopback_http_api_parity_and_path_traversal_guard(self) -> None:
        import http.client

        api = desktop_app.BotverseApi(self.db)
        server, port = desktop_app._start_loopback_http_server(api, ROOT / "ui", port=0)
        try:
            def req(method: str, path_url: str, body: dict | None = None) -> tuple[int, dict | list | bytes]:
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
                try:
                    headers = {"Content-Type": "application/json"} if body is not None else {}
                    payload = json.dumps(body).encode("utf-8") if body is not None else None
                    conn.request(method, path_url, body=payload, headers=headers)
                    resp = conn.getresponse()
                    raw = resp.read()
                    if resp.getheader("Content-Type", "").startswith("application/json"):
                        return resp.status, json.loads(raw.decode("utf-8"))
                    return resp.status, raw
                finally:
                    conn.close()

            status, boot = req("GET", "/api/bootstrap")
            self.assertEqual(status, 200)
            self.assertIn("projects", boot)

            # Create bot + reject duplicate in same project
            status, created_bot = req("POST", "/api/bots", {"name": "Loop  Bot", "project_id": 1})
            self.assertEqual(status, 201)
            self.assertEqual(created_bot["name"], "Loop Bot")

            status, dup_err = req("POST", "/api/bots", {"name": "loop bot", "project_id": 1})
            self.assertEqual(status, 400)
            self.assertIn("already exists", dup_err["error"].lower())

            # Update bot
            status, updated_bot = req("PATCH", f"/api/bots/{created_bot['id']}", {"description": "Loopback test"})
            self.assertEqual(status, 200)
            self.assertEqual(updated_bot["description"], "Loopback test")

            # Workspace file write & read + unknown /api route 404
            status, _ = req("POST", "/api/projects/1/file", {"path": "hello.txt", "content": "hi loopback"})
            self.assertEqual(status, 200)
            status, file_res = req("GET", "/api/projects/1/file?path=hello.txt")
            self.assertEqual(status, 200)
            self.assertEqual(file_res["content"], "hi loopback")
            status, _ = req("GET", "/api/does-not-exist")
            self.assertEqual(status, 404)

            # Memories CRUD
            status, mem_res = req("POST", "/api/memories", {"fact": "Loopback memory", "category": "test", "project_id": 1})
            self.assertEqual(status, 201)
            status, _ = req("DELETE", f"/api/memories/{mem_res['memory']['id']}")
            self.assertEqual(status, 200)

            # Backup + download + traversal protection
            status, bkp = req("POST", "/api/backup", {})
            self.assertEqual(status, 200)
            self.assertIn("/api/backup/download/", bkp["downloadUrl"])
            status, bkp_bytes = req("GET", bkp["downloadUrl"])
            self.assertEqual(status, 200)
            self.assertGreater(len(bkp_bytes), 0)
            status, _ = req("GET", "/api/backup/download/..%2Fmemory.db")
            self.assertEqual(status, 403)

            # Static asset ok vs static traversal blocked
            status, svg_bytes = req("GET", "/assets/botverse.svg")
            self.assertEqual(status, 200)
            self.assertIn(b"<svg", svg_bytes)
            status, _ = req("GET", "/assets/../db.py")
            self.assertEqual(status, 403)
            status, _ = req("GET", "/../db.py")
            self.assertEqual(status, 403)

            # Delete bot
            status, del_res = req("DELETE", f"/api/bots/{created_bot['id']}")
            self.assertEqual(status, 200)
            self.assertTrue(del_res["ok"])
        finally:
            server.shutdown()
            server.server_close()

    def test_lightpanda_module_dir_fallback_and_appimage_desktop(self) -> None:
        import shutil
        import subprocess

        fake_dir = self.base / "moddir"
        fake_dir.mkdir(parents=True, exist_ok=True)
        bin_name = "lightpanda.exe" if sys.platform == "win32" else "lightpanda"
        bundled_bin = fake_dir / bin_name
        bundled_bin.write_text("#!/bin/sh\necho 0.1.0\n", encoding="utf-8")
        if sys.platform != "win32":
            bundled_bin.chmod(0o755)

        prev_lp = os.environ.pop("LIGHTPANDA_PATH", None)
        try:
            with patch.object(browser, "__file__", str(fake_dir / "browser.py")):
                with patch.object(browser.shutil, "which", return_value=None):
                    hit = browser.find_lightpanda_binary()
            self.assertEqual(hit, str(bundled_bin))

            win_dir = self.base / "winmoddir"
            win_dir.mkdir(parents=True, exist_ok=True)
            win_cmd = win_dir / "lightpanda.cmd"
            win_cmd.write_text("@echo off\r\necho 1.1.0-mock\r\n", encoding="utf-8")
            with patch.object(browser, "_is_windows", return_value=True):
                with patch.object(browser, "__file__", str(win_dir / "browser.py")):
                    with patch.object(browser.shutil, "which", return_value=None):
                        cmd_hit = browser.find_lightpanda_binary()
                self.assertEqual(cmd_hit, str(win_cmd))
                wrapped = browser._build_subprocess_cmd(str(win_cmd), ["version"])
                self.assertEqual(wrapped[1:], ["/c", str(win_cmd), "version"])
        finally:
            if prev_lp is not None:
                os.environ["LIGHTPANDA_PATH"] = prev_lp

        if sys.platform != "win32":
            dist_dir = ROOT / "dist"
            existed_before = dist_dir.exists()
            try:
                env = {**os.environ, "PATH": "/usr/bin:/bin"}
                proc = subprocess.run(
                    ["bash", str(ROOT / "scripts" / "build_linux_appimage.sh")],
                    cwd=str(ROOT),
                    env=env,
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertEqual(proc.returncode, 0, proc.stderr)
                staged_desktop = (dist_dir / "AppDir" / "botverse.desktop").read_text(encoding="utf-8")
                self.assertIn("Exec=AppRun", staged_desktop)
                self.assertIn("Icon=botverse", staged_desktop)
                self.assertNotIn("__BOTVERSE_DIR__", staged_desktop)
                apprun = (dist_dir / "AppDir" / "AppRun").read_text(encoding="utf-8")
                self.assertIn("LIGHTPANDA_PATH", apprun)
                self.assertIn("usr/lib/python/site-packages", apprun)
                self.assertTrue((dist_dir / "AppDir" / ".DirIcon").is_file())
            finally:
                appdir = dist_dir / "AppDir"
                if appdir.exists():
                    shutil.rmtree(appdir, ignore_errors=True)
                if not existed_before and dist_dir.exists() and not any(dist_dir.iterdir()):
                    dist_dir.rmdir()

    def test_agent_personality_persistence_and_hidden_prompt_and_thread_search_ui(self) -> None:
        proj = self.db.list_projects()[0]
        created = self.db.create_bot(
            {
                "project_id": proj["id"],
                "name": "WitBot",
                "system_prompt": "Keep code clean.",
                "personality": "SARCASTIC",
            }
        )
        self.assertEqual(created["personality"], "sarcastic")
        self.assertEqual(created["system_prompt"], "Keep code clean.")

        # Unknown personality normalizes safely to neutral
        neutral_bot = self.db.create_bot(
            {
                "project_id": proj["id"],
                "name": "FallbackBot",
                "personality": "invalid-tone",
            }
        )
        self.assertEqual(neutral_bot["personality"], "neutral")

        # Update personality cleanly without touching visible system_prompt
        updated = self.db.update_bot(created["id"], {"personality": "stoic"})
        self.assertEqual(updated["personality"], "stoic")
        self.assertEqual(updated["system_prompt"], "Keep code clean.")

        # Hidden tone instruction is injected in brain._assemble_system_instruction
        sys_stoic = brain._assemble_system_instruction(
            bot=updated,
            workspace_dir=Path(proj["workspace_path"]),
            verbosity="concise",
            rolling_summary="",
            recalled_memories=[],
            skills_markdown=[],
            all_bots=self.db.list_bots(),
        )
        self.assertIn("Tone & Persona (Internal", sys_stoic)
        self.assertIn("stoic composure", sys_stoic.lower())
        self.assertIn("Keep code clean.", sys_stoic)

        sys_neutral = brain._assemble_system_instruction(
            bot=neutral_bot,
            workspace_dir=Path(proj["workspace_path"]),
            verbosity="concise",
            rolling_summary="",
            recalled_memories=[],
            skills_markdown=[],
            all_bots=self.db.list_bots(),
        )
        self.assertNotIn("Tone & Persona (Internal", sys_neutral)

        # Verify local thread search bar and personality dropdown exist in desktop UI
        html = (ROOT / "ui" / "index.html").read_text(encoding="utf-8")
        self.assertIn('id="input-thread-search"', html)
        self.assertIn('id="creator-bot-personality"', html)
        js = (ROOT / "ui" / "app.js").read_text(encoding="utf-8")
        self.assertIn("threadSearchQuery", js)
        self.assertIn("messageMatchesThreadQuery", js)
        self.assertIn("function isBotWorking(", js)

    def test_cross_platform_packaging_and_runtime_compatibility(self) -> None:
        repo_root = ROOT.parent

        # 1. Windows .exe PyInstaller build configuration & launcher
        win_builder = (ROOT / "scripts" / "build_windows_exe.py").read_text(encoding="utf-8")
        self.assertIn("--collect-data", win_builder)
        self.assertIn("--collect-binaries", win_builder)
        self.assertIn("webview.platforms.edgechromium", win_builder)
        self.assertIn("webview.platforms.winforms", win_builder)
        self.assertIn("certifi", win_builder)

        win_bat = (ROOT / "scripts" / "launch_windows.bat").read_text(encoding="utf-8")
        self.assertIn("py -3", win_bat)
        self.assertIn("requirements.txt", win_bat)

        # Verify windowed Windows null stdio stream guard
        orig_stdout, orig_stderr = sys.stdout, sys.stderr
        try:
            sys.stdout = None  # type: ignore[assignment]
            sys.stderr = None  # type: ignore[assignment]
            desktop_app._ensure_stdio_streams()
            self.assertIsNotNone(sys.stdout)
            self.assertIsNotNone(sys.stderr)
        finally:
            if sys.stdout is not orig_stdout and sys.stdout is not None:
                sys.stdout.close()
            if sys.stderr is not orig_stderr and sys.stderr is not None:
                sys.stderr.close()
            sys.stdout = orig_stdout
            sys.stderr = orig_stderr

        # Verify CREATE_NO_WINDOW helper on win32 simulation
        with patch.object(browser.sys, "platform", "win32"):
            kwargs = browser._win_no_window_kwargs()
            self.assertIn("creationflags", kwargs)

        # 2. Linux Flatpak manifest & portal permissions
        flatpak_yml = (repo_root / ".github" / "workflows" / "release-flatpak.yml").read_text(encoding="utf-8")
        self.assertIn("app-id: io.github.sharpertechno.Botverse", flatpak_yml)
        self.assertIn("org.gnome.Platform", flatpak_yml)
        self.assertIn("--talk-name=org.freedesktop.portal.Desktop", flatpak_yml)
        self.assertIn("--talk-name=org.freedesktop.portal.OpenURI", flatpak_yml)
        self.assertIn("--share=network", flatpak_yml)
        self.assertIn("--filesystem=home", flatpak_yml)


if __name__ == "__main__":
    unittest.main()






