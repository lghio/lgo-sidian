# LGO Sidian — Project Context

## What this app is

A **local-first** Markdown knowledge base intended to **replace Obsidian**. Notes are plain `.md` files stored in a user-owned vault folder (Obsidian-compatible: YAML frontmatter, `[[wiki-links]]`, `![[embeds]]`), never in a proprietary format. The same Rust core and Vite frontend are shipped as a **Tauri v2 Windows desktop app** and as an **HTTP server in Docker** so the vault can be edited from Android without Syncthing.

The UI is available in French (default) and English via the language selector (`src/js/i18n.js` + `messages.js` + `data-i18n*`). Repository: **https://github.com/lghio/lgo-sidian** (public).

**Current status (v0.1.0)** : le socle est **implémenté et validé** :
- Cœur Rust partagé (`src-tauri/src/core/`, **aucune dépendance Tauri**) : vault local, lecture/écriture atomique, création, suppression vers la Corbeille, rendu Markdown `comrak` + `[[wiki-links]]`.
- Deux enveloppes au-dessus du même cœur : **Tauri v2 desktop** (`src-tauri/src/lib.rs`, `desktop` feature) et **serveur HTTP `axum`** (`src-tauri/src/bin/server.rs`, `--no-default-features`, utilisé par Docker local et NAS).
- Frontend Vite + CodeMirror 6 unique (`src/`), transporteur dual (`src/js/transport.js`), **4 modes** : `edit` (texte brut, `Ctrl+1`), `live` (Live Preview façon VS Code : le bloc sous le curseur en source, le reste rendu par bloc, `Ctrl+2`), `split` (edit-preview côte à côte avec sync scroll/sélection, `Ctrl+3`), `view` (lecture seule, `Ctrl+4`), barre de formatage + raccourcis (`Ctrl+B/I/`, `Maj+X`), continuation de listes, recherche `Ctrl+F`, autocomplétion `[[` sur les notes du vault, sauvegarde auto + `Ctrl+S`, contrôle de conflit, i18n FR (défaut) / EN.
- Déploiement **Docker local opérationnel** sur le port **3038** (`.\rebuild_local_docker.ps1`), vault monté `./vault`, sans Syncthing : accessible depuis Android via `http://192.168.1.14:3038` (Wi-Fi) ou `http://100.94.5.19:3038` (Tailscale).
- Dépôt publié sur **https://github.com/lghio/lgo-sidian** (branche `main`, commit initial `a3756dd`).
- TNR complètes : **17/17 tests JS** (dont `tests/formatting.test.mjs`, `tests/livePreview.test.mjs` sur le fichier exemple et `tests/api.test.mjs` contre le Docker local), **12/12 tests Rust**, build Vite et healthcheck Docker. CI/CD GitHub Actions et auto-update signé sont encore à créer.

## Stack

| Layer | Choice |
|---|---|
| Desktop Framework | Tauri v2 (Rust shell + native Windows WebView2), feature `desktop` (défaut) |
| Shared Core | `src-tauri/src/core/` — Rust pur, sans Tauri, réutilisé par le desktop et le serveur HTTP |
| HTTP Shell | `axum` + `tokio` (`src-tauri/src/bin/server.rs`, compiled with `--no-default-features`), token Bearer optionnel via `LGO_SIDIAN_TOKEN` |
| Frontend | HTML5 + Vanilla JS (ES modules) + CodeMirror 6 + CSS design tokens (RGAA / WCAG 2.1 AA), Vite (`src/` → `src-tauri/target/frontend-dist/`), 4 modes `edit` / `live` / `split` / `view`, barre de formatage (`formatting.js`), autocomplétion `[[` (`autocompletion`) |
| Frontend–Backend IPC | `src/js/transport.js` : `@tauri-apps/api` `invoke` en desktop, `fetch('/api/*')` en web |
| Note Storage | Plain `.md` files in the user's vault; atomic writes via `<name>.tmp.md` → `MoveFileExW(MOVEFILE_REPLACE_EXISTING)` (Windows) / `rename` (Unix) |
| Markdown Rendering | Rust `comrak` (GFM, `unsafe_ = false`) + `[[wiki-links]]` / `![[embeds]]` dans `src-tauri/src/core/render.rs` |
| Folder Picker & Shell | `@tauri-apps/plugin-dialog` & `@tauri-apps/plugin-opener` (desktop uniquement) |
| Recycle Bin Deletion | Rust `trash` crate (Corbeille Windows / corbeille système) |
| Docker local | `Dockerfile` (Rust multi-stage) + `frontend/Dockerfile` (Node → nginx) + `docker-compose.yml`, port `3038`, volume `${LGO_SIDIAN_HOST_VAULT:-./vault}:/app/vault` ; `rebuild_local_docker.ps1` |
| Automatic Updates | `tauri-plugin-updater` + `tauri-plugin-process` + Minisign-signed GitHub Releases (`latest.json`) — à activer à la release |
| Installer | Windows NSIS (`currentUser` install mode, passive updater mode) |

