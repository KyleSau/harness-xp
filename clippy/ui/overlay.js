// Clippy on the desktop: the paperclip and his XP balloon. The window is see-through and lets clicks through
// everywhere except Clippy, the balloon and the bar under him, so whatever is under him keeps its clicks.
//
// He has no voice and no microphone: what he says is typed text. The balloon shows it as it arrives (the start of a
// long reply; all of it is in the chat window), stays long enough to read, then goes. A double-click on him opens
// the chat.
//
// The character and his animations come from the clippyjs npm package (0.1.0, MIT). tools/setup.js puts it in
// ./vendor/clippyjs; the artwork inside it is Microsoft's and is not part of this repository. Its sound effects are
// never loaded.
import { initAgent } from './vendor/clippyjs/index.mjs';

const api = window.clippy || offline();

// ------------------------------------------------------------------ tuning

const SHOW_CHARS = 280; // at most this much of a reply is in the balloon: its start. The rest is in the chat.
const KEEP_MIN_MS = 6000; // a finished reply stays at least this long,
const KEEP_MAX_MS = 20000; // at most this long,
const KEEP_PER_CHAR_MS = 45; // and this much longer for every character there is to read
const STOPPED_MS = 1500; // a reply that was stopped goes quickly
const NOTE_MS = 6000; // the greeting
const HINT_MS = 4500; // one click: what the clicks do, for this long
const ASK_EVERY_MS = 6000; // GetAttention while a question waits
const TALK_EVERY_MS = 3200;
const WORK_EVERY_MS = 6000;
const IDLE_MS = [20000, 40000];
const DRAG_PX = 4;
const SPRITE = { w: 124, h: 93, headX: 58, headY: 5 }; // his frame, and where his head is in it
const BAR_ROOM = 30; // under him, for the hover bar
const TAIL = 14;
// His window (main.js CLIPPY_SIZE, CLIPPY_KEEP): this much room above him for the balloon, then him and his bar, then
// room under that for the balloon when he stands near the top of the screen.
const DESK_ABOVE = 307;
const MAX_W = 260; // the balloon's widest (overlay.css .balloon max-width)
const DBL_MS = 450; // two clicks on him this close together are a double-click: open the chat
const DBL_PX = 10; // ...and no further apart than this
const MORE_TEXT = 'The rest is in the chat. Click here to open it.';

// What he acts out. For a reaction the first name is used; when it repeats, any of them.
const ANIM = {
  greet: ['Greeting', 'Wave'],
  think: ['Thinking', 'Processing'],
  talk: ['Explain', 'GestureRight', 'GestureLeft', 'GestureUp'],
  shell: ['GetTechy'],
  file: ['Save', 'Writing'],
  web: ['Searching'],
  other: ['Processing', 'CheckingSomething'],
  done: ['Congratulate'],
  error: ['Alert'],
  ask: ['GetAttention'],
};
const TOOL_KINDS = new Set(['shell', 'file', 'web', 'other']);

// ------------------------------------------------------------------ small helpers

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const rand = (a, b) => a + Math.random() * (b - a);
/** How long words stay up so they can be read. */
const readMs = (text) => clamp(4000 + KEEP_PER_CHAR_MS * String(text).length, KEEP_MIN_MS, KEEP_MAX_MS);
/** A call to main whose answer does not matter here: it never throws and never leaves a rejected promise. */
const quietly = (fn) => Promise.resolve().then(fn).catch(() => {});

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/** Opened outside the app (no preload): a Clippy that shows up and does nothing. */
function offline() {
  const no = () => {};
  const nothing = async () => null;
  return {
    say: nothing, stop: nothing, newChat: nothing, answer: nothing, settings: nothing, setSettings: nothing, state: nothing,
    toggleChat: nothing, openChat: nothing, openSettings: nothing, hide: nothing, quit: nothing,
    dragStart: no, dragEnd: no, clickThrough: no, menu: no, on: no,
  };
}

