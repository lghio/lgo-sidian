// Formulaire « Propriétés » (frontmatter YAML), partagé par le Live Preview (widget
// CodeMirror) et la Lecture (panneau au-dessus de l'aperçu). Ne lit ni n'écrit aucun
// fichier : chaque modification est une fonction pure `(texte) => changement` (voir
// properties.js) que l'hôte applique au document CodeMirror en une transaction.
import { t } from './i18n.js';
import {
  addProperty, normalizeListValues, PROPERTY_TYPES, removeProperty, renameProperty, setProperty,
} from './properties.js';

const COLLAPSED_KEY = 'propertiesCollapsed';
const TYPE_ICONS = {
  text: 'Aa', number: '№', date: '▦', datetime: '◷', checkbox: '☑', list: '☰', tags: '#',
};
const TYPE_LABELS = {
  text: 'propertyTypeText', number: 'propertyTypeNumber', date: 'propertyTypeDate',
  datetime: 'propertyTypeDatetime', checkbox: 'propertyTypeCheckbox', list: 'propertyTypeList', tags: 'propertyTypeTags',
};
const ERRORS = { 'invalid-key': 'propertiesInvalidKey', duplicate: 'propertiesDuplicate' };

let collapsed = readCollapsed();
let pendingFocus = null; // { focus, until } : cible après la prochaine mise à jour
let addRequested = 0; // échéance (ms) d'une demande d'ouverture du formulaire d'ajout
let datalistId = 0;
const lastOptions = new WeakMap();
const openForms = new WeakSet();

function readCollapsed() {
  try { return globalThis.localStorage?.getItem(COLLAPSED_KEY) === 'true'; } catch { return false; }
}

function writeCollapsed(value) {
  collapsed = value;
  try { globalThis.localStorage?.setItem(COLLAPSED_KEY, String(value)); } catch { /* mémoire seule */ }
}

const format = (key, vars) => Object.entries(vars).reduce((s, [k, v]) => s.replace(`{${k}}`, v), t(key));

/** Le prochain rendu ouvre le formulaire d'ajout (frontmatter tout juste créé). */
export function requestAddProperty(on = true) {
  addRequested = on ? Date.now() + 2000 : 0;
}

/** Ouvre le formulaire d'ajout d'un panneau déjà affiché. */
export function openAddProperty(container) {
  const options = lastOptions.get(container);
  if (!options || options.readOnly || !options.parsed?.ok) return false;
  openForms.add(container);
  if (collapsed) writeCollapsed(false);
  setPendingFocus('add-key');
  renderProperties(container, options);
  return true;
}

function setPendingFocus(focus) {
  pendingFocus = { focus, until: Date.now() + 1500 };
}

function isTextEntry(el) {
  return el?.tagName === 'INPUT' && !['checkbox', 'button'].includes(el.type);
}

function el(doc, tag, className, attrs = {}) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (name === 'text') node.textContent = value;
    else if (name in node && name !== 'list') node[name] = value;
    else node.setAttribute(name, value === true ? '' : String(value));
  }
  return node;
}

/**
 * Affiche (ou met à jour sur place) le formulaire dans `container`.
 * options : { parsed, readOnly, apply(op) → { error }|null|true, getTags?, onUndo?(redo), onExit?, raw? }
 */
