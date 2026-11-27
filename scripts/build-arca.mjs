#!/usr/bin/env node
/**
 * build-arca.mjs — relève les manuscrits de Douai numérisés par l'IRHT
 * (bibliothèque numérique ARCA) → data/arca-douai.json.
 *
 *   npm run build:arca            (relevé complet, ~15 min la première fois)
 *   npm run build:arca -- --limit 40   (essai sur les 40 premiers)
 *
 * D'où viennent les données (vérifié le 2026-11-27) :
 * - ARCA n'a pas de liste lisible par bibliothèque : sa recherche par cote est
 *   en JavaScript, et ses collections IIIF (arca.irht.cnrs.fr/315556101/
 *   collection.json) renvoient une page anti-robot.
 * - L'index IIIF de Biblissima liste, lui, les manuscrits ARCA de Douai
 *   (« Douai. Bibliothèque municipale, Ms. 34 », ~956 entrées), 20 par page,
 *   avec le manifeste IIIF de chacun (api.irht.cnrs.fr/ark:/63955/f…/manifest.json).
 * - L'ark du manifeste n'est PAS celui de la notice ARCA (arca.irht.cnrs.fr/
 *   ark:/63955/f… répond 404). La notice ARCA est donnée dans le manifeste,
 *   métadonnée « Source images » (ark:/63955/md…). D'où une lecture de chaque
 *   manifeste.
 *
 * Politesse : une requête à la fois, 2 s d'écart (à 1 s, le serveur de l'IRHT
 * a cessé de répondre après ~240 manifestes le 2026-11-27) ; arrêt après 5
 * échecs d'affilée, écriture tous les 50 manifestes. Les manifestes déjà lus au
 * relevé précédent ne sont pas relus (data/arca-douai.json fait cache) : un
 * second passage ne lit que la liste Biblissima et les nouveaux manuscrits.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'data', 'arca-douai.json');
const LIST_URL = 'https://iiif.biblissima.fr/collections/search?collection=Arca'
  + '&library=Biblioth%C3%A8que+Marceline+Desbordes-Valmore+de+Douai&from=';
const PAGE = 20;
const SPACING_MS = 2000;
const MAX_CONSECUTIVE_ERRORS = 5;
const UA = 'Mozilla/5.0 (compatible; reserve-patrimoniale-douai/1.0)';

const args = process.argv.slice(2);
const limitIdx = args.indexOf('--limit');
const LIMIT = limitIdx >= 0 ? Number(args[limitIdx + 1]) : Infinity;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let lastCall = 0;
async function politeFetch(url) {
  const wait = lastCall + SPACING_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastCall = Date.now();
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': UA } });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (text.includes('sentinel-guard-page')) throw new Error('page anti-robot de l\'IRHT');
      return text;
    } catch (e) {
      if (attempt >= 3) throw new Error(`${url} : ${e.message}`);
      await sleep(5000 * attempt);
    }
  }
}

const decodeHtml = (s) => s
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>');

const ROMAN = { I: 1, V: 5, X: 10, L: 50, C: 100 };
function romanToInt(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const v = ROMAN[s[i]], next = ROMAN[s[i + 1]] || 0;
    n += v < next ? -v : v;
  }
  return n;
}

/** « Douai. Bibliothèque municipale, Ms. 17 (tome XI) » → {num:'17', tome:11} */
export function parseShelfmark(s) {
  const m = /Ms\.?\s*(\d+)\s*([a-z]|bis|ter)?\b(?:\s*\((?:tome|t\.|vol\.?|volume)\s*([IVXLC]+|\d+)\))?/i.exec(s || '');
  if (!m) return null;
  const num = String(Number(m[1])) + (m[2] ? m[2].toLowerCase() : '');
  let tome = null;
  if (m[3]) tome = /^\d+$/.test(m[3]) ? Number(m[3]) : romanToInt(m[3].toUpperCase());
  return { num, tome };
}

function metaValue(manifest, label) {
  const e = (manifest.metadata || []).find(x => (x.label || '').toLowerCase() === label.toLowerCase());
  const v = e && e.value;
  return typeof v === 'string' ? decodeHtml(v).trim() : '';
}

