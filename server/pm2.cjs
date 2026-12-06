const fs = require('fs');
const path = require('path');
const os = require('os');

function invalid(message) { return Object.assign(new Error(message), { status: 400 }); }
function stringList(value, label) {
  if (value === undefined || value === '') return [];
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',').map(item => item.trim()).filter(Boolean) : null;
  if (!list || list.length > 100 || list.some(item => typeof item !== 'string' || !item || item.length > 4096 || item.includes('\0'))) throw invalid(`Invalid ${label}`);
  return list;
}

async function startAdvanced(options, { run, io = fs.promises, tmpdir = os.tmpdir() }) {
  const { script, name, cwd, exec_mode, instances, watch, watch_type, ignore_watch, watch_only,
    max_memory_restart, env, cron_restart, args, node_args, interpreter, autorestart, saveForBoot = true } = options;
  for (const [key, value] of Object.entries({ script, name })) {
    if (typeof value !== 'string' || !value.trim() || value.length > 4096 || value.includes('\0')) throw invalid(`${key} required`);
  }
  if (name.length > 200 || name.startsWith('-') || /[\r\n]/.test(name)) throw invalid('Invalid app name');
  for (const [key, value] of Object.entries({ cwd, max_memory_restart, cron_restart, args, node_args, interpreter })) {
    if (value !== undefined && (typeof value !== 'string' || value.length > 65536 || value.includes('\0'))) throw invalid(`Invalid ${key}`);
  }
  if (typeof saveForBoot !== 'boolean') throw invalid('saveForBoot must be a boolean');
  for (const [key, value] of Object.entries({ watch, autorestart })) if (value !== undefined && typeof value !== 'boolean') throw invalid(`${key} must be a boolean`);
  if (exec_mode !== undefined && !['fork', 'cluster'].includes(exec_mode)) throw invalid('Invalid execution mode');
  const count = instances === 'max' || instances === undefined || instances === '' ? 'max' : Number(instances);
  if (count !== 'max' && (!Number.isInteger(count) || count < 1 || count > 128)) throw invalid('instances must be 1-128 or max');
  if (env !== undefined && (!env || typeof env !== 'object' || Array.isArray(env) || Object.keys(env).length > 100 || Object.entries(env).some(([key, value]) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== 'string' || value.length > 8192 || value.includes('\0')))) throw invalid('Invalid environment variables');
  const defaultIgnore = ['node_modules', '.git', '*.db', '*.db-journal', '*.db-wal', '*.sqlite', '*.sqlite3', '*.log', 'logs'];
  const only = stringList(watch_only, 'watch paths');
  const ignored = stringList(ignore_watch, 'ignore patterns');
  if (watch && watch_type === 'only' && !only.length) throw invalid('At least one watch path is required');
  const ecosystem = { apps: [{
    name, script, cwd: cwd || undefined,
    exec_mode: exec_mode === 'cluster' ? 'cluster' : 'fork',
    instances: exec_mode === 'cluster' ? count : 1,
    watch: watch ? watch_type === 'only' ? only : true : false,
    ignore_watch: watch && watch_type !== 'only' ? [...new Set([...defaultIgnore, ...ignored])] : undefined,
    max_memory_restart: max_memory_restart || undefined,
    cron_restart: cron_restart || undefined,
    node_args: node_args || undefined,
    interpreter: interpreter || 'node',
    autorestart: autorestart !== false,
    args: args || undefined,
    env: env && Object.keys(env).length ? env : undefined,
  }] };
  // Names and environment values are JSON data, never interpolated shell text.
  const directory = await io.mkdtemp(path.join(tmpdir, 'panel-pm2-'));
  const filename = path.join(directory, 'ecosystem.json');
  try {
    await io.writeFile(filename, JSON.stringify(ecosystem), { mode: 0o600 });
    await run('pm2', ['start', filename]);
  } finally {
    try { await io.unlink(filename); } catch {}
    try { await io.rmdir(directory); } catch {}
  }
  let savedForBoot = false;
  let saveError;
  if (saveForBoot) {
    try { await run('pm2', ['save']); savedForBoot = true; }
    catch { saveError = 'The app started, but the PM2 process list could not be saved'; }
  }
  return { success: true, message: `Started ${name}`, savedForBoot, ...(saveError ? { saveError } : {}) };
}

module.exports = { startAdvanced };
