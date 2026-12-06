import { EditorView } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import type { Extension } from '@codemirror/state';

/** Graphite chrome with syntax colours reserved for the document itself. */

const C = {
  canvas: '#101113',
  surface: '#17191b',
  raised: '#212427',
  line: '#2a2e33',
  lineStrong: '#3c4249',
  ink: '#edf0f2',
  muted: '#a6adb5',
  subtle: '#8b949e',
  accent: '#5ee0b5',
  accentHover: '#8ce9c9',
  success: '#8bc59c',
  warning: '#d6bd83',
  danger: '#e58b8b',
  info: '#89c6c6',
  violet: '#bd9ecf',
};

export const foxclawTheme = EditorView.theme(
  {
    '&': {
      color: C.ink,
      backgroundColor: C.canvas,
      height: '100%',
    },
    '.cm-content': {
      caretColor: C.accent,
      fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace",
      padding: '12px 0 80px 0', // room below the final line
    },
    '.cm-scroller': {
      fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, monospace",
      lineHeight: '1.6',
      overscrollBehavior: 'contain',
      WebkitOverflowScrolling: 'touch',
    },
    '&.cm-focused': { outline: 'none' },

    '.cm-cursor, .cm-dropCursor': {
      borderLeftColor: C.accent,
      borderLeftWidth: '2px',
    },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
      backgroundColor: 'rgba(94, 224, 181, 0.22)',
    },
    '.cm-selectionMatch': { backgroundColor: 'rgba(94, 224, 181, 0.12)' },

    '.cm-activeLine': { backgroundColor: 'rgba(166, 173, 181, 0.04)' },
    '.cm-activeLineGutter': {
      backgroundColor: 'rgba(166, 173, 181, 0.06)',
      color: C.muted,
    },

    '.cm-gutters': {
      backgroundColor: C.canvas,
      color: '#8b949e',
      border: 'none',
      borderRight: `1px solid ${C.line}`,
    },
    '.cm-lineNumbers .cm-gutterElement': { padding: '0 12px 0 8px' },
    '.cm-foldGutter .cm-gutterElement': { color: C.subtle },

    '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
      backgroundColor: 'rgba(94, 224, 181, 0.16)',
      outline: `1px solid ${C.accent}`,
      color: 'inherit',
    },
    '.cm-nonmatchingBracket': { color: C.danger },

    // Search panel — restyled so it does not look like a stock browser bar.
    '.cm-panels': {
      backgroundColor: C.surface,
      color: C.ink,
      borderTop: `1px solid ${C.line}`,
    },
    '.cm-panels.cm-panels-bottom': { borderTop: `1px solid ${C.line}` },
    '.cm-panel': { padding: '8px 12px', fontSize: '12px', lineHeight: '20px' },
    '.cm-panel.cm-search': { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', paddingRight: '32px' },
    '.cm-panel.cm-search input': { maxWidth: '100%', minWidth: '0' },
    '.cm-panel input, .cm-panel button, .cm-panel select': {
      fontFamily: "'IBM Plex Sans', system-ui, sans-serif",
    },
    '.cm-textfield': {
      backgroundColor: C.canvas,
      border: `1px solid ${C.line}`,
      borderRadius: '8px',
      color: C.ink,
      padding: '4px 8px',
    },
    '.cm-textfield:focus': { outline: 'none', borderColor: C.accent },
    '.cm-button': {
      backgroundColor: C.raised,
      backgroundImage: 'none',
      border: `1px solid ${C.line}`,
      borderRadius: '8px',
      color: C.ink,
      padding: '4px 12px',
    },
    '.cm-button:hover': { borderColor: C.lineStrong },
    '.cm-panel.cm-search label': { color: C.muted, fontSize: '12px' },

    '.cm-searchMatch': { backgroundColor: 'rgba(214, 189, 131, 0.22)' },
    '.cm-searchMatch.cm-searchMatch-selected': {
      backgroundColor: 'rgba(214, 189, 131, 0.4)',
    },

    // Autocomplete
    '.cm-tooltip': {
      backgroundColor: C.surface,
      border: `1px solid ${C.line}`,
      borderRadius: '8px',
      overflow: 'hidden',
    },
    '.cm-tooltip.cm-tooltip-autocomplete > ul': {
      fontFamily: "'IBM Plex Mono', ui-monospace, monospace",
      fontSize: '12px',
      maxHeight: '14em',
    },
    '.cm-tooltip.cm-tooltip-autocomplete > ul > li': { padding: '4px 8px' },
    '.cm-tooltip-autocomplete ul li[aria-selected]': {
      backgroundColor: 'rgba(94, 224, 181, 0.15)',
      color: C.ink,
    },
    '.cm-completionIcon': { color: C.muted },

    // Lint
    '.cm-diagnostic-error': { borderLeftColor: C.danger },
    '.cm-diagnostic-warning': { borderLeftColor: C.warning },
    '.cm-diagnostic-info': { borderLeftColor: C.info },

    '.cm-placeholder': { color: '#8b949e' },

    // Bigger hit areas for touch.
    '@media (max-width: 768px)': {
      '.cm-button': { padding: '8px 12px' },
      '.cm-textfield': { padding: '8px 12px' },
    },
  },
  { dark: true }
);

export const foxclawHighlight = HighlightStyle.define([
  { tag: t.comment, color: '#8b949e' },
  { tag: [t.lineComment, t.blockComment, t.docComment], color: '#8b949e' },

  { tag: [t.keyword, t.modifier, t.controlKeyword, t.moduleKeyword], color: C.violet },
  { tag: [t.operatorKeyword, t.definitionKeyword], color: C.violet },
  { tag: t.operator, color: '#a6adb5' },

  { tag: [t.string, t.special(t.string)], color: '#a1d9b0' },
  { tag: [t.number, t.bool, t.null, t.atom], color: '#e5ce9a' },
  { tag: [t.regexp, t.escape], color: '#d6bd83' },

  { tag: [t.variableName, t.propertyName], color: C.ink },
  { tag: [t.definition(t.variableName), t.definition(t.propertyName)], color: '#a7c6e9' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#8cafd6' },

  { tag: [t.typeName, t.className, t.namespace], color: '#89c6c6' },
  { tag: [t.tagName, t.angleBracket], color: '#8cafd6' },
  { tag: t.attributeName, color: '#bd9ecf' },
  { tag: t.attributeValue, color: '#a1d9b0' },

  { tag: [t.meta, t.processingInstruction], color: C.muted },
  { tag: t.labelName, color: '#d2a8ba' },
  { tag: t.invalid, color: C.danger, textDecoration: 'underline wavy' },

  // Markdown
  { tag: t.heading, color: C.accentHover, fontWeight: '500' },
  { tag: t.strong, color: C.ink, fontWeight: '500' },
  { tag: t.emphasis, color: C.ink },
  { tag: t.strikethrough, textDecoration: 'line-through', color: C.muted },
  { tag: t.link, color: C.accent, textDecoration: 'underline' },
  { tag: t.url, color: C.accent },
  { tag: t.quote, color: C.muted },
  { tag: t.monospace, color: '#e5ce9a' },
  { tag: t.list, color: C.accent },

  { tag: t.inserted, color: C.success },
  { tag: t.deleted, color: C.danger },
  { tag: t.changed, color: C.warning },
]);

export const foxclawEditorTheme: Extension = [
  foxclawTheme,
  syntaxHighlighting(foxclawHighlight),
];
