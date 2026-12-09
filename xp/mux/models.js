// The model list the desktop offers: Claude models, run through Claude Code on its sign-in.
'use strict';

// `tier` says what each is for in a routed task: fast, balanced or frontier.
const CLAUDE = [
  { model: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', tier: 'fast' },
  { model: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', tier: 'balanced' },
  { model: 'claude-opus-5-5', label: 'Claude Opus 5.5', tier: 'frontier' },
  { model: 'claude-fable-5-2', label: 'Claude Fable 5.2', tier: null },
];
// What `claude --effort` accepts.
const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const TIERS = ['fast', 'balanced', 'frontier'];

/**
 * apps.json may carry its own list ("models": [{ "model": "opus", "label": "Opus", "tier": "frontier" }]), for a
 * sign-in that names models differently (a cloud provider, a newer family). Anything unusable in it is dropped;
 * an empty or missing list means the built-in one.
 */
function cleanModels(list) {
  if (!Array.isArray(list)) return CLAUDE;
  const out = [];
  for (const m of list) {
    if (!m || typeof m.model !== 'string' || !/^[\w.:/@-]{1,120}$/.test(m.model) || out.some((x) => x.model === m.model)) continue;
    out.push({ model: m.model, label: typeof m.label === 'string' && m.label.trim() ? m.label.trim().slice(0, 60) : m.model, tier: TIERS.includes(m.tier) ? m.tier : null });
  }
  return out.length ? out : CLAUDE;
}

/**
 * Returns [{ id, engine, model, label, family, local, tier, available, note, efforts }].
 * paths: { claude, models? }.
 */
function listModels(paths, { claudeExists } = {}) {
  const found = claudeExists !== undefined ? claudeExists : !!paths.claude && require('node:fs').existsSync(paths.claude);
  return cleanModels(paths.models).map((c) => ({
    id: `claude:${c.model}`,
    engine: 'claude',
    model: c.model,
    label: c.label,
    family: 'claude',
    local: false,
    tier: c.tier,
    available: found,
    note: found ? 'Claude Code sign-in' : 'Claude Code not found',
    efforts: CLAUDE_EFFORTS,
  }));
}

/**
 * The default model for each job in a routed task: fast, balanced, frontier, and a critic. With one model family
 * the critic is the strongest model. A job whose tier no model has gets the nearest tier's model, then the first
 * model in the list, so a list with no tiers still fills every job (the same rule as resolveLanes in tasks.js).
 */
function defaultLanes(models) {
  const usable = models.filter((m) => m.available !== false);
  const pick = (tier) => usable.find((m) => m.tier === tier);
  const lanes = { fast: pick('fast'), balanced: pick('balanced'), frontier: pick('frontier') };
  lanes.balanced = lanes.balanced || lanes.frontier || lanes.fast || usable[0];
  lanes.fast = lanes.fast || lanes.balanced;
  lanes.frontier = lanes.frontier || lanes.balanced;
  lanes.critic = lanes.frontier;
  return Object.fromEntries(Object.entries(lanes).map(([k, m]) => [k, m ? m.id : '']));
}

module.exports = { CLAUDE, CLAUDE_EFFORTS, cleanModels, listModels, defaultLanes };
