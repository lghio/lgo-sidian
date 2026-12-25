# Instructions Copilot — lgo-sidian

## Comportement au démarrage de chaque conversation

0. **Premier message d'une conversation uniquement** (jamais pour un sous-agent, ni pour l'agent Orchestrator lui-même) : avant toute autre action, pose à l'utilisateur, en une seule fois avec l'outil de questions, deux questions oui/non :
   - Activer le mode **caveman ultra** (`/caveman ultra`) pour les réponses ? Si oui, applique-le pour toute la conversation.
   - Passer par l'agent **[Orchestrator](./agents/orchestrator.agent.md)** pour coordonner Product Manager, Developer, QA et Deployment ? Si oui, délègue-lui la demande.

   Si l'utilisateur ne répond pas ou refuse, continue normalement (caveman désactivé, sans Orchestrator). Ne repose pas ces questions plus tard dans la conversation.
1. **Lis [CHANGELOG.md](../CHANGELOG.md)** puis **[CONTEXT.md](../CONTEXT.md)** en premier s'ils existent et ne sont pas vides. Le premier contient l'historique ; le second décrit le dernier état documenté, pas l'état en direct.
2. **Lis [STACK.md](../STACK.md)** pour l'architecture cible et les contrats IPC avant de proposer du code.
3. Ne réinvente pas ce qui existe déjà : consulte les fichiers source avant de proposer du code.

## Règle de démarrage obligatoire

**Au début de chaque session de chat**, lis TOUJOURS le fichier `CONTEXT.md` à la racine du projet AVANT de faire quoi que ce soit d'autre. Ce fichier contient :
- La description à jour de tous les fichiers du projet
- Le lien vers le résumé des derniers changements effectués (`CHANGELOG.md`)
- Les conventions et choix techniques du projet

Cela évite de devoir relire tout le code à chaque session.

## Comportement attendu

- Ne jamais explorer tout le codebase si `CONTEXT.md` répond déjà à la question
- Après chaque session de modifications importantes, proposer à l'utilisateur de lancer `/update-context` (ou le skill `update-context`) pour mettre `CONTEXT.md` et `CHANGELOG.md` à jour
- Maintenir `CONTEXT.md` comme source de vérité du projet
- Pour toute nouvelle commande/événement Tauri, suivre le skill `ipc-contract` ; avant une validation ou un commit, lancer le skill `tnr`

## Projet

**LGO Sidian** (https://github.com/lghio/lgo-sidian) est un gestionnaire de notes **local-first** destiné à remplacer Obsidian : fichiers **Markdown en texte brut** dans un vault choisi par l'utilisateur (frontmatter YAML, `[[wiki-links]]`, `![[embeds]]`), sans format propriétaire ni Syncthing. Un cœur Rust partagé sans Tauri (`src-tauri/src/core/`) alimente deux enveloppes : **Tauri v2 desktop** et **serveur HTTP `axum` + Docker local** (`port 3038`) pour éditer depuis Android. Le frontend Vite + CodeMirror 6 propose 4 modes (`edit`, `live`, `split`, `view`), une barre de formatage et l'autocomplétion `[[`.

## Sécurité

- Ne jamais lire, afficher, copier ou transmettre le contenu d'un fichier `.env` ou de clés privées/tokens (`TAURI_SIGNING_PRIVATE_KEY`, `LGO_SIDIAN_TOKEN`, `*.key`).
- Ne jamais lire ni transmettre le contenu des vaults personnelles de l'utilisateur en dehors des fixtures de test isolées.
- Ne jamais supprimer définitivement une note utilisateur hors de la corbeille Windows (`trash` crate).
- Toute écriture de note passe par un fichier temporaire puis un renommage atomique : ne jamais tronquer un fichier existant sur disque.
