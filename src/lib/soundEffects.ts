export type SoundEffectKind =
  | 'send'
  | 'receive'
  | 'created'
  | 'success'
  | 'terminal'
  | 'delete'
  | 'error'
  | 'click'
  | 'hover'
  | 'typing'
  | 'typing_space'
  | 'typing_backspace'
  | 'typing_enter'
  | 'slide_open'
  | 'slide_close'
  | 'robot_blink'
  | 'robot_idle'
  | 'robot_working'
  | 'robot_waiting'
  | 'robot_error';

export type RobotSoundMode = 'blink' | 'idle' | 'working' | 'waiting' | 'error';

interface SoundPreferences {
  enabled: boolean;
  volume: number; // 0..100
}

let currentPrefs: SoundPreferences = {
  enabled: true,
  volume: 55,
};

let sharedCtx: AudioContext | null = null;
let cachedNoiseBuffer: AudioBuffer | null = null;
let lastHoverSoundAt = 0;
let lastTypingSoundAt = 0;

// Global non-distracting robot ambient sound cooldowns
let lastRobotBlinkSoundAt = 0;
let nextRobotBlinkIntervalMs = 8500;
let lastRobotWorkingSoundAt = 0;
let lastRobotWaitingSoundAt = 0;
let lastRobotModeTransitionAt = 0;

function clampVolume(raw: number | undefined): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return 55;
  return Math.max(0, Math.min(100, Math.round(num)));
}

export function setSoundPreferences(prefs: Partial<SoundPreferences>): void {
  if (typeof prefs.enabled === 'boolean') {
    currentPrefs.enabled = prefs.enabled;
  }
  if (prefs.volume !== undefined) {
    currentPrefs.volume = clampVolume(prefs.volume);
  }
}

export function getSoundPreferences(): SoundPreferences {
  return { ...currentPrefs };
}

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) return null;
  try {
    if (!sharedCtx || sharedCtx.state === 'closed') {
      sharedCtx = new AudioCtx();
      cachedNoiseBuffer = null;
    }
    if (sharedCtx.state === 'suspended') {
      void sharedCtx.resume().catch(() => {});
    }
    return sharedCtx;
  } catch {
    return null;
  }
}

function getNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (cachedNoiseBuffer && cachedNoiseBuffer.sampleRate === ctx.sampleRate) {
    return cachedNoiseBuffer;
  }
  const length = Math.floor(ctx.sampleRate * 0.25);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < length; i++) {
    const white = Math.random() * 2 - 1;
    b0 = 0.99765 * b0 + white * 0.099046;
    b1 = 0.963 * b1 + white * 0.2965164;
    b2 = 0.57 * b2 + white * 1.0526913;
    data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.18;
  }
  cachedNoiseBuffer = buffer;
  return buffer;
}

function scheduleTone(
  ctx: AudioContext,
  opts: {
    type?: OscillatorType;
    freqStart: number;
    freqEnd?: number;
    delay?: number;
    duration: number;
    gain: number;
    attack?: number;
  },
): void {
  const startAt = ctx.currentTime + (opts.delay ?? 0);
  const dur = Math.max(0.012, opts.duration);
  const stopAt = startAt + dur;
  const osc = ctx.createOscillator();
  const gainNode = ctx.createGain();

  osc.type = opts.type ?? 'sine';
  osc.frequency.setValueAtTime(Math.max(35, opts.freqStart), startAt);
  if (opts.freqEnd && opts.freqEnd !== opts.freqStart) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(35, opts.freqEnd), stopAt);
  }

  const peak = Math.max(0.0006, Math.min(0.32, opts.gain));
  const attack = opts.attack ?? Math.min(0.012, dur * 0.22);
  gainNode.gain.setValueAtTime(0.0001, startAt);
  gainNode.gain.exponentialRampToValueAtTime(peak, startAt + attack);
  gainNode.gain.exponentialRampToValueAtTime(0.0001, stopAt);

  osc.connect(gainNode);
  gainNode.connect(ctx.destination);
  osc.start(startAt);
  osc.stop(stopAt + 0.008);
}

