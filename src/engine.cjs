'use strict';

/*
 * Turning a job into ffmpeg runs.
 *
 * Knows nothing about Electron, so the whole thing can be driven from a plain
 * node script and a command line tool can exist at all. Whatever wraps this
 * supplies the binary paths and turns the callbacks into IPC or a progress bar.
 *
 * The file is split along the only line that matters for testing:
 *
 *   buildProcess()      pure. No spawn, no fs, no await. Given the job and the
 *   buildVoiceExtract() measurements taken from its files, they return the
 *                       exact ffmpeg argument list. That is the one thing worth
 *                       pinning character for character, because a wrong filter
 *                       does not throw. It produces a file where the music
 *                       never gets out of the way, or where the voice is
 *                       squashed flat, and the only way to catch that is to
 *                       look at what was actually asked of ffmpeg.
 *
 *   probe()             impure. Reads the files.
 *   enhance()           impure. Spawns, and only if the extra pass is there.
 *   process()           impure. Probes are already done; this spawns and
 *                       renames into place.
 *
 * The app this was ported from awaited three probes in the middle of assembling
 * its graph, which made the graph untestable for the sake of about six lines.
 * Everything else in it was already deterministic string work.
 *
 * Your files are only ever read. The one path this writes to is the one the
 * caller asked for, and even that is written beside itself first and renamed
 * into place, so an interrupted run cannot leave a half file where a good one
 * was. The only other thing it writes is a working wav in the system temp
 * folder, deleted whether the run succeeds or not.
 *
 * This file makes no network calls and has no way to make one. See
 * test/safety.test.cjs, which reads this source back and fails if the
 * vocabulary of one ever appears in it.
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const plan = require('./plan.js');
const { detectHum, RATE: HUM_RATE } = require('./hum.cjs');

// What this file says to a person goes through plan's words (plan.useWords):
// English for the command line, the window's language once main hands its
// words over. ffmpeg's and ffprobe's own lines are passed on as they wrote them.
const say = () => plan.words();

/*
 * One working rate and one layout, fixed.
 *
 * Everything downstream mixes streams together: the voice against the music,
 * and the music against a copy of the voice used as a key. ffmpeg will resample
 * on the fly to make that work, but it picks the rate itself and a mismatch
 * shows up as a quiet drift rather than an error, which is the worst way to
 * find out. Say it once, out loud, on every stream.
 */
const AUDIO_RATE = 48000;
const AUDIO_NORM = `aresample=${AUDIO_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo`;
// The file's own sound, counted from where the file starts.
// No rate here: the filters that follow get the sound at the rate it was recorded.
const FROM_START = 'aresample=async=1:first_pts=0';

/*
 * Broadcast and platform loudness target.
 *
 * -14 LUFS is what the video and music services normalise to anyway, so hitting
 * it here means nothing gets quietly turned down later. The true peak ceiling
 * of -1.5dB leaves room for the encoder: a signal that peaks at 0 before aac
 * gets it can peak above 0 afterwards, on somebody else's player, as a click.
 *
 * This exact line also lives in a sibling app that normalises loudness. The two
 * must not drift, so if one moves the other moves with it.
 */
const LOUDNORM = 'loudnorm=I=-14:TP=-1.5:LRA=11';

/*
 * The music bed getting out of the way.
 *
 * sidechaincompress listens to one input and turns another one down, so the
 * voice is fed to it twice over: once as the thing to listen to, once as the
 * thing to mix back in. A threshold of 0.02 is low, which is the point: it
 * should react to a person talking quietly, not only to a person shouting. The
 * 400ms release is what stops the bed pumping back up between words.
 */
const DUCK = 'sidechaincompress=threshold=0.02:ratio=8:attack=20:release=400:makeup=1';
// A voice quieter than this barely reaches the threshold above, so what the
// compressor listens to is turned up to it (the voice in the mix is not).
const QUIET_VOICE_DB = -24;

/** DUCK, listening harder when the measured voice is a quiet one. */
function duckFilter(voiceLevel) {
  if (!(voiceLevel < QUIET_VOICE_DB)) return DUCK;
  // 64 is the most ffmpeg takes.
  return `${DUCK}:level_sc=${Math.min(64, 10 ** ((QUIET_VOICE_DB - voiceLevel) / 20)).toFixed(3)}`;
}

/*
 * loudnorm sets its gain from the first three seconds, so quiet music before the
 * first word was lifted to full loudness. Told how loud the whole is, it starts
 * at the gain that suits the whole and holds it until something that loud comes.
 */
const quietStart = (loudness) => `:measured_I=${loudness}:measured_thresh=${loudness}:linear=false`;
// This much quieter than the whole, in dB, is a quiet start. Speech from the first second is well inside it.
const QUIET_START_DB = 6;

const DEFAULTS = { audioKbps: 192 };

/** A handle the caller can cancel through. */
function control() {
  return {
    child: null,
    cancelled: false,
    cancel() {
      this.cancelled = true;
      if (this.child) this.child.kill();
    },
  };
}

// Seconds are written to milliseconds everywhere. ffmpeg parses more, but three
// places is below a frame at any sane rate and it keeps the graph readable when
// something goes wrong and you have to read it.
const secs = (n) => Number(n).toFixed(3);

/*
 * Camera audio recorded to one side only.
 *
 * A lot of cameras put the mic on the left channel and leave the right as
 * bleed. Copying the live channel to both sides is not a stylistic choice, it
 * is repairing a fault, so it happens before anything else touches the sound.
 *
 * The same three lines are in a sibling app, deliberately, and the two must
 * agree exactly. Anything that changes here changes there.
 */
function channelFixFilter(fix) {
  if (fix === 'left') return 'pan=stereo|c0=c0|c1=c0';
  if (fix === 'right') return 'pan=stereo|c0=c1|c1=c1';
  return null;
}

