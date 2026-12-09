// The shell's pure helpers, in plain Node (no Electron, no windows, no network):
//   node --test test/shell.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const shell = require('../main.js');
const chat = require('../ui/chat.js');
const dialog = require('../ui/settings.js');

const UI = path.join(__dirname, '..', 'ui');

test('main.js does nothing on its own in plain Node', () => {
  assert.equal(typeof shell.uiFile, 'function');
  assert.equal(typeof shell.History, 'function');
});

test('uiFile serves files under ui only', () => {
  assert.equal(shell.uiFile('clippy://ui/chat.html', UI), path.join(UI, 'chat.html'));
  assert.equal(shell.uiFile('clippy://ui/vendor/clippyjs/agent.mjs', UI), path.join(UI, 'vendor', 'clippyjs', 'agent.mjs'));
  assert.equal(shell.uiFile('clippy://ui/chat.html?x=1#y', UI), path.join(UI, 'chat.html'));
  assert.equal(shell.uiFile('clippy://ui/some%20file.js', UI), path.join(UI, 'some file.js'));
  assert.equal(shell.uiFile('clippy://ui/icon.css', UI), path.join(UI, 'icon.css'));
  // "..": the URL parser folds it before we see it, so it can only land inside ui.
  assert.equal(shell.uiFile('clippy://ui/../main.js', UI), path.join(UI, 'main.js'));
  assert.equal(shell.uiFile('clippy://ui/%2e%2e/main.js', UI), path.join(UI, 'main.js'));
  // Escaped slashes and backslashes are decoded after parsing: these would climb out, so they are refused.
  assert.equal(shell.uiFile('clippy://ui/..%2fmain.js', UI), null);
  assert.equal(shell.uiFile('clippy://ui/..%5cmain.js', UI), null);
  assert.equal(shell.uiFile('clippy://ui/vendor/..%2f..%2f..%2fREADME.md', UI), null);
  assert.equal(shell.uiFile('clippy://ui/C:%5cWindows%5cwin.ini', UI), null);
  assert.equal(shell.uiFile('clippy://ui/chat.html%3a%3a$DATA', UI), null);
  assert.equal(shell.uiFile('clippy://ui/a%00.html', UI), null);
  assert.equal(shell.uiFile('clippy://ui/%E0%A4%A', UI), null);
  assert.equal(shell.uiFile('clippy://ui/', UI), null);
  assert.equal(shell.uiFile('clippy://other/chat.html', UI), null);
  assert.equal(shell.uiFile('file:///C:/Windows/win.ini', UI), null);
  assert.equal(shell.uiFile('not a url', UI), null);
});

test('isOurPage knows our pages and nothing else', () => {
  assert.equal(shell.isOurPage('clippy://ui/overlay.html'), true);
  assert.equal(shell.isOurPage('clippy://ui'), true);
  assert.equal(shell.isOurPage('clippy://evil/overlay.html'), false);
  assert.equal(shell.isOurPage('https://ui/overlay.html'), false);
  assert.equal(shell.isOurPage('file:///C:/x/ui/overlay.html'), false);
  assert.equal(shell.isOurPage(''), false);
  assert.equal(shell.isOurPage(undefined), false);
});

test('mimeFor gives module scripts a JavaScript type', () => {
  assert.match(shell.mimeFor('x/agent.mjs'), /^text\/javascript/);
  assert.match(shell.mimeFor('overlay.js'), /^text\/javascript/);
  assert.match(shell.mimeFor('chat.HTML'), /^text\/html/);
  assert.match(shell.mimeFor('icon.css'), /^text\/css/);
  assert.equal(shell.mimeFor('clippy.png'), 'image/png');
  assert.equal(shell.mimeFor('weird.bin'), 'application/octet-stream');
});

