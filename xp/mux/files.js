// The XP desktop's own files. The desktop is a real folder on disk (data\desktop): a text document made on the XP
// desktop is a real .txt there, a folder is a real folder, and a task can be pointed at any of it.
// Every path the page sends is relative to that folder and is refused if it would leave it.
// Deleting moves things to the Recycle Bin (data\recycle); they stay there until restored or the bin is emptied.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const BAD = /[<>:"/\\|?*\x00-\x1f]/g;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

class Files {
  /** root: the folder shown as the XP desktop. bin: where deleted things go. */
  constructor(root, bin) {
    this.root = path.resolve(root);
    this.bin = path.resolve(bin);
    fs.mkdirSync(this.root, { recursive: true });
  }

  /** Absolute path for a relative one, or null if it points outside the desktop folder. */
  abs(rel) {
    const p = path.resolve(this.root, String(rel || '').replace(/^[\\/]+/, ''));
    if (p !== this.root && !p.startsWith(this.root + path.sep)) return null;
    return p;
  }

  rel(abs) {
    return path.relative(this.root, abs).split(path.sep).join('/');
  }

  static cleanName(name) {
    const n = String(name || '')
      .replace(BAD, '')
      .replace(/[. ]+$/, '')
      .trim()
      .slice(0, 120);
    return n && !RESERVED.test(n) ? n : '';
  }

  /** "New Folder", then "New Folder (2)" ... the way Windows names them. */
  freeName(dir, base, ext = '') {
    let name = `${base}${ext}`;
    for (let i = 2; fs.existsSync(path.join(dir, name)); i += 1) name = `${base} (${i})${ext}`;
    return name;
  }

