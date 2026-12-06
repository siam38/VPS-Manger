import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Plus, X, Search, ChevronUp, ChevronDown, Copy, ClipboardPaste,
  Type, Eraser, SplitSquareHorizontal, Terminal as TerminalIcon,
  RotateCcw, Zap, ChevronsUpDown,
} from 'lucide-react';
import TerminalPane, { type TerminalPaneHandle, type PaneStatus } from '../components/TerminalPane';
import TerminalKeyBar, { type ModState } from '../components/TerminalKeyBar';
import { useToast } from '../lib/toast';
import { useNavigationGuard } from '../lib/navigation';
import { createPortal } from 'react-dom';
import { FONT_MIN, FONT_MAX, FONT_DEFAULT, loadPref, savePref } from '../lib/termTheme';

interface Session {
  id: string;
  /** Shell-reported OSC title. Falls back to a counter only until one arrives. */
  title: string;
  index: number;
  status: PaneStatus;
  detail?: string;
}

/** Commands worth one tap rather than typing on a phone. */
const QUICK_COMMANDS: Array<{ label: string; cmd: string }> = [
  { label: 'Disk usage', cmd: 'df -h' },
  { label: 'Memory', cmd: 'free -h' },
  { label: 'Top processes', cmd: 'ps aux --sort=-%cpu | head -15' },
  { label: 'Listening ports', cmd: 'ss -tulpn' },
  { label: 'Uptime', cmd: 'uptime' },
  { label: 'Largest dirs', cmd: 'du -xh --max-depth=1 / 2>/dev/null | sort -rh | head -15' },
  { label: 'Journal (last 50)', cmd: 'journalctl -n 50 --no-pager' },
  { label: 'Clear', cmd: 'clear' },
];

let seq = 0;
const nextId = () => `term_${Date.now()}_${++seq}`;

