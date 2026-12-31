// Checks the study server on a local copy of Cloudflare's runtime, then plays the real game page against it.
// Touches nothing online. Usage: npm ci && node tools/test_server.js   Exits 1 on any failure.
const { chromium } = require("playwright");
const { spawn, spawnSync } = require("child_process");
const fs = require("fs"), http = require("http"), os = require("os"), path = require("path");
const root = path.resolve(__dirname, ".."), PORT = 8797, SITE = 8798;
const LIVE = "https://steroid-pathway-trainer.pedsendo.workers.dev"; // the address in the page; its requests are sent to the local copy
const API = `http://localhost:${PORT}`, ORIGIN = `http://localhost:${SITE}`;
const KEY = "local-test-key-1234567890"; // for the private copy only
const store = fs.mkdtempSync(path.join(os.tmpdir(), "study-server-"));
const wrangler = path.join(root, "node_modules/wrangler/bin/wrangler.js");
const env = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
const sql = (...args) => {
  const r = spawnSync(process.execPath, [wrangler, "d1", "execute", "steroid-pathway-study", "--local", "--persist-to", store, "--json", ...args], { cwd: root, env, encoding: "utf8" });
  if (r.status) throw new Error(r.stdout + r.stderr);
  return JSON.parse(r.stdout.slice(r.stdout.indexOf("[")));
};
const fails = []; let checks = 0;
const check = (name, ok, got) => { checks++; if (!ok) { fails.push(name); console.error("FAIL", name, got === undefined ? "" : JSON.stringify(got)); } };
const post = async (p, body, headers = {}) => {
  const r = await fetch(API + p, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
  return { status: r.status, j: await r.json(), headers: r.headers };
};
const save = (code, device, days, progress = null) => post("/study_save", { p_code: code, p_device: device, p_days: days, p_progress: progress });
const load = code => post("/study_load", { p_code: code });

(async () => {
  sql("--file", "server/schema.sql"); sql("--file", "server/schema.sql"); // twice: it must be safe to repeat
  const server = spawn(process.execPath, [wrangler, "dev", "--local", "--port", PORT, "--persist-to", store, "--var", "ALLOWED_ORIGIN:" + ORIGIN, "--var", "ADMIN_KEY:" + KEY], { cwd: root, env });
  let log = ""; server.stdout.on("data", d => log += d); server.stderr.on("data", d => log += d);
  const site = http.createServer((q, s) => { s.setHeader("content-type", "text/html"); s.end(fs.readFileSync(path.join(root, "index.html"))); }).listen(SITE);
  let browser;
  try {
    for (let i = 0; ; i++) { try { await fetch(API); break; } catch { if (i > 60) throw new Error("server did not start\n" + log); await new Promise(r => setTimeout(r, 500)); } }

    // Requests that must be refused, or change nothing.
    check("unknown code gives null", (await load("AAAA-2222")).j === null);
    for (const bad of ["", "AAAA2222", "AAAA-222O", "AAAA-2222' OR 1=1", null, 5]) check("bad code refused: " + bad, (await load(bad)).status === 400);
    check("not JSON refused", (await post("/study_load", "{oops")).status === 400);
    check("oversized request refused", (await post("/study_save", { p_code: "AAAA-2222", x: "y".repeat(210000) })).status === 400);
    check("bad device refused", (await save("AAAA-2222", "abc", {})).status === 400);
    check("refused saves leave no record", (await load("AAAA-2222")).j === null);
    check("other addresses are not found", (await post("/study_minutes", {})).status === 404);
    check("reading by link is refused", (await fetch(API + "/study_load?p_code=AAAA-2222")).status === 405);

    // Time: the larger number wins, browsers add up, damaged values are dropped.
    let r = await save("BBBB-3333", "DEV234", { "2026-12-30": 100 }, { best: { sort: 80 } });
    check("first save makes the record", r.status === 200 && r.j.secs.DEV234["2026-12-30"] === 100 && r.j.progress.best.sort === 80 && Math.abs(Date.now() - r.j.since) < 60000, r.j);
    r = await save("BBBB-3333", "DEV234", { "2026-12-30": 60 });
    check("a late, smaller report changes nothing", r.j.secs.DEV234["2026-12-30"] === 100, r.j);
    check("saving time alone keeps the progress", r.j.progress.best.sort === 80, r.j);
    r = await save("bbbb-3333", "DEV567", { "2026-12-30": 50, "2026-12-31": 20, "bad": 5, "2026-12-29": -4, "2026-12-28": "9", "2026-12-27": 999999 });
    check("second browser is added, bad days dropped, day capped", JSON.stringify(r.j.secs.DEV567) === JSON.stringify({ "2026-12-27": 86400, "2026-12-30": 50, "2026-12-31": 20 }) && r.j.secs.DEV234["2026-12-30"] === 100, r.j);
    r = await save("BBBB-3333", "DEV234", { "2026-12-30": 110 }, { x: "y".repeat(70000) });
    check("oversized progress ignored, time still saved", r.j.secs.DEV234["2026-12-30"] === 110 && r.j.progress.best.sort === 80);
    r = await save("BBBB-3333", "DEV234", {}, [1]);
    check("damaged progress ignored", r.status === 200 && r.j.progress.best.sort === 80);
    await Promise.all(Array.from({ length: 20 }, (_, i) => save("CCCC-4444", i % 2 ? "DEV234" : "DEV567", { "2026-12-30": i + 1 })));
    r = await load("CCCC-4444");
    check("saves at the same moment keep the largest", r.j.secs.DEV234["2026-12-30"] === 20 && r.j.secs.DEV567["2026-12-30"] === 19, r.j);
    const days = (from, n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [new Date(Date.UTC(2026, 0, from + i)).toISOString().slice(0, 10), 10]));
    await save("DDDD-5555", "DEV234", days(1, 120)); r = await save("DDDD-5555", "DEV234", days(100, 120));
    check("only the latest 120 days are kept", Object.keys(r.j.secs.DEV234).length === 120 && !r.j.secs.DEV234["2026-01-01"], Object.keys(r.j.secs.DEV234).length);
    const abc = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
    for (let i = 0; i < 42; i++) r = await save("EEEE-6666", "DEVA" + abc[i % 31] + abc[i / 31 | 0], { "2026-12-30": 1 });
    check("at most 40 browsers per code", r.status === 200 && Object.keys(r.j.secs).length === 40, Object.keys(r.j.secs).length);
    const flood = []; for (let i = 0; i < 140; i++) flood.push((await load("FFFF-7777")).status);
    check("a code that floods the server is slowed down", flood.includes(429) && flood[0] === 200);

    // Only the trainer's own site is given permission.
    const pre = await fetch(API + "/study_save", { method: "OPTIONS", headers: { origin: "https://example.com", "access-control-request-method": "POST" } });
    check("other websites are not given permission", pre.headers.get("access-control-allow-origin") === ORIGIN);

    // The real game page, with its calls to the live server sent to the local copy instead.
    browser = await chromium.launch(); const errors = [], outside = []; let offline = false;
    const open = async () => {
      const ctx = await browser.newContext(), page = await ctx.newPage(); page.on("pageerror", e => errors.push(e.message));
      await page.route(u => !u.href.startsWith("http://localhost"), async x => {
        const url = x.request().url();
        if (!url.startsWith(LIVE + "/")) { outside.push(url); return x.abort(); }
        if (offline) return x.abort();
        await x.fulfill({ response: await x.fetch({ url: url.replace(LIVE, API) }) });
      });
      await page.goto(ORIGIN + "/?study=1"); return { ctx, page };
    };
    const synced = p => p.waitForFunction(() => ST.Study.status === "saved" && !ST.Study.busy && !ST.Study.dirtyP, null, { timeout: 20000 });
    const first = await open();
    await first.page.click("#btnStudyNew"); await synced(first.page);
    const code = await first.page.textContent("#studyCode");
    await first.page.click('[data-mode="sort"]'); await first.page.click("[data-opt]"); await first.page.waitForTimeout(6000); await synced(first.page);
    r = await load(code);
    check("game: an answer is saved", Object.keys(r.j.progress.items).length === 1, r.j);
    const second = await open();
    await second.page.fill("#studyInA", code.slice(0, 4)); await second.page.fill("#studyInB", code.slice(5)); await second.page.click("#btnStudyJoin"); await synced(second.page);
    check("game: a second device picks up the progress", await second.page.evaluate(() => Object.keys(ST.cleanState(JSON.parse(localStorage.getItem(ST.KEYA))).items).length) === 1);
    await second.page.waitForTimeout(6000);
    // Closing or leaving the page sends the last seconds; without that, a browser reports once a minute.
    for (const d of [first, second]) await d.page.evaluate(() => { Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); });
    await second.page.waitForTimeout(1500); r = await load(code);
    check("game: both devices' time is recorded", Object.keys(r.j.secs).length === 2 && Object.values(r.j.secs).every(d => Object.values(d)[0] >= 5), r.j.secs);
    offline = true; await second.page.evaluate(() => ST.Study.sync());
    check("game: lost connection is shown", await second.page.evaluate(() => ST.Study.status) === "offline");
    offline = false; await second.page.evaluate(() => ST.Study.sync()); await synced(second.page);
    check("game: contacts nothing but the study server", outside.length === 0, outside);
    check("game: no page errors", errors.length === 0, errors);

    // The export the analysis will use.
    const total = Object.values(r.j.secs).flatMap(Object.values).reduce((a, b) => a + b, 0);
    const rows = sql("--command", "SELECT * FROM study_minutes ORDER BY code")[0].results;
    const b = rows.find(x => x.code === "BBBB-3333"), g = rows.find(x => x.code === code);
    check("export: seconds, days and browsers add up", b.active_seconds === 110 + 50 + 20 + 86400 && b.active_minutes === 1443 && b.active_days === 3 && b.devices === 2, b);
    check("export: matches the game", g.active_seconds >= total && g.devices === 2, g);

    // The admin page: totals only, small numbers hidden, and minutes per code only once a group has closed.
    const ask = async (p, body, key = KEY) => { const r = await fetch(API + "/api/admin/" + p, { method: body ? "POST" : "GET", headers: { "x-admin-key": key }, body: body && JSON.stringify(body) }); return { status: r.status, j: await r.json(), headers: r.headers }; };
    const made = rows.length, ago = n => new Date(Date.now() - n * 86400000).toISOString();
    for (const bad of ["", "wrong", KEY + "x"]) check("admin: wrong key refused: " + bad, (await ask("totals", null, bad)).status === 401 && (await ask("export", { from: ago(90), to: ago(30), closed: true }, bad)).status === 401);
    r = await ask("totals");
    check("admin: totals are right", made >= 5 && r.j.made === made && r.j.recent === made && r.j.used === rows.filter(x => x.active_seconds > 0).length, [made, r.j]);
    check("admin: totals carry nothing else", Object.keys(r.j).sort().join() === "made,recent,used");
    check("admin: other websites cannot read it", !r.headers.get("access-control-allow-origin"));
    check("admin: recent codes are locked", (await ask("export", { from: ago(90), to: ago(0), closed: true })).status === 403 && (await ask("export", { from: ago(90), to: ago(27.9), closed: true })).status === 403);
    // Make three codes old enough, one with practice on separate days and one with a damaged item.
    sql("--command", `UPDATE study_records SET created_at = '${ago(40)}' WHERE code IN ('BBBB-3333', 'CCCC-4444', 'DDDD-5555');
      UPDATE study_records SET progress = '{"items":{"a":{"d":2},"b":{"d":1},"c":{"d":3},"d":"x","e":{}}}' WHERE code = 'BBBB-3333'`);
    r = await ask("totals");
    check("admin: one to four is hidden", (await ask("totals")).j.recent === (made - 3 < 5 ? null : made - 3), [made, r.j]);
    const range = { from: ago(60), to: ago(30) };
    for (const [name, body] of [["without confirming", range], ["backwards", { from: ago(30), to: ago(60), closed: true }], ["without dates", { closed: true }]]) check("admin: download refused " + name, (await ask("export", body)).status === 400);
    r = await ask("export", { ...range, closed: true });
    check("admin: download has the closed group only", r.j.rows.map(x => x.code).join() === "BBBB-3333,CCCC-4444,DDDD-5555", r.j);
    check("admin: download is right and has no dates", JSON.stringify(r.j.rows[0]) === JSON.stringify({ code: "BBBB-3333", active_minutes: 1443, active_days: 3, items_right_on_2_days: 2 }), r.j.rows[0]);
    const adm = await (await browser.newContext({ acceptDownloads: true, timezoneId: "America/New_York" })).newPage(); adm.on("pageerror", e => errors.push(e.message)); adm.on("console", m => { if (/Content Security/.test(m.text())) errors.push(m.text()); });
    await adm.goto(API + "/admin"); await adm.fill("#key", "wrong"); await adm.click("#open"); await adm.waitForSelector("#msg.bad");
    check("admin page: stays shut on a wrong key", await adm.isHidden("#in"));
    await adm.fill("#key", KEY); await adm.click("#open"); await adm.waitForSelector("#in:not([hidden])");
    check("admin page: shows the total", (await adm.textContent("#made")) === String(made));
    check("admin page: no code on screen", !/[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}/.test(await adm.innerText("body")));
    if (process.env.SHOT) await adm.screenshot({ path: process.env.SHOT, fullPage: true });
    await adm.fill("#from", ago(45).slice(0, 10)); await adm.fill("#to", ago(35).slice(0, 10)); await adm.check("#closed");
    const [file] = await Promise.all([adm.waitForEvent("download"), adm.click("#get")]);
    const csv = fs.readFileSync(await file.path(), "utf8").trim().split(/\r?\n/);
    check("admin page: the file is right", csv.length === 4 && csv[0] === "code,active_minutes,active_days,items_right_on_2_days" && csv[1] === "BBBB-3333,1443,3,2", csv);
    check("admin page: no errors", errors.length === 0, errors);
  } catch (e) { fails.push("crash"); console.error(e, log.slice(-2000)); }
  finally { if (browser) await browser.close(); site.close(); server.kill(); }
  console.log(fails.length ? `${fails.length} of ${checks} checks failed` : `All ${checks} checks passed`);
  process.exit(fails.length ? 1 : 0);
})();
