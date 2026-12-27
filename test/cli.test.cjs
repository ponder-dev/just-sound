'use strict';

/*
 * The command line, end to end.
 *
 *   node test/cli.test.cjs
 *
 * Runs the real script as a subprocess, the way somebody in a terminal would,
 * rather than calling into it, so the exit codes and the two output streams
 * are the things being checked. Tests that need real footage make it with
 * ffmpeg and skip themselves if there is none, bundled or on PATH.
 *
 * The point of most of this file is the refusals. The command line is the
 * third of the three places the never-overwrite promise is enforced, and it is
 * the one where a person can name any destination they like, so it is the one
 * worth driving hardest.
 */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CLI = path.join(__dirname, '..', 'src', 'cli.cjs');
const binaries = require('../src/binaries.cjs');
const where = require('../src/kit/binaries.cjs');
const FIND = { root: path.join(__dirname, '..'), allowPath: true };
// The room noise engine in vendor/ffmpeg, as a checkout with npm run fetch-deepfilter
// and the release build have it. The CLI looks there before PATH.
const VENDOR_DEEP = where.find(binaries.ENHANCER, { root: binaries.ROOT });

let FFMPEG = null;
let FFPROBE = null;
try { FFMPEG = where.find('ffmpeg', FIND); } catch (err) { FFMPEG = null; }
try { FFPROBE = where.find('ffprobe', FIND); } catch (err) { FFPROBE = null; }

/** Which kinds of stream are actually in a file, in the order ffprobe lists. */
function streamTypes(file) {
  return execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'stream=codec_type',
    '-of', 'csv=p=0', file], { encoding: 'utf8' }).trim().split(/\r?\n/).filter(Boolean);
}

/**
 * The hash of a file's video bitstream, with the container taken off.
 *
 * ffmpeg will hash a stream it has copied rather than decoded, so this is the
 * picture itself rather than the file around it, and two files that disagree
 * here disagree about the pixels.
 */
