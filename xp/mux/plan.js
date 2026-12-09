// Plan first, then build.
//
// A planner turns a goal into a small graph of tasks: each has what to do, what it depends on, the files it owns
// and whether it builds or verifies. The person reads the graph, has it audited or revised, and presses Build.
// Build runs every task whose dependencies are finished, several at once, each one routed the way a quick task is
// (see patterns.js). Tasks that could run at the same time never own the same file.
'use strict';

const { route, runPattern, jsonIn } = require('./patterns');

const KINDS = ['build', 'verify', 'research', 'ship'];

const PLANNER_SYSTEM = `You plan work for a team of AI workers. Turn the goal into the smallest graph of tasks that gets it done well.

Rules:
- Each task is done by one worker that sees only the goal, the task's own details, and the reports of the tasks it depends on. Write details that stand on their own: what to change and where, how to check it, what "done" means.
- "deps" lists the ids of tasks that must finish first. Tasks with no path between them run at the same time, so they must not touch the same file: list every file or folder a task creates or edits in "owns", and never put one path in two tasks that can run together.
- kind is "build" (makes or changes something), "verify" (checks the result by running or reading it and reports pass or fail with evidence), "research" (finds something out and reports it) or "ship" (a final step such as packaging or a summary).
- difficulty is "trivial", "easy", "medium" or "hard": how hard the task is for a capable model, not how long it takes.
- When something is built, end with a verify task that depends on what it checks.
- Keep it small. A goal that is one step is a plan of one task. Never more than 10 tasks. No task for planning itself.

Respond with only a JSON object:
{"title": string, "summary": string, "tasks": [{"id": number, "title": string, "kind": "build"|"verify"|"research"|"ship", "difficulty": "trivial"|"easy"|"medium"|"hard", "details": string, "deps": [number], "owns": [string]}]}`;

const AUDIT_SYSTEM = `You audit a work plan before any of it is carried out. You see the goal and the plan: tasks with their details, dependencies and the files each owns. You cannot run tools.
Report a problem when: a task that is needed is missing, a dependency is missing or backwards, two tasks that can run at the same time own the same file, a task's details are too vague for a worker who sees nothing else, nothing verifies what is built, or the plan does more than the goal asks. Do not report matters of taste.
Respond with only a JSON object: {"verdict": "sound" | "revise", "issues": [{"severity": "critical" | "major" | "minor", "task": number | null, "issue": string, "suggestion": string}]}`;

function planPrompt(goal, previous, feedback) {
  let p = `<goal>\n${goal}\n</goal>\n\nLook at the folder if you need to (you can read it but must not change it), then plan.`;
  if (previous) {
    p += `\n\n<current_plan>\n${JSON.stringify({ title: previous.title, summary: previous.summary, tasks: previous.tasks.map(stripTask) }, null, 1)}\n</current_plan>`;
    p += `\n\n<requested_changes>\n${feedback || 'Improve the plan.'}\n</requested_changes>\n\nGive the whole revised plan, not only the changes.`;
  }
  return `${p}\n\nRespond with only the JSON object.`;
}

const stripTask = (t) => ({ id: t.id, title: t.title, kind: t.kind, difficulty: t.difficulty, details: t.details, deps: t.deps, owns: t.owns });

function auditPrompt(goal, plan) {
  return `<goal>\n${goal}\n</goal>\n\n<plan>\n${JSON.stringify({ title: plan.title, tasks: plan.tasks.map(stripTask) }, null, 1)}\n</plan>\n\nRespond with only the JSON object.`;
}

/**
 * Reads a planner's reply into a checked plan. Returns { plan } or { error }.
 * Every task gets a `layer` (its column in the graph: one more than its deepest dependency).
 */
