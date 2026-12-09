// Unit tests for tasks: the ways one is run, and the record each leaves behind. A stand-in answers for every model,
// so nothing is started.  node --test test/tasks.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { runTask, listTasks, readTask, withHistory, resolveLanes, mergePrompt } = require('../mux/tasks');

/** A temp folder that goes away when the test ends. */
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hxp-tasks-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
};

const MODELS = [
  { id: 'claude:h', engine: 'claude', model: 'h', label: 'Haiku', tier: 'fast', efforts: ['low', 'high'] },
  { id: 'claude:s', engine: 'claude', model: 's', label: 'Sonnet', tier: 'balanced', efforts: ['low', 'high'] },
  { id: 'claude:o', engine: 'claude', model: 'o', label: 'Opus', tier: 'frontier', efforts: ['low', 'high'] },
];
const ctxFor = (dir, extra) => {
  const events = [];
  return { events, ctx: { paths: {}, models: MODELS, dataDir: dir, emit: (e) => events.push(e), ...extra } };
};
const answer = (text, extra) => ({ ok: true, text, ms: 1, costUsd: 0.01, tokens: 3, steps: [], ...extra });
const planText = (tasks) => `Here is the plan:\n${JSON.stringify({ title: 'T', summary: 'S', tasks })}\nDone.`;
const TWO_STEPS = [
  { id: 1, title: 'Make it', kind: 'build', difficulty: 'trivial', details: 'd', deps: [], owns: ['x'] },
  { id: 2, title: 'Check it', kind: 'verify', difficulty: 'trivial', details: 'c', deps: [1], owns: [] },
];
/** A stand-in model: answers each kind of call the way a model would, and notes what it was asked. */
const scripted = (calls) => async (o) => {
  calls.push({ engine: o.engine, model: o.model, tools: o.tools, resume: o.resume, persist: o.persist, prompt: o.prompt });
  const system = o.appendSystem || '';
  if (/plan work/.test(system)) return answer(planText(TWO_STEPS), { costUsd: 0.1 });
  if (/audit a work plan/.test(system)) return answer('{"verdict":"sound","issues":[]}', { costUsd: 0 });
  if (/rate a request/.test(system)) return answer('{"difficulty":"trivial","kind":"build","why":"small"}', { costUsd: 0 });
  if (/reviewing another AI model/.test(system)) return answer('{"verdict":"approve","issues":[]}', { costUsd: 0 });
  if (/quality gate/.test(system)) return answer('{"accept":true,"confidence":0.9,"issues":[]}', { costUsd: 0 });
  return answer(/Start your report with "PASS" or "FAIL"/.test(o.prompt) ? 'PASS' : 'made', { sessionId: 'sess-1' });
};

test('a task on one model: its events in order, a folder of its own, and a record that can be read back', async (t) => {
  const dir = tmp(t);
  const { events, ctx } = ctxFor(dir, {
    run: async (o) => {
      o.onEvent({ type: 'text', delta: 'hi' });
      return { ok: true, text: 'hi', ms: 5, costUsd: 0.001, tokens: 3, steps: [] };
    },
  });
  const rec = await runTask({ id: 't1', prompt: 'say hi', mode: 'single', model: 'claude:h', tools: 'read' }, ctx);
  assert.equal(rec.ok, true);
  assert.equal(rec.result, 'hi');
  assert.deepEqual(
    events.map((e) => e.type),
    ['leg-start', 'leg-text', 'leg-end', 'done'],
  );
  assert.ok(events.every((e) => e.taskId === 't1'));
  assert.ok(fs.existsSync(path.join(dir, 'tasks', 't1', 'work')));
  assert.equal(rec.spec.cwd, path.join(dir, 'tasks', 't1', 'work'));
  assert.equal(listTasks(dir)[0].prompt, 'say hi');
  const saved = readTask(dir, 't1');
  assert.deepEqual(saved, JSON.parse(JSON.stringify(rec)), 'what is saved is what was returned');
  assert.deepEqual(saved.legs, [{ id: 'L1', role: 'solve', model: 'h', label: 'Haiku', engine: 'claude', ok: true, ms: 5, costUsd: 0.001, tokens: 3 }]);
  assert.deepEqual([saved.thread, saved.pattern, saved.spec.mode, saved.spec.kind, saved.prompt], ['t1', 'single', 'single', 'single', 'say hi']);
});

