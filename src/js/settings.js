// Onglet Paramètres (menu de rubriques à gauche) et contenus des onglets
// Nouveautés (whatsNew.js) et À propos. Tout le texte est inséré via textContent.

import { getLanguage, t } from './i18n.js';
import { WHATS_NEW } from './whatsNew.js';

export const SETTINGS_SECTIONS = ['appearance', 'files', 'spellcheck', 'attachments', 'drawings', 'search', 'modules', 'server-connection'];
const PREVIOUS = new Set(['ArrowUp', 'ArrowLeft']);
const NEXT = new Set(['ArrowDown', 'ArrowRight']);
export const REPOSITORY_URL = 'https://github.com/lghio/lgo-sidian';

/** Version et date de build injectées par Vite (`define`) ; absentes sous Node. */
export function getBuildInfo() {
  return {
    version: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '',
    buildDate: typeof __BUILD_DATE__ !== 'undefined' ? __BUILD_DATE__ : '',
  };
}

/** Rend les notes de version dans la langue donnée (une liste par version). */
export function renderWhatsNew(container, entries = WHATS_NEW, language = getLanguage(), doc = document) {
  const key = language === 'en' ? 'en' : 'fr';
  container.replaceChildren();
  for (const entry of entries) {
    const section = doc.createElement('section');
    section.className = 'whats-new-entry';
    const heading = doc.createElement('h3');
    heading.textContent = entry.version === 'unreleased' ? t('whatsNewUpcoming') : `v${entry.version}`;
    if (entry.date) {
      const date = doc.createElement('span');
      date.className = 'whats-new-date';
      date.textContent = entry.date;
      heading.appendChild(date);
    }
    const list = doc.createElement('ul');
    for (const item of entry.items) {
      const line = doc.createElement('li');
      line.textContent = item[key];
      list.appendChild(line);
    }
    section.append(heading, list);
    container.appendChild(section);
  }
}

