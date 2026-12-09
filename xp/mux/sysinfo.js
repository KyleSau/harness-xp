// What My Computer shows: memory in use, each drive's space, the graphics card's memory, the processor.
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const { execFile } = require('node:child_process');

const run = (cmd, args, timeoutMs = 4000) =>
  new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: timeoutMs }, (err, stdout) => resolve(err ? '' : String(stdout)));
  });

let labels = null; // drive letter -> { label, type }, read once: it needs PowerShell and rarely changes

async function driveLabels() {
  if (labels) return labels;
  labels = {};
  const out = await run('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,DriveType,VolumeName | ConvertTo-Json -Compress'], 8000);
  try {
    const rows = JSON.parse(out);
    for (const r of Array.isArray(rows) ? rows : [rows]) {
      if (r && r.DeviceID) labels[String(r.DeviceID)[0].toUpperCase()] = { label: r.VolumeName || '', type: Number(r.DriveType) || 0 };
    }
  } catch {
    /* labels stay empty; drives are still listed */
  }
  return labels;
}

async function drives() {
  const known = await driveLabels();
  const out = [];
  for (let c = 67; c <= 90; c += 1) {
    const letter = String.fromCharCode(c);
    const meta = known[letter];
    if (Object.keys(known).length && !meta) continue;
    try {
      const s = fs.statfsSync(`${letter}:\\`);
      const total = Number(s.blocks) * Number(s.bsize);
      const free = Number(s.bavail) * Number(s.bsize);
      if (!total) continue;
      // Win32 DriveType: 2 removable, 3 local disk, 4 network, 5 CD.
      const kind = meta && meta.type === 2 ? 'removable' : meta && meta.type === 4 ? 'network' : meta && meta.type === 5 ? 'cd' : 'disk';
      out.push({ letter, label: (meta && meta.label) || '', kind, total, free, used: total - free });
    } catch {
      /* not mounted */
    }
  }
  return out;
}

function parseGpu(csv) {
  // A card that does not report a figure prints "[N/A]" for it: that is "not known", never a number.
  const number = (s) => (s !== undefined && s !== '' && Number.isFinite(Number(s)) ? Number(s) : null);
  return String(csv)
    .split(/\r?\n/)
    .map((l) => l.split(',').map((x) => x.trim()))
    .filter((p) => p.length >= 3 && p[0] && Number(p[2]) > 0)
    .map((p) => ({ name: p[0], usedMb: Number(p[1]) || 0, totalMb: Number(p[2]) || 0, load: number(p[3]) }));
}

async function gpus() {
  return parseGpu(await run('nvidia-smi', ['--query-gpu=name,memory.used,memory.total,utilization.gpu', '--format=csv,noheader,nounits']));
}

let lastCpu = null;
/** Processor load since the previous call (the first call reports null). */
function cpuLoad() {
  const now = os.cpus().reduce(
    (a, c) => {
      const t = c.times;
      return { idle: a.idle + t.idle, total: a.total + t.user + t.nice + t.sys + t.irq + t.idle };
    },
    { idle: 0, total: 0 },
  );
  const prev = lastCpu;
  lastCpu = now;
  if (!prev || now.total === prev.total) return null;
  return Math.round((1 - (now.idle - prev.idle) / (now.total - prev.total)) * 100);
}

async function sysinfo() {
  const [d, g] = await Promise.all([drives(), gpus()]);
  const total = os.totalmem();
  const free = os.freemem();
  const cpus = os.cpus();
  return {
    memory: { total, free, used: total - free },
    drives: d,
    gpus: g,
    cpu: { name: (cpus[0] && cpus[0].model.trim()) || '', threads: cpus.length, load: cpuLoad() },
    os: { name: typeof os.version === 'function' ? os.version() : 'Windows', release: os.release(), host: os.hostname(), uptimeSec: os.uptime() },
    at: Date.now(),
  };
}

module.exports = { sysinfo, drives, gpus, parseGpu, cpuLoad };
