const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { generateKeyPair } = require('../server/ssh-keys.cjs');
const { setSmartRestart } = require('../server/pm2-recovery.cjs');
const { createRuntime, inspectLinuxProcess } = require('../server/git-sync-runtime.cjs');
const { readSyncStatus } = require('../server/git-sync-status.cjs');
const { indexHarness } = require('./helpers/server-harness.cjs');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-recovery-test-'));
  t.after(() => {
    assert.equal(path.dirname(directory), os.tmpdir());
    assert.ok(path.basename(directory).startsWith('panel-recovery-test-'));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  return directory;
}
function generate(binary, args) {
  assert.equal(binary, 'ssh-keygen');
  const filename = args[args.indexOf('-f') + 1];
  fs.writeFileSync(filename, 'fixture-private-new', { mode: 0o600 });
  fs.writeFileSync(`${filename}.pub`, 'ssh-ed25519 YWJj fixture@example.test\n', { mode: 0o644 });
}
function oldKeys(home) {
  const directory = path.join(home, '.ssh');
  fs.mkdirSync(directory, { mode: 0o700 });
  fs.writeFileSync(path.join(directory, 'id_ed25519'), 'fixture-private-old', { mode: 0o600 });
  fs.writeFileSync(path.join(directory, 'id_ed25519.pub'), 'fixture-public-old', { mode: 0o644 });
  return directory;
}

test('SSH generation failures and replacement refusal preserve both shared files', t => {
  const home = fixture(t);
  const directory = oldKeys(home);
  assert.throws(() => generateKeyPair({ home, email: 'fixture@example.test' }, { run: generate }), error => error.status === 409);
  assert.throws(() => generateKeyPair({ home, email: 'fixture@example.test', force: true }, { run: () => { throw new Error('failure'); } }), /existing SSH keys were retained/);
  assert.equal(fs.readFileSync(path.join(directory, 'id_ed25519'), 'utf8'), 'fixture-private-old');
  assert.equal(fs.readFileSync(path.join(directory, 'id_ed25519.pub'), 'utf8'), 'fixture-public-old');
  assert.deepEqual(fs.readdirSync(directory).sort(), ['id_ed25519', 'id_ed25519.pub']);
});

test('a public-key installation failure restores the original pair and removes staging', t => {
  const home = fixture(t);
  const directory = oldKeys(home);
  const io = { ...fs, renameSync(source, destination) {
    if (source.endsWith('generated.pub')) throw Object.assign(new Error('install failed'), { code: 'EIO' });
    fs.renameSync(source, destination);
  } };
  assert.throws(() => generateKeyPair({ home, email: 'fixture@example.test', force: true }, { io, run: generate }), error => error.restored === true);
  assert.equal(fs.readFileSync(path.join(directory, 'id_ed25519'), 'utf8'), 'fixture-private-old');
  assert.equal(fs.readFileSync(path.join(directory, 'id_ed25519.pub'), 'utf8'), 'fixture-public-old');
  assert.deepEqual(fs.readdirSync(directory).sort(), ['id_ed25519', 'id_ed25519.pub']);
});

test('late staging cleanup failure rolls back a newly linked private key', t => {
  const home = fixture(t);
  const io = { ...fs, unlinkSync(filename) {
    if (filename.endsWith('/generated')) throw Object.assign(new Error('cleanup failed'), { code: 'EIO' });
    fs.unlinkSync(filename);
  } };
  assert.throws(() => generateKeyPair({ home, email: 'fixture@example.test' }, { io, run: generate }), error => error.restored === true);
  assert.deepEqual(fs.readdirSync(path.join(home, '.ssh')), []);
});

test('a failed key restoration retains the original private key in its private recovery directory', t => {
  const home = fixture(t);
  oldKeys(home);
  const io = { ...fs, renameSync(source, destination) {
    if (source.endsWith('generated.pub') || source.endsWith('original-0')) throw new Error('install or restore failed');
    fs.renameSync(source, destination);
  } };
  let failure;
  try { generateKeyPair({ home, email: 'fixture@example.test', force: true }, { io, run: generate }); } catch (error) { failure = error; }
  assert.equal(failure.restored, false);
  assert.equal(fs.statSync(failure.recoveryDirectory).mode & 0o777, 0o700);
  assert.equal(fs.readFileSync(path.join(failure.recoveryDirectory, 'original-0'), 'utf8'), 'fixture-private-old');
});

test('successful staged key replacement installs the complete pair without deleting another key', t => {
  const home = fixture(t);
  const directory = oldKeys(home);
  fs.writeFileSync(path.join(directory, 'id_rsa'), 'other-shared-key', { mode: 0o600 });
  const result = generateKeyPair({ home, email: 'literal $(email)@example.test', force: true }, { run: generate });
  assert.equal(fs.readFileSync(result.keyPath, 'utf8'), 'fixture-private-new');
  assert.equal(fs.readFileSync(`${result.keyPath}.pub`, 'utf8').trim(), result.publicKey);
  assert.equal(fs.statSync(result.keyPath).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(path.join(directory, 'id_rsa'), 'utf8'), 'other-shared-key');
});

test('key destinations that are symlinks are rejected before generation', t => {
  const home = fixture(t);
  const directory = path.join(home, '.ssh'); fs.mkdirSync(directory, { mode: 0o700 });
  const outside = path.join(home, 'outside'); fs.writeFileSync(outside, 'keep');
  fs.symlinkSync(outside, path.join(directory, 'id_ed25519'));
  let called = false;
  assert.throws(() => generateKeyPair({ home, email: 'fixture@example.test', force: true }, { run: () => { called = true; } }), error => error.status === 409);
  assert.equal(called, false);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'keep');
});

