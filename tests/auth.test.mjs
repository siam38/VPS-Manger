import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

// Every browser/network boundary is replaced. These tests never start a server,
// contact a host, or read production credentials.
const compiled = new Map(['auth', 'api', 'socket'].map(name => [name,
  ts.transpileModule(readFileSync(new URL(`../src/lib/${name}.ts`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText,
]));

const flush = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', ...headers },
});

function events() {
  const handlers = new Map();
  return {
    addEventListener(name, fn) {
      if (!handlers.has(name)) handlers.set(name, new Set());
      handlers.get(name).add(fn);
    },
    emit(name, value) { for (const fn of handlers.get(name) || []) fn(value); },
  };
}

function harness(fetcher = async url => { throw new Error(`Unexpected mocked fetch: ${url}`); }) {
  let now = 1_700_000_000_000;
  let timerId = 0;
  const timers = new Map();
  const storage = new Map();
  const requests = [];
  const uploads = [];
  const sockets = [];
  const objects = [];
  const revoked = [];
  const anchors = [];
  const window = events();
  const localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: key => storage.delete(key),
  };
  class ClockDate extends Date {
    static now() { return now; }
  }
  class FakeXHR {
    constructor() {
      this.upload = events();
      this.events = events();
      this.headers = {};
      this.status = 0;
      this.responseText = '';
      this.aborted = false;
      uploads.push(this);
    }
    addEventListener(...args) { this.events.addEventListener(...args); }
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(name, value) { this.headers[name] = value; }
    send(body) { this.body = body; }
    abort() { this.aborted = true; this.events.emit('abort'); }
    respond(status, body) {
      this.status = status;
      this.responseText = JSON.stringify(body);
      this.events.emit('load');
    }
    progress(loaded, total) { this.upload.emit('progress', { lengthComputable: true, loaded, total }); }
    fail() { this.events.emit('error'); }
  }
  const io = (_url, options) => {
    const handlers = new Map();
    const socket = {
      connected: false, connectCalls: 0, disconnectCalls: 0, handshakes: [], sent: [],
      on(name, fn) {
        if (!handlers.has(name)) handlers.set(name, []);
        handlers.get(name).push(fn);
        return socket;
      },
      emit(name, value) {
        if (name === 'auth:refresh') socket.sent.push({ name, value });
        if (name === 'connect') socket.connected = true;
        if (name === 'disconnect' || name === 'connect_error') socket.connected = false;
        for (const fn of handlers.get(name) || []) fn(value);
      },
      connect() { socket.connectCalls++; options.auth(data => socket.handshakes.push(data)); return socket; },
      disconnect() { socket.disconnectCalls++; socket.emit('disconnect', 'io client disconnect'); return socket; },
    };
    sockets.push(socket);
    options.auth(data => socket.handshakes.push(data));
    return socket;
  };
  const context = vm.createContext({
    AbortController, AbortSignal, Blob, File, FormData, Headers, Response, ReadableStream, DOMException,
    Date: ClockDate, localStorage, window, XMLHttpRequest: FakeXHR,
    fetch: (url, opts) => { requests.push({ url, opts }); return fetcher(url, opts); },
    setTimeout: (fn, delay) => { const id = ++timerId; timers.set(id, { fn, at: now + delay }); return id; },
    clearTimeout: id => timers.delete(id),
    URL: {
      createObjectURL(blob) { objects.push(blob); return `blob:mock-${objects.length}`; },
      revokeObjectURL(url) { revoked.push(url); },
    },
    document: {
      ...events(), visibilityState: 'visible', body: { appendChild() {} },
      createElement() {
        const anchor = { click() { this.clicked = true; }, remove() { this.removed = true; } };
        anchors.push(anchor);
        return anchor;
      },
    },
  });
  const modules = new Map();
  function load(name) {
    if (modules.has(name)) return modules.get(name).exports;
    const module = { exports: {} };
    modules.set(name, module);
    const require = specifier => {
      if (specifier === 'socket.io-client') return { io };
      const target = specifier.replace(/^\.\//, '');
      if (!compiled.has(target)) throw new Error(`Unexpected mocked module: ${specifier}`);
      return load(target);
    };
    new vm.Script(`(function(require,module,exports){\n${compiled.get(name)}\n})`, {
      filename: `src/lib/${name}.ts`,
    }).runInContext(context)(require, module, module.exports);
    return module.exports;
  }
  return {
    auth: load('auth'), api: () => load('api'), socket: () => load('socket'),
    requests, uploads, sockets, storage, objects, revoked, anchors, timers,
    storageEvent(value, key = 'vps_token') {
      if (value === null) storage.delete('vps_token'); else storage.set('vps_token', value);
      window.emit('storage', { key, newValue: value, storageArea: localStorage });
    },
    async advance(ms) {
      const target = now + ms;
      await flush();
      let iterations = 0;
      while (true) {
        const next = [...timers.entries()].filter(([, timer]) => timer.at <= target)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        assert.ok(++iterations < 100, 'timer advancement must stay bounded');
        timers.delete(next[0]);
        now = next[1].at;
        next[1].fn();
        await flush();
      }
      now = target;
      await flush();
    },
  };
}

for (const failure of ['429', '502', '409', 'network', 'invalid JSON', 'missing token', 'non-string token']) {
  test(`refresh retains credentials and bounds retries after ${failure}`, async () => {
    const h = harness(async () => {
      if (failure === 'network') throw new TypeError('mock offline');
      if (failure === 'invalid JSON') return new Response('{');
      if (failure === 'missing token') return json({});
      if (failure === 'non-string token') return json({ token: 42 });
      return json({ error: 'temporary' }, Number(failure));
    });
    h.auth.setToken('stored-token');
    const changes = [];
    h.auth.onAuthChange(token => changes.push(token));
    const pending = h.auth.refresh();
    await h.advance(1_200);
    assert.equal(await pending, 'stored-token');
    assert.equal(h.auth.getToken(), 'stored-token');
    assert.equal(h.storage.get('vps_token'), 'stored-token');
    assert.deepEqual(changes, []);
    assert.equal(h.requests.length, 3);
    assert.equal(await h.auth.refresh(), 'stored-token');
    assert.equal(h.requests.length, 3, 'cooldown prevents a polling/focus stampede');
    assert.equal(h.timers.size, 1, 'one bounded background retry remains');
  });
}

for (const status of [401, 403]) {
  test(`refresh ends the session only after definitive HTTP ${status}`, async () => {
    const h = harness(async () => json({ error: 'Session expired' }, status));
    h.auth.setToken('old-token');
    const changes = [];
    h.auth.onAuthChange(token => changes.push(token));
    assert.equal(await h.auth.refresh(), null);
    assert.equal(h.auth.getToken(), null);
    assert.equal(h.storage.has('vps_token'), false);
    assert.deepEqual(changes, [null]);
    assert.equal(h.requests.length, 1);
    assert.equal(h.timers.size, 0);
    assert.equal(await h.auth.refresh(), null, 'a stale caller cannot resurrect a rejected session');
    assert.equal(h.requests.length, 1);
  });
}

test('a stalled refresh times out without ending the session', async () => {
  const h = harness((_url, opts) => new Promise((_, reject) => {
    opts.signal.addEventListener('abort', () => reject(opts.signal.reason), { once: true });
  }));
  h.auth.setToken('current-token');
  const changes = [];
  h.auth.onAuthChange(token => changes.push(token));
  const pending = h.auth.refresh();
  await h.advance(29_999);
  assert.equal(h.requests[0].opts.signal.aborted, false);
  await h.advance(1);
  assert.equal(await pending, 'current-token');
  assert.equal(h.requests[0].opts.signal.aborted, true);
  assert.equal(h.requests.length, 1);
  assert.deepEqual(changes, []);
  assert.equal(h.timers.size, 1);
});

test('concurrent refresh callers share exactly one in-flight request', async () => {
  const response = deferred();
  const h = harness(() => response.promise);
  h.auth.setToken('old-token');
  const first = h.auth.refresh();
  const second = h.auth.refresh();
  assert.equal(first, second);
  assert.equal(h.requests.length, 1);
  response.resolve(json({ token: 'new-token', expiresIn: 900 }));
  assert.deepEqual(await Promise.all([first, second]), ['new-token', 'new-token']);
  assert.equal(h.auth.getToken(), 'new-token');
});

for (const retryAfter of ['2', 'Tue, 14 Nov 2023 22:13:22 GMT']) {
  test(`refresh honors Retry-After ${retryAfter}`, async () => {
    let calls = 0;
    const h = harness(async () => ++calls === 1
      ? json({}, 429, { 'Retry-After': retryAfter }) : json({ token: 'renewed' }));
    h.auth.setToken('old-token');
    const pending = h.auth.refresh();
    await h.advance(1_999);
    assert.equal(calls, 1);
    await h.advance(1);
    assert.equal(await pending, 'renewed');
    assert.equal(calls, 2);
  });
}

test('long Retry-After is deferred without holding an upload open or retrying early', async () => {
  let calls = 0;
  const h = harness(async () => ++calls === 1
    ? json({}, 429, { 'Retry-After': '120' }) : json({ token: 'renewed' }));
  h.auth.setToken('old-token');
  assert.equal(await h.auth.refresh(), 'old-token');
  assert.equal(calls, 1);
  await h.advance(119_999);
  assert.equal(calls, 1);
  await h.advance(1);
  assert.equal(calls, 2);
  assert.equal(h.auth.getToken(), 'renewed');
});

test('logout invalidates refresh immediately, before its own network request finishes', async () => {
  const refreshResponse = deferred();
  const logoutResponse = deferred();
  const h = harness(url => url === '/api/logout' ? logoutResponse.promise : refreshResponse.promise);
  h.auth.setToken('old-token');
  const pending = h.auth.refresh();
  const loggingOut = h.auth.logout();
  assert.equal(h.auth.getToken(), null);
  assert.equal(h.storage.has('vps_token'), false);
  assert.equal(h.requests[0].opts.signal.aborted, true);
  refreshResponse.resolve(json({ token: 'late-token' }));
  assert.equal(await pending, null);
  assert.equal(await h.auth.refresh(), null);
  assert.equal(h.auth.getToken(), null);
  assert.equal(h.storage.has('vps_token'), false);
  assert.equal(h.requests.length, 2);
  logoutResponse.resolve(json({ success: true }));
  await loggingOut;
});

test('logout also rejects a stale refresh whose JSON parsing finishes late', async () => {
  const body = deferred();
  const h = harness(async url => url === '/api/logout' ? json({}) : {
    status: 200, ok: true, headers: new Headers(), json: () => body.promise,
  });
  h.auth.setToken('old-token');
  const pending = h.auth.refresh();
  await flush();
  await h.auth.logout();
  body.resolve({ token: 'late-parsed-token' });
  assert.equal(await pending, null);
  assert.equal(h.auth.getToken(), null);
});

test('an older refresh cannot overwrite a newer login or clear its single-flight promise', async () => {
  const oldResponse = deferred();
  const newResponse = deferred();
  let calls = 0;
  const h = harness(() => ++calls === 1 ? oldResponse.promise : newResponse.promise);
  h.auth.setToken('first-login');
  const oldRefresh = h.auth.refresh();
  h.auth.setToken('second-login');
  const newRefresh = h.auth.refresh();
  oldResponse.resolve(json({}, 401));
  assert.equal(await oldRefresh, 'second-login');
  assert.equal(h.auth.refresh(), newRefresh);
  assert.equal(h.auth.getToken(), 'second-login');
  newResponse.resolve(json({ token: 'second-renewal' }));
  assert.equal(await newRefresh, 'second-renewal');
});

test('cross-tab token rotation invalidates old refresh responses and schedules renewal', async () => {
  const response = deferred();
  const h = harness(() => response.promise);
  h.auth.setToken('first-tab-token');
  const pending = h.auth.refresh();
  const changes = [];
  h.auth.onAuthChange(token => changes.push(token));
  h.storageEvent('sibling-token');
  response.resolve(json({}, 401));
  assert.equal(await pending, 'sibling-token');
  assert.equal(h.auth.getToken(), 'sibling-token');
  assert.equal(h.storage.get('vps_token'), 'sibling-token');
  assert.deepEqual(changes, ['sibling-token']);
  assert.equal(h.timers.size, 1);
  h.storageEvent(null, null);
  assert.equal(h.auth.getToken(), null, 'localStorage.clear also signs out sibling tabs');
  assert.equal(h.timers.size, 0);
});

test('cross-tab logout cannot be undone by a pending refresh', async () => {
  const response = deferred();
  const h = harness(() => response.promise);
  h.auth.setToken('old-token');
  const pending = h.auth.refresh();
  h.storageEvent(null);
  response.resolve(json({ token: 'late-token' }));
  assert.equal(await pending, null);
  assert.equal(h.auth.getToken(), null);
});

test('concurrent API 401s share refresh and replay with current headers', async () => {
  const response = deferred();
  const h = harness(async (url, opts) => {
    if (url === '/api/refresh') return response.promise;
    return opts.headers.get('Authorization') === 'Bearer fresh-token'
      ? json({ success: true }) : json({ error: 'Invalid token' }, 401);
  });
  h.auth.setToken('current-token');
  const headers = new Headers({ 'X-Request-Context': 'preserved' });
  const first = h.api().api('/api/example', { headers });
  const second = h.api().api('/api/another');
  await flush();
  assert.equal(h.requests.filter(request => request.url === '/api/refresh').length, 1);
  response.resolve(json({ token: 'fresh-token' }));
  assert.equal((await first).success, true);
  assert.equal((await second).success, true);
  const replays = h.requests.filter(request => request.opts.headers instanceof Headers &&
    request.opts.headers.get('Authorization') === 'Bearer fresh-token');
  assert.equal(replays.length, 2);
  assert.equal(replays[0].opts.headers.get('X-Request-Context'), 'preserved');
});

test('API save conflicts preserve typed status/code and never replay the write', async () => {
  const h = harness(async () => json({ error: 'File changed on disk', code: 'REVISION_CONFLICT' }, 409));
  h.auth.setToken('current-token');
  const { apiPost, ApiError } = h.api();
  await assert.rejects(apiPost('/api/files/write', { path: '/example.txt', content: 'draft' }), error => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.name, 'ApiError');
    assert.equal(error.message, 'File changed on disk');
    assert.equal(error.status, 409);
    assert.equal(error.code, 'REVISION_CONFLICT');
    return true;
  });
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].opts.method, 'POST');
  assert.equal(h.auth.getToken(), 'current-token');
});

