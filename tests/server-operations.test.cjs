const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { attachSocketHandlers } = require('../server/sockets.cjs');
const { startAdvanced } = require('../server/pm2.cjs');
const { indexHarness } = require('./helpers/server-harness.cjs');

class Socket {
  constructor(id) { this.id = id; this.handlers = new Map(); this.emitted = []; this.disconnected = false; this.handshake = { auth: { token: 'fixture' } }; }
  on(event, callback) { const handlers = this.handlers.get(event) || []; handlers.push(callback); this.handlers.set(event, handlers); }
  receive(event, ...args) { for (const callback of this.handlers.get(event) || []) callback(...args); }
  emit(event, value) { this.emitted.push({ event, value }); }
  join() {}
  leave() {}
  disconnect() { this.disconnected = true; this.receive('disconnect'); }
}
function socketFixture() {
  const terminals = new Map();
  const pm2LogProcesses = new Map();
  const children = [];
  const ptys = [];
  const pty = { spawn() {
    const child = new EventEmitter();
    child.writes = [];
    child.resizes = [];
    child.write = value => child.writes.push(value);
    child.resize = (...value) => child.resizes.push(value);
    child.kill = () => { child.killed = true; };
    ptys.push(child);
    return child;
  } };
  const spawn = (binary, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    child.binary = binary; child.args = args;
    child.kill = () => { child.killed = true; child.emit('close', 0); };
    children.push(child);
    return child;
  };
  const attach = id => {
    const socket = new Socket(id);
    attachSocketHandlers(socket, { pty, spawn, terminals, pm2LogProcesses, defaultCwd: '/fixture', validatePath: value => typeof value === 'string' && value === '/fixture', env: { PASSWORD: 'fixture-secret', JWT_SECRET: 'fixture-key', PATH: '/mock/bin' } });
    return socket;
  };
  return { terminals, pm2LogProcesses, ptys, children, attach };
}

test('socket events reject malformed shapes, invalid dimensions, foreign terminals and oversized input', () => {
  const fixture = socketFixture();
  const socket = fixture.attach('one');
  for (const event of ['terminal:input', 'terminal:resize', 'terminal:destroy', 'pm2:logs:subscribe', 'pm2:logs:unsubscribe']) {
    for (const value of [null, undefined, [], 42, 'text', {}]) assert.doesNotThrow(() => socket.receive(event, value));
  }
  for (const options of [null, [], { cols: 0 }, { cols: Infinity }, { rows: '24' }, { rows: 1001 }, { cwd: '/outside' }]) {
    let result;
    socket.receive('terminal:create', options, response => { result = response; });
    assert.equal(result.success, false);
  }
  let result;
  socket.receive('terminal:create', { cols: 80, rows: 24 }, response => { result = response; });
  assert.equal(result.success, true);
  const terminalId = result.terminalId;
  socket.receive('terminal:input', { terminalId, input: 'echo ok\r' });
  socket.receive('terminal:input', { terminalId, input: '😀'.repeat(20000) });
  socket.receive('terminal:input', { terminalId, input: {} });
  socket.receive('terminal:resize', { terminalId, cols: -1, rows: 24 });
  socket.receive('terminal:resize', { terminalId, cols: 120, rows: 40 });
  const other = fixture.attach('two');
  other.receive('terminal:input', { terminalId, input: 'foreign' });
  other.receive('terminal:destroy', { terminalId });
  assert.deepEqual(fixture.ptys[0].writes, ['echo ok\r']);
  assert.deepEqual(fixture.ptys[0].resizes, [[120, 40]]);
  assert.equal(fixture.terminals.size, 1);
  socket.disconnect();
  assert.equal(fixture.terminals.size, 0);
});

test('PTY failures and asynchronous PM2 spawn errors do not escape socket handlers', () => {
  const fixture = socketFixture();
  const socket = fixture.attach('one');
  let terminalId;
  socket.receive('terminal:create', {}, result => { terminalId = result.terminalId; });
  for (const method of ['write', 'resize', 'kill']) fixture.ptys[0][method] = () => { throw new Error('PTY is closed'); };
  assert.doesNotThrow(() => socket.receive('terminal:input', { terminalId, input: 'x' }));
  assert.doesNotThrow(() => socket.receive('terminal:resize', { terminalId, cols: 80, rows: 24 }));
  assert.doesNotThrow(() => socket.receive('terminal:destroy', { terminalId }));
  socket.receive('pm2:logs:subscribe', { name: 'app' });
  assert.doesNotThrow(() => fixture.children[0].emit('error', Object.assign(new Error('missing'), { code: 'ENOENT' })));
  assert.equal(fixture.pm2LogProcesses.get('one').size, 0);
  assert.ok(socket.emitted.some(item => item.event === 'pm2:logs:error'));
  assert.ok(socket.emitted.some(item => item.event === 'terminal:error'));
});

