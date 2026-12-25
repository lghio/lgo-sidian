# LGO Sidian — Project Context

## What this app is

A Windows desktop application intended to **replace Obsidian** with a **local-first** Markdown knowledge base. Notes are plain `.md` files stored in a user-owned vault folder (Obsidian-compatible: YAML frontmatter, `[[wiki-links]]`, `![[embeds]]`, backlinks, tags, aliases), never in a proprietary format. The app provides a vault explorer, a Markdown editor with live preview / reading view, full-text search, backlinks, and automatic signed updates — all offline-capable.

The UI is available in English (default) and French; the language is chosen in Settings → Language (same i18n pattern as `lgo-video-shrinker`: `src/js/i18n.js` + `messages.js` + `data-i18n*` attributes).

**Current status (v0.1.0)** : le socle est **implémenté et validé** :
- Cœur Rust partagé (`src-tauri/src/core/`, **aucune dépendance Tauri**) : vault local, lecture/écriture atomique, création, suppression vers la Corbeille, rendu Markdown `comrak` + `[[wiki-links]]`.
- Deux enveloppes au-dessus du même cœur : **Tauri v2 desktop** (`src-tauri/src/lib.rs`, `desktop` feature) et **serveur HTTP `axum`** (`src-tauri/src/bin/server.rs`, `--no-default-features`, utilisé par Docker local et NAS).
- Frontend Vite + CodeMirror 6 unique (`src/`), transporteur dual (`src/js/transport.js`), **4 modes** : `edit` (texte brut, `Ctrl+1`), `live` (Live Preview façon VS Code : le bloc sous le curseur en source, le reste rendu par bloc, `Ctrl+2`), `split` (edit-preview côte à côte avec sync scroll/sélection, `Ctrl+3`), `view` (lecture seule, `Ctrl+4`), barre de formatage + raccourcis (`Ctrl+B/I/`, `Maj+X`), continuation de listes, recherche `Ctrl+F`, autocomplétion `[[` sur les notes du vault, sauvegarde auto + `Ctrl+S`, contrôle de conflit, i18n FR (défaut) / EN.
- Déploiement **Docker local opérationnel** sur le port **3038** (`.\rebuild_local_docker.ps1`), vault monté `./vault`, sans Syncthing : accessible depuis Android via `http://192.168.1.14:3038` (Wi-Fi) ou `http://100.94.5.19:3038` (Tailscale).
- Les tests Rust (12/12), JS (5/5), build Vite et le healthcheck Docker passent. CI/CD GitHub Actions et auto-update signé sont encore à créer.

## Stack

