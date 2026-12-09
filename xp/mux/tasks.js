// One task, several ways to run it.
//
//   plan    A planner writes a graph of tasks for the goal (plan.js). Nothing is changed yet.
//   audit   The critic reviews that plan.
//   build   The plan's tasks run in dependency order, several at once, each routed (patterns.js).
//   routed  One piece of work without a plan: a router rates it, then single / cascade / critique.
//   single  One chosen model does it.
//   multi   The same prompt goes to several models at once (answers only). Optionally one model merges them.
//
// Every model call is reported through ctx.emit as a leg: leg-start, leg-text, leg-tool, leg-end. A task ends
// with one "done" event carrying its record, which is also saved to data\tasks\<id>\task.json.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { runLeg } = require('./engines');
const { route, runPattern, parseCritique, needsRevision, jsonIn, DIFFICULTIES } = require('./patterns');
const { PLANNER_SYSTEM, AUDIT_SYSTEM, planPrompt, auditPrompt, parsePlan, parseAudit, buildPlan, buildReport } = require('./plan');

const MERGE_SYSTEM = `Several AI models answered the same request independently. Write the single best answer for the person who asked.
Use what the answers agree on, settle disagreements on the merits (say so briefly when one answer was wrong), and keep anything correct and useful that only one of them had. Do not mention the models or that there were several answers unless they disagreed on something that matters.`;

const ROUTER_SYSTEM = `You rate a request before it is handed to an AI worker. Do not answer the request.
difficulty: "trivial" (a greeting, a one-line fact), "easy" (a routine, well-specified job), "medium" (several steps or some judgement), "hard" (deep reasoning, subtle debugging, design, or anything where a mistake is costly).
kind: "build" (make or change something), "verify" (check something), "research" (find something out).
Respond with only a JSON object: {"difficulty": "trivial"|"easy"|"medium"|"hard", "kind": "build"|"verify"|"research", "why": string}`;

function mergePrompt(task, answers) {
  const blocks = answers.map((a, i) => `<answer index="${i + 1}">\n${a.text}\n</answer>`).join('\n\n');
  return `<request>\n${task}\n</request>\n\n${blocks}\n\nWrite the single best answer to the request.`;
}

/** A follow-up carries the conversation so far, so it works through any way of running a task. */
function withHistory(prompt, history) {
  const turns = (history || []).filter((h) => h && h.prompt);
  if (!turns.length) return prompt;
  const clip = (s, n) => (String(s).length > n ? `${String(s).slice(0, n)}\n[...]` : String(s));
  const past = turns.map((h, i) => `<turn n="${i + 1}">\n<asked>\n${clip(h.prompt, 4000)}\n</asked>\n<answered>\n${clip(h.result || '(no answer)', 8000)}\n</answered>\n</turn>`).join('\n');
  return `This continues an earlier conversation. Anything it changed is still in the folder.\n\n<conversation_so_far>\n${past}\n</conversation_so_far>\n\n<new_message>\n${prompt}\n</new_message>`;
}

function makeLegRunner(ctx) {
  let n = ctx.legOffset || 0; // a plan's later phases keep numbering where the earlier ones stopped
  return async function leg({ role, model, prompt, tools, cwd, appendSystem, effort, resume, persist, nodeId }) {
    const id = `L${++n}`;
    const tag = nodeId === undefined ? {} : { nodeId };
    ctx.emit({ type: 'leg-start', leg: { id, role, model: model.model, label: model.label, engine: model.engine, effort: effort || undefined, ...tag } });
    let r;
    try {
      r = await runLeg({
        engine: model.engine,
        model: model.model,
        prompt,
        tools,
        cwd,
        appendSystem,
        effort,
        resume,
        persist,
        paths: ctx.paths,
        signal: ctx.signal,
        timeoutMs: ctx.legTimeoutMs,
        run: ctx.run,
        onSpawn: (pid) => ctx.emit({ type: 'leg-pid', legId: id, pid }),
        onEvent(ev) {
          if (ev.type === 'text') ctx.emit({ type: 'leg-text', legId: id, delta: ev.delta });
          else if (ev.type === 'text-break') ctx.emit({ type: 'leg-text', legId: id, delta: '', brk: true });
          else if (ev.type === 'tool') ctx.emit({ type: 'leg-tool', legId: id, name: ev.name, input: ev.input });
        },
      });
    } catch (err) {
      ctx.emit({ type: 'leg-end', legId: id, ok: false, ms: 0, costUsd: 0, error: String(err.message || err) });
      throw err;
    }
    ctx.emit({ type: 'leg-end', legId: id, ok: r.ok, ms: r.ms, costUsd: r.costUsd, tokens: r.tokens, error: r.error, text: r.text });
    return { ...r, id, role, model: model.model, label: model.label, engine: model.engine, effort: effort || undefined, ...tag };
  };
}

