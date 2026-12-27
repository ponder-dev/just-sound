'use strict';

/*
 * The window.
 *
 * There is no arithmetic in this file and there is not meant to be. Every
 * decision Just Sound makes lives in plan.js, which is loaded by the script
 * tag above this one and reaches the page as window.JustSoundPlan: the output
 * name, what counts as a problem, what a slider means, which containers can be
 * written. This file reads controls, hands plan.js a job, and shows what comes
 * back. The command line does exactly the same thing over the same module,
 * which is the only reason the two cannot disagree.
 *
 * The start screen, the file row, the run part, the drag veil and the footer
 * come from the kit (kit/kit.js); this file fills them with Just Sound's own
 * words.
 *
 * The bridge is window.justsound, exposed by src/preload.cjs. There is no
 * node here, no require, no fetch. If window.justsound is missing, the preload
 * failed: run the window test, which reports it as a preload error rather than
 * leaving a page that looks like it just stopped.
 */

const api = window.justsound;
const rules = window.JustSoundPlan;
// The words: every sentence below goes through the kit's t and tn, and plan.js
// says what is wrong with a job in the same language.
rules.useWords(Kit);
const { t, tn } = Kit;

const $ = (id) => document.getElementById(id);

/* --- what is being worked on -------------------------------------------
 *
 * Only a few things are held here. Everything else about the job is read off
 * the controls at the moment it is needed, so there is one copy of each
 * setting rather than a form and a shadow of the form that have to be kept in
 * agreement.
 */
let videoPath = null;
let musicPath = null;
let measurements = null;

// Where the finished file goes. Suggested by plan.js unless somebody said
// otherwise, and `chosen` is what stops a suggestion overwriting their choice
// the next time the format changes.
let destination = null;
let chosen = false;

// The last file actually written, which is a different thing from where the
// next one would go. Kept apart so that finishing a run and then changing a
// setting does not leave the result card pointing at a file that was never
// made, and does not leave the button aimed at a name that is now taken.
let lastResult = null;

let busy = false;
let stopProgress = null;

// Whether the person has ticked or unticked the channel repair themselves. The
// box is set from what was measured until they do, and from then on it is
// theirs: measuring again (after a music pick, say) must not undo their choice.
let repairTouched = false;
// Why the destination could not be worked out, when it could not.
let destinationProblem = '';

// Several files or a folder, instead of videoPath (see takeMany): the label,
// and each file with where it came in from and how it went.
let batch = null;
let runNo = 0;    // each press of the button on a batch, so main picks a folder's results folder once per run
let stopping = false;

// For a language switch (see the end of this file): what was brought in, as it
// was handed over, and what the last finished run said, so the screen can be
// put back once the window loads again in the new language.
let intakePaths = [];
let doneSingle = null;    // { path, enhanced, fallback } for one file's finished run
let doneBatch = null;     // { items, stoppedAt, seconds, enhanced } for a batch's

// A folder's results go into a new folder beside it ("Holiday (sound)")
// unless Save next to the originals instead is ticked (decided 2026-11-20).
// The format menu's remembered value is 'defaultOutput' (follow the file, or a
// format), kept only while "Remember my choice" (rememberFormat) is ticked; the
// lossless choice is remembered beside it.
const settings = Kit.store('justsound', { beside: false, defaultOutput: window.JustSoundSwitches.DEFAULT_OUTPUT, rememberFormat: false, lossless: false, losslessCodec: window.JustSoundSwitches.LOSSLESS_CODEC });

// The menu always shows a real choice. 'follow' is the first of them: each file
// is written as its own kind (the same container where Sound can write it).
// This is the format it comes to for one file.
function chosenFormat(file) {
  const v = $('format').value;
  return v === 'follow' || !rules.OUTPUT_FORMATS[v] ? rules.defaultFormatFor(file, 'follow') : v;
}
const carried = Kit.store('justsound-switch', { carry: {} });   // across a language switch, once

// The language: main follows it, a wrong translation goes to this tool's own
// issue page, and a switch is not offered mid-run. A page cannot reload itself
// here (every navigation is refused), so main reloads the window; keep is told
// just before it does, so what is on screen (the files, the settings and above
// all a finished result) is put back in the new language.
Kit.languages({ tell: api.language, mistake: api.translationMistake, busy: () => busy, reload: api.reloadWindow, keep: () => keepForSwitch() });

/* --- the parts ---------------------------------------------------------- */

async function choose() {
  const picked = await api.pickFiles();
  if (picked && picked.length) intake(picked);
}

// Windows and Linux pickers take files or folders, never both in one, so
// there a folder has a button of its own. A Mac's picker takes either.
async function chooseFolder() {
  const picked = await api.pickFolder();
  if (picked && picked.length) intake(picked);
}

// Option A: nothing but the drop zone until a file is in.
const start = Kit.start($('start'), {
  name: 'Just Sound',
  version: api.version,
  line: t('Make the audio in a video sound right.'),
  icon: 'audio',
  say: t('Drop videos, sound files or a folder here'),
  choose: t('Choose a file'),
  takes: t('A video or a sound file, or several, or a folder of them. They are only ever read, and each finished file is written under a new name'),
  onChoose: choose,
  also: api.folderButton ? { label: t('Choose a folder'), onClick: chooseFolder } : null,
  // Copy skill puts the app's own SKILL.md on the clipboard; What's this?
  // says what a skill is, with How it works opening the page through main.
  skill: {
    copy: () => api.skillText(),
    about: () => api.openHowItWorks(),
  },
  // No onDrop here: the veil takes a drop anywhere in the window, the drop
  // zone included, so a drop on the zone is not taken twice.
});
start.buttons.choose.id = 'browse';
start.buttons.change.id = 'change-video';
if (start.buttons.also) start.buttons.also.id = 'browse-folder';

// Opened by a flow for one step: files handed in take the dropped-file path, a bar says where
// this is, and Done and Skip answer (the kit's turn part). Outside a flow it does nothing.
const belt = Kit.turn({ bridge: api.turn, onFiles: (paths) => intake(paths) });
const run = Kit.run($('run'), {
  onCancel: () => cancelRun(),
  onReveal: () => { if (lastResult) api.revealFile(lastResult); },
  onAgain: () => again(),
  onRetry: () => go(),
});
run.buttons.cancel.id = 'cancel';
run.buttons.reveal.id = 'reveal';
run.buttons.again.id = 'again';
run.buttons.retry.id = 'retry';
// Hearing it is the point of this app, so the card that says it is done has a
// button that plays what came out, beside the one that shows the file.
run.buttons.reveal.before($('result-play'));

function veilWords() {
  return batch ? t('Drop to use these instead') : videoPath ? t('Drop to use this file instead') : t('Drop videos, sound files or a folder');
}

const veil = Kit.veil({
  say: veilWords,
  icon: 'audio',
  // Not while a run is going, because that run is using the files.
  when: () => !busy,
  onDrop: (files) => takeDrop(files),
});
// Without a veil handler of its own, a drop outside the page's own targets
// would have the window navigate to the file. Main refuses the navigation as
// well, so this is the polite half of a belt and braces.
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => e.preventDefault());

Kit.footer($('footer'), {
  onSite: () => api.openSite(),
  onLicences: () => api.openLicences(),
});

