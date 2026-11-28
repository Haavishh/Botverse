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
- **Intel HD Graphics Compatibility:** Automatically disables WebKit2GTK DMA-BUF/hardware compositing on Linux before launching the window to prevent black screens on older GPUs.

## Quick Start on Debian XFCE
```bash
git clone https://github.com/Haavishh/Botverse.git
cd Botverse/botverse_desktop
chmod +x scripts/setup_debian_xfce.sh scripts/launch_linux.sh scripts/install_lightpanda.sh
./scripts/setup_debian_xfce.sh   # Also installs Lightpanda headless virtual browser
./scripts/launch_linux.sh
```