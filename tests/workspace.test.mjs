import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import ts from 'typescript';

// Exercise the actual queue and component callbacks without DOM, PTYs or HTTP.
const root = new URL('../', import.meta.url);
const read = name => fs.readFileSync(new URL(name, root), 'utf8');
const source = name => ts.createSourceFile(name, read(name), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const tick = async () => { await Promise.resolve(); await Promise.resolve(); };
const walk = (node, predicate) => {
  if (predicate(node)) return node;
  let result;
  ts.forEachChild(node, child => { if (!result) result = walk(child, predicate); });
  return result;
};
const js = text => ts.transpileModule(text, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText.trim().replace(/;$/, '');
const expression = (node, file, env) => {
  assert.ok(node, `Missing callback in ${file.fileName}`);
  return Function(...Object.keys(env), `return (${js(`(${node.getText(file)})`)});`)(...Object.values(env));
};
const queueModule = await import(`data:text/javascript;base64,${Buffer.from(js(read('src/lib/editorSaveQueue.ts'))).toString('base64')}`);

function makeQueue(extra = {}) {
  const work = [], saved = [], errors = [], busy = [];
  let active = 0, peak = 0;
  const queue = queueModule.createSaveQueue({
    write(snapshot) {
      active++;
      peak = Math.max(peak, active);
      const task = deferred();
      work.push({ snapshot, task });
      return task.promise.finally(() => { active--; });
    },
    onSaved: snapshot => saved.push(snapshot),
    onError: error => errors.push(error.message),
    onBusyChange: value => busy.push(value),
    ...extra,
  });
  return { queue, work, saved, errors, busy, peak: () => peak };
}

test('manual and autosave writes serialize and coalesce to the latest edit', async () => {
  const { queue, work, saved, busy, peak } = makeQueue({
    coalesce: (pending, latest) => ({ ...latest, silent: pending.silent && latest.silent }),
  });
  const operations = [
    queue.enqueue({ value: 'A', silent: true }),
    queue.enqueue({ value: 'B', silent: false }),
    queue.enqueue({ value: 'C', silent: true }),
  ];
  assert.deepEqual(work.map(item => item.snapshot.value), ['A']);
  work[0].task.resolve({});
  await tick(); await tick();
  assert.deepEqual(work.map(item => item.snapshot.value), ['A', 'C']);
  assert.equal(work[1].snapshot.silent, false);
  work[1].task.resolve({});
  await Promise.all(operations);
  assert.equal(peak(), 1);
  assert.deepEqual(saved.map(item => item.value), ['A', 'C']);
  assert.deepEqual(busy, [true, false]);
  assert.equal(queue.busy, false);
});

test('save failure does not discard or block a newer queued edit', async () => {
  const { queue, work, saved, errors } = makeQueue();
  const first = queue.enqueue('old');
  const final = queue.enqueue('new');
  work[0].task.reject(new Error('network failed'));
  await tick(); await tick();
  assert.equal(work[1].snapshot, 'new');
  work[1].task.resolve({});
  await Promise.all([first, final]);
  assert.deepEqual(saved, ['new']);
  assert.deepEqual(errors, ['network failed']);
});

test('reverting while a save runs restores the original snapshot on disk', async () => {
  const { queue, work } = makeQueue();
  const first = queue.enqueue('edited');
  const revert = queue.enqueue('original');
  work[0].task.resolve({});
  await tick(); await tick();
  assert.deepEqual(work.map(item => item.snapshot), ['edited', 'original']);
  work[1].task.resolve({});
  await Promise.all([first, revert]);
});

test('flush waits for the active write after closing clears pending work', async () => {
  const { queue, work } = makeQueue();
  const first = queue.enqueue('A');
  const pending = queue.enqueue('B');
  let settled = false;
  const flush = queue.flush().then(() => { settled = true; });
  queue.clearPending();
  await tick();
  assert.equal(settled, false);
  work[0].task.resolve({});
  await Promise.all([first, pending, flush]);
  assert.equal(work.length, 1);
  assert.equal(settled, true);
});

function directoryHarness() {
  const file = source('src/pages/FileManager.tsx');
  const node = walk(file, current => ts.isVariableDeclaration(current) && current.name.getText(file) === 'load')?.initializer?.arguments[0];
  const requests = [];
  const state = { items: [], path: '', error: null, loading: false };
  const env = {
    api(url, options) { const task = deferred(); requests.push({ url, options, task }); return task.promise; },
    pathRef: { current: '/root' }, hiddenRef: { current: false },
    loadGeneration: { current: 0 }, loadAbort: { current: null }, lastIndexRef: { current: null },
    setItems: value => { state.items = value; }, setSelected() {},
    setCurrentPath: value => { state.path = value; },
    setLoading: value => { state.loading = value; },
    setError: value => { state.error = value; },
  };
  return { load: expression(node, file, env), requests, state, env };
}

test('late directory success cannot replace the newest folder or listing', async () => {
  const { load, requests, state } = directoryHarness();
  const old = load('/root/old');
  const latest = load('/root/latest');
  assert.equal(requests[0].options.signal.aborted, true);
  requests[1].task.resolve({ path: '/root/latest', items: ['latest'] });
  await latest;
  requests[0].task.resolve({ path: '/root/old', items: ['old'] });
  await old;
  assert.deepEqual(state, { items: ['latest'], path: '/root/latest', error: null, loading: false });
});

test('retry targets the failed requested folder', async () => {
  const { load, requests, state } = directoryHarness();
  const failed = load('/root/missing');
  requests[0].task.reject(new Error('no access'));
  await failed;
  assert.equal(state.path, '/root/missing');
  assert.equal(state.error, 'no access');
  const retry = load();
  assert.match(requests[1].url, /path=%2Froot%2Fmissing/);
  requests[1].task.resolve({ path: '/root/missing', items: [] });
  await retry;
  assert.equal(state.error, null);
});

test('hidden workspace navigation ignores stale failures', async () => {
  const { load, requests, state, env } = directoryHarness();
  const old = load('/root/stale');
  env.hiddenRef.current = true;
  const latest = load('/root/workspace');
  assert.match(requests[1].url, /hidden=true/);
  requests[1].task.resolve({ path: '/root/workspace', items: ['.env'] });
  await latest;
  requests[0].task.reject(new Error('stale error'));
  await old;
  assert.equal(state.error, null);
  assert.deepEqual(state.items, ['.env']);
  assert.equal(state.loading, false);
});

function pasteHarness() {
  const file = source('src/components/TerminalPane.tsx');
  const node = walk(file, current => ts.isCallExpression(current) && current.expression.getText(file) === 'useImperativeHandle')?.arguments[1];
  const pasted = [], pasting = { current: false }, session = { current: 'shell-1' };
  const clipboard = { readText: async () => 'one\ntwo' };
  const terminal = {
    paste(text) { assert.equal(pasting.current, true); pasted.push(text); },
    scrollToBottom() {}, getSelection: () => '', hasSelection: () => false,
  };
  const handle = expression(node, file, {
    termRef: { current: terminal }, terminalIdRef: session, pastingRef: pasting,
    fitRef: { current: null }, searchRef: { current: null }, navigator: { clipboard },
    getSocket() { throw new Error('Unexpected direct socket access from paste'); },
    doFit() {}, sendTerminalInput() { throw new Error('Paste bypassed xterm'); },
  })();
  return { handle, pasted, pasting, clipboard, session };
}

test('clipboard paste uses xterm.paste and bypasses sticky modifiers', async () => {
  const { handle, pasted, pasting } = pasteHarness();
  await handle.paste();
  assert.deepEqual(pasted, ['one\ntwo']);
  assert.equal(pasting.current, false);
});

test('clipboard rejection propagates to the page toast', async () => {
  const { handle, clipboard } = pasteHarness();
  clipboard.readText = async () => { throw new Error('permission denied'); };
  await assert.rejects(handle.paste(), /permission denied/);
});

test('clipboard completing after shell changes cannot paste into another session', async () => {
  const { handle, clipboard, session, pasted } = pasteHarness();
  const pending = deferred();
  clipboard.readText = () => pending.promise;
  const operation = handle.paste();
  session.current = 'shell-2';
  pending.resolve('stale');
  await assert.rejects(operation, /no longer connected/);
  assert.equal(pasted.length, 0);
});

test('large paste chunks stay within socket limits and preserve Unicode', () => {
  const file = source('src/components/TerminalPane.tsx');
  const node = walk(file, current => ts.isFunctionDeclaration(current) && current.name?.text === 'sendTerminalInput');
  assert.ok(node);
  const send = Function(`${js(node.getText(file))}; return sendTerminalInput;`)();
  const chunks = [];
  const payload = `${'x'.repeat(16383)}${'😀'.repeat(40000)}\nend`;
  send({ emit(event, data) {
    assert.equal(event, 'terminal:input');
    assert.equal(data.terminalId, 'shell');
    chunks.push(data.input);
  } }, 'shell', payload);
  assert.equal(chunks.join(''), payload);
  assert.ok(chunks.every(chunk => Buffer.byteLength(chunk) <= 65536 && !/[\uD800-\uDBFF]$/.test(chunk)));
});

test('shift selection keeps the previous anchor with deferred React state updates', () => {
  const file = source('src/pages/FileManager.tsx');
  const node = walk(file, current => ts.isVariableDeclaration(current) && current.name.getText(file) === 'toggleSelect')?.initializer?.arguments[0];
  const visible = ['a', 'b', 'c', 'd'].map(path => ({ path }));
  const anchor = { current: 0 };
  let update;
  const toggle = expression(node, file, {
    visible, lastIndexRef: anchor, setSelected: callback => { update = callback; },
  });
  toggle(visible[3], { nativeEvent: { shiftKey: true } });
  assert.equal(anchor.current, 3);
  assert.deepEqual([...update(new Set(['a']))], ['a', 'b', 'c', 'd']);
  anchor.current = 20;
  toggle(visible[1], { shiftKey: true });
  assert.deepEqual([...update(new Set())], ['b']);
});

test('save callback preserves reverts in flight and blocks new writes during close', async () => {
  const file = source('src/components/FileEditor.tsx');
  const node = walk(file, current => ts.isVariableDeclaration(current) && current.name.getText(file) === 'save')?.initializer?.arguments[0];
  const writes = [], closing = { current: false };
  const queue = { busy: false, enqueue: snapshot => { writes.push(snapshot); return Promise.resolve(); } };
  const save = expression(node, file, {
    readyRef: { current: true }, editorRef: { current: { getValue: () => 'original' } },
    closingRef: closing, conflictRef: { current: false }, reloadingRef: { current: false },
    savedRef: { current: 'original' }, queueRef: { current: queue },
    callbacks: { current: { path: '/root/file.txt' } },
  });
  await save();
  assert.equal(writes.length, 0);
  queue.busy = true;
  await save(true);
  assert.deepEqual(writes, [{ path: '/root/file.txt', value: 'original', silent: true }]);
  closing.current = true;
  await save();
  assert.equal(writes.length, 1);
});

function editorRevisionHarness(initialRevision = 'a'.repeat(64)) {
  const file = source('src/components/FileEditor.tsx');
  const callback = name => walk(file, current => ts.isVariableDeclaration(current) && current.name.getText(file) === name)?.initializer?.arguments[0];
  const apiFile = source('src/lib/api.ts');
  const errorNode = walk(apiFile, current => ts.isClassDeclaration(current) && current.name?.text === 'ApiError');
  const ApiError = Function(`${js(errorNode.getText(apiFile)).replace(/^export /, '')}; return ApiError;`)();
  const state = { content: 'draft', savedContent: 'original', conflict: false, reloading: false, version: 0, saving: false };
  const requests = [], reads = [], errors = [], confirmations = [], successes = [];
  const toast = {
    success: value => successes.push(value), error: value => errors.push(value),
    confirm(value) { const task = deferred(); confirmations.push({ value, task }); return task.promise; },
  };
  const env = {
    ApiError, path: '/root/file.txt', name: 'file.txt', toast,
    alive: { current: true }, contentRef: { current: 'draft' }, savedRef: { current: 'original' },
    revisionRef: { current: initialRevision }, conflictRef: { current: false }, reloadingRef: { current: false },
    readyRef: { current: true }, closingRef: { current: false }, dirtyRef: { current: true },
    queueRef: { current: null }, justSavedTimer: { current: undefined },
    callbacks: { current: { path: '/root/file.txt', name: 'file.txt', toast } },
    apiPost(path, body) { const task = deferred(); requests.push({ path, body, task }); return task.promise; },
    apiGet(path) { const task = deferred(); reads.push({ path, task }); return task.promise; },
    setContent: value => { state.content = value; }, setSavedContent: value => { state.savedContent = value; },
    setConflict: value => { state.conflict = value; }, setReloading: value => { state.reloading = value; },
    setSaving: value => { state.saving = value; }, setJustSaved: value => { state.justSaved = value; },
    setFileSize: value => { state.size = value; }, setDocumentVersion: update => { state.version = update(state.version); },
    setTimeout: () => 0, clearTimeout() {},
  };
  env.editorRef = { current: { getValue: () => env.contentRef.current } };
  env.acceptDiskVersion = expression(callback('acceptDiskVersion'), file, env);
  const queueNode = walk(file, current => ts.isCallExpression(current) && current.expression.getText(file) === 'createSaveQueue')?.arguments[0];
  env.queueRef.current = queueModule.createSaveQueue(expression(queueNode, file, env));
  const save = expression(callback('save'), file, env);
  const reload = expression(callback('reloadFromDisk'), file, env);
  const edit = value => { env.contentRef.current = state.content = value; env.dirtyRef.current = value !== env.savedRef.current; };
  const conflict = async () => {
    const saving = save(true);
    requests.at(-1).task.reject(new ApiError('File changed on disk. Reload the latest version before saving.', 409, 'FILE_CHANGED'));
    await saving;
  };
  return { state, env, save, reload, edit, conflict, requests, reads, errors, confirmations, successes, ApiError };
}

test('queued editor saves use the revision returned by the preceding successful write', async () => {
  const { env, save, edit, requests, successes } = editorRevisionHarness();
  const operations = [save(true)];
  edit('intermediate'); operations.push(save(false));
  edit('latest'); operations.push(save(true));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.expectedRevision, 'a'.repeat(64));
  requests[0].task.resolve({ size: 5, revision: 'b'.repeat(64) });
  await tick(); await tick();
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].body, { path: '/root/file.txt', content: 'latest', expectedRevision: 'b'.repeat(64) });
  requests[1].task.resolve({ size: 6, revision: 'c'.repeat(64) });
  await Promise.all(operations);
  assert.equal(env.revisionRef.current, 'c'.repeat(64));
  assert.equal(env.savedRef.current, 'latest');
  assert.equal(successes.length, 1);
});

