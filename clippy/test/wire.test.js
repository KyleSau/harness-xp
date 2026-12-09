// How the parts are wired, in plain Node (no Electron, no windows, no network):
//   node --test test/wire.test.js
// The start options, the one table of calls the three windows can make (main.js DOOR against preload.js), what the
// settings file may hold, and a scan of the app's own source for anything that could open a connection.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const shell = require('../main.js');
const { Settings, DEFAULTS, CLAUDE_MODELS, EFFORTS, PERMISSION_MODES, MCP_CHOICES, clean, cleanFolder } = require('../lib/settings');
const hostModes = require('../lib/claude-host').PERMISSION_MODES;

const ROOT = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');

// ------------------------------------------------------------------ starting

test('runOptions: the only start option is --hidden', () => {
  assert.deepEqual(shell.runOptions({}, []), { hidden: false });
  assert.deepEqual(shell.runOptions(), { hidden: false });
  assert.deepEqual(shell.runOptions({ CLIPPY_HIDDEN_START: '1' }, []), { hidden: true });
  assert.deepEqual(shell.runOptions({ CLIPPY_HIDDEN_START: '0' }, ['electron.exe', '.']), { hidden: false });
  assert.deepEqual(shell.runOptions({}, ['electron.exe', '.', '--hidden']), { hidden: true });
  // Options of things that are gone mean nothing now.
  assert.deepEqual(shell.runOptions({ CLIPPY_WEB: '1' }, ['.', '--web', '--web-link', '30']), { hidden: false });
  assert.deepEqual(shell.runOptions({}, 'nonsense'), { hidden: false });
});

test("launchArgs: a second launch's own arguments are used when it sent them", () => {
  assert.deepEqual(shell.launchArgs(['electron.exe', '--allow-file-access', '.', '--hidden']), ['electron.exe', '--allow-file-access', '.', '--hidden']);
  assert.deepEqual(shell.launchArgs(['electron.exe', '--reordered'], { argv: ['.', '--hidden'] }), ['.', '--hidden']);
  assert.deepEqual(shell.launchArgs(['a', 1, null, 'b']), ['a', 'b']);
  assert.deepEqual(shell.launchArgs(null, null), []);
  assert.deepEqual(shell.launchArgs(['x'], { argv: 'not a list' }), ['x']);
  assert.equal(shell.launchArgs(Array.from({ length: 500 }, (_, i) => `a${i}`)).length, 64);
});

// ------------------------------------------------------------------ the door between the pages and main

