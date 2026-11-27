#!/usr/bin/env node
/**
 * build-manuscrits-ead.mjs — description pièce par pièce des manuscrits,
 * tirée des inventaires EAD du Catalogue collectif de France (CCFr)
 * → data/manuscrits-ead.json (à committer).
 *
 *   npm run build:manuscrits-ead
 *
 * Sources : data/xml/ead/*.xml (gitignoré, comme tout data/xml/), exports EAD
 * 2002 du CCFr déposés à la main :
 *   - FRCGMBPF-591786101-01a : Catalogue général des manuscrits, tome VI
 *     (Douai, Ms 1 à ~1239) — prendre la « Last_publication » ;
 *   - FRCGMBPF-591786101-02a : tome XLI (supplément) ;
 *   - FRCGMNOV-591786101-* : inventaires récents (fonds Valmore 1 à 4,
 *     supplément au CGM…). Un fichier sans composant (inventaire en cours
 *     dans TAPIR) est simplement ignoré.
 * Si deux fichiers portent le même identifiant EAD, seul le plus récent
 * (date de modification) est lu.
 *
 * Deux façons de décrire un volume dans ces fichiers :
 *   - CGM : <c otherlevel="notice"> (unitid numéro_de_notice = « 6 » → Ms 6)
 *     avec ses textes en <c otherlevel="sous-notice"> (unitid division
 *     « 2° (Fol. 134 v°) »), parfois sur deux niveaux ;
 *   - inventaires Valmore : composants à unitid type="cote" (« Ms 1063 »),
 *     dont les enfants sont les volumes (« Ms 1063-1 ») puis les pièces à
 *     cote + folio (« Ms 1063-1 f.3v »).
 * Dans les deux cas : un volume = un composant qui a une cote ; ses pièces =
 * ses composants enfants, dans l'ordre du fichier (deux niveaux gardés).
 *
 * Sortie : { generatedAt, sources:[…], volumes: { <clé de cote>: {…} } }.
 * La clé est calculée par coteKey() — même fonction recopiée dans
 * js/inventaire-page.js (msCoteKey), à changer ensemble.
 */
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseXml, kids, kid, textOf, clean } from './lib/ead.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'data', 'xml', 'ead');
const OUT = join(ROOT, 'data', 'manuscrits-ead.json');
const MAX_NOTE = 400;

const ROMAN = { i: 1, v: 5, x: 10, l: 50, c: 100 };
function romanToInt(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const v = ROMAN[s[i]], next = ROMAN[s[i + 1]] || 0;
    n += v < next ? -v : v;
  }
  return n;
}

/**
 * « Ms 1764-019 bis » → « 1764-19 bis » ; « Ms 362 Tome I » → « 362 t1 » ;
 * « Ms 1063-1 f.3v » → « 1063-1 » (le folio n'appartient pas à la cote du
 * volume). null si ce n'est pas une cote de manuscrit.
 */
export function coteKey(cote) {
  const s = clean(cote).toLowerCase().replace(/^ms\.?\s*/, '');
  const m = /^(\d+(?:\s*-\s*\d+)*)\s*(bis|ter|quater|[a-z](?![a-z.]))?(?:\s*[-,]?\s*(?:tome|t\.|vol\.?|volume)\s*([ivxlc]+|\d+)\b)?/.exec(s);
  if (!m || !/^ms/i.test(clean(cote))) return null;
  const num = m[1].split(/\s*-\s*/).map(x => String(Number(x))).join('-');
  const tome = m[3] ? (/^\d+$/.test(m[3]) ? Number(m[3]) : romanToInt(m[3])) : null;
  return num + (m[2] ? ' ' + m[2] : '') + (tome ? ' t' + tome : '');
}

/** Folio de départ, pour l'affichage : « (Fol. 134 v°) » → « f. 134v ». */
function folioOf(s) {
  const m = /(?:fol\.?|f\.|folio)\s*(\d+)\s*(bis)?\s*(r|v)?/i.exec(s || '');
  return m ? `f. ${m[1]}${m[2] ? ' bis' : ''}${m[3] ? m[3].toLowerCase() : ''}` : '';
}

const short = (s, n = MAX_NOTE) => { s = clean(s); return s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : s; };

function physOf(did) {
  const pd = kid(did, 'physdesc');
  const out = {};
  if (!pd) return out;
  for (const f of kids(pd, 'physfacet')) {
    const t = clean(textOf(f));
    if (!t) continue;
    if (f.attrs.type === 'support') out.support = t;
    else if (f.attrs.type === 'reliure') out.reliure = t;
  }
  const ext = clean(kids(pd, 'extent').map(textOf).join(', '));
  if (ext) out.etendue = ext;
  const dim = clean(kids(pd, 'dimensions').map(textOf).join(', '));
  if (dim) out.dimensions = dim;
  return out;
}

function noteOf(c) {
  const sc = kid(c, 'scopecontent');
  return sc ? short(textOf(sc)) : '';
}

function idOf(c) {
  const did = kid(c, 'did');
  const ids = kids(did, 'unitid');
  const lv = c.attrs.otherlevel || c.attrs.level;
  const num = ids.find(u => u.attrs.type === 'numéro_de_notice');
  if (num) return { cote: 'Ms ' + clean(textOf(num)), lv };
  const cote = ids.find(u => u.attrs.type === 'cote');
  if (cote) return { cote: clean(textOf(cote)), lv };
  const div = ids.find(u => u.attrs.type === 'division');
  return { division: div ? clean(textOf(div)) : '', lv };
}