/** Minuscules sans accents ni espaces multiples, pour une recherche tolérante. */
export function normalizeSearch(text) {
  return String(text ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Filtre les paramètres : `sections` = [{ id, label, items: [texte…] }].
 * Tous les mots doivent figurer dans le libellé de rubrique ou dans l'élément ;
 * une rubrique dont le nom correspond garde tous ses éléments.
 * Retourne Map<id, index des éléments retenus> (rubriques sans résultat absentes).
 */
export function matchSettings(query, sections) {
  const words = normalizeSearch(query).split(' ').filter(Boolean);
  const result = new Map();
  if (!words.length) return result;
  for (const { id, label, items } of sections) {
    const title = normalizeSearch(label);
    const kept = [];
    items.forEach((item, index) => {
      const text = `${title} ${normalizeSearch(item)}`;
      if (words.every((word) => text.includes(word))) kept.push(index);
    });
    if (kept.length) result.set(id, kept);
  }
  return result;
}

export function initSettings({
  tabs, panels, sidecarToggle, whatsNew, about, search, searchStatus,
  isSidecarShown, onSidecarChange, getRuntimeInfo, openExternal,
  moduleToggles = [], isModuleEnabled, onModuleChange,
  themeSelect, themeStatus, getTheme, onThemeChange,
}) {
  const sections = SETTINGS_SECTIONS.filter((id) => tabs.some((button) => button.dataset.settingsTab === id));
  const defaultSection = sections[0] ?? SETTINGS_SECTIONS[0];
  const toggles = isModuleEnabled && onModuleChange ? [...moduleToggles] : [];
  let selected = defaultSection;
  let aboutToken = 0;

  function select(section) {
    selected = sections.includes(section) ? section : defaultSection;
    for (const button of tabs) {
      const active = button.dataset.settingsTab === selected;
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
      button.classList.toggle('active', active);
    }
    for (const panel of panels) panel.hidden = panel.dataset.settingsPanel !== selected;
  }

  const searchItems = (panel) => [...panel.children].filter((child) => !child.classList.contains('settings-section-title'));

  /** Affiche toutes les rubriques correspondantes, ou restaure la rubrique sélectionnée. */
  function applySearch() {
    const query = search?.value ?? '';
    const layout = tabs[0]?.closest('.settings-layout');
    for (const panel of panels) for (const item of searchItems(panel)) item.classList.remove('settings-search-miss');
    for (const button of tabs) button.classList.remove('settings-search-empty');
    if (!normalizeSearch(query)) {
      layout?.classList.remove('settings-searching');
      if (searchStatus) searchStatus.textContent = '';
      select(selected);
      return;
    }
    const label = (id) => tabs.find((button) => button.dataset.settingsTab === id)?.textContent ?? '';
    const matches = matchSettings(query, panels.map((panel) => ({
      id: panel.dataset.settingsPanel,
      label: label(panel.dataset.settingsPanel),
      items: searchItems(panel).map((item) => item.textContent),
    })));
    layout?.classList.add('settings-searching');
    let count = 0;
    for (const panel of panels) {
      const kept = matches.get(panel.dataset.settingsPanel);
      panel.hidden = !kept;
      searchItems(panel).forEach((item, index) => item.classList.toggle('settings-search-miss', !kept?.includes(index)));
      count += kept?.length ?? 0;
    }
    for (const button of tabs) button.classList.toggle('settings-search-empty', !matches.has(button.dataset.settingsTab));
    if (searchStatus) {
      searchStatus.textContent = count ? t('settingsSearchResults').replace('{n}', String(count)) : t('settingsSearchNone');
    }
  }

  function clearSearch() {
    if (!search?.value) return;
    search.value = '';
    applySearch();
  }

  if (search) {
    search.addEventListener('input', applySearch);
    search.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !search.value) return;
      clearSearch();
      event.preventDefault();
      event.stopPropagation();
    });
  }

  async function renderAbout() {
    const token = ++aboutToken;
    const build = getBuildInfo();
    about.version.textContent = build.version || '—';
    about.buildDate.textContent = build.buildDate || '—';
    about.runtimeLabel.hidden = about.runtimeVersion.hidden = true;
    try {
      const runtime = String((await getRuntimeInfo?.())?.version ?? '').replace(/^v/, '');
      if (runtime && runtime !== build.version && token === aboutToken) {
        about.runtimeVersion.textContent = runtime;
        about.runtimeLabel.hidden = about.runtimeVersion.hidden = false;
      }
    } catch {
      // Version d'exécution facultative (serveur indisponible, token manquant…).
    }
  }

  function refresh() {
    sidecarToggle.checked = isSidecarShown();
    for (const toggle of toggles) toggle.checked = isModuleEnabled(toggle.dataset.builtinModule);
    if (themeSelect && getTheme) themeSelect.value = getTheme();
    renderWhatsNew(whatsNew);
  }

  for (const button of tabs) {
    button.addEventListener('click', () => {
      select(button.dataset.settingsTab);
      clearSearch();
    });
  }
  // Menu vertical (colonne) ou horizontal (écran étroit) : les deux paires de flèches naviguent.
  tabs[0]?.parentElement?.addEventListener('keydown', (event) => {
    if (!sections.length) return;
    const index = sections.indexOf(selected);
    const last = sections.length - 1;
    const target = event.key === 'Home' ? 0 : event.key === 'End' ? last
      : PREVIOUS.has(event.key) ? (index ? index - 1 : last)
        : NEXT.has(event.key) ? (index < last ? index + 1 : 0) : -1;
    if (target < 0) return;
    select(sections[target]);
    clearSearch();
    tabs.find((button) => button.dataset.settingsTab === selected)?.focus();
    event.preventDefault();
  });
  sidecarToggle.addEventListener('change', () => onSidecarChange(sidecarToggle.checked));
  if (themeSelect && getTheme && onThemeChange) {
    // Application immédiate ; « change » suffit (clavier et souris).
    themeSelect.addEventListener('change', () => {
      const { persisted } = onThemeChange(themeSelect.value) ?? {};
      if (themeStatus) themeStatus.textContent = persisted === false ? t('settingsModulesNotSaved') : '';
    });
  }
  for (const toggle of toggles) {
    toggle.addEventListener('change', () => {
      const id = toggle.dataset.builtinModule;
      if (onModuleChange(id, toggle.checked) === false) toggle.checked = isModuleEnabled(id);
    });
  }
  for (const link of about.links ?? []) {
    link.addEventListener('click', (event) => {
      // Seules les pages du dépôt sont ouvertes dans le navigateur système.
      const href = link.getAttribute('href') ?? '';
      if (!openExternal || (href !== REPOSITORY_URL && !href.startsWith(`${REPOSITORY_URL}/`))) return;
      event.preventDefault();
      void openExternal(href);
    });
  }

  select(defaultSection);

  return {
    refresh,
    renderAbout,
    get section() { return selected; },
    /** Rafraîchit les valeurs ; sans rubrique, garde la dernière consultée. */
    open(section = selected) {
      refresh();
      select(section);
      clearSearch();
    },
  };
}
