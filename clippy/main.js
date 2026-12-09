// Clippy Desktop: Clippy on the Windows desktop.
//
// The shell. It wires the parts together and owns everything on screen: Clippy himself (a transparent, always-on-top
// window that never takes the keyboard), the XP chat window, the XP settings dialog, the tray icon and the global
// hotkey. Pages come from the private clippy:// scheme and reach the PC only through preload.js.
//
// Nothing in this app opens a connection: no server, no socket, no request, no listening port. Electron's own
// network stack is shut as well (see noNetwork). The one program Clippy starts is Claude Code (lib/claude-host.js),
// which talks to Claude by itself, with the sign-in it has on this PC.
//
//   CLIPPY_TEST=1          data in data-test; every window off-screen at x=-6000, shown inactive, never focused; no
//                          tray, hotkey, login item or warm-up (CLIPPY_TEST_LIVE=1 allows the warm-up); the Browse
//                          button never opens a real dialog
//   CLIPPY_STUBS=1         test/stubs/brain.js instead of lib/brain.js (no Claude Code at all)
//   CLIPPY_SCRIPT=file.js  after start, run that module's export with { app, windows, brain, approvals, settings,
//                          shot }, then quit (exit code 1 when it throws)
//   CLIPPY_HIDDEN_START=1, --hidden   Clippy starts put away for this run (the tray is still there)
//
// In plain Node (the unit tests) there is no Electron: only the pure helpers are exported.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Settings, CLAUDE_MODELS, EFFORTS, cleanFolder } = require('./lib/settings');
const { Approvals } = require('./lib/approvals');

const ROOT = __dirname;
const UI = path.join(ROOT, 'ui');
const ASSETS = path.join(ROOT, 'assets');
const TEST = process.env.CLIPPY_TEST === '1';
const LIVE = process.env.CLIPPY_TEST_LIVE === '1';
const STUBS = process.env.CLIPPY_STUBS === '1';
const DATA = path.join(ROOT, TEST ? 'data-test' : 'data');
const ICON = path.join(ASSETS, 'clippy.ico');
const TITLE_ICON = path.join(ASSETS, 'title-16.txt');
const OFF = { x: -6000, y: 0 }; // where test windows live: never on a real screen
// Clippy's window: room above him for the balloon, him with the hover bar under him, then room under that for the
// balloon when he stands near the top of a screen. Only CLIPPY_KEEP (him and his bar, in the window's own pixels) has
// to stay on a screen: the rest is see-through and click-through and may hang off an edge, so he can stand in any
// corner. ui/overlay.js lays him out to match (DESK_ABOVE, SPRITE, BAR_ROOM); test/shell.test.js checks they agree.
const CLIPPY_SIZE = { width: 360, height: 730 };
const CLIPPY_KEEP = { x: 118, y: 307, width: 124, height: 118 };
const CHAT_SIZE = { width: 440, height: 600 };
const SETTINGS_SIZE = { width: 420, height: 430 };
// What a window may change with setSettings. Not here: where the windows sit, the permission mode and the MCP choice
// (settings.json only), and the work folder (the Browse dialog in main sets it; a window may only clear it).
const SETTABLE = ['claudeModel', 'effort', 'hotkeys', 'startWithWindows', 'hidden'];
const MAX_PATCH = 4096; // characters of JSON: every real patch is a few dozen
// What setup puts on this PC and the repository does not hold: the character (from the clippyjs npm package) and the
// icons made from him. The artwork is Microsoft's.
const ARTWORK = [
  path.join(UI, 'vendor', 'clippyjs', 'index.mjs'),
  path.join(UI, 'vendor', 'clippyjs', 'agents', 'clippy', 'agent.mjs'),
  path.join(UI, 'vendor', 'clippyjs', 'agents', 'clippy', 'map.mjs'),
  ICON,
];
const SETUP_HINT = "Clippy's artwork is not on this PC yet.\n\nIn the clippy folder run:\n\n    node tools\\setup.js\n\nThen start Clippy again.";
const RUN = runOptions(process.env, process.argv);

// ---------------------------------------------------------------------------------------------------------------
// Pure helpers (test/shell.test.js and test/wire.test.js run these in plain Node)

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};
const mimeFor = (file) => MIME[path.extname(String(file)).toLowerCase()] || 'application/octet-stream';

/** True for our own pages (clippy://ui/...). Only they get the IPC door. */
function isOurPage(url) {
  try {
    const u = new URL(String(url || ''));
    return u.protocol === 'clippy:' && u.hostname === 'ui';
  } catch {
    return false;
  }
}

/** The file under uiDir that a clippy://ui/... URL names, or null for anything that would reach outside it. */
function uiFile(url, uiDir) {
  let u;
  try {
    u = new URL(String(url || ''));
  } catch {
    return null;
  }
  if (u.protocol !== 'clippy:' || u.hostname !== 'ui') return null;
  let rel;
  try {
    rel = decodeURIComponent(u.pathname);
  } catch {
    return null; // a broken %-escape
  }
  // A colon could name a drive or an NTFS stream; a NUL ends the path early in some APIs.
  if (!rel || rel === '/' || /[:\0]/.test(rel)) return null;
  const root = path.resolve(uiDir);
  const file = path.resolve(root, '.' + (rel.startsWith('/') ? rel : '/' + rel));
  return file.toLowerCase().startsWith(root.toLowerCase() + path.sep) ? file : null;
}

/**
 * The style sheet behind clippy://ui/icon.css: the small Clippy in the title bars. Setup writes that icon as a data:
 * URL (assets/title-16.txt); `text` is that file's content. Anything else gives a sheet with no icon.
 */
function iconCss(text) {
  const url = String(text == null ? '' : text).trim();
  if (/^data:image\/png;base64,[A-Za-z0-9+/=]{20,}$/.test(url)) return `:root { --clippy-icon: url("${url}"); }\n`;
  return '/* No icon yet: tools/setup.js builds it. */\n';
}

/** The files from `files` that are not on disk. */
function missingFiles(files) {
  return files.filter((f) => {
    try {
      return !fs.statSync(f).isFile();
    } catch {
      return true;
    }
  });
}

/** A window position moved just enough to sit wholly inside a display's work area. */
function clampToArea(pos, size, area) {
  const x = Number.isFinite(pos && pos.x) ? pos.x : area.x;
  const y = Number.isFinite(pos && pos.y) ? pos.y : area.y;
  return {
    x: Math.round(Math.max(area.x, Math.min(x, area.x + area.width - size.width))),
    y: Math.round(Math.max(area.y, Math.min(y, area.y + area.height - size.height))),
  };
}

