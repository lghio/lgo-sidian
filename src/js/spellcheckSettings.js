export const SPELLCHECK_LANGUAGES = Object.freeze(['fr', 'en']);
const STORAGE_KEY = 'spellcheckLanguages.v1';

function isLanguageList(value) {
  return Array.isArray(value) && value.every((id) => SPELLCHECK_LANGUAGES.includes(id));
}

export function normalizeSpellcheckLanguages(value) {
  return isLanguageList(value)
    ? SPELLCHECK_LANGUAGES.filter((id) => value.includes(id))
    : [...SPELLCHECK_LANGUAGES];
}

/** Local to this browser/WebView; never tied to locale, account or vault. */
export function createSpellcheckSettings(storage) {
  let languages = normalizeSpellcheckLanguages();
  try {
    if (storage === undefined) storage = globalThis.localStorage;
    const raw = storage?.getItem(STORAGE_KEY);
    if (typeof raw === 'string') languages = normalizeSpellcheckLanguages(JSON.parse(raw));
  } catch {
    // Missing storage or malformed settings: use the defaults.
  }
  return {
    getLanguages: () => [...languages],
    setLanguages(value) {
      if (!isLanguageList(value)) return { changed: false, persisted: null };
      const next = normalizeSpellcheckLanguages(value);
      if (next.join() === languages.join()) return { changed: false, persisted: null };
      languages = next;
      try {
        if (storage) {
          storage.setItem(STORAGE_KEY, JSON.stringify(languages));
          return { changed: true, persisted: true };
        }
      } catch {
        // The preference still applies in memory.
      }
      return { changed: true, persisted: false };
    },
  };
}
