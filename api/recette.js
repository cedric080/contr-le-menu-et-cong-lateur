// Fonction Vercel : lit la version « impression » d'une recette Jow et renvoie ses ingrédients.
// Appel : /api/recette?url=https://jow.com/fr/recipes/…
const decode = s => s
  .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;|&#39;|&apos;/g, "'")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)));

function cheminRecette(entree) {
  let u;
  try { u = new URL(entree.trim()); } catch (e) { return null; }
  if (u.protocol !== "https:") return null;
  if (!["jow.com", "www.jow.com"].includes(u.hostname)) return null;
  const m = u.pathname.match(/^(\/(?:[a-z]{2}\/)?recipes\/[a-z0-9-]+)(?:\/print)?\/?$/i);
  return m ? m[1] : null;
}

function analyser(html) {
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const titre = h1 ? decode(h1[1].replace(/<[^>]+>/g, "").trim()) : "";
  const d = html.search(/Ingr(é|&eacute;|&#xE9;|&#233;)dients pour/i);
  if (d < 0) return { titre, portions: "", ingredients: [] };
  let f = html.length;
  for (const marque of [/Ustensiles/i, /<h2/i]) {
    const k = html.slice(d + 30).search(marque);
    if (k >= 0) f = Math.min(f, d + 30 + k);
  }
  const bloc = html.slice(d, f);
  const portions = (bloc.match(/pour\s*(?:<[^>]+>\s*)*(\d+)/i) || [])[1] || "";
  const noms = [...bloc.matchAll(/<img[^>]*\salt="([^"]+)"/gi)].map(m => decode(m[1]).trim()).filter(Boolean);
  const textes = bloc.replace(/<img[^>]*>/gi, " ").replace(/<[^>]+>/g, "\n").split("\n")
    .map(t => decode(t).replace(/\s+/g, " ").trim()).filter(Boolean).slice(1); // 1er = titre « Ingrédients pour N »
  let ingredients;
  if (noms.length && textes.length === noms.length * 2) {
    ingredients = noms.map((nom, i) => ({ nom, qte: textes[i * 2] }));
  } else {
    ingredients = noms.map(nom => ({ nom, qte: "" }));
  }
  return { titre, portions, ingredients };
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  const chemin = cheminRecette(String((req.query && req.query.url) || ""));
  if (!chemin) {
    res.status(400).json({ erreur: "Lien non reconnu : il faut le lien d'une recette jow.com (…/recipes/…)." });
    return;
  }
  try {
    const r = await fetch("https://jow.com" + chemin + "/print", {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; MenuCongelateur/1.0)", "Accept-Language": "fr-FR,fr;q=0.9" },
      redirect: "follow"
    });
    if (!r.ok) { res.status(502).json({ erreur: "Jow a répondu " + r.status + "." }); return; }
    const out = analyser(await r.text());
    if (!out.ingredients.length) { res.status(422).json({ erreur: "Aucun ingrédient trouvé : la page de Jow a peut-être changé." }); return; }
    res.setHeader("Cache-Control", "s-maxage=86400");
    res.status(200).json(out);
  } catch (e) {
    res.status(502).json({ erreur: "Lecture impossible (" + e.message + ")." });
  }
};
module.exports._analyser = analyser;
module.exports._chemin = cheminRecette;
