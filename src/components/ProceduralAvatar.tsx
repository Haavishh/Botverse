import { useEffect, useId, useRef } from 'react';
import {
  AVATAR_POINT_COUNT,
  buildClosedCatmullRomPath,
  computeSdfTargetRadii,
  projectSphereEyes,
  stepSpringRadii,
  type SpringState,
} from '../lib/avatarMath';
import { playRobotAvatarSound } from '../lib/soundEffects';
import type { AvatarState } from '../types/botverse';

interface ProceduralAvatarProps {
  state: AvatarState;
  hue: number;
  seed: number;
  size?: number;
  trackPointer?: boolean;
  animate?: boolean;
  className?: string;
  label?: string;
}

export function ProceduralAvatar({
  state,
  hue,
  seed,
  size = 36,
  trackPointer = true,
  animate = false,
  className = '',
  label,
}: ProceduralAvatarProps) {
  const gradId = useId();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const blobPathRef = useRef<SVGPathElement | null>(null);
  const leftEyeRef = useRef<SVGEllipseElement | null>(null);
  const rightEyeRef = useRef<SVGEllipseElement | null>(null);
  const stateRef = useRef<AvatarState>(state);
  const prevStateRef = useRef<AvatarState>(state);
  const pointerRef = useRef({ x: 0, y: 0, targetX: 0, targetY: 0 });

  stateRef.current = state;
  const shouldAnimate = animate || state === 'working' || state === 'waiting' || trackPointer;

  useEffect(() => {
    if (prevStateRef.current !== state) {
      prevStateRef.current = state;
      if (state === 'working') {
        playRobotAvatarSound('working', { seed, immediate: true });
      } else if (state === 'waiting') {
        playRobotAvatarSound('waiting', { seed, immediate: true });
      } else {
        playRobotAvatarSound('idle', { seed, immediate: true });
      }
    }
  }, [state, seed]);

  useEffect(() => {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const baseRadius = 34;

    const initialTargets = computeSdfTargetRadii(stateRef.current, (seed % 17) * 0.3, seed, baseRadius, AVATAR_POINT_COUNT);
    let spring: SpringState = {
      radii: [...initialTargets],
      velocities: new Array(AVATAR_POINT_COUNT).fill(0),
    };

    const applyFrame = (radii: number[], gazeX: number, gazeY: number, blink: number) => {
      if (blobPathRef.current) {
        blobPathRef.current.setAttribute('d', buildClosedCatmullRomPath(radii, 50, 50));
      }
      const eyes = projectSphereEyes(gazeX, gazeY, blink, 50, 50, 21);
      if (leftEyeRef.current) {
        leftEyeRef.current.setAttribute('cx', eyes.left.x.toFixed(2));
        leftEyeRef.current.setAttribute('cy', eyes.left.y.toFixed(2));
        leftEyeRef.current.setAttribute('rx', (3.1 * eyes.left.scaleX).toFixed(2));
        leftEyeRef.current.setAttribute('ry', (4.2 * eyes.left.scaleY).toFixed(2));
      }
      if (rightEyeRef.current) {
        rightEyeRef.current.setAttribute('cx', eyes.right.x.toFixed(2));
        rightEyeRef.current.setAttribute('cy', eyes.right.y.toFixed(2));
        rightEyeRef.current.setAttribute('rx', (3.1 * eyes.right.scaleX).toFixed(2));
        rightEyeRef.current.setAttribute('ry', (4.2 * eyes.right.scaleY).toFixed(2));
      }
    };

    applyFrame(spring.radii, 0, 0, 0);
    if (reducedMotion || !shouldAnimate) return;

    const handlePointerMove = (e: PointerEvent) => {
      if (!trackPointer || !svgRef.current) return;
      const rect = svgRef.current.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dx = (e.clientX - cx) / Math.max(220, window.innerWidth * 0.35);
      const dy = (e.clientY - cy) / Math.max(220, window.innerHeight * 0.35);
      pointerRef.current.targetX = Math.max(-1, Math.min(1, dx));
      pointerRef.current.targetY = Math.max(-1, Math.min(1, dy));
    };

    if (trackPointer) {
      window.addEventListener('pointermove', handlePointerMove, { passive: true });
    }

    let rafId = 0;
    let lastDrawTs = performance.now();
    let elapsed = (seed % 31) * 0.2;
    let nextBlinkAt = 2.8 + (seed % 5) * 0.65;
    let wasBlinking = false;
    const minFrameMs = 50; // ~20fps throttled loop keeps CPU <2% on low-power integrated graphics

    const tick = (now: number) => {
      rafId = window.requestAnimationFrame(tick);
      if (document.hidden) return;
      const deltaMs = now - lastDrawTs;
      if (deltaMs < minFrameMs) return;

      const dt = Math.min(0.05, Math.max(0.008, deltaMs / 1000));
      lastDrawTs = now;
      elapsed += dt;

      const activeState = stateRef.current;
      const targets = computeSdfTargetRadii(activeState, elapsed, seed, baseRadius, AVATAR_POINT_COUNT);
      const stiffness = activeState === 'working' ? 190 : 125;
      const damping = activeState === 'working' ? 13 : 16;
      spring = stepSpringRadii(spring, targets, dt, stiffness, damping);

      // Smooth pointer gaze interpolation or working scan gaze
      const ptr = pointerRef.current;
      const desiredX = activeState === 'working' ? Math.sin(elapsed * 2.6) * 0.55 : ptr.targetX;
      const desiredY = activeState === 'working' ? Math.cos(elapsed * 1.9) * 0.25 : ptr.targetY;
      ptr.x += (desiredX - ptr.x) * Math.min(1, dt * 8);
      ptr.y += (desiredY - ptr.y) * Math.min(1, dt * 8);

      if (activeState === 'working') {
        playRobotAvatarSound('working', { seed, immediate: false });
      } else if (activeState === 'waiting') {
        playRobotAvatarSound('waiting', { seed, immediate: false });
      }

      // Procedural blink cycle (~160ms)
      let blink = 0;
      const blinkDelta = elapsed - nextBlinkAt;
      if (blinkDelta >= 0 && blinkDelta < 0.16) {
        blink = Math.sin((blinkDelta / 0.16) * Math.PI);
        if (!wasBlinking) {
          wasBlinking = true;
          if (activeState === 'idle' && trackPointer) {
            playRobotAvatarSound('blink', { seed, immediate: false });
          }
        }
      } else if (blinkDelta >= 0.16) {
        wasBlinking = false;
        nextBlinkAt = elapsed + 3.2 + ((seed * 17 + Math.floor(elapsed * 10)) % 35) * 0.1;
      }

      applyFrame(spring.radii, ptr.x, ptr.y, blink);
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      if (trackPointer) {
        window.removeEventListener('pointermove', handlePointerMove);
      }
    };
  }, [seed, trackPointer, shouldAnimate]);

  const safeHue = ((hue % 360) + 360) % 360;
  const fillStart = `hsl(${safeHue}, 44%, 56%)`;
  const fillEnd = `hsl(${(safeHue + 18) % 360}, 36%, 40%)`;
  const strokeColor = `hsl(${safeHue}, 48%, 68%)`;

  return (
    <svg
      ref={svgRef}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      className={`shrink-0 select-none ${className}`}
      role="img"
      aria-label={label ?? `Procedural agent avatar (${state})`}
      data-avatar-state={state}
    >
      <defs>
        <radialGradient id={gradId} cx="36%" cy="30%" r="72%">
          <stop offset="0%" stopColor={fillStart} />
          <stop offset="100%" stopColor={fillEnd} />
        </radialGradient>
      </defs>
      <path
        ref={blobPathRef}
        fill={`url(#${gradId})`}
        stroke={strokeColor}
        strokeWidth="1.6"
        strokeOpacity="0.45"
      />
      <ellipse ref={leftEyeRef} cx="42" cy="49" rx="3" ry="4" fill="#121316" fillOpacity="0.88" />
      <ellipse ref={rightEyeRef} cx="58" cy="49" rx="3" ry="4" fill="#121316" fillOpacity="0.88" />
    </svg>
  );
}
