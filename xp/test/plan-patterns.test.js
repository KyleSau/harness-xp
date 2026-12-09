// Unit tests for how one piece of work is routed and run (patterns.js) and for plans: reading one, checking it and
// building it (plan.js). A stand-in answers for every model.  node --test test/plan-patterns.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { route, runPattern, parseCritique, parseGate, needsRevision, gatePrompt } = require('../mux/patterns');
const { parsePlan, parseAudit, ownershipClashes, buildPlan, buildReport, workerPrompt } = require('../mux/plan');

test('critique parsing: only real issues trigger a revision', () => {
  const revise = parseCritique('Sure!\n{"verdict":"revise","issues":[{"severity":"major","issue":"Off by one","suggestion":"use <="}]}\nHope that helps.');
  assert.equal(revise.verdict, 'revise');
  assert.ok(needsRevision(revise));
  assert.ok(!needsRevision(parseCritique('{"verdict":"revise","issues":[{"severity":"minor","issue":"wording"}]}')));
  assert.ok(!needsRevision(parseCritique('{"verdict":"approve","issues":[]}')));
  const junk = parseCritique('I think it is fine');
  assert.equal(junk.unreadable, true);
  assert.ok(!needsRevision(junk));
});

test('routing: difficulty picks the pattern and who does each job', () => {
  assert.deepEqual(route({ difficulty: 'trivial' }), { pattern: 'single', work: 'fast', difficulty: 'trivial' });
  assert.deepEqual(route({ difficulty: 'easy' }), { pattern: 'cascade', work: 'fast', judge: 'balanced', takeover: 'balanced', difficulty: 'easy' });
  assert.deepEqual(route({ difficulty: 'hard' }), { pattern: 'critique', work: 'frontier', judge: 'critic', difficulty: 'hard' });
  assert.equal(route({ difficulty: 'hard' }, 'fast').pattern, 'cascade');
  assert.equal(route({ difficulty: 'easy' }, 'quality').work, 'balanced');
  assert.equal(route({ difficulty: 'easy' }, 'no such objective').pattern, 'cascade', 'an objective nobody knows is the balanced one');
  assert.deepEqual(route({ difficulty: 'hard', kind: 'verify' }), { pattern: 'single', work: 'critic', difficulty: 'hard' });
  assert.equal(route({ difficulty: 'nonsense' }).difficulty, 'medium');
  // A pattern chosen by hand keeps who the route would have put to work, as far as it can.
  assert.equal(route({ difficulty: 'hard' }, 'balanced', 'single').pattern, 'single');
  assert.equal(route({ difficulty: 'trivial' }, 'balanced', 'critique').judge, 'critic');
  assert.deepEqual(route({ difficulty: 'hard' }, 'balanced', 'cascade'), { pattern: 'cascade', work: 'balanced', judge: 'critic', takeover: 'frontier', difficulty: 'hard' });
});

test('the gate: a hesitant yes is a no, and a no without a reason is not acted on', () => {
  assert.deepEqual(parseGate('{"accept": true, "confidence": 0.3, "issues": []}'), { accept: false, confidence: 0.3, issues: [], unreadable: false });
  assert.equal(parseGate('{"accept": true, "confidence": 0.3}', 0.2).accept, true, 'how sure is sure enough can be set');
  assert.deepEqual(parseGate('{"accept": true}'), { accept: true, confidence: 1, issues: [], unreadable: false });
  assert.equal(parseGate('{"accept": false, "issues": []}').accept, true, 'a reject with no reason is not acted on');
  assert.deepEqual(parseGate('{"accept": false, "confidence": 7, "issues": ["no test was run", "", 7]}'), { accept: false, confidence: 1, issues: ['no test was run'], unreadable: false });
  // A judge that cannot be understood must not throw work away.
  assert.equal(parseGate('gibberish').accept, true);
  assert.deepEqual(parseGate('{"accept": "yes"}'), { accept: true, confidence: 0, issues: [], unreadable: true });
});

