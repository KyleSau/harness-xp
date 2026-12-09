// My Computer: the real machine and the real plan. Drives and memory come from Windows; the Claude plan's usage
// is Claude Code's own /usage report.
import React, { useState, useEffect, useCallback } from 'react';
import styled from 'styled-components';

import { harness, desktop } from './bridge';
import { Face, StatusBar, Pane, Card, PaneLink } from './xpui';
import disk from 'assets/windowsIcons/334(48x48).png';
import folder from 'assets/windowsIcons/318(48x48).png';
import chip from 'assets/windowsIcons/676(32x32).png';
import meter from 'assets/windowsIcons/300(32x32).png';

const size = bytes => {
  const gb = bytes / 2 ** 30;
  return gb >= 1000 ? `${(gb / 1024).toFixed(2)} TB` : gb >= 10 ? `${gb.toFixed(0)} GB` : `${gb.toFixed(1)} GB`;
};
const uptime = sec => {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  return d ? `${d} day${d === 1 ? '' : 's'}, ${h} h` : `${h} h ${Math.floor((sec % 3600) / 60)} min`;
};

// The XP capacity bar. It turns red when nearly full.
function Bar({ percent }) {
  const p = Math.max(0, Math.min(100, percent));
  return (
    <Track>
      <div style={{ width: `${p}%`, background: p >= 90 ? 'linear-gradient(#f08a8a, #c62828)' : 'linear-gradient(#7aa7f0, #2a5fd0)' }} />
    </Track>
  );
}

function Row({ icon, title, percent, line, sub }) {
  return (
    <div className="row">
      <img src={icon} alt="" draggable={false} />
      <div className="info">
        <div className="title">{title}</div>
        {percent !== undefined && <Bar percent={percent} />}
        <div className="line">{line}</div>
        {sub && <div className="sub">{sub}</div>}
      </div>
    </div>
  );
}