// ------------------------------------------------------------------ state

const balloonEl = $('balloon');
const innerEl = $('b-inner');
const textEl = $('b-text');
const toolEl = $('b-tool');
const moreEl = $('b-more');
const askEl = $('b-ask');
const barEl = $('bar');
const chatBtn = $('chat');
const stopBtn = $('stop');
const textNode = document.createTextNode('');
const dotsEl = el('span', 'dots');
dotsEl.append(el('i', '', '.'), el('i', '', '.'), el('i', '', '.'));
textEl.append(textNode, dotsEl);

let settings = { hotkeys: { chat: 'Control+Alt+C' } };
let agent = null;
let asks = []; // questions waiting for an answer, oldest first
const turn = { id: null, busy: false, tool: '', toolId: '', used: false };
const view = { reply: null, note: null, tool: '', mode: 'hidden', cutTop: 0, below: false, keepTimer: 0, noteTimer: 0, fadeTimer: 0 };
const layout = { x: 0, y: 0 };

// ------------------------------------------------------------------ Clippy himself

/** Where he stands: the middle of his window, DESK_ABOVE down, with the bar under him. */
function place() {
  layout.x = Math.round((window.innerWidth - SPRITE.w) / 2);
  layout.y = Math.max(0, Math.round(Math.min(DESK_ABOVE, window.innerHeight - SPRITE.h - BAR_ROOM)));
  if (agent) {
    agent._el.style.left = `${layout.x}px`;
    agent._el.style.top = `${layout.y}px`;
  }
  barEl.style.left = `${Math.round((window.innerWidth - barEl.offsetWidth) / 2)}px`;
  barEl.style.top = `${layout.y + SPRITE.h + 4}px`;
  placeBalloon();
}

async function loadAgent() {
  // The sprite map is a data: URL inside map.mjs (the page's CSP allows data: images). No sounds are loaded.
  const a = await initAgent({
    agent: () => import('./vendor/clippyjs/agents/clippy/agent.mjs'),
    map: () => import('./vendor/clippyjs/agents/clippy/map.mjs'),
    sound: async () => ({ default: {} }),
  });
  // clippyjs drags him around inside the page and plays an idle after every animation. Here main moves the
  // window instead, and idles come on their own, calmer timer.
  a._el.removeEventListener('mousedown', a._mouseDownHandle);
  a._el.removeEventListener('dblclick', a._dblClickHandle);
  window.removeEventListener('resize', a._resizeHandle);
  a._onQueueEmpty = () => {};
  a._queue._onEmptyCallback = () => {};
  a._el.classList.add('agent');
  a._el.setAttribute('aria-label', 'Clippy');
  a._el.title = 'Double-click to chat. Drag to move. Right-click for more.';
  agent = a;
  act.agent = a;
  place();
  a.show(true);
  hookPointer(a._el);
}