const LANES = { fast: { id: 'f', label: 'Fast' }, balanced: { id: 'b', label: 'Bal' }, frontier: { id: 'o', label: 'Strong' }, critic: { id: 'c', label: 'Critic' } };
const legOf = (answers) => {
  const calls = [];
  const leg = async (o) => {
    calls.push({ role: o.role, model: o.model.id, tools: o.tools, nodeId: o.nodeId, prompt: o.prompt });
    const a = answers(o) || {};
    return { ok: a.ok !== false, text: a.text || '', costUsd: 0.01, steps: a.steps || [], role: o.role, model: o.model.id, error: a.error };
  };
  return { leg, calls };
};

test('cascade: accepted drafts stop there, rejected ones go to the stronger model', async () => {
  const plan = route({ difficulty: 'medium' });
  const ok = legOf((o) => (o.role === 'gate' ? { text: '{"accept": true, "confidence": 0.9, "issues": []}' } : { text: 'draft' }));
  const a = await runPattern({ prompt: 'p', cwd: '.', tools: 'all', plan, lanes: LANES, leg: ok.leg });
  assert.equal(a.result, 'draft');
  assert.deepEqual(ok.calls.map((c) => `${c.role}:${c.model}:${c.tools}`), ['draft:b:all', 'gate:c:none']);

  const bad = legOf((o) => (o.role === 'gate' ? { text: '{"accept": false, "confidence": 0.9, "issues": ["no test was run"]}' } : o.role === 'escalate' ? { text: 'fixed' } : { text: 'draft' }));
  const b = await runPattern({ prompt: 'p', cwd: '.', tools: 'all', plan, lanes: LANES, leg: bad.leg });
  assert.equal(b.result, 'fixed');
  assert.equal(b.escalated, true);
  assert.deepEqual(bad.calls.map((c) => `${c.role}:${c.model}`), ['draft:b', 'gate:c', 'escalate:o']);
  assert.match(bad.calls[2].prompt, /<why_it_was_rejected>\n1\. no test was run\n<\/why_it_was_rejected>/);
  assert.equal(b.costUsd.toFixed(2), '0.03');

  // A draft that failed outright skips the judge.
  const dead = legOf((o) => (o.role === 'draft' ? { ok: false, error: 'boom' } : { text: 'rescued' }));
  const c = await runPattern({ prompt: 'p', cwd: '.', tools: 'all', plan, lanes: LANES, leg: dead.leg });
  assert.deepEqual(dead.calls.map((x) => x.role), ['draft', 'escalate']);
  assert.equal(c.result, 'rescued');

  // With one model for every job there is nobody stronger to hand a rejected draft to: it stands as it is.
  const one = { fast: LANES.balanced, balanced: LANES.balanced, frontier: LANES.balanced, critic: LANES.balanced };
  const alone = legOf((o) => (o.role === 'gate' ? { text: '{"accept": false, "confidence": 0.9, "issues": ["no test was run"]}' } : { text: 'draft' }));
  const d = await runPattern({ prompt: 'p', cwd: '.', tools: 'all', plan, lanes: one, leg: alone.leg });
  assert.deepEqual(alone.calls.map((x) => x.role), ['draft', 'gate']);
  assert.deepEqual([d.ok, d.result, d.escalated, d.gate.accept], [true, 'draft', undefined, false]);
});

test('the gate is shown what the worker did, with failed tool calls marked', async () => {
  const p = gatePrompt('run the tests', 'all green', [{ name: 'Bash', input: '{"command":"npm test"}', error: true }, { name: 'Read', input: '{"file_path":"a.js"}' }]);
  assert.match(p, /<what_it_did>\n- Bash \{"command":"npm test"\} \(failed\)\n- Read \{"file_path":"a\.js"\}\n<\/what_it_did>/);
  assert.match(gatePrompt('t', 'a', []), /<what_it_did>\n\(no tool calls\)\n<\/what_it_did>/);
  assert.match(gatePrompt('t', 'a'), /\(no tool calls\)/);
  // A cascade hands the draft's own steps to its judge.
  const run = legOf((o) => (o.role === 'gate' ? { text: '{"accept": true, "confidence": 0.9, "issues": []}' } : { text: 'all green', steps: [{ name: 'Bash', input: '{"command":"npm test"}', error: true }] }));
  await runPattern({ prompt: 'run the tests', cwd: '.', tools: 'all', plan: route({ difficulty: 'medium' }), lanes: LANES, leg: run.leg });
  assert.match(run.calls[1].prompt, /<task>\nrun the tests\n<\/task>[\s\S]*- Bash \{"command":"npm test"\} \(failed\)[\s\S]*<answer>\nall green\n<\/answer>/);
});

