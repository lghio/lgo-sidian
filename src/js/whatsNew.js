// Notes de version utilisateur, bilingues (source unique du panneau « Nouveautés »).
// Règle : chaque fonctionnalité visible ajoute UNE ligne FR/EN courte et fonctionnelle
// dans l'entrée `unreleased` ; à la publication, `unreleased` devient la version + date.
// Le journal technique détaillé reste CHANGELOG.md.

export const WHATS_NEW = [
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
