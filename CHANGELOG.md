# Changelog — LGO Sidian

Historique technique chronologique des modifications (source : skill `update-context`). Les notes utilisateur bilingues seront conservées séparément dans `src/js/whatsNew.js` une fois le frontend créé.

| Date | Changement |
| :--- | :--- |
| 2026-12-25 | `fix(live-preview)`: masquage du frontmatter YAML (résumé « Métadonnées ») comme en mode Lecture, au lieu de deux `<hr>` + texte brut ; TNR `tests/livePreview.test.mjs` sur `vault/Exemple de rendu.md` (H1–H6, tableau, code, cases, liens, frontmatter actif/inactif) — 17/17 JS + 12/12 Rust |
| 2026-12-25 | `docs(repo)`: publication sur https://github.com/lghio/lgo-sidian (public, `main` @ `a3756dd`), `README.md`, `.gitignore` vérifié (ni `.env`, ni `vault/`, ni `target/`, ni `*.key`), agents/skills/`CONTEXT.md`/`CHANGELOG.md` synchronisés |
| 2026-12-25 | `test(tnr)`: `src/js/formatting.js` + 9 tests de formatage/listes/autocomplétion, `tests/livePreview.test.mjs`, TNR HTTP Docker (`tests/api.test.mjs`, `LGO_SIDIAN_TEST_URL`), 17/17 JS + 12/12 Rust |
| 2026-12-25 | `feat(editor)`: Live Preview façon VS Code (bloc actif en source, rendu par bloc : titres, tableaux, blocs de code, citations, cases à cocher cliquables), 4 modes (`edit`, `live`, `split`, `view`), barre de formatage, raccourcis `Ctrl+B/I/`/`Maj+X`, continuation de listes, `Ctrl+F`, sync scroll/sélection aperçu ↔ source, autocomplétion `[[` sur les notes du vault, `LGO_SIDIAN_HOST_VAULT` pour monter un vault existant sur D:/E:, fichier `vault/Exemple de rendu.md` |
| 2026-12-25 | `feat(core)`: cœur Rust partagé sans Tauri (`core/{types,vault,note,render}.rs`) — vault local, écriture atomique `<name>.tmp.md`, frontmatter, `comrak` + `[[wiki-links]]`, suppression Corbeille, 12 tests unitaires |
| 2026-12-25 | `feat(editor)`: frontend Vite + CodeMirror 6 partagé — 3 modes `edit` / `edit-preview` (split) / `view`, ouverture d'un dossier local comme vault, autosave + conflit, i18n FR/EN, `transport.js` dual Tauri/HTTP |
| 2026-12-25 | `feat(server)`: shell HTTP `axum` (`bin/server.rs`) réutilisant le cœur, feature `desktop` optionnelle, token Bearer optionnel |
| 2026-12-25 | `feat(docker)`: Dockerfile Rust multi-stage, frontend nginx, `docker-compose.yml` (port 3038, volume `./vault`), `docker-compose.nas.yml`, `.env.example`, `rebuild_local_docker.ps1`, `DOCKER-LOCAL.md` |
| 2026-12-25 | `fix(ui)`: création/suppression de note bloquée par `dialog.returnValue` lu trop tôt dans `submit` — utilisation de `e.submitter.value` + fermeture explicite du `<dialog>` |
| 2026-12-25 | `docs(agents)`: mise à jour de tous les agents (déploiement Docker local, cœur partagé, TNR) et de `STACK.md`/`CONTEXT.md` |
| 2026-12-25 | `docs(scaffold)`: création de l'architecture de gouvernance — 5 agents Copilot, 3 skills (`update-context`, `ipc-contract`, `tnr`), `copilot-instructions.md`, prompt `caveman`, `STACK.md` et `CONTEXT.md` |