export function renderProperties(container, options) {
  lastOptions.set(container, options);
  const doc = container.ownerDocument;
  const active = doc.activeElement;
  const inside = active && container.contains(active) ? active : null;
  const carry = inside && isTextEntry(inside) && inside.value !== inside.defaultValue ? inside.value : null;
  let caret = null;
  try { caret = inside && isTextEntry(inside) ? [inside.selectionStart, inside.selectionEnd] : null; } catch { caret = null; }
  const draft = openForms.has(container) ? {
    key: container.querySelector('[data-focus="add-key"]')?.value ?? '',
    type: container.querySelector('[data-focus="add-type"]')?.value ?? 'text',
  } : null;

  if (addRequested > Date.now() && !options.readOnly && options.parsed?.ok) {
    addRequested = 0;
    openForms.add(container);
    if (collapsed) writeCollapsed(false);
    setPendingFocus('add-key');
  }
  container.classList.add('properties-panel');
  container.setAttribute('role', 'group');
  container.setAttribute('aria-label', t('propertiesTitle'));
  container.replaceChildren(...build(container, options, draft));

  let target = null;
  if (pendingFocus && pendingFocus.until >= Date.now()) {
    target = container.querySelector(`[data-focus="${CSS.escape(pendingFocus.focus)}"]`);
    if (target) pendingFocus = null;
  }
  if (!target && inside?.dataset.focus) {
    target = container.querySelector(`[data-focus="${CSS.escape(inside.dataset.focus)}"]`);
    if (target && carry !== null) target.value = carry;
  }
  if (target) {
    target.focus({ preventScroll: true });
    if (caret && isTextEntry(target)) { try { target.setSelectionRange(...caret); } catch { /* type sans sélection */ } }
  }
}

function build(container, options, draft) {
  const doc = container.ownerDocument;
  const { parsed, readOnly } = options;
  if (!parsed.ok) {
    const nodes = [el(doc, 'p', 'properties-notice', { role: 'note', text: t('propertiesUnsupported') })];
    if (options.raw) nodes.push(el(doc, 'pre', 'properties-raw', { text: options.raw }));
    return nodes;
  }
  const props = parsed.properties;
  const toggle = el(doc, 'button', 'properties-toggle', {
    type: 'button', 'aria-expanded': String(!collapsed), 'data-focus': 'toggle',
  });
  toggle.append(
    el(doc, 'span', 'properties-chevron', { 'aria-hidden': 'true', text: '▸' }),
    el(doc, 'span', 'properties-title', { text: t('propertiesTitle') }),
    el(doc, 'span', 'properties-count', { text: String(props.length) }),
  );
  toggle.addEventListener('click', () => {
    writeCollapsed(!collapsed);
    setPendingFocus('toggle');
    renderProperties(container, lastOptions.get(container));
  });
  const header = el(doc, 'div', 'properties-header');
  header.append(toggle);
  const body = el(doc, 'div', 'properties-body', { hidden: collapsed });
  const error = el(doc, 'p', 'properties-error', { role: 'alert' });

  // Focus cible posé avant l'application : en Live Preview, CodeMirror met le widget à
  // jour pendant la transaction elle-même.
  const commit = (op, focus) => {
    error.textContent = '';
    if (focus) setPendingFocus(focus);
    const result = options.apply(op);
    if (result?.error) {
      pendingFocus = null;
      error.textContent = t(ERRORS[result.error] || 'propertiesStale');
      return false;
    }
    return true;
  };
  const list = el(doc, 'div', 'properties-list', { role: 'list' });
  for (const prop of props) list.append(buildRow(doc, prop, { ...options, commit }));
  body.append(list, error);
  if (!readOnly) body.append(buildAdd(container, doc, commit, draft));

  container.onkeydown = (event) => {
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    const pending = isTextEntry(event.target) && event.target.value !== event.target.defaultValue;
    if (mod && !event.altKey && (key === 'z' || key === 'y') && !pending && options.onUndo) {
      event.preventDefault();
      event.stopPropagation();
      options.onUndo(key === 'y' || event.shiftKey);
    } else if (event.key === 'Escape' && !pending && options.onExit) {
      event.preventDefault();
      event.stopPropagation();
      options.onExit();
    }
  };
  return [header, body];
}

