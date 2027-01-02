# LGO Sidian — Project Context

## What this app is

A **local-first** Markdown knowledge base intended to **replace Obsidian**. Notes are plain `.md` files stored in a user-owned vault folder (Obsidian-compatible: YAML frontmatter, `[[wiki-links]]`, `![[embeds]]`), never in a proprietary format. The same Rust core and Vite frontend are shipped as a **Tauri v2 Windows desktop app** and as an **HTTP server in Docker** so the vault can be edited from Android without Syncthing.

The UI is available in French (default) and English via the language selector (`src/js/i18n.js` + `messages.js` + `data-i18n*`). Repository: **https://github.com/lghio/lgo-sidian** (public).

**État actuel — 0.10.0 poussée sur `main`, non publiée (pas de tag ni de release)** ([V7](./PLAN/V7.md), [V8](./PLAN/V8.md)). La 0.10.0 (bump mineur) regroupe la 0.9.2 de `main` (Aide, Indexation) et la 0.9.3 locale, jamais publiées. **Tags → Ajouter** enregistre des groupes de tags : seules les notes portant tous les tags exacts apparaissent. Le tri par nom ou date de modification (`modifiedAt` du catalogue des notes, comme dans **Favoris** sous Windows et Docker), dans les deux sens, s’applique aux notes de chaque entrée sans réordonner les entrées ; le critère et le sens sont mémorisés localement. La barre **Créer ou importer** ajoute quatre raccourcis après Dashboard Navigator. Ouvrir un diagramme depuis **Diagrammes** garde la vue ; clic droit → **Révéler dans la vue Fichiers**. Dans le panneau gauche, les onglets sont en haut et les commandes s’adaptent à la vue active.