// A group shown while its checkbox is ticked (the rules are in styles.css).
function reveal(box, group) {
  const host = group.closest('.reveal-group') || group.parentElement;
  host.classList.add('reveal-group');
  group.classList.add('reveal-body');
  const sync = () => host.classList.toggle('open', box.checked);
  box.addEventListener('change', sync);
  sync();
  return { sync };
}
const musicReveal = reveal($('music-on'), $('music-fields'));

/*
 * The settings in tabs, so none of them sits below a scroll: the voice, the
 * level and the repairs, the music, and what is written and where. The open tab is
 * carried across a language switch. A problem said in a closed tab (a music
 * file that could not be read) opens its tab first (sideTabs.reveal).
 */
const SIDE_TABS = [['voice', t('Voice')], ['level', t('Level')], ['music', t('Music')], ['save', t('Save')]];
let sideTab = 'voice';
const sideTabs = Kit.tabs($('side-tabs'), SIDE_TABS, {
  value: sideTab,
  onChange: (v) => { sideTab = v; },
  panels: { voice: $('panel-voice'), level: $('panel-level'), music: $('panel-music'), save: $('panel-save') },
});
function showTab(name) {
  sideTab = SIDE_TABS.some(([v]) => v === name) ? name : 'voice';
  sideTabs.set(sideTab);
}

const runState = () => $('run').dataset.state;

/* --- dropping ----------------------------------------------------------- */

async function takeDrop(files) {
  // admitDropped is the only way a dropped file becomes readable: it turns the
  // File into a path and registers it with main in the same call, so the page
  // can never hand over a path it made up. An array, not the FileList itself:
  // a FileList crosses the context bridge as something that is not iterable.
  let paths = [];
  try {
    paths = await api.admitDropped(Array.from(files || []));
  } catch (err) {
    paths = [];
  }
  if (paths.length) intake(paths);
  else start.error(t('That did not come through as a file this can open.'));
}

/* --- the job ------------------------------------------------------------ */

const SLIDERS = rules.VOICE_SLIDERS;

/* The timing boxes, in seconds, read as the command line reads its times. A decimal comma and
   a bare ".5" are taken too, as a number box takes them. */
const TIMES = ['start-at', 'fade-in', 'fade-out'];
function boxTime(id) {
  const box = $(id);
  let text = box.value.trim() || '0';
  if (/^\d*,\d+$/.test(text)) text = text.replace(',', '.');
  if (text.startsWith('.')) text = `0${text}`;
  return rules.readTime(box.closest('label').querySelector('span').textContent, text);
}

// Stepped seconds, written the way the box already was.
function timeText(seconds, was) {
  const colons = was.split(':').length - 1;
  if (!colons) return String(seconds);
  const two = (n) => (n < 10 ? `0${n}` : String(n));
  const minutes = Math.floor(seconds / 60);
  const rest = two(seconds % 60);
  return colons === 1 ? `${minutes}:${rest}` : `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${rest}`;
}

// Its arrows, the arrow keys and the wheel over a box being typed in, in half seconds.
for (const id of TIMES) {
  const box = $(id);
  const step = box.nextElementSibling;
  const fromBox = () => { step.value = String(boxTime(id).seconds || 0); };
  const toBox = () => {
    box.value = timeText(Number(step.value), box.value);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const nudge = (up) => {
    fromBox();
    if (up) step.stepUp(); else step.stepDown();
    toBox();
  };
  step.addEventListener('pointerdown', fromBox);
  step.addEventListener('input', toBox);
  box.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    nudge(e.key === 'ArrowUp');
  });
  box.addEventListener('wheel', (e) => {
    if (document.activeElement !== box || !e.deltaY) return;
    e.preventDefault();
    nudge(e.deltaY < 0);
  }, { passive: false });
}

/** The controls, read into the job shape plan.js and the engine both expect. */
function job() {
  const voice = { enabled: $('voice-enabled').checked, enhance: $('noise-enabled').checked };
  for (const name of SLIDERS) voice[name] = Number($(name).value);

  return {
    // A batch is validated against its first file; each is measured on its own as it is worked on.
    video: batch ? batch.items[0].path : videoPath,
    voice,
    repairChannels: $('repair').checked,
    hum: $('hum').value,
    normalise: $('normalise').checked,
    // An object at all means a bed was asked for, so a job with the settings
    // filled in and no file chosen is reported as missing a file rather than
    // quietly having no music. That distinction is plan.js's and this keeps it.
    music: $('music-on').checked ? {
      path: musicPath,
      offset: 0,
      startAt: boxTime('start-at').seconds || 0,
      volume: Number($('volume').value) / 100,
      fadeIn: boxTime('fade-in').seconds || 0,
      fadeOut: boxTime('fade-out').seconds || 0,
      duck: $('duck').checked,
    } : null,
    output: {
      dir: null,
      format: chosenFormat(batch ? batch.items[0].path : videoPath),
      path: null,
      ...($('lossless').checked ? { lossless: true, losslessCodec: $('lossless-codec').value } : {}),
    },
  };
}

/* --- opening a file ----------------------------------------------------- */

/* --- picture tiles ---------------------------------------------------------
 * The chosen video or sound, and the music bed, are shown as the kit's picture
 * tiles: a frame of a video (its length as the badge) or the bars of a sound.
 * main makes each picture once with its own ffmpeg (api.picture); until it
 * arrives, and when none can be made, the tile shows the kit's icon. */
const pictureSeen = new Map();   // "kind|path" -> what main sent back, so a redraw asks again for nothing
function drawBars(peaks) {
  const canvas = document.createElement('canvas');
  canvas.width = 96; canvas.height = 60;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#6c8cff';
  const w = 96 / peaks.length;
  peaks.forEach((p, i) => {
    const h = Math.max(2, p * 48);
    ctx.fillRect(i * w + w * 0.15, 30 - h / 2, w * 0.7, h);
  });
  return canvas;
}
function pictureFor(box, file, kind, icon) {
  const key = kind + '|' + file;
  const put = (got) => {
    if (!got || !box.isConnected) return;
    const art = got.kind === 'frame' ? Object.assign(document.createElement('img'), { src: got.src, alt: '', draggable: false }) : drawBars(got.peaks);
    box.querySelector('[data-icon]')?.remove();
    box.prepend(art);
  };
  box.prepend(Kit.icon(icon));
  if (pictureSeen.has(key)) return put(pictureSeen.get(key));
  api.picture(file, kind).then((got) => { pictureSeen.set(key, got); put(got); }, () => {});
}
function tileOf(list, file, { caption = '', badge = '', hasVideo }) {
  Kit.tiles.render(list, [{
    id: file, caption, badge, title: fileName(file),
    picture: (box) => pictureFor(box, file, hasVideo ? 'frame' : 'peaks', hasVideo ? 'video' : 'audio'),
  }], { selected: file, decorate: (li) => li.querySelector('.k-tile-caption')?.remove() });
  list.setAttribute('aria-label', fileName(file));
  list.hidden = false;
}
// The one video or sound in the file row (not a folder, which keeps its icon).
function fileTile(file, m) {
  const row = $('start').querySelector('.k-file');
  if (!row) return;
  let list = $('file-tile');
  if (!list) {
    list = document.createElement('ul');
    list.id = 'file-tile';
    list.className = 'item-tile';
    row.prepend(list);
  }
  const icon = row.querySelector(':scope > svg');
  if (icon) icon.hidden = true;
  tileOf(list, file, { badge: m.duration ? clockText(m.duration) : '', hasVideo: Boolean(m.hasVideo) });
}
function clearFileTile() {
  const list = $('file-tile');
  if (list) { list.replaceChildren(); list.hidden = true; }
  const row = $('start').querySelector('.k-file');
  const icon = row && row.querySelector(':scope > svg');
  if (icon) icon.hidden = false;
}
// The music bed, beside its name on the Music tab.
function musicTile() {
  const list = $('music-tile');
  if (!musicPath) { list.replaceChildren(); list.hidden = true; return; }
  const d = measurements && measurements.music && measurements.music.duration;
  tileOf(list, musicPath, { badge: d ? clockText(d) : '', hasVideo: false });
}
function setMusicName(file) {
  $('music-name').textContent = file ? fileName(file) : t('No music chosen yet');
  musicTile();
}

