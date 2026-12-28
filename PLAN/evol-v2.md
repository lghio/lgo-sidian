# Plan V2 — État au 28 décembre 2026

Le périmètre fonctionnel retenu est implémenté. Restent la validation Windows native et, après accord, la publication des changements locaux. Voir le [contexte technique](../CONTEXT.md) et le [journal des changements](../CHANGELOG.md).

## Fait

| Lot | État livré |
| --- | --- |
| 1. Liens entrants | Le panneau affiche les notes sources et les lignes cliquables, ou un état vide. Contrat Tauri et HTTP partagé. |
| 2. Surveillance du vault | `notify` détecte les changements externes des notes Markdown visibles. Les index sont réconciliés avant notification ; l’interface se rafraîchit sans écraser un brouillon local. Événement Tauri et long-poll HTTP. |
| 3. Menu Windows | Menu natif FR/EN synchronisé avec les modes. Quitter exige une sauvegarde réussie si la note est modifiée. Le menu Web est inchangé. |
| 4. Palette | `Ctrl/Cmd+P` recherche les notes et les commandes, avec navigation clavier et sélection au clic. |
| 5. Diagrammes | Création, import, édition et export PNG/SVG des fichiers locaux Excalidraw et draw.io. Les boutons FR/EN de la barre de formatage insèrent un embed au curseur sans supprimer le texte. Éditeur intégré en Édition et Live Preview, panneau Diagrammes en Split. En Lecture, le titre de l’aperçu rouvre le dessin ; la création est désactivée. |
| 6. Embeds de notes | `![[Note\|Alias]]` seul sur une ligne transclut le corps en Live Preview hors curseur, Split et Lecture, sans frontmatter ni HTML brut. Le titre ouvre la note source. |
| 8. Test de conflit | `create_save_read_and_conflict` attend une empreinte `modified_at` distincte avec une boucle bornée à 2 s (`e9369b2`). |

### Validation et déploiement

