/**
 * Persistent refresh-token sessions.
 *
 * The panel used to hand out a single 30-minute JWT kept in localStorage, and
 * nothing ever renewed it. Half an hour into editing a file the next request
 * 401'd and you were back at the login form — mid-edit, unsaved.
 *
 * The standard fix, and what this implements:
 *
 *   access token   — short lived (15m), sent in the Authorization header,
 *                    never persisted anywhere a script can read long-term.
 *   refresh token   — long lived (30d), random 256-bit value, stored ONLY in an
 *                    httpOnly + SameSite=Strict cookie. JavaScript cannot read
 *                    it, so an XSS bug cannot steal a durable credential.
 *
 * The browser silently exchanges the refresh cookie for a new access token
 * before the old one expires. You stay signed in for a month without ever
 * retyping the password, and the thing an attacker could actually grab from
 * localStorage now expires in fifteen minutes.
 *
 * Refresh tokens ROTATE on every use, and only the SHA-256 hash is stored on
 * disk — same reasoning as not storing plaintext passwords. If the file leaks,
 * the tokens in it are not usable.
 *
 * Rotation also gives us reuse detection: a rotated token is remembered as
 * spent for a grace period. Presenting a spent token means either a benign
 * race (two tabs refreshing at once) or a stolen cookie being replayed. Inside
 * the grace window we accept it once more from the same family; outside it, the
 * whole family is revoked and that session must sign in again.
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const STORE_FILE = path.join(__dirname, 'sessions.json');

const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const REUSE_GRACE_MS = 60 * 1000;                // tolerate concurrent-tab races
const MAX_TOKEN_RECORDS = 8192;                  // bound replay history and sweeps
const MAX_SESSIONS = 20;                         // cap stored sessions
const COOKIE_NAME = 'vps_rt';

/** @type {Map<string, any>} keyed by token hash */
let sessions = new Map();
let writeQueued = false;
let writeRunning = false;
let saveTimer = null;
let revocationHandler = () => {};
function notifyRevocation(family) { try { revocationHandler(family); } catch {} }

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function load() {
  try {
    if (!fs.existsSync(STORE_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8'));
    if (!Array.isArray(raw)) return;
    const now = Date.now();
    for (const s of raw) {
      if (s && s.hash && s.expiresAt > now) sessions.set(s.hash, s);
    }
  } catch {
    // A corrupt store must not stop the panel from booting. Worst case
    // everyone signs in again.
    sessions = new Map();
  }
}

function scheduleSave() {
  writeQueued = true;
  if (writeRunning || saveTimer) return;
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    writeRunning = true;
    try {
      // Mutations arriving during an async write queue another snapshot. There
      // is only one writer to the temp file, so an older save cannot win.
      while (writeQueued) {
        writeQueued = false;
        const data = JSON.stringify([...sessions.values()]);
        const tmp = `${STORE_FILE}.tmp`;
        try {
          await fsp.writeFile(tmp, data, { mode: 0o600 });
          await fsp.rename(tmp, STORE_FILE);
        } catch { /* non-fatal */ }
      }
    } finally { writeRunning = false; }
  }, 250);
}

function sweep() {
  const now = Date.now();
  for (const [hash, s] of sessions) {
    // Keep spent hashes until their credential expiry. Removing them at the
    // race grace deadline would make post-grace replay detection unreachable.
    if (s.expiresAt <= now) sessions.delete(hash);
  }
}

function trim() {
  const live = [...sessions.values()].reverse()
    .filter(s => !s.spentAt)
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt);
  const keep = new Set(live.slice(0, MAX_SESSIONS).map(s => s.family));
  const removed = new Set();
  for (const [hash, session] of sessions) if (!keep.has(session.family)) { sessions.delete(hash); removed.add(session.family); }
  for (const family of removed) notifyRevocation(family);
  // Evict whole sign-ins, never just their replay history. A refresh flood may
  // require signing in again, but cannot turn a stolen spent token invisible.
  for (const session of live.reverse()) {
    if (sessions.size <= MAX_TOKEN_RECORDS) break;
    for (const [hash, entry] of sessions) if (entry.family === session.family) sessions.delete(hash);
    notifyRevocation(session.family);
  }
}

