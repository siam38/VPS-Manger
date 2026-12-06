/**
 * Access-token lifecycle for the browser.
 *
 * The panel used to store one 30-minute JWT and never touch it again. Half an
 * hour into editing a file, the save 401'd and you were back at the login
 * screen with unsaved work. That is the bug this module exists to kill.
 *
 * How it works now:
 *
 *   - The access token lives in memory, mirrored to localStorage only so a
 *     page reload has something to try immediately.
 *   - The real credential is an httpOnly cookie this file cannot read, by
 *     design. Every renewal is `POST /api/refresh` with `credentials:
 *     'include'`; the browser attaches the cookie itself.
 *   - A timer renews at ~80% of the token's lifetime, so a refresh normally
 *     happens while the current token is still perfectly valid. Nothing in the
 *     UI ever observes an expired token.
 *   - Renewal is also triggered when the tab regains focus or the network
 *     comes back, because background timers are throttled or frozen in
 *     backgrounded tabs and on sleeping phones. Without this, closing the lid
 *     for an hour would still log you out.
 *   - If a request 401s anyway, `api()` refreshes once and replays it. All
 *     concurrent 401s share that single refresh rather than stampeding.
 *
 * Only when the refresh cookie itself is gone or revoked does the session
 * genuinely end.
 */

const TOKEN_KEY = 'vps_token';
const DEFAULT_LIFETIME_SECONDS = 900;
const RENEW_RATIO = 0.8;
const MIN_RENEW_MS = 30_000;
const REFRESH_ATTEMPTS = 3;
const REFRESH_TIMEOUT_MS = 30_000;
const RETRY_BASE_MS = 400;
const MAX_INLINE_RETRY_MS = 5_000;
const RETRY_LATER_MS = 30_000;
const MAX_RETRY_DELAY_MS = 5 * 60_000;
const MAX_TIMER_MS = 2 ** 31 - 1;

function readStoredToken(): string | null {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}

let accessToken: string | null = readStoredToken();
let renewTimer: ReturnType<typeof setTimeout> | null = null;
let inFlight: Promise<string | null> | null = null;
let refreshController: AbortController | null = null;
let generation = 0;
let sessionEnded = false;
let expiresAt = 0;
let retryNotBefore = 0;
let failedCycles = 0;

type Listener = (token: string | null) => void;
const listeners = new Set<Listener>();

/** Notified when access credentials rotate or the session ends. */
export function onAuthChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit() {
  for (const fn of listeners) fn(accessToken);
}

export function getToken(): string | null {
  return accessToken;
}

function invalidateRefresh() {
  generation++;
  refreshController?.abort();
  refreshController = null;
  inFlight = null;
}

function clearRenewTimer() {
  if (renewTimer !== null) clearTimeout(renewTimer);
  renewTimer = null;
}

function scheduleRefresh(delay: number) {
  clearRenewTimer();
  if (sessionEnded) return;
  renewTimer = setTimeout(() => {
    renewTimer = null;
    void refresh();
  }, Math.min(MAX_TIMER_MS, Math.max(0, delay)));
}

function storeToken(token: string, expiresInSeconds: number) {
  const changed = accessToken !== token;
  const lifetime = Number.isFinite(expiresInSeconds) && expiresInSeconds > 0
    ? expiresInSeconds : DEFAULT_LIFETIME_SECONDS;
  accessToken = token;
  expiresAt = Date.now() + lifetime * 1000;
  retryNotBefore = 0;
  failedCycles = 0;
  try { localStorage.setItem(TOKEN_KEY, token); } catch { /* memory still works without storage */ }
  scheduleRefresh(Math.max(MIN_RENEW_MS, lifetime * 1000 * RENEW_RATIO));
  if (changed) emit();
}

export function setToken(token: string, expiresInSeconds = DEFAULT_LIFETIME_SECONDS) {
  invalidateRefresh();
  sessionEnded = false;
  storeToken(token, expiresInSeconds);
}

function clearToken() {
  invalidateRefresh();
  sessionEnded = true;
  accessToken = null;
  expiresAt = 0;
  retryNotBefore = 0;
  failedCycles = 0;
  try { localStorage.removeItem(TOKEN_KEY); } catch { /* local state is already cleared */ }
  clearRenewTimer();
}

function deferRefresh(requestedDelay = 0) {
  failedCycles = Math.min(failedCycles + 1, 5);
  const delay = Math.min(MAX_RETRY_DELAY_MS,
    Math.max(requestedDelay, RETRY_LATER_MS * 2 ** (failedCycles - 1)));
  retryNotBefore = Date.now() + delay;
  scheduleRefresh(delay);
}

