// Generates build/icon.svg.
//
// The subject is a studio monitor seen face on: a slate cabinet, one large
// silver driver with a warm dust cap at its centre, and a small silver tweeter
// above it. Four fat shapes, which is the whole budget.
//
// Why a monitor and not something cleverer. Just Sound repairs the audio in a
// video, and the house rule is an object with weight rather than a pictogram,
// so the usual audio glyphs are all out: a play triangle is a player, a cone
// with arcs beside it is a volume control, a waveform is a meter. A speaker
// cabinet is a thing you could pick up, it is unmistakably about sound, and
// none of it belongs to anybody else.
//
// It also has to survive sitting next to Just Cut in a Finder list, because
// that is the icon it will most often be beside. The clapperboard is a wide
// dark slab with a pale diagonal bar hinged above it. This is an upright dark
// slab with a big pale circle in it. Round-in-a-square against bar-over-slab
// is a silhouette difference that still holds at 16 pixels, where color and
// detail have both gone.
//
// Everything is a named parameter for the same reason as the rest of the
// family: changing the house gradient, or the cabinet's proportions, or how
// much of the tile the object takes, is an edit to a number rather than
// surgery on a path string.
//
//   node scripts/make-icon.mjs && env -u ELECTRON_RUN_AS_NODE electron scripts/icons.cjs && ./scripts/make-icns.sh

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const CANVAS = 1024;
const ART = 824;
const N = 5;

/*
 * The house gradient, shared with the PonderDev mark and with every other tool
 * icon. It is the one thing that makes a row of these read as a set rather
 * than as four apps that happen to be purple, so it is copied character for
 * character from the tool sheet and is not to be nudged. Its light comes from
 * the top left, and every other gradient below agrees with that.
 */
const GRADIENT = { from: '#6d8bff', to: '#8a5cf6' };

/*
 * How much of the tile the cabinet takes, measured on its tallest dimension.
 *
 * This is the number the family is most sensitive to and the easiest to get
 * wrong. Just JPEG's card spans about 60 percent of the tile, Just Fits' press
 * about 68, Just Cut's board about 63, and Just Cut only got there by being
 * pulled back from 71, where it ran so close to the corners that there was no
 * blue left between the object and the edge and the silhouette lost its
 * outline at 16 pixels. The margin is not empty space, it is the outline.
 *
 * 0.663 puts this near the top of the band, which the upright shape can afford
 * because it is narrow: the corners of the tile, where the room actually runs
 * out, are nowhere near it. It is also the height the drivers need. Anything
 * shorter and there is no room for two circles with a pixel of slate between
 * them at 16.
 */
const SPAN = 0.663;

/*
 * Width over height. Upright is the whole point of the silhouette, because the
 * icon this one will sit beside in a Finder list is Just Cut's wide dark slab,
 * and a square box would read as the same object at a glance. 0.733 is close
 * to a real nearfield monitor and leaves the cabinet just over six pixels wide
 * at 16, which is enough to hold a four pixel driver with baffle either side.
 */
const ASPECT = 0.733;

const CAB_H = ART * SPAN;
const CAB_W = CAB_H * ASPECT;

const cabinet = {
  x: (CANVAS - CAB_W) / 2,
  y: (CANVAS - CAB_H) / 2,
  w: CAB_W,
  h: CAB_H,

  /*
   * A cabinet has an edge, not a soft corner. 44 is enough to stop the corners
   * looking cut while leaving the shape square enough to tell apart from the
   * tile it sits on, which is itself a rounded square.
   */
  r: 44,

  /*
   * The lit top edge: #ffffff at the 18 percent the sheet asks for, fading to
   * nothing over about a seventh of the cabinet's height. The 18 is the value
   * the sheet asks for and is not to be raised; the distance it falls over is
   * the free part, and a tenth was too short a run to read as light at all.
   * Faded rather than a
   * flat band, because a hard bottom line is a thing light does not have, and a
   * band reads as a paler lid bolted on. The 18 stays at the lip, which is
   * where the eye actually reads the edge.
   */
  lit: { depth: 0.14, color: '#ffffff', opacity: 0.18 },
};

