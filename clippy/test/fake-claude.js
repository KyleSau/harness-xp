// A stand-in for claude.exe in the brain tests. It speaks the same stream-json protocol as `claude -p
// --input-format stream-json --output-format stream-json --include-partial-messages` (an init at the start of every
// turn, streamed text, tool_use with a can_use_tool control_request, interrupts, results) and appends what it was
// started with and what it read to the file in FAKE_CLAUDE_LOG (of its environment only which of a few names are
// set: never a value).
//
// A word in the message picks the behaviour: hello (default), tool <command>, auto, think, slow, hang, quiet,
// die, notsignedin, otherctl, cancelperm.
'use strict';

const fs = require('node:fs');

const argv = process.argv.slice(2);
// A bare `node --test` runs every .js under test/: started that way (not as a stand-in CLI), there is nothing to do.
if (!argv.includes('--input-format')) process.exit(0);
const logFile = process.env.FAKE_CLAUDE_LOG;
const rec = (o) => {
  if (logFile) fs.appendFileSync(logFile, `${JSON.stringify({ pid: process.pid, ...o })}\n`);
};
const arg = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

const resume = arg('--resume');
// Which of these it was started with (names only), so a test can see what Clippy hands on and what it leaves out.
const PROBE = ['ANTHROPIC_API_KEY', 'CLIPPY_TEST_PASSES', 'ELECTRON_RUN_AS_NODE', 'CLAUDECODE', 'CLAUDE_CODE_SESSION_ID'];
rec({ t: 'argv', argv, cwd: process.cwd(), env: PROBE.filter((name) => process.env[name] !== undefined) });
if (resume === 'missing-session') {
  process.stderr.write('No conversation found with session ID: missing-session\n');
  process.exit(1);
}
const sessionId = resume || `sess-${process.pid}-${Date.now()}`;
const model = arg('--model');

const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stream = (event) => out({ type: 'stream_event', event, session_id: sessionId, parent_tool_use_id: null, uuid: 'u' });
const assistant = (id, content) => out({ type: 'assistant', message: { id, type: 'message', role: 'assistant', model, content }, session_id: sessionId, parent_tool_use_id: null });

let cost = 0;
let msgN = 0;
let reqN = 0;
let mode = '';
let interrupted = false;
let wakeOnInterrupt = null;
const pending = new Map(); // request_id -> resolve(response)

function result(text, extra = {}) {
  cost += 0.01;
  out({ type: 'result', subtype: 'success', is_error: false, result: text, total_cost_usd: Number(cost.toFixed(4)), duration_ms: 5, num_turns: 1, session_id: sessionId, ...extra });
}

function stopped() {
  cost += 0.001;
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: '', total_cost_usd: Number(cost.toFixed(4)), duration_ms: 5, num_turns: 1, session_id: sessionId });
}

/** A whole streamed text message: message_start, one text block in pieces, the assistant message, message_stop. */
function textMessage(parts) {
  const id = `msg_${++msgN}`;
  stream({ type: 'message_start', message: { id, role: 'assistant', content: [] } });
  stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  for (const p of parts) stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: p } });
  stream({ type: 'content_block_stop', index: 0 });
  assistant(id, [{ type: 'text', text: parts.join('') }]);
  stream({ type: 'message_delta', delta: { stop_reason: 'end_turn' } });
  stream({ type: 'message_stop' });
}

/** A control_request to the host; resolves with its response object. */
function ask(request) {
  const request_id = `req_${++reqN}`;
  const answered = new Promise((resolve) => pending.set(request_id, resolve));
  out({ type: 'control_request', request_id, request });
  return { request_id, answered };
}

async function toolTurn(command, askFirst) {
  const id = `msg_${++msgN}`;
  const toolId = `toolu_${msgN}`;
  stream({ type: 'message_start', message: { id, role: 'assistant', content: [] } });
  stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Let me check.' } });
  stream({ type: 'content_block_stop', index: 0 });
  assistant(id, [{ type: 'text', text: 'Let me check.' }]);
  stream({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: toolId, name: 'PowerShell', input: {} } });
  stream({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command }) } });
  stream({ type: 'content_block_stop', index: 1 });
  assistant(id, [{ type: 'tool_use', id: toolId, name: 'PowerShell', input: { command } }]);
  stream({ type: 'message_delta', delta: { stop_reason: 'tool_use' } });
  stream({ type: 'message_stop' });
  let allowed = true;
  let denied = 'Denied.';
  if (askFirst) {
    const q = ask({ subtype: 'can_use_tool', tool_name: 'PowerShell', display_name: 'PowerShell', input: { command }, tool_use_id: toolId, permission_suggestions: [], description: 'Runs a command' });
    const resp = await q.answered;
    rec({ t: 'permission-answer', request_id: q.request_id, resp });
    allowed = !!resp && resp.subtype === 'success' && !!resp.response && resp.response.behavior === 'allow';
    if (!allowed && resp && resp.response && resp.response.message) denied = String(resp.response.message);
  }
  if (interrupted) return stopped();
  // A deny's message comes back to the model as the tool's error, as the real CLI does.
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: allowed ? 'Saturday' : denied, is_error: !allowed }] }, session_id: sessionId, parent_tool_use_id: null });
  if (allowed) {
    textMessage(['It is ', 'Saturday.']);
    result('It is Saturday.');
  } else {
    textMessage(["OK, I won't."]);
    result("OK, I won't.");
  }
}