function scheduleFilteredNoise(
  ctx: AudioContext,
  opts: {
    filterType?: BiquadFilterType;
    freqStart: number;
    freqEnd?: number;
    q?: number;
    delay?: number;
    duration: number;
    gain: number;
  },
): void {
  const startAt = ctx.currentTime + (opts.delay ?? 0);
  const dur = Math.max(0.012, opts.duration);
  const stopAt = startAt + dur;

  const src = ctx.createBufferSource();
  src.buffer = getNoiseBuffer(ctx);

  const filter = ctx.createBiquadFilter();
  filter.type = opts.filterType ?? 'bandpass';
  filter.Q.setValueAtTime(opts.q ?? 2.2, startAt);
  filter.frequency.setValueAtTime(Math.max(60, opts.freqStart), startAt);
  if (opts.freqEnd && opts.freqEnd !== opts.freqStart) {
    filter.frequency.exponentialRampToValueAtTime(Math.max(60, opts.freqEnd), stopAt);
  }

  const gainNode = ctx.createGain();
  const peak = Math.max(0.0006, Math.min(0.3, opts.gain));
  gainNode.gain.setValueAtTime(0.0001, startAt);
  gainNode.gain.exponentialRampToValueAtTime(peak, startAt + Math.min(0.014, dur * 0.25));
  gainNode.gain.exponentialRampToValueAtTime(0.0001, stopAt);

  src.connect(filter);
  filter.connect(gainNode);
  gainNode.connect(ctx.destination);
  src.start(startAt);
  src.stop(stopAt + 0.008);
}

/**
 * Triggers subtle, non-distracting robot avatar sound effects on blink and mode animations.
 * Enforces strict global cooldowns so ambient robot sounds occur only once in a while.
 */
