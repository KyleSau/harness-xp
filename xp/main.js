// Harness XP: an agent harness inside a Windows XP style desktop.
//
// The window loads the built desktop page (desktop\build). Everything that touches the PC lives here in the main
// process and is offered to the page through preload.js: tasks run on Claude Code, your Claude Code sessions, the
// desktop's own files, and what the machine is doing (memory, drives, the graphics card, running programs).
//
// This app opens no network connection, and its page cannot (see "offline" below). The one program it starts that
// talks to the network is Claude Code, on whatever sign-in Claude Code has on this PC.
//
//   HARNESS_XP_HIDDEN=1         park the window off-screen, never focus it, and keep everything in data-test
//                               (so it can run beside the real one)
//   HARNESS_XP_BUILD=name       load desktop\<name> instead of desktop\build
//   HARNESS_XP_SCRIPT=file.js   after the desktop loads, run this module's export with { win, app, registry, ... }
'use strict';

const { app, BrowserWindow, ipcMain, session, shell, dialog } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL, fileURLToPath } = require('node:url');

const { findClaude, warmClaudeHelp, PERMISSION_MODES } = require('./mux/engines');
const { Agents, listProcesses, endProcess } = require('./mux/agents');
const { listModels, defaultLanes } = require('./mux/models');
const { runTask, listTasks, readTask } = require('./mux/tasks');
const { loadRegistry, publicApp } = require('./mux/registry');
const { Sessions } = require('./mux/sessions');
const { Usage } = require('./mux/usage');
const { sysinfo, gpus } = require('./mux/sysinfo');
const { Files } = require('./mux/files');
const { scan, running, biggest, endProgram } = require('./mux/programs');
const { adoptBuild } = require('./mux/build');

const ROOT = __dirname;
const HIDDEN = process.env.HARNESS_XP_HIDDEN === '1';
const DATA = path.join(ROOT, HIDDEN ? 'data-test' : 'data');
const BUILD = path.join(ROOT, 'desktop', process.env.HARNESS_XP_BUILD || 'build');
const CLIPPY = path.join(ROOT, '..', 'clippy');
// The window's icon is the Windows XP flag once setup has built it from the desktop's source (the flag is
// Microsoft's, so it is made on each PC and not kept in the repository). Until then it is the app's own plain icon.
const FLAG_ICON = path.join(ROOT, 'desktop', 'app-icon', 'icon.ico');
const ICON = fs.existsSync(FLAG_ICON) ? FLAG_ICON : path.join(ROOT, 'icon.ico'); // both from tools\make-icon.js
const APP_ID = 'HarnessXP.Desktop'; // its own taskbar group (Clippy runs on the same electron.exe and has his own)

app.setPath('userData', path.join(DATA, 'electron'));
app.setAppUserModelId(APP_ID);
// Colours as authored: on an HDR or wide-gamut display Chromium otherwise shows this page brighter and washed out.
app.commandLine.appendSwitch('force-color-profile', 'srgb');
if (HIDDEN) {
  // An off-screen window still has to paint for screenshots.
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
}

// ------------------------------------------------------------------ offline

// The desktop is a page on disk and has no use for the network, so the browser inside this app is cut off from it:
// no name resolves, nothing Chromium does in the background goes out, and every request that is not a file of the
// built desktop is cancelled before it starts (goOffline, below). test\offline.js checks this from inside the page.
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-domain-reliability');
app.commandLine.appendSwitch('no-pings');

const under = (file, dir) => {
  const f = path.resolve(file).toLowerCase();
  const d = path.resolve(dir).toLowerCase();
  return f === d || f.startsWith(d + path.sep);
};

/** A picture of your own for the desktop: data\wallpaper.jpg, .jpeg or .png. Without one the desktop is plain blue. */
function wallpaperFile() {
  for (const name of ['wallpaper.jpg', 'wallpaper.jpeg', 'wallpaper.png']) {
    const p = path.join(DATA, name);
    if (fs.existsSync(p)) return p;
  }
  return '';
}

function localRequest(url) {
  if (/^(devtools|data|blob|about):/i.test(url)) return true;
  if (!/^file:/i.test(url)) return false;
  try {
    const file = fileURLToPath(url);
    const wall = wallpaperFile();
    return under(file, BUILD) || (!!wall && path.resolve(file).toLowerCase() === wall.toLowerCase());
  } catch {
    return false;
  }
}