test('API errors retain HTTP status when the server body is not JSON', async () => {
  const h = harness(async () => new Response('proxy unavailable', { status: 502, statusText: 'Bad Gateway' }));
  const { api, ApiError } = h.api();
  await assert.rejects(api('/api/example'), error => {
    assert.ok(error instanceof ApiError);
    assert.equal(error.status, 502);
    assert.equal(error.code, undefined);
    assert.equal(error.message, 'Bad Gateway');
    return true;
  });
  assert.equal(h.requests.length, 1);
});

test('expired upload token renews before XHR and keeps progress/form data', async () => {
  const h = harness(async () => json({ token: 'fresh-token' }));
  h.auth.setToken('expired-token', 1);
  const progress = [];
  const file = new File(['contents'], 'example.txt');
  const transfer = h.api().uploadFiles('/workspace', [file], (...values) => progress.push(values));
  assert.equal(h.uploads.length, 0);
  await flush();
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].url, '/api/refresh');
  assert.equal(h.uploads.length, 1);
  const xhr = h.uploads[0];
  assert.equal(xhr.headers.Authorization, 'Bearer fresh-token');
  assert.equal(xhr.body.get('path'), '/workspace');
  assert.equal(xhr.body.get('files').name, 'example.txt');
  xhr.progress(5, 10);
  assert.deepEqual(progress, [[50, 5, 10]]);
  xhr.respond(200, { success: true });
  assert.equal((await transfer.promise).success, true);
});

