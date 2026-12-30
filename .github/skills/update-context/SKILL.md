---
name: update-context
description: "Use when: updating CONTEXT.md, refreshing project context, documenting session changes in CHANGELOG.md, running /update-context, or synchronizing project structure and technical conventions."
---

# Update Context — lgo-sidian

Projet : `d:/python/lgo-sidian` — https://github.com/lghio/lgo-sidian

Mets à jour le fichier `CONTEXT.md` (et `CHANGELOG.md`) à la racine du projet en suivant ces étapes :

## Étape 1 — Lister tous les fichiers du projet

Liste les fichiers du projet (hors `.git/`, `node_modules/`, `src-tauri/target/`, `vault/`, `dist-frontend/`) pour détecter les nouveaux fichiers, déplacements ou suppressions. Vérifie aussi `git status --short` et `.gitignore`.

## Étape 2 — Mettre à jour la section "Project structure" de `CONTEXT.md`

- Ajoute les nouveaux fichiers ou dossiers avec leur description
- Supprime les fichiers qui n'existent plus
- Mets à jour les descriptions si le rôle d'un fichier a changé
- Garde la liste des agents, skills, `README.md`, `STACK.md`, `DOCKER-LOCAL.md`, `tests/` et des deux shells Rust (Tauri + `axum`) à jour

## Étape 3 — Mettre à jour `CHANGELOG.md`

- Ajoute une ligne en tête du tableau avec la date d'aujourd'hui (`YYYY-MM-DD`) et un résumé concis des modifications effectuées pendant cette session (format Conventional Commits : `feat(...)`, `fix(...)`, `test(...)`, `docs(...)`, `chore(...)`)
- Garde toutes les entrées précédentes intactes
- Conserve dans `CONTEXT.md` le renvoi vers `CHANGELOG.md` pour l'historique détaillé
- **Notes utilisateur (`src/js/whatsNew.js`)** : chaque fonctionnalité visible par l'utilisateur ajoute UNE ligne courte et fonctionnelle (non technique) `{ fr, en }` dans l'entrée `version: 'unreleased'` (créer l'entrée en tête du tableau si absente). À la publication d'une version, renommer `unreleased` en numéro de version et ajouter la `date` (`YYYY-MM-DD`) ; `tests/whatsNew.test.mjs` vérifie que la version de `package.json` y figure.

## Étape 4 — Mettre à jour "Key implementation decisions", "API & IPC Mapping" et "Current capabilities"

- Documente toute nouvelle décision d'architecture, convention technique, commande Tauri, endpoint HTTP ou règle métier établie pendant la session
- Signale les fonctionnalités encore à venir (V2) comme telles : ne pas décrire comme implémenté ce qui ne l'est pas
- Ne modifie pas la description générale du projet sauf si le périmètre ou la stack a changé

## Règles

- Effectue les modifications directement dans `CONTEXT.md` et `CHANGELOG.md` sans demander de confirmation préalable
- Ne jamais inclure de secrets ou de contenus provenant d'un fichier `.env`, de clés privées (`TAURI_SIGNING_PRIVATE_KEY`, `LGO_SIDIAN_TOKEN`) ou de notes de vault utilisateur

## Verrou utilisateur avant publication

- La mise à jour documentaire est locale et n'autorise aucun Git push. Après synchronisation et TNR, demander : « Veux-tu pousser ces changements ? Quelle version : patch, mineure ou majeure ? »
- Ne jamais bumper, committer, pousser, tagger ou publier sans approbation explicite. Avant une release, redemander séparément le tag exact et les artefacts ; l'accord pour mettre à jour les documents ou pousser `main` ne vaut pas accord de release.
