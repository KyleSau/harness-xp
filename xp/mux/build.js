// A new desktop build is made beside the one in use (desktop\build-next), so the app never has to be closed to
// build. The next time the app starts, the new one is picked up here: build-next becomes build, and the one it
// replaces is kept as build-old until the time after.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** Returns 'adopted', 'none' (nothing new waiting) or 'failed' (the build in place is kept). */
function adoptBuild(desktopDir) {
  const next = path.join(desktopDir, 'build-next');
  const cur = path.join(desktopDir, 'build');
  const old = path.join(desktopDir, 'build-old');
  // .ready is written last (tools\setup.js --build --next), so a build that is still being written is never taken.
  if (!fs.existsSync(path.join(next, '.ready')) || !fs.existsSync(path.join(next, 'index.html'))) return 'none';
  try {
    fs.rmSync(old, { recursive: true, force: true });
    if (fs.existsSync(cur)) fs.renameSync(cur, old);
    try {
      fs.renameSync(next, cur);
    } catch (err) {
      if (fs.existsSync(old) && !fs.existsSync(cur)) fs.renameSync(old, cur); // put the working one back
      throw err;
    }
    fs.rmSync(path.join(cur, '.ready'), { force: true });
    return 'adopted';
  } catch {
    return 'failed';
  }
}

module.exports = { adoptBuild };
