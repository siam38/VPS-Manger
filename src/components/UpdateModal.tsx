import { useId, useRef, useState } from 'react';
import { ArrowRight, ExternalLink, AlertTriangle, Clock } from 'lucide-react';
import type { UpdateCheck, SnoozeDuration } from '../lib/update';
import Modal from './Modal';

interface Props {
  check: UpdateCheck;
  onClose: () => void;
  onSnooze: (duration: SnoozeDuration) => void | Promise<void>;
  onSkip: () => void | Promise<void>;
  onUpdate: () => void;
}

const SNOOZE: { id: SnoozeDuration; label: string }[] = [
  { id: '1h', label: '1 hour' },
  { id: '1d', label: '1 day' },
  { id: '1w', label: '1 week' },
];

export default function UpdateModal({ check, onClose, onSnooze, onSkip, onUpdate }: Props) {
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [pending, setPending] = useState<'snooze' | 'skip' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const snoozeId = useId();
  const commits = check.groups.length ? check.groups : null;

  const runAction = async (kind: 'snooze' | 'skip', action: () => void | Promise<void>) => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPending(kind);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save this update reminder. Try again.');
    } finally {
      pendingRef.current = false;
      setPending(null);
    }
  };

  return (
    <Modal title="Update available" onClose={onClose} className="sm:max-w-xl">
      <div className="min-h-0 space-y-5 overflow-y-auto p-5 sm:p-6">
        <div className="flex items-center gap-4 border-b border-line pb-5">
          <div className="min-w-0 flex-1">
            <p className="mb-2 text-label text-muted">Installed</p>
            <p className="break-all font-mono text-body text-ink tabular-nums">v{check.currentVersion}</p>
          </div>
          <ArrowRight className="h-4 w-4 shrink-0 text-muted" strokeWidth={1.5} aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="mb-2 text-label text-muted">Available{check.prerelease ? ' · prerelease' : ''}</p>
            <p className="break-all font-mono text-body text-accent tabular-nums">v{check.latestVersion}</p>
          </div>
        </div>

        {check.releaseNotes && <p className="whitespace-pre-line break-words text-meta leading-relaxed text-muted">{check.releaseNotes.slice(0, 600)}</p>}

        {commits ? (
          <div className="space-y-4">
            <p className="font-mono text-label text-muted tabular-nums">{check.commitCount} commit{check.commitCount === 1 ? '' : 's'} since v{check.currentVersion}</p>
            {commits.map(group => (
              <section key={group.type}>
                <h3 className="mb-2 text-body font-medium text-ink">{group.label}</h3>
                <ul className="space-y-2">
                  {group.commits.map(commit => (
                    <li key={commit.fullHash} className="flex items-baseline gap-3 text-meta leading-relaxed">
                      <code className="shrink-0 font-mono text-label text-muted tabular-nums">{commit.hash}</code>
                      <span className="min-w-0 break-words text-ink">{commit.scope && <span className="text-muted">{commit.scope}: </span>}{commit.subject}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
            {check.truncated && <p className="text-label text-muted">Showing the most recent commits only</p>}
          </div>
        ) : <p className="text-meta text-muted">A detailed commit list is unavailable for this update</p>}

        <p className="flex items-start gap-3 rounded-control border border-line bg-raised p-3 text-meta text-muted">
          <AlertTriangle className="mt-1 h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
          <span>Installing restarts the panel. Terminal sessions end; PM2 apps keep running.</span>
        </p>
        {check.releaseUrl && <a href={check.releaseUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-meta text-ink underline decoration-line-strong underline-offset-4 hover:text-accent">View on GitHub<span className="sr-only"> (opens in a new tab)</span><ExternalLink className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" /></a>}
      </div>

      <div className="shrink-0 space-y-3 border-t border-line p-5 sm:p-6">
        {error && <p className="break-words text-meta text-danger" role="alert">{error}</p>}
        <button type="button" onClick={onUpdate} disabled={!!pending} className="btn btn-primary w-full">Continue to update</button>
        <div className="grid grid-cols-2 gap-3">
          <button type="button" onClick={() => setSnoozeOpen(value => !value)} disabled={!!pending} aria-expanded={snoozeOpen} aria-controls={snoozeId} className="btn btn-quiet min-w-0">
            <Clock className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
            {pending === 'snooze' ? 'Saving…' : 'Remind me'}
          </button>
          <button type="button" onClick={() => void runAction('skip', onSkip)} disabled={!!pending} className="btn btn-quiet min-w-0"><span className="truncate">{pending === 'skip' ? 'Saving…' : `Skip v${check.latestVersion}`}</span></button>
        </div>
        {snoozeOpen && <div id={snoozeId} role="group" aria-label="Remind me in" className="grid grid-cols-3 gap-2">{SNOOZE.map(option => <button type="button" key={option.id} onClick={() => void runAction('snooze', () => onSnooze(option.id))} disabled={!!pending} className="btn btn-quiet btn-sm">In {option.label}</button>)}</div>}
        {pending && <p className="sr-only" role="status">Saving update reminder</p>}
      </div>
    </Modal>
  );
}
