import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const root = new URL('../', import.meta.url);
const icons = new Proxy({}, { get: (_, name) => `icon:${String(name)}` });
const jsx = {
  jsx: (type, props) => ({ type, props }),
  jsxs: (type, props) => ({ type, props }),
  Fragment: 'fragment',
};
const defaultConfig = {
  enabled: true,
  channel: 'stable',
  checkIntervalHours: 6,
  autoInstall: false,
  autoInstallWindow: null,
  snoozedUntil: null,
  skippedVersion: null,
};
const defaultCheck = {
  checkedAt: 1000,
  currentVersion: '4.0.2',
  latestVersion: '4.0.2',
  updateAvailable: false,
  reachable: true,
  reason: 'up-to-date',
  groups: [],
  commits: [],
  commitCount: 0,
  config: defaultConfig,
};
const idle = { running: false, ok: null, step: null };

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}

function load(relativePath, mocks, globals = {}) {
  const source = readFileSync(new URL(relativePath, root), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    module,
    exports: module.exports,
    require(name) {
      assert.ok(Object.hasOwn(mocks, name), `Unexpected import: ${name}`);
      return mocks[name];
    },
    console,
    Error,
    URLSearchParams,
    AbortController,
    setTimeout,
    clearTimeout,
    ...globals,
  }, { filename: relativePath });
  return module.exports;
}

// Deterministic hooks and timers isolate request ordering and state transitions.
// Layout, native input behavior, and dialog focus still require browser checks.
function makeHarness() {
  let cursor = 0;
  let dirty = false;
  let tree;
  let component;
  let props;
  let effectQueue = [];
  let nextTimer = 1;
  const slots = [];
  const timers = new Map();
  const clock = { now: 100000 };
  class FakeDate extends Date {
    constructor(...values) { super(...(values.length ? values : [clock.now])); }
    static now() { return clock.now; }
  }
  const sameDependencies = (left, right) => left && right
    && left.length === right.length
    && left.every((value, index) => Object.is(value, right[index]));
  const hooks = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { value: typeof initial === 'function' ? initial() : initial };
      return [slots[index].value, next => {
        const value = typeof next === 'function' ? next(slots[index].value) : next;
        if (!Object.is(value, slots[index].value)) {
          slots[index].value = value;
          dirty = true;
        }
      }];
    },
    useRef(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = { current: initial };
      return slots[index];
    },
    useCallback(callback, dependencies) {
      const index = cursor++;
      if (!slots[index] || !sameDependencies(slots[index].dependencies, dependencies)) {
        slots[index] = { dependencies, callback };
      }
      return slots[index].callback;
    },
    useEffect(callback, dependencies) {
      const index = cursor++;
      if (!slots[index] || !sameDependencies(slots[index].dependencies, dependencies)) {
        effectQueue.push(() => {
          slots[index]?.cleanup?.();
          slots[index] = { dependencies, cleanup: callback() };
        });
      }
    },
    useId() {
      const index = cursor++;
      if (!(index in slots)) slots[index] = `settings-test-${index}`;
      return slots[index];
    },
  };
  const window = {
    setTimeout(callback, delay) {
      const id = nextTimer++;
      timers.set(id, { callback, delay, at: clock.now + delay });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    location: { reload() { window.reloads++; } },
    reloads: 0,
  };
  const harness = {
    hooks,
    timers,
    window,
    clock,
    Date: FakeDate,
    get tree() { return tree; },
    mount(nextComponent, nextProps = {}) {
      component = nextComponent;
      return harness.render(nextProps);
    },
    render(nextProps = props) {
      props = nextProps;
      cursor = 0;
      dirty = false;
      effectQueue = [];
      tree = component(props);
      const effects = effectQueue;
      effectQueue = [];
      effects.forEach(callback => callback());
      return tree;
    },
    async settle() {
      for (let index = 0; index < 24; index++) {
        await Promise.resolve();
        if (dirty) harness.render();
      }
      assert.equal(dirty, false, 'Component state did not settle');
    },
    async fire(delay) {
      const entry = [...timers].find(([, timer]) => timer.delay === delay);
      assert.ok(entry, `Expected a ${delay}ms timer`);
      timers.delete(entry[0]);
      clock.now = entry[1].at;
      entry[1].callback();
      await harness.settle();
    },
    unmount() { slots.forEach(slot => slot?.cleanup?.()); },
  };
  return harness;
}

