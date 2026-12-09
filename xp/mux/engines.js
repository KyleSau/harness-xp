// The engine: a headless Claude Code run (claude -p), on whatever sign-in Claude Code has on this PC.
//
// runLeg({model, prompt, ...}) resolves { ok, text, ms, costUsd, tokens, sessionId, steps, error } and never
// throws for a failed run. It rejects only when cancelled through opts.signal.
//
// Nothing in this app talks to the network itself. Claude Code does (the model calls, and its own web tools when
// a task uses them), and it is the only program the engine starts.
'use strict';

const { spawn, spawnSync, execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** Splits a byte stream on LF only (JSON lines may carry U+2028 inside strings, which readline would split on). */
function lineSplitter(onLine) {
  let buf = '';
  return {
    push(chunk) {
      buf += chunk;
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

function runChild({ cmd, args, cwd, env, stdin, onLine, onErrLine, onSpawn, signal, timeoutMs }) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    // Cancelled before it began: nothing is started.
    if (signal && signal.aborted) {
      reject(new Error('cancelled'));
      return;
    }
    let child;
    try {
      child = spawn(cmd, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: -1, stderr: String(err.message || err), ms: 0, timedOut: false });
      return;
    }
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let timer = null;
    const split = lineSplitter(onLine || (() => {}));
    const errSplit = lineSplitter(onErrLine || (() => {}));
    const finish = (value, isError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (isError) reject(value);
      else resolve(value);
    };
    // A program that cannot be started says so through this event, a moment after spawn() has returned. Nothing
    // below may leave before somebody listens for it: an "error" event nobody hears ends the whole app.
    child.on('error', (err) => finish({ code: -1, stderr: err.message, ms: Date.now() - started, timedOut }));
    if (onSpawn && child.pid) {
      try {
        onSpawn(child.pid);
      } catch {
        /* the caller's own bookkeeping; the run goes on */
      }
    }
    // A run may have children of its own (commands it started), so the whole tree goes.
    const kill = () => {
      try {
        if (process.platform === 'win32' && child.pid) {
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => child.kill());
        } else {
          child.kill();
        }
      } catch {
        /* already gone */
      }
    };
    timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutMs || 20 * 60_000);
    function onAbort() {
      kill();
      finish(new Error('cancelled'), true);
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => split.push(d));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => {
      stderr = (stderr + d).slice(-4000);
      errSplit.push(d);
    });
    child.on('close', (code) => {
      split.flush();
      errSplit.flush();
      finish({ code, stderr, ms: Date.now() - started, timedOut });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(stdin || '');
  });
}

const failed = (ms, error, extra) => ({ ok: false, text: '', ms, costUsd: 0, tokens: 0, steps: [], error, ...extra });

// Electron's own switches. Whatever started this app may have set them (a VS Code terminal sets the first), and they
// would change how a program started from here runs. They are not part of this PC's configuration.
const ELECTRON_VARS = /^(ELECTRON_RUN_AS_NODE|ELECTRON_NO_ATTACH_CONSOLE|CHROME_CRASHPAD_PIPE_NAME)$/i;
// What a Claude Code session sets for the programs it starts: that session's id, effort, messaging socket and its
// token. They are only there when this app was itself started from inside a Claude Code session (CLAUDECODE is
// set), and they describe that session, not this PC. (clippy\lib\claude-host.js has the same list.)
const SESSION_VARS = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_AGENT_SDK_VERSION|CLAUDE_CODE_(ENTRYPOINT|SESSION_ID|SESSION_ATTENDED|CHILD_SESSION|CHILD_NOTES_DIR|MESSAGING_SOCKET|MESSAGING_TOKEN|EXECPATH|EMIT_STARTUP_TIMING|STARTUP_FAILURE_RESULTS|STARTER_READS_FOLDER_SETTINGS|HOST_HONORS_DEFAULT_TO_NO_IN_DIFF|ENABLE_SDK_FILE_CHECKPOINTING|QUESTION_PREVIEW_FORMAT|ENABLE_TASKS|SSE_PORT))$/i;

/**
 * The environment Claude Code is started with: this PC's own, handed on as it is. Keys, tokens, helpers, proxy and
 * cloud provider settings all pass through untouched, so Claude Code signs in here exactly as it does in a terminal
 * on this PC. Left out: Electron's own switches, and (only when this app was started from inside a Claude Code
 * session) that session's own variables, which would tie every run here to it.
 */
