import React, { useCallback, useEffect, useMemo, useRef, useState, lazy, Suspense } from 'react';
import {
  ArrowLeft, ArrowUpDown, ChevronDown, ChevronRight, ClipboardPaste, Copy,
  CornerDownRight, Download, Edit2, Eye, EyeOff, FilePlus, FolderPlus, Grid3x3,
  Home, List, MoreHorizontal, PencilLine, Plus, RefreshCw, Scissors, Search,
  Trash2, Upload, X, Zap,
} from 'lucide-react';
import { api, apiGet, apiPost, apiDelete, downloadFile, uploadFiles } from '../lib/api';
import { classifyFile, isEditable, KIND_LABEL } from '../lib/fileTypes';
import { useToast } from '../lib/toast';
import { FileRow, EmptyState, type FileItem } from '../components/files/FileRow';
import { getPlatform, type PlatformInfo } from '../lib/platform';
import Modal from '../components/Modal';

// The editor pulls in CodeMirror and a grammar; the preview pulls in nothing
// heavy but is still dead weight while you are only browsing. Both are split
// out so opening a folder does not download an editor you may never use.
const FileEditor = lazy(() => import('../components/FileEditor'));
const FilePreview = lazy(() => import('../components/FilePreview'));

function OverlayFallback() {
  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-canvas">
      <div className="w-6 h-6 border-2 border-muted border-t-transparent rounded-full animate-spin" />
    </div>
  );
}

interface OpenclawDir {
  path: string;
  workspace: string | null;
  markers: string[];
  entries: number;
  stub: boolean;
}

type SortKey = 'name' | 'size' | 'modified' | 'type';
type SortDir = 'asc' | 'desc';
type ViewMode = 'list' | 'grid';

// Allowed bases now come from the server's runtime detection rather than a
// duplicated literal list. A Debian host's /home/debian is reachable without
// editing source, and the two copies can no longer drift apart.
function baseOf(p: string, bases: string[], fallback: string) {
  const match = bases
    .filter(b => p === b || p.startsWith(b.endsWith('/') ? b : b + '/'))
    .sort((a, b) => b.length - a.length)[0];
  return match || fallback;
}

function parentOf(p: string, bases: string[], fallback: string) {
  const base = baseOf(p, bases, fallback);
  if (p === base) return base;
  const up = p.substring(0, p.lastIndexOf('/')) || '/';
  return up === base || up.startsWith(base.endsWith('/') ? base : base + '/') ? up : base;
}

