import { Compartment, EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, drawSelection, highlightActiveLine } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { syntaxHighlighting, HighlightStyle, indentUnit } from '@codemirror/language';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, startCompletion } from '@codemirror/autocomplete';
import { searchKeymap, highlightSelectionMatches, openSearchPanel } from '@codemirror/search';
import { tags } from '@lezer/highlight';
import { livePreviewPlugin, livePreviewBlockField } from './livePreview.js';
import { wrapSelection, toggleLinePrefix, insertSnippet, continueList, wikiLinkContext } from './formatting.js';

const highlight = HighlightStyle.define([
  { tag: tags.heading, color: '#4f46a5', fontWeight: '700' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.link, color: '#1a56db', textDecoration: 'underline' },
  { tag: tags.monospace, color: '#8a2c56' },
  { tag: tags.quote, color: '#4b5268', fontStyle: 'italic' },
]);

export function createEditor(host, { onChange, onSave, onScroll, getNotes = () => [] }) {
  let suppressChange = false;
  const liveCompartment = new Compartment();
  const editableCompartment = new Compartment();
  const updateListener = EditorView.updateListener.of((update) => {
    if (update.docChanged && !suppressChange) onChange?.(update.state.doc.toString());
  });

  function wikiLinkCompletion(context) {
    return wikiLinkContext(context, getNotes());
  }

  const formattingKeys = Prec.high(keymap.of([
    { key: 'Mod-b', run: (v) => wrapSelection(v, '**') },
    { key: 'Mod-i', run: (v) => wrapSelection(v, '*') },
    { key: 'Mod-Shift-x', run: (v) => wrapSelection(v, '~~') },
    { key: 'Mod-`', run: (v) => wrapSelection(v, '`') },
    { key: 'Enter', run: continueList },
    { key: 'Mod-f', run: (v) => { openSearchPanel(v); return true; } },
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
        editableCompartment.of([]),
      ],
    }),
  });

  const scroller = host.querySelector('.cm-scroller');
  scroller?.addEventListener('scroll', () => onScroll?.(), { passive: true });

  function applyFormat(action) {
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
        return insertSnippet(view, '| Colonne 1 | Colonne 2 |\n| :--- | :--- |\n|  |  |\n', 2);
      default: return false;
    }
  }

  return {
    getValue: () => view.state.doc.toString(),
    setValue(text) {
      suppressChange = true;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
      suppressChange = false;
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
    applyFormat,
    moveToLine(lineIndex) {
      const line = view.state.doc.line(Math.min(Math.max(1, lineIndex + 1), view.state.doc.lines));
      view.dispatch({ selection: { anchor: line.from }, scrollIntoView: true });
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
