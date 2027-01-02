import { getLanguage, t } from './i18n.js';

export const DEFAULT_SIDEBAR_WIDTH = 260;
export const MIN_SIDEBAR_WIDTH = 160;
export const MAX_SIDEBAR_WIDTH = 480;
export const MIN_MAIN_WIDTH = 320;
export const SIDEBAR_SPLITTER_WIDTH = 16;
export const MOBILE_SIDEBAR_WIDTH = 150;
export const MOBILE_BREAKPOINT = 700;
export const SIDEBAR_STORAGE_KEY = 'sidebarWidth';
// Mobile (≤ MOBILE_BREAKPOINT) : bornes et préférence locale distinctes, jamais envoyées
// au serveur, pour ne pas écraser la largeur desktop.
export const MOBILE_MIN_SIDEBAR_WIDTH = 100;
export const MOBILE_MIN_MAIN_WIDTH = 120;
export const MOBILE_SIDEBAR_STORAGE_KEY = 'sidebarWidthMobile';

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

/** Variante mobile de validateSidebarWidth (borne basse MOBILE_MIN_SIDEBAR_WIDTH). */
export function validateMobileSidebarWidth(value) {
  let width;
  if (typeof value === 'number') {
    width = value;
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    width = Number(value.trim());
  } else {
    return null;
  }
  return Number.isSafeInteger(width) && width >= MOBILE_MIN_SIDEBAR_WIDTH && width <= MAX_SIDEBAR_WIDTH
    ? width
    : null;
}

/** Maximum mobile : réserve MOBILE_MIN_MAIN_WIDTH + splitter, jamais sous le minimum mobile. */
export function mobileSidebarMaximumWidth(workspaceWidth) {
  if (typeof workspaceWidth !== 'number' || !Number.isFinite(workspaceWidth) || workspaceWidth <= 0) {
    return MAX_SIDEBAR_WIDTH;
  }
  const available = Math.floor(workspaceWidth - MOBILE_MIN_MAIN_WIDTH - SIDEBAR_SPLITTER_WIDTH);
  return Math.max(MOBILE_MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, available));
}

/** Clamp mobile ; défaut MOBILE_SIDEBAR_WIDTH pour toute valeur invalide. */
export function clampMobileSidebarWidth(value, workspaceWidth = Number.POSITIVE_INFINITY) {
  let numeric = null;
  if (typeof value === 'number') numeric = value;
  else if (typeof value === 'string' && value.trim()) numeric = Number(value);
  const desired = Number.isFinite(numeric) ? Math.trunc(numeric) : MOBILE_SIDEBAR_WIDTH;
  const globallyClamped = Math.max(MOBILE_MIN_SIDEBAR_WIDTH, Math.min(MAX_SIDEBAR_WIDTH, desired));
  return Math.min(globallyClamped, mobileSidebarMaximumWidth(workspaceWidth));
}

/**
 * Contrôleur DOM injecté depuis main.js afin que les fonctions pures ci-dessus restent
 * testables sous Node sans DOM ni import Tauri.
 */