test('upload retries a marked pre-body auth rejection exactly once', async () => {
  const h = harness(async () => json({ token: 'refreshed-token' }));
  h.auth.setToken('original-token');
  const transfer = h.api().uploadFiles('/workspace', []);
  await flush();
  h.uploads[0].respond(401, { error: 'Invalid token', code: 'AUTH_REQUIRED' });
  await flush();
  assert.equal(h.requests.length, 1);
  assert.equal(h.uploads.length, 2);
  assert.equal(h.uploads[1].headers.Authorization, 'Bearer refreshed-token');
  const rejection = assert.rejects(transfer.promise, /Invalid token/);
  h.uploads[1].respond(401, { error: 'Invalid token', code: 'AUTH_REQUIRED' });
  await rejection;
  assert.equal(h.uploads.length, 2);
  assert.equal(h.requests.length, 1);
});

for (const failure of ['ambiguous 401', '503', '409', 'network']) {
  test(`upload never replays an accepted or ambiguous ${failure} failure`, async () => {
    const h = harness();
    h.auth.setToken('current-token');
    const transfer = h.api().uploadFiles('/workspace', []);
    const rejection = assert.rejects(transfer.promise);
    await flush();
    if (failure === 'network') h.uploads[0].fail();
    else h.uploads[0].respond(failure === 'ambiguous 401' ? 401 : Number(failure), { error: 'Upload failed' });
    await rejection;
    assert.equal(h.uploads.length, 1);
    assert.equal(h.requests.length, 0);
    assert.equal(h.auth.getToken(), 'current-token');
  });
}

