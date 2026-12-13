'use strict';

/*
 * The promise: your video and your music are only ever read.
 *
 *   node test/safety.test.cjs
 *
 * Just Sound writes in one place, the path outputPath returns. So the promise
 * reduces to a single claim: that path can never be a file the job reads from,
 * and never a file that already exists. This tries hard to make it be.
 *
 * The engine enforces the same rule again on its own side, and it does it by
 * calling isSafeOutput, so this file is testing the thing they both rely on
 * rather than a description of it.
 *
 * The last few tests read src/plan.js and src/engine.cjs back as text. plan.js
 * is meant to have no way of reaching a disk at all, and neither file is meant
 * to have any way of reaching a network. Asserting that against the shipped
 * source is what stops it quietly ceasing to be true as they grow.
 */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');

const plan = require('../src/plan.js');

// plan.js joins paths itself, keeping the folder's own separator, so tests on
// a POSIX-style folder compare with POSIX joins on every platform.
const posix = path.posix;
const DIR = '/tmp/some folder';

// Names chosen to collide if the naming rule were sloppy: ones that already
// look like our output, ones differing only by case, ones already carrying the
// numbered suffix the collision handler adds, and ones with barely any name at
// all to build from.
const NASTY = [
  'clip.mp4', 'clip-sound.mp4', 'clip-sound 2.mp4', 'clip-sound 999.mp4', 'clip-sound (2).mp4',
  'clip-sound-sound.mp4', 'CLIP.MP4', 'Clip-Sound.mp4', 'clip.MP4', 'CLIP-SOUND 2.MP4',
  'a.mp4', '-sound.mp4', 'sound.mp4', '.mp4', 'no-extension', '',
  'two.dots.mp4', 'spaces everywhere.mp4', 'ünïcodé.mp4', "quote'name.mp4",
  'clip.mov', 'clip.MOV', 'clip.mkv', 'bed.mp3', 'bed.MP3', 'clip-sound.mp3',
];

test('the output is never the video, whatever it is called', () => {
  for (const name of NASTY) {
    for (const ext of ['.mp4', '.mov', '.mkv']) {
      const source = posix.join(DIR, name);
      const out = plan.outputPath(source, DIR, ext);
      assert.notEqual(out, source, `${name} -> ${out}`);
      assert.notEqual(out.toLowerCase(), source.toLowerCase(),
        `${name} -> ${out} differs only by case, which is the same file on a mac`);
      assert.equal(plan.isSafeOutput(out, [source]), true, `${name} -> ${out}`);
    }
  }
});

test('the output is never the music file either, not just the video', () => {
  // A job reads two files, and the one the output is named after is only the
  // first of them. Somebody's music library is exactly as irreplaceable as
  // their footage, and it is the one people forget.
  const inputs = NASTY.map((n) => posix.join(DIR, n)).filter((p) => p !== DIR);
  for (const name of NASTY) {
    const out = plan.outputPath(posix.join(DIR, name), DIR, '.mp4', () => false, inputs);
    assert.equal(plan.isSafeOutput(out, inputs), true, `${name} -> ${out}`);
  }
});

test('the whole job route lands somewhere safe as well', () => {
  // outputFor is what an app would actually call, so the guarantee has to hold
  // through it and not only through the function underneath it.
  for (const name of NASTY) {
    for (const format of Object.keys(plan.OUTPUT_FORMATS)) {
      const job = {
        video: posix.join(DIR, name),
        music: { path: posix.join(DIR, 'bed.mp3') },
        output: { dir: DIR, format },
      };
      const out = plan.outputFor(job);
      assert.equal(plan.isSafeOutput(out, plan.inputPaths(job)), true, `${name} ${format} -> ${out}`);
      assert.equal(path.extname(out), plan.OUTPUT_FORMATS[format].ext, `${name} ${format}`);
    }
  }
});

test('it stays away even when every name it tries is taken', () => {
  for (const name of NASTY) {
    const source = posix.join(DIR, name);
    // Claim every path in the world exists, so the collision loop runs out.
    const out = plan.outputPath(source, DIR, '.mp4', () => true);
    assert.notEqual(out, source);
    assert.notEqual(out.toLowerCase(), source.toLowerCase());
    assert.equal(posix.dirname(out), DIR, 'and it still lands where it was asked to');
  }
});

