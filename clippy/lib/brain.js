// Clippy's conversation. One turn at a time: the typed words go to Claude Code (one process kept open between
// turns), and what comes back is told as events: the reply as it streams, a break before a tool, tools starting and
// finishing, thinking, and the end of the turn. Settings changes take effect before the next turn. stop() ends a turn
// at once; a stopped Claude process gets a few seconds to settle before the next turn is sent to it.
'use strict';

const EventEmitter = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { ClaudeHost, claudeEnv, findClaude } = require('./claude-host');
const persona = require('./persona');

const TURN_CAP_MS = 15 * 60_000;
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

// ------------------------------------------------------------------ what a tool is, in plain words

const json = (v) => clip(JSON.stringify(v || {}), 3000);
const friendly = (n) => n.replace(/^mcp__[^_]+(?:_[^_]+)*?__/, '').replace(/_/g, ' ') || 'a tool';

/**
 * kind (for Clippy's animations: shell, file, web or other), label (chat log: "Running a PowerShell command"), want
 * (permission title: "Clippy wants to run a PowerShell command") and details (the command, file or address in full).
 */
function describeTool(name, input) {
  const n = String(name || '');
  const i = input && typeof input === 'object' ? input : {};
  const out = (kind, label, want, details) => ({ kind, label, want, details: details == null || details === '' ? json(i) : String(details) });
  if (n === 'Bash') return out('shell', 'Running a command', 'run a command', i.command);
  if (n === 'PowerShell') return out('shell', 'Running a PowerShell command', 'run a PowerShell command', i.command);
  if (/^(BashOutput|KillShell|KillBash|Monitor|TaskStop)$/.test(n)) return out('shell', 'Checking on a command', 'check on a command', null);
  if (n === 'Read') return out('file', 'Reading a file', 'read a file', i.file_path);
  if (n === 'Write') return out('file', 'Writing a file', 'write a file', i.file_path);
  if (n === 'Edit' || n === 'MultiEdit') return out('file', 'Changing a file', 'change a file', i.file_path);
  if (n === 'NotebookEdit') return out('file', 'Changing a notebook', 'change a notebook', i.notebook_path);
  if (n === 'Glob') return out('file', 'Looking for files', 'look for files', [i.pattern, i.path].filter(Boolean).join(' in '));
  if (n === 'Grep') return out('file', 'Searching files', 'search files', [i.pattern, i.path].filter(Boolean).join(' in '));
  if (n === 'WebSearch') return out('web', 'Searching the web', 'search the web', i.query);
  if (n === 'WebFetch') return out('web', 'Reading a web page', 'read a web page', i.url);
  if (n === 'Task' || n === 'Agent') return out('other', 'Handing part of it to a helper', 'start a helper', i.description);
  if (n === 'TodoWrite') return out('other', 'Making a list', 'make a list', null);
  if (n === 'ToolSearch') return out('other', 'Loading tools', 'load tools', i.query);
  if (n === 'Skill') return out('other', 'Using a skill', 'use a skill', i.skill || i.command);
  return out('other', `Using ${friendly(n)}`, `use ${friendly(n)}`, null);
}

const FILE_WRITES = /^(Write|Edit|MultiEdit|NotebookEdit)$/;