test('saved tasks are listed newest first, and only a plain id is ever read from disk', async (t) => {
  const dir = tmp(t);
  assert.deepEqual(listTasks(dir), []);
  const { ctx } = ctxFor(dir, { run: async () => answer('ok') });
  await runTask({ id: 'a1', prompt: `first ${'x'.repeat(300)}`, mode: 'single', model: 'claude:h' }, ctx);
  await new Promise((r) => setTimeout(r, 20));
  await runTask({ id: 'b2', prompt: 'second', mode: 'single', model: 'claude:s', thread: 'a1' }, ctx);
  fs.mkdirSync(path.join(dir, 'tasks', 'half-written')); // a task that never got as far as its record
  const list = listTasks(dir);
  assert.deepEqual(list.map((x) => `${x.id}|${x.thread}|${x.mode}|${x.ok}`), ['b2|a1|single|true', 'a1|a1|single|true']);
  assert.equal(list[1].prompt.length, 160);
  assert.deepEqual(listTasks(dir, 1).map((x) => x.id), ['b2']);
  assert.equal(readTask(dir, 'a1').id, 'a1');
  for (const id of ['nope', '..', '../a1', 'a1/../a1', 'a1\\..\\b2', '', 'a 1']) assert.equal(readTask(dir, id), null, JSON.stringify(id));
});

test('the effort chosen is passed on only when the model has that setting', async (t) => {
  const seen = [];
  const { events, ctx } = ctxFor(tmp(t), {
    run: async (o) => {
      seen.push(o.effort);
      return answer('ok');
    },
  });
  const high = await runTask({ id: 'e1', prompt: 'p', mode: 'single', model: 'claude:s', effort: 'high' }, ctx);
  await runTask({ id: 'e2', prompt: 'p', mode: 'single', model: 'claude:s', effort: 'ultra' }, ctx);
  await runTask({ id: 'e3', prompt: 'p', mode: 'single', model: 'claude:s' }, ctx);
  assert.deepEqual(seen, ['high', undefined, undefined]);
  assert.equal(high.legs[0].effort, 'high');
  assert.equal(events.find((e) => e.type === 'leg-start').leg.effort, 'high');
});

test('side by side: every model answers without tools, one may fail, and a merge needs two answers', async (t) => {
  const seen = [];
  const { ctx } = ctxFor(tmp(t), {
    run: async (o) => {
      seen.push({ model: o.model, tools: o.tools, system: !!o.appendSystem, prompt: o.prompt });
      if (o.model === 's') return { ok: false, text: '', ms: 1, costUsd: 0, steps: [], error: 'boom' };
      if (o.appendSystem) return { ok: true, text: 'merged', ms: 1, costUsd: 0.01, steps: [] };
      return { ok: true, text: `answer from ${o.model}`, ms: 1, costUsd: 0.01, steps: [] };
    },
  });
  const one = await runTask({ id: 't2', prompt: 'q', mode: 'multi', models: ['claude:h'] }, ctx);
  assert.match(one.error, /at least two/);
  assert.match((await runTask({ id: 't2b', prompt: 'q', mode: 'multi', models: ['claude:h', 'claude:nobody'] }, ctx)).error, /at least two/, 'a model that is not on the list does not count');
  assert.equal(seen.length, 0, 'nothing was asked');

  const partial = await runTask({ id: 't3', prompt: 'q', mode: 'multi', models: ['claude:h', 'claude:s'], merge: 'claude:h' }, ctx);
  assert.equal(partial.ok, true); // one answer came back; nothing to merge
  assert.equal(partial.pattern, 'side by side');
  assert.equal(partial.result, '## Haiku\n\nanswer from h');

  const rec = await runTask({ id: 't4', prompt: 'q', mode: 'multi', models: ['claude:h', 'claude:o'], merge: 'claude:h' }, ctx);
  assert.equal(rec.result, 'merged');
  assert.equal(rec.pattern, 'side by side, merged');
  assert.equal(rec.legs.length, 3);
  assert.ok(seen.every((s) => s.tools === 'none'));
  // The one merge was shown the request and both answers.
  const merges = seen.filter((s) => s.system);
  assert.equal(merges.length, 1);
  assert.equal(merges[0].prompt, mergePrompt('q', [{ text: 'answer from h' }, { text: 'answer from o' }]));
  assert.match(merges[0].prompt, /<request>\nq\n<\/request>[\s\S]*<answer index="1">\nanswer from h\n<\/answer>[\s\S]*<answer index="2">\nanswer from o\n<\/answer>/);

  const none = await runTask({ id: 't5', prompt: 'q', mode: 'multi', models: ['claude:s', 'claude:s'] }, ctx);
  assert.deepEqual([none.ok, none.error, none.result], [false, 'No model returned an answer', '']);
});

