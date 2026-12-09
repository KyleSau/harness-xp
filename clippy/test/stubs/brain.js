// A stand-in for lib/brain.js for the off-screen UI check (CLIPPY_STUBS=1): no Claude Code, no network. say() streams
// a fixed reply with one tool call in the middle. A word in the message picks something else:
//   fail   the turn ends in an error
//   slow   the tool keeps running until stop()
//   ask    a permission question goes on screen first (through approvals, as the real brain does)
//   long   a long reply, to see how the balloon cuts it
// Every call is recorded in .calls for the script to check.
'use strict';

const EventEmitter = require('node:events');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FIRST = 'Sure, let me look in the folder.';
const SECOND = ' There are two files. Here they are:\n```\nnotes.txt\nplan.md\n```\nMore about folders at https://example.com/folders.';
const LONG = [
  'Here is the long answer.',
  'A paperclip holds sheets of paper together with a loop of bent steel wire.',
  'The common shape, with two loops, has been made since the 1890s.',
  'It works by the spring in the wire, which presses the sheets against each other.',
  'Too many sheets bend the wire past the point where it springs back.',
  'That is why a paperclip that held a thick stack no longer holds a thin one.',
  'Larger clips use thicker wire and hold more.',
].join(' ');

/** Words with their trailing spaces, the way a model streams them. */
const chunks = (text) => text.match(/\S+\s*|\s+/g) || [];

class Brain extends EventEmitter {
  constructor({ settings, approvals, paths = {} } = {}) {
    super();
    this.settings = settings;
    this.approvals = approvals || null;
    this.paths = paths;
    this.calls = [];
    this.queue = [];
    this.busy = false;
    this.current = null;
    this.n = 0;
  }

  say(text) {
    const turn = `t${++this.n}`;
    this.calls.push({ fn: 'say', text, turn });
    this.queue.push({ turn, text: String(text) });
    setImmediate(() => this.pump());
    return turn;
  }

  async pump() {
    if (this.busy || !this.queue.length) return;
    const job = this.queue.shift();
    this.busy = true;
    this.emitStatus();
    try {
      await this.run(job);
    } finally {
      this.busy = false;
      this.current = null;
      this.emitStatus();
      setImmediate(() => this.pump());
    }
  }

  async run({ turn, text }) {
    const cur = { turn, stopped: false };
    this.current = cur;
    const ev = (e) => this.emit('event', { turn, ...e });
    const t0 = Date.now();
    const stopped = () => {
      ev({ type: 'done', ok: false, stopped: true, text: '', error: '', ms: Date.now() - t0 });
      return true;
    };
    const stream = async (words, gap) => {
      for (const w of chunks(words)) {
        await sleep(gap);
        if (cur.stopped) return false;
        ev({ type: 'delta', text: w });
      }
      return true;
    };
    ev({ type: 'turn', text });
    if (/fail/i.test(text)) {
      await sleep(30);
      ev({ type: 'done', ok: false, text: '', error: 'Claude Code is not signed in.', ms: Date.now() - t0 });
      return;
    }
    if (/long/i.test(text)) {
      if (!(await stream(LONG, 4))) return stopped();
      ev({ type: 'done', ok: true, text: LONG, costUsd: 0.01, ms: Date.now() - t0 });
      return;
    }
    if (!(await stream(FIRST, 12))) return stopped();
    ev({ type: 'break' });
    const toolId = `tool-${turn}`;
    if (/ask/i.test(text) && this.approvals) {
      ev({ type: 'tool', toolId, name: 'PowerShell', label: 'Running a PowerShell command', kind: 'shell' });
      const r = await this.approvals.ask({
        kind: 'permission',
        title: 'Clippy wants to run a PowerShell command',
        lines: [
          { label: 'Tool', value: 'PowerShell' },
          { label: 'Details', value: 'Get-ChildItem -Name' },
        ],
        buttons: [
          { id: 'yes', label: 'Allow' },
          { id: 'session', label: 'Allow this exact command for this chat' },
          { id: 'no', label: "Don't allow" },
        ],
      });
      if (cur.stopped) return stopped();
      if (!r.approved) {
        ev({ type: 'tool-done', toolId, ok: false, declined: true });
        if (!(await stream("OK, I won't.", 8))) return stopped();
        ev({ type: 'done', ok: true, text: `${FIRST}\n\nOK, I won't.`, costUsd: 0.01, ms: Date.now() - t0 });
        return;
      }
    } else {
      ev({ type: 'tool', toolId, name: 'Glob', label: 'Looking for files', kind: 'file' });
    }
    const until = Date.now() + (/slow/i.test(text) ? 60_000 : 60);
    while (Date.now() < until) {
      if (cur.stopped) {
        ev({ type: 'tool-done', toolId, ok: false });
        return stopped();
      }
      await sleep(10);
    }
    ev({ type: 'tool-done', toolId, ok: true });
    if (!(await stream(SECOND, 8))) return stopped();
    ev({ type: 'done', ok: true, text: FIRST + SECOND, costUsd: 0.0123, ms: Date.now() - t0 });
  }

  stop() {
    this.calls.push({ fn: 'stop' });
    this.queue = [];
    if (this.current) this.current.stopped = true;
  }

  reset() {
    this.calls.push({ fn: 'reset' });
    this.stop();
  }

  warm() {
    this.calls.push({ fn: 'warm' });
  }

  clearAllowed() {
    this.calls.push({ fn: 'clearAllowed' });
  }

  status() {
    const s = this.settings ? this.settings.get() : {};
    return {
      model: s.claudeModel,
      effort: s.effort,
      busy: this.busy,
      queued: this.queue.length,
      sessionId: null,
      ready: true,
      error: null,
      work: s.workFolder || this.paths.work || '',
      workIsDefault: !s.workFolder,
    };
  }

  emitStatus() {
    this.emit('event', { type: 'status', status: this.status() });
  }

  close() {
    this.calls.push({ fn: 'close' });
    this.stop();
  }
}

module.exports = { Brain, FIRST, SECOND, LONG };
