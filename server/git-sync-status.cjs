const { createRuntime } = require('./git-sync-runtime.cjs');

const runtime = createRuntime();

function readSyncStatus({ runtime: storage = runtime } = {}) {
  let pid = null;
  let repos = {};
  let logs = '';
  let runtimeError = null;
  try {
    storage.check();
    pid = storage.owner()?.pid || null;
    const status = storage.readStatus();
    if (status?.repos && typeof status.repos === 'object' && !Array.isArray(status.repos)) repos = status.repos;
    try { logs = storage.readLogs(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  } catch (error) {
    if (error.code !== 'ENOENT') runtimeError = 'Git sync runtime state is unavailable or unsafe';
  }
  const errors = Object.values(repos).filter(value => value && typeof value.lastError === 'string').sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  logs = logs.split('\n').slice(-50).join('\n').replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/g, '$1[redacted]@');
  return { running: pid !== null, pid, logs, repos, lastError: runtimeError || errors[0]?.lastError || null };
}

function signalSyncDaemon() { return runtime.signal('SIGUSR1'); }

module.exports = { readSyncStatus, signalSyncDaemon };
