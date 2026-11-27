# Réserve patrimoniale — Bibliothèques de Douai

Site public (statique, déployé sur Vercel) de la Réserve patrimoniale du
réseau des Bibliothèques de Douai-Cuincy, + quelques outils internes pour
l'équipe (récolement, plan de la réserve, analyse des cotes, préparation de
scans).

Aucun framework, aucune dépendance npm : HTML/CSS/JS servis tels quels
(`vercel.json` : `outputDirectory: "."`, `framework: null`). Un script Node
(`scripts/build-inventory.mjs`) tourne au build pour générer les données du
catalogue, et quelques fonctions serverless Vercel sous `api/` (toujours
zéro dépendance npm — signature R2/S3 écrite à la main, voir
`lib/r2.mjs`) servent de proxy d'écriture vers Cloudflare R2 pour la
synchronisation partagée du récolement et des livres spoliés (détails plus
bas, section « Stockage partagé »).

## Format des données et performances (2026-09-02)

Trois choses à connaître avant de toucher aux gros jeux de données ou aux
pages qui les lisent.

**Les `data/*.json` volumineux sont colonnaires, plus des tableaux d'objets.**
`data/magasins.json` (82,9 → 20,8 Mo), `data/cotes-numeriques.json`
(11,6 → 4,9 Mo) et `data/desherbage.json` (6,1 → 4,2 Mo) sont écrits par
`js/columnar.js` : les noms de champs cessent d'être répétés à chaque ligne,
les colonnes à faible cardinalité passent en dictionnaire, celles qui sont
constantes ne sont stockées qu'une fois, et `lien_num` (14,4 Mo d'URL R2
identiques à un code-barre près) devient une colonne dérivée. Aucun champ
n'est perdu : `scripts/verify-columnar.mjs <plat.json> <colonnaire.json>`
compare ligne à ligne, clé à clé, présence comprise — les lignes d'un export
MARC n'ayant pas toutes les mêmes clés, une clé absente doit le rester après
décodage et ne pas ressortir à `null`.
Côté page, `columnar.forEachRow(data, cb)` accepte aussi bien le conteneur
que l'ancien tableau plat, et reconstruit les lignes à la volée sans
matérialiser le tableau complet — c'est la voie à privilégier. `decode()`
existe pour les rares cas où un vrai tableau est nécessaire (rotobib.html).
`js/columnar.js` est un script navigateur ; les scripts de build l'évaluent
via `scripts/lib/load-columnar.mjs` plutôt que d'en tenir une copie ESM, pour
que l'encodeur et le décodeur ne puissent jamais diverger.

**Le catalogue magasins de `recolement.html` est mis en cache dans
IndexedDB.** Voir `js/catalog-cache.js`. La clé de fraîcheur est le
`generatedAt` de `data/magasins-build-report.json` (quelques Ko, toujours
téléchargé) : un `npm run build:magasins` invalide le cache tout seul. Au
deuxième chargement, la page ne télécharge plus `data/magasins.json` du tout
et ne fait aucun `JSON.parse` — 1 143 ms de CPU et 189 Mo de tas au pic
deviennent 261 ms et 43 Mo. **Ce cache vit dans une base IndexedDB séparée
(`rp_catalog_cache`), sans aucun rapport avec `rp_recolement_idb`** qui
contient les scans : rien dans `js/catalog-cache.js` n'ouvre la base du
récolement. Toute défaillance (IndexedDB indisponible, quota, entrée
corrompue) ramène au comportement d'avant — fetch + build.

**Il n'y a plus qu'un seul catalogue magasins en mémoire.** `catalogByGroup.magasin`
et `magasinWideCatalog` faisaient 288 316 entrées matérialisées pour 199 583
exemplaires. Désormais un seul catalogue complet, chaque entrée portant
`isMagasin`, et `inGroupScope(entry)` partout où le périmètre « magasins »
compte (statistiques de progression, jamais scannés, probablement égarés,
index cote, anomalies de classement). Ne pas réintroduire un second catalogue
filtré : la distinction se lit sur l'entrée.

**Les en-têtes `Cache-Control` des fichiers statiques sont dans
`vercel.json`** (bloc `headers`). Rappel : le schéma Vercel refuse toute
propriété supplémentaire dans une entrée de `headers` — pas de clé `"//"`
en guise de commentaire, le déploiement échoue (« should NOT have
additional property »). D'où le report ici des trois raisonnements :
`/data/*.json` — jeux de données du catalogue, volumineux, qui ne changent
qu'à un nouvel export Syracuse suivi d'un déploiement ; chaque déploiement
Vercel sert depuis une URL d'origine distincte, donc un cache long ne peut
pas retenir une version périmée après mise en ligne, et `must-revalidate`
évite qu'un onglet resté ouvert plusieurs jours travaille sur un catalogue
obsolète (1 h). `/font/*` — le nom de fichier porte la graisse et le style,
une révision de la police changerait ce nom : immuable sur un an.
`/images/*` — servies telles quelles, remplacées par un nouveau déploiement
(1 semaine). Ces en-têtes ne concernent que les fichiers statiques ; les six
endpoints d'état partagé posent le leur dans le code (voir « Stockage
partagé »).

