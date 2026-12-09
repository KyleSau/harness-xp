// Setup: puts on this PC the two things the repository does not hold. Run it once, from the clippy folder:
//
//   node tools\setup.js            what is missing
//   node tools\setup.js --force    everything again
//
// 1. The character. Clippy's sprite sheet and animations come from the clippyjs npm package (version 0.1.0; its
//    code is MIT, the artwork in it is Microsoft's). `npm pack` fetches the package from the npm registry into a
//    temp folder, and four files of it go to ui\vendor\clippyjs. Each is checked against its SHA-256 first.
// 2. The icons. assets\make-icon.js, run with the Electron of the xp folder next to this one, cuts Clippy's resting
//    pose out of the sprite sheet and writes assets\clippy.ico, three PNG sizes and title-16.txt.
//
// Plain Node with no packages. The npm registry (through npm itself) is the only thing it reaches.
'use strict';

const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.join(__dirname, '..');
const PACKAGE = 'clippyjs@0.1.0';
const VENDOR = path.join(ROOT, 'ui', 'vendor', 'clippyjs');
const ASSETS = path.join(ROOT, 'assets');
const ELECTRON = path.join(ROOT, '..', 'xp', 'node_modules', 'electron', 'dist', 'electron.exe');
// The files Clippy needs out of the package, where they go, and what they must be.
const FILES = [
  { from: 'package/dist/index.mjs', to: 'index.mjs', sha256: 'ac1973b3ab19a81aae1a3974818abf0666810fffe803411e680ac02a0a6ed7f4' },
  { from: 'package/dist/agents/clippy/agent.mjs', to: 'agents/clippy/agent.mjs', sha256: '69b01b132ea576a8d4b775845ade3a8077f8e2b83d8759de5a98b703f70db4e6' },
  { from: 'package/dist/agents/clippy/map.mjs', to: 'agents/clippy/map.mjs', sha256: '569ec513c283e033fe8e122400db7c92b1470aa8f3531fd6ce3c8f7728e2afcc' },
  { from: 'package/LICENCE', to: 'LICENCE', sha256: '9011e2cbb2481a2a591ed38997719b471a0a48ace3b8f809b3d6c0fd0aac2ac2' },
];
const ICONS = ['clippy.ico', 'clippy.png', 'clippy@2x.png', 'clippy-256.png', 'title-16.txt'];

const say = (line) => process.stdout.write(`${line}\n`);
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

class Problem extends Error {}

/** The plain files of a tar archive: name -> content. Enough for an npm package (ustar, and GNU long names). */
function untar(buf) {
  const files = new Map();
  let at = 0;
  let longName = null;
  while (at + 512 <= buf.length) {
    const head = buf.subarray(at, at + 512);
    if (head.every((b) => b === 0)) break; // the end of the archive
    const text = (from, len) => {
      const part = head.subarray(from, from + len);
      const end = part.indexOf(0);
      return part.subarray(0, end < 0 ? len : end).toString('utf8');
    };
    const size = parseInt(text(124, 12).trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0) throw new Problem('The package archive could not be read.');
    const type = head[156] ? String.fromCharCode(head[156]) : '0';
    const prefix = text(345, 155);
    const body = buf.subarray(at + 512, at + 512 + size);
    if (type === 'L') {
      longName = body.toString('utf8').replace(/\0+$/, ''); // the next entry's name
    } else {
      const name = longName || (prefix ? `${prefix}/` : '') + text(0, 100);
      longName = null;
      if (type === '0') files.set(name, Buffer.from(body));
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

/** The four files, each with the content it must have, straight from the npm registry. */
function fetchPackage() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clippy-setup-'));
  try {
    // npm is npm.cmd on Windows, which Node starts through the shell. Every word of the command is fixed here.
    const win = process.platform === 'win32';
    const r = spawnSync(win ? 'npm.cmd' : 'npm', ['pack', PACKAGE, '--silent'], { cwd: tmp, shell: win, encoding: 'utf8', windowsHide: true });
    if (r.error) throw new Problem(`npm could not be started (${r.error.message}). Node.js comes with npm: is it installed?`);
    if (r.status !== 0) throw new Problem(`npm could not fetch ${PACKAGE}:\n${String(r.stderr || r.stdout || '').trim().split(/\r?\n/).slice(-6).join('\n')}`);
    const tgz = fs.readdirSync(tmp).find((n) => n.endsWith('.tgz'));
    if (!tgz) throw new Problem(`npm fetched ${PACKAGE} but left no archive behind.`);
    const entries = untar(zlib.gunzipSync(fs.readFileSync(path.join(tmp, tgz))));
    return FILES.map((f) => {
      const data = entries.get(f.from);
      if (!data) throw new Problem(`${PACKAGE} has no ${f.from}. It has: ${[...entries.keys()].filter((n) => !/\/agents\/(?!clippy\/)/.test(n)).slice(0, 20).join(', ')}`);
      if (sha256(data) !== f.sha256) throw new Problem(`${f.from} in ${PACKAGE} is not the file this setup expects (its SHA-256 differs). Nothing was changed.`);
      return { ...f, data };
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function vendorIsThere() {
  return FILES.every((f) => {
    const file = path.join(VENDOR, f.to);
    return isFile(file) && sha256(fs.readFileSync(file)) === f.sha256;
  });
}

function character(force) {
  if (!force && vendorIsThere()) return say('The character is already in ui\\vendor\\clippyjs.');
  say(`Fetching ${PACKAGE} from the npm registry...`);
  const files = fetchPackage();
  for (const f of files) {
    const file = path.join(VENDOR, f.to);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, f.data);
  }
  return say(`The character is in ui\\vendor\\clippyjs (${files.length} files, checked).`);
}

function icons(force) {
  if (!force && ICONS.every((n) => isFile(path.join(ASSETS, n)))) return say('The icons are already in assets.');
  if (!isFile(ELECTRON)) {
    throw new Problem('The icons are made with Electron, which is not installed yet.\nIn the xp folder next to this one (..\\xp) run: npm install\nThen run this setup again.');
  }
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^ELECTRON_RUN_AS_NODE$/i.test(k)) delete env[k]; // or Electron would run as plain Node
  const r = spawnSync(ELECTRON, [path.join(ASSETS, 'make-icon.js')], { cwd: ROOT, env, encoding: 'utf8', windowsHide: true });
  const missing = ICONS.filter((n) => !isFile(path.join(ASSETS, n)));
  if (r.error || r.status !== 0 || missing.length) {
    const why = r.error ? r.error.message : String(r.stderr || r.stdout || '').trim().split(/\r?\n/).slice(-4).join('\n');
    throw new Problem(`The icons could not be made${missing.length ? ` (missing: ${missing.join(', ')})` : ''}.\n${why}`);
  }
  return say(`The icons are in assets (${ICONS.join(', ')}).`);
}

function main() {
  const force = process.argv.includes('--force');
  try {
    character(force);
    icons(force);
    say('Done. Start Clippy with Clippy.bat.');
  } catch (err) {
    if (!(err instanceof Problem)) throw err;
    process.stderr.write(`${err.message}\n`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { untar, FILES, PACKAGE };