const byId = (models, id) => models.find((m) => m.id === id);

/**
 * spec.lanes holds model ids per job; this turns them into the model objects. A job with no model picked gets the
 * model of its tier, then the nearest tier, then the first model in the list: a model list with no tiers at all
 * (apps.json "models") still fills every job. Every job is undefined only when there is no model at all.
 */
function resolveLanes(spec, models) {
  const ids = spec.lanes || {};
  const tier = (t) => models.find((m) => m.tier === t);
  const lanes = {
    fast: byId(models, ids.fast) || tier('fast'),
    balanced: byId(models, ids.balanced) || tier('balanced'),
    frontier: byId(models, ids.frontier) || tier('frontier'),
  };
  lanes.balanced = lanes.balanced || lanes.frontier || lanes.fast || models[0];
  lanes.fast = lanes.fast || lanes.balanced;
  lanes.frontier = lanes.frontier || lanes.balanced;
  lanes.critic = byId(models, ids.critic) || lanes.frontier;
  lanes.planner = byId(models, ids.planner) || lanes.frontier;
  return lanes;
}

const noModel = (what) => ({ ok: false, result: '', legs: [], costUsd: 0, error: `No model is available to ${what}.` });

async function runPlanTask(spec, ctx, leg) {
  const lanes = resolveLanes(spec, ctx.models);
  if (!lanes.planner) return noModel('plan with');
  const previous = spec.revise && spec.revise.plan;
  const p = await leg({ role: 'plan', model: lanes.planner, prompt: planPrompt(spec.prompt, previous, spec.revise && spec.revise.feedback), tools: 'read', cwd: spec.cwd, appendSystem: PLANNER_SYSTEM });
  if (!p.ok) return { ok: false, result: p.text, legs: [p], costUsd: p.costUsd, error: p.error || 'The planner did not finish.' };
  const parsed = parsePlan(p.text);
  if (parsed.error) return { ok: false, result: p.text, legs: [p], costUsd: p.costUsd, error: parsed.error };
  const plan = { ...parsed.plan, tasks: parsed.plan.tasks.map((t) => ({ ...t, route: route(t, spec.objective) })) };
  ctx.emit({ type: 'plan', plan });
  return { ok: true, phase: 'planned', plan, result: plan.summary || plan.title, legs: [p], costUsd: p.costUsd, pattern: 'plan' };
}

async function runAuditTask(spec, ctx, leg) {
  const lanes = resolveLanes(spec, ctx.models);
  if (!spec.plan) return { ok: false, result: '', legs: [], costUsd: 0, error: 'There is no plan to audit.' };
  if (!lanes.critic) return { ...noModel('review the plan with'), phase: 'planned', plan: spec.plan };
  const a = await leg({ role: 'audit', model: lanes.critic, prompt: auditPrompt(spec.prompt, spec.plan), tools: 'none', cwd: spec.cwd, appendSystem: AUDIT_SYSTEM });
  const audit = a.ok ? parseAudit(a.text) : { verdict: 'sound', issues: [], unreadable: true };
  audit.model = lanes.critic.label;
  ctx.emit({ type: 'audit', audit });
  return { ok: a.ok, phase: 'planned', plan: spec.plan, audit, result: spec.plan.summary || spec.plan.title, legs: [a], costUsd: a.costUsd, pattern: 'plan', error: a.ok ? undefined : a.error };
}

async function runBuildTask(spec, ctx, leg) {
  if (!spec.plan) return { ok: false, result: '', legs: [], costUsd: 0, error: 'There is no plan to build.' };
  const lanes = resolveLanes(spec, ctx.models);
  if (!lanes.balanced) return { ...noModel('build with'), phase: 'planned', plan: spec.plan, audit: spec.audit };
  const built = await buildPlan({ goal: spec.prompt, plan: spec.plan, cwd: spec.cwd, objective: spec.objective, lanes, leg, emit: ctx.emit, parallel: spec.parallel, signal: ctx.signal, done: spec.nodes });
  const failed = spec.plan.tasks.filter((t) => built.nodes[t.id].status !== 'done');
  return {
    ok: built.ok,
    phase: 'built',
    plan: spec.plan,
    nodes: built.nodes,
    audit: spec.audit,
    result: buildReport(spec.plan, built.nodes),
    legs: built.legs,
    costUsd: built.costUsd,
    pattern: 'plan and build',
    error: built.ok ? undefined : `${failed.length} of ${spec.plan.tasks.length} tasks did not finish.`,
  };
}