En-têtes de sécurité (2026-09-30, bloc `/(.*)`, toutes les réponses) :
`Content-Security-Policy: frame-ancestors 'self' https://www.bm-douai.fr` —
seuls le site lui-même (modale visionneuse de l'inventaire) et le portail
(`https://www.bm-douai.fr/Default/la-reserve-patrimoniale.aspx`, plus les
pages de test de l'équipe sur ce même domaine — la règle porte sur
l'origine, pas le chemin) peuvent afficher le site en iframe ; un autre
site ne peut pas embarquer les pages pro (anti-clickjacking). **Si le
portail change de domaine, l'iframe devient blanche** : ajouter la nouvelle
origine ici. Pas de `X-Frame-Options` (ne sait exprimer que DENY/SAMEORIGIN,
incompatible avec l'iframe du portail). Plus `X-Content-Type-Options:
nosniff` et `Referrer-Policy: strict-origin-when-cross-origin`.

## Démarrer / builder

- `npm run build` — régénère `data/inventaire.json` et
  `data/build-report.json` à partir des exports Syracuse MARC-XML
  (`data/xml/notices.xml` + `data/xml/exemplaires.xml`). Le build est
  **strict** : il échoue si un fichier manque, si 0 notice n'est extraite,
  ou si le taux de jointure notice/exemplaire est catastrophique.
  `npm run build:force` (`SYRACUSE_FORCE=1`) pour forcer malgré les
  anomalies. Si les variables R2 sont configurées (voir plus bas), ces deux
  fichiers XML sont d'abord rapatriés depuis R2 avant le build. Les stats du
  rapport incluent `reservePatrimoniale`/`reserveDouaisienne` (répartition
  des exemplaires par réserve **physique**, déterminée par le préfixe de
  cote `930$g`, même ordre de test que `FONDS_PREFIXES` dans
  `js/inventaire.js` mais avec un mapping différent et contre-intuitif :
  sont physiquement en Réserve Douaisienne les fonds Douaisien (`D`),
  Littérature (`L`), Protestantisme (`P`) et Mines (`MIN`) — le fonds
  *nommé* « Réserve Douaisienne » (préfixe `RD`) n'y est **pas** physiquement
  ; il est en Réserve patrimoniale avec Livres d'Artiste (`LIVA`), Imprimés
  (`I`) et tout le reste. Voir `PHYSICAL_RESERVE_PREFIXES` dans
  `scripts/build-inventory.mjs` — ne pas se fier au nom du fonds pour
  déduire l'emplacement physique.
- `npm run upload:xml` — pousse `data/xml/notices.xml` et
  `data/xml/exemplaires.xml` vers R2 (à lancer après chaque nouvel export
  Syracuse, pour ne pas avoir à committer ces fichiers de plusieurs dizaines
  de Mo). `npm run test:r2` vérifie qu'un token R2 fonctionne (PUT/GET/DELETE
  sur une clé de test), sans toucher aux données réelles.
- `npm run build:magasins` — régénère `data/magasins.json` et
  `data/magasins-build-report.json` à partir de l'export complet de la
  bibliothèque `xml/bib.xml` (R2, pas de repli local committé), filtré aux
  magasins d'étage (2e/5e/6e, adulte et jeunesse). Voir « Magasins 2e/5e/6e
  étage » plus bas.
- `npm run build:cotes-numeriques` — régénère `data/cotes-numeriques.json` et
  son rapport, également depuis `xml/bib.xml` (toute la bibliothèque, pas
  seulement les magasins). Voir « Cotes numériques » plus bas.
- `npm run upload:bib` — pousse `data/xml/bib.xml` (export complet de la
  bibliothèque, format GESMARC, plusieurs Go) vers R2 (`xml/bib.xml`). À
  relancer après chaque nouvel export ; les trois scripts ci-dessus le
  rapatrient alors automatiquement (un seul téléchargement suffit aux trois
  s'ils sont lancés à la suite, le fichier local `data/xml/bib.xml` étant
  partagé). Le parseur GESMARC est partagé entre `build-magasins.mjs`,
  `build-cotes-numeriques.mjs` et `build-desherbage.mjs` via
  `scripts/lib/gesmarc.mjs` (le parseur MARC-XML, pour
  `data/xml/notices.xml`/`exemplaires.xml`, reste dans
  `scripts/lib/marc-xml.mjs`) — `bib.xml` étant trop volumineux pour tenir
  dans une seule string JS, les trois scripts le lisent en flux
  (`iterateGesmarcItemsFromFile()`) plutôt qu'avec un `readFileSync()`
  classique.
- `npm run build:desherbage` — régénère `data/desherbage.json` et
  `data/desherbage-build-report.json`, les statistiques de prêt utilisées
  par Rotobib (`rotobib.html`) et par `desherbage-stats.html`, désormais
  depuis `xml/bib.xml` également (migré le 2026-09-10, ce script lisait
  auparavant un export Syracuse dédié, distinct de `bib.xml` — voir
  « Rotobib » plus bas pour le détail de cette migration).
- `npm run update:bib` (2026-10-10) — actualisation entre deux `bib.xml`
  complets : déposer l'export Syracuse partiel « exemplaires modifiés
  depuis » (GESMARC, mêmes champs que `bib.xml`) dans `data/xml/update/`,
  puis lancer cette commande, qui enchaîne `build:magasins`,
  `build:cotes-numeriques` et `build:desherbage`. **Ces trois builds
  appliquent toujours tous les fichiers de `data/xml/update/`**
  (`iterateGesmarcItemsWithUpdates()`, `scripts/lib/gesmarc.mjs`) : un
  code-barre présent remplace l'exemplaire de `bib.xml`, un inconnu est
  ajouté, rien n'est supprimé (les exemplaires morts arrivent piégés) ;
  fichiers appliqués par ordre de nom, le plus récent l'emporte ; trace dans
  `partialUpdates` des rapports de build. **Vider `data/xml/update/` dès
  qu'un nouveau `bib.xml` complet est chargé**, sinon une ancienne mise à
  jour réécraserait des données plus fraîches. Équivalent sur `main` du
  `db:update:bib` de la branche `local-server` (Postgres). Premier passage :
  export du 2026-10-09, 4 361 exemplaires (4 105 remplacés, 256 ajoutés).
- Avant d'écraser `data/build-report.json`, `data/magasins-build-report.json`,
  `data/cotes-numeriques-build-report.json` ou `data/desherbage-build-report.json`,
  chaque script archive la version précédente dans un fichier `-previous.json`
  du même nom (un seul niveau d'historique, écrasé au build suivant). Sert à
  afficher dans `admin.html` un delta de documents (« +N depuis l'export
  précédent ») entre les deux derniers exports Syracuse de chaque source.
- Aucun serveur de dev fourni — ouvrir les `.html` directement ou servir le
  dossier avec n'importe quel serveur statique (`python3 -m http.server`,
  etc.). Attention : les pages qui font `fetch()` (quasiment toutes) ont
  besoin d'un vrai serveur HTTP, pas d'un simple `file://`.

## Pages du site (racine)

| Fichier | Rôle | Public / interne |
|---|---|---|
| `index.html` | Page d'accueil — hero, carrousel d'expositions, accordéon (Venir consulter / Trouver un document), modale de connexion espace pro | Public |
| `histoire-du-livre.html` | Exposition cartographique interactive « 500 ans d'histoire des métiers du livre » (utilise `js/main.js` + `css/main.css`, MapLibre 3.6.2) | Public |
| `visionneuse.html` | Visionneuse de documents numérisés, pilotée par `js/manifest.json` (générée par `generer_manifest.html`). Accessible via `?dossier=...` depuis l'inventaire | Public |
| `admin.html` | Tableau de bord de l'espace professionnel (état de l'inventaire par réserve, liens vers les outils regroupés par thème) — pas de téléchargement de fichiers sources depuis cette page | **Protégé** (voir Sécurité) |
| `recolement.html` | Outil de scan de codes-barres pour localiser les documents (travée/colonne/étage) dans la réserve. Partage `js/reserve-shared.js` avec `reserve.html` | **Protégé** |
| `reserve.html` | Plan interactif de la réserve (travées/colonnes/armoires) avec taux d'occupation calculé depuis `data/recolement.json` | **Protégé** |
| `analyse-cotes.html` | Détection des trous, doublons et disponibilités dans les cotes, à partir de `data/inventaire.json` | **Protégé** |
| `magasins.html` | Catalogue des exemplaires des magasins 2e/5e/6e étage, adulte et jeunesse (recherche, tri, pagination), à partir de `data/magasins.json` — voir « Magasins 2e/5e/6e étage » | **Protégé** |
| `cotes-numeriques.html` | Repérage, dans l'export complet de la bibliothèque, des exemplaires à cote numérique 5/6 chiffres (recherche, tri, export .txt des codes-barres pour ajout panier SIGB), à partir de `data/cotes-numeriques.json` — voir « Cotes numériques » | **Protégé** |
| `notices-syracuse.html` | Préparation des notices UNIMARC à importer dans Syracuse (Manuscrits, Robaut, Objets du registre `csv/inventaire.csv`) : liste avec les champs critiques, éditeur zone par zone ($ par $), modifications en lot avec aperçu et annulation, export MARC-XML création/mise à jour, lecture du rapport d'import — voir « Notices à importer dans Syracuse » | **Protégé** |
| `exemplarisation.html` | Création rapide d'exemplaires (titre, auteur, date, cote, code-barre, emplacement, photo — tout en un seul formulaire) sans notice bibliographique complète — voir « Exemplarisation rapide » | **Protégé** |
| `reliures.html` | Création manuelle de groupes de documents reliés ensemble (équivalent $481/$482) et détection des groupes dont les emplacements récolés ne concordent pas — voir « Récolement en cascade des documents reliés » | **Protégé** |
| `signaletique.html` | Panneaux A4 paysage noir et blanc à afficher à l'entrée des travées, et fiches par armoire (bois / à tiroirs) (une travée seule ou deux travées adossées avec leurs flèches), avec plages de cotes par colonne et statistiques tirées du récolement — voir « Panneaux de travées » | **Protégé** |
| `scan-docs.html` | Rognage et renommage par cote des images scannées avant intégration au fonds numérisé (zxing-wasm pour lire les codes-barres) | **Protégé** |
| `rotobib.html` | Désherbage assisté par les statistiques de prêt : scan d'un code-barre, fiche + histogramme de prêts sur 4 ans, décision (conserver/pilon/braderie/relocalisation), export .txt par traitement — voir « Rotobib » | **Protégé** |
| `desherbage-stats.html` | Vue d'ensemble purement statistique (lecture seule) de l'export de désherbage : prêts totaux par année, répartition par prêts cumulés, liste triable des exemplaires — voir « Rotobib » | **Protégé** |
| `validation-desherbage.html` | Compte rendu en direct des décisions de Rotobib par rayon, pour le collègue qui valide la campagne : valider, contre-proposer un autre traitement, commenter — voir « Rotobib » | **Protégé** |
| `presentoirs.html` | Suivi des présentoirs de presse adulte (3 travées) : numéro en façade à consulter sur place, dernier hors-série, alerte au retour de prêt — voir « Présentoirs de presse » | **Protégé** |
| `voyageurs.html` | Exposition « Voyageurs douaisiens » : globe MapLibre 5, voyages animés jour par jour (`js/voyageurs.js`, données dans R2) — **en préparation**, non liée depuis le site public — voir « Exposition Voyageurs douaisiens » | **Protégé** (jusqu'à publication) |
| `voyageurs-admin.html` | Éditeur de l'exposition « Voyageurs douaisiens » : fiches, tracé des voyages à la souris, étapes et récits | **Protégé** |
| `generer_manifest.html` | Génère `js/manifest.json` à partir d'un CSV — outil ponctuel, non lié dans la navigation (accès direct par URL uniquement) | **Protégé** |

`_archive/` contient des pages retirées du site actif (voir
`_archive/README.md`) — ne rien y lier depuis une page live sans vérifier
leurs chemins et dépendances au préalable.

## Deux systèmes de style distincts

Les polices Moret sont servies en **WOFF2** et non plus en OTF depuis le
2026-09-02 (`fonts.css`, dossier `font/`) : même dessin, mêmes dix graisses,
~40 % d'octets en moins grâce à la compression Brotli intégrée au format. Les
dix faces restent déclarées bien que seules 400 et 700 soient utilisées
aujourd'hui — un navigateur ne télécharge que les faces réellement appelées.

- **`style.css`** (racine, ~2200 lignes) : design system principal
  (variables `--ink`, `--warm`, `--accent`…), utilisé par la quasi-totalité
  des pages. `inventaire-thumbnail.css` vient en complément pour les
  vignettes du catalogue (utilisé par `index.html`).
- **`css/main.css`** : design system séparé (variables `--color-primary`,
  `--color-accent`…), utilisé **uniquement** par `histoire-du-livre.html`
  (page d'exposition avec son propre habillage). Ne pas fusionner ces deux
  fichiers sans intention explicite — ils ne partagent aucune classe.
- **`css/admin.css`** (2026-10-09) : kit commun des **pages de l'espace
  pro**, chargé APRÈS `style.css` — voir « Kit commun des outils pro »
  ci-dessous.
- Beaucoup de CSS/JS reste inline dans des balises `<style>`/`<script>` en
  bas de page plutôt que dans des fichiers séparés (`admin.html`,
  `inventaire.html`, `generer_manifest.html`, `scan-docs.html`…). C'est
  l'état actuel du projet, pas un bug — à garder en tête en cas de
  recherche de sélecteurs/fonctions : elles ne sont pas forcément dans
  `js/` ou `css/`.

## Kit commun des outils pro (refonte du 2026-10-09)

Les pages de l'espace pro (`admin.html`, `recolement.html`, `rotobib.html`,
`validation-desherbage.html`, `desherbage-stats.html`, `magasins.html`,
`cotes-numeriques.html`, `analyse-cotes.html`, `reliures.html`,
`exemplarisation.html`, `transfert-magasins.html`, `livres-spolies.html`,
`scan-docs.html`) partagent un kit, pour ne plus réinventer en-tête,
boutons, tableaux et graphiques page par page. `generer_manifest.html` et
les pages Voyageurs n'ont **pas** été migrées. `reserve.html` l'a été le
2026-10-10 (maquette « Plan des magasins — évolution douce ») : un onglet
par local (Réserve / 2e / 5e / 6e / Rayons, hash `#reserve`…, mémorisé dans
`rp_plan_local`), cartes d'avancement par local, **calques** Statut /
Fraîcheur (dernier `ts` de l'emplacement) / Anomalies (scans `horsSection`,
`coteApprox`, `barcodeAbime`) / Désherbage (lecture seule de
`/api/desherbage`, même `finalStatut()` que Rotobib ; hauteur de la pile =
part des livres décidés), vignettes `<canvas>` des autres calques, panneau
de détail de la travée sélectionnée (répartition, étagère par étagère,
« Reprendre le récolement ici » qui écrit `rp_recolement_loc` avant
d'ouvrir `recolement.html`, « Voir les notices » de toute la travée — clé
`T:<tid>` dans `showNotices()`). Les stats globales de l'ancienne page ont
disparu au profit des cartes par local ; la section « Périodiques — non
couvert » aussi.

- **`css/admin.css`** — classes préfixées **`pro-`** (jamais de collision
  avec les classes locales historiques `.btn`, `.card`, `.tool-btn`…) :
  en-tête d'outil `.pro-head` (fil d'Ariane, titre, onglets `.pro-tabs`,
  synchro, déconnexion), boutons `.pro-btn` (`--primary/--secondary/--ghost/
  --danger/--icon/--sm`), `.pro-seg`, champs `.pro-input`/`.pro-search`/
  `.pro-stepper` (44 px), KPI `.pro-kpi` (`--hero`, `--alert`), pastilles
  `.pro-pill` (statuts du plan, décisions, avis), `.pro-chip`, tableau
  `.pro-table` + `.pro-toolbar` + `.pro-pager`, retours `.pro-toast`,
  `.pro-confirm`, `details.pro-help`, `.pro-empty`, `.pro-skeleton`, et les
  styles des graphiques `.pro-chart-*`. Palettes métier en variables
  (`--pro-plan-*`, `--pro-dec-*`) : mêmes valeurs qu'avant (palette des
  décisions validée daltonisme — ne pas la changer sans revalider). Lève le
  plafond `html{max-width:1100px}` de `style.css` pour les pages `body.pro`
  (bandeau pleine largeur, contenu à 1180 px).
- **`js/admin-ui.js`** → `window.rpUI` : `toast()`, `confirmInline()`
  (remplace `confirm()` : barre de confirmation dans la page, Promise),
  `tabs()` (onglets accessibles, flèches, hash), `help()` (aide repliable
  mémorisée), `fmt` (nombres/dates à la française), `esc()`, `icon()`.
- **`js/admin-charts.js`** → `window.rpCharts` : fonctions PURES qui
  renvoient du HTML (`bars`, `hbars`, `stacked`, `sparkline`, `miniBars`,
  `ring`, `heatmapCalendar`, `scatter`, `lorenz`) + `attachTooltips(root)`
  (une infobulle déléguée, positionnée en absolu dans le graphique). Zéro
  dépendance, comme le reste du projet.
- **Chargement** : `fonts.css`, `style.css`, `css/admin.css` ;
  `<body class="pro">` ; `js/admin-ui.js` puis `js/admin-charts.js` en
  scripts classiques **sans `defer`**, AVANT le script de la page (avec
  `defer` ils s'exécuteraient après le script inline, qui les appelle).
- **Iframe** : aucune unité `vh`, rien en `position:fixed` sous
  `html.rp-embedded` (les toasts passent dans le flux sous l'en-tête,
  l'en-tête collant redevient statique).
- **`#sync-status`** : `js/sync-queue.js` réécrit le texte de cet élément ;
  le point de couleur des pages est donc posé en CSS (`::before`), pas en
  balise enfant.
- Chaque page garde un peu de CSS local préfixé par la page (`rc-`, `rb-`,
  `vd-`, `ac-`, `rl-`, `ex-`, `tr-`, `ls-`, `sd-`…) pour ce qui n'existe pas
  dans le kit (cartes de retour de scan, entonnoir de validation, carte de
  densité, sections numérotées de formulaire…). Si un même besoin revient
  sur une 2ᵉ page, le remonter dans le kit plutôt que de le recopier.

Structure des pages refaites (les sections plus bas qui parlent du « bas de
la page » ou du « bloc Statistiques avancées » décrivent l'ancien rangement ;
la logique et les identifiants contractuels sont, eux, inchangés) :
- **`recolement.html`** : onglets **Saisie** (tout ce qui sert au pistolet
  sans défiler : position, scan, grande carte de retour avec états distincts
  enregistré / déjà scanné / **déplacé** / anomalie / inconnu, marquages de
  l'étagère, mini-plan cliquable, scans récents), **Tableau de bord**
  (avancement, courbe cumulée avec projection, calendrier d'activité, heures,
  couverture par travée, cartes « À traiter »), **Anomalies** (les
  catégories `ADV_CATS`, rendu paresseux conservé) et **Données** (exports,
  sauvegardes, référence, journal complet, réinitialisation à confirmer en
  tapant EFFACER). Hash `#saisie/#tableau/#anomalies/#donnees` géré à la
  main. Les calculs du tableau de bord ne tournent que si son onglet est
  visible (même principe que le calcul limité au groupe visible). La règle de
  la *temporal dead zone* reste vraie : `activeTab`, `TAB_IDS`… sont
  déclarés dans le bloc précoce.
- **`rotobib.html`** : onglets **Décider** (fiche + phrase « verdict » +
  graphique des prêts face à la médiane du rayon + colonne de décision,
  touche **U** = annuler), **Rayon** (anneau d'avancement, nuage âge × prêts,
  Dewey, dernière année de prêt, tableau de travail) et **Journal & exports**.
  Une décision ne met à jour que la ligne, le point et les compteurs
  concernés (plus de reconstruction complète du rayon à chaque décision).
- **`validation-desherbage.html`** : vue campagne (entonnoir, taux d'accord,
  matrice de désaccord), liste des rayons, **mode revue** livre par livre au
  clavier (V, C/B/R/P, K, ←/→).
- **`desherbage-stats.html`** : onglets Vue d'ensemble / Sections / Dormants
  / Exemplaires, filtre de périmètre global, vraies années en en-têtes.
- **`admin.html`** : bloc « Aujourd'hui » (activité du récolement et du
  désherbage), progression du récolement **par local**, outils regroupés par
  métier, champ « Aller à un outil… » (touche `/`).

## Panneaux de travées (`signaletique.html`, 2026-10-15)

Feuilles A4 **paysage**, pensées pour une impression **noir et blanc** (aucune
information portée par la couleur : noir, gris, hachures). Une feuille = une
travée seule, ou deux travées qui partagent une entrée, chacune avec une
flèche pleine vers son côté. Regroupement par défaut (`defaultSheets()`) : la
I seule, puis les travées numérotées par deux (II/III, IV/V…) ; Alpha/Bêta/
Delta et les rayons restent seuls. **Le sens s'inverse hors de la réserve
patrimoniale** : là, II est à gauche et III à droite ; dans la Réserve
Douaisienne et les magasins, III à gauche et II à droite (constaté par
l'équipe au 5e, 2026-10-15). Bouton « Regroupement par défaut » pour
revenir à cette règle. Les boutons
⇄ (échanger gauche/droite), ✂ (séparer) et ＋ (réunir avec la suivante)
modifient ce regroupement, **mémorisé dans le `localStorage` du poste**
(`rp_signaletique_pairs`, par local) — pas dans R2.

Contenu calculé à l'ouverture depuis `/api/recolement` (repli
`data/recolement.json`) : plage de cotes de la travée (tri `compareCotes`,
2 % extrêmes écartés au-delà de 40 livres pour qu'un livre mal rangé ne
fausse pas le panneau), documents récolés + estimation non catalogués, et
**carte de la travée** (`shelfMap()`/`mapHtml()`) : une case par étagère,
étagère 1 en haut, sans numéro d'étagère ; chaque colonne occupe toute la
hauteur (une colonne plus courte a des étagères plus hautes, comme sur le
plan), donc toutes finissent sur la même ligne, mêmes statuts et même priorité que `slotState()` de
`reserve.html` (récolé > exemplarisé rapide > non catalogué > à ranger >
vide > pas encore récolé), même hauteur de colonne que `maxEtageOf()`,
même dédoublonnage par cote hors magasins/rayons ; chaque statut a une
trame noir et blanc (aplat noir, gris, hachures, quadrillage, blanc, gris
pointillé), cases mixtes en bandes proportionnelles. **Encart « Fonds »** à
côté du numéro : sous-fonds déduits du début de la cote (`SOUS_FONDS` —
I-INC incunables, I-HOS hospice, I-d impressions douaisiennes, I-Bibles,
I-16/I-17… siècle, LIVA livres d'artiste, I-Sit situationniste, RD,
Berthoud, MDV…), masqué
quand moins de la moitié des cotes correspond à un fonds connu (magasins).
Ajouter un fonds = une ligne dans `SOUS_FONDS`. Pour la réserve (catalogue `data/inventaire.json`, chargé
seulement pour ces locaux) : période d'édition, siècles, langues, plus
ancien document — année tirée de 210$d, puis 100$a, puis de la cote.
Magasins et rayons : colonnes/étagères à la place (pas d'enrichissement,
`data/desherbage.json` est trop lourd). `fitSheets()` réduit le numéro pour
qu'il tienne à côté de l'encart, puis retire « Le plus ancien », puis les
graphiques si une demi-feuille déborde. Impression : `@page { size: A4 landscape; margin: 0 }`, une
feuille par page, réglages masqués.

## Présentoirs de presse (`presentoirs.html`, 2026-10-20)

Presse **adulte** uniquement (salle de lecture publique, pas la réserve).
Géométrie en dur dans `TRAVEES` : travée 1 = 6 colonnes × 3 étages, travée
3 = 4 colonnes × 3 étages,
travée 2 = 24 colonnes × 3 étages groupées 3 par 3 par des cloisons (blocs
sans nom ni numéro — demande explicite), affichées **côte à côte** dans un
seul défilement horizontal (`.pp-plan`, demande explicite : plus lisible
qu'empilées). **Un étage = un titre** : façade
pour le dernier numéro (consultation sur place), casier derrière pour les
anciens (empruntables). Le dernier hors-série est sur le même étage et reste
sur place jusqu'au HS suivant. Travée 3 : titres non bulletinés (sans
code-barre), suivis par date de parution — case cochée par défaut à
l'affectation.

- **Catalogue** : `data/desherbage.json`, qui porte déjà `titreSerie` et
  `titrePartie` (« 119 05/2018 », « 282 HS 04/2018 », « HS193 04/2018 »…)
  de chaque fascicule de `bib.xml` — pas de script de build dédié. Filtre
  `section` sans « jeun »/« ados », et `bibliotheque` = « Douai Marceline
  Desbordes-Valmore » seulement (annexes et réserve écartées, 2026-10-21).
  `parsePartie()` en tire numéro, date et
  HS ; `compareIssues()` compare par date puis par numéro. Un numéro arrivé
  après l'export est inconnu : saisie manuelle (code-barre prérempli).
- **Fascicules bulletinés du jour (2026-10-21)** : au chargement de la page
  (et **seulement** là — plus aucune relecture périodique de l'état ni de
  Syracuse, demande explicite : on recharge la page), `POST
  /api/transferts?store=presentoirs&syracuse=jour` (authentifié,
  `lib/presentoirs-syracuse.mjs`) cherche dans le portail les notices
  `TypeOfDocument_exact:"Numéro de revue"` du site MDV dont le `timestamp`
  est postérieur à minuit (Paris), rapproche le titre (« Elle. 4212,
  11/09/2026 ») d'un étage par titre exact, garde le numéro s'il est plus
  récent que la façade (`compareIssues`, désormais dans
  `lib/presentoirs-state.mjs` avec `parsePartie`), prend le code-barre par
  `GetHoldings` et pose lui-même le patch `issue` (CAS) — l'ancien passe dans
  `hist`. `timestamp` bouge aussi à chaque prêt/retour : les vieux numéros qui
  remontent sont écartés par cette comparaison. Plancher de 2 min entre deux
  imports (`state.syracuseJour`), 300 ms entre appels, ≤ 8 recherches et
  ≤ 30 GetHoldings ; `maxDuration: 45` sur `api/transferts.mjs`. Essai sans
  écriture : `importFasciculesDuJour({ dryRun: true, now })`.
- **Mise en place** : un scan retrouve l'étage par le titre de série
  (`normSerie`) ; titre pas encore placé → clic sur un étage libre (ou
  étage libre déjà sélectionné). Un numéro plus ancien que la façade n'est
  pas mis en place sans confirmation. **Retour de prêt** : alerte rouge si le
  code-barre est un numéro en façade.
- **Stockage** : clé R2 `presentoirs.json` (`lib/presentoirs-state.mjs`,
  forme et patchs `assign`/`issue`/`undo`/`photo` décrits en tête), servie
  par **`api/transferts.mjs?store=presentoirs`** — plafond de 12 fonctions.
  La page importe ce même module (`<script type="module">`) : application
  locale et serveur identiques. File `rp_presentoirs_pending_sync`.
- **Couvertures** : photo prise à la mise en place (redimensionnée 800 px),
  `POST /api/vignette` sous `vignette/presse_<aléatoire>.jpg`, relue par
  `GET /api/vignette?barcode=…` (ajouté pour cela — premier usage en lecture
  de ce préfixe). Repli sur `imagette` Syracuse quand elle existe.
- **Couvertures par titre + numéro** (`state.covers`, clé
  `presentoirCoverKey()` = « titre normalisé|n|325 » ou « …|hs|81 », dans
  `lib/presentoirs-state.mjs`, partagée page/script) : une photo prise sur un
  numéro y est aussi rangée, et `npm run import:couvertures -- <source>
  [--apply] [--force]` (`scripts/import-couvertures.mjs`) importe celles
  d'un site d'éditeur. Source `natgeo` (natgeomagazine.fr/tous-les-numeros,
  16 derniers numéros + HS, importés le 2026-10-20) — à relancer chaque mois,
  seules les nouvelles sont téléchargées. Ajouter un titre = une entrée de
  `SOURCES` avec le « Titre de série » Syracuse exact. Pas d'import
  générique : chaque site a sa structure, et elle change sans prévenir.
  Une couverture peut aussi être une **adresse d'image collée** dans la
  fiche (`covers[k].url`, https, affichée depuis le site d'origine — ex.
  `content.cafeyn.co/Public/…`, qui répond sans contrôle de Referer).
  Sans numéro, la clé prend la date : « …|d|20261020 ». Cafeyn n'a pas été
  automatisé : ses pages titre sont une application JS sans contenu, les
  identifiants de numéro ne sortent que de son interface interne.
- **Couvertures automatiques (2026-10-21)** : juste après l'import des
  fascicules du jour, `lib/presentoirs-covers.mjs` cherche la couverture de
  chaque numéro en façade qui n'en a pas (photo, import ou adresse collée
  priment toujours) et la range comme une adresse collée (`covers[k].url`,
  `source: 'auto:…'`). Sources par titre dans `SOURCES_BY_SERIE` (« Titre de
  série » Syracuse exact) : **API publique de Cafeyn** pour ~35 titres
  (`/b2c/publications/<id numérique>/issues` = 10 derniers numéros avec
  numéro, date, `coverHDUrl` — l'id numérique est obligatoire, le nom court ne
  marche que pour `/lastIssue`), pages d'éditeur pour L'Express, Le Monde
  diplomatique, Alternatives économiques et National Geographic. **Jamais
  « le dernier paru » à l'aveugle** : même numéro, sinon date compatible
  (`pickCandidate()` : ±3 jours, ou fenêtre « mois − 45 j … + 20 j » pour un
  mensuel daté « 11/2026 » ou « 01/11/2026 ») — Le Point est arrêté depuis
  juin sur Cafeyn, et le « Santé » de Cafeyn est un homonyme néerlandais
  (contrôler `originCountryId` = 76 avant d'ajouter un titre). Essai noté
  dans `state.coverTries` : pas de nouvelle requête avant 6 h pour un numéro
  dont la couverture n'est pas encore publiée. Budget 12 s par import.
  Rattrapage (façade + casier) : `npm run import:couvertures -- auto
  [--apply]`. Non couverts (essayés le 2026-10-21) : liste en tête du module.
- **Codes-barres marchands** (journaux non bulletinés, demande du
  2026-10-20) : l'EAN-13 de la presse (977 + ISSN…, ou 3…) identifie le
  TITRE, pas le numéro ; associé à l'étage (`slot.eans`, patch `ean`)
  **sans question** si cet étage est sélectionné au premier scan (bouton
  « Pas le bon titre… » pour défaire), puis chaque scan met un numéro en
  façade daté du jour (corrigeable dans le message) — titres bulletinés
  compris, aucun numéro demandé (demande du 2026-10-20, L'Équipe magazine).
  Un complément envoyé par la douchette comme second scan (2 ou 5 chiffres
  dans les 4 s, `joinAddon()`) est recollé au code précédent. Le code complémentaire de 2 ou 5 chiffres, s'il est lu par la
  douchette (15/18 chiffres), distingue les numéros ; sans lui, le retour de
  prêt ne peut que montrer la façade pour comparaison — jamais d'alerte
  « sur place » sur un EAN nu. `parseEan()` vérifie la clé de contrôle ;
  `findSlotByEan()` retrouve un 977 par son ISSN si le prix a changé.
  Syracuse ne porte pas l'ISSN des fascicules (vérifié : 0 titre sur 510),
  d'où l'association manuelle.
- **Hors-séries mal saisis dans Syracuse** : National Geographic note
  « 81 H 08/2026 », « 75H … », ou rien du tout (« 80 06/2026 » pour le HS 80).
  `parsePartie()` reconnaît « H » ; `guessUnmarkedHs()` classe HS un numéro
  au moins 2× plus petit (et de 20 de moins) qu'un numéro du même titre paru
  à moins d'un an. Les dates de HS de Syracuse ne concordent pas avec celles
  de l'éditeur (HS 81 : 08/2026 contre septembre) : on rapproche par numéro.

## Registres Excel : documents sans code-barre placés sur le plan (2026-10-15)

Trois classeurs de l'équipe, dans `excel/` (**gitignoré**), donnent
l'emplacement de documents qui n'ont pas de code-barre et ne peuvent donc pas
être scannés : `Récolement mss 0001-0930.xlsx` (manuscrits, réserve
patrimoniale travées I à VI — colonne « I-A » = travée I colonne A),
`Récolement Armoires en bois.xlsx` (« Armoire en bois N » = colonne N
— A, B… — de la pseudo-travée `ARMOIRE`, étagère = niveau) et
`Fonds CAR.xlsx` (cartes : seule la colonne « Boîte » de forme `A2T7` est
un emplacement — armoire à tiroirs 2 = colonne B de `TIROIR`, tiroir 7 ;
les boîtes numérotées 1 à 21 ne sont pas localisées).
`npm run build:registres` (`scripts/build-registres.mjs`, lecteur xlsx
maison sans dépendance `scripts/lib/xlsx.mjs`) produit
`data/registres-localisation.json` — **à committer**, puisque les sources
ne le sont pas. Un manuscrit = un document par cote et par étagère (ses
unités textuelles « partie » sont regroupées) ; « 6 à 11 »/« 5 et 6 » le
posent sur chaque étagère ; les étagères non numériques (« PSBC-1/2/P1/P2 »
de II-E, « z ») et les manuscrits sans travée (détruits en 1944, perdus) ne
sont pas devinés : listés dans `unplaced`/le rapport du script.

Affichage, **sans rien écrire dans R2** : `reserve.html` (`loadRegistres()`/
`applyRegistres()`) et `signaletique.html` ajoutent ces documents aux
étagères — catégorie **« Registre (sans code-barre) »** (plan : sarcelle
`#0f9d8a` rayée, entre « exemplarisé rapide » et « non catalogué » ;
impression : trame de points) — et **retirent leur nombre de l'estimation
« non catalogués » de la même étagère** (l'équipe les y avait comptés : ex.
`TIROIR|B|7` = 39 = les 39 cartes de A2T7), comme le décrément
d'`exemplarisation.html` mais calculé à l'affichage. Notices du plan :
pastille « registre », sans code-barre.

`signaletique.html` propose aussi deux locaux « Armoires en bois » et
« Armoires à tiroirs » : **une fiche par colonne** (`ARMOIRE:A` = armoire 1,
`TIROIR:B` = armoire à tiroirs B, « A2 » dans les registres), une ligne par
niveau (N1…) ou tiroir (T1…) avec sa case de statut et son contenu
(objets décrits, cartes avec plage de cotes Car+, documents scannés,
estimation restante). Cotes `Ms …` et `Car+…` reconnues par `SOUS_FONDS`.

## Publication en iframe sur le site du réseau

Le site n'est pas seulement servi par Vercel : il est affiché dans une
**iframe** sur le site du réseau des bibliothèques. Une iframe garde la
hauteur que lui donne la page hôte — dès que le contenu est plus haut, elle
se dote de sa propre barre de défilement et le visiteur se retrouve avec deux
défilements imbriqués (celui du site hôte, celui de l'iframe), déroutant pour
un public peu à l'aise avec l'ordinateur.

`js/parent-page-height.js` supprime ce doublon : il mesure la hauteur réelle
du contenu et l'envoie à la page hôte, qui redimensionne l'iframe. Message —
**contrat déjà en place côté site hôte, ne pas renommer** :
`{ type: 'iframeHeight', height: <pixels> }`. Le site hôte doit l'écouter
(`window.addEventListener('message', …)` puis `iframe.style.height = …`) ;
sans ce bout de code côté hôte, rien de tout ceci n'opère et l'iframe garde
sa hauteur fixe.

Le script est inclus **dans `<head>`, sans `defer`**, sur **toutes les pages
du site sauf `visionneuse.html`** (2026-09-08 ; seule `index.html` l'avait
auparavant — d'où le double défilement dès qu'on ouvrait `inventaire.html` ou
`histoire-du-livre.html`, la navigation se faisant à l'intérieur de la même
iframe). Toute nouvelle page doit l'inclure de la même façon. L'exception :
`visionneuse.html` est toujours affichée dans un cadre à hauteur fixe — la
modale/le bloc de `js/inventaire.js`, ou l'iframe du site hôte — et ce cadre
EST son écran ; son `height: calc(100vh)` est donc correct tel quel, et lui
faire mesurer sa propre hauteur n'aurait aucun sens.

Quatre choses à savoir avant de toucher à une page :

- **La classe `rp-embedded`** est posée sur `<html>` par le script, avant le
  premier rendu (d'où le chargement sans `defer`). C'est elle qui déclenche
  les mises en page d'intégration. Le script injecte lui-même la règle de base
  du mode — `html.rp-embedded, html.rp-embedded body { height:auto;
  min-height:0; overflow:visible }` — plutôt que de la laisser dans
  `style.css` : six pages du projet ne chargent pas cette feuille, et cette
  règle est indissociable du mécanisme.
- **La hauteur se mesure sur `<body>`, jamais sur
  `documentElement.scrollHeight`** : ce dernier vaut au minimum la hauteur que
  la page hôte vient de donner à l'iframe, il ne redescendrait donc jamais
  quand le contenu raccourcit (changement de page de résultats, filtre,
  fermeture d'un panneau) — la hauteur ne ferait que grandir à chaque mesure.
  Corollaire : une page calée sur la hauteur de l'écran
  (`html, body { height:100%; overflow:hidden }`, ou `min-height:100vh`) n'est
  pas mesurable ; c'est ce que la règle de base ci-dessus neutralise.
- **Pas d'unité `vh` dans une mise en page d'intégration.** L'iframe est
  dimensionnée d'après son contenu, donc `1vh` vaut 1 % d'une hauteur qui
  dépend elle-même du contenu : la page grandirait un peu à chaque mesure.
  Toutes les hauteurs sous `.rp-embedded` sont en pixels. Deux pages sont
  bâties comme des applications plein écran et se replieraient sans hauteur
  d'écran à occuper : `histoire-du-livre.html` (`#main-container`, 640 px —
  520 px sous 900 px de large, 420 px sous 600 px, dans `css/main.css`) et
  `scan-docs.html` (`main`, 700 px / 560 px, dans sa propre balise `<style>`).
  **Hors iframe, ces deux pages ne changent pas** : elles restent plein écran.
- **`position: fixed` ne veut plus rien dire** dans une iframe dimensionnée
  d'après son contenu : la surcouche se place par rapport à l'iframe ENTIÈRE
  (dont la hauteur vaut celle du document, pas celle de l'écran), donc le plus
  souvent hors de ce que le visiteur a sous les yeux — le clic semble n'avoir
  aucun effet. Trois traitements dans le projet : la visionneuse de
  `js/inventaire.js` a un second rendu, **dans le flux** sous la notice
  (`openVisionneuseInline()`, puis `scrollIntoView()` — qui, lui, traverse la
  frontière d'iframe et fait défiler la page hôte) ; la modale de connexion à
  l'espace pro d'`index.html` est **ancrée en bas du document** (`style.css`,
  `html.rp-embedded .admin-modal`), là où se trouve le bouton ⚙ qui vient de
  l'ouvrir ; la modale des notices de `reserve.html` passe en `absolute` et
  `openNoticesModal()` amène la page hôte dessus. Une surcouche positionnée
  d'après la souris (loupes de `scan-docs.html`/`exemplarisation.html`,
  infobulles de `reserve.html`/`desherbage-stats.html`) n'a en revanche rien à
  changer : sans défilement interne, coordonnées client et coordonnées
  document coïncident. `window.rpEmbed` (`isEmbedded`, `refresh()`) est la
  petite API exposée par le script pour ces cas.

**Tout ce qui est habillage AUTOUR de l'iframe se règle côté portail, jamais
ici.** La bande blanche au-dessus de l'iframe vient du `padding-top: 15px` de
`#portal .panel-body`, un sélecteur du site hôte : une règle CSS écrite dans
`css/main.css` ou `style.css` ne peut pas l'atteindre (une feuille de styles ne
traverse pas la frontière d'un document — essayé le 2026-09-08, `!important`
compris, sans effet ; commentaire laissé en place dans `css/main.css` pour ne
pas la recréer). Le correctif se pose dans le back-office du portail, au même
endroit que l'écouteur `iframeHeight` :
`#portal .panel-body { padding-top: 0 !important; }`.

Les deux cartes MapLibre (`js/main.js` pour l'exposition, la carte « Nous
trouver » d'`index.html`) passent en **gestes coopératifs**
(`cooperativeGestures`) quand `rp-embedded` est présent : sans ça, la molette
au-dessus d'une carte zoome au lieu de faire défiler la page hôte, et le
visiteur se croit bloqué. Ctrl (⌘) + molette continue de zoomer. Textes
d'aide en français — passés dans l'option elle-même en MapLibre 3.6.2
(exposition), via `locale` en 4.7.1 (accueil) : l'API a changé entre les deux
versions épinglées.

Limite assumée : un élément `position: sticky; top: 0` calé sur le défilement
de la page (la barre d'emplacement `.locbar` de `recolement.html`) ne colle
plus une fois intégré — il n'y a plus de défilement de page à l'intérieur de
l'iframe, et le défilement du site hôte est hors de portée. Les en-têtes de
tableaux collants, eux, sont dans des conteneurs à défilement interne et
continuent de fonctionner. L'équipe utilise de toute façon l'URL Vercel
directe pour les outils internes.

## Traduction de l'interface FR/EN (2026-11-27)

`js/i18n.js`, chargé dans `<head>` **sans `defer`** (juste après
`js/parent-page-height.js`) sur les pages publiques : `index.html`,
`inventaire.html`, `histoire-du-livre.html`, `visionneuse.html`. Le français
des pages reste la source : **aucun balisage par élément**, le script remplace
chaque texte (et `placeholder`/`title`/`aria-label`/`alt`, `<title>`, meta
description) par sa traduction dans **`i18n/en.json`**, clé = texte français
aux espaces près. Valeur vide = pas traduit, le français reste. Le contenu
ajouté ensuite par les scripts est traduit au vol (MutationObserver) ; retour
au français sans rechargement (textes d'origine mémorisés). Section
`patterns` (`{"fr":"{n} résultats","en":"{n} results"}`) pour les textes
construits avec des nombres. `translate="no"` ou `data-i18n-skip` exclut un
élément (titres de livres, noms propres).

- Bascule : tout élément `[data-rp-lang="fr|en"]` — barre `.rp-langbar` en
  haut d'`index.html`. Choix dans `localStorage` `rp_lang`, partagé par la
  visionneuse en iframe ; `?lang=en` le force.
- `npm run i18n:extract` (`scripts/i18n-extract.mjs`) ajoute à `en.json` les
  textes des pages publiques (ou des pages passées en argument), sans jamais
  toucher une traduction existante. Les textes produits par le JavaScript ne
  sont pas dans le HTML : ouvrir la page avec `?i18n=collect`, la parcourir,
  puis `rpI18n.downloadMissing()` en console et
  `npm run i18n:extract -- --merge <fichier>`.
- Limite : un texte coupé par une balise (`Réserve<br><span>patrimoniale</span>`)
  donne deux clés, et une même clé a une seule traduction quel que soit le
  contexte. Les pages pro n'incluent pas le script (une ligne à ajouter).

## Flux de données

```
Export Syracuse (MARC-XML)
  data/xml/notices.xml + data/xml/exemplaires.xml
        │  npm run build (scripts/build-inventory.mjs)
        ▼
  data/inventaire.json + data/build-report.json
        │  fetch()
        ▼
  js/inventaire.js  (catalogue : recherche, filtres, fiches par fonds)
        │  utilisé par
        ▼
  index.html (accordéon « Trouver un document »)   +   analyse-cotes.html
```

Le récolement (`recolement.html`) écrit dans le `localStorage` du navigateur
(source de vérité locale, fonctionne hors ligne) et synchronise
automatiquement chaque changement vers l'état partagé en R2 via
`/api/recolement` (voir « Stockage partagé » ci-dessous) ; `reserve.html`
lit en priorité ce même `/api/recolement` (mis à jour en direct pour tous
les collègues), avec repli sur le fichier `data/recolement.json` committé
si l'API est indisponible. Les deux pages partagent la géométrie de la
réserve (travées, colonnes, armoires) via `js/reserve-shared.js`.

Dans `recolement.html`, le scan de code-barre et le comptage de
non-catalogués sont affichés ensemble, au même endroit (plus d'onglet à
basculer entre les deux — supprimé le 2026-08-14 : les deux outils sont
utilisables sans changer de mode). Seul le type d'emplacement (menu
déroulant « Étagère » / « Armoire » / « Tiroir », juste après le choix de
réserve, `loc.locType`) reste un axe séparé de la réserve/travée
sélectionnée ; le comptage de non-catalogués reste masqué en mode « Non
rangé (hors réserve) », qui n'a pas d'emplacement précis auquel le
rattacher. Les armoires et les tiroirs sont modélisés dans
`js/reserve-shared.js` comme des
pseudo-travées à une seule entrée (`EMPLACEMENTS_ARMOIRE`,
`EMPLACEMENTS_TIROIR` — colonne = quel meuble, étage = tiroir/niveau dans ce
meuble) plutôt que comme des meubles nommés individuellement : ça permet de
réutiliser telle quelle toute la mécanique des travées (stepper
colonne/étage, rendu du plan, calcul d'occupation) des deux côtés. Ne
recommencez pas à ajouter un système de meubles nommés séparé sans relire
d'abord cette partie du code (uniquement dans la réserve patrimoniale ; le
menu déroulant se désactive automatiquement sur « Réserve Douaisienne »).

`data/recolement.json` regroupe en un seul fichier six catégories de
données produites par `recolement.html` (un seul bouton « Exporter le
récolement », un seul export/import à gérer) :
`{ scans:[...], nonCatalogues:[...], videShelves:[...], nonRangeShelves:[...],
lastShelves:[...], noBarcodeCotes:[...] }`.
`videShelves` sert à marquer explicitement qu'une étagère est vide (aucun
livre, catalogué ou non) — utile car le nombre d'étagères réelles par
colonne varie (jusqu'à `maxEt` défini par travée dans
`js/reserve-shared.js`, mais pas toujours atteint) et une étagère vide peut
se trouver au milieu d'étagères remplies ; sans ce marquage, une étagère
sans aucun scan au-delà du dernier scan serait simplement absente du
calcul de `maxEt` par colonne dans `reserve.html`. `nonRangeShelves` sert à
marquer un emplacement contenant des documents de natures différentes en
désordre, impossibles à compter facilement — distinct de « vide » (les
deux boutons dans `recolement.html` sont mutuellement exclusifs : marquer
l'un efface l'autre sur le même emplacement). `lastShelves` (bouton
« Marquer comme dernière étagère de cette colonne ») marque, par colonne
et non par étage (clé `travee|colonne`, sans étage), que la colonne
s'arrête réellement à l'étage courant — sert de plancher à `maxEtageOf()`
dans `reserve.html` à la place du `maxEt` par défaut de la travée, pour
qu'une colonne physiquement plus courte que les autres n'affiche plus de
placeholder « non inventorié » au-delà de son dernier étage réel ; si des
données réelles (scan, non-catalogué, vide, non rangé) existent malgré
tout au-delà de l'étage marqué, `maxEtageOf()` s'étend quand même jusqu'à
elles plutôt que de les faire disparaître. Les anciens exports au
format « tableau plat de scans », ou sans `lastShelves`, restent lus
correctement (import et chargement dans `reserve.html`), pour ne pas
casser d'anciens fichiers en circulation. C'est exactement cette même
forme qui est stockée dans R2 sous la clé `recolement.json` (voir
« Stockage partagé » ci-dessous) — l'export manuel produit toujours un
fichier au même format, utile pour figer un instantané daté.

Rendu du plan (`reserve.html`, 2026-09-02) : `buildPlan()` construit les
~5 400 cases, `refreshPlan()` les met à jour. Le sondage de 45 s passe par le
second : il compare une signature de structure (quelles colonnes, combien
d'étages) et ne rebâtit le DOM que si elle a changé — sinon il se contente de
repeindre `background`/`opacity`/`aria-label` des cases existantes, ce qui
évite aussi de perdre survol et défilement à chaque cycle. `colsOf()`,
`maxEtageOf()` et `hasData()` lisent un index (`GEO_COLS`/`GEO_MAXET`/
`GEO_DEF`, reconstruit une fois par rafraîchissement par
`rebuildGeometryIndex()`) au lieu de rebalayer les six dictionnaires de
données à chaque appel — ils étaient appelés ~800 fois par rendu, soit des
dizaines de millions de `split('|')` toutes les 45 s (183 ms → 2 ms sur un
récolement de 1 900 scans, et l'écart croît avec le nombre de scans).
Cet index inclut `CNT_MANUEL`, que l'ancien balayage oubliait : une étagère
ne contenant que des exemplaires créés via `exemplarisation.html` n'étendait
ni les colonnes ni les étages et disparaissait donc du plan — même nature
d'oubli que le correctif du 2026-08-11 sur `colsOf`/`maxEtageOf`.

Le code couleur du plan (`reserve.html`) est catégoriel, pas un dégradé de
densité : chaque emplacement (travée/colonne/étage, ou meuble/étage pour
armoires et tiroirs) est classé en **catalogué** (bleu, au moins un
exemplaire catalogué via `scans` avec une vraie notice Syracuse — voir
`catalog[bc].manuel` plus bas), **exemplarisé rapide** (orange, aucun
catalogué mais au moins un scan dont le code-barre vient d'un exemplaire
créé via `exemplarisation.html`, pas une notice Syracuse), **non catalogué**
(rouge, ni catalogué ni exemplarisé rapide mais un comptage
`nonCatalogues` > 0), **non rangé** (violet, marqué via `nonRangeShelves`),
**vide confirmé** (vert, marqué via `videShelves`) ou **non inventorié**
(gris, aucune des données ci-dessus) — dans cet ordre de priorité
(`slotState()` dans `reserve.html`, `miniSlotState()` dans
`recolement.html` pour le mini-plan). Quand plusieurs catégories coexistent
sur le même emplacement (ex. un exemplaire catalogué + un exemplarisé
rapidement + une estimation de non catalogués sur la même étagère), la
couleur est un dégradé proportionnel aux trois quantités plutôt que de
masquer entièrement les parts minoritaires (`gradientOf()` /
`miniGradientOf()`). Il n'y a volontairement pas de code couleur par
quantité de livres (impossible à estimer sans mesurer chaque reliure) ; la
quantité reste visible via la largeur des barres et les compteurs dans le
panneau de détail, mais jamais via la couleur globale d'un emplacement.

Récolement en cascade des documents reliés ensemble (2026-08-14) : certains
exemplaires catalogués séparément (barcode et cote propres) sont en réalité
reliés dans un même volume physique (recueils factices — courant pour les
brochures/édits anciens, ex. un groupe de 111 édits et arrêts royaux du
XVIIIe reliés en un seul volume). Syracuse encode ce lien via les champs
MARC `$481` (« aussi relié dans ce volume ») et `$482` (« relié à la suite
de »), sous-champ `$3` = numéro de contrôle (`001`) de l'autre notice.
`indexNotices()` dans `scripts/build-inventory.mjs` construit un graphe non
orienté à partir de ces deux champs (peu importe le sens — en pratique les
deux ne sont pas symétriques : la plupart des notices ne portent que l'un
des deux) et calcule ses composantes connexes (Union-Find), pour regrouper
même des reliures à plus de deux documents. Chaque exemplaire d'un groupe
de ≥ 2 barcodes reçoit un champ `_relies` (liste des autres barcodes du même
volume) dans `data/inventaire.json`. Côté `recolement.html`, `catalog[bc].relies`
reprend ce champ, et `handleScan()` appelle `applyReliureCascade()` juste
après avoir enregistré le scan principal : elle récole automatiquement tous
les barcodes de `relies` au même emplacement (même `travee`/`colonne`/`etage`),
sans attendre qu'on les scanne un par un — chaque scan synthétique porte un
champ `viaReliure:<barcode scanné>` pour rester distinguable d'un vrai scan
physique (badge 🔗 dans les logs « ici »/« tous les scans », note dans le
panneau de feedback). Scanner N'IMPORTE LEQUEL des membres d'un groupe
récole tout le groupe — pas besoin d'identifier lequel est le « principal ».

Rattrapage rétroactif : `scripts/backfill-reliure.mjs` (`--apply` pour
écrire, sinon dry-run) applique la même logique a posteriori sur l'état
partagé R2 déjà accumulé avant l'introduction de la cascade — pour chaque
groupe, si au moins un membre est déjà récolé et que d'autres membres ne le
sont pas encore, ces derniers reçoivent un scan synthétique au même
emplacement (patch `bulkMerge` vers `recolement.json`, jamais d'écrasement
d'un scan existant). Si les membres déjà scannés d'un même groupe sont à des
emplacements DIFFÉRENTS, le script ne tranche pas tout seul : il liste le
groupe en conflit pour vérification manuelle (lien $481/$482 mal posé côté
catalogue, ou erreur de récolement/reliure physique changée depuis le
catalogage). À relancer après tout rattrapage significatif d'un futur export
Syracuse qui introduirait de nouveaux groupes déjà partiellement récolés.
Lancé une première fois le 2026-08-14 sur les 178 groupes détectés à cette
date : 167 scans rétroactifs ajoutés, 11 groupes laissés en conflit (voir
« Groupes en conflit » sur `reliures.html`, ci-dessous, pour un suivi qui
reste à jour au lieu d'un rapport figé).

Groupes créés à la main (`reliures.html`, 2026-08-14) : les liens $481/$482
viennent du SIGB et ne couvrent que ce qui a déjà été exporté — pour relier
deux documents catalogués séparément qu'on découvre reliés physiquement en
réserve sans attendre un prochain export Syracuse, `reliures.html` permet de
créer ces groupes à la main. Stockés dans R2 sous la clé
`reliures-manuelles.json` (`{ groups: { [principalBarcode]: {principal,
members:[barcode,...], ts} }, ignoredSuggestions: { [signature]: {signature,
base, barcodes, ts} } }` — voir « Groupes potentiels » ci-dessous pour
`ignoredSuggestions` ; `api/reliures-manuelles.mjs` normalise à la volée
l'ancien format à plat `{ [principal]: group }` s'il en retrouve un — même
patron GET public/POST authentifié/compare-and-swap que le reste), fusionnés
côté client dans `catalog[bc].relies` par `js/reliures-manuelles-shared.js`
(`applyManualReliureGroups()`, lit `state.groups`), en plus des groupes
Syracuse (`_relies`) déjà présents — sans distinction ensuite entre les deux
sources : la cascade dans `recolement.html` traite les deux de façon
identique. Un même barcode n'appartient qu'à un seul groupe à la fois
(appartenance exclusive, appliquée côté serveur dans `applyPatch()` du patch
`addMember` : ajouter un membre à un groupe le retire automatiquement de
tout autre groupe où il figurait déjà). `reliures.html` affiche aussi en
direct les « groupes en conflit » (membres déjà récolés à des emplacements
différents, toutes sources confondues, recalculé à chaque scan/suppression
plutôt que figé comme le rapport du script de rattrapage) — même algorithme
que `scripts/backfill-reliure.mjs` (union-find sur `_relies` +
`reliures-manuelles.json`, comparaison des emplacements des membres déjà
présents dans `/api/recolement`), réimplémenté côté client faute de pouvoir
partager du code entre un script Node et une page statique sans bundler.

Groupes potentiels détectés dans les cotes (`reliures.html`, 2026-08-14,
panneau « Groupes potentiels détectés dans les cotes ») : suggère des
groupes que $481/$482 n'ont pas captés, à partir de la forme de la cote
plutôt que du catalogage — dans le fonds Imprimés, une cote de base
(`I-d-19-1855`) suivie d'un suffixe `-N`, `-N bis/ter/quater` ou `-N/M`
indique souvent (pas toujours) un document trouvé avec un autre document
partageant la même base. `coteBase()` dans `reliures.html` retire ce dernier
suffixe (regex `COTE_SUFFIX_RE`) ; tous les barcodes du catalogue partageant
la même base forment une suggestion, sauf si un groupe existant (Syracuse ou
manuel) les couvre déjà entièrement. **Compromis précision/rappel assumé et
mesuré empiriquement (2026-08-14) sur l'export courant** : ce motif capture
123 des 178 groupes $481/$482 réels (69 % de rappel) mais génère aussi 1399
suggestions qui n'ont *aujourd'hui* aucun groupe confirmé correspondant — la
plupart sont probablement du bruit (une cote qui se termine par `-N` est
aussi, tout simplement, la forme *normale* d'une cote complète, sans que ça
implique une reliure commune ; une variante restreinte aux seuls suffixes
bis/ter/fraction tombe à 2/178 de rappel, donc écartée). Volontairement
traité comme une liste à trier par un humain, pas une détection fiable :
panneau replié par défaut et rendu paresseux (le calcul ne se fait qu'à
l'ouverture — inutile de payer le coût pour ~1400 entrées à chaque scan),
paginé (`SUGG_PAGE_SIZE = 20`), triable/filtrable par cote ou code-barre.
Chaque suggestion propose soit de créer le groupe (premier membre, trié par
`compareCotes`, pris comme principal — modifiable ensuite via « Reprendre »
dans le tableau des groupes), soit de l'écarter (bouton « ✕ Ignorer cette
suggestion ») : l'écart est mémorisé dans `ignoredSuggestions`, clé =
barcodes du groupe suggéré triés et joints par `|` — stable d'un rebuild à
l'autre (indépendant de `_relies`, donc un `npm run build` ou un nouveau
récolement ne fait pas réapparaître une suggestion déjà écartée), mais si la
composition du groupe suggéré change (un nouveau document apparaît sous la
même base), la signature change aussi et la suggestion redevient « neuve »
volontairement — considéré comme un cas réellement différent à rejuger, pas
une réapparition d'un bruit déjà tranché. Chaque suggestion affiche, pour
chacun de ses membres, son emplacement s'il a déjà été scanné dans le
récolement courant (`/api/recolement`) — sert à aller vérifier physiquement
le volume repéré plutôt que de le chercher à l'aveugle dans toute la
réserve ; les suggestions dont au moins un membre est déjà localisé sont
triées en premier.

Le flag `manuel` qui distingue « exemplarisé rapide » de « catalogué »
circule ainsi : `js/exemplaires-manuels-shared.js` pose `_manuel:true` sur
chaque enregistrement converti → le fetch du `catalog` dans
`recolement.html` le recopie en `catalog[bc].manuel` → `handleScan()` le
recopie sur chaque `record` de `scans` (`manuel: cat ? !!cat.manuel : …`,
même logique que pour `cote`/`titre`/`auteur`) → `parseRecolement()` dans
`reserve.html` (et `buildLocalSlotState()` dans `recolement.html` pour le
mini-plan) sépare `CNT` (vraiment catalogués) de `CNT_MANUEL` en se basant
sur ce flag. Un exemplaire créé avec emplacement directement depuis
`exemplarisation.html` pose aussi `manuel:true` sur le patch `scan` qu'il
envoie à `/api/recolement`, sans attendre un premier rescan physique.

Les « Statistiques avancées du récolement » (bas de `recolement.html`)
listent plusieurs catégories de problèmes, chacune dans un `<details>`
repliable (rendu paresseux — le tableau détaillé n'est reconstruit que si
le panneau est ouvert, pour ne pas payer le coût DOM à chaque scan — et
paginé, `ADV_PAGE_SIZE` lignes par page avec Précédent/Suivant, plutôt
qu'un plafond qui tronquerait la liste : la catégorie « jamais scannés »
peut compter plusieurs milliers d'entrées) : **codes-barres endommagés**
(`scans` avec `barcodeAbime:true`, saisis à la main faute de pouvoir être
scannés), **scannés non catalogués** (un scan (`scans`, avec une cote
saisie via le champ « Renseigner » du feedback faute de correspondance au
moment du scan) dont le code-barre reste absent du `catalog` *actuel* —
comparaison en direct à chaque rendu, pas figée sur les `titre`/`auteur`
enregistrés au moment du scan : un exemplaire sort tout seul de cette liste
dès qu'un nouvel export Syracuse le fait apparaître dans le catalogue — ex.
correction d'une mauvaise localisation côté SIGB — sans avoir besoin de le
rescanner ; à distinguer des exemplaires `manuel` d'`exemplarisation.html`,
exclus via leur flag `manuel`) et **jamais scannés** (différence entre les
codes-barres de `catalog` et ceux de `scans` — potentiellement perdus, ou
récolement pas encore fait sur cet exemplaire). Ces tableaux (ainsi que
« anomalies de classement », voir plus bas — mais pas « scannés non
catalogués », pour qui le code-barre est justement absent du catalogue au
moment du scan) affichent aussi, quand elle est connue, une colonne
**Piège** (2026-08-27) — le champ Syracuse indiquant un statut particulier
de l'exemplaire (« Pilon », « Braderie », « En magasin », « Exclu
DEFINITIVEMENT du prêt Consultation sur place »…, MARC 921$a/$b/$c),
propagé jusque dans `catalog[bc].piege` puis `record.piege` (comme
`etat`/`fonds`), pour repérer un exemplaire à traiter sans avoir à rouvrir
Syracuse pour chaque code-barre suspect. Deux sources selon le fonds,
posées par les scripts de build (jamais recalculé côté client) : côté
magasins, `build-magasins.mjs` reprend tel quel le champ déjà résolu par
l'export GESMARC de `bib.xml` (`props['Pièges']`, ex. "Exclu
DEFINITIVEMENT du prêt Consultation sur place") ; côté réserve,
`data/xml/exemplaires.xml` (MARC-XML) ne porte que les codes bruts
(921$a = nature de l'exclusion, 921$b = motif, 921$c = note libre), donc
`build-inventory.mjs` les résout à la main via `PIEGE_A_LABELS`/
`PIEGE_B_LABELS` (table relevée exhaustivement depuis les couples
(Code)/(Libellé) de `bib.xml` — les deux exports partagent la même table de
codes Syracuse ; le code `3` de `PIEGE_A_LABELS` fait exception, sans
libellé dans cette table côté Syracuse — mappé en dur vers `"Magasin"`,
2026-09-01, confirmé par l'équipe) et les concatène dans le même format que le champ
« Pièges » de GESMARC, pour un rendu identique côté `recolement.html` quel
que soit le fonds d'origine. Chaque panneau a un bouton d'export (`.txt`,
un code-barre par ligne, respectant la recherche en cours). Il n'y a
volontairement plus de mécanisme « ✓ Réglé/↺ Rouvrir » (retiré le
2026-08-27, jugé inutile à l'usage) : ces
tableaux reflètent toujours l'état brut des données, sans notion de
problème « traité » distincte du scan/catalogage réel. Depuis la même date,
les magasins ne forment plus un seul groupe combiné mais trois groupes
indépendants (2e/5e/6e étage), voir plus bas « Récolement des magasins
d'étage » pour le détail.

`histoire-du-livre.html` est indépendante de ce flux : elle charge ses
propres CSV (`csv/Professionnels.csv`, `Individus.csv`, `Documents.csv`,
`Lieux.csv`, `Imprimeries.csv`, `periodiques.csv`, `auteurs.csv`) via
`js/main.js` pour peupler la carte MapLibre.

## Magasins 2e/5e/6e étage (catalogue filtré)

`magasins.html` donne un catalogue navigable (recherche, tri, pagination,
filtres étage et secteur) des collections des magasins d'étage (2e, 5e et
6e, adulte et jeunesse). Depuis 2026-08-26, la source est `xml/bib.xml` —
l'export complet de la bibliothèque (R2, pas de repli local committé,
fichier de plusieurs centaines de Mo), récupéré par
`scripts/build-magasins.mjs` → `data/magasins.json` +
`data/magasins-build-report.json`. Ce flux est indépendant de
`npm run build` / `data/inventaire.json` : lancez `npm run build:magasins`
séparément après un nouvel export + `npm run upload:bib`.

Avant 2026-08-26, ce catalogue venait d'un export Syracuse dédié
(`xml/magasin/notices.xml.xml` + `exemplaires.xml.xml`, MARC-XML classique)
qui ne couvrait que le 2e/5e étage et excluait volontairement le 6e (motif
historique : ces deux fichiers restent dans R2, mais depuis 2026-09-10 plus
aucun script ne les lit — `build-desherbage.mjs`/Rotobib est lui aussi passé
à `bib.xml`, voir plus bas). `bib.xml` est un export "GESMARC" à plat (voir
`scripts/lib/gesmarc.mjs`), pas du MARC-XML : chaque exemplaire porte
directement `Titre`/`Auteur`/`Editeur`/`Publié le` (pas de jointure
notice/exemplaire nécessaire), une `Bibliothèque (Libellé)` (le réseau
Douai-Cuincy expose plusieurs bibliothèques dans le même export — on ne
garde que celles dont le libellé commence par "Douai", ce qui exclut
notamment "Médiathèque départementale") et une `Section (Libellé)`.

Filtre magasins (`build-magasins.mjs`) : `Section (Libellé)` vaut
exactement `"Magasin"` (adulte, ~40 000 exemplaires sur l'export du
2026-08-26) ou `"Magasin Jeunesse"` (~23 000) — les deux sont gardés et
distingués via le champ `_secteur` (affiché "Adulte"/"Jeunesse" dans
`magasins.html`). Contrairement à l'ancien export, **le 6e étage n'est
plus exclu** : au sein de chacune de ces deux sections, 2e/5e étage (cotes
numériques) et 6e étage (cotes littérales/Dewey) cohabitent toujours dans
le même export, distingués a posteriori par la forme de la cote — seule la
sémantique change (un marquage `_coteDigitRun` présent/absent plutôt qu'un
filtre d'exclusion) :

**Ce filtre de section n'est plus appliqué au niveau du build depuis
2026-08-26** (demande explicite) : `data/magasins.json` garde en réalité
TOUS les exemplaires de la bibliothèque de Douai, avec un flag `_isMagasin`
qui distingue ceux dont `Section (Libellé)` vaut Magasin/Magasin Jeunesse
du reste. Depuis 2026-09-01, `_isMagasin` vaut aussi `true` pour un
exemplaire dont le piège (`props['Pièges']`, texte libre — voir plus haut
« Le code couleur du plan » pour la mécanique générale du champ `piege`)
contient « en réserve » (`isPiegeEnReserve()`/`PIEGE_EN_RESERVE_RE` dans
`build-magasins.mjs`, test par sous-chaîne insensible à la casse — le champ
peut combiner plusieurs pièges en texte libre, ex. « Exclu DEFINITIVEMENT du
prêt en réserve »), même si sa `Section (Libellé)` Syracuse n'est pas
Magasin/Magasin Jeunesse : demande explicite de l'équipe, un exemplaire
ainsi marqué doit compter comme du magasin. Ne matche pas « Réserve
Patrimoniale »/« Réserve Saint Exupery » (pas de « en » devant « réserve »
dans ces libellés-là, eux-mêmes des pièges Syracuse distincts). `magasins.html` filtre lui-même sur `_isMagasin` côté client à la
réception du fetch, donc son comportement affiché ne change pas ; le flag
`_secteur` reste la section brute (pas forcément Adulte/Jeunesse pour un
exemplaire hors magasin). Raison de ce changement : `recolement.html`
(section « Récolement des magasins d'étage » plus bas) a besoin de
reconnaître au scan n'importe quel code-barre de la bibliothèque, même
catalogué sous une autre section, pour signaler l'anomalie de classement
plutôt que d'afficher « inconnu du catalogue ». Cette page en construit un
catalogue unique couvrant tout le fichier, où `isMagasin` distingue le
périmètre des statistiques de progression (il y a eu, du 2026-08-26 au
2026-09-02, deux catalogues séparés pour cela — voir « Détection des
anomalies de classement »). Un exemplaire hors magasin porte un `_fondsLabel` = sa
section Syracuse réelle (`"Adulte"`, `"Réserve"`…) plutôt qu'un libellé de
magasin, pour que cette anomalie soit lisible dès l'affichage du fonds au
scan. Le rapport de build distingue les deux volumes : `stats.kept` reste
le compte "magasins" uniquement (ce qu'affichent `magasins.html`/
`admin.html`), `stats.keptTotalDouai` est le nouveau total toute
bibliothèque confondue.

- **2e/5e étage** : cotes à numérotation séquentielle de 5 ou 6
  chiffres — `100350`, `156235` — parfois avec un zéro de tête
  (`0100011` → `100011`), parfois suivies d'un tiret et d'un complément de
  volume/tome (`104391-182 JOR` → le numéro reste `104391`), parfois
  écrites avec un point comme séparateur de milliers pour un nombre à 5
  chiffres (`12.352` = 12352).
- **6e étage** : cotes purement littérales (`R GRI`, `BD TSI`) ou indices
  Dewey classiques à 3 chiffres avant le point (`940.21`, `330.122` — le
  préfixe à 3 chiffres est justement ce qui les distingue du séparateur de
  milliers ci-dessus : un vrai numéro d'enregistrement à 5 chiffres n'a
  jamais 3 chiffres avant le point).

Particularité de `bib.xml` : la cote n'est pas portée par un seul champ
(`930$g` en MARC-XML) mais éclatée sur 3 propriétés indépendantes — `"Cote
n° 1"`, `"Cote n° 2"`, `"Cote n° 3"` (ex. `"166010"`/`""`/`""`, ou
`"R"`/`"GRI"`/`""`, parfois même une classification Dewey secondaire dans
le 3e champ à titre d'information, ex. `"166010"`/`"JAF"`/`"320.966"`).
`build-magasins.mjs` les rejoint (espace comme séparateur) **avant**
d'appliquer `magasinDigitRun()` (même algorithme qu'auparavant : fusionner
un éventuel point « 1-2 chiffres.3 chiffres » en un seul nombre, puis
chercher un groupe de chiffres consécutifs de longueur 5 ou 6 n'importe où
dans la cote jointe) — vérifier les 3 champs plutôt qu'un seul est
nécessaire pour ce nouvel export (demande explicite, 2026-08-26). Les
champs de sortie `930$g`/`930$h`/`930$i` de `data/magasins.json`
correspondent directement à `Cote n° 1/2/3`.

`210$d` (année/date affichée dans la colonne "Éditeur / Publié le" de
`magasins.html`) vient de la propriété `Publié le` de `bib.xml` — absente
de l'export du 2026-08-26 (un nouvel export l'ajoutant était en cours au
moment de cette migration), donc vide tant qu'un export la contenant n'a
pas été rechargé via `npm run upload:bib` + `npm run build:magasins`. La
colonne "Entrée" (date d'entrée) de l'ancien `magasins.html` a été retirée :
`bib.xml` ne porte pas d'équivalent au `920$d` de l'ancien export MARC-XML.

`data/xml/magasin/` et `data/xml/all/` (anciens exports, gitignorés comme
tout `data/xml/`) ne sont plus lus par aucun script depuis 2026-09-10
(`build-desherbage.mjs`/Rotobib est passé à `bib.xml` ce jour-là, voir plus
bas) — pas retirés de R2 pour autant, comme les autres exports devenus
obsolètes.

## Cotes numériques (repérage dans le catalogue complet)

`cotes-numeriques.html` (2026-08-18) répond à un besoin de tri que le SIGB
ne permet pas de faire assez finement : repérer, dans **toute** la
bibliothèque, les exemplaires dont la cote est un numéro d'enregistrement
séquentiel à 5 ou 6 chiffres, pour pouvoir exporter leurs codes-barres et
les rajouter en panier dans le SIGB.

Depuis 2026-08-26, la source est `xml/bib.xml` (export complet de la
bibliothèque, format GESMARC — voir « Magasins 2e/5e/6e étage » ci-dessus
pour le détail du format et `scripts/lib/gesmarc.mjs`), récupéré par
`scripts/build-cotes-numeriques.mjs` (`npm run build:cotes-numeriques`)
dans `data/xml/bib.xml` (pas de repli local committé). Seul le filtre
`Bibliothèque (Libellé)` commençant par
"Douai" est appliqué — **aucun filtre de section** : contrairement à
`build-magasins.mjs`, ce script scanne bien toute la bibliothèque (pas
seulement les magasins), pour repérer une éventuelle anomalie de classement
(une cote numérique qui traînerait hors d'un magasin). Avant 2026-08-26, la
source était `xml/all/catalogue.xml` (MARC-XML, exemplaires seuls, sans
titre/auteur) — ce fichier reste dans R2 mais n'est plus lu par ce script.
Sortie : `data/cotes-numeriques.json` + `data/cotes-numeriques-build-report.json`
(même mécanique d'archivage `-previous.json` que les autres builds).

Comme pour les magasins, la cote de `bib.xml` est éclatée sur 3 propriétés
(`Cote n° 1/2/3`, → `930$g`/`930$h`/`930$i` dans la sortie) qui sont
jointes (espace) avant toute analyse. Règle de détection
(`numericLocDigitRun()` dans `build-cotes-numeriques.mjs`, appliquée à cette
cote jointe, volontairement **plus stricte** que `magasinDigitRun()` de
`build-magasins.mjs` — choix explicite fait pour ce jeu de données, pas un
oubli) : après avoir fusionné un éventuel point « 1-2 chiffres.3 chiffres »
(séparateur de milliers, ex. « 11.268 » → « 11268 », « 138.678 » →
« 138678 » — ne fusionne pas un préfixe Dewey à 3 chiffres comme
« 168.66 »/« 325.5 », qui restent en morceaux de 3+2/3+1 chiffres), on
cherche un groupe de chiffres consécutifs faisant EXACTEMENT 5 ou 6 chiffres
**ET commençant par le chiffre « 1 »** (zéro de tête sur un groupe de 7
retiré avant de mesurer, comme pour les magasins). Un groupe à 5 ou 6
chiffres qui ne commence pas par « 1 » est délibérément écarté, même s'il
pourrait s'agir d'un vrai numéro d'enregistrement — cf. `nearMissSample` du
rapport de build pour les cotes concernées par ce cas. Cette restriction
supplémentaire (absente de la règle magasins) est une demande explicite,
pas déduite de la forme de l'export — à ne pas assouplir sans revalider.

Avant cette règle numérique, un test écarte les cotes de la **Réserve
Douaisienne** : préfixe « D » (± un espace, casse indifférente — « D138678 »,
« D 138678 », « d100784 ») juste devant le numéro (testé sur la cote jointe).
Sans ce test, ces cotes seraient gardées à tort : leur numéro (après le
« D ») a la même forme 5/6 chiffres commençant par « 1 » que les vraies
cotes 2e/5e étage. Compteur et échantillon dans le rapport de build
(`stats.douaisienneExcluded`, `douaisienneSample`).

`cotes-numeriques.html` reprend le patron de `magasins.html` (recherche,
tri par colonne, pagination) : cote, étage, titre, auteur, « Bibliothèque ·
Section » (les valeurs brutes `_bibliotheque`/`_section` de `bib.xml`,
concaténées — sert justement à repérer une cote numérique détectée hors
d'un magasin, ex. en section « Adulte » ou « Réserve » plutôt que
« Magasin »), publié le (`Publié le` de `bib.xml`, vide tant qu'un export
le portant n'a pas été chargé), code-barre. Contrairement à l'ancien export
MARC-XML (exemplaires seuls, sans titre/auteur), `bib.xml` porte titre et
auteur par exemplaire — plus besoin de s'en passer. Les colonnes indice
Dewey/type/date d'entrée de l'ancienne version ont été retirées : `bib.xml`
ne porte pas d'équivalent à `930$i`/`920$t`/`920$d` de l'ancien export.
Trois boutons d'export en .txt (un code-barre par ligne, même convention
que les exports des « Statistiques avancées » de `recolement.html`) :
« Exporter (filtre actuel) » respecte la recherche texte et le menu
déroulant d'étage ; « 2e étage » / « 5e étage » exportent directement
l'étage correspondant (en respectant la recherche texte, mais **sans**
dépendre du menu déroulant — pas besoin de le changer avant de cliquer).
Cet outil est un pur repérage/tri, indépendant du récolement/de la réserve
(pas d'écriture vers `/api/recolement`, pas de notion d'emplacement
travée/colonne/étage) — volontairement laissé simple, sur demande explicite
plutôt qu'une intégration au plan de la réserve. Contrairement à
`magasins.html`, il n'y a pas de menu « 6e étage » ici : ce script ne garde
que les cotes numériques 5/6 chiffres commençant par « 1 » (voir règle de
détection ci-dessus), donc jamais de cote littérale/Dewey (6e étage) dans
`data/cotes-numeriques.json`.

Étage (2e/5e) : dérivé côté client uniquement (`etageOf()` dans
`cotes-numeriques.html`, pas dans le script de build) à partir de
`_coteDigitRun` déjà présent dans `data/cotes-numeriques.json`. Chacune des
deux longueurs de cote (5 ou 6 chiffres) a sa **propre** séquence
d'enregistrement et donc son propre seuil de bascule — comparer un numéro à
5 chiffres et un numéro à 6 chiffres sur une même échelle n'aurait aucun
sens (`ETAGE_THRESHOLDS = { 5: 13830, 6: 133530 }`) : cote ≤ seuil de sa
longueur → 2e étage, au-delà → 5e étage, seuil inclus dans la borne basse.
Ces deux seuils sont une donnée métier fournie par l'utilisateur, pas
déduits de l'export — à revalider avec lui si un futur export venait à
décaler ces plages. Le panneau de stats affiche le compte par étage
(calculé sur `ROWS`, indépendamment du rapport de build) et un menu
déroulant permet de filtrer le tableau (et donc l'export .txt) par étage.

## Synchronisation incrémentale Syracuse (2026-09-09)

`data/magasins.json` ne se met à jour qu'au rythme d'un export `bib.xml`
(mensuel dans les faits). `API-SYRACUSE.MD` (non commité — document de
travail sur l'API interne, non documentée, du portail public
`bm-douai.fr`) a établi qu'un champ Solr interne, `timestamp`, permet de
repérer les notices modifiées récemment, et que
`ILSClient.svc/GetHoldings` expose le détail par exemplaire (cote,
code-barre, section, statut) — voir ce document pour l'exploration complète
(endpoints, formats de requête, mesures de coût). Un protocole de
validation en conditions réelles (2026-09-09) a confirmé le meilleur cas :
une cote modifiée dans Syracuse est détectable en moins d'une minute, avec
la valeur à jour.

Le moteur de synchronisation (déclenchement compris) a d'abord été construit
seul, borné aux trois premières phases du plan — le temps d'observer en
production que le rythme d'appel reste sage et que les données collectées
sont justes, avant d'y raccrocher une première fusion dans l'affichage
(voir plus bas).

- **`api/syracuse-tick.mjs`** — le moteur de delta. `POST
  /api/syracuse-tick`, non authentifié (il n'écrit aucune donnée fournie
  par l'appelant, il ne fait qu'avancer un job déjà entièrement défini côté
  serveur), déclenché en tâche de fond par `js/syracuse-sync-trigger.js`.
  Volontairement **pas** un proxy générique vers `Search.svc/Search` ou
  `GetHoldings` : les exposer en passthrough public serait le vrai risque
  de surcharge, pire que ce que la synchro cherche à éviter — n'importe qui
  pourrait relayer des requêtes illimitées vers Syracuse à travers notre
  propre domaine, sans la friction d'un navigateur. `search()`/
  `getHoldings()` restent des fonctions internes (exportées uniquement pour
  être testables isolément, jamais routées).

  Garde-fous, tous vérifiés **avant** le moindre appel réseau vers
  Syracuse, aucun reporté à une phase ultérieure :
  - **Plancher de 5 min + verrou anti-concurrence** (`claimSlot()`) : posés
    via une écriture `r2CasUpdate` sur `syracuse-sync.json` — le CAS
    garantit qu'un seul appel concurrent « prend la main », un second appel
    presque simultané relit l'état que le premier vient de poser et se
    déclare `too-soon`/`in-progress` à son tour, sans structure de verrou
    séparée. Un verrou resté posé plus de 2 min est considéré issu d'une
    invocation plantée et peut être repris, plancher ignoré.
  - **Jamais de `Promise.all` entre appels Syracuse** : boucle `for`
    séquentielle, 300 ms d'attente entre deux appels quels qu'ils soient
    (recherche comprise), au plus 10 `GetHoldings` par tranche
    (`MAX_HOLDINGS_PER_TICK`) — budget mesuré ~6,5 s, confortable sous la
    limite par défaut d'une fonction Vercel (aucun `maxDuration`
    n'est configuré dans `vercel.json`).
  - **Comparaison avant écriture** : une réindexation en masse bouge
    `timestamp` sans changer le contenu (mesuré dans `API-SYRACUSE.MD`,
    +16 222 notices en une journée sur un pic) — l'état ne grossit que sur
    un vrai changement de cote/section/site/statut.
  - **Filtre de site** (`TARGET_SITES`/`SITE_FILTER`, 2026-09-09, demande
    explicite) : la requête `search()` du delta ajoute
    `AND (LocationSite_exact:"Douai Marceline Desbordes-Valmore" OR
    LocationSite_exact:"Douai Réserve Patrimoniale")` — les deux seuls sites
    physiques que couvrent `recolement.html`/`reserve.html`/`magasins.html`.
    Ce champ Search (facette §5/§7 d'`API-SYRACUSE.MD`) est le même axe que
    `h.Site`/`h.SiteCode` de `GetHoldings` et que `Bibliothèque (Libellé)`
    de `bib.xml` (§16-17) — déjà filtré ainsi, mais plus largement
    (`bibliotheque.startsWith('Douai')`, donc « Douai La Micheline » y
    compris), dans `build-magasins.mjs`. Ici volontairement plus étroit que
    « tout Douai » : compromis accepté en connaissance de cause — un
    exemplaire mal rattaché à un AUTRE site Syracuse ne fera plus remonter
    de correction fraîche via cette surcouche. **Sans conséquence sur la
    détection d'anomalies de classement elle-même** (`ADV_CATS.horssection`
    dans `recolement.html`) : elle vient du rebuild XML complet mensuel, pas
    de cette synchro incrémentale — seule la fraîcheur cote/titre/auteur
    d'un tel exemplaire serait perdue, jamais le signal d'anomalie. Un
    filtre par site n'ajoute ni appel ni latence (une clause en plus dans le
    même `QueryString`, toujours un seul `search()`) ; il en économise
    plutôt — le portail Syracuse dessert plus que le réseau de Douai (voir
    « Médiathèque départementale », déjà exclue ailleurs), et une partie des
    notices détectées avant ce filtre déclenchait un `GetHoldings` que la
    page ignorait de toute façon ensuite (code-barre absent du catalogue).
    Effet de bord accepté sur le coupe-circuit ci-dessous
    (`SANITY_CHECK_QUIET_MS`) : un périmètre plus étroit peut rester
    silencieux plus de 12 h en usage normal (week-end...), ce qui déclenche
    plus souvent la requête de contrôle — sans risque, puisqu'elle reste
    volontairement non filtrée et ne coupe la synchro que si le champ
    `timestamp` a réellement disparu de tout le portail.
  - **Tri `timestamp` décroissant** (`SortField:'timestamp', SortOrder:1`
    dans `search()` — accepté bien qu'absent de `d.Sorts`, §19) : sans ce
    tri, une modification toute fraîche se retrouve n'importe où dans une
    fenêtre en retard de plusieurs jours (potentiellement des dizaines de
    milliers d'entrées, voir l'amorçage ci-dessous) — des milliers de
    tranches avant d'être atteinte au rythme d'une tous les 5 min. Avec le
    tri, elle apparaît près du sommet dès la première tranche de cette
    fenêtre (`windowEnd` fixe). Diagnostiqué le 2026-09-09 : une cote
    modifiée à 09:39 n'apparaissait toujours pas sur le site après
    rechargement — cause combinée de l'amorçage jamais déclenché (aucun
    tick n'avait encore tourné en production, voir ci-dessous) et de
    l'ordre non trié sur un retard initial de ~32 000 notices. Vérifié en
    direct que le tri fonctionne (`Query.SortField`/`SortOrder` échoués
    dans la réponse) mais que des réindexations en masse concurrentes
    peuvent placer plus de 100 notices « plus récentes » qu'une
    modification faite 15 min plus tôt (elles aussi timestampées
    « maintenant » sans changement réel) — retarde de quelques tranches,
    jamais indéfiniment (contrairement à un ordre arbitraire sur 32 000
    entrées).
  - **Amorçage sur la date du dernier rebuild XML, pas sur « maintenant »**
    (`resolveBootstrapLastSync()`) : au tout premier passage (`lastSync`
    jamais posé), la tranche ne fait aucun appel Syracuse — elle lit
    `data/magasins-build-report.json` sur le déploiement lui-même
    (`origin` dérivé des en-têtes `host`/`x-forwarded-proto` de la requête
    entrante, pas un domaine supposé fixe) et prend son `generatedAt` comme
    point de départ, avec repli sur `now` si cette lecture échoue. Bug
    corrigé le jour même de la première implémentation (2026-09-09) :
    partir de `lastSync = epoch` aurait fait chercher *tout l'historique*
    depuis toujours ; partir de `now` aurait au contraire laissé un trou
    permanent entre le dernier export `bib.xml` et le démarrage réel de la
    synchro. Amorcer sur `generatedAt` ferme ce trou : le socle XML
    (ponctuel) et la fraîcheur API (continue) se raccordent exactement,
    sans intervalle non couvert. Conséquence acceptée sur ce premier
    démarrage : l'écart avec le dernier rebuild peut représenter des
    dizaines de milliers de notices (§19-20, ~32 000 sur une semaine de
    retard mesurées). Sans risque de surcharge pour autant : le débit par
    tranche est identique quel que soit le volume restant, seul le temps
    total de rattrapage varie — voir « Cadence relevée » ci-dessous pour le
    réglage de ce débit.
    Après un futur rebuild, `{type:'reset'}` (voir `api/syracuse-sync.mjs`)
    remet `lastSync` à zéro, et le prochain amorçage se recale
    automatiquement sur le nouveau `generatedAt` — rien à retoucher dans ce
    fichier à chaque rebuild.
  - **Fenêtre glissante avec curseur** (`cursor: {windowEnd, page,
    offsetInPage}`) : une fois `lastSync` posé, la fenêtre `[lastSync,
    windowEnd]` reste fixe tant qu'il reste des pages à traiter, `lastSync`
    n'avance que quand elle est intégralement épuisée — une notice n'est
    donc ni sautée ni retraitée indéfiniment sur un pic. Limite connue et
    documentée dans le fichier : la requête est reconstruite à chaque
    tranche plutôt que de réinjecter le `Query` normalisé du serveur, donc
    rien ne garantit l'ordre exact des résultats d'une page déjà
    partiellement consommée si l'index bouge entre deux tranches — risque
    étroit (une page ne s'étale que sur ~2-3 tranches) et auto-cicatrisant
    (rattrapé à la prochaine modification de la notice concernée, ou par
    le rebuild mensuel complet).
  - **Interrupteur automatique** : 3 tranches en échec d'affilée →
    `enabled:false` dans l'état. Seul un `POST` authentifié vers
    `/api/syracuse-sync` (`{type:'setEnabled', enabled:true}`) peut le
    relever — décision humaine requise, pas de redémarrage automatique.
  - **Détection de la disparition du champ `timestamp`** : si aucune
    notice n'est détectée depuis plus de 12 h alors que la baseline mesurée
    est de ~200 à 800/jour, une requête de contrôle ponctuelle
    `timestamp:[* TO *]` confirme — si elle aussi renvoie 0, coupure
    automatique (le champ a probablement disparu d'une mise à jour
    Syracuse). Ne coûte rien tant que le flux est normal.
  - Titre/auteur/date (`dt`, depuis `Resource.Dt`) ne viennent **pas** de
    `GetHoldings` (qui ne les expose pas, §16) mais de la réponse `Search`
    déjà en main pour la même notice — pas d'appel supplémentaire. `dt`
    sert notamment à corriger les dates de publication cassées côté
    catalogue affiché (voir la fusion côté client à venir).

**Cadence relevée (2026-09-09)** : la cadence d'origine (10 `GetHoldings`
par tranche, plancher de 5 min) rendait le rattrapage du retard initial
(~32 000 notices) interminable — aggravé par des sessions de correction en
masse côté équipe (pièges corrigés sur de nombreux exemplaires d'un coup),
diagnostiquées en conditions réelles le jour même : une notice modifiée
n'apparaissait toujours pas sur le site après plusieurs rechargements.
Resserrée ainsi :

| Constante | Avant | Après |
|---|---|---|
| `FLOOR_MS` | 5 min | 1 min |
| `MAX_HOLDINGS_PER_TICK` | 10 | 40 |
| `RESULT_SIZE` | 25 | 50 (max autorisé, §11) |

Soit ~20× de débit (5× la fréquence des tranches × 4× leur taille). **Le
seul levier qui protège réellement Syracuse, `CALL_SPACING_MS` (300 ms
entre deux appels quels qu'ils soient), n'a volontairement pas bougé** :
FLOOR_MS et MAX_HOLDINGS_PER_TICK ne changent que la durée et la fréquence
des rafales, jamais leur intensité crête. Une tranche de 40 `GetHoldings`
prend ~33 s (mesuré), d'où `export const config = { maxDuration: 45 }`
(`api/syracuse-tick.mjs`) — 45 s choisi pour rester sous `FLOOR_MS` (garder
un vrai repos entre deux tranches, pas pousser jusqu'au plafond du plan) ;
absent de tout le reste du projet jusqu'ici. `LOCK_STALE_MS` (2 min) reste
très au-dessus de cette durée réelle, donc `claimSlot()` ne confond
toujours pas une tranche normale avec une invocation plantée.

**Historique du déploiement, pour ne pas reproduire les deux mêmes
erreurs :**

1. Premier essai (commit `2c6462a`, 2026-09-09) : `export const config = {
   maxDuration: MAX_DURATION_S }`, où `MAX_DURATION_S` était une constante
   déclarée plus haut dans le fichier. **Build Vercel en échec**, avec pour
   seul message `Error: Unhandled type: "Identifier"` — visible seulement
   en ouvrant les logs de déploiement détaillés (le résumé ne dit rien).
   Diagnostiqué d'abord à tort comme un dépassement de la limite du plan
   Hobby (l'équipe a dû recopier le message d'erreur exact pour trancher).
   **Cause réelle** : l'analyse statique de Vercel qui extrait
   `maxDuration` de ce `config` fait un simple parcours d'AST, sans
   exécuter le module — elle sait lire un nombre écrit en dur, pas
   résoudre une référence vers une autre constante. **Leçon : la valeur de
   `maxDuration` DOIT être un littéral numérique écrit directement dans
   l'objet `config`, jamais une variable, même triviale.**
2. Le temps de comprendre la vraie cause, `MAX_HOLDINGS_PER_TICK` est
   brièvement revenu à 10 et le `config` a été retiré (déploiement de
   repli, sûr). Une fois l'hypothèse « limite de plan » posée (avant
   d'avoir le message d'erreur exact), vérification faite dans la
   documentation Vercel officielle : avec Fluid Compute (actif par défaut
   aujourd'hui), le plan Hobby autorise par défaut jusqu'à 300 s de
   `maxDuration` — largement au-dessus de 45 s. Utile à savoir si le
   besoin de dépasser ~33 s par tranche se représente : la marge existe
   réellement sur ce compte, ce n'est pas ce qui limite la cadence
   aujourd'hui.
3. `export const config = { maxDuration: 45 };` redéclaré en littéral pur
   — c'est l'état actuel, qui a déployé sans erreur.

**Leçon générale retenue : ne jamais poser une hypothèse invérifiable sur
le comportement de Vercel (au déploiement comme à l'exécution) sans lire le
message d'erreur exact d'abord** — le premier diagnostic (limite de plan)
était plausible mais faux, et aurait pu rester non corrigé si l'équipe
n'avait pas fourni le texte precis de l'erreur.

Corollaire côté client : `js/syracuse-sync-trigger.js` ne se contentait que
d'un appel au chargement de la page — insuffisant une fois le plancher
resserré à 1 min, puisque laisser une page ouverte sans la recharger
n'aurait fait avancer le rattrapage que d'une seule tranche. Il se rappelle
désormais toutes les 65 s tant que la page reste visible (`setInterval` +
`visibilitychange`, même patron que `loadRecolement()`/`loadSyracuseOverlay()`
dans `reserve.html`) — pour qu'une session de correction en masse, page
ouverte pendant que l'équipe travaille dans Syracuse, rattrape vraiment son
retard au lieu de ne progresser qu'au prochain rechargement manuel.

- **`api/syracuse-sync.mjs`** — accès à l'état stocké, sur le patron
  `createPatchEndpoint()` des sept autres endpoints « proxy classique »
  (voir « Stockage partagé » plus bas) : `GET` public avec ETag/304,
  `POST` authentifié pour les deux seules actions humaines nécessaires à
  ce stade — `{type:'setEnabled', enabled}` (couper/relever la synchro à
  la main) et `{type:'reset'}` (repartir de zéro après un rebuild mensuel
  complet de `data/magasins.json`, les deltas accumulés devenant obsolètes
  face au nouvel export). La forme de l'état (`lastSync`, `cursor`,
  `records: {barcode: {...}}`, `notices: {rscId: {barcodes, ts}}`,
  `enabled`, `syncInProgress`, `lastSyncAttempt`, `consecutiveErrors`,
  `lastError`) est centralisée dans `lib/syracuse-sync-state.mjs`
  (`SYRACUSE_SYNC_KEY`, `emptySyracuseSyncState()`) — un seul point de
  vérité partagé entre les deux fichiers `api/syracuse-*.mjs`, pour qu'ils
  ne divergent jamais sur le schéma.

- **`js/syracuse-sync-trigger.js`** — le déclenchement : un unique appel
  `fetch('/api/syracuse-tick', {method:'POST', keepalive:true})` en
  fire-and-forget, résultat ignoré pour le fonctionnement de la page (juste
  tracé en console, voir plus bas). Fichier volontairement séparé et
  minimal, inclus via `<script defer>` sur `recolement.html`, `magasins.html`
  et `reserve.html` (à côté de `js/parent-page-height.js`) — aucune ligne du
  script principal de ces trois pages n'est touchée. Raison de cette
  précaution : `recolement.html` a déjà eu deux pannes de production par
  *temporal dead zone* dans son script principal (voir « Pièges connus »
  plus bas) ; ce nouveau code ne doit avoir strictement aucune chance
  d'interagir avec cet ordre d'initialisation. `reserve.html` a reçu le
  déclencheur après coup (2026-09-09, diagnostiqué en conditions réelles :
  la page ne faisait que lire la surcouche sans jamais la faire avancer,
  donc rien ne progressait tant que personne n'avait ouvert les deux autres
  pages) — les trois pages sont des outils internes au même niveau de
  confiance (même gate `localStorage`), contrairement à `inventaire.html`
  qui reste volontairement lecture seule : ajouter le déclenchement sur une
  page publique changerait le profil d'exposition, décision non prise sans
  en reparler avec l'équipe.

Le bloc `notices` de l'état est rempli à chaque tranche (permet de détecter
qu'un code-barre a disparu des exemplaires d'une notice) mais rien ne
l'exploite encore.

**Fusion côté client (2026-09-09)** : `js/syracuse-sync-shared.js`
(`fetchSyracuseSyncOverlay()`) expose la surcouche au même patron que
`js/exemplaires-manuels-shared.js` — `fetch('/api/syracuse-sync')`, renvoie
`data.records` (`{}` si l'API est indisponible ou si rien n'a encore été
synchronisé, jamais d'exception). Seule `reserve.html` la consomme (plus
`recolement.html`, voir plus bas, avec sa propre fusion) — l'inventaire
public (`inventaire.html`) n'en dépend plus depuis le 2026-09-30 (demande
explicite : il reflète uniquement les exports XML, mis à jour à la main) :

Traçabilité volontaire dans la console navigateur (F12), pour vérifier sans
requêter l'API à la main : `js/syracuse-sync-trigger.js` logue la réponse de
chaque tick (`[syracuse-sync] tick : {...}` — `skipped`/`ok`), et
`fetchSyracuseSyncOverlay()` logue la taille de la surcouche chargée
(`[syracuse-sync] surcouche chargée : N code(s)-barres, lastSync = …`). Sans
effet sur le fonctionnement des pages (juste `console.log`), volontairement
peu bavard — seulement ce qui est utile pour diagnostiquer « pourquoi je ne
vois pas mon changement » sans redemander une vérification manuelle.

- **`reserve.html`** : `SYRACUSE_OVERLAY` (variable de module), rafraîchie
  par `loadSyracuseOverlay()` au chargement puis toutes les 5 min (inutile
  plus souvent — la synchro elle-même ne peut pas avancer plus vite qu'une
  tranche par tranche de 5 min, voir plus haut). Cette page déclenche aussi
  la synchro elle-même (voir `js/syracuse-sync-trigger.js` plus haut) — sans
  ça, une notice ne progresserait jamais tant que personne n'a ouvert
  `recolement.html`/`magasins.html` entretemps, ce qui s'est produit en
  conditions réelles avant ce correctif. `noticeRows()` (fenêtre modale au
  clic sur une étagère, 2026-09-10) remplace `cote`/`titre`/`auteur` par la
  valeur de la surcouche pour chaque notice dont le code-barre y a une
  entrée (`fresh.cote||n.c`, etc.) — même principe que
  `applySyracuseOverlayToCatalog()` de `recolement.html`, appliqué ici
  directement sur les notices déjà chargées en mémoire (pas de catalogue
  complet côté `reserve.html`) plutôt que sur un catalogue. Le tri
  (`sort==='cote'`/`'titre'`/`'auteur'`) porte sur ces valeurs déjà
  fusionnées, pas sur celles figées au moment du scan — une notice
  corrigée se retrie donc à sa place à jour. Seul le **fonds**
  (`.notice-fonds`) reste figé et non reconstruit : lui recalculer un
  `_fondsLabel` propre demanderait `data/magasins.json`, dont
  `reserve.html` n'a aucune copie (son plan vient entièrement de
  `/api/recolement`, voir plus haut) — un badge bleu `.notice-live`
  (« 🔄 Section · Site ») s'affiche à côté à la place, distinguée
  visuellement plutôt que fusionnée dans le libellé existant. Ce badge, et
  la fusion cote/titre/auteur qui l'accompagne, sont absents pour l'immense
  majorité des notices (celles non retouchées depuis le dernier rebuild) —
  n'apparaissent que sur ce qui a effectivement changé. Avant ce correctif,
  la cote/titre/auteur affichés restaient figés au moment du scan même
  après une correction Syracuse détectée par la synchro — seul un rescan
  physique dans `recolement.html`, ou le prochain rebuild XML complet,
  les mettait à jour ; un signalement concret (exemplaire 607603, cote
  corrigée « L 61 » → « L61 » toujours affichée avec l'espace) a motivé ce
  changement.

`analyse-cotes.html` et les autres pages qui chargent `data/inventaire.json`
indépendamment (`exemplarisation.html`, `reliures.html`,
`livres-spolies.html`, `transfert-magasins.html`) n'ont pas cette fusion —
à dupliquer au même patron si un besoin similaire s'y fait sentir.

**`recolement.html`** (2026-09-09) a sa propre fusion, plus poussée que les
deux ci-dessus : elle corrige directement `cote`/`titre`/`auteur` sur les
entrées de `catalogByGroup.reserve`/`catalogByGroup.magasin`
(`applySyracuseOverlayToCatalog()`), pas seulement l'affichage — les
tableaux des « Statistiques avancées » qui lisent le catalogue en direct
(« Jamais scannés », « Documents probablement perdus ») reflètent donc la
correction sans attendre un nouveau `npm run build`/`build:magasins`. Sur
demande explicite, la ligne concernée n'est jamais retirée de ces
tableaux : chaque catégorie gagne une colonne dédiée à la fraîcheur
Syracuse, à l'exception de « Mauvais numéro / code-barre absent » (exporte
des cotes, pas des codes-barres) — mais son contenu diffère pour
« Récolés » (`ADV_CATS.scanned`), seule catégorie sans notion d'anomalie à
traiter (le document est déjà localisé physiquement, une correction de
cote/titre/auteur n'y change rien) :

- Les cinq autres catégories affichent une colonne « Syracuse » — badge
  « 🔄 corrigé le JJ/MM/AAAA » (`syracuseCorrectionCell()`, date = `ts` de
  la surcouche) si ce code-barre a une correction, `—` sinon — avec une
  case à cocher « Exclure les corrigés (Syracuse) » à côté du bouton
  d'export .txt, qui s'applique aussi aux boutons « tous les magasins »/
  tranche de travées de la même catégorie (`syracuseNotCorrectedFilter()`,
  `combineExportFilters()`, activés par `spec.showCorrectionFilter` dans
  `ADV_CATS`).
- « Récolés » affiche à la place (2026-09-09, demande explicite) une
  colonne « Prêt » — badge « 📕 en prêt » (`syracuseLoanBadge()`) si le
  champ `statut` de la surcouche contient "prêt" (insensible à la casse,
  couvre "En prêt", "En prêt, en magasin"… — Syracuse combine parfois
  plusieurs informations dans ce champ, formulation exacte non documentée
  côté ILS), `—` sinon. Pas de case "Exclure les corrigés" pour cette
  catégorie (`showCorrectionFilter` absent de son entrée `ADV_CATS`) :
  savoir qu'un exemplaire vient d'être scanné en rayon alors qu'il est
  enregistré "en prêt" est l'info utile ici, pas la fraîcheur
  cote/titre/auteur.

`loadSyracuseOverlay()` (appelée au chargement,
toutes les 5 min et au retour d'onglet, même cadence que `reserve.html`)
réapplique la correction et reconstruit l'index cote→code-barre
(`catalogCoteIndexByGroup`) de chaque catalogue déjà chargé — peu importe
lequel des deux finit de charger en premier, l'autre est couvert à son
propre chargement (`applySyracuseOverlayToCatalog()` appelée aussi dans
chaque site d'installation de catalogue) ou au prochain passage. Piège
évité : le catalogue magasins est mis en cache dans IndexedDB (voir plus
haut) et `built.catalog` est le MÊME objet que celui réinstallé dans
`catalogByGroup.magasin` — le corriger avant l'encodage différé du cache
(`loadMagasinCatalog()`, étape "4. Remplissage du cache") aurait figé une
correction Syracuse ponctuelle dans un cache qui, lui, ne s'invalide qu'au
prochain `build:magasins`. `applySyracuseOverlayToCatalog()` accepte donc
un second paramètre `snapshotOut` qui capture les valeurs D'AVANT
correction des seules entrées touchées (proportionnel à la taille de la
surcouche, pas du catalogue) ; l'encodage pour le cache se fait sur une
copie superficielle où ces quelques entrées sont temporairement restaurées,
sans jamais toucher à `catalogByGroup.magasin` réellement affiché.

## Exemplarisation rapide (catalogage minimal)

`exemplarisation.html` (2026-08-12) permet de créer un exemplaire (titre,
auteur, date de publication, cote, code-barre, emplacement optionnel) sans
passer par une notice bibliographique Syracuse complète — pensé pour les
documents non catalogués qu'il serait trop fastidieux de saisir intégralement
avant de pouvoir simplement leur attribuer un code-barre et une cote. Ce
n'est pas un remplacement du catalogage réel : un pense-bête partagé entre
collègues, à réconcilier plus tard lors d'un vrai export/import Syracuse.

Les enregistrements vivent dans R2 sous la clé `exemplaires-manuels.json`
(forme `{ [barcode]: {barcode, titre, auteur, date, cote, location, ts} }`,
`location` étant `null` ou `{travee, colonne, etage}`/`{locType:'armoire'|
'tiroir', ...}` selon `locFieldsOf()` de `js/reserve-shared.js`), via
`api/exemplaires-manuels.mjs` — même patron GET public / POST authentifié /
compare-and-swap que `api/recolement.mjs` et `api/spolies.mjs`. La page
elle-même reprend le patron de synchronisation de `livres-spolies.html`
(localStorage comme source de vérité locale, file d'attente
`rp_exemplaires_manuels_pending_sync` rejouée à la reconnexion) et le
sélecteur d'emplacement de `recolement.html` (travée/colonne/étage ou
armoire/tiroir, sans le mode « hors réserve » ni « à cataloguer », propres
au récolement).

À la création, jusqu'à trois écritures indépendantes partent en tâche de fond :

- Toujours : un patch `{type:'upsert', record}` vers `/api/exemplaires-manuels`.
- Si l'emplacement est renseigné (case « J'indique l'emplacement
  maintenant », cochée par défaut) : *en plus*, un patch `{type:'scan',
  record}` vers `/api/recolement` — le même endpoint et la même forme de
  `record` que `handleScan()` dans `recolement.html` (avec `manuel:true`,
  voir plus haut « Le code couleur du plan »). Ça évite de dupliquer la
  logique d'emplacement/occupation : l'exemplaire apparaît immédiatement
  dans `reserve.html` et dans le journal de `recolement.html`, sans code
  spécifique dans ces deux pages pour un type d'origine différent.
- Toujours dans ce même cas (emplacement renseigné), et seulement si
  l'estimation « non catalogués » de cet emplacement précis (`nonCatalogues`,
  voir le comptage de non-catalogués de `recolement.html`) est déjà > 0 : un
  second patch `{type:'nonCat', key, record}` vers `/api/recolement` qui la
  décrémente de 1 (supprimée si elle retombe à 0). Cet exemplaire vient
  d'être identifié individuellement — il ne doit plus aussi compter dans
  l'estimation vague de la même étagère, sinon il serait compté deux fois.
  `exemplarisation.html` maintient pour ça un cache local `NONCAT` (rafraîchi
  au chargement et toutes les 45 s via `loadNonCatFromServer()`), dans le
  même esprit « lecture locale, écriture optimiste » que le reste de la page
  — pas de décrément atomique côté serveur, `api/recolement.mjs` n'a pas
  changé pour cette fonctionnalité (le patch `nonCat` existait déjà).

Ces exemplaires sont ensuite fusionnés côté client, via
`js/exemplaires-manuels-shared.js` (`fetchExemplairesManuelsAsCatalogRows()`,
qui convertit chaque enregistrement au même format de champs que
`data/inventaire.json` — `200$a`/`700$a`/`210$d`/`930$g`/`995$f` — plus un
`Sous-fonds` dédié `⚡ Exemplarisation rapide (à cataloguer)`), dans trois
endroits qui lisaient jusqu'ici uniquement `data/inventaire.json` :

- `js/inventaire.js` (`loadCSV()`) — recherche du catalogue sur
  `inventaire.html`, la page publique (`index.html` ne fait que pointer vers
  elle, il n'y a pas de recherche embarquée sur la page d'accueil).
- `analyse-cotes.html` — détection de trous/doublons de cotes.
- `recolement.html` (fetch du `catalog` en tout début de script) — pour
  qu'un code-barre créé ici, même **sans** emplacement renseigné, soit déjà
  reconnu comme « connu du catalogue » au moment où quelqu'un le scanne
  physiquement plus tard (sinon `handleScan()` le traiterait comme inconnu
  et n'enregistrerait rien — voir son statut `unknown`).

Ce `Sous-fonds` servait jusqu'ici à regrouper ces exemplaires à part et à les
étiqueter d'une pastille « ⚡ Exemplarisation rapide (à cataloguer) », pour
rester visuellement distincts tant qu'ils n'ont pas été réellement
catalogués. Depuis 2026-09-11 (demande explicite), ce regroupement/badge est
désactivé sur l'inventaire **public** (`inventaire.html`) : `SOUS_FONDS_KEY`
vaut `null` dans `js/inventaire.js` (le mécanisme de regroupement par
sous-fonds reste générique et réutilisable, juste éteint — voir le
commentaire à côté de la constante) et `js/inventaire-page.js` ne rend plus
la pastille `.inv-tag-manuel` dans la fiche détaillée. Ces exemplaires
restent cherchables/affichés dans l'inventaire public, simplement sans
étiquette « à cataloguer » visible du public — le champ `Sous-fonds` lui-même
reste posé sur chaque enregistrement (utile en interne, ex. si un besoin
d'affichage similaire se présente ailleurs).

Ces trois fusions échouent silencieusement (tableau vide) si l'API est
indisponible, pour ne jamais bloquer l'affichage du reste du catalogue —
même philosophie de dégradation que le reste du stockage partagé (voir
ci-dessous).

### Vignettes (photo attachée à un exemplaire)

`exemplarisation.html` intègre directement dans son formulaire (pas une page
séparée — tout se fait « en un seul geste » avec le titre/auteur/date/cote)
une mécanique de rognage reprise de `scan-docs.html` (détection de bords par
projection, poignées de recadrage, loupe de précision — tous les
identifiants JS/CSS de cette section sont préfixés `photo`, code dupliqué
intentionnellement plutôt que factorisé, même logique que le reste du
projet) mais **sans** la lecture de code-barre par OCR (zxing-wasm) : le
code-barre utilisé pour la photo est celui déjà saisi dans le champ
`#f-barcode` du formulaire — inutile de le relire depuis l'image.

Au clic sur « Ajouter l'exemplaire », si une photo a été chargée et rognée,
elle est redimensionnée côté client (1600 px max sur le plus grand côté,
JPEG qualité 0.85 — une vignette est un aperçu, pas un scan d'archive) puis
envoyée en base64 à `api/vignette.mjs` (`POST` authentifié, corps JSON
`{barcode, imageBase64}` plutôt qu'un upload multipart, cohérent avec le
reste de l'API du projet) qui l'écrit dans R2 sous la clé
`vignette/<code-barre>.jpg` via `r2Put` — écrase silencieusement une
vignette existante pour le même code-barre (permet de reprendre une photo
ratée en recréant/mettant à jour le même exemplaire). L'envoi est
volontairement découplé de la création de l'exemplaire (qui, elle, reste
instantanée et passe par la file `pendingSync` habituelle) : `img`/`cropR`/
`margin` sont capturés en instantané au moment du clic (pas relus depuis les
variables globales `photoImg`/`photoCropR`) pour que l'envoi de la photo N
reste correct même si l'utilisateur·rice a déjà chargé la photo de
l'exemplaire N+1 avant la fin de cet envoi — seul le message de statut
(`#photo-status`, en dehors du bloc réinitialisé par `photoRemove()` pour
rester visible) peut se faire écraser dans ce cas précis, sans conséquence
sur les données envoyées. En cas d'échec, un bouton « Réessayer » apparaît
dans ce même message et relance l'envoi avec l'instantané déjà capturé.

Ce préfixe `vignette/` est un troisième usage indépendant du bucket R2, en
plus de `xml/` et de la famille `recolement.json`/`livres-spolies-overrides.json`/
`exemplaires-manuels.json` (voir « Stockage partagé » ci-dessous). Il n'existe
actuellement **aucune lecture** de ces images ailleurs dans le site (ni
proxy `GET` signé, ni URL publique R2 connue) : c'est pour l'instant un
usage en écriture seule. Si un affichage de ces vignettes est un jour
demandé (ex. dans le tableau des exemplaires créés, ou dans le catalogue),
il faudra soit un endpoint `GET` signé supplémentaire (le bucket n'est pas
public), soit activer un accès public R2 sur ce préfixe précis.

### Document numérisé (lien vers la visionneuse)

`exemplarisation.html` (2026-09-11) permet aussi de rattacher un exemplaire à
une image déjà déposée dans le bucket R2 qui alimente `visionneuse.html`
(celui de `js/manifest.json`, distinct du bucket `douai-patrimoine` du reste
du stockage partagé — voir `IMAGES_ROOT` dans `visionneuse.html`) : case
« Document numérisé », qui fait apparaître un champ où coller le chemin R2
du fichier (ex. `num-robaut/Boîte 1/B591786101_RI_01_020r_033.jpg` — même
convention que les `path` de `js/manifest.json`, préfixe `https://pub-…r2.dev/`
retiré automatiquement si collé par erreur, `normalizeLienNumerise()`). Ce
seul champ suffit : vignette et ouverture dans la visionneuse sont dérivées
automatiquement côté inventaire public, sans passer par `generer_manifest.html`.

Stocké sur l'enregistrement (R2, `exemplaires-manuels.json`) sous
`{numerise:true, lienNumerise:"<chemin R2>"}` — `numerise` ne vaut `true`
que si un chemin a réellement été saisi (cocher la case sans rien coller ne
marque pas le document comme numérisé). `js/exemplaires-manuels-shared.js`
(`exemplaireManuelToCatalogRecord()`) en dérive, uniquement quand les deux
sont posés : `lien_num` (URL complète, `IMAGES_ROOT + lienNumerise` —
réutilise tel quel le mécanisme de vignette déjà en place pour tout
exemplaire ayant un `lien_num`, aucun changement d'affichage nécessaire) et
`_lienNumerise` (le chemin brut, pour la visionneuse).

Côté `js/inventaire.js`, deux points d'entrée existaient déjà pour les
documents numérisés Syracuse (colonne `num`, un identifiant de dossier dans
`js/manifest.json`) : `buildThumbFrame()` (clic sur la vignette) et le
bouton de `buildExpandedContent()` (rebaptisé « Accéder au document
numérisé », auparavant « Consulter le document numérisé »). Les deux
acceptent désormais aussi `_lienNumerise`, et — demande explicite du
2026-09-11, après un premier essai jugé incohérent (petite vignette → nouvel
onglet, grande vignette → fichier brut sans visionneuse, bouton → surcouche
modale : trois comportements différents pour le même document) — les **trois**
points de clic ont été unifiés sur une seule navigation classique, dans le
même onglet (`window.location.href = visionneuseSrc(...)`), pour rester dans
l'iframe du site hôte comme n'importe quel lien du site plutôt que d'ouvrir
un nouvel onglet, le fichier brut, ou une surcouche :

- `buildThumbFrame(lienNum, large, visionneuseTarget, visionneuseMode)` —
  gagné deux paramètres optionnels, utilisés identiquement en petite vignette
  (liste) et en grande vignette (panneau de détail, où le clic était
  auparavant désactivé et géré à part par `buildExpandedContent()`) : s'ils
  sont fournis, le clic navigue vers `visionneuseSrc(visionneuseTarget,
  visionneuseMode)` ; sinon, repli sur l'ouverture du fichier brut
  (`lien_num` seul, sans document numérisé associé — simple photo).
- `buildExpandedContent()` calcule une fois `visionneuseTarget`
  (`rec['num'] || rec['_lienNumerise']`) et `visionneuseMode` (`'dossier'`
  si `num`, sinon `'image'`), réutilisés à la fois pour la grande vignette et
  pour le bouton — plus besoin de dupliquer la logique num/`_lienNumerise` à
  deux endroits.
- `openVisionneuse()`/`openVisionneuseInline()`/`closeVisionneuse()`/
  `ensureVisionneuseStyle()` (la surcouche modale/le bloc inséré dans le
  flux, pour contourner `position:fixed` en iframe — voir plus bas
  « Publication en iframe ») **ne sont plus appelées nulle part sur cette
  page** depuis ce changement. Conservées telles quelles (et toujours
  exposées sur `window.openVisionneuse`/`window.closeVisionneuse`) plutôt que
  supprimées : rien ne garantit qu'aucun autre script ne s'y accroche, et le
  risque d'un faux positif « code mort » l'emportait sur le gain d'un
  nettoyage. `visionneuseSrc()` reste utilisée (par la navigation directe
  ci-dessus) et a gagné son 4ᵉ paramètre `mode` (`'dossier'` par défaut, ou
  `'image'`) à cette même occasion — tous les appels existants (positionnels,
  sans ce paramètre) continuent de fonctionner à l'identique.

`visionneuse.html` sait désormais ouvrir une image par son chemin R2 exact,
pas seulement un dossier par son nom : nouveau paramètre `?image=<chemin>`
(`openImageCible()`, à côté de `openDossierCible()`). Si le chemin est déjà
indexé dans `js/manifest.json` (cas courant : le fichier a été intégré via
`generer_manifest.html`), c'est cette entrée qui s'ouvre — arbre, fil
d'Ariane et navigation préc/suiv fonctionnent normalement. Sinon (lien
saisi dans `exemplarisation.html` avant tout passage par
`generer_manifest.html`), l'image s'ouvre quand même : `openImageCible()`
l'ajoute à la volée à `flatFiles` (même URL, `IMAGES_ROOT + chemin`), sans
rien régénérer côté manifeste — c'est ce qui permet au lien collé dans
`exemplarisation.html` de fonctionner tout de suite, sans étape
supplémentaire.

Sur `inventaire.html`, un filtre « Numérisation » (Numérisé / Non
numérisé) a été ajouté au bas de la colonne « Affiner » (`#inv-facets-bottom`,
après le bloc « Période », qui reste seul non généré par la boucle
générique — demande explicite de position). Implémenté avec le même
mécanisme de facettes générique que Fonds/Type/Lieu (`FACET_DEFS` dans
`js/inventaire-page.js`), qui a gagné un champ `host` optionnel par entrée
pour rendre ce bloc précis dans un conteneur séparé plutôt que dans
`#inv-facets` avec les trois autres. La valeur vient de `r._numerise`,
dérivée à `'Numérisé'`/`'Non numérisé'` selon `r['num'] || r['_lienNumerise']`
— **pas** la simple présence de `lien_num` (une vignette existe pour la
plupart des exemplaires, y compris ceux sans le moindre scan complet
derrière ; seul un vrai document consultable dans la visionneuse compte
comme « numérisé » ici).

## Pièces non cataloguées (fonds Manuscrits, Robaut, Objets — 2026-09-12)

`csv/inventaire.csv` (24,5 Mo, ~25 200 lignes, colonnes taguées UNIMARC comme
`data/inventaire.json` — `200$a`, `700$a`, `210$d`, `930$g`…) est un registre
plus large que ce que couvre Syracuse : `995$f` (code-barre) y est renseigné
pour 15 140 lignes, dont 15 134 correspondent à un code-barre déjà présent
dans `data/inventaire.json` (quasi-totalité — c'est le même fonds réserve,
vu depuis le registre d'origine plutôt que depuis l'export Syracuse) ; les
10 090 lignes restantes n'ont **jamais** eu de code-barre, faute de
catalogage. `scripts/build-non-catalogues.mjs` (`npm run
build:non-catalogues`) n'en garde que cette seconde catégorie (`995$f` vide
ET `930$g` non vide — une ligne sans cote serait de toute façon masquée côté
page publique, voir plus haut) → `data/non-catalogues.json` +
`data/non-catalogues-build-report.json` (même archivage `-previous.json` que
les autres builds). Répartition sur l'export courant (champ `930$e`, fiable
sur ce registre — voir plus bas) : **Manuscrits** (9 160, le plus gros
contingent, entièrement absent de `data/inventaire.json` aujourd'hui : 0
exemplaire de cote commençant par "MS" avant cet ajout), **Robaut** (822,
planches iconographiques déjà numérisées, voir plus bas), **Objets** (62,
numismatique), et 46 lignes sans `930$e` (cote "D 12-…", déjà reconnues
Douaisien par `getFondsFromCote()`).

Ce script est indépendant du pipeline `npm run build` (Syracuse MARC-XML) :
`data/inventaire.json` n'est pas touché, `csv/inventaire.csv` n'entre nulle
part dans `build-inventory.mjs`. `data/non-catalogues.json` est fusionné
côté client **uniquement dans l'inventaire public**
(`js/inventaire-page.js`, `load()` — un `fetch()` de plus dans le
`Promise.all`, même dégradation silencieuse que les autres sources si le
fichier est absent/erreur réseau) : ces pièces n'ont pas de code-barre, donc
rien à scanner — pas de fusion côté `recolement.html`/`reserve.html`,
contrairement aux exemplaires manuels d'`exemplarisation.html`.

Champs retenus par ligne, et pourquoi (voir l'en-tête de
`scripts/build-non-catalogues.mjs` pour le détail complet) :
- **Titre** (`200$a`) : replié sur la cote quand absent — ~46 % des
  Manuscrits n'ont jamais eu de titre individuel (seulement un numéro de
  registre, ex. « Ms 295 »), une pièce en attente de catalogage complet plutôt
  qu'une erreur de saisie.
- **Auteur** (`700$a` nom / `700$b` prénom) : gardés séparés, vérifié que ce
  registre suit la même convention que Syracuse (ex. « Desbordes-Valmore » /
  « Marceline ») — `buildRow()` n'affiche que le nom, `buildExpandedContent()`
  recompose « NOM Prénom » à partir des deux, sans changement nécessaire dans
  ces deux fonctions.
- **Type** (`200$b`) : arrive en code court (`MANU`/`ICO`/`NUMI`/`LIVA`),
  traduit vers le même texte qu'un export Syracuse (`TYPE_LABELS` dans le
  script) pour que `normType()` (`js/inventaire-page.js`) le regroupe avec
  les vrais exemplaires plutôt que d'ouvrir une entrée de facette dupliquée
  (« Manu » à côté de « Manuscrit »).
- **Date** (`210$d`) : recopiée telle quelle — le format « [11xx] »/« [12xx] »
  (siècle approximatif), déjà présent sur une bonne partie des manuscrits,
  est nativement comprise par `parsePublicationDate()`/`dateMatchesFilter()`,
  aucune conversion nécessaire.
- **Sujets** (`610$a`) : dérivé de `930$e_11` + `930$e_12` (sous-catégories du
  registre, ex. « Religion », « Cartographie », parfois un nom de personne
  comme « Théophile Bra »), en écartant les artefacts de tableur rencontrés
  dans ces deux colonnes (`#CHAMP!`, `#REF!`…) — `610$a` est déjà un
  `DETAIL_COLS` existant (`js/inventaire.js`), rien à ajouter côté affichage.
- **Fonds** (`_fondsLabel`) : posé directement depuis `930$e`, fiable sur ce
  registre — contrairement aux exports Syracuse où `getFondsFromCote()`
  commente que ce même champ est « peu renseigné ». Même convention que
  `_fondsLabel` dans `data/magasins.json` (voir « Reconnaissance de
  code-barre par un second catalogue ») : `js/inventaire-page.js` a été
  modifié pour préférer `r._fondsLabel` à `getFondsFromCote(r)` quand il est
  présent (`r._fonds = r._fondsLabel || getFondsFromCote(r)`) — nécessaire
  ici puisque les cotes Robaut (`RI-01-…`) ne correspondent pas au préfixe
  `ROBAUT` déjà présent dans `FONDS_PREFIXES` (ajouté par avance dans un
  commit précédent, resté sans effet faute de données : 0 cote `ROBAUT…`
  dans `data/inventaire.json`). **`Manuscrits` a été ajouté à
  `FONDS_VEDETTE`** (`js/inventaire-page.js`) pour apparaître dans la rangée
  de fonds mis en avant sur `inventaire.html`, vu son volume ; `Robaut` et
  `Objets` restent filtrables via la facette « Fonds » sans carte dédiée
  (demande explicite portait sur les Manuscrits, pas sur ces deux-là).
- **Vignette/document numérisé** (`lien_num`) : pour le fonds Robaut,
  `lien_num` est déjà une URL R2 complète et valide dans ce registre
  (vérifié : les 822 lignes matchent le domaine servant `js/manifest.json`,
  ex. `num-robaut/Boîte 1/B591786101_RI_01_020r_033.jpg` y figure tel quel) —
  le script en dérive `_lienNumerise` (chemin décodé, sans le domaine, même
  convention que le champ posé par `exemplarisation.html`) pour que la
  vignette ET le bouton « Accéder au document numérisé » fonctionnent
  immédiatement, sans rien coder de plus côté page (mécanisme générique
  depuis le 2026-09-11, voir « Document numérisé » plus haut). Les 3 lignes
  Manuscrits portant un `lien_num` du type `num_ms/Ms1721` sont
  volontairement ignorées : ce chemin n'apparaît nulle part dans
  `js/manifest.json` et n'a pas d'extension de fichier — probablement un
  dossier à constituer plus tard, pas un fichier existant à lier maintenant.

Pas de code-barre ⇒ pas de `995$f`/`915$b` posés sur ces enregistrements :
volontaire, pour qu'aucun autre outil ne les prenne un jour pour un
exemplaire scannable. Chaque enregistrement porte aussi `_nonCatalogue:true`
(actuellement non lu par aucun script — traçabilité si un traitement dédié
devient nécessaire plus tard). Aucun badge visuel distinct sur la fiche
publique (contrairement à l'ancien badge « ⚡ Exemplarisation rapide », déjà
retiré du public le 2026-09-11) : ces pièces restent cherchables/affichées
au même titre qu'un exemplaire catalogué, sans étiquette « à cataloguer ».

`scripts/lib/csv.mjs` (parseur RFC4180 écrit à la main — guillemets doublés,
retours à la ligne et point-virgule autorisés dans un champ cité) a été
ajouté pour ce script : c'est la première lecture de CSV côté Node du
projet (`generer_manifest.html`/`js/main.js` ne le font que côté navigateur,
via PapaParse). `csv/inventaire.csv` (24,5 Mo) reste très en-deçà de la
limite de longueur d'une string V8 (contrairement à `xml/bib.xml`,
plusieurs Go) : lu entièrement en mémoire, pas en flux.

## Carrousel « Actualité du patrimoine » de l'accueil (2026-11-27)

Le bandeau bleu sous le hero d'`index.html` (classe `.rp-expo`, ancien
« Exposition en cours ») est un carrousel à trois diapositives empilées
dans la même case de grille (hauteur constante, rien ne saute en iframe) :
exposition en cours (en dur), **un trésor tiré au hasard** et **prochain
Flash patrimoine**. Défilement auto 8 s, arrêté au survol/focus, bouton
pause, désactivé si `prefers-reduced-motion`.
- **Trésor au hasard** : `data/arca-douai.json`, numérisations « décor »
  seulement (vignette = page enluminée). Les vignettes de l'inventaire
  (`vignette/<code-barre>.jpg`) n'existent que pour ~1 % des exemplaires
  (sondé : 2/313), d'où ce choix. Lien `inventaire.html?arca=<notice ARCA>`
  (nouveau paramètre de `boot()`, ouvre la fiche) ; incunables sans cote Ms
  → la notice ARCA directement.
- **Flash patrimoine** : `data/flash-patrimoine.json`, **tenu à la main**
  (date AAAA-MM-JJ, heure, titre, image, lien). Première séance non passée ;
  aucune → la diapositive disparaît.
- Le portrait de Marceline n'impose plus 32,5 rem de haut (22 rem) : il suit
  la hauteur du texte, et le bandeau vient se coller sous les chiffres clés.

## Manuscrits numérisés ailleurs : ARCA / IRHT (2026-11-27)

Section **« Ils ont numérisé nos documents »** de `index.html` (entre « Les
fonds » et les informations pratiques) : point d'entrée vers les
numérisations hébergées par d'autres institutions, une `<article
class="rp-partner">` par partenaire (aujourd'hui seulement ARCA, la
bibliothèque numérique de l'IRHT-CNRS). Compteur et trois vignettes lus dans
`data/arca-douai.json` ; bouton vers `inventaire.html?fonds=Manuscrits&numerise=1`
(paramètre `numerise=1` ajouté pour ça dans `boot()` de `js/inventaire-page.js`,
pris en compte seulement avec `fonds=`).

**Données : `npm run build:arca`** (`scripts/build-arca.mjs`) →
`data/arca-douai.json` (à committer). ARCA n'a pas de liste lisible par
bibliothèque (recherche par cote en JavaScript ; ses collections IIIF
`arca.irht.cnrs.fr/315556101/collection.json` renvoient une page anti-robot
« sentinel-guard »). Le script lit donc l'**index IIIF de Biblissima**
(collection Arca, bibliothèque « Marceline Desbordes-Valmore de Douai », 956
entrées au 2026-11-27, 20 par page : `data-shelfmark`/`data-manifest`/
`data-thumbnail`), puis **chaque manifeste** `api.irht.cnrs.fr/ark:/63955/f…/manifest.json` :
l'ark `f…` du manifeste n'est PAS celui de la notice ARCA (404) ; la notice
est la métadonnée « Source images » (`arca.irht.cnrs.fr/ark:/63955/md…`). Le
type de numérisation (« intégral », « partiel », « décor » = pages
décorées seulement) est la parenthèse finale du label du manifeste. Une
requête par seconde ; les manifestes déjà lus sont repris du fichier
précédent (relance rapide) ; refuse d'écrire si le relevé tombe sous 80 % du
précédent. `--limit N` pour un essai.

**Rattachement aux notices** (`arcaLinksFor()` dans `js/inventaire-page.js`) :
par numéro de manuscrit tiré de la cote 930$g (« Ms 17 », « Ms 362 Tome I » ;
« Ms 23-1 », partie d'un volume, est rattachée au volume 23) et tome
(Biblissima écrit « Ms. 17 (tome XI) »). Notice avec tome → le même tome,
sinon le volume sans tome ; notice sans tome → le volume sans tome, sinon
tous les tomes numérisés. Pose `r._arca` (bloc « Numérisé par l'IRHT » et un
lien « Voir sur ARCA » par entrée dans la fiche, `buildArcaLinks()` de
`js/inventaire.js`, nouvel onglet), la vignette ARCA en `lien_num` quand la
notice n'en a pas, et compte comme « Numérisé » dans la facette
Numérisation. Les images restent chez l'IRHT (licence CC BY-NC) : rien n'est
copié dans R2 ni dans la visionneuse.

**Armarium** (armarium-hdf.fr, bibliothèque numérique des Hauts-de-France,
~760 documents de Douai dont une partie reprend les images ARCA) : **pas de
relevé automatique** — son `robots.txt` interdit tout le site aux robots
d'Anthropic (ClaudeBot, anthropic-ai, Claude-Web) et, pour tous, `/explorer`
et `/decouvrir-les-ressources` (vérifié le 2026-11-27). L'accueil n'a qu'un
lien vers la page partenaire `/partenaire/bibliotheque-marceline-desbordes-valmore`.
Pour lier les notices une à une, il faut une liste fournie par Armarium
(cote + adresse de la notice), à dédoublonner avec ARCA par cote.

## Inventaire public : une entrée par volume relié (2026-11-27)

Plusieurs notices décrivent souvent les pièces d'un même volume physique.
`groupVolumes()` (`js/inventaire-page.js`, juste avant `boot()`) n'en garde
qu'une dans la liste — la pièce de tête, étiquetée « N pièces (reliées) » —
et la fiche (`buildVolumeBlock()`, `js/inventaire.js`) liste les pièces dans
l'ordre du volume. Les pièces masquées restent trouvables : leurs titres sont
ajoutés au `_hay` de la tête. Après regroupement, `_id` est renuméroté
(position dans le tableau final, ce que lisent `records[openDetailId]` et
l'état persisté — avant, `_id` était posé avant le filtre « sans cote » et
pouvait désigner une autre notice).

- **Imprimés Syracuse liés par 481/482** : `_reliureOrdre` (même liste que
  `_relies` plus le code-barre lui-même, pièce de tête d'abord), posé par
  `buildItems()` de `scripts/lib/reserve-index.mjs`. Tête = notice la plus
  désignée par les 482 / porteuse de 481 (départage par cote), puis ses 481
  dans l'ordre, puis le reste par cote. `_relies` est inchangé (cascade du
  récolement). Ajouté une première fois à `data/inventaire.json` sans refaire
  tout le build (même export local du 2026-09-30) ; tout `npm run build`, celui
  du déploiement Vercel compris, le recalcule.
- **Lignes du registre de même cote** (« Ms 6 » × 3) : ordonnées par folio de
  départ (215$a), comme dans `notices-syracuse.html`. Les tomes (« Ms 362
  Tome I/II ») restent des entrées distinctes.
- **EAD du CCFr** (`npm run build:manuscrits-ead`, `scripts/build-manuscrits-ead.mjs`
  + `scripts/lib/ead.mjs`, lecteur XML maison) : sources dans `data/xml/ead/`
  (gitignoré ; exports déposés par l'équipe le 2026-11-27 : CGM tome VI
  « Last_publication », tome XLI, supplément, inventaire Valmore 1 à 4 ;
  `FRCGMNOV-…-Xyu` est un inventaire vide en cours dans TAPIR), sortie
  `data/manuscrits-ead.json` (committée, ~3,5 Mo, 1 682 volumes dont 634 à
  plusieurs pièces). Volume = composant à cote (CGM : `notice` dont le
  numéro donne « Ms N » ; Valmore : `unitid type="cote"`), pièces = ses
  composants enfants sur deux niveaux (sous-notices « 2° (Fol. 134 v°) »,
  pièces « Ms 1063-1 f.3v »). Même cote dans deux inventaires : le plus
  détaillé gagne, l'autre complète la description (Ms 1063 : Valmore plutôt
  que le résumé du CGM). Rattachement par `coteKey()`/`msCoteKey()` (deux
  copies, script et page, à changer ensemble) ; une notice « Tome I » prend la
  partie « Tome I » de la notice CGM. Les pièces EAD priment sur celles du
  registre dès qu'il y en a deux ; la fiche affiche aussi date, langue,
  support, étendue, dimensions, reliure, provenance et la source.
- « Codicologie » dans la demande de l'équipe = ces descriptions pièce par
  pièce du CGM (aucune donnée du projet ne porte ce mot).

## Notices à importer dans Syracuse (`notices-syracuse.html`, 2026-10-23)

Remplace le travail sur tableur (trop de colonnes) pour préparer l'import
dans Syracuse des pièces du registre `csv/inventaire.csv` qui n'y sont pas :
le même sous-ensemble que `data/non-catalogues.json` (995$f vide, 930$g
renseigné) — 9 160 Manuscrits, 822 Robaut, 62 Objets, 46 sans fonds.

**Règles d'import établies par essais le 2026-10-22/23** (3 manuscrits
TESTMS…, rapports dans `data/xml/rapports syracuse/`, gitignoré) — ce sont
elles qui justifient les verrous de la page :
- Traitement **`GENERIQUE#RECO995_IMP`** (filtre d'import complet),
  toujours le même : un autre traitement (`GENERIQUE#EXCEL`) ne retrouve pas
  les notices créées par celui-ci, et n'a créé aucun exemplaire.
- Une notice déjà créée est retrouvée par son **identifiant d'origine** (le
  001 du fichier ; Syracuse le préfixe de `BDP` en interne), **jamais** par
  son numéro Syracuse (`1326870` ou `ARCHI1326870` en 001 → nouvelle notice
  créée en double). D'où un 001 définitif.
- L'exemplaire n'est créé que par un **995** dans la notice ($k cote, $a BDP,
  $f code-barre, $r/$o/$q vides comme dans l'export de la réserve, $u note
  d'exemplaire). Des 915/920/921/930 placés dans une notice sont ignorés.
  Syracuse coupe 995$k à l'espace en cote 1 / cote 2 (« Ms 24 » → Ms + 24).
- **Mise à jour = même 001, SANS 995** : un 995 dont le code-barre existe
  déjà fait échouer toute la notice (« La valeur … a déjà été attribuée à un
  autre exemplaire »). Ce traitement ne sait pas modifier un exemplaire.
- **Le type de notice est figé à la création**, d'après les positions 6-7 du
  leader : `bi` → MANU (vérifié), `am` → LIVR. `km` (IMAG) et `em` (CART)
  viennent des notices exportées de Syracuse ; `rm` (OBJ) est supposé (aucun
  objet dans l'export). Ces trois-là sont signalés « jamais testé » : en créer
  une seule et vérifier le type avant un envoi en masse.
- Le filtre d'import partiel `PARTIEL330` n'écrase que la zone 330.

**Données.** `npm run build:notices-syracuse`
(`scripts/build-notices-syracuse.mjs`) → `data/notices-syracuse.json`
(committé, ~7 Mo, une notice par ligne du registre — les 362 cotes à
plusieurs lignes sont des parties d'un même volume, signalées « cote
partagée », à trancher avant l'envoi). 001 = **`RESERVE` + 6 chiffres**
(demande de l'équipe : identifiant commun à la réserve), attribué dans
l'ordre fonds puis registre et **jamais réattribué** : le script relit sa
sortie précédente et garde le 001 de chaque ligne (clé `src` = Colonne1 +
titre). **Codes-barres fictifs à 10 chiffres** (les vrais en ont 7) :
`99` + numéro du 001 sur 8 chiffres (RESERVE001796 → 9900001796), signalés
en 995$u « Code-barre fictif (provisoire) — à remplacer lors de
l'exemplarisation ». **Cotes sans espace** (demande de l'équipe : la
réserve n'a pas de cote 2, or Syracuse coupe 995$k à l'espace) : « Ms 681 »
→ « Ms681 », « Ms 1764-019 bis » → « Ms1764-019bis » (`splitCote()`) ; 64
cotes du registre portent une description collée (« Ms 1829-1 LAS à… ») :
seule la cote est gardée, le reste devient le titre (ou une note 300 si la
ligne a déjà un titre). **Langue (101$a) devinée d'après le titre** quand
le registre ne la donne pas (`scripts/lib/langue-titre.mjs`, 4 813 notices
au 2026-10-23 : ~2 060 lat, ~2 730 fre, quelques eng/dut/grc…), par ordre
de priorité : mention explicite (« en flamand », « en chinois »), écriture
non latine, puis mots-outils et terminaisons du titre ; pas de réponse plutôt
qu'une réponse faible ; jamais pour un objet ni un titre qui n'est que la
cote. Limite de fond : un titre est souvent une description en français d'un
document qui ne l'est pas (« Les psaumes » = psautier arménien). Notée dans
`info.langueDevinee`/`langueIndice` ; la page la signale « Langue devinée
d'après le titre, à vérifier » tant que 101$a vaut la supposition et que
`info.langueVerifiee` n'est pas posé (bouton « Langue vérifiée », ou action
en lot) — changer 101$a vaut vérification. Type tiré du 200$b du registre (MANU/ICO/NUMI — 3 805
lignes du fonds Manuscrits sont des images), 700 « Nom (Prénom) » éclaté en
$a/$b (ou $c pour une épithète, « Bède (Le vénérable) »), 210$d → 100$a
(« [17xx] » = f17001799, calculé sur la date d'origine), 210$d écrit en
siècles (`dateEnSiecles()` : « [8xx] » → « IXe siècle », « Xve » → « XVe
siècle » ; « X[8xx] », sens incertain, laissé tel quel), 215$a du registre (folio de départ d'une partie)
→ note 300, 930$e_11/12 → 610, lien Robaut → 856$u.

**Travail sur ce poste uniquement** (choix de l'équipe) : IndexedDB
`rp_notices_syracuse` — notices modifiées/créées, statuts d'envoi, dernier
export, historique (seule la dernière modification garde son instantané, donc
seule elle est annulable). Onglet Sauvegarde : fichier .json à télécharger
après chaque séance et chaque import, restaurable sur un autre poste.

**Page.** Onglets Notices (liste : 001, code-barre, type, titre, auteur,
995, statut, contrôles ; recherche d'abord sur l'expression entière ;
éditeur par bloc 0XX…9XX, chaque zone avec indicateurs et sous-champs
réordonnables, Ctrl+S), Modifier en lot (sur les notices cochées ou le filtre
courant : remplir/remplacer un sous-champ, rechercher-remplacer avec regex
facultative, début/fin de texte, ajouter une zone, copier un sous-champ,
supprimer sous-champ ou zone avec condition, changer le type, écarter de
l'envoi ; variables {001} {cote} {200$a} ; **aperçu avant/après** puis
application), Envoyer à Syracuse (fichier de création avec 995 pour les
notices « À créer » sans erreur bloquante, fichier de mise à jour sans 995
pour les notices « À mettre à jour » ; dépôt du rapport d'import, .zip tel
quel — décompressé dans le navigateur par `DecompressionStream` — ou .log en
Windows-1252 : les « créée/mise à jour (Id d'origine : X). Id : N » passent
la notice « Dans Syracuse » avec son Id). Statuts : À créer → Dans Syracuse
→ À mettre à jour (modifiée depuis l'import) ; Écartée. Une notice dans
Syracuse a 001, type et 995 verrouillés, dans l'éditeur comme dans les
modifications en lot ; « Repasser en À créer » existe pour une notice
supprimée de Syracuse ou en erreur.

**Liens de reliure 481/482 (même cote = parties d'un même volume).**
Convention relevée dans l'export de la réserve (`data/xml/notices.xml` :
83 × 481, 488 × 482) : **482** « relié à la suite de » pointe vers la
**première pièce** du volume, **481** « aussi relié dans ce volume » vers les
autres ; sous-champs `$3` (n° de la notice liée), `$t` (son titre), `$b`
(son type). Première pièce = **plus petit folio de départ** (note 300
« Emplacement dans le volume », « f. 134v. » → 134,5), pas l'ordre du
registre : celui-ci classe les parties d'une cote par titre (Ms 6 : f. 134v,
f. 136, f. 1 → la tête est f. 1 ; la tête change pour 218 des 362 volumes).
Parties sans folio placées après ; volume sans aucun folio (72) : ordre du
registre, signalé « ordre incertain ». Dans l'éditeur, le bloc 4XX affiche
les parties du volume, la suggestion et « Ajouter les liens suggérés » ;
chaque zone 481/482 a une liste déroulante des notices de même cote qui
remplit `$3/$t/$b`. En lot : « Lier les parties de même cote » (et recale le
titre des liens existants). Le contrôle « Cote partagée » ne compte que les
notices encore sans 481/482.
**Cotes des parties (2026-10-23, demande de l'équipe)** : un volume lié est
renuméroté — première pièce `<cote>-1`, puis `-2`, `-3`… dans l'ordre du
volume (`syncVolumeCotes()`) ; la cote d'origine reste dans
`info.coteVolume`, qui sert désormais de clé de regroupement (`volKeyOf()`,
`COTE_IDX`) puisque les 995$k ne sont plus identiques. « Valider le volume »
(éditeur) pose les liens suggérés dans **toutes** les notices du volume, pas
seulement celle ouverte, puis numérote (une seule étape annulable) ; l'équipe
corrige ensuite au cas par cas avec « Retirer cette notice du volume »
(`info.horsVolume` = cote quittée, liens dans les deux sens supprimés, cote
d'origine reprise, autres parties renumérotées, volume relié autour d'une
nouvelle première pièce si c'était elle qu'on retirait) ou « Remettre dans le
volume ». Une modification manuelle d'un 481/482 renumérote aussi ; l'action
en lot « Lier les parties » de même. Une notice déjà dans Syracuse garde sa
cote (995 verrouillé), signalé par un message.
**Envoi en deux temps (2026-10-23)** : Syracuse résout bien un `$3` RESERVE…
vers son propre Id, mais si la notice visée n'existe pas encore, il crée une
**notice provisoire de type CART** que la vraie notice ne fait ensuite que
« mettre à jour » — type figé, donc faux (9 notices sur 38 au premier envoi,
supprimées à la main ; une notice liée ne peut pas être supprimée tant
qu'elle porte des 481/482, et le traitement en série « supprimer » doit viser
la règle UNI:1 de ces notices). D'où : **le fichier de création n'emporte
jamais de 481/482** ; le hachage d'envoi est celui de la notice sans liens,
donc une notice liée repasse seule « À mettre à jour » après le rapport, et
ses liens partent dans le fichier de mise à jour — retenue tant qu'un `$3`
vise une notice pas encore dans Syracuse. Le dépôt d'un rapport signale toute
notice jamais envoyée qui y apparaît « mise à jour » au lieu de « créée ».

## Inventaire public : modale, recherche avancée, Cartes et Périodiques (2026-09-30)

Porté depuis la branche `local-server` (site servi en local, données en
Postgres), adapté à `main` (Vercel). Côté page, le code est celui de
`local-server` (`inventaire.html`, `js/inventaire.js`, `js/inventaire-page.js`,
`inventaire-thumbnail.css`, `visionneuse.html`) : notice ouverte dans une
**modale** (`openDetailModal()`) au lieu d'une ligne dépliée ; visionneuse
**dans la même modale** (`openViewerInModal()`, iframe
`visionneuse.html?…&modal=1` sans barre latérale, bouton plein écran) ;
**recherche avancée** (lignes catégorie + valeur à suggestions : type, lieu,
langue, auteur) ; facettes Langue et Date (« Sans date connue »), « Voir
plus » au-delà de 12 valeurs ; tri par défaut sur la date ; lieux d'édition
normalisés (adresse d'éditeur tronquée à la ville) ; cartes de fonds triées
par volume.

**Ce qui diffère de `local-server` — la source des données :**

- **Pas d'`/api/inventaire`.** L'inventaire complet pèse ~20 Mo, au-delà de
  la limite de réponse d'une fonction Vercel (4,5 Mo). `load()` recompose donc
  trois fichiers statiques (CDN, compressés sans rien coder) :
  `data/inventaire.json` + `data/non-catalogues.json` +
  `data/fonds-complementaires.json`. Neon n'est pas lu à l'exécution.
- **`_langue`/`_typeDocument`** (libellé de 101$a / 920$t) sont posés par
  `buildItems()` (`scripts/lib/reserve-index.mjs`, tables
  `scripts/lib/langue-labels.mjs`/`type-document-labels.mjs`), donc par
  `npm run build` — y compris le build Vercel à chaque déploiement.
- **Cartes géographiques et Périodiques** : `npm run build:fonds-complementaires`
  (`scripts/build-fonds-complementaires.mjs`) lit `csv/Fonds CAR.csv`,
  `csv/periodiques.csv` et `csv/periodiques2.csv` avec les MÊMES modules de
  transformation que `local-server` (`scripts/lib/fonds-car-record.mjs`,
  `fonds-periodiques-record.mjs`) et les mêmes règles de rapprochement
  periodiques2 → periodiques (par titre, puis par numéro de cote). 425 cartes
  + 106 périodiques cotés au 2026-09-30. À relancer après modification d'un de
  ces CSV, puis committer le JSON.
- **Pas de surcouche Syracuse** (retirée le 2026-09-30, comme sur
  `local-server`) : l'inventaire public ne reflète que les exports XML.
- **Presse numérisée (branchée sur R2 le 2026-09-30)** : les scans sont
  déposés dans le bucket, préfixe `presse/`, avec le même rangement qu'en
  local (`presse/<Titre>/<Titre>_<année>/<Titre>_<année>_<MM>_<JJ>/*.jpg`).
  L'équipe n'en verse qu'une partie (115 Go au total, au-delà du quota
  mensuel) : D23 et D24 d'abord, D19 pas encore. `npm run build:manifest-presse`
  (`scripts/build-manifest-presse.mjs`) construit la branche « Périodiques » de
  `js/manifest.json` et `js/presse-index.json` **depuis la liste réelle des
  objets R2** (`r2ListAll()`, `lib/r2.mjs` — pagination S3, R2 plafonnant
  chaque réponse à 1 000 clés), et non depuis le disque local comme sur
  `local-server` : un titre ou un numéro non versé n'apparaît donc jamais,
  pas de lien mort. Même format de sortie que `local-server`, rien à changer
  côté page ni visionneuse (livres sans `root`, résolus contre `IMAGES_ROOT`).
  **À relancer après chaque envoi terminé** (un envoi en cours indexerait des
  numéros incomplets), puis committer les deux fichiers. Une notice dont la
  cote (`930$g`, D19/D23/D24) figure dans l'index reçoit son calendrier
  année → mois → jour et la 1re page la plus ancienne comme vignette —
  une page JPEG pleine résolution (~5–6 Mo), il n'existe pas encore de
  vignette réduite pour la presse.
- **Modale en iframe** : si la page hôte envoie `hostViewport`,
  `openDetailModal()` laisse `js/parent-page-height.js` caler la surcouche sur
  la zone visible (`rpEmbed.placeOverlays()`) au lieu du `scrollIntoView` de
  repli ; la boîte est plafonnée à cette hauteur
  (`html.rp-embedded .inv-detail-box`).
- **Tous les accès à la vue numérisée passent par cette modale**
  (2026-09-30) : grande vignette, bouton « Accéder au document numérisé »,
  calendrier de presse et, désormais, la **petite vignette** de la liste
  (`buildThumbFrame(…, onOpenViewer)`, appelé par `buildRow()` : fiche
  ouverte directement en mode visionneuse, ✕ revient à la fiche). Elle
  naviguait auparavant vers une page `visionneuse.html` pleine, qui en
  iframe s'affichait là où le portail était défilé — seul chemin qui
  échappait au centrage. Vérifié en navigateur headless sous une page hôte
  reprenant le script du portail : les quatre chemins centrés, y compris
  après défilement du portail. `buildThumbFrame()` sans ce rappel (catalogue
  de `startInventaire()`) garde la navigation classique.
- `style.css` : `html { max-width: 1100px; margin: 0 auto }`, venu avec la
  modale sur `local-server` — s'applique à toutes les pages qui chargent
  cette feuille.

## Transfert 2e étage → réserve patrimoniale

`transfert-magasins.html` (2026-08-21) répond à un besoin distinct de
`magasins.html`/`exemplarisation.html` : beaucoup de documents du 2e étage
ne sont **pas catalogués du tout** dans Syracuse (absents de
`data/magasins.json`) — le seul support pour les repérer est un **registre
papier**. L'outil est en deux temps :

1. **Ajouter à la liste de transfert** (depuis le bureau, en lisant le
   registre papier) : un formulaire de saisie manuelle dont chaque champ
   est étiqueté avec son tag UNIMARC (titre `200$a`, auteur `700$a`, lieu
   d'édition `210$a`, maison d'édition `210$c`, année `210$d`, importance
   matérielle `215$a`, dimensions `215$d`, cote relevée sur le registre
   `930$g`, lieu d'origine `915$a` — code d'acquisition du type `EA2018`/
   `DON2019` dans les exports Syracuse existants, ici saisi à la main —,
   date d'entrée à la bibliothèque `920$d`). Seul le titre est requis. Ces
   champs sont volontairement gardés tels quels, tagués UNIMARC, dans le
   stockage partagé plutôt que traduits vers des clés génériques : pour ces
   documents non catalogués, ce formulaire est parfois la seule donnée
   numérique qui existera avant un vrai catalogage Syracuse.
2. **Exemplariser** (sur place, une fois le livre retrouvé) : dans la liste
   d'attente, un panneau dépliable par ligne (un seul ouvert à la fois,
   variable `openId`) reprend la mécanique d'emplacement de
   `exemplarisation.html` (`js/reserve-shared.js` : steppers travée/
   colonne/étage, sélecteur étagère/armoire/tiroir) mais avec la réserve
   **fixée** à `patrimoniale` (pas de sélecteur de réserve — c'est tout le
   sens de l'outil), plus deux champs « Nouvelle cote » et « Nouveau
   code-barre ».

Stockage partagé (nouveau, même patron que `api/exemplaires-manuels.mjs` :
GET public, POST authentifié, fusion `r2CasUpdate`) : clé R2
`transferts-magasins.json`, forme `{ [id]: record }` avec `id` généré côté
client (`crypto.randomUUID()` — pas de code-barre disponible à la création,
contrairement à `exemplaires-manuels.json` qui est keyé par code-barre).
`record.status` vaut `'pending'` (en attente, champs UNIMARC ci-dessus
seulement) puis `'done'` une fois exemplarisé (mêmes champs + `newCote`,
`newBarcode`, `doneTs`) — passage à `'done'` via le même patch `upsert`
que la création, sans type de patch dédié. `api/transferts.mjs` gère aussi
`{type:'delete', id}` pour retirer un livre de la liste.

À l'exemplarisation, **aucun changement de schéma** côté
`api/exemplaires-manuels.mjs` : le nouvel exemplaire envoyé en `upsert`
porte directement les tags UNIMARC recopiés depuis le registre papier
(`210$a`/`210$c`/`215$a`/`215$d` en plus des champs habituels
`barcode`/`titre`/`auteur`/`date`/`cote`/`location`), plus `coteOrigine`
(la cote du registre papier, distincte de la nouvelle `cote` attribuée) et
`915$a`/`920$d` conservés tels quels pour traçabilité — le patch `upsert`
de `api/exemplaires-manuels.mjs` est agnostique du contenu du record, seul
`record.barcode` est requis. Comme pour un exemplaire créé directement par
`exemplarisation.html`, un patch `scan` est aussi envoyé vers
`/api/recolement` si l'emplacement est renseigné (case cochée par défaut),
avec le même décrément de l'estimation `nonCat` de l'emplacement.
`js/exemplaires-manuels-shared.js` (`exemplaireManuelToCatalogRecord()`)
fait passer `210$a`/`210$c`/`215$a`/`215$d` vers la ligne affichée dans le
catalogue — additif, sans effet sur les exemplaires créés par
`exemplarisation.html` qui n'ont pas ces clés. `js/inventaire.js` affichait
déjà `215$a`/`215$d` dans le détail d'une fiche (`DETAIL_FIELDS`), donc
importance matérielle et dimensions apparaissent sans changement côté
`js/inventaire.js`.

## Rotobib (désherbage assisté par les statistiques de prêt)

`rotobib.html` (2026-08-26) aide à décider, exemplaire par exemplaire, s'il
faut le conserver, le mettre au pilon, le mettre en braderie ou le
relocaliser — en s'appuyant sur ses statistiques de prêt plutôt que sur une
inspection à l'œil.

**Migration de source (2026-09-10) :** jusqu'à cette date, les statistiques
de prêt venaient d'un export Syracuse ponctuel et distinct de
`data/magasins.json` (`xml/desherbage/desherbage.xml`, format GESMARC,
~6 140 exemplaires des seuls magasins d'étage, joints à
`xml/magasin/notices.xml.xml` pour le titre/auteur). Le 2026-09-09, le
profil d'export Syracuse de `xml/bib.xml` a changé : chaque `<item>` porte
désormais directement ses statistiques de prêt/réservation par année
(`Nombre de prêts AN/AN-1/AN-2/AN-3/cumulés`, `Nombre de réservations
AN/…/cumulées`), en plus des champs déjà lus par `build-magasins.mjs`
(titre, auteur, éditeur, cote, section…) et de `Publié le` (qui manquait
jusque-là, voir « Magasins 2e/5e/6e étage » plus haut) — pour les
~291 000 exemplaires de toute la bibliothèque de Douai, pas seulement les
magasins. L'export dédié devient donc inutile : `build-desherbage.mjs` lit
désormais `bib.xml` exactement comme `build-magasins.mjs` (même fichier
local `data/xml/bib.xml`, même filtre `Bibliothèque (Libellé)` commençant
par "Douai"), sans plus jamais avoir besoin d'un export séparé ni d'une
jointure notice/exemplaire. `xml/desherbage/desherbage.xml` et
`npm run upload:desherbage` restent dans le projet (R2 garde l'ancien
objet, comme `xml/magasin/exemplaires.xml.xml`/`xml/all/catalogue.xml`
avant eux) mais ne sont plus lus par aucun script.

Champs perdus dans ce nouveau format par rapport à l'ancien export dédié :
`686$a` (Dewey), `215$a`/`215$d` (description/dimensions) — `bib.xml`/
GESMARC ne porte pas ces informations, même perte déjà acceptée lors du
passage de `magasins.html`/`cotes-numeriques.html` à `bib.xml` le
2026-08-26.

**Portée : deux usages volontairement séparés (demande explicite de
l'équipe, 2026-09-10).** `data/desherbage.json` couvre désormais TOUTE la
bibliothèque Douai (291 015 exemplaires gardés sur 291 022 lus), chaque
exemplaire portant un flag `_isMagasin` — même sémantique que
`data/magasins.json`, calculée par le même module partagé
`scripts/lib/magasin-classify.mjs` (`MAGASIN_SECTIONS`, `isPiegeEnReserve`,
`magasinDigitRun`, `fondsLabel`, `isMagasin` — extrait de
`build-magasins.mjs` à cette occasion, pour que les deux scripts, qui
lisent le même `bib.xml`, ne puissent jamais diverger sur ce qui compte
comme « magasin » ; 88 808 exemplaires sur l'export du 2026-09-09) :

- `rotobib.html` filtre côté client sur `_isMagasin` (même patron que
  `magasins.html` avec son propre flag) : l'outil de décision
  pilon/braderie reste volontairement borné aux magasins d'étage, pour ne
  pas exposer ces boutons sur un document patrimonial ou en circulation
  active dans les rayons.
- `desherbage-stats.html`, purement statistique (aucune décision prise ni
  stockée), affiche `data/desherbage.json` SANS filtre — sert de base à de
  futurs outils visuels sur l'ensemble du catalogue. Une colonne
  « Section » (`_fondsLabel`/`section`) a été ajoutée à son tableau pour
  rester lisible à cette échelle (auparavant tous les exemplaires étaient
  des magasins, donc cette colonne n'apportait rien).

Conséquence attendue de l'élargissement : sur l'export du 2026-09-09,
195 965 des 291 015 exemplaires ont au moins un prêt sur les 4 dernières
années (contre 70 sur 6 140 dans l'ancien export) — la collection complète
inclut désormais les rayons en libre accès, activement empruntés, alors que
l'ancien export dédié ne portait que sur une sélection déjà pré-filtrée de
livres peu ou pas empruntés.

**Piège rencontré au premier build sur ce nouvel export (2026-09-10) :**
`node scripts/build-desherbage.mjs` plantait avec `FATAL ERROR: Reached
heap limit … JavaScript heap out of memory` après quelques dizaines de
milliers d'exemplaires lus, malgré un `--max-old-space-size` généreux (le
tas continuait de grossir presque linéairement plutôt que de plafonner).
Cause : une particularité de V8, pas une fuite applicative. Une valeur de
quelques caractères extraite par regex (`parseGesmarcItem()` dans
`scripts/lib/gesmarc.mjs`) d'un `<item>` de ~9 Ko (moyenne sur ce nouvel
export, contre ~4 Ko avant — beaucoup plus de propriétés par exemplaire)
reste une *SlicedString* : elle retient en mémoire tout le bloc XML source
tant qu'elle existe, même minuscule. Accumulée sur ~291 000 exemplaires
dans un tableau, chaque propriété capturée gardait donc en vie tout son
`<item>` d'origine — plusieurs Go pour un résultat qui ne pèse réellement
que quelques centaines de Mo. Corrigé dans `parseGesmarcItem()` en forçant
une copie « à plat » de chaque nom/valeur capturé (idiome `(' '+s).slice(1)`
— la concaténation force V8 à matérialiser une chaîne indépendante ; il
n'existe pas de méthode dédiée en JS pour « détacher » une chaîne). Ce
correctif vit dans le parseur GESMARC partagé, donc profite aussi à
`build-magasins.mjs`/`build-cotes-numeriques.mjs` sans qu'ils aient jamais
eu besoin d'un `--max-old-space-size` : leur volume par exemplaire extrait
était resté trop faible jusqu'ici pour révéler le problème. Avec ce
correctif, `build-desherbage.mjs` traite les ~291 000 exemplaires en
~50 s, tas Node par défaut, sans dépasser ~900 Mo de RSS.

Pipeline de build (`scripts/build-desherbage.mjs`, `npm run
build:desherbage`) :

- Entrée : `xml/bib.xml` (R2, voir « Magasins 2e/5e/6e étage » — même
  fichier local `data/xml/bib.xml` que `build-magasins.mjs`/
  `build-cotes-numeriques.mjs`, un seul téléchargement suffit aux trois
  scripts lancés à la suite). Format **GESMARC**, pas du MARC-XML —
  `<items><item type="GESMARC"><property name="…" value="…" /></item>
  </items>`, un `<item>` par exemplaire. Parsé par le parseur GESMARC
  partagé (`iterateGesmarcItemsFromFile`/`parseGesmarcItem` dans
  `scripts/lib/gesmarc.mjs`), en flux comme `build-magasins.mjs` — `bib.xml`
  (2,5 Go sur l'export du 2026-09-09) dépasse largement la limite de
  longueur d'une string V8.
- Filtre : `Bibliothèque (Libellé)` commençant par "Douai" — identique à
  `build-magasins.mjs`/`build-cotes-numeriques.mjs`, aucun filtre de
  section (voir « Portée » ci-dessus).
- Champs de prêt/réservation vides dans l'export : Syracuse omet la valeur
  plutôt que d'écrire "0" pour les 4 compteurs annuels — vérifié que la
  somme des 4 années (vide = 0) ne dépasse jamais `Nombre de prêts
  cumulés` (toujours écrit explicitement, y compris "0"), et que
  `cumulés` peut être strictement supérieur à cette somme quand
  l'exemplaire a des prêts plus anciens que les 4 dernières années. Une
  case vide sur les 4 compteurs annuels signifie donc bien "0 prêt cette
  année-là" (`parseCount()`), pas une donnée manquante.
- Année de référence de "AN" : absente de l'export (pas de date
  d'extraction fournie par Syracuse dans ce format). Prise par défaut comme
  l'année en cours au moment du `npm run build:desherbage`
  (`new Date().getFullYear()`), réglable via la variable d'environnement
  `DESHERBAGE_REFERENCE_YEAR` si le build est lancé longtemps après
  l'export réel. Stockée dans `data/desherbage-build-report.json`
  (`stats.referenceYear`), lue par `rotobib.html`/`desherbage-stats.html`
  pour étiqueter les barres des histogrammes avec de vraies années plutôt
  que "AN"/"AN-1"/etc.
- Sortie : `data/desherbage.json` (un enregistrement par exemplaire, mêmes
  champs de base que `data/magasins.json` — `200$a`/`700$a`/`210$c`/
  `210$d`/`930$g-i`/`915$b`/`isbn`/`issn`/`bibliotheque`/`section`/`etat`/
  `exclusionPret`/`coteAffichee`/`_coteDigitRun`/`_isMagasin`/
  `_fondsLabel` — plus `imagette` (utilisée par `rotobib.html` pour la
  couverture) et `prets`/`reservations` — objets `{an, an1, an2, an3,
  cumules}` — internés comme n'importe quelle valeur de colonne dans le
  conteneur colonnaire (voir « Format des données et performances » en
  tête de fichier), donc restent compacts malgré leur nature composite : la
  quasi-totalité des lignes partagent le même objet tout-à-zéro) +
  `data/desherbage-build-report.json` (même mécanique d'archivage
  `-previous.json` que les autres builds).

Côté `rotobib.html` : un champ de scan (comme `recolement.html` — une
scannette USB suffit, pas de lecture caméra) affiche, dès qu'un code-barre
de magasin est reconnu, la fiche de l'exemplaire (titre, auteur, éditeur,
cote) et met en avant deux informations utiles à la décision : la **date de
parution** (`210$d`, dans un encadré, affichée telle quelle — volontairement
non re-parsée en année numérique pour ne pas perdre une mention imprécise
du type "18e siècle" ou "s.d.") et un **histogramme des prêts sur les 4
dernières années** (`prets.an3`→`prets.an`, étiquetées avec les vraies
années déduites de `referenceYear`), avec le total cumulé affiché à part en
dessous (pas comme une 5e barre : il peut inclure des prêts antérieurs aux
4 années représentées, donc pas comparable terme à terme). Quatre boutons
**Conserver / Pilon / Braderie / Relocalisation** enregistrent la décision ;
« Relocalisation » reste une simple étiquette de traitement (pas de saisie
d'emplacement dans cet outil — si un jour nécessaire, voir le sélecteur
travée/colonne/étage de `exemplarisation.html`/`transfert-magasins.html`
comme modèle). Après un choix, le panneau se referme et le champ de scan
reprend le focus, prêt pour l'exemplaire suivant — même logique
d'enchaînement que le scan de `recolement.html`.

Décisions stockées dans R2 sous la clé `desherbage-traitements.json`
(`api/desherbage.mjs`, forme `{ [barcode]: {barcode, statut, ts} }`, même
patron GET public / POST authentifié / compare-and-swap que
`api/exemplaires-manuels.mjs` — patch `{type:'set', record}` pour
choisir/changer un traitement, `{type:'clear', barcode}` pour l'annuler),
partagées entre collègues comme le reste de l'outillage (plusieurs postes
peuvent désherber en parallèle). `rotobib.html` reprend le patron habituel
de synchronisation (localStorage `rp_desherbage_traitements` comme source
de vérité locale, file d'attente `rp_desherbage_pending_sync` rejouée à la
reconnexion). Un bandeau de statistiques (total de l'export **magasins**,
compte par traitement, non traités) et un journal des traitements récents
(recherche, bouton « annuler » par ligne) donnent une vue d'ensemble de
l'avancement de la campagne. Quatre boutons d'export `.txt` (un code-barre
par ligne, même convention que les autres exports du projet) — un par
traitement, y compris « Conserver » — pour ajout panier dans le SIGB.

**Import d'un rayon du récolement (2026-10-07).** Panneau « Importer un
rayon du récolement » de `rotobib.html` : liste les rayons en libre accès
(`RY-…`, voir « Rayons en libre accès créés à la volée ») lus en lecture
seule via `GET /api/recolement`, ± une colonne, et joint les codes-barres
scannés dans ce rayon à `data/desherbage.json`. **Seule exception au
périmètre magasins de Rotobib** (demande explicite : désherbage des rayons) —
le scan direct reste borné à `_isMagasin`, sauf pour un livre du rayon
importé. D'où `RAW` + `IDX_ALL` (code-barre → index de ligne sur toute la
bibliothèque, `columnar.readRow()` à la demande, `recordOf()`) à côté de
`BY_BC`. Statistiques du rayon et tableau triable livre par livre : date de
parution, **date de catalogage** (`dateSaisie` = « Date de saisie » de
`bib.xml`, JJ/MM/AAAA, ~90 % renseignée, étalée de 1986 à aujourd'hui),
**prêts de l'année en cours** (`prets.an`) vs **prêts de toutes les années
précédentes** (`pretsAvant()` = `cumules − an`, inclut donc les prêts plus
anciens que AN-3), dernière année de prêt (`derniereAnneePret`), et une
décision par ligne (mêmes `TRAITEMENTS`/`/api/desherbage`). Export .csv du
rayon. Les compteurs Conservés/Pilon/… du bandeau comptent désormais toutes
les décisions (magasins + rayons), « Non traités » reste rapporté aux magasins.

**Réimport = fusion, jamais remplacement** (demande explicite : le
désherbage se fait pendant que le récolement avance). Le rayon ouvert est
relu toutes les 60 s (onglet visible) et par le bouton ↻ ; les nouveaux
scans s'ajoutent. Chaque livre vu dans un rayon est mémorisé sur le poste
(`localStorage` `rp_rotobib_rayon_vus`) : un livre **déjà traité** dont le
scan a disparu du rayon (supprimé, livre retiré après pilon…) reste dans la
liste, marqué « plus scanné dans ce rayon ». Un livre non traité qui
disparaît du récolement disparaît de la liste. Dernier rayon ouvert rouvert
au chargement (`rp_rotobib_rayon`).

Graphiques du rayon (`rayonStatsHtml()`) : **« Prêts par année »** — une
colonne par année détaillée (`loansChartHtml()`, une seule série bleue), puis
**« Avant <année> »** à part en grand chiffre (`cumules` − années détaillées) :
sur le même axe, ce cumul écraserait les années. **L'export ne porte que AN à
AN-3** (vérifié 2026-10-07, pas de « Nombre de prêts AN-4/AN-5 » dans
`bib.xml`) ; `build-desherbage.mjs` lit AN-4/AN-5 s'ils apparaissent un jour
(clé posée seulement si le champ existe) et `pretYearKeys()` les affiche alors
sans autre changement. **« Avancement du traitement »** (`progressHtml()`) :
barre empilée 100 % + légende avec effectifs. Couleurs et ordre validés au
script `validate_palette` (skill dataviz) : Braderie passée de l'orange
`#e65100` à l'ambre `#e8a200` sur toute la page (`--warn`), l'orange étant
indiscernable du rouge Pilon, et du vert Conserver en protanopie ; ordre
Conserver → Braderie → Relocalisation → Pilon. L'ambre est peu contrasté sur
blanc : texte sombre posé dessus, `--warn-ink` pour le texte ambre.

**« Répartition par thème (Dewey) »** (`deweyHtml()`, 2026-10-09) : pour
chaque thème, part des livres du rayon (bleu) face à part des prêts (teal
`#0f9d8a`, paire validée), effectifs et prêts par livre ; trois niveaux
(division 94x / indice 944 / précis 944.04, deux décimales au plus) et deux
mesures (prêts toutes années = `cumules`, ou année en cours = `an`) ; 12
thèmes affichés puis « Afficher les N thèmes », « Sans indice Dewey »
toujours en dernier. Clic sur un thème = filtre du tableau (`deweyFilter`,
pastille ✕ à côté des filtres), réinitialisé quand on change de rayon.
L'indice vient de la cote (`dewey.deweyOf()` : premier groupe « 3 chiffres
[.décimales] » isolé — « 944 DUP » comme « A10025 930.1 CLI » ; les numéros
d'enregistrement 5/6 chiffres ne matchent pas). Libellés français dans
`js/dewey-labels.js` : les 100 divisions, les 100 indices 9xx (choisis pour
les rayons d'histoire, désherbés en premier) et quelques décimales d'histoire
(940.3, 940.53, 944.01–944.08…) ; ailleurs, `deweyLabel()` remonte au niveau
connu le plus proche. Ajouter un libellé = une ligne dans ce fichier. L'export
.csv du rayon porte deux colonnes de plus (Dewey précis, thème).

**Navigation livre par livre** (2026-10-09) : une fiche ouverte depuis le
tableau du rayon affiche une barre « ◀ Précédent · Livre i / n · Suivant ▶ »
(flèches ← → aussi, acceptées quand le champ de scan a le focus mais est
vide). Décisions au clavier (2026-10-09) : **C** Conserver, **P** Pilon,
**B** Braderie, **R** Relocalisation, sur le livre affiché, mêmes conditions
(champ de scan vide, pas de modificateur) — des lettres et jamais des
chiffres, qu'une scannette tape dans ce champ ; tous les codes-barres de
`data/desherbage.json` sont numériques (vérifié), donc aucun scan ne
déclenche de décision. L'ordre suivi est celui du
tableau au moment du clic (tri, filtres, thème Dewey) et reste **figé**
(`NAV.order`) : avec « Masquer les traités », le livre traité disparaît du
tableau et un ordre recalculé décalerait la position ; recliquer un titre
reprend l'ordre courant (`RAYON_VIEW`). Case « Passer au suivant après une
décision » (cochée par défaut, `localStorage` `rp_rotobib_auto_next`) : une
décision affiche directement le livre suivant au lieu de refermer la fiche
(`navAfterDecision()`). Ligne courante surlignée dans le tableau. Un scan de
code-barre ou « Fermer » le rayon quitte ce mode (`NAV = null`), et le scan
retrouve son comportement d'origine (fiche refermée après décision).

**Rayons fictifs des magasins** (2026-10-09) : dans les magasins d'étage, un
rayon au sens du désherbage (ex. les Que sais-je ? du 5e) n'est qu'une partie
d'une ou plusieurs travées. Bouton « + Rayon fictif (magasins) » du panneau
d'import : un nom + des zones (travée `M2-`/`M5-`/`M6-`, colonnes cochées —
aucune = toutes —, plage d'étagères — vide = toutes), avec le nombre de livres
scannés par zone. Stocké dans **`recolement.json`, catégorie `selections`**
(`{id:"SEL-…", label, parts:[{travee, cols|null, etFrom, etTo}], ts,
deleted?}`, patch `selection` d'`api/recolement.mjs`, aussi accepté par
`bulkMerge` ; le plus récent gagne, suppression = `deleted:true`, comme les
rayons). Un simple filtre nommé sur les scans existants : rien n'est déplacé,
`recolement.html`/`reserve.html` l'ignorent. Logique partagée (normalisation,
appartenance d'un scan, libellés) dans `js/selections-desherbage.js`, chargé
après `js/reserve-shared.js` dont il lit `TRAVEES_MAGASIN2/5/6` **par leur
nom nu** (des `const` de premier niveau ne sont pas sur `window`). Dans
Rotobib, la liste déroulante a deux groupes (rayons / rayons fictifs),
`sourceDef()`/`sourceScans()` traitent les deux ; pour un rayon fictif, le
filtre de colonne est désactivé et « Empl. » affiche la travée (tri dans
l'ordre du plan, pas alphabétique). Enregistrement par `fetch` direct (pas de
file hors ligne : action rare, échec affiché) puis injection locale de la
définition, le CDN pouvant renvoyer l'état d'avant pendant 20 s. Dans
`validation-desherbage.html`, un scan de magasin compte dans le premier rayon
fictif (par nom) qui le contient, sinon dans « Magasins et hors rayon ».

**Validation de la campagne (`validation-desherbage.html`, 2026-10-09).** Pour
le collègue qui valide le désherbage : récapitulatif par rayon (`RY-…`, lus
dans `/api/recolement` ; un livre décidé hors de tout rayon — scan direct de
magasin, ou scan retiré du rayon — tombe dans « Magasins et hors rayon »),
relu toutes les 30 s. Par livre : fiche (`data/desherbage.json`), décision de
l'équipe, boutons « ✓ Valider » ou « ou plutôt : » un autre traitement, et un
commentaire (enregistré en quittant le champ). « Valider tous les livres
affichés » (patch `reviewMany`, par lots de 200), export .csv avec les avis.
**Stockage : champ `validation` de la décision dans
`desherbage-traitements.json`** (`{avis, commentaire, statutVu, par, ts}`,
`avis` = `'valide'`, un autre statut, ou `null` pour un commentaire seul),
patchs `review`/`reviewMany` d'`api/desherbage.mjs` — pas de clé R2 ni de
fonction à part (plafond de 12 fonctions). Le patch `set` de Rotobib
**conserve** une `validation` existante ; `clear` l'efface avec la décision.
Si l'équipe change sa décision après l'avis (`statutVu` ≠ `statut`), l'avis
s'affiche « à revoir » des deux côtés. Rotobib affiche l'avis dans la fiche
(`avisHtml()`, bloc `#roto-avis`) et sous le titre dans le tableau du rayon.
Un avis sur une décision annulée entre-temps est ignoré sans erreur : un 4xx
bloquerait la file de `js/sync-queue.js`. Les avis envoyés depuis moins de
2 min sont réappliqués localement (`RECENT`) : le CDN met `/api/desherbage`
en cache 20 s, une relecture immédiate renverrait l'état d'avant.

**Le responsable a le dernier mot (2026-10-10, demande explicite).** Plus de
notion d'avis « à revoir » : dès qu'un avis tranché est posé (`valide` ou un
autre statut), la décision est **figée** — `api/desherbage.mjs` ignore
`set`/`clear` sur ce livre, Rotobib désactive ses boutons (🔒) et le bouton
« Adopter » a disparu. La décision finale = `finalStatut()` (même fonction
recopiée dans l'API et les deux pages) : l'avis s'il nomme un statut, sinon
`statutVu` pour un `valide`. Rotobib compte, colore et exporte sur cette
décision effective (`statutOf()`), pas sur `t.statut` brut.

**Tri final (onglet « Tri final » de Rotobib).** L'équipe rescanne chaque
livre tranché : le même champ de scan affiche alors en grand sa destination
et pose `final: {statut, ts, par}` (patch `finalize`, la destination est
recalculée côté serveur ; `unfinalize` pour annuler, touche **U**). Un livre
trié est « validé définitivement » : plus rien à faire, et un `review` du
responsable est lui aussi ignoré tant que le tri n'est pas annulé. Onglet :
avancement par destination, liste « Restant à trier » (avec l'emplacement du
dernier scan du récolement), liste des triés et exports .txt par
destination. Les tris envoyés depuis moins de 2 min sont réappliqués sur
l'état serveur (`TRI_RECENT`), pour la même raison de cache CDN.

`desherbage-stats.html` (2026-08-26) est un outil **purement statistique**,
volontairement séparé de `rotobib.html` : aucune décision n'y est prise ni
stockée (pas d'écriture vers R2, pas d'API) — juste une lecture de
`data/desherbage.json`, **sans filtre `_isMagasin`** (voir « Portée »
ci-dessus), pour une vue d'ensemble sur tout le catalogue de Douai. Trois
blocs :

- Un bandeau de chiffres clés (exemplaires de l'export, part jamais
  empruntée, total de prêts sur les 4 dernières années avec la moyenne par
  exemplaire, total cumulé depuis l'acquisition, exemplaire le plus
  emprunté).
- Deux histogrammes en barres (barres simples, une seule teinte, comme
  `rotobib.html` — magnitude d'une seule série, pas besoin de palette
  catégorielle) : les **prêts totaux par année** (somme sur tous les
  exemplaires, mêmes 4 années réelles que l'histogramme par livre de
  Rotobib, déduites de `referenceYear` dans le rapport de build) et la
  **répartition des exemplaires par prêts cumulés** (paliers 0, 1, 2, 3, 4,
  5–9, 10+). Survol/focus clavier sur chaque barre affiche une infobulle
  (`#chart-tooltip`, un seul élément repositionné en JS) avec le détail et
  la part en %.
- Une liste triable/filtrable de tous les exemplaires (titre, auteur, cote,
  **section**, prêts AN-3/AN-2/AN-1/AN, cumulés, réservations cumulées,
  code-barre) — même patron recherche + tri par colonne + pagination que
  `magasins.html` (déjà éprouvé à cette échelle, ~200 000 lignes, sans
  souci de réactivité constaté), triée par défaut sur les prêts cumulés
  décroissants : le livre le plus emprunté du catalogue apparaît donc en
  première ligne sans manipulation.

## Exposition « Voyageurs douaisiens » (en préparation — portée sur `main` le 2026-10-01)

`voyageurs.html` — deuxième exposition, à côté de `histoire-du-livre.html` :
les Douaisiens (nés à Douai ou y ayant vécu) qui ont voyagé et, surtout,
laissé des récits. Globe MapLibre sur lequel chaque voyage est tracé ; un
voyage choisi s'anime — icône selon le moyen de transport (bateau, jonque, à
pied, attelage, civière, inconnu), compteur « Jour N / total », date, et
pause à chaque **arrêt raconté** avec une carte de récit (« Continuer ▸ »).
Barre de progression cliquable (repères = arrêts), vitesses ½× à 4×, la
caméra suit le voyageur jusqu'à ce qu'on déplace la carte à la main (bouton
« Suivre le voyageur »). Ancre d'URL `voyageurs.html#<id du voyage>`.
Vue d'ensemble : un seul portrait par voyageur, posé au-dessus du point
d'arrivée de son voyage qui finit le plus tard ; Douai reste le repère
principal, les autres villes de départ/arrivée ont un petit rond
(`addCityMarkers()`).

Développée sur la branche `local-server` (données dans un schéma Postgres
`expo_voyageurs`), portée ici **sans Postgres** : pages, scripts et images
sont ceux de `local-server` ; seuls le stockage et l'API changent.

**État : en préparation, accessible depuis l'espace pro uniquement.**
Tracés, dates et textes sont provisoires, à vérifier sur les sources.
- Aucun lien depuis une page publique : les deux seules entrées sont dans
  `admin.html`, section « Expositions » (éditeur + aperçu). Le carrousel
  d'expositions qu'`index.html` a sur `local-server` n'a **pas** été porté.
- `voyageurs.html` porte le même contrôle `localStorage` que les pages pro
  (script en tête de `<head>`, redirection vers `index.html`) et
  `noindex, nofollow`.
- **La vraie barrière est côté serveur** : les données ne sont dans aucun
  fichier statique, seulement dans R2, et l'API ne les rend qu'avec le mot de
  passe (`LECTURE_PUBLIQUE = false` dans `api/voyageurs-admin.mjs`).
  Contourner le contrôle `localStorage` n'affiche donc qu'une page vide.
  `data/voyageurs.json` (repli committé de `local-server`) n'existe
  volontairement pas sur `main` : il aurait été lisible par son URL.
  Restent publics par leur URL : les portraits et icônes de
  `images/voyageurs/` et le fond de carte.

**Pour publier** (trois gestes) : passer `LECTURE_PUBLIQUE` à `true` (la vue
publique devient lisible sans connexion, avec ETag/304 et cache CDN comme
les autres états partagés) ; retirer de `voyageurs.html` le script de
contrôle et la balise `robots`, remettre le lien « Retour à l'accueil » et
la date dans `.vy-eyebrow` ; ajouter le lien depuis `index.html`.

**Données : clé R2 `voyageurs.json`** (bucket `douai-patrimoine`), un seul
objet `{ voyageurs: [ {…fiche, publie, version, ecrits:[…], voyages:[ {…,
publie, version, sources:[…], points:[…]} ] } ] }` — la forme que l'éditeur
manipulait déjà. L'ordre des tableaux est l'ordre d'affichage (plus de
colonnes `ordre`). `publie:false` (voyageur ou voyage) = brouillon de
recherche, absent de la vue publique. Forme et règles (celles des `CHECK` et
contraintes SQL de `local-server`, reprises à la main : formats d'identifiant
et de date, unicité des identifiants, voyageur rattaché existant, voyage
publié = au moins deux étapes dont une datée…) sont dans
`lib/voyageurs-state.mjs`, module sans entrée/sortie partagé entre l'API et
le script d'amorçage.
- **`api/voyageurs-admin.mjs`** : `GET` (authentifié) = tout, brouillons
  compris ; `GET ?vue=publique` = ce que lit `js/voyageurs.js`, publiés
  seulement (authentifié tant que `LECTURE_PUBLIQUE` est faux — la page
  envoie `rp_admin_token`) ; `POST` (authentifié) = une action
  (`saveVoyageur`, `saveVoyage`, `deleteVoyageur`, `deleteVoyage`,
  `reorder`), appliquée par `r2CasUpdate`. Un voyage est réécrit en bloc.
  Contrôle de concurrence à deux niveaux : `version` par fiche (horodatage du
  dernier enregistrement, 409 si un·e collègue a enregistré la même fiche
  entre-temps) et compare-and-swap sur l'objet (deux enregistrements
  simultanés sur deux fiches différentes sont rejoués, aucun n'est perdu).
  N'utilise pas `createPatchEndpoint()` : lecture authentifiée et réponse
  `{ok, id, voyageurs}` attendue par l'éditeur.
- **Plafond de fonctions Vercel atteint** : avec celle-ci, `api/` compte 12
  fonctions, le maximum d'un déploiement sur le plan Hobby. D'où une seule
  fonction pour l'éditeur et la vue publique. Toute nouvelle route devra
  être regroupée avec une existante.
- **Amorçage** : `npm run seed:voyageurs -- <fichier.json> [--apply]
  [--force]` (`scripts/seed-voyageurs.mjs`). Accepte la réponse de `GET
  /api/voyageurs-admin` (brouillons compris) ou le tableau de
  `data/voyageurs.json` de `local-server` (publiés seulement). Sans
  `--apply`, simulation ; refuse d'écraser une clé existante sans `--force`.
  Fait le 2026-10-01 depuis `data/voyageurs.json` de `origin/local-server`
  (6 voyageurs, 8 voyages) — **les brouillons restés dans la base Postgres
  locale n'y étaient pas** (base arrêtée ce jour-là). Depuis, R2 fait foi
  pour `main` et Postgres pour `local-server` : les deux ne se synchronisent
  pas.

**Éditeur : `voyageurs-admin.html`** (`js/voyageurs-admin.js`). Fiches
voyageur (identité, portrait, couleur, écrits) et voyage (titre, étapes,
sources), brouillons compris. Le tracé se dessine sur la carte : mode
« Ajouter des étapes » (clic = nouvelle étape après l'étape sélectionnée,
clic sur le trait = insertion ; « ↩ Créer le retour » recopie l'aller en
sens inverse — `addReturnPath()`), glisser-déposer, Ctrl+Z, recherche de
lieux (Nominatim, à la touche Entrée seulement — l'autocomplétion est
interdite par leur politique d'usage), fond OSM détaillé en option. Dates
saisies « 16/04/1618 » converties en `1618-04-16`. Contrôles en direct avant
enregistrement, doublés côté serveur. `style.css` plafonne `<html>` à
1100 px : la page lève ce plafond pour elle seule (`html { max-width: none
}`). Le champ « portrait » attend un chemin d'image déjà déployé
(`images/voyageurs/…`) : ajouter un portrait reste un commit.

Bouton **« ⛰ Relief »** (2026-10-01, demande explicite : retrouver les routes
empruntées) : deux couches sur la source d'élévation de la page publique
(Mapterhorn, `raster-dem`), masquées par défaut — aucune tuile demandée tant
que le bouton est éteint. `relief-teintes` (type `color-relief`, MapLibre
≥ 5.6 ; paliers d'altitude dans `RELIEF_TEINTES`, transparent au niveau de la
mer) puis `relief` (`hillshade`, ombres sombres et exagération 0,6 → 0,85,
bien plus marqué que sur la page publique où il n'est que décoratif). Posées
**au-dessus** de la couche `osm` : « Fond détaillé » + « Relief » se
combinent (routes et toponymes OSM sur le relief). Légende `#va-relief-legend`
dans `voyageurs-admin.html` : son dégradé CSS recopie `RELIEF_TEINTES`, à
changer ensemble. La page publique n'est pas touchée.

Règles des étapes (appliquées par `js/voyageurs.js`, contrôlées en partie par
des `CHECK` SQL) :
- Une étape sans `arret_titre` n'est qu'un **point de passage** : il sert à
  faire passer le tracé par la mer plutôt qu'à travers un continent (entre
  deux points, le tracé suit le grand cercle).
- Dates `AAAA`, `AAAA-MM` ou `AAAA-MM-JJ` ; une étape sans date reçoit une
  date estimée au prorata de la distance, affichée « ≈ ». `date_depart` =
  séjour sur place : l'icône s'arrête, le compteur continue.
- Si le début ou la fin du voyage n'est daté qu'à l'année, le compteur
  devient « ≈ jour N » sans total, et la durée « à préciser » — un « jour
  213 / 366 » tiré de deux années serait une fausse précision.
- `mode` vaut pour le tronçon qui PART de l'étape ; vide = inchangé. Valeurs :
  `bateau`, `jonque` (2026-09-29, `0011_voyageurs_jonque.sql` ; icône
  `images/voyageurs/transports/jonque.svg` dessinée pour le projet, zoom
  automatique 7), `pied`, `attelage`, `civiere`, `inconnu` (2026-09-29,
  `0012_voyageurs_inconnu.sql` ; oiseau en « V » `inconnu.svg`, zoom 4 —
  tronçon dont les sources ne disent pas le moyen ; **pas de trait sur la
  carte publique** — `HIDDEN_MODES`, `visibleParts` pour les tracés en
  MultiLineString, `hiddenRanges` rendus transparents dans le dégradé du
  tracé parcouru ; le voyageur y circule quand même, l'éditeur les affiche).
  `MODE_PACE` ralentit la
  lecture d'un moyen de transport (jonque ×2, cheval ×5 — zoom 11, un tronçon à cheval défilait trop vite pour être lu) : la vitesse est calée sur
  `baseU` (somme sans ralentissement), donc un tronçon ralenti allonge le
  voyage au lieu d'accélérer les autres. Ajouter un moyen de transport =
  CHECK SQL, `MODES` de l'API, `MODE_*` des deux JS, icône dans `ICON_FILES`.
- `zoom` (2026-09-26, colonne ajoutée par `0010_voyageurs_zoom.sql`, 1 à 13)
  impose le zoom de la caméra à une étape trop restreinte pour le zoom
  automatique par moyen de transport (`MODE_ZOOM`) ; vide = automatique.
  `cameraZoom()` : le zoom imposé vaut tel quel dans un rayon
  `zoomReachKm(z)` le long du tracé, puis son effet diminue de moitié à
  chaque rayon supplémentaire ; entre deux étapes à zoom imposé, fondu de
  l'une à l'autre. Zoom maximal de la carte publique : 13 (`MAX_ZOOM`, aussi
  plafond du champ et de l'éditeur). À partir du zoom 13 (`OSM_ZOOM`, fondu
  sur une demi-unité ; 10 jusqu'au 2026-10-02, relevé pour garder le relief
  visible plus longtemps), des tuiles raster OpenStreetMap recouvrent tout
  le fond vectoriel, relief compris : Natural Earth y est trop grossier
  (côtes à ~1 km près, ni villes ni routes) — entre les zooms 8 et 13 on
  voit donc ses tuiles agrandies. Seul élément du fond qui ne soit pas aux couleurs
  du site ; tuiles `tile.openstreetmap.org` (politique d'usage OSM :
  attribution visible, trafic modéré — à revoir si l'exposition attire
  beaucoup de monde).
- Rythme de l'animation : moitié distance, moitié temps écoulé (au
  kilomètre seul, les 12 jours de civière de Rimbaud passaient en un éclair).
- La carte de récit (`.vy-card`) est **à droite** (2026-09-26) et la caméra
  décale le voyageur dans la partie libre via le `padding` MapLibre
  (`cardPadding()`), pour qu'elle ne le masque pas. Ce `padding` persiste
  dans la caméra : il est remis à zéro avant le `fitBounds` de la vue
  d'ensemble (sinon un décalage resté du voyage précédent la décentre) et
  dans le `flyTo` de retour au globe.

Technique : **MapLibre 5.24.0** (projection globe, absente des 3.6.2/4.7.1
des autres cartes — ne pas « harmoniser » vers le bas).

Fond de carte **vectoriel, aux couleurs du site, streamé en tuiles**
(2026-09-25 ; passé en tuiles PMTiles et au 1:10m le 2026-09-26, demande
explicite — aucune imagerie satellite) :
- **Eau, terres, lacs, fleuves, bathymétrie : Natural Earth 1:10m** (domaine
  public, la plus fine résolution publiée), compléments régionaux compris
  (petites îles, lacs et fleuves d'Europe/Amérique du Nord/Australie).
  `npm run build:natural-earth` (`scripts/build-natural-earth.mjs`, ~25 s)
  télécharge les couches, les découpe en tuiles vectorielles MVT du zoom 0 au
  zoom 7 (`MAX_ZOOM`, la carte sur-zoome jusqu'à 8) et les range dans UNE
  archive `data/natural-earth/fond.pmtiles` (~22 Mo, gitignorée : elle se
  regénère). Couches (`source-layer`) : `terres`, `lacs`, `fleuves`,
  `bathymetrie` (propriété `depth`, paliers 200 → 10 000 m emboîtés, écrits du
  moins au plus profond ; L_0 omis, c'est la couleur de fond). Lacs et
  fleuves n'entrent dans une tuile qu'à partir de leur `min_zoom` Natural
  Earth moins un.
- **Pourquoi des tuiles** : la première version servait des GeoJSON 1:50m
  (et une bathymétrie 1:10m simplifiée à 0,1°) que le navigateur devait
  télécharger en entier puis redécouper à chaque zoom — lent, et trop
  grossier une fois zoomé sur une expédition. Le lecteur PMTiles
  (`pmtiles@4.5.0` depuis jsDelivr, protocole `pmtiles://` enregistré dans
  `js/voyageurs.js`) ne lit que les tuiles de la vue par requêtes HTTP Range :
  mesuré 389 Ko pour la vue d'ensemble, ~750 Ko après un zoom sur Rimbaud,
  sur 21,6 Mo d'archive.
- **Sans dépendance npm** (`npm` était de toute façon cassé sur ce poste le
  2026-09-26 — module interne `./tlog` manquant) : le découpage est fait par
  `geojson-vt` 5.0.2, téléchargé à la volée depuis jsDelivr et **refusé si
  l'empreinte SHA-256 d'un fichier diffère** (`GVT_FILES`) ; l'encodage
  protobuf MVT et l'écriture de l'archive PMTiles v3 (numérotation de
  Hilbert, répertoires compressés, dédoublonnage des tuiles identiques) sont
  écrits à la main dans le script. **Piège** : `geojson-vt` 5 ne réoriente
  plus les anneaux des polygones (les versions précédentes le faisaient) ;
  le script les réoriente lui-même (`rewindPolygon()`, extérieur horaire en
  lng/lat) avant le découpage.
- **Où est servie l'archive** : `FOND_CARTE_URL` dans `js/voyageurs.js` (et
  `fondUrl` dans `js/voyageurs-admin.js`) — `data/natural-earth/fond.pmtiles`,
  **committée sur `main`** (21,6 Mo ; `.gitignore` n'ignore plus que le reste
  du dossier) et servie en statique par Vercel, qui répond aux requêtes
  `Range` (206, vérifié le 2026-10-01 — indispensable à PMTiles). Sur
  `local-server` le fichier est gitignoré et regénéré. `vercel.json` lui
  donne une semaine de cache. `scripts/dev-server.mjs` gère `Range` lui
  aussi (206/416) : sans cela la carte reste vide en local. Alternative si le
  poids dans git gêne : le bucket R2 public des images de `visionneuse.html`
  (dépôt à la main, les clés du `.env` n'y ont pas accès), puis changer les
  deux URL.
- **Relief : Copernicus DEM GLO-30**, via les tuiles d'élévation publiques
  Mapterhorn (`tiles.mapterhorn.com`, Terrarium/WebP 512 px, base mondiale
  = GLO-30 — vérifié dans leur `attribution.json`), ombrage `hillshade`
  calculé par MapLibre. Les tuiles de pleine mer répondent 404 (normal, ça
  s'affiche en console). Si Mapterhorn tombe, seul l'ombrage disparaît.
- Couleurs dans `THEME` (`js/voyageurs.js`) : terre `--rose` (le corail a été
  essayé puis écarté le 2026-09-25), mer en dégradé du blanc (hauts-fonds)
  vers `--bleu` selon `PROFONDEURS`, plafonné à ~60 % de bleu pour ne jamais
  retomber sur le bleu vif en aplat ; versants à l'ombre `--warm-dark`, au
  soleil blanc ; trajet restant en pointillé `--ink-soft`. Tous les tracés ont
  un liseré `--papier`. Fond autour du globe : papier.
- **Initialisation sur `style.load`, pas `load`** : `load` attend toutes
  les tuiles de la vue initiale, relief distant compris — tracés et portraits
  mettaient jusqu'à 38 s à apparaître en rendu logiciel (3,5 s après).
- **Tracé parcouru** : la ligne complète du voyage est chargée une fois
  (source `vy-active`, `lineMetrics: true`) et le trait parcouru n'est qu'un
  `line-gradient` en escalier coupé à la position du voyageur. Renvoyer à
  chaque image la géométrie partielle par `setData()` (première version)
  obligeait MapLibre à la redécouper sans cesse ; le trait n'apparaissait
  plus. La coupure est exprimée en longueur **Mercator** (`pathMerc`), l'unité
  de `['line-progress']`, pas en kilomètres — sinon elle dériverait de
  l'icône sur les longs trajets nord-sud.

`cooperativeGestures` en mode iframe, hauteur fixe 640 px sous
`.rp-embedded` (pas de `vh`), toutes les surcouches en `position:absolute`
dans la carte.

## Base Postgres/Neon — retirée de `main` (2026-09-30)

Une base Postgres (Neon) unifiant réserve + `bib.xml` avait été amorcée le
2026-09-09 (schéma `db/migrations/0001_init.sql`, scripts `db:*`, dépendance
`pg`). Aucune page ni aucun endpoint `api/` ne l'a jamais lue : tout le site
fonctionne sur des fichiers JSON statiques (`data/`) et sur R2. Retirée de
`main` sur demande explicite pour ne pas complexifier le dépôt — le projet est
de nouveau **sans aucune dépendance npm**. Le code reste consultable dans
l'historique git et sur la branche `local-server` (qui, elle, sert ses données
depuis Postgres). `scripts/lib/reserve-index.mjs` et
`scripts/lib/piege-labels.mjs`, extraits à cette occasion, restent utilisés par
`npm run build`. La base Neon elle-même (projet `patient-shape-42487842`) n'a
pas été supprimée côté Neon.

## Stockage partagé (Cloudflare R2) et fonctions serverless

Bucket R2 `douai-patrimoine` (compte Cloudflare de l'utilisateur), utilisé
pour plusieurs choses indépendantes :

- **`xml/notices.xml`, `xml/exemplaires.xml`** : copie des exports Syracuse
  bruts, poussée par `npm run upload:xml` après chaque nouvel export. But :
  ne plus committer ces fichiers (60+ Mo à eux deux) dans git à chaque
  refresh. `scripts/build-inventory.mjs` les rapatrie automatiquement dans
  `data/xml/` avant de builder si les variables R2 sont présentes ; sinon
  (dev local sans `.env`), comportement d'origine inchangé — lecture des
  fichiers locaux, échec strict s'ils manquent.
- **`xml/bib.xml`** : export complet de la bibliothèque (format GESMARC,
  plusieurs Go), poussé par `npm run upload:bib`. Source de
  `build-magasins.mjs`, `build-cotes-numeriques.mjs` et, depuis 2026-09-10,
  `build-desherbage.mjs` (voir « Magasins 2e/5e/6e étage » et « Rotobib »
  plus haut) — trop volumineux pour tenir dans une seule string JS
  (`r2Get(key, {raw:true})` renvoie un Buffer plutôt qu'une string décodée,
  écrit tel quel sur disque ; les trois scripts le relisent ensuite en flux
  via `iterateGesmarcItemsFromFile()` dans `scripts/lib/gesmarc.mjs`).
  `xml/magasin/exemplaires.xml.xml`, `xml/magasin/notices.xml.xml`,
  `xml/all/catalogue.xml` et `xml/desherbage/desherbage.xml` (anciennes
  sources de ces trois scripts) restent dans R2 mais ne sont plus lus par
  aucun script.
- **`recolement.json`, `livres-spolies-overrides.json`, `exemplaires-manuels.json`,
  `reliures-manuelles.json`, `transferts-magasins.json`, `desherbage-traitements.json`** :
  état partagé canonique de `recolement.html` / `livres-spolies.html` /
  `exemplarisation.html` (voir « Exemplarisation rapide » plus haut) /
  `reliures.html` (voir « Récolement en cascade des documents reliés » plus
  haut) / `transfert-magasins.html` (voir « Transfert 2e étage → réserve
  patrimoniale » plus haut) / `rotobib.html` (voir « Rotobib » plus haut),
  pour que plusieurs collègues avancent en même
  temps sans export/import JSON manuel. Chaque page garde le `localStorage`
  comme source de vérité locale (fonctionne hors ligne, file d'attente
  `rp_*_pending_sync` rejouée à la reconnexion) et envoie en plus chaque
  changement en arrière-plan. Depuis 2026-09-02, cinq de ces pages
  (`livres-spolies.html`, `exemplarisation.html`, `transfert-magasins.html`,
  `reliures.html`, `rotobib.html`) partagent cette file via
  `createSyncQueue()` dans `js/sync-queue.js` au lieu d'en recopier
  l'implémentation. `recolement.html` garde délibérément la sienne : elle
  regroupe les patchs par lots de 200 (patch `batch`), écrit via
  `safeSetLocal()` et affiche en plus l'état « stockage local plein » — trois
  comportements issus d'incidents réels sur le récolement, qu'il aurait fallu
  reproduire derrière trois options utilisées par une seule page.
- **`recolement-backups/<horodatage>.json`** : instantanés datés et
  immuables (un objet par sauvegarde, jamais réécrit), distincts de l'état
  partagé courant ci-dessus. Créés par le bouton « Sauvegarder ce
  récolement » de `recolement.html` (`api/recolement-backups.mjs`, POST
  authentifié). La carte « Récolement de référence » de la même page peut
  lister les 5 plus récents (`GET ?list=1&count=5`, via `r2List` — API S3
  `ListObjectsV2`, lecture publique comme le reste) et en charger un
  directement comme référence (`GET ?key=...`), sans passer par un
  export/import de fichier local.
- **`vignette/<code-barre>.jpg`** : photos rognées attachées aux exemplaires
  créés via `exemplarisation.html` (import/rognage intégré à son formulaire)
  — voir « Exemplarisation rapide » plus haut. Contrairement aux deux
  catégories ci-dessus, écriture seule pour les exemplaires (`GET /api/vignette` n'existe que depuis les présentoirs de presse, 2026-10-20) : rien
  dans le site ne relit ces images pour l'instant.
- **`syracuse-sync.json`** : surcouche de synchronisation incrémentale avec
  le portail public Syracuse (`bm-douai.fr`), alimentée par
  `api/syracuse-tick.mjs` — voir « Synchronisation incrémentale Syracuse »
  plus bas pour le détail. Cinquième usage indépendant du bucket R2, en
  plus de `xml/`, de la famille `recolement.json`/…/`desherbage-traitements.json`,
  de `recolement-backups/` et de `vignette/`.

S'y ajoute `registres/` (2026-10-16) : photos des registres d'inventaire
papier du 2e étage (numéro d'inventaire = cote, 100.000…), poussées par
`npm run upload:registre -- <dossier> <registre-NN>` sous
`registres/<id>/pages/` + `manifest.json`, pour une transcription OCR faite
**sur une autre machine** (rien de l'OCR ne tourne sur ce poste ni sur
Vercel ; résultats attendus dans `registres/<id>/ocr/`, format décrit dans
`excel/registre/prompt-ocr-registres.md`, gitignoré). Le script réécrit
l'étiquette EXIF Orientation à 6 sans réencoder : le téléphone, tenu à plat
au-dessus du registre, notait 3 ou 8 sur plus de la moitié des photos alors
que les pixels sont toujours « haut de page à gauche ». Vérité terrain :
`registres/verite-terrain/transcription-manuelle-100000-100179.csv`.

S'y ajoute `voyageurs.json` (exposition « Voyageurs douaisiens », via
`api/voyageurs-admin.mjs` — lecture authentifiée, contrairement aux états
ci-dessous ; voir la section dédiée). Avec elle, `api/` compte 12 fonctions,
le plafond du plan Vercel Hobby.

Neuf fonctions Vercel (`api/recolement.mjs`, `api/spolies.mjs`,
`api/exemplaires-manuels.mjs`, `api/reliures-manuelles.mjs`,
`api/vignette.mjs`, `api/transferts.mjs`, `api/desherbage.mjs`,
`api/syracuse-sync.mjs`, `api/syracuse-tick.mjs`) touchent à R2. Les huit
premières servent de proxy classique vers un état stocké : `GET` (sauf
`api/vignette.mjs`, POST uniquement) renvoie l'état courant (public, même
niveau d'exposition que `data/recolement.json` aujourd'hui) ; `POST` reçoit
un « patch » unitaire (ex. `{type:'scan', record}` ou `{id, field, value}`)
et le fusionne côté serveur via lecture+ETag+réécriture conditionnelle
(`r2CasUpdate` dans `lib/r2.mjs`, compare-and-swap avec retry) — jamais un
écrasement complet du fichier, pour qu'un scan pris par un collègue au même
instant ne soit pas perdu. `api/syracuse-tick.mjs` est d'une autre nature :
un déclencheur de job (`POST` non authentifié, aucune donnée fournie par
l'appelant) plutôt qu'un proxy d'état — voir plus bas.

Depuis 2026-09-02, sept des huit endpoints « proxy classique » (tous sauf
`api/vignette.mjs`) partagent une seule implémentation,
`createPatchEndpoint()` dans `lib/patch-endpoint.mjs` — ils étaient
auparavant copiés ligne pour ligne, ne différant que par leur clé R2, leur
état vide et leur `applyPatch()` (`api/reliures-manuelles.mjs` passe en plus
un `normalizeState` pour son ancien format à plat ; `api/syracuse-sync.mjs`,
ajouté début 2026-09-09, en hérite directement sans particularité). Un
correctif profite donc à tous d'un coup. C'est notamment ce qui a permis
d'ajouter partout un
**ETag** : l'ETag de l'objet R2 (déjà renvoyé par `r2Get`) est propagé en
en-tête, et un `If-None-Match` correspondant donne un **304 sans corps**. Le
`Cache-Control` est `public, max-age=0, must-revalidate, s-maxage=20,
stale-while-revalidate=60` — le navigateur revalide systématiquement (sans
directive de fraîcheur explicite il appliquerait une heuristique), le CDN
mutualise 20 s. Les pages n'ont rien à changer : `fetch()` continue de voir
un 200 servi depuis le cache, le 304 lui est transparent. Sur un récolement
avancé, un sondage à vide passe ainsi de plusieurs Mo (≈ 334 octets par scan,
soit ~4 Mo à 13 000 scans, toutes les 45 s et par onglet) à quelques centaines
d'octets d'en-têtes. `reserve.html` lit `/api/recolement` en priorité
(rafraîchi toutes les 25 s), avec repli sur `data/recolement.json` si l'API
échoue.

Le client R2/S3 (`lib/r2.mjs`) signe les requêtes en SigV4 à la main avec
`node:crypto`/`node:https` — pas de `@aws-sdk/client-s3`, pour rester
cohérent avec le "zéro dépendance npm" du reste du projet (`r2Get`/`r2Put`/
`r2Delete`/`r2CasUpdate`, plus `r2List` pour `ListObjectsV2` — seule requête
signée du projet à porter une query string canonique SigV4 ; réponse XML
S3 parsée à la main par regex, volontairement minimal). `r2Get(key,
{raw:true})` renvoie le corps en `Buffer` plutôt qu'en string décodée
UTF-8 — nécessaire pour `xml/bib.xml` (voir ci-dessus), dont la taille
dépasse la limite de longueur d'une string V8 (~512 Mo) : un
`.toString('utf8')` sur un buffer de cette taille lèverait
`ERR_STRING_TOO_LONG`. Variables
d'environnement requises (Vercel + `.env` local, jamais commitées,
`.env` est dans `.gitignore`) : `R2_ACCOUNT_ID`, `R2_BUCKET`,
`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, plus `ADMIN_USER`/`ADMIN_PASS`
(utilisées par `/api/login` pour vérifier le formulaire de connexion de
`index.html`, et pour authentifier les `POST` — voir Sécurité ci-dessous).
Si ces variables sont absentes, tout le reste du site continue de
fonctionner à l'identique (repli local partout), seule la synchronisation
partagée est inactive. `npm run test:r2` permet de vérifier un token sans
toucher aux données réelles.

En plus des patchs unitaires (`scan`, `deleteScan`, `nonCat`, `vide`,
`nonrange`, `lastShelf`, `noBarcode`), `api/recolement.mjs` accepte un patch
`bulkMerge` (`{type:'bulkMerge', data:{scans, nonCatalogues, videShelves,
nonRangeShelves, lastShelves, noBarcodeCotes}}`) qui fusionne un lot entier
avec la même sémantique que les patchs unitaires (jamais de suppression, un
scan plus récent — `ts` — l'emporte sur un plus ancien). C'est ce patch
qu'envoie `recolement.html`
après un import de fichier de sauvegarde (`mergeIncomingData(data,
{syncToServer:true})`), pour que l'import mette aussi à jour l'état
partagé R2 et pas seulement le navigateur local qui a fait l'import — voir
l'incident 2026-07-24 ci-dessous.

## Récolement des magasins d'étage (2e/5e étage, 2026-08-18 ; 6e étage, 2026-08-26)

En plus de la réserve patrimoniale et de la Réserve Douaisienne (toutes
deux au 1er étage), `recolement.html` couvre désormais le **Magasin — 2e
étage**, le **Magasin — 5e étage** et le **Magasin — 6e étage** : trois
locaux physiques supplémentaires, sélectionnables dans le même menu
déroulant que les deux premiers (`RESERVES` dans `js/reserve-shared.js`),
mais dont les documents sont catalogués à part dans `data/magasins.json`
(voir « Magasins 2e/5e/6e étage » plus haut) plutôt que dans
`data/inventaire.json`.

Même mécanisme que pour la Réserve Douaisienne : aucune nouvelle
infrastructure de stockage. Les trois magasins partagent la même clé R2
`recolement.json`, le même localStorage, la même API `/api/recolement`,
le même bouton de sauvegarde — la séparation entre les locaux ne vient
que du **préfixe des identifiants de travée** (`RD-` pour Douaisienne,
`M2-`/`M5-`/`M6-` pour les magasins, aucun préfixe pour la réserve
patrimoniale), qui garantit qu'un scan dans un local ne peut jamais
entrer en collision avec un scan dans un autre. `TRAVEES_MAGASIN2`/
`TRAVEES_MAGASIN5` (`js/reserve-shared.js`) portent la géométrie fournie
par l'équipe : 2e étage — travées `ALPHA` (14 colonnes), `BETA` (6),
`DELTA` (2), puis `I` à `XX` (5, 5, 5, 12, puis 14 pour `V` à `XVIII`, 8
pour `XIX`, 5 pour `XX`) ; 5e étage — travée `I` (6 colonnes), `II` à `V`
(5 chacune), `VI` à `XIX` (14 chacune), et une travée `ALPHA` à 1 seule
colonne. Valeurs listées telles quelles, aucune règle générale
sous-jacente. `TRAVEES_MAGASIN6` a d'abord réutilisé (2026-08-26) la
géométrie de `TRAVEES_MAGASIN5` en supposant que le 6e étage partageait le
même plan que le 5e ; corrigé le même jour avec la géométrie propre fournie
par l'équipe — travée `I` (5 colonnes), travées `II` à `XV` (11 colonnes
chacune). Chaque travée de
ces trois magasins porte aussi `maxEt:6` (au lieu du `DEFAULT_MAX_ETAGE=8`
de la réserve) : la quasi-totalité des travées des magasins d'étage font 6
étagères — une référence par défaut, pas un plafond dur (`maxEtageOf()`
s'étend automatiquement au-delà dès que des données réelles ou une
« dernière étagère » marquée dépassent cette valeur pour les travées qui
font exception ; côté récolement, le stepper étage n'a de toute façon
jamais de plafond pour une travée, voir plus loin). `displayTraveeId()`
dans `recolement.html` (et `travTitle()`/le libellé de travée dans
`reserve.html`) retirent ces préfixes `M2-`/`M5-`/`M6-` à l'affichage
(même traitement que `RD-`), donc le stepper travée et le plan affichent
« Alpha », « I », « XX »… sans le préfixe interne.

Reconnaissance de code-barre par un second catalogue : `RESERVES` porte
maintenant un champ `catalogGroup` (`'reserve'` pour
patrimoniale/douaisienne/horsreserve, `'magasin'` pour les magasins 2e,
5e et 6e étage — même catalogue partagé entre les trois, puisque
`data/magasins.json` n'est pas scindé par étage) et `catalogGroupOfReserve()`
le résout. Dans `recolement.html`, deux catalogues sont construits en
parallèle au chargement (`buildCatalogFromItems()`, factorisé à partir de
l'ancien code de chargement unique) : `catalogByGroup.reserve` (comme
avant : `data/inventaire.json` + exemplaires manuels + reliures) et
`catalogByGroup.magasin` (`data/magasins.json`). Depuis le passage à
`bib.xml` (2026-08-26), le fonds affiché par exemplaire n'est plus un
`fondsOverride` unique passé par `recolement.html` mais le champ
`_fondsLabel` posé directement par `build-magasins.mjs` (ex. « Magasin —
2e/5e étage (Adulte) », « Magasin — 6e étage (Jeunesse) ») —
`buildCatalogFromItems()` le préfère (`it._fondsLabel || fondsOverride ||
getFondsFromCote(cote)`), ce qui permet à un même catalogue partagé de
distinguer étage et secteur exemplaire par exemplaire, sans avoir besoin
de scinder `catalogByGroup.magasin` par étage. Les variables
globales `catalog`/`catalogNoticeCount`, utilisées partout ailleurs dans
le fichier (scan, cascade reliures, statistiques, listes avancées) sans
aucune modification de leur code, sont de simples pointeurs réassignés
vers le bon groupe par `syncActiveCatalog()` — appelée une fois les deux
catalogues chargés, puis à chaque changement de réserve dans le menu
déroulant. Concrètement : scanner un code-barre du magasin pendant que
« Magasin — 2e étage » est sélectionné affiche son titre/cote comme pour
un exemplaire de réserve ; les compteurs « Notices cataloguées »/
progression/« jamais scannés »/« scannés non catalogués » basculent avec
le catalogue actif (libellé de la carte « Notices cataloguées » lui-même
adapté via `st-catalog-label`) ; revenir sur la réserve patrimoniale
restaure exactement l'état/le catalogue d'avant, rien n'est partagé entre
les deux groupes. Seule la liste « codes-barres endommagés » reste
volontairement globale (non scindée par groupe) : c'est une liste
d'action à corriger, pas une comparaison catalogue.

Détection des anomalies de classement (2026-08-26 ; catalogue unifié le
2026-09-02) : `data/magasins.json` couvre toute la bibliothèque de Douai,
pas seulement les magasins (voir « Magasins 2e/5e/6e étage »).
`catalogByGroup.magasin` en contient désormais la **totalité**, chaque entrée
portant un drapeau `isMagasin` ; `inGroupScope(entry)` filtre partout où le
périmètre « magasins » doit être respecté, pour que les statistiques de
progression gardent exactement le même périmètre qu'avant. Il y avait
jusque-là DEUX catalogues construits depuis ce même fichier — celui-ci,
filtré, et un `magasinWideCatalog` complet servant de repli au scan — soit
288 316 entrées matérialisées pour 199 583 exemplaires et ~75 Mo de tas ;
`magasinWideCatalog` n'existe plus. Dans `handleScan()`, si un code-barre
scanné pendant que `catalogGroupOfReserve(loc.reserve)==='magasin'` a une
entrée dont `isMagasin` est faux, il est quand même reconnu (titre/cote/fonds
affichés, scan enregistré normalement) au lieu d'être traité comme
« inconnu du catalogue » — le `fonds` affiché
est alors la vraie section Syracuse de ce document (ex. « Adulte »), posée
par `_fondsLabel` (voir plus haut) au lieu d'un libellé de magasin. Le
`record` de ce scan porte en plus `horsSection:true`, affiché comme badge
rouge « ⚠ Anomalie de classement » dans le panneau de feedback du scan, et
alimente une liste supplémentaire des « Statistiques avancées » —
`ADV_CATS.horssection` (`horsSectionList()`), avec le même export `.txt`
que les autres catégories — pour repérer les documents à reclasser ou à
corriger dans Syracuse. Cette liste reste vide côté groupe « Réserve » (un
scan de la réserve patrimoniale/Douaisienne n'a aucun moyen de poser
`horsSection`), affichée par la même génération générique de template que
le reste sans code spécifique par groupe.

`reserve.html` (le plan visuel, renommé « Plan des Magasins » à
l'introduction des magasins 2e/5e étage) visualise ces locaux. La page est
organisée en groupes de sections (`.room-group`, titre `<h2>`, plus gros
que les `.room-section-title` `<h3>`) : **Réserve** regroupe les quatre
sections déjà présentes (réserve patrimoniale, armoires, tiroirs, Réserve
Douaisienne, inchangées) ; **Magasin — 2e étage**, **Magasin — 5e étage**
et **Magasin — 6e étage** (ce dernier ajouté 2026-08-26) sont trois autres
groupes, chacun avec sa propre section et son propre plan
(`buildMagasin2()`/`buildMagasin5()`/`buildMagasin6()` dans `reserve.html`,
ajoutées à `buildPlan()` — même fonction `makeTraveeEl()` que pour la
réserve, aucune duplication de logique de rendu). Le panneau de détail
(`#detail`), les stats globales (`updateStats()`) et la recherche restent
uniques et partagés entre tous les groupes (fonctionnent par identifiant de
travée via `LOCATIONS_ALL`, indifférents à la section visuelle) — pas de
scoping par groupe comme pour le catalogue de `recolement.html` : demande
non faite, choix délibéré de rester simple. `selectTravee()` affiche un
badge « Magasin — 2e/5e/6e étage » selon le préfixe (même mécanique que le
badge « Réserve Douaisienne » existant) et les résultats de recherche
affichent un suffixe correspondant, pour lever l'ambiguïté entre une
« Travée I » de la réserve patrimoniale, de la Réserve Douaisienne, ou de
l'un des trois magasins (même chiffre romain réutilisé dans chaque local).

Avant l'introduction du magasin 2e étage, un instantané de l'état R2
`recolement.json` d'alors a été sauvegardé sous
`recolement-backups/2026-08-18_14h50m10s.json` (12 948 scans à cette
date) — même mécanisme que le bouton « Sauvegarder ce récolement »,
déclenché ici depuis un script Node ponctuel plutôt que depuis l'UI.

Les « Statistiques avancées du récolement » (bas de `recolement.html`,
2026-08-19 ; scindées par étage de magasin le 2026-08-27, voir plus bas)
sont dupliquées en plusieurs groupes indépendants — `ADV_GROUPS` :
**Réserve** (patrimoniale, Douaisienne, armoires, tiroirs, hors-réserve) et
un groupe par magasin d'étage, **Magasin — 2e étage**, **Magasin — 5e
étage**, **Magasin — 6e étage** — plutôt qu'un seul panneau global
mélangeant tout : occupation des emplacements, stats de temps et les
listes à problèmes (codes-barres endommagés, non catalogués à cote
manuelle, jamais scannés, livres sans code-barre, anomalies de classement)
sont donc calculées et affichées séparément pour chaque groupe. Le groupe
d'un scan est déterminé par `traveeGroupOf(travee)` : toute travée
préfixée `M2-`/`M5-`/`M6-` devient respectivement `'magasin-2e'`/
`'magasin-5e'`/`'magasin-6e'`, tout le reste est `'reserve'` — à ne pas
confondre avec `catalogGroupOfReserve()` côté catalogue (js/reserve-shared.js),
resté binaire `reserve`/`magasin` puisque `catalogByGroup.magasin` n'est
toujours pas scindé par étage (voir plus haut) ; `catalogGroupOf(advGroupId)`
dans `recolement.html` fait la traduction id-de-groupe-stats →
id-de-catalogue partout où un groupe de statistiques avancées a besoin du
catalogue (`manualCoteList()`, `notScannedList()`, `refreshAdvList()`,
`updateAdvListsCount()`). `notScannedList()` filtre en plus, pour un groupe
magasin, chaque entrée du catalogue par son étage déduit de la cote
(`magasinEtageGroupOfDigitRun(coteDigitRun)`, mêmes seuils que
`MAGASIN_ETAGE_THRESHOLDS`/`magasins.html`) — seule information disponible
côté catalogue tant qu'un exemplaire n'a pas été scanné (même logique
dénominateur que `magasinFloorStats()`, ci-dessous). Le HTML de chaque
groupe (barre d'occupation, stats-row de temps, `<details>` par catégorie)
est généré une seule fois par `advGroupTemplate()`/`advDetailsTemplate()` à
partir de `ADV_GROUPS` et `ADV_CATS` (deux tableaux/objets de
configuration) plutôt qu'écrit à la main pour chacun — tous les
identifiants DOM sont suffixés par l'id du groupe (ex.
`adv-abime-magasin-2e`, `log-notscanned-magasin-6e`). Chaque catégorie a un
bouton d'export `.txt` par groupe ; les 3 groupes magasin ont en plus un
second bouton « ⬇ Exporter tous les magasins », qui réunit les 3 étages
(`MAGASIN_ADV_GROUPS.flatMap(...)`) sans tenir compte de la recherche en
cours de ce groupe précis — pour exporter en un clic les codes-barres
problématiques de toute la zone magasins sans devoir répéter l'export 3
fois. Il n'y a plus de suivi « réglé/rouvert » par ligne (retiré le
2026-08-27, jugé inutile à l'usage) — ces tableaux reflètent toujours
l'état brut, sans notion de problème « traité » séparée du vrai
scan/catalogage.

Depuis 2026-09-02, seul le groupe visible est **calculé** :
`updateStats()` et `updateAdvListsCount()` ne traitent que
`visibleAdvGroupId()` au lieu de boucler sur les quatre. C'était le point
chaud du scan — pour chacun des 3 groupes magasin, `notScannedCount()` et
`probablyLostCount()` parcourent le catalogue entier, soit environ un million
de lectures par scan pour des chiffres masqués. Rien ne se périme :
`refreshLoc()` rappelle `updateStats()` à chaque changement de réserve, donc
un panneau est recalculé au moment précis où il devient visible.

Depuis 2026-09-01, un seul groupe est visible à la fois — celui qui
correspond à l'emplacement actuellement sélectionné dans le menu déroulant
« Réserve » (`loc.reserve`) — plutôt que les 4 panneaux affichés en même
temps : la page devenait trop longue à parcourir pour ne consulter que les
stats de l'étage où l'on se trouve physiquement (demande explicite). Le
HTML de chaque groupe reste généré une seule fois (`ADV_GROUPS.map(...)`,
voir ci-dessus) mais chacun est maintenant enveloppé dans un
`<div class="adv-group" id="adv-group-<id>">` ; `applyAdvGroupVisibility()`
(appelée depuis `applyReserveVisibility()` — donc à l'init et à chaque
changement de réserve) bascule leur `display` selon
`advGroupIdForReserve(loc.reserve)` : `patrimoniale`/`douaisienne`/
`horsreserve` → `'reserve'`, `magasin2`/`magasin5`/`magasin6` → leur groupe
dédié — même correspondance que `catalogGroupOfReserve()`, mais celle-ci
reste binaire reserve/magasin alors qu'`advGroupIdForReserve()` distingue
les 3 étages de magasin. Les groupes masqués restent dans le DOM (juste
`display:none`, jamais retirés/reconstruits) : rebasculer de réserve n'a
donc pas de coût de re-rendu, et `updateAdvListsCount()`/`updateStats()`
continuent de recalculer tous les groupes en arrière-plan qu'ils soient
visibles ou non (pas de changement de leur côté) — seul l'affichage change.
Ce filtrage a un effet de bord bénin sur `.adv-group-title:first-child`
(bordure/marge du haut normalement réservée au tout premier groupe) : le
`<h3>` de chaque groupe étant désormais le premier enfant de son propre
`.adv-group`, la règle s'applique à chacun d'eux plutôt qu'au seul premier
— sans conséquence visuelle vu qu'un seul groupe est affiché à la fois.

« Notices récolées » par magasin physique (`magasinFloorStats()`, un
stat-card dans chacun des 3 groupes magasin, id `st-etage-<gid>`) reprend
le même calcul dual-axe qu'avant la scission par groupe (numérateur =
notices distinctes scannées sous une travée de cet étage ; dénominateur =
exemplaires du catalogue classés à cet étage par leur cote) — seulement
recadré pour peupler un stat-card par groupe plutôt que 3 cartes dans un
seul panneau combiné.

Piège rencontré en construisant cette section (2026-08-19) : `ADV_GROUPS`/
`ADV_CATS` (et la ligne qui injecte le HTML dans `#adv-groups`) doivent être
déclarés **tôt** dans le script, juste après les blocs `Promise.all`/`fetch`
de chargement du catalogue — PAS avec le reste de la section "LISTES
AVANCÉES" plus bas (où logiquement ils semblent appartenir). Raison :
`updateStats()` (qui lit `ADV_GROUPS`) est déjà appelée pendant
l'initialisation synchrone de la page, dans `setLocType(loc.locType)` en fin
de section "EMPLACEMENT" — les déclarer plus bas provoque un
`ReferenceError` (temporal dead zone) dès le chargement, qui interrompt tout
le reste du script (plus aucun scan, mini-plan jamais construit). Les
fonctions (`damagedList`, `advDetailsTemplate`, etc.) n'ont pas ce problème
— elles sont hissées (hoisting des déclarations `function`) — seules les
`const` du haut de la section doivent rester tôt dans le fichier.

Bug corrigé (2026-08-26) : le compteur « Notices récolées » (haut de page)
restait bloqué à 0 pour le groupe magasin quel que soit le nombre de scans
réels. Cause : `buildCatalogFromItems()` posait `noticeId = it._noticeId ||
null`, or `data/magasins.json` (export GESMARC à plat) ne porte jamais
`_noticeId` (propriété posée uniquement par `build-inventory.mjs` à partir
du `001` MARC pour la réserve) — un exemplaire GESMARC a un champ
`Identifiant` mais vérifié (2026-08-26, échantillon complet) en bijection
stricte avec le code-barre, jamais partagé entre plusieurs exemplaires,
donc sans valeur ajoutée par rapport au code-barre lui-même. `noticeId`
valait donc toujours `null` pour tout le catalogue magasins, et la ligne
`if(noticeId) noticeIds.add(noticeId);` n'ajoutait jamais rien au
compteur — `catalogNoticeCount` restait à 0, ce qui faisait afficher
« — »/0 partout où ce compteur est lu (`st-catalog`, `st-progress`,
`st-notices-scanned`). Corrigé en remplaçant le repli par le code-barre
lui-même (`noticeId = it._noticeId || bc`) : chaque exemplaire compte
alors comme sa propre notice quand aucune vraie notice Syracuse n'existe —
comportement correct aussi bien pour les magasins que pour les exemplaires
créés via `exemplarisation.html` (également sans `_noticeId`), qui étaient
donc, eux aussi, silencieusement exclus de ce compteur côté réserve avant
ce correctif.

Répartition par magasin distinct (`recolement.html`, 2026-08-26 ; recadrée
en un stat-card par groupe le 2026-08-27 lors de la scission des
« Statistiques avancées » par étage, voir plus haut) : un stat-card
« Notices récolées » (`st-etage-<gid>`, `updateMagasinEtageStats()`) dans
chacun des 3 groupes magasin de `advGroupTemplate()` (absent du groupe
Réserve) détaille la progression de ce magasin physique. Nécessaire car
`catalogByGroup.magasin` reste un catalogue **unique**, non scindé par
étage (voir « Reconnaissance de code-barre par un second catalogue » plus
haut) — chaque exemplaire y est donc reclassé a posteriori sur deux axes
différents selon qu'on compte le numérateur ou le dénominateur
(`magasinFloorStats(group)`, `group` valant `'magasin-2e'`/`'magasin-5e'`/
`'magasin-6e'`) :

- **Récolé** (numérateur) : d'après la travée réelle du scan
  (`traveeGroupOf()`, préfixe `M2-`/`M5-`/`M6-` du `record.travee` — même
  fonction que celle qui scinde tout le reste des « Statistiques
  avancées » par groupe) — le terrain, exactement ce que le récolement
  vérifie physiquement.
- **Total** (dénominateur) : d'après la cote (`magasinEtageGroupOfDigitRun()`,
  appliqué à `coteDigitRun` — propagé dans `buildCatalogFromItems()` depuis
  `_coteDigitRun` de `data/magasins.json`, mêmes seuils
  `MAGASIN_ETAGE_THRESHOLDS` que `ETAGE_THRESHOLDS` dans `magasins.html`) —
  seule information disponible côté catalogue, qui lui n'a pas de notion
  d'emplacement physique tant qu'un exemplaire n'a pas été scanné au moins
  une fois. Même fonction utilisée par `notScannedList()` pour filtrer par
  étage la liste « jamais scannés » de chaque groupe magasin.

Ces deux axes ne sont volontairement pas garantis cohérents entre eux : un
exemplaire dont la cote indique "2e étage" mais scanné sous une travée
`M5-` compte comme récolé au 5e étage (axe travée) mais comme faisant
partie du total attendu du 2e étage (axe cote) — un léger écart de ce type
peut donc apparaître sans qu'il s'agisse d'une anomalie de classement au
sens de `ADV_CATS.horssection` (qui, elle, porte sur la section Syracuse,
pas sur l'étage). `MAGASIN_ETAGE_THRESHOLDS`/`MAGASIN_ADV_GROUPS`/les
fonctions `magasinEtageGroupOfDigitRun()`/`magasinFloorStats()`/
`updateMagasinEtageStats()`/`catalogGroupOf()` sont déclarées tôt dans le
script, au même endroit et pour la même raison que `ADV_GROUPS`/`ADV_CATS`
ci-dessus (temporal dead zone).

### Rayons en libre accès créés à la volée (2026-10-07)

Le menu « Réserve » de `recolement.html` propose aussi **« Rayons (libre
accès) »**. Contrairement aux travées de la réserve et des magasins (écrites
en dur dans `js/reserve-shared.js`), la géométrie de chaque rayon est saisie
par l'équipe dans la page : bouton « + Nouveau rayon » → nom, nombre de
colonnes (1–26, lettres A–Z), nombre d'étagères de **chaque** colonne (1–30,
avec « Appliquer à toutes les colonnes » et un aperçu). « ✎ Modifier ce
rayon » renomme/redimensionne ; la suppression est refusée tant que le rayon
porte des données (scans, comptages, marquages). Demande explicite : ne plus
avoir à relever les dimensions sur le terrain puis à les faire coder.

- **Stockage** : catégorie `rayons` de `recolement.json`
  (`{id:"RY-…", label, colEtages:[…], ts, deleted?}`), patch `rayon` dans
  `api/recolement.mjs`, aussi accepté par `bulkMerge`, inclus dans l'export
  JSON ; cache local `rp_recolement_rayons`. Le plus récent (`ts`) l'emporte.
  **Une suppression est un enregistrement `deleted:true`, jamais un retrait**
  — sinon un poste hors ligne ou l'import d'une vieille sauvegarde ferait
  revenir le rayon. Aucune nouvelle fonction Vercel (plafond de 12 atteint).
- **Géométrie** : `applyRayonRecords()` (`js/reserve-shared.js`) remplit sur
  place `TRAVEES_RAYONS` et la part « RY- » de `TRAVEES_ALL`/`LOCATIONS_ALL`.
  `defaultMaxEtageOf(def, col)` a gagné un 2ᵉ paramètre facultatif : la
  colonne, pour lire `colEtages`. Dans `recolement.html`, le stepper étage
  d'un rayon est **borné** au nombre d'étagères de la colonne (le bouton
  « dernière étagère » est masqué, il ferait doublon).
- **Catalogue** : `catalogGroup:'magasin'` (`data/magasins.json` couvre toute
  la bibliothèque). Pas d'anomalie de classement (`horsSection`) dans les
  rayons : ils contiennent justement d'autres sections. Groupe de stats
  avancées `rayons` (`traveeGroupOf()` → préfixe `RY-`) ; « Jamais scannés »
  et « Probablement perdus » y restent à 0 (aucun total attendu connu), la
  progression ne compte que les notices récolées. `MAGASIN_ADV_GROUPS` est
  désormais filtré sur l'id `magasin-*`, plus sur `catalogGroup`.
- **Plan** : `reserve.html` dessine un groupe « Rayons (libre accès) »
  (`buildRayons()`) depuis `/api/recolement` ; pas de dédoublonnage par cote
  (`isMagasinTravee()` inclut `RY-`). Le repli `data/recolement.json` ne
  contient pas de rayons. `exemplarisation.html` n'affiche pas « Rayons »
  (définitions non chargées sur cette page).

### Livres sans code-barre

`recolement.html` (2026-08-19) permet aussi de saisir la **cote** d'un
document qui n'a jamais eu de code-barre collé (fréquent dans les magasins
d'étage) — barre `#nobarcode-input` juste sous le scan de code-barre,
disponible pour tous les groupes (réserve et magasins). `handleNoBarcodeCote()`
vérifie la cote (normalisée par `normalizeCote()`, trim + majuscules) contre
`catalogCoteIndexByGroup[group]`, un index inverse cote→code-barre construit
une fois par catalogue (`buildCoteIndex()`, appelé juste après le chargement
de chaque `catalogByGroup`) :

- **Cote trouvée exactement** : le document est récolé comme un scan normal
  — on appelle directement
  `handleScan(codeBarreTrouvé, false, {sansCodeBarre:true})`, qui pose
  `record.sansCodeBarre = true` (toute la mécanique dup/déplacé/cascade
  reliures s'applique normalement).
- **Cote trouvée approximativement** (2026-09-03) : la cote tapée ne
  correspond à rien exactement, mais son **run de chiffres** correspond sans
  ambiguïté à celui d'un exemplaire du catalogue magasins — repli utile
  quand l'utilisateur·rice tape le numéro séquentiel seul ("136854") alors
  que la cote complète porte un suffixe qu'il/elle ne connaît pas par cœur
  (code auteur "136854 PUJ", ou même une classification Dewey secondaire en
  tête "856.7 136854 PUJ"). `extractCoteDigitRun()` (côté client) reproduit
  EXACTEMENT `magasinDigitRun()` de `scripts/build-magasins.mjs` (fusion du
  séparateur de milliers, recherche d'un groupe de 5 ou 6 chiffres) pour que
  le numéro extrait du texte tapé et celui déjà stocké sur chaque entrée du
  catalogue (`coteDigitRun`, uniquement présent côté magasins —
  `data/inventaire.json` n'a pas cet équivalent, donc ce repli ne joue
  jamais côté réserve) soient directement comparables. Recherché dans
  `catalogDigitRunIndexByGroup[group]` (`buildDigitRunIndex()`, construit en
  parallèle de `catalogCoteIndexByGroup` juste après le chargement de chaque
  catalogue) : un run de chiffres qui désigne PLUSIEURS exemplaires (volumes
  d'un même ensemble distingués par un suffixe, ex. "133538-1"/"133538-3")
  est retiré de cet index plutôt que deviné au hasard — dans ce cas, comme
  si aucune correspondance n'existait. Un match approximatif récole comme un
  match exact (`handleScan(...,{sansCodeBarre:true, coteApprox:true})`), en
  ajoutant `coteApprox:true` sur le `record` — volontairement **pas
  "sticky"** comme `horsSection` : si le code-barre physique est scanné
  normalement plus tard, ce nouveau `record` (sans `coteApprox` dans ses
  `opts`) écrase le précédent et fait disparaître le doute, il n'y a pas de
  raison de le conserver indéfiniment une fois confirmé. Badge dédié dans le
  panneau de feedback du scan (`≈ Cote approximative`, à distinguer du badge
  `📎 Sans code-barre` qui, lui, marque tout scan passé par ce flux qu'il
  soit exact ou approximatif).
- **Cote absente** (même approximativement) : pas de scan possible (aucun
  code-barre à associer), juste un enregistrement dans `noBarcodeCotes`
  (catégorie du bundle `recolement.json`, clé = cote normalisée — pas un
  emplacement, contrairement à `nonCat`/`videShelves`/`nonRangeShelves`,
  puisque plusieurs cotes distinctes peuvent coexister sur le même
  emplacement) — pas compté comme récolé, mais depuis le 2026-10-20 (demande
  explicite) **+1 sur l'estimation `nonCatalogues` de l'étagère courante**
  (`adjustNonCatAt()`), donc rouge sur le plan comme un non catalogué. Même
  cote ressaisie au même endroit : pas de double comptage ; à un autre
  endroit : −1 sur l'ancienne étagère. Rien en mode « hors réserve ». Le +1
  n'est posé (et retiré) que pour un record marqué `nonCat:true` — les cotes
  saisies avant n'ont rien ajouté. Ces cotes figurent dans « Scans récents
  ici » (📎) avec un bouton Annuler (`deleteNoBarcodeCote()` : patch
  `noBarcode` à `null` + −1). Saisie accélérée (`submitNoBarcode()`) : champs
  « Tomes de N à M » (enregistre `cote-N` … `cote-M`, 200 au plus, sans repli
  approximatif par numéro, un seul récapitulatif) et bouton « ＋ Suivante »
  (`nextCote()` : +1 sur le dernier groupe de chiffres de la dernière saisie,
  zéros de tête conservés ; après une plage, la cote de base suivante).
  Depuis le même jour, **le compteur manuel « Non catalogués » n'existe
  plus dans `recolement.html`** : cette saisie de cotes le remplace (les
  estimations déjà enregistrées restent dans `nonCatalogues` et sur le
  plan ; `exemplarisation.html` continue de les décrémenter). Les boutons
  Vide / Non rangé / Dernière étagère sont passés sous la mini-carte de la
  travée ; la carte « Cette étagère » ne garde que l'emplacement et la
  saisie des cotes sans code-barre.

`noBarcodeList(group)` (utilisée par `ADV_CATS.nobarcode`, un panneau
ajouté automatiquement à tous les groupes de "Statistiques avancées" via la
même génération de template que les autres, titré **« Mauvais numéro /
code-barre absent »** depuis 2026-09-03 — l'ancien titre "Livres sans
code-barre" ne rendait plus compte du cas de correspondance approximative)
réunit les deux sources : `scans` filtrés par `sansCodeBarre` (cotes
trouvées — exactement ou approximativement (`coteApprox`), comptées comme
récolées) et `noBarcodeCotes` (cotes absentes). La colonne "Statut" du
tableau distingue les trois cas (✓ trouvée / ≈ numéro approximatif / ✗
absente). L'export (`exportField:'cote'`) télécharge des **cotes**, pas des
codes-barres — contrairement aux autres catégories — puisque le but est
justement de savoir sur quels documents recoller un code-barre.

`noBarcodeCotes` suit le même patron que les autres catégories du bundle
`recolement.json` : synchronisé vers R2 via un nouveau patch `noBarcode`
(`api/recolement.mjs`, clé = cote normalisée via `coteKey()`), inclus dans
`emptyState()`, `bulkMerge` et `exportPayload()`/`mergeIncomingData()` côté
client — un ancien export sans ce champ reste importable (`|| []`).

## Sécurité — à savoir avant de toucher à l'espace pro

L'« espace professionnel » n'a **toujours pas de vraie protection serveur
au niveau des pages** — les pages elles-mêmes restent 100 % statiques :

- Le contrôle d'accès des pages protégées n'est qu'un test
  `localStorage.getItem('rp_admin_auth') === '1'` — contournable
  trivialement dans la console du navigateur (`localStorage.setItem(...)`),
  **sans même connaître le mot de passe**. Une personne qui contourne ce
  gate peut donc voir l'UI de `recolement.html`, `reserve.html`, etc.

Depuis 2026-09-09, ce gate est posé sur `localStorage` plutôt que
`sessionStorage` (`rp_admin_auth` et `rp_admin_token`, le second portant le
`btoa(user:pass)` utilisé pour l'en-tête `Authorization: Basic` des `POST`
authentifiés). Raison : `sessionStorage` n'est copié vers un nouvel onglet
que quand le navigateur le crée lui-même en suivant un lien depuis un onglet
déjà connecté — un onglet ouvert indépendamment (URL tapée, onglet dupliqué,
raccourci) démarre avec un `sessionStorage` vide et renvoyait donc vers
`index.html` malgré une connexion déjà active ailleurs. `localStorage` est
partagé par tous les onglets/fenêtres de la même origine et survit à la
fermeture du navigateur — accepté sans réserve puisque ce gate n'a jamais
été une vraie protection (voir plus bas) : le seul changement réel est que
la « déconnexion » (bouton dédié, qui fait toujours `removeItem` sur les
deux clés) redevient le seul moyen d'en sortir, au lieu de la fermeture du
navigateur.

Depuis 2026-07-24, ce qui a changé : les identifiants (`ADMIN_USER` /
`ADMIN_PASS`) **ne sont plus en clair dans le JavaScript** — le formulaire
de connexion de `index.html` les envoie à `/api/login`, qui les compare
côté serveur aux variables d'environnement Vercel (`lib/auth.mjs`,
`credentialsMatch()`). Un « voir le code source » ne révèle donc plus le
mot de passe. Ça ne protège pas davantage l'accès aux *pages* (le gate
`localStorage` reste un simple indicateur, toujours contournable comme
ci-dessus) — seulement le **coût de découverte du mot de passe**, et par
ricochet l'écriture dans l'état partagé R2 : un `POST` vers
`/api/recolement` ou `/api/spolies` exige un en-tête `Authorization: Basic`
vérifié par ce même `credentialsMatch()`, donc contourner le gate client ne
suffit plus à corrompre les données partagées, il faut réellement
connaître le mot de passe. La lecture (`GET` de ces deux endpoints) reste
volontairement publique, au même niveau d'exposition que
`data/recolement.json` aujourd'hui.

Ce qui a été fait dans le cadre du nettoyage (2026-07-23) : ajout du
contrôle `sessionStorage` manquant sur `reserve.html`, `scan-docs.html` et
`generer_manifest.html` (cohérence avec `recolement.html`/
`analyse-cotes.html`), et ajout de `<meta name="robots" content="noindex,
nofollow">` sur toutes les pages de l'espace pro pour éviter leur
indexation.

Ce qui n'a **pas** été corrigé, car c'est une décision produit et non un
simple nettoyage : le gate des *pages* reste côté client (localStorage),
donc ce n'est qu'une barrière anti-curieux pour la navigation, pas une
vraie protection d'accès — même si l'écriture des données partagées est,
elle, réellement protégée depuis l'ajout de `/api/login`. Pour aller plus
loin (protéger aussi l'accès aux pages elles-mêmes), les options réalistes
restent : Vercel Deployment/Password Protection (plan payant), ou un vrai
cookie de session posé par `/api/login` puis vérifié par un middleware/edge
function sur chaque page protégée. Ne pas supposer que l'accès à ces pages
est sécurisé au-delà de ce qui est décrit ici.

## Pièges connus / historique

- Chantier de performance du 2026-09-02 (voir « Format des données et
  performances » en tête de fichier pour le détail) : `data/magasins.json`
  82,9 → 20,8 Mo, `data/cotes-numeriques.json` 11,6 → 4,9 Mo,
  `data/desherbage.json` 6,1 → 4,2 Mo (format colonnaire) ; catalogue
  magasins mis en cache dans IndexedDB ; ETag/304 sur les six endpoints
  d'état partagé ; `images/` 19,5 → 0,6 Mo ; polices en WOFF2 ; rendu
  incrémental du plan de `reserve.html`. **Aucune donnée n'a été
  supprimée ni transformée en perte** — les fichiers de données sont
  réécrits dans un autre rangement, vérifié ligne à ligne par
  `scripts/verify-columnar.mjs`, et l'état partagé R2 (récolement compris)
  n'a pas été touché.
- Images (2026-09-02) : 23 fichiers de `images/` n'étaient référencés nulle
  part (ni par le site, ni par `_archive`) — 10,8 Mo, retirés. Les 11
  restants ont été redimensionnés à leur taille d'affichage réelle :
  `documents.jpg` faisait 4624×2868 pour un bandeau de 220 px
  (`.accordion-hover-bg`), et les vignettes de fonds jusqu'à 2293×2156 pour
  un carré de 90 px (`.fonds-color-icon`). Vérifier la taille CSS d'affichage
  avant d'ajouter une image ; toutes sont récupérables via git.
- `index.html` chargeait PapaParse (45 Ko depuis cdnjs) sans jamais s'en
  servir — `Papa.` n'apparaît que dans `generer_manifest.html` et
  `js/main.js`, qui la chargent chacun de leur côté. Retiré le 2026-09-02,
  avec son `preconnect`.
- `js/geojson/douai-biblioth#U00e8ques.js` a été supprimé (2026-07-23) :
  doublon exact de `js/geojson/douai-bibliothèques.js` avec un nom de
  fichier corrompu (encodage `#U00e8` littéral), jamais référencé.
- `csv/Imprimeries.txt` a été supprimé (2026-07-23) : brouillon antérieur
  de `csv/Imprimeries.csv`, jamais référencé dans le code.
- Dans `js/inventaire.js`, une constante `JSON_PATH` existait mais n'était
  pas utilisée par le `fetch()` réel (qui codait le chemin en dur, avec en
  plus une valeur différente et incorrecte dans la constante). Corrigé
  (2026-07-23) : `JSON_PATH` vaut maintenant `'data/inventaire.json'` et le
  `fetch()` s'en sert.
- `index.html` avait autrefois une section « Collections thématiques »
  (accordéon avec 7 cartes) qui a été retirée ; les pages correspondantes
  sont maintenant dans `_archive/thematiques/`.
- Incident du 2026-07-24 : le jour même du lancement de la synchro R2 de
  `recolement.html` (commit `893ab4a`), la clé R2 `recolement.json` a
  démarré **vide** — aucune étape n'avait jamais réamorcé R2 avec
  l'historique déjà accumulé en local (ni depuis le `localStorage` d'un
  poste existant, ni depuis `data/recolement.json` commité). Un collègue
  ouvrant `recolement.html` sur un nouveau poste a donc reçu cet état
  partagé vide via `GET /api/recolement`, donnant l'impression que « le
  nouveau poste avait écrasé l'ancien récolement » — en réalité rien n'a
  été écrasé (la fusion cliente n'a jamais fait que d'ajouter), c'est l'état
  partagé qui n'avait simplement jamais été peuplé. Réparé en réécrivant la
  clé R2 depuis `data/recolement.json`. Root cause corrigée en ajoutant le
  patch `bulkMerge` (voir « Stockage partagé » ci-dessus) : désormais,
  importer un fichier de sauvegarde dans `recolement.html` pousse aussi ce
  lot vers R2, donc réimporter une sauvegarde à jour réamorce l'état
  partagé pour tout le monde.
- Corrigé (2026-08-11) dans `reserve.html` : les étages s'affichaient dans
  l'ordre décroissant (étage 1 en bas) dans le plan miniature et le
  panneau de détail — inversé pour que l'étage 1 soit en haut. Corrigé
  aussi un bug plus sérieux dans `colsOf()`/`maxEtageOf()`/`allEtagesOf()` :
  ces fonctions ne montraient que les colonnes/étages présents dans les
  données dès qu'*une seule* donnée existait pour la travée, au lieu de
  toujours partir de l'ensemble par défaut (`nbCols`/`maxEt`) complété par
  les données réelles — conséquence concrète : dès qu'une colonne recevait
  un scan catalogué, les autres colonnes de la même travée n'ayant que des
  non-catalogués/vide/non rangé (ou rien) disparaissaient purement et
  simplement du plan plutôt que de s'afficher en placeholder « non
  inventorié ». Les trois fonctions font maintenant l'union du défaut et
  des données réelles. À cette occasion, ajout de la catégorie
  `lastShelves` (voir plus haut) pour le cas inverse : marquer qu'une
  colonne s'arrête réellement avant le `maxEt` par défaut de sa travée.
- Corrigé (2026-09-02) : `recolement.html` était **entièrement inerte**
  depuis le commit `a81fd2c` — mini-plan de travée jamais construit (panneau
  vide, titre « — »), et plus aucun écouteur branché (scan, boutons
  vide/non rangé, imports/exports, listes avancées). Symptôme visible côté
  équipe : « la minimap est cassée ». Cause : le debounce
  `let advListsCountTimer` introduit avec `scheduleAdvListsCount()` avait été
  déclaré au milieu du script, alors qu'`updateStats()` — qui l'appelle —
  tourne pendant l'initialisation synchrone de la page (`refreshLoc()`, fin
  de la section « EMPLACEMENT »). `ReferenceError: Cannot access
  'advListsCountTimer' before initialization` (temporal dead zone) levée
  depuis l'IIFE `async` qui enveloppe tout le script, donc silencieuse : une
  simple *unhandled rejection* en console, aucun message d'erreur visible, et
  tout ce qui suit la ligne `refreshLoc()` jamais exécuté. Exactement le
  piège déjà documenté pour `ADV_GROUPS`/`ADV_CATS` (voir « Piège rencontré
  en construisant cette section », plus haut) : `advListsCountTimer` a été
  déplacé dans le même bloc de déclarations précoces. **Toute nouvelle
  `const`/`let` de ce script lue par `updateStats()` (ou par n'importe quelle
  fonction appelée pendant l'init synchrone) doit être déclarée là-haut, pas
  près du code qui l'utilise.** Les `function` restent libres (hoisting).
- Corrigé (2026-08-27) : le compteur « catalogué » d'un emplacement de
  magasin (`reserve.html`, et le mini-plan de `recolement.html`) pouvait
  être très sous-évalué par rapport au nombre réel de scans reconnus — ex.
  34 exemplaires scannés sur une étagère du 6e étage affichés comme
  seulement 2 « catalogué(s) ». Cause : `parseRecolement()`/
  `buildLocalSlotState()` dédoublonnaient le compteur par **cote** (pour
  qu'un même exemplaire rescanné ne gonfle jamais le compteur), une
  hypothèse valide en réserve et au 2e/5e étage (cote = numéro séquentiel
  unique par exemplaire) mais fausse au 6e étage, où la cote est littéraire
  (ex. « R BEN ») et désigne une **catégorie de rayon**, pas un livre : des
  dizaines de titres différents y partagent légitimement la même cote — le
  dédoublonnage les écrasait donc en une seule entrée comptée. Corrigé en
  réservant ce dédoublonnage par cote à la réserve
  (`isMagasinTravee()` dans `reserve.html`, `traveeGroupOf(tid)!=='reserve'`
  dans `recolement.html`) : pour un magasin, chaque code-barre compte
  individuellement (déjà garanti unique par l'état R2, keyé par
  code-barre), sans déduplication supplémentaire.
- Incident du 2026-08-27 : le build `npm run build:magasins` du commit
  `51f36be` a committé un `data/magasins.json` amputé de 61 953
  exemplaires de magasin (`kept` passé de 63 505 à 1 552 ; `totalItems`,
  qui compte tous les `<item>` de `xml/bib.xml` avant même le filtre
  bibliothèque, de 199 688 à 54 743) — toutes les statistiques dérivées
  (magasins.html, recolement.html, admin.html) faussées en conséquence.
  Cause : `data/xml/bib.xml` en local avait été tronqué à 476 987 392
  octets (au lieu des 773 723 195 octets réels de l'objet R2, vérifié via
  `r2List`) — coupé en plein milieu d'un `<item>`, sans `</items>` final.
  `r2Get()` (`lib/r2.mjs`) avait résolu la promesse normalement (`res.on
  ('end')` déclenché) malgré la coupure, sans jamais lever d'erreur — et
  `syncXmlFromR2()` dans `build-magasins.mjs`/`build-cotes-numeriques.mjs`
  ne retélécharge de toute façon `xml/bib.xml` que si le fichier local est
  *absent* (`existsSync`), donc une fois ce fichier tronqué écrit sur
  disque, tout rebuild suivant le réutilisait tel quel sans jamais
  retenter le téléchargement. `data/cotes-numeriques.json`, généré depuis
  le même `bib.xml` mais *avant* que le fichier local ne soit tronqué,
  n'a pas été affecté (vérifié : contenu identique avant/après ce
  correctif). Réparé en retéléchargeant `xml/bib.xml` en entier
  (`SYRACUSE_FORCE=1 npm run build:magasins`, 773,7 Mo, correspond
  exactement à la taille R2) et en recommitant `data/magasins.json`.
  Root cause corrigée dans `r2Get()` : compare désormais la taille reçue
  au header `Content-Length` de la réponse et lève une erreur explicite en
  cas d'écart, pour qu'un futur téléchargement tronqué fasse échouer le
  build au lieu de produire silencieusement des données incomplètes.
