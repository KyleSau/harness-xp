// Asking the person at the PC. What Claude Code's own permission check sends to Clippy waits here until a button is
// pressed on screen. No answer within the time limit, closing the question, or quitting the app all mean no. Nothing
// in here can be answered by a model.
'use strict';

const EventEmitter = require('node:events');
const crypto = require('node:crypto');

const YES = new Set(['yes', 'session']);

class Approvals extends EventEmitter {
  constructor({ timeoutMs = 5 * 60_000, maxWaiting = 4 } = {}) {
    super();
    this.timeoutMs = timeoutMs;
    this.maxWaiting = maxWaiting;
    this.waiting = new Map(); // id -> { ask, resolve, timer }
    // Goes up at every cancelAll (Stop, New Chat, quitting). Work started before it can't ask any more: a question
    // about work that was already stopped must not come up on screen afterwards.
    this.epoch = 0;
  }

  /**
   * ask({ kind, title, lines, buttons, timeoutMs, epoch }) -> Promise<{ id, answer, approved, by }>
   *   kind:    'permission' | 'other'
   *   title:   one line ("Clippy wants to run a command")
   *   lines:   [{ label, value }] shown in full, in order (the tool, the exact command or file...)
   *   buttons: [{ id, label }] ; the first is the approving one. Ids 'yes' and 'session' approve, anything else
   *            ('no'...) does not. Default: [{yes,'OK'},{no,'Cancel'}].
   *   epoch:   this.epoch when the work began; an older one is answered 'closed' at once, with nothing shown
   * answer is the button id pressed, or 'timeout' | 'closed' | 'busy'. by: where it was pressed (answer's `by`), or ''.
   */
  ask({ kind = 'other', title = 'Allow this?', lines = [], buttons, timeoutMs, epoch } = {}) {
    if (epoch !== undefined && epoch !== this.epoch) return Promise.resolve({ id: '', answer: 'closed', approved: false, by: '' });
    if (this.waiting.size >= this.maxWaiting) return Promise.resolve({ id: '', answer: 'busy', approved: false, by: '' });
    const id = crypto.randomBytes(6).toString('hex');
    const ask = {
      id,
      kind: String(kind),
      title: String(title),
      lines: (lines || []).map((l) => ({ label: String(l.label || ''), value: String(l.value == null ? '' : l.value) })),
      buttons: (buttons && buttons.length ? buttons : [{ id: 'yes', label: 'OK' }, { id: 'no', label: 'Cancel' }]).map((b) => ({ id: String(b.id), label: String(b.label) })),
      at: Date.now(),
    };
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.settle(id, 'timeout'), timeoutMs || this.timeoutMs);
      this.waiting.set(id, { ask, resolve, timer });
      this.emit('ask', ask);
    });
  }

  /**
   * A button press from the screen. by: which window it was pressed in ('chat' or 'clippy'), for the log. Returns
   * false when the question is already gone.
   */
  answer(id, buttonId, by = '') {
    const w = this.waiting.get(String(id));
    if (!w) return false;
    const valid = w.ask.buttons.some((b) => b.id === buttonId);
    return this.settle(String(id), valid ? String(buttonId) : 'closed', by);
  }

  settle(id, answer, by = '') {
    const w = this.waiting.get(id);
    if (!w) return false;
    clearTimeout(w.timer);
    this.waiting.delete(id);
    const approved = YES.has(answer);
    const who = String(by || '').slice(0, 120);
    this.emit('closed', { id, answer, approved, by: who });
    w.resolve({ id, answer, approved, by: who });
    return true;
  }

  pending() {
    return [...this.waiting.values()].map((w) => w.ask);
  }

  /** Everything still waiting counts as no (the app is quitting, or the conversation was reset or stopped). */
  cancelAll(answer = 'closed') {
    this.epoch += 1;
    for (const id of [...this.waiting.keys()]) this.settle(id, answer);
  }
}

module.exports = { Approvals };
