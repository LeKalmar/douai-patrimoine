// ══════════════════════════════════════════
//  Configuration
// ══════════════════════════════════════════
const JSON_PATH = 'data/inventaire.json';
const PAGE_SIZE = 10;

// Calendrier de la presse numérisée (voir buildPresseCalendar() plus bas).
const MOIS_LONGS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin',
  'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const MOIS_COURTS = ['Janv.', 'Fév.', 'Mars', 'Avr.', 'Mai', 'Juin',
  'Juil.', 'Août', 'Sept.', 'Oct.', 'Nov.', 'Déc.'];

// Clé de la colonne "sous-fonds" dans le CSV. La seule valeur qui l'alimente
// aujourd'hui est le sous-fonds « ⚡ Exemplarisation rapide (à cataloguer) »
// posé par js/exemplaires-manuels-shared.js — désactivé (null) pour que
// l'inventaire public ne fasse plus apparaître ce regroupement/badge interne
// (demande explicite 2026-09-11) : les exemplaires créés via
// exemplarisation.html restent cherchables/affichés, juste sans étiquette
// distincte. Remettre 'Sous-fonds' ici si une vraie colonne de ce nom
// apparaît un jour dans l'export Syracuse.
const SOUS_FONDS_KEY = null;

// Couleurs par fonds [couleur haut-gauche, couleur bas-droite]
const FONDS_COLORS = {
  'Manuscrits':                   ['#c0622e', '#8b3a1e'],
  'Douaisien':                    ['#3a7ca5', '#1a4a70'],
  'Imprimés':                     ['#2d5a4a', '#4a8a6a'],
  'Imprimés Douaisiens':          ['#4a7a3a', '#2a5a1a'],
  'Incunables':                   ['#8b3a1e', '#c0622e'],
  'Hospice':                      ['#7a4a8b', '#4a2a6a'],
  'Marceline Desbordes-Valmore':  ['#b94a48', '#7a1a1a'],
  'Situationniste':               ['#b07a20', '#7a4a00'],
  'Littérature':                  ['#1a6a7a', '#0a4a5a'],
  "Livres d'Artiste":             ['#6a3a8b', '#9a5ab0'],
  'Mines':                        ['#5a5a5a', '#8a8a8a'],
  'Réserve Douaisienne':          ['#7a3030', '#a05050'],
  'Protestantisme':               ['#4a6a3a', '#2a4a1a'],
};
const FONDS_COLORS_DEFAULT = ['#b07a20', '#7a4a00'];
const FONDS_IMAGES = {
  'Douaisien':                   'images/beffroi.jpg',
  'Marceline Desbordes-Valmore': 'images/marceline.jpg',
  'Mines':                       'images/mines.jpg',
  'Hospice':                     'images/hospice.jpg',
  'Protestantisme':              'images/protestantisme.jpg',
  'Manuscrits':                  'images/manuscrits.jpg',
  'Littérature':                 'images/litterature.jpg',
  'Robaut':                      'images/robaut.jpg',
  "Livres d'Artiste":            "images/livre-d-artiste.jpg",
  'Cartes géographiques':        'images/cartographie.jpg',
  'Périodiques':                 'images/periodiques.jpg',
};

// Descriptions et métadonnées des fonds
const FONDS_INFO = {
  'Douaisien': "Ensemble de publications liées à Douai par leur auteur ou leur sujet.",
  'Imprimés': "Collection générale d'imprimés anciens couvrant du XVI\u1d49 au XX\u1d49 siècle, réunissant des ouvrages divers tant par leur provenance que leur sujet.",
  'Imprimés Douaisiens': "Corpus spécifique des imprimés sortis des presses douaisiennes, témoignant de l'activité typographique locale depuis le XVI\u1d49 siècle.",
  'Incunables': "Livres imprimés avant 1501, représentant les premiers témoins de l'imprimerie en Europe. La collection douaisienne est l'une des plus importantes du nord de la France.",
  'Hospice': "Archives et documents provenant de l'Hospice général de Douai.",
  'Marceline Desbordes-Valmore': "Fonds dédié à la poétesse douaisienne Marceline Desbordes-Valmore (1786–1859).",
  'Situationniste': "Collection unique rassemblant publications, tracts et documents de l'Internationale situationniste et des mouvements artistiques avant-gardistes des années 1950–1970.",
  'Littérature': "Fonds littéraire réunissant éditions rares, livres de bibliophilie et œuvres d'auteurs du nord de la France, du XVII\u1d49 au XX\u1d49 siècle.",
  "Livres d'Artiste": "Ensemble exceptionnel de livres d'artistes contemporains alliant création plastique et littéraire, souvent en édition unique ou tirée à très peu d'exemplaires.",
  'Mines': "Documents relatifs à l'Histoire de la mine dans les autres bassins miniers du monde.",
  'Réserve Douaisienne': "",
  'Robaut':"Fonds iconographique comprenant de nombreuses réalisations des ateliers Robaut au XIXe siècle",
  'Objets': "Divers objets versés à la bibliothèque municipale de Douai.",
  'Manuscrits': "Plus de 2 500 manuscrits, du IX\u1d49 au XIX\u1d49 siècle, dont un grand nombre est enluminé. Provenant principalement des confiscations des collections des abbayes d'Anchin et de Marchiennes lors de la Révolution." 
};

// Détermination du fonds d'un document à partir du préfixe de sa cote (930$g),
// plutôt que du champ 930$e (peu renseigné). Les préfixes les plus spécifiques
// sont testés avant les préfixes courts qu'ils contiennent (ex. "LIVA" avant "L").
const FONDS_PREFIXES = [
  { prefix: 'RD',     fonds: 'Réserve Douaisienne' },
  { prefix: 'ROBAUT', fonds: 'Robaut' },
  { prefix: 'LIVA',   fonds: "Livres d'Artiste" },
  { prefix: 'MIN',    fonds: 'Mines' },
  { prefix: 'D',      fonds: 'Douaisien' },
  { prefix: 'I',      fonds: 'Imprimés' },
  { prefix: 'L',      fonds: 'Littérature' },
  { prefix: 'P',      fonds: 'Protestantisme' },
];

function getFondsFromCote(record) {
  const cote = (record['930$g'] || '').split(',')[0].trim().toUpperCase();
  if (!cote) return '(Sans fonds)';
  const match = FONDS_PREFIXES.find(({ prefix }) => cote.startsWith(prefix));
  return match ? match.fonds : '(Sans fonds)';
}

// Colonnes à afficher
const COLS = [
  { key: '_thumb',  label: '',        cls: 'td-thumb col-thumb',     width: '10%', noSort: true },
  { key: '200$a',   label: 'Titre',   cls: 'td-titre col-titre',     width: '33%' },
  { key: '700$a',   label: 'Auteur',  cls: 'td-auteur col-auteur',   width: '18%' },  
  { key: '210$d',   label: 'Année',   cls: 'td-annee col-annee',     width: '7%'  },
  { key: '930$g',   label: 'Cote',    cls: 'td-cote col-cote',       width: '12%' },
  { key: '200$b',   label: 'Type',    cls: 'td-type col-type',       width: '5%'  },
];

