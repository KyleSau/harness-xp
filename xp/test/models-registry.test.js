// Unit tests for what this copy is set up with: the model list (models.js) and apps.json (registry.js).
// node --test test/models-registry.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { CLAUDE, CLAUDE_EFFORTS, cleanModels, listModels, defaultLanes } = require('../mux/models');
const { loadRegistry, publicApp, expand, DEFAULT_APPS } = require('../mux/registry');
const { PERMISSION_MODES } = require('../mux/engines');

/** A temp folder that goes away when the test ends. */
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hxp-registry-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
};

// ------------------------------------------------------------------ models

test('the built-in list has one model for each job in a routed task', () => {
  assert.deepEqual(CLAUDE.map((m) => m.tier).filter(Boolean).sort(), ['balanced', 'fast', 'frontier']);
  assert.equal(new Set(CLAUDE.map((m) => m.model)).size, CLAUDE.length);
  // It passes its own cleaning unchanged.
  assert.deepEqual(cleanModels(CLAUDE), CLAUDE);
});

test("a model list of one's own is cleaned, and an unusable one means the built-in list", () => {
  for (const none of [undefined, null, 'opus', {}, [], [null, 7, { label: 'no model' }, { model: 'has spaces' }, { model: '' }]]) assert.equal(cleanModels(none), CLAUDE);
  const out = cleanModels([
    { model: 'opus', label: '  Opus  ', tier: 'frontier' },
    { model: 'us.cloud.fast-model-v1:0', tier: 'fast' }, // the way a cloud provider names one; no label of its own
    { model: 'publishers/acme/models/sonnet@5', label: 'S'.repeat(80), tier: 'best' }, // too long a label, a tier that does not exist
    { model: 'opus', label: 'Opus again', tier: 'fast' }, // named twice: the first one stays
    { model: 'bad model; rm -rf', label: 'Bad' },
    { model: 'x'.repeat(121) },
    { model: 'haiku', label: 7 },
  ]);
  assert.deepEqual(out, [
    { model: 'opus', label: 'Opus', tier: 'frontier' },
    { model: 'us.cloud.fast-model-v1:0', label: 'us.cloud.fast-model-v1:0', tier: 'fast' },
    { model: 'publishers/acme/models/sonnet@5', label: 'S'.repeat(60), tier: null },
    { model: 'haiku', label: 'haiku', tier: null },
  ]);
});

test('the model list says whether Claude Code is there to run them', (t) => {
  const on = listModels({}, { claudeExists: true });
  assert.ok(Array.isArray(on), 'the list is there at once, not promised');
  assert.deepEqual(on.map((m) => [m.id, m.model, m.label, m.tier]), CLAUDE.map((c) => [`claude:${c.model}`, c.model, c.label, c.tier]));
  for (const m of on) {
    assert.deepEqual([m.engine, m.family, m.local, m.available, m.note], ['claude', 'claude', false, true, 'Claude Code sign-in']);
    assert.deepEqual(m.efforts, CLAUDE_EFFORTS);
  }
  const off = listModels({}, { claudeExists: false });
  assert.ok(off.every((m) => m.available === false && m.note === 'Claude Code not found'));
  // Left to itself it looks for the file. Any file that exists will do here; nothing is run.
  assert.ok(listModels({ claude: process.execPath }).every((m) => m.available));
  for (const claude of [path.join(tmp(t), 'claude.exe'), '', undefined]) assert.ok(listModels({ claude }).every((m) => !m.available), String(claude));
});

test('a model list from apps.json replaces the built-in one', () => {
  const mine = [{ model: 'opus', label: 'Opus', tier: 'frontier' }, { model: 'haiku', label: 'Haiku', tier: 'fast' }, { model: 'no good' }];
  const list = listModels({ models: mine }, { claudeExists: true });
  assert.deepEqual(list.map((m) => `${m.id}|${m.label}|${m.tier}`), ['claude:opus|Opus|frontier', 'claude:haiku|Haiku|fast']);
  // An empty or broken list does not leave the desktop with no models.
  for (const models of [[], null, undefined, 'opus', [{ model: 'no good' }]]) assert.equal(listModels({ models }, { claudeExists: true }).length, CLAUDE.length);
});