- **TNR des boutons diagrammes :** build Vite, 133 tests JS et 115 tests Rust réussis. Les 10 tests HTTP ignorés par `npm test` sans fixture ont réussi séparément. Chromium a validé sur un vault isolé la création, la sauvegarde et la réouverture des deux formats après rechargement.
- **Docker local :** les deux boutons sont déployés sur [localhost:3038](http://localhost:3038). Frontend HTTP 200 et API opérationnelle ; serveur et volumes inchangés.
- **Publication :** `main` est en 0.5.0 ; dernière release Windows : `v0.4.2`. Les nouveaux boutons restent des changements locaux, sans commit ni release.

## Reste à faire

- [ ] Valider sous Tauri/WebView2 sur un profil et un vault isolés : menu Windows FR/EN, changement de mode, Quitter après sauvegarde ou conflit, surveillance d’une modification externe avec un brouillon, liens entrants, palette et embeds.
- [ ] Valider les deux boutons et les éditeurs intégrés sous WebView2 : création au curseur, sauvegarde, réouverture après rechargement et export PNG/SVG.
- [ ] Valider le déplacement de note dans WebView2, par le raccourci et par le bouton. Le parcours Web a déjà été vérifié sur fixture isolée.
- [ ] Après accord explicite, décider de la version et publier les changements. Valider l’installation NSIS et le cycle de mise à jour automatique sur un profil isolé ; tag et artefacts soumis à confirmation séparée.

## Hors périmètre retenu

- Collaboration, partage et synchronisation des diagrammes par URL : remplacés par des fichiers et éditeurs locaux. Aucun service externe ni route dédiée d’import/export.
- Transclusion de notes en milieu de ligne : le Markdown source reste visible. Les évolutions Tasks et de recherche ont leurs propres plans : [Tasks](tasks.md) et [recherche](search.md).

<details>
<summary>Plan initial — historique, non contractuel</summary>

Les propositions ci-dessous sont conservées pour référence. En cas d’écart, l’état et la liste ci-dessus font foi.

## Sommaire

1. [Backlinks](#1-backlinks)
2. [Vault watcher](#2-vault-watcher)
3. [Menu natif (desktop uniquement)](#3-menu-natif-desktop-uniquement)
4. [Quick switcher (Ctrl+P) et palette de commandes](#4-quick-switcher-ctrlp-et-palette-de-commandes)
5. [Intégrations Excalidraw / draw.io](#5-intégrations-excalidraw--draw.io)
6. [Embeds `![[...]]`](#6-embeds---)
8. Statut de l'item 8

## 1. Backlinks

### 1.1 Objectif

Faire afficher, pour une note donnée, les notes qui la contiennent via des liens `[[...]]` (et `![[...]]`), en cliquant sur un backlink on saute à la ligne source.

### 1.2 Périmètre validé

- Seuls les liens Markdown de type `[[cible]]`, `[[cible|alias]]`, `[[chemin/vers/cible]]` et `![[cible]]` comptent (mêmes règles que le parsing des wikilinks Live Preview : `src/js/livePreview.js`, regex `INLINE`).
- Un backlink est (note_source, ligne_source) : on affiche la source et le numéro de ligne ; le clic ouvre la note source et sélectionne la ligne (via `selectNote`/`moveToLine` existants).
- La note cible est résolue comme Obsidian : `[[Note]]`, `[[Note#heading]]` (heading ignoré pour la recherche de backlinks), `[[dossier/Note]]`.
- La V1 est **lecture seule** : pas de modification depuis le panneau.

### 1.3 Design

- Nouveau module Rust `src-tauri/src/core/links.rs` (module partagé, testable seul) :
  - `extract_links(doc: &str) -> Vec<Link>` où `Link { target, line }` (cible normalisée + numéro de ligne) ;
  - `backlinks(root: &Path, target: &str) -> Result<Vec<Backlink>, String>` où `Backlink { source, line, alias? }` ;
  - réutilise `resolve_note_path` pour la résolution des chemins.
- Commande Tauri + route HTTP : `get_backlinks_cmd` / `GET /api/links/backlinks?target=...` (enveloppe identique au reste du projet : succès/erreur avec `code` et `line` où pertinent).
- Frontend :
  - panneau « Liens entrants » (nouveau panneau droit ou section du preview) affiché pour la note courante ou pour le note sous le curseur ;
  - clic → `selectNote` + `moveToLine`.
- i18n FR/EN pour les libellés.

### 1.4 Phases

1. Cœur Rust `core/links.rs` (extraction + backlinks) avec tests unitaires (note simple, note imbriquée, alias, heading, embed).
2. Exposition commandes Tauri + routes HTTP + tests (contract tests simulant le frontend, comme `tests/api.test.mjs`).
3. Frontend : panneau backlinks, clic → saut, i18n.
4. Test TNR complet.

### 1.5 Tests

- Rust : extraction de liens (simple, alias, chemin relatif, embed), backlinks (2 notes, sous-liens imbriqués), cibles inexistantes.
- JS : helper `extractLinks`/`backlinks` sur fixture `tests/fixtures/live-preview.md` (ajouter des liens dans la fixture).
- HTTP : requête backlink, cible introuvable → erreur explicite.

## 2. Vault watcher

### 2.1 Objectif

Détecter les changements externes du vault (fichiers créés/modifiés/supprimés hors processus) et rafraîchir l'Explorateur, les « Fichiers récents » et les index Tasks sans rechargement complet.

### 2.2 Périmètre validé

- Événement « note modifiée/créée/supprimée » émis par le backend (desktop : événement Tauri ; web : polling ou long-poll HTTP).
- Conséquences côté frontend : re-liste du vault (ou patch local), mise à jour des métadonnées (modifiedAt), invalidation du cache Tasks/index si besoin.
- Ne jamais bloquer l'UI : les événements sont asynchrones.

### 2.3 Design

- Dépendance Rust : `notify` (déjà utilisé par les outils de vault) dans le shell desktop et le serveur HTTP (features séparées comme les autres deps).
- Événement typé `{ kind: 'create' | 'update' | 'delete', path }` dans une enveloppe `vault://event`.
- Desktop : écoute via `tauri::Emitter` ; web : le serveur expose `GET /api/vault/events` (long-poll, timeout ~1 s) ou le frontend re-liste au survol (fallback minimal documenté).
- Le frontend s'abonne au transport existant (`transport.js`) et rafraîchit le state vault via les commandes existantes (`install_task_index_if_root`, rebuild index).

### 2.4 Phases

1. Dépendance `notify` + émission d'événements dans le shell (desktop) et le serveur (HTTP).
2. Abonnement frontend (transport dual) + rafraîchissement du vault (Explorateur, récents, index).
3. Tests : serveur HTTP avec un fichier modifié pendant l'exécution (test long-poll), desktop non testable hors contexte (validation manuelle ou feature-gated).

### 2.5 Tests

- HTTP : modification d'un fichier du vault → événement reçu → état rafraîchi (test avec timeout court).
- Rust : décodage des événements `notify`.

## 3. Menu natif (desktop uniquement)

### 3.1 Objectif

Remplacer/augmenter le menu DOM par un menu natif Windows (via Tauri) : nouveau, ouvrir un dossier, bascules de mode (édition/live/split/vue), préférences, quitter.

### 3.2 Périmètre validé

- Desktop uniquement : le menu natif n'existe pas dans la version web (Docker/nginx). En web, le menu DOM actuel reste.
- Les actions du menu délèguent aux commandes existantes (mode switching via `setMode`, préférences via le dialog existant, quit via `app.exit()`).
- Le menu est configurable dans `tauri.conf.json` / code Rust (`tauri::menu`).

### 3.3 Design

- Crate `tauri` menu API (déjà dans les deps Tauri v2) : créer le menu avec `Menu::default()` puis `set_menu`.
- Items : Nouveau note, Ouvrir un dossier, Mode Édition / Mode Live / Mode Split / Mode Vue (checkmarks selon l'état), Préférences, Quitter.
- Frontend non touché (le menu natif s'interface directement avec les mêmes commandes JS).

### 3.4 Phases

1. Création du menu natif dans `src-tauri/src/lib.rs` (feature desktop).
2. Validation manuelle sur Windows (les tests CI ne couvrent pas le menu natif).

### 3.5 Tests

- Aucun test automatisable (desktop-only) ; revue manuelle documentée.

## 4. Quick switcher (Ctrl+P) et palette de commandes

### 4.1 Objectif

Une barre de recherche globale (raccourci `Ctrl+P` / `Cmd+P`) qui recherche les notes du vault et les commandes de l'application, avec navigation au clavier et sélection au clic.

### 4.2 Périmètre validé

- Notes : fuzzy match sur le titre/fichier (comme la recherche existante).
- Commandes : actions déjà exposées (mode édition/live/split/vue, toggle Live Preview, bascule panneau, etc.).
- Le switcher ne s'ouvre que sur manche `Ctrl+P` (mode live, le curseur doit pouvoir y taper quand on est dans une note) ; il ne bloque pas l'édition (comportement Obsidian).

### 4.3 Design

- Nouveau module frontend `src/js/quickSwitcher.js` : état ouvert/fermé, liste filtrée, gestion clavier (flèches, Entrée, Échap).
- Les commandes sont définies côté frontend (mémoire des actions de l'app), les notes via l'appel transport existant (`list_notes_cmd` / `GET /api/notes`).
- i18n FR/EN pour les libellés (« Rechercher une note ou une commande… »).

### 4.4 Phases

1. `src/js/quickSwitcher.js` + ouverture/fermeture sur `Ctrl+P` dans `main.js`.
2. Rendu dans `index.html` (dialog existant réutilisé) avec liste notes + commandes.
3. Tests JS (ouverture, filtrage, sélection de note, exécution de commande).

### 4.5 Tests

- JS : ouverture/fermeture, filtrage notes/commandes, sélection → ouverture de note ou exécution de commande.


## 5. [Intégrations Excalidraw / draw.io]

### 5.1 Objectif

Permettre à LGO Sidian d’intégrer des diagrammes collaboratifs via **Excalidraw** et **draw.io** (diagrammes) dans le vault : création, partage, export PNG/SVG, lien vers le diagramme, et intégration avec les notes (lien `[[diagram]]`).

### 5.2 Périmètre validé

- Excalidraw : import de fichiers `.drawio`/`.excalidraw`, rendu interactif, bouton « Importer Excalidraw », sauvegarde/export PNG/SVG, lien `[[diagram]]` vers le fichier.
- draw.io (diagrams.net) : import de fichiers `.drawio`, synchronisation via URL, lien `[[diagram]]`.
- Les deux formats sont supportés dans le même module Rust `core/diagrams.rs` (partagé) avec des features exclusives pour Tauri vs HTTP.
- Le frontend gère les imports via les APIs publiques (Excalidraw SDK, draw.io Web Service) et stocke les URLs dans le vault.
- CSP : `'self'` pour scripts inline (Tauri) ; draw.io utilise HTTPS.

### 5.3 Design

- Module Rust `core/diagrams.rs` :  
  - `import_excalidraw(path) -> Result<Diagram, Error>` (parse `.drawio`/`.excalidraw`),  
  - `import_drawio(path) -> Result<Diagram, Error>`,  
  - `export_png_svg(diagram) -> (png_bytes, svg_string)`,  
  - `save_to_vault(diagram, rel_path)`.  
- Frontend widget `DiagramWidget` (StateField multi‑lignes) : rend le diagramme (canvas SVG/PNG) et un lien `[[diagram]]` ; clic → importer dans le vault ou exporter.  
- Intégration avec Live Preview : le bloc actif peut contenir un diagramme ; le plugin `livePreviewPlugin.build(view)` traite les blocs ````markdown\n~~~ ...~~~ `` (cf. `TableWidget`, `CodeBlockWidget`) ; ajouter un cas pour `~~~` contenant `diagram` tag.  
- i18n FR/EN pour les libellés.

### 5.4 Phases

1. Research Excalidraw API docs (SDK, import, export, drawing primitives) and draw.io Web Service specs.  
2. Implement `core/diagrams.rs` with both parsers and export helpers; unit tests (simple diagram, nested nodes, link between diagrams, missing file error).  
3. Add widgets `DiagramWidget` in `livePreviewPlugin.build(view)` and in the main render loop.  
4. Frontend : dialog/panel for diagram import, i18n, CSP safe.  
5. Contract tests (HTTP `/api/diagrams/import`, `/api/diagrams/export`) + TNR.

### 5.5 Tests

- Rust : import Excalidraw, draw.io, parse/export, cible inexistante.  
- JS : widget `DiagramWidget` présent, pas de franchissement de saut de ligne par le plugin.

## 6. Embeds `![[...]]`

### 6.1 Objectif

Afficher le contenu d'une note en embed quand une ligne contient `![[Note]]` (seul ou avec alias), dans le Live Preview et le rendu de note (modes lecture/split).

### 6.2 Périmètre validé

- Seuls les embeds **seuls sur une ligne** sont rendus comme blocs (comme les tableaux/blocs de code) ; les embeds en ligne restent du texte brut (V1).
- Le contenu de l'embed est celui de la note résolue (titre + corps, sans frontmatter).
- Cliquer sur l'embed ouvre la note source (saut ligne 0 ou titre).

### 6.3 Design

- Le module Rust `core/links.rs` (extraction) est réutilisé pour résoudre la cible ; nouveau helper `read_embed(root, target) -> Result<String, String>`.
- Le Live Preview gère les embeds comme blocs multi-lignes via le StateField existant (widgets multi-lignes obligatoires pour les sauts de ligne, cf. le correctif du 25/12).
- Rendu : widget `EmbedWidget` (titre + contenu en `pre`/`code` ou rendu Markdown simple), clic → ouverture de la note.
- Le rendu Markdown complet (modes lecture) passe par le renderer Rust existant (comrak) : ajouter la résolution d'embeds dans le pipeline de rendu si le mode lecture les montre.

### 6.4 Phases

1. Cœur Rust : extraction + `read_embed`.
2. Live Preview : widget d'embed via StateField + saut d'enveloppe.
3. Rendu complet (mode lecture/split) via le pipeline comrak.
4. Tests (embed simple, embed imbriquée, embed inexistant → message d'erreur, embed avec frontmatter exclu).

### 6.5 Tests

- Rust : extraction d'embed, lecture d'embed, cible introuvable.
- JS : widget `EmbedWidget` présent dans les décors, pas de franchissement de saut de ligne par le plugin.

## 8. Statut

Implémenté le 27/12/2026 : `create_save_read_and_conflict` devient insensible à la précision milliseconde de `modified_at` (boucle bornée + `assert_ne!`) — commit `e9369b2`.

## Contraintes transversales

- Pas de JavaScript arbitraire (sécurité, comme pour Tasks) ; le parsing des liens est régexa simple et documenté.
- Toutes les nouvelles commandes passent par le dual IPC/HTTP (même enveloppe, mêmes contrats de test).
- i18n FR/EN obligatoire pour tout libellé nouveau.
- TNR complet (`npm test`) avant toute fusion ; publication par le workflow release tag `v*` (workflow `release.yml`).

</details>
