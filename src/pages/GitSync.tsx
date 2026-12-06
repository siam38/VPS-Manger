import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, AlertTriangle, Archive, ArchiveRestore, ArrowLeft, ArrowRight, Copy, Download, Eye, FolderGit2, GitBranch, GitBranchPlus, GitCommitHorizontal, Github, Loader2, Power, RefreshCw, Save, Settings, Tag, Trash2, Undo2, Unlink, Upload, Wifi } from 'lucide-react';
import Modal from '../components/Modal';
import SetupWizard from '../components/git-sync/SetupWizard';
import { copyPublicKey, defaultSync, errorMessage, gitApi, gitPost, type Branch, type Commit, type FileChange, type GHStatus, type GitTag, type Repo, type SyncConf, type SyncStatus } from '../components/git-sync/model';
import { apiGet, apiPost } from '../lib/api';
import { useToast } from '../lib/toast';
import { useNavigationGuard } from '../lib/navigation';

type Resource = 'info' | 'status' | 'log' | 'branches' | 'tags' | 'sync';
type RepoErrors = Partial<Record<Resource, string>>;
interface RepoInfo { branch: string; remotes: { name: string; url: string }[]; lastCommit?: Commit }
interface RepoStatus { files: FileChange[]; ahead: number; behind: number }
const tabs = [
  { key: 'changes', label: 'Changes' }, { key: 'log', label: 'History' },
  { key: 'branches', label: 'Branches' }, { key: 'tags', label: 'Tags' }, { key: 'sync', label: 'Auto-sync' },
] as const;
type Tab = typeof tabs[number]['key'];
const resourceNames: Record<Resource, string> = { info: 'Repository details', status: 'Working tree', log: 'History', branches: 'Branches', tags: 'Tags', sync: 'Sync settings' };
const repoName = (path: string) => path.split('/').filter(Boolean).pop() || path;

