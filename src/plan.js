'use strict';

/*
 * Every decision Just Sound makes, and nothing else.
 *
 * How hard to work on a voice, whether a recording needs repairing, how loud
 * the finished thing should be, where a music bed sits under the speech, and
 * which file it is safe to write to. Pure functions over plain objects: no
 * filesystem, no spawning, no Electron, no DOM.
 *
 * That purity is the point. The window, the processing engine and any command
 * line tool all need the same answers, and an app that works them out three
 * times is an app where two of the three are quietly wrong. This file is the
 * one copy. It has no way to reach the disk, so it cannot break the promise
 * below even by accident, and the tests can drive every awkward case without
 * putting a single file anywhere.
 *
 * The promise: an original is only ever read. Nothing here deletes, moves or
 * overwrites a file somebody already had. That rule is enforced in more than
 * one place on purpose, because a rule enforced in one convenient place is a
 * rule enforced nowhere in particular.
 *
 * It does name ffmpeg filters, in voiceChain, because the mapping from a
 * slider to a chain of filters is a decision rather than an action. It never
 * runs one, and it never learns a path to a binary that could.
 *
 * A job:
 *
 *   {
 *     video: '/path/to/clip.mp4',    // read, never written
 *     voice: {
 *       enabled: true,               // false leaves the voice exactly as recorded
 *       enhance: false,              // take out room noise at all (the tick box); noise 0 is off too
 *       noise: 80,                   // 0 to 100, how much of the room to take away
 *       clarity: 55,                 // 0 to 100, boxy mids down, presence up
 *       evenness: 55,                // 0 to 100, how hard the level is ridden
 *       warmth: 20,                  // 0 to 100, low body put back
 *     },
 *     repairChannels: true,          // a mic recorded to one side only
 *     normalise: true,               // land on the loudness every platform wants
 *     music: {
 *       path: '/path/to/bed.mp3',    // read, never written
 *       offset: 0,                   // seconds into the music file to start from
 *       startAt: 0,                  // seconds into the video before it comes in
 *       volume: 0.3,                 // 0 to 1
 *       fadeIn: 0, fadeOut: 0,       // seconds
 *       duck: true,                  // pull it down whenever somebody speaks
 *     },
 *     output: { dir: null, format: 'mp4', path: null },
 *   }
 *
 * Measurements are what has actually been looked at, and every one of them is
 * optional, because a job is worth checking before anything has been probed:
 *
 *   {
 *     duration, hasAudio, hasVideo,
 *     channelFix: 'left' | 'right' | null,
 *     hasEnhancer: true,             // the extra cleanup pass is installed
 *     music: { duration },
 *   }
 *
 * It is deliberately loadable two ways, as a CommonJS module in node and as a
 * plain <script> in the renderer, which is why there is nothing pulled in from
 * outside anywhere in it and why the export at the bottom is guarded.
 */

/*
 * The voice settings, and what they mean.
 *
 * Four numbers from 0 to 100, because a person cannot reason about a
 * compressor ratio but can reason about "more even". The defaults are the
 * settings a talking head recorded in an ordinary room wants, which is the
 * common case: most of the room noise gone, the mids opened up a little, the
 * level ridden gently, a touch of body put back.
 */
const DEFAULT_VOICE = { noise: 80, clarity: 55, evenness: 55, warmth: 20 };

const VOICE_SLIDERS = ['noise', 'clarity', 'evenness', 'warmth'];

/*
 * Mains hum: the steady buzz at 50 or 60 Hz, and its multiples, that a power
 * supply or a cable leaves on a recording. 'auto' takes it out when it is
 * found (hum.cjs looks), '50' and '60' take that one out whatever was found,
 * and 'off' leaves the sound alone.
 */
const HUM_CHOICES = ['auto', '50', '60', 'off'];

/*
 * The music bed, with nothing chosen yet.
 *
 * `offset` is how far into the music file to start reading, so a bed can begin
 * at the chorus rather than at the count-in. `startAt` is how far into the
 * video the bed comes in, so speech can be left alone at the top. They are two
 * different things and the names are deliberately not interchangeable.
 *
 * 0.3 is quiet enough to sit under a voice without fighting it, and ducking is
 * on by default because a bed that does not get out of the way is the single
 * most common reason a video sounds amateurish.
 */
const DEFAULT_MUSIC = {
  path: null,
  offset: 0,
  startAt: 0,
  volume: 0.3,
  fadeIn: 0,
  fadeOut: 0,
  duck: true,
};

