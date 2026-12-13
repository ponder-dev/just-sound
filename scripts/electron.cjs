'use strict';

/*
 * Runs Electron with ELECTRON_RUN_AS_NODE taken out of its environment.
 *
 *   node scripts/electron.cjs test/window.test.cjs [more arguments]
 *
 * With that variable set (some shells and editors leave it set), Electron
 * starts as plain Node and the window test fails in ways that say nothing
 * about the window. "env -u" cleared it before, and Windows has no env, so
 * this does the same job on every platform.
 */

const { spawn } = require('node:child_process');

// Required from Node, the electron package is the path to its own binary.
const electron = require('electron');

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electron, process.argv.slice(2), { stdio: 'inherit', env });
child.on('error', (err) => {
  process.stderr.write(`Could not start Electron: ${err.message}\n`);
  process.exit(1);
});
child.on('exit', (code, signal) => process.exit(code === null ? (signal ? 1 : 0) : code));