test('iconCss: the title bar icon comes from what setup built, or there is none', () => {
  const url = `data:image/png;base64,${Buffer.from('not really a picture, only bytes').toString('base64')}`;
  assert.equal(shell.iconCss(`${url}\n`), `:root { --clippy-icon: url("${url}"); }\n`);
  // Anything that is not one PNG data URL gives a sheet with no icon (and never text that could close the rule).
  for (const bad of ['', null, undefined, 'data:image/svg+xml;base64,AAAA', `${url}"); } body { display: none`, 'https://example.com/x.png', 'data:image/png;base64,']) {
    const css = shell.iconCss(bad);
    assert.ok(!css.includes('--clippy-icon'), String(bad));
    assert.match(css, /^\/\*[^*]*\*\/\n$/);
  }
});

test('missingFiles and the setup hint: a fresh copy says how to get the artwork', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clippy-art-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const there = path.join(dir, 'a.txt');
  fs.writeFileSync(there, 'x');
  assert.deepEqual(shell.missingFiles([there, path.join(dir, 'b.txt'), dir]), [path.join(dir, 'b.txt'), dir]);
  assert.deepEqual(shell.missingFiles([]), []);
  assert.match(shell.SETUP_HINT, /node tools\\setup\.js/);
  // What the app cannot start without: the character (three files of the clippyjs package) and the icon.
  const root = path.join(__dirname, '..');
  assert.deepEqual(
    shell.ARTWORK.map((f) => path.relative(root, f).replace(/\\/g, '/')),
    ['ui/vendor/clippyjs/index.mjs', 'ui/vendor/clippyjs/agents/clippy/agent.mjs', 'ui/vendor/clippyjs/agents/clippy/map.mjs', 'assets/clippy.ico'],
  );
});

test('clampToArea keeps a window wholly inside the work area', () => {
  const area = { x: 0, y: 0, width: 2560, height: 1392 };
  const size = { width: 360, height: 430 };
  assert.deepEqual(shell.clampToArea({ x: 100, y: 200 }, size, area), { x: 100, y: 200 });
  assert.deepEqual(shell.clampToArea({ x: -500, y: -50 }, size, area), { x: 0, y: 0 });
  assert.deepEqual(shell.clampToArea({ x: 9000, y: 9000 }, size, area), { x: 2200, y: 962 });
  assert.deepEqual(shell.clampToArea({ x: 10.6, y: 20.2 }, size, area), { x: 11, y: 20 });
  assert.deepEqual(shell.clampToArea({ x: NaN, y: undefined }, size, area), { x: 0, y: 0 });
  // A second monitor to the left, with negative coordinates.
  const left = { x: -1920, y: 0, width: 1920, height: 1040 };
  assert.deepEqual(shell.clampToArea({ x: -100, y: 900 }, size, left), { x: -360, y: 610 });
  // A window bigger than the area sits at its top left.
  assert.deepEqual(shell.clampToArea({ x: 50, y: 50 }, { width: 900, height: 900 }, { x: 0, y: 0, width: 800, height: 600 }), { x: 0, y: 0 });
});

test('clippyStart is the lower right, him just above the taskbar', () => {
  const area = { x: 0, y: 0, width: 2560, height: 1392 };
  const at = shell.clippyStart(shell.CLIPPY_SIZE, shell.CLIPPY_KEEP, area);
  assert.deepEqual(at, { x: 2188, y: 962 });
  const him = shell.keepRect(at, shell.CLIPPY_KEEP);
  assert.equal(him.y + him.height, area.height - 5, 'his bar ends 5 px above the taskbar');
  assert.ok(at.y + shell.CLIPPY_SIZE.height > area.height, 'the room under him hangs below the screen');
});

