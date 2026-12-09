// New Task: say what you want, see how it will be done, watch it run.
//
//   Plan and build  a planner draws the job as a graph of tasks; you read it, have it audited or revised, press
//                   Build; tasks run in dependency order, several at once, each one routed (see below).
//   Quick task      one piece of work, routed: one model, a cheap draft checked by a judge, or a draft that a
//                   reviewer reads and the worker revises.
//   One model       any model on the list.
//   Side by side    the same question to several models at once, optionally merged.
import React, { useState, useEffect, useReducer, useRef, useCallback } from 'react';
import styled from 'styled-components';

import { harness } from './bridge';
import PlanGraph from './PlanGraph';
import { Face, Button, TextArea, Select, Group, Row, Label, Hint, StatusBar, Pane, Card, PaneLink, ListView, Tabs, TabBody, Prose } from './xpui';

const money = n => (n ? `$${n < 0.01 ? n.toFixed(4) : n.toFixed(2)}` : '');
const secs = ms => (ms == null ? '' : ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : ms < 600_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60000)} min`);
const ROLE = { route: 'Rate the task', solve: 'Do it', draft: 'Draft', gate: 'Quality gate', escalate: 'Stronger model takes over', critique: 'Review', revise: 'Revise', plan: 'Write the plan', audit: 'Audit the plan', review: 'Review', execute: 'Carry out', answer: 'Answer', merge: 'Merge answers' };
const roleName = r => ROLE[r] || r;
const MODES = { plan: 'Plan and build', routed: 'Quick task', single: 'One model', multi: 'Side by side' };
const ENGINE = { claude: 'Claude Code' };
const EFFORT = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
const NODE_WORD = { pending: 'Waiting', running: 'Running', done: 'Done', failed: 'Failed', blocked: 'Not run', stopped: 'Stopped' };

const newRun = (id, extra) => ({ id, prompt: '', mode: '', legs: [], planText: '', plan: null, nodes: {}, audit: null, done: null, running: true, startedAt: Date.now(), leg: null, node: null, tab: 'step', ...extra });

function fromRecord(record) {
  return newRun(record.id, {
    prompt: record.prompt,
    mode: (record.spec && (record.spec.kind || record.spec.mode)) || '',
    legs: (record.legs || []).map(l => ({ ...l, status: l.ok ? 'done' : 'failed', text: '', tools: [] })),
    planText: record.reason || '',
    plan: record.plan || null,
    nodes: record.nodes || {},
    audit: record.audit || null,
    done: record,
    running: false,
    tab: record.plan ? 'task' : 'answer',
    node: record.plan ? record.plan.tasks[0].id : null,
  });
}

function reducer(state, action) {
  const put = (id, fn) => (state.runs[id] ? { ...state, runs: { ...state.runs, [id]: fn(state.runs[id]) } } : state);
  switch (action.type) {
    case 'show':
      return { runs: { ...state.runs, [action.record.id]: fromRecord(action.record) }, current: action.record.id };
    case 'open':
      return { ...state, current: action.id };
    case 'new':
      return { ...state, current: null };
    case 'pick':
      return put(action.id, r => ({ ...r, ...action.patch }));
    case 'event': {
      const ev = action.ev;
      const id = ev.taskId;
      if (ev.type === 'begin') {
        const old = state.runs[id];
        // Building, auditing or revising a plan continues the same task.
        const run = old
          ? { ...old, running: true, done: null, startedAt: Date.now(), phase: ev.mode, ...(ev.mode === 'plan' ? { nodes: {}, audit: null } : {}), tab: ev.mode === 'build' ? 'task' : old.tab }
          : newRun(id, { prompt: ev.prompt, mode: ev.mode, phase: ev.mode, tab: ev.mode === 'plan' ? 'task' : 'step' });
        return { ...state, runs: { ...state.runs, [id]: run } };
      }
      if (!state.runs[id]) return state;
      if (ev.type === 'plan') return put(id, r => (ev.plan ? { ...r, plan: ev.plan, nodes: {}, node: ev.plan.tasks[0].id, tab: 'task' } : { ...r, planText: ev.text }));
      if (ev.type === 'audit') return put(id, r => ({ ...r, audit: ev.audit, tab: 'report' }));
      if (ev.type === 'node') return put(id, r => ({ ...r, nodes: { ...r.nodes, [ev.nodeId]: { ...r.nodes[ev.nodeId], ...ev, result: ev.summary !== undefined ? ev.summary : (r.nodes[ev.nodeId] || {}).result } } }));
      if (ev.type === 'leg-start') return put(id, r => ({ ...r, legs: [...r.legs, { ...ev.leg, status: 'running', text: '', tools: [], startedAt: Date.now() }], leg: r.tab === 'step' && !r.plan ? ev.leg.id : r.leg }));
      if (ev.type === 'leg-text' || ev.type === 'leg-tool' || ev.type === 'leg-end') {
        return put(id, r => ({
          ...r,
          legs: r.legs.map(l => {
            if (l.id !== ev.legId || l.status !== 'running') return l;
            if (ev.type === 'leg-text') return { ...l, text: ev.brk ? (l.text && !l.text.endsWith('\n\n') ? `${l.text}\n\n` : l.text) : l.text + ev.delta };
            if (ev.type === 'leg-tool') return { ...l, tools: [...l.tools, { name: ev.name, input: ev.input, at: l.text.length }] };
            return { ...l, status: ev.ok ? 'done' : 'failed', ms: ev.ms, costUsd: ev.costUsd, error: ev.error, text: l.text || ev.text || '' };
          }),
        }));
      }
      if (ev.type === 'done') {
        return put(id, r => {
          const known = new Map(r.legs.map(l => [l.id, l]));
          const legs = (ev.legs || []).map(l => ({ text: '', tools: [], ...(known.get(l.id) || {}), ...l, status: l.ok ? 'done' : 'failed' }));
          return { ...r, legs: legs.length ? legs : r.legs, plan: ev.plan || r.plan, nodes: ev.nodes || r.nodes, audit: ev.audit || r.audit, done: ev, running: false, tab: ev.plan ? (ev.phase === 'built' ? 'report' : r.tab) : 'answer' };
        });
      }
      return state;
    }
    default:
      return state;
  }
}

const startForm = { prompt: '', mode: 'single', objective: 'balanced', pattern: 'auto', model: '', effort: '', change: false, models: [], merge: '', cwd: '', lanes: {} };

function ModelSelect({ models, value, onChange, none, style }) {
  return (
    <Select value={value || ''} onChange={e => onChange(e.target.value)} style={style}>
      {none && <option value="">{none}</option>}
      {models.map(m => (
        <option key={m.id} value={m.id}>
          {m.label}
        </option>
      ))}
    </Select>
  );
}

function TaskApp({ isFocus, folder }) {
  const [form, setForm] = useState(startForm);
  const [models, setModels] = useState([]);
  const [history, setHistory] = useState([]);
  const [state, dispatch] = useReducer(reducer, { runs: {}, current: null });
  const [problem, setProblem] = useState('');
  const [picked, setPicked] = useState([]); // folders used before, chosen with Browse or handed over by a folder window
  const [reply, setReply] = useState('');
  const [revising, setRevising] = useState(false);
  const [parallel, setParallel] = useState(3);
  const [, tick] = useState(0);
  const promptRef = useRef(null);

  const set = patch => setForm(f => ({ ...f, ...patch }));
  const refreshHistory = useCallback(() => harness.task.list().then(setHistory), []);

  useEffect(() => {
    Promise.all([harness.models(false), harness.lanes()]).then(([list, lanes]) => {
      setModels(list);
      setForm(f => {
        // A new task starts as One model on the strongest model at medium effort.
        const model = f.model || lanes.frontier || lanes.balanced || (list[0] || {}).id || '';
        const picked = list.find(m => m.id === model);
        return {
          ...f,
          lanes: { ...lanes, ...f.lanes },
          model,
          effort: f.effort || (!f.model && picked && (picked.efforts || []).includes('medium') ? 'medium' : ''),
          models: f.models.length ? f.models : [lanes.balanced, lanes.critic].filter((x, i, a) => x && a.indexOf(x) === i),
        };
      });
    });
    refreshHistory();
    harness.folder.recent().then(list => Array.isArray(list) && setPicked(p => [...new Set([...p, ...list])]));
    return harness.task.onEvent(ev => {
      dispatch({ type: 'event', ev });
      if (ev.type === 'done') refreshHistory();
    });
  }, [refreshHistory]);

  // A folder window can hand its folder over: "Start a task in this folder".
  useEffect(() => {
    if (!folder) return;
    setPicked(p => (p.includes(folder) ? p : [...p, folder]));
    setForm(f => ({ ...f, cwd: folder }));
    dispatch({ type: 'new' });
  }, [folder]);

  const run = state.current ? state.runs[state.current] : null;
  const anyRunning = Object.values(state.runs).some(r => r.running);
  useEffect(() => {
    if (!anyRunning) return undefined;
    const t = setInterval(() => tick(n => n + 1), 1000);
    return () => clearInterval(t);
  }, [anyRunning]);
  useEffect(() => {
    setReply('');
    setRevising(false);
  }, [state.current]);

  const chosen = models.find(m => m.id === form.model);
  const routed = form.mode === 'plan' || form.mode === 'routed';

  // The window shows a task as soon as it has started it. (The "begin" event can arrive before or after this.)
  const began = r => {
    if (!r || r.error) {
      setProblem((r && r.error) || 'The task did not start.');
      return false;
    }
    dispatch({ type: 'open', id: r.id });
    return true;
  };

  function specFrom(prompt) {
    return {
      prompt,
      mode: form.mode,
      cwd: form.cwd,
      objective: form.objective,
      pattern: form.pattern,
      lanes: form.lanes,
      model: form.model,
      effort: form.mode === 'single' ? form.effort : '',
      tools: form.change ? 'all' : 'read',
      models: form.models,
      merge: form.merge,
    };
  }

  function start() {
    const prompt = form.prompt.trim();
    if (!prompt) {
      setProblem('Type what the task should do.');
      if (promptRef.current) promptRef.current.focus();
      return;
    }
    if (form.mode === 'multi' && form.models.length < 2) return setProblem('Tick at least two models to run side by side.');
    setProblem('');
    return harness.task.start(specFrom(prompt)).then(r => began(r) && set({ prompt: '' }));
  }

  function sendReply() {
    const text = reply.trim();
    if (!text || !run || !run.done) return;
    const spec = run.done.spec || {};
    harness.task
      .start({ prompt: text, after: run.id, mode: spec.kind === 'plan' ? 'routed' : spec.mode || 'routed', objective: spec.objective, pattern: spec.pattern, lanes: spec.lanes || form.lanes, model: spec.model, effort: spec.effort, tools: spec.tools || 'read', models: spec.models, merge: spec.merge })
      .then(r => began(r) && setReply(''));
  }

  const planCall = (fn, arg) =>
    fn({ id: run.id, ...arg }).then(r => {
      if (!r || r.error) setProblem((r && r.error) || 'That did not start.');
      else setProblem('');
    });

  function browse() {
    harness.folder.pick().then(dir => {
      if (!dir) return;
      setPicked(p => (p.includes(dir) ? p : [...p, dir]));
      set({ cwd: dir });
    });
  }

  const openPast = id => (state.runs[id] ? dispatch({ type: 'open', id }) : harness.task.read(id).then(record => record && dispatch({ type: 'show', record })));

  const leg = run && (run.legs.find(l => l.id === run.leg) || run.legs[run.legs.length - 1]);
  const elapsed = run ? (run.running ? Date.now() - run.startedAt : run.done ? run.done.ms : 0) : 0;
  const total = run ? (run.done && !run.running ? run.done.costUsd : run.legs.reduce((a, l) => a + (l.costUsd || 0), 0)) : 0;
  const pick = patch => dispatch({ type: 'pick', id: run.id, patch });
  const live = Object.values(state.runs).filter(r => r.running);
  const past = history.filter(t => !live.some(r => r.id === t.id));

  return (
    <Face>
      <Body>
        <Pane width={178}>
          <Card>
            <div className="card__head">Task</div>
            <div className="card__body">
              <PaneLink onClick={() => dispatch({ type: 'new' })}>Start a new task</PaneLink>
              <PaneLink onClick={() => harness.task.cancel(run.id)} disabled={!run || !run.running}>
                Stop this task
              </PaneLink>
              <PaneLink onClick={() => harness.folder.open(run.id)} disabled={!run || !run.done}>
                Open its folder
              </PaneLink>
            </div>
          </Card>
          {live.length > 0 && (
            <Card>
              <div className="card__head">Running now</div>
              <div className="card__body">
                {live.map(r => (
                  <PaneLink key={r.id} active={r.id === state.current} title={r.prompt} onClick={() => dispatch({ type: 'open', id: r.id })}>
                    {(r.plan && r.plan.title) || r.prompt}
                  </PaneLink>
                ))}
              </div>
            </Card>
          )}
          <Card>
            <div className="card__head">Recent tasks</div>
            <div className="card__body">
              {past.length === 0 && <div>None yet.</div>}
              {past.slice(0, 14).map(t => (
                <PaneLink key={t.id} active={t.id === state.current} title={t.prompt} onClick={() => openPast(t.id)}>
                  {t.ok ? '' : t.phase === 'planned' ? '' : '(failed) '}
                  {t.title || t.prompt}
                </PaneLink>
              ))}
            </div>
          </Card>
        </Pane>

        {!run && (
          <Main>
            <div>What should it do?</div>
            <TextArea
              ref={promptRef}
              style={{ flex: '1 1 70px', minHeight: 60 }}
              value={form.prompt}
              onChange={e => set({ prompt: e.target.value })}
              onKeyDown={e => e.key === 'Enter' && e.ctrlKey && start()}
              placeholder="Describe the goal. For work on a project, pick its folder below."
              autoFocus={isFocus}
            />
            <Group>
              <legend>Run it with</legend>
              <Row gap={14} wrap>
                {Object.keys(MODES).map(m => (
                  <Label key={m}>
                    <input type="radio" name="mode" checked={form.mode === m} onChange={() => set({ mode: m })} />
                    {MODES[m]}
                  </Label>
                ))}
              </Row>
              <div style={{ height: 8 }} />
              {routed && (
                <>
                  <Row gap={10} wrap>
                    <Label>
                      Goal
                      <Select value={form.objective} onChange={e => set({ objective: e.target.value })}>
                        <option value="fast">Fast</option>
                        <option value="balanced">Balanced</option>
                        <option value="quality">Quality</option>
                      </Select>
                    </Label>
                    {form.mode === 'routed' && (
                      <Label>
                        Workflow
                        <Select value={form.pattern} onChange={e => set({ pattern: e.target.value })}>
                          <option value="auto">Auto (router decides)</option>
                          <option value="single">Single</option>
                          <option value="cascade">Cascade</option>
                          <option value="critique">Critique</option>
                        </Select>
                      </Label>
                    )}
                    {form.mode === 'routed' && (
                      <Label>
                        <input type="checkbox" checked={form.change} onChange={e => set({ change: e.target.checked })} />
                        Let it change files and run commands
                      </Label>
                    )}
                  </Row>
                  <Lanes>
                    {[
                      ['fast', 'Fast'],
                      ['balanced', 'Balanced'],
                      ['frontier', 'Strong'],
                      ['critic', 'Critic'],
                    ].map(([key, name]) => (
                      <label key={key}>
                        <span>{name}</span>
                        <ModelSelect models={models} value={form.lanes[key]} onChange={v => set({ lanes: { ...form.lanes, [key]: v } })} />
                      </label>
                    ))}
                  </Lanes>
                  <Hint>
                    {form.mode === 'plan'
                      ? 'The Strong model reads the folder and draws the job as a graph of tasks. Nothing changes until you press Build. Then each task goes to the model its difficulty calls for: easy ones to Fast with a quality gate, hard ones to Strong with a review by the Critic. Checks are done by the Critic.'
                      : 'A router rates the request. Easy: the Fast model drafts and a judge checks it, with a stronger model taking over if it is rejected. Hard: the Strong model does it and the Critic reviews it.'}
                  </Hint>
                </>
              )}
              {form.mode === 'single' && (
                <>
                  <Row gap={10} wrap>
                    <Label>
                      Model
                      <ModelSelect models={models} value={form.model} onChange={v => set({ model: v, effort: '' })} />
                    </Label>
                    <Label title="How hard the model thinks before it answers. Higher is slower and uses more of the plan.">
                      Effort
                      <Select value={form.effort} onChange={e => set({ effort: e.target.value })} disabled={!chosen || !(chosen.efforts || []).length}>
                        <option value="">{chosen && chosen.effort ? `Default (${EFFORT[chosen.effort] || chosen.effort})` : chosen && !(chosen.efforts || []).length ? 'Not adjustable' : 'Default'}</option>
                        {((chosen && chosen.efforts) || []).map(e => (
                          <option key={e} value={e}>
                            {EFFORT[e] || e}
                          </option>
                        ))}
                      </Select>
                    </Label>
                    <Label>
                      <input type="checkbox" checked={form.change} onChange={e => set({ change: e.target.checked })} />
                      Let it change files and run commands
                    </Label>
                  </Row>
                  <Hint style={{ marginTop: 6 }}>
                    {form.change ? 'Claude Code checks each risky action before it runs. Nobody is asked: what it will not approve by itself is refused.' : 'It can read the folder and answer, and it cannot change anything.'}
                  </Hint>
                </>
              )}
              {form.mode === 'multi' && (
                <>
                  <Row gap={12} wrap>
                    {models.map(m => (
                      <Label key={m.id}>
                        <input type="checkbox" checked={form.models.includes(m.id)} onChange={e => set({ models: e.target.checked ? [...form.models, m.id] : form.models.filter(x => x !== m.id) })} />
                        {m.label}
                      </Label>
                    ))}
                  </Row>
                  <Row gap={10} style={{ marginTop: 7 }}>
                    <Label>
                      Then merge the answers with
                      <ModelSelect models={models} value={form.merge} onChange={v => set({ merge: v })} none="Nothing (show each answer)" />
                    </Label>
                  </Row>
                  <Hint style={{ marginTop: 6 }}>Every ticked model answers the same question at once, with no tools.</Hint>
                </>
              )}
            </Group>
            <Row gap={8}>
              <Label style={{ flex: 1, minWidth: 0 }}>
                Folder
                <Select style={{ flex: 1, minWidth: 0 }} value={form.cwd} onChange={e => set({ cwd: e.target.value })}>
                  <option value="">A new empty folder for this task</option>
                  {picked.map(dir => (
                    <option key={dir} value={dir}>
                      {dir}
                    </option>
                  ))}
                </Select>
              </Label>
              <Button onClick={browse}>Browse...</Button>
            </Row>
            <Row gap={14} wrap>
              <div style={{ flex: 1, color: '#b00020', textAlign: 'right' }}>{problem}</div>
              <Button onClick={start}>{form.mode === 'plan' ? 'Plan' : 'Start'}</Button>
            </Row>
          </Main>
        )}

        {run && run.plan && (
          <Main>
            <Asked title={run.prompt}>{run.prompt}</Asked>
            <PlanGraph plan={run.plan} nodes={run.nodes} selected={run.node} onSelect={id => pick({ node: id, tab: 'task' })} />
            {revising ? (
              <Row gap={6} style={{ alignItems: 'stretch' }}>
                <TextArea style={{ flex: 1, height: 44 }} value={reply} onChange={e => setReply(e.target.value)} placeholder="What should change in the plan?" autoFocus />
                <Button disabled={!reply.trim()} onClick={() => planCall(harness.task.revise, { feedback: reply.trim() }).then(() => setRevising(false))}>
                  Send
                </Button>
                <Button onClick={() => setRevising(false)}>Cancel</Button>
              </Row>
            ) : (
              <Row gap={6} wrap>
                {run.running ? (
                  <Button onClick={() => harness.task.cancel(run.id)}>Stop</Button>
                ) : (
                  <>
                    <Button className="main" onClick={() => planCall(harness.task.build, { parallel })}>
                      {Object.values(run.nodes).some(n => n.status === 'done') ? (run.plan.tasks.every(t => (run.nodes[t.id] || {}).status === 'done') ? 'Build again' : 'Build the rest') : 'Build'}
                    </Button>
                    <Button onClick={() => planCall(harness.task.audit)}>Audit</Button>
                    <Button onClick={() => setRevising(true)}>Revise...</Button>
                  </>
                )}
                <Label>
                  At once
                  <Select value={parallel} onChange={e => setParallel(Number(e.target.value))} disabled={run.running}>
                    {[1, 2, 3, 4, 6].map(n => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </Select>
                </Label>
                <Progress tasks={run.plan.tasks} nodes={run.nodes} />
                <div style={{ color: '#b00020' }}>{problem}</div>
              </Row>
            )}
            {run.plan.warnings && run.plan.warnings.length > 0 && (
              <Hint style={{ color: '#9a5b00' }}>
                {run.plan.warnings.map(w => `Tasks ${w.a} and ${w.b} can run together and both own ${w.path}.`).join(' ')} Revise the plan or set "At once" to 1.
              </Hint>
            )}
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
              <Tabs>
                {[
                  ['task', 'Task'],
                  ['steps', `Steps (${run.legs.length})`],
                  ['report', 'Report'],
                ].map(([key, name]) => (
                  <div key={key} className={`tab ${run.tab === key ? 'on' : ''}`} onMouseDown={() => pick({ tab: key })}>
                    {name}
                  </div>
                ))}
              </Tabs>
              <TabBody>
                {run.tab === 'task' && <NodeDetails plan={run.plan} node={run.node} nodes={run.nodes} legs={run.legs} />}
                {run.tab === 'steps' && (
                  <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column' }}>
                    <LegTable legs={run.legs} selected={leg && leg.id} onSelect={id => pick({ leg: id })} withTask style={{ flex: '0 0 45%', border: 0, borderBottom: '1px solid #919b9c' }} />
                    <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
                      <StepOutput leg={leg} />
                    </div>
                  </div>
                )}
                {run.tab === 'report' && (
                  <Prose>
                    {run.audit && (
                      <div style={{ marginBottom: 10 }}>
                        <b>
                          Audit by {run.audit.model}: {run.audit.unreadable ? 'its reply could not be read' : run.audit.verdict === 'revise' ? 'asks for changes' : 'the plan is sound'}
                        </b>
                        {run.audit.issues.map((x, i) => (
                          <div key={i}>
                            [{x.severity}]{x.task ? ` task ${x.task}:` : ''} {x.issue}
                            {x.suggestion ? ` Suggestion: ${x.suggestion}` : ''}
                          </div>
                        ))}
                      </div>
                    )}
                    {run.done && run.done.error && <div className="bad">{run.done.error}</div>}
                    {run.done && run.done.phase === 'built' ? run.done.result : <span className="muted">{run.audit ? '' : 'The report appears here after a build. Audit asks the Critic model to review the plan first.'}</span>}
                  </Prose>
                )}
              </TabBody>
            </div>
          </Main>
        )}

        {run && !run.plan && (
          <Main>
            <Asked title={run.prompt}>{run.prompt}</Asked>
            {run.planText && <Hint>Route: {run.planText}</Hint>}
            <LegTable legs={run.legs} selected={run.tab === 'step' && leg ? leg.id : null} onSelect={id => pick({ leg: id, tab: 'step' })} empty={run.mode === 'plan' ? 'Writing the plan...' : 'Starting...'} style={{ flex: '0 0 auto', maxHeight: 132 }} />
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
              <Tabs>
                <div className={`tab ${run.tab === 'answer' ? 'on' : ''}`} onMouseDown={() => pick({ tab: 'answer' })}>
                  Answer
                </div>
                <div className={`tab ${run.tab === 'step' ? 'on' : ''}`} onMouseDown={() => pick({ tab: 'step' })}>
                  Step output
                </div>
              </Tabs>
              <TabBody>
                {run.tab === 'answer' ? (
                  <Prose>
                    {!run.done && <span className="muted">The answer appears here when the task finishes.</span>}
                    {run.done && run.done.error && <div className="bad">{run.done.error}</div>}
                    {run.done && run.done.critique && (
                      <div className="muted">
                        Review: {run.done.critique.unreadable ? 'the reply could not be read, so nothing was changed' : run.done.critique.verdict === 'revise' ? `asked for changes${run.done.revised ? ', and the answer was revised' : ''}` : 'approved'}
                        {(run.done.critique.issues || []).map((x, i) => (
                          <div key={i}>
                            {'  '}[{x.severity}] {x.issue}
                          </div>
                        ))}
                        {'\n'}
                      </div>
                    )}
                    {run.done && run.done.gate && !run.done.gate.accept && <div className="muted">Quality gate rejected the first draft: {(run.done.gate.issues || []).join('; ')}{'\n\n'}</div>}
                    {run.done && run.done.result}
                  </Prose>
                ) : (
                  <StepOutput leg={leg} />
                )}
              </TabBody>
            </div>
            {run.done && !run.running && (
              <Row gap={6} style={{ alignItems: 'stretch' }}>
                <TextArea style={{ flex: 1, height: 40 }} value={reply} onChange={e => setReply(e.target.value)} onKeyDown={e => e.key === 'Enter' && e.ctrlKey && sendReply()} placeholder="Reply to continue in the same folder (Ctrl+Enter)" />
                <Button disabled={!reply.trim()} onClick={sendReply}>
                  Send
                </Button>
              </Row>
            )}
          </Main>
        )}
      </Body>
      <StatusBar>
        <div className="cell grow">
          {!run && (models.length ? `${models.length} Claude model${models.length === 1 ? '' : 's'}${models.some(m => m.available === false) ? ' (Claude Code was not found on this PC)' : ''}` : 'Looking for models...')}
          {run && run.running && `Running: ${run.phase === 'build' ? 'building the plan' : run.phase === 'audit' ? 'auditing the plan' : run.phase === 'plan' ? 'writing the plan' : MODES[run.mode] || ''}`}
          {run && !run.running && run.done && (run.done.cancelled ? 'Stopped' : run.done.phase === 'planned' ? (run.done.ok ? 'Plan ready: read it, then Build' : 'Failed') : run.done.ok ? 'Done' : 'Failed')}
          {run && !run.running && run.done && run.done.pattern && run.done.phase !== 'planned' ? `: ${run.done.pattern}${run.done.escalated ? ', escalated' : ''}` : ''}
        </div>
        {run && (
          <>
            <div className="sep" />
            <div className="cell">
              {run.legs.length} step{run.legs.length === 1 ? '' : 's'}
            </div>
            <div className="sep" />
            <div className="cell">{secs(elapsed)}</div>
            <div className="sep" />
            <div className="cell" title="What these calls would cost at API list prices. On a Claude plan nothing is billed per call.">
              est. {money(total) || '$0'}
            </div>
          </>
        )}
      </StatusBar>
    </Face>
  );
}

function Progress({ tasks, nodes }) {
  const done = tasks.filter(t => (nodes[t.id] || {}).status === 'done').length;
  const bad = tasks.filter(t => ['failed', 'blocked'].includes((nodes[t.id] || {}).status)).length;
  return (
    <Meter title={`${done} of ${tasks.length} tasks done${bad ? `, ${bad} not finished` : ''}`}>
      <span>
        Tasks {done}/{tasks.length}
      </span>
      <div className="track">
        <div style={{ width: `${(done / tasks.length) * 100}%` }} />
      </div>
    </Meter>
  );
}

function NodeDetails({ plan, node, nodes, legs }) {
  const t = plan.tasks.find(x => x.id === node) || plan.tasks[0];
  const n = nodes[t.id] || {};
  const mine = legs.filter(l => l.nodeId === t.id);
  const how = t.route || {};
  return (
    <Prose>
      <b>
        #{t.id} {t.title}
      </b>
      <Chips>
        <span>{t.kind}</span>
        <span>
          {t.difficulty}
          {how.pattern ? `: ${how.pattern}` : ''}
        </span>
        {t.deps.length > 0 && <span>after {t.deps.map(d => `#${d}`).join(' ')}</span>}
        {t.owns.length > 0 && <span title={t.owns.join('\n')}>owns {t.owns.length}</span>}
        <span className={`st ${n.status || 'pending'}`}>
          {NODE_WORD[n.status || 'pending']}
          {n.verdict ? `: ${n.verdict.toUpperCase()}` : ''}
          {n.worker && n.status === 'running' ? ` (${n.worker})` : ''}
        </span>
      </Chips>
      {t.owns.length > 0 && <div className="tool">{t.owns.join('   ')}</div>}
      {'\n'}
      {t.details}
      {mine.length > 0 && (
        <div className="muted">
          {'\n'}
          {mine.map(l => `${roleName(l.role)}: ${l.label || l.model} (${l.status === 'running' ? 'running' : l.status === 'done' ? secs(l.ms) : 'failed'})`).join('   ')}
          {n.escalated ? '   escalated' : ''}
          {n.revised ? '   revised after review' : ''}
        </div>
      )}
      {n.error && <div className="bad">{'\n'}{n.error}</div>}
      {n.result && (
        <>
          {'\n'}
          <b>Report</b>
          {'\n'}
          {n.result}
        </>
      )}
    </Prose>
  );
}