// Whatever came in, by the picker or a drop: one file goes the way it always
// has (openVideo), and several files or a folder become a batch (takeMany).
async function intake(paths) {
  if (busy) return;
  paths = paths.filter(Boolean);
  if (!paths.length) return;
  intakePaths = paths.slice();
  let g;
  try {
    g = await api.gather(paths);
  } catch (err) {
    return cannotRead(plainError(err));
  }
  if (g.single && g.files.length === 1) return openVideo(g.files[0].path);
  return takeMany(paths, g);
}

// Several files or a folder. Nothing is measured yet: each file is measured on
// its own as it is worked on, so one that cannot be read says so in the list
// and the rest go on.
async function takeMany(paths, g) {
  if (busy) return;
  const label = paths.length === 1 && g.folders === 1 ? paths[0].replace(/[\\/]+$/, '').split(/[\\/]/).pop() : tn(g.files.length, '{n} file', '{n} files');
  // What a folder held that was not taken, in the command line's words.
  const passed = g.passed ? `${rules.passedOverNote(g.passed)} ${t('To work on one, choose the file itself.')}` : '';
  if (!g.files.length) {
    return cannotRead(g.missing.length
      ? t('Could not find {name}. It may have been moved or deleted.', { name: fileName(g.missing[0]) })
      : [t('There are no videos or sound files in {label}.', { label }), passed].filter(Boolean).join(' '));
  }
  settleOnNothing();
  batch = {
    label,
    passed,
    items: g.files.map((f) => ({ path: f.path, name: f.name, bytes: f.bytes, from: f.from, state: 'waiting', note: '' })),
  };
  measurements = {};
  const count = g.files.length;
  start.landed({
    name: label,
    icon: g.folders ? 'folder' : 'audio',
    facts: `${tn(count, '{n} file', '{n} files')} · ${size(g.files.reduce((n, f) => n + f.bytes, 0))}`,
  });
  $('repair').checked = true;
  repairTouched = false;
  $('repair-note').textContent = t('Each file is looked at on its own. A side is only copied across on one that landed on one channel; the rest are left alone.');
  whereField();
  redraw();
}

// Everything held about the last file or batch goes, before the next comes in.
function settleOnNothing() {
  // A pick for one file does not carry to the next unless it was remembered.
  if (!$('remember-format').checked) $('format').value = 'follow';
  batch = null;
  videoPath = null;
  musicPath = null;
  measurements = null;
  destination = null;
  chosen = false;
  repairTouched = false;
  destinationProblem = '';
  lastResult = null;
  doneSingle = null;
  doneBatch = null;
  for (const p of [$('source-player'), $('result-player')]) p.pause();
  $('source-play').hidden = true;
  forgetPreview();
  start.error('');
  run.reset();
  $('batch-details').hidden = true;
  clearFileTile();
  $('music-on').checked = false;
  musicReveal.sync();
  $('music-error').hidden = true;
  setMusicName(null);
  whereField();
}

// Save next to the originals instead: shown only with a folder in, with a
// line saying where the results go otherwise (the first folder's name).
function whereField() {
  const from = batch && batch.items.find((it) => it.from);
  $('where-field').hidden = !from;
  if (!from) return;
  const name = from.from.replace(/[\\/]+$/, '').split(/[\\/]/).pop();
  $('beside').checked = settings.get('beside');
  $('where-hint').textContent = $('beside').checked
    ? t('Each one is saved beside its original, as name-sound.')
    : t('Otherwise they go in a new folder beside it, {name} (sound), and the folder itself is left as it is.', { name });
}
$('beside').addEventListener('change', () => {
  settings.set('beside', $('beside').checked);
  dropDone();
  whereField();
});

function size(bytes) {
  const mb = bytes / 1e6;
  if (mb >= 1000) return `${(mb / 1000).toFixed(1).replace(/\.0$/, '')} GB`;
  if (mb >= 1) return `${mb.toFixed(1).replace(/\.0$/, '')} MB`;
  return `${Math.max(1, Math.round(bytes / 1000))} KB`;
}

async function openVideo(file) {
  if (busy) return;
  settleOnNothing();
  videoPath = file;
  play($('source-player'), $('source-play'), t('Hear it as it is'), file);

  await reread(cannotRead);
}

/*
 * The file itself could not be read. It goes back to the start screen with the
 * reason under the drop zone, because the settings would describe a job that
 * cannot run and the previous file's name should not sit beside an error about
 * another.
 */
function cannotRead(text) {
  batch = null;
  videoPath = null;
  destination = null;
  whereField();
  start.reset();
  start.error(text);
  $('start').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  redraw();
}

/*
 * The music bed could not be read. The video is fine, so only the bed is let
 * go, the reason is said beside the button that chose it, and the video is
 * measured again on its own so the page is back to where it was.
 */
async function musicUnreadable(text) {
  musicPath = null;
  setMusicName(null);
  fail($('music-error'), text);
  await reread(cannotRead);
}

/** Measure the files, then say what was found and what it means. */
async function reread(whenUnreadable) {
  // A batch measures each file as it is worked on. Here only the bed is
  // checked, so a music file that cannot be read is said at once.
  if (batch) {
    try {
      const m = await api.probe(job());
      measurements = { music: m.music };
    } catch (err) {
      measurements = {};
      musicPath = null;
      setMusicName(null);
      fail($('music-error'), plainError(err));
    }
    return redraw();
  }
  try {
    measurements = await api.probe(job());
  } catch (err) {
    measurements = null;
    await whenUnreadable(plainError(err));
    return;
  }

  const m = measurements;
  const facts = [];
  if (m.duration) facts.push(clockText(m.duration));
  if (m.hasVideo && m.width) facts.push(t('{width} by {height}', { width: m.width, height: m.height }));
  facts.push(m.hasAudio ? (m.audioCodec ? t('sound: {codec}', { codec: m.audioCodec }) : t('sound: yes')) : t('no sound in it at all'));
  start.landed({
    name: fileName(videoPath),
    icon: m.hasVideo ? 'video' : 'audio',
    facts: facts.join(' · '),
  });
  fileTile(videoPath, m);

  /*
   * The channel repair, and what was actually found.
   *
   * Turned on when a fault was found and left alone otherwise, because
   * repairing a recording that is not broken is not a no-op: it throws one of
   * two live channels away. The engine only acts on a side it detected, so an
   * unticked box and a clean recording come to the same thing, but the box
   * should still say what is going to happen.
   */
  const fix = m.channelFix;
  if (!repairTouched) $('repair').checked = Boolean(fix);
  $('repair-note').textContent = fix
    ? (fix === 'left'
      ? t('The sound is only on the left, which is a camera fault rather than a mix. This copies the live side to both.')
      : t('The sound is only on the right, which is a camera fault rather than a mix. This copies the live side to both.'))
    : m.hasAudio === false
      ? t('There is no sound in this file, so there is nothing to repair.')
      : t('Nothing was found to repair: either both channels are carrying sound or there is only one, as in a mono recording.');

  await resuggest();
  redraw();
}