test('upload cancellation settles while preflight refresh is still pending', async () => {
  const response = deferred();
  const h = harness(() => response.promise);
  h.auth.setToken('expired-token', 1);
  const transfer = h.api().uploadFiles('/workspace', []);
  const rejection = assert.rejects(transfer.promise, /Upload cancelled/);
  transfer.abort();
  await rejection;
  response.resolve(json({ token: 'fresh-token' }));
  await flush();
  assert.equal(h.uploads.length, 0, 'cancelled preflight must never create/send an XHR');
});

test('upload cancellation aborts XHR and suppresses subsequent progress', async () => {
  const h = harness();
  h.auth.setToken('current-token');
  const progress = [];
  const transfer = h.api().uploadFiles('/workspace', [], value => progress.push(value));
  const rejection = assert.rejects(transfer.promise, /Upload cancelled/);
  await flush();
  h.uploads[0].progress(1, 10);
  transfer.abort();
  h.uploads[0].progress(5, 10);
  await rejection;
  assert.equal(h.uploads[0].aborted, true);
  assert.deepEqual(progress, [10]);
  assert.equal(h.requests.length, 0);
});

test('upload cancelled during auth recovery cannot send its retry', async () => {
  const response = deferred();
  const h = harness(() => response.promise);
  h.auth.setToken('current-token');
  const transfer = h.api().uploadFiles('/workspace', []);
  const rejection = assert.rejects(transfer.promise, /Upload cancelled/);
  await flush();
  h.uploads[0].respond(401, { error: 'Invalid token', code: 'AUTH_REQUIRED' });
  await flush();
  transfer.abort();
  await rejection;
  response.resolve(json({ token: 'fresh-token' }));
  await flush();
  assert.equal(h.uploads.length, 1);
});

