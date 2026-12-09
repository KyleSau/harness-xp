// Sessions: your Claude Code sessions (the ones VS Code and the terminal make), in the harness.
// The list is the session history; a session opens as its conversation, follows along live while it is being
// worked on anywhere, and takes a reply from here.
import React, { useState, useEffect, useRef, useCallback } from 'react';
import styled from 'styled-components';

import { harness, desktop } from './bridge';
import { Face, Button, TextArea, Select, Input, Label, Hint, StatusBar, Pane, Card, Group } from './xpui';

const age = at => {
  const s = Math.max(0, (Date.now() - at) / 1000);
  if (s < 90) return 'now';
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  return `${Math.round(s / 86400)}d`;
};
const clock = at => (at ? new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '');
// The models a reply can use: Claude Code's own default, or one from the list the desktop offers.
function useModelChoices() {
  const [list, setList] = useState([]);
  useEffect(() => {
    let alive = true;
    harness.models(false).then(m => alive && setList(Array.isArray(m) ? m : []));
    return () => {
      alive = false;
    };
  }, []);
  return [['', "Claude Code's default"], ...list.map(m => [m.model, m.label.replace(/^Claude /, '')])];
}
const EFFORTS = [
  ['', 'Default effort'],
  ['low', 'Low'],
  ['medium', 'Medium'],
  ['high', 'High'],
  ['xhigh', 'Extra high'],
  ['max', 'Max'],
];

/** One session: its conversation, live. */
export function SessionView({ project, id, onTitle }) {
  const [items, setItems] = useState([]);
  const [head, setHead] = useState({ start: 0, cwd: '', title: '', error: '', loading: true });
  const [state, setState] = useState({ running: false, note: '', busy: false });
  const [text, setText] = useState('');
  const [model, setModel] = useState('');
  const modelChoices = useModelChoices();
  const [effort, setEffort] = useState('');
  const [fork, setFork] = useState(false);
  const [lastAt, setLastAt] = useState(0);
  const box = useRef(null);
  const stick = useRef(true);
  const key = `${project}/${id}`;

  const merge = useCallback((more, front) => {
    setItems(old => {
      const seen = new Set(old.map(x => x.id));
      const fresh = more.filter(x => !seen.has(x.id));
      return front ? [...fresh, ...old] : [...old, ...fresh];
    });
  }, []);

  useEffect(() => {
    let alive = true;
    setItems([]);
    setHead({ start: 0, cwd: '', title: '', error: '', loading: true });
    setState({ running: false, note: '', busy: false });
    stick.current = true;
    harness.sessions.read(project, id).then(r => {
      if (!alive) return;
      if (!r || r.error) return setHead({ start: 0, cwd: '', title: '', error: (r && r.error) || 'The session could not be read.', loading: false });
      setItems(r.items);
      setHead({ start: r.start, cwd: r.cwd, title: r.title, error: '', loading: false });
      setLastAt(Date.now());
      if (onTitle) onTitle(r.title);
      harness.sessions.follow(project, id, r.size);
      return undefined;
    });
    const off1 = harness.sessions.onAppend(ev => {
      if (ev.key !== key) return;
      merge(ev.items, false);
      setLastAt(Date.now());
    });
    const off2 = harness.sessions.onState(ev => {
      if (ev.key !== key) return;
      setState(s => ({ ...s, running: ev.state === 'running', note: ev.state === 'idle' ? (ev.error ? ev.error : ev.sessionId && ev.sessionId !== id ? 'The reply went into a new copy of this session. It is at the top of the list.' : '') : '' }));
    });
    return () => {
      alive = false;
      off1();
      off2();
      harness.sessions.unfollow(project, id);
    };
  }, [project, id, key, merge, onTitle]);

  // Stay at the bottom while new things arrive, unless you have scrolled up to read.
  useEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items.length, head.loading]);

  const earlier = () => {
    const el = box.current;
    const before = el ? el.scrollHeight : 0;
    harness.sessions.read(project, id, head.start).then(r => {
      if (!r || r.error) return;
      merge(r.items, true);
      setHead(h => ({ ...h, start: r.start }));
      // Keep the place you were reading.
      requestAnimationFrame(() => el && (el.scrollTop = el.scrollHeight - before));
    });
  };

  const send = force => {
    const message = text.trim();
    if (!message || state.running) return;
    setState(s => ({ ...s, note: '', busy: false }));
    harness.sessions.send({ project, id, text: message, model, effort, fork, force: !!force }).then(r => {
      if (r && r.busy) return setState(s => ({ ...s, busy: true, note: r.error }));
      if (!r || r.error) return setState(s => ({ ...s, note: (r && r.error) || 'The reply could not be sent.' }));
      // It is on its way; the conversation shows it when Claude Code records it.
      return setText('');
    });
  };

  const live = Date.now() - lastAt < 8000 && items.length > 0 && !head.loading && lastAt > 0;
  return (
    <View>
      <div
        className="talk"
        ref={box}
        onScroll={e => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
        }}
      >
        {head.loading && <div className="note">Opening the session...</div>}
        {head.error && <div className="note bad">{head.error}</div>}
        {!head.loading && head.start > 0 && (
          <div className="more" onClick={earlier}>
            Show earlier messages
          </div>
        )}
        {items.map(it =>
          it.kind === 'user' ? (
            <div key={it.id} className="you">
              <span className="when">{clock(it.at)}</span>
              {it.text}
              {it.images ? `${it.text ? '\n' : ''}[${it.images} image${it.images === 1 ? '' : 's'}]` : ''}
            </div>
          ) : it.kind === 'assistant' ? (
            <div key={it.id} className="it">
              {it.text}
            </div>
          ) : it.kind === 'tool' ? (
            <div key={it.id} className="tool">
              <b>{it.name}</b> {it.text}
            </div>
          ) : (
            <div key={it.id} className={`note ${it.kind === 'tool-error' ? 'bad' : ''}`}>
              {it.text}
            </div>
          ),
        )}
        {state.running && <div className="note">Claude Code is working on your reply...</div>}
      </div>
      {state.note && (
        <div className="warn">
          {state.note}
          {state.busy && (
            <>
              {' '}
              <span className="link" onClick={() => send(true)}>
                Send anyway
              </span>
            </>
          )}
        </div>
      )}
      <div className="reply">
        <TextArea
          value={text}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && e.ctrlKey && send(false)}
          placeholder={fork ? 'Reply in a copy of this session (Ctrl+Enter)' : 'Reply in this session (Ctrl+Enter)'}
          disabled={head.loading || !!head.error}
        />
        <div className="side">
          {state.running ? (
            <Button onClick={() => harness.sessions.stop(project, id)}>Stop</Button>
          ) : (
            <Button disabled={!text.trim() || head.loading} onClick={() => send(false)}>
              Send
            </Button>
          )}
        </div>
      </div>
      <div className="opts">
        <Select value={model} onChange={e => setModel(e.target.value)} title="The model that answers this reply">
          {modelChoices.map(([v, n]) => (
            <option key={v} value={v}>
              {n}
            </option>
          ))}
        </Select>
        <Select value={effort} onChange={e => setEffort(e.target.value)}>
          {EFFORTS.map(([v, n]) => (
            <option key={v} value={v}>
              {n}
            </option>
          ))}
        </Select>
        <Label title="Answer in a copy of the session and leave the original as it is. Use this when the session is open in VS Code.">
          <input type="checkbox" checked={fork} onChange={e => setFork(e.target.checked)} />
          Answer in a copy
        </Label>
        <span className="where" title={head.cwd}>
          {live ? 'Live' : ''} {head.cwd}
        </span>
      </div>
    </View>
  );
}

