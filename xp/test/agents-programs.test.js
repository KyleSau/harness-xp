// Unit tests for the Task Manager's picture of what is running: the tasks and model calls this app started
// (agents.js) and the programs running out of project folders (programs.js). The PC itself is never asked: every
// list of processes here is made up, and the only programs ended are throwaway ones started for the test.
// node --test test/agents-programs.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');

const { Agents, describe, endProcess, isPid } = require('../mux/agents');
const { readScan, running, biggest, describeCommand, endProgram, tree, children } = require('../mux/programs');

// A throwaway program that starts a second one under it and prints that one's process id. Each ends by itself
// after half a minute, so nothing is left behind even when a test is cut short.
const IDLE = 'setTimeout(()=>{},30000)';
const PARENT = `const c=require('child_process').spawn(process.execPath,['-e','${IDLE}'],{stdio:'ignore',windowsHide:true});console.log(c.pid);${IDLE}`;
async function throwaway() {
  const child = spawn(process.execPath, ['-e', PARENT], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const under = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.stdout.once('data', (d) => resolve(Number(String(d).trim())));
  });
  return { child, under };
}
const alive = (pid) => {
  try {
    process.kill(pid, 0); // signal 0 ends nothing: it only asks whether the process is there
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
};
const gone = async (pid) => {
  for (let i = 0; i < 100 && alive(pid); i += 1) await new Promise((r) => setTimeout(r, 50));
  return !alive(pid);
};

test('what is running: tasks, their agents, what each is doing', () => {
  const a = new Agents();
  a.note(null);
  a.note({ type: 'begin', mode: 'single', prompt: 'an event that names no task' });
  a.note({ taskId: 't1', type: 'begin', mode: 'plan', prompt: 'Build the\nthing' });
  a.note({ taskId: 't1', type: 'leg-start', leg: { id: 'L1', role: 'plan', label: 'Opus', engine: 'claude' } });
  a.note({ taskId: 't1', type: 'leg-pid', legId: 'L1', pid: 4242 });
  a.note({ taskId: 't1', type: 'leg-tool', legId: 'L1', name: 'Read', input: '{"file":"a.py"}' });
  a.note({ taskId: 't1', type: 'plan', plan: { title: 'Word count tool', tasks: [] } });
  a.note({ taskId: 't2', type: 'begin', mode: 'reply', kind: 'reply', prompt: 'Reply in a session: hi' });
  a.note({ taskId: 't2', type: 'leg-start', leg: { id: 'R1', role: 'reply', label: 'Haiku', engine: 'claude' } });
  a.note({ taskId: 't2', type: 'leg-text', legId: 'R1', delta: 'Hello\nthere' });
  a.note({ taskId: 'ghost', type: 'leg-start', leg: { id: 'X', role: 'solve' } }); // an event for a task never begun
  assert.equal(a.count(), 2);
  assert.deepEqual([...a.pids()], [4242]);
  const snap = a.snapshot();
  assert.deepEqual(snap.map((t) => `${t.title}|${t.mode}|${t.kind}|${t.agents.length}`), ['Word count tool|plan|task|1', 'Reply in a session: hi|reply|reply|1']);
  const planner = snap[0].agents[0];
  assert.deepEqual([planner.id, planner.role, planner.label, planner.engine, planner.doing, planner.tools, planner.pid], ['L1', 'plan', 'Opus', 'claude', 'Read {"file":"a.py"}', 1, 4242]);
  const reply = snap[1].agents[0];
  assert.deepEqual([reply.doing, reply.tools, reply.pid], ['writing: Hello there', 0, null]);
  a.note({ taskId: 't1', type: 'leg-text', legId: 'L1', delta: 'Here is the plan' });
  a.note({ taskId: 't1', type: 'leg-end', legId: 'L1' });
  assert.equal(a.count(), 1);
  // Building the plan continues the same task: its row stays one row.
  a.note({ taskId: 't1', type: 'begin', mode: 'build', prompt: 'Build the thing' });
  assert.equal(a.tasks.size, 2);
  a.note({ taskId: 't1', type: 'done' });
  a.note({ taskId: 't2', type: 'done' });
  assert.equal(a.count(), 0);
  assert.deepEqual(a.snapshot(), []);
  a.sample();
  assert.equal(a.history[a.history.length - 1].agents, 0);
});

test('a long request is cut short in the list, and the graph keeps the last two minutes', () => {
  const a = new Agents();
  a.note({ taskId: 't1', type: 'begin', mode: 'single', prompt: `Summarise ${'this and '.repeat(30)}` });
  const { title } = a.snapshot()[0];
  assert.ok(title.startsWith('Summarise this and this') && title.endsWith('...'));
  assert.equal(title.length, 83);
  // A model call with no name to show is listed by its model.
  a.note({ taskId: 't1', type: 'leg-start', leg: { id: 'L1', role: 'solve', model: 'h', engine: 'claude', nodeId: 3 } });
  const agent = a.snapshot()[0].agents[0];
  assert.deepEqual([agent.label, agent.nodeId, agent.doing], ['h', 3, 'starting']);
  // One sample a second: 130 of them leave the last 120.
  for (let i = 0; i < 130; i += 1) a.sample(1000 + i);
  assert.equal(a.history.length, 120);
  assert.deepEqual([a.history[0], a.history[119]], [{ at: 1010, agents: 1, tasks: 1 }, { at: 1129, agents: 1, tasks: 1 }]);
});

test('a command line is described without being kept', () => {
  assert.deepEqual(describe('claude.exe -p --model claude-haiku-5-5 --resume abc --output-format stream-json'), { model: 'claude-haiku-5-5', resume: true, via: 'headless run' });
  assert.equal(describe('claude.exe --output-format stream-json --verbose --input-format stream-json').via, 'VS Code or SDK');
  assert.deepEqual(describe('claude.exe --model="claude-opus-5-5" --print "what is in this folder"'), { model: 'claude-opus-5-5', resume: false, via: 'headless run' });
  // The letter p inside a longer flag is not the headless switch.
  assert.equal(describe('claude.exe --permission-mode plan').via, 'interactive');
  assert.deepEqual(describe(''), { model: '', resume: false, via: 'interactive' });
  assert.deepEqual(describe(undefined), { model: '', resume: false, via: 'interactive' });
  // What was asked can be on the command line too, and none of it comes back.
  assert.ok(!JSON.stringify(describe('claude.exe -p --model m "the words of a private request"')).includes('private'));
});

test('ending a process ends everything it started, and something that is not a process id ends nothing', { timeout: 60_000 }, async () => {
  const { child, under } = await throwaway();
  try {
    assert.ok(child.exitCode === null && alive(under), 'both are running');
    assert.equal(await endProcess(child.pid), true);
    assert.ok(await gone(child.pid), 'the program is gone');
    assert.ok(await gone(under), 'and so is the one it started');
    assert.equal(await endProcess('not a number'), false);
    // What may be ended is a whole process number above 4: 0 and 4 are Windows itself. Asked of the check alone,
    // so that nothing is ever started with one of these.
    for (const not of [0, 4, -1, 1.5, NaN, null, undefined, '', false, '1234', [1234]]) assert.equal(isPid(not), false, String(not));
    assert.equal(isPid(child.pid), true);
  } finally {
    child.kill();
  }
});

const D = 'C:\\Users\\me\\Desktop';
/** A made-up scan. Each process: pid, parent, name, MB, started, command line. */
const scanOf = (p, l = [], g = []) => readScan({ p, l, g });
const base = [
  [10, 1, 'explorer.exe', 80, 1000, ''],
  // A dev server Claude Code started in a project folder, and its worker.
  [400, 10, 'claude.exe', 500, 5000, 'claude.exe'],
  [410, 400, 'node.exe', 60, 5100, `"node" "${D}\\shop-api\\node_modules\\.bin\\..\\next\\dist\\bin\\next" dev -p 3212`],
  [411, 410, 'node.exe', 1500, 5200, `"C:\\Program Files\\nodejs\\node.exe" ${D}\\shop-api\\node_modules\\next\\dist\\server\\lib\\start-server.js`],
  // Two copies of a tool server from two sessions.
  [420, 400, 'python.exe', 5, 5300, `C:/Python313/python.exe ${D.replace(/\\/g, '/')}/notes-app/tool_server.py`],
  [430, 400, 'python.exe', 5, 5400, `C:/Python313/python.exe ${D.replace(/\\/g, '/')}/notes-app/tool_server.py`],
  // Someone looking at a project's file in a shell is not a program of that project.
  [150, 10, 'powershell.exe', 60, 2500, `powershell -Command "Get-Content ${D}\\notes-app\\tool_server.py"`],
  // A script started by hand.
  [300, 10, 'python.exe', 70, 4000, `python ${D}\\inventory-tool\\serve.py --port 8000`],
  // A program that runs from somewhere else.
  [500, 10, 'node.exe', 40, 6000, 'node C:\\Tools\\elsewhere\\server.js'],
];

test('everything running out of a project folder is listed once, with who started it', () => {
  const s = scanOf(base, [[3212, 411], [8000, 300]], [[411, 300], [300, 99999999]]);
  const rows = running(s, { bases: [D], selfPid: 7, totalGpuMb: 8192, now: 10_000 });
  assert.deepEqual(rows, [
    // The worker under the dev server is counted inside it, not listed again.
    { key: 'shop-api|next dev -p 3212|Claude Code', folder: 'shop-api', what: 'next dev -p 3212', count: 1, by: 'Claude Code', roots: [410], pids: [410, 411], memMb: 1560, gpuMb: 300, ms: 4900, ports: [3212] },
    // More graphics memory than the whole card has is a misreading, and is left out.
    { key: 'inventory-tool|serve.py --port 8000|', folder: 'inventory-tool', what: 'serve.py --port 8000', count: 1, by: '', roots: [300], pids: [300], memMb: 70, gpuMb: 0, ms: 6000, ports: [8000] },
    // Copies of the same thing in the same folder share a row.
    { key: 'notes-app|tool_server.py|Claude Code', folder: 'notes-app', what: 'tool_server.py', count: 2, by: 'Claude Code', roots: [420, 430], pids: [420, 430], memMb: 10, gpuMb: 0, ms: 4700, ports: [] },
  ]);
  // When the size of the card is not known, a figure is taken as it comes.
  assert.equal(running(s, { bases: [D], selfPid: 7 }).find((r) => r.folder === 'inventory-tool').gpuMb, 99999999);
  // With no project folders to watch there is nothing to list.
  assert.deepEqual(running(s, { selfPid: 7 }), []);
  assert.deepEqual(running(s, { bases: [''], folders: [null], selfPid: 7 }), []);
});

test('a program is named after the deepest watched folder it is under, whatever the slashes and letter case', () => {
  const s = scanOf([
    [1, 9, 'node.exe', 30, 0, `node ${D}\\work\\shop-api\\server.js`],
    [2, 9, 'python.exe', 20, 0, 'python c:/users/ME/desktop/Notes-App/run.py'],
    [3, 9, 'dotnet.exe', 10, 0, `dotnet "${D}\\My Project\\bin\\app.dll"`],
  ]);
  // The Desktop holds projects and so does Desktop\work: what is under work is named by its own folder there.
  assert.deepEqual(running(s, { bases: [`${D}\\`, 'C:/Users/me/Desktop/work/'], selfPid: 99 }).map((r) => r.folder), ['shop-api', 'Notes-App', 'My Project']);
  assert.deepEqual(running(s, { bases: [D], selfPid: 99 }).map((r) => r.folder), ['work', 'Notes-App', 'My Project']);
});

test('a script that sits right in a watched folder is named by its file, without what follows it on the line', () => {
  const s = scanOf([
    [1, 9, 'python.exe', 40, 0, `python ${D}\\report.py --out ${D}\\out\\today.csv`],
    [2, 9, 'node.exe', 30, 0, `node "${D}\\my tool.js" --watch`],
    [3, 9, 'node.exe', 20, 0, `"C:\\Program Files\\nodejs\\node.exe" ${D}\\shop-api\\server.js --port 3000`],
  ]);
  assert.deepEqual(running(s, { bases: [D], selfPid: 99 }).map((r) => r.folder), ['report.py', 'my tool.js', 'shop-api']);
});

test('a single project folder is matched by its whole name, not by how the name starts', () => {
  const F = `${D}\\inventory-tool`;
  const s = scanOf([
    [1, 9, 'python.exe', 50, 0, `python ${F}\\serve.py`], // a file inside it
    [2, 9, 'python.exe', 40, 0, `python -m http.server --directory "${F}"`], // the folder itself, in quotes
    [3, 9, 'node.exe', 30, 0, `node C:\\Tools\\run.js --dir ${F}`], // the folder at the end of the line
    [4, 9, 'node.exe', 20, 0, `node ${F.toUpperCase()}\\tools\\x.js`], // typed in other letters
    [5, 9, 'node.exe', 10, 0, `node ${F}-old\\server.js`], // another folder, whose name only starts the same
  ]);
  const seen = (folders) => running(s, { folders, selfPid: 99 }).map((r) => `${r.folder}: ${r.what}`);
  const four = ['inventory-tool: serve.py', 'inventory-tool: http.server --directory inventory-tool', 'inventory-tool: run.js --dir inventory-tool', 'inventory-tool: x.js'];
  assert.deepEqual(seen([F]), four);
  assert.deepEqual(seen(['C:/Users/me/Desktop/inventory-tool/']), four);
  assert.deepEqual(seen([F, `${F}-old`]), [...four, 'inventory-tool-old: server.js']);
});

test('a project folder watched by name wins over the folder that holds it', () => {
  const s = scanOf([
    [1, 9, 'node.exe', 20, 0, `node ${D}\\inventory-tool\\tools\\x.js`],
    [2, 9, 'node.exe', 10, 0, `node ${D}\\inventory-tool\\server.js`],
  ]);
  const rows = running(s, { bases: [D], folders: [`${D}\\inventory-tool\\tools`], selfPid: 99 });
  assert.deepEqual(rows.map((r) => r.folder), ['tools', 'inventory-tool']);
});

test('what this app started itself is not listed among the others', () => {
  const s = scanOf([
    [7, 10, 'electron.exe', 300, 1, 'electron .'],
    [800, 7, 'node.exe', 100, 1, `node ${D}\\shop-api\\server.js`],
    [900, 10, 'node.exe', 50, 1, `node ${D}\\shop-api\\server.js`],
  ]);
  const row = (r) => [r.folder, r.count, r.roots, r.memMb];
  assert.deepEqual(running(s, { bases: [D], selfPid: 7 }).map(row), [['shop-api', 1, [900], 50]]);
  // Seen from any other program, both copies are somebody else's.
  assert.deepEqual(running(s, { bases: [D], selfPid: 1 }).map(row), [['shop-api', 2, [800, 900], 150]]);
});

test('who started a program is read from what it runs under, through any shell in between', () => {
  const s = scanOf([
    [20, 1, 'Code.exe', 400, 1, ''],
    [21, 20, 'cmd.exe', 5, 1, 'cmd /c npm run dev'],
    [22, 21, 'node.exe', 80, 1, `node ${D}\\shop-api\\server.js`],
    [30, 1, 'WindowsTerminal.exe', 100, 1, ''],
    [31, 30, 'powershell.exe', 60, 1, 'powershell'],
    [32, 31, 'python.exe', 40, 1, `python ${D}\\notes-app\\run.py`],
    [40, 1, 'devenv.exe', 900, 1, ''],
    [41, 40, 'dotnet.exe', 20, 1, `dotnet ${D}\\inventory-tool\\bin\\app.dll`],
    [50, 1, 'explorer.exe', 80, 1, ''],
    [51, 50, 'node.exe', 10, 1, `node ${D}\\blog\\build.js`],
  ]);
  const rows = running(s, { bases: [D], selfPid: 99 });
  assert.deepEqual(rows.map((r) => `${r.folder}: ${r.by}`), ['shop-api: VS Code', 'notes-app: A terminal', 'inventory-tool: Visual Studio', 'blog: ']);
});

test('the largest programs on the PC are listed one row per name', () => {
  const s = scanOf(
    [
      [0, 0, 'System Idle Process', 1, 0, ''],
      [4, 0, '', 9999, 0, ''], // a process whose name could not be read
      [10, 1, 'chrome.exe', 400, 0, ''],
      [11, 10, 'Chrome.exe', 300, 0, ''],
      [12, 10, 'chrome.exe', 200, 0, ''],
      [20, 1, 'game.exe', 800, 0, ''],
      [30, 1, 'node.exe', 500, 0, ''],
      [40, 1, 'notepad.exe', 20, 0, ''],
    ],
    [],
    [[10, 500], [11, 250], [20, 99999999], [30, 30]],
  );
  const row = (r) => [r.name, r.memMb, r.gpuMb, r.count];
  assert.deepEqual(biggest(s, { limit: 3, totalGpuMb: 8192 }).map(row), [
    ['chrome.exe', 900, 750, 3],
    ['game.exe', 800, 0, 1],
    ['node.exe', 500, 30, 1],
  ]);
  assert.deepEqual(biggest(s).map((r) => r.name), ['chrome.exe', 'game.exe', 'node.exe', 'notepad.exe']);
});

test('command lines are shortened to what a person would call them', () => {
  assert.equal(describeCommand('"C:\\Program Files\\nodejs\\node.exe" "C:\\Program Files\\nodejs/node_modules/npm/bin/npx-cli.js" next dev -p 3417'), 'next dev -p 3417');
  assert.equal(describeCommand('node "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js" run dev'), 'run dev');
  assert.equal(describeCommand('C:\\Py\\python.exe -u web.py --no-tunnel'), 'web.py --no-tunnel');
  assert.equal(describeCommand('python -m http.server 8000'), 'http.server 8000');
  assert.equal(describeCommand(`python ${D}\\notes-app\\run.py --config ${D}\\notes-app\\settings.json`), 'run.py --config settings.json');
  // Four words and sixty characters are enough to tell one from another.
  assert.equal(describeCommand('node server.js one two three four'), 'server.js one two three');
  assert.equal(describeCommand(`node ${'a'.repeat(70)}.js`), 'a'.repeat(60));
  assert.equal(describeCommand('python.exe'), 'program');
  assert.equal(describeCommand('python -u -B'), 'program');
  assert.equal(describeCommand(''), 'program');
});

test('a scan with one process, or none, still reads', () => {
  // PowerShell writes a list of one row as that row alone.
  const one = readScan({ p: [5, 1, 'python.exe', 3, 0, 'python x.py'], l: [80, 5], g: [5, 100] });
  assert.deepEqual(one.procs.get(5), { pid: 5, ppid: 1, name: 'python.exe', mem: 3, started: 0, cmd: 'python x.py' });
  assert.equal(one.ports.get(80), 5);
  assert.equal(one.gpu.get(5), 100);
  assert.equal(one.failed, false);
  const none = readScan({ p: [], l: null, g: undefined }, true);
  assert.deepEqual([none.procs.size, none.ports.size, none.gpu.size, none.failed], [0, 0, 0, true]);
  // A process with nothing known about it but its ids.
  assert.deepEqual(readScan({ p: [[9, 1, null, null, null, null]] }).procs.get(9), { pid: 9, ppid: 1, name: '', mem: 0, started: 0, cmd: '' });
  // A process shows up once per graphics adapter: its largest figure is kept. A port listened on twice (IPv4 and
  // IPv6) belongs to the first that was listed.
  const twice = readScan({ p: [], l: [[80, 5], [80, 6]], g: [[5, 100], [5, 300], [5, 200]] });
  assert.equal(twice.gpu.get(5), 300);
  assert.equal(twice.ports.get(80), 5);
});

test('a process tree is everything under one process, and walking it always ends', () => {
  // On Windows process 0 is listed as its own parent.
  const s = scanOf([
    [0, 0, 'System Idle Process', 0, 0, ''],
    [4, 0, 'System', 0, 0, ''],
    [10, 4, 'a.exe', 0, 0, ''],
    [11, 10, 'b.exe', 0, 0, ''],
    [12, 10, 'c.exe', 0, 0, ''],
    [13, 11, 'd.exe', 0, 0, ''],
  ]);
  const kids = children(s.procs);
  const sorted = (list) => [...list].sort((a, b) => a - b);
  assert.deepEqual(kids.get(10), [11, 12]);
  assert.deepEqual(sorted(tree(10, kids)), [10, 11, 12, 13]);
  assert.deepEqual(sorted(tree(0, kids)), [0, 4, 10, 11, 12, 13]);
  assert.deepEqual(tree(99, kids), [99], 'a process with nothing under it, or one that is not there');
  assert.equal(tree(0, kids, 3).length, 3);
});

test('ending a program ends the whole tree under it, and never this app itself', { timeout: 60_000 }, async () => {
  const { child, under } = await throwaway();
  try {
    // A row that is this app, or that has this app inside it, is left alone, and the answer says so.
    const left = { ok: false, error: 'This app is running inside that one, so it was left alone.' };
    assert.deepEqual(await endProgram({ roots: [process.pid], pids: [process.pid] }), left);
    assert.deepEqual(await endProgram({ roots: [child.pid], pids: [child.pid, under, process.pid] }), left);
    assert.deepEqual(await endProgram({ roots: [child.pid], pids: [child.pid, under] }, { selfPid: child.pid }), left);
    // A row with nothing in it has nothing to end.
    assert.deepEqual(await endProgram({}), { ok: true });
    assert.ok(child.exitCode === null && alive(under), 'nothing was ended so far');
    assert.deepEqual(await endProgram({ roots: [child.pid], pids: [child.pid, under] }), { ok: true });
    assert.ok(await gone(child.pid), 'the program is gone');
    assert.ok(await gone(under), 'and so is the one it started');
  } finally {
    child.kill();
  }
});
