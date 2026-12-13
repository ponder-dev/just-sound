'use strict';

/*
 * The decisions, on their own.
 *
 *   node test/plan.test.cjs
 *
 * plan.js is pure, so this needs no ffmpeg, no files and no fixtures. Every
 * number a person can move is checked at both ends of its range and at the
 * point where a stage drops out of the chain entirely, because those are the
 * three places a filter string changes shape rather than just changes value.
 */

const assert = require('node:assert/strict');
const { test } = require('node:test');

const plan = require('../src/plan.js');

// ---------- the voice chain ----------

// The settings a talking head recorded in an ordinary room wants, which is
// what the app opens on. Pinned character for character: this string is what
// most people's voice will actually be put through.
const DEFAULT_CHAIN =
  'highpass=f=85,' +
  'equalizer=f=160:t=q:w=1.1:g=0.70,' +
  'equalizer=f=300:t=q:w=1.2:g=-1.93,' +
  'equalizer=f=3200:t=q:w=1.5:g=2.48,' +
  'deesser=i=0.40,' +
  'acompressor=threshold=-19.7dB:ratio=3.70:attack=15:release=250:makeup=2.10,' +
  'alimiter=limit=0.95:level=0';

test('the default voice chain is exactly this', () => {
  assert.equal(plan.voiceChain(), DEFAULT_CHAIN);
  assert.equal(plan.voiceChain(plan.DEFAULT_VOICE), DEFAULT_CHAIN);
  assert.equal(plan.voiceChain({}), DEFAULT_CHAIN, 'an empty object is the defaults, not zero');
});

test('everything at 100 is the whole chain at its limits', () => {
  assert.equal(
    plan.voiceChain({ clarity: 100, evenness: 100, warmth: 100 }),
    'highpass=f=85,' +
    'equalizer=f=160:t=q:w=1.1:g=3.50,' +
    'equalizer=f=300:t=q:w=1.2:g=-3.50,' +
    'equalizer=f=3200:t=q:w=1.5:g=4.50,' +
    'deesser=i=0.60,' +
    'acompressor=threshold=-26.0dB:ratio=5.50:attack=15:release=250:makeup=3.00,' +
    'alimiter=limit=0.95:level=0');
});

test('everything at 0 leaves only the two stages that are not optional', () => {
  // A stage set to zero is left out of the string rather than passed a neutral
  // value, so this is the shortest the chain can be. The highpass and the
  // limiter stay because rumble and clipping are faults rather than tastes.
  assert.equal(
    plan.voiceChain({ clarity: 0, evenness: 0, warmth: 0 }),
    'highpass=f=85,alimiter=limit=0.95:level=0');
});

test('each slider drops its own stages out and touches no others', () => {
  const off = { clarity: 0, evenness: 0, warmth: 0 };

  assert.equal(plan.voiceChain({ ...off, warmth: 100 }),
    'highpass=f=85,equalizer=f=160:t=q:w=1.1:g=3.50,alimiter=limit=0.95:level=0');

  // Clarity is three filters at once, because lifting presence without cutting
  // the boxiness or taming the sibilance is just making a voice harsh.
  assert.equal(plan.voiceChain({ ...off, clarity: 100 }),
    'highpass=f=85,equalizer=f=300:t=q:w=1.2:g=-3.50,' +
    'equalizer=f=3200:t=q:w=1.5:g=4.50,deesser=i=0.60,alimiter=limit=0.95:level=0');

  assert.equal(plan.voiceChain({ ...off, evenness: 100 }),
    'highpass=f=85,acompressor=threshold=-26.0dB:ratio=5.50:attack=15:release=250:makeup=3.00,' +
    'alimiter=limit=0.95:level=0');
});

