const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { loadModule, ROOT } = require('./helpers/server-harness.cjs');
const { memoryFs } = require('./helpers/memory-fs.cjs');

function clock() {
  let now = 1_700_000_000_000;
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  return { Date: Clock, advance: milliseconds => { now += milliseconds; } };
}
function sessionFixture() {
  const io = memoryFs();
  const time = clock();
  const module = loadModule('server/sessions.cjs', { fs: io }, { Date: time.Date });
  return { ...module, io, time, store: module.exports };
}

test('refresh races preserve the successor, while replay after grace revokes the family', async () => {
  const { store, time, io, timers } = sessionFixture();
  const revoked = [];
  store.setRevocationHandler(family => revoked.push(family));
  const first = store.issue();
  const second = store.rotate(first.token);
  assert.equal(second.ok, true);
  time.advance(500);
  assert.equal(store.rotate(first.token).reason, 'race');
  assert.equal(store.isFamilyActive(first.session.family), true);
  time.advance(61000);
  assert.equal(store.rotate(first.token).reason, 'reuse');
  assert.equal(store.rotate(second.token).ok, false);
  assert.equal(store.isFamilyActive(first.session.family), false);
  assert.deepEqual(revoked, [first.session.family]);
  await timers.flushTimeouts();
  const persisted = io.readFileSync(path.join(ROOT, 'server/sessions.json'));
  assert.ok(!persisted.includes(first.token));
  assert.ok(!persisted.includes(second.token));
});

test('session persistence serializes a later mutation behind an in-flight snapshot', async () => {
  const { store, io, timers } = sessionFixture();
  let release;
  let writes = 0;
  let active = 0;
  let maxActive = 0;
  const write = io.promises.writeFile;
  io.promises.writeFile = async (...args) => {
    active++; maxActive = Math.max(maxActive, active); writes++;
    if (writes === 1) await new Promise(resolve => { release = resolve; });
    await write(...args);
    active--;
  };
  store.issue();
  const flushing = timers.flushTimeouts();
  assert.equal(writes, 1);
  store.issue();
  release();
  await flushing;
  assert.equal(writes, 2);
  assert.equal(maxActive, 1);
  assert.equal(JSON.parse(io.readFileSync(path.join(ROOT, 'server/sessions.json'))).length, 2);
});

test('session caps revoke complete old families and preserve the newest simultaneous login', () => {
  const { store } = sessionFixture();
  const families = [];
  for (let index = 0; index < 21; index++) families.push(store.issue().session.family);
  assert.equal(store.list().length, 20);
  assert.equal(store.isFamilyActive(families[0]), false);
  assert.equal(store.isFamilyActive(families.at(-1)), true);
  store.revokeAll();
  assert.equal(store.list().length, 0);
});

function updaterFixture(responses = {}, spawnOverride) {
  const io = memoryFs({
    [path.join(ROOT, 'package.json')]: JSON.stringify({ version: '1.0.0' }),
    [path.join(ROOT, 'scripts/update-runner.mjs')]: 'mock runner',
    '/proc/1/comm': 'mock-init',
  });
  const children = [];
  const requests = [];
  const https = {
    get(url, options, callback) {
      requests.push(url);
      const request = new EventEmitter();
      request.destroy = error => request.emit('error', error);
      queueMicrotask(() => {
        const payload = responses[url] || { status: 404, data: {} };
        const response = new EventEmitter();
        response.statusCode = payload.status || 200;
        response.headers = {};
        response.resume = () => {};
        callback(response);
        response.emit('data', JSON.stringify(payload.data));
        response.emit('end');
      });
      return request;
    },
  };
  const module = loadModule('server/updater.cjs', {
    fs: io, https,
    child_process: {
      spawn(...args) {
        if (spawnOverride) return spawnOverride(...args);
        const child = new EventEmitter(); child.pid = 12345; child.unref = () => {};
        children.push(child); return child;
      },
      spawnSync() { throw new Error('Unexpected host command'); },
    },
  }, { process: { env: {}, execPath: '/mock/node', kill() {}, on() {} } });
  return { ...module, updater: module.exports, io, children, requests };
}

