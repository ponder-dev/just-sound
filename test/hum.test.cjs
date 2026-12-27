'use strict';

/*
 * Mains hum: found when it is there, taken out by at least 20 dB, and a clean
 * recording, or a low note that is only music, left alone. The clips are made
 * here: a voice-like tone whose pitch moves, with a pause, and sines at the
 * mains frequency and its harmonics.
 *
 *   node test/hum.test.cjs
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { test } = require('node:test');

const plan = require('../src/plan.js');
const engine = require('../src/engine.cjs');
const { detectHum, RATE } = require('../src/hum.cjs');
const where = require('../src/kit/binaries.cjs');

const ROOT = path.join(__dirname, '..');
const FFMPEG = where.find('ffmpeg', { root: ROOT, allowPath: true });
const FFPROBE = where.find('ffprobe', { root: ROOT, allowPath: true });
const NO_FFMPEG = !(FFMPEG && FFPROBE) && 'no ffmpeg';

// Speech-like: a few harmonics of a pitch that glides and jumps between 95 and
// 190 Hz, in syllables, silent from 5 to 8 seconds; a little room noise.
function voice(seconds, rate) {
  const out = new Float32Array(seconds * rate);
  let phase = 0;
  let seed = 7;
  for (let i = 0; i < out.length; i++) {
    const t = i / rate;
    const hz = 140 + 30 * Math.sin(2 * Math.PI * 0.37 * t) + 15 * Math.sin(2 * Math.PI * 2.3 * t);
    phase += 2 * Math.PI * hz / rate;
    const talking = (t < 5 || t >= 8) ? Math.max(0, Math.sin(2 * Math.PI * 1.7 * t)) : 0;
    let x = 0;
    for (let k = 1; k <= 8; k++) x += Math.sin(k * phase) / k;
    seed = (seed * 48271) % 2147483647;
    out[i] = 0.12 * talking * x + 0.0008 * (seed / 2147483647 - 0.5);
  }
  return out;
}

function addTones(samples, rate, tones) {
  return samples.map((x, i) => tones.reduce((y, [hz, a]) => y + a * Math.sin(2 * Math.PI * hz * i / rate), x));
}

const hum = (base) => [[base, 0.03], [base * 2, 0.015], [base * 3, 0.01]];

test('hum at 50 and at 60 Hz is found, at the frequency it is really at', () => {
  for (const hz of [50, 60, 49.9]) {
    const base = Math.round(hz / 10) * 10;
    const got = detectHum(addTones(voice(12, RATE), RATE, hum(hz)));
    assert.equal(got.found, base, `${hz} Hz`);
    assert.ok(Math.abs(got.notches[base][0] - hz) < 0.06, `measured ${got.notches[base][0]} for ${hz}`);
  }
});

test('a clean voice, noise, and a low note that stops are not taken for hum', () => {
  assert.equal(detectHum(voice(12, RATE)).found, null);
  assert.equal(detectHum(new Float32Array(12 * RATE)).found, null);
  // A bass note near 50 Hz (G1, 49 Hz) held all the way through.
  assert.equal(detectHum(addTones(voice(12, RATE), RATE, [[49, 0.05]])).found, null);
  // 50 Hz exactly, but only for the first third: music, not the mains.
  const note = voice(24, RATE).map((x, i) => x + (i < 8 * RATE ? 0.05 * Math.sin(2 * Math.PI * 50 * i / RATE) : 0));
  assert.equal(detectHum(note).found, null);
});

test('the setting decides what is notched', () => {
  const measured = (samples) => ({ hasAudio: true, hum: { sides: [detectHum(samples)] } });
  const m = measured(addTones(voice(12, RATE), RATE, hum(50)));
  assert.match(plan.humFilter({}, m), /^bandreject=f=50\.00:/);
  assert.match(plan.humFilter({ hum: 60 }, m), /^bandreject=f=\d+\.\d\d:.*f=240/);
  assert.equal(plan.humFilter({ hum: 'off' }, m), null);
  assert.equal(plan.humFilter({ hum: 'auto' }, measured(voice(12, RATE))), null);
  // With the room noise engine, the notches go in before it hears the sound, once.
  assert.match(engine.buildVoiceExtract({ video: 'a.wav' }, m, 'v.wav').args.join(' '), /-af aresample=async=1:first_pts=0,bandreject=f=50\.00/);
  assert.ok(!engine.buildProcess({ video: 'a.wav' }, m, { enhancedAudio: 'v.wav' }).filter.includes('bandreject'));
  assert.ok(plan.validate({ video: 'a.wav', hum: '55' }, {}).some((p) => p.level === 'error' && /hum setting/.test(p.message)));
});

function wav(file, samples, rate) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((x, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x)) * 32767), i * 2));
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([head, data]));
}

// The level of one tone in the pause (5.5 to 7.5 s), in dB.
function toneDb(file, hz) {
  const raw = execFileSync(FFMPEG, ['-v', 'error', '-i', file, '-ac', '1', '-ar', '48000', '-f', 'f32le', '-'], { maxBuffer: 1 << 26 });
  let re = 0;
  let im = 0;
  const from = 5.5 * 48000;
  const count = 2 * 48000;
  for (let i = 0; i < count; i++) {
    const x = raw.readFloatLE((from + i) * 4) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / count));
    re += x * Math.cos(2 * Math.PI * hz * i / 48000);
    im += x * Math.sin(2 * Math.PI * hz * i / 48000);
  }
  return 20 * Math.log10(4 * Math.hypot(re, im) / count + 1e-12);
}

test('through the real ffmpeg the hum drops by at least 20 dB, and a clean clip is left alone', { skip: NO_FFMPEG }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'js hum '));
  try {
    for (const base of [50, 60]) {
      const input = path.join(dir, `hum${base}.wav`);
      wav(input, addTones(voice(12, 48000), 48000, hum(base)), 48000);
      const render = async (setting) => {
        const job = { video: input, voice: { enabled: true, ...plan.DEFAULT_VOICE }, hum: setting, normalise: false, output: { format: 'm4a' } };
        const m = await engine.probe({ ffmpeg: FFMPEG, ffprobe: FFPROBE }, job);
        const out = path.join(dir, `${base}-${setting}.m4a`);
        await engine.process({ ffmpeg: FFMPEG }, job, m, { out });
        return out;
      };
      const off = await render('off');
      const auto = await render('auto');
      for (const hz of [base, base * 2, base * 3]) {
        const drop = toneDb(off, hz) - toneDb(auto, hz);
        assert.ok(drop >= 20, `${hz} Hz dropped ${drop.toFixed(1)} dB`);
      }
    }

    const clean = path.join(dir, 'clean.wav');
    wav(clean, voice(12, 48000), 48000);
    const dry = (file, ...more) => JSON.parse(spawnSync(process.execPath, [path.join(ROOT, 'src', 'cli.cjs'), file, '--dry-run', '--json', ...more], { encoding: 'utf8' }).stdout.split('\n')[0]);
    const left = dry(clean);
    assert.ok(!left.command.join(' ').includes('bandreject'), 'nothing notched on a clean clip');
    assert.ok(!left.notes.some((n) => /hum/.test(n)));
    const found = dry(path.join(dir, 'hum50.wav'));
    assert.ok(found.command.join(' ').includes('bandreject=f=50.00'), 'auto is the default');
    assert.ok(found.notes.some((n) => /mains hum at 50 Hz/.test(n)), JSON.stringify(found.notes));
    assert.ok(!dry(path.join(dir, 'hum50.wav'), '--hum', 'off').command.join(' ').includes('bandreject'));
    assert.ok(dry(clean, '--hum=60').command.join(' ').includes('bandreject=f=60.00'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A sound made by ffmpeg from an expression (two, split by |, for two sides).
function made(file, expression, seconds) {
  execFileSync(FFMPEG, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `aevalsrc='${expression}':s=48000:d=${seconds}`, file]);
  return file;
}

const probe = (file) => engine.probe({ ffmpeg: FFMPEG, ffprobe: FFPROBE }, { video: file });

test('a kick loop or a bass loop is not taken for hum', { skip: NO_FFMPEG }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'js loop '));
  try {
    // 120 beats a minute: every line of the loop is 2 Hz from the next, and 50,
    // 100 and 150 Hz are among them.
    const beat = 'mod(t,0.5)';
    const loops = {
      kick: `0.5*tanh(2*sin(2*PI*(50*${beat}+3*(1-exp(-30*${beat})))))*exp(-9*${beat})`,
      longKick: `0.5*tanh(2*sin(2*PI*50*${beat}))*exp(-4*${beat})`,
      bass: `0.2*(sin(2*PI*50*${beat})+0.5*sin(2*PI*100*${beat})+0.3*sin(2*PI*150*${beat}))*exp(-9*${beat})`,
      longBass: `0.2*(sin(2*PI*50*${beat})+0.5*sin(2*PI*100*${beat})+0.3*sin(2*PI*150*${beat}))*exp(-4*${beat})`,
      line: '0.2*(sin(2*PI*if(lt(mod(t,2),1),50,75)*t)+0.4*sin(4*PI*if(lt(mod(t,2),1),50,75)*t))',
    };
    for (const [name, expression] of Object.entries(loops)) {
      const m = await probe(made(path.join(dir, `${name}.wav`), expression, 20));
      assert.equal(plan.humFound({}, m), null, name);
      assert.equal(plan.humFilter({}, m), null, name);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a bass note repeated in sixteenths is not taken for hum', { skip: NO_FFMPEG }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'js sixteenths '));
  try {
    // Sixteenths at 128 and 125 beats a minute put the lines 8.5 and 8.3 Hz
    // apart: 59.73 and 119.47 among them, or exactly 50 and 100.
    const note = (hz, bpm, decay) => {
      const m = `mod(t,${60 / bpm / 4})`;
      return `0.2*(sin(2*PI*${hz}*${m})+0.5*sin(2*PI*${2 * hz}*${m})+0.3*sin(2*PI*${3 * hz}*${m}))*exp(-${decay}*${m})`;
    };
    for (const [name, expression] of Object.entries({
      b1At128: note(61.74, 128, 8), a1At128: note(55, 128, 4), g1At125: note(49, 125, 8), g1At125Long: note(49, 125, 3), fiftyAt150: note(50, 150, 3),
    })) {
      const m = await probe(made(path.join(dir, `${name}.wav`), expression, 20));
      assert.equal(plan.humFound({}, m), null, name);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hum is found when the recording opens or closes without it', () => {
  // Talk with its pauses: the 12 seconds of the other clips, over and over.
  const talk = voice(12, RATE);
  const clip = (seconds, from, to) => Float32Array.from({ length: seconds * RATE }, (_, i) => talk[i % talk.length]).map((x, i) => {
    const t = i / RATE;
    if (t < from || t >= to) return x;
    return x + 0.01 * Math.sin(2 * Math.PI * 50 * t) + 0.01 * Math.sin(2 * Math.PI * 150 * t);
  });
  assert.equal(detectHum(clip(60, 9, 60)).found, 50, 'a 9 second intro without it');
  assert.equal(detectHum(clip(60, 0, 51)).found, 50, 'a 9 second end without it');
  assert.equal(detectHum(clip(60, 30, 60)).found, null, 'only half of the file');
});

test('only hum on the sound that is kept is taken out, on either side, in phase or not', { skip: NO_FFMPEG }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'js sides '));
  try {
    const tones = '0.02*sin(2*PI*50*t)+0.01*sin(2*PI*150*t)';
    const talk = '0.2*sin(2*PI*220*t)';
    // Sound on the left, and only hum, far quieter, on the right: the repair
    // throws the right away, so the left is not to be notched.
    const dead = await probe(made(path.join(dir, 'dead.wav'), `${talk}|${tones}*0.5`, 8));
    assert.equal(dead.channelFix, 'left');
    assert.equal(plan.humFilter({}, dead), null);
    assert.ok(!plan.validate({ video: 'a.wav' }, dead).some((p) => /hum/.test(p.message)));
    assert.match(plan.humFilter({ repairChannels: false }, dead), /bandreject=f=50/, 'kept when the repair is off');
    // Hum on the live side is found.
    const live = await probe(made(path.join(dir, 'live.wav'), `${talk}+${tones}|0.001*sin(2*PI*900*t)`, 8));
    assert.equal(plan.humFound({}, live), 50);
    // Opposite phase on the two sides cancels in a mono mix.
    const phase = await probe(made(path.join(dir, 'phase.wav'), `${talk}+(${tones})|${talk}-(${tones})`, 8));
    assert.equal(plan.humFound({}, phase), 50);

    const dry = (file) => spawnSync(process.execPath, [path.join(ROOT, 'src', 'cli.cjs'), file, '--dry-run'], { encoding: 'utf8' }).stdout;
    assert.match(dry(made(path.join(dir, 'blip.wav'), talk, 1)), /Mains hum: too short to tell/);
    assert.match(dry(path.join(dir, 'dead.wav')), /Mains hum: none found/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
