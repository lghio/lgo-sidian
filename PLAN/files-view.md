# PLAN — Visualisation et recherche de fichiers (PDF d'abord)

> Statut : **plan validé sur les choix structurants, prêt à implémenter** (aucun code implémenté).
> Objectif : pouvoir chercher un PDF **par nom et par contenu**, l'afficher dans la fenêtre principale comme une note Markdown, puis étendre le même socle à d'autres types de fichiers.

## 0. Décisions actées

| # | Sujet | Décision |
|---|---|---|
| 1 | Lecteur PDF | **pdf.js embarqué** (`pdfjs-dist`, rendu canvas + couche texte), pas d'`<iframe>`/`<embed>` natif, CSP inchangée |
| 2 | Arborescence | **Un seul arbre** pour tous les fichiers, avec **icônes/badges par type** + **filtres par type de fichier** dans la sidebar (Tous / Notes / PDF / Images / … selon les types supportés) |
| 3 | Actions PDF | **Lecture seule uniquement** pour l'instant : ni édition, ni suppression, ni favoris sur les PDF en v1 (éditeur/barre de formatage masqués, boutons supprimer/favori masqués ou désactivés pour un PDF) |
| 4 | Types inclus en v1 | **PDF**, **CSV/TSV** et **Audio** (lecture seule pour les trois). Filtres de la sidebar : `Tous` / `Notes` / `PDF` / `CSV` / `Audio` (extensible à `Images`, `Texte`, … plus tard) |
| 5 | Recherche dans le vault | Tous les termes séparés par des espaces sont requis (ET). Un jeton d'extension comme **`.pdf`** exige la présence littérale de `.pdf` dans `nom.ext` (jamais satisfait par le contenu) ; les autres termes matchent en sous-chaîne dans **nom + extension** (comme Everything) et/ou dans le **contenu indexé** (PDF, CSV, tags audio, notes) |
| 6 | Logique Everything dans l'explorateur | **Pas d'index du disque hors vault** : la logique d'Everything (termes ET en sous-chaîne littérale sur `nom.ext`) s'applique aux **fichiers du vault** dans l'explorateur et la recherche, **à l'identique en desktop Windows et en web/Docker**. Ex. `".pptx 2026 wallix"` → tous les fichiers du vault dont `nom.ext` contient `.pptx`, `2026` et `wallix`, y compris les types sans visionneuse (`.pptx` listé, ouvert en externe / téléchargé). Voir § Phase 2b |

Points encore ouverts (voir § 7) : crate d'extraction texte (`pdf-extract` par défaut), priorité des types restants (Texte/code, Images, Office…), rafraîchissement externe (bouton vs watcher).

---

## 1. Constats actuels (blocages dans le code existant)

| Sujet | État actuel | Référence |
|---|---|---|
| Listing du vault | Seuls les `.md` sont listés (`ext == "md"`) | `src-tauri/src/core/vault.rs` (`list_notes`) |
| Lecture / chemins | `resolve_note_path` refuse toute extension autre que `.md` | `src-tauri/src/core/note.rs` |
| Assets / binaires | `render.rs` émet déjà `vault-asset:Photo.png` pour les images, mais **aucun handler** (Tauri ou axum) ne sert ces fichiers : les embeds d'images ne s'affichent pas — **✅ corrigé** : `data-vault-asset` chargé via `readAttachment` → blob URL (`src/js/vaultImages.js`) | `src-tauri/src/core/render.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/bin/server.rs` |
| Recherche | Index SQLite FTS5 limité aux notes `.md` (`notes`, `notes_fts`, `terms`) ; `SearchResult` sans type de fichier | `src-tauri/src/core/search.rs` |
| Fenêtre d'affichage | Toujours CodeMirror + aperçu Markdown ; `selectNote` suppose une note texte | `src/index.html`, `src/js/main.js` |
| CSP | `object-src 'none'`, pas de `frame-src` ; un `<iframe>`/`<embed>` PDF natif serait bloqué et ne peut pas porter le Bearer token (web) ni fonctionner correctement sur Android | `src-tauri/tauri.conf.json`, `frontend/nginx.conf` |
| Fichiers externes | Aucun watcher : un PDF ajouté dans le vault hors application n'apparaît qu'après réouverture / réindexation | — |
| Favoris / suppression | `toggle_bookmark` exige une note `.md` ; la suppression passe par la Corbeille | `src-tauri/src/core/bookmarks.rs`, `src-tauri/src/core/note.rs` |

Conséquences :

