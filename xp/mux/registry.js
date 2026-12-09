// apps.json: which programs the desktop has, and a few settings for how Claude Code is run.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { PERMISSION_MODES } = require('./engines');

function expand(value, vars) {
  if (typeof value === 'string') return value.replace(/%(\w+)%/g, (m, k) => (k in vars ? vars[k] : m));
  if (Array.isArray(value)) return value.map((v) => expand(v, vars));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expand(v, vars)]));
  return value;
}

// The programs the desktop has when apps.json is missing, broken or lists none, so the desktop still opens.
const DEFAULT_APPS = [
  { id: 'task', title: 'New Task', kind: 'builtin', component: 'task', icon: 'run', desktop: true, pinned: true, size: [960, 690], about: 'Tasks on Claude Code' },
  { id: 'sessions', title: 'Sessions', kind: 'builtin', component: 'sessions', icon: 'chat', desktop: true, pinned: true, size: [1080, 700], about: 'Your Claude Code sessions' },
  { id: 'taskmgr', title: 'Task Manager', kind: 'builtin', component: 'taskmgr', icon: 'taskmgr', desktop: true, pinned: true, size: [800, 620] },
  { id: 'models', title: 'Models', kind: 'builtin', component: 'models', icon: 'control', desktop: true, size: [640, 420] },
  { id: 'clippy', title: 'Clippy', kind: 'builtin', component: 'clippy', icon: 'help', desktop: true, pinned: true },
];

/**
 * Returns { user, apps, claudePath, permissionMode, mcpServers, disallowedTools, models, projectRoots }.
 */
function loadRegistry(file, vars = {}) {
  let doc = {};
  try {
    doc = expand(JSON.parse(fs.readFileSync(file, 'utf8')), vars);
  } catch {
    doc = {};
  }
  // A file that is valid JSON but not an object (the word null, a list, a number) counts as an empty one.
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) doc = {};
  const apps =(Array.isArray(doc.apps) ? doc.apps : []).filter((a) => a && a.id && a.title && a.kind === 'builtin' && typeof a.component === 'string');
  const roots = (Array.isArray(doc.projectRoots) ? doc.projectRoots : []).filter((r) => typeof r === 'string' && r.trim()).map((r) => path.resolve(r));
  return {
    user: typeof doc.user === 'string' ? doc.user.slice(0, 40) : '',
    apps: apps.length ? apps : DEFAULT_APPS,
    claudePath: typeof doc.claudePath === 'string' ? doc.claudePath.trim() : '',
    permissionMode: PERMISSION_MODES.includes(doc.permissionMode) ? doc.permissionMode : 'auto',
    mcpServers: doc.mcpServers === 'claude-code' ? 'claude-code' : 'none',
    disallowedTools: (Array.isArray(doc.disallowedTools) ? doc.disallowedTools : []).filter((t) => typeof t === 'string' && /^[A-Za-z0-9_]{1,60}$/.test(t)),
    models: Array.isArray(doc.models) ? doc.models : null,
    projectRoots: roots,
  };
}

/** What the page may know about a program. */
function publicApp(a) {
  return { id: a.id, title: a.title, kind: a.kind, component: a.component, icon: a.icon || '', about: a.about || '', desktop: !!a.desktop, pinned: !!a.pinned, size: Array.isArray(a.size) ? a.size.slice(0, 2).map(Number) : null };
}

module.exports = { loadRegistry, publicApp, expand, DEFAULT_APPS };
