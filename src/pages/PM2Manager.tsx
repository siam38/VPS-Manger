import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Boxes, ChevronRight, Plus, Power, RefreshCw } from 'lucide-react';
import { apiGet, apiPost } from '../lib/api';
import { getSocket } from '../lib/socket';
import { useToast } from '../lib/toast';
import {
  type PM2App, type BootStatus, type LogLine,
  parseLogLevel, stripAnsi,
} from '../lib/pm2';
import { SummaryBar } from '../components/pm2/SummaryBar';
import { AppRow } from '../components/pm2/AppRow';
import { LogPanel } from '../components/pm2/LogPanel';
import { BootPanel } from '../components/pm2/BootPanel';
import { AppDetailSheet } from '../components/pm2/AppDetailSheet';
import { NewAppWizard } from '../components/pm2/NewAppWizard';

const MAX_LOG_LINES = 2000;

/**
 * PM2 section.
 *
 * Previously 1,460 lines holding four components, two competing notification
 * systems, a module-level log-id counter and a polling loop that swallowed
 * every error. The pieces now live in src/components/pm2/ and this file is
 * only orchestration: load, poll, stream logs, route to panels.
 */
export default function PM2Manager() {
  const toast = useToast();

  const [apps, setApps] = useState<PM2App[]>([]);
  const [boot, setBoot] = useState<BootStatus | null>(null);
  const [bootLoading, setBootLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);
  const bootRequest = useRef(0);
  const listRequest = useRef(0);
  const [loading, setLoading] = useState(true);
  const [staleError, setStaleError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Record<string, string>>({});
  const actionLocks = useRef(new Set<string>());
  const saveLock = useRef(false);
  const [savingList, setSavingList] = useState(false);

  const [logApp, setLogApp] = useState<string | null>(null);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [logError, setLogError] = useState<string | null>(null);
  const [logConnected, setLogConnected] = useState(false);
  const [logAttempt, setLogAttempt] = useState(0);
  const lastLogName = useRef<string | null>(null);
  const [detailApp, setDetailApp] = useState<string | null>(null);
  const [showWizard, setShowWizard] = useState(false);
  const [showBoot, setShowBoot] = useState(false);

  const socketRef = useRef(getSocket());
  // Per-instance, not module scope. A module-level counter is shared across
  // every mount, so remounting the page collided ids and produced duplicate
  // React keys in the log list.
  const logSeq = useRef(0);

  /* ── Data ─────────────────────────────────────────────────────────── */

  const load = useCallback(async (opts: { quiet?: boolean } = {}) => {
    const request = ++listRequest.current;
    if (!opts.quiet) setLoading(true);
    try {
      const data = await apiGet<PM2App[]>('/api/pm2/list');
      if (request !== listRequest.current) return;
      if (!Array.isArray(data)) throw new Error('The server returned an invalid application list');
      setApps(data);
      setStaleError(null);
    } catch (e: any) {
      // The old version did `catch {}` here, so a dead panel looked exactly
      // like a healthy one with stale numbers.
      if (request === listRequest.current) setStaleError(e?.message || 'Could not reach the server');
    } finally {
      if (request === listRequest.current) setLoading(false);
    }
  }, []);

  const loadBoot = useCallback(async () => {
    const request = ++bootRequest.current;
    setBootLoading(true);
    try {
      const data = await apiGet<BootStatus>('/api/pm2/boot-status');
      if (request !== bootRequest.current) return;
      setBoot(data);
      setBootError(null);
    } catch (e: unknown) {
      if (request === bootRequest.current) setBootError(e instanceof Error ? e.message : 'Could not load boot status');
    } finally {
      if (request === bootRequest.current) setBootLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    loadBoot();
    const iv = setInterval(() => load({ quiet: true }), 5000);
    return () => { clearInterval(iv); listRequest.current += 1; bootRequest.current += 1; };
  }, [load, loadBoot]);

  /* ── Log stream ───────────────────────────────────────────────────── */

  useEffect(() => {
    if (!logApp) { lastLogName.current = null; return; }
    const socket = socketRef.current;
    if (lastLogName.current !== logApp) { setLogs([]); logSeq.current = 0; }
    lastLogName.current = logApp;
    setLogError(null);
    setLogConnected(socket.connected);

    const subscribe = () => {
      setLogConnected(true);
      setLogError(null);
      socket.emit('pm2:logs:subscribe', { name: logApp });
    };
    const onData = (data: { name?: string; data?: string; stream?: string } | null) => {
      if (!data || data.name !== logApp || typeof data.data !== 'string') return;
      const stamp = new Date().toLocaleTimeString('en-GB', { hour12: false });
      const lines = data.data.split('\n').filter(Boolean).map<LogLine>(text => {
        const seq = ++logSeq.current;
        return { id: seq, seq, text, stream: data.stream === 'err' ? 'err' : 'out', timestamp: stamp, level: parseLogLevel(stripAnsi(text)) };
      });
      setLogConnected(true);
      setLogError(null);
      setLogs(prev => {
        const next = prev.concat(lines);
        return next.length > MAX_LOG_LINES ? next.slice(-MAX_LOG_LINES) : next;
      });
    };
    const onError = (data: { name?: string; error?: string } | null) => {
      if (data?.name === logApp) setLogError(typeof data.error === 'string' ? data.error : 'The log stream failed');
    };
    const onDisconnect = () => { setLogConnected(false); setLogError('Connection lost. Reconnecting…'); };
    const onConnectError = () => { setLogConnected(false); setLogError('Could not connect to the log stream'); };
    socket.on('pm2:logs:data', onData);
    socket.on('pm2:logs:error', onError);
    socket.on('connect', subscribe);
    socket.on('disconnect', onDisconnect);
    socket.on('connect_error', onConnectError);
    if (socket.connected) subscribe();
    return () => {
      socket.emit('pm2:logs:unsubscribe', { name: logApp });
      socket.off('pm2:logs:data', onData);
      socket.off('pm2:logs:error', onError);
      socket.off('connect', subscribe);
      socket.off('disconnect', onDisconnect);
      socket.off('connect_error', onConnectError);
    };
  }, [logApp, logAttempt]);

  /* ── Actions ──────────────────────────────────────────────────────── */

  const act = useCallback(async (
    name: string,
    action: 'start' | 'stop' | 'restart' | 'delete',
  ) => {
    if (actionLocks.current.has(name)) return;
    actionLocks.current.add(name);
    try {
      if (action === 'delete' && !await toast.confirm({ title: `Delete ${name}?`, description: 'Removes the app from PM2. Files on disk are untouched.', confirmLabel: 'Delete', danger: true })) return;
      setBusy(current => ({ ...current, [name]: action }));
      await apiPost(`/api/pm2/${action}`, { name_or_id: name });
      await Promise.all([load({ quiet: true }), loadBoot()]);
    } catch (e: any) {
      toast.error({ title: `Could not ${action} ${name}`, description: e.message });
    } finally {
      actionLocks.current.delete(name);
      setBusy(current => { const next = { ...current }; delete next[name]; return next; });
    }
  }, [toast, load, loadBoot]);

  const saveList = useCallback(async () => {
    if (saveLock.current) return;
    saveLock.current = true;
    setSavingList(true);
    try {
      await apiPost('/api/pm2/save', {});
      toast.success({ title: 'Process list saved', description: !boot || bootError ? 'Check Boot settings to verify automatic restoration after a reboot.' : boot.daemonAtBoot ? 'PM2 can restore this list when the server starts.' : 'Enable PM2 boot start to restore this list after a reboot.' });
      await loadBoot();
    } catch (e: any) {
      toast.error({ title: 'Save failed', description: e.message });
    } finally {
      saveLock.current = false;
      setSavingList(false);
    }
  }, [toast, loadBoot, boot?.daemonAtBoot, bootError]);

  /* Apps running but absent from the saved dump — they vanish on reboot and
     nothing in the old UI said so. */
  const unsaved = boot?.dumpExists
    ? apps.filter(a => !boot.savedApps.includes(a.name)).map(a => a.name)
    : [];
  const bootRisk = !!boot && (!boot.daemonAtBoot || !boot.dumpExists || unsaved.length > 0);

  return (
    <div className="page-shell h-full flex flex-col gap-6">
      {/* ── Header ─────────────────────────────────────────────────── */}
      <header className="page-head shrink-0">
        <div className="min-w-0 flex-1 max-sm:basis-full">
          <h1 className="page-title">Applications</h1>
          <p className="page-sub">
            {loading && !apps.length
              ? 'Loading…'
              : `${apps.length} managed by PM2`}
          </p>
        </div>

        {/* Boot control carries its own state. As a bare icon+label there was
           no way to know whether persistence was on without opening the
           panel, so people clicked it just to find out. */}
        <button
          onClick={() => setShowBoot(true)}
          className={`btn btn-quiet ${bootRisk || bootError ? '!text-warning' : ''}`}
          title={
            bootError ? 'Boot status unavailable — open to retry' : bootLoading ? 'Checking boot status' : bootRisk
              ? 'Apps are not fully configured to restart after a reboot'
              : 'Apps will restart after a reboot'
          }
        >
          <Power className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
          <span>Boot settings</span>
          {boot && !bootRisk && !bootError && (
            <span className="w-2 h-2 rounded-full bg-accent shrink-0" aria-hidden="true" />
          )}
          {bootRisk && (
            <span className="w-2 h-2 rounded-full bg-warning shrink-0" aria-hidden="true" />
          )}
        </button>

        <button
          onClick={() => { load(); loadBoot(); }}
          disabled={loading} className="btn-icon"
          aria-label="Refresh"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.5} aria-hidden="true" />
        </button>

        {apps.length > 0 && (
          <button onClick={() => setShowWizard(true)} className="btn btn-primary">
            <Plus className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
            <span>New app</span>
          </button>
        )}
      </header>

      {/* ── Body ───────────────────────────────────────────────────── */}
      <div
        className={`min-h-0 flex-1 overflow-auto space-y-4 ${
          // Keep the last row clear of the docked log panel. The dock is 55vh
          // on small screens and 42vh from md up — one hardcoded value cannot
          // match both, so this tracks the same breakpoint the panel uses.
          logApp ? 'pb-[calc(55vh+1rem)] md:pb-[calc(42vh+1rem)]' : ''
        }`}
      >
        {loading && !apps.length && !staleError && <p role="status" className="card p-8 text-body text-muted">Loading applications…</p>}

        {bootError && !showBoot && <div role="status" className="card flex flex-wrap items-center gap-3 p-4"><p className="flex-1 text-body text-muted">Boot status unavailable: {bootError}</p><button onClick={() => void loadBoot()} disabled={bootLoading} className="btn btn-sm btn-quiet">Retry boot status</button></div>}

        {staleError && (
          <div role="alert" className="flex items-start gap-3 rounded-card border border-danger/25 bg-danger/5 p-4">
            <AlertTriangle className="w-4 h-4 text-danger shrink-0 mt-1" strokeWidth={1.5} aria-hidden="true" />
            <div className="min-w-0">
              <p className="text-body font-medium text-danger">Not receiving updates</p>
              <p className="text-meta text-muted mt-1">
                {staleError}. The list below may be out of date.
              </p>
            </div>
            <button onClick={() => load()} className="btn btn-sm btn-quiet ml-auto shrink-0">Retry</button>
          </div>
        )}

        {/* Boot risk banner. The single most consequential thing the old page
            never told you: these apps are not coming back after a reboot. */}
        {bootRisk && apps.length > 0 && (
          <button
            onClick={() => setShowBoot(true)}
            className="group w-full flex items-start gap-3 rounded-card border border-warning/25 bg-warning/5 p-3 text-left hover:border-warning/40 hover:bg-warning/[0.08] transition-colors"
          >
            <Power className="w-4 h-4 text-warning shrink-0 mt-1" strokeWidth={1.5} aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block text-body font-medium text-warning">
                {!boot?.daemonAtBoot
                  ? 'Apps will not restart after a reboot'
                  : `${unsaved.length} app${unsaved.length === 1 ? '' : 's'} not saved for boot`}
              </span>
              <span className="block text-meta text-muted mt-1">
                {!boot?.daemonAtBoot
                  ? 'PM2 is not configured to start when this machine boots.'
                  : unsaved.slice(0, 4).join(', ') + (unsaved.length > 4 ? '…' : '')}
              </span>
            </span>
            {/* The banner is the only place that tells you apps will not
                survive a reboot, so it has to carry a visible way out. As a
                muted sentence ending in a full stop it read as a dead
                instruction with nowhere to go. */}
            <span className="btn btn-sm btn-quiet !text-warning shrink-0 pointer-events-none group-hover:bg-warning/10">
              Review setup
              <ChevronRight className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
            </span>
          </button>
        )}

        {apps.length > 0 && <SummaryBar apps={apps} />}

        {!loading && apps.length === 0 && !staleError && (
          <div className="empty">
            <Boxes className="w-9 h-9 text-muted mb-1" strokeWidth={1.25} aria-hidden="true" />
            <p className="empty-title">No applications yet</p>
            <p className="empty-sub">
              PM2 keeps processes alive, restarts them when they crash, and can bring them
              back after a reboot. Add one, or restore a previously saved list.
            </p>
            <div className="flex flex-wrap gap-2 justify-center mt-4">
              <button onClick={() => setShowWizard(true)} className="btn btn-primary">
                <Plus className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" /> Add application
              </button>
              {boot?.dumpExists && (
                <button onClick={() => setShowBoot(true)} className="btn btn-quiet">
                  <Power className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" /> Restore saved
                </button>
              )}
            </div>
          </div>
        )}

        {apps.map(app => (
          <AppRow
            key={app.pm_id}
            app={app}
            boot={boot}
            busy={busy[app.name] || ''}
            hostBootBroken={!boot || !!bootError || !boot.daemonAtBoot}
            logsOpen={logApp === app.name}
            onLogs={() => setLogApp(cur => (cur === app.name ? null : app.name))}
            onDetail={() => setDetailApp(app.name)}
            onAction={a => act(app.name, a)}
          />
        ))}
      </div>

      {/* ── Overlays ───────────────────────────────────────────────── */}
      {logApp && (
        <LogPanel
          appName={logApp}
          error={logError}
          connected={logConnected}
          onRetry={() => { if (!socketRef.current.connected) socketRef.current.connect(); setLogAttempt(attempt => attempt + 1); }}
          lines={logs}
          onClear={() => setLogs([])}
          onClose={() => setLogApp(null)}
        />
      )}

      {showBoot && (
        <BootPanel
          boot={boot}
          loading={bootLoading}
          error={bootError}
          onRetry={loadBoot}
          apps={apps.map(a => a.name)}
          onClose={() => setShowBoot(false)}
          onChanged={() => { void loadBoot(); void load({ quiet: true }); }}
        />
      )}

      {detailApp && (
        <AppDetailSheet
          appName={detailApp}
          boot={boot}
          onClose={() => setDetailApp(null)}
          onAction={() => { load({ quiet: true }); loadBoot(); }}
          onSaveBoot={saveList}
        />
      )}

      {showWizard && (
        <NewAppWizard
          onClose={() => setShowWizard(false)}
          onCreated={() => { load(); loadBoot(); }}
        />
      )}
    </div>
  );
}