test('disconnect changes panel state without touching borrowed keys or global Git configuration', async t => {
  const home = fixture(t);
  const keys = oldKeys(home);
  const state = new Map();
  const deleted = [];
  const harness = indexHarness(home, { fs: {
    writeFileSync: (filename, value) => state.set(filename, value),
    renameSync: (source, destination) => { state.set(destination, state.get(source)); state.delete(source); },
    unlinkSync: filename => { deleted.push(filename); state.delete(filename); },
  }, command: () => 'fixture' });
  const response = await harness.invoke('post', '/api/git/github/disconnect');
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.sharedIdentityPreserved, true);
  assert.equal(harness.commands.length, 0);
  assert.ok(deleted.every(filename => filename.endsWith('.tmp')));
  assert.equal(fs.readFileSync(path.join(keys, 'id_ed25519'), 'utf8'), 'fixture-private-old');
  const status = await harness.invoke('get', '/api/git/github/status');
  assert.equal(status.body.github.disconnected, true);
  assert.equal(status.body.configured, false);
});

function runtimeFixture(t) {
  const base = fixture(t);
  const directory = path.join(base, 'runtime');
  const script = path.join(base, 'git-sync-daemon.cjs');
  const uid = process.getuid();
  const processes = new Map([[101, { startTime: '111', uid, argv: ['/mock/node', script] }], [102, { startTime: '222', uid, argv: ['/mock/node', script] }]]);
  const make = (pid = 101) => createRuntime({ directory, script, uid, pid, inspectProcess: candidate => processes.get(candidate) || null });
  return { directory, script, uid, processes, make };
}

test('daemon reservation is exclusive and PID reuse or another script cannot be signaled', t => {
  const { directory, processes, make } = runtimeFixture(t);
  const runtime = make();
  const release = runtime.acquire();
  assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(directory, 'daemon.lock')).mode & 0o777, 0o600);
  assert.throws(() => make(102).acquire(), { code: 'DAEMON_LOCKED' });
  const signals = [];
  assert.equal(runtime.signal('SIGUSR1', (...args) => signals.push(args)), true);
  assert.deepEqual(signals, [[101, 'SIGUSR1']]);
  processes.set(101, { ...processes.get(101), startTime: '999' });
  assert.equal(runtime.signal('SIGUSR1', (...args) => signals.push(args)), false);
  processes.set(101, { ...processes.get(101), startTime: '111', argv: ['/mock/node', '/other/server.cjs'] });
  assert.equal(runtime.signal('SIGUSR1', (...args) => signals.push(args)), false);
  assert.equal(signals.length, 1);
  release();
});

test('stale daemon reservation is recoverable while fresh partial reservations are retained', t => {
  const { directory, processes, make } = runtimeFixture(t);
  const first = make(); first.acquire();
  processes.delete(101);
  const filename = path.join(directory, 'daemon.lock');
  assert.throws(() => make(102).acquire(), { code: 'DAEMON_LOCKED' });
  const old = new Date(Date.now() - 60000); fs.utimesSync(filename, old, old);
  const second = make(102); const release = second.acquire();
  assert.equal(second.owner().pid, 102);
  release();
  assert.equal(fs.existsSync(filename), false);
});

test('runtime symlink files and directories cannot overwrite another file', t => {
  const { directory, make } = runtimeFixture(t);
  const runtime = make(); const release = runtime.acquire(); release();
  const protectedFile = path.join(path.dirname(directory), 'protected'); fs.writeFileSync(protectedFile, 'keep');
  for (const name of ['daemon.log', 'status.json', 'daemon.lock']) {
    fs.symlinkSync(protectedFile, path.join(directory, name));
    if (name === 'daemon.log') assert.throws(() => runtime.appendLog('bad'), { code: 'UNSAFE_RUNTIME' });
    if (name === 'status.json') assert.throws(() => runtime.writeStatus({ repos: {} }), { code: 'UNSAFE_RUNTIME' });
    if (name === 'daemon.lock') assert.throws(() => runtime.acquire(), { code: 'UNSAFE_RUNTIME' });
    const resolved = path.resolve(directory, name); assert.equal(path.dirname(resolved), directory); fs.unlinkSync(resolved);
  }
  assert.equal(fs.readFileSync(protectedFile, 'utf8'), 'keep');
  const linkedDirectory = path.join(path.dirname(directory), 'linked-runtime'); fs.symlinkSync(directory, linkedDirectory);
  assert.throws(() => createRuntime({ directory: linkedDirectory }).check(), { code: 'UNSAFE_RUNTIME' });
});

