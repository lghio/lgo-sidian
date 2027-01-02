# Gallery — vue Images du coffre

## Objectif

Un bouton **Gallery**, à côté de **Dashboard Navigator** dans les actions globales, ouvre un onglet de travail unique. La grille utilise la largeur de la zone de travail. Aucun onglet Images dans le panneau gauche ; aucun lien avec le module Markdown `img-gallery`.

## Lot 2 — Affiner et gérer — implémenté localement

- Filtres combinables par dossier avec ses sous-dossiers et par format ; regrouper JPG et JPEG.
- Trois tailles de vignettes ; mémoriser la taille et le tri localement.
- Zoom 100 % dans la lightbox.
- Actions **Révéler dans Fichiers**, **Copier le chemin relatif** et **Déplacer vers…** en réutilisant les commandes existantes ; pas de suppression rapide.

Filtres dossier/format combinables ; choisir un dossier inclut tous ses descendants, JPG et JPEG partagent un filtre. Les tailles Petite/Moyenne/Grande et le tri sont mémorisés dans le stockage local du navigateur/runtime. La visionneuse bascule entre ajustement et dimensions natives (100 %). Ses commandes appellent les opérations déjà utilisées par Fichiers : révélation dans l’arborescence, copie du chemin relatif et sélecteur/déplacement d’image. Aucun nouveau contrat IPC/API et aucune action de suppression.

Validation lot 2 initiale : `node --test tests/vaultGallery.test.mjs tests/gallery.test.mjs` (9/9), `npm run test:js` (407 réussis, 17 HTTP ignorés hors fixture) et `npm run build` (PASS). Après l’ajout du cache partagé : `node --test tests/thumbnails.test.mjs tests/vaultGallery.test.mjs tests/gallery.test.mjs` (15/15), `python -X utf8 tests/gallery-browser.py` (7/7 scénarios Edge sur données et HTTP synthétiques) et TNR `npm test` (build PASS, 417 JS réussis/17 tests HTTP ignorés hors fixture, Rust library 216 réussis/1 ignoré), serveur Rust 27/27 et `cargo check --all-targets` PASS. Les scénarios couvrent le retour sans seconde lecture, la modification de métadonnées, le déplacement, le renommage, la suppression, la conservation du cache inchangé, la transition de coffre et l’arrivée tardive d’une réponse catalogue de l’ancien coffre. L’assertion de chargement attend que la requête catalogue soit effectivement bloquée avant de vérifier l’état. WebView2 natif et Docker ne sont pas rejoués pour ce lot.

## Déjà implémenté

### Lot 1 — Parcourir et agrandir

- Le bouton global **Galerie / Gallery** ouvre un onglet unique. La première approche dans le panneau gauche a été retirée.
- Grille responsive avec nom et dossier. Miniatures chargées à l’approche de la zone visible, via le catalogue existant : PNG, JPG/JPEG, GIF, WebP, BMP et SVG, exports `.drawio.png`/`.drawio.svg` inclus ; PDF, notes et sources de diagrammes exclus.
- Retour rapide dans l’onglet : la grille, sa position de défilement et le cache blob borné partagé avec Dashboard/Diagrammes sont conservés. Le catalogue est relu en arrière-plan ; seules les entrées ajoutées, retirées ou modifiées (`modifiedAt`/`sizeBytes`) invalident leurs miniatures. Les URL restent valides tant qu’un hôte les affiche, les changements de coffre vident entièrement cet état et les résultats asynchrones périmés sont ignorés.
- Recherche par nom ou chemin, tri par nom ou date de modification dans les deux sens (plus récent d’abord), compteur filtré et états sans coffre, chargement, vide, sans résultat et erreur.
- Lightbox avec original à la demande ; les boutons et les flèches parcourent les résultats filtrés. `Échap` rend le focus à la vignette sans faire défiler la grille.
- Validation : `npm run build` réussi ; `npm run test:js` : 402 réussis, 17 tests HTTP ignorés hors fixture. [Scénarios Galerie](../tests/gallery-browser.py) sur Edge isolé : 3/3. Indépendance de `img-gallery` vérifiée sur fixture HTTP authentifiée. WebView2 natif non rejoué.

## Hors V1

Vue Liste avec dimensions et poids, filtre d’orientation, recherche dans le texte OCR, sélection multiple.
