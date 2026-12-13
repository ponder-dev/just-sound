'use strict';

/*
 * The command-line contract:
 * what every Just tool promises so a script, an assistant or the tool belt can
 * drive it without guessing.
 *
 *   node test/contract.test.cjs
 *
 * The parts that need footage make a few seconds of it with ffmpeg and skip
 * themselves when there is none, bundled or on PATH.
 */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CLI = path.join(__dirname, '..', 'src', 'cli.cjs');
const binaries = require('../src/binaries.cjs');
const VENDOR = [path.join(__dirname, '..', 'vendor', 'ffmpeg')];
let FFMPEG;
let FFPROBE;
try { FFMPEG = binaries.resolve('ffmpeg', VENDOR); } catch (e) { FFMPEG = null; }
try { FFPROBE = binaries.resolve('ffprobe', VENDOR); } catch (e) { FFPROBE = null; }
const NO_FFMPEG = !(FFMPEG && FFPROBE) && 'no ffmpeg';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'justsound-contract-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

function parseLines(text) {
  return (text || '').split('\n').flatMap((l) => {
    try { const o = JSON.parse(l); return o && o.type ? [o] : []; } catch (e) { return []; }
  });
}

function run(args, opts = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: dir, timeout: 120000, ...opts });
  return { ...r, lines: parseLines(r.stdout) };
}

function ff(args) {
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
}

function makeClip(name, seconds = 3) {
  const out = path.join(dir, name);
  ff(['-f', 'lavfi', '-i', `testsrc2=size=320x240:rate=25:duration=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=180:duration=${seconds}`,
    '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-preset', 'ultrafast',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', out]);
  return out;
}

const codecs = (file) => execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name',
  '-of', 'csv=p=0', file], { encoding: 'utf8' }).trim().split(/\r?\n/).sort();

const videoHash = (file) => execFileSync(FFMPEG, ['-v', 'error', '-i', file, '-map', '0:v',
  '-c', 'copy', '-f', 'md5', '-'], { encoding: 'utf8' }).trim();

/* --- section 2 ------------------------------------------------------------ */

test('--help, --version and --describe answer first and do no work', async () => {
  for (const flag of ['--help', '-h', '--version', '-V', '--describe']) {
    const before = fs.readdirSync(dir).length;
    // A bad option, a missing file, a job asked for on stdin and an open stdin
    // pipe that is never written to or closed: none of them may get in the
    // way, and stdin must not be waited on.
    const child = spawn(process.execPath, [CLI, '--no-such-option', 'missing.mp4', '--job', '-', flag],
      { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    const code = await new Promise((resolve) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve('hung'); }, 5000);
      child.on('exit', (c) => { clearTimeout(timer); resolve(c); });
    });
    assert.equal(code, 0, `${flag} exited ${code}`);
    assert.ok(out.length > 0, `${flag} printed nothing`);
    assert.equal(fs.readdirSync(dir).length, before, `${flag} wrote something`);
  }
});

/* --- section 3 ------------------------------------------------------------ */

test('--describe is the shared schema and matches --help', () => {
  const d = JSON.parse(run(['--describe']).stdout);
  assert.equal(d.schema, 'ponderdev.cli-describe/1');
  // The kit it is built with, the one kit.lock names.
  assert.equal(d.kit, JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'kit.lock'), 'utf8')).kit);
  assert.equal(d.arguments[0].repeatable, true, 'it takes several files and a folder');
  assert.equal(d.name, 'justsound');
  assert.equal(d.command, 'justsound');
  assert.equal(d.product, 'Just Sound');
  assert.equal(d.version, require('../package.json').version);
  assert.equal(d.network, false);
  for (const key of ['accepts', 'emits', 'arguments', 'options', 'jobFile', 'result', 'needs', 'io', 'exitCodes', 'guarantees']) {
    assert.ok(d[key], `--describe has ${key}`);
  }
  assert.ok(d.accepts.mediaTypes.includes('audio/*'), 'a sound file on its own is accepted');
  assert.deepEqual(d.emits.extensions, ['.mp4', '.mov', '.mkv', '.m4a']);

  const help = run(['--help']).stdout;
  for (const o of d.options) for (const f of o.flags) assert.ok(help.includes(f), `--help lists ${f}`);
  assert.deepEqual(d.exitCodes.map((e) => e.code), [0, 1, 2, 3, 129, 130, 143]);

  const ffmpeg = d.needs.find((n) => n.id === 'ffmpeg');
  assert.ok(ffmpeg, 'ffmpeg is a need');
  const enhancer = d.needs.find((n) => n.id === 'deep-filter');
  assert.ok(enhancer, 'the noise cleanup is a need');
  assert.match(enhancer.bundled, /desktop app/, 'the desktop app carries the noise engine');
  assert.equal(enhancer.optional, true);
});