/** Une pièce (enfant d'un volume), avec ses propres enfants si depth > 0. */
function partOf(c, depth) {
  const did = kid(c, 'did');
  const id = idOf(c);
  const ref = id.division || id.cote || '';
  const p = {};
  if (ref) p.ref = ref;
  const titre = clean(textOf(kid(did, 'unittitle')));
  if (titre) p.titre = short(titre, 600);
  const folio = folioOf(ref);
  if (folio) p.folio = folio;
  const date = clean(textOf(kid(did, 'unitdate')));
  if (date) p.date = date;
  const ph = physOf(did);
  if (ph.etendue) p.etendue = ph.etendue;
  const note = noteOf(c);
  if (note) p.note = note;
  const sub = kids(c, 'c');
  if (sub.length && depth > 0) p.parties = sub.map(s => partOf(s, depth - 1));
  else if (sub.length) p.nbParties = sub.length;
  return p;
}

function volumeOf(c, source) {
  const did = kid(c, 'did');
  const id = idOf(c);
  const v = { cote: id.cote, source };
  const titre = clean(textOf(kid(did, 'unittitle')));
  if (titre) v.titre = short(titre, 600);
  const date = clean(textOf(kid(did, 'unitdate')));
  if (date) v.date = date;
  const langs = [...new Set(kids(kid(did, 'langmaterial'), 'language').map(l => clean(textOf(l))).filter(Boolean))];
  if (langs.length) v.langue = langs.join(', ');
  Object.assign(v, physOf(did));
  const anc = kids(did, 'unitid').find(u => u.attrs.type === 'ancienne_cote');
  if (anc) v.ancienneCote = clean(textOf(anc));
  const prov = kids(c, 'note').find(n => n.attrs.type === 'provenance') || kid(c, 'custodhist') || kid(c, 'acqinfo');
  if (prov) v.provenance = short(textOf(prov), 300);
  const note = noteOf(c);
  if (note) v.note = note;
  const parts = kids(c, 'c');
  if (parts.length) v.parties = parts.map(p => partOf(p, 1));
  return v;
}

function deepCount(parts) {
  return (parts || []).reduce((n, p) => n + 1 + (p.nbParties || 0) + deepCount(p.parties), 0);
}

function readSources() {
  if (!existsSync(SRC)) throw new Error(`Dossier absent : ${SRC} (y déposer les exports EAD du CCFr)`);
  const files = readdirSync(SRC).filter(f => f.toLowerCase().endsWith('.xml'))
    .map(f => ({ f, path: join(SRC, f), mtime: statSync(join(SRC, f)).mtimeMs }));
  const byId = new Map();
  for (const file of files) {
    const head = readFileSync(file.path, 'utf8').slice(0, 4000);
    const id = (/<eadid[^>]*identifier="([^"]+)"/.exec(head) || [])[1] || file.f;
    const prev = byId.get(id);
    if (!prev || prev.mtime < file.mtime) byId.set(id, { ...file, id });
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function main() {
  const volumes = {};
  const sources = [];
  const conflicts = [];
  for (const src of readSources()) {
    const root = parseXml(readFileSync(src.path, 'utf8'));
    const ead = kid(root, 'ead');
    const title = clean(textOf(kid(kid(kid(kid(ead, 'eadheader'), 'filedesc'), 'titlestmt'), 'titleproper')));
    let count = 0;
    const walk = (n) => {
      for (const c of kids(n)) {
        if (c.tag !== 'c') { walk(c); continue; }
        const id = idOf(c);
        const key = id.cote ? coteKey(id.cote) : null;
        // Un volume n'a d'intérêt ici que s'il apporte des pièces, ou une
        // description de notice du CGM (date, support, reliure, provenance).
        if (key && (kids(c, 'c').length || id.lv === 'notice')) {
          const v = volumeOf(c, title);
          const prev = volumes[key];
          if (prev) {
            // Même cote dans deux inventaires (ex. Ms 1063 : résumé dans le CGM,
            // détaillé pièce par pièce dans l'inventaire Valmore) : on garde
            // le plus détaillé, en complétant la description matérielle.
            const keep = deepCount(v.parties) > deepCount(prev.parties) ? v : prev;
            const other = keep === v ? prev : v;
            for (const f of ['date', 'langue', 'support', 'reliure', 'etendue', 'dimensions', 'ancienneCote', 'provenance', 'titre']) {
              if (!keep[f] && other[f]) keep[f] = other[f];
            }
            volumes[key] = keep;
            conflicts.push({ key, garde: keep.source, ecarte: other.source });
          } else volumes[key] = v;
          count++;
        }
        walk(c);
      }
    };
    walk(ead);
    sources.push({ fichier: src.f, identifiant: src.id, titre: title, volumes: count });
    console.log(`  · ${src.f} — ${title} : ${count} volume(s)`);
  }
  const keys = Object.keys(volumes);
  const result = {
    generatedAt: new Date().toISOString(),
    sources,
    count: keys.length,
    avecPieces: keys.filter(k => (volumes[k].parties || []).length >= 2).length,
    conflicts,
    volumes,
  };
  writeFileSync(OUT, JSON.stringify(result) + '\n');
  console.log(`${result.count} volumes (${result.avecPieces} avec au moins 2 pièces) → data/manuscrits-ead.json`
    + (conflicts.length ? ` — ${conflicts.length} cote(s) décrite(s) dans deux fichiers` : ''));
}

main();