const act = {
  agent: null,
  mood: 'idle',
  kind: '',
  timer: 0,
  token: 0,
  oneShot: false,
  played: [], // the last animations and how many so far, for the test script
  count: 0,

  /** Plays one of the names he has; with hold it runs until it ends by itself (no 5 s cut-off). */
  play(list, { first = false, hold = false, onEnd } = {}) {
    const a = this.agent;
    if (!a) return false;
    const names = list.filter((n) => a.hasAnimation(n));
    if (!names.length) return false;
    const name = first ? names[0] : names[Math.floor(Math.random() * names.length)];
    a.stop(); // what he is doing takes its exit path, and this starts right after
    a.play(name, hold ? 0 : 5000, onEnd);
    this.count++;
    this.played.push(name);
    if (this.played.length > 40) this.played.shift();
    return true;
  },

  set(mood, kind = '') {
    if (mood === this.mood && kind === this.kind) return;
    this.mood = mood;
    this.kind = kind;
    if (!this.oneShot) this.loop(true);
  },

  /** A reaction (a greeting, a tool starting, done, an error). The mood carries on after it. */
  once(list) {
    if (!this.agent) return;
    clearTimeout(this.timer);
    const t = ++this.token;
    this.oneShot = true;
    const after = () => {
      if (t !== this.token) return;
      this.oneShot = false;
      this.loop(true);
    };
    if (!this.play(list, { first: true, onEnd: after })) after();
  },

  loop(first) {
    clearTimeout(this.timer);
    if (!this.agent) return;
    const t = ++this.token;
    const later = (ms, fn) => {
      this.timer = setTimeout(() => t === this.token && fn(), ms);
    };
    const m = this.mood;
    if (m === 'think') {
      // Held: he keeps thinking until the mood changes.
      this.play(ANIM.think, { first, hold: true, onEnd: () => t === this.token && later(400, () => this.loop(false)) });
    } else if (m === 'talk') {
      this.play(ANIM.talk, { first });
      later(TALK_EVERY_MS, () => this.loop(false));
    } else if (m === 'work') {
      this.play(ANIM[this.kind] || ANIM.other, { first });
      later(WORK_EVERY_MS, () => this.loop(false));
    } else if (m === 'ask') {
      this.play(ANIM.ask, { first: true });
      later(ASK_EVERY_MS, () => this.loop(false));
    } else {
      if (first) this.agent.stop(); // end a held think now
      else this.play(this.agent.animations().filter((n) => n.startsWith('Idle')));
      later(rand(IDLE_MS[0], IDLE_MS[1]), () => this.loop(false));
    }
  },
};

/** What he should be doing now: asking, working with a tool, saying his reply as it arrives, thinking, or nothing. */
function moodNow() {
  if (asks.length) return ['ask', ''];
  if (turn.tool) return ['work', turn.tool];
  const r = view.reply;
  if (turn.busy && r && !r.done && r.raw && !r.thinking) return ['talk', ''];
  if (turn.busy) return ['think', ''];
  return ['idle', ''];
}

function refresh() {
  const [mood, kind] = moodNow();
  act.set(mood, kind);
  if (stopBtn.hidden === turn.busy) {
    stopBtn.hidden = !turn.busy; // Stop is under him only while there is something to stop
    place();
  }
}

// ------------------------------------------------------------------ the balloon