test('two sockets independently own streams for the same PM2 app', () => {
  const fixture = socketFixture();
  const one = fixture.attach('one');
  const two = fixture.attach('two');
  one.receive('pm2:logs:subscribe', { name: 'app' });
  two.receive('pm2:logs:subscribe', { name: 'app' });
  one.receive('pm2:logs:subscribe', { name: 'app' });
  assert.equal(fixture.children.length, 2);
  fixture.children[0].stdout.emit('data', Buffer.from('one'));
  fixture.children[1].stdout.emit('data', Buffer.from('two'));
  assert.equal(one.emitted.at(-1).value.data, 'one');
  assert.equal(two.emitted.at(-1).value.data, 'two');
  one.disconnect();
  assert.equal(fixture.children[0].killed, true);
  assert.equal(fixture.children[1].killed, undefined);
  fixture.children[1].stderr.emit('data', Buffer.from('still subscribed'));
  assert.equal(two.emitted.at(-1).value.data, 'still subscribed');
  two.receive('pm2:logs:unsubscribe', { name: 'app' });
  assert.equal(fixture.children[1].killed, true);
});

async function temporaryDirectory(t) {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'panel-ops-test-'));
  t.after(async () => {
    assert.equal(path.dirname(directory), os.tmpdir());
    assert.ok(path.basename(directory).startsWith('panel-ops-test-'));
    await fs.promises.rm(directory, { recursive: true, force: true });
  });
  return directory;
}