export function initSidebar({
  loadPreferences,
  savePreferences,
  isCurrent = () => true,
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
  let mobileDesiredWidth = MOBILE_SIDEBAR_WIDTH;
  let actualWidth = desiredWidth;
  let revision = 0;
  let drag = null;
  let keyboardSaveTimer = null;
  let refreshFrame = null;
  let remoteEnabled = true;
  let saveQueue = Promise.resolve();
  let wasMobile = media.matches;

  try {
    desiredWidth = validateSidebarWidth(localStorage.getItem(SIDEBAR_STORAGE_KEY)) ?? DEFAULT_SIDEBAR_WIDTH;
  } catch {
    // Stockage indisponible : défaut non bloquant.
  }
  try {
    mobileDesiredWidth = validateMobileSidebarWidth(localStorage.getItem(MOBILE_SIDEBAR_STORAGE_KEY))
      ?? MOBILE_SIDEBAR_WIDTH;
  } catch {
    // Stockage indisponible : défaut mobile non bloquant.
  }
  actualWidth = media.matches ? mobileDesiredWidth : desiredWidth;

  function writeCache(value, key = SIDEBAR_STORAGE_KEY) {
    try {
      localStorage.setItem(key, String(value));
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

  function minimumWidth() {
    return media.matches ? MOBILE_MIN_SIDEBAR_WIDTH : MIN_SIDEBAR_WIDTH;
  }

  function maximumWidth() {
    return media.matches
      ? mobileSidebarMaximumWidth(workspace.clientWidth)
      : sidebarMaximumWidth(workspace.clientWidth);
  }

  function applyWidth() {
    actualWidth = media.matches
      ? clampMobileSidebarWidth(mobileDesiredWidth, workspace.clientWidth)
      : clampSidebarWidth(desiredWidth, workspace.clientWidth);
    sidebar.style.width = `${actualWidth}px`;
    splitter.setAttribute('aria-valuemin', String(minimumWidth()));
    splitter.setAttribute('aria-valuemax', String(maximumWidth()));
    splitter.setAttribute('aria-valuenow', String(actualWidth));
    scheduleRefresh();
  }

  /** Change la préférence utilisateur du mode courant, jamais lors d'un simple clamp de resize. */
  function setDesiredWidth(value) {
    if (media.matches) {
      const next = clampMobileSidebarWidth(value);
      if (next === mobileDesiredWidth) return false;
      mobileDesiredWidth = next;
      applyWidth();
      return true;
    }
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

  function persist(mobile = media.matches) {
    if (!isCurrent()) return;
    if (mobile) {
      // Préférence mobile : cache local uniquement, la préférence serveur reste desktop.
      writeCache(mobileDesiredWidth, MOBILE_SIDEBAR_STORAGE_KEY);
      return;
    }
    const value = desiredWidth;
    writeCache(value);
    if (!remoteEnabled || typeof savePreferences !== 'function') return;
    // File d'attente : deux commits rapprochés ne peuvent pas arriver dans le désordre.
    saveQueue = saveQueue.then(async () => {
      if (!remoteEnabled || !isCurrent()) return;
      try {
        await savePreferences(value);
      } catch (error) {
        if (isIdentityRequired(error)) remoteEnabled = false;
        else onPersistenceError?.();
      }
    });
  }

  // Le mode (mobile/desktop) est capturé à la planification : un passage de breakpoint
  // ne peut pas écrire une largeur dans la mauvaise préférence.
  let keyboardSaveMobile = false;

  function flushKeyboardSave() {
    if (keyboardSaveTimer === null) return;
    clearTimeout(keyboardSaveTimer);
    keyboardSaveTimer = null;
    persist(keyboardSaveMobile);
  }

  function scheduleKeyboardSave() {
    clearTimeout(keyboardSaveTimer);
    keyboardSaveMobile = media.matches;
    keyboardSaveTimer = setTimeout(() => {
      keyboardSaveTimer = null;
      persist(keyboardSaveMobile);
    }, 200);
  }

  function resetWidth() {
    flushKeyboardSave();
    if (setDesiredWidth(media.matches ? MOBILE_SIDEBAR_WIDTH : DEFAULT_SIDEBAR_WIDTH)) persist();
  }

  function finishDrag(event) {
    if (!drag || (event && event.pointerId !== drag.pointerId)) return;
    const { moved, pointerId, mobile } = drag;
    drag = null;
    splitter.classList.remove('is-dragging');
    document.body.classList.remove('sidebar-resizing');
    if (splitter.hasPointerCapture?.(pointerId)) splitter.releasePointerCapture(pointerId);
    if (moved) persist(mobile);
  }

  // Pointer Events : souris, stylet et tactile (touch-action: none sur le splitter).
  splitter.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.isPrimary === false) return;
    flushKeyboardSave();
    drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: actualWidth,
      moved: false,
      mobile: media.matches,
    };
    splitter.setPointerCapture(event.pointerId);
    splitter.classList.add('is-dragging');
    document.body.classList.add('sidebar-resizing');
    splitter.focus({ preventScroll: true });
    event.preventDefault();
  });

  splitter.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (drag.mobile !== media.matches) {
      finishDrag();
      return;
    }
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
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const step = event.shiftKey ? 64 : 16;
    let next = null;
    if (event.key === 'ArrowLeft') next = actualWidth - step;
    else if (event.key === 'ArrowRight') next = actualWidth + step;
    else if (event.key === 'Home') next = minimumWidth();
    else if (event.key === 'End') next = maximumWidth();
    else if (event.key === 'Enter') {
      event.preventDefault();
      resetWidth();
      return;
    } else return;

    event.preventDefault();
    if (setDesiredWidth(next)) scheduleKeyboardSave();
  });

  function handleResize() {
    const mobile = media.matches;
    if (mobile !== wasMobile) {
      // Changement de breakpoint (resize/orientation) : on termine le geste en cours
      // et on enregistre la saisie clavier dans la préférence du mode quitté.
      wasMobile = mobile;
      if (drag) finishDrag();
      flushKeyboardSave();
    }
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
      if (remoteWidth === null || revision !== loadRevision || !isCurrent()) return;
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
    getActualWidth: () => actualWidth,
  };
}