test('legacy content without a revision omits expectedRevision', async () => {
  const harness = editorRevisionHarness();
  harness.env.acceptDiskVersion({ content: 'original', size: 8 });
  harness.edit('changed');
  const operation = harness.save();
  assert.equal(Object.hasOwn(harness.requests[0].body, 'expectedRevision'), false);
  harness.requests[0].task.resolve({ size: 7 });
  await operation;
});

test('revision conflict preserves the draft and discards coalesced saves without retry', async () => {
  const { env, state, save, edit, requests, errors, ApiError } = editorRevisionHarness();
  const first = save(true);
  edit('newest unsaved draft');
  const pending = save(false);
  requests[0].task.reject(new ApiError('File changed on disk. Reload the latest version before saving.', 409, 'FILE_CHANGED'));
  await Promise.all([first, pending]);
  assert.equal(requests.length, 1);
  assert.equal(env.queueRef.current.busy, false);
  assert.equal(env.conflictRef.current, true);
  assert.equal(state.conflict, true);
  assert.equal(state.content, 'newest unsaved draft');
  assert.equal(env.contentRef.current, 'newest unsaved draft');
  assert.equal(env.savedRef.current, 'original');
  assert.equal(env.revisionRef.current, 'a'.repeat(64));
  assert.equal(env.dirtyRef.current, true);
  await save(); await save(true);
  assert.equal(requests.length, 1);
  assert.equal(errors.length, 0);
});