function videoStreamHash(file) {
  return execFileSync(FFMPEG, ['-v', 'error', '-i', file, '-map', '0:v',
    '-c', 'copy', '-f', 'md5', '-'], { encoding: 'utf8' }).trim();
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'justsound-cli-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

/*
 * A clip with a real fault in it: the sound is on the left channel and the
 * right is silent, which is what a lot of cameras do and what the channel
 * repair exists for. Made quiet as well, so the loudness pass has something to
 * do that can be measured afterwards.
 */
function makeClip(name, seconds = 4) {
  const out = path.join(dir, name);
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc2=size=320x240:rate=25:duration=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=180:duration=${seconds}`,
    '-filter_complex', '[1:a]volume=0.25,pan=stereo|c0=c0|c1=0*c0[a]',
    '-map', '0:v', '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-shortest', out]);
  return out;
}

function makeMusic(name, seconds = 8) {
  const out = path.join(dir, name);
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
    '-c:a', 'libmp3lame', out]);
  return out;
}

/** The JSON lines a --json run printed, parsed. */
const lines = (text) => text.trim().split('\n').map((l) => JSON.parse(l));

const run = (args, opts = {}) =>
  execFileSync(process.execPath, [CLI, ...args],
    { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], ...opts });

/** Runs expecting a refusal. Returns what was said, and fails if it succeeded. */
function refuses(args, why) {
  try {
    run(args);
  } catch (err) {
    assert.notEqual(err.status, 0, `${why}: it exited 0`);
    return String(err.stderr || '');
  }
  return assert.fail(`${why}: it did not refuse at all`);
}

// What is in the folder, so a test can prove nothing appeared or changed.
const snapshot = () => fs.readdirSync(dir).sort()
  .map((f) => `${f}:${fs.statSync(path.join(dir, f)).size}`).join('|');

const hash = (file) => require('node:crypto')
  .createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/* --- help --------------------------------------------------------------- */

const FLAGS = [
  '--noise', '--clarity', '--evenness', '--warmth', '--no-voice',
  '--no-enhance', '--no-repair', '--no-normalise',
  '--music', '--music-volume', '--music-start', '--music-offset',
  '--fade-in', '--fade-out', '--no-duck',
  '-o, --output, --out', '--format', '--lossless', '--job', '--json', '--progress',
  '--beside', '--dry-run', '--quiet', '-h, --help', '-V, --version', '--describe',
];

test('--help exits 0 and explains every flag', () => {
  const out = run(['--help']);
  assert.match(out, /justsound clip\.mp4/);
  for (const flag of FLAGS) {
    assert.ok(out.includes(flag), `--help never mentions ${flag}`);
  }
  // The one promise the tool makes has to survive edits to the help text.
  assert.match(out, /only ever read/i);
  assert.match(out, /no network connection of any kind/i);
});

test('--help says room noise is deep-filter when it is there, and works without it', () => {
  const out = run(['--help']);
  assert.match(out, /--noise/);
  assert.match(out, /nothing\s+else\s+needs\s+installing/);
  assert.match(out, /deep-filter/);
  assert.match(out, /desktop\s+app\s+carries\s+it/);
});

test('--noise takes room noise out (deep-filter when it is there, else the built-in filter), and without it the room is left as recorded', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const clip = makeClip('noisy.mp4', 2);
  const dry = (extra) => JSON.parse(spawnSync(process.execPath, [CLI, clip, '--dry-run', '--json', ...extra], { encoding: 'utf8', env: { ...process.env, PATH: path.dirname(FFMPEG) } }).stdout.trim().split('\n')[0]);
  const command = (extra) => dry(extra).command.join(' ');
  assert.equal(command([]).includes('arnndn'), false, 'no --noise: left as recorded');
  assert.equal(dry([]).enhancer, null, 'no --noise: no engine either');
  assert.equal(command(['--noise', '0']).includes('arnndn'), false, '0 is off');
  assert.equal(command(['--noise', '80', '--no-enhance']).includes('arnndn'), false, '--no-enhance wins');
  if (VENDOR_DEEP) {
    // The engine is there, so it does the work and the built-in model is not added too.
    assert.equal(dry(['--noise', '80']).enhancer, VENDOR_DEEP);
    assert.equal(command(['--noise', '80']).includes('arnndn'), false);
  } else {
    assert.match(command(['--noise', '80']), /arnndn=m=[^ ]*rnnoise-orig\.rnnn:mix=0\.80/);
    assert.match(command(['--noise', '100']), /mix=1\.00/);
  }
});

test('--dry-run --json passes the built-in noise model only when the built-in filter would run', { skip: (!FFMPEG && 'no ffmpeg') || (process.platform === 'win32' && 'needs a shell script') }, () => {
  const clip = makeClip('noisy-deep.mp4', 2);
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'js-deep-'));
  try {
    fs.writeFileSync(path.join(fake, 'deep-filter'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const command = (dirs, extra) => {
      const env = { ...process.env, PATH: dirs.join(path.delimiter) };
      const out = spawnSync(process.execPath, [CLI, clip, '--dry-run', '--json', ...extra], { encoding: 'utf8', env }).stdout;
      return JSON.parse(out.trim().split('\n')[0]);
    };
    const without = command([path.dirname(FFMPEG)], ['--noise', '80']);
    if (VENDOR_DEEP) {
      assert.equal(without.enhancer, VENDOR_DEEP, 'the copy beside the program is found first');
    } else {
      assert.match(without.command.join(' '), /arnndn/, 'no deep-filter: the built-in filter runs');
      assert.equal(without.enhancer, null);
    }
    const withDeep = command([path.dirname(FFMPEG), fake], ['--noise', '80']);
    assert.equal(withDeep.command.join(' ').includes('arnndn'), false, 'deep-filter would run, so no built-in model');
    assert.equal(withDeep.enhancer, VENDOR_DEEP || path.join(fake, 'deep-filter'), 'beside the program first, then PATH');
  } finally {
    fs.rmSync(fake, { recursive: true, force: true });
  }
});

test('--help offers every format plan.js knows about, and no others', () => {
  const plan = require('../src/plan.js');
  const out = run(['--help']);
  for (const name of Object.keys(plan.OUTPUT_FORMATS)) {
    assert.ok(out.includes(name), `--help never mentions the ${name} format`);
  }
});

// Written as escapes rather than as the characters themselves, so a sweep for
// em dashes across the tree does not keep finding the test that forbids them.
const DASHES = /[\u2014\u2013]/;

test('the help has no em dashes in it', () => {
  assert.doesNotMatch(run(['--help']), DASHES);
});

test('--version prints only the version', () => {
  assert.equal(run(['--version']).trim(), require('../package.json').version);
});

test('no arguments prints the help on stderr and exits non-zero', () => {
  const said = refuses([], 'called with nothing');
  assert.match(said, /justsound clip\.mp4/);
});

/* --- arguments ---------------------------------------------------------- */

test('an unknown flag is refused rather than ignored', () => {
  assert.match(refuses(['--nope'], 'unknown flag'), /Unknown option/);
});

test('several files that are not there are refused, naming the first', () => {
  assert.match(refuses(['a.mp4', 'b.mp4'], 'two missing videos'), /No such file: a\.mp4/);
});

test('a voice setting outside 0 to 100 is refused rather than quietly clamped', () => {
  for (const bad of ['-1', '101', 'loud', '']) {
    assert.match(refuses(['a.mp4', '--clarity', bad], `--clarity ${bad}`),
      /a number from 0 to 100/);
  }
});

test('a music level is taken as a fraction or as a percentage', () => {
  // Both spellings are in use and both are unambiguous, because a level of 30
  // in a scale that stops at 1 cannot have been meant literally.
  const plan = require('../src/plan.js');
  assert.equal(typeof plan.DEFAULT_MUSIC.volume, 'number');
  assert.match(refuses(['a.mp4', '--music-volume', '101'], 'a level above 100'),
    /0 to 1, or a percentage/);
});

test('--music-volume takes 25, 25% and 0.25 as the same quarter, and refuses nonsense', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const clip = makeClip('volume-forms.mp4');
  const bed = makeMusic('volume-forms-bed.mp3');
  const planned = (value) => {
    const r = spawnSync(process.execPath, [CLI, clip, '--music', bed, '--music-volume', value, '--dry-run', '--json', '--no-enhance'], { encoding: 'utf8' });
    assert.equal(r.status, 0, `--music-volume ${value} was refused: ${r.stdout}${r.stderr}`);
    return lines(r.stdout).find((l) => l.type === 'result').command.join(' ');
  };
  const quarter = planned('0.25');
  assert.equal(planned('25'), quarter);
  assert.equal(planned('25%'), quarter);
  assert.notEqual(planned('1%'), planned('1'), '1% is a hundredth, a bare 1 is full level');
  assert.match(refuses([clip, '--music', bed, '--music-volume', '101%'], 'a percentage above 100'), /0 to 1, or a percentage/);
  assert.match(refuses([clip, '--music', bed, '--music-volume', 'loud%'], 'a word with a percent sign'), /0 to 1, or a percentage/);
});

test('repairing a one-channel recording is said in the notes, and not when repair is off', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const clip = makeClip('one-side.mp4');
  const notesFor = (extra) => lines(spawnSync(process.execPath, [CLI, clip, '--dry-run', '--json', '--no-enhance', ...extra], { encoding: 'utf8' }).stdout)
    .find((l) => l.type === 'result').notes;
  assert.ok(notesFor([]).some((n) => /only on the left channel.*copied to both/.test(n)), 'the repair was silent');
  assert.ok(!notesFor(['--no-repair']).some((n) => /copied to both/.test(n)), 'said it repaired when it did not');
});

test('a missing file is named, rather than reported as an ffmpeg failure', () => {
  assert.match(refuses([path.join(dir, 'nothing-here.mp4')], 'missing video'),
    /No such file/);
});

test('music settings with no music file say so', () => {
  const clip = FFMPEG ? makeClip('has-music-flags.mp4') : path.join(dir, 'x.mp4');
  if (!FFMPEG) return;
  assert.match(refuses([clip, '--music-volume', '0.2'], 'music flags with no file'),
    /no file was named/);
});

/* --- the refusals that matter ------------------------------------------- */

test('it will not write over the video it is reading', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const clip = makeClip('over-itself.mp4');
  const before = snapshot();
  assert.match(refuses([clip, '-o', clip], 'output is the input'), /Refusing to write over/);
  assert.equal(snapshot(), before, 'something in the folder changed anyway');
});

test('it will not write over the music bed either', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const clip = makeClip('over-music.mp4');
  const bed = makeMusic('over-music-bed.mp3');
  const before = snapshot();
  assert.match(refuses([clip, '--music', bed, '-o', bed], 'output is the music'),
    /Refusing to write over/);
  assert.equal(snapshot(), before);
});

test('a name differing only by case is the same file on a mac', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const clip = makeClip('case.mp4');
  const shouty = path.join(dir, 'CASE.MP4');
  if (process.platform !== 'darwin' && process.platform !== 'win32') return;
  assert.match(refuses([clip, '-o', shouty], 'output differs only by case'),
    /Refusing to write over/);
});

test('it will not write over any file that already exists', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const clip = makeClip('existing.mp4');
  const taken = path.join(dir, 'already-there.mp4');
  fs.writeFileSync(taken, 'not a video, and not to be lost');
  assert.match(refuses([clip, '-o', taken], 'output already exists'), /already exists/);
  assert.equal(fs.readFileSync(taken, 'utf8'), 'not a video, and not to be lost');
});

/* --- what it would do --------------------------------------------------- */

test('--dry-run says what it would do and writes nothing', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const clip = makeClip('dry.mp4');
  const before = snapshot();
  const out = run([clip, '--dry-run']);

  assert.match(out, /What it would do/);
  assert.match(out, /Voice: highpass=f=85/);
  assert.match(out, /Loudness: loudnorm=/);
  // The fault was put into the clip on purpose, so it has to be found.
  assert.match(out, /only on the left/);
  assert.match(out, /Command/);
  assert.equal(snapshot(), before, '--dry-run wrote something');
});

test('--dry-run names the destination it would use and never the input', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const clip = makeClip('dry-name.mp4');
  const out = run([clip, '--dry-run']);
  assert.match(out, /dry-name-sound\.mp4/);
});

test('--no-voice takes the chain out rather than setting it to nothing', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const clip = makeClip('novoice.mp4');
  const out = run([clip, '--dry-run', '--no-voice']);
  assert.match(out, /left exactly as recorded/);
  assert.doesNotMatch(out, /highpass/);
});

/* --- reading a job from JSON -------------------------------------------- */

test('--job reads the job, and a flag given as well wins', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const clip = makeClip('from-json.mp4');
  const jobFile = path.join(dir, 'job.json');
  fs.writeFileSync(jobFile, JSON.stringify({
    video: clip,
    voice: { enabled: true, enhance: false, noise: 10, clarity: 90, evenness: 10, warmth: 0 },
    normalise: false,
    output: { format: 'mkv' },
  }));

  const out = run(['--job', jobFile, '--dry-run']);
  assert.match(out, /Loudness: left where it is/);
  assert.match(out, /MKV video/);

  // The same job re-run to another format without editing the file, which is
  // the reason flags are allowed to win.
  const over = run(['--job', jobFile, '--dry-run', '--format', 'm4a']);
  assert.match(over, /M4A/);
});

test('--job - reads from standard input, so it composes', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const clip = makeClip('from-stdin.mp4');
  const out = run(['--job', '-', '--dry-run'],
    { input: JSON.stringify({ video: clip, normalise: false }) });
  assert.match(out, /What it would do/);
  assert.match(out, /Loudness: left where it is/);
});

test('JSON that is not JSON says so, and says where it came from', () => {
  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(broken, '{ this is not json');
  assert.match(refuses(['--job', broken], 'broken JSON'), /is not valid JSON/);
});

/* --- what a script relies on ------------------------------------------ */

test('--json prints a result line with the notes, even under --quiet, then a done line', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const clip = makeClip('json-out.mp4');
  const [dry, dryDone] = lines(run([clip, '--dry-run', '--json', '--quiet']));
  assert.equal(dry.type, 'result');
  assert.equal(dry.ok, true);
  assert.equal(dry.dryRun, true);
  assert.ok(Array.isArray(dry.command) && Array.isArray(dry.notes));
  assert.equal(dryDone.type, 'done');
  const [result, done] = lines(run([clip, '--json', '--quiet', '--no-enhance']));
  assert.equal(result.ok, true);
  assert.equal(result.format, 'mp4');
  assert.equal(result.output, result.path);
  assert.equal(result.bytes, fs.statSync(result.path).size);
  assert.ok(fs.existsSync(result.path));
  assert.deepEqual([done.type, done.ok, done.results, done.exit], ['done', true, 1, 0]);
});

test('a value that is really another flag is refused, not taken', () => {
  assert.match(refuses(['clip.mp4', '-o', '--quiet'], '-o --quiet'), /another option/);
  assert.match(refuses(['clip.mp4', '--music', '--no-duck'], '--music --no-duck'), /another option/);
});

test('job JSON output.path and output.dir are where it writes', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const clip = makeClip('job-out.mp4');
  const sub = fs.mkdtempSync(path.join(dir, 'outdir-'));
  const named = path.join(sub, 'named.m4a');
  const [a] = lines(run(['--job', '-', '--dry-run', '--json'],
    { input: JSON.stringify({ video: clip, output: { path: named } }) }));
  assert.equal(a.path, named);
  assert.equal(a.format, 'm4a');
  const [b] = lines(run(['--job', '-', '--dry-run', '--json'],
    { input: JSON.stringify({ video: clip, output: { dir: sub } }) }));
  assert.equal(path.dirname(b.path), sub);
});

test('an output name that disagrees with the format, or goes nowhere, is refused early', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const clip = makeClip('bad-out.mp4');
  assert.match(refuses([clip, '-o', path.join(dir, 'x.wav')], '.wav'), /name it with one of/);
  assert.match(refuses([clip, '-o', path.join(dir, 'voice.wav')], 'unwritable media'), /name it with one of/);
  assert.match(refuses([clip, '-o', path.join(dir, 'x.mkv'), '--format', 'mp4'], 'mismatch'), /Pick one/);
  assert.match(refuses([clip, '-o', path.join(dir, 'nope', 'x.mp4')], 'missing folder'), /does not exist/);
  assert.match(refuses([clip, '-o', '-'], 'stdout'), /not standard output/);
  // Windows device names, refused everywhere since a script travels.
  for (const name of ['con.mp4', 'NUL.mp4', 'aux.m4a', 'com1.mp4', 'lpt9.mkv', 'nul.mp4. ']) {
    assert.match(refuses([clip, '-o', path.join(dir, name)], name), /keeps for a device/);
    assert.equal(fs.existsSync(path.join(dir, name)), false);
  }
});

/* --- actually doing it -------------------------------------------------- */

test('it writes a real file, leaves the originals alone, and pipes', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const clip = makeClip('real.mp4');
  const bed = makeMusic('real-bed.mp3');
  const clipBefore = hash(clip);
  const bedBefore = hash(bed);

  const said = run([clip, '--music', bed, '--music-volume', '0.2', '--quiet']);
  const written = said.trim();

  // The path on stdout and nothing else, so this can be piped into whatever
  // comes next.
  assert.equal(said, `${written}\n`);
  assert.ok(fs.existsSync(written), 'the path on stdout is not a file');
  assert.ok(fs.statSync(written).size > 0);
  assert.equal(path.dirname(written), dir, 'it was written somewhere unexpected');

  assert.equal(hash(clip), clipBefore, 'the video was modified');
  assert.equal(hash(bed), bedBefore, 'the music was modified');
});

test('--format m4a writes sound with no picture in it', { skip: !FFPROBE && 'no ffprobe' }, () => {
  const clip = makeClip('audio-only.mp4');
  const written = run([clip, '--format', 'm4a', '--quiet']).trim();
  assert.match(written, /\.m4a$/);
  assert.deepEqual(streamTypes(written), ['audio'],
    'an audio only output still carries a video stream');

  // And the ordinary case still keeps the picture, so the flag is doing the
  // work rather than something upstream having quietly dropped it.
  const video = run([clip, '--quiet']).trim();
  assert.deepEqual(streamTypes(video).sort(), ['audio', 'video']);
});

test('the picture is copied rather than re-encoded', { skip: !(FFMPEG && FFPROBE) && 'no ffmpeg' }, () => {
  /*
   * The claim in the notices and in the help is that the video stream comes
   * through untouched. That is checkable: hash the video bitstream on each
   * side and they have to be the same bytes, which no re-encode would ever
   * manage.
   */
  const clip = makeClip('copied.mp4');
  const written = run([clip, '--quiet']).trim();
  assert.equal(videoStreamHash(written), videoStreamHash(clip),
    'the picture came out different, so it was re-encoded');
});

test('the sound it writes is at 48kHz, not loudnorm\'s rate', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  // loudnorm works at 192kHz and the aac encoder then picked 96kHz, so every
  // file came out at double the rate of its input until the rate was set back.
  const clip = makeClip('rate.mp4');
  const written = run([clip, '--quiet']).trim();
  const rate = execFileSync(FFPROBE, ['-v', 'error', '-select_streams', 'a:0',
    '-show_entries', 'stream=sample_rate', '-of', 'csv=p=0', written], { encoding: 'utf8' }).trim();
  assert.equal(rate, '48000');
});

// Windows has no POSIX signals: killing a process there ends it outright.
test('Ctrl-C mid run exits 130 and leaves no part file', { skip: (!FFMPEG && 'no ffmpeg') || (process.platform === 'win32' && 'no POSIX signals') }, async () => {
  /*
   * The test above only looks after a finished run. This one stops a run
   * while ffmpeg is writing, which is when the part file exists, because the
   * handler once exited before the engine could delete it.
   */
  const sub = fs.mkdtempSync(path.join(dir, 'sigint-'));
  const clip = path.join(sub, 'long.mp4');
  fs.copyFileSync(makeClip('long-source.mp4', 120), clip);
  const child = spawn(process.execPath, [CLI, clip, '--quiet', '--no-enhance'],
    { stdio: 'ignore' });
  const strays = () => fs.readdirSync(sub).filter((f) => f.includes('.part'));
  const deadline = Date.now() + 20000;
  while (!strays().length && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.ok(strays().length, 'the run never started writing, so nothing was interrupted');
  child.kill('SIGINT');
  const code = await new Promise((r) => child.on('exit', (c, sig) => r(c === null ? sig : c)));
  assert.equal(code, 130);
  assert.deepEqual(strays(), [], 'a part file was left in the folder');
});

test('a run that is interrupted leaves nothing behind', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  /*
   * The engine writes to a hidden temp file beside the destination and renames
   * it at the end, so there is nothing half finished sitting where a good file
   * would be. Checked by looking at the folder after a completed run: the
   * part file is the thing that must not be there.
   */
  const clip = makeClip('leftovers.mp4');
  const written = run([clip, '--quiet']).trim();
  assert.ok(fs.existsSync(written));
  const strays = fs.readdirSync(dir).filter((f) => f.includes('.part') || f.startsWith('.justsound-'));
  assert.deepEqual(strays, [], 'a part file was left in the folder');
});

/* --- several files, and a folder ---------------------------------------- */

// A folder of two sound files (one in a subfolder), a file that is not media, a
// Mac's resource fork and an earlier result, which are passed over.
function makeFolder(name) {
  const folder = path.join(dir, name);
  fs.mkdirSync(path.join(folder, 'day two'), { recursive: true });
  const tone = (file, seconds) => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `sine=frequency=300:duration=${seconds}`, file]);
  tone(path.join(folder, 'one.wav'), 2);
  tone(path.join(folder, 'day two', 'two.wav'), 2);
  fs.writeFileSync(path.join(folder, 'notes.mp4'), 'not a video');
  fs.writeFileSync(path.join(folder, '._one.wav'), 'resource fork');
  fs.writeFileSync(path.join(folder, 'old-sound.wav'), 'an earlier result');
  return folder;
}

const tree = (folder) => fs.readdirSync(folder, { recursive: true }).sort().join('|');

test('a folder goes into a new folder beside it, mirrored, each named name-sound, the folder untouched', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const folder = makeFolder('Holiday');
  const before = tree(folder);
  const r = spawnSync(process.execPath, [CLI, folder, '--format', 'm4a', '--json', '--no-enhance'], { encoding: 'utf8' });
  const all = lines(r.stdout);
  assert.equal(r.status, 3, 'one file could not be read, so some failed');
  const results = all.filter((l) => l.type === 'result');
  const errors = all.filter((l) => l.type === 'error');
  assert.equal(results.length, 2);
  assert.equal(errors.length, 1);
  assert.equal(path.basename(errors[0].input), 'notes.mp4', 'the error names its input');
  const into = `${folder} (sound)`;
  assert.deepEqual(results.map((l) => l.path).sort(), [path.join(into, 'day two', 'two-sound.m4a'), path.join(into, 'one-sound.m4a')]);
  for (const l of results) assert.ok(fs.existsSync(l.path));
  assert.equal(tree(folder), before, 'the folder itself was touched');
  assert.equal(all[all.length - 1].type, 'done');

  // Again: a new folder, never over the first. The first results folder is not
  // taken in as input, and neither is the earlier result in the folder.
  const again = lines(spawnSync(process.execPath, [CLI, folder, '--format', 'm4a', '--json', '--no-enhance'], { encoding: 'utf8' }).stdout)
    .filter((l) => l.type === 'result');
  assert.deepEqual(again.map((l) => path.dirname(l.path)).sort(), [`${folder} (sound) 2`, path.join(`${folder} (sound) 2`, 'day two')]);
});

test('--beside saves each result beside its own original', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const folder = makeFolder('Beside');
  const r = spawnSync(process.execPath, [CLI, folder, '--beside', '--format', 'm4a', '--json', '--no-enhance'], { encoding: 'utf8' });
  const results = lines(r.stdout).filter((l) => l.type === 'result');
  assert.deepEqual(results.map((l) => l.path).sort(), [path.join(folder, 'day two', 'two-sound.m4a'), path.join(folder, 'one-sound.m4a')]);
  assert.ok(!fs.existsSync(`${folder} (sound)`), 'no results folder is made beside');
});

test('files named on their own go beside their originals, and -o is refused for several', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const folder = makeFolder('Named');
  const a = path.join(folder, 'one.wav');
  const b = path.join(folder, 'day two', 'two.wav');
  const results = lines(spawnSync(process.execPath, [CLI, a, b, '--format', 'm4a', '--json', '--no-enhance'], { encoding: 'utf8' }).stdout)
    .filter((l) => l.type === 'result');
  assert.deepEqual(results.map((l) => l.path).sort(), [path.join(folder, 'day two', 'two-sound.m4a'), path.join(folder, 'one-sound.m4a')]);
  assert.match(refuses([a, b, '-o', path.join(dir, 'x.m4a')], '-o with two files'), /names one file/);
  assert.match(refuses([a, '--beside'], '--beside with one file'), /--beside is for a folder/);
});

test('a folder with nothing in it to work on is a usage error', () => {
  const empty = path.join(dir, 'Empty');
  fs.mkdirSync(empty);
  fs.writeFileSync(path.join(empty, 'readme.txt'), 'hello');
  assert.match(refuses([empty], 'empty folder'), /no videos or sound files in/i);
});

test('--dry-run on a folder says what it would do for each and writes nothing', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const folder = makeFolder('Dry');
  const before = snapshot();
  const results = lines(spawnSync(process.execPath, [CLI, folder, '--dry-run', '--json', '--no-enhance'], { encoding: 'utf8' }).stdout)
    .filter((l) => l.type === 'result');
  assert.equal(results.length, 2);
  assert.ok(results.every((l) => l.dryRun && l.output.startsWith(`${folder} (sound)`)));
  assert.equal(snapshot(), before, 'a dry run wrote something');
});

test('a dry run of several files plans room noise the way a dry run of one does', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const folder = makeFolder('DryNoise');
  const one = path.join(folder, 'one.wav');
  const single = lines(run([one, '--noise', '60', '--dry-run', '--json', '--quiet'])).find((l) => l.type === 'result');
  const many = lines(spawnSync(process.execPath, [CLI, folder, '--noise', '60', '--dry-run', '--json', '--quiet'], { encoding: 'utf8' }).stdout)
    .filter((l) => l.type === 'result');
  assert.equal(many.length, 2);
  const arnndn = (l) => l.command.some((a) => /arnndn/.test(a));
  for (const l of many) {
    assert.equal(l.enhancer, single.enhancer, 'the folder names a different enhancer from the single file');
    assert.equal(arnndn(l), arnndn(single), 'the folder plans a different noise filter from the single file');
  }
  // With deep-filter carried, the built-in filter is not what would run.
  if (VENDOR_DEEP) {
    assert.equal(single.enhancer, VENDOR_DEEP);
    assert.ok(!arnndn(single));
  }
});

test('Ctrl-C on a folder leaves no part file and no empty results folder', { skip: (!FFMPEG && 'no ffmpeg') || (process.platform === 'win32' && 'no POSIX signals') }, async () => {
  const folder = path.join(dir, 'Stopped');
  fs.mkdirSync(folder);
  fs.copyFileSync(makeClip('stopped-source.mp4', 120), path.join(folder, 'long.mp4'));
  const child = spawn(process.execPath, [CLI, folder, '--quiet', '--no-enhance'], { stdio: 'ignore' });
  const strays = () => fs.existsSync(`${folder} (sound)`) ? fs.readdirSync(`${folder} (sound)`).filter((f) => f.includes('.part')) : [];
  const deadline = Date.now() + 20000;
  while (!strays().length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  assert.ok(strays().length, 'the run never started writing, so nothing was interrupted');
  child.kill('SIGINT');
  const code = await new Promise((r) => child.on('exit', (c, sig) => r(c === null ? sig : c)));
  assert.equal(code, 130);
  assert.ok(!fs.existsSync(`${folder} (sound)`), 'an empty results folder was left behind');
});

/* --- red-team fixes: help, batch, naming ------------------------------- */

test('--help names every exit code, 3 included, and says what a job file does with paths and numbers', () => {
  const out = run(['--help']);
  for (const e of require('../src/cli.cjs').EXIT) assert.match(out.replace(/\s+/g, ' '), new RegExp(`\\b${e.code}\\b`), `exit ${e.code}`);
  assert.match(out.replace(/\s+/g, ' '), /3 several files/);
  assert.match(out, /where you run\s+this/);
  assert.match(out, /pulled\s+back into range/);
});

test('a time that is negative says so', () => {
  const clip = path.join(dir, 'nothing.mp4');
  assert.match(refuses([clip, '--music-start', '-5'], 'negative'), /cannot be negative/);
  assert.match(refuses([clip, '--fade-in', '90s'], 's suffix'), /not a time/);
});

test('--json=1 turns the JSON lines on like --json does', () => {
  const r = spawnSync(process.execPath, [CLI, '--json=1', '--bogus'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  const out = lines(r.stdout);
  assert.equal(out[0].type, 'error');
  assert.equal(out[out.length - 1].type, 'done');
});

test('a name with no real extension gets the format\'s, a dot inside it included', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const clip = makeClip('dots.mp4');
  const pathFor = (name, extra = []) => {
    const r = spawnSync(process.execPath, [CLI, clip, '-o', path.join(dir, name), ...extra, '--dry-run', '--json', '--no-enhance'], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${name}: ${r.stdout}${r.stderr}`);
    return lines(r.stdout).find((l) => l.type === 'result');
  };
  assert.equal(pathFor('talk').path, path.join(dir, 'talk.mp4'));
  assert.equal(pathFor('Dr. Smith interview').path, path.join(dir, 'Dr. Smith interview.mp4'));
  assert.equal(pathFor('holiday v2.final cut', ['--format', 'mkv']).path, path.join(dir, 'holiday v2.final cut.mkv'));
  assert.equal(pathFor('holiday.').path, path.join(dir, 'holiday.mp4'));
  assert.match(refuses([clip, '-o', path.join(dir, 'a. b.wav')], 'wav after a dot'), /name it with one of/);
});