test('clampKeep: only he and his bar stay on the screen, so he reaches every corner', () => {
  const area = { x: 0, y: 0, width: 2560, height: 1392 };
  const keep = shell.CLIPPY_KEEP;
  const corner = (pos) => shell.keepRect(shell.clampKeep(pos, keep, area), keep);
  // Dragged far past the top right: he stands in the corner itself; his window hangs above and to the right.
  const tr = shell.clampKeep({ x: 9000, y: -9000 }, keep, area);
  assert.deepEqual(tr, { x: 2560 - keep.width - keep.x, y: -keep.y });
  assert.deepEqual(corner({ x: 9000, y: -9000 }), { x: 2560 - keep.width, y: 0, width: keep.width, height: keep.height });
  // The other three corners.
  assert.deepEqual(corner({ x: -9000, y: -9000 }), { x: 0, y: 0, width: keep.width, height: keep.height });
  assert.deepEqual(corner({ x: -9000, y: 9000 }), { x: 0, y: 1392 - keep.height, width: keep.width, height: keep.height });
  assert.deepEqual(corner({ x: 9000, y: 9000 }), { x: 2560 - keep.width, y: 1392 - keep.height, width: keep.width, height: keep.height });
  // Inside: left alone (rounded).
  assert.deepEqual(shell.clampKeep({ x: 100, y: 200 }, keep, area), { x: 100, y: 200 });
  assert.deepEqual(shell.clampKeep({ x: 10.6, y: 20.2 }, keep, area), { x: 11, y: 20 });
  // No numbers: the area's top left for him.
  assert.deepEqual(corner({ x: NaN, y: undefined }), { x: 0, y: 0, width: keep.width, height: keep.height });
  assert.deepEqual(corner(null), { x: 0, y: 0, width: keep.width, height: keep.height });
  // A second monitor to the left, with negative coordinates: he stays on it.
  const left = { x: -1920, y: 0, width: 1920, height: 1040 };
  assert.deepEqual(shell.keepRect(shell.clampKeep({ x: -100, y: 900 }, keep, left), keep), { x: -keep.width, y: 1040 - keep.height, width: keep.width, height: keep.height });
});

