/**
 * Botverse Procedural 2D SVG Retro-CRT Robot Avatar Engine
 * - Crisp cel-shaded 3/4 isometric retro desktop CRT robot character
 * - Glowing pixel-matrix CRT eyes with 8 distinct variants (driven by avatar_seed)
 * - Dynamic phosphor & colorway tinting (driven by accent_hue)
 * - Smooth ~20fps breathing bob, Rodrigues eye gaze drift, natural pixel-blink,
 *   and working-state LED pulse (auto-paused on document.hidden / prefers-reduced-motion)
 */
(function (global) {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const NUM_POINTS = 20;
  const FRAME_INTERVAL_MS = 50; // ~20fps ceiling keeps CPU <2%
  let instanceCounter = 0;

  const AVATAR_SWATCHES = [
    { hue: 28, label: 'Warm Copper', swatch: '#9b6743' },
    { hue: 4, label: 'Crimson', swatch: '#e5484d' },
    { hue: 22, label: 'Tangerine', swatch: '#f07133' },
    { hue: 42, label: 'Amber', swatch: '#e8a228' },
    { hue: 150, label: 'Phosphor Mint', swatch: '#52c88a' },
    { hue: 168, label: 'Aqua', swatch: '#4dd4ac' },
    { hue: 214, label: 'Cobalt', swatch: '#4f86f7' },
    { hue: 258, label: 'Violet', swatch: '#8b63f6' },
    { hue: 334, label: 'Rose', swatch: '#ec568e' },
    { hue: -1, label: 'Silver Slate', swatch: '#8c929c' },
  ];

  const AVATAR_VARIANTS = [
    { seed: 0, label: 'Classic CRT' },
    { seed: 1, label: 'Happy Arc' },
    { seed: 2, label: 'Signal Antenna' },
    { seed: 3, label: 'Pixel Frame' },
    { seed: 4, label: 'Star Spark' },
    { seed: 5, label: 'Curious' },
    { seed: 6, label: 'Focus Visor' },
    { seed: 7, label: 'Wink' },
  ];

  // 6x6 pixel bitmaps for CRT dot-matrix eyes
  const EYE_PATTERNS = {
    ring: [
      '.####.',
      '##..##',
      '#....#',
      '#....#',
      '##..##',
      '.####.',
    ],
    happy: [
      '......',
      '.####.',
      '##..##',
      '#....#',
      '......',
      '......',
    ],
    square: [
      '######',
      '#....#',
      '#.##.#',
      '#.##.#',
      '#....#',
      '######',
    ],
    spark: [
      '..##..',
      '.####.',
      '######',
      '######',
      '.####.',
      '..##..',
    ],
    smallRing: [
      '......',
      '..##..',
      '.#..#.',
      '.#..#.',
      '..##..',
      '......',
    ],
    visor: [
      '......',
      '......',
      '######',
      '######',
      '......',
      '......',
    ],
    wink: [
      '......',
      '.##...',
      '...##.',
      '....##',
      '.####.',
      '......',
    ],
    blink: [
      '......',
      '......',
      '......',
      '.####.',
      '......',
      '......',
    ],
    work1: [
      '....##',
      '..####',
      '.####.',
      '##..##',
      '......',
      '######',
    ],
    work2: [
      '##....',
      '####..',
      '.####.',
      '##..##',
      '######',
      '......',
    ],
    work3: [
      '..##..',
      '.####.',
      '##..##',
      '.####.',
      '..##..',
      '.####.',
    ],
    wait1: [
      '......',
      '......',
      '##....',
      '##....',
      '......',
      '......',
    ],
    wait2: [
      '......',
      '......',
      '##.##.',
      '##.##.',
      '......',
      '......',
    ],
  };

  function getVariantIndex(seed) {
    const n = Number.isFinite(seed) ? Math.floor(seed) : 0;
    return ((n % AVATAR_VARIANTS.length) + AVATAR_VARIANTS.length) % AVATAR_VARIANTS.length;
  }

  function getEyePairForVariant(variant) {
    switch (variant) {
      case 1:
        return ['happy', 'happy'];
      case 2:
        return ['ring', 'ring'];
      case 3:
        return ['square', 'square'];
      case 4:
        return ['spark', 'spark'];
      case 5:
        return ['ring', 'smallRing'];
      case 6:
        return ['visor', 'visor'];
      case 7:
        return ['ring', 'wink'];
      case 0:
      default:
        return ['ring', 'ring'];
    }
  }

  function computePalette(hue) {
    const isNeutral = !Number.isFinite(hue) || hue < 0;
    if (isNeutral) {
      return {
        eye: '#e4edf3',
        eyeCore: '#f6fbff',
        led: '#dce8f0',
        screenTop: '#2f353a',
        screenBot: '#21262b',
        baseFront: '#60676d',
        baseSide: '#4a5056',
        baseRim: '#767e85',
        footTop: '#6d747a',
        footSide: '#4c5258',
      };
    }
    const normHue = ((hue % 360) + 360) % 360;
    const isClassicMint = Math.abs(normHue - 150) <= 6;
    if (isClassicMint) {
      return {
        eye: '#7cf2ba',
        eyeCore: '#c8ffe4',
        led: '#7cf2a6',
        screenTop: '#333e36',
        screenBot: '#242d27',
        baseFront: '#5f666c',
        baseSide: '#494f55',
        baseRim: '#757d84',
        footTop: '#6c7379',
        footSide: '#4a5056',
      };
    }
    return {
      eye: `hsl(${normHue}, 92%, 74%)`,
      eyeCore: `hsl(${normHue}, 96%, 88%)`,
      led: `hsl(${normHue}, 94%, 72%)`,
      screenTop: `hsl(${normHue}, 16%, 21%)`,
      screenBot: `hsl(${normHue}, 18%, 14%)`,
      baseFront: `hsl(${normHue}, 20%, 40%)`,
      baseSide: `hsl(${normHue}, 22%, 31%)`,
      baseRim: `hsl(${normHue}, 18%, 50%)`,
      footTop: `hsl(${normHue}, 15%, 45%)`,
      footSide: `hsl(${normHue}, 18%, 32%)`,
    };
  }

  // Preserved math exports for compatibility
  function computeTargetRadii(state, timeSec, seed) {
    const radii = new Array(NUM_POINTS);
    const phase = (seed % 37) * 0.17;
    for (let i = 0; i < NUM_POINTS; i++) {
      const theta = (i / NUM_POINTS) * Math.PI * 2;
      let r = 34;
      if (state === 'idle') {
        r = 34 + Math.sin(timeSec * 1.4 + phase) * 1.6 + Math.sin(theta * 3 + timeSec * 0.7 + phase) * 1.1;
      } else if (state === 'working') {
        r = 33.5 + Math.sin(theta * 5 + timeSec * 4.2 + phase) * 3.8 + Math.cos(theta * 3 - timeSec * 2.8) * 1.8;
      } else {
        r = 33 + Math.cos(theta * 4 + phase) * 2.4 + Math.sin(timeSec * 2.1 + theta) * 1.5;
      }
      radii[i] = Math.max(24, Math.min(43, r));
    }
    return radii;
  }

  function buildCatmullRomPath(radii, cx, cy) {
    const pts = new Array(NUM_POINTS);
    for (let i = 0; i < NUM_POINTS; i++) {
      const theta = (i / NUM_POINTS) * Math.PI * 2 - Math.PI / 2;
      pts[i] = { x: cx + Math.cos(theta) * radii[i], y: cy + Math.sin(theta) * radii[i] };
    }
    let d = `M ${pts[0].x.toFixed(2)} ${pts[0].y.toFixed(2)}`;
    for (let i = 0; i < NUM_POINTS; i++) {
      const p0 = pts[(i - 1 + NUM_POINTS) % NUM_POINTS];
      const p1 = pts[i];
      const p2 = pts[(i + 1) % NUM_POINTS];
      const p3 = pts[(i + 2) % NUM_POINTS];
      const cp1x = p1.x + (p2.x - p0.x) / 6;
      const cp1y = p1.y + (p2.y - p0.y) / 6;
      const cp2x = p2.x - (p3.x - p1.x) / 6;
      const cp2y = p2.y - (p3.y - p1.y) / 6;
      d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
    }
    return d + ' Z';
  }

  function projectSphereGaze(yaw, pitch, radius) {
    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    return {
      dx: sinY * cosP * radius,
      dy: sinP * radius,
      scaleX: Math.max(0.74, cosY),
    };
  }

  function el(tag, attrs) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        node.setAttribute(k, String(v));
      }
    }
    return node;
  }

  function populatePixelEye(group, patternKey, originX, originY, cellSize, gap, color, coreColor) {
    group.replaceChildren();
    const rows = EYE_PATTERNS[patternKey] || EYE_PATTERNS.ring;
    const step = cellSize + gap;
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      for (let c = 0; c < row.length; c++) {
        if (row[c] === '#') {
          const isBottomHighlight = r >= 4 || c >= 4;
          group.appendChild(
            el('rect', {
              x: (originX + c * step).toFixed(2),
              y: (originY + r * step).toFixed(2),
              width: cellSize.toFixed(2),
              height: cellSize.toFixed(2),
              rx: '0.35',
              fill: isBottomHighlight ? coreColor : color,
            })
          );
        }
      }
    }
  }

  function mountAvatar(container, opts) {
    const size = opts.size || 40;
    let hue = Number.isFinite(opts.hue) ? opts.hue : 150;
    let seed = Number.isFinite(opts.seed) ? opts.seed : 0;
    let variant = getVariantIndex(seed);
    let state = opts.state || 'idle';
    const animate = Boolean(opts.animate);

    const uid = ++instanceCounter;
    const screenGradId = `bv-scr-${uid}`;
    const glowId = `bv-glow-${uid}`;
    const shellGradId = `bv-shl-${uid}`;
    const knobGradId = `bv-knb-${uid}`;
    const screenClipId = `bv-clip-${uid}`;

    const svgAttrs = {
      viewBox: '0 0 100 100',
      width: size,
      height: size,
    };
    if (opts.label) {
      svgAttrs.role = 'img';
      svgAttrs['aria-label'] = opts.label;
    } else {
      svgAttrs['aria-hidden'] = 'true';
    }
    const svg = el('svg', svgAttrs);
    svg.setAttribute('data-avatar-state', state);
    svg.style.display = 'block';
    svg.style.flexShrink = '0';

    const INK = '#15171b';
    let palette = computePalette(hue);

    // --- Defs (gradients, phosphor bloom, screen clip) ---
    const defs = el('defs');

    const scrGrad = el('linearGradient', { id: screenGradId, x1: '18%', y1: '10%', x2: '82%', y2: '95%' });
    const scrStop1 = el('stop', { offset: '0%', 'stop-color': palette.screenTop });
    const scrStop2 = el('stop', { offset: '100%', 'stop-color': palette.screenBot });
    scrGrad.append(scrStop1, scrStop2);

    const shlGrad = el('linearGradient', { id: shellGradId, x1: '0%', y1: '0%', x2: '100%', y2: '100%' });
    shlGrad.append(
      el('stop', { offset: '0%', 'stop-color': '#ebe8de' }),
      el('stop', { offset: '55%', 'stop-color': '#d9d6ca' }),
      el('stop', { offset: '100%', 'stop-color': '#c7c4b7' })
    );

    const knbGrad = el('linearGradient', { id: knobGradId, x1: '0%', y1: '0%', x2: '0%', y2: '100%' });
    knbGrad.append(
      el('stop', { offset: '0%', 'stop-color': '#8c8f8e' }),
      el('stop', { offset: '55%', 'stop-color': '#646867' }),
      el('stop', { offset: '100%', 'stop-color': '#494d4c' })
    );

    const glowFilter = el('filter', { id: glowId, x: '-35%', y: '-35%', width: '170%', height: '170%' });
    glowFilter.appendChild(el('feGaussianBlur', { stdDeviation: '1.35', result: 'blur' }));
    const merge = el('feMerge');
    merge.append(el('feMergeNode', { in: 'blur' }), el('feMergeNode', { in: 'SourceGraphic' }));
    glowFilter.appendChild(merge);

    const scrClip = el('clipPath', { id: screenClipId });
    scrClip.appendChild(el('rect', { x: '37.5', y: '21.5', width: '37.5', height: '30.5', rx: '6.2' }));

    defs.append(scrGrad, shlGrad, knbGrad, glowFilter, scrClip);
    svg.appendChild(defs);

    // Subtle soft ground shadow
    svg.appendChild(el('ellipse', { cx: '51', cy: '91.5', rx: '26', ry: '4', fill: 'rgba(0,0,0,0.22)' }));

    // --- Feet (anchored to ground) ---
    const feetGroup = el('g');
    // Right/back foot
    const rightFootSide = el('rect', {
      x: '54',
      y: '80',
      width: '18.5',
      height: '8.5',
      rx: '3',
      fill: palette.footSide,
      stroke: INK,
      'stroke-width': '2.1',
      'stroke-linejoin': 'round',
    });
    const rightFootTop = el('rect', {
      x: '54.5',
      y: '79.2',
      width: '17.5',
      height: '5.5',
      rx: '2.5',
      fill: palette.footTop,
      stroke: INK,
      'stroke-width': '1.9',
    });
    // Left/front foot
    const leftFootSide = el('rect', {
      x: '27.5',
      y: '81.5',
      width: '21',
      height: '9.2',
      rx: '3.2',
      fill: palette.footSide,
      stroke: INK,
      'stroke-width': '2.1',
      'stroke-linejoin': 'round',
    });
    const leftFootTop = el('rect', {
      x: '28',
      y: '80.5',
      width: '20',
      height: '5.8',
      rx: '2.6',
      fill: palette.footTop,
      stroke: INK,
      'stroke-width': '1.9',
    });
    feetGroup.append(rightFootSide, rightFootTop, leftFootSide, leftFootTop);
    svg.appendChild(feetGroup);

    // --- Animated Robot Body Group (gentle hover-bob) ---
    const bodyGroup = el('g');

    // Back-right ribbed ear/hip knob peeking behind torso
    const backKnob = el('g');
    backKnob.appendChild(
      el('rect', {
        x: '73',
        y: '55.5',
        width: '9.5',
        height: '11.5',
        rx: '3.5',
        fill: `url(#${knobGradId})`,
        stroke: INK,
        'stroke-width': '2',
      })
    );
    for (const rx of [76.5, 78.6, 80.5]) {
      backKnob.appendChild(
        el('line', {
          x1: rx,
          y1: '56.8',
          x2: rx,
          y2: '65.8',
          stroke: 'rgba(20,22,25,0.45)',
          'stroke-width': '0.9',
        })
      );
    }
    bodyGroup.appendChild(backKnob);

    // Lower rounded slate-grey hip/base chassis
    const baseMain = el('path', {
      d: 'M 25.5 67.5 L 74.5 65.5 L 74.5 76.5 C 74.5 81.8 69.5 85 62 85 L 39.5 85.2 C 30.8 85.2 25.5 81.4 25.5 75.5 Z',
      fill: palette.baseFront,
      stroke: INK,
      'stroke-width': '2.2',
      'stroke-linejoin': 'round',
    });
    const baseLeftShade = el('path', {
      d: 'M 25.5 67.5 L 39 69 L 39 85.1 C 30.8 85 25.5 81.3 25.5 75.5 Z',
      fill: palette.baseSide,
    });
    const baseTopRim = el('path', {
      d: 'M 38.5 68.8 L 73 66.8',
      stroke: palette.baseRim,
      'stroke-width': '1.3',
      'stroke-linecap': 'round',
      opacity: '0.65',
    });
    bodyGroup.append(baseMain, baseLeftShade, baseTopRim);

    // Optional Top Accessories (Antenna / Vents for variants)
    const accessoryGroup = el('g');
    bodyGroup.appendChild(accessoryGroup);

    // Upper chunky cream/ivory CRT body shell (3/4 isometric extrusion)
    const shellOuter = el('path', {
      d: 'M 23.5 28.5 C 23.5 21 28.5 16.5 36.5 14.8 L 53.5 13.5 C 67 13.5 76.5 19.5 76.5 31 L 76.5 63.5 C 76.5 67 73 69.2 68 69.5 L 38.5 70.5 C 34 70.5 31 73.2 28.5 73.2 C 25.8 73.2 24 70.8 24 67 Z',
      fill: `url(#${shellGradId})`,
      stroke: INK,
      'stroke-width': '2.3',
      'stroke-linejoin': 'round',
    });
    // Shaded left side wall of ivory CRT casing (creates authentic 3D depth from Image 1)
    const shellLeftWall = el('path', {
      d: 'M 24.4 29.2 C 24.4 23.6 28 19.6 33.8 18 L 36.8 17.5 L 36.8 69.3 C 33 69.6 30.8 72.1 28.6 72.1 C 26.5 72.1 25 70 25 66.8 Z',
      fill: '#b9b6aa',
    });
    // Crisp top-left cream highlight bevel
    const shellTopHighlight = el('path', {
      d: 'M 26.8 25.5 C 28.5 20.4 33 17.6 39 16.5 L 44.5 16',
      fill: 'none',
      stroke: '#f4f2ea',
      'stroke-width': '2.4',
      'stroke-linecap': 'round',
    });
    // Subtle front-lower cream lip seam above dark hip
    const shellFrontApron = el('path', {
      d: 'M 36.8 59.5 L 75.3 58.2 L 75.3 63.5 C 75.3 66.2 72.5 68.1 67.8 68.4 L 38.5 69.4 L 36.8 69.3 Z',
      fill: '#dedbd0',
    });
    // Re-stroke outer shell border cleanly on top of interior fills
    const shellBorder = el('path', {
      d: 'M 23.5 28.5 C 23.5 21 28.5 16.5 36.5 14.8 L 53.5 13.5 C 67 13.5 76.5 19.5 76.5 31 L 76.5 63.5 C 76.5 67 73 69.2 68 69.5 L 38.5 70.5 C 34 70.5 31 73.2 28.5 73.2 C 25.8 73.2 24 70.8 24 67 Z',
      fill: 'none',
      stroke: INK,
      'stroke-width': '2.3',
      'stroke-linejoin': 'round',
    });
    bodyGroup.append(shellOuter, shellLeftWall, shellTopHighlight, shellFrontApron, shellBorder);

    // Front-left ribbed cylindrical metallic knob/dial (signature detail from Image 1)
    const frontKnob = el('g');
    frontKnob.appendChild(
      el('path', {
        d: 'M 20.5 55.2 L 29.8 54.4 C 33.4 54.4 35.4 57.6 35.4 61.5 C 35.4 65.4 33.2 68.4 29.6 68.6 L 20.5 69 Z',
        fill: `url(#${knobGradId})`,
        stroke: INK,
        'stroke-width': '2.1',
        'stroke-linejoin': 'round',
      })
    );
    // Ribbed grooves along the cylinder barrel
    for (const gx of [25.6, 27.6, 29.6, 31.6, 33.4]) {
      frontKnob.appendChild(
        el('path', {
          d: `M ${gx} 55.2 C ${gx + 1.1} 58, ${gx + 1.1} 65, ${gx - 0.1} 68.2`,
          fill: 'none',
          stroke: 'rgba(18,20,23,0.48)',
          'stroke-width': '1',
        })
      );
    }
    // Circular metallic end-cap facing front-left
    frontKnob.appendChild(
      el('ellipse', {
        cx: '20.5',
        cy: '62.1',
        rx: '4.6',
        ry: '6.8',
        fill: '#787b7a',
        stroke: INK,
        'stroke-width': '2.1',
      })
    );
    frontKnob.appendChild(
      el('ellipse', {
        cx: '19.8',
        cy: '60.8',
        rx: '2.1',
        ry: '3.2',
        fill: 'rgba(255,255,255,0.16)',
      })
    );
    bodyGroup.appendChild(frontKnob);

    // --- Thick Warm-Taupe Recessed CRT Monitor Bezel ---
    const bezelOuter = el('rect', {
      x: '32',
      y: '14.5',
      width: '48',
      height: '45.5',
      rx: '11.5',
      fill: '#5c5850',
      stroke: INK,
      'stroke-width': '2.3',
    });
    // Subtle top bevel catchlight on bezel
    const bezelHighlight = el('path', {
      d: 'M 39 16.4 L 72.5 16.4 C 76.2 16.4 78.2 18.8 78.4 22.5',
      fill: 'none',
      stroke: 'rgba(255,255,255,0.16)',
      'stroke-width': '1.6',
      'stroke-linecap': 'round',
    });
    // Inner dark recessed lip around CRT glass
    const bezelInner = el('rect', {
      x: '35.8',
      y: '19.8',
      width: '40.8',
      height: '33.8',
      rx: '7.8',
      fill: '#3c3933',
      stroke: INK,
      'stroke-width': '1.6',
    });
    // Curved CRT Glass Screen
    const crtScreen = el('rect', {
      x: '37.5',
      y: '21.5',
      width: '37.5',
      height: '30.5',
      rx: '6.2',
      fill: `url(#${screenGradId})`,
      stroke: '#181c1a',
      'stroke-width': '1.2',
    });
    // Delicate top-left curved glass sheen
    const crtSheen = el('path', {
      d: 'M 41 24.2 C 48 23.2 58 23.2 69 24.4',
      fill: 'none',
      stroke: 'rgba(255,255,255,0.09)',
      'stroke-width': '1.6',
      'stroke-linecap': 'round',
    });

    // Tiny glowing power LED centered on bottom bezel lip
    const powerLed = el('rect', {
      x: '54.2',
      y: '55.4',
      width: '4.4',
      height: '2',
      rx: '1',
      fill: palette.led,
      filter: size >= 44 ? `url(#${glowId})` : 'none',
    });

    bodyGroup.append(bezelOuter, bezelHighlight, bezelInner, crtScreen, crtSheen, powerLed);

    // --- Pixel-Matrix Eyes + Working Scanline Inside Clipped CRT Screen ---
    const eyesViewport = el('g', { 'clip-path': `url(#${screenClipId})` });
    const scanlineBar = el('rect', {
      x: '37.5',
      y: '20',
      width: '37.5',
      height: '3.6',
      fill: palette.eyeCore,
      opacity: '0',
    });
    const faceGroup = el('g', { filter: size >= 36 ? `url(#${glowId})` : 'none' });
    const leftEyeGroup = el('g');
    const rightEyeGroup = el('g');
    faceGroup.append(leftEyeGroup, rightEyeGroup);
    eyesViewport.append(scanlineBar, faceGroup);
    bodyGroup.appendChild(eyesViewport);

    svg.appendChild(bodyGroup);
    container.replaceChildren(svg);

    let isBlinking = false;
    let activeEyeModeKey = '';

    function renderAccessories() {
      accessoryGroup.replaceChildren();
      if (variant === 2) {
        // Retro signal antenna with glowing phosphor tip
        accessoryGroup.appendChild(
          el('path', {
            d: 'M 54 14 C 54 9 57 6.5 60 5.5',
            fill: 'none',
            stroke: INK,
            'stroke-width': '2.2',
            'stroke-linecap': 'round',
          })
        );
        accessoryGroup.appendChild(
          el('circle', {
            cx: '60.5',
            cy: '5.3',
            r: '2.7',
            fill: palette.led,
            stroke: INK,
            'stroke-width': '1.6',
          })
        );
      } else if (variant === 3) {
        // Subtle top retro cooling vent slots
        for (const vx of [41, 45.5, 50]) {
          accessoryGroup.appendChild(
            el('line', {
              x1: vx,
              y1: '15.2',
              x2: vx + 1.5,
              y2: '15.2',
              stroke: INK,
              'stroke-width': '1.3',
              'stroke-linecap': 'round',
              opacity: '0.45',
            })
          );
        }
      }
    }

    function getAnimatedEyePair(blinkNow, phaseStep) {
      if (state === 'working') {
        const frames = [
          ['work1', 'work2'],
          ['work2', 'work3'],
          ['work3', 'work1'],
        ];
        return frames[phaseStep % frames.length];
      }
      if (state === 'waiting') {
        return phaseStep % 2 === 0 ? ['wait1', 'wait2'] : ['wait2', 'wait1'];
      }
      if (blinkNow) return ['blink', 'blink'];
      return getEyePairForVariant(variant);
    }

    function renderEyes(blinkNow, phaseStep = 0) {
      const [leftKey, rightKey] = getAnimatedEyePair(blinkNow, phaseStep);
      const modeKey = `${leftKey}:${rightKey}:${palette.eye}`;
      if (modeKey === activeEyeModeKey) return;
      activeEyeModeKey = modeKey;
      const cell = 1.65;
      const gap = 0.32;
      populatePixelEye(leftEyeGroup, leftKey, 41.8, 31.2, cell, gap, palette.eye, palette.eyeCore);
      populatePixelEye(rightEyeGroup, rightKey, 58.6, 31.2, cell, gap, palette.eye, palette.eyeCore);
    }

    function applyPalette() {
      palette = computePalette(hue);
      scrStop1.setAttribute('stop-color', palette.screenTop);
      scrStop2.setAttribute('stop-color', palette.screenBot);
      baseMain.setAttribute('fill', palette.baseFront);
      baseLeftShade.setAttribute('fill', palette.baseSide);
      baseTopRim.setAttribute('stroke', palette.baseRim);
      leftFootTop.setAttribute('fill', palette.footTop);
      rightFootTop.setAttribute('fill', palette.footTop);
      leftFootSide.setAttribute('fill', palette.footSide);
      rightFootSide.setAttribute('fill', palette.footSide);
      powerLed.setAttribute('fill', palette.led);
      scanlineBar.setAttribute('fill', palette.eyeCore);
      activeEyeModeKey = '';
      renderAccessories();
      renderEyes(isBlinking, 0);
    }

    applyPalette();

    // Subtle initial resting gaze pose
    const initGaze = projectSphereGaze(Math.sin(seed + 1) * 0.14, Math.cos(seed * 0.7) * 0.08, 2.8);
    faceGroup.setAttribute('transform', `translate(${initGaze.dx.toFixed(2)}, ${initGaze.dy.toFixed(2)})`);

    let rafId = null;
    let lastDraw = 0;
    let nextBlinkAt = performance.now() + 2400 + (variant * 420);
    let blinkEndAt = 0;

    function applyStaticStatePose() {
      svg.setAttribute('data-avatar-state', state);
      if (state === 'working') {
        scanlineBar.setAttribute('opacity', '0.26');
        scanlineBar.setAttribute('y', '32');
        bodyGroup.setAttribute('transform', 'translate(0, -1.2) rotate(2.4 50 74)');
        powerLed.setAttribute('opacity', '0.9');
        renderEyes(false, 0);
      } else if (state === 'waiting') {
        scanlineBar.setAttribute('opacity', '0');
        bodyGroup.setAttribute('transform', 'translate(0, -0.5) rotate(-3.5 50 74)');
        powerLed.setAttribute('opacity', '0.75');
        renderEyes(false, 0);
      } else {
        scanlineBar.setAttribute('opacity', '0');
        bodyGroup.setAttribute('transform', 'translate(0, 0)');
        powerLed.setAttribute('opacity', '1');
        renderEyes(false, 0);
      }
    }

    function frame(now) {
      if (!svg.isConnected) {
        rafId = null;
        return;
      }
      if (!document.hidden && now - lastDraw >= FRAME_INTERVAL_MS) {
        lastDraw = now;
        const t = now / 1000;

        if (state === 'working') {
          // Energetic computing hop + lively side-to-side head tilt
          const hop = -Math.abs(Math.sin(t * 5.8 + variant)) * 2.15;
          const tilt = Math.sin(t * 4.6 + variant) * 3.8;
          bodyGroup.setAttribute('transform', `translate(0, ${hop.toFixed(2)}) rotate(${tilt.toFixed(2)} 50 74)`);

          // Active rapid scanning gaze inside CRT screen
          const yaw = Math.sin(t * 5.2 + seed) * 0.56;
          const pitch = Math.cos(t * 3.8) * 0.28;
          const gaze = projectSphereGaze(yaw, pitch, 3.8);
          faceGroup.setAttribute('transform', `translate(${gaze.dx.toFixed(2)}, ${gaze.dy.toFixed(2)})`);

          // Sweeping phosphor scanline bar across CRT screen
          const scanY = 20 + ((t * 28) % 33);
          scanlineBar.setAttribute('y', scanY.toFixed(2));
          scanlineBar.setAttribute('opacity', '0.24');

          // Fast pulsing power LED
          const pulse = 0.5 + 0.5 * Math.sin(t * 10.5);
          powerLed.setAttribute('opacity', (0.35 + pulse * 0.65).toFixed(2));

          // Cycling pixel-matrix processing eyes
          const workStep = Math.floor(t * 4.5);
          renderEyes(false, workStep);
          if (global.BotverseSound && typeof global.BotverseSound.playRobot === 'function') {
            global.BotverseSound.playRobot('working', { seed, immediate: false });
          }
        } else if (state === 'waiting') {
          // Curious tilted listening/waiting posture
          const dy = Math.sin(t * 2.1 + variant) * 1.0;
          const tilt = -3.8 + Math.sin(t * 1.6) * 1.2;
          bodyGroup.setAttribute('transform', `translate(0, ${dy.toFixed(2)}) rotate(${tilt.toFixed(2)} 50 74)`);

          const gaze = projectSphereGaze(Math.sin(t * 1.3) * 0.25, -0.1, 3.0);
          faceGroup.setAttribute('transform', `translate(${gaze.dx.toFixed(2)}, ${gaze.dy.toFixed(2)})`);

          scanlineBar.setAttribute('opacity', '0');
          const breath = 0.5 + 0.5 * Math.sin(t * 3.2);
          powerLed.setAttribute('opacity', (0.55 + breath * 0.45).toFixed(2));
          renderEyes(false, Math.floor(t * 2.2));
          if (global.BotverseSound && typeof global.BotverseSound.playRobot === 'function') {
            global.BotverseSound.playRobot('waiting', { seed, immediate: false });
          }
        } else {
          // Calm idle breathing bob + gentle subtle sway + natural periodic blink
          const dy = Math.sin(t * 1.55 + variant) * 0.85;
          const sway = Math.sin(t * 0.72 + variant) * 0.9;
          bodyGroup.setAttribute('transform', `translate(0, ${dy.toFixed(2)}) rotate(${sway.toFixed(2)} 50 74)`);

          const yaw = Math.sin(t * 0.75 + seed) * 0.24;
          const pitch = Math.cos(t * 0.58) * 0.14;
          const gaze = projectSphereGaze(yaw, pitch, 3.4);
          faceGroup.setAttribute('transform', `translate(${gaze.dx.toFixed(2)}, ${gaze.dy.toFixed(2)})`);

          scanlineBar.setAttribute('opacity', '0');
          powerLed.setAttribute('opacity', '1');

          if (now >= nextBlinkAt) {
            blinkEndAt = now + 130;
            nextBlinkAt = now + 3100 + Math.random() * 2500;
          }
          const shouldBlink = now <= blinkEndAt;
          if (shouldBlink !== isBlinking) {
            isBlinking = shouldBlink;
            if (isBlinking && global.BotverseSound && typeof global.BotverseSound.playRobot === 'function') {
              global.BotverseSound.playRobot('blink', { seed, immediate: false });
            }
          }
          renderEyes(isBlinking, 0);
        }
      }
      rafId = requestAnimationFrame(frame);
    }

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    applyStaticStatePose();

    if (!reducedMotion && (animate || state === 'working' || state === 'waiting')) {
      rafId = requestAnimationFrame(frame);
    }

    return {
      setState(nextState) {
        const cleanNext = nextState || 'idle';
        const changed = cleanNext !== state;
        state = cleanNext;
        activeEyeModeKey = '';
        applyStaticStatePose();
        if (changed && global.BotverseSound && typeof global.BotverseSound.playRobot === 'function') {
          if (state === 'working') {
            global.BotverseSound.playRobot('working', { seed, immediate: true });
          } else if (state === 'waiting') {
            global.BotverseSound.playRobot('waiting', { seed, immediate: true });
          } else if (state === 'error') {
            global.BotverseSound.playRobot('error', { seed, immediate: true });
          } else {
            global.BotverseSound.playRobot('idle', { seed, immediate: true });
          }
        }
        if (!reducedMotion && (animate || state === 'working' || state === 'waiting') && !rafId) {
          rafId = requestAnimationFrame(frame);
        }
      },
      setHue(newHue) {
        hue = Number.isFinite(newHue) ? newHue : 150;
        applyPalette();
      },
      setSeed(newSeed) {
        seed = Number.isFinite(newSeed) ? newSeed : 0;
        variant = getVariantIndex(seed);
        activeEyeModeKey = '';
        renderAccessories();
        renderEyes(isBlinking, 0);
        if (global.BotverseSound && typeof global.BotverseSound.playRobot === 'function') {
          global.BotverseSound.playRobot('blink', { seed, immediate: true });
        }
      },
      destroy() {
        if (rafId) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
      },
    };
  }

  global.BotverseAvatar = {
    mountAvatar,
    computeTargetRadii,
    buildCatmullRomPath,
    projectSphereGaze,
    AVATAR_SWATCHES,
    AVATAR_VARIANTS,
  };
})(window);
