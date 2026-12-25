---
name: tnr
description: "Use when: running tests de non-régression (TNR), validating a change before commit/release, or reproducing a suspected regression in lgo-sidian."
---

# TNR — lgo-sidian

Porte de non-régression, calquée sur `lgo-video-shrinker`.

## Commandes

```powershell
# Porte complète (frontend + JS + Rust)
npm test                       # = npm run test:tnr

# Étapes isolées
npm run build                  # Vite -> src-tauri/target/frontend-dist/
npm run test:js                # node --test tests/
npm run test:rust              # cargo test --manifest-path src-tauri/Cargo.toml --lib
cargo check --manifest-path src-tauri/Cargo.toml
```

## Procédure

1. Lire `CONTEXT.md` pour identifier le périmètre impacté (commandes IPC, événements, modules Rust, écrans).
2. Exécuter d'abord le jeu ciblé, puis la porte complète si le risque le justifie.
3. Signaler explicitement : passes, échecs, tests ignorés (`skipped`) et blocages d'environnement (toolchain Rust absente, WebView2, display).
4. Ne jamais modifier le comportement de production pour faire passer un test.
5. Ajouter un test de non-régression pour chaque défaut confirmé.
6. Rendu : verdict TNR explicite (`PASS` / `FAIL` / `BLOCKED`), commandes exactes, sortie observable, risque résiduel.

## Règles

- Ne jamais exécuter de tests destructifs sur un vault réel : utiliser des fixtures isolées dans le répertoire temporaire.
- Ne jamais afficher de clé de signature ni de contenu de notes personnelles dans le rapport.
