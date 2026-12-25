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

**LGO Sidian** est une application desktop Windows (Tauri v2 / Rust) destinée à remplacer Obsidian : un gestionnaire de notes **local-first** sur des fichiers **Markdown en texte brut** (vaults compatibles Obsidian : frontmatter YAML, `[[wiki-links]]`, `![[embeds]]`, backlinks, recherche plein texte), avec édition wysiwyg/live preview, index SQLite FTS5 reconstruisable depuis les fichiers, et mises à jour automatiques signées.

## Sécurité

- Ne jamais lire, afficher, copier ou transmettre le contenu d'un fichier `.env` ou de clés privées de signature (ex. `TAURI_SIGNING_PRIVATE_KEY`, `*.key`).
- Ne jamais lire ni transmettre le contenu des vaults personnelles de l'utilisateur en dehors des fixtures de test isolées.
- Ne jamais supprimer définitivement une note utilisateur hors de la corbeille Windows (`trash` crate).
- Toute écriture de note passe par un fichier temporaire puis un renommage atomique : ne jamais tronquer un fichier existant sur disque.