test("main's window layout matches ui/overlay.js (where he is drawn, and his bar under him)", () => {
  const src = fs.readFileSync(path.join(UI, 'overlay.js'), 'utf8');
  const num = (re, what) => {
    const m = src.match(re);
    assert.ok(m, `overlay.js has no ${what}`);
    return Number(m[1]);
  };
  const spriteW = num(/const SPRITE = \{ w: (\d+),/, 'SPRITE.w');
  const spriteH = num(/const SPRITE = \{ w: \d+, h: (\d+),/, 'SPRITE.h');
  const barRoom = num(/const BAR_ROOM = (\d+);/, 'BAR_ROOM');
  const above = num(/const DESK_ABOVE = (\d+);/, 'DESK_ABOVE');
  const maxW = num(/const MAX_W = (\d+);/, 'MAX_W');
  const css = fs.readFileSync(path.join(UI, 'overlay.css'), 'utf8');
  const barH = Number((css.match(/\.bar button \{[^}]*?height: (\d+)px/) || [])[1]);
  assert.ok(barH > 0, 'overlay.css has no bar button height');
  assert.equal(Number((css.match(/\.balloon \{[^}]*?max-width: (\d+)px/) || [])[1]), maxW, 'the balloon is as wide in the style sheet as in the script');
  const { CLIPPY_SIZE: size, CLIPPY_KEEP: keep } = shell;
  assert.equal(keep.x, Math.round((size.width - spriteW) / 2), 'he stands in the middle of his window');
  assert.equal(keep.y, above, 'he stands DESK_ABOVE down from the top of his window');
  assert.equal(keep.width, spriteW);
  assert.ok(keep.height >= spriteH + 4 + barH && keep.height <= spriteH + barRoom, `keep.height ${keep.height} must hold him and his bar`);
  assert.ok(size.height - (keep.y + spriteH + barRoom) >= 250, 'room under him for a balloon');
  assert.ok(size.width >= maxW + 8, 'his window is wide enough for the balloon');
});

test('besideAnchor puts the chat to the left of Clippy, or to his right at the left edge', () => {
  const area = { x: 0, y: 0, width: 2560, height: 1392 };
  const size = { width: 440, height: 600 };
  const right = shell.besideAnchor({ x: 2188, y: 962, width: 360, height: 430 }, size, area);
  assert.deepEqual(right, { x: 1740, y: 792, width: 440, height: 600 });
  const left = shell.besideAnchor({ x: 20, y: 962, width: 360, height: 430 }, size, area);
  assert.deepEqual(left, { x: 388, y: 792, width: 440, height: 600 });
  // Clippy near the top: the chat still fits on screen.
  const top = shell.besideAnchor({ x: 1200, y: 0, width: 360, height: 430 }, size, area);
  assert.equal(top.y, 0);
});

test('centerIn centres a dialog in an area', () => {
  assert.deepEqual(shell.centerIn({ width: 420, height: 480 }, { x: 0, y: 0, width: 2560, height: 1392 }), { x: 1070, y: 456, width: 420, height: 480 });
});

test('a clicked link is shown as the browser will get it, and only a web address counts', () => {
  assert.equal(shell.webAddress('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(shell.webAddress('HTTP://Example.COM/a b'), 'http://example.com/a%20b');
  // A look-alike letter in the host (this "a" is Cyrillic) shows up as what it really is.
  assert.match(shell.webAddress('https://ex\u0430mple.com/'), /^https:\/\/xn--[a-z0-9-]+\.com\/$/);
  for (const bad of ['javascript:alert(1)', 'file:///C:/x', 'ms-settings:privacy', 'https://', 'not a link', '', null, undefined]) assert.equal(shell.webAddress(bad), '', String(bad));
  // A short address is shown whole. A very long one shows its start and says how much more there is.
  assert.equal(shell.shownAddress('https://example.com/'), 'https://example.com/');
  const long = `https://example.com/?q=${'x'.repeat(2000)}`;
  const shown = shell.shownAddress(long);
  assert.ok(shown.startsWith(long.slice(0, 1200)));
  assert.ok(shown.endsWith(`(and ${long.length - 1200} more characters)`));
});

test('restoreBounds keeps saved chat bounds only while they are on a screen', () => {
  const areas = [{ x: 0, y: 0, width: 2560, height: 1392 }];
  const min = { width: 360, height: 420 };
  assert.deepEqual(shell.restoreBounds({ x: 100, y: 100, width: 500, height: 700 }, areas, min), { x: 100, y: 100, width: 500, height: 700 });
  assert.equal(shell.restoreBounds({ x: -3000, y: 100, width: 500, height: 700 }, areas, min), null); // that monitor is gone
  assert.equal(shell.restoreBounds(null, areas, min), null);
  assert.equal(shell.restoreBounds({ x: 1, y: 1 }, areas, min), null);
  // Half off the right edge: moved back in. Too small: grown to the minimum.
  assert.deepEqual(shell.restoreBounds({ x: 2400, y: 100, width: 300, height: 200 }, areas, min), { x: 2200, y: 100, width: 360, height: 420 });
});

test('History folds a turn with a tool call in the middle', () => {
  const h = new shell.History();
  h.apply({ type: 'turn', turn: 't1', text: 'what is in the folder' });
  h.apply({ type: 'delta', turn: 't1', text: 'Let me ' });
  h.apply({ type: 'delta', turn: 't1', text: 'look.' });
  h.apply({ type: 'break', turn: 't1' });
  h.apply({ type: 'tool', turn: 't1', toolId: 'a', name: 'Glob', label: 'Looking for files', kind: 'file' });
  let list = h.list();
  assert.equal(list[2].done, false);
  h.apply({ type: 'tool-done', turn: 't1', toolId: 'a', ok: true });
  h.apply({ type: 'delta', turn: 't1', text: 'Two files.' });
  list = h.list();
  assert.equal(list[3].open, true); // still streaming
  h.apply({ type: 'done', turn: 't1', ok: true, text: 'Let me look.Two files.' });
  list = h.list();
  assert.deepEqual(
    list.map((e) => [e.who, e.text]),
    [
      ['you', 'what is in the folder'],
      ['clippy', 'Let me look.'],
      ['activity', 'Looking for files'],
      ['clippy', 'Two files.'],
    ],
  );
  assert.equal(list[2].done, true);
  assert.equal(list[2].failed, false);
  assert.ok(list.every((e) => !e.open));
  assert.ok(list.every((e) => typeof e.at === 'number'));
});

test('History uses the done text when nothing streamed, and records errors and stops', () => {
  const h = new shell.History();
  h.apply({ type: 'turn', turn: 't1', text: 'hi' });
  h.apply({ type: 'done', turn: 't1', ok: true, text: 'Hello.' });
  h.apply({ type: 'turn', turn: 't2', text: 'do it' });
  h.apply({ type: 'tool', turn: 't2', toolId: 'b', label: 'Running a PowerShell command', kind: 'shell' });
  h.apply({ type: 'tool-done', turn: 't2', toolId: 'b', ok: false });
  h.apply({ type: 'done', turn: 't2', ok: false, error: 'Claude Code is not signed in.' });
  h.apply({ type: 'turn', turn: 't3', text: 'wait' });
  h.apply({ type: 'delta', turn: 't3', text: 'Sure' });
  h.apply({ type: 'done', turn: 't3', ok: false, stopped: true, text: 'Sure' });
  const list = h.list();
  assert.deepEqual(
    list.map((e) => [e.who, e.text]),
    [
      ['you', 'hi'],
      ['clippy', 'Hello.'],
      ['you', 'do it'],
      ['activity', 'Running a PowerShell command'],
      ['error', 'Claude Code is not signed in.'],
      ['you', 'wait'],
      ['clippy', 'Sure'],
      ['activity', 'Stopped.'],
    ],
  );
  assert.equal(list[3].failed, true);
});

test('History: "not approved" is not "did not work"', () => {
  const h = new shell.History();
  h.apply({ type: 'turn', turn: 't1', text: 'tidy up' });
  h.apply({ type: 'tool', turn: 't1', toolId: 'a', label: 'Writing a file', kind: 'file' });
  h.apply({ type: 'tool-done', turn: 't1', toolId: 'a', ok: false, declined: true });
  h.apply({ type: 'tool', turn: 't1', toolId: 'b', label: 'Running a PowerShell command', kind: 'shell' });
  h.apply({ type: 'tool-done', turn: 't1', toolId: 'b', ok: false });
  const [, said, broke] = h.list();
  assert.equal(said.failed, false);
  assert.equal(said.declined, true);
  assert.equal(broke.failed, true);
  assert.ok(!broke.declined);
});

test('History keeps the last 200 entries and forgets everything on clear', () => {
  const h = new shell.History(200);
  for (let i = 0; i < 250; i++) h.apply({ type: 'turn', turn: `t${i}`, text: `n${i}` });
  const list = h.list();
  assert.equal(list.length, 200);
  assert.equal(list[0].text, 'n50');
  assert.equal(list[199].text, 'n249');
  h.add({ who: 'activity', text: 'a line from main', kind: 'note', done: true });
  assert.equal(h.list().pop().text, 'a line from main');
  h.clear();
  assert.equal(h.list().length, 0);
  assert.equal(h.apply({ type: 'nonsense' }), null);
  assert.equal(h.apply(null), null);
});

test('cleanPatch: what a window may change, and what it may not', () => {
  // The model, the effort, the hotkey, starting with Windows and hiding him: yes.
  assert.deepEqual(shell.cleanPatch({ claudeModel: 'claude-haiku-5-5', effort: 'low', startWithWindows: true, hidden: true }), { claudeModel: 'claude-haiku-5-5', effort: 'low', startWithWindows: true, hidden: true });
  // Where the windows sit, the permission mode, the MCP choice and anything unknown: no.
  assert.deepEqual(shell.cleanPatch({ effort: 'high', position: { x: 1, y: 2 }, chatBounds: {}, permissionMode: 'plan', mcpServers: 'claude-code', version: 9, junk: 1 }), { effort: 'high' });
  // The work folder: a page may only clear it. A new folder comes from the dialog main opens itself.
  assert.deepEqual(shell.cleanPatch({ workFolder: 'C:\\Windows\\System32' }), {});
  assert.deepEqual(shell.cleanPatch({ workFolder: '' }), { workFolder: '' });
  assert.deepEqual(shell.cleanPatch({ workFolder: null }), {});
  // The one hotkey, and only when it looks like one.
  assert.deepEqual(shell.cleanPatch({ hotkeys: { chat: 'Control+Alt+T', talk: 'Control+Alt+Space' } }), { hotkeys: { chat: 'Control+Alt+T' } });
  assert.deepEqual(shell.cleanPatch({ hotkeys: { chat: 'rm -rf' } }), { hotkeys: {} });
  assert.deepEqual(shell.cleanPatch({ hotkeys: { chat: '' } }), { hotkeys: { chat: '' } });
  assert.deepEqual(shell.cleanPatch({ hotkeys: 'x' }), { hotkeys: {} });
  assert.deepEqual(shell.cleanPatch(null), {});
  assert.deepEqual(shell.cleanPatch([1, 2]), {});
  assert.deepEqual(shell.cleanPatch({ effort: 'x'.repeat(5000) }), {}, 'a huge patch is junk');
  assert.deepEqual(shell.SETTABLE, ['claudeModel', 'effort', 'hotkeys', 'startWithWindows', 'hidden']);
});

test('validAccelerator accepts Electron accelerators only', () => {
  for (const ok of ['Control+Alt+Space', 'Control+Shift+F12', 'Alt+`', 'Control+Alt+=', 'Super+num5', 'F9']) assert.equal(shell.validAccelerator(ok), true, ok);
  for (const bad of ['', 'Control++', 'Control+Alt Space', 'x'.repeat(80), 42, null]) assert.equal(shell.validAccelerator(bad), false, String(bad));
});

test('validAccelerator: a global hotkey needs Ctrl, Alt or the Windows key, unless it is a function key', () => {
  // A bare key or Shift+key would take that key from every other program: never registered.
  for (const bad of ['A', 'Space', 'Enter', 'Shift+A', 'Shift+Space', 'shift+1', 'Control', 'Control+Alt', 'Alt+Shift', 'F25']) assert.equal(shell.validAccelerator(bad), false, bad);
  for (const ok of ['Alt+A', 'Control+Shift+A', 'Super+Space', 'CommandOrControl+K', 'F1', 'F24', 'Shift+F5']) assert.equal(shell.validAccelerator(ok), true, ok);
  assert.deepEqual(shell.cleanPatch({ hotkeys: { chat: 'Shift+Space' } }), { hotkeys: {} });
});

test('logLine stamps local time and keeps one line', () => {
  const line = shell.logLine(new Date(2026, 0, 5, 3, 4, 5), 'turn t1 ok\r\n  1200 ms');
  assert.equal(line, '2026-01-05 03:04:05 turn t1 ok 1200 ms\n');
});

test('accelLabel shows Ctrl the way Windows writes it', () => {
  assert.equal(shell.accelLabel('Control+Alt+C'), 'Ctrl+Alt+C');
  assert.equal(chat.accelLabel('CommandOrControl+C'), 'Ctrl+C');
  assert.equal(dialog.accelLabel(''), '');
});

test('splitFences separates text from fenced blocks, even half-streamed', () => {
  assert.deepEqual(chat.splitFences('Here you go.\n```js\nconst a = 1;\n```\nDone.'), [
    { code: false, text: 'Here you go.' },
    { code: true, lang: 'js', text: 'const a = 1;' },
    { code: false, text: 'Done.' },
  ]);
  assert.deepEqual(chat.splitFences('Listing:\n```\nnotes.txt'), [
    { code: false, text: 'Listing:' },
    { code: true, lang: '', text: 'notes.txt', open: true },
  ]);
  assert.deepEqual(chat.splitFences('No code here.'), [{ code: false, text: 'No code here.' }]);
  assert.deepEqual(chat.splitFences(''), []);
  assert.deepEqual(chat.splitFences(null), []);
});

test('linkParts finds web links and leaves sentence punctuation out', () => {
  assert.deepEqual(chat.linkParts('See https://example.com/a?b=1. Then stop.'), [
    { text: 'See ' },
    { url: 'https://example.com/a?b=1', text: 'https://example.com/a?b=1' },
    { text: '. Then stop.' },
  ]);
  assert.deepEqual(chat.linkParts('(https://en.wikipedia.org/wiki/Clippy_(software))'), [
    { text: '(' },
    { url: 'https://en.wikipedia.org/wiki/Clippy_(software)', text: 'https://en.wikipedia.org/wiki/Clippy_(software)' },
    { text: ')' },
  ]);
  assert.deepEqual(chat.linkParts('Open [the page](https://example.com/x) now'), [
    { text: 'Open ' },
    { url: 'https://example.com/x', text: 'the page' },
    { text: ' now' },
  ]);
  // Not links: other schemes, and an address with nothing after the slashes.
  assert.deepEqual(chat.linkParts('javascript:alert(1) file:///C:/x https://'), [{ text: 'javascript:alert(1) file:///C:/x https://' }]);
});

test('statusText puts what needs an answer first', () => {
  assert.equal(chat.statusText({}), 'Ready');
  assert.equal(chat.statusText(), 'Ready');
  assert.equal(chat.statusText({ busy: true }), 'Thinking');
  assert.equal(chat.statusText({ busy: true, tool: 'Reading a file' }), 'Working: Reading a file');
  assert.equal(chat.statusText({ busy: true, tool: 'Reading a file', pending: 1 }), 'Waiting for your OK');
});

test('modelLabel names the model and its effort', () => {
  const models = { claude: [{ id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' }] };
  assert.equal(chat.modelLabel({ claudeModel: 'claude-sonnet-5-5', effort: 'medium' }, models), 'Claude Sonnet 5.5 (medium)');
  // A model id put in settings.json by hand has no label: the id itself.
  assert.equal(chat.modelLabel({ claudeModel: 'sonnet', effort: 'high' }, models), 'sonnet (high)');
  assert.equal(chat.modelLabel({ claudeModel: 'sonnet', effort: 'high' }, null), 'sonnet (high)');
  assert.equal(chat.modelLabel(null, models), '');
});

test('folderLabel shortens a long work folder to its last two parts', () => {
  assert.equal(chat.folderLabel('D:\\projects\\site'), 'D:\\projects\\site');
  assert.equal(chat.folderLabel('D:\\code\\clients\\acme\\site\\'), '...\\acme\\site');
  assert.equal(chat.folderLabel('/home/someone/work/site'), '...\\work\\site');
  assert.equal(chat.folderLabel('D:\\'), 'D:');
  assert.equal(chat.folderLabel(''), '');
  assert.equal(chat.folderLabel(null), '');
});

test('keyToAccel turns a key press into an Electron accelerator', () => {
  const press = (code, mods = {}) => dialog.keyToAccel({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });
  assert.equal(press('Space', { ctrlKey: true, altKey: true }), 'Control+Alt+Space');
  assert.equal(press('KeyC', { ctrlKey: true, altKey: true }), 'Control+Alt+C');
  assert.equal(press('Digit5', { altKey: true, shiftKey: true }), 'Alt+Shift+5');
  assert.equal(press('F9'), 'F9');
  assert.equal(press('ArrowUp', { metaKey: true }), 'Super+Up');
  assert.equal(press('KeyA'), null); // would just type
  assert.equal(press('KeyA', { shiftKey: true }), null);
  assert.equal(press('ControlLeft', { ctrlKey: true }), null); // only a modifier so far
  assert.equal(press('IntlRo', { ctrlKey: true }), null);
  for (const code of ['Space', 'KeyC', 'Digit5', 'F9', 'ArrowUp', 'Backquote', 'Numpad3']) {
    const acc = press(code, { ctrlKey: true, altKey: true });
    assert.equal(shell.validAccelerator(acc), true, acc);
  }
});
