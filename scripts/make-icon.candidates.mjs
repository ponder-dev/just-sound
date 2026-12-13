/*
 * Just Sound's icon. Three candidates, selected by argv: a, b or c.
 *
 * Round 1 was a speaker cabinet and round 2 was a microphone. Both were wrong
 * for the same reason, which took two rounds to name: a microphone means
 * "sound", and "sound" was already the ambiguous half of the name. The mark
 * restated the question instead of answering it. The answer the name is missing
 * is "of a video", so every candidate here is film plus an audio verb.
 *
 * Film is the shared video vocabulary, not the family badge. The family is the
 * tile, the palette and the soft rounded shapes; film only appears on tools
 * whose name does not say what they operate on. Wherever it appears it is
 * rendered identically: same body gradient, same sprocket size, spacing and
 * inset, same corner radius. What changes between tools is the arrangement.
 *
 *   a  waveform across a horizontal strip. Most legible, least specific.
 *   b  the optical soundtrack down a vertical strip. True to real film, and
 *      obscure enough that it may read as a decorative stripe.
 *   c  headphones over a strip. Two objects, but one is resting on the other
 *      rather than sitting beside it, so it is a scene and not a diagram.
 *
 * Sizes 32 and 128 are what these are judged at. 16 is not a target: at that
 * size somebody is reading the name, and "Just" plus the tile already do that
 * job.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, '..', 'build', 'icon.svg');
const variant = (process.argv[2] || 'a').toLowerCase();

const CANVAS = 1024;
const ART = 824;          // filling the canvas makes it look oversized in the Dock
const N = 5;              // about what macOS uses; a circular arc reads as wrong
const GRADIENT = { from: '#6d8bff', to: '#8a5cf6' };

// The shared film part. These five numbers are the vocabulary: they are the
// same here, in Just Cut and in Just Color, and a strip of a different length
// gets more sprockets rather than wider ones.
const FILM = { r: 22, perf: 34, step: 93, inset: 26, hole: 7 };

function squirclePath(cx, cy, radius, exponent, steps = 720) {
  const pts = [];
  for (let i = 0; i < steps; i++) {
    const t = (i / steps) * 2 * Math.PI;
    const c = Math.cos(t), s = Math.sin(t);
    const x = cx + radius * Math.sign(c) * Math.abs(c) ** (2 / exponent);
    const y = cy + radius * Math.sign(s) * Math.abs(s) ** (2 / exponent);
    pts.push(`${x.toFixed(2)},${y.toFixed(2)}`);
  }
  return 'M' + pts.join('L') + 'Z';
}

function holes(x, y, along, count, vertical) {
  let s = '';
  const used = count * FILM.step;
  const start = (along - used) / 2 + (FILM.step - FILM.perf) / 2;
  for (let i = 0; i < count; i++) {
    const d = start + i * FILM.step;
    const hx = vertical ? x : x + d;
    const hy = vertical ? y + d : y;
    s += `<rect x="${hx.toFixed(1)}" y="${hy.toFixed(1)}" width="${FILM.perf}" `
       + `height="${FILM.perf}" rx="${FILM.hole}" fill="#eef0f6" opacity="0.95"/>`;
  }
  return s;
}

// edges: which sides carry sprockets. 'both' for a strip seen flat, 'one' for a
// vertical strip where the other edge is the optical track.
function strip(x, y, w, h, { vertical = false, edges = 'both' } = {}) {
  const along = vertical ? h : w;
  const count = Math.floor(along / FILM.step);
  let perfs = '';
  if (vertical) {
    perfs += holes(x + FILM.inset, y, h, count, true);
    if (edges === 'both') perfs += holes(x + w - FILM.inset - FILM.perf, y, h, count, true);
  } else {
    perfs += holes(x, y + FILM.inset, w, count, false);
    if (edges === 'both') perfs += holes(x, y + h - FILM.inset - FILM.perf, w, count, false);
  }
  return `
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${FILM.r}" fill="url(#film)"/>
    <rect x="${x}" y="${y}" width="${w}" height="14" rx="7" fill="#ffffff" opacity="0.18"/>
    ${perfs}`;
}

// ---- a: waveform across a horizontal strip -------------------------------
function variantA() {
  const S = { x: 120, y: 372, w: 784, h: 280 };
  const mid = S.y + S.h / 2;
  // Heights chosen by hand, not generated: a symmetric or random bar set reads
  // as a chart. This is loud, quiet, loud, which is what speech looks like.
  const bars = [78, 138, 196, 118, 232, 168, 96, 204, 146, 84, 176, 110];
  const bw = 34, gap = 18;
  const total = bars.length * bw + (bars.length - 1) * gap;
  let x = (CANVAS - total) / 2;
  let s = '';
  for (const b of bars) {
    s += `<rect x="${x.toFixed(1)}" y="${(mid - b / 2).toFixed(1)}" width="${bw}" `
       + `height="${b}" rx="${bw / 2}" fill="#ffd93d"/>`;
    x += bw + gap;
  }
  return strip(S.x, S.y, S.w, S.h) + s;
}

// ---- b: the optical soundtrack down a vertical strip ---------------------
function variantB() {
  const S = { x: 330, y: 140, w: 364, h: 744 };
  // A variable area track: two mirrored edges around a spine, which is exactly
  // how sound was actually printed onto film.
  const spine = S.x + S.w - FILM.inset - 46;
  const amp = [22, 40, 30, 52, 26, 44, 34, 56, 28, 38, 46, 24];
  const stepY = S.h / amp.length;
  let left = '', right = '';
  amp.forEach((a, i) => {
    const y = S.y + i * stepY + stepY / 2;
    left += `${(spine - a).toFixed(1)},${y.toFixed(1)} `;
    right = `${(spine + a).toFixed(1)},${y.toFixed(1)} ` + right;
  });
  return strip(S.x, S.y, S.w, S.h, { vertical: true, edges: 'one' })
    + `<polygon points="${left}${right}" fill="#ffd93d"/>`;
}

// ---- c: headphones resting over a strip ----------------------------------
function variantC() {
  const S = { x: 150, y: 470, w: 724, h: 250 };
  const CUP = { w: 120, h: 200, r: 52, y: 440 };
  return strip(S.x, S.y, S.w, S.h)
    + `<path d="M236,470 C236,214 788,214 788,470" fill="none" stroke="#ffd93d"
             stroke-width="48" stroke-linecap="round"/>`
    + `<rect x="176" y="${CUP.y}" width="${CUP.w}" height="${CUP.h}" rx="${CUP.r}" fill="url(#cup)"/>`
    + `<rect x="728" y="${CUP.y}" width="${CUP.w}" height="${CUP.h}" rx="${CUP.r}" fill="url(#cup)"/>`;
}

const bodies = { a: variantA, b: variantB, c: variantC };
if (!bodies[variant]) {
  console.error(`unknown variant "${variant}", expected a, b or c`);
  process.exit(1);
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS}" height="${CANVAS}" viewBox="0 0 ${CANVAS} ${CANVAS}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.35" y2="1">
      <stop offset="0" stop-color="${GRADIENT.from}"/>
      <stop offset="1" stop-color="${GRADIENT.to}"/>
    </linearGradient>
    <linearGradient id="film" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#3b3b47"/>
      <stop offset="1" stop-color="#1b1b23"/>
    </linearGradient>
    <linearGradient id="cup" x1="0" y1="0" x2="0.2" y2="1">
      <stop offset="0" stop-color="#ffe066"/>
      <stop offset="1" stop-color="#ffd93d"/>
    </linearGradient>
    <filter id="drop" x="-30%" y="-30%" width="160%" height="160%">
      <feDropShadow dx="0" dy="12" stdDeviation="15" flood-color="#0b0910" flood-opacity="0.30"/>
    </filter>
  </defs>

  <path d="${squirclePath(CANVAS / 2, CANVAS / 2, ART / 2, N)}" fill="url(#bg)"/>

  <g filter="url(#drop)">
    ${bodies[variant]()}
  </g>
</svg>
`;

fs.writeFileSync(out, svg);
console.log(`build/icon.svg written, variant ${variant}, tile ${ART} inside ${CANVAS}, exponent ${N}`);