/*
 * The sentences this file and the engine say to a person go through
 * planWords.t, so the window can have them in its language. Until someone
 * hands over other words they are the English, filled in exactly as a
 * template string would be, which is what the command line prints: it stays
 * English on purpose (its output is read by scripts and assistants), so it
 * never calls useWords and its output does not change by a byte. The window
 * (app.js, with Kit) and the main side (with its kit language) each call
 * useWords, so what they show or send is in the window's language.
 */
const englishFill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (m, k) => (vars && Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m));
const english = {
  t: (source, vars) => englishFill(source, vars),   // strings: passes on
  tn: (n, one, other, vars = {}) => englishFill(n === 1 ? one : other, Object.assign({ n: String(n) }, vars)),
};
let planWords = english;

/** Hand over the words to say things in: { t, tn }, as the kit gives them. */
function useWords(w) {
  planWords = w && typeof w.t === 'function' && typeof w.tn === 'function' ? { t: w.t, tn: w.tn } : english;
  return planWords;
}

/** The words in use now, for the engine, which says things through the same hook. */
function words() {
  return planWords;
}

/*
 * Containers the finished file can be written in.
 *
 * For the three video ones the picture is copied across untouched, so the
 * only question is whether the container will hold whatever the camera
 * recorded. All three take h264 and aac, which covers nearly everything
 * anybody drops in. The exceptions are old or web-only picture codecs (VP8,
 * Windows Media, Theora) that MP4 and MOV cannot hold: validate refuses those
 * with a pointer to MKV, which takes them.
 *
 * m4a is the odd one and it is here on purpose. It is the same container and
 * the same aac encoder as mp4, with the picture left out rather than a second
 * encoder brought in, so it costs one flag rather than a new code path. What
 * it buys is the case this tool otherwise cannot serve: somebody who recorded
 * a conversation on a camera and wants the sound out of it, and anybody
 * piping this into something that only wants audio. wav is deliberately not
 * offered: it would be a second encoder and roughly ten times the size, for a
 * job nothing here is trying to do.
 */
const OUTPUT_FORMATS = {
  mp4: { label: 'MP4 video', ext: '.mp4', audioOnly: false },
  mov: { label: 'MOV video', ext: '.mov', audioOnly: false },
  mkv: { label: 'MKV video', ext: '.mkv', audioOnly: false },
  m4a: { label: 'M4A, sound only', ext: '.m4a', audioOnly: true },
};

const DEFAULT_FORMAT = 'mp4';

/*
 * What is written when no format was asked for (switches.js, DEFAULT_OUTPUT).
 * 'follow' gives each file its own kind (the same container where Sound can
 * write it); the other two ignore what came in.
 */
const DEFAULT_OUTPUTS = ['follow', 'm4a', 'mp4'];

// Files that are sound and nothing else, by extension: known before anything
// is probed, which is what a default has to be.
const SOUND_EXTENSIONS = ['.mp3', '.m4a', '.aac', '.wav', '.flac', '.ogg', '.opus', '.aiff', '.aif', '.wma'];

/** Is this file sound on its own, going by its name? */
function isSoundFile(file) {
  const name = String(file == null ? '' : file);
  const cut = name.lastIndexOf('.');
  return cut > 0 && SOUND_EXTENSIONS.includes(name.slice(cut).toLowerCase());
}

// Containers Sound can write, by the extension a file came in with. An input in
// one of these is written in the same one when nothing else is asked.
const SAME_CONTAINER = { '.mp4': 'mp4', '.mov': 'mov', '.mkv': 'mkv', '.m4a': 'm4a' };

/**
 * The format to write when none was asked for, for this input.
 *
 * choice is one of DEFAULT_OUTPUTS; anything else is read as 'follow'. Following
 * means the same container as the file when Sound can write it (.mp4, .mov,
 * .mkv, .m4a), otherwise by kind: another sound file gives M4A and another
 * video gives MP4.
 */
function defaultFormatFor(file, choice) {
  if (choice === 'm4a') return 'm4a';
  if (choice === 'mp4') return 'mp4';
  const name = String(file == null ? '' : file);
  const cut = name.lastIndexOf('.');
  const same = cut > 0 ? SAME_CONTAINER[name.slice(cut).toLowerCase()] : null;
  if (same) return same;
  return isSoundFile(file) ? 'm4a' : DEFAULT_FORMAT;
}

/*
 * What the lossless sound is written as in a format, given the codec asked
 * for. ALAC goes in all four containers. FLAC goes in mkv and mp4 only: mov
 * has no place for it and the m4a muxer refuses it. Where it does not fit the
 * answer is ALAC, with fellBack set so the caller can say so.
 */
const LOSSLESS_CODECS = ['alac', 'flac'];
const FLAC_FORMATS = ['mkv', 'mp4'];

