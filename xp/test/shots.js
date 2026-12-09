// Drives the real app in a window parked off-screen (never focused) and saves screenshots. In this mode the app
// keeps everything in data-test, so it can run beside the one you are using.
//   npm run test:shots                               (node tools/run-hidden.js test/shots.js)
//   set SHOT_STEPS=desktop,start & npm run test:shots
// Steps: desktop, start, menu (right-click, new text document, rename, Notepad save, delete), folder, computer,
//        models, taskform, taskmgr, sessions, clippy.
// Steps that run Claude Code for real, on this PC's sign-in, only when named: quick (a one-model task on the
//        fastest model), usage (the plan's windows in My Computer).
// Screenshots go to data-test\shots (or SHOT_DIR). They show this PC's own folders and sessions: keep them here.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

module.exports = async ({ win, files, data }) => {
  const wc = win.webContents;
  const out = process.env.SHOT_DIR || path.join(data, 'shots');
  fs.mkdirSync(out, { recursive: true });
  const steps = (process.env.SHOT_STEPS || 'desktop,start,menu,folder,computer,models,taskform,taskmgr,sessions,clippy').split(',');
  const has = (s) => steps.includes(s);
  const problems = [];
  wc.on('console-message', (ev) => {
    const level = typeof ev.level === 'string' ? ev.level : '';
    const message = ev.message || '';
    if ((level === 'error' || level === 'warning') && !/Electron Security Warning|DevTools|componentWillReceiveProps|findDOMNode|React does not recognize|for a non-boolean attribute|Received `(true|false)`/.test(message)) problems.push(`[console ${level}] ${String(message).slice(0, 300)}`);
  });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const js = (code) => wc.executeJavaScript(`(async () => { ${code} })()`, true);
  const shot = async (name) => {
    await wait(350);
    const img = await wc.capturePage();
    fs.writeFileSync(path.join(out, `${name}.png`), img.toPNG());
    console.log(`shot ${name}`);
  };
  const until = async (expr, ms, label) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await js(`return !!(${expr});`)) return true;
      await wait(250);
    }
    problems.push(`timed out waiting for ${label || expr}`);
    return false;
  };
  const check = (ok, label) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`);
    if (!ok) problems.push(label);
  };

  // Helpers that live in the page for the length of the test.
  await js(`
    window.__t = {
      byText(sel, text) { return [...document.querySelectorAll(sel)].find(e => e.textContent.trim() === text); },
      fire(el, type, extra) { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, ...(extra || {}) })); },
      click(el) { ['mousedown', 'mouseup', 'click'].forEach(t => this.fire(el, t)); },
      icon(title) { return [...document.querySelector('#root > div > div').children].find(e => e.textContent.trim() === title); },
      icons() { return [...document.querySelector('#root > div > div').children].map(e => e.textContent.trim()).filter(Boolean); },
      type(el, value) {
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
        el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
      },
      choose(sel, re) { const o = [...sel.options].find(o => re.test(o.textContent)); if (o) this.type(sel, o.value); return !!o; },
      key(el, key, extra) { el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...(extra || {}) })); },
      titles() { return [...document.querySelectorAll('.app__header__title')].map(e => e.textContent); },
      desk() { return document.querySelector('#root > div'); },
      menuItem(text) { return [...document.querySelectorAll('.item')].find(e => e.firstElementChild && e.firstElementChild.textContent === text && getComputedStyle(e.parentElement).position === 'fixed'); },
      winOf(title) { const h = [...document.querySelectorAll('.app__header__title')].find(e => e.textContent === title); return h ? h.closest('div[style]') : null; },
      taskWin() { return this.winOf('New Task'); },
      tab(w, name) { const t = [...w.querySelectorAll('.tab')].find(e => e.textContent === name); if (t) this.fire(t, 'mousedown'); return !!t; },
    };
    return true;
  `);
  const openIcon = async (title) => {
    const ok = await js(`const el = window.__t.icon(${JSON.stringify(title)}); if (!el) return false; window.__t.fire(el, 'mousedown'); window.__t.fire(el, 'dblclick'); return true;`);
    if (!ok) problems.push(`no desktop icon "${title}"`);
    await wait(500);
    return ok;
  };
  const closeWin = (title) => js(`const w = window.__t.winOf(${JSON.stringify(title)}); if (!w) return false; window.__t.fire(w, 'mousedown'); await new Promise(r => setTimeout(r, 120)); const b = w.querySelector('.header__button--close'); if (b) { window.__t.fire(b, 'mousedown'); window.__t.fire(b, 'mouseup'); window.__t.fire(b, 'click'); } return !!b;`);
  const focusTask = () => js(`const b = [...document.querySelectorAll('.footer__window')].find(e => /New Task/.test(e.textContent)); const t = window.__t.taskWin(); if (t && getComputedStyle(t).visibility === 'hidden' && b) window.__t.fire(b, 'mousedown'); else if (t) window.__t.fire(t, 'mousedown'); return true;`);
  const statusLine = () => js(`return [...window.__t.taskWin().querySelectorAll('footer .cell')].map(e => e.textContent).join(' | ');`);

  await until(`document.querySelector('.app__header__title')`, 8000, 'the first window');
  const page = await js(`return { apps: window.harness.apps.map(a => a.title), user: !!window.harness.user, titles: window.__t.titles(), icons: window.__t.icons(), bridge: Object.keys(window.harness).sort() };`);
  console.log('page:', JSON.stringify(page));

  if (has('desktop')) {
    await until(`/\\d+ Claude models/.test(window.__t.taskWin().textContent)`, 25000, 'the model count in the Task window');
    for (const title of ['New Task', 'Sessions', 'Task Manager', 'Models', 'Clippy', 'My Computer', 'Notepad', 'Recycle Bin']) check(page.icons.includes(title), `"${title}" is on the desktop`);
    for (const title of ['Internet Explorer', 'Winamp', 'Paint']) check(!page.icons.includes(title), `"${title}" is not on the desktop`);
    check(!['phone', 'browser', 'project', 'hub', 'search', 'signIn', 'openExternal', 'settings', 'browsers'].some((k) => page.bridge.includes(k)), `the page is offered only what this copy has (${page.bridge.join(', ')})`);
    await shot('01-desktop');
  }
  if (has('start')) {
    await js(`window.__t.fire(document.querySelector('.footer__start'), 'mousedown'); return true;`);
    await wait(400);
    const items = await js(`return [...document.querySelectorAll('.menu__item__text')].map(e => e.textContent.trim());`);
    console.log('start menu:', JSON.stringify(items));
    for (const title of ['New Task', 'Sessions', 'Task Manager', 'Clippy', 'Notepad', 'My Computer', 'Control Panel', 'Help and Support', 'Run...']) check(items.includes(title), `Start menu has "${title}"`);
    for (const title of ['Internet', 'E-mail', 'Connect To', 'Search']) check(!items.includes(title), `Start menu has no "${title}"`);
    await shot('02-start-menu');
    // Help and Support is Clippy; here that only opens his box (the off-screen run never starts him).
    await js(`window.__t.click(window.__t.byText('.menu__item__text', 'Control Panel').closest('.menu__item')); return true;`);
    await until(`window.__t.titles().includes('Models')`, 4000, 'Control Panel opening the Models window');
    await closeWin('Models');
  }
  if (has('menu')) {
    for (const f of fs.readdirSync(files.root)) fs.rmSync(path.join(files.root, f), { recursive: true, force: true });
    // Right mouse button down must not start a selection box.
    await js(`const d = window.__t.desk(); window.__t.fire(d, 'mousedown', { button: 2, clientX: 700, clientY: 520 }); return true;`);
    await wait(150);
    check(!(await js(`return [...document.querySelectorAll('#root > div > div')].some(e => getComputedStyle(e).borderStyle === 'dotted' || getComputedStyle(e).borderStyle === 'dashed');`)), 'right button does not draw a selection box');
    await js(`const d = window.__t.desk(); window.__t.fire(d, 'mouseup', { button: 2 }); window.__t.fire(d, 'contextmenu', { button: 2, clientX: 700, clientY: 520 }); return true;`);
    await until(`window.__t.menuItem('New')`, 3000, 'the desktop right-click menu');
    await js(`window.__t.fire(window.__t.menuItem('New'), 'mouseover'); return true;`);
    await until(`window.__t.menuItem('Text Document')`, 3000, 'the New submenu');
    await shot('03-right-click-menu');
    await js(`window.__t.click(window.__t.menuItem('Text Document')); return true;`);
    await until(`[...document.querySelectorAll('input')].some(i => i.value === 'New Text Document.txt')`, 5000, 'the new file in rename mode');
    await js(`const i = [...document.querySelectorAll('input')].find(i => i.value === 'New Text Document.txt'); window.__t.type(i, 'notes.txt'); i.value = 'notes.txt'; window.__t.key(i, 'Enter'); return true;`);
    await until(`window.__t.icon('notes.txt')`, 5000, 'the renamed icon');
    check(fs.existsSync(path.join(files.root, 'notes.txt')), 'notes.txt is a real file in the desktop folder');
    // A folder too, through the same menu.
    await js(`const d = window.__t.desk(); window.__t.fire(d, 'contextmenu', { button: 2, clientX: 700, clientY: 520 }); return true;`);
    await until(`window.__t.menuItem('New')`, 3000, 'the menu again');
    await js(`window.__t.fire(window.__t.menuItem('New'), 'mouseover'); return true;`);
    await until(`window.__t.menuItem('Folder')`, 3000, 'the New submenu again');
    await js(`window.__t.click(window.__t.menuItem('Folder')); return true;`);
    await until(`[...document.querySelectorAll('input')].some(i => i.value === 'New Folder')`, 5000, 'the new folder in rename mode');
    await js(`const i = [...document.querySelectorAll('input')].find(i => i.value === 'New Folder'); i.value = 'Research'; window.__t.key(i, 'Enter'); return true;`);
    await until(`window.__t.icon('Research')`, 5000, 'the renamed folder');
    check(fs.existsSync(path.join(files.root, 'Research')) && fs.statSync(path.join(files.root, 'Research')).isDirectory(), 'Research is a real folder');
    // Open the text file in Notepad, type, save with Ctrl+S.
    await openIcon('notes.txt');
    await until(`window.__t.titles().includes('notes.txt - Notepad')`, 5000, 'Notepad opening the file');
    await js(`const ta = [...document.querySelectorAll('textarea')].find(t => getComputedStyle(t).fontFamily.includes('Lucida')); window.__t.type(ta, 'hello from the XP desktop'); window.__t.key(ta, 's', { ctrlKey: true }); return true;`);
    await until(`[...document.querySelectorAll('.np__status')].some(e => /Saved/.test(e.textContent))`, 5000, 'Notepad saying it saved');
    check(fs.readFileSync(path.join(files.root, 'notes.txt'), 'utf8') === 'hello from the XP desktop', 'Notepad saved the text to the real file');
    await shot('04-notepad-saved');
    await closeWin('notes.txt - Notepad');
    // Right-click the folder: its own menu, and Delete sends it to the Recycle Bin.
    await js(`const el = window.__t.icon('Research'); window.__t.fire(el, 'mousedown', { button: 2 }); window.__t.fire(el, 'contextmenu', { button: 2, clientX: 300, clientY: 300 }); return true;`);
    await until(`window.__t.menuItem('Rename') && window.__t.menuItem('Delete')`, 3000, 'the icon right-click menu');
    await js(`window.__t.click(window.__t.menuItem('Delete')); return true;`);
    await until(`!window.__t.icon('Research')`, 5000, 'the deleted folder leaving the desktop');
    check(!fs.existsSync(path.join(files.root, 'Research')) && fs.readdirSync(files.bin).some((n) => n.endsWith(' Research')), 'Delete moved the folder to the recycle folder, not gone for good');
  }
  if (has('folder')) {
    fs.mkdirSync(path.join(files.root, 'Work'), { recursive: true });
    fs.writeFileSync(path.join(files.root, 'Work', 'todo.txt'), 'one\ntwo\n');
    await js(`const d = window.__t.desk(); window.__t.fire(d, 'contextmenu', { button: 2, clientX: 700, clientY: 520 }); return true;`);
    await until(`window.__t.menuItem('Refresh')`, 3000, 'the menu for Refresh');
    await js(`window.__t.click(window.__t.menuItem('Refresh')); return true;`);
    await until(`window.__t.icon('Work')`, 5000, 'the Work folder icon after Refresh');
    await openIcon('Work');
    await until(`window.__t.titles().includes('Work') && [...document.querySelectorAll('.item span')].some(e => e.textContent === 'todo.txt')`, 5000, 'the folder window listing todo.txt');
    await shot('05-folder-window');
    // A folder on the XP desktop is one a task may work in; any other folder has to be picked with Browse first.
    const inside = await js(`const dir = await window.harness.files.where('Work'); const r = await window.harness.task.start({ prompt: 'x', mode: 'nope', cwd: dir }); return { dir: !!dir, r };`);
    check(inside.dir && /Unknown way/.test((inside.r || {}).error || ''), 'a folder on the XP desktop is accepted as a task folder');
    const outside = await js(`return window.harness.task.start({ prompt: 'x', mode: 'single', model: 'claude:nope', cwd: 'C:\\\\Windows' });`);
    check(/Browse/.test((outside || {}).error || ''), `a folder that was never picked is refused (${JSON.stringify(outside)})`);
    await closeWin('Work');
  }
  if (has('computer') || has('usage')) {
    await openIcon('My Computer');
    await until(`[...document.querySelectorAll('.title')].some(e => /Local Disk|\\(C:\\)/.test(e.textContent))`, 30000, 'My Computer showing the drives');
    await wait(3500); // a second reading, so processor load has a value
    const rows = await js(`return [...window.__t.winOf('My Computer').querySelectorAll('.row')].map(r => (r.querySelector('.title') || {}).textContent + ' -> ' + ((r.querySelector('.line') || {}).textContent || '')).slice(0, 14);`);
    console.log('computer:', JSON.stringify(rows));
    check(rows.some((r) => /^Memory/.test(r) && /GB/.test(r)), 'My Computer shows memory in use');
    const sys = await js(`return window.harness.system();`);
    check(sys && sys.memory && sys.memory.total > sys.memory.used && sys.memory.used > 0, 'memory figures are real numbers');
    if (has('usage')) await until(`/5-hour window|Usage is not available/i.test(window.__t.winOf('My Computer').textContent)`, 60000, "My Computer showing the plan's usage, or that there is none");
    await shot('06-my-computer');
    await closeWin('My Computer');
  }
  if (has('models')) {
    await openIcon('Models');
    await until(`window.__t.winOf('Models') && window.__t.winOf('Models').querySelectorAll('tbody tr').length >= 3`, 10000, 'the model table');
    const info = await js(`const w = window.__t.winOf('Models'); return { rows: [...w.querySelectorAll('tbody tr')].map(r => [...r.children].map(c => c.textContent).join(' / ')), status: [...w.querySelectorAll('footer .cell')].map(c => c.textContent.replace(/^Claude Code: .*$/, 'Claude Code: (path)')) };`);
    console.log('models:', JSON.stringify(info));
    check(info.rows.every((r) => /Claude/.test(r)), 'every model is a Claude model');
    check(info.status.some((c) => /MCP servers: none/.test(c)) && info.status.some((c) => /Permission mode: auto/.test(c)), 'the status bar says how runs are set up');
    await shot('07-models');
    await closeWin('Models');
  }
  if (has('taskform') || has('quick')) await focusTask();
  if (has('taskform')) {
    await wait(300);
    await shot('08-task-form');
    const def = await js(`const w = window.__t.taskWin(); const on = [...w.querySelectorAll('input[type=radio]')].find(r => r.checked); return { mode: on ? on.closest('label').textContent.trim() : '', picks: [...w.querySelectorAll('fieldset select')].map(s => s.options[s.selectedIndex] ? s.options[s.selectedIndex].textContent : ''), text: w.textContent };`);
    check(def.mode === 'One model' && /Opus/.test(def.picks[0] || '') && /^Medium/.test(def.picks[1] || ''), `a new task starts as One model on the strongest model at medium effort (${JSON.stringify({ mode: def.mode, picks: def.picks })})`);
  }
  const setMode = (name) => js(`window.__t.click(window.__t.byText('label', ${JSON.stringify(name)}).querySelector('input')); await new Promise(r => setTimeout(r, 250)); return true;`);
  const finished = () => until(`/^(Done|Failed|Stopped|Plan ready)/.test(([...window.__t.taskWin().querySelectorAll('footer .cell')][0] || {}).textContent || '')`, 300000, 'the task to finish');
  const newTask = () => js(`const l = [...window.__t.taskWin().querySelectorAll('aside div')].find(e => e.textContent === 'Start a new task'); window.__t.click(l); await new Promise(r => setTimeout(r, 300)); return true;`);

  if (has('quick')) {
    // One real run, on the fastest model, with no tools: it answers a sum.
    await newTask();
    await setMode('One model');
    await js(`const w = window.__t.taskWin(); const t = window.__t; t.choose(w.querySelector('fieldset select'), /Haiku/); t.type(w.querySelector('textarea'), 'What is 17 * 23? Answer with just the number.'); await new Promise(r => setTimeout(r, 150)); t.click(t.byText('button', 'Start')); return true;`);
    await finished();
    await shot('09-quick-task-done');
    const status = await statusLine();
    const answer = await js(`return window.__t.taskWin().textContent;`);
    console.log('quick:', JSON.stringify({ status }));
    check(/^Done/.test(status) && /391/.test(answer), 'a one-model task ran on Claude Code and answered');
  }
  if (has('plan')) {
    // Plan and build for real, with the fastest model in every job: a planner that may only read, then a worker
    // that writes one file into a folder on the XP desktop.
    const dir = path.join(files.root, 'Plan test');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const r = await js(`
      const h = window.harness;
      const fast = (await h.models()).find(m => m.tier === 'fast');
      if (!fast) return { error: 'no fast model on the list' };
      const lanes = { fast: fast.id, balanced: fast.id, frontier: fast.id, critic: fast.id, planner: fast.id };
      const done = (id) => new Promise((resolve) => { const off = h.task.onEvent((ev) => { if (ev.taskId === id && ev.type === 'done') { off(); resolve(ev); } }); });
      const started = await h.task.start({ prompt: 'Make a file named hello.txt in this folder that contains exactly the word hi. Nothing else is needed: one task is enough.', mode: 'plan', cwd: await h.files.where('Plan test'), objective: 'fast', lanes });
      if (!started || !started.id) return { error: JSON.stringify(started) };
      const planned = await done(started.id);
      const plan = ((await h.task.read(started.id)) || {}).plan;
      if (!planned.ok || !plan) return { error: 'no plan: ' + (planned.error || ''), id: started.id };
      const waiting = done(started.id);
      const go = await h.task.build({ id: started.id, parallel: 2 });
      if (!go || !go.id) return { error: 'build did not start: ' + JSON.stringify(go), id: started.id };
      const built = await waiting;
      const record = await h.task.read(started.id);
      return { id: started.id, tasks: (plan.tasks || []).length, title: plan.title, built: built.ok, error: built.error || '', legs: (record.legs || []).map(l => l.role + ':' + (l.ok ? 'ok' : 'failed')) };
    `);
    console.log('plan:', JSON.stringify(r));
    check(r && !r.error && r.tasks >= 1, `the planner made a plan (${r && r.tasks} task${r && r.tasks === 1 ? '' : 's'})`);
    check(r && r.built, 'the build finished');
    const file = path.join(dir, 'hello.txt');
    check(fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim() === 'hi', 'the worker wrote hello.txt into the folder');
    await focusTask();
    await wait(800);
    await shot('09b-plan-built');
  }
  if (has('taskmgr')) {
    await openIcon('Task Manager');
    const tm = `window.__t.winOf('Task Manager')`;
    await until(`${tm} && /Using the most memory/.test(${tm}.textContent) && ${tm}.querySelectorAll('tbody tr').length > 4`, 40000, 'Task Manager listing what holds the most memory');
    const apps = await js(`const w = ${tm}; return { rows: w.querySelectorAll('tbody tr').length, status: [...w.querySelectorAll('footer .cell')].map(c => c.textContent).join(' | '), note: /Memory: [\\d.]+ of \\d+ GB in use/.test(w.textContent) };`);
    console.log('taskmgr:', JSON.stringify(apps));
    check(apps.note, 'Task Manager says how much memory is in use');
    await shot('10-task-manager');
    await js(`window.__t.tab(${tm}, 'Processes'); return true;`);
    await wait(2500);
    await shot('11-task-manager-processes');
    await js(`window.__t.tab(${tm}, 'Performance'); return true;`);
    await wait(2500);
    await shot('12-task-manager-performance');
    await closeWin('Task Manager');
  }
  if (has('sessions')) {
    await openIcon('Sessions');
    await until(`window.__t.winOf('Sessions')`, 5000, 'the Sessions window');
    await wait(4000);
    const count = await js(`return { sessions: document.querySelectorAll('aside .name').length };`);
    console.log('sessions:', JSON.stringify(count));
    await shot('13-sessions');
    await closeWin('Sessions');
  }
  if (has('clippy')) {
    await openIcon('Clippy');
    await until(`[...document.querySelectorAll('.app__content')].some(e => /Clippy is on your Windows desktop/.test(e.textContent))`, 5000, "Clippy's box");
    const started = await js(`return window.harness.clippy.start();`);
    check(started && started.ok && started.skipped, 'the off-screen run does not start Clippy for real');
    await shot('14-clippy-box');
    await js(`const b = window.__t.byText('button', 'OK'); if (b) window.__t.click(b); return true;`);
  }
  console.log(problems.length ? `PROBLEMS:\n${problems.join('\n')}` : 'no problems');
  if (problems.length) process.exitCode = 1;
};
