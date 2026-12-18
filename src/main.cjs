'use strict';

/*
 * SCAFFOLDED SHELL. Templated on Just
 * Cut. Everything here is shell: lifecycle, window options, the licences
 * window, reveal, open-site, the media scheme. None of it is Just Sound.
 *
 * Just Sound: make the audio in a video sound right. Clean up the voice, fix
 * a recording that landed on one channel, set a sensible loudness, and sit
 * music under the speech so it ducks when somebody talks. It all happens on
 * this machine.
 *
 * This file is only wiring. Put the one decision this tool has to get right in
 * a module of pure functions with no Electron near it, so it can be tested
 * directly and the command line is a wrapper rather than a second app.
 *
 * Two rules hold throughout. The files you pick are only ever read, and the
 * app never touches the network: no updater, no telemetry, no version check.
 * The single thing that can leave this machine is a browser being told to open
 * ponderdev.com, from one hardcoded handler that takes no arguments.
 */

const { app, BrowserWindow, screen, ipcMain, dialog, shell, protocol, session } = require('electron');
// The frame: a dark title bar of the app's own on Windows and Linux, the traffic lights on a Mac.
const { frame, dress } = require('./kit/window.cjs');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const { Readable } = require('node:stream');

// The tool's own version, from its package.json. Not app.getVersion(): run by
// a test or a harness, Electron reports its own version instead.
const APP_VERSION = (() => {
  try { return require(path.join(__dirname, '..', 'package.json')).version; } catch (e) { return app.getVersion(); }
})();

const engine = require('./engine.cjs');
const plan = require('./plan.js');
const switches = require('./switches.js');
const binaries = require('./binaries.cjs');
const pictures = require('./picture.cjs');
const { scan, places, VIDEO, AUDIO } = require('./scan.cjs');

// The window's language on this side too, so a picker's title and a question
// the main side asks say the same language as the page. The window tells it
// the language as it starts; until then it is English.
const { language } = require('./kit/lang.cjs');
const { offerMenuEntry } = require('./kit/desktop.cjs');
const { family } = require('./kit/family.cjs');
// Your turn in a flow (CONTRACT.md section 13): the belt opens this window with files handed in.
const { create: createTurn } = require('./kit/turn.cjs');
const words = language({
  ipcMain, shell,
  strings: require('./renderer/strings.js'),
  issues: 'https://github.com/ponder-dev/just-sound/issues',
  tool: 'Just Sound',
});
// plan and the engine say things (what is wrong with a job, why a file could
// not be read) through the same words, so the window gets them in its language.
// The command line never hands words over and stays English.
plan.useWords(words);
// A sibling's page on ponderdev.com, by id only.
family({ ipcMain, shell });

let win = null;
let licenceWindow = null;
let running = null;

// A preview being made, and the folder of the last one made. Kept apart from
// `running` so a preview is never mistaken for a real run and never holds up
// the close guard. Each preview has its own folder, and only one lives at a
// time.
const PREVIEW_SECONDS = 10;
let previewing = null;
let previewDir = null;

function removePreview() {
  if (!previewDir) return;
  try { fs.rmSync(previewDir, { recursive: true, force: true }); } catch { /* nothing to clean */ }
  previewDir = null;
}

// The folder of the last file chosen, from an Open window or a drop. Windows
// starts an Open window in Downloads otherwise, which is usually empty and
// filtered down to nothing, so it looks as if the files are not there.
let lastOpenDir = null;
// The flow the window was opened for, if any (set in registerHandlers, before the first window).
let beltTurn = null;

/*
 * The last measurements taken, and the files they were taken from.
 *
 * Measuring is not free. Whether a recording landed on one channel is a filter
 * graph measurement, which means decoding the whole thing, so a long clip
 * costs real seconds. The page probes when the files change and then presses
 * export, and probing again at that point would pay the cost twice for an
 * answer that cannot have changed. Keyed on the files rather than trusted
 * blindly: change either one, or replace one on disk, and this is thrown away
 * and taken again (the key holds each file's size and time of change).
 */
let measured = null;

