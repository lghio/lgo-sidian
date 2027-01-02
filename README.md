# LGO Sidian

Éditeur de notes **Markdown local-first** (Tauri v2 + Rust) conçu pour remplacer Obsidian : vos notes restent de simples fichiers `.md` dans un dossier que vous choisissez, sans format propriétaire ni cloud obligatoire.

Le même cœur Rust et le même frontend sont exposés de deux façons :
- **Application desktop Windows** (Tauri v2 / WebView2) : ouverture d'un dossier local comme vault.
- **Serveur HTTP `axum` + Docker local** : édition du vault depuis un navigateur (PC, Android, Tailscale, reverse proxy nginx/Cloudflare) **sans Syncthing** ni copie des fichiers.

## Fonctionnalités V1

- **4 modes d'édition** : `Édition` (`Ctrl+1`, Markdown brut), `Édition en direct` (`Ctrl+2`, Live Preview façon VS Code/Obsidian : le bloc sous le curseur affiche le code source, le reste est rendu), `Édition + aperçu` (`Ctrl+3`, split avec synchronisation scroll/sélection), `Lecture` (`Ctrl+4`).
- **Édition confortable** : CodeMirror 6, barre de formatage, `Ctrl+B` / `Ctrl+I` / `Ctrl+`` / `Ctrl+Maj+X`, continuation automatique des listes, `Ctrl+F`, cases à cocher cliquables, tableaux et blocs de code rendus.
- **Déplacer ou copier une note** : choisissez **Déplacer vers…** ou **Faire une copie** dans le menu contextuel (clic droit ou **⋮**) d’une note dans **Fichiers**. `Ctrl+Maj+M` ouvre aussi le déplacement de la note active. Le sélecteur affiche la racine `/` et les dossiers physiques, même vides. Saisissez une partie du chemin, sans distinction de casse ou d’accents, puis sélectionnez un dossier au clic, au toucher ou avec les flèches. Le dossier source est présélectionné pour la copie et exclu pour le déplacement. Validez avec `Entrée` ou le bouton de l’action. Aucun fichier n’est écrasé ; la copie conserve le suffixe ` 1` et prend un nom disponible en cas de doublon.
- **Créer une destination** : saisissez un nouveau chemin relatif, par exemple `Projets/Archives`, puis utilisez **Créer le dossier** ou `Maj+Entrée`. Le sélecteur crée les dossiers manquants et sélectionne le dossier final ; validez séparément pour copier ou déplacer. `Échap` ferme le sélecteur sans copier ni déplacer, mais ne supprime pas les dossiers déjà créés.
- **Supprimer une note** : clic droit, **⋮** ou `Maj+F10` sur une note Markdown → **Supprimer la note…**. Vérifiez le chemin relatif affiché, puis confirmez pour envoyer cette note à la **Corbeille** sans changer la note ouverte si elle est différente. **Annuler** ou `Échap` ne supprime rien.
- **Renommer ou afficher** : le clic droit d’une note propose **Afficher dans l’Explorateur** dans l’application Windows seulement. Le clic droit d’un dossier ou d’une image/PDF propose **Renommer** (ou `F2`) : renommage sur place, sans écrasement ; les liens, embeds `![[…]]` et liens Markdown qui y pointent sont mis à jour automatiquement, comme dans Obsidian.
- **Favoris et Tags** : ouvrir une note depuis l’une de ces vues conserve cette vue dans la barre latérale. Clic droit → **Révéler dans la vue Fichiers** déplie les dossiers parents et surligne la note ciblée dans l’application, sans changer la note ouverte.
- **Coloration du code** : les blocs ```` ```python ```` (`py`) et ```` ```powershell ```` (`ps1`, `pwsh`) sont colorés dans l’éditeur et en Lecture, selon le thème.
- **Liens internes** : `[[Note]]`, `[[Note|Alias]]`, `![[Image.png]]` ; autocomplétion `[[` sur les fichiers du vault.
- **Sécurité des données** : écritures atomiques `<name>.tmp.md` → remplacement, détection de conflit (`expectedModifiedAt`), suppression vers la **Corbeille** (`trash`), HTML brut désactivé, protection contre la traversée de chemins.
- **i18n** FR (défaut) / EN.
- **Desktop Windows** : setup NSIS avec auto-update signé, contrôle au démarrage, dialogue FR/EN avec version et notes, installation passive après sauvegarde préalable des notes modifiées, puis redémarrage NSIS. Build local `setup.exe` + `.sig` validé ; cycle réel à tester. Bouton manuel réservé à Tauri ; aucun appel updater sur le web.
- **Sidebar redimensionnable** : poignée verticale souris/tactile et clavier (flèches, `Maj` + flèches, `Home`/`End`) ; `Entrée` ou double-clic réinitialise la largeur (260 px sur ordinateur, 150 px sur mobile). La largeur desktop est synchronisée par identité/runtime, avec cache local de secours ; la largeur mobile reste locale.
- **Recherche lexicale floue** : panneau dédié (`Ctrl/Cmd+Maj+F`, alias `Ctrl/Cmd+K` ; `Ctrl/Cmd+F` reste la recherche dans la note ouverte), titres et contenu, accents/casse, petites fautes OSA, requêtes multi-mots classées, boost phrase/titre et extraits surlignés sans injection HTML. Ce n’est **pas un RAG génératif** : ni génération, ni embeddings, ni service externe.
- **PDF et images** : cherchez `.pdf 2026` pour trouver les PDF dont le nom contient `2026`, ou `.png récépissé` pour rechercher aussi le texte reconnu dans les PNG. Cliquez sur un fichier dans la recherche ou l’explorateur pour l’ouvrir dans l’application, en lecture seule.

## Lot V2 — candidat v0.3.0, sans release

- **Liens entrants** : le panneau de la note regroupe les `[[liens]]` et `![[embeds]]` qui la citent. Un clic ouvre la source à la ligne indiquée.
- **Embeds de notes** : `![[Note|Alias]]` seul sur une ligne affiche le contenu sans frontmatter en édition en direct (hors curseur), split et lecture. Le titre ouvre la note embarquée. Les images intégrées restent prises en charge.
- **Surveillance du vault** : les modifications externes mettent à jour l'explorateur, les récents, la recherche et les tâches. Si la note ouverte est modifiée localement, son texte est conservé.
- **Palette `Ctrl/Cmd+P`** : recherchez une note ou une commande par correspondance floue ; choisissez au clavier ou à la souris.
- **Menu natif Windows** : langue et mode suivent l'interface ; l'action Quitter est annulée si la note modifiée ne peut pas être sauvegardée. Le menu web ne change pas.

## Lot V3 — local, non publié

- **Liens entrants Markdown** : en plus des `[[liens]]`, le panneau compte les liens Markdown `[texte](chemin.md#section)` et les liens de référence résolus (ligne d’utilisation, pas de définition). Le chemin est relatif au dossier de la note source (`./` et `../` acceptés dans le vault, sans recherche par nom ailleurs) ; le fragment est ignoré et `%20` décodé une fois. Casse ignorée comme pour les wiki-links. Sont ignorés : liens externes (`http:`, `file:`, `mailto:`, `C:`), chemins absolus, ancres seules, images (un lien qui entoure une image compte), fichiers non `.md`, cibles absentes, masquées ou hors vault, frontmatter, code et HTML brut. Une entrée par lien, sans alias.
- **Vue Tags** : ouvrez **Tags**, saisissez `#p1, #lgo`, `p1 lgo` ou `p1, lgo`, puis cliquez sur **Ajouter**. Les trois écritures sont équivalentes : seules les notes portant **tous** les tags figurent dans l’entrée, une fois chacune. Un tag seul fonctionne toujours ; `#orga` ne correspond ni à `#orga/rh` ni à `#organisation`. Chaque nœud, même imbriqué, applique uniquement ses propres tags. Une note peut apparaître dans plusieurs nœuds sans être copiée ni déplacée. Le filtre latéral s’applique aussi à cette vue. Le nombre de notes est affiché par entrée et le chemin de chaque note reste en info-bulle. Sous le filtre, choisissez **Trier par nom** (A à Z par défaut) ou **Trier par date de modification** (de la plus récente à la plus ancienne par défaut), puis inversez le sens avec `↑` / `↓`. Le tri par date utilise la dernière modification du fichier, comme dans **Favoris**, sous Windows et Docker. Le réglage est mémorisé séparément et trie les notes dans chaque entrée, sans réordonner les branches ni changer le filtre. Gestion au clavier : ajout avec autocomplétion (`#` facultatif), renommage, monter/descendre, indenter/désindenter, suppression (les enfants prennent la place du nœud ; aucune note n’est modifiée). Pas de glisser-déposer. Les tags, insensibles à la casse, sont lus dans le frontmatter (`tags:` en liste, `[a, b]` ou chaîne) et dans le corps (`#tag`, hors code, HTML, commentaires et liens). L’arbre est enregistré dans `<vault>/.lgo-sidian/tag-tree.json` (partagé desktop/Web) ; s’il est corrompu, la vue affiche une erreur avec **Réessayer** et ne l’écrase jamais. Un tag numérique (`#1`) compte, contrairement à Obsidian.
- **Raccourcis** : la palette `Ctrl/Cmd+P` affiche le raccourci des commandes qui en ont un (`Ctrl+1` à `Ctrl+4`, `Ctrl+E`, `Ctrl+Maj+F` ; `⌘`/`⇧⌘` sur macOS), lisible par les lecteurs d’écran. `Ctrl/Cmd+Maj+F` ouvre la recherche du vault, curseur dans le champ, depuis l’éditeur ou l’explorateur. `Ctrl+1` à `Ctrl+4` suivent la touche physique (AZERTY sans `Maj`) ; `AltGr` est exclu et `Ctrl+Maj+K` supprime de nouveau la ligne dans l’éditeur.
- **API** : `GET /api/tags`, `GET /api/tag-tree` et `PUT /api/tag-tree` (équivalents Tauri `list_tags_cmd`, `get_tag_tree_cmd`, `save_tag_tree_cmd`) ; détail dans [STACK.md](./STACK.md).

## V4 — version locale 0.7.6

- **Onglets internes** : `Ctrl` + clic gauche (`Cmd` sur macOS) ou **Ouvrir dans un nouvel onglet** sur une note, une image listable ou un PDF. Ouvrez le même menu par clic droit, `Maj+F10` ou le bouton **⋮**, aussi disponible au toucher. Un clic simple remplace l’onglet actif, ou retrouve l’onglet déjà ouvert pour ce fichier. Les notes conservent leur mode, sélection, défilement et historique d’annulation tant que leur révision ne change pas sur disque. Un conflit d’écriture bloque le changement ou la fermeture, sans perdre le brouillon. Les onglets ne sont pas restaurés après rechargement ou changement de vault.
- **Dashboard Navigator** : ouvrez-le avec le bouton de la barre du haut (avant **Rechercher**) ou la palette ; il s’affiche dans un onglet unique à côté des fichiers (clic, flèches/Début/Fin, `Suppr` ou `×` pour le fermer). Le graphique et les totaux couvrent tous les fichiers publics et les dossiers (hors racine). Cliquez sur une catégorie pour filtrer le navigateur, ou combinez recherche par nom/chemin, tri, dates de création/modification, tags requis/exclus et clé/valeur du frontmatter. Les bornes de date sont inclusives ; les dates de création indisponibles restent vides. Les compteurs incluent les occurrences de liens résolus entre notes (y compris les répétitions), pas les liens externes, non résolus ou vers des pièces jointes. Les raccourcis regroupent fichiers modifiés, dernières ouvertures de la session et favoris existants. Seules les notes et les PDF/images pris en charge s’ouvrent ici ; audio, vidéo, Canvas, Bases, diagrammes natifs et autres types restent listés avec leurs métadonnées, sans lancement externe. Les diagrammes natifs conservent leur panneau dédié. Implémentation indépendante, inspirée du [README du projet de référence](https://raw.githubusercontent.com/drbap/dashboard-navigator-for-obsidian/master/README.md).
  À la réouverture, le dernier catalogue de la session s’affiche immédiatement. Il se met à jour en arrière-plan si des changements ont été détectés ou s’il date d’au moins 30 s. Utilisez **Actualiser** pour un changement non détecté ; si la lecture échoue, **Réessayer** relance la demande. La dernière liste reste utilisable en cas d’erreur temporaire, mais n’est pas conservée après un changement de session ou un refus d’accès.
- **Créer sans écraser** : dans **Nouvelle note**, recherchez la racine ou un dossier physique existant, même vide, en tapant une partie de son chemin (sans tenir compte de la casse ni des accents). Le dossier de la note ouverte est présélectionné. Pour un dossier absent, saisissez son chemin (`Projet/Lot`) puis **Maj+Entrée** ou **Créer le dossier** : il est créé et sélectionné, et **Entrée** crée la note dedans. Un titre déjà pris reçoit un suffixe disponible ; aucun fichier ne peut être remplacé. Le menu contextuel (clic droit ou **⋮**) d’un dossier dans **Fichiers** propose **Nouvelle note**, avec ce dossier présélectionné, et **Créer un sous-dossier**. Donnez un seul nom : ni chemin, ni nom réservé, ni remplacement d’un dossier ou fichier existant. Le dossier vide est affiché et proposé immédiatement dans **Nouvelle note** et **Déplacer vers…**. **Annuler** et `Échap` ne créent rien.
- **Lien externe** : en Édition, Live ou Split, cliquez sur **Lien externe** à côté d’Italique. L’action reprend le texte sélectionné ou vous laisse saisir un libellé (l’URL est utilisée si celui-ci est vide). Seules les URL HTTP(S) absolues sans identifiants sont acceptées. L’insertion Markdown est annulable ; les wiki-liens restent inchangés.
- **Correcteur hors ligne** : choisissez **Français** et/ou **Anglais** dans **Paramètres → Orthographe**. Les deux sont actifs par défaut. Un mot reconnu dans l’un des dictionnaires actifs est accepté même dans une phrase mixte. Les fautes sont soulignées dans la zone éditable visible, sans correction automatique ni envoi de texte. Code, URL et syntaxe Markdown ne sont pas vérifiés. Décochez les deux pour désactiver le correcteur.
- **Tags** : l’arbre s’affiche sans attendre les suggestions. Le menu **⋮ → Retirer de la vue** enlève le nœud, promeut ses enfants et ne modifie aucun tag des notes.

## V5 — prévue en 0.7.8, non publiée

- **Déplacement rapide** : déplacer ou renommer un fichier est immédiat. Les liens qui y pointent sont réécrits en arrière-plan, sans dialogue, puis une notification indique le résultat.
- **Copier le chemin** : clic droit sur une note, un dossier ou une pièce jointe → **Copier le chemin relatif**. Dans l’application Windows, **Copier le chemin absolu** est aussi proposé. Un bouton de l’en-tête de note et la palette offrent les mêmes actions.
- **Paramètres, Nouveautés et À propos** : trois boutons en haut à droite ouvrent chacun un onglet. Les paramètres sont classés par rubrique dans un menu à gauche (Apparence, Fichiers, Orthographe, Pièces jointes, Dessins, Recherche, Modules) avec un champ de recherche qui filtre les réglages (sans accents ni casse). **À propos** présente l’application, sa version et des liens vers GitHub, les tickets, les nouveautés et l’aide.
- **Thèmes** : **Dracula** (sombre) et **Alucard** (clair) dans **Paramètres → Apparence**.
- **Nom des images collées** : réglez le motif dans **Paramètres → Pièces jointes** avec `{{DATE:YYYY_MM_DD-HH[h]mm}}`, `{{fileName}}` (note active) et `{{imageNameKey}}` (propriété de la note). Un suffixe `-1`, `-2`… évite tout écrasement. Le glisser-déposer garde le nom d’origine.
- **Barre de formatage** : icônes avec infobulles, menu des titres H1–H6, surlignage `==texte==`, blocs de code et de maths, ligne horizontale, retrait, annuler/rétablir, effacer le formatage, changer la casse et insérer une image. Les boutons qui ne tiennent pas passent dans **…**. `![[` propose aussi les images et pièces jointes.
- **Apparence des fichiers** : clic droit sur un fichier ou un dossier → icône (Lucide ou emoji) et couleur. **Paramètres** ajoute des règles automatiques (nom, chemin, extension), des couleurs de dossier par niveau et l’héritage de la couleur du parent. Les réglages sont partagés entre desktop et web dans `<vault>/.lgo-sidian/file-styles.json`.
- **Dessins Excalidraw d’Obsidian** : voir [Diagrammes locaux](#diagrammes-locaux).

## V7 — Aide et Indexation

Ouvrez **Aide** ou **Indexation** depuis la barre du haut, près de **Dashboard Navigator**, ou depuis la palette (`Ctrl/Cmd+P`). Chaque page s’ouvre dans un onglet unique à côté des notes, avec les mêmes commandes clavier et le bouton **×** pour le fermer.

Le bouton **Galerie** (**Gallery**), juste à côté de **Dashboard Navigator**, ouvre un onglet qui rassemble les images du coffre (PNG, JPG/JPEG, GIF, WebP, BMP et SVG, exports draw.io inclus). Filtrez par nom ou chemin et triez par nom ou date de modification. Ouvrez une vignette pour voir l’original ; **←** et **→** parcourent les résultats filtrés et **Échap** ramène le focus à la vignette d’origine. Cet onglet est indépendant du module Markdown `img-gallery`.

- **Aide** : guide hors ligne, même sans coffre, sur la navigation, la recherche, les quatre modes et les raccourcis. Le guide suit la langue de l’interface.
- **Indexation** : état de l’index de recherche du coffre ouvert. Les compteurs de notes Markdown, PDF et images sont distincts de l’état d’extraction du texte PDF et de l’OCR. Un index indisponible n’est pas présenté comme vide. **Actualiser l’état** relit l’état sans relancer de parcours du coffre ; **Reconstruire l’index** déclenche une reconstruction à la demande.
- **Fichiers (0.9.3 local)** : le chevron reste séparé de l’icône du dossier, ouverte ou fermée selon son état. Les notes, PDF et images ont aussi une icône par défaut ; les icônes et couleurs personnalisées restent prioritaires.

## Modules intégrés

Dans **Paramètres → Modules intégrés** (**Settings → Built-in modules**), vous pouvez désactiver les tableaux avancés, les galeries `img-gallery`, les requêtes Obsidian Tasks, l’édition de diagrammes ou **Copier en HTML**. Tous sont activés par défaut. Le réglage s’applique immédiatement et reste local au navigateur ou à l’installation : aucun changement dans les notes ni dans les index du vault. Les galeries et requêtes désactivées restent lisibles comme blocs de code. Désactiver l’édition de diagrammes conserve les fichiers et leurs aperçus ; fermez d’abord tout éditeur de diagramme ouvert.

### Éditer un tableau Markdown

- En Édition, Édition en direct ou Split, placez le curseur sur une ligne vide hors d’un bloc et choisissez **Tableaux → Insérer un tableau**. **Tableaux** et **Insérer un tableau** sont aussi dans la palette `Ctrl/Cmd+P`.
- Dans une cellule, `Tab` / `Maj+Tab` passent à la cellule suivante / précédente ; `Entrée` descend dans la même colonne. Avancer après la fin ajoute une ligne. Ces actions mettent aussi le Markdown en forme. Pour laisser le focus quitter l’éditeur au clavier, faites `Échap` puis `Tab`.
- **Tableaux** propose aussi la navigation tactile, la mise en forme, l’ajout, la suppression et le déplacement de lignes ou colonnes, l’alignement et le tri de la colonne du curseur, ainsi que l’export CSV. Le tri ne déplace pas l’en-tête. Les modifications structurées s’annulent dans CodeMirror.
- Les tableaux restent en Markdown GFM : pas de grille ni de formules. Le contenu des cellules, notamment les `\|` et liens wiki, est préservé. Les tableaux simples au niveau principal sont pris en charge ; les réécritures ambiguës ou qui perdraient du contenu sont refusées. Le CSV exporte le texte des cellules, pas leur rendu HTML, et protège les champs ressemblant à des formules à l’import dans un tableur. La désactivation conserve le rendu et l’insertion simple.

### Copier une sélection en HTML

Sélectionnez le Markdown dans l’éditeur (Édition, Édition en direct ou Split), puis choisissez **Copier en HTML** (**Copy as HTML**) dans la palette `Ctrl/Cmd+P`. Le collage peut utiliser le HTML mis en forme ou le Markdown d’origine en texte brut. Les liens et images du vault restent des références que les autres applications ne savent pas toujours ouvrir. La commande ne copie jamais la note entière sans sélection ; elle ne change pas la copie habituelle `Ctrl/Cmd+C`. Un navigateur compatible autorisant le presse-papiers dans un contexte sécurisé (HTTPS ou boucle locale) est nécessaire.

## Panneau latéral V8

La barre d’onglets en haut du panneau donne accès à **Fichiers** (arbre), **Récents** (du plus récent au plus ancien), **Favoris** (liste), **Tags** (arbre) et **Diagrammes** (grille, liste ou arbre) ; l’onglet actif est entièrement surligné. Au clavier, utilisez `←` / `→`, `Début` ou `Fin` sur la barre. Les cartes, lignes et pastilles Diagrammes, ainsi que les fichiers `.drawio` et `.excalidraw` dans **Fichiers**, affichent le logo officiel de l’outil. Dans **Favoris** et **Diagrammes**, le filtre vient en premier, puis deux icônes trient par nom ou par date de modification (info-bulle au survol) ; dans **Diagrammes**, trois icônes choisissent l’affichage en grille, liste ou arbre. Inversez le sens avec `↑` / `↓` à côté du tri. Utilisez **Tout déplier** ou **Tout replier** dans les vues en arbre ; dans **Fichiers**, **N1** et **N2** déplient les dossiers jusqu’au premier ou au deuxième niveau et replient les plus profonds.

Le filtre latéral porte sur les noms et chemins, et aussi sur les libellés et tags dans **Tags**. `×` efface le filtre. Pour chercher dans le contenu, ouvrez la **recherche du coffre** (`Ctrl/Cmd+Maj+F`). Dans **Diagrammes**, combinez les puces Mermaid, draw.io et Excalidraw pour limiter les types affichés. La création et l’import restent dans **Créer ou importer** ; les actions propres à un fichier ou dossier restent dans son menu contextuel.

## Diagrammes locaux

Juste après **Dashboard Navigator**, le groupe **Créer ou importer** propose **Nouvel Excalidraw**, **Nouveau draw.io**, **Importer un fichier de diagramme…** et **Nouvelle note**. Les deux boutons de dessin préremplissent un chemin de fichier natif (`.excalidraw` ou `.drawio`) sans ajouter d’aperçu dans une note. L’import ouvre le sélecteur de fichiers. Sans coffre ouvert, les boutons sont désactivés. Si le module Diagrammes est désactivé, seule **Nouvelle note** reste visible dans ce groupe.

Dans une note, **Nouveau dessin Excalidraw** (barre de formatage) crée une note de dessin `Drawing AAAA-MM-JJ HH.mm.ss.excalidraw.md`, au format du plugin Obsidian, dans le dossier de la note. Le bouton insère `![[…/Drawing ….excalidraw.md]]` au curseur, puis ouvre le dessin dans un nouvel onglet. **Nouveau dessin draw.io** crée un fichier `.drawio` au nom unique à la racine du vault et insère `![[Diagram-….drawio]]` dans un bloc séparé, au curseur (extrémité active de la sélection, sans supprimer son texte). Placez le curseur hors du code, du HTML et du frontmatter. Pour un `.drawio` ou un `.excalidraw` natif, en **Édition** et **Live Preview**, le canevas s’ouvre dans la note ; **Modifier avec Excalidraw** ou **Modifier avec draw.io** permet de le rouvrir. En **Split**, la création draw.io ouvre le panneau **Diagrammes**. En **Lecture**, la barre de formatage n’est pas disponible ; en Split comme en Lecture, le titre de l’aperçu rouvre le panneau. La note suit sa sauvegarde habituelle ; enregistrez le dessin natif séparément depuis le canevas. Si la note ou le contexte d’édition change pendant la création, le fichier éventuellement créé reste dans le vault, sans insertion dans la note.

1. Ouvrez **Diagrammes** pour choisir un fichier du vault. Pour créer ou importer, utilisez **Créer ou importer** dans la barre du haut. À la création, indiquez le chemin (`Projet/Schéma.drawio`, `Croquis.excalidraw`). Le dossier de destination doit déjà exister. L’import et la création ne remplacent jamais un fichier existant.
2. Modifiez le diagramme, puis cliquez sur **Enregistrer** (`Ctrl/Cmd+S` fonctionne aussi dans l’éditeur). Les fichiers natifs UTF-8 sont limités à **2 Mio**. Si le fichier a changé depuis son ouverture, la sauvegarde est refusée ; exportez votre travail avant de fermer et de rouvrir le fichier.
3. Depuis une note, choisissez **Insérer le lien** (`[[Projet/Schéma.drawio]]`) ou **Insérer l’aperçu** (`![[Projet/Schéma.drawio]]` sur sa propre ligne). Les chemins sont relatifs à la **racine du vault** et comportent l’extension. Pour `.drawio`, **Modifier avec draw.io** ouvre le canevas dans la note, en Édition ou Live Preview. Le Markdown reste éditable et le déplacement du curseur ne ferme pas le canevas. En Split/Lecture, cliquez sur le titre de l’aperçu pour ouvrir le panneau Diagrammes.

Les deux éditeurs et les polices Excalidraw sont servis par l’application, sans service cloud, partage, synchronisation URL ni configuration supplémentaire. **Excalidraw** utilise le SDK officiel ; les liens et contenus intégrés ne sont pas actifs et seules les images PNG/JPEG incorporées et de taille bornée sont affichées. Les SVG exportés ne contiennent ni script ni police incorporée ; leur typographie peut donc différer selon le lecteur.

**Dessins Excalidraw d’Obsidian** : ouvrez directement la note `.md`, quel que soit son nom, ou incluez-la avec `![[Croquis.excalidraw.md]]` seul sur une ligne. La forme courte `![[Croquis.excalidraw]]`, sans fichier natif de ce nom, est aussi résolue vers la note en Split/Lecture ; en Édition et Live Preview, elle affiche encore le widget du diagramme natif : préférez le nom complet. Le frontmatter `excalidraw-plugin: parsed` (ou `raw`) et la section `Drawing` avec un bloc `json` ou `compressed-json` permettent l’aperçu PNG en Split/Lecture et en Live Preview hors du bloc actif. Les formats non reconnus restent du Markdown.

Quand le module **Diagrammes** est actif, ouvrir une telle note affiche le dessin en **onglet plein** :
- Les modifications sont enregistrées dans la note au format du plugin : l’en-tête et le texte avant `# Excalidraw Data` sont conservés, `Text Elements`, `Element Links` et `Embedded Files` sont régénérés, et la scène est écrite en `json` non compressé.
- Un texte `[[Note]]` ou un lien d’élément `[[Note]]` s’ouvre avec l’icône de lien de l’élément.
- Glissez une note depuis l’explorateur pour ajouter un texte lié `[[Note]]`, ou une image PNG/JPEG pour l’incorporer au dessin.
- Le bouton de l’en-tête bascule entre le dessin et le Markdown.
- Pour un fichier nommé `X.excalidraw.md`, une image `X.excalidraw.png` (par défaut), `.svg` ou les deux est écrite à côté après chaque modification. Réglez-le dans **Paramètres → Dessins → Export des dessins Excalidraw** (mémorisé par appareil). Les SVG exportés ne sont pas listés dans l’explorateur.

**Draw.io** utilise le runtime officiel v33.0.9, livré avec l’application. Dans le canevas, `Ctrl/Cmd+S` enregistre le diagramme et non la note. Fermez le canevas avant de changer de note, de vault ou de passer en Split/Lecture ; une fermeture avec des modifications demande confirmation. En cas de conflit de révision, **Copie .drawio** télécharge votre version native sans écraser le fichier du vault.

Les liens externes, images distantes, intégrations cloud, IA et extensions qui nécessitent le réseau ne sont pas disponibles. Les bibliothèques de stencils distribuées sont locales ; le lot d’extensions optionnelles (notamment Mermaid/ELK et intégrations de conversion) et MathJax ne sont pas embarqués. Le rendu statique sûr simplifie les formes et styles avancés : **première page** pour les aperçus, **page active** pour les exports PNG/SVG. La copie `.drawio` conserve le document natif. Aucun éditeur de secours ni repli vers un site tiers. Les pages compressées requièrent `deflate-raw` (Chromium/WebView2 récents).

## Démarrage rapide — Docker local

```powershell
.\rebuild_local_docker.ps1
```

Application : **http://localhost:3038** (port configurable via `LGO_SIDIAN_PORT` dans `.env`).

Pour utiliser un vault existant sur le disque (ex. `D:\mon_vault`), copier `.env.example` vers `.env` et définir :

```env
LGO_SIDIAN_HOST_VAULT=D:\mon_vault
# ou
LGO_SIDIAN_HOST_VAULT=E:\autre_vault
```

Puis relancer `.\rebuild_local_docker.ps1 -UseCache`.

- **Démarrage local sans token** : si aucun token n'est configuré et que `LGO_SIDIAN_REQUIRE_AUTH` n'est pas `true`, ouvrir **http://localhost:3038** directement, sans saisir de token. Ce mode ouvert est réservé à un usage local.
- **Accès distant authentifié** : configurer `LGO_SIDIAN_TOKENS` (ou le token partagé historique), activer `LGO_SIDIAN_REQUIRE_AUTH=true`, puis saisir le token dans **Paramètres → Connexion serveur → Token serveur** et cliquer sur **Appliquer le token**. Pour Android, Tailscale ou une exposition réseau, utiliser HTTPS et un reverse proxy authentifié ; voir [DOCKER-LOCAL.md](./DOCKER-LOCAL.md).

## Préférences et authentification serveur

- `LGO_SIDIAN_TOKENS` accepte une liste de tokens **distincts et à haute entropie**, séparés par des virgules. Chaque token possède sa propre identité SHA-256 et son propre fichier de préférences. Cette variable peut être utilisée seule ou en union avec `LGO_SIDIAN_TOKEN`.
- `LGO_SIDIAN_TOKEN` reste compatible, mais représente une identité **PARTAGÉE** : il ne doit pas être utilisé par plusieurs personnes qui ont besoin de préférences distinctes.
- `LGO_SIDIAN_REQUIRE_AUTH=true` refuse le démarrage si ni `LGO_SIDIAN_TOKEN` ni `LGO_SIDIAN_TOKENS` ne configure une identité. Le Compose NAS l'active obligatoirement ; le Compose local ne l'active pas et conserve l'authentification optionnelle.
- `LGO_SIDIAN_CONFIG_DIR` vaut `/app/config` par défaut dans le conteneur. Les deux fichiers Compose montent le volume nommé `lgo-sidian-config` sur ce répertoire, hors du vault. Sur desktop, le fichier fixe `preferences.json` est placé dans le répertoire de configuration applicative de l'utilisateur.
- La migration est **non destructive** : passer à des tokens individuels ne migre pas automatiquement les préférences et ne supprime ou ne renomme aucun fichier. Il faut relever/ressaisir la largeur ou restaurer manuellement une sauvegarde ; les tokens ne doivent jamais apparaître dans les commandes ou la documentation.

Sans token configuré et sans `LGO_SIDIAN_REQUIRE_AUTH=true` (mode local), les API historiques restent ouvertes, mais `GET`/`PUT /api/preferences` refusent toute identité anonyme (`403 identity_required`) ; le frontend conserve alors la largeur dans `localStorage` sans bloquer.

## Index de recherche

- L’index SQLite FTS5 est un **cache dérivé reconstruisable**, jamais une seconde source de vérité. Il est réconcilié à l’ouverture et après create/save/delete ; le panneau permet aussi une reconstruction manuelle.
- Sur desktop, une base par vault est placée dans `app_data_dir()/search-indexes/<SHA-256 du chemin>.sqlite3`. Sur serveur, `LGO_SIDIAN_INDEX_DIR` vaut `/app/index` et les Compose montent le volume dédié `lgo-sidian-index`, distinct de `/app/config` et du vault.
- La recherche et `/api/reindex` réutilisent le middleware Bearer existant. L’index serveur est partagé par les identités autorisées du même vault et contient des dérivés potentiellement sensibles du contenu : il doit être protégé comme le vault.
- Dans le lot V2, les modifications externes détectées par le watcher mettent aussi à jour Recherche et Tasks. La reconstruction manuelle reste disponible.
- Les PDF sont recherchables **par nom et par texte incorporé, page par page** : le résultat affiche les badges PDF et « Page N », et l’aperçu s’ouvre directement à cette page. Par exemple, `.pdf facture 2026` limite la recherche aux PDF et exige les deux termes, dans le nom ou le texte. Les PDF déjà présents dans le vault sont indexés automatiquement. L’extraction est limitée aux documents de 500 pages et à 100 000 caractères par PDF.
- Sous Windows, lorsque aucun dossier ONNX n’est configuré, Windows.Media.Ocr (langues installées) traite les PNG, JPG/JPEG, WebP, GIF et BMP (première image animée) ainsi que les XObjects décodables des PDF scannés. Un provider PP-OCRv5 portable existe derrière la feature Cargo optionnelle `ocr-onnx` et des modèles/runtime locaux vérifiés ; le build Docker par défaut ne l’active pas. Voir [PLAN/ocr.md](./PLAN/ocr.md) avant toute activation. La limite est `LGO_SIDIAN_OCR_MAX_FILE_MB` Mo (défaut 25). L’extraction PDF native est toujours disponible sans modèle. L’extraction/OCR tourne en arrière-plan, sans cloud ; le texte OCR reste dans l’index local. Le smoke Windows x64 et le build/inférence Docker Linux isolé ont réussi avec ONNX Runtime 1.22.0 sur fixtures synthétiques ; Docker reste sans OCR par défaut. La qualité OCR générale, WebView2 et le smoke HTTP ONNX opt-in ne sont pas validés.
- Depuis l’explorateur ou la recherche, un PDF ou une image s’ouvre **en lecture seule dans la zone des notes**, sans popup. Si la note en cours ne peut pas être enregistrée, elle reste ouverte. L’aperçu accepte les fichiers jusqu’à **64 Mio**, et les images jusqu’à **32 mégapixels**. Les PDF protégés par mot de passe ne sont ni prévisualisés ni indexés par leur texte.

## Développement desktop

```powershell
npm install
npm run tauri dev        # Vite + Tauri en mode dev (HMR)
npm test                 # TNR : build Vite + tests JS + tests Rust
npm run tauri build      # Installer NSIS Windows
```

### Mises à jour et publication desktop

Le périmètre desktop n'est **pas source-only** : il fournit un setup Windows NSIS auto-updatable et signé. La configuration, le frontend, le workflow et le build local signé (`setup.exe` + `.sig`) sont validés ; l'installation réelle, le cycle de mise à jour et la publication restent à effectuer avec ton approbation.

La première installation se fait avec le setup NSIS. Aux démarrages suivants, Tauri interroge `latest.json` sur GitHub Releases ; une erreur réseau est journalisée sans bloquer l'application. Si une version est disponible, le dialogue propose **Plus tard** ou **Installer**. Lorsqu'une note est dirty, le choix devient **Enregistrer puis installer** : `saveCurrent(true)` doit réussir et `dirty` doit repasser à `false`, sinon aucun téléchargement n'est lancé. Windows pouvant quitter l'app pendant l'installation, toute sauvegarde est faite avant `downloadAndInstall` ; NSIS assure ensuite le redémarrage (`/R`), tandis que `relaunch()` est réservé aux plateformes où le processus reste actif. Le bouton **Rechercher des mises à jour** et ses états sont visibles uniquement dans Tauri.

Pour publier, synchroniser la version dans `package.json`, `src-tauri/Cargo.toml` et `src-tauri/tauri.conf.json`, puis pousser un tag `v*`. `.github/workflows/release.yml` exécute `npm ci`, `npm test` et les tests du binaire serveur sur **Windows x64**, puis `tauri-action` publie le setup NSIS, son `.sig` et `latest.json`. La clé publique est dans `tauri.conf.json` ; la clé privée reste hors du dépôt dans le profil utilisateur et dans le secret GitHub Actions `TAURI_SIGNING_PRIVATE_KEY` ; `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` reste également hors du dépôt.

## Architecture

- `src-tauri/src/core/` : **cœur Rust sans dépendance Tauri** (vault, notes, rendu Markdown).
- `src-tauri/src/lib.rs` : enveloppe Tauri v2 (`invoke`, plugins natifs, auto-update).
- `src-tauri/src/bin/server.rs` : enveloppe HTTP `axum` (`/api/*`, token Bearer).
- `src/` : frontend Vite + CodeMirror 6 partagé, `transport.js` Sélectionne `invoke` ou `fetch` selon le runtime.
- `.github/agents/`, `.github/skills/`, `STACK.md`, `CONTEXT.md` : gouvernance et documentation du projet.

## Sécurité

Ne jamais committer `.env`, `*.key` ni le contenu d'un vault personnel. Ne jamais exposer le port du serveur sur Internet sans HTTPS et authentification (Tailscale ou reverse proxy avec Cloudflare Access recommandés).