test('a cancelled task is recorded as stopped, and a stopped build is still a plan that can be built again', async (t) => {
  const { events, ctx } = ctxFor(tmp(t), {
    run: async () => {
      throw new Error('cancelled');
    },
  });
  const rec = await runTask({ id: 't7', prompt: 'x', mode: 'single', model: 'claude:h' }, ctx);
  assert.equal(rec.ok, false);
  assert.equal(rec.cancelled, true);
  assert.equal(rec.error, 'Cancelled');
  // The leg that was cut short is still closed, so nothing is left looking as if it were running.
  assert.deepEqual(events.map((e) => e.type), ['leg-start', 'leg-end', 'done']);

  const plan = { title: 'T', summary: 'S', tasks: [{ id: 1, title: 'A', kind: 'build', difficulty: 'trivial', details: 'd', deps: [], owns: [], layer: 0 }] };
  const built = await runTask({ id: 't8', prompt: 'x', mode: 'build', plan }, ctx);
  assert.deepEqual([built.ok, built.cancelled, built.error, built.phase], [false, true, 'Cancelled', 'planned']);
  assert.deepEqual(built.plan, plan);

  // Any other failure is recorded in its own words.
  const broken = ctxFor(tmp(t), {
    run: async () => {
      throw new Error('disk full');
    },
  });
  const failed = await runTask({ id: 't9', prompt: 'x', mode: 'single', model: 'claude:h' }, broken.ctx);
  assert.deepEqual([failed.ok, failed.cancelled, failed.error], [false, false, 'disk full']);
});

test('plan, audit and build keep one record, and the strongest model plans, audits and checks', async (t) => {
  const dir = tmp(t);
  const calls = [];
  const { events, ctx } = ctxFor(dir, { run: scripted(calls) });
  const planned = await runTask({ id: 'p1', mode: 'plan', prompt: 'build a thing', objective: 'balanced' }, ctx);
  assert.equal(planned.phase, 'planned');
  assert.equal(planned.plan.tasks.length, 2);
  assert.equal(planned.plan.tasks[1].route.work, 'critic');
  assert.deepEqual(calls[0], { engine: 'claude', model: 'o', tools: 'read', resume: undefined, persist: undefined, prompt: calls[0].prompt });
  assert.ok(events.some((e) => e.type === 'plan' && e.plan && e.taskId === 'p1'));

  const audited = await runTask({ id: 'p1', mode: 'audit', prompt: planned.prompt, cwd: planned.spec.cwd, plan: planned.plan, record: planned }, ctx);
  assert.equal(audited.audit.verdict, 'sound');
  assert.equal(audited.audit.model, 'Opus');
  assert.deepEqual([calls[1].model, calls[1].tools], ['o', 'none'], 'the audit reads the plan and nothing else');

  const built = await runTask({ id: 'p1', mode: 'build', prompt: planned.prompt, cwd: planned.spec.cwd, plan: planned.plan, audit: audited.audit, record: audited }, ctx);
  assert.equal(built.phase, 'built');
  assert.equal(built.ok, true);
  assert.equal(built.spec.kind, 'plan');
  assert.deepEqual(
    built.legs.map((l) => `${l.id}:${l.role}:${l.nodeId === undefined ? '-' : l.nodeId}`),
    ['L1:plan:-', 'L2:audit:-', 'L3:solve:1', 'L4:solve:2'],
  );
  assert.deepEqual([calls[2].model, calls[2].tools], ['h', 'all'], 'a trivial task goes to the fast model, with every tool');
  assert.deepEqual([calls[3].model, calls[3].tools], ['o', 'all'], 'the check goes to the critic, which is the strongest model');
  assert.ok(Math.abs(built.costUsd - 0.12) < 1e-9);
  assert.match(built.result, /2\. Check it: done \(PASS\)/);
  assert.deepEqual(built.audit, audited.audit);
  // One task in the list, under the plan's own title.
  assert.deepEqual(listTasks(dir).map((x) => `${x.id}|${x.mode}|${x.phase}|${x.title}`), ['p1|plan|built|T']);
});