// The folder each gathered file came in with (null for a file on its own), and
// where the current run is putting results (scan.cjs places). Main's own
// record from gather, never the page's word.
const gathered = new Map();
let placing = null;

/**
 * A typed name takes the format's extension unless it already ends in a known
 * one (plan.nameExtension): "Dr. Smith interview" gets .mp4 added, "talk.m4a"
 * is left for the page to switch the format to, and "voice.wav" is left for
 * the page to refuse when it is picked. A trailing dot is dropped.
 */
function withExtension(file, format) {
  const settled = plan.settleOutput(file, format);
  return settled.error ? String(file).replace(/\.+$/, '') : settled.path;
}

/* --- the binaries ------------------------------------------------------ */

function vendorDir() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'ffmpeg')
    : path.join(__dirname, '..', 'vendor', 'ffmpeg');
}

// The app must never fall back to a system ffmpeg: someone who downloaded a
// finished app should not discover it needs a video encoder installing. The
// command line is the opposite and does fall back, which is why the two share
// a resolver with a flag rather than each having their own.
function binary(name) {
  return binaries.resolve(name, [vendorDir()], false);
}

/*
 * The room noise engine, deep-filter, which the app carries beside ffmpeg.
 *
 * Looked for beside the app and then on PATH. If a copy has gone missing the
 * answer is null and the built-in filter takes the noise out instead: the voice
 * chain, the channel repair, the loudness and the music bed are ffmpeg and
 * nothing else, so nothing else depends on it.
 */
function enhancerPath() {
  if (enhancerInstead !== null) return enhancerInstead;
  return binaries.resolveOptional(binaries.ENHANCER, [vendorDir()]);
}

// Set only by the window test, which requires this file and so can call it: a
// room noise engine that will not run, to see the window say the built-in
// filter took over. Nothing outside this process can reach it.
let enhancerInstead = null;
function useEnhancerInstead(file) { enhancerInstead = file || null; }

/* The room noise model the built-in filter reads, carried with the app. */
function noiseModelPath() {
  const dir = app.isPackaged
    ? path.join(process.resourcesPath, 'models')
    : path.join(__dirname, '..', 'models');
  return binaries.noiseModel([dir]);
}

function bins() {
  return { ffmpeg: binary('ffmpeg'), ffprobe: binary('ffprobe'), deepFilter: enhancerPath(), noiseModel: noiseModelPath() };
}

/** Every file a job reads, checked against what was actually chosen. */
function jobSources(job) {
  const sources = plan.inputPaths(job || {});
  if (!sources.length) throw new Error(words.t('There is no video to work on yet'));
  requireAllowed(sources);
  return sources;
}

/**
 * What a file is, as far as a measurement can tell: its path, size and time of
 * last change. A file re-exported over the same name has the same path and a
 * different one of the others, and must be measured again.
 */
function stamp(file) {
  try {
    const st = fs.statSync(file);
    return `${path.resolve(file)}|${st.size}|${st.mtimeMs}`;
  } catch (err) {
    return `${path.resolve(file)}|missing`;
  }
}

/** Measure a job's files, reusing the last answer when it is still about them. */
async function measure(job) {
  const files = plan.inputPaths(job);
  // Nothing is in an empty file, and ffprobe's own words for it say nothing
  // useful, so the person is told what is actually wrong.
  for (const f of files) {
    let st = null;
    try { st = fs.statSync(f); } catch (err) { /* the probe says it cannot be read */ }
    if (st && st.isFile() && st.size === 0) throw new Error(words.t('{name} is empty: there is nothing in the file to read. It may be a download that did not finish.', { name: path.basename(f) }));
  }
  // Whether the extra cleanup is installed is part of the answer, so it is part
  // of the key: installing it with the app open must show on the next look.
  const have = bins();
  const key = files.map(stamp).join('\u0000') + '\u0000' + (have.deepFilter ? 'enhancer' : 'no-enhancer');
  if (measured && measured.key === key) return measured.value;
  const value = await engine.probe(have, job);
  measured = { key, value };
  return value;
}

/* --- serving the files to the page ------------------------------------- */

