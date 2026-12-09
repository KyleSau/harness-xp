// One Claude Code process kept open for a whole conversation (stream-json in and out), so a turn starts in about a
// second instead of paying the CLI's start-up every time. The host also speaks Claude Code's control protocol:
// Claude Code asks it before any tool its permission mode won't approve on its own, and the host can interrupt a turn.
//
//   host.start(opts) -> { ok, error }      spawn claude.exe (a running one is killed first)
//   host.send(text)  -> Promise<{ ok, text, error, stopped, costUsd, sessionId }>   one turn; never rejects
//   host.interrupt()                       ask the turn to stop; killed if it hasn't within interruptGraceMs
//   host.kill() / host.close()
//   events: 'event' {type: delta|break|thinking|tool|tool-done, ...},
//           'init' {sessionId, model, tools, mcpServers, permissionMode}, 'started' {pid}, 'exit' {code, error}
//
// This is the only program Clippy starts, and Clippy itself opens no connection of any kind: everything that goes
// over the network is Claude Code's own doing, with the sign-in Claude Code has on this PC.
'use strict';

const EventEmitter = require('node:events');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

// Claude Code tools Clippy's Claude never gets, because a paperclip on the desktop has no use or no screen for them:
// AskUserQuestion (a form nobody would see: Clippy asks in a sentence instead), work that would run later or somewhere
// else with nobody watching (the Cron tools, RemoteTrigger, ScheduleWakeup), messages and files to other sessions,
// projects and devices (SendMessage, ListAgents, FetchInboxMessage, SendUserFile, SendToProject,
// SendToProjectContext, PushNotification), the tools that publish a page (the Artifact tools), and the worktree,
// workflow, design and review tools. A build of Claude Code that does not have one of them ignores its name.
const DISALLOWED = [
  'AskUserQuestion',
  'CronCreate',
  'CronDelete',
  'CronList',
  'RemoteTrigger',
  'ScheduleWakeup',
  'SendMessage',
  'ListAgents',
  'FetchInboxMessage',
  'SendUserFile',
  'SendToProject',
  'SendToProjectContext',
  'PushNotification',
  'Artifact',
  'ArtifactData',
  'ArtifactComments',
  'ArtifactCheck',
  'EnterWorktree',
  'ExitWorktree',
  'Workflow',
  'DesignSync',
  'ReportFindings',
];

// --permission-mode values Clippy passes on. Anything else (a typo, or a mode that skips every question) becomes auto.
const PERMISSION_MODES = ['auto', 'acceptEdits', 'manual', 'plan'];

// The start every "not approved" result has (lib/brain.js permission): the chat shows such a tool as not approved
// instead of "did not work".
const NOT_APPROVED = /\bNot approved on screen\b/;

/** The text of a tool_result's content (a string, or text blocks), for NOT_APPROVED. */
function resultText(content) {
  if (typeof content === 'string') return content.slice(0, 4000);
  if (!Array.isArray(content)) return '';
  return content
    .filter((c) => c && c.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('\n')
    .slice(0, 4000);
}

// Electron's own switches. Whatever started this Electron may have set them (a VS Code terminal sets the first), and
// they would change how a program started from here runs. They are not part of this PC's configuration.
const ELECTRON_VARS = /^(ELECTRON_RUN_AS_NODE|ELECTRON_NO_ATTACH_CONSOLE|CHROME_CRASHPAD_PIPE_NAME)$/i;
// What a Claude Code session sets for the programs it starts: that session's id, effort, messaging socket and its
// token. They are only there when Clippy was itself started from inside a Claude Code session (CLAUDECODE is set),
// and they describe that session, not this PC. Handed on, they would tie Clippy's Claude to it.
const SESSION_VARS = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_AGENT_SDK_VERSION|CLAUDE_CODE_(ENTRYPOINT|SESSION_ID|SESSION_ATTENDED|CHILD_SESSION|CHILD_NOTES_DIR|MESSAGING_SOCKET|MESSAGING_TOKEN|EXECPATH|EMIT_STARTUP_TIMING|STARTUP_FAILURE_RESULTS|STARTER_READS_FOLDER_SETTINGS|HOST_HONORS_DEFAULT_TO_NO_IN_DIFF|ENABLE_SDK_FILE_CHECKPOINTING|QUESTION_PREVIEW_FORMAT|ENABLE_TASKS|SSE_PORT))$/i;

