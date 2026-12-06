const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const util = require('node:util');

const ROOT = path.resolve(__dirname, '../..');
const safeModules = new Set(['path', 'os', 'crypto', 'util', 'events']);

function fakeTimers() {
  const timeouts = new Set();
  const intervals = new Set();
  const add = (collection, fn, delay) => {
    const timer = { fn, delay, active: true, unref() { return this; } };
    collection.add(timer);
    return timer;
  };
  const cancel = timer => { if (timer) timer.active = false; };
  return {
    timeouts, intervals,
    setTimeout: (fn, delay) => add(timeouts, fn, delay),
    clearTimeout: cancel,
    setInterval: (fn, delay) => add(intervals, fn, delay),
    clearInterval: cancel,
    async flushTimeouts() {
      for (const timer of [...timeouts]) if (timer.active) { timer.active = false; await timer.fn(); }
    },
  };
}

function loadModule(relative, mocks = {}, globals = {}) {
  const filename = path.join(ROOT, relative);
  const module = { exports: {} };
  const timers = globals.timers || fakeTimers();
  const processMock = globals.process || { env: {}, pid: 99999, execPath: '/mock/node', on() {}, kill() { throw new Error('Unexpected process signal'); }, exit() { throw new Error('Unexpected process exit'); } };
  const context = {
    module, exports: module.exports, __dirname: path.dirname(filename), __filename: filename,
    require(name) {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (safeModules.has(name)) return require(name);
      throw new Error(`Unmocked dependency: ${name}`);
    },
    process: processMock, Buffer, URL, console: { log() {}, error() {}, warn() {} },
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval, clearInterval: timers.clearInterval,
    Date: globals.Date || Date,
    ...globals,
  };
  new vm.Script(fs.readFileSync(filename, 'utf8'), { filename }).runInNewContext(context);
  return { exports: module.exports, timers, context };
}