/* --- keeping the page in step ------------------------------------------- */

function redraw() {
  for (const name of SLIDERS) $(`${name}-read`).textContent = $(name).value;
  $('volume-read').textContent = `${$('volume').value}%`;

  const voiceOn = $('voice-enabled').checked;
  for (const name of SLIDERS) {
    $(name).closest('.k-field').classList.toggle('dim', !voiceOn);
  }

  $('format').options[0].textContent = followLabel();
  // Room noise rests (its slider dims) while its own box is unticked.
  $('noise-field').classList.toggle('noise-off', !$('noise-enabled').checked);

  const shape = rules.OUTPUT_FORMATS[chosenFormat(videoPath)] || {};
  // A sound file has no picture to copy, so saying one is copied across was
  // wrong for it. The format stays the command line's default either way.
  const noPicture = !batch && measurements && measurements.hasVideo === false;
  $('format-note').textContent = shape.audioOnly
    ? t('The sound on its own, with the picture left out. Useful for a podcast, or for piping into something that only wants audio.')
    : batch && $('format').value === 'follow'
      ? t('Each file is written as its own kind: the same container where it can be, otherwise M4A for sound and MP4 for video. A picture, where there is one, is copied across untouched.')
    : batch
      ? t('The picture is copied across untouched, so nothing about it is re-encoded. A sound file in the list has no picture, so only its sound is written.')
      : noPicture
      ? t('There is no picture in this file, so what is written is the sound on its own, in {format}. Choose M4A for a file most players treat as sound.', { format: chosenFormat(videoPath).toUpperCase() })
      : t('The picture is copied across untouched, so nothing about it is re-encoded and nothing is lost.');

  // Several files: each one's result is worked out when it is made, so there
  // is no single place to show or change.
  $('dest-field').hidden = Boolean(batch);
  $('destination').textContent = destination || destinationProblem || t('Working it out');
  $('destination').title = destination || '';
  $('destination').classList.toggle('long', Boolean(destination));

  /*
   * What plan.js thinks is wrong, in plan.js's own words.
   *
   * Errors stop the run and warnings do not, and the button follows the
   * errors, so a job that cannot work says why before it is pressed rather
   * than after.
   */
  const problems = rules.validate(job(), measurements || {});
  if (batch && batch.passed) problems.push({ level: 'info', message: batch.passed });
  // A time the command line would refuse stops the run here too, and the preview.
  let badTime = false;
  for (const id of TIMES) {
    const { error } = $('music-on').checked ? boxTime(id) : {};
    if (error) { problems.push({ level: 'error', message: error }); badTime = true; }
    $(id).setAttribute('aria-invalid', String(Boolean(error)));
  }
  const notes = $('notes');
  notes.replaceChildren();
  for (const p of problems) {
    const li = document.createElement('li');
    li.className = p.level === 'error' ? 'bad' : 'warn';
    const text = document.createElement('span');
    text.textContent = p.message;
    li.append(Kit.icon(p.level === 'error' ? 'warning' : 'info'), text);
    notes.appendChild(li);
  }
  notes.hidden = problems.length === 0;

  // A name picked by hand that the format cannot take (voice.wav) is refused
  // here, as soon as it is picked, and clears when the name or format is fixed.
  const nameProblem = !batch && chosen && destination ? (rules.settleOutput(destination, chosenFormat(videoPath)).error || '') : '';
  if (nameProblem) {
    const li = document.createElement('li');
    li.className = 'bad';
    const text = document.createElement('span');
    text.id = 'name-problem';
    text.textContent = nameProblem;
    li.append(Kit.icon('warning'), text);
    notes.appendChild(li);
    notes.hidden = false;
  }

  const blocked = nameProblem !== '' || problems.some((p) => p.level === 'error');
  $('hear').hidden = Boolean(batch);
  $('go').disabled = busy || blocked || (batch ? false : (!destination || !videoPath));

  // While a run is going its settings are the run's: a slider nudged during
  // file 3 of 10 would apply to files 4 to 10 only, and the done card would
  // describe the whole as one run.
  for (const id of LOCKED) $(id).disabled = busy;
  for (const id of TIMES) $(id).nextElementSibling.disabled = busy;
  if (start.buttons.change) start.buttons.change.disabled = busy;
  syncHear();
  if (badTime) $('preview-play').disabled = true;
  syncLossless();
}

const LOCKED = ['voice-enabled', 'noise-enabled', ...SLIDERS, 'repair', 'hum', 'normalise', 'music-on', 'volume', 'duck',
  'start-at', 'fade-in', 'fade-out', 'format', 'remember-format', 'lossless', 'lossless-codec', 'pick-music', 'change-output', 'beside'];

/** Hear it as it is is offered when there is something to hear. */
function syncHear() {
  const none = Boolean(measurements && measurements.hasAudio === false);
  if (none) { $('source-player').pause(); $('source-play').hidden = true; }
  // The preview is offered wherever there is a single file with sound to run.
  // It is an m4a made here, so unlike the first button it does not depend on
  // the window being able to decode the original.
  const offer = Boolean(videoPath && !batch && measurements && !none);
  $('preview-play').hidden = !offer;
  $('preview-play').disabled = busy;
  if (!offer) forgetPreview();
  else if (previewPath && !previewFresh()) $('preview-player').pause();
}

/** Ask plan.js, through main, where this would go. */
async function resuggest() {
  if (chosen || !videoPath || batch) return;
  try {
    destination = await api.suggestOutput(job());
    destinationProblem = '';
  } catch (err) {
    destination = null;
    // Said, not left as "Working it out" for ever with a button that is dead.
    // Somewhere else still works and gives the run a name of the person's own.
    destinationProblem = t('Could not work out a name ({reason}). Choose Somewhere else to pick one.', { reason: plainError(err) });
  }
}

/* --- the controls ------------------------------------------------------- */

// A done card is for the settings it was made with. Once one changes, it goes.
function dropDone() {
  if (!busy && (runState() === 'done' || runState() === 'failed')) run.reset();
}

// Everything that only changes how the job reads. One listener, because every
// one of these ends in the same two calls.
for (const id of ['voice-enabled', 'noise-enabled', ...SLIDERS, 'repair', 'hum', 'normalise',
  'music-on', 'volume', 'duck', 'start-at', 'fade-in', 'fade-out']) {
  $(id).addEventListener('input', () => { dropDone(); redraw(); });
  $(id).addEventListener('change', () => { dropDone(); redraw(); });
}

// Their word on the repair box is kept. Only a person's own click fires this,
// not the page setting the box from what it measured.
$('repair').addEventListener('change', () => { repairTouched = true; });

