# Botverse Desktop (Python + pywebview)

> [!NOTE]
> **Linux-Only & Open for Testing:** Botverse Desktop currently targets **Linux only** (tested on Debian / Ubuntu and Flatpak). It is open for community testing—if you hit any bugs, freezes, or layout issues, please open an issue on GitHub with your Linux distro and steps to reproduce.

Lightweight, local-first multi-agent AI workspace engineered for Linux (GTK3 + WebKit2GTK, XFCE/X11, 4 GB RAM ceiling).

## Architecture
- **UI:** Zero-dependency vanilla HTML, CSS, and JavaScript under `ui/` rendered natively in GTK3 + WebKit2GTK on Linux.
- **Storage:** XDG-compliant SQLite in WAL mode with FTS5 semantic memory at `~/.config/Botverse/memory.db` (or `$BOTVERSE_CONFIG_DIR`).
- **API Keys:** Stored locally in `~/.config/Botverse/api_keys.md` (`0600` owner-only, excluded from SQLite backups). Edit through **Settings → API Keys** or directly in `api_keys.md`.
- **Workspaces:** Isolated project folders under `~/BotverseWorkspace/<Project>/` (or `$BOTVERSE_WORKSPACE_DIR`).
- **Notifications:** OS-native alerts via `notify-send` (Linux), `osascript` (macOS), or PowerShell (Windows) with zero extra Python RAM or dbus wheel dependencies.
- **Integrated GPU Acceleration:** Automatically detects integrated GPUs (Intel Iris/UHD, AMD Radeon APU, Apple Metal, plus safe GL fallback on legacy Intel HD 3000/4000), pins hybrid laptops to the iGPU (`DRI_PRIME=0`), enables VA-API & WebKit2GTK hardware compositing, tunes local AI GPU layer offloading, and lets you switch `Auto / Hardware / Software` in **Settings → General**.
- **Local Models & Per-Bot APIs:** Drag and drop `.gguf` or Ollama `Modelfile` files directly into chat or **Settings → API Keys**, scan running Ollama / `llama.cpp` endpoints, and assign a dedicated API or local model to each bot.

## Quick Start on Debian XFCE
```bash
git clone https://github.com/Haavishh/Botverse.git
cd Botverse/botverse_desktop
chmod +x scripts/setup_debian_xfce.sh scripts/launch_linux.sh scripts/install_lightpanda.sh
./scripts/setup_debian_xfce.sh   # Also installs Lightpanda headless virtual browser
./scripts/launch_linux.sh
```