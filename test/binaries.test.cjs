'use strict';

/*
 * Finding ffmpeg: the kit's one lookup (shared copy, the app's own, a
 * checkout's vendor/ffmpeg, PATH for the command line only), and the two
 * things Sound looks for itself.
 *
 *   node test/binaries.test.cjs
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const where = require('../src/kit/binaries.cjs');
const binaries = require('../src/binaries.cjs');

const win = process.platform === 'win32';
const EXE = win ? '.exe' : '';

const scratch = () => fs.mkdtempSync(path.join(os.tmpdir(), 'binaries-'));
function put(dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name + EXE);
  fs.writeFileSync(file, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  return file;
}

test('the shared ffmpeg the Tool Belt names wins over every other copy', () => {
  const shared = scratch();
  const root = scratch();
  const saved = process.env.JUST_SHARED_FFMPEG;
  try {
    const mine = put(shared, 'ffmpeg');
    put(path.join(root, 'vendor', 'ffmpeg'), 'ffmpeg');
    process.env.JUST_SHARED_FFMPEG = shared;
    assert.equal(where.binary('ffmpeg', { root }), mine);
    assert.equal(where.binary('ffmpeg', { root, allowPath: true }), mine);
  } finally {
    if (saved === undefined) delete process.env.JUST_SHARED_FFMPEG;
    else process.env.JUST_SHARED_FFMPEG = saved;
    fs.rmSync(shared, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('the command line runs the shared ffmpeg too', () => {
  const shared = scratch();
  const clip = path.join(shared, 'clip.wav');
  try {
    // One second of silence as a WAV, so nothing has to be made with ffmpeg.
    const data = Buffer.alloc(16000);
    const head = Buffer.alloc(44);
    head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8);
    head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
    head.writeUInt32LE(8000, 24); head.writeUInt32LE(16000, 28); head.writeUInt16LE(2, 32);
    head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40);
    fs.writeFileSync(clip, Buffer.concat([head, data]));
    if (!where.find('ffprobe', { root: binaries.ROOT, allowPath: true })) return;
    // Windows runs only a real program, and this run asks the shared ffmpeg to
    // read the clip: there the stand-in is a copy of the real one, under the
    // shared folder's own name, so the path still says which copy ran.
    const real = win ? where.find('ffmpeg', { root: binaries.ROOT, allowPath: true }) : null;
    if (win && !real) return;
    const fake = win ? path.join(shared, 'ffmpeg' + EXE) : put(shared, 'ffmpeg');
    if (win) fs.copyFileSync(real, fake);
    const r = spawnSync(process.execPath, [path.join(binaries.ROOT, 'src', 'cli.cjs'), clip, '--dry-run', '--json'],
      { encoding: 'utf8', env: { ...process.env, JUST_SHARED_FFMPEG: shared } });
    // A script cannot be spawned as a program on Windows, only named.
    const result = r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((l) => l.type === 'result');
    assert.ok(result, r.stdout + r.stderr);
    assert.equal(result.command[0], fake);
  } finally {
    fs.rmSync(shared, { recursive: true, force: true });
  }
});

test('the app never looks on PATH, the command line may', () => {
  const root = scratch();
  const onPath = scratch();
  const saved = process.env.PATH;
  try {
    const there = put(onPath, 'ffmpeg');
    process.env.PATH = [onPath, saved].join(path.delimiter);
    assert.equal(where.find('ffmpeg', { root }), null);
    assert.throws(() => where.binary('ffmpeg', { root, missing: (n) => `no ${n}` }), /^Error: no ffmpeg$/);
    assert.equal(where.binary('ffmpeg', { root, allowPath: true }), there);
  } finally {
    process.env.PATH = saved;
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(onPath, { recursive: true, force: true });
  }
});

test('the room noise model is found in the models folder that ships with the tool', () => {
  assert.equal(binaries.noiseModel(), path.join(binaries.ROOT, 'models', binaries.NOISE_MODEL));
});
