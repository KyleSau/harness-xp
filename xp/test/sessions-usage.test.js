// Unit tests for Claude Code sessions (listing them, reading one from its end, following one, sending a reply) and
// for the plan usage report. Claude Code is never started here: the one function those two modules start a program
// with is replaced by a stand-in before they load.  node --test test/sessions-usage.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// sessions.js and usage.js take runChild from engines.js as they load, so the stand-in has to be in place first.
// It notes what it was asked to start and answers the way `child` says.
const engines = require('../mux/engines');
const started = [];
const quiet = () => ({ code: 0, stderr: '', ms: 1, timedOut: false });
let child = quiet;
engines.runChild = async (o) => {
  started.push(o);
  return child(o);
};
const { toolsOff, OUTWARD_TOOLS, WRITE_TOOLS } = engines;
const { Sessions, toItems, strip } = require('../mux/sessions');
const { Usage, parseUsage } = require('../mux/usage');

/** A temp folder that goes away when the test ends. */
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hxp-sessions-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** For the length of a test, sets a variable this app's own Electron may run under. Claude Code must not get it. */
const underElectron = (t) => {
  const before = process.env.ELECTRON_RUN_AS_NODE;
  process.env.ELECTRON_RUN_AS_NODE = '1';
  t.after(() => {
    if (before === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
    else process.env.ELECTRON_RUN_AS_NODE = before;
  });
};
const PATH_KEY = Object.keys(process.env).find((k) => /^path$/i.test(k));

// Where a path to Claude Code is needed, a program that is certainly there stands in for it. It is never run.
const CLAUDE = process.execPath;
const ID = '11111111-2222-3333-4444-555555555555';
const COPY = '99999999-8888-7777-6666-555555555555';
const PROJECT = 'C--work-proj';
const rec = (o) => JSON.stringify(o);
/** Makers of the two records a conversation is made of, as Claude Code writes them for a session in `cwd`. */
const records = (cwd) => ({
  user: (uuid, content, extra) => rec({ type: 'user', uuid, timestamp: '2026-01-15T10:00:00.000Z', cwd, message: { role: 'user', content }, ...(extra || {}) }),
  said: (uuid, blocks) => rec({ type: 'assistant', uuid, timestamp: '2026-01-15T10:00:05.000Z', cwd, message: { role: 'assistant', model: 'claude-opus-5-5', content: blocks } }),
});
const { user, said } = records('C:\\work\\proj');

// Claude Code names a session's folder after the folder the session ran in, with every character that is not a
// letter or a digit turned into a dash. main.js leaves out the runs of this app's own tasks with a pattern built
// like this one, from the app's data folder.
const DATA = 'C:\\Users\\me\\Desktop\\harness-xp\\xp\\data';
const dashed = (p) => p.replace(/[^A-Za-z0-9]/g, '-');
const OWN_RUNS = new RegExp(`^${dashed(DATA)}(-test)?(-tasks(-|$)|$)`, 'i');
const TASK_RUN = dashed(`${DATA}\\tasks\\t1\\work`);

/** A sessions folder with one long conversation in it, and one session that a task of this app left behind. */
function makeStore(t, { realFolder = false } = {}) {
  const base = tmp(t);
  const root = path.join(base, 'projects');
  // The folder the session ran in. It is only made when a test needs a reply to get as far as being sent.
  const cwd = path.join(base, 'work', 'proj');
  if (realFolder) fs.mkdirSync(cwd, { recursive: true });
  const { user: asked, said: answered } = records(cwd);
  fs.mkdirSync(path.join(root, PROJECT), { recursive: true });
  fs.mkdirSync(path.join(root, TASK_RUN), { recursive: true });
  fs.writeFileSync(path.join(root, TASK_RUN, `${ID}.jsonl`), `${asked('h1', 'a task of this app')}\n`);
  const lines = [];
  for (let i = 0; i < 40; i += 1) {
    lines.push(asked(`u${i}`, `question ${i}`));
    // A huge bookkeeping record, bigger than one read chunk, between the messages.
    if (i === 20) lines.push(rec({ type: 'api-request-blob', sessionId: ID, message: { role: 'user', content: 'x'.repeat(700 * 1024) } }));
    lines.push(answered(`a${i}`, [{ type: 'text', text: `answer ${i}` }]));
    lines.push(rec({ type: 'ai-title', aiTitle: i < 39 ? 'Old title' : 'Fix the build', sessionId: ID }));
  }
  const file = path.join(root, PROJECT, `${ID}.jsonl`);
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  return { root, file, cwd, asked, answered };
}

test('session records: what is shown and what is left out', () => {
  assert.deepEqual(toItems(user('u1', 'hello <system-reminder>ignore me</system-reminder> there')).map((i) => `${i.kind}:${i.text}`), ['user:hello  there']);
  assert.deepEqual(toItems(user('u2', '<system-reminder>only this</system-reminder>')), []);
  assert.deepEqual(toItems(user('u3', 'meta', { isMeta: true })), []);
  assert.deepEqual(toItems(user('u4', 'sub-agent', { isSidechain: true })), []);
  assert.deepEqual(toItems(user('u5', 'summary', { isCompactSummary: true })), []);
  const items = toItems(said('a1', [{ type: 'thinking', thinking: 'secret' }, { type: 'text', text: 'Done.' }, { type: 'tool_use', name: 'Bash', input: { command: 'ls -la', description: 'List files' } }]));
  assert.deepEqual(items.map((i) => `${i.id}|${i.kind}|${i.name || ''}|${i.text}`), ['a1:1|assistant||Done.', 'a1:2|tool|Bash|List files']);
  assert.equal(items[0].model, 'claude-opus-5-5');
  // A tool call is shown by what it was for, on one line and cut short.
  const call = toItems(said('a2', [{ type: 'tool_use', name: 'Bash', input: { command: `echo one\n   two ${'x'.repeat(300)}` } }]))[0];
  assert.ok(call.text.startsWith('echo one two xxx') && call.text.endsWith('x...'));
  assert.equal(call.text.length, 223);
  // A message can be pictures only.
  assert.deepEqual(toItems(user('u8', [{ type: 'image', source: {} }, { type: 'image', source: {} }])), [{ id: 'u8', kind: 'user', text: '', images: 2, at: Date.parse('2026-01-15T10:00:00.000Z') }]);
  assert.deepEqual(toItems(user('u9', [{ type: 'text', text: 'look' }, { type: 'image', source: {} }])).map((i) => `${i.text}:${i.images}`), ['look:1']);
  // Of what the tools gave back, only failures are shown.
  assert.deepEqual(toItems(rec({ type: 'user', uuid: 'u6', message: { content: [{ type: 'tool_result', tool_use_id: 't', is_error: true, content: 'boom' }] } })), [{ id: 'u6:t', kind: 'tool-error', text: 'boom', at: 0 }]);
  assert.deepEqual(toItems(rec({ type: 'user', uuid: 'u7', message: { content: [{ type: 'tool_result', tool_use_id: 't', content: 'fine' }] } })), []);
  assert.deepEqual(toItems(rec({ type: 'api-request-blob', message: { role: 'user', content: 'x'.repeat(100) } })), []);
  assert.deepEqual(toItems(rec({ type: 'user', message: { role: 'user', content: 'a record with no id' } })), []);
  assert.deepEqual(toItems('not json'), []);
  assert.deepEqual(toItems(rec({ type: 'system', subtype: 'compact_boundary', uuid: 's1' })), [{ id: 's1', kind: 'note', text: 'Earlier conversation was summarized here.', at: 0 }]);
  assert.deepEqual(toItems(rec({ type: 'system', subtype: 'turn_duration', uuid: 's2' })), []);
  assert.equal(strip('a<ide_selection>x</ide_selection>b'), 'ab');
  assert.equal(strip('<command-name>/clear</command-name>\n<local-command-stdout>ok</local-command-stdout>\nhi'), 'hi');
});

test("sessions are listed with their titles, this app's own task runs left out, and read from the end in pages", (t) => {
  const { root, file, cwd } = makeStore(t);
  const s = new Sessions({ root, hide: OWN_RUNS, activeMs: 60_000 });
  const list = s.list();
  assert.equal(list.length, 1);
  const size = fs.statSync(file).size;
  assert.deepEqual(
    [list[0].project, list[0].id, list[0].title, list[0].folder, list[0].cwd, list[0].size, list[0].active, list[0].sending],
    [PROJECT, ID, 'Fix the build', 'proj', cwd, size, true, false],
  );
  assert.equal(new Sessions({ root }).list().length, 2, 'with nothing to leave out, both are listed');
  assert.deepEqual(new Sessions({ root: path.join(root, 'nowhere') }).list(), []);
  const page = s.read(PROJECT, ID, { want: 10 });
  assert.equal(page.items[page.items.length - 1].text, 'answer 39');
  assert.ok(page.items.length >= 10 && page.start > 0);
  assert.deepEqual([page.title, page.cwd, page.size, page.active], ['Fix the build', cwd, size, true]);
  // Reading on from page.start reaches the beginning, across the oversized record, with nothing lost or repeated.
  let all = page.items;
  let at = page.start;
  for (let guard = 0; at > 0 && guard < 50; guard += 1) {
    const more = s.read(PROJECT, ID, { before: at, want: 10 });
    assert.ok(more.start < at, 'each page moves up');
    all = [...more.items, ...all];
    at = more.start;
  }
  assert.equal(all.length, 80);
  assert.equal(all[0].text, 'question 0');
  assert.equal(new Set(all.map((i) => i.id)).size, 80);
  // Bad names never reach the disk.
  assert.match(s.read('..\\..', ID).error, /not found/);
  assert.match(s.read(PROJECT, '../../x').error, /not found/);
  assert.equal(s.file(PROJECT, ID), file);
  assert.equal(s.file('..', ID), null);
  assert.match(s.read(PROJECT, COPY).error, /could not be read/, 'a well-formed name of a session that is not there');
});

test('a session that something else is writing to is followed as it grows', async (t) => {
  const { root, file, asked, answered } = makeStore(t);
  const s = new Sessions({ root });
  const got = [];
  const stop = s.follow(PROJECT, ID, fs.statSync(file).size, (items) => got.push(...items), 30);
  // On a busy PC the follower can be slow: wait for what is expected (up to 4 s), and always stop it, or a failed
  // check here would leave it polling and the whole test run would never end.
  const seen = async (n) => {
    for (let i = 0; i < 80 && got.length < n; i += 1) await wait(50);
    await wait(120);
  };
  try {
    const answer = answered('n2', [{ type: 'text', text: 'new ans' }]);
    fs.appendFileSync(file, `${asked('n1', 'new question')}\n${answer.slice(0, 40)}`);
    await seen(1);
    assert.deepEqual(got.map((i) => i.text), ['new question'], 'a half-written line waits for its end');
    fs.appendFileSync(file, `${answer.slice(40)}\n`);
    await seen(2);
    assert.deepEqual(got.map((i) => i.text), ['new question', 'new ans']);
  } finally {
    stop();
  }
  // A name that is not a session's is not watched at all: what comes back stops nothing.
  assert.doesNotThrow(() => s.follow('..\\..', ID, 0, () => {})());
});

test('a reply is refused while the session is busy elsewhere, unless it goes to a copy', (t) => {
  const { root } = makeStore(t);
  const s = new Sessions({ root, claudePath: CLAUDE, activeMs: 60_000 });
  const q = { project: PROJECT, id: ID, text: 'hi' };
  assert.match(s.precheck({ ...q, text: '' }).error, /Type a message/);
  assert.match(s.precheck({ ...q, text: ' \n ' }).error, /Type a message/);
  const busy = s.precheck(q);
  assert.equal(busy.busy, true);
  assert.match(busy.error, /active a moment ago/);
  // The folder the session ran in is not there in this store, so a forced or forked send stops at that check instead.
  assert.match(s.precheck({ ...q, fork: true }).error, /folder was not found/);
  assert.match(s.precheck({ ...q, force: true }).error, /folder was not found/);
  assert.equal(s.precheck({ ...q, project: 'nope' }).error, 'That session was not found.');
});

test('a session nothing has written to for a while can be replied to', (t) => {
  const { root, file } = makeStore(t, { realFolder: true });
  const s = new Sessions({ root, claudePath: CLAUDE, hide: OWN_RUNS, activeMs: 60_000 });
  const q = { project: PROJECT, id: ID, text: 'hi' };
  assert.equal(s.precheck(q).busy, true);
  assert.equal(s.precheck({ ...q, fork: true }), null);
  assert.equal(s.precheck({ ...q, force: true }), null);
  const hourAgo = new Date(Date.now() - 3_600_000);
  fs.utimesSync(file, hourAgo, hourAgo);
  assert.equal(s.precheck(q), null);
  assert.equal(s.list()[0].active, false);
  assert.equal(s.read(PROJECT, ID, { want: 1 }).active, false);
});

test('without Claude Code on the PC a reply is refused before anything is started', async (t) => {
  const { root } = makeStore(t, { realFolder: true });
  started.length = 0;
  const q = { project: PROJECT, id: ID, text: 'hi', force: true };
  for (const claudePath of [undefined, '', path.join(root, 'no-such-program.exe')]) {
    const s = new Sessions({ root, claudePath, help: '' });
    const states = [];
    assert.deepEqual(s.precheck(q), { error: 'Claude Code was not found on this PC.' });
    assert.deepEqual(await s.send(q, (e) => states.push(e)), { error: 'Claude Code was not found on this PC.' });
    assert.deepEqual(states, [], 'nothing was reported as running');
  }
  assert.equal(started.length, 0);
});

test('a reply resumes the session headless in its own folder, without the tools that act outside it', async (t) => {
  const { root, cwd } = makeStore(t, { realFolder: true });
  started.length = 0;
  underElectron(t);
  t.after(() => {
    child = quiet;
  });
  child = (o) => {
    o.onLine(rec({ type: 'system', subtype: 'init', session_id: ID }));
    o.onLine('not a record');
    o.onLine(rec({ type: 'result', is_error: false, result: 'done', session_id: ID }));
    return quiet();
  };
  const s = new Sessions({ root, claudePath: CLAUDE, permissionMode: 'acceptEdits', disallowed: ['WebFetch', 'not a tool name!'], help: '' });
  const q = { project: PROJECT, id: ID, force: true };
  const states = [];
  const out = await s.send({ ...q, text: '  carry on \n', model: 'claude-sonnet-5-5', effort: 'high' }, (e) => states.push(e));
  assert.deepEqual(out, { ok: true, sessionId: ID, error: undefined });
  const key = `${PROJECT}/${ID}`;
  assert.deepEqual(states, [{ key, state: 'running' }, { key, state: 'idle', ok: true, sessionId: ID, error: undefined }]);
  assert.equal(started.length, 1, 'one program was asked for, and it was the stand-in that answered');
  assert.deepEqual([started[0].cmd, started[0].cwd, started[0].stdin], [CLAUDE, cwd, 'carry on']);
  // It gets this PC's environment, less what this app's own Electron runs under.
  assert.deepEqual([started[0].env.ELECTRON_RUN_AS_NODE, started[0].env[PATH_KEY]], [undefined, process.env[PATH_KEY]]);
  const shared =['--permission-mode', 'acceptEdits', '--permission-prompts', 'none', '--strict-mcp-config', '--no-chrome'];
  const off = toolsOff(['WebFetch']);
  assert.deepEqual(started[0].args, ['-p', '--resume', ID, '--output-format', 'stream-json', '--verbose', ...shared, '--model', 'claude-sonnet-5-5', '--effort', 'high', '--disallowedTools', off]);
  // What a reply is started without: each tool that acts outside the run, by name, and what apps.json switches off.
  for (const name of [...OUTWARD_TOOLS, 'WebFetch']) assert.ok(off.split(',').includes(name), name);

  // An answer in a copy leaves the session alone: the copy's own id comes back.
  child = (o) => {
    o.onLine(rec({ type: 'result', result: 'done', session_id: COPY }));
    return quiet();
  };
  assert.deepEqual(await s.send({ ...q, text: 'try another way', fork: true }), { ok: true, sessionId: COPY, error: undefined });
  assert.deepEqual(started[1].args, ['-p', '--resume', ID, '--output-format', 'stream-json', '--verbose', ...shared, '--fork-session', '--disallowedTools', off]);

  // With Claude Code's own tool servers allowed, they are not shut out.
  const own = new Sessions({ root, claudePath: CLAUDE, mcp: 'claude-code', help: '' });
  await own.send({ ...q, text: 'hi' });
  assert.deepEqual(started[2].args, ['-p', '--resume', ID, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'auto', '--permission-prompts', 'none', '--disallowedTools', toolsOff([])]);
  // A build of Claude Code that has never heard of a flag is not given it.
  const old = new Sessions({ root, claudePath: CLAUDE, help: 'Usage: claude [options]\n  --model <model>\n  --resume [id]\n  --disallowedTools <tools...>' });
  await old.send({ ...q, text: 'hi', model: 'm', effort: 'high' });
  assert.deepEqual(started[3].args, ['-p', '--resume', ID, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'auto', '--model', 'm', '--disallowedTools', toolsOff([])]);
});

test('a reply that fails says why, and one that is stopped says so', async (t) => {
  const { root } = makeStore(t, { realFolder: true });
  started.length = 0;
  t.after(() => {
    child = quiet;
  });
  const s = new Sessions({ root, claudePath: CLAUDE, hide: OWN_RUNS, help: '' });
  const q = { project: PROJECT, id: ID, text: 'hi', force: true };
  // Claude Code's own words when it reports an error...
  child = (o) => {
    o.onLine(rec({ type: 'result', is_error: true, result: 'Credit balance is too low', session_id: ID }));
    return quiet();
  };
  assert.deepEqual(await s.send(q), { ok: false, sessionId: ID, error: 'Credit balance is too low' });
  // ...what it printed when it ended without a result, cut short...
  child = () => ({ code: 1, stderr: `${'e'.repeat(500)}\n`, ms: 1, timedOut: false });
  assert.deepEqual(await s.send(q), { ok: false, sessionId: ID, error: `${'e'.repeat(400)}...` });
  // ...and a plain sentence when it printed nothing.
  child = () => ({ code: 1, stderr: '', ms: 1, timedOut: false });
  assert.equal((await s.send(q)).error, 'Claude Code stopped without an answer.');
  // A program that could not be run at all.
  child = () => {
    throw new Error('spawn EPERM');
  };
  assert.deepEqual(await s.send(q), { ok: false, error: 'spawn EPERM' });

  // While a reply is running the session says so, a second reply is refused, and Stop ends the first.
  child = (o) => new Promise((resolve, reject) => o.signal.addEventListener('abort', () => reject(new Error('cancelled'))));
  const states = [];
  const pending = s.send(q, (e) => states.push(e.state));
  assert.match(s.precheck(q).error, /already running/);
  assert.equal(s.list()[0].sending, true);
  assert.equal(s.stop(PROJECT, COPY), false, 'nothing is running in that one');
  assert.equal(s.stop(PROJECT, ID), true);
  assert.deepEqual(await pending, { ok: false, error: 'Stopped.' });
  assert.deepEqual(states, ['running', 'idle']);
  assert.equal(s.list()[0].sending, false);
  assert.equal(s.stop(PROJECT, ID), false);
  // Closing the app stops whatever is still running.
  const last = s.send(q);
  s.stopAll();
  assert.deepEqual(await last, { ok: false, error: 'Stopped.' });
});

test('a session is named by its owner, else by Claude Code, else by what was asked in it', (t) => {
  const root = path.join(tmp(t), 'projects');
  const dir = path.join(root, PROJECT);
  fs.mkdirSync(dir, { recursive: true });
  const id = (n) => `aaaaaaaa-0000-4000-8000-00000000000${n}`;
  // Each a minute older than the one before, so the order they are listed in is known.
  const put = (n, lines) => {
    const file = path.join(dir, `${id(n)}.jsonl`);
    fs.writeFileSync(file, lines.length ? `${lines.join('\n')}\n` : '');
    const when = new Date(Date.now() - n * 60_000);
    fs.utimesSync(file, when, when);
  };
  const generated = rec({ type: 'ai-title', aiTitle: 'Generated' });
  const asked = 'Please look at the build, then run every test again and tell me which of them still fail';
  put(1, [user('u1', 'first'), generated, rec({ type: 'custom-title', customTitle: 'Mine' })]);
  // Claude Code goes on writing a title of its own after the owner has named the session: the owner's name stays.
  put(2, [user('u1', 'first'), rec({ type: 'custom-title', customTitle: 'Mine too' }), user('u2', 'second'), generated, user('u3', 'third'), generated]);
  put(3, [user('u1', 'first'), generated]);
  put(4, [user('u1', asked.replace('Please look', 'Please   look').replace('at the', 'at\nthe'))]);
  put(5, [said('a1', [{ type: 'text', text: 'hello' }]), rec({ type: 'last-prompt', lastPrompt: 'what was asked last' })]);
  put(6, [rec({ type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: [{ type: 'text', text: 'hello' }] } })]);
  put(7, []);
  fs.writeFileSync(path.join(dir, 'notes.jsonl'), `${user('u1', 'not a session')}\n`);
  fs.writeFileSync(path.join(dir, `${id(8)}.txt`), 'not a session either');
  const s = new Sessions({ root, activeMs: 30_000 });
  const rows = s.list();
  assert.deepEqual(rows.map((r) => r.id), [1, 2, 3, 4, 5, 6].map(id), 'newest first; an empty file and files of other kinds are not sessions');
  assert.deepEqual(rows.map((r) => r.title), ['Mine', 'Mine too', 'Generated', `${asked.slice(0, 60)}...`, 'what was asked last', 'Untitled session']);
  assert.ok(rows.every((r) => !r.active));
  // The folder is the last part of where the session ran, or Claude Code's own name for it when that is not known.
  assert.deepEqual([rows[0].folder, rows[0].cwd, rows[5].folder, rows[5].cwd], ['proj', 'C:\\work\\proj', PROJECT, '']);
  assert.deepEqual(s.list(2).map((r) => r.id), [id(1), id(2)]);
  assert.deepEqual([s.read(PROJECT, id(1)).title, s.read(PROJECT, id(2)).title], ['Mine', 'Mine too']);
});