test('a follow-up on the same model continues its session, and on another model it carries the conversation', async (t) => {
  const calls = [];
  const { ctx } = ctxFor(tmp(t), { run: scripted(calls) });
  const last = () => calls[calls.length - 1];
  const one = await runTask({ id: 's1', mode: 'single', model: 'claude:s', prompt: 'first', tools: 'read' }, ctx);
  assert.deepEqual(one.session, { model: 'claude:s', sessionId: 'sess-1' });
  assert.equal(last().persist, true, 'a task on one model keeps its session');
  const two = await runTask({ id: 's2', mode: 'single', model: 'claude:s', prompt: 'second', tools: 'read', cwd: one.spec.cwd, history: [{ prompt: 'first', result: 'made' }], resume: one.session, thread: 's1' }, ctx);
  assert.equal(last().resume, 'sess-1');
  assert.equal(last().prompt, 'second');
  assert.equal(two.thread, 's1');
  await runTask({ id: 's3', mode: 'single', model: 'claude:h', prompt: 'second', tools: 'read', history: [{ prompt: 'first', result: 'made' }], resume: one.session }, ctx);
  assert.equal(last().resume, undefined);
  assert.match(last().prompt, /<conversation_so_far>[\s\S]*first[\s\S]*<new_message>\nsecond/);
});

test('a follow-up carries the conversation so far, with long turns cut short', () => {
  assert.equal(withHistory('x', []), 'x');
  assert.equal(withHistory('x', undefined), 'x');
  assert.equal(withHistory('x', [null, { result: 'an answer to nothing' }]), 'x');
  const p = withHistory('and now?', [{ prompt: 'first', result: 'one' }, { prompt: 'second' }, { prompt: 'q'.repeat(5000), result: 'r'.repeat(9000) }]);
  assert.match(p, /<turn n="1">\n<asked>\nfirst\n<\/asked>\n<answered>\none\n<\/answered>\n<\/turn>/);
  assert.match(p, /<turn n="2">\n<asked>\nsecond\n<\/asked>\n<answered>\n\(no answer\)\n<\/answered>/);
  assert.ok(p.includes(`${'q'.repeat(4000)}\n[...]`) && !p.includes('q'.repeat(4001)));
  assert.ok(p.includes(`${'r'.repeat(8000)}\n[...]`) && !p.includes('r'.repeat(8001)));
  assert.ok(p.endsWith('<new_message>\nand now?\n</new_message>'));
});

test('a routed task is rated first unless its difficulty is given, and the rating picks who works and who checks', async (t) => {
  const calls = [];
  const { events, ctx } = ctxFor(tmp(t), { run: scripted(calls) });
  const routed = await runTask({ id: 'r1', mode: 'routed', prompt: 'hi', tools: 'read' }, ctx);
  assert.equal(routed.pattern, 'single');
  assert.deepEqual(routed.legs.map((l) => l.role), ['route', 'solve']);
  assert.deepEqual([routed.difficulty, routed.reason], ['trivial', 'trivial -> single']);
  assert.deepEqual(calls.map((c) => `${c.model}:${c.tools}`), ['h:none', 'h:read'], 'the fast model rates it without tools, then does it');
  assert.equal(events.find((e) => e.type === 'plan').text, 'trivial -> single (Haiku): small');

  // A difficulty that is given needs no rating. Hard work is drafted by the strongest model and reviewed.
  calls.length = 0;
  const hard = await runTask({ id: 'r2', mode: 'routed', prompt: 'hi', difficulty: 'hard', tools: 'all' }, ctx);
  assert.deepEqual(hard.legs.map((l) => `${l.role}:${l.model}`), ['draft:o', 'critique:o']);
  assert.deepEqual(calls.map((c) => c.tools), ['all', 'none']);
  assert.deepEqual([hard.pattern, hard.result], ['critique', 'made']);

  // A pattern chosen by hand overrides the route.
  const forced = await runTask({ id: 'r3', mode: 'routed', prompt: 'hi', difficulty: 'hard', pattern: 'single' }, ctx);
  assert.deepEqual(forced.legs.map((l) => `${l.role}:${l.model}`), ['solve:o']);

  // A rating that cannot be read counts as medium: the balanced model works and the critic is the gate.
  const vague = ctxFor(tmp(t), { run: async (o) => (/rate a request/.test(o.appendSystem || '') ? answer('no idea') : scripted([])(o)) });
  const medium = await runTask({ id: 'r4', mode: 'routed', prompt: 'hi' }, vague.ctx);
  assert.deepEqual(medium.legs.map((l) => `${l.role}:${l.model}`), ['route:h', 'draft:s', 'gate:o']);
  assert.deepEqual([medium.difficulty, medium.pattern], ['medium', 'cascade']);
});