// Icônes SVG par type de document (200$b)
const TYPE_ICONS = {
  'MANU': {
    label: 'Manuscrit',
    color: '#8b3a1e',
    svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
      <path d="M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>
      <path d="m15 5 4 4"/>
    </svg>`
  },
  'IMP': {
    label: 'Texte Imprimé',
    color: '#2d5a4a',
    svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/>
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>
      <line x1="9" y1="7" x2="15" y2="7"/>
      <line x1="9" y1="11" x2="15" y2="11"/>
    </svg>`
  },
  'Document Cartographique': {
    label: 'Document Cartographique',
    color: '#3a7ca5',
    svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
      <polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21"/>
      <line x1="9" y1="3" x2="9" y2="18"/>
      <line x1="15" y1="6" x2="15" y2="21"/>
    </svg>`
  },
  'ICO': {
    label: 'Iconographie',
    color: '#7a4a8b',
    svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
      <rect x="3" y="3" width="18" height="18" rx="2"/>
      <circle cx="8.5" cy="8.5" r="1.5"/>
      <polyline points="21 15 16 10 5 21"/>
    </svg>`
  },
  'Photographie': {
    label: 'Photographie',
    color: '#4a6a8a',
    svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
      <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/>
      <circle cx="12" cy="13" r="4"/>
    </svg>`
  },
  'NUMI': {
    label: 'Numismatique',
    color: '#b07a20',
    svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
      <circle cx="12" cy="12" r="9"/>
      <circle cx="12" cy="12" r="5" stroke-dasharray="2 2"/>
      <line x1="12" y1="8" x2="12" y2="10"/>
      <line x1="12" y1="14" x2="12" y2="16"/>
    </svg>`
  },
  "LIVA": {
    label: "Livre d'Artiste",
    color: '#6a3a8b',
    svg: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6">
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/>
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>
      <path d="M9.5 10.5 Q11 8 12.5 10.5 Q14 13 15.5 10.5" stroke-linecap="round"/>
    </svg>`
  },
};

// Colonnes de détail supplémentaires
const DETAIL_COLS = [
  { key: '215$a',                     label: 'Pagination' },
  { key: '215$b',                     label: 'Volumes' },
  { key: '215$d',                     label: 'Dimensions' },
  // Champ dérivé (pas une clé MARC brute) : traduction du/des code(s) langue
  // UNIMARC 101$a ("fre" → "Français"…) faite au build, voir
  // scripts/lib/langue-labels.mjs (LANGUE_LABELS/langueLabelOf) — le code
  // brut 101$a reste disponible sur `rec` mais n'est plus affiché tel quel.
  { key: '_langue',                   label: 'Langue' },
  { key: '610$a',                     label: 'Sujets' },
  { key: '300$a',                     label: 'Note générale' },
  // Champs dérivés propres au fonds Périodiques (voir
  // scripts/lib/fonds-periodiques-record.mjs) — absents (donc ignorés, voir
  // le filtre `if (!val.trim()) return` plus bas) sur tous les autres fonds.
  { key: '_frequence',                label: 'Périodicité' },
  { key: '_parution',                 label: 'Dates de parution' },
  { key: '_villeLabel',               label: 'Ville de publication' },
  { key: '_imprimeurLabel',           label: 'Imprimeur' },
];

// ══════════════════════════════════════════
//  État de l'application
// ══════════════════════════════════════════
let allRecords = [];
let filteredRecords = [];

// Par fonds : page courante et ordre de tri
const fondsState = {};
const sousFondsState = {};

// Onglet actif : 'fonds' | 'themes'
let activeTab = 'fonds';

// État des blocs thématiques (même structure que fondsState)
const themeState = {};
const sousThemeState = {};

// ══════════════════════════════════════════
//  Chargement du JSON
// ══════════════════════════════════════════
function loadCSV() {                       // gardez le nom, ça évite de toucher au reste
  Promise.all([
    fetch(JSON_PATH).then(r => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    }),
    // Exemplaires créés via exemplarisation.html (état partagé R2) : fusionnés
    // ici pour apparaître dans la recherche au même titre qu'une notice
    // Syracuse — voir js/exemplaires-manuels-shared.js. Échoue silencieusement
    // (tableau vide) si l'API est indisponible, pour ne jamais bloquer le
    // reste du catalogue.
    typeof fetchExemplairesManuelsAsCatalogRows === 'function'
      ? fetchExemplairesManuelsAsCatalogRows()
      : Promise.resolve([]),
  ])
    .then(([data, manuels]) => {
      allRecords = data.concat(manuels);
      init();
    })
    .catch(err => {
      document.getElementById('loader').innerHTML =
        `<p style="color:var(--red)">Erreur de chargement : ${err.message}</p>`;
    });
}

// ══════════════════════════════════════════
//  Initialisation
// ══════════════════════════════════════════
function openFondsFromURL() {
  const params = new URLSearchParams(window.location.search);
  const target = params.get('fonds');
  if (!target) return;

  // Attendre que renderFondsList ait construit les blocs
  requestAnimationFrame(() => {
    const block = document.querySelector(`.fonds-block[data-fonds="${CSS.escape(target)}"]`);
    if (!block) return;

    // Ouvrir le fonds si pas déjà ouvert
    if (!fondsState[target]) {
      fondsState[target] = { page: 1, sortCol: null, sortDir: 'asc', open: false };
    }
    if (!fondsState[target].open) {
      toggleFonds(target);
    }

    // Centrer après un court délai (le temps que le DOM se construise)
    setTimeout(() => {
      block.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 150);
  });
}

function init() {
  // Remplir les filtres
  const allTypes = [...new Set(allRecords.map(r => r['Type de document'] || '').filter(Boolean))].sort();

  const selType = document.getElementById('filter-type');
  allTypes.forEach(t => {
    const o = document.createElement('option');
    o.value = t; o.textContent = t;
    selType.appendChild(o);
  });

  // ── Injecter la barre d'onglets au-dessus de #fonds-list
  const fondsList = document.getElementById('fonds-list');
  const tabBar = document.createElement('div');
  tabBar.className = 'inv-tabs';
  tabBar.setAttribute('role', 'tablist');
  tabBar.innerHTML = `
    <button class="inv-tab inv-tab--active" role="tab" aria-selected="true" data-tab="fonds"
            id="tab-fonds" aria-controls="fonds-list">
      Par fonds
    </button>
    <button class="inv-tab" role="tab" aria-selected="false" data-tab="themes"
            id="tab-themes" aria-controls="fonds-list">
      Par thème
    </button>`;
  fondsList.parentNode.insertBefore(tabBar, fondsList);

  tabBar.querySelectorAll('.inv-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab;
      tabBar.querySelectorAll('.inv-tab').forEach(b => {
        b.classList.toggle('inv-tab--active', b === btn);
        b.setAttribute('aria-selected', b === btn ? 'true' : 'false');
      });
      applyFilters();
    });
  });

  // Événements filtres
  document.getElementById('search-global').addEventListener('input', debounce(applyFilters, 200));
  document.getElementById('filter-date-start').addEventListener('input', debounce(applyFilters, 200));
  document.getElementById('filter-date-end').addEventListener('input', debounce(applyFilters, 200));
  selType.addEventListener('change', applyFilters);

  applyFilters();
  document.getElementById('loader').style.display = 'none';
  document.getElementById('fonds-list').style.display = 'flex';
  openFondsFromURL();
}
// ══════════════════════════════════════════
//  Gestion des dates anciennes et intervalles
// ══════════════════════════════════════════

function parsePublicationDate(dateStr) {
  if (!dateStr) return null;

  const str = String(dateStr).trim();

  // Cas champ répété : « 64410§1989 » (cote D10809, fonds Douaisien) — le
  // « § » est déjà la convention du projet pour joindre des occurrences
  // répétées d'un même sous-champ MARC (700$a, 930$e_11…), utilisée ici
  // aussi sur 210$d : un premier segment parfois inexploitable (garbage
  // numérique, notation ancienne, note de pagination — cf. « 1986§non
  // paginé », « M. DCC. XXXVIII§1738 ») suivi du millésime retenu par le
  // catalogueur. On préfère donc le dernier segment s'il donne une date
  // exploitable, avec repli sur le premier sinon (cas où c'est l'inverse,
  // ex. « 1998§26 cm » : le premier segment est le millésime, le second une
  // note de format).
  if (str.indexOf('§') !== -1) {
    const parts = str.split('§');
    const last = parsePublicationDatePart(parts[parts.length - 1].trim());
    if (last) return last;
    return parsePublicationDatePart(parts[0].trim());
  }

  return parsePublicationDatePart(str);
}

function parsePublicationDatePart(str) {
  // Cas : [17xx] → XVIIIe siècle → 1701–1800
  const centuryMatch = str.match(/^\[(\d{2})xx\]$/i);
  if (centuryMatch) {
    const century = parseInt(centuryMatch[1], 10);
    return {
      start: century * 100 + 1,
      end: century * 100 + 100
    };
  }

  // Cas : [154x] → 1540–1549
  const decadeMatch = str.match(/^\[(\d{3})x\]$/i);
  if (decadeMatch) {
    const decade = parseInt(decadeMatch[1], 10) * 10;
    return {
      start: decade,
      end: decade + 9
    };
  }

  // Cas archaïque : « l'an 1000 800 50 (Valenciennes, impr. de A. Prignet,
  // 1850) » — un seul exemplaire du fonds Imprimés (cote I-19-1850-1-3,
  // confirmée par ce même millésime dans la cote), millésime décomposé en
  // unités sur la page de titre (1000+800+50=1850) façon almanach des
  // Rosati, le vrai millésime réapparaissant entre parenthèses à la fin.
  // Sans ce cas, le premier groupe de 4 chiffres (« 1000 ») serait pris à
  // tort pour l'année, antérieur de 4 siècles aux premiers incunables.
  const archaicMatch = str.match(/^l['’]an\s+[\d\s]+\(.*?(\d{4})/i);
  if (archaicMatch) {
    const year = parseInt(archaicMatch[1], 10);
    return { start: year, end: year };
  }

  // Cas calendrier hégirien : « l'an de l'Hégyre 1170 [1756] » — un seul
  // exemplaire (ouvrage du monde musulman) porte son millésime dans le
  // calendrier hégirien, non comparable à une année grégorienne (l'hégire
  // ne s'incrémente pas de 1 par an solaire), suivi de sa conversion
  // grégorienne entre crochets. Sans ce cas, le millésime hégirien
  // (« 1170 ») serait pris à tort pour l'année, alors que la conversion
  // donnée par le catalogueur (1756) est juste devant, entre crochets.
  const hijriMatch = str.match(/l['’]an\s+de\s+l['’]h[ée]g[iy]re\s+\d+\s*\[(\d{4})\]/i);
  if (hijriMatch) {
    const year = parseInt(hijriMatch[1], 10);
    return { start: year, end: year };
  }

  // Cas : année précise
  const yearMatch = str.match(/(\d{4})/);
  if (yearMatch) {
    const year = parseInt(yearMatch[1], 10);
    return {
      start: year,
      end: year
    };
  }

  return null;
}

// [NN]xx] → siècle en chiffres romains (« [18xx] » → « XIXe siècle »,
// même lecture que le commentaire ci-dessus dans parsePublicationDate :
// NN=18 désigne le 19e siècle). Les autres formats (décennie, année
// précise, texte libre) sont affichés tels quels — seule la notation par
// siècle bénéficie d'une conversion, demande explicite de l'équipe.
const ROMAN_NUMERALS = [
  [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'],
  [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'],
  [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']
];
function toRomanNumeral(num) {
  let result = '';
  for (const [value, symbol] of ROMAN_NUMERALS) {
    while (num >= value) {
      result += symbol;
      num -= value;
    }
  }
  return result;
}

function formatPublicationDate(dateStr) {
  const str = String(dateStr || '').trim();
  if (!str) return str;
  const centuryMatch = str.match(/^\[(\d{2})xx\]$/i);
  if (centuryMatch) {
    const siecle = parseInt(centuryMatch[1], 10) + 1;
    return toRomanNumeral(siecle) + 'e siècle';
  }
  return str;
}

function dateMatchesFilter(recordDate, filterStart, filterEnd) {
  // Aucun filtre
  if (!filterStart && !filterEnd) return true;

  const parsed = parsePublicationDate(recordDate);
  if (!parsed) return false;

  const docStart = parsed.start;
  const docEnd = parsed.end;

  const searchStart = filterStart || 0;
  const searchEnd = filterEnd || 9999;

  // Vérifie si les périodes se chevauchent
  return docEnd >= searchStart && docStart <= searchEnd;
}
// ══════════════════════════════════════════
//  Filtrage global
// ══════════════════════════════════════════
function applyFilters() {
  const q = document.getElementById('search-global').value.trim().toLowerCase();

  const dateStart = parseInt(document.getElementById('filter-date-start').value, 10) || null;
  const dateEnd = parseInt(document.getElementById('filter-date-end').value, 10) || null;

  const type = document.getElementById('filter-type').value;

  filteredRecords = allRecords.filter(r => {

    // Filtre type
    if (type && r['Type de document'] !== type) {
      return false;
    }

    // Filtre date
    if (!dateMatchesFilter(r['210$d'], dateStart, dateEnd)) {
      return false;
    }

    // Recherche texte
    if (q) {
      const hay = [
        r['200$a'],
        r['700$a'],
        r['701$a'],
        r['930$g'],
        r['610$a']
      ].join(' ').toLowerCase();

      if (!hay.includes(q)) {
        return false;
      }
    }

    return true;
  });

  document.getElementById('result-count').innerHTML =
    `<strong>${filteredRecords.length.toLocaleString('fr-FR')}</strong> document${filteredRecords.length > 1 ? 's' : ''}`;

  if (activeTab === 'themes') {
    renderThemesList();
  } else {
    renderFondsList();
  }
}

// ══════════════════════════════════════════
//  Rendu de la liste des fonds
// ══════════════════════════════════════════
function renderFondsList() {
  const container = document.getElementById('fonds-list');
  container.innerHTML = '';

  // Grouper par fonds
  const groups = {};
  filteredRecords.forEach(r => {
    const f = getFondsFromCote(r);
    if (!groups[f]) groups[f] = [];
    groups[f].push(r);
  });

  if (Object.keys(groups).length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M21 21l-4.35-4.35M11 5a6 6 0 100 12 6 6 0 000-12z"/>
        </svg>
        Aucun document ne correspond à votre recherche.
      </div>`;
    return;
  }

  // Trier les fonds alphabétiquement
  const sortedFonds = Object.keys(groups).sort();

  sortedFonds.forEach(fondsName => {
    const records = groups[fondsName];
    if (!fondsState[fondsName]) {
      fondsState[fondsName] = { page: 1, sortCol: null, sortDir: 'asc', open: false };
    }
    container.appendChild(buildFondsBlock(fondsName, records));
  });
}

