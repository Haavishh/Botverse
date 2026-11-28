import type { AvatarState } from '../types/botverse';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface SpringState {
  radii: number[];
  velocities: number[];
}

export const AVATAR_POINT_COUNT = 20;

/**
 * Computes 20 radial target distances driven by procedural Signed Distance Function (SDF)
 * profiles across idle, working, and waiting behavioral states.
 */
export function computeSdfTargetRadii(
  state: AvatarState,
  timeSec: number,
  seed: number,
  baseRadius = 32,
  pointCount = AVATAR_POINT_COUNT,
): number[] {
  const radii: number[] = new Array(pointCount);
  const phaseOffset = (seed % 97) * 0.13;

  for (let i = 0; i < pointCount; i++) {
    const theta = (i / pointCount) * Math.PI * 2;
    let r = baseRadius;

    if (state === 'idle') {
      // Soft squircle SDF blend with gentle organic breathing
      const squircle = Math.pow(
        Math.pow(Math.abs(Math.cos(theta)), 3.2) + Math.pow(Math.abs(Math.sin(theta)), 3.2),
        -1 / 3.2,
      );
      const normSquircle = 1 + (squircle - 1) * 0.28;
      const breath = 1 + 0.025 * Math.sin(timeSec * 1.6 + phaseOffset);
      const ripple = 0.018 * Math.sin(theta * 3 + timeSec * 0.9 + phaseOffset);
      r = baseRadius * (normSquircle * breath + ripple);
    } else if (state === 'working') {
      // Energetic 4-lobe and 6-lobe SDF morphing contour
      const lobe4 = 0.095 * Math.sin(theta * 4 - timeSec * 4.4 + phaseOffset);
      const lobe6 = 0.045 * Math.cos(theta * 6 + timeSec * 3.1 - phaseOffset);
      const pulse = 1 + 0.03 * Math.sin(timeSec * 5.2);
      r = baseRadius * (pulse + lobe4 + lobe6);
    } else {
      // Waiting: attentive teardrop-leaning harmonic with slow steady cadence
      const oval = 0.055 * Math.cos(theta * 2 + Math.PI / 2);
      const wave = 0.035 * Math.sin(theta * 3 + timeSec * 2.2 + phaseOffset);
      const pulse = 1 + 0.02 * Math.sin(timeSec * 2.4);
      r = baseRadius * (pulse + oval + wave);
    }

    radii[i] = Math.max(baseRadius * 0.62, Math.min(baseRadius * 1.32, r));
  }

  return radii;
}

/**
 * Integrates damped spring physics (F = -k * (x - target) - c * v) per radial control point.
 */
export function stepSpringRadii(
  current: SpringState,
  targets: number[],
  dtSec: number,
  stiffness = 140,
  damping = 14,
): SpringState {
  const safeDt = Math.max(0.001, Math.min(dtSec, 0.05));
  const nextRadii: number[] = new Array(targets.length);
  const nextVelocities: number[] = new Array(targets.length);

  for (let i = 0; i < targets.length; i++) {
    const x = current.radii[i] ?? targets[i];
    const v = current.velocities[i] ?? 0;
    const displacement = x - targets[i];
    const force = -stiffness * displacement - damping * v;
    const nv = v + force * safeDt;
    const nx = x + nv * safeDt;
    nextRadii[i] = Number.isFinite(nx) ? nx : targets[i];
    nextVelocities[i] = Number.isFinite(nv) ? nv : 0;
  }

  return { radii: nextRadii, velocities: nextVelocities };
}

/**
 * Converts radial distances into a closed Catmull-Rom spline SVG path string
 * converted to cubic Bezier segments for crisp native SVG compositor rendering.
 */