/** The reply as the balloon shows it: code and long material stay in the chat window, markdown marks go. */
function forBalloon(raw) {
  let s = String(raw || '');
  s = s.replace(/```[\s\S]*?```/g, '\n(in the chat)\n');
  s = s.replace(/```[\s\S]*$/, '\n(writing it in the chat...)');
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, '');
  s = s.replace(/\[([^\]\n]+)\]\([^)\s]*\)/g, '$1');
  s = s.replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2');
  s = s.replace(/`([^`\n]+)`/g, '$1');
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

/**
 * At most SHOW_CHARS characters: a long reply keeps its start, cut after a sentence when one ends in the last
 * stretch before the limit, else at a word. more: something was left out (it is in the chat window).
 */
function visible(text) {
  if (text.length <= SHOW_CHARS) return { text, more: false };
  const head = text.slice(0, SHOW_CHARS);
  let cut = -1;
  const ends = /[.!?]["')\]]*(?=\s)|\n/g;
  let m;
  while ((m = ends.exec(head))) cut = m[0] === '\n' ? m.index : m.index + m[0].length;
  if (cut < SHOW_CHARS - 140) {
    const space = head.lastIndexOf(' ');
    cut = space > SHOW_CHARS - 40 ? space : SHOW_CHARS;
  }
  const kept = head.slice(0, cut).trimEnd();
  return { text: /[.!?]["')\]]*$/.test(kept) ? kept : `${kept}...`, more: true };
}

/** A finished reply stays up long enough to read (and for as long as the mouse is on it), then fades. */
function armKeep() {
  clearTimeout(view.keepTimer);
  const r = view.reply;
  if (!r || !r.done || r.expired) return;
  const gone = () => {
    if (view.reply !== r) return;
    if (!balloonEl.hidden && balloonEl.matches(':hover')) {
      view.keepTimer = setTimeout(gone, 2000); // still being read
      return;
    }
    r.expired = true;
    if (view.mode === 'reply') fadeThen(() => view.reply === r && (view.reply = null));
    else {
      view.reply = null;
      render();
    }
  };
  view.keepTimer = setTimeout(gone, r.stopped ? STOPPED_MS : readMs(visible(forBalloon(r.raw)).text));
}

function fadeThen(done) {
  clearTimeout(view.fadeTimer);
  balloonEl.classList.add('fading');
  view.fadeTimer = setTimeout(() => {
    balloonEl.classList.remove('fading');
    done();
    render();
  }, 500);
}

function unfade() {
  clearTimeout(view.fadeTimer);
  balloonEl.classList.remove('fading');
}

/** A short line on its own (a greeting, an error, a line from main), for ms or as long as it takes to read. */
function note(text, kind = 'info', ms = 0) {
  unfade();
  clearTimeout(view.noteTimer);
  const wait = ms || readMs(text);
  const n = { text: String(text), kind, until: Date.now() + wait };
  view.note = n;
  view.noteTimer = setTimeout(() => {
    if (view.note !== n) return;
    if (view.mode === 'note') fadeThen(() => view.note === n && (view.note = null));
    else {
      view.note = null;
      render();
    }
  }, wait);
  render();
}

function render() {
  const now = Date.now();
  const ask = asks[0];
  const n = view.note && now < view.note.until ? view.note : null;
  const r = view.reply && !view.reply.expired ? view.reply : null;
  const full = r ? forBalloon(r.raw) : '';
  const hasReply = !!r && (!!full || !r.done);
  let mode = 'hidden';
  if (ask) mode = 'ask';
  else if (n) mode = 'note';
  else if (hasReply) mode = 'reply';
  view.mode = mode;

  let words = '';
  let dots = false;
  let more = false;
  if (mode === 'note') words = n.text;
  else if (mode === 'reply') {
    const v = visible(full);
    words = v.text;
    more = v.more;
    dots = !r.done && !more && (!full || r.thinking);
  }
  textNode.data = words;
  dotsEl.hidden = !dots;
  textEl.hidden = !words && !dots;
  toolEl.textContent = mode === 'reply' ? view.tool : '';
  moreEl.textContent = mode === 'reply' && more ? MORE_TEXT : '';
  if (mode === 'ask') renderAsk(ask);
  else if (askEl.firstChild) {
    askEl.replaceChildren();
    askEl.dataset.key = '';
  }
  const link = mode === 'reply' || mode === 'note'; // a click on his words opens the chat
  balloonEl.classList.toggle('link', link);
  balloonEl.title = link ? 'Click to open the chat' : '';
  balloonEl.classList.toggle('error', mode === 'note' && n.kind === 'error');
  const hide = mode === 'hidden';
  if (hide !== balloonEl.hidden) balloonEl.hidden = hide;
  if (hide) unfade();
  placeBalloon();
}

function renderAsk(ask) {
  const key = `${ask.id}:${asks.length}:${ask.answered ? 1 : 0}`;
  if (askEl.dataset.key === key) return;
  askEl.dataset.key = key;
  askEl.classList.toggle('sent', !!ask.answered);
  const lines = el('div', 'lines');
  for (const l of ask.lines || []) {
    const row = el('div', 'line');
    if (l.label) row.append(el('span', 'k', `${l.label}: `));
    row.append(el('span', 'v', l.value == null ? '' : String(l.value)));
    lines.append(row);
  }
  const choices = el('div', 'choices');
  const buttons = ask.buttons && ask.buttons.length ? ask.buttons : [{ id: 'yes', label: 'OK' }, { id: 'no', label: 'Cancel' }];
  for (const b of buttons) {
    const btn = el('button', 'choice');
    btn.type = 'button';
    btn.dataset.id = b.id;
    btn.append(el('span', 'label', b.label));
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      answer(ask, b.id);
    });
    choices.append(btn);
  }
  askEl.replaceChildren(el('div', 'q', ask.title || 'Allow this?'), lines, choices);
  if (asks.length > 1) askEl.append(el('div', 'more', `${asks.length - 1} more waiting`));
}

function answer(ask, buttonId) {
  if (ask.answered) return;
  ask.answered = true;
  render();
  quietly(() => api.answer(ask.id, buttonId)).then(() => removeAsk(ask.id));
}

function addAsk(ask) {
  if (!ask || !ask.id || asks.some((a) => a.id === ask.id)) return;
  asks.push({ ...ask });
  unfade();
  render();
  refresh();
}

function removeAsk(id) {
  const before = asks.length;
  asks = asks.filter((a) => a.id !== id);
  if (asks.length === before) return;
  render();
  refresh();
}

function syncAsks(list) {
  const known = new Map(asks.map((a) => [a.id, a]));
  asks = (list || []).filter((a) => a && a.id).map((a) => known.get(a.id) || { ...a });
  render();
  refresh();
}

/**
 * Above his head, tail down to him, the way the Office assistant spoke. Near the top of the screen his window's top
 * hangs above it and there is no room there: the balloon goes under him and his bar instead, tail up. Either way it
 * stays inside the part of the window that is on the screen, narrower when he stands at a side edge. Too tall for the
 * room (a long question): the details of a question scroll and its choices stay; words scroll from their start.
 */
function placeBalloon() {
  const b = balloonEl;
  if (b.hidden) return;
  const vis = visiblePart();
  const lines = askEl.querySelector('.lines');
  innerEl.style.maxHeight = '';
  if (lines) lines.style.maxHeight = '';
  const visW = vis.right - vis.left;
  b.style.maxWidth = visW < MAX_W + 8 ? `${Math.max(64, visW - 8)}px` : '';
  const headY = layout.y + SPRITE.headY;
  const aboveBottom = headY - 2 - TAIL; // its lower edge above him; the tail reaches down from here to his head
  const belowTop = layout.y + SPRITE.h + BAR_ROOM + TAIL; // its top edge under him and his bar; the tail reaches up
  const roomAbove = aboveBottom - vis.top - 4;
  const roomBelow = vis.bottom - belowTop - 4;
  const h = b.offsetHeight;
  const below = h > roomAbove && roomBelow > roomAbove;
  const room = Math.max(below ? roomBelow : roomAbove, 48);
  if (h > room) {
    if (lines) lines.style.maxHeight = `${Math.max(32, lines.offsetHeight - (h - room))}px`;
    else {
      innerEl.style.maxHeight = `${Math.max(30, innerEl.offsetHeight - (h - room))}px`;
      innerEl.scrollTop = 0;
    }
  }
  const bw = b.offsetWidth;
  const headX = layout.x + SPRITE.headX;
  const minLeft = vis.left + 4;
  const left = clamp(Math.round(headX - bw / 2), minLeft, Math.max(minLeft, vis.right - bw - 4));
  b.classList.toggle('below', below);
  b.style.left = `${left}px`;
  b.style.top = `${Math.round(below ? belowTop : aboveBottom - b.offsetHeight)}px`;
  b.style.setProperty('--tail', `${clamp(Math.round(headX - left - 1), 8, Math.max(8, bw - 24))}px`);
  view.cutTop = vis.top;
  view.below = below;
}

/**
 * The part of his window that is on the screen, in the window's own pixels (main keeps him and his bar on a screen;
 * the see-through rest may hang off an edge). All of it when that part would leave him out: a test window far off
 * the screens, where the numbers mean nothing.
 */
function visiblePart() {
  const all = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  const s = (window.clippyOverlay && window.clippyOverlay.screen) || window.screen;
  if (!s) return all;
  const x = window.screenX;
  const y = window.screenY;
  if (![x, y, s.availLeft, s.availTop, s.availWidth, s.availHeight].every(Number.isFinite)) return all;
  const v = {
    left: clamp(s.availLeft - x, 0, all.right),
    top: clamp(s.availTop - y, 0, all.bottom),
    right: clamp(s.availLeft + s.availWidth - x, 0, all.right),
    bottom: clamp(s.availTop + s.availHeight - y, 0, all.bottom),
  };
  if (layout.x < v.left - 1 || layout.x + SPRITE.w > v.right + 1) Object.assign(v, { left: all.left, right: all.right });
  if (layout.y < v.top - 1 || layout.y + SPRITE.h > v.bottom + 1) Object.assign(v, { top: all.top, bottom: all.bottom });
  return v;
}

// ------------------------------------------------------------------ pointer: click, drag, menu, click-through

let press = null;
let solid = null;
let barTimer = 0;
const alwaysBar = !!(window.matchMedia && window.matchMedia('(hover: none)').matches);

function hookPointer(target) {
  target.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    press = { x: e.screenX, y: e.screenY, id: e.pointerId, drag: false, moved: false };
    try {
      target.setPointerCapture(e.pointerId);
    } catch {
      /* not capturable: mouseup still comes while over him */
    }
    setSolid(true);
  });
  target.addEventListener('pointermove', (e) => {
    if (!press || e.pointerId !== press.id || press.moved) return;
    if (Math.hypot(e.screenX - press.x, e.screenY - press.y) <= DRAG_PX) return;
    press.moved = true;
    forgetClick(); // a drag is no half of a double-click
    press.drag = true;
    api.dragStart();
  });
  const release = (e, cancelled) => {
    if (!press || (e && e.pointerId !== press.id)) return;
    const p = press;
    press = null;
    if (p.drag) {
      api.dragEnd();
      setTimeout(placeBalloon, 60); // the window has moved: is there still room above him?
    } else if (!cancelled && !p.moved) onClick(e);
  };
  target.addEventListener('pointerup', (e) => release(e, false));
  target.addEventListener('pointercancel', (e) => release(e, true));
  target.addEventListener('lostpointercapture', (e) => release(e, true));
}

// A double-click on him opens the chat. One click only says so, once it is clear no second one is coming.
let lastClick = null;
let clickTimer = 0;

function onClick(e) {
  const at = { x: e ? e.screenX : 0, y: e ? e.screenY : 0, t: performance.now() };
  const prev = lastClick;
  forgetClick();
  if (prev && at.t - prev.t <= DBL_MS && Math.hypot(at.x - prev.x, at.y - prev.y) <= DBL_PX) {
    quietly(() => api.openChat());
    return;
  }
  lastClick = at;
  clickTimer = setTimeout(() => {
    if (lastClick !== at) return;
    lastClick = null;
    hint();
  }, DBL_MS);
}

function forgetClick() {
  clearTimeout(clickTimer);
  lastClick = null;
}

/** One click on him: what the clicks do, unless the balloon has something else to say. */
function hint() {
  if (asks.length || turn.busy) return;
  const n = view.note && Date.now() < view.note.until ? view.note : null;
  if (view.mode !== 'hidden' && !(view.mode === 'note' && n && (n.kind === 'greet' || n.kind === 'hint'))) return;
  note('Double-click me to chat. Right-click me for more.', 'hint', HINT_MS);
}

function isSolid(t) {
  if (!t || !t.closest) return false;
  return !!(t.closest('.agent') || (!balloonEl.hidden && t.closest('.balloon')) || t.closest('.bar.show'));
}

/** Over him, the balloon or the bar the window takes the mouse; anywhere else clicks go to what is under it. */
function setSolid(on) {
  if (solid === on) return;
  solid = on;
  api.clickThrough(!on);
}

function showBar(on) {
  clearTimeout(barTimer);
  if (on || alwaysBar) barEl.classList.add('show');
  else barTimer = setTimeout(() => barEl.classList.remove('show'), 700);
}

window.addEventListener(
  'mousemove',
  (e) => {
    if (press) return;
    const over = isSolid(e.target);
    setSolid(over);
    showBar(over);
  },
  { passive: true },
);
document.documentElement.addEventListener('mouseleave', () => {
  if (press) return;
  setSolid(false);
  showBar(false);
});
// A missed mouseleave must never leave the whole window catching clicks.
setInterval(() => {
  if (!solid || press) return;
  const hovered = document.querySelectorAll(':hover');
  if (!isSolid(hovered[hovered.length - 1])) {
    setSolid(false);
    showBar(false);
  }
}, 1000);
document.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (agent && agent._el.contains(e.target)) quietly(() => api.menu());
});
chatBtn.addEventListener('click', () => quietly(() => api.toggleChat()));
stopBtn.addEventListener('click', () => quietly(() => api.stop()));
balloonEl.addEventListener('click', () => {
  if (view.mode === 'reply' || view.mode === 'note') quietly(() => api.openChat());
});
window.addEventListener('resize', place);

