#!/usr/bin/env node
/**
 * Isolated browser-audit preview. This module never imports the production server.
 * Only built assets under dist are read from disk; every API mutation is in memory.
 * Run: npm run build && node scripts/audit-preview.mjs [--port 4173]
 */
import http from 'node:http';
import path from 'node:path';
import { readFile, realpath, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import express from 'express';
import multer from 'multer';
import archiver from 'archiver';
import { Server } from 'socket.io';
import {
  createFixtureState, FixtureError, FIXTURE_HOME, FIXTURE_PASSWORD, FIXTURE_VERSION,
  fixturePath, handleFixtureRequest, saveFixtureFile, fixtureStats,
  createFixtureTerminal, resumeFixtureTerminal, inputFixtureTerminal,
} from '../tests/fixtures/audit-state.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COOKIE = 'audit_preview_refresh';
const ACCESS_SECONDS = 900;
const MODES = ['normal', 'error', 'empty', 'offline', 'update'];
const LIMITS = { fileSize: 5 * 1024 * 1024, files: 20, fields: 5, fieldSize: 2048 };
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.map': 'application/json' };
const PREVIEW_BADGE = '<aside id="audit-preview-badge" aria-label="Fixture preview" style="position:fixed;bottom:5px;left:5px;z-index:2147483647;max-width:calc(100vw - 10px);padding:3px 7px;border:1px solid #9a7547;border-radius:5px;background:#302617;color:#ffe1ae;font:10px/1.4 ui-monospace,monospace;box-shadow:0 1px 5px #0008"><a href="/__fixture" target="_blank" rel="noopener" style="color:inherit;text-decoration:none">FIXTURE PREVIEW · preview-node · in-memory data</a></aside>';

function cookies(req) {
  return Object.fromEntries(String(req.headers.cookie || '').split(';').map(part => {
    const index = part.indexOf('=');
    if (index < 0) return ['', ''];
    return [part.slice(0, index).trim(), part.slice(index + 1).trim()];
  }).filter(([name]) => name));
}

function tokenRecord(sessionId, counter) {
  const issued = Math.floor(Date.now() / 1000);
  const head = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT', fixture: true })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ sub: 'preview', sid: sessionId, fixture: true, iat: issued, exp: issued + ACCESS_SECONDS, sequence: counter })).toString('base64url');
  return `${head}.${payload}.fixture-only-not-a-signature`;
}

function parsePort(argv = process.argv.slice(2)) {
  const index = argv.indexOf('--port');
  const equals = argv.find(arg => arg.startsWith('--port='));
  const value = equals ? equals.slice(7) : index >= 0 ? argv[index + 1] : process.env.AUDIT_PREVIEW_PORT || '4173';
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Preview port must be an integer from 1024 to 65535.');
  return port;
}

/** Importing this factory creates no listener, timer, shell, service or host probe. */
export function createAuditPreview({ distDir = path.join(ROOT, 'dist') } = {}) {
  let state = createFixtureState();
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, { serveClient: false, maxHttpBufferSize: 32 * 1024, cors: false });
  const sessions = new Map();
  const access = new Map();
  let tokenSequence = 0;
  let frame = 0;
  let statsTimer = null;
  const upload = multer({ storage: multer.memoryStorage(), limits: LIMITS });
  const resolvedDist = path.resolve(distDir);

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({ 'X-Audit-Preview': 'fixture-only', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    // Binding is always loopback; this also rejects unexpected proxy/Host use.
    const hostname = req.hostname;
    if (hostname !== '127.0.0.1' && hostname !== 'localhost') return res.status(403).json({ error: 'Fixture preview accepts loopback hosts only.' });
    const origin = req.get('origin');
    if (origin) {
      try {
        if (new URL(origin).host !== req.get('host')) return res.status(403).json({ error: 'Fixture preview requires the same origin.' });
      } catch { return res.status(403).json({ error: 'Invalid preview origin.' }); }
    }
    next();
  });
  app.use(express.json({ limit: '6mb' }));

  function issueAccess(sessionId) {
    const token = tokenRecord(sessionId, ++tokenSequence);
    access.set(token, { sessionId, expiresAt: Date.now() + ACCESS_SECONDS * 1000 });
    // Keep repeated renewals bounded while retaining recent in-flight tokens.
    if (access.size > 1000) for (const [key, item] of access) if (item.expiresAt <= Date.now() || access.size > 1000) access.delete(key);
    return { token, expiresIn: ACCESS_SECONDS, fixture: true };
  }

  function validAccess(token) {
    const record = access.get(token);
    return !!record && record.expiresAt > Date.now() && sessions.has(record.sessionId);
  }

  const clearCookie = res => res.clearCookie(COOKIE, { path: '/', httpOnly: true, sameSite: 'strict' });
  const bearer = req => String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const publicPaths = new Set(['/login', '/refresh', '/logout', '/update/status', '/version']);

  app.get('/health', (_req, res) => res.json({ ok: true, fixture: true, hostname: 'preview-node', version: FIXTURE_VERSION }));
  app.get('/__fixture', (_req, res) => res.json({
    fixture: true, hostname: 'preview-node', password: FIXTURE_PASSWORD, home: FIXTURE_HOME,
    description: 'Synthetic browser regression environment. Files, processes, PM2, Git, updates and terminal commands live only in memory. The production backend is never loaded.',
    controls: {
      'POST /__fixture/config': { mode: MODES, latencyMs: '0–3000', repoDelays: { [`${FIXTURE_HOME}/projects/atlas-api`]: '0–3000 ms', [`${FIXTURE_HOME}/projects/harbor-worker`]: '0–3000 ms' }, githubConfigured: 'optional boolean for setup wizard' },
      'POST /__fixture/auth/expire': { refresh: 'false expires access tokens only; true revokes refresh sessions too' },
      'POST /__fixture/reset': { auth: 'optional true to clear login sessions as well as data' },
    },
    mode: state.controls, limits: { uploadFileMiB: 5, uploadFiles: 20, terminals: 20 },
  }));
  app.post('/__fixture/config', (req, res) => {
    const body = req.body || {};
    if (body.mode !== undefined) {
      if (!MODES.includes(body.mode)) throw new FixtureError(`Choose a mode: ${MODES.join(', ')}.`);
      state.controls.mode = body.mode;
    }
    if (body.latencyMs !== undefined) state.controls.latencyMs = Math.max(0, Math.min(3000, Number(body.latencyMs) || 0));
    if (body.repoDelays !== undefined) {
      if (!body.repoDelays || typeof body.repoDelays !== 'object' || Array.isArray(body.repoDelays)) throw new FixtureError('repoDelays must be an object.');
      state.controls.repoDelays = Object.fromEntries(Object.entries(body.repoDelays).slice(0, 20).map(([name, delay]) => [fixturePath(name), Math.max(0, Math.min(3000, Number(delay) || 0))]));
    }
    if (typeof body.githubConfigured === 'boolean') state.github.configured = body.githubConfigured;
    res.json({ success: true, fixture: true, ...state.controls, githubConfigured: state.github.configured });
  });
  app.post('/__fixture/auth/expire', (req, res) => {
    for (const record of access.values()) record.expiresAt = 0;
    if (req.body?.refresh === true) { sessions.clear(); clearCookie(res); }
    res.json({ success: true, fixture: true, accessExpired: true, refreshRevoked: req.body?.refresh === true });
  });
  app.post('/__fixture/reset', (req, res) => {
    state = createFixtureState();
    frame = 0;
    if (req.body?.auth === true) { sessions.clear(); access.clear(); clearCookie(res); io.disconnectSockets(true); }
    res.json({ success: true, fixture: true });
  });

  app.post('/api/login', (req, res) => {
    if (req.body?.password !== FIXTURE_PASSWORD) return res.status(401).json({ error: 'That fixture password was not accepted. Use audit-preview.', fixture: true });
    const old = cookies(req)[COOKIE];
    if (old) sessions.delete(old);
    if (sessions.size >= 100) sessions.delete(sessions.keys().next().value);
    const id = `fixture-${randomUUID()}`;
    sessions.set(id, { createdAt: Date.now() });
    res.cookie(COOKIE, id, { path: '/', httpOnly: true, sameSite: 'strict', maxAge: 30 * 86400000 });
    res.json(issueAccess(id));
  });
  app.post('/api/refresh', (req, res) => {
    const id = cookies(req)[COOKIE];
    if (!id || !sessions.has(id)) return res.status(401).json({ error: 'Fixture session expired. Sign in again.', fixture: true });
    res.json(issueAccess(id));
  });
  app.post('/api/logout', (req, res) => {
    const id = cookies(req)[COOKIE];
    sessions.delete(id);
    for (const [token, record] of access) if (record.sessionId === id) access.delete(token);
    clearCookie(res);
    res.json({ success: true, fixture: true });
  });
  app.use('/api', (req, res, next) => {
    if (publicPaths.has(req.path)) return next();
    if (!validAccess(bearer(req))) return res.status(401).json({ error: 'A valid fixture access token is required.', fixture: true });
    next();
  });
  app.get('/api/verify', (_req, res) => res.json({ valid: true, fixture: true, user: 'preview' }));
  app.use('/api', (req, res, next) => {
    if (publicPaths.has(req.path)) return next();
    const mode = req.query.fixture || state.controls.mode;
    if (mode === 'error') return res.status(503).json({ error: 'Fixture error mode: this request failed for browser regression testing.', fixture: true });
    const repo = req.query.repo || req.body?.repo;
    const delay = state.controls.repoDelays[repo] ?? state.controls.latencyMs;
    if (delay) setTimeout(next, delay);
    else next();
  });

  app.post('/api/files/upload', upload.array('files', LIMITS.files), (req, res) => {
    const parent = fixturePath(req.body?.path);
    const folder = state.files.get(parent);
    if (!folder?.isDirectory) throw new FixtureError('Choose an existing fixture folder.', 404);
    const files = req.files || [];
    const uploaded = [];
    for (const file of files) {
      const name = path.posix.basename(file.originalname.replace(/\\/g, '/'));
      if (!name || name === '.' || name === '..') throw new FixtureError('Invalid fixture upload name.');
      const target = fixturePath(`${parent}/${name}`);
      saveFixtureFile(state, target, file.buffer, file.mimetype || 'application/octet-stream');
      uploaded.push({ name, path: target, size: file.size });
    }
    res.json({ success: true, fixture: true, files: uploaded, count: uploaded.length });
  });
  app.get('/api/files/download', (req, res, next) => {
    const name = fixturePath(req.query.path);
    const node = state.files.get(name);
    if (!node) throw new FixtureError('Fixture file not found.', 404);
    const filename = `${path.posix.basename(name)}${node.isDirectory ? '.zip' : ''}`;
    res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    if (!node.isDirectory) return res.type(node.mime).send(node.data);
    res.type('application/zip');
    const archive = archiver('zip', { zlib: { level: 3 } });
    archive.on('error', error => { if (res.headersSent) res.destroy(error); else next(error); });
    archive.pipe(res);
    // Append buffers only: archiver never receives an on-disk file or directory.
    for (const [file, entry] of state.files) if (file.startsWith(`${name}/`)) {
      const relative = file.slice(name.length + 1);
      if (entry.isDirectory) archive.append('', { name: `${relative}/` });
      else archive.append(entry.data, { name: relative });
    }
    void archive.finalize().catch(next);
  });
  app.use('/api', (req, res, next) => {
    try {
      const endpoint = req.path;
      const result = handleFixtureRequest(state, req.method, endpoint, req.query, req.body || {});
      res.json(result);
    } catch (error) { next(error); }
  });

  io.use((socket, next) => validAccess(socket.handshake.auth?.token) ? next() : next(new Error('Valid fixture authentication required.')));
  io.on('connection', socket => {
    let sessionId = access.get(socket.handshake.auth?.token)?.sessionId;
    socket.on('auth:refresh', (data, callback) => {
      const token = data && typeof data === 'object' && !Array.isArray(data) && typeof data.token === 'string' && data.token.length <= 16384 ? data.token : null;
      const record = token && access.get(token);
      if (!record || !validAccess(token) || !sessionId || record.sessionId !== sessionId) {
        if (typeof callback === 'function') callback({ ok: false, error: 'Invalid session credential' });
        return;
      }
      sessionId = record.sessionId;
      socket.handshake.auth = { ...socket.handshake.auth, token };
      if (typeof callback === 'function') callback({ ok: true });
    });
    const sendTerminal = (terminalId, data) => socket.emit('terminal:data', { terminalId, data, fixture: true });
    const ackError = (cb, error) => { if (typeof cb === 'function') cb({ success: false, error: error.message, fixture: true }); };
    const newTerminal = (data = {}, cb) => {
      try {
        const result = createFixtureTerminal(state, socket.id, data || {});
        if (typeof cb === 'function') cb({ success: true, terminalId: result.terminalId, resumed: false, fixture: true });
        // The browser installs its terminal:data listener inside the ack handler.
        setTimeout(() => { if (socket.connected) sendTerminal(result.terminalId, result.output); }, 25);
        socket.emit('terminal:created', { success: true, terminalId: result.terminalId, fixture: true });
      } catch (error) { ackError(cb, error); }
    };
    socket.on('terminal:create', (data, cb) => {
      if (data?.terminalId || data?.resumeId) return resumeTerminal(data, cb);
      newTerminal(data, cb);
    });
    const resumeTerminal = (data = {}, cb) => {
      try {
        const result = resumeFixtureTerminal(state, data.terminalId || data.resumeId, socket.id);
        if (typeof cb === 'function') cb({ success: true, terminalId: result.terminalId, resumed: true, fixture: true });
        setTimeout(() => { if (socket.connected) sendTerminal(result.terminalId, result.output); }, 25);
      } catch (error) { ackError(cb, error); }
    };
    socket.on('terminal:resume', resumeTerminal);
    socket.on('terminal:attach', resumeTerminal);
    socket.on('terminal:input', (data = {}, cb) => {
      try {
        const result = inputFixtureTerminal(state, data.terminalId, socket.id, data.input);
        sendTerminal(data.terminalId, result.output);
        if (result.exited) socket.emit('terminal:exit', { terminalId: data.terminalId, code: 0, fixture: true });
        if (typeof cb === 'function') cb({ success: true });
      } catch (error) { ackError(cb, error); }
    });
    socket.on('terminal:resize', (data = {}, cb) => {
      const terminal = state.terminals.get(data.terminalId);
      if (terminal?.owner === socket.id) { terminal.cols = Math.max(2, Math.min(500, Number(data.cols) || 80)); terminal.rows = Math.max(1, Math.min(200, Number(data.rows) || 24)); }
      if (typeof cb === 'function') cb({ success: !!terminal, fixture: true });
    });
    socket.on('terminal:destroy', (data = {}, cb) => {
      const terminal = state.terminals.get(data.terminalId);
      if (terminal?.owner === socket.id) state.terminals.delete(data.terminalId);
      if (typeof cb === 'function') cb({ success: true, fixture: true });
    });
    socket.on('terminal:list', cb => { if (typeof cb === 'function') cb({ terminals: [...state.terminals.values()].filter(t => !t.closed).map(t => ({ terminalId: t.terminalId, cwd: t.cwd, fixture: true })) }); });
    socket.on('stats:subscribe', () => { socket.join('fixture-stats'); socket.emit('stats:update', fixtureStats(frame)); });
    socket.on('stats:unsubscribe', () => socket.leave('fixture-stats'));
    socket.on('pm2:logs:subscribe', (data = {}) => {
      if (typeof data.name !== 'string' || !state.apps.some(a => a.name === data.name)) return;
      const name = data.name;
      socket.join(`fixture-logs:${name}`);
      setTimeout(() => {
        if (!socket.connected || !socket.rooms.has(`fixture-logs:${name}`)) return;
        socket.emit('pm2:logs:data', { name, stream: 'out', data: `[fixture] INFO ${name}: preview-node logger connected\n[fixture] INFO Service configuration loaded\n[fixture] DEBUG No host process exists for this app\n` });
        socket.emit('pm2:logs:data', { name, stream: 'err', data: '[fixture] WARN Example warning for log filtering\n' });
      }, 25);
    });
    socket.on('pm2:logs:unsubscribe', (data = {}) => socket.leave(`fixture-logs:${data.name}`));
    // A disconnected fixture terminal remains in memory for explicit resume.
  });

  server.on('listening', () => {
    statsTimer = setInterval(() => {
      frame += 1;
      io.to('fixture-stats').emit('stats:update', fixtureStats(frame));
      if (frame % 3 === 0) for (const app of state.apps) if (app.status === 'online') io.to(`fixture-logs:${app.name}`).emit('pm2:logs:data', { name: app.name, stream: 'out', data: `[fixture] INFO ${app.name}: heartbeat ${frame / 3}\n` });
    }, 2000);
    statsTimer.unref();
  });
  server.on('close', () => { if (statsTimer) clearInterval(statsTimer); });

  app.get('*', async (req, res, next) => {
    try {
      const asset = req.path.startsWith('/assets/') || !!path.posix.extname(req.path);
      const relative = asset ? req.path.replace(/^\/+/, '') : 'index.html';
      if (relative.split('/').some(part => part.startsWith('.') || part.includes('\\'))) throw new FixtureError('Invalid preview asset path.', 400);
      const root = await realpath(resolvedDist);
      const candidate = path.resolve(root, relative);
      if (!candidate.startsWith(`${root}${path.sep}`)) throw new FixtureError('Invalid preview asset path.', 403);
      const file = await realpath(candidate);
      if (!file.startsWith(`${root}${path.sep}`)) throw new FixtureError('Preview asset must remain inside dist.', 403);
      if (!(await stat(file)).isFile()) throw new FixtureError('Preview asset not found.', 404);
      if (!asset || relative === 'index.html') {
        const html = await readFile(file, 'utf8');
        return res.type('html').send(html.replace(/<title>[^<]*<\/title>/i, '<title>Fixture preview · VPS Manager</title>').replace('</body>', `${PREVIEW_BADGE}</body>`));
      }
      res.type(MIME[path.extname(file)] || 'application/octet-stream').send(await readFile(file));
    } catch (error) {
      if (error.code === 'ENOENT') return res.status(503).type('text/plain').send('Fixture preview needs built assets. Run npm run build, then reload this preview. No production backend is needed.');
      next(error);
    }
  });
  app.use((error, _req, res, _next) => {
    const status = error instanceof FixtureError ? error.status : error instanceof multer.MulterError ? 413 : error.status || 500;
    res.status(status).json({ error: error.message || 'Fixture preview request failed.', ...(error.code ? { code: error.code } : {}), fixture: true });
  });
  return { app, server, io, get state() { return state; }, validAccess };
}

export async function startAuditPreview(argv = process.argv.slice(2)) {
  const port = parsePort(argv);
  const preview = createAuditPreview();
  await new Promise((resolve, reject) => {
    preview.server.once('error', reject);
    preview.server.listen(port, '127.0.0.1', resolve);
  });
  console.log(`\nVPS Manager FIXTURE PREVIEW — synthetic in-memory data only\nURL: http://127.0.0.1:${port}\nPassword: ${FIXTURE_PASSWORD}\nFixture controls: http://127.0.0.1:${port}/__fixture\nNo production backend, host commands, real terminal, PM2 or Git is started.\n`);
  const stop = () => preview.io.close(() => { preview.server.close(); });
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  return preview;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startAuditPreview().catch(error => { console.error(`Fixture preview failed: ${error.message}`); process.exitCode = 1; });
}