async function turn(text) {
  interrupted = false;
  mode = '';
  // Like the real CLI, the init says what it runs with: no MCP servers under --strict-mcp-config, else its own.
  const servers = argv.includes('--strict-mcp-config') ? [] : [{ name: 'from-settings', status: 'connected' }];
  out({ type: 'system', subtype: 'init', session_id: sessionId, model, cwd: process.cwd(), tools: ['Bash', 'PowerShell', 'Read'], mcp_servers: servers, permissionMode: arg('--permission-mode') || 'default' });
  const w = text.toLowerCase();
  if (w.includes('notsignedin')) {
    out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login', total_cost_usd: cost, session_id: sessionId });
    return;
  }
  if (w.includes('die')) {
    stream({ type: 'message_start', message: { id: `msg_${++msgN}` } });
    stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Starting' } });
    await sleep(50);
    process.exit(3);
  }
  if (w.includes('think')) {
    const id = `msg_${++msgN}`;
    stream({ type: 'message_start', message: { id } });
    stream({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } });
    stream({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'secret reasoning' } });
    stream({ type: 'content_block_stop', index: 0 });
    stream({ type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } });
    stream({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Thought it over.' } });
    stream({ type: 'content_block_stop', index: 1 });
    assistant(id, [{ type: 'thinking', thinking: 'secret reasoning', signature: 's' }, { type: 'text', text: 'Thought it over.' }]);
    stream({ type: 'message_stop' });
    result('Thought it over.');
    return;
  }
  if (w.includes('slow') || w.includes('hang') || w.includes('quiet')) {
    mode = w.includes('hang') ? 'hang' : w.includes('quiet') ? 'quiet' : 'slow';
    if (mode !== 'quiet') {
      stream({ type: 'message_start', message: { id: `msg_${++msgN}` } });
      stream({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
      stream({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Working on it.' } });
    }
    await new Promise((resolve) => {
      wakeOnInterrupt = resolve;
    });
    stopped();
    return;
  }
  if (w.includes('otherctl')) {
    const q = ask({ subtype: 'hook_callback', callback_id: 'cb1', input: {} });
    rec({ t: 'otherctl-answer', resp: await q.answered });
    textMessage(['Fine.']);
    result('Fine.');
    return;
  }
  if (w.includes('cancelperm')) {
    const q = ask({ subtype: 'can_use_tool', tool_name: 'Write', display_name: 'Write', input: { file_path: 'C:\\x.txt', content: 'x' }, tool_use_id: 'toolu_c', permission_suggestions: [] });
    rec({ t: 'cancelperm-asked', request_id: q.request_id });
    await sleep(150);
    out({ type: 'control_cancel_request', request_id: q.request_id });
    await sleep(300);
    textMessage(['Never mind then.']);
    result('Never mind then.');
    return;
  }
  if (w.includes('auto')) return toolTurn('Get-Date', false);
  if (w.startsWith('tool')) return toolTurn(text.slice(4).trim() || 'Get-Date', true);
  textMessage(['Hi ', 'there.']);
  result('Hi there.');
}

function onInterrupt(msg) {
  rec({ t: 'interrupt' });
  if (mode === 'hang') return; // ignores it, like a stuck process
  out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id } });
  interrupted = true;
  if (wakeOnInterrupt) {
    const wake = wakeOnInterrupt;
    wakeOnInterrupt = null;
    wake();
  }
}

// Messages are read as they come and turns run one at a time, like the real CLI.
const turns = [];
let busy = false;
async function drain() {
  if (busy) return;
  busy = true;
  while (turns.length) {
    const msg = turns.shift();
    await turn(String((msg.message && msg.message.content) || ''));
  }
  busy = false;
}

function onMessage(msg) {
  rec({ t: 'in', msg });
  if (msg.type === 'control_response') {
    const r = msg.response || {};
    const resolve = pending.get(r.request_id);
    if (resolve) {
      pending.delete(r.request_id);
      resolve(r);
    }
  } else if (msg.type === 'control_request' && msg.request && msg.request.subtype === 'interrupt') {
    onInterrupt(msg);
  } else if (msg.type === 'user') {
    turns.push(msg);
    drain();
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    try {
      onMessage(JSON.parse(line));
    } catch (err) {
      rec({ t: 'bad-input', error: String(err.message || err) });
    }
  }
});
process.stdin.on('end', () => process.exit(0));