/*
 * A file as ffmpeg and ffprobe are given it: a full path, so that a colon or a
 * leading dash in its name is not read as a protocol or an option.
 */
const named = (file) => (path.isAbsolute(file) ? file : path.resolve(file));

/** The music settings a job is asking for, filled out, or null for none. */
function musicFor(job) {
  const j = job || {};
  return j.music ? { ...plan.DEFAULT_MUSIC, ...j.music } : null;
}

/*
 * PURE. The job and the measurements in, ffmpeg arguments out.
 *
 * opts.enhancedAudio is the wav the extra cleanup pass produced, or null. That
 * is the whole of the seam: given a path the voice is read from the cleaned
 * file, given null it is read from the video, and every other stage of the
 * graph is identical either way. Nothing about the extra pass, not its name,
 * not its binary, not its settings, reaches this function.
 *
 * The returned args deliberately stop short of the destination path:
 * process() appends the temp file it is about to write. That keeps this
 * function free of anything to do with the filesystem, and means a golden test
 * can assert the entire command apart from one name that changes every run.
 */
function limitOf(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function buildProcess(job = {}, measurements = {}, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const videoPath = job.video;
  if (!videoPath) throw new Error(say().t('There is no video to work on'));

  const music = musicFor(job);
  if (music && !music.path) throw new Error(say().t('No music file has been chosen'));

  const duration = Number(measurements.duration) || 0;
  const limit = limitOf(o.limitSec);
  // The bed is trimmed and padded to the length of the video, so there is no
  // honest graph to build until the video has been measured. Guessing a length
  // here would produce a bed that stops early or runs on past the picture.
  if (music && !(duration > 0)) {
    throw new Error(say().t('The video has not been measured: its length could not be read, so there is nothing to time the music against. Check that the file plays, then try again'));
  }

  const hasAudio = measurements.hasAudio !== false;
  if (!hasAudio && !music) throw new Error(say().t('There is no sound in this video to work on'));

  const enhanced = opts.enhancedAudio || null;

  const inputArgs = ['-i', named(videoPath)];
  let nextInput = 1;
  let enhancedIdx = -1;
  if (enhanced) {
    enhancedIdx = nextInput++;
    inputArgs.push('-i', enhanced);
  }
  let musicIdx = -1;
  if (music) {
    musicIdx = nextInput++;
    inputArgs.push('-i', named(music.path));
  }

  const F = [];
  const voice = job.voice || {};
  // An empty list rather than a neutral filter: turning the chain off should
  // leave the samples untouched, not run them through a stage set to zero.
  const polish = voice.enabled === false ? [] : [plan.voiceChain(voice)];
  // Room noise, built in: with no cleaned wav from the extra program, and a
  // model to read, the sound goes through ffmpeg's own noise filter first.
  const builtIn = !enhanced && opts.noiseModel && plan.wantsNoiseCleanup(voice)
    ? plan.noiseFilter(voice.noise, opts.noiseModel) : null;

  if (enhanced) {
    /*
     * The cleaned wav already has the channel repair in it, because the repair
     * has to happen before the model hears the sound rather than after: hand it
     * a track that is silent on one side and it spends its attenuation budget
     * on the dead channel. So no repair here, and none of the trimming either.
     * asetpts is kept because the wav was rewritten by another program and its
     * timestamps are its own business.
     */
    F.push(`[${enhancedIdx}:a]asetpts=PTS-STARTPTS,${[...polish, AUDIO_NORM].join(',')}[voice]`);
  } else if (hasAudio) {
    const fix = job.repairChannels === false ? null : channelFixFilter(measurements.channelFix);
    // Hum comes out first, so nothing later is working on it or turning it up.
    const hum = plan.humFilter(job, measurements);
    // Sound that starts late keeps its place: silence up to where it begins.
    F.push(`[0:a]${[FROM_START, ...(fix ? [fix] : []), ...(hum ? [hum] : []), ...(builtIn ? [builtIn] : []), ...polish, AUDIO_NORM].join(',')}[voice]`);
  } else {
    // Music under a video with no sound of its own. The bed still has to be
    // mixed against something, and silence of the right length is that thing.
    F.push(`anullsrc=r=${AUDIO_RATE}:cl=stereo,atrim=0:${secs(duration)}[voice]`);
  }

  let aout = 'voice';

  if (music) {
    const volume = Math.max(0, Math.min(1, Number(music.volume) || 0));
    const startAt = Math.max(0, Number(music.startAt) || 0);
    const offset = Math.max(0, Number(music.offset) || 0);
    // How long the bed actually plays for, which is the rest of the video after
    // it comes in. Floored just above zero so a bed asked to start after the
    // end still produces a graph ffmpeg will accept rather than one it refuses.
    const window = Math.max(0.1, duration - startAt);
    // What the file can actually give: when it is shorter than offset plus the
    // window, atrim ends early, so the fade out has to be timed against that
    // end or it lands past the last sample and never runs.
    const musicLen = Number(measurements.music && measurements.music.duration) || 0;
    const bedLen = musicLen > 0 ? Math.max(0.1, Math.min(window, musicLen - offset)) : window;

    const fades = [];
    const fadeIn = Math.max(0, Number(music.fadeIn) || 0);
    const fadeOut = Math.max(0, Number(music.fadeOut) || 0);
    if (fadeIn > 0) fades.push(`afade=t=in:d=${fadeIn.toFixed(2)}`);
    // The fade out is timed from the start of the trimmed section, not from the
    // start of the video, because asetpts has already put that section at zero.
    if (fadeOut > 0) {
      fades.push(`afade=t=out:st=${Math.max(0, bedLen - fadeOut).toFixed(2)}:d=${Math.min(fadeOut, bedLen).toFixed(2)}`);
    }
    const fadeStr = fades.length ? `,${fades.join(',')}` : '';

    // adelay wants milliseconds, once per channel. Left off entirely when the
    // bed starts at the top, rather than written as a delay of zero.
    const ms = Math.round(startAt * 1000);
    const delay = ms > 0 ? `,adelay=${ms}|${ms}` : '';

    /*
     * apad rather than a second atrim: a music file shorter than the video
     * would otherwise end the mix early, since amix stops when its shortest
     * input does unless told otherwise. Padding with silence means the bed
     * simply runs out and the voice carries on.
     */
    F.push(
      `[${musicIdx}:a]${AUDIO_NORM},` +
      `atrim=start=${secs(offset)}:end=${secs(offset + window)},asetpts=PTS-STARTPTS,` +
      `volume=${volume.toFixed(3)}${fadeStr}${delay},` +
      `apad=whole_dur=${secs(duration)}[bed]`
    );

    if (music.duck !== false) {
      /*
       * The voice is needed in two places at once, so it is split in two.
       *
       * asplit is not a nicety here. A filter output in ffmpeg can only be
       * consumed once, and the voice is both the thing mixed into the result
       * and the thing the compressor listens to. Wire the same label into both
       * and the graph is rejected. Wire the compressor's own output back into
       * the mix instead and the voice arrives already squashed by itself.
       *
       * Order matters twice over. [vkey] is the second input to
       * sidechaincompress because that filter turns its first input down
       * according to its second. And [vmix] is the first input to amix because
       * amix=duration=first takes its length from that one, and the voice is
       * what decides how long the finished sound is.
       */
      F.push('[voice]asplit[vmix][vkey]');
      F.push(`[bed][vkey]${duckFilter(measurements.voiceLevel)}[ducked]`);
      F.push('[vmix][ducked]amix=inputs=2:duration=first:normalize=0[mixed]');
    } else {
      // normalize=0 on purpose. Left to itself amix divides by the number of
      // inputs, which would halve the voice the moment a bed is added.
      F.push('[voice][bed]amix=inputs=2:duration=first:normalize=0[mixed]');
    }
    aout = 'mixed';
  }

  if (job.normalise !== false) {
    // One pass, at the very end, over whatever the sound finally is. Measuring
    // the voice before the bed is mixed in would land the voice on target and
    // the finished file above it.
    // loudnorm works at 192kHz and hands that rate on, and the aac encoder
    // then settles on 96kHz, so the rate is set back here or every file this
    // writes is double the rate of its input.
    F.push(`[${aout}]${LOUDNORM}${measurements.quietStart ? quietStart(measurements.quietStart) : ''},aresample=${AUDIO_RATE}[aout]`);
    aout = 'aout';
  }

  /*
   * The picture is copied, not re-encoded.
   *
   * This app has no opinion about the picture, and re-encoding it would throw
   * quality away, take a hundred times as long, and change a file the person
   * did not ask to have changed. Copying is the only defensible answer.
   *
   * The two ways it is dropped instead are different questions with the same
   * answer. There may be no picture to keep, which is a fact about the file.
   * Or the sound may have been asked for on its own, which is a decision, and
   * it is plan.js that holds it so that the window, this and the command line
   * cannot disagree about what an m4a means.
   */
  const keepVideo = measurements.hasVideo !== false && !plan.isAudioOnly(job);
  const filter = F.join(';');

  const args = [
    '-hide_banner', '-nostats', '-progress', 'pipe:1', '-y',
    ...inputArgs,
    // With the voice read from the cleaned file, the video's own sound goes to
    // nowhere, so a .ts or .mts is still timed from where the file starts.
    ...(enhanced && hasAudio ? ['-map', '0:a:0', '-c', 'copy', ...(limit ? ['-t', String(limit)] : []), '-f', 'null', '-'] : []),
    '-filter_complex', filter,
    // The picture by its own stream number when it is known: "0:v:0" is the
    // first video stream of any kind, and a cover can be listed ahead of the
    // picture.
    ...(keepVideo ? ['-map', Number.isInteger(measurements.videoIndex) ? `0:${measurements.videoIndex}` : '0:v:0'] : []),
    '-map', `[${aout}]`,
    ...(keepVideo ? ['-c:v', 'copy'] : ['-vn']),
    // A lossless run (the command line's --lossless, for a file that another
    // tool will work on next) writes the sound as ALAC instead of aac. The
    // picture is copied either way, so the sound is the only thing that could
    // lose anything, and ALAC goes in all four containers without a second
    // set of container options.
    // The codec is ALAC or FLAC, whichever the caller read from the switch
    // (switches.js, LOSSLESS_CODEC) or the run's own flag; FLAC only where the
    // container takes it, else ALAC. Nothing named means ALAC.
    ...(o.lossless ? losslessArgs(job.output && job.output.format, o.losslessCodec) : ['-c:a', 'aac', '-b:a', `${o.audioKbps}k`]),
    '-movflags', '+faststart',
    // A preview writes only the start. The filter graph above still uses the
    // whole file's measurements, so the start sounds like the real result.
    ...(limit ? ['-t', String(limit)] : []),
  ];

  return { args, filter, durationSec: limit && duration > 0 ? Math.min(duration, limit) : duration };
}

/*
 * PURE. The sound codec arguments for a lossless run. FLAC is given a block
 * size of its own: the loudness filter hands the encoder frames far longer
 * than FLAC's largest block, and without one it refuses to open.
 */
function losslessArgs(format, codec) {
  const got = plan.losslessCodecFor(format, codec).codec;
  return got === 'flac' ? ['-c:a', 'flac', '-frame_size', '4096'] : ['-c:a', got];
}

/*
 * PURE. Getting the voice out on its own, for the extra cleanup pass.
 *
 * 48kHz stereo signed 16 bit wav, because that is what the pass reads and
 * writes, and because coming back in at the working rate means the cleaned
 * file drops into the graph with nothing else done to it.
 *
 * The channel repair and the hum notches are applied here rather than afterwards. A model handed a
 * track that is silent on one side treats the silence as something to work on,
 * and the repair is free at this point since the sound is being rewritten
 * anyway. buildProcess knows this and does not repeat it.
 *
 * -map 0:a:0 rather than letting ffmpeg choose: a camera that records a second
 * ambient track should not change which voice gets cleaned up depending on
 * which stream ffmpeg happens to rate highest.
 */
function buildVoiceExtract(job = {}, measurements = {}, wavPath, opts = {}) {
  const limit = limitOf(opts.limitSec);
  const videoPath = job.video;
  if (!videoPath) throw new Error(say().t('There is no video to listen to'));
  if (!wavPath) throw new Error(say().t('Nowhere to put the sound'));

  const fix = job.repairChannels === false ? null : channelFixFilter(measurements.channelFix);
  const before = [FROM_START, fix, plan.humFilter(job, measurements)].filter(Boolean).join(',');

  return {
    args: [
      '-hide_banner', '-nostats', '-progress', 'pipe:1', '-y',
      // An input-side limit, so a long file is read only as far as the preview.
      ...(limit ? ['-t', String(limit)] : []),
      '-i', named(videoPath),
      '-vn', '-map', '0:a:0',
      '-af', before,
      '-ar', String(AUDIO_RATE), '-ac', '2',
      '-c:a', 'pcm_s16le', '-f', 'wav',
      wavPath,
      // The picture, copied to nowhere: with it dropped unread, a .ts or .mts
      // file is timed from where its sound starts instead of where the file does.
      ...(measurements.hasVideo ? ['-map', Number.isInteger(measurements.videoIndex) ? `0:${measurements.videoIndex}` : '0:V:0', '-c', 'copy', '-f', 'null', '-'] : []),
    ],
    durationSec: (Number(measurements.duration) || 0) > 0 && limit
      ? Math.min(Number(measurements.duration), limit)
      : Number(measurements.duration) || 0,
  };
}

// ---------- reading the files ----------

// The programs measuring right now, so a command line that is told to stop can
// end them. A run in the window hands its own stop handle (ctl) down instead,
// so that Stop ends its measuring and leaves any other alone.
const measuring = new Set();
let abandoned = false;

function measure(bin, args, options, ctl) {
  const child = spawn(bin, args, { windowsHide: true, ...options });
  measuring.add(child);
  if (ctl) ctl.child = child;
  child.on('close', () => { measuring.delete(child); if (ctl && ctl.child === child) ctl.child = null; });
  return child;
}

/** For a process about to exit: end the measuring, and start and answer no more of it. */
function abandon() {
  abandoned = true;
  for (const child of measuring) child.kill('SIGKILL');
}

function runCapture(bin, args, ctl) {
  return new Promise((resolve) => {
    if (abandoned) return;
    const child = measure(bin, args, {}, ctl);
    let out = '';
    let err = '';
    if (child.stdout) child.stdout.on('data', (c) => { out += c; });
    if (child.stderr) child.stderr.on('data', (c) => { err += c; });
    child.on('error', () => resolve({ code: -1, out: '', err: '' }));
    child.on('close', (code) => { if (!abandoned) resolve({ code, out, err }); });
  });
}

/*
 * Which channel actually carries the sound.
 *
 * Splits the stereo pair, measures each side, and reports a side only when one
 * is more than 12dB above the other. Below that they are both live and it is
 * just an unbalanced mix, which is not ours to fix. Above it, one channel is
 * silence with bleed on it, and every camera that does this does it the same
 * way every time.
 *
 * Needs ffmpeg rather than ffprobe, because it is a filter graph measurement.
 *
 * This is the same measurement a sibling app makes, on purpose, plus -vn and
 * -map 0:a:0: without them ffmpeg decoded the whole picture just to measure
 * the sound, and measured the audio stream with the most channels rather than
 * the first one, which is the one the export uses.
 */
async function probeChannelBalance(ffmpeg, file, ctl) {
  const { err } = await runCapture(ffmpeg, [
    '-i', named(file), '-vn', '-map', '0:a:0',
    '-af', 'channelsplit=channel_layout=stereo[l][r];[l]astats=metadata=1:reset=0[la];[r]astats=metadata=1:reset=0[ra];[la][ra]amix',
    '-f', 'null', '-',
  ], ctl);

  // ffmpeg tags every stat line with the filter instance that produced it:
  //   [Parsed_astats_1 @ ..] RMS level dB: -21.06
  // instance 1 is the left split, instance 2 the right.
  const byInstance = {};
  for (const line of String(err).split('\n')) {
    const m = line.match(/Parsed_astats_(\d+)[^\]]*\]\s*RMS level dB:\s*(-?inf|-?[0-9.]+)/);
    if (!m) continue;
    if (byInstance[m[1]] === undefined) {
      // ffmpeg prints -inf for a silent channel, so match the suffix. An exact
      // comparison against 'inf' lets '-inf' through to Number(), which gives
      // NaN, and every comparison against NaN is false, so a dead channel goes
      // undetected. That is the exact fault this function exists to catch.
      byInstance[m[1]] = m[2].endsWith('inf') ? -120 : Number(m[2]);
    }
  }

  const left = byInstance['1'];
  const right = byInstance['2'];
  if (left === undefined || right === undefined) return null;
  if (left - right > 12) return 'left';
  if (right - left > 12) return 'right';
  return null;
}