// ------------------------------------------------------------------ what main tells him

function startTurn(ev) {
  Object.assign(turn, { id: ev.turn, busy: true, tool: '', toolId: '', used: false });
  clearTimeout(view.keepTimer);
  unfade();
  view.note = null;
  view.tool = '';
  view.reply = { turn: ev.turn, raw: '', done: false, ok: true, stopped: false, thinking: false, expired: false };
  render();
  refresh();
}

function addText(ev) {
  if (!ev.text) return;
  if (!view.reply || view.reply.turn !== ev.turn) startTurn(ev); // the start of this turn was missed
  const r = view.reply;
  r.raw += String(ev.text);
  r.thinking = false;
  if (!turn.tool) view.tool = ''; // the tool is over and the words go on
  render();
  refresh();
}

function toolStarted(ev) {
  if (!view.reply || view.reply.turn !== ev.turn) startTurn(ev);
  const kind = TOOL_KINDS.has(ev.kind) ? ev.kind : 'other';
  Object.assign(turn, { busy: true, tool: kind, toolId: ev.toolId || '', used: true });
  view.tool = ev.label || 'Working on it';
  act.once(ANIM[kind]);
  render();
  refresh();
}

function toolDone(ev) {
  if (ev.toolId && turn.toolId && ev.toolId !== turn.toolId) return;
  turn.tool = '';
  turn.toolId = '';
  refresh();
}

