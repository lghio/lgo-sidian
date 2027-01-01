# OCR local — lot B

## État exact

L’inférence ONNX réelle est maintenant implémentée derrière la feature Cargo
optionnelle `ocr-onnx` (`ort` 2.0.0-rc.10, chargement dynamique). Le build par
défaut n’embarque ni `ort`, ni runtime, ni poids et fonctionne sans modèle. Le
provider produit une détection DB par composantes connectées/boîtes, puis exécute
la reconnaissance CTC. La paire vérifiée a été exécutée sur Windows avec ONNX
Runtime 1.22.0 et une image synthétique locale. **Le 2027-01-01, le build
`server,ocr-onnx` et le test Docker isolé ont aussi réussi sur Linux x64 avec le
runtime Microsoft officiel 1.22.0 ; cela ne valide pas la qualité OCR générale.**

Les deux graphes ont été téléchargés au préalable dans `%TEMP%`, leurs SHA-256 ont
été comparés octet pour octet aux empreintes demandées, puis les I/O ont été
inspectées via ONNX Runtime et un smoke test Rust. Aucun poids binaire n’est
stocké dans Git. Aucun téléchargement n’a lieu au démarrage.

## Bundle, sources et licence

| Fichier local | Source primaire (commit épinglé) | SHA-256 |
| --- | --- | --- |
| `det.onnx` | [PaddlePaddle/PP-OCRv5_mobile_det_onnx](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx/resolve/e6f4fa85f00e168c862bc462aebca69eef9b3d3d/inference.onnx) — `e6f4fa85f00e168c862bc462aebca69eef9b3d3d` | `a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d` |
| `rec.onnx` | [PaddlePaddle/latin_PP-OCRv5_mobile_rec_onnx](https://huggingface.co/PaddlePaddle/latin_PP-OCRv5_mobile_rec_onnx/resolve/89d3a50e2c27e2e7cceeab0e944c25c807d5db4f/inference.onnx) — `89d3a50e2c27e2e7cceeab0e944c25c807d5db4f` | `7888113072263cb471b93f66dd5e2ad70548dc526fa1ace760d0d973dd121498` |
| `rec-inference.yml` | [configuration reconnue](https://huggingface.co/PaddlePaddle/latin_PP-OCRv5_mobile_rec_onnx/resolve/89d3a50e2c27e2e7cceeab0e944c25c807d5db4f/inference.yml) — même commit que `rec.onnx` | `0bbe984570f597af3638e50bdf2e8276f3ab26a61966096538b3b0d1849f5c84` |

Les deux fiches Hugging Face déclarent **Apache-2.0** (`license: apache-2.0`).
La configuration et le décodeur amont sont ceux de
[PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) (licence Apache-2.0) ;
les métadonnées ONNX ont été vérifiées sur les octets des graphes cités. `ort`
est MIT OR Apache-2.0. La présence de la feature ne redistribue aucun modèle.

Acquisition strictement opt-in, écriture atomique et empreintes obligatoires. Exemple fictif : les chemins absolus sont construits sous le répertoire temporaire système et le vault de fixture est créé avant l’appel, comme l’exige le script :

```powershell
$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ('lgo-ocr-' + [Guid]::NewGuid().ToString('N'))
$fixtureVault = Join-Path $fixtureRoot 'vault'
$fixtureModels = Join-Path $fixtureRoot 'models'
New-Item -ItemType Directory -Path $fixtureVault -Force | Out-Null
node scripts/download-ocr-models.mjs --target $fixtureModels --vault $fixtureVault
```

Le script exige aussi `--vault <racine-absolue-du-vault>` et refuse une cible
dans le dépôt ou dans cette racine, y compris après résolution des liens
symboliques. Les poids et le YAML ne doivent être placés ni dans
Git, ni dans le contexte Docker, ni dans une image ou archive de release.
`.gitignore` et `.dockerignore` excluent les dossiers OCR et extensions de modèles.

## Signatures réellement observées et prétraitement

Les deux modèles ont exactement une entrée float nommée `x` et une sortie float
nommée `fetch_name_0`. Les axes dynamiques sont vérifiés au chargement contre les
empreintes :

| Graphe | Entrée | Sortie |
| --- | --- | --- |
| Détection | `[N, 3, H, W]` | `[N, 1, H', W']` (carte DB) |
| Reconnaissance latine | `[N, 3, 48, W]` | `[N, T, 838]` (scores CTC) |

Prétraitement et post-traitement déduits du `inference.yml` épinglé et implémentés :

- Détection : image BGR `/255`, moyenne ImageNet `[0.485, 0.456, 0.406]`, écart-type
  `[0.229, 0.224, 0.225]`, côté long ramené à 960, dimensions multiples de 32 ;
  `DBPostProcess` seuil 0,3 / boîte 0,6 / ratio d’expansion 1,5 / maximum 1000.
  L’entrée commune actuelle est une image Gray8 : son intensité est répliquée sur
  les trois plans BGR avant normalisation. Les zones DB sont des composantes
  8-voisines, converties en rectangles alignés sur les axes (pas en quadrilatères
  inclinés).
- Reconnaissance : crop de la boîte, redimensionnement en hauteur 48, padding à
  zéro après normalisation jusqu’à `[1,3,48,320]`, `BGR` gris répliqué et
  `(pixel/255 - .5)/.5`.
  Le dictionnaire du YAML vérifié contient 836 caractères ; classes CTC :
  blanc `0`, caractères `1..=836`, espace `837`. Décodage argmax CTC avec fusion
  des répétitions et suppression du blanc. Anglais/français annoncés.

Le provider vérifie les empreintes au chargement, limite l’entrée par les plafonds
existants, vérifie annulation/délai avant et pendant chaque `RunOptions`, et arrête
une session ONNX en cours sur timeout/cancel. Les traitements restent séquentiels
par vault. L’erreur ONNX est typée et le statut expose uniquement la raison
(`ocr_models_missing`, `ocr_models_invalid`, `ocr_runtime_missing`, etc.), jamais
le chemin. Des modèles configurés et invalides ne provoquent pas un repli silencieux
vers Windows : Windows.Media.Ocr est conservé lorsque aucun dossier ONNX n’est
configuré. Le texte natif PDF est extrait indépendamment et n’est jamais masqué
par une indisponibilité OCR.

## Runtime local et Docker

`ort` est compilé avec `load-dynamic`, lié à la famille ONNX Runtime 1.22. Le
runtime système n’est ni téléchargé par Cargo ni embarqué. Configurer
`ORT_DYLIB_PATH` vers un chemin absolu :

- Windows : `onnxruntime.dll` (x64), par exemple une copie installée localement ;
- Linux : `libonnxruntime.so` (x64), dans un répertoire lisible par le processus.

Sans variable, le nom standard est recherché dans le dossier de l’exécutable puis
dans le chemin du chargeur système. Le binaire d’exécution doit rester compatible
avec ONNX Runtime 1.22. `LGO_SIDIAN_OCR_MODELS_DIR` pointe vers le dossier contenant
les trois fichiers ci-dessus. Les deux variables sont lues au lancement ; la valeur
vide de `LGO_SIDIAN_OCR_MODELS_DIR` signifie « non configuré ».

Docker local — exemple fictif de variables, à adapter à une fixture isolée :

```dotenv
LGO_SIDIAN_OCR_ONNX=true
LGO_SIDIAN_OCR_MODELS_HOST=/chemin/host/ocr-models
LGO_SIDIAN_OCR_MODELS_DIR=/app/ocr-models
LGO_SIDIAN_ORT_RUNTIME_HOST=/chemin/host/ort-runtime
ORT_DYLIB_PATH=/app/ort-runtime/libonnxruntime.so
```

Les volumes modèles/runtime sont montés en lecture seule (`ro`), hors Git et hors
image. Le build par défaut laisse `LGO_SIDIAN_OCR_ONNX=false` et les chemins vides ;
le service démarre alors sans OCR sur Linux, texte PDF natif compris. Docker ne
télécharge ni ne copie les poids ou le runtime. L’activation ONNX est réservée à une
fixture Docker isolée : le test du 2027-01-01 a utilisé ces montages `ro` et le
runtime Microsoft Linux x64 officiel 1.22.0, sans modifier le Docker local courant
ni le montage personnel. Le contrôle `/api/ocr/status` de `rebuild_local_docker.ps1`
utilise un Bearer depuis les variables d’environnement du processus, sans lecture de
`.env` ni journalisation du token.

## Contrats et limites conservés

- `core/ocr.rs` n’importe pas Tauri ; `get_ocr_status_cmd` et
  `GET /api/ocr/status` partagent le même payload additif.
- Mock synthétique, `OcrProvider`, index SQLite v4 avec texte natif/OCR séparés,
  score OCR inférieur, cache dérivé, rejet des résultats périmés et migrations
  restent inchangés.
- Les XObjects PDF décodés sont dédupliqués par BLAKE3 exact (dimensions + pixels
  Gray8) pendant un même document : l’inférence est réutilisée, mais le texte est
  conservé pour chaque page qui référence l’image.
- Le texte natif PDF continue à être indexé sans modèle. Seuls PNG/JPEG/BMP/GIF/WebP
  et XObjects PDF décodables déjà extraits sont candidats OCR ; pas de rasterisation
  complète de pages, XObjects JPX/JBIG2/CCITT ignorés. Limites PDF confirmées dans
  `attachment_text.rs` : 500 pages maximum, 8 Mio décompressés par flux, 100 000
  caractères indexés ; un PDF chiffré est refusé (`pdf_encrypted`) et non indexé.
- Aucun format propriétaire, aucune requête réseau au runtime, aucun changement
  aux notes Markdown, à l’updater ou aux quatre modes éditeur.

## Validation / restant

### Preuves du test Docker isolé du 2027-01-01

Les preuves non sensibles fournies par le parent établissent **uniquement pour cette
fixture Docker isolée**, sans chemin local ni contenu de vault personnel :

- build serveur avec les features `server,ocr-onnx` : **PASS** ;
- runtime Microsoft ONNX Runtime **Linux x64 officiel 1.22.0** ; `ldd` dans le
  conteneur sans dépendance manquante ;
- `GET /api/ocr/status` : `engine: "onnx"`, langues `en`/`fr`, sans `reason` ;
- PNG synthétique de fixture Docker isolée : texte OCR non vide, recherche HTTP
  sur un terme OCR avec résultat `kind: "image"` et **`ocr: true`**, sans conserver
  de nom de fichier ni de compte de caractères/termes propre à l’image d’origine ;
- compteurs finaux `ocrPending`, `ocrFailed`, `pdfPending` et `pdfFailed` tous à
  **zéro**, `ocrUnavailable: false` ;
- image source et copie inchangées avant/après, comparées par SHA-256.

Ces preuves valident le chargement du runtime, l’inférence effective sur cette
image, l’indexation et la recherche. **La qualité OCR générale n’est PAS validée.**
En particulier, les glyphes blocs `TDWI` des fixtures PNG/PDF scanné ont été
reconnus **`ll`**, et non `TDWI` ; une recherche `TDWI` sur le PNG ne prouve donc
pas une reconnaissance OCR de ce mot (le nom de fichier peut produire le résultat
avec `ocr: false`). Ne pas généraliser ce smoke test à d’autres écritures, langues,
résolutions ou documents.

- Modèles vérifiés dans `%TEMP%` : SHA exacts des deux graphes et du YAML, graphes
  lisibles par ONNX Runtime ; entrée/sortie et types inspectés.
- Windows x64 : `cargo check` server ONNX et smoke Rust réel sur image PNG
  synthétique avec ONNX Runtime 1.22.0 ont réussi.
- Le cross-check Linux historique depuis Windows était bloqué avant la compilation
  du cœur par l’absence de `x86_64-linux-gnu-gcc` requis par `onig_sys`. Cette
  limite d’outillage local ne contredit pas le build Docker Linux isolé ci-dessus,
  mais ne constitue pas une validation croisée supplémentaire. Aucun poids n’est
  dans le dépôt.
- Le test HTTP commun vérifie le texte natif PDF et, avec un moteur actif,
  l’absence d’échec d’extraction de l’image PNG. Il ne vérifie pas le texte OCR
  du PNG ou du PDF scanné : le résultat dépend de l’hôte et les erreurs de
  reconnaissance d’une image interne de PDF sont actuellement ignorées par
  `attachment_text.rs`. Le smoke ONNX opt-in ci-dessous est seulement ajouté : il
  n’a pas été exécuté et ne constitue donc pas une preuve de recherche `ocr: true`
  sur moteur réel.
- Un test HTTP ONNX **opt-in smoke** est ajouté dans `tests/api.test.mjs`, mais il
  n’a **pas été exécuté/validé sur moteur réel** ; il ne doit être présenté ni comme
  PASS ni comme preuve d’inférence HTTP. Son image est générée
  avec Python/Pillow et une police dépendant de l’hôte ; l’assertion de
  reconnaissance `OCR 2027` dépend donc de l’hôte, de Pillow, de la police et du
  moteur. Ce test n’est pas déterministe sur tous les hôtes et ne valide pas la
  qualité OCR générale. Reste à faire : l’exécuter sur une fixture ONNX réelle isolée,
  évaluer la qualité OCR générale et ajouter des fixtures reproductibles, sans TNR
  global déduit de ce seul smoke test. **WebView2 n’a pas été validé**, y compris
  pour l’affichage du statut OCR et les parcours de recherche desktop.
