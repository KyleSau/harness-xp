// Clippy's settings: one JSON file, defaults filled in, every change saved at once and announced.
'use strict';

const EventEmitter = require('node:events');
const fs = require('node:fs');
const path = require('node:path');

// The Claude models Clippy can think with. All take the same effort levels.
const CLAUDE_MODELS = [
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2' },
];
// A model id as Claude Code takes it after --model: one of the four above, or one put in settings.json by hand (an
// alias such as "sonnet", or the id a cloud provider uses for a model). One word that never starts with a dash.
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,119}$/;
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// Claude Code's --permission-mode values Clippy accepts. Never the ones that skip every question.
const PERMISSION_MODES = ['auto', 'acceptEdits', 'manual', 'plan'];
// 'none': Claude Code starts with no MCP servers at all. 'claude-code': the ones Claude Code is set up with here.
const MCP_CHOICES = ['none', 'claude-code'];

const DEFAULTS = {
  version: 1,
  claudeModel: 'claude-sonnet-5-5',
  effort: 'medium',
  workFolder: '', // the folder Claude Code runs in; empty means <data>/work
  permissionMode: 'auto', // no control for it in the dialog: edit settings.json
  mcpServers: 'none', // no control for it in the dialog: edit settings.json
  hotkeys: { chat: 'Control+Alt+C' },
  startWithWindows: false,
  hidden: false, // Clippy put away (tray only)
  position: null, // { x, y } of the Clippy window, kept where he was dragged
  chatBounds: null, // { x, y, width, height } of the chat window
};

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
function merge(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch || {})) {
    if (v === undefined) continue;
    out[k] = isObj(v) && isObj(base[k]) ? merge(base[k], v) : v;
  }
  return out;
}

const hotkey = (v, fallback) => (v === '' || (typeof v === 'string' && v.length <= 60) ? v : fallback);

/** A work folder as saved: '' (the default folder) or one full path on one line. */
function cleanFolder(v) {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  if (!s || s.length > 1000 || /[\0\r\n]/.test(s) || !path.isAbsolute(s)) return '';
  return path.normalize(s);
}

/**
 * Keeps values inside what the app understands; anything else falls back to the default. Built from the known keys
 * only, so nothing else (an old file's leftovers, junk in a patch) is kept or saved.
 */
function clean(s) {
  const src = merge(DEFAULTS, isObj(s) ? s : {});
  const h = isObj(src.hotkeys) ? src.hotkeys : {};
  const pos = src.position;
  const cb = src.chatBounds;
  return {
    version: DEFAULTS.version,
    claudeModel: typeof src.claudeModel === 'string' && MODEL_ID.test(src.claudeModel) ? src.claudeModel : DEFAULTS.claudeModel,
    effort: EFFORTS.includes(src.effort) ? src.effort : DEFAULTS.effort,
    workFolder: cleanFolder(src.workFolder),
    permissionMode: PERMISSION_MODES.includes(src.permissionMode) ? src.permissionMode : DEFAULTS.permissionMode,
    mcpServers: MCP_CHOICES.includes(src.mcpServers) ? src.mcpServers : DEFAULTS.mcpServers,
    hotkeys: { chat: hotkey(h.chat, DEFAULTS.hotkeys.chat) },
    startWithWindows: !!src.startWithWindows,
    hidden: !!src.hidden,
    position: isObj(pos) && Number.isFinite(pos.x) && Number.isFinite(pos.y) ? { x: Math.round(pos.x), y: Math.round(pos.y) } : null,
    chatBounds: isObj(cb) && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(cb[k])) ? { x: Math.round(cb.x), y: Math.round(cb.y), width: Math.round(cb.width), height: Math.round(cb.height) } : null,
  };
}

class Settings extends EventEmitter {
  constructor(file) {
    super();
    this.file = file;
    let saved = {};
    try {
      saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      /* first run, or a broken file: defaults */
    }
    this.value = clean(saved);
  }

  get() {
    return JSON.parse(JSON.stringify(this.value));
  }

  /** Merges a patch, saves, and emits 'change' (next, previous). Returns the new settings. */
  set(patch) {
    const prev = this.value;
    this.value = clean(merge(prev, patch));
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.value, null, 2));
    } catch {
      /* not saved: still applies for this run */
    }
    this.emit('change', this.get(), JSON.parse(JSON.stringify(prev)));
    return this.get();
  }
}

module.exports = { Settings, DEFAULTS, CLAUDE_MODELS, EFFORTS, PERMISSION_MODES, MCP_CHOICES, clean, cleanFolder, merge };