test('default lanes: each job gets the model of its tier, or of the nearest tier that has one, and the critic is the strongest', () => {
  const id = (tier) => `claude:${CLAUDE.find((c) => c.tier === tier).model}`;
  const every = (m) => ({ fast: m, balanced: m, frontier: m, critic: m });
  assert.deepEqual(defaultLanes(listModels({}, { claudeExists: true })), { fast: id('fast'), balanced: id('balanced'), frontier: id('frontier'), critic: id('frontier') });
  // No strong model on the list: the best there is does that job too, and is the critic.
  assert.deepEqual(defaultLanes([{ id: 'claude:h', tier: 'fast' }, { id: 'claude:s', tier: 'balanced' }]), { fast: 'claude:h', balanced: 'claude:s', frontier: 'claude:s', critic: 'claude:s' });
  // Nothing in the middle: the strong model takes the middle job, not the fast one.
  assert.deepEqual(defaultLanes([{ id: 'claude:h', tier: 'fast' }, { id: 'claude:o', tier: 'frontier' }]), { fast: 'claude:h', balanced: 'claude:o', frontier: 'claude:o', critic: 'claude:o' });
  assert.deepEqual(defaultLanes([{ id: 'claude:h', tier: 'fast' }]), every('claude:h'));
  // A list that names no tiers still fills every job, with its first model.
  assert.deepEqual(defaultLanes([{ id: 'claude:x', tier: null }, { id: 'claude:y', tier: null }]), every('claude:x'));
  // A model that cannot run is nobody's default, and with none that can there is no default at all.
  assert.deepEqual(defaultLanes([{ id: 'claude:o', tier: 'frontier', available: false }, { id: 'claude:s', tier: 'balanced' }]), every('claude:s'));
  assert.deepEqual(defaultLanes(listModels({}, { claudeExists: false })), every(''));
  assert.deepEqual(defaultLanes([]), every(''));
});

// ------------------------------------------------------------------ apps.json

const COMPONENTS = ['task', 'sessions', 'taskmgr', 'models', 'clippy'];

function wellFormed(apps) {
  const ids = apps.map((a) => a.id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  for (const a of apps) {
    assert.ok(typeof a.id === 'string' && a.id.trim(), 'an id');
    assert.ok(typeof a.title === 'string' && a.title.trim(), `${a.id}: title`);
    assert.equal(a.kind, 'builtin', `${a.id}: kind`);
    assert.ok(COMPONENTS.includes(a.component), `${a.id}: component`);
    if (a.size !== undefined) assert.ok(Array.isArray(a.size) && a.size.length === 2 && a.size.every((n) => Number.isInteger(n) && n > 0), `${a.id}: size`);
    assert.deepEqual(Object.keys(publicApp(a)), ['id', 'title', 'kind', 'component', 'icon', 'about', 'desktop', 'pinned', 'size'], `${a.id}: what the page is told`);
  }
}

test('registry: placeholders expand, and the page is told only what it shows', (t) => {
  const file = path.join(tmp(t), 'apps.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      projectRoots: ['%DESKTOP%', '%HOME%\\source\\repos'],
      apps: [
        { id: 'a', title: 'A', kind: 'builtin', component: 'task', icon: 'run', about: 'Kept in %DESKTOP%', desktop: 1, size: [800, '600', 5], start: [{ cmd: '%DESKTOP%\\x.exe', args: ['--secret'] }] },
        { title: 'no id', kind: 'builtin', component: 'task' },
      ],
    }),
  );
  const reg = loadRegistry(file, { DESKTOP: 'C:\\Users\\me\\Desktop', HOME: 'C:\\Users\\me' });
  assert.equal(reg.apps.length, 1);
  assert.equal(reg.apps[0].start[0].cmd, 'C:\\Users\\me\\Desktop\\x.exe');
  assert.deepEqual(reg.projectRoots, ['C:\\Users\\me\\Desktop', 'C:\\Users\\me\\source\\repos']);
  const pub = publicApp(reg.apps[0]);
  assert.deepEqual(pub, { id: 'a', title: 'A', kind: 'builtin', component: 'task', icon: 'run', about: 'Kept in C:\\Users\\me\\Desktop', desktop: true, pinned: false, size: [800, 600] });
  assert.ok(!('start' in pub));
  // Placeholders are filled in at any depth, and only the ones that are known.
  assert.equal(expand('%UNKNOWN%', {}), '%UNKNOWN%');
  assert.equal(expand('100% sure', { sure: 'no' }), '100% sure');
  assert.deepEqual(expand({ a: '%HOME%\\x', b: ['%HOME%', 5, null, { c: '%HOME% and %NOPE%' }], d: true }, { HOME: 'C:\\Users\\me' }), { a: 'C:\\Users\\me\\x', b: ['C:\\Users\\me', 5, null, { c: 'C:\\Users\\me and %NOPE%' }], d: true });
});

