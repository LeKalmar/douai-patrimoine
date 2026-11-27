/**
 * langue-titre.mjs — devine la langue d'un document (code UNIMARC 101$a,
 * ISO 639-2/B) à partir de son seul titre. Utilisé par
 * scripts/build-notices-syracuse.mjs ; le résultat est TOUJOURS présenté
 * comme une supposition à vérifier dans notices-syracuse.html.
 *
 * Limite de fond : sur le registre, le titre est souvent une description
 * rédigée en français d'un document qui ne l'est pas (« Les psaumes » pour un
 * psautier arménien, « Livres de comptes… » en chinois). D'où l'ordre :
 *   1. mention explicite de la langue dans le titre (« en latin », « en
 *      flamand », « en chinois »…) ;
 *   2. écriture non latine (grec, hébreu, arabe, arménien, chinois) ;
 *   3. mots caractéristiques du titre (mots-outils, terminaisons latines,
 *      apostrophes et accents français).
 * Pas de réponse plutôt qu'une réponse faible : titre trop court, simple
 * numéro, ou deux langues au coude à coude → null.
 *
 * Renvoie { code, indice } ou null. `indice` explique d'où vient la
 * supposition (affiché dans l'outil).
 */

const MENTIONS = [
  [/\ben (latin|langue latine)\b/i, 'lat'],
  [/\ben (français|langue française)\b/i, 'fre'],
  [/\ben (flamand|néerlandais|hollandais)\b/i, 'dut'],
  [/\ben italien\b/i, 'ita'],
  [/\ben allemand\b/i, 'ger'],
  [/\ben anglais\b/i, 'eng'],
  [/\ben espagnol\b/i, 'spa'],
  [/\ben grec\b/i, 'grc'],
  [/\ben hébreu\b/i, 'heb'],
  [/\ben arabe\b/i, 'ara'],
  [/\ben turc\b/i, 'tur'],
  [/\ben chinois\b/i, 'chi'],
  [/\ben arménien\b/i, 'arm'],
  [/\ben persan\b/i, 'per'],
  [/\ben syriaque\b/i, 'syr'],
];

const ECRITURES = [
  [/[Ͱ-Ͽἀ-῿]/, 'grc', 'écriture grecque'],
  [/[֐-׿]/, 'heb', 'écriture hébraïque'],
  [/[؀-ۿ]/, 'ara', 'écriture arabe'],
  [/[԰-֏]/, 'arm', 'écriture arménienne'],
  [/[一-鿿]/, 'chi', 'écriture chinoise'],
];

// Mots-outils et mots fréquents des titres, par langue. Un mot partagé
// (« de », « et », « in »…) compte pour chaque langue qui le liste.
const MOTS = {
  fre: 'le la les des du de au aux un une et en sur pour par dans avec ou qui que ses son sa leurs leur ce cette ces lettre lettres recueil registre registres histoire état etat notes note copie copies mémoire mémoires ville pièces pièce concernant traité traduction plan vue vues portrait ancien ancienne église abbaye cahier livre comptes famille chanson chansons poème poésies sermon sermons vie extrait extraits autographe signée signé manuscrit',
  lat: 'et in de cum super ad ex ab sive seu liber libri libro sancti sancta sanctæ sanctae beati beatæ epistola epistolæ epistolae sermones sermo ordo opus quæ quae qui ejusdem eiusdem incipit secundum contra domini dei deo romanum romana graduale missale breviarium psalterium biblia sacra vita tractatus glossa expositio commentarius commentaria quæstiones quaestiones summa decretum decretales historia chronicon annales officium horæ horae canticum evangelia evangelium apocalypsis glossa ordinaria per pro sub atque necnon usum sermo oratio excerpta fragmenta genealogia series rituale definitiones magister liber capitulum capitula vel id est seu ejus eius quibusdam quorum',
  ita: 'il lo gli della delle degli dello di da per con alla alle al che una libro lettera lettere storia vita opere sopra',
  eng: 'the of and with to from by on book letter letters history',
  ger: 'der die das und von mit zu ein eine über aus im dem den buch',
  dut: 'van het een ende met boeck boek ofte onder',
  spa: 'el los del y con por para libro historia carta',
};
const INDEX = new Map();
for (const [code, liste] of Object.entries(MOTS)) {
  for (const w of liste.split(/\s+/)) {
    if (!INDEX.has(w)) INDEX.set(w, []);
    INDEX.get(w).push(code);
  }
}
const NOMS = { fre: 'français', lat: 'latin', ita: 'italien', eng: 'anglais', ger: 'allemand', dut: 'néerlandais', spa: 'espagnol' };

export function devinerLangue(titre) {
  const t = (titre || '').trim();
  if (!t) return null;
  for (const [re, code] of MENTIONS) {
    const m = re.exec(t);
    if (m) return { code, indice: 'mention « ' + m[0] + ' » dans le titre' };
  }
  for (const [re, code, nom] of ECRITURES) if (re.test(t)) return { code, indice: nom + ' dans le titre' };

  // « LAS » = lettre autographe signée : description française, et dans ce
  // registre (fonds Desbordes-Valmore surtout) des lettres en français.
  const sansLas = t.replace(/^LAS\b/, 'lettre');
  const mots = sansLas.toLowerCase().replace(/[’']/g, "' ").match(/[a-zà-ÿæœ]+'?/g) || [];
  const score = { fre: 0, lat: 0, ita: 0, eng: 0, ger: 0, dut: 0, spa: 0 };
  let lexicaux = 0;
  for (const w of mots) {
    if (w.endsWith("'")) { if (/^(l|d|qu|s|n|c|j)'$/.test(w)) score.fre += 2; continue; }
    const langs = INDEX.get(w);
    if (langs) for (const l of langs) score[l] += langs.length > 1 ? 0.5 : 1;
    if (w.length > 3) lexicaux++;
    if (w.length > 4 && /(orum|arum|ibus|ionis|tionem|æ|œ)$/.test(w)) score.lat += 1;
    // Terminaisons latines plus courantes, rares en français (« plus »,
    // « sous » exclus par la liste) : demi-point chacune.
    else if (w.length > 3 && /(us|um|ae|ii|onis|atis|itas|tio)$/.test(w) && !/^(plus|sous|nous|vous|dessus|jésus|abus|album|forum)$/.test(w)) score.lat += 0.5;
    if (/[éèêàçùûô]/.test(w)) score.fre += 1;
  }
  const classement = Object.entries(score).sort((a, b) => b[1] - a[1]);
  const [[code, s1], [, s2]] = classement;
  if (s1 < 1 || s1 < s2 * 2 || lexicaux === 0) return null;
  return { code, indice: 'mots du titre (' + NOMS[code] + ')' };
}