// The format changes the extension, so the suggested name changes with it.
// A name picked by hand keeps its folder and stem and takes the new extension,
// because the engine takes the container from the name, and keeping the old
// one wrote an audio-only .mp4 or a .m4a with a picture in it.
$('format').addEventListener('change', async () => {
  if ($('remember-format').checked) settings.set('defaultOutput', $('format').value);
  dropDone();
  const shape = rules.OUTPUT_FORMATS[chosenFormat(videoPath)];
  if (!batch && chosen && destination && shape) {
    // Only a real extension is swapped: "holiday v2.final cut" keeps its text
    // after the dot and gains the new extension.
    const have = rules.nameExtension(destination);
    destination = (have ? destination.slice(0, destination.length - have.length) : destination.replace(/\.+$/, '')) + shape.ext;
  }
  await resuggest();
  redraw();
});

$('pick-music').addEventListener('click', async () => {
  if (busy) return;
  const picked = await api.pickMusic();
  if (!picked || busy) return;
  dropDone();
  musicPath = picked;
  setMusicName(picked);
  $('music-error').hidden = true;
  // The bed has to be measured too, because how long it is decides whether it
  // runs out before the video does.
  await reread(musicUnreadable);
  musicTile();
});

$('change-output').addEventListener('click', async () => {
  if (busy) return;
  const picked = await api.chooseOutput(destination, chosenFormat(videoPath));
  if (!picked || busy) return;
  dropDone();
  destination = picked;
  chosen = true;
  destinationProblem = '';
  // A name typed with another format's extension switches the format to
  // match, for the same reason: the name decides what is written.
  const ext = rules.nameExtension(picked).slice(1);
  if (ext && rules.OUTPUT_FORMATS[ext]) $('format').value = ext;
  redraw();
});

// Start again: back to the drop zone.
function again() {
  if (busy) return;
  settleOnNothing();
  start.reset();
  redraw();
  focusOn($('browse'));
}

// Focus is moved on purpose after each change of screen: pressing Go disables
// it, and a focused control that goes away leaves a keyboard user at the top of
// the page with no sign of where they are.
function focusOn(...nodes) {
  const node = nodes.find((n) => n && n.offsetParent && !n.disabled);
  if (node) node.focus({ preventScroll: true });
}

// Escape stops a run in progress, the way Stop does.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !e.defaultPrevented && busy && runState() === 'working') cancelRun();
});

/* --- doing it ----------------------------------------------------------- */

// At 800 by 600 the progress, the result and errors all land below the fold,
// so whatever is now being waited on, or has just arrived, scrolls into view.
function inView() {
  $('run').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// A window made shorter or taller puts the card, if one shows, back in view.
let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (runState() !== 'idle') inView(); }, 150);
});

const folderOf = (p) => String(p).replace(/[\\/][^\\/]*$/, '');
const sameFolder = (a, b) => folderOf(a).toLowerCase() === folderOf(b).toLowerCase();

function whereText(file, elsewhere) {
  const cut = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'));
  const name = file.slice(cut + 1);
  const folder = cut > 0 && !/:$/.test(file.slice(0, cut)) ? file.slice(0, cut) : file.slice(0, cut + 1);
  if (!folder) return t('Saved as {name}', { name });
  return elsewhere ? t('Saved as {name} in {folder}', { name, folder }) : t('Saved as {name}, next to the original in {folder}', { name, folder });
}

async function go() {
  if (previewing) api.cancelPreview();
  if (batch) return goMany();
  if (busy || !destination) return;
  busy = true;
  $('result-play').hidden = true;
  $('result-player').pause();
  doneSingle = null;
  run.working({ what: t('Starting'), fraction: 0, file: fileName(videoPath) });
  redraw();
  focusOn(run.buttons.cancel);
  inView();

  if (stopProgress) stopProgress();
  stopProgress = api.onProgress(({ stage, progress }) => {
    run.working({
      what: stage || t('Working'),
      count: `${Math.round(Math.max(0, Math.min(1, Number(progress) || 0)) * 100)}%`,
      fraction: progress,
      file: fileName(videoPath),
    });
  });

  const result = await api.processJob(job(), destination);

  if (stopProgress) { stopProgress(); stopProgress = null; }
  busy = false;

  if (!result.ok) {
    if (result.cancelled) {
      // Say so, or the window just goes back to how it was.
      run.done({ title: t('Stopped.'), detail: t('Nothing was saved, and the original is untouched.'), reveal: false });
    } else {
      run.failed(plainError(result.error));
    }
    redraw();
    focusOn(run.buttons.retry, run.buttons.again);
    inView();
    return;
  }

  belt.made(result.path);   // in a flow, a result in the flow's folder wakes Done up
  showSingleDone(result);
  focusOn(run.buttons.reveal, run.buttons.again);
  inView();

  /*
   * That name is taken now, by the file just written, so the next run needs a
   * different one. Handing the suggestion back to plan.js is the only way to
   * get one it has checked: it numbers up until it lands on a name nothing is
   * using. Without this, pressing the button a second time refuses with "there
   * is already a file with that name", which is true, unhelpful, and this
   * app's own fault.
   *
   * A destination somebody chose by hand is not touched. They asked for that
   * name, and the refusal is the right answer to asking for it twice.
   */
  if (!chosen) await resuggest();
  redraw();
}

/** What one file's finished run says, and the button that plays what came out. */
function showSingleDone(result) {
  lastResult = result.path;
  doneSingle = { path: result.path, enhanced: Boolean(result.enhanced), fallback: Boolean(result.fallback), codec: result.codec || null };
  run.done({
    title: t('Done.'),
    // When the room noise engine would not run, the built-in filter did the
    // work instead; that is said rather than passed off as the usual result.
    detail: [result.enhanced ? (result.fallback ? t('The room noise engine did not run, so the built-in filter took the noise out instead.') : t('Room noise was taken out.')) : '', result.codec ? t('The sound was kept lossless, written as {codec}.', { codec: result.codec.toUpperCase() }) : ''].filter(Boolean).join(' '),
    where: whereText(result.path, sameFolder(result.path, videoPath) ? false : true),
  });
  play($('result-player'), $('result-play'), t('Hear how it came out'), result.path);
}

/* --- several files ------------------------------------------------------ */

// Cancel stops at once, in a batch too: the file being worked on is stopped
// and its half-written result removed (the engine does that), and no more
// start. Files already done stay done.
function cancelRun() {
  if (batch) stopping = true;
  return api.cancel();
}

function inWords(seconds) {
  const s = Math.max(1, Math.round(seconds));
  if (s < 60) return tn(s, '{n} second', '{n} seconds');
  const m = Math.round(s / 60);
  return tn(m, '{n} minute', '{n} minutes');
}

// "About 40 seconds left", said whole in each unit.
function aboutLeft(seconds) {
  const s = Math.max(1, Math.round(seconds));
  if (s < 60) return tn(s, 'About {n} second left', 'About {n} seconds left');
  const m = Math.round(s / 60);
  return tn(m, 'About {n} minute left', 'About {n} minutes left');
}

