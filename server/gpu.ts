import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type GpuMode = 'auto' | 'hardware' | 'software';

export interface DetectedGpuCard {
  card: string;
  vendor: string;
  device_id: string;
  driver: string;
  kind: 'integrated' | 'discrete' | 'software';
  name: string;
  boot_vga: boolean;
  legacy_igpu: boolean;
  supports_compute: boolean;
}

export interface GpuProfile {
  platform: string;
  gpu_mode: GpuMode;
  has_integrated_gpu: boolean;
  has_discrete_gpu: boolean;
  has_render_node: boolean;
  selected_name: string;
  selected_vendor: string;
  selected_driver: string;
  selected_kind: 'integrated' | 'discrete' | 'software';
  accel_mode: 'full-igpu' | 'gl-igpu-safe' | 'full-discrete' | 'gl-discrete-safe' | 'full-hardware' | 'software';
  supports_compute: boolean;
  legacy_igpu: boolean;
  cards: DetectedGpuCard[];
}

const INTEL_VENDOR = '0x8086';
const AMD_VENDOR = '0x1002';
const NVIDIA_VENDOR = '0x10de';

const INTEL_DISCRETE_PREFIXES = ['0x4905', '0x569', '0x56a', '0x56b', '0x56c', '0xe20', '0xe21'];
const INTEL_LEGACY_IGPU_PREFIXES = [
  '0x004',
  '0x010',
  '0x011',
  '0x012',
  '0x015',
  '0x016',
  '0x040',
  '0x041',
  '0x042',
  '0x0a0',
  '0x0a1',
  '0x0a2',
  '0x0d2',
  '0x2a0',
  '0x2a1',
  '0x2a4',
  '0x2e0',
  '0x2e1',
  '0x2e2',
  '0x2e3',
  '0x2e4',
  '0x2e9',
];

const SOC_IGPU_DRIVERS = new Set([
  'asahi',
  'etnaviv',
  'freedreno',
  'lima',
  'mediatek',
  'meson',
  'msm',
  'panfrost',
  'panthor',
  'rockchip',
  'sun4i-drm',
  'tegra',
  'v3d',
  'vc4',
]);

const VIRTUAL_DRIVERS = new Set([
  'bochs-drm',
  'cirrus',
  'qxl',
  'simpledrm',
  'vgem',
  'virtio-pci',
  'virtio_gpu',
  'vmwgfx',
]);

function readTextSafe(filePath: string): string {
  try {
    return fs.readFileSync(filePath, 'utf8').trim();
  } catch {
    return '';
  }
}

function readIntSafe(filePath: string): number | null {
  const raw = readTextSafe(filePath);
  if (!raw) return null;
  const val = Number(raw);
  return Number.isFinite(val) ? val : null;
}

function parseUevent(filePath: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readTextSafe(filePath).split(/\r?\n/)) {
    const idx = line.indexOf('=');
    if (idx > 0) {
      out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
  }
  return out;
}

function hasAccessibleRenderNode(driRoot: string): boolean {
  try {
    const entries = fs.readdirSync(driRoot);
    for (const name of entries) {
      if (!name.startsWith('renderD')) continue;
      try {
        fs.accessSync(path.join(driRoot, name), fs.constants.R_OK);
        return true;
      } catch {
        // continue checking other render nodes
      }
    }
  } catch {
    return false;
  }
  return false;
}

