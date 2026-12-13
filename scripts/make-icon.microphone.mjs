/*
 * KEPT ON PURPOSE, NOT IN USE. Just Sound round 2, the microphone in a cradle.
 * Nothing builds from this file.
 *
 * Rejected 2026-08-28 for the rule that came out of the same conversation: a
 * microphone means "sound", and "sound" was already the ambiguous half of the
 * name, so the mark restated the question instead of answering it. Round 3 adds
 * film, which supplies the missing word.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, '..', 'build', 'icon.svg');

const CANVAS = 1024;
const ART = 824;
const N = 5;
const GRADIENT = { from: '#6d8bff', to: '#8a5cf6' };

const CAPSULE = { x: 422, y: 196, w: 180, h: 336, r: 90 };
const GRILLE = { count: 3, w: 104, h: 20, top: 258, gap: 54 };
const CRADLE = { left: 348, right: 676, top: 430, y: 520, stroke: 42 };
const STEM = { x: 490, y: 684, w: 44, h: 92 };
const BASE = { x: 396, y: 770, w: 232, h: 48, r: 24 };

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

const grille = Array.from({ length: GRILLE.count }, (_, i) =>
  `<rect x="${(CANVAS - GRILLE.w) / 2}" y="${GRILLE.top + i * GRILLE.gap}" width="${GRILLE.w}" `
  + `height="${GRILLE.h}" rx="${GRILLE.h / 2}" fill="#8e94a8" opacity="0.5"/>`).join('');

const radius = (CRADLE.right - CRADLE.left) / 2;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS}" height="${CANVAS}" viewBox="0 0 ${CANVAS} ${CANVAS}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.35" y2="1">
      <stop offset="0" stop-color="${GRADIENT.from}"/>
      <stop offset="1" stop-color="${GRADIENT.to}"/>
    </linearGradient>
    <linearGradient id="steel" x1="0" y1="0" x2="0.3" y2="1">
      <stop offset="0" stop-color="#f4f4f8"/>
      <stop offset="1" stop-color="#bcc2d2"/>
    </linearGradient>
    <filter id="drop" x="-30%" y="-30%" width="160%" height="160%">
      <feDropShadow dx="0" dy="12" stdDeviation="15" flood-color="#0b0910" flood-opacity="0.30"/>
    </filter>
  </defs>

  <path d="${squirclePath(CANVAS / 2, CANVAS / 2, ART / 2, N)}" fill="url(#bg)"/>

  <g filter="url(#drop)">
    <rect x="${BASE.x}" y="${BASE.y}" width="${BASE.w}" height="${BASE.h}" rx="${BASE.r}" fill="url(#steel)"/>
    <rect x="${STEM.x}" y="${STEM.y}" width="${STEM.w}" height="${STEM.h}" fill="url(#steel)"/>

    <path d="M${CRADLE.left},${CRADLE.top} V${CRADLE.y} A${radius},${radius} 0 0 0 ${CRADLE.right},${CRADLE.y} V${CRADLE.top}"
          fill="none" stroke="#ffd93d" stroke-width="${CRADLE.stroke}" stroke-linecap="round"/>

    <rect x="${CAPSULE.x}" y="${CAPSULE.y}" width="${CAPSULE.w}" height="${CAPSULE.h}" rx="${CAPSULE.r}" fill="url(#steel)"/>
    <rect x="${CAPSULE.x}" y="${CAPSULE.y}" width="${CAPSULE.w}" height="${CAPSULE.r}" rx="${CAPSULE.r / 2}"
          fill="#ffffff" opacity="0.35"/>
    ${grille}
  </g>
</svg>
`;

fs.writeFileSync(out, svg);
console.log(`build/icon.svg written, tile ${ART} inside ${CANVAS}, exponent ${N}`);