function claudeEnv(base = process.env) {
  const nested = Object.keys(base).some((k) => /^CLAUDECODE$/i.test(k));
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    if (ELECTRON_VARS.test(k) || (nested && SESSION_VARS.test(k))) continue;
    env[k] = v;
  }
  return env;
}

// ------------------------------------------------------------------ Claude Code

const PERMISSION_MODES = ['auto', 'acceptEdits', 'manual', 'plan', 'dontAsk'];

// What `claude --help` printed, per copy of Claude Code. It says which flags that build knows: a build that is
// older than this app would refuse to start over a flag it has never heard of.
const helps = new Map();
function claudeHelp(claudePath) {
  if (!claudePath) return '';
  if (!helps.has(claudePath)) {
    let text = '';
    try {
      text = String(spawnSync(claudePath, ['--help'], { encoding: 'utf8', timeout: 15_000, windowsHide: true }).stdout || '');
    } catch {
      text = '';
    }
    helps.set(claudePath, text);
  }
  return helps.get(claudePath);
}
/** Reads the help text ahead of the first run, without holding anything up. */
function warmClaudeHelp(claudePath) {
  if (!claudePath || helps.has(claudePath)) return;
  execFile(claudePath, ['--help'], { encoding: 'utf8', timeout: 15_000, windowsHide: true }, (err, stdout) => {
    if (!helps.has(claudePath)) helps.set(claudePath, err ? '' : String(stdout || ''));
  });
}
/** has('--flag'): whether this build knows it. With no help text to go by, every flag is taken as known. */
function flagCheck(o = {}) {
  const help = typeof o.help === 'string' ? o.help : claudeHelp(o.claudePath);
  return (flag) => !help || help.includes(flag);
}

const toolNames = (list) => (Array.isArray(list) ? list.filter((t) => typeof t === 'string' && /^[A-Za-z0-9_]{1,60}$/.test(t)) : []);

// What a read-only run may use (names a build does not have are ignored by it), and what it must not.
const READ_TOOLS = ['Read', 'Glob', 'Grep', 'LS', 'NotebookRead', 'WebFetch', 'WebSearch', 'TodoWrite'];
const WRITE_TOOLS = ['Edit', 'Write', 'NotebookEdit', 'Bash', 'PowerShell'];
// What no run from this app gets, whatever its mode: Claude Code's tools that act outside the run or outside this
// PC. They set up work for later or start it somewhere else (the Cron tools, RemoteTrigger, ScheduleWakeup,
// Workflow), send something to a phone, another session or another project (PushNotification, SendMessage,
// ListAgents, FetchInboxMessage, SendUserFile, SendToProject, SendToProjectContext), or publish (the Artifact
// tools, DesignSync). Nobody watches a run here, so nobody would be there to say yes to any of that.
const OUTWARD_TOOLS = [
  'CronCreate',
  'CronDelete',
  'CronList',
  'RemoteTrigger',
  'ScheduleWakeup',
  'Workflow',
  'PushNotification',
  'SendMessage',
  'ListAgents',
  'FetchInboxMessage',
  'SendUserFile',
  'SendToProject',
  'SendToProjectContext',
  'Artifact',
  'ArtifactData',
  'ArtifactComments',
  'ArtifactCheck',
  'DesignSync',
];
const unique = (list) => [...new Set(list)];

/**
 * The flags every headless run here shares.
 *   permissionMode  how Claude Code decides what a run may do by itself ("auto" unless apps.json says otherwise).
 *                   Nobody is there to answer a question, so anything that would ask is refused.
 *   mcp             "none" (the default): no MCP server set up on this PC is loaded and Claude in Chrome is off,
 *                   so a run has Claude Code's own tools and nothing else. "claude-code": whatever Claude Code
 *                   is set up with.
 *   claudePath      which copy of Claude Code, to leave out flags it does not know (or `help`: its help text).
 */