function classifyDrmCard(cardDir: string, cardName: string): DetectedGpuCard | null {
  const deviceDir = path.join(cardDir, 'device');
  if (!fs.existsSync(deviceDir)) return null;

  const vendor = readTextSafe(path.join(deviceDir, 'vendor')).toLowerCase();
  const deviceId = readTextSafe(path.join(deviceDir, 'device')).toLowerCase();
  const uevent = parseUevent(path.join(deviceDir, 'uevent'));
  const driver = (uevent.DRIVER || '').toLowerCase();
  const bootVga = readIntSafe(path.join(deviceDir, 'boot_vga')) === 1;

  if (VIRTUAL_DRIVERS.has(driver)) {
    return {
      card: cardName,
      vendor: vendor || 'virtual',
      device_id: deviceId,
      driver,
      kind: 'software',
      name: `Virtual GPU (${driver})`,
      boot_vga: bootVga,
      legacy_igpu: false,
      supports_compute: false,
    };
  }

  if (vendor === INTEL_VENDOR || driver === 'i915' || driver === 'xe') {
    const isDiscrete = INTEL_DISCRETE_PREFIXES.some((p) => deviceId.startsWith(p));
    if (isDiscrete) {
      return {
        card: cardName,
        vendor: 'intel',
        device_id: deviceId,
        driver: driver || 'xe',
        kind: 'discrete',
        name: 'Intel Arc Discrete GPU',
        boot_vga: bootVga,
        legacy_igpu: false,
        supports_compute: true,
      };
    }
    const isLegacy = INTEL_LEGACY_IGPU_PREFIXES.some((p) => deviceId.startsWith(p));
    return {
      card: cardName,
      vendor: 'intel',
      device_id: deviceId,
      driver: driver || 'i915',
      kind: 'integrated',
      name: isLegacy ? 'Intel HD Integrated Graphics' : 'Intel Integrated Graphics (Iris/UHD)',
      boot_vga: bootVga,
      legacy_igpu: isLegacy,
      supports_compute: !isLegacy,
    };
  }

  if (vendor === AMD_VENDOR || driver === 'amdgpu' || driver === 'radeon') {
    const vramBytes = readIntSafe(path.join(deviceDir, 'mem_info_vram_total'));
    const gttBytes = readIntSafe(path.join(deviceDir, 'mem_info_gtt_total'));
    const fourGiB = 4 * 1024 * 1024 * 1024;
    const isApu = Boolean(
      (vramBytes !== null && gttBytes !== null && gttBytes >= vramBytes && vramBytes <= fourGiB) ||
        (bootVga && (vramBytes === null || vramBytes <= fourGiB)),
    );
    const isLegacy = driver === 'radeon';
    const kind = isApu ? 'integrated' : 'discrete';
    return {
      card: cardName,
      vendor: 'amd',
      device_id: deviceId,
      driver: driver || 'amdgpu',
      kind,
      name: kind === 'integrated' ? 'AMD Radeon Integrated Graphics' : 'AMD Radeon Discrete GPU',
      boot_vga: bootVga,
      legacy_igpu: isLegacy,
      supports_compute: !isLegacy,
    };
  }

  if (vendor === NVIDIA_VENDOR || driver === 'nvidia' || driver === 'nouveau') {
    return {
      card: cardName,
      vendor: 'nvidia',
      device_id: deviceId,
      driver: driver || 'nvidia',
      kind: 'discrete',
      name: 'NVIDIA Discrete GPU',
      boot_vga: bootVga,
      legacy_igpu: false,
      supports_compute: driver !== 'nouveau',
    };
  }

  if (SOC_IGPU_DRIVERS.has(driver)) {
    return {
      card: cardName,
      vendor: driver,
      device_id: deviceId,
      driver,
      kind: 'integrated',
      name: `Integrated SoC GPU (${driver})`,
      boot_vga: bootVga,
      legacy_igpu: false,
      supports_compute: false,
    };
  }

  return null;
}