function losslessCodecFor(format, codec) {
  if (codec === 'flac') {
    return FLAC_FORMATS.includes(format) ? { codec: 'flac', fellBack: false } : { codec: 'alac', fellBack: true };
  }
  return { codec: 'alac', fellBack: false };
}

/** A format's name for a person, in the words in use (the command line's stays the label above). */
function formatLabel(format) {
  switch (format) {
    case 'mp4': return planWords.t('MP4 video');
    case 'mov': return planWords.t('MOV video');
    case 'mkv': return planWords.t('MKV video');
    case 'm4a': return planWords.t('M4A, sound only');
    default: return (OUTPUT_FORMATS[format] || {}).label || String(format);
  }
}

// Picture codecs the MP4 and MOV muxers have no tag for.
const NO_MP4_CODECS = ['vp8', 'wmv1', 'wmv2', 'wmv3', 'vc1', 'msmpeg4v1', 'msmpeg4v2', 'msmpeg4v3', 'theora'];

/**
 * Is this job asking for the sound on its own?
 *
 * Asked here rather than worked out at each call site, because the answer has
 * to be identical in the window, in the engine and on the command line, and
 * an unknown format falls back to the default rather than to "no picture".
 */
function isAudioOnly(job) {
  const out = (job || {}).output || {};
  const shape = OUTPUT_FORMATS[out.format] || OUTPUT_FORMATS[DEFAULT_FORMAT];
  return Boolean(shape.audioOnly);
}

/*
 * A job with nothing chosen yet. Treat it as read only: it is a starting point
 * to spread into a new object, not a thing to edit in place.
 */
const DEFAULT_JOB = {
  video: null,
  voice: { enabled: true, enhance: false, ...DEFAULT_VOICE },
  repairChannels: true,
  hum: 'auto',
  normalise: true,
  music: null,
  output: { dir: null, format: DEFAULT_FORMAT, path: null },
};

// ---------- small helpers ----------

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/** A slider, pulled back to the 0 to 1 range the filters are written against. */
function slider(value, fallback) {
  return Math.max(0, Math.min(100, num(value, fallback))) / 100;
}

// ---------- the voice ----------

/**
 * The broadcast style chain for one voice, as an ffmpeg filter string.
 *
 * Read from the bottom up it is the order any engineer would reach for:
 * highpass, then tone, then a compressor, then a limiter to stop the whole
 * thing clipping. Every stage below the highpass and the limiter can be turned
 * off by taking its slider to zero, and at zero the stage is left out of the
 * string entirely rather than passed a neutral value, because a filter that
 * does nothing still costs a pass over the samples and still shows up in a
 * graph somebody is trying to read.
 *
 * The highpass and the limiter are not optional. 85Hz is below any voice worth
 * keeping and above the traffic, air conditioning and handling rumble that
 * every recording has; and something has to hold the ceiling once the
 * compressor has added makeup gain, or the loudness pass at the end is handed
 * a signal that is already clipped.
 *
 * `noise` is deliberately not used here. It drives the separate cleanup pass,
 * which is a different mechanism entirely: see attenuationDb.
 */
function voiceChain(v) {
  const V = { ...DEFAULT_VOICE, ...(v || {}) };
  const n = (x) => Math.max(0, Math.min(100, Number(x) || 0)) / 100;
  const parts = ['highpass=f=85'];

  // Warmth puts back the low body that heavy cleanup thins out.
  if (n(V.warmth) > 0.02) parts.push(`equalizer=f=160:t=q:w=1.1:g=${(n(V.warmth) * 3.5).toFixed(2)}`);

  // Clarity is two moves at once, because they are the same move: take out the
  // boxiness a small room adds around 300Hz, and lift the presence that makes
  // consonants legible. Lifting presence on its own just makes a voice harsh,
  // so the deesser rides up with it.
  if (n(V.clarity) > 0.02) {
    parts.push(`equalizer=f=300:t=q:w=1.2:g=${(-n(V.clarity) * 3.5).toFixed(2)}`);
    parts.push(`equalizer=f=3200:t=q:w=1.5:g=${(n(V.clarity) * 4.5).toFixed(2)}`);
    parts.push(`deesser=i=${(0.15 + n(V.clarity) * 0.45).toFixed(2)}`);
  }

  // Evenness is how hard the compressor rides the level. Ratio, threshold and
  // makeup all move together, because turning one without the others gives a
  // result that is either inaudible or obviously squashed.
  if (n(V.evenness) > 0.02) {
    const ratio = (1.5 + n(V.evenness) * 4).toFixed(2);
    const thresh = (-12 - n(V.evenness) * 14).toFixed(1);
    parts.push(`acompressor=threshold=${thresh}dB:ratio=${ratio}:attack=15:release=250:makeup=${(1 + n(V.evenness) * 2).toFixed(2)}`);
  }

  // level=0, because alimiter's auto level is on by default and scales the
  // output back up to full scale, which undoes the 0.95 ceiling.
  parts.push('alimiter=limit=0.95:level=0');
  return parts.join(',');
}