const inside = (dir, p) => {
  const rel = path.relative(path.resolve(dir), path.resolve(p));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/**
 * What "Allow for this chat" remembers, or null when the button is not offered. Never the bare tool name: the same
 * tool with other arguments is a different thing to allow.
 *   Bash / PowerShell: the exact command. Writes: the file, and only inside the work folder (`work`).
 *   Another of Claude Code's own tools: the same tool with exactly the same input.
 *   A tool from an MCP server: never. Clippy can't tell what it does, so every use is asked about.
 */
function sessionKey(name, input, work) {
  const n = String(name || '');
  const i = input && typeof input === 'object' ? input : {};
  if (n.startsWith('mcp__')) return null;
  if (n === 'Bash' || n === 'PowerShell') return `${n}\n${String(i.command || '')}`;
  if (FILE_WRITES.test(n)) {
    const file = String(i.file_path || i.notebook_path || '');
    return file && work && inside(work, file) ? `${n}\n${path.resolve(file).toLowerCase()}` : null;
  }
  let exact;
  try {
    exact = JSON.stringify(i);
  } catch {
    return null;
  }
  return exact.length > 20_000 ? null : `${n}\n${exact}`;
}

/** The words on the button: what the memory covers. */
function sessionLabel(name) {
  const n = String(name || '');
  if (n === 'Bash' || n === 'PowerShell') return 'Allow this exact command for this chat';
  if (FILE_WRITES.test(n)) return 'Allow changes to this file for this chat';
  return 'Allow exactly this again for this chat';
}

const sameConf = (a, b) => !!a && !!b && ['model', 'effort', 'permissionMode', 'mcpServers', 'work'].every((k) => a[k] === b[k]);

// ------------------------------------------------------------------ the brain

class Brain extends EventEmitter {
  /**
   * { settings, approvals, paths: { data, work }, log }. paths.work is the default work folder (<data>/work); the
   * setting workFolder names another. Test seams: claudeExe + claudeArgs (run a fake CLI), env (extra variables for
   * it), turnCapMs, stopGraceMs, watchdogMs, applyDelayMs.
   */
  constructor({ settings, approvals, paths = {}, log, claudeExe, claudeArgs, env, turnCapMs, stopGraceMs, watchdogMs, applyDelayMs } = {}) {
    super();
    if (!settings || typeof settings.get !== 'function') throw new Error('Brain needs settings');
    this.settings = settings;
    this.approvals = approvals || null;
    const data = paths.data || path.join(paths.root || process.cwd(), 'data');
    this.paths = { ...paths, data, work: paths.work || path.join(data, 'work') };
    this.extraEnv = env && typeof env === 'object' ? env : {};
    this.logFn = typeof log === 'function' ? log : () => {};
    this.turnCapMs = turnCapMs || TURN_CAP_MS;
    this.applyDelayMs = applyDelayMs == null ? 400 : applyDelayMs;

    this.host = new ClaudeHost({
      exe: claudeExe ? () => claudeExe : findClaude,
      argsPrefix: claudeArgs || [],
      permission: (req, o) => this.permission(req, o),
      log: (l) => this.log(l),
      watchdogMs,
      interruptGraceMs: stopGraceMs,
    });
    this.host.on('event', (ev) => this.fromEngine(this.claudeTurn, ev));
    this.host.on('init', (info) => {
      if (info.sessionId) this.sessionId = info.sessionId;
      this.claudeInfo = info; // what Claude Code says it started with (tools, MCP servers, permission mode)
      const line = `claude ready: ${info.tools} tools, MCP servers: ${info.mcpServers.length ? info.mcpServers.join(', ') : 'none'}, permission mode ${info.permissionMode || 'unknown'}`;
      if (line !== this.lastInit) {
        this.lastInit = line;
        this.log(line);
      }
      this.emitStatus();
    });
    this.host.on('started', () => {
      this.lastInit = '';
      this.emitStatus();
    });
    this.host.on('exit', () => this.emitStatus());

    this.queue = []; // turns waiting
    this.starting = null; // the turn between the queue and its start (settings being applied)
    this.current = null; // the turn the person is waiting on (no done yet)
    this.running = null; // engine work in flight; can outlive a stopped turn by a few seconds
    this.claudeTurn = null; // the turn the Claude process is answering
    this.nextId = 1;
    this.sessionId = null;
    this.sessionWork = null; // the work folder the conversation lives in
    this.hostConf = null; // what the Claude process was started with
    this.claudeInfo = null;
    this.lastInit = '';
    this.allowed = new Set(); // "Allow for this chat"
    this.lastError = null;
    this.lastStatus = '';
    this.closed = false;
    this.warmWanted = false;
    this.chain = Promise.resolve();
    this.onSettings = this.onSettings.bind(this);
    settings.on('change', this.onSettings);
  }

  log(line) {
    try {
      this.logFn(`brain: ${line}`);
    } catch {
      /* logging never breaks a turn */
    }
  }

  emitEvent(ev) {
    try {
      this.emit('event', ev);
    } catch (err) {
      this.log(`an event listener failed: ${clip(String((err && err.message) || err), 160)}`);
    }
  }

  emitStatus() {
    const st = this.status();
    const key = JSON.stringify(st);
    if (key === this.lastStatus) return;
    this.lastStatus = key;
    this.emitEvent({ type: 'status', status: st });
  }

  // ---------------------------------------------------------------- the public face

  /** Queues a turn and returns its id (null when there is nothing to send). */
  say(text) {
    const words = String(text == null ? '' : text).trim();
    if (!words || this.closed) return null;
    const turn = { id: this.nextId++, words, reply: '', ended: false, sinceBreak: false, afterTool: false, thinking: false, tools: 0 };
    this.queue.push(turn);
    this.emitStatus();
    this.pump();
    return turn.id;
  }

  /**
   * Ends the running turn now and drops the queue. Questions still on screen from that work count as no, and
   * "Allow for this chat" is forgotten: Stop means whatever was going on is not trusted to carry on by itself.
   */
  stop() {
    const dropped = this.queue.splice(0);
    if (this.starting) {
      dropped.push(this.starting);
      this.starting = null;
    }
    for (const t of dropped) this.endTurn(t, { stopped: true });
    if (this.current) this.endTurn(this.current, { stopped: true }, true);
    if (this.approvals && typeof this.approvals.cancelAll === 'function') this.approvals.cancelAll();
    this.clearAllowed();
    this.emitStatus();
  }

  /** Forgets every "Allow for this chat". */
  clearAllowed() {
    if (this.allowed.size) this.log(`forgot ${this.allowed.size} "allow for this chat" answer(s)`);
    this.allowed.clear();
  }

  /** A new conversation: stop, forget everything said, and start the next turn fresh. */
  reset() {
    this.stop();
    const wasAlive = this.host.alive;
    this.host.kill();
    this.hostConf = null;
    this.sessionId = null;
    this.sessionWork = null;
    this.allowed.clear();
    this.lastError = null;
    this.log('new conversation');
    if (wasAlive && this.warmWanted) {
      const again = () => {
        if (!this.closed && !this.host.alive && !this.running) this.warm();
      };
      if (this.running) this.running.then(again);
      else again();
    }
    this.emitStatus();
  }

  /** Starts the Claude process ahead of the first turn (no model call). */
  warm() {
    this.warmWanted = true;
    if (this.closed) return Promise.resolve(false);
    return this.applySettings().then(() => {
      if (this.closed || this.running) return false;
      return this.ensureHost(this.settings.get()).ok;
    });
  }

  /** The folder Claude Code runs in: the workFolder setting, or the default folder when that is empty. */
  workFolder(s = this.settings.get()) {
    return s.workFolder ? { folder: s.workFolder, isDefault: false } : { folder: this.paths.work, isDefault: true };
  }

  status() {
    const s = this.settings.get();
    const w = this.workFolder(s);
    return {
      model: s.claudeModel,
      effort: s.effort,
      busy: !!this.current,
      queued: this.queue.length + (this.starting ? 1 : 0),
      sessionId: this.sessionId,
      ready: this.host.alive,
      error: this.lastError || null,
      work: w.folder,
      workIsDefault: w.isDefault,
    };
  }

  /** Kills what the brain started (the Claude process). */
  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.applyTimer);
    this.settings.removeListener('change', this.onSettings);
    this.queue.splice(0);
    const t = this.current;
    if (t) {
      t.ended = true;
      clearTimeout(t.cap);
      this.current = null;
    }
    this.host.close();
  }

  // ---------------------------------------------------------------- turns

  pump() {
    if (this.running || this.closed || !this.queue.length) return;
    const turn = this.queue.shift();
    this.running = this.runTurn(turn)
      .catch((err) => {
        this.log(`turn ${turn.id} crashed: ${clip(String((err && err.message) || err), 160)}`);
        this.endTurn(turn, { ok: false, error: 'Something went wrong inside Clippy.' });
      })
      .finally(() => {
        this.running = null;
        this.emitStatus();
        this.pump();
        if (!this.running) this.applySoon(); // a change made during the turn
      });
    this.emitStatus();
  }

  async runTurn(turn) {
    this.starting = turn;
    await this.applySettings();
    if (this.starting === turn) this.starting = null;
    if (turn.ended || this.closed) return; // dropped by stop() while the settings were applied
    const s = this.settings.get();
    turn.started = Date.now();
    this.current = turn;
    this.emitEvent({ type: 'turn', turn: turn.id, text: turn.words });
    this.emitStatus();
    // Nobody stopped this one, so it ends as a failure with a reason rather than as "stopped".
    turn.cap = setTimeout(() => {
      this.log(`turn ${turn.id} hit the time cap`);
      this.endTurn(turn, { ok: false, error: `That took over ${Math.round(this.turnCapMs / 60_000) || 15} minutes, so I stopped it.` }, true);
    }, this.turnCapMs);
    let r;
    try {
      r = await this.runClaude(turn, s);
    } catch (err) {
      r = { ok: false, error: clip(String((err && err.message) || err), 200) };
    }
    this.endTurn(turn, r || { ok: false });
  }

  endTurn(turn, r = {}, stopEngine = false) {
    if (turn.ended) return;
    turn.ended = true;
    clearTimeout(turn.cap);
    if (stopEngine && this.claudeTurn === turn) this.host.interrupt(); // a result, or a kill after the grace period
    if (turn.thinking) this.setThinking(turn, false, true);
    const stopped = !!r.stopped;
    const ok = !!r.ok && !stopped;
    const error = ok ? null : r.error || (stopped ? null : 'Something went wrong.');
    const ms = turn.started ? Date.now() - turn.started : 0;
    if (this.current === turn) this.current = null;
    if (ok) this.lastError = null;
    else if (error) this.lastError = error;
    const costUsd = Number(r.costUsd) || 0;
    this.emitEvent({ type: 'done', turn: turn.id, ok, text: turn.reply, error, stopped, costUsd, ms });
    const secs = (v) => `${(v / 1000).toFixed(2)}s`;
    this.log(`turn ${turn.id} ${ok ? 'ok' : stopped ? 'stopped' : 'failed'} first=${turn.firstMs ? secs(turn.firstMs) : '-'} total=${secs(ms)} tools=${turn.tools}${costUsd ? ` cost=$${costUsd.toFixed(4)}` : ''}${error ? ` error=${clip(error, 160)}` : ''}`);
    this.emitStatus();
  }

  // ---------------------------------------------------------------- engine events -> brain events

  fromEngine(turn, ev) {
    if (!turn || turn.ended || !ev) return;
    const id = turn.id;
    if (ev.type === 'delta') {
      let text = String(ev.text || '');
      // Words after a tool: the chat starts a new bubble for them, and the whole reply (done.text) a new paragraph,
      // so "Let me check." and "It's 3 PM." don't run together. The delta itself starts clean.
      if (turn.afterTool) {
        text = text.replace(/^\s+/, '');
        if (!text) return;
        if (turn.reply && !/\s$/.test(turn.reply)) turn.reply += '\n\n';
        turn.afterTool = false;
      }
      if (!text) return;
      if (turn.thinking) this.setThinking(turn, false);
      if (!turn.firstMs) turn.firstMs = Date.now() - turn.started;
      turn.reply += text;
      turn.sinceBreak = true;
      this.emitEvent({ type: 'delta', turn: id, text });
    } else if (ev.type === 'break') {
      this.breakText(turn);
    } else if (ev.type === 'thinking') {
      this.setThinking(turn, !!ev.on);
    } else if (ev.type === 'tool') {
      this.breakText(turn);
      if (turn.thinking) this.setThinking(turn, false);
      const d = describeTool(ev.name, ev.input);
      turn.afterTool = true;
      turn.tools++;
      this.emitEvent({ type: 'tool', turn: id, toolId: String(ev.toolId), name: String(ev.name), label: d.label, kind: d.kind });
    } else if (ev.type === 'tool-done') {
      // declined: the answer on screen was no (or never came); the chat shows "not approved", not "did not work".
      const declined = ev.ok === false && ev.declined === true;
      this.emitEvent({ type: 'tool-done', turn: id, toolId: String(ev.toolId), ok: ev.ok !== false, ...(declined ? { declined: true } : {}) });
    }
  }

  breakText(turn) {
    if (!turn.sinceBreak) return; // only after some words: a break with nothing said means nothing
    turn.sinceBreak = false;
    this.emitEvent({ type: 'break', turn: turn.id });
  }

  setThinking(turn, on, force = false) {
    if (turn.thinking === on || (turn.ended && !force)) return;
    turn.thinking = on;
    this.emitEvent({ type: 'thinking', turn: turn.id, on });
  }

  // ---------------------------------------------------------------- Claude

  /** What the Claude process is started with. A change in any of these restarts it before the next turn. */
  conf(s) {
    const w = this.workFolder(s);
    return { model: s.claudeModel, effort: s.effort, permissionMode: s.permissionMode, mcpServers: s.mcpServers, work: w.folder, workIsDefault: w.isDefault };
  }

  ensureHost(s) {
    const want = this.conf(s);
    if (this.host.alive && sameConf(this.hostConf, want)) return { ok: true };
    try {
      if (want.workIsDefault) fs.mkdirSync(want.work, { recursive: true });
      else if (!fs.statSync(want.work).isDirectory()) throw new Error('not a folder');
    } catch {
      this.host.kill(); // a process still running in the folder before this one is of no use now
      this.hostConf = null;
      this.emitStatus();
      return { ok: false, error: want.workIsDefault ? "I couldn't make my work folder." : `The work folder is not there: ${want.work}. Pick another one in Settings.` };
    }
    // A conversation belongs to the folder it began in: another folder is a new conversation.
    if (this.sessionWork && this.sessionWork !== want.work) {
      this.log('work folder changed: a new conversation');
      this.sessionId = null;
      this.allowed.clear();
    }
    // A running process is replaced; with a session id the conversation carries on (--resume).
    const r = this.host.start({
      ...want,
      resume: this.sessionId,
      appendSystemPrompt: persona.claude({ now: new Date(), work: want.work }),
      cwd: want.work,
      env: claudeEnv(this.extraEnv),
    });
    this.hostConf = r.ok ? want : null;
    if (r.ok) this.sessionWork = want.work;
    this.emitStatus();
    return r;
  }

  async runClaude(turn, s) {
    this.claudeTurn = turn;
    try {
      for (let attempt = 0; ; attempt++) {
        const up = this.ensureHost(s);
        if (!up.ok) return { ok: false, error: up.error };
        const r = await this.host.send(turn.words);
        if (r.sessionId) this.sessionId = r.sessionId;
        if (r.error !== 'resume-failed') return r;
        // The saved conversation is gone (deleted, or another PC's id): carry on as a new one, once.
        this.log('resume failed: starting a fresh conversation');
        this.sessionId = null;
        this.hostConf = null;
        if (attempt > 0 || turn.ended) return { ...r, error: "Claude Code couldn't pick the conversation back up." };
      }
    } finally {
      if (this.claudeTurn === turn) this.claudeTurn = null;
    }
  }

  /** Claude Code's question for a tool its permission mode won't approve alone: answered on screen. */
  async permission(req, { signal } = {}) {
    const turn = this.claudeTurn;
    if (!turn || turn.ended) return { behavior: 'deny', message: 'This was stopped.' };
    const name = String(req.tool_name || '');
    const input = req.input && typeof req.input === 'object' ? req.input : {};
    const key = sessionKey(name, input, this.hostConf ? this.hostConf.work : null);
    if (key && this.allowed.has(key)) return { behavior: 'allow', updatedInput: input };
    const d = describeTool(name, input);
    const buttons = [{ id: 'yes', label: 'Allow' }];
    if (key) buttons.push({ id: 'session', label: sessionLabel(name) });
    buttons.push({ id: 'no', label: "Don't allow" });
    const r = await this.askOnScreen(
      {
        kind: 'permission',
        title: `Clippy wants to ${d.want}`,
        lines: [
          { label: 'Tool', value: String(req.display_name || name) },
          { label: 'Details', value: d.details },
        ],
        buttons,
      },
      signal,
    );
    this.log(`permission ${name}: ${(r && r.answer) || 'none'}`);
    if (r && r.answer === 'session' && key && !turn.ended) this.allowed.add(key);
    // The model reads this message and tells the person about it in its own words.
    return r && r.approved && !turn.ended ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'Not approved on screen: the answer was no.' };
  }

  /** approvals.ask, closed again if Claude Code withdraws the question. Without approvals, the answer is no. */
  askOnScreen(ask, signal) {
    const ap = this.approvals;
    if (!ap || typeof ap.ask !== 'function') return Promise.resolve({ id: '', answer: 'closed', approved: false });
    let id = '';
    const grab = (a) => {
      if (!id && a) id = a.id;
    };
    if (typeof ap.on === 'function') ap.on('ask', grab); // ask() announces synchronously: the first one is ours
    let p;
    try {
      p = Promise.resolve(ap.ask(ask));
    } finally {
      if (typeof ap.removeListener === 'function') ap.removeListener('ask', grab);
    }
    if (signal) {
      const close = () => id && typeof ap.answer === 'function' && ap.answer(id, 'closed');
      if (signal.aborted) close();
      else signal.addEventListener('abort', close, { once: true });
    }
    return p.catch(() => ({ id, answer: 'closed', approved: false }));
  }

  // ---------------------------------------------------------------- settings

  onSettings(next, prev) {
    if (this.closed) return;
    this.emitStatus(); // the windows show the new model or folder at once
    const keys = ['claudeModel', 'effort', 'workFolder', 'permissionMode', 'mcpServers'];
    if (next && prev && keys.every((k) => next[k] === prev[k])) return; // hotkeys, positions...: not the brain's
    this.applySoon();
  }

  /** Applies settings shortly (a burst of clicks in the menu becomes one restart), unless a turn is running. */
  applySoon() {
    clearTimeout(this.applyTimer);
    this.applyTimer = setTimeout(() => {
      if (!this.running && !this.closed) this.applySettings();
    }, this.applyDelayMs);
  }

  applySettings() {
    this.chain = this.chain.then(() => this.apply()).catch((err) => this.log(`settings: ${clip(String((err && err.message) || err), 160)}`));
    return this.chain;
  }

  async apply() {
    if (this.closed) return;
    // A new model, effort, folder or mode while idle: restart now so the next turn starts warm. During a turn's
    // start the turn itself does it (ensureHost in runClaude).
    if (!this.running && this.host.alive && !sameConf(this.hostConf, this.conf(this.settings.get()))) this.ensureHost(this.settings.get());
    this.emitStatus();
  }
}

module.exports = { Brain, describeTool, sessionKey, sessionLabel, TURN_CAP_MS };
