import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { apiGet, apiPost } from '../lib/api';
import { getSocket } from '../lib/socket';
import { useToast } from '../lib/toast';
import { formatBytes, formatUptime } from '../lib/utils';
import { Cpu, MemoryStick, HardDrive, Clock, RotateCcw, Trash2, RefreshCw, ScrollText,
  Wifi, ArrowDown, ArrowUp, ArrowUpRight, CircleAlert, Activity } from 'lucide-react';
import Modal from '../components/Modal';

interface Stats {
  cpu: number;
  memory: { total: number; used: number; free: number; percentage: number };
  disk: { total: number; used: number; available: number; percentage: number } | null;
  network: { rx: number; tx: number };
  loadAvg: number[];
  timestamp: number;
}
interface SystemInfo {
  hostname: string; platform: string; arch: string; uptime: number; cpuCount: number;
  cpuModel: string; memory: { total: number; free: number; used: number };
  disk: Stats['disk']; ip: string; network: Stats['network'];
}
interface Sample { at: number; cpu: number; memory: number; rx: number | null; tx: number | null; }
const bounded = (value: number) => Math.min(100, Math.max(0, Number.isFinite(value) ? value : 0));
const tone = (value: number) => value >= 90 ? 'text-danger' : value >= 70 ? 'text-warning' : 'text-ink';

