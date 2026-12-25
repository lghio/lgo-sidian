# LGO Sidian — Target Stack (Tauri v2 + Markdown Vault + Auto-Update)

## 1. Executive Summary

**LGO Sidian** est une application de gestion de notes conçue pour remplacer **Obsidian** avec une architecture **local-first** : les notes restent des fichiers **Markdown en texte brut** dans un dossier choisi par l'utilisateur (vault), sans format propriétaire ni dépendance cloud. Elle reprend l'architecture de **lgo-video-shrinker** : **Tauri v2 (Rust + Windows WebView2)**, frontend **Vite + HTML/vanilla JS/CSS** sans framework UI, capacités least-privilege, TNR systématiques et mises à jour automatiques signées via GitHub Releases.

**V1 implémenté** : un **cœur Rust partagé sans Tauri** (`src-tauri/src/core/`) surmonté de deux enveloppes — la fenêtre **Tauri v2** (`desktop`, feature par défaut) et un **serveur HTTP `axum`** (`lgo-sidian-server`, `--no-default-features`) utilisé par le **Docker local** et le NAS. Le même frontend Vite sert les 4 modes **edit / live (Live Preview) / edit-preview (split) / view** via `src/js/transport.js` (`invoke` ou `fetch('/api/*')`), permettant d'éditer le vault depuis Android sans Syncthing (Tailscale ou reverse proxy nginx/Cloudflare).

| Metric | Obsidian (Electron) | Target Stack (Tauri v2 + Rust) |
| :--- | :--- | :--- |
| **Runtimes Shipped** | Electron + Chromium + Node.js | Native Rust binary + OS WebView2 |
| **Installer Size** | ~100–150 MB | ~10–15 MB |
| **Startup Time** | 2–5 s | < 0.5 s (instant native launch) |
| **Frontend–Backend Comm** | Electron IPC + Node fs | Tauri IPC (`invoke` commands + `emit`/`listen` events) |
| **Note Storage** | Markdown files + proprietary `.obsidian/` workspace | Plain `.md` files in user-owned vault + rebuildable SQLite index in app data dir |
| **Markdown Rendering & Index** | JS (CodeMirror + Dataview engines) | Rust `comrak` + `rusqlite` FTS5 (wiki-links, backlinks, full-text search) |
| **File Deletion** | Permanent / OS dependent | Rust `trash` crate (native Windows Recycle Bin) |
| **Auto-Update** | Manual installer | `tauri-plugin-updater` + Minisign-signed GitHub Releases (`latest.json`) |

---