/*
 * The page is loaded from disk and has to show what the person using the app
 * picked, so something has to bridge the two. The tempting shortcut is
 * webSecurity: false, which lets any page read any file and is not a shortcut,
 * it is turning the wall off. Instead there is one scheme, and it serves
 * exactly the files that were chosen in the file dialog or dropped on the
 * window.
 *
 * The allowlist is the whole point. A protocol handler that will stream any
 * absolute path is a file read primitive dressed up as a convenience, so this
 * one resolves symlinks at both ends and refuses anything it was not handed.
 */
const MEDIA_SCHEME = 'justsound-media';
const allowed = new Set();
// Folders and files this app made, which the page may ask to see in the file
// manager. A results folder is not a file anybody chose, so it is kept here.
const produced = new Set();

// Registered before the app is ready, which is the only time this can happen.
// standard so relative URLs and origins behave, secure so the page is not
// downgraded to mixed content, supportFetchAPI and stream so a <video> or an
// <audio> can ask for byte ranges and seek.
protocol.registerSchemesAsPrivileged([{
  scheme: MEDIA_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
}]);

/*
 * What the page can be told a file is.
 *
 * Videos, because that is what goes in, and audio, because that is what a
 * music bed is and what an m4a comes out as. No image types: this app never
 * shows a picture, and a list that promises more than the app opens is a list
 * somebody will later mistake for the allowlist.
 *
 * An extension that is not here is still served, as application/octet-stream,
 * which the player will refuse. Anything not in `allowed` is refused outright,
 * which is a different thing and is the actual security boundary.
 */
const MEDIA_TYPES = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime',
  '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo',
  '.mpg': 'video/mpeg', '.mpeg': 'video/mpeg',
  '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.aac': 'audio/aac', '.flac': 'audio/flac', '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg', '.aiff': 'audio/aiff', '.aif': 'audio/aiff',
};

/** Add picked files to the set the media scheme will serve. */
function allowMedia(paths) {
  for (const p of paths) {
    try {
      allowed.add(fs.realpathSync(path.resolve(p)));
    } catch (err) {
      // A file that cannot be resolved cannot be served either, so there is
      // nothing to record and nothing to report here.
    }
  }
  return paths;
}

/** Throws unless every path came out of the file dialog or a drop. */
function requireAllowed(paths) {
  for (const p of paths) {
    let real;
    try {
      real = fs.realpathSync(path.resolve(p));
    } catch (err) {
      throw new Error(words.t('Cannot read {name}', { name: path.basename(String(p)) }));
    }
    if (!allowed.has(real)) throw new Error(words.t('That file was not one you chose, so it will not be opened'));
  }
}

function mediaUrl(file) {
  // Kept in the query rather than the path because a standard scheme
  // normalises its path, and a Windows path or one containing ".." must
  // survive the round trip byte for byte.
  return `${MEDIA_SCHEME}://file/?p=${encodeURIComponent(file)}`;
}

/**
 * Answers the media scheme, with byte ranges, so a long file can be scrubbed.
 * Called once the app is ready. Exported so the window test registers the
 * same handler the app uses rather than a stand-in written to pass.
 */
function serveMedia() {
  // Nothing in this app wants a camera, a microphone, a notification or a
  // location, so no request for one can be genuine.
  session.defaultSession.setPermissionRequestHandler((_wc, perm, done) => done(perm === 'clipboard-sanitized-write'));   // only Copy skill's clipboard write; every other permission refused

  protocol.handle(MEDIA_SCHEME, async (request) => {
    const asked = new URL(request.url).searchParams.get('p');
    if (!asked) return new Response('No file asked for', { status: 400 });

    let file;
    try {
      file = fs.realpathSync(path.resolve(asked));
    } catch (err) {
      return new Response('Not found', { status: 404 });
    }
    if (!allowed.has(file)) return new Response('Not yours to read', { status: 403 });

    const stat = await fsp.stat(file);
    const type = MEDIA_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';

    // Chromium asks for ranges as soon as anyone drags a playhead, and a
    // handler that answers 200 with the whole file every time makes scrubbing
    // a long file feel broken.
    let start = 0;
    let end = stat.size - 1;
    let status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(request.headers.get('range') || '').trim());
    if (range && (range[1] || range[2])) {
      if (range[1]) {
        start = Number(range[1]);
        if (range[2]) end = Math.min(end, Number(range[2]));
      } else {
        start = Math.max(0, stat.size - Number(range[2]));
      }
      if (start > end || start >= stat.size) {
        return new Response('Range not satisfiable', {
          status: 416,
          headers: { 'Content-Range': `bytes */${stat.size}` },
        });
      }
      status = 206;
    }

    const headers = {
      'Content-Type': type,
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
      // Local files only, so there is nowhere for this to be cached to.
      'Cache-Control': 'no-store',
    };
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;

    return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), { status, headers });
  });
}