const REPORT = [
  'You are currently using your subscription to power your Claude Code usage',
  '',
  'Current session: 21% used · resets Jan 15, 10:59pm (Europe/Berlin)',
  'Current week (all models): 29% used · resets Jan 16, 10:59pm (Europe/Berlin)',
  'Current week (Opus): 56% used · resets Jan 16, 10:59pm (Europe/Berlin)',
  '',
  "What's contributing to your usage?",
  '  88%  Start fresh when you switch tasks',
].join('\n');
const NO_WINDOWS = 'Claude Code reported no plan windows (this sign-in may be on API billing).';

test('plan usage: the /usage report is read into windows', () => {
  const u = parseUsage(REPORT);
  assert.deepEqual(
    u.windows.map((w) => `${w.key}|${w.name}|${w.percent}|${w.resets}`),
    ['session|5-hour window|21|Jan 15, 10:59pm', 'week|This week, all models|29|Jan 16, 10:59pm', 'week:opus|This week, Opus|56|Jan 16, 10:59pm'],
  );
  assert.equal(u.plan, 'Claude subscription');
  // Windows line ends, a figure with a fraction, a window with no reset time. The plan is named only when the
  // report says it outright: a sign-in of any other kind is left unnamed, not guessed at.
  const other = parseUsage('Usage is billed to an API key.\r\nCurrent session: 20.6% used\r\nCurrent week: 3.2% used · resets Jan 20, 9am\r\n');
  assert.deepEqual(other, {
    windows: [
      { key: 'session', name: '5-hour window', percent: 21, resets: '' },
      { key: 'week', name: 'This week, all models', percent: 3, resets: 'Jan 20, 9am' },
    ],
    plan: '',
  });
  assert.deepEqual(parseUsage(''), { windows: [], plan: '' });
  assert.deepEqual(parseUsage(undefined), { windows: [], plan: '' });
  assert.deepEqual(parseUsage('Current session: a lot used'), { windows: [], plan: '' });
});