function claudeBase(o = {}) {
  const has = flagCheck(o);
  const mode = PERMISSION_MODES.includes(o.permissionMode) ? o.permissionMode : 'auto';
  const args = ['--permission-mode', mode];
  if (has('--permission-prompts')) args.push('--permission-prompts', 'none');
  if (o.mcp !== 'claude-code') {
    if (has('--strict-mcp-config')) args.push('--strict-mcp-config');
    if (has('--no-chrome')) args.push('--no-chrome'); // the browser extension is a tool server too
  }
  return args;
}

/**
 * The tools a run is started without: OUTWARD_TOOLS, and what apps.json switches off for every run (`disallowed`,
 * say WebFetch and WebSearch). One value for --disallowedTools; a build ignores the names it does not have.
 */
function toolsOff(disallowed, more = []) {
  return unique([...more, ...OUTWARD_TOOLS, ...toolNames(disallowed)]).join(',');
}

/**
 * The flags of a run that is to have no tools at all (a judge, a merge, the usage report). A build that has no
 * --tools flag is told each tool it must not have, by name, in its place. o: { claudePath | help, disallowed? }.
 */
function noTools(o = {}) {
  if (flagCheck(o)('--tools')) return ['--tools', ''];
  return ['--disallowedTools', toolsOff(o.disallowed, [...WRITE_TOOLS, ...READ_TOOLS, 'Task', 'Agent'])];
}

function claudeArgs(o) {
  const has = flagCheck(o);
  const args = ['-p', '--model', o.model, '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
  if (o.effort && has('--effort')) args.push('--effort', o.effort);
  args.push(...claudeBase(o));
  const off = toolNames(o.disallowed);
  if (o.tools === 'none') args.push(...noTools(o));
  else if (o.tools === 'read' && has('--tools')) {
    // A read-only run is given the tools that look, by name, and no others: whatever else this build of Claude
    // Code has (tools that change files, run commands, start other agents, publish or schedule) is not there.
    args.push('--tools', READ_TOOLS.filter((t) => !off.includes(t)).join(','));
  } else {
    // A run that may change things keeps Claude Code's working tools and loses the outward ones. (Also the
    // read-only run on a build without --tools: it loses the tools known to change things or run commands too.)
    args.push('--disallowedTools', toolsOff(off, o.tools === 'read' ? WRITE_TOOLS : []));
  }
  if (o.resume) args.push('--resume', o.resume);
  else if (!o.persist && has('--no-session-persistence')) args.push('--no-session-persistence');
  if (o.appendSystem) args.push('--append-system-prompt', o.appendSystem);
  return args;
}

/** Folds Claude Code's stream-json records into text deltas, tool steps, plan usage and the final result. */
function claudeFolder(onEvent) {
  const state = { final: null, lastText: '', steps: [], streamed: false };
  const byId = new Map();
  return {
    state,
    line(line) {
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (ev.type === 'stream_event') {
        const d = ev.event && ev.event.delta;
        if (ev.event && ev.event.type === 'content_block_delta' && d && d.type === 'text_delta' && d.text) {
          state.streamed = true;
          onEvent({ type: 'text', delta: d.text });
        }
        return;
      }
      if (ev.type === 'rate_limit_event' && ev.rate_limit_info) {
        // Every run reports where the plan's windows stand (5-hour, weekly, and a model's own window if it has one).
        onEvent({ type: 'usage', info: ev.rate_limit_info });
        return;
      }
      const content = ev.message && ev.message.content;
      if (ev.type === 'assistant' && Array.isArray(content)) {
        for (const b of content) {
          if (b.type === 'tool_use') {
            const step = { name: String(b.name), input: clip(JSON.stringify(b.input || {}), 300) };
            state.steps.push(step);
            if (b.id) byId.set(String(b.id), step);
            onEvent({ type: 'tool', name: step.name, input: step.input });
          } else if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
            state.lastText = b.text;
            if (!state.streamed) onEvent({ type: 'text', delta: b.text });
            else onEvent({ type: 'text-break' });
          }
        }
      } else if (ev.type === 'user' && Array.isArray(content)) {
        for (const b of content) {
          if (b.type === 'tool_result' && b.tool_use_id) {
            const step = byId.get(String(b.tool_use_id));
            if (step) step.error = b.is_error === true;
          }
        }
      } else if (ev.type === 'result') {
        state.final = ev;
      }
    },
  };
}