const SILENT_DB = -120;

/** The level under which this share of the moments lie. */
const levelAt = (levels, share) => Float64Array.from(levels).sort()[Math.floor((levels.length - 1) * share)];

/*
 * The first sound stream as [left, right]: the level in dB of each tenth of a
 * second. Null when ffmpeg would not decode it.
 */
function probeLevels(ffmpeg, file, ctl) {
  const RATE = 8000;
  const WINDOW = RATE / 10;
  return new Promise((resolve) => {
    if (abandoned) return;
    const child = measure(ffmpeg, [
      '-v', 'error', '-i', named(file), '-vn', '-map', '0:a:0',
      '-ac', '2', '-ar', String(RATE), '-f', 'f32le', '-',
    ], { stdio: ['ignore', 'pipe', 'ignore'] }, ctl);
    const sides = [[], []];
    const sum = [0, 0];
    let left = Buffer.alloc(0);
    let n = 0;
    child.stdout.on('data', (chunk) => {
      const bytes = left.length ? Buffer.concat([left, chunk]) : chunk;
      let at = 0;
      for (; at + 8 <= bytes.length; at += 8) {
        sum[0] += bytes.readFloatLE(at) ** 2;
        sum[1] += bytes.readFloatLE(at + 4) ** 2;
        if (++n < WINDOW) continue;
        for (const i of [0, 1]) {
          sides[i].push(sum[i] > 0 ? Math.max(SILENT_DB, 10 * Math.log10(sum[i] / n)) : SILENT_DB);
          sum[i] = 0;
        }
        n = 0;
      }
      left = bytes.subarray(at);
    });
    child.on('error', () => resolve(null));
    child.on('close', (code) => { if (!abandoned) resolve(code === 0 && sides[0].length ? sides : null); });
  });
}