function elements(tree) {
  if (!tree || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap(elements);
  return [tree, ...elements(tree.props?.children)];
}

function text(tree) {
  if (tree == null || typeof tree === 'boolean') return '';
  if (typeof tree !== 'object') return String(tree);
  if (Array.isArray(tree)) return tree.map(text).join(' ');
  return text(tree.props?.children);
}

function node(harness, predicate) {
  const found = elements(harness.tree).find(predicate);
  assert.ok(found, 'Expected UI element');
  return found;
}

function button(harness, label) {
  return node(harness, element => element.type === 'button' && text(element).includes(label));
}

const helpers = load('src/lib/update.ts', {
  './api': {
    apiGet() { throw new Error('Real API calls are disabled in settings tests'); },
    apiPost() { throw new Error('Real API calls are disabled in settings tests'); },
  },
});

function setupSettings(overrides = {}, query = '') {
  const harness = makeHarness();
  const notifications = [];
  const toast = {
    info: message => notifications.push(['info', message]),
    warning: message => notifications.push(['warning', message]),
    success: message => notifications.push(['success', message]),
    error: message => notifications.push(['error', message]),
    confirm: async () => false,
  };
  const methods = {
    ...helpers,
    checkForUpdate: async () => ({ ...defaultCheck }),
    getUpdateConfig: async () => ({ ...defaultConfig }),
    fetchUpdateStatus: async () => idle,
    saveUpdateConfig: async patch => ({ ...defaultConfig, ...patch }),
    resetDismissals: async () => ({ ...defaultConfig }),
    clearUpdateStatus: async () => ({ cleared: true }),
    applyUpdate: async () => { throw new Error('Unexpected applyUpdate call'); },
    ...overrides,
  };
  let params = new URLSearchParams(query);
  const Progress = () => null;
  const Settings = load('src/pages/Settings.tsx', {
    react: harness.hooks,
    'react/jsx-runtime': jsx,
    'react-router-dom': { useSearchParams: () => [params, next => { params = next; }] },
    'lucide-react': icons,
    '../lib/update': methods,
    '../lib/toast': { useToast: () => toast },
    '../components/UpdateProgress': { __esModule: true, default: Progress },
  }, { Date: harness.Date }).default;
  harness.mount(Settings);
  return { harness, toast, notifications, Progress, params: () => params };
}

test('Unknown update outcomes never claim the panel is current', () => {
  assert.equal(helpers.reasonLabel({ updateAvailable: false, reason: null }), 'Update status unavailable');
  assert.match(helpers.reasonLabel({ updateAvailable: false, reason: 'offline' }), /cannot reach GitHub/);
});

test('The initial check uses a neutral loader and disables preferences', async () => {
  const waiting = deferred();
  const { harness } = setupSettings({ checkForUpdate: () => waiting.promise });
  try {
    assert.match(text(harness.tree), /Checking for panel updates/);
    assert.equal(elements(harness.tree).some(element => element.type === 'icon:CheckCircle2'), false);
    assert.equal(node(harness, element => element.type === 'fieldset').props.disabled, true);
    waiting.resolve(defaultCheck);
    await harness.settle();
  } finally { harness.unmount(); }
});

test('Failed checks have inline retry and retain independently loaded preferences', async () => {
  let calls = 0;
  const { harness } = setupSettings({
    checkForUpdate: async () => {
      if (++calls === 1) throw new Error('Gateway unavailable');
      return defaultCheck;
    },
  });
  try {
    await harness.settle();
    assert.match(text(harness.tree), /Update check unavailable/);
    assert.match(text(harness.tree), /Gateway unavailable/);
    assert.equal(node(harness, element => element.type === 'fieldset').props.disabled, false);
    button(harness, 'Retry update check').props.onClick();
    await harness.settle();
    assert.match(text(harness.tree), /latest version/);
  } finally { harness.unmount(); }
});

test('Pending preference writes block duplicate saves and checks', async () => {
  const waiting = deferred();
  let saves = 0;
  let checks = 0;
  const { harness } = setupSettings({
    checkForUpdate: async () => { checks++; return defaultCheck; },
    saveUpdateConfig: () => { saves++; return waiting.promise; },
  });
  try {
    await harness.settle();
    const checkboxes = elements(harness.tree).filter(element => element.type === 'input' && element.props.type === 'checkbox');
    checkboxes[0].props.onChange({ target: { checked: false } });
    checkboxes[1].props.onChange({ target: { checked: true } });
    button(harness, 'Check now').props.onClick();
    await harness.settle();
    assert.equal(saves, 1);
    assert.equal(checks, 1);
    assert.equal(node(harness, element => element.type === 'fieldset').props.disabled, true);
    waiting.resolve({ ...defaultConfig, enabled: false });
    await harness.settle();
    assert.equal(node(harness, element => element.type === 'input' && element.props.type === 'checkbox').props.checked, false);
  } finally { harness.unmount(); }
});

test('Offline forced checks produce warnings instead of success notifications', async () => {
  const { harness, notifications } = setupSettings({
    checkForUpdate: async () => ({ ...defaultCheck, reachable: false, reason: 'offline' }),
  });
  try {
    await harness.settle();
    button(harness, 'Check now').props.onClick();
    await harness.settle();
    assert.equal(notifications.some(([kind]) => kind === 'success'), false);
    assert.equal(notifications.at(-1)[0], 'warning');
  } finally { harness.unmount(); }
});

test('Repeated update clicks open one confirmation and cancellation never applies', async () => {
  const confirmation = deferred();
  let confirmations = 0;
  let applied = 0;
  const { harness, toast } = setupSettings({
    checkForUpdate: async () => ({ ...defaultCheck, latestVersion: '4.1.0', updateAvailable: true }),
    applyUpdate: async () => { applied++; return { started: true }; },
  });
  toast.confirm = () => { confirmations++; return confirmation.promise; };
  try {
    await harness.settle();
    const action = button(harness, 'Update to v4.1.0');
    action.props.onClick();
    action.props.onClick();
    assert.equal(confirmations, 1);
    confirmation.resolve(false);
    await harness.settle();
    assert.equal(applied, 0);
  } finally { harness.unmount(); }
});

test('Time windows save atomically and invalid drafts cannot trap re-enabling', async () => {
  let config = { ...defaultConfig, autoInstall: true, autoInstallWindow: { start: '03:00', end: '05:00' } };
  let saves = 0;
  let lastPatch;
  const { harness } = setupSettings({
    getUpdateConfig: async () => config,
    saveUpdateConfig: async patch => {
      saves++;
      lastPatch = patch;
      config = { ...config, ...patch };
      return config;
    },
  });
  const toggle = () => node(harness, element => element.type === 'label' && text(element).includes('Use a time window')).props.children[0];
  try {
    await harness.settle();
    const times = elements(harness.tree).filter(element => element.type === 'input' && element.props.type === 'time');
    assert.equal(times.length, 2);
    times[0].props.onChange({ target: { value: '05:00' } });
    await harness.settle();
    assert.equal(saves, 0);
    assert.match(text(harness.tree), /start and end time that differ/);
    assert.equal(button(harness, 'Save time window').props.disabled, true);
    toggle().props.onChange({ target: { checked: false } });
    await harness.settle();
    toggle().props.onChange({ target: { checked: true } });
    await harness.settle();
    assert.equal(lastPatch.autoInstallWindow.start, '03:00');
    assert.equal(lastPatch.autoInstallWindow.end, '05:00');
  } finally { harness.unmount(); }
});

test('Finished failure retains the error, rollback information, and log in settings', async () => {
  const { harness, Progress } = setupSettings({
    fetchUpdateStatus: async () => ({ running: true, ok: null, step: 'build' }),
  });
  try {
    await harness.settle();
    node(harness, element => element.type === Progress).props.onDone({
      running: false,
      ok: false,
      step: 'build',
      finishedAt: 100000,
      message: 'Build failed',
      error: 'Dependency install failed',
      rolledBack: true,
      log: ['npm exited 1'],
    });
    await harness.settle();
    assert.match(text(harness.tree), /Dependency install failed/);
    assert.match(text(harness.tree), /previous version was restored/);
    assert.match(text(harness.tree), /npm exited 1/);
  } finally { harness.unmount(); }
});

test('Update intent preserves other query parameters and still requires confirmation', async () => {
  let confirmations = 0;
  const { harness, toast, params } = setupSettings({
    checkForUpdate: async () => ({ ...defaultCheck, latestVersion: '4.1.0', updateAvailable: true }),
  }, 'update=1&tab=updates');
  toast.confirm = async () => { confirmations++; return false; };
  try {
    await harness.settle();
    assert.equal(confirmations, 1);
    assert.equal(params().get('tab'), 'updates');
    assert.equal(params().has('update'), false);
  } finally { harness.unmount(); }
});

test('Idle and unreachable progress stay pending and callback changes preserve one polling loop', async () => {
  const harness = makeHarness();
  let polls = 0;
  let completions = 0;
  const Progress = load('src/components/UpdateProgress.tsx', {
    react: harness.hooks,
    'react/jsx-runtime': jsx,
    'lucide-react': icons,
    '../lib/update': {
      STEP_LABELS: helpers.STEP_LABELS,
      fetchUpdateStatus: async () => ++polls === 1 ? idle : null,
    },
  }, { window: harness.window, Date: harness.Date }).default;
  try {
    harness.mount(Progress, { onDone: () => completions++ });
    await harness.settle();
    assert.equal(completions, 0);
    harness.render({ onDone: () => completions++ });
    await harness.settle();
    assert.equal(polls, 1);
    await harness.fire(2000);
    assert.equal(completions, 0);
    assert.match(text(harness.tree), /status is temporarily unavailable/);
    assert.equal(harness.timers.size, 1);
  } finally { harness.unmount(); }
  assert.equal(harness.timers.size, 0);
});

test('Successful progress completes once and removes its reload timer on unmount', async () => {
  const harness = makeHarness();
  let completions = 0;
  const Progress = load('src/components/UpdateProgress.tsx', {
    react: harness.hooks,
    'react/jsx-runtime': jsx,
    'lucide-react': icons,
    '../lib/update': {
      STEP_LABELS: helpers.STEP_LABELS,
      fetchUpdateStatus: async () => ({ running: false, ok: true, step: 'done' }),
    },
  }, { window: harness.window, Date: harness.Date }).default;
  try {
    harness.mount(Progress, { onDone: () => completions++ });
    await harness.settle();
    assert.equal(completions, 1);
    assert.match(text(harness.tree), /Reloading this page/);
    assert.equal(harness.timers.size, 1);
  } finally { harness.unmount(); }
  assert.equal(harness.timers.size, 0);
  assert.equal(harness.window.reloads, 0);
});

test('Snooze failure keeps the prompt open and a persisted choice closes it', async () => {
  const harness = makeHarness();
  let fail = true;
  const hook = load('src/lib/useUpdatePrompt.ts', {
    react: harness.hooks,
    'react-router-dom': { useLocation: () => ({ pathname: '/' }) },
    './update': {
      checkForUpdate: async () => ({ ...defaultCheck, updateAvailable: true, latestVersion: '4.1.0', notify: { notify: true } }),
      snoozeUpdate: async () => {
        if (fail) throw new Error('Save failed');
        return defaultConfig;
      },
      skipUpdateVersion: async () => defaultConfig,
    },
  }).useUpdatePrompt;
  try {
    harness.mount(hook);
    await harness.settle();
    assert.equal(harness.tree.open, true);
    await assert.rejects(harness.tree.snooze('1h'), /Save failed/);
    await harness.settle();
    assert.equal(harness.tree.open, true);
    fail = false;
    await harness.tree.snooze('1h');
    await harness.settle();
    assert.equal(harness.tree.open, false);
  } finally { harness.unmount(); }
});

test('Reminder controls block duplicate writes and expose errors with retry', async () => {
  const harness = makeHarness();
  const waiting = deferred();
  let writes = 0;
  const Modal = load('src/components/UpdateModal.tsx', {
    react: harness.hooks,
    'react/jsx-runtime': jsx,
    'lucide-react': icons,
    './Modal': { __esModule: true, default: 'modal' },
  }).default;
  try {
    harness.mount(Modal, {
      check: defaultCheck,
      onClose() {},
      onUpdate() {},
      onSnooze() {},
      onSkip() { writes++; return waiting.promise; },
    });
    const skip = button(harness, 'Skip');
    skip.props.onClick();
    skip.props.onClick();
    await harness.settle();
    assert.equal(writes, 1);
    assert.equal(button(harness, 'Continue to update').props.disabled, true);
    waiting.reject(new Error('Could not store reminder'));
    await harness.settle();
    assert.match(text(harness.tree), /Could not store reminder/);
    assert.equal(button(harness, 'Continue to update').props.disabled, false);
  } finally { harness.unmount(); }
});

test('A hanging status request times out and releases its timer', async () => {
  let timeout;
  let cleared = false;
  const update = load('src/lib/update.ts', {
    './api': {
      apiGet() { throw new Error('Network disabled'); },
      apiPost() { throw new Error('Network disabled'); },
    },
  }, {
    setTimeout(callback, delay) {
      assert.equal(delay, 10000);
      timeout = callback;
      return 1;
    },
    clearTimeout(id) {
      assert.equal(id, 1);
      cleared = true;
    },
    fetch: (_, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('Aborted')));
    }),
  });
  const pending = update.fetchUpdateStatus();
  assert.ok(timeout);
  timeout();
  assert.equal(await pending, null);
  assert.equal(cleared, true);
});