async function runClaude(o) {
  const onEvent = o.onEvent || (() => {});
  if (!o.claudePath || !fs.existsSync(o.claudePath)) return failed(0, 'Claude Code was not found on this PC. Install it, or set "claudePath" in apps.json.');
  const fold = claudeFolder(onEvent);
  const r = await runChild({
    cmd: o.claudePath,
    args: claudeArgs(o),
    cwd: o.cwd,
    env: claudeEnv(),
    stdin: o.prompt,
    onLine: (l) => fold.line(l),
    onSpawn: o.onSpawn,
    signal: o.signal,
    timeoutMs: o.timeoutMs,
  });
  const f = fold.state.final;
  if (!f) {
    return failed(r.ms, r.timedOut ? 'timed out' : clip(r.stderr.trim() || 'Claude Code exited without a result', 500), { text: fold.state.lastText, steps: fold.state.steps });
  }
  const u = f.usage || {};
  const ok = f.is_error !== true && f.subtype !== 'error_max_turns';
  return {
    ok,
    text: String(f.result != null ? f.result : fold.state.lastText || ''),
    ms: r.ms,
    costUsd: Number(f.total_cost_usd) || 0,
    tokens: (Number(u.input_tokens) || 0) + (Number(u.output_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0),
    sessionId: typeof f.session_id === 'string' ? f.session_id : undefined,
    steps: fold.state.steps,
    error: ok ? undefined : clip(String(f.result || f.subtype || 'error'), 500),
  };
}

// ------------------------------------------------------------------ one door

/**
 * opts: model, prompt, cwd, tools 'all' | 'read' | 'none', effort?, appendSystem?, resume?, persist?, signal?,
 *       timeoutMs?, onEvent?, onSpawn?, paths { claude, permissionMode?, mcp?, disallowed? }, run? (test seam).
 */
function runLeg(opts) {
  const base = { ...opts, tools: opts.tools || 'none' };
  if (opts.run) return opts.run(base); // test seam
  if (opts.engine && opts.engine !== 'claude') return Promise.resolve(failed(0, `unknown engine ${opts.engine}`));
  const paths = opts.paths || {};
  return runClaude({ ...base, claudePath: paths.claude, permissionMode: paths.permissionMode, mcp: paths.mcp, disallowed: paths.disallowed });
}

/**
 * Where Claude Code is on this PC: PATH, the native installer's folder, the editor extension (newest build), then
 * the copy inside a global npm install. Returns '' when none is found.
 */
function findClaude(env = process.env, home = os.homedir()) {
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const there = (p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  };
  for (const dir of String(env.PATH || env.Path || '').split(path.delimiter)) {
    if (dir && there(path.join(dir, exe))) return path.join(dir, exe);
  }
  const local = path.join(home, '.local', 'bin', exe);
  if (there(local)) return local;
  for (const editor of ['.vscode', '.vscode-insiders', '.cursor']) {
    const ext = path.join(home, editor, 'extensions');
    try {
      const builds = fs
        .readdirSync(ext)
        .filter((d) => d.startsWith('anthropic.claude-code-'))
        .map((d) => ({ d, v: (d.match(/(\d+)\.(\d+)\.(\d+)/) || []).slice(1).map(Number) }))
        .sort((a, b) => b.v[0] - a.v[0] || b.v[1] - a.v[1] || b.v[2] - a.v[2]);
      for (const b of builds) {
        const p = path.join(ext, b.d, 'resources', 'native-binary', exe);
        if (there(p)) return p;
      }
    } catch {
      /* that editor is not installed */
    }
  }
  const npmRoot = path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm', 'node_modules', '@anthropic-ai');
  try {
    for (const pkg of fs.readdirSync(npmRoot).filter((d) => d.startsWith('claude-code'))) {
      for (const rel of [exe, path.join('bin', exe), path.join('vendor', exe)]) {
        const p = path.join(npmRoot, pkg, rel);
        if (there(p)) return p;
      }
    }
  } catch {
    /* no global npm install */
  }
  return '';
}

module.exports = { runLeg, runChild, lineSplitter, claudeArgs, claudeBase, claudeEnv, claudeFolder, claudeHelp, warmClaudeHelp, toolNames, toolsOff, noTools, findClaude, PERMISSION_MODES, READ_TOOLS, WRITE_TOOLS, OUTWARD_TOOLS };
