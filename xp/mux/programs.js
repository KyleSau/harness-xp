// What is running out of your project folders right now, how much memory it holds, and how to end it.
//
// One PowerShell call reads every process (id, parent, memory, start time; the command line only for the kinds of
// program a project runs), every listening port and Windows' per-process graphics memory. A program counts when it
// is a Python, Node or .NET process whose command line names a folder under one of the project roots.
'use strict';

const { execFile, spawnSync } = require('node:child_process');
const { isPid } = require('./agents');

// Processes whose command line is read. Everything else is listed by name and memory only.
const NAMES = ['python.exe', 'pythonw.exe', 'node.exe', 'dotnet.exe', 'powershell.exe', 'pwsh.exe', 'cmd.exe', 'uvicorn.exe', 'cargo.exe', 'bun.exe', 'deno.exe'];

const SCRIPT = [
  `$names = ${NAMES.map((n) => `'${n}'`).join(',')}`,
  '$p = Get-CimInstance Win32_Process | ForEach-Object { ,@($_.ProcessId, $_.ParentProcessId, $_.Name, [math]::Round($_.WorkingSetSize / 1MB), $(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }), $(if ($names -contains $_.Name) { [string]$_.CommandLine } else { \'\' })) }',
  '$l = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ForEach-Object { ,@($_.LocalPort, $_.OwningProcess) }',
  '$g = @()',
  "try { (Get-Counter '\\GPU Process Memory(*)\\Dedicated Usage' -ErrorAction Stop).CounterSamples | Where-Object { $_.CookedValue -gt 20MB } | ForEach-Object { if ($_.InstanceName -match 'pid_(\\d+)_') { $g += ,@([int]$Matches[1], [math]::Round($_.CookedValue / 1MB)) } } } catch {}",
  '@{ p = @($p); l = @($l); g = @($g) } | ConvertTo-Json -Compress -Depth 4',
].join('; ');

/** Resolves { procs: Map(pid -> { pid, ppid, name, mem, started, cmd }), ports: Map(port -> pid), gpu: Map(pid -> MB) }. */
function scan(timeoutMs = 20_000) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-Command', SCRIPT], { windowsHide: true, timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
      let j = null;
      try {
        j = JSON.parse(String(stdout).trim());
      } catch {
        j = null;
      }
      resolve(readScan(j || { p: [], l: [], g: [] }, !j));
    });
  });
}

function readScan(j, failed) {
  const rows = (v) => (Array.isArray(v) ? (v.length && !Array.isArray(v[0]) ? [v] : v) : []);
  const procs = new Map();
  for (const r of rows(j.p)) procs.set(Number(r[0]), { pid: Number(r[0]), ppid: Number(r[1]), name: String(r[2] || ''), mem: Number(r[3]) || 0, started: Number(r[4]) || 0, cmd: String(r[5] || '') });
  const ports = new Map();
  for (const r of rows(j.l)) if (!ports.has(Number(r[0]))) ports.set(Number(r[0]), Number(r[1]));
  const gpu = new Map();
  // A process can appear once per graphics adapter; keep its largest figure.
  for (const r of rows(j.g)) gpu.set(Number(r[0]), Math.max(gpu.get(Number(r[0])) || 0, Number(r[1]) || 0));
  return { procs, ports, gpu, failed: !!failed };
}

function children(procs) {
  const kids = new Map();
  for (const p of procs.values()) {
    if (!kids.has(p.ppid)) kids.set(p.ppid, []);
    kids.get(p.ppid).push(p.pid);
  }
  return kids;
}

function tree(root, kids, limit = 400) {
  const out = [];
  const todo = [root];
  while (todo.length && out.length < limit) {
    const pid = todo.pop();
    if (out.includes(pid)) continue;
    out.push(pid);
    for (const k of kids.get(pid) || []) todo.push(k);
  }
  return out;
}

const RUNTIMES = ['python.exe', 'pythonw.exe', 'node.exe', 'dotnet.exe', 'cargo.exe', 'uvicorn.exe', 'bun.exe', 'deno.exe'];
const AGENTS = { 'claude.exe': 'Claude Code', 'code.exe': 'VS Code', 'devenv.exe': 'Visual Studio', 'windowsterminal.exe': 'A terminal' };

/**
 * Everything running out of a project folder: a Python, Node or .NET program (a dev server, a script, a tool
 * server) whose command line names one of `folders` (a project folder itself) or a folder under one of `bases`
 * (a folder that holds projects). Copies of the same thing in the same folder share a row.
 * Returns [{ key, folder, what, count, by, roots, pids, memMb, gpuMb, ms, ports }].
 */
