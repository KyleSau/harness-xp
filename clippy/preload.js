// The only door between Clippy's pages (Clippy himself, the chat, the settings dialog) and the PC. Pages get these
// calls and nothing else: no Node, no paths, no keys. Main checks that each call comes from a clippy://ui/ page
// (main.js DOOR lists the same calls; test/wire.test.js checks the two agree).
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const subscribe = (channel) => (fn) => {
  const handler = (_e, payload) => fn(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};
const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);
const tell = (channel) => (...args) => ipcRenderer.send(channel, ...args);

contextBridge.exposeInMainWorld('clippy', {
  say: (text) => ipcRenderer.invoke('clippy:say', String(text == null ? '' : text)), // a typed turn; resolves to the turn id
  stop: call('clippy:stop'),
  newChat: call('clippy:new'),
  answer: (id, buttonId) => ipcRenderer.invoke('clippy:answer', String(id), String(buttonId)),
  settings: call('clippy:settings'), // { settings, models: { claude, efforts }, work: { folder, isDefault } }
  setSettings: (patch) => ipcRenderer.invoke('clippy:set', patch),
  state: call('clippy:state'),
  toggleChat: call('clippy:toggle-chat'),
  openChat: call('clippy:open-chat'),
  openSettings: call('clippy:open-settings'),
  hide: call('clippy:hide'),
  quit: call('clippy:quit'),
  // Clippy's own window only: dragging him, letting clicks through around him, his right-click menu.
  dragStart: tell('clippy:drag-start'),
  dragEnd: tell('clippy:drag-end'),
  clickThrough: (on) => ipcRenderer.send('clippy:click-through', !!on),
  menu: tell('clippy:menu'),
  // The title bars drawn in CSS.
  minimize: call('clippy:minimize'),
  close: call('clippy:close'),
  // The settings dialog only: the hotkey held off while a new one is recorded; the Browse button (main opens the
  // folder picker and saves the choice: { ok, folder } or { ok: false, cancelled | error }).
  pauseHotkeys: (on) => ipcRenderer.invoke('clippy:hotkeys-pause', !!on),
  chooseWorkFolder: call('clippy:choose-work-folder'),
  on: subscribe('clippy:event'),
});
