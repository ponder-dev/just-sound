'use strict';

/*
 * Golden tests for the filter graph.
 *
 *   node test/engine.test.cjs
 *
 * buildProcess is pure, so this needs no ffmpeg, no files and no fixtures. It
 * asserts the exact arguments the app would run, character for character.
 *
 * That exactness is the point. A wrong filter does not throw: it produces a
 * file where the music never gets out of the way, or where a one sided
 * recording stays one sided, or where the level is 6dB under what every
 * platform wants. The only way to catch any of that is to look at what was
 * actually asked of ffmpeg. Everything here is a change somebody has to make
 * on purpose and explain.
 */

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const engine = require('../src/engine.cjs');
const plan = require('../src/plan.js');

// ---------- fixtures ----------

const VIDEO = '/clips/a.mp4';

const measured = (over = {}) => ({
  duration: 60, hasAudio: true, hasVideo: true, channelFix: null,
  hasEnhancer: false, music: null,
  ...over,
});

const job = (over = {}) => ({
  video: VIDEO,
  voice: { enabled: true, enhance: true, ...plan.DEFAULT_VOICE },
  repairChannels: true,
  normalise: true,
  music: null,
  ...over,
});

// The chain most people's voice will actually go through, kept here as one
// name so the tests that are about something else stay readable.
const CHAIN = plan.voiceChain();
const NORM = 'aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo';
// The file's own sound is counted from where the file starts, so late sound
// keeps its place.
const START = 'aresample=async=1:first_pts=0';
const LOUDNORM = 'loudnorm=I=-14:TP=-1.5:LRA=11';
const DUCK = 'sidechaincompress=threshold=0.02:ratio=8:attack=20:release=400:makeup=1';

/** The filter graph, split back into its stages so a failure reads. */
const graph = (built) => built.filter.split(';');

function argAfter(built, flag) {
  return built.args[built.args.indexOf(flag) + 1];
}

// ---------- the whole command, once ----------

test('one video, nothing else asked for, is the whole command', () => {
  const built = engine.buildProcess(job(), measured());

  assert.deepEqual(built.args, [
    '-hide_banner', '-nostats', '-progress', 'pipe:1', '-y',
    '-i', VIDEO,
    '-filter_complex', [
      `[0:a]${START},${CHAIN},${NORM}[voice]`,
      `[voice]${LOUDNORM},aresample=48000[aout]`,
    ].join(';'),
    '-map', '0:v:0', '-map', '[aout]',
    // The picture is copied. This app has no opinion about it, and
    // re-encoding would throw quality away for nothing.
    '-c:v', 'copy',
    '-c:a', 'aac', '-b:a', '192k',
    '-movflags', '+faststart',
  ]);
  assert.equal(built.durationSec, 60);
});

test('the picture is never re-encoded, whatever else is going on', () => {
  const cases = [
    job(),
    job({ normalise: false }),
    job({ music: { path: '/m/bed.mp3' } }),
    job({ voice: { enabled: false } }),
  ];
  for (const j of cases) {
    const built = engine.buildProcess(j, measured());
    assert.equal(argAfter(built, '-c:v'), 'copy');
    assert.equal(built.args.includes('libx264'), false);
  }
});

// ---------- the voice chain ----------

test('the voice chain runs at whatever the sliders say', () => {
  const loud = engine.buildProcess(
    job({ voice: { clarity: 100, evenness: 100, warmth: 100 } }),
    measured()
  );
  assert.equal(graph(loud)[0],
    `[0:a]${START},highpass=f=85,equalizer=f=160:t=q:w=1.1:g=3.50,` +
    'equalizer=f=300:t=q:w=1.2:g=-3.50,equalizer=f=3200:t=q:w=1.5:g=4.50,' +
    'deesser=i=0.60,acompressor=threshold=-26.0dB:ratio=5.50:attack=15:release=250:makeup=3.00,' +
    `alimiter=limit=0.95:level=0,${NORM}[voice]`);

  const bare = engine.buildProcess(
    job({ voice: { clarity: 0, evenness: 0, warmth: 0 } }),
    measured()
  );
  assert.equal(graph(bare)[0], `[0:a]${START},highpass=f=85,alimiter=limit=0.95:level=0,${NORM}[voice]`);
});

test('the voice chain turned off leaves the sound alone', () => {
  const built = engine.buildProcess(job({ voice: { enabled: false } }), measured());

  // Not a chain set to neutral values: no chain at all. The only thing left is
  // the rate and layout every mix downstream depends on.
  assert.equal(graph(built)[0], `[0:a]${START},${NORM}[voice]`);
  assert.equal(built.filter.includes('highpass'), false);
  assert.equal(built.filter.includes('alimiter'), false);
});

test('turning the chain off still repairs a one sided recording', () => {
  // The two are different kinds of thing. One is a taste, the other is a fault
  // in the file, and somebody who wants their sound left alone still does not
  // want half of it missing.
  const built = engine.buildProcess(
    job({ voice: { enabled: false } }),
    measured({ channelFix: 'left' })
  );
  assert.equal(graph(built)[0], `[0:a]${START},pan=stereo|c0=c0|c1=c0,${NORM}[voice]`);
});

// ---------- one sided recordings ----------

test('a mic recorded to one side only is promoted to both', () => {
  for (const [fix, pan] of [['left', 'c0=c0|c1=c0'], ['right', 'c0=c1|c1=c1']]) {
    const built = engine.buildProcess(job(), measured({ channelFix: fix }));
    // Before anything else touches the sound, because it is repairing the
    // recording rather than treating it.
    assert.equal(graph(built)[0], `[0:a]${START},pan=stereo|${pan},${CHAIN},${NORM}[voice]`, fix);
  }
});

test('a recording with both sides live is left as it is', () => {
  const built = engine.buildProcess(job(), measured({ channelFix: null }));
  assert.equal(built.filter.includes('pan=stereo'), false);
  assert.equal(graph(built)[0], `[0:a]${START},${CHAIN},${NORM}[voice]`);
});

test('the repair can be turned off', () => {
  const built = engine.buildProcess(
    job({ repairChannels: false }),
    measured({ channelFix: 'left' })
  );
  assert.equal(built.filter.includes('pan=stereo'), false);
});

test('the repair filters are the ones the sibling app uses', () => {
  // Two apps repair this the same way on purpose. If these ever part company,
  // the same video comes out different depending on which one opened it.
  assert.equal(engine.channelFixFilter('left'), 'pan=stereo|c0=c0|c1=c0');
  assert.equal(engine.channelFixFilter('right'), 'pan=stereo|c0=c1|c1=c1');
  assert.equal(engine.channelFixFilter(null), null);
  assert.equal(engine.channelFixFilter('stereo'), null, 'anything else is not a repair');
});

