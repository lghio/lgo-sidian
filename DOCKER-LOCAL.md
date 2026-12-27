# Déploiement Docker local — LGO Sidian

## Objectif

Exécuter **le même cœur Rust et le même frontend** que l'application desktop dans un conteneur Docker local, afin d'éditer le vault depuis un navigateur (PC, Android, Tailscale, ou NAS derrière nginx/Cloudflare) **sans Syncthing** ni copie des fichiers : le serveur `axum` lit/écrit directement le dossier monté.

## Fichiers clés

| Fichier | Rôle |
|---|---|
| `Dockerfile` | Image Rust multi-stage : `cargo build --release --no-default-features --bin lgo-sidian-server` → `debian:bookworm-slim`, écoute sur `[IP_ADDRESS]:8000` |
| `frontend/Dockerfile` | Multi-stage Node 22 (`npm ci && npm run build`) → `nginx:1.29-alpine` |
| `frontend/nginx.conf` | SPA + proxy `/api/` vers `app:8000` |
| `docker-compose.yml` | Build local, services `app` + `frontend`, port `${LGO_SIDIAN_PORT:-3038}:80`, volumes vault et `lgo-sidian-config:/app/config` |
| `docker-compose.nas.yml` | Images `ghcr.io` publiées, sans rebuild ; configurer `LGO_SIDIAN_VAULT_DIR` et au moins un token |
| `.env.example` | Modèle de configuration locale (copier vers `.env`) |
| `rebuild_local_docker.ps1` | Rebuild + démarrage + contrôle de santé (`/`, `/api/health`) |

## Démarrage

```powershell
.\rebuild_local_docker.ps1                # rebuild complet sans cache + vérification
.\rebuild_local_docker.ps1 -UseCache      # build incrémental
.\rebuild_local_docker.ps1 -FrontendOnly  # frontend seul
```

Application : **http://localhost:3038** (port configurable via `LGO_SIDIAN_PORT` dans `.env`).

Le vault est `./vault` à la racine du projet par défaut (monté en `/app/vault` dans le conteneur). Ce dossier est exclu de Git et de `.dockerignore` : un rebuild ne le touche jamais.

### Utiliser un dossier existant sur un autre disque

Le chemin hôte est configurable via `LGO_SIDIAN_HOST_VAULT` dans `.env` (copier `.env.example` vers `.env`) :

```env
LGO_SIDIAN_HOST_VAULT=D:\mon_vault
# ou
LGO_SIDIAN_HOST_VAULT=E:\autre_vault
```

Puis relancer `.\rebuild_local_docker.ps1 -UseCache`. Docker Desktop doit avoir le partage de fichiers activé pour le lecteur concerné (Settings → Resources → File sharing). Le dossier est monté **en lecture/écriture directe** : aucune copie, aucune synchronisation.

Pour vérifier quel vault est monté : `docker exec lgo-sidian-app ls -la /app/vault` ou `GET /api/info` (`defaultVault`).

## Configuration

| Variable | Défaut | Rôle |
|---|---|---|
| `LGO_SIDIAN_PORT` | `3038` | Port HTTP exposé par nginx sur le PC |
| `LGO_SIDIAN_VAULT` | `/app/vault` | Chemin du vault dans le conteneur |
| `LGO_SIDIAN_BIND` | `[IP_ADDRESS]:8000` | Écoute interne du serveur Rust (réseau Compose uniquement) |
| `LGO_SIDIAN_TOKEN` | *(vide)* | Ancien token `Authorization: Bearer <token>` exigé sur `/api/*` sauf `/api/health` ; identité **PARTAGÉE**, à ne pas utiliser pour plusieurs personnes |
| `LGO_SIDIAN_TOKENS` | *(vide)* | Tokens individuels **distincts à haute entropie**, séparés par des virgules ; utilisable seul ou en union avec l'ancien token |
| `LGO_SIDIAN_REQUIRE_AUTH` | `false` | Si `true`, refuse le démarrage sans identité configurée dans `LGO_SIDIAN_TOKEN` ou `LGO_SIDIAN_TOKENS` ; forcé à `true` par `docker-compose.nas.yml` |
| `LGO_SIDIAN_CONFIG_DIR` | `/app/config` | Répertoire des préférences hors vault, monté via le volume nommé `lgo-sidian-config` |
| `LGO_SIDIAN_INDEX_DIR` | `/app/index` | Index FTS5 dérivé hors vault et hors préférences, monté via le volume dédié `lgo-sidian-index` |

