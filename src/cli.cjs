#!/usr/bin/env node
'use strict';

/*
 * Just Sound on the command line.
 *
 * The decisions live in plan.js and the ffmpeg work in engine.cjs, neither of
 * which knows anything about Electron, so this is a wrapper rather than a
 * second implementation. The app and this produce identical output for
 * identical input, which is the whole reason those two modules are kept
 * Electron free.
 *
 * The result path goes to stdout so it pipes, and progress goes to stderr, so
 * a script can tell the two apart as easily as a person can. With --json,
 * stdout carries JSON lines instead (the shared contract,
 * section 4), and --describe says all of this as JSON (section 3).
 */

const fs = require('node:fs');
const path = require('node:path');

const plan = require('./plan.js');
const engine = require('./engine.cjs');
const binaries = require('./binaries.cjs');
const where = require('./kit/binaries.cjs');
const { scan, places, passedOver, VIDEO: VIDEO_EXTENSIONS } = require('./scan.cjs');
// samePath ignores case where a Mac or Windows drive does, so CLIP.MP4 is not
// waved through as a place to write over clip.mp4.
const { oneOf, switchOn, samePath } = require('./kit/options.cjs');

const VERSION = require('../package.json').version;
// The kit it is built with, the one kit.lock names (the folder intake is the kit's).
const KIT = require('./kit/scan.cjs').VERSION;

// The lists a person picks from. They are keyed objects in plan.js so the app
// can show a label with each, and the names are all this needs.
const FORMATS = Object.keys(plan.OUTPUT_FORMATS);
// The command line may use the ffmpeg on PATH: the npm package carries none.
const tool = (name) => where.binary(name, { root: binaries.ROOT, allowPath: true });
const switches = require('./switches.js');

// With VIDEO_EXTENSIONS above, what the window's Open dialog offers, so the two
// agree about what goes in. Anything ffprobe can read is tried.
const AUDIO_EXTENSIONS = plan.SOUND_EXTENSIONS;

/*
 * A mistake in what was asked for, rather than in the work: exit 2, and
 * nothing was started (CONTRACT.md section 5).
 */
class UsageError extends Error {}

/*
 * Every option, once. --help is printed from this and --describe is built from
 * it, so the two cannot drift apart (CONTRACT.md section 3). The group decides
 * which heading it sits under in --help, and the help text is wrapped there.
 */
const D = plan.DEFAULT_VOICE;
const OPTIONS = [
  { group: 'voice', flags: ['--noise'], name: 'noise', metavar: '0-100', type: 'number', default: D.noise,
    help: `how much room noise to take out, and it turns room noise on: a run without --noise leaves the room as recorded. 0 is off. About ${D.noise} suits most rooms. Done by deep-filter when it is there (the desktop app carries it), otherwise by the noise filter built into ffmpeg, with its model carried with this program, so nothing else needs installing. See "Room noise" below.` },
  { group: 'voice', flags: ['--clarity'], name: 'clarity', metavar: '0-100', type: 'number', default: D.clarity,
    help: `boxy mids down, consonants up, with a deesser riding up alongside so it does not turn harsh. Default ${D.clarity}.` },
  { group: 'voice', flags: ['--evenness'], name: 'evenness', metavar: '0-100', type: 'number', default: D.evenness,
    help: `how hard the level is ridden. Default ${D.evenness}.` },
  { group: 'voice', flags: ['--warmth'], name: 'warmth', metavar: '0-100', type: 'number', default: D.warmth,
    help: `low body put back, because heavy cleanup thins a voice out. Default ${D.warmth}.` },
  { group: 'voice', flags: ['--no-voice'], name: 'no-voice', type: 'boolean',
    help: 'leave the voice exactly as recorded. Everything else below still happens.' },
  { group: 'voice', flags: ['--no-enhance'], name: 'no-enhance', type: 'boolean',
    help: 'leave the room noise in, even where a job file or --noise asks for it taken out.' },

  { group: 'repair', flags: ['--no-repair'], name: 'no-repair', type: 'boolean',
    help: 'do not fix a recording that landed on one channel. Left on, a side is only copied across when one channel is more than 12dB below the other, which is a camera fault rather than a mix.' },
  { group: 'repair', flags: ['--hum'], name: 'hum', metavar: 'auto|50|60|off', type: 'string', default: plan.DEFAULT_JOB.hum, values: plan.HUM_CHOICES,
    help: 'mains hum, the low buzz from a power supply or a cable. auto, the default, looks for it at 50 and 60 Hz and takes it and its harmonics out when it is there, and leaves a clean recording alone. It asks for the tone and at least one harmonic, steady all through, so a kick or bass loop is not mistaken for it; a faint hum under loud sound, or one with no harmonics, can be missed. 50 or 60 takes that one out whatever was found. off leaves it.' },
  { group: 'repair', flags: ['--no-normalise', '--no-normalize'], name: 'no-normalise', type: 'boolean',
    help: `do not set the loudness. Left on it lands on ${engine.LOUDNORM.replace('loudnorm=', '')}, which is what the video and music services normalise to anyway.` },

  { group: 'music', flags: ['--music'], name: 'music', metavar: 'path', type: 'path', default: null,
    help: 'the bed. Read, never written.' },
  { group: 'music', flags: ['--music-volume'], name: 'music-volume', metavar: 'n', type: 'number', default: plan.DEFAULT_MUSIC.volume,
    help: `0 to 1 as it is written (1 is full level, 0.25 a quarter), or a percentage: a number above 1 (25), or any number with a % sign (25%, and 1% is one hundredth). Default ${plan.DEFAULT_MUSIC.volume}.` },
  { group: 'music', flags: ['--music-start'], name: 'music-start', metavar: 't', type: 'time', default: 0,
    help: 'how far into the video the bed comes in. Seconds (90, 1.5), mm:ss or hh:mm:ss; not negative, and no "s" suffix.' },
  { group: 'music', flags: ['--music-offset'], name: 'music-offset', metavar: 't', type: 'time', default: 0,
    help: 'how far into the music file to start reading, so a bed can begin at the chorus rather than the count-in. Not the same thing as --music-start. Same time spellings.' },
  { group: 'music', flags: ['--fade-in'], name: 'fade-in', metavar: 't', type: 'time', default: 0,
    help: 'how long to fade in, timed from where the bed comes in. Seconds, mm:ss or hh:mm:ss.' },
  { group: 'music', flags: ['--fade-out'], name: 'fade-out', metavar: 't', type: 'time', default: 0,
    help: 'how long to fade out, timed to the end of the bed: the end of the video, or the end of the music file if that comes first. Seconds, mm:ss or hh:mm:ss.' },
  { group: 'music', flags: ['--no-duck'], name: 'no-duck', type: 'boolean',
    help: 'do not pull the music down when somebody speaks. A bed that does not get out of the way is the most common reason a video sounds amateurish, so think twice.' },

  { group: 'output', flags: ['-o', '--output', '--out'], name: 'output', metavar: 'path', type: 'path', default: null,
    help: `where to write, for one file (several files, or a folder, are not given -o). Defaults to a new name beside the input (or in the job's "output"."dir"), name-sound.mp4, then "name-sound 2.mp4" if that is taken. Never the input, never the music, and never a file that is already there: it refuses instead of overwriting. Its extension picks the format, so it must be one of ${FORMATS.map((f) => '.' + f).join(', ')}. Not "-": this writes a file, not a stream.` },
  { group: 'output', flags: ['--format'], name: 'format', metavar: 'name', type: 'string', default: plan.DEFAULT_FORMAT, values: FORMATS,
    help: `one of ${FORMATS.join(', ')}. The three video ones copy the picture across untouched. m4a writes the sound on its own, which is what to reach for when the point was never the picture.` },
  { group: 'output', flags: ['--beside'], name: 'beside', type: 'boolean',
    help: 'with a folder, save each result beside its original as name-sound instead of in a new "folder (sound)".' },
  { group: 'output', flags: ['--lossless'], name: 'lossless', type: 'boolean',
    help: 'write the sound as ALAC, which loses nothing, instead of aac, for a file another tool will work on next. The picture is copied either way. --lossless-codec flac writes FLAC instead.' },
  { group: 'output', flags: ['--lossless-codec'], name: 'lossless-codec', metavar: 'name', type: 'string', default: switches.LOSSLESS_CODEC, values: plan.LOSSLESS_CODECS,
    help: 'with --lossless, which lossless codec: alac, which every format takes, or flac, which only mkv and mp4 take (mov and m4a get alac, and a note says so).' },
  { group: 'output', flags: ['--default-output'], name: 'default-output', metavar: 'name', type: 'string', default: switches.DEFAULT_OUTPUT, values: plan.DEFAULT_OUTPUTS,
    help: 'what to write when no --format or -o extension says. follow, the default, gives each file its own kind: the same container when it can be written (.mp4, .mov, .mkv, .m4a), otherwise m4a for another sound file and mp4 for another video. m4a (always sound only) or mp4 (always mp4) fix it for this run; nothing is saved. A file counts as sound by its extension.' },
  { group: 'output', flags: ['--job'], name: 'job', metavar: 'path|-', type: 'path', default: null,
    help: 'read the whole job from JSON instead of from flags, "-" for standard input, which is how this composes with other tools. Flags given as well win, so a saved job can be re-run against another video or to another format without editing the file.' },
  { group: 'output', flags: ['--json'], name: 'json', type: 'boolean',
    help: 'results as JSON lines on stdout: a "result" line with "path", "format", "enhanced" and "notes", or an "error" line, then a "done" line. A --dry-run result has "dryRun", "enhancer" and "command" and no "enhanced" or "bytes". The notes are there even with --quiet.' },
  { group: 'output', flags: ['--progress'], name: 'progress', type: 'boolean',
    help: 'with --json, progress as JSON lines on stderr.' },
  { group: 'output', flags: ['--dry-run'], name: 'dry-run', type: 'boolean',
    help: 'print what it would do and the ffmpeg command it would run, and then run nothing at all.' },
  { group: 'output', flags: ['--quiet'], name: 'quiet', type: 'boolean',
    help: 'nothing on stderr but errors.' },
  { group: 'output', flags: ['-h', '--help'], name: 'help', type: 'boolean', help: 'this, and nothing else.' },
  { group: 'output', flags: ['-V', '--version'], name: 'version', type: 'boolean', help: 'the version number.' },
  { group: 'output', flags: ['--describe'], name: 'describe', type: 'boolean', help: 'what this command line accepts, as JSON.' },
];

