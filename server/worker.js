// Study server: loads and saves a study record by its code. It replaces the two Supabase functions study_load and
// study_save, and takes and returns the same data. There is no way to list codes, and nothing about the visitor is stored.
const CODE = /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/, DEVICE = /^[A-HJKMNP-Z2-9]{6}$/, DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_BODY = 200_000, MAX_PROGRESS = 65_536; // characters; a finished game is a few thousand
const MAX_RECORDS = 5000, MAX_DEVICES = 40, MAX_DAYS = 120;

// Two kinds of record, kept in two separate databases so they cannot mix: study participants, and people trying out the
// game. A tester code is TEST and a dash, then the same pattern. A study code never starts with TEST.
const KINDS = {
  study: { db: "DB", code: /^(?!TEST)/, prefix: "" },
  tester: { db: "TESTER_DB", code: /^TEST-(?!TEST)/, prefix: "TEST-" },
};
const validCode = (kind, code) => kind.code.test(code) && CODE.test(code.slice(kind.prefix.length));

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

async function save(env, db, code, body, kind) {
  const device = body.p_device, now = new Date().toISOString();
  if (typeof device !== "string" || !DEVICE.test(device)) return [400, { error: "bad device" }];
  // An unusable progress record is ignored, and the time is still saved.
  let progress = isObject(body.p_progress) ? JSON.stringify(body.p_progress) : null;
  if (progress && progress.length > MAX_PROGRESS) progress = null;

  if (!await db.prepare("SELECT 1 FROM study_records WHERE code = ?").bind(code).first()) {
    if (!(await env.NEW_LIMIT.limit({ key: kind.prefix + "new" })).success) return [429, { error: "too many new codes, try again in a minute" }];
    const { n } = await db.prepare("SELECT COUNT(*) AS n FROM study_records").first();
    if (n >= MAX_RECORDS) return [503, { error: "no room for new codes" }];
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

export default {
  async fetch(req, env) {
    const headers = {
      "access-control-allow-origin": env.ALLOWED_ORIGIN, "vary": "Origin",
      "cache-control": "no-store", "x-content-type-options": "nosniff", "x-robots-tag": "noindex",
    };
    const reply = (status, data) => new Response(JSON.stringify(data), { status, headers: { ...headers, "content-type": "application/json" } });
    const path = new URL(req.url).pathname;
    if (path === "/" && req.method === "GET") return new Response("Steroid Pathway Trainer study server.\n", { headers });
    const [, name, action] = /^\/(study|tester)_(load|save)$/.exec(path) || [], kind = KINDS[name];
    if (!kind) return reply(404, { error: "not found" });
    // The browser asks permission first, and may remember the answer for a day.
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...headers, "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type", "access-control-max-age": "86400" } });
    if (req.method !== "POST") return reply(405, { error: "use POST" });
    try {
      const body = await readBody(req), code = String(body?.p_code ?? "").toUpperCase();
      if (!body || !validCode(kind, code)) return reply(400, { error: "bad code" });
      if (!(await env.CODE_LIMIT.limit({ key: code })).success) return reply(429, { error: "too many requests, try again in a minute" });
      const db = env[kind.db]; // if the tester database is ever missing this fails; it never falls back to the study's
      return reply(...(action === "load" ? await load(db, code) : await save(env, db, code, body, kind)));
    } catch {
      return reply(500, { error: "something went wrong" }); // the game keeps the progress and sends it again
    }
  },
};