test('preload.js offers exactly the calls in DOOR, on the same channels', () => {
  const src = read('preload.js');
  const names = Object.keys(shell.DOOR);
  // Every name the pages get: the keys of the object given to exposeInMainWorld.
  const body = src.slice(src.indexOf("exposeInMainWorld('clippy', {"));
  const offered = [...body.matchAll(/^ {2}([A-Za-z]+):/gm)].map((m) => m[1]);
  assert.deepEqual([...offered].sort(), [...names, 'on'].sort());
  for (const [name, d] of Object.entries(shell.DOOR)) {
    const line = body.split('\n').find((l) => l.startsWith(`  ${name}:`));
    assert.ok(line.includes(`'${d.ipc}'`), `${name} travels on ${d.ipc}`);
    const sends = /ipcRenderer\.send\(|\btell\(/.test(line);
    assert.equal(sends, !!d.send, `${name} is ${d.send ? 'fire and forget' : 'a call with an answer'}`);
  }
  // No other channel exists but the one main talks back on.
  const channels = new Set([...src.matchAll(/'(clippy:[a-z-]+)'/g)].map((m) => m[1]));
  assert.deepEqual([...channels].sort(), [...Object.values(shell.DOOR).map((d) => d.ipc), 'clippy:event'].sort());
  assert.equal(new Set(Object.values(shell.DOOR).map((d) => d.ipc)).size, names.length, 'no two calls share a channel');
});

test('the door has the chat-only calls and none of the removed ones', () => {
  const names = Object.keys(shell.DOOR);
  for (const kept of ['say', 'stop', 'newChat', 'answer', 'settings', 'setSettings', 'state', 'openChat', 'openSettings', 'chooseWorkFolder']) assert.ok(names.includes(kept), kept);
  for (const gone of ['heard', 'partial', 'hush', 'sttStart', 'listening', 'audioState', 'command', 'sample', 'copyWebLink']) assert.ok(!names.includes(gone), gone);
  // What moves or clicks through Clippy's window is his window's alone; the folder picker and the hotkey pause are
  // the settings dialog's alone.
  for (const name of ['dragStart', 'dragEnd', 'clickThrough', 'menu']) assert.deepEqual([shell.DOOR[name].from, shell.DOOR[name].send], ['clippy', true]);
  for (const name of ['pauseHotkeys', 'chooseWorkFolder']) assert.equal(shell.DOOR[name].from, 'settings');
});

// ------------------------------------------------------------------ settings

test('the settings file holds the known keys only, with their defaults', () => {
  assert.deepEqual(Object.keys(DEFAULTS).sort(), ['chatBounds', 'claudeModel', 'effort', 'hidden', 'hotkeys', 'mcpServers', 'permissionMode', 'position', 'startWithWindows', 'version', 'workFolder']);
  assert.deepEqual(clean({}), DEFAULTS);
  assert.deepEqual(clean(null), DEFAULTS);
  assert.equal(DEFAULTS.claudeModel, 'claude-sonnet-5-5');
  assert.equal(DEFAULTS.effort, 'medium');
  assert.equal(DEFAULTS.workFolder, '');
  assert.equal(DEFAULTS.permissionMode, 'auto');
  assert.equal(DEFAULTS.mcpServers, 'none');
  assert.deepEqual(DEFAULTS.hotkeys, { chat: 'Control+Alt+C' });
  assert.deepEqual(EFFORTS, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(MCP_CHOICES, ['none', 'claude-code']);
  assert.deepEqual(PERMISSION_MODES, hostModes, 'settings and the arguments agree on the modes');
  assert.ok(CLAUDE_MODELS.some((m) => m.id === DEFAULTS.claudeModel));
  // A file from an older version with settings for parts that are gone: they are dropped, the rest is kept.
  const old = clean({ engine: 'local', voice: { on: true, voiceId: 'x' }, listen: { handsFree: true }, chrome: true, web: { on: true }, localModel: 'q', hotkeys: { talk: 'Control+Alt+Space', chat: 'Control+Alt+K' }, effort: 'high', hidden: 1 });
  assert.deepEqual(old, { ...DEFAULTS, hotkeys: { chat: 'Control+Alt+K' }, effort: 'high', hidden: true });
});

test('settings values outside what the app understands fall back to the default', () => {
  assert.equal(clean({ effort: 'extreme' }).effort, 'medium');
  for (const mode of PERMISSION_MODES) assert.equal(clean({ permissionMode: mode }).permissionMode, mode);
  for (const mode of ['bypassPermissions', 'dontAsk', 'default', '', 3, null]) assert.equal(clean({ permissionMode: mode }).permissionMode, 'auto', String(mode));
  assert.equal(clean({ mcpServers: 'claude-code' }).mcpServers, 'claude-code');
  for (const v of ['all', 'Claude-Code', '', true, ['claude-code']]) assert.equal(clean({ mcpServers: v }).mcpServers, 'none', String(v));
  // The model: the four in the windows, or an id put in by hand that is one plain word.
  for (const m of CLAUDE_MODELS) assert.equal(clean({ claudeModel: m.id }).claudeModel, m.id);
  for (const id of ['sonnet', 'opus[1m]', 'us.vendor.model-v1:0', 'arn:aws:bedrock:us-east-1:123:inference-profile/abc', 'model@20260101']) assert.equal(clean({ claudeModel: id }).claudeModel, id);
  for (const id of ['', '--dangerously-skip-permissions', '-p', 'two words', 'a"b', 'x'.repeat(200), 5, null]) assert.equal(clean({ claudeModel: id }).claudeModel, DEFAULTS.claudeModel, String(id));
  assert.deepEqual(clean({ position: { x: 1.4, y: 2.6 } }).position, { x: 1, y: 3 });
  assert.equal(clean({ position: { x: 'a' } }).position, null);
  assert.equal(clean({ chatBounds: { x: 1, y: 2, width: 3 } }).chatBounds, null);
  assert.equal(clean({ hotkeys: { chat: 7 } }).hotkeys.chat, 'Control+Alt+C');
  assert.equal(clean({ hotkeys: { chat: '' } }).hotkeys.chat, '');
});

test('the work folder is one full path, or empty for the default folder', () => {
  const full = path.join(os.tmpdir(), 'some folder');
  assert.equal(cleanFolder(full), path.normalize(full));
  assert.equal(cleanFolder(`  ${full}  `), path.normalize(full));
  assert.equal(cleanFolder(path.join(full, '..', 'other')), path.join(os.tmpdir(), 'other'));
  for (const bad of ['', '   ', 'relative\\folder', '.', `${full}\nmore`, `${full}\0`, 'x'.repeat(2000), 5, null, undefined, {}]) assert.equal(cleanFolder(bad), '', String(bad));
  assert.equal(clean({ workFolder: full }).workFolder, path.normalize(full));
  assert.equal(clean({ workFolder: 'relative' }).workFolder, '');
});

test('Settings saves at once, announces the change, and reads back only what it knows', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clippy-settings-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'deeper', 'settings.json');
  const s = new Settings(file);
  assert.deepEqual(s.get(), DEFAULTS);
  const seen = [];
  s.on('change', (next, prev) => seen.push([next.effort, prev.effort]));
  const next = s.set({ effort: 'low', hotkeys: { chat: 'Control+Alt+J' }, junk: true });
  assert.equal(next.effort, 'low');
  assert.equal(next.junk, undefined);
  assert.deepEqual(seen, [['low', 'medium']]);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved, { ...DEFAULTS, effort: 'low', hotkeys: { chat: 'Control+Alt+J' } });
  // Edited by hand between runs, with a typo in one value and a leftover key: the good values load.
  fs.writeFileSync(file, JSON.stringify({ ...saved, permissionMode: 'plan', mcpServers: 'yes please', voice: { on: true } }));
  const again = new Settings(file).get();
  assert.equal(again.permissionMode, 'plan');
  assert.equal(again.mcpServers, 'none');
  assert.equal(again.effort, 'low');
  assert.equal(again.voice, undefined);
  // A broken file is the defaults, not a crash.
  fs.writeFileSync(file, '{ not json');
  assert.deepEqual(new Settings(file).get(), DEFAULTS);
});

