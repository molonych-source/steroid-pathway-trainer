// Study server: loads and saves a study record by its code. Nothing about the visitor is stored. The game cannot list
// codes. The admin page shows totals only, and gives minutes per code only for codes made at least 28 days ago.
import ADMIN from "./admin.html";

const CODE = /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/, DEVICE = /^[A-HJKMNP-Z2-9]{6}$/, DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_BODY = 200_000, MAX_PROGRESS = 65_536; // characters; a finished game is a few thousand
const MAX_RECORDS = 5000, MAX_DEVICES = 40, MAX_DAYS = 120;

const isObject = v => !!v && typeof v === "object" && !Array.isArray(v);

async function readBody(req) {
  if (Number(req.headers.get("content-length")) > MAX_BODY) return null;
  const text = await req.text();
  if (text.length > MAX_BODY) return null;
  try { const v = JSON.parse(text); return isObject(v) ? v : null; } catch { return null; }
}

// Keeps well-formed days and whole seconds only: at most 24 hours a day, and the latest 120 days.
function cleanDays(raw) {
  if (!isObject(raw)) return {};
  return Object.fromEntries(Object.entries(raw)
    .filter(([day, s]) => DAY.test(day) && Number.isInteger(s) && s >= 0)
    .sort((a, b) => (a[0] < b[0] ? 1 : -1)).slice(0, MAX_DAYS)
    .map(([day, s]) => [day, Math.min(s, 86400)]));
}

const readRecord = (db, code) => [
  db.prepare("SELECT progress, created_at FROM study_records WHERE code = ?").bind(code),
  db.prepare("SELECT device, day, seconds FROM study_seconds WHERE code = ?").bind(code),
];
function shape(record, seconds) {
  const r = record.results[0];
  if (!r) return null;
  const secs = {};
  for (const s of seconds.results) (secs[s.device] ??= {})[s.day] = s.seconds;
  return { progress: JSON.parse(r.progress), secs, since: Date.parse(r.created_at) };
}

async function load(db, code) {
  return [200, shape(...await db.batch(readRecord(db, code)))]; // null when the code has no record
}

async function save(env, code, body) {
  const db = env.DB, device = body.p_device, now = new Date().toISOString();
  if (typeof device !== "string" || !DEVICE.test(device)) return [400, { error: "bad device" }];
  // An unusable progress record is ignored, and the time is still saved.
  let progress = isObject(body.p_progress) ? JSON.stringify(body.p_progress) : null;
  if (progress && progress.length > MAX_PROGRESS) progress = null;

  if (!await db.prepare("SELECT 1 FROM study_records WHERE code = ?").bind(code).first()) {
    if (!(await env.NEW_LIMIT.limit({ key: "new" })).success) return [429, { error: "too many new codes, try again in a minute" }];
    const { n } = await db.prepare("SELECT COUNT(*) AS n FROM study_records").first();
    if (n >= MAX_RECORDS) return [503, { error: "the study is full" }];
  }
  // A batch is one transaction: all of it is saved, or none of it.
  const results = await db.batch([
    db.prepare("INSERT INTO study_records (code, created_at, updated_at) VALUES (?1, ?2, ?2) ON CONFLICT DO NOTHING").bind(code, now),
    db.prepare(`INSERT INTO study_seconds (code, device, day, seconds)
      SELECT ?1, ?2, key, value FROM json_each(?3)
       WHERE EXISTS (SELECT 1 FROM study_seconds WHERE code = ?1 AND device = ?2)
          OR (SELECT COUNT(DISTINCT device) FROM study_seconds WHERE code = ?1) < ${MAX_DEVICES}
      ON CONFLICT (code, device, day) DO UPDATE SET seconds = excluded.seconds WHERE excluded.seconds > study_seconds.seconds`)
      .bind(code, device, JSON.stringify(cleanDays(body.p_days))),
    db.prepare(`DELETE FROM study_seconds WHERE code = ?1 AND device = ?2 AND day <=
      (SELECT day FROM study_seconds WHERE code = ?1 AND device = ?2 ORDER BY day DESC LIMIT 1 OFFSET ${MAX_DAYS})`).bind(code, device),
    db.prepare("UPDATE study_records SET progress = COALESCE(?2, progress), updated_at = ?3 WHERE code = ?1").bind(code, progress, now),
    ...readRecord(db, code),
  ]);
  return [200, shape(...results.slice(-2))];
}

