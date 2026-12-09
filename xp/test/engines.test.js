// Unit tests for the engine: how a headless Claude Code run is put together, how its output is read, and where
// Claude Code is looked for. Claude Code is never started here: where a program has to run, Node stands in.
// node --test test/engines.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { runLeg, runChild, lineSplitter, claudeArgs, claudeBase, claudeEnv, claudeFolder, claudeHelp, toolNames, toolsOff, noTools, findClaude, PERMISSION_MODES, READ_TOOLS, WRITE_TOOLS, OUTWARD_TOOLS } = require('../mux/engines');

/** A temp folder that goes away when the test ends. */
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hxp-engines-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
};
/** The value that follows a flag. */
const after = (args, flag) => {
  assert.ok(args.includes(flag), `${flag} is among the flags`);
  return args[args.indexOf(flag) + 1];
};
const alive = (pid) => {
  try {
    process.kill(pid, 0); // signal 0 ends nothing: it only asks whether the process is there
    return true;
  } catch {
    return false;
  }
};
const gone = async (pid) => {
  for (let i = 0; i < 50 && alive(pid); i += 1) await new Promise((r) => setTimeout(r, 100));
  return !alive(pid);
};

// What `claude --help` lists, cut down to the flags this app asks about: a current build, and one from before any
// of them existed. The old one names --disallowed-tools, which must not be taken for --tools.
const FULL = ['Options:', '  --effort <level>', '  --no-chrome', '  --no-session-persistence', '  --permission-mode <mode>', '  --permission-prompts <how>', '  --strict-mcp-config', '  --tools <tools...>', ''].join('\n');
const OLD = ['Options:', '  --disallowedTools, --disallowed-tools <tools...>', '  --model <model>', '  --permission-mode <mode>', '  --resume [id]', ''].join('\n');
const without = (flag) => FULL.split('\n').filter((l) => !l.includes(flag)).join('\n');
const SHARED = ['--permission-mode', 'auto', '--permission-prompts', 'none', '--strict-mcp-config', '--no-chrome'];

// ------------------------------------------------------------------ reading a run

test('the line splitter keeps U+2028 inside a record', () => {
  const lines = [];
  const s = lineSplitter((l) => lines.push(l));
  s.push('{"a":"x y"}\r\n{"b"');
  s.push(':1}\n');
  s.flush();
  assert.deepEqual(lines, ['{"a":"x y"}', '{"b":1}']);
});

test('the line splitter skips blank lines and keeps an unfinished line until its end arrives', () => {
  const lines = [];
  const s = lineSplitter((l) => lines.push(l));
  s.push('one\n\n   \r\ntwo\nthr');
  assert.deepEqual(lines, ['one', 'two']);
  s.push('ee');
  s.flush();
  assert.deepEqual(lines, ['one', 'two', 'three']);
  s.flush();
  assert.equal(lines.length, 3, 'nothing is handed over twice');
});

test('the Claude Code stream is folded into text, tool steps and the final result', () => {
  const events = [];
  const f = claudeFolder((e) => events.push(e));
  f.line(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'po' } } }));
  f.line(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ng' } } }));
  f.line(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Read', input: { file: 'a' } }, { type: 'text', text: 'pong' }] } }));
  f.line('not json');
  f.line(JSON.stringify({ type: 'result', result: 'pong', total_cost_usd: 0.01, session_id: 's1', usage: { input_tokens: 3, output_tokens: 2 } }));
  assert.equal(
    events
      .filter((e) => e.type === 'text')
      .map((e) => e.delta)
      .join(''),
    'pong',
  );
  // The whole message that follows a stream is not said a second time: it only closes the paragraph.
  assert.ok(events.some((e) => e.type === 'text-break'));
  assert.equal(events.find((e) => e.type === 'tool').name, 'Read');
  assert.equal(f.state.final.result, 'pong');
  assert.deepEqual(f.state.steps, [{ name: 'Read', input: '{"file":"a"}' }]);
});