async function readList() {
  const out = [];
  let total = Infinity;
  for (let from = 0; from < total && out.length < LIMIT; from += PAGE) {
    const html = await politeFetch(LIST_URL + from + '&');
    if (total === Infinity) {
      const m = /Desbordes-Valmore de Douai\s*<[^>]*>\s*(\d[\d\s]*)/.exec(html)
             || /(\d+)\s*(?:results|résultats)/i.exec(html);
      total = m ? Number(m[1].replace(/\s/g, '')) : 5000;
    }
    const re = /data-thumbnail="([^"]*)"\s+data-shelfmark="([^"]*)"\s+data-manifest="([^"]*)"/g;
    let m, n = 0;
    while ((m = re.exec(html))) {
      n++;
      out.push({ thumbnail: decodeHtml(m[1]), shelfmark: decodeHtml(m[2]), manifest: decodeHtml(m[3]) });
    }
    process.stdout.write(`\rListe Biblissima : ${out.length} / ${total === 5000 ? '?' : total}`);
    if (n === 0) break;
  }
  process.stdout.write('\n');
  return out.slice(0, LIMIT);
}

function entryOf(it, info) {
  const parsed = parseShelfmark(it.shelfmark);
  return {
    shelfmark: it.shelfmark,
    num: parsed ? parsed.num : null,
    tome: parsed ? parsed.tome : null,
    arca: info.arca || null,
    manifest: it.manifest,
    thumbnail: it.thumbnail,
    numerisation: info.numerisation || '',
    titre: info.titre || '',
    datation: info.datation || '',
  };
}

function writeResult(items, errors, prevCount, partial) {
  // Une seule entrée par manuscrit ARCA ; tri par numéro puis tome.
  const seen = new Set();
  const uniq = items.filter(i => {
    const k = i.arca || i.manifest;
    if (seen.has(k)) return false;
    seen.add(k); return true;
  }).sort((a, b) => (parseInt(a.num) || 0) - (parseInt(b.num) || 0)
    || String(a.num).localeCompare(String(b.num)) || (a.tome || 0) - (b.tome || 0));
  const result = {
    generatedAt: new Date().toISOString(),
    source: 'Index IIIF Biblissima (collection Arca) + manifestes api.irht.cnrs.fr',
    complete: !partial,
    count: uniq.filter(i => i.arca).length,
    listed: uniq.length,
    unparsed: uniq.filter(i => !i.num).map(i => i.shelfmark),
    errors,
    items: uniq,
  };
  if (result.count < prevCount) {
    console.error(`\nRelevé en recul : ${result.count} manuscrits liés contre ${prevCount} au précédent — fichier non écrit.`);
    return false;
  }
  writeFileSync(OUT, JSON.stringify(result, null, 1) + '\n');
  return result;
}

async function main() {
  const prev = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : { items: [] };
  const cache = new Map((prev.items || []).filter(i => i.arca).map(i => [i.manifest, i]));
  const prevCount = cache.size;

  const list = await readList();
  const items = [];
  const errors = [];
  let read = 0, consecutive = 0, stopped = false;
  for (const [i, it] of list.entries()) {
    let info = cache.get(it.manifest);
    if (!info && !stopped) {
      try {
        const man = JSON.parse(await politeFetch(it.manifest));
        read++; consecutive = 0;
        const src = metaValue(man, 'Source images') || metaValue(man, 'Source métadonnées');
        const ark = /ark:\/63955\/md[0-9a-z]+/.exec(src);
        const label = typeof man.label === 'string' ? man.label : '';
        info = {
          arca: ark ? `https://arca.irht.cnrs.fr/${ark[0]}` : null,
          numerisation: (/\(([^)]+)\)\s*$/.exec(label) || [])[1] || '',
          titre: metaValue(man, 'Auteur, titre, oeuvre'),
          datation: metaValue(man, 'Datation'),
        };
      } catch (e) {
        errors.push({ shelfmark: it.shelfmark, error: e.message });
        if (++consecutive >= MAX_CONSECUTIVE_ERRORS) {
          stopped = true;
          console.error(`\n${consecutive} échecs d'affilée (${e.message}) — arrêt ; relancer plus tard pour reprendre.`);
        }
      }
    }
    items.push(entryOf(it, info || {}));
    if (read && read % 50 === 0 && consecutive === 0 && !stopped) writeResult(items, errors, prevCount, true);
    if (!stopped) process.stdout.write(`\rManifestes : ${i + 1} / ${list.length} (${read} lus, ${errors.length} erreurs)`);
  }
  process.stdout.write('\n');
  const result = writeResult(items, errors, prevCount, stopped || errors.length > 0);
  if (!result) process.exit(1);
  console.log(`${result.count} / ${result.listed} manuscrits liés à ARCA → data/arca-douai.json`
    + (result.complete ? '' : ' — relevé incomplet, relancer npm run build:arca pour compléter'));
}

main().catch(e => { console.error(e.message); process.exit(1); });
