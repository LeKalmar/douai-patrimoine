/* ==========================================================================
   Traduction de l'interface (français → anglais) — js/i18n.js
   ==========================================================================

   Principe : le français écrit dans les pages reste la langue source. On n'a
   PAS à baliser chaque élément : en anglais, le script parcourt le DOM et
   remplace chaque texte (et les attributs placeholder/title/aria-label/alt…)
   par sa traduction trouvée dans i18n/en.json, la clé étant le texte français
   lui-même (espaces normalisés). Un texte sans traduction reste en français —
   on peut donc traduire petit à petit.

   Le contenu ajouté plus tard par les scripts des pages (résultats de
   l'inventaire, fiches, modales…) est traduit au vol (MutationObserver).

   Format de i18n/en.json :
     {
       "strings":  { "Les fonds": "The collections", "Visiter →": "" , … },
       "patterns": [ { "fr": "{n} résultats", "en": "{n} results" } ]
     }
   Une valeur vide = pas encore traduit. Les « patterns » servent aux textes
   construits par le JavaScript avec des nombres ou des noms : chaque {nom}
   capture n'importe quel morceau de texte et est recopié dans la traduction.

   À exclure de la traduction : attribut translate="no" ou data-i18n-skip sur
   un élément (et tout son contenu) — ex. titres de livres, noms propres.

   Bascule de langue : tout élément [data-rp-lang] (valeur "fr" ou "en") devient
   un bouton de bascule. Choix mémorisé dans localStorage (rp_lang) ; ?lang=en
   ou ?lang=fr dans l'URL le force.

   Collecte des textes à traduire : ouvrir une page avec ?i18n=collect, s'en
   servir (ouvrir des fiches, des filtres…), puis dans la console :
     rpI18n.downloadMissing()   → fichier JSON des textes vus sans traduction,
   à fusionner dans i18n/en.json avec  npm run i18n:extract -- --merge <fichier>.

   API (window.rpI18n) : lang, setLang('en'|'fr'), t(texteFr, vars),
   missing(), downloadMissing(), ready (Promise). Événement 'rp:langchange'
   sur document à chaque changement.

   Chargé dans <head>, SANS defer (pose la langue avant le premier rendu).
   ========================================================================== */