function turnDone(ev) {
  const used = turn.used;
  if ((!view.reply || view.reply.turn !== ev.turn) && ev.text) startTurn(ev);
  Object.assign(turn, { busy: false, tool: '', toolId: '' });
  view.tool = '';
  const r = view.reply;
  if (r && r.turn === ev.turn) {
    if (ev.text && forBalloon(ev.text).length > forBalloon(r.raw).length) r.raw = String(ev.text); // deltas were missed
    Object.assign(r, { done: true, ok: ev.ok !== false, stopped: !!ev.stopped, thinking: false });
  }
  if (ev.ok === false && !ev.stopped) {
    note(ev.error ? String(ev.error) : 'That did not work.', 'error');
    act.once(ANIM.error);
  } else if (ev.ok !== false && !ev.stopped && used) act.once(ANIM.done);
  armKeep();
  render();
  refresh();
}

function onEvent(ev) {
  if (!ev || typeof ev !== 'object') return;
  switch (ev.type) {
    case 'turn':
      startTurn(ev);
      break;
    case 'delta':
      addText(ev);
      break;
    case 'thinking':
      if (view.reply && view.reply.turn === ev.turn) {
        view.reply.thinking = !!ev.on;
        render();
        refresh();
      }
      break;
    case 'tool':
      toolStarted(ev);
      break;
    case 'tool-done':
      toolDone(ev);
      break;
    case 'done':
      turnDone(ev);
      break;
    case 'ask':
      addAsk(ev.ask);
      break;
    case 'asked':
      removeAsk(ev.id);
      break;
    case 'settings':
      if (ev.settings && typeof ev.settings === 'object') settings = ev.settings;
      break;
    case 'state':
      onState(ev.state);
      break;
    case 'note':
      // A line from main, in the balloon for a moment (a question still comes first).
      if (ev.text) note(String(ev.text).slice(0, 240));
      break;
    default:
      break; // 'break', 'status': nothing to show here
  }
}