test('cancelling conflict reload keeps the draft and performs no disk read', async () => {
  const { conflict, reload, env, state, reads, confirmations } = editorRevisionHarness();
  await conflict();
  const operation = reload();
  await tick();
  assert.equal(confirmations.length, 1);
  assert.match(confirmations[0].value.description, /replaces your unsaved edits/);
  confirmations[0].task.resolve(false);
  await operation;
  assert.equal(reads.length, 0);
  assert.equal(state.content, 'draft');
  assert.equal(state.conflict, true);
  assert.equal(env.reloadingRef.current, false);
});

test('successful confirmed reload adopts disk content and revision before saving resumes', async () => {
  const { conflict, reload, save, edit, env, state, reads, requests, confirmations } = editorRevisionHarness();
  await conflict();
  const operation = reload();
  await tick();
  confirmations[0].task.resolve(true);
  await tick();
  assert.equal(reads.length, 1);
  assert.equal(state.content, 'draft');
  assert.equal(state.conflict, true);
  assert.equal(env.reloadingRef.current, true);
  await save(true);
  assert.equal(requests.length, 1);
  reads[0].task.resolve({ content: 'external version', size: 16, revision: 'd'.repeat(64) });
  await operation;
  assert.equal(state.content, 'external version');
  assert.equal(state.savedContent, 'external version');
  assert.equal(state.version, 1);
  assert.equal(env.revisionRef.current, 'd'.repeat(64));
  assert.equal(env.dirtyRef.current, false);
  assert.equal(state.conflict, false);
  assert.equal(state.reloading, false);
  edit('reconciled edit');
  const next = save();
  assert.equal(requests[1].body.expectedRevision, 'd'.repeat(64));
  requests[1].task.resolve({ revision: 'e'.repeat(64), size: 15 });
  await next;
});