// ---------- loudness ----------

test('loudness is one pass, at the very end, over everything', () => {
  const built = engine.buildProcess(job({ music: { path: '/m/bed.mp3' } }), measured());
  const stages = graph(built);

  assert.equal(stages.filter((s) => s.includes('loudnorm')).length, 1);
  // After the music has been mixed in, not before. Measuring the voice on its
  // own would land the voice on target and the finished file above it.
  assert.equal(stages[stages.length - 1], `[mixed]${LOUDNORM},aresample=48000[aout]`);
  assert.equal(built.args[built.args.lastIndexOf('-map') + 1], '[aout]');
});

test('the loudness line is the one the sibling app uses', () => {
  // -14 LUFS with a -1.5dB true peak ceiling is what the platforms normalise
  // to. Two apps writing it differently would mean two different answers to
  // the same question.
  assert.equal(engine.LOUDNORM, 'loudnorm=I=-14:TP=-1.5:LRA=11');
  assert.equal(engine.buildProcess(job(), measured()).filter.includes(engine.LOUDNORM), true);
});

test('loudness off maps the assembled sound straight out', () => {
  const built = engine.buildProcess(job({ normalise: false }), measured());
  assert.deepEqual(graph(built), [`[0:a]${START},${CHAIN},${NORM}[voice]`]);
  assert.equal(built.args[built.args.lastIndexOf('-map') + 1], '[voice]');
});

test('loudness off with music maps the mix straight out', () => {
  const built = engine.buildProcess(
    job({ normalise: false, music: { path: '/m/bed.mp3' } }),
    measured()
  );
  assert.equal(built.filter.includes('loudnorm'), false);
  assert.equal(built.args[built.args.lastIndexOf('-map') + 1], '[mixed]');
});

// ---------- the music bed ----------

test('a plain music bed sits under the voice and ducks', () => {
  const built = engine.buildProcess(job({ music: { path: '/m/bed.mp3' } }), measured());

  assert.deepEqual(graph(built), [
    `[0:a]${START},${CHAIN},${NORM}[voice]`,
    `[1:a]${NORM},atrim=start=0.000:end=60.000,asetpts=PTS-STARTPTS,` +
    'volume=0.300,apad=whole_dur=60.000[bed]',
    '[voice]asplit[vmix][vkey]',
    `[bed][vkey]${DUCK}[ducked]`,
    '[vmix][ducked]amix=inputs=2:duration=first:normalize=0[mixed]',
    `[mixed]${LOUDNORM},aresample=48000[aout]`,
  ]);
  assert.deepEqual(built.args.filter((a, i, all) => all[i - 1] === '-i'), [VIDEO, '/m/bed.mp3']);
});

test('the sidechain splits the voice bus rather than reusing one label', () => {
  const built = engine.buildProcess(job({ music: { path: '/m/bed.mp3' } }), measured());
  const stages = graph(built);

  /*
   * The fiddliest part of the whole graph, so it is asserted piece by piece
   * rather than only as a golden string.
   *
   * A filter output in ffmpeg can be consumed exactly once, and the voice is
   * needed twice: as the thing mixed into the result, and as the thing the
   * compressor listens to. Hence asplit. Feed one label into both and ffmpeg
   * refuses the graph; feed the compressor's own output back into the mix and
   * the voice arrives squashed by itself.
   */
  assert.equal(stages[2], '[voice]asplit[vmix][vkey]');

  // The key is the second input, because sidechaincompress turns its first
  // input down according to its second. The other way round would duck the
  // voice under the music, which is the same graph and the opposite result.
  assert.equal(stages[3], `[bed][vkey]${DUCK}[ducked]`);

  // And the voice is the first input to the mix, because duration=first takes
  // the length of the result from that one.
  assert.equal(stages[4], '[vmix][ducked]amix=inputs=2:duration=first:normalize=0[mixed]');

  // Each half of the split is used once and only once.
  assert.equal((built.filter.match(/\[vmix\]/g) || []).length, 2);
  assert.equal((built.filter.match(/\[vkey\]/g) || []).length, 2);
  // And the unsplit voice is never fed to two places at once.
  assert.equal((built.filter.match(/\[voice\]/g) || []).length, 2);
});

test('ducking turned off mixes the two together untouched', () => {
  const built = engine.buildProcess(
    job({ music: { path: '/m/bed.mp3', duck: false } }),
    measured()
  );

  assert.deepEqual(graph(built), [
    `[0:a]${START},${CHAIN},${NORM}[voice]`,
    `[1:a]${NORM},atrim=start=0.000:end=60.000,asetpts=PTS-STARTPTS,` +
    'volume=0.300,apad=whole_dur=60.000[bed]',
    '[voice][bed]amix=inputs=2:duration=first:normalize=0[mixed]',
    `[mixed]${LOUDNORM},aresample=48000[aout]`,
  ]);
  assert.equal(built.filter.includes('asplit'), false);
  assert.equal(built.filter.includes('sidechaincompress'), false);
});

test('normalize=0 on the mix, always', () => {
  // Left to itself amix divides by the number of inputs, which would halve the
  // voice the moment somebody added a music bed.
  for (const duck of [true, false]) {
    const built = engine.buildProcess(job({ music: { path: '/m/bed.mp3', duck } }), measured());
    assert.match(built.filter, /amix=inputs=2:duration=first:normalize=0/, String(duck));
  }
});

test('an offset into the music picks up further into the file', () => {
  const built = engine.buildProcess(
    job({ music: { path: '/m/bed.mp3', offset: 30 } }),
    measured({ duration: 60 })
  );
  // Thirty seconds in, for the sixty seconds the video runs.
  assert.equal(graph(built)[1],
    `[1:a]${NORM},atrim=start=30.000:end=90.000,asetpts=PTS-STARTPTS,` +
    'volume=0.300,apad=whole_dur=60.000[bed]');
});

test('a bed that comes in late is delayed, and one that does not is not', () => {
  const late = engine.buildProcess(
    job({ music: { path: '/m/bed.mp3', startAt: 5 } }),
    measured({ duration: 60 })
  );
  // Delayed by five seconds, so it only plays for the remaining fifty five,
  // and still padded out to the full length of the video.
  assert.equal(graph(late)[1],
    `[1:a]${NORM},atrim=start=0.000:end=55.000,asetpts=PTS-STARTPTS,` +
    'volume=0.300,adelay=5000|5000,apad=whole_dur=60.000[bed]');

  const top = engine.buildProcess(job({ music: { path: '/m/bed.mp3' } }), measured());
  assert.equal(top.filter.includes('adelay'), false, 'no delay of zero written out');
});