// Whether a line is the engine's "could not be read as a video or sound file",
// in whatever language it was said in: the sentence is built again from its
// translation and the name and reason it was filled with are let through.
const UNREADABLE = [
  t('{name} could not be read as a video or sound file: {reason}', { name: '\u0001', reason: '\u0002' }),
  t('{name} could not be read as a video or sound file.', { name: '\u0001' }),
  t('{name} could not be read as a video or sound file: it holds text, not a picture or sound.', { name: '\u0001' }),
].map((sentence) => new RegExp('^' + sentence.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('\u0001', '[^]*').replace('\u0002', '[^]*') + '$'));
const unreadable = (line) => UNREADABLE.some((re) => re.test(line));

// A short reason for the list; the whole sentence is plan.js's or the engine's.
function shortReason(message) {
  const first = String(message || t('Failed')).split('\n')[0];
  return unreadable(first) ? t('Not a video or sound file') : first;
}

function showQueue(at) {
  run.queue(batch.items.map((it) => ({ name: it.name, state: it.state, note: it.note })));
  return at;
}

/*
 * The list clips a long reason to one line, and a clipped line cannot be read
 * by keys. So what went wrong (and what was only a warning) is also written out
 * in full under the run, as plain text a screen reader or a Tab-and-arrow user
 * can reach.
 */
// The engine's own messages already begin with the file's name; say it once.
function startsWithName(text, name) {
  return String(text).startsWith(name);
}

function showDetails(items) {
  const box = $('batch-details');
  box.replaceChildren();
  for (const it of items) {
    const text = it.state === 'failed' ? it.failure : (it.state === 'done' && it.warning ? it.warning : '');
    if (!text) continue;
    const li = document.createElement('li');
    li.className = it.state === 'failed' ? 'bad' : 'warn';
    li.textContent = startsWithName(text, it.name) ? text : t('{name}: {text}', { name: it.name, text });
    box.appendChild(li);
  }
  box.hidden = !box.children.length;
}

async function goMany() {
  if (previewing) api.cancelPreview();
  if (!batch || busy) return;
  const items = batch.items;
  for (const it of items) { it.state = 'waiting'; it.note = ''; it.warning = ''; it.failure = ''; it.out = null; it.folder = null; it.result = null; }
  const thisRun = ++runNo;
  const beside = settings.get('beside');
  const total = items.reduce((sum, it) => sum + it.bytes, 0) || 1;
  const started = Date.now();
  let at = 0;
  let last = null;
  let enhanced = 0;

  const working = () => {
    const before = items.slice(0, at).reduce((sum, it) => sum + it.bytes, 0);
    const overall = Math.min(1, (before + items[at].bytes * (last ? last.progress : 0)) / total);
    const spent = (Date.now() - started) / 1000;
    run.working({
      what: stopping ? t('Stopping') : t('Working on {n} of {total}', { n: at + 1, total: items.length }),
      count: `${Math.round(overall * 100)}%`,
      fraction: overall,
      file: items[at].name,
      left: spent > 3 && overall > 0.02 ? aboutLeft(spent / overall * (1 - overall)) : '',
    });
  };

  busy = true;
  stopping = false;
  lastResult = null;
  doneSingle = null;
  doneBatch = null;
  $('batch-details').hidden = true;
  $('result-play').hidden = true;
  redraw();
  working();
  showQueue();
  focusOn(run.buttons.cancel);
  inView();

  if (stopProgress) stopProgress();
  stopProgress = api.onProgress((p) => { last = p; working(); });

  let stoppedAt = null;
  for (let i = 0; i < items.length; i++) {
    if (stopping) { stoppedAt = i; break; }
    const it = items[i];
    at = i;
    last = null;
    it.state = 'working';
    working();
    showQueue();

    const j = { ...job(), video: it.path };
    j.output = { ...j.output, format: chosenFormat(it.path) };
    let problem = '';
    let warning = '';
    try {
      const m = await api.probe(j, true);
      const found = rules.validate(j, m);
      const errors = found.filter((p) => p.level === 'error');
      if (errors.length) problem = errors[0].message;
      else {
        // This file's notes, as the command line says them for each file.
        warning = found.map((p) => p.message).join(' ');
      }
    } catch (err) {
      problem = plainError(err);
    }

    // Stop was pressed while this one was being measured: nothing of it started.
    if (stopping) { it.state = 'waiting'; stoppedAt = i; break; }

    if (problem) {
      it.result = 'failed'; it.state = 'failed'; it.note = shortReason(problem); it.failure = problem;
      continue;
    }

    const r = await api.processJob(j, null, { beside, run: thisRun });
    if (r.cancelled) {
      // stopped part way: nothing of it was kept, so it counts as not started
      it.state = 'waiting';
      stoppedAt = i;
      break;
    }
    if (!r.ok) {
      it.result = 'failed'; it.state = 'failed'; it.note = shortReason(plainError(r.error)); it.failure = plainError(r.error);
    } else {
      it.result = 'done'; it.state = 'done';
      it.out = r.path; it.folder = r.folder || null; it.codec = r.codec || null; it.fallback = Boolean(r.fallback);
      // A warning about this file (the music running out before it ends, say)
      // is said beside it rather than lost; the list is read in full below.
      it.note = t('Saved as {name}', { name: fileName(r.path) });
      it.warning = warning;
      if (r.enhanced) enhanced++;
    }
  }

  const seconds = (Date.now() - started) / 1000;
  if (stopProgress) { stopProgress(); stopProgress = null; }
  busy = false;
  redraw();
  showBatchDone(items, stoppedAt, seconds, enhanced, true);
}

/**
 * What a finished (or stopped) batch says: the list, the lines under it and
 * the run part. From the items alone, so it can be said again in another
 * language after a switch; the notes in the list are made here from what each
 * item did.
 */
