// Annuaire de services en Mauritanie – serveur (Node.js 18+, aucune dépendance)
// Lancer : ADMIN_KEY=votre-cle node server.js   →   http://localhost:3000
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY || "";
const DATA_DIR = path.join(__dirname, "data");
const DATA_FILE = path.join(DATA_DIR, "listings.json");
if (!ADMIN_KEY) console.warn("⚠  ADMIN_KEY non défini : la validation des annonces est désactivée.");

const CATEGORIES = ["Plomberie","Électricité","Informatique et caméras","Transport et livraison","Construction",
  "Mécanique auto","Beauté et coiffure","Cours et formation","Restauration","Autre"];
const CITIES = ["Nouakchott","Nouadhibou","Rosso","Kiffa","Atar","Zouérat","Kaédi","Autre ville"];

/* ---------- Stockage (fichier JSON, écriture atomique) ---------- */
fs.mkdirSync(DATA_DIR, { recursive: true });
let listings = [];
try { listings = JSON.parse(fs.readFileSync(DATA_FILE, "utf8")); } catch { listings = []; }
const save = () => { const t = DATA_FILE + ".tmp"; fs.writeFileSync(t, JSON.stringify(listings)); fs.renameSync(t, DATA_FILE); };

/* ---------- Utilitaires ---------- */
const clean = (s, max) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
function send(res, code, body, type = "application/json; charset=utf-8") {
  res.writeHead(code, { "Content-Type": type, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readJson(req) {
  return new Promise((ok, ko) => {
    let raw = "";
    req.on("data", c => { raw += c; if (raw.length > 10_000) { ko({ code: 413, msg: "Requête trop grande." }); req.destroy(); } });
    req.on("end", () => { try { ok(raw ? JSON.parse(raw) : {}); } catch { ko({ code: 400, msg: "JSON invalide." }); } });
  });
}
const hits = new Map();   // limitation : {clé: [horodatages]}
function limited(key, max, windowMs) {
  const now = Date.now(), h = (hits.get(key) || []).filter(t => now - t < windowMs);
  h.push(now); hits.set(key, h); return h.length > max;
}
function isAdmin(req) {
  const k = String(req.headers["x-admin-key"] || "");
  if (!ADMIN_KEY || !k) return false;
  const a = Buffer.from(k), b = Buffer.from(ADMIN_KEY);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
// Numéro mauritanien : 8 chiffres, avec ou sans +222 / 00222  →  "222XXXXXXXX"
function phone(p) {
  let d = String(p ?? "").replace(/[^\d+]/g, "").replace(/^\+/, "").replace(/^00/, "");
  if (/^\d{8}$/.test(d)) d = "222" + d;
  return /^222\d{8}$/.test(d) ? d : null;
}
const pub = l => ({ id: l.id, name: l.name, title: l.title, category: l.category, city: l.city,
  phone: l.phone, description: l.description, created: l.created });

/* ---------- API ---------- */
async function api(req, res, url) {
  const m = req.method, p = url.pathname;

  if (m === "GET" && p === "/api/meta") return send(res, 200, { categories: CATEGORIES, cities: CITIES });

  if (m === "GET" && p === "/api/listings") {
    const cat = url.searchParams.get("category") || "", city = url.searchParams.get("city") || "";
    const q = clean(url.searchParams.get("q"), 60).toLowerCase();
    const out = listings.filter(l => l.approved && (!cat || l.category === cat) && (!city || l.city === city) &&
      (!q || (l.title + " " + l.name + " " + l.description + " " + l.category).toLowerCase().includes(q)));
    return send(res, 200, { listings: out.map(pub) });
  }

  if (m === "POST" && p === "/api/listings") {
    if (limited("post:" + req.socket.remoteAddress, 5, 3_600_000)) return send(res, 429, { error: "Trop d'annonces envoyées. Réessayez plus tard." });
    const b = await readJson(req);
    if (b.website) return send(res, 201, { ok: true });            // piège anti-robots : champ caché rempli
    const l = { name: clean(b.name, 60), title: clean(b.title, 80), category: clean(b.category, 40),
                city: clean(b.city, 30), description: clean(b.description, 400), phone: phone(b.phone) };
    if (!l.name || !l.title) return send(res, 400, { error: "Nom et service obligatoires." });
    if (!CATEGORIES.includes(l.category)) return send(res, 400, { error: "Catégorie invalide." });
    if (!CITIES.includes(l.city)) return send(res, 400, { error: "Ville invalide." });
    if (!l.phone) return send(res, 400, { error: "Numéro mauritanien invalide (8 chiffres)." });
    listings.unshift({ id: crypto.randomUUID(), ...l, approved: false, created: Date.now() });
    save();
    return send(res, 201, { ok: true });
  }

  /* --- Administration (clé requise) --- */
  if (p.startsWith("/api/admin/")) {
    if (limited("adm:" + req.socket.remoteAddress, 30, 60_000)) return send(res, 429, { error: "Trop d'essais." });
    if (!isAdmin(req)) return send(res, 401, { error: "Clé invalide." });
    if (m === "GET" && p === "/api/admin/listings")
      return send(res, 200, { listings: [...listings].sort((a, b) => a.approved - b.approved || b.created - a.created) });
    const mm = p.match(/^\/api\/admin\/listings\/([0-9a-f-]{36})(\/approve)?$/);
    if (mm) {
      const i = listings.findIndex(x => x.id === mm[1]);
      if (i < 0) return send(res, 404, { error: "Annonce introuvable." });
      if (m === "POST" && mm[2]) { listings[i].approved = true; save(); return send(res, 200, { ok: true }); }
      if (m === "DELETE" && !mm[2]) { listings.splice(i, 1); save(); return send(res, 200, { ok: true }); }
    }
  }
  return send(res, 404, { error: "Route inconnue." });
}

/* ---------- Pages (cherche à la racine ou dans /public) ---------- */
const PAGES = { "/": "index.html", "/admin": "admin.html" };
function findPage(name) {
  const tries = [name, "public/" + name, name[0].toUpperCase() + name.slice(1), "public/" + name[0].toUpperCase() + name.slice(1)];
  return tries.map(t => path.join(__dirname, t)).find(f => fs.existsSync(f));
}
http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://x");
    if (url.pathname.startsWith("/api/")) return await api(req, res, url);
    const f = req.method === "GET" && PAGES[url.pathname] && findPage(PAGES[url.pathname]);
    if (f) return send(res, 200, fs.readFileSync(f), "text/html; charset=utf-8");
    send(res, 404, { error: "Page introuvable." });
  } catch (e) {
    if (e && e.code && e.msg) return send(res, e.code, { error: e.msg });
    console.error(e); send(res, 500, { error: "Erreur serveur." });
  }
}).listen(PORT, () => console.log("Annuaire : http://localhost:" + PORT + "  |  admin : /admin"));