test('critique: a real issue means one revision, by the model that did the work', async () => {
  const plan = route({ difficulty: 'hard' });
  const run = legOf((o) => (o.role === 'critique' ? { text: '{"verdict":"revise","issues":[{"severity":"major","issue":"wrong"}]}' } : o.role === 'revise' ? { text: 'v2' } : { text: 'v1' }));
  const r = await runPattern({ prompt: 'p', cwd: '.', tools: 'all', plan, lanes: LANES, leg: run.leg, nodeId: 4 });
  assert.equal(r.result, 'v2');
  assert.equal(r.revised, true);
  assert.deepEqual(run.calls.map((c) => `${c.role}:${c.model}:${c.tools}:${c.nodeId}`), ['draft:o:all:4', 'critique:c:none:4', 'revise:o:all:4']);
  const fine = legOf((o) => (o.role === 'critique' ? { text: '{"verdict":"approve","issues":[]}' } : { text: 'v1' }));
  assert.equal((await runPattern({ prompt: 'p', cwd: '.', tools: 'all', plan, lanes: LANES, leg: fine.leg })).result, 'v1');
  assert.equal(fine.calls.length, 2);
});

const planText = (tasks) => `Here is the plan:\n${JSON.stringify({ title: 'T', summary: 'S', tasks })}\nDone.`;

test('plans: layers, bad dependencies dropped, circles refused, shared files flagged', () => {
  const { plan } = parsePlan(
    planText([
      { id: 1, title: 'Theme', kind: 'build', difficulty: 'easy', details: 'd', deps: [], owns: ['a.css'] },
      { id: 2, title: 'Core', kind: 'build', difficulty: 'medium', details: 'd', deps: [1], owns: ['core.js'] },
      { id: 3, title: 'UI', kind: 'build', difficulty: 'medium', details: 'd', deps: [2, 99, 3], owns: ['ui/'] },
      { id: 4, title: 'Bridge', kind: 'weird', difficulty: 'odd', deps: [2], owns: ['ui/card.js'] },
      { id: 5, title: 'Proof', kind: 'verify', difficulty: 'hard', details: 'check', deps: [3, 4], owns: [] },
    ]),
  );
  assert.deepEqual(plan.tasks.map((t) => t.layer), [0, 1, 2, 2, 3]);
  assert.deepEqual(plan.tasks[2].deps, [2]);
  assert.equal(plan.tasks[3].kind, 'build');
  assert.equal(plan.tasks[3].difficulty, 'medium');
  assert.equal(plan.tasks[3].details, 'Bridge');
  assert.deepEqual(plan.warnings, [{ a: 3, b: 4, path: 'ui/' }]);
  assert.deepEqual(ownershipClashes([{ id: 1, deps: [], owns: ['x'] }, { id: 2, deps: [1], owns: ['x'] }]), [], 'tasks in sequence may share a file');
  assert.match(parsePlan(planText([{ id: 1, title: 'a', deps: [2] }, { id: 2, title: 'b', deps: [1] }])).error, /circle/);
  assert.match(parsePlan('I could not plan this.').error, /plan that could be read/);
  assert.match(parsePlan('{"tasks": []}').error, /plan that could be read/);
  // Duplicate and missing ids are repaired.
  assert.deepEqual(parsePlan(planText([{ id: 1, title: 'a' }, { id: 1, title: 'b' }, { title: 'c' }])).plan.tasks.map((t) => t.id), [1, 2, 3]);
  const audit = parseAudit('{"verdict":"revise","issues":[{"severity":"major","task":2,"issue":"vague","suggestion":"name the file"},{"issue":""}]}');
  assert.equal(audit.verdict, 'revise');
  assert.deepEqual(audit.issues, [{ severity: 'major', task: 2, issue: 'vague', suggestion: 'name the file' }]);
  assert.equal(parseAudit('fine by me').unreadable, true);
});