- Un PDF est aujourd'hui **invisible** et **non lisible**.
- Le tuyau de service de fichiers binaires est de toute façon nécessaire (il corrige aussi les embeds d'images).
- Un lecteur PDF JS embarqué est préférable au lecteur natif : cohérent desktop (WebView2) + web/Android, pas de réouverture CSP tant qu'on reste sur `canvas`, et recherche/surlignage intégrés.

---

## 2. Architecture cible

```text
Vault (source de vérité, fichiers utilisateur)
  ├── *.md                      → éditeur Markdown (existant)
  ├── *.pdf                     → visionneuse PDF (pdf.js, lecture seule)
  ├── *.csv / *.tsv             → visionneuse tableau (lecture seule)
  ├── *.mp3, *.wav, *.m4a, ...  → lecteur audio (lecture seule)
  ├── images / texte / ...      → autres visionneuses (phases ultérieures)
  └── .lgo-sidian/              → ignoré (favoris, préférences)

Cœur Rust partagé (src-tauri/src/core/) — zéro dépendance Tauri
  ├── vault      : list_entries() — tous les fichiers non ignorés du vault (kind, size, modifiedAt),
  │                y compris types sans visionneuse (kind « other », ex. .pptx) pour l'explorateur
  ├── assets     : resolve_asset_path() + lecture binaire bornée (liste blanche pour l'aperçu inline, sécurité)
  ├── pdf        : extraction texte page par page (lecture seule, dégradation gracieuse)
  ├── csv        : lecture texte bornée + transcodage encodage (UTF-8/Windows-1252)
  ├── audio      : métadonnées tags (lofty : titre, artiste, album, durée, pochette)
  └── search     : index dérivé « documents » (notes + PDF + CSV + audio) avec kind/page
                   + matching de noms façon Everything sur tous les fichiers du vault (nom.ext)

Deux enveloppes (parité fonctionnelle desktop Windows ↔ web/Docker)
  ├── Desktop Tauri : commandes list_entries_cmd, read_asset_cmd (octets bruts), search_notes_cmd (étendu)
  └── Serveur axum  : GET /api/entries, GET /api/assets/{*path}, POST /api/search (étendu)

Frontend Vite (src/)
  ├── arborescence : tous les fichiers du vault, icône/badge par type + filtres par type + filtre texte
  │                  façon Everything sur nom+ext (ET, sous-chaîne, casse/accents ignorés)
  ├── routage ouverture : .md → éditeur ; .pdf → #pdfViewer ; .csv → #csvViewer ; audio → #audioViewer ;
  │                        autres types → ouverture externe (desktop) / téléchargement (web)
  ├── pdf.js (pdfjs-dist) : canvas virtualisé + couche texte + barre d'outils + recherche interne
  ├── CSV (PapaParse) : tableau virtualisé, séparateur auto, en-tête, lecture seule
  ├── Audio (HTML5 <audio> + blob) : pochette, tags, durée, seek, lecture seule
  └── recherche Ctrl/Cmd+K : vault uniquement (nom façon Everything + contenu indexé) avec badge type
                              (+ page PDF), clic → viewer interne ou ouverture externe/téléchargement
```

Principes conservés :

- Le vault reste la **seule source de vérité** ; l'index SQLite reste **dérivé et reconstructible**, hors vault.
- Aucune écriture dans les PDF (lecture seule en v1).
- Toute logique métier reste dans `src-tauri/src/core/` pour être partagée desktop / HTTP.
- Contrat dual `transport.js` (`invoke` / `fetch('/api/*')`), `expectedRoot` conservé sur les commandes Tauri dépendant du vault.
- Extraits de recherche toujours en segments `{ text, match }` rendus en `textContent`/`<mark>`, jamais de HTML injecté.

---

## 3. Phases

### Phase 0 — Socle « fichiers du vault » + assets sécurisés

But : rendre les fichiers non-Markdown visibles et servables **sans les exposer dangereusement**.

1. **Modèle unifié côté Rust**
   - Introduire `VaultEntry { relativePath, name, extension, kind, sizeBytes, modifiedAt, editable, readable, viewable }` (types `markdown | pdf | csv | audio | image | text | other`).
   - Ajouter `list_entries(root)` : parcourt le vault (mêmes règles d'ignorés que `list_notes`) et liste **tous les fichiers non ignorés** du vault. Les types disposant d'un viewer : `.md`, `.pdf`, `.csv/.tsv/.tab`, `.mp3/.wav/.m4a/.aac/.ogg/.oga/.opus/.flac` (puis images/texte plus tard) ; tous les autres (`.pptx`, `.docx`, `.zip`, …) ont `kind: "other"`, `viewable: false` et restent visibles/recherchables par nom (ouverture externe desktop / téléchargement web). La **liste blanche d'aperçu** (`resolve_asset_path` / viewers) reste distincte de la liste des fichiers visibles.
   - Compatibilité API : conserver `notes` (`.md`) dans `VaultInfo` et ajouter `files` (ou `entries`) ; ne casser ni les tests existants ni le frontend avant migration.
2. **Résolution sécurisée d'un asset**
   - Généraliser `resolve_note_path` en `resolve_asset_path(root, rel, allowed_exts)` :
     - chemin obligatoirement relatif, pas de `..`, pas de lettre de lecteur, pas de segments vides ;
     - canonicalisation + contrôle `starts_with(root)` et refus des symlinks sortants ;
     - liste blanche d'extensions (les `.md` ne passent pas par cet endpoint) ;
     - taille maximale (ex. 100 Mo pour un PDF ou un audio) et lecture bornée.
3. **Deux transports pour les octets**
   - **HTTP** : `GET /api/assets/{*path}` (axum), derrière le middleware Bearer :
     - `Content-Type` déduit de l'extension, `Content-Length`, `Content-Disposition: inline`, `X-Content-Type-Options: nosniff` ;
     - `Accept-Ranges: bytes` (utile pour le chargement progressif pdf.js sur mobile) ;
     - jamais de `.md`/`.html`/script actif servi depuis cette route ; SVG traité avec prudence (sandbox/assainissement ou hors v1).
     - Nota : les balises `<img>` n'envoient pas l'en-tête `Authorization` ; pour les images en mode web, prévoir un chargement `fetch()` authentifié → blob URL (même mécanisme que le PDF), ou un jeton d'asset éphémère.
   - **Desktop Tauri** : commande `read_asset_cmd(relativePath, expectedRoot)` renvoyant les octets bruts (`tauri::ipc::Response`), pas un tableau JSON volumineux ; pas de nouvelle permission de protocole nécessaire.
4. **Frontend**
   - Résolveur d'URL : `vault-asset:<chemin>` / `vault-file:<chemin>` → blob URL (desktop : invoke ; web : fetch authentifié), avec libération des blobs.
   - ✅ Fait : affichage des images `![[Image.png]]` / `![](image.png)` (taille `|300` / `|300x200`, placeholder « fichier introuvable ») en Lecture/Split et Live Preview, via `readAttachment` → blob URL.
   - Arborescence : **un seul arbre** avec icône/badge par type (MD, PDF, CSV, audio, autre) et nœud fichier cliquable (les dossiers sans note mais contenant des fichiers apparaissent enfin). Les 3 vues existantes (Fichiers / Récents / Bookmarks) restent ; PDF, CSV, audio et autres fichiers apparaissent dans Fichiers et Récents (lecture seule, pas de favori pour les non-`.md`).
   - **Filtres par type de fichier** dans la sidebar, combinables avec le filtre texte existant : `Tous`, `Notes` (`.md`), `PDF`, `CSV`, `Audio`, `Autres` (types sans visionneuse), puis `Images`, `Texte`, … à mesure que les types sont ajoutés. Libellés i18n FR/EN, état du filtre persisté (`localStorage`), compteur ou état vide explicite ; le filtre de type s'applique aussi aux vues Récents.
   - **Filtre texte de l'explorateur façon Everything** (voir Phase 2b) : le champ de filtre actuel `noteFilter` applique la même logique ET/sous-chaîne sur `nom.ext` à tous les fichiers du vault, en desktop comme en web.
   - Bouton/rafraîchissement manuel de la liste (les fichiers externes restant sans watcher).

### Phase 1 — Affichage PDF dans la fenêtre principale

1. **Lecteur `pdfjs-dist`** (Apache-2.0, embarqué, aucun réseau) monté dans un panneau `#pdfViewer` :
   - rendu `canvas` page par page, virtualisé via `IntersectionObserver` pour les gros documents ;
   - couche texte pdf.js pour la sélection/copie et la recherche dans le document ;
   - barre d'outils : page X/Y, zoom −/+, ajuster largeur, rotation, aller à une page, ouvrir en externe (fallback Tauri opener / nouvel onglet), fermer ;
   - états d'erreur : PDF corrompu, PDF protégé par mot de passe (invite), message clair + ouverture externe.
2. **Bundling Vite**
   - Worker pdf.js servi localement (`new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url)`), donc `worker-src`/`script-src 'self'` suffisent : **aucun assouplissement CSP** (pas de `object-src`, pas de `frame-src`, pas de `blob:` script).
3. **Routage d'ouverture**
   - `selectNote` (ou `selectDocument`) distingue le type : `.md` → flux actuel ; `.pdf` → sauvegarde de la note dirty en cours puis ouverture du viewer.
   - Réutiliser `selectToken`/`vaultEpoch` contre les courses ; détruire le `loadingTask` pdf.js et libérer les canvas à la fermeture.
   - `state.current` doit pouvoir décrire aussi un document non éditable (`kind`, pas de contenu texte).
4. **UI**
   - Masquer l'éditeur et la barre de formatage en mode PDF, statut « Lecture seule » (i18n FR/EN).
   - **Lecture seule uniquement** : aucun enregistrement possible, pas d'autosave sur un PDF ; boutons suppression et favori masqués/désactivés pour un PDF (le backend `toggle_bookmark`/`delete_note` reste limité aux `.md` en v1).
5. **Liens wiki**
   - Dans `preprocess_wiki_links` : distinguer image / PDF / note. `[[doc.pdf]]` et `![[doc.pdf]]` ouvrent le viewer (ou carte cliquable) ; le clic dans l'aperçu route vers le bon type.

### Phase 2 — Recherche par nom et contenu (PDF, CSV, audio)

1. **Schéma d'index**
   - Table `documents` (ou colonnes ajoutées à `notes`) : `relative_path`, `title`, `kind`, **`extension`** (minuscule, sans point), **`name_ext_norm`** (nom complet + extension, normalisé casse/accents, pour le matching sous-chaîne façon Everything), `modified_at`, `size_bytes`, `pages`/`pages_json`, FTS5 sur titre + contenu.
   - `PRAGMA user_version` : version différente → index mis en quarantaine et reconstruit automatiquement (mécanisme `open_or_reconcile` déjà présent). L'index reste hors vault.
   - `SearchResult` gagne `kind` et éventuellement `page` (numéro de page de la correspondance) sans casser les champs existants (`relativePath`, `title`, `score`, `matchedTermCount`, `totalTermCount`, `snippet`).
   - Le titre (stem) reste indexé/tokenisé comme aujourd'hui pour la recherche de contenu et le classement ; `name_ext_norm` est dérivé du **nom du fichier incluant l'extension** (ex. `2026_03_14 - projet alpha.pdf`).
2. **Sémantique de requête du vault (alignée Everything pour les noms)**
   - **Principe** : la requête est découpée en termes séparés par des espaces (guillemets pour une phrase contenant des espaces), **tous requis (ET)**, insensibles à la casse et aux accents. Chaque terme est cherché comme **sous-chaîne littérale** dans `nom.ext` — les séparateurs `_`, `-`, `.` font partie de la chaîne — donc `.pdf`/`.pptx` matche l'extension, `2026` matche `2026_03_14`, `wall` matche `wallix`. Pas de joker ni de regex en v1 (réservés à une extension ultérieure façon Everything).
   - **Jetons d'extension (`.` initial)** : un terme commençant par `.` (ex. `.pdf`, `.pptx`, `.csv`) n'est satisfait **que** par la présence littérale dans `nom.ext` — jamais par le contenu — et constitue une contrainte dure (un fichier sans `.pdf` dans son nom n'est jamais candidat). Un fichier nommé `x.pdf.md` contient littéralement `.pdf` et reste donc candidat (comportement Everything), tandis que `x.md` est exclu.
   - **Termes texte** : en mode vault, un terme est satisfait soit par une sous-chaîne dans `nom.ext`, soit par le **contenu indexé** (notes `.md`, texte PDF page par page, texte CSV, tags audio) via le moteur existant (tokenisation, accents, fautes OSA bornées pour le contenu). Les correspondances dont **tous les termes sont dans le nom+ext** passent avant celles trouvées seulement dans le contenu, puis exactes avant fautes, puis correspondance de phrase.
   - **Correspondances complètes / partielles** : comme aujourd'hui, s'il existe au moins un résultat complet (tous les termes + contrainte d'extension), seuls les complets sont affichés ; sinon repli sur les partiels **respectant la contrainte d'extension**, avec indication claire « résultats partiels ». Dans le filtre de l'explorateur (Phase 2b), seuls les complets stricts sont affichés (ET strict sur `nom.ext`).
   - **Sans jeton d'extension** (`projet alpha 2026`) : recherche nom+ext ET contenu sur tous les types ; `pdf` sans point matche aussi les `.pdf` (sous-chaîne de `nom.ext`) et les contenus qui parlent de PDF.
   - **Tous les fichiers du vault participent au matching par nom**, y compris ceux sans visionneuse ni contenu indexé (ex. `.pptx`) ; seuls les types indexés peuvent aussi remonter par leur contenu.
   - **Exemple illustratif (noms fictifs, aucun fichier réel requis)** : avec `2026_03_14 - projet alpha.pdf` et `2026_07_02 - notes projet alpha.pdf` dans le vault, `".pdf projet alpha 2026"` affiche ces deux PDF (tous les termes dans `nom.ext`) ; une note `2026_03_14 - projet alpha.md` est exclue (pas de `.pdf` dans son nom) et une note dont le contenu contient « pdf projet alpha 2026 » n'est pas candidate (`.pdf` n'est jamais satisfait par le contenu). Avec `2026_03_14 - projet alpha.pptx`, `".pptx projet alpha 2026"` le liste même sans extraction de contenu. Les noms exacts de l'exemple initial ne sont **pas** des données à rechercher ni à coder en dur : seules la syntaxe et la sémantique comptent.
   - **UI** : placeholder d'aide ex. `projet alpha 2026 ou .pdf projet alpha 2026` ; requête trop longue (> 200 caractères ou > 8 termes, comme aujourd'hui) refusée proprement ; surlignage des occurrences dans le nom et le snippet ; badge de type `MD`/`PDF`/`CSV`/`Audio`/`Autre`.
3. **Extraction texte côté Rust (cœur partagé)**
   - Option de départ recommandée : crate **`pdf-extract`** (pur Rust, aucune dépendance système → Windows et Docker simples).
   - Extraire **page par page** pour stocker la page de chaque correspondance et ouvrir directement le PDF à la bonne page en cas de repli/partage de texte.
   - Valider par un petit banc d'essai sur des PDF réels (accents français, ligatures, deux colonnes, tableaux).
   - Si qualité insuffisante : basculer derrière la même interface vers **`pdfium-render`** (+ binaire pdfium par plateforme). À éviter : `mupdf` (AGPL), appel à `pdftotext` système.
   - Cas dégradés :
     - PDF scanné / image seule → indexer quand même le **nom**, marquer « sans texte extractible » ;
     - PDF chiffré → nom seulement ; le viewer demande le mot de passe ;
     - plafonds (taille, nombre de pages, caractères extraits) pour borner temps/mémoire.
4. **Pipeline d'indexation**
   - Extraction dans `spawn_blocking` (desktop) / thread de fond au démarrage (serveur, déjà le cas pour `reconcile`).
   - Détection des changements par `modified_at` + `size` pour ne réextraire que ce qui a bougé.
   - Étendre `ReindexStatus` (ex. `pdfsIndexed` / `filesIndexed`) si besoin ; `POST /api/reindex` et « Reconstruire l’index » couvrent notes + PDF.
5. **UX de recherche**
   - Résultats avec badge `MD`/`PDF`/`CSV`/`Audio`/`Autre` et, pour un PDF, `page N` ; clic → ouvre le fichier dans son viewer (et saute à la page / surligne la requête pour un PDF) ; pour un type sans visionneuse : ouverture externe (desktop) ou téléchargement (web).
   - Filtres « Tout / Notes / PDF / CSV / Audio / Autres » dans le panneau `Ctrl/Cmd+K` (cohérents avec les filtres de la sidebar) ; recherche limitée au **vault** (aucun index disque).
   - Dans le viewer : recherche interne pdf.js avec surlignage, résultat suivant/précédent.

### Phase 2b — Logique Everything dans l'explorateur du vault (desktop + web)

But : appliquer la **même logique que voidtools Everything** aux fichiers **du vault**, dans l'explorateur de fichiers de l'application, à l'identique en desktop Windows et en web/Docker (le serveur HTTP voit le même vault monté). Taper `".pptx 2026 wallix"` dans le filtre de l'explorateur liste tous les fichiers du vault dont `nom + extension` contient ces 3 termes, même sans visionneuse.

1. **Règles de matching (communes à l'explorateur et à la recherche vault)**
   - Découper la requête sur les espaces (guillemets pour une phrase contenant des espaces) ; **tous les termes sont requis (ET)**.
   - Normaliser casse + accents (NFKD, minuscules, marques combinantes retirées) en **conservant la ponctuation** (`.`, `_`, `-`, espaces) ; chaque terme doit être une **sous-chaîne littérale** de `nom + "." + extension` normalisé. Ex. `.pptx` matche l'extension, `2026` matche `2026_03_14`, `wall` matche `wallix`. Requête vide = tous les fichiers ; aucun terme = rien.
   - **Pas de flou**, pas de jokers ni de regex en v1 (extensions possibles plus tard, façon Everything), pas de repli partiel : un fichier qui ne contient pas tous les termes est exclu. La contrainte de type de la sidebar (chips `Tous/Notes/PDF/CSV/Audio/Autres`) se combine en ET avec la requête texte.
   - La logique étant purement textuelle sur `nom.ext`, elle s'exécute sur les fichiers du vault déjà listés (`list_entries`) — aucun scan de disque, aucune racine supplémentaire, aucun contenu lu pour le filtre de l'explorateur.

2. **Explorateur (sidebar)**
   - Le champ de filtre actuel (`noteFilter`) remplace son `includes(q)` par le matching multi-termes ET ci-dessus, appliqué aux **trois vues** (Fichiers, Récents, Bookmarks) et à tous les fichiers du vault (y compris `kind: "other"`).
   - Helper JS pur et testé (`matchesNameQuery(nameExt, query)`, normalisation alignée sur `normalize_text` Rust) pour un filtrage instantané côté client ; placeholder i18n ex. `Filtrer : .pptx 2026 wallix` ; compteur de résultats / état vide ; effacement rapide.
   - Arborescence : les dossiers ne contenant que des fichiers non-Markdown apparaissent ; icône/badge par type ; un fichier `other` cliqué n'ouvre pas de viewer : desktop → `opener` (application par défaut), web → téléchargement via `/api/assets/{*path}` en `Content-Disposition: attachment` (jamais rendu inline pour les types non whitelistés).

3. **Dialogue de recherche `Ctrl/Cmd+K` (vault)**
   - Même parseur/matching de noms côté backend (`core/search.rs`), appliqué à **tous** les documents du vault (`documents.name_ext_norm`, y compris `other`), en plus de la recherche de contenu des types indexés (Phase 2).
   - SQL : `instr(name_ext_norm, ?terme) > 0` pour chaque terme (échappement inutile sans LIKE, sûr car paramètres liés) ; volume vault (centaines à dizaines de milliers de fichiers) donc pas besoin de FTS trigram au départ — index dérivé `documents` déjà présent, hors vault, reconstructible.
   - Résultats « nom+ext » (tous fichiers, terms surlignés dans le nom) et résultats « contenu » (PDF/CSV/audio/notes) fusionnés : les correspondances dont tous les termes sont dans le nom passent avant celles trouvées seulement dans le contenu.
   - Parité desktop/HTTP : `search_notes_cmd` et `POST /api/search` retournent exactement la même structure (`SearchResponse` étendue `kind`, `page?`, `matchKind?: "name" | "content"` optionnel) ; les deux enveloppes appellent le même cœur Rust.

4. **Contraintes / confidentialité**
   - Aucun index hors vault, aucune lecture de fichiers hors vault, aucune nouvelle permission filesystem : tout reste dans le vault courant et dans l'index dérivé hors vault existant.
   - Types non whitelistés : jamais servis inline (pas de HTML/SVG/JS actif) ; téléchargement attaché en web, ouverture par l'OS en desktop.

### Phase 3 — Visionneuse CSV / TSV (lecture seule)

1. **Détection et lecture**
   - Extensions : `.csv`, `.tsv`, `.tab` → `kind: "csv"` ; `Content-Type: text/csv; charset=utf-8` (ou `text/tab-separated-values`).
   - Rust (`core/csv.rs` ou helper texte) : lecture bornée (ex. 20 Mo / plafond de caractères), décodage BOM UTF-8 puis repli `encoding_rs` + `chardetng` (UTF-8 → Windows-1252/Latin-1 pour les exports Excel FR), normalisation des fins de ligne, refus des fichiers binaires (octets NUL / texte invalide).
   - Vérifier la taille avant parsing ; au-delà du plafond : message clair + ouverture externe.
2. **Parsing et rendu frontend**
   - **PapaParse** (MIT, embarqué) dans un worker local : guillemets RFC 4180, champs multi-lignes, détection automatique du séparateur (`,`, `;`, tabulation, `|`) avec sélecteur manuel de secours, première ligne comme en-tête (case à cocher), plafond de colonnes (ex. 100).
   - Tableau **virtualisé** (fenêtrage des lignes, ex. 200 lignes visibles) avec en-tête collant, largeurs de colonnes, troncature visuelle des cellules longues, compteur lignes × colonnes.
   - Rendu 100 % `textContent` : aucune interprétation HTML et **aucune évaluation de formule** ; fallback « texte brut » si le parsing échoue.
   - Barre d'outils : nb lignes/colonnes, séparateur, en-tête on/off, filtre rapide dans la table (optionnel), ouvrir en externe.
3. **Recherche**
   - Texte intégral indexé avec le même `normalize_text`/`tokenize` que les notes (plafond de caractères extraits), résultats avec badge `CSV` ; clic → ouvre le tableau.
   - Les valeurs numériques/accents sont normalisées comme pour les notes ; recherche structurée par colonne (`col:valeur`) reportée plus tard.
4. **Actions** : lecture seule uniquement (pas d'édition, pas de favoris/suppression en v1), cohérent avec les PDF.

### Phase 4 — Lecteur Audio (lecture seule)

1. **Formats et lecture**
   - Extensions v1 : `.mp3`, `.wav`, `.m4a`, `.aac`, `.ogg`, `.oga`, `.opus`, `.flac` → `kind: "audio"` (audio uniquement, pas de vidéo). Si le codec n'est pas décodable par le WebView/navigateur : message + ouverture externe.
   - Chargement via le même pipeline d'assets (fetch authentifié → blob URL, cap ex. 100 Mo ; le blob permet le seek). Range/streaming `MediaSource` pour les gros fichiers audio : plus tard.
   - **CSP à ajuster** (seule modification nécessaire) : ajouter `media-src 'self' blob:` et `blob:` à `img-src` (pochettes/couverture) dans `src-tauri/tauri.conf.json` **et** `frontend/nginx.conf` ; `object-src 'none'` et `script-src` inchangés.
2. **Métadonnées (crate `lofty`, pur Rust)**
   - Extraction tags ID3v2 / MP4 / Vorbis : titre, artiste, album, année, piste, genre, durée, pochette intégrée (première image, taille plafonnée).
   - Repli si pas de tags : nom du fichier ; fichier corrompu → lecture quand même si décodable, sinon erreur propre.
   - Même extraction utilisée pour l'index (pas de double implémentation).
3. **UI du lecteur**
   - Panneau `#audioViewer` : pochette (ou vignette neutre), titre/artiste/album/année, format, taille, date, durée, contrôles lecture/pause, barre de progression + seek, volume, ±10 s, ouvrir en externe.
   - Pas de lecture automatique au démarrage ; un seul lecteur à la fois ; `pause()` + libération de l'URL blob à la fermeture / changement de fichier / changement de vault ; jeton anti-course comme pour les autres viewers.
   - Raccourcis clavier quand le lecteur a le focus (Espace, flèches), accessibilité RGAA (labels, focus visible).
   - Lecture seule : pas d'édition de tags, pas de favoris/suppression en v1.
4. **Recherche**
   - Indexation du nom de fichier + tags texte (titre, artiste, album, genre, année) ; résultats avec badge `Audio` ; clic → ouvre le lecteur.
   - Pas de transcription audio en v1 (Whisper/STT optionnel plus tard, hors périmètre local-first léger).

### Phase 5 — Finitions

- Mémoriser dernière page/zoom PDF, position audio et filtre/en-tête CSV (cache local ou préférence, hors vault).
- Sommaire / signets PDF (outline) si présente dans le fichier.
- Favoris et suppression (Corbeille) pour PDF/CSV/audio.
- Rafraîchissement des fichiers externes : bouton explicite puis, optionnellement, watcher `notify`.
- Ouverture d'un PDF depuis un lien profond issu de la recherche.

---

## 4. Types de fichiers — idées classées par valeur / effort

| Type | Visualisation dans la fenêtre | Recherche | Effort |
|---|---|---|---|
| **PDF** | pdf.js canvas + couche texte, barre d'outils, recherche interne | Nom + contenu indexé page par page ; badge + page | Moyen/Élevé (demandé) |
| **Texte / code** (`txt`, `log`, `json`, `yaml`, `xml`, `ini`, `toml`, code) | CodeMirror en lecture seule monospace, coloration | Texte intégral (même tokenizer), plafond de taille | **Faible** — réutilise l'éditeur |
| **Images** (png, jpg, webp, gif, bmp ; **svg à assainir/sandboxer**) | Zoom/pan, dimensions, poids | Nom de fichier (+ EXIF plus tard) ; OCR optionnel plus tard | **Faible** — réutilise le pipeline assets et corrige les embeds |
| **CSV / TSV** ✅ | Tableau virtualisé (PapaParse), séparateur auto, en-tête, filtre rapide | Texte intégral indexé, badge `CSV` | Faible/Moyen (inclus) |
| **DOCX / ODT** | Rendu HTML lecture seule ou extraction structurée (zip + XML, sans Office) | Texte intégral | Moyen |
| **XLSX / ODS** | Tableau par feuille (`calamine` → JSON) | Texte des cellules | Moyen |
| **PPTX** | Extraction par diapositive | Texte | Moyen/Élevé |
| **EPUB** | Lecteur par chapitres (epub.js ou extraction) | Texte intégral | Moyen/Élevé |
| **Audio** ✅ (mp3, wav, m4a, aac, ogg, opus, flac) | Lecteur HTML5 `<audio>` + pochette + tags (`lofty`), blob authentifié | Nom + tags (ID3/MP4/Vorbis) ; transcription plus tard | Moyen (inclus) |
| **Vidéo** (mp4, webm) | Lecteur HTML5 vidéo (Range/streaming plus tard) | Nom + métadonnées | Moyen (plus tard) |
| **EML / ICS** | Lecture en-têtes/corps/événements | Texte | Faible/Moyen |
| **HTML** | **Ne jamais exécuter** : texte extrait ou aperçu assaini | Texte | Moyen (sécurité) |
| **Notebook `.ipynb`** | Cellules Markdown + code en lecture seule | Texte/code | Moyen |
| **`.canvas` / drawio** | Rendu graphique ou source | Texte JSON | Spécifique Obsidian |
| **Archives `.zip`** | Liste du contenu uniquement | Noms | Faible/Moyen |
| **OCR des PDF scannés / images** | — | OCR local ONNX (lot B, voir [ocr.md](./ocr.md)) ; Windows.Media.Ocr déjà utilisé sous Windows | Plus tard |

**Ordre conseillé** : PDF → CSV → Audio (périmètre validé v1) → Texte/code + Images (rapides, valident le socle) → DOCX/XLSX → EPUB/Vidéo. Les scans/OCR restent une option ultérieure à part.

---

## 5. Sécurité et garde-fous

- Whitelist d'extensions et de types MIME ; aucun fichier hors vault (canonicalisation, refus symlinks, `..`, chemins absolus).
- Taille maximale par asset et par document indexé ; lecture bornée.
- Ne jamais exécuter de HTML/SVG/JS contenu dans un fichier du vault ; pas de `<iframe>`/`<embed>` non maîtrisé, CSP inchangée pour le PDF/CSV. Seule exception cadrée pour l'audio : `media-src 'self' blob:` et `blob:` ajouté à `img-src` (pochettes/images chargées via blob authentifié), jamais sur `script-src` ni `object-src`.
- CSV : aucune formule évaluée, cellules en `textContent`, plafonds lignes/colonnes/taille ; audio : tags/pochettes traités comme données non fiables (taille d'image plafonnée), pas de lecture automatique.
- Auth Bearer conservée sur `/api/assets/*`, `/api/search`, `/api/reindex` ; aucun token journalisé ; en web, charger les binaires par `fetch()` authentifié plutôt qu'une URL de balise.
- Suppression uniquement via Corbeille (`trash`), jamais de `remove_file` sur un fichier utilisateur.
- Index dérivé hors vault ; migration de schéma par quarantaine + reconstruction, sans toucher aux sources.
- Aucun chemin personnel ni contenu de vault réel dans les fixtures, docs ou commits (cf. règles `CONTEXT.md`).

---

## 6. Tests / TNR à prévoir

- **Fixtures suivies dans Git** (`tests/fixtures/`) : PDF texte avec accents, PDF scanné (image seule), PDF chiffré, PDF multi-pages ; CSV avec guillemets/champs multi-lignes/séparateur `;`/BOM/Windows-1252 + un CSV malformé ; petit WAV généré (ou mini MP3 avec tag ID3) pour l'audio, sans contenu protégé.
- **Rust** :
  - `resolve_asset_path` : extension refusée, traversée `..`, sortie du vault, symlink, taille max ;
  - extraction + indexation + recherche par nom et par contenu, page retournée, PDF scanné/chiffré (nom seul) ;
  - **cas synthétique vault** (fixtures créées pour le test, noms fictifs génériques ex. `2026_03_14 - projet alpha.pdf`, `2026_07_02 - notes projet alpha.pdf`, `2026_03_14 - projet alpha.md`, `memo.md` contenant « pdf projet alpha 2026 » — aucun nom réel du vault n'est utilisé) → `search(".pdf projet alpha 2026")` retourne exactement les deux PDF (complètes 4/4, `kind: pdf`, pas de `.md`) ; une note `.md` dont le contenu contient les mots mais pas `.pdf` dans le nom est exclue ; `search("projet alpha 2026")` inclut PDF et notes ; `.PDF` insensible à la casse ; terminaison `x.pdf.md` candidate car contenant littéralement `.pdf` ; sous-chaînes `wall` → `wallix`, `2026` → `2026_03_14` ; sans correspondance complète, partiels uniquement dans la contrainte d'extension ;
  - migration/version d'index et reconstruction ;
  - résolution des cibles wiki-links PDF ;
  - **recherche par nom façon Everything (Phase 2b)** : vault temporaire fictif contenant `2026_03_14 - projet alpha.pptx`, `2026_07_02 - notes projet alpha lgo.pptx`, `2026_03_14 - projet alpha.md`, `autre.pptx` (aucun nom réel) → filtre/`search(".pptx projet alpha 2026")` retourne exactement les deux `.pptx` (ET strict ; `autre.pptx` et le `.md` exclus) sans extraction de contenu pour les `.pptx` ; sous-chaîne (`wall` → `wallix`, `2026` → `2026_03_14`), casse/accents, phrase entre guillemets, requête vide = tous, aucun partiel ;
  - **parité Rust ↔ JS** : `matchesNameQuery` JS et le matching Rust produisent les mêmes verdicts sur le même jeu de cas ; `search_notes_cmd` et `POST /api/search` (desktop ↔ serveur) retournent les mêmes résultats ;
  - `list_entries` liste aussi les types sans visionneuse (`kind: other`) ; un asset non whitelisté n'est jamais servi inline (web : `Content-Disposition: attachment`) ;
  - CSV : transcodage encodage, refus binaire, plafond de taille, indexation du texte ;
  - audio : extraction des tags (`lofty`), repli nom de fichier, tags absents/corrompus, indexation nom + tags.
- **HTTP** : `/api/assets/*` exige le token, `Content-Type` correct (`application/pdf`, `text/csv; charset=utf-8`, `audio/mpeg`, …), 404 propre, pas de traversée ; `/api/entries` liste PDF/CSV/audio ; recherche étendue.
- **JS** : routage par type (md/pdf/csv/audio), filtres par type de la sidebar, rendu des résultats (badge + page + segments sûrs, surlignage des termes dans le nom), parsing CSV (séparateur, guillemets, en-tête, virtualisation), cycle de vie des viewers (destruction pdf.js, libération blob audio, pause à la fermeture, absence de course), filtre de l'explorateur façon Everything (`matchesNameQuery` : ET, sous-chaîne, casse/accents, phrase entre guillemets, requête vide) combiné aux filtres de type et aux 3 vues (Fichiers/Récents/Bookmarks), i18n FR/EN.
- Vérifier la CSP audio (`media-src 'self' blob:`, `img-src ... blob:`) dans le desktop et le web.
- Passer la porte TNR complète (`npm test`, + tests serveur `--features server`) et mettre à jour `CONTEXT.md` / `STACK.md` / `CHANGELOG.md`.
- Validation runtime restante : navigateur (web/Android) et WebView2 desktop.

---

## 7. Points à trancher

### Actés
1. **Lecteur PDF** : **pdf.js embarqué** (rendu canvas + couche texte, worker local), pas de lecteur natif `<iframe>`. ✅
2. **Arborescence** : **arbre unique** avec icônes/badges par type + **filtres par type de fichier** dans la sidebar. ✅
3. **PDF et actions** : **lecture seule uniquement** en v1 (pas de suppression ni de favoris sur les PDF). ✅
4. **Types v1** : ajouter **CSV/TSV** (visionneuse tableau) et **Audio** (lecteur) en lecture seule, avec filtres `CSV` et `Audio` dans l'arborescence. ✅
5. **Sémantique de recherche alignée Everything** : termes ET en sous-chaîne dans `nom.ext` (`.pdf`/`.pptx` = contrainte littérale de nom, jamais contenu) + contenu indexé en mode vault ; exemple illustratif à noms fictifs, aucun fichier réel requis. ✅
6. **Logique Everything dans l'explorateur du vault** : termes ET en sous-chaîne littérale sur `nom.ext`, tous fichiers du vault (y compris `.pptx` sans visionneuse), dans l'explorateur + la recherche, **desktop Windows et web/Docker à l'identique** ; aucun index disque hors vault. ✅

### Ouverts
7. **Extraction texte** : partir sur `pdf-extract` (pur Rust) avec banc d'essai, basculer sur `pdfium-render` si nécessaire ?
8. **Priorité des types restants** : Texte/code + Images d'abord, puis Office/EPUB/Vidéo ?
9. **Rafraîchissement externe** : simple bouton « Rafraîchir » ou watcher `notify` dès cette version ?
10. **Audio volumineux** : blob complet plafonné à 100 Mo en v1, ou streaming Range/MediaSource dès la v1 ?
11. **Ouverture des types sans visionneuse en web** : téléchargement via `/api/assets/{*path}` en `attachment` (proposé) ou message « aperçu non pris en charge » seulement ?

---

## 8. Checklist d'implémentation

### Phase 0 — Socle fichiers + assets
- [ ] Types Rust `VaultEntry` / `kind` et `list_entries(root)`
- [ ] `resolve_asset_path` (whitelist, canonicalisation, plafond de taille)
- [ ] Route HTTP `GET /api/assets/{*path}` (Content-Type, Range, nosniff, auth)
- [ ] Commande Tauri `read_asset_cmd` (octets bruts) + enregistrement dans `invoke_handler`
- [ ] Transport JS `listFiles` / `readAsset` (invoke + fetch)
- [ ] Résolveur `vault-asset:` dans l'aperçu Markdown + arborescence unique avec icônes/badges par type
- [ ] Filtres par type de fichier dans la sidebar (Tous / Notes / PDF / CSV / Audio), persistés, combinés au filtre texte
- [ ] Bouton de rafraîchissement de la liste

### Phase 1 — Visionneuse PDF
- [ ] Dépendance `pdfjs-dist` + worker bundlé Vite
- [ ] Panneau `#pdfViewer` (canvas virtualisé, couche texte)
- [ ] Barre d'outils (page, zoom, rotation, ajuster, ouvrir en externe, fermer)
- [ ] Routage `.md` / `.pdf` avec sauvegarde dirty et jeton anti-course
- [ ] Destruction du loadingTask / libération canvas, états d'erreur + mot de passe
- [ ] Masquage éditeur/formatage, statut lecture seule, suppression/favori masqués pour un PDF, i18n FR/EN
- [ ] Liens `[[doc.pdf]]` / `![[doc.pdf]]`

### Phase 2 — Recherche (PDF, CSV, audio)
- [ ] Crate d'extraction texte + extraction page par page (lecture seule, cas dégradés)
- [ ] Schéma d'index `documents`/`kind`/`extension`/`page` + `PRAGMA user_version` + quarantaine/reconstruction
- [ ] Réconciliation et indexation des PDF (desktop + serveur, `spawn_blocking`)
- [ ] `SearchResult.kind` / `page`, recherche par nom et contenu
- [ ] Parseur de requête : jetons `.ext` = filtre d'extension exact (union, sans flou), termes nom/contenu AND prioritaire, requête `.pdf` seule valide, casse ignorée
- [ ] Test synthétique `".pdf <terme> <terme> <année>"` → les 2 PDF attendus (pas les `.md`), avec fixtures fictives génériques (ne pas coder en dur les noms de l'exemple initial)
- [ ] UI recherche : badge type + page, filtre Tout/Notes/PDF/CSV/Audio, puce de filtre d'extension, ouverture à la page
- [ ] Recherche interne dans le viewer (surlignage, suivant/précédent)
- [ ] Indexer aussi CSV (texte) et audio (nom + tags) dans le même schéma `documents`
- [ ] Tests Rust/HTTP/JS + fixtures PDF/CSV/audio + mise à jour docs

### Phase 2b — Logique Everything dans l'explorateur du vault (desktop + web)
- [ ] `list_entries` expose tous les fichiers non ignorés du vault (`kind: other` + `viewable: false` pour les types sans viewer) et la sidebar les affiche avec icône/badge + filtre `Autres`
- [ ] Helper JS pur `matchesNameQuery(nameExt, query)` : découpage espaces/guillemets, ET strict, normalisation NFKD/casse/accents en conservant la ponctuation, sous-chaîne littérale ; requête vide = tous ; tests dédiés
- [ ] Filtre de l'explorateur (`noteFilter`) migré vers ce helper, appliqué aux vues Fichiers / Récents / Bookmarks + filtres de type ; placeholder i18n, compteur, état vide
- [ ] Matching backend Rust équivalent (`nom.ext` normalisé) dans `core/search.rs`, invoqué par `search_notes_cmd` et `POST /api/search` ; `SearchResult` étendu (`kind`, `page?`, `matchKind?`)
- [ ] Tous les fichiers du vault participent par le nom (y compris `.pptx` non indexé en contenu) ; classement nom-complet avant contenu, fusion des résultats
- [ ] Ouverture d'un fichier `other` : desktop → application externe (`opener`), web → téléchargement attaché via `/api/assets/{*path}` (jamais inline)
- [ ] Parité desktop Windows ↔ web/Docker vérifiée (même cœur Rust, mêmes résultats)
- [ ] Tests Rust/HTTP/JS sur fixtures fictives (ET strict, sous-chaîne, casse/accents, guillemets, vide, aucun partiel, `.pptx` listé) + i18n FR/EN
- [ ] Vérifier : aucun index hors vault, aucun scan disque, aucune nouvelle permission filesystem

### Phase 3 — Visionneuse CSV
- [ ] Extension `.csv/.tsv/.tab` → `kind: "csv"` + `Content-Type` texte
- [ ] Lecture texte bornée + décodage encodage (UTF-8/BOM, repli Windows-1252) + refus binaire
- [ ] Dépendance `PapaParse` (worker local) : séparateur auto + manuel, guillemets, champs multi-lignes
- [ ] Panneau `#csvViewer` : tableau virtualisé, en-tête collant/optionnel, compteur, filtre rapide, fallback texte brut
- [ ] Rendu `textContent` uniquement (aucune formule/HTML), plafonds lignes/colonnes
- [ ] Indexation texte CSV + ouverture depuis la recherche
- [ ] Lecture seule (favori/suppression masqués), i18n FR/EN, tests

### Phase 4 — Lecteur Audio
- [ ] Extensions audio v1 → `kind: "audio"`, `Content-Type` audio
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
