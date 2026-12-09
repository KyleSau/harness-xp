// Builds the app's icons. It runs as its own tiny Electron program with an off-screen page, so it works while
// Harness XP is open and never shows a window.
//
//   node_modules\electron\dist\electron.exe tools\make-icon.js --flag
//       The Windows XP flag: desktop\app-icon\icon.ico (16 to 256 px) and icon.png. It is made from the picture of
//       the flag in the desktop's source, which setup fetched. Setup runs this. The flag is Microsoft's, so it is
//       built on each PC and is never kept in the repository. The app uses it whenever it is there.
//
//   node_modules\electron\dist\electron.exe tools\make-icon.js
//       The app's own plain icon, a window with a small plan graph in it: icon.ico and icon.png, drawn from the SVG
//       below. These two are kept in the repository and are what the app shows before setup has run.
'use strict';

const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const FLAG = process.argv.includes('--flag');
const FLAG_SOURCE = path.join(ROOT, 'desktop', 'src', 'assets', 'windowsIcons', 'windows-off.png');
const FLAG_OUT = path.join(ROOT, 'desktop', 'app-icon');

const SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4a94f5"/><stop offset="1" stop-color="#1a4cb4"/></linearGradient>
    <linearGradient id="bar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2f6fe0"/><stop offset="1" stop-color="#1c49b0"/></linearGradient>
  </defs>
  <rect x="14" y="14" width="228" height="228" rx="46" fill="url(#bg)"/>
  <rect x="46" y="58" width="164" height="142" rx="13" fill="#f6f3e8"/>
  <path d="M46 71 a13 13 0 0 1 13 -13 h138 a13 13 0 0 1 13 13 v21 h-164 z" fill="url(#bar)"/>
  <circle cx="191" cy="75" r="7" fill="#e5553b"/>
  <path d="M94 148 L162 122 M94 148 L162 174" stroke="#5a6b85" stroke-width="8" stroke-linecap="round" fill="none"/>
  <circle cx="92" cy="148" r="17" fill="#2f6fe0"/>
  <circle cx="165" cy="121" r="14" fill="#3aa655"/>
  <circle cx="165" cy="175" r="14" fill="#f0a020"/>
</svg>`;

/** An .ico whose entries are PNG images (Windows Vista and later read these at every size). */
function packIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const dir = Buffer.alloc(16 * images.length);
  let offset = 6 + dir.length;
  images.forEach(({ size, png }, i) => {
    const o = i * 16;
    dir[o] = size >= 256 ? 0 : size;
    dir[o + 1] = size >= 256 ? 0 : size;
    dir.writeUInt16LE(1, o + 4); // planes
    dir.writeUInt16LE(32, o + 6); // bits per pixel
    dir.writeUInt32LE(png.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += png.length;
  });
  return Buffer.concat([header, dir, ...images.map((x) => x.png)]);
}

/** The plain icon: the SVG drawn once at 256 px, then made smaller for each size. */
async function plainImages(win) {
  const page = `<html><body style="margin:0;background:transparent;overflow:hidden">${SVG.replace('<svg ', '<svg width="256" height="256" ')}</body></html>`;
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`);
  await new Promise((r) => setTimeout(r, 400));
  const big = await win.webContents.capturePage({ x: 0, y: 0, width: 256, height: 256 });
  const base = big.resize({ width: 256, height: 256, quality: 'best' });
  return SIZES.map((size) => ({ size, png: (size === 256 ? base : base.resize({ width: size, height: size, quality: 'best' })).toPNG() }));
}

/**
 * The flag: the source picture is small (76 x 61) and not square, so each size is drawn straight from it, centred
 * on a see-through square. Sizes up to 64 px are the picture made smaller; the two big ones are it made larger.
 */
async function flagImages(win) {
  const source = `data:image/png;base64,${fs.readFileSync(FLAG_SOURCE).toString('base64')}`;
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent('<html><body></body></html>')}`);
  const urls = await win.webContents.executeJavaScript(
    `(async () => {
      const img = new Image();
      img.src = ${JSON.stringify(source)};
      await img.decode();
      return ${JSON.stringify(SIZES)}.map((size) => {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const g = canvas.getContext('2d');
        g.imageSmoothingEnabled = true;
        g.imageSmoothingQuality = 'high';
        const k = Math.min(size / img.naturalWidth, size / img.naturalHeight);
        const w = img.naturalWidth * k;
        const h = img.naturalHeight * k;
        g.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
        return canvas.toDataURL('image/png');
      });
    })()`,
    true,
  );
  return urls.map((url, i) => ({ size: SIZES[i], png: Buffer.from(String(url).split(',')[1], 'base64') }));
}

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'hxp-icon-')));
app.disableHardwareAcceleration();
app
  .whenReady()
  .then(async () => {
    if (FLAG && !fs.existsSync(FLAG_SOURCE)) throw new Error(`the flag's picture is not in the desktop's source (${FLAG_SOURCE}). Run the full setup first.`);
    const win = new BrowserWindow({ width: 256, height: 256, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
    const images = FLAG ? await flagImages(win) : await plainImages(win);
    const out = FLAG ? FLAG_OUT : ROOT;
    fs.mkdirSync(out, { recursive: true });
    const ico = packIco(images);
    fs.writeFileSync(path.join(out, 'icon.png'), images[images.length - 1].png);
    fs.writeFileSync(path.join(out, 'icon.ico'), ico); // written last: the app looks for this one
    console.log(`${path.relative(ROOT, path.join(out, 'icon.ico'))}: ${ico.length} bytes, ${images.length} sizes`);
    app.exit(0);
  })
  .catch((err) => {
    console.error(`The icon could not be built: ${String((err && err.message) || err)}`);
    app.exit(1);
  });
