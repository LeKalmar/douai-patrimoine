#!/usr/bin/env node
/**
 * build-notices-syracuse.mjs
 * ────────────────────────────────────────────────────────────────────────────
 * Construit `data/notices-syracuse.json` : les notices UNIMARC à importer dans
 * Syracuse pour les pièces de `csv/inventaire.csv` qui n'y sont pas encore
 * (995$f vide, 930$g renseigné — même sous-ensemble que
 * `build-non-catalogues.mjs` : Manuscrits, Robaut, Objets). C'est le point de
 * départ de `notices-syracuse.html`, qui les affiche, les fait modifier (une à
 * une ou en lot) et produit le fichier MARC-XML à importer.
 *
 * Règles d'import Syracuse établies par essais le 2026-10-22/23 (traitement
 * GENERIQUE#RECO995_IMP, voir CLAUDE.md « Notices à importer dans Syracuse ») :
 *  - Le 001 est l'identifiant d'origine : c'est lui, et lui seul, qui permet
 *    de retrouver la notice pour la mettre à jour par un import suivant. Il ne
 *    doit JAMAIS changer → format RESERVE + 6 chiffres (demande de l'équipe :
 *    un identifiant commun à toute la réserve), attribué une fois pour toutes.
 *  - Le type de notice est fixé à la création, d'après le leader (positions
 *    6-7) : `bi` → MANU (vérifié par une création de test). Les autres codes
 *    viennent des notices exportées de Syracuse (IMAG = `km`, CART = `em`) ou
 *    sont supposés (OBJ = `rm`, aucun exemple dans l'export) — à vérifier par
 *    un import d'essai avant un envoi en masse.
 *  - L'exemplaire n'est créé que par un 995 ($k cote, $a BDP, $f code-barre).
 *    Les 915/920/921/930 d'une notice sont ignorés.
 *
 * Identifiants STABLES d'un build à l'autre : le script relit le fichier
 * qu'il a produit la fois précédente et garde le 001 de chaque ligne du
 * registre (clé `src` = Colonne1 + titre + rang en cas de doublon exact). Une
 * nouvelle ligne reçoit le numéro suivant ; une ligne disparue du registre
 * n'est plus produite (signalée dans le résumé). Les numéros ne sont jamais
 * réattribués.
 *
 * Codes-barres FICTIFS : 10 chiffres (les vrais en ont 7), « 99 » + le numéro
 * du 001 sur 8 chiffres (RESERVE000681 → 9900000681), pour qu'aucun ne puisse
 * entrer en collision avec un code-barre réel. Signalés comme tels dans la
 * note d'exemplaire (995$u) : à remplacer lors de la vraie exemplarisation.
 *
 * Format de sortie (compact — ~10 000 notices) :
 *   { generatedAt, source, nextNumber, records: [
 *       { id, src, leader, info:{fonds, emplacement, sousCategorie, numerise},
 *         f: [[tag, ind1+ind2, [code, valeur, code, valeur, …]], …] } ] }
 * `info` n'est jamais exporté vers Syracuse : contexte affiché dans l'outil.
 *
 * Aucune dépendance npm. Source locale committée (csv/inventaire.csv).
 * ────────────────────────────────────────────────────────────────────────────
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { parseCsvObjects } from './lib/csv.mjs';
import { devinerLangue } from './lib/langue-titre.mjs';

const INPUT = 'csv/inventaire.csv';
const OUTPUT = 'data/notices-syracuse.json';

const ID_PREFIX = 'RESERVE';
const ID_DIGITS = 6;
const BARCODE_PREFIX = '99';     // + 8 chiffres = 10 chiffres
const BARCODE_NOTE = 'Code-barre fictif (provisoire) — à remplacer lors de l\'exemplarisation';
const RCR_BIBLIOTHEQUE = 'BM DOUAI';

// Type Syracuse → leader. Même table que TYPES dans js/notices-syracuse.js.
const LEADERS = {
  MANU: '00000nbi0 2200000   4500',
  IMAG: '00000nkm0 2200000   4500',
  OBJ: '00000nrm0 2200000   4500',
  LIVR: '00000nam0 2200000   4500',
};
const TYPE_DU_REGISTRE = { MANU: 'MANU', ICO: 'IMAG', NUMI: 'OBJ' };
const MENTION_200B = { MANU: 'Texte manuscrit', IMAG: 'Image fixe', OBJ: 'Objet', LIVR: 'Texte imprimé' };
const ORDRE_FONDS = ['Manuscrits', 'Robaut', 'Objets', ''];

const SPREADSHEET_ERRORS = new Set(['#CHAMP!', '#REF!', '#N/A', '#VALEUR!', '#NOM?', '#NUL!', '#DIV/0!']);
function clean(v) {
  const s = (v || '').replace(/\s+/g, ' ').trim();
  return !s || SPREADSHEET_ERRORS.has(s) ? '' : s;
}

// 100$a, 36 positions : date de création, type de date + deux dates tirées
// de 210$d, puis les valeurs constantes de la notice de test acceptée par
// Syracuse (« |||y0frey0103    ba »).
function zone100(dateCreation, date210) {
  let type = 'u', d1 = '    ', d2 = '    ';
  const d = (date210 || '').replace(/[\[\]?]/g, '');
  let m;
  if ((m = d.match(/^(\d{1,2})xx$/i))) { type = 'f'; d1 = m[1].padStart(2, '0') + '00'; d2 = m[1].padStart(2, '0') + '99'; }
  else if ((m = d.match(/^(\d{3})x$/i))) { type = 'f'; d1 = m[1] + '0'; d2 = m[1] + '9'; }
  else if ((m = d.match(/^(\d{4})$/))) { type = 'd'; d1 = m[1]; }
  else if ((m = d.match(/^(X{0,3}(?:IX|IV|V?I{0,3}))e/i)) && m[1]) {
    const siecle = romanToInt(m[1]);
    if (siecle) { type = 'f'; d1 = String(siecle - 1).padStart(2, '0') + '00'; d2 = String(siecle - 1).padStart(2, '0') + '99'; }
  }
  return dateCreation + type + d1 + d2 + '|||y0frey0103    ba';
}
function intToRoman(n) {
  const t = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let s = '';
  for (const [v, r] of t) while (n >= v) { s += r; n -= v; }
  return s;
}

// 210$d en toutes lettres (demande de l'équipe, 2026-10-23) : « [8xx] » →
// « IXe siècle », « [12xx] - [13xx] » → « XIIIe siècle - XIVe siècle »,
// « Xve » → « XVe siècle ». Un « [8xx] » collé à une lettre (« X[8xx] », 27
// lignes du registre, sens incertain) est laissé tel quel. 100$a est calculé
// sur la valeur d'origine du registre.
function dateEnSiecles(date) {
  let s = date.replace(/(^|[^A-Za-z\d[])\[?(\d{1,2})xx\]?(?![\dA-Za-z])/gi,
    (_, avant, n) => `${avant}${intToRoman(Number(n) + 1)}e siècle`);
  s = s.replace(/\b([IVX]+)e(?![\w])(?! siècle)/gi, (_, r) => `${r.toUpperCase()}e siècle`);
  return s.replace(/\b([IVX]+)e siècle-([IVX]+)e siècle\b/g, '$1e-$2e siècle');
}
function romanToInt(s) {
  const v = { I: 1, V: 5, X: 10 };
  let n = 0;
  const u = s.toUpperCase();
  for (let i = 0; i < u.length; i++) {
    const a = v[u[i]], b = v[u[i + 1]] || 0;
    n += a < b ? -a : a;
  }
  return n;
}

// « Virnot (Charles-Ignace) » → $a Virnot $b Charles-Ignace (forme nom, ind2 1)
// « Bède (Le vénérable) »     → $a Bède $c Le vénérable (épithète)
// « Walafride Strabus »       → $a tel quel (forme prénom, ind2 0)
function zone700(nom, prenom) {
  if (!nom) return null;
  if (prenom) return ['700', ' 1', ['a', nom, 'b', prenom, '4', '070']];
  const m = nom.match(/^(.+?)\s*\(([^)]+)\)$/);
  if (m) {
    const epithete = /^(le|la|les|l'|saint|sainte|dit|dite)\b/i.test(m[2]) || /^[a-zà-ÿ]/.test(m[2]);
    return ['700', ' 1', ['a', m[1], epithete ? 'c' : 'b', m[2], '4', '070']];
  }
  return ['700', ' 0', ['a', nom, '4', '070']];
}

// Cote SANS espace (demande de l'équipe, 2026-10-23) : Syracuse coupe 995$k à
// l'espace en cote 1 / cote 2, et la réserve n'a pas de cote 2. « Ms 681 » →
// « Ms681 », « Ms 1764-019 bis » → « Ms1764-019bis », « Ms 362 Tome I » →
// « Ms362TomeI ». 64 lignes du registre ont une description collée à la cote
// (« Ms 1829-1 LAS à Edouard Gautier d'Agoty… ») : seule la cote est gardée
// (préfixe + numéro, + bis/ter ou Tome N), le reste devient le titre s'il
// n'y en a pas, une note 300 sinon.
function splitCote(raw) {
  const t = raw.split(/\s+/);
  let n = t.length;
  if (t.length > 2 && /^(ms|d)$/i.test(t[0])) {
    n = 2;
    if (/^(bis|ter|quater)\.?$/i.test(t[2])) n = 3;
    else if (/^tome$/i.test(t[2]) && t[3] && /^[IVXLC]+$/i.test(t[3])) n = 4;
  }
  return { cote: t.slice(0, n).join('').replace(/[.,;:]+$/, ''), reste: t.slice(n).join(' ') };
}

function buildRecord(row, id, dateCreation) {
  const { cote, reste } = splitCote(clean(row['930$g']));
  const fonds = clean(row['930$e']);
  const type = TYPE_DU_REGISTRE[clean(row['200$b']).toUpperCase()] || (fonds === 'Objets' ? 'OBJ' : fonds ? 'MANU' : 'LIVR');
  const titre = clean(row['200$a']) || reste || cote;
  const date = clean(row['210$d']);
  const f = [];

  f.push(['100', '  ', ['a', zone100(dateCreation, date)]]);
  // Langue : celle du registre si elle y est (21 lignes), sinon devinée
  // d'après le titre (scripts/lib/langue-titre.mjs) — jamais pour un objet,
  // ni quand le « titre » n'est que la cote. Une langue devinée est notée
  // dans info.langueDevinee : la page la signale « à vérifier ».
  const langueRegistre = clean(row['101$a']);
  const devinee = !langueRegistre && type !== 'OBJ' && titre !== cote ? devinerLangue(titre) : null;
  const langue = langueRegistre || (devinee && devinee.code);
  if (langue) f.push(['101', '0 ', ['a', langue]]);
  f.push(['102', '  ', ['a', 'FR']]);
  f.push(['200', '1 ', ['a', titre, 'b', MENTION_200B[type]]]);
  if (date) f.push(['210', '  ', ['d', dateEnSiecles(date)]]);
  const importance = clean(row['215$b']);
  const dimensions = clean(row['215$d']);
  if (importance || dimensions) f.push(['215', '  ', [...(importance ? ['a', importance] : []), ...(dimensions ? ['d', dimensions] : [])]]);
  f.push(['300', '  ', ['a', cote]]);
  if (reste && clean(row['200$a'])) f.push(['300', '  ', ['a', 'Mention du registre : ' + reste]]);
  // 215$a du registre = folio de départ d'une partie dans son volume (« f. 113 »)
  const folio = clean(row['215$a']);
  if (folio) f.push(['300', '  ', ['a', 'Emplacement dans le volume : ' + folio]]);
  for (const sujet of [clean(row['930$e_11']), clean(row['930$e_12'])].filter(Boolean)) {
    for (const s of sujet.split(/\s*;\s*/).filter(Boolean)) f.push(['610', '  ', ['a', s]]);
  }
  const auteur = zone700(clean(row['700$a']), clean(row['700$b']));
  if (auteur) f.push(auteur);
  f.push(['801', ' 1', ['a', 'FR', 'b', RCR_BIBLIOTHEQUE, 'c', dateCreation]]);
  const lien = clean(row['lien_num']);
  if (/^https:\/\//.test(lien)) f.push(['856', '  ', ['u', lien]]);
  const num = Number(id.slice(ID_PREFIX.length));
  f.push(['995', '  ', [
    'k', cote,
    'a', 'BDP',
    'f', BARCODE_PREFIX + String(num).padStart(8, '0'),
    'r', '',
    'o', '',
    'q', '',
    'u', BARCODE_NOTE,
  ]]);

  const emplacement = [row.travee, row.colonne, row.etage].map(clean).filter(Boolean).join(' · ');
  return {
    id,
    leader: LEADERS[type],
    info: {
      fonds: fonds || '(sans fonds)',
      emplacement: emplacement || null,
      sousCategorie: clean(row['930$e_11']) || null,
      numerise: clean(row.num) === 'x' || /^https:\/\//.test(lien),
      ...(devinee ? { langueDevinee: devinee.code, langueIndice: devinee.indice } : {}),
    },
    f,
  };
}