function buildRow(doc, prop, options) {
  const { readOnly, commit } = options;
  const { key, type } = prop;
  const row = el(doc, 'div', 'property-row', { role: 'listitem', 'data-key': key, 'data-type': type });
  row.append(el(doc, 'span', 'property-icon', { 'aria-hidden': 'true', title: t(TYPE_LABELS[type]), text: TYPE_ICONS[type] }));

  const keyInput = el(doc, 'input', 'property-key', {
    type: 'text', value: key, readOnly, 'aria-label': t('propertiesKeyLabel'), 'data-focus': `key:${key}`,
  });
  keyInput.defaultValue = key;
  const rename = (viaKeyboard) => {
    const next = keyInput.value.trim();
    if (readOnly || next === key) { keyInput.value = key; return; }
    if (!commit((text) => renameProperty(text, key, next), viaKeyboard ? `key:${next}` : null)) keyInput.value = key;
  };
  keyInput.addEventListener('change', () => rename(false));
  keyInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); rename(true); }
    else if (event.key === 'Escape' && keyInput.value !== key) { event.preventDefault(); keyInput.value = key; }
  });
  row.append(keyInput, buildValue(doc, prop, options));

  if (!readOnly) {
    const remove = el(doc, 'button', 'property-delete', {
      type: 'button', text: '×', title: format('propertiesDelete', { key }),
      'aria-label': format('propertiesDelete', { key }), 'data-focus': `delete:${key}`,
    });
    remove.addEventListener('click', () => {
      const next = row.nextElementSibling?.dataset.key;
      commit((text) => removeProperty(text, key), next !== undefined ? `delete:${next}` : 'add');
    });
    row.append(remove);
  }
  return row;
}

function buildValue(doc, prop, { readOnly, commit, getTags }) {
  const { key, type, value } = prop;
  const wrap = el(doc, 'div', 'property-value');
  const label = format('propertiesValueLabel', { key });
  const focus = `value:${key}`;
  if (type === 'checkbox') {
    const box = el(doc, 'input', 'property-checkbox', {
      type: 'checkbox', checked: value === true, disabled: readOnly, 'aria-label': label, 'data-focus': focus,
    });
    box.addEventListener('change', () => commit((text) => setProperty(text, key, 'checkbox', box.checked), focus));
    wrap.append(box);
    return wrap;
  }
  if (type === 'list' || type === 'tags') return buildChips(doc, wrap, prop, { readOnly, commit, getTags, label });

  const inputType = { number: 'number', date: 'date', datetime: 'datetime-local' }[type] || 'text';
  const input = el(doc, 'input', `property-input property-input-${type}`, {
    type: inputType, readOnly, 'aria-label': label, 'data-focus': focus,
  });
  if (type === 'number') input.step = 'any';
  if (type === 'datetime') input.step = /T\d\d:\d\d:\d\d/.test(value) ? '1' : '60';
  input.value = value;
  input.defaultValue = input.value;
  const save = (viaKeyboard) => {
    if (readOnly || input.value === input.defaultValue) return;
    if (!commit((text) => setProperty(text, key, type, input.value), viaKeyboard ? focus : null)) input.value = input.defaultValue;
  };
  input.addEventListener('change', () => save(false));
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') { event.preventDefault(); save(true); }
    else if (event.key === 'Escape' && input.value !== input.defaultValue) { event.preventDefault(); input.value = input.defaultValue; }
  });
  wrap.append(input);
  return wrap;
}