/*
 * PURE. Has the quieter side something of its own to say, such as a second
 * person on a microphone of their own who speaks little? Over a whole file they
 * are as quiet as a dead channel, but while they talk their side is the louder
 * one. Bleed never is. Hiss and hum can be, in the other side's pauses, but
 * they do not rise above their own usual level. A moment counts when it is
 *   - 6 dB louder than the other side,
 *   - 10 dB above this side's own floor, and
 *   - within 30 dB of the other side's loud moments,
 * and it takes a second of them in all, so that a knock or two does not.
 */
function hasOwnSound(quiet, loud) {
  const floor = levelAt(quiet, 0.2);
  const reach = levelAt(loud, 0.98) - 30;
  return quiet.filter((q, i) => q > loud[i] + 6 && q > floor + 10 && q > reach).length >= 10;
}

/*
 * PURE. How loud the voice is where it is speaking, in dB, or null when there
 * is nothing to call a voice: next to silence, or a sound that never rises and
 * falls, such as the noise of a room, which the music must not duck under.
 */
function voiceLevelOf([left, right], fix) {
  const kept = fix === 'left' ? left : fix === 'right' ? right : left.map((l, i) => Math.max(l, right[i]));
  const top = levelAt(kept, 0.98);
  return top > -65 && top - levelAt(kept, 0.1) >= 10 ? top : null;
}