function goOffline(ses) {
  ses.webRequest.onBeforeRequest((details, done) => done({ cancel: !localRequest(details.url) }));
  // The page asks for nothing: no microphone, camera, location, notifications or anything else.
  ses.setPermissionRequestHandler((_wc, _permission, done) => done(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', (ev) => ev.preventDefault());
}

app.on('web-contents-created', (_e, wc) => {
  wc.on('will-attach-webview', (ev) => ev.preventDefault()); // no page inside the page
});

// ------------------------------------------------------------------ what this copy is set up with

const vars = { DESKTOP: path.join(os.homedir(), 'Desktop'), DOCUMENTS: path.join(os.homedir(), 'Documents'), HOME: os.homedir(), XP: ROOT };
const registry = loadRegistry(path.join(ROOT, 'apps.json'), vars);
const paths = {
  claude: registry.claudePath || findClaude(),
  permissionMode: PERMISSION_MODES.includes(registry.permissionMode) ? registry.permissionMode : 'auto',
  mcp: registry.mcpServers,
  disallowed: registry.disallowedTools,
  models: registry.models,
};
const files = new Files(path.join(DATA, 'desktop'), path.join(DATA, 'recycle'));
const usage = new Usage({ claudePath: paths.claude, cwd: DATA, permissionMode: paths.permissionMode, mcp: paths.mcp });

let win = null;
const tasks = new Map(); // id -> AbortController

const send = (channel, payload) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};
const getModels = () => listModels(paths);

// Everything running is recorded here as its events pass through, for Task Manager.
const agents = new Agents();
const taskEvent = (ev) => {
  agents.note(ev);
  send('task:event', ev);
};

// ------------------------------------------------------------------ folders a task may work in

// A task works in a folder you picked with Browse (remembered in data\folders.json, newest first) or in one on the
// XP desktop. The page cannot name any other folder.
const FOLDERS = path.join(DATA, 'folders.json');
function readFolders() {
  try {
    const j = JSON.parse(fs.readFileSync(FOLDERS, 'utf8'));
    return (Array.isArray(j) ? j : []).filter((d) => typeof d === 'string' && d.trim()).slice(0, 12);
  } catch {
    return [];
  }
}
function rememberFolder(dir) {
  const want = path.resolve(dir);
  const list = [want, ...readFolders().filter((d) => path.resolve(d).toLowerCase() !== want.toLowerCase())].slice(0, 12);
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(FOLDERS, JSON.stringify(list, null, 1));
  return want;
}
function allowedFolder(dir) {
  if (!dir) return true;
  const want = path.resolve(dir).toLowerCase();
  return under(want, files.root) || readFolders().some((d) => path.resolve(d).toLowerCase() === want);
}

// ------------------------------------------------------------------ tasks

const newId = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const oneOf = (v, list, d) => (list.includes(v) ? v : d);

async function launch(spec) {
  const ctl = new AbortController();
  tasks.set(spec.id, ctl);
  taskEvent({ taskId: spec.id, type: 'begin', mode: spec.mode, prompt: spec.title || spec.prompt, thread: spec.thread || spec.id });
  runTask(spec, { paths, models: getModels(), dataDir: DATA, signal: ctl.signal, emit: taskEvent })
    .catch((err) => taskEvent({ taskId: spec.id, type: 'done', id: spec.id, ok: false, error: String(err.message || err), legs: [] }))
    .finally(() => tasks.delete(spec.id));
  return { id: spec.id };
}

function cleanLanes(lanes) {
  const out = {};
  for (const k of ['fast', 'balanced', 'frontier', 'critic', 'planner']) if (lanes && typeof lanes[k] === 'string') out[k] = lanes[k];
  return out;
}

ipcMain.handle('task:start', async (_e, spec) => {
  if (!spec || typeof spec.prompt !== 'string' || !spec.prompt.trim()) return { error: 'Type what the task should do.' };
  const mode = oneOf(spec.mode, ['plan', 'routed', 'single', 'multi'], null);
  if (!mode) return { error: 'Unknown way to run the task.' };
  // A follow-up continues an earlier task: same folder, the conversation so far, and its Claude Code session.
  const prev = spec.after ? readTask(DATA, spec.after) : null;
  const cwd = prev ? prev.spec.cwd : spec.cwd || '';
  if (!prev && !allowedFolder(cwd)) return { error: 'Pick that folder with Browse first.' };
  if (cwd && !fs.existsSync(cwd)) return { error: `The folder ${cwd} was not found.` };
  return launch({
    id: newId(),
    thread: prev ? prev.thread || prev.id : undefined,
    prompt: spec.prompt,
    mode,
    kind: mode,
    cwd,
    objective: oneOf(spec.objective, ['fast', 'balanced', 'quality'], 'balanced'),
    pattern: oneOf(spec.pattern, ['auto', 'single', 'cascade', 'critique'], 'auto'),
    difficulty: oneOf(spec.difficulty, ['trivial', 'easy', 'medium', 'hard'], undefined),
    lanes: cleanLanes(spec.lanes),
    model: spec.model || null,
    effort: typeof spec.effort === 'string' && /^[a-z]{2,12}$/.test(spec.effort) ? spec.effort : undefined, // checked against the model's own levels in tasks.js
    tools: oneOf(spec.tools, ['all', 'read', 'none'], 'read'),
    models: Array.isArray(spec.models) ? spec.models.slice(0, 6) : [],
    merge: spec.merge || null,
    critic: spec.critic || null,
    history: prev ? [...(prev.history || []), { prompt: prev.prompt, result: prev.result }] : [],
    resume: prev && prev.session ? prev.session : undefined,
  });
});

/** Build, audit or revise the plan an earlier "plan" task made. All three keep that task's id and record. */
function onPlan(channel, make) {
  ipcMain.handle(channel, async (_e, arg) => {
    const id = arg && arg.id;
    const prev = readTask(DATA, id);
    if (!prev || !prev.plan) return { error: 'That plan was not found.' };
    if (tasks.has(id)) return { error: 'That task is already running.' };
    return launch({
      id,
      thread: prev.thread,
      prompt: prev.prompt,
      cwd: prev.spec.cwd,
      objective: prev.spec.objective,
      lanes: prev.spec.lanes,
      plan: prev.plan,
      audit: prev.audit,
      nodes: prev.nodes,
      record: prev,
      ...make(arg, prev),
    });
  });
}
onPlan('task:build', (arg) => ({ mode: 'build', parallel: Math.max(1, Math.min(Number(arg.parallel) || 3, 6)) }));
onPlan('task:audit', () => ({ mode: 'audit' }));
onPlan('task:revise', (arg, prev) => ({ mode: 'plan', nodes: undefined, audit: undefined, revise: { plan: prev.plan, feedback: String(arg.feedback || '').slice(0, 8000) } }));

ipcMain.handle('task:cancel', (_e, id) => {
  const ctl = tasks.get(id);
  if (ctl) ctl.abort();
  return !!ctl;
});
ipcMain.handle('task:list', () => listTasks(DATA).map((t) => ({ ...t, running: tasks.has(t.id) })));
ipcMain.handle('task:read', (_e, id) => readTask(DATA, id));

// ------------------------------------------------------------------ what else the page may ask for

ipcMain.on('registry', (ev) => {
  const wall = wallpaperFile();
  ev.returnValue = {
    user: registry.user || os.userInfo().username,
    apps: registry.apps.map(publicApp),
    hidden: HIDDEN,
    wallpaper: wall ? pathToFileURL(wall).href : '',
  };
});

ipcMain.handle('models:list', () => getModels());
ipcMain.handle('models:lanes', () => defaultLanes(getModels()));
ipcMain.handle('engines:info', () => ({
  claude: { path: paths.claude, found: !!paths.claude && fs.existsSync(paths.claude) },
  permissionMode: paths.permissionMode,
  mcpServers: paths.mcp,
  disallowedTools: paths.disallowed,
}));

ipcMain.handle('sys:info', async () => ({ ...(await sysinfo()), agents: agents.count(), tasks: agents.tasks.size }));

// Task Manager: what the harness is running, and the Claude Code processes alive on this PC whoever started them.
let listed = new Set(); // pids shown in the last listing: the only ones that may be ended
setInterval(() => agents.sample(), 1000).unref();
ipcMain.handle('agents:list', async (_e, withProcesses) => {
  const processes = withProcesses ? await listProcesses(agents.pids()) : [];
  if (withProcesses) listed = new Set(processes.map((p) => p.pid));
  return { tasks: agents.snapshot(), processes, history: agents.history.map((h) => h.agents), self: process.pid };
});
ipcMain.handle('agents:end', async (_e, what) => {
  if (what && what.kind === 'task') {
    const id = String(what.id);
    if (id.startsWith('reply:')) {
      const [project, sid] = id.slice(6).split('/');
      return { ok: sessions.stop(project, sid) };
    }
    const ctl = tasks.get(id);
    if (ctl) ctl.abort();
    return { ok: !!ctl };
  }
  if (what && what.kind === 'process') {
    const pid = Number(what.pid);
    if (!listed.has(pid) || pid === process.pid) return { ok: false, error: 'That process is not in the list any more.' };
    return { ok: await endProcess(pid) };
  }
  return { ok: false };
});

// Task Manager, Applications: what is running out of your project folders, and what holds the most memory on the
// PC. The folders watched are the ones in apps.json ("projectRoots", folders that hold projects) and every folder a
// task has worked in. Only what the last listing showed can be ended.
let programs = { at: 0, others: [], top: [], failed: false, gpu: null, memory: null, roots: [] };
let scanning = null;
function watched() {
  const driveRoot = (d) => path.parse(d).root.toLowerCase() === d.toLowerCase();
  const bases = [...new Set(registry.projectRoots.map((r) => path.resolve(r)))].filter((r) => fs.existsSync(r) && !driveRoot(r));
  const folders = readFolders().map((d) => path.resolve(d)).filter((d) => fs.existsSync(d) && !driveRoot(d));
  return { bases, folders };
}
function listPrograms() {
  if (scanning) return scanning;
  scanning = (async () => {
    const [s, cards] = await Promise.all([scan(), gpus()]);
    const totalGpuMb = cards[0] ? cards[0].totalMb : 0;
    const { bases, folders } = watched();
    programs = {
      at: Date.now(),
      others: running(s, { bases, folders, totalGpuMb }),
      top: biggest(s, { limit: 12, totalGpuMb }),
      failed: s.failed,
      gpu: cards[0] ? { usedMb: cards[0].usedMb, totalMb: cards[0].totalMb } : null,
      memory: { used: os.totalmem() - os.freemem(), total: os.totalmem() },
      roots: [...bases, ...folders],
    };
    return programs;
  })().finally(() => {
    scanning = null;
  });
  return scanning;
}
const programsView = (p) => ({
  at: p.at,
  failed: p.failed,
  gpu: p.gpu,
  memory: p.memory,
  roots: p.roots,
  others: p.others.map((r) => ({ key: r.key, folder: r.folder, what: r.what, count: r.count, by: r.by, memMb: r.memMb, gpuMb: r.gpuMb, ms: r.ms, ports: r.ports })),
  top: p.top,
});
ipcMain.handle('programs:list', async () => programsView(await listPrograms()));
ipcMain.handle('programs:end', async (_e, what) => {
  if (!what || what.kind !== 'other') return { ok: false };
  if (Date.now() - programs.at > 20_000) await listPrograms(); // process numbers get reused; act on a fresh list
  const row = programs.others.find((r) => r.key === String(what.key));
  if (!row) return { ok: false, error: 'That is not running any more.' };
  return endProgram(row);
});

// Where the Claude plan stands, from Claude Code's own /usage report. On a subscription sign-in it makes no model
// call. On a sign-in without that report, the first read finds that out and is not repeated by itself (usage.js).
ipcMain.handle('usage:get', async (_e, force) => ({ claude: await usage.get(!!force) }));

// Which program icons are on the desktop: defaults minus `removed`, plus `added`. `binned` are the removed ones
// still shown in the Recycle Bin.
const LAYOUT = path.join(DATA, 'desktop.json');
const cleanList = (v) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && /^[A-Za-z0-9_:.-]{1,80}$/.test(x)))] : []);
function readLayout() {
  try {
    const j = JSON.parse(fs.readFileSync(LAYOUT, 'utf8'));
    return { removed: cleanList(j.removed), added: cleanList(j.added), binned: cleanList(j.binned) };
  } catch {
    return { removed: [], added: [], binned: [] };
  }
}
ipcMain.handle('layout:get', () => readLayout());
ipcMain.handle('layout:set', (_e, next) => {
  const layout = { removed: cleanList(next && next.removed), added: cleanList(next && next.added), binned: cleanList(next && next.binned) };
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(LAYOUT, JSON.stringify(layout, null, 1));
  return layout;
});

