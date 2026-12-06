import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, Check, CornerDownLeft, Hash, Indent, Outdent,
  Redo2, Save, Search, Settings2, Slash, Type, Undo2, WrapText, X,
} from 'lucide-react';
import CodeEditor, { type CodeEditorHandle, type CursorInfo } from './CodeEditor';
import { languageLabel } from '../lib/editorLanguages';
import { useToast } from '../lib/toast';
import { ApiError, apiGet, apiPost } from '../lib/api';
import { formatBytes } from '../lib/utils';
import { createSaveQueue, type SaveQueue } from '../lib/editorSaveQueue';
import { useWorkspaceDialog } from '../lib/workspaceDialog';
import { useNavigationGuard } from '../lib/navigation';

interface Props {
  path: string;
  name: string;
  onClose: () => void;
  onSaved?: () => void;
}

interface Prefs {
  wrap: boolean;
  lineNumbers: boolean;
  fontSize: number;
  tabSize: number;
  useTabs: boolean;
  autoSave: boolean;
}

const PREF_KEY = 'vps_editor_prefs';

function loadPrefs(): Prefs {
  const fallback: Prefs = {
    wrap: true, lineNumbers: true, fontSize: 13,
    tabSize: 2, useTabs: false, autoSave: false,
  };
  try {
    const raw = localStorage.getItem(PREF_KEY);
    const parsed = raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
    return {
      wrap: parsed.wrap !== false, lineNumbers: parsed.lineNumbers !== false,
      autoSave: parsed.autoSave === true, useTabs: parsed.useTabs === true,
      fontSize: Number.isFinite(parsed.fontSize) ? Math.max(10, Math.min(24, parsed.fontSize)) : 13,
      tabSize: [2, 4, 8].includes(parsed.tabSize) ? parsed.tabSize : 2,
    };
  } catch { return fallback; }
}

/** Keys a phone keyboard does not have, but code needs constantly. */
const MOBILE_KEYS = ['\t', '{', '}', '(', ')', '[', ']', '<', '>', '=', '"', "'", '`', '|', '&', '$', '_', '-', '/', ':', ';', '*', '#', '!'];