function LegTable({ legs, selected, onSelect, withTask, empty, style }) {
  return (
    <ListView style={style}>
      <table>
        <thead>
          <tr>
            {withTask && <th style={{ width: '7%' }}>Task</th>}
            <th style={{ width: withTask ? '24%' : '27%' }}>Step</th>
            <th style={{ width: '29%' }}>Model</th>
            <th style={{ width: '14%' }}>Runs on</th>
            <th style={{ width: '11%' }}>Status</th>
            <th style={{ width: '8%' }}>Time</th>
            <th style={{ width: '8%' }}>Est. cost</th>
          </tr>
        </thead>
        <tbody>
          {legs.map(l => (
            <tr key={l.id} className={l.id === selected ? 'sel' : ''} onMouseDown={() => onSelect(l.id)}>
              {withTask && <td>{l.nodeId !== undefined ? `#${l.nodeId}` : ''}</td>}
              <td>{roleName(l.role)}</td>
              <td title={l.model}>
                {l.label || l.model}
                {l.effort ? ` (${l.effort})` : ''}
              </td>
              <td>{ENGINE[l.engine] || l.engine}</td>
              <td>{l.status === 'running' ? 'Running...' : l.status === 'done' ? 'Done' : 'Failed'}</td>
              <td>{l.status === 'running' ? secs(Date.now() - (l.startedAt || Date.now())) : secs(l.ms)}</td>
              <td>{money(l.costUsd)}</td>
            </tr>
          ))}
          {legs.length === 0 && (
            <tr>
              <td colSpan={withTask ? 7 : 6} style={{ color: '#7a7a7a' }}>
                {empty || 'No steps yet.'}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </ListView>
  );
}

function StepOutput({ leg }) {
  const end = useRef(null);
  const len = leg ? leg.text.length + leg.tools.length : 0;
  useEffect(() => {
    if (end.current && leg && leg.status === 'running') end.current.scrollIntoView({ block: 'end' });
  }, [len, leg]);
  if (!leg) return <Prose><span className="muted">No step yet.</span></Prose>;
  // Tool calls are shown where they happened in the text.
  const parts = [];
  let at = 0;
  leg.tools.forEach((t, i) => {
    if (t.at > at) parts.push(<span key={`t${i}`}>{leg.text.slice(at, t.at)}</span>);
    parts.push(
      <div key={`c${i}`} className="tool">
        {'> '}
        {t.name} {t.input}
      </div>,
    );
    at = Math.max(at, t.at);
  });
  parts.push(<span key="rest">{leg.text.slice(at)}</span>);
  return (
    <Prose>
      {parts}
      {!leg.text && !leg.tools.length && <span className="muted">{leg.status === 'running' ? 'Working...' : 'This step left no text here (an earlier session, or a step that only returns its result).'}</span>}
      {leg.error && <div className="bad">{leg.error}</div>}
      <div ref={end} />
    </Prose>
  );
}

const Body = styled.div`
  flex: 1;
  min-height: 0;
  display: flex;
`;

const Main = styled.div`
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px;
  button.main {
    font-weight: 700;
  }
`;

const Asked = styled.div`
  flex: 0 0 auto;
  max-height: 34px;
  overflow: hidden;
  padding: 3px 6px;
  border: 1px solid #d0d0bf;
  background: #fffff1;
  line-height: 1.4;
  user-select: text;
`;

const Lanes = styled.div`
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px 8px;
  margin: 8px 0 6px;
  label {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  label span {
    color: #5a5a5a;
  }
  select {
    width: 100%;
  }
`;

const Meter = styled.div`
  flex: 1;
  min-width: 150px;
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: flex-end;
  white-space: nowrap;
  .track {
    width: 140px;
    height: 13px;
    border: 1px solid #686868;
    border-radius: 3px;
    background: #fff;
    padding: 1px;
    box-sizing: border-box;
  }
  .track div {
    height: 100%;
    background: repeating-linear-gradient(to right, #2ed12e 0 8px, #fff 8px 10px);
    transition: width 0.3s;
  }
`;

const Chips = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin: 5px 0 6px;
  white-space: normal;
  span {
    border: 1px solid #aca899;
    border-radius: 3px;
    background: #f4f3ee;
    padding: 0 5px;
    font-size: 11px;
    line-height: 16px;
  }
  .st.running {
    background: #fff4c9;
    border-color: #e68b2c;
  }
  .st.done {
    background: #dff3d9;
    border-color: #3a9b35;
  }
  .st.failed {
    background: #fbdcdc;
    border-color: #c0392b;
  }
`;

export default TaskApp;
