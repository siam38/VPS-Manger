const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const { createFileRevisionStore, revisionOf } = require('../server/file-revisions.cjs');
const { indexHarness } = require('./helpers/server-harness.cjs');

async function fixture(t) {
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'panel-revisions-test-'));
  t.after(async () => {
    assert.equal(path.dirname(directory), os.tmpdir());
    assert.ok(path.basename(directory).startsWith('panel-revisions-test-'));
    await fsp.rm(directory, { recursive: true, force: true });
  });
  const filename = path.join(directory, 'file.txt');
  await fsp.writeFile(filename, 'original', { mode: 0o640 });
  return { directory, filename };
}

test('editor reads a content revision and rejects intervening changes without touching disk', async t => {
  const { filename, directory } = await fixture(t);
  const store = createFileRevisionStore();
  const loaded = await store.read(filename);
  assert.equal(loaded.revision, revisionOf(Buffer.from('original')));
  await fsp.writeFile(filename, 'external writer');
  await assert.rejects(store.save(filename, 'stale draft', { expectedRevision: loaded.revision }), error => error.status === 409 && error.code === 'FILE_CHANGED');
  assert.equal(await fsp.readFile(filename, 'utf8'), 'external writer');
  assert.deepEqual(await fsp.readdir(directory), ['file.txt']);
});