test('a slider dragged off the end is pulled back rather than obeyed', () => {
  assert.equal(plan.voiceChain({ clarity: 500, evenness: 500, warmth: 500 }),
    plan.voiceChain({ clarity: 100, evenness: 100, warmth: 100 }));
  assert.equal(plan.voiceChain({ clarity: -50, evenness: -50, warmth: -50 }),
    plan.voiceChain({ clarity: 0, evenness: 0, warmth: 0 }));
  assert.equal(plan.voiceChain({ clarity: NaN, evenness: 'x', warmth: null }),
    'highpass=f=85,alimiter=limit=0.95:level=0', 'and anything that is not a number is nothing');
});

test('a stage barely above zero is still left out', () => {
  // Below 2 out of 100 the filter would be doing nothing audible, and a stage
  // that does nothing still costs a pass over every sample.
  assert.equal(plan.voiceChain({ clarity: 2, evenness: 2, warmth: 2 }),
    'highpass=f=85,alimiter=limit=0.95:level=0');
  assert.match(plan.voiceChain({ clarity: 3, evenness: 0, warmth: 0 }), /deesser/);
});

test('the noise setting never appears in the chain', () => {
  // It drives the separate cleanup pass, which is a model rather than a
  // filter. If it ever leaked in here the two would be fighting each other.
  for (const noise of [0, 50, 100]) {
    assert.equal(plan.voiceChain({ ...plan.DEFAULT_VOICE, noise }), DEFAULT_CHAIN, String(noise));
  }
});

// ---------- the noise setting, which goes somewhere else ----------

test('the noise setting maps onto an attenuation in dB', () => {
  assert.equal(plan.attenuationDb(0), 6, 'asking for the pass at all should do something');
  assert.equal(plan.attenuationDb(80), 81, 'the default');
  assert.equal(plan.attenuationDb(100), 100);
  assert.equal(plan.attenuationDb(), 81, 'no answer means the default setting');
});

test('an attenuation is never asked for outside what the pass takes', () => {
  for (const bad of [-100, 1000, NaN, 'loud', null]) {
    const db = plan.attenuationDb(bad);
    assert.ok(db >= 6 && db <= 100, `${JSON.stringify(bad)} -> ${db}`);
  }
});

// ---------- what a job is ----------

test('the default job is a job that would run', () => {
  const j = plan.DEFAULT_JOB;
  assert.equal(j.voice.enabled, true);
  assert.equal(j.repairChannels, true);
  assert.equal(j.normalise, true);
  assert.equal(j.music, null, 'no music bed unless one is asked for');
  assert.equal(j.output.format, plan.DEFAULT_FORMAT);
  // Only the video is missing, so validate has exactly one thing to say.
  assert.deepEqual(plan.validate(j, {}).map((p) => p.level), ['error']);
});

test('the files a job reads are the video and the music, and nothing else', () => {
  assert.deepEqual(plan.inputPaths({ video: '/a.mp4' }), ['/a.mp4']);
  assert.deepEqual(plan.inputPaths({ video: '/a.mp4', music: { path: '/b.mp3' } }),
    ['/a.mp4', '/b.mp3']);
  assert.deepEqual(plan.inputPaths({ video: '/a.mp4', music: {} }), ['/a.mp4']);
  assert.deepEqual(plan.inputPaths({}), []);
  assert.deepEqual(plan.inputPaths(null), []);
  // The output is not an input, however tempting it looks sitting there.
  assert.deepEqual(plan.inputPaths({ video: '/a.mp4', output: { path: '/out.mp4' } }), ['/a.mp4']);
});

test('the finished file is named after the video and lands in the chosen format', () => {
  assert.equal(plan.outputFor({ video: '/clips/talk.mp4', output: { format: 'mp4' } }),
    '/clips/talk-sound.mp4');
  assert.equal(plan.outputFor({ video: '/clips/talk.mp4', output: { format: 'mkv', dir: '/out' } }),
    '/out/talk-sound.mkv');
  assert.equal(plan.outputFor({ video: '/clips/talk.mp4', output: { format: 'nonsense' } }),
    '/clips/talk-sound.mp4', 'an unknown format falls back rather than throwing');
});