function retryAfterMs(value: string | null): number {
  if (!value) return 0;
  const seconds = /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) : NaN;
  const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(delay) ? Math.min(MAX_RETRY_DELAY_MS, Math.max(0, delay)) : 0;
}

function waitForRetry(delay: number, signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    if (signal.aborted) { resolve(); return; }
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, delay);
    signal.addEventListener('abort', done, { once: true });
  });
}

async function renew(epoch: number, signal: AbortSignal): Promise<string | null> {
  for (let attempt = 0; attempt < REFRESH_ATTEMPTS; attempt++) {
    let retryDelay = RETRY_BASE_MS * 2 ** attempt;
    try {
      const res = await fetch('/api/refresh', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        signal,
      });
      if (epoch !== generation) return accessToken;
      if (res.status === 401 || res.status === 403) {
        endSession();
        return null;
      }

      retryDelay = Math.max(retryDelay, retryAfterMs(res.headers.get('Retry-After')));
      if (res.ok) {
        const data = await res.json();
        if (epoch !== generation) return accessToken;
        if (typeof data?.token === 'string' && data.token.trim()) {
          storeToken(data.token, typeof data.expiresIn === 'number' ? data.expiresIn : DEFAULT_LIFETIME_SECONDS);
          return data.token;
        }
      } else if (![408, 409, 425, 429].includes(res.status) && res.status < 500) {
        // A deployment/proxy error is not proof that the refresh cookie died.
        deferRefresh(retryDelay);
        return accessToken;
      }
    } catch { /* network failures and malformed responses leave credentials intact */ }

    if (epoch !== generation) return accessToken;
    if (signal.aborted || attempt + 1 === REFRESH_ATTEMPTS || retryDelay > MAX_INLINE_RETRY_MS) {
      deferRefresh(retryDelay);
      return accessToken;
    }
    await waitForRetry(retryDelay, signal);
    if (epoch !== generation) return accessToken;
    if (signal.aborted) { deferRefresh(); return accessToken; }
  }
  return accessToken;
}

/** Refresh once per tab; only a definitive refresh-cookie rejection ends a session. */
export function refresh(): Promise<string | null> {
  if (sessionEnded) return Promise.resolve(null);
  if (inFlight) return inFlight;
  if (Date.now() < retryNotBefore) return Promise.resolve(accessToken);

  const epoch = generation;
  const controller = new AbortController();
  refreshController = controller;
  const timeout = setTimeout(() => controller.abort(), REFRESH_TIMEOUT_MS);
  const pending = renew(epoch, controller.signal).finally(() => {
    clearTimeout(timeout);
    // A newer login/tab event may already have started its own renewal.
    if (inFlight === pending) {
      inFlight = null;
      refreshController = null;
    }
  });
  inFlight = pending;
  return pending;
}

/** Used before transfers and socket handshakes that cannot transparently replay. */
export function ensureFreshToken(): Promise<string | null> {
  if (accessToken && Date.now() < expiresAt - 120_000) return Promise.resolve(accessToken);
  return refresh();
}

function endSession() {
  clearToken();
  emit();
}

/** Drop local credentials immediately, then revoke the refresh family server-side. */
export async function logout() {
  endSession();
  try {
    await fetch('/api/logout', { method: 'POST', credentials: 'include' });
  } catch { /* best effort — local state is already cleared */ }
}

/** Restore from the stored access token or the httpOnly refresh cookie. */
export async function bootstrap(): Promise<boolean> {
  const epoch = generation;
  if (accessToken) {
    try {
      const res = await fetch('/api/verify', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (epoch !== generation) return !!accessToken;
      if (res.ok) {
        // A stored token has an unknown remaining lifetime; renew soon.
        scheduleRefresh(MIN_RENEW_MS);
        return true;
      }
    } catch { /* fall through to refresh */ }
  }
  if (epoch !== generation) return !!accessToken;
  return !!(await refresh());
}

if (typeof window !== 'undefined') {
  const wake = () => {
    if (accessToken && Date.now() > expiresAt - 120_000) void refresh();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') wake();
  });
  window.addEventListener('focus', wake);
  window.addEventListener('online', wake);

  window.addEventListener('storage', e => {
    if (e.key !== TOKEN_KEY && e.key !== null) return;
    if (e.storageArea && e.storageArea !== localStorage) return;
    if (!e.newValue) { endSession(); return; }
    // Invalidate responses using the previous cookie/token. The new token's
    // remaining lifetime is unknown, so pick it up now and renew soon.
    invalidateRefresh();
    sessionEnded = false;
    accessToken = e.newValue;
    expiresAt = 0;
    retryNotBefore = 0;
    failedCycles = 0;
    scheduleRefresh(MIN_RENEW_MS);
    emit();
  });
}