test('-o names are judged before whether something is already there', () => {
  const clip = path.join(dir, 'order.mp4');
  fs.writeFileSync(clip, 'x');
  const existing = path.join(dir, 'existing.txt');
  fs.writeFileSync(existing, 'x');
  const wavExisting = path.join(dir, 'existing.wav');
  fs.writeFileSync(wavExisting, 'x');
  assert.match(refuses([clip, '-o', wavExisting], 'bad extension on an existing file'), /name it with one of/);
  const folder = path.join(dir, 'a-folder');
  fs.mkdirSync(folder, { recursive: true });
  assert.match(refuses([clip, '-o', folder], 'a folder'), /is a folder/);
});

test('a dry run shows the music level the engine will really use', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const clip = makeClip('dry-vol.mp4');
  const bed = makeMusic('dry-vol.mp3');
  const out = run(['--job', '-', '--dry-run'], { input: JSON.stringify({ video: clip, music: { path: bed, volume: 25 } }) });
  assert.match(out, /at 100%/);
  assert.doesNotMatch(out, /2500%/);
});

test('a batch with one missing path still works on the rest, and exits 3', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const clip = makeClip('batch-ok.mp4', 2);
  const r = spawnSync(process.execPath, [CLI, path.join(dir, 'not-here.mp4'), clip, '--dry-run', '--json'], { encoding: 'utf8' });
  assert.equal(r.status, 3, r.stderr);
  const out = lines(r.stdout);
  assert.equal(out.filter((l) => l.type === 'error' && l.code === 'not-found').length, 1);
  assert.equal(out.filter((l) => l.type === 'result' && l.ok).length, 1);
});