test('the finished file never lands on the music file either', () => {
  const job = { video: '/m/song.mp4', music: { path: '/m/song-sound.mp4' } };
  const out = plan.outputFor(job);
  assert.equal(out, '/m/song-sound 2.mp4');
  assert.equal(plan.isSafeOutput(out, plan.inputPaths(job)), true);
});

test('Windows device names are never a safe output, in any case or with an extension', () => {
  for (const name of ['con.mp4', 'NUL.mp4', 'Aux.m4a', 'prn', 'com1.mp4', 'LPT9.mkv', 'nul. ', 'nul.backup.mp4']) {
    assert.equal(plan.isDeviceName(`C:\\desk\\${name}`), true, name);
    assert.equal(plan.isSafeOutput(`/desk/${name}`, ['/desk/talk.mp4']), false, name);
  }
  for (const name of ['console.mp4', 'con-sound.mp4', 'com0.mp4', 'nullish.mp4', 'talk.mp4']) {
    assert.equal(plan.isDeviceName(`/desk/${name}`), false, name);
  }
  const errs = plan.validate({ video: '/desk/talk.mp4', output: { path: '/desk/con.mp4' } }, {})
    .filter((p) => p.level === 'error').map((p) => p.message);
  assert.ok(errs.some((m) => /keeps for a device/.test(m)), errs.join(' | '));
});

// ---------- validation ----------

const problems = (job, m) => plan.validate(job, m).map((p) => `${p.level}: ${p.message}`);
const errors = (job, m) => plan.validate(job, m).filter((p) => p.level === 'error');
const warnings = (job, m) => plan.validate(job, m).filter((p) => p.level === 'warning');

const job = (over = {}) => ({
  video: '/clips/a.mp4',
  voice: { ...plan.DEFAULT_JOB.voice },
  repairChannels: true,
  normalise: true,
  music: null,
  output: { dir: null, format: 'mp4', path: null },
  ...over,
});

const measured = (over = {}) => ({
  duration: 60, hasAudio: true, hasVideo: true, channelFix: null,
  hasEnhancer: true, music: null,
  ...over,
});

test('an ordinary job has nothing wrong with it', () => {
  assert.deepEqual(problems(job(), measured()), []);
});

test('a one-channel repair is said, once, as a note and not an error', () => {
  const said = plan.validate(job(), measured({ channelFix: 'left' }));
  assert.equal(said.length, 1);
  assert.equal(said[0].level, 'info');
  assert.match(said[0].message, /only on the left channel.*copied to both/);
  assert.deepEqual(problems(job({ repairChannels: false }), measured({ channelFix: 'left' })), [], 'repair is off, nothing is repaired');
});

test('a job with no video is refused', () => {
  assert.equal(errors(job({ video: null }), measured()).length, 1);
});

test('a video with no sound and no music has nothing to work on', () => {
  const found = errors(job(), measured({ hasAudio: false }));
  assert.equal(found.length, 1);
  assert.match(found[0].message, /no sound in this video/i);
});

test('a video with no sound is fine once there is music to put under it', () => {
  const j = job({ music: { path: '/m/bed.mp3', duck: false } });
  assert.deepEqual(errors(j, measured({ hasAudio: false })), []);
});

test('ducking with nothing to duck under is worth saying out loud', () => {
  const j = job({ music: { path: '/m/bed.mp3', duck: true } });
  const found = warnings(j, measured({ hasAudio: false }));
  assert.equal(found.length, 1);
  assert.match(found[0].message, /no speech/i);
});

test('a slider outside its range is a warning, not a refusal', () => {
  const found = warnings(job({ voice: { ...plan.DEFAULT_VOICE, clarity: 400 } }), measured());
  assert.equal(found.length, 1);
  assert.match(found[0].message, /clarity setting is 400/);
  // And it really does still run, pulled back to the end of the range.
  assert.deepEqual(errors(job({ voice: { ...plan.DEFAULT_VOICE, clarity: 400 } }), measured()), []);
});

