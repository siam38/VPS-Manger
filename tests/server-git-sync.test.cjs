const test = require('node:test');
const assert = require('node:assert/strict');
const { createSyncEngine } = require('../server/git-sync.cjs');
const { readSyncStatus } = require('../server/git-sync-status.cjs');
const { memoryFs } = require('./helpers/memory-fs.cjs');
const { indexHarness } = require('./helpers/server-harness.cjs');

function engineFixture({ dirty = '', divergent = false, behind = 0, pushFails = false } = {}) {
  const calls = [];
  const statuses = [];
  const state = { dirty, localCommits: 1 };
  const runGit = (repo, args) => {
    calls.push(args);
    if (args[0] === 'status') return { ok: true, output: state.dirty };
    if (args[0] === 'branch') return { ok: true, output: 'main' };
    if (args[0] === 'diff') return { ok: true, output: state.dirty ? 'file' : '' };
    if (args[0] === 'commit') { state.localCommits++; state.dirty = ''; return { ok: true, output: 'committed' }; }
    if (args[0] === 'rev-list') return { ok: true, output: String(behind) };
    if (args[0] === 'pull') return { ok: !divergent, output: '' };
    if (args[0] === 'push') return { ok: !pushFails, output: '' };
    if (args[0] === 'add' || args[0] === 'fetch') return { ok: true, output: '' };
    throw new Error(`Unexpected Git operation: ${args.join(' ')}`);
  };
  const engine = createSyncEngine({ runGit, report: (repo, status) => statuses.push(status) });
  return { engine, calls, statuses, state };
}

test('a divergent auto-pull pauses sync before staging and preserves local commits', () => {
  const { engine, calls, statuses, state } = engineFixture({ divergent: true, behind: 2 });
  const result = engine.syncRepo('/fixture', { enabled: true, autoPull: true, autoPush: true, autoResolveConflicts: true });
  assert.equal(result, false);
  assert.equal(state.localCommits, 1);
  assert.ok(calls.some(args => args[0] === 'pull' && args.includes('--ff-only')));
  assert.ok(!calls.some(args => ['add', 'commit', 'push', 'reset', 'rebase', 'checkout'].includes(args[0])));
  assert.match(statuses.at(-1).lastError, /manual reconciliation/);
});

test('rejected pushes retain the new local commit and never force or auto-resolve conflicts', () => {
  const { engine, calls, statuses, state } = engineFixture({ dirty: ' M file', divergent: true, pushFails: true });
  const message = 'literal " quote $(id) `whoami`\nmessage';
  const result = engine.autoCommitAndPush('/fixture', { autoPush: true, autoResolveConflicts: true, commitMessage: message });
  assert.equal(result, false);
  assert.equal(state.localCommits, 2);
  assert.deepEqual(calls.find(args => args[0] === 'commit'), ['commit', '-m', message]);
  assert.ok(calls.every(args => !args.some(value => /^--force/.test(value))));
  assert.ok(!calls.some(args => ['reset', 'rebase', 'checkout', 'stash'].includes(args[0])));
  assert.match(statuses.at(-1).lastError, /Local commits and remote history were preserved/);
});

test('pending local commits retry pushing even without new working-tree changes', () => {
  const { engine, calls } = engineFixture();
  assert.equal(engine.autoCommitAndPush('/fixture', { autoPush: true }), true);
  assert.ok(calls.some(args => args[0] === 'push'));
  assert.ok(!calls.some(args => args[0] === 'commit'));
});

test('every Git conflict status pauses sync without staging or committing', () => {
  for (const code of ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']) {
    const { engine, calls, statuses } = engineFixture({ dirty: `${code} file` });
    assert.equal(engine.syncRepo('/fixture', { enabled: true, autoPull: true, autoPush: true }), false);
    assert.equal(calls.length, 1);
    assert.match(statuses.at(-1).lastError, /Unresolved conflicts/);
  }
});

test('sync status redacts stored logs and preserves conflicts using a read-only adapter', () => {
  const calls = [];
  const result = readSyncStatus({ runtime: {
    check() { calls.push('check'); },
    owner() { calls.push('owner'); return { pid: 1234 }; },
    readStatus() { calls.push('status'); return { repos: { '/fixture': { state: 'error', lastError: 'Manual reconciliation required', updatedAt: 10 } } }; },
    readLogs() { calls.push('logs'); return 'https://name:credential@example.test/repo\nlast line'; },
  } });
  assert.deepEqual(calls, ['check', 'owner', 'status', 'logs']);
  assert.equal(result.running, true);
  assert.equal(result.lastError, 'Manual reconciliation required');
  assert.ok(!result.logs.includes('credential'));
  assert.match(result.logs, /last line$/);
});

test('unsafe daemon runtime state reports failure without reading any files or signaling', () => {
  const result = readSyncStatus({ runtime: {
    check() { throw Object.assign(new Error('symlink'), { code: 'UNSAFE_RUNTIME' }); },
    owner() { throw new Error('Must not be called'); },
    readLogs() { throw new Error('Must not be called'); },
    readStatus() { throw new Error('Must not be called'); },
  } });
  assert.equal(result.running, false);
  assert.equal(result.pid, null);
  assert.match(result.lastError, /unsafe/);
});

test('GET sync and GitHub status never start a daemon or SSH connection', async () => {
  let spawns = 0;
  const harness = indexHarness('/tmp', {
    spawn: () => { spawns++; throw new Error('Unexpected spawn'); },
    command: () => '',
    fs: { existsSync: () => false },
  });
  const sync = await harness.invoke('get', '/api/git/sync/status');
  assert.equal(sync.statusCode, 200);
  assert.equal(spawns, 0);
  assert.equal(harness.commands.length, 0);
  const github = await harness.invoke('get', '/api/git/github/status');
  assert.equal(github.statusCode, 200);
  assert.equal(github.body.github.checked, false);
  assert.ok(harness.commands.every(call => call.binary === 'git' && call.args[0] === 'config'));
  assert.equal(spawns, 0);
  assert.equal(harness.boot.backgroundChecks, 0);
});