const graph = () =>
  parsePlan(
    planText([
      { id: 1, title: 'A', kind: 'build', difficulty: 'trivial', details: 'do a', deps: [], owns: ['a.txt'] },
      { id: 2, title: 'B', kind: 'build', difficulty: 'trivial', details: 'do b', deps: [1], owns: ['b.txt'] },
      { id: 3, title: 'C', kind: 'build', difficulty: 'trivial', details: 'do c', deps: [1], owns: ['c.txt'] },
      { id: 4, title: 'Check', kind: 'verify', difficulty: 'trivial', details: 'check', deps: [2, 3], owns: [] },
    ]),
  ).plan;

test('build: dependency order, tasks side by side, reports handed on', async () => {
  const plan = graph();
  const events = [];
  let live = 0;
  let most = 0;
  const order = [];
  const leg = async (o) => {
    live += 1;
    most = Math.max(most, live);
    order.push(o.nodeId);
    await new Promise((r) => setTimeout(r, 15));
    live -= 1;
    return { ok: true, text: o.nodeId === 4 ? 'PASS: all good' : `report of ${o.nodeId}`, costUsd: 0.01, steps: [], role: o.role, model: o.model.id, prompt: o.prompt };
  };
  const seen = {};
  const spy = async (o) => {
    seen[o.nodeId] = o.prompt;
    return leg(o);
  };
  const out = await buildPlan({ goal: 'G', plan, cwd: '.', objective: 'balanced', lanes: LANES, leg: spy, emit: (e) => events.push(e), parallel: 3 });
  assert.equal(out.ok, true);
  assert.deepEqual(order, [1, 2, 3, 4]);
  assert.equal(most, 2, 'tasks 2 and 3 ran together');
  assert.equal(out.nodes[4].verdict, 'pass');
  assert.match(seen[4], /report of 2/);
  assert.match(seen[4], /report of 3/);
  assert.match(seen[2], /Do not create or edit these:[\s\S]*task 3: c\.txt/);
  assert.match(seen[4], /Start your report with "PASS" or "FAIL"/);
  assert.ok(events.some((e) => e.type === 'node' && e.nodeId === 2 && e.status === 'running'));
  assert.match(buildReport(plan, out.nodes), /4\. Check: done \(PASS\)/);
  assert.match(workerPrompt('G', plan, plan.tasks[0], {}), /1\. A {3}<- yours/);
});

test('build: a failed task blocks what waits on it, the rest still runs, a rebuild keeps what is done', async () => {
  const plan = graph();
  const first = await buildPlan({
    goal: 'G',
    plan,
    cwd: '.',
    objective: 'balanced',
    lanes: LANES,
    leg: async (o) => (o.nodeId === 2 ? { ok: false, text: '', error: 'boom', costUsd: 0, steps: [] } : { ok: true, text: `r${o.nodeId}`, costUsd: 0, steps: [] }),
    emit: () => {},
    parallel: 1,
  });
  assert.equal(first.ok, false);
  assert.deepEqual(Object.fromEntries(Object.entries(first.nodes).map(([k, v]) => [k, v.status])), { 1: 'done', 2: 'failed', 3: 'done', 4: 'blocked' });
  assert.match(buildReport(plan, first.nodes), /2\. B: FAILED\n3\. C: done\n4\. Check: not run \(a task it needs failed\)/);
  const ran = [];
  const second = await buildPlan({ goal: 'G', plan, cwd: '.', objective: 'balanced', lanes: LANES, done: first.nodes, emit: () => {}, leg: async (o) => ran.push(o.nodeId) && { ok: true, text: o.nodeId === 4 ? 'FAIL: prints 4' : 'ok', costUsd: 0, steps: [] } });
  assert.deepEqual(ran, [2, 4], 'only what was not done runs again');
  assert.equal(second.nodes[4].status, 'failed');
  assert.equal(second.nodes[4].verdict, 'fail');
  assert.equal(second.ok, false, 'a check that reports FAIL fails the build');
});