export default function Dashboard() {
  const toast = useToast();
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [infoError, setInfoError] = useState('');
  const [infoBusy, setInfoBusy] = useState(true);
  const [stats, setStats] = useState<Stats | null>(null);
  const [samples, setSamples] = useState<Sample[]>([]);
  const [connected, setConnected] = useState(false);
  const [clock, setClock] = useState(Date.now());
  const infoAt = useRef(Date.now());
  const previous = useRef<Stats | null>(null);
  const lastSampleAt = useRef(0);
  const alive = useRef(true);
  const actionPending = useRef(false);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [output, setOutput] = useState<{ title: string; text: string; failed: boolean } | null>(null);

  const loadInfo = useCallback(async () => {
    setInfoBusy(true);
    setInfoError('');
    try {
      const data = await apiGet<SystemInfo>('/api/system/info');
      if (alive.current) { setInfo(data); infoAt.current = Date.now(); }
    } catch (error) {
      if (alive.current) setInfoError(error instanceof Error ? error.message : 'System details could not be loaded');
    } finally { if (alive.current) setInfoBusy(false); }
  }, []);
  useEffect(() => {
    alive.current = true;
    loadInfo();
    const socket = getSocket();
    const subscribe = () => { setConnected(true); previous.current = null; socket.emit('stats:subscribe'); };
    const disconnected = () => setConnected(false);
    const update = (data: Stats) => {
      if (!data?.memory || !data.network || !Number.isFinite(data.cpu)) return;
      const at = Number.isFinite(data.timestamp) ? data.timestamp : Date.now();
      const prior = previous.current;
      const seconds = prior ? (at - prior.timestamp) / 1000 : 0;
      const rate = (key: 'rx' | 'tx') => prior && seconds > 0 ? Math.max(0, data.network[key] - prior.network[key]) / seconds : null;
      setStats(data);
      lastSampleAt.current = Date.now();
      setSamples(items => [...items.filter(item => item.at > at - 120000).slice(-59), {
        at, cpu: bounded(data.cpu), memory: bounded(data.memory.percentage), rx: rate('rx'), tx: rate('tx'),
      }]);
      previous.current = { ...data, timestamp: at };
    };
    socket.on('connect', subscribe);
    socket.on('disconnect', disconnected);
    socket.on('connect_error', disconnected);
    socket.on('stats:update', update);
    if (socket.connected) subscribe();
    const timer = window.setInterval(() => setClock(Date.now()), 2000);
    return () => {
      alive.current = false;
      clearInterval(timer);
      socket.emit('stats:unsubscribe');
      socket.off('connect', subscribe); socket.off('disconnect', disconnected);
      socket.off('connect_error', disconnected); socket.off('stats:update', update);
    };
  }, [loadInfo]);

  const doAction = async (id: string, label: string, consequence?: string) => {
    if (actionPending.current) return;
    actionPending.current = true;
    if (consequence && !await toast.confirm({ title: `${label}?`, description: consequence, confirmLabel: label, danger: true })) {
      actionPending.current = false; return;
    }
    setActionLoading(id);
    try {
      const result = await apiPost<{ success: boolean; message: string; output?: string }>(`/api/system/action/${id}`);
      setOutput({ title: label, text: result.output || result.message || 'Action completed', failed: result.success === false });
    } catch (error) {
      setOutput({ title: label, text: error instanceof Error ? error.message : 'Action failed', failed: true });
    } finally { setActionLoading(null); actionPending.current = false; }
  };
  const live = connected && !!stats && clock - lastSampleAt.current < 10000;
  const cpu = stats ? bounded(stats.cpu) : null;
  const memory = stats?.memory;
  const disk = stats?.disk ?? info?.disk;
  const load = stats?.loadAvg?.[0];
  const recent = samples[samples.length - 1];
  const duration = samples.length > 1 ? Math.min(120, Math.round((samples[samples.length - 1].at - samples[0].at) / 1000)) : 0;
  const status = live ? 'Live' : stats ? 'Connection interrupted' : connected ? 'Waiting for data' : 'Connecting';

  return (
    <div className="page-shell">
      <header className="page-head">
        <div><div className="flex items-center gap-2 text-label text-muted mb-2"><span className="font-mono">{info?.hostname ?? 'Your server'}</span><span className="text-line-strong" aria-hidden="true">/</span><span>Overview</span></div>
          <h1 className="page-title">Dashboard</h1>
          <p className="page-sub">{info ? `Up ${formatUptime(info.uptime + Math.max(0, clock - infoAt.current) / 1000)} · ${info.cpuCount} CPU cores` : 'Resources and system activity'}</p>
        </div>
        <div className={`flex items-center gap-2 text-meta ${live ? 'text-accent' : 'text-muted'}`} role="status"><span className="status-mark" aria-hidden="true" />{status}</div>
      </header>
      {!live && stats && <div className="mb-6 flex items-center gap-3 border border-warning/20 rounded-control px-4 py-3 text-meta text-warning" role="status"><Wifi size={16} />Resource data is paused. Reconnecting automatically.</div>}
      {infoError && <div className="mb-6 flex flex-wrap items-center gap-3 border border-danger/20 rounded-control px-4 py-3 text-body" role="alert"><CircleAlert size={16} className="text-danger" /><span className="flex-1">{infoError}</span><button onClick={loadInfo} disabled={infoBusy} className="btn btn-quiet btn-sm">Retry system details</button></div>}
      <section aria-label="Current resource usage" className="grid grid-cols-2 xl:grid-cols-4 border border-line bg-surface rounded-card mb-6 overflow-hidden divide-x divide-line">
        <Metric icon={Cpu} label="CPU usage" value={cpu === null ? '—' : `${cpu.toFixed(1)}%`} detail={info ? `${info.cpuCount} cores available` : 'Waiting for samples'} percent={cpu} />
        <Metric icon={MemoryStick} label="Memory" value={memory ? `${bounded(memory.percentage).toFixed(1)}%` : '—'} detail={memory ? `${formatBytes(memory.used)} of ${formatBytes(memory.total)}` : 'Waiting for samples'} percent={memory?.percentage} />
        <Metric icon={HardDrive} label="Disk usage" value={disk ? `${bounded(disk.percentage).toFixed(1)}%` : '—'} detail={disk ? `${formatBytes(disk.used)} of ${formatBytes(disk.total)}` : 'Not available'} percent={disk?.percentage} />
        <Metric icon={Activity} label="Load average" value={load === undefined ? '—' : load.toFixed(2)} detail={info ? `1 min · ${info.cpuCount} cores` : '1-minute average'} percent={load !== undefined && info ? load / info.cpuCount * 100 : undefined} />
      </section>
      <section className="card mb-6" aria-label="Resource history">
        <div className="card-head"><div><h2 className="card-title">Resource history</h2><p className="text-label text-subtle mt-1">CPU and memory utilization</p></div>
          <div className="flex items-center gap-5 text-label text-muted"><span className="flex items-center gap-2"><span className="w-4 h-0.5 bg-accent" />CPU</span><span className="flex items-center gap-2"><span className="w-4 border-t border-dashed border-muted" />Memory</span><span className="hidden sm:inline font-mono text-subtle">{duration ? `${duration}s collected` : 'Collecting'} / 2 min</span></div>
        </div>
        <div className="px-5 pt-6 pb-4">
          <ResourceChart samples={samples} />
          <div className="flex justify-between mt-3 text-label font-mono text-subtle"><span>2 min ago</span><span>Now</span></div>
        </div>
      </section>
      <div className="grid grid-cols-1 xl:grid-cols-[1.35fr_1fr] gap-6 mb-6 items-stretch">
        <section className="card"><div className="card-head"><h2 className="card-title">Network traffic</h2><span className="text-label text-subtle">Received / sent</span></div>
          <div className="p-5"><div className="grid grid-cols-2 gap-6 mb-6">
            <Rate icon={ArrowDown} label="Download" value={recent?.rx} /><Rate icon={ArrowUp} label="Upload" value={recent?.tx} />
          </div><NetworkChart samples={samples} /><div className="flex items-center justify-between text-label text-subtle mt-3"><span className="font-mono">{duration ? `${duration}s collected` : 'Collecting samples'}</span><span>Bytes per second</span></div></div>
        </section>
        <SystemCard info={info} stats={stats} busy={infoBusy} />
      </div>
      <QuickActions loading={actionLoading} onAction={doAction} />
      {output && <Modal title={output.title} onClose={() => setOutput(null)} className="!max-w-3xl" description={output.failed ? 'The action did not complete' : 'Command output'}>
        <div className="px-6 pb-6"><pre className={`font-mono text-meta bg-canvas border border-line rounded-control p-4 overflow-auto max-h-[60dvh] whitespace-pre-wrap break-words ${output.failed ? 'text-danger' : 'text-ink'}`}>{output.text}</pre><div className="mt-5 flex justify-end"><button className="btn btn-quiet" onClick={() => setOutput(null)}>Close</button></div></div>
      </Modal>}
    </div>
  );
}

