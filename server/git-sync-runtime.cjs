const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function unsafe(message = 'Unsafe Git sync runtime state') { return Object.assign(new Error(message), { code: 'UNSAFE_RUNTIME' }); }
function busy() { return Object.assign(new Error('Git sync daemon is already running or starting'), { code: 'DAEMON_LOCKED' }); }
const validPid = value => Number.isSafeInteger(value) && value > 0 && value <= 2147483647;

function inspectLinuxProcess(pid, io = fs) {
  if (!validPid(pid)) return null;
  try {
    const stat = io.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/);
    const startTime = fields[19]; // stat field22; process names may contain spaces.
    if (!/^\d+$/.test(startTime) || fields[0] === 'Z') return null;
    return { startTime, uid: io.statSync(`/proc/${pid}`).uid, argv: io.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean) };
  } catch { return null; }
}

function createRuntime({ directory = path.join(__dirname, '.git-sync-runtime'), script = path.resolve(__dirname, '..', 'git-sync-daemon.cjs'), io = fs, uid = typeof process.getuid === 'function' ? process.getuid() : 0, pid = process.pid, inspectProcess = candidate => inspectLinuxProcess(candidate, io), now = Date.now } = {}) {
  directory = path.resolve(directory);
  script = path.resolve(script);
  const lockName = 'daemon.lock';
  const constants = fs.constants;
  const target = name => {
    if (!/^[a-z0-9.-]+$/.test(name) || name === '.' || name === '..') throw unsafe();
    const filename = path.join(directory, name);
    if (path.dirname(filename) !== directory) throw unsafe();
    return filename;
  };
  function checkDirectory(create = false) {
    if (create) { try { io.mkdirSync(directory, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; } }
    const stat = io.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid || (stat.mode & 0o077)) throw unsafe('Git sync runtime directory must be owned by the panel user with mode0700');
  }
  function checkFile(stat) {
    if (!stat.isFile() || stat.isSymbolicLink?.() || stat.nlink !== 1 || stat.uid !== uid || (stat.mode & 0o077)) throw unsafe();
  }
  function existing(name) {
    try { const stat = io.lstatSync(target(name)); checkFile(stat); return stat; }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  function open(name, flags) {
    checkDirectory();
    existing(name);
    const fd = io.openSync(target(name), flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
    try { checkFile(io.fstatSync(fd)); return fd; }
    catch (error) { io.closeSync(fd); throw error; }
  }
  function read(name, limit, tail = false) {
    let fd;
    try {
      fd = open(name, constants.O_RDONLY);
      const size = io.fstatSync(fd).size;
      if (!tail && size > limit) throw unsafe('Git sync runtime file exceeds its size limit');
      const length = Math.min(size, limit);
      const buffer = Buffer.alloc(length);
      const count = io.readSync(fd, buffer, 0, length, tail ? Math.max(0, size - length) : 0);
      return buffer.subarray(0, count).toString('utf8');
    } finally { if (fd !== undefined) io.closeSync(fd); }
  }
  function json(name) { try { return JSON.parse(read(name, 256 * 1024)); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } }
  function remove(name) {
    checkDirectory();
    if (existing(name)) io.unlinkSync(target(name));
  }
  function writeExclusive(name, value) {
    const fd = open(name, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL);
    try { io.writeFileSync(fd, JSON.stringify(value)); }
    finally { io.closeSync(fd); }
  }
  function writeJson(name, value) {
    checkDirectory(true);
    existing(name);
    const temporary = `state-${crypto.randomBytes(12).toString('hex')}.tmp`;
    try {
      writeExclusive(temporary, value);
      existing(name);
      io.renameSync(target(temporary), target(name));
    } finally { try { remove(temporary); } catch {} }
  }
  function validIdentity(record) {
    return record && validPid(record.pid) && record.uid === uid && record.script === script && typeof record.startTime === 'string' && /^\d+$/.test(record.startTime) && typeof record.token === 'string' && /^[a-f0-9]{48}$/.test(record.token);
  }
  function matches(record) {
    if (!validIdentity(record)) return false;
    const actual = inspectProcess(record.pid);
    return !!actual && actual.uid === uid && actual.startTime === record.startTime && Array.isArray(actual.argv) && actual.argv.slice(1).includes(script);
  }
  function owner() {
    try { const record = json(lockName); return matches(record) ? record : null; }
    catch { return null; }
  }
  function acquire() {
    checkDirectory(true);
    const actual = inspectProcess(pid);
    if (!actual || actual.uid !== uid || !Array.isArray(actual.argv) || !actual.argv.slice(1).includes(script) || !/^\d+$/.test(actual.startTime)) throw unsafe('Cannot verify the Git sync daemon process identity');
    const record = { pid, uid, startTime: actual.startTime, script, token: crypto.randomBytes(24).toString('hex') };
    try { writeExclusive(lockName, record); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      // A fresh reservation may not yet have written its JSON. Never steal it.
      if (owner() || now() - existing(lockName).mtimeMs < 30000) throw busy();
      try { writeExclusive('reclaim.lock', record); } catch (error) { if (error.code === 'EEXIST') throw busy(); throw error; }
      try {
        // Only the exclusive reclaimer can remove stale reservations. A racing
        // normal acquisition can win creation, but its fresh lock is retained.
        if (owner() || now() - existing(lockName).mtimeMs < 30000) throw busy();
        remove(lockName);
        try { writeExclusive(lockName, record); } catch (error) { if (error.code === 'EEXIST') throw busy(); throw error; }
      } finally { remove('reclaim.lock'); }
    }
    return () => {
      try {
        const current = json(lockName);
        if (current?.token === record.token && current.pid === pid && current.startTime === record.startTime) remove(lockName);
      } catch {}
    };
  }
  function signal(signal = 'SIGUSR1', kill = process.kill.bind(process)) {
    const record = owner();
    if (!record || !matches(record)) return false;
    try { kill(record.pid, signal); return true; } catch { return false; }
  }
  function appendLog(line) {
    checkDirectory(true);
    const fd = open('daemon.log', constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT);
    try { io.writeFileSync(fd, line + '\n'); } finally { io.closeSync(fd); }
    const stat = existing('daemon.log');
    if (stat.size > 128 * 1024) {
      const content = read('daemon.log', 64 * 1024, true);
      const truncateFd = open('daemon.log', constants.O_WRONLY | constants.O_TRUNC);
      try { io.writeFileSync(truncateFd, content); } finally { io.closeSync(truncateFd); }
    }
  }
  return {
    directory, script, acquire, owner, signal,
    check: () => checkDirectory(),
    readStatus: () => json('status.json'),
    writeStatus: status => writeJson('status.json', status),
    readLogs: () => read('daemon.log', 64 * 1024, true),
    appendLog,
  };
}

module.exports = { createRuntime, inspectLinuxProcess };