test('a slider that is not a number at all is a refusal', () => {
  const found = errors(job({ voice: { ...plan.DEFAULT_VOICE, evenness: 'quite a lot' } }), measured());
  assert.equal(found.length, 1);
  assert.match(found[0].message, /not a number/);
});

test('the sliders are not checked at all when the chain is off', () => {
  const j = job({ voice: { enabled: false, clarity: 400, evenness: 'nonsense' } });
  assert.deepEqual(problems(j, measured()), []);
});

test('a missing deep-filter is not a problem, because room noise has its own filter', () => {
  assert.deepEqual(problems(job(), measured({ hasEnhancer: false })), []);
});

// ---------- room noise: the built-in filter ----------

const MODEL = '/app/models/rnnoise-orig.rnnn';

test('the noise slider is the filter mix: 0 is off, the default is 0.8, 100 is all of it', () => {
  assert.equal(plan.noiseFilter(0, MODEL), null);
  assert.equal(plan.noiseFilter(plan.DEFAULT_VOICE.noise, MODEL), `arnndn=m=${MODEL}:mix=0.80`);
  assert.equal(plan.noiseFilter(100, MODEL), `arnndn=m=${MODEL}:mix=1.00`);
  assert.equal(plan.noiseFilter(50, null), null, 'no model, no filter');
});

test('a model path is escaped for the filter graph', () => {
  assert.equal(plan.filterPath('C:\\Program Files\\Just Sound\\m.rnnn'), 'C\\\\:/Program\\ Files/Just\\ Sound/m.rnnn');
  assert.equal(plan.filterPath("/a/O'Neil, [1]/m"), "/a/O\\\\\\'Neil\\,\\ \\[1\\]/m");
});

test('room noise is taken out only when the box is ticked and the slider is above 0', () => {
  const v = (over) => ({ enabled: true, enhance: true, ...plan.DEFAULT_VOICE, ...over });
  assert.equal(plan.wantsNoiseCleanup(v()), true);
  assert.equal(plan.wantsNoiseCleanup(v({ noise: 0 })), false);
  assert.equal(plan.wantsNoiseCleanup(v({ enhance: false })), false);
  assert.equal(plan.wantsNoiseCleanup(v({ enabled: false })), false);
  assert.equal(plan.DEFAULT_JOB.voice.enhance, false, 'off for a new person');
});

test('music settings with no file behind them are refused', () => {
  const found = errors(job({ music: { volume: 0.5 } }), measured());
  assert.equal(found.length, 1);
  assert.match(found[0].message, /No music file/);
});

test('a music level outside 0 to 1 is pulled back with a warning', () => {
  const found = warnings(job({ music: { path: '/m/bed.mp3', volume: 4 } }), measured());
  assert.equal(found.length, 1);
  assert.match(found[0].message, /music level is 4/);
  assert.deepEqual(errors(job({ music: { path: '/m/bed.mp3', volume: 4 } }), measured()), []);
});

test('starting later into the music than the music is long is refused', () => {
  const j = job({ music: { path: '/m/bed.mp3', offset: 200 } });
  const found = errors(j, measured({ music: { duration: 120 } }));
  assert.equal(found.length, 1);
  assert.match(found[0].message, /only 120\.0s long/);
});

test('music that runs out before the video does is only a warning', () => {
  const j = job({ music: { path: '/m/bed.mp3', offset: 100 } });
  const found = warnings(j, measured({ duration: 60, music: { duration: 120 } }));
  assert.equal(found.length, 1);
  assert.match(found[0].message, /runs out before the video/);
});

