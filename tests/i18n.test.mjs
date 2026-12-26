import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTranslations, setLanguage } from '../src/js/i18n.js';

test('applyTranslations updates splitter aria-label and title in FR and EN without a DOM', (t) => {
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  t.after(() => {
    for (const [name, descriptor] of [
      ['document', originalDocument],
      ['localStorage', originalLocalStorage],
    ]) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });

  Object.defineProperty(globalThis, 'localStorage', {
    value: { setItem() {} },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'document', {
    value: {
      documentElement: { lang: '' },
      querySelectorAll: () => [],
    },
    configurable: true,
  });

  const splitter = {
    dataset: {
      i18nAriaLabel: 'sidebarSplitterLabel',
      i18nTitle: 'sidebarSplitterTitle',
    },
    attributes: {},
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
  };
  const root = {
    querySelectorAll(selector) {
      return selector === '[data-i18n-aria-label]' || selector === '[data-i18n-title]'
        ? [splitter]
        : [];
    },
  };

  setLanguage('fr');
  applyTranslations(root);
  assert.equal(splitter.attributes['aria-label'], 'Largeur du panneau latéral');
  assert.equal(
    splitter.title,
    'Glisser ou utiliser les flèches — Maj : ±64 px — Entrée ou double-clic : 260 px',
  );

  setLanguage('en');
  applyTranslations(root);
  assert.equal(splitter.attributes['aria-label'], 'Sidebar width');
  assert.equal(
    splitter.title,
    'Drag or use arrow keys — Shift: ±64 px — Enter or double-click: 260 px',
  );
});
