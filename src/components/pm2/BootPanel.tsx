import { useRef, useState } from 'react';
import {
  AlertTriangle, CheckCircle2, HardDriveDownload, Info, Loader2, Power, Save, X,
} from 'lucide-react';
import Modal from '../Modal';
import { apiPost } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { type BootStatus, formatWhen } from '../../lib/pm2';

interface Props {
  boot: BootStatus | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  apps: string[];
  onClose: () => void;
  onChanged: () => void;
}

/**
 * Boot persistence.
 *
 * "Will my apps come back after a reboot?" is three separate questions, and
 * the old UI answered none of them. It had a single `Startup` button that
 * shelled out to `pm2 startup` and reported success unconditionally — even on
 * a host with no systemd, where the unit it writes can never run.
 *
 * The three layers, stated separately because conflating them is exactly how
 * people lose processes:
 *
 *   1. Does the PM2 daemon start at boot?      (init-system level)
 *   2. Is the process list saved to disk?      (`pm2 save` → dump file)
 *   3. Does an app restart when it crashes?    (per-app autorestart — NOT boot)
 *
 * Both 1 and 2 must be true or nothing comes back. The panel now says which
 * one is missing instead of showing a green checkmark and hoping.
 */
export function BootPanel({ boot, loading, error, onRetry, apps, onClose, onChanged }: Props) {
  const toast = useToast();
  const [busy, setBusy] = useState('');
  const actionLock = useRef(false);

  const setBoot = async (enabled: boolean) => {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy(enabled ? 'enable' : 'disable');
    try {
      await apiPost('/api/pm2/boot-config', { enabled });
      toast.success({
        title: enabled ? 'Boot start enabled' : 'Boot start disabled',
        description: enabled
          ? 'PM2 will start at boot. Save the process list to choose which apps are restored.'
          : 'PM2 will no longer start automatically.',
      });
      onChanged();
    } catch (e: any) {
      toast.error({ title: 'Could not change boot configuration', description: e.message });
    }
    actionLock.current = false;
    setBusy('');
  };

  const save = async () => {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy('save');
    try {
      await apiPost('/api/pm2/save', {});
      toast.success({
        title: 'Process list saved',
        description: boot?.daemonAtBoot ? 'PM2 can restore this list when the server starts.' : 'Enable PM2 boot start to restore this list after a reboot.',
      });
      onChanged();
    } catch (e: any) {
      toast.error({ title: 'Save failed', description: e.message });
    }
    actionLock.current = false;
    setBusy('');
  };

  const resurrect = async () => {
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy('resurrect');
    try {
      await apiPost('/api/pm2/resurrect', {});
      toast.success({ title: 'Saved apps restored' });
      onChanged();
    } catch (e: any) {
      toast.error({ title: 'Restore failed', description: e.message });
    }
    actionLock.current = false;
    setBusy('');
  };

  // Apps running right now that are absent from the dump — these are the ones
  // that silently vanish on reboot, and nothing used to tell you.
  const unsaved = boot ? apps.filter(a => !boot.savedApps.includes(a)) : [];
  const ready = !!boot?.daemonAtBoot && !!boot?.dumpExists && unsaved.length === 0;

  return (
    <Modal title="Start on boot" description="Restore the saved process list after a reboot" onClose={() => { if (!actionLock.current) onClose(); }} className="max-w-lg">
        <div className="flex-1 overflow-auto px-6 pb-6 space-y-4">
          {error && <div role="alert" className="rounded-card border border-danger/25 bg-danger/5 p-4 space-y-3"><p className="text-body text-danger">Could not load boot status</p><p className="text-body text-muted">{error}{boot ? ". Showing the last received status." : ""}</p><button onClick={onRetry} disabled={loading} className="btn btn-quiet">Retry</button></div>}
          {!boot && loading ? (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="w-4 h-4 text-accent animate-spin" aria-hidden="true" />
            </div>
          ) : boot ? (
            <>
              {/* Overall verdict, in plain words rather than a checkmark. */}
              <div className={`rounded-card border p-4 ${
                ready ? 'border-accent/25 bg-accent/5' : 'border-warning/25 bg-warning/5'
              }`}>
                <div className="flex items-start gap-3">
                  {ready
                    ? <CheckCircle2 className="w-4 h-4 text-accent shrink-0 mt-1" strokeWidth={1.5} aria-hidden="true" />
                    : <AlertTriangle className="w-4 h-4 text-warning shrink-0 mt-1" strokeWidth={1.5} aria-hidden="true" />}
                  <div className="min-w-0">
                    <p className={`text-body font-medium ${ready ? 'text-accent' : 'text-warning'}`}>
                      {ready
                        ? 'Your apps will come back after a reboot'
                        : 'Some apps will not restart after a reboot'}
                    </p>
                    {!ready && (
                      <p className="text-meta text-muted mt-1">
                        {!boot.daemonAtBoot
                          ? 'PM2 itself is not configured to start at boot.'
                          : !boot.dumpExists
                            ? 'No process list has been saved yet.'
                            : `${unsaved.length} running app${unsaved.length === 1 ? ' is' : 's are'} not in the saved list.`}
                      </p>
                    )}
                  </div>
                </div>
              </div>

              {/* Layer 1 — the daemon */}
              <Section
                n={1}
                title="PM2 starts at boot"
                done={boot.daemonAtBoot}
                detail={
                  boot.daemonAtBoot
                    ? `Configured via ${boot.method === 'systemd' ? 'a systemd unit' : 'an @reboot cron entry'}.`
                    : 'Nothing currently starts the PM2 daemon when this machine boots.'
                }
              >
                {boot.canConfigure ? (
                  <button
                    onClick={() => setBoot(!boot.daemonAtBoot)}
                    disabled={!!busy || loading || !!error}
                    className={`btn btn-sm ${boot.daemonAtBoot ? 'btn-quiet' : 'btn-primary'}`}
                  >
                    {busy === 'enable' || busy === 'disable'
                      ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                      : <Power className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />}
                    {boot.daemonAtBoot ? 'Disable' : 'Enable'}
                  </button>
                ) : (
                  <span className="text-label text-subtle">Unavailable on this host</span>
                )}
              </Section>

              {/* Layer 2 — the dump file */}
              <Section
                n={2}
                title="Process list saved"
                done={boot.dumpExists && unsaved.length === 0}
                detail={
                  boot.dumpExists
                    ? `${boot.savedApps.length} app${boot.savedApps.length === 1 ? '' : 's'} saved · ${formatWhen(boot.dumpSavedAt)}`
                    : 'Never saved. A reboot would restore nothing.'
                }
              >
                <button onClick={save} disabled={!!busy || loading || !!error} className="btn btn-sm btn-primary">
                  {busy === 'save'
                    ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    : <Save className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />}
                  Save now
                </button>
              </Section>

              {unsaved.length > 0 && (
                <div className="rounded-card border border-line bg-surface p-3">
                  <p className="eyebrow mb-2">Running but not saved</p>
                  <div className="flex flex-wrap gap-2">
                    {unsaved.map(n => (
                      <span key={n} className="pill pill-warn font-mono">{n}</span>
                    ))}
                  </div>
                  <p className="text-meta text-muted mt-2">
                    These are running now but absent from the saved list, so a reboot would lose them.
                    Save to include them.
                  </p>
                </div>
              )}

              {boot.savedApps.length > 0 && (
                <div className="rounded-card border border-line bg-surface p-3">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <p className="eyebrow">Saved list</p>
                    <button onClick={resurrect} disabled={!!busy || loading || !!error} className="btn btn-sm btn-quiet">
                      {busy === 'resurrect'
                        ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                        : <HardDriveDownload className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />}
                      Restore now
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {boot.savedApps.map(n => (
                      <span key={n} className="pill pill-neutral font-mono">{n}</span>
                    ))}
                  </div>
                </div>
              )}

              {/* Host reality. This is where we refuse to pretend. */}
              {boot.warnings.length > 0 && (
                <div className="rounded-card border border-line bg-surface p-3 space-y-2">
                  <p className="eyebrow flex items-center gap-2">
                    <Info className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                    About this host
                  </p>
                  {boot.warnings.map((w, i) => (
                    <p key={i} className="text-meta text-muted leading-relaxed">{w}</p>
                  ))}
                </div>
              )}

              <dl className="rounded-card border border-line bg-surface divide-y divide-line/70">
                <Row k="Init system" v={boot.init === 'systemd' ? 'systemd' : `${boot.init} (PID 1: ${boot.pid1 || '?'})`} />
                <Row k="Boot method" v={boot.method === 'none' ? 'not configured' : boot.method} />
                <Row k="PM2_HOME" v={boot.pm2Home} />
                {boot.pm2HomeMismatch && <Row k="Expected" v={boot.expectedPm2Home} warn />}
              </dl>
            </>
          ) : null}
        </div>
    </Modal>
  );
}

function Section({
  n, title, done, detail, children,
}: {
  n: number; title: string; done: boolean; detail: string; children: React.ReactNode;
}) {
  return (
    <div className="rounded-card border border-line bg-surface p-4">
      <div className="flex items-start gap-3">
        <span
          className={`shrink-0 w-4 h-4 rounded-full grid place-items-center text-label font-medium ${
            done ? 'bg-accent/15 text-accent' : 'bg-raised text-subtle'
          }`}
          aria-hidden="true"
        >
          {done ? <CheckCircle2 size={16} strokeWidth={1.5} aria-hidden="true" /> : n}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-body font-medium text-ink">{title}</p>
          <p className="text-meta text-muted mt-1">{detail}</p>
        </div>
        <div className="shrink-0">{children}</div>
      </div>
    </div>
  );
}

function Row({ k, v, warn }: { k: string; v: string; warn?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 px-3 h-10">
      <dt className="text-meta text-muted shrink-0">{k}</dt>
      <dd className={`text-meta font-mono truncate ${warn ? 'text-warning' : 'text-ink'}`}>{v}</dd>
    </div>
  );
}