// ══════════════════════════════════════════
//  Rendu de la liste par thème (930$e_11)
// ══════════════════════════════════════════
function renderThemesList() {
  const container = document.getElementById('fonds-list');
  container.innerHTML = '';

  // Grouper par thème (colonne 930$e_11)
  const groups = {};
  filteredRecords.forEach(r => {
    const raw = r['930$e_11'] || '';
    // La valeur peut contenir plusieurs thèmes séparés par § ou ,
    const themes = raw.split(/[§,]/).map(t => t.trim()).filter(Boolean);
    const keys = themes.length ? themes : ['(Sans thème)'];
    keys.forEach(t => {
      if (!groups[t]) groups[t] = [];
      groups[t].push(r);
    });
  });

  if (Object.keys(groups).length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M21 21l-4.35-4.35M11 5a6 6 0 100 12 6 6 0 000-12z"/>
        </svg>
        Aucun document ne correspond à votre recherche.
      </div>`;
    return;
  }

  // Trier les thèmes : "(Sans thème)" en dernier, reste alphabétique
  const sortedThemes = Object.keys(groups).sort((a, b) => {
    if (a === '(Sans thème)') return 1;
    if (b === '(Sans thème)') return -1;
    return a.localeCompare(b, 'fr');
  });

  sortedThemes.forEach(themeName => {
    const records = groups[themeName];
    if (!themeState[themeName]) {
      themeState[themeName] = { page: 1, sortCol: null, sortDir: 'asc', open: false };
    }
    container.appendChild(buildThemeBlock(themeName, records));
  });
}

// ══════════════════════════════════════════
//  Construction d'un bloc thème
// ══════════════════════════════════════════
function buildThemeBlock(themeName, records) {
  const state = themeState[themeName];

  // Dates extrêmes
  const years = records
    .map(r => parseInt(r['210$d'] || ''))
    .filter(y => y > 0 && y < 2100);
  const dateMin = years.length ? Math.min(...years) : null;
  const dateMax = years.length ? Math.max(...years) : null;
  const dateStr = dateMin
    ? (dateMin === dateMax ? `${dateMin}` : `${dateMin} – ${dateMax}`)
    : 'Non renseignées';

  const block = document.createElement('div');
  block.className = 'fonds-block theme-block' + (state.open ? ' open' : '');
  block.dataset.theme = themeName;

  // Icône neutre avec initiale
  const initial = themeName.replace(/^\(/, '').charAt(0).toUpperCase();
  const iconSVG = `<span class="fonds-color-icon theme-icon">
    <span class="theme-icon-letter">${esc(initial)}</span>
  </span>`;

  const header = document.createElement('button');
  header.className = 'fonds-header';
  header.setAttribute('aria-expanded', state.open);
  header.innerHTML = `
    ${iconSVG}
    <div class="fonds-header-text">
      <div class="fonds-header-top">
        <span class="fonds-name">${esc(themeName)}</span>
        <span class="fonds-badge">${records.length.toLocaleString('fr-FR')} doc${records.length > 1 ? 's' : ''}</span>
      </div>
      <div class="fonds-header-meta">
        <span class="fonds-meta-dates">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="13" height="13" style="vertical-align:-2px;margin-right:4px;"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>${dateStr}
        </span>
      </div>
    </div>
    <svg class="fonds-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M6 9l6 6 6-6"/>
    </svg>`;
  header.addEventListener('click', () => toggleTheme(themeName));
  block.appendChild(header);

  const body = document.createElement('div');
  body.className = 'fonds-body';
  body.id = `body-theme-${slugify(themeName)}`;
  block.appendChild(body);

  if (state.open) renderTable(body, records, 'theme||' + themeName, state);

  return block;
}

function toggleTheme(themeName) {
  const state = themeState[themeName];
  state.open = !state.open;

  const block = document.querySelector(`.theme-block[data-theme="${CSS.escape(themeName)}"]`);
  if (!block) return;

  block.classList.toggle('open', state.open);
  block.querySelector('.fonds-header').setAttribute('aria-expanded', state.open);

  if (state.open) {
    const raw_records = filteredRecords.filter(r => {
      const raw = r['930$e_11'] || '';
      const themes = raw.split(/[§,]/).map(t => t.trim()).filter(Boolean);
      return themes.length ? themes.includes(themeName) : themeName === '(Sans thème)';
    });
    const body = block.querySelector('.fonds-body');
    renderTable(body, raw_records, 'theme||' + themeName, state);
  }
}

// ══════════════════════════════════════════
//  Construction d'un bloc fonds
// ══════════════════════════════════════════
function buildFondsBlock(fondsName, records) {
  const state = fondsState[fondsName];
  const colors = FONDS_COLORS[fondsName] || FONDS_COLORS_DEFAULT;
  const c1 = colors[0], c2 = colors[1];

  // Dates extrêmes calculées depuis les données
  const years = records
    .map(r => parseInt(r['210$d'] || ''))
    .filter(y => y > 0 && y < 2100);
  const dateMin = years.length ? Math.min(...years) : null;
  const dateMax = years.length ? Math.max(...years) : null;
  const dateStr = dateMin
    ? (dateMin === dateMax ? `${dateMin}` : `${dateMin} – ${dateMax}`)
    : 'Non renseignées';

  const block = document.createElement('div');
  block.className = 'fonds-block' + (state.open ? ' open' : '');
  block.dataset.fonds = fondsName;

  const img = FONDS_IMAGES[fondsName];
  const iconSVG = `<span class="fonds-color-icon">
    ${img
      ? `<img src="${img}" alt="${fondsName}" width="90" height="90" loading="lazy" decoding="async" style="width:100%;height:100%;object-fit:cover;">`
      : `<svg viewBox="0 0 28 28"><polygon points="0,0 28,0 28,28" fill="${c2}"/><polygon points="0,0 0,28 28,28" fill="${c1}"/></svg>`
    }
  </span>`;

  // ── En-tête cliquable
  const desc = FONDS_INFO[fondsName] || '';
  const header = document.createElement('button');
  header.className = 'fonds-header';
  header.setAttribute('aria-expanded', state.open);
  header.innerHTML = `
    ${iconSVG}
    <div class="fonds-header-text">
      <div class="fonds-header-top">
        <span class="fonds-name">${fondsName}</span>
        <span class="fonds-badge">${records.length.toLocaleString('fr-FR')} doc${records.length > 1 ? 's' : ''}</span>
      </div>
      ${desc ? `<p class="fonds-header-desc">${esc(desc)}</p>` : ''}
      <div class="fonds-header-meta">
        <span class="fonds-meta-dates">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="13" height="13" style="vertical-align:-2px;margin-right:4px;"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>${dateStr}
        </span>
      </div>
    </div>
    <svg class="fonds-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M6 9l6 6 6-6"/>
    </svg>`;
  header.addEventListener('click', (e) => {
    if (e.target.closest('.fonds-info-btn')) return;
    toggleFonds(fondsName);
  });
  block.appendChild(header);

  // ── Corps (table + pagination)
  const body = document.createElement('div');
  body.className = 'fonds-body';
  body.id = `body-${slugify(fondsName)}`;
  block.appendChild(body);

  if (state.open) renderFondsBody(body, records, fondsName, state);

  return block;
}

function toggleFonds(fondsName) {
  const state = fondsState[fondsName];
  state.open = !state.open;

  const block = document.querySelector(`.fonds-block[data-fonds="${CSS.escape(fondsName)}"]`);
  if (!block) return;

  block.classList.toggle('open', state.open);
  block.querySelector('.fonds-header').setAttribute('aria-expanded', state.open);

  if (state.open) {
    const records = filteredRecords.filter(r => getFondsFromCote(r) === fondsName);
    const body = block.querySelector('.fonds-body');
    renderFondsBody(body, records, fondsName, state);
  }
}

// ══════════════════════════════════════════
//  Corps du fonds : table paginée
// ══════════════════════════════════════════
function renderFondsBody(body, records, fondsName, state) {
  body.innerHTML = '';

  const sousFondsValues = SOUS_FONDS_KEY
    ? [...new Set(records.map(r => (r[SOUS_FONDS_KEY] || '').trim()).filter(Boolean))].sort()
    : [];

  if (sousFondsValues.length > 0) {
    const groups = {};
    sousFondsValues.forEach(sf => groups[sf] = []);
    groups['Autres'] = [];
    records.forEach(r => {
      const sf = (r[SOUS_FONDS_KEY] || '').trim();
      if (sf) groups[sf].push(r);
      else groups['Autres'].push(r);
    });
    if (groups['Autres'].length === 0) delete groups['Autres'];

    const sfList = document.createElement('div');
    sfList.className = 'sous-fonds-list';
    Object.entries(groups).forEach(([sfName, sfRecords]) => {
      const sfKey = fondsName + '||' + sfName;
      if (!sousFondsState[sfKey]) {
        sousFondsState[sfKey] = { page: 1, sortCol: null, sortDir: 'asc', open: false };
      }
      sfList.appendChild(buildSousFondsBlock(sfName, sfRecords, fondsName, sfKey));
    });
    body.appendChild(sfList);
  } else {
    renderTable(body, records, fondsName, state);
  }
}
function renderTable(body, records, stateKey, state) {
  body.innerHTML = '';

  // Tri
  let sorted = [...records];
  if (state.sortCol) {
    sorted.sort((a, b) => {
      const ra = state.sortDir === 'asc' ? a : b;
      const rb = state.sortDir === 'asc' ? b : a;
      if (state.sortCol === '930$g') {
        return compareCotes(ra['930$g'] || '', rb['930$g'] || '');
      }
      const va = (ra[state.sortCol] || '').toLowerCase();
      const vb = (rb[state.sortCol] || '').toLowerCase();
      return va.localeCompare(vb, 'fr');
    });
  }

  // Pagination
  const totalPages = Math.ceil(sorted.length / PAGE_SIZE);
  if (state.page > totalPages) state.page = 1;
  const start = (state.page - 1) * PAGE_SIZE;
  const pageRecords = sorted.slice(start, start + PAGE_SIZE);

  const wrap = document.createElement('div');
  wrap.className = 'fonds-table-wrap';

  const table = document.createElement('table');
  table.setAttribute('role', 'grid');

  // En-tête
  const thead = document.createElement('thead');
  const hr = document.createElement('tr');
  COLS.forEach(col => {
    const th = document.createElement('th');
    th.className = col.cls;
    if (col.width) th.style.width = col.width;
    if (col.noSort) {
      th.innerHTML = col.label || '';
    } else {
      th.innerHTML = `${col.label} <span class="sort-icon">${state.sortCol === col.key ? (state.sortDir === 'asc' ? '↑' : '↓') : '↕'}</span>`;
      if (state.sortCol === col.key) th.classList.add('sorted');
      th.addEventListener('click', () => {
        if (state.sortCol === col.key) {
          state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
        } else {
          state.sortCol = col.key;
          state.sortDir = 'asc';
        }
        state.page = 1;
        renderTable(body, records, stateKey, state);
      });
    }
    hr.appendChild(th);
  });
  thead.appendChild(hr);
  table.appendChild(thead);

  // Corps
  const tbody = document.createElement('tbody');
  pageRecords.forEach((rec, idx) => {
    const rowId = `${slugify(stateKey)}-${start + idx}`;
    const lienNum = (rec['lien_num'] || '').trim();

    // ── Ligne compacte (état replié) ──────────────────────────
    const tr = document.createElement('tr');
    tr.className = 'inv-row';
    tr.dataset.rowId = rowId;
    tr.dataset.lienNum = lienNum;
    tr.style.cursor = 'pointer';
    tr.addEventListener('click', () => openDetailModal(rec, lienNum));

    COLS.forEach(col => {
      const td = document.createElement('td');
      td.className = col.cls;
      let val = rec[col.key] || '';

      if (col.key === '_thumb') {
        const inner = document.createElement('div');
        inner.className = 'td-thumb-inner';
        const thumbNumVal = (rec['num'] || '').trim();
        const thumbLienNumeriseVal = (rec['_lienNumerise'] || '').trim();
        inner.appendChild(buildThumbFrame(
          lienNum, false,
          thumbNumVal || thumbLienNumeriseVal, thumbNumVal ? 'dossier' : 'image'
        ));
        td.appendChild(inner);
      } else if (col.key === '200$a') {
        td.innerHTML = `<span class="td-titre-text">${esc(val) || '<em style="color:var(--text-light)">Sans titre</em>'}</span>`;
      } else if (col.key === '700$a') {
        const prenoms = (rec['700$b'] || '').split('§').map(s => s.trim());
        const noms = val.split('§').map(s => s.trim()).filter(Boolean);
        const formatted = noms.map((n, i) => (n.toUpperCase() + (prenoms[i] ? ' ' + prenoms[i] : '')).trim()).join(', ');
        td.textContent = truncate(formatted, 60);
      } else if (col.key === '930$g') {
        td.innerHTML = val.split(',').map(c => `<span style="display:block">${esc(c.trim())}</span>`).join('');
      } else if (col.key === '200$b') {
        const typeInfo = TYPE_ICONS[val.trim()];
        if (typeInfo) {
          td.innerHTML = `<span class="type-icon-wrap" title="${esc(typeInfo.label)}" style="color:${typeInfo.color}">${typeInfo.svg}</span>`;
        } else if (val) {
          td.innerHTML = `<span class="type-icon-unknown" title="${esc(val)}">${esc(val.slice(0, 3))}</span>`;
        }
      } else {
        td.textContent = val;
      }
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  wrap.appendChild(table);
  body.appendChild(wrap);

  if (totalPages > 1) {
    body.appendChild(buildPagination(state.page, totalPages, sorted.length, start, stateKey, state, records));
  }
}

function buildSousFondsBlock(sfName, records, fondsName, sfKey) {
  const state = sousFondsState[sfKey];

  const block = document.createElement('div');
  block.className = 'sous-fonds-block' + (state.open ? ' open' : '');
  block.dataset.sfkey = sfKey;

  const header = document.createElement('button');
  header.className = 'sous-fonds-header';
  header.setAttribute('aria-expanded', state.open);
  header.innerHTML = `
    <span class="sous-fonds-name">${esc(sfName)}</span>
    <span class="sous-fonds-badge">${records.length.toLocaleString('fr-FR')} doc${records.length > 1 ? 's' : ''}</span>
    <svg class="sous-fonds-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
      <path d="M6 9l6 6 6-6"/>
    </svg>`;
  header.addEventListener('click', () => {
    state.open = !state.open;
    block.classList.toggle('open', state.open);
    header.setAttribute('aria-expanded', state.open);
    if (state.open) renderTable(sfBody, records, sfKey, state);
  });
  block.appendChild(header);

  const sfBody = document.createElement('div');
  sfBody.className = 'sous-fonds-body';
  if (state.open) renderTable(sfBody, records, sfKey, state);
  block.appendChild(sfBody);

  return block;
}

// ══════════════════════════════════════════
//  Miniature — fabrique un cadre image réutilisable
// ══════════════════════════════════════════
/**
 * @param {string}  lienNum          – URL de la vignette (repli affiché si absent)
 * @param {boolean} [large]          – true pour le grand cadre du panneau de détail
 * @param {string}  [visionneuseTarget] – valeur "num" (dossier) ou chemin R2 ("_lienNumerise")
 *                                        d'un document consultable dans la visionneuse
 * @param {string}  [visionneuseMode]   – 'dossier' (défaut) ou 'image', voir visionneuseSrc()
 * @param {string}  [titre]             – titre du document, pour le bandeau au-dessus de la
 *                                        visionneuse intégrée (openViewerInModal, `large` uniquement)
 * @param {Function} [onOpenViewer]     – petite vignette uniquement : appelée au clic à la
 *                                        place de la navigation vers visionneuse.html (ex.
 *                                        ouvrir la modale de fiche directement en visionneuse)
 */
function buildThumbFrame(lienNum, large = false, visionneuseTarget = '', visionneuseMode = 'dossier', titre = '', onOpenViewer = null) {
  const frame = document.createElement('div');
  frame.className = 'doc-thumb-frame' + (large ? ' doc-thumb-frame--large' : '');

  const setPlaceholder = () => {
    frame.innerHTML = '';
    frame.classList.add('doc-thumb-frame--empty');
    frame.setAttribute('aria-hidden', 'true');
    frame.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.2">
        <rect x="3" y="3" width="18" height="18" rx="2"/>
        <circle cx="8.5" cy="8.5" r="1.5"/>
        <polyline points="21 15 16 10 5 21"/>
      </svg>`;
  };

  if (lienNum) {
    const img = document.createElement('img');
    img.alt = '';
    img.className = 'doc-thumbnail';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.addEventListener('error', () => setPlaceholder());
    // Vignette cliquable UNIQUEMENT s'il existe un document consultable
    // dans la visionneuse (colonne "num", ou lien posé via
    // exemplarisation.html — voir buildExpandedContent) : grande vignette
    // (panneau de détail, `large`) → ouvre la visionneuse DANS la même
    // modale (openViewerInModal(), 2026-09-22) ; petite vignette (ligne
    // repliée de la liste) → `onOpenViewer` s'il est fourni (inventaire.html :
    // même modale, ouverte directement en visionneuse — 2026-09-30, pour
    // que ce chemin profite aussi du centrage sur l'écran du visiteur en
    // iframe, voir « MODALES » dans js/parent-page-height.js ; une page
    // visionneuse.html pleine, elle, s'affichait là où le portail était
    // défilé), sinon navigation classique dans le même onglet. Une simple photo sans
    // document numérisé associé n'a nulle part où mener (2026-09-22,
    // demande explicite) : ni clic, ni curseur "cliquable"
    // (.doc-thumb-frame--static, voir inventaire-thumbnail.css) — elle
    // renvoyait auparavant vers le fichier brut dans un nouvel onglet.
    if (visionneuseTarget) {
      img.title = 'Accéder au document numérisé';
      img.addEventListener('click', (e) => {
        e.stopPropagation();
        if (large) {
          openViewerInModal(visionneuseTarget, visionneuseMode, titre);
        } else if (typeof onOpenViewer === 'function') {
          onOpenViewer();
        } else {
          window.location.href = visionneuseSrc(visionneuseTarget, visionneuseMode);
        }
      });
      if (large) frame.style.cursor = 'zoom-in';
    } else {
      frame.classList.add('doc-thumb-frame--static');
    }
    frame.appendChild(img);
    img.src = lienNum;
  } else {
    setPlaceholder();
  }
  return frame;
}