function onState(st) {
  if (!st || typeof st !== 'object') return;
  if (st.settings && typeof st.settings === 'object') settings = st.settings;
  if (Array.isArray(st.pending)) syncAsks(st.pending);
}

const guard = (name, fn) => (x) => {
  try {
    fn(x);
  } catch (err) {
    console.error(`clippy: ${name} failed`, err);
  }
};

// Subscribe first, before anything can be missed.
api.on(guard('event', onEvent));

// ------------------------------------------------------------------ start

function greet() {
  if (asks.length || turn.busy) return;
  const keys = String((settings.hotkeys && settings.hotkeys.chat) || '').replace(/CommandOrControl|CmdOrCtrl|Control/g, 'Ctrl');
  note(`Hi, I'm Clippy. Double-click me${keys ? ` or press ${keys}` : ''} to chat. Right-click me for more.`, 'greet', NOTE_MS);
  act.once(ANIM.greet);
}

async function start() {
  const state = quietly(() => api.state());
  try {
    await loadAgent();
  } catch (err) {
    console.error('clippy: the character could not be loaded', err);
  }
  const st = await Promise.race([state, sleep(1500).then(() => null)]);
  if (st) {
    onState(st);
    if (st.brain && st.brain.busy && !view.reply) turn.busy = true;
  }
  greet();
  refresh();
  window.clippyOverlay.ready = true;
}

