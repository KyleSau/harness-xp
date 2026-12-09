// Unit tests for taking up a desktop that was built while the app was open.  node --test test/build.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { adoptBuild } = require('../mux/build');

/** A temp folder that goes away when the test ends. */
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hxp-build-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
};
const builds = (dir) => ({
  put(name, text, ready) {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    fs.writeFileSync(path.join(dir, name, 'index.html'), text);
    if (ready) fs.writeFileSync(path.join(dir, name, '.ready'), 'x');
  },
  page: (name) => fs.readFileSync(path.join(dir, name, 'index.html'), 'utf8'),
});

test('a desktop built while the app was open is taken up at the next start, and only when it is finished', (t) => {
  const dir = tmp(t);
  const { put, page } = builds(dir);
  put('build', 'one');
  assert.equal(adoptBuild(dir), 'none');
  put('build-next', 'two', false); // still being written
  assert.equal(adoptBuild(dir), 'none');
  assert.equal(page('build'), 'one');
  put('build-next', 'two', true);
  assert.equal(adoptBuild(dir), 'adopted');
  assert.equal(page('build'), 'two');
  assert.equal(page('build-old'), 'one');
  assert.ok(!fs.existsSync(path.join(dir, 'build-next')) && !fs.existsSync(path.join(dir, 'build', '.ready')));
  assert.equal(adoptBuild(dir), 'none');
  put('build-next', 'three', true);
  assert.equal(adoptBuild(dir), 'adopted');
  assert.equal(page('build'), 'three');
  assert.equal(page('build-old'), 'two');
});

test('the very first build is taken up too, and a finished mark with no page behind it is not', (t) => {
  const dir = tmp(t);
  const { put, page } = builds(dir);
  assert.equal(adoptBuild(dir), 'none', 'nothing built yet');
  fs.mkdirSync(path.join(dir, 'build-next'));
  fs.writeFileSync(path.join(dir, 'build-next', '.ready'), 'x');
  assert.equal(adoptBuild(dir), 'none');
  put('build-next', 'one', true);
  assert.equal(adoptBuild(dir), 'adopted');
  assert.equal(page('build'), 'one');
  assert.ok(!fs.existsSync(path.join(dir, 'build-old')), 'there was nothing to keep');
});
