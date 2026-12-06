import path from 'node:path';
import { createHash } from 'node:crypto';

export const FIXTURE_PASSWORD = 'audit-preview';
export const FIXTURE_HOME = '/home/preview';
export const FIXTURE_VERSION = '4.0.2';
export const FIXTURE_PUBLIC_KEY = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFixturePreviewOnlyNotARealPublicKey preview@example.test';
const MiB = 1024 * 1024;
const GiB = MiB * 1024;
const MAX_NODES = 2000;
const MAX_FILE_SIZE = 5 * MiB;

export class FixtureError extends Error {
  constructor(message, status = 400, code) { super(message); this.status = status; if (code) this.code = code; }
}

export function fixturePath(value = FIXTURE_HOME) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.length > 1024 || value.includes('\0')) {
    throw new FixtureError('An absolute fixture path is required.');
  }
  const result = path.posix.normalize(value);
  if (!['/home', '/var/www', '/opt', '/srv', '/tmp'].some(base => result === base || result.startsWith(`${base}/`))) {
    throw new FixtureError('This path is outside the in-memory fixture filesystem.', 403);
  }
  return result;
}

function text(value, label, max = 256) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\0\r\n]/.test(value)) {
    throw new FixtureError(`${label} is required (up to ${max} characters).`);
  }
  return value.trim();
}

function requireNode(state, value, directory = false) {
  const name = fixturePath(value);
  const node = state.files.get(name);
  if (!node) throw new FixtureError('Fixture path does not exist.', 404);
  if (directory && !node.isDirectory) throw new FixtureError('Fixture path is not a folder.');
  return { name, node };
}

function parentExists(state, name) { requireNode(state, path.posix.dirname(name), true); }

function put(state, name, content = null, mime = 'text/plain; charset=utf-8') {
  if (state.files.size >= MAX_NODES && !state.files.has(name)) throw new FixtureError('Fixture entry limit reached.', 413);
  const data = content === null ? null : Buffer.isBuffer(content) ? Buffer.from(content) : Buffer.from(String(content));
  if (data && data.length > MAX_FILE_SIZE) throw new FixtureError('Fixture files are limited to 5 MiB.', 413);
  const node = { isDirectory: content === null, data, mime, modified: new Date().toISOString(), permissions: content === null ? '755' : '644' };
  state.files.set(name, node);
  return node;
}

function addDirectory(state, name) {
  if (state.files.has(name)) return;
  const parent = path.posix.dirname(name);
  if (parent !== '/' && parent !== name) addDirectory(state, parent);
  put(state, name);
}

function addFile(state, name, content, mime) {
  addDirectory(state, path.posix.dirname(name));
  put(state, name, content, mime);
}

export function listFixtureFiles(state, target, hidden = false) {
  const { name } = requireNode(state, target, true);
  const items = [...state.files.entries()]
    .filter(([key]) => key !== name && path.posix.dirname(key) === name && (hidden || !path.posix.basename(key).startsWith('.')))
    .map(([key, node]) => ({ name: path.posix.basename(key), path: key, isDirectory: node.isDirectory, size: node.data?.length ?? 0, modified: node.modified, permissions: node.permissions }))
    .sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name));
  return { path: name, items };
}

function fileRevision(data) { return createHash('sha256').update(data).digest('hex'); }

export function saveFixtureFile(state, target, content, mime, createOnly = false, expectedRevision) {
  const name = fixturePath(target);
  if (typeof createOnly !== 'boolean') throw new FixtureError('createOnly must be a boolean.');
  if (expectedRevision !== undefined && (typeof expectedRevision !== 'string' || !/^[a-f0-9]{64}$/.test(expectedRevision))) throw new FixtureError('expectedRevision must be a SHA256 revision.');
  parentExists(state, name);
  const existing = state.files.get(name);
  if (createOnly && existing) throw new FixtureError(`File already exists: ${name}`, 409);
  if (existing?.isDirectory) throw new FixtureError('Cannot replace a fixture folder with a file.');
  if (expectedRevision !== undefined && (!existing || fileRevision(existing.data) !== expectedRevision)) throw new FixtureError('File changed on disk. Reload the latest version before saving.', 409, 'FILE_CHANGED');
  if (typeof content !== 'string' && !Buffer.isBuffer(content)) throw new FixtureError('File content must be text or bytes.');
  const node = put(state, name, content, mime || existing?.mime);
  const restarted = state.apps.filter(a => a.env_vars.PANEL_SMART_RESTART === 'true' && name.startsWith(`${a.pm_cwd}/`)).map(a => {
    a.restart_time += 1; a.pm_uptime = Date.now(); return a.name;
  });
  return { success: true, fixture: true, size: node.data.length, revision: fileRevision(node.data), restarted: restarted.length ? restarted : undefined };
}

