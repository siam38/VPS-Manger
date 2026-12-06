const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const { createPathValidator, copyPath, movePath, fileErrorStatus } = require('../server/filesystem.cjs');
const { indexHarness } = require('./helpers/server-harness.cjs');

async function fixture(t) {
  const directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'panel-fs-test-'));
  t.after(async () => {
    assert.equal(path.dirname(directory), os.tmpdir());
    assert.ok(path.basename(directory).startsWith('panel-fs-test-'));
    await fsp.rm(directory, { recursive: true, force: true });
  });
  const root = path.join(directory, 'root');
  await fsp.mkdir(root);
  return { directory, root };
}

test('path validator rejects traversal, prefix siblings, malformed values and symlink escapes', async t => {
  const { directory, root } = await fixture(t);
  const outside = path.join(directory, 'root-other');
  await fsp.mkdir(outside);
  await fsp.writeFile(path.join(outside, 'private'), 'outside');
  await fsp.symlink(outside, path.join(root, 'escape'));
  await fsp.symlink(path.join(outside, 'missing'), path.join(root, 'dangling'));
  const validate = createPathValidator([root]);
  for (const invalid of [null, {}, [], 42, '', 'relative', '/tmp\0x', 'x'.repeat(5000), outside, path.join(root, '..', 'root-other/private'), path.join(root, 'escape/private'), path.join(root, 'escape/new/child'), path.join(root, 'dangling/new')]) {
    assert.equal(validate(invalid), null, `Rejected ${String(invalid).slice(0, 100)}`);
  }
  assert.equal(validate(root), root);
  assert.equal(validate(path.join(root, 'new/deep/file')), path.join(root, 'new/deep/file'));
});

test('valid symlinks keep lexical deletion semantics and allowed roots may be symlinks', async t => {
  const { directory, root } = await fixture(t);
  const file = path.join(root, 'file');
  const link = path.join(root, 'link');
  await fsp.writeFile(file, 'keep');
  await fsp.symlink('file', link);
  const validate = createPathValidator([root]);
  assert.equal(validate(link), link);
  await fsp.unlink(validate(link));
  assert.equal(await fsp.readFile(file, 'utf8'), 'keep');
  const alias = path.join(directory, 'allowed-alias');
  await fsp.symlink(root, alias);
  assert.equal(createPathValidator([alias])(path.join(alias, 'new/file')), path.join(alias, 'new/file'));
});

test('native folder copy preserves names and symlinks without merging an existing destination', async t => {
  const { root } = await fixture(t);
  const source = path.join(root, 'source ; $(no-command)');
  const destination = path.join(root, 'copied folder');
  await fsp.mkdir(source);
  await fsp.writeFile(path.join(source, 'quoted " file'), 'payload');
  await fsp.symlink('quoted " file', path.join(source, 'relative-link'));
  await copyPath(source, destination);
  assert.equal(await fsp.readFile(path.join(destination, 'quoted " file'), 'utf8'), 'payload');
  assert.equal(await fsp.readlink(path.join(destination, 'relative-link')), 'quoted " file');
  await assert.rejects(copyPath(source, destination), error => fileErrorStatus(error) === 409);
  assert.equal(await fsp.readFile(path.join(destination, 'quoted " file'), 'utf8'), 'payload');
});

test('directory EXDEV move copies natively then removes source only after success', async t => {
  const { root } = await fixture(t);
  const source = path.join(root, 'source');
  const destination = path.join(root, 'moved');
  await fsp.mkdir(source);
  await fsp.writeFile(path.join(source, 'file'), 'preserved');
  let copies = 0;
  const io = { ...fsp, rename: async () => { throw Object.assign(new Error('different device'), { code: 'EXDEV' }); }, cp: async (...args) => { copies++; await fsp.cp(...args); } };
  await movePath(source, destination, io);
  assert.equal(copies, 1);
  assert.equal(await fsp.readFile(path.join(destination, 'file'), 'utf8'), 'preserved');
  await assert.rejects(fsp.lstat(source), { code: 'ENOENT' });
});

