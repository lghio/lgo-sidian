# Déploiement Docker local — LGO Sidian

## Objectif

Exécuter **le même cœur Rust et le même frontend** que l'application desktop dans un conteneur Docker local, afin d'éditer le vault depuis un navigateur (PC, Android, Tailscale, ou NAS derrière nginx/Cloudflare) **sans Syncthing** ni copie des fichiers : le serveur `axum` lit/écrit directement le dossier monté.

## Fichiers clés

| Fichier | Rôle |
|---|---|
| `Dockerfile` | Image Rust multi-stage : `cargo build --release --no-default-features --features server --bin lgo-sidian-server` → `debian:bookworm-slim`, écoute sur `[IP_ADDRESS]:8000` |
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
| `LGO_SIDIAN_WATCH_POLL_SECONDS` | vide (`10` dans `docker-compose.yml`) | Rescan périodique du vault, entier de 1 à 60. Sous Docker Desktop Windows, les modifications faites côté Windows n'émettent aucun événement inotify : sans cette valeur, l'arborescence, les liens entrants et la note ouverte ne suivent qu'après le contrôle de 15 s. Le parcours se fait hors du verrou d'index, mais il sollicite le disque à chaque passage (~5 s pour 8 000 fichiers sur un montage Windows) : éviter une valeur trop basse sur un gros vault. Valeur invalide : arrêt au démarrage |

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
| `PUT /api/notes/{*path}` | `save_note_cmd` | Écriture atomique (`{ content, expectedModifiedAt?, expectedRevision?, expectedRoot? }`) |
| `DELETE /api/notes/{*path}` | `delete_note_cmd` | Suppression vers la Corbeille / corbeille du système |
| `GET /api/vault/folders?expectedRoot=…` | `list_folders_cmd` | `string[]` de dossiers publics physiques, dossiers vides inclus et `""` pour la racine |
| `POST /api/vault/folders?expectedRoot=…` | `create_folder_cmd` | `{ parent, name }` → `201` avec chemin relatif ; `400` nom/parent invalide, `404` parent absent, `409` collision ou vault changé |
| `GET /api/dashboard?expectedRoot=…` | `list_dashboard_cmd` | Catalogue `{ folders, files }` en lecture seule : métadonnées publiques, tags, propriétés YAML et compteurs de liens ; détails dans [STACK.md](./STACK.md#43-http-api-serveur-axum) |
| `POST /api/vault/move-note?expectedRoot=…` | `move_note_cmd` | `{ relativePath, folder, expectedRevision }` → `{ note, bookmarks }` ; `409` si conflit, destination occupée ou vault différent |
| `GET /api/diagrams` | `list_diagrams_cmd` | `[{ relativePath }]` pour les fichiers `.excalidraw` et `.drawio` |
| `POST /api/diagrams` | `create_diagram_cmd` | `{ relativePath, content }` → `201 { relativePath, content, revision }` ; aucun écrasement |
| `GET /api/diagrams/{*path}` | `read_diagram_cmd` | `{ relativePath, content, revision }` |
| `PUT /api/diagrams/{*path}` | `save_diagram_cmd` | `{ content, expectedRevision }` → même objet ; `409` si la révision a changé |
| `POST /api/render` | `render_markdown_cmd` | `{ content, sourcePath? }` → `{ html }` ; `sourcePath` active le rendu des embeds de notes |
| `GET /api/links/backlinks?target=…` | `get_backlinks_cmd` | `[{ source, line, alias? }]` ; `[]` sans résultat, `404 note_not_found`, `400 invalid_link_target` |
| `GET /api/vault/events?since=N` | `vault://event` | Long-poll authentifiable → `{ cursor, events: [{ kind, path, rootPath }], resync }` |
| `GET /api/preferences` | `load_preferences_cmd` | `{ sidebarWidth }` pour l'identité authentifiée, défaut si absent/corrompu ; `403 identity_required` sans identité |
| `PUT /api/preferences` | `save_preferences_cmd` | Validation stricte de `{ sidebarWidth }` (160..480) et écriture atomique `<64hex>.json` |
| `POST /api/search` | `search_notes_cmd` | `{ query, limit? }` ; recherche lexicale floue bornée, résultats et extraits structurés, authentification Bearer réutilisée |
| `POST /api/tasks/query` | `query_tasks_cmd` | `{ query }` → résultats Tasks ; la surveillance du vault tient le cache à jour |
| `POST /api/reindex` | `reindex_vault_cmd` | Reconstruction manuelle de l’index dérivé ; `{ notesIndexed, indexedAt }` |
| `GET /api/bookmarks` | `list_bookmarks_cmd` | `{ bookmarks: string[] }` ; favoris persistés dans `<vault>/.lgo-sidian/bookmarks.json` |
| `POST /api/bookmarks/toggle` | `toggle_bookmark_cmd` | Bascule un favori (`{ relativePath }`) et retourne `{ bookmarks }` ; `404` si la note n’existe pas |

Les nouvelles routes V2 sont disponibles dans le code local, pas dans la release v0.2.4. Aucune nouvelle variable Compose n'est requise. Pour le long-poll, réutiliser le `cursor` côté client et relister si `resync` vaut `true`. Ne pas mettre `/api/vault/events` en cache ; la même politique Bearer que pour les notes s'applique. Les notifications dépendent du système de fichiers : lorsqu'un montage ne propage pas un événement natif, le parcours périodique n'observe que les changements de métadonnées.

Pour déplacer une note, utiliser `rootPath` de `GET /api/notes` comme `expectedRoot` et `revision` de la dernière lecture/sauvegarde comme `expectedRevision`. Les deux routes du vault suivent le même middleware Bearer. Si un montage Linux, notamment un dossier Windows monté par Docker Desktop, refuse `renameat2(RENAME_NOREPLACE)`, le serveur crée un lien physique sans écraser de fichier puis envoie l’ancien chemin à la corbeille du conteneur. Si cette dernière étape échoue, `MOVE_PARTIAL` signale que la destination existe et que les deux chemins doivent être vérifiés. Pas de déplacement entre systèmes de fichiers. `bookmarks: null` indique une migration de favori indisponible après déplacement effectif.

Le Dashboard et la création de dossier vérifient aussi `rootPath` et suivent le même middleware Bearer. Ne pas mettre le catalogue en cache dans un proxy : il contient notamment des propriétés du frontmatter. Aucune variable ni aucun montage Docker supplémentaire. Les dictionnaires du correcteur sont servis comme ressources locales du bundle, sans service externe.

Les diagrammes utilisent la même authentification Bearer. Leur contenu natif est limité à **2 Mio UTF-8** ; seul `/api/diagrams` et ses sous-chemins acceptent un corps JSON jusqu’à `13m` dans nginx (pour l’échappement JSON). Un proxy supplémentaire avec une limite plus basse doit l’ajuster **uniquement** sur cette route si nécessaire. Servir `/excalidraw-assets/` et `/drawio/v33.0.9/` sur la même origine. Ne pas appliquer `X-Frame-Options: DENY` à la seule page `frame.html` de l’éditeur : nginx l’autorise uniquement dans une iframe de même origine. Aucun CORS, service draw.io ou Internet au runtime ; un build sans cache a besoin de l’archive upstream, vérifiée par SHA-256. Les licences sont copiées avec le runtime.

Le test de parcours graphique se lance avec `python tests/drawio-browser.py` après `npm run build` (Playwright Python et Edge). Il sert le build sur un port loopback éphémère, utilise uniquement des données synthétiques et interdit les requêtes vers d’autres origines.

## TNR HTTP sur fixture isolée

Ces tests provoquent des créations, modifications et suppressions sur disque. Les lancer avec le binaire **serveur natif**, pas contre le Docker local habituel. `tests/api.test.mjs` vérifie, avant toute mutation, l'origine loopback numérique, l'authentification et l'égalité entre la racine renvoyée par le serveur et le vault temporaire vide. Pour les diagrammes, le test du `413` envoie exactement un octet au-delà de la limite HTTP : si le client transmet encore des données au moment du rejet, le serveur natif peut fermer la connexion avant que le client ne lise la réponse.

Dans un terminal PowerShell jetable, compiler le serveur puis démarrer une fixture neuve sous le répertoire temporaire système :

```powershell
cargo build --locked --manifest-path src-tauri/Cargo.toml --no-default-features --features server --bin lgo-sidian-server
if ($LASTEXITCODE -ne 0) { throw 'Compilation du serveur en échec' }
$fixture = Join-Path ([IO.Path]::GetTempPath()) ("lgo-sidian-http-" + [Guid]::NewGuid().ToString('N'))
$env:LGO_SIDIAN_VAULT = Join-Path $fixture 'vault'
$env:LGO_SIDIAN_CONFIG_DIR = Join-Path $fixture 'preferences'
$env:LGO_SIDIAN_INDEX_DIR = Join-Path $fixture 'index'
$env:LGO_SIDIAN_BIND = '127.0.0.1:18000' # Choisir un port libre.
$env:LGO_SIDIAN_REQUIRE_AUTH = '1'
$env:LGO_SIDIAN_TOKENS = ''
$env:LGO_SIDIAN_TOKEN = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
$env:LGO_SIDIAN_TEST_TOKEN = $env:LGO_SIDIAN_TOKEN
$env:LGO_SIDIAN_TEST_URL = "http://$env:LGO_SIDIAN_BIND"
$server = Start-Process -FilePath '.\src-tauri\target\debug\lgo-sidian-server.exe' -PassThru -NoNewWindow
try {
    $healthy = $false
    for ($i = 0; $i -lt 30; $i++) {
        if ($server.HasExited) { throw 'Serveur de fixture arrêté' }
        try {
            $health = Invoke-RestMethod "$env:LGO_SIDIAN_TEST_URL/api/health" -TimeoutSec 1
            if ($health.status -eq 'ok') { $healthy = $true; break }
        } catch { Start-Sleep -Milliseconds 200 }
    }
    if (!$healthy -or $server.HasExited) { throw 'Fixture HTTP indisponible' }
    $env:LGO_SIDIAN_TEST_VAULT = (Resolve-Path -LiteralPath $env:LGO_SIDIAN_VAULT).Path
    node --test tests/api.test.mjs
    if ($LASTEXITCODE -ne 0) { throw 'TNR HTTP en échec' }
} finally {
    if (!$server.HasExited) { Stop-Process -Id $server.Id }
}
```

Fermer le terminal de test et nettoyer uniquement le répertoire temporaire de cette fixture. Sans `LGO_SIDIAN_TEST_URL`, les scénarios HTTP sont ignorés par `npm test`.

## Sécurité

- Le serveur Rust n'écoute que sur le réseau interne Compose ; seul nginx est publié sur `LGO_SIDIAN_PORT`.
- Aucun HTML brut n'est injecté lors du rendu Markdown (comrak `unsafe_ = false`).
- Traversée de chemins (`..`), chemins absolus et liens symboliques sortant du vault bloqués dans `core/note.rs`.
- Écritures atomiques `<name>.tmp.md` → remplacement, avec détection de conflit `expectedModifiedAt`.
- L’index de recherche contient des dérivés du contenu et doit être protégé comme le vault. Il est reconstruisable sans modifier les `.md` ; les extraits sont renvoyés en segments texte/`match`, jamais en HTML à injecter.
- Ne jamais committer `.env`, `*.key` ni le contenu de `./vault`.