const View = styled.div`
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: #fff;
  .talk {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 8px 12px;
    font-size: 12px;
    line-height: 1.5;
    user-select: text;
  }
  .talk * {
    user-select: text;
  }
  .you {
    position: relative;
    margin: 10px 0 8px;
    padding: 6px 54px 6px 8px;
    border: 1px solid #d0d0bf;
    background: #fffff1;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .when {
    position: absolute;
    right: 6px;
    top: 5px;
    color: #9a9a9a;
    font-size: 10px;
  }
  .it {
    margin: 4px 0;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .tool {
    margin: 1px 0;
    color: #6b6b6b;
    font-family: 'Lucida Console', Consolas, monospace;
    font-size: 11px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .tool b {
    color: #316ac5;
    font-weight: 400;
  }
  .note {
    margin: 6px 0;
    color: #7a7a7a;
    font-size: 11px;
  }
  .note.bad {
    color: #b00020;
    white-space: pre-wrap;
  }
  .more {
    text-align: center;
    color: #0046d5;
    cursor: pointer;
    font-size: 11px;
    padding: 2px 0 6px;
  }
  .more:hover,
  .link:hover {
    text-decoration: underline;
  }
  .warn {
    flex: 0 0 auto;
    padding: 4px 8px;
    background: #fff4c9;
    border-top: 1px solid #e6c15a;
    font-size: 11px;
    line-height: 1.4;
  }
  .link {
    color: #0046d5;
    cursor: pointer;
  }
  .reply {
    flex: 0 0 auto;
    display: flex;
    gap: 6px;
    padding: 6px 6px 3px;
    background: #ece9d8;
    border-top: 1px solid #aca899;
  }
  .reply textarea {
    flex: 1;
    height: 48px;
    font-size: 12px;
  }
  .side {
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
  }
  .opts {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 2px 6px 6px;
    background: #ece9d8;
    font-size: 11px;
  }
  .where {
    flex: 1;
    text-align: right;
    color: #7a7a7a;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    direction: rtl;
  }
`;

/** A session in a window of its own, so several can sit side by side. */
export function SessionWindow({ project, id }) {
  return (
    <Face>
      <SessionView project={project} id={id} />
    </Face>
  );
}

