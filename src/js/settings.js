// Dialogue Paramètres : Général (fichiers sidecar), Modules, Nouveautés
// (whatsNew.js) et À propos. Tout le texte est inséré via textContent.

import { getLanguage, t } from './i18n.js';
import { WHATS_NEW } from './whatsNew.js';

export const SETTINGS_TABS = ['general', 'modules', 'whats-new', 'about'];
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

export function initSettings({
  dialog, closeButton, tabs, panels, sidecarToggle, whatsNew, about,
  isSidecarShown, onSidecarChange, getRuntimeInfo, openExternal,
  moduleToggles = [], isModuleEnabled, onModuleChange,
  themeSelect, themeStatus, getTheme, onThemeChange,
}) {
  const availableTabs = SETTINGS_TABS.filter((tab) => tabs.some((button) => button.dataset.settingsTab === tab));
  const defaultTab = availableTabs[0] ?? 'general';
  const toggles = isModuleEnabled && onModuleChange ? [...moduleToggles] : [];
  let selected = defaultTab;

  function select(tab) {
    selected = availableTabs.includes(tab) ? tab : defaultTab;
    for (const button of tabs) {
      const active = button.dataset.settingsTab === selected;
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
      button.classList.toggle('active', active);
    }
    for (const panel of panels) panel.hidden = panel.dataset.settingsPanel !== selected;
  }

  async function renderAbout() {
    const build = getBuildInfo();
    about.version.textContent = build.version || '—';
    about.buildDate.textContent = build.buildDate || '—';
    about.runtimeLabel.hidden = about.runtimeVersion.hidden = true;
    try {
      const runtime = String((await getRuntimeInfo?.())?.version ?? '').replace(/^v/, '');
      if (runtime && runtime !== build.version && dialog.open) {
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

  for (const button of tabs) button.addEventListener('click', () => select(button.dataset.settingsTab));
  tabs[0]?.parentElement?.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    if (!availableTabs.length) return;
    const index = availableTabs.indexOf(selected);
    const direction = event.key === 'ArrowRight' ? 1 : -1;
    const next = availableTabs[(index + direction + availableTabs.length) % availableTabs.length];
    select(next);
    tabs.find((button) => button.dataset.settingsTab === next)?.focus();
    event.preventDefault();
  });
  closeButton.addEventListener('click', () => dialog.close());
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
  about.link.addEventListener('click', (event) => {
    if (!openExternal) return;
    event.preventDefault();
    void openExternal(REPOSITORY_URL);
  });

  return {
    refresh,
    open(tab = 'general') {
      refresh();
      select(tab);
      void renderAbout();
      if (!dialog.open) dialog.showModal();
      tabs.find((button) => button.dataset.settingsTab === selected)?.focus();
    },
  };
}
