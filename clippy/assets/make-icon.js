// Builds Clippy's tray and window icons from frame 0 of clippyjs's sprite map (his resting pose). tools/setup.js
// runs it, after it has put the clippyjs package in ui/vendor/clippyjs. By hand, from the clippy folder:
//   set ELECTRON_RUN_AS_NODE= & ..\xp\node_modules\electron\dist\electron.exe assets\make-icon.js
// A tiny Electron program with no window at all: nativeImage does the cropping and scaling.
// Output in assets\: clippy.png (32 px), clippy@2x.png (64 px), clippy-256.png, clippy.ico (16 to 256 px) and
// title-16.txt (a data URL of the 32 px image for the CSS title bars, which may only load clippy://ui files or
// data: images). The artwork is Microsoft's: these files stay on this PC and are not part of the repository.
'use strict';

const { app, nativeImage } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const OUT = __dirname;
const MAP = path.join(__dirname, '..', 'ui', 'vendor', 'clippyjs', 'agents', 'clippy', 'map.mjs');
const FRAME = { x: 0, y: 0, width: 124, height: 93 }; // agent.mjs framesize; frame 0 sits at the top left
const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];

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

/** The smallest box holding every visible pixel of a BGRA bitmap. */
function visibleBox(px, width, height) {
  let x0 = width, y0 = height, x1 = -1, y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (px[(y * width + x) * 4 + 3] > 16) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

/** The sprite centred on a transparent square with a one-pixel margin, blown up by whole pixels (stays crisp). */
function squareAndScale(px, width, box, factor) {
  const side = Math.max(box.width, box.height) + 2;
  const big = side * factor;
  const out = Buffer.alloc(big * big * 4);
  const ox = Math.floor((side - box.width) / 2);
  const oy = Math.floor((side - box.height) / 2);
  for (let y = 0; y < box.height; y++) {
    for (let x = 0; x < box.width; x++) {
      const s = ((box.y + y) * width + (box.x + x)) * 4;
      for (let dy = 0; dy < factor; dy++) {
        for (let dx = 0; dx < factor; dx++) {
          const d = (((oy + y) * factor + dy) * big + (ox + x) * factor + dx) * 4;
          px.copy(out, d, s, s + 4);
        }
      }
    }
  }
  return nativeImage.createFromBitmap(out, { width: big, height: big });
}

// A problem is a line of text and exit code 1, never Electron's error box on the screen.
process.on('uncaughtException', (err) => {
  console.error(String((err && err.stack) || err));
  app.exit(1);
});

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'clippy-icon-'));
app.setPath('userData', scratch);
app.disableHardwareAcceleration();
// Nothing here needs the network: Electron gets no way out.
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
app.commandLine.appendSwitch('disable-background-networking');
app.on('quit', () => {
  try {
    fs.rmSync(scratch, { recursive: true, force: true });
  } catch {
    /* still in use: the temp folder is cleaned by Windows in time */
  }
});
app.whenReady().then(() => {
  try {
    if (!fs.existsSync(MAP)) throw new Error(`The sprite map is not there: ${MAP}\nRun: node tools\\setup.js`);
    const src = fs.readFileSync(MAP, 'utf8');
    const m = src.match(/"data:image\/png;base64,([^"]+)"/);
    if (!m) throw new Error('No PNG data URL found in ' + MAP);
    const sheet = nativeImage.createFromBuffer(Buffer.from(m[1], 'base64'));
    const frame = sheet.crop(FRAME);
    const { width, height } = frame.getSize();
    const px = frame.toBitmap();
    const box = visibleBox(px, width, height);
    if (!box) throw new Error('Frame 0 is empty');
    // Whole-pixel blow-up first, then one smooth step down to each size: small sizes stay sharp, big ones are not mush.
    const base = squareAndScale(px, width, box, 3);
    const at = (size) => base.resize({ width: size, height: size, quality: 'best' });
    const images = SIZES.map((size) => ({ size, png: at(size).toPNG() }));
    fs.writeFileSync(path.join(OUT, 'clippy.png'), at(32).toPNG());
    fs.writeFileSync(path.join(OUT, 'clippy@2x.png'), at(64).toPNG());
    fs.writeFileSync(path.join(OUT, 'clippy-256.png'), at(256).toPNG());
    fs.writeFileSync(path.join(OUT, 'clippy.ico'), packIco(images));
    fs.writeFileSync(path.join(OUT, 'title-16.txt'), 'data:image/png;base64,' + at(32).toPNG().toString('base64'));
    console.log(`sheet ${JSON.stringify(sheet.getSize())}, frame 0 visible box ${JSON.stringify(box)}, wrote ${SIZES.length} icon sizes`);
  } catch (err) {
    console.error(String((err && err.stack) || err));
    process.exitCode = 1;
  }
  app.quit();
});
