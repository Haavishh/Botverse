import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AVATAR_POINT_COUNT,
  buildClosedCatmullRomPath,
  computeSdfTargetRadii,
  projectSphereEyes,
  rotatePointRodrigues,
  stepSpringRadii,
} from './avatarMath';

test('computeSdfTargetRadii produces 20 bounded radii distinct across states', () => {
  const idle = computeSdfTargetRadii('idle', 1.2, 42, 32);
  const working = computeSdfTargetRadii('working', 1.2, 42, 32);
  const waiting = computeSdfTargetRadii('waiting', 1.2, 42, 32);

  assert.equal(idle.length, AVATAR_POINT_COUNT);
  assert.equal(working.length, AVATAR_POINT_COUNT);
  assert.equal(waiting.length, AVATAR_POINT_COUNT);

  for (const r of [...idle, ...working, ...waiting]) {
    assert.ok(Number.isFinite(r) && r >= 18 && r <= 44, `Radius out of bounds: ${r}`);
  }

  // Working state should have noticeably higher radial variance than idle
  const variance = (arr: number[]) => {
    const avg = arr.reduce((a, b) => a + b, 0) / arr.length;
    return arr.reduce((sum, v) => sum + (v - avg) ** 2, 0) / arr.length;
  };
  assert.ok(variance(working) > variance(idle), 'Working SDF contour should deform more than idle');
});

test('stepSpringRadii converges smoothly toward target radii under damping', () => {
  const targets = new Array(AVATAR_POINT_COUNT).fill(36);
  let state = {
    radii: new Array(AVATAR_POINT_COUNT).fill(26),
    velocities: new Array(AVATAR_POINT_COUNT).fill(0),
  };

  for (let i = 0; i < 120; i++) {
    state = stepSpringRadii(state, targets, 1 / 60, 140, 18);
  }

  for (const r of state.radii) {
    assert.ok(Math.abs(r - 36) < 0.05, `Expected spring convergence near 36, got ${r}`);
  }
});

test('buildClosedCatmullRomPath emits valid closed SVG cubic Bezier path', () => {
  const radii = computeSdfTargetRadii('idle', 0, 7, 30);
  const d = buildClosedCatmullRomPath(radii, 50, 50);

  assert.ok(d.startsWith('M '), 'Path should start with M command');
  assert.ok(d.endsWith(' Z'), 'Path should close with Z');
  const cubicSegments = (d.match(/ C /g) ?? []).length;
  assert.equal(cubicSegments, AVATAR_POINT_COUNT);
  assert.ok(!d.includes('NaN'), 'Path must never contain NaN');
});

test('rotatePointRodrigues preserves vector norm and rotates 90 degrees around Z axis accurately', () => {
  const v = { x: 1, y: 0, z: 0 };
  const rotated = rotatePointRodrigues(v, { x: 0, y: 0, z: 1 }, Math.PI / 2);
  assert.ok(Math.abs(rotated.x) < 1e-6);
  assert.ok(Math.abs(rotated.y - 1) < 1e-6);
  assert.ok(Math.abs(rotated.z) < 1e-6);

  const normBefore = Math.hypot(v.x, v.y, v.z);
  const normAfter = Math.hypot(rotated.x, rotated.y, rotated.z);
  assert.ok(Math.abs(normBefore - normAfter) < 1e-6);
});

test('projectSphereEyes shifts eyes smoothly toward gaze direction and flattens on blink', () => {
  const center = projectSphereEyes(0, 0, 0);
  const right = projectSphereEyes(1, 0, 0);
  const blinked = projectSphereEyes(0, 0, 1);

  assert.ok(right.left.x > center.left.x, 'Looking right shifts left eye right');
  assert.ok(right.right.x > center.right.x, 'Looking right shifts right eye right');
  assert.ok(blinked.left.scaleY < center.left.scaleY * 0.25, 'Full blink collapses vertical eye scale');
});
