const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { inflateRawSync } = require('node:zlib');
const archiver = require('archiver');

function entriesFromZip(zip) {
  const entries = new Map();
  for (let offset = 0; offset + 46 <= zip.length; offset++) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) continue;
    const method = zip.readUInt16LE(offset + 10);
    const size = zip.readUInt32LE(offset + 20);
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    const localOffset = zip.readUInt32LE(offset + 42);
    const name = zip.subarray(offset + 46, offset + 46 + nameLength).toString();
    assert.equal(zip.readUInt32LE(localOffset), 0x04034b50);
    const dataOffset = localOffset + 30 + zip.readUInt16LE(localOffset + 26) + zip.readUInt16LE(localOffset + 28);
    const payload = zip.subarray(dataOffset, dataOffset + size);
    entries.set(name, method === 8 ? inflateRawSync(payload).toString() : payload.toString());
    offset += 45 + nameLength + extraLength + commentLength;
  }
  return entries;
}

for (const source of ['directory', 'glob']) {
  test(`patched archive dependencies preserve nested names and contents through ${source}`, async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'vps-archive-test-'));
    // mkdtemp returned this exact temporary root; cleanup cannot leave its scope.
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    await fs.mkdir(path.join(directory, 'nested folder'));
    await fs.writeFile(path.join(directory, 'notes with spaces.txt'), 'café and 東京');
    await fs.writeFile(path.join(directory, 'nested folder', '[release] $notes.txt'), 'nested content');
    const archive = archiver('zip', { zlib: { level: 3 } });
    const chunks = [];
    archive.on('data', chunk => chunks.push(chunk));
    const finished = once(archive, 'end');
    if (source === 'directory') archive.directory(directory, false);
    else archive.glob('**/*', { cwd: directory });
    await archive.finalize();
    await finished;
    const entries = entriesFromZip(Buffer.concat(chunks));
    assert.equal(entries.get('notes with spaces.txt'), 'café and 東京');
    assert.equal(entries.get('nested folder/[release] $notes.txt'), 'nested content');
  });
}
