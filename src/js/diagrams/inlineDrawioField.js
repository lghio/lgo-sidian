import { EditorView, Decoration, WidgetType } from '@codemirror/view';
import { Facet, StateEffect, StateField } from '@codemirror/state';
import { syntaxTree, syntaxTreeAvailable } from '@codemirror/language';
import { blockDrawioPath } from './paths.js';
import { isInExcludedMarkdown } from '../embeds.js';
import { t } from '../i18n.js';

export const inlineDrawioContext = Facet.define({ combine: (values) => values[0] });
export const setDrawioAnchor = StateEffect.define();
export const redrawDrawio = StateEffect.define();

class DrawioWidget extends WidgetType {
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
    block.className = this.active ? 'drawio-inline-anchor' : 'drawio-inline-trigger';
    if (this.active) {
      block.dataset.drawioAnchor = '';
      block.setAttribute('aria-hidden', 'true');
    } else {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'btn';
      button.textContent = t('drawioInlineEdit');
      button.setAttribute('aria-label', `${t('drawioInlineEdit')}: ${this.path}`);
      button.addEventListener('click', () => {
        view.state.facet(inlineDrawioContext)?.open(this.path, this.position);
      });
      block.append(button);
    }
    return block;
  }
}

function frontmatterEnd(doc) {
  if (doc.line(1).text.trim() !== '---') return 0;
  for (let i = 2; i <= doc.lines; i++) {
    if (doc.line(i).text.trim() === '---') return i;
  }
  return 0;
}

function decorations(state, anchor) {
  const context = state.facet(inlineDrawioContext);
  if (!context) return Decoration.none;
  const { doc } = state;
  const result = [];
  for (let i = frontmatterEnd(doc) + 1; i <= doc.lines; i++) {
    const line = doc.line(i);
    const path = blockDrawioPath(line.text);
    if (!path || !syntaxTreeAvailable(state, line.to) ||
      isInExcludedMarkdown(state, line.from + line.text.indexOf('!'))) continue;
    const isAnchor = anchor?.path === path && doc.lineAt(anchor.position).number === i;
    result.push(Decoration.widget({
      block: true, side: 1, widget: new DrawioWidget(path, line.from, isAnchor, context.language()),
    }).range(line.to));
  }
  return Decoration.set(result, true);
}

export const inlineDrawioField = StateField.define({
  create(state) { return { anchor: null, decorations: decorations(state, null) }; },
  update(value, tr) {
    let anchor = value.anchor;
    if (anchor && tr.docChanged) {
      anchor = { ...anchor, position: tr.changes.mapPos(anchor.position, 1) };
    }
    let redraw = false;
    for (const effect of tr.effects) {
      if (effect.is(setDrawioAnchor)) anchor = effect.value;
      if (effect.is(redrawDrawio)) redraw = true;
    }
    if (anchor === value.anchor && !redraw && !tr.docChanged &&
      syntaxTree(tr.startState) === syntaxTree(tr.state) &&
      tr.startState.facet(inlineDrawioContext) === tr.state.facet(inlineDrawioContext)) return value;
    return { anchor, decorations: decorations(tr.state, anchor) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
});