/*
 * Mains hum (hum.cjs): each side of the first sound stream on its own, as
 * samples at a low rate, ten minutes of it at most, since hum does not come and
 * go. A mix of the two sides would hear hum from a side the run throws away,
 * and lose hum that is in opposite phase on the two. Which side counts is
 * plan.js's decision. Null when ffmpeg would not decode it: the run then leaves
 * the sound as it is, or notches the frequency the person named.
 */
function probeHum(ffmpeg, file, channels, ctl) {
  const count = channels === 1 ? 1 : 2;
  return new Promise((resolve) => {
    if (abandoned) return;
    const child = measure(ffmpeg, [
      '-v', 'error', '-t', '600', '-i', named(file), '-vn', '-map', '0:a:0',
      '-ac', String(count), '-ar', String(HUM_RATE), '-f', 'f32le', '-',
    ], { stdio: ['ignore', 'pipe', 'ignore'] }, ctl);
    const chunks = [];
    child.stdout.on('data', (c) => chunks.push(c));
    child.on('error', () => resolve(null));
    child.on('close', (code) => {
      if (abandoned) return undefined;
      if (code !== 0) return resolve(null);
      const bytes = Buffer.concat(chunks);
      const frames = Math.floor(bytes.length / (4 * count));
      resolve({
        sides: Array.from({ length: count }, (_, side) => {
          const samples = new Float32Array(frames);
          for (let i = 0; i < frames; i++) samples[i] = bytes.readFloatLE((i * count + side) * 4);
          return detectHum(samples);
        }),
      });
    });
  });
}

