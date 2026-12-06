import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, XCircle, Loader2, RotateCcw, WifiOff } from 'lucide-react';
import { fetchUpdateStatus, STEP_LABELS, type UpdateStatus } from '../lib/update';

interface Props {
  onDone?: (status: UpdateStatus) => void;
  onIdle?: () => void;
}

export default function UpdateProgress({ onDone, onIdle }: Props) {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const startedWaiting = useRef(Date.now());
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    let alive = true;
    let pollTimer: number | undefined;
    let reloadTimer: number | undefined;

    const poll = async () => {
      const result = await fetchUpdateStatus();
      if (!alive) return;
      if (!result) {
        setUnreachable(true);
      } else {
        setUnreachable(false);
        setStatus(result);
        // The status endpoint also returns an idle sentinel with ok:null.
        // Only an explicit success or failure is a completed update.
        if (!result.running && (result.ok === true || result.ok === false)) {
          if (result.ok) reloadTimer = window.setTimeout(() => window.location.reload(), 2500);
          onDoneRef.current?.(result);
          return;
        }
      }
      pollTimer = window.setTimeout(poll, 2000);
    };

    void poll();
    return () => {
      alive = false;
      window.clearTimeout(pollTimer);
      window.clearTimeout(reloadTimer);
    };
  }, []);

  const failed = status?.running === false && status.ok === false;
  const succeeded = status?.running === false && status.ok === true;
  const recorded = !!status && (status.running || failed || succeeded);
  const steps = (status?.steps ?? Object.keys(STEP_LABELS)).filter(step => step !== 'done');
  const currentIndex = steps.indexOf(status?.step ?? '');
  const message = unreachable ? 'Update status is temporarily unavailable'
    : !recorded ? 'Waiting for the updater to report progress…'
    : status?.message || (succeeded ? 'Panel update completed' : failed ? 'Panel update failed' : STEP_LABELS[status?.step ?? ''] || 'Update in progress');
  const Icon = unreachable ? WifiOff : succeeded ? CheckCircle2 : failed ? XCircle : Loader2;

  return (
    <div className="space-y-5">
      <div className="flex items-start gap-3">
        <Icon className={`mt-1 h-4 w-4 shrink-0 ${unreachable ? 'text-warning' : failed ? 'text-danger' : succeeded ? 'text-accent' : 'text-muted animate-spin motion-reduce:animate-none'}`} strokeWidth={1.5} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <div role="status" aria-live="polite" aria-atomic="true">
            <p className="break-words text-body text-ink">{message}</p>
            {unreachable && <p className="mt-2 text-meta text-muted">The panel may be restarting. Retrying the connection automatically.</p>}
            {succeeded && <p className="mt-2 text-meta text-muted">Reloading this page to load the installed version</p>}
          </div>
          {status?.fromVersion && status.toVersion && <p className="mt-2 font-mono text-label text-muted tabular-nums">v{status.fromVersion} → v{status.toVersion}</p>}
          {!unreachable && !recorded && status && Date.now() - startedWaiting.current >= 10000 && <div className="mt-3 space-y-3"><p className="text-meta text-muted">No active update is reported. This page will keep checking.</p>{onIdle && <button type="button" onClick={onIdle} className="btn btn-quiet btn-sm">Return to update settings</button>}</div>}
        </div>
      </div>

      {recorded && !failed && !succeeded && <ol className="space-y-3" aria-label="Update steps">{steps.map((step, index) => {
        const state = index < currentIndex ? 'done' : index === currentIndex ? 'active' : 'pending';
        return <li key={step} aria-current={state === 'active' ? 'step' : undefined} className="flex items-center gap-3 text-meta"><span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${state === 'done' ? 'bg-accent' : state === 'active' ? 'border border-accent bg-transparent' : 'bg-line-strong'}`} /><span className={state === 'pending' ? 'text-muted' : 'text-ink'}>{STEP_LABELS[step] ?? step}<span className="sr-only">{state === 'done' ? ', complete' : state === 'active' ? ', in progress' : ', pending'}</span></span></li>;
      })}</ol>}

      {failed && <div className="space-y-3">{status?.error && <p className="break-words text-meta text-danger">{status.error}</p>}{status?.rolledBack && <p className="flex items-start gap-2 text-meta text-muted"><RotateCcw className="mt-1 h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />The previous version was restored automatically</p>}</div>}
      {!!status?.log?.length && <details className="text-label"><summary className="cursor-pointer text-muted hover:text-ink">Show update log</summary><pre className="mt-3 max-h-56 overflow-auto rounded-control border border-line bg-canvas p-3 font-mono leading-relaxed text-muted">{status.log.join('\n')}</pre></details>}
    </div>
  );
}