async function runRoutedTask(spec, ctx, leg) {
  const lanes = resolveLanes(spec, ctx.models);
  if (!lanes.balanced) return noModel('run this with');
  const prompt = withHistory(spec.prompt, spec.history);
  const legs = [];
  let costUsd = 0;
  let rated = { difficulty: DIFFICULTIES.includes(spec.difficulty) ? spec.difficulty : null, kind: 'build', why: '' };
  if (!rated.difficulty) {
    const r = await leg({ role: 'route', model: lanes.fast, prompt: `<request>\n${spec.prompt.slice(0, 6000)}\n</request>\n\nRespond with only the JSON object.`, tools: 'none', cwd: spec.cwd, appendSystem: ROUTER_SYSTEM });
    legs.push(r);
    costUsd += r.costUsd;
    const j = (r.ok && jsonIn(r.text)) || {};
    rated = { difficulty: DIFFICULTIES.includes(j.difficulty) ? j.difficulty : 'medium', kind: ['build', 'verify', 'research'].includes(j.kind) ? j.kind : 'build', why: typeof j.why === 'string' ? j.why : '' };
  }
  // A lone request has no builder to cross-check, so "verify" keeps its normal route here.
  const how = route({ difficulty: rated.difficulty, kind: 'build' }, spec.objective, spec.pattern);
  const names = [lanes[how.work], how.judge && lanes[how.judge], how.takeover && lanes[how.takeover]].filter(Boolean).map((m) => m.label);
  ctx.emit({ type: 'plan', text: `${rated.difficulty} -> ${how.pattern} (${names.join(', ')})${rated.why ? `: ${rated.why}` : ''}` });
  const out = await runPattern({ prompt, cwd: spec.cwd, tools: spec.tools === 'all' ? 'all' : 'read', plan: how, lanes, leg });
  return { ...out, legs: [...legs, ...out.legs], costUsd: costUsd + out.costUsd, difficulty: rated.difficulty, reason: `${rated.difficulty} -> ${how.pattern}` };
}

async function runSingleTask(spec, ctx, leg) {
  const model = byId(ctx.models, spec.model);
  if (!model) return { ok: false, result: '', legs: [], costUsd: 0, error: spec.model ? `Model ${spec.model} is not available` : 'No model was picked for this task.' };
  // Claude Code keeps the session, so a follow-up on the same model continues it with its tool history. A
  // follow-up on another model gets the conversation so far in the prompt.
  const canResume = spec.resume && spec.resume.model === model.id && spec.resume.sessionId;
  const r = await leg({
    role: 'solve',
    model,
    prompt: canResume ? spec.prompt : withHistory(spec.prompt, spec.history),
    tools: spec.tools || 'read',
    cwd: spec.cwd,
    persist: true,
    resume: canResume ? spec.resume.sessionId : undefined,
    // How hard the model thinks, when it has such a setting and one was chosen.
    effort: spec.effort && (model.efforts || []).includes(spec.effort) ? spec.effort : undefined,
  });
  return { ok: r.ok, result: r.text, legs: [r], costUsd: r.costUsd, error: r.error, pattern: 'single', session: r.sessionId ? { model: model.id, sessionId: r.sessionId } : undefined };
}

async function runMultiTask(spec, ctx, leg) {
  const picked = (spec.models || []).map((id) => byId(ctx.models, id)).filter(Boolean);
  if (picked.length < 2) return { ok: false, result: '', legs: [], costUsd: 0, error: 'Pick at least two models to run side by side' };
  const prompt = withHistory(spec.prompt, spec.history);
  const settled = await Promise.allSettled(picked.map((model) => leg({ role: 'answer', model, prompt, tools: 'none', cwd: spec.cwd })));
  const cancelled = settled.find((s) => s.status === 'rejected');
  if (cancelled) throw cancelled.reason;
  const legs = settled.map((s) => s.value);
  const good = legs.filter((l) => l.ok && l.text.trim());
  let costUsd = legs.reduce((a, l) => a + l.costUsd, 0);
  let result = good.map((l) => `## ${l.label}\n\n${l.text}`).join('\n\n');
  const merger = spec.merge && byId(ctx.models, spec.merge);
  let merged = false;
  if (merger && good.length >= 2) {
    const m = await leg({ role: 'merge', model: merger, prompt: mergePrompt(spec.prompt, good), tools: 'none', cwd: spec.cwd, appendSystem: MERGE_SYSTEM });
    legs.push(m);
    costUsd += m.costUsd;
    if (m.ok && m.text.trim()) {
      result = m.text;
      merged = true;
    }
  }
  return { ok: good.length > 0, result, legs, costUsd, pattern: merged ? 'side by side, merged' : 'side by side', error: good.length ? undefined : 'No model returned an answer' };
}

