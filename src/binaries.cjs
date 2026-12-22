'use strict';

/*
 * What only Just Sound looks for. Where ffmpeg, ffprobe and the tool's data
 * folders are is the kit's one lookup (kit/binaries.cjs); this adds the two
 * things of Sound's own.
 *
 * deep-filter, the room noise engine, is optional: the desktop app carries it
 * beside ffmpeg, the command line from npm does not, and with it absent the
 * built-in filter takes the noise out and every other part of this app works
 * the same. So the answer is a path or null, never an error, and PATH is
 * looked in for both the app and the command line. See THIRD-PARTY-NOTICES.md.
 *
 * The room noise model the built-in filter reads is in the models folder. Null
 * when it is not there, which only happens if the install has lost a file.
 */

const fs = require('node:fs');
const path = require('node:path');
const where = require('./kit/binaries.cjs');

const ROOT = path.join(__dirname, '..');
const ENHANCER = 'deep-filter';
const NOISE_MODEL = 'rnnoise-orig.rnnn';

function enhancer() {
  return where.find(ENHANCER, { root: ROOT, allowPath: true });
}

function noiseModel() {
  const dir = where.data('models', { root: ROOT });
  const file = dir && path.join(dir, NOISE_MODEL);
  return file && fs.existsSync(file) ? file : null;
}

module.exports = { ROOT, ENHANCER, NOISE_MODEL, enhancer, noiseModel };