/** Where a window goes so that keep (a part of it, in the window's own pixels) is wholly inside the area. */
function clampKeep(pos, keep, area) {
  const x = Number.isFinite(pos && pos.x) ? pos.x + keep.x : NaN;
  const y = Number.isFinite(pos && pos.y) ? pos.y + keep.y : NaN;
  const inner = clampToArea({ x, y }, keep, area);
  return { x: inner.x - keep.x, y: inner.y - keep.y };
}

/** That part of a window at pos, on the screen. */
function keepRect(pos, keep) {
  return { x: pos.x + keep.x, y: pos.y + keep.y, width: keep.width, height: keep.height };
}

/** Where Clippy starts the first time: the lower right of the work area, him just above the taskbar. */
function clippyStart(size, keep, area, margin = 12) {
  return clampKeep({ x: area.x + area.width - size.width - margin, y: area.y + area.height - (keep.y + keep.height) - 5 }, keep, area);
}

/** The chat beside Clippy: to his left with the bottoms level, or to his right when the left has no room. */
function besideAnchor(anchor, size, area, gap = 8) {
  let x = anchor.x - size.width - gap;
  if (x < area.x) x = anchor.x + anchor.width + gap;
  return { ...clampToArea({ x, y: anchor.y + anchor.height - size.height }, size, area), width: size.width, height: size.height };
}

function centerIn(size, area) {
  return { x: Math.round(area.x + (area.width - size.width) / 2), y: Math.round(area.y + (area.height - size.height) / 2), width: size.width, height: size.height };
}

const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** Saved window bounds, if they still overlap one of these work areas: same size (at most the area), moved inside. */
function restoreBounds(saved, areas, min) {
  if (!saved || ![saved.x, saved.y, saved.width, saved.height].every(Number.isFinite)) return null;
  const area = areas.find((a) => overlaps(saved, a));
  if (!area) return null;
  const size = {
    width: Math.min(Math.max(saved.width, min.width), area.width),
    height: Math.min(Math.max(saved.height, min.height), area.height),
  };
  return { ...clampToArea(saved, size, area), ...size };
}

/**
 * The chat log main keeps in memory (never on disk) so the chat window can show the conversation when it opens.
 * Entries: { who: 'you'|'clippy'|'activity'|'error', text, at, turn?, kind?, toolId?, done?, failed?, open? }.
 * It folds brain events the same way ui/chat.js does: a tool call or a break ends a stretch of Clippy's text, so the
 * text after it starts a new entry.
 */
class History {
  constructor(max = 200) {
    this.max = max;
    this.items = [];
    this.open = new Map(); // turn -> the Clippy entry being streamed
    this.streamed = new Set(); // turns that sent any text
  }

  add(entry) {
    const e = { at: Date.now(), ...entry };
    this.items.push(e);
    if (this.items.length > this.max) this.items.splice(0, this.items.length - this.max);
    return e;
  }

  apply(ev) {
    if (!ev || typeof ev !== 'object') return null;
    const turn = ev.turn;
    switch (ev.type) {
      case 'turn':
        this.open.delete(turn);
        return this.add({ who: 'you', text: String(ev.text || ''), turn });
      case 'delta': {
        if (!ev.text) return null;
        let e = this.open.get(turn);
        if (!e) {
          e = this.add({ who: 'clippy', text: '', turn });
          this.open.set(turn, e);
        }
        e.text += String(ev.text);
        this.streamed.add(turn);
        return e;
      }
      case 'break':
        this.open.delete(turn);
        return null;
      case 'tool':
        this.open.delete(turn);
        return this.add({ who: 'activity', text: String(ev.label || ev.name || 'Working'), kind: ev.kind || 'other', turn, toolId: ev.toolId, done: false });
      case 'tool-done': {
        const e = this.items.find((x) => x.who === 'activity' && x.toolId === ev.toolId && x.turn === turn);
        if (e) {
          e.done = true;
          // Not approved is not broken: the chat marks it "(not approved)", not "(did not work)".
          e.failed = ev.ok === false && !ev.declined;
          if (ev.ok === false && ev.declined) e.declined = true;
        }
        return e || null;
      }
      case 'done': {
        this.open.delete(turn);
        for (const x of this.items) if (x.who === 'activity' && x.turn === turn) x.done = true;
        const streamed = this.streamed.delete(turn);
        if (!streamed && ev.text) this.add({ who: 'clippy', text: String(ev.text), turn });
        if (ev.stopped) return this.add({ who: 'activity', text: 'Stopped.', kind: 'stop', turn, done: true });
        if (ev.ok === false) return this.add({ who: 'error', text: String(ev.error || 'That did not work.'), turn });
        return null;
      }
      default:
        return null;
    }
  }

  list() {
    const open = new Set(this.open.values());
    return this.items.map((e) => (open.has(e) ? { ...e, open: true } : { ...e }));
  }

  clear() {
    this.items = [];
    this.open.clear();
    this.streamed.clear();
  }
}

const MODIFIERS = /^(Command|Cmd|Control|Ctrl|CommandOrControl|CmdOrCtrl|Alt|Option|AltGr|Shift|Super|Meta)$/i;

/**
 * An Electron accelerator we are willing to try ("Control+Alt+C"); anything odd is dropped before it is saved. A
 * global hotkey takes its keys from every other program, so it needs Ctrl, Alt or the Windows key (Shift alone
 * would still take a capital letter from whatever is being typed), unless it is a function key (F1 to F24).
 */
function validAccelerator(acc) {
  if (typeof acc !== 'string' || !acc || acc.length > 60) return false;
  const parts = acc.split('+');
  if (!parts.every((p) => /^[A-Za-z0-9]+$/.test(p) || /^[^\sA-Za-z0-9+]$/.test(p))) return false;
  const key = parts[parts.length - 1];
  if (MODIFIERS.test(key)) return false; // modifiers only: no key
  if (/^F([1-9]|1\d|2[0-4])$/i.test(key)) return true;
  return parts.slice(0, -1).some((p) => MODIFIERS.test(p) && !/^Shift$/i.test(p));
}

/**
 * Only the settings a window may change (SETTABLE); the hotkey must look like an accelerator. workFolder passes only
 * as '' (back to the default folder): a new folder comes from the Browse dialog, which main opens itself.
 */
function cleanPatch(patch) {
  const out = {};
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return out;
  let size = Infinity;
  try {
    size = JSON.stringify(patch).length;
  } catch {
    return out;
  }
  if (size > MAX_PATCH) return out; // every real patch is a few dozen characters; a big one is junk to be saved
  for (const key of SETTABLE) if (patch[key] !== undefined) out[key] = patch[key];
  if (patch.workFolder === '') out.workFolder = '';
  if (out.hotkeys !== undefined) {
    const h = out.hotkeys && typeof out.hotkeys === 'object' ? out.hotkeys : {};
    out.hotkeys = {};
    if (h.chat === '' || validAccelerator(h.chat)) out.hotkeys.chat = h.chat;
  }
  return out;
}

