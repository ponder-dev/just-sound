'use strict';

/*
 * What a set of paths holds, for the window and the command line alike, so a
 * folder means the same thing in both. The walk is the kit's folder intake
 * (kit/scan.cjs, the same in every tool); what is Just Sound's own is here:
 * the names it takes from inside a folder (videos and sound files), and its
 * own results (name-sound.mp4, name-sound 2.m4a), which are passed over so a
 * folder done once and then again is not done on top of itself, and its
 * results folders ("Holiday (sound)"), for the same reason. A file named on
 * its own is always taken, and the probe says whether it can be read.
 */

const kit = require('./kit/scan.cjs');

const { VIDEO } = kit;
const AUDIO = ['.mp3', '.m4a', '.aac', '.wav', '.flac', '.ogg', '.opus', '.aiff', '.aif', '.wma'];
const EXTENSIONS = new Set([...VIDEO, ...AUDIO]);
const OURS = /-sound( \d+)?$/i;

// What it did, for a folder's results folder: "Holiday (sound)".
const WORD = 'sound';

const scan = (paths) => kit.scan(paths, { extensions: [...EXTENSIONS], ours: OURS, word: WORD });

/** The files a folder run leaves out for looking like its own results. */
async function passedOver(paths, found) {
  const taken = new Set(found.files.map((f) => f.path));
  const all = await kit.scan(paths, { extensions: [...EXTENSIONS] });
  return all.files.map((f) => f.path).filter((p) => !taken.has(p));
}

/*
 * Where each file's result goes, for one run: a folder's results go into a
 * new "Holiday (sound)" beside it, chosen once per folder per run, each named
 * as it would be beside its original (clip-sound.mp4); a file on its own, or
 * every file when beside is set (Save next to the originals instead), gets its
 * result beside it. Returns { dir, folder } for plan.outputFor's output.dir:
 * dir is undefined beside the original, and folder is the results folder, or
 * null beside the original.
 */
function places({ beside = false } = {}) {
  const chosen = new Map();
  return (file) => {
    if (beside || !file.from) return { dir: undefined, folder: null };
    if (!chosen.has(file.from)) chosen.set(file.from, kit.resultsFolder(file.from, WORD));
    const folder = chosen.get(file.from);
    return { dir: kit.resultDir(file, folder), folder };
  };
}

module.exports = { scan, places, passedOver, EXTENSIONS, VIDEO, AUDIO, WORD };
