// The plan as a graph: one box per task, an arrow from each task to the ones that wait for it. Columns are the
// order things can happen in; boxes in one column can run at the same time.
import React from 'react';
import styled from 'styled-components';

const W = 158;
const H = 46;
const GX = 44;
const GY = 12;
const PAD = 10;

const LOOK = {
  pending: { fill: '#ffffff', line: '#7f9db9', text: '#000' },
  running: { fill: '#fff4c9', line: '#e68b2c', text: '#000' },
  done: { fill: '#dff3d9', line: '#3a9b35', text: '#000' },
  failed: { fill: '#fbdcdc', line: '#c0392b', text: '#000' },
  blocked: { fill: '#eeeeea', line: '#aca899', text: '#7a7a7a' },
  stopped: { fill: '#eeeeea', line: '#aca899', text: '#7a7a7a' },
};

// Two lines at most, cut at a word, with "..." when the title is longer.
function wrap(text, perLine = 24) {
  const words = String(text).split(/\s+/);
  const lines = [''];
  for (const w of words) {
    const cur = lines[lines.length - 1];
    if (!cur) lines[lines.length - 1] = w;
    else if (`${cur} ${w}`.length <= perLine) lines[lines.length - 1] = `${cur} ${w}`;
    else if (lines.length < 2) lines.push(w);
    else {
      lines[1] = `${lines[1].slice(0, perLine - 3).replace(/[ ,;:]+$/, '')}...`;
      return lines;
    }
  }
  return lines.map(l => (l.length > perLine + 2 ? `${l.slice(0, perLine - 1)}...` : l));
}

export function layout(tasks) {
  const cols = [];
  for (const t of tasks) (cols[t.layer] = cols[t.layer] || []).push(t);
  const tallest = Math.max(1, ...cols.map(c => (c ? c.length : 0)));
  const height = tallest * H + (tallest - 1) * GY;
  const at = {};
  cols.forEach((col, x) => {
    if (!col) return;
    const colH = col.length * H + (col.length - 1) * GY;
    col.forEach((t, i) => {
      at[t.id] = { x: PAD + x * (W + GX), y: PAD + (height - colH) / 2 + i * (H + GY) };
    });
  });
  return { at, width: PAD * 2 + cols.length * W + (cols.length - 1) * GX, height: PAD * 2 + height };
}

export default function PlanGraph({ plan, nodes, selected, onSelect }) {
  const { at, width, height } = layout(plan.tasks);
  return (
    <Scroll>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
        <defs>
          <marker id="hx-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0 0 L8 4 L0 8 z" fill="#316ac5" />
          </marker>
        </defs>
        {plan.tasks.map(t =>
          t.deps.map(d => {
            const a = at[d];
            const b = at[t.id];
            if (!a || !b) return null;
            const x1 = a.x + W;
            const y1 = a.y + H / 2;
            const x2 = b.x - 2;
            const y2 = b.y + H / 2;
            const mid = (x1 + x2) / 2;
            return <path key={`${d}-${t.id}`} d={`M${x1} ${y1} C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`} fill="none" stroke="#316ac5" strokeWidth="1.2" markerEnd="url(#hx-arrow)" />;
          }),
        )}
        {plan.tasks.map(t => {
          const p = at[t.id];
          const st = (nodes && nodes[t.id] && nodes[t.id].status) || 'pending';
          const look = LOOK[st] || LOOK.pending;
          const lines = wrap(`${t.id} · ${t.title}`);
          const on = selected === t.id;
          return (
            <g key={t.id} className="node" data-node={t.id} data-status={st} transform={`translate(${p.x} ${p.y})`} onMouseDown={() => onSelect(t.id)}>
              <rect width={W} height={H} rx="4" fill={look.fill} stroke={on ? '#0a246a' : look.line} strokeWidth={on ? 2.2 : 1.2} />
              {st === 'running' && <rect className="pulse" width={W} height={H} rx="4" fill="none" stroke="#e68b2c" strokeWidth="2" />}
              {lines.map((l, i) => (
                <text key={i} x={W / 2} y={lines.length === 1 ? H / 2 + 4 : 19 + i * 14} textAnchor="middle" fill={look.text}>
                  {l}
                </text>
              ))}
              {t.kind !== 'build' && (
                <text className="kind" x={W - 5} y={H - 4} textAnchor="end">
                  {t.kind}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </Scroll>
  );
}

const Scroll = styled.div`
  flex: 0 0 auto;
  max-height: 210px;
  overflow: auto;
  border: 1px solid #7f9db9;
  background: #fcfcfe;
  svg {
    display: block;
    font-family: Tahoma, sans-serif;
    font-size: 11px;
  }
  .node {
    cursor: default;
  }
  .kind {
    font-size: 9px;
    fill: #7a7a7a;
  }
  .pulse {
    animation: hx-pulse 1.2s ease-in-out infinite;
  }
  @keyframes hx-pulse {
    0%,
    100% {
      opacity: 0.15;
    }
    50% {
      opacity: 1;
    }
  }
`;