const rect = (e) => {
  const r = e.getBoundingClientRect();
  return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
};

// What the test script reads (nothing private: no text that is not already on screen).
window.clippyOverlay = {
  ready: false,
  // Tests only: a made-up screen ({ availLeft, availTop, availWidth, availHeight }) for a window that has to stay far
  // off the real ones. Null: the real screen.
  screen: null,
  snapshot() {
    return {
      ready: this.ready,
      agent: !!agent,
      animation: agent ? agent._animator.currentAnimationName || '' : '',
      frame: agent ? agent._animator._currentFrameIndex : -1,
      played: act.played.slice(),
      plays: act.count,
      oneShot: act.oneShot,
      mood: act.mood,
      kind: act.kind,
      balloon: {
        hidden: balloonEl.hidden,
        mode: view.mode,
        below: !!view.below,
        fading: balloonEl.classList.contains('fading'),
        text: textNode.data,
        dots: !dotsEl.hidden && !textEl.hidden,
        tool: toolEl.textContent,
        more: moreEl.textContent,
        ask: askEl.innerText,
        rect: rect(balloonEl),
      },
      // Where he stands (his element is display:none during empty frames, so not its bounding box).
      clippy: agent ? { x: parseInt(agent._el.style.left, 10), y: parseInt(agent._el.style.top, 10), w: parseInt(agent._el.style.width, 10), h: parseInt(agent._el.style.height, 10), drawn: agent._el.style.display !== 'none' } : null,
      bar: { shown: barEl.classList.contains('show'), rect: rect(barEl), buttons: [...barEl.querySelectorAll('button')].filter((b) => !b.hidden).map((b) => b.textContent) },
      solid,
      asks: asks.map((a) => a.id),
      busy: turn.busy,
      tool: turn.tool,
    };
  },
  /** Tests only: the pure pieces, so a script can check how a long reply is cut. */
  forBalloon,
  visible,
};

setSolid(false); // start see-through: clicks go to what is under him
showBar(false);
place();
start();