**GitHub — 2027-01-02** : la 0.10.0 est poussée sur `main` par-dessus [`7bcd92c`](https://github.com/lghio/lgo-sidian/commit/7bcd92ccaacbe00d5410728c26fe7cf3706213bf) (Aide et Indexation en 0.9.2, jamais publiée) ; ni tag `v0.10.0`, ni release, ni image GHCR, ni déploiement NAS. La dernière release Windows reste [`v0.9.1`](https://github.com/lghio/lgo-sidian/releases/tag/v0.9.1).

**Ajouts locaux non déployés — 2027-01-02** : logo commun à **À propos**, à Windows et au web ; icônes et regroupement des modes d’édition, de Dashboard Navigator et d’Indexation ; filtre surligné dans Fichiers. Sur le web, **Paramètres → Connexion serveur** reprend le champ de token et guide l’utilisateur si le serveur refuse l’authentification. Depuis Recherche, **Ouvrir l’indexation** affiche l’onglet sans reconstruire l’index ; le panneau liste jusqu’aux dix derniers fichiers réellement indexés et montre la progression de la reconstruction puis de l’extraction PDF/OCR (validée en JS : 407 réussis/17 ignorés, build Vite OK ; navigateur et Docker non rejoués). Historique : [CHANGELOG.md](./CHANGELOG.md).

**Validations ciblées — 2027-01-02** : logo, builds Vite et Windows avec les six tailles intégrées à l’EXE ; groupes et modes, 35 JS et 18 scénarios Edge ; Connexion serveur, 37 JS, 13 scénarios Chromium et 3 Edge ; surlignage Fichiers, 30 JS et Edge clair/sombre ; Indexation, 34 JS, 5 Edge, 27 serveur et 16 HTTP authentifiés, Rust lib 216 réussis/1 ignoré au rejeu. Les scénarios utilisent des fixtures isolées. NSIS, WebView2 natif et OCR ONNX réel non rejoués pour ces ajouts.

**TNR de synchronisation — 2027-01-02** : build Vite sans chargement des fichiers d’environnement ni écriture du bundle, `npm run test:js` (402 réussis, 17 HTTP ignorés hors fixture), cœur Rust (216 réussis, 1 mesure de latence ignorée) et binaire `server` seul (27/27) : PASS. Pas de nouveau test HTTP réel ni de déploiement.

**Galerie du coffre — lots 1 et 2, local et non publié (2027-01-02)** : un bouton à côté de **Dashboard Navigator** ouvre un onglet unique. Grille, recherche, tri, filtres combinables dossier/format (JPG/JPEG regroupés), tailles locales, visionneuse ajustable/100 % et actions Révéler/Copier/Déplacer. Le retour réutilise la grille et le cache blob borné partagé avec Dashboard/Diagrammes ; le catalogue s’actualise en arrière-plan, les entrées modifiées/déplacées/renommées/supprimées sont invalidées, les changements de coffre purgent le cache et les réponses tardives sont ignorées. Validation locale : `npm test` (build PASS, 417 JS réussis/17 HTTP ignorés hors fixture, Rust library 216/1 ignoré), serveur 27/27, `cargo check --all-targets` PASS ; tests ciblés 15/15 et Edge sur fixture synthétique 7/7 (rejoué après le rebuild : 7/7). Frontend Docker local reconstruit avec la Galerie ; parcours sur le coffre Docker et WebView2 natif non validés. L’indépendance de `img-gallery` demeure inchangée. Suite : [plan Galerie](./PLAN/gallery.md).

**TNR locale — cloche de mise à jour (2027-01-02)** : `npm test` PASS (build Vite, 423 JS réussis/17 HTTP ignorés hors fixture, 216 Rust lib réussis/1 ignoré) ; `updater.test.mjs` 24/24 ; Edge `editor-modes-browser.py` 18/18 (web, cloche masquée). Frontend seul, contrats Rust/HTTP/IPC inchangés. Non vérifiés : cycle réel GitHub (téléchargement/installation/relance) et rendu WebView2 clair/sombre.

**Dashboard Navigator V7 — local, non publié (2027-01-02)** : instantané en mémoire par session, revalidation à l’ouverture après 30 s ou invalidation, regroupement 250 ms et actualisation manuelle. Un refus d’accès ou un changement de session purge les données ; la reconnexion Web déclenche une resynchronisation même avec un curseur encore valide. TNR : Vite OK, 417 JS réussis/17 HTTP ignorés hors fixture, Rust lib 216 réussis/1 mesure ignorée, serveur 27/27, HTTP authentifié isolé 16 réussis/1 ONNX ignoré. Contrats Rust/HTTP/IPC inchangés. Mesures et limites navigateur : [plan V7](./PLAN/V7.md#validation-et-limites).

**TNR locale — tri Tags par date de modification (2027-01-02)** : build Vite OK ; JS ciblé 34/34 ; Edge 3/3 et Chromium Tags 8/8 sur fixtures isolées. La fixture de tri distingue la modification du nom et de la création, vérifie les deux sens et la préférence après rechargement. Rust : 216 tests lib réussis/1 mesure de latence ignorée, serveur 27/27, checks desktop et serveur OK. Le CRUD HTTP authentifié Windows 1/1 confirme `modifiedAt` contre la mtime du fichier. Sur un bind mount temporaire en lecture seule Docker Desktop/Windows, les trois mtime correspondent à l’hôte ; le conteneur ne remonte pas les dates de création de cette fixture. Aucun toast nécessaire. WebView2 natif non rejoué.

**TNR locale — entrées multi-tags (2027-01-02)** : `npm test` PASS (build Vite, 397 JS réussis/17 HTTP ignorés hors fixture, 212 Rust lib réussis/1 mesure de latence ignorée) ; serveur 27/27, route Tags authentifiée 1/1 sur fixture isolée. Chromium 8/8 : trois saisies équivalentes via **Ajouter**, refus d’une virgule finale, rechargement et parcours existants. WebView2 non rejoué.

**TNR 0.9.3 (2027-01-02)** : `npm test` PASS (build Vite, 388 JS réussis/17 HTTP ignorés hors fixture, 211 Rust lib réussis/1 test de latence ignoré) ; binaire serveur 27/27 ; `cargo check --locked --all-targets` OK (desktop et `server`) ; HTTP authentifié isolé 16 réussis/1 skip ONNX opt-in. Edge sur fixtures : sidebar 9/9, Aide/Indexation 5/5 et déplacement d’image 5/5. Tags 5/5 et draw.io 4/4 en Chromium. WebView2 et auto-update non rejoués.

**TNR frontend ultérieure V7/V8 (2027-01-02)** : build Vite OK, 392 JS réussis et 17 HTTP ignorés hors fixture. Edge sur fixtures isolées : création/import global, rail au clavier, filtres, tri, arbres et états coffre/module. Panneau à 260 px : 1 à 3 rangées de commandes ; à 320/390 px de viewport tactile, cibles d’au moins 44 × 44 px, sans chevauchement. En arbre Diagrammes, jusqu’à 10 rangées au minimum de 100 px. Pas de nouveau rejeu Rust, HTTP réel, WebView2 ou Android physique pour V8. Détails et limites : [plan V8](./PLAN/V8.md).

**TNR frontend — Aide et Grille Diagrammes (2027-01-02)** : build Vite OK. Aide : 14 tests JS et 3 scénarios Edge sur fixture isolée (ordre, clavier, FR/EN et rendu à 320 px). Grille : 48 tests ciblés ; suite JS 396 réussis, 17 HTTP ignorés ; Chromium sur fixture isolée (aperçus visibles pour draw.io SVG, Excalidraw avec export voisin et Mermaid, préférences et cache au retour en Grille). WebView2 natif non rejoué ; pas de déploiement pour ces deux changements.

**TNR Diagrammes → Révéler (2027-01-02)** : 15 tests `diagramSidebar` réussis ; suite JS 398 réussis/17 HTTP ignorés ; `npm test` (212 Rust lib) et build OK. Comportement non rejoué en navigateur ni WebView2.

**Dernier rebuild Docker local 0.9.3** ([localhost:3038](http://localhost:3038)) : `app` et `frontend` reconstruits avec `.\rebuild_local_docker.ps1 -UseCache` le 2027-01-02 ; dernier passage après la Galerie lots 1–2 et son cache de miniatures (`frontend` recréé, conteneur `app` conservé car inchangé). Accueil HTTP 200, `/api/health` `ok` en `0.9.3`. Aucun contrôle sur les notes du coffre personnel, aucun commit, push, changement de version ou déploiement NAS.

**Contrôle du Docker inchangé après la TNR** : `GET /` et `GET /api/health` uniquement, HTTP 200 tous les deux (`status: ok`, version `0.9.3`). Ce contrôle ne valide pas le déploiement du correctif.

### Historique technique

**Rebuild Docker local précédent 0.9.3 (2027-01-02)** : `app` et `frontend` actifs (dont Diagrammes → Révéler) ; accueil HTTP 200, `/api/health` `ok` en `0.9.3`, JS servi vérifié par SHA-256. `/api/index/status` testé fonctionnellement sur fixture ; sur Docker local, seule la présence de la route a été vérifiée via `OPTIONS` sans déclencher sa lecture.

**Historique 0.9.1 (2027-01-01)** : V6 lot A et OCR ONNX opt-in (PP-OCRv5 derrière `ocr-onnx`, modèles hors dépôt). Smoke Windows x64 et inférence réelle sur fixture Linux Docker avec ONNX Runtime 1.22.0 validés, sans valider la qualité OCR générale. Le crash Windows OCR/COM sur threads réutilisés a été corrigé (`CoIncrementMTAUsage` process-wide + `trash` MTA) ; l’installateur refuse avant `mkdir` les cibles OCR dans le vault ou le dépôt, y compris alias Windows 8.3 et jonctions. Le watcher journalise `note_disappeared` sans changer la politique de retry. TNR historique après bump : 374 JS et 205 Rust lib réussis, serveur 23/23, `cargo check --locked --all-targets` OK, HTTP isolé 15 réussis/1 skip ONNX opt-in. Détails et résultats intermédiaires dans le [changelog](./CHANGELOG.md). Le smoke HTTP opt-in sur moteur réel et WebView2 restent à vérifier.

**Périmètre 0.7.0** : tableaux Markdown avancés, onglet **Modules intégrés** et commande **Copier en HTML**. Fonctionnalités frontend validées sur fixture isolée, sans changement fonctionnel Rust, IPC ni HTTP. Voir le [guide d’utilisation](./README.md#modules-intégrés) et le [journal technique](./CHANGELOG.md).

**Patch local 0.7.1** : l’ouverture d’une note ou d’une pièce jointe listable révèle par défaut sa sélection dans la vue Fichiers. Depuis la V7, un clic simple dans Favoris ou Tags conserve la vue d’origine. L’explorateur déplie les dossiers parents et fait défiler uniquement la liste si nécessaire. Un filtre est effacé uniquement s’il exclut le fichier. En Live Preview, les cellules excédentaires d’une ligne sont ignorées au rendu comme en Lecture, sans changement du Markdown ni des garde-fous d’édition.

**V4 0.7.5** ([plan](./PLAN/v4.md), [guide](./README.md#v4--version-locale-076)) : onglets internes (mode, sélection, défilement, historique d’annulation par note ; garde de sauvegarde), Dashboard Navigator natif (métadonnées des fichiers publics, statistiques, dates, filtres tags/YAML, liens, récents et favoris), rendu direct Excalidraw Markdown en Lecture/Split/Live, création de note ou de sous-dossier physique sans écrasement, lien Markdown externe, correcteur FR/EN hors ligne et optimisation de la vue Tags. La révélation Fichiers de 0.7.1 est conservée.

**V5, publiée en 0.7.8** ([plan](./PLAN/V5.md)) :
- Déplacement/renommage immédiat ; liens réécrits en arrière-plan sans dialogue (`update_links_cmd`).
- Copie du chemin relatif/absolu.
- Thèmes Dracula et Alucard.
- Nommage configurable des images collées.
- Barre de formatage à icônes Lucide (surlignage `==`, menus, débordement).
- Apparence des fichiers : icônes, couleurs et règles dans `file-styles.json`.
- Vue dessin en onglet plein pour les notes `.excalidraw.md` du plugin Obsidian : liens `[[ ]]`, dépôts depuis l’explorateur, bascule Markdown, export PNG/SVG automatique (`export_drawing_cmd`).

- Cœur Rust partagé (`src-tauri/src/core/`, **aucune dépendance Tauri**) : vault local, lecture/écriture atomique, création, suppression vers la Corbeille, rendu Markdown `comrak` + `[[wiki-links]]`, préférences strictes et index de recherche dérivé.
- Deux enveloppes au-dessus du même cœur : **Tauri v2 desktop** (`src-tauri/src/lib.rs`, feature `desktop` par défaut) et **serveur HTTP `axum`** (`src-tauri/src/bin/server.rs`, feature `server`, `--no-default-features --features server`, utilisé par Docker local et NAS). Les deux binaires sont séparés par des **features Cargo exclusives** (`required-features`) pour que `tauri build` n'embarque que `lgo-sidian.exe`.
- Frontend Vite + CodeMirror 6 unique (`src/`), transporteur dual (`src/js/transport.js`), **4 modes** : `edit` (texte brut, `Ctrl+1`), `live` (Live Preview façon VS Code : le bloc sous le curseur en source, le reste rendu par bloc, `Ctrl+2`), `split` (edit-preview côte à côte avec sync scroll/sélection, `Ctrl+3`), `view` (lecture seule, `Ctrl+4`), barre de formatage + raccourcis (`Ctrl+B/I/`, `Maj+X`), continuation de listes, recherche `Ctrl+F`, autocomplétion `[[` sur les notes du vault, sauvegarde auto + `Ctrl+S`, contrôle de conflit, i18n FR (défaut) / EN, badge de version dans la barre supérieure (`applyAppVersion` lu via `getAppInfo`, échec non bloquant).
- **Desktop Windows [v0.6.5 publié](https://github.com/lghio/lgo-sidian/releases/tag/v0.6.5)** (runs `52738942663` pour v0.6.4 et `52740041645` pour v0.6.5, `success`) : setup NSIS x64, `.sig` et `latest.json` présents sur GitHub. ⚠️ L'URL de `latest.json` pointe vers `api.github.com/.../releases/assets/<id>` au lieu de `browser_download_url` : vérifier qu'une 0.6.4 installée détecte et télécharge la 0.6.5. Installation WebView2 et cycle de mise à jour réel à tester.
- **Explorateur du vault** dans le panneau gauche : barre d’onglets horizontale — **Fichiers** (arbre et pliage persisté), **Récents** (20 dernières notes modifiées), **Favoris** (liste triable), **Tags** (arbre personnalisé) et **Diagrammes** (si le module est actif). Filtre local par nom et chemin, aussi par libellé/tag dans Tags ; recherche de contenu via la recherche du coffre. Le compteur FR/EN indique le total des notes Markdown du catalogue, indépendamment du filtre, dans **Fichiers** avec un coffre ouvert. Favori basculé par une icône marque-page au survol de chaque note ; persistance dans `<vault>/.lgo-sidian/bookmarks.json` et retrait automatique à la suppression d’une note.
- **Split bar verticale accessible** entre sidebar et vue principale : Pointer Events (dont le toucher), clavier, reset `Entrée`/double-clic. Desktop : 160..480 px (défaut 260 px), préférence par utilisateur/runtime. Mobile (jusqu’à 700 px) : 150 px par défaut, minimum 100 px et maximum adapté à la largeur disponible ; préférence `localStorage.sidebarWidthMobile` indépendante, jamais envoyée au serveur.
- **Recherche lexicale floue sans IA** dans titres/contenus : panneau `Ctrl/Cmd+Maj+F` (alias `Ctrl/Cmd+K`), normalisation Unicode, distance OSA bornée, multi-mots classés, extraits sûrs et index SQLite FTS5 persistant hors vault. Ce n'est pas un RAG génératif.
- **V7 — onglets Aide et Indexation** ([plan](./PLAN/V7.md)) : onglets de travail uniques, ouvrables depuis la barre supérieure ou la palette, même sans coffre. Aide FR/EN hors ligne ; Indexation lit l’état agrégé de l’index actif (notes Markdown, PDF, images et états des traitements), avec actualisation et reconstruction explicite. Un index indisponible n’est pas un index vide. Aucune recherche ni réconciliation à la consultation ; les réponses périmées sont ignorées après les transitions de coffre ou d’onglet.
- **V7 — entrées multi-tags** ([plan](./PLAN/V7.md), Docker local, non publié) : **Tags → Ajouter** accepte `#p1, #lgo`, `p1 lgo` ou `p1, lgo` ; l’entrée enregistrée liste les notes qui portent tous ses tags exacts.
- **PDF et images** : `.pdf 2026` filtre les PDF dont le nom ou le texte contient `2026`. L’aperçu en lecture seule remplace l’éditeur Markdown, depuis les résultats ou l’explorateur. Les PNG, JPG/JPEG, WebP, GIF et BMP restent recherchables par nom et texte OCR ; les SVG (dont l’export des dessins) sont listés, recherchables par nom et prévisualisés, sans indexation de texte. Le compteur, les tags et les favoris restent propres aux notes Markdown. Historique : [CHANGELOG.md](./CHANGELOG.md).
- **V2 — liens et navigation** : « Liens entrants » affiche les sources et les lignes cliquables, ou un état vide explicite. `Ctrl/Cmd+P` ouvre le switcher flou FR/EN des notes et commandes. `![[Note|Alias]]` seul sur une ligne affiche un embed en live (hors curseur), split et lecture, sans frontmatter ni HTML brut. Un clic sur le titre ouvre la note embarquée.
- **V2 — changements externes et menu** : `notify` réconcilie les `.md` visibles et les caches avant d'émettre les changements. L'UI rafraîchit l'explorateur, les récents, la recherche active et les rendus dérivés sans écraser la note modifiée localement. Le menu Windows suit la langue et les modes de l'UI ; son action Quitter n'aboutit qu'après sauvegarde. Le menu DOM web reste inchangé.
- **V3 (sur `main` depuis 0.5.5, publiée en Windows 0.6.0 ; [plan](./PLAN/V3.md) lots 1–3)** : « Liens entrants » compte aussi les liens Markdown `[t](chemin.md#frag)` et les liens de référence résolus (`core/links.rs`, aucun changement d'API). Vue **Tags** : arbre de nœuds `{ label, tag }` imbriquables, ordonnés par l'utilisateur, listant à plat les notes au tag exact ; configuration `<vault>/.lgo-sidian/tag-tree.json` et index dérivé `core/tags.rs`. `src/js/shortcuts.js` centralise les raccourcis : la palette `Ctrl/Cmd+P` les affiche, `Ctrl/Cmd+Maj+F` ouvre la recherche du vault (`Ctrl/Cmd+K` alias, `Ctrl/Cmd+F` inchangé dans la note).
- **Copier ou déplacer une note** : **Faire une copie** et **Déplacer vers…** (aussi `Ctrl+Maj+M`) ouvrent le même sélecteur FR/EN de dossiers physiques. Il inclut la racine et les dossiers vides, filtre par chemin sans tenir compte de la casse ni des accents et fonctionne au clavier, à la souris et au toucher. **Maj+Entrée** ou **Créer le dossier** crée la destination avant une validation distincte. Un déplacement conserve le nom du fichier et met les liens à jour en arrière-plan.
- **Diagrammes locaux** : panneau FR/EN pour créer, importer, modifier et exporter `.excalidraw` et `.drawio`, stockés dans le vault (UTF-8, 2 Mio, révisions de contenu et écritures atomiques). SDK officiel Excalidraw et polices locales. Depuis la 0.4.2, l’éditeur officiel draw.io v33.0.9 fonctionne hors ligne dans une iframe isolée (`sandbox="allow-scripts"`, origine opaque, CSP), depuis une archive vérifiée par `scripts/drawio-assets.mjs`. La barre de formatage propose désormais un bouton pour chaque format : création locale, insertion d’un embed au curseur sans supprimer le texte et ouverture de l’éditeur. Voir le [README](./README.md).
- **Requêtes de tâches compatibles Obsidian Tasks** : les blocs ` ```tasks ` des modes lecture/split affichent des résultats groupés/triés issus d'un **portage Rust ciblé** (`core/tasks/`, sémantique et regex d'Obsidian Tasks réimplémentées, attribution MIT dans `THIRD_PARTY_NOTICES.md`, aucun code TS ni JS embarqué). Sous-ensemble documenté : filtres (`done`/`not done` par types de statut, `status.type is`, tags insensibles à la casse, textes `path`/`root`/`folder`/`filename`/`heading`/`description`/`recurrence`, priorité, dates `today`/`tomorrow`/`yesterday` avec `starts` incluant les sans-date et `happens` en OR, `is recurring`, `exclude sub-items`, booléens `AND`/`OR`/`NOT`/`XOR`), tri utilisateur + critères par défaut Tasks (status.type, urgence, due, priority, path), groupement multi-niveaux (`path` sans `.md`, `status`, `status.type`, priorités, urgence, tags multi-appartenance, dates), `limit`/`limit groups`, `show/hide group count`, `explain`, `reverse`, plafond dur 2000, erreurs avec numéro de ligne (instructions inconnues ou non supportées : layout/regex/fonctions JS). Cache dérivé en mémoire invalidé au changement de vault, mis à jour au CRUD, reconstruit à la réindexation ; V1 **lecture seule** : clic → note/ligne source, pas d'édition ni de Live Preview widget (V1.1).
- **Historique Docker 0.9.0 (2027-01-01)** : rebuild `-UseCache` validé sans moteur OCR. Sur fixture avec authentification, `/api/search` renvoyait 401 sans jeton et trouvait « TDWI » sur la page 2 du PDF natif sans OCR. Ce contrôle ne décrit pas la version Docker active ; voir l’état 0.9.3 ci-dessus.
- **Limite Docker Desktop** : sur le montage Windows isolé testé, la sauvegarde depuis le conteneur peut rendre le fichier illisible directement depuis Windows ; il reste lisible par l'application. Reproduit en 0.4.2 avant l'ajout du déplacement.
- Dépôt publié sur **https://github.com/lghio/lgo-sidian** (branche `main`, commit initial `44096da`).
- **TNR V7 Aide/Indexation (2027-01-02, local)** : `npm test` (build Vite, 386 JS réussis/17 HTTP hors fixture, 211 Rust lib réussis/1 mesure de latence ignorée), 27/27 serveur, `cargo check --locked --all-targets` OK (desktop et `server`), HTTP authentifié isolé 16 réussis/1 skip ONNX opt-in. Edge `tests/utility-tabs-browser.py` 5/5 : clavier/FR-EN, sans coffre, états/réponses périmées, brouillon et sauvegarde, garde draw.io. Rejeu V4 élargi 5/7 : défaut préexistant de traduction du Plan, test Excalidraw supposant l’ouverture en Markdown alors que le dessin est affiché par défaut. Un `400` de sauvegarde après annulation n’a pas été reproduit aux rejeux. IPC natif WebView2 et OCR ONNX réel non testés.
- **TNR ciblée V7 Favoris/Tags (2027-01-02, local)** : build Vite et suite JS (386 réussis, 17 HTTP ignorés) PASS ; 7 jalons Edge dans `tests/sidebar-browser.py` et 5/5 scénarios Chromium dans `tests/tag-tree-browser.py` sur fixtures isolées. WebView2 natif non testé.
- **TNR barre latérale mobile (0.6.6)** : build Vite OK ; `npm test` : **169 JS + 12 HTTP ignorés sans fixture**, **133 Rust lib + 1 test de latence ignoré**. Binaire serveur **13/13** avec les features CI et **13/13** en mode `server` seul. Edge headless sur fixture isolée : glisser tactile, persistance après rechargement, bascule mobile/desktop et reset clavier validés, sans PUT de préférence mobile. Android physique et WebView2 non testés.
- **TNR du lot 0.7.0** : `npm test` PASS (build Vite, 201 JS et 133 Rust lib réussis, 12 HTTP ignorés sans fixture, 1 test Rust de latence ignoré). Binaire serveur **13/13**, HTTP authentifié **12/12** sur fixture isolée. `python tests/modules-browser.py` : Edge vérifie la persistance des modules, les réponses tardives ignorées, la garde diagrammes, le rendu GFM en Split, le CSV, Tab et l’annulation. Le test lit les deux formats d’un `ClipboardItem` natif en simulant l’écriture ; presse-papiers système, collage tiers et WebView2 non vérifiés.
- **TNR du patch local 0.7.1** : `npm test` PASS (build Vite, 202 JS et 133 Rust lib réussis ; 12 HTTP et 1 test de latence ignorés). `python tests/sidebar-browser.py` confirme sur fixture isolée la sélection, le défilement et le rendu des tableaux à cellules excédentaires dans Live Preview et Lecture.
- **TNR V5 (0.7.8, publiée : commit `7ae84d2`, tag `v0.7.8`, workflow `53025532837` réussi avec TNR CI)** : `npm test` PASS (build Vite, 331 JS dont 318 réussis et 13 HTTP ignorés sans fixture, 178 Rust lib + 1 test de latence ignoré). Écarts 1–4 corrigés : règles `tag`/`property`, SVG en pièce jointe, images embarquées dans l’aperçu des dessins, `![[X.excalidraw]]` vers la note en Édition/Live. Binaire serveur 21/21. `python tests/excalidraw-browser.py` : 5/5 Chromium sur fixture isolée (ouverture plein onglet et lien `[[ ]]`, sauvegarde au format du plugin avec export PNG, dépôts depuis l’explorateur, bascule, création depuis la barre). `--drawio` 4/4 et `--http` 13/13. WebView2 natif non testé.
- **TNR V4 0.7.5** : 55 JS ciblés ; `npm test` PASS (build Vite, 225 JS et 144 Rust lib réussis, 13 HTTP rejoués à part, 1 mesure de latence ignorée) ; binaire serveur 15/15, HTTP authentifié 13/13 sur fixture loopback. `python tests/v4-browser.py` : 10/10 Edge, y compris conflits 409 et menu tactile émulé. Non-régression `sidebar-browser.py`, modules, Tags (arbre synthétique de 500 nœuds, suggestions retardées), Excalidraw/draw.io et correcteur hors ligne sous CSP locale. WebView2 natif, Cmd sur macOS et Firefox Android physique non testés.
- **TNR du déplacement (0.5.0)** : `npm test` passe (**124 JS + 10 HTTP ignorés sans fixture**, **115 Rust lib**). Avec les seules features serveur : **114 lib + 11 serveur**. La suite HTTP passe **10/10** sur un serveur Windows et un vault authentifié isolé. Les déplacements clavier et souris dans Edge ont conservé le brouillon et refusé l'écrasement sur un montage Windows Docker Desktop isolé. WebView2 natif et installation NSIS non testés.
- **TNR des boutons diagrammes** : `npm test` passe (build Vite, 133 JS, 115 Rust lib ; 10 HTTP ignorés sans fixture). Les 10 HTTP passent séparément sur fixture isolée. Chromium valide, pour les deux formats, la création, la sauvegarde et la réouverture après rechargement. Le parcours draw.io préexistant passe aussi. WebView2 natif non testé.
- **TNR V3 (2026-12-28, avant intégration à 0.5.5)** : `npm test` passe (build, **157 JS = 146 réussis + 11 HTTP ignorés sans fixture**, **126 Rust lib + 1 ignoré** de latence). Features serveur : **125 lib + 12 bin**. `cargo check --all-targets` OK (avertissement `axum` inutilisé préexistant en build desktop). HTTP **11/11** sur vault temporaire isolé et token jetable (157/157 JS, 0 ignoré) ; 56 contrôles HTTP de bord (fichier corrompu `409` octets inchangés, limites `400`). Smoke Playwright Edge headless 20/20. Non vérifié : WebView2/Tauri natif, `Cmd` macOS, `AltGr` sur clavier physique, conservation du brouillon pendant le rafraîchissement de la vue Tags. Les tests navigateur diagrammes préexistants (`drawio-browser.py`, `excalidraw-browser.py`) sont restés bloqués plus de 6 min : à rejouer.
- **TNR compteur / 0.6.0 (2026-12-28)** : `npm test` passe (build Vite, **147 JS + 11 HTTP ignorés sans fixture**, **126 Rust lib + 1 ignoré** de latence). Binaire serveur **12/12**, HTTP **11/11** sur vault temporaire isolé et `/api/health` en **0.6.0**. Edge headless : **15/15 assertions** sur fixture isolée (badge, vues, filtre, FR/EN et actualisation du total) ; fermeture d’Edge et Playwright vérifiée, mais Windows a bloqué la suppression des profils de test. WebView2 natif et installateur non testés.
- Baseline publiée : **82 JS réussis + 3 HTTP ignorés, 93 Rust lib, 7/7 serveur**. Releases `v0.2.0` à `v0.2.3` publiées (`v0.2.3` : run `51961955493` success) ; `v0.2.4` publiée — échec initial du run `52123360383` (test `create_save_read_and_conflict` sensible à la précision ms du filesystem Actions), fix `fix(test)` `e9369b2`, tag recentré, run `52124093212` success ; l'installation réelle et le cycle de mise à jour restent à tester.

## Stack

| Layer | Choice |
|---|---|
| Desktop Framework | Tauri v2 (Rust shell + native Windows WebView2), feature `desktop` (défaut) |
| Shared Core | `src-tauri/src/core/` — Rust pur, sans Tauri, réutilisé par le desktop et le serveur HTTP |
| HTTP Shell | `axum` + `tokio` (`src-tauri/src/bin/server.rs`, compiled with `--no-default-features`), tokens Bearer optionnels via `LGO_SIDIAN_TOKEN` et/ou `LGO_SIDIAN_TOKENS` ; préférences par empreinte SHA-256 |
| Frontend | HTML5 + Vanilla JS (ES modules) + CodeMirror 6 + CSS design tokens (RGAA / WCAG 2.1 AA), Vite (`src/` → `src-tauri/target/frontend-dist/`), 4 modes `edit` / `live` / `split` / `view`, split bar accessible (`sidebar.js`), recherche floue `Ctrl/Cmd+Maj+F` / `Ctrl/Cmd+K` (`search.js`), raccourcis centralisés (`shortcuts.js`), vue Tags (`tagTreeView.js`), barre de formatage et autocomplétion `[[` |
| Frontend–Backend IPC | `src/js/transport.js` : Tauri `invoke` et événements en desktop, `fetch('/api/*')` et long-poll authentifiable en web |
| Note Storage | Plain `.md` files in the user's vault; temporary `.tmp.md` in the same folder and atomic replacement. Move without replacement on Windows/Linux. |
| Search Index | SQLite FTS5 + dictionnaire lexical et distance OSA dans `core/search.rs` ; index dérivé/reconstructible hors vault, desktop dans `app_data_dir()/search-indexes/`, serveur dans `/app/index` |
| Task Index | `core/tasks/index.rs` — cache mémoire dérivé des lignes de tâches (requêtes ` ```tasks `), mis à jour au CRUD et par le watcher, invalidé au changement de vault, reconstruit à la réindexation |
| Vault Watcher | `core/watch.rs` (`notify` avec `desktop` ou `server`), filtres communs à `list_notes`, publié après réconciliation de `VaultIndexes` |
| Markdown Rendering | Rust `comrak` (GFM, `unsafe_ = false`) + `[[wiki-links]]` / `![[embeds]]` dans `src-tauri/src/core/render.rs` |
| Diagrammes | `core/diagrams.rs` : validation, révision SHA-256 et écritures atomiques ; SDK React Excalidraw et éditeur officiel draw.io v33.0.9 (local, iframe sandbox), chargés à la demande |
| Folder Picker & Shell | `@tauri-apps/plugin-dialog` & `@tauri-apps/plugin-opener` (desktop uniquement) |
| Recycle Bin Deletion | Rust `trash` crate (Corbeille Windows / corbeille système) |
| Docker local | `Dockerfile` (Rust multi-stage) + `frontend/Dockerfile` (Node → nginx) + `docker-compose.yml`, port `3038`, volumes `${LGO_SIDIAN_HOST_VAULT:-./vault}:/app/vault`, `lgo-sidian-config:/app/config` et `lgo-sidian-index:/app/index` ; `rebuild_local_docker.ps1` |
| Automatic Updates | Setup Windows NSIS + `tauri-plugin-updater` / `tauri-plugin-process` + GitHub Releases signées (`latest.json`) — dernière release Windows `v0.6.5`, cycle de mise à jour réel à tester |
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
│   ├── skills/
│   │   ├── caveman/SKILL.md           # Mode concis optionnel ; remplace le prompt caveman supprimé localement
│   │   ├── update-context/SKILL.md    # Synchronize CONTEXT.md and CHANGELOG.md
│   │   ├── ipc-contract/SKILL.md      # Procedure for adding/changing Tauri commands & events
│   │   └── tnr/SKILL.md               # Non-regression gate procedure
│   └── workflows/release.yml          # TNR + build/publie le setup Windows x64 signé et latest.json
├── .vscode/settings.json              # Réglages VS Code du projet, couleurs locales Peacock
├── PLAN/
│   ├── tasks.md                         # Plan requêtes de tâches compatibles Obsidian Tasks (V1 implémentée, V1.1 en attente)
│   ├── files-view.md                    # Plan vue « Files » façon Obsidian
│   ├── evol-v2.md                       # Plan V2 ; section 5 adaptée à l'édition locale
│   ├── V3.md                            # Plan V3 : liens Markdown entrants, vue Tags, raccourcis (lots 1–3 livrés)
│   ├── v4.md                            # Périmètre V4 (0.7.5 puis suite 0.7.6), rebuild Docker local
│   ├── V5.md                            # V5 0.7.8 implémentée : liens différés, copie du chemin, thèmes Dracula/Alucard, collage d’images, barre de formatage, apparence des fichiers, Excalidraw
│   ├── V6.md                            # Plan V6 et suivi des lots, dont le sélecteur de destination
│   ├── V7.md                            # Suivi local : Aide/Indexation, création/import, entrées multi-tags et pistes Diagrammes
│   ├── V8.md                            # Onglets de vue, commandes contextuelles et validation du panneau gauche
│   ├── gallery.md                       # Plan de la Galerie du coffre : parcours puis filtres et actions
│   ├── ocr.md                           # Plan de recherche PDF et OCR, limites du moteur ONNX
│   └── search.md                        # Plan de recherche étendue aux fichiers non Markdown
├── scripts/
│   ├── gen-icons.mjs                  # Génère les PNG/ICO Windows depuis le logo SVG partagé
│   ├── drawio-assets.mjs              # Prépare les assets draw.io hors ligne au build
│   ├── download-ocr-models.mjs        # Acquisition explicite des modèles PP-OCRv5, SHA-256 vérifiés, hors dépôt et vault
│   ├── ocr-fixtures.mjs               # Fixtures générées (PDF texte « TDWI » page 2, PDF scanné, PNG) pour les TNR et la vérification Docker
│   └── drawio-frame/                 # Page d'embed isolée, pont de messages et attributions
├── tests/
│   ├── fixtures/live-preview.md       # Fixture Live Preview autonome, suivi hors vault/
│   ├── fixtures/rectangle.excalidraw.md # Fixture Markdown Excalidraw
│   ├── fixtures/atelier-dessin.md / fixtures/excalidraw-note-preview.{html,js}  # Scénarios de rendu des dessins Markdown
│   ├── fixtures/spellcheck-browser.{html,js}  # Harnais navigateur du correcteur
│   ├── modes.test.mjs                 # 4 modes, i18n, décodage wiki-links
│   ├── formatting.test.mjs            # Formatage, listes, autocomplétion [[, snippets
│   ├── tableEditing.test.mjs          # Édition GFM, protections, navigation, annulation et CSV
│   ├── builtinModules.test.mjs        # Défauts, persistance locale, rubriques et recherche des Paramètres
│   ├── copyAsHtml.test.mjs            # Copie HTML/texte brut, geste utilisateur et erreurs
│   ├── modules-browser.py             # Edge + HTTP isolés : modules, tableaux, CSV et copie sans écriture système
│   ├── livePreview.test.mjs           # Rendu Live Preview (plugin + StateField des blocs)
│   ├── noteSelection.test.mjs         # Garde de sauvegarde et courses de selectToken
│   ├── moveNote.test.mjs              # Sélecteur copie/déplacement, création de dossiers, focus et garde de sauvegarde
│   ├── transport.test.mjs             # Contrats du transport dual, rendu scôpé et reprise du long-poll après expiration
│   ├── updater.test.mjs               # Helpers, cloche/pastille, popup versions, Vérifier, sauvegarde, mode web et états updater
│   ├── vaultTransition.test.mjs       # Verrou, rollback et courses de changement de vault
│   ├── utils.test.mjs                 # Dates, wiki-links, parsing localStorage sûr et badge de version
│   ├── i18n.test.mjs                  # Traductions FR/EN de la split bar
│   ├── sidebar.test.mjs               # Bornes et clamp mobile/desktop ; compteur Markdown FR/EN
│   ├── sidebar-browser.py             # Edge isolé : révélation des fichiers, navigation par favoris et tableaux à cellules excédentaires
│   ├── sidebar-v8.test.mjs / sidebar-v8-browser.py  # Tri, filtre et surlignage, clavier, tactile et onglets des Paramètres sur fixture synthétique
│   ├── editor-modes-browser.py        # Regroupements et icônes des modes, clavier, FR/EN et barre tactile sur API simulée
│   ├── server-connection-browser.py   # Connexion web, refus 401 et protection du brouillon sur API simulée ; absence du réglage en desktop simulé
│   ├── top-create-browser.py          # Création/import global, clavier, états coffre/module et tactile sur fixture
│   ├── v4-browser.py                  # Edge isolé : onglets, historique, Dashboard, plan/liens, image, propriétés, Mermaid/maths, orthographe, déplacement/copie/renommage et suppression contextuelle
│   ├── codeHighlight.test.mjs         # Alias de langages Python/PowerShell et coloration des blocs de code
│   ├── outline.test.mjs / wordCount.test.mjs  # Extraction des titres (hors code/frontmatter) et comptage mots/caractères
│   ├── linkPanes.test.mjs             # Liens sortants et mentions non liées (helpers purs)
│   ├── attachmentPaste.test.mjs / vaultImages.test.mjs  # Collage d’images (noms, lien, dossier) et rendu des images `![[…]]`
│   ├── properties.test.mjs            # Éditeur YAML ligne à ligne : préservation, guillemets, listes, CRLF, YAML invalide
│   ├── richContent.test.mjs           # Délimiteurs `$…$`/`$$…$$`, cache et thème Mermaid
│   ├── tabHistory.test.mjs / themes.test.mjs  # Historique Précédent/Suivant par onglet ; contrastes AA de tous les thèmes
│   ├── dashboard.test.mjs / externalLink.test.mjs  # Catalogue Navigator : cache par session, invalidation, erreurs ; insertion sûre de liens Markdown
│   ├── dashboard-v7-browser.py        # Mesures avant/après et assertions du cache Navigator sur Chromium, fixture isolée
│   ├── tag-tree-browser.py            # Arbre volumineux, suggestions différées, ajout multi-tags et retrait d'un nœud
│   ├── spellcheck.test.mjs / spellcheck-browser.py  # Dictionnaires FR/EN, texte mixte et parcours hors ligne
│   ├── excalidrawMarkdownPreview.test.mjs / excalidraw-markdown-browser.py  # Rendu de notes de dessin JSON ou compressées
│   ├── search.test.mjs                # Raccourci, contrat des extraits sûrs, badges PDF/Image/OCR/Page, statut OCR et messages FR/EN
│   ├── ocrFixtures.test.mjs           # Validité des fixtures PDF/PNG générées (écrites seulement dans un dossier temporaire)
│   ├── tasks.test.mjs                 # Blocs tasks : helpers purs, rendu DOM sûr, états et messages FR/EN
│   ├── bookmarks.test.mjs             # Normalisation, ajout/retrait et filtrage des favoris
│   ├── diagrams.test.mjs              # Chemins, embeds, projection Excalidraw et cache des lectures web
│   ├── diagramSidebar.test.mjs        # Vue Diagrammes : types/exclusions, filtre + puces, tri, groupes/arbre, miniatures, bloc Mermaid, glisser, préférences
│   ├── diagram-grid-browser.py        # Miniatures réellement visibles en Grille, préférences et cache sur fixture isolée
│   ├── detailPanel.test.mjs / diagramCloseGuard.test.mjs  # Zone de détail (blocs, ordre, migration Plan) et dialogue Enregistrer / Ne pas enregistrer / Annuler des diagrammes
│   ├── tableToolbar.test.mjs / thumbnails.test.mjs  # Bande d’outils tableau (dépli/repli, Échap) et miniatures paresseuses (file, cache, repli)
│   ├── diagram-missing-browser.py     # Edge + HTTP isolés : un seul GET d’aperçu manquant malgré la réconciliation
│   ├── drawioInline.test.mjs           # Widgets d’édition intégrée et conservation du document draw.io
│   ├── drawio-browser.py              # TNR optionnelle draw.io dans Edge sur fixture isolée
│   ├── excalidrawInNote.test.mjs       # Insertion au curseur et gardes de création des deux formats
│   ├── excalidraw-browser.py           # Scénarios Chromium et fixture HTTP réutilisable : notes `.excalidraw.md`, --drawio ou --http
│   ├── excalidraw-web-startup.py       # Chromium anonyme isolé : préférences locales, aperçu/éditeur sans unload, reprise du suivi du vault
│   ├── excalidrawNote.test.mjs / filePath.test.mjs / fileStyles.test.mjs  # Format `.excalidraw.md`, copie de chemin, résolution des styles
│   ├── backlinks.test.mjs             # Panneau et navigation note/ligne
│   ├── vaultWatcher.test.mjs          # Regroupement et réconciliation, garde dirty
│   ├── quickSwitcher.test.mjs         # Ctrl/Cmd+P, fuzzy notes et commandes, affichage des raccourcis
│   ├── shortcuts.test.mjs             # Libellés par plateforme, touches physiques Ctrl+1..4, AltGr, alias recherche
│   ├── tagTree.test.mjs               # Helpers de l’arbre Tags : normalisation, ordre, imbrication, suppression et filtre
│   ├── nativeMenu.test.mjs            # État du menu natif, Préférences → Paramètres et sauvegarde avant de quitter
│   ├── gallery.test.mjs               # Blocs img-gallery : paramètres, tri, hydratation, URL blob révoquées
│   ├── vaultGallery.test.mjs          # Galerie du coffre : filtres dossier/format, tri, tailles et préférences locales
│   ├── gallery-browser.py             # Edge isolé, 7 scénarios : Galerie (filtres, tailles, zoom 100 %, actions), états, cache au retour et invalidations, changement de coffre
│   ├── whatsNew.test.mjs              # Notes de version FR/EN bien formées, version package.json présente
│   ├── indexStatus.test.mjs / utilityTabs.test.mjs / utility-tabs-browser.py  # Statut et fichiers récents, recherche vers Indexation, clavier et courses sur fixture
│   └── api.test.mjs                   # TNR HTTP authentifiée et isolée, CRUD/diagrammes ; smoke HTTP ONNX opt-in ajouté mais non exécuté/validé sur moteur réel
├── src/                               # Frontend Vite partagé (desktop + web)
│   ├── index.html / css/style.css     # Shell, groupes d’actions, 4 modes, split bar, recherche et dialogues
│   ├── css/themes.css                 # Variables CSS des 9 thèmes, dont Dracula et Alucard (`[data-theme]` sur `<html>`)
│   ├── public/theme-boot.js           # Applique le thème avant le premier rendu (pas de flash clair)
│   ├── public/app-logo.svg            # Logo source : barre, favicon, À propos et génération PNG/ICO
│   ├── css/{dashboard,fileWorkspace,utilityPanels,tagTreeView,diagramSidebar}.css  # Dashboard, onglets et menus, Aide/Indexation, Tags et Diagrammes
│   ├── css/sidebarControls.css        # Onglets de vue, filtres, commandes contextuelles et cibles tactiles
│   ├── css/vaultGallery.css           # Grille responsive de la Galerie du coffre et visionneuse
│   └── js/
│       ├── main.js                    # Vault, listes et révélation Fichiers, onglets, autosave, suppression confirmée, modes, split bar, recherche et liens
│       ├── sidebarControls.js         # Navigation clavier des onglets, filtre local et options de tri du panneau gauche
│       ├── fileContextMenu.js         # Actions contextuelles souris, clavier et tactile
│       ├── dashboard.js / dashboardCatalog.js / dashboardMessages.js  # Dashboard Navigator, cache de session/révalidation, filtres, miniatures, libellés FR/EN
│       ├── utilityTabs.js / help.js / indexStatus.js  # Onglets utilitaires, guide FR/EN, statut de l’index, derniers chemins indexés et progression reconstruction/extraction
│       ├── thumbnails.js              # Miniatures paresseuses partagées (IntersectionObserver, file séquentielle, cache blob, repli)
│       ├── vaultGallery.js            # Galerie du coffre : filtre, tri, grille et visionneuse indépendants du bloc img-gallery
│       ├── detailPanel.js             # Zone de détail à droite : registre de blocs (Plan, Rétroliens, Liens sortants, Mentions), ordre/activation persistés, overlay étroit
│       ├── tableToolbar.js            # Bande d’outils tableau dépliée par le bouton tableau (repli re-clic/Échap)
│       ├── externalLink.js           # Validation et encodage des liens Markdown HTTP(S)
│       ├── spellcheck/ / spellcheckSettings.js  # Worker, vérification du Markdown, décorations, menu de suggestions et préférences FR/EN
│       ├── transport.js               # Transport dual Tauri invoke / HTTP /api/*, suivi web du vault avec reprises temporisées
│       ├── noteSelection.js           # Garde de sauvegarde et de sélection, revérifiée après la lecture Markdown
│       ├── moveNote.js                # Sélecteur partagé copie/déplacement, création de dossiers, garde dirty et renommage
│       ├── tabHistory.js              # Historique Précédent/Suivant par onglet (50 entrées), suit les renommages
│       ├── theme.js                   # Choix du thème (Paramètres → Apparence), mémorisé par appareil
│       ├── outline.js / outlineView.js  # Plan de la note (titres via l’arbre Markdown CM6), affiché dans le bloc Plan de la zone de détail
│       ├── wordCount.js               # Comptage mots/caractères hors frontmatter
│       ├── linkPanes.js               # Sections Liens sortants et Mentions non liées (action « Lier »)
│       ├── attachmentPaste.js         # Coller/déposer une image : nom, dossier des pièces jointes, lien inséré
│       ├── vaultImages.js             # Chargement des images `![[…]]` en URL blob (aperçu + Live Preview)
│       ├── properties.js / propertiesView.js / liveProperties.js  # Éditeur de propriétés YAML (édition ligne à ligne, formulaire, intégration CM6)
│       ├── richContent.js / richRender.js  # Maths KaTeX et Mermaid chargés à la demande, cache et erreurs
│       ├── codeHighlight.js           # Coloration Python/PowerShell : langages CM6 à la demande, blocs de l’aperçu en spans (CSP)
│       ├── vaultTransition.js         # Verrou de transition et rollback de la racine précédente
│       ├── updater.js                 # Updater Tauri dynamique : vérif silencieuse au démarrage, cloche + pastille, popup versions FR/EN, garde dirty
│       ├── editor.js                  # CodeMirror 6, keymaps, recherche, autocomplétion et compartiment des tableaux
│       ├── formatting.js              # Helpers purs de formatage (testés en TNR)
│       ├── formatToolbar.js           # Barre de formatage : icônes Lucide locales, menus groupés, débordement « … »
│       ├── filePath.js                # Copie du chemin relatif/absolu d’une note, d’un dossier ou d’une pièce jointe
│       ├── fileStyles.js / fileStyleDialog.js  # Icônes de repli dans Fichiers, résolution des styles personnalisés et dialogue
│       ├── tableEditing.js             # Analyse GFM, commandes de tableau, navigation, export CSV et aperçu Live
│       ├── builtinModules.js           # État des cinq modules et persistance locale versionnée
│       ├── copyAsHtml.js               # Copie asynchrone de la sélection en HTML et Markdown brut
│       ├── livePreview.js             # Plugin CM6 intra-ligne + StateField des widgets multi-lignes
│       ├── i18n.js / messages.js      # FR (défaut) / EN
│       ├── modes.js / utils.js        # Modes edit/live/split/view et leurs icônes, toasts, liens, dates, badge de version
│       ├── sidebar.js                 # Split bar accessible, préférences séparées mobile/desktop et compteur Markdown FR/EN
│       ├── search.js                  # Panneau Ctrl/Cmd+Maj+F (alias K), extraits text/mark et navigation vers Indexation sans reconstruction
│       ├── attachments.js / pdfPreview.js # Filtre et aperçu dans la zone des notes (ouverture à une page PDF), worker PDF.js local
│       ├── ocrSettings.js             # Statut `onnx`/`windows`/`none` et raisons en lecture seule, texte brut (Paramètres › Recherche), sans réglage modifiable
│       ├── shortcuts.js               # Source unique des raccourcis : correspondance clavier et libellés par plateforme
│       ├── tagTree.js / tagTreeView.js  # Arbre Tags : formulaire multi-tags, suggestions et gestion des nœuds
│       ├── tasks.js                   # Hydratation des blocs `tasks`, rendu DOM sûr, groupes et navigation note/ligne
│       ├── gallery.js                 # Blocs `img-gallery` (aperçu + Live Preview), résolution `tp.file.folder` Templater, visionneuse
│       ├── settings.js / whatsNew.js  # Rubriques et recherche, Connexion serveur réservée au web, Nouveautés / À propos et notes FR/EN
│       ├── backlinks.js / embeds.js / vaultWatcher.js / quickSwitcher.js / nativeMenu.js  # Bloc Rétroliens (zone de détail), embeds, réconciliation UI, palette, menu
│       ├── diagrams/                  # Dialogues, chemins, aperçus, éditeurs et exports
│       │   ├── dialog.js / paths.js / engines.js  # Fenêtre Diagrammes (`open`, `create`, `importDiagram`), types reconnus (`diagramFileKind`)
│       │   ├── brandIcons.js           # Icônes de type Mermaid, draw.io et Excalidraw, partagées par Diagrammes et Fichiers
│       │   ├── sidebarModel.js        # Vue latérale Diagrammes, logique pure : catalogue, filtre/puces, tri, groupes, source des miniatures, bloc Mermaid, éligibilité à « Révéler dans la vue Fichiers »
│       │   ├── sidebarView.js         # Vue latérale Diagrammes, DOM : galerie/liste/arbre, miniatures via `thumbnails.js`, debounce
│       │   ├── closeGuard.js          # Fermeture d’un diagramme modifié : Enregistrer / Ne pas enregistrer / Annuler (`#unsavedDialog`)
│       │   ├── previews.js           # Rendu des aperçus et cache borné des diagrammes natifs manquants côté web
│       │   ├── excalidraw.js / excalidrawModel.js / excalidrawMarkdown.js / excalidrawCompression.js
│       │   ├── excalidrawNote.js      # Format `.excalidraw.md` du plugin Obsidian : lecture et régénération (en-tête utilisateur conservé)
│       │   ├── drawingView.js         # Dessin en onglet plein : liens `[[ ]]`, dépôts depuis l’explorateur, bascule Markdown, export PNG/SVG automatique
│       │   ├── drawioOfficial.js / drawioRoundTrip.js / drawioModel.js / drawioRender.js
│       │   ├── insertDiagram.js       # Création locale et insertion d’un embed au curseur
│       │   └── inlineDiagram.js / inlineDiagramField.js  # Contrôleur et widgets CodeMirror des deux éditeurs
│       └── bookmarks.js               # Helpers purs favoris : normalisation, toggle, filtrage (testés TNR)
├── src-tauri/
│   ├── Cargo.toml / Cargo.lock        # Deux bins séparés par features : lgo-sidian (desktop, défaut), lgo-sidian-server (feature server)
│   ├── build.rs / tauri.conf.json / capabilities/default.json
│   ├── gen/schemas/                   # Schémas générés par Tauri
│   ├── icons/                         # Icônes PNG et ICO Windows dérivées de public/app-logo.svg
│   ├── tests/dashboard_v7_fixture.rs # Mesure isolée du calcul Dashboard sur une fixture synthétique
│   └── src/
│       ├── main.rs / lib.rs           # Entrée desktop + commandes Tauri (feature desktop) ; lib.rs porte `mod native_menu`
│       ├── native_menu.rs             # Menu natif Windows, état FR/EN et événements d'action
│       ├── core.rs / core/{types,vault,note,preferences,search,render,bookmarks}.rs  # Cœur Rust partagé
│       ├── core/{attachments,attachment_text}.rs # Lecture binaire restreinte, enregistrement d’images collées (20 Mio, sans écrasement), extraction du texte PDF page par page et OCR
│       ├── core/ocr.rs                # OCR local optionnel : contrat/statut, Noop/Mock, Windows.Media.Ocr sans dossier ONNX, PP-OCRv5 derrière `ocr-onnx` ; COM MTA process-wide (`CoIncrementMTAUsage` + `OnceLock`), `RoInitialize`/`RoUninitialize` équilibrés par moteur
│       ├── core/{links,watch,indexes}.rs  # Résolution et réécriture des liens (wiki + Markdown), liens sortants, watcher (scrutation optionnelle) et index dérivés
│       ├── core/mentions.rs           # Mentions non liées (titre + `aliases`) et conversion atomique en `[[lien]]`
│       ├── core/tags.rs               # Index dérivé, intersection des tags exacts et configuration validée `tag-tree.json`
│       ├── core/dashboard.rs / core/dashboard/properties.rs  # Catalogue du vault et métadonnées YAML bornées
│       ├── core/move_note.rs          # Déplacement/renommage de note, déplacement d’image, renommage de dossier et de pièce jointe, sans remplacement ; index, favoris et liens
│       ├── core/diagrams.rs           # Stockage natif borné et contrôle des révisions de diagrammes ; `DiagramKind`, détection Mermaid, corbeille
│       ├── core/diagram_catalog.rs    # Catalogue de la vue Diagrammes : un parcours, `kind`, `modifiedAt`, `referenceCount`, blocs Mermaid
│       ├── core/file_styles.rs        # `file-styles.json` : validation stricte, défaut si absent, jamais d’écrasement d’un fichier corrompu
│       ├── core/tasks/                # Requêtes `tasks` : extraction, parseur, moteur, index (sans Tauri)
│       │   ├── mod.rs                 # `query_tasks()` + réexport du module
│       │   ├── status.rs             # StatusType, Priority, registre de statuts par défaut Tasks
│       │   ├── model.rs               # TaskItem, dates valid|invalid|absent, types sérialisés camelCase
│       │   ├── extract.rs             # Extraction des lignes de tâche (regex Tasks, frontmatter/fences exclus) ; définition unique d'un tag
│       │   ├── parse.rs               # Scanner (continuations), instructions, filtres booléens
│       │   ├── engine.rs              # Évaluation, urgence, tri, groupement, limites, explain
│       │   └── index.rs               # TaskIndex : cache dérivé par note, build/upsert/remove
│       ├── bin/server.rs              # Serveur axum (/api/*) pour Docker / NAS
│       └── logger.rs                  # Événements server://log
├── Dockerfile                         # Image Rust multi-stage -> lgo-sidian-server
├── frontend/Dockerfile / nginx.conf   # Image Node -> nginx + proxy /api/
├── docker-compose.yml                 # Local : port 3038, vault, volumes config/index et montages OCR en lecture seule
├── docker-compose.nas.yml             # NAS : images ghcr.io + vault + volumes config et index
├── .gitignore / .dockerignore / .env.example
├── README.md                          # Présentation, démarrage rapide, architecture et guide des modules
├── rebuild_local_docker.ps1           # Rebuild + santé ; si ONNX hors -FrontendOnly, contrôle /api/ocr/status avec Bearer depuis l’environnement du processus, sans .env ni log de token
├── DOCKER-LOCAL.md                    # Guide Docker local & accès Android
├── THIRD_PARTY_NOTICES.md              # Attributions et licences, copiées dans le bundle frontend
├── package.json / package-lock.json
├── vite.config.js                     # Build frontend, assets locaux et adaptation du SDK Excalidraw
├── CHANGELOG.md                       # Chronological change history
├── CONTEXT.md                         # This file — architecture and current implementation context
└── STACK.md                           # Tauri v2 + Markdown vault architecture specification
```

## Latest changes

See [CHANGELOG.md](./CHANGELOG.md) for the chronological history of changes.

Synchronisation documentaire du **2027-01-02** : logo partagé, groupes et icônes, connexion serveur et brouillon, navigation Recherche → Indexation, derniers fichiers indexés et surlignage du filtre Fichiers. Notes FR/EN dans **Nouveautés**, sans changement de version.

Synchronisation documentaire du **2027-01-02 (soir)** : ouvrir un diagramme depuis **Diagrammes** garde la vue, avec clic droit **Révéler dans la vue Fichiers** ; changement intégré à 0.9.3 (CHANGELOG et Nouveautés) et Docker local reconstruit. Aucun changement IPC/HTTP.

Synchronisation documentaire du **2027-01-02** : ajout d’entrées par intersection dans **Tags**, bouton Aide « ? » avant À propos et miniatures rétablies dans Diagrammes → Grille. Les commandes IPC et routes HTTP existantes sont conservées ; pour Tags, le champ `tag` accepte désormais une liste séparée par des virgules. Les preuves de TNR ci-dessus datent de l’implémentation ; aucun nouveau contrôle distant ni déploiement.

Synchronisation documentaire du **2027-01-02** : Dashboard Navigator rouvre sur son instantané de session et le revalide en arrière-plan après invalidation ou 30 s. Chromium sur fixture de 8 000 fichiers mesure 3,5 ms au p95 pour rendre la liste chaude périmée, avec cache chaud valide sans requête ; WebView2 et Docker non mesurés. Détails et limites dans [PLAN/V7.md](./PLAN/V7.md).

## Key implementation decisions

### Non-négociables (architecture & sécurité)
- **Local-first, formats ouverts** : les fichiers du vault font foi : `.md` pour les notes, `.excalidraw` et `.drawio` pour les diagrammes. Aucun compte ni service externe requis pour les éditer.
- **Écriture atomique** : `save_note` passe par un fichier unique `.lgo-note-*.tmp.md` dans le même dossier puis remplacement atomique ; ne jamais tronquer une note existante sur disque. Le temporaire est supprimé si l'opération échoue normalement.
- **Suppression sûre** : `delete_note` utilise `trash::delete` (Corbeille Windows). Aucun chemin de code ne fait de `remove_file`/`remove_dir_all` définitif sur une note utilisateur hors fixtures de test isolées.
- **Source de vérité ouverte** : les `.md` restent la seule source des notes. L'index SQLite FTS5 est une donnée dérivée et reconstruisable, stockée hors vault ; il ne remplace jamais les fichiers Markdown. Les préférences JSON sont également hors vault.
- **Fenêtre & chemins Windows** : normalisation `\\?\` pour les chemins > 260 caractères (`normalize_path`), affichage sans préfixe (`dunce::simplified`). Les dossiers `.obsidian/`, `.git/` et `.trash/` sont ignorés par défaut et jamais modifiés.
- **Capacités least-privilege** : `src-tauri/capabilities/default.json` n'accorde que les permissions nécessaires (`dialog`, `opener`, `process`, `updater`, fenêtre) ; pas d'accès filesystem sans mesure.
- **Déplacement sans accès filesystem frontend** : nouvelles commandes applicatives Tauri sans élargir les capabilities. Les dossiers physiques sont filtrés comme les notes du vault ; la racine est `""`, le dossier courant est refusé. Sous le verrou de mutation du vault, la révision source compare les octets UTF-8 (limite 10 Mio) et la date précise. `MoveFileExW(0)` sous Windows et `renameat2(RENAME_NOREPLACE)` sous Linux refusent atomiquement une cible occupée. Sur un montage Linux qui ne le prend pas en charge, le serveur crée un lien physique sans écraser de fichier puis envoie l'ancien chemin à la corbeille ; `MOVE_PARTIAL` signale un échec de cette seconde étape. Pas de déplacement entre volumes. Le verrou ne protège pas des changements externes pendant l'opération. Si la migration du favori échoue, la note reste déplacée et un avertissement est affiché.
- **Validation stricte côté Rust** : chemins relatifs au vault, taille de note et noms de fichiers validés dans le backend ; ne jamais faire confiance au frontend. `canonicalize_target` résout les ancêtres existants avant d'ajouter un suffixe inexistant, évitant les chemins absolus invalides et les créations précoces dans le vault sur les alias Windows.
- **Secrets** : jamais lire ou afficher `.env`, `TAURI_SIGNING_PRIVATE_KEY` ou `*.key` ; jamais transmettre le contenu de vaults personnelles en dehors de fixtures isolées.
- **Hygiène des chemins personnels** (établie le 2026-12-26 après audit) : ne jamais committer de chemins absolus utilisateur (`C:\Users\<prénom>\...`), de noms de dossiers personnels ou de lettres de lecteurs dans la documentation. Utiliser des exemples génériques (`D:\mon_vault`, `C:\Users\<toi>\...`). Si des données sensibles sont déjà dans l'historique, utiliser `git filter-repo --replace-text` suivi d'un force-push.
- **CSP (Content Security Policy)** : `tauri.conf.json` pour le desktop, `frontend/nginx.conf` pour le web/Docker. Scripts et workers servis depuis l'origine de l'app ; seul Tauri autorise ses scripts d'amorçage inline et ses destinations IPC (`ipc:`, `http://ipc.localhost`, utilisées par la lecture binaire). `style-src` autorise les styles inline de CodeMirror, `img-src` les blobs de l'aperçu et les `data:` ; `vault-asset:` reste réservé au desktop. Les objets intégrés restent interdits (`object-src 'none'`). Nginx conserve `nosniff`, `X-Frame-Options` et `Referrer-Policy`, et sert le worker `.mjs` avec un MIME JavaScript. Un `add_header` dans un bloc `location` bloque l'héritage des en-têtes parents.
- **Features Cargo séparées desktop/serveur** (établie en v0.2.1 après bug de packaging) : `lgo-sidian` porte `required-features = ["desktop"]` (défaut) et `lgo-sidian-server` porte `required-features = ["server"]` (hors défaut). Les deux activent `notify` ; seul `desktop` active Tauri. Sans les `required-features`, le NSIS v0.2.0 embarquait le mauvais binaire. Pour valider spécifiquement le serveur, utiliser `--no-default-features --features server`.
- **OCR local optionnel et COM Windows** : sans dossier ONNX configuré, Windows.Media.Ocr reste le moteur de repli ; avec un dossier configuré invalide, aucun repli silencieux n’est effectué. Le provider PP-OCRv5 est strictement opt-in derrière la feature `ocr-onnx`. Le correctif Windows conserve une référence MTA process-wide via `CoIncrementMTAUsage` + `OnceLock`, équilibre `RoInitialize`/`RoUninitialize` par moteur et configure la feature `trash` `coinit_multithreaded`, afin que OCR et Corbeille puissent réutiliser un thread sans crash. L’activation Docker ONNX est réservée à une fixture isolée ; modèles/runtime restent hors Git et hors image, montés `ro`.
- **Diagnostic watcher sans changement de retry** : la réconciliation conserve les codes exacts `note_disappeared`/`note_changed` et les journalise au lieu de les réduire à `watch_retry`. Le test déterministe de disparition entre listing et lecture vérifie qu’un échec n’avance pas le snapshot ; la politique de retry existante est inchangée.

### Desktop signé & sauvegarde avant navigation/update
- **Updater non bloquant et desktop-only (cloche)** : `src/js/updater.js` utilise des imports Tauri dynamiques. Au démarrage, la vérification est silencieuse : une mise à jour trouvée ajoute seulement une pastille et une info-bulle sur la cloche, tout à droite de la barre du haut ; une erreur est journalisée sans UI. Le clic ouvre un popup FR/EN avec version actuelle (`getVersion`), nouvelle version, notes, **Mettre à jour** (sauvegarde dirty puis installation et relance) / **Plus tard** (ferme, garde la pastille) ; sans mise à jour : « À jour » + **Vérifier** (premier clic sans vérification préalable = vérification). Remplace l’ancien bouton texte « Rechercher des mises à jour ». En web, la cloche est masquée et aucun code updater n’est chargé. Aucune commande IPC ajoutée (`updater:default`, `process:default` existants).
- **Dirty jamais téléchargé** : avant `downloadAndInstall`, `ensureNoteSaved` appelle le `saveCurrent` existant et exige un retour `true` puis `dirty === false`. Sous Windows, le processus se termine pendant l'installation et NSIS le redémarre avec `/R` ; `relaunch()` est réservé aux autres plateformes.
- **Changement de fichier sans perte** : `selectFileSafely` sauvegarde avant de quitter la note et recommence si elle a été modifiée pendant la lecture d’une autre note. Il revérifie `selectToken` et `dirty` avant d’appliquer la sélection dans le même tour JS. `vaultTreeOpen` utilise un parsing JSON avec repli sûr.
- **Garde de déplacement** : le dialogue réserve la note, bloque les transitions et suspend la réconciliation locale. Un enregistrement en vol est attendu ; après la sauvegarde, une note dirty, manquante ou devenue obsolète bloque le déplacement. Si le déplacement lui-même est refusé, une sauvegarde préalable réussie reste acquise. L'éditeur n'est pas recréé ; ses positions et son historique sont conservés sans relire un autre fichier.
- **Opérations de vault invalidées** : `vaultEpoch`, `rootPath` et `selectToken` invalident les opérations UI en vol. `switch_vault` remplace la session (racine, index, watcher) d'un seul bloc ; `with_root` conserve la racine pendant la lecture et vérifie `expectedRoot` s'il est fourni. Le watcher d'une session retirée ne peut pas modifier la suivante. Une transition annulée restaure l'ancien vault avant de reprendre l'autosave.
- **Paramètres, Nouveautés, À propos (V8)** : onglets utilitaires singletons (`UTILITY_TABS`) ouverts par trois boutons globaux du haut et par la palette ; plus de dialogue Paramètres. Rubriques `SETTINGS_SECTIONS` dans un menu vertical (horizontal < 640 px), dernière rubrique mémorisée, état « frais » (brouillons réinitialisés) seulement à la première ouverture de l’onglet. La recherche filtre les enfants directs de chaque rubrique (classe `settings-search-miss`), sans accents ni casse. Le bouton Supprimer ferme l’onglet puis confirme ; ouverture refusée pendant un canevas inline. `updateWorkspace` recalcule les outils de tableau au retour sur la note.
- **Menu natif Windows** : langue et mode reflètent l'UI via `set_menu_state_cmd`. Préférences ouvre l’onglet Paramètres (le sélecteur de langue reste dans la barre supérieure). Quitter émet une demande ; l'UI verrouille l'édition et n'invoque `quit_app_cmd` que si la note est propre après sauvegarde.
- **Releases vérifiées** : `v0.1.0` (run `51917392217`, SHA-256 setup `f587cd879408cf6e1563810854d3cd6a6756119341a2404c5424593e70a31aa1` ; tag réécrit sur `1a380e3` après nettoyage d'historique), `v0.2.0` (run `51927995381` — ⚠️ installeur défectueux, mauvais binaire), `v0.2.1` (run `51933925750` `success` 6m52s, setup 4.6 Mo, `.sig` + `latest.json` publiés), `v0.2.3` (run `51961955493` `success`, setup + `.sig` + `latest.json` vérifiés via l'API GitHub). `v0.2.4` : échec CI du run initial `52123360383` (TNR sensible à la précision ms du filesystem, fix `fix(test)`), tag recentré sur `e9369b2`, run `52124093212` `success`, release publiée avec setup + `.sig` + `latest.json`. Pour toute nouvelle release : vérifier que le setup embarqué est bien l'app desktop (taille NSIS compressée ~4-5 Mo, et présence de `lgo-sidian.exe` ~18 Mo dans le dossier d'installation, pas seulement `lgo-sidian-server.exe` ~6-7 Mo).

### Règles CodeMirror 6 & performance frontend (établies cette session)
- **Un ViewPlugin ne doit JAMAIS produire de `Decoration.replace` franchissant un saut de ligne** : `@codemirror/view` lève `RangeError` (« Decorations that replace line breaks may not be specified via plugins ») et corrompt l'éditeur. Les widgets multi-lignes (frontmatter, blocs de code, tableaux) proviennent du **StateField `livePreviewBlockField`** (`livePreview.js`), exposé par `EditorView.decorations.from(field)` ; le `livePreviewPlugin` ne fournit que des décorations intra-ligne (titres, gras, listes, cases). Test de régression dans `tests/livePreview.test.mjs`.
- **Tableaux GFM** : `tableEditing.js` n’édite que les tableaux non ambigus au niveau principal. Le frontmatter, les blocs de code et les lignes qui perdraient du contenu sont protégés. Les commandes conservent les séparateurs échappés et les liens wiki ; chaque modification structurée s’annule en une étape. Le CSV exporte le texte des cellules et neutralise les valeurs interprétables comme formules.
- **Rafraîchissement groupé** : `saveCurrent` applique `modifiedAt` localement à partir du `PUT` ; le watcher regroupe les notifications disque, y compris celles des écritures de l'app, pour rafraîchir le listing et les vues dérivées de façon asynchrone. Une note propre réellement modifiée est relue en préservant la vue de l'éditeur ; une note dirty conserve son texte et son `modifiedAt` de référence, même si elle a disparu du disque.
- **Sélection de fichier à jeton (« dernier clic gagne »)** : `selectFile` incrémente `selectToken` pour les notes comme pour les pièces jointes. Le chargement de l’aperçu ne démarre qu’après validation de la sélection ; ses réponses tardives ne peuvent pas remplacer le fichier affiché.
- **Révélation du fichier sélectionné (0.7.1)** : après validation de la sélection, `revealSelectedFile` ouvre la vue Fichiers pour un élément listable, sans changer le focus de l’éditeur. Le rendu déplie les parents et marque le fichier par `aria-current`. Seul `#noteList` défile, et seulement si la ligne est hors cadre. Les rafraîchissements ordinaires n’imposent pas de défilement et un fichier masqué par les préférences reste masqué.
- **Fixture Live Preview autonome** : `tests/livePreview.test.mjs` lit `tests/fixtures/live-preview.md`, suivi dans Git, et non le répertoire `vault/` gitignored ; une archive propre conserve donc cette TNR.
- **Arborescence construite côté frontend** (`buildVaultTree`) à partir des chemins de fichiers listables et des dossiers physiques publics : les dossiers vides sont visibles et proposés pour la création ou le déplacement d’une note.
- **Cache HTTP (nginx, `frontend/nginx.conf`)** : `index.html` en `no-cache` (mise à jour visible après un simple F5), `/assets/*` en `public, max-age=31536000, immutable` (hash de contenu dans les noms de fichiers générés par Vite).

### Modules intégrés (0.7.0)
- **Pas de plateforme de plugins** : cinq modules compilés dans le frontend, actifs par défaut. Les bascules FR/EN appliquent immédiatement des préférences locales (`localStorage`, clé `builtinModules.v1`) sans modifier les notes. Si le stockage échoue, la bascule reste valable pour la session et l’interface le signale.
- **Désactivation sans perte de contenu** : les tableaux gardent leur rendu GFM et l’insertion simple. Les galeries et requêtes Tasks restent des blocs de code et les résultats d’hydratation tardifs sont ignorés, sans changement des index. Pour les diagrammes, les aperçus et fichiers restent disponibles ; la création et l’édition sont désactivées. Fermer tout éditeur de diagramme avant de désactiver son module.
- **Copie HTML limitée à la sélection** : la palette capture le Markdown avant de déplacer le focus. Le rendu existant est appelé dans le contexte de la note et du vault, sans hydratation des modules. Un seul `ClipboardItem` contient `text/html` et `text/plain` (Markdown d’origine) ; l’écriture démarre dans le geste utilisateur et s’arrête si le contexte devient obsolète avant le rendu du contenu. Aucun changement de la note ni de `Ctrl/Cmd+C`. Un contexte sécurisé et l’autorisation du presse-papiers sont nécessaires.

### Split bar, préférences & recherche
- **Largeur désirée vs clamp temporaire** : `sidebar.js` conserve les préférences mobile et desktop même si un redimensionnement réduit temporairement la largeur affichée. La valeur distante valide ne s’applique qu’au desktop ; une erreur de lecture ne déclenche aucun PUT automatique.
- **Identités sans secret exposé** : les préférences serveur sont nommées par SHA-256 d'un token à haute entropie. Les tokens bruts ne sont ni journalisés ni utilisés dans les noms de fichiers. Le changement de token sauvegarde d'abord la note dirty et vide l'ancien cache avant rechargement.
- **Contrat des extraits** : l'API envoie des segments `{ text, match }` ; `search.js` construit exclusivement des nœuds texte et des `<mark>` avec `textContent`, jamais de HTML injecté.
- **Index dérivé, jamais source** : `VaultIndexes` sérialise CRUD, watcher et réindexation pour un vault. `notify` fournit des indices ; la réconciliation observe les `.md` et pièces jointes listables (sans notes temporaires, dossiers ignorés ni liens symboliques) et met à jour la recherche avant publication ; seules les notes alimentent Tasks et Tags. Si la surveillance native ne démarre pas, repli par métadonnées toutes les 2 s (ne voit pas une édition à taille et date identiques). Une discontinuité de l'historique HTTP déclenche un re-listing via `resync`.
- **Recherche et aperçu des pièces jointes** : filtre sur l’extension réelle et jointure de tous les termes si une extension est demandée. Le worker indexe le texte natif des PDF **page par page** via `lopdf` (résultat `page` 1-based + `ocr`, badges PDF/Image/OCR/Page, aperçu ouvert à la page). Index SQLite v4 : champs et FTS natifs/OCR séparés, poids OCR inférieur, métadonnées de page `source_type`, confiance et bbox facultative ; migration qui réextrait les caches sans modifier les sources. Contrat OCR partagé (`OcrProvider`, `OcrInput`, `OcrBlock`, `OcrResult`, erreurs typées), Windows.Media.Ocr conservé ; Noop sans moteur, Mock en tests. La feature facultative `ocr-onnx` charge PP-OCRv5 mobile det + latin rec depuis un dossier local dont les SHA-256 sont figés (sources/licences/config et I/O : [PLAN/ocr.md](./PLAN/ocr.md)). `ORT_DYLIB_PATH` sélectionne le runtime dynamique 1.22 ; aucun poids/runtime dans le repo, l’image Docker par défaut ou une release. `LGO_SIDIAN_OCR_MODELS_DIR` vide signifie non configuré et son chemin n’est jamais sérialisé. Limite `LGO_SIDIAN_OCR_MAX_FILE_MB` (défaut 25 Mo). Build/smoke Windows et test Docker Linux/server isolé du 2027-01-01 validés ; qualité OCR générale non validée. OCR sur images et XObjects PDF décodables, sans rasterisation complète (JPX/JBIG2/CCITT ignorés) ; texte natif PDF préservé sans modèle. Résultats tardifs rejetés si chemin, mtime ou taille ont changé. Aucun envoi externe ni réécriture des sources.
- **Résolution des liens** : le fragment `#titre` identifie la note, pas une section transcluse. Un nom nu préfère le dossier source, puis la racine, puis un résultat trié stable ; `./` est relatif à la source, les autres chemins explicites le sont au vault. Frontmatter, code et HTML brut exclus de l'extraction. Les blocs `![[…]]` passent par comrak dans les trois modes rendus, avec limites de profondeur (4), de tentatives (24) et de contenu transclus (1 Mio) par rendu. Les embeds de note inline restent littéraux ; le traitement des images est conservé.

### V3 — liens Markdown, tags et raccourcis (publiée en Windows 0.6.0)
- **Liens Markdown entrants** (`core/links.rs`) : liens directs et liens de référence résolus (ligne d'utilisation), chemin relatif au dossier de la note source (`./`, `../` dans le vault), sans repli par nom. Fragment séparé avant un seul décodage pourcent ; recherche insensible à la casse dans le catalogue, comme les wiki-links. Ignorés : schémas (`http`, `file:`, `mailto`, `C:`), chemins absolus, ancres seules, images (un lien entourant une image compte), non-`.md`, cibles absentes, masquées, `.tmp.md` ou hors vault ; frontmatter, code et HTML exclus. Pas d'alias, une entrée par lien (pas de dédoublonnage par ligne). Réponse `{ source, line, alias? }` inchangée.
- **Latence des backlinks** : recalcul à chaque requête, sans cache. Test ignoré `backlinks_latency_on_a_generated_vault` : 2000 notes ≈ 1,3–1,5 s en release (features serveur), ~3 s en debug, dont ~3/4 en lectures de fichiers ; un index reste à évaluer.
- **Tags** : définition unique partagée avec `core/tasks/extract.rs` — frontmatter `tags:` (liste, `[a, b]`, chaîne séparée par espaces/virgules) et `#tag` du corps hors code, HTML, commentaires et liens ; normalisés en minuscules sans `#`, correspondance exacte (`#orga` ≠ `#orga/rh` ≠ `#organisation`). Limite connue : les tags numériques (`#1`) comptent, comme dans les tâches mais pas dans Obsidian. Index dérivé dans `VaultIndexes` (`core/tags.rs`), mis à jour au CRUD, au déplacement, par le watcher, à la réindexation et au changement de vault.
- **`tag-tree.json`** : `<vault>/.lgo-sidian/tag-tree.json` = `{"version":1,"nodes":[{"id","label","tag","children":[]}]}`, écriture atomique, absent → arbre vide. Corrompu → `409 tag_tree_corrupt`, erreur UI avec Réessayer, édition désactivée, `PUT` refusé, fichier jamais réécrit. Validation stricte (`400 invalid_tag_tree`) : version 1, champs inconnus refusés, ≤ 500 nœuds, profondeur ≤ 8, ids `[A-Za-z0-9_-]{1,64}` uniques, libellé rogné non vide ≤ 120 caractères sans caractère de contrôle. Erreurs internes `tag_tree_unavailable` / `tags_unavailable` (500). Deux nœuds peuvent porter le même tag.
- **Vue Tags** (`tagTreeView.js` + helpers purs `tagTree.js`) : notes par nœud triées par nom, chemin en info-bulle, compteur, état vide explicite, pliage persisté (`localStorage.tagTreeOpen`). Gestion entièrement au clavier ; supprimer un nœud promeut ses enfants à sa place et ne touche aucune note. Pas de glisser-déposer. Depuis la V7, le formulaire normalise aussi les tags séparés par des espaces ; dans le JSON et les API, `tag` reste une chaîne avec des virgules et sans espaces (`p1,lgo`, 200 caractères maximum, sans doublons). Le cœur intersecte les listes du nœud, sans hériter des tags du parent. Les anciens fichiers à un tag par nœud restent valides ; un cœur antérieur à cette fonctionnalité ne reconnaît pas un arbre contenant une entrée multi-tags.
- **Raccourcis** (`shortcuts.js`, source unique) : la palette affiche le raccourci (texte pour lecteur d'écran + `aria-keyshortcuts`, `⌘`/`⇧⌘` sur macOS). `Ctrl+1..4` reconnus par touche physique (AZERTY sans `Maj`), `Ctrl+Maj+chiffre` gardé comme alias masqué, `AltGr` exclu. `Ctrl/Cmd+Maj+F` ouvre la recherche du vault avec focus, depuis l'éditeur ou l'explorateur ; `Ctrl/Cmd+K` alias ; `Ctrl+Maj+K` revient à CodeMirror (suppression de ligne).

- **Dashboard Navigator en onglet** : bouton `aria-pressed` dans la barre du haut, juste avant **Rechercher** (désactivé sans vault ou pendant un verrou). Le navigateur est un onglet unique épinglé en tête de `#fileTabs` (`aria-controls="dashboard-panel"`), géré comme les onglets fichiers (clic, flèches/Début/Fin, `Suppr`, `×`). Bouton et palette réactivent l’onglet existant sans le fermer. Fermer l’onglet actif revient au fichier précédent, sinon au premier onglet, sinon à l’état vide. Onglet non persisté, retiré au changement de vault ; changer de vue latérale ne le ferme pas.
- **Cache Dashboard Navigator (V7)** : un instantané mémoire est associé à la session active. À l’ouverture, la liste s’affiche sans attendre ; elle est revalidée en arrière-plan si absente, invalidée ou âgée de plus de 30 s. Mutations et watcher sont regroupés sur 250 ms ; une seule requête par session peut être en vol, et un résultat rendu obsolète par une invalidation n’est pas publié. Vue, filtres et tri sont conservés. Les onglets masqués ne déclenchent pas de requête ; actualisation manuelle disponible, sans scan périodique ni stockage persistant. Changement de coffre, serveur ou identité, et refus d’accès purgent l’instantané et ses miniatures ; reprise Web demande une resynchronisation même si le curseur est valide. Aucun changement backend, IPC ou HTTP. Mesures Chromium sur fixture synthétique dans [PLAN/V7.md](./PLAN/V7.md).

### Suite V4 — parité Obsidian (non publiée)
- **Navigation** : le Dashboard ouvre ses résultats dans un nouvel onglet. Historique Précédent/Suivant par onglet (`tabHistory.js`, 50 entrées, `Ctrl+Alt+←/→`, boutons souris), suivi des renommages. En-tête : flèches, chemin cliquable (dossier → arborescence révélée), nom → champ de renommage.
- **Renommage** : `F2`, menu contextuel ou en-tête ; `name?` dans la requête de déplacement. Avec `updateLinks`, `rewrite_links` (`core/links.rs`) réécrit wiki-links, embeds et liens Markdown relatifs des notes qui pointent vers la cible, en gardant le style (nom seul, chemin, `./`, `.md`, `#fragment`, `|alias`). Un nom nu devenu ambigu passe au chemin complet. Frontmatter, code et `[[#titre]]` intacts ; chaque note est réécrite atomiquement sous sa révision ; `links.failed` liste les notes modifiées entre-temps. L’UI compte les sources via `getBacklinks` et demande confirmation (`<dialog>`, pas `window.confirm`).
- **Docker** : `LGO_SIDIAN_WATCH_POLL_SECONDS` active une scrutation périodique, car les événements natifs ne traversent pas toujours un montage Windows → Linux ; corrige le rafraîchissement des liens entrants. Défaut Compose 10 s ; la réconciliation (`watch.rs`) parcourt le vault hors du verrou d’index pour ne pas bloquer un déplacement.
- **Renommer dossier / pièce jointe** : `rename_folder` et `rename_attachment` (`core/move_note.rs`) renomment sur place sans écrasement (repli Linux `fs::rename` seulement si la cible n’existe pas), mettent à jour index et favoris, puis réécrivent toujours les liens (pas de question, comme Obsidian ; le frontend envoie `updateLinks: true`). Pièces jointes : `rewrite_file_links` (wiki-links, embeds et liens/images Markdown résolus via `resolve_file`), extension conservée. Le frontend applique un mappage de chemins (`applyRenamedPaths`) aux onglets, historiques, récents, dossiers ouverts et dossier révélé.
- **Menus contextuels** : note → Faire une copie (`createNote` sans écrasement + `saveNote`), Afficher dans l’Explorateur (`reveal_note_cmd`, desktop seul, `tauri_plugin_opener::reveal_item_in_dir` appelé côté Rust, pas de route HTTP) ; dossier → Nouvelle note, Créer un sous-dossier, Renommer. Sans dossier explicite, **Nouvelle note** présélectionne le dossier de la note ouverte.
- **Destination des notes (V6)** : la copie présélectionne le dossier source, que le déplacement exclut. Le sélecteur crée les segments manquants un à un, bloque les actions concurrentes et affiche les erreurs. La création sélectionne la destination sans lancer l’opération sur la note. Les dossiers intermédiaires déjà créés restent en place après un échec ou une annulation. **Nouvelle note** et le nommage sans écrasement sont inchangés.
- **Suppression de note (V6)** : le menu contextuel cible la note Markdown sous le curseur ou sélectionnée au clavier, pas l’onglet actif. Le dialogue partagé affiche son chemin relatif complet et mémorise la racine et la session du coffre jusqu’à confirmation. Annuler ou Échap n’envoie aucune requête. Après l’envoi à la Corbeille, l’onglet supprimé et son favori sont retirés ; un autre onglet actif reste ouvert. Dossiers et pièces jointes exclus ; l’action des paramètres et de la palette reste disponible.
- **Coloration du code** : `codeHighlight.js` fournit `codeLanguages` (Python, PowerShell via `StreamLanguage`, variables `$x` en `tags.special(variableName)`) et `tagHighlighter` en classes `hl-*` ; l’aperçu colore `pre > code.language-*` en spans DOM (compatible CSP). Couleurs : variables `--syntax-*` de chaque thème.
- **Thèmes** : 8 thèmes en variables CSS (`themes.css`, `--hover-bg`…), `theme-boot.js` avant le rendu, contrastes AA testés. Toute nouvelle couleur passe par ces variables.
- **Orthographe** : suggestions (3 max) au clic droit, `Maj+F10`/touche Menu ou bouton **Orthographe** ; jamais en Lecture ; remplacement annulable.
- **Diagrammes en grand** : le panneau inline est en `position: fixed` sur le rectangle de `.editor-view` (ResizeObserver), bouton Plein écran ; `Échap` hors canevas en sort.
- **Plan et compteur** : vue latérale Plan (arbre syntaxique CM6, titres hors code/frontmatter) ; compteur mots/caractères dans l’en-tête, calculé au repos.
- **Liens sortants / mentions non liées** : calculés dans le cœur avec le même résolveur que les backlinks ; mentions = titre et `aliases`, mot entier, insensible à la casse, hors code/liens/frontmatter, 200 max ; « Lier » écrit atomiquement avec révision attendue (`mention_conflict`).
- **Images** : coller/déposer enregistre l’image (PNG/JPEG/GIF/WebP/BMP validés par signature, 20 Mio, `Pasted image AAAAMMJJHHmmss.png`, suffixe ` 1`, ` 2` sans écrasement) dans le dossier choisi (note, racine ou sous-dossier fixe, réglage local). `![[img.png]]`, `|W`, `|WxH` et `![alt](x.png)` sont rendus : Rust émet `<img data-vault-asset>` sans `src`, le frontend charge via `readAttachment` en URL blob (4 en parallèle, révoquées au rerendu). SVG non accepté au collage/dépôt (listé et prévisualisé comme pièce jointe).
- **Propriétés** : formulaire en Live Preview et Lecture (lecture seule côté aperçu en Split, YAML brut en Édition). Chaque changement est une transaction CodeMirror : sauvegarde, conflits et `Ctrl+Z` inchangés. Seules les lignes de la clé modifiée sont réécrites ; YAML invalide ou complexe affiché en brut, jamais réécrit.
- **Mermaid et maths** : comrak `math_dollars` → `<span data-math-style>` ; ` ```mermaid ` gardé en `<code class="language-mermaid">`. KaTeX et Mermaid (`securityLevel: 'strict'`) chargés en import dynamique uniquement si la note en contient, cache par source + thème. CSP inchangée ; WebView2 non vérifié.

### Ajouts locaux V7 (0.9.3)
- **Aide** : bouton icône « ? » immédiatement avant À propos dans la barre du haut, avec nom accessible et info-bulle FR/EN. L’onglet hors ligne et son accès via la palette sont inchangés.
- **Créer ou importer** : quatre commandes après Dashboard Navigator réutilisent la création de note, la création de diagramme sans embed et l’import existants. Sans coffre elles sont désactivées ; si le module Diagrammes est désactivé, seule Nouvelle note reste affichée dans ce groupe.
- **Navigation Diagrammes (V7)** : clic, Ctrl+clic, **Ouvrir** et **Ouvrir dans un nouvel onglet** gardent la vue Diagrammes (Mermaid : saut à la ligne du bloc conservé). Le menu **Révéler dans la vue Fichiers** réutilise le mécanisme de Favoris ; il n’est proposé que pour les entrées listées dans Fichiers (notes Mermaid, `.excalidraw.md`, `.drawio.svg`/`.drawio.png`) via `sidebarModel.js`, pas pour `.drawio`/`.excalidraw` natifs. Pas de nouveau contrat IPC/HTTP.
- **Navigation Favoris/Tags (V7)** : le clic simple ne force pas la vue Fichiers, même si la note est déjà ouverte ou que sa lecture finit après un changement de vue. Le menu **Révéler dans la vue Fichiers** cible le chemin de la ligne : dépliage, défilement de la liste et surlignage sans ouvrir la note ni changer la sélection de l’éditeur. Un sidecar masqué révélé depuis Tags n’apparaît que temporairement dans l’arbre, sans modifier le réglage ni le compteur. Action frontend commune au web et au desktop, distincte de l’Explorateur Windows ; pas de nouveau contrat IPC/HTTP.
- **Déplacement des images** : le sélecteur de destination existant sert à choisir le dossier. Le cœur partagé préserve le nom, l’extension et les octets sans écrasement ; il vérifie les chemins publics et exclut les liens symboliques. L’aperçu, les onglets et l’historique suivent le nouveau chemin ; les références Markdown sont mises à jour en arrière-plan.
- **Contrat du déplacement d’image (V7)** : `moveImage` utilise `move_image_cmd` ou `POST /api/vault/move-image`, avec racine attendue obligatoire. Le cœur déplace puis actualise l’entrée de recherche et relocalise au mieux le style du fichier ; la réécriture des références est une opération distincte (`updateLinks`, `attachment: true`). Le repli Linux par lien physique peut renvoyer `MOVE_PARTIAL` si l’envoi de la source à la Corbeille échoue. Pas de nouveau droit filesystem frontend.
- **Icônes dans Fichiers** : `applyFileStyle` reçoit le chemin d’un fichier ou l’état déplié d’un dossier. Le dossier affiche son icône ouverte ou fermée après le chevron, même à vide ; les fichiers ont un glyphe par type ou un repli générique. Le style personnalisé reste prioritaire ; sans icône personnalisée disponible, le repli conserve la couleur. Favoris et Tags ne reçoivent pas ces icônes par défaut. Aucun changement IPC/HTTP.
- **Recherche et Indexation** : le dialogue ignore les retours tardifs et se ferme pour ouvrir Indexation sans déclencher de reconstruction. Le statut de l’index lit dans le même snapshot SQLite jusqu’à dix chemins publics relatifs distincts (`recentFiles`), triés par ordre réel d’écriture dans l’index FTS, pas par date du fichier. Le schéma v5 ne fabrique pas d’historique à la migration : une entrée ancienne reste recherchable mais n’apparaît qu’après réindexation ou reconstruction. Aucun scan lors de la consultation ; les réponses d’un ancien coffre sont ignorées.
- **Progression de la reconstruction** : côté frontend uniquement (`indexStatus.js`), sans changement IPC/HTTP. Pendant `reindex_vault_cmd` / `POST` de reconstruction : barre indéterminée, bouton « Reconstruction… » et icône Indexation pulsée dans la barre (désactivée avec `prefers-reduced-motion`). Ensuite, tant que des PDF/images restent en attente d’extraction, l’onglet visible relit seulement les compteurs du statut toutes les 2 s (sans requêter l’état OCR ni afficher « Chargement… ») et affiche x / y ; le total est déduit des compteurs existants et borné. Le polling s’arrête à la fin, onglet masqué, changement de coffre, erreur, actualisation ou nouvelle reconstruction ; les réponses tardives sont ignorées.
- **Modes et logo** : les quatre modes ont des icônes partagées entre la barre et la palette. La palette les regroupe sans changer les raccourcis ni le classement des résultats filtrés. Le groupe **Exploration et indexation** rassemble les commandes de navigation, dont Dashboard Navigator et Indexation ; sans coffre, Indexation reste accessible. Le SVG de **À propos** est la source du favicon, de la marque dans la barre et des icônes Windows générées.
- **Connexion serveur (web)** : la rubrique des Paramètres est accessible sans coffre et propose une aide sur `401` à l’accès ou à la sauvegarde, sans assimiler conflit, absence de droits ou erreur réseau à un token invalide. Un changement de token sauvegarde d’abord sous l’ancienne identité. Si un `401` bloque cette sauvegarde, l’utilisateur peut copier le brouillon Markdown et confirmer sa mise en lieu sûr avant le changement ; annuler conserve le brouillon et le token précédent. Aucune sauvegarde automatique du brouillon sous la nouvelle identité ; invalidation du cache de largeur et rechargement après changement.
- **Outillage local** : `.github/skills/caveman/SKILL.md` remplace `.github/prompts/caveman.prompt.md` supprimé ; les cinq agents et les skills IPC/TNR/update-context restent présents. Les couleurs Peacock de `.vscode/settings.json` n’affectent pas l’application.

### Panneau gauche V8
- **Navigation** : onglets horizontaux FR/EN en haut du panneau, avec sélection au clavier (←, →, Début, Fin) et `aria-selected`. La barre globale reste le point d’accès direct à la création/import ; les menus propres aux fichiers et aux dossiers sont conservés.
- **Commandes de vue** : Fichiers et Tags restent en arbre, Récents par date. Favoris et Diagrammes ont un tri nom/date inversable et mémorisé localement. Diagrammes garde grille, liste, arbre et puces cumulables. Les vues en arbre peuvent tout déplier/replier ; le pliage pendant un filtre ne remplace pas l’état habituel.
- **Filtre et tactile** : effacement par `×`, filtrage local des métadonnées uniquement. Dans Fichiers, le fond des lignes qui correspondent au nom ou au chemin est surligné ; les parents purement contextuels, la sélection et le focus restent distincts. Les commandes passent à la ligne pour conserver des cibles d’au moins 44 × 44 px en tactile ; à la largeur minimale, elles restent défilables.

### Galerie du coffre
- **Catalogue partagé** : la Galerie filtre localement le catalogue de pièces jointes du coffre pour retenir les PNG, JPG/JPEG, GIF, WebP, BMP et SVG, dont les exports draw.io. Elle ne parcourt pas le disque séparément et ne dépend pas du module Markdown `img-gallery`.
- **Chargement à la demande** : les vignettes se chargent à l’approche de la zone visible. La visionneuse lit l’original à l’ouverture ou à la navigation, ignore les réponses périmées et libère ses URL blob. `Échap` rend le focus à la vignette d’origine sans déplacer la grille.
- **Lot 2** : filtres combinables par dossier (descendants inclus) et format ; JPG/JPEG regroupés. Trois tailles de vignettes et tri mémorisés localement. Visionneuse ajustée ou à 100 %, avec révélation dans Fichiers, copie du chemin relatif et déplacement via les opérations existantes ; aucune suppression rapide.

### Diagrammes locaux
- **Miniatures en Grille** : seul ce mode charge les aperçus à la demande ; Liste et Arbre restent sans miniature. La grille réutilise le cache d’aperçus lors d’un changement de disposition et tient compte des exports voisins détectés après le chargement du catalogue. Sans aperçu, l’icône du type de diagramme reste visible.
- **Stockage hors index Markdown** : chemins avec extension relatifs à la racine du vault, dossiers visibles existants, liens symboliques et points de reparse exclus. La création ne remplace jamais un fichier. La sauvegarde compare la révision SHA-256 avant remplacement atomique. Rouvrir un diagramme pour voir ses changements externes.
- **Création depuis la note** : insertion de `![[chemin.extension]]` sur sa propre ligne, sans supprimer le texte sélectionné. Création du fichier et sauvegarde Markdown séparées : si le contexte change pendant la création, aucun embed n’est inséré dans une autre note et le fichier créé reste accessible dans le panneau Diagrammes.
- **Rendu isolé** : polices Excalidraw locales, XML draw.io sans DTD et décompression bornée. Liens explicites `vault-diagram:` ; les notes affichent un aperçu PNG, pas le SVG ou le HTML du fichier. Pour draw.io, première page en aperçu, page active en export ; les styles et tracés avancés peuvent différer.
- **Intégration Excalidraw 0.18.1** : Vite retire uniquement l’enregistrement redondant de `unload` dans l’éditeur, au build et lors du prébundling en développement. Le gestionnaire `blur` couvre déjà cette action ; `beforeunload` et les politiques du navigateur restent inchangés. Une mise à jour du SDK qui change cet enregistrement exige de revérifier l’adaptation.
- **Aperçus web et diagrammes natifs manquants** : les rendus partagent les lectures en cours par chemin. Seul `404 diagram_not_found` reste en cache après la réponse (30 s, 64 entrées au total). Changer de vault ou enregistrer un diagramme réinitialise le cache ; changer d’identité recharge la page. Pour un fichier restauré hors de l’application, la lecture reprend au prochain rendu après expiration, sans rafraîchissement automatique.
- **Vue latérale Diagrammes (V6, non publiée)** : seul point d’entrée (icône de la barre des vues, palette) ; l’ancien bouton d’en-tête et la liste « Dans le vault » de la fenêtre sont supprimés. Un item par fichier diagramme et **un item par note Mermaid** (cohérent avec le filtre, le glisser `[[note]]`, les backlinks et le renommage, tous par fichier) ; exports `.excalidraw.svg|png` et `*.sidecar.md` exclus. Catalogue calculé par le cœur (`core/diagram_catalog.rs`, un parcours et une lecture par note, fences Mermaid détectées hors blocs imbriqués). Miniatures sans moteur Excalidraw/draw.io : export voisin, image elle-même (`.drawio.svg|png`) ou premier bloc Mermaid (`renderMermaidThumbnail`, file partagée), chargées à la vue (IntersectionObserver) et en cache par chemin + dates. Rafraîchissement par le watcher (les écritures de l’app comprises, desktop et long-poll web), debounce 800 ms, vue affichée seulement ; pas d’invalidation à chaque autosave. Références : `LinkTargets` (`core/links.rs`) résout aussi pièces jointes et diagrammes ; un diagramme natif est résolu par chemin du vault comme le rendu (`vault-diagram:`), `X.excalidraw` retombe sur la note `X.excalidraw.md`. Glisser un item dans l’éditeur insère le lien sur sa propre ligne (`application/x-lgo-sidian-block`).

### Conventions de développement (calquées sur `lgo-video-shrinker`)
- Contrat dual **Tauri `invoke`** / **HTTP `/api/*`** via `src/js/transport.js`, arguments `camelCase` côté JS → `snake_case` côté Rust (`serde` `camelCase` sur les structures), réponses typées `Result<T, String>`.
- Toute logique métier réside dans `src-tauri/src/core/` **sans import Tauri**, afin d'être partagée par les deux enveloppes.
- Versions synchronisées dans `package.json`, `src-tauri/tauri.conf.json` et `src-tauri/Cargo.toml`, ainsi que dans `package-lock.json` et `src-tauri/Cargo.lock`.
- Porte TNR (`npm test` = `npm run test:tnr`) : `npm run build` + `npm run test:js` + `cargo test --manifest-path src-tauri/Cargo.toml --lib`, complétée par les tests du binaire serveur. `tests/api.test.mjs` refuse les mutations sans origine loopback, token jetable et racine temporaire canonique correspondant au serveur ; voir [DOCKER-LOCAL.md](./DOCKER-LOCAL.md#tnr-http-sur-fixture-isolée). Le workflow `.github/workflows/release.yml` exécute build et tests JS/Rust avant le build/publish Windows x64 signé. **Précision filesystem** : ne jamais comparer des `modifiedAt` séparés par une seule opération disque — le filesystem de GitHub Actions n'est pas à la milliseconde près (le test `create_save_read_and_conflict` a cassé le premier run v0.2.4 ; fix `e9369b2` : boucle bornée à 2 s garantissant une empreinte distincte avant l'assertion de conflit).
- **Verrou de publication** : après la TNR, demander si l'utilisateur veut pousser et choisir patch/mineure/majeure. Aucun commit/push/bump/tag/release sans approbation explicite ; une seconde confirmation est requise pour le tag et les artefacts. Le TNR PASS ne vaut pas autorisation.
- `CHANGELOG.md` reste le journal technique développeur. **Notes utilisateur** : toute fonctionnalité visible par l'utilisateur ajoute UNE ligne courte et fonctionnelle FR/EN (`{ fr, en }`) dans l'entrée `version: 'unreleased'` de `src/js/whatsNew.js` (affichée « Prochaine version » dans Paramètres → Nouveautés) ; à la publication, `unreleased` est renommée en numéro de version + `date` (`YYYY-MM-DD`). `tests/whatsNew.test.mjs` exige que la version de `package.json` y figure.
- Après chaque session de modifications importantes, lancer le skill `update-context` pour synchroniser `CONTEXT.md` et `CHANGELOG.md`.

## API & IPC Mapping Reference

Contrat défini dans [STACK.md](./STACK.md) (section 4) et **implémenté** dans `src-tauri/src/lib.rs` et `src-tauri/src/bin/server.rs` :

La barre de création/import V7, le cache Dashboard V7 et le panneau V8 ne changent ni les commandes IPC ni les routes HTTP. Le cache Navigator reste côté frontend et réutilise `list_dashboard_cmd` / `GET /api/dashboard`; les tris et filtres du panneau V8 s’appliquent côté frontend aux données déjà chargées.

La Galerie du coffre réutilise `list_attachments_cmd` / `GET /api/attachments` pour le catalogue et `read_attachment_cmd` / `GET /api/attachments/{*path}` pour les images. `list_gallery_images_cmd` et `GET /api/gallery` restent réservés au rendu des blocs Markdown `img-gallery`.

L’onglet Indexation réutilise la commande et la route existantes : le champ compatible `recentFiles` est uniquement présent dans la réponse `state: "ready"`. La section Connexion serveur ne modifie aucun contrat d’authentification.

| Feature | Tauri v2 Command (`src-tauri/src/lib.rs`) |
|---|---|
| App, version & default vault | `get_app_info` → `AppInfo` |
| Create default vault (`Bienvenue.md`) | `create_default_vault` → `VaultInfo` |
| Choose / open vault folder | `@tauri-apps/plugin-dialog` `open({ directory: true })` → `open_vault({ path })` → `VaultInfo` |
| Vault tree | `list_notes_cmd` → `Vec<NoteMeta { relativePath, name, modifiedAt, sizeBytes }>` ; `modifiedAt` est la dernière modification du fichier (RFC 3339) |
| Read a note | `read_note_cmd({ relativePath })` → `NoteContent` |
| Pièces jointes | `list_attachments_cmd({ expectedRoot })` → `[{ relativePath, name, modifiedAt, sizeBytes }]` ; `read_attachment_cmd({ relativePath, expectedRoot })` → octets bruts ; `list_gallery_images_cmd({ folder, expectedRoot })` → `[{ relativePath, name, modifiedAt, createdAt, sizeBytes }]` (images directes du dossier, non récursif, 1000 max) |
| Create a note | `create_note_cmd({ folder, title })` → `NoteContent` |
| Save a note (atomic + conflit) | `save_note_cmd({ relativePath, content, expectedModifiedAt?, expectedRevision?, expectedRoot? })` → `NoteContent` avec `revision` |
| Dossiers physiques | `list_folders_cmd({ expectedRoot })` → `string[]` (`""` = racine) |
| Créer un sous-dossier | `create_folder_cmd({ parent, name, expectedRoot })` → chemin relatif ; un niveau, sans écrasement |
| Catalogue Dashboard | `list_dashboard_cmd({ expectedRoot })` → `{ folders, files }` ; lecture seule |
| Déplacer / renommer une note | `move_note_cmd({ expectedRoot, request: { relativePath, folder, expectedRevision, name?, updateLinks? } })` → `{ note: NoteContent, bookmarks: string[] \| null, links?: { updated, failed } }` |
| Déplacer une image | `move_image_cmd({ expectedRoot, request: { relativePath, folder } })` → `{ relativePath }` ; dossier physique existant (`""` = racine), nom et extension conservés |
| Renommer un dossier | `rename_folder_cmd({ expectedRoot, request: { folder, name, updateLinks? } })` → `{ folder, notes, links? }` |
| Renommer une pièce jointe | `rename_attachment_cmd({ expectedRoot, request: { relativePath, name, updateLinks? } })` → `{ relativePath, links? }` |
| Mise à jour différée des liens (V5) | `update_links_cmd({ expectedRoot, request: { moves: [{ from, to }], attachment? } })` → `{ updated, failed }` ; lancée en arrière-plan après un déplacement/renommage immédiat |
| Apparence des fichiers (V5) | `get_file_styles_cmd({ expectedRoot? })` / `save_file_styles_cmd({ styles, expectedRoot? })` → `FileStyles { version, items, rules, folderLevelColors, inheritColors }` ; `<vault>/.lgo-sidian/file-styles.json`, `file_styles_corrupt` jamais écrasé |
| Export automatique d’un dessin (V5) | `export_drawing_cmd` (corps brut, en-têtes `x-lgo-note`, `x-lgo-format` `png`/`svg`, `x-lgo-expected-root`) → chemin relatif `X.excalidraw.png\|svg` à côté de `X.excalidraw.md` |
| Afficher dans l’Explorateur (desktop seul) | `reveal_note_cmd({ relativePath, expectedRoot })` → `()` (plugin opener, côté Rust) |
| Enregistrer une image collée | `save_attachment_cmd` (corps brut, en-têtes `x-lgo-folder`, `x-lgo-name`, `x-lgo-expected-root`) → `{ relativePath, name }` |
| Envoyer une note à la Corbeille | `delete_note_cmd({ relativePath, expectedRoot? })` → `()` ; le frontend transmet la racine du coffre |
| Render Markdown (GFM + wiki-links + embeds) | `render_markdown_cmd({ content, sourcePath?, expectedRoot? })` → `String` (HTML) ; expansion seulement avec `sourcePath` |
| Diagrammes natifs | `list_diagrams_cmd({ expectedRoot })`, `read_diagram_cmd({ relativePath, expectedRoot })`, `create_diagram_cmd({ relativePath, content, expectedRoot })`, `save_diagram_cmd({ relativePath, content, expectedRevision, expectedRoot })` ; liste `[{ relativePath, kind, modifiedAt, referenceCount?, mermaidBlocks?, mermaidLine? }]` (`kind` : `excalidraw`, `excalidrawMd`, `drawio`, `drawioSvg`, `drawioPng`, `mermaid` ; champs ajoutés, rétrocompatibles), lecture/écritures `{ relativePath, content, revision }` |
| Vue Diagrammes (V6) | `delete_diagram_cmd({ relativePath, expectedRoot })` → `()` (corbeille `trash`, `.excalidraw`/`.drawio`/`.drawio.svg`/`.drawio.png` seulement) ; `reveal_diagram_cmd({ relativePath, expectedRoot })` → `()` (desktop seul) ; `rename_attachment_cmd` accepte aussi ces types et renvoie `companions?: [{ from, to }]` (omis si vide) (exports `.excalidraw.svg\|png` voisins renommés) |
| Liens entrants | `get_backlinks_cmd({ target, expectedRoot? })` → `[{ source, line, alias? }]` ; wiki-links, embeds et liens Markdown/de référence (sans alias) ; `target` relatif au vault, `line` à partir de 1 |
| Liens sortants | `get_outgoing_links_cmd({ source, expectedRoot? })` → `[{ target, path?, kind, line, count }]` |
| Mentions non liées | `get_unlinked_mentions_cmd({ target, expectedRoot? })` → `{ mentions, truncated }` ; `link_mention_cmd({ request, expectedRoot? })` → `NoteContent` |
| Load global preferences | `load_preferences_cmd` → `Preferences` ; défaut si absent/corrompu dans `app_config_dir()/preferences.json` |
| Save global preferences | `save_preferences_cmd({ preferences: { sidebarWidth } })` → `Preferences` ; entier 160..480, champs inconnus refusés, écriture atomique |
| Recherche lexicale floue | `search_notes_cmd({ query, limit? })` → `SearchResponse` ; FTS5 + distance OSA, extraits structurés, `kind`, `page?` (PDF) et `ocr` par résultat, état OCR et compteurs `pdfPending` / `pdfFailed` |
| Santé de l’index (lecture seule) | `get_index_status_cmd({ expectedRoot })` → `IndexStatus` : `{ state: "unavailable" }` ou `{ state: "ready", markdown, pdf, images, recentFiles }`. Racine active exacte obligatoire ; voir le [contrat agrégé](./STACK.md#33-data--storage-architecture). |
| Statut OCR (lecture seule) | `get_ocr_status_cmd()` → `{ engine: "onnx" \| "windows" \| "none", languages, maxFileMb, reason? }` ; OCR local optionnel, Windows.Media.Ocr si aucun dossier ONNX n’est configuré, ONNX seulement derrière `ocr-onnx` + bundle/runtime valides ; `ocrSettings.js` affiche ce contrat sans réglage. Aucun chemin local renvoyé ni commande d’écriture |
| Requête de tâches `tasks` | `query_tasks_cmd({ query, expectedRoot? })` → `TaskQueryResult { groups, tasks, total, totalBeforeLimit, shown, truncated, showGroupCount, warnings, explanation? }` ; erreur = message lisible avec `ligne N` |
| Reconstruire l’index | `reindex_vault_cmd({ expectedRoot? })` → `ReindexStatus` (reconstruit aussi l'index des tâches) |
| Lister les favoris | `list_bookmarks_cmd({ expectedRoot })` → `BookmarkList { bookmarks }` |
| Basculer un favori | `toggle_bookmark_cmd({ relativePath, expectedRoot })` → `BookmarkList` ; note `.md` existante requise |
| Lister les tags du vault | `list_tags_cmd({ expectedRoot })` → `[{ tag, count }]` |
| Lire l'arborescence de tags | `get_tag_tree_cmd({ expectedRoot })` → arbre résolu `{ version, nodes: [{ id, label, tag, count, notes, children }] }` ; `notes` et `count` filtrés sur tous les tags exacts du nœud ; `tag_tree_corrupt` si le fichier est illisible |
| Enregistrer l'arborescence de tags | `save_tag_tree_cmd({ tree: { version: 1, nodes }, expectedRoot })` → arbre résolu ; `tag` accepte un tag ou une liste séparée par des virgules ; `invalid_tag_tree` / `tag_tree_corrupt` (jamais d'écrasement) |
| Menu natif Windows | `set_menu_state_cmd({ language, mode })` ; `quit_app_cmd()` après garde de sauvegarde UI |
| Événement de vault | `vault://event` → `{ kind: "create" / "update" / "delete", path, rootPath }` |
| Événement du menu natif | `menu://action` → identifiant chaîne d'une action (voir STACK §4.2) |

Les commandes Tauri dépendant du vault acceptent `expectedRoot` (obligatoire pour les diagrammes, la liste et la création de dossiers physiques, le déplacement et le Dashboard). Une racine différente renvoie `VAULT_CHANGED` ; le verrou de session protège la racine pendant l'opération.

### HTTP endpoints (serveur `axum`, même cœur Rust)

| Méthode & chemin | Équivalent Tauri | Notes |
|---|---|---|
| `GET /api/health` | — | `{ status: "ok", service: "lgo-sidian", version }` (sans token) |
| `GET /api/info` | `get_app_info` | Version + racine du vault |
| `GET /api/notes` | `list_notes_cmd` | `VaultInfo` (`rootPath` et notes `.md` récursives, même `NoteMeta` qu’en IPC) |
| `GET /api/notes/{*path}` | `read_note_cmd` | `NoteContent` |
| `GET /api/attachments` | `list_attachments_cmd` | Métadonnées des PDF et images pris en charge ; ne change pas `GET /api/notes` |
| `GET /api/attachments/{*path}` | `read_attachment_cmd` | Octets binaires, MIME validé, `no-store`, `attachment` ; `400` invalide, `404` absent, `413` trop grand |
| `GET /api/gallery?folder=…&expectedRoot=…` | `list_gallery_images_cmd` | Images directes (png, jpg, jpeg, gif, webp, bmp) d'un dossier public, `""` = racine ; `400 invalid_gallery_folder`, `404 gallery_folder_not_found`, `409 VAULT_CHANGED` si `expectedRoot` diffère |
| `POST /api/notes` | `create_note_cmd` | `{ title, folder? }` → 201 |
| `PUT /api/notes/{*path}` | `save_note_cmd` | `{ content, expectedModifiedAt?, expectedRevision?, expectedRoot? }`, 409 en cas de conflit |
| `DELETE /api/notes/{*path}` | `delete_note_cmd` | 204, suppression vers la Corbeille ; `expectedRoot` non pris en charge côté HTTP (écart préexistant) |
| `GET /api/vault/folders?expectedRoot=…` | `list_folders_cmd` | Dossiers physiques relatifs `string[]` (`""` = racine) |
| `POST /api/vault/folders?expectedRoot=…` | `create_folder_cmd` | `{ parent, name }` → `201` et chemin relatif ; pas de remplacement |
| `GET /api/dashboard?expectedRoot=…` | `list_dashboard_cmd` | Catalogue `DashboardCatalog`, authentification existante et `no-store` |
| `POST /api/vault/move-note?expectedRoot=…` | `move_note_cmd` | `{ relativePath, folder, expectedRevision, name?, updateLinks? }` → `{ note, bookmarks, links? }` ; `409` si source obsolète/absente, cible occupée ou vault différent ; `500 MOVE_PARTIAL` si le lien de destination existe mais que la mise à la corbeille de la source a échoué |
| `POST /api/vault/move-image?expectedRoot=…` | `move_image_cmd` | `{ relativePath, folder }` → `{ relativePath }` ; vérification de la racine active, sans écrasement ; mise à jour des liens via `/api/links/update` |
| `POST /api/vault/rename-folder?expectedRoot=…` | `rename_folder_cmd` | `{ folder, name, updateLinks? }` → `{ folder, notes, links? }` ; renommage sans écrasement, index/favoris/liens suivis |
| `POST /api/vault/rename-attachment?expectedRoot=…` | `rename_attachment_cmd` | `{ relativePath, name, updateLinks? }` → `{ relativePath, links? }` ; même dossier, extension prise en charge, embeds/liens réécrits |
| `POST /api/links/update?expectedRoot=…` | `update_links_cmd` | `{ moves, attachment? }` → `{ updated, failed }` ; seules les notes candidates sont relues, écritures avec révision attendue |
| `GET`, `PUT /api/file-styles` | `get_file_styles_cmd`, `save_file_styles_cmd` | `FileStyles` ; `400 invalid_file_styles`, `409 file_styles_corrupt` |
| `PUT /api/drawings/export?expectedRoot=&notePath=&format=` | `export_drawing_cmd` | Octets bruts (20 Mio) → `{ relativePath }` ; `400`, `409`, `413`, `415` ; SVG actif refusé |
| `GET`, `POST /api/diagrams` | `list_diagrams_cmd`, `create_diagram_cmd` | Liste (catalogue de la vue Diagrammes, mêmes champs que desktop) ou création sans écrasement (`201`) |
| `GET`, `PUT /api/diagrams/{*path}` | `read_diagram_cmd`, `save_diagram_cmd` | Contenu natif + révision ; `expectedRevision` obligatoire pour sauvegarder, `409` si changé |
| `DELETE /api/diagrams/{*path}?expectedRoot=…` | `delete_diagram_cmd` | `204`, corbeille ; `401` sans token, `400` sans `expectedRoot`/chemin ou type invalide (`.md` refusé), `404` absent, `409 VAULT_CHANGED` |
| `POST /api/render` | `render_markdown_cmd` | `{ content, sourcePath? }` → `{ html }` |
| `GET /api/links/backlinks?target=…` | `get_backlinks_cmd` | `[{ source, line, alias? }]` ou `[]` ; `404 note_not_found` ou `400 invalid_link_target` |
| `GET /api/links/outgoing?source=…` | `get_outgoing_links_cmd` | `[{ target, path?, kind, line, count }]` |
| `GET /api/links/mentions?target=…` | `get_unlinked_mentions_cmd` | `{ mentions, truncated }` |
| `POST /api/links/mentions/link` | `link_mention_cmd` | `{ source, target, line, column, text, expectedRevision }` → `NoteContent` ; `409 mention_conflict` |
| `POST /api/attachments?expectedRoot=&folder=&name=` | `save_attachment_cmd` | Octets bruts (20 Mio) → `201 { relativePath, name }` ; `400`, `409`, `413`, `415` |
| `GET /api/vault/events?since=N` | `vault://event` | Long-poll (~1 s max) → `{ cursor, events, resync }`, derrière le middleware d'authentification |
| `GET /api/preferences` | `load_preferences_cmd` | `{ sidebarWidth }` de l'identité authentifiée ; défaut si absent/corrompu |
| `PUT /api/preferences` | `save_preferences_cmd` | `{ sidebarWidth }` strict (160..480) → Preferences ; écriture atomique `<64hex>.json` |
| `POST /api/search` | `search_notes_cmd` | `{ query, limit? }` → résultats classés + segments `{ text, match }`, jamais de HTML à injecter ; `page?` et `ocr` par résultat ; `pdfPending` et `pdfFailed` séparés des compteurs OCR |
| `POST /api/tasks/query` | `query_tasks_cmd` | `{ query }` → `TaskQueryResult` ; `400 { error, code: "invalid_task_query", line }` sur requête invalide ; cache des tâches mis à jour au CRUD |
| `GET /api/index/status?expectedRoot=…` | `get_index_status_cmd` | Même `IndexStatus`, avec jusqu’à 10 chemins publics relatifs dans `recentFiles`, sans chemin absolu, titre séparé, date ni contenu ; `Cache-Control: no-store`, `401` sans jeton si l’auth est active, `400` si racine absente/invalide, `409 VAULT_CHANGED` si périmée |
| `POST /api/reindex` | `reindex_vault_cmd` | `{ expectedRoot? }` (`{}` reste accepté) → `{ notesIndexed, attachmentsIndexed, indexedAt }` ; reconstruction manuelle (recherche + tâches), extraction PDF et OCR relancés en arrière-plan |
| `GET /api/ocr/status` | `get_ocr_status_cmd` | Statut `onnx`/`windows`/`none` en lecture seule, sans chemin local ; `401` sans jeton. Hors `-FrontendOnly`, `rebuild_local_docker.ps1` contrôle ce statut si ONNX est demandé, avec Bearer issu de `LGO_SIDIAN_TOKEN` ou du premier token de `LGO_SIDIAN_TOKENS` dans l’environnement du processus, sans lecture de `.env` ni journalisation du token |
| `GET /api/bookmarks` | `list_bookmarks_cmd` | `{ bookmarks: string[] }` ; `<vault>/.lgo-sidian/bookmarks.json`, liste vide si absent/corrompu |
| `POST /api/bookmarks/toggle` | `toggle_bookmark_cmd` | `{ relativePath }` → `{ bookmarks }` à jour ; `404` si note inexistante |
| `GET /api/tags` | `list_tags_cmd` | `[{ tag, count }]` |
| `GET /api/tag-tree` | `get_tag_tree_cmd` | Arbre résolu avec l’intersection exacte des tags par nœud ; `<vault>/.lgo-sidian/tag-tree.json`, vide si absent ; `409 tag_tree_corrupt` |
| `PUT /api/tag-tree` | `save_tag_tree_cmd` | `{ version: 1, nodes }` → arbre résolu ; `tag` : chaîne simple ou séparée par des virgules ; `400 invalid_tag_tree`, `409 tag_tree_corrupt`, `500 tag_tree_unavailable` |

Les boutons de création de diagrammes dans la note réutilisent les commandes Tauri et routes HTTP existantes ; l’insertion Markdown est gérée côté frontend.

Sélecteur de destination : le sélecteur lui-même ne change pas les contrats. Le frontend réutilise `listFolders` et appelle `createFolder` une fois par segment manquant avec `expectedRoot`, puis utilise `moveNote`, `moveImage` (nouveau contrat V7) ou `readNote` / `createNote` / `saveNote` après confirmation.

Diagrammes : `GET /api/diagrams/{path}` conserve `404 diagram_not_found` pour un fichier absent. Seules les relances des aperçus web sont dédupliquées, sans changement HTTP ou IPC. `413 diagram_too_large` au-delà de 2 Mio UTF-8 décodés et `413 diagram_body_too_large` au-delà de la limite du corps JSON Axum, distincte du plafond de 13 Mio du proxy nginx. La TNR envoie exactement le premier octet hors limite : avec un transfert encore en cours lors du rejet, une connexion HTTP native peut se fermer avant lecture du `413`.

Événements web : si le délai expire pendant la lecture du JSON de `GET /api/vault/events`, le client réessaie avec le même curseur et le délai progressif habituel. Annuler l’abonnement arrête le polling. Contrat HTTP/IPC inchangé ; ce suivi est indépendant du `403` des préférences.

Tokens : `Authorization: Bearer <token>` exigé sur `/api/*` hors `/api/health` quand `LGO_SIDIAN_TOKEN` et/ou `LGO_SIDIAN_TOKENS` est défini. La seconde variable est une liste virgule de tokens **distincts à haute entropie** ; les deux variables forment une union. Seul leur SHA-256 est conservé dans `ServerState`, puis transmis aux handlers comme identité dans les extensions de requête. L'ancien token global demeure une identité **PARTAGÉE** et ne doit pas servir à plusieurs personnes. Côté web, le token est saisi dans **Paramètres → Connexion serveur** (champ masqué, `localStorage.serverToken`).

Préférences : seul le réglage de largeur desktop passe par ces contrats Tauri et HTTP. La largeur mobile reste dans `localStorage.sidebarWidthMobile`. Sur desktop, fichier fixe `preferences.json` dans `app.path().app_config_dir()` ; sur serveur, `<64hex>.json` dans `LGO_SIDIAN_CONFIG_DIR` (`/app/config` par défaut, volume nommé `lgo-sidian-config`), jamais dans le vault. Absence/corruption recharge le défaut ; les erreurs de lecture restent explicites. Sans identité configurée, `GET`/`PUT /api/preferences` répondent `403 identity_required` et le frontend utilise `localStorage.sidebarWidth`. Une erreur de lecture distante n'entraîne aucun PUT automatique. La migration vers des tokens individuels est **non destructive** : aucune copie/suppression/renommage automatique ; relever/ressaisir la largeur ou restaurer manuellement une sauvegarde, sans exposer de token.

Modules intégrés : aucun nouveau contrat Rust, Tauri ou HTTP. Les préférences des modules restent côté frontend ; Copier en HTML réutilise le contrat de rendu Markdown existant et l’API presse-papiers du navigateur.

Patch 0.7.1 : aucun changement de contrat. La révélation du fichier et le correctif Live Preview sont côté frontend ; l’aperçu Lecture conserve le rendu Comrak.

Recherche : `core/search.rs` partage normalisation Unicode, distance OSA bornée, candidats sur dictionnaire lexical, score multi-mots et extraits structurés. L’index SQLite FTS5 est dérivé et reconstruisable, réconcilié à l’ouverture, après CRUD et lors des modifications externes observées. Desktop : `app_data_dir()/search-indexes/<SHA-256 du vault>.sqlite3`. Serveur : `LGO_SIDIAN_INDEX_DIR` (`/app/index`, volume `lgo-sidian-index`), distinct de `/app/config` et refusé dans le vault/préférences. Les routes héritent du middleware Bearer. Il s’agit de recherche lexicale floue, **pas de RAG génératif**.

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
npm run test:rust
cargo test --locked --manifest-path src-tauri/Cargo.toml --no-default-features --features server --bin lgo-sidian-server
cargo check --manifest-path src-tauri/Cargo.toml --all-targets

# Build Windows NSIS local ; artefacts updater signés si la clé privée est fournie hors du dépôt
npm run tauri build

# TNR HTTP : démarrer la fixture et renseigner LGO_SIDIAN_TEST_URL,
# LGO_SIDIAN_TEST_TOKEN et LGO_SIDIAN_TEST_VAULT (voir DOCKER-LOCAL.md)
node --test tests/api.test.mjs

# Release desktop signée : synchroniser les 3 versions puis pousser un tag v*.
# .github/workflows/release.yml exécute la TNR et publie NSIS + .sig + latest.json.

# Rebuild & redémarrer le Docker local (port 3038) + vérification /api/health
.\rebuild_local_docker.ps1                # --no-cache
.\rebuild_local_docker.ps1 -UseCache
.\rebuild_local_docker.ps1 -FrontendOnly
```

## Current capabilities

- ✅ Agents Copilot (Orchestrator, Product Manager, Developer, QA, Deployment) + skills + `STACK.md` / `CONTEXT.md`
- ✅ Cœur Rust partagé : vault local, CRUD atomique/suppression Corbeille, rendu Markdown + wiki-links, préférences strictes et recherche
- ✅ Desktop Tauri v2 : ouverture d'un dossier local comme vault, 4 modes, barre de formatage, autocomplétion `[[`, sauvegarde auto, i18n FR/EN
- ✅ Explorateur du vault : arborescence à dossiers pliables, compteur Markdown FR/EN dans Fichiers, vue « Récents », états persistés et ouverture de note sans re-listing après sauvegarde
- ✅ **V7 locale** : onglets Aide (icône « ? » avant À propos) et Indexation, navigation Favoris/Tags, révélation dans Fichiers, entrées multi-tags persistantes et raccourcis globaux de création/import. Dashboard Navigator réouvre immédiatement son cache de session, avec actualisation en arrière-plan après invalidation ou 30 s ; mutations regroupées, purge aux changements de session et reconnexion Web resynchronisée. Bench Chromium synthétique validé, WebView2/Docker non mesurés. Voir [le plan V7](./PLAN/V7.md).
- ✅ **V8 locale** : onglets horizontaux en haut du panneau, commandes adaptées à chaque vue, tri inversable et filtre local effaçable, sans duplication de la barre globale. Voir [le plan V8](./PLAN/V8.md).
- ✅ **Galerie du coffre, lots 1 et 2 locaux** : onglet de travail accessible depuis la barre du haut, grille filtrable/triable, filtres dossier/format, tailles mémorisées, visionneuse et actions de fichier. Voir [le plan Galerie](./PLAN/gallery.md).
- ✅ **Améliorations locales** : logo commun Windows/web, modes d’édition et actions d’exploration regroupés avec icônes, lignes correspondantes surlignées dans Fichiers.
- ✅ **Indexation locale** : ouverture depuis Recherche sans reconstruction, liste des dix derniers fichiers indexés et progression visible de la reconstruction puis de l’extraction PDF/OCR (x / y). **Connexion serveur (web)** : réglage accessible sans coffre et aide en cas de refus, avec protection du brouillon.
- ✅ Split bar accessible : souris/tactile/clavier et reset ; largeur mobile en cache local séparé, préférence desktop par utilisateur/runtime (cache local, JSON Tauri ou fichier serveur par identité).
- ✅ Live Preview robuste sur les notes à frontmatter YAML / tableaux / blocs de code (widgets multi-lignes via StateField, aucun `RangeError`) ; cache HTTP nginx maîtrisé (`no-cache` sur index.html, assets immutables)
- ✅ Docker local **0.9.3** sur [localhost:3038](http://localhost:3038) : frontend et serveur reconstruits, santé `ok`, montages et volumes conservés.
- ✅ Dépôt GitHub public : https://github.com/lghio/lgo-sidian (`main` distant : 0.10.0, non publiée ; dernière release Windows : [`v0.9.1`](https://github.com/lghio/lgo-sidian/releases/tag/v0.9.1)).
- ✅ Recherche lexicale floue desktop/HTTP : panneau dédié `Ctrl/Cmd+Maj+F` (alias `Ctrl/Cmd+K`), FTS5 persistant hors vault, fautes/variantes et multi-mots classés, extraits sûrs FR/EN
- ✅ Recherche par extension, par nom et par texte des PDF (page par page, badge « Page N », aperçu ouvert à la page) et des images ; aperçu en lecture seule dans la zone des notes depuis l’explorateur ou la recherche. Index SQLite `user_version=5` : ordre d’indexation persisté et séparation texte natif/OCR introduite en v4, index OCR moins pondéré. OCR local optionnel : Windows.Media.Ocr si aucun dossier ONNX n’est configuré ; PP-OCRv5 derrière la feature opt-in `ocr-onnx`. Le smoke Windows x64 et le build/inférence Docker Linux isolé du 2027-01-01 ont réussi avec ONNX Runtime 1.22.0 sur fixtures synthétiques, mais cela ne valide ni la qualité OCR générale, ni WebView2, ni le smoke HTTP ONNX opt-in (ajouté, non exécuté sur moteur réel). Docker par défaut sans OCR ; activation ONNX uniquement sur fixture isolée, modèles/runtime hors Git/image et montés `ro`. Le texte natif PDF reste indexé sans modèle.
- ✅ V2 : backlinks, embeds de notes, watcher et rafraîchissement des vues, menu Windows natif FR/EN et palette `Ctrl/Cmd+P`.
- ✅ Diagrammes locaux : création, import, édition et export PNG/SVG des fichiers Excalidraw et draw.io ; miniatures en Grille pour les aperçus disponibles, icônes de type sinon.
- ✅ **Lot V6 suivant (non publié)** : zone de détail à droite (Plan + Rétroliens/Liens sortants/Mentions, blocs réordonnables/désactivables, vue latérale « Plan » retirée avec migration), dialogue Enregistrer / Ne pas enregistrer / Annuler à la fermeture d’un diagramme Excalidraw/draw.io modifié, « Supprimer la note (Corbeille) » déplacé dans Paramètres > Général, H1/H2/H3 directs + bande d’outils tableau, miniatures d’images dans le Dashboard (module `thumbnails.js` partagé avec la vue Diagrammes, aucun endpoint modifié), coloration Python corrigée (Live Preview, copie HTML, décorateurs/builtins, contrastes). TNR : `npm run test:js` **384 JS = 369 réussis + 15 ignorés** (HTTP sans fixture), **197 Rust lib + 1 ignoré**, binaire serveur **23/23**, `cargo check --all-targets` OK (avertissement `axum` préexistant). Détails : [PLAN/V6.md](./PLAN/V6.md).
- ✅ **Vue latérale « Diagrammes » (V6, adaptée en V8)** : galerie de miniatures / liste / arborescence de `.excalidraw`, `.drawio`, `.excalidraw.md`, `.drawio.svg|png` et des notes Mermaid ; puces de types, filtre, tri nom/date, renommage (liens et exports voisins suivis), corbeille, Explorateur (desktop), notes référentes, copie du lien et glisser vers l’éditeur. Création/import dans la barre globale ; diagrammes ouvrables depuis le Dashboard. WebView2 non vérifié.
- ✅ Boutons Excalidraw et draw.io : création et édition intégrées à la note en Édition et Live Preview. En Split, la création ou le clic sur le titre de l’aperçu ouvre le panneau Diagrammes ; en Lecture, seul le clic sur le titre permet de rouvrir le dessin.
- ✅ **Correctif web local, non déployé** : les rafraîchissements d’aperçu ne relancent plus en boucle la lecture d’un diagramme natif manquant. Le lien et le message d’erreur restent visibles. Edge sur fixture isolée : un seul GET en `404`, y compris après un événement watcher simulé. Cause de l’absence dans le vault d’origine non vérifiée.
- ✅ **Correctif web local, non déployé** : aperçu PNG et éditeur Excalidraw validés sous `Permissions-Policy: unload=()` ; les mises à jour du vault reprennent après un échec temporaire du polling. TNR PASS sur fixture Chromium isolée (`excalidraw-web-startup.py`), y compris `403 identity_required` attendu et largeur locale conservée. Cause du retry sur l’instance Docker/Tailscale réelle non vérifiée.
- ✅ **Sélecteur de destination V6 (non publié)** : **Faire une copie** et **Déplacer vers…** recherchent un dossier existant ou proposent de créer un chemin imbriqué. Le dossier créé est sélectionné ; une seconde validation lance la copie ou le déplacement sans écrasement.
- ✅ **Déplacement d’image (non publié)** : clic droit → **Déplacer vers…** utilise le même sélecteur. Les références Markdown suivent en arrière-plan ; les PDF ne sont pas concernés.
- ✅ **Correctifs frontend locaux V7** : icônes par défaut des dossiers ouverts/fermés et des fichiers dans Fichiers, chevrons et icônes personnalisées préservés ; réponses de recherche ignorées après fermeture du dialogue.
- ✅ **Suppression contextuelle V6 (non publiée)** : clic droit, **⋮** ou `Maj+F10` sur une note → **Supprimer la note…**. La confirmation affiche son chemin relatif ; seule cette note est envoyée à la Corbeille. Edge sur fixture HTTP isolée (`delete_note_context`) : annulation sans suppression et confirmation sur deux notes homonymes, l’autre onglet restant actif. WebView2 non vérifié.
- ✅ Menu contextuel de l’explorateur : **Faire une copie** (note), **Afficher dans l’Explorateur** (desktop seul, `reveal_note_cmd`), **Renommer** un dossier (`rename_folder_cmd`) ou une image/PDF (`rename_attachment_cmd`, extension conservée) avec `F2` ; liens toujours mis à jour (`rewrite_links` / `rewrite_file_links`), onglets, historique, récents, favoris et dossiers ouverts suivis.
- ✅ Coloration syntaxique Python/PowerShell (`codeHighlight.js` : `codeLanguages` CM6 chargés à la demande, `highlightCodeBlocks` en Lecture/Live Preview, couleurs `--syntax-*` par thème).
- ✅ Nouvelle note : dossier présélectionné = dossier de la note ouverte (racine depuis le Navigator ou sans note) ; **Nouvelle note** dans le menu contextuel d’un dossier physique présélectionne ce dossier.
- ✅ Watcher : le parcours du vault (rescan périodique) se fait hors du verrou d’index ; un fichier absent du parcours mais présent sur disque au moment d’appliquer n’est pas retiré. Les erreurs `note_disappeared`/`note_changed` conservent leur code dans le diagnostic, avec test de course sans avancement du snapshot et sans changement de retry. Les créations, modifications et suppressions de diagrammes sont remontées pour la vue V6. Poll Docker par défaut : 10 s.
- ✅ V3 dans la release Windows 0.6.0 (TNR PASS 2026-12-28) : backlinks des liens Markdown et de référence ; 4ᵉ vue **Tags** (arbre persistant `tag-tree.json`, `GET /api/tags`, `GET`/`PUT /api/tag-tree`) ; raccourcis affichés dans la palette et recherche du vault `Ctrl/Cmd+Maj+F`. WebView2 natif non vérifié.
- ✅ Desktop **v0.6.5 publié** : setup NSIS x64, `.sig` et `latest.json` disponibles. Installation WebView2 et cycle de mise à jour réel à tester.
- ✅ CSP configurée desktop (`tauri.conf.json`, `script-src 'self' 'unsafe-inline'` pour l'IPC Tauri) et web (`nginx.conf`, `script-src 'self'` strict) : `default-src 'self'`, `style-src 'self' 'unsafe-inline'` (CodeMirror), headers `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` ; vérifiée sur Docker (`/`, `/assets/*`, `/api/*`)
- ✅ Binaires desktop/serveur séparés par features Cargo (`desktop` défaut / `server`) : plus de risque d'embarquer le mauvais binaire dans le NSIS
- ✅ Toolbar 3 vues + Bookmarks : icônes SVG avec tooltips i18n FR/EN dans la sidebar, favori au survol des notes, persistance `<vault>/.lgo-sidian/bookmarks.json` partagée desktop/HTTP (`GET /api/bookmarks`, `POST /api/bookmarks/toggle`), cleanup à la suppression ; 6 tests Rust + 4 tests JS + 2 tests HTTP validés sur fixture isolée (73/73 JS, 33/33 Rust lib, 6/6 serveur)
- ✅ Badge de version dans la barre supérieure : `applyAppVersion` (`utils.js`) affiche `vX.Y.Z` à partir de `getAppInfo()` (Tauri `get_app_info` / `GET /api/info`), `textContent` uniquement, échec non bloquant (badge masqué sans serveur ni token côté web) ; puces et numéros de liste stylisés en Live Preview (widgets `lp-bullet`/`lp-list-num`, régression testée)
- ✅ Requêtes de tâches ` ```tasks ` compatibles Obsidian Tasks (lecture seule V1) : portage Rust ciblé `core/tasks/` avec cache dérivé invalidé au changement de vault et mis à jour au CRUD, filtres/tri/groupement/limites/explain fidèles à la sémantique Tasks (registre par défaut, urgence, ordres par défaut, `group by path` sans `.md`, dates invalides d'abord), booléens `AND`/`OR`/`NOT`/`XOR`, erreurs avec ligne ; frontend `tasks.js` (DOM `textContent` uniquement, clic → note/ligne, états i18n FR/EN, total « X sur Y ») ; TNR 93 Rust lib + 7/7 serveur + 85 JS (dont 13 dédiés tasks/transport) + TNR HTTP étendue ; attribution MIT dans `THIRD_PARTY_NOTICES.md`
- ✅ Publié en 0.6.4/0.6.5 : notes Obsidian `*.sidecar.md` masquées des listes (explorateur, Récents, favoris, compteur, `Ctrl+P`, autocomplétion `[[`) avec option « Afficher les fichiers sidecar » (`localStorage.showSidecarFiles`, défaut désactivé ; recherche plein texte, résolution des liens, backlinks, tags et tâches inchangés) ; blocs ` ```img-gallery ` (plugin lucaorio/obsidian-image-gallery : `path`, `type`, `gutter`, `radius`, `sortby`, `sort`, `height`, `columns`, `mobile` via media query 700 px ; TIFF non pris en charge) en aperçu et Live Preview hors curseur, visionneuse `<dialog>` ; `path` résout `<% tp.file.folder(true) %>` (dossier de la note) et `<% tp.file.folder() %>` (nom du dossier) laissés par Templater (0.6.5) ; dialogue Paramètres (Général / Nouveautés / À propos, version et date de build injectées par Vite `define`).
- ✅ **Depuis la 0.7.0** : tableaux avancés en Édition, Live Preview et Split, via barre d’outils et palette : insertion, navigation au clavier ou au toucher, formatage, opérations de lignes/colonnes, alignement, tri et CSV ; pas de grille ni de formules. **Copier en HTML** dans la palette `Ctrl/Cmd+P` copie la sélection mise en forme. **Paramètres → Modules intégrés** active ou désactive ces deux fonctions, les galeries, les requêtes Tasks et l’édition de diagrammes.
- ✅ **0.7.1 locale** : fichier sélectionné révélé dans l’explorateur ; les cellules excédentaires sont ignorées au rendu Live Preview comme en Lecture, sans autoriser la réécriture de ces lignes.
- ✅ **0.7.5 sur `main`, rebuild Docker local** : [V4](./PLAN/v4.md) livrée avec onglets et menus `⋮`, Dashboard Navigator, rendu des notes Excalidraw, création de notes et sous-dossiers, liens externes, correcteur bilingue et vue Tags optimisée.
- ✅ **Non publié (local)** : bouton Dashboard Navigator dans la barre du haut avant **Rechercher** ; le navigateur s’ouvre dans un onglet unique. Frontend seul, sans changement IPC/HTTP ni Rust. TNR PASS (`npm test` : 226 JS, 144 Rust lib) ; WebView2 et Docker non vérifiés.
- ✅ **V5 publiée en [`v0.7.8`](https://github.com/lghio/lgo-sidian/releases/tag/v0.7.8)** (NSIS x64 signé, `.sig`, `latest.json` ; Docker local reconstruit) : liens réécrits en arrière-plan, copie du chemin, thèmes Dracula/Alucard, nommage des images collées, barre de formatage Lucide, apparence des fichiers (règles nom/chemin/extension/tag/propriété), notes `.excalidraw.md` en onglet plein avec images embarquées dans les aperçus, `.svg` en pièce jointe. Mise à jour automatique depuis 0.7.6 non vérifiée sur une vraie installation.
- ✅ **Suite V4 non publiée (local, Docker reconstruit 2026-12-31)** : Dashboard dans son propre onglet, historique Précédent/Suivant par onglet, en-tête avec chemin cliquable et renommage, renommage dans l’arborescence (`F2`) avec mise à jour des liens, 8 thèmes dont sombre et GitHub, suggestions d’orthographe, diagrammes en grand/plein écran, Plan, compteur de mots, liens sortants et mentions non liées, coller/déposer une image, rendu des images `![[…]]`, éditeur de propriétés, Mermaid et maths ; liens entrants rafraîchis sous Docker ; menus contextuels (déplacer, copier, afficher dans l’Explorateur, nouvelle note dans un dossier, renommer dossier/pièce jointe) et coloration Python/PowerShell. TNR PASS : 304 JS (291 pass, 13 ignorés), 166 Rust lib (1 ignoré), 18 serveur, `v4-browser.py` 20/20. WebView2 non vérifié.

## Next steps

1. Configurer `LGO_SIDIAN_HOST_VAULT` et des tokens individuels à haute entropie pour l'accès distant.
2. Valider dans le navigateur et WebView2 : recherche `Ctrl/Cmd+Maj+F` (alias `Ctrl/Cmd+K`), pertinence/surlignage, ouverture des notes et persistance de la largeur desktop au changement de token.
3. Tester l'UI depuis Android (`http://192.168.1.14:3038` en Wi-Fi ou `http://100.94.5.19:3038` via Tailscale) et ajuster l'ergonomie tactile.
4. `tasks` V1.1 (cf. `PLAN/tasks.md`) : widget Live Preview pour les blocs `tasks` hors curseur, cocher/décocher depuis les résultats avec gestion de conflit, plages de dates et dates naturelles, statuts personnalisés, `status.name`, placeholders `{{query.file.*}}`.
5. Valider le déplacement, les diagrammes et l'aperçu PDF/images dans WebView2 sur un profil Windows isolé. Extension de la recherche à d'autres formats (`PLAN/search.md`) hors périmètre.
6. Installer le [setup signé v0.6.5](https://github.com/lghio/lgo-sidian/releases/tag/v0.6.5), valider WebView2 (galerie, lien GitHub via opener, Paramètres) et tester la mise à jour 0.6.4 → 0.6.5 (URL `api.github.com` dans `latest.json`) sur un profil Windows isolé.
7. V3 : valider sous WebView2 (vue Tags, raccourcis, `AltGr` sur clavier physique), vérifier `Cmd` sur macOS et la conservation du brouillon pendant le rafraîchissement de la vue Tags, puis rejouer `drawio-browser.py` / `excalidraw-browser.py`. Évaluer un index des backlinks pour les grands vaults.
8. Lot des modules intégrés : vérifier les tableaux, les bascules et la copie HTML sous WebView2 sur un profil isolé, puis tester le collage formaté dans une application tierce. Publication séparée après approbation.
9. [V4](./PLAN/v4.md) : vérifier le menu `⋮` sur Firefox Android réel, les onglets et aperçus sous WebView2, et `Cmd+clic` sur macOS. Vérifier aussi Mermaid/KaTeX, le collage d’images et les thèmes sous WebView2.
10. Confirmer le cas de tableau signalé à partir d’un extrait Markdown anonymisé ; la validation 0.7.1 couvre les cellules excédentaires sur fixture isolée, pas la note d’origine.
11. [V5](./PLAN/V5.md) : valider sous WebView2 la vue dessin `.excalidraw.md` (liens, dépôts, export), l’apparence des fichiers et la barre de formatage ; décider d’indexer les SVG exportés comme pièces jointes et d’afficher les images embarquées dans l’aperçu des embeds de dessin.
12. [V6](./PLAN/V6.md) (0.9.0 locale, non commitée) : vérifier à l’écran la vue Diagrammes à 150 px et l’application desktop sous WebView2, dont la suppression contextuelle. Rejouer les suites complètes `drawio-browser.py`, `modules-browser.py`, `v4-browser.py`. Transmettre `expectedRoot` à la suppression web d’une note (écart préexistant) ; confirmer si une vraie purge « Vider la corbeille » est souhaitée. Publication après approbation.
13. Lot B OCR ([PLAN/ocr.md](./PLAN/ocr.md)) : smoke Windows x64 et build/inférence Docker Linux/server isolé du 2027-01-01 réussis avec ONNX Runtime 1.22.0 sur fixtures synthétiques. Conserver l’opt-in et l’isolation, exécuter explicitement le smoke HTTP ONNX opt-in sur moteur réel, valider WebView2, ajouter des fixtures représentatives et évaluer la qualité OCR générale avant de marquer le lot terminé ; ces validations ciblées ne généralisent pas le build/inférence isolés à tous les environnements Linux/Docker.
14. [V7](./PLAN/V7.md) : faire valider l’accélération du catalogue de la vue Diagrammes. Aide/Indexation, Favoris/Tags, icônes de dossiers et déplacement d’image ont été testés sur fixtures navigateur en 0.9.3 ; WebView2 reste à vérifier.
15. [V8](./PLAN/V8.md) : panneau gauche implémenté et testé sur fixtures Edge. Vérifier sur WebView2 et Android physique avant de conclure sur ces plateformes.
16. [Galerie](./PLAN/gallery.md) : lots 1 et 2 implémentés localement ; valider sur WebView2 natif.