const GROUPS = [
  ['voice', 'The voice\n  Four settings from 0 to 100. Left alone they are what an ordinary room\n  recorded on an ordinary microphone wants.\n'],
  ['repair', 'Repairing and loudness'],
  ['music', 'Music under the speech'],
  ['output', 'Output'],
];

const EXIT = [
  { code: 0, meaning: 'Done.' },
  { code: 1, meaning: 'Failed. Nothing usable was written.' },
  { code: 2, meaning: 'Usage: a bad option, a bad job file, a missing input, or an output it will not write to. Nothing was started.' },
  { code: 3, meaning: 'Several files, and some were done and some failed. With one file this is not used.' },
  { code: 129, meaning: 'Stopped by a hang-up. Part files removed.' },
  { code: 130, meaning: 'Stopped with Ctrl-C. Part files removed.' },
  { code: 143, meaning: 'Stopped by a terminate signal. Part files removed.' },
];

/** Words into lines no wider than width. */
function wrap(text, width) {
  const lines = [];
  let line = '';
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > width) { lines.push(line); line = word; }
    else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
}

function renderOption(o) {
  const left = `  ${o.flags.join(', ')}${o.metavar ? ` <${o.metavar}>` : ''}`;
  const pad = ' '.repeat(24);
  const help = wrap(o.help, 54);
  if (left.length >= 23) return [left, ...help.map((l) => pad + l)].join('\n');
  return [left.padEnd(24) + help[0], ...help.slice(1).map((l) => pad + l)].join('\n');
}

