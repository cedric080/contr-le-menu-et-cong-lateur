const VERSION = "2.0";
// Fonction Vercel : lit la version « impression » d'une recette Jow et renvoie ses ingrédients.
// Appel : /api/recette?url=https://jow.fr/recipes/… (ou jow.com)
const decode = s => s
  .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;|&#39;|&apos;/g, "'")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)));

const nettoyer = t => String(t).trim().replace(/[\s.,;:!?)\]»"']+$/, "");

function cheminRecette(entree) {
  let u;
  try { u = new URL(nettoyer(entree)); } catch (e) { return null; }
  if (u.protocol !== "https:") return null;
  const hote = u.hostname.replace(/^www\./, "");
  if (!["jow.com", "jow.fr"].includes(hote)) return null;
  const m = u.pathname.match(/^(\/(?:[a-z]{2}\/)?recipes\/[a-z0-9-]+)(?:\/print)?\/?$/i);
  return m ? "https://" + hote + m[1] : null;
}

const UA = { "User-Agent": "Mozilla/5.0 (compatible; MenuCongelateur/1.0)", "Accept-Language": "fr-FR,fr;q=0.9" };
const hoteJow = url => { try { return /(^|\.)jow\.(com|fr)$/.test(new URL(url).hostname); } catch (e) { return false; } };

// Accepte un lien jow.com/…/recipes/… ou un lien de partage de l'appli (app.jow.com/…?recipeId=…)
async function resoudre(entree) {
  const direct = cheminRecette(entree);
  if (direct) return direct;
  let u;
  try { u = new URL(nettoyer(entree)); } catch (e) { return null; }
  if (u.protocol !== "https:" || u.hostname !== "app.jow.com") return null;
  let cur = u.toString();
  for (let i = 0; i < 5; i++) {
    const r = await fetch(cur, { redirect: "manual", headers: UA });
    const loc = r.headers.get("location");
    if (loc) {
      cur = new URL(loc, cur).toString();
      const c = cheminRecette(cur);
      if (c) return c;
      if (!hoteJow(cur)) break;
      continue;
    }
    const html = await r.text();
    const m = html.match(/https:\/\/(?:www\.)?jow\.com\/(?:[a-z]{2}\/)?recipes\/[a-z0-9-]+/i);
    if (m) return cheminRecette(m[0]);
    break;
  }
  return null;
}

const texteBrut = html => decode(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, "")
  .replace(/<img[^>]*>/gi, " ").replace(/<[^>]+>/g, "\n")).split("\n").map(t => t.replace(/\s+/g, " ").trim()).filter(Boolean);

