'use strict';

/*
 * Is there mains hum on a recording, and where exactly?
 *
 * Pure: mono samples in, an answer out. The engine decodes the samples.
 *
 * Hum is a set of very steady, very narrow tones at the mains frequency (50 or
 * 60 Hz) and its whole multiples. So the sound is cut into windows of about
 * four seconds, and in each one the strongest point at every multiple is
 * compared with what surrounds it. A tone counts only when it stands well clear
 * in most of the windows: speech moves in pitch, a bass note stops, hum does
 * neither.
 */

const RATE = 4000;          // enough for the eighth harmonic of 60 Hz
const SIZE = 16384;         // about 4 s, so 49 Hz and 50 Hz are told apart
const BASES = [50, 60];
const HARMONICS = 8;
const ALWAYS = 4;           // the fundamental and these first multiples are notched
const STANDS_OUT = 15;      // dB above the surroundings
const AUDIBLE = -70;        // dBFS; quieter than this is left alone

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
// mains drifting counts for more), and how far it stands above the median of
// the bins from 2.5 to 10 Hz away.
function measureAt(power, hz) {
  const reach = 0.5 + 0.05 * hz / 50;
  let peak = bin(hz - reach);
  for (let i = peak; i <= bin(hz + reach); i++) if (power[i] > power[peak]) peak = i;
  const around = [];
  for (let i = bin(hz - 10); i <= bin(hz + 10); i++) {
    if (Math.abs(i * RATE / SIZE - hz) >= 2.5) around.push(power[i]);
  }
  around.sort((a, b) => a - b);
  const floor = around[around.length >> 1] || 1e-20;
  // Something stronger just outside the reach (a bass note a hertz away) means
  // this is its skirt, not a tone of its own.
  let beside = false;
  for (let i = bin(hz - 1.5); i <= bin(hz + 1.5); i++) if (power[i] > power[peak]) beside = true;
  return { peak, value: power[peak], over: beside ? 0 : 10 * Math.log10((power[peak] + 1e-20) / floor) };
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
 * @returns { found: 50 | 60 | null, notches: { 50: [hz...], 60: [hz...] } }
 *          notches are what to take out for each mains frequency, at the
 *          frequency measured, so a person who names one gets it exactly.
 */
function detectHum(samples) {
  const nothing = { found: null, notches: { 50: nominal(50), 60: nominal(60) } };
  // Under two seconds a steady tone cannot be told from any other.
  if (!samples || samples.length < 2 * RATE) return nothing;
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

  const out = { found: null, notches: {} };
  let best = 0;
  for (const base of BASES) {
    const tones = [];
    for (let k = 1; k <= HARMONICS; k++) {
      const overs = [];
      const levels = [];
      for (const w of windows) {
        const m = measureAt(w.power, base * k);
        overs.push(m.over);
        levels.push(20 * Math.log10(2 * Math.sqrt(m.value) / w.sum + 1e-12));
      }
      // Standing out in at least six windows of ten: under loud talking or music
      // a quiet hum is covered in some of them.
      const over = quantile(overs, 0.4);
      const level = quantile(levels, 0.5);
      tones.push({ k, over, strong: over >= need && level >= AUDIBLE });
    }
    const [first, ...rest] = tones;
    const near = rest.filter((t) => t.k <= 5);
    const present = (first.strong && (first.over >= need + 5 || near.some((t) => t.over >= need - 3)))
      || near.filter((t) => t.strong && t.over >= need + 3).length >= 2;

    let weight = 0;
    let sum = 0;
    for (const t of tones) {
      if (!t.strong) continue;
      const hz = refine(average, measureAt(average, base * t.k).peak);
      sum += hz / t.k * t.over;
      weight += t.over;
    }
    const f0 = weight ? Math.max(base - 0.5, Math.min(base + 0.5, sum / weight)) : base;
    out.notches[base] = tones.filter((t) => t.k <= ALWAYS || t.strong).map((t) => round(f0 * t.k));
    if (present && weight > best) { best = weight; out.found = base; }
  }
  return out;
}

function nominal(base) {
  return Array.from({ length: ALWAYS }, (_, i) => base * (i + 1));
}

module.exports = { detectHum, RATE };