// ---- Admin page, for the principal investigator. The study promises that nobody can tell who took part, or look at
// use by code before a group's surveys close. So the rules below are kept here on the server, not only on the page.
const SMALL = 5, WAIT_DAYS = 28, DAY_MS = 86400000;
const PAGE = {
  "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "x-robots-tag": "noindex", "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

async function sameKey(got, want) {
  const digest = async s => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [a, b] = await Promise.all([digest(got), digest(want)]);
  let diff = 0; for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// A number from 1 to 4 is never sent, because in a small group it could point to a person.
const hideSmall = n => (n > 0 && n < SMALL ? null : n);

async function totals(db) {
  const r = await db.prepare(`SELECT COUNT(*) AS made, COALESCE(SUM(created_at >= ?1), 0) AS recent,
      COALESCE(SUM(EXISTS (SELECT 1 FROM study_seconds s WHERE s.code = r.code AND s.seconds > 0)), 0) AS used FROM study_records r`)
    .bind(new Date(Date.now() - WAIT_DAYS * DAY_MS).toISOString()).first();
  return [200, { made: hideSmall(r.made), used: hideSmall(r.used), recent: hideSmall(r.recent) }];
}

async function exportMinutes(db, body) {
  const from = Date.parse(body?.from), to = Date.parse(body?.to); // the codes made from `from` up to, not including, `to`
  if (!(from < to)) return [400, { error: "Choose a first day and a last day, in that order." }];
  if (body.closed !== true) return [400, { error: "Confirm that both surveys have closed for this group." }];
  if (to > Date.now() - WAIT_DAYS * DAY_MS) return [403, { error: `Codes stay locked until ${WAIT_DAYS} days after they are made. Choose an earlier last day.` }];
  // In code order, which is random, so the file does not show who joined first.
  const { results } = await db.prepare(`SELECT m.code, m.active_minutes, m.active_days,
      (SELECT COUNT(*) FROM json_each(r.progress, '$.items') i WHERE CASE WHEN i.type = 'object' THEN json_extract(i.value, '$.d') >= 2 END) AS items_right_on_2_days
      FROM study_records r JOIN study_minutes m ON m.code = r.code WHERE r.created_at >= ?1 AND r.created_at < ?2 ORDER BY m.code`)
    .bind(new Date(from).toISOString(), new Date(to).toISOString()).all();
  return [200, { rows: results }];
}

async function admin(req, env, path) {
  const want = env.ADMIN_KEY || "";
  if (want.length < 20) return [503, { error: "The admin key is not set in Cloudflare yet, or is shorter than 20 characters." }];
  if (!(await env.CODE_LIMIT.limit({ key: "admin" })).success) return [429, { error: "Too many tries. Wait a minute." }];
  if (!await sameKey(req.headers.get("x-admin-key") || "", want)) return [401, { error: "That key is not right." }];
  if (path === "/api/admin/totals" && req.method === "GET") return totals(env.DB);
  if (path === "/api/admin/export" && req.method === "POST") return exportMinutes(env.DB, await readBody(req));
  return [404, { error: "not found" }];
}

export default {
  async fetch(req, env) {
    const headers = {
      "access-control-allow-origin": env.ALLOWED_ORIGIN, "vary": "Origin",
      "cache-control": "no-store", "x-content-type-options": "nosniff", "x-robots-tag": "noindex",
    };
    const reply = (status, data) => new Response(JSON.stringify(data), { status, headers: { ...headers, "content-type": "application/json" } });
    const path = new URL(req.url).pathname;
    if (path === "/" && req.method === "GET") return new Response("Steroid Pathway Trainer study server.\n", { headers });
    if (path === "/admin" && req.method === "GET") return new Response(ADMIN, { headers: PAGE });
    if (path.startsWith("/api/admin/")) {
      delete headers["access-control-allow-origin"]; // only the admin page itself may read these answers
      try { return reply(...await admin(req, env, path)); } catch { return reply(500, { error: "Something went wrong. Try again." }); }
    }
    if (path !== "/study_load" && path !== "/study_save") return reply(404, { error: "not found" });
    // The browser asks permission first, and may remember the answer for a day.
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...headers, "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type", "access-control-max-age": "86400" } });
    if (req.method !== "POST") return reply(405, { error: "use POST" });
    try {
      const body = await readBody(req), code = String(body?.p_code ?? "").toUpperCase();
      if (!body || !CODE.test(code)) return reply(400, { error: "bad code" });
      if (!(await env.CODE_LIMIT.limit({ key: code })).success) return reply(429, { error: "too many requests, try again in a minute" });
      return reply(...(path === "/study_load" ? await load(env.DB, code) : await save(env, code, body)));
    } catch {
      return reply(500, { error: "something went wrong" }); // the game keeps the progress and sends it again
    }
  },
};