test('a recent usage answer is reused, several askers share one run, and a forced look always asks', async () => {
  let calls = 0;
  const usage = new Usage({ run: async () => (calls += 1) && REPORT });
  const first = await usage.get();
  assert.equal(first.windows.length, 3);
  assert.equal(typeof first.at, 'number');
  assert.equal(await usage.get(), first);
  assert.equal(calls, 1, 'a recent answer is reused');
  await usage.get(true);
  assert.equal(calls, 2);

  // Several windows asking at once share one run.
  let asked = 0;
  let answer;
  const slow = new Usage({
    run: () =>
      new Promise((resolve) => {
        asked += 1;
        answer = resolve;
      }),
  });
  const all = [slow.get(), slow.get(), slow.get(true)];
  answer(REPORT);
  const [a, b, c] = await Promise.all(all);
  assert.ok(a === b && b === c && a.windows.length === 3);
  assert.equal(asked, 1);

  // An answer goes stale.
  let fresh = 0;
  const brief = new Usage({ ttlMs: 20, run: async () => (fresh += 1) && REPORT });
  await brief.get();
  await wait(60);
  await brief.get();
  assert.equal(fresh, 2);
});

test('with no plan windows to show, or no report at all, Claude Code is not asked again for a while', async () => {
  // A failure is reported in its own words and kept: asking again a moment later would only fail again. It is
  // kept for longer than a good answer is (ttlMs), until somebody asks for a fresh look.
  let tries = 0;
  const flaky = new Usage({
    ttlMs: 20,
    run: async () => {
      tries += 1;
      if (tries === 1) throw new Error('no answer');
      return REPORT;
    },
  });
  const bad = await flaky.get();
  assert.deepEqual([bad.windows, bad.error], [[], 'no answer']);
  await wait(60);
  assert.equal(await flaky.get(), bad);
  assert.equal(tries, 1);
  assert.equal((await flaky.get(true)).windows.length, 3);
  assert.equal(tries, 2);

  // How long to wait before asking again by itself can be set.
  let again = 0;
  const soon = new Usage({
    retryMs: 20,
    run: async () => {
      again += 1;
      throw new Error('no answer');
    },
  });
  await soon.get();
  await soon.get();
  assert.equal(again, 1);
  await wait(60);
  await soon.get();
  assert.equal(again, 2);

  // A report with no windows in it (a sign-in billed per call, say) is an answer, and is kept the same way.
  let looks = 0;
  const perCall = new Usage({ ttlMs: 20, run: async () => (looks += 1) && 'You are using an API key.' });
  const none = await perCall.get();
  assert.deepEqual([none.windows, none.plan, none.error, none.final], [[], '', NO_WINDOWS, undefined]);
  await wait(60);
  assert.equal(await perCall.get(), none);
  assert.equal(looks, 1);
  await perCall.get(true);
  assert.equal(looks, 2);
});