test('fades are timed from the start of the bed, not the start of the video', () => {
  const built = engine.buildProcess(
    job({ music: { path: '/m/bed.mp3', startAt: 5, offset: 12, fadeIn: 2, fadeOut: 3 } }),
    measured({ duration: 60 })
  );
  // asetpts has already put the trimmed section at zero, so the fade out is
  // measured against the fifty five seconds the bed plays for, not the sixty
  // the video runs for.
  assert.equal(graph(built)[1],
    `[1:a]${NORM},atrim=start=12.000:end=67.000,asetpts=PTS-STARTPTS,` +
    'volume=0.300,afade=t=in:d=2.00,afade=t=out:st=52.00:d=3.00,' +
    'adelay=5000|5000,apad=whole_dur=60.000[bed]');
});

test('the fade out lands on the end of a bed shorter than the window', () => {
  // Ten seconds of music under a minute of video, starting at the top: the
  // file ends at 10s, so a fade timed against the 60s window would never run.
  const built = engine.buildProcess(
    job({ music: { path: '/m/bed.mp3', fadeOut: 3 } }),
    measured({ duration: 60, music: { duration: 10, hasAudio: true } })
  );
  assert.match(graph(built)[1], /afade=t=out:st=7\.00:d=3\.00/);
  // An offset eats into what is left: 10 - 4 = 6s remain.
  const off = engine.buildProcess(
    job({ music: { path: '/m/bed.mp3', offset: 4, startAt: 2, fadeOut: 3 } }),
    measured({ duration: 60, music: { duration: 10, hasAudio: true } })
  );
  assert.match(graph(off)[1], /afade=t=out:st=3\.00:d=3\.00/);
  // A long bed still fades at the end of the video.
  const long = engine.buildProcess(
    job({ music: { path: '/m/bed.mp3', fadeOut: 3 } }),
    measured({ duration: 60, music: { duration: 300, hasAudio: true } })
  );
  assert.match(graph(long)[1], /afade=t=out:st=57\.00:d=3\.00/);
});

test('the fade out is clamped for a fade longer than the bed, an offset past its end, and a short window', () => {
  const at = (musicOver, mdur, over = {}) => graph(engine.buildProcess(
    job({ music: { path: '/m/bed.mp3', ...musicOver } }),
    measured({ duration: 60, music: { duration: mdur, hasAudio: true }, ...over })
  ))[1];
  // A fade longer than the bed is cut to the bed and starts at zero.
  assert.match(at({ fadeOut: 40 }, 10), /afade=t=out:st=0\.00:d=10\.00/);
  // An offset at or past the end of the music leaves the floor, never a negative start.
  for (const offset of [10, 25]) {
    const g = at({ fadeOut: 3, offset }, 10);
    assert.match(g, /afade=t=out:st=0\.00:d=0\.10/, `offset ${offset}`);
    assert.doesNotMatch(g, /st=-|d=-/);
  }
  // Music with no known length falls back to the window.
  assert.match(at({ fadeOut: 3 }, 0), /afade=t=out:st=57\.00:d=3\.00/);
  // A start-at that shrinks the window below the file.
  assert.match(at({ fadeOut: 3, startAt: 45 }, 300), /afade=t=out:st=12\.00:d=3\.00/);
  assert.match(at({ fadeOut: 40, startAt: 45, offset: 10 }, 30), /afade=t=out:st=0\.00:d=15\.00/);
});

test('the bed is as long as its sound, not its container', {
  skip: process.platform === 'win32',
}, async () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'js-dur-'));
  try {
    // A stand in for ffprobe: a container of 60s whose audio stream ends at 40s.
    const stub = path.join(dir, 'ffprobe');
    const body = JSON.stringify({ format: { format_name: 'mp3', duration: '60.0' }, streams: [{ codec_type: 'audio', codec_name: 'mp3', sample_rate: '44100', duration: '40.0', index: 0 }] });
    fs.writeFileSync(stub, `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(body)});\n`, { mode: 0o755 });
    const file = path.join(dir, 'a.mp3');
    fs.writeFileSync(file, 'x');
    const m = await engine.probe(stub, { video: file, voice: {}, music: { path: file }, output: {} });
    assert.equal(m.music.duration, 40);
    const g = graph(engine.buildProcess(job({ music: { path: file, fadeOut: 5 } }), { ...measured({ duration: 90 }), music: m.music }))[1];
    assert.match(g, /afade=t=out:st=35\.00:d=5\.00/);
    // An audio stream that says nothing leaves the container's word.
    const bare = JSON.stringify({ format: { format_name: 'mp3', duration: '60.0' }, streams: [{ codec_type: 'audio', codec_name: 'mp3', index: 0 }] });
    fs.writeFileSync(stub, `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(bare)});\n`, { mode: 0o755 });
    const m2 = await engine.probe(stub, { video: file, voice: {}, music: { path: file }, output: {} });
    assert.equal(m2.music.duration, 60);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the music level is pulled back into range rather than obeyed', () => {
  for (const [asked, written] of [[0.5, '0.500'], [4, '1.000'], [-1, '0.000'], ['x', '0.000']]) {
    const built = engine.buildProcess(
      job({ music: { path: '/m/bed.mp3', volume: asked } }),
      measured()
    );
    assert.match(graph(built)[1], new RegExp(`volume=${written}`), String(asked));
  }
});

test('a music path with spaces and an apostrophe is handed over as an argument', () => {
  const awkward = "/music/tracks/it's a bed (final).mp3";
  const built = engine.buildProcess(job({ music: { path: awkward } }), measured());

  /*
   * The path goes in as an -i argument, which is why nothing here escapes it.
   * spawn passes an argument array straight to the operating system, so there
   * is no shell to reinterpret a quote or a space. The rule that keeps that
   * true is that a path must never end up inside the filter graph, where lavfi
   * would parse it twice over and eat the apostrophe.
   */
  assert.equal(built.args[built.args.indexOf('-i', built.args.indexOf('-i') + 1) + 1], awkward);
  assert.equal(built.filter.includes(awkward), false, 'and it is nowhere in the filter graph');
  assert.equal(built.filter.includes("'"), false, 'in fact no path characters at all');
  // The graph refers to it only by input number.
  assert.match(built.filter, /^\[0:a\].*;\[1:a\]/);
});

test('a video with no sound of its own can still have music put under it', () => {
  const built = engine.buildProcess(
    job({ music: { path: '/m/bed.mp3', duck: false } }),
    measured({ hasAudio: false })
  );
  // The bed still has to be mixed against something, and silence of the right
  // length is that thing.
  assert.equal(graph(built)[0], 'anullsrc=r=48000:cl=stereo,atrim=0:60.000[voice]');
  assert.equal(built.filter.includes('[0:a]'), false);
});

