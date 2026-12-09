// Task Manager: what is running. Applications (what runs out of your project folders, and what holds the most
// memory on this PC), Agents (every task the harness started and the model calls inside it, as a tree), Processes
// (the Claude Code programs alive on this PC, whoever started them), Performance (graphs).
import React, { useState, useEffect, useRef, useCallback } from 'react';
import styled from 'styled-components';

import { harness, desktop } from './bridge';
import { Face, Button, StatusBar, Tabs, ListView } from './xpui';

const dur = ms => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
  return `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')} min`;
};
const ROLE = { route: 'Rating the task', solve: 'Doing it', draft: 'Drafting', gate: 'Judging the draft', escalate: 'Taking over', critique: 'Reviewing', revise: 'Revising', plan: 'Writing the plan', audit: 'Auditing the plan', answer: 'Answering', merge: 'Merging answers', reply: 'Replying' };
const MODE = { plan: 'Planning', build: 'Building a plan', audit: 'Auditing a plan', routed: 'Quick task', single: 'One model', multi: 'Side by side', reply: 'Session reply' };
const ENGINE = { claude: 'Claude Code' };

// The Task Manager graph: green on black, newest value on the right.
function Graph({ values, max, label, now }) {
  const w = 300;
  const h = 86;
  const top = Math.max(max || 0, 1, ...values);
  const pts = values.map((v, i) => `${(i / Math.max(values.length - 1, 1)) * w},${h - 2 - (v / top) * (h - 6)}`).join(' ');
  return (
    <Chart>
      <div className="cap">{label}</div>
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
        {[1, 2, 3, 4, 5].map(i => (
          <line key={`v${i}`} x1={(i * w) / 6} x2={(i * w) / 6} y1="0" y2={h} />
        ))}
        {[1, 2, 3].map(i => (
          <line key={`h${i}`} y1={(i * h) / 4} y2={(i * h) / 4} x1="0" x2={w} />
        ))}
        {values.length > 1 && <polyline points={pts} />}
      </svg>
      <div className="now">{now}</div>
    </Chart>
  );
}