async function probeOne(ffprobe, file, ctl) {
  // ffprobe answers an empty file with "Invalid data found", which says
  // nothing about what is wrong with it.
  try {
    if (fs.statSync(file).size === 0) {
      throw Object.assign(new Error(say().t('{name} is empty: there is nothing in the file to read. It may be a download that did not finish.', { name: path.basename(file) })), { empty: true });
    }
  } catch (err) {
    if (err.empty) throw err;
  }
  const { code, out, err } = await runCapture(ffprobe, [
    '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', named(file),
  ], ctl);
  if (code !== 0) {
    // ffprobe's own lines carry a demuxer tag and a memory address
    // ("[mov,mp4,... @ 0x1234] moov atom not found"), which changes every run
    // and means nothing to a person or a script. Keep its last plain line, the
    // reason, without the path it repeats, and say it once.
    const plain = String(err).split('\n').map((l) => l.trim())
      .filter((l) => l && !/^\[[^\]]* @ 0x[0-9a-f]+\]/i.test(l));
    const last = plain.length ? plain[plain.length - 1] : '';
    const reason = last.startsWith(`${named(file)}: `) ? last.slice(named(file).length + 2) : last;
    // The commonest raw line, said the way a person would.
    const said = /^invalid data found when processing input$/i.test(reason)
      ? say().t('it is not a video or sound file, or it is damaged or cut short')
      : reason;
    throw new Error(said
      ? say().t('{name} could not be read as a video or sound file: {reason}', { name: path.basename(file), reason: said })
      : say().t('{name} could not be read as a video or sound file.', { name: path.basename(file) }));
  }

  const info = JSON.parse(out);
  // Some files ffprobe opens are not videos at all, and used to come back as
  // "There is no sound in this video", which sent people looking for a music
  // bed: a still picture (image2, or a *_pipe image format), and plain text,
  // which its tty demuxer reads as ANSI art.
  const formatName = String((info.format && info.format.format_name) || '');
  if (formatName === 'tty') {
    throw new Error(say().t('{name} could not be read as a video or sound file: it holds text, not a picture or sound.', { name: path.basename(file) }));
  }
  if (formatName === 'image2' || /_pipe$/.test(formatName)) {
    throw new Error(say().t('{name} is a picture, not a video or sound file.', { name: path.basename(file) }));
  }
  // Cover art in an mp3 or m4a is a video stream marked attached_pic. It is
  // not a picture to keep, and counting it copied the cover into an "MP4 video".
  const video = (info.streams || []).find((s) => s.codec_type === 'video'
    && !(s.disposition && s.disposition.attached_pic));
  const audio = (info.streams || []).find((s) => s.codec_type === 'audio');

  return {
    width: video ? Number(video.width) || 0 : 0,
    height: video ? Number(video.height) || 0 : 0,
    duration: Number(info.format && info.format.duration) || 0,
    // The sound's own length, when the file says it: a container can run on
    // past its last sample (a long black tail, a wrong header).
    audioDuration: audio ? Number(audio.duration) || 0 : 0,
    hasVideo: Boolean(video),
    // Which stream is the picture, so a cover listed ahead of it is not the
    // one that gets copied, and what it is encoded as, so a container that
    // cannot hold it is said before ffmpeg fails at the header.
    videoIndex: video && Number.isInteger(video.index) ? video.index : null,
    videoCodec: video ? String(video.codec_name || '') : null,
    hasAudio: Boolean(audio),
    channels: audio ? Number(audio.channels) || 0 : 0,
    audioCodec: audio ? String(audio.codec_name || '') : null,
    sampleRate: audio ? Number(audio.sample_rate) || 0 : null,
    channelFix: null,
  };
}

/**
 * Measure everything a job reads, once.
 *
 * `bins` is the ffprobe path, or { ffprobe, ffmpeg, deepFilter } when the
 * caller can supply more. The channel repair check is a filter graph
 * measurement and ffprobe cannot run one, so given ffprobe alone the video
 * comes back with channelFix null and the run simply leaves the sides as
 * recorded.
 *
 * With a `ctl`, cancelling it ends the measuring and this throws, `cancelled`.
 */
async function probe(bins, job, ctl) {
  const ffprobe = typeof bins === 'string' ? bins : bins.ffprobe;
  const ffmpeg = typeof bins === 'string' ? null : bins.ffmpeg;
  const deepFilter = typeof bins === 'string' ? null : bins.deepFilter;

  // What a stopped program leaves behind is no measurement, so it is never read.
  const unlessStopped = async (step) => {
    try {
      return await step;
    } finally {
      if (ctl && ctl.cancelled) throw Object.assign(new Error(say().t('Cancelled')), { cancelled: true });
    }
  };

  const m = await unlessStopped(probeOne(ffprobe, job.video, ctl));
  if (m.hasAudio && ffmpeg) {
    m.channelFix = await unlessStopped(probeChannelBalance(ffmpeg, job.video, ctl));
    // A closer look, only where its answer is used: a side that seems dead, or
    // music that has to get out of the voice's way.
    const levels = m.channelFix || musicFor(job) ? await unlessStopped(probeLevels(ffmpeg, job.video, ctl)) : null;
    if (levels && m.channelFix) {
      const [loud, quiet] = m.channelFix === 'left' ? levels : [levels[1], levels[0]];
      if (hasOwnSound(quiet, loud)) m.channelFix = null;
    }
    if (levels && musicFor(job)) {
      m.voiceLevel = voiceLevelOf(levels, m.channelFix);
      m.voiceVeryQuiet = m.voiceLevel < QUIET_VOICE_DB - 6;
    }
    // Looked for whatever the job says, so a measurement kept by the window
    // still answers after the setting is changed.
    m.hum = await unlessStopped(probeHum(ffmpeg, job.video, m.channels, ctl));
  }

  const music = musicFor(job);
  if (music && music.path) {
    const mm = await unlessStopped(probeOne(ffprobe, music.path, ctl));
    // The fade out is timed to where the sound really stops, so the audio
    // stream's own length wins over the container's when it is shorter.
    const own = mm.audioDuration > 0 && (mm.duration <= 0 || mm.audioDuration < mm.duration) ? mm.audioDuration : mm.duration;
    m.music = { duration: own, hasAudio: mm.hasAudio };
  } else {
    m.music = null;
  }

  m.hasEnhancer = hasEnhancer(deepFilter);
  return m;
}

// ---------- the room noise engine, with the built-in filter as its fallback ----------

/**
 * Is the extra cleanup pass installed?
 *
 * The whole app works without it. The chain, the channel repair, the loudness
 * and the music bed are all ffmpeg and nothing else, and this one pass is the
 * only thing that would ever need a second binary shipped alongside. So its
 * absence is not an error anywhere: it is a question asked here, answered
 * honestly, and reported to the person as a note rather than a failure.
 *
 * A path with a separator in it is checked on disk, because that is a path
 * somebody meant. A bare name is assumed to be on PATH and left to spawn to
 * resolve, since there is no cheap way to answer that here and guessing wrong
 * in that direction only costs a clear error later.
 */
function hasEnhancer(bin) {
  if (!bin || typeof bin !== 'string') return false;
  if (bin.indexOf('/') < 0 && bin.indexOf('\\') < 0) return true;
  try {
    return fs.existsSync(bin);
  } catch {
    return false;
  }
}