test('a file with nothing in it, and one that is not media, are told apart', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const empty = path.join(dir, 'empty.mp4');
  fs.writeFileSync(empty, '');
  assert.match(refuses([empty], 'empty'), /empty\.mp4 is empty: there is nothing in the file to read\. It may be a download that did not finish\./);
  const junk = path.join(dir, 'junk.mp4');
  fs.writeFileSync(junk, 'this is not a video at all, only words');
  assert.match(refuses([junk], 'junk'), /not a video or sound file, or it is damaged or cut short/);
});

test('--dry-run for a sound-only input does not claim a picture is copied', { skip: !FFMPEG && 'no ffmpeg' }, () => {
  const wav = path.join(dir, 'only.wav');
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=d=2', wav]);
  // The old default (a sound file written as MP4), so there is a container
  // that could claim a picture.
  const out = run([wav, '--dry-run', '--default-output', 'mp4']);
  assert.doesNotMatch(out, /picture copied across untouched/);
  assert.match(out, /no picture to copy/);
});

/* --- the room noise engine failing, and the built-in filter taking over -- */

/*
 * A copy of the program whose room noise engine will not run: src/ copied, the
 * real ffmpeg and ffprobe and the built-in model beside it, and a deep-filter
 * that fails. The CLI looks in its own vendor folder first, so this is the
 * engine it finds, whatever is on PATH or in the real vendor folder.
 */
