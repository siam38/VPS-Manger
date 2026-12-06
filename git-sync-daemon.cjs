#!/usr/bin/env node

/** Watch configured repositories and preserve both histories on divergence. */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { createSyncEngine } = require('./server/git-sync.cjs');
const runtime = require('./server/git-sync-runtime.cjs').createRuntime();

const CONFIG_PATH = path.join(__dirname, 'git-sync-config.json');
let config = { repos: {} };
const watchers = new Map();
const intervals = new Map();
const pendingPush = new Map();
const repoStatus = Object.create(null);

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}`;
  console.log(line);
  try { runtime.appendLog(line); } catch {}
}

function report(repo, status) {
  repoStatus[repo] = status;
  try { runtime.writeStatus({ repos: repoStatus }); } catch {}
}

function runGit(cwd, args) {
  try {
    const output = execFileSync('git', args, {
      cwd, encoding: 'utf8', timeout: 60000,
      env: require('./server/platform.cjs').gitEnv(), stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, output: output.replace(/\s+$/, '') };
  } catch {
    // Git's stderr can contain credential-bearing remote URLs.
    return { ok: false, output: '' };
  }
}

const engine = createSyncEngine({
  runGit, report, log,
  restartApp: name => execFileSync('pm2', ['restart', '--', name], { timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] }),
});

function loadConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    config = parsed && parsed.repos && typeof parsed.repos === 'object' && !Array.isArray(parsed.repos) ? parsed : { repos: {} };
  } catch { config = { repos: {} }; }
}

function stopRepo(repo) {
  const watcher = watchers.get(repo);
  if (watcher) { try { watcher.close(); } catch {} }
  watchers.delete(repo);
  if (intervals.has(repo)) clearInterval(intervals.get(repo));
  intervals.delete(repo);
  if (pendingPush.has(repo)) clearTimeout(pendingPush.get(repo));
  pendingPush.delete(repo);
}

function sync(repo, settings) {
  try { engine.syncRepo(repo, settings); }
  catch { report(repo, { state: 'error', lastError: 'Auto-sync failed; inspect the repository before retrying', updatedAt: Date.now() }); }
}

function setupWatcher(repo, settings) {
  stopRepo(repo);
  if (!settings || !settings.enabled) {
    report(repo, { state: 'disabled', lastError: null, updatedAt: Date.now() });
    return;
  }
  try {
    if (!fs.statSync(repo).isDirectory()) throw new Error('Not a directory');
  } catch {
    report(repo, { state: 'error', lastError: 'Repository directory is unavailable', updatedAt: Date.now() });
    return;
  }
  const seconds = Number(settings.intervalSeconds);
  const intervalSeconds = Number.isFinite(seconds) ? Math.max(5, Math.min(3600, seconds)) : 30;
  log(`[${repo}] Auto-sync enabled (${intervalSeconds}s)`);
  try {
    const watcher = fs.watch(repo, { recursive: true }, (event, filename) => {
      const parts = String(filename || '').split(/[\\/]/);
      if (!filename || parts.includes('.git') || parts.includes('node_modules')) return;
      if (pendingPush.has(repo)) clearTimeout(pendingPush.get(repo));
      pendingPush.set(repo, setTimeout(() => {
        pendingPush.delete(repo);
        sync(repo, settings);
      }, 5000));
    });
    watcher.on('error', () => report(repo, { state: 'error', lastError: 'File watcher failed; periodic sync remains enabled', updatedAt: Date.now() }));
    watchers.set(repo, watcher);
  } catch {
    log(`[${repo}] File watcher unavailable; using periodic checks`);
  }
  intervals.set(repo, setInterval(() => sync(repo, settings), intervalSeconds * 1000));
  sync(repo, settings);
}

function reloadAll() {
  loadConfig();
  for (const repo of new Set([...watchers.keys(), ...intervals.keys(), ...pendingPush.keys()])) stopRepo(repo);
  for (const repo of Object.keys(repoStatus)) if (!Object.hasOwn(config.repos, repo)) delete repoStatus[repo];
  for (const [repo, settings] of Object.entries(config.repos)) setupWatcher(repo, settings);
}

function main() {
  let release;
  try { release = runtime.acquire(); }
  catch (error) { console.error(error.code === 'DAEMON_LOCKED' ? 'Git sync daemon is already running or starting' : 'Git sync runtime is unavailable or unsafe'); return false; }
  log('Git Auto-Sync Daemon starting...');
  process.on('SIGUSR1', reloadAll);
  const stop = () => {
    for (const repo of new Set([...watchers.keys(), ...intervals.keys(), ...pendingPush.keys()])) stopRepo(repo);
    release();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  process.on('exit', release);
  reloadAll();
  // Keep an explicitly launched daemon available for config reload signals.
  setInterval(() => {}, 60000);
  log(`Git Auto-Sync Daemon running (PID: ${process.pid})`);
}

if (require.main === module) main();
module.exports = { runGit, reloadAll };