test('the usage report is asked for in a run of its own that keeps no session and has no tools', async (t) => {
  started.length = 0;
  underElectron(t);
  t.after(() => {
    child = quiet;
  });
  const cwd = tmp(t);
  // Without Claude Code there is nobody to ask.
  const missing = await new Usage({ cwd, help: '' }).get();
  assert.deepEqual([missing.windows, missing.error], [[], 'Claude Code was not found on this PC.']);
  assert.equal(started.length, 0);

  child = (o) => {
    o.onLine('not a record');
    o.onLine(rec({ type: 'result', result: REPORT }));
    return quiet();
  };
  const got = await new Usage({ claudePath: CLAUDE, cwd, permissionMode: 'plan', help: '' }).get();
  assert.equal(got.windows.length, 3);
  assert.deepEqual(started[0].args, ['-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--permission-mode', 'plan', '--permission-prompts', 'none', '--strict-mcp-config', '--no-chrome', '--tools', '']);
  assert.deepEqual([started[0].cmd, started[0].cwd, started[0].stdin], [CLAUDE, cwd, '/usage']);
  assert.deepEqual([started[0].env.ELECTRON_RUN_AS_NODE, started[0].env[PATH_KEY]], [undefined, process.env[PATH_KEY]]);

  // An older build is asked without the flags it has never heard of.
  await new Usage({ claudePath: CLAUDE, cwd, help: 'Usage: claude [options]\n  --disallowedTools <tools...>' }).get();
  for (const flag of ['--no-session-persistence', '--permission-prompts', '--strict-mcp-config', '--no-chrome', '--tools']) assert.ok(!started[1].args.includes(flag), flag);
  assert.deepEqual(started[1].args.slice(0, 6), ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'auto']);

  // No report: the run took too long, or ended without one.
  child = () => ({ code: null, stderr: '', ms: 45_000, timedOut: true });
  assert.equal((await new Usage({ claudePath: CLAUDE, cwd, help: '' }).get()).error, 'Claude Code did not answer in time.');
  child = (o) => {
    o.onLine(rec({ type: 'result', result: 7 }));
    return quiet();
  };
  assert.equal((await new Usage({ claudePath: CLAUDE, cwd, help: '' }).get()).error, 'Claude Code gave no usage report.');
});