function describe() {
  const pkg = require('../package.json');
  return {
    schema: 'ponderdev.cli-describe/1',
    name: 'justsound',
    product: 'Just Sound',
    version: VERSION,
    kit: KIT,
    licence: pkg.license,
    command: 'justsound',
    job: 'Make the audio in a video sound right: clean up the voice, repair a recording on one channel, set the loudness, and sit music under the speech.',
    network: false,
    accepts: {
      mediaTypes: ['video/*', 'audio/*'],
      extensions: [...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS],
    },
    emits: {
      mediaTypes: ['video/mp4', 'video/quicktime', 'video/x-matroska', 'audio/mp4'],
      extensions: FORMATS.map((f) => plan.OUTPUT_FORMATS[f].ext),
    },
    arguments: [{ name: 'file', type: 'path', required: true, repeatable: true, help: 'the video, or a sound file on its own, or several, or a folder of them (subfolders too). The first may come from the job file instead' }],
    options: OPTIONS.map(({ group, ...o }) => o),
    output: {
      default: 'name-sound.mp4 beside the input, or the extension of the chosen format',
      taken: 'name-sound 2.mp4, then 3, never over an existing file',
      several: 'each file worked on its own with the same settings; files named on their own beside their originals, a folder\'s into a new folder beside it, "folder (sound)" (then "folder (sound) 2"), subfolders mirrored, each named name-sound.mp4, the folder itself untouched; --beside puts every result beside its original instead; -o takes one file only',
      picture: 'copied, never re-encoded; m4a, and an input with no picture, carry sound only',
    },
    jobFile: {
      help: 'The same object the window uses. Every field is optional; flags given as well win.',
      example: {
        video: 'clip.mp4',
        voice: { enabled: true, enhance: false, ...plan.DEFAULT_VOICE },
        repairChannels: true,
        hum: 'auto',
        normalise: true,
        music: { ...plan.DEFAULT_MUSIC, path: 'bed.mp3' },
        output: { dir: null, format: plan.DEFAULT_FORMAT, path: null },
      },
    },
    result: {
      fields: {
        input: 'path', output: 'path', bytes: 'integer', path: 'path', format: 'string',
        enhanced: 'boolean', lossless: 'boolean', notes: 'string[]',
        dryRun: 'boolean', enhancer: 'path|null', command: 'string[]',
      },
    },
    needs: [
      { id: 'ffmpeg', kind: 'binary', bundled: 'in the desktop app; from a checkout or an npm install, ffmpeg and ffprobe from the PATH' },
      // The room noise engine. In the desktop app, not in the npm package (PLAN.md, decision 1).
      {
        id: binaries.ENHANCER, kind: 'binary', bundled: 'in the desktop app; from a checkout or an npm install, from the ffmpeg folder or the PATH', optional: true,
        detected: 'in the ffmpeg folder beside the app, or on the PATH',
        without: 'room noise is taken out by the filter built into ffmpeg, with a model that ships with this program',
      },
    ],
    io: {
      stdin: 'read only with --job -',
      stdout: 'the path written, one line; JSON lines with --json; the plan with --dry-run',
      stderr: 'progress, notes and messages for people; JSON progress lines with --json --progress',
    },
    exitCodes: EXIT,
    guarantees: [
      'never writes over an input or an existing file',
      'writes to a temporary name and renames it into place, so a stopped run leaves nothing half made; the one exception is when something else takes the output name during the run, and then the finished file is kept beside it and its path is said',
      'the picture is copied, never re-encoded',
      'nothing is uploaded',
    ],
  };
}

/* --- parsing ------------------------------------------------------------ */

/** Seconds from "12", "1:23" or "1:02:03.5". */
function parseTime(flag, text) {
  const time = plan.readTime(flag, text);
  if (time.error) throw new UsageError(time.error);
  return time.seconds;
}

/*
 * A number, refused rather than guessed at.
 *
 * The empty string is checked before Number sees it, because Number('') is 0
 * and Number(' ') is 0 as well. Without this, "--clarity ''" from a shell
 * variable that turned out to be empty would silently mean "no clarity at
 * all", which is a real setting and is not what anybody meant.
 */
function parseNumber(flag, text) {
  if (String(text).trim() === '') return NaN;
  return Number(text);
}

/** A 0 to 100 voice setting. Refused outside that, rather than quietly clamped. */
function parseSlider(flag, text) {
  const n = parseNumber(flag, text);
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    throw new UsageError(`${flag} ${text}: a number from 0 to 100.`);
  }
  return n;
}

/*
 * The music level, taken either way round.
 *
 * plan.js works in 0 to 1 and people write both "0.3" and "30". Anything above
 * 1 is read as a percentage, because a level of 30 in a scale that stops at 1
 * cannot have been meant literally, and silently clamping it to 1 would put
 * the bed over the voice at full volume.
 */
function parseVolume(flag, text) {
  const raw = String(text).trim();
  // A trailing percent sign is an explicit percentage, so "1%" is 0.01 where a
  // bare 1 is full level.
  const pct = raw.endsWith('%');
  const n = parseNumber(flag, pct ? raw.slice(0, -1) : raw);
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    throw new UsageError(`${flag} ${text}: 0 to 1, or a percentage from 0 to 100 (25 and 25% both mean a quarter).`);
  }
  return pct || n > 1 ? n / 100 : n;
}

function parseArgs(argv) {
  const parsed = {
    video: null, files: [], beside: false, voice: {}, music: {}, wantsMusic: false, output: null,
    format: null, repair: null, duck: null, hum: null, normalise: null, job: null, json: false,
    dryRun: false, quiet: false, progress: false, lossless: false,
    losslessCodec: switches.LOSSLESS_CODEC, defaultOutput: switches.DEFAULT_OUTPUT,
  };

  for (let i = 0; i < argv.length; i++) {
    let flag = argv[i];
    let inline = null;
    const eq = flag.indexOf('=');
    if (flag.startsWith('--') && eq > 2) {
      inline = flag.slice(eq + 1);
      flag = flag.slice(0, eq);
    }
    // A value that looks like a flag is refused rather than taken, so
    // "-o --quiet" from a shifted shell variable does not write a file called
    // --quiet and drop the flag. A lone "-" is a value (stdin for --job).
    const value = () => {
      if (inline !== null) return inline;
      if (++i >= argv.length) throw new UsageError(`${flag} needs a value.`);
      const next = argv[i];
      if (next.length > 1 && next.startsWith('-') && !/^-\d/.test(next)) {
        throw new UsageError(`${flag} needs a value, and "${next}" is another option. Use ${flag}=${next} if that really is the value.`);
      }
      return next;
    };

    const on = () => switchOn(flag, inline, UsageError);

    switch (flag) {
      case '--dry-run': parsed.dryRun = on(); break;
      case '--quiet': parsed.quiet = on(); break;
      case '--json': parsed.json = on(); break;
      case '--progress': parsed.progress = on(); break;
      case '--lossless': parsed.lossless = on(); break;
      // Read by main before this; here only so that =false is not an unknown option.
      case '--help': case '--version': case '--describe': on(); break;
      case '--lossless-codec': parsed.losslessCodec = oneOf('--lossless-codec', value(), plan.LOSSLESS_CODECS, UsageError); break;
      case '--default-output': parsed.defaultOutput = oneOf('--default-output', value(), plan.DEFAULT_OUTPUTS, UsageError); break;
      case '--beside': parsed.beside = on(); break;
      case '--job': parsed.job = value(); break;
      // --out as well, because that is what Just Fits and Just JPEG call it.
      case '-o': case '--out': case '--output': parsed.output = value(); break;
      case '--format': parsed.format = oneOf('--format', value(), FORMATS, UsageError); break;

      case '--no-voice': parsed.voice.enabled = !on(); break;
      case '--no-enhance': parsed.voice.enhance = !on(); break;
      case '--noise': case '--clarity': case '--evenness': case '--warmth':
        parsed.voice[flag.slice(2)] = parseSlider(flag, value());
        break;

      case '--no-repair': parsed.repair = !on(); break;
      case '--hum': parsed.hum = oneOf('--hum', value(), plan.HUM_CHOICES, UsageError); break;
      // Both spellings, because refusing one of them would be a joke at the
      // expense of whoever typed it, and this is the one flag people will
      // reach for in a hurry.
      case '--no-normalise': case '--no-normalize': parsed.normalise = !on(); break;

      case '--music':
        parsed.wantsMusic = true;
        parsed.music.path = value();
        break;
      case '--music-volume': parsed.music.volume = parseVolume(flag, value()); break;
      case '--music-start': parsed.music.startAt = parseTime(flag, value()); break;
      case '--music-offset': parsed.music.offset = parseTime(flag, value()); break;
      case '--fade-in': parsed.music.fadeIn = parseTime(flag, value()); break;
      case '--fade-out': parsed.music.fadeOut = parseTime(flag, value()); break;
      // Off (--no-duck=false) asks for no bed of its own, it only beats a job file.
      case '--no-duck':
        if (on()) parsed.music.duck = false;
        else { delete parsed.music.duck; parsed.duck = true; }
        break;

      default:
        if (flag === '-') {
          throw new UsageError('This reads a file, not standard input: name the video. "--job -" reads a job from standard input.');
        }
        if (flag.startsWith('-')) throw new UsageError(`Unknown option "${flag}". Try --help.`);
        parsed.files.push(flag);
        if (!parsed.video) parsed.video = flag;
    }
  }

  // Every music flag implies a bed was wanted, so "--music-volume 0.2" with no
  // file is reported as a missing file rather than silently doing nothing.
  if (Object.keys(parsed.music).length) parsed.wantsMusic = true;
  return parsed;
}

