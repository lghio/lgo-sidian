import { getLanguage, t } from './i18n.js';

export const DEFAULT_SIDEBAR_WIDTH = 260;
export const MIN_SIDEBAR_WIDTH = 160;
export const MAX_SIDEBAR_WIDTH = 480;
export const MIN_MAIN_WIDTH = 320;
export const SIDEBAR_SPLITTER_WIDTH = 16;
export const MOBILE_SIDEBAR_WIDTH = 150;
export const MOBILE_BREAKPOINT = 700;
export const SIDEBAR_STORAGE_KEY = 'sidebarWidth';

export function renderMarkdownNoteCount(element, { rootPath, view, notes }) {
  element.hidden = !rootPath || view !== 'files';
  if (element.hidden) return;

  const count = notes.length;
  const singular = count === 1 || (count === 0 && getLanguage() === 'fr');
  element.textContent = t(singular ? 'markdownNoteCountSingle' : 'markdownNoteCountPlural')
    .replace('{count}', String(count));
}

/** Retourne un entier borné, ou null pour toute valeur invalide. */
export function validateSidebarWidth(value) {
  let width;
  if (typeof value === 'number') {
    width = value;
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    width = Number(value.trim());
  } else {
    return null;
  }
  return Number.isSafeInteger(width) && width >= MIN_SIDEBAR_WIDTH && width <= MAX_SIDEBAR_WIDTH
    ? width
    : null;
}

/** Maximum effectif qui réserve 320 px à main lorsque le workspace le permet. */
export function sidebarMaximumWidth(workspaceWidth) {
  if (typeof workspaceWidth !== 'number' || !Number.isFinite(workspaceWidth) || workspaceWidth <= 0) {
    return MAX_SIDEBAR_WIDTH;
  }
  const available = Math.floor(workspaceWidth - MIN_MAIN_WIDTH - SIDEBAR_SPLITTER_WIDTH);
  return Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, available));
}

/** Clamp une valeur candidate sans modifier la préférence désirée conservée par le contrôleur. */
export function clampSidebarWidth(value, workspaceWidth = Number.POSITIVE_INFINITY) {
  let numeric = null;
  if (typeof value === 'number') numeric = value;
  else if (typeof value === 'string' && value.trim()) numeric = Number(value);
  const desired = Number.isFinite(numeric) ? Math.trunc(numeric) : DEFAULT_SIDEBAR_WIDTH;
  const globallyClamped = Math.max(MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, desired));
  return Math.min(globallyClamped, sidebarMaximumWidth(workspaceWidth));
}

/**
 * Contrôleur DOM injecté depuis main.js afin que les fonctions pures ci-dessus restent
 * testables sous Node sans DOM ni import Tauri.
 */
