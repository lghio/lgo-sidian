import { Compartment, EditorState, Prec, Transaction } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, drawSelection, highlightActiveLine, Decoration, MatchDecorator, ViewPlugin } from '@codemirror/view';
import { defaultKeymap, history, historyField, historyKeymap, indentLess, indentMore, isolateHistory, indentWithTab, redo, undo } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { syntaxHighlighting, HighlightStyle, indentUnit } from '@codemirror/language';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, startCompletion } from '@codemirror/autocomplete';
import { searchKeymap, highlightSelectionMatches, openSearchPanel } from '@codemirror/search';
import { tags } from '@lezer/highlight';
import { livePreviewPlugin, livePreviewBlockField, liveEmbedContext } from './livePreview.js';
import { applyPropertyOp, livePropertiesContext, livePropertiesExtensions } from './liveProperties.js';
import { findFrontmatter } from './properties.js';
import { inlineDiagramContext, inlineDiagramField, redrawDiagram, setDiagramAnchor } from './diagrams/inlineDiagramField.js';
import { planDiagramEmbed } from './diagrams/insertDiagram.js';
import { BLOCK_DROP_MIME, ownLineInsertion } from './diagrams/sidebarModel.js';
import {
  wrapSelection, toggleLinePrefix, insertSnippet, continueList, wikiLinkContext, setHeading, wrapBlock, insertRule,
  clearFormatting, changeCase,
} from './formatting.js';
import { getTableContext, runTableAction, tableEditingKeymap } from './tableEditing.js';
import { normalizeSpellcheckLanguages } from './spellcheckSettings.js';
import { createSpellcheckClient, openSpellingMenuAtCursor, spellcheckExtension } from './spellcheck/editorExtension.js';
import { codeHighlighter, codeLanguages, pythonBuiltinHighlight } from './codeHighlight.js';

const highlight = HighlightStyle.define([
  { tag: tags.heading, color: 'var(--heading)', fontWeight: '700' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.link, color: 'var(--link)', textDecoration: 'underline' },
  { tag: tags.monospace, color: 'var(--code-text)' },
  { tag: tags.quote, color: 'var(--text-muted)', fontStyle: 'italic' },
]);

// Couleurs de l'éditeur reliées aux variables du thème actif (src/css/themes.css) :
// un changement de thème s'applique sans reconfigurer CodeMirror.
const themeColors = EditorView.theme({
  '&': { color: 'var(--text)', backgroundColor: 'var(--bg)' },
  '.cm-content': { caretColor: 'var(--cursor)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--cursor)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--selection-bg)',
  },
  '.cm-activeLine': { backgroundColor: 'var(--active-line)' },
  '.cm-gutters': { backgroundColor: 'var(--bg-alt)', color: 'var(--text-muted)', borderRight: '1px solid var(--border)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--hover-bg)', color: 'var(--text)' },
  '.cm-selectionMatch': { backgroundColor: 'var(--pressed-bg)' },
  '.cm-searchMatch': { backgroundColor: 'var(--mark-bg)', outline: '1px solid var(--control-border)' },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'var(--selection-bg)' },
  '&.cm-focused .cm-matchingBracket': { backgroundColor: 'var(--pressed-bg)', outline: '1px solid var(--control-border)' },
  '&.cm-focused .cm-nonmatchingBracket': { backgroundColor: 'transparent', outline: '1px solid var(--danger)' },
  '.cm-panels': { backgroundColor: 'var(--bg-alt)', color: 'var(--text)' },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--border)' },
  '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--border)' },
  '.cm-textfield': { backgroundColor: 'var(--bg)', color: 'var(--text)', border: '1px solid var(--control-border)' },
  '.cm-button': { backgroundImage: 'none', backgroundColor: 'var(--bg)', color: 'var(--text)', border: '1px solid var(--control-border)' },
  '.cm-tooltip': { backgroundColor: 'var(--bg)', color: 'var(--text)', border: '1px solid var(--border)' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--accent)', color: 'var(--accent-text)' },
  '.cm-completionDetail, .cm-completionInfo': { color: 'var(--text-muted)' },
});

// `==highlight==` (rendered as <mark> by the Rust renderer) shown in every source mode.
const highlightMarks = ViewPlugin.fromClass(class {
  constructor(view) { this.decorations = highlightMatcher.createDeco(view); }
  update(update) { this.decorations = highlightMatcher.updateDeco(update, this.decorations); }
}, { decorations: (plugin) => plugin.decorations });
const highlightMatcher = new MatchDecorator({
  regexp: /(?<!=)==(?=[^\s=])[^\n]*?[^\s=]==(?!=)|(?<!=)==[^\s=]==(?!=)/g,
  decoration: Decoration.mark({ class: 'cm-highlight-mark' }),
});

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

