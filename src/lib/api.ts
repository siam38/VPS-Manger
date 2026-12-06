import { ensureFreshToken, getToken, refresh } from './auth';

const BASE = '';

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = 'ApiError';
  }
}

function throwIfAborted(signal?: AbortSignal | null) {
  if (signal?.aborted) throw signal.reason ?? new DOMException('The request was aborted', 'AbortError');
}

async function refreshForRequest(signal?: AbortSignal | null): Promise<string | null> {
  throwIfAborted(signal);
  if (!signal) return refresh();
  let abort: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason ?? new DOMException('The request was aborted', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    // Cancelling this caller must not cancel renewal shared with other requests.
    return await Promise.race([refresh(), cancelled]);
  } finally {
    signal.removeEventListener('abort', abort!);
  }
}

/** Retry once after renewal, using the current token even if another tab changed it. */
async function authedFetch(url: string, opts?: RequestInit): Promise<Response> {
  let sentToken: string | null = null;
  const send = () => {
    throwIfAborted(opts?.signal);
    sentToken = getToken();
    const requestHeaders = new Headers(opts?.headers);
    if (!requestHeaders.has('Content-Type')) requestHeaders.set('Content-Type', 'application/json');
    requestHeaders.set('Authorization', `Bearer ${sentToken ?? ''}`);
    return fetch(url, { ...opts, headers: requestHeaders });
  };

  let res = await send();
  if (res.status === 401) {
    throwIfAborted(opts?.signal);
    const currentToken = getToken();
    const token = currentToken && currentToken !== sentToken ? currentToken : await refreshForRequest(opts?.signal);
    throwIfAborted(opts?.signal);
    // A transient renewal failure returns the old token. Replaying that same
    // rejected credential cannot recover the request.
    if (token && token !== sentToken) {
      void res.body?.cancel().catch(() => {});
      res = await send();
    }
  }
  return res;
}

export async function api<T = any>(path: string, opts?: RequestInit): Promise<T> {
  const res = await authedFetch(`${BASE}${path}`, opts);
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new ApiError(
      typeof body?.error === 'string' && body.error ? body.error : res.statusText || `Request failed (${res.status})`,
      res.status,
      typeof body?.code === 'string' ? body.code : undefined,
    );
  }
  return res.json();
}

export function apiGet<T = any>(path: string) { return api<T>(path); }

export function apiPost<T = any>(path: string, body?: any) {
  return api<T>(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined });
}

export function apiDelete<T = any>(path: string, body?: any) {
  return api<T>(path, { method: 'DELETE', body: body ? JSON.stringify(body) : undefined });
}

export interface BlobUrlOptions {
  signal?: AbortSignal;
  maxBytes?: number;
}

/** Callers own the returned object URL and must revoke it when preview closes. */
export async function fetchBlobUrl(
  path: string,
  options: BlobUrlOptions = {}
): Promise<{ url: string; type: string; size: number }> {
  const { maxBytes, signal } = options;
  if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) {
    throw new RangeError('Preview size limit must be a non-negative number of bytes');
  }
  throwIfAborted(signal);
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', abort, { once: true });

  try {
    const res = await authedFetch(`${BASE}/api/files/download?path=${encodeURIComponent(path)}`, {
      signal: controller.signal,
    });
    throwIfAborted(controller.signal);
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: res.statusText }));
      throwIfAborted(controller.signal);
      throw new Error(body?.error || res.statusText);
    }

    const tooLarge = () => new RangeError('File is too large to preview. Download it to view the full file.');
    const length = res.headers.get('Content-Length');
    if (maxBytes !== undefined && length && /^\d+$/.test(length) && Number(length) > maxBytes) {
      controller.abort();
      void res.body?.cancel().catch(() => {});
      throw tooLarge();
    }

    let blob: Blob;
    if (maxBytes === undefined) {
      blob = await res.blob();
    } else {
      const parts: BlobPart[] = [];
      let size = 0;
      if (res.body) {
        const reader = res.body.getReader();
        // Explicitly cancel the reader as well as fetch: a read awaiting the
        // next chunk must settle when a preview is closed.
        const cancel = () => { void reader.cancel().catch(() => {}); };
        controller.signal.addEventListener('abort', cancel, { once: true });
        try {
          while (true) {
            throwIfAborted(controller.signal);
            const { done, value } = await reader.read();
            throwIfAborted(controller.signal);
            if (done) break;
            if (value.byteLength > maxBytes - size) {
              controller.abort();
              throw tooLarge();
            }
            size += value.byteLength;
            parts.push(value);
          }
        } catch (error) {
          cancel();
          throw error;
        } finally {
          controller.signal.removeEventListener('abort', cancel);
          reader.releaseLock();
        }
      }
      blob = new Blob(parts, { type: res.headers.get('Content-Type') || '' });
    }
    throwIfAborted(controller.signal);
    return { url: URL.createObjectURL(blob), type: blob.type, size: blob.size };
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}

