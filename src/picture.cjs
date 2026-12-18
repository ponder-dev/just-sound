'use strict';

/*
 * The small pictures the page shows for a file it was given: one frame of a
 * video, or the loudness of a sound file drawn as bars.
 *
 * Made with the app's own ffmpeg, once per file and kept (a file re-exported
 * over the same name is a different stamp and is made again), so the page can
 * ask as often as it likes. Never run on the page's time: the page shows an
 * icon until the answer arrives, and a file that gives nothing back simply
 * keeps its icon.
 */

const { execFile } = require('node:child_process');

const BARS = 48;
const WIDTH = 208;
const KEEP = 60;
const cache = new Map();

function remember(key, value) {
  cache.set(key, value);
  if (cache.size > KEEP) cache.delete(cache.keys().next().value);
  return value;
}

function run(ffmpeg, args, maxBuffer) {
  return new Promise((resolve) => {
    execFile(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-nostdin', ...args],
      { encoding: 'buffer', maxBuffer, timeout: 30000, windowsHide: true },
      (err, out) => resolve(err ? null : out));
  });
}

/** One frame, as a small JPEG data URL; null when there is none to take. */
async function frame(ffmpeg, file) {
  const tail = ['-frames:v', '1', '-an', '-vf', `scale=${WIDTH}:-2`, '-q:v', '6', '-f', 'mjpeg', 'pipe:1'];
  // A little in, to miss a black first frame; a clip shorter than that gives
  // nothing, and is asked again from the start.
  let out = await run(ffmpeg, ['-ss', '0.5', '-i', file, ...tail], 4 << 20);
  if (!out || !out.length) out = await run(ffmpeg, ['-i', file, ...tail], 4 << 20);
  return out && out.length ? 'data:image/jpeg;base64,' + out.toString('base64') : null;
}

/** BARS loudness peaks, each 0 to 1 (the loudest is 1), from the first ten minutes; null when there is no sound. */
async function peaks(ffmpeg, file) {
  const out = await run(ffmpeg, ['-t', '600', '-i', file, '-vn', '-ac', '1', '-ar', '4000', '-f', 's16le', 'pipe:1'], 8 << 20);
  if (!out || out.length < 2) return null;
  const n = Math.floor(out.length / 2);
  const per = Math.max(1, Math.floor(n / BARS));
  const bars = [];
  let top = 0;
  for (let b = 0; b < BARS; b++) {
    let max = 0;
    const from = b * per;
    const to = b === BARS - 1 ? n : Math.min(n, from + per);
    for (let i = from; i < to; i++) max = Math.max(max, Math.abs(out.readInt16LE(i * 2)));
    bars.push(max);
    top = Math.max(top, max);
  }
  return top ? bars.map((v) => Math.round((v / top) * 100) / 100) : bars;
}

/**
 * { kind: 'frame', src } or { kind: 'peaks', peaks } or null.
 * `stamp` says which version of the file this is (path, size, time).
 */
async function picture(ffmpeg, file, kind, stamp) {
  const key = `${kind}|${stamp}`;
  if (cache.has(key)) return cache.get(key);
  const made = kind === 'frame'
    ? await frame(ffmpeg, file).then((src) => (src ? { kind, src } : null))
    : await peaks(ffmpeg, file).then((p) => (p ? { kind: 'peaks', peaks: p } : null));
  return remember(key, made);
}

module.exports = { picture, peaks, frame, BARS };
