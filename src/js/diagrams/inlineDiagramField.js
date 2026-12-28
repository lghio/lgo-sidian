import { EditorView, Decoration, WidgetType } from '@codemirror/view';
import { Facet, StateEffect, StateField } from '@codemirror/state';
import { syntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import { blockDiagramPath, diagramFormat } from './paths.js';
import { frontmatterEnd, isInExcludedMarkdown } from '../embeds.js';
import { t } from '../i18n.js';

export const inlineDiagramContext = Facet.define({ combine: (values) => values[0] });
export const setDiagramAnchor = StateEffect.define();
export const redrawDiagram = StateEffect.define();

class DiagramWidget extends WidgetType {
  constructor(path, position, active, language) {
    super();
    Object.assign(this, { path, position, active, language });
  }
  eq(other) {
    return this.path === other.path && this.position === other.position &&
      this.active === other.active && this.language === other.language;
  }
  toDOM(view) {
    const doc = view.dom.ownerDocument;
    const block = doc.createElement('div');
    const format = diagramFormat(this.path);
    block.className = this.active ? 'diagram-inline-anchor' : `diagram-inline-trigger ${format}-inline-trigger`;
    if (this.active) {
      block.dataset.diagramAnchor = '';
      block.setAttribute('aria-hidden', 'true');
    } else {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'btn';
      const label = t(format === 'drawio' ? 'drawioInlineEdit' : 'excalidrawInlineEdit');
      button.textContent = label;
      button.setAttribute('aria-label', `${label}: ${this.path}`);
      button.addEventListener('click', () => {
        view.state.facet(inlineDiagramContext)?.open(this.path, this.position);
      });
      block.append(button);
    }
    return block;
  }
}

function decorations(state, anchor) {
  const context = state.facet(inlineDiagramContext);
  if (!context) return Decoration.none;
  const { doc } = state;
  const result = [];
  for (let i = frontmatterEnd(doc) + 1; i <= doc.lines; i++) {
    const line = doc.line(i);
    const path = blockDiagramPath(line.text);
    if (!path || !syntaxTreeAvailable(state, line.to) ||
      isInExcludedMarkdown(state, line.from + line.text.indexOf('!'))) continue;
    const isAnchor = anchor?.path === path && doc.lineAt(anchor.position).number === i;
    result.push(Decoration.widget({
      block: true, side: 1, widget: new DiagramWidget(path, line.from, isAnchor, context.language()),
    }).range(line.to));
  }
  return Decoration.set(result, true);
}

export const inlineDiagramField = StateField.define({
  create(state) { return { anchor: null, decorations: decorations(state, null) }; },
  update(value, tr) {
    let anchor = value.anchor;
    if (anchor && tr.docChanged) {
      anchor = { ...anchor, position: tr.changes.mapPos(anchor.position, 1) };
    }
    let redraw = false;
    for (const effect of tr.effects) {
      if (effect.is(setDiagramAnchor)) anchor = effect.value;
      if (effect.is(redrawDiagram)) redraw = true;
    }
    if (anchor === value.anchor && !redraw && !tr.docChanged &&
      syntaxTree(tr.startState) === syntaxTree(tr.state) &&
      tr.startState.facet(inlineDiagramContext) === tr.state.facet(inlineDiagramContext)) return value;
    return { anchor, decorations: decorations(tr.state, anchor) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});