test('a file with no picture comes out as sound alone', () => {
  const built = engine.buildProcess(job(), measured({ hasVideo: false }));
  assert.equal(built.args.includes('0:v:0'), false);
  assert.equal(built.args.includes('-vn'), true);
  assert.equal(built.args.includes('-c:v'), false);
});

// ---------- the extra cleanup pass, which is optional ----------

test('without the cleanup pass the graph is ffmpeg and nothing else', () => {
  const built = engine.buildProcess(job(), measured(), { enhancedAudio: null });

  // This is the claim the whole optional dependency rests on: every feature
  // works with one -i and one filter graph.
  assert.deepEqual(built.args.filter((a, i, all) => all[i - 1] === '-i'), [VIDEO]);
  assert.equal(graph(built)[0], `[0:a]${START},${CHAIN},${NORM}[voice]`);
});

// ---------- room noise without the extra program ----------

const MODEL = path.join(__dirname, '..', 'models', 'rnnoise-orig.rnnn');
const noisy = (noise) => job({ voice: { enabled: true, enhance: true, ...plan.DEFAULT_VOICE, noise } });

test('the built-in noise filter comes first in the voice chain at 0, the default and 100, and 0 leaves it out', () => {
  const at = (n) => graph(engine.buildProcess(noisy(n), measured(), { noiseModel: MODEL }))[0];
  assert.equal(at(0), `[0:a]${START},${CHAIN},${NORM}[voice]`);
  assert.equal(at(80), `[0:a]${START},arnndn=m=${plan.filterPath(MODEL)}:mix=0.80,${CHAIN},${NORM}[voice]`);
  assert.equal(at(100), `[0:a]${START},arnndn=m=${plan.filterPath(MODEL)}:mix=1.00,${CHAIN},${NORM}[voice]`);
});

test('without deep-filter the filter is built in; with its cleaned file it is not added twice', () => {
  const none = engine.buildProcess(job({ voice: { ...plan.DEFAULT_JOB.voice, enhance: false } }), measured(), { noiseModel: MODEL });
  assert.equal(none.filter.includes('arnndn'), false, 'box unticked');
  const deep = engine.buildProcess(noisy(80), measured(), { enhancedAudio: '/tmp/w/voice.wav', noiseModel: MODEL });
  assert.equal(deep.filter.includes('arnndn'), false, 'deep-filter did it');
  const off = engine.buildProcess(job({ voice: { enabled: false } }), measured(), { noiseModel: MODEL });
  assert.equal(off.filter.includes('arnndn'), false, 'voice chain off');
});

test('the shipped model is the one the notices name', () => {
  const sha = require('node:crypto').createHash('sha256').update(fs.readFileSync(MODEL)).digest('hex');
  assert.equal(sha, '6b8943dc4a9b6b24425873992a44f29c0577503276456af46a8854774faeb294');
  const notices = fs.readFileSync(path.join(__dirname, '..', 'THIRD-PARTY-NOTICES.md'), 'utf8');
  assert.ok(notices.includes(sha));
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'licenses', 'rnnoise-bsd-3-clause.txt')));
});

// The real bundled ffmpeg loads the shipped model through the escaped path (a
// drive letter's colon on Windows) and takes room noise down. The clip is made
// here, noise and hum only, so it runs on every platform; the loudness step is
// off so it does not lift what is left back up. Skips without the program.
const { execFileSync, spawnSync } = require('node:child_process');
const binaries = require('../src/binaries.cjs');
const where = require('../src/kit/binaries.cjs');
const FFMPEG = where.find('ffmpeg', { root: binaries.ROOT });

test('room noise really drops by at least 8 dB in the real bundled ffmpeg, through the escaped model path', {
  skip: !FFMPEG || !fs.existsSync(MODEL),
}, async () => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'js noise '));
  try {
    const input = path.join(dir, 'in.wav');
    execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'anoisesrc=d=4:c=pink:a=0.06:r=48000:seed=7', '-f', 'lavfi', '-i', 'sine=f=120:d=4:r=48000,volume=0.012',
      '-filter_complex', '[0][1]amix=inputs=2:normalize=0,aformat=channel_layouts=mono', input]);
    const level = (file) => {
      const r = spawnSync(FFMPEG, ['-hide_banner', '-nostats', '-i', file, '-af', 'atrim=0.5:3.5,astats', '-f', 'null', '-'], { encoding: 'utf8' });
      return Number(/RMS level dB: (-?[\d.]+)/.exec(r.stderr)[1]);
    };
    const m = { duration: 4, hasAudio: true, hasVideo: false, channelFix: null, music: null };
    const render = async (enhance, name) => {
      const j = { video: input, voice: { enabled: true, enhance, ...plan.DEFAULT_VOICE }, repairChannels: false, normalise: false, music: null, output: { format: 'm4a' } };
      const out = path.join(dir, name);
      await engine.process({ ffmpeg: FFMPEG, noiseModel: MODEL }, j, m, { out });
      return out;
    };
    const off = level(await render(false, 'off.m4a'));
    const on = level(await render(true, 'on.m4a'));
    assert.ok(off - on >= 8, `room noise ${off} to ${on} dB`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/*
 * The same pink noise and hum, through the room noise engine the app carries
 * (deep-filter in vendor/ffmpeg), and through a deep-filter that cannot run, which
 * must fall back to the built-in filter and say so rather than fail the file.
 */
const DEEP_FILTER = binaries.enhancer();

async function noiseRun(deepFilter) {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'js deep '));
  const input = path.join(dir, 'in.wav');
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', 'anoisesrc=d=4:c=pink:a=0.06:r=48000:seed=7', '-f', 'lavfi', '-i', 'sine=f=120:d=4:r=48000,volume=0.012',
    '-filter_complex', '[0][1]amix=inputs=2:normalize=0,aformat=channel_layouts=mono', input]);
  const level = (file) => {
    const r = spawnSync(FFMPEG, ['-hide_banner', '-nostats', '-i', file, '-af', 'atrim=0.5:3.5,astats', '-f', 'null', '-'], { encoding: 'utf8' });
    return Number(/RMS level dB: (-?[\d.]+)/.exec(r.stderr)[1]);
  };
  const m = { duration: 4, hasAudio: true, hasVideo: false, channelFix: null, music: null };
  const render = (enhance, name, bin) => {
    const j = { video: input, voice: { enabled: true, enhance, ...plan.DEFAULT_VOICE }, repairChannels: false, normalise: false, music: null, output: { format: 'm4a' } };
    return engine.process({ ffmpeg: FFMPEG, deepFilter: bin, noiseModel: MODEL }, j, m, { out: path.join(dir, name) });
  };
  return { dir, level, render, deepFilter };
}

