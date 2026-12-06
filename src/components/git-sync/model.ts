import { api } from '../../lib/api';

export interface Repo { path: string; branch: string; remote: string }
export interface FileChange { status: string; file: string }
export interface Commit { hash: string; message: string; author: string; time: string }
export interface Branch { name: string; isCurrent: boolean; isRemote: boolean }
export interface GitTag { name: string; message: string }
export interface SyncConf {
  enabled: boolean;
  intervalSeconds: number;
  autoPush: boolean;
  autoPull: boolean;
  autoResolveConflicts: boolean;
  commitMessage: string;
  pm2App?: string;
}
export interface GHStatus {
  configured: boolean;
  gitUser: { name: string | null; email: string | null };
  sshKey: { exists: boolean; type: string | null; publicKey: string | null };
  github: { connected: boolean; username: string | null; checked?: boolean; disconnected?: boolean };
}
export interface SyncStatus { running: boolean; pid: number | null; logs: string; lastError?: string | null }

export const defaultSync: SyncConf = {
  enabled: false, intervalSeconds: 30, autoPush: true, autoPull: true,
  autoResolveConflicts: false, commitMessage: 'auto-sync: {timestamp}', pm2App: '',
};

export async function gitApi<T = any>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const result = await api<T & { success?: boolean; error?: string }>(`/api/git${endpoint}`, options);
  if (result.error || result.success === false) throw new Error(result.error || 'Git request failed');
  return result;
}

export function gitPost<T = any>(endpoint: string, body?: unknown): Promise<T> {
  return gitApi<T>(endpoint, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Request failed';
}

export async function copyPublicKey(value: string): Promise<void> {
  if (!value) throw new Error('No public key is available');
  if (navigator.clipboard && window.isSecureContext) {
    try { await navigator.clipboard.writeText(value); return; } catch { /* Use the selection fallback below. */ }
  }
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const field = document.createElement('textarea');
  field.value = value;
  field.style.position = 'fixed';
  field.style.opacity = '0';
  document.body.appendChild(field);
  try {
    field.select();
    if (!document.execCommand('copy')) throw new Error('Select the public key and copy it manually');
  } finally {
    field.remove();
    previous?.focus();
  }
}