test('when a model answered in place of the report, the question is not asked again unless somebody asks for it', async (t) => {
  started.length = 0;
  t.after(() => {
    child = quiet;
  });
  const cwd = tmp(t);
  const answerOf = (record) => (o) => {
    o.onLine(rec({ type: 'result', ...record }));
    return quiet();
  };
  // No turn and no cost: Claude Code wrote this itself. It shows no plan windows, so it is asked again later.
  child = answerOf({ result: 'You are using an API key.', num_turns: 0, total_cost_usd: 0 });
  const own = new Usage({ claudePath: CLAUDE, cwd, help: '', retryMs: 20 });
  const first = await own.get();
  assert.deepEqual([first.error, first.final], [NO_WINDOWS, undefined]);
  await wait(60);
  await own.get();
  assert.equal(started.length, 2, 'asked again after the wait');

  // A turn or a cost means the words "/usage" went to a model as a question. On such a sign-in every look would
  // be a model call somebody pays for, so it is never repeated by itself, however long ago it was.
  for (const record of [{ num_turns: 1, total_cost_usd: 0.002 }, { num_turns: 2 }, { total_cost_usd: 0.01 }]) {
    started.length = 0;
    child = answerOf({ result: 'I cannot see your plan usage from here.', ...record });
    const paid = new Usage({ claudePath: CLAUDE, cwd, help: '', ttlMs: 20, retryMs: 20 });
    const answer = await paid.get();
    assert.deepEqual([answer.windows, answer.plan, answer.error, answer.final], [[], '', 'This sign-in has no plan usage report in Claude Code.', true], JSON.stringify(record));
    await wait(60);
    assert.equal(await paid.get(), answer);
    assert.equal(started.length, 1, 'not asked again by itself');
    // Refresh still asks, and a real report then counts as one.
    child = answerOf({ result: REPORT, num_turns: 0, total_cost_usd: 0 });
    const real = await paid.get(true);
    assert.deepEqual([real.windows.length, real.final, started.length], [3, undefined, 2]);
  }
});

// A build without --tools cannot be told "no tools" that way. Like every other run that is to have none, the usage
// run then names the tools it must not have: a build that did not know /usage could do nothing with the question.
test('on a build that has no --tools flag the usage run is still started without tools', async (t) => {
  started.length = 0;
  t.after(() => {
    child = quiet;
  });
  child = (o) => {
    o.onLine(rec({ type: 'result', result: REPORT }));
    return quiet();
  };
  await new Usage({ claudePath: CLAUDE, cwd: tmp(t), help: 'Usage: claude [options]\n  --disallowedTools <tools...>' }).get();
  const { args } = started[0];
  const off = String(args[args.indexOf('--disallowedTools') + 1] || '').split(',');
  assert.ok(args.includes('--disallowedTools'));
  for (const name of [...WRITE_TOOLS, ...OUTWARD_TOOLS]) assert.ok(off.includes(name), name);
});
