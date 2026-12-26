---
name: ipc-contract
description: "Use when: adding or changing a Tauri command or HTTP /api/* endpoint, updating the transport layer and documentation, or checking capabilities for a new plugin."
---

# IPC & API Contract — lgo-sidian

Toute nouvelle commande ou endpoint suit le contrat documenté dans `STACK.md` (section 4) et `CONTEXT.md` (API & IPC Mapping Reference). Le cœur Rust `src-tauri/src/core/` est **sans dépendance Tauri** : il est partagé par les deux enveloppes.

## Étapes

1. **Vérifier l'existant** : lis `CONTEXT.md` puis `grep` sur `#[tauri::command]` (`src-tauri/src/lib.rs`), `.route(` (`src-tauri/src/bin/server.rs`) et `invoke|request` (`src/js/transport.js`) avant d'ajouter quoi que ce soit.
2. **Écrire la logique dans le cœur** (`src-tauri/src/core/`) : validation stricte des chemins relatifs au vault, taille/noms, écriture atomique via `<name>.tmp.md`, zéro import `tauri::`.
3. **Exposer dans les deux enveloppes** :
   - Desktop : `#[tauri::command]` dans `src-tauri/src/lib.rs` (feature `desktop`), enregistré dans `generate_handler![...]`
   - HTTP : route dans `src-tauri/src/bin/server.rs` (`/api/*`, middleware `auth` avec `LGO_SIDIAN_TOKEN`)
4. **Brancher le frontend** : ajouter la fonction dans `src/js/transport.js` (branche `IS_TAURI` / `fetch`), puis l'appeler depuis `src/js/main.js` ; jamais d'`invoke` direct hors `transport.js`.
5. **Capacités** : si un nouveau plugin Tauri est utilisé, ajouter uniquement les permissions minimales dans `src-tauri/capabilities/default.json`.
6. **Tests & doc** :
   - test Rust unitaire dans `src-tauri/src/core/*` ; si le contrat HTTP change, étendre `tests/api.test.mjs` ; si le formatage/les modes changent, étendre `tests/formatting.test.mjs` / `tests/modes.test.mjs`
   - mettre à jour les tableaux IPC/API de `STACK.md` et `CONTEXT.md`, puis `CHANGELOG.md`
   - lancer la porte TNR (`npm test` et tests du binaire serveur) ; réserver `LGO_SIDIAN_TEST_URL` à une fixture HTTP isolée, jamais au vault personnel

## Règles

- Pas de commande qui supprime définitivement une note : suppression via `trash` (Corbeille) uniquement.
- Pas de dépendance réseau pour l'édition locale ; HTML brut désactivé dans le rendu Markdown.
- Ne jamais exposer de contenu de vault, `.env`, `LGO_SIDIAN_TOKEN` ou clé privée dans les logs ou erreurs IPC.

## Verrou utilisateur avant publication

- Après validation du contrat et de la TNR, demander si l'utilisateur veut pousser et proposer le SemVer : mineure pour un ajout compatible, majeure pour un contrat cassant, patch pour un correctif.
- Ne jamais committer, pousser, bumper ou tagger sans approbation explicite. Avant toute release, redemander le tag et les artefacts exacts ; un accord pour pousser le code ne suffit pas.