  list(rel = '') {
    const dir = this.abs(rel);
    if (!dir) return { error: 'That folder is outside the desktop.' };
    let names;
    try {
      names = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return { error: 'That folder was not found.' };
    }
    const entries = names
      .filter((e) => !e.name.startsWith('.'))
      .map((e) => {
        const full = path.join(dir, e.name);
        let st = null;
        try {
          st = fs.statSync(full);
        } catch {
          st = null;
        }
        return { name: e.name, path: this.rel(full), kind: e.isDirectory() ? 'folder' : 'file', size: st && !e.isDirectory() ? st.size : 0, modified: st ? st.mtimeMs : 0 };
      })
      .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) : a.kind === 'folder' ? -1 : 1));
    return { path: this.rel(dir), entries };
  }

  create(rel, kind) {
    const dir = this.abs(rel);
    if (!dir || !fs.existsSync(dir)) return { error: 'That folder was not found.' };
    const name = kind === 'folder' ? this.freeName(dir, 'New Folder') : this.freeName(dir, 'New Text Document', '.txt');
    const full = path.join(dir, name);
    try {
      if (kind === 'folder') fs.mkdirSync(full);
      else fs.writeFileSync(full, '', { flag: 'wx' });
    } catch (err) {
      return { error: `Could not create it: ${err.message}` };
    }
    return { name, path: this.rel(full), kind: kind === 'folder' ? 'folder' : 'file' };
  }

  rename(rel, newName) {
    const from = this.abs(rel);
    if (!from || from === this.root || !fs.existsSync(from)) return { error: 'That item was not found.' };
    const name = Files.cleanName(newName);
    if (!name) return { error: 'A file name cannot be empty or contain any of these characters: \\ / : * ? " < > |' };
    const to = path.join(path.dirname(from), name);
    if (to.toLowerCase() === from.toLowerCase() && to !== from) {
      fs.renameSync(from, to); // only the letter case changes
      return { name, path: this.rel(to) };
    }
    if (to === from) return { name, path: this.rel(to) };
    if (fs.existsSync(to)) return { error: `There is already something named "${name}" here.` };
    try {
      fs.renameSync(from, to);
    } catch (err) {
      return { error: `Could not rename it: ${err.message}` };
    }
    return { name, path: this.rel(to) };
  }

  /** Moves a file or folder into another folder of the desktop (dropping an icon on a folder). */
  move(rel, destRel) {
    const from = this.abs(rel);
    const dir = this.abs(destRel);
    if (!from || from === this.root || !fs.existsSync(from)) return { error: 'That item was not found.' };
    if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return { error: 'That folder was not found.' };
    if (dir === from || dir.startsWith(from + path.sep)) return { error: 'A folder cannot be moved into itself.' };
    if (path.dirname(from) === dir) return { ok: true, path: this.rel(from) };
    const ext = fs.statSync(from).isDirectory() ? '' : path.extname(from);
    const to = path.join(dir, this.freeName(dir, path.basename(from, ext), ext));
    try {
      fs.renameSync(from, to);
    } catch (err) {
      return { error: `Could not move it: ${err.message}` };
    }
    return { ok: true, path: this.rel(to) };
  }

  // ---------------------------------------------------------------- the Recycle Bin

  index() {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.bin, '.index.json'), 'utf8'));
    } catch {
      return {};
    }
  }

  saveIndex(index) {
    fs.mkdirSync(this.bin, { recursive: true });
    fs.writeFileSync(path.join(this.bin, '.index.json'), JSON.stringify(index, null, 1));
  }

  /** Moves the item to the Recycle Bin and remembers where it came from. Nothing is destroyed. */
  remove(rel) {
    const from = this.abs(rel);
    if (!from || from === this.root || !fs.existsSync(from)) return { error: 'That item was not found.' };
    try {
      fs.mkdirSync(this.bin, { recursive: true });
      const id = `${new Date().toISOString().replace(/[:.]/g, '-')} ${path.basename(from)}`;
      const to = path.join(this.bin, id);
      const kind = fs.statSync(from).isDirectory() ? 'folder' : 'file';
      fs.renameSync(from, to);
      const index = this.index();
      index[id] = { name: path.basename(from), from: this.rel(path.dirname(from)), kind, at: Date.now() };
      this.saveIndex(index);
      return { ok: true, movedTo: to, id };
    } catch (err) {
      return { error: `Could not delete it: ${err.message}` };
    }
  }

  binList() {
    let names = [];
    try {
      names = fs.readdirSync(this.bin).filter((n) => !n.startsWith('.'));
    } catch {
      return [];
    }
    const index = this.index();
    return names
      .map((id) => {
        const meta = index[id] || {};
        let st = null;
        try {
          st = fs.statSync(path.join(this.bin, id));
        } catch {
          st = null;
        }
        // Things binned before the index existed are named "<time stamp> <name>".
        const name = meta.name || id.replace(/^\d{4}-\d{2}-\d{2}T[\d-]+Z /, '');
        return { id, name, from: meta.from || '', kind: meta.kind || (st && st.isDirectory() ? 'folder' : 'file'), at: meta.at || (st ? st.mtimeMs : 0), size: st && !st.isDirectory() ? st.size : 0 };
      })
      .sort((a, b) => b.at - a.at);
  }

  binPath(id) {
    const p = path.resolve(this.bin, String(id || ''));
    return p.startsWith(this.bin + path.sep) && path.dirname(p) === this.bin && !path.basename(p).startsWith('.') && fs.existsSync(p) ? p : null;
  }

  /** Puts it back where it was (or on the desktop if that folder is gone), never over something else. */
  binRestore(id) {
    const from = this.binPath(id);
    if (!from) return { error: 'That item is not in the Recycle Bin.' };
    const item = this.binList().find((x) => x.id === id);
    let dir = this.abs(item.from) || this.root;
    if (!fs.existsSync(dir)) dir = this.root;
    const ext = item.kind === 'folder' ? '' : path.extname(item.name);
    const to = path.join(dir, this.freeName(dir, path.basename(item.name, ext), ext));
    try {
      fs.renameSync(from, to);
    } catch (err) {
      return { error: `Could not restore it: ${err.message}` };
    }
    const index = this.index();
    delete index[id];
    this.saveIndex(index);
    return { ok: true, path: this.rel(to), folder: this.rel(dir) };
  }

  /** Deletes one item from the Recycle Bin for good. */
  binPurge(id) {
    const p = this.binPath(id);
    if (!p) return { error: 'That item is not in the Recycle Bin.' };
    try {
      fs.rmSync(p, { recursive: true, force: true });
    } catch (err) {
      return { error: `Could not delete it: ${err.message}` };
    }
    const index = this.index();
    delete index[id];
    this.saveIndex(index);
    return { ok: true };
  }

  /** Empties the Recycle Bin. This is the one place files are really deleted. */
  binEmpty() {
    let n = 0;
    for (const item of this.binList()) if (this.binPurge(item.id).ok) n += 1;
    return { ok: true, removed: n };
  }

  read(rel, maxBytes = 2 * 1024 * 1024) {
    const file = this.abs(rel);
    if (!file) return { error: 'That file is outside the desktop.' };
    try {
      const st = fs.statSync(file);
      if (st.isDirectory()) return { error: 'That is a folder.' };
      if (st.size > maxBytes) return { error: `That file is too large to open in Notepad (${Math.round(st.size / 1024)} KB).` };
      return { name: path.basename(file), path: this.rel(file), text: fs.readFileSync(file, 'utf8') };
    } catch {
      return { error: 'That file was not found.' };
    }
  }

  write(rel, text) {
    const file = this.abs(rel);
    if (!file || file === this.root) return { error: 'That file is outside the desktop.' };
    try {
      if (fs.existsSync(file) && fs.statSync(file).isDirectory()) return { error: 'That is a folder.' };
      fs.writeFileSync(file, String(text));
      return { ok: true, name: path.basename(file), path: this.rel(file) };
    } catch (err) {
      return { error: `Could not save it: ${err.message}` };
    }
  }

  /** Save As: a new file, named by the user, in the given folder. */
  saveAs(relDir, name, text) {
    const dir = this.abs(relDir);
    if (!dir || !fs.existsSync(dir)) return { error: 'That folder was not found.' };
    let clean = Files.cleanName(name);
    if (!clean) return { error: 'Type a file name.' };
    if (!/\.[A-Za-z0-9]{1,8}$/.test(clean)) clean += '.txt';
    return this.write(this.rel(path.join(dir, clean)), text);
  }
}

module.exports = { Files };
