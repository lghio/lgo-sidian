# PLAN — Recherche dans LGO Sidian

> Objectif : permettre de chercher **par nom et par contenu** des fichiers du vault (notes `.md`, PDF, CSV, audio, images…) et d'afficher les résultats dans la fenêtre principale comme un Markdown note. La recherche doit fonctionner en **desktop Windows (Tauri)** et en **web/Docker** (serveur HTTP).

---

## 1. But & scope

- Rechercher tout fichier du vault (y compris ceux sans visionneuse, ex. `.pptx`) avec :
  - **termes texte** (titre, contenu extrait pour PDF/CSV/audio/notes) ;
  - **jetons d'extension** (ex. `.pdf`, `.csv`, `.mp3`) exigés littéralement dans `nom.ext`.
- Résultats affichés dans l'explorateur (sidebar) et panneau `Ctrl/Cmd+K` :
  - Badge par type (`MD`, `PDF`, `CSV`, `Audio`, `Autre`).
  - Numéro de page pour PDF ; badge `page N` dans les résultats.
  - Filtres par type de fichier (sidebar chips) combinables avec filtre texte.
- Logique identique en desktop et web (pas de scan disque hors vault).

---

## 2. Moteur de recherche (vault)

### 2.1 Index dérivé (hors vault)

- Table `documents` (ou colonnes ajoutées à `notes`) dans `SearchIndex`:
  - `relative_path`, `title`, `kind`, **`extension`**, `name_ext_norm`, `modified_at`, `size_bytes`, `pages`, `FTS5(title_norm, content_norm)`.
  - `name_ext_norm` = titre normalisé (NFKD minuscule, ponctuation conservée) + extension séparée.
  - `kind`: `markdown`, `pdf`, `csv`, `audio`, `image`, `other`, `text`, …
- `PRAGMA user_version` + quarantaine/reconstruction si corruption.
- `POST /api/search` et commande Tauri `search_notes_cmd` (étendu) construisent ce schéma.

### 2.2 Extraction texte (PDF uniquement)

- Crate `pdf-extract` (pur Rust) : extraction **page par page** pour stocker la page correspondante et ouvrir directement le PDF à la bonne page.
- Cas dégradés :
  - Scan/image seule → indexer le nom, marquer « sans texte extractible ».
  - Chiffré → nom seulement, viewer demande mot de passe.
  - Plafonds taille/pages/characters.
- Pour le serveur HTTP, extraction en tâche `spawn_blocking` (comme `reconcile`), même pour les PDF.

### 2.3 Recherche dans le vault (cœur)

- `core/search.rs`:
  - `parse_query(query)` → termes tokenisés (normalisation Unicode NFKD, suppression marks combinantes).
  - `max_distance_for_term(term)` → OSA distance bornée.
  - `osa_distance_within(a,b,max_d)` → borne.
  - `normalize_text`, `tokenize`.
  - `validate_limit(limit)`.
  - `search(root, query, limit)`:
    1. `reconcile` si dirty.
    2. `terms = parse_query(query)?`.
    3. Pour chaque terme : trouver candidats dans `terms` table (longueur ± threshold) ; pour chaque candidat, vérifier distance OSA avec le texte/contenu du note.
    4. Construire `Candidate { relative_path, title, score, matched, total, complete }`.
    5. Score = matched*1000 + exact*100 + in_title*40 - distance*10 (+500 si titre contient phrase, +200 si contenu).
    6. Récupérer `note` via `read_note(root, rel)`, construire `snippet` (segments texte/match).
    7. Retourner `SearchResponse { results: [SearchResult{...}], truncated }`.
- Les correspondances **complètes** (toutes les requêtes satisfaites) sont priorisées ; sinon partiels respectant la contrainte d'extension.

### 2.4 Sémantique de requête (Everything style)

- **Termes ET** requis, insensibles à casse/accents.
- Chaque terme est recherché **en sous-chaîne** dans :
  - `nom.ext` (extensions `.pdf`, `.pptx`, `.csv`, `.mp3`, …) — contrainte dure, jamais par contenu.
  - Contenu indexé (texte notes, PDF page, CSV ligne, tags audio) — via le moteur existant.