// The XP desktop's own files: a real folder (data\desktop). Paths from the page are relative to it.
ipcMain.handle('fs:list', (_e, rel) => files.list(rel));
ipcMain.handle('fs:create', (_e, rel, kind) => files.create(rel, kind === 'folder' ? 'folder' : 'file'));
ipcMain.handle('fs:rename', (_e, rel, name) => files.rename(rel, name));
ipcMain.handle('fs:remove', (_e, rel) => files.remove(rel));
ipcMain.handle('fs:read', (_e, rel) => files.read(rel));
ipcMain.handle('fs:write', (_e, rel, text) => files.write(rel, text));
ipcMain.handle('fs:saveAs', (_e, rel, name, text) => files.saveAs(rel, name, text));
ipcMain.handle('fs:where', (_e, rel) => files.abs(rel)); // the real folder, to hand to a task
ipcMain.handle('fs:move', (_e, rel, dir) => files.move(rel, dir));
ipcMain.handle('bin:list', () => files.binList());
ipcMain.handle('bin:restore', (_e, id) => files.binRestore(id));
ipcMain.handle('bin:purge', (_e, id) => files.binPurge(id));
ipcMain.handle('bin:empty', () => files.binEmpty());
ipcMain.handle('fs:reveal', (_e, rel) => {
  const p = files.abs(rel);
  if (!p || !fs.existsSync(p)) return { error: 'That folder was not found.' };
  if (HIDDEN) return { ok: true, skipped: true }; // the off-screen test never opens a window on the real screen
  shell.openPath(fs.statSync(p).isDirectory() ? p : path.dirname(p));
  return { ok: true };
});

