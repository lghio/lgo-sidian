# PLAN — Mécanisme de requêtes `tasks` (compatible Obsidian Tasks)

> Statut : **implémenté en V1** le 27/12/2026 (lecture seule, modes lecture/split) — `src-tauri/src/core/tasks/`, `query_tasks_cmd` + `POST /api/tasks/query`, `src/js/tasks.js` ; phases 1-4 et 6 terminées, phase 5 (V1.1) restante. Attribution MIT : `THIRD_PARTY_NOTICES.md`.
> Spec de référence : [obsidian-tasks-group/obsidian-tasks](https://github.com/obsidian-tasks-group/obsidian-tasks) (branche `main`, version `8.8.0` du `package.json` au 27/12/2026).
> Documentation de référence : dossier [`docs/`](https://github.com/obsidian-tasks-group/obsidian-tasks/tree/main/docs) du dépôt (`Queries/`, `Getting Started/`, `Advanced/`, `Quick Reference.md`).
> Objectif : retrouver dans LGO Sidian le comportement du bloc de code Obsidian :

````markdown
```tasks
group by path
not done
tags include #lgo
tags include #p1
sort by created
```
````

## 1. Périmètre validé

- Le mécanisme porte **uniquement sur les lignes de tâches** Markdown extraites des notes du vault (`- [ ] ...`, `* [ ] ...`, `+ [ ] ...`, listes ordonnées, listes imbriquées).
- Les tags sont lus **uniquement sur la ligne de tâche**, jamais dans le frontmatter ni dans le reste de la note.
- Les tags sont comparés **sans tenir compte de la casse** : `tags include #lgo` matche `#lgo`, `#LGO`, `#Lgo` ; `tags include #p1` matche `#p1`, `#P1`, etc. C'est aussi le comportement de la spec Tasks (`Tags` : *matches case-insensitive*).
- Le frontmatter et le corps de la note ne produisent jamais de tâche (seuls les éléments de liste à case à cocher comptent).
- La V1 est en **lecture seule** : le bloc `tasks` liste des résultats ; un clic ouvre la note à la ligne source. La modification directe (cocher/décocher) est en V1.1.
- Aucune exécution de JavaScript arbitraire (pas de `filter by function`, pas de fonctions de tri/groupement, pas de Dataview) pour des raisons de sécurité et de portabilité.

## 2. Ce que fait réellement Obsidian Tasks (spec)

Le bloc `tasks` n'interroge pas les notes par leurs tags de frontmatter. Il **extrait les tâches Markdown** du vault, puis applique des filtres, un tri, des limites et un groupement.

| Instruction de la requête | Effet réel dans Obsidian Tasks |
|---|---|
| `not done` | Garde les tâches dont le **Status Type** est `TODO`, `IN_PROGRESS` ou `ON_HOLD` |
| `done` | Garde les tâches dont le Status Type est `DONE`, `CANCELLED` ou `NON_TASK` |
| `tags include #lgo` | Filtre les tâches dont **la ligne de tâche** contient un tag correspondant à `#lgo` (insensible à la casse, correspondance partielle, `#` optionnel à l'écriture) |
| `tags include #p1` | Second filtre, combiné en **ET** implicite avec le précédent |
| `group by path` | Regroupe les résultats par chemin de note ; un groupe par valeur de `path` |
| `sort by created` | Trie par date de création de la tâche (`➕ YYYY-MM-DD`). Ce n'est **pas** la date du fichier. Les critères de tri par défaut sont **ajoutés à la suite** (voir §2.2) |

### 2.1 Statuts et types de statut

Tasks distingue le symbole du statut (`[ ]`, `[x]`, `[/]`, `[-]`, `[~]`, etc.) de son **Status Type** :

- `TODO`, `IN_PROGRESS`, `ON_HOLD` → tâches considérées comme non terminées (`not done`) ;
- `DONE`, `CANCELLED`, `NON_TASK` → tâches considérées comme terminées (`done`) ;
- `NON_TASK` sert aux cases qui ne sont pas des tâches (listes Pro/Con, etc.) et ne doit ni générer de date `✅` ni de récurrence.

Statuts par défaut de Tasks : `[ ]` = `Todo` (`TODO`), `[x]` = `Done` (`DONE`), `[/]` = `In Progress` (`IN_PROGRESS`), `[-]` = `Cancelled` (`CANCELLED`) — seuls ces quatre symboles sont **enregistrés** par défaut. Tout autre symbole (y compris `[X]`, `[h]`, `[Q]`) passe par `bySymbolOrCreate` → `createUnknownStatus` : nom `Unknown`, type **TODO** (donc « non terminé » tant que l'utilisateur ne configure pas de statut personnalisé ; la source fait foi).

Un bug ou une incompréhension fréquente sur `done`/`not done` vient de l'ancien comportement (avant Tasks 1.23) limité à `[ ]` et `[x]` : la spec actuelle raisonne bien en **Status Types**.

### 2.2 Tri : critères par défaut toujours ajoutés

Les instructions suivantes sont **automatiquement ajoutées à la fin de toute recherche Tasks**, dans cet ordre :

```text
sort by status.type
sort by urgency
sort by due
sort by priority
sort by path
```

Conséquences :

- `sort by created` (ou n'importe quel `sort by` utilisateur) est prioritaire, puis les critères par défaut départagent les égalités ;
- l'ordre de `sort by status.type` est : `IN_PROGRESS`, `TODO`, `ON_HOLD`, `DONE`, `CANCELLED`, `NON_TASK` ;
- `sort by urgency` trie par **urgence décroissante** (score le plus élevé en premier) ;
- pour les dates (`due`, `created`, `done`, etc.) : **dates invalides d'abord**, puis dates valides de la plus ancienne à la plus récente, puis **absence de date en dernier** ;
- `reverse` sur un critère renverse ce critère (y compris l'ordre des valeurs absentes : `sort by done reverse` place les tâches sans date de fin en premier). Le mot-clé `reverse` s'applique au critère qu'il suit, pas à toute la requête ;
- plusieurs `sort by` s'empilent : le premier a la priorité la plus forte, les suivants départagent les égalités.

L'urgence Tasks est un score numérique calculé (inspiré de Taskwarrior) :

- **Due** : de `12.0` (≤ 7 jours de retard) à `8.8` (aujourd'hui) puis décroît linéairement jusqu'à `2.4` (≥ 14 jours) ; `0` si pas de date ou date invalide ;
- **Priority** : `Highest 9`, `High 6`, `Medium 3.9`, `None 1.95`, `Low 0`, `Lowest -1.8` ;
- **Scheduled** : `+5` si aujourd'hui ou avant, sinon `0` ;
- **Start** : `-3` si demain ou après, sinon `0` ;
- les dates invalides sont ignorées dans le calcul.

### 2.3 Ordre des opérations

1. Tous les filtres
2. Tri
3. `limit` (nombre total de tâches)
4. Groupement
5. `limit groups` (nombre de tâches par groupe)

Ainsi, `limit 10` limite le nombre de tâches **avant** le groupement, et `limit groups 5` limite chaque groupe **après** le groupement. `limit groups` est ignoré s'il n'y a pas de `group by`.

### 2.4 Syntaxe du bloc de requête

- Une instruction par ligne ; les lignes vides sont ignorées.
- Lignes commençant par `#` : commentaires ignorés.
- Commentaires inline `{{! ... }}` : texte ignoré dans la ligne (supprimé lors du traitement des placeholders).
- Continuation de ligne : un `\` en **dernier caractère** d'une ligne fusionne la ligne avec la suivante (les `\` et espaces autour sont compressés en un espace). `\\` en fin de ligne représente un backslash littéral.
- Les mots-clés sont insensibles à la casse (`Due BEFORE Tomorrow` = `due before tomorrow`), **sauf** les opérateurs booléens `AND`, `OR`, `NOT`, `XOR` qui doivent être en majuscules, et le contenu des regex/fonctions.
- Une instruction non comprise produit une erreur explicite avec la ligne fautive ; Tasks n'ignore pas silencieusement une instruction inconnue.
- `explain` affiche l'interprétation de la requête (filtres, dates développées, tri, groupement, requête globale), utile pour déboguer.

### 2.5 Filtres principaux de la spec

- **Statuts** : `done`, `not done`, `status.type (is|is not) (TODO|IN_PROGRESS|ON_HOLD|DONE|CANCELLED|NON_TASK)`, `status.name (includes|does not include) <texte>`, `is blocked` / `is not blocked`, etc.
- **Tags** : `has tags`, `no tags`, `tags (include|do not include) <tag>` (ou `tag (includes|does not include) <tag>`), `tags regex matches ...`.
- **Dates** (`due`, `done`, `scheduled`, `start`, `created`, `cancelled`, `happens`) :
  - `has <field> date`, `no <field> date`, `<field> date is invalid` ;
  - `<field> (on|before|after|on or before|on or after) <date>` ;
  - `<field> (in|before|after|in or before|in or after) <date range>` ;
  - `happens` combine `start`, `scheduled` et `due` : une tâche correspond si au moins une de ces dates correspond ; les dates invalides sont ignorées.
- **Priorité** : `priority is (above|below|not)? (lowest|low|none|medium|high|highest)`.
- **Récurrence** : `is recurring`, `is not recurring`, `recurrence (includes|does not include) <texte>`.
- **Texte / fichiers** : `path`, `root`, `folder`, `filename`, `heading`, `description` avec `includes` / `does not include` (insensible à la casse).
- **Sous-éléments** : `exclude sub-items`.
- **Combinaison** : les lignes sont combinées en ET implicite ; dans une même ligne, opérateurs `NOT`, `AND`, `OR`, `AND NOT`, `OR NOT`, `XOR` avec filtres entre parenthèses (ex. `(no due date) OR (due after 2021-04-04)`).
- **Limites / tri / groupe** : `limit to <n> tasks` (ou `limit <n>`), `limit groups to <n> tasks` (ou `limit groups <n>`), `sort by <propriété> [reverse]`, `group by <propriété> [reverse]`, `show group count` / `hide group count`.
- **Layout / outils** : `hide`/`show <élément>`, `short mode`/`full mode`, `view`, `preset`, `explain`, `ignore global query`. La spec inclut aussi `filter by function`, `sort/group by function` et des expressions JS.

### 2.6 Dates, tags et propriétés sur la ligne de tâche

- Dates (format strict `YYYY-MM-DD`, une date non valide existe mais est ignorée par les filtres de date et classée « invalide » au tri) :
  - `📅` due, `⏳` scheduled, `🛫` start, `➕` created, `✅` done, `❌` cancelled.
- Priorités : `🔺` highest, `⏫` high, `🔼` medium, aucune, `🔽` low, `⏬` lowest.
- Récurrence : `🔁 <règle>` (ex. `every week`).
- Dépendances / identifiants : `🆔 <id>`, `⛔ <ids>` (fonctionnalité avancée, hors V1 initiale).
- Tags : reconnus sur la ligne de tâche selon les règles Tasks (caractères autorisés plus larges qu'Obsidian : tout sauf espaces et `!@#$%^&*(),.?":{}|<>`), insensibles à la casse à la recherche. **La spec Tasks ne lit pas les tags du frontmatter pour `tags include`** (seuls des filtres/propriétés spécifiques le permettent), ce qui correspond au périmètre validé.

## 3. Décision : reprendre le code de Tasks ou l'intégrer tel quel ?

### 3.1 Licence

Obsidian Tasks est publié sous **licence MIT** (Copyright 2021 Clare Macrae, Ilyas Landikov, Martin Schenck). La réutilisation, l'adaptation et la redistribution sont autorisées, y compris commercialement, à condition de conserver la notice de copyright et la permission dans les copies/parties substantielles. Toute reprise (code, tables de règles, cas de test) devra être accompagnée d'une attribution claire dans le dépôt (`THIRD_PARTY_NOTICES.md` ou section dédiée du README).

### 3.2 Peut-on intégrer le plugin tel quel comme « extension » ?

**Non, pas sans travail d'adaptation important.** Obsidian Tasks n'est pas une extension navigateur ni un module autonome :

- c'est un **plugin Obsidian** écrit en TypeScript + Svelte, qui importe et utilise l'API `obsidian` (`Plugin`, `app.vault`, `app.metadataCache`, `app.workspace`, événements, `settings`, `addSettingTab`, CodeMirror, `window.moment`, etc.) ; le module `obsidian` est fourni à l'exécution par l'application Obsidian et n'existe pas dans LGO Sidian ;
- il suppose un **éditeur Markdown Obsidian** (Live Preview/Reading mode, CodeMirror, cache de métadonnées, liens internes, ouverture de fichiers, thème/CSS Obsidian) et un cycle de vie de plugin Obsidian ;
- son rendu et ses actions (cocher, éditer, reporters des dates, vues colonnes, barre d'outils) sont couplés à l'API Obsidian et à des composants Svelte/CSS Obsidian ;
- il embarque de nombreuses dépendances : `chrono-node` (dates en langage naturel), `rrule`, `moment`, `mustache`, `i18next`, `boon-js`, `flatpickr`, `@floating-ui/dom`, `monkey-around`, `safe-regex2`, etc. ;
- le code TypeScript représente ~2,6 M de caractères (code + tests) et le dépôt ~67 Mo (docs, assets, vaults de démonstration) d'après l'API GitHub.

Pour l'intégrer tel quel, il faudrait écrire une **couche de compatibilité Obsidian** (vault, cache de métadonnées, événements, espace de travail, stockage de réglages, `moment`, DOM/CodeMirror) et remplacer le rendu/éditeur : c'est presque un projet à part entière, fragile au moindre changement de l'API Obsidian, et difficile à maintenir lors des mises à jour upstream. L'injection de code JS (filtres/fonctions) entrerait aussi en conflit avec la politique de sécurité du projet (pas d'exécution arbitraire, CSP stricte).

### 3.3 Que dire des performances ?

- Le moteur de requêtes Tasks n'est **pas intrinsèquement lent** dans Obsidian : il s'appuie sur le cache de métadonnées d'Obsidian et un cache interne des tâches, avec mises à jour incrémentales.
- Dans LGO Sidian, l'intégration JS complète ajouterait plutôt :
  - un bundle plus gros au démarrage de la WebView (Svelte, `chrono-node`, `rrule`, `moment`, `i18next`, etc.) ;
  - un risque de **double indexation** (cache Rust existant + cache JS) ou de transfert massif des notes/tâches par IPC/HTTP vers le frontend ;
  - une mémoire supérieure dans le processus UI et un rendu DOM plus coûteux par défaut (vues colonnes, barre d'outils, réglages) ;
  - des allers-retours asynchrones Tauri/HTTP supplémentaires si le stockage reste côté Rust.
- Le cœur Rust prévu peut parser et filtrer quelques milliers de tâches en millisecondes à partir de l'index déjà présent ; il reste cohérent avec le serveur HTTP/Docker (pas de moteur JS à embarquer côté serveur) et avec le mode hors-ligne. Pour un vault courant (< quelques milliers de tâches), les deux approches seraient probablement acceptables côté vitesse brute ; la vraie différence est l'**architecture, la sécurité, la mémoire et la maintenance**.

### 3.4 Recommandation retenue : portage ciblé en Rust, source Tasks comme référence

**Option A recommandée** : ne pas importer le plugin en bloc, mais **reprendre la sémantique et les éléments réutilisables** du dépôt pour construire un moteur Rust léger et compatible sur le périmètre défini :

- s'appuyer sur la spec et sur le code source comme **référence d'implémentation** (grammaire des instructions, tables de statuts/types, barème d'urgence, ordre de tri par défaut, ordre des opérations, règles de tags et de dates) ;
- reprendre/adapter sous licence MIT les **jeux de tests et sorties approuvées** (`tests/`, exemples de doc) comme fixtures de non-régression Rust, avec attribution ;
- conserver un frontend fin (`src/js/tasks.js`) qui ne fait que du rendu DOM sécurisé et de la navigation ;
- réserver une éventuelle réutilisation de modules JS purs à un besoin précis (ex. un parseur de dates naturelles plus tard), sans embarquer le plugin ni l'API Obsidian.

Options écartées pour la V1 :

- **Option B — sous-ensemble TS compilé dans la WebView** : possible pour quelques fonctions pures, mais les modules Tasks utilisent des singletons de configuration, `GlobalFilter`, `StatusRegistry`, `moment`, des imports `obsidian`/`window.moment` et des classes couplées au rendu ; l'extraction coûte plus cher que le portage Rust pour notre périmètre.
- **Option C — plugin complet + shim Obsidian** : coût élevé, compatibilité fragile, surface de sécurité et de maintenance importante, gain fonctionnel immédiat (vues, récurrence, édition, scripting) mais disproportionné par rapport au besoin « requêtes de tâches » de LGO Sidian.

## 4. Décisions de conception

### 4.1 Sémantique des tags (validée)

- `tags include` / `tags do not include` portent **uniquement sur les tags présents sur la ligne de tâche** (jamais frontmatter ni reste de la note).
- Comparaison **insensible à la casse** (normalisation Unicode en minuscules pour la comparaison ; le texte d'origine des tags est conservé pour l'affichage).
- Préfixe `#` optionnel à l'écriture (`tags include lgo` et `tags include #lgo` sont acceptés), comme dans la spec :
  - si le `#` est fourni, la correspondance se fait sur le tag (et ses sous-tags) sans matcher un tag dont le nom contient la chaîne à une autre position (ex. `#home` matche `#home` et `#home/...` mais pas `#location/home`) ;
  - sans `#`, la correspondance est partielle (ex. `tags include foo` matche `#foo/bar` et `#foo-bar`).
- Plusieurs lignes `tags include` sont combinées en **ET** implicite : une tâche doit porter tous les tags demandés.
- Les tags du frontmatter, des titres ou du corps de la note ne sont jamais pris en compte.

### 4.2 Statuts

- V1 : implémenter les 6 Status Types et un registre de statuts par défaut aligné sur la spec (au minimum `[ ]` = `TODO`/`Todo`, `[x]`/`[X]` = `DONE`/`Done`, avec les types par défaut des symboles usuels `[/]` `IN_PROGRESS`, `[-]` `CANCELLED`, `[h]` `ON_HOLD`, `[~]`/`[Q]` `NON_TASK` à confirmer). Le comportement exact de `StatusRegistry` pour les symboles inconnus doit être repris (les symboles non configurés sont typés selon `Status.getTypeForUnknownSymbol` : `x`/`X` → `DONE`, `/` → `IN_PROGRESS`, `-` → `CANCELLED`, sinon `TODO`).
- V1.1 : configuration des statuts personnalisés (symbole, nom, type, symbole suivant) et `status.name`.
- `not done` = `TODO` + `IN_PROGRESS` + `ON_HOLD` ; `done` = `DONE` + `CANCELLED` + `NON_TASK`.

### 4.3 Dates et `created`

- `sort by created` utilise la date de création de la tâche (`➕ YYYY-MM-DD`), pas la date du fichier.
- Règles de tri des dates : invalides d'abord, valides croissantes, absentes en dernier ; `reverse` renverse tout le critère.
- Dates invalides (ex. `2022-02-30`) : reconnues comme date présente mais invalide ; ignorées par les filtres de comparaison de dates ; signalables par `<field> date is invalid`.
- **Pas de repli** sur le frontmatter `created`/`date` ni sur la date de fichier pour `created` (choix de compatibilité avec la spec). Toute extension de ce type serait une option explicite hors V1, documentée et testée séparément.

### 4.4 Écrire dans les notes ?

- **V1** : lecture seule des résultats ; clic sur une tâche → ouverture de la note à la ligne correspondante.
- **V1.1** : cocher/décocher (et éventuellement gérer les dates `✅` et la récurrence) depuis le résultat, via `save_note` avec `expectedModifiedAt` et gestion de conflit.
- Aucune exécution de JavaScript arbitraire : langage déclaratif borné uniquement.

## 5. Périmètre V1 et évolutions

### 5.1 Extraction des tâches (`core/tasks.rs`)

Parcourir les notes `.md` du vault avec les règles existantes (`vault::list_notes`, dossiers ignorés `.git`, `.obsidian`, `.trash`, `.lgo-sidian`, etc.) et extraire chaque ligne de tâche :

- reconnaître les listes Markdown : `-`, `*`, `+`, listes ordonnées `1.` / `1)`, avec indentation et citations/callouts `>` éventuels ;
- reconnaître un statut entre crochets (un caractère : `[ ]`, `[x]`, `[X]`, symboles personnalisés) ; ne pas confondre un lien ou une liste `[texte]` avec une tâche ;
- **ignorer le frontmatter YAML**, les blocs de code (``` / ~~~), y compris le bloc `tasks` lui-même ; gérer CRLF, Unicode, listes imbriquées ;
- champs extraits par tâche :
  - `relativePath`, `noteTitle`, `line` (1-based), `rawLine`, `originalMarkdown` ;
  - `listMarker`, `indentation` (pour `exclude sub-items`), `heading` (titre parent le plus proche) ;
  - `statusSymbol`, `statusName`, `statusType`, `done` (booléen dérivé des types) ;
  - `description` (texte sans les signifiants emoji ni le global filter, comme Tasks pour `description includes`), `descriptionRaw` ;
  - `tags` bruts et `tags` normalisés (minuscules Unicode ; préfixe `#` conservé ; sous-tags `/` ; tags selon les règles Tasks) ;
  - dates emoji avec état `absent | valid | invalid` : `➕ created`, `📅 due`, `⏳ scheduled`, `🛫 start`, `✅ done`, `❌ cancelled` ;
  - `priority` (`highest|high|medium|none|low|lowest`) et booléen de présence ; gérer les variantes d'emoji avec/sans sélecteur de variation Unicode ;
  - `recurrence` (présence + règle si parsable), `isRecurring` ;
  - `id` / `dependsOn` (extraction V1.1 pour les filtres correspondants), `blockLink` si présent.
- Les lignes du frontmatter et le reste de la note ne produisent jamais de tâche.

### 5.2 Langage de requête V1

Parser ligne par ligne, mots-clés insensibles à la casse, avec :

- gestion de `\` de continuation, des commentaires `#` et des commentaires inline `{{! ... }}` ;
- messages d'erreur localisés avec la ligne en cause ; une requête en erreur n'affiche pas de résultats partiels silencieux ;
- `explain` (V1, utile au débogage) : explication textuelle des filtres/tri/groupement, avec dates résolues ;
- limites de robustesse : longueur max du bloc de requête, nombre max de lignes, nombre max de résultats avec plafond dur (ex. 2000) et message indiquant le total (« X sur Y tâches ») ; pas de regex ni de fonctions en V1.

#### Filtres V1

- Statuts :
  - `done`, `not done` (selon les Status Types ci-dessus) ;
  - `status.type is <type>`, `status.type is not <type>` (valeurs casse-insensible : `TODO`, `IN_PROGRESS`, `ON_HOLD`, `DONE`, `CANCELLED`, `NON_TASK`).
- Tags (uniquement ligne de tâche, insensibles à la casse) :
  - `has tags`, `no tags` ;
  - `tags include <tag>`, `tags do not include <tag>` (alias `tag includes` / `tag does not include`) ;
  - règles de correspondance : voir §4.1 et §2.6 (préfixe `#` optionnel, correspondance partielle, sous-tags ; tests dédiés).
- Texte / fichiers (insensibles à la casse) :
  - `path includes <texte>`, `path does not include <texte>` (chemin relatif, avec `.md`) ;
  - `root includes/does not include`, `folder includes/does not include`, `filename includes/does not include` ;
  - `heading includes <texte>`, `heading does not include <texte>` (titre le plus proche au-dessus de la tâche ; `does not include` matche aussi les tâches sans titre) ;
  - `description includes <texte>`, `description does not include <texte>` (description sans signifiants emoji).
- Priorité : `priority is (above|below|not)? (lowest|low|none|medium|high|highest)` (ordre : highest > high > medium > none > low > lowest).
- Dates (`due`, `created`, `scheduled`, `start`, `done`, `cancelled`) :
  - `has <field> date`, `no <field> date`, `<field> date is invalid` ;
  - `<field> on|before|after|on or before|on or after <date>` ;
  - dates absolues `YYYY-MM-DD` et relatives simples `today`, `tomorrow`, `yesterday` en V1 ;
  - `happens has/no date` et `happens on|before|after|on or before|on or after <date>` (combine `start`, `scheduled`, `due`) ;
  - V1.1 : plages de dates (`YYYY-MM-DD YYYY-MM-DD`, `last|this|next week|month|quarter|year`, `YYYY-Www`, `YYYY-mm`, `YYYY-Qq`, `YYYY`), dates en langage naturel (`next monday`, `in two weeks`, etc. façon `chrono-node`), options `in|in or before|in or after`.
- Récurrence : `is recurring`, `is not recurring` (V1 : détection de `🔁` et règle parsable ; le calcul des occurrences est hors V1).
- Sous-éléments : `exclude sub-items` (V1.1 ou V1 selon coût ; extraction de l'indentation déjà prévue).
- Booléens : V1.1 (opérateurs `AND`, `OR`, `NOT`, `AND NOT`, `OR NOT`, `XOR` en majuscules, filtres parenthésés sur une même ligne ; en V1 les lignes restent combinées en ET implicite).

#### Groupement V1

- `group by path` (obligatoire au périmètre de référence ; en-tête = chemin de note cliquable) ;
  - **Précision source** : le libellé du groupe `path` est le chemin **sans** `.md` (`PathField.grouper` → `task.path.replace('.md', '')`), alors que le filtre `path includes` cherche dans le chemin **avec** `.md` (`PathField.value` → `task.path`) ; de même `group by filename` affiche `[[Note]]` sans extension (triable par `sort by filename` avec `.md`), `group by backlink` affiche `[[Note]]` ou `[[Note#Heading|Note > Heading]]` ;
- `group by filename`, `group by folder`, `group by heading`, `group by status`, `group by status.type`, `group by priority`, `group by urgency`, `group by recurring`, `group by recurrence`, `group by tags`, `group by backlink`, `group by root`, `group by due`, `group by done`, `group by scheduled`, `group by start`, `group by created`, `group by cancelled`, `group by happens` (livrés V1) ;
- `reverse` sur les en-têtes de groupe uniquement (ne change pas l'ordre des tâches dans le groupe, qui dépend du tri) ;
- plusieurs `group by` empilés = groupes imbriqués (h4/h5/h6) dans l'ordre des lignes ; le premier est le niveau le plus haut ;
- ordre des groupes selon la propriété (pour `path` : ordre alphabétique ; pour `status.type` : `IN_PROGRESS`, `TODO`, `ON_HOLD`, `DONE`, `CANCELLED`, `NON_TASK`) ;
- `show group count` / `hide group count` (V1.1 simple) ;
- pas de groupement par défaut : liste à plat si aucun `group by`.

#### Tri V1

- `sort by <propriété> [reverse]` :
  - `created`, `due`, `scheduled`, `start`, `done`, `cancelled`, `happens` (dates) ;
  - `status.type`, `status`, `priority`, `urgency` ;
  - `path`, `filename`, `heading`, `description`, `tag` (index optionnel `sort by tag 2` en V1.1) ;
  - `recurring` (V1.1).
- Règles de tri : voir §2.2 (notamment dates invalides d'abord, valides croissantes, absentes en dernier ; `reverse` renverse le critère ; urgence décroissante ; ordre `status.type`).
- **Toujours ajouter les critères par défaut** en fin de liste : `status.type`, `urgency`, `due`, `priority`, `path`. Les critères utilisateur passent devant.
- Départage final interne déterministe (`relativePath`, puis `line`) en plus de `path` si deux tâches sont encore à égalité, pour un résultat stable.
- Tri stable et déterministe pour un même vault.

#### Limites

- `limit to <n> tasks` / `limit <n>` (total, après tri, avant groupement) ;
- `limit groups to <n> tasks` / `limit groups <n>` (par groupe, après groupement ; ignoré sans `group by`) ;
- défaut : pas de limite utilisateur (comme Tasks), mais plafond dur de sécurité (ex. 2000) avec `truncated` et total « affichés sur trouvés ».

### 5.3 Hors périmètre V1 / V1.1

- **Toujours hors périmètre** : `filter by function`, `sort by function`, `group by function`, expressions JS/Dataview, exécution de code arbitraire ; lecture des tags de frontmatter pour `tags include` (hors sujet) ; vues colonnes/Kanban, barre d'outils copier/filtrer, mode arbre complet, édition/poste de tâches dans le bloc V1.
- **Hors périmètre V1, envisageable V1.1+** :
  - filtres booléens `AND`/`OR`/`NOT`/`XOR` entre parenthèses ;
  - plages de dates, dates naturelles étendues (`chrono-node`), `happens` complet ;
  - statuts personnalisés configurables et `status.name` ;
  - placeholders `{{query.file.path}}`, `{{query.file.pathWithoutExtension}}`, `root`, `folder`, `filename`, `filenameWithoutExtension` ;
  - global query/global filter/presets/query file defaults/`ignore global query` ;
  - récurrence avancée (règle complète, génération de la prochaine occurrence, `on completion`) ;
  - dépendances (`🆔`, `⛔`, `is blocked`, `is blocking`, `has id`, `no id`) ;
  - layout `hide`/`show`, `short mode`, `full mode`, `view`, `explain` enrichi, `show group count` si non retenu en V1 ;
  - regex `regex matches` / `regex does not match` (également coûteux/risqué sans encadrement) ;
  - édition directe cocher/décocher, sidebar/modale « Create or edit Task », Live Preview widget ;
  - watcher temps réel des modifications externes (réindexation à l'ouverture/CRUD/réindexation manuelle ; V1.1 : diff mtime/taille).

## 6. Architecture proposée

### 6.1 Cœur Rust partagé (`src-tauri/src/core/`)

- Nouveau module `tasks.rs` (ou dossier `core/tasks/` avec `model.rs`, `parse.rs`, `status.rs`, `query.rs`, `sort.rs`, `group.rs`, `urgency.rs`, `tests/` si le volume le justifie) :
  - extraction des tâches et tags de ligne ;
  - registre de statuts et types ;
  - parsing de la requête (continuations, commentaires, placeholders) ;
  - évaluation filtres / tri / urgence / groupement / limites ;
  - types sérialisés `camelCase` :
    - `TaskQueryResult { groups, total, totalBeforeLimit, shown, truncated, warnings, explanation? }` ;
    - `TaskGroup { key, label, path?, children?, tasks, count, totalInGroup? }` (ou structure aplatie avec niveau) ;
    - `TaskItem { relativePath, line, description, statusSymbol, statusType, done, tags, priority, dates: { created, due, scheduled, start, done, cancelled }, heading?, isRecurring, rawLine }` ;
    - `QueryWarning { line, message }` / `QueryError`.
- Réutiliser `vault::is_ignored_name` / `list_notes`, `note::read_note`, et déplacer/partager `strip_frontmatter` de `render.rs` dans un helper commun si nécessaire.
- Ajouter le module dans `core.rs` sans aucune dépendance Tauri (utilisable par le serveur HTTP).
- Attribution MIT et fixtures reprises de Tasks le cas échéant.

### 6.2 Index des tâches

- Cache dérivé en mémoire dans `AppState` (même principe que l'index de recherche, sans nouvelle base SQLite en V1) :
  - construit à l'ouverture du vault ou paresseusement à la première requête ;
  - contient pour chaque note ses tâches parsées (lignes de tâches uniquement) et métadonnées de fichier (path, filename, heading courant) ;
  - mis à jour de façon incrémentale après `create_note`, `save_note`, `delete_note` et à la réindexation manuelle ;
  - vidé lors d'un changement de vault (`replace_root`) selon le même ordre de verrous racine → index que l'index de recherche ;
  - les requêtes s'exécutent sous `with_root` et respectent `expectedRoot` (`VAULT_CHANGED`).
- Limite connue et assumée : pas de watcher ; une modification externe est visible après réouverture/réindexation (ou V1.1 : rafraîchissement par diff de mtime/taille).
- Évolution possible V2 : tables SQLite dans l'index existant si le coût mémoire ou le volume du vault le justifie.

### 6.3 API (contrat dual Tauri / HTTP)

- Tauri : `query_tasks_cmd({ query, expectedRoot? })` → `TaskQueryResult`.
- HTTP : `POST /api/tasks/query` avec `{ "query": "..." }` → `TaskQueryResult` (authentifié par le middleware Bearer existant).
- Optionnel V1.1 : `GET /api/tasks/tags` / commande d'autocomplétion des tags.
- `src/js/transport.js` : ajouter `queryTasks(query, expectedRoot)` avec branche `invoke` / `fetch`.
- Validation stricte côté Rust : requête non vide, bornes de taille, aucun chemin fourni par le client (toujours relatif au vault courant), dates/parseurs robustes.

### 6.4 Rendu frontend

- Nouveau module `src/js/tasks.js` (helpers purs testables) :
  - détection des blocs de code dont le langage est `tasks` dans le HTML de rendu ;
  - appel `queryTasks` avec debounce/annulation par époque de vault et jeton de sélection ;
  - construction du DOM **uniquement avec `textContent` / `createElement`** (jamais d'HTML injecté depuis une note, un tag, un chemin ou une requête) ;
  - rendu des groupes (titres, imbrication, compteurs), des tâches (case visuelle, description, tags, dates, priorité), état vide, chargement, erreurs/warnings, total « X sur Y » ;
  - chaque résultat : lien vers la note/ligne (ou clic sur la ligne) → ouverture de la note à la ligne cible.
- `src/js/main.js` :
  - après `renderMarkdown`, hydrater les blocs `tasks` du panneau preview ;
  - ajouter une ouverture de note à une ligne donnée en réutilisant le flux de sauvegarde/sélection sûre (`selectNoteSafely`, jeton, `dirty`) ;
  - rafraîchir les blocs `tasks` après sauvegarde/création/suppression ou changement de vault.
- `src/js/livePreview.js` :
  - V1 : support dans les modes `view` et `split` (preview) ;
  - V1.1 : widget Live Preview pour un bloc `tasks` hors curseur (le curseur dans le bloc réaffiche la source), avec rafraîchissement asynchrone sécurisé et le même rendu DOM.
- `src/js/messages.js` + `src/js/i18n.js` : libellés FR/EN (résultat vide, erreur de requête, chargement, warning, « X sur Y tâches », compteurs de groupe).
- `src/css/style.css` : styles des groupes, lignes de tâches, cases, états chargement/erreur, responsive mobile.

## 7. Fichiers probablement touchés

| Fichier | Rôle |
|---|---|
| `src-tauri/src/core/tasks.rs` (ou `core/tasks/`) | Extraction, statuts, parsing de requête, filtres, tri, urgence, groupement, limites, types ; tests unitaires |
| `src-tauri/src/core.rs` | Déclaration module + cache/index dans `AppState` |
| `src-tauri/src/lib.rs` | Commande `query_tasks_cmd`, mise à jour de l'index sur CRUD, enregistrement commande |
| `src-tauri/src/bin/server.rs` | Route `POST /api/tasks/query`, mise à jour de l'index sur CRUD |
| `src/js/transport.js` | `queryTasks` dual Tauri/HTTP |
| `src/js/tasks.js` (nouveau) | Hydratation des blocs `tasks`, groupement DOM, helpers purs |
| `src/js/main.js` | Branchement preview + navigation vers une note/ligne |
| `src/js/livePreview.js` | Widget Live Preview `tasks` (phase ultérieure) |
| `src/js/messages.js`, `src/css/style.css` | i18n FR/EN + styles |
| `tests/tasks.test.mjs` (nouveau) | Tests JS helpers/rendu sûr/contrat |
| `tests/api.test.mjs` | Test HTTP sur fixture isolée uniquement |
| `THIRD_PARTY_NOTICES.md` (nouveau) | Attribution MIT pour toute reprise de code/tables/tests Obsidian Tasks |
| `CONTEXT.md`, `STACK.md`, `CHANGELOG.md` | Documentation après implémentation |

## 8. Phases de réalisation

- [x] **Phase 0 — Cadrage (validé)**
  - [x] Périmètre : uniquement les lignes de tâches ; tags de note/frontmatter exclus.
  - [x] Tags `#P1` / `#LGO` comparés sans tenir compte de la casse.
  - [x] Référence : spec officielle Obsidian Tasks (`main`, v8.8.0).
  - [x] Décision : portage ciblé Rust, source Tasks comme référence (pas d'intégration du plugin complet) ; attribution MIT.
  - [x] Valider les statuts par défaut retenus pour la V1 (symboles/types par défaut) et le périmètre exact V1 vs V1.1 (booléens, plages de dates).
    - Statuts retenus (source fait foi) : registre par défaut = `' '` Todo/TODO, `x` Done/DONE, `/` In Progress/IN_PROGRESS, `-` Cancelled/CANCELLED. Tout symbole inconnu (dont `X`, `h`, `Q`) = `Unknown`/TODO via `bySymbolOrCreate` → `createUnknownStatus`. `not done` = TODO+IN_PROGRESS+ON_HOLD, `done` = DONE+CANCELLED+NON_TASK.
    - Livrés en V1 finalement : booléens `AND`/`OR`/`NOT`/`XOR` (majuscules, parenthèses, précédence NOT > AND > XOR > OR), `exclude sub-items`, `show/hide group count`, `explain`. Restent en V1.1 : plages de dates, dates naturelles, statuts personnalisés, `status.name`, placeholders.
- [x] **Phase 1 — Extraction des tâches et statuts**
  - Parser lignes de tâches (tous marqueurs de liste, indentation, callouts), statuts/types, tags (bruts + normalisés minuscules), dates emoji avec état valide/invalide/absent, priorités, titres parents (ATX + setext), récurrence simple, block links, `🆔`/`⛔`, `🏁`.
  - Ignorer frontmatter et blocs de code ``` / ~~~ (y compris les blocs `tasks`), gérer CRLF, BOM, Unicode, sous-tags, sélecteurs de variation d'emoji (VS16).
  - Tests unitaires Rust sur fixtures texte (dont cas repris/adaptés de Tasks), équivalence `#P1`/`#p1` et `#LGO`/`#lgo`.
- [x] **Phase 2 — Moteur de requête V1**
  - Parser les instructions (lignes, continuations `\`/`\\`, commentaires `#` et `{{! }}`, erreurs par ligne), `explain`, limites (8000 caractères, 100 lignes, plafond dur 2000).
  - Implémenter filtres, tri + critères par défaut, urgence (barème exact `Urgency.ts`), groupement multi-niveaux, `limit`/`limit groups`, ordre des opérations (filtres → tri → limit → groupement → limit groups).
  - Tests unitaires Rust couvrant chaque instruction, l'ordre par défaut, `sort by created`, dates invalides/absentes, `reverse`, statuts, tags, urgence aux bornes, erreurs.
- [x] **Phase 3 — Index + API**
  - Cache `AppState`/`ServerState` (même discipline racine→index que la recherche), cycle de vie vault/CRUD/réindexation, verrouillage `expectedRoot`.
  - Commande Tauri `query_tasks_cmd` + route `POST /api/tasks/query` + `queryTasks` dans `transport.js`.
  - Tests Rust d'index/cycle de vie + test HTTP sur fixture isolée (auth, 400+ligne, CRUD refresh).
- [x] **Phase 4 — Rendu preview (`view` / `split`)**
  - Hydratation DOM sûre des blocs `tasks` (`pre > code.language-tasks`), groupes h4/h5/h6, compteurs, états vide/chargement/erreur, i18n FR/EN, CSS.
  - Clic résultat → ouverture de la note à la ligne (via `selectNoteSafely` + `moveToLine`, sans perte de note dirty) ; rafraîchissement après sauvegarde/suppression/changement de langue.
  - Tests JS (helpers purs, rendu sans HTML injecté, contrats transport) ; validation manuelle navigateur/WebView2 restante.
- [ ] **Phase 5 — Live Preview et confort (V1.1)**
  - Widget `tasks` en Live Preview hors curseur.
  - Plages de dates (`YYYY-MM-DD YYYY-MM-DD`, `last|this|next week|month|quarter|year`), dates naturelles (`chrono-node`), statuts personnalisés, placeholders, `status.name`, `recurrence regex matches`.
  - Option cocher/décocher depuis le résultat avec gestion de conflit (dates `✅`/`❌`, récurrence à définir).
- [x] **Phase 6 — TNR et documentation**
  - `npm test` (build + tests JS + tests Rust lib), tests serveur `--features server` (7/7), `cargo check --all-targets`.
  - Vérifier l'attribution MIT et les notices (`THIRD_PARTY_NOTICES.md`).
  - Mise à jour `CONTEXT.md`, `STACK.md`, `CHANGELOG.md`.

## 9. Tests et critères d'acceptation

### Tests prévus

- **Rust — extraction** : lignes de tâches uniquement, faux positifs dans blocs de code et frontmatter, listes ordonnées/imbriquées, CRLF, Unicode, tags et sous-tags, dates valides/invalides/absentes, priorités, `🔁`, `#P1`/`#p1`/`#LGO`/`#lgo`.
- **Rust — requête** : `not done`/`done` selon Status Types (`IN_PROGRESS`, `ON_HOLD` inclus dans `not done` si statuts configurés), `tags include`/`do not include` (cas limites `#home` vs `#location/home`, tags de note ignorés), filtres texte/priorité/dates, commentaires, continuation `\` et `\\`, `explain`, erreurs de syntaxe.
- **Rust — tri/groupement** : critères par défaut toujours ajoutés après `sort by created`, ordre `status.type`, tri des dates (invalide → valide croissant → absent), `reverse` (absent en premier), stabilité, tri multi-critères, urgence (table de barème), `group by path` + groupes imbriqués + `reverse`, `limit` avant groupement et `limit groups` après, ordre des opérations.
- **Rust — fixtures Tasks** : cas choisis dans les tests/sorties approuvées du dépôt (avec attribution MIT) pour verrouiller la compatibilité.
- **JS** : helpers de rendu (échappement, groupes, compteurs), états vides/erreurs, annulation des requêtes, contrat `transport.js`.
- **HTTP** : requête sur vault fixture isolé (jamais le vault personnel), authentification Bearer, 400 sur requête invalide.
- **Manuel** : WebView2 desktop + Docker/Android (lecture, clic vers note/ligne, mode split, mode live V1.1).

### Critère d'acceptation principal

Avec un vault de test contenant des tâches dans plusieurs notes :

````markdown
```tasks
group by path
not done
tags include #lgo
tags include #p1
sort by created
```
````

doit afficher :

- uniquement les tâches non terminées (Status Types `TODO`, `IN_PROGRESS`, `ON_HOLD`) portant `#lgo` et `#p1` **sur leur ligne de tâche** ;
- regroupées par note (chemin), groupes ordonnés alphabétiquement ;
- triées par date de création (`➕`) croissante en priorité, puis par les critères par défaut Tasks (`status.type`, `urgency`, `due`, `priority`, `path`), avec les dates invalides d'abord et les tâches sans date en dernier ;
- avec un état vide explicite si aucune tâche ne correspond.

Vérifications de casse et de périmètre :

- une tâche `- [ ] Faire X #LGO #P1` doit apparaître dans la requête ci-dessus (tags en majuscules) ;
- une tâche `- [ ] Faire Y #lgo #p1` doit aussi apparaître ;
- une tâche `- [ ] Faire Z #lgo` ne doit **pas** apparaître (il manque `#p1`) ;
- une ligne de tâche sans tag dont la note porte `tags: [lgo, p1]` en frontmatter ne doit **pas** apparaître ;
- une tâche terminée `- [x] ... ✅ 2026-01-01` ou `- [-] ...` ne doit pas apparaître avec `not done`.

### Exemple de vérification de l'ordre par défaut

Avec deux tâches même date `➕`, même statut `TODO`, sans date `due`, même priorité, dans la même note : l'ordre doit être départagé par `urgency`, puis `due`, puis `priority`, puis `path` ; si tout est égal, par la ligne source. Avec des urgences différentes (ex. échéance proche vs lointaine), la plus urgente doit passer avant malgré un `➕` identique, car les critères par défaut sont ajoutés après le tri utilisateur.

## 10. Sécurité et contraintes du projet

- **Aucune exécution de code** dans les blocs de requête : langage déclaratif uniquement ; `filter/sort/group by function`, regex non encadrées et scripts sont hors périmètre.
- **Aucune injection HTML** : descriptions, titres, tags et chemins rendus via `textContent`/nœuds DOM ; le rendu comrak reste `unsafe_ = false`.
- **Vault inchangé par les requêtes** : lecture seule ; écritures uniquement via les chemins atomiques existants en V1.1.
- **Chemins** : toujours relatifs au vault courant, validés côté Rust, dossiers ignorés respectés.
- **Confidentialité** : tests et fixtures uniquement sur des vaults isolés (`LGO_SIDIAN_TEST_URL`), jamais sur le vault personnel.
- **Bornes** : taille de requête, nombre de lignes de requête, nombre de résultats et taille des descriptions plafonnés.
- **Concurrence** : respecter l'ordre de verrous racine → index et invalider le cache lors d'un `replace_root`.
- **Licence** : attribution MIT conservée pour toute reprise de code, table de règles ou cas de test d'Obsidian Tasks.

## 11. Risques et points à trancher

- **Fidélité vs simplicité** : le périmètre V1 est un sous-ensemble volontaire de la spec ; documenter clairement les instructions non supportées (message explicite) plutôt que de produire un résultat partiel trompeur.
- **Statuts par défaut** : figer la table V1 (symboles/types) et vérifier le comportement des symboles inconnus par rapport à `Status.getTypeForUnknownSymbol` / `Status.createUnknownStatus` ; décider si les statuts personnalisés arrivent en V1.1.
- **Tags** : verrouiller les cas limites de correspondance partielle (`#home` vs `#location/home`, `foo` vs `#foo/bar`), et l'usage d'Unicode pour la casse (ex. `İ`, `ß`) pour rester cohérent et testable.
- **Dates** : décider quelles dates relatives V1 (`today`/`tomorrow`/`yesterday`) et si les plages/`chrono-node` valent le coût en V1.1 ; rejeter proprement les dates invalides sans casser le filtre.
- **Performance UI** : plafonner le rendu et ne pas rafraîchir tous les blocs `tasks` à chaque frappe ; hydrater à la demande et annuler les requêtes obsolètes.
- **Code source Tasks** : ne pas copier de code sans vérifier ses dépendances (`obsidian`, `moment`, `Config`, `StatusRegistry`, singletons) ; privilégier une réécriture Rust fidèle et des fixtures de test.
