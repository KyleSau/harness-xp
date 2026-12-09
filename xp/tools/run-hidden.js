// Runs the real app in a window parked off-screen (never focused, not on the taskbar) and hands it a script.
// In this mode the app keeps everything in data-test, so it can run beside the one you are using.
//   node tools/run-hidden.js test/offline.js
//   node tools/run-hidden.js test/shots.js            (set SHOT_STEPS=desktop,start to pick steps)
'use strict';

const path = require('node:path');
const { spawn } = require('node:child_process');

const root = path.join(__dirname, '..');
const script = process.argv[2];
if (!script) {
  console.error('Give a script, for example: node tools/run-hidden.js test/offline.js');
  process.exit(2);
}
const electron = require(path.join(root, 'node_modules', 'electron')); // the path of electron.exe
const env = { ...process.env, HARNESS_XP_HIDDEN: '1', HARNESS_XP_SCRIPT: path.resolve(root, script) };
delete env.ELECTRON_RUN_AS_NODE; // set by some editors' terminals; with it Electron would start as plain Node
const child = spawn(electron, ['.'], { cwd: root, env, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code === null ? 1 : code));
