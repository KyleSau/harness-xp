// The settings dialog: the Claude model and effort, the folder Clippy works in, the chat hotkey and starting with
// Windows. Every change applies at once through main (the chat toolbar shows the same model settings and updates
// with it); OK closes the dialog.
'use strict';

(function () {
  // ------------------------------------------------------------------------------------------------------------
  // Pure helpers (test/shell.test.js loads this file in plain Node to check them)

  const NAMED = {
    Space: 'Space',
    Enter: 'Enter',
    Tab: 'Tab',
    Backspace: 'Backspace',
    Delete: 'Delete',
    Insert: 'Insert',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    Backquote: '`',
    Minus: '-',
    Equal: '=',
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    Semicolon: ';',
    Quote: "'",
    Comma: ',',
    Period: '.',
    Slash: '/',
    NumpadAdd: 'numadd',
    NumpadSubtract: 'numsub',
    NumpadMultiply: 'nummult',
    NumpadDivide: 'numdiv',
    NumpadDecimal: 'numdec',
  };

  /** The accelerator name of a physical key (KeyboardEvent.code), or null for modifiers and keys Electron cannot bind. */
  function codeToKey(code) {
    let m;
    if ((m = /^Key([A-Z])$/.exec(code))) return m[1];
    if ((m = /^Digit([0-9])$/.exec(code))) return m[1];
    if ((m = /^Numpad([0-9])$/.exec(code))) return `num${m[1]}`;
    if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
    return NAMED[code] || null;
  }

  /** "Control+Alt+C" for a key press, or null while it is only modifiers or a key that would just type. */
  function keyToAccel(ev) {
    const key = codeToKey(ev.code);
    if (!key) return null;
    const mods = [];
    if (ev.ctrlKey) mods.push('Control');
    if (ev.altKey) mods.push('Alt');
    if (ev.shiftKey) mods.push('Shift');
    if (ev.metaKey) mods.push('Super');
    const fkey = /^F\d+$/.test(key);
    if (!fkey && !mods.some((x) => x !== 'Shift')) return null; // a plain or shifted key types text everywhere
    return [...mods, key].join('+');
  }

  const accelLabel = (acc) => String(acc || '').replace(/CommandOrControl|CmdOrCtrl|Control/g, 'Ctrl');

  if (typeof module === 'object' && module.exports) module.exports = { codeToKey, keyToAccel, accelLabel };
  if (typeof window === 'undefined' || typeof document === 'undefined' || !window.clippy) return;

  // ------------------------------------------------------------------------------------------------------------
  // The page

  const clippy = window.clippy;
  const $ = (id) => document.getElementById(id);
  let s = null; // the settings as main last told us
  let hotkeyState = {};
  let capturing = false; // the hotkey box waits for keys

  const set = (patch) =>
    clippy
      .setSettings(patch)
      .then(apply)
      .catch(() => {});

  function fill(select, list) {
    select.textContent = '';
    for (const m of list || []) {
      const o = document.createElement('option');
      o.value = m.id;
      o.textContent = m.label;
      select.append(o);
    }
  }

  function choose(select, value) {
    if (![...select.options].some((o) => o.value === value)) {
      const o = document.createElement('option'); // a model id put in settings.json by hand
      o.value = value;
      o.textContent = value;
      select.append(o);
    }
    select.value = value;
  }

  function apply(next) {
    if (!next) return;
    s = next;
    choose($('claudeModel'), s.claudeModel);
    $('effort').value = s.effort;
    if (!capturing) showHotkey();
    $('startWithWindows').checked = s.startWithWindows;
  }

  /** The folder Claude Code runs in: the one picked with Browse, or Clippy's own. */
  function showWork(work) {
    if (!work || !work.folder) return;
    $('workFolder').value = work.folder;
    $('workFolder').title = work.isDefault ? `${work.folder} (Clippy's own folder)` : work.folder;
    $('useDefault').disabled = !!work.isDefault;
  }

  function showHotkey() {
    const acc = s && s.hotkeys.chat;
    $('hkChat').value = acc ? accelLabel(acc) : '(none)';
    $('hkChat').classList.remove('capturing');
    $('hkChatNote').textContent = acc && hotkeyState.chat === false ? 'In use by another program' : '';
  }

  // ---- controls ----

  $('claudeModel').addEventListener('change', (ev) => set({ claudeModel: ev.target.value }));
  $('effort').addEventListener('change', (ev) => set({ effort: ev.target.value }));
  $('startWithWindows').addEventListener('change', (ev) => set({ startWithWindows: ev.target.checked }));
  $('ok').addEventListener('click', () => clippy.close());
  $('close').addEventListener('click', () => clippy.close());

  // Browse: main opens Windows' folder picker and saves the choice; this page only hears how it went.
  $('browse').addEventListener('click', async () => {
    $('folderNote').textContent = '';
    $('browse').disabled = true;
    const r = await clippy.chooseWorkFolder().catch((err) => ({ ok: false, error: (err && err.message) || String(err) }));
    $('browse').disabled = false;
    if (r && r.ok === false && r.error) $('folderNote').textContent = r.error;
  });
  $('useDefault').addEventListener('click', () => {
    $('folderNote').textContent = '';
    set({ workFolder: '' });
  });

  // ---- the hotkey box: click, then press the keys ----

  const box = $('hkChat');
  box.addEventListener('focus', () => {
    capturing = true;
    box.value = 'Press the keys...';
    box.classList.add('capturing');
    clippy.pauseHotkeys(true); // or the current hotkey would never reach this box
  });
  box.addEventListener('blur', () => {
    capturing = false;
    clippy.pauseHotkeys(false);
    showHotkey();
  });
  box.addEventListener('keydown', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.key === 'Escape') return box.blur();
    if (ev.key === 'Backspace' && !ev.ctrlKey && !ev.altKey && !ev.metaKey) {
      capturing = false;
      set({ hotkeys: { chat: '' } });
      return box.blur();
    }
    const acc = keyToAccel(ev);
    if (!acc) return undefined;
    capturing = false;
    set({ hotkeys: { chat: acc } });
    return box.blur();
  });

  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && !capturing) clippy.close();
  });

  const active = (on) => document.body.classList.toggle('inactive', !on);
  window.addEventListener('focus', () => active(true));
  window.addEventListener('blur', () => active(false));
  active(document.hasFocus());

  clippy.on((ev) => {
    if (!ev) return;
    if (ev.type === 'settings') apply(ev.settings);
    if (ev.type === 'state' && ev.state) {
      hotkeyState = ev.state.hotkeys || {};
      showWork(ev.state.work);
      if (!capturing) showHotkey();
    }
  });

  (async function start() {
    const info = await clippy.settings();
    fill($('claudeModel'), info.models.claude);
    fill(
      $('effort'),
      (info.models.efforts || []).map((x) => ({ id: x, label: x })),
    );
    const st = await clippy.state();
    hotkeyState = (st && st.hotkeys) || {};
    apply(info.settings);
    showWork((st && st.work) || info.work);
  })();
})();
