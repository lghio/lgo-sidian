/**
 * Statut OCR (Paramètres › Général), en lecture seule sur desktop comme sur le web :
 * moteur ONNX, système (Windows.Media.Ocr) ou aucun moteur, langues, taille maximale par
 * fichier (variable d'environnement LGO_SIDIAN_OCR_MAX_FILE_MB, défaut 25 Mo).
 */

const ENGINE_KEYS = {
  onnx: 'ocrEngineOnnx',
  windows: 'ocrEngineWindows',
  none: 'ocrEngineNone',
};

const REASON_KEYS = {
  ocr_unsupported_platform: 'ocrReasonUnsupportedPlatform',
  ocr_engine_unavailable: 'ocrReasonEngineUnavailable',
  ocr_models_missing: 'ocrReasonModelsMissing',
  ocr_models_invalid: 'ocrReasonModelsInvalid',
  ocr_runtime_missing: 'ocrReasonRuntimeMissing',
};

/** Texte de statut (texte brut, jamais du HTML). */
export function describeOcrStatus(status, t) {
  if (!status) return t('ocrStatusUnavailable');
  const engine = ENGINE_KEYS[status.engine] ? status.engine : 'none';
  const parts = [t(ENGINE_KEYS[engine])];
  if (engine !== 'none' && status.languages?.length) parts[0] += ` (${status.languages.join('+')})`;
  if (status.reason && REASON_KEYS[status.reason]) parts.push(t(REASON_KEYS[status.reason]));
  if (Number.isInteger(status.maxFileMb)) parts.push(`${t('ocrMaxFileSummary')} ${status.maxFileMb}`);
  return parts.join(' · ');
}

export function initOcrSettings({ getOcrStatus, t, documentRef = document } = {}) {
  const engine = documentRef.getElementById('ocrSettingsEngine');
  if (!engine) return null;
  let generation = 0;

  async function refresh() {
    if (typeof getOcrStatus !== 'function') return;
    const current = ++generation;
    engine.textContent = t('ocrStatusLoading');
    let value;
    try {
      value = await getOcrStatus();
    } catch {
      value = undefined;
    }
    if (current === generation) engine.textContent = describeOcrStatus(value, t);
  }

  documentRef.getElementById('settingsBtn')?.addEventListener('click', () => { void refresh(); });
  return { refresh };
}