test('status reads bounded private logs without creating runtime state', t => {
  const { directory, make } = runtimeFixture(t);
  const runtime = make();
  assert.equal(readSyncStatus({ runtime }).running, false);
  assert.equal(fs.existsSync(directory), false);
  const release = runtime.acquire();
  runtime.appendLog('line\n'.repeat(40000) + 'https://user:credential@example.test/repo\nlast');
  runtime.writeStatus({ repos: { '/fixture': { lastError: 'Conflict requires review', updatedAt: 1 } } });
  const before = fs.readdirSync(directory);
  const status = readSyncStatus({ runtime });
  assert.equal(status.running, true);
  assert.equal(status.lastError, 'Conflict requires review');
  assert.ok(!status.logs.includes('credential'));
  assert.match(status.logs, /last\n?$/);
  assert.ok(Buffer.byteLength(status.logs) <= 64 * 1024);
  assert.deepEqual(fs.readdirSync(directory), before);
  release();
});

test('Linux process identity parser uses start ticks and command argv with spaced process names', () => {
  const fields = ['S', ...Array.from({ length: 18 }, () => '0'), '12345'];
  const io = { readFileSync: filename => filename.endsWith('/stat') ? `123 (spaced daemon) ${fields.join(' ')}` : '/mock/node\0/fixture/git-sync-daemon.cjs\0', statSync: () => ({ uid: 42 }) };
  assert.deepEqual(inspectLinuxProcess(123, io), { uid: 42, startTime: '12345', argv: ['/mock/node', '/fixture/git-sync-daemon.cjs'] });
});

function pm2App() { return { name: 'app', pm2_env: { pm_exec_path: '/app/main.js', pm_cwd: '/app', exec_mode: 'cluster_mode', instances: 3, args: ['--literal', 'with spaces'], node_args: ['--max-old-space-size=512'], cron_restart: '0 1 * * *', max_memory_restart: '1G', kill_timeout: 4500, watch: ['src'], ignore_watch: ['cache'], env: { VALUE: 'literal $(value)', PANEL_SMART_RESTART: 'false' }, status: 'online' } }; }

test('smart-restart rejects PM2 all, numeric-ID and regex targets before running commands', async () => {
  let calls = 0;
  for (const name of ['all', '123', '/other.*/', '--bad']) {
    await assert.rejects(setSmartRestart({ name, enabled: true }, { run: async () => { calls++; } }), error => error.status === 400);
  }
  assert.equal(calls, 0);
});

test('smart-restart preserves user configuration on success and uses private temporary files', async t => {
  const directory = fixture(t);
  const configs = [];
  const result = await setSmartRestart({ name: 'app', enabled: true }, { tmpdir: directory, run: async (binary, args) => {
    if (args[0] === 'jlist') return { stdout: JSON.stringify([pm2App()]) };
    if (args[0] === 'start') {
      assert.equal(fs.statSync(args[1]).mode & 0o777, 0o600);
      configs.push(JSON.parse(fs.readFileSync(args[1], 'utf8')).apps[0]);
    }
    return { stdout: '' };
  } });
  assert.equal(result.success, true);
  assert.equal(result.savedForBoot, true);
  for (const key of ['args', 'node_args', 'cron_restart', 'max_memory_restart', 'kill_timeout', 'watch', 'ignore_watch']) assert.deepEqual(configs[0][key], pm2App().pm2_env[key]);
  assert.equal(configs[0].env.PANEL_SMART_RESTART, 'true');
  assert.deepEqual(fs.readdirSync(directory), []);
});

test('failed smart-restart replacement restores original settings and reports the failure', async t => {
  const directory = fixture(t);
  let starts = 0;
  let restored;
  const result = await setSmartRestart({ name: 'app', enabled: true }, { tmpdir: directory, run: async (binary, args) => {
    if (args[0] === 'jlist') return { stdout: JSON.stringify([pm2App()]) };
    if (args[0] === 'start') {
      starts++;
      const config = JSON.parse(fs.readFileSync(args[1], 'utf8')).apps[0];
      if (starts === 1) throw new Error('replacement failed');
      restored = config;
    }
    return { stdout: '' };
  } });
  assert.equal(result.success, false);
  assert.equal(result.restored, true);
  assert.equal(restored.env.PANEL_SMART_RESTART, 'false');
  assert.deepEqual(restored.args, pm2App().pm2_env.args);
  assert.deepEqual(fs.readdirSync(directory), []);
});

test('failed restoration retains private original recovery config without reporting success', async t => {
  const directory = fixture(t);
  const result = await setSmartRestart({ name: 'app', enabled: true }, { tmpdir: directory, run: async (binary, args) => {
    if (args[0] === 'jlist') return { stdout: JSON.stringify([pm2App()]) };
    if (args[0] === 'start') throw new Error('unavailable');
    return { stdout: '' };
  } });
  assert.equal(result.success, false);
  assert.equal(result.restored, false);
  assert.equal(fs.statSync(result.recoveryConfig).mode & 0o777, 0o600);
  assert.equal(JSON.parse(fs.readFileSync(result.recoveryConfig)).apps[0].env.VALUE, 'literal $(value)');
});
