'use strict';

/*
 * The small pictures for a chosen file: a frame of a video, the bars of a sound.
 *
 *   node test/picture.test.cjs
 */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const binaries = require('../src/binaries.cjs');
const pictures = require('../src/picture.cjs');

let FFMPEG = null;
try { FFMPEG = binaries.resolve('ffmpeg', [path.join(__dirname, '..', 'vendor', 'ffmpeg')]); } catch (e) { FFMPEG = null; }
const NO_FFMPEG = !FFMPEG && 'no ffmpeg';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'justsound-picture-'));
process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* temp */ } });
const make = (args, file) => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args, file]);

test('a video gives one small frame as a JPEG data URL, and a very short one still does', { skip: NO_FFMPEG }, async () => {
  const long = path.join(dir, 'long.mp4');
  const short = path.join(dir, 'short.mp4');
  make(['-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=25:duration=2', '-pix_fmt', 'yuv420p'], long);
  make(['-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=25:duration=0.2', '-pix_fmt', 'yuv420p'], short);
  for (const f of [long, short]) {
    const got = await pictures.picture(FFMPEG, f, 'frame', f + '|1');
    assert.equal(got.kind, 'frame');
    assert.match(got.src, /^data:image\/jpeg;base64,/);
    assert.ok(got.src.length > 200, 'an empty picture');
  }
});

test('a sound gives 48 bars from 0 to 1, with the loudest at 1, and quiet ends are low', { skip: NO_FFMPEG }, async () => {
  const f = path.join(dir, 'swell.wav');
  make(['-f', 'lavfi', '-i', 'sine=frequency=220:duration=4', '-af', 'volume=\'min(t,2)/2\':eval=frame'], f);
  const got = await pictures.picture(FFMPEG, f, 'peaks', f + '|1');
  assert.equal(got.kind, 'peaks');
  assert.equal(got.peaks.length, pictures.BARS);
  assert.equal(Math.max(...got.peaks), 1);
  assert.ok(got.peaks.every((p) => p >= 0 && p <= 1));
  assert.ok(got.peaks[1] < 0.2 && got.peaks[40] > 0.8, 'the swell did not show: ' + got.peaks.join(' '));
});

test('a file with nothing to draw gives null, and the answer is kept per stamp', { skip: NO_FFMPEG }, async () => {
  const bad = path.join(dir, 'notmedia.wav');
  fs.writeFileSync(bad, 'not sound');
  assert.equal(await pictures.picture(FFMPEG, bad, 'peaks', bad + '|1'), null);
  assert.equal(await pictures.picture(FFMPEG, bad, 'frame', bad + '|1'), null);
  const f = path.join(dir, 'tone.wav');
  make(['-f', 'lavfi', '-i', 'sine=frequency=330:duration=1'], f);
  const a = await pictures.picture(FFMPEG, f, 'peaks', f + '|1');
  assert.equal(await pictures.picture(FFMPEG, f, 'peaks', f + '|1'), a, 'asked twice, made twice');
});
