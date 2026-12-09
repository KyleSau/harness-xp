// The only door between the desktop page and the PC. The page never gets Node, file paths to run, or commands.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const subscribe = (channel) => (fn) => {
  const handler = (_e, payload) => fn(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};
const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('harness', {
  ...ipcRenderer.sendSync('registry'), // user, apps, hidden, wallpaper
  models: call('models:list'),
  lanes: call('models:lanes'),
  engines: call('engines:info'),
  // Memory, drives, the graphics card and the processor, for My Computer.
  system: call('sys:info'),
  // The Claude plan's windows, from Claude Code's own /usage report.
  usage: call('usage:get'),
  // Task Manager: the runs this app started and the Claude Code processes on the PC.
  agents: { list: call('agents:list'), end: call('agents:end') },
  // Task Manager, Applications: what runs out of your project folders, and what holds the most memory.
  programs: { list: call('programs:list'), end: call('programs:end') },
  task: {
    start: call('task:start'),
    build: call('task:build'),
    audit: call('task:audit'),
    revise: call('task:revise'),
    cancel: call('task:cancel'),
    list: call('task:list'),
    read: call('task:read'),
    onEvent: subscribe('task:event'),
  },
  // The XP desktop's own files (a real folder). Paths are relative to it.
  files: {
    list: call('fs:list'),
    create: call('fs:create'),
    rename: call('fs:rename'),
    remove: call('fs:remove'),
    read: call('fs:read'),
    write: call('fs:write'),
    saveAs: call('fs:saveAs'),
    where: call('fs:where'),
    move: call('fs:move'),
    reveal: call('fs:reveal'),
  },
  // The Recycle Bin: deleted files and folders, until restored or emptied.
  bin: { list: call('bin:list'), restore: call('bin:restore'), purge: call('bin:purge'), empty: call('bin:empty') },
  // Which program icons are on the desktop.
  layout: { get: call('layout:get'), set: call('layout:set') },
  // Claude Code's sessions: the list, one session's conversation, following it live, replying.
  sessions: {
    list: call('sessions:list'),
    read: call('sessions:read'),
    follow: call('sessions:follow'),
    unfollow: call('sessions:unfollow'),
    send: call('sessions:send'),
    stop: call('sessions:stop'),
    onAppend: subscribe('sessions:append'),
    onState: subscribe('sessions:state'),
  },
  // A task's folder: picked in a Windows dialog, remembered, and opened in Windows afterwards.
  folder: { open: call('folder:open'), pick: call('folder:pick'), recent: call('folder:recent') },
  // Clippy is a separate program on the real desktop; this starts him.
  clippy: { start: call('clippy:start') },
});