test('music that comes in after the video has finished is a warning', () => {
  const j = job({ music: { path: '/m/bed.mp3', startAt: 90 } });
  const found = warnings(j, measured({ duration: 60 }));
  assert.equal(found.length, 1);
  assert.match(found[0].message, /after the video has already finished/);
});

test('fades longer than the music plays for are a warning', () => {
  const j = job({ music: { path: '/m/bed.mp3', startAt: 50, fadeIn: 8, fadeOut: 8 } });
  const found = warnings(j, measured({ duration: 60 }));
  assert.equal(found.length, 1);
  assert.match(found[0].message, /run into each other/);
});

test('a format nothing can write is refused', () => {
  const found = errors(job({ output: { format: 'flac' } }), measured());
  assert.equal(found.length, 1);
  assert.match(found[0].message, /not a format this can write/);
});

test('an output that is one of the inputs is refused, in either place', () => {
  for (const bad of ['/clips/a.mp4', '/CLIPS/A.MP4', '/m/bed.mp3']) {
    const j = job({ music: { path: '/m/bed.mp3' }, output: { path: bad } });
    const found = errors(j, measured());
    assert.equal(found.length, 1, bad);
    assert.match(found[0].message, /Originals are only ever read/, bad);
  }
});

test('nothing throws, however broken the job is', () => {
  for (const bad of [null, undefined, {}, { video: 1 }, { music: 'a song' }, { voice: 7 }]) {
    assert.doesNotThrow(() => plan.validate(bad, null), JSON.stringify(bad));
    assert.ok(Array.isArray(plan.validate(bad, null)));
  }
});

/* ---------- the sound on its own ---------- */

test('m4a is the only format that leaves the picture out', () => {
  for (const [name, shape] of Object.entries(plan.OUTPUT_FORMATS)) {
    assert.equal(plan.isAudioOnly({ output: { format: name } }), name === 'm4a', name);
    assert.equal(typeof shape.label, 'string');
    assert.match(shape.ext, /^\./);
  }
});

test('a format nobody recognises falls back to the default, picture and all', () => {
  // Which way this falls matters. A typo in a saved job that quietly dropped
  // the video would be the one mistake here that running it again cannot undo.
  assert.equal(plan.isAudioOnly({ output: { format: 'wav' } }), false);
  assert.equal(plan.isAudioOnly({ output: {} }), false);
  assert.equal(plan.isAudioOnly({}), false);
  assert.equal(plan.isAudioOnly(null), false);
});

test('the m4a output is named after the video, with the audio extension', () => {
  assert.equal(
    plan.outputFor({ video: '/clips/talk.mp4', output: { format: 'm4a', dir: '/out' } }),
    '/out/talk-sound.m4a');
});

test('a music file with no sound in it is refused up front', () => {
  const j = { video: '/a.mp4', music: { path: '/m/cover.png' }, output: { format: 'mp4' } };
  const errs = plan.validate(j, { duration: 30, hasAudio: true, music: { duration: 5, hasAudio: false } })
    .filter((p) => p.level === 'error');
  assert.equal(errs.length, 1);
  assert.match(errs[0].message, /no sound in it/);
});

test('a picture MP4 and MOV cannot hold is refused, and MKV or M4A is offered', () => {
  const m = { duration: 30, hasAudio: true, hasVideo: true, videoCodec: 'vp8' };
  for (const format of ['mp4', 'mov']) {
    const errs = plan.validate({ video: '/a.webm', output: { format } }, m).filter((p) => p.level === 'error');
    assert.match(errs[0].message, /VP8.*MKV/s, format);
  }
  for (const format of ['mkv', 'm4a']) {
    assert.deepEqual(plan.validate({ video: '/a.webm', output: { format } }, m).filter((p) => p.level === 'error'), [], format);
  }
  assert.deepEqual(plan.validate({ video: '/a.mp4', output: { format: 'mp4' } }, { ...m, videoCodec: 'h264' })
    .filter((p) => p.level === 'error'), []);
});
