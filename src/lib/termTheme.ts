/**
 * xterm theme + shared terminal constants.
 *
 * Derived from the panel's own design tokens (tailwind.config.js) rather than
 * importing a stock scheme, for the same reason the CodeMirror theme is:
 * a terminal sitting inside this shell should look like part of it.
 *
 * ANSI colours stay recognisable — red is red, green is green — because users
 * read `ls` output and diff colours by muscle memory. Only the chrome
 * (background, cursor, selection) is tuned to the panel.
 */

export const TERM_BG = '#101113';

export const termTheme = {
  background: TERM_BG,
  foreground: '#edf0f2',
  cursor: '#5ee0b5',
  cursorAccent: TERM_BG,
  selectionBackground: 'rgba(94,224,181,0.22)',
  selectionForeground: '#edf0f2',
  selectionInactiveBackground: 'rgba(166,173,181,0.18)',
  black: '#17191b',
  red: '#e58b8b',
  green: '#8bc59c',
  yellow: '#d6bd83',
  blue: '#8cafd6',
  magenta: '#bd9ecf',
  cyan: '#89c6c6',
  white: '#c7cdd3',
  brightBlack: '#8b949e',
  brightRed: '#f2a0a0',
  brightGreen: '#a1d9b0',
  brightYellow: '#e5ce9a',
  brightBlue: '#a7c6e9',
  brightMagenta: '#d0b4df',
  brightCyan: '#a2dbdb',
  brightWhite: '#edf0f2',
};

/** Font size bounds. Persisted per-user, not hardcoded at 14 like before. */
export const FONT_MIN = 10;
export const FONT_MAX = 22;
export const FONT_DEFAULT = 14;

export const SCROLLBACK_DEFAULT = 5000;

const LS_PREFIX = 'vps_term_';

export function loadPref<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(LS_PREFIX + key);
    if (raw === null) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function savePref(key: string, value: unknown) {
  try {
    localStorage.setItem(LS_PREFIX + key, JSON.stringify(value));
  } catch {
    /* private mode / quota — preferences are not worth throwing over */
  }
}

/**
 * Control-character helpers.
 *
 * A phone keyboard cannot produce Ctrl+C, Esc, Tab or arrow keys, which makes
 * a mobile terminal decorative rather than usable. These map the key bar's
 * buttons to the bytes a PTY actually expects.
 */
export const CTRL_SEQ: Record<string, string> = {
  a: '\x01', b: '\x02', c: '\x03', d: '\x04', e: '\x05', f: '\x06',
  g: '\x07', h: '\x08', i: '\x09', j: '\x0a', k: '\x0b', l: '\x0c',
  m: '\x0d', n: '\x0e', o: '\x0f', p: '\x10', q: '\x11', r: '\x12',
  s: '\x13', t: '\x14', u: '\x15', v: '\x16', w: '\x17', x: '\x18',
  y: '\x19', z: '\x1a',
};

export function ctrlByte(letter: string): string | null {
  return CTRL_SEQ[letter.toLowerCase()] ?? null;
}

export const KEY_ESC = '\x1b';
export const KEY_TAB = '\t';
export const KEY_UP = '\x1b[A';
export const KEY_DOWN = '\x1b[B';
export const KEY_RIGHT = '\x1b[C';
export const KEY_LEFT = '\x1b[D';
export const KEY_HOME = '\x1b[H';
export const KEY_END = '\x1b[F';
export const KEY_PGUP = '\x1b[5~';
export const KEY_PGDN = '\x1b[6~';
