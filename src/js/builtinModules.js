const STORAGE_KEY = 'builtinModules.v1';
const MODULE_IDS = ['tables', 'galleries', 'tasks', 'diagrams', 'copy-html'];

/** Préférences locales ; sans argument, tente localStorage (null force la mémoire). */
export function createBuiltinModules(storage) {
  const modules = new Map(MODULE_IDS.map((id) => [id, true]));

  try {
    if (storage === undefined) storage = globalThis.localStorage;
    const raw = storage?.getItem?.(STORAGE_KEY);
    const saved = typeof raw === 'string' ? JSON.parse(raw) : null;
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      for (const id of MODULE_IDS) {
        if (Object.hasOwn(saved, id) && typeof saved[id] === 'boolean') modules.set(id, saved[id]);
      }
    }
  } catch {
    // Stockage inaccessible ou JSON illisible : conserver les défauts.
  }

  return {
    isEnabled(id) {
      return modules.get(id) ?? false;
    },
    /**
     * Renvoie { changed, persisted }. persisted vaut true si l'écriture a réussi,
     * false si elle a échoué ou est indisponible, null si rien n'a changé.
     * Un changement valide s'applique en mémoire même sans persistance.
     */
    setEnabled(id, enabled) {
      if (!modules.has(id) || typeof enabled !== 'boolean' || modules.get(id) === enabled) {
        return { changed: false, persisted: null };
      }
      modules.set(id, enabled);
      try {
        if (typeof storage?.setItem === 'function') {
          storage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(modules)));
          return { changed: true, persisted: true };
        }
      } catch {
        // L'état en mémoire reste applicable pour cette session.
      }
      return { changed: true, persisted: false };
    },
  };
}