export function playRobotAvatarSound(
  mode: RobotSoundMode,
  opts?: { seed?: number; immediate?: boolean },
): void {
  if (!currentPrefs.enabled || currentPrefs.volume <= 0) return;
  if (typeof document !== 'undefined' && document.hidden) return;

  const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const immediate = Boolean(opts?.immediate);
  const seed = Number.isFinite(opts?.seed) ? Number(opts?.seed) : 0;
  const pitchFactor = 0.92 + ((Math.abs(Math.floor(seed)) % 8) * 0.024);

  if (mode === 'blink') {
    if (!immediate) {
      if (nowMs - lastRobotBlinkSoundAt < nextRobotBlinkIntervalMs) return;
      lastRobotBlinkSoundAt = nowMs;
      // Next blink sound 8.5s to 15s later so it's sparse, organic, and never distracting
      nextRobotBlinkIntervalMs = 8500 + Math.random() * 6500;
    } else {
      if (nowMs - lastRobotBlinkSoundAt < 280) return;
      lastRobotBlinkSoundAt = nowMs;
    }
    const ctx = getAudioContext();
    if (!ctx) return;
    const master = (currentPrefs.volume / 100) * 0.14;
    try {
      // Soft CRT pixel-eyelid double-tick ("plink-plip")
      scheduleTone(ctx, {
        type: 'sine',
        freqStart: 1120 * pitchFactor,
        freqEnd: 840 * pitchFactor,
        delay: 0,
        duration: 0.017,
        gain: master * 0.24,
        attack: 0.002,
      });
      scheduleTone(ctx, {
        type: 'sine',
        freqStart: 920 * pitchFactor,
        freqEnd: 1360 * pitchFactor,
        delay: 0.032,
        duration: 0.02,
        gain: master * 0.28,
        attack: 0.002,
      });
    } catch {
      // Ignore audio context restriction
    }
    return;
  }

  if (mode === 'idle') {
    if (!immediate && nowMs - lastRobotBlinkSoundAt < 9500) return;
    if (immediate && nowMs - lastRobotModeTransitionAt < 250) return;
    lastRobotBlinkSoundAt = nowMs;
    lastRobotModeTransitionAt = nowMs;
    const ctx = getAudioContext();
    if (!ctx) return;
    const master = (currentPrefs.volume / 100) * 0.14;
    try {
      // Calm idle settle: soft warm micro-purr + gentle blink tick
      scheduleTone(ctx, {
        type: 'triangle',
        freqStart: 420 * pitchFactor,
        freqEnd: 340 * pitchFactor,
        delay: 0,
        duration: 0.048,
        gain: master * 0.26,
        attack: 0.005,
      });
      scheduleTone(ctx, {
        type: 'sine',
        freqStart: 880 * pitchFactor,
        freqEnd: 1080 * pitchFactor,
        delay: 0.045,
        duration: 0.025,
        gain: master * 0.22,
        attack: 0.003,
      });
    } catch {}
    return;
  }

  if (mode === 'working') {
    if (!immediate) {
      if (nowMs - lastRobotWorkingSoundAt < 5400) return;
    } else if (nowMs - lastRobotModeTransitionAt < 220) {
      return;
    }
    lastRobotWorkingSoundAt = nowMs;
    lastRobotModeTransitionAt = nowMs;
    const ctx = getAudioContext();
    if (!ctx) return;
    const master = (currentPrefs.volume / 100) * 0.14;
    try {
      // Soft retro-CRT computing telemetry chirp sequence (gentle & melodic)
      const pattern = Math.floor(nowMs / 1000) % 3;
      const notes =
        pattern === 0
          ? [540, 720, 640]
          : pattern === 1
            ? [600, 480, 760]
            : [510, 680, 810];
      notes.forEach((freq, idx) => {
        scheduleTone(ctx, {
          type: idx === 1 ? 'triangle' : 'sine',
          freqStart: freq * pitchFactor,
          freqEnd: freq * pitchFactor * 1.06,
          delay: idx * 0.042,
          duration: 0.032,
          gain: master * 0.27,
          attack: 0.003,
        });
      });
    } catch {}
    return;
  }

  if (mode === 'waiting') {
    if (!immediate) {
      if (nowMs - lastRobotWaitingSoundAt < 7800) return;
    } else if (nowMs - lastRobotModeTransitionAt < 220) {
      return;
    }
    lastRobotWaitingSoundAt = nowMs;
    lastRobotModeTransitionAt = nowMs;
    const ctx = getAudioContext();
    if (!ctx) return;
    const master = (currentPrefs.volume / 100) * 0.14;
    try {
      // Curious head-tilt sonar chirp ("hm?")
      scheduleTone(ctx, {
        type: 'sine',
        freqStart: 460 * pitchFactor,
        freqEnd: 580 * pitchFactor,
        delay: 0,
        duration: 0.045,
        gain: master * 0.26,
        attack: 0.004,
      });
      scheduleTone(ctx, {
        type: 'triangle',
        freqStart: 590 * pitchFactor,
        freqEnd: 740 * pitchFactor,
        delay: 0.05,
        duration: 0.055,
        gain: master * 0.28,
        attack: 0.004,
      });
    } catch {}
    return;
  }

  if (mode === 'error') {
    if (nowMs - lastRobotModeTransitionAt < 250) return;
    lastRobotModeTransitionAt = nowMs;
    const ctx = getAudioContext();
    if (!ctx) return;
    const master = (currentPrefs.volume / 100) * 0.15;
    try {
      // Soft servo droop for robot error state
      scheduleTone(ctx, {
        type: 'triangle',
        freqStart: 370 * pitchFactor,
        freqEnd: 240 * pitchFactor,
        delay: 0,
        duration: 0.065,
        gain: master * 0.34,
      });
      scheduleTone(ctx, {
        type: 'sine',
        freqStart: 235 * pitchFactor,
        freqEnd: 155 * pitchFactor,
        delay: 0.06,
        duration: 0.085,
        gain: master * 0.3,
      });
    } catch {}
  }
}

