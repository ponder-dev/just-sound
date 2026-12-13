'use strict';

/*
 * The open choices (SWITCHES.md): each side of each one.
 *
 *   node test/switches.test.cjs
 *
 * The parts that need footage make a second or two of it with ffmpeg and skip
 * themselves when there is none.
 */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawnSync, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const plan = require('../src/plan.js');
const engine = require('../src/engine.cjs');
const switches = require('../src/switches.js');
const binaries = require('../src/binaries.cjs');

const CLI = path.join(__dirname, '..', 'src', 'cli.cjs');
const VENDOR = [path.join(__dirname, '..', 'vendor', 'ffmpeg')];
let FFMPEG;
let FFPROBE;
try { FFMPEG = binaries.resolve('ffmpeg', VENDOR); } catch (e) { FFMPEG = null; }
try { FFPROBE = binaries.resolve('ffprobe', VENDOR); } catch (e) { FFPROBE = null; }
const NO_FFMPEG = !(FFMPEG && FFPROBE) && 'no ffmpeg';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'justsound-switches-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

function run(args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: dir, timeout: 120000 });
  const lines = (r.stdout || '').split('\n').flatMap((l) => { try { const o = JSON.parse(l); return o && o.type ? [o] : []; } catch (e) { return []; } });
  return { ...r, lines, result: lines.find((l) => l.type === 'result') };
}

function ff(args) { execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args]); }

function makeClip(name) {
  const out = path.join(dir, name);
  ff(['-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=25:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=180:duration=2',
    '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', out]);
  return out;
}

function makeSound(name) {
  const out = path.join(dir, name);
  ff(['-f', 'lavfi', '-i', 'sine=frequency=220:duration=2', out]);
  return out;
}

const codecs = (file) => execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name', '-of', 'csv=p=0', file],
  { encoding: 'utf8' }).trim().split(/\r?\n/).sort();

// ---- the shipped defaults ----

test('the switches ship at the owner\'s defaults, each a value the plan knows', () => {
  assert.equal(switches.LOSSLESS_CODEC, 'alac');
  assert.equal(switches.DEFAULT_OUTPUT, 'follow');
  assert.equal(switches.SHOW_NOISE_WITHOUT_ENHANCER, undefined, 'the control always shows, so there is no switch');
  assert.ok(plan.LOSSLESS_CODECS.includes(switches.LOSSLESS_CODEC));
  assert.ok(plan.DEFAULT_OUTPUTS.includes(switches.DEFAULT_OUTPUT));
});

// ---- 1. the lossless codec ----

test('lossless: ALAC goes in every container, FLAC only in mkv and mp4, the rest fall back with fellBack', () => {
  for (const format of Object.keys(plan.OUTPUT_FORMATS)) {
    assert.deepEqual(plan.losslessCodecFor(format, 'alac'), { codec: 'alac', fellBack: false }, format);
    const flac = plan.losslessCodecFor(format, 'flac');
    if (format === 'mkv' || format === 'mp4') assert.deepEqual(flac, { codec: 'flac', fellBack: false }, format);
    else assert.deepEqual(flac, { codec: 'alac', fellBack: true }, format);
  }
  assert.equal(plan.losslessCodecFor('mp4', undefined).codec, 'alac', 'nothing named means ALAC');
});

const measured = { duration: 2, hasAudio: true, hasVideo: true, hasEnhancer: false, music: null };
const job = (format) => ({ ...JSON.parse(JSON.stringify(plan.DEFAULT_JOB)), video: '/in/clip.mp4', output: { dir: null, format, path: null } });
const codecArg = (args) => args[args.indexOf('-c:a') + 1];

test('the engine builds the codec the caller names, and ALAC by default', () => {
  for (const [format, codec, want] of [['mkv', 'flac', 'flac'], ['mp4', 'flac', 'flac'], ['mov', 'flac', 'alac'], ['m4a', 'flac', 'alac'],
    ['mkv', 'alac', 'alac'], ['mp4', undefined, 'alac']]) {
    const built = engine.buildProcess(job(format), measured, { lossless: true, losslessCodec: codec, enhancedAudio: null });
    assert.equal(codecArg(built.args), want, `${format} ${codec}`);
  }
  assert.equal(codecArg(engine.buildProcess(job('mp4'), measured, { enhancedAudio: null }).args), 'aac', 'not lossless: aac, as before');
});

