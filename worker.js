/*  TRIPLE A FM – SERVER YA MATANGAZO (Cloudflare Worker + D1)
    Imetengenezwa na Edwin Brown Massai © 2026

    Njia (endpoints):
      GET  /ads?place=login|dash      -> matangazo yanayoendelea (umma)
      GET  /img/:id                   -> picha ya tangazo
      POST /track   {v:{id:n}, c:{id:n}} -> kuhesabu kuonekana (views) na kubofywa (clicks)
      POST /admin/login               -> kuthibitisha nenosiri
      GET  /admin/ads                 -> matangazo yote + takwimu
      POST /admin/ads                 -> ongeza / hariri tangazo (na picha kama data URL)
      DELETE /admin/ads/:id           -> futa tangazo
    Nenosiri la admin: secret ADMIN_PASSWORD (wrangler secret put ADMIN_PASSWORD)
    Toleo 2 (Des 2026): tarehe + saa za kuanza/kuisha, muda wa kuonekana (sekunde), mtindo wa animation,
    na ubao wa LED (places: login, dash, led). Database ya zamani inaboreshwa yenyewe bila kupoteza data.
    Toleo 3: GET /rec?u=<stream>  -> kupitisha stream ya redio (kwa ajili ya kurekodi kwenye app) pale
    server ya stream isiporuhusu kunakili (CORS). Inaruhusu host za radiotadio.co.tz pekee.
*/

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type,Authorization",
  "Access-Control-Max-Age": "86400",
};
const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...CORS, ...extra } });
const err = (msg, status = 400) => json({ ok: false, error: msg }, status);

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS ads (
     id TEXT PRIMARY KEY, sponsor TEXT, title TEXT NOT NULL, text TEXT, link TEXT, phone TEXT, whatsapp TEXT,
     color TEXT, badge TEXT, places TEXT NOT NULL DEFAULT 'login,dash', start_date TEXT, end_date TEXT,
     active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0, has_img INTEGER NOT NULL DEFAULT 0,
     created TEXT, updated TEXT)`,
  `CREATE TABLE IF NOT EXISTS images (id TEXT PRIMARY KEY, mime TEXT, data BLOB)`,
  `CREATE TABLE IF NOT EXISTS stats (id TEXT PRIMARY KEY, views INTEGER NOT NULL DEFAULT 0, clicks INTEGER NOT NULL DEFAULT 0)`,
];
let ready = false;
async function init(db) {
  if (ready) return;
  for (const s of SCHEMA) await db.prepare(s).run();
  // uhamisho: ongeza safu ya "opts" (muda, animation) kwenye database ya zamani
  const { results } = await db.prepare("PRAGMA table_info(ads)").all();
  if (!results.some(c => c.name === "opts")) await db.prepare("ALTER TABLE ads ADD COLUMN opts TEXT").run();
  ready = true;
}

// Saa ya Tanzania (UTC+3)
const tzToday = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
const tzNow = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 16);   // YYYY-MM-DDTHH:MM
const nS = v => !v ? "" : (v.length === 10 ? v + "T00:00" : v);   // tarehe pekee = mwanzo wa siku
const nE = v => !v ? "" : (v.length === 10 ? v + "T23:59" : v);   // tarehe pekee = mwisho wa siku
const ANIMS = ["slide", "zoom", "flip", "fade", "bounce"];
const PLACES = ["login", "dash", "led"];
const parseOpts = s => { try { return JSON.parse(s || "{}") || {}; } catch (e) { return {}; } };
const clean = (v, max = 300) => (v == null ? "" : String(v).slice(0, max).trim());
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function adOut(r, base) {
  const o = parseOpts(r.opts);
  return {
    id: r.id, sponsor: r.sponsor || "", title: r.title, text: r.text || "", link: r.link || "",
    phone: r.phone || "", whatsapp: r.whatsapp || "", color: r.color || "#0d4fb8", badge: r.badge || "TANGAZO",
    places: (r.places || "").split(",").filter(Boolean), start: r.start_date || "", end: r.end_date || "",
    active: !!r.active, sort: r.sort, dur: o.dur || 6, anim: ANIMS.includes(o.anim) ? o.anim : "slide", img: r.has_img ? `${base}/img/${r.id}?v=${encodeURIComponent(r.updated || "")}` : "",
    created: r.created, updated: r.updated,
  };
}

async function isAdmin(req, env) {
  const h = req.headers.get("Authorization") || "";
  const pass = h.startsWith("Bearer ") ? h.slice(7) : "";
  if (!env.ADMIN_PASSWORD || !pass) return false;
  // constant-time-ish compare
  const a = new TextEncoder().encode(pass), b = new TextEncoder().encode(env.ADMIN_PASSWORD);
  if (a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

function decodeDataUrl(s) {
  const m = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(s || "");
  if (!m) return null;
  const bin = atob(m[2]);
  if (bin.length > 900_000) return { tooBig: true };
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { mime: m[1], bytes };
}

// host zinazoruhusiwa kupitishwa (stream za redio pekee – si proxy ya wazi)
const REC_HOSTS = env => String(env.REC_HOSTS || "radiotadio.co.tz").split(",").map(x => x.trim().toLowerCase()).filter(Boolean);
async function recProxy(url, env) {
  const u = url.searchParams.get("u") || "";
  let target; try { target = new URL(u); } catch (e) { return err("Link ya stream si sahihi", 400); }
  const host = target.hostname.toLowerCase();
  if (!/^https?:$/.test(target.protocol) || !REC_HOSTS(env).some(h => host === h || host.endsWith("." + h)))
    return err("Stream hii hairuhusiwi", 403);
  const r = await fetch(target.toString(), { headers: { "User-Agent": "TripleAFM-App/1.0", "Icy-MetaData": "0" }, redirect: "follow" });
  if (!r.ok || !r.body) return err("Stream haipatikani (" + r.status + ")", 502);
  const ct = r.headers.get("content-type") || "audio/mpeg";
  if (!/^audio\//i.test(ct) && !/octet-stream|mpegurl/i.test(ct)) return err("Si stream ya sauti", 502);
  return new Response(r.body, { status: 200, headers: { "Content-Type": ct, "Cache-Control": "no-store", ...CORS } });
}

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    { const u0 = new URL(req.url); if (u0.pathname.replace(/\/+$/, "") === "/rec" && req.method === "GET") return recProxy(u0, env); }
    const db = env.DB;
    if (!db) return err("D1 database (DB) haijaunganishwa", 500);
    await init(db);
    const url = new URL(req.url);
    const base = url.origin;
    const p = url.pathname.replace(/\/+$/, "") || "/";

    try {
      // ---------- PUBLIC ----------
      if (p === "/" ) return json({ ok: true, service: "Triple A FM ads", version: 3, today: tzToday(), now: tzNow() });

      if (p === "/ads" && req.method === "GET") {
        // inarudisha matangazo hai ambayo hayajaisha (hata yale yanayoanza baadaye leo);
        // app inaamua yenyewe kwa saa ya Tanzania lini lionekane.
        const place = clean(url.searchParams.get("place"), 10);
        const now = tzNow();
        const { results } = await db.prepare("SELECT * FROM ads WHERE active=1 ORDER BY sort ASC, created DESC").all();
        const ads = results.filter(r => !r.end_date || nE(r.end_date) >= now)
          .map(r => adOut(r, base)).filter(a => !place || a.places.includes(place));
        return json({ ok: true, today: tzToday(), now, ads }, 200, { "Cache-Control": "public, max-age=60" });
      }

      if (p.startsWith("/img/") && req.method === "GET") {
        const id = clean(p.slice(5), 40);
        const r = await db.prepare("SELECT mime, data FROM images WHERE id=?").bind(id).first();
        if (!r) return new Response("Haipo", { status: 404, headers: CORS });
        const body = r.data instanceof ArrayBuffer ? r.data : new Uint8Array(r.data);
        return new Response(body, { headers: { "Content-Type": r.mime, "Cache-Control": "public, max-age=604800", ...CORS } });
      }

      if (p === "/track" && req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        const stmts = [];
        for (const [kind, col] of [["v", "views"], ["c", "clicks"]]) {
          for (const [id, n] of Object.entries(b[kind] || {}).slice(0, 50)) {
            const k = Math.max(0, Math.min(500, parseInt(n) || 0));
            if (!k) continue;
            stmts.push(db.prepare(`INSERT INTO stats (id, ${col}) VALUES (?1, ?2) ON CONFLICT(id) DO UPDATE SET ${col}=${col}+?2`).bind(clean(id, 40), k));
          }
        }
        if (stmts.length) await db.batch(stmts);
        return json({ ok: true });
      }

      // ---------- ADMIN ----------
      if (p.startsWith("/admin")) {
        if (!(await isAdmin(req, env))) return err("Nenosiri si sahihi", 401);

        if (p === "/admin/login") return json({ ok: true });

        if (p === "/admin/ads" && req.method === "GET") {
          const { results } = await db.prepare(
            "SELECT a.*, COALESCE(s.views,0) views, COALESCE(s.clicks,0) clicks FROM ads a LEFT JOIN stats s ON s.id=a.id ORDER BY a.sort ASC, a.created DESC").all();
          return json({ ok: true, today: tzToday(), ads: results.map(r => ({ ...adOut(r, base), views: r.views, clicks: r.clicks })) });
        }

        if (p === "/admin/ads" && req.method === "POST") {
          const b = await req.json().catch(() => null);
          if (!b || !clean(b.title)) return err("Kichwa cha tangazo kinahitajika");
          const id = clean(b.id, 40) || newId();
          const now = new Date().toISOString();
          const places = (Array.isArray(b.places) ? b.places : ["login", "dash"]).filter(x => PLACES.includes(x)).join(",") || "login,dash";
          const date = v => (/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(v || "") ? v : "");
          const opts = JSON.stringify({ dur: Math.max(3, Math.min(60, parseInt(b.dur) || 6)), anim: ANIMS.includes(b.anim) ? b.anim : "slide" });
          const exists = await db.prepare("SELECT has_img, created FROM ads WHERE id=?").bind(id).first();
          let hasImg = exists ? exists.has_img : 0;
          const stmts = [];
          if (b.removeImage) { hasImg = 0; stmts.push(db.prepare("DELETE FROM images WHERE id=?").bind(id)); }
          if (b.image) {
            const img = decodeDataUrl(b.image);
            if (!img) return err("Picha lazima iwe JPG, PNG, WEBP au GIF");
            if (img.tooBig) return err("Picha ni kubwa mno (zaidi ya 900KB)");
            hasImg = 1;
            stmts.push(db.prepare("INSERT OR REPLACE INTO images (id, mime, data) VALUES (?,?,?)").bind(id, img.mime, img.bytes));
          }
          stmts.push(db.prepare(
            `INSERT OR REPLACE INTO ads (id,sponsor,title,text,link,phone,whatsapp,color,badge,places,start_date,end_date,active,sort,has_img,created,updated,opts)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
            id, clean(b.sponsor, 80), clean(b.title, 90), clean(b.text, 220), clean(b.link, 300), clean(b.phone, 25),
            clean(b.whatsapp, 25), /^#[0-9a-fA-F]{6}$/.test(b.color || "") ? b.color : "#0d4fb8", clean(b.badge, 20) || "TANGAZO",
            places, date(b.start), date(b.end), b.active === false ? 0 : 1, parseInt(b.sort) || 0, hasImg,
            exists ? exists.created : now, now, opts));
          await db.batch(stmts);
          return json({ ok: true, id });
        }

        if (p.startsWith("/admin/ads/") && req.method === "DELETE") {
          const id = clean(p.slice(11), 40);
          await db.batch([
            db.prepare("DELETE FROM ads WHERE id=?").bind(id),
            db.prepare("DELETE FROM images WHERE id=?").bind(id),
            db.prepare("DELETE FROM stats WHERE id=?").bind(id),
          ]);
          return json({ ok: true });
        }
      }
      return err("Njia haipo", 404);
    } catch (e) {
      return err("Hitilafu ya server: " + (e && e.message || e), 500);
    }
  },
};