test('lanes: a job with no model chosen gets the model of its tier, and the strongest one plans and criticises', () => {
  const ids = (lanes) => Object.fromEntries(Object.entries(lanes).map(([k, m]) => [k, m && m.id]));
  assert.deepEqual(ids(resolveLanes({}, MODELS)), { fast: 'claude:h', balanced: 'claude:s', frontier: 'claude:o', critic: 'claude:o', planner: 'claude:o' });
  // A choice is kept; one that names no model on the list is not.
  const picked = resolveLanes({ lanes: { fast: 'claude:o', balanced: 'claude:nobody', critic: 'claude:s', planner: 'claude:s' } }, MODELS);
  assert.deepEqual(ids(picked), { fast: 'claude:o', balanced: 'claude:s', frontier: 'claude:o', critic: 'claude:s', planner: 'claude:s' });
  // With one model on the list it does every job.
  assert.deepEqual(ids(resolveLanes({}, [MODELS[1]])), { fast: 'claude:s', balanced: 'claude:s', frontier: 'claude:s', critic: 'claude:s', planner: 'claude:s' });
  assert.deepEqual(ids(resolveLanes({}, [MODELS[0]])), { fast: 'claude:h', balanced: 'claude:h', frontier: 'claude:h', critic: 'claude:h', planner: 'claude:h' });
  // A job whose tier no model has goes to the nearest tier that has one: the middle job to the strong model.
  assert.deepEqual(ids(resolveLanes({}, [MODELS[0], MODELS[2]])), { fast: 'claude:h', balanced: 'claude:o', frontier: 'claude:o', critic: 'claude:o', planner: 'claude:o' });
  // With no model at all there is nobody for any job.
  assert.ok(Object.values(resolveLanes({}, [])).every((m) => m === undefined));
});

test('a model list that names no tiers still fills every job, with its first model', async (t) => {
  const bare = [
    { id: 'claude:x', engine: 'claude', model: 'x', label: 'X' },
    { id: 'claude:y', engine: 'claude', model: 'y', label: 'Y' },
  ];
  assert.deepEqual(Object.values(resolveLanes({}, bare)).map((m) => m.id), ['claude:x', 'claude:x', 'claude:x', 'claude:x', 'claude:x']);
  const { ctx } = ctxFor(tmp(t), { models: bare, run: scripted([]) });
  const routed = await runTask({ id: 'b1', mode: 'routed', prompt: 'hi' }, ctx);
  assert.deepEqual([routed.ok, routed.legs.map((l) => `${l.role}:${l.model}`)], [true, ['route:x', 'solve:x']]);
  const planned = await runTask({ id: 'b2', mode: 'plan', prompt: 'build a thing' }, ctx);
  const audited = await runTask({ id: 'b2', mode: 'audit', prompt: 'build a thing', plan: planned.plan, record: planned }, ctx);
  assert.deepEqual([audited.ok, audited.audit.verdict, audited.audit.model], [true, 'sound', 'X']);
});

