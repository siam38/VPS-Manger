const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { parsePorcelain } = require('../server/git-worktree.cjs');
const { indexHarness } = require('./helpers/server-harness.cjs');

async function fixture(t) {
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'panel-git-worktree-test-'));
  const repo = path.join(directory, 'repo');
  await fs.promises.mkdir(repo);
  t.after(async () => {
    assert.equal(path.dirname(directory), os.tmpdir());
    assert.ok(path.basename(directory).startsWith('panel-git-worktree-test-'));
    await fs.promises.rm(directory, { recursive: true, force: true });
  });
  const env = {
    HOME: directory, PATH: process.env.PATH, LANG: 'C.UTF-8',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0',
  };
  const run = args => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] });
  run(['init', '--quiet', '--template=', '.']);
  const put = (name, content) => fs.promises.writeFile(path.join(repo, name), content);
  const commit = () => {
    run(['add', '-A']);
    run(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'commit.gpgSign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '-m', 'Fixture']);
  };
  const harness = indexHarness(directory, {
    platform: { gitEnv: () => env },
    command: (binary, args, options) => {
      assert.equal(binary, 'git');
      assert.equal(options.cwd, repo);
      const command = args[0] === '--literal-pathspecs' ? args[1] : args[0];
      assert.ok(['status', 'rev-list', 'diff', 'add', 'checkout'].includes(command));
      return run(args);
    },
  });
  const invoke = (method, route, values) => harness.invoke(method, route,
    method === 'get' ? { query: { repo, ...values } } : { body: { repo, ...values } });
  return { repo, run, put, commit, harness, invoke };
}

function nulNames(output) { return output.split('\0').filter(Boolean); }

test('NUL porcelain parses rename/copy records without altering arrow, quoted or control-character filenames', () => {
  assert.deepEqual(parsePorcelain(' M report -> notes.txt\0R  new -> name.txt\0old "name.txt\0?? tabs\tand\nlines\\".txt \0C  copied.txt\0source.txt\0'), [
    { status: 'M', file: 'report -> notes.txt' },
    { status: 'R', file: 'new -> name.txt' },
    { status: '??', file: 'tabs\tand\nlines\\".txt ' },
    { status: 'C', file: 'copied.txt' },
  ]);
  assert.deepEqual(parsePorcelain(''), []);
  for (const raw of [' M unterminated', 'R  new\0', 'R  new\0\0', '?? \0', 'bad record\0']) {
    assert.throws(() => parsePorcelain(raw), /Invalid Git status output/);
  }
});

test('status route preserves exact local filenames and rename destinations in the existing API shape', async t => {
  const { repo, run, put, commit, invoke, harness } = await fixture(t);
  const names = ['report -> notes.txt', 'notes.txt', '"quoted".txt', 'back\\slash.txt', 'tabs\tand\nlines.txt', ' leading and trailing ', 'unicode-雪.txt'];
  for (const name of [...names, 'original -> name.txt']) await put(name, `base ${name}\n`);
  commit();
  for (const name of names) await put(name, `modified ${name}\n`);
  const renamed = 'renamed\nwith -> arrow.txt';
  await fs.promises.rename(path.join(repo, 'original -> name.txt'), path.join(repo, renamed));
  run(['add', '-A']);
  await put('untracked -> "quoted".txt', 'untracked\n');
  const response = await invoke('get', '/api/git/status');
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body.files.map(file => file.file).sort(), [...names, renamed, 'untracked -> "quoted".txt'].sort());
  assert.deepEqual(response.body.files.find(file => file.file === renamed), { status: 'R', file: renamed });
  assert.ok(response.body.files.every(file => Object.keys(file).sort().join(',') === 'file,status'));
  assert.deepEqual(Array.from(harness.commands[0].args), ['status', '--porcelain=v1', '-z']);
});

test('per-file diff, stage and discard leave matching neighboring filenames untouched', async t => {
  const { repo, run, put, commit, invoke } = await fixture(t);
  const names = ['[ab].txt', 'a.txt', 'b.txt', ':(glob)*.txt', '*literal.txt', 'otherliteral.txt'];
  for (const name of names) await put(name, `base ${name}\n`);
  commit();
  for (const name of names) await put(name, `modified ${name}\n`);
  const diff = await invoke('get', '/api/git/diff', { file: '[ab].txt' });
  assert.equal(diff.statusCode, 200);
  assert.ok(diff.body.diff.includes('+modified [ab].txt'));
  assert.ok(!diff.body.diff.includes('+modified a.txt'));
  assert.ok(!diff.body.diff.includes('+modified b.txt'));
  const staged = await invoke('post', '/api/git/stage', { files: ['[ab].txt', ':(glob)*.txt', '*literal.txt'] });
  assert.equal(staged.statusCode, 200);
  assert.deepEqual(nulNames(run(['diff', '--cached', '--name-only', '-z'])).sort(), ['[ab].txt', ':(glob)*.txt', '*literal.txt'].sort());
  for (const name of ['[ab].txt', ':(glob)*.txt', '*literal.txt']) await put(name, `second edit ${name}\n`);
  for (const name of ['[ab].txt', ':(glob)*.txt', '*literal.txt']) {
    assert.equal((await invoke('post', '/api/git/discard', { file: name })).statusCode, 200);
    assert.equal(await fs.promises.readFile(path.join(repo, name), 'utf8'), `modified ${name}\n`);
  }
  for (const name of ['a.txt', 'b.txt', 'otherliteral.txt']) {
    assert.equal(await fs.promises.readFile(path.join(repo, name), 'utf8'), `modified ${name}\n`);
  }
});

test('discarding the reported arrow filename restores only that file', async t => {
  const { repo, put, commit, invoke } = await fixture(t);
  for (const name of ['report -> notes.txt', 'notes.txt']) await put(name, `base ${name}\n`);
  commit();
  for (const name of ['report -> notes.txt', 'notes.txt']) await put(name, `modified ${name}\n`);
  const status = await invoke('get', '/api/git/status');
  const selected = status.body.files.find(file => file.file === 'report -> notes.txt');
  assert.ok(selected);
  assert.equal((await invoke('post', '/api/git/discard', { file: selected.file })).statusCode, 200);
  assert.equal(await fs.promises.readFile(path.join(repo, 'report -> notes.txt'), 'utf8'), 'base report -> notes.txt\n');
  assert.equal(await fs.promises.readFile(path.join(repo, 'notes.txt'), 'utf8'), 'modified notes.txt\n');
});
