---
name: ipc-contract
description: "Use when: adding or changing a Tauri v2 command or event, updating the IPC contract in STACK.md/CONTEXT.md, wiring a new Rust module to the Vite frontend, or checking capabilities for a new plugin."
---

# IPC Contract — lgo-sidian

Toute nouvelle commande ou événement Tauri suit le contrat documenté dans `STACK.md` (section IPC) et `CONTEXT.md` (API & IPC Mapping Reference).

## Étapes

1. **Vérifier l'existant** : lis `CONTEXT.md` puis `grep` sur `#[tauri::command]` et `emit(` dans `src-tauri/src/` avant d'ajouter quoi que ce soit.
2. **Définir le contrat** :
   - arguments `camelCase` côté JS → `snake_case` côté Rust (`#[tauri::command]`), sérialisation `serde` en `camelCase`
   - réponses typées (`Result<T, String>`), jamais de `panic!` traversant l'IPC
   - événements au format `domaine://action` (`vault://event`, `server://log`, `menu://action`)
3. **Côté Rust** (`src-tauri/src/`) :
   - validation stricte des entrées (chemins, noms de fichiers, contenu) — ne jamais faire confiance au frontend
   - chemins Windows longs (`normalize_path` / `\\?\`), écritures atomiques via `<name>.tmp.md` + rename
   - enregistrer la commande dans `generate_handler![...]` (`src-tauri/src/lib.rs`)
   - si un nouveau plugin est utilisé, ajouter uniquement les permissions minimales dans `src-tauri/capabilities/default.json`
4. **Côté frontend** (`src/js/`) : `invoke(...)` / `listen(...)` via `@tauri-apps/api`, gestion des erreurs et du nettoyage des listeners.
5. **Tests & doc** :
   - ajouter un test Rust unitaire/E2E pour la logique métier et un test JS si le contrat ou l'i18n change
   - mettre à jour les tableaux IPC de `STACK.md` et `CONTEXT.md`
   - lancer la porte TNR (`npm run test:tnr` ou `/tnr`)

## Règles

- Pas de commande qui supprime définitivement une note : suppression via `trash` (Corbeille Windows) uniquement.
- Pas de dépendance réseau pour l'édition locale.
- Ne jamais exposer de contenu de vault ou de clé privée dans les logs ou erreurs IPC.