test('with no model to run anything on, every kind of task says so in plain words', async (t) => {
  const { ctx } = ctxFor(tmp(t), {
    models: [],
    run: async () => {
      throw new Error('no model should be asked');
    },
  });
  const plan = { title: 'T', summary: 'S', tasks: [{ id: 1, title: 'A', kind: 'build', difficulty: 'trivial', details: 'd', deps: [], owns: [], layer: 0 }] };
  const audit = { verdict: 'sound', issues: [], model: 'Opus' };
  const planned = await runTask({ id: 'n1', mode: 'plan', prompt: 'x' }, ctx);
  assert.deepEqual([planned.ok, planned.error, planned.legs.length], [false, 'No model is available to plan with.', 0]);
  const routed = await runTask({ id: 'n2', mode: 'routed', prompt: 'x' }, ctx);
  assert.deepEqual([routed.ok, routed.error, routed.legs.length], [false, 'No model is available to run this with.', 0]);
  // A plan that is already there stays what it was, to be reviewed or built once there is a model again.
  const audited = await runTask({ id: 'n3', mode: 'audit', prompt: 'x', plan }, ctx);
  assert.deepEqual([audited.ok, audited.error, audited.phase, audited.plan], [false, 'No model is available to review the plan with.', 'planned', plan]);
  const built = await runTask({ id: 'n4', mode: 'build', prompt: 'x', plan, audit }, ctx);
  assert.deepEqual([built.ok, built.error, built.phase, built.plan, built.audit], [false, 'No model is available to build with.', 'planned', plan, audit]);
  // One model alone is asked for by name, and the answer names it.
  const single = await runTask({ id: 'n5', mode: 'single', prompt: 'x', model: 'claude:h' }, ctx);
  assert.deepEqual([single.ok, single.error], [false, 'Model claude:h is not available']);
});

test('a plan that cannot be read fails the task, and a revision shows the planner the plan it is changing', async (t) => {
  const prompts = [];
  let reply = 'I could not plan this.';
  const { events, ctx } = ctxFor(tmp(t), {
    run: async (o) => {
      prompts.push(o.prompt);
      return answer(reply);
    },
  });
  const bad = await runTask({ id: 'p1', mode: 'plan', prompt: 'build a thing' }, ctx);
  assert.equal(bad.ok, false);
  assert.match(bad.error, /plan that could be read/);
  assert.equal(bad.result, 'I could not plan this.');
  assert.ok(!events.some((e) => e.type === 'plan'));

  reply = planText([{ id: 1, title: 'Make it', kind: 'build', difficulty: 'easy', details: 'd', deps: [], owns: ['x'] }]);
  const first = await runTask({ id: 'p2', mode: 'plan', prompt: 'build a thing' }, ctx);
  assert.equal(first.ok, true);
  assert.ok(!/current_plan/.test(prompts[1]));
  await runTask({ id: 'p2', mode: 'plan', prompt: 'build a thing', revise: { plan: first.plan, feedback: 'Add a check at the end.' }, record: first }, ctx);
  assert.match(prompts[2], /<current_plan>[\s\S]*"title": "Make it"[\s\S]*<\/current_plan>[\s\S]*<requested_changes>\nAdd a check at the end\.\n<\/requested_changes>/);
});

test('audit and build have nothing to do without a plan', async (t) => {
  const { ctx } = ctxFor(tmp(t), {
    run: async () => {
      throw new Error('no model should be asked');
    },
  });
  const audit = await runTask({ id: 'a1', mode: 'audit', prompt: 'x' }, ctx);
  assert.deepEqual([audit.ok, audit.error, audit.legs.length], [false, 'There is no plan to audit.', 0]);
  const build = await runTask({ id: 'b1', mode: 'build', prompt: 'x' }, ctx);
  assert.deepEqual([build.ok, build.error, build.legs.length], [false, 'There is no plan to build.', 0]);
});

test('a mode this copy does not have is run as one model', async (t) => {
  const { ctx } = ctxFor(tmp(t), { run: async () => answer('done') });
  const rec = await runTask({ id: 'f1', prompt: 'do it', mode: 'no-such-mode', model: 'claude:s' }, ctx);
  assert.deepEqual([rec.ok, rec.pattern, rec.legs.length, rec.legs[0].role, rec.legs[0].model], [true, 'single', 1, 'solve', 's']);
  const none = await runTask({ id: 'f2', prompt: 'do it', mode: 'no-such-mode' }, ctx);
  assert.deepEqual([none.ok, none.error], [false, 'No model was picked for this task.']);
});