function buildChips(doc, wrap, prop, { readOnly, commit, getTags, label }) {
  const { key, type } = prop;
  const values = prop.value;
  const chips = el(doc, 'div', 'property-chips', { role: 'list', 'aria-label': label });
  const write = (next, focus) => commit((text) => setProperty(text, key, type, next), focus);
  values.forEach((value, index) => {
    const shown = type === 'tags' ? value.replace(/^#/, '') : value;
    const chip = el(doc, 'span', `property-chip${type === 'tags' ? ' property-tag' : ''}`, { role: 'listitem' });
    chip.append(el(doc, 'span', 'property-chip-text', { text: shown }));
    if (!readOnly) {
      const remove = el(doc, 'button', 'property-chip-remove', {
        type: 'button', text: '×', 'aria-label': format('propertiesRemoveItem', { value: shown }),
        'data-focus': `chip:${key}:${index}`,
      });
      remove.addEventListener('click', () => {
        const next = values.filter((_, i) => i !== index);
        write(next, next.length ? `chip:${key}:${Math.min(index, next.length - 1)}` : `chip-input:${key}`);
      });
      chip.append(remove);
    }
    chips.append(chip);
  });
  wrap.append(chips);
  if (readOnly) return wrap;

  const input = el(doc, 'input', 'property-chip-input', {
    type: 'text', placeholder: t('propertiesAddItem'), 'aria-label': `${label} — ${t('propertiesAddItem')}`,
    'data-focus': `chip-input:${key}`,
  });
  input.defaultValue = '';
  if (type === 'tags' && getTags) {
    const id = `properties-tags-${++datalistId}`;
    const datalist = el(doc, 'datalist', '', { id });
    input.setAttribute('list', id);
    void Promise.resolve(getTags()).then((tags) => {
      for (const tag of tags || []) datalist.append(el(doc, 'option', '', { value: tag }));
    }).catch(() => {});
    wrap.append(datalist);
  }
  const add = (viaKeyboard) => {
    const parts = type === 'tags' ? input.value.split(/[,\s]+/) : [input.value];
    const extra = normalizeListValues(type, parts).filter((v) => !values.includes(v));
    if (!extra.length) { input.value = ''; return; }
    if (write([...values, ...extra], viaKeyboard ? `chip-input:${key}` : null)) input.value = '';
  };
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || (event.key === ',' && type === 'tags')) {
      event.preventDefault();
      add(true);
    } else if (event.key === 'Backspace' && !input.value && values.length) {
      event.preventDefault();
      write(values.slice(0, -1), `chip-input:${key}`);
    } else if (event.key === 'Escape' && input.value) {
      event.preventDefault();
      input.value = '';
    }
  });
  input.addEventListener('change', () => add(false));
  wrap.append(input);
  return wrap;
}

function buildAdd(container, doc, commit, draft) {
  const wrap = el(doc, 'div', 'properties-add');
  if (!openForms.has(container)) {
    const button = el(doc, 'button', 'properties-add-btn', { type: 'button', 'data-focus': 'add', text: `+ ${t('propertiesAdd')}` });
    button.addEventListener('click', () => openAddProperty(container));
    wrap.append(button);
    return wrap;
  }
  const form = el(doc, 'form', 'properties-add-form', { 'aria-label': t('propertiesAdd') });
  const keyInput = el(doc, 'input', 'property-key', {
    type: 'text', placeholder: t('propertiesKeyLabel'), 'aria-label': t('propertiesKeyLabel'),
    'data-focus': 'add-key', value: draft?.key ?? '',
  });
  const select = el(doc, 'select', 'property-type-select', { 'aria-label': t('propertiesTypeLabel'), 'data-focus': 'add-type' });
  for (const type of PROPERTY_TYPES) select.append(el(doc, 'option', '', { value: type, text: t(TYPE_LABELS[type]) }));
  select.value = draft?.type ?? 'text';
  const submit = el(doc, 'button', 'btn btn-primary', { type: 'submit', text: t('propertiesConfirmAdd'), 'data-focus': 'add-submit' });
  const cancel = el(doc, 'button', 'btn', { type: 'button', text: t('propertiesCancel'), 'data-focus': 'add-cancel' });
  const close = () => {
    openForms.delete(container);
    setPendingFocus('add');
    renderProperties(container, lastOptions.get(container));
  };
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const key = keyInput.value.trim();
    const type = select.value;
    const focus = type === 'list' || type === 'tags' ? `chip-input:${key}` : `value:${key}`;
    openForms.delete(container);
    if (!commit((text) => addProperty(text, key, type), focus)) {
      openForms.add(container);
      keyInput.focus();
    }
  });
  cancel.addEventListener('click', close);
  form.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
  });
  form.append(keyInput, select, submit, cancel);
  wrap.append(form);
  return wrap;
}