test('a definitive preflight auth failure never starts an upload', async () => {
  const h = harness(async () => json({}, 401));
  h.auth.setToken('expired-token', 1);
  await assert.rejects(h.api().uploadFiles('/workspace', []).promise, /session ended/i);
  assert.equal(h.uploads.length, 0);
  assert.equal(h.auth.getToken(), null);
});

test('preview rejects oversized Content-Length before consuming the body', async () => {
  let cancelled = false;
  const h = harness(async () => ({
    ok: true, status: 200, headers: new Headers({ 'Content-Length': '100' }),
    body: { cancel() { cancelled = true; return Promise.resolve(); } },
    blob() { assert.fail('oversized body must never be buffered'); },
  }));
  h.auth.setToken('current-token');
  await assert.rejects(h.api().fetchBlobUrl('/large.bin', { maxBytes: 10 }), { name: 'RangeError' });
  assert.equal(cancelled, true);
  assert.equal(h.requests[0].opts.signal.aborted, true);
  assert.equal(h.objects.length, 0);
});

for (const declaredLength of [undefined, '1']) {
  test(`preview enforces streamed budget with Content-Length ${declaredLength ?? 'absent'}`, async () => {
    let cancelled = false;
    const stream = new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(3)); controller.enqueue(new Uint8Array(3)); },
      cancel() { cancelled = true; },
    });
    const h = harness(async () => new Response(stream, {
      headers: declaredLength ? { 'Content-Length': declaredLength } : {},
    }));
    h.auth.setToken('current-token');
    await assert.rejects(h.api().fetchBlobUrl('/large.bin', { maxBytes: 5 }), { name: 'RangeError' });
    assert.equal(cancelled, true);
    assert.equal(h.requests[0].opts.signal.aborted, true);
    assert.equal(h.objects.length, 0);
  });
}

test('preview produces an object URL at the exact budget and supports existing callers', async () => {
  const h = harness(async () => new Response('hello', { headers: { 'Content-Type': 'text/plain' } }));
  h.auth.setToken('current-token');
  const bounded = await h.api().fetchBlobUrl('/hello.txt', { maxBytes: 5 });
  assert.equal(bounded.size, 5);
  assert.equal(bounded.type, 'text/plain');
  assert.equal(await h.objects[0].text(), 'hello');
  assert.equal((await h.api().fetchBlobUrl('/hello.txt')).size, 5);
});