const RUNNERS = { plan: runPlanTask, audit: runAuditTask, build: runBuildTask, routed: runRoutedTask, single: runSingleTask, multi: runMultiTask };

/**
 * spec: { id, prompt, mode, cwd, objective?, pattern?, difficulty?, lanes?, model?, tools?, models?, merge?,
 *         history?, resume?, thread?, plan?, nodes?, audit?, revise?, parallel? }
 * ctx:  { paths, models, dataDir, emit(event), signal?, legTimeoutMs?, run? }
 */
async function runTask(spec, ctx) {
  const started = Date.now();
  const taskDir = path.join(ctx.dataDir, 'tasks', spec.id);
  fs.mkdirSync(taskDir, { recursive: true });
  const cwd = spec.cwd || path.join(taskDir, 'work');
  fs.mkdirSync(cwd, { recursive: true });
  const full = { ...spec, cwd };
  const emit = (ev) => ctx.emit({ taskId: spec.id, ...ev });
  const inner = { ...ctx, emit, workDir: taskDir, legOffset: spec.record && spec.record.legs ? spec.record.legs.length : 0 };
  const leg = makeLegRunner(inner);
  const runner = RUNNERS[spec.mode] || runSingleTask;
  let out;
  try {
    out = await runner(full, inner, leg);
  } catch (err) {
    const cancelled = /cancelled/i.test(String(err && err.message));
    out = { ok: false, result: '', legs: [], costUsd: 0, error: cancelled ? 'Cancelled' : String((err && err.message) || err), cancelled };
    // A stopped plan stays a plan: it can be built again.
    if (spec.plan) out = { ...out, phase: 'planned', plan: spec.plan, audit: spec.audit };
  }
  // A plan's record accumulates: the planning, any audit and every build belong to one task.
  const before = spec.record || {};
  const record = {
    id: spec.id,
    thread: spec.thread || spec.id,
    at: before.at || new Date(started).toISOString(),
    ms: (before.ms || 0) + (Date.now() - started),
    spec: { mode: spec.mode, cwd, objective: spec.objective, pattern: spec.pattern, lanes: spec.lanes, model: spec.model, effort: spec.effort, tools: spec.tools, models: spec.models, merge: spec.merge, kind: before.spec ? before.spec.kind : spec.kind || spec.mode },
    prompt: spec.prompt,
    history: spec.history || [],
    ...out,
    costUsd: (before.costUsd || 0) + (out.costUsd || 0),
    legs: [
      ...(before.legs || []),
      ...(out.legs || []).map((l) => ({ id: l.id, role: l.role, model: l.model, label: l.label, engine: l.engine, effort: l.effort, nodeId: l.nodeId, ok: l.ok, ms: l.ms, costUsd: l.costUsd, tokens: l.tokens, error: l.error, detail: l.detail })),
    ],
  };
  try {
    fs.writeFileSync(path.join(taskDir, 'task.json'), JSON.stringify(record, null, 2));
  } catch {
    /* the record is a convenience */
  }
  emit({ type: 'done', ...record });
  return record;
}

function listTasks(dataDir, limit = 60) {
  const dir = path.join(dataDir, 'tasks');
  let ids = [];
  try {
    ids = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const id of ids) {
    try {
      const t = JSON.parse(fs.readFileSync(path.join(dir, id, 'task.json'), 'utf8'));
      out.push({ id: t.id, thread: t.thread || t.id, at: t.at, ms: t.ms, ok: t.ok, mode: t.spec && (t.spec.kind || t.spec.mode), phase: t.phase, pattern: t.pattern, costUsd: t.costUsd, prompt: String(t.prompt || '').slice(0, 160), title: t.plan && t.plan.title, cwd: t.spec && t.spec.cwd });
    } catch {
      /* unfinished or unreadable */
    }
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, limit);
}

function readTask(dataDir, id) {
  if (!/^[\w-]+$/.test(String(id))) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(dataDir, 'tasks', id, 'task.json'), 'utf8'));
  } catch {
    return null;
  }
}

module.exports = { runTask, listTasks, readTask, withHistory, resolveLanes, mergePrompt, MERGE_SYSTEM, ROUTER_SYSTEM, parseCritique, needsRevision };