/**
 * Issue a refresh token. `family` ties rotations of one login together so a
 * detected replay can revoke every descendant at once.
 */
function issue({ family, ip, userAgent, label } = {}) {
  sweep();
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  const session = {
    hash: hashToken(token),
    family: family || crypto.randomBytes(16).toString('hex'),
    createdAt: now,
    lastUsedAt: now,
    expiresAt: now + REFRESH_TTL_MS,
    spentAt: null,
    ip: ip || null,
    userAgent: (userAgent || '').slice(0, 200),
    label: label || null,
  };
  sessions.set(session.hash, session);
  trim();
  scheduleSave();
  return { token, session };
}

/**
 * Consume a refresh token and rotate it.
 *
 * Returns { ok: true, token, session } on success, or
 * { ok: false, reason } where reason is 'unknown' | 'expired' | 'reuse'.
 */
function rotate(token, { ip, userAgent } = {}) {
  if (!token || typeof token !== 'string') return { ok: false, reason: 'unknown' };
  sweep();

  const existing = sessions.get(hashToken(token));
  if (!existing) return { ok: false, reason: 'unknown' };

  const now = Date.now();
  if (existing.expiresAt <= now) {
    sessions.delete(existing.hash);
    scheduleSave();
    return { ok: false, reason: 'expired' };
  }

  if (existing.spentAt !== null) {
    // Already rotated. Within the grace window this is almost certainly two
    // tabs refreshing at the same moment, and punishing that would log the
    // user out for using the app normally. Past it, treat as theft.
    if (now - existing.spentAt > REUSE_GRACE_MS) {
      revokeFamily(existing.family);
      return { ok: false, reason: 'reuse' };
    }
    const successor = [...sessions.values()].find(
      s => s.family === existing.family && !s.spentAt
    );
    if (successor) return { ok: false, reason: 'race' };
  }

  existing.spentAt = now;
  const next = issue({
    family: existing.family,
    ip: ip || existing.ip,
    userAgent: userAgent || existing.userAgent,
    label: existing.label,
  });
  next.session.createdAt = existing.createdAt; // preserve original sign-in time
  scheduleSave();
  if (!sessions.has(next.session.hash)) return { ok: false, reason: 'expired' };
  return { ok: true, token: next.token, session: next.session };
}

function revoke(token) {
  if (!token || typeof token !== 'string') return false;
  const s = sessions.get(hashToken(token));
  if (!s) return false;
  revokeFamily(s.family);
  return true;
}

function revokeFamily(family) {
  for (const [hash, s] of sessions) if (s.family === family) sessions.delete(hash);
  notifyRevocation(family);
  scheduleSave();
}

function revokeAll() {
  sessions.clear();
  notifyRevocation(null);
  scheduleSave();
}

/** Distinct logins, newest first — for a future "active sessions" view. */
function list() {
  sweep();
  const byFamily = new Map();
  for (const s of sessions.values()) {
    if (s.spentAt) continue;
    byFamily.set(s.family, {
      family: s.family,
      createdAt: s.createdAt,
      lastUsedAt: s.lastUsedAt,
      expiresAt: s.expiresAt,
      ip: s.ip,
      userAgent: s.userAgent,
    });
  }
  return [...byFamily.values()].sort((a, b) => b.lastUsedAt - a.lastUsedAt);
}

function familyForToken(token) {
  return typeof token === 'string' ? sessions.get(hashToken(token))?.family || null : null;
}

function isFamilyActive(family) {
  if (typeof family !== 'string') return false;
  const now = Date.now();
  for (const session of sessions.values()) {
    if (session.family === family && !session.spentAt && session.expiresAt > now) return true;
  }
  return false;
}

load();
trim();
setInterval(() => { sweep(); }, 60 * 60 * 1000).unref();

module.exports = {
  COOKIE_NAME,
  REFRESH_TTL_MS,
  issue,
  rotate,
  revoke,
  revokeFamily,
  revokeAll,
  list,
  familyForToken,
  isFamilyActive,
  setRevocationHandler(handler) { revocationHandler = typeof handler === 'function' ? handler : () => {}; },
};