// ---------- running things ----------

function run(bin, args, { onProgress, durationSec, ctl } = {}) {
  return new Promise((resolve, reject) => {
    // Stop pressed while nothing was running (during the measuring, or between
    // two steps) set the flag with no child to kill, and the next step then
    // ran to the end. Refused here, before it spawns.
    if (ctl && ctl.cancelled) return reject(Object.assign(new Error(say().t('Cancelled')), { cancelled: true }));
    const child = spawn(bin, args, { windowsHide: true });
    if (ctl) ctl.child = child;
    let stderr = '';

    if (child.stdout) {
      child.stdout.on('data', (chunk) => {
        if (!onProgress || !durationSec) return;
        // -progress emits key=value lines, which beats scraping the banner.
        for (const line of String(chunk).split('\n')) {
          const m = /^out_time_us=(\d+)/.exec(line.trim());
          if (m) onProgress(Math.max(0, Math.min(1, Number(m[1]) / 1e6 / durationSec)));
        }
      });
    }

    // Keep the tail only. A failing run says why in the last few lines and a
    // working one can produce megabytes we would otherwise hold in memory.
    if (child.stderr) child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-8000); });

    child.on('error', reject);
    child.on('close', (code) => {
      if (ctl) ctl.child = null;
      if (ctl && ctl.cancelled) return reject(Object.assign(new Error(say().t('Cancelled')), { cancelled: true }));
      if (code !== 0) {
        const why = stderr.trim().split('\n').filter(Boolean).slice(-3).join('\n');
        return reject(Object.assign(new Error(why || say().t('That step exited with {code}', { code })), { code, stderr }));
      }
      resolve(stderr);
    });
  });
}

/** How loud the voice and music are together, when their first three seconds are much quieter than that; else null. */
async function probeQuietStart(ffmpeg, job, measurements, opts, onProgress) {
  if (!musicFor(job) || job.normalise === false || measurements.hasAudio === false) return null;
  const { args, filter, durationSec } = buildProcess({ ...job, normalise: false }, measurements, opts);
  const said = await run(ffmpeg, [
    ...args.slice(0, args.indexOf('-filter_complex')),
    '-filter_complex', `${filter};[mixed]asplit[top][all];[top]atrim=end=3.05,ebur128[start];[all]ebur128=framelog=quiet[out]`,
    // Two outputs, not one thrown away inside: with a short clip the ffmpeg for Linux crashes on that.
    '-map', '[out]', '-f', 'null', '-', '-map', '[start]', '-f', 'null', '-',
  ], { durationSec, ctl: opts.ctl, onProgress });
  // The last reading of the three seconds; one that is not there, or silence, is no quiet start.
  const top = Number(([...said.matchAll(/ S:\s*(-[\d.]+) /g)].pop() || [])[1]);
  // Each of the two sums up at the end; the whole is the louder one.
  const whole = Math.max(...[...said.matchAll(/^\s+I:\s+(-?[\d.]+) LUFS/gm)].map((m) => Number(m[1])));
  return top > -70 && top < whole - QUIET_START_DB ? whole : null;
}

/**
 * Run the extra cleanup pass over the voice, if it is installed.
 *
 * Returns { path, workDir } for the cleaned wav, or null when the pass is not
 * there. The caller is responsible for removing workDir; process() does it in
 * a finally, so a cancelled run cleans up too.
 *
 * Two different absences, treated differently on purpose. A pass that is not
 * installed is not a failure, so this returns null and everything else carries
 * on: that is the seam that keeps the app from depending on it. A pass that is
 * installed and then fails is a failure, and it is raised; process() catches it
 * and falls back to the built-in filter, and says so in its result.
 */
async function enhance(bins = {}, job = {}, measurements = {}, opts = {}, onProgress = () => {}) {
  const deepFilter = bins.deepFilter;
  if (!hasEnhancer(deepFilter)) return null;
  if (measurements.hasAudio === false) return null;

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'justsound-'));
  const raw = path.join(workDir, 'voice.wav');
  const cleanDir = path.join(workDir, 'clean');
  fs.mkdirSync(cleanDir, { recursive: true });

  try {
    const extract = buildVoiceExtract(job, measurements, raw, { limitSec: opts.limitSec });
    await run(bins.ffmpeg, extract.args, {
      durationSec: extract.durationSec,
      ctl: opts.ctl,
      onProgress: (v) => onProgress({ stage: say().t('Reading the voice'), progress: v }),
    });

    // The one number the pass is given, and the only thing about this job it
    // ever sees. It writes its result into cleanDir under the same file name.
    const db = plan.attenuationDb((job.voice || {}).noise);
    await run(deepFilter, ['-a', String(db), '-o', cleanDir, raw], {
      ctl: opts.ctl,
      onProgress: () => onProgress({ stage: say().t('Cleaning the voice up'), progress: 0.5 }),
    });

    const cleaned = path.join(cleanDir, path.basename(raw));
    if (!fs.existsSync(cleaned)) throw new Error(say().t('The extra cleanup finished without producing a file'));
    return { path: cleaned, workDir };
  } catch (err) {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch { /* nothing to clean */ }
    throw err;
  }
}

// ---------- doing the work ----------

