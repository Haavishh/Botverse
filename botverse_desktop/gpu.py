"""Linux Integrated GPU Detection, WebKit2GTK Acceleration & Local AI Offload Tuning."""

from __future__ import annotations

import os
import platform
from pathlib import Path
from typing import Any

# Intel PCI vendor ID & known device ID prefixes
_INTEL_VENDOR = "0x8086"
_AMD_VENDOR = "0x1002"
_NVIDIA_VENDOR = "0x10de"

# Intel Arc discrete PCI device prefixes (Alchemist / Battlemage / DG1)
_INTEL_DISCRETE_PREFIXES = ("0x4905", "0x569", "0x56a", "0x56b", "0x56c", "0xe20", "0xe21")

# Pre-Gen8 Intel iGPUs (Gen4-Haswell: HD 2000/3000/4000/4400/4600) where Mesa crocus/i965
# works well for GL compositing but WebKit2GTK DMA-BUF zero-copy often triggers black frames on X11.
_INTEL_LEGACY_IGPU_PREFIXES = (
    "0x004",
    "0x010",
    "0x011",
    "0x012",
    "0x015",
    "0x016",
    "0x040",
    "0x041",
    "0x042",
    "0x0a0",
    "0x0a1",
    "0x0a2",
    "0x0d2",
    "0x2a0",
    "0x2a1",
    "0x2a4",
    "0x2e0",
    "0x2e1",
    "0x2e2",
    "0x2e3",
    "0x2e4",
    "0x2e9",
)

_SOC_IGPU_DRIVERS = {
    "asahi",
    "etnaviv",
    "freedreno",
    "lima",
    "mediatek",
    "meson",
    "msm",
    "panfrost",
    "panthor",
    "rockchip",
    "sun4i-drm",
    "tegra",
    "v3d",
    "vc4",
}

_VIRTUAL_DRIVERS = {
    "bochs-drm",
    "cirrus",
    "qxl",
    "simpledrm",
    "vgem",
    "virtio-pci",
    "virtio_gpu",
    "vmwgfx",
}


def _read_text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="ignore").strip()
    except OSError:
        return ""


def _read_int(path: Path) -> int | None:
    raw = _read_text(path)
    if not raw:
        return None
    try:
        return int(raw, 0)
    except ValueError:
        return None


