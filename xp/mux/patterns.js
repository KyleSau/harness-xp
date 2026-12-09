// How one piece of work is run:
//
//   single    one model does it.
//   cascade   an efficient model does it; a judge with no tools reads the task, what was done and the answer; if the
//             judge rejects it, a stronger model takes over in the same folder with the judge's reasons.
//   critique  a model does it; a reviewer with no tools reads the result; the model revises once if the reviewer
//             finds something critical or major.
//
// Every role here is a "lane": a model picked for that job (fast, balanced, strongest, critic), so the judge or
// reviewer need not be the model that did the work.
'use strict';

const CRITIC_SYSTEM = `You are reviewing another AI model's work on a task. You cannot run tools or see files: judge only what is in front of you.
Send it back ("revise") only for something that makes the answer wrong, unsafe or incomplete: a factual or logical error, a bug, a missed requirement, a claim the work does not support. Style, tone and things you would merely have done differently are not reasons.
Approving correct work is the expected outcome.
Respond with only a JSON object: {"verdict": "approve" | "revise", "issues": [{"severity": "critical" | "major" | "minor", "issue": string, "suggestion": string}]}`;

const GATE_SYSTEM = `You are a quality gate. A model was given a task and produced the answer below; you also see a short log of the tool calls it made. You cannot run tools. Decide whether the answer can go to the person as it is.
Reject when the answer is wrong, leaves part of the task undone, or claims something the log does not support (for example "tests pass" when no test was run). Accept correct, complete work; accepting is the expected outcome.
Respond with only a JSON object: {"accept": boolean, "confidence": number from 0 to 1, "issues": [string]}`;

function criticPrompt(task, answer) {
  return `<task>\n${task}\n</task>\n\n<answer_to_review>\n${answer}\n</answer_to_review>\n\nReview the answer against the task. Respond with only the JSON object.`;
}

function gatePrompt(task, answer, steps) {
  const log = (steps || []).slice(-40).map((s) => `- ${s.name} ${s.input}${s.error ? ' (failed)' : ''}`).join('\n');
  return `<task>\n${task}\n</task>\n\n<what_it_did>\n${log || '(no tool calls)'}\n</what_it_did>\n\n<answer>\n${answer}\n</answer>\n\nRespond with only the JSON object.`;
}

function revisePrompt(task, answer, issues) {
  const list = issues.map((x, i) => `${i + 1}. [${x.severity}] ${x.issue}${x.suggestion ? ` Suggestion: ${x.suggestion}` : ''}`).join('\n');
  return `You finished the task below and gave the answer shown. A reviewer then raised the issues listed. Check each one against the actual work (the reviewer could not run tools, so it can be wrong). Fix every issue that is real, leave the rest, and give the complete final answer. If you reject an issue, say why in one line at the end.\n\n<task>\n${task}\n</task>\n\n<your_answer>\n${answer}\n</your_answer>\n\n<review_issues>\n${list}\n</review_issues>`;
}

function takeoverPrompt(task, answer, issues) {
  return `Another model attempted the task below and a quality gate rejected its answer. Whatever it changed is already in the folder. Do the task properly: keep what is right, fix what is wrong, and give the complete final answer.\n\n<task>\n${task}\n</task>\n\n<rejected_answer>\n${answer}\n</rejected_answer>\n\n<why_it_was_rejected>\n${(issues || []).map((x, i) => `${i + 1}. ${x}`).join('\n') || 'No reasons were given.'}\n</why_it_was_rejected>`;
}

const jsonIn = (text) => {
  const s = String(text || '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    return JSON.parse(s.slice(a, b + 1));
  } catch {
    return null;
  }
};

/** Pulls the critic's JSON out of whatever a model wrapped around it. Unreadable answers never trigger a revision. */
function parseCritique(text) {
  const j = jsonIn(text);
  if (!j) return { verdict: 'approve', issues: [], unreadable: true };
  const issues = Array.isArray(j.issues)
    ? j.issues
        .filter((x) => x && typeof x.issue === 'string' && x.issue.trim())
        .map((x) => ({
          severity: ['critical', 'major', 'minor'].includes(x.severity) ? x.severity : 'minor',
          issue: x.issue.trim(),
          suggestion: typeof x.suggestion === 'string' ? x.suggestion.trim() : '',
        }))
    : [];
  return { verdict: j.verdict === 'revise' ? 'revise' : 'approve', issues, unreadable: false };
}

const needsRevision = (c) => c.verdict === 'revise' && c.issues.some((x) => x.severity !== 'minor');

/** An unreadable gate answer accepts: a judge that cannot be understood must not throw work away. */
function parseGate(text, threshold = 0.6) {
  const j = jsonIn(text);
  if (!j || typeof j.accept !== 'boolean') return { accept: true, confidence: 0, issues: [], unreadable: true };
  const confidence = typeof j.confidence === 'number' ? Math.max(0, Math.min(1, j.confidence)) : 1;
  const issues = Array.isArray(j.issues) ? j.issues.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : [];
  // A hesitant "accept" is a reject; a "reject" with no reason at all is not acted on.
  const accept = j.accept ? confidence >= threshold : issues.length === 0;
  return { accept, confidence, issues, unreadable: false };
}

