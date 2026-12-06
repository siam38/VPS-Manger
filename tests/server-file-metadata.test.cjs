const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { createFileRevisionStore } = require('../server/file-revisions.cjs');

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'panel-metadata-test-'));
  t.after(async () => {
    assert.equal(path.dirname(directory), os.tmpdir());
    assert.ok(path.basename(directory).startsWith('panel-metadata-test-'));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const filename = path.join(directory, 'file.txt');
  await fs.writeFile(filename, 'original', { mode: 0o640 });
  return { directory, filename };
}

const metadataScript = `
import errno, json, os, struct, sys
mode, directory, filename = sys.argv[1:]
def acl(entries):
    return struct.pack('<I', 2) + b''.join(struct.pack('<HHI', *entry) for entry in entries)
try:
    if mode == 'inherited':
        os.setxattr(directory, 'system.posix_acl_default', acl([(1,7,0xffffffff),(2,4,65534),(4,0,0xffffffff),(16,4,0xffffffff),(32,0,0xffffffff)]))
    elif mode == 'explicit':
        os.setxattr(filename, 'system.posix_acl_access', acl([(1,6,0xffffffff),(2,4,65534),(4,0,0xffffffff),(16,4,0xffffffff),(32,0,0xffffffff)]))
        os.setxattr(filename, 'user.panel-test', b'preserve\\x00metadata')
    result = {key: os.getxattr(filename, key).hex() for key in os.listxattr(filename)}
    print(json.dumps({'attributes': result}))
except OSError as error:
    if error.errno not in (errno.EPERM, errno.EACCES, errno.ENOSYS, errno.ENOTSUP):
        raise
    print(json.dumps({'skip': str(error)}))
`;

function metadata(t, mode, directory, filename) {
  if (process.platform !== 'linux') { t.skip('POSIX ACL fixture requires Linux'); return null; }
  let result;
  try {
    result = JSON.parse(execFileSync('python3', ['-c', metadataScript, mode, directory, filename], { encoding: 'utf8', timeout: 5000 }));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    t.skip('Python 3 is unavailable for the isolated POSIX ACL fixture');
    return null;
  }
  if (result.skip) { t.skip(`Filesystem metadata unavailable: ${result.skip}`); return null; }
  return result.attributes;
}

test('atomic save refuses an inherited ACL grant when the source has no ACL', async t => {
  const { directory, filename } = await fixture(t);
  const attributes = metadata(t, 'inherited', directory, filename);
  if (!attributes) return;
  assert.equal(attributes['system.posix_acl_access'], undefined);
  await assert.rejects(createFileRevisionStore().save(filename, 'replacement'), error => error.status === 409 && error.code === 'FILE_METADATA_UNAVAILABLE');
  assert.equal(await fs.readFile(filename, 'utf8'), 'original');
  assert.deepEqual(metadata(t, 'read', directory, filename), attributes);
  assert.deepEqual(await fs.readdir(directory), ['file.txt']);
});

test('atomic replacement preserves explicit POSIX ACLs and user extended attributes', async t => {
  const { directory, filename } = await fixture(t);
  const before = metadata(t, 'explicit', directory, filename);
  if (!before) return;
  assert.ok(before['system.posix_acl_access']);
  assert.ok(before['user.panel-test']);
  const originalStat = await fs.stat(filename);
  await createFileRevisionStore().save(filename, 'replacement');
  assert.equal(await fs.readFile(filename, 'utf8'), 'replacement');
  assert.deepEqual(metadata(t, 'read', directory, filename), before);
  const current = await fs.stat(filename);
  assert.equal(current.mode, originalStat.mode);
  assert.equal(current.uid, originalStat.uid);
  assert.equal(current.gid, originalStat.gid);
  assert.deepEqual(await fs.readdir(directory), ['file.txt']);
});

test('metadata-copy failure leaves original contents and cleans prepared bytes', async t => {
  const { directory, filename } = await fixture(t);
  const failure = Object.assign(new Error('Metadata tools unavailable'), { status: 409, code: 'FILE_METADATA_UNAVAILABLE' });
  const store = createFileRevisionStore({ copyAttributes: async () => { throw failure; } });
  await assert.rejects(store.save(filename, 'replacement'), error => error === failure);
  assert.equal(await fs.readFile(filename, 'utf8'), 'original');
  assert.deepEqual(await fs.readdir(directory), ['file.txt']);
});