const accelLabel = (acc) => String(acc || '').replace(/CommandOrControl|CmdOrCtrl|Control/g, 'Ctrl');

function stamp(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
const logLine = (d, line) => `${stamp(d)} ${String(line).replace(/\s*[\r\n]+\s*/g, ' ').slice(0, 2000)}\n`;

const errText = (err) => String((err && err.message) || err).slice(0, 300);

/**
 * Every call a page can make, and the IPC channel it travels on (preload.js offers exactly these; test/wire.test.js
 * checks the two agree). send: fire and forget (ipcRenderer.send, no answer). from: the only window that may make
 * the call ('clippy' or 'settings'); without it any of the three pages may.
 */
const DOOR = {
  say: { ipc: 'clippy:say' },
  stop: { ipc: 'clippy:stop' },
  newChat: { ipc: 'clippy:new' },
  answer: { ipc: 'clippy:answer' },
  settings: { ipc: 'clippy:settings' },
  setSettings: { ipc: 'clippy:set' },
  state: { ipc: 'clippy:state' },
  toggleChat: { ipc: 'clippy:toggle-chat' },
  openChat: { ipc: 'clippy:open-chat' },
  openSettings: { ipc: 'clippy:open-settings' },
  hide: { ipc: 'clippy:hide' },
  quit: { ipc: 'clippy:quit' },
  dragStart: { ipc: 'clippy:drag-start', send: true, from: 'clippy' },
  dragEnd: { ipc: 'clippy:drag-end', send: true, from: 'clippy' },
  clickThrough: { ipc: 'clippy:click-through', send: true, from: 'clippy' },
  menu: { ipc: 'clippy:menu', send: true, from: 'clippy' },
  minimize: { ipc: 'clippy:minimize' },
  close: { ipc: 'clippy:close' },
  pauseHotkeys: { ipc: 'clippy:hotkeys-pause', from: 'settings' },
  chooseWorkFolder: { ipc: 'clippy:choose-work-folder', from: 'settings' },
};

/** What this run was started with: Clippy put away or not. */
function runOptions(env = {}, argv = []) {
  const args = Array.isArray(argv) ? argv.map(String) : [];
  return { hidden: env.CLIPPY_HIDDEN_START === '1' || args.includes('--hidden') };
}

/**
 * A second launch's arguments. Electron passes them on reordered and with switches of its own, so each launch also
 * sends its own process.argv as requestSingleInstanceLock's additional data: that list is used when it came.
 */
function launchArgs(argv, extra) {
  const own = extra && typeof extra === 'object' && Array.isArray(extra.argv) ? extra.argv : null;
  return (own || (Array.isArray(argv) ? argv : [])).filter((a) => typeof a === 'string').slice(0, 64);
}

// ---------------------------------------------------------------------------------------------------------------
// The app (Electron only)

const IN_ELECTRON = process.type === 'browser';
const electron = IN_ELECTRON ? require('electron') : {};
const { app, BrowserWindow, Menu, Tray, ipcMain, globalShortcut, nativeImage, protocol, screen, session, shell, clipboard, dialog } = electron;

const paths = {
  root: ROOT,
  data: DATA,
  work: path.join(DATA, 'work'), // the default work folder; the setting workFolder names another
  log: path.join(DATA, 'clippy.log'),
};
// Start with Windows: Electron, then this folder (quoted: the path may have spaces in it).
const LOGIN_ARGS = [`"${ROOT}"`];

/** Timings and errors only: never what was typed or what Clippy answered. */
function log(line) {
  try {
    fs.appendFileSync(paths.log, logLine(new Date(), line));
  } catch {
    /* no log is better than no Clippy */
  }
  if (TEST && process.env.CLIPPY_TEST_LOG === '1') process.stdout.write(`[log] ${line}\n`);
}

let settings = null;
let approvals = null;
let brain = null;
const history = new History(200);

let clippyWin = null;
let chatWin = null;
let settingsWin = null;
let chatShown = false; // the chat page has painted once (no white flash when it first opens)
let tray = null;
let drag = null;
let hiddenForRun = RUN.hidden; // --hidden / CLIPPY_HIDDEN_START=1: put away for this run only (not saved)
let quitting = false;
let shutdownDone = false;
let shuttingDown = null;
let hotkeysPaused = false;
let hotkeyState = { chat: null }; // true registered, false taken or not valid, null off
let seq = 0; // every event a window gets is numbered, so the chat can tell what its first snapshot already holds
let epoch = 0; // goes up on New Chat: windows redraw the log from the snapshot
let stateTimer = null;
let blocked = 0; // requests a page tried to make to the outside (there should never be one)
let testPick = null; // test mode: the folder the next Browse "picks" (null: cancelled). Never a real dialog.
const asks = new Map(); // approval id -> ask, to word the line the log keeps after it is answered

const alive = (w) => !!w && !w.isDestroyed();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clippyHidden = () => hiddenForRun || !!(settings && settings.get().hidden);

/** Calls into another part never take the shell down: a throw or a rejected promise becomes a log line. */
function safely(label, fn) {
  try {
    const r = fn();
    if (r && typeof r.then === 'function') return r.catch((err) => log(`${label} failed: ${errText(err)}`));
    return r;
  } catch (err) {
    log(`${label} failed: ${errText(err)}`);
    return undefined;
  }
}
const brainStatus = () => (brain && safely('brain.status', () => brain.status())) || {};

/** The folder Claude Code runs in: the workFolder setting, or <data>/work when that is empty. */
function workInfo() {
  const chosen = settings ? settings.get().workFolder : '';
  return chosen ? { folder: chosen, isDefault: false } : { folder: paths.work, isDefault: true };
}

function start() {
  app.setName('Clippy');
  fs.mkdirSync(DATA, { recursive: true });
  app.setPath('userData', path.join(DATA, 'electron'));
  app.setAppUserModelId('Clippy.Desktop'); // its own taskbar group, apart from any other app that runs on the same electron.exe
  // Colours as authored: on an HDR or wide-gamut display Chromium otherwise shows the XP blues washed out.
  app.commandLine.appendSwitch('force-color-profile', 'srgb');
  // Electron's own network stack gets no way out (see noNetwork for the rest): no host name resolves, and Chromium's
  // background requests are off.
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('disable-component-update');
  app.commandLine.appendSwitch('disable-domain-reliability');
  app.commandLine.appendSwitch('no-pings');
  if (TEST) {
    // Off-screen windows still have to paint for screenshots.
    app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
    app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
    app.commandLine.appendSwitch('disable-renderer-backgrounding');
  }
  protocol.registerSchemesAsPrivileged([
    { scheme: 'clippy', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  ]);
  process.on('uncaughtException', (err) => crashNote('uncaught', err));
  process.on('unhandledRejection', (err) => crashNote('unhandled rejection', err));

  // A second launch hands its own arguments over with the request (Electron's copy of them comes reordered).
  if (!app.requestSingleInstanceLock({ argv: process.argv.slice(1) })) {
    app.quit();
    return;
  }
  rotateLog();
  app.on('second-instance', (_e, argv, _cwd, extra) => {
    if (TEST) return; // test scripts use windows.secondLaunch()
    onSecondLaunch(launchArgs(argv, extra));
  });
  app.on('window-all-closed', () => {}); // Clippy lives on in the tray
  app.on('web-contents-created', (_e, wc) => lockDown(wc));
  app.on('before-quit', (ev) => {
    quitting = true;
    if (shutdownDone) return;
    ev.preventDefault();
    shutdown().finally(() => {
      shutdownDone = true;
      app.quit();
    });
  });
  app.whenReady().then(ready).catch((err) => fatal('Clippy could not start', err));
}

/** `Clippy.bat` again while he runs: Clippy comes back, unless that launch said --hidden. */
function onSecondLaunch(args) {
  if (!runOptions({}, args).hidden) showClippy();
}

/** A stray error in any part is logged, never shown as Electron's error box over what is on screen. */
function crashNote(kind, err) {
  log(`${kind}: ${errText(err)}`);
  if (TEST) process.stderr.write(`[${kind}] ${(err && err.stack) || err}\n`);
}

function fatal(what, err) {
  log(`${what}: ${errText(err)}`);
  if (TEST || !dialog) {
    process.stderr.write(`${what}: ${(err && err.stack) || err}\n`);
    app.exit(1);
    return;
  }
  dialog.showErrorBox('Clippy', `${what}.\n\n${errText(err)}\n\nThe log is in ${paths.log}`);
  app.exit(1);
}

/** The character or the icons are not on disk (a fresh copy of the repository): say how to get them, and stop. */
function needSetup(missing) {
  log(`artwork missing (${missing.map((f) => path.relative(ROOT, f)).join(', ')}): setup has not run`);
  if (TEST || !dialog) process.stderr.write(`${SETUP_HINT}\n`);
  else dialog.showErrorBox('Clippy', SETUP_HINT);
  app.exit(1);
}

function rotateLog() {
  try {
    if (fs.statSync(paths.log).size > 2 * 1024 * 1024) fs.renameSync(paths.log, paths.log + '.1');
  } catch {
    /* no log yet */
  }
}

async function ready() {
  const missing = missingFiles(ARTWORK);
  if (missing.length) return needSetup(missing);
  Menu.setApplicationMenu(null); // no hidden Reload or DevTools shortcuts in the chat
  noNetwork();
  serveUi();
  loadParts();
  wire();
  createClippy();
  if (!TEST) {
    createTray();
    registerHotkeys();
    applyLoginItem();
    screen.on('display-removed', keepClippyOnScreen);
    screen.on('display-metrics-changed', keepClippyOnScreen);
  }
  log(`start${TEST ? ' (test)' : ''}${STUBS ? ' (stubs)' : ''}${hiddenForRun ? ' (hidden)' : ''}`);
  if (!TEST || LIVE) safely('brain.warm', () => brain.warm());
  if (process.env.CLIPPY_SCRIPT) runScript(process.env.CLIPPY_SCRIPT);
  return undefined;
}

function loadParts() {
  settings = new Settings(path.join(DATA, 'settings.json'));
  approvals = new Approvals();
  const file = STUBS ? './test/stubs/brain' : './lib/brain';
  let Brain;
  try {
    ({ Brain } = require(file));
  } catch (err) {
    throw new Error(`${file}.js did not load: ${errText(err)}`);
  }
  brain = new Brain({ settings, approvals, paths, log });
}

// ---------------------------------------------------------------------------------------------------------------
// Pages: the clippy:// scheme, no network, no permissions, nothing navigates anywhere

function serveUi() {
  const send = (status, type, body) => new Response(body, { status, headers: { 'content-type': type, 'cache-control': 'no-cache' } });
  protocol.handle('clippy', async (request) => {
    const file = uiFile(request.url, UI);
    if (!file) return send(404, 'text/plain', 'Not found');
    // The title bars' icon is not a file under ui: setup builds it into assets (it is Microsoft's artwork).
    if (file === path.join(UI, 'icon.css')) return send(200, mimeFor(file), iconCss(await fs.promises.readFile(TITLE_ICON, 'utf8').catch(() => '')));
    try {
      return send(200, mimeFor(file), await fs.promises.readFile(file));
    } catch {
      return send(404, 'text/plain', 'Not found');
    }
  });
}

/**
 * The pages load from clippy://ui (and data: images) only, and their Content-Security-Policy says so. This is the
 * same rule one level down, for anything Electron itself might try: every request that would leave the PC is
 * cancelled, and no page gets any permission (microphone, camera, location, notifications...).
 */
function noNetwork() {
  const ses = session.defaultSession;
  ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_details, done) => {
    blocked += 1;
    if (blocked <= 5) log('a page tried to reach the network: cancelled');
    done({ cancel: true });
  });
  ses.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', (ev) => ev.preventDefault());
}

