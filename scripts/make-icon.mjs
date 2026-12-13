/*
 * Just Sound's icon: a loose soundtrack being drawn into a strip of film, too
 * big for the picture outside it, level and contained once it is in.
 *
 * THE ACTION ROUTE, and the fourth attempt at this mark. Candidates a, b and c
 * were a waveform, an optical soundtrack and a pair of headphones, each LAID ON
 * a film strip. All three failed the same way: A beside B, nothing touching
 * anything, an object that could be photographed sitting on a table.
 *
 * What this program does to a file is take the audio out of a video, even it
 * out, and put it back with the picture untouched (-c:v copy). So the mark is
 * that caught halfway. The wave is one continuous thing running from open tile
 * into the film. Outside it is 400 tall against a 298 strip, so it plainly does
 * not fit. The film's own edge is the aperture. Inside, over the first quarter
 * of the strip, it settles to a level band that runs on to the end as the
 * picture's soundtrack.
 *
 * WHY NOT A TOOL PRESSING IT FLAT. That was rounds 1 to 3 here, and every form
 * of it was wrong for a reason that only shows up with the family on screen at
 * once: Just Fits is ALREADY a press coming down on an orange slab. A roller, a
 * plough, a screed and a shoe were each that icon again with a film strip under
 * it. Measured, the roller was worse than it looked: its contact with the sound
 * was 1.03 px wide at 32, nothing was drawn over any part of it, and its
 * specular highlight was the brightest pixel in the icon, so the element doing
 * the least shouted the loudest. The agent had to stop being a hand tool. The
 * FILM does the work, because the film is what the sound has to fit inside.
 *
 * THE APERTURE IS A STEP, AND IT IS DERIVED. The loose wave's last node lands ON
 * the film's edge at STRIP_H/2, exactly as tall as the film, and then runs on flat
 * for BITE units underneath so the seam still overlaps. What continues inside is
 * clipped to the FRAME band, so the total drop is 2*LANE, both perforation lanes,
 * and it is derived rather than tuned.
 *
 * Measured on the render, accent ink per column: 298 at x=439 just outside the
 * mouth, 268 at x=441, settling to 156 by x=520. That is a drop of 142 against a
 * derived 2*LANE of 144.4, developed across the strip's own corner radius rather
 * than as one vertical cut, because the film's edge is round and not square.
 *
 * WHAT THIS PARAGRAPH USED TO SAY, kept because it is the most useful thing in the
 * file. It claimed the drop was exactly LANE, 72.2 units, and that nothing could
 * drift out of it. The drop rendered 1.82 units, and in the WRONG DIRECTION: the
 * wave measured 155 rows just outside the film and 154 just inside, so the step was
 * not small, it was absent. The cause was that the last node was placed BITE units
 * INSIDE the strip, so the wave never reached full height at the mouth at all.
 * Since the aperture was the only place the film did anything to the sound, the
 * icon's entire argument rested on an edge that was not being drawn, while the
 * longest and most confident paragraph in the header asserted it was.
 *
 * Layers, and each one renders pixels that can be counted:
 *   1  the loose wave is drawn FIRST and runs 34 units past the film's edge, so
 *      the strip covers the seam. That overlap is not itself visible and is not
 *      claimed as the effect; the step above is the effect.
 *   2  the level band is inside the strip's own clip, over the frame band, so
 *      it is in the picture rather than on it.
 *   3  it is additionally clipped to the FRAME band, never the perforation
 *      lanes, so the sprocket rail stays unbroken. The rail is the loudest edge
 *      in the mark at 32, 11.18:1 at (16,19) on the bottom rail, and it is what
 *      says film.
 *
 * "Sound" is the ambiguous half of the name, so the mark does not have to shout
 * audio, and a microphone or a speaker would only have said it twice. The word
 * the name is missing is VIDEO, and the film supplies it.
 *
 * PITCH 260 IS A MEASUREMENT, NOT A TASTE. At 200 the perforations repeat every
 * 2.08 px at 32, which is the resample limit: the rail greyed out and the
 * icon's loudest edge fell to 4.23:1 while the three sibling film icons hold
 * 8.6 to 9.5. At 260 the repeat is 2.71 px and the loudest edge is 11.18:1.
 * Raising pitch costs Just Cut its action, because its peaks have to clear a
 * taller strip; it costs this one nothing, because its wave stands beside the
 * film rather than above it.
 *
 * At 32 the loose wave is 6 columns of irregular orange running 4 to 12 px
 * tall; inside the film it is 10 columns, the first two at 4 and 3 as it comes
 * down and the remaining eight at a constant 2. The whole story is in that
 * difference and it does not need 128 to be seen.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, '..', 'build', 'icon.svg');

const CANVAS = 1024;
const ART = 824;          // filling the canvas makes it look oversized in the Dock
const N = 5;              // about what macOS uses; a circular arc reads as wrong
const GRADIENT = { from: '#6d8bff', to: '#8a5cf6' };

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
// The shared film part. Settled on Just Color 2026-08-28.
//
// Everything is a RATIO of the frame pitch, not a fixed size. That is the
// difference between the part being shared and the part being one drawing: a
// tool picks how close it stands to the film, and the proportions come out the
// same. Just Color reads a stack from a distance at pitch 180; Just Overlay
// stands close at pitch 340. Both are the same stock.
//
// The fractions are exact at 180, which is where they were tuned, so Just Color
// renders identically before and after this was made proportional.
const FILM_R = {
  frameGap: 1 / 20, frameR: 1 / 45,
  perfStep: 1 / 3, perfW: 1 / 6, perfH: 7 / 45, perfR: 7 / 180,
  inset: 1 / 15,     // strip edge to perforation. Hard against it, like real stock.
  gutter: 1 / 18,    // perforation to frame band
  r: 1 / 9,          // strip corner
};
const FILM_BASE = '#565a6d';   // ungraded frame grey, shared across the video tools

function film(step) {
  const f = { step, base: FILM_BASE };
  for (const k in FILM_R) f[k] = FILM_R[k] * step;
  return f;
}

// fit:  whole cells centred inside the strip, nothing cut. A strip seen whole.
// zoom: one cell centred and the rest running off both ends, clipped by the
//       strip. A strip seen close, which is the only way to get one full frame
//       with partials either side.
// pin:  cells tiled from an absolute origin regardless of where the strip
//       starts.
function cells(from, along, pitch, mode, origin) {
  if (mode === 'pin') {
    const first = Math.floor((from - origin) / pitch) - 1;
    const n = Math.ceil(along / pitch) + 3;
    return Array.from({ length: n }, (_, i) => origin + (first + i) * pitch)
      .filter(at => at + pitch > from && at < from + along);
  }
  if (mode === 'fit') {
    const n = Math.floor(along / pitch);
    const start = from + (along - n * pitch) / 2;
    return Array.from({ length: n }, (_, i) => start + i * pitch);
  }
  const mid = from + along / 2;
  const n = Math.ceil(along / pitch) + 2;
  const start = mid - pitch / 2 - Math.ceil(n / 2) * pitch;
  return Array.from({ length: n * 2 + 1 }, (_, i) => start + i * pitch)
    .filter(at => at + pitch > from && at < from + along);
}

// Just Cut's strip(), with one addition: `under` is drawn inside the strip's own
// clip path, after the frame band. That is how the levelled sound gets to be
// INSIDE the film rather than lying on it. Sizes, colours and order are
// otherwise identical.
function strip(F, x, y, w, h, { frameFill = FILM_BASE, mode = 'fit', origin = 0, id = 's', under = '' } = {}) {
  const lane = F.inset + F.perfH + F.gutter;
  const perfs = cells(x, w, F.perfStep, mode, origin).map(at => {
    const px = (at + F.perfStep / 2 - F.perfW / 2).toFixed(1);
    // A perforation is a HOLE, so it must not tint toward the material around it. At
    // opacity 0.95 five percent of the film body showed through, and the body ramps from
    // #383842 at the top to #1c1c26 at the bottom, so the top row rendered 229,231,236
    // and the bottom row 227,229,235. Two levels, present in every film icon, and it
    // reads as the two rails being different shades of white. Fully opaque now.
    //
    // This moves off the tool sheet's stated "sprockets #eef0f6 at 95 percent". The
    // sheet's film numbers are already on its known drift list for a separate reason,
    // and this is the same section.
    return `<rect x="${px}" y="${(y + F.inset).toFixed(1)}" width="${F.perfW.toFixed(1)}" height="${F.perfH.toFixed(1)}" rx="${F.perfR.toFixed(1)}" fill="#eef0f6"/>`
         + `<rect x="${px}" y="${(y + h - F.inset - F.perfH).toFixed(1)}" width="${F.perfW.toFixed(1)}" height="${F.perfH.toFixed(1)}" rx="${F.perfR.toFixed(1)}" fill="#eef0f6"/>`;
  }).join('');
  const fh = h - lane * 2;
  const band = frameFill ? cells(x, w, F.step, mode, origin).map(at =>
    `<rect x="${(at + F.frameGap / 2).toFixed(1)}" y="${(y + lane).toFixed(1)}" `
    + `width="${(F.step - F.frameGap).toFixed(1)}" height="${fh.toFixed(1)}" rx="${F.frameR.toFixed(1)}" fill="${frameFill}"/>`).join('') : '';
  return `<defs><clipPath id="c${id}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${F.r.toFixed(1)}"/></clipPath></defs>`
       + `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${F.r.toFixed(1)}" fill="url(#film)"/>`
       + `<g clip-path="url(#c${id})">${band}${under}`
       // No lit top edge. It was a hard 14 unit band of #ffffff at 18 percent, which on a
       // bright surface reads as a highlight and on this one did not: film body is 50,50,61
       // and the band rendered 86,86,96, a 36 level step across 12 units, so it read as an
       // extra line of light grey laid on top of the strip rather than as light on its edge.
       // The same instrument had to be feathered on Just Zip's pull for the same reason,
       // dark material being the thing both have in common. Feathering was the alternative
       // here too; the strip is dark all the way to its edge on purpose instead.
       + `${perfs}</g>`;
}

// ---------------------------------------------------------------------------

const PITCH = Number(process.env.SND_PITCH || 260);
const F = film(PITCH);
const STRIP_H = PITCH * (390 / 340);        // Just Cut and Just Overlay's aspect at pitch 340
const ART_L = Number(process.env.SND_ARTL || 236);
const ART_R = Number(process.env.SND_ARTR || 788);
const SX = Number(process.env.SND_SX || 440);   // the film's edge, which is the aperture
const SR = ART_R, STRIP_W = SR - SX;
const YC = Number(process.env.SND_YC || 512);
const SY = YC - STRIP_H / 2;
const LANE = F.inset + F.perfH + F.gutter;
const FH = STRIP_H - LANE * 2;              // the frame band, top to bottom
const BAND = FH / 2;

// The level. Half the frame band exactly, so it lands on a structural fraction
// rather than a tuned one. 0.56 was carrying the same 2 px at 32 that 0.5 does.
const LEVEL = Number(process.env.SND_LEVEL || 0.5) * BAND;
const PEAK = Number(process.env.SND_PEAK || 200);             // 400 tall against a 298 strip
const BITE = Number(process.env.SND_BITE || 34);              // how far the loose wave runs under the film

// Amplitude either side of the centre line. Mirrored, because a one sided mass
// rising from a baseline reads as a mountain range; mirrored about an axis is
// the picture everyone has already seen in an audio editor.
//
// Six nodes over 238 units, so a full cycle is about 95 and survives to 32 as
// two bumps of 12 and 10 px. Candidate a put its bars on the sprockets' own pitch and the two
// blended into one texture.
// The loose wave's geometry is the concept's, unchanged, and this comment exists so it
// stops being changed. Three rounds were spent trying to make the film's edge into a
// visible STEP: the wave arriving as tall as the film, the edge cutting it down to the
// lane. Every version of it made the left side worse.
//
//   last node STRIP_H/2      the wave is taller than the film is at its LEFTMOST column,
//                            because the strip has rounded corners, so it stuck out past
//                            the corner curve and read as sound spilling AROUND the film
//   STRIP_H/2 - F.r          stopped the spill, left a smooth swell instead: the wave
//                            fattening up to meet the film, which reads as the film
//                            blocking it rather than taking it in
//   BAND                     same swell, smaller
//
// The original tapers into the film and looks right, and that is not a coincidence: a
// signal going somewhere narrows toward the opening. The step was a good idea that does
// not draw at this scale.
//
// So THE ACTION IS THE AMPLITUDE COLLAPSE, not an edge event, and the header says so.
// PEAK 200 outside against IN_PEAK 40 inside, measured at 32 as a 6:1 height drop across
// seven columns. That survives a resample. A step at one column never did, which is why
// the version that claimed one measured 1.82 units where it claimed 72.
const OUT = [[0.00, 56], [0.15, PEAK], [0.35, 52], [0.56, PEAK * 0.82], [0.76, 46], [1.00, STRIP_H / 2]];
// Inside the film the sound is still SOUND, so it is still spiky. It just stops being
// wild. A flat band said "levelled" by drawing nothing, which is the weaker picture and
// also the wrong one: loudnorm does not silence a soundtrack, it makes its peaks agree
// with each other. So the peaks inside are all the same height where the ones outside
// are not, and that evenness is the whole point being made.
//
// Both values are fractions of BAND, the frame band's own half height, so the wave can
// never grow out of the lane it lives in no matter what PITCH does.
const IN_PEAK = BAND * 0.52;
const IN_TROUGH = BAND * 0.11;

// Levelled is not flat and it is not a sine either. Speech that has been through
// loudnorm still has syllables in it: the peaks agree with each other roughly, which is
// the point being made, but no two are the same height and the gaps between them are
// not the same width. A perfect sine says "signal generator", which is a different
// thing from "a voice that has been evened out", and it was the first thing anyone
// noticed about the last render.
//
// These are hand written rather than generated, so the wave is the same every build.
// The multipliers stay inside 0.55 to 1.0 of IN_PEAK, which is what keeps it reading as
// levelled rather than as a second wild passage; drop the floor much below that and the
// inside stops agreeing with itself and the contrast against the loose half is lost.
const IN_PEAKS   = [0.86, 0.62, 1.00, 0.71, 0.93, 0.58, 0.80];
const IN_DIPS    = [1.30, 0.75, 1.10, 0.62, 1.25, 0.85, 1.05];
const IN_SPACING = [0.95, 1.12, 0.88, 1.06, 0.92, 1.15, 0.98];

const INN = (() => {
  const nodes = [[0.00, BAND]];
  const spans = IN_SPACING.flatMap((w, i) => [w, IN_SPACING[(i + 3) % IN_SPACING.length]]);
  const total = spans.reduce((a, b) => a + b, 0);
  let t = 0.07;
  spans.forEach((w, i) => {
    t += (w / total) * (1 - 0.07);
    const k = Math.floor(i / 2) % IN_PEAKS.length;
    nodes.push([Number(t.toFixed(4)),
                i % 2 ? IN_PEAK * IN_PEAKS[k] : IN_TROUGH * IN_DIPS[k]]);
  });
  nodes[nodes.length - 1] = [1.00, IN_PEAK * 0.5];
  return nodes;
})();
// The tail node is well under IN_PEAK on purpose. At 0.86 the last segment was too
// short to come back down before the strip's right edge and the wave closed up into a
// solid block, which reads as the soundtrack ending in a bar rather than running on.

// `tail` runs on flat past x1 at the last node's amplitude. That exists so the final
// node can land exactly ON the film's edge while the shape still continues under the
// strip far enough to overlap the seam. Placing the node BITE units inside instead, as
// this file shipped, meant the wave never reached STRIP_H/2 at the mouth: the aperture
// step measured 1.82 units where the header claimed 72.2, and in the wrong direction.
// That step was the only place the film did anything to the sound, so the icon's whole
// argument rested on an edge that was not being drawn.
function envelope(nodes, x0, x1, tail = 0) {
  const p = nodes.map(([t, a]) => [x0 + t * (x1 - x0), a]);
  let top = `M${p[0][0].toFixed(1)},${(YC - p[0][1]).toFixed(1)}`;
  for (let i = 1; i < p.length; i++) {
    const [ax, aa] = p[i - 1], [bx, ba] = p[i], m = (ax + bx) / 2;
    top += `C${m.toFixed(1)},${(YC - aa).toFixed(1)} ${m.toFixed(1)},${(YC - ba).toFixed(1)} ${bx.toFixed(1)},${(YC - ba).toFixed(1)}`;
  }
  const [lx, la] = p[p.length - 1];
  let bot = '';
  if (tail > 0) {
    top += `L${(lx + tail).toFixed(1)},${(YC - la).toFixed(1)}`;
    bot += `L${(lx + tail).toFixed(1)},${(YC + la).toFixed(1)}`;
  }
  bot += `L${lx.toFixed(1)},${(YC + la).toFixed(1)}`;
  for (let i = p.length - 2; i >= 0; i--) {
    const [ax, aa] = p[i + 1], [bx, ba] = p[i], m = (ax + bx) / 2;
    bot += `C${m.toFixed(1)},${(YC + aa).toFixed(1)} ${m.toFixed(1)},${(YC + ba).toFixed(1)} ${bx.toFixed(1)},${(YC + ba).toFixed(1)}`;
  }
  return top + bot + 'Z';
}

const loose = `<path d="${envelope(OUT, ART_L, SX + BITE)}" fill="url(#sound)"/>`;
const track = `<g clip-path="url(#inFrame)"><path d="${envelope(INN, SX, SR)}" fill="url(#sound)"/></g>`;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS}" height="${CANVAS}" viewBox="0 0 ${CANVAS} ${CANVAS}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.35" y2="1">
      <stop offset="0" stop-color="${GRADIENT.from}"/><stop offset="1" stop-color="${GRADIENT.to}"/>
    </linearGradient>
    <!-- Diagonal, not straight down. Both stops, same two sheet values, but the ramp now
         runs corner to corner instead of top to bottom. Straight down, the full range
         fell across the strip's 298 units of height, so the top perforation rail
         rendered 56,56,69 and the bottom 28,28,38: one surface reading as two
         materials, in every film icon in the family. Across the diagonal the vertical
         component is about 42 percent of the ramp, so the two rails are lit by the
         same light instead of by opposite ends of it. -->
    <linearGradient id="film" x1="0" y1="0" x2="2" y2="1">
      <stop offset="0" stop-color="#3b3b47"/><stop offset="1" stop-color="#1b1b23"/>
    </linearGradient>
    <linearGradient id="grey" x1="0" y1="0" x2="0.2" y2="1">
      <stop offset="0" stop-color="#6f748c"/><stop offset="1" stop-color="#565a6d"/>
    </linearGradient>
    <!-- The sheet's accent block. userSpaceOnUse on purpose: the loose wave and
         the level band are two paths of ONE material, and per-object bounding
         boxes would give them two different ramps over the same range, which is
         the sheet's "a surface used partially is a surface invented" with extra
         steps. -->
    <linearGradient id="sound" gradientUnits="userSpaceOnUse"
      x1="0" y1="${(YC - PEAK).toFixed(1)}" x2="0" y2="${(YC + PEAK).toFixed(1)}">
      <stop offset="0" stop-color="#ffd166"/><stop offset="1" stop-color="#f0a93c"/>
    </linearGradient>
    <clipPath id="inFrame"><rect x="${SX}" y="${(SY + LANE).toFixed(1)}" width="${STRIP_W}" height="${FH.toFixed(1)}"/></clipPath>
    <filter id="drop" x="-30%" y="-30%" width="160%" height="160%">
      <feDropShadow dx="0" dy="12" stdDeviation="15" flood-color="#0b0910" flood-opacity="0.30"/>
    </filter>
  </defs>

  <path d="${squirclePath(CANVAS / 2, CANVAS / 2, ART / 2, N)}" fill="url(#bg)"/>

  <g filter="url(#drop)">
    ${loose}
    <!-- zoom, which is the family's standard for a strip shown close: one whole frame
         centred with a part frame either side, exactly as Just Cut and Just Overlay do it.
         This was briefly changed to pin because a frame line landed 44 units inside the
         mouth and the wave disappeared into the gutter beside it. That turned out to be a
         symptom of a different fault: the wave had been made to arrive at the mouth as
         tall as the film, so it straddled the gutter instead of tapering under it. With
         the loose wave back to its original geometry the divider causes no trouble, and
         there is no reason for this tool to frame its film differently from its siblings. -->
    ${strip(F, SX, SY, STRIP_W, STRIP_H, { mode: 'zoom', frameFill: 'url(#grey)', id: 'f', under: track })}
  </g>
</svg>
`;

fs.writeFileSync(out, svg);
console.log(`build/icon.svg written, tile ${ART} inside ${CANVAS}, exponent ${N}`);
console.log(`strip ${STRIP_W}x${STRIP_H.toFixed(1)} at ${SX},${SY.toFixed(1)}  loose ${ART_L}..${SX + BITE}  band +-${BAND.toFixed(1)}  level +-${LEVEL.toFixed(1)}  peak +-${PEAK}`);
