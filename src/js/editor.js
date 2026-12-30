import { Compartment, EditorState, Prec, Transaction } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, drawSelection, highlightActiveLine } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { syntaxHighlighting, HighlightStyle, indentUnit } from '@codemirror/language';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, startCompletion } from '@codemirror/autocomplete';
import { searchKeymap, highlightSelectionMatches, openSearchPanel } from '@codemirror/search';
import { tags } from '@lezer/highlight';
import { livePreviewPlugin, livePreviewBlockField, liveEmbedContext } from './livePreview.js';
import { inlineDiagramContext, inlineDiagramField, redrawDiagram, setDiagramAnchor } from './diagrams/inlineDiagramField.js';
import { planDiagramEmbed } from './diagrams/insertDiagram.js';
import { wrapSelection, toggleLinePrefix, insertSnippet, continueList, wikiLinkContext } from './formatting.js';
import { getTableContext, runTableAction, tableEditingKeymap } from './tableEditing.js';

const highlight = HighlightStyle.define([
  { tag: tags.heading, color: '#4f46a5', fontWeight: '700' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.link, color: '#1a56db', textDecoration: 'underline' },
  { tag: tags.monospace, color: '#8a2c56' },
  { tag: tags.quote, color: '#4b5268', fontStyle: 'italic' },
]);

/** Keep stable offsets on both sides of an external edit; leave viewport mapping to CM. */
export function externalDocumentChange(before, after) {
  let from = 0;
  while (from < before.length && before[from] === after[from]) from++;
  let to = before.length;
  let end = after.length;
  while (to > from && end > from && before[to - 1] === after[end - 1]) {
    to--;
    end--;
  }
  return { from, to, insert: after.slice(from, end) };
}

