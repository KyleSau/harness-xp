// Unit tests for the XP desktop's own files: real files in one folder, never outside it, deleted to a Recycle Bin.
// node --test test/files.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Files } = require('../mux/files');

/** A temp folder that goes away when the test ends. */
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hxp-files-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
};

test('desktop files: real files, named like Windows, never outside the folder, deleted to a bin', (t) => {
  const dir = tmp(t);
  const f = new Files(path.join(dir, 'desktop'), path.join(dir, 'recycle'));
  assert.equal(f.create('', 'file').name, 'New Text Document.txt');
  assert.equal(f.create('', 'file').name, 'New Text Document (2).txt');
  assert.equal(f.create('', 'folder').name, 'New Folder');
  assert.equal(f.rename('New Folder', 'Work').path, 'Work');
  assert.match(f.rename('New Text Document.txt', 'Work').error, /already something named/);
  assert.match(f.rename('New Text Document.txt', 'a/b?.txt').name, /^ab\.txt$/);
  assert.match(f.rename('ab.txt', '   ').error, /cannot be empty/);
  assert.ok(f.write('Work/notes.txt', 'hello').ok);
  assert.equal(f.read('Work/notes.txt').text, 'hello');
  assert.deepEqual(
    f.list('').entries.map((e) => `${e.kind}:${e.name}`),
    ['folder:Work', 'file:ab.txt', 'file:New Text Document (2).txt'],
  );
  assert.equal(f.saveAs('Work', 'plan', 'x').path, 'Work/plan.txt');
  // Nothing reaches outside the desktop folder.
  assert.equal(f.abs('../secret.txt'), null);
  assert.equal(f.abs('Work/../../x'), null);
  assert.equal(f.abs('C:\\Windows\\win.ini'), null);
  assert.match(f.read('..\\..\\Windows\\win.ini').error, /outside/);
  assert.match(f.write('../x.txt', 'no').error, /outside/);
  assert.match(f.list('../').error, /outside/);
  assert.ok(f.remove('').error, 'the desktop itself cannot be deleted');
  // Delete moves to the bin.
  const gone = f.remove('Work');
  assert.ok(gone.ok && fs.existsSync(path.join(gone.movedTo, 'notes.txt')));
  assert.ok(!fs.existsSync(path.join(dir, 'desktop', 'Work')));
  assert.equal(Files.cleanName('CON'), '');
  assert.equal(Files.cleanName('report. '), 'report');
});

test('recycle bin: things come back where they were, and are deleted only when asked', (t) => {
  const dir = tmp(t);
  const f = new Files(path.join(dir, 'desktop'), path.join(dir, 'recycle'));
  fs.mkdirSync(path.join(dir, 'desktop', 'Work'));
  f.write('Work/a.txt', 'A');
  f.write('b.txt', 'B');
  const one = f.remove('Work/a.txt');
  const two = f.remove('b.txt');
  assert.deepEqual(f.binList().map((x) => `${x.name}|${x.from}|${x.kind}`).sort(), ['a.txt|Work|file', 'b.txt||file']);
  // Something new took the old name: the restored file must not replace it.
  f.write('Work/a.txt', 'NEW');
  const back = f.binRestore(one.id);
  assert.equal(back.path, 'Work/a (2).txt');
  assert.equal(f.read('Work/a (2).txt').text, 'A');
  assert.equal(f.read('Work/a.txt').text, 'NEW');
  // Its folder is gone: it comes back on the desktop.
  const three = f.remove('Work/a (2).txt');
  fs.rmSync(path.join(dir, 'desktop', 'Work'), { recursive: true });
  assert.equal(f.binRestore(three.id).path, 'a (2).txt');
  assert.match(f.binRestore('nope').error, /not in the Recycle Bin/);
  assert.match(f.binPurge('../desktop/a (2).txt').error, /not in the Recycle Bin/);
  assert.ok(fs.existsSync(path.join(dir, 'desktop', 'a (2).txt')));
  assert.equal(f.binPurge(two.id).ok, true);
  assert.deepEqual(f.binList(), []);
  f.remove('a (2).txt');
  assert.equal(f.binEmpty().removed, 1);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'recycle')).filter((n) => !n.startsWith('.')), []);
});

test('moving into folders: never into itself, never over something else', (t) => {
  const dir = tmp(t);
  const f = new Files(path.join(dir, 'desktop'), path.join(dir, 'recycle'));
  f.create('', 'folder');
  f.write('note.txt', 'n');
  assert.equal(f.move('note.txt', 'New Folder').path, 'New Folder/note.txt');
  assert.match(f.move('New Folder', 'New Folder').error, /into itself/);
  assert.match(f.move('New Folder/note.txt', '../..').error, /folder was not found/);
  assert.match(f.move('gone.txt', 'New Folder').error, /not found/);
  // Dropped where it already is: nothing changes.
  assert.deepEqual(f.move('New Folder/note.txt', 'New Folder'), { ok: true, path: 'New Folder/note.txt' });
  // A second file of the same name gets a name of its own instead of replacing the first.
  f.write('note.txt', 'second');
  assert.equal(f.move('note.txt', 'New Folder').path, 'New Folder/note (2).txt');
  assert.equal(f.read('New Folder/note.txt').text, 'n');
  // A file is not a place to move things into.
  f.write('other.txt', 'o');
  assert.match(f.move('other.txt', 'New Folder/note.txt').error, /folder was not found/);
});

test('Notepad: a folder is not a file, a huge file is not opened, and Save As names the file safely', (t) => {
  const dir = tmp(t);
  const f = new Files(path.join(dir, 'desktop'), path.join(dir, 'recycle'));
  f.create('', 'folder');
  assert.match(f.read('New Folder').error, /is a folder/);
  assert.match(f.write('New Folder', 'x').error, /is a folder/);
  assert.match(f.read('nothing.txt').error, /not found/);
  f.write('big.txt', 'x'.repeat(3000));
  assert.match(f.read('big.txt', 2048).error, /too large to open in Notepad \(3 KB\)/);
  assert.equal(f.read('big.txt').text.length, 3000);
  // Save As: .txt unless an extension was typed, and a name that tries to climb out stays one plain name.
  assert.equal(f.saveAs('', 'notes', 'a').path, 'notes.txt');
  assert.equal(f.saveAs('', 'notes.md', 'b').path, 'notes.md');
  assert.equal(f.saveAs('New Folder', '..\\..\\escape', 'c').path, 'New Folder/....escape');
  assert.match(f.saveAs('', '???', 'x').error, /Type a file name/);
  assert.match(f.saveAs('', 'con', 'x').error, /Type a file name/);
  assert.match(f.saveAs('nowhere', 'a', 'x').error, /folder was not found/);
  // Files whose names start with a dot are the desktop's own bookkeeping and are not shown.
  fs.writeFileSync(path.join(dir, 'desktop', '.layout'), '{}');
  assert.deepEqual(
    f.list('').entries.map((e) => e.name),
    ['New Folder', 'big.txt', 'notes.md', 'notes.txt'],
  );
});