export function detectGpuProfile(opts?: {
  drmRoot?: string;
  driRoot?: string;
  gpuMode?: string | null;
  platformName?: string;
}): GpuProfile {
  const plat = opts?.platformName ?? os.platform();
  const rawMode = String(opts?.gpuMode ?? process.env.BOTVERSE_GPU_MODE ?? 'auto')
    .trim()
    .toLowerCase();
  const gpuMode: GpuMode = rawMode === 'hardware' || rawMode === 'software' ? rawMode : 'auto';

  if (plat === 'darwin') {
    return {
      platform: plat,
      gpu_mode: gpuMode,
      has_integrated_gpu: true,
      has_discrete_gpu: false,
      has_render_node: true,
      selected_name: 'Apple Integrated GPU (Metal)',
      selected_vendor: 'apple',
      selected_driver: 'metal',
      selected_kind: 'integrated',
      accel_mode: gpuMode === 'software' ? 'software' : 'full-igpu',
      supports_compute: gpuMode !== 'software',
      legacy_igpu: false,
      cards: [],
    };
  }

  if (plat !== 'linux') {
    return {
      platform: plat,
      gpu_mode: gpuMode,
      has_integrated_gpu: false,
      has_discrete_gpu: false,
      has_render_node: true,
      selected_name: 'System Hardware GPU',
      selected_vendor: 'system',
      selected_driver: 'native',
      selected_kind: 'integrated',
      accel_mode: gpuMode === 'software' ? 'software' : 'full-hardware',
      supports_compute: false,
      legacy_igpu: false,
      cards: [],
    };
  }

  const drmRoot = opts?.drmRoot ?? '/sys/class/drm';
  const driRoot = opts?.driRoot ?? '/dev/dri';
  const hasRenderNode = hasAccessibleRenderNode(driRoot);
  const cards: DetectedGpuCard[] = [];

  try {
    const entries = fs.readdirSync(drmRoot).sort();
    for (const name of entries) {
      if (!name.startsWith('card') || name.includes('-')) continue;
      const card = classifyDrmCard(path.join(drmRoot, name), name);
      if (card) cards.push(card);
    }
  } catch {
    // DRM sysfs unavailable in container/headless host
  }

  const integratedCards = cards.filter((c) => c.kind === 'integrated');
  const discreteCards = cards.filter((c) => c.kind === 'discrete');

  let selected: DetectedGpuCard | null = null;
  if (integratedCards.length > 0) {
    integratedCards.sort((a, b) => Number(b.boot_vga) - Number(a.boot_vga) || Number(a.legacy_igpu) - Number(b.legacy_igpu) || a.card.localeCompare(b.card));
    selected = integratedCards[0];
  } else if (discreteCards.length > 0) {
    discreteCards.sort((a, b) => Number(b.boot_vga) - Number(a.boot_vga) || a.card.localeCompare(b.card));
    selected = discreteCards[0];
  } else if (cards.length > 0) {
    selected = cards[0];
  }

  let accelMode: GpuProfile['accel_mode'];
  if (gpuMode === 'software') {
    accelMode = 'software';
  } else if (gpuMode === 'hardware') {
    accelMode = selected?.kind === 'integrated' ? 'full-igpu' : 'full-hardware';
  } else if (!selected || !hasRenderNode || selected.kind === 'software') {
    accelMode = 'software';
  } else if (selected.kind === 'integrated') {
    accelMode = selected.legacy_igpu ? 'gl-igpu-safe' : 'full-igpu';
  } else if (selected.vendor === 'nvidia') {
    accelMode = 'gl-discrete-safe';
  } else {
    accelMode = 'full-discrete';
  }

  const computePool = integratedCards.length > 0 ? integratedCards : discreteCards;
  const supportsCompute = gpuMode !== 'software' && hasRenderNode && computePool.some((c) => c.supports_compute);

  return {
    platform: plat,
    gpu_mode: gpuMode,
    has_integrated_gpu: integratedCards.length > 0,
    has_discrete_gpu: discreteCards.length > 0,
    has_render_node: hasRenderNode,
    selected_name: selected ? selected.name : 'Software Renderer (CPU)',
    selected_vendor: selected ? selected.vendor : 'software',
    selected_driver: selected ? selected.driver : 'llvmpipe',
    selected_kind: selected ? selected.kind : 'software',
    accel_mode: accelMode,
    supports_compute: supportsCompute,
    legacy_igpu: Boolean(selected?.legacy_igpu),
    cards,
  };
}

export function buildLocalAiGpuOptions(
  maxRamMb: number,
  numCtx: number,
  profile?: GpuProfile,
): Record<string, number | boolean> {
  const prof = profile ?? detectGpuProfile();
  const safeRamMb = Math.max(512, Math.floor(Number(maxRamMb) || 4096));
  const options: Record<string, number | boolean> = {
    num_ctx: numCtx,
    use_mmap: true,
  };

  if (prof.gpu_mode === 'software') {
    options.num_gpu = 0;
    return options;
  }

  if (prof.supports_compute) {
    options.num_gpu = 99;
    if (safeRamMb <= 4096) {
      options.low_vram = true;
    }
  }

  return options;
}