// ══════════════════════════════════════════
//  Presse numérisée — calendrier année → mois → jour
// ══════════════════════════════════════════
/**
 * Construit le petit calendrier affiché sous une notice de périodique
 * numérisé (rec._presseCalendar — année → mois "MM" → jour "J" → nom du
 * "book" de ce numéro, posé dans js/inventaire-page.js depuis
 * js/presse-index.json, voir scripts/build-manifest-presse.mjs). Trois
 * niveaux dans la même boîte, un seul affiché à la fois (bouton « Retour »
 * pour remonter) :
 *   années → boîtes bleues, une par année numérisée
 *   mois   → 12 boîtes, bleues (numérisé) ou grisées (rien cette année-là)
 *   jours  → une boîte par jour du mois, bleue seulement si un numéro existe
 * Cliquer un jour bascule la modale vers la visionneuse sur le "book" de ce
 * numéro — qui ne contient QUE ses propres pages (un "book" par numéro,
 * pas par année, voir scripts/build-manifest-presse.mjs) : les flèches
 * gauche/droite n'y feuillettent donc que ce numéro-là, pas toute l'année
 * (demande explicite du 2026-09-23).
 *
 * @returns {HTMLElement|null} null si la notice n'a pas de presse numérisée
 */
function buildPresseCalendar(rec, titre) {
  const calendar = rec._presseCalendar;
  const years = calendar ? Object.keys(calendar).sort() : [];
  if (!years.length) return null;

  const box = document.createElement('div');
  box.className = 'inv-presse-cal';

  const header = document.createElement('div');
  header.className = 'inv-presse-cal-header';
  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'inv-presse-cal-back';
  backBtn.textContent = '‹ Retour';
  backBtn.hidden = true;
  const label = document.createElement('span');
  label.className = 'inv-presse-cal-label';
  header.appendChild(backBtn);
  header.appendChild(label);

  const grid = document.createElement('div');
  box.appendChild(header);
  box.appendChild(grid);

  let onBack = null;

  function cell(text, available, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'inv-presse-cal-cell' + (available ? ' inv-presse-cal-cell--available' : ' inv-presse-cal-cell--unavailable');
    btn.textContent = text;
    btn.disabled = !available;
    if (available) btn.addEventListener('click', e => { e.stopPropagation(); onClick(); });
    return btn;
  }

  function renderYears() {
    backBtn.hidden = true;
    onBack = null;
    label.textContent = 'Presse numérisée — années disponibles';
    grid.className = 'inv-presse-cal-grid inv-presse-cal-grid--years';
    grid.innerHTML = '';
    years.forEach(year => grid.appendChild(cell(year, true, () => renderMonths(year))));
  }

  function renderMonths(year) {
    backBtn.hidden = false;
    onBack = renderYears;
    label.textContent = `Presse numérisée — ${year}`;
    grid.className = 'inv-presse-cal-grid inv-presse-cal-grid--months';
    grid.innerHTML = '';
    const monthsAvail = calendar[year] || {};
    MOIS_COURTS.forEach((name, i) => {
      const mm = String(i + 1).padStart(2, '0');
      grid.appendChild(cell(name, !!monthsAvail[mm], () => renderDays(year, mm)));
    });
  }

  function renderDays(year, month) {
    backBtn.hidden = false;
    onBack = () => renderMonths(year);
    label.textContent = `Presse numérisée — ${MOIS_LONGS[parseInt(month, 10) - 1]} ${year}`;
    grid.className = 'inv-presse-cal-grid inv-presse-cal-grid--days';
    grid.innerHTML = '';
    // En-tête jours de semaine (lundi en tête, convention française) —
    // purement décoratif, sert juste à aligner la grille des jours en
    // dessous comme un vrai calendrier.
    ['L', 'M', 'M', 'J', 'V', 'S', 'D'].forEach(w => {
      const wd = document.createElement('span');
      wd.className = 'inv-presse-cal-weekday';
      wd.textContent = w;
      grid.appendChild(wd);
    });
    const daysAvail = (calendar[year] && calendar[year][month]) || {};
    const daysInMonth = new Date(parseInt(year, 10), parseInt(month, 10), 0).getDate();
    // Décalage avant le 1er du mois pour aligner sur son vrai jour de
    // semaine (getDay() : 0=dimanche…6=samedi → converti en 0=lundi…6=dimanche).
    const firstWeekday = (new Date(parseInt(year, 10), parseInt(month, 10) - 1, 1).getDay() + 6) % 7;
    for (let i = 0; i < firstWeekday; i++) {
      const filler = document.createElement('span');
      filler.className = 'inv-presse-cal-cell inv-presse-cal-cell--filler';
      grid.appendChild(filler);
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const bookName = daysAvail[String(d)]; // ex. "D23_1873_01_05" — voir scripts/build-manifest-presse.mjs
      grid.appendChild(cell(String(d), bookName !== undefined, () => {
        const dateLabel = `${d} ${MOIS_LONGS[parseInt(month, 10) - 1]} ${year}`;
        // Un "book" par numéro (pas par année) : la visionneuse n'y feuillette
        // que les pages de CE numéro aux flèches gauche/droite (demande
        // explicite du 2026-09-23).
        openViewerInModal(bookName, 'dossier', `${titre} — ${dateLabel}`);
      }));
    }
  }

  backBtn.addEventListener('click', e => {
    e.stopPropagation();
    if (onBack) onBack();
  });

  renderYears();
  return box;
}