// difficulty -> which pattern and which lane does each job. `judge` is the gate or the reviewer.
const POLICY = {
  fast: {
    trivial: { pattern: 'single', work: 'fast' },
    easy: { pattern: 'single', work: 'fast' },
    medium: { pattern: 'single', work: 'balanced' },
    hard: { pattern: 'cascade', work: 'balanced', judge: 'critic', takeover: 'frontier' },
  },
  balanced: {
    trivial: { pattern: 'single', work: 'fast' },
    easy: { pattern: 'cascade', work: 'fast', judge: 'balanced', takeover: 'balanced' },
    medium: { pattern: 'cascade', work: 'balanced', judge: 'critic', takeover: 'frontier' },
    hard: { pattern: 'critique', work: 'frontier', judge: 'critic' },
  },
  quality: {
    trivial: { pattern: 'single', work: 'balanced' },
    easy: { pattern: 'cascade', work: 'balanced', judge: 'critic', takeover: 'frontier' },
    medium: { pattern: 'critique', work: 'frontier', judge: 'critic' },
    hard: { pattern: 'critique', work: 'frontier', judge: 'critic' },
  },
};

const DIFFICULTIES = ['trivial', 'easy', 'medium', 'hard'];

/**
 * item: { difficulty, kind }. A "verify" task is checked by the critic lane itself, with tools: the point of a
 * verify step is a second pair of eyes, so it goes to the model picked as critic.
 */
function route(item, objective = 'balanced', forced = 'auto') {
  const difficulty = DIFFICULTIES.includes(item.difficulty) ? item.difficulty : 'medium';
  const table = POLICY[objective] || POLICY.balanced;
  let plan = { ...table[difficulty] };
  if (item.kind === 'verify') plan = { pattern: 'single', work: 'critic' };
  if (forced === 'single') plan = { pattern: 'single', work: plan.work };
  else if (forced === 'cascade') plan = { pattern: 'cascade', work: plan.work === 'frontier' ? 'balanced' : plan.work, judge: plan.judge || 'critic', takeover: plan.takeover || 'frontier' };
  else if (forced === 'critique') plan = { pattern: 'critique', work: plan.work, judge: plan.judge || 'critic' };
  return { ...plan, difficulty };
}

/**
 * Runs one piece of work.
 * opts: prompt, cwd, tools ('all' | 'read'), plan (from route), lanes { fast, balanced, frontier, critic } as model
 *       objects, leg (runs one model call and reports it), nodeId?, gateThreshold?
 * Resolves { ok, result, pattern, legs, costUsd, escalated?, revised?, gate?, critique?, error? }.
 */
async function runPattern(o) {
  const { plan, lanes, leg } = o;
  const lane = (name) => lanes[name] || lanes.balanced || lanes.frontier || lanes.fast;
  const common = { cwd: o.cwd, nodeId: o.nodeId };
  const legs = [];
  let costUsd = 0;
  const add = (r) => {
    legs.push(r);
    costUsd += r.costUsd || 0;
    return r;
  };
  const worker = lane(plan.work);
  if (!worker) return { ok: false, result: '', pattern: plan.pattern, legs, costUsd, error: 'No model is available for this work.' };

  const first = add(await leg({ role: plan.pattern === 'single' ? 'solve' : 'draft', model: worker, prompt: o.prompt, tools: o.tools, ...common }));
  if (plan.pattern === 'single') return { ok: first.ok, result: first.text, pattern: 'single', legs, costUsd, error: first.error };

  if (plan.pattern === 'cascade') {
    const strong = lane(plan.takeover);
    // A draft that failed outright goes straight to the stronger model.
    let gate = { accept: false, confidence: 1, issues: [first.error || 'The first attempt did not finish.'] };
    if (first.ok && first.text.trim()) {
      const g = add(await leg({ role: 'gate', model: lane(plan.judge), prompt: gatePrompt(o.prompt, first.text, first.steps), tools: 'none', appendSystem: GATE_SYSTEM, ...common }));
      gate = g.ok ? parseGate(g.text, o.gateThreshold) : { accept: true, confidence: 0, issues: [], unreadable: true };
    }
    if (gate.accept) return { ok: true, result: first.text, pattern: 'cascade', legs, costUsd, gate };
    if (!strong || strong.id === worker.id) return { ok: first.ok, result: first.text, pattern: 'cascade', legs, costUsd, gate, error: first.ok ? undefined : first.error };
    const t = add(await leg({ role: 'escalate', model: strong, prompt: takeoverPrompt(o.prompt, first.text, gate.issues), tools: o.tools, ...common }));
    const useNew = t.ok && t.text.trim();
    return { ok: useNew || first.ok, result: useNew ? t.text : first.text, pattern: 'cascade', legs, costUsd, gate, escalated: true, error: useNew || first.ok ? undefined : t.error };
  }

  // critique
  if (!first.ok || !first.text.trim()) return { ok: false, result: first.text, pattern: 'critique', legs, costUsd, error: first.error || 'The draft was empty.' };
  const c = add(await leg({ role: 'critique', model: lane(plan.judge), prompt: criticPrompt(o.prompt, first.text), tools: 'none', appendSystem: CRITIC_SYSTEM, ...common }));
  const critique = c.ok ? parseCritique(c.text) : { verdict: 'approve', issues: [], unreadable: true };
  if (!needsRevision(critique)) return { ok: true, result: first.text, pattern: 'critique', legs, costUsd, critique };
  const rv = add(await leg({ role: 'revise', model: worker, prompt: revisePrompt(o.prompt, first.text, critique.issues), tools: o.tools, ...common }));
  const revised = rv.ok && rv.text.trim();
  return { ok: true, result: revised ? rv.text : first.text, pattern: 'critique', legs, costUsd, critique, revised: !!revised };
}

module.exports = { route, runPattern, parseCritique, parseGate, needsRevision, criticPrompt, gatePrompt, revisePrompt, takeoverPrompt, CRITIC_SYSTEM, GATE_SYSTEM, POLICY, DIFFICULTIES, jsonIn };
