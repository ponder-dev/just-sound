'use strict';
process.env.KIT_NO_EXTERNAL = '1';   // never the person's real browser: the kit's guard records every external open instead
const { fitCheck } = require('../scripts/kit/window-test.cjs');   // before main: this is what puts the guard in

/*
 * BRIDGE, below, is the only per-tool part of this file. Everything else is
 * the shared conformance test and stays identical across the family, so a fix
 * found in one tool is a fix in all of them.
 *
 * Boots the real window offscreen and checks it renders.
 *
 *   env -u ELECTRON_RUN_AS_NODE electron test/window.test.cjs [screenshot.png]
 *
 * This layer exists for what nothing else catches, and every check below is
 * here because something got through without it: a policy that blocked its own
 * stylesheet, a preload that died silently because a sandboxed preload cannot
 * require a local file, a footer that quietly lost its credit, a window
 * background that drifted away from --bg and flashed the wrong color. It also
 * exercises the media scheme, because a protocol handler that will stream any
 * absolute path is a file read primitive dressed up as a convenience, and the
 * only proof it is not one is watching it refuse.
 */

const { app, BrowserWindow, session, dialog, shell } = require('electron');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { execFileSync, spawnSync } = require('node:child_process');
const binaries = require('../src/binaries.cjs');
const where = require('../src/kit/binaries.cjs');

// Its own Electron profile for every run, removed on exit: a test that hangs
// cannot leave its language (localStorage) or anything else set for the next
// tool's test, and two runs at once never share a profile.
const profile = fs.mkdtempSync(path.join(os.tmpdir(), path.basename(path.resolve(__dirname, '..')) + '-window-test-'));
app.setPath('userData', profile);
process.on('exit', () => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* left for the system's temp clean-up */ } });

// The real handlers and the real window options, so this checks the window
// main actually builds rather than one written here to make the test pass.
// Set before main is required, so main registers its handlers but leaves the
// window to this test.
process.env.JUST_TEST_NO_WINDOW = '1';
const main = require('../src/main.cjs');
if (!require('electron').shell.openExternal.kitGuard) throw new Error('shell.openExternal is not guarded, so a click in this test could open the real browser (KIT_NO_EXTERNAL and the kit guard in scripts/kit/window-test.cjs)');
const { dress } = require('../src/kit/window.cjs');
main.registerHandlers();

const ROOT = path.join(__dirname, '..');
const RENDERER = path.join(ROOT, 'src', 'renderer');
// After this file's name: a picture to write, then a folder for a picture of
// every tab at both sizes. Switches such as --no-sandbox may come before the
// file's name, so the arguments are found after it, never by a fixed place.
const after = process.argv.slice(process.argv.findIndex((a) => /window\.test\.cjs$/.test(a)) + 1).filter((a) => !a.startsWith('-'));
const shot = after[0];
const shotsDir = after[1];
const problems = [];

/* === THE ONE PER-TOOL PART ===============================================
 * Every key the renderer is allowed to expect, and nothing else is promised.
 * The first five are the standard set and are in every tool. Just Sound's own
 * are below them, and each one is added here as it is added to
 * src/preload.cjs.
 *
 * This is checked in both directions on purpose. A key here and not on the
 * bridge is a renderer calling something that does not exist. A key on the
 * bridge and not here is surface nobody decided to expose.
 * ====================================================================== */
const BRIDGE = [
  'openSite', 'openLicences', 'revealFile', 'admitDropped', 'fileUrl',
  'skillText', 'openHowItWorks',
  'pickFiles', 'pickFolder', 'gather', 'pickMusic', 'picture', 'probe', 'suggestOutput', 'chooseOutput',
  'processJob', 'cancel', 'onProgress',
  // Hear a preview: the first ten seconds through the current settings, and its stop.
  'preview', 'cancelPreview',
  // The window's language (the kit's, kit/lang.cjs): main follows it, a wrong
  // translation opens the tool's own issue page, and a switch has main reload
  // the window, since a page cannot reload itself where navigation is refused.
  'language', 'translationMistake', 'openSibling', 'reloadWindow',
  // Your turn in a flow (the kit's, kit/turn.cjs): an object of three functions.
  'turn',
];
// Not functions: the version main puts on argv for the start screen, and whether the
// start screen has Choose a folder (Windows and Linux).
const BRIDGE_VALUES = ['version', 'folderButton'];

app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});

/* --- checks that do not need a window ---------------------------------- */

function checkWindowOptions() {
  const opts = main.WINDOW_OPTIONS;
  const web = opts.webPreferences || {};
  // The page background is #12131a, and a window that does not match it
  // flashes the old color on launch and shows it around the content while
  // the window is being resized.
  if (String(opts.backgroundColor).toLowerCase() !== '#12131a') {
    problems.push(`window backgroundColor is ${opts.backgroundColor}, should be #12131a`);
  }
  if (web.contextIsolation !== true) problems.push('contextIsolation must be on');
  if (web.nodeIntegration) problems.push('nodeIntegration must be off');
  // The reason the media scheme exists at all. Turning this off to let a
  // local page read local files is not a shortcut, it is removing the wall.
  if (web.webSecurity === false) problems.push('webSecurity is disabled, which the media scheme exists to avoid');
  if (!web.preload) problems.push('no preload, so the page would have no bridge at all');
}