test('--lossless-codec flac writes FLAC in mkv and mp4, and says ALAC was used in mov and m4a', { skip: NO_FFMPEG }, () => {
  const clip = makeClip('flac.mp4');
  for (const format of ['mkv', 'mp4', 'mov', 'm4a']) {
    const r = run([clip, '--lossless', '--lossless-codec', 'flac', '--format', format, '--json', '--no-enhance']);
    assert.equal(r.status, 0, `${format}: ${r.stderr}`);
    const want = format === 'mkv' || format === 'mp4' ? 'flac' : 'alac';
    assert.ok(codecs(r.result.output).includes(`${want},audio`), `${format}: ${codecs(r.result.output)}`);
    const said = r.result.notes.some((n) => /cannot hold FLAC/.test(n));
    assert.equal(said, want === 'alac', `${format}: the fallback note ${said ? 'was' : 'was not'} given`);
  }
});

test('--lossless with no codec named follows the constant (ALAC), and the flag says so in --describe', { skip: NO_FFMPEG }, () => {
  const clip = makeClip('alac.mp4');
  const r = run([clip, '--lossless', '--json', '--no-enhance']);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(codecs(r.result.output).includes('alac,audio'));
  const described = JSON.parse(run(['--describe']).stdout);
  const option = described.options.find((o) => o.name === 'lossless-codec');
  assert.equal(option.default, switches.LOSSLESS_CODEC);
  assert.deepEqual(option.values, plan.LOSSLESS_CODECS);
});

test('an unknown lossless codec is a usage error', () => {
  const r = run(['x.mp4', '--lossless', '--lossless-codec', 'wavpack']);
  assert.equal(r.status, 2);
});

// ---- 2. the default output ----

test('the default format: follow, always m4a, always mp4, by what came in', () => {
  const cases = [
    // [file, choice, wanted]
    ['talk.wav', 'follow', 'm4a'], ['talk.MP3', 'follow', 'm4a'], ['clip.mp4', 'follow', 'mp4'], ['clip.mkv', 'follow', 'mkv'],
    ['clip.mov', 'follow', 'mov'], ['CLIP.MOV', 'follow', 'mov'], ['talk.m4a', 'follow', 'm4a'], ['talk.flac', 'follow', 'm4a'],
    ['clip.avi', 'follow', 'mp4'], ['clip.webm', 'follow', 'mp4'], ['clip', 'follow', 'mp4'],
    ['talk.wav', 'm4a', 'm4a'], ['clip.mp4', 'm4a', 'm4a'],
    ['talk.wav', 'mp4', 'mp4'], ['clip.mp4', 'mp4', 'mp4'], ['clip.mov', 'mp4', 'mp4'], ['clip.mov', 'm4a', 'm4a'],
    ['talk.wav', undefined, 'm4a'], ['talk.wav', 'nonsense', 'm4a'], ['clip.mp4', 'nonsense', 'mp4'],
  ];
  for (const [file, choice, want] of cases) assert.equal(plan.defaultFormatFor(file, choice), want, `${file} ${choice}`);
  assert.equal(plan.isSoundFile('/a.b/clip'), false, 'a dot in a folder is not an extension');
  assert.equal(plan.isSoundFile(null), false);
});

