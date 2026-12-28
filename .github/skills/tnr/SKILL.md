---
name: tnr
description: "Use when: running tests de non-régression (TNR), validating a change before commit/release, or reproducing a suspected regression in lgo-sidian."
---

# TNR — lgo-sidian

Porte de non-régression : build Vite + tests JS + tests Rust du cœur + tests du binaire serveur + fixtures HTTP isolées. Les nombres de tests sont indiqués dans `CONTEXT.md` plutôt que dupliqués ici.

## Commandes

```powershell
# Porte complète hors Docker
npm test                       # = npm run test:tnr

# Tests du binaire serveur
cargo test --manifest-path src-tauri/Cargo.toml --bin lgo-sidian-server

# TNR HTTP UNIQUEMENT contre une fixture isolée (jamais le vault personnel)
$env:LGO_SIDIAN_TEST_URL = 'http://localhost:<port-fixture>'; npm run test:js
# Si la fixture exige un token jetable (serveur LGO_SIDIAN_REQUIRE_AUTH=true) et un vault temporaire vide :
$env:LGO_SIDIAN_TEST_TOKEN = '<token-jetable>'; $env:LGO_SIDIAN_TEST_VAULT = '<%TEMP%\lgo-sidian-http-*\vault>'; $env:LGO_SIDIAN_TEST_URL = 'http://localhost:<port-fixture>'; npm run test:js

# Étapes isolées
npm run build                  # Vite -> src-tauri/target/frontend-dist/
npm run test:js                # node --test "tests/*.test.mjs" (compatible Node 22)
npm run test:rust              # cargo test --manifest-path src-tauri/Cargo.toml --lib
cargo check --manifest-path src-tauri/Cargo.toml --all-targets
# Release desktop : npm run tauri build avec la clé de signature fournie hors du repo
.\rebuild_local_docker.ps1 -UseCache   # build + up -d + /api/health
```

## Périmètre de régression

- `tests/modes.test.mjs` : 4 modes (`edit`, `live`, `split`, `view`), cycle, i18n, décodage `[[...]]`
- `tests/formatting.test.mjs` : wrap/unwrap gras/italique/barré/code, titres, listes/tâches/citations, continuation `Enter`, autocomplétion `[[`, snippets
- `tests/api.test.mjs` : health, CRUD, conflit `409`, rendu `comrak`/wiki-links, suppression Corbeille, backlinks Markdown, tags et `tag-tree` (ignoré si `LGO_SIDIAN_TEST_URL` absent). Les mutations exigent aussi `LGO_SIDIAN_TEST_VAULT` pointant vers un vault vide `%TEMP%\lgo-sidian-http-*\vault`, servi par un serveur lancé avec `LGO_SIDIAN_REQUIRE_AUTH=true` et un token jetable (`LGO_SIDIAN_TEST_TOKEN`) ; voir [DOCKER-LOCAL.md](../../../DOCKER-LOCAL.md#tnr-http-sur-fixture-isolée).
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

## Verrou utilisateur avant publication

- Après un TNR `PASS`, demander explicitement : « Veux-tu pousser ces changements ? Quelle version : patch, mineure ou majeure ? » Présenter le périmètre et les preuves de test.
- Ne jamais committer, pousser, bumper, tagger ou publier sans réponse explicite. Un TNR réussi et la demande initiale de fonctionnalité ne valent pas approbation de publication.
- Avant un tag ou une release, redemander une confirmation séparée avec le tag exact et les artefacts. L'autorisation de pousser `main` ne couvre pas la publication.