/* --- wiring ------------------------------------------------------------ */

// The window options live out here so the window test can build its window
// from the same object the app does. A test that writes its own options is
// testing its own options.
const WINDOW_OPTIONS = {
  width: 1100,
  height: 800,
  // Not 900: the kit's one-column page starts at max-width 900px, so a 900 wide window falls into it and the settings drop below the fold.
  minWidth: 920,
  minHeight: 640,
  // The kit's frame: the title bar, and backgroundColor (the kit's --bg, so
  // nothing flashes while the page loads). The window test compares them.
  ...frame(),
  webPreferences: {
    preload: path.join(__dirname, 'preload.cjs'),
    contextIsolation: true,
    nodeIntegration: false,
    // The version, from package.json, for the start screen. A sandboxed
    // preload cannot read package.json, so it comes on argv.
    additionalArguments: ['--app-version=' + APP_VERSION],
  },
};

// A laptop at 1366x768 has about 728 pixels of height left for a window once
// the taskbar (or the menu bar and Dock) is taken off, and a window opened
// taller than that put the bottom of the screen, the main button included,
// out of reach under the taskbar. So the window, and its minimum, are fitted
// to the work area of the screen it opens on.
function fitToScreen(opts) {
  const area = screen.getPrimaryDisplay().workAreaSize;
  const fit = { ...opts };
  for (const [key, side] of [['width', 'width'], ['height', 'height'], ['minWidth', 'width'], ['minHeight', 'height']]) {
    if (typeof fit[key] === 'number') fit[key] = Math.min(fit[key], area[side]);
  }
  return fit;
}

/*
 * Exported so test/window.test.cjs can register the same handlers against its
 * own window. Without that the test would be checking a renderer that has
 * nothing to talk to, and would miss a handler going missing here.
 */