export function createEditor(host, {
  onChange, onSave, onScroll, onSelection, onFiles, diagramContext, getNotes = () => [], getTags = () => [],
  getAttachments = () => [], spellcheckLanguages,
}) {
  let suppressChange = false;
  // Pending pasted/dropped-image insertions, mapped through edits while the file is saved.
  let insertions = new Set();
  const liveCompartment = new Compartment();
  const editableCompartment = new Compartment();
  const embedCompartment = new Compartment();
  const diagramCompartment = new Compartment();
  const tableCompartment = new Compartment();
  const spellcheckCompartment = new Compartment();
  const spellcheckClient = createSpellcheckClient();
  let languages = normalizeSpellcheckLanguages(spellcheckLanguages);
  let tableEditing = false;
  let live = false;
  let readOnly = false;
  let inlineEnabled = false;
  const updateListener = EditorView.updateListener.of((update) => {
    if (update.docChanged) {
      for (const insertion of insertions) {
        insertion.from = update.changes.mapPos(insertion.from, 1);
        insertion.to = Math.max(insertion.from, update.changes.mapPos(insertion.to, -1));
      }
    }
    if (update.docChanged && !suppressChange) onChange?.(update.state.doc.toString());
    else if (update.selectionSet || update.docChanged) onSelection?.();
    if (update.geometryChanged || update.docChanged || update.viewportChanged || update.transactions.length) {
      diagramContext?.update();
    }
  });

  function wikiLinkCompletion(context) {
    return wikiLinkContext(context, getNotes(), getAttachments());
  }

  const formattingKeys = Prec.high(keymap.of([
    { key: 'Mod-b', run: (v) => !v.state.readOnly && wrapSelection(v, '**') },
    { key: 'Mod-i', run: (v) => !v.state.readOnly && wrapSelection(v, '*') },
    { key: 'Mod-Shift-x', run: (v) => !v.state.readOnly && wrapSelection(v, '~~') },
    { key: 'Mod-Shift-h', run: (v) => !v.state.readOnly && wrapSelection(v, '==') },
    { key: 'Mod-`', run: (v) => !v.state.readOnly && wrapSelection(v, '`') },
    { key: 'Enter', run: (v) => !v.state.readOnly && continueList(v) },
    { key: 'Mod-f', run: (v) => { openSearchPanel(v); return true; } },
    { key: 'Mod-s', run: () => { onSave?.(); return true; } },
    indentWithTab,
  ]));

  /** Reserve [from, to] for text inserted later (after an async save), as one undo step. */
  function trackInsertion(from, to) {
    const insertion = { from, to };
    const owner = insertions;
    owner.add(insertion);
    return {
      insert(text) {
        if (!owner.delete(insertion) || owner !== insertions || view.state.readOnly) return false;
        const { from: start, to: end } = insertion;
        view.dispatch({ changes: { from: start, to: end, insert: text },
          selection: { anchor: start + text.length }, scrollIntoView: true,
          userEvent: 'input.paste', annotations: isolateHistory.of('full') });
        return true;
      },
      cancel: () => { owner.delete(insertion); },
    };
  }

  // Image paste/drop: `onFiles` returns true when it takes over the event.
  const fileHandlers = EditorView.domEventHandlers({
    paste(event, v) {
      if (v.state.readOnly || !onFiles) return false;
      const { from, to } = v.state.selection.main;
      if (!onFiles(event.clipboardData, 'paste', () => trackInsertion(from, to))) return false;
      event.preventDefault();
      return true;
    },
    dragover(event, v) {
      if (v.state.readOnly || !onFiles || !event.dataTransfer?.types?.includes('Files')) return false;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      return false;
    },
    drop(event, v) {
      // Item de la vue Diagrammes : lien inséré sur sa propre ligne.
      const block = event.dataTransfer?.getData?.(BLOCK_DROP_MIME);
      if (block && !v.state.readOnly) {
        const pos = v.posAtCoords({ x: event.clientX, y: event.clientY }) ?? v.state.selection.main.head;
        const change = ownLineInsertion(v.state.doc.lineAt(pos), pos, block);
        v.dispatch({
          changes: { from: change.from, to: change.to, insert: change.insert },
          selection: { anchor: change.cursor },
          userEvent: 'input.drop',
          scrollIntoView: true,
        });
        v.focus();
        event.preventDefault();
        return true;
      }
      if (v.state.readOnly || !onFiles || !event.dataTransfer?.files?.length) return false;
      const pos = v.posAtCoords({ x: event.clientX, y: event.clientY }) ?? v.state.selection.main.head;
      if (!onFiles(event.dataTransfer, 'drop', () => trackInsertion(pos, pos))) return false;
      event.preventDefault();
      return true;
    },
  });

  const liveExtensions = () => live ? [
    livePreviewPlugin, livePreviewBlockField, EditorView.decorations.from(livePreviewBlockField), livePropertiesExtensions,
  ] : [];
  const editExtensions = () => [EditorView.editable.of(!readOnly), EditorState.readOnly.of(readOnly)];
  const diagramExtensions = () => inlineEnabled && diagramContext ? inlineDiagramContext.of(diagramContext) : [];
  const extensions = (context) => [
        lineNumbers(),
        highlightActiveLine(),
        drawSelection(),
        history(),
        markdown({ codeLanguages }),
        syntaxHighlighting(highlight),
        syntaxHighlighting(codeHighlighter),
        pythonBuiltinHighlight,
        themeColors,
        indentUnit.of('  '),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ spellcheck: 'false' }),
        closeBrackets(),
        autocompletion({ override: [wikiLinkCompletion], activateOnTyping: true }),
        highlightSelectionMatches(),
        highlightMarks,
        formattingKeys,
        keymap.of([...closeBracketsKeymap, ...completionKeymap, ...defaultKeymap, ...historyKeymap, ...searchKeymap]),
        updateListener,
        fileHandlers,
        livePropertiesContext.of({ getTags }),
        liveCompartment.of(liveExtensions()),
        embedCompartment.of(context ? liveEmbedContext.of(context) : []),
        inlineDiagramField,
        diagramCompartment.of(diagramExtensions()),
        editableCompartment.of(editExtensions()),
        tableCompartment.of(tableEditing ? tableEditingKeymap : []),
        spellcheckCompartment.of(spellcheckExtension(languages, spellcheckClient)),
  ];
  const view = new EditorView({
    parent: host,
    state: EditorState.create({ extensions: extensions() }),
  });

  const scroller = host.querySelector('.cm-scroller');
  scroller?.addEventListener('scroll', () => onScroll?.(), { passive: true });

  function applyFormat(action, { headers = ['Colonne 1', 'Colonne 2'] } = {}) {
    const heading = /^h([0-6])$/.exec(action);
    if (heading) return setHeading(view, Number(heading[1]));
    switch (action) {
      case 'bold': return wrapSelection(view, '**');
      case 'italic': return wrapSelection(view, '*');
      case 'strike': return wrapSelection(view, '~~');
      case 'highlight': return wrapSelection(view, '==');
      case 'code': return wrapSelection(view, '`');
      case 'codeblock': return wrapBlock(view, '```');
      case 'mathblock': return wrapBlock(view, '$$');
      case 'hr': return insertRule(view);
      case 'clear': return clearFormatting(view);
      case 'case': return changeCase(view);
      case 'indent': return indentMore(view);
      case 'outdent': return indentLess(view);
      case 'undo': return undo(view);
      case 'redo': return redo(view);
      case 'embed':
        insertSnippet(view, '![[', 3);
        startCompletion(view);
        return true;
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
    setSpellcheckLanguages(value) {
      const next = normalizeSpellcheckLanguages(value);
      if (next.join() === languages.join()) return;
      languages = next;
      view.dispatch({ effects: spellcheckCompartment.reconfigure(spellcheckExtension(languages, spellcheckClient)) });
    },
    /** Spelling menu for the flagged word at the cursor (mobile toolbar button). */
    openSpellingMenu: () => openSpellingMenuAtCursor(view),
    hasSpellcheck: () => languages.length > 0,
    setTableEditing(enabled) {
      if (enabled === tableEditing) return;
      tableEditing = enabled;
      view.dispatch({ effects: tableCompartment.reconfigure(enabled ? tableEditingKeymap : []) });
    },
    tableContext: () => tableEditing && !view.state.readOnly ? getTableContext(view.state) : null,
    tableAction(action, options) {
      return tableEditing && !view.state.readOnly ? runTableAction(view, action, options) : { ok: false, reason: 'read-only' };
    },
    captureTab() {
      const { selection, history: undo } = view.state.toJSON({ history: historyField });
      return { selection, undo, top: view.scrollDOM.scrollTop, left: view.scrollDOM.scrollLeft };
    },
    setValue(text, context, snapshot) {
      const doc = text.replace(/\r\n?/g, '\n');
      insertions = new Set(); // Another note/document: pending image links are dropped.
      suppressChange = true;
      try {
        const config = { doc, extensions: extensions(context) };
        view.setState(snapshot ? EditorState.fromJSON({
          doc, selection: snapshot.selection, history: snapshot.undo,
        }, config, { history: historyField }) : EditorState.create(config));
        view.scrollDOM.scrollTop = 0;
        view.scrollDOM.scrollLeft = 0;
        if (snapshot) {
          const currentDoc = view.state.doc;
          view.requestMeasure({ read: () => null, write: () => {
            if (view.state.doc !== currentDoc) return;
            view.scrollDOM.scrollTop = snapshot.top;
            view.scrollDOM.scrollLeft = snapshot.left;
          } });
        }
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
    /** Replace the document as a user edit (undoable, reported to `onChange`). */
    replaceValue(text) {
      const before = view.state.doc.toString();
      const next = text.replace(/\r\n?/g, '\n');
      if (before === next) return;
      view.dispatch({ changes: externalDocumentChange(before, next), userEvent: 'input' });
    },
    setEmbedContext(context) {
      view.dispatch({ effects: embedCompartment.reconfigure(context ? liveEmbedContext.of(context) : []) });
    },
    setReadOnly(next) {
      if (readOnly !== next) {
        readOnly = next;
        view.dispatch({ effects: editableCompartment.reconfigure(editExtensions()) });
      }
      if (readOnly) view.contentDOM.blur();
    },
    setLivePreview(enabled) {
      if (live === enabled) return;
      live = enabled;
      view.dispatch({ effects: liveCompartment.reconfigure(liveExtensions()) });
    },
    setInlineDiagramsEnabled(enabled) {
      if (inlineEnabled === enabled) return;
      inlineEnabled = enabled;
      view.dispatch({ effects: diagramCompartment.reconfigure(diagramExtensions()) });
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
    prepareExternalLink() {
      const { doc, selection, readOnly } = view.state;
      if (readOnly || selection.ranges.length !== 1) return null;
      const { from, to } = selection.main;
      return {
        label: doc.sliceString(from, to),
        insert(text) {
          if (doc !== view.state.doc || view.state.readOnly) return false;
          view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length },
            scrollIntoView: true, userEvent: 'input', annotations: isolateHistory.of('full') });
          return true;
        },
      };
    },
    applyFormat,
    /** Reserve the current selection for text inserted after an async save (toolbar image import). */
    trackSelection() {
      const { from, to } = view.state.selection.main;
      return trackInsertion(from, to);
    },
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
    /**
     * Mention non liée dans la note ouverte : remplace `text` à (ligne 0-based, colonne UTF-16)
     * par une transaction annulable (Ctrl+Z). Refuse si le texte a changé.
     */
    replaceInLine(lineIndex, column, text, replacement) {
      const { doc } = view.state;
      if (lineIndex < 0 || lineIndex >= doc.lines) return false;
      const line = doc.line(lineIndex + 1);
      const from = line.from + column;
      const to = from + text.length;
      if (column < 0 || to > line.to || doc.sliceString(from, to) !== text) return false;
      view.dispatch({ changes: { from, to, insert: replacement }, userEvent: 'input' });
      return true;
    },
    /** Outline: cursor at the start of a 0-based line, scrolled near the top. */
    revealLine(lineIndex, { focus = true } = {}) {
      const { doc } = view.state;
      const line = doc.line(Math.min(Math.max(1, lineIndex + 1), doc.lines));
      view.dispatch({ selection: { anchor: line.from },
        effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 12 }) });
      if (focus) view.focus();
    },
    /** Properties form (Reading mode): pure `(text) => change` applied as one undoable transaction. */
    applyProperties: (op) => applyPropertyOp(view, op),
    undo: (again = false) => (again ? redo : undo)(view),
    /**
     * « Add property » in source modes: create the frontmatter if needed, then put the
     * cursor on a new empty line just before the closing `---`.
     */
    addPropertySource() {
      if (view.state.readOnly) return false;
      const text = view.state.doc.toString();
      const fm = findFrontmatter(text);
      if (!fm) {
        const from = text.startsWith('\uFEFF') ? 1 : 0;
        view.dispatch({ changes: { from, insert: '---\n\n---\n' }, selection: { anchor: from + 4 },
          scrollIntoView: true, userEvent: 'input', annotations: isolateHistory.of('full') });
      } else {
        view.dispatch({ changes: { from: fm.closeFrom, insert: '\n' }, selection: { anchor: fm.closeFrom },
          scrollIntoView: true, userEvent: 'input', annotations: isolateHistory.of('full') });
      }
      view.focus();
      return true;
    },
    /** 0-based line of the main cursor (outline highlight). */
    cursorLine: () => view.state.doc.lineAt(view.state.selection.main.head).number - 1,
    /** Non-empty selection ranges, in getValue() offsets (word count). */
    selectionRanges: () => view.state.selection.ranges
      .filter((range) => !range.empty).map(({ from, to }) => ({ from, to })),
    scrollRatio() {
      const el = host.querySelector('.cm-scroller');
      if (!el) return 0;
      const max = el.scrollHeight - el.clientHeight;
      return max > 0 ? el.scrollTop / max : 0;
    },
    focus: () => view.focus(),
    refresh: () => view.requestMeasure(),
    destroy() {
      view.destroy();
      spellcheckClient.destroy();
    },
  };
}
