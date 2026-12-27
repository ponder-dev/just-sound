/*
 * Puts deep-filter, DeepFilterNet's command line program, into vendor/ffmpeg
 * beside ffmpeg, where the packaged app carries it and src/binaries.cjs asks the kit lookup for it.
 *
 *   node scripts/fetch-deepfilter.mjs           what this machine's build packs
 *   node scripts/fetch-deepfilter.mjs --all     every build a release needs
 *   node scripts/fetch-deepfilter.mjs --verify  check what is already there, fetch nothing
 *
 * Each file is DeepFilterNet's own published v0.5.6 release binary, taken byte
 * for byte. Its model is built into it, so nothing else is needed. The project
 * publishes no checksums, so the SHA-256 of each file as published is recorded
 * here, and a file that does not match is refused before it is installed.
 *
 * Licence: all code and model weights in the DeepFilterNet repository are
 * dual-licensed MIT or Apache-2.0 (its README, from upstream commit 7b14b895).
 * THIRD-PARTY-NOTICES.md quotes it; licenses/ holds both texts.
 *
 * The names carry the platform as well as the arch, the same as ffmpeg's, so a
 * Linux box never picks up a Mach-O file:
 *
 *   deep-filter-darwin-arm64   deep-filter-darwin-x64
 *   deep-filter-linux-x64      deep-filter-win32-x64.exe
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { download, hashFile } from './kit/fetch-cache.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const vendor = path.join(here, '..', 'vendor', 'ffmpeg');

const VERSION = '0.5.6';
const RELEASE = `https://github.com/Rikorose/DeepFilterNet/releases/download/v${VERSION}/`;

export const BUILDS = {
  'darwin-arm64': { file: `deep-filter-${VERSION}-aarch64-apple-darwin`, size: 27877081, sha256: '4601e7f4e4c03e59a4c5b5000216ef3add3e808799cfccd95e14e83ea4611081' },
  'darwin-x64': { file: `deep-filter-${VERSION}-x86_64-apple-darwin`, size: 29933512, sha256: 'd3be84003acb7c23e738ad7f70a158ec779a8d233a82e7fa3e717d112eb5b50f' },
  'linux-x64': { file: `deep-filter-${VERSION}-x86_64-unknown-linux-musl`, size: 36417296, sha256: '70775e251eee44c0f2451a1e833326cf8bcbbe304d3e7cd12851e6fce72ef7da' },
  'win32-x64': { file: `deep-filter-${VERSION}-x86_64-pc-windows-msvc.exe`, size: 26912256, sha256: '75e11fa16445f560cb6b021521ddb89e89270d13b83089705d98776f58fd7915' },
};

const target = (key) => path.join(vendor, `deep-filter-${key}${key.startsWith('win32') ? '.exe' : ''}`);

const verifyOnly = process.argv.includes('--verify');
// What this machine's build packs: both Mac arches on a Mac (the app is
// universal), otherwise its own. --verify also checks every other build present.
const thisMachine = `${process.platform}-${process.arch}`;
const packs = process.platform === 'darwin' ? ['darwin-arm64', 'darwin-x64'] : [thisMachine];
const wanted = process.argv.includes('--all')
  ? Object.keys(BUILDS)
  : verifyOnly
    ? [...new Set([...packs, ...Object.keys(BUILDS).filter((k) => fs.existsSync(target(k)))])]
    : packs;

async function main() {
  fs.mkdirSync(vendor, { recursive: true });
  let bad = 0;
  for (const key of wanted) {
    const build = BUILDS[key];
    if (!build) {
      console.log(`${key}: no deep-filter build for this platform; room noise uses the built-in filter`);
      continue;
    }
    const dest = target(key);
    const have = fs.existsSync(dest) ? await hashFile(dest) : null;
    if (have === build.sha256) {
      console.log(`${key}: have ${path.basename(dest)}, checksum matches`);
    } else if (verifyOnly) {
      console.log(`${key}: ${have ? 'checksum does not match' : 'missing'}`);
      bad++;
      continue;
    } else {
      console.log(`${key}: fetching ${build.file} (~${Math.round(build.size / 1e6)}MB)`);
      await download(RELEASE + build.file, dest, { timeoutMs: 900_000, sha256: build.sha256 });
    }
    fs.chmodSync(dest, 0o755);
  }
  if (bad) throw new Error('vendor/ffmpeg is missing a deep-filter build or holds one that does not match. Run without --verify to fetch.');
}

try {
  await main();
} catch (err) {
  console.error(`\n${err.message}\n`);
  process.exit(1);
}