function running(s, { bases = [], folders = [], selfPid = process.pid, totalGpuMb = 0, now = Date.now() } = {}) {
  const norm = (b) => String(b).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  const roots = bases
    .filter(Boolean)
    .map((b) => norm(b) + '\\')
    .sort((a, b) => b.length - a.length); // the deepest root that matches names the folder
  const exact = folders
    .filter(Boolean)
    .map((f) => ({ at: norm(f), name: String(f).replace(/[\\/]+$/, '').split(/[\\/]/).pop() }))
    .filter((f) => f.name)
    .sort((a, b) => b.at.length - a.at.length);
  if (!roots.length && !exact.length) return [];
  const kids = children(s.procs);
  const mine = new Set(tree(selfPid, kids));
  const folderOf = (cmd) => {
    const line = String(cmd).replace(/\//g, '\\');
    const low = line.toLowerCase();
    for (const f of exact) {
      // The folder itself, or something inside it: the character after its name has to end the name.
      for (let at = low.indexOf(f.at); at >= 0; at = low.indexOf(f.at, at + 1)) {
        const next = low[at + f.at.length];
        if (next === undefined || next === '\\' || next === '"' || next === ' ' || next === "'") return f.name;
      }
    }
    for (const root of roots) {
      const at = low.indexOf(root);
      if (at < 0) continue;
      // The next part of the path names the row: a project folder, or a script that sits right in the base.
      // Inside quotes that part may hold spaces; outside them a space ends the path and arguments follow.
      const quoted = (line.slice(0, at).match(/"/g) || []).length % 2 === 1;
      const name = ((quoted ? /^[^\\"]+/ : /^[^\\"\s]+/).exec(line.slice(at + root.length)) || [''])[0].trim();
      if (name) return name;
    }
    return '';
  };
  const isOne = (p) => p && RUNTIMES.includes(p.name.toLowerCase()) && !mine.has(p.pid) && !!folderOf(p.cmd);
  const portsOf = new Map();
  for (const [port, pid] of s.ports) portsOf.set(pid, [...(portsOf.get(pid) || []), port]);
  const sane = (mb) => (mb > 0 && (!totalGpuMb || mb <= totalGpuMb) ? mb : 0);
  const rows = new Map();
  for (const p of s.procs.values()) {
    if (!isOne(p)) continue;
    // Only the top of a tree is listed: a dev server's own workers are counted inside it.
    let up = s.procs.get(p.ppid);
    let inside = false;
    for (let i = 0; up && i < 6 && !inside; up = s.procs.get(up.ppid), i += 1) inside = isOne(up) && folderOf(up.cmd) === folderOf(p.cmd);
    if (inside) continue;
    let by = '';
    for (let a = s.procs.get(p.ppid), i = 0; a && i < 8 && !by; a = s.procs.get(a.ppid), i += 1) by = AGENTS[a.name.toLowerCase()] || '';
    const folder = folderOf(p.cmd);
    const what = describeCommand(p.cmd);
    const key = `${folder}|${what}|${by}`;
    const pids = tree(p.pid, kids);
    const row = rows.get(key) || { key, folder, what, count: 0, by, roots: [], pids: [], memMb: 0, gpuMb: 0, ms: 0, ports: [] };
    row.count += 1;
    row.roots.push(p.pid);
    row.pids.push(...pids);
    row.memMb += pids.reduce((n, pid) => n + ((s.procs.get(pid) || {}).mem || 0), 0);
    row.gpuMb += pids.reduce((n, pid) => n + sane(s.gpu.get(pid) || 0), 0);
    row.ms = Math.max(row.ms, p.started ? Math.max(0, now - p.started) : 0);
    row.ports.push(...pids.flatMap((pid) => portsOf.get(pid) || []));
    rows.set(key, row);
  }
  return [...rows.values()].map((r) => ({ ...r, ports: [...new Set(r.ports)].sort((a, b) => a - b) })).sort((a, b) => b.memMb - a.memMb || a.key.localeCompare(b.key));
}

/** A short name for a command line: the script and what follows, without the interpreter or long paths. */
function describeCommand(cmd) {
  const parts = String(cmd).match(/"[^"]*"|\S+/g) || [];
  const all = parts.slice(1).map((w) => w.replace(/^"|"$/g, '')).filter(Boolean);
  // The interpreter's own switches (python -u, python -m) come before the script and say nothing.
  const start = all.findIndex((w) => !w.startsWith('-'));
  const words = (start < 0 ? [] : all.slice(start)).map((w) => (/[\\/]/.test(w) ? w.replace(/\\/g, '/').split('/').filter(Boolean).pop() : w));
  // "npx-cli.js next dev" and "next dev" are the same thing to a person.
  const from = words[0] && /^(npx-cli|npm-cli)\.js$/.test(words[0]) ? 1 : 0;
  return words.slice(from, from + 4).join(' ').slice(0, 60) || 'program';
}

/** The largest programs on the PC by memory, whatever they are: [{ name, memMb, gpuMb, count }], one row per name. */
function biggest(s, { limit = 12, totalGpuMb = 0 } = {}) {
  const sane = (mb) => (mb > 0 && (!totalGpuMb || mb <= totalGpuMb) ? mb : 0);
  const byName = new Map();
  for (const p of s.procs.values()) {
    if (!p.name || p.pid === 0) continue;
    const key = p.name.toLowerCase();
    const row = byName.get(key) || { name: p.name, memMb: 0, gpuMb: 0, count: 0 };
    row.memMb += p.mem;
    row.gpuMb += sane(s.gpu.get(p.pid) || 0);
    row.count += 1;
    byName.set(key, row);
  }
  return [...byName.values()].sort((a, b) => b.memMb - a.memMb).slice(0, limit);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function killTree(pid) {
  try {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 8000 });
  } catch {
    /* gone */
  }
}

/**
 * Ends a row found by running(): each of its process trees. Resolves { ok, error? }. A row with this app inside it
 * is left alone, and the answer says so. Only real process numbers are ended (isPid: never Windows itself).
 */
async function endProgram(row, { selfPid = process.pid } = {}) {
  const roots = (row.roots || []).filter(isPid);
  if (roots.includes(selfPid) || (row.pids || []).includes(selfPid)) return { ok: false, error: 'This app is running inside that one, so it was left alone.' };
  if (!roots.length) return { ok: true };
  for (const pid of roots) killTree(pid);
  await sleep(400);
  return { ok: !roots.some(alive) };
}

module.exports = { scan, readScan, running, biggest, describeCommand, endProgram, tree, children };