function brokenEngineCopy() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'js-fallback-'));
  fs.cpSync(path.join(__dirname, '..', 'src'), path.join(root, 'src'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, '..', 'package.json'), path.join(root, 'package.json'));
  const vendor = path.join(root, 'vendor', 'ffmpeg');
  const models = path.join(root, 'models');
  fs.mkdirSync(vendor, { recursive: true });
  fs.mkdirSync(models, { recursive: true });
  const place = (from, to) => { try { fs.linkSync(from, to); } catch (err) { fs.copyFileSync(from, to); } };
  place(FFMPEG, path.join(vendor, path.basename(FFMPEG)));
  place(FFPROBE, path.join(vendor, path.basename(FFPROBE)));
  const model = binaries.noiseModel([path.join(__dirname, '..', 'models')]);
  place(model, path.join(models, path.basename(model)));
  if (process.platform === 'win32') fs.writeFileSync(path.join(vendor, 'deep-filter.exe'), 'not a program\r\n');
  else fs.writeFileSync(path.join(vendor, 'deep-filter'), '#!/bin/sh\necho "will not run" >&2\nexit 3\n', { mode: 0o755 });
  return { root, cli: path.join(root, 'src', 'cli.cjs') };
}

const FELL_BACK = 'The room noise engine did not run, so the built-in filter took the noise out instead';

test('a room noise engine that will not run: the built-in filter does the work and the result says so, quiet or not', {
  skip: (!FFMPEG || !FFPROBE) && 'no ffmpeg',
}, () => {
  const copy = brokenEngineCopy();
  try {
    const clip = makeClip('fallback-one.mp4', 2);
    const go = (extra, out) => spawnSync(process.execPath, [copy.cli, clip, '--noise', '80', '-o', path.join(dir, out), ...extra], { encoding: 'utf8' });

    const plain = go([], 'fallback-plain.m4a');
    assert.equal(plain.status, 0, plain.stderr);
    assert.ok(plain.stderr.includes(FELL_BACK), 'said on stderr: ' + plain.stderr);
    assert.equal(plain.stdout.trim(), path.join(dir, 'fallback-plain.m4a'), 'stdout is still only the path');

    const quiet = go(['--quiet'], 'fallback-quiet.m4a');
    assert.equal(quiet.status, 0, quiet.stderr);
    assert.equal(quiet.stderr.includes(FELL_BACK), false, '--quiet says nothing');
    assert.ok(fs.existsSync(path.join(dir, 'fallback-quiet.m4a')));

    const json = go(['--json'], 'fallback-json.m4a');
    assert.equal(json.status, 0, json.stderr);
    assert.equal(json.stderr.includes(FELL_BACK), false, '--json keeps it off stderr');
    const result = lines(json.stdout).find((l) => l.type === 'result');
    assert.ok(result.notes.includes(FELL_BACK), 'in the result notes: ' + JSON.stringify(result.notes));
    assert.equal(result.enhanced, true, 'the noise was still taken out');
  } finally {
    fs.rmSync(copy.root, { recursive: true, force: true });
  }
});

