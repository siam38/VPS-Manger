const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);

async function preserveAttributes(source, destination) {
  // GNU coreutils copies ACLs with mode and explicitly requires xattr success.
  // Unsupported metadata tools fail before the original file is replaced.
  try {
    await execFileAsync('cp', ['--attributes-only', '--preserve=mode,ownership,xattr', '--', source, destination], { timeout: 10000, maxBuffer: 65536 });
    const describe = async filename => {
      const { stdout } = await execFileAsync('ls', ['-ld', '--color=never', '--quoting-style=escape', '--', filename], { env: { ...process.env, LC_ALL: 'C' }, timeout: 10000, maxBuffer: 65536 });
      if (!/^-[rwxStTs-]{9}[+. ]/.test(stdout)) throw new Error('Unrecognized file metadata');
      return stdout.slice(0, 11);
    };
    // cp can retain an inherited access ACL when the source has no ACL.
    // Reject that replacement rather than publish extra directory-default grants.
    const [sourceMode, destinationMode] = await Promise.all([describe(source), describe(destination)]);
    if (sourceMode !== destinationMode) throw new Error('Replacement permissions differ');
  } catch {
    throw Object.assign(new Error('Could not preserve file metadata. Install GNU coreutils or edit this file using the terminal.'), { status: 409, code: 'FILE_METADATA_UNAVAILABLE' });
  }
}

const MAX_EDITOR_BYTES = 5 * 1024 * 1024;
const revisionOf = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const changedError = () => Object.assign(new Error('File changed on disk. Reload the latest version before saving.'), { status: 409, code: 'FILE_CHANGED' });

/** Serialize panel saves by canonical target; external writers remain independent. */
function createFileRevisionStore({ io = fs.promises, randomId = () => crypto.randomBytes(16).toString('hex'), copyAttributes = preserveAttributes } = {}) {
  const locks = new Map();
  const readBytes = async filename => {
    const handle = await io.open(filename, 'r');
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw Object.assign(new Error('Not a regular file'), { status: 400 });
      if (stat.size > MAX_EDITOR_BYTES) throw Object.assign(new Error('File too large (>5MB)'), { status: 400 });
      // A concurrent writer can grow a file after stat; never read unbounded data.
      const buffer = Buffer.alloc(MAX_EDITOR_BYTES + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      if (offset > MAX_EDITOR_BYTES) throw Object.assign(new Error('File too large (>5MB)'), { status: 400 });
      return { bytes: buffer.subarray(0, offset), stat };
    } finally { await handle.close(); }
  };
  const read = async filename => {
    const { bytes, stat } = await readBytes(filename);
    if (bytes.subarray(0, 512).includes(0)) throw Object.assign(new Error('Binary file'), { status: 400 });
    return { content: bytes.toString('utf8'), size: bytes.length, modified: stat.mtime, revision: revisionOf(bytes) };
  };

  const save = async (filename, content, { createOnly = false, expectedRevision } = {}) => {
    if (expectedRevision !== undefined && (typeof expectedRevision !== 'string' || !/^[a-f0-9]{64}$/.test(expectedRevision))) {
      throw Object.assign(new Error('expectedRevision must be a file revision returned by the editor'), { status: 400 });
    }
    const bytes = Buffer.from(content, 'utf8');
    if (bytes.length > MAX_EDITOR_BYTES) throw Object.assign(new Error('File too large (>5MB)'), { status: 400 });
    // Resolve the final symlink so an ordinary save keeps the link itself intact.
    let target;
    try { target = await io.realpath(filename); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      target = path.join(await io.realpath(path.dirname(filename)), path.basename(filename));
    }
    const previous = locks.get(target) || Promise.resolve();
    let release;
    const lock = new Promise(resolve => { release = resolve; });
    locks.set(target, lock);
    await previous;
    let temporary;
    try {
      let original;
      try { original = await io.stat(target); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (createOnly && original) throw Object.assign(new Error(`File already exists: ${filename}`), { code: 'EEXIST', status: 409 });
      if (original && !original.isFile()) throw Object.assign(new Error('Not a regular file'), { status: 400 });
      // Replacing one hard link would silently detach it from its aliases.
      if (original?.nlink > 1) throw Object.assign(new Error('This file has multiple hard links. Edit it using the terminal to preserve those links.'), { status: 409, code: 'HARD_LINKED_FILE' });
      if (expectedRevision !== undefined && (!original || revisionOf((await readBytes(target)).bytes) !== expectedRevision)) throw changedError();
      temporary = path.join(path.dirname(target), `.vps-manager-save-${randomId()}`);
      const handle = await io.open(temporary, 'wx', 0o600);
      try {
        await handle.writeFile(bytes);
        if (!original) await handle.chmod(0o666 & ~process.umask());
        await handle.sync();
      } finally { await handle.close(); }
      if (original) await copyAttributes(target, temporary);
      // Detect ordinary external changes that happened while preparing the write.
      if (expectedRevision !== undefined) {
        let current;
        try { current = revisionOf((await readBytes(target)).bytes); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (current !== expectedRevision) throw changedError();
      }
      if (createOnly || !original) {
        // link is exclusive; rename would replace a concurrently created file.
        await io.link(temporary, target);
      } else {
        await io.rename(temporary, target);
        temporary = undefined;
      }
      return { size: bytes.length, revision: revisionOf(bytes) };
    } finally {
      if (temporary) { try { await io.unlink(temporary); } catch {} }
      release();
      if (locks.get(target) === lock) locks.delete(target);
    }
  };
  return { read, save };
}

module.exports = { createFileRevisionStore, revisionOf };
