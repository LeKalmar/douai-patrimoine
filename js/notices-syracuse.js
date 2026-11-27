/* ============================================================================
   js/notices-syracuse.js — script de notices-syracuse.html

   Préparation des notices UNIMARC à importer dans Syracuse (Manuscrits,
   Robaut, Objets de csv/inventaire.csv). Voir CLAUDE.md, « Notices à importer
   dans Syracuse », pour les règles d'import qui justifient les verrous.

   Données :
   - SOURCE  : data/notices-syracuse.json (scripts/build-notices-syracuse.mjs),
               jamais modifié par la page.
   - TRAVAIL : IndexedDB `rp_notices_syracuse`, sur CE poste uniquement
               (choix de l'équipe) — notices modifiées ou ajoutées, statuts
               d'envoi, historique des modifications en lot. Sauvegarde/
               restauration par fichier dans l'onglet « Sauvegarde ».

   Forme d'une notice : { id, leader, info, f:[[tag, ind1+ind2, [code, valeur,
   code, valeur…]]] } — le 001 est `id`, pas une zone de `f`.
   ========================================================================== */
(function () {
  'use strict';

  const $ = sel => document.querySelector(sel);
  const esc = s => rpUI.esc(s);
  const fmtN = n => rpUI.fmt.n(n);

  /* ── Constantes métier ─────────────────────────────────────────────── */
  const ID_PREFIX = 'RESERVE';
  const ID_DIGITS = 6;
  const BARCODE_PREFIX = '99';
  const BARCODE_NOTE = 'Code-barre fictif (provisoire) — à remplacer lors de l\'exemplarisation';

  // Type de notice Syracuse ← positions 6-7 du leader. `verifie` : vu fonctionner
  // à la CRÉATION par import (2026-10-23) ; sinon, seulement observé dans les
  // exports Syracuse (ou supposé) → à tester sur une notice avant un envoi en masse.
  const TYPES = {
    bi: { code: 'MANU', label: 'Manuscrit', verifie: true, mention: 'Texte manuscrit' },
    km: { code: 'IMAG', label: 'Image fixe', verifie: false, mention: 'Image fixe' },
    rm: { code: 'OBJ', label: 'Objet', verifie: false, mention: 'Objet' },
    am: { code: 'LIVR', label: 'Livre', verifie: true, mention: 'Texte imprimé' },
    em: { code: 'CART', label: 'Carte', verifie: false, mention: 'Document cartographique' },
  };
  const typeOf = rec => TYPES[rec.leader.slice(6, 8)] || { code: '?', label: 'Autre (' + rec.leader.slice(6, 8) + ')', verifie: false };
  const leaderFor = (rec, typeKey) => rec.leader.slice(0, 6) + typeKey + rec.leader.slice(8);

  // Repères pour s'y retrouver dans l'éditeur (pas une documentation complète).
  const BLOCS = [
    ['0', 'Identification'], ['1', 'Données codées'], ['2', 'Description'], ['3', 'Notes'],
    ['4', 'Liens'], ['5', 'Titres associés'], ['6', 'Indexation'], ['7', 'Responsabilités'],
    ['8', 'Origine et accès'], ['9', 'Données locales et exemplaire'],
  ];
  const TAGS = {
    '010': 'ISBN', '100': 'Données générales', '101': 'Langue', '102': 'Pays', '105': 'Données codées (textes)',
    '200': 'Titre et responsabilité', '205': 'Édition', '210': 'Publication, production', '215': 'Description matérielle',
    '225': 'Collection', '300': 'Note générale',
    '481': 'Aussi relié dans ce volume', '482': 'Relié à la suite de', '316': 'Note sur l\'exemplaire', '327': 'Note de contenu', '330': 'Résumé',
    '600': 'Sujet — personne', '606': 'Sujet — nom commun', '607': 'Sujet — géographique', '610': 'Mots-clés libres',
    '700': 'Auteur principal', '701': 'Coauteur', '702': 'Auteur secondaire', '710': 'Collectivité auteur',
    '801': 'Source de la notice', '856': 'Adresse électronique', '995': 'Exemplaire',
  };
  const SUBS = {
    '200': { a: 'titre', b: 'type de document', e: 'complément du titre', f: 'responsabilité' },
    '210': { a: 'lieu', c: 'éditeur', d: 'date' },
    '215': { a: 'importance', c: 'autres caractéristiques', d: 'dimensions' },
    '700': { a: 'nom', b: 'prénom', c: 'qualificatif', f: 'dates', '4': 'fonction' },
    '701': { a: 'nom', b: 'prénom', c: 'qualificatif', f: 'dates', '4': 'fonction' },
    '702': { a: 'nom', b: 'prénom', c: 'qualificatif', f: 'dates', '4': 'fonction' },
    '801': { a: 'pays', b: 'établissement', c: 'date' },
    '856': { u: 'adresse' },
    '481': { '3': 'n° de la notice liée', t: 'titre', b: 'type', f: 'responsabilité', c: 'publication' },
    '482': { '3': 'n° de la notice liée', t: 'titre', b: 'type', f: 'responsabilité', c: 'publication' },
    '995': { k: 'cote', a: 'bibliothèque', f: 'code-barre', r: 'type', o: 'circulation', q: 'public', u: 'note d\'exemplaire' },
  };

  /* ── État ──────────────────────────────────────────────────────────── */
  let SEED = new Map();        // id → notice d'origine (data/notices-syracuse.json)
  let SEED_NEXT = 1;
  let REC = new Map();         // id → notice de travail
  let ORDER = [];              // ids, ordre d'origine puis ajouts
  let WORK = emptyWork();      // persisté dans IndexedDB
  let SUMMARY = new Map();     // id → résumé calculé (table, filtres, contrôles)
  let CHECK_COUNTS = {};
  let FILTERED = [];
  let SELECTED = new Set();
  let sortKey = 'id', sortDir = 1, page = 1, perPage = 50;

  function emptyWork() {
    return { version: 1, overrides: {}, added: [], status: {}, history: [], nextNumber: 0, lastExport: null };
  }

  /* ── Accès aux zones ───────────────────────────────────────────────── */
  const clone = rec => JSON.parse(JSON.stringify(rec));
  const fieldsOf = (rec, tag) => rec.f.filter(x => x[0] === tag);
  function subsOf(field, code) {
    const out = [];
    for (let i = 0; i < field[2].length; i += 2) if (field[2][i] === code) out.push(field[2][i + 1]);
    return out;
  }
  function first(rec, tag, code) {
    for (const fl of fieldsOf(rec, tag)) { const v = subsOf(fl, code); if (v.length) return v[0]; }
    return '';
  }
  const hashOf = rec => rec.leader + '\u0001' + JSON.stringify(rec.f);
  const sortFields = rec => { rec.f.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0); return rec; };
  function numOfId(id) { const m = /^RESERVE(\d+)$/.exec(id); return m ? Number(m[1]) : 0; }
  const fakeBarcode = n => BARCODE_PREFIX + String(n).padStart(8, '0');
  const fieldText = fl => fl[0] + ' ' + (fl[1] || '  ').replace(/ /g, '_') + ' ' +
    (function () { const s = []; for (let i = 0; i < fl[2].length; i += 2) s.push('$' + fl[2][i] + ' ' + fl[2][i + 1]); return s.join(' '); })();

  /* ── Statut d'envoi ────────────────────────────────────────────────── */
  // brouillon : jamais importée · envoyee : importée, inchangée depuis ·
  // modifiee : importée puis modifiée (à renvoyer en mise à jour) · ecartee.
  function statusOf(id) {
    const st = WORK.status[id];
    if (st && st.ecartee) return 'ecartee';
    if (st && st.sent) return st.sentHash === hashOf(REC.get(id)) ? 'envoyee' : 'modifiee';
    return 'brouillon';
  }
  const isSent = id => !!(WORK.status[id] && WORK.status[id].sent);

  // Liens de reliure : jamais dans le fichier de création. Un 481/482 dont le
  // $3 vise une notice pas encore créée fait créer par Syracuse une notice
  // provisoire de type CART, que la vraie notice ne fait ensuite que mettre à
  // jour — le type reste CART (constaté le 2026-10-23, 9 notices sur 38). On
  // crée donc sans liens, puis on les envoie en mise à jour : le hachage
  // d'envoi est celui de la notice SANS liens, donc une notice liée repasse
  // d'elle-même « À mettre à jour » une fois le rapport de création déposé.
  const LINK_TAGS = new Set(['481', '482']);
  const hasLinks = rec => rec.f.some(fl => LINK_TAGS.has(fl[0]));
  const withoutLinks = rec => ({ leader: rec.leader, f: rec.f.filter(fl => !LINK_TAGS.has(fl[0])) });
  // Notices de ce fichier visées par un $3 mais pas encore dans Syracuse.
  function pendingLinkTargets(rec) {
    const out = [];
    for (const fl of rec.f) {
      if (!LINK_TAGS.has(fl[0])) continue;
      for (let i = 0; i < fl[2].length; i += 2) {
        const t = fl[2][i] === '3' && fl[2][i + 1];
        if (t && REC.has(t) && !isSent(t) && !out.includes(t)) out.push(t);
      }
    }
    return out;
  }
  const STATUS_LABEL = { brouillon: 'À créer', envoyee: 'Dans Syracuse', modifiee: 'À mettre à jour', ecartee: 'Écartée' };

  /* ── Contrôles ─────────────────────────────────────────────────────── */
  // Niveau `err` : bloque l'export de création. `warn` : à regarder. `info` :
  // remarque, filtrable mais non signalée dans la colonne de contrôle.
  const CHECKS = {
    noTitle: { level: 'err', label: 'Titre (200$a) vide' },
    no995: { level: 'err', label: 'Pas d\'exemplaire (995)' },
    noBarcode: { level: 'err', label: 'Code-barre (995$f) vide' },
    noCote: { level: 'err', label: 'Cote (995$k) vide' },
    dupBarcode: { level: 'err', label: 'Code-barre en double' },
    dupId: { level: 'err', label: 'N° de notice en double' },
    badId: { level: 'err', label: 'N° de notice hors format RESERVE' },
    typeUnknown: { level: 'err', label: 'Type de notice inconnu' },
    typeUntested: { level: 'warn', label: 'Type jamais testé à l\'import' },
    sharedCote: { level: 'warn', label: 'Cote partagée, sans lien 481/482' },
    linkUnknown: { level: 'warn', label: 'Lien 481/482 sans notice liée valide' },
    langGuessed: { level: 'warn', label: 'Langue devinée d\'après le titre, à vérifier' },
    sent995Changed: { level: 'warn', label: '995 modifié après envoi (non transmis)' },
    coteSpace: { level: 'info', label: 'Cote avec espace (coupée en cote 1 / cote 2)' },
    noLang: { level: 'info', label: 'Langue (101) absente' },
    titleIsCote: { level: 'info', label: 'Titre = cote (pas de titre)' },
  };

  function recomputeAll() {
    const byBarcode = new Map(), byId = new Map();
    const base = new Map();
    const cotes = new Map();
    for (const id of ORDER) {
      const rec = REC.get(id);
      const st = statusOf(id);
      const f995 = fieldsOf(rec, '995')[0];
      const s = {
        id, st,
        type: typeOf(rec),
        titre: first(rec, '200', 'a'),
        auteur: [first(rec, '700', 'a'), first(rec, '700', 'b')].filter(Boolean).join(', ') ||
          [first(rec, '701', 'a'), first(rec, '701', 'b')].filter(Boolean).join(', '),
        cote: f995 ? (subsOf(f995, 'k')[0] || '') : '',
        barcode: f995 ? (subsOf(f995, 'f')[0] || '') : '',
        note995: f995 ? (subsOf(f995, 'u')[0] || '') : '',
        has995: !!f995,
        fonds: (rec.info && rec.info.fonds) || '—',
        local: !!WORK.overrides[id],
        checks: [],
      };
      base.set(id, s);
      byId.set(id, (byId.get(id) || 0) + 1);
      if (st !== 'ecartee') {
        if (s.barcode) byBarcode.set(s.barcode, (byBarcode.get(s.barcode) || 0) + 1);
        // Regroupées par cote du volume, qui survit à la numérotation des
        // parties (Ms6 → Ms6-1, Ms6-2…).
        const vk = volKeyOf(rec);
        if (vk) {
          if (!cotes.has(vk)) cotes.set(vk, []);
          cotes.get(vk).push(id);
        }
      }
    }
    // Ordre du volume : le registre classe les parties d'une cote par titre,
    // pas dans l'ordre de reliure (Ms 6 : f. 134v, f. 136, f. 1). On trie par
    // folio de départ (note 300 « Emplacement dans le volume »), les parties
    // sans folio après, puis ordre du registre.
    const rank = new Map(ORDER.map((id, i) => [id, i]));
    for (const g of cotes.values()) {
      if (g.length < 2) continue;
      const k = new Map(g.map(id => [id, folioKey(REC.get(id))]));
      g.sort((a, b) => k.get(a) - k.get(b) || rank.get(a) - rank.get(b));
      const n = g.filter(id => k.get(id) !== Infinity).length;
      g.ordre = n === g.length ? 'folio' : n ? 'partiel' : 'registre';
    }
    COTE_IDX = cotes;
    CHECK_COUNTS = {};
    for (const [id, s] of base) {
      const rec = REC.get(id);
      const c = s.checks;
      if (!s.titre) c.push('noTitle');
      if (!s.has995) c.push('no995');
      else {
        if (!s.barcode) c.push('noBarcode');
        if (!s.cote) c.push('noCote');
      }
      if (s.barcode && byBarcode.get(s.barcode) > 1 && s.st !== 'ecartee') c.push('dupBarcode');
      if (byId.get(id) > 1) c.push('dupId');
      if (!/^RESERVE\d{6,}$/.test(id)) c.push('badId');
      if (!TYPES[rec.leader.slice(6, 8)]) c.push('typeUnknown');
      else if (!s.type.verifie) c.push('typeUntested');
      const liens = fieldsOf(rec, '481').concat(fieldsOf(rec, '482'));
      if (volumeOf(rec) && !liens.length) c.push('sharedCote');
      if (liens.some(fl => { const v = subsOf(fl, '3')[0] || ''; return !v || (!REC.has(v) && !/^(ARCHI)?\d+$/.test(v)); })) c.push('linkUnknown');
      if (isSent(id)) {
        const sentRec = WORK.status[id].sent995;
        if (sentRec !== undefined && sentRec !== JSON.stringify(fieldsOf(rec, '995'))) c.push('sent995Changed');
      }
      if (/\s/.test(s.cote)) c.push('coteSpace');
      if (!fieldsOf(rec, '101').length) c.push('noLang');
      else if (langGuessPending(rec)) c.push('langGuessed');
      if (s.titre && s.titre === s.cote) c.push('titleIsCote');
      s.err = c.filter(k => CHECKS[k].level === 'err').length;
      s.warn = c.filter(k => CHECKS[k].level === 'warn').length;
      for (const k of c) CHECK_COUNTS[k] = (CHECK_COUNTS[k] || 0) + 1;
      s.hay = [id, s.barcode, s.titre, s.auteur, s.cote, s.fonds].join(' ').toLowerCase();
    }
    SUMMARY = base;
  }

  /* ── Liens de reliure (481/482) ────────────────────────────────────── */
  // Notices de même cote (995$k) = parties d'un même volume. Convention
  // relevée dans l'export de la réserve (data/xml/notices.xml, 83 × 481 et
  // 488 × 482) : 482 « relié à la suite de » pointe vers la PREMIÈRE pièce du
  // volume, 481 « aussi relié dans ce volume » vers les autres ; $3 = n° de
  // la notice liée, $t son titre, $b son type. Première pièce = la première
  // par folio de départ (voir recomputeAll). Ici $3 porte le 001 RESERVE… de la notice liée :
  // qu'un import Syracuse le résolve n'a pas encore été vérifié.
  let COTE_IDX = new Map();   // cote → ids (hors écartées), dans l'ordre du volume
  function folioOf(rec) {
    const n = fieldsOf(rec, '300').map(fl => subsOf(fl, 'a')[0] || '').find(v => /^Emplacement dans le volume/.test(v));
    return n ? n.replace(/^Emplacement dans le volume : /, '') : '';
  }
  // « f. 134v. » → 134,5 ; « f.67 », « f; 94v », « f. 001-226 », « 2 » acceptés.
  function folioKey(rec) {
    const m = /^\s*(?:f\s*[.;/]?\s*)?0*(\d+)\s*(v)?/i.exec(folioOf(rec));
    return m ? Number(m[1]) + (m[2] ? 0.5 : 0) : Infinity;
  }
  // Cote du volume : celle d'origine, gardée dans info.coteVolume une fois les
  // parties numérotées. Une notice retirée du volume (info.horsVolume = cote
  // du volume quitté) n'appartient plus à aucun.
  const volKeyOf = rec => {
    const i = rec.info || {};
    return i.horsVolume ? '' : (i.coteVolume || first(rec, '995', 'k'));
  };
  function volumeOf(rec) {
    const k = volKeyOf(rec);
    const g = k ? COTE_IDX.get(k) : null;
    return g && g.length > 1 && g.includes(rec.id) ? g : null;
  }
  function setCote(rec, cote) {
    const f = fieldsOf(rec, '995')[0];
    if (!f) return false;
    for (let i = 0; i < f[2].length; i += 2) if (f[2][i] === 'k') {
      if (f[2][i + 1] === cote) return false;
      f[2][i + 1] = cote; return true;
    }
    f[2].push('k', cote); return true;
  }
  // Parties reliées : celles qui ont un 481/482 vers une autre partie, ou
  // qu'une autre partie vise. n481 sert à reconnaître la première pièce.
  function volumeLinked(group, get) {
    const inG = new Set(group), linked = new Set(), n481 = new Map();
    for (const id of group) {
      let n = 0;
      for (const fl of fieldsOf(get(id), '481').concat(fieldsOf(get(id), '482'))) {
        const t = subsOf(fl, '3')[0];
        if (t && t !== id && inG.has(t)) { linked.add(id); linked.add(t); if (fl[0] === '481') n++; }
      }
      n481.set(id, n);
    }
    return { linked, n481 };
  }
  // Cotes des parties d'un volume lié : première pièce = <cote>-1, puis -2,
  // -3… dans l'ordre du volume ; une partie non liée garde la cote du volume.
  // Écrit dans `work` (id → copie de travail). Une notice déjà dans Syracuse
  // n'est pas touchée (un import ne modifie pas son exemplaire) : renvoie la
  // liste de celles dont la cote aurait dû changer.
  function syncVolumeCotes(group, base, work) {
    const get = id => work.get(id) || REC.get(id);
    const { linked, n481 } = volumeLinked(group, get);
    const want = new Map();
    if (linked.size >= 2) {
      const members = group.filter(id => linked.has(id));
      let head = members[0];
      for (const id of members) if (n481.get(id) > n481.get(head)) head = id;
      [head].concat(members.filter(x => x !== head)).forEach((id, i) => want.set(id, base + '-' + (i + 1)));
    }
    const skipped = [];
    for (const id of group) {
      const r = get(id);
      const cote = want.get(id) || base, vol = want.has(id) ? base : '';
      const cur = first(r, '995', 'k');
      if (cur === cote && ((r.info || {}).coteVolume || '') === vol) continue;
      if (isSent(id)) { if (cur !== cote) skipped.push(id); continue; }
      if (!work.has(id)) work.set(id, clone(r));
      const w = work.get(id);
      setCote(w, cote);
      w.info = Object.assign({}, w.info);
      if (vol) w.info.coteVolume = vol; else delete w.info.coteVolume;
    }
    return skipped;
  }
  const differs = (a, b) => hashOf(a) !== hashOf(b) || JSON.stringify(a.info || null) !== JSON.stringify(b.info || null);
  // Enregistre les copies de travail modifiées, en une seule étape annulable.
  function commitWork(work, label) {
    const before = {};
    let n = 0;
    for (const [id, r] of work) {
      const cur = REC.get(id);
      if (!differs(cur, r)) continue;
      before[id] = clone(cur);
      putRecord(sortFields(r));
      n++;
    }
    if (n) pushHistory(label, before);
    return n;
  }
  const skippedMsg = ids => ids.length ? ' Cote inchangée pour ' + ids.join(', ') + ' : déjà dans Syracuse, un import ne modifie pas l\'exemplaire.' : '';
  function linkSubs(targetId) {
    const t = REC.get(targetId);
    if (!t) return ['3', targetId];
    const out = ['3', targetId, 't', first(t, '200', 'a')];
    const type = first(t, '200', 'b');
    if (type) out.push('b', type);
    return out;
  }
  const suggestedLinks = (id, group) => id === group[0] ? group.slice(1).map(t => ['481', t]) : [['482', group[0]]];
  const hasLink = (rec, tag, target) => fieldsOf(rec, tag).some(fl => subsOf(fl, '3').includes(target));
  // Remplace $3/$t/$b d'une zone de lien, garde ses autres sous-champs.
  function setLinkTarget(fl, targetId) {
    const keep = [];
    for (let i = 0; i < fl[2].length; i += 2) if (!['3', 't', 'b'].includes(fl[2][i])) keep.push(fl[2][i], fl[2][i + 1]);
    fl[2] = (targetId ? linkSubs(targetId) : ['3', '']).concat(keep);
  }
  function defaultLinkTarget(rec, tag, group) {
    if (tag === '482' && rec.id !== group[0] && !hasLink(rec, '482', group[0])) return group[0];
    // 481 depuis une pièce suivante : les autres pièces suivantes d'abord (la
    // première est déjà la cible du 482), comme dans l'export de la réserve.
    const free = group.filter(x => x !== rec.id && !hasLink(rec, tag, x));
    return (tag === '481' && rec.id !== group[0] ? free.filter(x => x !== group[0])[0] : null) || free[0] || '';
  }

  /* ── Langue devinée (101) ───────────────────────────────────────────── */
  // scripts/build-notices-syracuse.mjs remplit 101$a d'après le titre quand
  // le registre ne donne pas la langue, et le note dans info.langueDevinee.
  // Elle reste « à vérifier » tant que 101$a vaut encore cette supposition et
  // que personne ne l'a confirmée (info.langueVerifiee) ; changer 101$a vaut
  // vérification.
  const LANGUES = { fre: 'français', lat: 'latin', ita: 'italien', eng: 'anglais', ger: 'allemand', dut: 'néerlandais', spa: 'espagnol', grc: 'grec ancien', gre: 'grec', heb: 'hébreu', ara: 'arabe', tur: 'turc', chi: 'chinois', arm: 'arménien', per: 'persan', syr: 'syriaque', pro: 'provençal', frm: 'moyen français', fro: 'ancien français' };
  const langueNom = code => LANGUES[code] ? LANGUES[code] + ' (' + code + ')' : code;
  function langGuessPending(rec) {
    const i = rec.info || {};
    return !!i.langueDevinee && !i.langueVerifiee && fieldsOf(rec, '101').some(fl => subsOf(fl, 'a').includes(i.langueDevinee));
  }

  /* ── Persistance locale (IndexedDB) ────────────────────────────────── */
  const DB_NAME = 'rp_notices_syracuse', DB_STORE = 'kv', DB_KEY = 'travail';
  function idb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(DB_STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function loadWork() {
    try {
      const db = await idb();
      return await new Promise((resolve, reject) => {
        const r = db.transaction(DB_STORE).objectStore(DB_STORE).get(DB_KEY);
        r.onsuccess = () => resolve(r.result || null);
        r.onerror = () => reject(r.error);
      });
    } catch (e) {
      console.error(e);
      rpUI.toast({ title: 'Stockage local indisponible.', text: 'Les modifications ne seront pas conservées après fermeture de la page.' }, { type: 'error', timeout: 0 });
      return null;
    }
  }
  let saveTimer = null;
  function scheduleSave() {
    setSaveState('wait');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 400);
  }
  async function saveNow() {
    try {
      const db = await idb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(DB_STORE, 'readwrite');
        tx.objectStore(DB_STORE).put(WORK, DB_KEY);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      setSaveState('ok');
    } catch (e) {
      console.error(e);
      setSaveState('err');
      rpUI.toast({ title: 'Enregistrement local impossible.', text: String(e && e.message || e) }, { type: 'error' });
    }
  }
  function setSaveState(s) {
    const el = $('#ns-save');
    el.className = 'pro-sync ' + (s === 'ok' ? '' : s === 'wait' ? 'pro-sync--wait' : 'pro-sync--off');
    $('#ns-save-text').textContent = s === 'ok' ? 'Enregistré sur ce poste' : s === 'wait' ? 'Enregistrement…' : 'Non enregistré';
  }

  /* ── Écriture d'une notice ─────────────────────────────────────────── */
  function putRecord(rec) {
    REC.set(rec.id, rec);
    const seed = SEED.get(rec.id);
    if (seed && hashOf(seed) === hashOf(rec) && JSON.stringify(seed.info || null) === JSON.stringify(rec.info || null)) delete WORK.overrides[rec.id];
    else WORK.overrides[rec.id] = rec;
  }
  // Seule la dernière modification est annulable : les instantanés plus
  // anciens sont abandonnés (sinon chaque enregistrement local recopierait
  // jusqu'à dix états complets du catalogue).
  function pushHistory(label, before) {
    for (const h of WORK.history) h.before = null;
    const entry = { label, ts: Date.now(), before };
    WORK.history.unshift(entry);
    if (WORK.history.length > 10) WORK.history.length = 10;
    return entry;
  }
  function refreshEmbed() { if (window.rpEmbed && window.rpEmbed.refresh) window.rpEmbed.refresh(); }
  function restoreSnapshot(before) {
    for (const id of Object.keys(before)) {
      const b = before[id];
      if (b === null) { // notice ajoutée par l'opération
        REC.delete(id); delete WORK.overrides[id];
        WORK.added = WORK.added.filter(x => x !== id);
        ORDER = ORDER.filter(x => x !== id);
      } else {
        putRecord(clone(b));
        // Notice créée dans l'outil puis supprimée : on la remet en place.
        if (!SEED.has(id) && !WORK.added.includes(id)) { WORK.added.push(id); WORK.overrides[id] = REC.get(id); }
        if (!ORDER.includes(id)) ORDER.push(id);
      }
    }
  }
  function nextNumber() {
    let n = Math.max(SEED_NEXT, WORK.nextNumber || 0);
    while (REC.has(ID_PREFIX + String(n).padStart(ID_DIGITS, '0'))) n++;
    WORK.nextNumber = n + 1;
    return n;
  }
  function changed(msg) {
    recomputeAll();
    scheduleSave();
    renderAll();
    if (msg) rpUI.toast(msg, { type: 'ok' });
  }

  /* ── Liste ─────────────────────────────────────────────────────────── */
  const SORTERS = {
    id: (a, b) => a.id.localeCompare(b.id),
    barcode: (a, b) => a.barcode.localeCompare(b.barcode),
    type: (a, b) => a.type.label.localeCompare(b.type.label),
    titre: (a, b) => a.titre.localeCompare(b.titre, 'fr'),
    auteur: (a, b) => (a.auteur || '￿').localeCompare(b.auteur || '￿', 'fr'),
    cote: (a, b) => a.cote.localeCompare(b.cote, 'fr', { numeric: true }),
    st: (a, b) => a.st.localeCompare(b.st),
    ctrl: (a, b) => (b.err - a.err) || (b.warn - a.warn),
  };

  function applyFilters() {
    const q = $('#ns-q').value.trim().toLowerCase();
    const fonds = $('#ns-f-fonds').value, type = $('#ns-f-type').value,
      st = $('#ns-f-st').value, ctrl = $('#ns-f-ctrl').value;
    const terms = q ? q.split(/\s+/) : [];
    // L'expression entière d'abord (« Ms 681 » = cette cote, pas « Ms » et
    // « 681 » n'importe où) ; mot à mot seulement si elle ne donne rien.
    const run = phrase => {
      const out = [];
      for (const id of ORDER) {
        const s = SUMMARY.get(id);
        if (fonds && s.fonds !== fonds) continue;
        if (type && s.type.code !== type) continue;
        if (st === 'local') { if (!s.local) continue; } else if (st && s.st !== st) continue;
        if (ctrl === '_err' ? !s.err : ctrl === '_warn' ? !s.warn : ctrl === '_ok' ? (s.err || s.warn) : ctrl && !s.checks.includes(ctrl)) continue;
        if (phrase ? !s.hay.includes(q) : terms.length && !terms.every(t => s.hay.includes(t))) continue;
        out.push(s);
      }
      return out;
    };
    FILTERED = run(!!q);
    if (!FILTERED.length && terms.length > 1) FILTERED = run(false);
    const fn = SORTERS[sortKey] || SORTERS.id;
    FILTERED.sort((a, b) => sortDir * fn(a, b) || a.id.localeCompare(b.id));
  }

  function pill(st) {
    const cls = { brouillon: 'pro-pill--todo', envoyee: 'pro-pill--valide', modifiee: 'pro-pill--contre', ecartee: 'pro-pill--absent' }[st];
    return '<span class="pro-pill ' + cls + '">' + STATUS_LABEL[st] + '</span>';
  }
  function ctrlCell(s) {
    const tips = s.checks.filter(k => CHECKS[k].level !== 'info').map(k => CHECKS[k].label).join('\n');
    if (s.err) return '<span class="ns-ctrl ns-ctrl--err" title="' + esc(tips) + '">' + rpUI.icon('error', { size: 15 }) + s.err + (s.warn ? ' · ' + s.warn : '') + '</span>';
    if (s.warn) return '<span class="ns-ctrl ns-ctrl--warn" title="' + esc(tips) + '">' + rpUI.icon('warn', { size: 15 }) + s.warn + '</span>';
    return '<span class="ns-ctrl ns-ctrl--ok" aria-label="Aucun problème">' + rpUI.icon('check', { size: 15 }) + '</span>';
  }

  function renderList() {
    applyFilters();
    const total = FILTERED.length;
    const pages = Math.max(1, Math.ceil(total / perPage));
    if (page > pages) page = pages;
    const rows = FILTERED.slice((page - 1) * perPage, page * perPage);
    $('#ns-count').textContent = fmtN(total) + ' notice' + (total > 1 ? 's' : '') + (total !== ORDER.length ? ' sur ' + fmtN(ORDER.length) : '');
    const tb = $('#ns-tbody');
    if (!rows.length) {
      tb.innerHTML = '<tr><td colspan="9"><div class="pro-empty"><p class="pro-empty__title">Aucune notice</p><p class="pro-empty__text">Aucune notice ne correspond à ces filtres.</p></div></td></tr>';
    } else {
      tb.innerHTML = rows.map(s => {
        const sel = SELECTED.has(s.id);
        return '<tr data-id="' + esc(s.id) + '"' + (sel ? ' aria-selected="true"' : '') + '>' +
          '<td class="ns-cb"><input type="checkbox" aria-label="Sélectionner ' + esc(s.id) + '"' + (sel ? ' checked' : '') + '></td>' +
          '<td class="pro-mono"><button type="button" class="ns-open">' + esc(s.id) + '</button></td>' +
          '<td class="pro-mono">' + (esc(s.barcode) || '<span class="pro-muted">—</span>') + '</td>' +
          '<td><span class="ns-type' + (s.type.verifie ? '' : ' ns-type--untested') + '">' + esc(s.type.label) + '</span></td>' +
          '<td class="ns-titre" title="' + esc(s.titre) + '">' + (esc(s.titre) || '<span class="pro-muted">—</span>') + '</td>' +
          '<td class="ns-auteur">' + (esc(s.auteur) || '<span class="pro-muted">—</span>') + '</td>' +
          '<td>' + (s.has995 ? '<span class="pro-cote">' + esc(s.cote || '—') + '</span>' + (s.note995 ? '<span class="ns-995note" title="' + esc(s.note995) + '">995$u</span>' : '') : '<span class="pro-muted">aucun</span>') + '</td>' +
          '<td>' + pill(s.st) + (s.local && s.st === 'brouillon' ? ' <span class="ns-local" title="Modifiée sur ce poste">✎</span>' : '') + '</td>' +
          '<td>' + ctrlCell(s) + '</td>' +
          '</tr>';
      }).join('');
    }
    $('#pag-info').textContent = total ? 'Page ' + page + ' / ' + pages : '';
    $('#pag-controls').innerHTML =
      '<button class="pro-btn pro-btn--sm pro-btn--ghost" data-page="1"' + (page === 1 ? ' disabled' : '') + '>«</button>' +
      '<button class="pro-btn pro-btn--sm pro-btn--ghost" data-page="' + (page - 1) + '"' + (page === 1 ? ' disabled' : '') + '>‹ Précédent</button>' +
      '<button class="pro-btn pro-btn--sm pro-btn--ghost" data-page="' + (page + 1) + '"' + (page === pages ? ' disabled' : '') + '>Suivant ›</button>' +
      '<button class="pro-btn pro-btn--sm pro-btn--ghost" data-page="' + pages + '"' + (page === pages ? ' disabled' : '') + '>»</button>';
    document.querySelectorAll('#ns-table th[data-sort]').forEach(th => {
      th.setAttribute('aria-sort', th.dataset.sort === sortKey ? (sortDir === 1 ? 'ascending' : 'descending') : 'none');
    });
    const pageIds = rows.map(s => s.id);
    const allOnPage = pageIds.length && pageIds.every(id => SELECTED.has(id));
    $('#ns-cb-page').checked = !!allOnPage;
    $('#ns-cb-page').indeterminate = !allOnPage && pageIds.some(id => SELECTED.has(id));
    renderSelectionBar();
  }

  function renderSelectionBar() {
    const n = SELECTED.size;
    $('#ns-selbar').hidden = false;
    $('#ns-sel-count').textContent = n ? fmtN(n) + ' notice' + (n > 1 ? 's' : '') + ' cochée' + (n > 1 ? 's' : '') : 'Aucune notice cochée';
    $('#ns-sel-all').textContent = 'Cocher les ' + fmtN(FILTERED.length) + ' notices filtrées';
    $('#ns-sel-none').disabled = !n;
    $('#ns-sel-batch').disabled = !n;
    $('#ns-tab-sel').hidden = !n;
    $('#ns-tab-sel').textContent = fmtN(n);
  }

  function renderFiltersOptions() {
    const keep = (sel, html) => { const v = sel.value; sel.innerHTML = html; sel.value = v; if (sel.value !== v) sel.value = ''; };
    const counts = (fn) => { const m = new Map(); for (const s of SUMMARY.values()) { const k = fn(s); m.set(k, (m.get(k) || 0) + 1); } return m; };
    const fonds = counts(s => s.fonds);
    keep($('#ns-f-fonds'), '<option value="">Tous les fonds</option>' + [...fonds].map(([k, n]) => '<option value="' + esc(k) + '">' + esc(k) + ' (' + fmtN(n) + ')</option>').join(''));
    const types = counts(s => s.type.code);
    keep($('#ns-f-type'), '<option value="">Tous les types</option>' + [...types].map(([k, n]) => {
      const t = Object.values(TYPES).find(x => x.code === k);
      return '<option value="' + esc(k) + '">' + esc(t ? t.label : k) + ' (' + fmtN(n) + ')</option>';
    }).join(''));
    const sts = counts(s => s.st);
    const local = [...SUMMARY.values()].filter(s => s.local).length;
    keep($('#ns-f-st'), '<option value="">Tous les statuts</option>' +
      ['brouillon', 'modifiee', 'envoyee', 'ecartee'].map(k => '<option value="' + k + '">' + STATUS_LABEL[k] + ' (' + fmtN(sts.get(k) || 0) + ')</option>').join('') +
      '<option value="local">Modifiées sur ce poste (' + fmtN(local) + ')</option>');
    const nErr = [...SUMMARY.values()].filter(s => s.err).length;
    const nWarn = [...SUMMARY.values()].filter(s => s.warn).length;
    const nOk = [...SUMMARY.values()].filter(s => !s.err && !s.warn).length;
    const group = lvl => Object.keys(CHECKS).filter(k => CHECKS[k].level === lvl && CHECK_COUNTS[k])
      .map(k => '<option value="' + k + '">' + esc(CHECKS[k].label) + ' (' + fmtN(CHECK_COUNTS[k]) + ')</option>').join('');
    keep($('#ns-f-ctrl'), '<option value="">Tous les contrôles</option>' +
      '<option value="_err">Avec erreur bloquante (' + fmtN(nErr) + ')</option>' +
      '<option value="_warn">Avec point d\'attention (' + fmtN(nWarn) + ')</option>' +
      '<option value="_ok">Sans erreur ni attention (' + fmtN(nOk) + ')</option>' +
      (group('err') ? '<optgroup label="Erreurs">' + group('err') + '</optgroup>' : '') +
      (group('warn') ? '<optgroup label="Points d\'attention">' + group('warn') + '</optgroup>' : '') +
      (group('info') ? '<optgroup label="Remarques">' + group('info') + '</optgroup>' : ''));
  }

  function renderKpis() {
    const all = [...SUMMARY.values()];
    const c = st => all.filter(s => s.st === st).length;
    const errs = all.filter(s => s.err && s.st !== 'ecartee').length;
    $('#ns-kpis').innerHTML =
      '<div class="pro-kpi pro-kpi--hero"><div class="pro-kpi__label">Notices</div><div class="pro-kpi__value">' + fmtN(all.length) + '</div><div class="pro-kpi__note">' + fmtN(all.filter(s => s.local).length) + ' modifiée(s) sur ce poste</div></div>' +
      '<div class="pro-kpi"><div class="pro-kpi__label">À créer</div><div class="pro-kpi__value">' + fmtN(c('brouillon')) + '</div></div>' +
      '<div class="pro-kpi"><div class="pro-kpi__label">Dans Syracuse</div><div class="pro-kpi__value">' + fmtN(c('envoyee')) + '</div></div>' +
      '<div class="pro-kpi"><div class="pro-kpi__label">À mettre à jour</div><div class="pro-kpi__value">' + fmtN(c('modifiee')) + '</div></div>' +
      '<div class="pro-kpi' + (errs ? ' pro-kpi--alert' : '') + '"><div class="pro-kpi__label">Erreurs bloquantes</div><div class="pro-kpi__value">' + fmtN(errs) + '</div><div class="pro-kpi__note">notice(s) non exportables</div></div>';
  }

  function renderAll() {
    renderFiltersOptions();
    renderKpis();
    renderList();
    if (EDIT && !$('#ns-editor').hidden) renderEditorHead();
    renderExport();
    renderHistory();
  }

  /* ── Éditeur de notice ─────────────────────────────────────────────── */
  let EDIT = null; // { id, draft, dirty }

  function openEditor(id) {
    if (!REC.has(id)) return;
    EDIT = { id, draft: clone(REC.get(id)), dirty: false };
    $('#ns-list').hidden = true;
    $('#ns-editor').hidden = false;
    renderEditor();
    $('#ns-editor').scrollIntoView({ block: 'start' });
    refreshEmbed();
  }
  function closeEditor() {
    if (EDIT && EDIT.dirty) saveEditor(true);
    EDIT = null;
    $('#ns-editor').hidden = true;
    $('#ns-list').hidden = false;
    renderList();
  }
  function cleanDraft() {
    const d = sortFields(clone(EDIT.draft));
    // Zones et sous-champs vides abandonnés (une saisie entamée puis laissée).
    d.f = d.f.filter(fl => /^\d{3}$/.test(fl[0]))
      .map(fl => { const s = []; for (let i = 0; i < fl[2].length; i += 2) if (fl[2][i]) s.push(fl[2][i], fl[2][i + 1]); return [fl[0], (fl[1] + '  ').slice(0, 2), s]; })
      .filter(fl => fl[2].length);
    return d;
  }
  // Après un enregistrement qui touche plusieurs notices (volume).
  function afterWork(msg, skipped) {
    EDIT.draft = clone(REC.get(EDIT.id));
    EDIT.dirty = false;
    changed();
    renderEditor();
    rpUI.toast(msg + skippedMsg(skipped), { type: skipped.length ? 'warn' : 'ok', timeout: skipped.length ? 0 : undefined });
  }
  const linksText = r => JSON.stringify(r.f.filter(fl => fl[0] === '481' || fl[0] === '482'));
  function saveEditor(silent) {
    if (!EDIT || !EDIT.dirty) return;
    const d = cleanDraft();
    const work = new Map([[d.id, d]]);
    let skipped = [];
    // Liens 481/482 changés à la main : cotes du volume recalculées.
    const group = linksText(d) !== linksText(REC.get(d.id)) ? volumeOf(d) : null;
    if (group) skipped = syncVolumeCotes(group, volKeyOf(d), work);
    const n = commitWork(work, 'Notice ' + d.id + ' modifiée' + (work.size > 1 ? ' (cotes du volume recalculées)' : ''));
    EDIT.draft = clone(REC.get(d.id));
    EDIT.dirty = false;
    changed(silent && !skipped.length ? null : 'Notice ' + d.id + ' enregistrée' + (n > 1 ? ', cotes de ' + (n - 1) + ' autre(s) partie(s) du volume recalculées' : '') + '.' + skippedMsg(skipped));
    if (!silent) renderEditor();
  }

  // « Valider le volume » : chaque partie reçoit ses liens suggérés (481 de la
  // première pièce vers les autres, 482 des autres vers elle), puis les cotes
  // sont numérotées. Une seule étape annulable.
  function validateVolume() {
    const d = cleanDraft();
    const group = volumeOf(d);
    if (!group) return;
    const key = volKeyOf(d);
    const work = new Map([[d.id, d]]);
    for (const id of group) {
      const r = work.get(id) || clone(REC.get(id));
      let did = false;
      for (const [t, target] of suggestedLinks(id, group)) if (!hasLink(r, t, target)) { r.f.push([t, '  ', linkSubs(target)]); did = true; }
      if (did) work.set(id, r);
    }
    const skipped = syncVolumeCotes(group, key, work);
    const n = commitWork(work, 'Volume ' + key + ' validé (' + group.length + ' notices)');
    afterWork(n ? 'Volume ' + key + ' validé : liens et cotes posés sur ' + n + ' notice(s).' : 'Volume ' + key + ' déjà validé.', skipped);
  }

  // Retire la notice ouverte de son volume : ses liens vers les autres parties
  // et les leurs vers elle disparaissent, elle reprend la cote du volume, les
  // autres parties sont renumérotées. Si c'était la première pièce d'un volume
  // entièrement lié, le volume restant est relié autour de la nouvelle première.
  function leaveVolume() {
    const d = cleanDraft();
    const group = volumeOf(d);
    if (!group) return;
    const key = volKeyOf(d);
    const work = new Map([[d.id, d]]);
    const { linked } = volumeLinked(group, id => id === d.id ? d : REC.get(id));
    const isLink = (fl, target) => (fl[0] === '481' || fl[0] === '482') && (target ? subsOf(fl, '3')[0] === target : group.includes(subsOf(fl, '3')[0]));
    d.f = d.f.filter(fl => !isLink(fl));
    for (const id of group) {
      if (id === d.id) continue;
      const r = clone(REC.get(id));
      const n = r.f.length;
      r.f = r.f.filter(fl => !isLink(fl, d.id));
      if (r.f.length !== n) work.set(id, r);
    }
    d.info = Object.assign({}, d.info, { horsVolume: key });
    delete d.info.coteVolume;
    const skipped = [];
    if (isSent(d.id)) { if (first(d, '995', 'k') !== key) skipped.push(d.id); } else setCote(d, key);
    const rest = group.filter(x => x !== d.id);
    const get = id => work.get(id) || REC.get(id);
    if (rest.length >= 2 && rest.every(id => linked.has(id)) && volumeLinked(rest, get).linked.size < rest.length) {
      for (const id of rest) {
        const r = work.get(id) || clone(REC.get(id));
        let did = false;
        for (const [t, target] of suggestedLinks(id, rest)) if (!hasLink(r, t, target)) { r.f.push([t, '  ', linkSubs(target)]); did = true; }
        if (did) work.set(id, r);
      }
    }
    skipped.push(...syncVolumeCotes(rest, key, work));
    commitWork(work, 'Notice ' + d.id + ' retirée du volume ' + key);
    afterWork('Notice ' + d.id + ' retirée du volume ' + key + (rest.length >= 2 ? ' ; les ' + rest.length + ' autres parties sont renumérotées.' : '.'), skipped);
  }
  function rejoinVolume() {
    const d = cleanDraft();
    const key = (d.info || {}).horsVolume;
    if (!key) return;
    d.info = Object.assign({}, d.info);
    delete d.info.horsVolume;
    d.info.coteVolume = key;
    if (!isSent(d.id)) setCote(d, key);
    commitWork(new Map([[d.id, d]]), 'Notice ' + d.id + ' remise dans le volume ' + key);
    afterWork('Notice ' + d.id + ' remise dans le volume ' + key + ' : validez le volume pour la relier.', []);
  }
  function navEditor(delta) {
    if (!EDIT) return;
    const ids = FILTERED.map(s => s.id);
    const i = ids.indexOf(EDIT.id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= ids.length) return;
    if (EDIT.dirty) saveEditor(true);
    openEditor(ids[j]);
  }
  function markDirty() {
    if (!EDIT) return;
    EDIT.dirty = true;
    $('#ns-ed-dirty').hidden = false;
    $('#ns-ed-save').disabled = false;
    renderEditorPreview();
  }

  function renderEditorHead() {
    const s = SUMMARY.get(EDIT.id);
    if (!s) return;
    const ids = FILTERED.map(x => x.id);
    const i = ids.indexOf(EDIT.id);
    $('#ns-ed-pos').textContent = i >= 0 ? 'Notice ' + fmtN(i + 1) + ' / ' + fmtN(ids.length) : 'Hors du filtre actuel';
    $('#ns-ed-prev').disabled = i <= 0;
    $('#ns-ed-next').disabled = i < 0 || i >= ids.length - 1;
    $('#ns-ed-status').innerHTML = pill(s.st);
    const issues = s.checks.map(k => '<li class="ns-issue ns-issue--' + CHECKS[k].level + '">' + esc(CHECKS[k].label) +
      (k === 'langGuessed' ? '<span class="ns-issue__more">' + esc(langueNom(REC.get(EDIT.id).info.langueDevinee)) + ' — ' + esc(REC.get(EDIT.id).info.langueIndice || '') + '</span>' +
        '<button type="button" class="pro-btn pro-btn--secondary pro-btn--sm" data-act="lang-ok">Langue vérifiée</button>' : '') + '</li>').join('');
    $('#ns-ed-issues').innerHTML = issues ? '<ul class="ns-issues">' + issues + '</ul>' : '<p class="ns-ok">' + rpUI.icon('checkCircle', { size: 16 }) + ' Aucun problème détecté.</p>';
    const rec = REC.get(EDIT.id);
    const info = rec.info || {};
    const st = WORK.status[EDIT.id] || {};
    $('#ns-ed-info').innerHTML =
      '<div class="pro-kv"><span>Fonds</span><strong>' + esc(info.fonds || '—') + '</strong></div>' +
      '<div class="pro-kv"><span>Emplacement (registre)</span><strong>' + esc(info.emplacement || '—') + '</strong></div>' +
      '<div class="pro-kv"><span>Numérisé</span><strong>' + (info.numerise ? 'oui' : 'non') + '</strong></div>' +
      (info.langueDevinee ? '<div class="pro-kv"><span>Langue devinée</span><strong>' + esc(langueNom(info.langueDevinee)) + '<small>' + (info.langueVerifiee ? 'vérifiée' : esc(info.langueIndice || '') + ' — à vérifier') + '</small></strong></div>' : '') +
      (st.sent ? '<div class="pro-kv"><span>Importée le</span><strong>' + rpUI.fmt.date(st.sent) + (st.syracuseId ? '<small>Id Syracuse ' + esc(st.syracuseId) + '</small>' : '') + '</strong></div>' : '') +
      (SEED.has(EDIT.id) ? '' : '<div class="pro-kv"><span>Origine</span><strong>Créée dans cet outil</strong></div>');
    const locked = isSent(EDIT.id);
    $('#ns-ed-unsend').hidden = !locked;
    $('#ns-ed-exclude').textContent = st.ecartee ? 'Réintégrer à l\'envoi' : 'Écarter de l\'envoi';
    $('#ns-ed-exclude').hidden = locked;
    $('#ns-ed-reset').hidden = !(SEED.has(EDIT.id) && WORK.overrides[EDIT.id]);
    $('#ns-ed-delete').hidden = SEED.has(EDIT.id) || locked;
  }

  function renderEditor() {
    const d = EDIT.draft;
    const locked = isSent(EDIT.id);
    $('#ns-ed-title').textContent = EDIT.id;
    $('#ns-ed-dirty').hidden = !EDIT.dirty;
    $('#ns-ed-save').disabled = !EDIT.dirty;
    $('#ns-ed-lock').hidden = !locked;
    renderEditorHead();

    const typeKey = d.leader.slice(6, 8);
    const typeOpts = Object.entries(TYPES).map(([k, t]) => '<option value="' + k + '"' + (k === typeKey ? ' selected' : '') + '>' + esc(t.label) + ' (' + t.code + ')' + (t.verifie ? '' : ' — jamais testé') + '</option>').join('') +
      (TYPES[typeKey] ? '' : '<option value="' + esc(typeKey) + '" selected>Autre (' + esc(typeKey) + ')</option>');
    let html =
      '<div class="ns-bloc"><h3 class="ns-bloc__title"><span class="ns-bloc__n">—</span> Notice</h3>' +
      '<div class="ns-head-grid">' +
      '<label class="pro-field"><span class="pro-label">N° de notice (001)</span><input class="pro-input pro-mono" data-k="id" value="' + esc(d.id) + '" disabled></label>' +
      '<label class="pro-field"><span class="pro-label">Type de notice (leader)</span><select class="pro-input" data-k="type"' + (locked ? ' disabled' : '') + '>' + typeOpts + '</select></label>' +
      '<label class="pro-field"><span class="pro-label">Leader complet</span><input class="pro-input pro-mono" data-k="leader" value="' + esc(d.leader) + '" maxlength="24"' + (locked ? ' disabled' : '') + '></label>' +
      '</div>' +
      '<p class="pro-hint">Le 001 et le type sont définitifs une fois la notice créée dans Syracuse : le 001 sert à la retrouver pour une mise à jour, et le type ne change plus après la création.</p></div>';

    for (const [digit, name] of BLOCS) {
      const idxs = d.f.map((fl, i) => [fl, i]).filter(([fl]) => fl[0][0] === digit);
      html += '<div class="ns-bloc" data-bloc="' + digit + '"><h3 class="ns-bloc__title"><span class="ns-bloc__n">' + digit + 'XX</span> ' + esc(name) + '</h3>';
      const group = volumeOf(d);
      if (digit === '4') html += reliurePanelHtml(d, group);
      for (const [fl, i] of idxs) html += fieldHtml(fl, i, locked && fl[0] === '995', group);
      html += '<button type="button" class="pro-btn pro-btn--ghost pro-btn--sm ns-addfield" data-digit="' + digit + '">' + rpUI.icon('plus', { size: 14 }) + ' Ajouter une zone ' + digit + 'XX</button></div>';
    }
    $('#ns-ed-fields').innerHTML = html;
    renderEditorPreview();
    refreshEmbed();
  }

  function reliurePanelHtml(d, group) {
    const hors = (d.info || {}).horsVolume;
    if (!group) {
      if (!hors) return '';
      const n = (COTE_IDX.get(hors) || []).length;
      return '<div class="ns-reliure">' +
        '<p class="ns-reliure__title">' + rpUI.icon('link', { size: 16 }) + ' <strong>Retirée du volume ' + esc(hors) + '</strong>' + (n ? ' (' + n + ' autre' + (n > 1 ? 's' : '') + ' notice' + (n > 1 ? 's' : '') + ')' : '') + '</p>' +
        '<div class="ns-reliure__btns"><button type="button" class="pro-btn pro-btn--ghost pro-btn--sm" data-act="vol-rejoin">Remettre dans le volume</button></div></div>';
    }
    const key = volKeyOf(d);
    const isHead = group[0] === d.id;
    const get = id => id === d.id ? d : REC.get(id);
    let missing = 0;
    for (const id of group) missing += suggestedLinks(id, group).filter(([tag, t]) => !hasLink(get(id), tag, t)).length;
    // Cotes déjà conformes aux liens présents ?
    const tmp = new Map([[d.id, clone(d)]]);
    syncVolumeCotes(group, key, tmp);
    const coteTodo = [...tmp].some(([id, r]) => first(r, '995', 'k') !== first(get(id), '995', 'k'));
    const linked = volumeLinked(group, get).linked;
    const folio = folioOf;
    const ordre = { folio: 'ordre des folios', partiel: 'ordre des folios ; les parties sans folio sont placées après', registre: 'ordre incertain : aucun folio, ordre du registre (alphabétique)' }[group.ordre];
    const items = group.map(id => {
      const r = get(id);
      const tags = ['481', '482'].filter(t => hasLink(d, t, id));
      return '<li' + (id === d.id ? ' class="is-self"' : '') + '><span class="pro-mono">' + esc(id) + '</span> <span class="pro-cote">' + esc(first(r, '995', 'k') || '—') + '</span> ' + esc(first(r, '200', 'a').slice(0, 80)) +
        (folio(r) ? ' <span class="pro-muted">(' + esc(folio(r)) + ')</span>' : '') +
        (id === d.id ? ' <span class="ns-reliure__self">cette notice</span>' : tags.map(t => ' <span class="ns-reliure__tag">' + t + '</span>').join('')) + '</li>';
    }).join('');
    const todo = missing || coteTodo;
    return '<div class="ns-reliure">' +
      '<p class="ns-reliure__title">' + rpUI.icon('link', { size: 16 }) + ' <strong>Cote ' + esc(key) + ' partagée par ' + group.length + ' notices</strong> — parties d\'un même volume ?</p>' +
      '<ol class="ns-reliure__list">' + items + '</ol>' +
      '<p class="pro-hint">' + (isHead
        ? 'Suggestion : cette notice est la première du volume → <strong>481</strong> vers chacune des ' + (group.length - 1) + ' autres.'
        : 'Suggestion : cette notice suit ' + esc(group[0]) + ', première du volume → <strong>482</strong> vers elle.') +
      ' <span class="' + (group.ordre === 'folio' ? 'pro-muted' : 'ns-warn-text') + '">(' + ordre + ')</span></p>' +
      '<p class="pro-hint">Valider pose les liens dans <strong>toutes</strong> les notices du volume et numérote les cotes : ' + esc(key) + '-1 pour la première pièce, puis ' + esc(key) + '-2, ' + esc(key) + '-3… Une notice qui n\'a rien à faire là : ouvrez-la et « Retirer cette notice du volume ».</p>' +
      '<div class="ns-reliure__btns">' +
      '<button type="button" class="pro-btn pro-btn--secondary pro-btn--sm" data-act="link-suggest"' + (todo ? '' : ' disabled') + '>' + (todo ? 'Valider le volume (' + group.length + ' notices)' : 'Volume validé') + '</button>' +
      (linked.has(d.id) ? '<button type="button" class="pro-btn pro-btn--ghost pro-btn--sm" data-act="vol-leave">Retirer cette notice du volume</button>' : '') +
      '<button type="button" class="pro-btn pro-btn--ghost pro-btn--sm" data-act="link-add" data-tag="481">+ Lien 481</button>' +
      '<button type="button" class="pro-btn pro-btn--ghost pro-btn--sm" data-act="link-add" data-tag="482">+ Lien 482</button>' +
      '</div></div>';
  }

  function linkRowHtml(fl, group, selfId, locked) {
    const cur = subsOf(fl, '3')[0] || '';
    const sugg = group ? suggestedLinks(selfId, group).filter(([t]) => t === fl[0]).map(([, x]) => x) : [];
    let opts = '<option value="">— Choisir la notice liée —</option>';
    for (const id of (group || []).filter(x => x !== selfId)) {
      opts += '<option value="' + esc(id) + '"' + (id === cur ? ' selected' : '') + '>' + esc(id + ' · ' + first(REC.get(id), '200', 'a').slice(0, 70)) + (sugg.includes(id) ? ' (suggéré)' : '') + '</option>';
    }
    if (cur && !(group || []).includes(cur)) {
      opts += '<option value="' + esc(cur) + '" selected>' + esc(cur) +
        (REC.has(cur) ? ' · ' + esc(first(REC.get(cur), '200', 'a').slice(0, 70)) + ' (autre cote)' : ' (saisi en $3)') + '</option>';
    }
    const state = !cur || REC.has(cur) ? '' : /^(ARCHI)?\d+$/.test(cur) ? '<span class="pro-muted">notice Syracuse</span>' : '<span class="ns-warn-text">notice introuvable</span>';
    return '<div class="ns-link"><span class="pro-label">Notice liée</span>' +
      '<select class="pro-input" data-k="link" aria-label="Notice liée"' + (locked ? ' disabled' : '') + '>' + opts + '</select>' + state +
      (group ? '' : '<span class="pro-hint">Aucune autre notice avec la même cote : saisissez le n° en $3.</span>') + '</div>';
  }

  function fieldHtml(fl, i, locked, group) {
    const subs = [];
    for (let j = 0; j < fl[2].length; j += 2) {
      const code = fl[2][j], val = fl[2][j + 1];
      const name = (SUBS[fl[0]] || {})[code];
      subs.push('<div class="ns-sub" data-j="' + j + '">' +
        '<span class="ns-dollar">$</span><input class="pro-input ns-code" data-k="code" value="' + esc(code) + '" maxlength="1" aria-label="Code du sous-champ"' + (locked ? ' disabled' : '') + '>' +
        '<input class="pro-input ns-val" data-k="val" value="' + esc(val) + '" aria-label="Valeur ' + esc(fl[0] + '$' + code) + '"' + (name ? ' placeholder="' + esc(name) + '"' : '') + (locked ? ' disabled' : '') + '>' +
        (name ? '<span class="ns-subname">' + esc(name) + '</span>' : '<span class="ns-subname"></span>') +
        (locked ? '' : '<span class="ns-subbtns">' +
          '<button type="button" class="pro-btn pro-btn--ghost pro-btn--icon ns-mini" data-act="up" aria-label="Monter">' + rpUI.icon('arrowUp', { size: 14 }) + '</button>' +
          '<button type="button" class="pro-btn pro-btn--ghost pro-btn--icon ns-mini" data-act="down" aria-label="Descendre">' + rpUI.icon('arrowDown', { size: 14 }) + '</button>' +
          '<button type="button" class="pro-btn pro-btn--ghost pro-btn--icon ns-mini" data-act="delsub" aria-label="Supprimer le sous-champ">' + rpUI.icon('x', { size: 14 }) + '</button></span>') +
        '</div>');
    }
    return '<div class="ns-field' + (fl[0] === '995' ? ' ns-field--995' : '') + '" data-i="' + i + '">' +
      '<div class="ns-field__head">' +
      '<input class="pro-input ns-tag pro-mono" data-k="tag" value="' + esc(fl[0]) + '" maxlength="3" aria-label="Zone"' + (locked ? ' disabled' : '') + '>' +
      '<input class="pro-input ns-ind pro-mono" data-k="ind1" value="' + esc((fl[1] || '  ')[0].trim()) + '" maxlength="1" aria-label="Indicateur 1" placeholder="·"' + (locked ? ' disabled' : '') + '>' +
      '<input class="pro-input ns-ind pro-mono" data-k="ind2" value="' + esc((fl[1] || '  ')[1].trim()) + '" maxlength="1" aria-label="Indicateur 2" placeholder="·"' + (locked ? ' disabled' : '') + '>' +
      '<span class="ns-tagname">' + esc(TAGS[fl[0]] || '') + (locked ? ' — verrouillé : un import ne modifie pas un exemplaire existant' : '') +
      (fl[0] === '101' && langGuessPending(EDIT.draft) ? ' — <span class="ns-warn-text">devinée d\'après le titre, à vérifier</span>' : '') + '</span>' +
      (locked ? '' : '<span class="ns-fieldbtns">' +
        '<button type="button" class="pro-btn pro-btn--ghost pro-btn--sm" data-act="addsub">+ $</button>' +
        '<button type="button" class="pro-btn pro-btn--ghost pro-btn--icon ns-mini" data-act="dupfield" aria-label="Dupliquer la zone" title="Dupliquer la zone">' + rpUI.icon('clipboard', { size: 14 }) + '</button>' +
        '<button type="button" class="pro-btn pro-btn--ghost pro-btn--icon ns-mini" data-act="delfield" aria-label="Supprimer la zone" title="Supprimer la zone">' + rpUI.icon('x', { size: 14 }) + '</button></span>') +
      '</div>' + (fl[0] === '481' || fl[0] === '482' ? linkRowHtml(fl, group, EDIT.draft.id, locked) : '') +
      '<div class="ns-subs">' + subs.join('') + '</div></div>';
  }

  function renderEditorPreview() {
    if (!EDIT) return;
    const box = $('#ns-ed-xml');
    if (box.closest('details').open) box.textContent = recordXml(sortFields(clone(EDIT.draft)), { with995: true });
  }

  /* ── Modifications en lot ──────────────────────────────────────────── */
  const OPS = {
    set: { label: 'Remplir ou remplacer un sous-champ', fields: ['tag', 'code', 'value', 'setMode', 'ind'] },
    replace: { label: 'Rechercher et remplacer dans un sous-champ', fields: ['tag', 'codeAny', 'find', 'repl', 'regex', 'caseSensitive'] },
    affix: { label: 'Ajouter un début ou une fin de texte', fields: ['tag', 'code', 'prefix', 'suffix'] },
    addField: { label: 'Ajouter une zone complète', fields: ['tag', 'ind', 'raw'] },
    copy: { label: 'Copier un sous-champ vers un autre', fields: ['tag', 'code', 'toTag', 'toCode', 'setMode', 'ind'] },
    delSub: { label: 'Supprimer un sous-champ', fields: ['tag', 'code', 'cond'] },
    delField: { label: 'Supprimer une zone entière', fields: ['tag', 'cond'] },
    type: { label: 'Changer le type de notice', fields: ['typeKey'] },
    exclude: { label: 'Écarter de l\'envoi / réintégrer', fields: ['exclude'] },
    link: { label: 'Lier les parties de même cote (481/482)', fields: [] },
    langOk: { label: 'Marquer la langue devinée comme vérifiée', fields: [] },
  };

  // Valeur avec variables : {001}, {cote} (= 995$k), {200$a}…
  function fill(tpl, rec) {
    return tpl.replace(/\{(001|cote|(\d{3})\$([a-z0-9]))\}/gi, (m, all, tag, code) => {
      if (all === '001') return rec.id;
      if (all.toLowerCase() === 'cote') return first(rec, '995', 'k');
      return first(rec, tag, code.toLowerCase());
    });
  }
  function parseRaw(raw) { // « $a valeur $b valeur » → [code, valeur…]
    const out = [];
    const re = /\$([a-z0-9])\s?([^$]*)/gi;
    let m;
    while ((m = re.exec(raw))) out.push(m[1].toLowerCase(), m[2].trim());
    return out;
  }
  function condOk(fl, code, cond) {
    if (!cond) return true;
    const vals = code ? subsOf(fl, code) : fl[2].filter((x, i) => i % 2);
    return vals.some(v => v.toLowerCase().includes(cond.toLowerCase()));
  }

  // Applique une opération à une copie de la notice. Renvoie la copie, ou null
  // si rien ne change. `touches` : zones modifiées (pour les verrous).
  function applyOp(rec, op) {
    const r = clone(rec);
    const tag = op.tag, code = op.code;
    let did = false;
    const setIn = (fl, c, v) => {
      for (let i = 0; i < fl[2].length; i += 2) if (fl[2][i] === c) {
        if (op.setMode === 'ifEmpty' && fl[2][i + 1]) return false;
        if (fl[2][i + 1] === v) return false;
        fl[2][i + 1] = v; return true;
      }
      fl[2].push(c, v); return true;
    };
    switch (op.type) {
      case 'set':
      case 'copy': {
        const v = op.type === 'set' ? fill(op.value, rec) : first(rec, tag, code);
        if (op.type === 'copy' && !v) return null;
        const tTag = op.type === 'set' ? tag : op.toTag, tCode = op.type === 'set' ? code : op.toCode;
        const fls = fieldsOf(r, tTag);
        if (op.setMode === 'newField' || !fls.length) { r.f.push([tTag, op.ind, [tCode, v]]); did = true; }
        else for (const fl of fls) if (setIn(fl, tCode, v)) did = true;
        break;
      }
      case 'replace': {
        let re;
        try {
          re = op.regex ? new RegExp(op.find, op.caseSensitive ? 'g' : 'gi')
            : new RegExp(op.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), op.caseSensitive ? 'g' : 'gi');
        } catch (e) { throw new Error('Expression régulière invalide : ' + e.message); }
        for (const fl of fieldsOf(r, tag)) for (let i = 0; i < fl[2].length; i += 2) {
          if (code && fl[2][i] !== code) continue;
          const nv = fl[2][i + 1].replace(re, op.repl);
          if (nv !== fl[2][i + 1]) { fl[2][i + 1] = nv; did = true; }
        }
        break;
      }
      case 'affix':
        for (const fl of fieldsOf(r, tag)) for (let i = 0; i < fl[2].length; i += 2) {
          if (fl[2][i] !== code) continue;
          let v = fl[2][i + 1];
          const p = fill(op.prefix, rec), s = fill(op.suffix, rec);
          if (p && !v.startsWith(p)) v = p + v;
          if (s && !v.endsWith(s)) v = v + s;
          if (v !== fl[2][i + 1]) { fl[2][i + 1] = v; did = true; }
        }
        break;
      case 'addField': {
        const subs = parseRaw(fill(op.raw, rec));
        if (!subs.length) return null;
        const txt = JSON.stringify(subs);
        if (fieldsOf(r, tag).some(fl => JSON.stringify(fl[2]) === txt)) return null; // déjà présente à l'identique
        r.f.push([tag, op.ind, subs]); did = true;
        break;
      }
      case 'delSub':
        for (const fl of fieldsOf(r, tag)) {
          if (!condOk(fl, code, op.cond)) continue;
          const n = fl[2].length;
          const s = []; for (let i = 0; i < n; i += 2) if (fl[2][i] !== code) s.push(fl[2][i], fl[2][i + 1]);
          if (s.length !== n) { fl[2] = s; did = true; }
        }
        r.f = r.f.filter(fl => fl[2].length);
        break;
      case 'delField': {
        const n = r.f.length;
        r.f = r.f.filter(fl => fl[0] !== tag || !condOk(fl, '', op.cond));
        did = r.f.length !== n;
        break;
      }
      case 'langOk':
        if (!langGuessPending(r)) return null;
        r.info = Object.assign({}, r.info, { langueVerifiee: true });
        did = true;
        break;
      case 'link': {
        const group = volumeOf(r);
        if (!group) return null;
        for (const [t, target] of suggestedLinks(r.id, group)) if (!hasLink(r, t, target)) { r.f.push([t, '  ', linkSubs(target)]); did = true; }
        // Titre/type des liens existants recalés sur la notice liée.
        for (const fl of fieldsOf(r, '481').concat(fieldsOf(r, '482'))) {
          const target = subsOf(fl, '3')[0];
          if (!target || !REC.has(target)) continue;
          const before = JSON.stringify(fl[2]);
          setLinkTarget(fl, target);
          if (JSON.stringify(fl[2]) !== before) did = true;
        }
        break;
      }
      case 'type': {
        const l = leaderFor(r, op.typeKey);
        if (l === r.leader) return null;
        r.leader = l;
        const mention = TYPES[op.typeKey] && TYPES[op.typeKey].mention;
        const f200 = fieldsOf(r, '200')[0];
        if (mention && f200) setIn(f200, 'b', mention);
        did = true;
        break;
      }
    }
    return did ? sortFields(r) : null;
  }

  function readOp() {
    const type = $('#ns-op').value;
    const v = id => { const el = $('#ns-op-' + id); return el ? (el.type === 'checkbox' ? el.checked : el.value) : ''; };
    const op = {
      type,
      tag: v('tag').trim(), code: (v('code') || '').trim().toLowerCase(),
      value: v('value'), setMode: v('setMode') || 'replace',
      ind: ((v('ind1') || ' ') + (v('ind2') || ' ')).slice(0, 2).replace(/[^ \w]/g, ' '),
      find: v('find'), repl: v('repl'), regex: v('regex'), caseSensitive: v('caseSensitive'),
      prefix: v('prefix'), suffix: v('suffix'), raw: v('raw'),
      toTag: v('toTag').trim(), toCode: (v('toCode') || '').trim().toLowerCase(),
      cond: v('cond'), typeKey: v('typeKey'), exclude: v('exclude'),
    };
    if (type === 'replace') op.code = (v('codeAny') || '').trim().toLowerCase();
    const needTag = OPS[type].fields.includes('tag');
    if (needTag && !/^\d{3}$/.test(op.tag)) throw new Error('Indiquez une zone sur 3 chiffres (ex. 200).');
    if (OPS[type].fields.includes('code') && !/^[a-z0-9]$/.test(op.code)) throw new Error('Indiquez le code du sous-champ (une lettre ou un chiffre, ex. a).');
    if (type === 'copy' && (!/^\d{3}$/.test(op.toTag) || !/^[a-z0-9]$/.test(op.toCode))) throw new Error('Indiquez la zone et le sous-champ de destination.');
    if (type === 'replace' && !op.find) throw new Error('Indiquez le texte à rechercher.');
    if (type === 'affix' && !op.prefix && !op.suffix) throw new Error('Indiquez un début ou une fin de texte.');
    if (type === 'addField' && !parseRaw(op.raw).length) throw new Error('Écrivez les sous-champs sous la forme « $a texte $b texte ».');
    return op;
  }
  function describeOp(op) {
    const z = op.tag + (op.code ? '$' + op.code : '');
    const vis = s => String(s).replace(/ /g, '␣'); // espaces visibles : « Ms␣ » → « Ms »
    switch (op.type) {
      case 'set': return z + ' = « ' + op.value + ' »' + (op.setMode === 'ifEmpty' ? ' (si vide)' : op.setMode === 'newField' ? ' (nouvelle zone)' : '');
      case 'replace': return op.tag + (op.code ? '$' + op.code : '') + ' : « ' + vis(op.find) + ' » → « ' + vis(op.repl) + ' »';
      case 'affix': return z + ' : ' + [op.prefix && 'début « ' + op.prefix + ' »', op.suffix && 'fin « ' + op.suffix + ' »'].filter(Boolean).join(', ');
      case 'addField': return 'Ajout ' + op.tag + ' ' + op.raw;
      case 'copy': return z + ' → ' + op.toTag + '$' + op.toCode;
      case 'delSub': return 'Suppression ' + z + (op.cond ? ' (si « ' + op.cond + ' »)' : '');
      case 'delField': return 'Suppression zone ' + op.tag + (op.cond ? ' (si « ' + op.cond + ' »)' : '');
      case 'type': return 'Type → ' + (TYPES[op.typeKey] || {}).label;
      case 'exclude': return op.exclude === 'out' ? 'Écartées de l\'envoi' : 'Réintégrées à l\'envoi';
      case 'link': return 'Liens 481/482 entre parties de même cote';
      case 'langOk': return 'Langue devinée marquée vérifiée';
    }
    return op.type;
  }
  // Une notice déjà dans Syracuse : ni type ni exemplaire modifiables par import.
  function lockedFor(id, op) {
    if (!isSent(id)) return false;
    if (op.type === 'type') return true;
    if (op.type === 'exclude') return true;
    return op.tag === '995' || op.toTag === '995';
  }

  function batchTargets() {
    const scope = document.querySelector('input[name="ns-scope"]:checked').value;
    return scope === 'sel' ? ORDER.filter(id => SELECTED.has(id)) : FILTERED.map(s => s.id);
  }

  let PREVIEW = null;
  function previewBatch() {
    let op;
    try { op = readOp(); } catch (e) { rpUI.toast(e.message, { type: 'warn' }); return; }
    const ids = batchTargets();
    if (!ids.length) { rpUI.toast('Aucune notice visée : cochez des notices ou changez de filtre.', { type: 'warn' }); return; }
    let changes = [];
    let locked = 0, same = 0;
    try {
      for (const id of ids) {
        if (lockedFor(id, op)) { locked++; continue; }
        if (op.type === 'exclude') {
          const out = op.exclude === 'out';
          if (!!(WORK.status[id] && WORK.status[id].ecartee) === out) same++;
          else changes.push({ id, after: null });
          continue;
        }
        const after = applyOp(REC.get(id), op);
        if (after) changes.push({ id, after }); else same++;
      }
    } catch (e) { rpUI.toast(e.message, { type: 'error' }); return; }
    if (op.type === 'link') {
      // Cotes des volumes touchés numérotées comme dans l'éditeur (peut
      // toucher une partie hors du filtre, visée par un 481 de la première).
      const work = new Map(changes.map(c => [c.id, c.after]));
      const vols = new Map();
      for (const id of ids) { const r = work.get(id) || REC.get(id); const g = volumeOf(r); if (g) vols.set(volKeyOf(r), g); }
      for (const [k, g] of vols) syncVolumeCotes(g, k, work);
      changes = [...work].filter(([id, r]) => differs(REC.get(id), r)).map(([id, after]) => ({ id, after: sortFields(after) }));
      const inIds = new Set(ids);
      same = Math.max(0, ids.length - locked - changes.filter(c => inIds.has(c.id)).length);
    }
    PREVIEW = { op, changes };
    const box = $('#ns-preview');
    box.hidden = false;
    let html = '<p class="ns-preview__sum"><strong>' + fmtN(changes.length) + '</strong> notice' + (changes.length > 1 ? 's' : '') + ' modifiée' + (changes.length > 1 ? 's' : '') +
      ' · ' + fmtN(same) + ' inchangée' + (same > 1 ? 's' : '') +
      (locked ? ' · <span class="ns-warn-text">' + fmtN(locked) + ' déjà dans Syracuse, ignorée' + (locked > 1 ? 's' : '') + ' (type, exemplaire ou statut verrouillés)</span>' : '') + '</p>';
    if (op.type !== 'exclude') {
      html += '<div class="ns-diffs">' + changes.slice(0, 12).map(c => {
        const before = REC.get(c.id).f.map(fieldText), after = c.after.f.map(fieldText);
        const rm = before.filter(x => !after.includes(x)), add = after.filter(x => !before.includes(x));
        const lead = (REC.get(c.id).leader !== c.after.leader ? '<div class="ns-del">leader ' + esc(REC.get(c.id).leader) + '</div><div class="ns-add">leader ' + esc(c.after.leader) + '</div>' : '') +
          (c.after.info && c.after.info.langueVerifiee && !(REC.get(c.id).info || {}).langueVerifiee ? '<div class="ns-add">langue ' + esc(langueNom(first(c.after, '101', 'a'))) + ' vérifiée</div>' : '');
        return '<div class="ns-diff"><div class="ns-diff__id pro-mono">' + esc(c.id) + ' · ' + esc(SUMMARY.get(c.id).titre.slice(0, 70)) + '</div>' + lead +
          rm.map(x => '<div class="ns-del">' + esc(x) + '</div>').join('') + add.map(x => '<div class="ns-add">' + esc(x) + '</div>').join('') + '</div>';
      }).join('') + '</div>' + (changes.length > 12 ? '<p class="pro-hint">… et ' + fmtN(changes.length - 12) + ' autre(s).</p>' : '');
    }
    html += '<div class="ns-preview__actions"><button type="button" class="pro-btn pro-btn--primary" id="ns-apply"' + (changes.length ? '' : ' disabled') + '>Appliquer à ' + fmtN(changes.length) + ' notice' + (changes.length > 1 ? 's' : '') + '</button>' +
      '<button type="button" class="pro-btn pro-btn--ghost" id="ns-preview-close">Fermer l\'aperçu</button></div>';
    box.innerHTML = html;
    box.scrollIntoView({ block: 'nearest' });
    refreshEmbed();
  }

  function applyBatch() {
    if (!PREVIEW || !PREVIEW.changes.length) return;
    const { op, changes } = PREVIEW;
    const before = {};
    const statusBefore = {};
    for (const c of changes) {
      if (op.type === 'exclude') {
        statusBefore[c.id] = WORK.status[c.id] ? clone(WORK.status[c.id]) : null;
        const st = WORK.status[c.id] || (WORK.status[c.id] = {});
        if (op.exclude === 'out') st.ecartee = Date.now(); else delete st.ecartee;
        if (!Object.keys(st).length) delete WORK.status[c.id];
      } else {
        before[c.id] = clone(REC.get(c.id));
        putRecord(c.after);
      }
    }
    const entry = pushHistory(describeOp(op) + ' — ' + fmtN(changes.length) + ' notice(s)', op.type === 'exclude' ? { _status: statusBefore } : before);
    PREVIEW = null;
    $('#ns-preview').hidden = true;
    changed();
    rpUI.toast({ title: fmtN(changes.length) + ' notice(s) modifiée(s).', text: describeOp(op) }, { type: 'ok', action: { label: 'Annuler', onClick: () => {
      if (WORK.history[0] === entry) undoHistory(0);
      else rpUI.toast('Une autre modification a suivi : celle-ci n\'est plus annulable.', { type: 'warn' });
    } } });
  }

  function undoHistory(index) {
    const h = WORK.history[index];
    if (!h || !h.before) return;
    if (h.before && h.before._status) {
      for (const id of Object.keys(h.before._status)) {
        if (h.before._status[id]) WORK.status[id] = h.before._status[id]; else delete WORK.status[id];
      }
    } else restoreSnapshot(h.before);
    WORK.history.splice(index, 1);
    if (EDIT && h.before[EDIT.id] !== undefined) EDIT = REC.has(EDIT.id) ? { id: EDIT.id, draft: clone(REC.get(EDIT.id)), dirty: false } : null;
    changed('Annulé : ' + h.label);
    if (EDIT) renderEditor(); else if (!$('#ns-editor').hidden) closeEditor();
  }

  function renderHistory() {
    const box = $('#ns-history');
    if (!WORK.history.length) { box.innerHTML = '<p class="pro-muted">Aucune modification enregistrée pour l\'instant.</p>'; return; }
    box.innerHTML = '<ol class="ns-hist">' + WORK.history.map((h, i) =>
      '<li><span>' + esc(h.label) + ' <span class="pro-muted">· ' + rpUI.fmt.ago(h.ts) + '</span></span>' +
      (i === 0 && h.before ? '<button type="button" class="pro-btn pro-btn--ghost pro-btn--sm" data-undo="' + i + '">Annuler</button>' : '') + '</li>').join('') + '</ol>' +
      '<p class="pro-hint">Seule la dernière modification peut être annulée (les suivantes s\'appuient sur elle). 10 modifications gardées.</p>';
  }

  function renderOpForm() {
    const type = $('#ns-op').value;
    const f = OPS[type].fields;
    const show = (name, on) => { const el = document.querySelector('[data-opf="' + name + '"]'); if (el) el.hidden = !on; };
    ['tag', 'code', 'codeAny', 'value', 'setMode', 'ind', 'find', 'repl', 'regex', 'caseSensitive', 'prefix', 'suffix', 'raw', 'toTag', 'toCode', 'cond', 'typeKey', 'exclude']
      .forEach(n => show(n, f.includes(n) || (n === 'toCode' && f.includes('toTag'))));
    $('#ns-op-help').textContent = {
      set: 'Écrit la valeur dans le sous-champ de chaque zone trouvée ; crée la zone si la notice ne l\'a pas. Variables possibles : {001}, {cote}, {200$a}…',
      replace: 'Remplace un texte par un autre dans le sous-champ indiqué (tous les sous-champs de la zone si le code est vide).',
      affix: 'Ajoute un texte au début et/ou à la fin, sans le doubler s\'il y est déjà.',
      addField: 'Ajoute une zone entière à chaque notice, sauf si une zone identique existe déjà. Variables possibles.',
      copy: 'Recopie la valeur d\'un sous-champ dans un autre (dans la même notice).',
      delSub: 'Retire le sous-champ de chaque zone ; une zone devenue vide disparaît. Condition facultative : seulement si la zone contient ce texte.',
      delField: 'Retire la zone entière. Condition facultative : seulement si la zone contient ce texte.',
      type: 'Change le type (leader) et la mention du type en 200$b. Impossible pour une notice déjà créée dans Syracuse.',
      exclude: 'Une notice écartée reste dans l\'outil mais n\'est jamais exportée.',
      langOk: 'Confirme la langue proposée d\'après le titre (101$a) sans la changer : à faire après avoir contrôlé le lot (filtrez par exemple sur le contrôle « Langue devinée » et cherchez « Biblia »). Pour corriger une langue, utilisez plutôt « Remplir ou remplacer » sur 101 $a : une langue changée n\'est plus signalée.',
      link: 'Pour chaque notice dont la cote (995$k) est partagée : la première du volume (plus petit folio de départ) reçoit un 481 vers chacune des autres, les autres un 482 vers la première. $3, $t et $b sont remplis d\'après la notice liée ; les liens déjà présents sont gardés et leur titre recalé. Les cotes des parties liées sont ensuite numérotées : <cote>-1 pour la première pièce, puis -2, -3… (sauf notices déjà dans Syracuse).',
    }[type];
    $('#ns-preview').hidden = true;
    PREVIEW = null;
    refreshEmbed();
  }

  function renderBatchScope() {
    const n = SELECTED.size;
    $('#ns-scope-sel-n').textContent = fmtN(n);
    $('#ns-scope-filter-n').textContent = fmtN(FILTERED.length);
    $('#ns-scope-sel').disabled = !n;
    if (!n) $('#ns-scope-filter').checked = true;
  }

  /* ── Export MARC-XML ───────────────────────────────────────────────── */
  const xmlEsc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  function recordXml(rec, opts) {
    const lines = ['<record xmlns="http://www.loc.gov/MARC21/slim">',
      '  <leader>' + xmlEsc(rec.leader) + '</leader>',
      '  <controlfield tag="001">' + xmlEsc(rec.id) + '</controlfield>'];
    for (const fl of rec.f) {
      if (fl[0] === '995' && !opts.with995) continue;
      if (LINK_TAGS.has(fl[0]) && !opts.withLinks) continue;
      const ind = (fl[1] || '  ') + '  ';
      lines.push('  <datafield tag="' + fl[0] + '" ind1="' + xmlEsc(ind[0]) + '" ind2="' + xmlEsc(ind[1]) + '">');
      for (let i = 0; i < fl[2].length; i += 2) lines.push('    <subfield code="' + xmlEsc(fl[2][i]) + '">' + xmlEsc(fl[2][i + 1]) + '</subfield>');
      lines.push('  </datafield>');
    }
    lines.push('</record>');
    return lines.join('\n');
  }

  function exportSets() {
    const scope = $('#ns-exp-scope').value;
    const base = scope === 'sel' ? ORDER.filter(id => SELECTED.has(id)) : scope === 'filter' ? FILTERED.map(s => s.id) : ORDER;
    const create = [], createBlocked = [], update = [], updateWaiting = [];
    for (const id of base) {
      const s = SUMMARY.get(id);
      if (s.st === 'brouillon') (s.err ? createBlocked : create).push(id);
      else if (s.st === 'modifiee') (pendingLinkTargets(REC.get(id)).length ? updateWaiting : update).push(id);
    }
    return { create, createBlocked, update, updateWaiting };
  }
  function renderExport() {
    const { create, createBlocked, update, updateWaiting } = exportSets();
    $('#ns-exp-create-n').textContent = fmtN(create.length);
    $('#ns-exp-create').disabled = !create.length;
    const linked = create.filter(id => hasLinks(REC.get(id))).length;
    $('#ns-exp-links').innerHTML = linked
      ? rpUI.icon('info', { size: 15 }) + ' ' + fmtN(linked) + ' de ces notices ont des liens 481/482 : ils ne partent pas dans ce fichier. Une fois le rapport de création déposé, elles passent « À mettre à jour » et leurs liens partent dans le fichier de mise à jour.'
      : '';
    $('#ns-exp-waiting').innerHTML = updateWaiting.length
      ? rpUI.icon('warn', { size: 15 }) + ' ' + fmtN(updateWaiting.length) + ' notice(s) attendent : leurs 481/482 visent une notice pas encore dans Syracuse (sinon Syracuse créerait une notice provisoire au mauvais type). Créez d\'abord ces notices-là.'
      : '';
    $('#ns-exp-blocked').innerHTML = createBlocked.length
      ? rpUI.icon('error', { size: 15 }) + ' ' + fmtN(createBlocked.length) + ' notice(s) à créer ont une erreur bloquante et ne seront pas exportées. <button type="button" class="pro-link" id="ns-show-blocked">Les afficher</button>'
      : '';
    const untested = create.filter(id => !SUMMARY.get(id).type.verifie);
    $('#ns-exp-untested').innerHTML = untested.length
      ? rpUI.icon('warn', { size: 15 }) + ' ' + fmtN(untested.length) + ' notice(s) d\'un type jamais testé à l\'import (' +
        [...new Set(untested.map(id => SUMMARY.get(id).type.label))].join(', ') + ') : créez-en d\'abord une seule et vérifiez son type dans Syracuse.'
      : '';
    $('#ns-exp-update-n').textContent = fmtN(update.length);
    $('#ns-exp-update').disabled = !update.length;
    const le = WORK.lastExport;
    $('#ns-last-export').innerHTML = le
      ? 'Dernier fichier : <strong>' + esc(le.file) + '</strong> (' + fmtN(le.ids.length) + ' notice(s), ' + (le.mode === 'create' ? 'création' : 'mise à jour') + ', ' + rpUI.fmt.ago(le.ts) + ').'
      : 'Aucun fichier exporté pour l\'instant.';
    $('#ns-mark-sent').disabled = !le;
  }

  function download(text, name, type) {
    const blob = new Blob([text], { type });
    const a = document.createElement('a');
    a.download = name;
    a.href = URL.createObjectURL(blob);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 500);
  }
  const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()); };

  function doExport(mode) {
    const { create, update } = exportSets();
    const ids = mode === 'create' ? create : update;
    if (!ids.length) return;
    const xml = '<?xml version="1.0" encoding="UTF-8"?>\n<collection>\n' +
      ids.map(id => recordXml(REC.get(id), { with995: mode === 'create', withLinks: mode !== 'create' })).join('\n') + '\n</collection>\n';
    const file = 'notices-syracuse-' + (mode === 'create' ? 'creation' : 'mise-a-jour') + '-' + stamp() + '-' + ids.length + '.xml';
    download(xml, file, 'application/xml');
    // Instantané de ce qui a été exporté : c'est ce contenu que Syracuse aura,
    // même si la notice est retouchée avant que le rapport d'import revienne.
    const snap = {};
    // En création, Syracuse n'a reçu que la notice sans liens.
    for (const id of ids) snap[id] = { h: hashOf(mode === 'create' ? withoutLinks(REC.get(id)) : REC.get(id)), e: JSON.stringify(fieldsOf(REC.get(id), '995')) };
    WORK.lastExport = { mode, ids, file, ts: Date.now(), snap };
    scheduleSave();
    renderExport();
    rpUI.toast({ title: fmtN(ids.length) + ' notice(s) exportée(s).', text: 'Importez ' + file + ' dans Syracuse, puis déposez le rapport d\'import ici.' }, { type: 'ok', timeout: 9000 });
  }

  function markSent(entries, source) {
    // entries : [{id, syracuseId?}] — notices confirmées créées/mises à jour.
    const snap = (WORK.lastExport && WORK.lastExport.snap) || {};
    const before = {};
    let n = 0;
    for (const e of entries) {
      if (!REC.has(e.id)) continue;
      before[e.id] = WORK.status[e.id] ? clone(WORK.status[e.id]) : null;
      const prev = WORK.status[e.id] || {};
      const sn = snap[e.id];
      WORK.status[e.id] = {
        sent: Date.now(),
        sentHash: sn ? sn.h : hashOf(e.action === 'créée' ? withoutLinks(REC.get(e.id)) : REC.get(e.id)),
        // L'exemplaire ne se transmet qu'à la création : on garde le 995 de la
        // première création comme référence, jamais celui d'une mise à jour.
        sent995: prev.sent995 !== undefined ? prev.sent995 : (sn ? sn.e : JSON.stringify(fieldsOf(REC.get(e.id), '995'))),
        syracuseId: e.syracuseId || prev.syracuseId || null,
      };
      n++;
    }
    pushHistory(fmtN(n) + ' notice(s) marquée(s) importée(s) (' + source + ')', { _status: before });
    changed();
    return n;
  }

  /* ── Rapport d'import Syracuse (.log, ou le .zip tel quel) ─────────── */
  async function readReport(file) {
    const buf = new Uint8Array(await file.arrayBuffer());
    const texts = [];
    if (buf[0] === 0x50 && buf[1] === 0x4b) {
      for (const entry of await unzip(buf)) if (/\.log$/i.test(entry.name)) texts.push(decodeText(entry.data));
      if (!texts.length) throw new Error('Aucun fichier .log dans cette archive.');
    } else texts.push(decodeText(buf));
    return texts.join('\n');
  }
  function decodeText(bytes) {
    const utf8 = new TextDecoder('utf-8').decode(bytes);
    return utf8.includes('�') ? new TextDecoder('windows-1252').decode(bytes) : utf8;
  }
  async function unzip(buf) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('Archive .zip illisible.');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const out = [];
    for (let k = 0; k < count; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true);
      const nameLen = dv.getUint16(p + 28, true), extra = dv.getUint16(p + 30, true), comment = dv.getUint16(p + 32, true);
      const local = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nameLen));
      const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      const raw = buf.subarray(start, start + size);
      let data = raw;
      if (method === 8) data = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
      else if (method !== 0) continue;
      out.push({ name, data });
      p += 46 + nameLen + extra + comment;
    }
    return out;
  }
  function parseReport(text) {
    const ok = [], errors = [];
    const reOk = /La notice a été (créée|mise à jour) \(Id d'origine : ([^)]+)\)\. Id : (\d+)/g;
    let m;
    while ((m = reOk.exec(text))) ok.push({ id: m[2].trim(), syracuseId: m[3], action: m[1] });
    const reErr = /La notice est en erreur \(Id d'origine : ([^)]+)\)\.\s*(.*?)(?: -- |\r?\n)/g;
    while ((m = reErr.exec(text))) errors.push({ id: m[1].trim(), msg: m[2].replace(/^Problème sur une méthode\s*/, '').trim() });
    const sum = /Notices à traiter : (\d+) -- Notices créées : (\d+) -- Notices mise à jour : (\d+) -- Notices rejetées : (\d+) -- Notices ignorées dans le fichier : (\d+) -- Notices en erreur : (\d+)/.exec(text);
    const traitement = (/Traitement à\s+appliquer : ([^)]+)\)/.exec(text) || [])[1] || '';
    return { ok, errors, sum, traitement };
  }
  async function handleReport(file) {
    let rep;
    try { rep = parseReport(await readReport(file)); } catch (e) { rpUI.toast({ title: 'Rapport illisible.', text: e.message }, { type: 'error' }); return; }
    const known = rep.ok.filter(e => REC.has(e.id));
    const unknown = rep.ok.filter(e => !REC.has(e.id));
    const box = $('#ns-report');
    let html = '';
    if (rep.traitement && !/RECO995_IMP/.test(rep.traitement)) html += '<p class="ns-issue ns-issue--warn">Traitement utilisé : ' + esc(rep.traitement) + '. Les essais ont été faits avec GENERIQUE#RECO995_IMP : un autre traitement ne retrouve pas les notices déjà créées.</p>';
    if (rep.sum) html += '<p>' + ['à traiter', 'créées', 'mises à jour', 'rejetées', 'ignorées', 'en erreur'].map((l, i) => '<strong>' + rep.sum[i + 1] + '</strong> ' + l).join(' · ') + '</p>';
    if (rep.errors.length) html += '<p class="ns-warn-text">Notices en erreur :</p><ul class="ns-issues">' + rep.errors.map(e => '<li class="ns-issue ns-issue--err"><span class="pro-mono">' + esc(e.id) + '</span> — ' + esc(e.msg) + '</li>').join('') + '</ul>';
    // « mise à jour » d'une notice jamais envoyée : Syracuse avait déjà une
    // notice provisoire à ce 001 (lien posé avant elle), au type figé CART.
    const stub = known.filter(e => e.action === 'mise à jour' && !isSent(e.id));
    if (stub.length) html += '<p class="ns-issue ns-issue--warn">' + fmtN(stub.length) + ' notice(s) jamais envoyée(s) ont été « mises à jour » et non « créées » : Syracuse en avait déjà une notice provisoire, sans doute au mauvais type (CART). Vérifiez leur type ; si besoin, supprimez-les dans Syracuse et recréez-les : ' +
      stub.map(e => '<span class="pro-mono">' + esc(e.id) + '</span> (Id ' + esc(e.syracuseId) + ')').join(', ') + '</p>';
    if (unknown.length) html += '<p class="pro-hint">' + fmtN(unknown.length) + ' notice(s) du rapport ne sont pas dans cet outil (essais TESTMS…) : ignorées.</p>';
    if (known.length) {
      html += '<p>' + fmtN(known.length) + ' notice(s) de l\'outil confirmée(s) par Syracuse.</p>' +
        '<button type="button" class="pro-btn pro-btn--primary" id="ns-report-apply">Les marquer « Dans Syracuse »</button>';
    }
    box.innerHTML = html || '<p class="pro-muted">Aucune ligne de notice reconnue dans ce rapport.</p>';
    box.hidden = false;
    const btn = $('#ns-report-apply');
    if (btn) btn.addEventListener('click', () => {
      const n = markSent(known, 'rapport ' + file.name);
      btn.disabled = true;
      rpUI.toast(fmtN(n) + ' notice(s) marquée(s) « Dans Syracuse ».', { type: 'ok' });
    });
    refreshEmbed();
  }

  /* ── Sauvegarde fichier ────────────────────────────────────────────── */
  function exportBackup() {
    const data = { format: 'rp-notices-syracuse', version: 1, exportedAt: new Date().toISOString(),
      overrides: WORK.overrides, added: WORK.added, status: WORK.status, nextNumber: WORK.nextNumber, lastExport: WORK.lastExport };
    download(JSON.stringify(data), 'notices-syracuse-sauvegarde-' + stamp() + '.json', 'application/json');
    try { localStorage.setItem('rp_notices_syracuse_backup', String(Date.now())); } catch (e) { /* ignoré */ }
    renderBackupInfo();
  }
  async function importBackup(file) {
    let data;
    try { data = JSON.parse(await file.text()); } catch (e) { rpUI.toast('Fichier de sauvegarde illisible.', { type: 'error' }); return; }
    if (!data || data.format !== 'rp-notices-syracuse') { rpUI.toast('Ce fichier n\'est pas une sauvegarde de cet outil.', { type: 'error' }); return; }
    const ok = await rpUI.confirmInline($('#ns-backup-import-label'), 'Remplacer tout le travail de ce poste par cette sauvegarde (' + (data.exportedAt || '').slice(0, 10) + ') ?', { okLabel: 'Remplacer', danger: true });
    if (!ok) return;
    WORK = Object.assign(emptyWork(), { overrides: data.overrides || {}, added: data.added || [], status: data.status || {}, nextNumber: data.nextNumber || 0, lastExport: data.lastExport || null });
    rebuildWorking();
    changed('Sauvegarde restaurée.');
  }
  function renderBackupInfo() {
    let ts = null;
    try { ts = Number(localStorage.getItem('rp_notices_syracuse_backup')) || null; } catch (e) { /* ignoré */ }
    const local = Object.keys(WORK.overrides).length, st = Object.keys(WORK.status).length;
    $('#ns-backup-info').innerHTML =
      '<div class="pro-kv"><span>Notices modifiées ou créées sur ce poste</span><strong>' + fmtN(local) + '</strong></div>' +
      '<div class="pro-kv"><span>Statuts d\'envoi enregistrés</span><strong>' + fmtN(st) + '</strong></div>' +
      '<div class="pro-kv"><span>Dernière sauvegarde téléchargée</span><strong>' + (ts ? rpUI.fmt.date(ts) + '<small>' + rpUI.fmt.ago(ts) + '</small>' : 'jamais') + '</strong></div>';
  }

  /* ── Construction du jeu de travail ────────────────────────────────── */
  function rebuildWorking() {
    REC = new Map();
    ORDER = [];
    for (const [id, rec] of SEED) { REC.set(id, WORK.overrides[id] || rec); ORDER.push(id); }
    for (const id of WORK.added) if (WORK.overrides[id] && !REC.has(id)) { REC.set(id, WORK.overrides[id]); ORDER.push(id); }
    for (const id of [...SELECTED]) if (!REC.has(id)) SELECTED.delete(id);
  }

  function duplicateRecord(srcId) {
    const n = nextNumber();
    const id = ID_PREFIX + String(n).padStart(ID_DIGITS, '0');
    const rec = clone(REC.get(srcId));
    rec.id = id;
    for (const fl of fieldsOf(rec, '995')) for (let i = 0; i < fl[2].length; i += 2) {
      if (fl[2][i] === 'f') fl[2][i + 1] = fakeBarcode(n);
    }
    if (rec.info) rec.info = Object.assign({}, rec.info, { fonds: rec.info.fonds });
    WORK.overrides[id] = rec;
    WORK.added.push(id);
    REC.set(id, rec);
    ORDER.push(id);
    const before = {}; before[id] = null;
    pushHistory('Notice ' + id + ' créée (copie de ' + srcId + ')', before);
    changed('Notice ' + id + ' créée, code-barre fictif ' + fakeBarcode(n) + '.');
    openEditor(id);
  }

  /* ── Écouteurs ─────────────────────────────────────────────────────── */
  function bind() {
    const tabsApi = rpUI.tabs(document.getElementById('ns-tabs'), { hashPrefix: '' });
    document.getElementById('ns-tabs').addEventListener('rp-tab-change', ev => {
      if (ev.detail.id === 'lot') renderBatchScope();
      if (ev.detail.id === 'envoi') renderExport();
      if (ev.detail.id === 'sauvegarde') renderBackupInfo();
    });

    let qTimer = null;
    $('#ns-q').addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(() => { page = 1; renderList(); }, 150); });
    ['#ns-f-fonds', '#ns-f-type', '#ns-f-st', '#ns-f-ctrl'].forEach(s => $(s).addEventListener('change', () => { page = 1; renderList(); }));
    $('#ns-perpage').addEventListener('change', e => { perPage = Number(e.target.value); page = 1; renderList(); });
    $('#ns-reset-filters').addEventListener('click', () => {
      $('#ns-q').value = ''; ['#ns-f-fonds', '#ns-f-type', '#ns-f-st', '#ns-f-ctrl'].forEach(s => { $(s).value = ''; });
      page = 1; renderList();
    });
    $('#pag-controls').addEventListener('click', e => { const b = e.target.closest('[data-page]'); if (b && !b.disabled) { page = Number(b.dataset.page); renderList(); } });
    document.querySelectorAll('#ns-table th[data-sort]').forEach(th => th.addEventListener('click', () => {
      const k = th.dataset.sort;
      if (sortKey === k) sortDir *= -1; else { sortKey = k; sortDir = 1; }
      renderList();
    }));
    $('#ns-tbody').addEventListener('click', e => {
      const tr = e.target.closest('tr[data-id]');
      if (!tr) return;
      if (e.target.matches('input[type="checkbox"]')) {
        if (e.target.checked) SELECTED.add(tr.dataset.id); else SELECTED.delete(tr.dataset.id);
        tr.setAttribute('aria-selected', e.target.checked ? 'true' : 'false');
        renderSelectionBar();
        const pageIds = [...document.querySelectorAll('#ns-tbody tr[data-id]')].map(r => r.dataset.id);
        $('#ns-cb-page').checked = pageIds.every(id => SELECTED.has(id));
        $('#ns-cb-page').indeterminate = !$('#ns-cb-page').checked && pageIds.some(id => SELECTED.has(id));
        return;
      }
      if (e.target.closest('.ns-open') || !e.target.closest('td.ns-cb')) openEditor(tr.dataset.id);
    });
    $('#ns-cb-page').addEventListener('change', e => {
      document.querySelectorAll('#ns-tbody tr[data-id]').forEach(tr => { if (e.target.checked) SELECTED.add(tr.dataset.id); else SELECTED.delete(tr.dataset.id); });
      renderList();
    });
    $('#ns-sel-all').addEventListener('click', () => { FILTERED.forEach(s => SELECTED.add(s.id)); renderList(); });
    $('#ns-sel-none').addEventListener('click', () => { SELECTED.clear(); renderList(); });
    $('#ns-sel-batch').addEventListener('click', () => { tabsApi.select('lot'); $('#ns-scope-sel').checked = true; renderBatchScope(); $('#ns-scope-sel').checked = true; });

    // Éditeur
    $('#ns-ed-back').addEventListener('click', closeEditor);
    $('#ns-ed-prev').addEventListener('click', () => navEditor(-1));
    $('#ns-ed-next').addEventListener('click', () => navEditor(1));
    $('#ns-ed-save').addEventListener('click', () => saveEditor(false));
    $('#ns-ed-cancel').addEventListener('click', () => { if (!EDIT) return; EDIT.draft = clone(REC.get(EDIT.id)); EDIT.dirty = false; renderEditor(); });
    $('#ns-ed-dup').addEventListener('click', () => { if (EDIT) { if (EDIT.dirty) saveEditor(true); duplicateRecord(EDIT.id); } });
    $('#ns-ed-reset').addEventListener('click', async e => {
      if (!EDIT || !SEED.has(EDIT.id)) return;
      if (!await rpUI.confirmInline(e.currentTarget.closest('.ns-ed-actions'), 'Revenir à la notice d\'origine (registre) et perdre ses modifications ?', { okLabel: 'Revenir à l\'origine', danger: true })) return;
      const before = {}; before[EDIT.id] = clone(REC.get(EDIT.id));
      pushHistory('Notice ' + EDIT.id + ' remise à l\'origine', before);
      putRecord(clone(SEED.get(EDIT.id)));
      EDIT = { id: EDIT.id, draft: clone(REC.get(EDIT.id)), dirty: false };
      changed('Notice remise à l\'origine.');
      renderEditor();
    });
    $('#ns-ed-delete').addEventListener('click', async e => {
      if (!EDIT || SEED.has(EDIT.id)) return;
      if (!await rpUI.confirmInline(e.currentTarget.closest('.ns-ed-actions'), 'Supprimer la notice ' + EDIT.id + ' créée dans cet outil ?', { okLabel: 'Supprimer', danger: true })) return;
      const id = EDIT.id;
      const before = {}; before[id] = clone(REC.get(id));
      REC.delete(id); delete WORK.overrides[id];
      WORK.added = WORK.added.filter(x => x !== id); ORDER = ORDER.filter(x => x !== id); SELECTED.delete(id);
      pushHistory('Notice ' + id + ' supprimée', before);
      EDIT = null;
      changed('Notice ' + id + ' supprimée.');
      closeEditor();
    });
    $('#ns-ed-exclude').addEventListener('click', () => {
      if (!EDIT) return;
      const st = WORK.status[EDIT.id] || (WORK.status[EDIT.id] = {});
      const before = {}; before[EDIT.id] = Object.keys(st).length ? clone(st) : null;
      if (st.ecartee) delete st.ecartee; else st.ecartee = Date.now();
      if (!Object.keys(st).length) delete WORK.status[EDIT.id];
      pushHistory('Notice ' + EDIT.id + (WORK.status[EDIT.id] ? ' écartée' : ' réintégrée'), { _status: before });
      changed();
      renderEditorHead();
    });
    $('#ns-ed-unsend').addEventListener('click', async e => {
      if (!EDIT) return;
      if (!await rpUI.confirmInline(e.currentTarget.closest('.ns-ed-actions'),
        'Repasser en « À créer » ? À ne faire que si la notice n\'existe PAS dans Syracuse (supprimée ou import en erreur) : sinon le prochain envoi créerait un doublon.',
        { okLabel: 'Repasser en « À créer »', danger: true })) return;
      const before = {}; before[EDIT.id] = clone(WORK.status[EDIT.id]);
      delete WORK.status[EDIT.id];
      pushHistory('Notice ' + EDIT.id + ' repassée en « À créer »', { _status: before });
      changed();
      renderEditor();
    });
    $('#ns-ed-xml-details').addEventListener('toggle', renderEditorPreview);
    $('#ns-ed-issues').addEventListener('click', e => {
      if (!EDIT || !e.target.closest('[data-act="lang-ok"]')) return;
      EDIT.draft.info = Object.assign({}, EDIT.draft.info, { langueVerifiee: true });
      EDIT.dirty = true;
      saveEditor(false);
    });

    const fieldsBox = $('#ns-ed-fields');
    fieldsBox.addEventListener('input', e => {
      if (!EDIT) return;
      const t = e.target, k = t.dataset.k;
      const d = EDIT.draft;
      if (k === 'leader') { if (t.value.length === 24) d.leader = t.value; else return; }
      else if (k === 'type' || k === 'link') return;
      else {
        const fEl = t.closest('.ns-field');
        if (!fEl) return;
        const fl = d.f[Number(fEl.dataset.i)];
        if (k === 'tag') { fl[0] = t.value.trim(); fEl.querySelector('.ns-tagname').textContent = TAGS[fl[0]] || ''; }
        else if (k === 'ind1') fl[1] = (t.value || ' ').slice(0, 1) + (fl[1] || '  ')[1];
        else if (k === 'ind2') fl[1] = (fl[1] || '  ')[0] + (t.value || ' ').slice(0, 1);
        else {
          const j = Number(t.closest('.ns-sub').dataset.j);
          if (k === 'code') fl[2][j] = t.value.trim().toLowerCase();
          else fl[2][j + 1] = t.value;
        }
      }
      markDirty();
    });
    fieldsBox.addEventListener('change', e => {
      if (!EDIT) return;
      if (e.target.dataset.k === 'link') {
        setLinkTarget(EDIT.draft.f[Number(e.target.closest('.ns-field').dataset.i)], e.target.value);
        markDirty(); renderEditor();
        return;
      }
      // Une zone devenue 481/482 (ou qui ne l'est plus) gagne ou perd sa liste.
      if (e.target.dataset.k === 'tag') { renderEditor(); return; }
      if (e.target.dataset.k !== 'type') return;
      const d = EDIT.draft;
      d.leader = leaderFor(d, e.target.value);
      const mention = TYPES[e.target.value] && TYPES[e.target.value].mention;
      const f200 = fieldsOf(d, '200')[0];
      if (mention && f200) {
        let set = false;
        for (let i = 0; i < f200[2].length; i += 2) if (f200[2][i] === 'b') { f200[2][i + 1] = mention; set = true; break; }
        if (!set) f200[2].push('b', mention);
      }
      markDirty();
      renderEditor();
    });
    fieldsBox.addEventListener('click', e => {
      if (!EDIT) return;
      const b = e.target.closest('button');
      if (!b) return;
      const d = EDIT.draft;
      if (b.classList.contains('ns-addfield')) {
        const digit = b.dataset.digit;
        d.f.push([digit === '9' ? '9__' : digit + '__', '  ', ['a', '']]);
        markDirty(); renderEditor();
        const last = fieldsBox.querySelector('[data-bloc="' + digit + '"] .ns-field:last-of-type .ns-tag');
        if (last) { last.focus(); last.select(); }
        return;
      }
      if (b.dataset.act === 'link-suggest') { validateVolume(); return; }
      if (b.dataset.act === 'vol-leave') { leaveVolume(); return; }
      if (b.dataset.act === 'vol-rejoin') { rejoinVolume(); return; }
      if (b.dataset.act === 'link-add') {
        const group = volumeOf(d);
        if (!group) return;
        const target = defaultLinkTarget(d, b.dataset.tag, group);
        d.f.push([b.dataset.tag, '  ', target ? linkSubs(target) : ['3', '']]);
        sortFields(d);
        markDirty(); renderEditor();
        return;
      }
      const fEl = b.closest('.ns-field');
      if (!fEl) return;
      const i = Number(fEl.dataset.i), fl = d.f[i];
      const sEl = b.closest('.ns-sub'), j = sEl ? Number(sEl.dataset.j) : -1;
      switch (b.dataset.act) {
        case 'addsub': fl[2].push('', ''); break;
        case 'delsub': fl[2].splice(j, 2); break;
        case 'up': if (j >= 2) fl[2].splice(j - 2, 0, ...fl[2].splice(j, 2)); break;
        case 'down': if (j + 2 < fl[2].length) fl[2].splice(j + 2, 0, ...fl[2].splice(j, 2)); break;
        case 'dupfield': d.f.splice(i + 1, 0, clone(fl)); break;
        case 'delfield': d.f.splice(i, 1); break;
        default: return;
      }
      markDirty(); renderEditor();
      if (b.dataset.act === 'addsub') {
        const codes = fieldsBox.querySelectorAll('.ns-field[data-i="' + i + '"] .ns-code');
        if (codes.length) codes[codes.length - 1].focus();
      }
    });
    document.addEventListener('keydown', e => {
      if (!EDIT || $('#ns-editor').hidden) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveEditor(false); }
    });

    // Lot
    $('#ns-op').innerHTML = Object.entries(OPS).map(([k, o]) => '<option value="' + k + '">' + esc(o.label) + '</option>').join('');
    $('#ns-op-typeKey').innerHTML = Object.entries(TYPES).map(([k, t]) => '<option value="' + k + '">' + esc(t.label) + ' (' + t.code + ')' + (t.verifie ? '' : ' — jamais testé') + '</option>').join('');
    $('#ns-op').addEventListener('change', renderOpForm);
    $('#ns-op-form').addEventListener('input', () => { if (!$('#ns-preview').hidden) { $('#ns-preview').hidden = true; PREVIEW = null; } });
    $('#ns-preview-btn').addEventListener('click', previewBatch);
    $('#ns-preview').addEventListener('click', e => {
      if (e.target.id === 'ns-apply') applyBatch();
      if (e.target.id === 'ns-preview-close') { $('#ns-preview').hidden = true; PREVIEW = null; }
    });
    document.querySelectorAll('input[name="ns-scope"]').forEach(r => r.addEventListener('change', () => { $('#ns-preview').hidden = true; PREVIEW = null; }));
    $('#ns-history').addEventListener('click', e => { const b = e.target.closest('[data-undo]'); if (b) undoHistory(Number(b.dataset.undo)); });
    $('#ns-go-list').addEventListener('click', () => tabsApi.select('notices'));
    renderOpForm();

    // Envoi
    $('#ns-exp-scope').addEventListener('change', renderExport);
    $('#ns-exp-create').addEventListener('click', () => doExport('create'));
    $('#ns-exp-update').addEventListener('click', () => doExport('update'));
    $('#ns-exp-blocked').addEventListener('click', e => {
      if (e.target.id !== 'ns-show-blocked') return;
      $('#ns-f-st').value = 'brouillon'; $('#ns-f-ctrl').value = '_err'; page = 1;
      tabsApi.select('notices'); renderList();
    });
    $('#ns-report-file').addEventListener('change', e => { const f = e.target.files[0]; if (f) handleReport(f); e.target.value = ''; });
    $('#ns-mark-sent').addEventListener('click', async e => {
      const le = WORK.lastExport;
      if (!le) return;
      if (!await rpUI.confirmInline(e.currentTarget, 'Marquer les ' + fmtN(le.ids.length) + ' notices de ' + le.file + ' comme importées sans rapport ? Une notice en erreur dans Syracuse serait alors considérée comme créée.', { okLabel: 'Marquer comme importées', danger: true })) return;
      const n = markSent(le.ids.map(id => ({ id })), 'sans rapport');
      rpUI.toast(fmtN(n) + ' notice(s) marquée(s) « Dans Syracuse ».', { type: 'ok' });
    });

    // Sauvegarde
    $('#ns-backup-export').addEventListener('click', exportBackup);
    $('#ns-backup-file').addEventListener('change', e => { const f = e.target.files[0]; if (f) importBackup(f); e.target.value = ''; });

    $('#ns-logout').addEventListener('click', () => {
      localStorage.removeItem('rp_admin_auth');
      localStorage.removeItem('rp_admin_token');
      window.location.href = 'index.html';
    });
    window.addEventListener('beforeunload', e => {
      if (EDIT && EDIT.dirty) { e.preventDefault(); e.returnValue = ''; }
    });
  }

  /* ── Démarrage ─────────────────────────────────────────────────────── */
  async function start() {
    bind();
    let seed;
    try {
      const res = await fetch('data/notices-syracuse.json');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      seed = await res.json();
    } catch (e) {
      $('#ns-tbody').innerHTML = '<tr><td colspan="9" class="pro-error">Impossible de charger data/notices-syracuse.json — lancez <code>npm run build:notices-syracuse</code>.</td></tr>';
      console.error(e);
      return;
    }
    SEED = new Map(seed.records.map(r => { const c = { id: r.id, leader: r.leader, info: r.info, f: r.f }; return [r.id, c]; }));
    SEED_NEXT = seed.nextNumber || 1;
    $('#ns-source').textContent = 'Registre : ' + seed.source + ' · notices générées ' + rpUI.fmt.ago(seed.generatedAt);
    const saved = await loadWork();
    if (saved && saved.version === 1) WORK = Object.assign(emptyWork(), saved);
    rebuildWorking();
    recomputeAll();
    setSaveState('ok');
    renderAll();
    renderBackupInfo();
    renderBatchScope();
  }
  start();
})();