// ══════════════════════════════════════════
//  Contenu de la ligne expansée
// ══════════════════════════════════════════
function buildExpandedContent(rec, lienNum) {
  const wrap = document.createElement('div');
  wrap.className = 'inv-expanded-wrap';

  // Document consultable dans la visionneuse : colonne "num" (notice
  // Syracuse avec un dossier dans le manifeste) ou "_lienNumerise"
  // (exemplaire lié manuellement depuis exemplarisation.html — voir
  // js/exemplaires-manuels-shared.js). Calculé une fois, réutilisé par la
  // grande vignette et par le bouton plus bas.
  const numVal = (rec['num'] || '').trim();
  const lienNumeriseVal = (rec['_lienNumerise'] || '').trim();
  const visionneuseTarget = numVal || lienNumeriseVal;
  const visionneuseMode = numVal ? 'dossier' : 'image';
  // Titre complet — calculé ici (avant la vignette) pour pouvoir être
  // transmis à openViewerInModal() (bandeau de titre au-dessus de la
  // visionneuse intégrée, voir buildThumbFrame ci-dessous et le bouton
  // plus bas), en plus de son usage habituel dans titreEl juste après.
  const titre = rec['200$a'] || '';

  // ── Colonne gauche : grande miniature ──
  const imgCol = document.createElement('div');
  imgCol.className = 'inv-expanded-img';
  const largeFrame = buildThumbFrame(lienNum, true, visionneuseTarget, visionneuseMode, titre);
  imgCol.appendChild(largeFrame);
  wrap.appendChild(imgCol);

  // ── Colonne droite : titre complet + métadonnées ──
  const infoCol = document.createElement('div');
  infoCol.className = 'inv-expanded-info';

  const titreEl = document.createElement('h3');
  titreEl.className = 'inv-expanded-title';
  titreEl.textContent = titre || '(Sans titre)';
  infoCol.appendChild(titreEl);

  // Auteur
  const prenoms = (rec['700$b'] || '').split('§').map(s => s.trim());
  const noms = (rec['700$a'] || '').split('§').map(s => s.trim()).filter(Boolean);
  const auteur = noms.map((n, i) => (n.toUpperCase() + (prenoms[i] ? ' ' + prenoms[i] : '')).trim()).join(', ');
  if (auteur) {
    const auteurEl = document.createElement('p');
    auteurEl.className = 'inv-expanded-author';
    auteurEl.textContent = auteur;
    infoCol.appendChild(auteurEl);
  }

  // Type de document avec icône
  const typeVal = (rec['200$b'] || '').trim();
  const typeInfo = TYPE_ICONS[typeVal];
  if (typeInfo || typeVal) {
    const typeEl = document.createElement('p');
    typeEl.className = 'inv-expanded-type';
    if (typeInfo) {
      typeEl.innerHTML = `<span class="type-icon-wrap" style="color:${typeInfo.color}">${typeInfo.svg}</span> ${esc(typeInfo.label)}`;
    } else {
      typeEl.textContent = typeVal;
    }
    infoCol.appendChild(typeEl);
  }

  // Grille de métadonnées
  const grid = document.createElement('div');
  grid.className = 'inv-expanded-grid';

  // Cote
  const cote = rec['930$g'] || '';
  if (cote) {
    const item = document.createElement('div');
    item.className = 'inv-expanded-item';
    item.innerHTML = `<span class="detail-label">Cote</span><span class="detail-value">${esc(cote)}</span>`;
    grid.appendChild(item);
  }

  // Année
  const annee = rec['210$d'] || '';
  if (annee) {
    const item = document.createElement('div');
    item.className = 'inv-expanded-item';
    item.innerHTML = `<span class="detail-label">Année</span><span class="detail-value">${esc(formatPublicationDate(annee))}</span>`;
    grid.appendChild(item);
  }

  DETAIL_COLS.forEach(col => {
    const val = rec[col.key] || '';
    if (!val.trim()) return;
    const item = document.createElement('div');
    item.className = 'inv-expanded-item';
    item.innerHTML = `<span class="detail-label">${esc(col.label)}</span>
                      <span class="detail-value">${esc(truncate(val, 300))}</span>`;
    grid.appendChild(item);
  });
  infoCol.appendChild(grid);

  // Résumé
  const resume = rec['Description du contenu (résumé)'] || '';
  if (resume.trim()) {
    const p = document.createElement('div');
    p.className = 'inv-expanded-resume';
    p.innerHTML = `<em>Résumé —</em> ${esc(resume)}`;
    infoCol.appendChild(p);
  }

  // Presse numérisée (fonds Périodiques) : calendrier année → mois → jour,
  // voir buildPresseCalendar() ci-dessous.
  const presseCalendar = buildPresseCalendar(rec, titre);
  if (presseCalendar) infoCol.appendChild(presseCalendar);

  // Manuscrit numérisé par l'IRHT dans ARCA (rec._arca, posé par
  // js/inventaire-page.js depuis data/arca-douai.json) : un lien par notice
  // ARCA (plusieurs quand le manuscrit a plusieurs tomes numérisés).
  const arcaBlock = buildArcaLinks(rec);
  if (arcaBlock) infoCol.appendChild(arcaBlock);

  // Ouvrage composé de plusieurs pièces reliées à la suite (481/482,
  // lignes du registre de même cote, sous-notices EAD) : description
  // matérielle du volume puis liste des pièces dans l'ordre du volume.
  const volumeBlock = buildVolumeBlock(rec);
  if (volumeBlock) infoCol.appendChild(volumeBlock);

  // Bouton visionneuse — conditionné par la colonne "num" (notices Syracuse
  // avec un dossier dans le manifeste) ou par "_lienNumerise" (exemplaire
  // lié manuellement depuis exemplarisation.html à une image R2 précise —
  // voir js/exemplaires-manuels-shared.js). Un seul bouton, quelle que soit
  // la source. Même comportement que la grande vignette juste au-dessus
  // (voir imgCol) : ouvre la visionneuse DANS cette même modale
  // (openViewerInModal(), 2026-09-22), à la place de la fiche.
  if (visionneuseTarget) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'inv-expanded-link';
    btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg> Accéder au document numérisé`;
    btn.addEventListener('click', e => {
      e.stopPropagation();
      openViewerInModal(visionneuseTarget, visionneuseMode, titre);
    });
    infoCol.appendChild(btn);
  }

  wrap.appendChild(infoCol);

  // ── Pills cote + code-barre (bas droite du wrap) ──
  const pills = document.createElement('div');
  pills.className = 'inv-expanded-pills';
  const coteVal = (rec['930$g'] || '').trim();
  const barcode  = (rec['995$f'] || '').trim();
  if (coteVal) {
    pills.innerHTML += `<span class="inv-pill inv-pill--cote">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="11" height="11"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
      ${esc(coteVal)}
    </span>`;
  }
  if (barcode) {
    pills.innerHTML += `<span class="inv-pill inv-pill--barcode">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="11" height="11"><path d="M3 5v14M7 5v14M11 5v14M15 5v14M19 5v14M3 5h2M3 19h2M7 5h2M7 19h2M11 5h2M11 19h2M15 5h2M15 19h2M19 5h2M19 19h2"/></svg>
      ${esc(barcode)}
    </span>`;
  }
  if (coteVal || barcode) wrap.appendChild(pills);

  return wrap;
}

// ══════════════════════════════════════════
//  Volumes composés de plusieurs pièces
// ══════════════════════════════════════════
// rec._pieces (js/inventaire-page.js, groupVolumes()) : pièces issues des
// notices regroupées — {titre, auteur, cote, date, folio}.
// rec._ead (data/manuscrits-ead.json) : description du CCFr, avec ses
// pièces {ref, titre, folio, date, etendue, note, parties|nbParties}.
// Les pièces EAD priment dès qu'il y en a au moins deux (plus complètes).
const VOLUME_PIECES_VISIBLE = 25;

function volumePieces(rec) {
  const ead = rec._ead && Array.isArray(rec._ead.parties) ? rec._ead.parties : [];
  if (ead.length >= 2) return { source: 'ead', list: ead };
  const own = Array.isArray(rec._pieces) ? rec._pieces : [];
  if (own.length >= 2) return { source: rec._piecesSource || 'registre', list: own };
  if (ead.length) return { source: 'ead', list: ead };
  return null;
}
function volumePieceCount(rec) {
  const v = volumePieces(rec);
  return v ? v.list.length : 0;
}

function pieceItem(p, source, depth) {
  const li = document.createElement('li');
  li.className = 'inv-piece';
  const ref = source === 'ead'
    ? (p.ref || '').replace(/^Ms\s+\S+\s+(?=f\.)/i, '')     // « Ms 1063-1 f.3v » → « f.3v »
    : [p.cote, p.folio].filter(Boolean).join(' · ');
  // Sous-notice du CGM déjà numérotée (« 2° (Fol. 134 v°) ») : pas de compteur en plus.
  if (/^\d+\s*°/.test(ref)) li.classList.add('inv-piece--numbered');
  const meta = source === 'ead'
    ? [p.date, p.etendue].filter(Boolean).join(' · ')
    : [p.auteur, p.date ? formatPublicationDate(p.date) : ''].filter(Boolean).join(' · ');
  li.innerHTML =
    (ref ? `<span class="inv-piece-ref">${esc(ref)}</span>` : '') +
    `<span class="inv-piece-title">${esc(p.titre || (p.note ? truncate(p.note, 160) : '(sans titre)'))}</span>` +
    (meta ? `<span class="inv-piece-meta">${esc(meta)}</span>` : '') +
    (p.titre && p.note ? `<span class="inv-piece-note">${esc(p.note)}</span>` : '') +
    (p.nbParties ? `<span class="inv-piece-meta">${p.nbParties} pièce${p.nbParties > 1 ? 's' : ''}</span>` : '');
  if (Array.isArray(p.parties) && p.parties.length && depth < 2) {
    li.appendChild(pieceList(p.parties, source, depth + 1));
  }
  return li;
}

function pieceList(list, source, depth) {
  const ol = document.createElement('ol');
  ol.className = 'inv-pieces' + (depth ? ' inv-pieces--sub' : '');
  const limit = depth ? 12 : VOLUME_PIECES_VISIBLE;
  list.slice(0, limit).forEach(p => ol.appendChild(pieceItem(p, source, depth)));
  if (list.length > limit) {
    const more = document.createElement('li');
    more.className = 'inv-pieces-more';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = `Afficher les ${list.length - limit} pièces suivantes`;
    btn.addEventListener('click', e => {
      e.stopPropagation();
      more.remove();
      list.slice(limit).forEach(p => ol.appendChild(pieceItem(p, source, depth)));
    });
    more.appendChild(btn);
    ol.appendChild(more);
  }
  return ol;
}

function buildVolumeBlock(rec) {
  const ead = rec._ead || null;
  const pieces = volumePieces(rec);
  if (!ead && !pieces) return null;
  const box = document.createElement('section');
  box.className = 'inv-volume';

  if (ead) {
    const desc = [
      ['Date', ead.date], ['Langue', ead.langue], ['Support', ead.support],
      ['Étendue', ead.etendue], ['Dimensions', ead.dimensions],
      ['Reliure', ead.reliure], ['Provenance', ead.provenance],
      ['Ancienne cote', ead.ancienneCote],
    ].filter(([, v]) => v);
    if (desc.length) {
      const dl = document.createElement('dl');
      dl.className = 'inv-volume-desc';
      dl.innerHTML = desc.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
      box.appendChild(dl);
    }
    if (ead.note) {
      const p = document.createElement('p');
      p.className = 'inv-volume-note';
      p.textContent = ead.note;
      box.appendChild(p);
    }
  }

  if (pieces && pieces.list.length) {
    const head = document.createElement('h4');
    head.className = 'inv-volume-title';
    const n = pieces.list.length;
    // Ensemble de plusieurs volumes (ex. Ms 1063, 14 albums) : chaque
    // élément a lui-même ses pièces.
    const sousVolumes = pieces.source === 'ead' && n > 1
      && pieces.list.every(p => (p.parties && p.parties.length) || p.nbParties);
    head.textContent = pieces.source === 'reliure'
      ? `Reliés dans ce volume — ${n} pièces, dans l'ordre`
      : sousVolumes ? `Contenu — ${n} volumes`
      : (n > 1 ? `Contenu du volume — ${n} pièces, dans l'ordre` : 'Contenu du volume');
    box.appendChild(head);
    box.appendChild(pieceList(pieces.list, pieces.source === 'ead' ? 'ead' : 'notice', 0));
  }

  if (ead && ead.source) {
    const src = document.createElement('p');
    src.className = 'inv-volume-source';
    src.textContent = `Description : ${ead.source}${ead.tome ? ` (${ead.tome})` : ''}, via le Catalogue collectif de France.`;
    box.appendChild(src);
  }
  return box;
}