export function moveFixturePath(state, source, destination, copy = false) {
  const { name: from } = requireNode(state, source);
  const to = fixturePath(destination);
  if (from === to) return { success: true, fixture: true };
  if (to.startsWith(`${from}/`)) throw new FixtureError('Cannot move or copy a folder into itself.');
  if (state.files.has(to)) throw new FixtureError('A fixture entry already exists at the destination.', 409);
  parentExists(state, to);
  const entries = [...state.files.entries()].filter(([key]) => key === from || key.startsWith(`${from}/`));
  if (copy && state.files.size + entries.length > MAX_NODES) throw new FixtureError('Fixture entry limit reached.', 413);
  for (const [key, node] of entries) {
    state.files.set(to + key.slice(from.length), { ...node, data: node.data && Buffer.from(node.data), modified: new Date().toISOString() });
    if (!copy) state.files.delete(key);
  }
  return { success: true, fixture: true };
}

export function removeFixturePath(state, target) {
  const { name } = requireNode(state, target);
  if (['/home', FIXTURE_HOME, '/var/www', '/opt', '/srv', '/tmp'].includes(name)) throw new FixtureError('Fixture roots cannot be deleted.', 403);
  for (const key of state.files.keys()) if (key === name || key.startsWith(`${name}/`)) state.files.delete(key);
  return { success: true, fixture: true };
}

function makeApp(name, id, status, cwd, script, now, cluster = false) {
  return {
    name, pm_id: id, status, monit: { cpu: status === 'online' ? 2.4 + id : 0, memory: status === 'online' ? (64 + id * 18) * MiB : 0 },
    exec_mode: cluster ? 'cluster_mode' : 'fork_mode', instances: cluster ? 2 : 1,
    pm_exec_path: `${cwd}/${script}`, pm_cwd: cwd,
    pm_out_log_path: `${FIXTURE_HOME}/.pm2/logs/${name}-out.log`, pm_err_log_path: `${FIXTURE_HOME}/.pm2/logs/${name}-error.log`,
    created_at: now - 10 * 86400000, restart_time: id === 0 ? 2 : 0, pm_uptime: now - (id + 1) * 3700000,
    node_version: '22.14.0 (fixture)', versioning: null, watch: false, autorestart: true,
    max_memory_restart: 256 * MiB, cron_restart: '', args: [], node_args: [], interpreter: 'node',
    env_vars: { NODE_ENV: 'preview', PORT: String(3000 + id), FIXTURE: 'true', PANEL_SMART_RESTART: id === 0 ? 'true' : 'false' },
  };
}

function makeRepo(repoPath, branch, names, tag, now, index) {
  return {
    path: repoPath, branch, branches: [...names], remote: `git@github.com:fixture-preview/${path.posix.basename(repoPath)}.git`,
    files: index === 0 ? [{ status: 'M', file: 'src/server.js' }, { status: '??', file: 'docs/Release notes.md' }] : [{ status: 'M', file: 'worker.py' }],
    ahead: index === 0 ? 1 : 0, behind: index === 0 ? 0 : 2,
    tags: [{ name: tag, message: `${path.posix.basename(repoPath)} fixture release` }], stashes: [],
    commits: Array.from({ length: 6 }, (_, i) => ({
      hash: `${index + 1}${String(6543210 - i).padStart(7, '0')}`.padEnd(40, 'a'),
      message: i === 0 ? `feat: ${index === 0 ? 'add preview health endpoint' : 'process queued reports'}` : ['docs: describe fixture deployment', 'fix: preserve filenames with spaces', 'chore: refresh preview dependencies', 'test: cover fixture requests', 'feat: initialize fixture project'][i - 1],
      author: 'Preview Maintainer', time: `${i + 1} hour${i ? 's' : ''} ago`, date: new Date(now - (i + 1) * 3600000).toISOString(),
    })),
  };
}