/**
 * The environment for claude.exe: this PC's own, handed on as it is. Keys, tokens, helpers, proxy and cloud provider
 * settings all pass through untouched, so Claude Code signs in here exactly as it does in a terminal on this PC.
 * Left out: Electron's own switches, and (only when Clippy was started from inside a Claude Code session) that
 * session's own variables.
 */
function claudeEnv(extra = {}, base = process.env) {
  const nested = Object.keys(base).some((k) => /^CLAUDECODE$/i.test(k));
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    if (ELECTRON_VARS.test(k) || (nested && SESSION_VARS.test(k))) continue;
    env[k] = v;
  }
  return { ...env, ...extra };
}

const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

/** claude.exe on PATH, else the newest copy in the VS Code extension or ~/.local/bin. Looked up at every start. */
function findClaude(env = process.env, home = os.homedir()) {
  for (const dir of String(env.PATH || env.Path || '').split(path.delimiter)) {
    const d = dir.trim().replace(/^"|"$/g, '');
    if (d && isFile(path.join(d, 'claude.exe'))) return path.join(d, 'claude.exe');
  }
  const hits = [];
  const ext = path.join(home, '.vscode', 'extensions');
  try {
    for (const name of fs.readdirSync(ext)) {
      const p = path.join(ext, name, 'resources', 'native-binary', 'claude.exe');
      if (name.startsWith('anthropic.claude-code-') && isFile(p)) hits.push(p);
    }
  } catch {
    /* no VS Code extensions */
  }
  const local = path.join(home, '.local', 'bin', 'claude.exe');
  if (isFile(local)) hits.push(local);
  if (!hits.length) return '';
  const mtime = (p) => fs.statSync(p).mtimeMs;
  return hits.sort((a, b) => mtime(b) - mtime(a))[0];
}

/**
 * Claude Code's arguments. Its settings come from the usual places on this PC (user, project, local), so its own
 * configuration applies. o.mcpServers: 'claude-code' loads the MCP servers Claude Code is set up with here; anything
 * else starts it with none (--strict-mcp-config with no --mcp-config) and with Claude in Chrome off.
 */
function claudeArgs(o) {
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
  args.push('--permission-prompt-tool', 'stdio', '--permission-mode', PERMISSION_MODES.includes(o.permissionMode) ? o.permissionMode : 'auto');
  args.push('--model', String(o.model), '--effort', String(o.effort));
  if (o.appendSystemPrompt) args.push('--append-system-prompt', String(o.appendSystemPrompt));
  if (o.mcpServers !== 'claude-code') args.push('--strict-mcp-config', '--no-chrome');
  if (o.resume) args.push('--resume', String(o.resume));
  // Last, as one value: --disallowedTools takes every plain argument after it.
  args.push('--disallowedTools', DISALLOWED.join(','));
  return args;
}

/** Splits a stream on LF only (JSON strings may hold U+2028, which readline would also split on). */
function lineSplitter(onLine) {
  let buf = '';
  return {
    push(chunk) {
      buf += chunk;
      if (chunk.indexOf('\n') < 0) return; // a long line arrives in many chunks: no rescans
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, '');
        buf = buf.slice(i + 1);
        if (line.trim()) onLine(line);
      }
    },
    flush() {
      if (buf.trim()) onLine(buf.replace(/\r$/, ''));
      buf = '';
    },
  };
}