function lockDown(wc) {
  wc.on('will-navigate', (ev) => ev.preventDefault());
  wc.on('will-redirect', (ev, url) => {
    if (!isOurPage(url)) ev.preventDefault();
  });
  wc.on('will-attach-webview', (ev) => ev.preventDefault());
  try {
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'); // no page here uses WebRTC; it could not get out if one did
  } catch {
    /* a web contents that is already going away */
  }
  wc.setWindowOpenHandler(({ url }) => {
    // No page ever opens inside Clippy. A web link clicked in the chat is shown in full first (askToOpen).
    if (!TEST && /^https?:\/\//i.test(url) && isOurPage(wc.getURL())) askToOpen(wc, url).catch((err) => log(`link: ${errText(err)}`));
    return { action: 'deny' };
  });
  wc.on('context-menu', (_e, p) => editMenu(wc, p));
}

/**
 * A web address as the browser will get it: the host in plain ASCII (a look-alike letter shows up as "xn--") and odd
 * characters escaped. '' for anything that is not an http or https address.
 */
function webAddress(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : '';
  } catch {
    return '';
  }
}

/** A long address for the question box: the start in full, and how much more there is. */
function shownAddress(url, max = 1200) {
  const s = String(url);
  return s.length > max ? `${s.slice(0, max)}\n\n(and ${s.length - max} more characters)` : s;
}

