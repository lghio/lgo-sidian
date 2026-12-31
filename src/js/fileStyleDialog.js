// Sélecteur d'icône et de couleur (fichiers, dossiers et règles automatiques),
// plus l'éditeur de règles des Paramètres. Tout le DOM est construit sans HTML injecté.
import {
  EMOJI_CHOICES, FILE_COLORS, cssColor, fileIconNode, loadLucide, lucideSvg, normalizeFileStyles, searchLucide,
} from './fileStyles.js';

const colorKey = (color) => `color${color[0].toUpperCase()}${color.slice(1)}`;

/**
 * `open({ title, target, style })` → Promise<{ icon, color } | null> (null = annulé).
 */
export function createFileStylePicker(dialog, { t }) {
  const $ = (id) => dialog.querySelector(`#${id}`);
  const grid = $('fileStyleGrid');
  const search = $('fileStyleSearch');
  const status = $('fileStyleStatus');
  const preview = $('fileStylePreview');
  const swatches = $('fileStyleSwatches');
  const custom = $('fileStyleCustomColor');
  const tabs = [...dialog.querySelectorAll('[data-style-tab]')];
  let current = { icon: '', color: '' };
  let tab = 'lucide';
  let resolve = null;
  let renderToken = 0;

  const finish = (value) => {
    const done = resolve;
    resolve = null;
    if (dialog.open) dialog.close();
    done?.(value);
  };

  function renderPreview() {
    preview.replaceChildren();
    preview.style.color = cssColor(current.color);
    const icon = fileIconNode(current.icon, renderPreview);
    if (icon) preview.append(icon);
    const label = document.createElement('span');
    label.textContent = $('fileStyleTarget').textContent || 'Aa';
    preview.append(label);
    for (const button of swatches.querySelectorAll('[data-color]')) {
      button.setAttribute('aria-pressed', String(button.dataset.color === current.color));
    }
    const isCustom = Boolean(current.color) && !FILE_COLORS.includes(current.color);
    custom.closest('label')?.classList.toggle('is-active', isCustom);
    if (isCustom) custom.value = current.color;
  }

  function iconButton(value, label, content) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'file-style-choice';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(current.icon === value));
    button.append(content);
    button.addEventListener('click', () => {
      current = { ...current, icon: value };
      for (const other of grid.querySelectorAll('.file-style-choice')) other.setAttribute('aria-pressed', String(other === button));
      renderPreview();
    });
    return button;
  }

  async function renderGrid() {
    const token = ++renderToken;
    search.hidden = tab !== 'lucide';
    for (const button of tabs) button.setAttribute('aria-selected', String(button.dataset.styleTab === tab));
    const none = document.createElement('span');
    none.textContent = '∅';
    const items = [iconButton('', t('fileStyleNoIcon'), none)];
    status.textContent = '';
    if (tab === 'emoji') {
      for (const emoji of EMOJI_CHOICES) {
        const span = document.createElement('span');
        span.textContent = emoji;
        items.push(iconButton(`emoji:${emoji}`, emoji, span));
      }
      grid.replaceChildren(...items);
      return;
    }
    status.textContent = t('fileStyleLoading');
    let lib;
    try {
      lib = await loadLucide();
    } catch {
      if (token === renderToken) status.textContent = t('fileStyleLoadError');
      return;
    }
    if (token !== renderToken) return;
    const limit = 240;
    const names = searchLucide(search.value, lib, limit + 1);
    for (const name of names.slice(0, limit)) {
      const svg = lucideSvg(name, lib.nodes);
      if (svg) items.push(iconButton(`lucide:${name}`, name, svg));
    }
    grid.replaceChildren(...items);
    status.textContent = !names.length ? t('fileStyleNoResult') : names.length > limit ? t('fileStyleMore') : '';
    renderPreview();
  }

  const none = document.createElement('button');
  none.type = 'button';
  none.className = 'file-style-swatch is-none';
  none.dataset.color = '';
  none.title = t('fileStyleNoColor');
  none.setAttribute('aria-label', t('fileStyleNoColor'));
  swatches.replaceChildren(none, ...FILE_COLORS.map((color) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'file-style-swatch';
    button.dataset.color = color;
    button.style.setProperty('--swatch', cssColor(color));
    button.dataset.i18nTitle = colorKey(color);
    button.dataset.i18nAriaLabel = colorKey(color);
    button.title = t(colorKey(color));
    button.setAttribute('aria-label', t(colorKey(color)));
    return button;
  }));
  swatches.addEventListener('click', (event) => {
    const button = event.target.closest('[data-color]');
    if (!button) return;
    current = { ...current, color: button.dataset.color };
    renderPreview();
  });
  custom.addEventListener('input', () => {
    current = { ...current, color: custom.value.toLowerCase() };
    renderPreview();
  });
  let searchTimer = 0;
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => void renderGrid(), 120);
  });
  for (const button of tabs) {
    button.addEventListener('click', () => {
      tab = button.dataset.styleTab;
      void renderGrid();
    });
  }
  $('fileStyleReset').addEventListener('click', () => {
    current = { icon: '', color: '' };
    void renderGrid();
    renderPreview();
  });
  $('fileStyleCancel').addEventListener('click', () => finish(null));
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    finish(null);
  });
  dialog.addEventListener('close', () => finish(null));
  dialog.querySelector('form').addEventListener('submit', (event) => {
    event.preventDefault();
    finish({ ...current });
  });

  return {
    open({ title, target, style }) {
      if (resolve) return Promise.resolve(null);
      current = { icon: style?.icon ?? '', color: style?.color ?? '' };
      tab = current.icon.startsWith('emoji:') ? 'emoji' : 'lucide';
      search.value = current.icon.startsWith('lucide:') ? current.icon.slice(7) : '';
      $('fileStyleTitle').textContent = title;
      $('fileStyleTarget').textContent = target;
      return new Promise((done) => {
        resolve = done;
        dialog.showModal();
        renderPreview();
        void renderGrid();
        (tab === 'lucide' ? search : grid.querySelector('[aria-pressed="true"]') ?? grid)?.focus?.();
      });
    },
  };
}