test('the command line follows the default, and each flag side', { skip: NO_FFMPEG }, () => {
  const clip = makeClip('def.mp4');
  const sound = makeSound('def.wav');
  const format = (file, ...more) => {
    const r = run([file, '--dry-run', '--json', '--no-enhance', ...more]);
    assert.equal(r.status, 0, r.stderr);
    return [r.result.format, path.extname(r.result.output)];
  };
  assert.deepEqual(format(sound), ['m4a', '.m4a'], 'follow: sound in, m4a out');
  assert.deepEqual(format(clip), ['mp4', '.mp4'], 'follow: video in, mp4 out');
  const mov = makeClip('def.mov');
  assert.deepEqual(format(mov), ['mov', '.mov'], 'follow: a .mov in gives MOV');
  assert.deepEqual(format(mov, '--default-output', 'mp4'), ['mp4', '.mp4'], '--default-output still works for one run');
  assert.deepEqual(format(mov, '--format', 'mkv'), ['mkv', '.mkv'], '--format wins');
  assert.deepEqual(format(mov, '-o', 'out.m4a'), ['m4a', '.m4a'], 'an -o extension wins');
  assert.deepEqual(format(sound, '--default-output', 'follow'), ['m4a', '.m4a']);
  assert.deepEqual(format(sound, '--default-output', 'mp4'), ['mp4', '.mp4'], 'always mp4: the old behaviour');
  assert.deepEqual(format(sound, '--default-output', 'm4a'), ['m4a', '.m4a']);
  assert.deepEqual(format(clip, '--default-output', 'm4a'), ['m4a', '.m4a'], 'always m4a: a video too');
  assert.deepEqual(format(clip, '--default-output', 'mp4'), ['mp4', '.mp4']);
  // Asking for a format wins over the default, and so does a name.
  assert.deepEqual(format(sound, '--format', 'mkv'), ['mkv', '.mkv']);
  assert.deepEqual(format(clip, '--default-output', 'm4a', '--format', 'mov'), ['mov', '.mov']);
  assert.deepEqual(format(sound, '-o', 'named.mkv'), ['mkv', '.mkv']);
  assert.deepEqual(format(sound, '-o', 'named'), ['m4a', '.m4a'], 'a name with no extension takes the default');
  const asked = JSON.parse(run(['--describe']).stdout).options.find((o) => o.name === 'default-output');
  assert.equal(asked.default, switches.DEFAULT_OUTPUT);
  assert.deepEqual(asked.values, plan.DEFAULT_OUTPUTS);
});

test('a job file that names a format keeps it; one that does not follows the default', { skip: NO_FFMPEG }, () => {
  const sound = makeSound('jobfile.wav');
  const named = path.join(dir, 'named.json');
  fs.writeFileSync(named, JSON.stringify({ video: sound, output: { format: 'mp4' } }));
  assert.equal(run(['--job', named, '--dry-run', '--json', '--no-enhance']).result.format, 'mp4');
  const bare = path.join(dir, 'bare.json');
  fs.writeFileSync(bare, JSON.stringify({ video: sound }));
  assert.equal(run(['--job', bare, '--dry-run', '--json', '--no-enhance']).result.format, 'm4a');
});

test('a folder of video and sound is written file by file as the default says', { skip: NO_FFMPEG }, () => {
  const pile = path.join(dir, 'pile');
  fs.mkdirSync(pile, { recursive: true });
  fs.copyFileSync(makeClip('a.mp4'), path.join(pile, 'a.mp4'));
  fs.copyFileSync(makeSound('b.wav'), path.join(pile, 'b.wav'));
  const seen = (...more) => run([pile, '--dry-run', '--json', '--no-enhance', ...more]).lines
    .filter((l) => l.type === 'result').map((l) => `${path.basename(l.input)}:${l.format}`).sort();
  assert.deepEqual(seen(), ['a.mp4:mp4', 'b.wav:m4a']);
  assert.deepEqual(seen('--default-output', 'mp4'), ['a.mp4:mp4', 'b.wav:mp4']);
  assert.deepEqual(seen('--default-output', 'm4a'), ['a.mp4:m4a', 'b.wav:m4a']);
  assert.deepEqual(seen('--format', 'mkv'), ['a.mp4:mkv', 'b.wav:mkv']);
});

test('a sound file really comes out as an m4a with no picture, by default', { skip: NO_FFMPEG }, () => {
  const sound = makeSound('real.wav');
  const r = run([sound, '--json', '--no-enhance']);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(path.extname(r.result.output), '.m4a');
  assert.deepEqual(codecs(r.result.output), ['aac,audio']);
});

// ---- 3. the noise control ----

test('the noise control is not something a person without the program loses', () => {
  assert.equal(plan.showsNoise, undefined, 'no rule hides it');
  assert.equal(typeof plan.noiseFilter, 'function');
});

test('--help says room noise works on its own and names the optional program', () => {
  const out = run(['--help']).stdout;
  assert.match(out, /nothing\s+else\s+needs\s+installing/);
  assert.match(out, /deep-filter/);
});
