'use strict';

/*
 * Is there mains hum on a recording, and where exactly?
 *
 * Pure: mono samples in, an answer out. The engine decodes the samples.
 *
 * Hum is a set of very steady, very narrow tones at the mains frequency (50 or
 * 60 Hz) and its whole multiples. It is taken for hum only when all of this is
 * true, because a kick or a bass loop makes tones at these frequencies too:
 *
 *   the fundamental stands out in most of the windows of about four seconds
 *   the sound is cut into, AND at least one exact multiple of it stands out
 *   wherever the rest of the sound is quiet enough to show it;
 *   each stands well above the lines right beside it, not only above the
 *   gaps: a sound repeating every beat is a comb of lines a beat rate apart;
 *   the fundamental is there all the time, in every short slice too: a kick
 *   dies away between beats and hum does not. (All the time over most of the
 *   file: an intro without the hum does not hide it.)
 */

const RATE = 4000;          // enough for the eighth harmonic of 60 Hz
const SIZE = 16384;         // about 4 s, so 49 Hz and 50 Hz are told apart
const BASES = [50, 60];
const HARMONICS = 8;
const ALWAYS = 4;           // the fundamental and these first multiples are notched
const STANDS_OUT = 15;      // dB above the surroundings
const AUDIBLE = -70;        // dBFS; quieter than this is left alone
const BESIDE = 13;          // Hz either side of the fundamental looked at for a repeat's lines
const PAIR_BELOW = 32;      // dB under the fundamental a repeat's pair of lines may be
const PAIR_OVER = 15;       // and dB over the gaps it has to be
const ALONE = 7;            // dB the fundamental stands above the strongest thing beside it
const ALONE_MULTIPLE = 6;   // and a multiple, which talking covers more often
const SLICE = RATE / 4;     // a quarter second, for "there all the time"
const STEADY = 0.57;
const BLOCK = 8;            // slices: two seconds
const MOST = 0.6;           // of the file, for the stretch with the tone in it         // the quiet slices against the usual level

// In place, radix 2.
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const step = -2 * Math.PI / len;
    for (let k = 0; k < len / 2; k++) {
      const wr = Math.cos(step * k);
      const wi = Math.sin(step * k);
      for (let i = k; i < n; i += len) {
        const j = i + len / 2;
        const xr = re[j] * wr - im[j] * wi;
        const xi = re[j] * wi + im[j] * wr;
        re[j] = re[i] - xr; im[j] = im[i] - xi;
        re[i] += xr; im[i] += xi;
      }
    }
  }
}

function spectrum(samples, start, length) {
  const re = new Float64Array(SIZE);
  const im = new Float64Array(SIZE);
  let sum = 0;
  let energy = 0;
  for (let i = 0; i < length; i++) {
    const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / length);
    const x = samples[start + i] || 0;
    re[i] = x * w;
    sum += w;
    energy += x * x;
  }
  fft(re, im);
  const power = new Float64Array(SIZE / 2);
  for (let i = 0; i < SIZE / 2; i++) power[i] = re[i] * re[i] + im[i] * im[i];
  return { power, sum, energy: energy / length };
}

const bin = (hz) => Math.round(hz * SIZE / RATE);

// The strongest bin within half a hertz (a little more higher up, where the
// mains drifting counts for more). over: how far it stands above the median of
// the bins from 2.5 to 10 Hz away. alone: how far above the strongest bin from
// 0.75 Hz out to span either side, where a repeating sound's other lines are:
// sixteenths at 180 beats a minute put them 12 Hz apart.
function measureAt(power, hz, span) {
  const reach = 0.5 + 0.05 * hz / 50;
  let peak = bin(hz - reach);
  for (let i = peak; i <= bin(hz + reach); i++) if (power[i] > power[peak]) peak = i;
  const around = [];
  for (let i = bin(hz - 10); i <= bin(hz + 10); i++) {
    if (Math.abs(i * RATE / SIZE - hz) >= 2.5) around.push(power[i]);
  }
  around.sort((a, b) => a - b);
  const floor = around[around.length >> 1] || 1e-20;
  let beside = 0;
  for (let i = Math.max(0, peak - bin(span)); i <= peak + bin(span); i++) {
    if (Math.abs(i - peak) >= bin(0.75) && power[i] > beside) beside = power[i];
  }
  // The same repeat also shows as a pair of lines, one each side at the same
  // distance, even when they are weak: both well above the gaps.
  let pair = 0;
  const near = (i) => Math.max(power[i - 1] || 0, power[i] || 0, power[i + 1] || 0);
  for (let off = bin(1.5); off <= bin(span) && off < peak; off++) pair = Math.max(pair, Math.min(near(peak - off), near(peak + off)));
  const db = (other) => 10 * Math.log10((power[peak] + 1e-20) / (other + 1e-20));
  const paired = db(pair) <= PAIR_BELOW && 10 * Math.log10((pair + 1e-20) / floor) >= PAIR_OVER;
  return { peak, value: power[peak], over: db(floor), alone: db(beside), paired };
}