let ruleSeq = 0;
const newRuleId = () => `r${Date.now().toString(36)}${(ruleSeq++).toString(36)}`;

/**
 * Éditeur des réglages globaux (niveaux, héritage, règles) du panneau Paramètres.
 * `getStyles()` renvoie les réglages courants ; `save(next)` les persiste.
 */
export function initFileStyleSettings(root, { t, picker, getStyles, save }) {
  const level = root.querySelector('#fileStyleLevelColors');
  const inherit = root.querySelector('#fileStyleInherit');
  const list = root.querySelector('#fileStyleRuleList');
  const status = root.querySelector('#fileStyleSettingsStatus');
  // Règles en cours d'édition sans style : gardées localement, jamais envoyées.
  let drafts = [];

  const commit = async (next) => {
    status.textContent = '';
    try {
      await save(next);
    } catch (error) {
      status.textContent = `${t('fileStyleSaveError')} ${error?.message ?? error}`;
    }
    render();
  };

  const complete = (rule) => Boolean(rule.pattern?.trim() && (rule.icon || rule.color));
  const allRules = () => [...normalizeFileStyles(getStyles()).rules, ...drafts];
  const persistRules = (rules) => {
    drafts = rules.filter((rule) => !complete(rule));
    void commit({ ...normalizeFileStyles(getStyles()), rules: rules.filter(complete) });
  };

  function select(options, value, labelKey, onChange) {
    const el = document.createElement('select');
    el.setAttribute('aria-label', t(labelKey));
    for (const [optionValue, key] of options) {
      const option = document.createElement('option');
      option.value = optionValue;
      option.textContent = t(key);
      el.append(option);
    }
    el.value = value;
    el.addEventListener('change', () => onChange(el.value));
    return el;
  }

  function renderRule(rule, index, rules) {
    const update = (patch) => {
      const next = rules.map((item, i) => (i === index ? { ...item, ...patch } : item));
      persistRules(next);
    };
    const row = document.createElement('li');
    row.className = 'file-style-rule';
    const kind = select(
      [['name', 'fileStyleRuleKindName'], ['path', 'fileStyleRuleKindPath'], ['extension', 'fileStyleRuleKindExtension'],
        ['tag', 'fileStyleRuleKindTag'], ['property', 'fileStyleRuleKindProperty']],
      rule.kind, 'fileStyleRuleKind', (kindValue) => update({ kind: kindValue }),
    );
    const pattern = document.createElement('input');
    pattern.type = 'text';
    pattern.maxLength = 200;
    pattern.spellcheck = false;
    pattern.value = rule.pattern ?? '';
    pattern.placeholder = {
      extension: 'pdf, png', path: 'Archives/*', tag: 'projet, #idee', property: 'status=done',
    }[rule.kind] ?? '*.excalidraw.md';
    pattern.setAttribute('aria-label', t('fileStyleRulePattern'));
    pattern.addEventListener('change', () => update({ pattern: pattern.value.trim() }));
    const target = select(
      [['any', 'fileStyleRuleTargetAny'], ['file', 'fileStyleRuleTargetFile'], ['folder', 'fileStyleRuleTargetFolder']],
      rule.target ?? 'any', 'fileStyleRuleTarget', (targetValue) => update({ target: targetValue }),
    );
    const styleBtn = document.createElement('button');
    styleBtn.type = 'button';
    styleBtn.className = 'btn file-style-rule-style';
    styleBtn.title = t('fileStyleRuleStyle');
    styleBtn.setAttribute('aria-label', t('fileStyleRuleStyle'));
    const icon = fileIconNode(rule.icon, render);
    if (icon) styleBtn.append(icon);
    const sample = document.createElement('span');
    sample.textContent = 'Aa';
    styleBtn.append(sample);
    styleBtn.style.color = cssColor(rule.color);
    styleBtn.addEventListener('click', async () => {
      const style = await picker.open({ title: t('fileStyleRuleTitle'), target: rule.pattern || '', style: rule });
      if (style) update({ icon: style.icon || undefined, color: style.color || undefined });
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn btn-icon';
    remove.textContent = '×';
    remove.title = t('fileStyleRuleDelete');
    remove.setAttribute('aria-label', t('fileStyleRuleDelete'));
    remove.addEventListener('click', () => persistRules(rules.filter((_, i) => i !== index)));
    row.append(kind, pattern, target, styleBtn, remove);
    if (!complete(rule)) {
      const hint = document.createElement('p');
      hint.className = 'hint';
      hint.textContent = t('fileStyleRuleEmpty');
      row.append(hint);
    }
    return row;
  }

  function render() {
    const styles = normalizeFileStyles(getStyles());
    level.checked = styles.folderLevelColors;
    inherit.checked = styles.inheritColors;
    const rules = allRules();
    list.replaceChildren(...rules.map((rule, index) => renderRule(rule, index, rules)));
  }

  level.addEventListener('change', () => void commit({ ...normalizeFileStyles(getStyles()), folderLevelColors: level.checked }));
  inherit.addEventListener('change', () => void commit({ ...normalizeFileStyles(getStyles()), inheritColors: inherit.checked }));
  root.querySelector('#fileStyleAddRule').addEventListener('click', () => {
    drafts = [...drafts, { id: newRuleId(), kind: 'name', pattern: '', target: 'any' }];
    render();
    list.querySelector('li:last-child input')?.focus();
  });

  return {
    render,
    reset() {
      drafts = [];
      status.textContent = '';
      render();
    },
  };
}