export default function GitSync() {
  const toast = useToast();
  const [ghStatus, setGhStatus] = useState<GHStatus | null>(null);
  const [ghLoading, setGhLoading] = useState(true);
  const [ghError, setGhError] = useState<string | null>(null);
  const ghRequest = useRef(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [setupName, setSetupName] = useState('');
  const [setupEmail, setSetupEmail] = useState('');
  const [cloneUrl, setCloneUrl] = useState('');
  const [clonePath, setClonePath] = useState('');
  const [settingsError, setSettingsError] = useState<string | null>(null);

  const [repos, setRepos] = useState<Repo[]>([]);
  const [reposLoading, setReposLoading] = useState(true);
  const [reposError, setReposError] = useState<string | null>(null);
  const reposRequest = useRef(0);
  const [selected, setSelected] = useState<string | null>(null);
  const selectedRef = useRef<string | null>(null);
  const selection = useRef(0);
  const repositoryController = useRef<AbortController | null>(null);
  const statusRequest = useRef(0);
  const diffRequest = useRef(0);
  const [repoLoading, setRepoLoading] = useState(false);
  const [repoErrors, setRepoErrors] = useState<RepoErrors>({});
  const [branch, setBranch] = useState('');
  const [branches, setBranches] = useState<Branch[]>([]);
  const [remoteUrl, setRemoteUrl] = useState('');
  const [lastCommit, setLastCommit] = useState<Commit | null>(null);
  const [changes, setChanges] = useState<FileChange[]>([]);
  const [ahead, setAhead] = useState(0);
  const [behind, setBehind] = useState(0);
  const [statusKnown, setStatusKnown] = useState(false);
  const [commits, setCommits] = useState<Commit[]>([]);
  const [tags, setTags] = useState<GitTag[]>([]);
  const [tab, setTab] = useState<Tab>('changes');
  const [commitMsg, setCommitMsg] = useState('');
  const [syncConf, setSyncConf] = useState<SyncConf>({ ...defaultSync });
  const [syncDirty, setSyncDirty] = useState(false);
  useNavigationGuard(syncDirty, {
    title: 'Leave unsaved sync settings?',
    description: 'The changes to these sync settings have not been saved.',
    confirmLabel: 'Leave settings',
  });
  useEffect(() => {
    if (!syncDirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [syncDirty]);
  const [syncConfigs, setSyncConfigs] = useState<Record<string, SyncConf>>({});
  const [configsError, setConfigsError] = useState<string | null>(null);
  const [configsLoaded, setConfigsLoaded] = useState(false);
  const configRequest = useRef(0);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [syncStatusError, setSyncStatusError] = useState<string | null>(null);
  const syncStatusRequest = useRef(0);
  const [pm2Apps, setPm2Apps] = useState<string[]>([]);
  const [pm2Error, setPm2Error] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const actionLock = useRef(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [diffModal, setDiffModal] = useState<{ file: string; diff: string; loading: boolean; error?: string } | null>(null);
  const [createBranchModal, setCreateBranchModal] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [createTagModal, setCreateTagModal] = useState(false);
  const [newTagName, setNewTagName] = useState('');
  const [newTagMessage, setNewTagMessage] = useState('');
  const branchInputRef = useRef<HTMLInputElement>(null);
  const tagInputRef = useRef<HTMLInputElement>(null);

  const checkGHStatus = useCallback(async () => {
    const request = ++ghRequest.current;
    setGhLoading(true);
    try {
      const data = await gitApi<GHStatus>('/github/status');
      if (request !== ghRequest.current) return;
      if (!data.gitUser || !data.sshKey || !data.github) throw new Error('The server returned an invalid GitHub status');
      setGhStatus(data);
      setSetupName(data.gitUser.name || '');
      setSetupEmail(data.gitUser.email || '');
      setGhError(null);
    } catch (e: unknown) {
      if (request === ghRequest.current) setGhError(errorMessage(e));
    } finally {
      if (request === ghRequest.current) setGhLoading(false);
    }
  }, []);

  const loadRepos = useCallback(async () => {
    const request = ++reposRequest.current;
    setReposLoading(true);
    try {
      const data = await gitApi<{ repos: Repo[] }>('/repos');
      if (request !== reposRequest.current) return;
      if (!Array.isArray(data.repos)) throw new Error('The server returned an invalid repository list');
      setRepos(data.repos);
      setReposError(null);
    } catch (e: unknown) {
      if (request === reposRequest.current) setReposError(errorMessage(e));
    } finally {
      if (request === reposRequest.current) setReposLoading(false);
    }
  }, []);

  const loadSyncConfigs = useCallback(async () => {
    const request = ++configRequest.current;
    try {
      const data = await gitApi<{ repos: Record<string, SyncConf> }>('/sync/config');
      if (request === configRequest.current) { setSyncConfigs(data.repos || {}); setConfigsLoaded(true); setConfigsError(null); }
    } catch (e: unknown) {
      if (request === configRequest.current) setConfigsError(errorMessage(e));
    }
  }, []);

  const loadSyncStatus = useCallback(async () => {
    const request = ++syncStatusRequest.current;
    try {
      const data = await gitApi<SyncStatus>('/sync/status');
      if (request === syncStatusRequest.current) { setSyncStatus(data); setSyncStatusError(null); }
    } catch (e: unknown) {
      if (request === syncStatusRequest.current) setSyncStatusError(errorMessage(e));
    }
  }, []);

  const loadPm2Apps = useCallback(async () => {
    try {
      const apps = await apiGet<Array<{ name: string }>>('/api/pm2/list');
      if (!Array.isArray(apps)) throw new Error('The server returned an invalid application list');
      setPm2Apps(apps.map(app => app.name));
      setPm2Error(null);
    } catch (e: unknown) { setPm2Error(errorMessage(e)); }
  }, []);

  const applyStatus = useCallback((data: RepoStatus) => {
    if (!Array.isArray(data.files)) throw new Error('The server returned an invalid working tree status');
    setChanges(data.files);
    setAhead(data.ahead || 0);
    setBehind(data.behind || 0);
    setStatusKnown(true);
  }, []);

  const loadRepository = useCallback(async (path: string, reset = false, preserveSync = false) => {
    repositoryController.current?.abort();
    const controller = new AbortController();
    repositoryController.current = controller;
    const generation = ++selection.current;
    const statusGeneration = ++statusRequest.current;
    const configGeneration = ++configRequest.current;
    const changed = selectedRef.current !== path;
    selectedRef.current = path;
    setSelected(path);
    setRepoLoading(true);
    setRepoErrors({});
    if (changed || reset) {
      setTab('changes'); setBranch(''); setBranches([]); setRemoteUrl(''); setLastCommit(null);
      setChanges([]); setCommits([]); setTags([]); setAhead(0); setBehind(0); setStatusKnown(false);
      setCommitMsg(''); setSyncConf({ ...defaultSync }); setSyncDirty(false);
      setDiffModal(null); setCreateBranchModal(false); setCreateTagModal(false); diffRequest.current += 1;
    }
    const options = { signal: controller.signal };
    const encoded = encodeURIComponent(path);
    // All reads receive the selected path explicitly. A generation guard also
    // rejects old responses if fetch cancellation arrives after the response.
    const [info, status, log, branchData, tagData, config] = await Promise.allSettled([
      gitApi<RepoInfo>(`/info?repo=${encoded}`, options),
      gitApi<RepoStatus>(`/status?repo=${encoded}`, options),
      gitApi<{ commits: Commit[] }>(`/log?repo=${encoded}&limit=20`, options),
      gitApi<{ branches: Branch[]; current?: string }>(`/branches?repo=${encoded}`, options),
      gitApi<{ tags: GitTag[] }>(`/tags?repo=${encoded}`, options),
      gitApi<{ repos: Record<string, SyncConf> }>('/sync/config', options),
    ]);
    if (generation !== selection.current || selectedRef.current !== path || controller.signal.aborted) return;
    const errors: RepoErrors = {};
    const accept = <T,>(result: PromiseSettledResult<T>, key: Resource, apply: (data: T) => void) => {
      if (result.status === 'rejected') { errors[key] = errorMessage(result.reason); return; }
      try { apply(result.value); } catch (e: unknown) { errors[key] = errorMessage(e); }
    };
    accept(info, 'info', data => { setBranch(data.branch || ''); setRemoteUrl(data.remotes?.[0]?.url || ''); setLastCommit(data.lastCommit || null); });
    if (statusGeneration === statusRequest.current) accept(status, 'status', applyStatus);
    accept(log, 'log', data => { if (!Array.isArray(data.commits)) throw new Error('Invalid commit history'); setCommits(data.commits); });
    accept(branchData, 'branches', data => {
      if (!Array.isArray(data.branches) || data.branches.some(item => typeof item?.name !== 'string')) throw new Error('Invalid branch list');
      setBranches(data.branches);
      const current = data.current || data.branches.find(item => item.isCurrent)?.name;
      if (current) setBranch(current);
    });
    accept(tagData, 'tags', data => { if (!Array.isArray(data.tags)) throw new Error('Invalid tag list'); setTags(data.tags); });
    accept(config, 'sync', data => { if (configGeneration === configRequest.current) { setSyncConfigs(data.repos || {}); setConfigsLoaded(true); setConfigsError(null); } if (!preserveSync) { setSyncConf({ ...defaultSync, ...data.repos?.[path] }); setSyncDirty(false); } });
    setRepoErrors(current => ({ ...errors, ...(statusGeneration !== statusRequest.current ? { status: current.status } : {}) }));
    setRepoLoading(false);
  }, [applyStatus]);

  const refreshStatus = useCallback(async () => {
    const path = selectedRef.current;
    if (!path) return;
    const generation = selection.current;
    const request = ++statusRequest.current;
    try {
      const data = await gitApi<RepoStatus>(`/status?repo=${encodeURIComponent(path)}`, { signal: repositoryController.current?.signal });
      if (selectedRef.current !== path || generation !== selection.current || request !== statusRequest.current) return;
      applyStatus(data);
      setRepoErrors(current => ({ ...current, status: undefined }));
    } catch (e: unknown) {
      if (selectedRef.current === path && generation === selection.current && request === statusRequest.current) setRepoErrors(current => ({ ...current, status: errorMessage(e) }));
    }
  }, [applyStatus]);

  useEffect(() => { void checkGHStatus(); return () => { ghRequest.current += 1; }; }, [checkGHStatus]);
  useEffect(() => {
    if (!ghStatus?.configured) return;
    void loadRepos(); void loadSyncConfigs(); void loadSyncStatus(); void loadPm2Apps();
    const interval = setInterval(() => void loadSyncStatus(), 10000);
    return () => { clearInterval(interval); reposRequest.current += 1; configRequest.current += 1; syncStatusRequest.current += 1; };
  }, [ghStatus?.configured, loadRepos, loadSyncConfigs, loadSyncStatus, loadPm2Apps]);
  useEffect(() => {
    if (!selected || repoLoading || busy) return;
    const interval = setInterval(() => void refreshStatus(), 10000);
    return () => clearInterval(interval);
  }, [selected, repoLoading, busy, refreshStatus]);
  useEffect(() => () => { repositoryController.current?.abort(); selection.current += 1; diffRequest.current += 1; }, []);

  const runRepoAction = async (label: string, action: (path: string) => Promise<string | void>, refresh = true) => {
    const path = selectedRef.current;
    if (!path || actionLock.current) return false;
    actionLock.current = true;
    statusRequest.current += 1;
    setBusy(label);
    let success = false;
    try {
      const message = await action(path);
      if (message) toast.success({ title: message });
      success = true;
    } catch (e: unknown) { toast.error({ title: `${label} failed`, description: errorMessage(e) }); }
    finally {
      if (refresh && selectedRef.current === path) await loadRepository(path, false, syncDirty);
      actionLock.current = false;
      setBusy('');
    }
    return success;
  };

  const runSettingsAction = async (label: string, action: () => Promise<void>) => {
    if (actionLock.current) return;
    actionLock.current = true; setBusy(label); setSettingsError(null);
    try { await action(); }
    catch (e: unknown) { setSettingsError(errorMessage(e)); }
    finally { actionLock.current = false; setBusy(''); }
  };

  const selectRepo = async (path: string) => {
    if (actionLock.current) return;
    if (syncDirty && !await toast.confirm({ title: 'Leave unsaved sync settings?', description: 'The changes to these sync settings have not been saved.', confirmLabel: 'Leave settings' })) return;
    setSidebarOpen(false);
    void loadRepository(path, path !== selectedRef.current);
  };

  const commitAndPush = async () => {
    if (!commitMsg.trim() || !changes.length || repoLoading || repoErrors.status) return;
    const message = commitMsg.trim();
    await runRepoAction('Commit and push', async path => {
      await gitPost('/stage', { repo: path, files: ['.'] });
      await gitPost('/commit', { repo: path, message });
      setCommitMsg('');
      try { await gitPost('/push', { repo: path }); }
      catch (e: unknown) { throw new Error(`The commit was created locally, but the push failed: ${errorMessage(e)}. Use Push to retry.`); }
      return 'Changes committed and pushed';
    });
  };

  const viewDiff = async (file: string) => {
    const path = selectedRef.current;
    if (!path) return;
    const request = ++diffRequest.current;
    const generation = selection.current;
    setDiffModal({ file, diff: '', loading: true });
    try {
      const data = await gitApi<{ diff: string }>(`/diff?repo=${encodeURIComponent(path)}&file=${encodeURIComponent(file)}`, { signal: repositoryController.current?.signal });
      if (request === diffRequest.current && generation === selection.current && selectedRef.current === path) setDiffModal({ file, diff: data.diff || 'No diff available', loading: false });
    } catch (e: unknown) {
      if (request === diffRequest.current && generation === selection.current) setDiffModal({ file, diff: '', loading: false, error: errorMessage(e) });
    }
  };

  const discardFile = async (file: string) => {
    const path = selectedRef.current;
    if (!await toast.confirm({ title: `Discard changes to ${file}?`, description: 'Your uncommitted edits to this file will be lost permanently.', confirmLabel: 'Discard changes', danger: true }) || selectedRef.current !== path) return;
    await runRepoAction('Discard changes', async repo => { await gitPost('/discard', { repo, file }); return 'Changes discarded'; });
  };

  const switchBranch = async (name: string) => {
    if (name === branch || !name || busy) return;
    const path = selectedRef.current;
    if (!await toast.confirm({ title: `Switch to ${name}?`, description: 'Git will switch the working tree to this branch. Stash or commit unfinished changes first.', confirmLabel: 'Switch branch' }) || selectedRef.current !== path) return;
    await runRepoAction('Switch branch', async repo => { await gitPost('/branch/checkout', { repo, name, branch: name }); return `Switched to ${name}`; });
  };

  const deleteBranch = async (name: string) => {
    if (name === branch) return;
    const path = selectedRef.current;
    if (!await toast.confirm({ title: `Delete branch ${name}?`, description: 'This deletes the local branch, including unmerged work. Unmerged commits may become unreachable.', confirmLabel: 'Delete branch', danger: true }) || selectedRef.current !== path) return;
    await runRepoAction('Delete branch', async repo => { await gitPost('/branch/delete', { repo, name }); return `Deleted branch ${name}`; });
  };

  const deleteTag = async (name: string) => {
    const path = selectedRef.current;
    if (!await toast.confirm({ title: `Delete tag ${name}?`, description: 'This removes the local tag. Tags already pushed to the remote remain there.', confirmLabel: 'Delete tag', danger: true }) || selectedRef.current !== path) return;
    await runRepoAction('Delete tag', async repo => { await gitApi('/tag', { method: 'DELETE', body: JSON.stringify({ repo, name }) }); return `Deleted tag ${name}`; });
  };

  const toggleRepoSync = async (path: string) => {
    if (actionLock.current || !configsLoaded || configsError) return;
    if (path === selectedRef.current && syncDirty && !await toast.confirm({ title: 'Replace unsaved sync settings?', description: 'This quick toggle uses the last saved settings. Unsaved edits in the current repository will be discarded.', confirmLabel: 'Use saved settings' })) return;
    if (actionLock.current) return;
    actionLock.current = true;
    setBusy('Update auto-sync');
    const config = { ...defaultSync, ...syncConfigs[path], enabled: !syncConfigs[path]?.enabled };
    configRequest.current += 1;
    try {
      await gitPost('/sync/config', { repo: path, ...config });
      setSyncConfigs(current => ({ ...current, [path]: config }));
      if (selectedRef.current === path) { setSyncConf(config); setSyncDirty(false); }
      toast.success({ title: `Auto-sync ${config.enabled ? 'enabled' : 'disabled'} for ${repoName(path)}` });
      void loadSyncStatus();
    } catch (e: unknown) { toast.error({ title: 'Could not change auto-sync', description: errorMessage(e) }); }
    finally { actionLock.current = false; setBusy(''); }
  };

  const updateSync = (patch: Partial<SyncConf>) => { setSyncConf(current => ({ ...current, ...patch })); setSyncDirty(true); };
  const validInterval = Number.isInteger(syncConf.intervalSeconds) && syncConf.intervalSeconds >= 5 && syncConf.intervalSeconds <= 86400;
  const saveSyncSettings = async () => {
    if (!validInterval || !syncConf.commitMessage.trim()) return;
    const config = { ...syncConf };
    await runRepoAction('Save sync settings', async repo => {
      configRequest.current += 1;
      await gitPost('/sync/config', { repo, ...config });
      setSyncConfigs(current => ({ ...current, [repo]: config }));
      setSyncDirty(false);
      void loadSyncStatus();
      return config.enabled ? 'Auto-sync settings saved and enabled' : 'Auto-sync settings saved';
    }, false);
  };

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (!selected || actionLock.current || document.querySelector('[data-panel-modal]') || !(event.ctrlKey || event.metaKey)) return;
      const editable = event.target instanceof HTMLElement && !!event.target.closest('input, textarea, select, [contenteditable="true"]');
      if (event.key.toLowerCase() === 's' && tab === 'changes') { event.preventDefault(); void commitAndPush(); }
      if (event.key.toLowerCase() === 'r' && !editable) { event.preventDefault(); void refreshStatus(); }
      if (event.key.toLowerCase() === 'b' && !editable) { event.preventDefault(); setCreateBranchModal(true); }
      if (event.key.toLowerCase() === 't' && !editable) { event.preventDefault(); setCreateTagModal(true); }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  });

  if (!ghStatus) return (
    <div className="page-shell space-y-6">
      <header className="page-head"><div><h1 className="page-title">Git sync</h1><p className="page-sub">Manage repositories and sync changes on this server</p></div></header>
      {ghLoading ? <Loading label="Checking GitHub connection" /> : <ErrorState title="Could not load GitHub status" message={ghError || 'No status was returned'} onRetry={() => void checkGHStatus()} />}
    </div>
  );
  if (!ghStatus.configured) return <div className="space-y-4">{ghError && <div className="page-shell !pb-0"><ErrorState title="Could not refresh GitHub status" message={ghError} onRetry={() => void checkGHStatus()} loading={ghLoading} /></div>}<SetupWizard status={ghStatus} onComplete={() => void checkGHStatus()} /></div>;

  const disabled = !!busy || repoLoading;
  const statusUnavailable = !!repoErrors.status || !statusKnown;
  const activeErrors = (Object.entries(repoErrors) as Array<[Resource, string]>).filter(([, message]) => !!message);

  return (
    <div className="page-shell flex min-h-full flex-col gap-6">
      <header className="page-head">
        <div><h1 className="page-title">Git sync</h1><p className="page-sub">Manage repositories and sync changes on this server</p></div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex items-center gap-2 text-label text-muted"><Github size={16} strokeWidth={1.5} aria-hidden="true" />{ghStatus.github.checked === false ? 'Connection not checked' : ghStatus.github.connected ? `@${ghStatus.github.username || 'connected'}` : 'GitHub not connected'}</span>
          <button type="button" onClick={() => { setSettingsOpen(true); setSettingsError(null); }} disabled={!!busy} className="btn btn-quiet"><Settings size={16} strokeWidth={1.5} aria-hidden="true" />GitHub settings</button>
        </div>
      </header>
      {ghError && <ErrorState title="GitHub status unavailable" message={ghError} onRetry={() => void checkGHStatus()} loading={ghLoading} />}

      <div className="grid min-w-0 flex-1 items-start gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
        <aside className={`card min-w-0 overflow-hidden ${sidebarOpen ? '' : 'hidden lg:block'}`} aria-label="Repositories">
          <div className="flex items-center justify-between gap-2 border-b border-line p-4">
            <h2 className="text-body font-medium text-ink">Repositories <span className="ml-2 font-mono text-subtle">{repos.length}</span></h2>
            <button type="button" onClick={() => void loadRepos()} disabled={reposLoading || !!busy} className="btn-icon" aria-label="Refresh repositories"><RefreshCw size={16} strokeWidth={1.5} className={reposLoading ? 'animate-spin' : ''} aria-hidden="true" /></button>
          </div>
          {reposError && <div role="alert" className="p-4 text-label text-danger">{reposError}<button onClick={() => void loadRepos()} disabled={reposLoading} className="btn btn-sm btn-quiet mt-3">Retry</button></div>}
          {configsError && <p role="alert" className="px-4 py-3 text-label text-warning">Auto-sync indicators unavailable. <button type="button" onClick={() => void loadSyncConfigs()} className="underline underline-offset-4">Retry</button></p>}
          {reposLoading && !repos.length ? <Loading label="Finding repositories" /> : repos.length === 0 && !reposError ? <div className="p-4 text-body text-muted">No repositories found. Clone one in GitHub settings.</div> : (
            <div className="max-h-[60vh] overflow-auto p-2">
              {repos.map(repo => <div key={repo.path} className={`mb-1 flex items-start rounded-control transition-colors ${selected === repo.path ? 'bg-raised' : 'hover:bg-raised/60'}`}>
                <button type="button" onClick={() => void selectRepo(repo.path)} disabled={!!busy} aria-current={selected === repo.path ? 'true' : undefined}
                  className={`flex min-w-0 flex-1 items-start gap-3 rounded-control p-3 text-left ${selected === repo.path ? 'text-ink' : 'text-muted'}`}>
                  <FolderGit2 size={16} strokeWidth={1.5} className={`mt-1 shrink-0 ${selected === repo.path ? 'text-accent' : 'text-subtle'}`} aria-hidden="true" />
                  <span className="min-w-0 flex-1"><span className="block truncate text-body font-medium">{repoName(repo.path)}</span><span className="mt-1 block truncate font-mono text-label text-subtle" title={repo.path}>{repo.path}</span><span className="mt-2 flex items-center gap-2 text-label text-subtle"><GitBranch size={16} strokeWidth={1.5} aria-hidden="true" />{selected === repo.path ? branch || repo.branch || 'Detached HEAD' : repo.branch || 'Detached HEAD'}</span></span>
                </button>
                <button type="button" onClick={() => void toggleRepoSync(repo.path)} disabled={!!busy || repoLoading || !configsLoaded || !!configsError}
                  aria-pressed={!!syncConfigs[repo.path]?.enabled} aria-label={`${syncConfigs[repo.path]?.enabled ? 'Disable' : 'Enable'} auto-sync for ${repoName(repo.path)}`}
                  title={syncConfigs[repo.path]?.enabled ? 'Auto-sync enabled' : 'Auto-sync disabled'}
                  className={`btn-icon mr-2 mt-2 shrink-0 ${syncConfigs[repo.path]?.enabled ? '!text-accent' : ''}`}><Power size={16} strokeWidth={1.5} aria-hidden="true" /></button>
              </div>)}
            </div>
          )}
          <div className="space-y-2 border-t border-line p-4">
            <p className="text-label text-muted">Sync daemon</p>
            <p className={`text-body ${syncStatusError || !syncStatus ? 'text-subtle' : syncStatus.running ? 'text-accent' : 'text-warning'}`}>{syncStatusError || !syncStatus ? 'Status unavailable' : syncStatus.running ? 'Running' : 'Stopped'}{configsLoaded && !configsError ? ` · ${Object.values(syncConfigs).filter(config => config.enabled).length} enabled` : ''}</p>
          </div>
        </aside>

        <main className={`min-w-0 space-y-4 ${sidebarOpen ? 'hidden lg:block' : ''}`} aria-label="Repository details">
          {!selected ? <div className="card empty min-h-[320px]"><FolderGit2 size={16} strokeWidth={1.5} className="text-subtle" aria-hidden="true" /><h2 className="empty-title mt-4">Select a repository</h2><p className="empty-sub">Review changes, branches, tags and sync settings</p></div> : (
            <>
              <button type="button" onClick={() => setSidebarOpen(true)} className="btn btn-quiet lg:!hidden"><ArrowLeft size={16} strokeWidth={1.5} aria-hidden="true" />Repositories</button>
              <section className="card p-4 sm:p-6" aria-busy={repoLoading}>
                <div className="flex flex-wrap items-start gap-4">
                  <div className="min-w-0 flex-1"><h2 className="text-xl font-medium text-ink">{repoName(selected)}</h2><p className="mt-2 break-all font-mono text-label text-subtle">{selected}</p></div>
                  <button type="button" onClick={async () => { if (syncDirty && !await toast.confirm({ title: "Refresh unsaved settings?", description: "Refreshing discards changes to the sync settings.", confirmLabel: "Refresh" })) return; void loadRepository(selected); }} disabled={disabled} className="btn btn-quiet"><RefreshCw size={16} strokeWidth={1.5} className={repoLoading ? 'animate-spin' : ''} aria-hidden="true" />Refresh</button>
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-4">
                  <label className="flex min-w-0 items-center gap-2 text-label text-muted"><GitBranch size={16} strokeWidth={1.5} aria-hidden="true" /><span className="sr-only">Current branch</span>
                    <select value={branch} onChange={event => void switchBranch(event.target.value)} disabled={disabled || !!repoErrors.branches || !branches.length}
                      className="field !w-auto max-w-full font-mono !text-label">
                      {!branches.some(item => item.name === branch) && <option value={branch}>{branch || 'Detached HEAD'}</option>}
                      {branches.filter(item => !item.isRemote).map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
                    </select>
                  </label>
                  {statusUnavailable ? <span className="text-label text-subtle">Working tree status unavailable</span> : <span className={`text-label ${ahead || behind ? 'text-muted' : 'text-accent'}`}>{ahead > 0 && `${ahead} ahead`}{ahead > 0 && behind > 0 && ' · '}{behind > 0 && `${behind} behind`}{!ahead && !behind && 'No divergence reported'}</span>}
                </div>
                {remoteUrl && <p className="mt-4 break-all font-mono text-label text-muted">{remoteUrl}</p>}
                {lastCommit?.message && <p className="mt-3 truncate text-body text-muted" title={lastCommit.message}><span className="mr-2 font-mono text-label text-subtle">{lastCommit.hash?.slice(0, 7)}</span>{lastCommit.message}</p>}
              </section>

              <div className="card flex overflow-x-auto p-1" role="tablist" aria-label="Repository sections">
                {tabs.map((item, index) => <button key={item.key} id={`git-tab-${item.key}`} type="button" role="tab" aria-selected={tab === item.key}
                  aria-controls={`git-panel-${item.key}`} tabIndex={tab === item.key ? 0 : -1}
                  onClick={() => setTab(item.key)} onKeyDown={event => {
                    let next = index;
                    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
                    else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
                    else if (event.key === 'Home') next = 0;
                    else if (event.key === 'End') next = tabs.length - 1;
                    else return;
                    event.preventDefault(); setTab(tabs[next].key); document.getElementById(`git-tab-${tabs[next].key}`)?.focus();
                  }} className={`min-h-10 flex-1 whitespace-nowrap rounded-control px-4 text-body transition-colors ${tab === item.key ? 'bg-raised text-ink' : 'text-muted hover:bg-raised/50 hover:text-ink'}`}>{item.label}</button>)}
              </div>

              {activeErrors.length > 0 && <div role="alert" className="card space-y-3 border-danger/25 p-4"><p className="text-body font-medium text-ink">Some repository data could not be loaded</p>{activeErrors.map(([key, message]) => <p key={key} className="text-body text-muted"><span className="font-medium text-ink">{resourceNames[key]}: </span>{message}</p>)}<button onClick={() => void loadRepository(selected)} disabled={disabled} className="btn btn-sm btn-quiet">Retry repository</button></div>}
              {busy && <p role="status" className="flex items-center gap-2 text-body text-muted"><Loader2 size={16} strokeWidth={1.5} className="animate-spin" aria-hidden="true" />{busy}…</p>}

              <section id={`git-panel-${tab}`} role="tabpanel" tabIndex={0} aria-labelledby={`git-tab-${tab}`} className="min-w-0 space-y-4" aria-busy={repoLoading}>
                {repoLoading ? <Loading label="Loading repository" /> : (
                  <>
                    {tab === 'changes' && (
                      <>
                        <div className="flex flex-wrap gap-2">
                          <button onClick={() => void runRepoAction('Stage files', async repo => { await gitPost('/stage', { repo, files: ['.'] }); return 'All files staged'; })} disabled={disabled || statusUnavailable || !changes.length} className="btn btn-quiet"><GitCommitHorizontal size={16} strokeWidth={1.5} aria-hidden="true" />Stage all</button>
                          <button onClick={() => void runRepoAction('Pull', async repo => { await gitPost('/pull', { repo }); return 'Changes pulled'; })} disabled={disabled} className="btn btn-quiet"><Download size={16} strokeWidth={1.5} aria-hidden="true" />Pull</button>
                          <button onClick={() => void runRepoAction('Push', async repo => { await gitPost('/push', { repo }); return 'Changes pushed'; })} disabled={disabled} className="btn btn-quiet"><Upload size={16} strokeWidth={1.5} aria-hidden="true" />Push</button>
                        </div>
                        <div className="card overflow-hidden">
                          <div className="border-b border-line px-4 py-3 text-label text-muted">Working tree <span className="ml-2 font-mono text-subtle">{statusUnavailable ? 'Unknown' : `${changes.length} ${changes.length === 1 ? 'change' : 'changes'}`}</span></div>
                          {statusUnavailable ? <div className="p-8 text-body text-muted">Retry the working tree status to see current changes</div> : changes.length === 0 ? <div className="empty py-12"><p className="empty-title">Working tree clean</p><p className="empty-sub">There are no uncommitted changes</p></div> : <div className="max-h-[480px] overflow-auto divide-y divide-line">{changes.map((file, index) => <div key={`${file.file}-${index}`} className="flex min-w-0 items-center gap-3 p-4">
                            <span className={`shrink-0 rounded px-2 py-1 font-mono text-label ${changeTone(file.status)}`}>{changeLabel(file.status)}</span>
                            <span className="min-w-0 flex-1 truncate font-mono text-label text-ink" title={file.file}>{file.file}</span>
                            <button type="button" onClick={() => void viewDiff(file.file)} className="btn-icon" aria-label={`View diff for ${file.file}`} title="View diff"><Eye size={16} strokeWidth={1.5} aria-hidden="true" /></button>
                            <button type="button" onClick={() => void discardFile(file.file)} disabled={disabled} className="btn-icon hover:!text-danger" aria-label={`Discard changes to ${file.file}`} title="Discard changes"><Undo2 size={16} strokeWidth={1.5} aria-hidden="true" /></button>
                          </div>)}</div>}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button onClick={() => void runRepoAction('Stash changes', async repo => { const data = await gitPost<{ stashed: boolean; message?: string }>('/stash', { repo, message: 'WIP' }); return data.stashed ? 'Changes stashed' : data.message || 'No changes to stash'; })} disabled={disabled || statusUnavailable || !changes.length} className="btn btn-quiet"><Archive size={16} strokeWidth={1.5} aria-hidden="true" />Stash changes</button>
                          <button onClick={() => void runRepoAction('Restore stash', async repo => { await gitPost('/stash/pop', { repo }); return 'Latest stash restored'; })} disabled={disabled} className="btn btn-quiet"><ArchiveRestore size={16} strokeWidth={1.5} aria-hidden="true" />Unstash</button>
                        </div>
                        <form className="card space-y-4 p-4" onSubmit={event => { event.preventDefault(); void commitAndPush(); }}>
                          <div><label htmlFor="git-commit-message" className="mb-2 block text-label text-muted">Commit message</label><input id="git-commit-message" value={commitMsg} onChange={event => setCommitMsg(event.target.value)} placeholder="Describe the changes" required disabled={disabled} className="field" /></div>
                          <div className="flex flex-wrap items-center justify-between gap-4"><p className="text-label text-subtle">Stages all working tree changes, creates a commit, then pushes</p><button type="submit" disabled={disabled || statusUnavailable || !changes.length || !commitMsg.trim()} className="btn btn-primary"><Upload size={16} strokeWidth={1.5} aria-hidden="true" />Commit and push</button></div>
                        </form>
                      </>
                    )}

                    {tab === 'log' && <div className="card overflow-hidden">{repoErrors.log ? <p className="p-8 text-body text-muted">History unavailable</p> : !commits.length ? <div className="empty py-12"><p className="empty-title">No commits yet</p><p className="empty-sub">Commits will appear here after they are created</p></div> : <ol className="divide-y divide-line">{commits.map(commit => <li key={commit.hash} className="flex items-start gap-4 p-4"><GitCommitHorizontal size={16} strokeWidth={1.5} className="mt-1 shrink-0 text-subtle" aria-hidden="true" /><div className="min-w-0 flex-1"><p className="break-words text-body text-ink">{commit.message}</p><p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-label text-subtle"><span className="font-mono">{commit.hash.slice(0, 7)}</span><span>{commit.author}</span><span>{commit.time}</span></p></div></li>)}</ol>}</div>}

                    {tab === 'branches' && <>
                      <div className="flex justify-end"><button onClick={() => setCreateBranchModal(true)} disabled={disabled} className="btn btn-primary"><GitBranchPlus size={16} strokeWidth={1.5} aria-hidden="true" />New branch</button></div>
                      <div className="card overflow-hidden">{repoErrors.branches ? <p className="p-8 text-body text-muted">Branch list unavailable</p> : !branches.length ? <div className="empty py-12"><p className="empty-title">No branches found</p></div> : <ul className="divide-y divide-line">{branches.map(item => <li key={`${item.isRemote}-${item.name}`} className="flex flex-wrap items-center gap-3 p-4"><GitBranch size={16} strokeWidth={1.5} className={item.isCurrent ? 'text-accent' : 'text-subtle'} aria-hidden="true" /><span className="min-w-0 flex-1 break-all font-mono text-body text-ink">{item.name}</span>{item.isCurrent ? <span className="text-label text-accent">Current</span> : <><button onClick={() => void switchBranch(item.name)} disabled={disabled} className="btn btn-sm btn-quiet">Switch<ArrowRight size={16} strokeWidth={1.5} aria-hidden="true" /></button>{!item.isRemote && <button onClick={() => void deleteBranch(item.name)} disabled={disabled} className="btn-icon hover:!text-danger" aria-label={`Delete branch ${item.name}`}><Trash2 size={16} strokeWidth={1.5} aria-hidden="true" /></button>}</>}</li>)}</ul>}</div>
                    </>}

                    {tab === 'tags' && <>
                      <div className="flex justify-end"><button onClick={() => setCreateTagModal(true)} disabled={disabled} className="btn btn-primary"><Tag size={16} strokeWidth={1.5} aria-hidden="true" />New tag</button></div>
                      <div className="card overflow-hidden">{repoErrors.tags ? <p className="p-8 text-body text-muted">Tag list unavailable</p> : !tags.length ? <div className="empty py-12"><p className="empty-title">No tags yet</p><p className="empty-sub">Tag a commit to mark a release</p></div> : <ul className="divide-y divide-line">{tags.map(item => <li key={item.name} className="flex items-start gap-3 p-4"><Tag size={16} strokeWidth={1.5} className="mt-1 shrink-0 text-subtle" aria-hidden="true" /><div className="min-w-0 flex-1"><p className="break-all font-mono text-body text-ink">{item.name}</p>{item.message && <p className="mt-1 break-words text-body text-muted">{item.message}</p>}</div><button onClick={() => void deleteTag(item.name)} disabled={disabled} className="btn-icon hover:!text-danger" aria-label={`Delete tag ${item.name}`}><Trash2 size={16} strokeWidth={1.5} aria-hidden="true" /></button></li>)}</ul>}</div>
                    </>}

                    {tab === 'sync' && <>
                      <form className="card space-y-6 p-4 sm:p-6" onSubmit={event => { event.preventDefault(); void saveSyncSettings(); }}>
                        <div className="flex items-start justify-between gap-4"><div><h3 className="text-base font-medium text-ink">Auto-sync</h3><p className="mt-2 text-body text-muted">Commit, pull and push this repository on a schedule</p></div><label className="flex shrink-0 items-center gap-2 text-body text-ink"><input type="checkbox" checked={syncConf.enabled} onChange={event => updateSync({ enabled: event.target.checked })} disabled={disabled || !!repoErrors.sync} className="h-4 w-4 accent-accent" />Enabled</label></div>
                        {repoErrors.sync ? <p className="text-body text-muted">Retry loading sync settings before editing this configuration</p> : <>
                          <div><label htmlFor="git-sync-interval" className="mb-2 block text-label text-muted">Sync interval (seconds)</label><input id="git-sync-interval" type="number" min={5} max={86400} step={1} value={Number.isNaN(syncConf.intervalSeconds) ? '' : syncConf.intervalSeconds} onChange={event => updateSync({ intervalSeconds: event.target.value === '' ? NaN : Number(event.target.value) })} required disabled={disabled} className="field max-w-xs font-mono" /><p className="mt-2 text-label text-subtle">From 5 seconds to 24 hours</p></div>
                          <div className="space-y-4">
                            <SyncCheck label="Auto-push" description="Push local commits to the remote after each sync" checked={syncConf.autoPush} disabled={disabled} onChange={value => updateSync({ autoPush: value })} />
                            <SyncCheck label="Auto-pull" description="Pull remote changes using fast-forward updates" checked={syncConf.autoPull} disabled={disabled} onChange={value => updateSync({ autoPull: value })} />
                            <SyncCheck label="Retry rejected pushes after a fast-forward pull" description="If a push is rejected, try pulling without rewriting history, then push again. Diverged branches and unresolved conflicts pause sync for manual review. Local commits and remote history are preserved." checked={syncConf.autoResolveConflicts} disabled={disabled} onChange={value => updateSync({ autoResolveConflicts: value })} />
                          </div>
                          <div><label htmlFor="git-sync-commit" className="mb-2 block text-label text-muted">Commit message template</label><input id="git-sync-commit" value={syncConf.commitMessage} onChange={event => updateSync({ commitMessage: event.target.value })} required disabled={disabled} className="field font-mono" /><p className="mt-2 text-label text-subtle">Use {'{timestamp}'} for the sync time</p></div>
                          <div className="rounded-control border border-line bg-canvas p-4 space-y-3"><label htmlFor="git-sync-pm2" className="block text-label text-muted">Restart a PM2 app after sync</label><select id="git-sync-pm2" value={syncConf.pm2App || ''} onChange={event => updateSync({ pm2App: event.target.value })} disabled={disabled || !!pm2Error} className="field"><option value="">Do not restart an app</option>{syncConf.pm2App && !pm2Apps.includes(syncConf.pm2App) && <option value={syncConf.pm2App}>{syncConf.pm2App} (unavailable)</option>}{pm2Apps.map(name => <option key={name} value={name}>{name}</option>)}</select><p className="text-label text-subtle">The selected app is restarted when sync changes this repository</p>{pm2Error && <p role="alert" className="text-label text-warning">Could not load PM2 apps: {pm2Error} <button type="button" onClick={() => void loadPm2Apps()} className="underline underline-offset-4">Retry</button></p>}{syncConf.pm2App && <button type="button" onClick={() => void runRepoAction('Restart PM2 app', async () => { await apiPost('/api/pm2/restart', { name_or_id: syncConf.pm2App }); return `${syncConf.pm2App} restarted`; }, false)} disabled={disabled} className="btn btn-sm btn-quiet"><RefreshCw size={16} strokeWidth={1.5} aria-hidden="true" />Restart app now</button>}</div>
                          <div className="flex flex-wrap items-center justify-between gap-4"><p className="text-label text-subtle" aria-live="polite">{syncDirty ? 'Unsaved changes' : 'Settings saved'}{syncConf.enabled && !syncStatus?.running ? ' · Sync daemon is not running' : ''}</p><button type="submit" disabled={disabled || !validInterval || !syncConf.commitMessage.trim()} className="btn btn-primary"><Save size={16} strokeWidth={1.5} aria-hidden="true" />Save sync settings</button></div>
                        </>}
                      </form>
                      <section className="card overflow-hidden" aria-label="Sync daemon status"><div className="flex flex-wrap items-center gap-3 border-b border-line p-4"><Activity size={16} strokeWidth={1.5} className="text-subtle" aria-hidden="true" /><h3 className="text-body font-medium text-ink">Sync daemon</h3><span className={`text-label ${syncStatusError || !syncStatus ? 'text-subtle' : syncStatus.running ? 'text-accent' : 'text-warning'}`}>{syncStatusError || !syncStatus ? 'Status unavailable' : syncStatus.running ? 'Running' : 'Stopped'}{syncStatus?.running && syncStatus.pid ? ` · PID ${syncStatus.pid}` : ''}</span><button type="button" onClick={() => void loadSyncStatus()} className="btn-icon ml-auto" aria-label="Refresh sync daemon status"><RefreshCw size={16} strokeWidth={1.5} aria-hidden="true" /></button></div>{syncStatusError && <p role="alert" className="p-4 text-body text-danger">{syncStatusError}</p>}{syncStatus?.lastError && <p role="alert" className="border-b border-line p-4 text-body text-warning">Last sync error: {syncStatus.lastError}</p>}<pre tabIndex={0} className="max-h-64 overflow-auto whitespace-pre-wrap break-all bg-canvas p-4 font-mono text-label text-muted">{syncStatus?.logs || (syncStatusError ? 'Logs unavailable' : 'No sync logs yet')}</pre></section>
                    </>}
                  </>
                )}
              </section>
            </>
          )}
        </main>
      </div>

      {settingsOpen && <Modal title="GitHub settings" description="Identity, SSH access and repository setup for this server" onClose={() => { if (!busy) setSettingsOpen(false); }} className="max-w-2xl"><div className="px-6 pb-6 space-y-6" aria-busy={!!busy}>
        {settingsError && <p role="alert" className="rounded-control border border-danger/25 p-4 text-body text-danger">{settingsError}</p>}
        <form className="space-y-4" onSubmit={event => { event.preventDefault(); void runSettingsAction('Save identity', async () => { await gitPost('/github/setup', { name: setupName.trim(), email: setupEmail.trim() }); toast.success({ title: 'Git identity saved' }); await checkGHStatus(); }); }}><h3 className="text-base font-medium text-ink">Git identity</h3><div><label htmlFor="git-settings-name" className="mb-2 block text-label text-muted">Full name</label><input id="git-settings-name" value={setupName} onChange={event => setSetupName(event.target.value)} required autoComplete="name" disabled={!!busy} className="field" /></div><div><label htmlFor="git-settings-email" className="mb-2 block text-label text-muted">Email</label><input id="git-settings-email" type="email" value={setupEmail} onChange={event => setSetupEmail(event.target.value)} required autoComplete="email" disabled={!!busy} className="field" /></div><button type="submit" disabled={!!busy || !setupName.trim() || !setupEmail.trim()} className="btn btn-quiet"><Save size={16} strokeWidth={1.5} aria-hidden="true" />Save identity</button></form>
        <section className="space-y-4 border-t border-line pt-6"><h3 className="text-base font-medium text-ink">SSH public key</h3>{ghStatus.sshKey.publicKey ? <><pre tabIndex={0} className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-control border border-line bg-canvas p-4 font-mono text-label text-muted select-all">{ghStatus.sshKey.publicKey}</pre><button type="button" onClick={() => void runSettingsAction('Copy public key', async () => { await copyPublicKey(ghStatus.sshKey.publicKey || ''); toast.success({ title: 'Public key copied' }); })} disabled={!!busy} className="btn btn-quiet"><Copy size={16} strokeWidth={1.5} aria-hidden="true" />Copy public key</button></> : <p className="text-body text-muted">No public key is available</p>}<button type="button" onClick={() => void runSettingsAction('Test connection', async () => { const data = await gitPost<{ connected: boolean; username?: string }>('/github/test-connection'); if (!data.connected) throw new Error('GitHub did not accept this server’s SSH key'); toast.success({ title: `Connected as @${data.username || 'configured account'}` }); await checkGHStatus(); })} disabled={!!busy} className="btn btn-quiet"><Wifi size={16} strokeWidth={1.5} aria-hidden="true" />Test connection</button></section>
        <form className="space-y-4 border-t border-line pt-6" onSubmit={event => { event.preventDefault(); void runSettingsAction('Clone repository', async () => { await gitPost('/github/clone', { url: cloneUrl.trim(), path: clonePath.trim() }); setCloneUrl(''); setClonePath(''); toast.success({ title: 'Repository cloned' }); await loadRepos(); }); }}><h3 className="text-base font-medium text-ink">Clone a repository</h3><div><label htmlFor="git-clone-url" className="mb-2 block text-label text-muted">Repository URL</label><input id="git-clone-url" value={cloneUrl} onChange={event => setCloneUrl(event.target.value)} placeholder="git@github.com:owner/repository.git" required disabled={!!busy} className="field font-mono" /></div><div><label htmlFor="git-clone-path" className="mb-2 block text-label text-muted">Destination path</label><input id="git-clone-path" value={clonePath} onChange={event => setClonePath(event.target.value)} placeholder="/srv/projects/repository" required disabled={!!busy} className="field font-mono" /></div><button type="submit" disabled={!!busy || !cloneUrl.trim() || !clonePath.trim()} className="btn btn-quiet"><Download size={16} strokeWidth={1.5} aria-hidden="true" />Clone repository</button></form>
        <section className="space-y-3 border-t border-line pt-6"><h3 className="text-base font-medium text-ink">Disconnect this server</h3><p className="text-body text-muted">Clear this panel’s GitHub connection state. Shared SSH keys, global Git identity, repositories and files are preserved.</p><button type="button" disabled={!!busy} className="btn btn-danger" onClick={async () => { if (!await toast.confirm({ title: 'Disconnect GitHub?', description: 'This clears the panel’s GitHub connection state. Shared SSH keys, global Git identity, repositories and files are preserved.', confirmLabel: 'Disconnect', danger: true })) return; await runSettingsAction('Disconnect GitHub', async () => { await gitPost('/github/disconnect'); setSyncDirty(false); setSettingsOpen(false); selectedRef.current = null; repositoryController.current?.abort(); selection.current += 1; setSelected(null); await checkGHStatus(); toast.success({ title: 'GitHub disconnected' }); }); }}><Unlink size={16} strokeWidth={1.5} aria-hidden="true" />Disconnect GitHub</button></section>
        {busy && <p role="status" className="text-body text-muted">{busy}…</p>}
      </div></Modal>}

      {diffModal && <Modal title="File diff" description={diffModal.file} onClose={() => { diffRequest.current += 1; setDiffModal(null); }} className="max-w-4xl"><div className="px-6 pb-6">{diffModal.loading ? <Loading label="Loading diff" /> : diffModal.error ? <ErrorState title="Could not load diff" message={diffModal.error} onRetry={() => void viewDiff(diffModal.file)} /> : <pre tabIndex={0} className="max-h-[60vh] overflow-auto rounded-control border border-line bg-canvas p-4 font-mono text-label text-muted">{diffModal.diff.split('\n').map((line, index) => <span key={index} className={`block min-h-4 ${line.startsWith('+') && !line.startsWith('+++') ? 'text-accent' : line.startsWith('-') && !line.startsWith('---') ? 'text-danger' : ''}`}>{line || ' '}</span>)}</pre>}</div></Modal>}

      {createBranchModal && <Modal title="Create branch" description="Create a new local branch and switch to it" onClose={() => { if (!busy) setCreateBranchModal(false); }} initialFocusRef={branchInputRef} className="max-w-lg"><form className="px-6 pb-6 space-y-4" onSubmit={async event => { event.preventDefault(); if (!newBranchName.trim()) return; const name = newBranchName.trim(); if (await runRepoAction('Create branch', async repo => { await gitPost('/branch/create', { repo, name }); return `Created branch ${name}`; })) { setNewBranchName(''); setCreateBranchModal(false); } }}><div><label htmlFor="git-new-branch" className="mb-2 block text-label text-muted">Branch name</label><input ref={branchInputRef} id="git-new-branch" value={newBranchName} onChange={event => setNewBranchName(event.target.value)} placeholder="feature/change-name" required disabled={!!busy} className="field font-mono" /></div><div className="flex justify-end gap-2"><button type="button" onClick={() => setCreateBranchModal(false)} disabled={!!busy} className="btn btn-quiet">Cancel</button><button type="submit" disabled={!!busy || !newBranchName.trim()} className="btn btn-primary">{busy ? 'Creating…' : 'Create branch'}</button></div></form></Modal>}
      {createTagModal && <Modal title="Create tag" description="Tag the current commit in this repository" onClose={() => { if (!busy) setCreateTagModal(false); }} initialFocusRef={tagInputRef} className="max-w-lg"><form className="px-6 pb-6 space-y-4" onSubmit={async event => { event.preventDefault(); if (!newTagName.trim()) return; const name = newTagName.trim(); if (await runRepoAction('Create tag', async repo => { await gitPost('/tag/create', { repo, name, message: newTagMessage.trim() }); return `Created tag ${name}`; })) { setNewTagName(''); setNewTagMessage(''); setCreateTagModal(false); } }}><div><label htmlFor="git-new-tag" className="mb-2 block text-label text-muted">Tag name</label><input ref={tagInputRef} id="git-new-tag" value={newTagName} onChange={event => setNewTagName(event.target.value)} placeholder="v1.0.0" required disabled={!!busy} className="field font-mono" /></div><div><label htmlFor="git-new-tag-message" className="mb-2 block text-label text-muted">Message (optional)</label><textarea id="git-new-tag-message" value={newTagMessage} onChange={event => setNewTagMessage(event.target.value)} placeholder="Release notes" rows={3} disabled={!!busy} className="field resize-y" /></div><div className="flex justify-end gap-2"><button type="button" onClick={() => setCreateTagModal(false)} disabled={!!busy} className="btn btn-quiet">Cancel</button><button type="submit" disabled={!!busy || !newTagName.trim()} className="btn btn-primary">{busy ? 'Creating…' : 'Create tag'}</button></div></form></Modal>}
    </div>
  );
}

function Loading({ label }: { label: string }) {
  return <div role="status" className="flex items-center justify-center gap-3 p-8 text-body text-muted"><Loader2 size={16} strokeWidth={1.5} className="animate-spin" aria-hidden="true" />{label}…</div>;
}
function ErrorState({ title, message, onRetry, loading = false }: { title: string; message: string; onRetry: () => void; loading?: boolean }) {
  return <div role="alert" className="card flex flex-wrap items-start gap-3 p-4"><AlertTriangle size={16} strokeWidth={1.5} className="mt-1 shrink-0 text-danger" aria-hidden="true" /><div className="min-w-0 flex-1"><p className="text-body font-medium text-ink">{title}</p><p className="mt-2 break-words text-body text-muted">{message}</p></div><button type="button" onClick={onRetry} disabled={loading} className="btn btn-sm btn-quiet">Retry</button></div>;
}
function SyncCheck({ label, description, checked, disabled, onChange }: { label: string; description: string; checked: boolean; disabled: boolean; onChange: (value: boolean) => void }) {
  return <label className="flex cursor-pointer items-start gap-3"><input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} disabled={disabled} className="mt-1 h-4 w-4 shrink-0 accent-accent" /><span><span className="block text-body font-medium text-ink">{label}</span><span className="mt-1 block text-body text-muted">{description}</span></span></label>;
}
function changeLabel(status: string): string {
  if (status.includes('?')) return 'New';
  if (status.includes('U')) return 'Conflict';
  if (status.includes('D')) return 'Deleted';
  if (status.includes('A')) return 'Added';
  if (status.includes('R')) return 'Renamed';
  if (status.includes('M')) return 'Modified';
  return status.trim() || 'Changed';
}
function changeTone(status: string): string {
  if (status.includes('U') || status.includes('D')) return 'bg-danger/10 text-danger';
  if (status.includes('?') || status.includes('A')) return 'bg-accent/10 text-accent';
  if (status.includes('M')) return 'bg-warning/10 text-warning';
  return 'bg-raised text-muted';
}