/*
 * The drivers, as fractions of the cabinet's width so they stay in proportion
 * if the cabinet is ever resized.
 *
 * These four numbers, with the cabinet's height, are set by one piece of
 * arithmetic rather than by eye. At 16 pixels the cabinet is 8.5 pixels tall,
 * and that is the entire budget for gap, tweeter, gap, woofer, gap. Nothing
 * separates from its neighbour on a gap under a whole pixel, so the three gaps
 * need about 3 pixels between them and the two drivers get the remaining 5.5.
 * That lands at a 4 pixel woofer and a 1.5 pixel tweeter with a pixel of slate
 * showing between them.
 *
 * The first pass had a fatter woofer and tweeter with 0.4 of a pixel between
 * them. At 1024 it looked better balanced and at 16 the two circles fused into
 * one pale column, which is Just Cut's four-stripes lesson repeated: detail
 * that only works at 1024 is detail that is lying to you.
 *
 * The tweeter is the one shape here that could have been dropped. It is kept
 * because two circles of different sizes is what makes the object a speaker
 * rather than a box with a dial on it, and 1.5 pixels of near white on slate
 * is fatter than the bottom row on Just Cut's board, which survives.
 *
 * The dust cap is the family's warm accent and the only place the eye is asked
 * to land. It is the one thing still saying something when everything else has
 * gone grey, which is why it is not smaller than this: at 16 pixels it is
 * about a pixel and a half of yellow and that is the whole of the color left.
 *
 * It is also not larger than this, and 0.36 is the second value it has had.
 * The first pass used 0.46 against a near white cone, and rendered at 1024 the
 * result was a fried egg: a big white disc with a big yellow yolk dead centre.
 * A real driver is mostly cone with a small cap on it, so the fix was to make
 * the cap the minority of the circle and take the cone down off white. Both
 * halves of that were needed. Either one alone still read as breakfast.
 */
const WOOFER = 0.64;
const TWEETER = 0.24;
const CAP = 0.36;

/*
 * The surround: the dark rim a driver is held in.
 *
 * Drawn as a stroke on the cone rather than as a fifth shape, because it is
 * part of the same circle and because the shape budget is three or four fat
 * things. It is what actually turns a pale disc into a dish, and at 16 pixels
 * it does a second job: it puts a dark line between the cone and the slate, so
 * the driver keeps an edge instead of bleeding into the cabinet.
 */
const SURROUND = { color: '#2a2b36', width: 0.055 };

const wooferD = CAB_W * WOOFER;
const tweeterD = CAB_W * TWEETER;
const capD = wooferD * CAP;

/*
 * Three equal gaps: above the tweeter, between the two drivers, below the
 * woofer. That is how a real monitor is laid out and it is also the only
 * spacing that does not need judging by eye, so it cannot drift when a size
 * above is changed.
 */
const gap = (CAB_H - tweeterD - wooferD) / 3;

const tweeter = {
  cx: CANVAS / 2,
  cy: cabinet.y + gap + tweeterD / 2,
  r: tweeterD / 2,
};

const woofer = {
  cx: CANVAS / 2,
  cy: cabinet.y + gap * 2 + tweeterD + wooferD / 2,
  r: wooferD / 2,
};

const cap = { cx: woofer.cx, cy: woofer.cy, r: capD / 2 };

// The surround, in real units, from the fraction above. Both drivers get one
// so they read as the same kind of object.
const wooferStroke = wooferD * SURROUND.width;
const tweeterStroke = tweeterD * SURROUND.width;

/*
 * No drop shadow, deliberately. Just Cut carries one and is the only icon in
 * the family that does, and it earns it because part of the board is hinged up
 * off the tile. This object sits flat, so a shadow would be decoration, and
 * Just Cut's own lesson is that a shadow wider than the blue margin fills in
 * the gap at 16 pixels and costs exactly the definition the margin was bought
 * to give. The lit top edge is what stops the cabinet reading as a sticker.
 */

/** Superellipse |x/a|^n + |y/b|^n = 1, sampled densely enough to look smooth. */
function squirclePath(cx, cy, radius, exponent, steps = 720) {
  const points = [];
  for (let i = 0; i < steps; i++) {
    const t = (i / steps) * 2 * Math.PI;
    const cos = Math.cos(t);
    const sin = Math.sin(t);
    const x = cx + radius * Math.sign(cos) * Math.abs(cos) ** (2 / exponent);
    const y = cy + radius * Math.sign(sin) * Math.abs(sin) ** (2 / exponent);
    points.push(`${x.toFixed(2)},${y.toFixed(2)}`);
  }
  return `M${points.join('L')}Z`;
}