/** XHR preserves upload progress; only a pre-multipart auth rejection can replay. */
export function uploadFiles(
  destPath: string,
  files: File[],
  onProgress?: (percent: number, loaded: number, total: number) => void
): { promise: Promise<any>; abort: () => void } {
  let xhr: XMLHttpRequest | null = null;
  let cancelled = false;
  let finished = false;
  let rejectUpload: (error: Error) => void;
  const cancellation = () => new Error('Upload cancelled');

  const send = (token: string): Promise<{ status: number; body: any }> => new Promise((resolve, reject) => {
    if (cancelled) { reject(cancellation()); return; }
    const request = new XMLHttpRequest();
    xhr = request;
    const fd = new FormData();
    fd.append('path', destPath);
    files.forEach(file => fd.append('files', file));
    request.upload.addEventListener('progress', event => {
      if (!cancelled && event.lengthComputable && event.total > 0) {
        onProgress?.(Math.round((event.loaded / event.total) * 100), event.loaded, event.total);
      }
    });
    request.addEventListener('load', () => {
      let body: any = {};
      try { body = JSON.parse(request.responseText); } catch { /* keep the status error */ }
      resolve({ status: request.status, body });
    });
    request.addEventListener('error', () => reject(new Error('Network error during upload')));
    request.addEventListener('abort', () => reject(cancellation()));
    request.open('POST', `${BASE}/api/files/upload`);
    request.setRequestHeader('Authorization', `Bearer ${token}`);
    request.send(fd);
  });

  const run = async () => {
    await ensureFreshToken();
    if (cancelled) throw cancellation();
    const sentToken = getToken();
    if (!sentToken) throw new Error('Your session ended. Sign in before uploading files.');
    let result = await send(sentToken);
    if (cancelled) throw cancellation();
    // This stable marker is emitted only by authMiddleware, which runs before
    // multer reads or writes files. Never replay an ambiguous/accepted upload.
    if (result.status === 401 && result.body?.code === 'AUTH_REQUIRED') {
      const currentToken = getToken();
      const token = currentToken && currentToken !== sentToken ? currentToken : await refresh();
      if (cancelled) throw cancellation();
      const retryToken = getToken();
      if (token && token !== sentToken && retryToken) result = await send(retryToken);
    }
    if (result.status >= 200 && result.status < 300) return result.body;
    throw new Error(result.body?.error || `Upload failed (${result.status})`);
  };

  const promise = new Promise<any>((resolve, reject) => {
    rejectUpload = reject;
    void run().then(value => { finished = true; resolve(value); }, error => { finished = true; reject(error); });
  });
  return {
    promise,
    abort: () => {
      if (finished) return;
      cancelled = true;
      finished = true;
      xhr?.abort();
      rejectUpload(cancellation());
    },
  };
}

/** Download with an Authorization header so credentials never enter the URL. */
export async function downloadFile(path: string): Promise<void> {
  const res = await authedFetch(`${BASE}/api/files/download?path=${encodeURIComponent(path)}`);
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(body?.error || res.statusText);
  }

  const disposition = res.headers.get('Content-Disposition') || '';
  const extended = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  const ordinary = /filename=(?:"([^"]*)"|([^;]+))/i.exec(disposition);
  const fallback = path.split('/').filter(Boolean).pop() || 'download';
  let filename = ordinary?.[1] || ordinary?.[2]?.trim() || fallback;
  if (extended) {
    try { filename = decodeURIComponent(extended[1].trim().replace(/^"|"$/g, '')); }
    catch { /* malformed percent escapes must not prevent a download */ }
  }

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
