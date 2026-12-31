import nspell from 'nspell';
import frAff from '../../../node_modules/dictionary-fr/index.aff?url&no-inline';
import frDic from '../../../node_modules/dictionary-fr/index.dic?url&no-inline';
import enAff from '../../../node_modules/dictionary-en/index.aff?url&no-inline';
import enDic from '../../../node_modules/dictionary-en/index.dic?url&no-inline';
import { checkVisibleParagraphs, suggestionsFor } from './check.js';

// Exact npm data files, emitted separately by Vite (never a CDN or data URL).
const assets = { fr: [frAff, frDic], en: [enAff, enDic] };
const loaded = new Map();

async function loadAsset(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('Dictionnaire local indisponible');
  return response.text();
}

function getDictionary(language) {
  if (!loaded.has(language)) {
    loaded.set(language, Promise.all(assets[language].map(loadAsset)).then(([aff, dic]) => {
      const dictionary = nspell(aff, dic);
      return { language, correct: (word) => dictionary.correct(word), suggest: (word) => dictionary.suggest(word) };
    }));
  }
  return loaded.get(language);
}

self.onmessage = async ({ data }) => {
  if (data.type === 'suggest') {
    const { suggestId, word, languages } = data;
    try {
      const dictionaries = await Promise.all(languages.map(getDictionary));
      self.postMessage({ suggestId, suggestions: suggestionsFor(word.normalize('NFC').replaceAll('’', "'"), dictionaries) });
    } catch {
      self.postMessage({ suggestId, suggestions: null });
    }
    return;
  }
  const { id, paragraphs, languages } = data;
  try {
    const dictionaries = await Promise.all(languages.map(getDictionary));
    const result = checkVisibleParagraphs(paragraphs, dictionaries);
    self.postMessage({ id, marks: result.flatMap(({ marks }) => marks) });
  } catch {
    // No note text, position or dictionary response in the failure message.
    self.postMessage({ id, marks: null });
  }
};