function main() {
  if (!existsSync(INPUT)) { console.error(`✖ ${INPUT} introuvable.`); process.exit(1); }
  const rows = parseCsvObjects(readFileSync(INPUT, 'utf8'), { delimiter: ';' })
    .filter(r => !clean(r['995$f']) && clean(r['930$g']));

  // Clé stable de chaque ligne du registre.
  const seen = new Map();
  for (const r of rows) {
    const base = clean(r.Colonne1) + '|' + clean(r['200$a'] || r.Colonne2);
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    r._src = n > 1 ? base + '|' + n : base;
  }

  // Ordre de première attribution : par fonds, puis ordre du registre.
  const rang = f => { const i = ORDRE_FONDS.indexOf(f); return i === -1 ? ORDRE_FONDS.length : i; };
  rows.forEach((r, i) => { r._i = i; });
  rows.sort((a, b) => rang(clean(a['930$e'])) - rang(clean(b['930$e'])) || a._i - b._i);

  const previous = existsSync(OUTPUT) ? JSON.parse(readFileSync(OUTPUT, 'utf8')) : null;
  const idBySrc = new Map((previous?.records || []).map(r => [r.src, r.id]));
  let nextNumber = previous?.nextNumber || 1;
  const dateCreation = new Date().toISOString().slice(0, 10).replace(/-/g, '');

  const used = new Set();
  let nouveaux = 0;
  const records = rows.map(r => {
    let id = idBySrc.get(r._src);
    if (!id) {
      id = ID_PREFIX + String(nextNumber++).padStart(ID_DIGITS, '0');
      nouveaux++;
    }
    used.add(r._src);
    return { ...buildRecord(r, id, dateCreation), src: r._src };
  });
  const disparus = (previous?.records || []).filter(r => !used.has(r.src));

  writeFileSync(OUTPUT, JSON.stringify({
    generatedAt: new Date().toISOString(),
    source: INPUT,
    nextNumber,
    records,
  }));

  const parType = {};
  for (const r of records) parType[r.leader.slice(6, 8)] = (parType[r.leader.slice(6, 8)] || 0) + 1;
  console.log(`✔ ${OUTPUT} : ${records.length} notices (${nouveaux} nouveaux identifiants, prochain : ${ID_PREFIX}${String(nextNumber).padStart(ID_DIGITS, '0')})`);
  console.log('  leaders :', parType);
  const langues = {};
  for (const r of records) if (r.info.langueDevinee) langues[r.info.langueDevinee] = (langues[r.info.langueDevinee] || 0) + 1;
  console.log('  langues devinées (à vérifier) :', langues);
  if (disparus.length) console.log(`  ⚠ ${disparus.length} ligne(s) du build précédent absentes du registre (non produites) :`, disparus.slice(0, 10).map(r => r.id).join(', '));
}

main();