test('parallel saves sharing a revision cannot overwrite one another', async t => {
  const { filename } = await fixture(t);
  const store = createFileRevisionStore();
  const { revision } = await store.read(filename);
  const results = await Promise.allSettled([
    store.save(filename, 'first tab', { expectedRevision: revision }),
    store.save(filename, 'second tab', { expectedRevision: revision }),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected' && result.reason.code === 'FILE_CHANGED').length, 1);
  assert.ok(['first tab', 'second tab'].includes(await fsp.readFile(filename, 'utf8')));
});

test('failed temporary write retains the original bytes and removes its private temporary file', async t => {
  const { filename, directory } = await fixture(t);
  const io = { ...fsp, async open(target, ...args) {
    const handle = await fsp.open(target, ...args);
    if (!path.basename(target).startsWith('.vps-manager-save-')) return handle;
    return {
      async writeFile() { await handle.writeFile('partial'); throw Object.assign(new Error('Disk full'), { code: 'ENOSPC' }); },
      close: () => handle.close(),
    };
  } };
  await assert.rejects(createFileRevisionStore({ io }).save(filename, 'replacement'), { code: 'ENOSPC' });
  assert.equal(await fsp.readFile(filename, 'utf8'), 'original');
  assert.deepEqual(await fsp.readdir(directory), ['file.txt']);
});

test('external change during preparation conflicts; a later explicit reload revision can save', async t => {
  const { filename, directory } = await fixture(t);
  const { revision } = await createFileRevisionStore().read(filename);
  let replaced = false;
  const io = { ...fsp, async open(target, ...args) {
    if (path.basename(target).startsWith('.vps-manager-save-') && !replaced) {
      replaced = true;
      await fsp.writeFile(filename, 'new external version');
    }
    return fsp.open(target, ...args);
  } };
  const store = createFileRevisionStore({ io });
  await assert.rejects(store.save(filename, 'old draft', { expectedRevision: revision }), { code: 'FILE_CHANGED' });
  const latest = await store.read(filename);
  const saved = await store.save(filename, 'reviewed replacement', { expectedRevision: latest.revision });
  assert.equal(saved.revision, revisionOf(Buffer.from('reviewed replacement')));
  assert.equal(await fsp.readFile(filename, 'utf8'), 'reviewed replacement');
  assert.deepEqual(await fsp.readdir(directory), ['file.txt']);
});

test('atomic save preserves Unix permissions, owner, and the final symbolic link', async t => {
  const { filename, directory } = await fixture(t);
  const alias = path.join(directory, 'alias.txt');
  await fsp.symlink('file.txt', alias);
  const before = await fsp.stat(filename);
  const store = createFileRevisionStore();
  const loaded = await store.read(alias);
  await store.save(alias, 'replacement', { expectedRevision: loaded.revision });
  const after = await fsp.stat(filename);
  assert.equal(after.mode & 0o777, before.mode & 0o777);
  assert.equal(after.uid, before.uid);
  assert.equal(after.gid, before.gid);
  assert.equal(await fsp.readlink(alias), 'file.txt');
  assert.equal(await fsp.readFile(filename, 'utf8'), 'replacement');
});

test('create-only stays exclusive and hard-linked files fail explicitly without splitting aliases', async t => {
  const { filename, directory } = await fixture(t);
  const store = createFileRevisionStore();
  await assert.rejects(store.save(filename, 'overwrite', { createOnly: true }), { code: 'EEXIST' });
  const alias = path.join(directory, 'hard-link');
  await fsp.link(filename, alias);
  await assert.rejects(store.save(filename, 'replacement'), { code: 'HARD_LINKED_FILE' });
  assert.equal(await fsp.readFile(alias, 'utf8'), 'original');
  const newFile = path.join(directory, 'new.txt');
  await store.save(newFile, 'new', { createOnly: true });
  assert.equal(await fsp.readFile(newFile, 'utf8'), 'new');
  assert.equal((await fsp.stat(newFile)).mode & 0o777, 0o666 & ~process.umask());
});

test('invalid revisions and binary, directory or oversized editor reads are rejected', async t => {
  const { filename, directory } = await fixture(t);
  const store = createFileRevisionStore();
  await assert.rejects(store.save(filename, 'no change', { expectedRevision: 'invalid' }), error => error.status === 400);
  await assert.rejects(store.read(directory), /Not a regular file/);
  await fsp.writeFile(filename, Buffer.from([1, 0, 2]));
  await assert.rejects(store.read(filename), /Binary file/);
  await fsp.truncate(filename, 5 * 1024 * 1024 + 1);
  await assert.rejects(store.read(filename), /File too large/);
});

test('editor read stays bounded when a file grows after its initial stat', async t => {
  const { filename } = await fixture(t);
  const limit = 5 * 1024 * 1024;
  let closed = false;
  let requested = 0;
  const io = { ...fsp, async open(target, ...args) {
    const handle = await fsp.open(target, ...args);
    return {
      async stat() {
        const before = await handle.stat();
        await fsp.truncate(filename, limit + 1);
        return before;
      },
      read(buffer, offset, length, position) {
        requested += length;
        assert.ok(buffer.length <= limit + 1);
        return handle.read(buffer, offset, length, position);
      },
      async close() { closed = true; await handle.close(); },
    };
  } };
  await assert.rejects(createFileRevisionStore({ io }).read(filename), /File too large/);
  assert.ok(closed);
  assert.ok(requested <= limit + 1);
});

test('content/save API exposes revision,409 conflict code and a new revision after success', async t => {
  const { filename, directory } = await fixture(t);
  const harness = indexHarness(directory);
  const loaded = await harness.invoke('get', '/api/files/content', { query: { path: filename } });
  assert.equal(loaded.statusCode, 200);
  assert.match(loaded.body.revision, /^[a-f0-9]{64}$/);
  await fsp.writeFile(filename, 'external');
  const stale = await harness.invoke('post', '/api/files/save', { body: { path: filename, content: 'stale', expectedRevision: loaded.body.revision } });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.body.code, 'FILE_CHANGED');
  assert.equal(await fsp.readFile(filename, 'utf8'), 'external');
  const current = await harness.invoke('get', '/api/files/content', { query: { path: filename } });
  const saved = await harness.invoke('post', '/api/files/save', { body: { path: filename, content: 'reviewed', expectedRevision: current.body.revision } });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.body.revision, revisionOf(Buffer.from('reviewed')));
});
