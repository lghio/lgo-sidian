# LGO Sidian — Stack technique (Tauri v2 + Markdown Vault + Auto-Update)

## 1. Executive Summary

**LGO Sidian** est une application de gestion de notes conçue pour remplacer **Obsidian** avec une architecture **local-first** : les notes restent des fichiers **Markdown en texte brut** dans un dossier choisi par l'utilisateur (vault), sans format propriétaire ni dépendance cloud. Elle reprend l'architecture de **lgo-video-shrinker** : **Tauri v2 (Rust + Windows WebView2)**, frontend **Vite + HTML/vanilla JS/CSS** sans framework UI, capacités least-privilege, TNR systématiques et mises à jour automatiques signées via GitHub Releases.

**État actuel (v0.2.3)** : un **cœur Rust partagé sans Tauri** (`src-tauri/src/core/`) surmonté de deux enveloppes — la fenêtre **Tauri v2** (`desktop`, feature par défaut) et un **serveur HTTP `axum`** (`lgo-sidian-server`, `--no-default-features --features server`) utilisé par le **Docker local** et le NAS. Le même frontend Vite sert les 4 modes **edit / live (Live Preview) / edit-preview (split) / view** via `src/js/transport.js` (`invoke` ou `fetch('/api/*')`), permettant d'éditer le vault depuis Android sans Syncthing (Tailscale ou reverse proxy nginx/Cloudflare). Une split bar verticale persiste la largeur globale de la sidebar par identité/runtime, avec cache local de secours.

| Metric | Obsidian (Electron) | Target Stack (Tauri v2 + Rust) |
| :--- | :--- | :--- |
| **Runtimes Shipped** | Electron + Chromium + Node.js | Native Rust binary + OS WebView2 |
| **Installer Size** | ~100–150 MB | ~10–15 MB |
| **Startup Time** | 2–5 s | < 0.5 s (instant native launch) |
| **Frontend–Backend Comm** | Electron IPC + Node fs | Tauri IPC (`invoke` commands) en desktop, `fetch('/api/*')` en web |
| **Note Storage** | Markdown files + proprietary `.obsidian/` workspace | Plain `.md` files in user-owned vault + rebuildable SQLite index in app data dir |
| **Markdown Rendering & Index** | JS (CodeMirror + Dataview engines) | Rust `comrak` + `rusqlite` FTS5 (wiki-links, full-text fuzzy search) |
| **File Deletion** | Permanent / OS dependent | Rust `trash` crate (native Windows Recycle Bin) |
| **Auto-Update** | Manual installer | `tauri-plugin-updater` + Minisign-signed GitHub Releases (`latest.json`) |

---

