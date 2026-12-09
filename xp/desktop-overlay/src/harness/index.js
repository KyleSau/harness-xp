// Turns apps.json (handed over by the Electron preload) into winXP app settings and desktop icons.
import React from 'react';

import { harness } from './bridge';
import { iconFor } from './icons';
import TaskApp from './TaskApp';
import { ModelsApp, ClippyApp } from './Panels';
import Computer from './Computer';
import { FolderApp } from './Files';
import Spider from './Spider';
import { RecycleBin, AskBox } from './Bin';
import { SessionsApp, SessionWindow } from './Sessions';
import TaskManager from './TaskManager';

// The windows that the classic program list opens.
export const computerComponent = props => <Computer {...props} />;
export const folderComponent = props => <FolderApp {...props} />;
export const spiderComponent = props => <Spider {...props} />;
export const binComponent = props => <RecycleBin {...props} />;
export const askComponent = props => <AskBox {...props} />;
export const sessionComponent = props => <SessionWindow {...props} />;

const builtins = { task: TaskApp, models: ModelsApp, sessions: SessionsApp, taskmgr: TaskManager, clippy: ClippyApp };
// A program that is a small message box, not a resizable window.
const dialogs = ['clippy'];

// winXP tells windows apart by their component, so every app gets a component of its own.
function componentFor(app) {
  const C = builtins[app.component] || (() => null);
  return props => <C {...props} />;
}

export const harnessSettings = {};
harness.apps.forEach((app, i) => {
  const [w, h] = app.size || [700, 500];
  const dialog = dialogs.includes(app.component);
  const width = Math.max(320, Math.min(w, window.innerWidth - 60));
  const height = Math.max(240, Math.min(h, window.innerHeight - 80));
  const fit = (want, room) => Math.max(4, Math.min(want, room));
  harnessSettings[app.id] = {
    appId: app.id,
    header: { icon: iconFor(app.icon), title: app.title, ...(dialog ? { buttons: ['close'] } : {}) },
    component: componentFor(app),
    defaultSize: dialog ? { width: 0, height: 0 } : { width, height },
    defaultOffset: dialog ? { x: window.innerWidth / 2 - 180, y: window.innerHeight / 2 - 90 } : { x: fit(200 + (i % 7) * 24, window.innerWidth - width - 12), y: fit(14 + (i % 7) * 20, window.innerHeight - height - 44) },
    resizable: !dialog,
    minimized: false,
    maximized: false,
    multiInstance: false,
  };
});

// Every harness program can sit on the desktop; `on` says whether it does until you change that.
export const harnessPrograms = harness.apps.map(a => ({ key: `app:${a.id}`, icon: iconFor(a.icon), title: a.title, component: harnessSettings[a.id].component, on: !!a.desktop }));

export const settingForTitle = title => Object.values(harnessSettings).find(s => s.header.title === title);

// Start menu: what is pinned on the left (the first two get their one-line description), and All Programs.
export const pinned = harness.apps.filter(a => a.pinned).map(a => ({ icon: iconFor(a.icon), text: a.title, about: a.about || '' }));
export const programList = harness.apps.map(a => ({ type: 'item', icon: iconFor(a.icon), text: a.title }));

export { harness };
