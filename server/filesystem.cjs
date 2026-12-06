const fs = require('fs');
const path = require('path');

const MAX_PATH_LENGTH = 4096;

function isWithin(base, target) {
  const relative = path.relative(base, target);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
}

// Only walk ancestors of this path; never scan the filesystem for a new target.
function canonicalPath(target) {
  const missing = [];
  let current = target;
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...missing.reverse());
    } catch (error) {
      if (error.code !== 'ENOENT') return null;
      try {
        // A dangling symlink is not a missing destination directory.
        fs.lstatSync(current);
        return null;
      } catch (statError) {
        if (statError.code !== 'ENOENT') return null;
      }
      const parent = path.dirname(current);
      if (parent === current) return null;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

function createPathValidator(allowedBases) {
  const roots = allowedBases.flatMap(base => {
    try {
      const lexical = path.resolve(base);
      return [{ lexical, canonical: fs.realpathSync(lexical) }];
    } catch { return []; }
  });

  return requestedPath => {
    if (typeof requestedPath !== 'string' || !requestedPath || requestedPath.length > MAX_PATH_LENGTH || requestedPath.includes('\0') || !path.isAbsolute(requestedPath)) return null;
    const resolved = path.resolve(requestedPath);
    if (!roots.some(base => isWithin(base.lexical, resolved))) return null;
    const canonical = canonicalPath(resolved);
    if (!canonical || !roots.some(base => isWithin(base.canonical, canonical))) return null;
    // Preserve link semantics for rename/delete. Returning the realpath here
    // would delete a symlink's target instead of the symlink itself.
    return resolved;
  };
}

function conflictError(destination) {
  return Object.assign(new Error(`Destination already exists: ${destination}`), { code: 'EEXIST', status: 409 });
}

async function ensureDestinationAvailable(destination, io = fs.promises) {
  try {
    await io.lstat(destination);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw conflictError(destination);
}

const COPY_OPTIONS = { recursive: true, dereference: false, verbatimSymlinks: true, force: false, errorOnExist: true };

async function copyPath(source, destination, io = fs.promises) {
  await ensureDestinationAvailable(destination, io);
  await io.cp(source, destination, COPY_OPTIONS);
}

async function movePath(source, destination, io = fs.promises) {
  await ensureDestinationAvailable(destination, io);
  const sourceStat = await io.lstat(source);
  if (!sourceStat.isDirectory()) {
    // link() creates an exclusive destination and does not follow symlinks.
    // Unlike rename(), it cannot silently replace a file created concurrently.
    try {
      await io.link(source, destination);
    } catch (error) {
      if (!['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) throw error;
      await copyPath(source, destination, io);
    }
    await io.unlink(source);
    return;
  }

  if (isWithin(source, destination)) {
    throw Object.assign(new Error('Cannot move a directory into itself'), { code: 'EINVAL' });
  }
  // Reserve an empty directory exclusively. rename() may replace this empty
  // reservation, but cannot replace a populated directory created by a race.
  await io.mkdir(destination, { mode: sourceStat.mode });
  try {
    try {
      await io.rename(source, destination);
      return;
    } catch (error) {
      if (error.code !== 'EXDEV') throw error;
    }
    // cp's errorOnExist also rejects the reserved root. Copy its children
    // exclusively instead, retaining the reservation and every collision guard.
    for (const entry of await io.readdir(source)) {
      await io.cp(path.join(source, entry), path.join(destination, entry), COPY_OPTIONS);
    }
    await io.rm(source, { recursive: true, force: false });
  } catch (error) {
    // Only remove an empty reservation on failure. A partial copy stays visible
    // for recovery; the source is retained if copying did not complete.
    try { await io.rmdir(destination); } catch {}
    throw error;
  }
}

function fileErrorStatus(error) {
  if (error.status) return error.status;
  if (['EEXIST', 'ENOTEMPTY', 'ERR_FS_CP_EEXIST'].includes(error.code)) return 409;
  if (error.code === 'ENOENT') return 404;
  if (['EACCES', 'EPERM'].includes(error.code)) return 403;
  if (['EINVAL', 'ENOTDIR', 'EISDIR', 'ERR_FS_CP_EINVAL'].includes(error.code)) return 400;
  return 500;
}

function isEntryName(name) {
  return typeof name === 'string' && name.length > 0 && name !== '.' && name !== '..' && !/[\\/\0]/.test(name);
}

module.exports = { createPathValidator, isWithin, copyPath, movePath, ensureDestinationAvailable, fileErrorStatus, isEntryName };