// ------------------------------------------------------------------ nothing here can open a connection

/** The app's own files: everything but what setup fetches, what runs write, and installed packages. */
function ownFiles(dir = ROOT, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    const rel = path.relative(ROOT, full).replace(/\\/g, '/');
    if (e.isDirectory()) {
      if (['node_modules', 'data', 'data-test', '.git'].includes(e.name) || rel === 'ui/vendor') continue;
      ownFiles(full, out);
    } else if (/\.(js|mjs|cjs|html|css|json|bat|md)$/i.test(e.name)) out.push(rel);
  }
  return out;
}

// Built from pieces, so this file does not hold the very text it looks for.
const quote = '[\'"`]';
const modules = ['http', 'https', 'http2', 'net', 'tls', 'dgram', 'dns', 'ws', 'undici'].join('|');
const NETWORK = new RegExp(
  [
    `require\\(${quote}(node:)?(${modules})${quote}\\)`,
    `from\\s+${quote}(node:)?(${modules})${quote}`,
    `import\\(${quote}(node:)?(${modules})${quote}\\)`,
    '\\bfet' + 'ch\\(',
    'Web' + 'Socket',
    'XMLHttp' + 'Request',
    'Event' + 'Source',
    'send' + 'Beacon',
    'get' + 'UserMedia',
    'RTCPeer' + 'Connection',
    '\\.listen\\(',
    'create' + 'Server',
  ].join('|'),
  'i',
);

test('no file of the app opens a connection, listens on a port, or asks for the microphone', () => {
  const files = ownFiles();
  for (const must of ['main.js', 'preload.js', 'lib/brain.js', 'lib/claude-host.js', 'ui/overlay.js', 'ui/chat.js', 'ui/settings.js', 'tools/setup.js', 'assets/make-icon.js', 'test/wire.test.js']) assert.ok(files.includes(must), `${must} is scanned`);
  for (const rel of files) {
    const lines = read(rel).split('\n');
    lines.forEach((line, i) => assert.ok(!NETWORK.test(line), `${rel}:${i + 1} ${line.trim().slice(0, 100)}`));
  }
});