function parsePlan(text) {
  const j = jsonIn(text);
  if (!j || !Array.isArray(j.tasks) || !j.tasks.length) return { error: 'The planner did not return a plan that could be read.' };
  const seen = new Set();
  const tasks = [];
  for (const [i, raw] of j.tasks.slice(0, 12).entries()) {
    if (!raw || typeof raw !== 'object') continue;
    let id = Number.isInteger(raw.id) && raw.id > 0 ? raw.id : i + 1;
    while (seen.has(id)) id += 1;
    seen.add(id);
    const title = String(raw.title || raw.content || `Task ${id}`).trim().slice(0, 140);
    tasks.push({
      id,
      title,
      kind: KINDS.includes(raw.kind) ? raw.kind : 'build',
      difficulty: ['trivial', 'easy', 'medium', 'hard'].includes(raw.difficulty) ? raw.difficulty : 'medium',
      details: String(raw.details || '').trim() || title,
      deps: Array.isArray(raw.deps) ? [...new Set(raw.deps.map(Number).filter((d) => Number.isInteger(d)))] : [],
      owns: Array.isArray(raw.owns) ? raw.owns.filter((p) => typeof p === 'string' && p.trim()).map((p) => p.trim()).slice(0, 12) : [],
    });
  }
  if (!tasks.length) return { error: 'The plan has no tasks.' };
  const byId = new Map(tasks.map((t) => [t.id, t]));
  for (const t of tasks) t.deps = t.deps.filter((d) => d !== t.id && byId.has(d));

  // Layering doubles as the cycle check: a task in a cycle never becomes ready.
  const layer = new Map();
  let left = tasks.slice();
  while (left.length) {
    const ready = left.filter((t) => t.deps.every((d) => layer.has(d)));
    if (!ready.length) return { error: `The plan's dependencies go in a circle (tasks ${left.map((t) => t.id).join(', ')}).` };
    for (const t of ready) layer.set(t.id, t.deps.length ? Math.max(...t.deps.map((d) => layer.get(d))) + 1 : 0);
    left = left.filter((t) => !layer.has(t.id));
  }
  for (const t of tasks) t.layer = layer.get(t.id);
  return {
    plan: {
      title: String(j.title || tasks[0].title).trim().slice(0, 140),
      summary: String(j.summary || '').trim().slice(0, 600),
      tasks,
      warnings: ownershipClashes(tasks),
    },
  };
}

/** Does task a come before or after task b through dependencies? */
function related(tasks) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const up = new Map();
  const ancestors = (id) => {
    if (up.has(id)) return up.get(id);
    const set = new Set();
    up.set(id, set);
    for (const d of byId.get(id).deps) {
      set.add(d);
      for (const x of ancestors(d)) set.add(x);
    }
    return set;
  };
  return (a, b) => ancestors(a).has(b) || ancestors(b).has(a);
}

/** Two tasks that can run at once and name the same path. The planner is told not to; this catches it when it does. */
function ownershipClashes(tasks) {
  const rel = related(tasks);
  const norm = (p) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const out = [];
  for (let i = 0; i < tasks.length; i += 1) {
    for (let k = i + 1; k < tasks.length; k += 1) {
      const a = tasks[i];
      const b = tasks[k];
      if (rel(a.id, b.id)) continue;
      const shared = a.owns.find((p) => b.owns.some((q) => norm(p) === norm(q) || norm(p).startsWith(`${norm(q)}/`) || norm(q).startsWith(`${norm(p)}/`)));
      if (shared) out.push({ a: a.id, b: b.id, path: shared });
    }
  }
  return out;
}