// Claude Code's own sessions (VS Code, terminal). The runs of tasks that have no folder of their own (they work
// under the data folder, in "tasks") are left out of the list: Claude Code files a session under its folder's
// path with every character that is not a letter or digit turned into "-".
const ownRuns = new RegExp(`^${path.join(ROOT, 'data').replace(/[^A-Za-z0-9]/g, '-')}(-test)?(-tasks(-|$)|$)`, 'i');
const sessions = new Sessions({ claudePath: paths.claude, permissionMode: paths.permissionMode, mcp: paths.mcp, disallowed: paths.disallowed, hide: ownRuns });
const follows = new Map(); // session -> { stop, n }
ipcMain.handle('sessions:list', () => sessions.list());
ipcMain.handle('sessions:read', (_e, project, id, before) => sessions.read(project, id, { before }));
ipcMain.handle('sessions:follow', (_e, project, id, from) => {
  const key = `${project}/${id}`;
  const f = follows.get(key);
  if (f) f.n += 1;
  else follows.set(key, { n: 1, stop: sessions.follow(project, id, from, (items, size) => send('sessions:append', { key, items, size })) });
  return true;
});
ipcMain.handle('sessions:unfollow', (_e, project, id) => {
  const key = `${project}/${id}`;
  const f = follows.get(key);
  if (f && (f.n -= 1) <= 0) {
    f.stop();
    follows.delete(key);
  }
  return true;
});
// A reply runs for as long as Claude Code works; the page hears how it went through "sessions:state".
ipcMain.handle('sessions:send', (_e, o) => {
  const model = o && typeof o.model === 'string' && getModels().some((m) => m.model === o.model) ? o.model : undefined;
  const opts = { project: String(o && o.project), id: String(o && o.id), text: String((o && o.text) || ''), fork: !!(o && o.fork), force: !!(o && o.force), model, effort: o && /^[a-z]{2,12}$/.test(o.effort || '') ? o.effort : undefined };
  const no = sessions.precheck(opts);
  if (no) return no;
  const replyId = `reply:${opts.project}/${opts.id}`;
  agents.note({ taskId: replyId, type: 'begin', mode: 'reply', kind: 'reply', prompt: `Reply in a session: ${opts.text}` });
  agents.note({ taskId: replyId, type: 'leg-start', leg: { id: 'R1', role: 'reply', label: opts.model || "Claude Code's default", engine: 'claude' } });
  sessions.send(opts, (state) => {
    if (state.state === 'idle') agents.note({ taskId: replyId, type: 'done' });
    send('sessions:state', state);
  });
  return { started: true };
});
ipcMain.handle('sessions:stop', (_e, project, id) => sessions.stop(project, id));

