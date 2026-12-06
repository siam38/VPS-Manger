import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { LayoutDashboard, FolderOpen, Terminal, Cpu, Boxes, GitBranch, LogOut, Menu, X,
  PanelLeftClose, PanelLeftOpen, Settings as SettingsIcon, ExternalLink } from 'lucide-react';
import Footer from './Footer';
import BrandMark from './BrandMark';
import { useToast } from '../lib/toast';
import { getNavigationWarning } from '../lib/navigation';

interface Props { children: ReactNode; onLogout: () => void; }
const NAV = [
  { path: '/', icon: LayoutDashboard, label: 'Dashboard', group: 'Workspace' },
  { path: '/files', icon: FolderOpen, label: 'Files', group: 'Workspace' },
  { path: '/terminal', icon: Terminal, label: 'Terminal', group: 'Workspace' },
  { path: '/processes', icon: Cpu, label: 'Processes', group: 'Operations' },
  { path: '/pm2', icon: Boxes, label: 'PM2 apps', group: 'Operations' },
  { path: '/git', icon: GitBranch, label: 'Git sync', group: 'Operations' },
  { path: '/settings', icon: SettingsIcon, label: 'Settings', group: 'Panel' },
];

export default function Layout({ children, onLogout }: Props) {
  const location = useLocation();
  const toast = useToast();
  const signOut = async () => {
    const warning = getNavigationWarning();
    if (warning && !await toast.confirm(warning)) return;
    onLogout();
  };
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [desktop, setDesktop] = useState(() => window.matchMedia('(min-width: 1024px)').matches);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('vps_sidebar_collapsed') === 'true');
  const drawer = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const compact = desktop && collapsed;
  const version = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '';
  const host = window.location.hostname;
  const current = NAV.find(item => item.path === location.pathname);
  const fullBleed = location.pathname === '/terminal' || location.pathname === '/files';

  useEffect(() => {
    const media = window.matchMedia('(min-width: 1024px)');
    const changed = () => { setDesktop(media.matches); if (media.matches) setSidebarOpen(false); };
    media.addEventListener('change', changed);
    return () => media.removeEventListener('change', changed);
  }, []);
  useEffect(() => { localStorage.setItem('vps_sidebar_collapsed', String(collapsed)); }, [collapsed]);
  useEffect(() => {
    setSidebarOpen(false);
    document.title = `${current?.label ?? 'Dashboard'} · VPS Manager`;
  }, [location.pathname, current?.label]);
  useEffect(() => {
    if (desktop || !sidebarOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    const original = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const controls = () => Array.from(drawer.current?.querySelectorAll<HTMLElement>('a[href],button:not([disabled])') ?? []);
    controls()[0]?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (document.querySelector('[data-panel-modal]')) return;
      if (event.key === 'Escape') { event.preventDefault(); setSidebarOpen(false); }
      if (event.key !== 'Tab') return;
      const items = controls();
      if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items[items.length - 1]?.focus(); }
      else if (!event.shiftKey && document.activeElement === items[items.length - 1]) { event.preventDefault(); items[0]?.focus(); }
    };
    document.addEventListener('keydown', keydown);
    return () => {
      document.body.style.overflow = original;
      document.removeEventListener('keydown', keydown);
      if (previous?.isConnected) previous.focus();
    };
  }, [desktop, sidebarOpen]);

  return (
    <div className="min-h-[100dvh] lg:h-[100dvh] flex bg-canvas lg:overflow-hidden max-lg:flex-col"
      style={{ '--rail-w': compact ? '72px' : '248px' } as CSSProperties}>
      <a className="skip-link" href="#main-content">Skip to content</a>
      {sidebarOpen && <div className="fixed inset-0 bg-black/70 z-40 lg:hidden" onClick={() => setSidebarOpen(false)} aria-hidden="true" />}
      <aside ref={drawer} id="main-navigation" aria-label="Panel navigation"
        aria-hidden={!desktop && !sidebarOpen ? true : undefined}
        {...(!desktop && !sidebarOpen ? { inert: '' } as Record<string, string> : {})}
        className={`fixed inset-y-0 left-0 z-50 lg:static shrink-0 ${compact ? 'w-[72px]' : 'w-[248px]'}
          bg-surface border-r border-line flex flex-col transition-transform duration-150
          ${sidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}`}>
        <div className={`h-20 flex items-center shrink-0 ${compact ? 'justify-center' : 'px-5 gap-3'}`}>
          <Link to="/" className={`flex items-center gap-3 min-w-0 ${compact ? '' : 'flex-1'}`} aria-label="VPS Manager dashboard">
            <BrandMark className="w-8 h-8 text-accent shrink-0" />
            {!compact && <span className="text-title font-medium text-ink whitespace-nowrap">VPS Manager</span>}
          </Link>
          <button className="btn-icon lg:hidden -mr-2" aria-label="Close navigation" onClick={() => setSidebarOpen(false)}><X size={18} /></button>
        </div>
        {!compact && <div className="mx-4 mb-6 px-3 py-3 rounded-control border border-line bg-canvas/50">
          <div className="flex items-center justify-between gap-2 text-meta text-muted"><span>This panel</span><ExternalLink size={12} aria-hidden="true" /></div>
          <div className="font-mono text-label text-ink mt-2 truncate" title={host}>{host}</div>
        </div>}
        <nav className="flex-1 px-3 overflow-y-auto" aria-label="Main">
          {NAV.map(({ path, icon: Icon, label, group }, index) => {
            const active = location.pathname === path;
            const first = index === 0 || NAV[index - 1].group !== group;
            return <div key={path}>
              {first && !compact && <div className={`px-3 text-label text-subtle mb-2 ${index === 0 ? '' : 'mt-6'}`}>{group}</div>}
              {first && compact && index > 0 && <div className="mx-2 my-3 border-t border-line" />}
              <Link to={path} aria-current={active ? 'page' : undefined} aria-label={compact ? label : undefined}
                title={compact ? label : undefined}
                className={`relative flex items-center gap-3 h-9 max-lg:h-11 mb-1 rounded-control text-body transition-colors duration-150
                  ${compact ? 'justify-center' : 'px-3'} ${active ? 'bg-raised text-ink' : 'text-muted hover:text-ink hover:bg-raised/60'}`}>
                <Icon size={16} className="shrink-0" aria-hidden="true" />
                {!compact && <span className="flex-1">{label}</span>}
                {active && !compact && <span className="status-mark text-accent" aria-hidden="true" />}
              </Link>
            </div>;
          })}
        </nav>
        <div className="p-3 border-t border-line mt-6 space-y-1 shrink-0">
          <button onClick={() => setCollapsed(value => !value)} aria-label={compact ? 'Expand sidebar' : 'Collapse sidebar'}
            className={`hidden lg:flex items-center gap-3 h-9 w-full rounded-control text-meta text-muted hover:text-ink hover:bg-raised ${compact ? 'justify-center' : 'px-3'}`}>
            {compact ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}{!compact && 'Collapse sidebar'}
          </button>
          <button onClick={() => void signOut()} aria-label="Sign out"
            className={`flex items-center gap-3 h-10 w-full rounded-control text-meta text-muted hover:text-ink hover:bg-raised ${compact ? 'justify-center' : 'px-3'}`}>
            <LogOut size={16} aria-hidden="true" />{!compact && 'Sign out'}
          </button>
          {!compact && <div className="px-3 pt-3 pb-1 flex items-center justify-between text-label text-subtle"><span>Single-server panel</span><span className="font-mono">v{version}</span></div>}
          {!compact && fullBleed && <Footer compact />}
        </div>
      </aside>
      <div className="flex-1 flex flex-col min-w-0 lg:overflow-hidden">
        <header className="lg:hidden h-14 shrink-0 flex items-center justify-between gap-3 px-3 border-b border-line bg-surface sticky top-0 z-30">
          <div className="flex items-center gap-2"><button ref={menuButton} onClick={() => setSidebarOpen(true)} className="btn-icon" aria-label="Open navigation" aria-expanded={sidebarOpen} aria-controls="main-navigation"><Menu size={18} /></button><span className="text-body font-medium">{current?.label ?? 'Panel'}</span></div>
          <BrandMark className="w-6 h-6 text-subtle mr-1" />
        </header>
        <main id="main-content" tabIndex={-1} className="flex-1 lg:overflow-auto flex flex-col min-h-0 outline-none">
          <div className={fullBleed ? 'flex-1 min-h-0' : 'flex-1 shrink-0'}>{children}</div>
          {!fullBleed && <Footer />}
        </main>
      </div>
    </div>
  );
}
