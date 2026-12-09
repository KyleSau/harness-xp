// Sets this copy up after you clone it, and rebuilds the desktop page after you change it.
//
//   node tools/setup.js                 everything: Electron, the desktop's source, the app's icon, the desktop's
//                                       packages, the build, Clippy
//   node tools/setup.js --build         lay desktop-overlay over desktop and build the page (close the app first)
//   node tools/setup.js --build --next  the same into desktop\build-next, while the app stays open; the app takes
//                                       the new build the next time it starts
//   node tools/setup.js --overlay       only lay desktop-overlay over desktop
//
// The desktop page is ShizukuIchi/winXP (MIT) with this app's windows laid over it. That project's files, and the
// Windows XP pictures among them, are not kept in this repository: setup fetches them from its own repository,
// at one fixed commit, into desktop\ (which git ignores). What this repository keeps is desktop-overlay\: the files
// added to that project and the files of it that were changed. Edit those, never desktop\.
//
// Setup is the only part of this project that downloads anything (from GitHub and the npm registry).
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const XP = path.join(__dirname, '..');
const DESKTOP = path.join(XP, 'desktop');
const OVERLAY = path.join(XP, 'desktop-overlay');
const CLIPPY = path.join(XP, '..', 'clippy');
const UPSTREAM = 'https://github.com/ShizukuIchi/winXP.git';
const COMMIT = '856bb554b3667f62078010b4cee10cc2645761e1';

// Parts of the upstream project this app does not use. They are taken out of the working copy so nothing can load
// them by accident: its Internet Explorer, Winamp and Paint windows are the parts that reach out to the web.
const UNUSED = [
  'src/WinXP/apps/InternetExplorer',
  'src/WinXP/apps/Winamp',
  'src/WinXP/apps/Paint',
  'src/WinXP/apps/MyComputer',
  'src/components/Google',
  'src/components/Balloon',
  'src/assets/github-logo.png',
  'public/manifest.json',
  'public/favicon.ico',
  'demo',
  'now.json',
  'yarn.lock',
];

const args = new Set(process.argv.slice(2));
const say = (text) => console.log(`\n== ${text}`);

function run(command, cwd, extraEnv) {
  const r = spawnSync(command, { cwd, shell: true, stdio: 'inherit', env: { ...process.env, ...extraEnv } });
  return r.status === 0;
}
function must(command, cwd, what, extraEnv) {
  if (!run(command, cwd, extraEnv)) {
    console.error(`\nSetup stopped: ${what} failed. The lines above say why.`);
    process.exit(1);
  }
}
function has(program) {
  return spawnSync(process.platform === 'win32' ? `where ${program}` : `command -v ${program}`, { shell: true, stdio: 'ignore' }).status === 0;
}
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function fetchDesktop() {
  if (fs.existsSync(path.join(DESKTOP, 'src', 'WinXP'))) return;
  if (fs.existsSync(DESKTOP) && fs.readdirSync(DESKTOP).length) {
    console.error(`\nSetup stopped: ${DESKTOP} exists but does not hold the desktop's source. Delete that folder and run setup again.`);
    process.exit(1);
  }
  say('Fetching the desktop source (ShizukuIchi/winXP, one fixed commit)');
  fs.mkdirSync(DESKTOP, { recursive: true });
  must('git init -q', DESKTOP, 'git init');
  must(`git remote add origin ${UPSTREAM}`, DESKTOP, 'git remote add');
  // One commit, by its id. If the server will not hand out a single commit, take the history and check it out.
  if (!run(`git fetch -q --depth 1 origin ${COMMIT}`, DESKTOP)) must('git fetch -q origin', DESKTOP, 'fetching the desktop source');
  must(`git -c advice.detachedHead=false checkout -q ${COMMIT}`, DESKTOP, 'checking out the desktop source');
}

function layOverlay() {
  for (const rel of UNUSED) fs.rmSync(path.join(DESKTOP, rel), { recursive: true, force: true });
  fs.cpSync(OVERLAY, DESKTOP, { recursive: true, force: true });
}

