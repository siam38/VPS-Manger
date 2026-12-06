const fs = require('fs');
const path = require('path');
const os = require('os');

const changing = new Set();
const runtimeKeys = ['pm_id', 'pid', 'status', 'pm_uptime', 'created_at', 'restart_time', 'unstable_restarts', 'prev_restart_delay', 'axm_actions', 'axm_monitor', 'axm_options', 'axm_dynamic', 'node_version', 'version', 'vizion_running', 'unique_id', 'pm_exec_path', 'pm_cwd', 'exec_interpreter'];

function ecosystemFor(app) {
  const config = JSON.parse(JSON.stringify(app.pm2_env || {}));
  const script = config.pm_exec_path;
  const cwd = config.pm_cwd || config.cwd;
  const interpreter = config.exec_interpreter || config.interpreter || 'node';
  if (typeof script !== 'string' || !script) throw Object.assign(new Error('Original app configuration is incomplete'), { status: 409 });
  for (const key of runtimeKeys) delete config[key];
  return { ...config, name: app.name, script, cwd, interpreter, exec_mode: String(config.exec_mode || 'fork').replace('_mode', ''), env: { ...(config.env || {}) } };
}

async function setSmartRestart({ name, enabled }, { run, io = fs.promises, tmpdir = os.tmpdir() }) {
  if (typeof name !== 'string' || !name || name === 'all' || /^\d+$/.test(name) || /^\/.*\/[a-z]*$/i.test(name) || name.length > 200 || /^-/.test(name) || /[\0\r\n]/.test(name) || typeof enabled !== 'boolean') throw Object.assign(new Error('Valid, unambiguous app name and boolean enabled required'), { status: 400 });
  if (changing.has(name)) throw Object.assign(new Error('An app configuration change is already running'), { status: 409 });
  changing.add(name);
  let directory;
  let retainBackup = false;
  try {
    const { stdout } = await run('pm2', ['jlist']);
    const apps = JSON.parse(stdout || '[]');
    const app = apps.find(candidate => candidate.name === name);
    if (!app) throw Object.assign(new Error('App not found'), { status: 404 });
    const original = ecosystemFor(app);
    const replacement = JSON.parse(JSON.stringify(original));
    if (enabled) replacement.env.PANEL_SMART_RESTART = 'true';
    else { delete replacement.env.PANEL_SMART_RESTART; delete replacement.PANEL_SMART_RESTART; }
    directory = await io.mkdtemp(path.join(tmpdir, 'panel-pm2-recovery-'));
    const backup = path.join(directory, 'original.json');
    const changed = path.join(directory, 'replacement.json');
    await io.writeFile(backup, JSON.stringify({ apps: [original] }), { mode: 0o600, flag: 'wx' });
    await io.writeFile(changed, JSON.stringify({ apps: [replacement] }), { mode: 0o600, flag: 'wx' });
    try { await run('pm2', ['delete', name]); }
    catch { return { success: false, error: 'Unable to remove the existing app; replacement was not started', restored: null }; }
    try { await run('pm2', ['start', changed]); }
    catch {
      // A failed PM2 start may have partially registered instances. Remove those
      // before restoring, then verify the original command result independently.
      try { await run('pm2', ['delete', name]); } catch {}
      let restored = false;
      try {
        await run('pm2', ['start', backup]);
        if (app.pm2_env?.status === 'stopped') await run('pm2', ['stop', name]);
        restored = true;
      } catch { retainBackup = true; }
      return {
        success: false, restored,
        error: restored ? 'Replacement failed; the original app configuration was restored' : 'Replacement failed and the original app could not be restored; recovery configuration was retained',
        ...(restored ? {} : { recoveryConfig: backup }),
      };
    }
    if (app.pm2_env?.status === 'stopped') {
      try { await run('pm2', ['stop', name]); }
      catch { return { success: false, error: 'Configuration changed, but the originally stopped app could not be stopped again', smart_restart: enabled }; }
    }
    let savedForBoot = false;
    let saveError;
    try { await run('pm2', ['save']); savedForBoot = true; }
    catch { saveError = 'App configuration changed, but the PM2 process list could not be saved'; }
    return { success: true, name, smart_restart: enabled, savedForBoot, ...(saveError ? { saveError } : {}) };
  } finally {
    changing.delete(name);
    if (directory && !retainBackup) {
      for (const filename of ['original.json', 'replacement.json']) { try { await io.unlink(path.join(directory, filename)); } catch {} }
      try { await io.rmdir(directory); } catch {}
    }
  }
}

module.exports = { setSmartRestart, ecosystemFor };