- Exemple illustratif fictif (aucun fichier réel requis) :
  - Vault contient `2026_03_14 - projet alpha.pdf`, `2026_07_02 - notes projet alpha.pdf`.
  - Requête `".pdf projet alpha 2026"` → retourne ces deux PDF (et pas une note `.md`). Le nom `projet alpha 2026` n'est pas adjacent dans le titre.
- Jeton d'extension `.pdf` = contrainte littérale sur `nom.ext` (un fichier nommé `x.pdf.md` contient `.pdf` et reste candidat).
- Si aucune correspondance complète, repli sur partielles **dans la contrainte d'extension**.
- Sans jeton d'extension (`projet alpha 2026`) → recherche nom+ext ET contenu sur tous les types.
- Limites : max 8 termes, max 200 caractères par terme, limite de résultats (50/100), troncature.

### 2.5 UI de recherche

- Panel `Ctrl/Cmd+K` : saisie, debounce 250 ms, runSearch.
- Résultat : liste de boutons `search-result` avec `dataset.path`, `title`, `score`, `matchedTermCount`, `totalTermCount`, `snippet` (segments `<mark>` ou texte).
- Boutons `ArrowDown/Up`, `Home/End`, focus navigation.
- État `searchEmpty`, `searchResultsCount`, `searchTruncated`, `searchError`.
- Placeholder i18n FR/EN : `Rechercher`, `Résultats`, `Erreur`, `Extrait`.

### 2.6 Sécurité & CSP

- Aucun HTML/SVG/JS injecté ; segments restent `textContent`/`<mark>`.
- CSP inchangée mais vérifié pour le PDF/audio : ajouter `media-src 'self' blob:` et `img-src ... blob:` dans `tauri.conf.json` (desktop) et `frontend/nginx.conf` (web) ; `object-src 'none'`, `script-src 'self' 'unsafe-inline'` (CodeMirror).
- Auth Bearer sur `/api/*` (sauf `/health`); les blobs audio/PDF servis via fetch authentifié.

---

## 3. Architecture cible