/* --- building the job --------------------------------------------------- */

function readJson(where) {
  let text;
  try {
    text = where === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(where, 'utf8');
  } catch (err) {
    throw new UsageError(err.code === 'ENOENT' ? `No such job file: ${where}`
      : `The job file ${where} could not be read: ${err.message}`);
  }
  try {
    const job = JSON.parse(text);
    if (!job || typeof job !== 'object' || Array.isArray(job)) {
      throw new UsageError(`${where === '-' ? 'stdin' : where} is JSON, but not a job: it should be one object, like the example in --help.`);
    }
    return job;
  } catch (err) {
    if (err instanceof UsageError) throw err;
    throw new UsageError(`${where === '-' ? 'stdin' : where} is not valid JSON: ${err.message}`);
  }
}

/**
 * The job, from flags, from JSON, or from both with the flags winning.
 *
 * A saved job re-run against a different video or to a different format is the
 * point of letting them mix, so a flag always beats the file rather than the
 * other way round.
 */
function buildJob(parsed) {
  const base = JSON.parse(JSON.stringify(plan.DEFAULT_JOB));
  const fromFile = parsed.job !== null ? readJson(parsed.job) : {};
  // A job file may write a time the way the flags take it, "0:05".
  for (const key of ['offset', 'startAt', 'fadeIn', 'fadeOut']) {
    const time = (fromFile.music || {})[key];
    if (typeof time === 'string' && time.includes(':')) fromFile.music[key] = parseTime(`The job's music "${key}"`, time);
  }

  const job = {
    ...base,
    ...fromFile,
    voice: { ...base.voice, ...(fromFile.voice || {}), ...parsed.voice },
    output: { ...base.output, ...(fromFile.output || {}) },
  };

  // --noise N is the ask for room noise to be taken out (0 asks for none);
  // --no-enhance beats it.
  if (parsed.voice.noise !== undefined && parsed.voice.enhance === undefined) job.voice.enhance = parsed.voice.noise > 0;
  if (parsed.video) job.video = parsed.video;
  if (parsed.repair !== null) job.repairChannels = parsed.repair;
  if (parsed.normalise !== null) job.normalise = parsed.normalise;
  if (parsed.hum !== null) job.hum = parsed.hum;
  if (parsed.format) job.output.format = parsed.format;
  if (parsed.output) job.output.path = parsed.output;
  job.formatGiven = parsed.format;
  // No format asked for, by flag or by the job file: the default for this
  // input applies (and again for each file of several, in soundMany).
  job.formatAuto = !parsed.format && !(fromFile.output && fromFile.output.format);
  if (job.formatAuto && job.video) job.output.format = plan.defaultFormatFor(job.video, parsed.defaultOutput);


  const wantsMusic = parsed.wantsMusic || Boolean(fromFile.music);
  job.music = wantsMusic
    ? { ...plan.DEFAULT_MUSIC, ...(fromFile.music || {}), ...parsed.music }
    : null;
  if (job.music && parsed.duck !== null) job.music.duck = parsed.duck;

  return job;
}

/* --- refusing to clobber ------------------------------------------------ */

/*
 * The third of the three places this is enforced: plan.js decides the name,
 * this refuses outright, and engine.cjs asserts again before it spawns
 * anything. Three, because a recording somebody spent an afternoon making is
 * the one thing here that cannot be made again, and this job reads two of
 * them: the video and, when there is one, the music.
 */
function resolveOutput(job) {
  const sources = plan.inputPaths(job);
  // -o (already folded into output.path), else a new name in output.dir or
  // beside the video. The help documents both JSON fields, so a saved job
  // that names a destination gets it rather than a file somewhere else.
  let out = path.resolve((job.output && job.output.path) || plan.outputFor(job, fs.existsSync));

  // First, because on Windows the device "exists", so the checks below would
  // call it a file that is already there, or let it through as a new one.
  if (plan.isDeviceName(out)) {
    throw new UsageError(`${path.basename(out)} is a name Windows keeps for a device, so nothing would be saved. Choose another name.`);
  }
  for (const src of sources) {
    if (samePath(out, src)) {
      throw new UsageError(`Refusing to write over ${src}, which is one of the files being read.`);
    }
  }
  // The container comes from the output's name, so a name and a format that
  // disagree would write a file that is not what either says. A name alone
  // picks the format; a name and a format that disagree are refused.
  if (fs.existsSync(out) && fs.statSync(out).isDirectory()) {
    throw new UsageError(`${out} is a folder. Give the file's own name, for example ${path.join(out, 'talk.mp4')}.`);
  }
  if (job.output.path === '-') {
    throw new UsageError('Just Sound writes a file, not standard output: give -o a file name. The path it wrote goes to stdout.');
  }
  if (job.output && job.output.path) {
    // The same rule as the window and the engine (plan.nameExtension): only a
    // known extension counts, so "talk" and "Dr. Smith talk" get the format's
    // added, "talk.m4a" picks the format, and "talk.wav" is refused.
    const ext = plan.nameExtension(job.output.path).slice(1);
    const named = FORMATS.find((f) => f === ext);
    if (ext && !named) {
      throw new UsageError(`${job.output.path}: name it with one of ${FORMATS.map((f) => '.' + f).join(', ')}, which decides what is written.`);
    }
    if (named && job.formatGiven && job.formatGiven !== named) {
      throw new UsageError(`${job.output.path} is a .${named} name but --format is ${job.formatGiven}. Pick one.`);
    }
    if (named) {
      job.output.format = named;
    } else {
      const settled = plan.settleOutput(job.output.path, job.formatGiven || job.output.format);
      job.output.path = settled.path;
      out = path.resolve(settled.path);
      if (fs.existsSync(out) && fs.statSync(out).isDirectory()) {
        throw new UsageError(`${out} is a folder. Give the file's own name, for example ${path.join(out, 'talk.mp4')}.`);
      }
    }
  }
  delete job.formatGiven;
  delete job.formatAuto;
  if (fs.existsSync(out)) {
    throw new UsageError(`${out} already exists. Just Sound never writes over a file, so choose another name.`);
  }
  // Checked now rather than left to ffmpeg, which would fail only after the
  // probe and the cleanup pass had run, with a message about neither.
  const parent = path.dirname(out);
  if (!fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) {
    throw new UsageError(`The folder ${parent} does not exist.`);
  }
  if (!plan.isSafeOutput(out, sources)) {
    throw new UsageError(`${out} is not a safe place to write.`);
  }
  return out;
}