export function buildClosedCatmullRomPath(
  radii: number[],
  cx = 50,
  cy = 50,
  tension = 1 / 6,
): string {
  const n = radii.length;
  if (n < 3) return '';

  const pts: Point2D[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const angle = (i / n) * Math.PI * 2;
    pts[i] = {
      x: cx + Math.cos(angle) * radii[i],
      y: cy + Math.sin(angle) * radii[i],
    };
  }

  const fmt = (val: number) => val.toFixed(2);
  let d = `M ${fmt(pts[0].x)} ${fmt(pts[0].y)}`;

  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];

    const cp1x = p1.x + (p2.x - p0.x) * tension;
    const cp1y = p1.y + (p2.y - p0.y) * tension;
    const cp2x = p2.x - (p3.x - p1.x) * tension;
    const cp2y = p2.y - (p3.y - p1.y) * tension;

    d += ` C ${fmt(cp1x)} ${fmt(cp1y)}, ${fmt(cp2x)} ${fmt(cp2y)}, ${fmt(p2.x)} ${fmt(p2.y)}`;
  }

  return `${d} Z`;
}

/**
 * Rotates a 3D vector `v` around unit axis `k` by angle `theta` (radians)
 * using Rodrigues' rotation formula:
 * v_rot = v*cos(t) + (k x v)*sin(t) + k*(k . v)*(1 - cos(t))
 */
export function rotatePointRodrigues(v: Vec3, axis: Vec3, theta: number): Vec3 {
  const mag = Math.hypot(axis.x, axis.y, axis.z);
  if (mag < 1e-8 || Math.abs(theta) < 1e-8) {
    return { ...v };
  }
  const kx = axis.x / mag;
  const ky = axis.y / mag;
  const kz = axis.z / mag;

  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);
  const dot = kx * v.x + ky * v.y + kz * v.z;

  const crossX = ky * v.z - kz * v.y;
  const crossY = kz * v.x - kx * v.z;
  const crossZ = kx * v.y - ky * v.x;

  return {
    x: v.x * cosT + crossX * sinT + kx * dot * (1 - cosT),
    y: v.y * cosT + crossY * sinT + ky * dot * (1 - cosT),
    z: v.z * cosT + crossZ * sinT + kz * dot * (1 - cosT),
  };
}

export interface ProjectedEye {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  visible: boolean;
}

/**
 * Projects left and right eyes resting on a virtual 3D sphere onto the 2D SVG plane
 * given normalized pointer gaze coordinates `gazeX`, `gazeY` in [-1, 1].
 */
export function projectSphereEyes(
  gazeX: number,
  gazeY: number,
  blinkAmount: number,
  cx = 50,
  cy = 50,
  sphereRadius = 22,
): { left: ProjectedEye; right: ProjectedEye } {
  const clampedX = Math.max(-1, Math.min(1, gazeX));
  const clampedY = Math.max(-1, Math.min(1, gazeY));
  const clampedBlink = Math.max(0, Math.min(1, blinkAmount));

  // Base eye positions on front hemisphere of unit sphere
  const baseEyes: Vec3[] = [
    { x: -0.34, y: -0.04, z: Math.sqrt(1 - 0.34 * 0.34 - 0.04 * 0.04) },
    { x: 0.34, y: -0.04, z: Math.sqrt(1 - 0.34 * 0.34 - 0.04 * 0.04) },
  ];

  const yawAngle = clampedX * 0.42; // rotate around Y axis
  const pitchAngle = -clampedY * 0.34; // rotate around X axis

  const project = (base: Vec3): ProjectedEye => {
    const afterYaw = rotatePointRodrigues(base, { x: 0, y: 1, z: 0 }, yawAngle);
    const rotated = rotatePointRodrigues(afterYaw, { x: 1, y: 0, z: 0 }, pitchAngle);
    const foreshorten = Math.max(0.45, rotated.z);
    const openFactor = Math.max(0.08, 1 - clampedBlink);
    return {
      x: cx + rotated.x * sphereRadius,
      y: cy + rotated.y * sphereRadius,
      scaleX: foreshorten,
      scaleY: foreshorten * openFactor,
      visible: rotated.z > 0.1,
    };
  };

  return {
    left: project(baseEyes[0]),
    right: project(baseEyes[1]),
  };
}