| Layer | Choice |
|---|---|
| Desktop Framework | Tauri v2 (Rust shell + native Windows WebView2), feature `desktop` (défaut) |
| Shared Core | `src-tauri/src/core/` — Rust pur, sans Tauri, réutilisé par le desktop et le serveur HTTP |
| HTTP Shell | `axum` + `tokio` (`src-tauri/src/bin/server.rs`, compiled with `--no-default-features`), token Bearer optionnel via `LGO_SIDIAN_TOKEN` |
| Frontend | HTML5 + Vanilla JS (ES modules) + CodeMirror 6 + CSS design tokens (RGAA / WCAG 2.1 AA), Vite (`src/` → `src-tauri/target/frontend-dist/`), 3 modes `edit` / `split` / `view` |
| Frontend–Backend IPC | `src/js/transport.js` : `@tauri-apps/api` `invoke` en desktop, `fetch('/api/*')` en web |
| Note Storage | Plain `.md` files in the user's vault; atomic writes via `<name>.tmp.md` → `MoveFileExW(MOVEFILE_REPLACE_EXISTING)` (Windows) / `rename` (Unix) |
| Markdown Rendering | Rust `comrak` (GFM, `unsafe_ = false`) + `[[wiki-links]]` / `![[embeds]]` dans `src-tauri/src/core/render.rs` |
| Folder Picker & Shell | `@tauri-apps/plugin-dialog` & `@tauri-apps/plugin-opener` (desktop uniquement) |
| Recycle Bin Deletion | Rust `trash` crate (Corbeille Windows / corbeille système) |
| Docker local | `Dockerfile` (Rust multi-stage) + `frontend/Dockerfile` (Node → nginx) + `docker-compose.yml`, port `3038`, volume `./vault:/app/vault` ; `rebuild_local_docker.ps1` |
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
│   └── modes.test.mjs                 # node --test : 3 modes, i18n, décodage wiki-links
├── src/                               # Frontend Vite partagé (desktop + web)
│   ├── index.html / css/style.css     # Shell, 3 modes, dialogues, design tokens
│   └── js/
│       ├── main.js                    # Orchestration : vault, notes, autosave, modes, liens
│       ├── transport.js               # Dual transport Tauri invoke / HTTP /api/*
│       ├── editor.js                  # CodeMirror 6 + Markdown + Ctrl+S
│       ├── i18n.js / messages.js      # FR (défaut) / EN
│       ├── modes.js / utils.js        # modes edit/split/view, toasts, liens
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
├── docker-compose.yml                 # Local : app + frontend sur port 3038, volume ./vault
├── docker-compose.nas.yml             # NAS : images ghcr.io + token obligatoire
├── .dockerignore / .env.example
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
- **Index dérivé** : SQLite FTS5 (`<appdata>/lgo-sidian/index.db`) est un cache reconstruisable à tout moment depuis les fichiers Markdown (`reindex_vault`) ; la perte de l'index ne perd aucune note.
- **Fenêtre & chemins Windows** : normalisation `\\?\` pour les chemins > 260 caractères (`normalize_path`), affichage sans préfixe (`dunce::simplified`). Les dossiers `.obsidian/`, `.git/` et `.trash/` sont ignorés par défaut et jamais modifiés.
- **Capacités least-privilege** : `src-tauri/capabilities/default.json` n'accorde que les permissions nécessaires (`dialog`, `opener`, `process`, `updater`, fenêtre) ; pas d'accès filesystem sans mesure.
- **Validation stricte côté Rust** : chemins relatifs au vault, taille de note et noms de fichiers validés dans le backend ; ne jamais faire confiance au frontend.
- **Secrets** : jamais lire ou afficher `.env`, `TAURI_SIGNING_PRIVATE_KEY` ou `*.key` ; jamais transmettre le contenu de vaults personnelles en dehors de fixtures isolées.

### Conventions de développement (calquées sur `lgo-video-shrinker`)
- Contrat IPC en **arguments `camelCase`** côté JS → `snake_case` côté Rust (`serde` `camelCase` sur les structures), réponses typées `Result<T, String>`, événements `domaine://action` (`vault://event`, `vault://progress`, `server://log`, `menu://action`).
- Version synchronisée dans 3 fichiers : `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`.
- Porte TNR (`npm test` = `npm run test:tnr`) : `npm run build` + `npm run test:js` (`node --test tests/`) + `cargo test --manifest-path src-tauri/Cargo.toml --lib`, exécutée aussi dans `.github/workflows/release.yml` avant signature et publication.
- Notes de release utilisateur bilingues (EN/FR) dans `src/js/whatsNew.js` ; `CHANGELOG.md` reste le journal technique développeur.
- Après chaque session de modifications importantes, lancer le skill `update-context` pour synchroniser `CONTEXT.md` et `CHANGELOG.md`.

## API & IPC Mapping Reference

Contrat cible défini dans [STACK.md](./STACK.md) (section 4) — **à implémenter** :