// Libellés du type de numérisation ARCA (fin du label du manifeste IIIF,
// « France, Douai, fonds principal, 0006 (décor) »).
const ARCA_NUMERISATION = {
  'intégral': 'numérisation intégrale',
  'partiel': 'numérisation partielle',
  'décor': 'pages décorées (enluminures, initiales)',
};

function buildArcaLinks(rec) {
  const list = Array.isArray(rec._arca) ? rec._arca : [];
  if (!list.length) return null;
  const box = document.createElement('div');
  box.className = 'inv-ext-links';
  const head = document.createElement('p');
  head.className = 'inv-ext-links-title';
  head.textContent = 'Numérisé par l’IRHT — bibliothèque numérique ARCA';
  box.appendChild(head);
  list.forEach(it => {
    const a = document.createElement('a');
    a.className = 'inv-expanded-link inv-expanded-link--ext';
    a.href = it.arca;
    a.target = '_blank';
    a.rel = 'noopener';
    const tome = it.tome ? ` (tome ${it.tome})` : '';
    const genre = ARCA_NUMERISATION[it.numerisation] || it.numerisation || '';
    a.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`
      + ` Voir sur ARCA${esc(tome)}`
      + (genre ? ` <span class="inv-ext-links-kind">· ${esc(genre)}</span>` : '')
      + '<span class="visually-hidden"> (nouvel onglet)</span>';
    box.appendChild(a);
  });
  return box;
}

/**
 * Ouvre le détail d'une notice dans une modale centrée, plutôt que dans une
 * ligne dépliée sous la ligne cliquée (ancien comportement) — reprend le
 * contenu de buildExpandedContent() tel quel, juste déplacé dans une boîte
 * de dialogue.
 *
 * @param {Object}   rec       – enregistrement du catalogue
 * @param {string}   lienNum   – URL de la vignette (voir buildExpandedContent)
 * @param {Function} [onClose] – rappel exécuté à la fermeture (bouton ✕, clic
 *                               hors modale ou Échap) — pas sur un remplacement
 *                               du contenu par un nouvel appel à openDetailModal.
 *                               Sert par ex. à effacer un état "notice ouverte"
 *                               persisté (js/inventaire-page.js).
 */
function openDetailModal(rec, lienNum, onClose) {
  const overlay = ensureDetailModal();
  // Mémorisés pour que closeViewerInModal() puisse reconstruire la fiche
  // après un aller-retour par la visionneuse intégrée, sans avoir besoin
  // de rappeler openDetailModal() depuis l'extérieur.
  overlay._currentRec = rec;
  overlay._currentLienNum = lienNum;
  overlay._viewerActive = false;
  overlay.querySelector('.inv-detail-box').classList.remove('inv-detail-box--viewer');
  overlay.querySelector('.inv-detail-close').setAttribute('aria-label', 'Fermer');

  const content = document.getElementById('inv-detail-content');
  content.innerHTML = '';
  content.appendChild(buildExpandedContent(rec, lienNum));

  overlay.hidden = false;
  overlay._onClose = typeof onClose === 'function' ? onClose : null;
  document.addEventListener('keydown', detailModalEscHandler);

  // En iframe, deux cas (voir « MODALES » dans js/parent-page-height.js) :
  // - la page hôte transmet la zone de l'iframe visible à l'écran
  //   (hostViewport) : parent-page-height.js cale la surcouche exactement
  //   dessus, la modale s'ouvre donc déjà sous les yeux du visiteur — rien
  //   à faire défiler, on force juste ce placement tout de suite ;
  // - ancien script collé côté hôte, sans hostViewport : la modale est posée
  //   dans le document (voir le CSS .rp-embedded dans
  //   inventaire-thumbnail.css) et on amène la page hôte dessus —
  //   scrollIntoView traverse la frontière d'iframe.
  if (isEmbedded()) {
    const rp = window.rpEmbed;
    if (rp && rp.hasHostViewport && rp.hasHostViewport()) {
      rp.placeOverlays();
    } else {
      overlay.querySelector('.inv-detail-box').scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
  notifyHeight();
}

function closeDetailModal() {
  const overlay = document.getElementById('inv-detail-overlay');
  if (!overlay || overlay.hidden) return;
  overlay.hidden = true;
  document.removeEventListener('keydown', detailModalEscHandler);
  const onClose = overlay._onClose;
  overlay._onClose = null;
  notifyHeight();
  if (onClose) onClose();
}

// Le bouton ✕/Échap/clic hors modale reviennent d'abord à la fiche si la
// visionneuse intégrée est ouverte (closeViewerInModal() renvoie true dans
// ce cas), et ne ferment toute la modale que sinon — voir
// openViewerInModal() ci-dessous.
function detailModalEscHandler(e) {
  if (e.key === 'Escape' && !closeViewerInModal()) closeDetailModal();
}

/** Crée (une seule fois) la modale de détail et ses écouteurs, la renvoie. */
function ensureDetailModal() {
  let overlay = document.getElementById('inv-detail-overlay');
  if (overlay) return overlay;

  overlay = document.createElement('div');
  overlay.id = 'inv-detail-overlay';
  overlay.className = 'inv-detail-overlay';
  overlay.hidden = true;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.innerHTML = `
    <div class="inv-detail-box">
      <button type="button" class="inv-detail-close" aria-label="Fermer">✕</button>
      <div id="inv-detail-content"></div>
    </div>`;
  overlay.addEventListener('click', e => {
    if (e.target === overlay && !closeViewerInModal()) closeDetailModal();
  });
  overlay.querySelector('.inv-detail-close').addEventListener('click', () => {
    if (!closeViewerInModal()) closeDetailModal();
  });
  document.body.appendChild(overlay);
  return overlay;
}

/**
 * Bascule le contenu de la modale de détail vers la visionneuse intégrée —
 * un iframe visionneuse.html?...&modal=1, sans sa barre latérale ni son
 * arborescence de dossiers (voir .viewer-layout--modal dans
 * visionneuse.html) — à la place de la fiche. Le bouton ✕ de la modale
 * (inv-detail-close) revient alors à la fiche au lieu de fermer toute la
 * modale, voir closeViewerInModal() et detailModalEscHandler() ci-dessus.
 *
 * @param {string} target – valeur "num" (dossier) ou chemin R2
 *                           (_lienNumerise), voir buildExpandedContent()
 * @param {string} mode   – 'dossier' (défaut) ou 'image', voir visionneuseSrc()
 * @param {string} [titre] – titre du document, affiché dans le bandeau
 *                           au-dessus de la visionneuse (la visionneuse
 *                           elle-même n'a pas accès à la notice)
 */
function openViewerInModal(target, mode, titre) {
  const overlay = document.getElementById('inv-detail-overlay');
  const content = document.getElementById('inv-detail-content');
  if (!overlay || !content) return;

  overlay._viewerActive = true;
  overlay.querySelector('.inv-detail-box').classList.add('inv-detail-box--viewer');
  overlay.querySelector('.inv-detail-close').setAttribute('aria-label', 'Revenir à la notice');

  content.innerHTML = '';
  const titleBar = document.createElement('div');
  titleBar.className = 'inv-detail-viewer-title';
  titleBar.textContent = titre || '';
  content.appendChild(titleBar);

  const frame = document.createElement('iframe');
  frame.className = 'inv-detail-viewer-frame';
  frame.title = titre || 'Document numérisé';
  // allow="fullscreen"/allowfullscreen : sans ça, le bouton plein écran de
  // la visionneuse (Fullscreen API appelée depuis l'intérieur de l'iframe)
  // est refusé par le navigateur — même same-origin, la Fullscreen API
  // exige que l'iframe délègue explicitement cette permission.
  frame.setAttribute('allow', 'fullscreen');
  frame.setAttribute('allowfullscreen', '');
  frame.src = visionneuseSrc(target, mode) + '&modal=1';
  content.appendChild(frame);
  notifyHeight();
}

/**
 * Referme la visionneuse intégrée et reconstruit la fiche depuis
 * overlay._currentRec/_currentLienNum (posés par openDetailModal()).
 * Renvoie false si la visionneuse n'était pas active — pour que les
 * appelants (✕, clic hors modale, Échap) sachent s'ils doivent fermer
 * toute la modale à la place.
 */
function closeViewerInModal() {
  const overlay = document.getElementById('inv-detail-overlay');
  if (!overlay || !overlay._viewerActive) return false;

  overlay._viewerActive = false;
  overlay.querySelector('.inv-detail-box').classList.remove('inv-detail-box--viewer');
  overlay.querySelector('.inv-detail-close').setAttribute('aria-label', 'Fermer');

  const content = document.getElementById('inv-detail-content');
  if (content && overlay._currentRec) {
    content.innerHTML = '';
    content.appendChild(buildExpandedContent(overlay._currentRec, overlay._currentLienNum));
  }
  notifyHeight();
  return true;
}

// ══════════════════════════════════════════
//  Pagination
// ══════════════════════════════════════════
function buildPagination(currentPage, totalPages, total, start, stateKey, state, records) {
  const end = Math.min(start + PAGE_SIZE, total);
  const div = document.createElement('div');
  div.className = 'pagination';

  div.innerHTML = `<span class="pagination-info">Documents ${(start+1).toLocaleString('fr-FR')}–${end.toLocaleString('fr-FR')} sur ${total.toLocaleString('fr-FR')}</span>`;

  const btns = document.createElement('div');
  btns.className = 'pagination-btns';

  // Précédent
  const prev = document.createElement('button');
  prev.textContent = '←';
  prev.disabled = currentPage === 1;
  prev.addEventListener('click', () => goToPage(stateKey, state, records, currentPage - 1));
  btns.appendChild(prev);

  // Pages
  const range = pageRange(currentPage, totalPages);
  range.forEach(p => {
    const btn = document.createElement('button');
    if (p === '…') {
      btn.textContent = '…'; btn.disabled = true;
    } else {
      btn.textContent = p;
      if (p === currentPage) btn.classList.add('active');
      else btn.addEventListener('click', () => goToPage(stateKey, state, records, p));
    }
    btns.appendChild(btn);
  });

  // Suivant
  const next = document.createElement('button');
  next.textContent = '→';
  next.disabled = currentPage === totalPages;
  next.addEventListener('click', () => goToPage(stateKey, state, records, currentPage + 1));
  btns.appendChild(next);

  div.appendChild(btns);
  return div;
}

function goToPage(stateKey, state, records, page) {
  state.page = page;
  // Chercher le body du bon bloc (sous-fonds, thème, ou fonds)
  const sfBlock   = document.querySelector(`.sous-fonds-block[data-sfkey="${CSS.escape(stateKey)}"]`);
  const themeKey  = stateKey.startsWith('theme||') ? stateKey.slice(7) : null;
  const themeBlock = themeKey
    ? document.querySelector(`.theme-block[data-theme="${CSS.escape(themeKey)}"]`)
    : null;
  const fondsBlock = document.querySelector(`.fonds-block[data-fonds="${CSS.escape(stateKey)}"]`);
  const body = sfBlock
    ? sfBlock.querySelector('.sous-fonds-body')
    : themeBlock
      ? themeBlock.querySelector('.fonds-body')
      : fondsBlock?.querySelector('.fonds-body');
  if (body) {
    renderTable(body, records, stateKey, state);
    body.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function pageRange(current, total) {
  if (total <= 7) return Array.from({length: total}, (_, i) => i + 1);
  const pages = [1];
  if (current > 3) pages.push('…');
  for (let i = Math.max(2, current - 1); i <= Math.min(total - 1, current + 1); i++) pages.push(i);
  if (current < total - 2) pages.push('…');
  pages.push(total);
  return pages;
}

// ══════════════════════════════════════════
//  Utilitaires
// ══════════════════════════════════════════

/**
 * Décompose une cote en une liste de segments alternant texte et nombre,
 * pour permettre un tri naturel quel que soit le format :
 *   - "MS 1234"      → [{ t:'ms ', n:null }, { t:null, n:1234 }]
 *   - "A-B-3-12-7"   → [{ t:'a', n:null }, { t:'b', n:null }, { t:null, n:3 }, ...]
 * Les deux séparateurs reconnus sont l'espace (format lettre + numéro)
 * et le tiret (format hiérarchique).
 */
function parseCote(cote) {
  if (!cote) return [];
  // Normaliser : on traite la virgule (plusieurs cotes sur un enregistrement)
  // en ne comparant que la première cote listée
  const first = cote.split(',')[0].trim();
  // Découper sur les tirets et les espaces, en conservant le séparateur
  // pour distinguer les deux formats ; on utilise un split sur chaque
  // caractère non-alphanumérique
  const segments = [];
  // Regex : séquence de chiffres ou séquence de non-chiffres
  const re = /(\d+)|([^\d]+)/g;
  let m;
  while ((m = re.exec(first)) !== null) {
    if (m[1] !== undefined) {
      // Segment numérique
      segments.push({ isNum: true, num: parseInt(m[1], 10), str: m[1] });
    } else {
      // Segment textuel : on normalise en minuscules et on ignore
      // les séparateurs purs (espace, tiret) pour que la comparaison
      // porte sur les parties signifiantes
      const txt = m[2].toLowerCase();
      // On ne pousse pas les séparateurs seuls comme segment autonome
      // mais on les garde pour séparer les blocs alphanuméiques
      segments.push({ isNum: false, num: null, str: txt });
    }
  }
  return segments;
}

/**
 * Compare deux cotes selon un ordre naturel :
 *   1. Segment par segment (lettre avant chiffre)
 *   2. Les segments textuels sont comparés alphabétiquement
 *   3. Les segments numériques sont comparés numériquement
 * Retourne un entier négatif, nul, ou positif (comme localeCompare).
 */
function compareCotes(a, b) {
  const sa = parseCote(a);
  const sb = parseCote(b);
  const len = Math.max(sa.length, sb.length);
  for (let i = 0; i < len; i++) {
    if (i >= sa.length) return -1; // a plus court → avant
    if (i >= sb.length) return  1; // b plus court → avant
    const pa = sa[i], pb = sb[i];
    if (pa.isNum && pb.isNum) {
      if (pa.num !== pb.num) return pa.num - pb.num;
    } else if (!pa.isNum && !pb.isNum) {
      const c = pa.str.localeCompare(pb.str, 'fr');
      if (c !== 0) return c;
    } else {
      // Type différent : texte avant nombre
      return pa.isNum ? 1 : -1;
    }
  }
  return 0;
}

// ══════════════════════════════════════════
//  Visionneuse (surcouche ou dans le flux)
// ══════════════════════════════════════════

const CLOSE_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" width="18" height="18">
              <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
            </svg>`;

/**
 * Vrai quand la page est affichée dans l'iframe du site hôte.
 * js/parent-page-height.js pose window.rpEmbed ; le repli couvre le cas où
 * cette page serait ouverte sans ce script.
 */
function isEmbedded() {
  if (window.rpEmbed && typeof window.rpEmbed.isEmbedded === 'boolean') {
    return window.rpEmbed.isEmbedded;
  }
  try { return window.self !== window.top; } catch (e) { return true; }
}

/** Prévient le site hôte que la hauteur du contenu vient de changer. */
function notifyHeight() {
  if (window.rpEmbed && window.rpEmbed.refresh) window.rpEmbed.refresh();
}

/**
 * Ouvre la visionneuse patrimoniale en surcouche (modale hors iframe, bloc
 * inséré dans le flux en iframe — voir openVisionneuseInline).
 *
 * Depuis 2026-09-11, plus AUCUN appel interne à cette page : la vignette
 * (buildThumbFrame) et le bouton « Accéder au document numérisé »
 * (buildExpandedContent) naviguent tous les deux en direct vers
 * visionneuse.html (`window.location.href = visionneuseSrc(...)`), demande
 * explicite pour rester dans l'iframe du site hôte comme n'importe quel
 * lien du site plutôt que d'ouvrir un nouvel onglet, le fichier brut, ou
 * cette surcouche. Fonction conservée (et exposée sur `window`, voir plus
 * bas) comme utilitaire réutilisable, pas supprimée : rien ne garantit
 * qu'aucun autre script ne s'y accroche.
 *
 * Deux rendus selon le contexte :
 *  - hors iframe : la surcouche plein écran habituelle ;
 *  - dans l'iframe du site hôte : un bloc inséré dans le flux, sous la
 *    notice. Une surcouche `position:fixed` s'y placerait par rapport à
 *    l'iframe ENTIÈRE — dont la hauteur vaut celle du contenu, pas celle de
 *    l'écran — donc le plus souvent très au-dessus de ce que le visiteur a
 *    sous les yeux : le clic semblerait n'avoir aucun effet.
 *
 * @param {string}  target     – valeur de la colonne "num" (identifiant du dossier dans le
 *                               manifeste), ou chemin R2 exact d'une image si mode='image'
 * @param {string}  titre      – titre du document, pour l'aria-label
 * @param {Element} [anchorEl] – bouton d'où part l'ouverture ; sert, en mode
 *                               intégré, à insérer la visionneuse juste sous
 *                               la notice concernée.
 * @param {string}  [mode]     – 'dossier' (défaut) ou 'image' — voir visionneuseSrc()
 */
function openVisionneuse(target, titre, anchorEl, mode) {
  if (isEmbedded()) {
    openVisionneuseInline(target, titre, anchorEl, mode);
    return;
  }

  // Créer la modale si elle n'existe pas encore
  let overlay = document.getElementById('visionneuse-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'visionneuse-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.innerHTML = `
      <div class="visionneuse-modal" id="visionneuse-modal">
        <div class="visionneuse-modal-bar">
          <span class="visionneuse-modal-title" id="visionneuse-modal-title"></span>
          <button class="visionneuse-close-btn" id="visionneuse-close-btn" aria-label="Fermer la visionneuse">
            ${CLOSE_ICON}
            Fermer
          </button>
        </div>
        <iframe id="visionneuse-iframe" class="visionneuse-iframe"
                src="" title="Visionneuse patrimoniale" allowfullscreen></iframe>
      </div>`;

    // Fermer en cliquant sur l'overlay (hors modale)
    overlay.addEventListener('click', e => {
      if (e.target === overlay) closeVisionneuse();
    });

    ensureVisionneuseStyle();
    document.body.appendChild(overlay);
    document.getElementById('visionneuse-close-btn').addEventListener('click', closeVisionneuse);
  }

  // Mettre à jour le titre et l'URL de l'iframe
  document.getElementById('visionneuse-modal-title').textContent = titre || 'Document numérisé';
  overlay.setAttribute('aria-label', `Visionneuse — ${titre || 'Document numérisé'}`);

  document.getElementById('visionneuse-iframe').src = visionneuseSrc(target, mode);

  overlay.style.display = 'flex';
  document.body.style.overflow = 'hidden';

  // Fermer avec Échap
  overlay._escHandler = e => { if (e.key === 'Escape') closeVisionneuse(); };
  document.addEventListener('keydown', overlay._escHandler);
}

/**
 * Rendu « dans le flux », utilisé quand le site est publié en iframe : la
 * visionneuse s'ouvre sous la notice, la page grandit, le site hôte
 * redimensionne l'iframe et le visiteur ne fait défiler que la page hôte.
 * Sa hauteur est fixée en pixels et jamais en vh : dans une iframe
 * dimensionnée d'après son contenu, vh dépend de ce contenu (voir le bloc
 * .rp-embedded de css/main.css).
 */
function openVisionneuseInline(target, titre, anchorEl, mode) {
  ensureVisionneuseStyle();
  closeVisionneuse();               // une seule visionneuse ouverte à la fois

  const label = titre || 'Document numérisé';

  const box = document.createElement('section');
  box.id = 'visionneuse-inline';
  box.className = 'visionneuse-inline';
  box.setAttribute('role', 'region');
  box.setAttribute('aria-label', `Visionneuse — ${label}`);
  box.innerHTML = `
    <div class="visionneuse-modal-bar">
      <span class="visionneuse-modal-title"></span>
      <button type="button" class="visionneuse-close-btn" aria-label="Fermer la visionneuse">
        ${CLOSE_ICON}
        Fermer
      </button>
    </div>
    <iframe class="visionneuse-inline-frame" title="Visionneuse patrimoniale" allowfullscreen></iframe>`;

  box.querySelector('.visionneuse-modal-title').textContent = label;
  box.querySelector('.visionneuse-close-btn').addEventListener('click', closeVisionneuse);
  box.querySelector('iframe').src = visionneuseSrc(target, mode);
  box._escHandler = e => { if (e.key === 'Escape') closeVisionneuse(); };
  document.addEventListener('keydown', box._escHandler);
  if (anchorEl) box._anchor = anchorEl;

  /* Insertion : après le bloc de détail de la notice quand la structure de la
     page le permet (inventaire.html : .inv-item > .inv-row + .inv-detail),
     sinon juste après le bouton — le rendu en tableau de cette bibliothèque
     place le détail dans un <tr>, où un <section> frère serait invalide. */
  const detail = anchorEl && anchorEl.closest('.inv-detail, .inv-row-expanded');
  const item   = detail && detail.closest('.inv-item');
  if (item && detail.parentNode === item) {
    item.insertBefore(box, detail.nextSibling);
  } else if (anchorEl && anchorEl.parentNode) {
    anchorEl.parentNode.insertBefore(box, anchorEl.nextSibling);
  } else {
    document.body.appendChild(box);
  }

  /* La hauteur part tout de suite vers le site hôte ; on n'amène la
     visionneuse à l'écran qu'ensuite, une fois l'iframe agrandie, sinon le
     défilement viserait une position qui n'existe pas encore. */
  notifyHeight();
  setTimeout(() => box.scrollIntoView({ behavior: 'smooth', block: 'start' }), 250);
}

/** Ferme la visionneuse, quel que soit son mode d'ouverture. */
function closeVisionneuse() {
  const box = document.getElementById('visionneuse-inline');
  if (box) {
    // Vider l'iframe avant de retirer le bloc pour libérer les ressources
    const frame = box.querySelector('iframe');
    if (frame) frame.src = '';
    if (box._escHandler) document.removeEventListener('keydown', box._escHandler);
    const anchor = box._anchor;
    box.remove();
    notifyHeight();
    if (anchor && anchor.isConnected) {
      anchor.focus({ preventScroll: true });
      anchor.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  const overlay = document.getElementById('visionneuse-overlay');
  if (!overlay) return;
  const iframe = document.getElementById('visionneuse-iframe');
  if (iframe) iframe.src = '';
  overlay.style.display = 'none';
  document.body.style.overflow = '';
  if (overlay._escHandler) {
    document.removeEventListener('keydown', overlay._escHandler);
    overlay._escHandler = null;
  }
}

function visionneuseSrc(target, mode) {
  const param = mode === 'image' ? 'image' : 'dossier';
  return `visionneuse.html?${param}=${encodeURIComponent(target)}`;
}

/** Injecte (une seule fois) le CSS des deux rendus de la visionneuse. */
function ensureVisionneuseStyle() {
  if (document.getElementById('visionneuse-modal-style')) return;
  const style = document.createElement('style');
  style.id = 'visionneuse-modal-style';
  style.textContent = `
    #visionneuse-overlay {
      position: fixed;
      inset: 0;
      z-index: 9999;
      background: rgba(20, 16, 12, 0.78);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 1.5rem;
      backdrop-filter: blur(3px);
      animation: visionneuse-fadein 0.18s ease;
    }
    @keyframes visionneuse-fadein {
      from { opacity: 0; }
      to   { opacity: 1; }
    }
    .visionneuse-modal {
      background: #1a1714;
      border-radius: 10px;
      width: 100%;
      max-width: 1400px;
      height: calc(100vh - 3rem);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      box-shadow: 0 24px 64px rgba(0,0,0,0.6);
      animation: visionneuse-slidein 0.2s ease;
    }
    @keyframes visionneuse-slidein {
      from { transform: translateY(12px) scale(0.98); opacity: 0; }
      to   { transform: none; opacity: 1; }
    }
    .visionneuse-modal-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0.55rem 1rem 0.55rem 1.25rem;
      background: #111;
      border-bottom: 1px solid rgba(255,255,255,0.08);
      flex-shrink: 0;
    }
    .visionneuse-modal-title {
      font-family: Georgia, serif;
      font-size: 0.85rem;
      color: rgba(255,255,255,0.65);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: calc(100% - 140px);
    }
    .visionneuse-close-btn {
      display: inline-flex;
      align-items: center;
      gap: 0.35rem;
      padding: 0.3rem 0.75rem;
      border: 1px solid rgba(255,255,255,0.18);
      border-radius: 20px;
      background: transparent;
      color: rgba(255,255,255,0.75);
      font-family: inherit;
      font-size: 0.78rem;
      cursor: pointer;
      transition: background 0.15s, color 0.15s;
      flex-shrink: 0;
    }
    .visionneuse-close-btn:hover {
      background: rgba(255,255,255,0.1);
      color: #fff;
    }
    .visionneuse-iframe {
      flex: 1;
      border: none;
      width: 100%;
      display: block;
    }
    @media (max-width: 600px) {
      #visionneuse-overlay { padding: 0; }
      .visionneuse-modal { border-radius: 0; height: 100vh; }
    }

    /* ── Rendu dans le flux (site publié en iframe) ──────────────────── */
    .visionneuse-inline {
      display: flex;
      flex-direction: column;
      background: #1a1714;
      border: 1px solid #E3DED4;
      border-top: none;
      overflow: hidden;
      animation: visionneuse-fadein 0.18s ease;
    }
    .visionneuse-inline-frame {
      border: none;
      width: 100%;
      display: block;
      height: 720px;
    }
    @media (max-width: 900px) { .visionneuse-inline-frame { height: 560px; } }
    @media (max-width: 600px) { .visionneuse-inline-frame { height: 440px; } }
  `;
  document.head.appendChild(style);
}

// Exposer globalement (utile si appelé depuis d'autres scripts)
window.openVisionneuse  = openVisionneuse;
window.closeVisionneuse = closeVisionneuse;

function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}
function esc(s) {
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function truncate(s, n) {
  return s.length > n ? s.slice(0, n) + '…' : s;
}
function slugify(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/gi,'-').toLowerCase();
}

// ══════════════════════════════════════════
//  Démarrage différé
// ══════════════════════════════════════════
// Le catalogue (CSV volumineux) n'est chargé qu'à la première demande,
// déclenchée par l'ouverture de l'accordéon « Trouver un document ».
let inventaireStarted = false;
function startInventaire() {
  if (inventaireStarted) return;
  inventaireStarted = true;
  loadCSV();
}
window.startInventaire = startInventaire;