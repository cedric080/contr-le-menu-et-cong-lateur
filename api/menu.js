// Fonction Vercel : idées de menus par IA (Claude) à partir du contenu du congélateur.
// Désactivée tant que la variable ANTHROPIC_API_KEY n'est pas définie sur Vercel.
// Variables facultatives : CODE_IA (code demandé dans l'application), CLAUDE_MODEL (modèle utilisé).
const VERSION = "2.1";

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  const cle = process.env.ANTHROPIC_API_KEY;
  if (req.method !== "POST") { res.status(200).json({ version: VERSION, ia: !!cle }); return; }
  if (!cle) { res.status(503).json({ erreur: "ia_non_configuree" }); return; }

  let corps = req.body;
  if (typeof corps === "string") { try { corps = JSON.parse(corps); } catch (e) { corps = {}; } }
  corps = corps || {};
  if (process.env.CODE_IA && corps.code !== process.env.CODE_IA) { res.status(401).json({ erreur: "code_requis" }); return; }

  const produits = (Array.isArray(corps.produits) ? corps.produits : []).slice(0, 150)
    .map(p => String((p && p.nom) || "").slice(0, 80) + (p && p.qte ? " (" + String(p.qte).slice(0, 20) + ")" : "")).filter(Boolean);
  const plat = String(corps.plat || "").slice(0, 120);
  const choix = (Array.isArray(corps.choix) ? corps.choix : []).slice(0, 6).map(c => String(c).slice(0, 80));
  if (!produits.length && !plat) { res.status(400).json({ erreur: "Congélateur vide." }); return; }

  const liste = produits.length ? "Voici le contenu de mon congélateur :\n- " + produits.join("\n- ") + "\n\n" : "";
  const consigne = plat
    ? "Je veux cuisiner : " + plat + ".\n\n" + liste +
      "Explique-moi comment le faire : les ingrédients avec les quantités pour 2 personnes (en indiquant ceux que j'ai déjà au congélateur), " +
      "puis les étapes numérotées avec les temps de cuisson. Si un produit doit être décongelé avant, dis comment. Réponds en français, clairement, sans mise en forme compliquée."
    : liste +
      (choix.length ? "Je veux surtout utiliser : " + choix.join(", ") + ".\n\n" : "") +
      "Propose 3 idées de plats simples pour ce soir. Pour chaque idée : le nom du plat, les produits du congélateur utilisés, " +
      "quelques ingrédients à acheter en plus (s'il y en a), et une phrase de préparation. Réponds en français, de façon courte et sans mise en forme compliquée.";

  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": cle, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: process.env.CLAUDE_MODEL || "claude-haiku-5-5",
        max_tokens: plat ? 1400 : 900,
        system: "Tu es un assistant de cuisine familiale. Tu proposes des idées réalistes à partir des produits disponibles, sans inventer de produit au congélateur.",
        messages: [{ role: "user", content: consigne }]
      })
    });
    const j = await r.json();
    if (!r.ok) { res.status(502).json({ erreur: (j.error && j.error.message) || "erreur " + r.status }); return; }
    const texte = (j.content || []).filter(b => b.type === "text").map(b => b.text).join("\n").trim();
    res.status(200).json({ texte: texte || "Aucune idée reçue." });
  } catch (e) {
    res.status(502).json({ erreur: e.message });
  }
};
module.exports._version = VERSION;