test('a room noise engine that will not run, in a folder: each file says so, quiet or not', {
  skip: (!FFMPEG || !FFPROBE) && 'no ffmpeg',
}, () => {
  const copy = brokenEngineCopy();
  const folder = path.join(dir, 'Fallback folder');
  fs.mkdirSync(folder, { recursive: true });
  for (const name of ['a.wav', 'b.wav']) {
    execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=2', path.join(folder, name)]);
  }
  try {
    const go = (extra) => spawnSync(process.execPath, [copy.cli, folder, '--noise', '80', '--format', 'm4a', ...extra], { encoding: 'utf8' });

    const plain = go([]);
    assert.equal(plain.status, 0, plain.stderr);
    for (const name of ['a.wav', 'b.wav']) {
      assert.ok(plain.stderr.includes(`${name}: ${FELL_BACK}`), `said for ${name}: ` + plain.stderr);
    }

    const quiet = go(['--quiet']);
    assert.equal(quiet.status, 0, quiet.stderr);
    assert.equal(quiet.stderr.includes(FELL_BACK), false, '--quiet says nothing');
    assert.equal(quiet.stdout.trim().split('\n').length, 2, 'both paths still printed');

    const json = go(['--json']);
    assert.equal(json.status, 0, json.stderr);
    assert.equal(json.stderr.includes(FELL_BACK), false, '--json keeps it off stderr');
    const results = lines(json.stdout).filter((l) => l.type === 'result');
    assert.equal(results.length, 2);
    for (const r of results) {
      assert.deepEqual(r.notes.filter((n) => n === FELL_BACK), [FELL_BACK], 'once in each file\'s notes: ' + JSON.stringify(r.notes));
    }
  } finally {
    fs.rmSync(copy.root, { recursive: true, force: true });
  }
});

/* --- two microphones, quiet voices and late sound ------------------------ */

const noTools = (!FFMPEG || !FFPROBE) && 'no ffmpeg';
const ff = (...args) => execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
const dryResult = (args) => lines(run([...args, '--dry-run', '--json'])).find((l) => l.type === 'result');
const graphOf = (args) => dryResult(args).command.join(' ');

// Syllables of a tone at about this level, between the two times given.
const syllables = (db, hz, when) => `${(10 ** (db / 20) * 2.3).toFixed(6)}*(0.5-0.5*cos(2*PI*4*t))*sin(2*PI*${hz}*t)*(${when})`;
const between = (a, b) => `gte(t,${a})*lt(t,${b})`;

function makeStereo(name, left, right, seconds = 30) {
  const out = path.join(dir, name);
  const esc = (e) => e.replace(/,/g, '\\,');
  ff('-f', 'lavfi', '-i', `aevalsrc=${esc(left)}|${esc(right)}:s=16000:d=${seconds}`, out);
  return out;
}

test('a second person on their own channel who speaks little is not taken for a dead side', { skip: noTools }, () => {
  const first = `not(${between(12, 15)})`;
  const one = syllables(-18, 180, first);
  for (const level of [-18, -40]) {
    const two = syllables(level, 260, between(12, 14));
    // Each microphone hears the other person faintly.
    const talk = makeStereo(`two-mics${-level}.wav`, `${one}+0.05*${two}`, `${two}+0.05*${one}`);
    assert.equal(graphOf([talk]).includes('pan='), false, `second voice at ${level} dB`);
    const swapped = makeStereo(`two-mics-swapped${-level}.wav`, `${two}+0.05*${one}`, `${one}+0.05*${two}`);
    assert.equal(graphOf([swapped]).includes('pan='), false, `second voice on the left at ${level} dB`);
  }
});

test('a side with only hiss, faint bleed, a knock or a moment of sound is still repaired', { skip: noTools }, () => {
  const one = syllables(-18, 180, 'lt(mod(t,5),4)');
  const hiss = (db) => `${(10 ** (db / 20) * 3.46).toFixed(6)}*(random(0)-0.5)`;
  const cases = {
    silent: '0',
    hiss60: hiss(-60),
    hiss33: hiss(-33),
    bleed40: `0.01*${one}`,
    bleed14: `0.2*${one}`,
    'bleed-and-hiss': `0.05*${one}+${hiss(-50)}`,
    knock: `0.05*${one}+${syllables(-15, 500, between(4.3, 4.7))}`,
    // 50 dB under the voice: not somebody talking to them.
    faraway: syllables(-68, 260, between(9, 13)),
  };
  for (const [name, right] of Object.entries(cases)) {
    const clip = makeStereo(`dead-${name}.wav`, one, right);
    assert.match(graphOf([clip]), /pan=stereo\|c0=c0\|c1=c0/, name);
  }
});

function makeVoice(name, db) {
  return makeStereo(name, syllables(db, 180, 'gte(mod(t,4),2)'), syllables(db, 180, 'gte(mod(t,4),2)'), 12);
}

test('a quiet voice still lowers the music, and an ordinary one is left as it was', { skip: noTools }, () => {
  const bed = path.join(dir, 'bed3k.wav');
  ff('-f', 'lavfi', '-i', 'aevalsrc=0.1*sin(2*PI*3000*t):s=48000:d=12', bed);
  // The music's level while the voice speaks and while it does not.
  const lowered = (voice) => {
    const out = path.join(dir, `ducked-${path.parse(voice).name}.m4a`);
    run([voice, '--music', bed, '--music-volume', '1', '--no-normalise', '-o', out, '--quiet']);
    const level = (from) => {
      const r = spawnSync(FFMPEG, ['-hide_banner', '-nostats', '-i', out, '-af',
        `highpass=f=2000,highpass=f=2000,highpass=f=2000,atrim=${from}:${from + 1.2},astats`, '-f', 'null', '-'], { encoding: 'utf8' });
      return Number(/RMS level dB: (-?[\d.]+)/.exec(r.stderr)[1]);
    };
    return level(5.2 - 4) - level(6.6);
  };
  for (const db of [-35, -45]) {
    const by = lowered(makeVoice(`quiet${-db}.wav`, db));
    assert.ok(by > 8, `a ${db} dB voice lowered the music by only ${by} dB`);
  }
  for (const db of [-14, -24]) {
    const voice = makeVoice(`ordinary${-db}.wav`, db);
    assert.match(graphOf([voice, '--music', bed]), /makeup=1\[ducked\]/, `${db} dB: the same compressor as before`);
  }
  // The steady noise of a room is not a voice for the music to duck under.
  const room = path.join(dir, 'room.wav');
  ff('-f', 'lavfi', '-i', 'anoisesrc=d=12:a=0.004:r=48000', room);
  assert.match(graphOf([room, '--music', bed]), /makeup=1\[ducked\]/);
});