test('preview aborts a pending reader without producing an object URL', async () => {
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(3)); },
    cancel() { cancelled = true; },
  });
  const h = harness(async () => new Response(stream));
  h.auth.setToken('current-token');
  const controller = new AbortController();
  const pending = h.api().fetchBlobUrl('/slow.bin', { maxBytes: 10, signal: controller.signal });
  const rejection = assert.rejects(pending, { name: 'AbortError' });
  await flush();
  controller.abort();
  await rejection;
  assert.equal(cancelled, true);
  assert.equal(h.objects.length, 0);
});

test('already cancelled previews make no request', async () => {
  const h = harness();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(h.api().fetchBlobUrl('/file', { signal: controller.signal, maxBytes: 10 }), { name: 'AbortError' });
  assert.equal(h.requests.length, 0);
});

test('preview cancelled during shared auth refresh does not replay its download', async () => {
  const response = deferred();
  const h = harness(async url => url === '/api/refresh' ? response.promise : json({}, 401));
  h.auth.setToken('current-token');
  const controller = new AbortController();
  const pending = h.api().fetchBlobUrl('/file', { signal: controller.signal, maxBytes: 10 });
  const rejection = assert.rejects(pending, { name: 'AbortError' });
  await flush();
  controller.abort();
  await rejection;
  response.resolve(json({ token: 'new-token' }));
  await flush();
  assert.equal(h.requests.filter(request => request.url !== '/api/refresh').length, 1);
  assert.equal(h.objects.length, 0);
});

for (const [disposition, expected] of [
  ['attachment; filename="100% complete.txt"', '100% complete.txt'],
  ["attachment; filename*=UTF-8''r%C3%A9sum%C3%A9%25.txt", 'résumé%.txt'],
  ["attachment; filename=plain.txt; filename*=UTF-8''broken%.txt", 'plain.txt'],
]) {
  test(`download tolerates/decodes filename ${expected}`, async () => {
    const h = harness(async () => new Response('contents', { headers: { 'Content-Disposition': disposition } }));
    h.auth.setToken('current-token');
    await h.api().downloadFile('/fallback.txt');
    assert.equal(h.anchors[0].download, expected);
    assert.equal(h.anchors[0].clicked, true);
    assert.deepEqual(h.revoked, ['blob:mock-1']);
  });
}

test('socket handshakes renew expired tokens without interrupting live rotation', async () => {
  const h = harness(async url => url === '/api/logout' ? json({}) : json({ token: 'fresh-token' }));
  h.auth.setToken('expired-token', 1);
  const socket = h.socket().getSocket();
  await flush();
  assert.equal(h.requests.length, 1);
  assert.equal(socket.handshakes[0].token, 'fresh-token');
  socket.emit('connect');
  h.auth.setToken('rotated-token');
  assert.equal(h.socket().getSocket(), socket);
  assert.equal(socket.disconnectCalls, 0);
  await h.auth.logout();
  assert.equal(socket.disconnectCalls, 1);
});

test('socket auth rejection has one bounded refresh/reconnect attempt', async () => {
  const h = harness(async () => json({ token: 'refreshed-token' }));
  h.auth.setToken('current-token');
  const socket = h.socket().getSocket();
  await flush();
  socket.emit('connect_error', new Error('Invalid token'));
  await flush();
  assert.equal(h.requests.length, 1);
  assert.equal(socket.connectCalls, 1);
  assert.equal(socket.handshakes[1].token, 'refreshed-token');
  socket.emit('connect_error', new Error('Invalid token'));
  await flush();
  assert.equal(h.requests.length, 1);
  assert.equal(socket.connectCalls, 1);
});