function registerHandlers({ argv = process.argv } = {}) {
  // Read before the first window is made. Files handed in go through the same
  // door a dropped file does, and once the person says Done or Skip the window
  // closes itself (a test keeps it open).
  beltTurn = createTurn({
    app, ipcMain, tool: 'justsound', argv,
    admit: (paths) => admitPaths(paths),
    getWindow: () => win,
    afterAnswer: () => { if (process.env.JUST_TEST_NO_WINDOW !== '1') setTimeout(() => app.quit(), 1500); },
  });

  // Nothing in this app navigates and nothing opens a second window of its
  // own, so both are refused rather than filtered. There is no allowlist to
  // get wrong if there is no allowlist.
  app.on('web-contents-created', (_e, contents) => {
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (e) => e.preventDefault());
  });

  // Dropping a file is the same act of choosing as picking one, so it grants
  // the same permission. The paths can only have come from webUtils in the
  // preload, and allowMedia drops anything that does not resolve on disk.
  function admitPaths(paths) {
    const list = (Array.isArray(paths) ? paths : [paths]).filter((p) => typeof p === 'string');
    allowMedia(list);
    const admitted = list.filter((p) => {
      try { return allowed.has(fs.realpathSync(path.resolve(p))); } catch (err) { return false; }
    });
    if (admitted.length) lastOpenDir = path.dirname(admitted[0]);
    return admitted;
  }
  ipcMain.handle('admit-dropped', async (_e, paths) => admitPaths(paths));

  // The skill that ships with the app, for the start screen's Copy skill. Read
  // beside the app's own files, so it is the same text inside the packaged app
  // (electron-builder packs agents/) as from source.
  ipcMain.handle('skill-text', () => fsp.readFile(path.join(__dirname, '..', 'agents', 'skills', 'justsound', 'SKILL.md'), 'utf8'));

  // Opens in the real browser, never in an app window, and the address is
  // fixed here: the page never hands main a URL to open.
  ipcMain.handle('open-how-it-works', () => shell.openExternal('https://ponderdev.com/tools/just-sound/how-it-works'));

  // Only a file that was chosen or dropped, or one this app wrote (and the
  // folder a batch wrote into): a page that could name any path would be
  // showing any file on the disk in the file manager.
  ipcMain.handle('reveal', (_e, file) => {
    let real;
    try { real = fs.realpathSync(path.resolve(String(file))); } catch (err) { return false; }
    if (!allowed.has(real) && !produced.has(real)) return false;
    shell.showItemInFolder(real);
    return true;
  });

  // Takes no argument on purpose. A handler that accepts a URL and passes it
  // to the operating system hands the page whatever the OS will open, which
  // is a great deal more than a web address. There is one destination and it
  // is written here.
  ipcMain.handle('open-site', () => shell.openExternal('https://ponderdev.com'));

  // The GPL wants its notices readable by whoever has the app, not just by
  // whoever finds the repo, so they open in a local window of their own. Also
  // a local file, also no network.
  ipcMain.handle('open-licences', () => {
    if (licenceWindow && !licenceWindow.isDestroyed()) return licenceWindow.focus();
    licenceWindow = new BrowserWindow({
      width: 720,
      height: 680,
      title: words.t('Licences and credits'),
      ...frame(),
      webPreferences: { contextIsolation: true, nodeIntegration: false },
    });
    dress(licenceWindow);
    licenceWindow.setMenuBarVisibility(false);
    licenceWindow.loadFile(path.join(__dirname, 'renderer', 'licenses.html'));
  });

  /* === DOMAIN IPC FOR JUST SOUND ======================================
   *
   * Everything above is shell and is the same in every tool. Everything below
   * is this one.
   *
   * Two rules run through all of it. Picking or dropping a file is the only
   * thing that grants the page permission to read it, so every handler that
   * takes a path puts it to requireAllowed first. And nothing here writes over
   * a file somebody already had: this is the second of the three places that
   * is enforced, after plan.js decides the name and before the engine asserts
   * it again on its own side.
   * ==================================================================== */

  const VIDEO_EXTENSIONS = VIDEO.map((e) => e.slice(1));
  const AUDIO_EXTENSIONS = AUDIO.map((e) => e.slice(1));

  // A sound file is as welcome as a video (levelling a voice recording is a
  // whole job on its own), so the Open window shows both. Several files, and
  // on a Mac folders too, at once. Windows and Linux cannot offer files and
  // folders in one window (asked for both, they show a folder picker), so
  // there it picks files, and the start screen's Choose a folder (pick-folder)
  // brings a folder in.
  ipcMain.handle('pick-files', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: words.t('Choose videos or sound files'),
      defaultPath: lastOpenDir || app.getPath('documents'),
      properties: process.platform === 'darwin' ? ['openFile', 'openDirectory', 'multiSelections'] : ['openFile', 'multiSelections'],
      filters: [{ name: words.t('Video and sound'), extensions: [...VIDEO_EXTENSIONS, ...AUDIO_EXTENSIONS] }],
    });
    if (r.canceled || !r.filePaths.length) return [];
    lastOpenDir = path.dirname(r.filePaths[0]);
    // Picking a file is the only thing that grants the page permission to see
    // it. Everything downstream checks against this set.
    return allowMedia(r.filePaths);
  });

  // Folders only, for Windows and Linux, where pick-files cannot offer them.
  ipcMain.handle('pick-folder', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: words.t('Choose a folder'),
      defaultPath: lastOpenDir || app.getPath('documents'),
      properties: ['openDirectory', 'multiSelections'],
    });
    if (r.canceled || !r.filePaths.length) return [];
    lastOpenDir = r.filePaths[0];
    return allowMedia(r.filePaths);
  });

  // What several paths, or a folder, hold (scan.cjs). Only paths that were
  // picked or dropped are looked into, and what is found inside a folder is
  // admitted as the folder was. single: one path that is not a folder, which
  // the window takes the way it always took one file.
  ipcMain.handle('gather', async (_e, paths) => {
    const list = Array.isArray(paths) ? paths.filter((p) => typeof p === 'string' && p) : [];
    requireAllowed(list);
    const found = await scan(list);
    allowMedia(found.files.map((f) => f.path));
    for (const f of found.files) gathered.set(f.path, f.from);
    if (found.files[0]) lastOpenDir = path.dirname(found.files[0].path);
    return { ...found, single: list.length === 1 && found.folders === 0, enhancer: Boolean(enhancerPath()) };
  });

  ipcMain.handle('pick-music', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: words.t('Choose a music bed'),
      defaultPath: lastOpenDir || app.getPath('documents'),
      properties: ['openFile'],
      filters: [{ name: words.t('Audio'), extensions: AUDIO_EXTENSIONS }],
    });
    if (r.canceled) return null;
    lastOpenDir = path.dirname(r.filePaths[0]);
    return allowMedia(r.filePaths)[0] || null;
  });

  // The small picture for a file the person chose: a frame of a video, the
  // bars of a sound. Only a chosen file, and only ever made once.
  ipcMain.handle('picture', async (_e, file, kind) => {
    if (typeof file !== 'string' || (kind !== 'frame' && kind !== 'peaks')) return null;
    requireAllowed([file]);
    return pictures.picture(binary('ffmpeg'), file, kind, stamp(file));
  });

  /*
   * Measure the files a job reads.
   *
   * Both binaries go in, not just ffprobe: whether the sound landed on one
   * channel only is a filter graph measurement and ffprobe cannot run one. The
   * enhancer path goes in too, and may be null, which is how hasEnhancer comes
   * back honest rather than assumed.
   */
  ipcMain.handle('probe', async (_e, job) => {
    jobSources(job);
    return measure(job);
  });

  /*
   * Where the finished file would go, if nothing else is said.
   *
   * plan.js decides the name and is handed fs.existsSync to check collisions
   * with, because it has no filesystem of its own and is not about to be given
   * one. The page shows this and can change it, and either way the engine
   * checks the answer again before it spawns anything.
   */
  ipcMain.handle('suggest-output', async (_e, job) => {
    jobSources(job);
    // In a flow the result goes in the flow's folder, not beside the original.
    const dir = beltTurn && beltTurn.workDir;
    if (dir) return plan.outputFor({ ...job, output: { ...(job.output || {}), dir, path: null } }, fs.existsSync);
    return plan.outputFor(job, fs.existsSync);
  });

  /*
   * The Save window, with the chosen format first among its types, so the name
   * typed in it takes that extension. A name typed with none gets the chosen
   * format's here as well, because a platform's window does not always add it
   * and a file with no extension is one no player will open.
   */
  ipcMain.handle('choose-output', async (_e, defaultPath, format) => {
    const formats = plan.OUTPUT_FORMATS;
    const chosen = formats[format] ? format : plan.DEFAULT_FORMAT;
    const order = [chosen, ...Object.keys(formats).filter((k) => k !== chosen)];
    // In a flow the result goes into the flow's folder, under a free name, with no dialog.
    const inTheFlow = beltTurn && defaultPath && beltTurn.outputFor(path.basename(String(defaultPath)));
    if (inTheFlow) return withExtension(inTheFlow, chosen);
    const r = await dialog.showSaveDialog(win, {
      title: words.t('Where should the finished file go'),
      defaultPath: defaultPath || undefined,
      filters: order.map((k) => ({ name: plan.formatLabel(k), extensions: [formats[k].ext.slice(1)] })),
    });
    if (r.canceled || !r.filePath) return null;
    return withExtension(r.filePath, chosen);
  });

  /*
   * run: a number the window gives each press of the button on several files,
   * so a folder's results folder is chosen once per run ("Holiday (sound)",
   * then "Holiday (sound) 2" the next time). With one, `out` is not the page's
   * word: main works out where this file's result goes from where it came in
   * (gather's record) and `beside`, and makes the folder.
   */
  ipcMain.handle('process', async (_e, { job, out, run, beside }) => {
    if (running) return { ok: false, error: words.t('Something is already being worked on') };
    // A real run takes over: a preview still being made is stopped first.
    if (previewing) previewing.cancel();
    let where = null;
    try {
      const sources = jobSources(job);

      const flowDir = beltTurn && beltTurn.workDir;
      if (flowDir) {
        // In a flow every result lands in the flow's folder, whatever the page asked for.
        const kept = !run && typeof out === 'string' && path.dirname(path.resolve(out)) === flowDir;
        if (!kept) out = plan.outputFor({ ...job, output: { ...(job.output || {}), dir: flowDir, path: null } }, fs.existsSync);
      } else if (run) {
        if (!placing || placing.run !== run || placing.beside !== Boolean(beside)) {
          placing = { run, beside: Boolean(beside), place: places({ beside }) };
        }
        const file = path.resolve(job.video);
        where = placing.place({ path: file, from: gathered.get(file) || null });
        out = plan.outputFor({ ...job, output: { ...(job.output || {}), dir: where.dir || null, path: null } }, fs.existsSync);
        if (where.dir) await fsp.mkdir(where.dir, { recursive: true });
      }

      // A save dialog will happily offer a file that already exists, and it
      // will happily offer the video itself, so both refusals live behind it
      // rather than in it. Said in a sentence somebody can act on.
      if (!run && !flowDir) {
        const settled = plan.settleOutput(out, job.output && job.output.format);
        if (settled.error) throw new Error(settled.error);
        out = settled.path;
      }
      if (plan.isDeviceName(out)) {
        throw new Error(words.t('{name} is a name Windows keeps for a device, so nothing would be saved. Choose another name.', { name: path.basename(out) }));
      }
      if (!plan.isSafeOutput(out, sources)) {
        throw new Error(words.t('That is one of the files being read. Just Sound never writes over your originals, so pick another name.'));
      }
      if (fs.existsSync(out)) {
        throw new Error(words.t('There is already a file with that name, and Just Sound never writes over one. Pick another name.'));
      }

      const ctl = engine.control();
      running = ctl;
      const measurements = await measure(job);
      // Lossless is asked for in the job's output, and goes to the engine the
      // way the command line's --lossless does.
      const output = (job && job.output) || {};
      const lossless = output.lossless === true;
      const losslessCodec = plan.LOSSLESS_CODECS.includes(output.losslessCodec) ? output.losslessCodec : switches.LOSSLESS_CODEC;
      const result = await engine.process(bins(), job, measurements, { out, ctl, lossless, losslessCodec }, (p) => {
        if (win && !win.isDestroyed()) win.webContents.send('process-progress', p);
      });

      // The finished file was written by this app rather than chosen in a
      // dialog, so nothing has admitted it yet, and the page cannot play back
      // what it just made without that. Admitting the one path just written is
      // the narrowest way to allow it.
      allowMedia([result.path]);
      try { produced.add(fs.realpathSync(result.path)); } catch (err) { /* nothing to record */ }
      if (where && where.folder) { try { produced.add(fs.realpathSync(where.folder)); } catch (err) { /* nothing to record */ } }
      return { ok: true, path: result.path, enhanced: result.enhanced, fallback: Boolean(result.fallback), folder: flowDir && run ? flowDir : where && where.folder, codec: lossless ? plan.losslessCodecFor(output.format, losslessCodec).codec : null };
    } catch (err) {
      // Stopped or failed: a results folder made for this file and left empty
      // goes again, up to the results folder itself, so nothing empty is left.
      if (where && where.folder) {
        for (let dir = where.dir; dir.startsWith(where.folder); dir = path.dirname(dir)) {
          try { await fsp.rmdir(dir); } catch { break; }
          if (dir === where.folder) break;
        }
      }
      if (err && err.cancelled) return { ok: false, cancelled: true, error: words.t('Stopped') };
      return { ok: false, error: String((err && err.message) || err) };
    } finally {
      running = null;
    }
  });

  ipcMain.handle('cancel', () => {
    if (running) running.cancel();
  });

  /*
   * A preview: the first seconds of the file through the current settings,
   * written as a small m4a in a folder of its own so the page can play it.
   * Always sound only and never lossless, whatever the job's output says.
   */
  ipcMain.handle('preview', async (_e, job) => {
    if (previewing) previewing.cancel();
    removePreview();
    const ctl = engine.control();
    previewing = ctl;
    let dir = null;
    try {
      // Only files the person chose, the same as a real run.
      jobSources(job);
      const measurements = await measure(job);
      if (ctl.cancelled) return { ok: false, cancelled: true };
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'justsound-preview-'));
      previewDir = dir;
      const pjob = { ...job, output: { ...((job && job.output) || {}), format: 'm4a', lossless: false, path: null, dir: null } };
      const out = path.join(dir, 'preview.m4a');
      const result = await engine.process(bins(), pjob, measurements, { out, ctl, lossless: false, limitSec: PREVIEW_SECONDS }, () => {});
      if (ctl.cancelled) throw Object.assign(new Error('cancelled'), { cancelled: true });
      allowMedia([result.path]);
      return { ok: true, path: result.path };
    } catch (err) {
      if (dir) {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* nothing to clean */ }
        if (previewDir === dir) previewDir = null;
      }
      if (err && err.cancelled) return { ok: false, cancelled: true };
      return { ok: false, error: words.t('A preview could not be made: {why}', { why: String((err && err.message) || err) }) };
    } finally {
      if (previewing === ctl) previewing = null;
    }
  });

  ipcMain.handle('cancel-preview', () => {
    if (previewing) previewing.cancel();
  });
}

