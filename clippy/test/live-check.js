// The live check: one short typed turn through the real brain and the real Claude Code on this PC, with the windows
// off-screen. It uses the account Claude Code is signed in to, so it costs a little: it always runs Claude Haiku at
// low effort. From the clippy folder, in a Command Prompt:
//
//   set CLIPPY_TEST=1
//   set CLIPPY_SCRIPT=test\live-check.js
//   set ELECTRON_RUN_AS_NODE=
//   ..\xp\node_modules\electron\dist\electron.exe .
//
// With CLIPPY_LIVE_ASK=1 a second turn asks for a small file in the work folder in permission mode "manual", to see
// the approval card with the real Claude Code; the card is answered Allow and the file is removed again. (A command
// that only reads, such as Get-Date, is no use here: Claude Code runs those without asking.) Screenshots go to
// data-test\shots.
'use strict';

const MODEL = 'claude-haiku-5-5';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async function liveCheck({ windows, brain, approvals, settings, shot }) {
  if (process.env.CLIPPY_TEST !== '1' || process.env.CLIPPY_STUBS === '1') throw new Error('live-check needs CLIPPY_TEST=1 and no CLIPPY_STUBS');
  const say = (line) => process.stdout.write(`${line}\n`);
  const js = (win, code) => win.webContents.executeJavaScript(code, true);
  const until = async (fn, what, ms) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await sleep(100);
    }
  };
  const dones = [];
  const tools = [];
  brain.on('event', (ev) => {
    if (ev.type === 'done') dones.push(ev);
    if (ev.type === 'tool') tools.push(ev.label);
  });

  const before = settings.get();
  settings.set({ claudeModel: MODEL, effort: 'low', workFolder: '', hidden: false });
  if (settings.get().claudeModel !== MODEL || settings.get().effort !== 'low') throw new Error('the live check runs on Haiku at low effort only');
  const chat = await windows.openChat();
  await until(() => js(chat, "!!document.getElementById('st-model').textContent"), 'the chat to fill in', 10_000);
  const type = (text) => js(chat, `(() => { document.getElementById('input').value = ${JSON.stringify(text)}; document.getElementById('send').click(); return true; })()`);
  const lastReply = () => js(chat, "(() => { const all = [...document.querySelectorAll('#log .entry.clippy .msg')]; return all.length ? all[all.length - 1].innerText : ''; })()");
  const failures = [];
  const check = (ok, what, detail) => {
    if (!ok) failures.push(what);
    say(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail === undefined ? '' : `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  };

  try {
    // ---- one turn
    await type('Reply with the single word pong.');
    const first = await until(() => dones[0], 'the reply', 120_000);
    await sleep(300);
    const info = brain.claudeInfo || {};
    say(`turn 1: ok=${first.ok} stopped=${first.stopped} error=${first.error || 'none'} ms=${first.ms} cost=$${Number(first.costUsd || 0).toFixed(5)}`);
    say(`Claude Code started with: ${info.tools} tools, MCP servers ${JSON.stringify(info.mcpServers)}, permission mode ${info.permissionMode}, model ${info.model}`);
    check(first.ok === true, 'the turn ended well', first.error || undefined);
    check(/^pong[.!]?$/i.test(String(first.text).trim()), 'the reply is pong', first.text);
    check((await lastReply()).trim().toLowerCase().startsWith('pong'), 'the chat window shows it', await lastReply());
    const o = await js(windows.clippy, 'window.clippyOverlay.snapshot()');
    check(o.balloon.mode === 'reply' && /pong/i.test(o.balloon.text), "Clippy's balloon shows it", o.balloon.text);
    check(Array.isArray(info.mcpServers) && info.mcpServers.length === 0, 'Claude Code runs with no MCP servers', info.mcpServers);
    check(info.permissionMode === 'auto', 'in permission mode auto', info.permissionMode);
    check(String(info.model).includes('haiku'), 'on Haiku', info.model);
    check(brain.status().work.endsWith('work') && brain.status().workIsDefault, 'in the default work folder', brain.status().work);
    await shot(chat, 'live-1-chat');
    await shot(windows.clippy, 'live-1-clippy');

    // ---- optionally, one turn that needs an OK
    if (process.env.CLIPPY_LIVE_ASK === '1' && first.ok) {
      const fs = require('node:fs');
      const path = require('node:path');
      const target = path.join(brain.status().work, 'card-check.txt');
      fs.rmSync(target, { force: true });
      settings.set({ permissionMode: 'manual' });
      const asks = [];
      approvals.on('ask', (a) => asks.push(a));
      const allow = () =>
        js(chat, `(() => { const b = document.querySelector('.msgbox:not(.done) .mb-buttons button[data-answer="yes"]'); if (b) b.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); return !!b; })()`);
      await sleep(1500); // the restart with the new mode (the conversation carries on)
      await type('Create a file named card-check.txt in the current folder that contains the word hello. Then reply with only the word done.');
      const ask = await until(() => asks[0] || dones[1], 'the approval card or the end of the turn', 120_000);
      if (asks[0]) {
        await sleep(400);
        say(`card: ${ask.title} | ${ask.lines.map((l) => `${l.label}: ${l.value}`).join(' | ')} | buttons: ${ask.buttons.map((b) => b.label).join(' / ')}`);
        check(ask.kind === 'permission', 'Claude Code asked before writing the file', ask.title);
        check(!fs.existsSync(target), 'nothing is written while the card waits');
        const card = await js(chat, "(() => { const b = document.querySelector('#log .msgbox:not(.done)'); return b ? b.innerText.replace(/\\s+/g, ' ') : ''; })()");
        check(card.includes('card-check.txt'), 'the card in the chat names the file', card);
        await shot(chat, 'live-2-chat-ask');
        await shot(windows.clippy, 'live-2-clippy-ask');
        await allow();
      } else {
        check(false, 'Claude Code asked before writing the file', 'the turn ended without a question');
      }
      // If it takes him two steps, a further card gets the same answer.
      let answered = Math.min(asks.length, 1);
      const second = await until(
        async () => {
          if (!dones[1] && asks.length > answered) {
            answered = asks.length;
            await sleep(400);
            await allow();
          }
          return dones[1];
        },
        'the second reply',
        120_000
      );
      await sleep(300);
      say(`turn 2: ok=${second.ok} error=${second.error || 'none'} ms=${second.ms} cost=$${Number(second.costUsd || 0).toFixed(5)} tools=${JSON.stringify(tools)} cards=${asks.length} permission mode ${(brain.claudeInfo || {}).permissionMode}`);
      check(second.ok === true && fs.existsSync(target), 'after Allow the file is there and he answered', second.text);
      await shot(chat, 'live-2-chat-done');
      fs.rmSync(target, { force: true });
    }
  } finally {
    settings.set({ claudeModel: before.claudeModel, effort: before.effort, permissionMode: 'auto' });
  }
  say(`\n${failures.length ? `${failures.length} check(s) failed: ${failures.join('; ')}` : 'All live checks passed.'}`);
  if (failures.length) throw new Error('live check failed');
};