/**
 * A web link clicked in the chat. The words of a link can say one thing and its address another, and whatever is in
 * the address goes to that site, so the whole address is shown first. Only Open hands it to Windows, which opens the
 * default browser. Clippy himself never loads it.
 */
async function askToOpen(wc, url) {
  const address = webAddress(url);
  if (!address) return;
  const win = BrowserWindow.fromWebContents(wc);
  const options = {
    type: 'question',
    title: 'Clippy',
    message: 'Open this link in your browser?',
    detail: shownAddress(address),
    buttons: ['Open', 'Copy Link', 'Cancel'],
    defaultId: 2,
    cancelId: 2,
    noLink: true,
  };
  const r = alive(win) ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
  if (r.response === 0) await shell.openExternal(address);
  else if (r.response === 1) clipboard.writeText(address);
}

/** Cut, copy and paste for the chat and settings fields (the app has no menu bar to carry them). */
function editMenu(wc, p) {
  if (TEST) return;
  const win = BrowserWindow.fromWebContents(wc);
  if (!win || win === clippyWin) return; // Clippy has his own menu
  const items = [];
  if (p.isEditable) {
    items.push({ role: 'cut', enabled: p.editFlags.canCut }, { role: 'copy', enabled: p.editFlags.canCopy }, { role: 'paste', enabled: p.editFlags.canPaste }, { type: 'separator' }, { role: 'selectAll' });
  } else if (p.selectionText && p.selectionText.trim()) {
    items.push({ role: 'copy' });
  } else if (p.linkURL && /^https?:\/\//i.test(p.linkURL)) {
    items.push({ label: 'Copy Link', click: () => clipboard.writeText(p.linkURL) });
  }
  if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
}