```
Vault (source de vérité)
├── *.md          → éditeur Markdown (existant)
├── *.pdf         → viewer pdf.js (lecture seule)
├── *.csv/.tsv   → visionneuse tableau (PapaParse)
├── *.mp3/.wav   → lecteur audio (lofty tags)
└── autres        → kind: "other", viewable: false, listing visible, recherche nom-only (ouvrage externe/web téléchargement)

Cœur Rust partagé (src-tauri/src/core/)
├── vault      : list_entries() (tous fichiers non ignorés), validate_root, ensure_expected_root
├── assets     : resolve_asset_path(root, rel, allowed_exts) — whitelist, canonicalisation, taille max
├── pdf        : extraction page par page (pdf-extract), read_note, save_note
├── csv        : parsing + rendering (PapaParse worker)
├── audio      : extraction tags lofty, metadata, playback via blob
├── search     : SearchIndex (documents table, FTS5, user_version), open_or_reconcile, upsert
└── bookmarks  : toggle_bookmark (restreint aux .md en v1)

Deux enveloppes
├── Desktop Tauri : commandes list_entries_cmd, read_asset_cmd (octets bruts), search_notes_cmd (étendu),
│                   disk_*_cmd (index + recherche disque, absentes du serveur)
└── Serveur axum : GET /api/entries, GET /api/assets/{*path}, POST /api/search (étendu) — vault uniquement

Frontend Vite (src/)
├── arborescence : icône/badge par type + filtres par type + filtre texte
├── routage ouverture : .md → éditeur ; .pdf → #pdfViewer ; .csv → #csvViewer ; audio → #audioViewer ;
│                  autres → ouverture externe (desktop) / téléchargement (web)
├── pdf.js (pdfjs-dist) : canvas virtualisé + couche texte + barre d'outils + recherche interne
├── CSV (PapaParse) : tableau virtualisé, séparateur auto, en-tête, lecture seule
├── Audio (HTML5 <audio> + blob) : pochette, tags, seek, lecture seule
└── recherche Ctrl/Cmd+K : portée Vault | Disque (desktop), résultat avec badge type (+ page PDF),
                            clic → viewer interne si vault, sinon ouverture externe/téléchargement

---

## 4. Types inclus en v1 (lecture seule)

| Type | Visualisation | Recherche | Effort |
|---|---|---|---|
| PDF | pdf.js canvas + couche texte, barre d'outils, recherche interne | Nom+contenu indexé page par page ; badge + page | Moyen/Élevé (demandé) |
| Texte/code (txt, log, json, yaml, xml, ini, toml, code) | CodeMirror 6 monospace, coloration | Texte intégral (même tokenizer), plafond taille | Faible |
| Images (png/jpg/webp/gif/bmp/svg assainé) | Zoom/pan, dimensions, poids | Nom + EXIF ; OCR optionnel plus tard | Faible |
| CSV/TSV | Tableau virtualisé, détection séparateur, en-tête | Texte intégral + nom colonne | Faible/Moyen |
| DOCX/ODT | Rendu HTML lecture seule ou extraction structurée (zip/XML) | Texte intégral | Moyen |
| XLSX/ODS | Tableau par feuille (calamine→JSON) | Textes cellules | Moyen |
| PPTX | Extraction diapositive | Texte | Moyen/Élevé |
| EPUB | Lecteur chapitres (epub.js ou extraction) | Texte intégral | Moyen/Élevé |
| Audio (mp3/wav/m4a/aac/ogg/opus/flac) | Lecteur HTML5 + pochette/tags, seek | Nom + tags (ID3/MP4/Vorbis) ; transcription plus tard | Moyen |
| EML/ICS | Lecture en-têtes/corps/événements | Texte | Faible/Moyen |
| Notebook .ipynb | Cellules Markdown + code lecture seule | Texte/code | Moyen |
| Archives .zip | Liste du contenu uniquement | Noms | Faible/Moyen |

Ordre conseillé : PDF → CSV → Audio → Texte/code + Images → Office/EPUB/Vidéo. Scans/OCR options ultérieures (OCR local ONNX planifié au lot B, voir [ocr.md](./ocr.md) ; le texte natif des PDF est déjà indexé page par page).

---

## 5. Sécurité & garde-fous

- Whitelist d'extensions et types MIME ; aucun fichier hors vault (canonicalisation, refus symlinks, `..`, chemins absolus).
- Taille maximale par asset et document indexé ; lecture bornée.
- Ne jamais servir HTML/SVG/JS contenu ; pas de `<iframe>`/`<embed>` non maîtrisé, CSP inchangée.
- Auth Bearer sur `/api/*` (sauf `/health`) ; blobs audio/PDF servis via fetch authentifié.
- Suppression uniquement via Corbeille (`trash`), jamais `remove_file` sur un fichier utilisateur.
- Index dérivé hors vault ; migration par quarantaine + reconstruction, sans toucher aux sources.
- Aucun chemin personnel ni contenu de vault dans les fixtures/docs/commits (cf. règles CONTEXT.md).

---

## 6. Tests / TNR à prévoir

- Fixtures dans Git : PDF texte accents, scanné (image seule), chiffré, multi-pages ; CSV avec guillemets/champs multi-lignes/séparateur `;`/BOM/Windows-1252 + malformé ; petit WAV ou mini MP3 tag ID3.
- Rust :
  - `resolve_asset_path` : extension refusée, traversée `..`, sortie du vault, symlink, taille max ;
  - extraction + indexation + recherche par nom et contenu, page retournée, PDF scanné/chiffré (nom seul) ;
  - migration/version d'index et reconstruction ;
  - résolution wiki-links PDF ;
  - CSV transcodage encodage, refus binaire, plafond taille, indexation texte ;
  - audio extraction tags `lofty`, repli nom, tags absents/corrompus, index nom+tags.
- HTTP : `/api/assets/*` exige token, `Content-Type` correct (`application/pdf`, `text/csv; charset=utf-8`, `audio/mpeg`), 404 propre, pas de traversée ; `/api/entries` liste PDF/CSV/audio ; recherche étendue.
- JS : routage par type (md/pdf/csv/audio), filtres par type sidebar, rendu résultats (badge + page + segments sûrs), parsing CSV, cycle de vie viewers (destruction pdf.js, libération blob audio, pause à fermeture, absence de course), i18n FR/EN.
- Vérifier CSP audio (`media-src 'self' blob:`) et image (`img-src ... blob:`) dans tauri.conf.json + nginx.conf.
- Passer la porte TNR complète (`npm test`, + tests serveur `--features server`) et mettre à jour CONTEXT.md / STACK.md / CHANGELOG.md.
- Validation runtime : navigateur (web/Android) et WebView2 desktop.

---

## 7. Points décidés

1. **Lecteur PDF** : pdf.js embarqué
2. **Arborescence** : arbre unique avec icônes/badges par type + filtres par type de fichier dans sidebar (Tous/Notes/PDF/CSV/Audio/Autres) ; les PDF apparaissent dans Fichiers/Récents (lecture seule).
3. **Actions PDF** : lecture seule uniquement, suppression/favori masqués/désactivés en v1.
4. **Extraction texte** : partir sur `pdf-extract` pur Rust.
5. **Priorité types restants** : Texte/code + Images d'abord, puis Office/EPUB/Vidéo
6. **Rafraîchissement externe** : bouton « Rafraîchir » ou watcher `notify` dès cette version
7. **Audio volumineux** : streaming Range/MediaSource dès la v1

---

## 8. Checklist d'implémentation

### Phase 0 — Socle fichiers + assets
- [ ] Types Rust `VaultEntry` / `kind` et `list_entries(root)`
- [ ] `resolve_asset_path(root, rel, allowed_exts)` (whitelist, canon, taille max)
- [ ] Route HTTP `GET /api/assets/{*path}` (Content-Type, Range, nosniff, auth)
- [ ] Commande Tauri `read_asset_cmd` (octets bruts) + enregistrement dans `invoke_handler`
- [ ] Transport JS `listFiles` / `readAsset` (invoke + fetch)
- [ ] Résolveur `vault-asset:` dans l'aperçu Markdown + arborescence unique avec icônes/badges par type
- [ ] Filtres par type de fichier dans sidebar (Tous/Notes/PDF/CSV/Audio/Autres), persistés, combinés au filtre texte
- [ ] Bouton rafraîchissement de la liste

### Phase 1 — Visionneuse PDF
- [ ] Dépendance `pdfjs-dist` + worker bundlé Vite
- [ ] Panneau `#pdfViewer` (canvas virtualisé, couche texte)
- [ ] Barre d'outils (page, zoom, rotation, ajuster, ouvrir en externe, fermer)
- [ ] Routage `.md` / `.pdf` avec sauvegarde dirty et jeton anti-course
- [ ] Masquage éditeur/formatage, statut lecture seule, suppression/favori masqués pour PDF, i18n FR/EN
- [ ] Liens `[[doc.pdf]]` / `![[doc.pdf]]`

### Phase 2 — Recherche (PDF, CSV, audio)
- [ ] Crate d'extraction texte + extraction page par page (lecture seule, cas dégradés)
- [ ] Schéma d'index `documents`/`kind`/`extension`/`name_ext_norm`/`page` + `PRAGMA user_version` + quarantaine/reconstruction
- [ ] Réconciliation et indexation des PDF (desktop + serveur, spawn_blocking)
- [ ] `SearchResult.kind` / `page`, recherche par nom et contenu
- [ ] UI recherche : badge type + page, filtre Tout/Notes/PDF/CSV/Audio, puce filtre extension, ouverture à la page
- [ ] Recherche interne viewer (surlignage, suivant/précédent)
- [ ] Indexer aussi CSV (texte) et audio (nom + tags) dans même schéma `documents`
- [ ] Tests Rust/HTTP/JS + fixtures PDF/CSV/audio + mise à jour docs

### Phase 3 — Visionneuse CSV / TSV
- [ ] Extension `.csv/.tsv/.tab` → `kind: "csv"`, Content-Type texte
- [ ] Lecture bornée + décodage encodage (UTF-8/BOM, repli Windows-1252/Latin-1)
- [ ] PapaParse worker local : séparateur auto, guillemets, champs multi-lignes
- [ ] Panneau `#csvViewer` : tableau virtualisé, en-tête collant, compteur, filtre rapide, fallback texte brut
- [ ] Rendu textContent uniquement, plafonds lignes/colonnes, indexation texte CSV
- [ ] Lecture seule (favori/suppression masqués), i18n FR/EN, tests

### Phase 4 — Lecteur Audio
- [ ] Extensions audio v1 → `kind: "audio"`, Content-Type audio
- [ ] CSP : `media-src 'self' blob:`, `img-src ... blob:` (tauri.conf.json + nginx.conf)
- [ ] Extraction métadonnées `lofty` (titre, artiste, album, année, piste, genre, durée, pochette) + repli nom
- [ ] Panneau `#audioViewer` : pochette, tags, `<audio>` via blob authentifié, seek/volume/±10 s, ouvrir en externe
- [ ] Cycle de vie : pause + révocation blob au changement, pas d'autoplay, jeton anti-course
- [ ] Indexation nom + tags audio + ouverture depuis la recherche
- [ ] Lecture seule, accessibilité/i18n FR/EN, tests (WAV/tag ID3 fixture)

### Phase 5 — Finitions
- [ ] Reprise état viewer (page/zoom PDF, position audio, en-tête/filtre CSV)
- [ ] Sommaire PDF, favoris/suppression pour PDF/CSV/audio
- [ ] Rafraîchissement externe (bouton, puis watcher optionnel)
- [ ] Vérifier absence de fuite : aucun index disque dans le vault, aucun contenu lu, aucune route HTTP

### Phase 6 — Recherche disque façon Everything (desktop uniquement)
- [ ] Module `core/disk_index.rs` : racines, scan récursif (walkdir/jwalk), normalisation `nom.ext`, SQLite + FTS5 trigram, quarantaine/reconstruction
- [ ] Matching strict ET sous-chaîne sur `name_norm` (guillemets, jokers `*`/`?`, termes courts via `instr()`), tri nom/date/taille, limite/tronqué
- [ ] Consentement : panneau « Index disque » (ajout/retrait racines, exclusions, progression, nb fichiers, vider), config hors vault, aucun contenu lu
- [ ] Scan initial annulable + rescan manuel + watcher `notify` (débounce add/remove/rename, rescan complet si overflow), réconciliation au démarrage
- [ ] Commandes Tauri `disk_index_status_cmd`, `set_disk_roots_cmd`, `start_disk_index_cmd`, `clear_disk_index_cmd`, `search_disk_cmd(query, limit, sort?)` (aucune route serveur)
- [ ] Transport JS desktop-only + sélecteur de portée Vault | Disque dans dialogue recherche
- [ ] Résultats disque : surlignage termes dans nom, dossier, taille, date, icône, double-clic ouvrir externe, révéler dans Explorateur, copier chemin, ouverture viewer interne si fichier du vault
- [ ] Tests Rust/JS sur fixtures temporaires fictives (ET strict, casse/accents, guillemets, vide, aucun partiel, `.pptx` listé) + i18n FR/EN
- [ ] Vérifier absence de fuite : aucun index disque dans le vault, aucun contenu lu, aucune route HTTP

### Phase 7 — Tests / TNR à prévoir
- Fixtures : PDF texte accents, scanné (image seule), chiffré, multi-pages ; CSV avec guillemets/champs multi-lignes/séparateur `;`/BOM/Windows-1252 + malformé ; WAV/mini MP3 tag ID3.
- Rust : `resolve_asset_path`, extraction/indexation/requête, migration/version, wiki-links, CSV transcodage, audio tags, disk_index, cache AppState.
- HTTP : `/api/assets/*` token, Content-Type, 404 propre, pas de traversée ; `/api/entries` liste PDF/CSV/audio ; recherche étendue.
- JS : routing par type, filtres sidebar, rendu résultats (badge+page+segments sûrs), parsing CSV, cycle de vie viewers, helper `matchesNameQuery`, i18n.
- Vérifier CSP audio/imgs, absence de fuite, mises à jour CRUD, reconstruction index.

---

*Plan créé à partir de la réflexion initiale (PDF d'abord) et enrichi par l'exigence « Everything » pour l'explorateur de fichiers (desktop + web).*