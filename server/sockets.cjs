const os = require('os');

const MAX_DIMENSION = 1000;
const MAX_INPUT_BYTES = 64 * 1024;
const MAX_TERMINALS = 20;
const MAX_LOG_STREAMS = 20;
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 128;
const validDimension = value => Number.isInteger(value) && value >= 1 && value <= MAX_DIMENSION;
const validName = value => typeof value === 'string' && value.length > 0 && value.length <= 200 && !value.startsWith('-') && !/[\0\r\n]/.test(value);

function attachSocketHandlers(socket, { pty, spawn, terminals, pm2LogProcesses, validatePath, defaultCwd, userName, env = process.env }) {
  const logs = new Map();
  pm2LogProcesses.set(socket.id, logs);
  const terminalError = (terminalId, error) => socket.emit('terminal:error', { terminalId, error });
  const reply = (cb, value) => { if (typeof cb === 'function') cb(value); };
  const ownedTerminal = data => isObject(data) && validId(data.terminalId) && terminals.get(data.terminalId)?.socketId === socket.id ? terminals.get(data.terminalId) : null;
  const stopTerminal = id => {
    const terminal = terminals.get(id);
    if (!terminal || terminal.socketId !== socket.id) return;
    terminals.delete(id);
    try { terminal.pty.kill(); } catch { terminalError(id, 'Failed to stop terminal'); }
  };
  const stopLog = name => {
    const child = logs.get(name);
    if (!child) return;
    logs.delete(name);
    try { child.kill(); } catch {}
  };

  socket.on('terminal:create', (data, cb) => {
    if (data === undefined) data = {};
    if (!isObject(data)) return reply(cb, { success: false, error: 'Invalid terminal options' });
    const { cols = 80, rows = 24, cwd = defaultCwd } = data;
    if (!validDimension(cols) || !validDimension(rows) || !validatePath(cwd)) return reply(cb, { success: false, error: 'Invalid terminal size or working directory' });
    const count = [...terminals.values()].filter(terminal => terminal.socketId === socket.id).length;
    if (count >= MAX_TERMINALS) return reply(cb, { success: false, error: 'Terminal limit reached' });
    let ptyProc;
    let id;
    try {
      const shellEnv = { ...env };
      for (const key of ['PASSWORD', 'JWT_SECRET', 'PORT', 'SESSION_SECRET', 'TOKEN']) delete shellEnv[key];
      shellEnv.TERM = 'xterm-256color';
      shellEnv.HOME = defaultCwd;
      if (userName) shellEnv.USER = shellEnv.LOGNAME = userName;
      ptyProc = pty.spawn(os.platform() === 'win32' ? 'powershell.exe' : 'bash', [], { name: 'xterm-256color', cols, rows, cwd, env: shellEnv });
      id = `t_${require('crypto').randomBytes(12).toString('hex')}`;
      terminals.set(id, { pty: ptyProc, socketId: socket.id });
      ptyProc.on('data', chunk => socket.emit('terminal:data', { terminalId: id, data: chunk }));
      ptyProc.on('exit', code => {
        terminals.delete(id);
        socket.emit('terminal:exit', { terminalId: id, code });
      });
      ptyProc.on('error', () => {
        stopTerminal(id);
        terminalError(id, 'Terminal process failed');
      });
      reply(cb, { success: true, terminalId: id });
    } catch {
      if (id) terminals.delete(id);
      try { ptyProc?.kill(); } catch {}
      reply(cb, { success: false, error: 'Failed to create terminal' });
    }
  });

  socket.on('terminal:input', data => {
    const terminal = ownedTerminal(data);
    if (!terminal || typeof data.input !== 'string' || Buffer.byteLength(data.input) > MAX_INPUT_BYTES) return;
    try { terminal.pty.write(data.input); }
    catch { terminalError(data.terminalId, 'Terminal input failed'); }
  });
  socket.on('terminal:resize', data => {
    const terminal = ownedTerminal(data);
    if (!terminal || !validDimension(data.cols) || !validDimension(data.rows)) return;
    try { terminal.pty.resize(data.cols, data.rows); }
    catch { terminalError(data.terminalId, 'Terminal resize failed'); }
  });
  socket.on('terminal:destroy', data => {
    if (ownedTerminal(data)) stopTerminal(data.terminalId);
  });
  socket.on('stats:subscribe', () => socket.join('stats'));
  socket.on('stats:unsubscribe', () => socket.leave('stats'));

  socket.on('pm2:logs:subscribe', data => {
    if (!isObject(data) || !validName(data.name) || logs.has(data.name)) return;
    const { name } = data;
    if (logs.size >= MAX_LOG_STREAMS) return socket.emit('pm2:logs:error', { name, error: 'Log stream limit reached' });
    try {
      const child = spawn('pm2', ['logs', name, '--raw', '--lines', '50'], { stdio: ['ignore', 'pipe', 'pipe'] });
      logs.set(name, child);
      const forget = () => { if (logs.get(name) === child) logs.delete(name); };
      child.on('error', () => {
        forget();
        socket.emit('pm2:logs:error', { name, error: 'Unable to start log stream' });
      });
      child.on('close', forget);
      child.stdout.on('data', chunk => socket.emit('pm2:logs:data', { name, data: chunk.toString(), stream: 'out' }));
      child.stderr.on('data', chunk => socket.emit('pm2:logs:data', { name, data: chunk.toString(), stream: 'err' }));
    } catch {
      stopLog(name);
      socket.emit('pm2:logs:error', { name, error: 'Unable to start log stream' });
    }
  });
  socket.on('pm2:logs:unsubscribe', data => {
    if (isObject(data) && validName(data.name)) stopLog(data.name);
  });
  socket.on('disconnect', () => {
    for (const [id, terminal] of terminals) if (terminal.socketId === socket.id) stopTerminal(id);
    for (const name of logs.keys()) stopLog(name);
    pm2LogProcesses.delete(socket.id);
  });
}

module.exports = { attachSocketHandlers };