test('-q is not a flag: --quiet is the spelling', () => {
  const d = JSON.parse(run(['--describe']).stdout);
  assert.ok(!d.options.some((o) => o.flags.includes('-q')));
  assert.equal(run(['clip.mp4', '-q']).status, 2);
});

/* --- sections 4 and 5 ----------------------------------------------------- */

test('usage errors exit 2, as JSON under --json, with a done line', () => {
  const stand = path.join(dir, 'stand-in.mp4');
  fs.writeFileSync(stand, 'not a video');
  const cases = [
    ['--bogus'],
    ['missing.mp4'],
    ['a.mp4', 'b.mp4'],
    [stand, '--clarity'],
    [stand, '--clarity', '400'],
    [stand, '--format', 'wav'],
    [stand, '-o', '-'],
    [stand, '-o', stand],
    ['--job', path.join(dir, 'no-such-job.json')],
    [],
  ];
  for (const args of cases) {
    const r = run([...args, '--json']);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stderr}`);
    assert.equal(r.lines.length, 2, `${args.join(' ')}: an error line and a done line`);
    assert.equal(r.lines[0].type, 'error');
    assert.equal(r.lines[0].ok, false);
    assert.equal(r.lines[0].code, 'usage');
    assert.ok(r.stderr.includes(r.lines[0].message), 'the same sentence goes to stderr');
    assert.deepEqual(r.lines[1], { type: 'done', ok: false, results: 0, skipped: 0, failed: 1, exit: 2 });
  }
  fs.rmSync(stand);
});

test('a file that is not media fails with exit 1 and a code', { skip: NO_FFMPEG }, () => {
  const junk = path.join(dir, 'junk.mp4');
  fs.writeFileSync(junk, 'this is text, not a video');
  const r = run([junk, '--json']);
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.lines[0].type, 'error');
  assert.equal(r.lines[0].code, 'not-media');
  assert.equal(r.lines.at(-1).exit, 1);
  fs.rmSync(junk);
});

/* --- section 6 ------------------------------------------------------------ */

test('--dry-run --json writes nothing and names the output, then name-sound 2 on a clash', { skip: NO_FFMPEG }, () => {
  const clip = makeClip('dry.mp4');
  const before = fs.readdirSync(dir).sort();
  const r = run([clip, '--dry-run', '--json', '--no-enhance']);
  assert.equal(r.status, 0, r.stderr);
  const [result, done] = r.lines;
  assert.equal(result.type, 'result');
  assert.equal(result.dryRun, true);
  assert.equal(result.input, clip);
  assert.equal(result.output, path.join(dir, 'dry-sound.mp4'));
  assert.equal(done.type, 'done');
  assert.deepEqual(fs.readdirSync(dir).sort(), before);

  fs.writeFileSync(path.join(dir, 'dry-sound.mp4'), 'taken');
  const again = run([clip, '--dry-run', '--json', '--no-enhance']);
  assert.equal(again.lines[0].output, path.join(dir, 'dry-sound 2.mp4'));
});

test('a real run: a result line with the contract fields and the old ones, then done', { skip: NO_FFMPEG }, () => {
  const clip = makeClip('real.mp4');
  const r = run([clip, '--json', '--no-enhance']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.lines.length, 2);
  const [result, done] = r.lines;
  assert.equal(result.type, 'result');
  assert.equal(result.ok, true);
  assert.equal(result.input, clip);
  assert.equal(result.output, path.join(dir, 'real-sound.mp4'));
  assert.equal(result.path, result.output);
  assert.equal(result.bytes, fs.statSync(result.output).size);
  assert.equal(result.format, 'mp4');
  assert.equal(result.lossless, false);
  assert.ok(Array.isArray(result.notes));
  assert.deepEqual(done, { type: 'done', ok: true, results: 1, skipped: 0, failed: 0, exit: 0 });
  assert.equal(fs.readdirSync(dir).filter((f) => f.includes('.part')).length, 0, 'no part file left');
});

test('a sound file on its own is accepted', { skip: NO_FFMPEG }, () => {
  const voice = path.join(dir, 'voice.wav');
  ff(['-f', 'lavfi', '-i', 'sine=frequency=200:duration=2', voice]);
  const r = run([voice, '--json', '--no-enhance', '--format', 'm4a']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.lines[0].output, path.join(dir, 'voice-sound.m4a'));
  assert.deepEqual(codecs(r.lines[0].output), ['aac,audio']);
});

test('--lossless writes ALAC in every container and still copies the picture', { skip: NO_FFMPEG }, () => {
  const clip = makeClip('lossless.mp4');
  for (const format of ['mp4', 'mov', 'mkv', 'm4a']) {
    const r = run([clip, '--lossless', '--format', format, '--json', '--no-enhance']);
    assert.equal(r.status, 0, `${format}: ${r.stderr}`);
    const out = r.lines[0].output;
    assert.equal(r.lines[0].lossless, true);
    assert.ok(out.endsWith(`.${format}`));
    const streams = codecs(out);
    assert.ok(streams.includes('alac,audio'), `${format}: ${streams}`);
    if (format !== 'm4a') assert.equal(videoHash(out), videoHash(clip), `${format}: the picture was re-encoded`);
  }
});

test('--progress puts JSON progress lines on stderr, and stdout stays JSON lines', { skip: NO_FFMPEG }, () => {
  const clip = makeClip('progress.mp4');
  const r = run([clip, '--json', '--progress', '--no-enhance']);
  assert.equal(r.status, 0, r.stderr);
  const progress = parseLines(r.stderr).filter((l) => l.type === 'progress');
  assert.ok(progress.length > 0, 'no progress lines');
  for (const p of progress) {
    assert.equal(typeof p.stage, 'string');
    assert.ok(p.percent >= 0 && p.percent <= 100);
  }
  for (const line of r.stdout.trim().split('\n')) assert.ok(JSON.parse(line).type);
});

// Windows has no POSIX signals: killing a process there ends it outright.
test('a hang-up mid run exits 129 and leaves no part file', { skip: NO_FFMPEG || (process.platform === 'win32' && 'no POSIX signals'), timeout: 120000 }, async () => {
  const sub = fs.mkdtempSync(path.join(dir, 'sighup-'));
  const clip = path.join(sub, 'long.mp4');
  fs.renameSync(makeClip('long-source.mp4', 120), clip);
  const child = spawn(process.execPath, [CLI, clip, '--json', '--no-enhance'], { stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  const strays = () => fs.readdirSync(sub).filter((f) => f.includes('.part'));
  const deadline = Date.now() + 30000;
  while (!strays().length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  assert.ok(strays().length, 'the run never started writing, so nothing was interrupted');
  child.kill('SIGHUP');
  const code = await new Promise((r) => child.on('exit', (c, sig) => r(c === null ? sig : c)));
  assert.equal(code, 129);
  assert.deepEqual(strays(), [], 'a part file was left in the folder');
  const lines = parseLines(out);
  assert.equal(lines.at(-1).type, 'done');
  assert.equal(lines.at(-1).exit, 129);
});