export function initSidebar({
  loadPreferences,
  savePreferences,
  onRefresh,
  onPersistenceError,
} = {}) {
  const sidebar = document.querySelector('aside.sidebar');
  const main = document.querySelector('main.main');
  const workspace = document.querySelector('.workspace');
  const splitter = document.getElementById('sidebarSplitter');
  if (!sidebar || !main || !workspace || !splitter) return null;

  const media = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT}px)`);
  let desiredWidth = DEFAULT_SIDEBAR_WIDTH;
  let actualWidth = desiredWidth;
  let revision = 0;
  let drag = null;
  let keyboardSaveTimer = null;
  let refreshFrame = null;
  let remoteEnabled = true;
  let saveQueue = Promise.resolve();

  try {
    desiredWidth = validateSidebarWidth(localStorage.getItem(SIDEBAR_STORAGE_KEY)) ?? DEFAULT_SIDEBAR_WIDTH;
  } catch {
    // Stockage indisponible : défaut non bloquant.
  }
  actualWidth = desiredWidth;

  function writeCache(value) {
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, String(value));
    } catch {
      // Le cache est un secours ; la persistance distante reste utilisable.
    }
  }

  function scheduleRefresh() {
    if (refreshFrame !== null) cancelAnimationFrame(refreshFrame);
    refreshFrame = requestAnimationFrame(() => {
      refreshFrame = null;
      onRefresh?.();
    });
  }

  function applyWidth() {
    if (media.matches) {
      sidebar.style.removeProperty('width');
      splitter.hidden = true;
      splitter.tabIndex = -1;
      splitter.setAttribute('aria-disabled', 'true');
      splitter.setAttribute('aria-valuemin', '0');
      splitter.setAttribute('aria-valuemax', String(MOBILE_SIDEBAR_WIDTH));
      splitter.setAttribute('aria-valuenow', String(MOBILE_SIDEBAR_WIDTH));
      scheduleRefresh();
      return;
    }

    splitter.hidden = false;
    splitter.tabIndex = 0;
    splitter.removeAttribute('aria-disabled');
    actualWidth = clampSidebarWidth(desiredWidth, workspace.clientWidth);
    sidebar.style.width = `${actualWidth}px`;
    splitter.setAttribute('aria-valuemin', String(MIN_SIDEBAR_WIDTH));
    splitter.setAttribute('aria-valuemax', String(sidebarMaximumWidth(workspace.clientWidth)));
    splitter.setAttribute('aria-valuenow', String(actualWidth));
    scheduleRefresh();
  }

  /** Change la préférence utilisateur, jamais lors d'un simple clamp de resize. */
  function setDesiredWidth(value) {
    const next = clampSidebarWidth(value);
    if (next === desiredWidth) return false;
    desiredWidth = next;
    revision += 1;
    applyWidth();
    return true;
  }

  function isIdentityRequired(error) {
    return error?.status === 403 && error?.message === 'identity_required';
  }

  function persist() {
    const value = desiredWidth;
    writeCache(value);
    if (!remoteEnabled || typeof savePreferences !== 'function') return;
    // File d'attente : deux commits rapprochés ne peuvent pas arriver dans le désordre.
    saveQueue = saveQueue.then(async () => {
      if (!remoteEnabled) return;
      try {
        await savePreferences(value);
      } catch (error) {
        if (isIdentityRequired(error)) remoteEnabled = false;
        else onPersistenceError?.();
      }
    });
  }

  function flushKeyboardSave() {
    if (keyboardSaveTimer === null) return;
    clearTimeout(keyboardSaveTimer);
    keyboardSaveTimer = null;
    persist();
  }

  function scheduleKeyboardSave() {
    clearTimeout(keyboardSaveTimer);
    keyboardSaveTimer = setTimeout(() => {
      keyboardSaveTimer = null;
      persist();
    }, 200);
  }

  function resetWidth() {
    flushKeyboardSave();
    if (setDesiredWidth(DEFAULT_SIDEBAR_WIDTH)) persist();
  }

  function finishDrag(event) {
    if (!drag || (event && event.pointerId !== drag.pointerId)) return;
    const moved = drag.moved;
    const pointerId = drag.pointerId;
    drag = null;
    splitter.classList.remove('is-dragging');
    document.body.classList.remove('sidebar-resizing');
    if (splitter.hasPointerCapture?.(pointerId)) splitter.releasePointerCapture(pointerId);
    if (moved) persist();
  }

  splitter.addEventListener('pointerdown', (event) => {
    if (media.matches || event.button !== 0 || event.isPrimary === false) return;
    flushKeyboardSave();
    drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: actualWidth,
      moved: false,
    };
    splitter.setPointerCapture(event.pointerId);
    splitter.classList.add('is-dragging');
    document.body.classList.add('sidebar-resizing');
    splitter.focus({ preventScroll: true });
    event.preventDefault();
  });

  splitter.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    const candidate = drag.startWidth + event.clientX - drag.startX;
    if (setDesiredWidth(candidate)) drag.moved = true;
    event.preventDefault();
  });
  splitter.addEventListener('pointerup', finishDrag);
  splitter.addEventListener('pointercancel', finishDrag);
  splitter.addEventListener('dblclick', (event) => {
    event.preventDefault();
    resetWidth();
  });

  splitter.addEventListener('keydown', (event) => {
    if (media.matches || event.ctrlKey || event.metaKey || event.altKey) return;
    const step = event.shiftKey ? 64 : 16;
    let next = null;
    if (event.key === 'ArrowLeft') next = actualWidth - step;
    else if (event.key === 'ArrowRight') next = actualWidth + step;
    else if (event.key === 'Home') next = MIN_SIDEBAR_WIDTH;
    else if (event.key === 'End') next = sidebarMaximumWidth(workspace.clientWidth);
    else if (event.key === 'Enter') {
      event.preventDefault();
      resetWidth();
      return;
    } else return;

    event.preventDefault();
    if (setDesiredWidth(next)) scheduleKeyboardSave();
  });

  function handleResize() {
    if (media.matches && drag) finishDrag();
    // Aucun setDesiredWidth ici : un clamp temporaire ne détruit pas la préférence.
    applyWidth();
  }
  window.addEventListener('resize', handleResize);
  media.addEventListener?.('change', handleResize);

  applyWidth();

  // Au démarrage, une réponse distante valide fait foi et alimente le cache. En cas
  // d'erreur, on conserve uniquement le cache : surtout aucun PUT automatique.
  const loadRevision = revision;
  (async () => {
    if (typeof loadPreferences !== 'function') return;
    try {
      const preferences = await loadPreferences();
      const remoteWidth = validateSidebarWidth(preferences?.sidebarWidth);
      if (remoteWidth === null || revision !== loadRevision) return;
      desiredWidth = remoteWidth;
      writeCache(remoteWidth);
      applyWidth();
    } catch (error) {
      if (isIdentityRequired(error)) remoteEnabled = false;
      // Repli cache silencieux et non bloquant, sans écriture distante automatique.
    }
  })();

  return {
    reset: resetWidth,
    getDesiredWidth: () => desiredWidth,
    getActualWidth: () => (media.matches ? MOBILE_SIDEBAR_WIDTH : actualWidth),
  };
}