test('a link leaves the app in one place only, after the question box', () => {
  const main = read('main.js');
  const opens = [...main.matchAll(/shell\.openExternal\(/g)];
  assert.equal(opens.length, 1);
  const ask = main.slice(main.indexOf('async function askToOpen('), opens[0].index);
  assert.ok(ask.includes('dialog.showMessageBox') && ask.includes('r.response === 0'), 'the one open comes after the answer Open');
  for (const rel of ownFiles().filter((f) => /\.(js|mjs|cjs)$/.test(f) && f !== 'main.js' && !f.startsWith('test/'))) assert.ok(!/openExternal|openPath\(/.test(read(rel)), rel);
});

test('only Claude Code is started (and, in setup, npm and the icon builder)', () => {
  const starters = ownFiles().filter((rel) => /\.(js|mjs|cjs)$/.test(rel) && /child_process/.test(read(rel)));
  assert.deepEqual(starters.filter((rel) => !rel.startsWith('test/')).sort(), ['lib/claude-host.js', 'tools/setup.js']);
  // In the app itself the one spawn is claude.exe (and taskkill, to end it by its own process id).
  const host = read('lib/claude-host.js');
  assert.deepEqual([...host.matchAll(/\bspawn\(([^,]+),/g)].map((m) => m[1].trim()), ['exe', "'taskkill'"]);
  const main = read('main.js');
  assert.ok(!/child_process|\bspawn\(|\bexec(File)?\(/.test(main));
});

test('the pages load from the app only: every page has a closed Content-Security-Policy', () => {
  for (const page of ['overlay.html', 'chat.html', 'settings.html']) {
    const html = read('ui', page);
    const csp = (html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/) || [])[1] || '';
    assert.ok(csp, `${page} has a policy`);
    assert.match(csp, /default-src 'none'/, page);
    assert.match(csp, /connect-src 'none'/, page);
    assert.match(csp, /script-src 'self'(;|$)/, page);
    assert.match(csp, /img-src 'self' data:(;|$)/, page);
    assert.ok(!/https?:|wss?:|blob:|\*|unsafe-eval/.test(csp), `${page}: ${csp}`);
    assert.ok(!/<script[^>]+src="(https?:)?\/\//.test(html) && !/<link[^>]+href="(https?:)?\/\//.test(html), `${page} loads nothing from outside`);
  }
  // And main shuts Electron's own network stack, and gives no page any permission.
  const main = read('main.js');
  for (const needle of ["'host-resolver-rules', 'MAP * ~NOTFOUND'", "'disable-background-networking'", "'disable-component-update'", "'disable-domain-reliability'", "'no-pings'", 'onBeforeRequest', 'setPermissionRequestHandler', 'setPermissionCheckHandler', "'will-download'", "'disable_non_proxied_udp'"]) assert.ok(main.includes(needle), needle);
});

test('the repository holds no artwork and needs no packages', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.name, 'clippy-desktop');
  assert.deepEqual(Object.keys(pkg.dependencies || {}), []);
  assert.deepEqual(Object.keys(pkg.devDependencies || {}), []);
  const ignored = read('.gitignore').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of ['node_modules/', 'data/', 'data-test/', 'ui/vendor/', 'assets/clippy*.png', 'assets/clippy.ico', 'assets/title-16.txt']) assert.ok(ignored.includes(line), `.gitignore has ${line}`);
  // No picture is written into a style sheet or a page (the title bar icon comes from icon.css, served by main).
  for (const rel of ownFiles().filter((f) => /\.(css|html|js)$/.test(f))) assert.ok(!/data:image\/(png|gif|jpeg|webp);base64,[A-Za-z0-9+/]{200,}/.test(read(rel)), `${rel} holds a picture`);
  assert.match(read('ui', 'xp.css'), /--clippy-icon: none;/);
  for (const page of ['chat.html', 'settings.html']) assert.match(read('ui', page), /<link rel="stylesheet" href="icon\.css">/);
});