/* --- saying what it would do -------------------------------------------- */

function clock(seconds) {
  const mins = Math.floor(seconds / 60);
  return `${mins}:${(seconds - mins * 60).toFixed(2).padStart(5, '0')}`;
}

// Good enough to paste back into a shell, which is the only thing --dry-run is
// for. Anything with a space or a quote in it gets wrapped.
function shellQuote(arg) {
  const text = String(arg);
  return /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`;
}

/** FLAC asked for in a format that cannot hold it: say that ALAC was written. */
function losslessNote(parsed, job, notes) {
  if (!parsed.lossless) return;
  const got = plan.losslessCodecFor(job.output.format, parsed.losslessCodec);
  if (got.fellBack) notes.push(`${job.output.format} cannot hold FLAC, so the sound is written as ALAC, which also loses nothing.`);
}

function dryRun(job, measurements, out, ffmpeg, enhancer, lossless, losslessCodec) {
  const voice = job.voice || {};
  const music = job.music;
  const lines = ['What it would do', ''];

  lines.push(`  ${path.basename(job.video)}  ${clock(measurements.duration)}` +
    `  ${measurements.hasAudio ? 'has sound' : 'no sound in it'}`);

  if (voice.enabled === false) {
    lines.push('  The voice is left exactly as recorded.');
  } else {
    lines.push(`  Voice: ${plan.voiceChain(voice)}`);
    // Two different absences, said differently. Not installed is a fact about
    // the machine; turned off is a decision somebody made.
    if (!plan.wantsNoiseCleanup(voice)) {
      lines.push('  Room noise: left as recorded (add --noise to take it out).');
    } else if (enhancer) {
      lines.push(`  Room noise: taken out by ${enhancer}, at up to ${plan.attenuationDb(voice.noise)}dB.`);
    } else {
      lines.push(`  Room noise: taken out by ffmpeg's own filter, at ${Math.round(Math.max(0, Math.min(100, Number(voice.noise))) || 0)}%.`);
    }
  }

  const fix = measurements.channelFix;
  lines.push(job.repairChannels !== false && fix
    ? `  Channels: the sound is only on the ${fix}, and that side is copied to both.`
    : `  Channels: nothing to repair${fix ? ', though a fault was found and repair is off' : ''}.`);

  const hum = plan.humFilter(job, measurements);
  // "None found" only when it was looked for.
  const sides = measurements.hum && measurements.hum.sides;
  if (hum) lines.push(`  Mains hum: taken out, ${hum}`);
  else if (plan.humChoice(job) === 'off') lines.push('  Mains hum: left as it is.');
  else if (measurements.hasAudio === false) lines.push('  Mains hum: no sound to look at.');
  else if (!sides) lines.push('  Mains hum: could not be checked, so the sound is left as it is.');
  else if (sides.every((s) => s.tooShort)) lines.push('  Mains hum: too short to tell, so the sound is left as it is.');
  else lines.push('  Mains hum: none found.');

  lines.push(job.normalise !== false
    ? `  Loudness: ${engine.LOUDNORM}`
    : '  Loudness: left where it is.');

  if (music) {
    const bed = measurements.music || {};
    lines.push(`  Music: ${path.basename(music.path)}  ${clock(bed.duration || 0)}` +
      `  at ${Math.round(Math.max(0, Math.min(1, Number(music.volume) || 0)) * 100)}%` +
      `${music.duck === false ? ', not ducked' : ', ducked under the speech'}`);
  }

  const shape = plan.OUTPUT_FORMATS[job.output.format] || plan.OUTPUT_FORMATS[plan.DEFAULT_FORMAT];
  const noPicture = measurements.hasVideo === false && !shape.audioOnly;
  lines.push(`  Writing: ${shape.label}${shape.audioOnly ? '' : noPicture ? ', the sound on its own (this file has no picture to copy)' : ', picture copied across untouched'}` +
    `${lossless ? `, sound as ${plan.losslessCodecFor(job.output.format, losslessCodec).codec.toUpperCase()} (lossless)` : ''}`);
  lines.push('', 'Output', `  ${out}`);

  /*
   * The command, as it would be if the extra cleanup pass were not in the way.
   *
   * With the pass installed the real run is two commands, and the first writes
   * a wav into a temporary folder whose name does not exist yet, so there is
   * no honest single line to print. Said out loud rather than papered over.
   */
  const built = engine.buildProcess(job, measurements, { enhancedAudio: null, noiseModel: enhancer ? null : binaries.noiseModel(), lossless, losslessCodec });
  lines.push('', 'Command', `  ${[ffmpeg, ...built.args, out].map(shellQuote).join(' ')}`);
  lines.push('', 'The real run writes to a temporary file beside that and renames it when it',
    'finishes, so a run that is interrupted leaves nothing behind. When',
    'deep-filter is there, room noise is taken out by it first, over a copy of',
    'the voice in the system temporary folder, which is deleted either way.', '');
  return lines.join('\n');
}

