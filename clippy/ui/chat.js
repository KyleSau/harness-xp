// The chat window: the conversation as a log (You / Clippy / grey activity lines / red errors), questions that need
// an OK drawn as XP message boxes, the input row, the model toolbar and the status bar. Everything comes from main
// through window.clippy (preload.js); this page never reaches the PC itself. Text from Clippy is always put in as
// text, never as HTML.
'use strict';

(function () {
  // ------------------------------------------------------------------------------------------------------------
  // Pure helpers (test/shell.test.js loads this file in plain Node to check them)

  /** A reply cut into plain text and fenced blocks. An unclosed fence (still streaming) runs to the end. */
  function splitFences(text) {
    const s = String(text == null ? '' : text);
    const out = [];
    const fence = /```([^\n`]*)(\n|$)/g;
    let at = 0;
    let open = null;
    let m;
    while ((m = fence.exec(s))) {
      if (!open) {
        if (m.index > at) out.push({ code: false, text: s.slice(at, m.index) });
        open = { lang: m[1].trim(), from: fence.lastIndex };
      } else {
        out.push({ code: true, lang: open.lang, text: s.slice(open.from, m.index).replace(/\n$/, '') });
        open = null;
      }
      at = fence.lastIndex;
    }
    if (open) out.push({ code: true, lang: open.lang, text: s.slice(open.from), open: true });
    else if (at < s.length) out.push({ code: false, text: s.slice(at) });
    return out
      .map((p) => (p.code ? p : { code: false, text: p.text.replace(/^\n+|\n+$/g, '') }))
      .filter((p) => p.code || p.text.trim());
  }

  /** Plain text cut into text and links. Only http(s) addresses become links (also [words](https://...)). */
  function linkParts(text) {
    const s = String(text == null ? '' : text);
    const out = [];
    const re = /\[([^\]\n]{1,200})\]\((https?:\/\/[^\s)]+)\)|https?:\/\/[^\s<>"'`]+/g;
    let at = 0;
    let m;
    while ((m = re.exec(s))) {
      let url = m[2] || m[0];
      const label = m[1] || null;
      let end = re.lastIndex;
      if (!m[2]) {
        // Punctuation that ends a sentence is not part of the address; a closing bracket only when one was opened.
        url = url.replace(/[.,;:!?'"\]}>]+$/, '');
        const count = (c) => url.split(c).length - 1;
        while (url.endsWith(')') && count('(') < count(')')) url = url.slice(0, -1).replace(/[.,;:!?'"]+$/, '');
        end = m.index + url.length;
        re.lastIndex = end;
      }
      if (!/^https?:\/\/[^/\s]/.test(url)) continue;
      if (m.index > at) out.push({ text: s.slice(at, m.index) });
      out.push({ url, text: label || url });
      at = end;
    }
    if (at < s.length) out.push({ text: s.slice(at) });
    return out;
  }

  /** "Claude Sonnet 5.5 (medium)" for the status bar. */
  function modelLabel(settings, models) {
    if (!settings) return '';
    const m = ((models && models.claude) || []).find((x) => x.id === settings.claudeModel);
    return `${m ? m.label : settings.claudeModel} (${settings.effort})`;
  }

  /** What the status bar says, most urgent first. */
  function statusText({ pending = 0, tool = '', busy = false } = {}) {
    if (pending > 0) return 'Waiting for your OK';
    if (tool) return `Working: ${tool}`;
    if (busy) return 'Thinking';
    return 'Ready';
  }

  const accelLabel = (acc) => String(acc || '').replace(/CommandOrControl|CmdOrCtrl|Control/g, 'Ctrl');

  /** The work folder for the toolbar: a long path keeps its last two parts (the whole path is in the tooltip). */
  function folderLabel(folder) {
    const s = String(folder || '').replace(/[\\/]+$/, '');
    if (!s) return '';
    const parts = s.split(/[\\/]+/);
    return parts.length <= 3 ? s : `...\\${parts.slice(-2).join('\\')}`;
  }

  if (typeof module === 'object' && module.exports) module.exports = { splitFences, linkParts, modelLabel, statusText, accelLabel, folderLabel };
  if (typeof window === 'undefined' || typeof document === 'undefined' || !window.clippy) return;

  // ------------------------------------------------------------------------------------------------------------
  // The page

  const clippy = window.clippy;
  const $ = (id) => document.getElementById(id);
  const make = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const logEl = $('log');
  const WARN_KINDS = new Set(['permission', 'other']);

  const ui = { settings: null, models: null, brain: {}, work: null, epoch: null, seq: 0, ready: false };
  const turns = new Map(); // turn -> { open: the Clippy entry being streamed, streamed }
  const running = new Set(); // turns started and not yet done
  const tools = new Map(); // toolId -> { label, entry, turn }
  const cards = new Map(); // approval id -> { ask, el, done }
  let lastSpeaker = null; // the last You/Clippy entry, so more of the same reply needs no second heading
  let lastKey = '';
  let early = []; // events that arrived before the first snapshot

  const turnOf = (turn) => {
    if (!turns.has(turn)) turns.set(turn, { open: null, streamed: false });
    return turns.get(turn);
  };
  const nearBottom = () => logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 48;
  const scrollDown = () => {
    logEl.scrollTop = logEl.scrollHeight;
  };

  // ---- log entries ----

  function appendText(parent, text) {
    for (const p of linkParts(text)) {
      if (p.url) {
        const a = make('a', null, p.text);
        a.href = p.url;
        a.target = '_blank'; // main shows the whole address and asks first; nothing loads in here
        a.rel = 'noopener noreferrer';
        a.title = p.url;
        parent.append(a);
      } else {
        parent.append(document.createTextNode(p.text));
      }
    }
  }

  function renderReply(parent, text) {
    parent.textContent = '';
    // Text after a tool call usually streams in with a leading space; an entry starts at its first word.
    for (const part of splitFences(String(text).replace(/^\s+/, ''))) {
      if (part.code) parent.append(make('pre', 'code', part.text));
      else appendText(parent, part.text);
    }
  }

  function render(e) {
    if (e.who === 'clippy') renderReply(e.msg, e.text);
    else e.msg.textContent = e.text;
  }

  // Streaming text is drawn at most once a frame (and not at all while the window is hidden).
  const dirty = new Set();
  let frame = 0;
  function scheduleRender(e) {
    dirty.add(e);
    if (!frame) frame = requestAnimationFrame(flushRender);
  }
  function flushRender() {
    frame = 0;
    const stick = nearBottom();
    for (const e of dirty) render(e);
    dirty.clear();
    if (stick) scrollDown();
  }
  /** A reply that just ended is drawn now, not at the next frame: whatever looks at the log next sees all of it. */
  function renderNow(e) {
    dirty.add(e);
    if (frame) cancelAnimationFrame(frame);
    flushRender();
  }

  function addEntry(item) {
    const stick = nearBottom();
    const e = { who: item.who, text: String(item.text == null ? '' : item.text), turn: item.turn };
    const div = make('div', `entry ${item.who}`);
    if (item.who === 'you' || item.who === 'clippy') {
      const cont = item.who === 'clippy' && item.turn != null && lastSpeaker && lastSpeaker.who === 'clippy' && lastSpeaker.turn === item.turn;
      if (cont) div.classList.add('cont');
      e.msg = make('div', 'msg');
      div.append(make('div', 'who', item.who === 'you' ? 'You:' : 'Clippy:'), e.msg);
      lastSpeaker = e;
    } else {
      e.msg = div;
      if (item.who === 'activity' && item.done === false) div.classList.add('running');
      if (item.failed) div.classList.add('failed');
      else if (item.declined) div.classList.add('declined');
    }
    e.el = div;
    render(e);
    logEl.append(div);
    trimLog();
    updateEmpty();
    if (stick) scrollDown();
    return e;
  }

  /** A day of talking should not grow the page forever: drop the oldest lines (never a question still waiting). */
  function trimLog(max = 400) {
    const entries = logEl.querySelectorAll('.entry');
    let extra = entries.length - max;
    for (const node of entries) {
      if (extra <= 0) break;
      if (node.querySelector('.msgbox:not(.done)')) continue;
      node.remove();
      extra -= 1;
    }
  }

  function updateEmpty() {
    const hasEntries = !!logEl.querySelector('.entry');
    let hint = logEl.querySelector('.empty');
    if (hasEntries) {
      if (hint) hint.remove();
      return;
    }
    if (!hint) {
      hint = make('div', 'empty', 'Type to Clippy below. Enter sends.');
      logEl.append(hint);
    }
  }

  function finishTools(turn) {
    for (const [id, t] of tools) {
      if (t.turn !== turn) continue;
      t.entry.el.classList.remove('running');
      tools.delete(id);
    }
  }

  // ---- questions (approvals) ----

  function addCard(ask) {
    if (!ask || cards.has(ask.id)) return;
    const stick = nearBottom();
    const wrap = make('div', 'entry ask');
    const box = make('div', `msgbox ${WARN_KINDS.has(ask.kind) ? 'warn' : 'question'}`);
    box.append(make('div', 'mb-title', 'Clippy'));
    const body = make('div', 'mb-body');
    const text = make('div', 'mb-text');
    text.append(make('div', 'mb-q', ask.title));
    if (ask.lines && ask.lines.length) {
      const dl = make('dl', 'mb-lines');
      for (const line of ask.lines) {
        // A command or a file path is shown in Lucida Console so every character reads exactly.
        const exact = WARN_KINDS.has(ask.kind) && /^(details|command)$/i.test(line.label);
        dl.append(make('dt', null, line.label ? `${line.label}:` : ''), make('dd', exact ? 'exact' : null, line.value));
      }
      text.append(dl);
    }
    body.append(make('div', 'mb-icon'), text);
    const buttons = make('div', 'mb-buttons');
    for (const b of ask.buttons || []) {
      const btn = make('button', null, b.label);
      btn.type = 'button';
      btn.dataset.answer = b.id;
      // Enter never answers a question (it is how a message is sent); a click or Space does.
      btn.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') ev.preventDefault();
      });
      btn.addEventListener('click', (ev) => {
        if (ev.detail === 0 && lastKey !== ' ') return;
        answer(ask.id, b.id);
      });
      buttons.append(btn);
    }
    const outcome = make('div', 'mb-outcome');
    outcome.hidden = true;
    box.append(body, buttons, outcome);
    wrap.append(box);
    logEl.append(wrap);
    cards.set(ask.id, { ask, el: box, outcome, done: false });
    updateEmpty();
    if (stick || ui.ready) wrap.scrollIntoView({ block: 'nearest' });
    refreshStatus();
  }

  function answer(id, buttonId) {
    const card = cards.get(id);
    if (!card || card.done) return;
    const buttons = card.el.querySelectorAll('.mb-buttons button');
    for (const b of buttons) b.disabled = true;
    clippy
      .answer(id, buttonId)
      .then((ok) => {
        if (!ok) closeCard({ id, answer: 'closed', approved: false });
      })
      .catch(() => {
        if (!card.done) for (const b of buttons) b.disabled = false; // not delivered: the buttons come back
      });
  }

  function closeCard({ id, answer: chosen, approved }) {
    const card = cards.get(id);
    if (!card || card.done) return;
    card.done = true;
    card.el.classList.add('done');
    const button = (card.ask.buttons || []).find((b) => b.id === chosen);
    let said = `You chose ${button ? button.label : chosen}.`;
    if (!button) said = chosen === 'timeout' ? 'No answer in time, so nothing was done.' : chosen === 'busy' ? 'Too many questions at once, so nothing was done.' : 'Cancelled, so nothing was done.';
    card.outcome.textContent = said;
    card.outcome.hidden = false;
    card.el.dataset.approved = approved ? 'yes' : 'no';
    refreshStatus();
  }

  // ---- events ----

  function handle(ev) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.seq != null) {
      if (ev.seq <= ui.seq) return; // already in the snapshot
      ui.seq = ev.seq;
    }
    switch (ev.type) {
      case 'turn': {
        turns.set(ev.turn, { open: null, streamed: false });
        running.add(ev.turn);
        addEntry({ who: 'you', text: ev.text, turn: ev.turn });
        break;
      }
      case 'delta': {
        if (!ev.text) break;
        const t = turnOf(ev.turn);
        if (!t.open) t.open = addEntry({ who: 'clippy', text: '', turn: ev.turn });
        t.open.text += ev.text;
        t.streamed = true;
        scheduleRender(t.open);
        break;
      }
      case 'break':
        turnOf(ev.turn).open = null;
        break;
      case 'tool': {
        turnOf(ev.turn).open = null;
        const label = ev.label || ev.name || 'Working';
        const entry = addEntry({ who: 'activity', text: label, done: false, turn: ev.turn });
        tools.set(ev.toolId, { label, entry, turn: ev.turn });
        break;
      }
      case 'tool-done': {
        const t = tools.get(ev.toolId);
        if (t) {
          t.entry.el.classList.remove('running');
          // The answer was no: that is not something that broke.
          if (ev.ok === false) t.entry.el.classList.add(ev.declined ? 'declined' : 'failed');
          tools.delete(ev.toolId);
        }
        break;
      }
      case 'done': {
        const t = turnOf(ev.turn);
        if (t.open) renderNow(t.open);
        t.open = null;
        if (!t.streamed && ev.text) addEntry({ who: 'clippy', text: ev.text, turn: ev.turn });
        if (ev.stopped) addEntry({ who: 'activity', text: 'Stopped.', done: true, turn: ev.turn });
        else if (ev.ok === false) addEntry({ who: 'error', text: ev.error || 'That did not work.', turn: ev.turn });
        finishTools(ev.turn);
        running.delete(ev.turn);
        turns.delete(ev.turn);
        break;
      }
      case 'status':
        ui.brain = ev.status || {};
        break;
      case 'ask':
        addCard(ev.ask);
        break;
      case 'asked':
        closeCard(ev);
        break;
      case 'settings':
        applySettings(ev.settings);
        break;
      case 'state':
        applyState(ev.state);
        break;
      case 'note':
        // A plain line from main, as it happens (the work folder changed).
        if (ev.text) addEntry({ who: 'activity', text: String(ev.text).slice(0, 400), done: true });
        break;
      default:
        break;
    }
    refreshStatus();
  }

  function rebuildLog(items, pending) {
    logEl.textContent = '';
    turns.clear();
    running.clear();
    tools.clear();
    cards.clear();
    dirty.clear();
    lastSpeaker = null;
    for (const h of items || []) {
      const e = addEntry(h);
      if (h.who === 'clippy' && h.turn != null) {
        const t = turnOf(h.turn);
        t.streamed = true;
        if (h.open) t.open = e;
      }
      if (h.who === 'activity' && h.toolId && h.done === false) tools.set(h.toolId, { label: h.text, entry: e, turn: h.turn });
    }
    for (const ask of pending || []) addCard(ask);
    updateEmpty();
    scrollDown();
  }

  function applyState(st) {
    if (!st) return;
    if (st.brain) ui.brain = st.brain;
    if (st.settings) applySettings(st.settings);
    if (st.work) showWork(st.work);
    if (st.epoch !== ui.epoch) {
      ui.epoch = st.epoch;
      rebuildLog(st.history, st.pending);
    } else {
      for (const ask of st.pending || []) addCard(ask); // a question this page somehow missed
    }
  }

  // ---- toolbar and status bar ----

  /** The folder Claude Code runs in, in the toolbar (Settings changes it). */
  function showWork(work) {
    if (!work || !work.folder) return;
    ui.work = work;
    const el = $('folder');
    el.textContent = `Folder: ${folderLabel(work.folder)}`;
    el.title = `Clippy works in ${work.folder}${work.isDefault ? " (his own folder: Settings can pick another)" : ''}`;
  }

  function fillModels() {
    const sel = $('model');
    sel.textContent = '';
    for (const m of ui.models.claude || []) {
      const o = make('option', null, m.label);
      o.value = m.id;
      sel.append(o);
    }
    const eff = $('effort');
    eff.textContent = '';
    for (const x of ui.models.efforts || []) {
      const o = make('option', null, x);
      o.value = x;
      eff.append(o);
    }
  }

  function applySettings(s) {
    if (!s) return;
    ui.settings = s;
    const sel = $('model');
    if (![...sel.options].some((o) => o.value === s.claudeModel)) {
      const o = make('option', null, s.claudeModel); // a model id put in settings.json by hand
      o.value = s.claudeModel;
      sel.append(o);
    }
    sel.value = s.claudeModel;
    $('effort').value = s.effort;
    $('st-model').textContent = modelLabel(s, ui.models);
  }

  function refreshStatus() {
    let pending = 0;
    for (const c of cards.values()) if (!c.done) pending += 1;
    const tool = [...tools.values()].pop();
    $('st-state').textContent = statusText({ pending, tool: tool && tool.label, busy: running.size > 0 || !!ui.brain.busy });
  }

  const set = (patch) =>
    clippy.setSettings(patch).catch((err) => addEntry({ who: 'error', text: `That setting was not saved: ${(err && err.message) || err}` }));

  // ---- wiring ----

  async function send() {
    const box = $('input');
    const text = box.value.trim();
    if (!text) return;
    box.value = '';
    try {
      const id = await clippy.say(text);
      if (id == null) addEntry({ who: 'error', text: 'Clippy did not take that message.' });
    } catch (err) {
      addEntry({ who: 'error', text: `Could not send that: ${(err && err.message) || err}` });
    }
  }

  $('input').addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      send();
    }
  });
  $('send').addEventListener('click', send);
  $('stop').addEventListener('click', () => clippy.stop());
  $('newchat').addEventListener('click', () => clippy.newChat());
  $('settings').addEventListener('click', () => clippy.openSettings());
  $('min').addEventListener('click', () => clippy.minimize());
  $('close').addEventListener('click', () => clippy.close());
  $('model').addEventListener('change', (ev) => set({ claudeModel: ev.target.value }));
  $('effort').addEventListener('change', (ev) => set({ effort: ev.target.value }));

  document.addEventListener('keydown', (ev) => (lastKey = ev.key), true);
  document.addEventListener('pointerdown', () => (lastKey = ''), true);
  // The XP title bar goes pale when the window is not the active one.
  const active = (on) => document.body.classList.toggle('inactive', !on);
  window.addEventListener('focus', () => active(true));
  window.addEventListener('blur', () => active(false));
  active(document.hasFocus());

  clippy.on((ev) => (early ? early.push(ev) : handle(ev)));

  async function start() {
    try {
      const [info, snap] = await Promise.all([clippy.settings(), clippy.state()]);
      ui.models = info.models;
      fillModels();
      applySettings(info.settings);
      ui.seq = snap.seq || 0;
      applyState(snap);
    } catch (err) {
      addEntry({ who: 'error', text: `The chat could not reach Clippy: ${(err && err.message) || err}` });
    }
    const waiting = early;
    early = null;
    for (const ev of waiting) handle(ev);
    ui.ready = true;
    refreshStatus();
    $('input').focus();
  }
  start();
})();