## 2. Target Architecture

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                      Windows Desktop Window (WebView2)                  │
│  ┌───────────────────────────────────────────────────────────────────┐  │
│  │ Frontend UI (Vanilla JS ES modules + CodeMirror 6 + CSS tokens)   │  │
│  │  • Vault explorer (file tree, favourites, recent notes)           │  │
│  │  • Markdown editor + live preview / reading view                 │  │
│  │  • Wiki-link autocomplete, backlinks pane, graph view (v2)        │  │
│  │  • Full-text search, command palette, settings & update banner    │  │
│  │  • i18n EN/FR (data-i18n*), RGAA / WCAG 2.1 AA palette            │  │
│  └───────────────┬───────────────────────────────────▲───────────────┘  │
└──────────────────┼───────────────────────────────────┼──────────────────┘
                   │ Tauri invoke      │ HTTP /api/* (fetch)
                   ▼                   ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                    Shared Rust Core (`src-tauri/src/core/`)             │
│  • Zéro dépendance Tauri : réutilisé par desktop ET serveur HTTP        │
│  • Vault manager: open/validate root, Windows long paths (\\?\), ignore  │
│    rules (.git, .obsidian optionnel, .trash)                             │
│  • Note engine: atomic writes (<name>.tmp.md -> replace), frontmatter    │
│    YAML, comrak Markdown -> HTML, [[wiki-links]] & ![[embeds]]           │
│  • File operations: create/save/delete via `trash` Recycle Bin          │
└──────────────────┬───────────────────────────────────┬──────────────────┘
                   │                                   │
      ┌────────────┴──────────────┐      ┌─────────────┴──────────────────┐
      │ Desktop shell (Tauri v2)  │      │ HTTP shell (axum, Docker/NAS)  │
      │ • dialog, opener, updater │      │ • Bearer token, CORS inverse   │
      │ • NSIS + auto-update      │      │ • nginx proxy /api/            │
      └────────────┬──────────────┘      └─────────────┬──────────────────┘
                   │ Plain .md files                   │ HTTPS Check
                   ▼                                   ▼
      ┌─────────────────────────┐         ┌─────────────────────────┐
      │ User-Owned Vault        │         │ GitHub Releases         │
      │  • notes/*.md           │         │  • latest.json          │
      │  • attachments/         │         │  • *.nsis.zip / .exe    │
      │  • .obsidian/ (lu/ignoré)│        │  • *.sig (minisign)     │
      └─────────────────────────┘         └─────────────────────────┘
```

---

## 3. Technology Stack Breakdown

### 3.1 Frontend Layer (`src/`)
- **Markup & Styling**: HTML5 + CSS design tokens (RGAA / WCAG 2.1 AA, contraste ≥ 4.5:1, focus visible 3 px, pas d'information portée par la couleur seule), sans Bootstrap ni framework UI.
- **Editor**: **CodeMirror 6** (`@codemirror/state`, `@codemirror/view`, `@codemirror/lang-markdown`, `@codemirror/language`, `@codemirror/commands`) pour l'édition Markdown, la sélection de blocs, l'annulation et les raccourcis clavier ; rendu de prévisualisation fourni par le backend Rust.
- **Bundler**: **Vite** (`root: src`, `outDir: ../src-tauri/target/frontend-dist/`, port `1420`, HMR en dev).
- **Client SDK**:
  - `@tauri-apps/api` (`core.invoke`, `event.listen`).
  - `@tauri-apps/plugin-dialog` (sélection de dossier de vault, dialogue de sauvegarde).
  - `@tauri-apps/plugin-opener` (ouvrir une pièce jointe / révéler dans l'Explorateur).
  - `@tauri-apps/plugin-updater` & `@tauri-apps/plugin-process` (vérification, téléchargement, installation et redémarrage).

### 3.2 Backend Layer (`src-tauri/`)
- **Framework**: **Tauri v2** (`tauri = { version = "2", features = [...] }`).
- **Core Rust Crates**:
  - `serde` / `serde_json` / `serde_yaml` — contrat IPC (`camelCase`), métadonnées et frontmatter YAML.
  - `tokio` — runtime async pour le watcher, l'indexation incrémentale et les commandes non bloquantes.
  - `walkdir` — parcours récursif du vault avec gestion des chemins longs Windows (`\\?\`).
  - `notify` — surveillance des fichiers du vault (debounce, éditions externes, créations/suppressions).
  - `comrak` — rendu Markdown (GFM, tables, code fences) vers HTML sain (échappement activé, pas d'HTML brut non fiable par défaut).
  - `rusqlite` (feature `bundled`, FTS5) — index local des notes, recherche plein texte, liens entrants/sortants, entièrement reconstruisable depuis les `.md`.
  - `chrono` — dates de création/modification et tri.
  - `dunce` / `normalize-path` — normalisation des chemins Windows et suppression du préfixe `\\?\` pour l'affichage.
  - `trash` — suppression vers la **Corbeille Windows** (jamais `remove_file` sur une note utilisateur).
  - `tauri-plugin-dialog`, `tauri-plugin-opener`, `tauri-plugin-updater`, `tauri-plugin-process`.

### 3.3 Data & Storage Architecture
- **Source de vérité** : uniquement les fichiers `.md` du vault utilisateur. L'index SQLite (`<appdata>/lgo-sidian/index.db`) est un **cache dérivé** : il peut être supprimé et reconstruit à tout moment (`reindex_vault`) sans perte de données.
- **Écriture atomique** : `save_note` écrit dans `<name>.tmp.md` dans le même dossier, puis renomme de façon atomique vers `<name>.md` ; en cas d'échec, le temporaire est supprimé. Un fichier existant n'est jamais tronqué sur disque.
- **Conflits externes** : le watcher détecte les modifications hors de l'app ; si la note est ouverte avec des changements non enregistrés, le frontend propose « Recharger » / « Conserver mes modifications » (sans écraser silencieusement).
- **Compatibilité Obsidian** : frontmatter YAML (`title`, `tags`, `aliases`, `created`, `updated`), `[[Note]]`, `[[Note|Alias]]`, `[[Note#Section]]`, `![[Image.png]]`, dossiers `.obsidian` ignorés par défaut (jamais modifiés).

---

## 4. IPC Contract (Commands & Events)

### 4.1 Tauri Commands (`invoke`)

| Feature | Tauri Command (`#[tauri::command]`) | Arguments | Return Type |
| :--- | :--- | :--- | :--- |
| App info & version | `get_app_info` | None | `{ version, vaultPath, notesCount, indexedAt }` |
| Choose vault folder | `browse_vault_directory` | None | `Option<String>` |
| Open / switch vault | `open_vault` | `path: String` | `VaultInfoResponse` |
| Vault tree & notes | `list_notes` | `folder: Option<String>, includeContent: Option<bool>` | `Vec<NoteMeta>` |
| Read a note | `read_note` | `relativePath: String` | `NoteContent { path, content, frontmatter, modifiedAt }` |
| Create a note | `create_note` | `folder: Option<String>, title: String, template: Option<String>` | `NoteMeta` (refuse l'écrasement) |
| Save a note (atomic) | `save_note` | `relativePath: String, content: String, expectedModifiedAt: Option<String>` | `NoteMeta` |
| Rename / move | `rename_note` | `relativePath: String, newRelativePath: String` | `NoteMeta` (met à jour les wiki-links si activé) |
| Delete to Recycle Bin | `delete_note` | `relativePath: String` | `Result<(), String>` (`trash::delete`) |
| Full-text search | `search_notes` | `query: String, limit: Option<usize>` | `Vec<SearchHit>` (FTS5 + snippet) |
| Backlinks & links | `get_backlinks` | `relativePath: String` | `{ backlinks, outgoing, unresolved }` |
| Resolve wiki-link | `resolve_link` | `fromPath: String, target: String` | `Option<String>` |
| Render Markdown | `render_markdown` | `content: String, notePath: String` | `String` (HTML) |
| Rebuild index | `reindex_vault` | None | `IndexStatus` (streams `vault://progress`) |
| Recent notes | `get_recent_notes` | `limit: Option<usize>` | `Vec<NoteMeta>` |
| Latest published release | `get_latest_release_info` | None | `{ version, pub_date, notes }` |
| Native menu language | `set_menu_language` | `language: String` (`"en"` \| `"fr"`) | `Result<(), String>` |

### 4.2 Tauri Events (`emit` / `listen`)

| Event Name | Payload Structure |
| :--- | :--- |
| `vault://event` | `{ kind: "created" \| "modified" \| "deleted" \| "renamed", path, old_path?, source: "watcher" \| "app" }` |
| `vault://progress` | `{ stage: "scan" \| "index", current, total, current_file }` |
| `server://log` | `{ level: "INFO" \| "ERROR" \| "PROGRESS" \| "SUCCESS", msg: String }` |
| `menu://action` | `"about"` \| `"changelog"` \| `"new_note"` \| `"search"` \| `"reindex"` |

---

## 5. Automatic Update Architecture

Identique à **lgo-video-shrinker** :

1. **Release Publication** : bump de version synchronisé dans `package.json`, `src-tauri/tauri.conf.json` et `src-tauri/Cargo.toml`, tag `vX.Y.Z`, GitHub Actions `tauri-apps/tauri-action` sur `windows-latest` (TNR gate → build NSIS → signature Minisign → publication de `latest.json`).
2. **Startup Check** : `@tauri-apps/plugin-updater` `check()` interroge `https://github.com/lghio/lgo-sidian/releases/latest/download/latest.json`.
3. **Notification & One-Click Update** : bandeau « 🔔 Nouvelle version disponible (vX.Y.Z) » → `downloadAndInstall(progressCallback)`, vérification `.sig`, aucun `save_note` en vol, puis `relaunch()` via `@tauri-apps/plugin-process`.
4. **Sécurité** : clé publique Minisign dans `src-tauri/tauri.conf.json` (`plugins.updater.pubkey`), clé privée uniquement dans les GitHub Actions Secrets (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`).

---

## 6. Target Repository Structure

```text
lgo-sidian/
├── .github/
│   ├── agents/
│   │   ├── orchestrator.agent.md
│   │   ├── product-manager.agent.md
│   │   ├── developer.agent.md
│   │   ├── qa.agent.md
│   │   └── deployment.agent.md
│   ├── copilot-instructions.md
│   ├── prompts/
│   │   └── caveman.prompt.md
│   ├── skills/
│   │   ├── update-context/SKILL.md
│   │   ├── ipc-contract/SKILL.md
│   │   └── tnr/SKILL.md
│   └── workflows/
│       └── release.yml                # TNR gate + NSIS signé + latest.json
├── PLAN/                              # Roadmaps et plans de livraison par version
├── scripts/
│   ├── gen-icons.mjs                  # Icônes PNG/ICO du bundle
│   ├── release.ps1                    # Vérification TNR, bump SemVer, commit, tag, push & watch
│   └── setup-updater-keys.ps1         # Génération Minisign + pubkey + GitHub Secret
├── tests/                             # node --test (modes, i18n, contrats)
├── src/                               # Frontend Vite partagé (desktop + web)
│   ├── index.html / css/style.css     # 4 modes, barre de formatage, dialogues, tokens RGAA
│   └── js/
│       ├── main.js / transport.js     # Orchestration + transport dual invoke / fetch
│       ├── editor.js                  # CodeMirror 6, keymaps, recherche, autocomplétion [[
│       ├── formatting.js / livePreview.js  # Helpers de formatage + plugin Live Preview
│       └── modes.js / i18n.js / messages.js / utils.js
├── src-tauri/                         # Rust : cœur partagé + 2 shells
│   ├── Cargo.toml / Cargo.lock / build.rs / tauri.conf.json
│   ├── capabilities/default.json      # Permissions least-privilege
│   ├── icons/
│   └── src/
│       ├── core.rs / core/{types,vault,note,render}.rs  # Cœur sans Tauri
│       ├── main.rs / lib.rs / logger.rs                # Shell Tauri (feature desktop)
│       └── bin/server.rs                              # Shell HTTP axum (--no-default-features)
├── Dockerfile                         # Build Rust -> debian-slim, lgo-sidian-server
├── frontend/Dockerfile / nginx.conf   # Build Vite -> nginx, proxy /api/
├── docker-compose.yml                 # Local : app + frontend, port 3038, volume ./vault
├── docker-compose.nas.yml             # NAS : images ghcr.io + token obligatoire
├── .dockerignore / .env.example
├── rebuild_local_docker.ps1           # Rebuild local + healthcheck /api/health
├── DOCKER-LOCAL.md                    # Guide Docker local & accès Android
├── .gitignore
├── package.json / package-lock.json   # Vite, Tauri CLI, scripts TNR & release
├── vite.config.js
├── CHANGELOG.md                       # Historique technique chronologique
├── CONTEXT.md                         # État documenté du projet
└── STACK.md                           # Cette spécification d'architecture
```