export function createFixtureState() {
  const now = Date.now();
  const state = {
    files: new Map(), apps: [], repos: new Map(), syncConfigs: {}, terminals: new Map(),
    nextAppId: 3, nextTerminalId: 1, nextCommitId: 1,
    controls: { mode: 'normal', latencyMs: 0, repoDelays: {} },
    github: { configured: false, gitUser: { name: 'Preview Maintainer', email: 'preview@example.test' }, sshKey: { exists: true, type: 'ed25519', publicKey: FIXTURE_PUBLIC_KEY }, github: { connected: false, username: null, checked: false, disconnected: false } },
    boot: { init: 'systemd', pid1: 'systemd (fixture)', inContainer: false, pm2Home: `${FIXTURE_HOME}/.pm2`, pm2HomeSource: 'fixture', pm2HomeMismatch: false, expectedPm2Home: `${FIXTURE_HOME}/.pm2`, daemonAtBoot: true, method: 'systemd', dumpExists: true, dumpSavedAt: new Date(now - 3600000).toISOString(), savedApps: ['preview-api', 'preview-worker'], warnings: [], canConfigure: true },
    processes: [
      { user: 'preview', pid: 4101, cpu: 8.4, memory: 2.8, command: 'node /home/preview/projects/atlas-api/src/server.js [fixture]' },
      { user: 'preview', pid: 4102, cpu: 2.1, memory: 1.4, command: 'python /home/preview/projects/harbor-worker/worker.py [fixture]' },
      { user: 'preview', pid: 4103, cpu: 0.4, memory: 0.8, command: 'PM2 fixture daemon: no real process' },
      { user: 'preview', pid: 4104, cpu: 0.0, memory: 0.1, command: 'fixture log collector --path "Release notes.md"' },
      { user: 'root', pid: 4105, cpu: 0.0, memory: 0.2, command: 'fixture init (synthetic process)' },
    ],
    updateConfig: { enabled: true, channel: 'stable', checkIntervalHours: 6, autoInstall: false, autoInstallWindow: null, snoozedUntil: null, skippedVersion: null },
    updateStatus: { running: false, ok: null, step: null, message: 'Fixture preview: no update has run.', log: [] },
  };
  for (const dir of ['/home', FIXTURE_HOME, `${FIXTURE_HOME}/projects`, `${FIXTURE_HOME}/Documents/Nested folder`, `${FIXTURE_HOME}/Downloads`, `${FIXTURE_HOME}/empty folder`, '/var/www', '/opt', '/srv', '/tmp']) addDirectory(state, dir);
  addFile(state, `${FIXTURE_HOME}/README — fixture preview.md`, '# VPS Manager fixture preview\n\nAll data in this server is synthetic and lives only in memory.\n\nHostname: preview-node\nLogin password: audit-preview\n\nTry creating, editing, renaming and deleting files. No host file is accessed.\n');
  addFile(state, `${FIXTURE_HOME}/notes with spaces.txt`, 'Fixture notes\n\nThis file tests spaces in names, copy, rename and editing.\nUnicode: café, 東京, 🚀\n');
  addFile(state, `${FIXTURE_HOME}/.env.example`, 'FIXTURE=true\nHOSTNAME=preview-node\nPORT=3000\n');
  addFile(state, `${FIXTURE_HOME}/Documents/Nested folder/Release notes.md`, '# Fixture release notes\n\n- Navigation works on desktop and mobile.\n- Files with spaces preserve their names.\n- Every mutation stays in memory.\n');
  addFile(state, `${FIXTURE_HOME}/Documents/settings.json`, JSON.stringify({ fixture: true, hostname: 'preview-node', retry: { attempts: 3, delayMs: 250 } }, null, 2), 'application/json');
  addFile(state, `${FIXTURE_HOME}/Documents/status.csv`, 'service,status,fixture\npreview-api,online,true\npreview-worker,stopped,true\n', 'text/csv');
  addFile(state, `${FIXTURE_HOME}/Documents/preview.html`, '<!doctype html><title>Fixture document</title><h1>Fixture preview</h1><p>Synthetic in-memory document.</p>', 'text/html');
  addFile(state, `${FIXTURE_HOME}/Documents/preview image.png`, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'), 'image/png');
  addFile(state, `${FIXTURE_HOME}/Documents/preview document.pdf`, createFixturePdf(), 'application/pdf');
  addFile(state, `${FIXTURE_HOME}/Downloads/archive sample.bin`, Buffer.from([0, 1, 2, 3, 255]), 'application/octet-stream');
  addFile(state, `${FIXTURE_HOME}/.openclaw/workspace/AGENTS.md`, '# Fixture workspace\n\nThis document is synthetic preview data, not instructions for this application.\n');
  addFile(state, `${FIXTURE_HOME}/.openclaw/workspace/project notes.md`, '# Preview workspace\n\nAll workspace files are held in memory.\n');
  const atlas = `${FIXTURE_HOME}/projects/atlas-api`;
  const harbor = `${FIXTURE_HOME}/projects/harbor-worker`;
  addFile(state, `${atlas}/src/server.js`, 'export function health() {\n  return { status: "ok", fixture: true, hostname: "preview-node" };\n}\n');
  addFile(state, `${atlas}/package.json`, JSON.stringify({ name: 'atlas-api-fixture', private: true, scripts: { start: 'node src/server.js' } }, null, 2), 'application/json');
  addFile(state, `${atlas}/ecosystem.config.cjs`, 'module.exports = { apps: [{ name: "preview-api", script: "src/server.js" }] };\n');
  addFile(state, `${atlas}/docs/Release notes.md`, '# Atlas fixture release\n\nSynthetic API project used for browser regression checks.\n');
  addFile(state, `${harbor}/worker.py`, 'def fixture_report():\n    return {"fixture": True, "queued": 12}\n');
  addFile(state, `${harbor}/README.md`, '# Harbor worker fixture\n\nThis repository has independent branches, tags and history.\n');
  state.repos.set(atlas, makeRepo(atlas, 'main', ['main', 'feature/health-check', 'release/atlas'], 'v1.4.0-atlas', now, 0));
  state.repos.set(harbor, makeRepo(harbor, 'develop', ['develop', 'feature/report-queue', 'release/harbor'], 'v0.8.0-harbor', now, 1));
  state.apps = [makeApp('preview-api', 0, 'online', atlas, 'src/server.js', now, true), makeApp('preview-worker', 1, 'stopped', harbor, 'worker.py', now), makeApp('preview-scheduler', 2, 'online', atlas, 'src/server.js', now)];
  state.syncConfigs[atlas] = { enabled: false, intervalSeconds: 30, autoPush: true, autoPull: true, autoResolveConflicts: false, commitMessage: 'auto-sync: {timestamp}', pm2App: 'preview-api' };
  state.syncConfigs[harbor] = { enabled: true, intervalSeconds: 60, autoPush: false, autoPull: true, autoResolveConflicts: false, commitMessage: 'worker-sync: {timestamp}', pm2App: 'preview-worker' };
  return state;
}

function createFixturePdf() {
  const stream = 'BT /F1 20 Tf 48 760 Td (Fixture preview document) Tj 0 -30 Td /F1 12 Tf (Synthetic in-memory data for preview-node.) Tj ET';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

export function fixturePlatform() {
  return {
    fixture: true, user: { name: 'preview', uid: 1000, home: FIXTURE_HOME }, isRoot: false, sudoUser: null,
    users: [{ name: 'preview', uid: 1000, home: FIXTURE_HOME }],
    ssh: { home: FIXTURE_HOME, keyPath: `${FIXTURE_HOME}/.ssh/id_ed25519`, keyType: 'ed25519', exists: true },
    init: { kind: 'systemd', pid1: 'systemd (fixture)', inContainer: false, systemdUsable: true, hasCron: true },
    pm2: { home: `${FIXTURE_HOME}/.pm2`, homeSource: 'fixture', expectedHome: `${FIXTURE_HOME}/.pm2`, homeMismatch: false, dumpFile: `${FIXTURE_HOME}/.pm2/dump.pm2` },
    allowedBases: [FIXTURE_HOME, '/home', '/var/www', '/opt', '/srv', '/tmp'], defaultPath: FIXTURE_HOME,
    platform: { os: 'linux', release: '6.8.0-fixture', distro: 'Ubuntu 24.04 (fixture)', arch: 'x64' },
  };
}

export function fixtureStats(frame = 0) {
  const cpu = +(22 + Math.sin(frame / 3) * 7).toFixed(1);
  const percentage = +(42 + Math.sin(frame / 7) * 2).toFixed(1);
  const total = 8 * GiB;
  const used = Math.round(total * percentage / 100);
  return { fixture: true, cpu, memory: { total, used, free: total - used, percentage }, disk: { total: 120 * GiB, used: 38 * GiB, available: 82 * GiB, percentage: 31.7 }, network: { rx: 920000000 + frame * 128000, tx: 250000000 + frame * 32000 }, loadAvg: [0.48, 0.39, 0.31], timestamp: Date.now() };
}

export function fixtureSystemInfo() {
  const stats = fixtureStats();
  return { ...stats, hostname: 'preview-node', platform: 'linux (fixture)', arch: 'x64', uptime: 259200, cpuCount: 4, cpuModel: 'Preview virtual CPU (fixture)', ip: '192.0.2.24', release: '6.8.0-fixture' };
}

export function fixtureAppList(state) {
  if (state.controls.mode === 'empty') return [];
  return state.apps.map(a => ({ name: a.name, pm_id: a.pm_id, monit: { ...a.monit }, pm2_env: { status: a.status, restart_time: a.restart_time, pm_uptime: a.pm_uptime, exec_mode: a.exec_mode, instances: a.instances, pm_exec_path: a.pm_exec_path, pm_cwd: a.pm_cwd, exec_interpreter: a.interpreter, autorestart: a.autorestart } }));
}

export function fixtureUpdateCheck(state) {
  const available = state.controls.mode === 'update';
  const offline = state.controls.mode === 'offline';
  const skipped = state.updateConfig.skippedVersion === '4.0.3';
  const snoozed = state.updateConfig.snoozedUntil > Date.now();
  const commit = { hash: 'fa12345', fullHash: 'fa12345'.padEnd(40, '0'), type: 'fix', scope: 'preview', subject: 'Synthetic fixture release for update UI testing', author: 'Preview Maintainer', date: new Date().toISOString(), url: 'https://example.test/fixture/commit/fa12345' };
  return { fixture: true, checkedAt: Date.now(), currentVersion: FIXTURE_VERSION, latestVersion: available ? '4.0.3' : FIXTURE_VERSION, latestTag: available ? 'v4.0.3' : `v${FIXTURE_VERSION}`, updateAvailable: available, releaseUrl: available ? 'https://example.test/fixture/releases/4.0.3' : null, releaseName: available ? 'Fixture preview release' : null, releaseNotes: available ? 'Synthetic release used for browser regression testing.' : null, publishedAt: available ? new Date().toISOString() : null, prerelease: false, commits: available ? [commit] : [], groups: available ? [{ type: 'fix', label: 'Fixes', commits: [commit] }] : [], commitCount: available ? 1 : 0, truncated: false, reachable: !offline, source: 'releases', reason: offline ? 'offline' : available ? null : 'up-to-date', notify: { notify: available && state.updateConfig.enabled && !skipped && !snoozed, reason: 'fixture' }, config: structuredClone(state.updateConfig) };
}

function getRepo(state, name) {
  const repo = state.repos.get(fixturePath(name));
  if (!repo) throw new FixtureError('Fixture repository not found.', 404);
  return repo;
}

export function handleFixtureRequest(state, method, endpoint, query = {}, body = {}) {
  const success = (extra = {}) => ({ success: true, fixture: true, ...extra });
  if (method === 'GET') {
    switch (endpoint) {
      case '/system/platform': return fixturePlatform();
      case '/system/info': return fixtureSystemInfo();
      case '/system/stats': return fixtureStats();
      case '/files/list': return state.controls.mode === 'empty' ? { path: fixturePath(query.path), items: [] } : listFixtureFiles(state, query.path, query.hidden === 'true');
      case '/files/content': { const { node } = requireNode(state, query.path); if (node.isDirectory) throw new FixtureError('Choose a fixture file.'); return { content: node.data.toString('utf8'), size: node.data.length, revision: fileRevision(node.data), fixture: true }; }
      case '/files/openclaw': return { dirs: [{ path: `${FIXTURE_HOME}/.openclaw`, workspace: `${FIXTURE_HOME}/.openclaw/workspace`, markers: ['AGENTS.md'], entries: 2, stub: false }], fixture: true };
      case '/processes/list': return state.controls.mode === 'empty' ? [] : structuredClone(state.processes);
      case '/pm2/list': return fixtureAppList(state);
      case '/pm2/boot-status': return structuredClone(state.boot);
      case '/pm2/browse-dirs': { const data = listFixtureFiles(state, query.path, false); return { path: data.path, parent: path.posix.dirname(data.path), dirs: data.items.filter(i => i.isDirectory), projectFiles: data.items.filter(i => !i.isDirectory).map(i => ({ name: i.name, path: i.path, type: i.name === 'package.json' ? 'package' : i.name.includes('ecosystem') ? 'ecosystem' : 'script' })) }; }
      case '/git/github/status': return structuredClone(state.github);
      case '/git/github/public-key': return { publicKey: state.github.sshKey.publicKey, fixture: true };
      case '/git/repos': return { repos: state.controls.mode === 'empty' ? [] : [...state.repos.values()].map(r => ({ path: r.path, branch: r.branch, remote: r.remote })) };
      case '/git/sync/config': return { repos: structuredClone(state.syncConfigs), fixture: true };
      case '/git/sync/status': return { running: Object.values(state.syncConfigs).some(c => c.enabled), pid: null, logs: '[fixture] Sync configuration is simulated in memory.\n[fixture] No git commands or background daemon are running.' };
      case '/update/check': return fixtureUpdateCheck(state);
      case '/update/config': return structuredClone(state.updateConfig);
      case '/update/status': return structuredClone(state.updateStatus);
      case '/version': return { version: FIXTURE_VERSION, fixture: true };
    }
    if (endpoint.startsWith('/pm2/app-detail/')) {
      const name = decodeURIComponent(endpoint.slice('/pm2/app-detail/'.length));
      const app = state.apps.find(a => a.name === name);
      if (!app) throw new FixtureError('Fixture app not found.', 404);
      return structuredClone(app);
    }
    if (['/git/info', '/git/status', '/git/log', '/git/diff', '/git/branches', '/git/tags', '/git/stash/list'].includes(endpoint)) {
      const repo = getRepo(state, query.repo);
      switch (endpoint) {
        case '/git/info': return { branch: repo.branch, branches: [...repo.branches], remotes: [{ name: 'origin', url: repo.remote }], lastCommit: structuredClone(repo.commits[0]) };
        case '/git/status': return { files: structuredClone(repo.files), ahead: repo.ahead, behind: repo.behind };
        case '/git/log': return { commits: structuredClone(repo.commits.slice(0, Math.max(1, Math.min(100, Number(query.limit) || 20)))) };
        case '/git/branches': return { current: repo.branch, branches: repo.branches.map(name => ({ name, isCurrent: name === repo.branch, isRemote: false })) };
        case '/git/tags': return { tags: structuredClone(repo.tags) };
        case '/git/stash/list': return { stashes: structuredClone(repo.stashes) };
        case '/git/diff': return { diff: `diff --git a/${query.file || 'README.md'} b/${query.file || 'README.md'}\n--- a/${query.file || 'README.md'}\n+++ b/${query.file || 'README.md'}\n@@ -1,2 +1,3 @@\n # ${path.posix.basename(repo.path)} fixture\n-Previous fixture content\n+Updated fixture content\n+All changes are in memory.\n` };
      }
    }
  }
  if (method === 'POST') {
    if (endpoint.startsWith('/system/action/')) return success({ message: 'Fixture action simulated.', output: `[fixture] ${endpoint.slice('/system/action/'.length)} requested on preview-node.\nNo system command was executed.\nAll services and host files are untouched.` });
    switch (endpoint) {
      case '/files/save': { const { createOnly = false } = body; if (typeof body.path !== 'string' || typeof body.content !== 'string' || typeof createOnly !== 'boolean') throw new FixtureError('path and content strings, and optional createOnly boolean required'); return saveFixtureFile(state, body.path, body.content, undefined, createOnly, body.expectedRevision); }
      case '/files/mkdir': { const parent = requireNode(state, body.path, true).name; const name = text(body.name, 'Folder name'); if (name.includes('/') || name === '.' || name === '..') throw new FixtureError('Choose a single folder name.'); const target = fixturePath(`${parent}/${name}`); if (state.files.has(target)) throw new FixtureError('Fixture entry already exists.', 409); put(state, target); return success(); }
      case '/files/rename': return moveFixturePath(state, body.oldPath, body.newPath);
      case '/files/copy': return moveFixturePath(state, body.sourcePath, body.destPath, true);
      case '/processes/kill': { const pid = Number(body.pid); if (!state.processes.some(p => p.pid === pid)) throw new FixtureError('Fixture process not found.', 404); state.processes = state.processes.filter(p => p.pid !== pid); return success({ message: 'Synthetic process removed from the fixture list.' }); }
      case '/pm2/boot-config': state.boot.daemonAtBoot = Boolean(body.enabled); state.boot.method = body.enabled ? 'systemd' : 'none'; return success({ boot: structuredClone(state.boot) });
      case '/pm2/save': state.boot.savedApps = state.apps.map(a => a.name); state.boot.dumpExists = true; state.boot.dumpSavedAt = new Date().toISOString(); return success();
      case '/pm2/resurrect': for (const app of state.apps) if (state.boot.savedApps.includes(app.name)) { app.status = 'online'; app.pm_uptime = Date.now(); app.monit = { cpu: 1.5, memory: 64 * MiB }; } return success();
      case '/pm2/start-advanced': { const name = text(body.name, 'App name', 80); if (state.apps.some(a => a.name === name)) throw new FixtureError('A fixture app already has this name.', 409); const cwd = requireNode(state, body.cwd, true).name; const script = text(body.script, 'Start script', 1024); const app = makeApp(name, state.nextAppId++, 'online', cwd, path.posix.basename(script), Date.now(), body.exec_mode === 'cluster'); app.pm_exec_path = script.startsWith('/') ? fixturePath(script) : fixturePath(`${cwd}/${script}`); app.watch = Boolean(body.watch); app.autorestart = body.autorestart !== false; app.interpreter = typeof body.interpreter === 'string' ? body.interpreter : 'node'; app.env_vars = { FIXTURE: 'true', ...Object.fromEntries(Object.entries(body.env || {}).slice(0, 100).map(([k, v]) => [k, String(v)])) }; if (body.instances && body.instances !== 'max') app.instances = Math.max(1, Math.min(8, Number(body.instances) || 1)); state.apps.push(app); return success({ app: structuredClone(app) }); }
      case '/git/github/setup': state.github.gitUser = { name: text(body.name, 'Name'), email: text(body.email, 'Email') }; state.github.configured = false; state.github.github = { connected: false, username: null, checked: false, disconnected: false }; return success();
      case '/git/github/generate-key': state.github.sshKey = { exists: true, type: 'ed25519', publicKey: FIXTURE_PUBLIC_KEY }; state.github.configured = false; state.github.github = { connected: false, username: null, checked: false, disconnected: false }; return success({ publicKey: FIXTURE_PUBLIC_KEY });
      case '/git/github/test-connection': state.github.configured = Boolean(state.github.gitUser.name && state.github.gitUser.email && state.github.sshKey.exists); state.github.github = { connected: true, username: 'fixture-preview', checked: true, disconnected: false }; return success({ connected: true, username: 'fixture-preview', error: null });
      case '/git/github/disconnect': state.github.configured = false; state.github.github = { connected: false, username: null, checked: false, disconnected: true }; return success({ sharedIdentityPreserved: true });
      case '/git/github/clone': { const target = fixturePath(body.path); if (state.repos.has(target)) throw new FixtureError('Fixture repository already exists.', 409); const url = text(body.url, 'Repository URL', 1024); addDirectory(state, target); addFile(state, `${target}/README.md`, '# Cloned fixture repository\n\nNo network request was made.\n'); const repo = makeRepo(target, 'main', ['main', 'feature/preview'], 'v0.1.0-fixture', Date.now(), 0); repo.remote = url; repo.files = []; state.repos.set(target, repo); return success({ path: target }); }
      case '/git/sync/config': { const repo = getRepo(state, body.repo); const { repo: ignored, ...config } = body; state.syncConfigs[repo.path] = { ...(state.syncConfigs[repo.path] || {}), ...config }; return success({ repos: structuredClone(state.syncConfigs) }); }
      case '/update/config': { for (const key of Object.keys(state.updateConfig)) if (Object.hasOwn(body, key)) state.updateConfig[key] = structuredClone(body[key]); return structuredClone(state.updateConfig); }
      case '/update/snooze': state.updateConfig.snoozedUntil = Date.now() + ({ '1h': 3600000, '1d': 86400000, '1w': 604800000 }[body.duration] || 3600000); return structuredClone(state.updateConfig);
      case '/update/skip': state.updateConfig.skippedVersion = text(body.version, 'Version', 64); return structuredClone(state.updateConfig);
      case '/update/reset-dismissals': state.updateConfig.snoozedUntil = null; state.updateConfig.skippedVersion = null; return structuredClone(state.updateConfig);
      case '/update/apply': state.updateStatus = { running: false, ok: true, step: 'done', steps: ['check', 'done'], message: 'Fixture update completed in memory. No download, install or restart occurred.', fromVersion: FIXTURE_VERSION, toVersion: '4.0.3', startedAt: Date.now(), finishedAt: Date.now(), log: ['[fixture] Simulated update only.'] }; return { started: true, pid: 0, fixture: true };
      case '/update/status/clear': state.updateStatus = { running: false, ok: null, step: null, log: [] }; return { cleared: true, fixture: true };
    }
    if (['start', 'stop', 'restart', 'reload', 'flush', 'reset', 'scale', 'delete', 'smart-restart'].some(action => endpoint === `/pm2/${action}`)) {
      const action = endpoint.slice('/pm2/'.length);
      const name = body.name_or_id ?? body.name;
      const app = state.apps.find(a => a.name === name || String(a.pm_id) === String(name));
      if (!app) throw new FixtureError('Fixture app not found.', 404);
      if (action === 'delete') state.apps = state.apps.filter(a => a !== app);
      else if (action === 'stop') { app.status = 'stopped'; app.monit = { cpu: 0, memory: 0 }; }
      else if (['start', 'restart', 'reload'].includes(action)) { app.status = 'online'; app.pm_uptime = Date.now(); app.monit = { cpu: 2.4, memory: 64 * MiB }; if (action !== 'start') app.restart_time += 1; }
      else if (action === 'reset') app.restart_time = 0;
      else if (action === 'scale') app.instances = Math.max(1, Math.min(8, Number(body.instances) || 1));
      else if (action === 'smart-restart') app.env_vars.PANEL_SMART_RESTART = body.enabled ? 'true' : 'false';
      return success();
    }
    if (['/git/stage', '/git/commit', '/git/pull', '/git/push', '/git/checkout', '/git/discard', '/git/stash', '/git/stash/pop', '/git/branch/create', '/git/branch/delete', '/git/branch/checkout', '/git/tag/create'].includes(endpoint)) {
      const repo = getRepo(state, body.repo);
      if (endpoint === '/git/stage') repo.files = repo.files.map(f => ({ ...f, status: f.status === '??' ? 'A' : f.status }));
      if (endpoint === '/git/commit') { const message = text(body.message, 'Commit message', 1000); if (!repo.files.length) throw new FixtureError('No fixture changes to commit.'); repo.commits.unshift({ hash: `f${String(state.nextCommitId++).padStart(39, '0')}`, message, author: state.github.gitUser.name || 'Preview Maintainer', time: 'just now', date: new Date().toISOString() }); repo.files = []; repo.ahead += 1; }
      if (endpoint === '/git/push') repo.ahead = 0;
      if (endpoint === '/git/pull') repo.behind = 0;
      if (endpoint === '/git/discard') repo.files = repo.files.filter(f => f.file !== body.file);
      if (endpoint === '/git/stash') { if (!repo.files.length) return success({ stashed: false, message: 'No fixture changes to stash.' }); repo.stashes.unshift({ message: body.message || 'WIP', files: structuredClone(repo.files) }); repo.files = []; return success({ stashed: true }); }
      if (endpoint === '/git/stash/pop') { const stash = repo.stashes.shift(); if (!stash) throw new FixtureError('No fixture stash to restore.'); repo.files.push(...stash.files); }
      if (endpoint === '/git/branch/create') { const name = text(body.name, 'Branch name', 100); if (repo.branches.includes(name)) throw new FixtureError('Fixture branch already exists.', 409); repo.branches.push(name); }
      if (endpoint === '/git/branch/delete') { if (body.name === repo.branch) throw new FixtureError('Cannot delete the current fixture branch.'); repo.branches = repo.branches.filter(name => name !== body.name); }
      if (endpoint === '/git/branch/checkout' || endpoint === '/git/checkout') { if (!repo.branches.includes(body.branch)) throw new FixtureError('Fixture branch not found.', 404); repo.branch = body.branch; }
      if (endpoint === '/git/tag/create') { const name = text(body.name, 'Tag name', 100); if (repo.tags.some(t => t.name === name)) throw new FixtureError('Fixture tag already exists.', 409); repo.tags.unshift({ name, message: typeof body.message === 'string' ? body.message.slice(0, 1000) : '' }); }
      return success();
    }
  }
  if (method === 'DELETE') {
    if (endpoint === '/files/delete') return removeFixturePath(state, body.path);
    if (endpoint === '/git/tag') { const repo = getRepo(state, body.repo); repo.tags = repo.tags.filter(tag => tag.name !== body.name); return success(); }
    if (endpoint === '/git/sync/config') { const repo = getRepo(state, body.repo); delete state.syncConfigs[repo.path]; return success(); }
  }
  throw new FixtureError(`No fixture contract for ${method} /api${endpoint}.`, 404);
}

const PROMPT = '\x1b[36mpreview@preview-node\x1b[0m:\x1b[34m~\x1b[0m$ ';
export function createFixtureTerminal(state, owner, options = {}) {
  if (state.terminals.size >= 20) throw new FixtureError('Fixture terminal limit reached.');
  const terminalId = `fixture-terminal-${state.nextTerminalId++}`;
  const cwd = options.cwd ? requireNode(state, options.cwd, true).name : FIXTURE_HOME;
  const terminal = { terminalId, owner, cwd, cols: Number(options.cols) || 80, rows: Number(options.rows) || 24, input: '', history: '', closed: false };
  const output = `\x1b]0;preview-node · fixture\x07\x1b[32mVPS Manager fixture terminal\x1b[0m\r\nAll commands are deterministic simulations; no shell exists.\r\nTry: help, pwd, ls, whoami, hostname, echo hello, clear, exit.\r\n\r\n${PROMPT}`;
  terminal.history = output;
  state.terminals.set(terminalId, terminal);
  return { terminalId, output };
}

export function resumeFixtureTerminal(state, terminalId, owner) {
  const terminal = state.terminals.get(terminalId);
  if (!terminal || terminal.closed) throw new FixtureError('Fixture terminal is no longer available.', 404);
  terminal.owner = owner;
  return { success: true, terminalId, resumed: true, output: terminal.history };
}

export function inputFixtureTerminal(state, terminalId, owner, input) {
  const terminal = state.terminals.get(terminalId);
  if (!terminal || terminal.owner !== owner || terminal.closed) throw new FixtureError('Fixture terminal not found.', 404);
  if (typeof input !== 'string' || input.length > 16384) throw new FixtureError('Fixture terminal input is limited to 16 KiB.');
  let output = '';
  let exited = false;
  for (const char of input) {
    if (char === '\x03') { terminal.input = ''; output += `^C\r\n${PROMPT}`; }
    else if (char === '\x7f' || char === '\b') { if (terminal.input.length) { terminal.input = terminal.input.slice(0, -1); output += '\b \b'; } }
    else if (char === '\r' || char === '\n') {
      const command = terminal.input.trim(); terminal.input = ''; output += '\r\n';
      if (command === 'exit') { terminal.closed = true; exited = true; output += '[fixture] Session ended.\r\n'; break; }
      if (command === 'clear') output += '\x1b[2J\x1b[H';
      else if (command === 'help') output += '[fixture] Commands: help, pwd, ls, whoami, hostname, echo TEXT, clear, exit.\r\n';
      else if (command === 'pwd') output += `${terminal.cwd}\r\n`;
      else if (command === 'whoami') output += 'preview (fixture)\r\n';
      else if (command === 'hostname') output += 'preview-node\r\n';
      else if (command === 'ls' || command === 'ls -la') output += `${listFixtureFiles(state, terminal.cwd, command.includes('-a')).items.map(i => `${i.name}${i.isDirectory ? '/' : ''}`).join('  ')}\r\n`;
      else if (command.startsWith('echo ')) output += `${command.slice(5)}\r\n`;
      else if (command) output += `[fixture] Command simulated: ${command.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 200)}\r\nNo shell or host process was invoked.\r\n`;
      output += PROMPT;
    } else if (char >= ' ' && char !== '\x7f' && terminal.input.length < 2048) { terminal.input += char; output += char; }
  }
  terminal.history = (terminal.history + output).slice(-65536);
  return { output, exited };
}