export default function FileEditor({ path, name, onClose, onSaved }: Props) {
  const toast = useToast();
  const editorRef = useRef<CodeEditorHandle>(null);
  const dialog = useWorkspaceDialog();
  const alive = useRef(true);
  const contentRef = useRef('');
  const savedRef = useRef('');
  const revisionRef = useRef<string>();
  const conflictRef = useRef(false);
  const reloadingRef = useRef(false);
  const readyRef = useRef(false);
  const justSavedTimer = useRef<ReturnType<typeof setTimeout>>();
  const closingRef = useRef(false);

  const [content, setContent] = useState('');
  const [savedContent, setSavedContent] = useState('');
  const [conflict, setConflict] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [documentVersion, setDocumentVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [fileSize, setFileSize] = useState(0);
  const [cursor, setCursor] = useState<CursorInfo>({
    line: 1, col: 1, selLength: 0, selLines: 0, totalLines: 1,
  });

  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [showSettings, setShowSettings] = useState(false);
  const settingsRef = useRef<HTMLDivElement>(null);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const [showKeyBar, setShowKeyBar] = useState(() => {
    try { return localStorage.getItem('vps_editor_keybar') !== 'false'; }
    catch { return true; }
  });

  const dirty = content !== savedContent;
  useNavigationGuard(dirty || saving, {
    title: 'Leave the file editor?',
    description: `${name} has edits that have not been written to disk. Leaving discards any unsaved changes.`,
    confirmLabel: 'Leave editor', danger: true,
  });
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  contentRef.current = content;
  const callbacks = useRef({ path, name, onSaved, toast });
  callbacks.current = { path, name, onSaved, toast };

  useEffect(() => {
    try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch { /* storage unavailable */ }
  }, [prefs]);

  interface DiskSnapshot { content: string; size: number; revision?: string; }
  const acceptDiskVersion = useCallback((data: DiskSnapshot) => {
    contentRef.current = data.content;
    savedRef.current = data.content;
    revisionRef.current = data.revision;
    conflictRef.current = false;
    readyRef.current = true;
    dirtyRef.current = false;
    setContent(data.content);
    setSavedContent(data.content);
    setFileSize(data.size ?? new Blob([data.content]).size);
    setConflict(false);
    setJustSaved(false);
    setDocumentVersion(version => version + 1);
  }, []);

  // ── Load ──────────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    readyRef.current = false;
    revisionRef.current = undefined;
    setLoading(true);
    setLoadError(null);
    apiGet<DiskSnapshot>(`/api/files/content?path=${encodeURIComponent(path)}`)
      .then(data => { if (!cancelled) acceptDiskVersion(data); })
      .catch(e => { if (!cancelled) setLoadError(e.message || 'Could not open file'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [path, acceptDiskVersion]);

  interface Snapshot { path: string; value: string; silent: boolean; }
  const queueRef = useRef<SaveQueue<Snapshot> | null>(null);
  if (!queueRef.current) {
    queueRef.current = createSaveQueue<Snapshot, { size?: number; restarted?: unknown; revision?: string }>({
      write: snapshot => {
        if (conflictRef.current) throw new ApiError('Reload this file before saving again.', 409, 'FILE_CHANGED');
        return apiPost('/api/files/save', {
          path: snapshot.path, content: snapshot.value,
          ...(revisionRef.current !== undefined ? { expectedRevision: revisionRef.current } : {}),
        });
      },
      coalesce: (pending, latest) => ({ ...latest, silent: pending.silent && latest.silent }),
      onBusyChange: busy => { if (alive.current) setSaving(busy); },
      onSaved: (snapshot, response) => {
        if (!alive.current || snapshot.path !== callbacks.current.path) return;
        revisionRef.current = response.revision;
        savedRef.current = snapshot.value;
        dirtyRef.current = contentRef.current !== snapshot.value;
        setSavedContent(snapshot.value);
        setFileSize(response?.size ?? new Blob([snapshot.value]).size);
        setJustSaved(contentRef.current === snapshot.value);
        clearTimeout(justSavedTimer.current);
        justSavedTimer.current = setTimeout(() => setJustSaved(false), 1800);
        callbacks.current.onSaved?.();
        if (!snapshot.silent) callbacks.current.toast.success({
          title: 'Saved',
          description: response?.restarted
            ? `${callbacks.current.name} written · PM2 app restarted` : callbacks.current.name,
          duration: 2500,
        });
      },
      onError: error => {
        if (error instanceof ApiError && error.status === 409 && error.code === 'FILE_CHANGED') {
          conflictRef.current = true;
          queueRef.current?.clearPending();
          if (alive.current) { setConflict(true); setJustSaved(false); }
          return;
        }
        if (alive.current) callbacks.current.toast.error({
          title: 'Save failed', description: error instanceof Error ? error.message : 'Could not write this file',
        });
      },
    });
  }

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      readyRef.current = false;
      queueRef.current?.clearPending();
      clearTimeout(justSavedTimer.current);
    };
  }, []);

  const save = useCallback((silent = false) => {
    if (!readyRef.current || !editorRef.current || closingRef.current || conflictRef.current || reloadingRef.current) return Promise.resolve();
    const value = editorRef.current.getValue();
    if (!queueRef.current?.busy && value === savedRef.current) return Promise.resolve();
    return queueRef.current!.enqueue({ path: callbacks.current.path, value, silent });
  }, []);

  // Autosave: debounce 1.5s after typing stops.
  useEffect(() => {
    if (!prefs.autoSave || !dirty || loading || conflict || reloading) return;
    const timer = setTimeout(() => { save(true); }, 1500);
    return () => clearTimeout(timer);
  }, [content, prefs.autoSave, dirty, loading, conflict, reloading, save]);

  // Warn on tab close with unsaved work.
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (dirtyRef.current || queueRef.current?.busy) { e.preventDefault(); e.returnValue = ''; }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, []);

  const requestClose = useCallback(async () => {
    if (closingRef.current || reloadingRef.current) return;
    closingRef.current = true;
    try {
      await queueRef.current?.flush();
      if (!alive.current) return;
      if (!dirtyRef.current) { onClose(); return; }
      const ok = await toast.confirm({
        title: 'Discard unsaved changes?',
        description: `${name} has edits that have not been written to disk.`,
        confirmLabel: 'Discard', cancelLabel: 'Keep editing', danger: true,
      });
      if (ok && alive.current) onClose();
    } finally { closingRef.current = false; }
  }, [name, onClose, toast]);

  const reloadFromDisk = useCallback(async () => {
    if (reloadingRef.current || closingRef.current) return;
    reloadingRef.current = true;
    setReloading(true);
    try {
      await queueRef.current?.flush();
      if (!alive.current) return;
      if (dirtyRef.current && !await toast.confirm({
        title: 'Reload this file from disk?',
        description: `Reloading ${name} replaces your unsaved edits with the latest version on disk.`,
        confirmLabel: 'Discard edits and reload', cancelLabel: 'Keep editing', danger: true,
      })) return;
      if (!alive.current || callbacks.current.path !== path) return;
      const data = await apiGet<DiskSnapshot>(`/api/files/content?path=${encodeURIComponent(path)}`);
      if (alive.current && callbacks.current.path === path) acceptDiskVersion(data);
    } catch (error) {
      if (alive.current) toast.error({
        title: 'Could not reload file', description: error instanceof Error ? error.message : 'Your draft is still open. Try reloading again.',
      });
    } finally {
      reloadingRef.current = false;
      if (alive.current) setReloading(false);
    }
  }, [path, name, toast, acceptDiskVersion]);

  useEffect(() => {
    if (!showSettings) return;
    const outside = (event: PointerEvent) => {
      if (!settingsRef.current?.contains(event.target as Node)) setShowSettings(false);
    };
    const frame = requestAnimationFrame(() => settingsRef.current?.querySelector<HTMLButtonElement>('[role="region"] button:not([disabled])')?.focus());
    document.addEventListener('pointerdown', outside);
    return () => { cancelAnimationFrame(frame); document.removeEventListener('pointerdown', outside); };
  }, [showSettings]);

  const setPref = <K extends keyof Prefs>(key: K, value: Prefs[K]) =>
    setPrefs(p => ({ ...p, [key]: value }));

  const insertKey = (key: string) => editorRef.current?.insert(key);

  return (
    <div ref={dialog.ref} style={dialog.style} tabIndex={-1}
      className="fixed inset-0 z-[120] flex flex-col bg-canvas outline-none"
      role="dialog" aria-modal="true" aria-label={`Editing ${name}`}
      onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        if ((event.target as HTMLElement).closest('.cm-panel')) return;
        event.stopPropagation();
        if (showSettings) { setShowSettings(false); settingsButtonRef.current?.focus(); }
        else void requestClose();
      }}>

      {/* ── Header ─────────────────────────────────────────────── */}
      <header className="flex items-center gap-2 px-3 sm:px-4 h-14 border-b border-line bg-surface shrink-0">
        <button className="btn-icon" onClick={requestClose} aria-label="Close editor">
          <ArrowLeft className="w-4 h-4" aria-hidden="true" />
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="text-body font-medium text-ink truncate">{name}</p>
            {dirty && (
              <span
                className="w-2 h-2 rounded-full bg-accent shrink-0"
                title="Unsaved changes"
                aria-label="Unsaved changes"
              />
            )}
          </div>
          <p className="text-label text-muted truncate hidden sm:block">{path}</p>
        </div>

        {/* Desktop editing controls */}
        <div className="hidden md:flex items-center gap-1">
          <button className="btn-icon" onClick={() => editorRef.current?.undo()} aria-label="Undo" title="Undo (Ctrl+Z)">
            <Undo2 className="w-4 h-4" aria-hidden="true" />
          </button>
          <button className="btn-icon" onClick={() => editorRef.current?.redo()} aria-label="Redo" title="Redo (Ctrl+Y)">
            <Redo2 className="w-4 h-4" aria-hidden="true" />
          </button>
          <button className="btn-icon" onClick={() => editorRef.current?.outdent()} aria-label="Outdent" title="Outdent">
            <Outdent className="w-4 h-4" aria-hidden="true" />
          </button>
          <button className="btn-icon" onClick={() => editorRef.current?.indent()} aria-label="Indent" title="Indent">
            <Indent className="w-4 h-4" aria-hidden="true" />
          </button>
          <button className="btn-icon" onClick={() => editorRef.current?.toggleComment()} aria-label="Toggle comment" title="Toggle comment (Ctrl+/)">
            <Slash className="w-4 h-4" aria-hidden="true" />
          </button>
          <span className="w-px h-5 bg-line mx-1" aria-hidden="true" />
        </div>

        <button className="btn-icon" onClick={() => editorRef.current?.openSearch()} aria-label="Find and replace" title="Find (Ctrl+F)">
          <Search className="w-4 h-4" aria-hidden="true" />
        </button>

        <div className="relative" ref={settingsRef}>
          <button
            ref={settingsButtonRef}
            className={`btn-icon ${showSettings ? 'text-ink bg-raised' : ''}`}
            onClick={() => setShowSettings(s => !s)}
            aria-label="Editor settings"
            aria-expanded={showSettings}
          >
            <Settings2 className="w-4 h-4" aria-hidden="true" />
          </button>

          {showSettings && (
            <>
              <div className="fixed inset-0 z-10" onClick={() => setShowSettings(false)} aria-hidden="true" />
              <div role="region" aria-label="Editor settings" className="absolute right-0 top-12 z-20 w-64 max-w-[calc(100vw-24px)] max-h-[calc(100dvh-6rem)] overflow-y-auto card p-4">
                <p className="text-label text-muted mb-2">Editor</p>

                <ToggleRow label="Word wrap" icon={WrapText}
                  on={prefs.wrap} onClick={() => setPref('wrap', !prefs.wrap)} />
                <ToggleRow label="Line numbers" icon={Hash}
                  on={prefs.lineNumbers} onClick={() => setPref('lineNumbers', !prefs.lineNumbers)} />
                <ToggleRow label="Auto-save" icon={Check}
                  on={prefs.autoSave} onClick={() => setPref('autoSave', !prefs.autoSave)} />
                <ToggleRow label="Key bar (mobile)" icon={CornerDownLeft}
                  on={showKeyBar}
                  onClick={() => {
                    const next = !showKeyBar;
                    setShowKeyBar(next);
                    try { localStorage.setItem('vps_editor_keybar', String(next)); } catch { /* storage unavailable */ }
                  }} />

                <div className="border-t border-line my-2" />

                <div className="flex items-center justify-between h-9">
                  <span className="flex items-center gap-2 text-body text-ink">
                    <Type className="w-4 h-4 text-muted" aria-hidden="true" /> Font size
                  </span>
                  <div className="flex items-center gap-1">
                    <button className="btn btn-quiet btn-sm !px-2"
                      onClick={() => setPref('fontSize', Math.max(10, prefs.fontSize - 1))}
                      aria-label="Decrease font size">−</button>
                    <span className="text-meta text-ink tabular w-6 text-center">{prefs.fontSize}</span>
                    <button className="btn btn-quiet btn-sm !px-2"
                      onClick={() => setPref('fontSize', Math.min(24, prefs.fontSize + 1))}
                      aria-label="Increase font size">+</button>
                  </div>
                </div>

                <div className="flex items-center justify-between h-9">
                  <span className="text-body text-ink">Indent</span>
                  <select
                    value={`${prefs.useTabs ? 'tab' : 'space'}-${prefs.tabSize}`}
                    onChange={e => {
                      const [type, sizeStr] = e.target.value.split('-');
                      setPrefs(p => ({ ...p, useTabs: type === 'tab', tabSize: Number(sizeStr) }));
                    }}
                    className="field !w-auto !h-8 !px-2 text-meta"
                    aria-label="Indentation style"
                  >
                    <option value="space-2">2 spaces</option>
                    <option value="space-4">4 spaces</option>
                    <option value="space-8">8 spaces</option>
                    <option value="tab-4">Tabs</option>
                  </select>
                </div>
              </div>
            </>
          )}
        </div>

        <button
          className={`btn ${dirty ? 'btn-primary' : 'btn-quiet'} btn-sm`}
          onClick={() => save()}
          aria-label={saving ? 'Saving file' : 'Save file'}
          disabled={saving || loading || conflict || reloading || (!dirty && !justSaved)}
        >
          {justSaved && !dirty
            ? <Check className="w-4 h-4" aria-hidden="true" />
            : <Save className="w-4 h-4" aria-hidden="true" />}
          <span className="hidden sm:inline">
            {saving ? 'Saving…' : justSaved && !dirty ? 'Saved' : 'Save'}
          </span>
        </button>
      </header>

      {conflict && (
        <div role="alert" className="shrink-0 flex flex-wrap items-center gap-3 px-4 py-3 border-b border-warning/40 bg-surface">
          <div className="min-w-0 flex-1 basis-56">
            <p className="text-body font-medium text-warning">File changed on disk</p>
            <p className="text-meta text-muted mt-1">Your draft is still here. Keep a copy of your edits, then reload the latest version before saving.</p>
          </div>
          <button className="btn btn-quiet btn-sm" onClick={() => void reloadFromDisk()} disabled={reloading}>
            {reloading ? 'Reloading…' : 'Reload from disk'}
          </button>
        </div>
      )}

      {/* ── Editor ─────────────────────────────────────────────── */}
      <div className="flex-1 min-h-0 relative">
        {loading && (
          <div className="absolute inset-0 flex items-center justify-center bg-canvas z-10" role="status" aria-label="Loading file">
            <div className="w-6 h-6 border-2 border-muted border-t-transparent rounded-full animate-spin" />
          </div>
        )}

        {loadError ? (
          <div className="empty h-full">
            <X className="w-4 h-4 text-danger mb-2" aria-hidden="true" />
            <p className="empty-title">Could not open this file</p>
            <p className="empty-sub">{loadError}</p>
            <button className="btn btn-quiet mt-3" onClick={onClose}>Back to files</button>
          </div>
        ) : !loading && (
          <CodeEditor
            ref={editorRef}
            docKey={`${path}:${documentVersion}`}
            fileName={name}
            value={content}
            readOnly={reloading}
            wrap={prefs.wrap}
            showLineNumbers={prefs.lineNumbers}
            fontSize={prefs.fontSize}
            tabSize={prefs.tabSize}
            useTabs={prefs.useTabs}
            onChange={value => { contentRef.current = value; dirtyRef.current = value !== savedRef.current; setContent(value); setJustSaved(false); }}
            onSave={() => save()}
            onCursor={setCursor}
          />
        )}
      </div>

      {/* ── Mobile key bar ─────────────────────────────────────── */}
      {showKeyBar && !loading && !loadError && (
        <div
          className="md:hidden flex items-stretch gap-1 px-2 py-2 border-t border-line
                     bg-surface overflow-x-auto shrink-0"
          role="toolbar"
          aria-label="Editor key shortcuts"
        >
          <KeyBtn onClick={() => editorRef.current?.undo()} aria-label="Undo">
            <Undo2 className="w-4 h-4" aria-hidden="true" />
          </KeyBtn>
          <KeyBtn onClick={() => editorRef.current?.redo()} aria-label="Redo">
            <Redo2 className="w-4 h-4" aria-hidden="true" />
          </KeyBtn>
          <span className="w-px bg-line shrink-0 my-1" aria-hidden="true" />
          {MOBILE_KEYS.map(k => (
            <KeyBtn key={k} onClick={() => insertKey(k)} aria-label={k === '\t' ? 'Insert tab' : `Insert ${k}`}>
              <span className="font-mono text-body">{k === '\t' ? '⇥' : k}</span>
            </KeyBtn>
          ))}
        </div>
      )}

      {/* ── Status bar ─────────────────────────────────────────── */}
      <footer className="flex items-center justify-between gap-3 px-3 h-8 border-t border-line bg-surface text-label text-muted shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <span className="truncate">{languageLabel(name)}</span>
          <span className="hidden sm:inline">UTF-8</span>
          <span className="tabular">{formatBytes(fileSize)}</span>
          {prefs.autoSave && <span className="text-muted">Auto-save</span>}
        </div>
        <div className="flex items-center gap-3 shrink-0 tabular">
          {cursor.selLength > 0 && (
            <span className="text-accent">
              {cursor.selLength} sel{cursor.selLines > 1 ? ` · ${cursor.selLines} ln` : ''}
            </span>
          )}
          <span>Line {cursor.line}, col {cursor.col}</span>
          <span className="hidden sm:inline">{cursor.totalLines} lines</span>
        </div>
      </footer>
    </div>
  );
}

