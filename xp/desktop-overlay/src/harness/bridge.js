// window.harness comes from the Electron preload. In a plain browser (npm start) the desktop still renders,
// with no programs in it.
const noop = () => () => {};
const none = () => Promise.resolve({ error: 'Open this desktop through Harness XP to use it.' });
const empty = v => () => Promise.resolve(v);

const fallback = {
  user: 'User',
  apps: [],
  hidden: false,
  wallpaper: '',
  models: empty([]),
  lanes: empty({}),
  engines: empty(null),
  system: empty(null),
  usage: empty({ claude: { windows: [], error: 'Usage needs Harness XP.' } }),
  agents: { list: empty({ tasks: [], processes: [], history: [], self: 0 }), end: none },
  programs: { list: empty(null), end: none },
  task: { start: none, build: none, audit: none, revise: none, cancel: none, list: empty([]), read: empty(null), onEvent: noop },
  files: { list: empty({ path: '', entries: [] }), create: none, rename: none, remove: none, read: none, write: none, saveAs: none, where: empty(null), reveal: none, move: none },
  bin: { list: empty([]), restore: none, purge: none, empty: none },
  layout: { get: empty({ removed: [], added: [], binned: [] }), set: l => Promise.resolve(l) },
  sessions: { list: empty([]), read: none, follow: none, unfollow: none, send: none, stop: none, onAppend: noop, onState: noop },
  folder: { open: none, pick: empty(null), recent: empty([]) },
  clippy: { start: none },
};

export const inElectron = typeof window !== 'undefined' && !!window.harness;
export const harness = inElectron ? window.harness : fallback;

// A tiny bus so any window can ask the desktop for something: open another window, show a right-click menu,
// or say that the desktop's files changed.
const listeners = { open: new Set(), menu: new Set(), files: new Set(), program: new Set(), layout: new Set() };
const on = kind => fn => {
  listeners[kind].add(fn);
  return () => listeners[kind].delete(fn);
};
export const desktop = {
  /** open('task'), open('notepad', { file }), open('folder', { path }) */
  open(appId, props) {
    listeners.open.forEach(fn => fn(appId, props));
  },
  onOpen: on('open'),
  /** menu(mouseEvent, [{ label, onClick, disabled, items: [...] } | '-']) */
  menu(e, items) {
    e.preventDefault();
    e.stopPropagation();
    listeners.menu.forEach(fn => fn({ x: e.clientX, y: e.clientY, items }));
  },
  onMenu: on('menu'),
  /** filesChanged('sub/folder') after anything creates, renames or deletes there. hint: { rename: path } */
  filesChanged(folder = '', hint) {
    listeners.files.forEach(fn => fn(folder, hint || {}));
  },
  onFilesChanged: on('files'),
  /** program('add' | 'remove' | 'restore', key): put a program's icon on the desktop or take it off. */
  program(action, key) {
    listeners.program.forEach(fn => fn(action, key));
  },
  onProgram: on('program'),
  /** The desktop tells its windows which programs are on it now: layoutChanged({ shown, binned, catalog }). */
  layout: { shown: [], binned: [], catalog: [] },
  layoutChanged(next) {
    desktop.layout = next;
    listeners.layout.forEach(fn => fn(next));
  },
  onLayout: on('layout'),
  /** ask({ title, message, label?, value?, ok?, onOk(text) }): a small dialog; with `label` it has a text box. */
  ask(props) {
    listeners.open.forEach(fn => fn('ask', props));
  },
};

export const isTextFile = name =>
  /\.(txt|md|log|json|js|jsx|ts|tsx|py|html?|css|csv|ya?ml|toml|ini|xml|sql|sh|bat|ps1|c|h|cpp|cs|java|go|rs|rb|php)$/i.test(name) || !/\.[a-z0-9]{1,8}$/i.test(name);