test('advanced PM2 start preserves literal data, skips boot save and cleans private config', async t => {
  const directory = await temporaryDirectory(t);
  const calls = [];
  let config;
  let configFile;
  const result = await startAdvanced({ script: '/app/entry " file.js', name: 'literal $(name)', env: { VALUE: 'quote " $HOME `id`' }, args: '--name "literal argument"', saveForBoot: false }, {
    tmpdir: directory,
    run: async (binary, args) => {
      calls.push({ binary, args });
      configFile = args[1];
      config = JSON.parse(await fs.promises.readFile(configFile, 'utf8'));
      assert.equal((await fs.promises.stat(configFile)).mode & 0o777, 0o600);
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].binary, 'pm2');
  assert.equal(config.apps[0].name, 'literal $(name)');
  assert.equal(config.apps[0].env.VALUE, 'quote " $HOME `id`');
  assert.equal(result.savedForBoot, false);
  await assert.rejects(fs.promises.stat(configFile), { code: 'ENOENT' });
  assert.deepEqual(await fs.promises.readdir(directory), []);
});

test('a boot-save failure reports a running app separately and invalid options never execute', async t => {
  const directory = await temporaryDirectory(t);
  const calls = [];
  const run = async (binary, args) => {
    calls.push(args);
    if (args[0] === 'save') throw new Error('sensitive command output');
  };
  const result = await startAdvanced({ script: 'index.js', name: 'app', saveForBoot: true }, { run, tmpdir: directory });
  assert.equal(result.success, true);
  assert.equal(result.savedForBoot, false);
  assert.ok(result.saveError);
  assert.ok(!result.saveError.includes('sensitive'));
  assert.equal(calls.length, 2);
  for (const patch of [{ instances: '1; id' }, { env: [] }, { env: { VALUE: 1 } }, { saveForBoot: 'false' }, { watch: true, watch_type: 'only' }]) {
    await assert.rejects(startAdvanced({ script: 'index.js', name: 'app', ...patch }, { run, tmpdir: directory }), error => error.status === 400);
  }
  assert.equal(calls.length, 2);
});

test('Git routes preserve literal messages and reject flags, untrusted paths and invalid PIDs', async t => {
  const directory = await temporaryDirectory(t);
  const harness = indexHarness(directory, { command: () => '' });
  const message = 'quote " slash \\ newline\n$(not-a-shell)';
  assert.equal((await harness.invoke('post', '/api/git/commit', { body: { repo: directory, message } })).statusCode, 200);
  assert.deepEqual(Array.from(harness.commands[0].args), ['commit', '-m', message]);
  const count = harness.commands.length;
  assert.equal((await harness.invoke('post', '/api/git/branch/checkout', { body: { repo: directory, name: '--bad-option' } })).statusCode, 400);
  assert.equal((await harness.invoke('post', '/api/git/commit', { body: { repo: `${directory}-outside`, message } })).statusCode, 403);
  assert.equal((await harness.invoke('post', '/api/processes/kill', { body: { pid: '2; id' } })).statusCode, 400);
  assert.equal(harness.commands.length, count);
  assert.equal(harness.routes.filter(item => item.route === '/api/git/branch/checkout').length, 1);
});

test('auth rejection precedes upload processing and trusted proxies require explicit configuration', async t => {
  const directory = await temporaryDirectory(t);
  const harness = indexHarness(directory);
  assert.equal(harness.settings.get('trust proxy'), false);
  const result = await harness.invoke('post', '/api/files/upload', { headers: { 'x-forwarded-for': 'forged-client' } }, true);
  assert.equal(result.statusCode, 401);
  assert.equal(result.body.code, 'AUTH_REQUIRED');
  assert.equal(harness.boot.multipartCalls, 0);
  assert.equal(harness.boot.backgroundChecks, 0);
  const configured = indexHarness(directory, { env: { TRUSTED_PROXIES: 'loopback,10.0.0.0/8' } });
  assert.deepEqual(Array.from(configured.settings.get('trust proxy')), ['loopback', '10.0.0.0/8']);
});

test('logout and global revocation disconnect owned sockets; access expiry closes an established socket', async t => {
  const directory = await temporaryDirectory(t);
  const harness = indexHarness(directory);
  const one = new Socket('one'); one.user = { family: 'family-fixture', exp: Math.floor(Date.now() / 1000) + 900 };
  const two = new Socket('two'); two.user = { family: 'other', exp: Math.floor(Date.now() / 1000) + 900 };
  harness.io.sockets.sockets.set(one.id, one); harness.io.sockets.sockets.set(two.id, two);
  harness.io.handlers.get('connection')(one);
  await harness.invoke('post', '/api/logout', { headers: { cookie: 'vps_rt=refresh-fixture' } });
  assert.equal(one.disconnected, true);
  assert.equal(two.disconnected, false);
  await harness.invoke('post', '/api/sessions/revoke-all');
  assert.equal(two.disconnected, true);
  const expiring = new Socket('expiring'); expiring.user = { family: 'family-fixture', exp: Math.floor(Date.now() / 1000) + 1 };
  harness.io.handlers.get('connection')(expiring);
  const timer = [...harness.timers.timeouts].find(item => item.active && item.delay <= 1000);
  assert.ok(timer);
  timer.fn();
  assert.equal(expiring.disconnected, true);
});

test('same-family socket reauthentication extends expiry in place and retains a live PTY', async t => {
  const directory = await temporaryDirectory(t);
  const now = Math.floor(Date.now() / 1000);
  const terminal = new EventEmitter();
  terminal.kill = () => { terminal.killed = true; };
  terminal.write = () => {};
  terminal.resize = () => {};
  const jwt = { verify(token) {
    if (token === 'next') return { authenticated: true, family: 'family-fixture', exp: now + 900 };
    if (token === 'other') return { authenticated: true, family: 'foreign', exp: now + 900 };
    throw new Error('Invalid token');
  }, sign() {} };
  const harness = indexHarness(directory, { jwt, pty: { spawn: () => terminal } });
  const socket = new Socket('reauth');
  socket.user = { family: 'family-fixture', exp: now + 1 };
  harness.io.handlers.get('connection')(socket);
  socket.receive('terminal:create', {}, () => {});
  const original = [...harness.timers.timeouts].find(timer => timer.active && timer.delay <= 1000);
  assert.ok(original);
  let response;
  socket.receive('auth:refresh', { token: 'next' }, result => { response = result; });
  assert.equal(response.ok, true);
  assert.equal(original.active, false);
  assert.equal(terminal.killed, undefined);
  assert.equal(socket.disconnected, false);
  assert.equal(socket.user.exp, now + 900);
  const extended = [...harness.timers.timeouts].find(timer => timer.active && timer.delay > 800000);
  assert.ok(extended);
  for (const invalid of [null, 12, [], {}, { token: 'other' }, { token: 'invalid' }]) {
    assert.doesNotThrow(() => socket.receive('auth:refresh', invalid, result => { response = result; }));
    assert.equal(response.ok, false);
    assert.equal(extended.active, true);
  }
  extended.fn();
  assert.equal(socket.disconnected, true);
  assert.equal(terminal.killed, true);
});

module.exports = { Socket };