// Opens a task's working folder in Windows. Only a folder a task of this app worked in.
ipcMain.handle('folder:open', (_e, ref) => {
  const t = readTask(DATA, String(ref));
  const dir = t && t.spec && t.spec.cwd;
  if (!dir || !fs.existsSync(dir)) return { error: 'That folder was not found.' };
  if (HIDDEN) return { ok: true, skipped: true };
  shell.openPath(dir);
  return { ok: true };
});
ipcMain.handle('folder:pick', async () => {
  if (HIDDEN) return null; // a dialog is a window on the real screen
  const r = await dialog.showOpenDialog(win, { title: 'Folder for this task', properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  return rememberFolder(r.filePaths[0]);
});
ipcMain.handle('folder:recent', () => readFolders().filter((d) => fs.existsSync(d)));

// Clippy is a program of his own (..\clippy), on the real desktop. This starts him; if he is already there, the
// second copy closes itself.
ipcMain.handle('clippy:start', () => {
  if (!fs.existsSync(path.join(CLIPPY, 'main.js'))) return { error: 'The clippy folder is missing from this copy.' };
  if (HIDDEN) return { ok: true, skipped: true };
  try {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    spawn(process.execPath, [CLIPPY], { cwd: CLIPPY, env, detached: true, stdio: 'ignore' }).unref();
    return { ok: true };
  } catch (err) {
    return { error: `Clippy could not be started: ${err.message}` };
  }
});

// ------------------------------------------------------------------ the window

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    x: HIDDEN ? -32000 : undefined,
    y: HIDDEN ? -32000 : undefined,
    show: false,
    skipTaskbar: HIDDEN,
    focusable: !HIDDEN,
    autoHideMenuBar: true,
    backgroundColor: '#3a6ea5',
    title: 'Harness XP',
    icon: ICON,
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  win.setMenuBarVisibility(false);
  // On the taskbar this is "Harness XP" with its own icon, and a button pinned there starts it again the right way
  // (Windows would otherwise pin bare Electron, which opens Electron's own welcome page).
  if (process.platform === 'win32') {
    try {
      win.setAppDetails({ appId: APP_ID, appIconPath: ICON, appIconIndex: 0, relaunchCommand: `"${process.execPath}" "${ROOT}"`, relaunchDisplayName: 'Harness XP' });
    } catch (err) {
      console.error('[taskbar]', err.message); // the plain taskbar button still works
    }
  }
  win.on('page-title-updated', (ev) => ev.preventDefault()); // keep "Harness XP", not the page's own title
  win.webContents.on('will-navigate', (ev) => ev.preventDefault()); // the page stays the desktop
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  win.loadFile(path.join(BUILD, 'index.html'));
  win.once('ready-to-show', () => {
    if (HIDDEN) win.showInactive();
    else {
      win.maximize();
      win.show();
    }
  });
  win.on('closed', () => {
    win = null;
  });
  win.webContents.once('did-finish-load', () => {
    const script = process.env.HARNESS_XP_SCRIPT;
    if (!script) return;
    Promise.resolve()
      .then(() => require(path.resolve(script))({ win, app, registry, paths, files, data: DATA, allowFolder: rememberFolder }))
      .catch((err) => {
        console.error('[script]', err);
        process.exitCode = 1;
      })
      .finally(() => app.quit());
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win && !HIDDEN) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(() => {
    goOffline(session.defaultSession);
    // A desktop built while the app was open (npm run build:next) is taken up now, before the page loads.
    if (!HIDDEN && !process.env.HARNESS_XP_BUILD) adoptBuild(path.join(ROOT, 'desktop'));
    if (!fs.existsSync(path.join(BUILD, 'index.html'))) {
      dialog.showErrorBox('Harness XP', 'The desktop is not built yet. Run setup.cmd in the folder above this one (or "npm run setup" here), then start again.');
      app.quit();
      return;
    }
    createWindow();
    warmClaudeHelp(paths.claude);
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    for (const ctl of tasks.values()) ctl.abort();
    sessions.stopAll();
    for (const f of follows.values()) f.stop();
  });
}