function webPreferences(extra) {
  return {
    preload: path.join(ROOT, 'preload.js'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    spellcheck: false,
    webviewTag: false,
    navigateOnDragDrop: false,
    ...extra,
  };
}

/** Whether a page has finished its first load (scripts in tests wait on this). */
function loaded(win) {
  return new Promise((resolve) => {
    if (!alive(win)) return resolve(false);
    const wc = win.webContents;
    if (!wc.isLoading() && wc.getURL()) return resolve(true);
    const done = () => resolve(true);
    wc.once('did-finish-load', done);
    wc.once('did-fail-load', done);
    return undefined;
  });
}

/** A page that crashed comes back on its own (a few times), so Clippy does not just vanish. */
function reloadOnCrash(win, name) {
  let crashes = 0;
  win.webContents.on('render-process-gone', (_e, details) => {
    log(`${name} page gone: ${details.reason}`);
    if (quitting || details.reason === 'clean-exit' || ++crashes > 3) return;
    setTimeout(() => alive(win) && win.reload(), 1000);
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Clippy's window

function clippyPosition(saved) {
  if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    const area = screen.getDisplayMatching(keepRect(saved, CLIPPY_KEEP)).workArea;
    return clampKeep(saved, CLIPPY_KEEP, area);
  }
  return clippyStart(CLIPPY_SIZE, CLIPPY_KEEP, screen.getPrimaryDisplay().workArea);
}

function createClippy() {
  const pos = TEST ? OFF : clippyPosition(settings.get().position);
  clippyWin = new BrowserWindow({
    ...CLIPPY_SIZE,
    ...pos,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false, // clicking Clippy never takes the keyboard from the program being used
    title: 'Clippy',
    icon: ICON,
    webPreferences: webPreferences({ backgroundThrottling: false }),
  });
  clippyWin.setAlwaysOnTop(true, 'screen-saver');
  setClickThrough(true); // the page turns this off while the mouse is over Clippy
  clippyWin.once('ready-to-show', () => {
    if (alive(clippyWin) && !clippyHidden()) clippyWin.showInactive();
  });
  clippyWin.on('closed', () => {
    clippyWin = null;
  });
  reloadOnCrash(clippyWin, 'Clippy');
  clippyWin.loadURL('clippy://ui/overlay.html');
}

/**
 * Clicks pass through Clippy's window except over him. forward:true (so the page still sees the mouse move and can
 * turn it off) installs a system-wide mouse hook: never in a test.
 */
function setClickThrough(on) {
  if (!alive(clippyWin)) return;
  if (TEST) clippyWin.setIgnoreMouseEvents(!!on);
  else clippyWin.setIgnoreMouseEvents(!!on, { forward: true });
}

function showClippy() {
  hiddenForRun = false;
  if (settings.get().hidden) settings.set({ hidden: false });
  else {
    if (alive(clippyWin)) clippyWin.showInactive();
    pushState();
    updateTrayMenu();
  }
}

function applyHidden(hidden) {
  if (!alive(clippyWin)) return;
  if (hidden) {
    dragEnd(false);
    clippyWin.hide();
  } else {
    clippyWin.showInactive();
  }
}

function keepClippyOnScreen() {
  if (TEST || !alive(clippyWin) || drag) return;
  const b = clippyWin.getBounds();
  const p = clampKeep(b, CLIPPY_KEEP, screen.getDisplayMatching(keepRect(b, CLIPPY_KEEP)).workArea);
  if (p.x !== b.x || p.y !== b.y) clippyWin.setBounds({ ...p, ...CLIPPY_SIZE });
}

// Dragging: the page says when the button goes down and up; in between the window follows the cursor. Main does the
// moving because a page in a non-focusable, click-through window cannot drag itself smoothly.
function dragStart() {
  if (TEST || !alive(clippyWin)) return; // a test must never move a window onto the screen
  dragEnd(false);
  const p = screen.getCursorScreenPoint();
  const b = clippyWin.getBounds();
  drag = { dx: p.x - b.x, dy: p.y - b.y, from: { x: b.x, y: b.y }, until: Date.now() + 120_000, timer: setInterval(dragStep, 16) };
}

function dragStep() {
  if (!drag || !alive(clippyWin) || Date.now() > drag.until) return dragEnd(); // a lost mouse-up never leaves him stuck to the cursor
  const p = screen.getCursorScreenPoint();
  // Only he and his bar have to stay on the screen: the see-through rest of his window may hang off an edge.
  const next = clampKeep({ x: p.x - drag.dx, y: p.y - drag.dy }, CLIPPY_KEEP, screen.getDisplayNearestPoint(p).workArea);
  const b = clippyWin.getBounds();
  if (b.x !== next.x || b.y !== next.y) clippyWin.setBounds({ ...next, ...CLIPPY_SIZE }); // setBounds keeps the size across monitors with different scaling
  return undefined;
}

function dragEnd(save = true) {
  if (!drag) return;
  const { from } = drag;
  clearInterval(drag.timer);
  drag = null;
  if (!save || !alive(clippyWin)) return;
  const b = clippyWin.getBounds();
  if (b.x !== from.x || b.y !== from.y) settings.set({ position: { x: b.x, y: b.y } }); // a plain click moved nothing
}

function buildMenu(items) {
  try {
    return Menu.buildFromTemplate(items);
  } catch {
    // A saved hotkey Electron cannot show: the same menu without the shortcut text.
    return Menu.buildFromTemplate(items.map(({ accelerator, registerAccelerator, ...rest }) => rest));
  }
}

function clippyMenu() {
  const s = settings.get();
  return buildMenu([
    { label: 'Open Chat', accelerator: s.hotkeys.chat || undefined, registerAccelerator: false, click: () => openChat() },
    { label: 'Stop', click: () => stopAll() },
    { type: 'separator' },
    { label: 'Settings...', click: () => openSettings() },
    { label: 'Hide Clippy', click: () => settings.set({ hidden: true }) },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]);
}

// ---------------------------------------------------------------------------------------------------------------
// The chat window and the settings dialog

function workAreas() {
  return screen.getAllDisplays().map((d) => d.workArea);
}

function chatBounds() {
  const saved = restoreBounds(settings.get().chatBounds, workAreas(), { width: 360, height: 420 });
  if (saved) return saved;
  // Beside him (not beside his whole window, which is mostly see-through and may hang off the screen).
  if (alive(clippyWin) && clippyWin.isVisible()) {
    const anchor = keepRect(clippyWin.getBounds(), CLIPPY_KEEP);
    return besideAnchor(anchor, CHAT_SIZE, screen.getDisplayMatching(anchor).workArea);
  }
  const area = screen.getPrimaryDisplay().workArea;
  return besideAnchor(keepRect(clippyStart(CLIPPY_SIZE, CLIPPY_KEEP, area), CLIPPY_KEEP), CHAT_SIZE, area);
}

function createChat() {
  chatShown = false;
  chatWin = new BrowserWindow({
    ...(TEST ? { ...OFF, ...CHAT_SIZE } : chatBounds()),
    minWidth: 360,
    minHeight: 420,
    show: false,
    frame: false,
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: TEST,
    focusable: !TEST,
    title: 'Clippy',
    icon: ICON,
    backgroundColor: '#ECE9D8',
    webPreferences: webPreferences(),
  });
  chatWin.once('ready-to-show', () => {
    chatShown = true;
  });
  // Closing only hides it: the page keeps the conversation and keeps getting events.
  chatWin.on('close', (ev) => {
    if (quitting) return;
    ev.preventDefault();
    chatWin.hide();
  });
  chatWin.on('closed', () => {
    chatWin = null;
  });
  chatWin.on('show', pushState);
  chatWin.on('hide', pushState);
  if (!TEST) {
    let timer = null;
    const save = () => {
      clearTimeout(timer);
      timer = setTimeout(() => alive(chatWin) && settings.set({ chatBounds: chatWin.getNormalBounds() }), 600);
    };
    chatWin.on('moved', save);
    chatWin.on('resized', save);
  }
  reloadOnCrash(chatWin, 'chat');
  chatWin.loadURL('clippy://ui/chat.html');
}

/** Opens the chat. inactive: shown without taking focus (a question while Clippy is hidden). */
function openChat({ inactive = false } = {}) {
  if (!alive(chatWin)) createChat();
  const win = chatWin;
  const show = () => {
    if (!alive(win)) return;
    if (TEST || inactive) {
      if (!win.isVisible()) win.showInactive();
      if (inactive && !TEST) win.flashFrame(true);
    } else {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  };
  if (chatShown) show();
  else win.once('ready-to-show', show);
  return true;
}

function toggleChat() {
  if (alive(chatWin) && chatWin.isVisible() && !chatWin.isMinimized() && (TEST || chatWin.isFocused())) {
    chatWin.hide();
    return false;
  }
  return openChat();
}

function openSettings() {
  if (alive(settingsWin)) {
    if (TEST) settingsWin.showInactive();
    else {
      settingsWin.show();
      settingsWin.focus();
    }
    return true;
  }
  let bounds = { ...OFF, ...SETTINGS_SIZE };
  if (!TEST) {
    const near = alive(chatWin) && chatWin.isVisible() ? chatWin.getBounds() : alive(clippyWin) ? keepRect(clippyWin.getBounds(), CLIPPY_KEEP) : null;
    const area = near ? screen.getDisplayMatching(near).workArea : screen.getPrimaryDisplay().workArea;
    bounds = centerIn(SETTINGS_SIZE, area);
  }
  settingsWin = new BrowserWindow({
    ...bounds,
    show: false,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: TEST,
    focusable: !TEST,
    title: 'Clippy Settings',
    icon: ICON,
    backgroundColor: '#ECE9D8',
    webPreferences: webPreferences(),
  });
  const win = settingsWin;
  win.once('ready-to-show', () => {
    if (!alive(win)) return;
    if (TEST) win.showInactive();
    else {
      win.show();
      win.focus();
    }
  });
  win.on('closed', () => {
    if (settingsWin === win) settingsWin = null;
    if (hotkeysPaused) pauseHotkeys(false); // closed while the hotkey box was waiting for keys
  });
  win.loadURL('clippy://ui/settings.html');
  return true;
}

function windowOf(ev) {
  const win = BrowserWindow.fromWebContents(ev.sender);
  return win && win !== clippyWin ? win : null;
}

/**
 * The settings dialog's Browse button: Windows' own folder picker, opened here in main. The page never names a
 * folder itself. In test mode no dialog ever opens: the "pick" is what the test script set (windows.pickFolder).
 */
async function chooseWorkFolder(parent) {
  let picked = null;
  if (TEST) {
    picked = testPick;
    testPick = null;
  } else {
    const options = { title: 'The folder Clippy works in', defaultPath: workInfo().folder, buttonLabel: 'Use This Folder', properties: ['openDirectory', 'createDirectory'] };
    const r = alive(parent) ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    picked = r.canceled || !r.filePaths.length ? null : r.filePaths[0];
  }
  if (!picked) return { ok: false, cancelled: true };
  const folder = cleanFolder(picked);
  let isDir = false;
  try {
    isDir = !!folder && fs.statSync(folder).isDirectory();
  } catch {
    /* not there */
  }
  if (!isDir) return { ok: false, error: 'That is not a folder Clippy can work in.' };
  settings.set({ workFolder: folder });
  return { ok: true, folder };
}

// ---------------------------------------------------------------------------------------------------------------
// Tray, hotkey, start with Windows

function createTray() {
  try {
    tray = new Tray(nativeImage.createFromPath(ICON));
    tray.setToolTip('Clippy');
    // A click on the tray icon brings Clippy out when he is put away; when he is out, it opens or closes the chat.
    tray.on('click', () => (clippyHidden() ? showClippy() : toggleChat()));
    updateTrayMenu();
  } catch (err) {
    tray = null;
    log(`tray failed: ${errText(err)}`);
  }
}

function trayMenu() {
  const s = settings.get();
  const hidden = clippyHidden();
  return buildMenu([
    { label: 'Open Chat', accelerator: s.hotkeys.chat || undefined, registerAccelerator: false, click: () => openChat() },
    { label: hidden ? 'Show Clippy' : 'Hide Clippy', click: () => (clippyHidden() ? showClippy() : settings.set({ hidden: true })) },
    { label: 'Settings...', click: () => openSettings() },
    { type: 'separator' },
    { label: 'Start with Windows', type: 'checkbox', checked: s.startWithWindows, click: (item) => settings.set({ startWithWindows: item.checked }) },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]);
}

function updateTrayMenu() {
  if (tray) tray.setContextMenu(trayMenu());
}

function statusWord() {
  if (approvals && approvals.pending().length) return 'waiting for your OK';
  if (brainStatus().busy) return 'working';
  return 'ready';
}

function updateTrayTip() {
  if (tray) tray.setToolTip(`Clippy - ${statusWord()}`.slice(0, 127)); // Windows cuts tooltips at 127
}

function bindHotkey(acc, fn) {
  if (!acc) return null;
  try {
    const ok = globalShortcut.register(acc, fn);
    if (!ok) log(`hotkey ${acc} is taken by another program`);
    return ok;
  } catch {
    log(`hotkey ${acc} is not one Windows understands`);
    return false;
  }
}

function registerHotkeys() {
  if (TEST) return;
  globalShortcut.unregisterAll();
  hotkeyState = { chat: hotkeysPaused ? null : bindHotkey(settings.get().hotkeys.chat, () => toggleChat()) };
  pushState();
}

/** While the settings dialog records a new hotkey, the old one must not fire (or the keys never reach the box). */
function pauseHotkeys(on) {
  hotkeysPaused = !!on;
  registerHotkeys();
  return hotkeysPaused;
}

function applyLoginItem() {
  if (TEST) return;
  try {
    app.setLoginItemSettings({ openAtLogin: settings.get().startWithWindows, path: process.execPath, args: LOGIN_ARGS });
  } catch (err) {
    log(`start with Windows failed: ${errText(err)}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Events: brain, approvals and settings out to the windows

/** An event for the windows (all three, or the targets), numbered once so all agree on seq. */
function broadcast(ev, targets) {
  const msg = { ...ev, seq: ++seq };
  for (const w of targets || [clippyWin, chatWin, settingsWin]) {
    if (!alive(w)) continue;
    try {
      w.webContents.send('clippy:event', msg);
    } catch (err) {
      log(`event ${ev.type} not sent: ${errText(err)}`);
    }
  }
}

function snapshot() {
  return {
    brain: brainStatus(),
    pending: approvals.pending(),
    hidden: clippyHidden(),
    chatOpen: alive(chatWin) && chatWin.isVisible(),
    settings: settings.get(),
    work: workInfo(),
    history: history.list(),
    hotkeys: { ...hotkeyState },
    epoch,
    seq,
  };
}

/** A fresh snapshot for the windows, at most every 30 ms however many things change at once. */
function pushState() {
  if (stateTimer) return;
  stateTimer = setTimeout(() => {
    stateTimer = null;
    if (!settings) return;
    broadcast({ type: 'state', state: snapshot() });
    updateTrayTip();
  }, 30);
}

/** A plain line for the chat log and, for a moment, Clippy's balloon. */
function note(text) {
  history.add({ who: 'activity', text, kind: 'note', done: true });
  broadcast({ type: 'note', text });
  pushState();
}

function onBrainEvent(ev) {
  if (!ev || typeof ev !== 'object' || typeof ev.type !== 'string') return;
  history.apply(ev);
  broadcast(ev);
  if (ev.type === 'done') {
    const how = ev.ok ? 'ok' : ev.stopped ? 'stopped' : `failed (${String(ev.error || '').slice(0, 160)})`;
    log(`turn ${ev.turn} ${how} ${Math.round(ev.ms || 0)} ms${ev.costUsd ? ` $${Number(ev.costUsd).toFixed(4)}` : ''}`);
  } else if (ev.type === 'status') {
    updateTrayTip();
  }
}

function onAsk(ask) {
  asks.set(ask.id, ask);
  broadcast({ type: 'ask', ask }); // Clippy's balloon and the chat both show it; the first answer wins
  if (clippyHidden()) openChat({ inactive: true }); // his balloon is put away: the chat shows the question
  updateTrayTip();
  log(`approval asked (${ask.kind})`);
}

function onAsked(closed) {
  const ask = asks.get(closed.id);
  asks.delete(closed.id);
  broadcast({ type: 'asked', id: closed.id, answer: closed.answer, approved: closed.approved });
  if (ask) {
    const button = ask.buttons.find((b) => b.id === closed.answer);
    const said = button ? `you chose ${button.label}` : closed.answer === 'timeout' ? 'no answer in time' : 'cancelled';
    history.add({ who: 'activity', text: `${ask.title} (${said})`, kind: 'ask', done: true });
  }
  updateTrayTip();
  log(`approval ${closed.approved ? 'given' : `not given (${closed.answer})`}${closed.by ? ` in the ${closed.by} window` : ''}`);
}

function onSettings(next, prev) {
  broadcast({ type: 'settings', settings: next });
  if (next.hidden !== prev.hidden) {
    if (!next.hidden) hiddenForRun = false; // shown on purpose: --hidden no longer holds him back
    applyHidden(next.hidden);
  }
  if (next.workFolder !== prev.workFolder) note(`Clippy now works in ${workInfo().folder}. A new conversation starts there.`);
  if (!TEST) {
    if (JSON.stringify(next.hotkeys) !== JSON.stringify(prev.hotkeys)) registerHotkeys();
    if (next.startWithWindows !== prev.startWithWindows) applyLoginItem();
  }
  pushState();
  updateTrayMenu();
}

function stopAll() {
  safely('brain.stop', () => brain.stop());
  approvals.cancelAll(); // a question about work that was just stopped means nothing now
}

function newChat() {
  safely('brain.reset', () => brain.reset());
  approvals.cancelAll();
  history.clear();
  epoch += 1;
  pushState();
}

function cleanText(text) {
  return String(text == null ? '' : text).replace(/\r\n?/g, '\n').trim().slice(0, 20_000);
}

// What a page may ask, one function per DOOR entry. c = { ev, from: 'clippy' | 'chat' | 'settings' }. Arguments come
// from a page: each function checks its own.
const methods = {
  say(_c, text) {
    const t = cleanText(text);
    return t ? brain.say(t) : null;
  },
  stop() {
    stopAll();
    return true;
  },
  newChat() {
    newChat();
    return true;
  },
  answer: (c, id, buttonId) => approvals.answer(String(id), String(buttonId), c.from),
  settings: () => ({ settings: settings.get(), models: { claude: CLAUDE_MODELS, efforts: EFFORTS }, work: workInfo() }),
  setSettings: (_c, patch) => settings.set(cleanPatch(patch)),
  state: () => snapshot(),
  toggleChat: () => toggleChat(),
  openChat: () => openChat(),
  openSettings: () => openSettings(),
  hide() {
    settings.set({ hidden: true });
    return true;
  },
  quit() {
    app.quit();
    return true;
  },
  dragStart: () => dragStart(),
  dragEnd: () => dragEnd(),
  clickThrough: (_c, value) => setClickThrough(!!value),
  menu() {
    if (!TEST) clippyMenu().popup({ window: clippyWin }); // a menu at the cursor would show on the real screen in a test
  },
  minimize(c) {
    const win = windowOf(c.ev);
    if (win && win.isMinimizable()) win.minimize();
    return true;
  },
  close(c) {
    const win = windowOf(c.ev);
    if (win) win.close(); // the chat only hides (its 'close' handler), the settings dialog really closes
    return true;
  },
  pauseHotkeys: (_c, value) => pauseHotkeys(!!value),
  chooseWorkFolder: (c) => chooseWorkFolder(windowOf(c.ev)),
};

function wire() {
  brain.on('event', onBrainEvent);
  approvals.on('ask', onAsk);
  approvals.on('closed', onAsked);
  settings.on('change', onSettings);

  // Only our own pages may use the door; some calls also check which window is asking.
  const fromUs = (ev) => {
    try {
      return !!(ev.senderFrame && isOurPage(ev.senderFrame.url));
    } catch {
      return false; // the frame is already gone
    }
  };
  const windowName = (ev) => {
    if (alive(clippyWin) && ev.sender === clippyWin.webContents) return 'clippy';
    if (alive(settingsWin) && ev.sender === settingsWin.webContents) return 'settings';
    return 'chat';
  };
  for (const [name, d] of Object.entries(DOOR)) {
    const fn = methods[name];
    const allowed = (ev) => fromUs(ev) && (!d.from || d.from === windowName(ev));
    if (d.send) {
      ipcMain.on(d.ipc, (ev, ...args) => {
        if (!allowed(ev)) return;
        Promise.resolve()
          .then(() => fn({ ev, from: windowName(ev) }, ...args))
          .catch((err) => log(`${name} failed: ${errText(err)}`));
      });
    } else {
      ipcMain.handle(d.ipc, (ev, ...args) => (allowed(ev) ? fn({ ev, from: windowName(ev) }, ...args) : undefined));
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Quitting, and the test script

function shutdown() {
  if (shuttingDown) return shuttingDown;
  shuttingDown = (async () => {
    dragEnd(false);
    if (!TEST) safely('hotkeys', () => globalShortcut.unregisterAll());
    if (approvals) approvals.cancelAll();
    const closing = brain ? Promise.resolve(safely('brain.close', () => brain.close())) : Promise.resolve();
    await Promise.race([closing, sleep(3000)]);
    if (tray) {
      tray.destroy();
      tray = null;
    }
    log('quit');
  })();
  return shuttingDown;
}

async function shot(win, name) {
  const dir = path.join(DATA, 'shots');
  fs.mkdirSync(dir, { recursive: true });
  // Two frames, so what was just changed is painted before the capture.
  await win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))', true).catch(() => {});
  const img = await win.webContents.capturePage();
  const file = path.join(dir, `${String(name).replace(/[^\w.-]+/g, '_')}.png`);
  fs.writeFileSync(file, img.toPNG());
  return file;
}

// What a test script (CLIPPY_SCRIPT) gets besides the parts themselves.
const windows = {
  get clippy() {
    return alive(clippyWin) ? clippyWin : null;
  },
  get chat() {
    return alive(chatWin) ? chatWin : null;
  },
  get settings() {
    return alive(settingsWin) ? settingsWin : null;
  },
  async openChat() {
    openChat();
    await loaded(chatWin);
    for (let i = 0; i < 100 && alive(chatWin) && !chatWin.isVisible(); i++) await sleep(20);
    return chatWin;
  },
  async openSettings() {
    openSettings();
    await loaded(settingsWin);
    for (let i = 0; i < 100 && alive(settingsWin) && !settingsWin.isVisible(); i++) await sleep(20);
    return settingsWin;
  },
  toggleChat: () => toggleChat(),
  // The right-click and tray menus as they would show (built, never popped up in a test).
  menus: () => {
    const read = (menu) =>
      menu.items
        .filter((i) => i.visible !== false)
        .map((i) => (i.type === 'separator' ? '-' : `${i.label}${i.type === 'checkbox' ? (i.checked ? ' [x]' : ' [ ]') : ''}`));
    return { clippy: read(clippyMenu()), tray: read(trayMenu()) };
  },
  loaded,
  history: () => history.list(),
  state: () => snapshot(),
  // The folder the settings dialog's next Browse "picks" (test mode never opens the real dialog); null: cancelled.
  pickFolder: (folder) => {
    testPick = folder == null ? null : String(folder);
  },
  secondLaunch: (argv) => onSecondLaunch(launchArgs(argv)),
  blocked: () => blocked,
  loginArgs: LOGIN_ARGS,
};

async function runScript(file) {
  let code = 0;
  try {
    await loaded(clippyWin);
    const fn = require(path.resolve(ROOT, file));
    await fn({ app, windows, brain, approvals, settings, shot });
  } catch (err) {
    process.stderr.write(`[script] ${(err && err.stack) || err}\n`);
    code = 1;
  }
  quitting = true;
  await shutdown();
  shutdownDone = true;
  app.exit(code);
}

if (IN_ELECTRON) start();

module.exports = {
  uiFile,
  isOurPage,
  mimeFor,
  iconCss,
  missingFiles,
  clampToArea,
  clampKeep,
  keepRect,
  clippyStart,
  CLIPPY_SIZE,
  CLIPPY_KEEP,
  besideAnchor,
  centerIn,
  restoreBounds,
  History,
  cleanPatch,
  SETTABLE,
  validAccelerator,
  accelLabel,
  logLine,
  DOOR,
  runOptions,
  launchArgs,
  ARTWORK,
  SETUP_HINT,
  webAddress,
  shownAddress,
};
