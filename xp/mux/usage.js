// Where the Claude plan's usage stands: the 5-hour session window, the weekly window, and each model's own weekly
// allowance when it has one. It is Claude Code's own `/usage` report, asked for in a headless run. That run makes
// no model call and costs nothing, and no credential is read here. A sign-in billed per call has no plan windows.
'use strict';

const { runChild, claudeBase, claudeEnv, claudeHelp, noTools } = require('./engines');

// "Current session: 21% used · resets Nov 28, 10:59pm (America/Los_Angeles)"
// "Current week (Fable): 56% used · resets Nov 29, 10:59pm (America/Los_Angeles)"
const LINE = /^\s*Current (session|week)(?:\s*\(([^)]+)\))?:\s*(\d+(?:\.\d+)?)%\s*used(?:\s*·\s*resets\s+(.+?))?\s*$/i;

function parseUsage(text) {
  const windows = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const m = LINE.exec(raw);
    if (!m) continue;
    const session = m[1].toLowerCase() === 'session';
    const scope = (m[2] || '').trim();
    const all = !scope || /all models/i.test(scope);
    windows.push({
      key: session ? 'session' : all ? 'week' : `week:${scope.toLowerCase()}`,
      name: session ? '5-hour window' : all ? 'This week, all models' : `This week, ${scope}`,
      percent: Math.round(Number(m[3])),
      resets: (m[4] || '').replace(/\s*\([^)]*\)\s*$/, '').trim(), // "Nov 28, 10:59pm"
    });
  }
  // Only what the report says outright. Any other sign-in (billed per call, a cloud provider) is left unnamed.
  const plan = /using your subscription/i.test(String(text || '')) ? 'Claude subscription' : '';
  return { windows, plan };
}

class Usage {
  /**
   * opts: { claudePath, cwd, permissionMode?, mcp?, ttlMs?, retryMs?, run? (test seam: resolves the /usage text) }
   * ttlMs: how long a report with plan windows is reused. retryMs: how long to wait before asking again by itself
   * after a report with none, or after no report at all.
   */
  constructor(opts) {
    this.opts = opts;
    this.ttlMs = opts.ttlMs || 30_000;
    this.retryMs = opts.retryMs || 10 * 60_000;
    this.cache = null;
    this.pending = null;
    this.modelAnswered = false;
  }

  async ask() {
    if (this.opts.run) return this.opts.run();
    if (!this.opts.claudePath) throw new Error('Claude Code was not found on this PC.');
    let result = '';
    const help = typeof this.opts.help === 'string' ? this.opts.help : claudeHelp(this.opts.claudePath);
    const knows = (flag) => !help || help.includes(flag);
    this.modelAnswered = false;
    const r = await runChild({
      cmd: this.opts.claudePath,
      // No tools at all: the report needs none, and a build that did not know /usage could do nothing with it.
      args: ['-p', '--output-format', 'stream-json', '--verbose', ...(knows('--no-session-persistence') ? ['--no-session-persistence'] : []), ...claudeBase(this.opts), ...noTools({ ...this.opts, help })],
      cwd: this.opts.cwd,
      env: claudeEnv(),
      stdin: '/usage',
      timeoutMs: 45_000,
      onLine: (line) => {
        try {
          const ev = JSON.parse(line);
          if (ev.type === 'result' && typeof ev.result === 'string') {
            result = ev.result;
            // The report is made by Claude Code itself: no turn, no cost. A turn or a cost means the question
            // went to a model instead, as plain text: this build or sign-in has no such report.
            this.modelAnswered = Number(ev.num_turns) > 0 || Number(ev.total_cost_usd) > 0;
          }
        } catch {
          /* not a record */
        }
      },
    });
    if (!result) throw new Error(r.timedOut ? 'Claude Code did not answer in time.' : 'Claude Code gave no usage report.');
    return result;
  }

  /**
   * Resolves { windows, plan, at } or { windows: [], error, at }. A recent answer is reused.
   *
   * A report with plan windows is asked for again after ttlMs. Anything else waits retryMs. And when a model
   * answered in place of the report, it is never asked for again by itself: on such a sign-in every question
   * would be a model call somebody pays for. `force` (Refresh plan usage) always asks.
   */
  get(force) {
    if (!force && this.cache) {
      const c = this.cache;
      const keep = c.windows.length ? this.ttlMs : c.final ? Infinity : this.retryMs;
      if (Date.now() - c.at < keep) return Promise.resolve(c);
    }
    if (this.pending) return this.pending;
    this.pending = this.ask()
      .then((text) => {
        const parsed = parseUsage(text);
        if (parsed.windows.length) this.cache = { ...parsed, at: Date.now() };
        else if (this.modelAnswered) this.cache = { windows: [], plan: '', error: 'This sign-in has no plan usage report in Claude Code.', final: true, at: Date.now() };
        else this.cache = { windows: [], plan: parsed.plan, error: 'Claude Code reported no plan windows (this sign-in may be on API billing).', at: Date.now() };
        return this.cache;
      })
      .catch((err) => {
        this.cache = { windows: [], error: String(err.message || err), at: Date.now() };
        return this.cache;
      })
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }
}

module.exports = { Usage, parseUsage };
