#!/usr/bin/env python3
"""Build a standalone <35 MB Windows 10/11 (and Windows 8.1+ with Evergreen WebView2) Botverse.exe.

Architecture note:
- Uses Evergreen WebView2 (edgechromium) with automatic fallback to the Embedded Local Loopback Server
  in the user's default browser when WebView2 is absent.
- Excludes heavy Qt, PyQt, PySide, CEF, and unused stdlib/test modules so the resulting executable
  stays under 35 MB.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent

EXCLUDED_MODULES = [
    "PyQt5",
    "PyQt6",
    "PySide2",
    "PySide6",
    "cefpython3",
    "tkinter",
    "unittest",
    "pydoc",
    "doctest",
    "matplotlib",
    "numpy",
    "pandas",
    "scipy",
]


HIDDEN_IMPORTS = [
    "webview.platforms.edgechromium",
    "webview.platforms.winforms",
    "httpx",
    "httpcore",
    "h11",
    "anyio",
    "idna",
    "sniffio",
    "certifi",
    "pypdf",
    "clr",
]


def build_windows_exe() -> int:
    sep = ";" if os.name == "nt" else ":"
    ui_arg = f"{ROOT_DIR / 'ui'}{sep}ui"
    assets_arg = f"{ROOT_DIR / 'assets'}{sep}assets"

    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onefile",
        "--windowed",
        "--name",
        "Botverse",
        "--add-data",
        ui_arg,
        "--add-data",
        assets_arg,
        "--collect-data",
        "webview",
        "--collect-binaries",
        "webview",
        "--collect-data",
        "certifi",
        "--paths",
        str(ROOT_DIR),
    ]
    ico_path = ROOT_DIR / "assets" / "botverse.ico"
    if ico_path.is_file():
        cmd.extend(["--icon", str(ico_path)])
    for imp in HIDDEN_IMPORTS:
        cmd.extend(["--hidden-import", imp])
    lp_exe = ROOT_DIR / "lightpanda.exe"
    if lp_exe.is_file():
        cmd.extend(["--add-binary", f"{lp_exe}{sep}."])
    for mod in EXCLUDED_MODULES:
        cmd.extend(["--exclude-module", mod])
    cmd.append(str(ROOT_DIR / "app.py"))

    print("Running PyInstaller (<35 MB WebView2 + Loopback Server target):")
    print(" ".join(cmd))
    return subprocess.call(cmd, cwd=str(ROOT_DIR))


if __name__ == "__main__":
    raise SystemExit(build_windows_exe())