export default function Computer() {
  const [sys, setSys] = useState(null);
  const [use, setUse] = useState(null);
  const [asking, setAsking] = useState(false);

  const refreshUsage = useCallback(force => {
    setAsking(true);
    harness.usage(force).then(u => {
      setUse(u);
      setAsking(false);
    });
  }, []);

  useEffect(() => {
    let alive = true;
    const tick = () => harness.system().then(s => alive && s && setSys(s));
    tick();
    const fast = setInterval(tick, 3000);
    refreshUsage(false);
    const slow = setInterval(() => refreshUsage(false), 60000);
    return () => {
      alive = false;
      clearInterval(fast);
      clearInterval(slow);
    };
  }, [refreshUsage]);

  const mem = sys && sys.memory;
  const claude = use && use.claude;
  const usedAt = (claude && claude.at) || 0;
  return (
    <Face>
      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        <Pane width={190}>
          <Card>
            <div className="card__head">System Tasks</div>
            <div className="card__body">
              <PaneLink onClick={() => desktop.open('taskmgr')}>Open Task Manager</PaneLink>
              <PaneLink onClick={() => refreshUsage(true)}>Refresh plan usage</PaneLink>
              <PaneLink onClick={() => desktop.open('models')}>See every model</PaneLink>
              <PaneLink onClick={() => desktop.open('task')}>Start a task</PaneLink>
            </div>
          </Card>
          <Card>
            <div className="card__head">Other Places</div>
            <div className="card__body">
              <PaneLink onClick={() => desktop.open('folder', { path: '' })}>Desktop files</PaneLink>
              <PaneLink onClick={() => desktop.open('sessions')}>Claude Code sessions</PaneLink>
            </div>
          </Card>
          <Card>
            <div className="card__head">Details</div>
            <div className="card__body">
              {!sys && 'Reading...'}
              {sys && (
                <>
                  <b>{sys.os.host}</b>
                  <div>{sys.os.name}</div>
                  <div style={{ marginTop: 4 }}>{sys.cpu.name}</div>
                  <div>
                    {sys.cpu.threads} threads{sys.cpu.load !== null ? `, ${sys.cpu.load}% busy` : ''}
                  </div>
                  <div style={{ marginTop: 4 }}>Up for {uptime(sys.os.uptimeSec)}</div>
                </>
              )}
            </div>
          </Card>
        </Pane>
        <Body>
          <h4>Agents</h4>
          <div className="rows">
            <div className="row link" onDoubleClick={() => desktop.open('taskmgr')} title="Double-click to open Task Manager">
              <img src={chip} alt="" draggable={false} />
              <div className="info">
                <div className="title">
                  {sys ? `${sys.agents || 0} agent${sys.agents === 1 ? '' : 's'} running` : 'Agents'}
                </div>
                <div className="line">{sys && sys.tasks ? `in ${sys.tasks} task${sys.tasks === 1 ? '' : 's'}` : 'No task is running'}</div>
                <div className="sub">Task Manager shows each one, what it is doing, and can end it.</div>
              </div>
            </div>
          </div>

          <h4>Model Usage</h4>
          <div className="rows">
            {!use && <div className="note">Asking Claude Code...</div>}
            {claude && claude.error && <Row icon={meter} title="Claude" line="Usage is not available" sub={claude.error} />}
            {claude &&
              claude.windows.map(w => (
                <Row key={w.key} icon={meter} title={`Claude: ${w.name}`} percent={w.percent} line={`${w.percent}% used, ${100 - w.percent}% left`} sub={w.resets ? `Resets ${w.resets}` : ''} />
              ))}
          </div>

          <h4>Memory</h4>
          <div className="rows">
            {mem && <Row icon={chip} title="Memory (RAM)" percent={(mem.used / mem.total) * 100} line={`${size(mem.used)} in use of ${size(mem.total)}`} sub={`${size(mem.free)} free`} />}
            {sys &&
              sys.gpus.map((g, i) => (
                <Row
                  key={i}
                  icon={chip}
                  title={`Graphics memory: ${g.name.replace(/^NVIDIA GeForce /, '')}`}
                  percent={(g.usedMb / g.totalMb) * 100}
                  line={`${(g.usedMb / 1024).toFixed(1)} GB in use of ${(g.totalMb / 1024).toFixed(1)} GB`}
                  sub={`${((g.totalMb - g.usedMb) / 1024).toFixed(1)} GB free${g.load !== null ? `, ${g.load}% busy` : ''}`}
                />
              ))}
          </div>

          <h4>Hard Disk Drives</h4>
          <div className="rows">
            {sys &&
              sys.drives.map(d => (
                <Row
                  key={d.letter}
                  icon={disk}
                  title={`${d.label || (d.kind === 'disk' ? 'Local Disk' : d.kind === 'network' ? 'Network Drive' : 'Removable Disk')} (${d.letter}:)`}
                  percent={(d.used / d.total) * 100}
                  line={`${size(d.free)} free of ${size(d.total)}`}
                  sub={`${size(d.used)} used`}
                />
              ))}
          </div>

          <h4>Files Stored on This Computer</h4>
          <div className="rows">
            <div className="row link" onDoubleClick={() => desktop.open('folder', { path: '' })}>
              <img src={folder} alt="" draggable={false} />
              <div className="info">
                <div className="title">Desktop files</div>
                <div className="line">What you make on this desktop</div>
              </div>
            </div>
          </div>
        </Body>
      </div>
      <StatusBar>
        <div className="cell grow">{asking ? 'Asking Claude Code for plan usage...' : usedAt ? `Plan usage as of ${new Date(usedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : ''}</div>
        <div className="sep" />
        <div className="cell">{mem ? `RAM ${Math.round((mem.used / mem.total) * 100)}%` : ''}</div>
      </StatusBar>
    </Face>
  );
}

const Track = styled.div`
  height: 12px;
  width: 190px;
  border: 1px solid #7f9db9;
  background: #fff;
  padding: 1px;
  box-sizing: border-box;
  div {
    height: 100%;
  }
`;

const Body = styled.div`
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  background: #fff;
  padding: 4px 14px 12px;
  h4 {
    margin: 10px 0 8px;
    padding-bottom: 3px;
    font-size: 11px;
    font-weight: 700;
    color: #000;
    border-bottom: 1px solid;
    border-image: linear-gradient(to right, #70bfff, transparent) 1;
  }
  .rows {
    display: flex;
    flex-wrap: wrap;
    gap: 10px 18px;
  }
  .note {
    color: #7a7a7a;
    width: 100%;
  }
  .row {
    display: flex;
    gap: 8px;
    width: 250px;
    align-items: flex-start;
  }
  .row img {
    width: 40px;
    height: 40px;
    flex: 0 0 40px;
    object-fit: contain;
  }
  .row.link:hover .title {
    text-decoration: underline;
    color: #0046d5;
  }
  .info {
    min-width: 0;
    line-height: 1.45;
  }
  .title {
    font-weight: 400;
    margin-bottom: 2px;
  }
  .line {
    color: #333;
    margin-top: 2px;
  }
  .sub {
    color: #7a7a7a;
  }
`;
