import Minesweeper from './Minesweeper';
import ErrorBox from './ErrorBox';
import Notepad from './Notepad';
import mine from 'assets/minesweeper/mine-icon.png';
import error from 'assets/windowsIcons/897(16x16).png';
import computer from 'assets/windowsIcons/676(16x16).png';
import computerLarge from 'assets/windowsIcons/676(32x32).png';
import notepad from 'assets/windowsIcons/327(16x16).png';
import notepadLarge from 'assets/windowsIcons/327(32x32).png';
import folderSmall from 'assets/windowsIcons/318(16x16).png';
import spiderIcon from 'assets/windowsIcons/spider.png';
import binEmpty from 'assets/harness/recycle-empty.png';
import binFull from 'assets/harness/recycle-full.png';
import { harnessSettings, harnessPrograms, computerComponent, folderComponent, spiderComponent, binComponent, askComponent, sessionComponent } from 'harness';

// The desktop opens on the Task window when apps.json has one, and empty otherwise.
export const defaultAppState = harnessSettings.task ? [{ ...harnessSettings.task, id: 0, zIndex: 0 }] : [];

// Every program that can sit on the desktop. `on`: it is there until you remove it. Anything else can be added
// from the desktop's right-click menu. The Recycle Bin always stays.
export const catalog = [
  ...harnessPrograms,
  { key: 'xp:computer', icon: computerLarge, title: 'My Computer', component: computerComponent, on: true },
  { key: 'xp:notepad', icon: notepadLarge, title: 'Notepad', component: Notepad, on: true },
  { key: 'xp:spider', icon: spiderIcon, title: 'Spider Solitaire', component: spiderComponent, on: false },
  { key: 'xp:minesweeper', icon: mine, title: 'Minesweeper', component: Minesweeper, on: false },
  { key: 'xp:recycle', icon: binEmpty, title: 'Recycle Bin', component: binComponent, on: true, fixed: true },
];
export const binIcons = { empty: binEmpty, full: binFull };

/** layout: { removed, added } as saved. Returns the keys of the programs on the desktop, in catalog order. */
export const shownKeys = layout =>
  catalog.filter(p => p.fixed || (p.on ? !layout.removed.includes(p.key) : layout.added.includes(p.key))).map(p => p.key);
export const iconsFor = keys =>
  catalog.filter(p => keys.includes(p.key)).map(p => ({ id: p.key, icon: p.icon, title: p.title, component: p.component, fixed: !!p.fixed, isFocus: false }));

export const defaultIconState = iconsFor(shownKeys({ removed: [], added: [] }));

export const appSettings = {
  Minesweeper: {
    header: {
      icon: mine,
      title: 'Minesweeper',
    },
    component: Minesweeper,
    defaultSize: {
      width: 0,
      height: 0,
    },
    defaultOffset: {
      x: 190,
      y: 180,
    },
    resizable: false,
    minimized: false,
    maximized: false,
    multiInstance: true,
  },
  Error: {
    header: {
      icon: error,
      title: 'C:\\',
      buttons: ['close'],
      noFooterWindow: true,
    },
    component: ErrorBox,
    defaultSize: {
      width: 380,
      height: 0,
    },
    defaultOffset: {
      x: window.innerWidth / 2 - 190,
      y: window.innerHeight / 2 - 60,
    },
    resizable: false,
    minimized: false,
    maximized: false,
    multiInstance: true,
  },
  'My Computer': {
    header: { icon: computer, title: 'My Computer' },
    component: computerComponent,
    defaultSize: { width: Math.min(820, window.innerWidth - 60), height: Math.min(600, window.innerHeight - 80) },
    defaultOffset: { x: 250, y: 30 },
    resizable: true,
    minimized: false,
    maximized: false,
    multiInstance: false,
  },
  Folder: {
    header: { icon: folderSmall, title: 'Desktop' },
    component: folderComponent,
    defaultSize: { width: Math.min(680, window.innerWidth - 60), height: Math.min(460, window.innerHeight - 80) },
    defaultOffset: { x: 290, y: 70 },
    resizable: true,
    minimized: false,
    maximized: false,
    multiInstance: true,
  },
  Notepad: {
    header: {
      icon: notepad,
      title: 'Untitled - Notepad',
    },
    component: Notepad,
    defaultSize: {
      width: 660,
      height: 500,
    },
    defaultOffset: {
      x: 270,
      y: 60,
    },
    resizable: true,
    minimized: false,
    maximized: window.innerWidth < 800,
    multiInstance: true,
  },
  'Spider Solitaire': {
    header: { icon: spiderIcon, title: 'Spider Solitaire' },
    component: spiderComponent,
    defaultSize: { width: Math.min(820, window.innerWidth - 60), height: Math.min(600, window.innerHeight - 80) },
    defaultOffset: { x: 230, y: 24 },
    resizable: true,
    minimized: false,
    maximized: false,
    multiInstance: false,
  },
  'Recycle Bin': {
    header: { icon: binEmpty, title: 'Recycle Bin' },
    component: binComponent,
    defaultSize: { width: Math.min(640, window.innerWidth - 60), height: Math.min(420, window.innerHeight - 80) },
    defaultOffset: { x: 300, y: 90 },
    resizable: true,
    minimized: false,
    maximized: false,
    multiInstance: false,
  },
  Session: {
    header: { icon: notepad, title: 'Session' },
    component: sessionComponent,
    defaultSize: { width: Math.min(620, window.innerWidth - 60), height: Math.min(640, window.innerHeight - 80) },
    defaultOffset: { x: 320, y: 40 },
    resizable: true,
    minimized: false,
    maximized: false,
    multiInstance: true,
  },
  Ask: {
    header: { icon: error, title: 'Harness XP', buttons: ['close'], noFooterWindow: true },
    component: askComponent,
    defaultSize: { width: 0, height: 0 },
    defaultOffset: { x: window.innerWidth / 2 - 190, y: window.innerHeight / 2 - 90 },
    resizable: false,
    minimized: false,
    maximized: false,
    multiInstance: true,
  },
};

export { Minesweeper, ErrorBox, Notepad };