function indexHarness(directory, options = {}) {
  const routes = [];
  const settings = new Map();
  const middlewares = [];
  const app = {
    use(...args) { middlewares.push(args); },
    set(key, value) { settings.set(key, value); },
  };
  for (const method of ['get', 'post', 'delete']) app[method] = (route, ...handlers) => routes.push({ method, route, handlers });
  const noopMiddleware = () => (req, res, next) => next();
  const express = Object.assign(() => app, { json: noopMiddleware, urlencoded: noopMiddleware, static: noopMiddleware });
  const commands = [];
  const command = options.command || (() => { throw new Error('Unexpected command'); });
  function execFileSync(binary, args, config) {
    commands.push({ binary, args, config });
    return command(binary, args, config);
  }
  const execFile = () => { throw new Error('Use mocked promisify adapter'); };
  execFile[util.promisify.custom] = async (binary, args, config) => ({ stdout: execFileSync(binary, args, config), stderr: '' });
  const exec = () => { throw new Error('Unexpected shell command'); };
  exec[util.promisify.custom] = async text => {
    commands.push({ shell: text });
    if (options.shell) return { stdout: options.shell(text), stderr: '' };
    throw new Error('Unexpected shell command');
  };
  let io;
  class Server {
    constructor() {
      io = this;
      this.handlers = new Map();
      this.middleware = [];
      this.sockets = { sockets: new Map(), adapter: { rooms: new Map() } };
    }
    use(callback) { this.middleware.push(callback); }
    on(event, callback) { this.handlers.set(event, callback); }
    to() { return { emit() {} }; }
  }
  const sessionStore = options.sessionStore || {
    COOKIE_NAME: 'vps_rt', REFRESH_TTL_MS: 10000,
    issue: () => ({ token: 'refresh-fixture', session: { family: 'family-fixture' } }),
    rotate: () => ({ ok: true, token: 'next-fixture', session: { family: 'family-fixture' } }),
    revoke() {}, revokeAll() {}, list: () => [], familyForToken: () => 'family-fixture', isFamilyActive: () => true,
  };
  const nodeFs = { ...fs, appendFileSync() {}, ...options.fs };
  const boot = { listens: 0, backgroundChecks: 0, multipartCalls: 0 };
  const platform = {
    ALLOWED_BASES: [directory], DEFAULT_PATH: directory, USER: { home: directory, name: 'fixture' },
    SSH: { home: directory, keyPath: path.join(directory, '.ssh/id_ed25519') },
    INIT: { kind: 'none', hasCron: false }, PM2: { home: path.join(directory, '.pm2') },
    gitEnv: () => ({ HOME: directory }), ...options.platform,
  };
  const processMock = {
    env: { PASSWORD: 'fixture-password', JWT_SECRET: 'fixture-signing-key', ...options.env },
    pid: 99999, execPath: '/mock/node', on() {}, kill: options.kill || (() => { throw new Error('Unexpected signal'); }),
    uptime: () => 0, memoryUsage: () => ({ rss: 0, heapTotal: 0, heapUsed: 0, external: 0 }),
  };
  const result = loadModule('server/index.cjs', {
    express, http: { createServer: () => ({ listen() { boot.listens++; }, close() {} }) },
    'socket.io': { Server }, 'node-pty': options.pty || { spawn() { throw new Error('Unexpected PTY'); } },
    jsonwebtoken: options.jwt || { sign: payload => JSON.stringify(payload), verify: () => ({ authenticated: true, family: 'family-fixture', exp: Math.floor(Date.now() / 1000) + 900 }) },
    multer: () => ({ array: () => (req, res, next) => { boot.multipartCalls++; next(); } }),
    fs: nodeFs,
    child_process: { exec, execFile, execFileSync, execSync() { throw new Error('Unexpected shell command'); }, spawn: options.spawn || (() => { throw new Error('Unexpected spawn'); }) },
    archiver: () => { throw new Error('Unexpected archive'); },
    'express-rate-limit': noopMiddleware, helmet: noopMiddleware, compression: noopMiddleware,
    './filesystem.cjs': require(path.join(ROOT, 'server/filesystem.cjs')),
    './file-revisions.cjs': require(path.join(ROOT, 'server/file-revisions.cjs')),
    './git-worktree.cjs': require(path.join(ROOT, 'server/git-worktree.cjs')),
    './sockets.cjs': require(path.join(ROOT, 'server/sockets.cjs')),
    './pm2.cjs': require(path.join(ROOT, 'server/pm2.cjs')),
    './pm2-recovery.cjs': require(path.join(ROOT, 'server/pm2-recovery.cjs')),
    './ssh-keys.cjs': require(path.join(ROOT, 'server/ssh-keys.cjs')),
    './git-sync-status.cjs': options.syncStatus || { signalSyncDaemon: () => false, readSyncStatus: () => ({ running: false, pid: null, logs: '', lastError: null }) },
    './platform.cjs': platform, './sessions.cjs': sessionStore,
    './updater.cjs': { startBackgroundChecks() { boot.backgroundChecks++; }, currentVersion: () => '1.0.0', ...options.updater },
  }, { process: processMock });
  async function invoke(method, route, request = {}, withMiddleware = false) {
    const match = routes.find(item => item.method === method && item.route === route);
    if (!match) throw new Error(`Missing route: ${route}`);
    const req = { body: {}, query: {}, params: {}, headers: {}, ip: 'fixture-ip', get: () => '', secure: false, ...request };
    const res = {
      statusCode: 200, body: null, cookies: [],
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
      cookie(...args) { this.cookies.push(args); return this; },
      clearCookie() { return this; },
    };
    if (!withMiddleware) await match.handlers.at(-1)(req, res);
    else {
      const step = async index => {
        if (index >= match.handlers.length) return;
        let next = false;
        await match.handlers[index](req, res, () => { next = true; });
        if (next) await step(index + 1);
      };
      await step(0);
    }
    return res;
  }
  return { ...result, routes, settings, commands, boot, io, sessionStore, invoke };
}

module.exports = { ROOT, loadModule, fakeTimers, indexHarness };