function usage() {
  const groups = GROUPS.map(([id, heading]) => [
    heading,
    ...OPTIONS.filter((o) => o.group === id).map(renderOption),
  ].join('\n')).join('\n\n');
  return `Just Sound ${VERSION}
Make the audio in a video sound right.

  justsound <file>... [options]

  justsound clip.mp4
  justsound clip.mp4 --music bed.mp3 --music-volume 0.25 -o talk.mp4
  justsound clip.mp4 --format m4a --quiet
  justsound voice.wav --format m4a
  justsound a.mp4 b.mov            several, each worked on its own
  justsound "Holiday"               a folder, into "Holiday (sound)"
  justsound "Holiday" --beside      a folder, each result beside its original
  cat job.json | justsound --job - --dry-run --json

The file is a video, or a sound file on its own; give several, or a folder
(subfolders too), and each is worked on with the same settings. Your video and
your music are only ever read. The finished file is written beside the input
under a new name unless you say otherwise, and it is never a file that already
exists. A folder's results go into a new folder beside it, "Holiday (sound)",
with its subfolders mirrored, and the folder itself is left as it was.

${groups}

Room noise
  Taken out when you give --noise (0 is off), by deep-filter (DeepFilterNet),
  found in vendor/ffmpeg beside this or on your PATH. The desktop app carries
  it; from npm, the noise filter built into ffmpeg with a model that ships with
  this program does the job, and it does too if deep-filter will not start.

The job JSON is the same object the window uses:
  { "video": "clip.mp4",
    "voice": { "enabled": true, "enhance": false,
               "noise": 80, "clarity": 55, "evenness": 55, "warmth": 20 },
    "repairChannels": true, "hum": "auto", "normalise": true,
    "music": { "path": "bed.mp3", "offset": 0, "startAt": 0,
               "volume": 0.3, "fadeIn": 0, "fadeOut": 0, "duck": true },
    "output": { "dir": null, "format": "mp4", "path": null } }

Exit status: 0 done, 1 failed, 2 usage (nothing was started), 3 several files
and only some done, 129, 130 or 143 when stopped by a signal, leaving nothing
behind.

Paths in a job file, "video" and "music" included, are read from where you run
this, not from the folder the job file is in. A job file's numbers are pulled
back into range rather than refused: a music "volume" of 25 means full level
there, where --music-volume 25 means a quarter.

Nothing is uploaded: this makes no network connection of any kind.`;
}

/* --- doing it ----------------------------------------------------------- */

/*
 * JSON lines (CONTRACT.md section 4): a result or an error line, then a done
 * line, always. The fields the result line carried before the contract (ok,
 * path, format, enhanced, notes) are kept, so a script reading them keeps
 * working; type, input, output, bytes and done are new.
 */
const report = {
  on: false,
  counts: { results: 0, skipped: 0, failed: 0 },
  line(obj) { if (this.on) process.stdout.write(JSON.stringify(obj) + '\n'); },
  result(obj) { this.counts.results++; this.line({ type: 'result', ...obj }); },
  skip(obj) { this.counts.skipped++; this.line({ type: 'skip', ok: true, ...obj }); },
  error(code, message, input) { this.counts.failed++; this.line({ type: 'error', ok: false, code, message, ...(input ? { input } : {}) }); },
  done(exit) { this.line({ type: 'done', ok: exit === 0, ...this.counts, exit }); },
};

// The engine's stage names are for people. The progress lines carry a word.
const STAGES = {
  'Reading the voice': 'extract',
  'Cleaning the voice up': 'enhance',
  'Working on the sound': 'encode',
  Done: 'done',
};

// The folder of each file saved so far, for what a stopped run says.
const saved = [];
function stoppedSentence() {
  if (!saved.length) return 'Stopped. Nothing was written.';
  return `Stopped. ${saved.length === 1 ? '1 file was' : `${saved.length} files were`} saved in ${[...new Set(saved)].join(', ')}.`;
}

// The control handle of the run in progress, so a signal can stop ffmpeg.
const ctl = engine.control();

// The exit code a signal asked for, read once the cancelled run has unwound.
let stoppedWith = null;

/*
 * Which of plan.validate's refusals is which. Not a video or sound file at
 * all, or nothing to work on, is a failure of the input (1); anything else it
 * finds is a job asking for something impossible, which is usage (2).
 */
function refusal(problems, measurements) {
  const message = problems.map((p) => p.message).join('\n');
  if (measurements.hasAudio === false && measurements.hasVideo === false) {
    return Object.assign(new Error(message), { code: 'not-media' });
  }
  if (measurements.hasAudio === false) return Object.assign(new Error(message), { code: 'no-sound' });
  return new UsageError(message);
}

/*
 * Several files, or a folder of them: each worked on its own with the same
 * settings, one after another: a file named on its own beside its original, a
 * folder's into a new "folder (sound)" beside it (--beside: beside each
 * original instead), subfolders mirrored, each named name-sound.mp4. Every
 * file gets its own JSON line, a result or an error with its input, so one
 * that fails does not stop the rest. Exit 0 when all were done, 3 when some
 * failed and 1 when all did.
 */
// A results folder made for the file being worked on ([dir, folder]), removed
// again, up to the results folder, only if it is still empty.
let emptyIfStopped = null;
function removeIfEmpty([dir, folder]) {
  for (; dir.startsWith(folder); dir = path.dirname(dir)) {
    try { fs.rmdirSync(dir); } catch { break; }
    if (dir === folder) break;
  }
}