| Feature | Tauri v2 Command / Event (`src-tauri/`) |
|---|---|
| App, version & vault info | `invoke('get_app_info')` → `{ version, vaultPath, notesCount, indexedAt }` |
| Choose vault folder | `invoke('browse_vault_directory')` / `@tauri-apps/plugin-dialog` `open({ directory: true })` |
| Open / switch vault | `invoke('open_vault', { path })` → `VaultInfoResponse` |
| Vault tree | `invoke('list_notes', { folder, includeContent })` → `Vec<NoteMeta>` |
| Read a note | `invoke('read_note', { relativePath })` → `NoteContent` |
| Create a note | `invoke('create_note', { folder, title, template })` → `NoteMeta` |
| Save a note (atomic) | `invoke('save_note', { relativePath, content, expectedModifiedAt })` → `NoteMeta` |
| Rename / move | `invoke('rename_note', { relativePath, newRelativePath })` → `NoteMeta` |
| Delete to Recycle Bin | `invoke('delete_note', { relativePath })` |
| Full-text search | `invoke('search_notes', { query, limit })` → `Vec<SearchHit>` |
| Backlinks & links | `invoke('get_backlinks', { relativePath })` → `{ backlinks, outgoing, unresolved }` |
| Resolve wiki-link | `invoke('resolve_link', { fromPath, target })` → `Option<String>` |
| Render Markdown | `invoke('render_markdown', { content, notePath })` → `String` (HTML) |
| Rebuild index | `invoke('reindex_vault')` + `listen('vault://progress')` |
| Recent notes | `invoke('get_recent_notes', { limit })` → `Vec<NoteMeta>` |
| Latest published release | `invoke('get_latest_release_info')` → `{ version, pub_date, notes }` |
| Native menu language | `invoke('set_menu_language', { language })` (`"en"` \| `"fr"`) |
| Vault changes | `listen('vault://event')` (`created` \| `modified` \| `deleted` \| `renamed`) |
| Real-time logs | `listen('server://log')` |
| Native menu actions | `listen('menu://action')` |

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

# Generate Tauri updater Minisign keypair and configure GitHub Secret
npm run setup:keys

# Bump SemVer version, commit, tag vX.Y.Z, push to GitHub, and watch the release workflow
npm run release -- -Version 1.0.0 -Watch

# Rebuild & redémarrer le Docker local (port 3038) + vérification /api/health
.\rebuild_local_docker.ps1                # --no-cache
.\rebuild_local_docker.ps1 -UseCache
.\rebuild_local_docker.ps1 -FrontendOnly
```

## Current capabilities

- ✅ Agents Copilot (Orchestrator, Product Manager, Developer, QA, Deployment) + skills + `STACK.md` / `CONTEXT.md`
- ✅ Cœur Rust partagé : vault local, création/lecture/écriture atomique/suppression Corbeille, rendu Markdown + wiki-links (12 tests Rust)
- ✅ Desktop Tauri v2 : ouverture d'un dossier local comme vault, 3 modes, sauvegarde auto, i18n FR/EN
- ✅ Serveur HTTP `axum` + Docker local opérationnel sur **http://localhost:3038** (LAN `192.168.1.14:3038`, Tailscale `100.94.5.19:3038`)
- ✅ Porte TNR : `npm test` (build Vite + 5 tests JS + 12 tests Rust) et healthcheck Docker

## Next steps

1. Tester l'UI depuis Android (`http://192.168.1.14:3038` en Wi-Fi ou `http://100.94.5.19:3038` via Tailscale) et ajuster l'ergonomie tactile.
2. Durcir l'accès distant : définir `LGO_SIDIAN_TOKEN` dans `.env` et le saisir dans le champ « Token serveur » ; configurer le reverse proxy NAS + Cloudflare Access si utilisé.
3. V2 : sous-dossiers arborescents, recherche FTS5, backlinks, `[[]]` autocomplétion, watcher `notify`, thème clair/sombre.
4. Desktop release : `scripts/release.ps1`, `scripts/setup-updater-keys.ps1`, `.github/workflows/release.yml` et activation de `tauri-plugin-updater`.