function showBatchDone(items, stoppedAt, seconds, enhanced, focus) {
  for (const it of items) {
    if (it.state === 'done') {
      it.note = it.fallback
        ? t('Saved as {name}, with the built-in filter', { name: fileName(it.out) })
        : t('Saved as {name}', { name: fileName(it.out) });
    }
    else if (it.state === 'failed') it.note = shortReason(it.failure);
    else if (stoppedAt !== null) it.note = t('Not started');
  }
  showQueue();
  const done = items.filter((it) => it.result === 'done');
  const failed = items.filter((it) => it.result === 'failed');
  showDetails(items);
  if (stoppedAt === null && !done.length) {
    run.failed(tn(items.length, 'The file could not be worked on. The list says why.', 'None of the {n} files could be worked on. The list says why for each.'));
    if (focus) { focusOn(run.buttons.retry, run.buttons.again); inView(); }
    return;
  }

  const tried = done.length + failed.length;
  const unstarted = items.length - tried;
  const tally = { tried, total: items.length, done: done.length, failed: failed.length, unstarted };
  let title;
  if (stoppedAt !== null && !tried) title = tn(items.length, 'Stopped. The file was not changed.', 'Stopped. None of the {n} files were changed.');
  else if (stoppedAt !== null) {
    if (failed.length && unstarted) title = t('Stopped after {tried} of {total}. {done} worked on, {failed} could not be, {unstarted} not started.', tally);
    else if (failed.length) title = t('Stopped after {tried} of {total}. {done} worked on, {failed} could not be.', tally);
    else if (unstarted) title = t('Stopped after {tried} of {total}. {done} worked on, {unstarted} not started.', tally);
    else title = t('Stopped after {tried} of {total}. {done} worked on.', tally);
  }
  else title = failed.length ? t('Done. {done} worked on, {failed} could not be.', tally) : t('Done. {done} worked on.', tally);

  if (focus) belt.made(done.map((it) => it.out));   // in a flow, every result sits in the flow's folder
  const folders = [...new Set(done.map((it) => it.folder).filter(Boolean))];
  const besideCount = done.filter((it) => !it.folder).length;
  let where = '';
  if (folders.length === 1 && !besideCount) where = tn(done.length, 'Saved {n} file in {folder}', 'Saved {n} files in {folder}', { folder: fileName(folders[0]) });
  else if (folders.length > 1 && !besideCount) where = tn(done.length, 'Saved {n} file in {count} new folders beside the originals', 'Saved {n} files in {count} new folders beside the originals', { count: folders.length });
  else if (folders.length) {
    const inFolders = done.length - besideCount;
    const first = folders.length === 1
      ? tn(inFolders, 'Saved {n} file in {folder}', 'Saved {n} files in {folder}', { folder: fileName(folders[0]) })
      : tn(inFolders, 'Saved {n} file in {count} new folders', 'Saved {n} files in {count} new folders', { count: folders.length });
    where = t('{saved}. {beside}', { saved: first, beside: tn(besideCount, '{n} file saved next to its original', '{n} files saved next to their originals') });
  }
  else if (done.length) {
    const homes = [...new Set(done.map((it) => folderOf(it.out)))];
    where = homes.length === 1
      ? tn(done.length, 'Saved {n} file next to the original in {folder}', 'Saved {n} files next to the originals in {folder}', { folder: homes[0] })
      : t('Saved next to each original');
  }
  if (where && stoppedAt !== null) where = t('{saved}. The rest were left as they were.', { saved: where });

  const oneFolder = folders.length === 1 && !besideCount;
  lastResult = oneFolder ? folders[0] : (done[0] && done[0].out) || null;
  const codecs = [...new Set(done.map((it) => it.codec).filter(Boolean).map((c) => c.toUpperCase()))];
  const fellBack = done.filter((it) => it.fallback).length;
  doneBatch = { items, stoppedAt, seconds, enhanced };
  run.done({
    title,
    detail: done.length ? [enhanced ? `${inWords(seconds)}, ${tn(enhanced, '{n} file with room noise taken out', '{n} files with room noise taken out')}` : inWords(seconds), codecs.length ? t('The sound was kept lossless, written as {codec}.', { codec: codecs.join(' and ') }) : '', fellBack ? tn(fellBack, 'The room noise engine did not run for {n} file, so the built-in filter took its noise out instead.', 'The room noise engine did not run for {n} files, so the built-in filter took their noise out instead.') : ''].filter(Boolean).map(sentence).join(' ') : '',
    where,
    reveal: Boolean(lastResult),
    revealLabel: oneFolder ? t('Show me the folder') : t('Show me the file'),
  });
  if (focus) { focusOn(run.buttons.reveal, run.buttons.again); inView(); }
}

$('go').addEventListener('click', go);

/* --- small things ------------------------------------------------------- */

/** A part of a line, ended as a sentence unless it already is (in any language). */
function sentence(part) {
  return /[.!?\u3002\uff01\uff1f]$/.test(part) ? part : part + '.';
}

function fileName(p) {
  const s = String(p || '');
  const cut = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  return cut < 0 ? s : s.slice(cut + 1);
}

function clockText(seconds) {
  const total = Math.round(Number(seconds) || 0);
  const mins = Math.floor(total / 60);
  return `${mins}:${String(total % 60).padStart(2, '0')}`;
}

// ipcRenderer.invoke wraps a handler's error as "Error invoking remote
// method 'x': Error: <message>"; only the message is ours to show.
function plainError(err) {
  const text = String((err && err.message) || err || '');
  return text.replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '') || t('Something went wrong');
}