test('a missing, broken or empty apps.json still gives a desktop with every built-in program', (t) => {
  const file = path.join(tmp(t), 'apps.json');
  const safe = { user: '', apps: DEFAULT_APPS, claudePath: '', permissionMode: 'auto', mcpServers: 'none', disallowedTools: [], models: null, projectRoots: [] };
  assert.deepEqual(loadRegistry(file), safe, 'no file');
  const others = JSON.stringify({ apps: [{ id: 'site', title: 'A site', kind: 'web', url: 'https://example.com/' }, { id: 'srv', title: 'A server', kind: 'server', component: 'task' }, { id: 'x', title: 'No component', kind: 'builtin' }, null] });
  // A file can be valid JSON and still not be a settings file: the word null, a number, a list (even one that
  // holds what would have been the settings). Each counts as an empty file.
  const inList = JSON.stringify([{ user: 'Test Person', apps: DEFAULT_APPS.slice(0, 1) }]);
  for (const text of ['{ not json', '', 'null', 'false', '7', '"apps"', '[]', inList, '{}', '{"apps": []}', '{"apps": "task"}', '{"apps": null}', others]) {
    fs.writeFileSync(file, text);
    assert.deepEqual(loadRegistry(file), safe, text);
  }
});

test('apps.json settings are cleaned before anything is run with them', (t) => {
  const file = path.join(tmp(t), 'apps.json');
  const load = (doc) => {
    fs.writeFileSync(file, JSON.stringify(doc));
    return loadRegistry(file, { HOME: 'C:\\Users\\me' });
  };
  const reg = load({
    user: 'Test Person',
    claudePath: '  %HOME%\\.local\\bin\\claude.exe  ',
    permissionMode: 'acceptEdits',
    mcpServers: 'claude-code',
    disallowedTools: ['WebFetch', 'WebSearch', 'Bash(rm *)', '--model', '', 7, null],
    models: [{ model: 'opus', label: 'Opus', tier: 'frontier' }],
    projectRoots: ['%HOME%\\code\\', '   ', 7, null],
  });
  assert.equal(reg.user, 'Test Person');
  assert.equal(reg.claudePath, 'C:\\Users\\me\\.local\\bin\\claude.exe');
  assert.equal(reg.permissionMode, 'acceptEdits');
  assert.equal(reg.mcpServers, 'claude-code');
  assert.deepEqual(reg.disallowedTools, ['WebFetch', 'WebSearch']);
  assert.deepEqual(reg.models, [{ model: 'opus', label: 'Opus', tier: 'frontier' }]);
  assert.deepEqual(reg.projectRoots, ['C:\\Users\\me\\code']);

  const odd = load({ user: 'N'.repeat(100), claudePath: 7, permissionMode: 3, mcpServers: 'everything', disallowedTools: 'WebFetch', models: 'opus', projectRoots: 'C:\\code' });
  assert.equal(odd.user, 'N'.repeat(40));
  assert.deepEqual([odd.claudePath, odd.permissionMode, odd.mcpServers, odd.disallowedTools, odd.models, odd.projectRoots], ['', 'auto', 'none', [], null, []]);
  assert.equal(load({ user: 7 }).user, '');
  // Only a permission mode a run accepts is kept. Anything else, Claude Code's own "bypassPermissions" among
  // them, becomes the careful default.
  for (const mode of PERMISSION_MODES) assert.equal(load({ permissionMode: mode }).permissionMode, mode);
  for (const mode of ['yolo', 'bypassPermissions', 'AUTO', '', null, ['auto']]) assert.equal(load({ permissionMode: mode }).permissionMode, 'auto', JSON.stringify(mode));
});

test('the real apps.json loads and every app in it is a well-formed built-in program', () => {
  const file = path.join(__dirname, '..', 'apps.json');
  // loadRegistry forgives a broken file by falling back to the built-in programs, so the file is read strictly
  // here first: a slip in it has to fail this test, not hide behind the fallback.
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const reg = loadRegistry(file, { DESKTOP: 'C:\\Users\\me\\Desktop', DOCUMENTS: 'C:\\Users\\me\\Documents', HOME: 'C:\\Users\\me', XP: 'C:\\xp' });
  assert.deepEqual(reg.apps.map((a) => a.id), raw.apps.map((a) => a.id), 'no app in the file is dropped');
  wellFormed(reg.apps);
  assert.ok(PERMISSION_MODES.includes(reg.permissionMode), 'permissionMode is one a run accepts');
  if (raw.permissionMode !== undefined) assert.equal(reg.permissionMode, raw.permissionMode, 'the mode in the file is one a run accepts, so it is kept');
  for (const root of reg.projectRoots) assert.ok(path.isAbsolute(root), root);
  assert.ok(!/%\w+%/.test(JSON.stringify(reg)), 'every placeholder is filled in');
});

test('the built-in programs are well formed themselves, one for each window the desktop has', () => {
  wellFormed(DEFAULT_APPS);
  assert.deepEqual(DEFAULT_APPS.map((a) => a.component).sort(), [...COMPONENTS].sort());
});