(function () {
  'use strict';

  var DICT_URL = (function () {
    // Chemin relatif au script, pour fonctionner quelle que soit la page.
    var s = document.currentScript && document.currentScript.src;
    return s ? s.replace(/js\/i18n\.js(\?.*)?$/, 'i18n/en.json') : 'i18n/en.json';
  })();
  var STORAGE_KEY = 'rp_lang';
  var ATTRS = ['placeholder', 'title', 'aria-label', 'alt', 'data-tooltip'];
  var SKIP_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEXTAREA: 1, CODE: 1, PRE: 1, svg: 1, SVG: 1 };
  var HAS_LETTER = /[A-Za-zÀ-ÿ]/;

  function readStored() { try { return localStorage.getItem(STORAGE_KEY); } catch (e) { return null; } }
  function writeStored(v) { try { localStorage.setItem(STORAGE_KEY, v); } catch (e) { /* stockage indisponible */ } }

  var params = new URLSearchParams(location.search);
  var urlLang = params.get('lang');
  if (urlLang === 'en' || urlLang === 'fr') writeStored(urlLang);
  var lang = (urlLang || readStored()) === 'en' ? 'en' : 'fr';
  var collect = params.get('i18n') === 'collect';

  document.documentElement.lang = lang;

  // Évite d'afficher le français une fraction de seconde avant la traduction.
  // Filet de sécurité : la page réapparaît au plus tard après 1,2 s.
  var PENDING = 'rp-i18n-pending';
  if (lang === 'en') {
    var st = document.createElement('style');
    st.textContent = 'html.' + PENDING + ' body{visibility:hidden}';
    document.head.appendChild(st);
    document.documentElement.classList.add(PENDING);
    setTimeout(function () { document.documentElement.classList.remove(PENDING); }, 1200);
  }

  /* ---------- Dictionnaire ---------- */
  var strings = new Map();   // clé française normalisée → anglais (non vide)
  var patterns = [];         // { re, names, en }
  var known = new Set();     // toutes les clés présentes, traduites ou non
  var missingSet = new Set();

  function norm(s) { return s.replace(/\s+/g, ' ').trim(); }
  function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  function compilePattern(p) {
    var names = [];
    var src = norm(p.fr).split(/(\{\w+\})/).map(function (part) {
      var m = /^\{(\w+)\}$/.exec(part);
      if (m) { names.push(m[1]); return '(.+?)'; }
      return escRe(part);
    }).join('');
    return { re: new RegExp('^' + src + '$'), names: names, en: p.en };
  }

  function loadDict(d) {
    var s = (d && d.strings) || {};
    Object.keys(s).forEach(function (k) {
      var key = norm(k);
      known.add(key);
      if (s[k]) strings.set(key, s[k]);
    });
    ((d && d.patterns) || []).forEach(function (p) {
      if (p && p.fr) { known.add(norm(p.fr)); if (p.en) patterns.push(compilePattern(p)); }
    });
  }

  function lookup(key) {
    var hit = strings.get(key);
    if (hit != null) return hit;
    for (var i = 0; i < patterns.length; i++) {
      var p = patterns[i], m = p.re.exec(key);
      if (m) {
        var out = p.en;
        p.names.forEach(function (n, j) { out = out.split('{' + n + '}').join(m[j + 1]); });
        return out;
      }
    }
    return null;
  }

  function noteMissing(key) {
    if (collect && !known.has(key) && !strings.has(key)) missingSet.add(key);
  }

  /** Traduction d'un texte isolé (pour le JavaScript des pages). */
  function t(fr, vars) {
    var out = fr;
    if (lang === 'en') {
      var hit = lookup(norm(fr));
      if (hit != null) out = hit; else noteMissing(norm(fr));
    } else if (collect) noteMissing(norm(fr));
    if (vars) Object.keys(vars).forEach(function (k) { out = out.split('{' + k + '}').join(vars[k]); });
    return out;
  }

  /* ---------- Application au DOM ---------- */
  // Texte d'origine (français) de chaque nœud / attribut modifié, pour revenir
  // au français sans recharger la page.
  var origText = new WeakMap();   // Text → string
  var origAttr = new WeakMap();   // Element → { attr: string }
  var touched = [];               // nœuds modifiés, pour revenir au français
  var applying = false;
  var observer = null;

  function skipped(el) {
    for (var n = el; n && n.nodeType === 1; n = n.parentNode) {
      if (SKIP_TAGS[n.tagName]) return true;
      if (n.hasAttribute('data-i18n-skip') || n.getAttribute('translate') === 'no') return true;
    }
    return false;
  }

  function translateTextNode(node) {
    var raw = origText.has(node) ? origText.get(node) : node.nodeValue;
    if (!raw || !HAS_LETTER.test(raw)) return;
    var key = norm(raw);
    if (lang !== 'en') { noteMissing(key); return; }
    var hit = lookup(key);
    if (hit == null) { noteMissing(key); return; }
    if (!origText.has(node)) { origText.set(node, raw); touched.push(node); }
    var lead = raw.match(/^\s*/)[0], trail = raw.match(/\s*$/)[0];
    var val = lead + hit + trail;
    if (node.nodeValue !== val) node.nodeValue = val;
  }

  function translateAttrs(el) {
    ATTRS.forEach(function (a) {
      if (!el.hasAttribute(a)) return;
      var saved = origAttr.get(el);
      var raw = saved && a in saved ? saved[a] : el.getAttribute(a);
      if (!raw || !HAS_LETTER.test(raw)) return;
      var key = norm(raw);
      if (lang !== 'en') { noteMissing(key); return; }
      var hit = lookup(key);
      if (hit == null) { noteMissing(key); return; }
      if (!saved) { saved = {}; origAttr.set(el, saved); touched.push(el); }
      if (!(a in saved)) saved[a] = raw;
      if (el.getAttribute(a) !== hit) el.setAttribute(a, hit);
    });
    if (el.tagName === 'INPUT' && /^(button|submit|reset)$/i.test(el.type) && el.value) {
      var s2 = origAttr.get(el) || {};
      var rawV = 'value' in s2 ? s2.value : el.value;
      var hitV = lang === 'en' ? lookup(norm(rawV)) : null;
      if (hitV != null) {
        if (!origAttr.has(el)) { origAttr.set(el, s2); touched.push(el); }
        if (!('value' in s2)) s2.value = rawV;
        el.value = hitV;
      } else noteMissing(norm(rawV));
    }
  }

  function walk(root) {
    if (!root) return;
    if (root.nodeType === 3) {
      if (root.parentNode && !skipped(root.parentNode)) translateTextNode(root);
      return;
    }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    if (root.nodeType === 1 && skipped(root)) return;
    if (root.nodeType === 1) translateAttrs(root);
    var tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        if (n.nodeType === 1) {
          if (SKIP_TAGS[n.tagName] || n.hasAttribute('data-i18n-skip') || n.getAttribute('translate') === 'no') {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var n;
    while ((n = tw.nextNode())) {
      if (n.nodeType === 3) translateTextNode(n); else translateAttrs(n);
    }
  }

  function translateHead() {
    var titleEl = document.querySelector('title');
    if (titleEl) walk(titleEl.firstChild ? titleEl : null);
    var desc = document.querySelector('meta[name="description"]');
    if (desc) {
      var saved = origAttr.get(desc);
      var raw = saved ? saved.content : desc.getAttribute('content');
      if (raw) {
        var hit = lang === 'en' ? lookup(norm(raw)) : null;
        if (hit != null) {
          if (!saved) { origAttr.set(desc, { content: raw }); touched.push(desc); }
          desc.setAttribute('content', hit);
        } else noteMissing(norm(raw));
      }
    }
  }

  // Nos propres écritures déclenchent aussi l'observateur : on jette ces
  // enregistrements, sinon un texte déjà traduit serait pris pour du français.
  function flushOwnMutations() { if (observer) observer.takeRecords(); }

  function translateAll() {
    applying = true;
    try { translateHead(); walk(document.body); } finally { flushOwnMutations(); applying = false; }
  }

  function restoreFrench() {
    applying = true;
    try {
      touched.forEach(function (n) {
        if (n.nodeType === 3) { if (origText.has(n)) n.nodeValue = origText.get(n); origText.delete(n); return; }
        var saved = origAttr.get(n);
        if (!saved) return;
        Object.keys(saved).forEach(function (a) {
          if (a === 'value' && n.tagName === 'INPUT') n.value = saved[a]; else n.setAttribute(a, saved[a]);
        });
        origAttr.delete(n);
      });
      touched = [];
    } finally { flushOwnMutations(); applying = false; }
  }

  /* ---------- Observation du contenu ajouté par les pages ---------- */
  function observe() {
    if (observer || !document.body) return;
    observer = new MutationObserver(function (muts) {
      if (applying) return;
      applying = true;
      try {
        muts.forEach(function (m) {
          if (m.type === 'childList') {
            m.addedNodes.forEach(function (n) { walk(n); });
          } else if (m.type === 'characterData') {
            var node = m.target;
            // Le script de la page a réécrit ce texte : c'est le nouveau français.
            if (origText.has(node) && node.nodeValue !== origText.get(node)) {
              origText.delete(node);
            }
            if (node.parentNode && !skipped(node.parentNode)) translateTextNode(node);
          } else if (m.type === 'attributes') {
            var saved = origAttr.get(m.target);
            if (saved && m.attributeName in saved) delete saved[m.attributeName];
            if (!skipped(m.target)) translateAttrs(m.target);
          }
        });
      } finally { flushOwnMutations(); applying = false; }
    });
    observer.observe(document.body, {
      childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ATTRS
    });
  }

  /* ---------- Boutons de bascule ---------- */
  function syncSwitches() {
    document.querySelectorAll('[data-rp-lang]').forEach(function (b) {
      var on = b.getAttribute('data-rp-lang') === lang;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.classList.toggle('is-active', on);
    });
  }

  function bindSwitches() {
    document.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-rp-lang]');
      if (!b) return;
      e.preventDefault();
      setLang(b.getAttribute('data-rp-lang'));
    });
  }

  /* ---------- Dictionnaire chargé à la demande ---------- */
  var dictLoaded = null;
  function ensureDict() {
    if (!dictLoaded) {
      dictLoaded = fetch(DICT_URL, { cache: 'no-cache' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(loadDict)
        .catch(function () { /* pas de dictionnaire : tout reste en français */ });
    }
    return dictLoaded;
  }

  var domReady = new Promise(function (res) {
    if (document.readyState !== 'loading') res();
    else document.addEventListener('DOMContentLoaded', res, { once: true });
  });

  // En français (hors collecte), le dictionnaire n'est chargé qu'à la
  // première bascule vers l'anglais.
  var ready = Promise.all([domReady, (lang === 'en' || collect) ? ensureDict() : null]).then(function () {
    if (lang === 'en' || collect) translateAll();
    observe();
    syncSwitches();
    document.documentElement.classList.remove(PENDING);
  });

  function setLang(next) {
    next = next === 'en' ? 'en' : 'fr';
    if (next === lang) return;
    lang = next;
    writeStored(lang);
    document.documentElement.lang = lang;
    ready = ready.then(function () { return lang === 'en' ? ensureDict() : null; }).then(function () {
      if (lang === 'en') translateAll(); else restoreFrench();
      syncSwitches();
      document.dispatchEvent(new CustomEvent('rp:langchange', { detail: { lang: lang } }));
      if (window.rpEmbed && window.rpEmbed.refresh) window.rpEmbed.refresh();
    });
  }

  bindSwitches();

  function missing() { return Array.from(missingSet).sort(); }
  function downloadMissing() {
    var out = { strings: {} };
    missing().forEach(function (k) { out.strings[k] = ''; });
    var blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'i18n-manquants-' + (location.pathname.split('/').pop() || 'index') + '.json';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    return out;
  }

  window.rpI18n = {
    get lang() { return lang; },
    setLang: function (l) { setLang(l); },
    t: t,
    missing: missing,
    downloadMissing: downloadMissing,
    get ready() { return ready; }
  };
})();
