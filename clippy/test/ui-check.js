// The off-screen check of every window, driven the way a person would use them, with the stub brain (no Claude Code,
// nothing sent anywhere). From the clippy folder, in a Command Prompt:
//
//   set CLIPPY_TEST=1
//   set CLIPPY_STUBS=1
//   set CLIPPY_SCRIPT=test\ui-check.js
//   set ELECTRON_RUN_AS_NODE=
//   ..\xp\node_modules\electron\dist\electron.exe .
//
// The windows stay off-screen at x=-6000 and never take the keyboard. Screenshots go to data-test\shots. Every check
// prints a line; the exit code is 1 when one fails.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DATA = path.join(__dirname, '..', 'data-test');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async function uiCheck({ windows, brain, approvals, settings, shot }) {
  if (process.env.CLIPPY_TEST !== '1' || process.env.CLIPPY_STUBS !== '1') throw new Error('ui-check needs CLIPPY_TEST=1 and CLIPPY_STUBS=1');
  const { session } = require('electron');

  const results = [];
  const check = (ok, what, detail) => {
    results.push({ ok: !!ok, what });
    process.stdout.write(`${ok ? 'ok  ' : 'FAIL'} ${what}${!ok && detail !== undefined ? `: ${JSON.stringify(detail)}` : ''}\n`);
  };
  const js = (win, code) => win.webContents.executeJavaScript(code, true);
  const until = async (fn, what, ms = 10_000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await sleep(40);
    }
  };
  const dones = [];
  brain.on('event', (ev) => ev.type === 'done' && dones.push(ev));
  const turnDone = (n) => until(() => dones[n - 1], `turn ${n} to end`, 20_000);
  // What is on screen in each window, as words, must not name a part that was taken out.
  const GONE = /\b(voice|talk|listening|hands-free|microphone|speak|web page|web link|chrome)\b/i;

  // Start from a known state: default settings, an empty picked folder.
  settings.set({ claudeModel: 'claude-sonnet-5-5', effort: 'medium', workFolder: '', hidden: false, hotkeys: { chat: 'Control+Alt+C' }, startWithWindows: false });
  const pick = path.join(DATA, 'pick-me');
  fs.mkdirSync(pick, { recursive: true });

  // ---------------------------------------------------------------- Clippy himself
  const clippy = windows.clippy;
  const overlay = () => js(clippy, 'window.clippyOverlay.snapshot()');
  await until(() => js(clippy, '!!(window.clippyOverlay && window.clippyOverlay.ready)'), 'Clippy to be ready');
  let o = await overlay();
  check(o.agent && o.clippy && o.clippy.w === 124 && o.clippy.h === 93, 'the character is loaded and drawn at his size', o.clippy);
  check(o.balloon.mode === 'note' && /^Hi, I'm Clippy\. Double-click me or press Ctrl\+Alt\+C to chat\. Right-click me for more\.$/.test(o.balloon.text), 'he greets without a name and says how to chat', o.balloon.text);
  check(o.played.includes('Greeting'), 'he plays his greeting', o.played);
  check(JSON.stringify(o.bar.buttons) === '["Chat"]', 'the bar under him has Chat only', o.bar.buttons);
  const overlayIds = await js(clippy, "[...document.querySelectorAll('[id]')].map((e) => e.id)");
  check(JSON.stringify(overlayIds) === JSON.stringify(['balloon', 'b-inner', 'b-text', 'b-tool', 'b-more', 'b-ask', 'bar', 'chat', 'stop']), 'his page has the balloon and the bar and nothing else', overlayIds);
  const [w, h] = clippy.getSize();
  const [x] = clippy.getPosition();
  check(w === 360 && h === 730 && x === -6000 && !clippy.isFocused(), 'his window is off-screen and not focused', { w, h, x });
  // His greeting starts with empty frames. Count the pixels in his rectangle that differ from its corner, and wait
  // until there is a picture of him before taking ours.
  const inked = async () => {
    const at = (await overlay()).clippy;
    const bitmap = (await clippy.webContents.capturePage({ x: at.x, y: at.y, width: at.w, height: at.h })).toBitmap();
    let n = 0;
    for (let i = 4; i + 3 < bitmap.length; i += 4) {
      const far = Math.abs(bitmap[i] - bitmap[0]) + Math.abs(bitmap[i + 1] - bitmap[1]) + Math.abs(bitmap[i + 2] - bitmap[2]) + Math.abs(bitmap[i + 3] - bitmap[3]);
      if (far > 60) n++;
    }
    return n;
  };
  let ink = 0;
  await until(async () => (ink = await inked()) > 1000, 'Clippy to be drawn');
  check(ink > 1000, 'he is drawn on the page', ink);
  await shot(clippy, '1-clippy-greeting');

  const clickClippy = (times) =>
    js(
      clippy,
      `(() => {
        const el = document.querySelector('.agent');
        const at = { bubbles: true, cancelable: true, pointerId: 7, button: 0, screenX: 500, screenY: 500, clientX: 180, clientY: 350, pointerType: 'mouse', isPrimary: true };
        for (let i = 0; i < ${times}; i++) {
          el.dispatchEvent(new PointerEvent('pointerdown', at));
          el.dispatchEvent(new PointerEvent('pointerup', at));
        }
        return true;
      })()`,
    );
  await clickClippy(1);
  await sleep(700);
  o = await overlay();
  check(o.balloon.text === 'Double-click me to chat. Right-click me for more.', 'one click says what the clicks do', o.balloon.text);
  check(!windows.chat, 'one click opens nothing');
  await clickClippy(2);
  const chat = await until(() => windows.chat && windows.chat.isVisible() && windows.chat, 'the chat to open after a double-click');
  check(true, 'a double-click on him opens the chat');
  await windows.loaded(chat);

  // ---------------------------------------------------------------- the chat window
  const chatDom = () =>
    js(
      chat,
      `(() => ({
        ids: [...document.querySelectorAll('[id]')].map((e) => e.id),
        entries: [...document.querySelectorAll('#log .entry')].map((e) => ({ cls: e.className, text: e.innerText })),
        models: [...document.getElementById('model').options].map((x) => x.textContent),
        model: document.getElementById('model').value,
        efforts: [...document.getElementById('effort').options].map((x) => x.value),
        folder: document.getElementById('folder').textContent,
        folderTitle: document.getElementById('folder').title,
        state: document.getElementById('st-state').textContent,
        stModel: document.getElementById('st-model').textContent,
        empty: (document.querySelector('#log .empty') || {}).textContent || '',
        code: [...document.querySelectorAll('#log pre.code')].map((e) => e.textContent),
        links: [...document.querySelectorAll('#log a')].map((a) => a.href),
        cards: [...document.querySelectorAll('#log .msgbox')].map((b) => ({
          done: b.classList.contains('done'),
          q: b.querySelector('.mb-q').textContent,
          lines: b.querySelector('.mb-lines') ? b.querySelector('.mb-lines').innerText.replace(/\\s+/g, ' ') : '',
          buttons: [...b.querySelectorAll('.mb-buttons button')].map((x) => x.textContent),
          outcome: b.querySelector('.mb-outcome').textContent,
        })),
        buttons: [...document.querySelectorAll('button')].filter((b) => b.offsetParent !== null).map((b) => b.textContent || b.id),
        icon: getComputedStyle(document.querySelector('.title-bar-icon')).backgroundImage.slice(0, 26),
        text: document.body.innerText,
      }))()`,
    );
  const type = (text) => js(chat, `(() => { document.getElementById('input').value = ${JSON.stringify(text)}; document.getElementById('send').click(); return true; })()`);
  await until(async () => (await chatDom()).stModel, 'the chat to fill in');
  let c = await chatDom();
  check(JSON.stringify(c.ids) === JSON.stringify(['min', 'close', 'model', 'effort', 'folder', 'newchat', 'settings', 'log', 'input', 'send', 'stop', 'st-state', 'st-model']), 'the chat has its own controls and none of the removed ones', c.ids);
  check(JSON.stringify(c.buttons) === JSON.stringify(['min', 'close', 'New Chat', 'Settings', 'Send', 'Stop']), 'its buttons: New Chat, Settings, Send, Stop', c.buttons);
  check(JSON.stringify(c.models) === JSON.stringify(['Claude Haiku 5.5', 'Claude Sonnet 5.5', 'Claude Opus 5.5', 'Claude Fable 5.2']) && c.model === 'claude-sonnet-5-5', 'the four Claude models, Sonnet chosen', c.models);
  check(c.efforts.join() === 'low,medium,high,xhigh,max', 'the effort levels', c.efforts);
  check(c.stModel === 'Claude Sonnet 5.5 (medium)' && c.state === 'Ready', 'the status bar says the model and Ready', [c.stModel, c.state]);
  check(c.folder === 'Folder: ...\\data-test\\work' && c.folderTitle.includes(path.join(DATA, 'work')), 'the toolbar shows the work folder', [c.folder, c.folderTitle]);
  check(c.empty === 'Type to Clippy below. Enter sends.', 'the empty chat says what to do', c.empty);
  check(c.icon.startsWith('url("data:image/png;base64'), 'the title bar icon comes from setup, through icon.css', c.icon);
  check(!GONE.test(c.text), 'no word of a removed part in the chat', (c.text.match(GONE) || [])[0]);
  check(chat.getPosition()[0] === -6000 && !chat.isFocused(), 'the chat window is off-screen and not focused');

  // A typed turn: the reply streams into the chat and into his balloon.
  await type('What is in the folder?');
  const streaming = await until(async () => {
    const s = await overlay();
    return s.balloon.mode === 'reply' && s.balloon.text && s.busy ? s : null;
  }, 'the balloon to show the reply while it streams');
  check(streaming.balloon.text.startsWith('Sure'), 'the balloon shows his words as they arrive', streaming.balloon.text);
  check(JSON.stringify(streaming.bar.buttons) === '["Chat","Stop"]', 'Stop is under him while he works', streaming.bar.buttons);
  await turnDone(1);
  await sleep(150);
  c = await chatDom();
  o = await overlay();
  check(c.entries.length === 4 && c.entries[0].text === 'You:\nWhat is in the folder?' && c.entries[1].text === 'Clippy:\nSure, let me look in the folder.', 'the chat shows the message and the start of the reply', c.entries.slice(0, 2));
  check(c.entries[2].cls === 'entry activity' && c.entries[2].text === 'Looking for files', 'a grey activity line for the tool, finished', c.entries[2]);
  check(c.entries[3].cls.includes('cont') && c.entries[3].text.includes('There are two files.'), 'the rest of the reply after the tool', c.entries[3]);
  check(c.code.join() === 'notes.txt\nplan.md', 'a fenced block is shown as code', c.code);
  check(c.links.join() === 'https://example.com/folders', 'a web address is a link', c.links);
  check(c.state === 'Ready', 'Ready again', c.state);
  check(o.balloon.mode === 'reply' && o.balloon.text.startsWith('Sure, let me look in the folder. There are two files. Here they are:') && o.balloon.text.includes('(in the chat)') && !o.balloon.text.includes('notes.txt'), 'his balloon has the reply as plain words, the code left to the chat', o.balloon.text);
  check(o.played.includes('Save') || o.played.includes('Writing'), 'he acts out the tool', o.played);
  check(!o.busy && JSON.stringify(o.bar.buttons) === '["Chat"]', 'Stop is gone when he is done', o.bar.buttons);
  await shot(clippy, '2-clippy-reply');
  await shot(chat, '3-chat-reply');

  // A question that needs an OK: a card in the chat and the same question in his balloon. Allow, in the chat.
  await type('ask before you run it');
  await until(() => approvals.pending().length === 1, 'the question');
  await sleep(250);
  c = await chatDom();
  o = await overlay();
  const card = c.cards[c.cards.length - 1];
  check(card && !card.done && card.q === 'Clippy wants to run a PowerShell command' && /Tool: PowerShell Details: Get-ChildItem -Name/.test(card.lines), 'the card says what he wants to do, in full', card);
  check(card && JSON.stringify(card.buttons) === JSON.stringify(['Allow', 'Allow this exact command for this chat', "Don't allow"]), 'Allow, allow for this chat, Do not allow', card && card.buttons);
  check(c.state === 'Waiting for your OK', 'the status bar says it waits', c.state);
  check(o.balloon.mode === 'ask' && o.balloon.ask.includes('Clippy wants to run a PowerShell command') && o.balloon.ask.includes("Don't allow") && o.mood === 'ask', 'his balloon asks the same', o.balloon.ask);
  await shot(chat, '4-chat-ask');
  await shot(clippy, '5-clippy-ask');
  await js(chat, `document.querySelector('.msgbox:not(.done) .mb-buttons button[data-answer="yes"]').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))`);
  await turnDone(2);
  await sleep(150);
  c = await chatDom();
  o = await overlay();
  check(c.cards[c.cards.length - 1].done && c.cards[c.cards.length - 1].outcome === 'You chose Allow.', 'the card closes with the answer', c.cards[c.cards.length - 1]);
  check(approvals.pending().length === 0 && o.balloon.mode === 'reply', 'the question is gone from his balloon too', o.balloon.mode);

  // The same question again, answered in his balloon: Don't allow.
  await type('ask again');
  await until(async () => (await overlay()).balloon.mode === 'ask', 'the question in his balloon');
  await js(clippy, `document.querySelector('#b-ask .choice[data-id="no"]').click()`);
  await turnDone(3);
  await sleep(150);
  c = await chatDom();
  const declined = c.entries.filter((e) => e.cls.includes('declined'));
  check(declined.length === 1 && c.cards[c.cards.length - 1].outcome === "You chose Don't allow.", 'answered in his balloon: not approved, and the chat says so', [declined, c.cards[c.cards.length - 1]]);
  check(c.entries[c.entries.length - 1].text.includes("OK, I won't."), 'he takes no for an answer', c.entries[c.entries.length - 1]);

  // A long reply: the balloon keeps the start and points to the chat.
  await type('a long one please');
  await turnDone(4);
  await sleep(150);
  o = await overlay();
  check(o.balloon.text.startsWith('Here is the long answer.') && o.balloon.text.length <= 283 && /[.!?]$/.test(o.balloon.text), 'a long reply: the balloon keeps the start, cut at a sentence', [o.balloon.text.length, o.balloon.text.slice(-40)]);
  check(o.balloon.more === 'The rest is in the chat. Click here to open it.', 'and points to the chat for the rest', o.balloon.more);
  check(o.balloon.rect.h < 300 && o.balloon.rect.w <= 260 && o.balloon.rect.y >= 0, 'the balloon fits above him', o.balloon.rect);
  await shot(clippy, '6-clippy-long');
  c = await chatDom();
  check(c.entries[c.entries.length - 1].text.includes('Larger clips use thicker wire and hold more.'), 'the chat has all of it');

  // A failure, and Stop.
  await type('fail this one');
  await turnDone(5);
  await sleep(150);
  c = await chatDom();
  o = await overlay();
  check(c.entries[c.entries.length - 1].cls === 'entry error' && c.entries[c.entries.length - 1].text === 'Claude Code is not signed in.', 'a failure is a red line in the chat', c.entries[c.entries.length - 1]);
  check(o.balloon.mode === 'note' && o.balloon.text === 'Claude Code is not signed in.', 'and in his balloon', o.balloon);
  await type('a slow one');
  await until(async () => (await chatDom()).state.startsWith('Working: Looking for files'), 'the slow tool to start');
  await js(chat, "document.getElementById('stop').click()");
  const stopped = await turnDone(6);
  await sleep(150);
  c = await chatDom();
  check(stopped.stopped === true && c.entries[c.entries.length - 1].text === 'Stopped.' && c.state === 'Ready', 'Stop ends the turn at once', c.entries[c.entries.length - 1]);
  await shot(chat, '7-chat-error-and-stop');

  // The model, from the chat toolbar.
  await js(chat, "(() => { const s = document.getElementById('model'); s.value = 'claude-haiku-5-5'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()");
  await until(() => settings.get().claudeModel === 'claude-haiku-5-5', 'the model to change');
  await until(async () => (await chatDom()).stModel === 'Claude Haiku 5.5 (medium)', 'the status bar to follow');
  check(true, 'picking a model in the toolbar saves it and the status bar follows');

  // ---------------------------------------------------------------- the settings dialog
  const dlg = await windows.openSettings();
  const dlgDom = () =>
    js(
      dlg,
      `(() => ({
        ids: [...document.querySelectorAll('[id]')].map((e) => e.id),
        tabs: document.querySelectorAll('[role="tab"]').length,
        legends: [...document.querySelectorAll('legend')].map((l) => l.textContent),
        models: [...document.getElementById('claudeModel').options].map((x) => x.textContent),
        model: document.getElementById('claudeModel').value,
        effort: document.getElementById('effort').value,
        folder: document.getElementById('workFolder').value,
        useDefaultDisabled: document.getElementById('useDefault').disabled,
        folderNote: document.getElementById('folderNote').textContent,
        hotkey: document.getElementById('hkChat').value,
        startWithWindows: document.getElementById('startWithWindows').checked,
        size: { inner: window.innerHeight, okBottom: Math.round(document.getElementById('ok').getBoundingClientRect().bottom), lastFieldsetBottom: Math.round([...document.querySelectorAll('fieldset')].pop().getBoundingClientRect().bottom), okTop: Math.round(document.getElementById('ok').getBoundingClientRect().top) },
        text: document.body.innerText,
      }))()`,
    );
  await until(async () => (await dlgDom()).folder, 'the settings dialog to fill in');
  let d = await dlgDom();
  check(JSON.stringify(d.ids) === JSON.stringify(['close', 'claudeModel', 'effort', 'workFolder', 'browse', 'useDefault', 'folderNote', 'hkChat', 'hkChatNote', 'startWithWindows', 'ok']), 'the dialog has the model, the folder, the hotkey and the start with Windows box', d.ids);
  check(d.tabs === 0 && JSON.stringify(d.legends) === JSON.stringify(['Claude', 'Work folder', 'General']), 'three groups, no tabs', d.legends);
  check(d.models.length === 4 && d.model === 'claude-haiku-5-5' && d.effort === 'medium', 'it shows the model picked in the chat', [d.model, d.effort]);
  check(d.folder === path.join(DATA, 'work') && d.useDefaultDisabled, 'the work folder is the default one', d.folder);
  check(d.hotkey === 'Ctrl+Alt+C' && d.startWithWindows === false, 'the chat hotkey and start with Windows', [d.hotkey, d.startWithWindows]);
  check(d.size.okBottom <= d.size.inner && d.size.lastFieldsetBottom <= d.size.okTop, 'everything fits in the dialog', d.size);
  check(!GONE.test(d.text), 'no word of a removed part in the dialog', (d.text.match(GONE) || [])[0]);
  check(dlg.getPosition()[0] === -6000 && !dlg.isFocused(), 'the dialog is off-screen and not focused');
  await shot(dlg, '8-settings');

  // Browse: never a real dialog in a test. The pick comes from windows.pickFolder.
  const noteCount = () => windows.history().filter((e) => e.kind === 'note').length;
  windows.pickFolder(null);
  await js(dlg, "document.getElementById('browse').click()");
  await sleep(300);
  check(settings.get().workFolder === '' && noteCount() === 0, 'Browse cancelled changes nothing');
  windows.pickFolder(path.join(DATA, 'no-such-folder'));
  await js(dlg, "document.getElementById('browse').click()");
  await until(async () => (await dlgDom()).folderNote, 'the note about a bad folder');
  d = await dlgDom();
  check(d.folderNote === 'That is not a folder Clippy can work in.' && settings.get().workFolder === '', 'a folder that is not there is refused, with the reason', d.folderNote);
  windows.pickFolder(pick);
  await js(dlg, "document.getElementById('browse').click()");
  await until(() => settings.get().workFolder === pick, 'the picked folder to be saved');
  await until(async () => (await dlgDom()).folder === pick, 'the dialog to show it');
  d = await dlgDom();
  c = await chatDom();
  o = await overlay();
  check(!d.useDefaultDisabled && d.folderNote === '', 'Browse sets the work folder, and Use Default becomes available', d);
  check(c.folder === 'Folder: ...\\data-test\\pick-me', 'the chat toolbar follows', c.folder);
  const said = `Clippy now works in ${pick}. A new conversation starts there.`;
  check(c.entries[c.entries.length - 1].text === said && noteCount() === 1, 'the chat says the folder changed and a new conversation starts', c.entries[c.entries.length - 1]);
  check(o.balloon.mode === 'note' && o.balloon.text === said, 'so does his balloon', o.balloon.text);
  check(brain.status().work === pick, 'the brain runs in the new folder', brain.status().work);
  await shot(dlg, '9-settings-folder');

  // A page cannot name a folder, the permission mode or the MCP choice itself; only the dialog can ask for Browse.
  await js(dlg, "window.clippy.setSettings({ workFolder: 'C:\\\\Windows', permissionMode: 'plan', mcpServers: 'claude-code', position: { x: 5, y: 5 } }).then(() => true)");
  let s = settings.get();
  check(s.workFolder === pick && s.permissionMode === 'auto' && s.mcpServers === 'none' && s.position === null, 'a page cannot set a folder, the permission mode or the MCP servers', s);
  windows.pickFolder(path.join(DATA, 'work'));
  const refused = await js(chat, "window.clippy.chooseWorkFolder().then((r) => (r === undefined ? 'refused' : JSON.stringify(r)))");
  check(refused === 'refused' && settings.get().workFolder === pick, 'only the settings dialog may ask for the folder picker', refused);
  windows.pickFolder(null);
  await js(dlg, "document.getElementById('useDefault').click()");
  await until(() => settings.get().workFolder === '', 'the default folder to come back');
  await until(async () => (await dlgDom()).folder === path.join(DATA, 'work'), 'the dialog to show the default folder');
  check((await dlgDom()).useDefaultDisabled, 'Use Default goes back to his own folder');

  // New Chat forgets the log.
  await js(chat, "document.getElementById('newchat').click()");
  await until(async () => (await chatDom()).entries.length === 0, 'the chat to empty');
  check(windows.history().length === 0 && (await chatDom()).empty !== '', 'New Chat empties the conversation');

  // ---------------------------------------------------------------- menus, hiding, a second start
  const menus = windows.menus();
  check(JSON.stringify(menus.clippy) === JSON.stringify(['Open Chat', 'Stop', '-', 'Settings...', 'Hide Clippy', '-', 'Quit']), 'his right-click menu', menus.clippy);
  check(JSON.stringify(menus.tray) === JSON.stringify(['Open Chat', 'Hide Clippy', 'Settings...', '-', 'Start with Windows [ ]', '-', 'Quit']), 'the tray menu', menus.tray);
  settings.set({ hidden: true });
  await sleep(150);
  check(!clippy.isVisible() && windows.menus().tray[1] === 'Show Clippy', 'Hide Clippy puts him away');
  windows.secondLaunch(['.', '--hidden']);
  await sleep(100);
  check(!clippy.isVisible(), 'a second start with --hidden leaves him put away');
  windows.secondLaunch(['.']);
  await sleep(150);
  check(clippy.isVisible() && settings.get().hidden === false && clippy.getPosition()[0] === -6000 && !clippy.isFocused(), 'a second start brings him back');

  // ---------------------------------------------------------------- nothing reaches outside
  const picture = await js(chat, "new Promise((r) => { const i = new Image(); i.onload = () => r('loaded'); i.onerror = () => r('blocked'); i.src = 'https://example.com/pixel.png'; setTimeout(() => r('nothing'), 3000); })");
  check(picture === 'blocked', 'a page cannot load anything from outside', picture);
  const resolved = await session.defaultSession.resolveHost('example.com').then(
    () => 'resolved',
    (err) => String((err && err.message) || err),
  );
  check(/NOT_RESOLVED/.test(resolved), 'Electron itself can resolve no host name', resolved);
  check(windows.blocked() === 0, 'and no page tried to reach the network during the whole run', windows.blocked());
  check(JSON.stringify(brain.calls.filter((x) => x.fn === 'say').map((x) => x.text)) === JSON.stringify(['What is in the folder?', 'ask before you run it', 'ask again', 'a long one please', 'fail this one', 'a slow one']), 'every typed message reached the brain once, as typed');

  settings.set({ claudeModel: 'claude-sonnet-5-5' });
  const failed = results.filter((r) => !r.ok);
  process.stdout.write(`\n${results.length} checks, ${failed.length} failed. Screenshots: ${path.join(DATA, 'shots')}\n`);
  if (failed.length) throw new Error(`${failed.length} check(s) failed: ${failed.map((f) => f.what).join('; ')}`);
};
