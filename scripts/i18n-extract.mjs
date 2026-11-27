#!/usr/bin/env node
/**
 * Relève les textes français de l'interface et les range dans i18n/en.json,
 * prêts à être traduits (voir js/i18n.js pour le fonctionnement côté page).
 *
 *   npm run i18n:extract                       → pages publiques par défaut
 *   npm run i18n:extract -- recolement.html …  → pages données
 *   npm run i18n:extract -- --merge fichier.json
 *        ajoute les textes collectés dans le navigateur (?i18n=collect puis
 *        rpI18n.downloadMissing()) : textes produits par le JavaScript,
 *        invisibles dans le HTML.
 *
 * Ne supprime ni ne modifie jamais une traduction existante : seules les clés
 * absentes sont ajoutées, avec une valeur vide (= à traduire). Les textes de
 * <script>/<style>, et ceux des éléments translate="no" ou data-i18n-skip,
 * sont ignorés — comme dans js/i18n.js.
 *
 * Zéro dépendance : petit découpage du HTML par expressions régulières,
 * suffisant pour les pages du site (pas un parseur HTML général).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DICT = path.join(ROOT, 'i18n', 'en.json');
const DEFAULT_PAGES = ['index.html', 'inventaire.html', 'histoire-du-livre.html', 'visionneuse.html'];
const ATTRS = ['placeholder', 'title', 'aria-label', 'alt', 'data-tooltip'];
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const HAS_LETTER = /[A-Za-zÀ-ÿ]/;

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘',
  rdquo: '”', ldquo: '“', laquo: '«', raquo: '»', hellip: '…', mdash: '—', ndash: '–',
  eacute: 'é', egrave: 'è', ecirc: 'ê', agrave: 'à', acirc: 'â', ccedil: 'ç', ocirc: 'ô',
  ucirc: 'û', ugrave: 'ù', icirc: 'î', iuml: 'ï', euml: 'ë', middot: '·', copy: '©', rarr: '→', larr: '←'
};
function decode(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return NAMED[e.toLowerCase()] ?? m;
  });
}
const norm = (s) => s.replace(/\s+/g, ' ').trim();

function attrsOf(tag) {
  const out = {};
  const re = /([:\w-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))|([:\w-]+)(?=[\s/>])/g;
  let m;
  const body = tag.replace(/^<\/?[\w-]+/, '');
  while ((m = re.exec(body))) {
    if (m[1]) out[m[1].toLowerCase()] = decode(m[3] ?? m[4] ?? m[5] ?? '');
    else if (m[6]) out[m[6].toLowerCase()] = '';
  }
  return out;
}

function extract(html) {
  const found = new Set();
  const add = (s) => { const k = norm(decode(s)); if (k && HAS_LETTER.test(k)) found.add(k); };
  const TOKEN = /<!--[\s\S]*?-->|<(script|style|noscript|textarea|pre|code|svg)\b[^>]*>[\s\S]*?<\/\1\s*>|<!DOCTYPE[^>]*>|<\/?[a-zA-Z][^>]*>|[^<]+/gi;
  let skipTag = null, skipDepth = 0, m;
  while ((m = TOKEN.exec(html))) {
    const tok = m[0];
    if (tok.startsWith('<!--') || /^<!DOCTYPE/i.test(tok)) continue;
    if (m[1]) {
      // <title> n'est pas dans la liste : on ne saute que les blocs de code.
      continue;
    }
    if (tok[0] === '<') {
      const name = (/^<\/?([\w-]+)/.exec(tok) || [])[1]?.toLowerCase();
      const closing = tok[1] === '/';
      if (skipTag) {
        if (name === skipTag && !VOID.has(name)) skipDepth += closing ? -1 : (tok.endsWith('/>') ? 0 : 1);
        if (skipDepth <= 0) skipTag = null;
        continue;
      }
      if (closing) continue;
      const a = attrsOf(tok);
      if (a.translate === 'no' || 'data-i18n-skip' in a) {
        if (!VOID.has(name) && !tok.endsWith('/>')) { skipTag = name; skipDepth = 1; }
        continue;
      }
      for (const k of ATTRS) if (a[k]) add(a[k]);
      if (name === 'meta' && a.name === 'description' && a.content) add(a.content);
      if (name === 'input' && /^(button|submit|reset)$/i.test(a.type || '') && a.value) add(a.value);
      continue;
    }
    if (!skipTag) add(tok);
  }
  return found;
}

/* ---------- Arguments ---------- */
const args = process.argv.slice(2);
const mergeFiles = [];
const pages = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--merge') mergeFiles.push(args[++i]);
  else pages.push(args[i]);
}
if (!pages.length && !mergeFiles.length) pages.push(...DEFAULT_PAGES);

/* ---------- Dictionnaire existant ---------- */
let dict = { strings: {}, patterns: [] };
if (fs.existsSync(DICT)) dict = JSON.parse(fs.readFileSync(DICT, 'utf8'));
dict.strings ||= {};
dict.patterns ||= [];
const existing = new Set(Object.keys(dict.strings).map(norm));
dict.patterns.forEach((p) => p?.fr && existing.add(norm(p.fr)));

let added = 0;
const addKey = (k, origin) => {
  if (existing.has(k)) return;
  existing.add(k);
  dict.strings[k] = '';
  added++;
  perSource[origin] = (perSource[origin] || 0) + 1;
};
const perSource = {};

for (const p of pages) {
  const file = path.resolve(ROOT, p);
  if (!fs.existsSync(file)) { console.warn(`  ! ${p} introuvable, ignoré`); continue; }
  for (const k of extract(fs.readFileSync(file, 'utf8'))) addKey(k, p);
}
for (const f of mergeFiles) {
  const data = JSON.parse(fs.readFileSync(path.resolve(f), 'utf8'));
  for (const k of Object.keys(data.strings || data)) {
    const key = norm(k);
    if (key && HAS_LETTER.test(key)) addKey(key, path.basename(f));
  }
}

/* ---------- Écriture ---------- */
// Clés triées, pour des diffs lisibles d'un relevé à l'autre.
const sorted = {};
for (const k of Object.keys(dict.strings).sort((a, b) => a.localeCompare(b, 'fr'))) sorted[k] = dict.strings[k];
const out = { _info: dict._info, strings: sorted, patterns: dict.patterns };
if (!out._info) delete out._info;
fs.mkdirSync(path.dirname(DICT), { recursive: true });
fs.writeFileSync(DICT, JSON.stringify(out, null, 2) + '\n');

const total = Object.keys(sorted).length;
const done = Object.values(sorted).filter(Boolean).length;
console.log(`i18n/en.json : ${added} nouveau(x) texte(s)`);
for (const [src, n] of Object.entries(perSource)) console.log(`  + ${n}  ${src}`);
console.log(`Total : ${total} textes, ${done} traduits, ${total - done} à traduire.`);