function parseAudit(text) {
  const j = jsonIn(text);
  if (!j) return { verdict: 'sound', issues: [], unreadable: true };
  const issues = Array.isArray(j.issues)
    ? j.issues
        .filter((x) => x && typeof x.issue === 'string' && x.issue.trim())
        .map((x) => ({
          severity: ['critical', 'major', 'minor'].includes(x.severity) ? x.severity : 'minor',
          task: Number.isInteger(x.task) ? x.task : null,
          issue: x.issue.trim(),
          suggestion: typeof x.suggestion === 'string' ? x.suggestion.trim() : '',
        }))
    : [];
  return { verdict: j.verdict === 'revise' ? 'revise' : 'sound', issues, unreadable: false };
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}\n[...]` : s);

function workerPrompt(goal, plan, task, results) {
  const outline = plan.tasks.map((t) => `${t.id}. ${t.title}${t.id === task.id ? '   <- yours' : ''}`).join('\n');
  const others = plan.tasks.filter((t) => t.id !== task.id && t.owns.length).map((t) => `task ${t.id}: ${t.owns.join(', ')}`);
  const deps = task.deps.map((d) => {
    const dt = plan.tasks.find((t) => t.id === d);
    return `<report task="${d}" title="${dt ? dt.title : ''}">\n${clip(String((results[d] && results[d].result) || '(no report)'), 2500)}\n</report>`;
  });
  return [
    'You are one worker on a larger job. Do your task and only your task; other workers are doing the others, some of them right now in this same folder.',
    `<goal>\n${goal}\n</goal>`,
    `<plan>\n${outline}\n</plan>`,
    `<your_task id="${task.id}" kind="${task.kind}">\n${task.title}\n\n${task.details}\n</your_task>`,
    task.owns.length ? `<you_own>\n${task.owns.join('\n')}\n</you_own>` : '',
    others.length ? `<owned_by_other_tasks>\nDo not create or edit these:\n${others.join('\n')}\n</owned_by_other_tasks>` : '',
    deps.length ? `<reports_from_tasks_you_depend_on>\n${deps.join('\n')}\n</reports_from_tasks_you_depend_on>` : '',
    task.kind === 'verify'
      ? 'Check the work by running or reading it; do not fix it. Start your report with "PASS" or "FAIL", then the evidence.'
      : 'Finish with a short report: what you did, which files you changed, and anything the next tasks need to know.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/**
 * Runs the plan's tasks in dependency order, up to `parallel` at once.
 * opts: goal, plan, cwd, objective, lanes (model objects), leg, emit(event), parallel?, signal?, done? (results of
 *       tasks already finished in an earlier build, kept as they are).
 * Resolves { ok, nodes: { id: { status, result, pattern, ... } }, legs, costUsd }.
 */
async function buildPlan(o) {
  const { plan } = o;
  const nodes = {};
  for (const t of plan.tasks) nodes[t.id] = o.done && o.done[t.id] && o.done[t.id].status === 'done' ? o.done[t.id] : { status: 'pending' };
  const legs = [];
  let costUsd = 0;
  const running = new Map();
  const limit = Math.max(1, Math.min(o.parallel || 3, 6));
  const set = (id, patch) => {
    nodes[id] = { ...nodes[id], ...patch };
    o.emit({ type: 'node', nodeId: id, ...nodes[id], result: undefined, summary: nodes[id].result ? clip(nodes[id].result, 4000) : undefined });
  };
  for (const t of plan.tasks) if (nodes[t.id].status === 'done') o.emit({ type: 'node', nodeId: t.id, ...nodes[t.id], result: undefined, summary: clip(nodes[t.id].result || '', 4000) });

  const start = (task) => {
    const how = route(task, o.objective);
    const worker = o.lanes[how.work] || o.lanes.balanced;
    set(task.id, { status: 'running', pattern: how.pattern, worker: worker ? worker.label : '', startedAt: Date.now() });
    const p = runPattern({
      prompt: workerPrompt(o.goal, plan, task, nodes),
      cwd: o.cwd,
      tools: 'all',
      plan: how,
      lanes: o.lanes,
      leg: o.leg,
      nodeId: task.id,
    })
      .then((r) => {
        legs.push(...r.legs);
        costUsd += r.costUsd;
        const failedCheck = task.kind === 'verify' && r.ok && /^\s*\**\s*FAIL\b/i.test(r.result || '');
        // A check that reports FAIL is a failed task: whatever waits on it does not run.
        set(task.id, { status: r.ok && !failedCheck ? 'done' : 'failed', result: r.result || '', error: failedCheck ? 'The check reported FAIL.' : r.error, escalated: !!r.escalated, revised: !!r.revised, verdict: task.kind === 'verify' && r.ok ? (failedCheck ? 'fail' : 'pass') : undefined, ms: Date.now() - nodes[task.id].startedAt });
      })
      .catch((err) => {
        set(task.id, { status: /cancelled/i.test(String(err && err.message)) ? 'stopped' : 'failed', error: String((err && err.message) || err) });
        if (/cancelled/i.test(String(err && err.message))) throw err;
      })
      .finally(() => running.delete(task.id));
    running.set(task.id, p);
  };

  let cancelled = null;
  for (;;) {
    if (!cancelled) {
      // A task whose dependency failed can never run.
      for (const t of plan.tasks) {
        if (nodes[t.id].status === 'pending' && t.deps.some((d) => ['failed', 'blocked', 'stopped'].includes(nodes[d].status))) set(t.id, { status: 'blocked' });
      }
      const ready = plan.tasks.filter((t) => nodes[t.id].status === 'pending' && t.deps.every((d) => nodes[d].status === 'done'));
      for (const t of ready) {
        if (running.size >= limit) break;
        if (o.signal && o.signal.aborted) break;
        start(t);
      }
    }
    if (!running.size) break;
    try {
      await Promise.race(running.values());
    } catch (err) {
      cancelled = err; // let the others notice the cancel and settle
      await Promise.allSettled(running.values());
    }
  }
  if (cancelled) throw cancelled;
  const all = plan.tasks.map((t) => nodes[t.id]);
  return { ok: all.every((n) => n.status === 'done'), nodes, legs, costUsd };
}

/** The answer shown when a build ends: each task's outcome, then the reports. */
function buildReport(plan, nodes) {
  const word = { done: 'done', failed: 'FAILED', blocked: 'not run (a task it needs failed)', pending: 'not run', stopped: 'stopped', running: 'running' };
  const head = plan.tasks.map((t) => `${t.id}. ${t.title}: ${word[nodes[t.id].status] || nodes[t.id].status}${nodes[t.id].verdict ? ` (${nodes[t.id].verdict.toUpperCase()})` : ''}`).join('\n');
  const body = plan.tasks
    .filter((t) => nodes[t.id].result || nodes[t.id].error)
    .map((t) => `--- ${t.id}. ${t.title} ---\n${nodes[t.id].result || nodes[t.id].error}`)
    .join('\n\n');
  return `${head}\n\n${body}`.trim();
}

module.exports = { PLANNER_SYSTEM, AUDIT_SYSTEM, planPrompt, auditPrompt, parsePlan, parseAudit, ownershipClashes, workerPrompt, buildPlan, buildReport, KINDS };