/** A failed result in words a person can read. */
function explainError(raw, subtype) {
  const s = String(raw || '');
  if (/not logged in|\/login\b|\blog ?in\b|authenticat|oauth|invalid api key|\b401\b/i.test(s)) return 'Claude Code is not signed in.';
  if (/usage limit|limit reached|rate.?limit|\b429\b/i.test(s)) return "Claude's usage limit is reached for now.";
  if (/overloaded|\b529\b|\b503\b/i.test(s)) return 'Claude is overloaded right now. Try again in a minute.';
  if (/no conversation found/i.test(s)) return 'resume-failed';
  if (subtype === 'error_max_turns') return 'That took too many steps, so Claude stopped.';
  if (subtype === 'error_max_budget_usd') return 'That hit the spending cap, so Claude stopped.';
  const line = s.trim().split(/\r?\n/).filter(Boolean).pop() || '';
  return line ? clip(line, 200) : 'Claude Code hit an error.';
}

class ClaudeHost extends EventEmitter {
  /**
   * exe:        path to claude.exe, or a function returning it (default findClaude, looked up at every start)
   * argsPrefix: arguments before Claude's own (tests run a fake: exe = node, argsPrefix = [fake-claude.js])
   * permission: async (request, { signal }) -> { behavior: 'allow', updatedInput } | { behavior: 'deny', message }
   */
  constructor({ exe = findClaude, argsPrefix = [], permission = null, log = () => {}, watchdogMs = 10 * 60_000, interruptGraceMs = 3000 } = {}) {
    super();
    this.exe = exe;
    this.argsPrefix = argsPrefix;
    this.permission = permission;
    this.log = log;
    this.watchdogMs = watchdogMs;
    this.interruptGraceMs = interruptGraceMs;
    this.child = null;
    this.turn = null;
    this.sessionId = null;
    this.costSeen = 0; // total_cost_usd counts up for the life of a process
    this.perms = new Map(); // request_id -> { ac, answered }
    this.closed = false;
  }

  get alive() {
    return !!this.child && !this.child.ended;
  }

  get busy() {
    return !!this.turn;
  }

  start(o) {
    this.kill();
    if (this.closed) return { ok: false, error: 'Clippy is closing.' };
    const exe = typeof this.exe === 'function' ? this.exe() : this.exe;
    if (!exe) return { ok: false, error: "I can't find Claude Code on this PC." };
    const args = [...this.argsPrefix, ...claudeArgs(o)];
    let child;
    try {
      child = spawn(exe, args, { cwd: o.cwd, env: o.env || claudeEnv(), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      return { ok: false, error: `I couldn't start Claude Code (${clip(String(err.message || err), 120)}).` };
    }
    child.ended = false;
    child.stderrTail = '';
    this.child = child;
    this.costSeen = 0;
    this.lastExitError = null;
    this.sessionId = o.resume || null; // a fresh start learns its id from the first init
    const split = lineSplitter((line) => this.onLine(line, child));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => split.push(d));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => {
      child.stderrTail = (child.stderrTail + d).slice(-4000);
    });
    child.stdin.on('error', () => {}); // a write to a process that just died; its exit is handled below
    let finished = false;
    const end = (code, spawnError) => {
      if (finished) return;
      finished = true;
      child.ended = true;
      split.flush();
      if (this.child === child) this.child = null;
      const error = spawnError ? `I couldn't start Claude Code (${clip(spawnError, 120)}).` : this.explainExit(child);
      if (!child.killedByHost) this.lastExitError = error;
      if (this.turn && this.turn.child === child) this.finishTurn({ ok: false, error: this.turn.stopped ? null : error });
      this.emit('exit', { code, error, killed: !!child.killedByHost });
    };
    child.on('error', (err) => end(-1, String(err.message || err)));
    // 'close' waits for the pipes; a grandchild holding one must not keep the turn open, hence the timer.
    child.on('exit', (code) => {
      child.ended = true;
      setTimeout(() => end(code), 400);
    });
    child.on('close', (code) => end(code));
    this.log(`claude start pid=${child.pid} model=${o.model} effort=${o.effort} mode=${o.permissionMode || 'auto'} mcp=${o.mcpServers === 'claude-code' ? 'claude-code' : 'none'} resume=${o.resume ? 'yes' : 'no'}`);
    this.emit('started', { pid: child.pid });
    return { ok: true };
  }