test('the bundled deep-filter takes the room noise down by at least 8 dB and the result says it ran', {
  skip: (!FFMPEG && 'no ffmpeg in vendor/ffmpeg') || (!DEEP_FILTER && 'no deep-filter (npm run fetch-deepfilter)'),
}, async () => {
  const r = await noiseRun(DEEP_FILTER);
  try {
    const off = await r.render(false, 'off.m4a', DEEP_FILTER);
    const on = await r.render(true, 'on.m4a', DEEP_FILTER);
    assert.equal(on.engine, 'deep-filter');
    assert.equal(on.fallback, undefined);
    const drop = r.level(off.path) - r.level(on.path);
    assert.ok(drop >= 8, `room noise down ${drop} dB`);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test('a deep-filter that cannot run falls back to the built-in filter, which still takes the noise out', {
  skip: (!FFMPEG && 'no ffmpeg in vendor/ffmpeg') || (!fs.existsSync(MODEL) && 'no model'),
}, async () => {
  const r = await noiseRun(null);
  // A file that is there but is not a program: present, so it is tried; unrunnable, so it fails.
  const broken = path.join(r.dir, process.platform === 'win32' ? 'deep-filter.exe' : 'deep-filter');
  fs.writeFileSync(broken, 'not a program\n', { mode: 0o644 });
  try {
    const off = await r.render(false, 'off.m4a', broken);
    const on = await r.render(true, 'on.m4a', broken);
    assert.equal(on.engine, 'built-in');
    assert.match(on.fallback, /built-in filter/);
    const drop = r.level(off.path) - r.level(on.path);
    assert.ok(drop >= 8, `room noise down ${drop} dB`);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test('limitSec puts -t on the final run and the voice extract only when it is given', () => {
  const flagged = (args) => args.includes('-t');
  assert.equal(flagged(engine.buildProcess(job(), measured()).args), false);
  assert.equal(flagged(engine.buildVoiceExtract(job(), measured(), '/tmp/w/voice.wav').args), false);

  const p = engine.buildProcess(job(), measured({ duration: 60 }), { limitSec: 10 });
  assert.equal(argAfter(p, '-t'), '10');
  assert.equal(p.durationSec, 10);
  assert.equal(engine.buildProcess(job(), measured({ duration: 6 }), { limitSec: 10 }).durationSec, 6);

  const v = engine.buildVoiceExtract(job(), measured({ duration: 60 }), '/tmp/w/voice.wav', { limitSec: 10 });
  assert.ok(v.args.indexOf('-t') < v.args.indexOf('-i'), 'an input side limit');
  assert.equal(v.args[v.args.indexOf('-t') + 1], '10');
  assert.equal(v.durationSec, 10);
  // The whole file's measurements still shape the graph.
  assert.equal(p.filter, engine.buildProcess(job(), measured({ duration: 60 })).filter);
});

async function previewClip(seconds) {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'js limit '));
  const input = path.join(dir, 'in.wav');
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `anoisesrc=d=${seconds}:c=pink:a=0.06:r=48000:seed=7`, '-f', 'lavfi', '-i', `sine=f=120:d=${seconds}:r=48000,volume=0.012`,
    '-filter_complex', '[0][1]amix=inputs=2:normalize=0,aformat=channel_layouts=mono', input]);
  const j = { video: input, voice: { enabled: true, enhance: true, ...plan.DEFAULT_VOICE }, repairChannels: false, normalise: true, music: null, output: { format: 'm4a' } };
  const m = { duration: seconds, hasAudio: true, hasVideo: false, channelFix: null, music: null };
  return { dir, j, m };
}

const FFPROBE = where.find('ffprobe', { root: binaries.ROOT });

test('limitSec 10 on a 30 second clip writes about 10 seconds, with room noise taken out by deep-filter', {
  skip: (!FFMPEG && 'no ffmpeg') || (!FFPROBE && 'no ffprobe') || (!DEEP_FILTER && 'no deep-filter'),
}, async () => {
  const { dir, j, m } = await previewClip(30);
  try {
    const r = await engine.process({ ffmpeg: FFMPEG, deepFilter: DEEP_FILTER, noiseModel: MODEL }, j, m, { out: path.join(dir, 'p.m4a'), limitSec: 10 });
    assert.equal(r.engine, 'deep-filter');
    const len = Number(execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', r.path], { encoding: 'utf8' }).trim());
    assert.ok(len > 9.5 && len < 10.6, `length ${len}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a cancelled preview leaves no file and no work folder', {
  skip: (!FFMPEG && 'no ffmpeg') || (!DEEP_FILTER && 'no deep-filter'),
}, async () => {
  const os = require('node:os');
  const { dir, j, m } = await previewClip(30);
  const mine = () => fs.readdirSync(os.tmpdir()).filter((n) => /^justsound-/.test(n));
  const before = new Set(mine());
  const ctl = engine.control();
  const out = path.join(dir, 'p.m4a');
  try {
    await assert.rejects(
      engine.process({ ffmpeg: FFMPEG, deepFilter: DEEP_FILTER, noiseModel: MODEL }, j, m, { out, ctl, limitSec: 10 }, () => ctl.cancel()),
      (err) => err.cancelled === true);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['in.wav'], 'no output and no part file');
    assert.deepEqual(mine().filter((n) => !before.has(n)), [], 'no work folder left');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a cancel during the measuring ends the program that measures, and is a cancel', {
  skip: !FFMPEG,
}, async () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'js measure '));
  try {
    const file = path.join(dir, 'a.wav');
    require('node:child_process').execFileSync(FFMPEG, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=r=8000:d=5', '-ac', '2', file]);
    const j = { video: file, voice: {}, music: null, output: {} };
    const bins = { ffmpeg: FFMPEG, ffprobe: FFPROBE };
    assert.equal((await engine.probe(bins, j, engine.control())).hasAudio, true, 'a handle nobody cancels changes nothing');
    // Once while the file is looked at, once while its sound is measured.
    for (const bin of [FFPROBE, FFMPEG]) {
      const ctl = engine.control();
      let ended = null;
      const probing = engine.probe(bins, j, ctl);
      const watch = (async () => {
        while (!ctl.child || ctl.child.spawnfile !== bin) await new Promise((r) => setImmediate(r));
        ctl.child.once('exit', (code, signal) => { ended = signal; });
        ctl.cancel();
      })();
      await assert.rejects(probing, (err) => err.cancelled === true);
      await watch;
      assert.equal(ended, 'SIGTERM', `${path.basename(bin)} was ended, not waited for`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a cancelled run is still cancelled, not caught by the fallback', async () => {
  const ctl = engine.control();
  ctl.cancelled = true;
  const j = { video: '/clips/a.wav', voice: { enabled: true, enhance: true, ...plan.DEFAULT_VOICE }, repairChannels: false, normalise: false, music: null, output: { format: 'm4a' } };
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'js cancel '));
  try {
    await assert.rejects(
      engine.process({ ffmpeg: '/nowhere/ffmpeg', deepFilter: 'deep-filter', noiseModel: MODEL }, j,
        { duration: 4, hasAudio: true, hasVideo: false, channelFix: null, music: null }, { out: path.join(dir, 'out.m4a'), ctl }),
      (err) => err.cancelled === true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('with the cleanup pass the cleaned file becomes a second input', () => {
  const built = engine.buildProcess(job(), measured(), { enhancedAudio: '/tmp/work/voice.wav' });

  assert.deepEqual(built.args.filter((a, i, all) => all[i - 1] === '-i'),
    [VIDEO, '/tmp/work/voice.wav']);
  assert.equal(graph(built)[0], `[1:a]asetpts=PTS-STARTPTS,${CHAIN},${NORM}[voice]`);
  assert.equal(built.filter.includes('[0:a]'), false, 'the original sound is not used as well');
});

test('the cleaned file is not repaired twice over', () => {
  // The repair happens on the way into the cleanup pass, so that the model is
  // not handed a dead channel to spend its budget on. Doing it again here
  // would be harmless but says the two halves disagree about who owns it.
  const built = engine.buildProcess(
    job(), measured({ channelFix: 'left' }), { enhancedAudio: '/tmp/work/voice.wav' }
  );
  assert.equal(built.filter.includes('pan=stereo'), false);

  // And the extract really does carry it.
  const extract = engine.buildVoiceExtract(job(), measured({ channelFix: 'left' }), '/tmp/work/voice.wav');
  assert.equal(extract.args.includes('-af'), true);
  assert.equal(extract.args[extract.args.indexOf('-af') + 1], `${START},pan=stereo|c0=c0|c1=c0`);
});

test('the cleanup pass changes nothing else about the graph', () => {
  const without = engine.buildProcess(job({ music: { path: '/m/bed.mp3' } }), measured());
  const with_ = engine.buildProcess(job({ music: { path: '/m/bed.mp3' } }), measured(),
    { enhancedAudio: '/tmp/work/voice.wav' });

  // Everything from the voice bus onwards is identical, apart from the music
  // moving up an input number because a second file was added before it.
  assert.deepEqual(graph(with_).slice(2), graph(without).slice(2));
  assert.equal(graph(with_)[1], graph(without)[1].replace('[1:a]', '[2:a]'));
});

test('the voice is extracted in the one shape the cleanup pass reads', () => {
  const built = engine.buildVoiceExtract(job(), measured(), '/tmp/work/voice.wav');

  assert.deepEqual(built.args, [
    '-hide_banner', '-nostats', '-progress', 'pipe:1', '-y',
    '-i', VIDEO,
    // -map 0:a:0 rather than letting ffmpeg choose, so a second ambient track
    // cannot change which voice gets cleaned up.
    '-vn', '-map', '0:a:0',
    '-af', START,
    '-ar', '48000', '-ac', '2',
    '-c:a', 'pcm_s16le', '-f', 'wav',
    '/tmp/work/voice.wav',
    // The picture, copied to nowhere, so a .ts is timed from where it starts.
    '-map', '0:V:0', '-c', 'copy', '-f', 'null', '-',
  ]);
  assert.equal(built.durationSec, 60);
});

test('the cleanup pass is reported absent rather than assumed present', () => {
  assert.equal(engine.hasEnhancer(null), false);
  assert.equal(engine.hasEnhancer(''), false);
  assert.equal(engine.hasEnhancer(undefined), false);
  assert.equal(engine.hasEnhancer(7), false);
  assert.equal(engine.hasEnhancer('/nowhere/deep-filter'), false, 'a path that means a path');
  assert.equal(engine.hasEnhancer(__filename), true, 'and one that is really there');
  // A bare name is left to spawn to resolve, since there is no cheap way to
  // search PATH here and being wrong that way only costs a clear error later.
  assert.equal(engine.hasEnhancer('deep-filter'), true);
});

test('asking to enhance with nothing installed simply does not enhance', async () => {
  // No spawn happens, nothing is thrown, and null is the answer that lets the
  // rest of the run carry on unchanged.
  assert.equal(await engine.enhance({}, job(), measured()), null);
  assert.equal(await engine.enhance({ deepFilter: '/nowhere/deep-filter' }, job(), measured()), null);
});

test('the noise setting is the only thing the cleanup pass is told', () => {
  // Everything else about the job is ffmpeg's business. The pass gets one
  // number, which is what keeps it swappable and keeps it optional.
  assert.equal(plan.attenuationDb(80), 81);
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'engine.cjs'), 'utf8');
  assert.match(source, /\['-a', String\(db\), '-o', cleanDir, raw\]/);
});

// ---------- refusals ----------

test('a job with no video is refused rather than half built', () => {
  assert.throws(() => engine.buildProcess({}, measured()), /no video to work on/i);
  assert.throws(() => engine.buildVoiceExtract({}, measured(), '/tmp/x.wav'), /no video to listen to/i);
  assert.throws(() => engine.buildVoiceExtract(job(), measured(), null), /Nowhere to put/i);
});

test('a video with no sound and no music is refused', () => {
  assert.throws(() => engine.buildProcess(job(), measured({ hasAudio: false })),
    /no sound in this video/i);
});

test('music with no file behind it is refused', () => {
  assert.throws(() => engine.buildProcess(job({ music: { volume: 0.5 } }), measured()),
    /No music file/i);
});

test('music over a video nobody has measured is refused', () => {
  // The bed is trimmed and padded to the length of the video, so guessing here
  // would produce a bed that stops early or runs on past the picture.
  assert.throws(
    () => engine.buildProcess(job({ music: { path: '/m/bed.mp3' } }), { hasAudio: true }),
    /not been measured/i);
  // Without music there is nothing to measure against, so it builds fine.
  assert.doesNotThrow(() => engine.buildProcess(job(), { hasAudio: true }));
});

test('the engine will not write over the video it is reading', async () => {
  const m = measured();
  // Checked here as well as in plan.js on purpose. A guarantee enforced in one
  // place stops being enforced the day something calls the engine directly.
  assert.equal(plan.isSafeOutput(VIDEO, [VIDEO]), false);
  await assert.rejects(
    engine.process({ ffmpeg: '/nonexistent/ffmpeg' }, job(), m, { out: VIDEO }),
    /write over one of the files/i);

  // Differing only in case is the same file on macOS and Windows.
  await assert.rejects(
    engine.process({ ffmpeg: '/nonexistent/ffmpeg' }, job(), m, { out: '/CLIPS/A.MP4' }),
    /write over one of the files/i);
});

test('the engine will not write over the music file either', async () => {
  const j = job({ music: { path: "/music/it's a bed.mp3" } });
  await assert.rejects(
    engine.process({ ffmpeg: '/nonexistent/ffmpeg' }, j, measured(), { out: "/music/it's a bed.mp3" }),
    /write over one of the files/i);
  await assert.rejects(
    engine.process({ ffmpeg: '/nonexistent/ffmpeg' }, j, measured(), { out: "/MUSIC/IT'S A BED.MP3" }),
    /write over one of the files/i);
});

test('a run with nowhere to go is refused before anything spawns', async () => {
  await assert.rejects(
    engine.process({ ffmpeg: '/nonexistent/ffmpeg' }, job(), measured(), {}),
    /nowhere to save/i);
});

test('a job that could not run is refused with the reason', async () => {
  await assert.rejects(
    engine.process({ ffmpeg: '/nonexistent/ffmpeg' }, job(), measured({ hasAudio: false }),
      { out: '/clips/out.mp4' }),
    /no sound in this video/i);
});

test('an existing file at the destination is left alone', async () => {
  const here = path.join(__dirname, 'engine.test.cjs');
  await assert.rejects(
    engine.process({ ffmpeg: '/nonexistent/ffmpeg' }, job(), measured(), { out: here }),
    /already a file there/i);
});

// ---------- what this app is, asserted against the source ----------

test('the engine loads as plain CommonJS, with no Electron in it', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'engine.cjs'), 'utf8');
  const required = [...source.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]);

  // Anything driving this has to be able to load it from a plain node process,
  // so the dependency list is short enough to check by eye and worth pinning.
  assert.deepEqual(required.sort(),
    ['./hum.cjs', './plan.js', 'node:child_process', 'node:fs', 'node:os', 'node:path']);
});

test('the run writes beside itself and renames into place', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'engine.cjs'), 'utf8');

  // ffmpeg is never handed the destination directly. An interrupted run has to
  // leave a part file, never a truncated one where a finished file was.
  assert.match(source, /renameSync\(tmp, out\)/);
  assert.match(source, /existsSync\(out\)/);

  // The temp file sits in the destination folder, because rename is only
  // atomic within one filesystem.
  assert.match(source, /path\.join\(dir, `\.justsound-/);

  // And it keeps the destination's extension, because ffmpeg picks the
  // container from the name it is writing to. A temp file always called
  // .part.mp4 would put an mp4 inside a file named .mkv.
  assert.match(source, /path\.extname\(out\)/);
  assert.match(source, /\.part\$\{ext\}/);
});

test('nothing out of scope has crept in', () => {
  const sources = ['engine.cjs', 'plan.js'].map((f) => [
    f, fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8').toLowerCase(),
  ]);

  /*
   * Just Sound makes the sound in a video right. Everything below belongs to a
   * different app, and every one of them arrived in the app this was ported
   * from as a small reasonable addition, until that app did nine things and
   * none of them could be tested.
   */
  const banned = [
    'subtitle', 'caption', 'whisper', 'transcri', 'translat', 'publish',
    'overlay', 'lut3d', 'colorlevels', 'colorchannelmixer', 'signalstats',
    'xfade', 'acrossfade', 'setpts=(pts', 'crop=', 'scale=',
    // The ffmpeg filter, spelled with its arguments. Bare "concat" would catch
    // Array.prototype.concat, which plan.js uses to build a list of paths.
    'concat=n=',
  ];
  for (const [name, text] of sources) {
    for (const word of banned) {
      assert.equal(text.includes(word), false, `"${word}" is not this app's job (${name})`);
    }
  }
});

/* ---------- asking for the sound on its own ---------- */

/*
 * Whether the picture is kept is now two questions with one answer: is there a
 * picture, and was one asked for. The first is a fact about the file and the
 * second is a decision plan.js holds, so these check that the engine consults
 * plan.js rather than working it out again and drifting.
 */

test('an m4a is written without the picture, and without a stream that is not there', () => {
  const built = engine.buildProcess(job({ output: { format: 'm4a' } }), measured());
  assert.ok(!built.args.includes('-c:v'), 'a video codec was named for an audio only file');
  assert.ok(built.args.includes('-vn'), 'the picture was not dropped');
  assert.ok(!built.args.some((a) => a === '0:v:0'), 'the picture was still mapped in');
});

test('the three video formats all keep the picture, and copy rather than encode', () => {
  for (const format of ['mp4', 'mov', 'mkv']) {
    const built = engine.buildProcess(job({ output: { format } }), measured());
    const at = built.args.indexOf('-c:v');
    assert.notEqual(at, -1, `${format} dropped the picture`);
    assert.equal(built.args[at + 1], 'copy', `${format} re-encodes the picture`);
    assert.ok(built.args.includes('0:v:0'), `${format} did not map the picture in`);
  }
});

test('a format nobody recognises still writes a video rather than silently dropping it', () => {
  // plan.isAudioOnly falls back to the default format, which keeps the
  // picture. Anything else would mean a typo in a saved job quietly threw the
  // video away, which is the one mistake here that cannot be undone by
  // running it again.
  const built = engine.buildProcess(job({ output: { format: 'nonsense' } }), measured());
  assert.ok(built.args.includes('-c:v'));
});

test('a file with no picture in it and an m4a asked for come to the same thing', () => {
  const noPicture = engine.buildProcess(job(), measured({ hasVideo: false }));
  const audioOnly = engine.buildProcess(job({ output: { format: 'm4a' } }), measured());
  assert.deepEqual(noPicture.args, audioOnly.args);
});

test('the whole sound chain is identical whether or not the picture is kept', () => {
  // The one thing that must not change with the container: an m4a and an mp4
  // of the same job have to sound the same, or the format has quietly become a
  // second set of audio settings.
  const video = engine.buildProcess(job(), measured());
  const audio = engine.buildProcess(job({ output: { format: 'm4a' } }), measured());
  assert.equal(video.filter, audio.filter);
});

// ---------- the name the finished file is written under ----------

test('a finished file carries its format extension, whatever name was handed in', () => {
  assert.deepEqual(plan.settleOutput('/o/talk-music', 'mp4'), { path: '/o/talk-music.mp4' });
  assert.deepEqual(plan.settleOutput('/o/talk-music.', 'mov'), { path: '/o/talk-music.mov' });
  assert.deepEqual(plan.settleOutput('C:\\o\\talk', 'm4a'), { path: 'C:\\o\\talk.m4a' });
  assert.deepEqual(plan.settleOutput('/o/a.v2/talk', 'mkv'), { path: '/o/a.v2/talk.mkv' });
  assert.deepEqual(plan.settleOutput('/o/talk.MP4', 'mp4'), { path: '/o/talk.MP4' });
  assert.match(plan.settleOutput('/o/x.wav', 'mp4').error, /name it with one of/);
  assert.match(plan.settleOutput('/o/x.mp3', 'mp4').error, /name it with one of/);
  assert.match(plan.settleOutput('/o/x.mov', 'mp4').error, /named as a \.mov file/);
});

test('a dot inside a name is part of the name unless it is a known extension', () => {
  for (const [typed, format, written] of [
    ['/o/Dr. Smith interview', 'mp4', '/o/Dr. Smith interview.mp4'],
    ['/o/holiday v2.final cut', 'mov', '/o/holiday v2.final cut.mov'],
    ['/o/take 2.final', 'm4a', '/o/take 2.final.m4a'],
    ['/o/holiday.', 'mov', '/o/holiday.mov'],
    ['/o/holiday..', 'mp4', '/o/holiday.mp4'],
    ['/o/Dr. Smith interview.MKV', 'mkv', '/o/Dr. Smith interview.MKV'],
  ]) {
    assert.deepEqual(plan.settleOutput(typed, format), { path: written }, typed);
  }
  assert.equal(plan.settleOutput('/o/holiday.', 'mov').path.includes('..'), false);
  // A known media extension the tool cannot write is refused at once.
  for (const bad of ['voice.wav', 'a.b.MP3', 'clip.avi', 'x.webm']) {
    assert.match(plan.settleOutput('/o/' + bad, 'mp4').error, /name it with one of/, bad);
  }
  assert.equal(plan.nameExtension('/o/Dr. Smith interview'), '');
  assert.equal(plan.nameExtension('/o/x.wav'), '.wav');
});

test('the engine writes an extensionless name with the extension added, and refuses a clash', {
  skip: process.platform === 'win32',
}, async () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'js-ext-'));
  try {
    // A stand in for ffmpeg that writes whatever file it is last told to.
    const stub = path.join(dir, 'ffmpeg');
    fs.writeFileSync(stub, `#!/usr/bin/env node\nconst out = process.argv[process.argv.length - 1];\nif (out !== '-') require('fs').writeFileSync(out, 'x');\n`, { mode: 0o755 });
    const j = job({ voice: { enabled: false } });
    const m = measured();
    const res = await engine.process({ ffmpeg: stub }, j, m, { out: path.join(dir, 'talk-music') });
    assert.equal(res.path, path.join(dir, 'talk-music.mp4'));
    assert.ok(fs.existsSync(res.path));
    assert.equal(fs.existsSync(path.join(dir, 'talk-music')), false, 'nothing without a suffix');
    // The settled name is the one checked for an existing file.
    await assert.rejects(engine.process({ ffmpeg: stub }, j, m, { out: path.join(dir, 'talk-music') }), /already a file/);
    await assert.rejects(engine.process({ ffmpeg: stub }, j, m, { out: path.join(dir, 'x.wav') }), /name it with one of/);
    // A dot with no real extension after it is part of the name.
    const dotted = await engine.process({ ffmpeg: stub }, j, m, { out: path.join(dir, 'Dr. Smith interview') });
    assert.equal(dotted.path, path.join(dir, 'Dr. Smith interview.mp4'));
    const trailing = await engine.process({ ffmpeg: stub }, j, m, { out: path.join(dir, 'holiday.') });
    assert.equal(trailing.path, path.join(dir, 'holiday.mp4'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the result says what actually ran: the built-in filter, or nothing when there was no sound to clean', {
  skip: process.platform === 'win32',
}, async () => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'js-ran-'));
  try {
    const stub = path.join(dir, 'ffmpeg');
    fs.writeFileSync(stub, `#!/usr/bin/env node\nconst out = process.argv[process.argv.length - 1];\nif (out !== '-') require('fs').writeFileSync(out, 'x');\n`, { mode: 0o755 });
    const music = { path: '/m/bed.mp3' };
    const withSound = await engine.process({ ffmpeg: stub, noiseModel: MODEL }, { ...noisy(80), music }, measured({ music: { duration: 30, hasAudio: true } }), { out: path.join(dir, 'a.mp4') });
    assert.deepEqual([withSound.enhanced, withSound.engine], [true, 'built-in']);
    // No audio stream, only the music: the filter never had anything to read.
    const silent = await engine.process({ ffmpeg: stub, noiseModel: MODEL }, { ...noisy(80), music }, measured({ hasAudio: false, music: { duration: 30, hasAudio: true } }), { out: path.join(dir, 'b.mp4') });
    assert.deepEqual([silent.enhanced, silent.engine], [false, null]);
    // Asked for no cleanup at all.
    const off = await engine.process({ ffmpeg: stub, noiseModel: MODEL }, noisy(0), measured(), { out: path.join(dir, 'c.mp4') });
    assert.deepEqual([off.enhanced, off.engine], [false, null]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the picture is mapped by its own stream when a cover is listed ahead of it', () => {
  const built = engine.buildProcess(job(), measured({ videoIndex: 1 }));
  const i = built.args.indexOf('-map');
  assert.equal(built.args[i + 1], '0:1');
  const plain = engine.buildProcess(job(), measured());
  assert.equal(plain.args[plain.args.indexOf('-map') + 1], '0:v:0');
});

test('a job that cannot be built fails before the slow cleanup pass runs', async () => {
  const j = job({ music: { path: '/m/bed.mp3' } });
  // duration 0 with music: buildProcess throws. With a cleanup binary that
  // would blow up if it were ever run, the error must still be the graph's.
  await assert.rejects(
    engine.process({ ffmpeg: '/nonexistent/ffmpeg', deepFilter: '/nonexistent/df' }, j,
      measured({ duration: 0, hasEnhancer: true }), { out: '/tmp/never-written-sound.mp4' }),
    /its length could not be read/);
});

test('the cleanup runs on a .ts too: the video\'s own sound is read to nowhere so the file is timed from its start', () => {
  const built = engine.buildProcess(job(), measured(), { enhancedAudio: '/tmp/work/voice.wav' });
  const at = built.args.indexOf('-filter_complex');
  assert.deepEqual(built.args.slice(at - 7, at), ['-map', '0:a:0', '-c', 'copy', '-f', 'null', '-']);
  // A file with no picture has nothing to time the picture by.
  assert.equal(engine.buildVoiceExtract(job(), measured({ hasVideo: false }), '/tmp/work/voice.wav').args.includes('null'), false);
});
