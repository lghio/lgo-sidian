# LGO Sidian

Éditeur de notes **Markdown local-first** (Tauri v2 + Rust) conçu pour remplacer Obsidian : vos notes restent de simples fichiers `.md` dans un dossier que vous choisissez, sans format propriétaire ni cloud obligatoire.

Le même cœur Rust et le même frontend sont exposés de deux façons :
- **Application desktop Windows** (Tauri v2 / WebView2) : ouverture d'un dossier local comme vault.
- **Serveur HTTP `axum` + Docker local** : édition du vault depuis un navigateur (PC, Android, Tailscale, reverse proxy nginx/Cloudflare) **sans Syncthing** ni copie des fichiers.

## Fonctionnalités V1

- **4 modes d'édition** : `Édition` (`Ctrl+1`, Markdown brut), `Édition en direct` (`Ctrl+2`, Live Preview façon VS Code/Obsidian : le bloc sous le curseur affiche le code source, le reste est rendu), `Édition + aperçu` (`Ctrl+3`, split avec synchronisation scroll/sélection), `Lecture` (`Ctrl+4`).
- **Édition confortable** : CodeMirror 6, barre de formatage, `Ctrl+B` / `Ctrl+I` / `Ctrl+`` / `Ctrl+Maj+X`, continuation automatique des listes, `Ctrl+F`, cases à cocher cliquables, tableaux et blocs de code rendus.
- **Liens internes** : `[[Note]]`, `[[Note|Alias]]`, `![[Image.png]]` ; autocomplétion `[[` sur les fichiers du vault.
- **Sécurité des données** : écritures atomiques `<name>.tmp.md` → remplacement, détection de conflit (`expectedModifiedAt`), suppression vers la **Corbeille** (`trash`), HTML brut désactivé, protection contre la traversée de chemins.
- **i18n** FR (défaut) / EN.

## Démarrage rapide — Docker local

```powershell
.\rebuild_local_docker.ps1
```

Application : **http://localhost:3038** (port configurable via `LGO_SIDIAN_PORT` dans `.env`).

Pour utiliser un vault existant sur le disque (ex. `D:\mon_vault`), copier `.env.example` vers `.env` et définir :

```env
LGO_SIDIAN_HOST_VAULT=D:\mon_vault
LGO_SIDIAN_TOKEN=un-token-secret
```

Puis relancer `.\rebuild_local_docker.ps1 -UseCache` et saisir le token dans le champ **Token serveur** de l'interface. Voir [DOCKER-LOCAL.md](./DOCKER-LOCAL.md) pour l'accès Android (Wi-Fi, Tailscale, nginx + Cloudflare).

## Développement desktop

```powershell
npm install
npm run tauri dev        # Vite + Tauri en mode dev (HMR)
npm test                 # TNR : build Vite + tests JS + tests Rust
npm run tauri build      # Installer NSIS Windows
```

## Architecture

- `src-tauri/src/core/` : **cœur Rust sans dépendance Tauri** (vault, notes, rendu Markdown).
- `src-tauri/src/lib.rs` : enveloppe Tauri v2 (`invoke`, plugins natifs, auto-update).
- `src-tauri/src/bin/server.rs` : enveloppe HTTP `axum` (`/api/*`, token Bearer).
- `src/` : frontend Vite + CodeMirror 6 partagé, `transport.js` Sélectionne `invoke` ou `fetch` selon le runtime.
- `.github/agents/`, `.github/skills/`, `STACK.md`, `CONTEXT.md` : gouvernance et documentation du projet.

## Sécurité

Ne jamais committer `.env`, `*.key` ni le contenu d'un vault personnel. Ne jamais exposer le port du serveur sur Internet sans HTTPS et authentification (Tailscale ou reverse proxy avec Cloudflare Access recommandés).