// Is a tone at this frequency there all the time it is there? Its level in each
// slice, with the quietest tenth compared with the upper quarter. A recording
// may open or close without the hum (an intro, an end card), so the stretch
// judged runs from the first two seconds that hold the tone to the last, and
// has to be most of the file. Digital silence says nothing.
function steady(samples, hz) {
  const levels = [];
  const step = 2 * Math.PI * hz / RATE;
  for (let start = 0; start + SLICE <= samples.length; start += SLICE) {
    let re = 0;
    let im = 0;
    let energy = 0;
    for (let i = 0; i < SLICE; i++) {
      const x = samples[start + i];
      const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / SLICE);
      re += x * w * Math.cos(step * i);
      im += x * w * Math.sin(step * i);
      energy += x * x;
    }
    if (energy / SLICE >= 1e-9) levels.push(Math.hypot(re, im));
  }
  if (!levels.length) return false;
  const least = STEADY * quantile(levels, 0.75);
  const block = Math.min(BLOCK, levels.length);
  let first = -1;
  let end = 0;
  for (let i = 0; i + block <= levels.length; i++) {
    if (quantile(levels.slice(i, i + block), 0.25) < least) continue;
    if (first < 0) first = i;
    end = i + block;
  }
  if (first < 0 || end - first < MOST * levels.length) return false;
  return quantile(levels.slice(first, end), 0.1) >= least;
}

// Where a peak really is, between bins.
function refine(power, i) {
  const [a, b, c] = [power[i - 1], power[i], power[i + 1]].map((p) => Math.log(p + 1e-20));
  const d = a - 2 * b + c;
  const shift = d < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / d)) : 0;
  return (i + shift) * RATE / SIZE;
}

const quantile = (list, q) => [...list].sort((a, b) => a - b)[Math.floor(q * (list.length - 1))];
const round = (x) => Math.round(x * 100) / 100;

/**
 * @param samples  mono samples from -1 to 1 at RATE
 * @returns { found: 50 | 60 | null, score, notches: { 50: [hz...], 60: [hz...] } }
 *          notches are what to take out for each mains frequency, at the
 *          frequency measured, so a person who names one gets it exactly.
 */
function detectHum(samples) {
  const nothing = { found: null, score: 0, notches: { 50: nominal(50), 60: nominal(60) } };
  // Under two seconds a steady tone cannot be told from any other.
  if (!samples || samples.length < 2 * RATE) return { ...nothing, tooShort: true };
  const length = Math.min(SIZE, samples.length);
  const average = new Float64Array(SIZE / 2);
  const windows = [];
  for (let start = 0; start + length <= samples.length; start += SIZE / 2) {
    const s = spectrum(samples, start, length);
    if (s.energy < 1e-9) continue;     // digital silence says nothing
    windows.push(s);
    for (let i = 0; i < average.length; i++) average[i] += s.power[i];
  }
  if (!windows.length) return nothing;
  // One window cannot show that a tone stays, so it has to stand out further.
  const need = STANDS_OUT + (windows.length < 2 ? 5 : 0);

  const out = { found: null, score: 0, notches: {} };
  for (const base of BASES) {
    const tones = [];
    for (let k = 1; k <= HARMONICS; k++) {
      const overs = [];
      const alones = [];
      const levels = [];
      let paired = 0;
      for (const w of windows) {
        const m = measureAt(w.power, base * k, k === 1 ? BESIDE : 5);
        overs.push(m.over);
        alones.push(m.alone);
        if (m.paired) paired++;
        levels.push(20 * Math.log10(2 * Math.sqrt(m.value) / w.sum + 1e-12));
      }
      // The fundamental stands out in at least six windows of ten. A multiple
      // sits where voices and music are, so it needs only the quieter windows,
      // a quarter of them or more: under loud talking it is covered in the rest.
      const q = k === 1 ? 0.4 : 0.75;
      const over = quantile(overs, q);
      const strong = over >= need && quantile(alones, q) >= (k === 1 ? ALONE : ALONE_MULTIPLE)
        && quantile(levels, 0.5) >= AUDIBLE;
      tones.push({ k, over, strong, comb: paired > windows.length / 2 });
      if (process.env.HUMDBG && k === 1) console.error(base, 'paired', paired, 'of', windows.length);
    }

    let weight = 0;
    let sum = 0;
    for (const t of tones) {
      if (!t.strong) continue;
      const hz = refine(average, measureAt(average, base * t.k, 5).peak);
      sum += hz / t.k * t.over;
      weight += t.over;
    }
    const f0 = weight ? Math.max(base - 0.5, Math.min(base + 0.5, sum / weight)) : base;
    out.notches[base] = tones.filter((t) => t.k <= ALWAYS || t.strong).map((t) => round(f0 * t.k));
    const [first, ...rest] = tones;
    const present = first.strong && !first.comb && rest.some((t) => t.k <= 5 && t.strong) && steady(samples, f0);
    if (present && weight > out.score) { out.score = weight; out.found = base; }
  }
  return out;
}

function nominal(base) {
  return Array.from({ length: ALWAYS }, (_, i) => base * (i + 1));
}

module.exports = { detectHum, RATE };