/**
 * The noise slider, as the attenuation limit the extra cleanup pass takes.
 *
 * That pass is a learned model rather than a filter, and it is told how much
 * it is allowed to remove in dB. 0 on the slider is 6dB, which is a real but
 * gentle amount, because a person who has asked for the pass at all wants
 * something to happen; 100 is 100dB, which is everything it believes it can
 * find. Handing it a number is the whole of the mapping: nothing else about
 * the job reaches it.
 */
function attenuationDb(noise) {
  return Math.round(6 + slider(noise, DEFAULT_VOICE.noise) * 94);
}

/**
 * Is room noise taken out for this voice? Only when the voice chain is on, the
 * tick box (enhance) is on, and the slider is above zero. 0 is off.
 */
function wantsNoiseCleanup(voice) {
  const v = voice || {};
  if (v.enabled === false || !v.enhance) return false;
  return slider(v.noise, DEFAULT_VOICE.noise) > 0;
}

/**
 * Escape a model's path for the filter graph. The graph is read twice, so a
 * colon needs two backslashes, an apostrophe three, and a comma, semicolon,
 * bracket or space one. Backslashes in a Windows path become slashes first.
 */
function filterPath(file) {
  return String(file)
    .replace(/\\/g, '/')
    .replace(/:/g, '\\\\:')
    .replace(/'/g, "\\\\\\'")
    .replace(/([,;\[\] ])/g, '\\$1');
}

/**
 * The built-in room noise filter: ffmpeg's arnndn, which runs the RNNoise
 * network from the model file. The slider is how much of the cleaned sound is
 * mixed in (mix 1 is all of it, 0.8 the default), so it needs no other number.
 * Returns null when the slider is at zero.
 */
function noiseFilter(noise, modelPath) {
  const mix = slider(noise, DEFAULT_VOICE.noise);
  if (!(mix > 0) || !modelPath) return null;
  return `arnndn=m=${filterPath(modelPath)}:mix=${mix.toFixed(2)}`;
}

// ---------- mains hum ----------

/** The job's hum setting, one of HUM_CHOICES, or null when it is none of them. */
function humChoice(job) {
  const value = (job || {}).hum;
  if (value === undefined || value === null || value === '') return 'auto';
  const text = String(value).toLowerCase();
  return HUM_CHOICES.indexOf(text) >= 0 ? text : null;
}

/*
 * What was measured on the sound the run keeps. m.hum.sides is one measurement
 * for each side (one for a mono file). When a one-channel recording is being
 * repaired only the live side counts: hum on the side thrown away must not
 * notch the other. Otherwise either side counts, the clearer one first.
 */
function humSides(job, measurements) {
  const m = measurements || {};
  const sides = (m.hum && m.hum.sides) || [];
  if ((job || {}).repairChannels !== false && m.channelFix && sides.length === 2) {
    return [sides[m.channelFix === 'left' ? 0 : 1]];
  }
  return sides.slice().sort((a, b) => (b.score || 0) - (a.score || 0));
}

/** 50 or 60 when that hum is on the sound the run keeps, else null. */
function humFound(job, measurements) {
  const side = humSides(job, measurements).find((s) => s.found);
  return side ? side.found : null;
}

/**
 * The notches for this job: one narrow cut at the mains frequency and at each
 * multiple, a little wider higher up, where the mains drifting moves a tone
 * further. Null when nothing is to be taken out.
 */
function humFilter(job, measurements) {
  const choice = humChoice(job);
  const m = measurements || {};
  if (!choice || choice === 'off' || m.hasAudio === false) return null;
  const base = choice === 'auto' ? humFound(job, m) : Number(choice);
  if (!base) return null;
  const sides = humSides(job, m);
  const side = sides.find((s) => s.found === base) || sides[0];
  const list = (side && side.notches && side.notches[base]) || [1, 2, 3, 4].map((k) => k * base);
  return list.map((hz) => `bandreject=f=${Number(hz).toFixed(2)}:t=h:w=${Math.min(8, 2 + Math.round(hz / base))}:r=f64`).join(',');
}

// ---------- paths, and the promise attached to them ----------

/*
 * Path handling written out by hand, because this file cannot pull in
 * node:path and still load in a browser. It only ever has to take a name off
 * the end and put one back on, in either separator.
 */
function baseName(p) {
  const s = String(p == null ? '' : p);
  const cut = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  return cut < 0 ? s : s.slice(cut + 1);
}

function dirName(p) {
  const s = String(p == null ? '' : p);
  const cut = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  if (cut < 0) return '';
  return cut === 0 ? s.slice(0, 1) : s.slice(0, cut);
}

// A leading dot is part of the name, not an extension: ".mp4" is a file called
// ".mp4" and stripping it would leave nothing to build an output name from.
function stem(name) {
  const cut = name.lastIndexOf('.');
  return cut > 0 ? name.slice(0, cut) : name;
}

function joinPath(dir, name) {
  if (!dir) return name;
  const sep = dir.indexOf('\\') >= 0 && dir.indexOf('/') < 0 ? '\\' : '/';
  const trimmed = dir.replace(/[\\/]+$/, '');
  return `${trimmed}${sep}${name}`;
}

// Two paths are the same file if they differ only by separator, by a doubled
// slash, or by case. The last one is the one that bites: macOS and Windows
// both treat CLIP.MP4 and clip.mp4 as one file, so a comparison that respects
// case would happily overwrite the original.
function normPath(p) {
  return String(p == null ? '' : p)
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/(^|\/)\.\//g, '$1')
    .replace(/\/+$/, '')
    .toLowerCase();
}

/**
 * Is this name one Windows keeps for a device (CON, PRN, AUX, NUL, COM1-9,
 * LPT1-9), with or without an extension and in any case?
 *
 * Writing to one writes to the device, not a file, so the job "succeeds" and
 * nothing is saved. Refused on every platform, because a script written on a
 * Mac may well be run on Windows. Windows also ignores trailing dots and
 * spaces, so "nul. " is NUL too. The other Just tools use this same test,
 * so they all refuse the same names.
 */
function isDeviceName(outPath) {
  if (typeof outPath !== 'string') return false;
  // Windows reads a name only up to its first dot and ignores spaces before
  // it, so "CON .mp4" and "con.take2.mp4" open the device as surely as "CON".
  // The same rule in every tool, so a name refused by one is refused by all.
  const head = outPath.split(/[\\/]/).pop().split('.')[0].replace(/ +$/, '');
  return /^(con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(head);
}

/**
 * Every file a job reads.
 *
 * The list the output has to stay away from. A job here reads two files, the
 * video and the music bed, and somebody's music library is exactly as
 * irreplaceable as their footage. It is a function rather than a field so it
 * cannot fall out of step with the job it describes, and so that adding a
 * third kind of input later cannot leave one enforcement point checking two of
 * them.
 */
function inputPaths(job) {
  const j = job || {};
  const music = j.music || {};
  return [j.video, music.path].filter((p) => typeof p === 'string' && p !== '');
}

/**
 * Is this path safe to write to, given everything the job reads from?
 *
 * This is the cheap form of the promise, exported so the engine and any
 * command line tool can each assert it themselves rather than trusting that
 * whoever built the path got it right.
 */
function isSafeOutput(outPath, sources) {
  // Anything that is not a string is not a path, and a caller handing this a
  // number or an undefined has lost track of something. Refusing is the only
  // answer that cannot end in an overwrite.
  if (typeof outPath !== 'string') return false;
  const target = normPath(outPath);
  if (!target) return false;
  // A device is not a file, so nothing written there is the export promised.
  if (isDeviceName(outPath)) return false;
  const list = Array.isArray(sources) ? sources : [sources];
  return !list.some((input) => {
    const source = normPath(input);
    return source && source === target;
  });
}

/**
 * Where the finished file goes.
 *
 * Named after the video, so a person can tell what it came from, suffixed so
 * it can never be the file it came from, and numbered up until it lands on a
 * name nothing is using. `exists` is passed in rather than pulled in: this
 * file has no filesystem, and it lets the tests drive collisions that would
 * otherwise need real files on a disk.
 *
 * Two rules, and they are not equal. Never returning a file the job reads is
 * absolute. Never returning something that already exists is honoured as far
 * as it can be, but if `exists` claims every name in the world is taken then
 * no path satisfies it, and refusing to return one at all would be worse than
 * returning a name nothing sane could be using.
 */
function outputPath(videoSrc, dir, ext, exists, sources) {
  const src = String(videoSrc == null ? '' : videoSrc);
  const folder = dir || dirName(src);
  const suffix = String(ext == null || ext === '' ? '.mp4' : ext);
  const dotted = suffix.charAt(0) === '.' ? suffix : `.${suffix}`;
  // An unnamed source still needs somewhere to go, and "video" is at least true.
  const base = stem(baseName(src)) || 'video';

  const taken = (Array.isArray(sources) ? sources.slice() : []).concat([src]);
  const isTaken = typeof exists === 'function' ? exists : () => false;
  const free = (candidate) => isSafeOutput(candidate, taken) && !isTaken(candidate);

  for (let n = 1; n < 1000; n++) {
    const name = n === 1 ? `${base}-sound${dotted}` : `${base}-sound ${n}${dotted}`;
    const candidate = joinPath(folder, name);
    if (free(candidate)) return candidate;
  }

  // A thousand collisions means `exists` is not telling the truth. Fall back to
  // something no ordinary naming scheme produces, and keep the absolute rule.
  for (let n = 0; n < 1000; n++) {
    const candidate = joinPath(folder, `${base}-sound ${Date.now()}-${n}${dotted}`);
    if (isSafeOutput(candidate, taken)) return candidate;
  }
  return joinPath(folder, `${base}-sound ${Date.now()}-x${dotted}`);
}

// Media extensions this tool reads but does not write. A name ending in one of
// these is refused at once: it would otherwise be taken for part of the name
// and written as, say, "voice.wav.mp4".
const OTHER_MEDIA_EXTS = [
  '.wav', '.mp3', '.aac', '.flac', '.ogg', '.oga', '.opus', '.wma', '.aif', '.aiff', '.caf', '.mka', '.amr',
  '.avi', '.webm', '.m4v', '.wmv', '.flv', '.mpg', '.mpeg', '.ts', '.mts', '.m2ts', '.3gp', '.3g2', '.ogv', '.mxf',
];

/**
 * The extension a typed name really has, lower case, or '' when it has none.
 *
 * Only a known extension counts: one of the formats this tool writes, or a
 * media extension it cannot write. Anything else after a dot ("Dr. Smith
 * interview", "holiday v2.final cut") is part of the name. The window, the
 * engine and the command line all read a name through this one rule.
 */
function nameExtension(file) {
  const name = baseName(String(file == null ? '' : file).replace(/\.+$/, ''));
  const cut = name.lastIndexOf('.');
  if (cut <= 0) return '';
  const ext = name.slice(cut).toLowerCase();
  if (Object.values(OUTPUT_FORMATS).some((f) => f.ext === ext)) return ext;
  return OTHER_MEDIA_EXTS.includes(ext) ? ext : '';
}

/**
 * The name a finished file is really written under, or why it cannot be.
 *
 * A trailing dot is dropped first (Windows would drop it anyway). A name that
 * ends in a known extension must be the format's: a .wav name on an MP4 job,
 * or .mp3 on any job, would write a file that is not what its name says.
 * Every other name, with or without dots inside it, gets the format's
 * extension added. The command line and the window apply the same rule.
 * Returns { path } or { error }.
 */
function settleOutput(file, format) {
  const shape = OUTPUT_FORMATS[format] || OUTPUT_FORMATS[DEFAULT_FORMAT];
  const given = String(file == null ? '' : file).replace(/\.+$/, '');
  const name = baseName(given);
  const ext = nameExtension(given);
  if (!ext) return { path: given + shape.ext };
  if (ext === shape.ext) return { path: given };
  const known = Object.values(OUTPUT_FORMATS).some((f) => f.ext === ext);
  return {
    error: known
      ? planWords.t('{name} is named as a {ext} file but the job writes {written}. Pick one.', { name, ext, written: shape.ext })
      : planWords.t('{name}: name it with one of {extensions}, which decides what is written.', { name, extensions: Object.values(OUTPUT_FORMATS).map((f) => f.ext).join(', ') }),
  };
}

/** Where a job's finished file goes, given the format it asked for. */
function outputFor(job, exists) {
  const j = job || {};
  const out = j.output || {};
  const shape = OUTPUT_FORMATS[out.format] || OUTPUT_FORMATS[DEFAULT_FORMAT];
  return outputPath(j.video, out.dir, shape.ext, exists, inputPaths(j));
}

// ---------- folders ----------

/** What a folder run says it passed over; the window and the command line add how to take one. */
function passedOverNote(n) {
  return planWords.tn(n, 'Passed over {n} file named like Just Sound\'s own results ("name-sound", or inside a "folder (sound)").', 'Passed over {n} files named like Just Sound\'s own results ("name-sound", or inside a "folder (sound)").');
}

// ---------- times ----------

/**
 * A time as a person writes it, 90, 1.5, 1:30 or 1:02:03, for the command line and the window:
 * { seconds }, or { error } naming the option or box it was written in.
 */
function readTime(name, text) {
  const written = String(text).trim();
  if (written.startsWith('-')) return { error: planWords.t('{name} {text}: a time cannot be negative. Use seconds, mm:ss or hh:mm:ss.', { name, text }) };
  const parts = written.split(':');
  if (parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return { error: planWords.t('{name} {text}: not a time. Use seconds, mm:ss or hh:mm:ss.', { name, text }) };
  return { seconds: parts.reduce((total, p) => total * 60 + Number(p), 0) };
}

// ---------- validation ----------

/**
 * Everything wrong with a job, phrased for a person rather than for a log.
 *
 * An error means it would fail or produce nonsense. A warning means it will
 * work but not the way the numbers say, usually because something had to be
 * pulled back or fell back. Nothing here throws: somebody halfway through
 * setting a job up should see what is still missing, not an exception.
 */
function validate(job, measurements) {
  const problems = [];
  const j = job || {};
  const m = measurements || {};
  const voice = j.voice || {};
  const out = j.output || {};
  // Any music object at all means a bed was asked for, even an empty one. That
  // way a job with the settings filled in but no file chosen is reported as
  // missing a file rather than quietly having no music.
  const music = j.music ? { ...DEFAULT_MUSIC, ...j.music } : null;

  if (!j.video) {
    problems.push({ level: 'error', message: planWords.t('There is no video to work on yet.') });
  }

  // ---- is there anything to work on ----
  if (m.hasAudio === false && m.hasVideo === false) {
    // Neither picture nor sound: not media at all (a text file, a broken
    // download). "No sound in this video" would send someone looking for a
    // music bed for a file that was never a video.
    problems.push({
      level: 'error',
      message: planWords.t('There is no picture or sound in this file, so it is not a video or sound file Just Sound can work on.'),
    });
  } else if (m.hasAudio === false && !(music && music.path)) {
    problems.push({
      level: 'error',
      message: planWords.t('There is no sound in this video, so there is nothing to work on. Add a music bed if you want one under it.'),
    });
  }

  // ---- one-channel repair ----
  // The repair changes what comes out, so say so rather than doing it quietly.
  if (m.hasAudio !== false && j.repairChannels !== false && m.channelFix) {
    problems.push({
      level: 'info',
      message: m.channelFix === 'left'
        ? planWords.t('The sound is only on the left channel, so that side is copied to both.')
        : planWords.t('The sound is only on the right channel, so that side is copied to both.'),
    });
  }

  // ---- mains hum ----
  const hum = humChoice(j);
  if (!hum) {
    problems.push({ level: 'error', message: planWords.t('The hum setting has to be auto, 50, 60 or off.') });
  } else if (hum === 'auto' && m.hasAudio !== false && humFound(j, m)) {
    problems.push({ level: 'info', message: planWords.t('There is mains hum at {hz} Hz, so it is taken out.', { hz: humFound(j, m) }) });
  }

  // ---- the voice ----
  if (voice.enabled !== false) {
    for (const name of VOICE_SLIDERS) {
      if (voice[name] == null) continue;
      const value = num(voice[name], NaN);
      if (!Number.isFinite(value)) {
        problems.push({ level: 'error', message: planWords.t('The {name} setting is not a number.', { name }) });
      } else if (value < 0 || value > 100) {
        problems.push({
          level: 'warning',
          message: planWords.t('The {name} setting is {value}, outside the 0 to 100 these run on, so it will be pulled back to the nearest end.', { name, value }),
        });
      }
    }
  }

  // ---- the music bed ----
  if (music) {
    if (!music.path) {
      problems.push({ level: 'error', message: planWords.t('No music file has been chosen.') });
    }

    const volume = num(music.volume, NaN);
    if (!Number.isFinite(volume)) {
      problems.push({ level: 'error', message: planWords.t('The music level is not a number.') });
    } else if (volume < 0 || volume > 1) {
      problems.push({
        level: 'warning',
        message: planWords.t('The music level is {volume}, outside the 0 to 1 it runs on, so it will be pulled back to the nearest end.', { volume }),
      });
    }

    // A picture, or a clip with no sound, is not a bed: ffmpeg would fail on
    // it with its own words only after everything else had run.
    if (m.music && m.music.hasAudio === false) {
      problems.push({
        level: 'error',
        message: planWords.t('The music file has no sound in it, so there is nothing to put under the video. Choose a sound file.'),
      });
    }

    const musicDur = num(m.music && m.music.duration, 0);
    const offset = Math.max(0, num(music.offset, 0));
    if (musicDur > 0 && offset >= musicDur) {
      problems.push({
        level: 'error',
        message: planWords.t('The music is set to start {offset}s in, but that file is only {length}s long, so there would be nothing to play.', { offset: offset.toFixed(1), length: musicDur.toFixed(1) }),
      });
    }

    const videoDur = num(m.duration, 0);
    const startAt = Math.max(0, num(music.startAt, 0));
    if (videoDur > 0 && startAt >= videoDur) {
      problems.push({
        level: 'warning',
        message: planWords.t('The music is set to come in at {start}s, after the video has already finished, so it will not be heard.', { start: startAt.toFixed(1) }),
      });
    } else if (videoDur > 0) {
      const bed = videoDur - startAt;
      const fades = Math.max(0, num(music.fadeIn, 0)) + Math.max(0, num(music.fadeOut, 0));
      if (fades > bed) {
        problems.push({
          level: 'warning',
          message: planWords.t('The music fades add up to {fades}s but it only plays for {plays}s, so they will run into each other.', { fades: fades.toFixed(1), plays: bed.toFixed(1) }),
        });
      }
      if (musicDur > 0 && offset + bed > musicDur) {
        problems.push({
          level: 'warning',
          message: planWords.t('The music runs out before the video does, so the last part will be silent under the speech.'),
        });
      }
    }

    if (music.duck === false && m.voiceVeryQuiet) {
      problems.push({
        level: 'warning',
        message: planWords.t('The voice is very quiet and the music is not ducked under it, so it may be hard to hear. Turn the music down, or duck it under the speech.'),
      });
    }

    if (music.duck && m.hasAudio === false) {
      problems.push({
        level: 'warning',
        message: planWords.t('The music is set to duck under the speech, but there is no speech in this video for it to duck under.'),
      });
    }
  }

  // ---- can the container hold the picture ----
  // The picture is copied, so the container has to take whatever it was made
  // with. These are the ones MP4 and MOV have no way to write; MKV takes them.
  const wantsPicture = !isAudioOnly(j);
  const fmt = out.format || DEFAULT_FORMAT;
  if (wantsPicture && m.hasVideo !== false && m.videoCodec && (fmt === 'mp4' || fmt === 'mov') &&
      NO_MP4_CODECS.includes(String(m.videoCodec).toLowerCase())) {
    problems.push({
      level: 'error',
      message: planWords.t('The picture in this file is {codec}, which {format} cannot hold, and the picture is copied rather than re-encoded. Write MKV instead, or M4A for the sound alone.', { codec: String(m.videoCodec).toUpperCase(), format: fmt.toUpperCase() }),
    });
  }

  // ---- where it is going ----
  if (out.format != null && !OUTPUT_FORMATS[out.format]) {
    problems.push({ level: 'error', message: planWords.t('"{format}" is not a format this can write.', { format: out.format }) });
  }
  if (isDeviceName(out.path)) {
    problems.push({
      level: 'error',
      message: planWords.t('{name} is a name Windows keeps for a device, so nothing would be saved. Choose another name.', { name: baseName(out.path) }),
    });
  } else if (out.path != null && !isSafeOutput(out.path, inputPaths(j))) {
    problems.push({
      level: 'error',
      message: planWords.t('That would write over one of the files this is reading. Originals are only ever read.'),
    });
  }

  return problems;
}

const soundPlan = {
  DEFAULT_VOICE,
  VOICE_SLIDERS,
  DEFAULT_MUSIC,
  OUTPUT_FORMATS,
  DEFAULT_FORMAT,
  DEFAULT_OUTPUTS,
  SOUND_EXTENSIONS,
  LOSSLESS_CODECS,
  HUM_CHOICES,
  humChoice,
  humFilter,
  humFound,
  isSoundFile,
  defaultFormatFor,
  losslessCodecFor,
  noiseFilter,
  wantsNoiseCleanup,
  DEFAULT_JOB,
  isAudioOnly,
  voiceChain,
  attenuationDb,
  filterPath,
  inputPaths,
  isSafeOutput,
  isDeviceName,
  outputPath,
  outputFor,
  settleOutput,
  nameExtension,
  validate,
  passedOverNote,
  readTime,
  formatLabel,
  useWords,
  words,
};

/*
 * Guarded so the same file can be pulled into the renderer with a <script>
 * tag, where there is no module object to assign to. Nothing declared at the
 * top level here may share a name with anything at the top level of another
 * script the renderer loads, because two script tags share one global scope.
 * Two sibling apps hit exactly that: both had a top level `const api`, the
 * second declaration threw, and the page died with no clue as to why. Hence
 * `soundPlan` and `JustSoundPlan` rather than anything a second file would
 * plausibly reach for.
 */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = soundPlan;
} else if (typeof window !== 'undefined') {
  window.JustSoundPlan = soundPlan;
}
