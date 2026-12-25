---
name: tnr
description: "Use when: running tests de non-régression (TNR), validating a change before commit/release, or reproducing a suspected regression in lgo-sidian."
---

# TNR — lgo-sidian

Porte de non-régression (14 tests JS + 12 tests Rust + build Vite + TNR HTTP Docker optionnelle).

## Commandes

```powershell
# Porte complète hors Docker
npm test                       # = npm run test:tnr

# Porte complète avec TNR HTTP contre le Docker local (après .\rebuild_local_docker.ps1)
$env:LGO_SIDIAN_TEST_URL = 'http://localhost:3038'; npm test
# Si LGO_SIDIAN_TOKEN est défini :
$env:LGO_SIDIAN_TEST_TOKEN = '<token>'; $env:LGO_SIDIAN_TEST_URL = 'http://localhost:3038'; npm test

# Étapes isolées
npm run build                  # Vite -> src-tauri/target/frontend-dist/
npm run test:js                # node --test tests/
npm run test:rust              # cargo test --manifest-path src-tauri/Cargo.toml --lib
cargo check --manifest-path src-tauri/Cargo.toml
.\rebuild_local_docker.ps1 -UseCache   # build + up -d + /api/health
```

## Périmètre de régression

- `tests/modes.test.mjs` : 4 modes (`edit`, `live`, `split`, `view`), cycle, i18n, décodage `[[...]]`
- `tests/formatting.test.mjs` : wrap/unwrap gras/italique/barré/code, titres, listes/tâches/citations, continuation `Enter`, autocomplétion `[[`, snippets
- `tests/api.test.mjs` : health, CRUD, conflit `409`, rendu `comrak`/wiki-links, suppression Corbeille (ignoré si `LGO_SIDIAN_TEST_URL` absent)
- Rust (`src-tauri/src/core/`) : normalisation chemins Windows, traversal, ignore rules, écriture atomique, conflit `expectedModifiedAt`, frontmatter, HTML échappé

## Procédure

1. Lire `CONTEXT.md` pour identifier le périmètre impacté (commandes IPC, endpoints `/api/*`, modes, `formatting.js`, `livePreview.js`).
2. Exécuter d'abord le jeu ciblé, puis la porte complète si le risque le justifie.
3. Signaler explicitement : passes, échecs, tests ignorés (`skipped`) et blocages d'environnement (toolchain Rust, Docker, WebView2).
4. Ne jamais modifier le comportement de production pour faire passer un test.
5. Ajouter un test de non-régression pour chaque défaut confirmé.
6. Rendu : verdict TNR explicite (`PASS` / `FAIL` / `BLOCKED`), commandes exactes, sortie observable, risque résiduel.

## Règles

- Ne jamais exécuter de tests destructifs sur un vault réel : utiliser des fixtures isolées ou les notes temporaires `TNR_*` créées par `tests/api.test.mjs` et supprimées via la Corbeille.
- Ne jamais afficher de clé de signature, `LGO_SIDIAN_TOKEN` ni le contenu de notes personnelles dans le rapport.