## Project structure

```text
lgo-sidian/
├── .github/
│   ├── agents/                        # Custom Copilot agents aligned with Tauri v2 + auto-update
│   │   ├── deployment.agent.md        # Git/GitHub release, signing keys, CI/CD & auto-update delivery specialist
│   │   ├── developer.agent.md         # Implementation & bug-fix specialist (Rust/Tauri, Vite/JS)
│   │   ├── orchestrator.agent.md      # Delivery coordinator across PM, Developer, QA, and Deployment
│   │   ├── product-manager.agent.md   # Requirements, user stories, and acceptance criteria specialist
│   │   └── qa.agent.md                # Non-regression testing (TNR) and verification specialist
│   ├── copilot-instructions.md        # Repository-wide Copilot rules and security constraints
│   ├── prompts/
│   │   └── caveman.prompt.md          # Optional concise-response prompt
│   ├── skills/
│   │   ├── update-context/SKILL.md    # Synchronize CONTEXT.md and CHANGELOG.md
│   │   ├── ipc-contract/SKILL.md      # Procedure for adding/changing Tauri commands & events
│   │   └── tnr/SKILL.md               # Non-regression gate procedure
│   └── workflows/                     # GitHub Actions CI/CD (to be created with the app)
├── PLAN/                              # Version roadmaps (to be created)
├── scripts/
│   └── gen-icons.mjs                  # Génère les icônes PNG/ICO placeholder du bundle
├── tests/
│   ├── modes.test.mjs                 # node --test : 4 modes, i18n, décodage wiki-links
│   ├── formatting.test.mjs            # Formatage, listes, autocomplétion [[, snippets
│   ├── livePreview.test.mjs           # Rendu Live Preview du fichier exemple
│   └── api.test.mjs                   # TNR HTTP Docker (si LGO_SIDIAN_TEST_URL est défini)
├── src/                               # Frontend Vite partagé (desktop + web)
│   ├── index.html / css/style.css     # Shell, 4 modes, barre de formatage, dialogues, tokens
│   └── js/
│       ├── main.js                    # Orchestration : vault, notes, autosave, modes, liens, sync
│       ├── transport.js               # Dual transport Tauri invoke / HTTP /api/*
│       ├── editor.js                  # CodeMirror 6 + keymaps + recherche + autocomplétion
│       ├── formatting.js              # Helpers purs de formatage (testés en TNR)
│       ├── livePreview.js             # Plugin CM6 : bloc actif en source, rendu par bloc
│       ├── i18n.js / messages.js      # FR (défaut) / EN
│       ├── modes.js / utils.js        # modes edit/live/split/view, toasts, liens
├── src-tauri/
│   ├── Cargo.toml / Cargo.lock        # Deux bins : lgo-sidian (desktop), lgo-sidian-server (HTTP)
│   ├── build.rs / tauri.conf.json / capabilities/default.json
│   ├── icons/                         # 32x32.png, 128x128.png, 128x128@2x.png, icon.ico
│   └── src/
│       ├── main.rs / lib.rs           # Entrée desktop + commandes Tauri (feature desktop)
│       ├── core.rs / core/{types,vault,note,render}.rs  # Cœur Rust partagé
│       ├── bin/server.rs              # Serveur axum (/api/*) pour Docker / NAS
│       └── logger.rs                  # Événements server://log
├── Dockerfile                         # Image Rust multi-stage -> lgo-sidian-server
├── frontend/Dockerfile / nginx.conf   # Image Node -> nginx + proxy /api/
├── docker-compose.yml                 # Local : app + frontend sur port 3038, ${LGO_SIDIAN_HOST_VAULT:-./vault}
├── docker-compose.nas.yml             # NAS : images ghcr.io + token obligatoire
├── .dockerignore / .env.example
├── README.md                          # Présentation, démarrage rapide, architecture
├── rebuild_local_docker.ps1           # Rebuild local + contrôle /api/health
├── DOCKER-LOCAL.md                    # Guide Docker local & accès Android
├── package.json / package-lock.json / vite.config.js
├── CHANGELOG.md                       # Chronological change history
├── CONTEXT.md                         # This file — architecture and current implementation context
└── STACK.md                           # Tauri v2 + Markdown vault architecture specification
```