/**
 * Work on the sound and write the result.
 *
 * bins      { ffmpeg, ffprobe, deepFilter }, and deepFilter may be missing
 * opts.out  where the finished file goes
 *
 * Two safety rules apply here and are deliberately not delegated: the never
 * overwrite guarantee is worth more than the cost of checking it twice, and a
 * check that only happens in plan.js stops happening the day something calls
 * the engine directly.
 *
 *   1. The destination is put to plan.isSafeOutput before anything is spawned.
 *      Neither the video nor the music file is ever the destination.
 *   2. ffmpeg writes to a temp name beside the destination, which is then
 *      renamed into place. Cancelling or crashing halfway leaves a part file,
 *      never a truncated file sitting where a finished one was. If the
 *      destination appears in the meantime the rename is abandoned rather than
 *      forced.
 *
 * The temp file sits in the destination folder rather than the system temp
 * folder on purpose: rename is only atomic within one filesystem, and moving a
 * finished video across volumes is both slow and interruptible, which is the
 * exact thing being avoided. It keeps the destination's own extension too,
 * because ffmpeg picks the container from the name it is writing to, and a
 * temp file called .part.mp4 would put an mp4 inside a file named .mkv.
 */
async function process(bins = {}, job = {}, measurements = {}, opts = {}, onProgress = () => {}) {
  if (!opts.out) throw new Error(say().t('Nowhere to save to'));
  let out = opts.out;

  const problems = plan.validate(job, measurements).filter((p) => p.level === 'error');
  if (problems.length) throw new Error(problems[0].message);

  const sources = plan.inputPaths(job);
  if (!plan.isSafeOutput(out, sources)) {
    throw new Error(say().t('That would write over one of the files this is reading'));
  }
  if (fs.existsSync(out)) throw new Error(say().t('There is already a file there'));

  // A finished file always carries its format's extension: a bare name gets it
  // here rather than being written with none, and a name that says another
  // format is refused. Everything after this works on the settled name.
  const settled = plan.settleOutput(out, (job.output || {}).format);
  if (settled.error) throw new Error(settled.error);
  out = settled.path;
  if (!plan.isSafeOutput(out, sources)) {
    throw new Error(say().t('That would write over one of the files this is reading'));
  }
  if (fs.existsSync(out)) throw new Error(say().t('There is already a file there'));

  const ctl = opts.ctl || control();
  const voice = job.voice || {};
  // The extra program is used when it is installed and room noise is asked for;
  // otherwise the model built into ffmpeg's own filter does the work.
  const wants = plan.wantsNoiseCleanup(voice);

  let cleaned = null;
  let fallback = null;
  try {
    // Anything that depends only on the measurements fails here, before the
    // slow cleanup pass has run, rather than after it.
    buildProcess(job, measurements, { ...opts, enhancedAudio: null, noiseModel: bins.noiseModel || null });
    if (wants) {
      try {
        cleaned = await enhance(bins, job, measurements, { ctl, limitSec: opts.limitSec }, onProgress);
      } catch (err) {
        // deep-filter is the room-noise engine, and the built-in filter is its
        // fallback: if it will not start or fails, the model ffmpeg reads does
        // the job instead and the result says so. A cancel is still a cancel,
        // and with no model to fall back on the failure stands.
        if (err.cancelled || !bins.noiseModel) throw err;
        fallback = say().t('The room noise engine did not run, so the built-in filter took the noise out instead');
      }
    }

    const how = { ...opts, enhancedAudio: cleaned ? cleaned.path : null, noiseModel: bins.noiseModel || null };
    // The whole file when it can be read, so a preview of the start sounds like the real result.
    const quiet = await probeQuietStart(bins.ffmpeg, job, measurements, { ...how, ctl, ...(cleaned ? {} : { limitSec: undefined }) },
      (v) => onProgress({ stage: say().t('Reading the voice'), progress: v }));
    const built = buildProcess(job, { ...measurements, quietStart: quiet }, how);

    const dir = path.dirname(out);
    // This function is called process, which shadows the global of that name
    // inside this module, so the process id has to be reached for by hand.
    const pid = globalThis.process.pid;
    const ext = path.extname(out);
    const tmp = path.join(dir, `.justsound-${pid}-${Date.now()}.part${ext}`);

    try {
      await run(bins.ffmpeg, [...built.args, tmp], {
        durationSec: built.durationSec,
        ctl,
        onProgress: (v) => onProgress({ stage: say().t('Working on the sound'), progress: v }),
      });
    } catch (err) {
      // A failed or cancelled run leaves a part file worth nothing, and it is
      // the only thing this function ever deletes at the destination.
      try { fs.unlinkSync(tmp); } catch { /* already gone, or never written */ }
      throw err;
    }

    /*
     * Last look before the move.
     *
     * If something else claimed the name while ffmpeg was working, stop. The
     * finished file is right there in the temp file and can be moved by hand;
     * whatever appeared at the destination may be the only copy of itself. So
     * the part file is deliberately left in place here rather than cleaned up,
     * and the message says where it is.
     */
    if (fs.existsSync(out)) {
      throw Object.assign(
        new Error(say().t('Something else wrote to {name} while this was running, so it was left alone. Your file is at {path}', { name: path.basename(out), path: tmp })),
        { partial: tmp }
      );
    }
    fs.renameSync(tmp, out);
  } finally {
    if (cleaned) {
      try { fs.rmSync(cleaned.workDir, { recursive: true, force: true }); } catch { /* nothing to clean */ }
    }
  }

  onProgress({ stage: say().t('Done'), progress: 1 });
  // What actually ran: the extra program when it produced a cleaned file, the
  // built-in filter when it was given a model and the video has sound for it
  // to work on, and neither when there was no audio stream to clean.
  const engineUsed = cleaned ? 'deep-filter' : (wants && bins.noiseModel && measurements.hasAudio !== false ? 'built-in' : null);
  return { path: out, enhanced: engineUsed !== null, engine: engineUsed, ...(fallback ? { fallback } : {}) };
}

module.exports = {
  AUDIO_RATE,
  AUDIO_NORM,
  LOUDNORM,
  DUCK,
  QUIET_VOICE_DB,
  DEFAULTS,
  buildProcess,
  buildVoiceExtract,
  channelFixFilter,
  hasEnhancer,
  probe,
  probeChannelBalance,
  abandon,
  enhance,
  process,
  control,
};