export function createEditor(host, { onChange, onSave, onScroll, diagramContext, getNotes = () => [] }) {
  let suppressChange = false;
  const liveCompartment = new Compartment();
  const editableCompartment = new Compartment();
  const embedCompartment = new Compartment();
  const diagramCompartment = new Compartment();
  const tableCompartment = new Compartment();
  let tableEditing = false;
  const updateListener = EditorView.updateListener.of((update) => {
    if (update.docChanged && !suppressChange) onChange?.(update.state.doc.toString());
    if (update.geometryChanged || update.docChanged || update.viewportChanged || update.transactions.length) {
      diagramContext?.update();
    }
  });

  function wikiLinkCompletion(context) {
    return wikiLinkContext(context, getNotes());
  }

  const formattingKeys = Prec.high(keymap.of([
    { key: 'Mod-b', run: (v) => !v.state.readOnly && wrapSelection(v, '**') },
    { key: 'Mod-i', run: (v) => !v.state.readOnly && wrapSelection(v, '*') },
    { key: 'Mod-Shift-x', run: (v) => !v.state.readOnly && wrapSelection(v, '~~') },
    { key: 'Mod-`', run: (v) => !v.state.readOnly && wrapSelection(v, '`') },
    { key: 'Enter', run: (v) => !v.state.readOnly && continueList(v) },
    { key: 'Mod-f', run: (v) => { openSearchPanel(v); return true; } },
    { key: 'Mod-s', run: () => { onSave?.(); return true; } },
    indentWithTab,
  ]));

  const view = new EditorView({
    parent: host,
    state: EditorState.create({
      doc: '',
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        drawSelection(),
        history(),
        markdown(),
        syntaxHighlighting(highlight),
        indentUnit.of('  '),
        EditorView.lineWrapping,
        closeBrackets(),
        autocompletion({ override: [wikiLinkCompletion], activateOnTyping: true }),
        highlightSelectionMatches(),
        formattingKeys,
        keymap.of([...closeBracketsKeymap, ...completionKeymap, ...defaultKeymap, ...historyKeymap, ...searchKeymap]),
        updateListener,
        liveCompartment.of([]),
        embedCompartment.of([]),
        inlineDiagramField,
        diagramCompartment.of([]),
        editableCompartment.of([]),
        tableCompartment.of([]),
      ],
    }),
  });

  const scroller = host.querySelector('.cm-scroller');
  scroller?.addEventListener('scroll', () => onScroll?.(), { passive: true });

  function applyFormat(action, { headers = ['Colonne 1', 'Colonne 2'] } = {}) {
    switch (action) {
      case 'bold': return wrapSelection(view, '**');
      case 'italic': return wrapSelection(view, '*');
      case 'strike': return wrapSelection(view, '~~');
      case 'code': return wrapSelection(view, '`');
      case 'h1': return toggleLinePrefix(view, '#{1,6}\\s+', '# ');
      case 'h2': return toggleLinePrefix(view, '#{1,6}\\s+', '## ');
      case 'h3': return toggleLinePrefix(view, '#{1,6}\\s+', '### ');
      case 'quote': return toggleLinePrefix(view, '>\\s?', '> ');
      case 'ul': return toggleLinePrefix(view, '[-*+]\\s+', '- ');
      case 'ol': return toggleLinePrefix(view, '\\d+\\.\\s+', '1. ');
      case 'task': return toggleLinePrefix(view, '[-*+]\\s+(\\[[ xX]\\]\\s)?', '- [ ] ');
      case 'wikilink':
        insertSnippet(view, '[[', 2);
        startCompletion(view);
        return true;
      case 'table':
        return insertSnippet(view, `| ${headers.join(' | ')} |\n| :--- | :--- |\n|  |  |\n`, 2);
      default: return false;
    }
  }

  return {
    getValue: () => view.state.doc.toString(),
    getSelectedMarkdown() {
      if (!view.hasFocus) return '';
      const { selection, doc } = view.state;
      const range = selection.main;
      return selection.ranges.length === 1 && !range.empty ? doc.sliceString(range.from, range.to) : '';
    },
    setTableEditing(enabled) {
      if (enabled === tableEditing) return;
      tableEditing = enabled;
      view.dispatch({ effects: tableCompartment.reconfigure(enabled ? tableEditingKeymap : []) });
    },
    tableContext: () => tableEditing && !view.state.readOnly ? getTableContext(view.state) : null,
    tableAction(action, options) {
      return tableEditing && !view.state.readOnly ? runTableAction(view, action, options) : { ok: false, reason: 'read-only' };
    },
    setValue(text, context) {
      suppressChange = true;
      try {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: text },
          effects: embedCompartment.reconfigure(context ? liveEmbedContext.of(context) : []),
        });
      } finally {
        suppressChange = false;
      }
    },
    reloadValue(text) {
      const next = text.replace(/\r\n?/g, '\n');
      const before = view.state.doc.toString();
      if (before === next) return;
      const changes = view.state.changes(externalDocumentChange(before, next));
      suppressChange = true;
      try {
        view.dispatch({
          changes,
          effects: view.scrollSnapshot().map(changes),
          annotations: Transaction.addToHistory.of(false),
        });
      } finally {
        suppressChange = false;
      }
    },
    setEmbedContext(context) {
      view.dispatch({ effects: embedCompartment.reconfigure(context ? liveEmbedContext.of(context) : []) });
    },
    setReadOnly(readOnly) {
      view.dispatch({
        effects: editableCompartment.reconfigure([
          EditorView.editable.of(!readOnly),
          EditorState.readOnly.of(readOnly),
        ]),
      });
      if (readOnly) view.contentDOM.blur();
    },
    setLivePreview(enabled) {
      view.dispatch({
        effects: liveCompartment.reconfigure(enabled ? [
          livePreviewPlugin,
          // Source « état » obligatoire pour les replaces multi-lignes (widgets de blocs).
          livePreviewBlockField,
          EditorView.decorations.from(livePreviewBlockField),
        ] : []),
      });
    },
    setInlineDiagramsEnabled(enabled) {
      view.dispatch({ effects: diagramCompartment.reconfigure(enabled && diagramContext ? inlineDiagramContext.of(diagramContext) : []) });
    },
    setDiagramAnchor(anchor) {
      view.dispatch({ effects: setDiagramAnchor.of(anchor) });
    },
    redrawInlineDiagrams() { view.dispatch({ effects: redrawDiagram.of(null) }); },
    revealInlineDiagram() {
      const anchor = view.state.field(inlineDiagramField).anchor;
      if (anchor) view.dispatch({ effects: EditorView.scrollIntoView(anchor.position, { y: 'start', yMargin: 12 }) });
    },
    prepareDiagramEmbed(path) {
      const { state } = view;
      const plan = planDiagramEmbed(state, path);
      if (!plan) return null;
      const isCurrent = () => view.state.doc === state.doc && !view.state.readOnly;
      return {
        isCurrent,
        insert() {
          if (!isCurrent()) return null;
          view.dispatch({ changes: plan.changes, selection: { anchor: plan.cursor }, scrollIntoView: true,
            userEvent: 'input' });
          return plan.anchor;
        },
      };
    },
    applyFormat,
    insertDiagramLink(path, embed) {
      if (view.state.readOnly) return false;
      const text = embed ? `\n\n![[${path}]]\n\n` : `[[${path}]]`;
      return insertSnippet(view, text, text.length);
    },
    moveToLine(lineIndex, selectLine = false) {
      const line = view.state.doc.line(Math.min(Math.max(1, lineIndex + 1), view.state.doc.lines));
      view.dispatch({ selection: { anchor: line.from, head: selectLine ? line.to : line.from }, scrollIntoView: true });
      view.focus();
    },
    scrollRatio() {
      const el = host.querySelector('.cm-scroller');
      if (!el) return 0;
      const max = el.scrollHeight - el.clientHeight;
      return max > 0 ? el.scrollTop / max : 0;
    },
    focus: () => view.focus(),
    refresh: () => view.requestMeasure(),
    destroy: () => view.destroy(),
  };
}
