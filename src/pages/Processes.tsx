import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowDown, ArrowUp, ArrowUpDown, RefreshCw, Search, Square } from 'lucide-react';
import Modal from '../components/Modal';
import { apiGet, apiPost } from '../lib/api';
import { useToast } from '../lib/toast';

interface Process {
  user: string;
  pid: number;
  cpu: number;
  memory: number;
  command: string;
}

type SortKey = 'cpu' | 'memory' | 'pid' | 'command';
type SortDir = 'asc' | 'desc';

export default function Processes() {
  const toast = useToast();
  const [processes, setProcesses] = useState<Process[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [search, setSearch] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('cpu');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [killDialog, setKillDialog] = useState<Process | null>(null);
  const [signalBusy, setSignalBusy] = useState('');
  const [signalError, setSignalError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const request = useRef(0);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const signalLock = useRef(false);

  const load = useCallback(async (quiet = false) => {
    const id = ++request.current;
    if (!quiet) setLoading(true);
    try {
      const data = await apiGet<Process[]>('/api/processes/list');
      if (id !== request.current) return;
      if (!Array.isArray(data)) throw new Error('The server returned an invalid process list');
      setProcesses(data);
      setHasLoaded(true);
      setError(null);
    } catch (e: unknown) {
      if (id === request.current) setError(e instanceof Error ? e.message : 'Could not load processes');
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => { request.current += 1; };
  }, [load]);
  useEffect(() => {
    if (!autoRefresh) return;
    const interval = setInterval(() => void load(true), 5000);
    return () => clearInterval(interval);
  }, [autoRefresh, load]);

  const query = search.trim().toLowerCase();
  const sorted = processes
    .filter(p => !query || p.command.toLowerCase().includes(query) || p.user.toLowerCase().includes(query) || String(p.pid).includes(query))
    .sort((a, b) => {
      const diff = sortKey === 'command' ? a.command.localeCompare(b.command) : a[sortKey] - b[sortKey];
      return sortDir === 'desc' ? -diff : diff;
    });

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortKey(key); setSortDir(key === 'command' ? 'asc' : 'desc'); }
  };

  const handleKill = async (signal: 'TERM' | 'KILL') => {
    if (!killDialog || signalLock.current) return;
    const { pid } = killDialog;
    signalLock.current = true;
    setSignalBusy(signal);
    setSignalError(null);
    try {
      await apiPost('/api/processes/kill', { pid, signal });
      toast.success({ title: `Sent SIG${signal} to PID ${pid}`, duration: 2500 });
      setKillDialog(null);
      void load(true);
    } catch (e: unknown) {
      setSignalError(e instanceof Error ? e.message : 'Could not signal process');
    } finally {
      signalLock.current = false;
      setSignalBusy('');
    }
  };

  const sortHeading = (key: SortKey, label: string, right = false) => (
    <th scope="col" className={`px-4 py-3 font-medium ${right ? 'text-right' : 'text-left'}`}
      aria-sort={sortKey === key ? sortDir === 'asc' ? 'ascending' : 'descending' : 'none'}>
      <button type="button" onClick={() => toggleSort(key)}
        className={`inline-flex items-center gap-2 rounded-control hover:text-ink transition-colors ${sortKey === key ? 'text-ink' : 'text-muted'}`}
        aria-label={`Sort by ${label}${sortKey === key ? `, currently ${sortDir === 'asc' ? 'ascending' : 'descending'}` : ''}`}>
        {label}
        {sortKey !== key ? <ArrowUpDown size={16} strokeWidth={1.5} aria-hidden="true" />
          : sortDir === 'asc' ? <ArrowUp size={16} strokeWidth={1.5} aria-hidden="true" />
            : <ArrowDown size={16} strokeWidth={1.5} aria-hidden="true" />}
      </button>
    </th>
  );

  return (
    <div className="page-shell flex min-h-full flex-col gap-6">
      <header className="page-head">
        <div>
          <h1 className="page-title">Processes</h1>
          <p className="page-sub">Inspect CPU and memory use across this server</p>
        </div>
        <button type="button" onClick={() => void load()} disabled={loading} className="btn btn-quiet">
          <RefreshCw size={16} strokeWidth={1.5} className={loading ? 'animate-spin' : ''} aria-hidden="true" />
          Refresh
        </button>
      </header>

      <section className="card min-w-0 overflow-hidden" aria-label="Process list" aria-busy={loading}>
        <div className="flex flex-wrap items-center gap-4 border-b border-line p-4">
          <div className="relative min-w-0 basis-full sm:flex-1 sm:basis-auto sm:max-w-sm">
            <Search size={16} strokeWidth={1.5} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-subtle" aria-hidden="true" />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search processes"
              aria-label="Search processes by command, user or PID" className="field !pl-10" />
          </div>
          <label className="flex items-center gap-2 text-body text-muted">
            <input type="checkbox" checked={autoRefresh} onChange={e => setAutoRefresh(e.target.checked)} className="h-4 w-4 accent-accent" />
            Refresh every 5 seconds
          </label>
          <span className="text-label font-mono tabular-nums text-subtle sm:ml-auto" aria-live="polite">
            {hasLoaded ? `${sorted.length} ${sorted.length === 1 ? 'process' : 'processes'}` : 'Waiting for data'}
          </span>
        </div>

        {error && (
          <div role="alert" className="flex flex-wrap items-start gap-3 border-b border-line bg-danger/5 p-4">
            <AlertTriangle size={16} strokeWidth={1.5} className="mt-1 shrink-0 text-danger" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-body font-medium text-ink">{hasLoaded ? 'Process updates unavailable' : 'Could not load processes'}</p>
              <p className="mt-1 text-body text-muted">{error}{hasLoaded ? '. Showing the last received list.' : ''}</p>
            </div>
            <button type="button" onClick={() => void load()} disabled={loading} className="btn btn-sm btn-quiet">Retry</button>
          </div>
        )}

        {loading && !hasLoaded ? (
          <div role="status" className="flex items-center justify-center gap-3 p-12 text-body text-muted">
            <RefreshCw size={16} strokeWidth={1.5} className="animate-spin" aria-hidden="true" /> Loading processes
          </div>
        ) : hasLoaded && sorted.length === 0 ? (
          <div className="empty py-16">
            <p className="empty-title">{query ? 'No matching processes' : 'No processes returned'}</p>
            <p className="empty-sub">{query ? 'Try a command, user name or process ID' : 'Refresh to request the current process list'}</p>
            {query && <button type="button" onClick={() => setSearch('')} className="btn btn-quiet mt-4">Clear search</button>}
          </div>
        ) : hasLoaded && (
          <div className="overflow-x-auto">
            <table className="w-full text-label">
              <caption className="sr-only">Server processes, sortable by PID, CPU, memory or command</caption>
              <thead className="border-b border-line bg-raised/40 text-muted">
                <tr>
                  {sortHeading('pid', 'PID')}
                  <th scope="col" className="hidden px-4 py-3 text-left font-medium sm:table-cell">User</th>
                  {sortHeading('cpu', 'CPU %', true)}
                  {sortHeading('memory', 'Memory %', true)}
                  {sortHeading('command', 'Command')}
                  <th scope="col" className="px-4 py-3 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/60">
                {sorted.map(proc => (
                  <tr key={`${proc.pid}-${proc.command}`} className="hover:bg-raised/40 transition-colors">
                    <td className="px-4 py-3 font-mono tabular-nums text-muted">{proc.pid}</td>
                    <td className="hidden px-4 py-3 text-muted sm:table-cell">{proc.user}</td>
                    <td className={`px-4 py-3 text-right font-mono tabular-nums ${proc.cpu >= 90 ? 'text-danger' : proc.cpu >= 70 ? 'text-warning' : 'text-ink'}`}>{proc.cpu.toFixed(1)}</td>
                    <td className={`px-4 py-3 text-right font-mono tabular-nums ${proc.memory >= 90 ? 'text-danger' : proc.memory >= 70 ? 'text-warning' : 'text-ink'}`}>{proc.memory.toFixed(1)}</td>
                    <td className="max-w-[240px] px-4 py-3 md:max-w-[480px]">
                      <span className="block truncate font-mono text-ink" title={proc.command}>{proc.command}</span>
                    </td>
                    <td className="px-4 py-2 text-right">
                      <button type="button" onClick={() => { setSignalError(null); setKillDialog(proc); }}
                        aria-label={`Stop process ${proc.pid}`} title="Stop process" className="btn-icon hover:!text-danger">
                        <Square size={16} strokeWidth={1.5} aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {killDialog && (
        <Modal title="Stop process" description="SIGTERM requests a graceful shutdown. SIGKILL stops the process immediately."
          onClose={() => { if (!signalLock.current) setKillDialog(null); }} initialFocusRef={cancelRef} className="max-w-lg">
          <div className="px-6 pb-6 space-y-4" aria-busy={!!signalBusy}>
            <div className="rounded-control border border-line bg-canvas p-4">
              <p className="text-label text-muted">PID <span className="font-mono text-ink">{killDialog.pid}</span> · {killDialog.user}</p>
              <p className="mt-2 break-all font-mono text-label text-ink">{killDialog.command}</p>
            </div>
            {signalError && <p role="alert" className="text-body text-danger">{signalError}</p>}
            {signalBusy && <p role="status" className="text-body text-muted">Sending SIG{signalBusy}…</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <button ref={cancelRef} type="button" onClick={() => setKillDialog(null)} disabled={!!signalBusy} className="btn btn-quiet">Cancel</button>
              <button type="button" onClick={() => void handleKill('TERM')} disabled={!!signalBusy} className="btn btn-quiet">Send SIGTERM</button>
              <button type="button" onClick={() => void handleKill('KILL')} disabled={!!signalBusy} className="btn btn-danger">Send SIGKILL</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