export default function Terminal() {
  const toast = useToast();

  const [sessions, setSessions] = useState<Session[]>(() => [
    { id: nextId(), title: '', index: 1, status: 'connecting' },
  ]);
  const [activeId, setActiveId] = useState<string>(() => sessions[0].id);
  const [focusedId, setFocusedId] = useState<string>(() => sessions[0].id);
  useNavigationGuard(sessions.some(session => session.status !== 'exited'), {
    title: 'Leave the terminal?',
    description: 'Leaving closes these shells and stops any commands still running in them.',
    confirmLabel: 'Close shells and leave', danger: true,
  });
  const closePendingRef = useRef(false);
  const [fontSize, setFontSize] = useState<number>(() => {
    const saved = loadPref('fontSize', FONT_DEFAULT);
    return Number.isFinite(saved) ? Math.max(FONT_MIN, Math.min(FONT_MAX, saved)) : FONT_DEFAULT;
  });

  /**
   * Sticky modifiers live here, not inside the key bar.
   *
   * Characters typed on the phone's own keyboard bypass the key bar entirely
   * and land in xterm's onData. When Ctrl was private to the key bar, arming
   * it and then typing `c` sent a literal "c" — so you could never Ctrl+C a
   * running process from a phone, which is the whole point of the bar.
   * The pane reads these through a ref so its mount-time onData handler always
   * sees current state.
   */
  const [ctrlMod, setCtrlMod] = useState<ModState>('off');
  const [altMod, setAltMod] = useState<ModState>('off');
  const modsRef = useRef({ ctrl: ctrlMod, alt: altMod });
  modsRef.current = { ctrl: ctrlMod, alt: altMod };

  /** A 'once' modifier is spent by the first key it applies to. */
  const consumeMods = useCallback(() => {
    setCtrlMod(c => (c === 'once' ? 'off' : c));
    setAltMod(a => (a === 'once' ? 'off' : a));
  }, []);
  const [splitId, setSplitId] = useState<string | null>(null);
  const [wide, setWide] = useState(() => window.matchMedia('(min-width: 768px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(min-width: 768px)');
    const update = () => setWide(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const split = wide && splitId && splitId !== activeId ? splitId : null;
  const targetId = focusedId === activeId || focusedId === split ? focusedId : activeId;
  const selectSession = useCallback((id: string) => {
    if (id === splitId) setSplitId(activeId);
    setActiveId(id); setFocusedId(id);
  }, [activeId, splitId]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [noMatch, setNoMatch] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [fontOpen, setFontOpen] = useState(false);

  const panes = useRef(new Map<string, TerminalPaneHandle | null>());
  const searchInput = useRef<HTMLInputElement>(null);
  const quickRef = useRef<HTMLDivElement>(null);
  const fontRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  /**
   * Track the *visual* viewport, not the layout viewport.
   *
   * `100dvh` accounts for collapsing browser chrome but NOT for the on-screen
   * keyboard: when the keyboard opens the layout viewport keeps its full
   * height and the key bar is simply pushed underneath it. On a real phone
   * that means the instant you start typing, Ctrl/Esc/Tab/arrows vanish —
   * precisely the keys a phone keyboard cannot produce, so the bar is useless
   * exactly when it is needed. Emulated viewports never show this because
   * they have no virtual keyboard.
   *
   * window.visualViewport reports the region actually visible above the
   * keyboard, so the page is sized to that instead.
   */
  const [viewportH, setViewportH] = useState<number | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return; // older browsers keep the dvh fallback
    const update = () => {
      if (window.innerWidth >= 1024) { setViewportH(null); return; }
      const el = rootRef.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top;
      setViewportH(Math.max(220, Math.round(vv.height - (top - (vv.offsetTop || 0)))));
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    window.addEventListener('orientationchange', update);
    window.addEventListener('resize', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      window.removeEventListener('orientationchange', update);
      window.removeEventListener('resize', update);
    };
  }, []);

  // First session's id is generated in the initializer, so adopt it on mount.
  useEffect(() => {
    if (!activeId && sessions.length) setActiveId(sessions[0].id);
  }, [activeId, sessions]);

  useEffect(() => savePref('fontSize', fontSize), [fontSize]);

  const active = useMemo(() => sessions.find(s => s.id === activeId) ?? null, [sessions, activeId]);
  const focused = useMemo(() => sessions.find(s => s.id === targetId) ?? active, [sessions, targetId, active]);
  const paneOf = (id: string | null) => (id ? panes.current.get(id) ?? null : null);

  const patch = useCallback((id: string, next: Partial<Session>) => {
    setSessions(prev => prev.map(s => s.id === id ? { ...s, ...next } : s));
  }, []);

  const addSession = useCallback(() => {
    const index = Math.max(...sessions.map(s => s.index)) + 1;
    const session: Session = { id: nextId(), title: '', index, status: 'connecting' };
    setSessions(previous => [...previous, session]);
    setActiveId(session.id);
    setFocusedId(session.id);
  }, [sessions]);

  const sessionState = useRef({ sessions, activeId, splitId });
  sessionState.current = { sessions, activeId, splitId };
  const closeSession = useCallback(async (id: string) => {
    if (closePendingRef.current) return;
    const session = sessionState.current.sessions.find(s => s.id === id);
    if (!session || sessionState.current.sessions.length === 1) return;
    closePendingRef.current = true;
    try {
      if (session.status === 'ready' && !await toast.confirm({
        title: `Close shell ${session.index}?`,
        description: 'This ends the shell and any commands still running in it.',
        confirmLabel: 'Close shell', cancelLabel: 'Keep open', danger: true,
      })) return;
      const current = sessionState.current;
      if (current.sessions.length === 1 || !current.sessions.some(s => s.id === id)) return;
      const index = current.sessions.findIndex(s => s.id === id);
      const next = current.sessions.filter(s => s.id !== id);
      const nextPrimary = id === current.activeId
        ? (current.splitId && current.splitId !== id ? current.splitId : next[Math.max(0, index - 1)].id)
        : current.activeId;
      if (id === current.activeId || id === current.splitId) setSplitId(null);
      setSessions(next);
      panes.current.delete(id);
      setActiveId(nextPrimary);
      setFocusedId(focused => focused === id ? nextPrimary : focused);
    } finally { closePendingRef.current = false; }
  }, [toast]);

  useEffect(() => {
    setQuickOpen(false); setFontOpen(false);
    setHasSelection(panes.current.get(targetId)?.hasSelection() ?? false);
    setNoMatch(false);
    const frame = requestAnimationFrame(() => panes.current.get(targetId)?.focus());
    return () => cancelAnimationFrame(frame);
  }, [targetId]);

  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (sessions.some(session => session.status !== 'exited')) {
        event.preventDefault(); event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [sessions]);

  /** Close the pane's tab keyboard-side without stealing the terminal's keys. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('[role="dialog"], [role="alertdialog"]')) return;
      const mod = e.ctrlKey && e.shiftKey;
      if (mod && e.key.toLowerCase() === 't') { e.preventDefault(); addSession(); return; }
      if (mod && e.key.toLowerCase() === 'w') { e.preventDefault(); if (targetId) void closeSession(targetId); return; }
      if (mod && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSearchOpen(true);
        queueMicrotask(() => searchInput.current?.focus());
        return;
      }
      if (e.key === 'Escape' && searchOpen) {
        setSearchOpen(false);
        paneOf(targetId)?.clearSearch();
        paneOf(targetId)?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [addSession, closeSession, targetId, searchOpen]);

  // Close popovers on outside click.
  useEffect(() => {
    if (!quickOpen && !fontOpen) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if ((e.target as HTMLElement).closest('[data-terminal-popover]')) return;
      if (quickOpen && quickRef.current && !quickRef.current.contains(t)) setQuickOpen(false);
      if (fontOpen && fontRef.current && !fontRef.current.contains(t)) setFontOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [quickOpen, fontOpen]);

  // Refit on layout change (split toggled, key bar shown, window resized).
  useEffect(() => {
    const fitAll = () => panes.current.forEach(p => p?.fit());
    const t = setTimeout(fitAll, 60);
    window.addEventListener('resize', fitAll);
    return () => { clearTimeout(t); window.removeEventListener('resize', fitAll); };
  }, [split, searchOpen, activeId, sessions.length, viewportH]);

  const runSearch = (dir: 'next' | 'prev') => {
    const p = paneOf(targetId);
    if (!p || !query) return;
    setNoMatch(!p.search(query, dir));
  };

  const doCopy = async () => {
    try {
      const ok = await paneOf(targetId)?.copySelection();
      if (ok) toast.success('Copied to clipboard');
      else toast.info('Select some text first');
    } catch { toast.error('Clipboard unavailable — copy with your browser'); }
  };

  const doPaste = async () => {
    const pane = paneOf(targetId);
    if (!pane) return;
    try { await pane.paste(); pane.focus(); }
    catch (error) {
      toast.error({ title: 'Could not paste', description: error instanceof Error ? error.message : 'Use Ctrl+Shift+V to paste' });
    }
  };

  const runQuick = (cmd: string) => {
    const p = paneOf(targetId);
    if (!p) return;
    p.send(cmd + '\r');
    p.focus();
    setQuickOpen(false);
  };

  const sendKey = (data: string) => {
    const p = paneOf(targetId);
    p?.send(data);
  };

  const restart = (id: string) => {
    // Remount by swapping the key: the old pane's cleanup kills its PTY.
    const s = sessions.find(x => x.id === id);
    if (!s) return;
    const fresh = nextId();
    panes.current.delete(id);
    setSessions(prev => prev.map(x =>
      x.id === id ? { ...x, id: fresh, status: 'connecting', detail: undefined, title: '' } : x,
    ));
    setActiveId(cur => (cur === id ? fresh : cur));
    setSplitId(cur => (cur === id ? fresh : cur));
    setFocusedId(cur => (cur === id ? fresh : cur));
  };

  /**
   * Shell titles are path-shaped and long. The tab strip is the scarcest row
   * on a phone, so show only the leaf (`.openclaw`, not `~/.openclaw`) and let
   * the toolbar carry the full path.
   */
  const tabLabel = (s: Session) => {
    if (!s.title) return `Shell ${s.index}`;
    const t = s.title.replace(/^[^:]*:\s*/, '').trim();
    if (!t) return `Shell ${s.index}`;
    const parts = t.split('/').filter(Boolean);
    return parts.length ? parts[parts.length - 1] : t;
  };

  /** Only a live shell can accept input, so controls that write to it gate on it. */
  const live = focused?.status === 'ready';

  const statusDot = (st: PaneStatus) =>
    st === 'ready' ? 'bg-success'
      : st === 'connecting' ? 'bg-warning'
        : st === 'disconnected' ? 'bg-warning'
          : 'bg-danger';

  const renderPane = (id: string) => (
    <TerminalPane
      key={id}
      ref={(h: TerminalPaneHandle | null) => { panes.current.set(id, h); }}
      fontSize={fontSize}
      focused={id === targetId}
      mods={modsRef}
      onModsUsed={consumeMods}
      onTitle={t => patch(id, { title: t })}
      onStatus={(status, detail) => patch(id, { status, detail })}
      onSelectionChange={has => { if (id === targetId) setHasSelection(has); }}
    />
  );


  return (
    // `h-full` alone collapses here: the shell's <main> is `flex-1` on a block
    // box, so it has no definite height for a percentage child to resolve
    // against below `lg`. That left this page 176px tall, the absolutely
    // positioned panes in a 0-height container, and the key bar riding up over
    // the prompt. Pin to the viewport minus the 56px mobile header instead.
    // dvh (not vh) so the bar tracks mobile browser chrome collapsing.
    <div
      ref={rootRef}
      style={viewportH ? { height: viewportH } : undefined}
      className="max-lg:h-[calc(100dvh-3.5rem)] lg:h-full flex flex-col min-h-0 overflow-hidden"
    >
      <header className="hidden lg:flex items-center justify-between gap-4 px-6 py-5 border-b border-line shrink-0">
        <div><h1 className="text-[28px] leading-8 font-medium text-ink">Terminal</h1><p className="text-meta text-muted mt-1">Server shells and command output</p></div>
        <button className="btn btn-quiet" onClick={addSession}><Plus className="w-4 h-4" strokeWidth={1.5} />New shell</button>
      </header>
      {/* ── Tab strip (desktop only) ─────────────────────────────────
          On a phone this was a full 44px row holding one short word. Tabs move
          inline into the toolbar there instead: header + tab strip + toolbar
          was three stacked bars eating ~27% of the screen before a single line
          of output. */}
      <div role="tablist" aria-label="Shells" className="hidden md:flex items-stretch bg-surface border-b border-line shrink-0">
        <div className="flex items-stretch overflow-x-auto scrollbar-none min-w-0 flex-1">
          {sessions.map(s => {
            const on = s.id === activeId;
            return (
              <div
                key={s.id}
                role="tab"
                aria-selected={on}
                tabIndex={0}
                onClick={() => selectSession(s.id)}
                onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); selectSession(s.id); } }}
                title={s.title || `Shell ${s.index}`}
                className={`group relative flex items-center gap-2 pl-3 pr-2 h-10 max-md:h-11 shrink-0 max-w-[13rem]
                  cursor-pointer text-meta transition-colors
                  ${on ? 'bg-canvas text-ink' : 'text-muted hover:text-ink hover:bg-raised/60'}`}
              >
                {/* Active state reads structurally via a rail, not colour alone. */}
                {on && <span className="absolute inset-x-0 top-0 h-1 bg-accent" aria-hidden />}
                <span className={`w-2 h-2 rounded-full shrink-0 ${statusDot(s.status)}`} aria-hidden />
                <span className="truncate font-mono">{tabLabel(s)}</span>
                {sessions.length > 1 && (
                  <button
                    onClick={e => { e.stopPropagation(); closeSession(s.id); }}
                    aria-label={`Close ${tabLabel(s)}`}
                    className="w-8 h-8 rounded-chip flex items-center justify-center
                               text-muted hover:text-ink hover:bg-line shrink-0
                               md:opacity-0 md:group-hover:opacity-100 md:focus:opacity-100 transition-opacity"
                  >
                    <X className="w-4 h-4" strokeWidth={1.5} />
                  </button>
                )}
              </div>
            );
          })}
          <button
            onClick={addSession}
            aria-label="New shell session"
            title="New shell (Ctrl+Shift+T)"
            className="w-10 h-10 max-md:w-11 max-md:h-11 shrink-0 flex items-center justify-center
                       text-muted hover:text-ink hover:bg-raised transition-colors"
          >
            <Plus className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* The tab row was ~1100px of dead space at 1440. Session identity now
            lives here, where it is glanceable, instead of in an 11px ticker
            pinned to the bottom of the window. */}
        <div className="hidden md:flex items-center gap-2 px-3 shrink-0 text-label font-mono text-muted">
          <TerminalIcon className="w-4 h-4" strokeWidth={1.5} aria-hidden />
          <span className="truncate max-w-[22rem]" title={focused?.title || ''}>
            {focused?.title || 'Shell'}
          </span>
        </div>
      </div>

      {/* ── Toolbar ──────────────────────────────────────────────────
          Quiet ghost controls behind dividers. No filled buttons here —
          nothing in a terminal toolbar is the page's primary action. */}
      <div className="flex items-center gap-1 px-2 h-11 bg-surface border-b border-line shrink-0 overflow-x-auto scrollbar-none">
        {/* Mobile tabs: inline, so they cost no extra row. */}
        <div className="md:hidden flex items-center gap-1 shrink-0 max-w-[50%] overflow-x-auto scrollbar-none">
          {sessions.map(s => {
            const on = s.id === activeId;
            return (
              <div
                key={s.id}
                role="tab"
                tabIndex={0}
                onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); selectSession(s.id); } }}
                aria-selected={on}
                onClick={() => selectSession(s.id)}
                title={s.title || `Shell ${s.index}`}
                className={`flex items-center gap-2 h-8 pl-2 pr-2 rounded-control shrink-0 max-w-[8.5rem]
                  text-meta border transition-colors
                  ${on ? 'bg-raised text-ink border-line' : 'bg-transparent text-muted border-transparent'}`}
              >
                <span className={`w-2 h-2 rounded-full shrink-0 ${statusDot(s.status)}`} aria-hidden />
                <span className="truncate font-mono">{tabLabel(s)}</span>
                {sessions.length > 1 && on && (
                  <button
                    type="button"
                    aria-label={`Close ${tabLabel(s)}`}
                    onClick={e => { e.stopPropagation(); closeSession(s.id); }}
                    className="w-5 h-5 rounded-chip flex items-center justify-center text-muted shrink-0"
                  >
                    <X className="w-4 h-4" strokeWidth={1.5} />
                  </button>
                )}
              </div>
            );
          })}
          <button
            onClick={addSession}
            aria-label="New shell session"
            className="w-8 h-8 shrink-0 rounded-control flex items-center justify-center text-muted"
          >
            <Plus className="w-4 h-4" strokeWidth={1.5} />
          </button>
          <span className="w-px h-5 bg-line shrink-0 mx-0.5" aria-hidden />
        </div>

        <div className="relative" ref={quickRef}>
          <button
            aria-label="Commands" disabled={!live}
            onClick={() => { setQuickOpen(o => !o); setFontOpen(false); }}
            aria-expanded={quickOpen}
            className="btn btn-sm btn-quiet gap-2"
          >
            <Zap className="w-4 h-4" strokeWidth={1.5} />
            <span className="max-sm:hidden">Commands</span>
          </button>
          {quickOpen && (
            <FloatingPanel anchor={quickRef} label="Commands" onClose={() => setQuickOpen(false)} className="w-72 py-1">
              {QUICK_COMMANDS.map(q => (
                <button
                  key={q.cmd}
                  onClick={() => runQuick(q.cmd)}
                  className="w-full text-left px-3 py-2 hover:bg-line/60 transition-colors"
                >
                  <div className="text-body text-ink">{q.label}</div>
                  <div className="text-label font-mono text-muted truncate">{q.cmd}</div>
                </button>
              ))}
              {/* Shortcut hints belong in a palette you open, not as permanent
                  11px chrome welded to the bottom of the window. */}
              <div className="mt-1 pt-2 border-t border-line px-3 pb-1 space-y-1">
                <div className="text-label text-muted mb-1">Shortcuts</div>
                {[['New shell', 'Ctrl+Shift+T'], ['Close shell', 'Ctrl+Shift+W'], ['Find', 'Ctrl+Shift+F']].map(([k, v]) => (
                  <div key={v} className="flex justify-between gap-3 text-label">
                    <span className="text-muted">{k}</span>
                    <span className="font-mono text-muted">{v}</span>
                  </div>
                ))}
              </div>
            </FloatingPanel>
          )}
        </div>

        <span className="w-px h-5 bg-line shrink-0 mx-1" aria-hidden />

        <button onClick={doCopy} disabled={!hasSelection} className="btn btn-sm btn-quiet gap-2" aria-label="Copy selection">
          <Copy className="w-4 h-4" strokeWidth={1.5} />
          <span className="max-lg:hidden">Copy</span>
        </button>
        <button onClick={doPaste} disabled={!live} className="btn btn-sm btn-quiet gap-2" aria-label="Paste from clipboard">
          <ClipboardPaste className="w-4 h-4" strokeWidth={1.5} />
          <span className="max-lg:hidden">Paste</span>
        </button>

        <span className="w-px h-5 bg-line shrink-0 mx-1" aria-hidden />

        <button
          onClick={() => { setSearchOpen(o => !o); queueMicrotask(() => searchInput.current?.focus()); }}
          aria-label="Search scrollback"
          title="Search (Ctrl+Shift+F)"
          className={`btn btn-sm gap-2 ${searchOpen ? 'btn-quiet text-accent' : 'btn-quiet'}`}
        >
          <Search className="w-4 h-4" strokeWidth={1.5} />
          <span className="max-lg:hidden">Find</span>
        </button>

        <div className="relative" ref={fontRef}>
          {/* A bare "14px" label reads as static text. The chevron is what says
              this is a control you can open. */}
          <button onClick={() => { setFontOpen(o => !o); setQuickOpen(false); }} aria-expanded={fontOpen} className="btn btn-sm btn-quiet gap-2" aria-label="Text size">
            <Type className="w-4 h-4" strokeWidth={1.5} />
            <span className="max-lg:hidden tabular">{fontSize}px</span>
            <ChevronsUpDown className="w-4 h-4 text-muted" strokeWidth={1.5} aria-hidden />
          </button>
          {fontOpen && (
            <FloatingPanel anchor={fontRef} label="Text size" onClose={() => setFontOpen(false)} className="w-56 p-4">
              <div className="flex items-center justify-between mb-2">
                <span className="text-label text-muted ">Text size</span>
                <span className="text-meta font-mono tabular text-ink">{fontSize}px</span>
              </div>
              <input
                type="range" min={FONT_MIN} max={FONT_MAX} value={fontSize}
                onChange={e => setFontSize(Number(e.target.value))}
                className="w-full accent-accent"
                aria-label="Terminal text size"
              />
            </FloatingPanel>
          )}
        </div>

        <button
          onClick={() => {
            if (splitId) { setSplitId(null); setFocusedId(activeId); }
            else setSplitId(sessions.find(session => session.id !== activeId)?.id ?? null);
          }}
          disabled={sessions.length < 2}
          title={sessions.length < 2 ? 'Open a second shell to split' : 'Toggle split view'}
          className={`btn btn-sm btn-quiet gap-2 max-md:hidden ${split ? 'text-accent' : ''}`}
          aria-label="Toggle split view"
        >
          <SplitSquareHorizontal className="w-4 h-4" strokeWidth={1.5} />
          <span className="max-lg:hidden">Split</span>
        </button>

        <div className="flex-1 min-w-[8px]" />

        <button
          onClick={() => { paneOf(targetId)?.clear(); paneOf(targetId)?.focus(); }}
          className="btn btn-sm btn-ghost gap-2" aria-label="Clear terminal"
        >
          <Eraser className="w-4 h-4" strokeWidth={1.5} />
          <span className="max-lg:hidden">Clear</span>
        </button>
      </div>

      {/* ── Search bar ───────────────────────────────────────────── */}
      {searchOpen && (
        <div className="flex items-center gap-2 px-2 py-2 bg-raised border-b border-line shrink-0">
          <Search className="w-4 h-4 text-muted shrink-0" strokeWidth={1.5} />
          <input
            ref={searchInput}
            value={query}
            onChange={e => { setQuery(e.target.value); setNoMatch(false); }}
            onKeyDown={e => {
              if (e.key === 'Enter') { e.preventDefault(); runSearch(e.shiftKey ? 'prev' : 'next'); }
            }}
            placeholder="Find in scrollback"
            aria-label="Find in terminal scrollback"
            className={`field h-8 flex-1 ${noMatch ? 'border-danger/60' : ''}`}
          />
          <button onClick={() => runSearch('prev')} className="btn-icon w-8 h-8" aria-label="Previous match">
            <ChevronUp className="w-4 h-4" strokeWidth={1.5} />
          </button>
          <button onClick={() => runSearch('next')} className="btn-icon w-8 h-8" aria-label="Next match">
            <ChevronDown className="w-4 h-4" strokeWidth={1.5} />
          </button>
          <button
            onClick={() => { setSearchOpen(false); paneOf(targetId)?.clearSearch(); paneOf(targetId)?.focus(); }}
            className="btn-icon w-8 h-8" aria-label="Close search"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>
      )}

      {/* ── Panes ──────────────────────────────────────────────────
          Every session is mounted exactly once and *positioned*. Rendering
          the split session through a second <TerminalPane> spawned a duplicate
          PTY (3 shells for 2 tabs) and made both copies fight over one ref
          slot, which left the split pane dead. Placement is style-only so the
          running shell and its scrollback survive layout changes. */}
      <div className="flex-1 relative min-h-0">
        {sessions.map(s => {
          const isActive = s.id === activeId;
          const isSplit = s.id === split;
          const shown = isActive || isSplit;
          return (
            <div
              key={s.id}
              role="tabpanel" aria-label={`Shell ${s.index}`}
              style={shown ? {
                position: 'absolute', top: 0, bottom: 0,
                left: split ? (isActive ? '0%' : '50%') : '0%',
                width: split ? '50%' : '100%',
              } : undefined}
              className={shown ? `${isSplit ? 'border-l border-line' : ''} ${split && s.id === targetId ? 'ring-1 ring-inset ring-line-strong' : ''}` : 'absolute inset-0 invisible pointer-events-none'}
              onPointerDown={() => setFocusedId(s.id)}
              onFocusCapture={() => setFocusedId(s.id)}
            >
              {isSplit && (
                <div className="absolute top-0 inset-x-0 z-10 flex items-center gap-2 px-3 h-8 bg-surface border-b border-line">
                  <TerminalIcon className="w-4 h-4 text-muted" strokeWidth={1.5} aria-hidden />
                  <span className="text-label font-mono text-muted truncate flex-1">{tabLabel(s)}</span>
                  <button onClick={() => { setSplitId(null); setFocusedId(activeId); }} className="btn-icon w-8 h-8" aria-label="Close split pane">
                    <X className="w-4 h-4" strokeWidth={1.5} />
                  </button>
                </div>
              )}
              <div className={`absolute inset-x-0 bottom-0 ${isSplit ? 'top-8' : 'top-0'}`}>
                {renderPane(s.id)}
              </div>
              {(s.status === 'disconnected' || s.status === 'exited') && shown && (
                <div className="absolute inset-x-0 bottom-0 z-10 flex items-center gap-3 px-3 py-2 bg-surface border-t border-line">
                  <span className={`w-2 h-2 rounded-full shrink-0 ${statusDot(s.status)}`} aria-hidden />
                  <span className="text-meta text-muted truncate flex-1">
                    {s.detail || (s.status === 'exited' ? 'Session ended' : 'Connection lost')}
                  </span>
                  <button onClick={() => restart(s.id)} className="btn btn-sm btn-quiet gap-2 shrink-0">
                    <RotateCcw className="w-4 h-4" strokeWidth={1.5} />
                    New session
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* ── Status bar (desktop) ───────────────────────────────────
          Shortcut hints used to live here as permanent low-contrast chrome —
          onboarding content occupying the one strip that should carry live
          state. Moved into the Commands popover. */}
      <div className="hidden md:flex items-center gap-3 px-4 h-8 bg-surface border-t border-line text-label text-muted shrink-0">
        <span className="flex items-center gap-2">
          <span className={`w-2 h-2 rounded-full ${statusDot(focused?.status ?? 'connecting')}`} aria-hidden />
          <span className="text-muted">Shell {focused?.index} · {focused?.status ?? 'connecting'}</span>
        </span>
        <span className="w-px h-3 bg-line" aria-hidden />
        <span className="font-mono tabular">{sessions.length} session{sessions.length === 1 ? '' : 's'}</span>
        <span className="w-px h-3 bg-line" aria-hidden />
        <span className="font-mono tabular">{fontSize}px</span>
        <div className="flex-1" />
        {focused?.detail && <span className="font-mono truncate max-w-[28rem]">{focused.detail}</span>}
      </div>

      {/* Mobile: the keys a phone keyboard cannot produce. */}
      <TerminalKeyBar
        disabled={!live}
        onKey={sendKey}
        onPaste={doPaste}
        ctrl={ctrlMod}
        alt={altMod}
        setCtrl={setCtrlMod}
        setAlt={setAltMod}
      />
    </div>
  );
}


function FloatingPanel({ anchor, label, onClose, className, children }: {
  anchor: React.RefObject<HTMLDivElement>; label: string; onClose: () => void;
  className: string; children: React.ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ top: 0, left: 0, visibility: 'hidden' as 'hidden' | 'visible' });
  useLayoutEffect(() => {
    const place = () => {
      if (!anchor.current || !panel.current) return;
      const bounds = anchor.current.getBoundingClientRect();
      const viewport = window.visualViewport;
      const leftEdge = viewport?.offsetLeft ?? 0;
      const topEdge = viewport?.offsetTop ?? 0;
      const width = viewport?.width ?? window.innerWidth;
      const height = viewport?.height ?? window.innerHeight;
      setPosition({
        left: Math.max(leftEdge + 8, Math.min(bounds.left, leftEdge + width - panel.current.offsetWidth - 8)),
        top: Math.max(topEdge + 8, Math.min(bounds.bottom + 8, topEdge + height - panel.current.offsetHeight - 8)),
        visibility: 'visible',
      });
    };
    place();
    panel.current?.querySelector<HTMLElement>('button:not(:disabled), input')?.focus();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    window.visualViewport?.addEventListener('resize', place);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      window.visualViewport?.removeEventListener('resize', place);
    };
  }, [anchor]);
  return createPortal(
    <div ref={panel} data-terminal-popover role="dialog" aria-label={label}
      style={position} className={`fixed z-[100] bg-surface border border-line rounded-card max-w-[calc(100vw-16px)] max-h-[calc(100dvh-16px)] overflow-auto ${className}`}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault(); event.stopPropagation(); onClose();
          anchor.current?.querySelector('button')?.focus();
        }
      }}>{children}</div>, document.body,
  );
}