test('a very quiet voice under music that is not lowered gets a note', { skip: noTools }, () => {
  const bed = makeMusic('note-bed.mp3');
  const note = (args) => dryResult(args).notes.filter((n) => /very quiet/.test(n)).length;
  const quiet = makeVoice('note-quiet.wav', -45);
  assert.equal(note([quiet, '--music', bed, '--no-duck']), 1);
  assert.equal(note([quiet, '--music', bed]), 0, 'ducked: no note');
  assert.equal(note([quiet]), 0, 'no music: no note');
  assert.equal(note([makeVoice('note-loud.wav', -18), '--music', bed, '--no-duck']), 0);
});

// A picture that turns white and a beep, made at the same moment (3 seconds in
// when nothing starts late), with the sound or the picture starting a second
// late, or a second sound track that starts before both.
function makeSync(name, { lateSound = 0, latePicture = 0, otherFirst = 0 } = {}) {
  const v = path.join(dir, 'sync-v.mp4');
  const a = path.join(dir, 'sync-a.m4a');
  ff('-f', 'lavfi', '-i', `color=black:size=160x120:rate=25:duration=${8 - latePicture},drawbox=c=white:t=fill:enable='gte(t,${3 - latePicture})'`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-bf', '0', v);
  ff('-f', 'lavfi', '-i', `aevalsrc=0.4*sin(2*PI*1000*t)*${between(3 - lateSound, 3.3 - lateSound).replace(/,/g, '\\,')}+0.002*(random(0)-0.5):s=48000:d=${8 - lateSound}`, a);
  const out = path.join(dir, name);
  const other = otherFirst ? ['-f', 'lavfi', '-i', 'sine=frequency=300:duration=8'] : [];
  ff('-itsoffset', String(latePicture + otherFirst), '-i', v, '-itsoffset', String(lateSound + otherFirst), '-i', a, ...other,
    '-map', '0:v', '-map', '1:a', ...(otherFirst ? ['-map', '2:a'] : []), '-c:v', 'copy', '-c:a', 'aac', out);
  return out;
}

/** How far the beep is from the flash in a result, in seconds. Heard at the beep's own pitch: the hiss before it is brought up too. */
function offBy(file) {
  const times = execFileSync(FFPROBE, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=pts_time', '-of', 'csv=p=0', file], { encoding: 'utf8' }).split('\n').map(parseFloat);
  const grey = execFileSync(FFMPEG, ['-v', 'error', '-i', file, '-map', '0:v:0', '-vf', 'scale=1:1,format=gray', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-']);
  const sound = execFileSync(FFMPEG, ['-v', 'error', '-i', file, '-map', '0:a:0', '-af', 'aresample=48000:async=1:first_pts=0,bandpass=f=1000:width_type=h:width=200', '-ac', '1', '-f', 'f32le', '-'], { maxBuffer: 1 << 26 });
  const energy = [];
  for (let i = 0; (i + 480) * 4 <= sound.length; i += 48) {
    let e = 0;
    for (let k = i; k < i + 480; k++) e += sound.readFloatLE(k * 4) ** 2;
    energy.push(e);
  }
  const loud = Math.max(...energy) / 4;
  return (energy.findIndex((e) => e > loud) * 48 / 48000 + 0.0075) - times[grey.findIndex((p) => p > 128)];
}

test('sound that starts late, or a picture that does, stays with the flash, with and without noise removal', { skip: noTools, timeout: 600000 }, () => {
  const cases = [];
  for (const ext of ['mp4', 'mkv', 'ts', 'mts']) {
    cases.push([`late-sound.${ext}`, { lateSound: 1 }], [`late-picture.${ext}`, { latePicture: 1 }]);
  }
  // A second sound track, never used, that starts first.
  for (const ext of ['ts', 'mts', 'mkv', 'mp4']) {
    for (const by of [0.1, 0.3, 1.5]) cases.push([`other-${by * 10}.${ext}`, { otherFirst: by }]);
  }
  const wrong = [];
  for (const [name, how] of cases) {
    const clip = makeSync(name, how);
    for (const noise of [[], ['--noise', '80']]) {
      const out = path.join(dir, `${name.replace('.', '-')}${noise.length ? '-noise' : ''}.mp4`);
      run([clip, ...noise, '-o', out, '--quiet']);
      const off = offBy(out);
      if (Math.abs(off) > 0.06) wrong.push(`${name}${noise.length ? ' --noise' : ''}: ${off.toFixed(3)}s`);
    }
  }
  assert.deepEqual(wrong, []);
});

test('music comes in at the top of a video whose sound starts late', { skip: noTools }, () => {
  const clip = makeSync('late-music.mp4', { lateSound: 2 });
  const bed = makeMusic('late-bed.mp3', 10);
  const out = path.join(dir, 'late-music-out.mp4');
  run([clip, '--music', bed, '--no-duck', '-o', out, '--quiet']);
  const r = spawnSync(FFMPEG, ['-hide_banner', '-nostats', '-i', out, '-af', 'aresample=48000:async=1:first_pts=0,atrim=0.3:1.3,astats', '-f', 'null', '-'], { encoding: 'utf8' });
  const level = Number((/RMS level dB: (-?[\d.]+)/.exec(r.stderr) || [0, -200])[1]);
  assert.ok(level > -40, 'no music in the first second');
});

test('quiet music before the first word stays quiet, and a voice from the top is worked on as before', { skip: noTools }, () => {
  const bed = makeMusic('intro-bed.mp3', 20);
  const level = (file, from, to) => Number(/RMS level dB: (-?[\d.]+)/.exec(
    spawnSync(FFMPEG, ['-hide_banner', '-nostats', '-i', file, '-af', `atrim=${from}:${to},astats`, '-f', 'null', '-'], { encoding: 'utf8' }).stderr)[1]);
  const made = (start) => {
    const talk = syllables(-18, 180, `gte(t,${start})*lt(t,16)`);
    const out = path.join(dir, `intro-${start}.m4a`);
    run([makeStereo(`intro-${start}.wav`, talk, talk, 20), '--no-enhance', '--music', bed, '--music-volume', '5', '-o', out, '--quiet']);
    return out;
  };
  const late = made(6);
  const [music, voice] = [level(late, 1, 5), level(late, 9, 15)];
  assert.ok(music < voice - 8, `the music plays at ${music} dB, the voice at ${voice}`);
  assert.ok(Math.abs(level(late, 6.2, 8) - voice) < 3, 'the first words are as loud as the rest');
  assert.ok(Math.abs(level(made(0), 1, 5) - voice) < 3);
});

/* --- notes, stopping, switches, names ------------------------------------ */

test('several files without --json still say their notes, and a dry run shows each command', { skip: noTools }, () => {
  const a = makeStereo('left-a.wav', syllables(-18, 180, 'lt(mod(t,4),3)'), '0', 6);
  const b = makeStereo('left-b.wav', syllables(-18, 200, 'lt(mod(t,4),3)'), '0', 6);
  const real = spawnSync(process.execPath, [CLI, a, b], { encoding: 'utf8' });
  assert.equal(real.stderr.match(/Note: The sound is only on the left channel/g).length, 2, real.stderr);
  const dry = spawnSync(process.execPath, [CLI, a, b, '--dry-run'], { encoding: 'utf8' });
  assert.equal(dry.stderr.match(/Note: The sound is only on the left/g).length, 2);
  assert.equal(dry.stdout.match(/^Command$/gm).length, 2, dry.stdout);
  assert.equal(spawnSync(process.execPath, [CLI, a, b, '--quiet', '--dry-run'], { encoding: 'utf8' }).stderr, '');
});

test('stopping a batch says what was saved, and counts it', { skip: noTools || (process.platform === 'win32' && 'no POSIX signals') }, async () => {
  const folder = path.join(dir, 'Half');
  fs.mkdirSync(folder);
  ff('-f', 'lavfi', '-i', 'sine=frequency=300:duration=1', path.join(folder, 'a.wav'));
  fs.copyFileSync(makeClip('half-long.mp4', 120), path.join(folder, 'b.mp4'));
  const child = spawn(process.execPath, [CLI, folder, '--json', '--format', 'm4a'], { stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  child.stdout.on('data', (c) => { if (!out) child.kill('SIGINT'); out += c; });
  assert.equal(await new Promise((r) => child.on('close', r)), 130);
  const all = lines(out);
  assert.equal(all.find((l) => l.type === 'error').message, `Stopped. 1 file was saved in ${folder} (sound).`);
  assert.equal(all[all.length - 1].results, 1);
  assert.deepEqual(fs.readdirSync(`${folder} (sound)`), ['a-sound.m4a']);
});

test('stopping while a file is being measured ends the program that measures it', { skip: noTools || (process.platform === 'win32' && 'no pgrep') }, async () => {
  const long = path.join(dir, 'hours.wav');
  ff('-f', 'lavfi', '-i', 'anoisesrc=d=7200:r=8000:a=0.1', long);
  const child = spawn(process.execPath, [CLI, long], { stdio: ['ignore', 'ignore', 'pipe'] });
  let said = '';
  child.stderr.on('data', (c) => { said += c; });
  const measuring = () => spawnSync('pgrep', ['-P', String(child.pid), 'ffmpeg'], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).map(Number);
  let pids = [];
  const deadline = Date.now() + 20000;
  while (!pids.length && Date.now() < deadline) pids = measuring();
  assert.ok(pids.length, 'never saw it measuring');
  child.kill('SIGTERM');
  assert.equal(await new Promise((r) => child.on('close', r)), 143);
  await new Promise((r) => setTimeout(r, 300));
  const alive = pids.filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });
  for (const pid of alive) process.kill(pid, 'SIGKILL');
  assert.deepEqual(alive, [], 'its ffmpeg was still running');
  assert.match(said, /Stopped\. Nothing was written\./);
  fs.rmSync(long);
});

test('a switch written =false is off, and beats the job file', { skip: noTools }, () => {
  const clip = makeClip('switches.mp4', 2);
  const off = graphOf([clip, '--noise', '80']);
  assert.equal(graphOf([clip, '--no-voice=false']), graphOf([clip]));
  assert.equal(graphOf([clip, '--no-repair=false']), graphOf([clip]));
  assert.equal(graphOf([clip, '--no-normalise=false']), graphOf([clip]));
  assert.equal(graphOf([clip, '--no-duck=false']), graphOf([clip]), 'and asks for no music');
  assert.equal(graphOf([clip, '--noise', '80', '--no-enhance=false']), off);
  assert.equal(dryResult([clip, '--lossless=false']).lossless, false);

  const job = path.join(dir, 'switches.json');
  const bed = makeMusic('switches.mp3');
  fs.writeFileSync(job, JSON.stringify({ voice: { enabled: false }, repairChannels: false, normalise: false, music: { path: bed, duck: false } }));
  const made = graphOf([clip, '--job', job, '--no-voice=false', '--no-repair=false', '--no-normalise=false', '--no-duck=false', '--no-enhance=false']);
  for (const part of [/acompressor/, /pan=/, /loudnorm/, /sidechaincompress/, /arnndn|highpass/]) assert.match(made, part);

  const real = path.join(dir, 'really.mp4');
  run([clip, '--dry-run=false', '--quiet=false', '--json=false', '--help=false', '--version=false', '--describe=false', '--beside=false', '-o', real]);
  assert.ok(fs.existsSync(real), '--dry-run=false writes');
  assert.match(refuses([clip, '--dry-run=maybe'], 'maybe'), /is a switch/);
});

test('times in a job file may be written mm:ss', { skip: noTools }, () => {
  const clip = makeClip('times.mp4', 8);
  const job = path.join(dir, 'times.json');
  const bed = makeMusic('times.mp3');
  fs.writeFileSync(job, JSON.stringify({ music: { path: bed, startAt: '0:05', offset: '0:01', fadeIn: '0:01', fadeOut: '00:02' } }));
  const made = graphOf([clip, '--job', job]);
  assert.match(made, /adelay=5000\|5000/);
  assert.match(made, /atrim=start=1\.000/);
  assert.match(made, /afade=t=in:d=1\.00,afade=t=out:st=1\.00:d=2\.00/);
  fs.writeFileSync(job, JSON.stringify({ music: { path: bed, startAt: '0:xx' } }));
  assert.match(refuses([clip, '--job', job], 'not a time'), /startAt.*not a time/);
});

test('a relative name with a colon is read as a file, not an address', { skip: noTools || (process.platform === 'win32' && 'no colons in names') }, () => {
  ff('-f', 'lavfi', '-i', 'sine=frequency=300:duration=2', path.join(dir, 'take:1.wav'));
  ff('-f', 'lavfi', '-i', 'sine=frequency=500:duration=2', path.join(dir, 'bed:2.wav'));
  const out = run(['take:1.wav', '--music', 'bed:2.wav', '--quiet'], { cwd: dir }).trim();
  assert.equal(out, path.join(fs.realpathSync(dir), 'take:1-sound.m4a'));
});

test('a folder run says how many files it passed over as its own results', { skip: noTools }, () => {
  const folder = path.join(dir, 'Mine');
  fs.mkdirSync(path.join(folder, 'x (sound)'), { recursive: true });
  for (const name of ['a.wav', 'mysong-sound.wav', path.join('x (sound)', 'b.wav')]) {
    ff('-f', 'lavfi', '-i', 'sine=frequency=300:duration=1', path.join(folder, name));
  }
  const all = lines(run([folder, '--dry-run', '--json']));
  const skips = all.filter((l) => l.type === 'skip');
  assert.deepEqual(skips.map((l) => path.basename(l.input)).sort(), ['b.wav', 'mysong-sound.wav']);
  assert.equal(skips[0].reason, 'own-result');
  assert.equal(all[all.length - 1].skipped, 2);
  const text = spawnSync(process.execPath, [CLI, folder, '--dry-run'], { encoding: 'utf8' });
  assert.equal(text.stderr.match(/Passed over 2 files/g).length, 1, text.stderr);
  fs.rmSync(path.join(folder, 'a.wav'));
  assert.match(refuses([folder], 'only its own'), /no videos or sound files.*Passed over 2 files/);
});

test('a folder is searched for camcorder and phone videos too', { skip: noTools }, () => {
  const folder = path.join(dir, 'Camera');
  fs.mkdirSync(folder);
  for (const name of ['a.mts', 'b.m2ts', 'c.ts', 'd.3gp']) {
    ff('-f', 'lavfi', '-i', 'color=size=176x144:rate=25:duration=1', '-f', 'lavfi', '-i', 'sine=duration=1:sample_rate=48000', '-c:v', 'mpeg4', '-c:a', 'aac', '-shortest', path.join(folder, name));
  }
  fs.writeFileSync(path.join(folder, 'program.ts'), 'export const a = 1;\n');
  const results = lines(run([folder, '--dry-run', '--json'])).filter((l) => l.type === 'result');
  assert.deepEqual(results.map((l) => path.basename(l.input)), ['a.mts', 'b.m2ts', 'c.ts', 'd.3gp']);
});