async function soundMany(parsed, job) {
  if (parsed.output) throw new UsageError('-o names one file, and this is several. Leave it out: each result goes beside its original, or into a new folder beside a folder.');
  if (job.output && job.output.path) throw new UsageError('The job names one output file, and this is several files.');
  if (parsed.files.includes('-')) throw new UsageError('This reads files, not standard input: name the files or a folder.');
  const found = await scan(parsed.files);
  // Said, not silent: a person's own "take-sound.wav" looks like a result too.
  const over = await passedOver(parsed.files, found);
  const why = over.length ? `${plan.passedOverNote(over.length)} Name a file itself to work on it.` : '';
  // Nothing at all to work on is a usage error, as it is for one file. Some
  // paths missing among files that exist is a failure of those paths, said per
  // file below, so the rest are still worked on.
  if (!found.files.length && found.missing.length) throw new UsageError(`No such file: ${found.missing[0]}`);
  if (!found.files.length) throw new UsageError(`There are no videos or sound files in ${parsed.files.join(', ')}.${why && ` ${why}`}`);
  for (const file of plan.inputPaths({ music: job.music })) {
    if (!fs.existsSync(file)) throw new UsageError(`No such file: ${file}`);
    if (!fs.statSync(file).isFile()) throw new UsageError(`${file} is a folder, and the music is one file.`);
  }
  if (job.music && !job.music.path) throw new UsageError('A music bed was asked for but no file was named. Use --music <path>.');

  let ffprobe;
  let ffmpeg;
  try {
    ffprobe = tool('ffprobe');
    ffmpeg = tool('ffmpeg');
  } catch (err) {
    throw Object.assign(err, { code: 'no-ffmpeg' });
  }
  const deepFilter = binaries.enhancer();

  const say = (line) => { if (!report.on && !parsed.quiet) process.stderr.write(line + '\n'); };
  const total = found.files.length + found.missing.length;
  const place = places({ beside: parsed.beside });
  const folders = new Set();
  let worked = 0;
  let failed = 0;
  for (const input of over) report.skip({ input, reason: 'own-result', message: why });
  if (why) say(why);
  for (const missing of found.missing) {
    report.error('not-found', `No such file: ${missing}`, missing);
    say(`${missing}: No such file`);
    failed++;
  }

  for (const [i, f] of found.files.entries()) {
    const tag = `[${i + 1 + found.missing.length}/${total}] ${f.name}`;
    const j = JSON.parse(JSON.stringify(job));
    j.video = f.path;
    j.output = { ...j.output, path: null };
    if (j.formatAuto) j.output.format = plan.defaultFormatFor(f.path, parsed.defaultOutput);
    delete j.formatAuto;
    const where = place(f);
    j.output.dir = where.dir || null;

    let measurements;
    try {
      measurements = await engine.probe({ ffprobe, ffmpeg, deepFilter }, j);
      const errors = plan.validate(j, measurements).filter((p) => p.level === 'error');
      if (errors.length) throw refusal(errors, measurements);
    } catch (err) {
      const code = err && typeof err.code === 'string' && /^[a-z-]+$/.test(err.code) ? err.code : (err instanceof UsageError ? 'refused' : 'not-media');
      report.error(code, String((err && err.message) || err), f.path);
      say(`${tag}: ${String((err && err.message) || err).split('\n')[0]}`);
      failed++;
      continue;
    }

    const out = path.resolve(plan.outputFor(j, fs.existsSync));
    const notes = plan.validate(j, measurements).filter((p) => p.level !== 'error').map((p) => p.message);
    losslessNote(parsed, j, notes);
    for (const note of parsed.quiet ? [] : notes) say(`${tag}: Note: ${note}`);
    if (parsed.dryRun) {
      // As for one file: with the extra program installed and room noise asked
      // for, the real run reads a cleaned file and the built-in model is not used.
      const usesDeepFilter = engine.hasEnhancer(deepFilter) && plan.wantsNoiseCleanup(j.voice);
      const built = engine.buildProcess(j, measurements, { enhancedAudio: null, noiseModel: usesDeepFilter ? null : binaries.noiseModel(), lossless: parsed.lossless, losslessCodec: parsed.losslessCodec });
      report.result({
        ok: true, dryRun: true, input: f.path, output: out, path: out, format: j.output.format, lossless: parsed.lossless,
        enhancer: deepFilter && plan.wantsNoiseCleanup(j.voice) ? deepFilter : null,
        command: [ffmpeg, ...built.args, out], notes,
      });
      say(`${tag}: would write ${out}`);
      if (!report.on) process.stdout.write(dryRun(j, measurements, out, ffmpeg, deepFilter, parsed.lossless, parsed.losslessCodec));
      worked++;
      continue;
    }

    let shown = '';
    const onProgress = ({ stage, progress }) => {
      if (report.on) {
        if (parsed.progress) process.stderr.write(JSON.stringify({ type: 'progress', input: f.path, stage: STAGES[stage] || 'encode', percent: Math.round(progress * 100) }) + '\n');
        return;
      }
      if (parsed.quiet || !process.stderr.isTTY) return;
      const line = `\r${tag}: ${stage} ${Math.round(progress * 100)}%   `;
      if (line !== shown) { process.stderr.write(line); shown = line; }
    };

    try {
      if (where.dir) fs.mkdirSync(where.dir, { recursive: true });
      if (where.folder) emptyIfStopped = [where.dir, where.folder];
      const result = await engine.process({ ffmpeg, ffprobe, deepFilter, noiseModel: binaries.noiseModel() }, j, measurements, { out, ctl, lossless: parsed.lossless, losslessCodec: parsed.losslessCodec }, onProgress);
      if (result.fallback) { notes.push(result.fallback); say(`${tag}: ${result.fallback}`); }
      emptyIfStopped = null;
      if (where.folder) folders.add(where.folder);
      if (shown) process.stderr.write('\r\x1b[K');
      worked++;
      saved.push(where.folder || path.dirname(result.path));
      if (report.on) {
        report.result({ ok: true, input: f.path, output: result.path, bytes: fs.statSync(result.path).size, path: result.path, format: j.output.format, enhanced: result.enhanced, lossless: parsed.lossless, notes });
      } else {
        say(`${tag}: wrote ${result.path}${result.enhanced ? ', with room noise taken out' : ''}`);
        process.stdout.write(result.path + '\n');
      }
    } catch (err) {
      // A results folder made for this file and left empty goes again.
      if (where.folder) removeIfEmpty([where.dir, where.folder]);
      emptyIfStopped = null;
      if (shown) process.stderr.write('\r\x1b[K');
      if (err && err.cancelled) throw err;
      report.error('failed', String((err && err.message) || err), f.path);
      say(`${tag}: ${String((err && err.message) || err).split('\n')[0]}`);
      failed++;
    }
  }

  if (!parsed.dryRun) say(`${total} files: ${worked} worked on${failed ? `, ${failed} failed` : ''}.${folders.size ? ` Saved in ${[...folders].join(', ')}` : ''}`);
  if (failed === total) return 1;
  return failed ? 3 : 0;
}