function UsageLines() {
  const [use, setUse] = useState(null);
  useEffect(() => {
    let alive = true;
    const ask = () => harness.usage(false).then(u => alive && setUse(u));
    ask();
    const t = setInterval(ask, 60000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  const rows = use ? [...((use.claude && use.claude.windows) || []).map(w => ({ ...w, name: w.name.replace('This week, all models', 'Weekly').replace('This week, ', '') }))] : [];
  if (!rows.length) return <div>{use ? 'Usage is not available.' : 'Reading usage...'}</div>;
  return rows.map(w => (
    <Meter key={w.key} title={w.resets ? `Resets ${w.resets}` : ''}>
      <div className="top">
        <span>{w.name}</span>
        <span>{w.percent}%</span>
      </div>
      <div className="track">
        <div style={{ width: `${w.percent}%`, background: w.percent >= 90 ? '#c62828' : '#2a5fd0' }} />
      </div>
    </Meter>
  ));
}

const Meter = styled.div`
  margin-bottom: 5px;
  .top {
    display: flex;
    justify-content: space-between;
  }
  .track {
    height: 5px;
    background: #fff;
    border: 1px solid #9db3e6;
  }
  .track div {
    height: 100%;
  }
`;

export function SessionsApp() {
  const [list, setList] = useState(null);
  const [sel, setSel] = useState(null);
  const [find, setFind] = useState('');
  const load = useCallback(() => harness.sessions.list().then(l => setList(Array.isArray(l) ? l : [])), []);
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  const q = find.trim().toLowerCase();
  const shown = (list || []).filter(s => !q || `${s.title} ${s.folder}`.toLowerCase().includes(q));
  const cur = (list || []).find(s => sel && s.project === sel.project && s.id === sel.id);
  const active = (list || []).filter(s => s.active || s.sending).length;
  const own = s => desktop.open('session', { project: s.project, id: s.id, name: s.title });

  return (
    <Face>
      <div style={{ flex: 1, minHeight: 0, display: 'flex' }}>
        <Pane width={236} style={{ display: 'flex', flexDirection: 'column' }}>
          <Card>
            <div className="card__head">Usage</div>
            <div className="card__body">
              <UsageLines />
            </div>
          </Card>
          <Card style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', marginBottom: 0 }}>
            <div className="card__head">Sessions{active ? ` (${active} active)` : ''}</div>
            <div className="card__body" style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '6px 6px' }}>
              <Input style={{ width: '100%', marginBottom: 5 }} placeholder="Find a session" value={find} onChange={e => setFind(e.target.value)} />
              {!list && <div>Reading sessions...</div>}
              {list && shown.length === 0 && <div>No sessions found.</div>}
              {shown.map(s => (
                <Line
                  key={`${s.project}/${s.id}`}
                  on={cur && cur.id === s.id}
                  title={`${s.title}\n${s.cwd}\nDouble-click to open in its own window`}
                  onMouseDown={() => setSel({ project: s.project, id: s.id })}
                  onDoubleClick={() => own(s)}
                  onContextMenu={e => {
                    setSel({ project: s.project, id: s.id });
                    desktop.menu(e, [{ label: 'Open', bold: true, onClick: () => setSel({ project: s.project, id: s.id }) }, { label: 'Open in Its Own Window', onClick: () => own(s) }]);
                  }}
                >
                  <span className={`dot ${s.active || s.sending ? 'live' : ''}`} />
                  <span className="name">{s.title}</span>
                  <span className="age">{age(s.at)}</span>
                </Line>
              ))}
            </div>
          </Card>
        </Pane>
        {sel ? (
          <SessionView key={`${sel.project}/${sel.id}`} project={sel.project} id={sel.id} />
        ) : (
          <div style={{ flex: 1, background: '#fff', padding: 16, lineHeight: 1.6 }}>
            <b>Your Claude Code sessions</b>
            <Hint style={{ marginTop: 6, maxWidth: 520 }}>
              These are the same sessions VS Code and the terminal show: pick one on the left to read it. A session that is being worked on right now has a green dot and updates here as it goes. You can reply from here; if the session is also open in VS Code, tick "Answer in a copy" so the two do not write over each other. Double-click a session to give it a window of its own and put several side by side.
            </Hint>
          </div>
        )}
      </div>
      <StatusBar>
        <div className="cell grow">{cur ? cur.title : `${(list || []).length} sessions`}</div>
        {cur && (
          <>
            <div className="sep" />
            <div className="cell">{cur.folder}</div>
            <div className="sep" />
            <div className="cell">{cur.active ? 'active now' : `last used ${age(cur.at)} ago`}</div>
          </>
        )}
      </StatusBar>
    </Face>
  );
}

const Line = styled.div`
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 2px 4px;
  color: ${({ on }) => (on ? '#fff' : '#0c327d')};
  background: ${({ on }) => (on ? '#316ac5' : 'transparent')};
  cursor: default;
  .dot {
    flex: 0 0 7px;
    height: 7px;
    border-radius: 50%;
    background: transparent;
    border: 1px solid ${({ on }) => (on ? '#cfe0ff' : '#9db3e6')};
  }
  .dot.live {
    background: #2ed12e;
    border-color: #1c8f1c;
  }
  .name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .age {
    color: ${({ on }) => (on ? '#dbe7ff' : '#6b7fb5')};
    font-size: 10px;
  }
`;
