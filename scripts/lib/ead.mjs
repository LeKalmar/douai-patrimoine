/**
 * ead.mjs — lecture minimale d'un inventaire EAD 2002 (exports CCFr du
 * Catalogue général des manuscrits), sans dépendance.
 *
 * parseXml(str) → arbre { tag, attrs, children } (les textes sont des
 * chaînes dans children). Suffisant pour l'EAD du CCFr : pas d'espaces de
 * noms, pas de CDATA utile ; DOCTYPE, commentaires et instructions de
 * traitement sont ignorés.
 */

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

export function parseXml(str) {
  const root = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<![^>]*>|<\?[\s\S]*?\?>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=>/]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(str))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) { top.children.push(m[1]); continue; }
    if (m[2]) {
      // Balise fermante : remonter jusqu'à l'ouvrante correspondante.
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === m[2]) { stack.length = i; break; }
      }
      continue;
    }
    if (m[3]) {
      const attrs = {};
      const ar = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
      let a;
      while ((a = ar.exec(m[4] || ''))) attrs[a[1]] = decodeEntities(a[3] ?? a[4] ?? '');
      const node = { tag: m[3], attrs, children: [] };
      top.children.push(node);
      if (!m[5]) stack.push(node);
      continue;
    }
    if (m[6] !== undefined) top.children.push(decodeEntities(m[6]));
  }
  return root;
}

export const kids = (n, tag) => (n && n.children || []).filter(c => typeof c !== 'string' && (!tag || c.tag === tag));
export const kid = (n, tag) => kids(n, tag)[0] || null;

/** Texte d'un nœud, exposants rendus en caractères (« XIe », « 1o » → « 1° »). */
export function textOf(n) {
  if (!n) return '';
  if (typeof n === 'string') return n;
  if (n.tag === 'emph' && n.attrs.render === 'super') {
    const t = n.children.map(textOf).join('');
    return t === 'o' ? '°' : t;
  }
  if (n.tag === 'lb') return ' ';
  let out = '';
  for (const c of n.children) {
    const t = textOf(c);
    // Paragraphes et blocs séparés par une espace, pas collés.
    out += (typeof c !== 'string' && /^(p|item|head|did|physfacet|extent|dimensions)$/.test(c.tag)) ? ' ' + t + ' ' : t;
  }
  return out;
}
export const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