// 1. Noms des ingrédients dans les attributs alt des images de la section « Ingrédients pour N »
function parImages(html) {
  const d = html.search(/Ingr(é|&eacute;|&#xE9;|&#233;)dients\s*(<[^>]+>\s*)*pour/i);
  if (d < 0) return [];
  let f = html.length;
  for (const marque of [/Ustensiles/i, /<h2/i]) {
    const k = html.slice(d + 30).search(marque);
    if (k >= 0) f = Math.min(f, d + 30 + k);
  }
  const bloc = html.slice(d, f);
  const noms = [...bloc.matchAll(/<img[^>]*\salt="([^"]+)"/gi)].map(m => decode(m[1]).trim()).filter(Boolean);
  const textes = texteBrut(bloc).slice(1);
  if (noms.length && textes.length === noms.length * 2) return noms.map((nom, i) => ({ nom, qte: textes[i * 2] }));
  return noms.map(nom => ({ nom, qte: "" }));
}

// 2. Données structurées schema.org (JSON-LD)
function parJsonLd(html) {
  for (const m of html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const j = JSON.parse(m[1]);
      const liste = Array.isArray(j) ? j : (j["@graph"] || [j]);
      for (const x of liste) {
        const t = x && x["@type"];
        if ((t === "Recipe" || (Array.isArray(t) && t.includes("Recipe"))) && Array.isArray(x.recipeIngredient))
          return x.recipeIngredient.map(i => ({ nom: decode(String(i)), qte: "" }));
      }
    } catch (e) {}
  }
  return [];
}

// Cherche une liste d'ingrédients (« constituents » / « ingredients ») dans des données JSON
function ingredientsDansJson(j) {
  const trouves = [];
  (function marcher(o, profondeur) {
    if (!o || typeof o !== "object" || profondeur > 12 || trouves.length) return;
    for (const [k, v] of Object.entries(o)) {
      if ((k === "constituents" || k === "ingredients") && Array.isArray(v) && v.length) {
        const lst = v.map(i => {
          const nom = i && (i.name || (i.ingredient && i.ingredient.name) || (i.food && i.food.name));
          if (!nom) return null;
          const q = i.quantityPerCover != null ? i.quantityPerCover : (i.quantity != null ? i.quantity : "");
          const u = i.unit && (i.unit.name || i.unit.abbreviation) || "";
          return { nom: String(nom), qte: (String(q) + " " + u).trim() };
        }).filter(Boolean);
        if (lst.length) { trouves.push(...lst); return; }
      }
      marcher(v, profondeur + 1);
    }
  })(j, 0);
  return trouves;
}

// 3. Données internes de la page (Next.js)
function parNextData(html) {
  const m = html.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
  if (!m) return [];
  try { return ingredientsDansJson(JSON.parse(m[1])); } catch (e) { return []; }
}

// Essai direct par l'identifiant de recette des liens de partage de l'appli (non vérifié : peut échouer)
async function parApi(id) {
  try {
    const r = await fetch("https://api.jow.fr/public/recipe/" + id, { headers: { ...UA, Accept: "application/json" } });
    if (!r.ok) return null;
    const j = await r.json();
    const ingredients = ingredientsDansJson(j);
    return ingredients.length ? { titre: String(j.title || j.name || ""), portions: "", ingredients } : null;
  } catch (e) { return null; }
}

// 4. Dernier recours : le texte de la page entre « Ingrédients » et « Ustensiles »
function parTexte(html) {
  const lignes = texteBrut(html);
  const d = lignes.findIndex(l => /^Ingr[ée]dients/i.test(l));
  if (d < 0) return [];
  const out = [];
  for (const l of lignes.slice(d + 1)) {
    if (/^(Ustensiles|Recette|Étape|Etape|Assurez)/i.test(l)) break;
    if (!/[a-zA-ZÀ-ÿ]{3}/.test(l) || /^[\d\s/.,]+(g|kg|ml|cl|l|càs|càc)?$/i.test(l)) continue;
    out.push({ nom: l.replace(/^[\d\s/.,]+(g|kg|ml|cl|l|càs|càc)\s+/i, ""), qte: "" });
  }
  return out;
}

function analyser(html) {
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const titre = h1 ? decode(h1[1].replace(/<[^>]+>/g, "").trim()) : "";
  const portions = (html.match(/Ingr(?:é|&eacute;|&#xE9;|&#233;)dients\s*(?:<[^>]+>\s*)*pour\s*(?:<[^>]+>\s*|<!--[\s\S]*?-->\s*)*(\d+)/i) || [])[1] || "";
  let ingredients = [];
  for (const methode of [parImages, parJsonLd, parNextData, parTexte]) {
    ingredients = methode(html);
    if (ingredients.length) break;
  }
  const vus = new Set();
  ingredients = ingredients.filter(i => { const k = i.nom.toLowerCase(); if (vus.has(k)) return false; vus.add(k); return true; });
  return { titre, portions, ingredients, diag: { longueur: html.length, debut: texteBrut(html).slice(0, 12).join(" | ").slice(0, 260) } };
}

// Recherche de recettes par nom (point d'accès public mais non officiel de Jow ; peut cesser de marcher)
async function chercher(q) {
  const params = new URLSearchParams({ start: "0", availabilityZoneId: "FR", query: q, limit: "8" });
  const r = await fetch("https://api.jow.fr/public/recipe/quicksearch?" + params, {
    method: "POST",
    headers: { accept: "application/json", "accept-language": "fr", "content-type": "application/json", "x-jow-withmeta": "1", "User-Agent": UA["User-Agent"] },
    body: "{}"
  });
  if (!r.ok) throw new Error("Jow a répondu " + r.status);
  const j = await r.json();
  return (j.data || []).map(rec => ({
    titre: String(rec.title || ""),
    ingredients: (rec.constituents || []).map(c => ({ nom: c && c.ingredient && c.ingredient.name ? String(c.ingredient.name) : "", qte: "" })).filter(i => i.nom)
  })).filter(x => x.titre && x.ingredients.length);
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.query && req.query.v) { res.status(200).json({ version: VERSION }); return; }
  if (req.query && req.query.q) {
    try {
      const resultats = await chercher(String(req.query.q).slice(0, 120));
      res.setHeader("Cache-Control", "s-maxage=3600");
      res.status(200).json({ resultats });
    } catch (e) {
      res.status(502).json({ erreur: "Recherche impossible (" + e.message + ")." });
    }
    return;
  }
  try {
    const u0 = new URL(nettoyer(String((req.query && req.query.url) || "")));
    const mid = u0.hostname === "app.jow.com" ? u0.searchParams.get("recipeId") : null;
    if (mid && /^[a-f0-9]{24}$/i.test(mid)) {
      const viaApi = await parApi(mid);
      if (viaApi) { res.setHeader("Cache-Control", "s-maxage=86400"); res.status(200).json(viaApi); return; }
    }
  } catch (e) {}
  let chemin = null;
  try { chemin = await resoudre(String((req.query && req.query.url) || "")); } catch (e) { chemin = null; }
  if (!chemin) {
    res.status(400).json({ erreur: "Ce lien de partage de l'appli Jow ne peut pas être lu. Ouvre-le dans ton navigateur : si la page affichée a une adresse jow.com/…/recipes/…, copie cette adresse-là." });
    return;
  }
  try {
    const slug = chemin.split("/").pop();
    const essais = [chemin + "/print", "https://jow.com/fr/recipes/" + slug + "/print", "https://jow.fr/recipes/" + slug + "/print"];
    let html = null, statut = 0;
    for (const adresse of [...new Set(essais)]) {
      const r = await fetch(adresse, { headers: UA, redirect: "follow" });
      statut = r.status;
      if (r.ok) { html = await r.text(); break; }
    }
    if (html === null) { res.status(502).json({ erreur: "Jow a répondu " + statut + "." }); return; }
    const out = analyser(html);
    if (!out.ingredients.length) { res.status(422).json({ erreur: "Aucun ingrédient trouvé : la page de Jow a peut-être changé. [diag : " + out.diag.longueur + " car. ; début : " + out.diag.debut + "]" }); return; }
    res.setHeader("Cache-Control", "s-maxage=86400");
    delete out.diag;
    res.status(200).json(out);
  } catch (e) {
    res.status(502).json({ erreur: "Lecture impossible (" + e.message + ")." });
  }
};
module.exports._analyser = analyser;
module.exports._chemin = cheminRecette;
module.exports._resoudre = resoudre;
