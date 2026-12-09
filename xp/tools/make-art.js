// Draws the few icons this app adds to the desktop (Recycle Bin empty and full, Task Manager) and saves them as PNG
// files in desktop-overlay\src\assets\harness. They are drawn here, from the SVG below. Runs as its own small
// off-screen Electron program; no window is shown.
//   node_modules\electron\dist\electron.exe tools\make-art.js
'use strict';

const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const OUT = path.join(__dirname, '..', 'desktop-overlay', 'src', 'assets', 'harness');
const SIZE = 64;

const BIN = (full) => `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="glass" x1="0" x2="1"><stop offset="0" stop-color="#86b2e6"/><stop offset=".42" stop-color="#eef6ff"/><stop offset="1" stop-color="#6f9cd6"/></linearGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f4f9ff"/><stop offset="1" stop-color="#a9c8ee"/></linearGradient>
  </defs>
  <ellipse cx="32" cy="57" rx="17" ry="3.2" fill="#000" opacity=".22"/>
  ${
    full
      ? `<path d="M19 21 L23 6 L31 12 L36 3 L41 13 L47 9 L46 22 Z" fill="#fff" stroke="#8d99ad" stroke-width="1.3" stroke-linejoin="round"/>
         <path d="M27 12 L30 20 M36 8 L35 20 M41 14 L40 21" stroke="#c3cbd8" stroke-width="1.1"/>`
      : ''
  }
  <path d="M13.5 20 L18 55 Q32 60.5 46 55 L50.5 20 Z" fill="url(#glass)" stroke="#34629f" stroke-width="2" stroke-linejoin="round" opacity=".94"/>
  <path d="M23.5 25 L25.5 54.5 M32 26 L32 56.5 M40.5 25 L38.5 54.5" stroke="#4f80c2" stroke-width="1.7" stroke-linecap="round" opacity=".75"/>
  <ellipse cx="32" cy="20" rx="19.5" ry="5.8" fill="url(#rim)" stroke="#34629f" stroke-width="2"/>
  <ellipse cx="32" cy="20.4" rx="14.6" ry="3.5" fill="${full ? '#e9eef6' : '#4f79b3'}" opacity="${full ? '.95' : '.6'}"/>
  <path d="M17 24 Q19 40 21 52" stroke="#fff" stroke-width="2" stroke-linecap="round" fill="none" opacity=".7"/>
</svg>`;

// Task Manager: a small screen with the green performance trace on it.
const TASK_MANAGER = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <defs>
    <linearGradient id="case" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f4f2e6"/><stop offset="1" stop-color="#bdb9a6"/></linearGradient>
  </defs>
  <rect x="7" y="12" width="52" height="42" rx="4" fill="#000" opacity=".2"/>
  <rect x="5" y="9" width="52" height="42" rx="4" fill="url(#case)" stroke="#6b6858" stroke-width="2"/>
  <rect x="10" y="14" width="42" height="30" fill="#000" stroke="#444" stroke-width="1.5"/>
  <path d="M10 24 H52 M10 34 H52 M20.500 14 V44 M31 14 V44 M41.500 14 V44" stroke="#0a6a34" stroke-width="1"/>
  <path d="M11 38 L17 36 L22 39 L27 27 L32 31 L37 19 L42 29 L47 24 L51 26" fill="none" stroke="#19ff3c" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>
  <rect x="24" y="52" width="14" height="4" fill="#8f8b78"/>
  <rect x="17" y="55.500" width="28" height="4" rx="1.500" fill="#d9d6c6" stroke="#6b6858" stroke-width="1.500"/>
</svg>`;

const ART = { 'recycle-empty': BIN(false), 'recycle-full': BIN(true), taskmgr: TASK_MANAGER };

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'hxp-art-')));
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const win = new BrowserWindow({ width: SIZE, height: SIZE, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
  for (const [name, svg] of Object.entries(ART)) {
    const page = `<html><body style="margin:0;background:transparent;overflow:hidden">${svg.replace('<svg ', `<svg width="${SIZE}" height="${SIZE}" `)}</body></html>`;
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`);
    await new Promise((r) => setTimeout(r, 300));
    const image = (await win.webContents.capturePage({ x: 0, y: 0, width: SIZE, height: SIZE })).resize({ width: SIZE, height: SIZE, quality: 'best' });
    fs.writeFileSync(path.join(OUT, `${name}.png`), image.toPNG());
    console.log(`${name}.png`);
  }
  app.quit();
});