test('a run that did not stream still hands over its text, and a tool call that failed is marked', () => {
  const events = [];
  const f = claudeFolder((e) => events.push(e));
  f.line(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'whole answer' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }, { type: 'tool_use', id: 't2', name: 'Read', input: { file_path: 'a.js' } }] } }));
  f.line(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'exit 1' }, { type: 'tool_result', tool_use_id: 't2', content: 'ok' }] } }));
  assert.deepEqual(events.filter((e) => e.type === 'text'), [{ type: 'text', delta: 'whole answer' }]);
  assert.deepEqual(f.state.steps, [
    { name: 'Bash', input: '{"command":"npm test"}', error: true },
    { name: 'Read', input: '{"file_path":"a.js"}', error: false },
  ]);
  assert.equal(f.state.lastText, 'whole answer');
  assert.equal(f.state.final, null);
  // A step keeps the start of a long input, not all of it.
  f.line(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't3', name: 'Write', input: { content: 'x'.repeat(1000) } }] } }));
  assert.equal(f.state.steps[2].input.length, 301);
});

test("every run reports where the plan's windows stand", () => {
  const events = [];
  claudeFolder((e) => events.push(e)).line(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.2 } } } }));
  assert.deepEqual(events, [{ type: 'usage', info: { unifiedWindows: { five_hour: { utilization: 0.2 } } } }]);
});

// ------------------------------------------------------------------ the flags of a run

test('every run shares its flags: nothing asks a question, no tool server of the PC is loaded, the browser extension is off', () => {
  assert.deepEqual(claudeBase({ help: '' }), SHARED);
  assert.deepEqual(claudeBase({ help: FULL }), SHARED);
  assert.deepEqual(claudeBase(), SHARED);
  for (const mode of PERMISSION_MODES) assert.equal(claudeBase({ help: '', permissionMode: mode })[1], mode);
  // A mode that is not on the list, Claude Code's own "bypassPermissions" among them, is never passed on.
  for (const mode of ['bypassPermissions', 'AUTO', '', 42, null, undefined]) assert.equal(claudeBase({ help: '', permissionMode: mode })[1], 'auto', String(mode));
});

test('with mcpServers set to claude-code a run gets whatever Claude Code is set up with', () => {
  assert.deepEqual(claudeBase({ help: '', mcp: 'claude-code' }), ['--permission-mode', 'auto', '--permission-prompts', 'none']);
  // Anything else means none.
  for (const mcp of ['none', undefined, 'all', true]) assert.deepEqual(claudeBase({ help: '', mcp }), SHARED, String(mcp));
});