// Brought into view, because at 800 by 600 an error under a control sat off
// the bottom of the window and the page looked as if nothing had happened.
function fail(node, text) {
  node.textContent = text;
  node.hidden = false;
  sideTabs.reveal(node);
  node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

/*
 * Hearing it is the point of this app, so the file that went in and the file
 * that came out each get a button that plays them.
 *
 * An <audio> element rather than a <video> one, because this app has no
 * opinion about the picture, and it is given no controls of its own: those are
 * drawn by Chromium in Chromium's light theme and cannot be restyled. So the
 * element is the decoder and the button is the interface.
 *
 * Chromium will decode the audio track of an mp4, an m4a or a mov happily. It
 * will not open a mkv or an avi at all, so the button takes itself away rather
 * than sitting there doing nothing when pressed.
 */
function play(node, button, label, file) {
  node.pause();
  button.hidden = true;
  button.textContent = label;

  node.onerror = () => { button.hidden = true; };
  node.oncanplay = () => { button.hidden = false; syncHear(); };
  node.onended = () => { button.textContent = label; };
  node.onpause = () => { button.textContent = label; };
  node.onplay = () => { button.textContent = t('Stop'); };

  node.src = api.fileUrl(file);
  node.load();
}

/** One button, two states, and only one of the players ever running. */
function wirePlayer(node, button, ...others) {
  button.addEventListener('click', () => {
    if (!node.paused) return node.pause();
    for (const other of others) other.pause();
    // Always from the top. This is for hearing what changed, and two takes
    // that start in different places cannot be compared.
    node.currentTime = 0;
    node.play().catch(() => { button.hidden = true; });
  });
}

wirePlayer($('source-player'), $('source-play'), $('result-player'), $('preview-player'));
wirePlayer($('result-player'), $('result-play'), $('source-player'), $('preview-player'));

/*
 * Hear a preview: the first ten seconds, through the settings as they are now.
 * It is made once per set of settings. The job's JSON is the key, so a changed
 * slider, a new music file or a new file makes the one in hand stale, and a
 * stale one is never played: the next press makes a new one.
 */
const previewNode = $('preview-player');
const previewButton = $('preview-play');
let previewPath = null;
let previewKey = '';
let previewing = false;

const previewFresh = () => Boolean(previewPath) && previewKey === JSON.stringify(job());

function previewLabel() {
  if (previewing) {
    previewButton.textContent = t('Making a preview');
    // Pressing it again stops the making, and the label has no room to say so.
    previewButton.title = t('Stop');
  } else {
    previewButton.textContent = previewNode.paused ? t('Hear a preview') : t('Stop');
    previewButton.removeAttribute('title');
  }
}

function forgetPreview() {
  previewNode.pause();
  previewPath = null;
  previewKey = '';
  if (previewing) api.cancelPreview();
  $('preview-error').hidden = true;
  previewLabel();
}

previewNode.onplay = previewLabel;
previewNode.onpause = previewLabel;
previewNode.onended = previewLabel;
previewNode.onerror = () => {
  if (previewPath) { previewPath = null; fail($('preview-error'), t('The preview could not be played.')); }
};

previewButton.addEventListener('click', async () => {
  if (previewing) return api.cancelPreview();
  if (previewFresh()) {
    if (!previewNode.paused) return previewNode.pause();
    $('source-player').pause();
    $('result-player').pause();
    previewNode.currentTime = 0;
    previewNode.play().catch(() => {});
    return;
  }

  previewNode.pause();
  previewPath = null;
  $('preview-error').hidden = true;
  const sent = job();
  const key = JSON.stringify(sent);
  previewing = true;
  previewLabel();
  let result;
  try {
    result = await api.preview(sent);
  } catch (err) {
    result = { ok: false, error: plainError(err) };
  }
  previewing = false;

  if (result && result.ok) {
    previewPath = result.path;
    previewKey = key;
    previewNode.src = api.fileUrl(result.path);
    // Changed while it was being made: kept, but stale, so not played.
    if (previewFresh()) {
      $('source-player').pause();
      $('result-player').pause();
      previewNode.play().catch(() => {});
    }
  } else if (result && !result.cancelled) {
    fail($('preview-error'), (result && result.error) || t('Something went wrong'));
  }
  previewLabel();
});

/* --- start ------------------------------------------------------------- */

// The formats come from plan.js rather than from a list written here, so
// adding one is a change in one file.
for (const [name, shape] of Object.entries(rules.OUTPUT_FORMATS)) {
  const option = document.createElement('option');
  option.value = name;
  option.textContent = rules.formatLabel(name);
  $('format').appendChild(option);
}
{
  const first = document.createElement('option');
  first.value = 'follow';
  first.textContent = t('Same as the file');
  $('format').insertBefore(first, $('format').firstChild);
  // Only a remembered pick is brought back; otherwise each file starts on its own kind.
  const remember = settings.get('rememberFormat') === true;
  $('remember-format').checked = remember;
  const kept = settings.get('defaultOutput');
  $('format').value = remember && rules.OUTPUT_FORMATS[kept] ? kept : 'follow';
}

// The first choice always says what it is following, so the menu is never a blank "same".
function followLabel() {
  if (batch) return t('Same as each file');
  if (!videoPath) return t('Same as the file');
  return t('Same as the file: {format}', { format: rules.defaultFormatFor(videoPath, 'follow').toUpperCase() });
}

// Remember my choice: ticked, the menu stays on what was picked for every file;
// unticked, it goes back to following each file.
$('remember-format').addEventListener('change', () => {
  const on = $('remember-format').checked;
  settings.set('rememberFormat', on);
  settings.set('defaultOutput', on ? $('format').value : window.JustSoundSwitches.DEFAULT_OUTPUT);
  if (!on && $('format').value !== 'follow') {
    $('format').value = 'follow';
    $('format').dispatchEvent(new Event('change', { bubbles: true }));
  }
});
$('lossless').checked = settings.get('lossless') === true;
$('lossless-codec').value = rules.LOSSLESS_CODECS.includes(settings.get('losslessCodec')) ? settings.get('losslessCodec') : window.JustSoundSwitches.LOSSLESS_CODEC;

// The lossless choice: the codec shows once it is ticked, and FLAC in a
// container that cannot hold it says so beside the choice, before the run.
function syncLossless() {
  const on = $('lossless').checked;
  $('lossless-choice').hidden = !on;
  const format = chosenFormat(batch ? batch.items[0].path : videoPath);
  const mixed = batch && $('format').value === 'follow';
  const fell = on && $('lossless-codec').value === 'flac' && rules.losslessCodecFor(format, 'flac').fellBack;
  $('lossless-note').hidden = !fell;
  $('lossless-note').textContent = fell
    ? (mixed
      ? t('FLAC does not fit in M4A or MOV, so those files get ALAC, which also loses nothing.')
      : t('{format} cannot hold FLAC, so the sound is written as ALAC, which also loses nothing.', { format: format.toUpperCase() }))
    : '';
}
for (const id of ['lossless', 'lossless-codec']) {
  $(id).addEventListener('change', () => {
    settings.set('lossless', $('lossless').checked);
    settings.set('losslessCodec', $('lossless-codec').value);
    dropDone();
    redraw();
  });
}

redraw();

/* --- across a language switch -------------------------------------------- */

// Every control that makes up the job, by id: a checkbox's tick or a value.
const KEPT_CONTROLS = ['lossless', 'lossless-codec', 'voice-enabled', 'noise-enabled', ...SLIDERS, 'repair', 'hum', 'normalise', 'music-on', 'volume', 'duck', 'start-at', 'fade-in', 'fade-out', 'remember-format', 'format'];

/*
 * Picking another language reloads the window, which would drop what is on
 * screen. Told just before, this keeps what was brought in, every setting, the
 * music and the name the person chose, and a finished run (so what it says,
 * and the buttons to hear and find the result, are still there), once, for the
 * page that loads next to put back in the new language. The files come back
 * through intake, the way a drop does: main looks at them again and only reads
 * what it was told it may. The music and the name are ones main handed out
 * from its own pickers, and main asks again before it uses either.
 */
function keepForSwitch() {
  if (busy || !(videoPath || batch) || !intakePaths.length) return;
  const controls = {};
  for (const id of KEPT_CONTROLS) controls[id] = $(id).type === 'checkbox' ? $(id).checked : $(id).value;
  const done = runState() === 'done';
  carried.set('carry', {
    paths: intakePaths,
    controls,
    tab: sideTab,
    repairTouched,
    music: musicPath,
    destination: chosen ? destination : null,
    result: !done ? null
      : doneSingle ? { single: doneSingle }
        : doneBatch ? { batch: { ...doneBatch, items: doneBatch.items.map((it) => ({ path: it.path, state: it.state, result: it.result || null, out: it.out || null, folder: it.folder || null, codec: it.codec || null, warning: it.warning || '', failure: it.failure || '' })) } }
          : null,
  });
}

async function restore() {
  const carry = carried.get('carry');
  carried.set('carry', {});
  if (!carry || !Array.isArray(carry.paths) || !carry.paths.length) return;
  try {
    await intake(carry.paths.map(String));
    if (!(videoPath || batch)) return;
    // The settings, then the music, then the measuring that follows from both.
    for (const [id, value] of Object.entries(carry.controls || {})) {
      if (!KEPT_CONTROLS.includes(id)) continue;
      if ($(id).type === 'checkbox') $(id).checked = value === true; else $(id).value = String(value);
    }
    repairTouched = carry.repairTouched === true;
    if (typeof carry.tab === 'string') showTab(carry.tab);
    if (typeof carry.music === 'string' && carry.music) {
      musicPath = carry.music;
      setMusicName(carry.music);
    }
    musicReveal.sync();
    if (typeof carry.destination === 'string' && carry.destination && !batch) {
      destination = carry.destination;
      chosen = true;
    }
    await reread(musicUnreadable);
    const r = carry.result;
    if (r && r.single && videoPath && !busy) showSingleDone(r.single);
    else if (r && r.batch && batch && !busy) {
      const saved = new Map((Array.isArray(r.batch.items) ? r.batch.items : []).map((it) => [it.path, it]));
      for (const it of batch.items) {
        const was = saved.get(it.path);
        if (!was) continue;
        Object.assign(it, { state: was.state, result: was.result, out: was.out, folder: was.folder, codec: was.codec || null, fallback: Boolean(was.fallback), warning: was.warning, failure: was.failure });
      }
      showBatchDone(batch.items, r.batch.stoppedAt === null ? null : Number(r.batch.stoppedAt), Number(r.batch.seconds) || 0, Number(r.batch.enhanced) || 0, false);
    }
  } catch (err) { /* nothing to put back; the start screen is there */ }
}
restore();
