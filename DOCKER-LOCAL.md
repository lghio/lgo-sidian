# Déploiement Docker local — LGO Sidian

## Objectif

Exécuter **le même cœur Rust et le même frontend** que l'application desktop dans un conteneur Docker local, afin d'éditer le vault depuis un navigateur (PC, Android, Tailscale, ou NAS derrière nginx/Cloudflare) **sans Syncthing** et sans copier les fichiers : le serveur `axum` lit/écrit directement le dossier monté.

## Fichiers clés

| Fichier | Rôle |
|---|---|
| `Dockerfile` | Image Rust multi-stage : `cargo build --release --no-default-features --bin lgo-sidian-server` → `debian:bookworm-slim`, écoute sur `0.0.0.0:8000` |
| `frontend/Dockerfile` | Multi-stage Node 22 (`npm ci && npm run build`) → `nginx:1.29-alpine` |
| `frontend/nginx.conf` | SPA + proxy `/api/` vers `app:8000` |
| `docker-compose.yml` | Build local, services `app` + `frontend`, port `${LGO_SIDIAN_PORT:-3038}:80`, volume `./vault:/app/vault` |
| `docker-compose.nas.yml` | Images `ghcr.io` publiées, sans rebuild, `LGO_SIDIAN_TOKEN` et `LGO_SIDIAN_VAULT_DIR` obligatoires |
| `.env.example` | Modèle de configuration locale (copier vers `.env`) |
| `rebuild_local_docker.ps1` | Rebuild + démarrage + contrôle de santé (`/`, `/api/health`) |

## Démarrage

```powershell
.\rebuild_local_docker.ps1                # rebuild complet sans cache + vérification
.\rebuild_local_docker.ps1 -UseCache      # build incrémental
.\rebuild_local_docker.ps1 -FrontendOnly  # frontend seul
```

Équivalent manuel :

```powershell
docker compose up --build -d --remove-orphans
docker compose ps --all
docker logs -f lgo-sidian-app
docker logs -f lgo-sidian-frontend
```

Application : **http://localhost:3038** (port configurable via `LGO_SIDIAN_PORT`).

Le vault est `./vault` à la racine du projet par défaut (monté en `/app/vault` dans le conteneur). Ce dossier est exclu de Git et de `.dockerignore` : un rebuild ne le touche jamais.

### Utiliser un dossier existant sur le disque D: ou E:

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
| `LGO_SIDIAN_BIND` | `0.0.0.0:8000` | Écoute interne du serveur Rust (réseau Compose uniquement) |
| `LGO_SIDIAN_TOKEN` | *(vide)* | Token `Authorization: Bearer <token>` exigé sur `/api/*` sauf `/api/health` |

En mode web, le token est saisi dans le champ **Token serveur** de la barre supérieure et conservé dans `localStorage` (`serverToken`).

## Accès depuis Android

- **Même Wi-Fi** : `http://<IP-LAN-du-PC>:3038` (ex. `http://192.168.1.42:3038`).
- **Tailscale** : `http://<IP-Tailscale-du-PC>:3038` depuis n'importe où, avec `LGO_SIDIAN_TOKEN` défini.
- **NAS + nginx derrière Cloudflare** : le proxy TLS du NAS pointe vers `localhost:3038`, avec `LGO_SIDIAN_TOKEN` et une protection d'accès supplémentaire (Cloudflare Access / auth nginx). Ne jamais exposer le port `3038` nu sur Internet.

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

## Sécurité

- Le serveur Rust n'écoute que sur le réseau interne Compose ; seul nginx est publié sur `LGO_SIDIAN_PORT`.
- Aucun HTML brut n'est injecté lors du rendu Markdown (comrak `unsafe_ = false`).
- Traversée de chemins (`..`), chemins absolus et liens symboliques sortant du vault bloqués dans `core/note.rs`.
- Écritures atomiques `<name>.tmp.md` → remplacement, avec détection de conflit `expectedModifiedAt`.
- Ne jamais committer `.env`, `*.key` ni le contenu de `./vault`.