def _parse_uevent(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in _read_text(path).splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip()
    return out


def _has_accessible_render_node(dri_root: Path) -> bool:
    if not dri_root.exists():
        return False
    for entry in sorted(dri_root.glob("renderD*")):
        if os.access(entry, os.R_OK):
            return True
    return False


def _classify_drm_card(card_dir: Path) -> dict[str, Any] | None:
    device_dir = card_dir / "device"
    if not device_dir.exists():
        return None

    vendor = _read_text(device_dir / "vendor").lower()
    device_id = _read_text(device_dir / "device").lower()
    uevent = _parse_uevent(device_dir / "uevent")
    driver = uevent.get("DRIVER", "").lower()
    boot_vga = _read_int(device_dir / "boot_vga") == 1

    if driver in _VIRTUAL_DRIVERS:
        return {
            "card": card_dir.name,
            "vendor": vendor or "virtual",
            "device_id": device_id,
            "driver": driver,
            "kind": "software",
            "name": f"Virtual GPU ({driver})",
            "boot_vga": boot_vga,
            "legacy_igpu": False,
            "supports_compute": False,
        }

    if vendor == _INTEL_VENDOR or driver in ("i915", "xe"):
        is_discrete = any(device_id.startswith(pref) for pref in _INTEL_DISCRETE_PREFIXES)
        if is_discrete:
            return {
                "card": card_dir.name,
                "vendor": "intel",
                "device_id": device_id,
                "driver": driver or "xe",
                "kind": "discrete",
                "name": "Intel Arc Discrete GPU",
                "boot_vga": boot_vga,
                "legacy_igpu": False,
                "supports_compute": True,
            }
        is_legacy = any(device_id.startswith(pref) for pref in _INTEL_LEGACY_IGPU_PREFIXES)
        return {
            "card": card_dir.name,
            "vendor": "intel",
            "device_id": device_id,
            "driver": driver or "i915",
            "kind": "integrated",
            "name": "Intel HD Integrated Graphics" if is_legacy else "Intel Integrated Graphics (Iris/UHD)",
            "boot_vga": boot_vga,
            "legacy_igpu": is_legacy,
            "supports_compute": not is_legacy,
        }

    if vendor == _AMD_VENDOR or driver in ("amdgpu", "radeon"):
        vram_bytes = _read_int(device_dir / "mem_info_vram_total")
        gtt_bytes = _read_int(device_dir / "mem_info_gtt_total")
        # Integrated AMD APUs share system RAM via GTT (typically gtt >= vram and vram <= 4 GiB)
        is_apu = bool(
            (vram_bytes is not None and gtt_bytes is not None and gtt_bytes >= vram_bytes and vram_bytes <= 4 * 1024**3)
            or (boot_vga and (vram_bytes is None or vram_bytes <= 4 * 1024**3))
        )
        is_legacy = driver == "radeon"
        kind = "integrated" if is_apu else "discrete"
        return {
            "card": card_dir.name,
            "vendor": "amd",
            "device_id": device_id,
            "driver": driver or "amdgpu",
            "kind": kind,
            "name": "AMD Radeon Integrated Graphics" if kind == "integrated" else "AMD Radeon Discrete GPU",
            "boot_vga": boot_vga,
            "legacy_igpu": is_legacy,
            "supports_compute": not is_legacy,
        }

    if vendor == _NVIDIA_VENDOR or driver in ("nvidia", "nouveau"):
        return {
            "card": card_dir.name,
            "vendor": "nvidia",
            "device_id": device_id,
            "driver": driver or "nvidia",
            "kind": "discrete",
            "name": "NVIDIA Discrete GPU",
            "boot_vga": boot_vga,
            "legacy_igpu": False,
            "supports_compute": driver != "nouveau",
        }

    if driver in _SOC_IGPU_DRIVERS:
        return {
            "card": card_dir.name,
            "vendor": driver,
            "device_id": device_id,
            "driver": driver,
            "kind": "integrated",
            "name": f"Integrated SoC GPU ({driver})",
            "boot_vga": boot_vga,
            "legacy_igpu": False,
            "supports_compute": False,
        }

    return None


def detect_gpu_profile(
    *,
    drm_root: str | Path = "/sys/class/drm",
    dri_root: str | Path = "/dev/dri",
    gpu_mode: str | None = None,
    system_name: str | None = None,
) -> dict[str, Any]:
    """Detect installed GPUs and choose optimal settings favoring integrated GPU efficiency & stability."""
    sys_name = system_name or platform.system()
    requested_mode = str(gpu_mode or os.environ.get("BOTVERSE_GPU_MODE") or "auto").strip().lower()
    if requested_mode not in ("auto", "hardware", "software"):
        requested_mode = "auto"

    if sys_name == "Darwin":
        return {
            "platform": sys_name,
            "gpu_mode": requested_mode,
            "has_integrated_gpu": True,
            "has_discrete_gpu": False,
            "has_render_node": True,
            "selected_name": "Apple Integrated GPU (Metal)",
            "selected_vendor": "apple",
            "selected_driver": "metal",
            "selected_kind": "integrated",
            "accel_mode": "software" if requested_mode == "software" else "full-igpu",
            "supports_compute": requested_mode != "software",
            "legacy_igpu": False,
            "cards": [],
        }

    if sys_name != "Linux":
        return {
            "platform": sys_name,
            "gpu_mode": requested_mode,
            "has_integrated_gpu": False,
            "has_discrete_gpu": False,
            "has_render_node": True,
            "selected_name": "System Hardware GPU",
            "selected_vendor": "system",
            "selected_driver": "native",
            "selected_kind": "integrated",
            "accel_mode": "software" if requested_mode == "software" else "full-hardware",
            "supports_compute": False,
            "legacy_igpu": False,
            "cards": [],
        }

    drm_path = Path(drm_root)
    dri_path = Path(dri_root)
    has_render_node = _has_accessible_render_node(dri_path)

    cards: list[dict[str, Any]] = []
    if drm_path.exists():
        for entry in sorted(drm_path.iterdir(), key=lambda p: p.name):
            name = entry.name
            if not name.startswith("card") or "-" in name:
                continue
            classified = _classify_drm_card(entry)
            if classified:
                cards.append(classified)

    integrated_cards = [c for c in cards if c["kind"] == "integrated"]
    discrete_cards = [c for c in cards if c["kind"] == "discrete"]

    # Prefer the integrated GPU (boot_vga first) for optimal desktop responsiveness & battery efficiency
    selected: dict[str, Any] | None = None
    if integrated_cards:
        integrated_cards.sort(key=lambda c: (not c["boot_vga"], c["legacy_igpu"], c["card"]))
        selected = integrated_cards[0]
    elif discrete_cards:
        discrete_cards.sort(key=lambda c: (not c["boot_vga"], c["card"]))
        selected = discrete_cards[0]
    elif cards:
        selected = cards[0]

    if requested_mode == "software":
        accel_mode = "software"
    elif requested_mode == "hardware":
        accel_mode = "full-igpu" if selected and selected["kind"] == "integrated" else "full-hardware"
    else:
        if not selected or not has_render_node or selected["kind"] == "software":
            accel_mode = "software"
        elif selected["kind"] == "integrated":
            accel_mode = "gl-igpu-safe" if selected["legacy_igpu"] else "full-igpu"
        elif selected["vendor"] == "nvidia":
            accel_mode = "gl-discrete-safe"
        else:
            accel_mode = "full-discrete"

    supports_compute = bool(
        requested_mode != "software"
        and has_render_node
        and any(c.get("supports_compute") for c in (integrated_cards or discrete_cards))
    )

    return {
        "platform": sys_name,
        "gpu_mode": requested_mode,
        "has_integrated_gpu": bool(integrated_cards),
        "has_discrete_gpu": bool(discrete_cards),
        "has_render_node": has_render_node,
        "selected_name": selected["name"] if selected else "Software Renderer (CPU)",
        "selected_vendor": selected["vendor"] if selected else "software",
        "selected_driver": selected["driver"] if selected else "llvmpipe",
        "selected_kind": selected["kind"] if selected else "software",
        "accel_mode": accel_mode,
        "supports_compute": supports_compute,
        "legacy_igpu": bool(selected["legacy_igpu"]) if selected else False,
        "cards": cards,
    }


def compute_linux_webview_env_updates(profile: dict[str, Any]) -> dict[str, str]:
    """Compute WebKit2GTK + Mesa/VAAPI environment variables tailored to the detected GPU profile."""
    if profile.get("platform") != "Linux":
        return {}

    accel_mode = profile.get("accel_mode", "software")
    env_updates: dict[str, str] = {}

    if accel_mode == "software":
        env_updates["WEBKIT_DISABLE_COMPOSITING_MODE"] = "1"
        env_updates["WEBKIT_DISABLE_DMABUF_RENDERER"] = "1"
        return env_updates

    if accel_mode in ("gl-igpu-safe", "gl-discrete-safe"):
        # Use hardware GL/EGL compositing on the iGPU while avoiding unstable DMA-BUF zero-copy paths
        env_updates["WEBKIT_DISABLE_COMPOSITING_MODE"] = "0"
        env_updates["WEBKIT_FORCE_COMPOSITING_MODE"] = "1"
        env_updates["WEBKIT_DISABLE_DMABUF_RENDERER"] = "1"
    else:
        # Full modern hardware acceleration (compositing + DMA-BUF zero-copy)
        env_updates["WEBKIT_DISABLE_COMPOSITING_MODE"] = "0"
        env_updates["WEBKIT_FORCE_COMPOSITING_MODE"] = "1"
        env_updates["WEBKIT_DISABLE_DMABUF_RENDERER"] = "0"

    # On hybrid dual-GPU systems, explicitly pin WebKit/Mesa to the integrated GPU (DRI_PRIME=0)
    if profile.get("has_integrated_gpu") and profile.get("has_discrete_gpu"):
        env_updates["DRI_PRIME"] = "0"

    # Enable native Intel VA-API hardware media decode on integrated Intel GPUs
    if profile.get("selected_vendor") == "intel" and profile.get("selected_kind") == "integrated":
        env_updates["LIBVA_DRIVER_NAME"] = "i965" if profile.get("legacy_igpu") else "iHD"

    return env_updates


def configure_linux_gpu_env(
    *,
    gpu_mode: str | None = None,
    drm_root: str | Path = "/sys/class/drm",
    dri_root: str | Path = "/dev/dri",
) -> dict[str, Any]:
    """Detect Linux GPU capabilities and apply optimal WebKit2GTK/Mesa env vars without overriding explicit user env."""
    profile = detect_gpu_profile(drm_root=drm_root, dri_root=dri_root, gpu_mode=gpu_mode)
    updates = compute_linux_webview_env_updates(profile)
    for key, val in updates.items():
        os.environ.setdefault(key, val)
    return profile


def build_local_ai_gpu_options(max_ram_mb: int, num_ctx: int, profile: dict[str, Any] | None = None) -> dict[str, Any]:
    """Build Ollama/llama.cpp inference options tuned for integrated GPU unified memory and offload."""
    prof = profile if profile is not None else detect_gpu_profile()
    safe_ram_mb = max(512, int(max_ram_mb or 4096))
    opts: dict[str, Any] = {
        "num_ctx": int(num_ctx),
        "use_mmap": True,
    }
    if prof.get("gpu_mode") == "software":
        opts["num_gpu"] = 0
        return opts

    if prof.get("supports_compute"):
        # Offload all supported model layers to the iGPU/dGPU; enable low_vram on <=4GB shared-memory ceilings
        opts["num_gpu"] = 99
        if safe_ram_mb <= 4096:
            opts["low_vram"] = True
    return opts