/*
 * Closing the window, Alt+F4, Cmd+Q and the quit that follows the last window
 * all come through the window's close. While a file is being worked on that
 * asks first; leaving means stopping the run, and the engine's own clean-up
 * removes the half-written file before the window goes.
 */
let quitConfirmed = false;
let asking = false;

function guardClose(w) {
  w.on('close', (e) => {
    if (quitConfirmed || !running) return;
    e.preventDefault();
    if (asking) return;
    asking = true;
    dialog.showMessageBox(w, {
      type: 'question',
      buttons: [words.t('Keep working'), words.t('Stop and quit')],
      defaultId: 0,
      cancelId: 0,
      title: 'Just Sound',
      message: words.t('A file is still being worked on.'),
      detail: words.t('If you quit now it is stopped and nothing is saved. Your original is not touched.'),
    }).then(async ({ response }) => {
      asking = false;
      if (response !== 1) return;
      quitConfirmed = true;
      if (running) running.cancel();
      for (let i = 0; i < 50 && running; i++) await new Promise((r) => setTimeout(r, 100));
      if (!w.isDestroyed()) w.close();
    }).catch(() => { asking = false; });
  });
}

function createWindow() {
  win = new BrowserWindow({
    ...fitToScreen(WINDOW_OPTIONS),
  });
  dress(win);
  guardClose(win);
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // A Linux AppImage asks once to be in the applications menu. After the page
  // has told main its language, so the question is in it.
  win.webContents.once('did-finish-load', () => {
    setTimeout(() => { offerMenuEntry({ app, dialog, win, words }).catch(() => {}); }, 1500);
  });
}

// A test sets JUST_TEST_NO_WINDOW so requiring this file registers the
// handlers without also opening a window. require.main is not this file when
// Electron 43 runs from source (npm start), so it cannot be the guard.
if (process.env.JUST_TEST_NO_WINDOW !== '1') {
  registerHandlers();
  app.whenReady().then(() => {
    serveMedia();
    createWindow();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => { if (previewing) previewing.cancel(); removePreview(); });
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

module.exports = {
  registerHandlers, serveMedia, allowMedia, requireAllowed, mediaUrl,
  binary, enhancerPath, useEnhancerInstead, WINDOW_OPTIONS, MEDIA_SCHEME, guardClose, withExtension,
  turn: () => beltTurn,
};