export default function FileManager() {
  const toast = useToast();

  // Host layout comes from the server. Until it lands we have no honest
  // default, so start empty and navigate once detection resolves.
  const [plat, setPlat] = useState<PlatformInfo | null>(null);
  const bases = plat?.allowedBases ?? [];
  const homePath = plat?.defaultPath ?? '';

  const [currentPath, setCurrentPath] = useState('');
  const [items, setItems] = useState<FileItem[]>([]);
  const [loading, setLoading] = useState(true);
  const pathRef = useRef('');
  const hiddenRef = useRef(false);
  const loadGeneration = useRef(0);
  const loadAbort = useRef<AbortController | null>(null);
  const mutationRef = useRef(false);
  const [mutation, setMutation] = useState(false);
  const uploadBusy = useRef(false);
  const uploadAbort = useRef<(() => void) | null>(null);
  const pasteBusy = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const [showHidden, setShowHidden] = useState(() => {
    try { return localStorage.getItem('vps_show_hidden') === 'true'; }
    catch { return false; }
  });
  const [view, setView] = useState<ViewMode>(() => {
    try { return localStorage.getItem('vps_files_view') === 'grid' ? 'grid' : 'list'; }
    catch { return 'list'; }
  });
  hiddenRef.current = showHidden;
  const [sortKey, setSortKey] = useState<SortKey>('name');
  const [sortDir, setSortDir] = useState<SortDir>('asc');

  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [clipboard, setClipboard] = useState<{ items: string[]; mode: 'copy' | 'cut' } | null>(null);

  const [menu, setMenu] = useState<{ item: FileItem; x: number; y: number } | null>(null);
  const [overflow, setOverflow] = useState(false);

  // Windows-style editable address bar. The breadcrumb is the default view;
  // clicking it (or Ctrl+L) swaps in a real input you can paste a path into.
  const [editingPath, setEditingPath] = useState(false);
  const [pathDraft, setPathDraft] = useState('');
  const pathInputRef = useRef<HTMLInputElement>(null);

  // OpenClaw workspaces are detected server-side, not hard-coded — the agent
  // does not always live under /home/ubuntu.
  const [ocDirs, setOcDirs] = useState<OpenclawDir[] | null>(null);
  const [ocOpen, setOcOpen] = useState(false);
  const [jumpOpen, setJumpOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  const fileRootRef = useRef<HTMLDivElement>(null);
  const menuReturnRef = useRef<HTMLElement | null>(null);
  const [creating, setCreating] = useState<'file' | 'folder' | null>(null);
  const [createName, setCreateName] = useState('');
  const [renaming, setRenaming] = useState<FileItem | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const [editing, setEditing] = useState<FileItem | null>(null);
  const [previewing, setPreviewing] = useState<FileItem | null>(null);

  const [dragOver, setDragOver] = useState(false);
  const [upload, setUpload] = useState<{ percent: number; label: string } | null>(null);

  const [history, setHistory] = useState<string[]>([]);
  const uploadRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const mobileSearchRef = useRef<HTMLInputElement>(null);
  const lastIndexRef = useRef<number | null>(null);

  useEffect(() => { try { localStorage.setItem('vps_show_hidden', String(showHidden)); } catch {} }, [showHidden]);
  useEffect(() => { try { localStorage.setItem('vps_files_view', view); } catch {} }, [view]);

  const load = useCallback(async (target?: string) => {
    const requested = target ?? pathRef.current;
    if (!requested) return;
    const p = requested.replace(/\/+$/, '') || '/';
    const generation = ++loadGeneration.current;
    loadAbort.current?.abort();
    const controller = new AbortController();
    loadAbort.current = controller;
    if (pathRef.current !== p) {
      setItems([]);
      setSelected(new Set());
      lastIndexRef.current = null;
    }
    pathRef.current = p;
    setCurrentPath(p);
    setLoading(true);
    setError(null);
    try {
      const data = await api<{ path: string; items: FileItem[] }>(
        `/api/files/list?path=${encodeURIComponent(p)}&hidden=${hiddenRef.current}`,
        { signal: controller.signal },
      );
      if (generation !== loadGeneration.current || controller.signal.aborted) return;
      pathRef.current = data.path;
      setItems(data.items);
      setCurrentPath(data.path);
      setSelected(new Set());
      lastIndexRef.current = null;
    } catch (e: any) {
      if (generation !== loadGeneration.current || controller.signal.aborted) return;
      setError(e.message || 'Could not read this folder');
    } finally {
      if (generation === loadGeneration.current && !controller.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    getPlatform().then(info => {
      if (!alive) return;
      setPlat(info);
      if (!pathRef.current) {
        pathRef.current = info.defaultPath;
        setCurrentPath(info.defaultPath);
      }
    }).catch(error => {
      if (!alive) return;
      setError(error.message || 'Could not detect the server folders');
      setLoading(false);
    });
    return () => {
      alive = false;
      ++loadGeneration.current;
      loadAbort.current?.abort();
      uploadAbort.current?.();
    };
  }, []);

  useEffect(() => { if (plat) void load(); }, [showHidden, plat, load]);

  const navigate = useCallback((p: string) => {
    if (!p) return;
    const previous = pathRef.current;
    if (p !== previous && previous) setHistory(h => [...h, previous].slice(-50));
    setSearch('');
    void load(p);
  }, [load]);

  const goBack = useCallback(() => {
    const previous = history[history.length - 1];
    if (previous) setHistory(history.slice(0, -1));
    setSearch('');
    void load(previous || parentOf(pathRef.current, bases, homePath));
  }, [history, bases, homePath, load]);

  // ── Sorting + filtering ───────────────────────────────────────────
  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    const filtered = term
      ? items.filter(i => i.name.toLowerCase().includes(term))
      : items;

    const dir = sortDir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      // Folders always lead, regardless of sort column.
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      switch (sortKey) {
        case 'size': return (a.size - b.size) * dir;
        case 'modified':
          return (new Date(a.modified).getTime() - new Date(b.modified).getTime()) * dir;
        case 'type': {
          const at = a.isDirectory ? 'folder' : classifyFile(a.name);
          const bt = b.isDirectory ? 'folder' : classifyFile(b.name);
          return at === bt ? a.name.localeCompare(b.name) : at.localeCompare(bt) * dir;
        }
        default:
          return a.name.localeCompare(b.name, undefined, { numeric: true }) * dir;
      }
    });
  }, [items, search, sortKey, sortDir]);

  useEffect(() => { lastIndexRef.current = null; }, [visible]);

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortKey(key); setSortDir('asc'); }
  };

  // ── Selection ─────────────────────────────────────────────────────
  const toggleSelect = useCallback((item: FileItem, e: any) => {
    const index = visible.findIndex(i => i.path === item.path);
    const anchor = lastIndexRef.current;
    const shift = e?.shiftKey ?? e?.nativeEvent?.shiftKey;
    setSelected(prev => {
      const next = new Set(prev);
      // Shift-click selects the range, like every real file manager.
      if (shift && anchor !== null && anchor >= 0 && anchor < visible.length && index >= 0) {
        const [from, to] = [anchor, index].sort((a, b) => a - b);
        for (let i = from; i <= to; i++) next.add(visible[i].path);
      } else if (next.has(item.path)) {
        next.delete(item.path);
      } else {
        next.add(item.path);
      }
      return next;
    });
    lastIndexRef.current = index;
  }, [visible]);

  const allSelected = visible.length > 0 && visible.every(i => selected.has(i.path));

  // ── Open ──────────────────────────────────────────────────────────
  const open = useCallback((item: FileItem) => {
    if (item.isDirectory) { navigate(item.path); return; }
    if (isEditable(item.name)) { setEditing(item); return; }
    setPreviewing(item);
  }, [navigate]);

  // ── Mutations ─────────────────────────────────────────────────────
  const remove = useCallback(async (paths: string[]) => {
    const many = paths.length > 1;
    const label = many ? `${paths.length} items` : paths[0].split('/').pop();
    const ok = await toast.confirm({
      title: many ? `Delete ${paths.length} items?` : `Delete ${label}?`,
      description: 'This removes them from disk immediately. There is no recycle bin.',
      confirmLabel: 'Delete',
      danger: true,
      requireText: paths.length > 3 ? 'delete' : undefined,
    });
    if (!ok) return;

    const id = toast.loading({ title: `Deleting ${label}…` });
    const failed: string[] = [];
    for (const p of paths) {
      try { await apiDelete('/api/files/delete', { path: p }); }
      catch { failed.push(p.split('/').pop() || p); }
    }
    if (failed.length) {
      toast.update(id, 'error', {
        title: `Failed to delete ${failed.length} item(s)`,
        description: failed.slice(0, 4).join(', '),
      });
    } else {
      toast.update(id, 'success', { title: `Deleted ${label}`, duration: 2500 });
    }
    load();
  }, [toast, load]);

  const create = useCallback(async () => {
    if (mutationRef.current) return;
    const name = createName.trim();
    if (!name || name === '.' || name === '..' || /[\/\0]/.test(name)) {
      toast.error({ title: 'Invalid name', description: 'Use a name without slashes, null characters or dot-only paths.' });
      return;
    }
    if (items.some(i => i.name === name)) {
      toast.error({ title: 'Already exists', description: `"${name}" is already in this folder.` });
      return;
    }
    mutationRef.current = true;
    setMutation(true);
    try {
      if (creating === 'folder') {
        await apiPost('/api/files/mkdir', { path: currentPath, name });
        toast.success({ title: 'Folder created', description: name, duration: 2000 });
      } else {
        await apiPost('/api/files/save', { path: `${currentPath.replace(/\/$/, '')}/${name}`, content: '', createOnly: true });
        toast.success({ title: 'File created', description: name, duration: 2000 });
      }
      setCreating(null);
      setCreateName('');
      load();
    } catch (e: any) {
      toast.error({ title: 'Could not create', description: e.message });
    } finally { mutationRef.current = false; setMutation(false); }
  }, [createName, creating, currentPath, items, toast, load]);

  const rename = useCallback(async () => {
    if (!renaming || mutationRef.current) return;
    const name = renameValue.trim();
    if (name === renaming.name) { setRenaming(null); return; }
    if (!name || name === '.' || name === '..' || /[\/\0]/.test(name)) {
      toast.error({ title: 'Invalid name', description: 'Use a name without slashes, null characters or dot-only paths.' });
      return;
    }
    if (items.some(item => item.name === name && item.path !== renaming.path)) {
      toast.error({ title: 'Already exists', description: `"${name}" is already in this folder.` });
      return;
    }
    mutationRef.current = true;
    setMutation(true);
    try {
      const dir = renaming.path.substring(0, renaming.path.lastIndexOf('/'));
      await apiPost('/api/files/rename', { oldPath: renaming.path, newPath: `${dir}/${name}` });
      toast.success({ title: 'Renamed', description: `${renaming.name} → ${name}`, duration: 2500 });
      setRenaming(null);
      load();
    } catch (e: any) {
      toast.error({ title: 'Rename failed', description: e.message });
    } finally { mutationRef.current = false; setMutation(false); }
  }, [renaming, renameValue, items, toast, load]);

  const paste = useCallback(async () => {
    if (!clipboard || pasteBusy.current || loading) return;
    pasteBusy.current = true;
    const destination = pathRef.current.replace(/\/$/, '');
    const id = toast.loading({
      title: `${clipboard.mode === 'copy' ? 'Copying' : 'Moving'} ${clipboard.items.length} items…`,
    });
    const remaining: string[] = [];
    const failures: string[] = [];
    let completed = 0;
    for (const src of clipboard.items) {
      const name = src.split('/').pop() || src;
      const dest = `${destination}/${name}`;
      if (src === dest) { remaining.push(src); continue; }
      if (dest.startsWith(src.replace(/\/$/, '') + '/')) {
        remaining.push(src);
        failures.push(`${name}: choose a folder outside the source`);
        continue;
      }
      try {
        if (clipboard.mode === 'copy') await apiPost('/api/files/copy', { sourcePath: src, destPath: dest });
        else await apiPost('/api/files/rename', { oldPath: src, newPath: dest });
        completed++;
      } catch (error: any) {
        remaining.push(src);
        failures.push(`${name}: ${error.message || 'Could not transfer'}`);
      }
    }
    if (failures.length) toast.update(id, 'error', {
      title: `${failures.length} items could not be ${clipboard.mode === 'copy' ? 'copied' : 'moved'}`,
      description: failures.slice(0, 3).join(' · '),
    });
    else toast.update(id, completed ? 'success' : 'info', {
      title: completed ? `${completed} items ${clipboard.mode === 'copy' ? 'copied' : 'moved'}` : 'Already in this folder',
      duration: 2500,
    });
    if (clipboard.mode === 'cut') setClipboard(remaining.length ? { ...clipboard, items: remaining } : null);
    pasteBusy.current = false;
    void load();
  }, [clipboard, loading, toast, load]);

  const doUpload = useCallback(async (files: File[]) => {
    if (!files.length || uploadBusy.current || !pathRef.current || loading) return;
    const oversized = files.find(file => file.size > 100 * 1024 * 1024);
    if (oversized) {
      toast.error({ title: 'File too large', description: `${oversized.name} exceeds the 100 MB upload limit` });
      return;
    }
    uploadBusy.current = true;
    const destination = pathRef.current;
    const label = files.length === 1 ? files[0].name : `${files.length} files`;
    setUpload({ percent: 0, label });
    const { promise, abort } = uploadFiles(destination, files, p => setUpload({ percent: p, label }));
    uploadAbort.current = abort;
    try {
      await promise;
      toast.success({ title: 'Uploaded', description: `${label} · ${destination}`, duration: 2500 });
      void load();
    } catch (e: any) {
      toast.error({ title: 'Upload stopped', description: e.message });
    } finally {
      uploadBusy.current = false;
      uploadAbort.current = null;
      setUpload(null);
    }
  }, [toast, load, loading]);

  const download = useCallback((item: FileItem) => {
    const id = toast.loading({
      title: `Preparing ${item.name}${item.isDirectory ? ' (zip)' : ''}…`,
    });
    downloadFile(item.path)
      .then(() => toast.update(id, 'success', { title: `Downloaded ${item.name}`, duration: 2500 }))
      .catch(e => toast.update(id, 'error', { title: 'Download failed', description: e.message }));
  }, [toast]);

  // ── Keyboard shortcuts ────────────────────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (editing || previewing || creating || renaming) return;
      const el = e.target as HTMLElement;
      if (el?.closest('[role="dialog"], [role="alertdialog"]')) return;
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName || '') || el?.isContentEditable;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'l') {
        e.preventDefault(); setPathDraft(pathRef.current); setEditingPath(true);
        requestAnimationFrame(() => { pathInputRef.current?.focus(); pathInputRef.current?.select(); });
        return;
      }

      if (e.key === '/' && !typing) {
        e.preventDefault();
        (window.matchMedia('(min-width: 640px)').matches ? searchRef.current : mobileSearchRef.current)?.focus();
        return;
      }
      if (e.key === 'Escape') {
        setMenu(null); setOverflow(false); setNewOpen(false); setSortOpen(false); setJumpOpen(false); setOcOpen(false);
        if (search) setSearch('');
        else if (selected.size) setSelected(new Set());
        return;
      }
      if (typing) return;

      if (mod && e.key === 'a') {
        e.preventDefault();
        setSelected(new Set(visible.map(i => i.path)));
      } else if (mod && e.key === 'c' && selected.size) {
        e.preventDefault();
        setClipboard({ items: [...selected], mode: 'copy' });
        toast.info({ title: `Copied ${selected.size} item(s)`, duration: 1800 });
      } else if (mod && e.key === 'x' && selected.size) {
        e.preventDefault();
        setClipboard({ items: [...selected], mode: 'cut' });
        toast.info({ title: `Cut ${selected.size} item(s)`, duration: 1800 });
      } else if (mod && e.key === 'v' && clipboard) {
        e.preventDefault(); paste();
      } else if (e.key === 'Delete' && selected.size) {
        remove([...selected]);
      } else if (e.key === 'Backspace') {
        e.preventDefault(); goBack();
      } else if (e.key === 'F5' || (mod && e.key === 'r')) {
        e.preventDefault(); load();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, previewing, creating, renaming, search, selected, visible, clipboard, paste, remove, goBack, load, toast]);

  const inOpenclaw = !!ocDirs?.some(d => (currentPath === d.path || currentPath.startsWith(d.path + '/')));
  const parts = currentPath.split('/').filter(Boolean);

  // Detect OpenClaw workspaces once per session.
  useEffect(() => {
    apiGet<{ dirs: OpenclawDir[] }>('/api/files/openclaw')
      .then(d => setOcDirs(d.dirs || []))
      .catch(() => setOcDirs([]));
  }, []);

  const beginEditPath = useCallback(() => {
    setPathDraft(currentPath);
    setEditingPath(true);
    requestAnimationFrame(() => {
      pathInputRef.current?.focus();
      pathInputRef.current?.select();
    });
  }, [currentPath]);

  const commitPath = useCallback(() => {
    const raw = pathDraft.trim();
    setEditingPath(false);
    if (!raw || raw === currentPath) return;
    // Accept pasted paths with a trailing slash or stray whitespace.
    const clean = raw.replace(/\/+$/, '') || '/';
    navigate(clean);
  }, [pathDraft, currentPath, navigate]);

  const openOpenclaw = useCallback((dir: OpenclawDir) => {
    hiddenRef.current = true;
    setShowHidden(true);
    navigate(dir.workspace || dir.path);
    setOcOpen(false);
    setOverflow(false);
  }, [navigate]);

  useEffect(() => {
    if (!menu && !newOpen && !sortOpen && !jumpOpen && !ocOpen && !overflow) return;
    const previous = document.activeElement;
    if (previous instanceof HTMLElement && !previous.closest('[role="menu"]')) menuReturnRef.current = previous;
    const frame = requestAnimationFrame(() => {
      const menus = fileRootRef.current?.querySelectorAll<HTMLElement>('[role="menu"]');
      const activeMenu = menus?.[menus.length - 1];
      activeMenu?.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [menu, newOpen, sortOpen, jumpOpen, ocOpen, overflow]);

  return (
    <div
      ref={fileRootRef}
      onKeyDown={event => {
        const currentMenu = (event.target as HTMLElement).closest('[role="menu"]');
        if (!currentMenu) return;
        const controls = Array.from(currentMenu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
        if (event.key === 'Escape') {
          event.preventDefault(); event.stopPropagation();
          setMenu(null); setNewOpen(false); setSortOpen(false); setJumpOpen(false); setOcOpen(false); setOverflow(false);
          menuReturnRef.current?.focus();
          return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key) || !controls.length) return;
        event.preventDefault();
        const index = controls.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? controls.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + controls.length) % controls.length;
        controls[next]?.focus();
      }}
      className="flex flex-col min-h-0 h-full max-lg:h-[calc(100dvh-3.5rem)] bg-canvas"
      onClick={() => { setMenu(null); setOverflow(false); setNewOpen(false); setSortOpen(false); setJumpOpen(false); setOcOpen(false); }}
      onDragOver={e => { e.preventDefault(); if (!editing && !previewing && !creating && !renaming) setDragOver(true); }}
      onDragLeave={e => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={e => {
        e.preventDefault();
        if (editing || previewing || creating || renaming) return;
        setDragOver(false);
        doUpload(Array.from(e.dataTransfer.files));
      }}
    >
      <header className="hidden lg:flex items-center justify-between gap-4 px-6 py-5 border-b border-line">
        <div><h1 className="text-[28px] leading-8 font-medium text-ink">Files</h1><p className="text-meta text-muted mt-1">Browse, edit and transfer server files</p></div>
        <span className="text-label font-mono text-muted">{loading ? 'Loading folder…' : `${items.length} items`}</span>
      </header>
      {/* ── Toolbar ─────────────────────────────────────────────── */}
      <div className="shrink-0 border-b border-line bg-surface">
        {/* Row 1: navigation + search */}
        <div className="flex items-center gap-2 px-2 sm:px-3 h-12">
          <button className="btn-icon !w-8 !h-8 max-md:!w-10 max-md:!h-10" onClick={goBack} aria-label="Go back">
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
          </button>
          <button
            className="btn-icon !w-8 !h-8 max-md:!w-10 max-md:!h-10"
            onClick={() => navigate(baseOf(currentPath, bases, homePath))}
            aria-label="Go to base folder"
          >
            <Home className="w-4 h-4" aria-hidden="true" />
          </button>

          {/* Address bar.
           *
           * Breadcrumb by default; click it (or Ctrl+L) to get a real editable
           * path input you can paste into, Windows Explorer style. */}
          {editingPath ? (
            <div className="flex-1 min-w-0 flex items-center gap-2">
              <input
                ref={pathInputRef}
                value={pathDraft}
                onChange={e => setPathDraft(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') { e.preventDefault(); commitPath(); }
                  if (e.key === 'Escape') { e.preventDefault(); setEditingPath(false); }
                }}
                onBlur={commitPath}
                spellCheck={false}
                autoComplete="off"
                aria-label="Folder path"
                placeholder="/var/www/example.com"
                className="field !h-9 font-mono text-meta flex-1 min-w-0"
              />
              <button
                className="btn-icon !w-8 !h-8 shrink-0"
                onMouseDown={e => e.preventDefault()}
                onClick={() => setEditingPath(false)}
                aria-label="Cancel path edit"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          ) : (
          <nav
            aria-label="Breadcrumb"
            className="group flex-1 min-w-0 flex items-center justify-end sm:justify-start gap-0.5
                       overflow-x-auto scrollbar-none mask-fade-l sm:[mask-image:none]
                       rounded-control hover:bg-raised/50 transition-colors"
            onDoubleClick={beginEditPath}
          >
            <span className="flex items-center gap-0.5 shrink-0">
              {/* Explicit filesystem root, so a one-segment path like /root
                  reads as a path and not as a bare word (or a username). */}
              <button
                onClick={() => navigate('/')}
                aria-label="Filesystem root"
                className="px-2 h-8 rounded-control text-body text-muted font-mono
                           hover:text-ink hover:bg-raised transition-colors shrink-0"
              >
                /
              </button>
              {parts.map((part, i) => {
                const target = '/' + parts.slice(0, i + 1).join('/');
                const last = i === parts.length - 1;
                return (
                  <React.Fragment key={target}>
                    {i > 0 && <ChevronRight className="w-4 h-4 text-muted shrink-0" aria-hidden="true" />}
                    <button
                      onClick={() => !last && navigate(target)}
                      disabled={last}
                      aria-current={last ? 'page' : undefined}
                      className={`px-2 h-8 rounded-control whitespace-nowrap transition-colors
                                  ${last
                                    ? 'text-body text-ink font-medium cursor-default'
                                    : 'text-meta text-muted underline decoration-line-strong decoration-dotted underline-offset-4 hover:text-ink hover:decoration-muted hover:bg-raised'}`}
                    >
                      {part}
                    </button>
                  </React.Fragment>
                );
              })}
            </span>

            <button
              onClick={beginEditPath}
              aria-label="Edit path"
              title="Edit path (Ctrl+L)"
              className="ml-1 shrink-0 px-2 h-8 max-md:h-10 rounded-control text-label text-muted
                         hover:text-ink hover:bg-raised transition-colors
                         md:opacity-0 md:group-hover:opacity-100 md:focus:opacity-100"
            >
              <PencilLine className="w-4 h-4" aria-hidden="true" />
            </button>
          </nav>
          )}

          <div className="relative hidden sm:block">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" aria-hidden="true" />
            <input
              ref={searchRef}
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Filter files"
              aria-label="Filter files in this folder"
              className="field !h-8 !w-44 lg:!w-56 !pl-8 !pr-7"
            />
            {search && (
              <button
                onClick={() => setSearch('')}
                aria-label="Clear filter"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-ink"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
          </div>

          <button
            className="btn-icon !w-8 !h-8 max-md:!w-10 max-md:!h-10"
            onClick={() => load()}
            aria-label="Refresh folder"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </button>
        </div>

        {/* Row 2: actions.
         *
         * Desktop keeps one chip treatment across the whole row. Mobile shows
         * only New / Upload and folds the six secondary toggles into an
         * overflow sheet — six unlabelled icons in a row was unreadable, and
         * the targets were under the 44px floor.
         */}
        <div className="flex flex-wrap items-center gap-2 px-2 sm:px-3 py-2 sm:py-1 min-h-14 sm:min-h-11 border-t border-line/60 min-w-0">
          {/* Actions cluster. One filled primary (Upload) and a single New
           * split button. Previously "New folder" and "New file" each burned
           * a top-level slot on the same verb, and every control had equal
           * weight — so nothing read as primary. */}
          <div className="relative shrink-0">
            <button
              className="btn btn-quiet btn-sm max-sm:!h-10 max-sm:!px-3"
              onClick={e => { e.stopPropagation(); setNewOpen(o => !o); setSortOpen(false); setJumpOpen(false); setOcOpen(false); }}
              aria-expanded={newOpen}
              aria-haspopup="menu"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>New</span>
              <ChevronDown className="w-4 h-4 opacity-50" aria-hidden="true" />
            </button>
            {newOpen && (
              <div
                className="absolute left-0 top-10 z-40 w-44 card py-1"
                onClick={e => e.stopPropagation()}
                role="menu"
              >
                <SheetItem
                  icon={FolderPlus}
                  label="Folder"
                  onClick={() => { setCreating('folder'); setCreateName(''); setNewOpen(false); }}
                />
                <SheetItem
                  icon={FilePlus}
                  label="File"
                  onClick={() => { setCreating('file'); setCreateName(''); setNewOpen(false); }}
                />
              </div>
            )}
          </div>

          <button
            className="btn btn-primary btn-sm shrink-0 max-sm:!h-10 max-sm:!px-3"
            onClick={() => uploadRef.current?.click()}
          >
            <Upload className="w-4 h-4" aria-hidden="true" />
            <span>Upload</span>
          </button>

          {clipboard && (
            <button
              className="btn btn-quiet btn-sm shrink-0 max-sm:!h-10 max-sm:!px-3"
              onClick={paste}
            >
              <ClipboardPaste className="w-4 h-4" aria-hidden="true" />
              <span className="hidden sm:inline">Paste ({clipboard.items.length})</span>
              <span className="sm:hidden">{clipboard.items.length}</span>
            </button>
          )}

          {/* Secondary controls: view state, visually distinct from actions.
           * These were text buttons identical in weight to New/Upload, so
           * actions and state read as the same thing. Now: segmented view
           * control, icon toggle, and a value-only sort dropdown. */}
          <span className="hidden sm:flex items-center gap-2">
            <span className="w-px h-5 bg-line mx-2" aria-hidden="true" />

            <span
              className="inline-flex items-center p-0.5 rounded-control bg-raised/70 border border-line/70"
              role="group"
              aria-label="View mode"
            >
              {(['list', 'grid'] as ViewMode[]).map(v => (
                <button
                  key={v}
                  onClick={() => setView(v)}
                  aria-pressed={view === v}
                  aria-label={`${v} view`}
                  title={`${v} view`}
                  className={`w-8 h-8 rounded-control flex items-center justify-center transition-colors
                              ${view === v
                                ? 'bg-canvas text-ink'
                                : 'text-muted hover:text-ink'}`}
                >
                  {v === 'list'
                    ? <List className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                    : <Grid3x3 className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />}
                </button>
              ))}
            </span>

            <button
              className={`btn btn-sm !font-normal ${showHidden
                            ? '!text-ink !bg-raised !border-line-strong'
                            : 'btn-quiet'}`}
              onClick={() => setShowHidden(h => !h)}
              aria-pressed={showHidden}
              aria-label={showHidden ? 'Hide hidden files' : 'Show hidden files'}
              title={showHidden ? 'Hidden files are shown' : 'Hidden files are not shown'}
            >
              {showHidden
                ? <Eye className="w-4 h-4" strokeWidth={1.5} aria-hidden="true" />
                : <EyeOff className="w-4 h-4 text-muted" strokeWidth={1.5} aria-hidden="true" />}
              <span className="hidden lg:inline">Hidden</span>
            </button>

            <div className="relative">
              <button
                className="btn btn-quiet btn-sm !font-normal"
                onClick={e => { e.stopPropagation(); setSortOpen(o => !o); setNewOpen(false); setJumpOpen(false); setOcOpen(false); }}
                aria-expanded={sortOpen}
                aria-haspopup="menu"
                title="Sort order"
              >
                <ArrowUpDown className="w-4 h-4 text-muted" strokeWidth={1.5} aria-hidden="true" />
                <span className="hidden lg:inline capitalize">
                  {sortKey} {sortDir === 'asc' ? '↑' : '↓'}
                </span>
              </button>
              {sortOpen && (
                <div
                  className="absolute right-0 top-10 z-40 w-44 card py-1"
                  onClick={e => e.stopPropagation()}
                  role="menu"
                >
                  {(['name', 'size', 'modified', 'type'] as SortKey[]).map(k => (
                    <SheetItem
                      key={k}
                      icon={ArrowUpDown}
                      active={sortKey === k}
                      label={`${k[0].toUpperCase()}${k.slice(1)}${sortKey === k ? (sortDir === 'asc' ? '  ↑' : '  ↓') : ''}`}
                      onClick={() => { toggleSort(k); setSortOpen(false); }}
                    />
                  ))}
                </div>
              )}
            </div>

            <span className="w-px h-5 bg-line mx-2" aria-hidden="true" />

            {/* Jump to — desktop equivalent of the mobile sheet's base picker.
                This was missing entirely on desktop. */}
            <div className="relative">
              <button
                className="btn btn-quiet btn-sm !font-normal"
                onClick={e => { e.stopPropagation(); setJumpOpen(o => !o); setOcOpen(false); setSortOpen(false); setNewOpen(false); }}
                aria-expanded={jumpOpen}
                aria-haspopup="menu"
              >
                <CornerDownRight className="w-4 h-4 text-muted" strokeWidth={1.5} aria-hidden="true" />
                <span className="hidden lg:inline">Jump to</span>
                <ChevronDown className="w-4 h-4 opacity-50" aria-hidden="true" />
              </button>

              {jumpOpen && (
                <div
                  className="absolute left-0 top-10 z-40 w-52 card py-1"
                  onClick={e => e.stopPropagation()}
                  role="menu"
                >
                  <p className="px-3 py-2 text-label text-muted border-b border-line mb-1">Base folders</p>
                  {bases.map(b => (
                    <SheetItem
                      key={b}
                      icon={FolderPlus}
                      label={b}
                      mono
                      active={baseOf(currentPath, bases, homePath) === b}
                      onClick={() => { navigate(b); setJumpOpen(false); }}
                    />
                  ))}
                </div>
              )}
            </div>

            {/* OpenClaw — detected, not hard-coded. One install goes straight
                there; several give a picker. */}
            <div className="relative">
              <button
                className={`btn btn-sm !font-normal ${inOpenclaw ? '!text-ink !bg-raised' : 'btn-quiet'}`}
                title="Open a detected OpenClaw agent workspace"
                disabled={ocDirs !== null && ocDirs.length === 0}
                onClick={e => {
                  e.stopPropagation();
                  if (!ocDirs?.length) return;
                  if (ocDirs.length === 1) openOpenclaw(ocDirs[0]);
                  else { setOcOpen(o => !o); setJumpOpen(false); setSortOpen(false); setNewOpen(false); }
                }}
                aria-expanded={ocOpen}
              >
                <Zap className={`w-4 h-4 ${inOpenclaw ? '' : 'text-muted'}`} strokeWidth={1.5} aria-hidden="true" />
                <span className="hidden lg:inline">
                  {ocDirs === null ? 'Workspaces…' : ocDirs.length === 0 ? 'No workspace' : 'OpenClaw'}
                </span>
                {!!ocDirs && ocDirs.length > 1 && (
                  <ChevronDown className="w-4 h-4 opacity-50" aria-hidden="true" />
                )}
              </button>

              {ocOpen && !!ocDirs?.length && (
                <div
                  className="absolute right-0 top-10 z-40 w-72 max-w-[calc(100vw-16px)] max-h-[calc(100dvh-12rem)] overflow-y-auto card py-1"
                  onClick={e => e.stopPropagation()}
                  role="menu"
                >
                  <p className="px-3 py-2 text-label text-muted border-b border-line mb-1">
                    Detected workspaces
                  </p>
                  {ocDirs.map(d => (
                    <button
                      key={d.path}
                      role="menuitem"
                      onClick={() => openOpenclaw(d)}
                      className="w-full text-left px-3 py-2 hover:bg-raised transition-colors"
                    >
                      <span className="block text-meta text-ink font-mono truncate">
                        {d.workspace || d.path}
                      </span>
                      <span className="block text-label text-muted mt-1">
                        {d.stub
                          ? 'state only · no workspace'
                          : `${d.markers.slice(0, 3).join(', ')} · ${d.entries} entries`}
                      </span>
                    </button>
                  ))}
                  {inOpenclaw && (
                    <>
                      <div className="border-t border-line my-1" />
                      <SheetItem
                        icon={ArrowLeft}
                        label="Leave workspace"
                        onClick={() => { navigate(homePath); setOcOpen(false); }}
                      />
                    </>
                  )}
                </div>
              )}
            </div>
          </span>

          <div className="ml-auto flex items-center gap-2 shrink-0">
            {/* Mobile overflow */}
            <div className="sm:hidden relative">
              <button
                className="btn btn-quiet btn-sm !h-11 !px-3"
                onClick={e => { e.stopPropagation(); setOverflow(o => !o); }}
                aria-label="More options"
                aria-expanded={overflow}
              >
                <MoreHorizontal className="w-4 h-4" aria-hidden="true" />
              </button>

              {overflow && (
                <div
                  className="absolute right-0 top-12 z-40 w-56 max-h-[calc(100dvh-12rem)] overflow-y-auto card py-1"
                  onClick={e => e.stopPropagation()}
                  role="menu"
                >
                  <SheetItem
                    icon={FilePlus}
                    label="New file"
                    onClick={() => { setCreating('file'); setCreateName(''); setOverflow(false); }}
                  />
                  <SheetItem
                    icon={showHidden ? Eye : EyeOff}
                    label={showHidden ? 'Hide hidden files' : 'Show hidden files'}
                    onClick={() => { setShowHidden(h => !h); setOverflow(false); }}
                  />
                  <SheetItem
                    icon={view === 'list' ? Grid3x3 : List}
                    label={view === 'list' ? 'Grid view' : 'List view'}
                    onClick={() => { setView(v => (v === 'list' ? 'grid' : 'list')); setOverflow(false); }}
                  />
                  <SheetItem
                    icon={ArrowUpDown}
                    label={`Sort: ${sortKey} (${sortDir})`}
                    onClick={() => { toggleSort(sortKey === 'name' ? 'modified' : 'name'); setOverflow(false); }}
                  />
                  <div className="border-t border-line my-1" />
                  {ocDirs === null ? (
                    <p className="px-3 py-2 text-meta text-muted">Looking for OpenClaw…</p>
                  ) : ocDirs.length === 0 ? (
                    <p className="px-3 py-2 text-meta text-muted">No OpenClaw install found</p>
                  ) : inOpenclaw ? (
                    <SheetItem
                      icon={ArrowLeft}
                      label="Leave workspace"
                      onClick={() => { navigate(homePath); setOverflow(false); }}
                    />
                  ) : (
                    ocDirs.map(d => (
                      <SheetItem
                        key={d.path}
                        icon={Zap}
                        mono
                        label={d.stub ? `${d.path} (state only)` : (d.workspace || d.path)}
                        onClick={() => openOpenclaw(d)}
                      />
                    ))
                  )}
                  <div className="px-3 py-2">
                    <label htmlFor="base-jump" className="text-label text-muted block mb-2">Jump to</label>
                    <select
                      id="base-jump"
                      value={baseOf(currentPath, bases, homePath)}
                      onChange={e => { navigate(e.target.value); setOverflow(false); }}
                      className="field !h-10"
                    >
                      {bases.map(b => <option key={b} value={b}>{b}</option>)}
                    </select>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Mobile filter */}
        <div className="sm:hidden px-2 pb-2">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted" aria-hidden="true" />
            <input
              ref={mobileSearchRef}
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Filter this folder…"
              aria-label="Filter files in this folder"
              className="field !h-11 !pl-8"
            />
          </div>
        </div>

        {selected.size > 0 && (
          <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-t border-line bg-raised">
            <span className="text-meta text-ink mr-auto">{selected.size} selected</span>
            <button className="btn btn-quiet btn-sm" onClick={() => setClipboard({ items: [...selected], mode: 'copy' })}><Copy className="w-4 h-4" />Copy</button>
            <button className="btn btn-quiet btn-sm" onClick={() => setClipboard({ items: [...selected], mode: 'cut' })}><Scissors className="w-4 h-4" />Cut</button>
            <button className="btn btn-danger btn-sm" onClick={() => remove([...selected])}><Trash2 className="w-4 h-4" />Delete</button>
            <button className="btn-icon" onClick={() => setSelected(new Set())} aria-label="Clear selection"><X className="w-4 h-4" /></button>
          </div>
        )}

        {/* Upload progress */}
        {upload && (
          <div className="px-3 py-2 border-t border-line bg-raised">
            <div className="flex items-center justify-between text-meta text-muted mb-2">
              <span className="truncate">Uploading {upload.label}</span>
              <span className="tabular shrink-0 ml-2">{upload.percent}%</span>
              <button className="btn btn-quiet btn-sm ml-2" onClick={() => uploadAbort.current?.()}>Cancel</button>
            </div>
            <div className="h-1 rounded-full bg-line overflow-hidden">
              <div
                className="h-full bg-accent origin-left transition-transform duration-150"
                style={{ transform: `scaleX(${upload.percent / 100})` }}
              />
            </div>
          </div>
        )}
      </div>

      {/* ── Column headers (list view, desktop) ─────────────────── */}
      {view === 'list' && visible.length > 0 && (
        <div className="hidden sm:grid shrink-0 grid-cols-[32px_minmax(0,1fr)_32px] sm:grid-cols-[32px_minmax(0,1fr)_80px_32px] lg:grid-cols-[32px_minmax(0,1fr)_80px_112px_32px] xl:grid-cols-[32px_minmax(0,1fr)_56px_80px_112px_32px] items-center gap-3
                        px-3 sm:px-4 h-8 border-b border-line bg-surface text-label text-muted">
          <input type="checkbox" aria-label="Select all files" checked={allSelected}
            onChange={() => setSelected(allSelected ? new Set() : new Set(visible.map(item => item.path)))}
            className="w-4 h-4 mx-auto accent-accent cursor-pointer" />
          <SortHeader label="Name" active={sortKey === 'name'} dir={sortDir} onClick={() => toggleSort('name')} />
          <span className="hidden xl:block w-14 text-right">
            <SortHeader label="Type" align="right" active={sortKey === 'type'} dir={sortDir} onClick={() => toggleSort('type')} />
          </span>
          <span className="hidden sm:block"><SortHeader label="Size" align="right" width="w-20" active={sortKey === 'size'} dir={sortDir} onClick={() => toggleSort('size')} /></span>
          <span className="hidden lg:block w-28 text-right">
            <SortHeader label="Modified" align="right" active={sortKey === 'modified'} dir={sortDir} onClick={() => toggleSort('modified')} />
          </span>
          <span />
        </div>
      )}

      {/* ── Body ────────────────────────────────────────────────── */}
      <div className="flex-1 min-h-0 overflow-auto relative">
        {loading && items.length === 0 && (
          <div className="h-full flex items-center justify-center">
            <div className="w-6 h-6 border-2 border-muted border-t-transparent rounded-full animate-spin" />
          </div>
        )}

        {error && (
          <div className="empty h-full justify-center">
            <X className="w-4 h-4 text-danger mb-2" aria-hidden="true" />
            <p className="empty-title">Could not read this folder</p>
            <p className="empty-sub">{error}</p>
            <div className="flex gap-2 mt-4">
              <button className="btn btn-primary" onClick={() => load()}>Retry</button>
              <button className="btn btn-quiet" onClick={() => navigate(homePath)}>Go to {homePath || 'home'}</button>
            </div>
          </div>
        )}

        {!error && !loading && visible.length === 0 && (
          <EmptyState
            searching={!!search.trim()}
            onNewFile={() => { setCreating('file'); setCreateName(''); }}
            onNewFolder={() => { setCreating('folder'); setCreateName(''); }}
            onUpload={() => uploadRef.current?.click()}
          />
        )}

        {!error && visible.length > 0 && (
          view === 'grid' ? (
            <div className="grid gap-2 p-3
                            grid-cols-[repeat(auto-fill,minmax(128px,1fr))]">
              {visible.map(item =>
                  <FileRow
                    key={item.path}
                    item={item}
                    view="grid"
                    selected={selected.has(item.path)}
                    cut={clipboard?.mode === 'cut' && clipboard.items.includes(item.path)}
                    onOpen={open}
                    onToggle={toggleSelect}
                    onMenu={(it, x, y) => setMenu({ item: it, x, y })}
                  />
              )}
            </div>
          ) : (
            <div role="table" aria-label="Files">
              {visible.map(item =>
                  <FileRow
                    key={item.path}
                    item={item}
                    view="list"
                    selected={selected.has(item.path)}
                    cut={clipboard?.mode === 'cut' && clipboard.items.includes(item.path)}
                    onOpen={open}
                    onToggle={toggleSelect}
                    onMenu={(it, x, y) => setMenu({ item: it, x, y })}
                  />
              )}
            </div>
          )
        )}

        {dragOver && (
          <div className="absolute inset-0 z-30 flex items-center justify-center
                          bg-canvas/80 border-2 border-dashed border-accent rounded-card m-2 pointer-events-none">
            <div className="text-center">
              <Upload className="w-4 h-4 text-accent mx-auto mb-2" aria-hidden="true" />
              <p className="text-body text-ink font-medium">Drop to upload</p>
              <p className="text-meta text-muted">into {currentPath}</p>
            </div>
          </div>
        )}
      </div>

      {/* ── Status bar ──────────────────────────────────────────── */}
      <footer className="shrink-0 flex items-center justify-between gap-3 px-3 h-8
                         border-t border-line bg-surface text-label text-muted">
        <span className="truncate">
          {visible.length} item{visible.length === 1 ? '' : 's'}
          {search.trim() && ` of ${items.length}`}
          {selected.size > 0 && ` · ${selected.size} selected`}
        </span>
        <span className="hidden sm:inline shrink-0">
          {visible.length > 0 ? 'Enter opens · / filters · Del removes' : ''}
        </span>
      </footer>

      <input
        ref={uploadRef}
        type="file"
        multiple
        className="hidden"
        onChange={e => {
          doUpload(Array.from(e.target.files || []));
          e.target.value = '';
        }}
      />

      {/* ── Context menu ────────────────────────────────────────── */}
      {menu && (
        <div
          className="fixed z-[100] w-44 max-h-[calc(100dvh-16px)] overflow-y-auto card py-1"
          style={{
            top: Math.max(8, Math.min(menu.y, window.innerHeight - 400)),
            left: Math.max(8, Math.min(menu.x, window.innerWidth - 184)),
          }}
          onClick={e => e.stopPropagation()}
          role="menu"
        >
          <p className="px-3 py-2 text-label text-muted truncate border-b border-line mb-1">
            {menu.item.isDirectory ? 'Folder' : KIND_LABEL[classifyFile(menu.item.name)]}
          </p>
          {!menu.item.isDirectory && isEditable(menu.item.name) && (
            <MenuItem label="Edit" onClick={() => { setEditing(menu.item); setMenu(null); }} />
          )}
          {!menu.item.isDirectory && !isEditable(menu.item.name) && (
            <MenuItem label="Preview" onClick={() => { setPreviewing(menu.item); setMenu(null); }} />
          )}
          <MenuItem
            icon={Download}
            label={menu.item.isDirectory ? 'Download as zip' : 'Download'}
            onClick={() => { download(menu.item); setMenu(null); }}
          />
          <MenuItem
            icon={Edit2}
            label="Rename"
            onClick={() => { setRenaming(menu.item); setRenameValue(menu.item.name); setMenu(null); }}
          />
          <MenuItem
            icon={Copy}
            label="Copy"
            onClick={() => { setClipboard({ items: [menu.item.path], mode: 'copy' }); setMenu(null); }}
          />
          <MenuItem
            icon={Scissors}
            label="Cut"
            onClick={() => { setClipboard({ items: [menu.item.path], mode: 'cut' }); setMenu(null); }}
          />
          <div className="border-t border-line my-1" />
          <MenuItem
            icon={Trash2}
            label="Delete"
            danger
            onClick={() => { const it = menu.item; setMenu(null); remove([it.path]); }}
          />
        </div>
      )}

      {creating && (
        <Modal title={creating === 'folder' ? 'New folder' : 'New file'} onClose={() => { if (!mutation) setCreating(null); }}>
          <form className="p-6 pt-2 space-y-4" onSubmit={event => { event.preventDefault(); void create(); }}>
            <p className="text-meta text-muted font-mono break-all">{currentPath}</p>
            <label className="block text-label text-muted">{creating === 'folder' ? 'Folder name' : 'File name'}
              <input autoFocus required value={createName} onChange={event => setCreateName(event.target.value)} disabled={mutation} className="field mt-2" placeholder={creating === 'folder' ? 'Folder name' : 'notes.md'} />
            </label>
            <div className="flex justify-end gap-2"><button type="button" disabled={mutation} className="btn btn-quiet" onClick={() => setCreating(null)}>Cancel</button><button type="submit" disabled={mutation || !createName.trim()} className="btn btn-primary">{mutation ? 'Creating…' : 'Create'}</button></div>
          </form>
        </Modal>
      )}
      {renaming && (
        <Modal title="Rename item" onClose={() => { if (!mutation) setRenaming(null); }}>
          <form className="p-6 pt-2 space-y-4" onSubmit={event => { event.preventDefault(); void rename(); }}>
            <p className="text-meta text-muted break-all">{renaming.name}</p>
            <label className="block text-label text-muted">New name
              <input autoFocus required value={renameValue} onChange={event => setRenameValue(event.target.value)} disabled={mutation} className="field mt-2" />
            </label>
            <div className="flex justify-end gap-2"><button type="button" disabled={mutation} className="btn btn-quiet" onClick={() => setRenaming(null)}>Cancel</button><button type="submit" disabled={mutation || !renameValue.trim()} className="btn btn-primary">{mutation ? 'Renaming…' : 'Rename'}</button></div>
          </form>
        </Modal>
      )}

      {/* ── Overlays ────────────────────────────────────────────── */}
      {editing && (
        <Suspense fallback={<OverlayFallback />}>
          <FileEditor
            key={editing.path}
            path={editing.path}
            name={editing.name}
            onClose={() => setEditing(null)}
            onSaved={() => load()}
          />
        </Suspense>
      )}

      {previewing && (
        <Suspense fallback={<OverlayFallback />}>
          <FilePreview
            key={previewing.path}
            path={previewing.path}
            name={previewing.name}
            size={previewing.size}
            onClose={() => setPreviewing(null)}
            onDownload={() => download(previewing)}
          />
        </Suspense>
      )}
    </div>
  );
}

function SortHeader({ label, active, dir, onClick, align = 'left', width = '' }: {
  label: string; active: boolean; dir: SortDir; onClick: () => void;
  align?: 'left' | 'right'; width?: string;
}) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      aria-label={`Sort by ${label.toLowerCase()}${active ? `, ${dir === 'asc' ? 'ascending' : 'descending'}` : ''}`}
      className={`${width} flex items-center gap-1 hover:text-ink transition-colors
                  ${align === 'right' ? 'justify-end' : ''}
                  ${active ? 'text-ink' : ''}`}
    >
      {label}
      {active && <span aria-hidden="true">{dir === 'asc' ? '↑' : '↓'}</span>}
    </button>
  );
}

function SheetItem({ icon: Icon, label, onClick, mono, active }: {
  icon: any; label: string; onClick: () => void; mono?: boolean; active?: boolean;
}) {
  return (
    <button
      role="menuitem"
      onClick={onClick}
      className={`w-full flex items-center gap-3 px-3 h-11 text-body
                 hover:bg-raised transition-colors text-left
                 ${active ? 'text-accent' : 'text-ink'}`}
    >
      <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-accent' : 'text-muted'}`} aria-hidden="true" />
      <span className={`truncate ${mono ? 'font-mono text-meta' : ''}`}>{label}</span>
    </button>
  );
}

function MenuItem({ icon: Icon, label, onClick, danger }: {
  icon?: any; label: string; onClick: () => void; danger?: boolean;
}) {
  return (
    <button
      role="menuitem"
      onClick={onClick}
      className={`w-full flex items-center gap-2 px-3 h-10 text-body transition-colors
                  ${danger ? 'text-danger hover:bg-danger/10' : 'text-ink hover:bg-raised'}`}
    >
      {Icon && <Icon className="w-4 h-4" aria-hidden="true" />}
      {label}
    </button>
  );
}