async function main(argv) {
  // Answered before anything else is looked at: a bad option beside them still
  // gets an answer, no file is opened and stdin is never read (section 2).
  // Each as parseArgs reads a switch: --help=false is not asking for help.
  const asked = (name) => argv.some((a) => (a === name || a.startsWith(`${name}=`))
    && !/=(false|no|off|0)$/i.test(a));
  if (argv.includes('-h') || asked('--help')) { process.stdout.write(usage() + '\n'); return 0; }
  if (argv.includes('-V') || asked('--version')) { process.stdout.write(VERSION + '\n'); return 0; }
  if (asked('--describe')) { process.stdout.write(JSON.stringify(describe(), null, 2) + '\n'); return 0; }

  report.on = asked('--json');
  const parsed = parseArgs(argv);
  const job = buildJob(parsed);
  if (!job.video) {
    if (!report.on) process.stderr.write(usage() + '\n\n');
    throw new UsageError('No file named. Give a video or a sound file, or a job with --job.');
  }

  // Several files, or a folder: each worked on its own, below.
  if (parsed.files.length > 1 || (parsed.files.length === 1 && fs.existsSync(parsed.files[0]) && fs.statSync(parsed.files[0]).isDirectory())) {
    return soundMany(parsed, job);
  }
  if (parsed.beside) throw new UsageError('--beside is for a folder, or several files. A single file is saved beside itself anyway.');

  for (const file of plan.inputPaths(job)) {
    if (!fs.existsSync(file)) throw new UsageError(`No such file: ${file}`);
    // Checked here rather than left to ffprobe, which answers a directory with
    // "Is a directory" and no clue about what was expected instead.
    if (!fs.statSync(file).isFile()) throw new UsageError(`${file} is a folder, and this works on one file at a time.`);
  }
  if (job.music && !job.music.path) {
    throw new UsageError('A music bed was asked for but no file was named. Use --music <path>.');
  }

  // Before anything is measured or spawned, because a refusal should cost
  // nothing and arrive immediately.
  const out = resolveOutput(job);

  let ffprobe;
  let ffmpeg;
  try {
    ffprobe = tool('ffprobe');
    ffmpeg = tool('ffmpeg');
  } catch (err) {
    throw Object.assign(err, { code: 'no-ffmpeg' });
  }
  // Optional, and null is a fine answer. Nothing below treats its absence as
  // a failure, which is the whole of what makes it optional.
  const deepFilter = binaries.enhancer();

  let measurements;
  try {
    measurements = await engine.probe({ ffprobe, ffmpeg, deepFilter }, job);
  } catch (err) {
    throw Object.assign(err, { code: 'not-media' });
  }

  // Warnings still run, they just do not run the way the numbers read, so they
  // are said out loud and got on with. Errors stop it.
  const problems = plan.validate(job, measurements);
  const errors = problems.filter((p) => p.level === 'error');
  if (errors.length) throw refusal(errors, measurements);
  // With --json the notes go in the result instead, where a script reads
  // them even under --quiet, rather than as prose on stderr.
  const notes = problems.filter((p) => p.level !== 'error').map((p) => p.message);
  losslessNote(parsed, job, notes);
  if (!parsed.quiet && !report.on) {
    for (const note of notes) process.stderr.write(`Note: ${note}\n`);
  }

  const input = path.resolve(job.video);
  const buildOpts = { enhancedAudio: null, noiseModel: binaries.noiseModel(), lossless: parsed.lossless, losslessCodec: parsed.losslessCodec };

  if (parsed.dryRun) {
    if (report.on) {
      // The built-in noise model goes in only when the built-in filter is what
      // would run: with the extra program installed and room noise asked for,
      // the real run reads a cleaned file instead and the model is not used.
      const usesDeepFilter = engine.hasEnhancer(deepFilter) && plan.wantsNoiseCleanup(job.voice);
      const built = engine.buildProcess(job, measurements, usesDeepFilter ? { ...buildOpts, noiseModel: null } : buildOpts);
      report.result({
        ok: true, dryRun: true, input, output: out, path: out, format: job.output.format,
        lossless: parsed.lossless,
        enhancer: deepFilter && plan.wantsNoiseCleanup(job.voice) ? deepFilter : null,
        command: [ffmpeg, ...built.args, out], notes,
      });
    } else {
      process.stdout.write(dryRun(job, measurements, out, ffmpeg, deepFilter, parsed.lossless, parsed.losslessCodec));
    }
    return 0;
  }

  let shown = '';
  const onProgress = ({ stage, progress }) => {
    if (report.on) {
      if (parsed.progress) {
        process.stderr.write(JSON.stringify({ type: 'progress', stage: STAGES[stage] || 'encode', percent: Math.round(progress * 100) }) + '\n');
      }
      return;
    }
    if (parsed.quiet || !process.stderr.isTTY) return;
    const line = `\r${stage} ${Math.round(progress * 100)}%   `;
    if (line !== shown) { process.stderr.write(line); shown = line; }
  };

  const result = await engine.process(
    { ffmpeg, ffprobe, deepFilter, noiseModel: binaries.noiseModel() }, job, measurements, { out, ctl, lossless: parsed.lossless, losslessCodec: parsed.losslessCodec }, onProgress);

  if (shown) process.stderr.write('\r\x1b[K');
  if (result.fallback) {
    notes.push(result.fallback);
    if (!report.on && !parsed.quiet) process.stderr.write(result.fallback + '\n');
  }
  if (report.on) {
    report.result({
      ok: true, input, output: result.path, bytes: fs.statSync(result.path).size,
      path: result.path, format: job.output.format, enhanced: result.enhanced,
      lossless: parsed.lossless, notes,
    });
    return 0;
  }
  if (!parsed.quiet) {
    process.stderr.write(`Wrote ${result.path}` +
      `${result.enhanced ? ', with room noise taken out' : ''}\n`);
  }

  // The path on stdout, so this can be piped into whatever comes next.
  process.stdout.write(result.path + '\n');
  return 0;
}

// Waits until everything written to stdout has been handed to the OS, so
// exiting straight after cannot cut the end off the last line.
function drainStdout() {
  return new Promise((resolve) => process.stdout.write('', () => resolve()));
}

async function finish(code) {
  report.done(code);
  await drainStdout();
  process.exit(code);
}

// A reader that stops early (`| head`) is not an error worth a stack trace.
process.stdout.on('error', (err) => {
  if (err.code === 'EPIPE') process.exit(0);
  process.stderr.write(String(err.message || err) + '\n');
  process.exit(1);
});

/*
 * Ctrl-C, a terminate or a hang-up should stop ffmpeg rather than orphan it.
 * The engine's control handle knows the program that is writing, and the
 * engine itself the ones that are only measuring.
 *
 * It stops the writing one and waits rather than exiting on the spot, because
 * the engine deletes the part file when the child closes, and exiting first
 * left it behind. With none writing there is nothing to wait for.
 */
function stop(code) {
  stoppedWith = code;
  engine.abandon();
  ctl.cancel();
  if (ctl.child) return;
  if (emptyIfStopped) removeIfEmpty(emptyIfStopped);
  report.error('stopped', stoppedSentence());
  process.stderr.write(stoppedSentence() + '\n');
  finish(code);
}

module.exports = { describe, usage, OPTIONS, EXIT };

if (require.main === module) {
  for (const [sig, code] of [['SIGHUP', 129], ['SIGINT', 130], ['SIGTERM', 143]]) {
    process.on(sig, () => stop(code));
  }
  main(process.argv.slice(2))
    .then(finish)
    .catch((err) => {
      const message = String((err && err.message) || err);
      let code;
      let word;
      let said = message;
      if (err && err.cancelled) {
        said = stoppedSentence();
        // 129, 130 or 143 for a run that was stopped, as a shell reports the
        // signal, so a script can tell "stopped" from "failed".
        code = stoppedWith || 130;
        word = 'stopped';
      } else if (err instanceof UsageError) {
        code = 2;
        word = 'usage';
      } else {
        code = 1;
        word = (err && typeof err.code === 'string' && /^[a-z-]+$/.test(err.code)) ? err.code : 'failed';
      }
      report.error(word, said);
      process.stderr.write(said + '\n');
      finish(code);
    });
}