function KeyBtn({ children, onClick, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      // Keeps the virtual keyboard open: without this the editor loses focus
      // on tap and the keyboard collapses on every single key press.
      onMouseDown={e => e.preventDefault()}
      onClick={onClick}
      className="shrink-0 min-w-10 h-10 px-2 rounded-control bg-raised border border-line
                 text-ink flex items-center justify-center
                 active:bg-accent/20 active:border-accent/40 transition-colors"
      {...rest}
    >
      {children}
    </button>
  );
}

function ToggleRow({ label, icon: Icon, on, onClick }: {
  label: string; icon: any; on: boolean; onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      role="switch"
      aria-checked={on}
      className="w-full flex items-center justify-between h-9 px-1 rounded-control
                 hover:bg-raised transition-colors"
    >
      <span className="flex items-center gap-2 text-body text-ink">
        <Icon className="w-4 h-4 text-muted" aria-hidden="true" /> {label}
      </span>
      <span
        className={`w-9 h-5 rounded-full p-0.5 transition-colors shrink-0
                    ${on ? 'bg-accent' : 'bg-line-strong'}`}
        aria-hidden="true"
      >
        <span
          className={`block w-4 h-4 rounded-full bg-canvas transition-transform
                      ${on ? 'translate-x-4' : ''}`}
        />
      </span>
    </button>
  );
}
