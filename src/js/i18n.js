import { MESSAGES } from './messages.js';

let current = 'fr';

export function getLanguage() {
  return current;
}

export function setLanguage(lang) {
  current = lang === 'en' ? 'en' : 'fr';
  localStorage.setItem('uiLanguage', current);
  document.documentElement.lang = current;
  applyTranslations();
  return current;
}

export function t(key) {
  const entry = MESSAGES[key];
  return entry ? entry[current === 'en' ? 1 : 0] : key;
}

export function applyTranslations(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  });
  root.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.title = t(el.dataset.i18nTitle);
  });
  root.querySelectorAll('[data-i18n-label]').forEach((el) => {
    el.setAttribute('label', t(el.dataset.i18nLabel));
  });
  root.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
    el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel));
  });
}