export function playSoundEffect(
  kind: SoundEffectKind,
  override?: Partial<SoundPreferences>,
): void {
  if (kind === 'robot_blink') {
    playRobotAvatarSound('blink', { immediate: true });
    return;
  }
  if (kind === 'robot_idle') {
    playRobotAvatarSound('idle', { immediate: true });
    return;
  }
  if (kind === 'robot_working') {
    playRobotAvatarSound('working', { immediate: true });
    return;
  }
  if (kind === 'robot_waiting') {
    playRobotAvatarSound('waiting', { immediate: true });
    return;
  }
  if (kind === 'robot_error') {
    playRobotAvatarSound('error', { immediate: true });
    return;
  }

  const enabled = override?.enabled !== undefined ? override.enabled : currentPrefs.enabled;
  if (!enabled) return;
  const volPct = override?.volume !== undefined ? clampVolume(override.volume) : currentPrefs.volume;
  if (volPct <= 0) return;

  const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (kind === 'hover') {
    if (nowMs - lastHoverSoundAt < 38) return;
    lastHoverSoundAt = nowMs;
  } else if (
    kind === 'typing' ||
    kind === 'typing_space' ||
    kind === 'typing_backspace' ||
    kind === 'typing_enter'
  ) {
    if (nowMs - lastTypingSoundAt < 18) return;
    lastTypingSoundAt = nowMs;
  }

  const ctx = getAudioContext();
  if (!ctx) return;

  const master = (volPct / 100) * 0.17;

  try {
    switch (kind) {
      case 'hover': {
        scheduleTone(ctx, {
          type: 'sine',
          freqStart: 1240,
          freqEnd: 860,
          duration: 0.018,
          gain: master * 0.28,
          attack: 0.002,
        });
        scheduleFilteredNoise(ctx, {
          filterType: 'bandpass',
          freqStart: 2600,
          freqEnd: 1900,
          q: 3.5,
          duration: 0.014,
          gain: master * 0.16,
        });
        break;
      }
      case 'typing': {
        const jitter = 0.96 + Math.random() * 0.08;
        scheduleFilteredNoise(ctx, {
          filterType: 'bandpass',
          freqStart: 1950 * jitter,
          freqEnd: 1180 * jitter,
          q: 2.4,
          duration: 0.018,
          gain: master * 0.45,
        });
        scheduleTone(ctx, {
          type: 'triangle',
          freqStart: 245 * jitter,
          freqEnd: 96 * jitter,
          duration: 0.028,
          gain: master * 0.56,
          attack: 0.002,
        });
        scheduleTone(ctx, {
          type: 'sine',
          freqStart: 620 * jitter,
          freqEnd: 310 * jitter,
          duration: 0.016,
          gain: master * 0.24,
          attack: 0.0015,
        });
        break;
      }
      case 'typing_space': {
        const jitter = 0.98 + Math.random() * 0.04;
        scheduleFilteredNoise(ctx, {
          filterType: 'bandpass',
          freqStart: 1450 * jitter,
          freqEnd: 880 * jitter,
          q: 2.0,
          duration: 0.022,
          gain: master * 0.5,
        });
        scheduleTone(ctx, {
          type: 'triangle',
          freqStart: 195 * jitter,
          freqEnd: 76 * jitter,
          duration: 0.036,
          gain: master * 0.68,
          attack: 0.0025,
        });
        break;
      }
      case 'typing_backspace': {
        scheduleFilteredNoise(ctx, {
          filterType: 'bandpass',
          freqStart: 1620,
          freqEnd: 940,
          q: 2.2,
          duration: 0.019,
          gain: master * 0.42,
        });
        scheduleTone(ctx, {
          type: 'triangle',
          freqStart: 215,
          freqEnd: 84,
          duration: 0.031,
          gain: master * 0.54,
          attack: 0.002,
        });
        break;
      }
      case 'typing_enter': {
        scheduleFilteredNoise(ctx, {
          filterType: 'bandpass',
          freqStart: 1750,
          freqEnd: 1050,
          q: 2.1,
          duration: 0.022,
          gain: master * 0.48,
        });
        scheduleTone(ctx, {
          type: 'triangle',
          freqStart: 225,
          freqEnd: 85,
          duration: 0.035,
          gain: master * 0.65,
          attack: 0.002,
        });
        scheduleTone(ctx, {
          type: 'sine',
          freqStart: 540,
          freqEnd: 720,
          delay: 0.012,
          duration: 0.035,
          gain: master * 0.34,
          attack: 0.003,
        });
        break;
      }
      case 'slide_open': {
        scheduleFilteredNoise(ctx, {
          filterType: 'bandpass',
          freqStart: 320,
          freqEnd: 1350,
          q: 1.7,
          duration: 0.125,
          gain: master * 0.52,
        });
        scheduleTone(ctx, {
          type: 'sine',
          freqStart: 293.66,
          freqEnd: 440,
          duration: 0.095,
          gain: master * 0.62,
        });
        scheduleTone(ctx, {
          type: 'triangle',
          freqStart: 440,
          freqEnd: 659.25,
          delay: 0.035,
          duration: 0.11,
          gain: master * 0.58,
        });
        break;
      }
      case 'slide_close': {
        scheduleFilteredNoise(ctx, {
          filterType: 'bandpass',
          freqStart: 1180,
          freqEnd: 260,
          q: 1.7,
          duration: 0.115,
          gain: master * 0.48,
        });
        scheduleTone(ctx, {
          type: 'sine',
          freqStart: 440,
          freqEnd: 261.63,
          duration: 0.085,
          gain: master * 0.58,
        });
        scheduleTone(ctx, {
          type: 'triangle',
          freqStart: 220,
          freqEnd: 110,
          delay: 0.04,
          duration: 0.095,
          gain: master * 0.62,
        });
        break;
      }
      case 'send':
        scheduleTone(ctx, {
          type: 'sine',
          freqStart: 500,
          freqEnd: 790,
          duration: 0.095,
          gain: master * 0.9,
        });
        break;
      case 'receive':
        scheduleTone(ctx, { type: 'triangle', freqStart: 523.25, delay: 0, duration: 0.11, gain: master * 0.72 });
        scheduleTone(ctx, { type: 'sine', freqStart: 659.25, delay: 0.055, duration: 0.13, gain: master * 0.8 });
        scheduleTone(ctx, { type: 'sine', freqStart: 783.99, delay: 0.11, duration: 0.18, gain: master * 0.85 });
        break;
      case 'created':
        scheduleTone(ctx, { type: 'sine', freqStart: 440, delay: 0, duration: 0.09, gain: master * 0.7 });
        scheduleTone(ctx, { type: 'sine', freqStart: 554.37, delay: 0.055, duration: 0.1, gain: master * 0.78 });
        scheduleTone(ctx, { type: 'triangle', freqStart: 659.25, delay: 0.11, duration: 0.13, gain: master * 0.85 });
        scheduleTone(ctx, { type: 'sine', freqStart: 880, delay: 0.165, duration: 0.18, gain: master * 0.72 });
        break;
      case 'success':
        scheduleTone(ctx, { type: 'sine', freqStart: 587.33, delay: 0, duration: 0.085, gain: master * 0.75 });
        scheduleTone(ctx, { type: 'sine', freqStart: 880, delay: 0.06, duration: 0.14, gain: master * 0.85 });
        break;
      case 'terminal':
        scheduleTone(ctx, {
          type: 'triangle',
          freqStart: 250,
          freqEnd: 125,
          duration: 0.048,
          gain: master * 0.8,
        });
        break;
      case 'delete':
        scheduleTone(ctx, {
          type: 'sine',
          freqStart: 320,
          freqEnd: 140,
          duration: 0.125,
          gain: master * 0.85,
        });
        break;
      case 'error':
        scheduleTone(ctx, {
          type: 'triangle',
          freqStart: 220,
          freqEnd: 175,
          delay: 0,
          duration: 0.1,
          gain: master * 0.85,
        });
        scheduleTone(ctx, {
          type: 'triangle',
          freqStart: 175,
          freqEnd: 132,
          delay: 0.11,
          duration: 0.14,
          gain: master * 0.8,
        });
        break;
      case 'click':
        scheduleTone(ctx, {
          type: 'sine',
          freqStart: 680,
          freqEnd: 460,
          duration: 0.032,
          gain: master * 0.58,
          attack: 0.002,
        });
        break;
    }
  } catch {
    // Fail silently if audio scheduling is disallowed.
  }
}