En mode web, le token est saisi dans le champ **Token serveur** de la barre supérieure et conservé dans `localStorage` (`serverToken`). Chaque token est réduit à une empreinte SHA-256 côté serveur : les tokens bruts ne sont ni conservés dans l'état ni utilisés dans les noms de fichiers. Les préférences sont globales à l'identité/runtime, pas au vault. Le cache `localStorage` `sidebarWidth` sert de secours ; une erreur de lecture distante ne déclenche aucun PUT automatique.

**Migration non destructive :** passer à des tokens individuels ne migre pas automatiquement les préférences et ne supprime/renomme aucun fichier existant. Relever/ressaisir la largeur ou restaurer manuellement une sauvegarde. Ne jamais mettre de token brut dans une commande, un log ou ce document.

En Compose local, sans aucun token et avec `LGO_SIDIAN_REQUIRE_AUTH=false`, les autres API conservent leur comportement ouvert, mais `GET`/`PUT /api/preferences` répondent `403 identity_required` sans lire/créer de fichier anonyme ; le frontend utilise alors uniquement son cache local. En Compose NAS, `LGO_SIDIAN_REQUIRE_AUTH=true` est forcé : le serveur refuse de démarrer si les deux variables de token sont vides, avec un message générique ne contenant aucun secret.

## Accès depuis Android

- **Même Wi-Fi** : `http://<IP-LAN-du-PC>:3038` (ex. `http://[IP_ADDRESS]:3038`).
- **Tailscale** : `http://<IP-Tailscale-du-PC>:3038` depuis n'importe où, avec `LGO_SIDIAN_TOKEN` défini.
- **NAS + nginx derrière Cloudflare** : le proxy TLS du NAS pointe vers `localhost:3038`, avec `LGO_SIDIAN_TOKEN` ou `LGO_SIDIAN_TOKENS` et une protection d'accès supplémentaire (Cloudflare Access / auth nginx). Ne jamais exposer le port `3038` nu sur Internet.

## API HTTP

| Méthode & chemin | Correspondance desktop | Description |
|---|---|---|
| `GET /api/health` | — | Santé du service (`status: ok`) |
| `GET /api/info` | `get_app_info` | Version et racine du vault |
| `GET /api/notes` | `list_notes_cmd` | Liste des `.md` du vault |
| `GET /api/notes/{*path}` | `read_note_cmd` | Lecture d'une note |
| `POST /api/notes` | `create_note_cmd` | Création (`{ title, folder? }`) |
| `PUT /api/notes/{*path}` | `save_note_cmd` | Écriture atomique (`{ content, expectedModifiedAt? }`) |
| `DELETE /api/notes/{*path}` | `delete_note_cmd` | Suppression vers la Corbeille / corbeille du système |
| `POST /api/render` | `render_markdown_cmd` | Rendu HTML (`{ content }`) |
| `GET /api/preferences` | `load_preferences_cmd` | `{ sidebarWidth }` pour l'identité authentifiée, défaut si absent/corrompu ; `403 identity_required` sans identité |
| `PUT /api/preferences` | `save_preferences_cmd` | Validation stricte de `{ sidebarWidth }` (160..480) et écriture atomique `<64hex>.json` |
| `POST /api/search` | `search_notes_cmd` | `{ query, limit? }` ; recherche lexicale floue bornée, résultats et extraits structurés, authentification Bearer réutilisée |
| `POST /api/reindex` | `reindex_vault_cmd` | Reconstruction manuelle de l’index dérivé ; `{ notesIndexed, indexedAt }` |
| `GET /api/bookmarks` | `list_bookmarks_cmd` | `{ bookmarks: string[] }` ; favoris persistés dans `<vault>/.lgo-sidian/bookmarks.json` |
| `POST /api/bookmarks/toggle` | `toggle_bookmark_cmd` | Bascule un favori (`{ relativePath }`) et retourne `{ bookmarks }` ; `404` si la note n’existe pas |

## Sécurité

- Le serveur Rust n'écoute que sur le réseau interne Compose ; seul nginx est publié sur `LGO_SIDIAN_PORT`.
- Aucun HTML brut n'est injecté lors du rendu Markdown (comrak `unsafe_ = false`).
- Traversée de chemins (`..`), chemins absolus et liens symboliques sortant du vault bloqués dans `core/note.rs`.
- Écritures atomiques `<name>.tmp.md` → remplacement, avec détection de conflit `expectedModifiedAt`.
- L’index de recherche contient des dérivés du contenu et doit être protégé comme le vault. Il est reconstruisable sans modifier les `.md` ; les extraits sont renvoyés en segments texte/`match`, jamais en HTML à injecter.
- Ne jamais committer `.env`, `*.key` ni le contenu de `./vault`.