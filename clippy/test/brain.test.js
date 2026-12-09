// The brain, driven against test/fake-claude.js (a stand-in for claude.exe that speaks the same protocol): turns and
// their events, what Claude Code is started with (arguments, folder, environment), permission questions, Stop,
// settings changes, and the failures a person can meet. No real Claude Code, no network.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Brain, describeTool, sessionKey, sessionLabel } = require('../lib/brain');
const { Settings, CLAUDE_MODELS } = require('../lib/settings');
const { Approvals } = require('../lib/approvals');
const persona = require('../lib/persona');
const { ClaudeHost, claudeArgs, claudeEnv, findClaude, lineSplitter, explainError, DISALLOWED, PERMISSION_MODES } = require('../lib/claude-host');

const FAKE = path.join(__dirname, 'fake-claude.js');
const HAIKU = 'claude-haiku-5-5';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const same = (a, b) => fs.realpathSync(a).toLowerCase() === fs.realpathSync(b).toLowerCase();

async function until(fn, what, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(15);
  }
}

/** A brain on the fake CLI, in a temp folder of its own. */
function rig(t, { set = null, brain: extra = {}, approvals: apOpts } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clippy-brain-'));
  const settings = new Settings(path.join(dir, 'settings.json'));
  if (set) settings.set(set);
  const approvals = new Approvals(apOpts);
  const logFile = path.join(dir, 'fake.log');
  const lines = [];
  const brain = new Brain({
    settings,
    approvals,
    paths: { data: dir, work: path.join(dir, 'work') },
    log: (l) => lines.push(l),
    claudeExe: process.execPath,
    claudeArgs: [FAKE],
    env: { FAKE_CLAUDE_LOG: logFile },
    applyDelayMs: 20,
    stopGraceMs: 400,
    ...extra,
  });
  const events = [];
  const asks = [];
  brain.on('event', (ev) => events.push(ev));
  approvals.on('ask', (a) => asks.push(a));
  const records = () => {
    try {
      return fs
        .readFileSync(logFile, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  const starts = () => records().filter((r) => r.t === 'argv');
  const done = (id) => until(() => events.find((e) => e.type === 'done' && e.turn === id), `turn ${id} to end`);
  const ask = (n = 1) => until(() => asks[n - 1], `question ${n}`);
  const of = (id, ...types) => events.filter((e) => e.turn === id && types.includes(e.type));
  t.after(async () => {
    brain.close();
    approvals.cancelAll();
    await sleep(300); // the fake CLI is gone before its folder is
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      /* a temp folder left behind is no failure */
    }
  });
  return { dir, work: path.join(dir, 'work'), settings, approvals, brain, events, asks, lines, records, starts, done, ask, of };
}

const valueAfter = (argv, flag) => {
  const i = argv.indexOf(flag);
  return i < 0 ? undefined : argv[i + 1];
};

// ------------------------------------------------------------------ a turn, and what Claude Code is started with

test('a typed turn: the events in order, the reply, and how Claude Code was started', async (t) => {
  const r = rig(t);
  const id = r.brain.say('hello');
  assert.equal(id, 1);
  const end = await r.done(id);
  assert.equal(end.ok, true);
  assert.equal(end.text, 'Hi there.');
  assert.equal(end.stopped, false);
  assert.deepEqual(
    r.of(id, 'turn', 'delta', 'done').map((e) => (e.type === 'done' ? 'done' : `${e.type}:${e.text}`)),
    ['turn:hello', 'delta:Hi ', 'delta:there.', 'done'],
  );

  const [start] = r.starts();
  assert.equal(r.starts().length, 1);
  const { argv } = start;
  assert.equal(argv[0], '-p');
  assert.equal(valueAfter(argv, '--input-format'), 'stream-json');
  assert.equal(valueAfter(argv, '--output-format'), 'stream-json');
  assert.equal(valueAfter(argv, '--permission-prompt-tool'), 'stdio');
  assert.equal(valueAfter(argv, '--permission-mode'), 'auto');
  assert.equal(valueAfter(argv, '--model'), 'claude-sonnet-5-5');
  assert.equal(valueAfter(argv, '--effort'), 'medium');
  // No MCP servers at all, and Claude in Chrome off.
  assert.ok(argv.includes('--strict-mcp-config'));
  assert.ok(argv.includes('--no-chrome'));
  for (const gone of ['--mcp-config', '--setting-sources', '--add-dir', '--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--resume']) {
    assert.ok(!argv.includes(gone), `${gone} must not be passed`);
  }
  // --disallowedTools takes every plain argument after it: it is last, with one value.
  assert.deepEqual(argv.slice(-2), ['--disallowedTools', DISALLOWED.join(',')]);
  assert.ok(valueAfter(argv, '--append-system-prompt').includes(r.work));

  // It runs in the default work folder, which was made for it.
  assert.ok(fs.statSync(r.work).isDirectory());
  assert.ok(same(start.cwd, r.work));
  assert.deepEqual(r.brain.claudeInfo.mcpServers, []);
  assert.equal(r.brain.claudeInfo.permissionMode, 'auto');
  const st = r.brain.status();
  assert.equal(st.ready, true);
  assert.equal(st.busy, false);
  assert.equal(st.work, r.work);
  assert.equal(st.workIsDefault, true);
  assert.ok(r.lines.some((l) => /claude ready: 3 tools, MCP servers: none, permission mode auto/.test(l)));
});

test('nothing to send is no turn', (t) => {
  const r = rig(t);
  assert.equal(r.brain.say('   '), null);
  assert.equal(r.brain.say(null), null);
  assert.equal(r.starts().length, 0);
});

test('settings.json picks the permission mode and lets Claude Code keep its own MCP servers', async (t) => {
  const r = rig(t, { set: { permissionMode: 'manual', mcpServers: 'claude-code' } });
  await r.done(r.brain.say('hello'));
  const { argv } = r.starts()[0];
  assert.equal(valueAfter(argv, '--permission-mode'), 'manual');
  assert.ok(!argv.includes('--strict-mcp-config'));
  assert.ok(!argv.includes('--no-chrome'));
  assert.ok(!argv.includes('--mcp-config'));
  assert.deepEqual(r.brain.claudeInfo.mcpServers, ['from-settings']);
  assert.equal(r.brain.claudeInfo.permissionMode, 'manual');
});

test('the work folder: a chosen one is used, a change is a new conversation, a missing one is said plainly', async (t) => {
  const r = rig(t);
  const other = path.join(r.dir, 'project');
  fs.mkdirSync(other);
  await r.done(r.brain.say('hello'));
  assert.ok(r.starts()[0] && same(r.starts()[0].cwd, r.work));

  // Picked in Settings while idle: Claude Code is started again there, as a new conversation.
  r.settings.set({ workFolder: other });
  await until(() => r.starts().length === 2, 'the restart in the new folder');
  const second = await r.done(r.brain.say('hello'));
  assert.equal(second.ok, true);
  assert.equal(r.starts().length, 2);
  assert.ok(same(r.starts()[1].cwd, other));
  assert.ok(!r.starts()[1].argv.includes('--resume'));
  assert.ok(valueAfter(r.starts()[1].argv, '--append-system-prompt').includes(other));
  assert.equal(r.brain.status().work, other);
  assert.equal(r.brain.status().workIsDefault, false);

  // A folder that is gone: no start, and the reason in words.
  r.settings.set({ workFolder: path.join(r.dir, 'gone') });
  const third = await r.done(r.brain.say('hello'));
  assert.equal(third.ok, false);
  assert.match(third.error, /^The work folder is not there: .*gone\. Pick another one in Settings\.$/);
  assert.equal(r.starts().length, 2);

  // Back to the default folder: it works again, as a new conversation.
  r.settings.set({ workFolder: '' });
  const fourth = await r.done(r.brain.say('hello'));
  assert.equal(fourth.ok, true);
  assert.equal(r.starts().length, 3);
  assert.ok(same(r.starts()[2].cwd, r.work));
  assert.ok(!r.starts()[2].argv.includes('--resume'));
});

test('a new model or effort restarts Claude Code and carries the conversation on', async (t) => {
  const r = rig(t);
  await r.done(r.brain.say('hello'));
  const session = r.brain.status().sessionId;
  assert.ok(session);
  r.settings.set({ claudeModel: HAIKU, effort: 'low' });
  await until(() => r.starts().length === 2, 'the restart');
  const { argv } = r.starts()[1];
  assert.equal(valueAfter(argv, '--model'), HAIKU);
  assert.equal(valueAfter(argv, '--effort'), 'low');
  assert.equal(valueAfter(argv, '--resume'), session);
  assert.deepEqual(argv.slice(-2), ['--disallowedTools', DISALLOWED.join(',')]);
  const end = await r.done(r.brain.say('hello'));
  assert.equal(end.ok, true);
  assert.equal(r.starts().length, 2);
  // A setting that is not the brain's (the hotkey) restarts nothing.
  r.settings.set({ hotkeys: { chat: 'Control+Alt+K' } });
  await sleep(150);
  assert.equal(r.starts().length, 2);
});

test('New Chat forgets the conversation; warm starts Claude Code before the first turn', async (t) => {
  const r = rig(t);
  assert.equal(await r.brain.warm(), true);
  assert.equal(r.brain.status().ready, true);
  await until(() => r.starts().length === 1, 'the warm start'); // the process is up; no turn was sent
  await r.done(r.brain.say('hello'));
  assert.equal(r.starts().length, 1);
  r.brain.reset();
  assert.equal(r.brain.status().sessionId, null);
  const end = await r.done(r.brain.say('hello'));
  assert.equal(end.ok, true);
  const last = r.starts().pop();
  assert.ok(!last.argv.includes('--resume'));
});

test('a saved conversation that is gone starts fresh, once', async (t) => {
  const r = rig(t);
  r.brain.sessionId = 'missing-session';
  const end = await r.done(r.brain.say('hello'));
  assert.equal(end.ok, true);
  assert.equal(end.text, 'Hi there.');
  const starts = r.starts();
  assert.equal(starts.length, 2);
  assert.equal(valueAfter(starts[0].argv, '--resume'), 'missing-session');
  assert.ok(!starts[1].argv.includes('--resume'));
});

// ------------------------------------------------------------------ the environment

test("Claude Code gets this PC's environment as it is, minus Electron's own switches", async (t) => {
  const keep = {};
  const put = { CLIPPY_TEST_PASSES: '1', ELECTRON_RUN_AS_NODE: '1' };
  if (process.env.ANTHROPIC_API_KEY === undefined) put.ANTHROPIC_API_KEY = 'not-a-real-key';
  for (const [k, v] of Object.entries(put)) {
    keep[k] = process.env[k];
    process.env[k] = v;
  }
  t.after(() => {
    for (const [k, v] of Object.entries(keep)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const r = rig(t);
  await r.done(r.brain.say('hello'));
  const names = r.starts()[0].env;
  assert.ok(names.includes('ANTHROPIC_API_KEY'), 'a key in the environment is handed on');
  assert.ok(names.includes('CLIPPY_TEST_PASSES'));
  assert.ok(!names.includes('ELECTRON_RUN_AS_NODE'));
});

test('claudeEnv: everything passes through except Electron switches and a parent session', () => {
  const base = {
    Path: 'C:\\Windows',
    ANTHROPIC_API_KEY: 'k',
    ANTHROPIC_AUTH_TOKEN: 't',
    ANTHROPIC_BASE_URL: 'u',
    CLAUDE_CODE_USE_BEDROCK: '1',
    CLAUDE_CODE_USE_VERTEX: '1',
    CLAUDE_CODE_OAUTH_TOKEN: 'o',
    CLAUDE_CONFIG_DIR: 'c',
    AWS_PROFILE: 'p',
    HTTPS_PROXY: 'h',
    NODE_EXTRA_CA_CERTS: 'n',
    CLAUDE_CODE_ENTRYPOINT: 'set-by-hand',
  };
  const electron = { ELECTRON_RUN_AS_NODE: '1', ELECTRON_NO_ATTACH_CONSOLE: '1', CHROME_CRASHPAD_PIPE_NAME: 'x' };
  // A normal start: only Electron's own are left out.
  assert.deepEqual(claudeEnv({}, { ...base, ...electron }), base);
  // Started from inside a Claude Code session: that session's own variables are left out too, nothing else.
  const session = { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 's', CLAUDE_CODE_MESSAGING_TOKEN: 'm', CLAUDE_CODE_MESSAGING_SOCKET: 'k', CLAUDE_EFFORT: 'max', CLAUDE_PID: '1' };
  const { CLAUDE_CODE_ENTRYPOINT: _entry, ...rest } = base;
  assert.deepEqual(claudeEnv({}, { ...base, ...electron, ...session }), rest);
  // What the caller adds wins.
  assert.deepEqual(claudeEnv({ A: '2', B: '3' }, { A: '1' }), { A: '2', B: '3' });
  // The real environment: nothing but those names is dropped.
  const real = claudeEnv();
  for (const k of Object.keys(process.env)) {
    if (!(k in real)) assert.match(k, /^(ELECTRON_|CHROME_CRASHPAD_|CLAUDE)/i, `${k} was dropped`);
  }
});

test('claudeArgs: the permission mode, the MCP choice, and the order', () => {
  const base = { model: 'm', effort: 'low' };
  for (const mode of PERMISSION_MODES) assert.equal(valueAfter(claudeArgs({ ...base, permissionMode: mode }), '--permission-mode'), mode);
  assert.deepEqual(PERMISSION_MODES, ['auto', 'acceptEdits', 'manual', 'plan']);
  // A mode that skips every question, a typo, or nothing: auto.
  for (const mode of ['bypassPermissions', 'dontAsk', 'AUTO', '', undefined, 7]) assert.equal(valueAfter(claudeArgs({ ...base, permissionMode: mode }), '--permission-mode'), 'auto');
  const none = claudeArgs({ ...base, mcpServers: 'none' });
  assert.ok(none.includes('--strict-mcp-config') && none.includes('--no-chrome') && !none.includes('--mcp-config'));
  const anything = claudeArgs({ ...base, mcpServers: 'whatever' });
  assert.ok(anything.includes('--strict-mcp-config'));
  const own = claudeArgs({ ...base, mcpServers: 'claude-code' });
  assert.ok(!own.includes('--strict-mcp-config') && !own.includes('--no-chrome'));
  const resumed = claudeArgs({ ...base, resume: 'abc', appendSystemPrompt: 'text' });
  assert.equal(valueAfter(resumed, '--resume'), 'abc');
  assert.equal(valueAfter(resumed, '--append-system-prompt'), 'text');
  assert.deepEqual(resumed.slice(-2), ['--disallowedTools', DISALLOWED.join(',')]);
  assert.ok(resumed.indexOf('--resume') < resumed.indexOf('--disallowedTools'));
  for (const a of claudeArgs(base)) assert.equal(typeof a, 'string');
  // Nothing about a person or one PC in the tool list.
  for (const name of DISALLOWED) assert.match(name, /^[A-Z][A-Za-z]+$/);
});

// ------------------------------------------------------------------ permission questions

test('a tool that needs an OK: the question, Allow, and the reply after it', async (t) => {
  const r = rig(t);
  const id = r.brain.say('tool Get-Date');
  const ask = await r.ask();
  assert.equal(ask.kind, 'permission');
  assert.equal(ask.title, 'Clippy wants to run a PowerShell command');
  assert.deepEqual(ask.lines, [
    { label: 'Tool', value: 'PowerShell' },
    { label: 'Details', value: 'Get-Date' },
  ]);
  assert.deepEqual(
    ask.buttons.map((b) => b.id),
    ['yes', 'session', 'no'],
  );
  assert.equal(ask.buttons[0].label, 'Allow');
  assert.equal(ask.buttons[2].label, "Don't allow");
  assert.equal(r.brain.status().busy, true);
  assert.equal(r.approvals.answer(ask.id, 'yes', 'chat'), true);
  const end = await r.done(id);
  assert.equal(end.ok, true);
  assert.equal(end.text, 'Let me check.\n\nIt is Saturday.');
  const [tool] = r.of(id, 'tool');
  assert.equal(tool.name, 'PowerShell');
  assert.equal(tool.label, 'Running a PowerShell command');
  assert.equal(tool.kind, 'shell');
  assert.deepEqual(r.of(id, 'tool-done'), [{ type: 'tool-done', turn: id, toolId: tool.toolId, ok: true }]);
  assert.equal(r.of(id, 'break').length, 1);
  const answer = r.records().find((x) => x.t === 'permission-answer');
  assert.equal(answer.resp.response.behavior, 'allow');
  assert.deepEqual(answer.resp.response.updatedInput, { command: 'Get-Date' });
});

test("Don't allow: nothing runs, the tool reads as not approved, the turn still ends well", async (t) => {
  const r = rig(t);
  const id = r.brain.say('tool Remove-Item x');
  const ask = await r.ask();
  assert.equal(ask.lines[1].value, 'Remove-Item x');
  r.approvals.answer(ask.id, 'no', 'clippy');
  const end = await r.done(id);
  assert.equal(end.ok, true);
  assert.equal(end.text, "Let me check.\n\nOK, I won't.");
  assert.deepEqual(
    r.of(id, 'tool-done').map((e) => [e.ok, e.declined]),
    [[false, true]],
  );
  const answer = r.records().find((x) => x.t === 'permission-answer');
  assert.equal(answer.resp.response.behavior, 'deny');
  assert.match(answer.resp.response.message, /Not approved on screen/);
});

test('no answer in time means no', async (t) => {
  const r = rig(t, { approvals: { timeoutMs: 150 } });
  const id = r.brain.say('tool Get-Date');
  await r.ask();
  const end = await r.done(id);
  assert.equal(end.text, "Let me check.\n\nOK, I won't.");
  assert.equal(r.records().find((x) => x.t === 'permission-answer').resp.response.behavior, 'deny');
  assert.equal(r.approvals.pending().length, 0);
});

test('"Allow for this chat" covers that exact command only, and New Chat forgets it', async (t) => {
  const r = rig(t);
  let id = r.brain.say('tool Get-Date');
  const first = await r.ask(1);
  assert.equal(first.buttons[1].label, 'Allow this exact command for this chat');
  r.approvals.answer(first.id, 'session', 'chat');
  assert.equal((await r.done(id)).text, 'Let me check.\n\nIt is Saturday.');
  // The same command again: no question.
  id = r.brain.say('tool Get-Date');
  assert.equal((await r.done(id)).text, 'Let me check.\n\nIt is Saturday.');
  assert.equal(r.asks.length, 1);
  // Another command: asked.
  id = r.brain.say('tool Get-Process');
  const second = await r.ask(2);
  assert.equal(second.lines[1].value, 'Get-Process');
  r.approvals.answer(second.id, 'no', 'chat');
  await r.done(id);
  // After New Chat the first command is asked about again.
  r.brain.reset();
  id = r.brain.say('tool Get-Date');
  const third = await r.ask(3);
  r.approvals.answer(third.id, 'yes', 'chat');
  assert.equal((await r.done(id)).ok, true);
});

test('a tool Claude Code approves by itself is shown working, with no question', async (t) => {
  const r = rig(t);
  const id = r.brain.say('auto');
  const end = await r.done(id);
  assert.equal(end.ok, true);
  assert.equal(r.asks.length, 0);
  assert.equal(r.of(id, 'tool').length, 1);
  assert.equal(r.of(id, 'tool-done')[0].ok, true);
});

test('other control requests are refused, and a question Claude Code withdraws closes by itself', async (t) => {
  const r = rig(t);
  let id = r.brain.say('otherctl');
  assert.equal((await r.done(id)).text, 'Fine.');
  assert.equal(r.records().find((x) => x.t === 'otherctl-answer').resp.subtype, 'error');
  const closed = [];
  r.approvals.on('closed', (c) => closed.push(c));
  id = r.brain.say('cancelperm');
  const ask = await r.ask();
  assert.equal(ask.title, 'Clippy wants to write a file');
  // The file is outside the work folder: no "for this chat" button.
  assert.deepEqual(
    ask.buttons.map((b) => b.id),
    ['yes', 'no'],
  );
  const end = await r.done(id);
  assert.equal(end.text, 'Never mind then.');
  assert.deepEqual(
    closed.map((c) => [c.answer, c.approved]),
    [['closed', false]],
  );
});

// ------------------------------------------------------------------ Stop

test('Stop ends the turn at once, and the same Claude Code takes the next one', async (t) => {
  const r = rig(t);
  const id = r.brain.say('slow one');
  await until(() => r.of(id, 'delta').length, 'the first words');
  r.brain.stop();
  const end = await r.done(id);
  assert.equal(end.stopped, true);
  assert.equal(end.ok, false);
  assert.equal(end.error, null);
  assert.equal(end.text, 'Working on it.');
  const next = await r.done(r.brain.say('hello'));
  assert.equal(next.ok, true);
  assert.equal(r.starts().length, 1);
  assert.equal(r.records().filter((x) => x.t === 'interrupt').length, 1);
});

test('a Claude Code that ignores Stop is ended, and the next turn carries the conversation on', async (t) => {
  const r = rig(t);
  const id = r.brain.say('hang');
  await until(() => r.of(id, 'delta').length, 'the first words');
  const session = r.brain.status().sessionId;
  r.brain.stop();
  assert.equal((await r.done(id)).stopped, true);
  const next = await r.done(r.brain.say('hello'));
  assert.equal(next.ok, true);
  assert.equal(r.starts().length, 2);
  assert.equal(valueAfter(r.starts()[1].argv, '--resume'), session);
});

test('Stop while a question waits: the question goes and counts as no', async (t) => {
  const r = rig(t);
  const id = r.brain.say('tool Get-Date');
  await r.ask();
  r.brain.stop();
  assert.equal(r.approvals.pending().length, 0);
  const end = await r.done(id);
  assert.equal(end.stopped, true);
  const next = await r.done(r.brain.say('hello'));
  assert.equal(next.ok, true);
});

test('Stop drops what was queued', async (t) => {
  const r = rig(t);
  const a = r.brain.say('slow');
  const b = r.brain.say('hello');
  await until(() => r.of(a, 'delta').length, 'the first words');
  assert.equal(r.brain.status().queued, 1);
  r.brain.stop();
  assert.equal((await r.done(a)).stopped, true);
  assert.equal((await r.done(b)).stopped, true);
  assert.equal(r.of(b, 'turn').length, 0);
});

// ------------------------------------------------------------------ order, thinking, failures

test('turns wait their turn', async (t) => {
  const r = rig(t);
  const a = r.brain.say('hello');
  const b = r.brain.say('hello again');
  await r.done(b);
  const order = r.events.filter((e) => e.type === 'turn' || e.type === 'done').map((e) => `${e.type}${e.turn}`);
  assert.deepEqual(order, [`turn${a}`, `done${a}`, `turn${b}`, `done${b}`]);
  assert.equal(r.starts().length, 1);
});

test('thinking is told as on and off, and never as words', async (t) => {
  const r = rig(t);
  const id = r.brain.say('think');
  const end = await r.done(id);
  assert.equal(end.text, 'Thought it over.');
  assert.deepEqual(
    r.of(id, 'thinking').map((e) => e.on),
    [true, false],
  );
  assert.ok(!JSON.stringify(r.events).includes('secret reasoning'));
});

test('Claude Code ending in the middle of a turn is a failure in words, and the next turn starts it again', async (t) => {
  const r = rig(t);
  const end = await r.done(r.brain.say('die'));
  assert.equal(end.ok, false);
  assert.equal(end.stopped, false);
  assert.equal(end.error, 'Claude Code stopped unexpectedly.');
  assert.equal(r.brain.status().error, end.error);
  const next = await r.done(r.brain.say('hello'));
  assert.equal(next.ok, true);
  assert.equal(r.brain.status().error, null);
  assert.equal(r.starts().length, 2);
});

test('not signed in, and no Claude Code, are said plainly', async (t) => {
  const r = rig(t);
  const end = await r.done(r.brain.say('notsignedin'));
  assert.equal(end.ok, false);
  assert.equal(end.error, 'Claude Code is not signed in.');

  const missing = rig(t, { brain: { claudeExe: path.join(os.tmpdir(), 'no-such-claude.exe'), claudeArgs: [] } });
  const failed = await missing.done(missing.brain.say('hello'));
  assert.equal(failed.ok, false);
  assert.match(failed.error, /^I couldn't start Claude Code/);

  const host = new ClaudeHost({ exe: () => '' });
  assert.deepEqual(host.start({ model: 'm', effort: 'low' }), { ok: false, error: "I can't find Claude Code on this PC." });
});

test('a Claude Code that goes quiet is ended after the wait', async (t) => {
  const r = rig(t, { brain: { watchdogMs: 300 } });
  const end = await r.done(r.brain.say('quiet'));
  assert.equal(end.ok, false);
  assert.match(end.error, /^Claude Code went quiet for 1 minutes, so I stopped it\.$/);
});

test('a turn over the time cap ends with the reason', async (t) => {
  const r = rig(t, { brain: { turnCapMs: 300 } });
  const end = await r.done(r.brain.say('slow'));
  assert.equal(end.ok, false);
  assert.equal(end.stopped, false);
  assert.match(end.error, /^That took over \d+ minutes, so I stopped it\.$/);
});

// ------------------------------------------------------------------ pure pieces

test('describeTool: a kind for the animation, a label for the log, the details in full', () => {
  assert.deepEqual(describeTool('Bash', { command: 'ls -la' }), { kind: 'shell', label: 'Running a command', want: 'run a command', details: 'ls -la' });
  assert.equal(describeTool('Read', { file_path: 'D:\\a.txt' }).details, 'D:\\a.txt');
  assert.equal(describeTool('Edit', { file_path: 'D:\\a.txt' }).label, 'Changing a file');
  assert.equal(describeTool('Grep', { pattern: 'x', path: 'src' }).details, 'x in src');
  assert.equal(describeTool('WebSearch', { query: 'weather' }).kind, 'web');
  assert.equal(describeTool('WebFetch', { url: 'https://example.com' }).details, 'https://example.com');
  assert.equal(describeTool('Task', { description: 'look around' }).label, 'Handing part of it to a helper');
  const other = describeTool('mcp__some_server__do_thing', { a: 1 });
  assert.deepEqual([other.kind, other.label, other.want, other.details], ['other', 'Using do thing', 'use do thing', '{"a":1}']);
  assert.equal(describeTool('', null).kind, 'other');
  for (const name of ['Bash', 'PowerShell', 'Read', 'Write', 'Glob', 'WebFetch', 'TodoWrite', 'Unknown']) {
    assert.ok(['shell', 'file', 'web', 'other'].includes(describeTool(name, {}).kind));
  }
});

test('sessionKey: what "for this chat" remembers, and when the button is not offered', () => {
  const work = path.join(os.tmpdir(), 'clippy-work');
  assert.equal(sessionKey('PowerShell', { command: 'Get-Date' }, work), 'PowerShell\nGet-Date');
  assert.notEqual(sessionKey('Bash', { command: 'ls' }, work), sessionKey('Bash', { command: 'ls -la' }, work));
  // A file inside the work folder: that file. Outside it, or the folder itself: never remembered.
  const inside = path.join(work, 'notes', 'a.txt');
  assert.equal(sessionKey('Write', { file_path: inside }, work), `Write\n${path.resolve(inside).toLowerCase()}`);
  assert.equal(sessionKey('Edit', { file_path: path.join(work, '..', 'elsewhere.txt') }, work), null);
  assert.equal(sessionKey('Write', { file_path: work }, work), null);
  assert.equal(sessionKey('Write', { file_path: inside }, null), null);
  assert.equal(sessionKey('Write', {}, work), null);
  // Another built-in tool: the same input exactly.
  assert.equal(sessionKey('WebFetch', { url: 'https://example.com' }, work), 'WebFetch\n{"url":"https://example.com"}');
  // A tool from an MCP server: every use is asked about.
  assert.equal(sessionKey('mcp__server__send', { to: 'x' }, work), null);
  assert.equal(sessionLabel('Bash'), 'Allow this exact command for this chat');
  assert.equal(sessionLabel('Write'), 'Allow changes to this file for this chat');
  assert.equal(sessionLabel('WebFetch'), 'Allow exactly this again for this chat');
});

test('the persona is short, generic and in plain sentences', () => {
  const text = persona.claude({ now: new Date(2026, 0, 5, 15, 4), work: 'D:\\work\\thing' });
  assert.match(text, /^You are Clippy/);
  assert.ok(text.includes('Claude Code'));
  assert.ok(text.includes('in the work folder D:\\work\\thing'));
  assert.match(text, /Monday, January 5, 2026/);
  assert.match(text, /3:04\sPM, this PC's local time/);
  assert.ok(text.length < 1800, `it is ${text.length} characters`);
  assert.ok(!/[\u2013\u2014]/.test(text), 'no dashes used as punctuation');
  // Nothing left from a voice, a microphone or tools that are gone.
  assert.ok(!/\b(speak|spoken|voice|aloud|microphone|listen|phone|calendar|email|browser)\b/i.test(text));
  assert.ok(!persona.claude({ now: new Date(2026, 0, 5, 15, 4) }).includes('work folder'));
  assert.match(persona.localTime(new Date(2026, 6, 4, 9, 30)), /Saturday, July 4, 2026/);
});

test('the four models the windows offer', () => {
  assert.deepEqual(
    CLAUDE_MODELS.map((m) => m.id),
    [HAIKU, 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2'],
  );
});

test('lineSplitter, explainError and findClaude', (t) => {
  const got = [];
  const s = lineSplitter((l) => got.push(l));
  s.push('{"a":');
  s.push('1}\r\n{"b":2}\n\n{"c"');
  assert.deepEqual(got, ['{"a":1}', '{"b":2}']);
  s.push(':3}');
  s.flush();
  assert.deepEqual(got, ['{"a":1}', '{"b":2}', '{"c":3}']);

  assert.equal(explainError('Not logged in · Please run /login'), 'Claude Code is not signed in.');
  assert.equal(explainError('API Error: 429 rate limit'), "Claude's usage limit is reached for now.");
  assert.equal(explainError('Overloaded'), 'Claude is overloaded right now. Try again in a minute.');
  assert.equal(explainError('No conversation found with session ID: x'), 'resume-failed');
  assert.equal(explainError('', 'error_max_turns'), 'That took too many steps, so Claude stopped.');
  assert.equal(explainError('first line\nthe last line'), 'the last line');
  assert.equal(explainError(''), 'Claude Code hit an error.');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clippy-find-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  const home = path.join(dir, 'home');
  fs.mkdirSync(bin);
  fs.mkdirSync(home);
  assert.equal(findClaude({ PATH: bin }, home), '');
  const ext = path.join(home, '.vscode', 'extensions', 'anthropic.claude-code-9.9.9-win32-x64', 'resources', 'native-binary');
  fs.mkdirSync(ext, { recursive: true });
  fs.writeFileSync(path.join(ext, 'claude.exe'), '');
  assert.equal(findClaude({ PATH: bin }, home), path.join(ext, 'claude.exe'));
  // On PATH wins (also under the name Windows gives the variable).
  fs.writeFileSync(path.join(bin, 'claude.exe'), '');
  assert.equal(findClaude({ PATH: `"${bin}"${path.delimiter}C:\\nowhere` }, home), path.join(bin, 'claude.exe'));
  assert.equal(findClaude({ Path: bin }, home), path.join(bin, 'claude.exe'));
});
