// Notes de version utilisateur, bilingues (source unique du panneau « Nouveautés »).
// Règle : chaque fonctionnalité visible ajoute UNE ligne FR/EN courte et fonctionnelle
// dans l'entrée `unreleased` (à recréer en tête si besoin) ; au bump, dater les lignes retenues sous la nouvelle version.
// Le journal technique détaillé reste CHANGELOG.md.

export const WHATS_NEW = [
  {
    version: '0.10.0',
    date: '2027-01-02',
    items: [
      { fr: 'Au démarrage, l’application vérifie les mises à jour sans vous interrompre : une pastille sur la cloche, tout à droite en haut, signale une nouvelle version. Cliquez dessus pour comparer votre version à la nouvelle et mettre à jour.', en: 'At startup, the app checks for updates without interrupting you: a dot on the bell at the top right signals a new version. Click it to compare your version with the new one and update.' },
      { fr: 'Dashboard Navigator rouvre plus vite sur sa dernière liste et la met à jour en arrière-plan.', en: 'Dashboard Navigator reopens faster with its latest list and refreshes it in the background.' },
      { fr: 'Ouvrez Galerie à côté de Dashboard Navigator pour filtrer, trier et parcourir les images du coffre en grand.', en: 'Open Gallery next to Dashboard Navigator to filter, sort, and browse full-size vault images.' },
      { fr: 'Dans Galerie, combinez les filtres dossier et format (JPG/JPEG regroupés), choisissez la taille, zoomez à 100 %, révélez, copiez ou déplacez l’image. Au retour, les miniatures déjà chargées s’affichent sans relecture.', en: 'In Gallery, combine folder and format filters (JPG/JPEG grouped), choose a thumbnail size, zoom to 100%, and reveal, copy or move the image. When you return, already-loaded thumbnails appear without another read.' },
      { fr: 'Le logo d’À propos apparaît aussi sur l’application Windows, dans la barre web et dans l’onglet du navigateur.', en: 'The About logo now also appears on the Windows app, in the web toolbar and in the browser tab.' },
      { fr: 'Les quatre modes de l’éditeur ont leur propre icône dans la barre et une section dans la palette.', en: 'The four editor modes have their own toolbar icons and a section in the command palette.' },
      { fr: 'Retrouvez Dashboard Navigator et Indexation avec leurs icônes dans le groupe Exploration et indexation.', en: 'Find Dashboard Navigator and Indexing with their own icons in the Navigation and indexing group.' },
      { fr: 'En web, saisissez le token dans Paramètres → Connexion serveur. Un refus vous guide pour corriger le token et mettre un éventuel brouillon en lieu sûr.', en: 'On the web, enter the token in Settings → Server connection. If access is denied, the app explains how to fix the token and keep any draft safe.' },
      { fr: 'Depuis la recherche, ouvrez Indexation sans reconstruire l’index.', en: 'Open Indexing directly from search without rebuilding the index.' },
      { fr: 'Indexation affiche les dix derniers fichiers indexés.', en: 'Indexing shows the ten most recently indexed files.' },
      { fr: 'Reconstruire l’index affiche une barre de progression, puis l’avancement de l’extraction du texte PDF et OCR, mis à jour automatiquement.', en: 'Rebuilding the index shows a progress bar, then the progress of PDF and OCR text extraction, updated automatically.' },
      { fr: 'Dans Fichiers, le filtre surligne les lignes des fichiers et dossiers correspondants.', en: 'In Files, filtering highlights matching file and folder rows.' },
      { fr: 'Dans Tags, triez les notes de chaque entrée par nom ou date de modification, dans les deux sens, comme dans Favoris.', en: 'In Tags, sort the notes in each entry by name or last modified date, in either direction, just like Favorites.' },
      { fr: 'Dans Tags, ajoutez une entrée comme « #p1, #lgo » pour lister les notes portant les deux tags.', en: 'In Tags, add an entry like “#p1, #lgo” to list notes with both tags.' },
      { fr: 'Créez une note, un dessin Excalidraw ou draw.io, ou importez un diagramme depuis la barre du haut.', en: 'Create a note, an Excalidraw or draw.io drawing, or import a diagram from the top bar.' },
      { fr: 'Changez de vue avec les onglets en haut du panneau, effacez le filtre avec × et inversez le tri dans Favoris et Diagrammes.', en: 'Switch views using the tabs at the top of the panel, clear the filter with ×, and reverse the sort order in Bookmarks and Diagrams.' },
      { fr: 'Paramètres, Nouveautés et À propos s’ouvrent en onglets ; les paramètres ont un menu de rubriques et une recherche.', en: 'Settings, What’s new and About open as tabs; Settings has a section menu and a search box.' },
      { fr: 'Ouvrez l’Aide avec l’icône « ? », juste avant À propos.', en: 'Open Help with the “?” icon just before About.' },
      { fr: 'Les miniatures disponibles sont de nouveau visibles dans Diagrammes → Grille.', en: 'Available thumbnails are visible again in Diagrams → Grid.' },
      { fr: 'Les diagrammes affichent le logo officiel de Mermaid, draw.io ou Excalidraw.', en: 'Diagrams now show the official Mermaid, draw.io or Excalidraw logo.' },
      { fr: 'Si l’OCR local est configuré, la recherche trouve aussi du texte dans les images et les PDF scannés compatibles, sans connexion Internet.', en: 'When local OCR is configured, search also finds text in images and supported scanned PDFs, without an internet connection.' },
      { fr: 'Clic droit sur une note → « Supprimer la note… » : vérifiez son chemin, puis confirmez l’envoi à la Corbeille.', en: 'Right-click a note and choose “Delete note…”: check its path, then confirm to send it to the Recycle Bin.' },
      { fr: 'Pour copier ou déplacer une note, recherchez le dossier de destination ou créez-le sans quitter le sélecteur.', en: 'When copying or moving a note, search for the destination folder or create it without leaving the picker.' },
      { fr: 'Nouvelle note : recherchez le dossier de destination ou créez-le avec Maj+Entrée, comme pour le déplacement.', en: 'New note: search for the destination folder or create it with Shift+Enter, as when moving a note.' },
      { fr: 'Fichiers : N1 et N2 déplient l’arbre jusqu’au premier ou au deuxième niveau de dossiers.', en: 'Files: N1 and N2 expand the tree to the first or second folder level.' },
      { fr: 'Dans Fichiers, les dossiers ont une icône ouverte ou fermée à côté du chevron ; les notes, PDF et images ont aussi une icône par défaut. Vos icônes personnalisées restent prioritaires.', en: 'In Files, folders show an open or closed icon next to the chevron; notes, PDFs and images also have default icons. Your custom icons still take priority.' },
      { fr: 'Fermer la recherche empêche ses résultats tardifs de réapparaître.', en: 'Closing search prevents late results from reappearing.' },
      { fr: 'Ouvrez une note sans quitter Favoris ou Tags. Clic droit → « Révéler dans la vue Fichiers » la surligne sans l’ouvrir.', en: 'Open a note without leaving Bookmarks or Tags. Right-click and choose “Reveal in Files view” to highlight it without opening it.' },
      { fr: 'Ouvrez un diagramme sans quitter Diagrammes. Clic droit → « Révéler dans la vue Fichiers » pour le retrouver dans l’arborescence.', en: 'Open a diagram without leaving Diagrams. Right-click and choose “Reveal in Files view” to find it in the tree.' },
      { fr: 'Clic droit sur une image → « Déplacer vers… » pour choisir ou créer le dossier de destination.', en: 'Right-click an image and choose “Move file to…” to select or create a destination folder.' },
    ],
  },
  {
    version: '0.9.2',
    date: '2027-01-02',
    items: [
      { fr: 'Onglet Aide : retrouvez les modes, la recherche et les raccourcis, même hors ligne et sans coffre.', en: 'Help tab: find editor modes, search and shortcuts, even offline and without a vault.' },
      { fr: 'Onglet Indexation : voyez quels types de fichiers sont indexés et l’état des traitements PDF et OCR. Actualisez ou reconstruisez l’index à la demande.', en: 'Indexing tab: see which types of files are indexed and the status of PDF and OCR processing. Refresh or rebuild the index on demand.' },
    ],
  },
  {
    version: '0.9.1',
    date: '2027-01-01',
    items: [
      { fr: 'L’installation des modèles OCR refuse désormais les dossiers non sûrs avant de créer le dossier de destination.', en: 'OCR model installation now refuses unsafe folders before creating the destination folder.' },
    ],
  },
  {
    version: '0.9.0',
    date: '2027-01-01',
    items: [
      { fr: 'Nouvelle vue « Diagrammes » dans le panneau de gauche : galerie de miniatures (ou liste, arborescence) de tous les dessins Excalidraw, draw.io et des notes contenant du Mermaid, avec filtre, tri, création, renommage, corbeille et notes qui les utilisent.', en: 'New “Diagrams” view in the left panel: a thumbnail gallery (or list, tree) of all Excalidraw and draw.io drawings and notes with Mermaid, with filter, sort, creation, rename, trash and the notes that use them.' },
      { fr: 'Nouvelle zone de détail à droite de l’éditeur (bouton dans la barre du haut) : plan de la note, rétroliens, liens sortants et mentions, dans l’ordre de votre choix et désactivables.', en: 'New details panel to the right of the editor (button in the top bar): note outline, backlinks, outgoing links and mentions, in the order you choose and each can be turned off.' },
      { fr: 'Fermer un dessin Excalidraw ou draw.io modifié propose Enregistrer, Ne pas enregistrer ou Annuler.', en: 'Closing a modified Excalidraw or draw.io drawing now offers Save, Don’t save or Cancel.' },
      { fr: '« Supprimer la note (Corbeille) » est désormais dans Paramètres → Général (toujours avec confirmation et via la corbeille).', en: '“Delete note (Recycle Bin)” now lives in Settings → General (still confirmed and sent to the Recycle Bin).' },
      { fr: 'Barre de formatage : H1, H2, H3 en accès direct ; le bouton tableau déplie les outils de tableau (lignes, colonnes, alignement…).', en: 'Formatting bar: H1, H2, H3 one click away; the table button expands the table tools (rows, columns, alignment…).' },
      { fr: 'Le Dashboard affiche les images du coffre en miniatures, chargées seulement quand elles deviennent visibles.', en: 'The Dashboard shows vault images as thumbnails, loaded only when they scroll into view.' },
      { fr: 'Le code Python est coloré partout (Live Preview, copie HTML compris) : décorateurs et fonctions intégrées, couleurs plus lisibles dans tous les thèmes.', en: 'Python code is highlighted everywhere (including Live Preview and HTML copy): decorators and built-ins, more readable colours in every theme.' },
      { fr: 'La recherche trouve le texte des PDF page par page : le résultat indique la page et ouvre le PDF directement dessus.', en: 'Search finds text inside PDFs page by page: the result shows the page and opens the PDF right there.' },
    ],
  },
  {
    version: '0.8.0',
    date: '2026-12-31',
    items: [
      { fr: 'Dans la version web, Excalidraw s’ouvre sans avertissement du navigateur lié à la fermeture de page et les mises à jour du vault reprennent après un délai d’attente dépassé.', en: 'In the web app, Excalidraw opens without the browser’s page-unload warning, and vault updates resume after a timeout.' },
    ],
  },
  {
    version: '0.7.8',
    date: '2026-12-31',
    items: [
      { fr: 'Déplacer ou renommer un fichier est immédiat ; les liens qui y pointent sont mis à jour en arrière-plan, avec une notification à la fin.', en: 'Moving or renaming a file is instant; links pointing to it are updated in the background, with a notification when done.' },
      { fr: 'Clic droit sur une note, un dossier ou une pièce jointe → « Copier le chemin relatif » (et « Copier le chemin absolu » dans l’application Windows), aussi depuis l’en-tête de la note.', en: 'Right-click a note, folder or attachment → “Copy relative path” (and “Copy absolute path” in the Windows app), also from the note header.' },
      { fr: 'Nouveaux thèmes Dracula (sombre) et Alucard (clair) dans Paramètres → Général.', en: 'New Dracula (dark) and Alucard (light) themes in Settings → General.' },
      { fr: 'Images collées : motif de nom configurable (date, nom de la note, propriété de la note) dans Paramètres, suffixe -1, -2… si le nom existe.', en: 'Pasted images: configurable name pattern (date, note name, note property) in Settings, with a -1, -2… suffix if the name exists.' },
      { fr: 'Barre de formatage à icônes : titres H1–H6, surlignage ==texte==, blocs de code et de maths, retrait, annuler/rétablir, casse ; les boutons en trop passent dans « … ».', en: 'Icon formatting bar: H1–H6 headings, ==highlight==, code and math blocks, indent, undo/redo, case; extra buttons move into “…”.' },
      { fr: 'Clic droit sur un fichier ou un dossier → icône et couleur ; règles automatiques et couleurs des dossiers par niveau dans Paramètres.', en: 'Right-click a file or folder → icon and colour; automatic rules and per-level folder colours in Settings.' },
      { fr: 'Les dessins Excalidraw d’Obsidian (`.excalidraw.md`) s’ouvrent en grand : liens [[ ]] cliquables, notes et images glissées depuis l’explorateur, bascule vers le Markdown et export PNG/SVG automatique à côté du dessin.', en: 'Obsidian Excalidraw drawings (`.excalidraw.md`) open full size: clickable [[ ]] links, notes and images dragged from the explorer, a Markdown toggle and automatic PNG/SVG export next to the drawing.' },
      { fr: 'Aperçu d’un dessin Excalidraw intégré dans une note : ses images s’affichent ; `![[X.excalidraw]]` ouvre aussi la note `X.excalidraw.md` en Édition et Live Preview.', en: 'An Excalidraw drawing embedded in a note now shows its images; `![[X.excalidraw]]` also opens the `X.excalidraw.md` note in Edit and Live Preview.' },
      { fr: 'Les fichiers `.svg` (dont l’export SVG des dessins) apparaissent dans l’explorateur et s’ouvrent en aperçu.', en: '`.svg` files (including drawing SVG exports) appear in the file explorer and open in preview.' },
      { fr: 'Règles d’icône/couleur selon un tag de la note ou une propriété YAML (`clé` ou `clé=valeur`).', en: 'Icon/colour rules based on a note tag or a YAML property (`key` or `key=value`).' },
    ],
  },
  {
    version: '0.7.6',
    date: '2026-12-31',
    items: [
      { fr: 'Dashboard Navigator : bouton dans la barre du haut, avant Rechercher ; il s’ouvre dans un onglet à côté des fichiers.', en: 'Dashboard Navigator: button in the top bar, before Search; it opens in a tab next to your files.' },
      { fr: 'Thèmes dans Paramètres → Général : Système, Clair, Sombre, GitHub, Nord et Solarized, appliqués aussitôt.', en: 'Themes in Settings → General: System, Light, Dark, GitHub, Nord and Solarized, applied instantly.' },
      { fr: 'Renommer une note : F2 ou clic droit dans l’arborescence, ou clic sur son nom dans l’en-tête ; les dossiers du chemin révèlent l’arborescence. Les liens vers la note peuvent être mis à jour, comme dans Obsidian.', en: 'Rename a note: F2 or right-click in the file tree, or click its name in the header; path folders reveal the tree. Links to the note can be updated, as in Obsidian.' },
      { fr: 'Déplacer une note : « Déplacer vers… » dans le clic droit de l’arborescence (ou Ctrl+Maj+M) remplace le bouton du bas.', en: 'Move a note: “Move file to…” in the file tree right-click menu (or Ctrl+Shift+M) replaces the bottom button.' },
      { fr: 'Nouvelle note : créée par défaut dans le dossier de la note ouverte, ou via « Nouvelle note » dans le clic droit d’un dossier.', en: 'New note: created by default in the open note’s folder, or via “New note” in a folder’s right-click menu.' },
      { fr: 'Clic droit sur une note : « Faire une copie » dans le même dossier et, dans l’application Windows, « Afficher dans l’Explorateur ».', en: 'Right-click a note: “Make a copy” in the same folder and, in the Windows app, “Show in system explorer”.' },
      { fr: 'Renommer un dossier ou une image/PDF : clic droit → Renommer (ou F2) ; les liens et images qui y pointent suivent.', en: 'Rename a folder or an image/PDF: right-click → Rename (or F2); links and images pointing to it follow.' },
      { fr: 'Coloration syntaxique des blocs de code Python et PowerShell, dans l’éditeur et en Lecture.', en: 'Syntax highlighting for Python and PowerShell code blocks, in the editor and in Reading.' },
      { fr: 'Flèches ← → dans l’en-tête (Ctrl+Alt+←/→, boutons de souris) pour revenir aux fichiers précédents de l’onglet ; le Dashboard ouvre toujours un nouvel onglet.', en: 'Back/forward arrows in the header (Ctrl+Alt+Left/Right, mouse buttons) walk the tab’s history; the Dashboard always opens a new tab.' },
      { fr: 'Clic droit (ou Maj+F10, bouton Orthographe) sur un mot souligné : jusqu’à 3 suggestions, annulables avec Ctrl+Z.', en: 'Right-click (or Shift+F10, Spelling button) on an underlined word: up to 3 suggestions, undoable with Ctrl+Z.' },
      { fr: 'Excalidraw et draw.io s’ouvrent en grand dans toute la zone de la note, avec un bouton Plein écran.', en: 'Excalidraw and draw.io open large over the whole note area, with a Full screen button.' },
      { fr: 'Plan de la note dans la barre latérale (titres H1 à H6, clic ou Entrée pour s’y rendre) et compteur de mots et de caractères de la note ou de la sélection dans l’en-tête.', en: 'Note outline in the sidebar (H1 to H6 headings, click or Enter to jump) and a word and character count of the note or selection in the header.' },
      { fr: 'Sous la note, à côté des liens entrants : les liens sortants (liens cassés en grisé) et les mentions non liées, à transformer en lien d’un clic sur « Lier ».', en: 'Below the note, next to backlinks: outgoing links (broken ones greyed out) and unlinked mentions, which one click on “Link” turns into a link.' },
      { fr: 'Collez ou déposez une image dans une note : elle est enregistrée dans le vault (dossier au choix dans Paramètres → Général) et `![[image.png]]` est inséré ; Ctrl+Z retire le lien, pas le fichier.', en: 'Paste or drop an image into a note: it is saved in the vault (folder of your choice in Settings → General) and `![[image.png]]` is inserted; Ctrl+Z removes the link, not the file.' },
      { fr: 'Les images `![[image.png]]` (taille avec `|300` ou `|300x200`) et `![](image.png)` s’affichent en Lecture, Split et Live Preview ; un clic ouvre l’image.', en: 'Images `![[image.png]]` (size with `|300` or `|300x200`) and `![](image.png)` show in Reading, Split and Live Preview; click one to open it.' },
      { fr: 'Propriétés : le frontmatter YAML s’édite dans un formulaire au-dessus de la note en Live Preview et en Lecture (texte, nombre, date, case à cocher, liste, tags) ; Ctrl+Z annule, le YAML non pris en charge reste en source.', en: 'Properties: edit the YAML frontmatter in a form above the note in Live Preview and Reading (text, number, date, checkbox, list, tags); Ctrl+Z undoes, unsupported YAML stays as source.' },
      { fr: 'Diagrammes Mermaid (bloc `mermaid`) et formules `$…$` / `$$…$$` affichés en Lecture, Split et Live Preview, hors ligne et selon le thème ; une erreur montre le message et la source.', en: 'Mermaid diagrams (`mermaid` block) and `$…$` / `$$…$$` formulas render in Reading, Split and Live Preview, offline and following the theme; an error shows the message and the source.' },
    ],
  },
  {
    version: '0.7.5',
    date: '2026-12-30',
    items: [
      { fr: 'Ctrl/Cmd+clic ou « Ouvrir dans un nouvel onglet » garde plusieurs fichiers ouverts.', en: 'Ctrl/Cmd-click or “Open in new tab” keeps several files open.' },
      { fr: 'Dashboard Navigator : statistiques, récents, favoris, tris et filtres sur les fichiers du vault.', en: 'Dashboard Navigator: vault file statistics, recents, bookmarks, sorting and filters.' },
      { fr: 'Les notes Markdown Excalidraw affichent le dessin en Lecture, Split et Live Preview hors du bloc actif.', en: 'Excalidraw Markdown notes show the drawing in Reading, Split and Live Preview outside the active block.' },
      { fr: 'Choisissez le dossier d’une nouvelle note. Annuler ferme le dialogue sans créer de fichier.', en: 'Choose the folder for a new note. Cancel closes the dialog without creating a file.' },
      { fr: 'Créez un sous-dossier depuis les actions d’un dossier. Le bouton ⋮ fonctionne aussi au toucher.', en: 'Create a subfolder from folder actions. The ⋮ button also works with touch.' },
      { fr: 'Insérez un lien Markdown HTTP(S) depuis « Lien externe » dans la barre de formatage.', en: 'Insert an HTTP(S) Markdown link with “External link” in the formatting toolbar.' },
      { fr: 'Les dictionnaires français et anglais fonctionnent ensemble et hors ligne. Choisissez-les dans Paramètres.', en: 'The French and English dictionaries work together offline. Choose them in Settings.' },
      { fr: 'La vue Tags s’affiche sans attendre les suggestions. ⋮ → Retirer de la vue ne modifie aucune note.', en: 'The Tags view appears without waiting for suggestions. ⋮ → Remove from view does not change any notes.' },
    ],
  },
  {
    version: '0.7.1',
    date: '2026-12-30',
    items: [
      {
        fr: 'À l’ouverture d’un fichier, ses dossiers se déplient et l’explorateur défile jusqu’au fichier sélectionné.',
        en: 'When you open a file, the explorer expands its folders and scrolls to the selected file.',
      },
      {
        fr: 'Les tableaux restent visibles en aperçu en direct si une ligne contient trop de cellules.',
        en: 'Tables remain visible in Live Preview when a row contains too many cells.',
      },
    ],
  },
  {
    version: '0.7.0',
    date: '2026-12-30',
    items: [
      {
        fr: 'Parcourez, modifiez, triez et exportez vos tableaux Markdown en CSV.',
        en: 'Navigate, edit, sort, and export Markdown tables as CSV.',
      },
      {
        fr: 'Activez ou désactivez les modules intégrés dans les Paramètres, sans modifier vos notes.',
        en: 'Turn built-in modules on or off in Settings without changing your notes.',
      },
      {
        fr: 'Copiez votre sélection depuis la palette pour la coller avec sa mise en forme.',
        en: 'Copy your selection from the command palette to paste it with formatting.',
      },
    ],
  },
  {
    version: '0.6.6',
    date: '2026-12-30',
    items: [
      {
        fr: 'Sur mobile, faites glisser le séparateur pour régler la largeur de la barre latérale sans modifier votre réglage sur ordinateur.',
        en: 'On mobile, drag the divider to resize the sidebar without changing your desktop setting.',
      },
    ],
  },
  {
    version: '0.6.5',
    date: '2026-12-30',
    items: [
      {
        fr: 'Les galeries comprennent « <% tp.file.folder(true) %> » de Templater : le chemin part du dossier de la note.',
        en: 'Galleries understand Templater “<% tp.file.folder(true) %>”: the path starts from the note’s folder.',
      },
    ],
  },
  {
    version: '0.6.4',
    date: '2026-12-30',
    items: [
      {
        fr: 'Les notes « .sidecar.md » du plugin Attachment Sidecar sont masquées des listes, avec une option pour les afficher.',
        en: '“.sidecar.md” notes from the Attachment Sidecar plugin are hidden from lists, with an option to show them.',
      },
      {
        fr: 'Les blocs « img-gallery » affichent une galerie des images d’un dossier, avec une visionneuse au clic.',
        en: '“img-gallery” blocks display a gallery of a folder’s images, with a viewer on click.',
      },
      {
        fr: 'Nouveau panneau Paramètres avec les nouveautés de chaque version et la fenêtre À propos.',
        en: 'New Settings panel with the release notes of each version and an About window.',
      },
    ],
  },
  {
    version: '0.6.3',
    date: '2026-12-29',
    items: [
      {
        fr: 'Les pièces jointes s’ouvrent dans la zone de note et le texte des PDF est trouvé par la recherche.',
        en: 'Attachments open in the note area and PDF text is found by search.',
      },
    ],
  },
  {
    version: '0.6.1',
    date: '2026-12-29',
    items: [
      {
        fr: 'Recherche des PDF et images par extension, avec aperçu et reconnaissance de texte locale.',
        en: 'Find PDFs and images by extension, with preview and local text recognition.',
      },
    ],
  },
  {
    version: '0.6.0',
    date: '2026-12-28',
    items: [
      { fr: 'Le nombre de notes Markdown du vault est affiché dans la barre latérale.', en: 'The vault’s Markdown note count is shown in the sidebar.' },
    ],
  },
  {
    version: '0.5.5',
    date: '2026-12-28',
    items: [
      { fr: 'Rétroliens au format Markdown pris en compte.', en: 'Markdown-style backlinks are supported.' },
      { fr: 'Nouvelle vue Tags dans la barre latérale.', en: 'New Tags view in the sidebar.' },
      { fr: 'Raccourcis affichés dans la palette de commandes.', en: 'Shortcuts shown in the command palette.' },
      { fr: 'Boutons de diagrammes dans la barre de mise en forme.', en: 'Diagram buttons in the formatting bar.' },
    ],
  },
  {
    version: '0.5.0',
    date: '2026-12-28',
    items: [
      { fr: 'Déplacer une note vers un autre dossier (Ctrl+Maj+M).', en: 'Move a note to another folder (Ctrl+Shift+M).' },
    ],
  },
  {
    version: '0.4.2',
    date: '2026-12-28',
    items: [
      { fr: 'L’éditeur draw.io officiel fonctionne hors ligne, directement dans l’application.', en: 'The official draw.io editor works offline, right inside the app.' },
    ],
  },
  {
    version: '0.4.1',
    date: '2026-12-27',
    items: [
      { fr: 'Les dessins Excalidraw intégrés aux notes s’affichent dans l’aperçu.', en: 'Excalidraw drawings embedded in notes are shown in the preview.' },
    ],
  },
  {
    version: '0.4.0',
    date: '2026-12-27',
    items: [
      { fr: 'Créer et modifier des diagrammes Excalidraw et draw.io en local.', en: 'Create and edit Excalidraw and draw.io diagrams locally.' },
    ],
  },
  {
    version: '0.3.0',
    date: '2026-12-27',
    items: [
      { fr: 'Rétroliens de la note courante.', en: 'Backlinks for the current note.' },
      { fr: 'Les modifications faites hors de l’application sont détectées.', en: 'Changes made outside the app are detected.' },
      { fr: 'Menu natif Windows en français et en anglais.', en: 'Native Windows menu in French and English.' },
      { fr: 'Ouverture rapide des notes avec Ctrl+P.', en: 'Quick note switcher with Ctrl+P.' },
      { fr: 'Affichage des notes intégrées (![[note]]).', en: 'Embedded notes (![[note]]) are displayed.' },
    ],
  },
  {
    version: '0.2.4',
    date: '2026-12-27',
    items: [
      { fr: 'Badge de version et puces/numéros mieux rendus en Live Preview.', en: 'Version badge and better bullets/numbers in Live Preview.' },
    ],
  },
  {
    version: '0.2.3',
    date: '2026-12-26',
    items: [
      { fr: 'Requêtes de tâches et vue des fichiers.', en: 'Task queries and files view.' },
    ],
  },
  {
    version: '0.2.2',
    date: '2026-12-26',
    items: [
      { fr: 'Favoris accessibles depuis la barre d’outils.', en: 'Bookmarks available from the toolbar.' },
    ],
  },
  {
    version: '0.2.1',
    date: '2026-12-26',
    items: [
      { fr: 'Correction de l’installateur Windows.', en: 'Windows installer fix.' },
    ],
  },
  {
    version: '0.2.0',
    date: '2026-12-26',
    items: [
      { fr: 'Sécurité renforcée de l’application.', en: 'Strengthened application security.' },
    ],
  },
  {
    version: '0.1.0',
    date: '2026-12-26',
    items: [
      { fr: 'Éditeur Markdown local-first avec quatre modes, dont le Live Preview.', en: 'Local-first Markdown editor with four modes, including Live Preview.' },
      { fr: 'Explorateur de fichiers, notes récentes et recherche floue (Ctrl+Maj+F).', en: 'File explorer, recent notes and fuzzy search (Ctrl+Shift+F).' },
      { fr: 'Accès au vault depuis un navigateur via le serveur Docker.', en: 'Vault access from a browser through the Docker server.' },
      { fr: 'Mises à jour automatiques de l’application.', en: 'Automatic application updates.' },
    ],
  },
];