test('updater launch reservation permits only one installer and closes the parent log descriptor', async () => {
  const { updater, children, io } = updaterFixture();
  const attempts = await Promise.allSettled([1, 2].map(() => Promise.resolve().then(() => updater.startUpdate({ tag: 'v1.1.0', tarballUrl: 'https://example.test/archive.tar.gz' }))));
  assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(attempts.find(result => result.status === 'rejected').reason.code, 'UPDATE_RUNNING');
  assert.equal(children.length, 1);
  assert.equal(io.handles.size, 0);
  assert.equal(updater.readStatus().running, true);
  children[0].emit('error', new Error('missing executable'));
  assert.equal(updater.readStatus().running, false);
  assert.equal(updater.readStatus().ok, false);
});

test('a synchronous installer spawn failure clears the reservation and closes its descriptor', () => {
  const { updater, io } = updaterFixture({}, () => { throw new Error('spawn failed'); });
  assert.throws(() => updater.startUpdate({ tag: 'v1.1.0', tarballUrl: 'https://example.test/archive.tar.gz' }), /spawn failed/);
  assert.equal(io.handles.size, 0);
  assert.equal(updater.readStatus().running, false);
});

test('disabling update checks clears initial, polling and install-window timers', () => {
  const { updater, timers } = updaterFixture();
  updater.startBackgroundChecks();
  updater.startBackgroundChecks();
  assert.equal([...timers.timeouts].filter(timer => timer.active).length, 1);
  assert.equal([...timers.intervals].filter(timer => timer.active).length, 2);
  updater.saveConfig({ enabled: false });
  updater.startBackgroundChecks();
  assert.equal([...timers.timeouts].filter(timer => timer.active).length, 0);
  assert.equal([...timers.intervals].filter(timer => timer.active).length, 0);
});

test('semantic versions order prereleases numerically and upgrade a beta to the matching stable version', () => {
  const { updater } = updaterFixture();
  assert.equal(updater.cmpVersion('1.0.0-beta.9', '1.0.0-beta.10'), -1);
  assert.equal(updater.cmpVersion('v1.0.0-beta', '1.0.0'), -1);
  assert.equal(updater.cmpVersion('1.0.0', '1.0.0-rc.1'), 1);
  assert.equal(updater.cmpVersion('1.0.0+build.2', '1.0.0'), 0);
});

test('stable tag fallback excludes prereleases even when a release is incorrectly marked stable', async () => {
  const api = 'https://api.github.com/repos/siam38/VPS-Manger';
  const responses = {
    [`${api}/releases?per_page=20`]: { data: [{ tag_name: 'v2.0.0-beta.1', draft: false, prerelease: false }] },
    [`${api}/tags?per_page=50`]: { data: [
      { name: 'v2.0.0-beta.1', tarball_url: 'https://example.test/beta' },
      { name: 'v1.1.0', tarball_url: 'https://example.test/stable' },
      { name: 'v3.0.0junk', tarball_url: 'https://example.test/invalid' },
    ] },
  };
  const { updater } = updaterFixture(responses);
  const result = await updater.check({ force: true });
  assert.equal(result.latestVersion, '1.1.0');
  assert.equal(result.prerelease, false);
  assert.equal(result.tarballUrl, 'https://example.test/stable');
});

test('beta tag fallback records prerelease status accurately', async () => {
  const api = 'https://api.github.com/repos/siam38/VPS-Manger';
  const { updater } = updaterFixture({
    [`${api}/releases?per_page=20`]: { data: [] },
    [`${api}/tags?per_page=50`]: { data: [{ name: 'v2.0.0-beta.1', tarball_url: 'https://example.test/beta' }] },
  });
  updater.saveConfig({ channel: 'beta' });
  const result = await updater.check({ force: true });
  assert.equal(result.latestVersion, '2.0.0-beta.1');
  assert.equal(result.prerelease, true);
});