/**
 * The app's icon, the Windows XP flag, made from the picture of it in the desktop's source (tools\make-icon.js
 * --flag, into desktop\app-icon). It is Microsoft's, so it is built here and not kept in the repository. If it
 * cannot be built the app keeps its own plain icon, and setup goes on.
 */
function flagIcon() {
  if (fs.existsSync(path.join(DESKTOP, 'app-icon', 'icon.ico'))) return;
  const electron = path.join(XP, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');
  if (!fs.existsSync(electron)) return;
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^ELECTRON_RUN_AS_NODE$/i.test(key)) delete env[key]; // or Electron would run as plain Node
  const r = spawnSync(electron, [path.join(__dirname, 'make-icon.js'), '--flag'], { cwd: XP, env, stdio: 'ignore', windowsHide: true, timeout: 60_000 });
  if (r.status === 0 && fs.existsSync(path.join(DESKTOP, 'app-icon', 'icon.ico'))) console.log("\n== Built the app's icon (the XP flag)");
  else console.log("\n(The XP flag icon could not be built. The app keeps its plain icon.)");
}

function installDesktopPackages() {
  const lock = path.join(DESKTOP, 'package-lock.json');
  const mark = path.join(DESKTOP, 'node_modules', '.harness-lock');
  const want = sha(lock);
  if (fs.existsSync(mark) && fs.readFileSync(mark, 'utf8') === want) return;
  say("Installing the desktop's packages (a few minutes the first time)");
  // The package list is old enough that its peer ranges disagree; the lock file says exactly what to install.
  if (!run('npm ci --no-audit --no-fund --legacy-peer-deps', DESKTOP)) must('npm install --no-audit --no-fund --legacy-peer-deps', DESKTOP, "installing the desktop's packages");
  fs.writeFileSync(mark, want);
}

function buildDesktop(next) {
  const out = path.join(DESKTOP, next ? 'build-next' : 'build');
  say(`Building the desktop page into desktop\\${next ? 'build-next' : 'build'} (about a minute)`);
  fs.rmSync(path.join(out, '.ready'), { force: true });
  must('npm run build', DESKTOP, 'building the desktop', { BUILD_PATH: next ? 'build-next' : 'build' });
  if (!fs.existsSync(path.join(out, 'index.html'))) {
    console.error('\nSetup stopped: the build made no index.html.');
    process.exit(1);
  }
  if (next) fs.writeFileSync(path.join(out, '.ready'), new Date().toISOString()); // written last: the app only takes a finished build
}

if (args.has('--overlay') || args.has('--build')) {
  if (!fs.existsSync(path.join(DESKTOP, 'src', 'WinXP'))) {
    console.error('The desktop source is not here yet. Run the full setup first: node tools/setup.js');
    process.exit(1);
  }
  layOverlay();
  flagIcon();
  if (args.has('--build')) {
    installDesktopPackages();
    buildDesktop(args.has('--next'));
    console.log(args.has('--next') ? '\nReady. Close Harness XP and open it again to use the new build.' : '\nBuilt.');
  }
  process.exit(0);
}

for (const program of ['git', 'npm']) {
  if (!has(program)) {
    console.error(`Setup needs ${program} on this PC (it was not found on the PATH).`);
    process.exit(1);
  }
}
if (!fs.existsSync(path.join(XP, 'node_modules', 'electron', 'dist'))) {
  say('Installing Electron');
  must('npm install --no-audit --no-fund', XP, 'installing Electron');
}
fetchDesktop();
layOverlay();
flagIcon();
installDesktopPackages();
buildDesktop(false);
if (fs.existsSync(path.join(CLIPPY, 'tools', 'setup.js'))) {
  say('Setting up Clippy');
  must(`node "${path.join(CLIPPY, 'tools', 'setup.js')}"`, CLIPPY, "Clippy's setup");
}
console.log('\nDone. Start it with "Harness XP.bat" in the folder above this one (or: npm start).');
