import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { RefreshCw, Download, CheckCircle2, WifiOff, AlertTriangle, RotateCcw, Clock, X } from 'lucide-react';
import {
  checkForUpdate, getUpdateConfig, saveUpdateConfig, resetDismissals, reasonLabel, formatChecked,
  applyUpdate, fetchUpdateStatus, clearUpdateStatus,
  type UpdateCheck, type UpdateConfig, type UpdateStatus,
} from '../lib/update';
import { useToast } from '../lib/toast';
import UpdateProgress from '../components/UpdateProgress';

const DEFAULT_INSTALL_WINDOW = { start: '03:00', end: '05:00' };
const TIME_OF_DAY = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function checkHasProblem(check: UpdateCheck) {
  return !check.reachable || ['offline', 'rate-limit', 'error'].includes(check.reason ?? '');
}

export default function Settings() {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [check, setCheck] = useState<UpdateCheck | null>(null);
  const [config, setConfig] = useState<UpdateConfig | null>(null);
  const [busy, setBusy] = useState(true);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dismissing, setDismissing] = useState(false);
  const [updateAction, setUpdateAction] = useState<'confirm' | 'start' | null>(null);
  const [updating, setUpdating] = useState(false);
  const [lastRun, setLastRun] = useState<UpdateStatus | null>(null);
  const [windowDraft, setWindowDraft] = useState(DEFAULT_INSTALL_WINDOW);
  const mounted = useRef(true);
  // Checks include a config snapshot. Keep reads and writes exclusive so a
  // late check or full-config save response cannot undo a newer preference.
  const operation = useRef<'load' | 'save' | 'start' | 'dismiss' | null>(null);

  const load = useCallback(async (force = false) => {
    if (operation.current) return;
    operation.current = 'load';
    setBusy(true);
    setCheckError(null);
    setConfigError(null);
    try {
      const [result, preferences, activity] = await Promise.allSettled([
        checkForUpdate(force), getUpdateConfig(), fetchUpdateStatus(),
      ]);
      if (!mounted.current) return;

      if (result.status === 'fulfilled') {
        setCheck(result.value);
        if (force) {
          if (result.value.updateAvailable) toast.info(`Version ${result.value.latestVersion} is available`);
          else if (checkHasProblem(result.value)) toast.warning(reasonLabel(result.value));
          else if (result.value.reason === 'up-to-date') toast.success(reasonLabel(result.value));
          else toast.info(reasonLabel(result.value));
        }
      } else {
        setCheckError(errorMessage(result.reason, 'Could not check for updates'));
      }

      if (preferences.status === 'fulfilled') setConfig(preferences.value);
      else if (result.status === 'fulfilled' && result.value.config) setConfig(result.value.config);
      else setConfigError('Could not load update preferences');

      if (activity.status === 'fulfilled' && activity.value) {
        setUpdating(activity.value.running);
        setLastRun(activity.value.finishedAt ? activity.value : null);
      }
    } finally {
      operation.current = null;
      if (mounted.current) setBusy(false);
    }
  }, [toast]);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => { mounted.current = false; };
  }, [load]);

  useEffect(() => {
    if (config?.autoInstallWindow) setWindowDraft(config.autoInstallWindow);
  }, [config?.autoInstallWindow?.start, config?.autoInstallWindow?.end]);

  const startUpdate = useCallback(async () => {
    if (operation.current || updating || !check?.updateAvailable || !check.latestVersion) return;
    operation.current = 'start';
    setUpdateAction('confirm');
    try {
      const ok = await toast.confirm({
        title: `Update to v${check.latestVersion}?`,
        description: 'The panel will restart. Terminal sessions end; PM2 apps keep running. If the new version fails to start, the previous one is restored automatically.',
        confirmLabel: 'Update now',
      });
      if (!ok || !mounted.current) return;
      setUpdateAction('start');
      const result = await applyUpdate();
      if (!result.started) throw new Error('The update was not started');
      if (mounted.current) {
        setLastRun(null);
        setUpdating(true);
      }
    } catch (error) {
      if (mounted.current) toast.error(errorMessage(error, 'Could not start the update'));
    } finally {
      operation.current = null;
      if (mounted.current) setUpdateAction(null);
    }
  }, [check, toast, updating]);

  // Keep the update intent until a check resolves, and preserve unrelated
  // query parameters when consuming it.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (params.get('update') !== '1' || !check || busy || saving || updateAction) return;
    const next = new URLSearchParams(params);
    next.delete('update');
    setParams(next, { replace: true });
    if (autoStarted.current || updating || !check.updateAvailable) return;
    autoStarted.current = true;
    void startUpdate();
  }, [params, check, busy, saving, updateAction, updating, setParams, startUpdate]);

  const patch = async (patchValue: Partial<UpdateConfig>) => {
    if (operation.current || updating || !config) return;
    operation.current = 'save';
    setSaving(true);
    let refreshChannel = false;
    try {
      const next = await saveUpdateConfig(patchValue);
      if (!mounted.current) return;
      setConfig(next);
      setConfigError(null);
      if (patchValue.channel && patchValue.channel !== config.channel) {
        setCheck(null);
        refreshChannel = true;
      }
    } catch (error) {
      if (mounted.current) toast.error(errorMessage(error, 'Could not save update preferences'));
    } finally {
      operation.current = null;
      if (mounted.current) setSaving(false);
    }
    if (refreshChannel && mounted.current) void load(true);
  };

  const clearDismissals = async () => {
    if (operation.current || updating || !config) return;
    operation.current = 'save';
    setSaving(true);
    try {
      const next = await resetDismissals();
      if (mounted.current) {
        setConfig(next);
        toast.success('Update reminders reset');
      }
    } catch (error) {
      if (mounted.current) toast.error(errorMessage(error, 'Could not reset update reminders'));
    } finally {
      operation.current = null;
      if (mounted.current) setSaving(false);
    }
  };

  const dismissLastRun = async () => {
    if (operation.current || updating) return;
    operation.current = 'dismiss';
    setDismissing(true);
    try {
      await clearUpdateStatus();
      if (mounted.current) setLastRun(null);
    } catch (error) {
      if (mounted.current) toast.error(errorMessage(error, 'Could not dismiss the update result'));
    } finally {
      operation.current = null;
      if (mounted.current) setDismissing(false);
    }
  };

  const updateFinished = useCallback((status: UpdateStatus) => {
    setLastRun(status);
    // Keep successful progress mounted until its reload timer fires. Failed
    // runs return to settings with their error, rollback detail and log intact.
    if (status.ok !== true) setUpdating(false);
  }, []);

  const available = !!check?.updateAvailable && !!check.latestVersion;
  const offline = check?.reachable === false;
  const problem = !!check && checkHasProblem(check);
  const locked = busy || saving || dismissing || updateAction !== null || updating;
  const controlsDisabled = locked || !config;
  const StatusIcon = busy ? RefreshCw : checkError ? AlertTriangle : available ? Download
    : offline ? WifiOff : problem ? AlertTriangle : check?.reason === 'up-to-date' ? CheckCircle2 : Clock;
  const statusTone = checkError || problem ? 'text-warning'
    : available || check?.reason === 'up-to-date' ? 'text-accent' : 'text-muted';
  const windowInvalid = !TIME_OF_DAY.test(windowDraft.start)
    || !TIME_OF_DAY.test(windowDraft.end) || windowDraft.start === windowDraft.end;
  const windowChanged = !!config?.autoInstallWindow && (
    config.autoInstallWindow.start !== windowDraft.start || config.autoInstallWindow.end !== windowDraft.end
  );

  return (
    <div className="page-shell">
      <header className="page-head">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-sub">Panel updates, automatic installs, and check frequency</p>
        </div>
      </header>

      <section className="card" aria-labelledby="updates-title">
        <div className="card-head">
          <h2 id="updates-title" className="card-title">Updates</h2>
          <button type="button" onClick={() => void load(true)} disabled={locked} className="btn btn-quiet btn-sm">
            <RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin motion-reduce:animate-none' : ''}`} strokeWidth={1.5} aria-hidden="true" />
            {busy ? 'Checking…' : checkError ? 'Retry check' : 'Check now'}
          </button>
        </div>

        <div className="card-body space-y-6">
          {updating ? (
            <UpdateProgress onDone={updateFinished} onIdle={() => setUpdating(false)} />
          ) : (
            <>
              <div className="flex items-start gap-3">
                <StatusIcon className={`mt-1 h-4 w-4 shrink-0 ${busy ? 'text-muted animate-spin motion-reduce:animate-none' : statusTone}`} strokeWidth={1.5} aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <div className="text-body text-ink" role="status" aria-live="polite">
                    {busy ? 'Checking for panel updates…' : checkError ? 'Update check unavailable'
                      : available ? `Version ${check.latestVersion} is available`
                      : check ? reasonLabel(check) : 'No update check available'}
                  </div>
                  {checkError && <p className="mt-1 break-words text-meta text-muted">{checkError}</p>}
                  <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-label text-muted tabular-nums">
                    <span>Installed {check ? `v${check.currentVersion}` : '—'}</span>
                    <span title={check?.checkedAt ? new Date(check.checkedAt).toLocaleString() : undefined}>
                      {checkError ? 'Last checked' : 'Checked'} {formatChecked(check?.checkedAt)}
                    </span>
                    {check?.source && <span>Via GitHub {check.source}</span>}
                  </div>
                  {checkError && (
                    <button type="button" disabled={locked} onClick={() => void load(true)} className="btn btn-quiet btn-sm mt-3">
                      <RefreshCw className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                      Retry update check
                    </button>
                  )}
                </div>
              </div>

              {available && !checkError && !busy && (
                <div className="flex flex-wrap items-center gap-4">
                  <button type="button" onClick={() => void startUpdate()} disabled={locked} className="btn btn-primary">
                    <Download className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                    {updateAction === 'start' ? 'Starting update…' : `Update to v${check.latestVersion}`}
                  </button>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-meta text-muted">
                    {!!check.commitCount && <span>{check.commitCount} commit{check.commitCount === 1 ? '' : 's'} since v{check.currentVersion}</span>}
                    {check.releaseUrl && <a href={check.releaseUrl} target="_blank" rel="noopener noreferrer" className="text-ink underline decoration-line-strong underline-offset-4 hover:text-accent">View changes<span className="sr-only"> (opens in a new tab)</span></a>}
                  </div>
                </div>
              )}

              {lastRun && !lastRun.running && (
                <div className="space-y-3 rounded-control border border-line bg-raised p-4">
                  <div className="flex items-start gap-3">
                    {lastRun.ok === true
                      ? <CheckCircle2 className="mt-1 h-4 w-4 shrink-0 text-accent" strokeWidth={1.5} aria-hidden="true" />
                      : <AlertTriangle className="mt-1 h-4 w-4 shrink-0 text-warning" strokeWidth={1.5} aria-hidden="true" />}
                    <div className="min-w-0 flex-1">
                      <p className="text-body text-ink">{lastRun.ok === true ? 'Last update completed' : lastRun.ok === false ? 'Last update failed' : 'Last update result'}</p>
                      {lastRun.message && <p className="mt-1 break-words text-meta text-muted">{lastRun.message}</p>}
                      {lastRun.finishedAt && <time dateTime={new Date(lastRun.finishedAt).toISOString()} className="mt-2 block font-mono text-label text-muted tabular-nums">{new Date(lastRun.finishedAt).toLocaleString()}</time>}
                    </div>
                    <button type="button" onClick={() => void dismissLastRun()} disabled={locked} className="btn-icon" aria-label="Dismiss last update result">
                      <X className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                    </button>
                  </div>
                  {lastRun.error && <p className="break-words text-meta text-danger">{lastRun.error}</p>}
                  {lastRun.rolledBack && <p className="flex items-start gap-2 text-meta text-muted"><RotateCcw className="mt-1 h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />The previous version was restored automatically</p>}
                  {!!lastRun.log?.length && <details className="text-label"><summary className="cursor-pointer text-muted hover:text-ink">Show update log</summary><pre className="mt-3 max-h-56 overflow-auto rounded-control border border-line bg-canvas p-3 font-mono leading-relaxed text-muted">{lastRun.log.join('\n')}</pre></details>}
                </div>
              )}

              <div className="border-t border-line pt-6">
                <div className="mb-4 flex items-center justify-between gap-3">
                  <h3 className="text-body font-medium text-ink">Update preferences</h3>
                  <span className="text-label text-muted" role="status" aria-live="polite">{saving ? 'Saving…' : busy ? 'Loading…' : ''}</span>
                </div>
                {configError && <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-control border border-line bg-raised p-3"><p className="text-meta text-warning" role="alert">{configError}</p><button type="button" disabled={locked} onClick={() => void load()} className="btn btn-quiet btn-sm">Retry preferences</button></div>}
                <fieldset disabled={controlsDisabled} className="min-w-0 space-y-4 disabled:opacity-60">
                  <legend className="sr-only">Panel update preferences</legend>
                  <label className="setting-row cursor-pointer">
                    <span className="min-w-0"><span className="block text-body text-ink">Check for updates automatically</span><span className="mt-1 block text-label text-muted">Look for new versions in the background</span></span>
                    <input type="checkbox" checked={config?.enabled ?? false} onChange={e => void patch({ enabled: e.target.checked })} className="h-4 w-4 shrink-0 accent-accent" />
                  </label>
                  <label className="setting-row">
                    <span className="min-w-0"><span className="block text-body text-ink">Check every</span><span className="mt-1 block text-label text-muted">Time between background checks</span></span>
                    <select value={config?.checkIntervalHours ?? 6} onChange={e => void patch({ checkIntervalHours: Number(e.target.value) })} className="field w-full shrink-0 sm:w-36">
                      {[1, 6, 12, 24, 168].map(hours => <option key={hours} value={hours}>{hours === 168 ? '1 week' : `${hours} hour${hours === 1 ? '' : 's'}`}</option>)}
                    </select>
                  </label>
                  <label className="setting-row">
                    <span className="min-w-0"><span className="block text-body text-ink">Channel</span><span className="mt-1 block text-label text-muted">Beta includes prereleases</span></span>
                    <select value={config?.channel ?? 'stable'} onChange={e => void patch({ channel: e.target.value as 'stable' | 'beta' })} className="field w-full shrink-0 sm:w-36"><option value="stable">Stable</option><option value="beta">Beta</option></select>
                  </label>
                  <label className="setting-row cursor-pointer">
                    <span className="min-w-0"><span className="block text-body text-ink">Install updates automatically</span><span className="mt-1 block max-w-xl text-label text-muted">Downloads, verifies, and restarts the panel. Restores the previous version if startup fails. Prereleases require a manual update.</span>{config && !config.enabled && <span className="mt-1 block text-label text-muted">Automatic installs are paused while background checks are off</span>}</span>
                    <input type="checkbox" checked={config?.autoInstall ?? false} onChange={e => void patch({ autoInstall: e.target.checked })} className="h-4 w-4 shrink-0 accent-accent" />
                  </label>
                  {config?.autoInstall && (
                    <div className="setting-row">
                      <div className="min-w-0"><span className="block text-body text-ink">Only between</span><p id="install-window-help" className="mt-1 max-w-xl text-label text-muted">Restrict unattended restarts to a maintenance window. Leave off to install when a version is found.</p></div>
                      <form onSubmit={e => { e.preventDefault(); if (!windowInvalid && windowChanged) void patch({ autoInstallWindow: windowDraft }); }} className="w-full min-w-0 space-y-3 sm:w-72 sm:shrink-0">
                        <label className="flex items-center gap-2 text-meta text-ink"><input type="checkbox" checked={!!config.autoInstallWindow} aria-describedby="install-window-help" onChange={e => void patch({ autoInstallWindow: e.target.checked ? (windowInvalid ? DEFAULT_INSTALL_WINDOW : windowDraft) : null })} className="h-4 w-4 shrink-0 accent-accent" />Use a time window</label>
                        <div className="grid grid-cols-2 gap-3">
                          <label className="min-w-0"><span className="mb-2 block text-label text-muted">Start time</span><input type="time" required value={windowDraft.start} disabled={!config.autoInstallWindow} onChange={e => setWindowDraft(value => ({ ...value, start: e.target.value }))} aria-describedby="install-window-timezone" className="field min-w-0 font-mono tabular-nums" /></label>
                          <label className="min-w-0"><span className="mb-2 block text-label text-muted">End time</span><input type="time" required value={windowDraft.end} disabled={!config.autoInstallWindow} onChange={e => setWindowDraft(value => ({ ...value, end: e.target.value }))} aria-describedby="install-window-timezone" className="field min-w-0 font-mono tabular-nums" /></label>
                        </div>
                        <p id="install-window-timezone" className="text-label text-muted">Server local time · can cross midnight</p>
                        {config.autoInstallWindow && windowInvalid && <p className="text-label text-warning" role="status">Choose a valid start and end time that differ</p>}
                        {config.autoInstallWindow && windowChanged && <button type="submit" disabled={windowInvalid} className="btn btn-quiet btn-sm">Save time window</button>}
                      </form>
                    </div>
                  )}
                  {(config?.snoozedUntil || config?.skippedVersion) && (
                    <div className="setting-row">
                      <span className="min-w-0"><span className="block text-body text-ink">Reminders paused</span><span className="mt-1 block text-label text-muted">{config.skippedVersion && `Skipping v${config.skippedVersion}. `}{config.snoozedUntil && `Snoozed until ${new Date(config.snoozedUntil).toLocaleString()}`}</span></span>
                      <button type="button" onClick={() => void clearDismissals()} className="btn btn-quiet btn-sm shrink-0"><RotateCcw className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />Reset reminders</button>
                    </div>
                  )}
                </fieldset>
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