test('a build of Claude Code is given only the flags its help text knows', () => {
  assert.deepEqual(claudeBase({ help: OLD }), ['--permission-mode', 'auto']);
  assert.deepEqual(claudeBase({ help: without('--permission-prompts') }), ['--permission-mode', 'auto', '--strict-mcp-config', '--no-chrome']);
  assert.deepEqual(claudeBase({ help: without('--strict-mcp-config') }), ['--permission-mode', 'auto', '--permission-prompts', 'none', '--no-chrome']);
  assert.deepEqual(claudeBase({ help: without('--no-chrome') }), ['--permission-mode', 'auto', '--permission-prompts', 'none', '--strict-mcp-config']);

  // One flag unknown leaves every other one in place.
  const optional = ['--effort', '--no-chrome', '--no-session-persistence', '--permission-prompts', '--strict-mcp-config', '--tools'];
  const run = { model: 'm', tools: 'read', effort: 'high' };
  for (const flag of optional) assert.ok(claudeArgs({ ...run, help: FULL }).includes(flag), flag);
  for (const missing of optional) {
    const args = claudeArgs({ ...run, help: without(missing) });
    for (const flag of optional) assert.equal(args.includes(flag), flag !== missing, `${flag} when ${missing} is unknown`);
  }
  assert.ok(!claudeArgs({ ...run, help: without('--effort') }).includes('high'), 'the effort level does not stay behind without its flag');
  // What every build knows is all an old build gets.
  assert.deepEqual(claudeArgs({ model: 'm', tools: 'all', effort: 'high', help: OLD }), ['-p', '--model', 'm', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-mode', 'auto', '--disallowedTools', OUTWARD_TOOLS.join(',')]);
});

test('which flags a copy knows is read from its own help text, and a copy that cannot be asked is given them all', (t) => {
  assert.equal(claudeHelp(''), '');
  assert.equal(claudeHelp(undefined), '');
  // No such file: nothing is started, and with no help text to go by every flag is taken as known.
  const missing = path.join(tmp(t), 'claude.exe');
  assert.equal(claudeHelp(missing), '');
  assert.deepEqual(claudeBase({ claudePath: missing }), SHARED);
  // Node stands in for a build that has never heard of these flags: it is certainly on this PC, and its own help
  // text certainly does not mention them.
  assert.match(claudeHelp(process.execPath), /--version/);
  assert.deepEqual(claudeBase({ claudePath: process.execPath }), ['--permission-mode', 'auto']);
  // A help text handed over outright is used instead of asking the copy.
  assert.deepEqual(claudeBase({ claudePath: process.execPath, help: '' }), SHARED);
});

test('a run with no tools has none, a read-only run is given the tools that look and no others, a full run keeps its working tools', () => {
  const none = claudeArgs({ model: 'm', tools: 'none', help: '' });
  assert.equal(after(none, '--tools'), '');
  const read = claudeArgs({ model: 'm', tools: 'read', help: '' });
  assert.equal(after(read, '--tools'), 'Read,Glob,Grep,LS,NotebookRead,WebFetch,WebSearch,TodoWrite');
  // Told what they may use, these two have nothing left to be taken away.
  for (const args of [none, read]) assert.ok(!args.includes('--disallowedTools'));
  // A full run is not told what it may use. It loses tools by name, and none of those is one it works with.
  const all = claudeArgs({ model: 'm', tools: 'all', help: '' });
  assert.ok(!all.includes('--tools'));
  const off = after(all, '--disallowedTools').split(',');
  for (const tool of [...READ_TOOLS, ...WRITE_TOOLS]) assert.ok(!off.includes(tool), tool);
  // The lists are the exported ones, and nothing a read-only run may use changes files, runs commands or starts
  // another agent.
  assert.equal(after(read, '--tools'), READ_TOOLS.join(','));
  assert.deepEqual(WRITE_TOOLS, ['Edit', 'Write', 'NotebookEdit', 'Bash', 'PowerShell']);
  for (const tool of [...WRITE_TOOLS, 'Task', 'Agent']) assert.ok(!READ_TOOLS.includes(tool), tool);
});

test('no run gets the tools that act outside it: a full run loses each by name, a read-only run is never given one', () => {
  const all = claudeArgs({ model: 'm', tools: 'all', disallowed: ['WebFetch'], help: '' });
  const off = after(all, '--disallowedTools').split(',');
  for (const tool of OUTWARD_TOOLS) assert.ok(off.includes(tool), tool);
  assert.ok(off.includes('WebFetch'), 'what apps.json switches off is on the same list');
  // With nothing switched off in apps.json they still go.
  assert.equal(after(claudeArgs({ model: 'm', tools: 'all', help: '' }), '--disallowedTools'), OUTWARD_TOOLS.join(','));

  const read = claudeArgs({ model: 'm', tools: 'read', disallowed: ['WebFetch'], help: FULL });
  const may = after(read, '--tools').split(',');
  for (const tool of [...WRITE_TOOLS, ...OUTWARD_TOOLS, 'WebFetch']) assert.ok(!may.includes(tool), tool);
  assert.ok(!read.includes('--disallowedTools'));

  // The list itself: plain tool names, each once, among them the ones that schedule, send and publish.
  assert.deepEqual(toolNames(OUTWARD_TOOLS), OUTWARD_TOOLS);
  assert.equal(new Set(OUTWARD_TOOLS).size, OUTWARD_TOOLS.length);
  for (const tool of ['CronCreate', 'RemoteTrigger', 'ScheduleWakeup', 'PushNotification', 'SendMessage', 'Artifact']) assert.ok(OUTWARD_TOOLS.includes(tool), tool);
  for (const tool of OUTWARD_TOOLS) assert.ok(!READ_TOOLS.includes(tool) && !WRITE_TOOLS.includes(tool), tool);
});

test('tools switched off in apps.json are off for every run', () => {
  const all = claudeArgs({ model: 'm', tools: 'all', disallowed: ['WebFetch', 'WebSearch'], help: '' });
  assert.equal(after(all, '--disallowedTools'), [...OUTWARD_TOOLS, 'WebFetch', 'WebSearch'].join(','));
  // A read-only run is told what it may use, so a tool that is switched off is simply left off that list.
  const read = claudeArgs({ model: 'm', tools: 'read', disallowed: ['WebFetch', 'WebSearch', 'Bash'], help: '' });
  assert.equal(after(read, '--tools'), 'Read,Glob,Grep,LS,NotebookRead,TodoWrite');
  assert.ok(!read.includes('--disallowedTools'));
  // A run with no tools at all has nothing left to switch off.
  const none = claudeArgs({ model: 'm', tools: 'none', disallowed: ['WebFetch'], help: '' });
  assert.equal(after(none, '--tools'), '');
  assert.ok(!none.includes('--disallowedTools'));
  // Only plain tool names get through: nothing in the list can turn into a second flag or smuggle in a rule.
  const odd = claudeArgs({ model: 'm', tools: 'all', disallowed: ['WebFetch', '--dangerously-skip-permissions', 'A,B', 'Bash(rm *)', '', 7, null], help: '' });
  assert.equal(after(odd, '--disallowedTools'), [...OUTWARD_TOOLS, 'WebFetch'].join(','));
  assert.deepEqual(toolNames(['mcp__files__read', 'x'.repeat(61), 'Web Fetch']), ['mcp__files__read']);
  assert.deepEqual(toolNames('WebFetch'), []);
  assert.deepEqual(toolNames(undefined), []);
});

test('the tools a run is started without are one list, with each name once', () => {
  assert.equal(toolsOff(), OUTWARD_TOOLS.join(','));
  assert.equal(toolsOff(['WebFetch', OUTWARD_TOOLS[0], 'Bash(rm *)', 7]), [...OUTWARD_TOOLS, 'WebFetch'].join(','));
  assert.equal(toolsOff(['WebFetch'], ['Edit', 'WebFetch']), ['Edit', 'WebFetch', ...OUTWARD_TOOLS].join(','));
  assert.equal(toolsOff('WebFetch'), OUTWARD_TOOLS.join(','));
});

test('a build without --tools has tools taken away by name instead', () => {
  const read = claudeArgs({ model: 'm', tools: 'read', help: OLD });
  assert.equal(after(read, '--disallowedTools'), [...WRITE_TOOLS, ...OUTWARD_TOOLS].join(','));
  assert.ok(!read.includes('--tools'));
  const readOff = claudeArgs({ model: 'm', tools: 'read', disallowed: ['WebFetch', 'Bash'], help: OLD });
  assert.equal(after(readOff, '--disallowedTools'), [...WRITE_TOOLS, ...OUTWARD_TOOLS, 'WebFetch'].join(','), 'a tool named twice is listed once');
  // No tools at all: everything known by name goes, the tools that start other agents included.
  const none = claudeArgs({ model: 'm', tools: 'none', disallowed: ['WebFetch', 'Skill'], help: OLD });
  assert.equal(after(none, '--disallowedTools'), [...WRITE_TOOLS, ...READ_TOOLS, 'Task', 'Agent', ...OUTWARD_TOOLS, 'Skill'].join(','));
  assert.ok(!none.includes('--tools'));
  // A full run is put together the same way on any build.
  assert.deepEqual(claudeArgs({ model: 'm', tools: 'all', disallowed: ['WebSearch'], help: OLD }).slice(-2), ['--disallowedTools', [...OUTWARD_TOOLS, 'WebSearch'].join(',')]);
});

test('a run leaves no session behind unless it is meant to be continued', () => {
  const once = claudeArgs({ model: 'm', tools: 'all', help: '' });
  assert.ok(once.includes('--no-session-persistence') && !once.includes('--resume'));
  const kept = claudeArgs({ model: 'm', tools: 'all', persist: true, help: '' });
  assert.ok(!kept.includes('--no-session-persistence') && !kept.includes('--resume'));
  const resumed = claudeArgs({ model: 'm', tools: 'all', resume: 'abc', help: '' });
  assert.equal(after(resumed, '--resume'), 'abc');
  assert.ok(!resumed.includes('--no-session-persistence'));
});

test('the model, the effort and the extra system prompt are passed on, and the prompt is never a flag', () => {
  const a = claudeArgs({ model: 'claude-sonnet-5-5', tools: 'read', effort: 'high', appendSystem: 'Answer in one line.', help: '' });
  assert.deepEqual(a.slice(0, 7), ['-p', '--model', 'claude-sonnet-5-5', '--output-format', 'stream-json', '--verbose', '--include-partial-messages']);
  assert.equal(after(a, '--effort'), 'high');
  assert.equal(after(a, '--append-system-prompt'), 'Answer in one line.');
  const plain = claudeArgs({ model: 'm', tools: 'read', help: '' });
  assert.ok(!plain.includes('--effort') && !plain.includes('--append-system-prompt'));
  // The prompt goes in through standard input, so nothing written in it can be read as a flag.
  assert.ok(!claudeArgs({ model: 'm', tools: 'read', prompt: '--model other', help: '' }).includes('--model other'));
});

// ------------------------------------------------------------------ finding Claude Code

test('a run with no tools is told so the way its build of Claude Code understands', () => {
  assert.deepEqual(noTools({ help: FULL }), ['--tools', '']);
  assert.deepEqual(noTools({ help: '' }), ['--tools', ''], 'a copy that cannot be asked is taken to know the flag');
  const [flag, list] = noTools({ help: OLD, disallowed: ['WebFetch', 'not a tool name!'] });
  assert.equal(flag, '--disallowedTools');
  for (const name of [...WRITE_TOOLS, ...READ_TOOLS, ...OUTWARD_TOOLS, 'Task', 'Agent']) assert.ok(list.split(',').includes(name), name);
  assert.ok(!list.includes('not a tool name'));
});

test("Claude Code gets this PC's environment as it is, less Electron's switches and a parent session's own variables", () => {
  const pc = { Path: 'C:\\bin', ANTHROPIC_API_KEY: 'a-key', HTTPS_PROXY: 'http://proxy:8080', CLAUDE_CODE_USE_BEDROCK: '1', AWS_PROFILE: 'work' };
  // Started the usual way, everything is handed on, the settings of a key, a proxy and a cloud provider included.
  assert.deepEqual(claudeEnv(pc), pc);
  // Electron's own switches never are.
  assert.deepEqual(claudeEnv({ ...pc, ELECTRON_RUN_AS_NODE: '1', electron_no_attach_console: '1', CHROME_CRASHPAD_PIPE_NAME: 'x' }), pc);
  // Started from inside a Claude Code session, that session's own variables stay behind, and nothing else does.
  const session = { CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ID: 'abc', CLAUDE_CODE_SSE_PORT: '1234', CLAUDE_EFFORT: 'high', CLAUDE_PID: '7' };
  assert.deepEqual(claudeEnv({ ...pc, ...session }), pc);
  // Without the mark of a session, a variable is this PC's own setting and is kept.
  assert.deepEqual(claudeEnv({ ...pc, CLAUDE_CODE_SSE_PORT: '1234' }), { ...pc, CLAUDE_CODE_SSE_PORT: '1234' });
  // The result is a copy: changing it does not change the app's own environment.
  assert.notEqual(claudeEnv(pc), pc);
  assert.equal(typeof claudeEnv().PATH || typeof claudeEnv().Path, 'string');
});

test('Claude Code is looked for on PATH, then where each installer puts it; finding nothing is an empty answer', (t) => {
  const dir = tmp(t);
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const home = path.join(dir, 'home');
  const roaming = path.join(dir, 'roaming');
  const bin = path.join(dir, 'bin');
  const other = path.join(dir, 'other');
  for (const d of [home, roaming, bin, other]) fs.mkdirSync(d);
  // An empty file is enough: only the path is looked at, nothing is run.
  const put = (...parts) => {
    const file = path.join(...parts);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
    return file;
  };
  const env = { PATH: [other, bin].join(path.delimiter), APPDATA: roaming };
  assert.equal(findClaude(env, home), '');
  assert.equal(findClaude({}, home), '');

  // Last of all: the copy inside a global npm install, under %APPDATA% or, without that, the usual place for it.
  const npm = put(roaming, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', exe);
  assert.equal(findClaude(env, home), npm);
  assert.equal(findClaude({ PATH: env.PATH }, home), '');
  const npmHome = put(home, 'AppData', 'Roaming', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', exe);
  assert.equal(findClaude({ PATH: env.PATH }, home), npmHome);

  // Before that: an editor's extension, the newest build of it that has the program inside.
  const ext = path.join(home, '.vscode', 'extensions');
  const older = put(ext, 'anthropic.claude-code-2.9.3-win32-x64', 'resources', 'native-binary', exe);
  assert.equal(findClaude(env, home), older);
  const newer = put(ext, 'anthropic.claude-code-2.10.0-win32-x64', 'resources', 'native-binary', exe);
  assert.equal(findClaude(env, home), newer, '2.10 is newer than 2.9');
  fs.mkdirSync(path.join(ext, 'anthropic.claude-code-3.0.0-win32-x64')); // half installed: no program in it yet
  put(ext, 'someone.another-extension-9.9.9', 'resources', 'native-binary', exe);
  assert.equal(findClaude(env, home), newer);

  // Before that: the native installer's own folder.
  const native = put(home, '.local', 'bin', exe);
  assert.equal(findClaude(env, home), native);

  // First of all: PATH, in its order. A folder that happens to have the program's name is not the program.
  const onPath = put(bin, exe);
  assert.equal(findClaude(env, home), onPath);
  fs.mkdirSync(path.join(other, exe));
  assert.equal(findClaude(env, home), onPath);
  assert.equal(findClaude({ Path: bin, APPDATA: roaming }, home), onPath, 'Windows spells it Path');
});

// ------------------------------------------------------------------ running

test('a run goes through the stand-in when one is given, and has no tools unless it is given some', async () => {
  const seen = [];
  const run = async (o) => {
    seen.push(o);
    return { ok: true, text: 'hi', ms: 1, costUsd: 0, tokens: 0, steps: [] };
  };
  assert.equal((await runLeg({ model: 'm', prompt: 'p', run })).text, 'hi');
  await runLeg({ model: 'm', prompt: 'p', tools: 'read', run });
  assert.deepEqual(seen.map((o) => o.tools), ['none', 'read']);
});

test('without Claude Code a run fails in plain words instead of throwing, and only the Claude engine exists', async (t) => {
  for (const paths of [undefined, {}, { claude: '' }, { claude: path.join(tmp(t), 'claude.exe') }]) {
    const r = await runLeg({ model: 'm', prompt: 'p', paths });
    assert.equal(r.ok, false);
    assert.match(r.error, /Claude Code was not found on this PC/);
    assert.deepEqual([r.text, r.costUsd, r.tokens, r.steps], ['', 0, 0, []]);
  }
  const other = await runLeg({ engine: 'another', model: 'm', prompt: 'p', paths: {} });
  assert.deepEqual([other.ok, other.error], [false, 'unknown engine another']);
});

test('a program is fed its input, read line by line, and its exit code reported', { timeout: 60_000 }, async () => {
  const lines = [];
  const errs = [];
  let pid = 0;
  const r = await runChild({
    cmd: process.execPath,
    args: ['-e', "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{console.log('got '+s);console.log(JSON.stringify({n:1}));console.error('careful');process.exitCode=3})"],
    stdin: 'the prompt',
    onLine: (l) => lines.push(l),
    onErrLine: (l) => errs.push(l),
    onSpawn: (p) => {
      pid = p;
    },
    timeoutMs: 30_000,
  });
  assert.deepEqual(lines, ['got the prompt', '{"n":1}']);
  assert.deepEqual(errs, ['careful']);
  assert.equal(r.code, 3);
  assert.equal(r.timedOut, false);
  assert.match(r.stderr, /careful/);
  assert.ok(pid > 0);
});

test('a program that cannot be started is a failed run, not a crash', async (t) => {
  const r = await runChild({ cmd: path.join(tmp(t), 'no-such-program.exe'), args: [] });
  assert.equal(r.code, -1);
  assert.match(r.stderr, /ENOENT/);
  assert.equal(r.timedOut, false);
});

// The stand-ins below give up by themselves after 30 s, so nothing is left running if a test fails half way.

test('a run that takes too long is ended and reported as timed out', { timeout: 60_000 }, async () => {
  let pid = 0;
  const r = await runChild({
    cmd: process.execPath,
    args: ['-e', 'setTimeout(()=>{},30000)'],
    timeoutMs: 300,
    onSpawn: (p) => {
      pid = p;
    },
  });
  assert.equal(r.timedOut, true);
  assert.ok(r.ms < 20_000, 'it did not wait for the program to end by itself');
  assert.equal(await gone(pid), true);
});

test('a cancelled run is the one thing that rejects, and its program is ended', { timeout: 60_000 }, async () => {
  const ctl = new AbortController();
  let pid = 0;
  const run = runChild({
    cmd: process.execPath,
    args: ['-e', "console.log('up');setTimeout(()=>{},30000)"],
    signal: ctl.signal,
    timeoutMs: 30_000,
    onSpawn: (p) => {
      pid = p;
    },
    onLine: () => ctl.abort(), // it is certainly running once it has spoken
  });
  await assert.rejects(run, /cancelled/);
  assert.ok(pid > 0);
  assert.equal(await gone(pid), true);
});

test('a run cancelled before it starts is never started', { timeout: 60_000 }, async (t) => {
  const ctl = new AbortController();
  ctl.abort();
  let pid = 0;
  const run = runChild({
    cmd: process.execPath,
    args: ['-e', 'setTimeout(()=>{},30000)'],
    signal: ctl.signal,
    onSpawn: (p) => {
      pid = p;
    },
  });
  await assert.rejects(run, /cancelled/);
  assert.equal(pid, 0, 'no program was started');
  // The same when the program could not have been started at all: a cancelled run and nothing more. A program
  // that cannot be started says so a moment later, so the wait is there for anything that would still arrive.
  await assert.rejects(runChild({ cmd: path.join(tmp(t), 'no-such-program.exe'), args: [], signal: ctl.signal }), /cancelled/);
  await new Promise((r) => setTimeout(r, 300));
});

test("a run goes on when the caller's own note of its process id fails", { timeout: 60_000 }, async () => {
  const lines = [];
  const r = await runChild({
    cmd: process.execPath,
    args: ['-e', "console.log('still here')"],
    onLine: (l) => lines.push(l),
    onSpawn: () => {
      throw new Error('the bookkeeping failed');
    },
    timeoutMs: 30_000,
  });
  assert.deepEqual([r.code, r.timedOut, lines], [0, false, ['still here']]);
});