## Latest changes

See [CHANGELOG.md](./CHANGELOG.md) for the chronological history of changes.

## Key implementation decisions

### Non-négociables (architecture & sécurité)
- **Local-first, format ouvert** : la source de vérité est exclusivement les fichiers `.md` du vault ; aucune base propriétaire, aucun compte ni réseau requis pour éditer.
- **Écriture atomique** : `save_note` passe par `<name>.tmp.md` puis renommage atomique ; ne jamais tronquer une note existante sur disque. Le fichier temporaire est supprimé en cas d'échec.
- **Suppression sûre** : `delete_note` utilise `trash::delete` (Corbeille Windows). Aucun chemin de code ne fait de `remove_file`/`remove_dir_all` définitif sur une note utilisateur hors fixtures de test isolées.
- **Pas de base propriétaire en V1** : le vault est parcouru directement depuis les `.md` ; une indexation SQLite FTS5 dérivée et reconstruisable est prévue en V2 (recherche plein texte / backlinks).
- **Fenêtre & chemins Windows** : normalisation `\\?\` pour les chemins > 260 caractères (`normalize_path`), affichage sans préfixe (`dunce::simplified`). Les dossiers `.obsidian/`, `.git/` et `.trash/` sont ignorés par défaut et jamais modifiés.
- **Capacités least-privilege** : `src-tauri/capabilities/default.json` n'accorde que les permissions nécessaires (`dialog`, `opener`, `process`, `updater`, fenêtre) ; pas d'accès filesystem sans mesure.
- **Validation stricte côté Rust** : chemins relatifs au vault, taille de note et noms de fichiers validés dans le backend ; ne jamais faire confiance au frontend.
- **Secrets** : jamais lire ou afficher `.env`, `TAURI_SIGNING_PRIVATE_KEY` ou `*.key` ; jamais transmettre le contenu de vaults personnelles en dehors de fixtures isolées.

### Conventions de développement (calquées sur `lgo-video-shrinker`)
- Contrat dual **Tauri `invoke`** / **HTTP `/api/*`** via `src/js/transport.js`, arguments `camelCase` côté JS → `snake_case` côté Rust (`serde` `camelCase` sur les structures), réponses typées `Result<T, String>`.
- Toute logique métier réside dans `src-tauri/src/core/` **sans import Tauri**, afin d'être partagée par les deux enveloppes.
- Version synchronisée dans 3 fichiers : `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`.
- Porte TNR (`npm test` = `npm run test:tnr`) : `npm run build` + `npm run test:js` (`node --test tests/`) + `cargo test --manifest-path src-tauri/Cargo.toml --lib`. Pour inclure la TNR HTTP contre le Docker local : `$env:LGO_SIDIAN_TEST_URL='http://localhost:3038'; npm test`. Un workflow `.github/workflows/release.yml` est à créer avant la première release.
- `CHANGELOG.md` reste le journal technique développeur ; les notes utilisateur bilingues (`src/js/whatsNew.js`) seront ajoutées avec le menu/à-propos.
- Après chaque session de modifications importantes, lancer le skill `update-context` pour synchroniser `CONTEXT.md` et `CHANGELOG.md`.

## API & IPC Mapping Reference

Contrat défini dans [STACK.md](./STACK.md) (section 4) et **implémenté** dans `src-tauri/src/lib.rs` et `src-tauri/src/bin/server.rs` :

| Feature | Tauri v2 Command (`src-tauri/src/lib.rs`) |
|---|---|
| App, version & default vault | `get_app_info` → `AppInfo` |
| Create default vault (`Bienvenue.md`) | `create_default_vault` → `VaultInfo` |
| Choose / open vault folder | `@tauri-apps/plugin-dialog` `open({ directory: true })` → `open_vault({ path })` → `VaultInfo` |
| Vault tree | `list_notes_cmd` → `Vec<NoteMeta>` |
| Read a note | `read_note_cmd({ relativePath })` → `NoteContent` |
| Create a note | `create_note_cmd({ folder, title })` → `NoteContent` |
| Save a note (atomic + conflit) | `save_note_cmd({ relativePath, content, expectedModifiedAt })` → `NoteContent` |
| Delete to Recycle Bin | `delete_note_cmd({ relativePath })` |
| Render Markdown (GFM + wiki-links) | `render_markdown_cmd({ content })` → `String` (HTML) |
| *(V2)* Recherche/backlinks/watcher/menu natif/updater | `search_notes`, `get_backlinks`, `vault://event`, `menu://action`, `get_latest_release_info` |

### HTTP endpoints (serveur `axum`, même cœur Rust)

| Méthode & chemin | Équivalent Tauri | Notes |
|---|---|---|
| `GET /api/health` | — | `{ status: "ok", service: "lgo-sidian", version }` (sans token) |
| `GET /api/info` | `get_app_info` | Version + racine du vault |
| `GET /api/notes` | `list_notes_cmd` | `VaultInfo` (notes `.md` récursives) |
| `GET /api/notes/{*path}` | `read_note_cmd` | `NoteContent` |
| `POST /api/notes` | `create_note_cmd` | `{ title, folder? }` → 201 |
| `PUT /api/notes/{*path}` | `save_note_cmd` | `{ content, expectedModifiedAt? }`, 409 en cas de conflit |
| `DELETE /api/notes/{*path}` | `delete_note_cmd` | 204, suppression vers la Corbeille |
| `POST /api/render` | `render_markdown_cmd` | `{ content }` → `{ html }` |

Token : `Authorization: Bearer <LGO_SIDIAN_TOKEN>` exigé sur `/api/*` hors `/api/health` quand `LGO_SIDIAN_TOKEN` est défini ; côté web il est saisi dans le champ « Token serveur » (localStorage `serverToken`).

## Common commands

```powershell
# Start Vite + Tauri in development mode with hot reload
npm run tauri dev

# Build frontend bundle only
npm run build

# Run full TNR suite (Vite frontend build + JS tests + Rust unit & E2E tests)
npm test

# JS tests only / Rust backend only
npm run test:js
cargo check --manifest-path src-tauri/Cargo.toml
npm run test:rust

# Build production Windows NSIS installer and signed updater artifacts locally
npm run tauri build

# TNR complète incluant l'API HTTP contre le Docker local (démarre .env / rebuild_local_docker.ps1 avant)
$env:LGO_SIDIAN_TEST_URL = 'http://localhost:3038'; npm test

# (À créer avant la première release desktop) Minisign + release signée
npm run setup:keys
npm run release -- -Version 1.0.0 -Watch

# Rebuild & redémarrer le Docker local (port 3038) + vérification /api/health
.\rebuild_local_docker.ps1                # --no-cache
.\rebuild_local_docker.ps1 -UseCache
.\rebuild_local_docker.ps1 -FrontendOnly
```

## Current capabilities

- ✅ Agents Copilot (Orchestrator, Product Manager, Developer, QA, Deployment) + skills + `STACK.md` / `CONTEXT.md`
- ✅ Cœur Rust partagé : vault local, création/lecture/écriture atomique/suppression Corbeille, rendu Markdown + wiki-links (12 tests Rust)
- ✅ Desktop Tauri v2 : ouverture d'un dossier local comme vault, 4 modes, barre de formatage, autocomplétion `[[`, sauvegarde auto, i18n FR/EN
- ✅ Serveur HTTP `axum` + Docker local opérationnel sur **http://localhost:3038** (LAN `192.168.1.14:3038`, Tailscale `100.94.5.19:3038`), `LGO_SIDIAN_HOST_VAULT` pour monter un vault existant sur D:/E:
- ✅ Dépôt GitHub public : https://github.com/lghio/lgo-sidian (`main` @ `a3756dd`), `.gitignore` vérifié
- ✅ Porte TNR : `npm test` (build Vite + 14 tests JS + 12 tests Rust) et TNR HTTP Docker avec `LGO_SIDIAN_TEST_URL`

## Next steps

1. Configurer `LGO_SIDIAN_HOST_VAULT` vers le vault `mon_vault` (D: ou E:) et `LGO_SIDIAN_TOKEN` pour l'accès distant.
2. Tester l'UI depuis Android (`http://192.168.1.14:3038` en Wi-Fi ou `http://100.94.5.19:3038` via Tailscale) et ajuster l'ergonomie tactile.
3. V2 : arborescence de sous-dossiers, recherche FTS5, backlinks, watcher `notify`, thème sombre, menu natif & à-propos.
4. Desktop release : `scripts/release.ps1`, `scripts/setup-updater-keys.ps1`, `.github/workflows/release.yml` et activation de `tauri-plugin-updater`.