test('failed EXDEV copy retains directory source; existing destinations always conflict', async t => {
  const { root } = await fixture(t);
  const source = path.join(root, 'source');
  const destination = path.join(root, 'failed');
  await fsp.mkdir(source);
  await fsp.writeFile(path.join(source, 'file'), 'retained');
  const io = { ...fsp, rename: async () => { throw Object.assign(new Error('cross device'), { code: 'EXDEV' }); }, cp: async () => { throw Object.assign(new Error('copy failed'), { code: 'ENOSPC' }); } };
  await assert.rejects(movePath(source, destination, io), { code: 'ENOSPC' });
  assert.equal(await fsp.readFile(path.join(source, 'file'), 'utf8'), 'retained');
  await fsp.mkdir(destination);
  await fsp.writeFile(path.join(destination, 'existing'), 'keep');
  await assert.rejects(movePath(source, destination, io), error => fileErrorStatus(error) === 409);
  assert.equal(await fsp.readFile(path.join(destination, 'existing'), 'utf8'), 'keep');
  await assert.rejects(movePath(source, path.join(source, 'child')), { code: 'EINVAL' });
});

test('file and symlink EXDEV moves are exclusive and preserve source on copy failure', async t => {
  const { root } = await fixture(t);
  const io = { ...fsp, link: async () => { throw Object.assign(new Error('cross device'), { code: 'EXDEV' }); } };
  const source = path.join(root, 'source file');
  const destination = path.join(root, 'destination');
  await fsp.writeFile(source, 'data');
  await movePath(source, destination, io);
  assert.equal(await fsp.readFile(destination, 'utf8'), 'data');
  const link = path.join(root, 'link');
  await fsp.symlink('destination', link);
  await movePath(link, path.join(root, 'moved-link'), io);
  assert.equal(await fsp.readlink(path.join(root, 'moved-link')), 'destination');
  await fsp.writeFile(source, 'source survives');
  await assert.rejects(movePath(source, destination, io), { code: 'EEXIST' });
  await assert.rejects(movePath(source, path.join(root, 'failed'), { ...io, cp: async () => { throw Object.assign(new Error('copy failed'), { code: 'EIO' }); } }), { code: 'EIO' });
  assert.equal(await fsp.readFile(source, 'utf8'), 'source survives');
});

test('save createOnly rejects collisions while ordinary editor save still overwrites', async t => {
  const { root } = await fixture(t);
  const harness = indexHarness(root);
  const filename = path.join(root, 'file');
  let result = await harness.invoke('post', '/api/files/save', { body: { path: filename, content: 'first', createOnly: true } });
  assert.equal(result.statusCode, 200);
  result = await harness.invoke('post', '/api/files/save', { body: { path: filename, content: 'clobber', createOnly: true } });
  assert.equal(result.statusCode, 409);
  assert.equal(await fsp.readFile(filename, 'utf8'), 'first');
  result = await harness.invoke('post', '/api/files/save', { body: { path: filename, content: 'edited' } });
  assert.equal(result.statusCode, 200);
  assert.equal(await fsp.readFile(filename, 'utf8'), 'edited');
  const mkdir = await harness.invoke('post', '/api/files/mkdir', { body: { path: root, name: '../escape' } });
  assert.equal(mkdir.statusCode, 400);
});

test('rename/copy conflicts return409; invalid uploads and batch collisions clean every temp file', async t => {
  const { directory, root } = await fixture(t);
  const harness = indexHarness(root);
  const source = path.join(root, 'source');
  const target = path.join(root, 'target');
  await fsp.writeFile(source, 'source');
  await fsp.writeFile(target, 'target');
  assert.equal((await harness.invoke('post', '/api/files/rename', { body: { oldPath: source, newPath: target } })).statusCode, 409);
  assert.equal((await harness.invoke('post', '/api/files/copy', { body: { sourcePath: source, destPath: target } })).statusCode, 409);
  for (const [destination, names, code] of [[path.join(directory, 'outside'), ['new'], 403], [root, ['target'], 409], [root, ['duplicate', 'duplicate'], 409]]) {
    const files = [];
    for (const [index, originalname] of names.entries()) {
      const filename = path.join(directory, `upload-${index}`);
      await fsp.writeFile(filename, 'upload');
      files.push({ path: filename, originalname });
    }
    const response = await harness.invoke('post', '/api/files/upload', { body: { path: destination }, files });
    assert.equal(response.statusCode, code);
    for (const file of files) await assert.rejects(fsp.lstat(file.path), { code: 'ENOENT' });
  }
  assert.equal(await fsp.readFile(target, 'utf8'), 'target');
  assert.equal(await fsp.readFile(source, 'utf8'), 'source');
});
