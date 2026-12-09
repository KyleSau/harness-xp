// Claude Code sessions, as Claude Code keeps them: one .jsonl file per session under ~\.claude\projects\<folder>\.
// This lists them, reads the end of one as a conversation, follows it while something writes to it (VS Code, a
// terminal), and sends a reply by resuming the session headless. Files can be hundreds of megabytes, so only the
// end of a file is ever read.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runChild, claudeBase, claudeEnv, claudeHelp, toolNames, toolsOff } = require('./engines');

const CHUNK = 512 * 1024;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}...` : s);

/** Reads complete lines from the byte range ending at `end`. Returns { start, lines }: `start` is where they begin. */
function readLinesBefore(fd, end, bytes) {
  let want = bytes;
  for (;;) {
    const start = Math.max(0, end - want);
    const buf = Buffer.alloc(end - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    let from = 0;
    if (start > 0) {
      const nl = buf.indexOf(10);
      // One record can be larger than the chunk (a saved request). Then the chunk holds no whole line: either no
      // line break at all, or only the one that ends it. Read more until a whole line is in view.
      if (nl < 0 || nl + 1 >= buf.length) {
        if (want >= 64 * 1024 * 1024) return { start: nl < 0 ? start : end - 1, lines: [] };
        want *= 4;
        continue;
      }
      from = nl + 1;
    }
    const text = buf.toString('utf8', from);
    return { start: start + from, lines: text.split('\n').filter((l) => l.trim()) };
  }
}

const strip = (text) =>
  String(text || '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<ide_(selection|opened_file)>[\s\S]*?<\/ide_\1>/g, '')
    .replace(/<(local-command-[a-z]+|command-[a-z]+)>[\s\S]*?<\/\1>/g, '')
    .trim();

/** One line of the file -> what to show for it, or nothing. Sub-agent chatter and bookkeeping are left out. */
function toItems(line) {
  // Most lines are bookkeeping; only parse the ones that can be part of the conversation.
  if (!/"type":"(user|assistant)"/.test(line.slice(0, 4000)) && !/"type":"system"/.test(line.slice(0, 400))) return [];
  let j;
  try {
    j = JSON.parse(line);
  } catch {
    return [];
  }
  if (j.isSidechain || j.isMeta || !j.uuid) return [];
  const at = j.timestamp ? Date.parse(j.timestamp) : 0;
  if (j.type === 'system') return j.subtype === 'compact_boundary' ? [{ id: j.uuid, kind: 'note', text: 'Earlier conversation was summarized here.', at }] : [];
  const content = j.message && j.message.content;
  const out = [];
  if (j.type === 'user') {
    if (j.isCompactSummary) return [];
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
    const text = strip(blocks.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n'));
    const images = blocks.filter((b) => b && b.type === 'image').length;
    if (text || images) out.push({ id: j.uuid, kind: 'user', text: text || '', images, at });
    for (const b of blocks) if (b && b.type === 'tool_result' && b.is_error) out.push({ id: `${j.uuid}:${b.tool_use_id}`, kind: 'tool-error', text: clip(typeof b.content === 'string' ? b.content : JSON.stringify(b.content || ''), 300), at });
    return out;
  }
  if (j.type === 'assistant' && Array.isArray(content)) {
    content.forEach((b, i) => {
      if (!b) return;
      if (b.type === 'text' && b.text && b.text.trim()) out.push({ id: `${j.uuid}:${i}`, kind: 'assistant', text: b.text, at, model: j.message.model });
      else if (b.type === 'tool_use') {
        const input = b.input || {};
        const what = input.description || input.command || input.file_path || input.pattern || input.query || input.prompt || input.url || input.skill || '';
        out.push({ id: `${j.uuid}:${i}`, kind: 'tool', name: String(b.name || 'tool'), text: clip(String(what).replace(/\s+/g, ' '), 220), at });
      }
    });
  }
  return out;
}

function meta(lines) {
  const info = {};
  const field = (line, key) => {
    try {
      return JSON.parse(line)[key];
    } catch {
      return undefined; // a cut line
    }
  };
  // Newest line first. A name the person gave the session wins over the one Claude Code wrote, even when it is
  // the older of the two, so the search goes on through every line in hand until that name is found.
  for (let i = lines.length - 1; i >= 0 && !(info.custom && info.cwd); i -= 1) {
    const l = lines[i];
    if (l.startsWith('{"type":"ai-title"')) {
      if (!info.title) info.title = field(l, 'aiTitle');
    } else if (l.startsWith('{"type":"custom-title"')) {
      if (!info.custom) info.custom = field(l, 'customTitle');
    } else if (l.startsWith('{"type":"last-prompt"')) {
      if (!info.prompt) info.prompt = field(l, 'lastPrompt');
    } else if (!info.cwd) {
      const m = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(l.slice(0, 6000));
      if (m) {
        try {
          info.cwd = JSON.parse(`"${m[1]}"`);
        } catch {
          /* a cut line */
        }
      }
    }
  }
  // A session with no title yet (a short headless run, say) is named by what was asked in it.
  if (!info.title && !info.custom && !info.prompt) {
    for (const l of lines) {
      const said = l.length < 200_000 ? toItems(l).find((x) => x.kind === 'user' && x.text) : null;
      if (said) {
        info.prompt = said.text;
        break;
      }
    }
  }
  return info;
}

class Sessions {
  /** opts: { root?, claudePath, permissionMode?, mcp?, disallowed?, hide?: RegExp (project folders to leave out), activeMs? } */
  constructor(opts = {}) {
    this.root = opts.root || path.join(os.homedir(), '.claude', 'projects');
    this.claudePath = opts.claudePath;
    this.run = { claudePath: opts.claudePath, permissionMode: opts.permissionMode, mcp: opts.mcp, help: opts.help };
    this.disallowed = toolNames(opts.disallowed);
    this.hide = opts.hide || null;
    this.activeMs = opts.activeMs || 90_000;
    this.titles = new Map(); // file -> { mtime, info }
    this.sending = new Map(); // key -> AbortController
  }

  file(project, id) {
    if (!/^[\w.-]{1,200}$/.test(String(project)) || !ID.test(String(id))) return null;
    const f = path.join(this.root, project, `${id}.jsonl`);
    return f.startsWith(this.root + path.sep) ? f : null;
  }

  info(file, st) {
    const hit = this.titles.get(file);
    if (hit && hit.mtime === st.mtimeMs) return hit.info;
    let info = {};
    let fd;
    try {
      fd = fs.openSync(file, 'r');
      let end = st.size;
      // Titles are written often, so the end of the file nearly always has one; look a little further if not.
      for (let i = 0; i < 4 && end > 0 && !(info.title && info.cwd); i += 1) {
        const r = readLinesBefore(fd, end, CHUNK);
        info = { ...meta(r.lines), ...Object.fromEntries(Object.entries(info).filter(([, v]) => v)) };
        end = r.start;
      }
    } catch {
      info = {};
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
    this.titles.set(file, { mtime: st.mtimeMs, info });
    return info;
  }

  /** The most recently used sessions, newest first. */
  list(limit = 80) {
    const rows = [];
    let dirs = [];
    try {
      dirs = fs.readdirSync(this.root, { withFileTypes: true }).filter((d) => d.isDirectory());
    } catch {
      return [];
    }
    for (const d of dirs) {
      if (this.hide && this.hide.test(d.name)) continue;
      let names = [];
      try {
        names = fs.readdirSync(path.join(this.root, d.name));
      } catch {
        continue;
      }
      for (const n of names) {
        if (!n.endsWith('.jsonl') || !ID.test(n.slice(0, -6))) continue;
        try {
          const st = fs.statSync(path.join(this.root, d.name, n));
          if (st.size > 0) rows.push({ project: d.name, id: n.slice(0, -6), at: st.mtimeMs, size: st.size, st });
        } catch {
          /* gone */
        }
      }
    }
    rows.sort((a, b) => b.at - a.at);
    const now = Date.now();
    return rows.slice(0, limit).map((r) => {
      const info = this.info(path.join(this.root, r.project, `${r.id}.jsonl`), r.st);
      const cwd = info.cwd || '';
      return {
        project: r.project,
        id: r.id,
        at: r.at,
        size: r.size,
        title: info.custom || info.title || (info.prompt ? clip(info.prompt.replace(/\s+/g, ' '), 60) : 'Untitled session'),
        cwd,
        folder: cwd ? cwd.split(/[\\/]/).filter(Boolean).slice(-1)[0] : r.project,
        active: now - r.at < this.activeMs,
        sending: this.sending.has(`${r.project}/${r.id}`),
      };
    });
  }

  /**
   * The conversation that ends at byte `before` (the end of the file when left out), at least `want` items of it.
   * Returns { items, start, size, title, cwd }: pass `start` back as `before` to read further up.
   */
  read(project, id, { before, want = 60 } = {}) {
    const file = this.file(project, id);
    if (!file) return { error: 'That session was not found.' };
    let fd;
    try {
      const st = fs.statSync(file);
      fd = fs.openSync(file, 'r');
      let end = before === undefined || before === null ? st.size : Math.max(0, Math.min(Number(before) || 0, st.size));
      let items = [];
      let read = 0;
      while (end > 0 && items.length < want && read < 24 * 1024 * 1024) {
        const r = readLinesBefore(fd, end, CHUNK);
        if (r.start >= end) break;
        read += end - r.start;
        items = [...r.lines.flatMap(toItems), ...items];
        end = r.start;
      }
      const info = this.info(file, st);
      return { items, start: end, size: st.size, title: info.custom || info.title || 'Untitled session', cwd: info.cwd || '', active: Date.now() - st.mtimeMs < this.activeMs };
    } catch (err) {
      return { error: `That session could not be read: ${err.message}` };
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  /** Calls onItems(items, size) whenever the session file grows. Returns a function that stops watching. */
  follow(project, id, from, onItems, everyMs = 1000) {
    const file = this.file(project, id);
    if (!file) return () => {};
    let offset = Number(from) || 0;
    let rest = '';
    let busy = false;
    const tick = () => {
      if (busy) return;
      busy = true;
      fs.stat(file, (err, st) => {
        if (err || st.size <= offset) {
          if (!err && st.size < offset) offset = st.size; // the file was rewritten
          busy = false;
          return;
        }
        const length = Math.min(st.size - offset, 8 * 1024 * 1024);
        fs.open(file, 'r', (e2, fd) => {
          if (e2) {
            busy = false;
            return;
          }
          const buf = Buffer.alloc(length);
          fs.read(fd, buf, 0, length, offset, (e3, n) => {
            fs.close(fd, () => {});
            busy = false;
            if (e3 || !n) return;
            offset += n;
            const text = rest + buf.toString('utf8', 0, n);
            const cut = text.lastIndexOf('\n');
            rest = cut < 0 ? text : text.slice(cut + 1);
            if (cut < 0) return;
            const items = text.slice(0, cut).split('\n').filter((l) => l.trim()).flatMap(toItems);
            if (items.length) onItems(items, offset);
          });
        });
      });
    };
    const timer = setInterval(tick, everyMs);
    return () => clearInterval(timer);
  }

  /**
   * Sends a message into a session by resuming it headless in its own folder.
   * opts: { project, id, text, model?, effort?, fork?, force? }. Resolves { ok, sessionId?, error?, busy? }.
   * A session that something else wrote to moments ago is refused unless `force`: two programs writing one
   * session at the same time can tangle it. `fork` answers in a copy and leaves the original alone.
   */
  /** Why a reply cannot be sent right now, or null when it can. */
  precheck(opts) {
    const file = this.file(opts.project, opts.id);
    if (!file || !fs.existsSync(file)) return { error: 'That session was not found.' };
    if (!this.claudePath || !fs.existsSync(this.claudePath)) return { error: 'Claude Code was not found on this PC.' };
    if (!String(opts.text || '').trim()) return { error: 'Type a message first.' };
    if (this.sending.has(`${opts.project}/${opts.id}`)) return { error: 'A reply from here is already running in this session.' };
    const st = fs.statSync(file);
    if (!opts.fork && !opts.force && Date.now() - st.mtimeMs < this.activeMs) {
      return { busy: true, error: 'This session was active a moment ago, probably in VS Code. Wait until it stops there, or tick "Answer in a copy".' };
    }
    const info = this.info(file, st);
    if (!info.cwd || !fs.existsSync(info.cwd)) return { error: `The session's folder was not found${info.cwd ? ` (${info.cwd})` : ''}.` };
    return null;
  }

  async send(opts, onState = () => {}) {
    const no = this.precheck(opts);
    if (no) return no;
    const file = this.file(opts.project, opts.id);
    const text = String(opts.text || '').trim();
    const key = `${opts.project}/${opts.id}`;
    const info = this.info(file, fs.statSync(file));
    const help = typeof this.run.help === 'string' ? this.run.help : claudeHelp(this.claudePath);
    const args = ['-p', '--resume', opts.id, '--output-format', 'stream-json', '--verbose', ...claudeBase(this.run)];
    if (opts.fork) args.push('--fork-session');
    if (opts.model) args.push('--model', opts.model);
    if (opts.effort && (!help || help.includes('--effort'))) args.push('--effort', opts.effort);
    // A reply runs with the session's own tools, less the outward ones and what apps.json switches off.
    args.push('--disallowedTools', toolsOff(this.disallowed));
    const ctl = new AbortController();
    this.sending.set(key, ctl);
    onState({ key, state: 'running' });
    let final = null;
    let sessionId = null;
    try {
      const r = await runChild({
        cmd: this.claudePath,
        args,
        cwd: info.cwd,
        env: claudeEnv(),
        stdin: text,
        signal: ctl.signal,
        timeoutMs: 60 * 60_000,
        onLine(line) {
          try {
            const ev = JSON.parse(line);
            if (ev.type === 'system' && ev.subtype === 'init' && ev.session_id) sessionId = ev.session_id;
            if (ev.type === 'result') final = ev;
          } catch {
            /* not a record */
          }
        },
      });
      const ok = !!final && final.is_error !== true;
      const out = { ok, sessionId: (final && final.session_id) || sessionId || opts.id, error: ok ? undefined : clip(String((final && final.result) || r.stderr.trim() || 'Claude Code stopped without an answer.'), 400) };
      onState({ key, state: 'idle', ...out });
      return out;
    } catch (err) {
      const out = { ok: false, error: /cancelled/i.test(String(err.message)) ? 'Stopped.' : String(err.message || err) };
      onState({ key, state: 'idle', ...out });
      return out;
    } finally {
      this.sending.delete(key);
    }
  }

  stop(project, id) {
    const ctl = this.sending.get(`${project}/${id}`);
    if (ctl) ctl.abort();
    return !!ctl;
  }

  stopAll() {
    for (const ctl of this.sending.values()) ctl.abort();
  }
}

module.exports = { Sessions, toItems, readLinesBefore, strip };