test('a taken name is numbered up until one is free', () => {
  const taken = new Set([
    posix.join(DIR, 'clip-sound.mp4'),
    posix.join(DIR, 'clip-sound 2.mp4'),
    posix.join(DIR, 'clip-sound 3.mp4'),
  ]);
  const out = plan.outputPath(posix.join(DIR, 'clip.mp4'), DIR, '.mp4', (p) => taken.has(p));
  assert.equal(out, posix.join(DIR, 'clip-sound 4.mp4'));
});

test('a video that already looks like an output gets its own name, not the same one', () => {
  const source = posix.join(DIR, 'clip-sound.mp4');
  const out = plan.outputPath(source, DIR, '.mp4');
  assert.equal(out, posix.join(DIR, 'clip-sound-sound.mp4'));
  assert.notEqual(out, source);
});

test('a name that differs only by case is treated as the same file', () => {
  // macOS and Windows are both case insensitive by default, so returning
  // clip-sound.mp4 while CLIP-SOUND.MP4 sits in the folder is an overwrite.
  const inputs = [posix.join(DIR, 'CLIP-SOUND.MP4')];
  const out = plan.outputPath(posix.join(DIR, 'clip.mp4'), DIR, '.mp4', () => false, inputs);
  assert.equal(out, posix.join(DIR, 'clip-sound 2.mp4'));
  assert.notEqual(out.toLowerCase(), inputs[0].toLowerCase());
});

test('it lands where it was told to, not beside the video', () => {
  const out = plan.outputPath('/tmp/somewhere else/clip.mp4', DIR, '.mp4');
  assert.equal(posix.dirname(out), DIR);
});

test('with no folder given it lands beside the video', () => {
  for (const dir of ['', null, undefined]) {
    const out = plan.outputPath('/tmp/a folder/clip.mp4', dir, '.mp4');
    assert.equal(out, '/tmp/a folder/clip-sound.mp4');
  }
});

test('a video with no name at all still gets somewhere safe to go', () => {
  for (const src of ['', undefined, null, '/', '   ']) {
    const out = plan.outputPath(src, DIR, '.mp4');
    assert.ok(out.length > DIR.length, `${JSON.stringify(src)} -> ${out}`);
    assert.equal(plan.isSafeOutput(out, [src]), true);
    assert.match(out, /\.mp4$/);
  }
});

test('a missing extension becomes one rather than a file with no suffix', () => {
  assert.match(plan.outputPath('/tmp/clip.mov', DIR, ''), /\.mp4$/);
  assert.match(plan.outputPath('/tmp/clip.mov', DIR, undefined), /\.mp4$/);
  assert.equal(plan.outputPath('/tmp/clip.mov', DIR, 'mov'), posix.join(DIR, 'clip-sound.mov'),
    'and an extension given without its dot still gets one');
});

test('windows paths keep their separator', () => {
  const out = plan.outputPath('C:\\Users\\me\\clip.mp4', 'C:\\Users\\me', '.mp4');
  assert.equal(out, 'C:\\Users\\me\\clip-sound.mp4');
  assert.equal(plan.isSafeOutput(out, ['C:\\Users\\me\\clip.mp4']), true);
});

test('isSafeOutput says no to the file it was given', () => {
  assert.equal(plan.isSafeOutput('/tmp/a.mp4', ['/tmp/a.mp4']), false);
  assert.equal(plan.isSafeOutput('/tmp/a-sound.mp4', ['/tmp/a.mp4']), true);
  assert.equal(plan.isSafeOutput('/tmp/c.mp4', ['/tmp/a.mp4', '/tmp/b.mp3', '/tmp/c.mp4']), false);
});