test('connected socket receives proactive refresh without reconnecting its terminal', async () => {
  const h = harness(async () => json({ token: 'renewed-token', expiresIn: 900 }));
  h.auth.setToken('handshake-token');
  const socket = h.socket().getSocket();
  await flush();
  socket.emit('connect');
  const changes = [];
  h.auth.onAuthChange(token => changes.push(token));
  assert.equal(await h.auth.refresh(), 'renewed-token');
  assert.equal(socket.sent.length, 1);
  assert.equal(socket.sent[0].name, 'auth:refresh');
  assert.equal(socket.sent[0].value.token, 'renewed-token');
  assert.deepEqual(changes, ['renewed-token']);
  assert.equal(socket.connected, true);
  assert.equal(socket.connectCalls, 0);
  assert.equal(socket.disconnectCalls, 0);
  assert.equal(socket.handshakes.length, 1);
  assert.equal(h.socket().getSocket(), socket);
  h.auth.setToken('renewed-token');
  assert.equal(socket.sent.length, 1, 'the same token is not resent on repeated writes');
});

test('connected socket picks up cross-tab token renewal without reconnecting', async () => {
  const h = harness();
  h.auth.setToken('handshake-token');
  const socket = h.socket().getSocket();
  await flush();
  socket.emit('connect');
  h.storageEvent('sibling-token');
  assert.equal(socket.sent.length, 1);
  assert.equal(socket.sent[0].value.token, 'sibling-token');
  assert.equal(socket.connectCalls, 0);
  assert.equal(socket.disconnectCalls, 0);
  h.socket().disconnectSocket();
  h.auth.setToken('later-token');
  assert.equal(socket.sent.length, 1, 'a discarded socket no longer watches auth changes');
});

for (const failure of ['502', 'network']) {
  test(`socket recovers after transient ${failure} expiry renewal using a later token`, async () => {
    let calls = 0;
    const h = harness(async () => {
      if (++calls > 3) return json({ token: 'recovered-token', expiresIn: 900 });
      if (failure === 'network') throw new TypeError('mock offline');
      return json({ error: 'temporary' }, 502);
    });
    h.auth.setToken('handshake-token');
    const socket = h.socket().getSocket();
    await flush();
    socket.emit('connect');
    socket.emit('disconnect', 'io server disconnect');
    await h.advance(1_200);
    assert.equal(calls, 3);
    assert.equal(socket.connectCalls, 0, 'a rejected old credential does not loop');
    assert.equal(h.auth.getToken(), 'handshake-token');
    await h.advance(30_000);
    assert.equal(calls, 4);
    assert.equal(socket.connectCalls, 1, 'background renewal restarts the stranded socket');
    assert.equal(socket.handshakes[1].token, 'recovered-token');
    socket.emit('connect_error', new Error('Invalid token'));
    await flush();
    assert.equal(calls, 4, 'failed recovery is bounded until another valid token arrives');
    assert.equal(socket.connectCalls, 1);
    h.auth.setToken('recovered-token');
    h.storageEvent('recovered-token');
    await flush();
    assert.equal(socket.connectCalls, 1, 'repeated events cannot replay a failed token');
    h.auth.setToken('next-valid-token');
    await flush();
    assert.equal(socket.connectCalls, 2, 'a future token gets one recovery attempt');
    assert.equal(socket.handshakes[2].token, 'next-valid-token');
    socket.emit('connect_error', new Error('Invalid token'));
    await flush();
    assert.equal(calls, 4);
    assert.equal(socket.connectCalls, 2);
    socket.emit('connect');
    h.auth.setToken('live-rotation-token');
    assert.equal(socket.sent.at(-1).value.token, 'live-rotation-token');
    assert.equal(socket.disconnectCalls, 0);
  });
}

test('socket refresh failures retain the live connection and send nothing stale', async () => {
  const h = harness(async () => json({ error: 'temporary' }, 502));
  h.auth.setToken('handshake-token');
  const socket = h.socket().getSocket();
  await flush();
  socket.emit('connect');
  const pending = h.auth.refresh();
  await h.advance(1_200);
  assert.equal(await pending, 'handshake-token');
  assert.equal(socket.sent.length, 0);
  assert.equal(socket.connected, true);
  assert.equal(socket.connectCalls, 0);
  assert.equal(socket.disconnectCalls, 0);
});

test('server socket disconnect uses a token already rotated by another caller', async () => {
  const h = harness();
  h.auth.setToken('handshake-token');
  const socket = h.socket().getSocket();
  await flush();
  socket.emit('connect');
  h.auth.setToken('rotated-token');
  socket.emit('disconnect', 'io server disconnect');
  await flush();
  assert.equal(socket.connectCalls, 1);
  assert.equal(socket.handshakes[1].token, 'rotated-token');
  assert.equal(h.requests.length, 0);
});