const size = mb => (!mb ? '' : mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`);

// Applications: what is running out of your project folders (a dev server, a script, a tool server), which can be
// ended from here, and under it the programs holding the most memory on this PC.
function Applications() {
  const [data, setData] = useState(null);
  const [sel, setSel] = useState(null);
  const [note, setNote] = useState('');
  const alive = useRef(true);

  const load = useCallback(() => harness.programs.list().then(d => alive.current && d && d.others && setData(d)), []);
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => {
      alive.current = false;
      clearInterval(t);
    };
  }, [load]);

  const d = data || { others: [], top: [], roots: [], gpu: null, memory: null };
  const picked = sel ? d.others.find(o => o.key === sel) : null;
  const end = () => {
    if (!picked) return;
    desktop.ask({
      title: 'Task Manager Warning',
      message: `End ${picked.folder}: ${picked.what}${picked.count > 1 ? ` (all ${picked.count} copies)` : ''}?${picked.by === 'Claude Code' ? " A Claude Code session started it. If it is one of that session's tools, the session loses it." : ' Anything it has not saved is lost.'}`,
      ok: 'End Program',
      onOk: () =>
        harness.programs.end({ kind: 'other', key: picked.key }).then(r => {
          setNote(r && r.ok ? `Ended ${picked.folder}: ${picked.what}.` : (r && r.error) || 'It could not be ended.');
          setTimeout(load, 700);
        }),
    });
  };
  const hint = !data
    ? 'Looking at what is running...'
    : data.failed
    ? 'Windows did not answer the question about what is running.'
    : `${d.memory ? `Memory: ${(d.memory.used / 2 ** 30).toFixed(1)} of ${(d.memory.total / 2 ** 30).toFixed(0)} GB in use.` : ''}${d.gpu ? ` Graphics memory: ${size(d.gpu.usedMb)} of ${size(d.gpu.totalMb)}.` : ''}`;

  return (
    <>
      <ListView style={{ flex: 1 }}>
        <table>
          <thead>
            <tr>
              <th style={{ width: '31%' }}>Program</th>
              <th style={{ width: '19%' }}>Status</th>
              <th style={{ width: '15%' }}>Started by</th>
              <th style={{ width: '10%' }}>Memory</th>
              <th style={{ width: '12%' }}>GPU memory</th>
              <th style={{ width: '13%' }}>Running for</th>
            </tr>
          </thead>
          <tbody>
            <tr className="task">
              <td colSpan={6}>
                <b>Running from your project folders</b>
              </td>
            </tr>
            {!data && (
              <tr>
                <td colSpan={6} style={{ color: '#7a7a7a' }}>
                  Looking at what is running...
                </td>
              </tr>
            )}
            {data && d.others.length === 0 && (
              <tr>
                <td colSpan={6} style={{ color: '#7a7a7a' }} title={d.roots.join('\n')}>
                  Nothing right now. A Python, Node or .NET program started from a folder under {d.roots.length ? d.roots.join(', ') : 'your project folders'} shows up here.
                </td>
              </tr>
            )}
            {d.others.map(o => (
              <tr key={o.key} data-row={`other:${o.folder}`} className={sel === o.key ? 'sel' : ''} onMouseDown={() => setSel(o.key)}>
                <td title={`${o.folder}: ${o.what}`}>
                  {o.folder}: {o.what}
                  {o.count > 1 ? ` (${o.count} copies)` : ''}
                </td>
                <td>{o.ports.length ? `Running (port ${o.ports.slice(0, 2).join(', ')})` : 'Running'}</td>
                <td>{o.by || 'Not known'}</td>
                <td>{size(o.memMb)}</td>
                <td>{size(o.gpuMb)}</td>
                <td>{dur(o.ms)}</td>
              </tr>
            ))}
            <tr className="task">
              <td colSpan={6}>
                <b>Using the most memory</b>
              </td>
            </tr>
            {d.top.map(p => (
              <tr key={p.name} data-row={`top:${p.name}`} className="plain">
                <td title={p.name}>
                  {p.name}
                  {p.count > 1 ? ` (${p.count} processes)` : ''}
                </td>
                <td />
                <td />
                <td>{size(p.memMb)}</td>
                <td>{size(p.gpuMb)}</td>
                <td />
              </tr>
            ))}
          </tbody>
        </table>
      </ListView>
      <div className="bar">
        <span className="note">{note || hint}</span>
        <Button disabled={!picked} onClick={end}>
          End Program
        </Button>
      </div>
    </>
  );
}

export default function TaskManager() {
  const [tab, setTab] = useState('apps');
  const [data, setData] = useState({ tasks: [], processes: [], history: [], self: 0 });
  const [sys, setSys] = useState(null);
  const [sel, setSel] = useState(null);
  const [note, setNote] = useState('');
  const perf = useRef({ cpu: [], ram: [], gpu: [] });
  const tabRef = useRef(tab);
  tabRef.current = tab;

  const load = useCallback(() => {
    harness.agents.list(tabRef.current === 'processes').then(d => d && setData(old => ({ ...d, processes: tabRef.current === 'processes' ? d.processes : old.processes })));
    harness.system().then(s => {
      if (!s) return;
      const p = perf.current;
      const push = (k, v) => {
        p[k] = [...p[k].slice(-119), v];
      };
      push('cpu', s.cpu.load === null ? 0 : s.cpu.load);
      push('ram', Math.round((s.memory.used / s.memory.total) * 100));
      push('gpu', s.gpus[0] ? Math.round((s.gpus[0].usedMb / s.gpus[0].totalMb) * 100) : 0);
      setSys(s);
    });
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 1500);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => {
    setSel(null);
    setNote('');
    load();
  }, [tab, load]);

  const agentCount = data.tasks.reduce((a, t) => a + t.agents.length, 0);
  const pickedTask = sel && sel.kind === 'task' ? data.tasks.find(t => t.id === sel.id) : null;
  const pickedProc = sel && sel.kind === 'process' ? data.processes.find(p => p.pid === sel.pid) : null;

  const endTask = () => {
    if (!pickedTask) return;
    harness.agents.end({ kind: 'task', id: pickedTask.id }).then(r => setNote(r && r.ok ? 'Stopping it...' : 'It had already finished.'));
  };
  const endProcess = () => {
    if (!pickedProc) return;
    const go = () => harness.agents.end({ kind: 'process', pid: pickedProc.pid }).then(r => setNote(r && r.ok ? `Ended ${pickedProc.what} (${pickedProc.pid}).` : (r && r.error) || 'It could not be ended.'));
    desktop.ask({
      title: 'Task Manager Warning',
      message:
        pickedProc.owner === 'harness'
          ? `End ${pickedProc.what} (${pickedProc.pid})? It belongs to a task running in this harness; ending the task from the Agents tab is cleaner.`
          : `End ${pickedProc.what} (${pickedProc.pid})? The harness did not start it. If it is a VS Code session, that session stops mid-work.`,
      ok: 'End Process',
      onOk: go,
    });
  };

  return (
    <Face>
      <div style={{ padding: '6px 6px 0', flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        <Tabs>
          {[
            ['apps', 'Applications'],
            ['agents', 'Agents'],
            ['processes', 'Processes'],
            ['performance', 'Performance'],
          ].map(([k, n]) => (
            <div key={k} className={`tab ${tab === k ? 'on' : ''}`} onMouseDown={() => setTab(k)}>
              {n}
            </div>
          ))}
        </Tabs>
        <Sheet>
          {tab === 'apps' && <Applications />}
          {tab === 'agents' && (
            <>
              <ListView style={{ flex: 1 }}>
                <table>
                  <thead>
                    <tr>
                      <th style={{ width: '31%' }}>Task and its agents</th>
                      <th style={{ width: '19%' }}>Model</th>
                      <th style={{ width: '10%' }}>Runs on</th>
                      <th style={{ width: '28%' }}>Doing now</th>
                      <th style={{ width: '12%' }}>Running for</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.tasks.length === 0 && (
                      <tr>
                        <td colSpan={5} style={{ color: '#7a7a7a' }}>
                          Nothing is running. Tasks you start, and replies you send into sessions, show up here while they work.
                        </td>
                      </tr>
                    )}
                    {data.tasks.map(t => [
                      <tr key={t.id} className={`task ${sel && sel.id === t.id ? 'sel' : ''}`} onMouseDown={() => setSel({ kind: 'task', id: t.id })}>
                        <td title={t.title}>
                          <b>{t.title || 'Task'}</b>
                        </td>
                        <td>{MODE[t.mode] || t.mode}</td>
                        <td />
                        <td>
                          {t.agents.length} agent{t.agents.length === 1 ? '' : 's'} working
                        </td>
                        <td>{dur(t.ms)}</td>
                      </tr>,
                      ...t.agents.map((a, i) => (
                        <tr key={`${t.id}:${a.id}`} className={sel && sel.id === t.id ? 'sel' : ''} onMouseDown={() => setSel({ kind: 'task', id: t.id })}>
                          <td>
                            <span className="branch">{i === t.agents.length - 1 ? '└' : '├'}</span>
                            {ROLE[a.role] || a.role}
                            {a.nodeId !== undefined ? ` (task ${a.nodeId})` : ''}
                          </td>
                          <td title={a.label}>{a.label}</td>
                          <td>{ENGINE[a.engine] || a.engine}</td>
                          <td title={a.doing}>{a.doing}</td>
                          <td>{dur(a.ms)}</td>
                        </tr>
                      )),
                    ])}
                  </tbody>
                </table>
              </ListView>
              <div className="bar">
                <span className="note">{note}</span>
                <Button onClick={() => desktop.open('task')}>New Task...</Button>
                <Button disabled={!pickedTask} onClick={endTask}>
                  End Task
                </Button>
              </div>
            </>
          )}
          {tab === 'processes' && (
            <>
              <ListView style={{ flex: 1 }}>
                <table>
                  <thead>
                    <tr>
                      <th style={{ width: '22%' }}>Program</th>
                      <th style={{ width: '9%' }}>PID</th>
                      <th style={{ width: '17%' }}>Started by</th>
                      <th style={{ width: '18%' }}>Kind</th>
                      <th style={{ width: '14%' }}>Model</th>
                      <th style={{ width: '9%' }}>Memory</th>
                      <th style={{ width: '11%' }}>Running for</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.processes.length === 0 && (
                      <tr>
                        <td colSpan={7} style={{ color: '#7a7a7a' }}>
                          No Claude Code program is running right now.
                        </td>
                      </tr>
                    )}
                    {data.processes.map(p => (
                      <tr key={p.pid} className={sel && sel.pid === p.pid ? 'sel' : ''} onMouseDown={() => setSel({ kind: 'process', pid: p.pid })}>
                        <td>{p.what}</td>
                        <td>{p.pid}</td>
                        <td>{p.owner === 'harness' ? 'This harness' : 'Something else'}</td>
                        <td>{p.via}</td>
                        <td title={p.model}>{p.model.replace(/^claude-/, '')}</td>
                        <td>{p.memMb} MB</td>
                        <td>{p.startedAt ? dur(Date.now() - p.startedAt) : ''}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ListView>
              <div className="bar">
                <span className="note">{note || 'Claude Code programs on this PC. "Something else" is usually VS Code or a terminal.'}</span>
                <Button disabled={!pickedProc} onClick={endProcess}>
                  End Process
                </Button>
              </div>
            </>
          )}
          {tab === 'performance' && (
            <div className="perf">
              <Graph label="Agents running" values={data.history} now={`${agentCount} now, in ${data.tasks.length} task${data.tasks.length === 1 ? '' : 's'}`} />
              <Graph label="Processor" values={perf.current.cpu} max={100} now={sys && sys.cpu.load !== null ? `${sys.cpu.load}%` : ''} />
              <Graph label="Memory (RAM)" values={perf.current.ram} max={100} now={sys ? `${(sys.memory.used / 2 ** 30).toFixed(1)} of ${(sys.memory.total / 2 ** 30).toFixed(0)} GB` : ''} />
              <Graph label="Graphics memory" values={perf.current.gpu} max={100} now={sys && sys.gpus[0] ? `${(sys.gpus[0].usedMb / 1024).toFixed(1)} of ${(sys.gpus[0].totalMb / 1024).toFixed(0)} GB` : 'no card found'} />
            </div>
          )}
        </Sheet>
      </div>
      <StatusBar>
        <div className="cell">Agents: {agentCount}</div>
        <div className="sep" />
        <div className="cell">Tasks: {data.tasks.length}</div>
        <div className="sep" />
        <div className="cell grow">{sys && sys.cpu.load !== null ? `CPU Usage: ${sys.cpu.load}%` : ''}</div>
        <div className="sep" />
        <div className="cell">{sys ? `Memory: ${Math.round((sys.memory.used / sys.memory.total) * 100)}%` : ''}</div>
      </StatusBar>
    </Face>
  );
}

const Sheet = styled.div`
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border: 1px solid #919b9c;
  background: #fcfcfe;
  padding: 8px;
  margin-bottom: 6px;
  tr.task td {
    background: #f4f3ee;
  }
  tr.task.sel td {
    background: #316ac5;
  }
  tr.plain td {
    color: #3a3a3a;
  }
  .branch {
    display: inline-block;
    width: 18px;
    color: #9a9a9a;
    text-align: center;
  }
  tr.sel .branch {
    color: #dbe7ff;
  }
  .bar {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 6px;
    padding-top: 8px;
  }
  .note {
    flex: 1;
    color: #5a5a5a;
    line-height: 1.35;
  }
  .perf {
    flex: 1;
    display: grid;
    grid-template-columns: 1fr 1fr;
    grid-auto-rows: 1fr;
    gap: 10px;
    min-height: 0;
  }
`;

const Chart = styled.div`
  display: flex;
  flex-direction: column;
  min-height: 0;
  .cap {
    margin-bottom: 3px;
  }
  svg {
    flex: 1;
    min-height: 60px;
    width: 100%;
    background: #000;
    border: 2px inset #808080;
    box-sizing: border-box;
  }
  line {
    stroke: #008040;
    stroke-width: 0.6;
    vector-effect: non-scaling-stroke;
  }
  polyline {
    fill: none;
    stroke: #00ff00;
    stroke-width: 1.4;
    vector-effect: non-scaling-stroke;
  }
  .now {
    margin-top: 3px;
    color: #333;
  }
`;