// The two halves of the same color, in two files, which is exactly how they
// came apart last time. The page's palette is the kit's now (--bg in
// kit/kit.css), and main's backgroundColor has to be the same colour.
function checkBackgroundMatchesPalette() {
  const file = path.join(RENDERER, 'kit', 'kit.css');
  if (!fs.existsSync(file)) return problems.push('src/renderer/kit/kit.css is missing, run bin/kit-sync');
  const declared = (/--bg:\s*(#[0-9a-f]{3,8})/i.exec(fs.readFileSync(file, 'utf8')) || [])[1];
  if (!declared) return problems.push('the kit does not declare --bg, so the house palette is not there');
  if (declared.toLowerCase() !== String(main.WINDOW_OPTIONS.backgroundColor).toLowerCase()) {
    problems.push(`--bg is ${declared} but the window opens ${main.WINDOW_OPTIONS.backgroundColor}, `
      + 'so the wrong color is painted before the page renders');
  }
}

function checkPolicy() {
  const file = path.join(RENDERER, 'index.html');
  if (!fs.existsSync(file)) return problems.push('src/renderer/index.html is missing');
  const html = fs.readFileSync(file, 'utf8');

  const meta = /<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]*>/i.exec(html);
  if (!meta) return problems.push('index.html has no Content-Security-Policy');
  // Matched on the quote it opened with, because a policy is full of the
  // other kind: "default-src 'none'" would otherwise be read as "default-src".
  const policy = (/content=(["'])([\s\S]*?)\1/i.exec(meta[0]) || [])[2] || '';

  if (/script-src[^;]*unsafe-(inline|eval)/i.test(policy)) {
    problems.push('the policy allows inline or eval scripts, which defeats it');
  }
  // No unsafe-inline for styles either. Every visual state has to be a class
  // or a custom property, which is what keeps style attributes out.
  if (/style-src[^;]*unsafe-inline/i.test(policy)) {
    problems.push("the policy allows unsafe-inline styles, so a style attribute would work and the rule would rot");
  }
  // If the page shows local files through the scheme, the policy has to say
  // so or they silently never load.
  const media = /media-src([^;]*)/i.exec(policy) || /default-src([^;]*)/i.exec(policy);
  if (!media || !media[1].includes(`${main.MEDIA_SCHEME}:`)) {
    problems.push(`the policy does not allow ${main.MEDIA_SCHEME}:, so local files will not play. `
      + `Add "media-src 'self' ${main.MEDIA_SCHEME}:;" to the meta in index.html`);
  }

  if (!fs.existsSync(path.join(RENDERER, 'licenses.html'))) {
    problems.push('licenses.html is missing, so the licences window would open on nothing');
  }
}

/* --- the media scheme --------------------------------------------------- */

async function checkMediaScheme() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'window-test-'));
  const picked = path.join(dir, 'picked.mp4');
  fs.writeFileSync(picked, Buffer.from('0123456789'));
  const stranger = path.join(dir, 'not-picked.mp4');
  fs.writeFileSync(stranger, Buffer.from('secret'));

  try {
    // Only what was chosen is servable, and this is the one place that grants
    // it. Nothing else in the app may add to that set.
    main.allowMedia([picked]);

    const served = await session.defaultSession.fetch(main.mediaUrl(picked));
    if (served.status !== 200) problems.push(`a picked file was not served, got ${served.status}`);
    else if ((await served.text()) !== '0123456789') problems.push('the picked file came back wrong');

    const ranged = await session.defaultSession.fetch(main.mediaUrl(picked), {
      headers: { Range: 'bytes=2-5' },
    });
    if (ranged.status !== 206) problems.push(`byte ranges are not answered, got ${ranged.status}, so scrubbing would crawl`);
    else if ((await ranged.text()) !== '2345') problems.push('a byte range came back with the wrong bytes');

    // The refusals matter more than the successes. A path that was never
    // chosen, a file outside the working directory entirely, and the same
    // forbidden file reached through a traversal that normalises back to it.
    const forbidden = [
      stranger,
      '/etc/hosts',
      path.join(dir, '..', path.basename(dir), 'not-picked.mp4'),
    ];
    for (const file of forbidden) {
      const refused = await session.defaultSession.fetch(main.mediaUrl(file));
      if (refused.status !== 403 && refused.status !== 404) {
        problems.push(`the media scheme served ${file} with ${refused.status}, which makes it a file read primitive`);
      }
    }
  } catch (err) {
    problems.push('media scheme: ' + err.message);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}


/* --- a file, end to end -------------------------------------------------- */

function droppedFolder_bad(d) {
  return d.name !== 'Holiday' || d.facts !== '3 files · 0.1 MB' && !/^3 files · \d+(\.\d)? (KB|MB)$/.test(d.facts) || d.icon !== 'folder'
    || d.error || !d.where || d.dest || d.hear || d.preview || !d.go;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// A few seconds of sound, made here: a tone, so there is something to level.
function makeTone(ffmpeg, file, seconds = 2) {
  execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi',
    '-i', `sine=frequency=220:duration=${seconds}`, file]);
}

// The run's card has no tab: it stands under the main button, which shows, and
// the tool has scrolled the card wholly into view, at both window sizes.
/*
 * A room noise engine that will not run, in a folder of its own: a script that
 * fails, or on Windows a file that is not a program. Handed to main in place of
 * the real one, so the built-in filter has to take over.
 */
function brokenEngine() {
  const at = fs.mkdtempSync(path.join(os.tmpdir(), 'justsound-broken-engine-'));
  const file = path.join(at, process.platform === 'win32' ? 'deep-filter.exe' : 'deep-filter');
  if (process.platform === 'win32') fs.writeFileSync(file, 'not a program\r\n');
  else fs.writeFileSync(file, '#!/bin/sh\necho "will not run" >&2\nexit 3\n', { mode: 0o755 });
  return { file, remove: () => fs.rmSync(at, { recursive: true, force: true }) };
}
const FELL_BACK = 'The room noise engine did not run, so the built-in filter took the noise out instead.';

async function cardCheck(win, label, sizes, dir) {
  const out = [];
  const [w0, h0] = win.getContentSize();
  for (const [w, h] of sizes) {
    win.setContentSize(w, h);
    await wait(900);
    if (dir) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${label}-${w}x${h}.png`), (await win.webContents.capturePage()).toPNG());
    }
    const at = await win.webContents.executeJavaScript(`(() => {
      const go = document.getElementById('go').getBoundingClientRect(), card = document.getElementById('run').getBoundingClientRect();
      // The band under the main button is its box-shadow: 12px of offset and 12px of spread below it.
      const edge = card.top;
      const notes = document.getElementById('notes');
      const noteBox = notes && !notes.hidden ? notes.getBoundingClientRect() : null;
      return { bandClear: edge >= go.bottom + 24, edge: Math.round(edge), goBottom: Math.round(go.bottom),
        notesClear: !noteBox || noteBox.bottom <= go.top - 8, tab: !!document.querySelector('#side-tabs [data-value="k-run"]'), goShown: go.height > 0, under: card.top >= go.bottom - 1, inView: card.top >= 0 && card.bottom <= innerHeight + 1, card: [Math.round(card.top), Math.round(card.bottom)], tall: innerHeight };
    })()`);
    if (at.tab) out.push(`${label} ${h}: there should be no run tab`);
    if (!at.goShown) out.push(`${label} ${h}: the main button should show`);
    if (!at.under) out.push(`${label} ${h}: the card should be under the main button: ${JSON.stringify(at)}`);
    if (!at.bandClear) out.push(`${label} ${h}: the band under the main button covers the top of the card: ${JSON.stringify(at)}`);
    if (!at.notesClear) out.push(`${label} ${h}: a note sits in the fade above the main button: ${JSON.stringify(at)}`);
    if (!at.inView) out.push(`${label} ${h}: the card should be wholly in view: ${JSON.stringify(at)}`);
  }
  win.setContentSize(w0, h0);
  await wait(300);
  return out;
}

async function withSound(win, ffmpeg, seen) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'justsound-window-'));
  try {
    const tone = path.join(dir, 'tone.wav');
    makeTone(ffmpeg, tone);
    const bad = path.join(dir, 'notes.mp4');
    fs.writeFileSync(bad, 'not a video');
    // Choosing and dropping are what let the page read a file; the same call.
    main.allowMedia([tone, bad]);

    // A file that cannot be read goes back to the start screen with the reason
    // under the drop zone, and nothing of the settings is left showing.
    const unreadable = await win.webContents.executeJavaScript(`(async () => { ${seen}
      await openVideo(${JSON.stringify(bad)});
      const e = document.querySelector('#start .k-error');
      return { shown: seen(e), text: e.textContent, landed: document.getElementById('start').classList.contains('landed'), go: seen(document.getElementById('go')) };
    })()`);
    if (!unreadable.shown || !unreadable.text) problems.push('a file that is not media showed no error under the drop zone');
    if (unreadable.landed || unreadable.go) problems.push('after a bad file, the file row or the button was left showing');

    // A sound file lands in the file row and only then do the settings and the
    // button come in.
    const landed = await win.webContents.executeJavaScript(`(async () => { ${seen}
      await openVideo(${JSON.stringify(tone)});
      return {
        landed: document.getElementById('start').classList.contains('landed'),
        zone: seen(document.querySelector('#start .k-zone')),
        error: document.querySelector('#start .k-error').textContent,
        name: document.querySelector('#start .k-file-name').textContent,
        facts: document.querySelector('#start .k-file-facts').textContent,
        icon: document.querySelector('#start .k-file > svg').dataset.icon,
        voice: seen(document.getElementById('voice-enabled')),
        go: seen(document.getElementById('go')) && !document.getElementById('go').disabled,
        destination: document.getElementById('destination').textContent,
        music: seen(document.getElementById('volume')),
        run: document.getElementById('run').dataset.state,
      };
    })()`);
    if (!landed.landed || landed.zone || landed.error) problems.push('a sound file did not replace the drop zone with the file row: ' + JSON.stringify(landed));
    if (landed.name !== 'tone.wav' || !/^0:02 · sound: pcm/.test(landed.facts)) problems.push(`file row is wrong: ${landed.name} / ${landed.facts}`);
    if (landed.icon !== 'audio') problems.push('a sound file should show the audio icon in the file row, saw ' + landed.icon);
    if (!landed.voice || !landed.go) problems.push('after a file, the settings and an enabled main button should show');

    // Mains hum: found in a file that has it and said above the button, and the
    // setting in the Level tab reaches the job.
    const humming = path.join(dir, 'hum.wav');
    execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi',
      '-i', 'aevalsrc=0.1*sin(2*PI*220*t)+0.03*sin(2*PI*50*t)+0.01*sin(2*PI*150*t):d=6', humming]);
    main.allowMedia([humming]);
    const humSeen = await win.webContents.executeJavaScript(`(async () => { ${seen}
      await openVideo(${JSON.stringify(humming)});
      const notes = () => document.getElementById('notes').textContent;
      const found = { note: notes(), choice: job().hum };
      const select = document.getElementById('hum');
      select.value = 'off';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      const off = { note: notes(), choice: job().hum };
      select.value = 'auto';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await openVideo(${JSON.stringify(tone)});
      return { found, off, clean: notes() };
    })()`);
    if (!/mains hum at 50 Hz/.test(humSeen.found.note) || humSeen.found.choice !== 'auto') problems.push('hum in a file is not said: ' + JSON.stringify(humSeen));
    if (/hum/.test(humSeen.off.note) || humSeen.off.choice !== 'off') problems.push('Leave it does not reach the job: ' + JSON.stringify(humSeen));
    if (/hum/.test(humSeen.clean)) problems.push('a clean file is said to have hum: ' + JSON.stringify(humSeen));

    // Hear a preview: shown for a file with sound, hidden for one without. It
    // makes ten seconds of a longer file and plays them, a changed setting makes
    // a new one, and pressing while one is being made cancels it and leaves no
    // folder behind. (A batch hides it too: see the dropped folder check.)
    const pvLong = path.join(dir, 'long.wav');
    makeTone(ffmpeg, pvLong, 30);
    const pvSilent = path.join(dir, 'silent.mp4');
    execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=25:duration=1',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', pvSilent]);
    main.allowMedia([pvLong, pvSilent]);
    const previewDirs = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('justsound-preview-'));
    const previewsBefore = previewDirs().length;
    const pvPage = (code) => win.webContents.executeJavaScript(`(async () => { ${seen} const wait = (ms) => new Promise((r) => setTimeout(r, ms)); ${code} })()`);
    const pvQuiet = await pvPage(`await openVideo(${JSON.stringify(pvSilent)}); await wait(500);
      return seen(document.getElementById('preview-play'));`);
    if (pvQuiet) problems.push('Hear a preview showed for a file with no sound');
    const pvOffered = await pvPage(`await openVideo(${JSON.stringify(pvLong)}); await wait(500);
      return seen(document.getElementById('preview-play'));`);
    if (!pvOffered) problems.push('Hear a preview did not show for a file with sound');
    const pvPress = () => pvPage(`document.getElementById('preview-play').click();
      for (let i = 0; i < 300 && (document.getElementById('preview-play').textContent !== 'Stop'); i++) await wait(100);
      const player = document.getElementById('preview-player');
      for (let i = 0; i < 50 && !(player.duration > 0); i++) await wait(100);
      return { src: player.getAttribute('src') || '', label: document.getElementById('preview-play').textContent, error: document.getElementById('preview-error').textContent, duration: player.duration };`);
    const pvFirst = await pvPress();
    const pvFile = decodeURIComponent((pvFirst.src.split('?')[0] || '').replace(/^[a-z-]+:\/\/[^/]*/, ''));
    if (!pvFirst.src || pvFirst.error) problems.push('pressing Hear a preview set no source or said: ' + JSON.stringify(pvFirst));
    else if (!(pvFirst.duration > 9 && pvFirst.duration < 11)) problems.push('the preview of a 30 second file should be about 10 seconds: ' + JSON.stringify(pvFirst));
    if (previewDirs().length !== previewsBefore + 1) problems.push('a preview should leave exactly one justsound-preview folder while it is kept');
    if (pvFile && !/justsound-preview-/.test(pvFile) && !/justsound-preview-/.test(decodeURIComponent(pvFirst.src))) problems.push('the preview did not play from a preview folder: ' + pvFirst.src);
    // Stop it, then change a setting and press again: a different file.
    await pvPage(`document.getElementById('preview-play').click(); await wait(300);`);
    const pvSecond = await pvPage(`const f = document.getElementById('normalise');
      f.checked = !f.checked; f.dispatchEvent(new Event('change', { bubbles: true })); await wait(300);
      document.getElementById('preview-play').click();
      for (let i = 0; i < 300 && document.getElementById('preview-play').textContent !== 'Stop'; i++) await wait(100);
      return document.getElementById('preview-player').getAttribute('src') || '';`);
    if (!pvSecond || pvSecond === pvFirst.src) problems.push('a changed setting did not make a new preview: ' + pvFirst.src + ' then ' + pvSecond);
    // Pressing while one is being made cancels it and leaves no folder.
    await pvPage(`document.getElementById('preview-play').click(); await wait(300);
      const f = document.getElementById('normalise'); f.checked = !f.checked; f.dispatchEvent(new Event('change', { bubbles: true })); await wait(300);`);
    const pvCancelled = await pvPage(`const b = document.getElementById('preview-play');
      // Read at once: the label changes on the press itself, and on a fast
      // machine ten seconds of preview can be made inside a longer wait.
      b.click();
      const making = b.textContent;
      await wait(20);
      b.click(); await wait(1500);
      return { making, after: b.textContent, error: document.getElementById('preview-error').textContent };`);
    if (pvCancelled.making !== 'Making a preview') problems.push('the second press did not land while the preview was being made: ' + JSON.stringify(pvCancelled));
    if (pvCancelled.error) problems.push('cancelling a preview said it failed: ' + pvCancelled.error);
    if (pvCancelled.after !== 'Hear a preview') problems.push('after cancelling a preview the button should read Hear a preview: ' + JSON.stringify(pvCancelled));
    if (previewDirs().length > previewsBefore + 1) problems.push('a cancelled preview left a folder behind in the temp folder');
    await pvPage(`await openVideo(${JSON.stringify(tone)}); await wait(500);`);
    // The format is one menu that is never blank. By default each file starts
    // on its own kind (a sound file comes out as m4a, a .mov as MOV), and a pick
    // for one file does not carry to the next. "Remember my choice" holds the
    // pick for every file, and the box and the pick survive a restart.
    if (landed.destination !== path.join(dir, 'tone-sound.m4a')) problems.push('the destination is not beside the file: ' + landed.destination);
    const movie = path.join(dir, 'movie.mov');
    execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=160x120:rate=25:duration=1',
      '-f', 'lavfi', '-i', 'sine=frequency=180:duration=1', '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', movie]);
    main.allowMedia([movie]);
    // Names are compared by their last part and their extension, so a Windows
    // path with backslashes reads the same as one with slashes.
    const defaults = await win.webContents.executeJavaScript(`(async () => {
      const wait = () => new Promise((r) => setTimeout(r, 300));
      const pick = async (id, value) => { const n = document.getElementById(id); n.value = value; n.dispatchEvent(new Event('change', { bubbles: true })); await wait(); };
      const tick = async (on) => { const n = document.getElementById('remember-format'); n.checked = on; n.dispatchEvent(new Event('change', { bubbles: true })); await wait(); };
      const read = () => [document.getElementById('format').value, document.getElementById('destination').textContent.split(/[\\\\/]/).pop()];
      const menu = document.getElementById('format');
      const seen = {
        shipped: read(),
        options: Array.from(menu.options).map((o) => o.value),
        firstText: menu.options[0].textContent,
        blank: menu.selectedIndex < 0 || menu.value === '',
        box: document.getElementById('remember-format').checked,
        second: Boolean(document.getElementById('default-output') || document.getElementById('default-output-field')),
      };
      await pick('format', 'mp4'); seen.mp4 = read();
      await pick('format', 'm4a'); seen.m4a = read();
      await pick('format', 'follow'); seen.follow = read();
      await pick('format', 'mkv'); seen.chosen = read();
      // Unticked: another file of another kind goes back to following its own kind.
      await openVideo(${JSON.stringify(movie)}); seen.otherKind = read(); seen.otherKindText = menu.options[0].textContent;
      await openVideo(${JSON.stringify(tone)}); seen.backToSound = read();
      // Ticked: the pick holds for the next file, of any kind.
      await tick(true);
      await pick('format', 'mkv');
      await openVideo(${JSON.stringify(movie)}); seen.keptOnMovie = read();
      await openVideo(${JSON.stringify(tone)}); seen.keptOnSound = read();
      seen.stored = [localStorage.getItem('justsound') || ''];
      return seen;
    })()`);
    const want = (v) => JSON.stringify(v);
    if (defaults.blank || defaults.options[0] !== 'follow' || defaults.options.length !== 5) problems.push('the format menu is blank or lacks follow first: ' + JSON.stringify(defaults));
    if (!/^Same as the file/.test(defaults.firstText) || !/M4A/.test(defaults.firstText)) problems.push('the first format choice does not say what it follows: ' + defaults.firstText);
    if (defaults.box || defaults.second) problems.push('Remember my choice starts ticked, or the old second field is back: ' + JSON.stringify(defaults));
    if (want(defaults.shipped) !== want(['follow', 'tone-sound.m4a'])) problems.push('the first run does not show follow, written as m4a for a sound file: ' + JSON.stringify(defaults.shipped));
    if (want(defaults.mp4) !== want(['mp4', 'tone-sound.mp4'])) problems.push('choosing mp4 did not move the name: ' + JSON.stringify(defaults.mp4));
    if (want(defaults.m4a) !== want(['m4a', 'tone-sound.m4a']) || want(defaults.follow) !== want(['follow', 'tone-sound.m4a'])) problems.push('the m4a and follow choices are wrong: ' + JSON.stringify(defaults));
    if (want(defaults.chosen) !== want(['mkv', 'tone-sound.mkv'])) problems.push('a chosen format did not take: ' + JSON.stringify(defaults.chosen));
    if (want(defaults.otherKind) !== want(['follow', 'movie-sound.mov']) || !/MOV/.test(defaults.otherKindText)) problems.push('a second file of another kind did not start on its own kind: ' + JSON.stringify(defaults));
    if (want(defaults.backToSound) !== want(['follow', 'tone-sound.m4a'])) problems.push('a pick carried to the next file with the box unticked: ' + JSON.stringify(defaults.backToSound));
    if (want(defaults.keptOnMovie) !== want(['mkv', 'movie-sound.mkv']) || want(defaults.keptOnSound) !== want(['mkv', 'tone-sound.mkv'])) problems.push('a remembered pick did not hold for the next files: ' + JSON.stringify(defaults));

    // A restart (the window reloads): the box and the pick come back; unticked,
    // the menu follows again.
    const reload = async () => {
      const loaded = new Promise((r) => win.webContents.once('did-finish-load', r));
      win.webContents.reload();
      await loaded;
      await wait(600);
    };
    await reload();
    const afterRestart = await win.webContents.executeJavaScript(`({ box: document.getElementById('remember-format').checked, format: document.getElementById('format').value })`);
    if (!afterRestart.box || afterRestart.format !== 'mkv') problems.push('Remember my choice did not survive a restart: ' + JSON.stringify(afterRestart));
    await win.webContents.executeJavaScript(`(async () => { const n = document.getElementById('remember-format'); n.checked = false; n.dispatchEvent(new Event('change', { bubbles: true })); await new Promise((r) => setTimeout(r, 300)); })()`);
    await reload();
    const unticked = await win.webContents.executeJavaScript(`({ box: document.getElementById('remember-format').checked, format: document.getElementById('format').value })`);
    if (unticked.box || unticked.format !== 'follow') problems.push('unticking Remember my choice was not kept across a restart: ' + JSON.stringify(unticked));
    // Back to the state the checks below expect: the sound file open.
    await win.webContents.executeJavaScript(`openVideo(${JSON.stringify(tone)})`);
    await wait(600);

    // Lossless in the window: a box, ALAC by default, FLAC with mov or m4a
    // says it is written as ALAC beside the choice, and the job carries it.
    const lossless = await win.webContents.executeJavaScript(`(async () => {
      const wait = () => new Promise((r) => setTimeout(r, 300));
      const set = async (id, value) => { const n = document.getElementById(id); if (n.type === 'checkbox') n.checked = value; else n.value = value; n.dispatchEvent(new Event('change', { bubbles: true })); await wait(); };
      const box = document.getElementById('lossless');
      const note = document.getElementById('lossless-note');
      const shown = (n) => !n.hidden;
      const seen = { box: Boolean(box), start: box.checked, choiceHidden: !shown(document.getElementById('lossless-choice')), codec: document.getElementById('lossless-codec').value };
      await set('format', 'mp4');
      await set('lossless', true);
      seen.choice = shown(document.getElementById('lossless-choice'));
      await set('lossless-codec', 'flac'); seen.flacMp4 = shown(note);
      await set('format', 'mov'); seen.flacMov = { shown: shown(note), text: note.textContent };
      await set('format', 'm4a'); seen.flacM4a = shown(note);
      await set('lossless-codec', 'alac'); seen.alacM4a = shown(note);
      await set('lossless-codec', 'flac'); await set('format', 'mkv');
      seen.remembered = JSON.stringify(localStorage);
      return seen;
    })()`);
    if (!lossless.box || lossless.start || !lossless.choiceHidden || lossless.codec !== 'alac') problems.push('lossless should start unticked with ALAC: ' + JSON.stringify(lossless));
    if (!lossless.choice) problems.push('ticking lossless did not show the ALAC or FLAC choice');
    if (lossless.flacMp4 || lossless.alacM4a) problems.push('the FLAC note shows where it is not needed: ' + JSON.stringify(lossless));
    if (!lossless.flacMov.shown || !/ALAC/.test(lossless.flacMov.text) || !lossless.flacM4a) problems.push('FLAC with mov or m4a does not say ALAC is written: ' + JSON.stringify(lossless));
    if (!/lossless/.test(lossless.remembered) || !/flac/.test(lossless.remembered)) problems.push('the lossless choice is not remembered: ' + lossless.remembered);
    // What the page builds carries it: the job the window hands main.
    const carried = await win.webContents.executeJavaScript(`JSON.stringify(job())`);
    if (!/"lossless":true/.test(carried) || !/"losslessCodec":"flac"/.test(carried) || !/"format":"mkv"/.test(carried)) problems.push('the job does not carry lossless: ' + carried);
    // The run itself: the codec written comes back, and the done card says it.
    const flacOut = path.join(dir, 'lossless-run.mkv');
    const flacRun = await win.webContents.executeJavaScript(`window.justsound.processJob(job(), ${JSON.stringify(flacOut)})`);
    if (!flacRun.ok || flacRun.codec !== 'flac' || !fs.existsSync(flacOut)) problems.push('a lossless run did not report FLAC: ' + JSON.stringify(flacRun));
    const alacRun = await win.webContents.executeJavaScript(`(async () => { const f = document.getElementById('format'); f.value = 'mov'; f.dispatchEvent(new Event('change')); await new Promise((r) => setTimeout(r, 300)); return window.justsound.processJob(job(), ${JSON.stringify(path.join(dir, 'lossless-run.mov'))}); })()`);
    if (!alacRun.ok || alacRun.codec !== 'alac') problems.push('FLAC asked for in mov did not report ALAC: ' + JSON.stringify(alacRun));
    const card = await win.webContents.executeJavaScript(`(async () => { showSingleDone(${JSON.stringify(alacRun)}); return document.querySelector('#run .k-run-done-detail, #run .k-run-done').textContent; })()`);
    if (!/ALAC/.test(card)) problems.push('the done card does not say which codec was written: ' + card);
    await win.webContents.executeJavaScript(`(async () => { const n = document.getElementById('lossless'); n.checked = false; n.dispatchEvent(new Event('change', { bubbles: true })); const f = document.getElementById('format'); f.value = 'follow'; f.dispatchEvent(new Event('change', { bubbles: true })); await new Promise((r) => setTimeout(r, 300)); })()`);
    if (landed.music) problems.push('the music group shows before music is asked for');

    // A short window (an 800x600 screen leaves about 520 for the page): with a
    // file in, the main button stays in view (decided 2026-11-20).
    {
      const was = win.getContentSize();
      const least = win.getMinimumSize();
      win.setMinimumSize(320, 320);
      win.setContentSize(720, 520);
      await new Promise((r) => setTimeout(r, 300));
      const small = await win.webContents.executeJavaScript(`(() => {
        const app = document.getElementById('app') || document.scrollingElement;
        const b = document.getElementById('go').getBoundingClientRect();
        const box = (document.getElementById('app') || document.body).getBoundingClientRect();
        return { top: Math.round(b.top), bottom: Math.round(b.bottom), view: Math.round(Math.min(innerHeight, box.bottom)) };
      })()`);
      win.setMinimumSize(...least);
      win.setContentSize(...was);
      await new Promise((r) => setTimeout(r, 300));
      if (small.bottom > small.view || small.top < 0) problems.push('in a short window Work on the sound is out of view: ' + JSON.stringify(small));
    }


    // Settings never scroll out of sight: with a file in, every setting and the
    // main button are in view at the size the window opens at and at its
    // smallest height, at the fullest each gets (the music group open, the
    // folder line showing). The settings are one plain panel when the window is
    // tall enough, and tabs when it is not.
    {
      const run = (code) => win.webContents.executeJavaScript(code);
      const open = [main.WINDOW_OPTIONS.width, main.WINDOW_OPTIONS.height];
      const sizes = [open, [main.WINDOW_OPTIONS.minWidth, main.WINDOW_OPTIONS.minHeight]];
      // The least window must stay clear of the kit's one-column page.
      win.setContentSize(...sizes[1]);
      await wait(500);
      if (await run(`matchMedia('(max-width: 900px)').matches`)) problems.push('at the least window width the one-column page (max-width 900px) applies');
      win.setContentSize(...open);
      await wait(300);
      const panels = `[...document.querySelectorAll('main > #after > section.cols')].filter((p) => !p.hidden).map((p) => p.id).join()`;
      const plain = async () => ({ row: await run(`document.getElementById('side-tabs').hidden`), shown: await run(panels) });
      const ALL = 'panel-voice,panel-level,panel-music,panel-save';
      // The four panels stacked are about 930 tall, more than the window opens
      // at (800) even in three columns, so at the opening size the kit keeps
      // the tabs. Given room (a tall window, as on a big screen) the row is
      // hidden and every panel shows one under the other.
      win.setContentSize(open[0], 1300);
      await wait(600);
      const tall = await plain();
      if (!tall.row || tall.shown !== ALL) problems.push('in a tall window the settings should be one plain panel, no tabs: ' + JSON.stringify(tall));
      problems.push(...await fitCheck(win, [[open[0], 1300]]));
      if (shotsDir) { fs.mkdirSync(shotsDir, { recursive: true }); fs.writeFileSync(path.join(shotsDir, `plain-${open[0]}x1300.png`), (await win.webContents.capturePage()).toPNG()); }
      win.setContentSize(...open);
      await wait(500);
      await run(`document.getElementById('music-on').click(); document.getElementById('where-field').hidden = false; undefined`);
      await wait(300);
      problems.push(...await fitCheck(win, sizes));
      await run(`document.getElementById('music-on').click(); document.getElementById('where-field').hidden = true; undefined`);
      await wait(300);
      problems.push(...await fitCheck(win, sizes));
      if (shotsDir) {
        for (const sz of [sizes[1], open]) {
          win.setContentSize(...sz); await wait(500);
          fs.writeFileSync(path.join(shotsDir, `idle-${sz.join('x')}.png`), (await win.webContents.capturePage()).toPNG());
        }
      }
      // The run's card has no tab: it stands under the main button, which
      // shows as it always did, and the page has scrolled the card wholly into view.
      const rows = JSON.stringify(Array.from({ length: 14 }, (_, i) => ({ name: `clip-${i + 1}.wav`, state: i < 6 ? 'done' : i === 6 ? 'now' : 'waiting' })));
      for (const [state, code] of [
        ['working', `run.working({ what: 'Working on the sound', count: '7 of 14', fraction: 0.45, file: 'clip-7.wav' }); run.queue(${rows});`],
        ['done', `run.done({ title: 'Done.', detail: '14 files', where: '/tmp/Holiday (sound)' });`],
        ['failed', `run.reset(); run.failed('The folder it was saving to is gone.');`],
      ]) {
        await run(`(() => { ${code} })()`);
        await run(`inView()`); // what the tool does as a real run starts and ends
        await wait(500);
        problems.push(...await cardCheck(win, state, sizes, shotsDir));
        for (const p of await fitCheck(win, sizes)) problems.push(`${state}: ${p} ` + await run(`[...document.querySelectorAll('#app main > *, #after > *')].filter((e) => e.offsetHeight).map((e) => (e.id || e.className) + ':' + e.offsetHeight).join(' ')`));
      }
      await run(`run.reset()`);
      await wait(200);
      const tabNames = ['voice', 'level', 'music', 'save'];
      // At both sizes the tabs hold the panels one at a time.
      for (const sz of sizes) {
        win.setContentSize(...sz);
        await wait(500);
        if (await run(`document.getElementById('side-tabs').hidden`)) { problems.push(`${sz.join('x')}: the tabs should hold the four panels at this size`); continue; }
        const names = await run(`[...document.querySelectorAll('#side-tabs [role=tab]')].map((b) => b.dataset.value).join()`);
        if (names !== tabNames.join()) problems.push('the tabs should be voice, level, music and save: ' + names);
        for (const tab of tabNames) {
          await run(`document.querySelector('#side-tabs [data-value="${tab}"]').click()`);
          await wait(120);
          const only = await run(`[...document.querySelectorAll('main > #after > [role=tabpanel]')].filter((p) => !p.hidden).map((p) => p.id).join()`);
          if (only !== 'panel-' + tab) problems.push(`${tab}: only its own panel should show: ${only}`);
        }
        // A music problem said while another tab is open brings the music tab forward.
        await run(`document.querySelector('#side-tabs [data-value="save"]').click(); fail(document.getElementById('music-error'), 'test'); undefined`);
        if (!await run(`!document.getElementById('panel-music').hidden`)) problems.push('a music error said in another tab should open the music tab');
        await run(`document.getElementById('music-error').hidden = true; document.querySelector('#side-tabs [data-value="voice"]').click(); undefined`);
      }
      win.setContentSize(main.WINDOW_OPTIONS.width, main.WINDOW_OPTIONS.height);
      await wait(400);
    }

    // With a screenshot path, the settings are captured too, not only the start screen.
    if (shot) {
      // Tall, so the whole page is in the picture, with the music group open.
      win.setContentSize(1100, 2300);
      await win.webContents.executeJavaScript(`document.getElementById('music-on').click()`);
      await wait(700);
      fs.writeFileSync(shot.replace(/\.png$/, '') + '-landed.png', (await win.webContents.capturePage()).toPNG());
      await win.webContents.executeJavaScript(`document.getElementById('music-on').click()`);
      win.setContentSize(1100, 800);
    }

    // The music group opens with its checkbox and shuts with it.
    const music = await win.webContents.executeJavaScript(`(async () => { ${seen}
      const box = document.getElementById('music-on');
      box.click();
      const open = seen(document.getElementById('volume')) && seen(document.getElementById('pick-music'));
      const blocked = document.getElementById('go').disabled;
      box.click();
      return { open, blocked, shut: !seen(document.getElementById('volume')), unblocked: !document.getElementById('go').disabled };
    })()`);
    if (!music.open || music.shut !== true) problems.push('the music group did not open and close with its checkbox: ' + JSON.stringify(music));
    if (!music.blocked || !music.unblocked) problems.push('music asked for without a file should block the button, and not asking should free it: ' + JSON.stringify(music));

    // Worked end to end through the real handlers: the progress, the done card
    // with where it went and a way to show it, and a file that really is there.
    await win.webContents.executeJavaScript(`document.getElementById('format').value = 'm4a'; document.getElementById('format').dispatchEvent(new Event('change', { bubbles: true }));`);
    await wait(200);
    const outFile = path.join(dir, 'tone-sound.m4a');
    await win.webContents.executeJavaScript(`document.getElementById('go').click();`);
    let done = null;
    for (let i = 0; i < 300 && !(done && done.state === 'done'); i++) {
      await wait(200);
      done = await win.webContents.executeJavaScript(`(() => { ${seen} return {
        state: document.getElementById('run').dataset.state,
        title: document.querySelector('#run .k-run-done-title').textContent,
        where: document.querySelector('#run .k-run-done-where').textContent,
        reveal: seen(document.getElementById('reveal')) && document.getElementById('reveal').textContent,
        again: seen(document.getElementById('again')),
        failed: document.querySelector('#run .k-error').textContent,
        estimate: seen(document.getElementById('go')) && !document.getElementById('go').disabled,
      }; })()`);
      if (done.state === 'failed') break;
    }
    if (done.state !== 'done') problems.push('working on a sound file did not finish: ' + JSON.stringify(done));
    else {
      if (done.title !== 'Done.') problems.push('the done card does not say Done.: ' + done.title);
      if (done.where !== `Saved as tone-sound.m4a, next to the original in ${dir}`) problems.push('the done card does not say where it went: ' + done.where);
      if (done.reveal !== 'Show me the file' || !done.again) problems.push('the done card is missing Show me the file or Start again: ' + JSON.stringify(done));
      if (!fs.existsSync(outFile)) problems.push('the finished file is not where the card says');
    }
    problems.push(...await cardCheck(win, 'file-done', [[main.WINDOW_OPTIONS.width, main.WINDOW_OPTIONS.height], [main.WINDOW_OPTIONS.minWidth, main.WINDOW_OPTIONS.minHeight]], shotsDir));

    // The room noise engine failing: the built-in filter takes the noise out
    // instead, through the real handlers, and the done card says so rather
    // than passing it off as the usual result.
    {
      const broken = brokenEngine();
      main.useEnhancerInstead(broken.file);
      try {
        const noiseWas = await win.webContents.executeJavaScript(`(() => { const n = document.getElementById('noise-enabled'); const was = n.checked; if (!was) n.click(); return was; })()`);
        await win.webContents.executeJavaScript(`document.getElementById('go').click();`);
        let fell = null;
        for (let i = 0; i < 300 && !(fell && (fell.state === 'done' || fell.state === 'failed')); i++) {
          await wait(200);
          fell = await win.webContents.executeJavaScript(`({ state: document.getElementById('run').dataset.state, detail: document.querySelector('#run .k-run-done-detail').textContent, failed: document.querySelector('#run .k-error').textContent })`);
        }
        if (fell.state !== 'done') problems.push('a run with the room noise engine failing did not finish: ' + JSON.stringify(fell));
        else if (!fell.detail.includes(FELL_BACK) || fell.detail.includes('Room noise was taken out.')) problems.push('the done card does not say the built-in filter took over: ' + fell.detail);
        problems.push(...await cardCheck(win, 'file-done-fallback', [[main.WINDOW_OPTIONS.width, main.WINDOW_OPTIONS.height], [main.WINDOW_OPTIONS.minWidth, main.WINDOW_OPTIONS.minHeight]], shotsDir));
        if (!noiseWas) await win.webContents.executeJavaScript(`document.getElementById('noise-enabled').click()`);
      } finally {
        main.useEnhancerInstead(null);
        broken.remove();
      }
    }


    // A real file dropped on the window, through Chromium's own drop path (the
    // same one a drag from Finder, Explorer or a Linux file manager takes), so
    // the path comes from the bridge as it would for a person. One file comes
    // in the way it always did, and the folder choice is not offered for it.
    const cdp = win.webContents.debugger;
    cdp.attach('1.3');
    const dropOnce = async (target) => {
      for (const type of ['dragEnter', 'dragOver', 'drop']) {
        await cdp.sendCommand('Input.dispatchDragEvent', { type, x: 360, y: 300, data: { items: [], files: [target], dragOperationsMask: 1 } });
      }
    };
    // Drops, then waits (up to 30 s, returning as soon as it lands) for the file
    // row to show the dropped name; if the drop itself was lost, drops once more.
    const dropReal = async (target) => {
      const name = path.basename(target);
      const landedNow = () => win.webContents.executeJavaScript(`(async () => {
        for (let i = 0; i < 300 && document.querySelector('#start .k-file-name').textContent !== ${JSON.stringify(name)}; i++) await new Promise((r) => setTimeout(r, 100));
        return document.querySelector('#start .k-file-name').textContent === ${JSON.stringify(name)};
      })()`);
      await dropOnce(target);
      if (!(await landedNow())) {
        console.log('window test: the drop of ' + name + ' did not land, dropping it once more');
        await dropOnce(target);
        await landedNow();
      }
    };
    await dropReal(tone);
    const droppedFile = await win.webContents.executeJavaScript(`(async () => { ${seen}
      for (let i = 0; i < 300 && !document.getElementById('start').classList.contains('landed'); i++) await new Promise((r) => setTimeout(r, 100));
      return { name: document.querySelector('#start .k-file-name').textContent, where: seen(document.getElementById('where-field')), dest: seen(document.getElementById('destination')) };
    })()`);
    if (droppedFile.name !== 'tone.wav' || droppedFile.where || !droppedFile.dest) problems.push('one real file dropped did not come in as a single file: ' + JSON.stringify(droppedFile));


    // A real folder dropped the same way: it comes in whole, its name on the
    // file row and how many files are in it beside, with Save next to the
    // originals instead offered, and no single destination to show.
    const folder = path.join(dir, 'Holiday');
    fs.mkdirSync(path.join(folder, 'day two'), { recursive: true });
    makeTone(ffmpeg, path.join(folder, 'one.wav'));
    makeTone(ffmpeg, path.join(folder, 'day two', 'two.wav'), 3);
    fs.writeFileSync(path.join(folder, 'notes.mp4'), 'not a video');
    fs.writeFileSync(path.join(folder, '._one.wav'), 'resource fork');
    fs.writeFileSync(path.join(folder, 'old-sound.wav'), 'an earlier result');
    fs.mkdirSync(path.join(dir, 'Holiday (sound)'));
    fs.writeFileSync(path.join(dir, 'Holiday (sound)', 'earlier.wav'), 'x');
    await dropReal(folder);
    const droppedFolder = await win.webContents.executeJavaScript(`(async () => { ${seen}
      for (let i = 0; i < 300 && document.querySelector('#start .k-file-name').textContent !== 'Holiday'; i++) await new Promise((r) => setTimeout(r, 100));
      return {
        name: document.querySelector('#start .k-file-name').textContent,
        facts: document.querySelector('#start .k-file-facts').textContent,
        icon: document.querySelector('#start .k-file > svg').dataset.icon,
        error: document.querySelector('#start .k-error').textContent,
        where: seen(document.getElementById('where-field')),
        hint: document.getElementById('where-hint').textContent,
        dest: seen(document.getElementById('destination')),
        hear: seen(document.getElementById('hear')) || seen(document.getElementById('source-play')),
        preview: seen(document.getElementById('preview-play')),
        go: seen(document.getElementById('go')) && !document.getElementById('go').disabled,
        notes: seen(document.getElementById('notes')) ? [...document.querySelectorAll('#notes li')].map((li) => li.textContent) : [],
      };
    })()`);
    // What a folder run passed over is said in the command line's words, with its count: here
    // the earlier result and the one in the results folder inside, not the resource fork.
    const passed = 'Passed over 1 file named like Just Sound\'s own results ("name-sound", or inside a "folder (sound)"). To work on one, choose the file itself.';
    if (!droppedFolder.notes.includes(passed)) problems.push('the window does not say what the folder passed over: ' + JSON.stringify(droppedFolder.notes));
    // notes.mp4, one.wav and two.wav: the resource fork and the earlier result are passed over.
    if (droppedFolder_bad(droppedFolder)) problems.push('a folder dropped on the window did not come in: ' + JSON.stringify(droppedFolder));

    // Worked on end to end: each file on its own into a new folder beside the
    // folder, subfolders mirrored, each named as it would be beside its
    // original, the folder itself untouched, a file that cannot be read shown
    // as failed with its reason, and the card saying where they went.
    const before = fs.readdirSync(folder).sort().join();
    const ran = async (label) => {
      await win.webContents.executeJavaScript(`document.getElementById('go').click();`);
      let card = null;
      for (let i = 0; i < 400 && !(card && (card.state === 'done' || card.state === 'failed')); i++) {
        await wait(200);
        card = await win.webContents.executeJavaScript(`(() => { ${seen} return {
          state: document.getElementById('run').dataset.state,
          title: document.querySelector('#run .k-run-done-title').textContent,
          where: document.querySelector('#run .k-run-done-where').textContent,
          reveal: document.getElementById('reveal').textContent,
          revealSeen: seen(document.getElementById('reveal')),
          rows: [...document.querySelectorAll('#run .k-run-queue li')].map((li) => li.dataset.q + ': ' + li.querySelector('.k-q-name').textContent + (li.querySelector('.k-q-note') ? ' (' + li.querySelector('.k-q-note').textContent + ')' : '')),
        }; })()`);
      }
      if (card.state !== 'done') problems.push(`${label}: the run did not finish: ` + JSON.stringify(card));
      return card;
    };
    await win.webContents.executeJavaScript(`document.getElementById('format').value = 'm4a'; document.getElementById('format').dispatchEvent(new Event('change', { bubbles: true }));`);
    const first = await ran('a folder');
    problems.push(...await cardCheck(win, 'folder-done', [[main.WINDOW_OPTIONS.width, main.WINDOW_OPTIONS.height], [main.WINDOW_OPTIONS.minWidth, main.WINDOW_OPTIONS.minHeight]], shotsDir));
    const resultsA = path.join(dir, 'Holiday (sound) 2');
    if (first.title !== 'Done. 2 worked on, 1 could not be.') problems.push('the folder card does not tally: ' + first.title);
    if (first.where !== 'Saved 2 files in Holiday (sound) 2') problems.push('the folder card does not say where they went: ' + first.where);
    if (!first.revealSeen || first.reveal !== 'Show me the folder') problems.push('a folder run should offer Show me the folder: ' + first.reveal);
    if (!first.rows.some((r) => /^failed: notes\.mp4 \(.+\)$/.test(r))) problems.push('the unreadable file has no failed row with a reason: ' + first.rows.join(' | '));
    // What went wrong is written out in full under the list, which clips it.
    const details = await win.webContents.executeJavaScript(`[...document.querySelectorAll('#batch-details li')].map((li) => li.textContent)`);
    if (details.length !== 1 || !/^notes\.mp4 could not be read.{20,}/.test(details[0]) || /\.\.\.$/.test(details[0]) || /^notes\.mp4: notes\.mp4/.test(details[0])) problems.push('the failure was not written out in full under the list: ' + JSON.stringify(details));
    if (first.rows.length !== 3) problems.push('the list should hold the three files taken in: ' + first.rows.join(' | '));
    for (const f of ['one-sound.m4a', path.join('day two', 'two-sound.m4a')]) {
      if (!fs.existsSync(path.join(resultsA, f))) problems.push(`${f} is not in the results folder`);
    }
    if (fs.readdirSync(folder).sort().join() !== before) problems.push('the folder itself was touched');

    // Done again: a new folder, never over the first. Save next to the
    // originals instead puts each beside its own original.
    const second = await ran('a folder, again');
    if (second.where !== 'Saved 2 files in Holiday (sound) 3') problems.push('a second run should take a new results folder: ' + second.where);
    await win.webContents.executeJavaScript(`document.getElementById('beside').click();`);
    const third = await ran('a folder, beside');
    if (third.where !== 'Saved next to each original') problems.push('beside should say so: ' + third.where);
    if (third.revealSeen && third.reveal !== 'Show me the file') problems.push('beside should offer Show me the file: ' + third.reveal);
    for (const f of [path.join(folder, 'one-sound.m4a'), path.join(folder, 'day two', 'two-sound.m4a')]) {
      if (!fs.existsSync(f)) problems.push(`${f} is not beside its original`);
    }
    await win.webContents.executeJavaScript(`document.getElementById('beside').click();`);

    // A folder of nothing but earlier results says so, and why, on the start screen.
    {
      const only = path.join(dir, 'Done already');
      fs.mkdirSync(path.join(only, 'Older (sound)'), { recursive: true });
      fs.writeFileSync(path.join(only, 'a-sound.wav'), 'an earlier result');
      fs.writeFileSync(path.join(only, 'Older (sound)', 'b.wav'), 'an earlier result');
      fs.writeFileSync(path.join(only, '.DS_Store'), 'x');
      main.allowMedia([only]);
      const said = await win.webContents.executeJavaScript(`(async () => { ${seen}
        document.getElementById('again').click();
        await intake([${JSON.stringify(only)}]);
        const error = document.querySelector('#start .k-error');
        return seen(error) ? error.textContent : '';
      })()`);
      const want = 'There are no videos or sound files in Done already. Passed over 2 files named like Just Sound\'s own results ("name-sound", or inside a "folder (sound)"). To work on one, choose the file itself.';
      if (said !== want) problems.push('a folder where everything was passed over does not say so: ' + JSON.stringify(said));
      await win.webContents.executeJavaScript(`(async () => { await intake([${JSON.stringify(folder)}]); })()`);
    }

    // A very quiet voice under music that is not lowered: said before the run, as the command line says it.
    {
      const quiet = path.join(dir, 'quiet.wav');
      execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi',
        '-i', "aevalsrc=0.008*sin(2*PI*220*t)*gte(mod(t\\,4)\\,2):s=48000:d=12", quiet]);
      const bed = path.join(dir, 'bed.wav');
      makeTone(ffmpeg, bed, 12);
      main.allowMedia([quiet, bed]);
      const notes = await win.webContents.executeJavaScript(`(async () => {
        document.getElementById('again').click();
        await intake([${JSON.stringify(quiet)}]);
        document.getElementById('music-on').click();
        musicPath = ${JSON.stringify(bed)};
        await reread(musicUnreadable);
        const read = () => [...document.querySelectorAll('#notes li')].map((li) => li.textContent).filter((n) => /very quiet/.test(n));
        const ducked = read();
        document.getElementById('duck').click();
        const not = read();
        document.getElementById('duck').click();
        document.getElementById('again').click();
        await intake([${JSON.stringify(folder)}]);
        return { ducked, not };
      })()`);
      if (notes.ducked.length || notes.not.join() !== 'The voice is very quiet and the music is not ducked under it, so it may be hard to hear. Turn the music down, or duck it under the speech.') problems.push('a very quiet voice under music that is not ducked is not said: ' + JSON.stringify(notes));
    }

    // In a folder run each file's notes are said under the list, as the command line says them per file.
    {
      const takes = path.join(dir, 'Sides');
      fs.mkdirSync(takes);
      makeOneSided(ffmpeg, path.join(takes, 'side.wav'));
      main.allowMedia([takes]);
      const said = await win.webContents.executeJavaScript(`(async () => {
        document.getElementById('again').click();
        await intake([${JSON.stringify(takes)}]);
        document.getElementById('go').click();
        for (let i = 0; i < 600 && document.getElementById('run').dataset.state !== 'done'; i++) await new Promise((r) => setTimeout(r, 100));
        const lines = [...document.querySelectorAll('#batch-details li')].map((li) => li.textContent);
        document.getElementById('again').click();
        await intake([${JSON.stringify(folder)}]);
        return lines;
      })()`);
      if (said.join('|') !== 'side.wav: The sound is only on the left channel, so that side is copied to both.') problems.push('a folder run does not say what it did to one side: ' + JSON.stringify(said));
    }

    // A video as the music, as the command line takes one: its sound is what is heard.
    {
      const make = (name, ...args) => { const out = path.join(dir, name); execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args, out]); return out; };
      const picture = ['-f', 'lavfi', '-i', 'color=c=blue:s=64x64:d=12'];
      const song = make('song.mp4', ...picture, '-f', 'lavfi', '-i', 'sine=frequency=3000:duration=12', '-shortest');
      const mute = make('mute.mp4', ...picture);
      const talk = path.join(dir, 'talk.wav');
      makeTone(ffmpeg, talk, 12);
      main.allowMedia([talk]);
      const realOpen = dialog.showOpenDialog;
      let offered = [];
      let give = song;
      dialog.showOpenDialog = async (_w, options) => { offered = options.filters[0].extensions; return { canceled: false, filePaths: [give] }; };
      // How loud the bed's own note is in a result; without it this is near -90.
      const bedLevel = (file) => Number(/RMS level dB: (-?[\d.]+)/.exec(spawnSync(ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-af', 'highpass=f=2000,highpass=f=2000,highpass=f=2000,astats', '-f', 'null', '-'], { encoding: 'utf8' }).stderr)[1]);
      const page = (code) => win.webContents.executeJavaScript(`(async () => { const until = async (ok) => { for (let i = 0; i < 600 && !ok(); i++) await new Promise((r) => setTimeout(r, 100)); }; ${code} })()`);
      try {
        const made = await page(`document.getElementById('again').click(); await intake([${JSON.stringify(talk)}]);
          document.getElementById('music-on').click(); document.getElementById('pick-music').click();
          await until(() => measurements && measurements.music && !document.getElementById('go').disabled);
          document.getElementById('preview-play').click(); await until(() => previewPath); const preview = previewPath;
          previewNode.pause();
          document.getElementById('go').click(); await until(() => document.getElementById('run').dataset.state === 'done');
          return { preview, result: doneSingle && doneSingle.path };`);
        if (!offered.includes('mp4') || !offered.includes('mp3')) problems.push('the music picker does not offer videos and sound files: ' + offered.join());
        for (const [what, file] of Object.entries(made)) {
          if (!file || !(bedLevel(file) > -60)) problems.push(`the ${what} does not have the video's sound under it: ${file && bedLevel(file)}`);
        }
        give = mute;
        const refused = await page(`document.getElementById('pick-music').click(); await until(() => document.getElementById('go').disabled);
          const notes = [...document.querySelectorAll('#notes li.bad')].map((li) => li.textContent);
          document.getElementById('again').click(); await intake([${JSON.stringify(folder)}]); return notes;`);
        if (refused.join('|') !== 'The music file has no sound in it, so there is nothing to put under the video. Choose a sound file.') problems.push('a video with no sound as the music is not refused: ' + JSON.stringify(refused));
      } finally {
        dialog.showOpenDialog = realOpen;
      }
    }

    // The timing boxes take the command line's times as well as plain seconds, and still step
    // by the arrow keys and by their arrows.
    {
      const page = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`);
      await page(`document.getElementById('again').click(); await intake([${JSON.stringify(tone)}]); document.getElementById('music-on').click(); showTab('music');`);
      const read = await page(`const box = document.getElementById('start-at');
        const type = (v) => { box.value = v; box.dispatchEvent(new Event('input', { bubbles: true })); return job().music.startAt; };
        const key = (k) => { box.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); return box.value; };
        const out = { times: ['1:30', '1:02:03', '90', '1.5', '1,5', '.5', ''].map(type), shown: (type('1:30'), box.value) };
        out.up = key('ArrowUp'); out.down = key('ArrowDown'); type('2'); out.plain = key('ArrowUp'); type('0'); out.floor = key('ArrowDown');
        type('0:59.5'); out.over = key('ArrowUp');
        type('3');
        box.scrollIntoView({ block: 'center' });
        await new Promise((r) => setTimeout(r, 500));
        const r = box.parentElement.querySelector('.time-step');
        const at = r ? r.getBoundingClientRect() : null;
        out.at = at && { x: Math.round(at.right - 5), y: Math.round(at.top + at.height / 2 - 4) };
        return out;`);
      const want = { times: [90, 3723, 90, 1.5, 1.5, 0.5, 0], shown: '1:30', up: '1:30.5', down: '1:30', plain: '2.5', floor: '0', over: '1:00' };
      for (const [k, v] of Object.entries(want)) if (JSON.stringify(read[k]) !== JSON.stringify(v)) problems.push(`a timing box, ${k}: ${JSON.stringify(read[k])}, not ${JSON.stringify(v)}`);
      // A click on the box's own upper arrow, as a mouse makes it.
      if (read.at) {
        // Two moves, as a real pointer makes: Chromium's arrows learn which half it is over from the move.
        for (const down of [1, 0]) { win.webContents.sendInputEvent({ type: 'mouseMove', x: read.at.x, y: read.at.y + down }); await wait(200); }
        for (const type of ['mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, ...read.at, button: 'left', clickCount: 1 });
        await wait(500);
      }
      const clicked = await page(`const v = document.getElementById('start-at').value; document.getElementById('start-at').value = '0'; document.getElementById('again').click(); await intake([${JSON.stringify(folder)}]); return v;`);
      if (clicked !== '3.5') problems.push('a timing box\'s arrow did not step it: ' + clicked);
    }

    // What the command line refuses as a time, the window refuses in the same words.
    {
      const page = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`);
      await page(`document.getElementById('again').click(); await intake([${JSON.stringify(tone)}]); document.getElementById('music-on').click(); musicPath = ${JSON.stringify(tone)}; showTab('music'); await reread(musicUnreadable);`);
      const type = (id, v) => page(`const box = document.getElementById('${id}'); box.value = ${JSON.stringify(v)}; box.dispatchEvent(new Event('input', { bubbles: true }));
        return { notes: [...document.querySelectorAll('#notes li.bad')].map((li) => li.textContent), go: !document.getElementById('go').disabled, preview: !document.getElementById('preview-play').disabled };`);
      for (const [id, v, want] of [
        ['fade-in', '-3', 'Fade in -3: a time cannot be negative. Use seconds, mm:ss or hh:mm:ss.'],
        ['fade-out', 'soon', 'Fade out soon: not a time. Use seconds, mm:ss or hh:mm:ss.'],
        ['start-at', '1:', 'Comes in at 1:: not a time. Use seconds, mm:ss or hh:mm:ss.'],
      ]) {
        const said = await type(id, v);
        if (said.notes.join('|') !== want || said.go || said.preview) problems.push(`${v} in a timing box is not refused: ` + JSON.stringify(said));
        const back = await type(id, '0');
        if (back.notes.length || !back.go || !back.preview) problems.push(`the refusal of ${v} did not clear: ` + JSON.stringify(back));
      }
      await type('fade-in', '-3');
      const size = win.getSize();
      win.setSize(main.WINDOW_OPTIONS.minWidth, main.WINDOW_OPTIONS.minHeight);
      await wait(300);
      const seenAt = await page(`const note = document.querySelector('#notes li.bad'); if (!note) return null; document.getElementById('fade-in').scrollIntoView({ block: 'start' });
        await new Promise((r) => setTimeout(r, 300)); return { bottom: note.getBoundingClientRect().bottom, height: innerHeight, wide: document.documentElement.scrollWidth <= innerWidth };`);
      if (!seenAt || seenAt.bottom > seenAt.height || !seenAt.wide) problems.push('a refused time is not in view beside its box in the smallest window: ' + JSON.stringify(seenAt));
      if (shotsDir) fs.writeFileSync(path.join(shotsDir, 'time-error.png'), (await win.webContents.capturePage()).toPNG());
      win.setSize(...size);
      await page(`document.getElementById('fade-in').value = '0'; document.getElementById('again').click(); await intake([${JSON.stringify(folder)}]);`);
    }

    // The room noise engine failing in a folder run: each file's row says the
    // built-in filter took over, and so does the line under the list.
    {
      const broken = brokenEngine();
      main.useEnhancerInstead(broken.file);
      try {
        const noiseWas = await win.webContents.executeJavaScript(`(() => { const n = document.getElementById('noise-enabled'); const was = n.checked; if (!was) n.click(); return was; })()`);
        const fourth = await ran('a folder, the room noise engine failing');
        const detail = await win.webContents.executeJavaScript(`document.querySelector('#run .k-run-done-detail').textContent`);
        if (!detail.includes('The room noise engine did not run for 2 files, so the built-in filter took their noise out instead.')) problems.push('the folder card does not say the built-in filter took over: ' + detail);
        const said = fourth.rows.filter((r) => /^done: .*\(Saved as .*-sound\.m4a, with the built-in filter\)$/.test(r));
        if (said.length !== 2) problems.push('each file worked on should say the built-in filter took over: ' + fourth.rows.join(' | '));
        problems.push(...await cardCheck(win, 'folder-done-fallback', [[main.WINDOW_OPTIONS.width, main.WINDOW_OPTIONS.height], [main.WINDOW_OPTIONS.minWidth, main.WINDOW_OPTIONS.minHeight]], shotsDir));
        if (!noiseWas) await win.webContents.executeJavaScript(`document.getElementById('noise-enabled').click()`);
      } finally {
        main.useEnhancerInstead(null);
        broken.remove();
      }
    }

    // Cancel stops a folder run at once: the file being worked on is stopped,
    // none are started after, nothing is left half made and no empty results
    // folder is left, and the list says Not started.
    const long = path.join(dir, 'Long');
    fs.mkdirSync(long);
    makeTone(ffmpeg, path.join(long, 'a.wav'), 1800);
    makeTone(ffmpeg, path.join(long, 'b.wav'), 3);
    await dropReal(long);
    cdp.detach();
    await win.webContents.executeJavaScript(`document.getElementById('go').click();`);
    // Only once the first file is really being worked on (the run is working and
    // its first row is the one in hand), so it is the running file that is
    // stopped. The wait and the click are one call inside the window, so no round
    // trip to this process can let the file finish first. The bar is no sign
    // here: ffmpeg reports no progress for this source until it is nearly done.
    // The source is long enough (some 30 minutes of sound, about 15 s of work on
    // a fast Mac) that a pause of a second and a half cannot see it finish.
    const stopped = await win.webContents.executeJavaScript(`(async () => {
      let working = false;
      for (let i = 0; i < 3000 && !working; i++) {
        const first = document.querySelector('#run .k-run-queue li');
        working = document.getElementById('run').dataset.state === 'working' && !!first && first.dataset.q === 'working';
        if (!working) await new Promise((r) => setTimeout(r, 10));
      }
      await new Promise((r) => setTimeout(r, 1500));
      const finishedFirst = document.getElementById('run').dataset.state !== 'working';
      document.getElementById('cancel').click();
      for (let i = 0; i < 300 && document.getElementById('run').dataset.state !== 'done'; i++) await new Promise((r) => setTimeout(r, 100));
      return {
        working, finishedFirst,
        state: document.getElementById('run').dataset.state,
        title: document.querySelector('#run .k-run-done-title').textContent,
        rows: [...document.querySelectorAll('#run .k-run-queue li')].map((li) => li.dataset.q + ':' + (li.querySelector('.k-q-note') ? li.querySelector('.k-q-note').textContent : '')),
      };
    })()`);
    if (stopped.state !== 'done' || stopped.title !== 'Stopped. None of the 2 files were changed.') problems.push('stopping a folder run did not say so: ' + JSON.stringify(stopped));
    if (stopped.rows.join() !== 'waiting:Not started,waiting:Not started') problems.push('every row should say Not started: ' + stopped.rows.join());
    const leftover = fs.readdirSync(dir).filter((n) => /^Long \(sound\)/.test(n));
    if (leftover.length) problems.push('a stopped run left a results folder behind: ' + leftover.join());
    if (fs.readdirSync(long).some((n) => /\.tmp|-sound/.test(n))) problems.push('a stopped run left files beside the originals: ' + fs.readdirSync(long).join());

    // Stop reaches the look a run takes at a file before working on it: on a
    // long file and a slow computer that look alone can take minutes.
    const looked = await win.webContents.executeJavaScript(`(async () => {
      const look = window.justsound.probe(${JSON.stringify({ video: path.join(long, 'b.wav'), voice: {}, music: null, output: {} })}, true).then(() => 'went on', (e) => String(e.message));
      await window.justsound.cancel();
      return look;
    })()`);
    if (!/Cancelled/.test(looked)) problems.push('Stop did not end the look at a file: ' + looked);

    // Start again goes back to the drop zone.
    const back = await win.webContents.executeJavaScript(`(() => { ${seen}
      document.getElementById('again').click();
      return { start: seen(document.querySelector('#start .k-zone')), after: seen(document.getElementById('after')), run: document.getElementById('run').dataset.state };
    })()`);
    if (!back.start || back.after || back.run !== 'idle') problems.push('Start again did not go back to the start screen: ' + JSON.stringify(back));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}


