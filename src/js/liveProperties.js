// Propriétés en Live Preview (comme Obsidian) : le frontmatter éditable est remplacé
// par le formulaire de propertiesView.js ; la source YAML brute reste visible en mode
// Édition. Chaque modification est une transaction CodeMirror annulable (Ctrl+Z) qui
// suit le chemin normal (dirty, sauvegarde auto, conflits).
import { Annotation, EditorSelection, EditorState, Facet, Transaction } from '@codemirror/state';
import { Decoration, ViewPlugin, WidgetType } from '@codemirror/view';
import { isolateHistory, redo, undo } from '@codemirror/commands';
import { parseProperties } from './properties.js';
import { renderProperties } from './propertiesView.js';

/** Contexte facultatif fourni par l'application : `{ getTags() }`. */
export const livePropertiesContext = Facet.define({ combine: (values) => values[0] });
const MAX_LINES = 2000;
const cache = new WeakMap();
/** Transactions issues du formulaire (jamais filtrées). */
export const propertiesEdit = Annotation.define();

/** Frontmatter du document : `{ to, bodyStart, parsed, source }` ou null. */
export function docFrontmatter(doc) {
  if (cache.has(doc)) return cache.get(doc);
  let result = null;
  if (/^\uFEFF?---$/.test(doc.line(1).text) && doc.lines > 1) {
    for (let n = 2; n <= Math.min(doc.lines, MAX_LINES); n++) {
      if (doc.line(n).text !== '---') continue;
      const line = doc.line(n);
      const source = doc.sliceString(0, Math.min(line.to + 1, doc.length));
      const parsed = parseProperties(source);
      if (parsed.frontmatter) result = { to: line.to, bodyStart: Math.min(line.to + 1, doc.length), parsed, source };
      break;
    }
  }
  cache.set(doc, result);
  return result;
}

/** Applique une opération pure `(texte) => changement` au document, en une transaction. */
export function applyPropertyOp(view, op) {
  if (view.state.readOnly) return { error: 'read-only' };
  const change = op(view.state.doc.toString());
  if (!change || change.error) return change;
  view.dispatch({
    changes: change,
    userEvent: 'input.properties',
    annotations: [isolateHistory.of('full'), propertiesEdit.of(true)],
  });
  return true;
}

function exitToBody(view) {
  const fm = docFrontmatter(view.state.doc);
  if (fm) view.dispatch({ selection: { anchor: fm.bodyStart }, scrollIntoView: true });
  view.focus();
}

export class PropertiesWidget extends WidgetType {
  constructor(source, parsed, readOnly) {
    super();
    this.source = source;
    this.parsed = parsed;
    this.readOnly = readOnly;
  }
  eq(other) { return other.source === this.source && other.readOnly === this.readOnly; }
  render(dom, view) {
    renderProperties(dom, {
      parsed: this.parsed,
      readOnly: this.readOnly,
      apply: (op) => applyPropertyOp(view, op),
      getTags: () => view.state.facet(livePropertiesContext)?.getTags?.() ?? [],
      onUndo: (again) => (again ? redo : undo)(view),
      onExit: () => exitToBody(view),
    });
  }
  toDOM(view) {
    const dom = view.dom.ownerDocument.createElement('div');
    dom.className = 'lp-properties';
    this.render(dom, view);
    return dom;
  }
  updateDOM(dom, view) {
    this.render(dom, view);
    return true;
  }
  ignoreEvent() { return true; }
}

/** Avertissement au-dessus d'un frontmatter non éditable (la source reste modifiable). */
export class PropertiesNoticeWidget extends WidgetType {
  eq() { return true; }
  toDOM(view) {
    const dom = view.dom.ownerDocument.createElement('div');
    dom.className = 'lp-properties lp-properties-invalid';
    renderProperties(dom, { parsed: { ok: false }, readOnly: true, apply: () => null });
    return dom;
  }
  ignoreEvent() { return true; }
}

/** Décoration du frontmatter en Live Preview, ou null s'il n'y en a pas. */
export function propertiesDecoration(state) {
  const fm = docFrontmatter(state.doc);
  if (!fm) return null;
  if (!fm.parsed.ok) {
    return { end: 0, range: Decoration.widget({ widget: new PropertiesNoticeWidget(), block: true, side: -1 }).range(0) };
  }
  return {
    end: fm.to,
    range: Decoration.replace({ widget: new PropertiesWidget(fm.source, fm.parsed, state.readOnly), block: true })
      .range(0, fm.to),
  };
}

const editable = (state) => {
  const fm = docFrontmatter(state.doc);
  return fm?.parsed.ok ? fm : null;
};

// Le curseur ne reste jamais « derrière » le formulaire : une saisie y est redirigée au
// début du corps, une suppression qui entamerait le YAML est ignorée. Annuler, rétablir,
// les rechargements externes et les opérations du formulaire passent tels quels.
const guard = EditorState.transactionFilter.of((tr) => {
  if (tr.annotation(propertiesEdit)) return tr;
  const fm = editable(tr.startState);
  if (!fm) return tr;
  if (tr.docChanged) {
    if (!['input', 'delete', 'move'].some((event) => tr.isUserEvent(event))) return tr;
    let touches = false;
    let insertion = '';
    tr.changes.iterChangedRanges((fromA, toA) => {
      if (fromA <= fm.to && !(fromA === 0 && toA >= fm.to)) touches = true;
    });
    if (!touches) return tr;
    let pure = true;
    tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
      if (fromA !== toA) pure = false;
      insertion += inserted.toString();
    });
    if (!pure || !insertion || !tr.isUserEvent('input')) return {};
    const { doc } = tr.startState;
    const at = fm.to < doc.length ? fm.to + 1 : fm.to;
    const text = at === fm.to ? `\n${insertion}` : insertion;
    return {
      changes: { from: at, insert: text },
      selection: { anchor: at + text.length },
      scrollIntoView: true,
      userEvent: 'input.type',
    };
  }
  if (!tr.selection || !tr.selection.ranges.some((r) => r.empty && r.head <= fm.to)) return tr;
  const body = fm.bodyStart;
  const userEvent = tr.annotation(Transaction.userEvent);
  return {
    selection: EditorSelection.create(tr.selection.ranges.map((r) => (r.empty && r.head <= fm.to ? EditorSelection.cursor(body) : r)),
      tr.selection.mainIndex),
    effects: tr.effects,
    scrollIntoView: tr.scrollIntoView,
    annotations: userEvent ? Transaction.userEvent.of(userEvent) : [],
  };
});

// À l'ouverture (ou au passage en Live Preview), le curseur initial en position 0 est
// déplacé au début du corps.
const initialCursor = ViewPlugin.fromClass(class {
  constructor(view) {
    queueMicrotask(() => {
      if (!view.dom.isConnected) return;
      const fm = editable(view.state);
      const { ranges } = view.state.selection;
      if (fm && ranges.some((r) => r.empty && r.head <= fm.to)) {
        view.dispatch({ selection: { anchor: fm.bodyStart }, annotations: Transaction.addToHistory.of(false) });
      }
    });
  }
});

export const livePropertiesExtensions = [guard, initialCursor];