const n = (v) => Number(v.toFixed(2));

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS}" height="${CANVAS}" viewBox="0 0 ${CANVAS} ${CANVAS}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.35" y2="1">
      <stop offset="0" stop-color="${GRADIENT.from}"/>
      <stop offset="1" stop-color="${GRADIENT.to}"/>
    </linearGradient>
    <!-- The cabinet is the only genuinely dark object here, which is the one
         case the sheet allows slate over silver. It gets a gradient of its own
         so it has a direction of light rather than being a hole cut in the
         tile. -->
    <linearGradient id="slate" x1="0" y1="0" x2="0.3" y2="1">
      <stop offset="0" stop-color="#3d3d4b"/>
      <stop offset="1" stop-color="#1c1c26"/>
    </linearGradient>
    <linearGradient id="lit" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${cabinet.lit.color}" stop-opacity="${cabinet.lit.opacity}"/>
      <stop offset="1" stop-color="${cabinet.lit.color}" stop-opacity="0"/>
    </linearGradient>
    <!-- One radial in object bounding box units, used by both drivers, so the
         tweeter is lit from the same side as the woofer without a second
         definition to keep in step. Off centre to the top left because that is
         where the house gradient's light comes from, and dished rather than
         flat because a driver is a cone.
         It is a mid silver, not a near white, and it goes properly dark at the
         rim rather than fading gently. A pale flat disc with a yellow middle
         is a fried egg, which is what the first pass rendered as at 1024. A
         cone is a dish, so the ramp has to fall off hard enough to be read as
         a shaded edge and not as a highlight that ran out. -->
    <radialGradient id="cone" cx="0.5" cy="0.5" r="0.68" fx="0.33" fy="0.26">
      <stop offset="0" stop-color="#e4e8f2"/>
      <stop offset="0.45" stop-color="#bcc2d2"/>
      <stop offset="0.8" stop-color="#808799"/>
      <stop offset="1" stop-color="#5a6076"/>
    </radialGradient>
    <!-- The accent, shaded the same way. #ffd93d is the family yellow and it
         sits at the lit end so the exact house value is the one on show. -->
    <radialGradient id="cap" cx="0.5" cy="0.5" r="0.68" fx="0.33" fy="0.27">
      <stop offset="0" stop-color="#ffd93d"/>
      <stop offset="1" stop-color="#eeb21e"/>
    </radialGradient>
    <!-- Keeps the lit edge inside the cabinet's rounded corners. -->
    <clipPath id="cabClip">
      <rect x="${n(cabinet.x)}" y="${n(cabinet.y)}" width="${n(cabinet.w)}" height="${n(cabinet.h)}" rx="${cabinet.r}"/>
    </clipPath>
  </defs>

  <path d="${squirclePath(CANVAS / 2, CANVAS / 2, ART / 2, N)}" fill="url(#bg)"/>

  <rect x="${n(cabinet.x)}" y="${n(cabinet.y)}" width="${n(cabinet.w)}" height="${n(cabinet.h)}" rx="${cabinet.r}" fill="url(#slate)"/>

  <!-- The lit edge belongs to the cabinet rather than sitting on it, so it is
       drawn before the drivers and clipped to the same corners. -->
  <g clip-path="url(#cabClip)">
    <rect x="${n(cabinet.x)}" y="${n(cabinet.y)}" width="${n(cabinet.w)}" height="${n(cabinet.h * cabinet.lit.depth)}" fill="url(#lit)"/>
  </g>

  <!-- The stroke is drawn inside the radius rather than straddling it, by
       pulling the radius in by half the stroke width, so the driver still
       measures the diameter the arithmetic above says it does. -->
  <circle cx="${n(tweeter.cx)}" cy="${n(tweeter.cy)}" r="${n(tweeter.r - tweeterStroke / 2)}" fill="url(#cone)" stroke="${SURROUND.color}" stroke-width="${n(tweeterStroke)}"/>
  <circle cx="${n(woofer.cx)}" cy="${n(woofer.cy)}" r="${n(woofer.r - wooferStroke / 2)}" fill="url(#cone)" stroke="${SURROUND.color}" stroke-width="${n(wooferStroke)}"/>
  <circle cx="${n(cap.cx)}" cy="${n(cap.cy)}" r="${n(cap.r)}" fill="url(#cap)"/>
</svg>
`;

await fs.mkdir(path.join(root, 'build'), { recursive: true });
await fs.writeFile(path.join(root, 'build/icon.svg'), svg);

/*
 * Printed rather than assumed. The tile has to span exactly 824 centred on
 * 512, and the object's tallest dimension has to land between 60 and 68
 * percent of the tile. Both are easy to break with a one character edit above
 * and neither is visible in the SVG, so the script says them out loud.
 */
const pct = (v) => `${((v / ART) * 100).toFixed(1)}%`;
console.log('build/icon.svg written');
console.log(
  `tile ${ART} centred on ${CANVAS / 2}  cabinet ${pct(CAB_W)} x ${pct(CAB_H)}  ` +
    `woofer ${pct(wooferD)}  tweeter ${pct(tweeterD)}  cap ${pct(capD)}`,
);