  explainExit(child) {
    const tail = child.stderrTail || '';
    if (child.killedByHost) return 'Claude Code was stopped.';
    if (/no conversation found/i.test(tail)) return 'resume-failed';
    if (/not logged in|\/login|authenticat/i.test(tail)) return 'Claude Code is not signed in.';
    // Claude Code's own last words say why (a permission mode this PC does not offer, a model it does not know...).
    const last = tail.trim().split(/\r?\n/).filter(Boolean).pop();
    if (!last) return 'Claude Code stopped unexpectedly.';
    this.log(`claude stderr: ${clip(last, 200)}`);
    return `Claude Code stopped: ${clip(last.trim(), 200)}`;
  }

  write(obj) {
    const child = this.child;
    if (!child || child.ended) return false;
    try {
      child.stdin.write(`${JSON.stringify(obj)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  /** One turn: the typed words in, events out, resolved at Claude Code's result (or when the process ends). */
  send(text) {
    if (!this.alive) return Promise.resolve({ ok: false, text: '', error: this.lastExitError || 'Claude Code is not running.', stopped: false, costUsd: 0 });
    if (this.turn) return Promise.resolve({ ok: false, text: '', error: 'Claude Code is still busy.', stopped: false, costUsd: 0 });
    return new Promise((resolve) => {
      this.turn = { resolve, child: this.child, text: '', stopped: false, msgId: null, streamed: new Set(), tools: new Set(), done: new Set(), thinking: false, thinkingIdx: null, grace: null };
      this.armWatchdog();
      if (!this.write({ type: 'user', message: { role: 'user', content: String(text) } })) {
        this.finishTurn({ ok: false, error: 'Claude Code is not running.' });
      }
    });
  }

  /** Asks the running turn to stop. A turn that hasn't ended within the grace period is killed with its process. */
  interrupt() {
    const t = this.turn;
    if (!t) return false;
    if (t.stopped) return true;
    t.stopped = true;
    this.write({ type: 'control_request', request_id: `stop-${crypto.randomUUID()}`, request: { subtype: 'interrupt' } });
    // A permission question still waiting is answered no, so Claude Code isn't left blocked on it.
    for (const [id, p] of this.perms) {
      if (p.answered) continue;
      p.answered = true;
      p.ac.abort();
      this.respondPermission(id, { behavior: 'deny', message: 'This was stopped.' });
    }
    t.grace = setTimeout(() => {
      if (this.turn === t) {
        this.log('claude did not stop in time: killed');
        this.kill();
      }
    }, this.interruptGraceMs);
    return true;
  }

  /** Ends the process tree now. The turn running in it (if any) ends with it. */
  kill() {
    const child = this.child;
    if (!child) return;
    this.child = null;
    child.killedByHost = true;
    child.ended = true;
    const exited = child.exitCode !== null || child.signalCode !== null; // never taskkill a pid that may be reused
    try {
      if (exited) {
        /* already gone */
      } else if (process.platform === 'win32' && child.pid) {
        spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
      } else {
        child.kill();
      }
    } catch {
      /* already gone */
    }
    if (this.turn && this.turn.child === child) this.finishTurn({ ok: false, error: this.turn.stopped ? null : 'Claude Code was stopped.' });
  }

  close() {
    this.closed = true;
    this.kill();
  }

  // ---------------------------------------------------------------- one line of output

  onLine(line, child) {
    if (child !== this.child) return; // a process being replaced
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    if (!ev || typeof ev !== 'object') return;
    if (this.turn) this.armWatchdog();
    switch (ev.type) {
      case 'system':
        if (ev.subtype === 'init') this.onInit(ev); // arrives at the start of every turn
        return;
      case 'stream_event':
        return this.onStream(ev);
      case 'assistant':
        return this.onAssistant(ev);
      case 'user':
        return this.onUser(ev);
      case 'result':
        return this.onResult(ev);
      case 'control_request':
        return this.onControlRequest(ev);
      case 'control_cancel_request':
        return this.onControlCancel(ev);
      default:
        return; // control_response (to an interrupt), keep_alive, rate_limit_event, prompt suggestions...
    }
  }

  onInit(ev) {
    if (typeof ev.session_id === 'string' && ev.session_id) this.sessionId = ev.session_id;
    const servers = Array.isArray(ev.mcp_servers) ? ev.mcp_servers.map((s) => String((s && s.name) || s)).slice(0, 50) : [];
    this.emit('init', {
      sessionId: this.sessionId,
      model: ev.model || '',
      tools: Array.isArray(ev.tools) ? ev.tools.length : 0,
      mcpServers: servers,
      permissionMode: typeof ev.permissionMode === 'string' ? ev.permissionMode : '',
    });
  }

  emitTurn(ev) {
    this.emit('event', ev);
  }

  setThinking(on) {
    const t = this.turn;
    if (!t || t.thinking === on) return;
    t.thinking = on;
    this.emitTurn({ type: 'thinking', on });
  }

  text(s) {
    const t = this.turn;
    if (!t || !s) return;
    this.setThinking(false);
    t.text += s;
    this.emitTurn({ type: 'delta', text: s });
  }

  onStream(ev) {
    const t = this.turn;
    if (!t || ev.parent_tool_use_id) return; // a helper agent's own stream is not Clippy talking
    const e = ev.event || {};
    if (e.type === 'message_start') {
      t.msgId = (e.message && e.message.id) || null;
    } else if (e.type === 'content_block_start') {
      const b = e.content_block || {};
      if (b.type === 'thinking' || b.type === 'redacted_thinking') {
        t.thinkingIdx = e.index;
        this.setThinking(true);
      } else if (b.type === 'tool_use' || b.type === 'server_tool_use') {
        this.emitTurn({ type: 'break' }); // the words so far are one stretch; what comes after the tool is another
      }
    } else if (e.type === 'content_block_delta') {
      const d = e.delta || {};
      if (d.type === 'text_delta' && d.text) {
        if (t.msgId) t.streamed.add(t.msgId);
        this.text(d.text);
      }
    } else if (e.type === 'content_block_stop') {
      if (t.thinking && e.index === t.thinkingIdx) this.setThinking(false);
    } else if (e.type === 'message_stop') {
      this.setThinking(false);
    }
  }

  onAssistant(ev) {
    const t = this.turn;
    if (!t || ev.parent_tool_use_id) return;
    const m = ev.message || {};
    const content = Array.isArray(m.content) ? m.content : [];
    const streamed = m.id && t.streamed.has(m.id);
    for (const b of content) {
      if (b.type === 'text' && typeof b.text === 'string' && !streamed) {
        this.text(b.text); // partial messages missing for this one: the whole block at once
      } else if (b.type === 'tool_use' && b.id && !t.tools.has(b.id)) {
        t.tools.add(b.id);
        this.emitTurn({ type: 'tool', toolId: String(b.id), name: String(b.name || ''), input: b.input && typeof b.input === 'object' ? b.input : {} });
      }
    }
  }

  onUser(ev) {
    const t = this.turn;
    if (!t || ev.parent_tool_use_id) return;
    const content = ev.message && Array.isArray(ev.message.content) ? ev.message.content : [];
    for (const b of content) {
      if (b.type !== 'tool_result' || !t.tools.has(b.tool_use_id) || t.done.has(b.tool_use_id)) continue;
      t.done.add(b.tool_use_id);
      const ok = b.is_error !== true;
      // The answer on screen was no (or never came): not a failure, the chat says "not approved".
      const declined = !ok && NOT_APPROVED.test(resultText(b.content));
      this.emitTurn({ type: 'tool-done', toolId: String(b.tool_use_id), ok, ...(declined ? { declined: true } : {}) });
    }
  }

  onResult(ev) {
    const t = this.turn;
    if (typeof ev.session_id === 'string' && ev.session_id) this.sessionId = ev.session_id;
    const total = Number(ev.total_cost_usd) || 0;
    const costUsd = total >= this.costSeen ? total - this.costSeen : total;
    this.costSeen = total;
    const u = ev.usage || {};
    this.emit('result', { subtype: ev.subtype, isError: ev.is_error === true, totalCostUsd: total, costUsd, durationMs: ev.duration_ms, numTurns: ev.num_turns, tokens: { input: u.input_tokens || 0, output: u.output_tokens || 0, cacheRead: u.cache_read_input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0 } });
    if (!t) return; // a result nobody waits for (a turn already given up)
    const ok = ev.is_error !== true && (!ev.subtype || ev.subtype === 'success');
    // Nothing streamed (no partial messages): the result is the reply.
    if (ok && !t.text && typeof ev.result === 'string' && ev.result.trim()) this.text(ev.result);
    this.finishTurn({ ok: ok && !t.stopped, costUsd, error: ok || t.stopped ? null : explainError(ev.result || (ev.errors || []).join(' '), ev.subtype) });
  }

  finishTurn(r) {
    const t = this.turn;
    if (!t) return;
    this.turn = null;
    clearTimeout(t.grace);
    clearTimeout(this.watchdog);
    if (t.thinking) this.emitTurn({ type: 'thinking', on: false });
    for (const p of this.perms.values()) {
      p.answered = true;
      p.ac.abort(); // a question left on screen from this turn is moot now
    }
    this.perms.clear();
    t.resolve({ ok: false, text: t.text, error: null, costUsd: 0, ...r, stopped: t.stopped, sessionId: this.sessionId });
  }

  // ---------------------------------------------------------------- control protocol

  onControlRequest(ev) {
    const id = ev.request_id;
    const req = ev.request || {};
    if (req.subtype !== 'can_use_tool') {
      this.write({ type: 'control_response', response: { subtype: 'error', request_id: id, error: 'not supported' } });
      return;
    }
    const entry = { ac: new AbortController(), answered: false };
    this.perms.set(id, entry);
    const ask = typeof this.permission === 'function' ? this.permission : async () => ({ behavior: 'deny', message: 'Nobody can approve this here.' });
    Promise.resolve()
      .then(() => ask(req, { signal: entry.ac.signal }))
      .catch(() => ({ behavior: 'deny', message: 'The permission check failed.' }))
      .then((answer) => {
        if (entry.answered) return; // withdrawn, stopped, or the turn is over
        entry.answered = true;
        this.perms.delete(id);
        const input = req.input && typeof req.input === 'object' ? req.input : {};
        const allow = answer && answer.behavior === 'allow';
        this.respondPermission(id, allow ? { behavior: 'allow', updatedInput: answer.updatedInput || input } : { behavior: 'deny', message: (answer && answer.message) || 'Not approved on screen: the answer was no.' });
        if (this.turn) this.armWatchdog(); // waiting for an answer on screen is not Claude going quiet
      });
  }

  respondPermission(id, response) {
    this.write({ type: 'control_response', response: { subtype: 'success', request_id: id, response } });
  }

  onControlCancel(ev) {
    const p = this.perms.get(ev.request_id);
    if (!p) return;
    p.answered = true;
    this.perms.delete(ev.request_id);
    p.ac.abort();
  }

  // No output for watchdogMs during a turn means Claude Code is stuck: the process goes, the turn fails.
  armWatchdog() {
    clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => {
      const t = this.turn;
      if (!t) return;
      if ([...this.perms.values()].some((p) => !p.answered)) return this.armWatchdog(); // a question is waiting on screen
      this.log('claude went quiet during a turn: killed');
      const child = this.child;
      this.finishTurn({ ok: false, error: `Claude Code went quiet for ${Math.round(this.watchdogMs / 60_000) || 1} minutes, so I stopped it.` });
      if (child === this.child) this.kill();
    }, this.watchdogMs);
  }
}

module.exports = { ClaudeHost, claudeArgs, claudeEnv, findClaude, lineSplitter, explainError, DISALLOWED, PERMISSION_MODES, NOT_APPROVED, resultText };
