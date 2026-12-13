'use strict';

/*
 * Finding the programs this app runs.
 *
 * Two kinds, and they are not treated the same.
 *
 * ffmpeg and ffprobe are required. The desktop app carries its own copies,
 * because someone downloading a free app should not then have to install a
 * video encoder. The command line does not carry them: anyone in a terminal
 * either has ffmpeg or can install it with one command, and a 300MB npm
 * package to spare them that would be rude. So: the bundled copy if there is
 * one, otherwise whatever is on PATH, one resolver with a flag for which of
 * the two behaviours the caller wants.
 *
 * deep-filter, the room noise engine, is resolved by a different function
 * that returns null rather than throwing. The desktop app carries it; the
 * command line from npm does not, and with it absent the built-in filter takes
 * the noise out and every other part of this app works the same. See
 * THIRD-PARTY-NOTICES.md and PLAN.md decision 1. The seam is deliberate: an absent optional program is an
 * answer, not a failure, and the only code that should know the difference is
 * the code that asks.
 */

const fs = require('node:fs');
const path = require('node:path');

const EXE = process.platform === 'win32' ? '.exe' : '';

function fromDir(dir, name) {
  if (!dir) return null;
  // Platform first: linux and mac both call themselves x64, so an arch alone
  // is not enough to tell a linux binary from a mac one sitting side by side.
  for (const candidate of [
    `${name}-${process.platform}-${process.arch}${EXE}`,
    `${name}-${process.arch}${EXE}`,
    `${name}${EXE}`,
  ]) {
    const full = path.join(dir, candidate);
    // Runnable, not only present: a copy unzipped by hand without its
    // execute bit would otherwise win over a good one on PATH and fail at spawn.
    try {
      if (!fs.statSync(full).isFile()) continue;
      if (process.platform !== 'win32') fs.accessSync(full, fs.constants.X_OK);
      return full;
    } catch (err) {
      // Not here or not runnable: try the next name.
    }
  }
  return null;
}

/*
 * PATH searched here rather than by asking `which`, because minimal Linux
 * images (debian-slim, many containers) do not have `which`, and a missing
 * finder read as a missing ffmpeg. `where` on Windows had the same weakness.
 */
function fromPath(name) {
  const dirs = String(process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const full = path.join(dir, name + EXE);
    try {
      if (!fs.statSync(full).isFile()) continue;
      if (process.platform !== 'win32') fs.accessSync(full, fs.constants.X_OK);
      return full;
    } catch (err) {
      // Not here, or here and not runnable: keep looking further down PATH.
    }
  }
  return null;
}

/**
 * A program this app cannot work without.
 *
 * @param name       'ffmpeg' or 'ffprobe'
 * @param dirs       vendor directories to try first, in order
 * @param allowPath  false for the packaged app, which must not depend on the
 *                   machine having its own ffmpeg
 */
function resolve(name, dirs = [], allowPath = true) {
  for (const dir of dirs) {
    const hit = fromDir(dir, name);
    if (hit) return hit;
  }
  if (allowPath) {
    const hit = fromPath(name);
    if (hit) return hit;
  }
  // The packaged app always carries its own copy, so the second message only
  // reaches a person whose installation has lost a file. It says what fixes
  // that, and only then what a developer in a checkout runs.
  throw new Error(allowPath
    ? `${name} not found, bundled or on PATH.\n` +
      'Install it with your package manager, for example:\n' +
      '  arch    sudo pacman -S ffmpeg\n' +
      '  debian  sudo apt install ffmpeg\n' +
      '  mac     brew install ffmpeg'
    : `Just Sound's own copy of ${name} is missing, so it cannot work on anything.\n` +
      'Installing Just Sound again from ponderdev.com puts it back.\n' +
      '(From a checkout of the source, npm run fetch-ffmpeg fetches it.)');
}

/**
 * A program this app is better with and works without.
 *
 * Returns a path, or null. Never throws, because there is nothing wrong when
 * the answer is no: the caller is asking whether something is installed, and
 * "it is not" is one of the two honest answers to that.
 *
 * The vendor directories are still searched first, so somebody who does want
 * it can drop a build in beside the app and have it picked up without the app
 * being rebuilt. That is the whole of what "detected if present" means here.
 */
function resolveOptional(name, dirs = []) {
  for (const dir of dirs) {
    const hit = fromDir(dir, name);
    if (hit) return hit;
  }
  return fromPath(name);
}

/*
 * The extra noise cleanup pass, by the name its own project gives it.
 *
 * Kept here rather than written out at each call site so that the app, the
 * command line and the tests are all asking about the same program. engine.cjs
 * deliberately never learns this name: it is handed a path or a null.
 */
const ENHANCER = 'deep-filter';

/*
 * The room noise model the built-in filter reads, beside the program files
 * (vendor/models from source, resources/models packaged). Null when it is not
 * there, which only happens if the install has lost a file.
 */
const NOISE_MODEL = 'rnnoise-orig.rnnn';
function noiseModel(dirs = []) {
  for (const dir of dirs) {
    const full = path.join(dir, NOISE_MODEL);
    try { if (fs.statSync(full).isFile()) return full; } catch (err) { /* try the next */ }
  }
  return null;
}

module.exports = { noiseModel, NOISE_MODEL, resolve, resolveOptional, fromDir, fromPath, ENHANCER };