function Metric({ icon: Icon, label, value, detail, percent }: { icon: typeof Cpu; label: string; value: string; detail: string; percent?: number | null }) {
  return <div className="px-5 py-5 max-xl:[&:nth-child(n+3)]:border-t max-xl:[&:nth-child(3)]:border-l-0 border-line min-w-0">
    <div className="flex items-center justify-between gap-2 text-meta text-muted"><span>{label}</span><Icon size={16} className="text-subtle" aria-hidden="true" /></div>
    <div className={`text-metric font-medium tabular mt-3 ${percent == null ? 'text-ink' : tone(percent)}`}>{value}</div>
    <div className="text-label text-subtle font-mono mt-2 truncate" title={detail}>{detail}</div>
  </div>;
}
function line(samples: Sample[], key: 'cpu' | 'memory' | 'rx' | 'tx', ceiling = 100, height = 220) {
  if (samples.length < 2) return '';
  const end = samples[samples.length - 1].at;
  return samples.map((sample, index) => `${index ? 'L' : 'M'}${Math.max(0, 1000 - (end - sample.at) / 120000 * 1000).toFixed(1)},${(height - Math.min(ceiling, Math.max(0, sample[key] ?? 0)) / ceiling * height).toFixed(1)}`).join(' ');
}
function ResourceChart({ samples }: { samples: Sample[] }) {
  const cpu = line(samples, 'cpu');
  return <div className="relative h-[220px] sm:h-[260px] pl-10">
    <div className="absolute left-0 top-0 bottom-0 flex flex-col justify-between font-mono text-label text-subtle">{[100, 75, 50, 25, 0].map(n => <span key={n}>{n}%</span>)}</div>
    <svg viewBox="0 0 1000 220" preserveAspectRatio="none" className="h-full w-full overflow-visible" role="img" aria-label="CPU and memory percentages over the last two minutes, on a scale of zero to one hundred percent">
      {[0, 55, 110, 165, 220].map(y => <line key={y} x1="0" x2="1000" y1={y} y2={y} stroke="#2a2d31" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
      {cpu && <path d={`${cpu} L1000,220 L${Math.max(0, 1000 - (samples[samples.length - 1].at - samples[0].at) / 120000 * 1000)},220 Z`} fill="#5ee0b5" fillOpacity="0.06" />}
      <path d={line(samples, 'memory')} fill="none" stroke="#a6adb5" strokeWidth="1.5" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />
      <path d={cpu} fill="none" stroke="#5ee0b5" strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
    {samples.length < 2 && <div className="absolute inset-0 flex items-center justify-center text-body text-muted">Collecting resource samples…</div>}
  </div>;
}
function NetworkChart({ samples }: { samples: Sample[] }) {
  const ceiling = Math.max(1024, ...samples.flatMap(sample => [sample.rx ?? 0, sample.tx ?? 0]));
  return <svg viewBox="0 0 1000 80" preserveAspectRatio="none" className="h-20 w-full" role="img" aria-label="Network download and upload rates over the last two minutes">
    {[0, 40, 80].map(y => <line key={y} x1="0" x2="1000" y1={y} y2={y} stroke="#2a2d31" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
    <path d={line(samples, 'rx', ceiling, 80)} fill="none" stroke="#a6adb5" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    <path d={line(samples, 'tx', ceiling, 80)} fill="none" stroke="#68717a" strokeWidth="1.5" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
  </svg>;
}
function Rate({ icon: Icon, label, value }: { icon: typeof ArrowDown; label: string; value?: number | null }) {
  return <div><div className="text-meta text-muted flex items-center gap-2"><Icon size={14} aria-hidden="true" />{label}</div><div className="text-title font-mono mt-2 tabular">{value == null ? '—' : `${formatBytes(value)}/s`}</div></div>;
}
function SystemCard({ info, stats, busy }: { info: SystemInfo | null; stats: Stats | null; busy: boolean }) {
  const rows: { name: string; value: ReactNode }[] = [
    { name: 'IP address', value: info?.ip ?? '—' }, { name: 'Platform', value: info ? `${info.platform} · ${info.arch}` : '—' },
    { name: 'CPU cores', value: info?.cpuCount ?? '—' }, { name: 'Load · 1 / 5 / 15 min', value: stats?.loadAvg?.map(value => value.toFixed(2)).join(' / ') ?? '—' },
  ];
  return <section className="card"><div className="card-head"><h2 className="card-title">System details</h2><Clock size={16} className="text-subtle" aria-hidden="true" /></div>
    <dl aria-busy={busy}>{rows.map(row => <div className="row" key={row.name}><dt className="row-key">{row.name}</dt><dd className="row-val" title={typeof row.value === 'string' ? row.value : undefined}>{row.value}</dd></div>)}</dl>
    <div className="px-5 py-4 border-t border-line"><p className="text-label text-subtle mb-2">Processor</p><p className="font-mono text-label leading-5 text-muted">{info?.cpuModel ?? (busy ? 'Loading system details…' : 'Unavailable')}</p></div>
  </section>;
}
function QuickActions({ loading, onAction }: { loading: string | null; onAction: (id: string, label: string, consequence?: string) => void }) {
  const groups = [
    { title: 'Inspect', description: 'Read system information', consequence: undefined, items: [
      { id: 'disk-usage', label: 'Disk usage', Icon: HardDrive }, { id: 'system-logs', label: 'System logs', Icon: ScrollText }, { id: 'network-info', label: 'Network info', Icon: Wifi },
    ] },
    { title: 'Maintain', description: 'Changes files or installed packages', consequence: 'This changes system files or installed packages and may affect running services. Review the command output after it finishes.', items: [
      { id: 'system-update', label: 'System update', Icon: RefreshCw }, { id: 'clear-cache', label: 'Clear cache', Icon: Trash2 }, { id: 'clear-tmp', label: 'Clear temp files', Icon: Trash2 },
    ] },
    { title: 'Restart services', description: 'Temporarily interrupts connections', consequence: 'Connections to this service will be interrupted while it restarts.', items: [
      { id: 'restart-nginx', label: 'Nginx', Icon: RotateCcw }, { id: 'restart-ssh', label: 'SSH', Icon: RotateCcw }, { id: 'restart-pm2', label: 'PM2 apps', Icon: RotateCcw }, { id: 'restart-docker', label: 'Docker', Icon: RotateCcw }, { id: 'restart-openclaw', label: 'OpenClaw', Icon: RotateCcw },
    ] },
  ];
  return <section className="card"><div className="card-head"><h2 className="card-title">System actions</h2><ArrowUpRight size={16} className="text-subtle" aria-hidden="true" /></div>
    <div className="divide-y divide-line">{groups.map(group => <div className="px-5 py-5 flex flex-col md:flex-row md:items-center gap-4 md:gap-8" key={group.title}>
      <div className="md:w-56 shrink-0"><h3 className="text-body text-ink">{group.title}</h3><p className="text-label text-subtle mt-1">{group.description}</p></div>
      <div className="flex flex-wrap gap-2">{group.items.map(({ id, label, Icon }) => <button key={id} className={`btn btn-sm ${group.title === 'Restart services' ? 'btn-danger' : 'btn-quiet'}`} disabled={loading !== null} onClick={() => onAction(id, label, group.consequence)}>
        {loading === id ? <RefreshCw size={14} className="animate-spin" aria-hidden="true" /> : <Icon size={14} aria-hidden="true" />}{label}
      </button>)}</div>
    </div>)}</div>
  </section>;
}
