// What is running right now: every task the harness started, the model calls ("agents") inside each one, replies
// being written into Claude Code sessions, and the Claude Code programs alive on this PC whoever started them.
// The Task Manager window reads this, and can end any of it.
'use strict';

const { execFile, spawn } = require('node:child_process');

const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}...` : s);
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();

class Agents {
  constructor() {
    this.tasks = new Map(); // task id -> { id, title, mode, startedAt, legs: Map }
    this.history = []; // { at, agents } once a second, for the graph
  }

  /** Fed every task event. Keeps the picture of what is running. */
  note(ev) {
    if (!ev || !ev.taskId) return;
    const id = ev.taskId;
    if (ev.type === 'begin') {
      const old = this.tasks.get(id);
      this.tasks.set(id, { id, title: clip(oneLine(ev.prompt), 80), mode: ev.mode, startedAt: Date.now(), legs: (old && old.legs) || new Map(), kind: ev.kind || 'task' });
      return;
    }
    const t = this.tasks.get(id);
    if (ev.type === 'done') {
      this.tasks.delete(id);
      return;
    }
    if (!t) return;
    if (ev.type === 'plan' && ev.plan && ev.plan.title) t.title = clip(ev.plan.title, 80);
    else if (ev.type === 'node' && ev.status === 'running') t.doing = `task ${ev.nodeId}`;
    else if (ev.type === 'leg-start') t.legs.set(ev.leg.id, { ...ev.leg, startedAt: Date.now(), doing: 'starting', tools: 0, pid: null });
    else if (ev.type === 'leg-pid') {
      const l = t.legs.get(ev.legId);
      if (l) l.pid = ev.pid;
    } else if (ev.type === 'leg-tool') {
      const l = t.legs.get(ev.legId);
      if (l) {
        l.tools += 1;
        l.doing = clip(`${ev.name} ${oneLine(ev.input)}`, 120);
        l.lastAt = Date.now();
      }
    } else if (ev.type === 'leg-text') {
      const l = t.legs.get(ev.legId);
      if (l && ev.delta && ev.delta.trim()) {
        l.said = clip(oneLine(`${l.said || ''}${ev.delta}`).slice(-120), 120);
        if (!l.tools || Date.now() - (l.lastAt || 0) > 1500) l.doing = `writing: ${l.said}`;
      }
    } else if (ev.type === 'leg-end') t.legs.delete(ev.legId);
  }

  /** The pids of every model process the harness itself started. */
  pids() {
    const out = new Set();
    for (const t of this.tasks.values()) for (const l of t.legs.values()) if (l.pid) out.add(l.pid);
    return out;
  }

  count() {
    let n = 0;
    for (const t of this.tasks.values()) n += t.legs.size;
    return n;
  }

  snapshot(now = Date.now()) {
    return [...this.tasks.values()]
      .sort((a, b) => a.startedAt - b.startedAt)
      .map((t) => ({
        id: t.id,
        kind: t.kind,
        title: t.title,
        mode: t.mode,
        ms: now - t.startedAt,
        agents: [...t.legs.values()].map((l) => ({ id: l.id, role: l.role, label: l.label || l.model, engine: l.engine, nodeId: l.nodeId, ms: now - l.startedAt, doing: l.doing, tools: l.tools, pid: l.pid })),
      }));
  }

  /** Call once a second: the last two minutes of "how many agents", for the graph. */
  sample(now = Date.now()) {
    this.history.push({ at: now, agents: this.count(), tasks: this.tasks.size });
    if (this.history.length > 120) this.history.shift();
    return this.history;
  }
}

const NAMES = { 'claude.exe': 'Claude Code' };

/** Reads the model, session and entry point from a command line without keeping the line itself. */
function describe(cmd) {
  const s = String(cmd || '');
  const model = (/--model[= ]"?([\w.:/-]+)/.exec(s) || [])[1] || '';
  const resume = /--resume\b/.test(s);
  const headless = /(^|\s)-p(\s|$)|--print\b/.test(s);
  const via = /--output-format stream-json|--input-format stream-json/.test(s) && !headless ? 'VS Code or SDK' : headless ? 'headless run' : 'interactive';
  return { model, resume, via };
}

/**
 * Claude Code programs alive on this PC. `mine`: pids the harness started (their children count too).
 * Resolves [{ pid, name, what, owner: 'harness' | 'outside', startedAt, memMb, model, via }].
 */
function listProcesses(mine = new Set(), selfPid = process.pid) {
  const script =
    "Get-CimInstance Win32_Process -Filter \"Name = 'claude.exe'\" | " +
    "ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; ppid = $_.ParentProcessId; name = $_.Name; mem = [math]::Round($_.WorkingSetSize / 1MB); started = if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }; cmd = $_.CommandLine } } | ConvertTo-Json -Compress";
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-Command', script], { windowsHide: true, timeout: 12_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve([]);
      let rows = [];
      try {
        const j = JSON.parse(String(stdout).trim() || '[]');
        rows = Array.isArray(j) ? j : [j];
      } catch {
        rows = [];
      }
      const byPid = new Map(rows.map((r) => [r.pid, r]));
      const ours = (r, depth = 0) => !!r && depth < 6 && (mine.has(r.pid) || r.ppid === selfPid || mine.has(r.ppid) || ours(byPid.get(r.ppid), depth + 1));
      return resolve(
        rows
          .map((r) => {
            const d = describe(r.cmd);
            const key = String(r.name).toLowerCase();
            return { pid: r.pid, name: r.name, what: NAMES[key] || r.name, owner: ours(r) ? 'harness' : 'outside', startedAt: r.started, memMb: r.mem, model: d.model, via: d.via };
          })
          .sort((a, b) => (a.owner === b.owner ? a.startedAt - b.startedAt : a.owner === 'harness' ? -1 : 1)),
      );
    });
  });
}

/** A process number this app may end: a whole number above 4. 0 and 4 are Windows itself. */
const isPid = (pid) => Number.isInteger(pid) && pid > 4;

/**
 * Ends a process and everything under it. Only pids that were just listed are accepted by the caller; anything that
 * is not a process number ends nothing here either.
 */
function endProcess(pid) {
  if (!isPid(pid)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const child = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  });
}

module.exports = { Agents, listProcesses, endProcess, isPid, describe };