test('isSafeOutput is not fooled by how a path is written', () => {
  const input = '/tmp/folder/a.mp4';
  for (const same of [
    '/tmp/folder/a.mp4', '/tmp//folder/a.mp4', '/tmp/./folder/a.mp4',
    '/tmp/folder/A.MP4', '/TMP/FOLDER/a.mp4', '\\tmp\\folder\\a.mp4',
  ]) {
    assert.equal(plan.isSafeOutput(same, [input]), false, `${same} is the same file as ${input}`);
  }
  assert.equal(plan.isSafeOutput('/tmp/folder/a.mp4', ['/tmp/folder/a.mp4/']), false,
    'a trailing slash does not make it a different file');
});

test('isSafeOutput refuses to call nothing a safe path', () => {
  for (const nothing of ['', undefined, null, '/', 0, false]) {
    assert.equal(plan.isSafeOutput(nothing, ['/tmp/a.mp4']), false, `${JSON.stringify(nothing)}`);
  }
});

test('isSafeOutput copes with a list that is not a list', () => {
  assert.equal(plan.isSafeOutput('/tmp/out.mp4', undefined), true);
  assert.equal(plan.isSafeOutput('/tmp/out.mp4', []), true);
  assert.equal(plan.isSafeOutput('/tmp/out.mp4', '/tmp/out.mp4'), false, 'one path, not wrapped');
  assert.equal(plan.isSafeOutput('/tmp/out.mp4', [null, undefined, '', '/tmp/in.mp4']), true,
    'gaps in the list are gaps, not matches');
});

test('outputPath and isSafeOutput agree with each other, always', () => {
  // The two enforcement points have to be the same rule, or one of them is a
  // decoration. Anything outputPath hands back must pass the cheap check.
  const inputs = NASTY.map((n) => posix.join(DIR, n));
  for (const name of NASTY) {
    for (const exists of [() => false, () => true, (p) => p.includes(' 2.')]) {
      const out = plan.outputPath(posix.join(DIR, name), DIR, '.mp4', exists, inputs);
      assert.equal(plan.isSafeOutput(out, inputs), true, `${name} -> ${out}`);
    }
  }
});

// ---------- asserted against the shipped source ----------

const read = (file) => fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');

test('the decision layer cannot touch a file even if it wanted to', () => {
  // Reading the source is the point: this asserts on the code that ships
  // rather than on a promise about it. A module with no way to reach the disk
  // cannot break the rule by accident later.
  const source = read('plan.js');
  assert.doesNotMatch(source, /\brequire\s*\(/, 'no requires, so nothing can be pulled in');
  assert.doesNotMatch(source, /(^|\n)\s*import[\s{]/, 'and no imports either');
  assert.doesNotMatch(source, /\bfs\./, 'no filesystem');
  assert.doesNotMatch(source, /\bchild_process\b/, 'and nothing that could spawn one');
});

test('neither file can reach a network, which is the whole point of the app', () => {
  // No calls of any kind, no telemetry, no updater. It is a claim on the box,
  // so it is a claim worth asserting against the source rather than trusting.
  for (const name of ['plan.js', 'engine.cjs']) {
    const text = read(name);
    assert.doesNotMatch(text,
      /\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\b/, name);
    assert.doesNotMatch(text, /node:(https?|net|dgram|tls|dns)\b/, name);
    assert.doesNotMatch(text, /https?:\/\//, `${name}: not even a URL in a comment`);
  }
});

test('plan.js loads in a browser without claiming a name somebody else wants', () => {
  /*
   * Two sibling apps hit this for real. Two files were pulled into one page
   * with script tags, both declared a top level `const api`, and the second
   * declaration threw a SyntaxError that killed the page with no clue as to
   * why. Script tags share one global lexical scope, so every top level name
   * in this file is effectively a public name.
   */
  const context = vm.createContext({ window: {} });
  vm.runInContext(read('plan.js'), context);

  assert.equal(typeof context.window.JustSoundPlan, 'object');
  assert.equal(typeof context.window.JustSoundPlan.voiceChain, 'function');

  // The obvious names a second file would reach for are all still free.
  assert.doesNotThrow(() => vm.runInContext(
    'const api = 1; const plan = 1; const engine = 1; const job = 1; const music = 1;',
    context));
});