/* --- what a person set, what was measured, where it goes ------------------- */

// A recording whose sound is on the left only: the camera fault the repair is for.
function makeOneSided(ffmpeg, file, seconds = 2) {
  execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi',
    '-i', `sine=frequency=220:duration=${seconds}`, '-af', 'pan=stereo|c0=c0|c1=0*c0', file]);
}

/*
 * A switch reloads the window, and main refuses every navigation the page
 * starts, so the kit has main do the reload. Someone who has brought a file
 * in, set it up and run it must find all of it after a switch: the settings,
 * the name they chose and what the run said. The switch is made the way a
 * person makes it: the footer's button, then the language in its menu.
 */
async function checkLanguageSwitch(win, ffmpeg) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'justsound-lang-'));
  const js = (code) => win.webContents.executeJavaScript(code);
  // One look per call, from outside the page: a loop inside the page is lost with it when main reloads the window.
  const until = async (test) => {
    for (let i = 0; i < 400; i++) {
      try { if (await js(`(() => { try { return !!(${test}); } catch (e) { return false; } })()`)) return true; } catch (e) { /* page between loads */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    return false;
  };
  const switchTo = async (code) => {
    await js(`document.getElementById('language').click()`);
    await js(`document.querySelector('.k-menu [data-value=${JSON.stringify(code)}]').click()`);
    await until(`document.documentElement.lang === ${JSON.stringify(code)}`);
  };
  try {
    const tone = path.join(dir, 'tone.wav');
    makeTone(ffmpeg, tone);
    const folder = path.join(dir, 'Takes');
    fs.mkdirSync(folder);
    makeTone(ffmpeg, path.join(folder, 'one.wav'));
    makeTone(ffmpeg, path.join(folder, 'two.wav'));
    main.allowMedia([tone, folder, path.join(folder, 'one.wav'), path.join(folder, 'two.wav')]);
    await js(`window.localStorage.clear()`);

    // One file: set up, run, switch.
    await js(`(async () => { await intake([${JSON.stringify(tone)}]); })()`);
    await until(`document.getElementById('start').classList.contains('landed')`);
    await js(`(() => { const set = (id, v) => { const n = document.getElementById(id); n.value = v; n.dispatchEvent(new Event('input', { bubbles: true })); n.dispatchEvent(new Event('change', { bubbles: true })); };
      set('format', 'm4a'); set('volume', '55'); set('fade-in', '0:01'); document.getElementById('normalise').click(); })()`);
    await until(`document.getElementById('destination').textContent.endsWith('.m4a')`);
    await js(`document.getElementById('go').click()`);
    if (!await until(`document.getElementById('run').dataset.state === 'done'`)) return problems.push('the language check could not run a file to switch language on');
    const read = () => js(`(() => ({
      lang: document.documentElement.lang,
      state: document.getElementById('run').dataset.state,
      title: (document.querySelector('#run .k-run-done-title') || {}).textContent,
      where: (document.querySelector('#run .k-run-done-where') || {}).textContent,
      name: (document.querySelector('#start .k-file-name') || {}).textContent,
      format: document.getElementById('format').value,
      volume: document.getElementById('volume').value,
      fade: document.getElementById('fade-in').value,
      normalise: document.getElementById('normalise').checked,
      destination: document.getElementById('destination').textContent,
      reveal: !!document.getElementById('reveal') && !document.getElementById('reveal').hidden,
    }))()`);
    const was = await read();
    await switchTo('es');
    await until(`document.getElementById('run').dataset.state === 'done'`);
    const kept = await read();
    if (kept.lang !== 'es') problems.push('picking a language did not reload the window in it: ' + kept.lang);
    // What comes back is the same card said in the new language: the title and
    // the place are the translations of what they were, filled the same way.
    const built = (() => { const w = {}; new Function('window', 'module', fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'strings.js'), 'utf8'))(w); return w.KitStrings; })();   // the built strings: every sentence the window says, the kit's shared ones too
    const words = (code) => built[code];
    const fill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
    const es = words('es');
    const folderOfTone = path.dirname(tone);
    const expectedOne = { title: fill(es['Done.'], {}), where: fill(es['Saved as {name}, next to the original in {folder}'], { name: 'tone-sound.m4a', folder: folderOfTone }) };
    if (was.title !== 'Done.' || was.where !== `Saved as tone-sound.m4a, next to the original in ${folderOfTone}`) problems.push('the finished file did not say what was expected before the switch: ' + JSON.stringify(was));
    if (kept.title !== expectedOne.title) problems.push(`switching language dropped title of the finished file: ${JSON.stringify(kept.title)}, not ${JSON.stringify(expectedOne.title)}`);
    if (kept.where !== expectedOne.where) problems.push(`switching language dropped where of the finished file: ${JSON.stringify(kept.where)}, not ${JSON.stringify(expectedOne.where)}`);
    for (const k of ['state', 'name', 'format', 'volume', 'fade', 'normalise', 'reveal']) {
      if (kept[k] !== was[k]) problems.push(`switching language dropped ${k} of the finished file: ${JSON.stringify(kept[k])} (was ${JSON.stringify(was[k])})`);
    }

    // A folder: the list and what the run said come back too.
    await js(`(async () => { document.getElementById('again').click(); await intake([${JSON.stringify(folder)}]); })()`);
    await until(`document.getElementById('start').classList.contains('landed') && !!document.querySelector('#start .k-file-name') && document.querySelector('#start .k-file-name').textContent === 'Takes'`);
    await js(`document.getElementById('go').click()`);
    if (!await until(`document.getElementById('run').dataset.state === 'done'`)) return problems.push('the language check could not run a folder to switch language on');
    const batchRead = () => js(`(() => ({
      state: document.getElementById('run').dataset.state,
      title: (document.querySelector('#run .k-run-done-title') || {}).textContent,
      where: (document.querySelector('#run .k-run-done-where') || {}).textContent,
      list: [...document.querySelectorAll('#run .k-queue li, #run .k-row')].map((n) => n.textContent.trim().replace(/\\s+/g, ' ')),
    }))()`);
    const batchWas = await batchRead();
    await switchTo('de');
    await until(`document.getElementById('run').dataset.state === 'done'`);
    const batchKept = await batchRead();
    const de = words('de');
    const deTitle = fill(de['Done. {done} worked on.'], { done: 2 });
    const deWhere = fill(de['Saved {n} file in {folder}|Saved {n} files in {folder}'].other, { n: 2, folder: 'Takes (sound)' });
    if (batchKept.title !== deTitle || batchKept.where !== deWhere || batchKept.list.length !== batchWas.list.length || !batchWas.title) {
      problems.push('switching language on a finished folder dropped what the run said: ' + JSON.stringify(batchKept) + ' (was ' + JSON.stringify(batchWas) + ')');
    }

    // Once only: a plain reload afterwards starts clean.
    await js(`window.justsound.reloadWindow()`);
    await new Promise((r) => setTimeout(r, 1500));
    await until(`!!document.getElementById('start')`);
    const clean = await js(`!document.getElementById('start').classList.contains('landed') && document.getElementById('run').dataset.state !== 'done'`);
    if (!clean) problems.push('a plain reload brought the last file back, so it was not kept once only');
    await js(`window.localStorage.clear()`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* --- your turn in a flow (CONTRACT.md section 13) ------------------------ */

/*
 * The belt opens the window with --belt-turn <handoff.json>. Drives the real
 * window the way a flow does: a handoff that is not understood leaves the
 * start screen alone; a good one loads the files as if dropped and shows the
 * bar; the results land in the flow's folder with nothing beside the
 * originals and no Save window; Done writes the done file (whole, outputs only
 * in the folder) and Skip writes skipped.
 */
async function checkYourTurn(win, ffmpeg) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'justsound-turn-')));
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = async (code, ms = 20000) => { for (let n = 0; n < ms / 100; n++) { try { if (await js(code)) return true; } catch (e) { /* between loads */ } await wait(100); } return false; };
  const realSave = dialog.showSaveDialog;
  let asked = 0;
  dialog.showSaveDialog = async () => { asked++; return { canceled: true }; };
  const belt = main.turn();
  const run = path.join(root, 'run');
  const inDir = path.join(root, 'in');
  const one = path.join(inDir, 'voice.wav');
  const two = path.join(inDir, 'second.wav');
  const handoff = (n, files, extra = {}) => {
    const work = path.join(run, `turn-${n}`);
    fs.mkdirSync(work, { recursive: true });
    const h = { schema: 'ponderdev.turn/1', flow: 'Podcast', step: n, of: 4, tool: 'justsound', files, address: null, args: [],
      workDir: work, done: path.join(run, `turn-${n}.done.json`), rest: [{ tool: 'justmp3', mode: 'auto' }], ...extra };
    const file = path.join(run, `turn-${n}.json`);
    fs.writeFileSync(file, JSON.stringify(h));
    return { h, file };
  };
  const bar = () => js(`(() => { const b = document.querySelector('.k-turn'); if (!b || b.hidden) return null;
    return { where: b.querySelector('.k-turn-where').textContent, next: b.querySelector('.k-turn-next').textContent,
      done: b.querySelector('.k-turn-done').disabled, actions: !b.querySelector('.k-turn-actions').hidden,
      high: Math.round(b.getBoundingClientRect().height) }; })()`);
  const open = async () => { await win.loadFile(path.join(RENDERER, 'index.html')); await wait(700); };
  try {
    fs.mkdirSync(inDir, { recursive: true });
    makeTone(ffmpeg, one);
    makeTone(ffmpeg, two);
    const original = fs.readdirSync(inDir).sort().join();

    // 1. A handoff that is not understood: the app starts as it always did.
    const bad = handoff(1, [one], { schema: 'ponderdev.turn/9' });
    if (belt.take(['app', '--belt-turn', bad.file])) problems.push('turn: a handoff with another schema was taken');
    if (belt.take(['app', '--belt-turn', path.join(run, 'nothing.json')])) problems.push('turn: a handoff that is not there was taken');
    if (belt.take(['app', '--belt-turn'])) problems.push('turn: a flag with no file was taken');
    await open();
    if (await bar()) problems.push('turn: a handoff that was not understood still showed the bar');
    if (!(await js(`!document.getElementById('start').classList.contains('landed')`))) problems.push('turn: a handoff that was not understood did not leave the start screen');
    if (belt.outputFor('x.m4a')) problems.push('turn: a handoff that was not understood still offered a folder');

    // 2. A good one with one file: loaded as if dropped, the bar says where this is.
    const a = handoff(2, [one]);
    if (!belt.take(['app', '--belt-turn', a.file])) problems.push('turn: a good handoff was refused');
    await open();
    if (!(await until(`document.getElementById('start').classList.contains('landed')`))) problems.push('turn: the handed file did not load');
    let b = await bar();
    if (!b || b.where !== 'Step 2 of 4 in Podcast' || !/^Next: Just MP3/.test(b.next)) problems.push('turn: the bar says ' + JSON.stringify(b));
    if (b && (!b.done || !b.actions)) problems.push('turn: Done was awake before there was a result: ' + JSON.stringify(b));
    if (b && b.high > 40) problems.push('turn: the bar is ' + b.high + ' pixels tall, it should be one slim strip');
    // the bar costs the window nothing, at the opening size and at the smallest
    {
      const sizes = [[main.WINDOW_OPTIONS.width, main.WINDOW_OPTIONS.height], [main.WINDOW_OPTIONS.minWidth, main.WINDOW_OPTIONS.minHeight]];
      for (const p of await fitCheck(win, sizes)) problems.push(`fit in a flow: ${p}`);
    }
    await js(`document.getElementById('go').click()`);
    if (!(await until(`document.getElementById('run').dataset.state === 'done'`))) problems.push('turn: the run did not finish: ' + await js(`document.getElementById('run').textContent`));
    if (asked) problems.push('turn: it asked where to save, in a flow it should use the flow\'s folder');
    const made = fs.readdirSync(a.h.workDir);
    if (made.length !== 1) problems.push('turn: the flow\'s folder holds ' + JSON.stringify(made));
    if (fs.readdirSync(inDir).sort().join() !== original) problems.push('turn: something was written beside the original: ' + fs.readdirSync(inDir).join());
    b = await bar();
    if (!b || b.done) problems.push('turn: Done did not wake up after the run: ' + JSON.stringify(b));
    if (fs.existsSync(a.h.done)) problems.push('turn: the done file was written before Done was pressed');
    await js(`document.querySelector('.k-turn-done').click()`);
    if (!(await until(`/carries on/.test(document.querySelector('.k-turn-next').textContent)`))) problems.push('turn: the bar did not say the flow carries on');
    if (!fs.existsSync(a.h.done)) problems.push('turn: Done wrote no done file');
    else {
      const o = JSON.parse(fs.readFileSync(a.h.done, 'utf8'));
      if (o.schema !== 'ponderdev.turn-done/1' || o.status !== 'done' || o.outputs.length !== 1 || o.outputs[0] !== path.join(a.h.workDir, made[0])) problems.push('turn: the done file says ' + JSON.stringify(o));
    }
    if (fs.readdirSync(run).some((f) => f.endsWith('.tmp'))) problems.push('turn: a .tmp file was left by the done file');
    if (belt.active) problems.push('turn: the turn is still open after Done');

    // 3. Two files: a group, every result in the flow's folder, none beside the originals.
    const c = handoff(3, [one, two]);
    if (!belt.take(['app', '--belt-turn', c.file])) problems.push('turn: the group handoff was refused');
    await open();
    if (!(await until(`document.getElementById('start').classList.contains('landed')`))) problems.push('turn: the handed files did not load');
    await js(`document.getElementById('go').click()`);
    if (!(await until(`document.getElementById('run').dataset.state === 'done'`))) problems.push('turn: the group run did not finish');
    const group = fs.readdirSync(c.h.workDir);
    if (group.length !== 2) problems.push('turn: the flow\'s folder holds ' + JSON.stringify(group) + ' after two files');
    if (fs.readdirSync(inDir).sort().join() !== original) problems.push('turn: a group run wrote beside the originals: ' + fs.readdirSync(inDir).join());
    if (asked) problems.push('turn: a group run asked where to save');
    await js(`document.querySelector('.k-turn-done').click()`);
    await until(`/carries on/.test(document.querySelector('.k-turn-next').textContent)`);
    if (!fs.existsSync(c.h.done)) problems.push('turn: Done wrote no done file for the group');
    else {
      const o = JSON.parse(fs.readFileSync(c.h.done, 'utf8'));
      if (o.status !== 'done' || o.outputs.length !== 2 || o.outputs.some((f) => path.dirname(f) !== c.h.workDir)) problems.push('turn: the group done file says ' + JSON.stringify(o));
    }

    // 4. Skip: no result, nothing carried.
    const d = handoff(4, [one]);
    if (!belt.take(['app', '--belt-turn', d.file])) problems.push('turn: the skip handoff was refused');
    await open();
    b = await bar();
    if (!b || b.where !== 'Step 4 of 4 in Podcast') problems.push('turn: the last bar says ' + JSON.stringify(b));
    await js(`document.querySelector('.k-turn-skip').click()`);
    await until(`/carries on/.test(document.querySelector('.k-turn-next').textContent)`);
    const sk = fs.existsSync(d.h.done) ? JSON.parse(fs.readFileSync(d.h.done, 'utf8')) : null;
    if (!sk || sk.status !== 'skipped' || sk.outputs.length) problems.push('turn: Skip wrote ' + JSON.stringify(sk));
    if (fs.readdirSync(d.h.workDir).length) problems.push('turn: a skipped step left files in the flow\'s folder');
  } catch (err) {
    problems.push('turn: ' + err.message);
  } finally {
    dialog.showSaveDialog = realSave;
    if (!win.isDestroyed()) { await win.loadFile(path.join(RENDERER, 'index.html')); await wait(500); }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function withChoices(win, ffmpeg, seen) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'justsound-choices-'));
  const page = (code) => win.webContents.executeJavaScript(`(async () => { ${seen} ${code} })()`);
  try {
    const side = path.join(dir, 'side.wav');
    const tone = path.join(dir, 'tone.wav');
    const music = path.join(dir, 'bed.wav');
    const empty = path.join(dir, 'empty.mp4');
    makeOneSided(ffmpeg, side);
    makeTone(ffmpeg, tone);
    makeTone(ffmpeg, music, 5);
    fs.writeFileSync(empty, '');
    main.allowMedia([side, tone, music, empty]);

    // The repair box is the person's once they touch it: measuring again after
    // a music pick must not tick it back on.
    const repair = await page(`
      await openVideo(${JSON.stringify(side)});
      const measured = document.getElementById('repair').checked;
      document.getElementById('repair').click();
      const unticked = !document.getElementById('repair').checked;
      musicPath = ${JSON.stringify(music)};
      await reread(musicUnreadable);
      const kept = !document.getElementById('repair').checked;
      const job1 = job().repairChannels;
      await openVideo(${JSON.stringify(side)});
      const fresh = document.getElementById('repair').checked;
      return { measured, unticked, kept, job1, fresh };`);
    if (!repair.measured) problems.push('a one-sided file should have the repair ticked: ' + JSON.stringify(repair));
    if (!repair.unticked || !repair.kept || repair.job1) problems.push('measuring again put the repair back on after the person turned it off: ' + JSON.stringify(repair));
    if (!repair.fresh) problems.push('a new file should be measured afresh, repair ticked for a one-sided one: ' + JSON.stringify(repair));

    // A file replaced on disk under the same name is measured again.
    const again = path.join(dir, 'again.wav');
    makeTone(ffmpeg, again, 2);
    main.allowMedia([again]);
    const probeOf = () => page(`return (await window.justsound.probe({ video: ${JSON.stringify(again)}, voice: { enabled: true }, music: null, output: {} })).duration;`);
    const first = await probeOf();
    makeTone(ffmpeg, again, 4);
    const second = await probeOf();
    if (Math.round(first) !== 2 || Math.round(second) !== 4) problems.push(`a file replaced under the same name was not measured again (${first}, then ${second})`);

    // An empty file says so, in words.
    const emptied = await page(`try { await window.justsound.probe({ video: ${JSON.stringify(empty)}, voice: { enabled: true }, music: null, output: {} }); return ''; } catch (e) { return e.message; }`);
    if (!/empty\.mp4 is empty/.test(emptied) || /Invalid data/.test(emptied)) problems.push('an empty file was not called empty: ' + emptied);

    // The Save window: the chosen format's type first, and a typed name with no
    // extension gets it.
    const realSave = dialog.showSaveDialog;
    const asked = [];
    let typed = null;
    dialog.showSaveDialog = async (...a) => { asked.push(a[a.length - 1]); return { canceled: false, filePath: typed }; };
    try {
      typed = path.join(dir, 'talk-music');
      const named = await page(`return window.justsound.chooseOutput(${JSON.stringify(path.join(dir, 'x.mp4'))}, 'mp4');`);
      if (named !== path.join(dir, 'talk-music.mp4')) problems.push('a name typed with no extension did not get .mp4: ' + named);
      const m4a = await page(`return window.justsound.chooseOutput(${JSON.stringify(path.join(dir, 'x.m4a'))}, 'm4a');`);
      if (m4a !== path.join(dir, 'talk-music.m4a')) problems.push('a name typed with no extension did not get .m4a: ' + m4a);
      typed = path.join(dir, 'kept.mkv');
      const kept = await page(`return window.justsound.chooseOutput(null, 'mp4');`);
      if (kept !== typed) problems.push('a name with an extension was changed: ' + kept);
      // A dot with no real extension after it is part of the name, and a
      // trailing dot is dropped rather than doubled.
      for (const [name, format, want] of [
        ['Dr. Smith interview', 'mp4', 'Dr. Smith interview.mp4'],
        ['holiday v2.final cut', 'mov', 'holiday v2.final cut.mov'],
        ['holiday.', 'mov', 'holiday.mov'],
        ['holiday..mov', 'mov', 'holiday..mov'],
      ]) {
        typed = path.join(dir, name);
        const got = await page(`return window.justsound.chooseOutput(null, ${JSON.stringify(format)});`);
        if (name === 'holiday..mov') { if (got.includes('...')) problems.push('odd dots: ' + got); continue; }
        if (got !== path.join(dir, want)) problems.push(`"${name}" typed for ${format} came back as ${got}`);
      }
      const filters = (asked[0] && asked[0].filters) || [];
      if (!filters.length || filters[0].extensions.join() !== 'mp4') problems.push('the Save window does not offer the chosen format first: ' + JSON.stringify(filters));
      const filters2 = (asked[1] && asked[1].filters) || [];
      if (!filters2.length || filters2[0].extensions.join() !== 'm4a') problems.push('the Save window does not follow the format: ' + JSON.stringify(filters2));
    } finally {
      dialog.showSaveDialog = realSave;
    }

    // And a name with no extension that reaches process is still written with one.
    await page(`await openVideo(${JSON.stringify(tone)});`);
    const bare = path.join(dir, 'bare-name');
    const wrote = await page(`document.getElementById('format').value = 'mp4'; return window.justsound.processJob(job(), ${JSON.stringify(bare)});`);
    if (!wrote.ok || !/\.mp4$/.test(wrote.path) || !fs.existsSync(bare + '.mp4') || fs.existsSync(bare)) problems.push('a name with no extension was written without one: ' + JSON.stringify(wrote));

    // A name the format cannot take is refused when it is picked, and the
    // refusal goes when the name or the format is fixed. It is the real button.
    const realSave2 = dialog.showSaveDialog;
    try {
      const pickNamed = async (name) => {
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: path.join(dir, name) });
        return page(`document.getElementById('format').value = 'mov'; document.getElementById('format').dispatchEvent(new Event('change'));
          document.getElementById('change-output').click();
          await new Promise((r) => setTimeout(r, 300));
          const p = document.getElementById('name-problem');
          return { problem: p ? p.textContent : '', go: document.getElementById('go').disabled, dest: document.getElementById('destination').textContent };`);
      };
      const wav = await pickNamed('voice.wav');
      if (!/voice\.wav: name it with one of/.test(wav.problem) || !wav.go) problems.push('voice.wav was not refused when picked: ' + JSON.stringify(wav));
      const fixed = await page(`document.getElementById('format').value = 'mp4'; document.getElementById('format').dispatchEvent(new Event('change'));
        await new Promise((r) => setTimeout(r, 300));
        const p = document.getElementById('name-problem');
        return { problem: p ? p.textContent : '', go: document.getElementById('go').disabled, dest: document.getElementById('destination').textContent };`);
      if (fixed.problem || fixed.go || !/voice\.mp4$/.test(fixed.dest)) problems.push('the refusal did not clear when the format was fixed: ' + JSON.stringify(fixed));
      const dotted = await pickNamed('holiday v2.final cut');
      if (dotted.problem || !/holiday v2\.final cut\.mov$/.test(dotted.dest)) problems.push('a dotted name was refused or altered: ' + JSON.stringify(dotted));
      const stale = await page(`run.failed('voice.wav: name it with one of'); document.getElementById('format').dispatchEvent(new Event('change')); await new Promise((r) => setTimeout(r, 300)); return runState();`);
      if (stale !== 'idle') problems.push('a refusal about an old name stayed on the page: ' + stale);
      const swapped = await page(`document.getElementById('format').value = 'mkv'; document.getElementById('format').dispatchEvent(new Event('change'));
        await new Promise((r) => setTimeout(r, 300));
        return document.getElementById('destination').textContent;`);
      if (!/holiday v2\.final cut\.mkv$/.test(swapped)) problems.push('changing the format cut text after a dot: ' + swapped);
    } finally {
      dialog.showSaveDialog = realSave2;
    }

    // Installing the room noise engine with the app open shows on the next look
    // at an unchanged file: the measurement is not kept past that change. With
    // the copy the app carries in vendor/ffmpeg it is always found, so then the
    // check is only that it is.
    const carried = where.find(binaries.ENHANCER, { root: ROOT });
    if (carried) {
      const found = await page(`return (await window.justsound.probe({ video: ${JSON.stringify(tone)}, voice: { enabled: true }, music: null, output: {} })).hasEnhancer;`);
      if (found !== true) problems.push('the room noise engine the app carries was not found');
    } else if (process.platform !== 'win32') {
      const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'js-enh-'));
      const realPath = process.env.PATH;
      try {
        const peek = () => page(`return (await window.justsound.probe({ video: ${JSON.stringify(tone)}, voice: { enabled: true }, music: null, output: {} })).hasEnhancer;`);
        // Ahead of the usual PATH: the kit's lookup asks `which`, which has to be found itself.
        process.env.PATH = [bin, realPath].join(path.delimiter);
        const before = await peek();
        fs.writeFileSync(path.join(bin, binaries.ENHANCER), '#!/bin/sh\n', { mode: 0o755 });
        const after = await peek();
        if (before !== false || after !== true) problems.push(`the cleanup being installed was not noticed (${before}, then ${after})`);
      } finally {
        process.env.PATH = realPath;
        fs.rmSync(bin, { recursive: true, force: true });
      }
    }

    // Show me the file only shows files this app was given or wrote.
    const realShow = shell.showItemInFolder;
    const shown = [];
    shell.showItemInFolder = (f) => { shown.push(f); };
    try {
      const outsider = path.join(dir, 'outsider.txt');
      fs.writeFileSync(outsider, 'x');
      await page(`await window.justsound.revealFile(${JSON.stringify(outsider)}); await window.justsound.revealFile(${JSON.stringify(path.join(dir, 'nothing-here'))}); await window.justsound.revealFile(${JSON.stringify(wrote.path)});`);
      if (shown.length !== 1 || path.basename(shown[0]) !== path.basename(wrote.path)) problems.push('reveal showed a path nobody chose or wrote: ' + JSON.stringify(shown));
    } finally {
      shell.showItemInFolder = realShow;
    }

    // Where it was saved is said as it is: elsewhere when it is.
    const words = await page(`if (typeof sameFolder !== 'function') return null; return [whereText('/a/b/c.mp4', true), whereText('/a/b/c.mp4', false), sameFolder('/a/b/c.mp4', '/a/b/d.wav'), sameFolder('/a/x/c.mp4', '/a/b/d.wav')];`);
    if (!words || words[0] !== 'Saved as c.mp4 in /a/b' || words[1] !== 'Saved as c.mp4, next to the original in /a/b' || !words[2] || words[3]) problems.push('the saved line does not tell where: ' + JSON.stringify(words));

    // The room noise control on a machine without the extra program (none is
    // on this test's PATH): always there, off for a new person, a tick box that
    // enables the slider, and the job it builds says so.
    const noise = await page(`
      await openVideo(${JSON.stringify(tone)});
      const field = document.getElementById('noise-field');
      const box = document.getElementById('noise-enabled');
      const n = document.getElementById('noise');
      const before = { hidden: field.hidden, ticked: box.checked, dim: field.classList.contains('noise-off'), enhance: job().voice.enhance, value: n.value,
        word: [...document.querySelectorAll('#panel-voice *')].some((e) => /deep-filter|not installed|extra noise/i.test(e.textContent) && !e.children.length) };
      box.click();
      const after = { ticked: box.checked, dim: field.classList.contains('noise-off'), enhance: job().voice.enhance, noise: job().voice.noise,
        warned: [...document.querySelectorAll('#notes li')].some((li) => /noise/i.test(li.textContent)) };
      box.click();
      redraw();
      return { before, after, hasEnhancer: measurements.hasEnhancer };`);
    if (noise.hasEnhancer === false || noise.hasEnhancer === undefined) {
      if (noise.before.hidden || noise.before.ticked || !noise.before.dim || noise.before.enhance !== false || noise.before.word) problems.push('the room noise control is hidden, on for a new person or talks about a missing program: ' + JSON.stringify(noise.before));
      if (!noise.after.ticked || noise.after.dim || noise.after.enhance !== true || noise.after.noise !== 80 || noise.after.warned) problems.push('ticking Take out room noise does not turn it on at 80: ' + JSON.stringify(noise.after));
    }
    // A note just above the main button stays out of the kit's fade above it (the fade spans 4 to 8px over the button).
    const fade = await page(`
      const notes = document.getElementById('notes');
      for (const text of ['The music is shorter than the video, so it runs out before the end.', 'This recording is on one channel.']) {
        const li = document.createElement('li'); li.className = 'warn'; li.textContent = text; notes.appendChild(li);
      }
      notes.hidden = false;
      await new Promise((r) => setTimeout(r, 100));
      const go = document.getElementById('go').getBoundingClientRect();
      const last = notes.lastElementChild.getBoundingClientRect();
      const out = { gap: Math.round(go.top - last.bottom) };
      redraw();
      return out;`);
    if (fade.gap < 8) problems.push('a note sits in the fade above the main button: ' + JSON.stringify(fade));

    if (process.env.JS_VOICE_SHOT) {
      await page(`document.getElementById('noise-enabled').click(); showTab(${JSON.stringify(process.env.JS_SHOT_TAB || 'voice')}); redraw(); return 1;`);
      await wait(500);
      fs.mkdirSync(path.dirname(process.env.JS_VOICE_SHOT), { recursive: true });
      fs.writeFileSync(process.env.JS_VOICE_SHOT, (await win.webContents.capturePage()).toPNG());
      await page(`document.getElementById('noise-enabled').click(); redraw(); return 1;`);
    }

    // Start again puts focus on the first control, not nowhere.
    const focus = await page(`
      document.getElementById('again').click ? 0 : 0;
      again();
      return document.activeElement && document.activeElement.id;`);
    if (focus !== 'browse') problems.push('Start again left focus on ' + focus + ', not on Choose a file');

    // A slow job: its settings are locked while it runs, Escape stops it, and
    // focus lands on the card. Then, with the window asked to close mid run, it
    // asks first and stops the run and cleans up when told to.
    const long = path.join(dir, 'long.wav');
    makeTone(ffmpeg, long, 900);
    main.allowMedia([long]);
    await page(`await openVideo(${JSON.stringify(long)}); document.getElementById('format').value = 'm4a'; document.getElementById('format').dispatchEvent(new Event('change', { bubbles: true })); await new Promise((r) => setTimeout(r, 200));`);
    const stopped = await page(`
      document.getElementById('go').click();
      for (let i = 0; i < 500 && document.getElementById('run').dataset.state !== 'working'; i++) await new Promise((r) => setTimeout(r, 10));
      await new Promise((r) => setTimeout(r, 300));
      const during = { clarity: document.getElementById('clarity').disabled, format: document.getElementById('format').disabled,
        music: document.getElementById('music-on').disabled, change: document.getElementById('change-output').disabled,
        focus: document.activeElement && document.activeElement.id };
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      for (let i = 0; i < 300 && document.getElementById('run').dataset.state === 'working'; i++) await new Promise((r) => setTimeout(r, 100));
      return { during, state: document.getElementById('run').dataset.state, title: document.querySelector('#run .k-run-done-title').textContent,
        after: document.activeElement && document.activeElement.id, clarityBack: !document.getElementById('clarity').disabled };`);
    if (!stopped.during.clarity || !stopped.during.format || !stopped.during.music || !stopped.during.change) problems.push('settings can be changed while a run is going: ' + JSON.stringify(stopped.during));
    if (stopped.during.focus !== 'cancel') problems.push('when the run began focus was on ' + stopped.during.focus + ', not Stop');
    if (stopped.state !== 'done' || stopped.title !== 'Stopped.') problems.push('Escape did not stop the run: ' + JSON.stringify(stopped));
    if (stopped.after !== 'again' || !stopped.clarityBack) problems.push('after a stopped run focus is on ' + stopped.after + ', or the settings stayed locked');

    // Closing mid run.
    const w2 = new BrowserWindow({ ...main.WINDOW_OPTIONS, show: false, webPreferences: { ...main.WINDOW_OPTIONS.webPreferences, offscreen: true } });
    main.guardClose(w2);
    await w2.loadFile(path.join(RENDERER, 'index.html'));
    const realBox = dialog.showMessageBox;
    let answer = 0;
    let asks = 0;
    dialog.showMessageBox = async () => { asks++; return { response: answer }; };
    try {
      const job = { video: long, voice: { enabled: true, enhance: true }, repairChannels: true, normalise: true, music: null, output: { format: 'm4a' } };
      const out = path.join(dir, 'closing.m4a');
      // The run has started once ffmpeg is writing its part file, or, with the
      // room noise engine, once its work folder is in the system temp folder.
      const workDirs = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('justsound-'));
      const workBefore = new Set(workDirs());
      const running = w2.webContents.executeJavaScript(`window.justsound.processJob(${JSON.stringify(job)}, ${JSON.stringify(out)})`);
      let held = false;
      let work = [];
      for (let i = 0; i < 100 && !held; i++) {
        await wait(100);
        work = workDirs().filter((n) => !workBefore.has(n));
        held = fs.readdirSync(dir).some((n) => /\.part\./.test(n)) || work.length > 0;
      }
      if (!held) problems.push('the closing check never saw the run start');
      w2.close();
      await wait(600);
      if (w2.isDestroyed() || asks !== 1) problems.push(`closing mid run should ask once and keep the window on Keep working (asked ${asks}, destroyed ${w2.isDestroyed()})`);
      answer = 1;
      w2.close();
      const result = await running;
      for (let i = 0; i < 50 && !w2.isDestroyed(); i++) await wait(100);
      if (!w2.isDestroyed()) problems.push('Stop and quit did not close the window');
      if (!result || result.ok || !result.cancelled) problems.push('Stop and quit did not stop the run: ' + JSON.stringify(result));
      if (fs.readdirSync(dir).some((n) => /\.part\./.test(n) || n === 'closing.m4a')) problems.push('quitting mid run left a part file: ' + fs.readdirSync(dir).join());
      if (work.some((n) => fs.existsSync(path.join(os.tmpdir(), n)))) problems.push('quitting mid run left the room noise work folder: ' + work.join());
    } finally {
      dialog.showMessageBox = realBox;
      if (!w2.isDestroyed()) w2.destroy();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* --- the window --------------------------------------------------------- */

app.whenReady().then(async () => {
  main.serveMedia();

  checkWindowOptions();
  checkBackgroundMatchesPalette();
  checkPolicy();
  await checkMediaScheme();

  const win = new BrowserWindow({
    ...main.WINDOW_OPTIONS,
    show: false,
    webPreferences: { ...main.WINDOW_OPTIONS.webPreferences, offscreen: true },
  });
  // The kit's frame, as main gives every window (the kit check makes sure it does).
  dress(win);

  if (win.getBackgroundColor().toLowerCase() !== '#12131a') {
    problems.push(`the window came up ${win.getBackgroundColor()}, not #12131a`);
  }

  // Electron 35 moved the details onto the event. Read either shape, so this
  // keeps working across an upgrade rather than silently catching nothing.
  win.webContents.on('console-message', (...received) => {
    const first = received[0];
    const detail = first && typeof first === 'object' && 'level' in first
      ? first
      : { level: received[1], message: received[2] };
    const level = String(detail.level);
    // A blocked resource is reported here and nowhere else, so a policy that
    // refuses its own stylesheet looks like a page that simply came up wrong.
    if (/Content Security Policy/i.test(String(detail.message))) {
      problems.push('the policy blocked something the page needs: ' + detail.message);
    } else if (level === 'error' || level === 'warning' || Number(level) >= 2) {
      problems.push('console: ' + detail.message);
    }
  });
  win.webContents.on('preload-error', (_e, file, err) => {
    problems.push(`preload ${file}: ${err.message}`);
  });
  win.webContents.on('did-fail-load', (_e, code, why) => {
    problems.push(`the page did not load: ${why} (${code})`);
  });

  await win.loadFile(path.join(RENDERER, 'index.html'));
  await new Promise((r) => setTimeout(r, 1200));

  // Seen means laid out on screen: a control inside something hidden has no
  // offsetParent. The veil is fixed, which has none either, so it is read by hidden.
  // A control counts as showing when it would, with its settings tab open: a tab
// that is not the open one hides its panel, which is the tab's doing, not the
// control's.
const seen = `const seen = (n) => {
  if (!n) return false;
  const ps = [...document.querySelectorAll('#after > [role=tabpanel]')];
  const was = ps.map((p) => p.hidden);
  ps.forEach((p) => { p.hidden = false; });
  const on = !!n.offsetParent;
  ps.forEach((p, i) => { p.hidden = was[i]; });
  return on;
};`;

  const checks = await win.webContents.executeJavaScript(`(() => { ${seen}
    const bridge = window[${JSON.stringify('justsound')}] || {};
    const site = document.getElementById('site');
    const licences = document.getElementById('licences');
    return {
      bridgeIsThere: typeof window[${JSON.stringify('justsound')}] === 'object' && window[${JSON.stringify('justsound')}] !== null,
      missing: ${JSON.stringify(BRIDGE)}.filter((k) => k !== 'turn' && typeof bridge[k] !== 'function'),
      turnBridge: bridge.turn && Object.keys(bridge.turn).sort().join(',') + ':' + Object.values(bridge.turn).every((f) => typeof f === 'function'),
      extra: Object.keys(bridge).filter((k) => !${JSON.stringify([...BRIDGE, ...BRIDGE_VALUES])}.includes(k)),
      bridgeVersion: bridge.version,
      mediaUrl: typeof bridge.fileUrl === 'function' ? bridge.fileUrl('/tmp/a b.mp4') : null,
      node: typeof window.require + '/' + typeof window.process,
      kit: typeof window.Kit === 'object' && typeof window.Kit.VERSION === 'string',
      bodyBackground: getComputedStyle(document.body).backgroundColor,
      bg: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
      accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
      radius: getComputedStyle(document.documentElement).getPropertyValue('--radius').trim(),
      titlebar: (() => {
        const t = document.querySelector('.titlebar');
        const n = t && t.querySelector('.k-titlebar-name');
        return t ? { h: t.offsetHeight, name: n ? n.textContent : null, title: document.title } : { h: null, name: null, title: document.title };
      })(),
      inlineStyles: document.querySelectorAll('[style]').length,
      hasFooter: !!document.querySelector('footer'),
      siteText: site ? site.innerText.replace(/\\s+/g, ' ').trim() : null,
      licencesText: licences ? licences.innerText.replace(/\\s+/g, ' ').trim() : null,
      promise: (document.querySelector('#footer > .k-footer-promise') || {}).textContent,
      // licences on the left (a place the language shares), the promise in the middle, the credit on the right
      footerOrder: [...document.querySelectorAll('#footer > *')].map((n) => n.id || n.className),
      licencesFirst: !!document.querySelector('#footer > .k-footer-start') && document.querySelector('#footer > .k-footer-start').firstElementChild.id === 'licences',
      // The language button is there only when there is a choice to make.
      offered: window.Kit.offered().map(([code]) => code),
      languageButton: !!document.getElementById('language'),
      inFooter: !!(site && site.closest('footer')) && !!(licences && licences.closest('footer')),
      title: document.title,
      name: document.querySelector('#start h1').childNodes[0].textContent,
      version: document.querySelector('#start .k-version').textContent,
      line: document.querySelector('#start .sub').textContent,
      zone: seen(document.querySelector('#start .k-zone')),
      say: document.querySelector('#start .k-zone-say').textContent,
      browse: seen(document.getElementById('browse')) && document.getElementById('browse').textContent,
      folderButton: bridge.folderButton,
      folderSeen: seen(document.getElementById('browse-folder')),
      afterSeen: seen(document.getElementById('after')),
      goSeen: seen(document.getElementById('go')),
      fileSeen: seen(document.querySelector('#start .k-file')),
    };
  })()`);

  if (!checks.bridgeIsThere) problems.push('the preload did not expose window.justsound at all');
  if (checks.missing.length) problems.push('the bridge is missing: ' + checks.missing.join(', '));
  if (checks.turnBridge !== 'answer,current,onTurn:true') problems.push('the bridge\'s turn is not answer, current and onTurn: ' + checks.turnBridge);
  if (checks.extra.length) problems.push('the bridge exposes more than it promised: ' + checks.extra.join(', '));
  if (checks.node !== 'undefined/undefined') problems.push('node leaked into the page: ' + checks.node);
  if (!checks.kit) problems.push('the kit did not load, check kit/kit.js and the CSP');
  if (!/^justsound-media:\/\//.test(String(checks.mediaUrl))) {
    problems.push('fileUrl does not return a media scheme URL: ' + checks.mediaUrl);
  }
  if (String(checks.mediaUrl).includes(' ')) problems.push('fileUrl left a space unencoded, so paths with spaces will not open');

  // A stylesheet that did not apply is the usual sign of a policy blocking
  // its own assets, so this reads a computed value rather than looking for
  // the tag, which would be there either way.
  if (checks.bodyBackground === 'rgba(0, 0, 0, 0)') {
    problems.push('the stylesheet did not apply, check the Content Security Policy');
  }
  if (!checks.accent) problems.push('--accent is not set, so the house palette is not loaded');
  if (!checks.radius) problems.push('--radius is not set, so the house palette is not loaded');
  // The title strip: under the traffic lights on a Mac; on Windows and Linux
  // the app's own dark title bar, the system buttons' height, with the
  // window's name in it (the kit's frame, decided 2026-11-20).
  if (checks.titlebar.h !== (process.platform === 'darwin' ? 28 : 32)) {
    problems.push(`the title strip on ${process.platform} is ${checks.titlebar.h}px high`);
  }
  if (process.platform === 'darwin' ? checks.titlebar.name !== null : (!checks.titlebar.title || checks.titlebar.name !== checks.titlebar.title)) {
    problems.push(`the title bar's name on ${process.platform}: ${JSON.stringify(checks.titlebar)}`);
  }
  if (checks.inlineStyles) {
    problems.push(`${checks.inlineStyles} style attributes in the page, which the policy blocks. Put them in the stylesheet`);
  }

  // The window paints its backgroundColor before the page does, so the two
  // are the same colour or the window flashes as it opens.
  const painted = '#' + win.getBackgroundColor().replace('#', '').slice(-6).toLowerCase();
  if (painted !== checks.bg.toLowerCase()) problems.push(`the window's backgroundColor ${painted} is not the page's --bg ${checks.bg}`);

  // Before a file: the start screen and nothing else.
  const packageVersion = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  if (checks.name !== 'Just Sound' || checks.line !== 'Make the audio in a video sound right.') problems.push(`start screen heading is wrong: ${checks.name} / ${checks.line}`);
  if (checks.version !== packageVersion || checks.bridgeVersion !== packageVersion) problems.push(`the version beside the name is ${checks.version} (bridge ${checks.bridgeVersion}), package.json says ${packageVersion}`);
  if (!checks.zone) problems.push('the drop zone is not showing');
  if (checks.browse !== 'Choose a file') problems.push('the choose button is not showing: ' + checks.browse);
  if (checks.say !== 'Drop videos, sound files or a folder here') problems.push('drop zone sentence is wrong: ' + checks.say);
  if (checks.folderButton !== (process.platform !== 'darwin') || checks.folderSeen !== (process.platform !== 'darwin')) {
    problems.push(`Choose a folder should show on Windows and Linux only (bridge ${checks.folderButton}, showing ${checks.folderSeen})`);
  }
  if (checks.afterSeen || checks.goSeen || checks.fileSeen) problems.push('before a file, only the start screen should show (the settings, the button or a file row is showing)');

  if (!checks.hasFooter) problems.push('there is no footer, and the footer is not optional');
  if (!checks.inFooter) problems.push('the two footer controls are not in the footer');
  if (checks.promise !== 'Nothing is uploaded, and your originals are never touched.') problems.push('footer promise is wrong: ' + checks.promise);
  if (!/^Powered by PonderDev$/.test(String(checks.siteText))) {
    problems.push('the PonderDev credit is wrong or missing: ' + checks.siteText);
  }
  if (!/^Licences and credits$/.test(String(checks.licencesText))) {
    problems.push('the licences control is wrong or missing: ' + checks.licencesText);
  }
  if (checks.footerOrder.join() !== 'k-footer-start,k-footer-promise,site' || !checks.licencesFirst) problems.push('the footer is not licences, promise, credit: ' + checks.footerOrder.join());
  if (checks.languageButton !== (checks.offered.length > 1)) problems.push(`the language button should show only when more than one language is offered: ${checks.offered.join(', ')} / ${checks.languageButton}`);
  // The main side answers the language it is told (kit/lang.cjs through the bridge).
  const told = await win.webContents.executeJavaScript(`window.justsound.language('en')`);
  if (told !== 'en') problems.push('main did not take the window\'s language: ' + told);

  // The skill line under the drop zone: Copy skill hands the app's own
  // SKILL.md, read by main, to the page's clipboard, and What's this? has a way
  // to the page. An offscreen window is never focused, and the clipboard
  // refuses an unfocused page, so the write is caught in the page instead of
  // landing on this machine's clipboard.
  const skillFile = fs.readFileSync(path.join(ROOT, 'agents', 'skills', 'justsound', 'SKILL.md'), 'utf8');
  const skill = await win.webContents.executeJavaScript(`(async () => { ${seen}
    const line = document.querySelector('#start .k-skill');
    const buttons = line ? [...line.querySelectorAll('button')] : [];
    const copy = buttons.find((b) => b.textContent === 'Copy skill');
    let written = null;
    navigator.clipboard.writeText = async (t) => { written = t; };
    const out = { line: seen(line) && line.textContent, text: await window.justsound.skillText() };
    if (copy) { copy.click(); for (let n = 0; n < 100 && copy.textContent === 'Copy skill'; n++) await new Promise((r) => setTimeout(r, 100)); out.copied = copy.textContent; }
    out.written = written;
    return out;
  })()`);
  if (!skill.line || !/^Use it with your assistant.*Copy skill.*What's this\?$/.test(skill.line)) problems.push('the skill line is not under the drop zone: ' + skill.line);
  if (skill.text !== skillFile) problems.push('skillText did not return the shipped SKILL.md');
  if (skill.copied !== 'Copied' || skill.written !== skillFile) problems.push(`Copy skill did not copy SKILL.md (button said ${skill.copied})`);

  // A drop anywhere in the window goes to the same intake as the button. A
  // file made in the page has no path on disk, so the intake says so, which
  // shows the drop reached it; the veil is gone once the drop is in.
  const dropped = await win.webContents.executeJavaScript(`(async () => {
    const dt = new DataTransfer();
    dt.items.add(new File(['x'], 'made-up.mp4', { type: 'video/mp4' }));
    document.body.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true }));
    const veil = !document.querySelector('.k-veil').hidden;
    document.body.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 100));
    return { veil, after: !document.querySelector('.k-veil').hidden, text: document.querySelector('#start .k-error').textContent };
  })()`);
  if (!dropped.veil || dropped.after) problems.push(`the drag veil should show while a file is held and go on the drop (${dropped.veil}, ${dropped.after})`);
  if (dropped.text !== 'That did not come through as a file this can open.') problems.push('a drop on the window did not reach the intake: ' + dropped.text);

  /* --- with real sound ---------------------------------------------------
   * The rest needs ffmpeg to make a few seconds of sound and, for the app to
   * read it, the copy the app carries in vendor/ffmpeg. Without both it is
   * skipped and says so.
   */
  let ffmpeg = null;
  try { ffmpeg = where.find('ffmpeg', { root: ROOT }); } catch (e) { /* skipped below */ }
  if (!ffmpeg) {
    console.log('skipped the file checks: no ffmpeg in vendor/ffmpeg (npm run fetch-ffmpeg)');
  } else {
    await withSound(win, ffmpeg, seen);
    try { await withChoices(win, ffmpeg, seen); } catch (err) { problems.push('the choices checks threw: ' + err.message); }
    try { await checkYourTurn(win, ffmpeg); } catch (err) { problems.push('the your-turn checks threw: ' + err.message); }
    try { await checkLanguageSwitch(win, ffmpeg); } catch (err) { problems.push('the language checks threw: ' + err.message); }
  }

  if (shot) fs.writeFileSync(shot, (await win.webContents.capturePage()).toPNG());

  console.log(problems.length
    ? 'PROBLEMS:\n  ' + problems.join('\n  ')
    : 'window ok: ' + JSON.stringify(checks));
  app.exit(problems.length ? 1 : 0);
});

// Seven minutes: the real runs (a folder three times, a preview, the room noise
// engine failing for one file and a folder) take most of four on the Windows box.
setTimeout(() => { console.error('timed out'); app.exit(2); }, 420000);