test('failed conflict reload keeps the draft and save block intact', async () => {
  const { conflict, reload, save, env, state, reads, requests, errors, confirmations } = editorRevisionHarness();
  await conflict();
  const operation = reload();
  await tick();
  confirmations[0].task.resolve(true);
  await tick();
  reads[0].task.reject(new Error('disk unavailable'));
  await operation;
  assert.equal(state.content, 'draft');
  assert.equal(env.savedRef.current, 'original');
  assert.equal(env.revisionRef.current, 'a'.repeat(64));
  assert.equal(state.version, 0);
  assert.equal(state.conflict, true);
  assert.equal(state.reloading, false);
  assert.equal(errors[0].title, 'Could not reload file');
  await save();
  assert.equal(requests.length, 1);
});

test('split-pane focus preserves both panes and routes input to the focused shell', () => {
  const file = source('src/pages/Terminal.tsx');
  const node = walk(file, current => ts.isJsxAttribute(current) && current.name.getText(file) === 'onPointerDown')?.initializer?.expression;
  const active = 'left', split = 'right';
  let focused = 'left';
  expression(node, file, { s: { id: 'right' }, setFocusedId: value => { focused = value; } })();
  assert.equal(active, 'left');
  assert.equal(split, 'right');
  assert.equal(focused, 'right');
  const target = walk(file, current => ts.isVariableDeclaration(current) && current.name.getText(file) === 'targetId')?.initializer;
  assert.equal(expression(target, file, { activeId: active, focusedId: focused, split }), 'right');
});