## 2. Architecture

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                      Windows Desktop Window (WebView2)                  │
│  ┌───────────────────────────────────────────────────────────────────┐  │
│  │ Frontend UI (Vanilla JS ES modules + CodeMirror 6 + CSS tokens)   │  │
│  │  • Vault explorer (arborescence, favoris, fichiers récents)        │  │
│  │  • Markdown editor + live preview / reading view (4 modes)        │  │
│  │  • Wiki-link autocomplete, recherche floue Ctrl/Cmd+Maj+F         │  │
│  │  • Split bar verticale, sélection vault, bannière de mise à jour  │  │
│  │  • i18n EN/FR (data-i18n*), RGAA / WCAG 2.1 AA palette            │  │
│  └───────────────┬───────────────────────────────────▲───────────────┘  │
└──────────────────┼───────────────────────────────────┼──────────────────┘
                   │ Tauri invoke      │ HTTP /api/* (fetch)
                   ▼                   ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                    Shared Rust Core (`src-tauri/src/core/`)             │
│  • Zéro dépendance Tauri : réutilisé par desktop ET serveur HTTP        │
│  • Vault manager: open/validate root, chemins Windows, ignore rules      │
│    (.git, .obsidian, .trash, .lgo-sidian), garde `expectedRoot`          │
│  • Note engine: écriture atomique (*.tmp.md -> MoveFileExW/rename),      │
│    lecture, création, déplacement sans écrasement, suppression `trash`  │
│  • Markdown: comrak Markdown -> HTML sûr (GFM, frontmatter retiré),      │
│    [[wiki-links]] & ![[embeds]]                                          │
│  • Search: SQLite FTS5 + index inversé + distance OSA (sans IA)          │
│  • Préférences strictes `{ sidebarWidth }`, écriture atomique, SHA-256   │
│  • Bookmarks `<vault>/.lgo-sidian/bookmarks.json`                        │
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
      │  • attachments/         │         │  • *-setup.exe          │
      │  • .lgo-sidian/         │         │  • *.sig (minisign)     │
      │  • .obsidian/ (lu/ignoré)│        │                         │
      └─────────────────────────┘         └─────────────────────────┘
```

---

## 3. Technology Stack Breakdown

### 3.1 Frontend Layer (`src/`)
- **Markup & Styling**: HTML5 + CSS design tokens (RGAA / WCAG 2.1 AA, contraste ≥ 4.5:1, focus visible 3 px, pas d'information portée par la couleur seule), sans Bootstrap ni framework UI.
- **Editor**: **CodeMirror 6** (`@codemirror/state`, `@codemirror/view`, `@codemirror/lang-markdown`, `@codemirror/language`, `@codemirror/commands`, `@codemirror/autocomplete`, `@codemirror/search`, `@lezer/highlight`) pour l'édition Markdown, la sélection de blocs, l'annulation, la recherche `Ctrl+F`, l'autocomplétion `[[` et les raccourcis clavier ; rendu de prévisualisation fourni par le backend Rust.
- **Bundler**: **Vite 6** (`root: src`, `outDir: ../src-tauri/target/frontend-dist/`, port strict `1420`, HMR en dev).
- **Client SDK** (déclarés dans `package.json`) :
  - `@tauri-apps/api` (`core.invoke`).
  - `@tauri-apps/plugin-dialog` (sélection de dossier de vault via `open({ directory: true })` dans `main.js`).
  - `@tauri-apps/plugin-opener` (ouverture d'éléments externes).
  - `@tauri-apps/plugin-updater` & `@tauri-apps/plugin-process` (imports dynamiques desktop uniquement, vérification/téléchargement/installation/redémarrage).
- **Modules JS**: `main.js` (orchestration, états, vues), `transport.js` (invoke, événements Tauri, fetch et long-poll HTTP), `editor.js`, `formatting.js`, `livePreview.js`, `modes.js`, `sidebar.js`, `search.js`, `bookmarks.js`, `noteSelection.js`, `vaultTransition.js`, `updater.js`, `i18n.js`, `messages.js`, `utils.js`. Le lot V2 local ajoute `backlinks.js`, `embeds.js`, `quickSwitcher.js`, `vaultWatcher.js` et `nativeMenu.js`. Le lot V6 ajoute `detailPanel.js` (zone de détail à droite, registre de blocs), `tableToolbar.js` (bande d’outils tableau), `thumbnails.js` (miniatures paresseuses partagées Dashboard / vue Diagrammes, lues via `readAttachment` existant) et `diagrams/closeGuard.js` (Enregistrer / Ne pas enregistrer / Annuler) ; aucune commande IPC ni route HTTP nouvelle pour ces modules.

### 3.2 Backend Layer (`src-tauri/`)
- **Framework**: **Tauri v2** (`tauri = { version = "2" }`, feature `desktop` par défaut) + serveur **axum 0.8** (feature `server`, binaire séparé `lgo-sidian-server`).
- **Core Rust Crates** (déclarés dans `src-tauri/Cargo.toml`) :
  - `serde` / `serde_json` — contrat IPC (`camelCase`), préférences, favoris.
  - `yaml-rust2` — propriétés inertes du frontmatter du Dashboard uniquement ; le rendu Markdown continue à retirer le frontmatter.
  - `sha2` — empreintes SHA-256 des tokens et noms de fichiers de préférences `<64hex>.json`, sans conserver les tokens bruts.
  - `tokio` (full) — runtime async du serveur HTTP et des commandes Tauri non bloquantes (`spawn_blocking`).
  - `walkdir` — parcours récursif du vault.
  - `notify` — surveillance native du vault et réconciliation de l'arborescence ; activé par `desktop` et `server`.
  - `comrak` — rendu Markdown (GFM : tables, tasklists, strikethrough, autolink) vers HTML sain (`unsafe_ = false`, HTML brut désactivé).
  - `regex` — détection/transformation des `[[wiki-links]]` et `![[embeds]]`.
  - `percent-encoding` — encodage des cibles `vault-note:` / `vault-asset:`.
  - `rusqlite` (feature `bundled-full`, FTS5 inclus) — index local de recherche dérivé et reconstructible.
  - `unicode-normalization` — normalisation NFKD (accents/casse) pour la recherche.
  - `chrono` — horodatage RFC 3339 des `modifiedAt` et `indexedAt`.
  - `dunce` — canonicalisation des chemins Windows.
  - `trash` — suppression vers la **Corbeille Windows** (jamais `remove_file` sur une note utilisateur).
  - `axum` — routes HTTP `/api/*` du serveur Docker/NAS.
  - `windows-sys` (cible Windows uniquement) — `MoveFileExW(MOVEFILE_REPLACE_EXISTING)` pour l'écriture atomique.
  - `tauri-plugin-dialog`, `tauri-plugin-opener`, `tauri-plugin-updater`, `tauri-plugin-process` (dépendances optionnelles desktop).
- **Non utilisés** : pas de `serde_yaml` ni de `normalize-path` (chemins gérés par `vault`).

### 3.3 Data & Storage Architecture
- **Source de vérité des notes** : fichiers `.md` du vault utilisateur. Les index SQLite FTS5 (`app_data_dir()/search-indexes/<sha256>.sqlite3` sur desktop, `LGO_SIDIAN_INDEX_DIR` ou `/app/index` sur serveur) sont des **caches dérivés** : ils peuvent être reconstruits à tout moment (`reindex_vault_cmd` / `POST /api/reindex`) sans perte de données ni modification des `.md`. Un index corrompu est mis en quarantaine puis reconstruit.
- **Santé de l’index** : `VaultIndexes::index_status` consulte uniquement l’index déjà ouvert et valide, dans un même snapshot SQLite, sans parcourir le coffre, lire de contenu, lancer de recherche, réconcilier ou avancer les jobs. `IndexStatus` vaut `{ state: "unavailable" }` si aucun index exploitable n’est ouvert, sinon `{ state: "ready", markdown, pdf, images, recentFiles }`. `markdown` est le nombre de notes représentées. `pdf` contient `indexed`, `completed`, `pending`, `failed`, ainsi que `ocrUnavailable` et `ocrLimited` (sous-ensembles des PDF dont le traitement s’est terminé sans erreur globale ; ce traitement peut ne produire aucun texte). `images` contient `indexed`, `completed`, `pending`, `failed`, `unavailable` (non traitées après que le pipeline a signalé l’absence de moteur) et `notApplicable` (SVG, métadonnées uniquement). Le statut du moteur reste celui de l’API OCR existante. `recentFiles` est un ajout compatible : jusqu’à 10 chemins publics relatifs distincts (4 096 octets UTF‑8 maximum par chemin), du dernier écrit dans l’index au plus ancien, sans date ni extrait. Le schéma SQLite v5 enregistre cet ordre avec l’écriture FTS (y compris les titres des pièces jointes et leur enrichissement en texte recherchable), sans remplissage historique à la migration.
- **Écriture atomique** : `save_note` écrit dans un `.lgo-note-*.tmp.md` exclusif dans le même dossier, puis remplace atomiquement la cible ; en cas d'échec, le temporaire est supprimé. Limite : 10 Mio.
- **Conflits de sauvegarde** : `NoteContent` inclut `revision` (empreinte opaque du contenu et de la date précise). `save_note` accepte toujours `expectedModifiedAt` et, si fourni, vérifie aussi `expectedRevision` juste avant publication. Un conflit renvoie `CONFLICT:` sans remplacer la note.
- **Déplacement** : `core/move_note.rs` valide le dossier physique existant et la révision source (Markdown UTF-8 ≤ 10 Mio) ; les dossiers publics incluent la racine `""` et les dossiers vides, pas les symlinks/points de reparse ni dossiers ignorés. Renommage de fichier sans remplacement (`MoveFileExW` sans drapeau sous Windows / `renameat2(RENAME_NOREPLACE)` sous Linux). Si le montage Linux ne prend pas ce renommage en charge, création d'un lien physique exclusif suivie de l'envoi de l'ancien chemin à la corbeille ; `MOVE_PARTIAL` si cette seconde étape échoue. Pas de copie entre volumes. La note garde ses octets ; le champ facultatif `name` (fichier `.md` d'un seul segment, non réservé, ≤ 255 caractères) la renomme, y compris dans son dossier : `MOVE_NAME` si le nom est invalide, `MOVE_SAME_NAME` s'il est identique, `MOVE_SAME_FOLDER` si `name` est absent et le dossier inchangé. Les index suivent immédiatement et le favori est migré au mieux. Avec `updateLinks: true`, les liens entrants (`[[wiki]]`, `![[embeds]]`, liens Markdown relatifs, hors frontmatter et blocs de code) sont réécrits vers le nouveau chemin en gardant leur style (nom seul, chemin, `.md`, `#fragment`, `|alias`) ; chaque note est écrite atomiquement sous sa révision et `links: { updated, failed }` liste le résultat. Sans ce drapeau, le texte des liens n'est pas réécrit.
- **Préférences hors vault** : `core/preferences.rs` valide strictement `{ sidebarWidth }` (160..480, défaut 260), recharge le défaut sur absence/corruption et utilise une écriture atomique avec nettoyage du temporaire. Desktop utilise `app_config_dir()/preferences.json` ; le serveur utilise `<SHA-256>.json` par identité dans `LGO_SIDIAN_CONFIG_DIR` (`/app/config` par défaut). Le répertoire de configuration est refusé s'il est dans le vault.
- **Compatibilité Obsidian** : frontmatter YAML retiré à l'affichage, `[[Note]]`, `[[Note|Alias]]`, `[[Note#Section]]` (cible encodée `vault-note:`), `![[Image.png]]` (cible encodée `vault-asset:`). `![[Note]]` seul sur une ligne et hors code/frontmatter produit un bloc de note en rendu scôpé ; un embed de note inline reste littéral. La résolution des liens et embeds s'appuie sur le catalogue des `.md` visibles.
- **Garde multi-vault** : les commandes desktop dépendant du vault acceptent `expectedRoot: Option<String>` et échouent (`VAULT_CHANGED:`) si le vault actif a changé. Le verrou de session protège la racine et `VaultIndexes` sérialise CRUD, watcher et réindexation.
- **Surveillance** : le watcher partage les filtres du listing (notamment `.obsidian`, `.git`, `.trash`, `.lgo-sidian`, `*.tmp.md`, liens symboliques exclus). Il regroupe les indices natifs, compare les instantanés et adapte Recherche/Tasks avant notification. Parcours de contrôle toutes les 15 s ; repli sur les métadonnées toutes les 2 s si l'observation native ne démarre pas.
- **Pièces jointes** : PDF, PNG, JPG/JPEG, WebP, GIF, BMP et SVG visibles (SVG : texte UTF-8 avec racine `<svg`, aperçu `<img>` blob où les scripts sont inertes, ni OCR ni indexation de texte, refusé au collage et hors galerie ; `GET /api/attachments/*` ajoute `Content-Security-Policy: default-src 'none'; sandbox`), chemins relatifs validés, sans liens ni points de reparse. Lecture binaire bornée à 64 Mio et validation du type réel ; images ≤ 32 mégapixels. Aperçu en lecture seule dans la zone centrale, avec la même garde de sauvegarde et de sélection que les notes. PDF.js (worker et ressources locaux, sans scripts ni liens actifs du document) dessine les pages dans un canvas ; quitter l’aperçu annule les requêtes HTTP et rendus en cours, invalide les réponses IPC tardives et révoque les URLs `blob:`. Pas de nouvelle capability Tauri.
- **Recherche des pièces jointes** : index SQLite hors vault, cache par chemin + mtime + taille. Depuis le schéma v4, texte natif PDF et OCR sont persistés/indexés séparément, score OCR inférieur ; métadonnées de page `source_type`, confiance et bbox facultative. La migration v4 invalide les anciens caches puis réextrait sans modifier les sources. Limites PDF : 500 pages, 8 Mio décompressés par flux, 100 000 caractères indexés. Le contrat partagé `OcrProvider` porte `OcrInput`, blocs, résultat et erreurs typées ; Windows.Media.Ocr reste le repli si aucun dossier ONNX n’est configuré, Noop sans moteur et Mock dans les tests. La feature `ocr-onnx` optionnelle charge PP-OCRv5 mobile det/latin-rec par noms locaux et contrôle SHA-256 ; config, sources, I/O et limites : [`PLAN/ocr.md`](./PLAN/ocr.md). Runtime ONNX 1.22 chargé dynamiquement via `ORT_DYLIB_PATH`; modèles/runtime ne sont jamais téléchargés au démarrage ni inclus au repo/Docker/release. `LGO_SIDIAN_OCR_MODELS_DIR` vide signifie absent, chemin jamais sérialisé ; `LGO_SIDIAN_OCR_MAX_FILE_MB` (1–64, défaut 25) borne les fichiers. Smoke Windows x64 et build/inférence Docker Linux isolé PASS avec ONNX Runtime 1.22.0 sur fixtures synthétiques. Docker local peut activer le build ONNX uniquement sur fixture isolée et monter modèles/runtime en lecture seule ; par défaut sans OCR et texte natif maintenu. Qualité OCR générale, WebView2 et smoke HTTP ONNX opt-in non validés. OCR limité aux images et XObjects PDF décodables ; pas de rasterisation complète. Résultats tardifs rejetés si chemin, mtime ou taille diffèrent. `.pdf`/`.png` filtrent l’extension réelle ; tous les termes doivent alors correspondre et les nombres ne sont pas flous.
- **Diagrammes locaux** : `core/diagrams.rs` gère les fichiers natifs `.excalidraw` et `.drawio`, hors des indexes Markdown ; `core/diagram_catalog.rs` alimente la vue V6. Contrôle `expectedRoot` obligatoire en desktop, révision SHA-256 du contenu, création atomique sans écrasement et remplacement atomique après contrôle de révision. Fichiers UTF-8 ≤ 2 Mio, dossiers visibles existants, vérification du chemin canonique et rejet des liens symboliques et points de reparse. Le watcher remonte les créations, modifications et suppressions de diagrammes pour rafraîchir la vue. Le verrou de sauvegarde ne couvre que ce processus ; les droits du système de fichiers doivent exclure tout changement hostile des dossiers par un autre processus.
- **Rendu des diagrammes** : Vite charge le SDK React officiel Excalidraw 0.18.1 à la demande et fournit les WOFF2 locaux sans repli CDN. Les références `vault-diagram:` sont des chemins explicites. `![[…]]` autonome hydrate un aperçu PNG en Live Preview ou après rendu Rust ; ni SVG importé ni HTML de diagramme ne sont injectés dans la page. Le rendu statique draw.io (première page) est indépendant du canevas et reste borné.
- **Canevas draw.io** : Vite acquiert l’archive officielle v33.0.9 au build (`scripts/drawio-assets.mjs`, commit et SHA-256 verrouillés), puis distribue une sélection bornée sous `/drawio/v33.0.9/`. L’iframe à origine opaque (`sandbox="allow-scripts"`) démarre avec des options figées. Le bootstrap local adapte le [protocole embed JSON](https://www.drawio.com/doc/faq/embed-mode) à un `MessagePort` authentifié par la fenêtre source et un nonce. La CSP du document interdit notamment XHR, iframes descendants, workers, formulaires et scripts dynamiques hors des assets locaux. La page principale et l’IPC ne changent pas de politique. L’XML UTF-8 est validé et décompressé avec des bornes avant transmission ; l’enregistrement applique le delta entre deux exports XML du runtime au document original. Un widget CodeMirror réserve l’espace sous le lien ; le contexte de navigation du canevas est indépendant de la virtualisation de CodeMirror.
- **Dépendances Excalidraw** : les overrides npm verrouillent les versions corrigées de `nanoid`, `lodash-es` et `katex` tant que le SDK et ses dépendances transitives ne les adoptent pas. Les réévaluer lors d’une mise à jour du SDK.

### 3.4 Non implémenté (roadmap / cible)
- **Renommage du fichier** et mise à jour automatique des wiki-links. Le déplacement dans un dossier existant est disponible via `Ctrl+Maj+M`.
- **Panneaux de liens sortants / liens non résolus** et vue graphe ; seuls les liens entrants ont un panneau.
- **Commandes dédiées non ajoutées** : `browse_vault_directory` (le picker reste dans le plugin dialog), `get_recent_notes` (tri frontend), `get_latest_release_info` (plugin updater). Pas d'événement `vault://progress`.
- **Édition structurée des propriétés** : lecture/filtre YAML dans Dashboard, pas de réécriture du frontmatter.
- **Collaboration, partage et synchronisation URL des diagrammes**, hors périmètre de l’édition locale.

---

## 4. IPC Contract (Commands & Events)

### 4.1 Tauri Commands (`invoke`)

Commandes enregistrées par `invoke_handler` (`src-tauri/src/lib.rs`) :

| Feature | Tauri Command (`#[tauri::command]`) | Arguments | Return Type |
| :--- | :--- | :--- | :--- |
| App info & version | `get_app_info` | None | `AppInfo { version, defaultVault }` |
| Create default vault | `create_default_vault` | `state`, `app` (injectés) | `VaultInfo { rootPath, notes }` (crée `Bienvenue.md` si absent) |
| Open / switch vault | `open_vault` | `path: String` | `VaultInfo` (l'ancien vault reste actif si la lecture échoue) |
| Vault tree & notes | `list_notes_cmd` | `expectedRoot: Option<String>` | `Vec<NoteMeta { relativePath, name, modifiedAt, sizeBytes }>` ; `modifiedAt` est la dernière modification du fichier (RFC 3339), utilisée par les tris de **Favoris** et **Tags** |
| Read a note | `read_note_cmd` | `relativePath: String, expectedRoot: Option<String>` | `NoteContent { relativePath, content, modifiedAt, revision }` |
| Lister les pièces jointes | `list_attachments_cmd` | `expectedRoot: String` | `[{ relativePath, name, modifiedAt, sizeBytes }]` ; `name` inclut l’extension |
| Lire une pièce jointe | `read_attachment_cmd` | `relativePath: String, expectedRoot: String` | Octets bruts, non JSON |
| Lister les images d'une galerie | `list_gallery_images_cmd` | `folder: String` (`""` = racine), `expectedRoot: String` | `[{ relativePath, name, modifiedAt, createdAt, sizeBytes }]` : enfants directs png/jpg/jpeg/gif/webp/bmp, sans liens ni dossiers cachés, 1000 max ; erreurs `invalid_gallery_folder`, `gallery_folder_not_found` |
| Create a note | `create_note_cmd` | `folder: Option<String>, title: String, expectedRoot: Option<String>` | `NoteContent` (suffixe ` (2)`… en cas de collision) |
| Save a note (atomic) | `save_note_cmd` | `relativePath, content, expectedModifiedAt?, expectedRevision?, expectedRoot?` | `NoteContent` (`CONFLICT:` si modifiée ailleurs) |
| Dossiers physiques | `list_folders_cmd` | `expectedRoot: String` | `string[]`, chemins relatifs (`""` = racine) |
| Créer un sous-dossier | `create_folder_cmd` | `parent: String, name: String, expectedRoot: String` | `String`, chemin relatif du nouveau dossier |
| Enregistrer une image collée/déposée | `save_attachment_cmd` | corps brut `Uint8Array` (`InvokeBody::Raw`, 20 Mio max) + en-têtes percent-encodés `x-lgo-folder`, `x-lgo-name`, `x-lgo-expected-root` | `{ relativePath, name }` ; PNG/JPEG/GIF/WebP/BMP validés par signature, dossier créé si absent, jamais d’écrasement (`nom 1.png`…) |
| Catalogue Dashboard | `list_dashboard_cmd` | `expectedRoot: String` | `DashboardCatalog { folders: string[], files: DashboardFile[] }` |
| Déplacer une note | `move_note_cmd` | `expectedRoot: String, request: { relativePath, folder, expectedRevision, name?, updateLinks? }` | `{ note: NoteContent, bookmarks: string[] \| null, links?: { updated: string[], failed: string[] } }` |
| Renommer un dossier | `rename_folder_cmd` | `expectedRoot: String, request: { folder, name, updateLinks? }` | `{ folder, notes: [old, new][], links?: { updated, failed } }` |
| Renommer une pièce jointe | `rename_attachment_cmd` | `expectedRoot: String, request: { relativePath, name, updateLinks? }` | `{ relativePath, links?: { updated, failed }, companions?: [{ from, to }] }` ; accepte aussi `.excalidraw`, `.drawio`, `.drawio.svg\|png` (type conservé) ; `companions` = exports `.excalidraw.svg\|png` voisins renommés (sauf s’ils appartiennent à une note `.excalidraw.md` ou si la cible existe) |
| Mettre à jour les liens après un déplacement | `update_links_cmd` | `expectedRoot: String, request: { moves: [{ from, to }], attachment?: bool }` | `{ updated: string[], failed: string[] }` ; lancé en arrière-plan après un déplacement/renommage sans `updateLinks`, seules les notes candidates sont relues ; écritures atomiques avec révision attendue |
| Lire l’apparence des fichiers | `get_file_styles_cmd` | `expectedRoot: Option<String>` | `FileStyles { version: 1, items: { [chemin]: { icon?, color? } }, rules: [{ id, kind: name \| path \| extension, pattern, target: file \| folder \| any, icon?, color? }], folderLevelColors, inheritColors }` ; `<vault>/.lgo-sidian/file-styles.json`, défaut si absent, `file_styles_corrupt` si illisible |
| Enregistrer l’apparence des fichiers | `save_file_styles_cmd` | `styles: FileStyles, expectedRoot: Option<String>` | `FileStyles` normalisé ; validation stricte (5000 éléments, 100 règles, couleurs nommées ou `#rrggbb`), écriture atomique, refus si le fichier existant est corrompu |
| Exporter un dessin Excalidraw | `export_drawing_cmd` | corps brut `Uint8Array` (20 Mio max) + en-têtes percent-encodés `x-lgo-note`, `x-lgo-format` (`png` \| `svg`), `x-lgo-expected-root` | `String`, chemin relatif `X.excalidraw.png\|svg` à côté de la note `X.excalidraw.md` ; PNG validé par signature, SVG sans script ni contenu actif ; écrasement atomique de l’export précédent uniquement |
| Afficher dans l’Explorateur (desktop) | `reveal_note_cmd` | `relativePath: String, expectedRoot: String` | `()` |
| Delete to Recycle Bin | `delete_note_cmd` | `relativePath: String, expectedRoot: Option<String>` | `Result<(), String>` (`trash::delete` + cleanup favori + index) |
| Render Markdown | `render_markdown_cmd` | `content: String, sourcePath?: String, expectedRoot?: String` | `String` (HTML) ; sans `sourcePath`, aucun embed de note n'est transclus |
| Lister les diagrammes | `list_diagrams_cmd` | `expectedRoot: String` | `[{ relativePath, kind, modifiedAt, referenceCount?, mermaidBlocks?, mermaidLine? }]` ; `kind` : `excalidraw` \| `excalidrawMd` \| `drawio` \| `drawioSvg` \| `drawioPng` \| `mermaid` (un item par note Mermaid, ligne 1-based de la première clôture) ; `modifiedAt` RFC 3339 ms UTC ; champs additifs |
| Supprimer un diagramme (corbeille) | `delete_diagram_cmd` | `relativePath: String, expectedRoot: String` | `()` ; `.excalidraw`, `.drawio`, `.drawio.svg`, `.drawio.png` seulement (`trash::delete`), index de recherche mis à jour pour les images |
| Afficher un diagramme dans l’Explorateur (desktop) | `reveal_diagram_cmd` | `relativePath: String, expectedRoot: String` | `()` |
| Lire un diagramme | `read_diagram_cmd` | `relativePath: String, expectedRoot: String` | `{ relativePath, content, revision }` |
| Créer un diagramme | `create_diagram_cmd` | `relativePath: String, content: String, expectedRoot: String` | Même objet ; refuse un chemin existant |
| Enregistrer un diagramme | `save_diagram_cmd` | `relativePath: String, content: String, expectedRevision: String, expectedRoot: String` | Même objet ; `CONFLICT:` si le fichier a changé |
| Liens entrants | `get_backlinks_cmd` | `target: String, expectedRoot?: String` | `Vec<Backlink { source, line, alias? }>` ; chemins relatifs, ligne à partir de 1 ; `target` peut aussi être une pièce jointe ou un diagramme (V6) |
| Liens sortants | `get_outgoing_links_cmd` | `source: String, expectedRoot?: String` | `Vec<OutgoingLink { target, path?, kind: note \| attachment \| diagram, line, count }>` ; dédupliqués, `path` absent si non résolu ; blocs de code et frontmatter ignorés |
| Mentions non liées | `get_unlinked_mentions_cmd` | `target: String, expectedRoot?: String` | `UnlinkedMentions { mentions: [{ source, line, column, text, replacement, snippet, snippetStart, revision }], truncated }` ; titre et `aliases`, insensible à la casse, mot entier ; `column`/`snippetStart` en unités UTF-16 ; 200 au plus |
| Lier une mention | `link_mention_cmd` | `request: { source, target, line, column, text, expectedRevision }, expectedRoot?: String` | `NoteContent` de la note source ; écriture atomique avec révision attendue ; `mention_conflict` si la note ou l’occurrence a changé |
| Full-text fuzzy lexical search | `search_notes_cmd` | `query: String, limit: Option<u32>, expectedRoot: Option<String>` | `SearchResponse { results, truncated, ocrPending, ocrFailed, ocrUnavailable, pdfPending, pdfFailed }` ; chaque résultat indique `kind: markdown \| pdf \| image`, `page?` (PDF, 1-based) et `ocr` (extrait issu de l’OCR) |
| Santé de l’index (lecture seule) | `get_index_status_cmd` | `expectedRoot: String` | `IndexStatus` agrégé (voir § 3.3), racine active exacte ; `VAULT_CHANGED:` en cas de racine périmée |
| Statut OCR (lecture seule) | `get_ocr_status_cmd` | Aucun | `OcrStatus { engine: "onnx" \| "windows" \| "none", languages, maxFileMb, reason? }` ; raison additive : `ocr_unsupported_platform` \| `ocr_engine_unavailable` \| `ocr_models_missing` \| `ocr_models_invalid` \| `ocr_runtime_missing` ; aucun chemin local n'est sérialisé, aucun réglage modifiable par IPC |
| Requête de tâches `tasks` | `query_tasks_cmd` | `query: String, expectedRoot: Option<String>` | `TaskQueryResult { groups, tasks, total, totalBeforeLimit, shown, truncated, showGroupCount, warnings, explanation? }` ; erreurs lisibles avec `ligne N`, cache dérivé mis à jour au CRUD et par le watcher |
| Rebuild index | `reindex_vault_cmd` | `expectedRoot: Option<String>` | `ReindexStatus { notesIndexed, attachmentsIndexed, indexedAt }` ; relance l’extraction PDF et l'OCR en arrière-plan et reconstruit aussi l'index des tâches |
| Load global preferences | `load_preferences_cmd` | `app` (injecté) | `Result<Preferences, String>` ; défaut si absent/corrompu |
| Save global preferences | `save_preferences_cmd` | `preferences: { sidebarWidth: integer 160..480 }` | `Result<Preferences, String>` ; `app_config_dir()/preferences.json`, écriture atomique |
| List bookmarks | `list_bookmarks_cmd` | `expectedRoot: Option<String>` | `Result<BookmarkList { bookmarks }, String>` ; `<vault>/.lgo-sidian/bookmarks.json`, défaut si absent/corrompu |
| Toggle bookmark | `toggle_bookmark_cmd` | `relativePath: String, expectedRoot: Option<String>` | `Result<BookmarkList, String>` ; note `.md` existante requise, écriture atomique |
| List tags | `list_tags_cmd` | `expectedRoot: Option<String>` | `Result<Vec<{ tag, count }>, String>` ; tags normalisés (minuscules, sans `#`) triés, index dérivé |
| Get tag tree | `get_tag_tree_cmd` | `expectedRoot: Option<String>` | `Result<{ version, nodes: [{ id, label, tag, count, notes: [{ relativePath, name }], children }] }, String>` ; notes portant tous les tags du champ `tag` ; `<vault>/.lgo-sidian/tag-tree.json`, arbre vide si absent, `tag_tree_corrupt` si illisible (jamais réécrit) |
| Save tag tree | `save_tag_tree_cmd` | `tree: { version: 1, nodes: [{ id, label, tag, children }] }, expectedRoot: Option<String>` | `Result<arbre résolu, String>` ; `tag` reste une chaîne (`p1` ou `p1,lgo`) ; validation stricte (`invalid_tag_tree`), écriture atomique, refus `tag_tree_corrupt` si le fichier existant est illisible |
| État du menu natif | `set_menu_state_cmd` | `language: "fr" / "en", mode: "edit" / "live" / "split" / "view"` | `Result<(), String>` ; libellés et coche du mode courant |
| Quitter | `quit_app_cmd` | Aucun | Ferme l'application ; l'UI l'appelle uniquement après la garde de sauvegarde |

### 4.2 Tauri Events (`emit`)

| Event Name | Payload Structure | Statut |
| :--- | :--- | :--- |
| `server://log` | `{ level: "INFO" \| "ERROR" \| "PROGRESS" \| "SUCCESS", msg: String }` | Émis par `src-tauri/src/logger.rs` |
| `vault://event` | `{ kind: "create" \| "update" \| "delete", path, rootPath }` | `.md` du vault, caches réconciliés avant émission |
| `menu://action` | Chaîne : `new-note`, `open-vault`, `mode-edit`, `mode-live`, `mode-split`, `mode-view`, `preferences` (ouvre le dialogue Paramètres), `quit` | Windows, action à exécuter dans l'UI |

### 4.3 HTTP API (serveur `axum`)

Toutes les routes sauf `GET /api/health` (publique) passent par le middleware `auth` (Bearer optionnel) :

| Méthode & chemin | Contrat |
| :--- | :--- |
| `GET /api/health` | Healthcheck |
| `GET /api/info` | `{ version, defaultVault }` (équivalent `get_app_info`) |
| `GET /api/notes` | `{ rootPath, notes }` (équivalent `open_vault` / `list_notes_cmd`, même `NoteMeta` avec `modifiedAt`) |
| `POST /api/notes` | `{ folder?, title }` → `NoteContent` ; dossier public physique existant ou racine ; création atomique sans remplacement, suffixes `(2)` à `(100)` |
| `GET /api/notes/{*path}` | `NoteContent` |
| `GET /api/attachments` | Métadonnées relatives des pièces jointes prises en charge |
| `POST /api/attachments?expectedRoot=&folder=&name=` | Corps `application/octet-stream` (20 Mio max) ; `201 { relativePath, name }` ; `400` nom/dossier invalide, `409` vault changé ou noms épuisés, `413` trop volumineux, `415` type/format non pris en charge |
| `GET /api/attachments/{*path}` | Octets bruts, type MIME validé, `Content-Disposition: attachment`, `no-store` ; `400` type/chemin invalide, `404` fichier absent, `413` limite dépassée |
| `GET /api/gallery?folder=…&expectedRoot=…` | Images directes d'un dossier (contrat de `list_gallery_images_cmd`) ; `expectedRoot` facultatif ; `400 invalid_gallery_folder`, `404 gallery_folder_not_found`, `409 VAULT_CHANGED` |
| `PUT /api/notes/{*path}` | `{ content, expectedModifiedAt?, expectedRevision?, expectedRoot? }` → `NoteContent` |
| `DELETE /api/notes/{*path}` | `204` (Corbeille) |
| `GET /api/vault/folders?expectedRoot=…` | `string[]`, chemins relatifs (`""` = racine) |
| `POST /api/vault/folders?expectedRoot=…` + `{ parent, name }` | `201` avec chemin relatif (chaîne JSON), `400` nom/parent invalide, `404` parent absent, `409` collision ou vault changé |
| `GET /api/dashboard?expectedRoot=…` | `DashboardCatalog` (ci-dessous), `400` requête invalide, `409` vault changé |
| `POST /api/vault/move-note?expectedRoot=…` | `{ relativePath, folder, expectedRevision, name?, updateLinks? }` → `{ note: NoteContent, bookmarks: string[] \| null, links?: { updated, failed } }` ; `409` si conflit, destination occupée ou vault différent |
| `POST /api/vault/rename-folder?expectedRoot=…` | `{ folder, name, updateLinks? }` → `{ folder, notes, links? }` ; `409` si cible occupée ou vault différent |
| `POST /api/vault/rename-attachment?expectedRoot=…` | `{ relativePath, name, updateLinks? }` → `{ relativePath, links? }` ; extension PNG/JPEG/GIF/WebP/BMP/PDF obligatoire ; `409` si cible occupée |
| `POST /api/links/update?expectedRoot=…` | `{ moves: [{ from, to }], attachment? }` → `{ updated, failed }` (contrat de `update_links_cmd`) ; `409` si vault différent |
| `GET /api/file-styles` / `PUT /api/file-styles` | Lecture / enregistrement de `FileStyles` (contrat de `get/save_file_styles_cmd`) ; `400 invalid_file_styles`, `409 file_styles_corrupt` (`{ error, code }`) |
| `PUT /api/drawings/export?expectedRoot=&notePath=&format=png\|svg` | Corps `application/octet-stream` (20 Mio max) → `{ relativePath }`, `no-store` ; `400 invalid_drawing_export`, `409 VAULT_CHANGED`, `413 attachment_too_large`, `415 invalid_attachment_format` |
| `POST /api/render` | `{ content, sourcePath? }` → `{ html }` ; `sourcePath` désigne le contexte relatif du texte, éventuellement non sauvegardé |
| `GET /api/diagrams` / `GET /api/diagrams/{*path}` | Liste (mêmes champs que `list_diagrams_cmd`) / lecture `{ relativePath, content, revision }` |
| `DELETE /api/diagrams/{*path}?expectedRoot=…` | Corbeille → `204` ; `400` sans `expectedRoot` ou type/chemin invalide, `404` absent, `409 VAULT_CHANGED` ; derrière le middleware d’authentification (`401`) |
| `POST /api/diagrams` / `PUT /api/diagrams/{*path}` | Création `{ relativePath, content }` → `201` / sauvegarde `{ content, expectedRevision }` → `200` ; même objet que la lecture ; `409` sur conflit |
| `GET /api/links/backlinks?target=…` | `[{ source, line, alias? }]` ou `[]` ; `404 note_not_found` ou `400 invalid_link_target` (`{ error, code }`) |
| `GET /api/links/outgoing?source=…` | `[{ target, path?, kind, line, count }]` ; mêmes erreurs que les backlinks |
| `GET /api/links/mentions?target=…` | `{ mentions: [...], truncated }` ; mêmes erreurs que les backlinks |
| `POST /api/links/mentions/link` | Corps `{ source, target, line, column, text, expectedRevision, expectedRoot? }` → `NoteContent` ; `409 mention_conflict`, `404 note_not_found`, `400 invalid_link_target`, `409` racine périmée, `500 mention_unavailable` |
| `GET /api/vault/events?since=N` | `{ cursor, events, resync }`, même payload d'événement qu'en Tauri ; `since` est facultatif |
| `POST /api/search` | `{ query, limit? }` → `SearchResponse` (`400 invalid_query` / `400 invalid_limit`) |
| `POST /api/tasks/query` | `{ query }` → `TaskQueryResult` ; `400 { error, code: "invalid_task_query", line }` sur requête invalide, cache des tâches mis à jour au CRUD et par le watcher |
| `GET /api/index/status?expectedRoot=…` | `IndexStatus`, même réponse que `get_index_status_cmd` ; Bearer selon la configuration, `Cache-Control: no-store` ; `400 invalid_expected_root` si manquant ou invalide, `409 VAULT_CHANGED` si périmé |
| `POST /api/reindex` | `{ expectedRoot? }` → `ReindexStatus` (reconstruit aussi l'index des tâches) ; `{}` historique accepté ; `409 VAULT_CHANGED` si racine fournie périmée |
| `GET /api/ocr/status` | → `OcrStatus` additif (même contrat que `get_ocr_status_cmd`) ; Linux/Docker sans bundle : moteur `none` et cause d’indisponibilité ; aucun chemin de modèle dans la réponse ; `401` sans jeton quand l’authentification est active |
| `GET /api/preferences` | `{ sidebarWidth }` ou défaut ; `403 identity_required` sans token configuré |
| `PUT /api/preferences` | `{ sidebarWidth: integer 160..480 }`, `deny_unknown_fields`, écriture atomique `<64hex>.json` dans `LGO_SIDIAN_CONFIG_DIR` |
| `GET /api/bookmarks` | `{ bookmarks: string[] }` (chemins relatifs `.md`, triés, dédupliqués) ; liste vide si absent/corrompu |
| `POST /api/bookmarks/toggle` | `{ relativePath }` → `{ bookmarks: string[] }` à jour ; `404` si la note n'existe pas ; écriture atomique |
| `GET /api/tags` | `[{ tag, count }]` (tags du vault normalisés, triés) |
| `GET /api/tag-tree` | Arbre résolu `{ version, nodes: [{ id, label, tag, count, notes, children }] }` ; `notes` et `count` correspondent à l’intersection exacte des tags du nœud ; arbre vide si absent ; `409 tag_tree_corrupt` si le fichier est illisible |
| `PUT /api/tag-tree` | `{ version: 1, nodes }` → arbre résolu ; champ `tag` : tag seul ou liste séparée par des virgules, rendue en minuscules sans `#` ni doublons (200 caractères au total après normalisation) ; `400 invalid_tag_tree` ; `409 tag_tree_corrupt` (fichier existant jamais écrasé) ; `500 tag_tree_unavailable` |

**Contrats V4.** Les deux routes du vault vérifient `expectedRoot` et réutilisent le middleware Bearer, sans élargir les capacités Tauri. La création de dossier accepte un parent public existant (`""` = racine), sans lien ni point de reparse, et un nom portable d’un seul composant (1 à 255 octets UTF-8 ; pas de noms réservés, ignorés, séparateurs ni contrôles). Elle crée un seul niveau avec `create_dir`. Les erreurs sont `{ error, code }` : `400 invalid_folder_request`/`invalid_folder_name`/`invalid_folder_parent`, `404 folder_parent_not_found`, `409 folder_exists`/`VAULT_CHANGED`, `500 folder_unavailable`. Le frontend rafraîchit les dossiers ; aucun événement de dossier vide n’est ajouté.

`DashboardCatalog` contient `folders` (racine `""` et dossiers vides inclus) et `files`. Chaque fichier contient `relativePath`, `name` (extension incluse), `sizeBytes`, `modifiedAt` (RFC 3339), `createdAt` (RFC 3339 ou `null`), `kind: note | attachment | diagram | other`, `tags: string[]`, `properties` (objet JSON), `incoming` et `outgoing`. Les entrées non publiques, liens et points de reparse sont ignorés. Le catalogue est recalculé sur demande, sans cache persistant ; seuls les Markdown sont ouverts pour l’enrichissement, jusqu’à 10 Mio par note. Un frontmatter non valide ou hors limites (64 Kio, 8 niveaux, 2 048 événements YAML) ne masque ni le fichier ni ses tags du corps. Les compteurs comptent les occurrences résolues entre notes selon la logique des backlinks. Une requête invalide renvoie `400` (rejet de la query par Axum), une racine périmée `409`, et un catalogue indisponible `500 dashboard_unavailable`. Le catalogue est servi avec `Cache-Control: no-store`.

Variables d'environnement du serveur : `LGO_SIDIAN_VAULT` (`/app/vault`), `LGO_SIDIAN_CONFIG_DIR` (`/app/config`), `LGO_SIDIAN_INDEX_DIR` (`/app/index`), `LGO_SIDIAN_BIND` (`127.0.0.1:8000`), `LGO_SIDIAN_TOKEN`, `LGO_SIDIAN_TOKENS`, `LGO_SIDIAN_REQUIRE_AUTH`, `LGO_SIDIAN_WATCH_POLL_SECONDS` (rescan 1–60 s ; vide = événements natifs + contrôle toutes les 15 s).

En web, réutiliser `cursor` comme `since` au prochain appel (long-poll d'environ 1 s au plus). `resync: true` au premier appel et lorsque le curseur n'est plus couvert par l'historique (256 événements) ou que le watcher a perdu la continuité. Dans ce cas, refaire le listing. Ne pas mettre cette route en cache dans le proxy.

Le dossier `.lgo-sidian/` est ignoré par `list_notes` (comme `.obsidian/`, `.git/`, `.trash/`) : le fichier de favoris ne pollue jamais l'explorateur et se synchronise avec le vault (Syncthing). La suppression d'une note retire aussi son favori (`delete_note_and_bookmark`, cleanup best-effort).

`LGO_SIDIAN_TOKEN` et `LGO_SIDIAN_TOKENS` (liste virgule de tokens distincts à haute entropie) forment une union. Seul le SHA-256 est conservé dans `ServerState` ; l'identité est injectée dans les extensions Axum après authentification. L'ancien token global reste une identité partagée. Le répertoire de configuration est refusé s'il est dans le vault. Sans identité, les autres routes restent ouvertes mais aucune préférence anonyme n'est lue/créée. La migration vers des tokens individuels est non destructive et ne copie aucun réglage automatiquement.

---

## 5. Automatic Update Architecture

**Périmètre desktop Windows** : setup NSIS avec auto-update signé. Le build local signé (`setup.exe` + `.sig`) est validé ; l’installation réelle et le cycle de mise à jour restent à tester avant/après publication.

1. **Release signée Windows x64** : après synchronisation des versions dans `package.json`, `src-tauri/tauri.conf.json` et `src-tauri/Cargo.toml`, un tag `v*` déclenche `.github/workflows/release.yml`. Sur `windows-latest`, le workflow exécute `npm ci`, `npm test` (build Vite + tests JS + tests Rust lib), puis `cargo test --manifest-path src-tauri/Cargo.toml --features server --bin lgo-sidian-server`, puis `tauri-apps/tauri-action@v1` publie le setup NSIS, son `.sig` et `latest.json` (`uploadUpdaterJson`, `updaterJsonPreferNsis`).
2. **Startup Check** : après la première installation NSIS, `src/js/updater.js` importe dynamiquement `@tauri-apps/plugin-updater` et appelle `check()` sur `https://github.com/lghio/lgo-sidian/releases/latest/download/latest.json` (timeout borné à 15 s). Une erreur réseau au démarrage est capturée sans bloquer l'app. Le web n'initialise pas le contrôleur et n'exécute pas l'import dynamique de `@tauri-apps/plugin-updater`.
3. **Validation utilisateur** : dialogue FR/EN avec version et notes, choix **Plus tard** / **Installer**. Si la note est dirty, le choix **Enregistrer puis installer** appelle le `saveCurrent(true)` existant ; un retour `false`, une exception ou un `dirty` persistant bloque tout téléchargement. Sinon `downloadAndInstall()` lance l'installation NSIS `passive`. Sous Windows, le processus se termine pendant cet appel et NSIS redémarre l'application avec `/R` ; `relaunch()` de `@tauri-apps/plugin-process` est réservé aux plateformes où le processus reste actif.
4. **Limite Windows** : l'installer quitte automatiquement l'application pendant `downloadAndInstall` et NSIS la redémarre. Aucune sauvegarde n'est donc tentée après le début du téléchargement ; tout est terminé et revérifié avant cet appel.
5. **Contrôle manuel & sécurité** : le bouton **Rechercher des mises à jour**, visible uniquement dans Tauri, expose recherche / aucune mise à jour / erreur. La clé publique Minisign et l'endpoint sont dans `plugins.updater` de `tauri.conf.json` ; la clé privée reste hors du dépôt dans le profil utilisateur et dans le secret GitHub Actions `TAURI_SIGNING_PRIVATE_KEY` ; `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` reste également hors du dépôt. Les capabilities existantes `updater:default` et `process:default` suffisent.

---

## 6. Repository Structure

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
│       └── release.yml                # TNR + test serveur + NSIS signé + latest.json
├── scripts/
│   └── gen-icons.mjs                  # Icônes PNG/ICO du bundle
├── tests/                             # node --test + fixtures autonomes hors vault
│   ├── fixtures/live-preview.md
│   ├── api.test.mjs                   # TNR HTTP sur fixture locale et authentifiée uniquement
│   ├── backlinks.test.mjs / quickSwitcher.test.mjs / vaultWatcher.test.mjs / nativeMenu.test.mjs
│   ├── bookmarks.test.mjs
│   ├── formatting.test.mjs
│   ├── i18n.test.mjs
│   ├── livePreview.test.mjs
│   ├── modes.test.mjs
│   ├── noteSelection.test.mjs
│   ├── search.test.mjs
│   ├── sidebar.test.mjs
│   ├── transport.test.mjs
│   ├── updater.test.mjs
│   ├── utils.test.mjs
│   └── vaultTransition.test.mjs
├── src/                               # Frontend Vite partagé (desktop + web)
│   ├── index.html / css/style.css     # 4 modes, barre de formatage, dialogues, tokens RGAA
│   └── js/
│       ├── main.js                    # Orchestration, vues vault, modes, recherche, liens
│       ├── transport.js               # Transport dual invoke / fetch
│       ├── noteSelection.js           # Garde de sauvegarde et de sélection, revérifiée après la lecture Markdown
│       ├── vaultTransition.js         # Verrou de vault, epoch et rollback de racine
│       ├── updater.js                 # Dialogue et cycle updater, imports Tauri dynamiques
│       ├── editor.js                  # CodeMirror 6, keymaps, recherche, autocomplétion [[
│       ├── formatting.js / livePreview.js  # Helpers de formatage + plugin Live Preview
│       ├── sidebar.js                 # Split bar verticale, clamp pur et préférences
│       ├── search.js                  # Panneau Ctrl/Cmd+Maj+F (alias Ctrl/Cmd+K), debounce, extraits text/mark
│       ├── backlinks.js / linkPanes.js / embeds.js / quickSwitcher.js / vaultWatcher.js / nativeMenu.js
│       ├── detailPanel.js / tableToolbar.js / thumbnails.js
│       ├── bookmarks.js               # Helpers purs favoris
│       └── modes.js / i18n.js / messages.js / utils.js
├── src-tauri/                         # Rust : cœur partagé + 2 shells
│   ├── Cargo.toml / Cargo.lock / build.rs / tauri.conf.json
│   ├── capabilities/default.json      # Permissions least-privilege
│   ├── icons/
│   └── src/
│       ├── core.rs / core/{types,vault,note,preferences,render,bookmarks,search}.rs  # Cœur sans Tauri
│       ├── core/{links,indexes,watch}.rs               # Résolution des notes, index dérivés et watcher
│       ├── main.rs / lib.rs / logger.rs / native_menu.rs  # Shell Tauri (feature desktop)
│       └── bin/server.rs                              # Shell HTTP axum (feature server)
├── Dockerfile                         # Build Rust -> debian-slim, lgo-sidian-server
├── frontend/Dockerfile / nginx.conf   # Build Vite -> nginx, proxy /api/
├── docker-compose.yml                 # Local : port 3038, vault + volumes config et index
├── docker-compose.nas.yml             # NAS : images ghcr.io + vault + volumes config et index
├── .dockerignore / .env.example
├── rebuild_local_docker.ps1           # Rebuild local + healthcheck /api/health
├── DOCKER-LOCAL.md                    # Guide Docker local & accès Android
├── README.md                          # Présentation, démarrage rapide
├── .gitignore
├── package.json / package-lock.json   # Vite, Tauri CLI, scripts TNR
├── vite.config.js
├── CHANGELOG.md                       # Historique technique chronologique
├── CONTEXT.md                         # État documenté du projet
└── STACK.md                           # Ce document
```
