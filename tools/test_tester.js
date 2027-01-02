// Checks the tester link (?tester=1) on a local copy, and that tester and study records never mix.
// Touches nothing online. Usage: npm ci && node tools/test_tester.js   Exits 1 on any failure. SHOTS=folder saves pictures.
const { chromium } = require("playwright");
const { spawn, spawnSync } = require("child_process");
const fs = require("fs"), http = require("http"), os = require("os"), path = require("path");
const root = path.resolve(__dirname, ".."), PORT = 8807, SITE = 8808;
const LIVE = "https://steroid-pathway-trainer.pedsendo.workers.dev"; // the address in the page; its requests are sent to the local copy
const API = `http://localhost:${PORT}`, ORIGIN = `http://localhost:${SITE}`, SHOTS = process.env.SHOTS;
const store = fs.mkdtempSync(path.join(os.tmpdir(), "tester-server-"));
const wrangler = path.join(root, "node_modules/wrangler/bin/wrangler.js");
const env = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
const sql = (db, ...args) => {
  const r = spawnSync(process.execPath, [wrangler, "d1", "execute", "steroid-pathway-" + db, "--local", "--persist-to", store, "--json", ...args], { cwd: root, env, encoding: "utf8" });
  if (r.status) throw new Error(r.stdout + r.stderr);
  return JSON.parse(r.stdout.slice(r.stdout.indexOf("[")));
};
const codes = db => sql(db, "--command", "SELECT code FROM study_records ORDER BY code")[0].results.map(x => x.code);
const fails = []; let checks = 0;
const check = (name, ok, got) => { checks++; if (!ok) { fails.push(name); console.error("FAIL", name, got === undefined ? "" : JSON.stringify(got)); } };
const post = async (p, body) => { const r = await fetch(API + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, j: await r.json() }; };
const TYPES = { ".html": "text/html", ".jpg": "image/jpeg", ".png": "image/png" };

(async () => {
  sql("study", "--file", "server/schema.sql"); sql("tester", "--file", "server/schema.sql");
  const server = spawn(process.execPath, [wrangler, "dev", "--local", "--port", PORT, "--inspector-port", "9330", "--persist-to", store, "--var", "ALLOWED_ORIGIN:" + ORIGIN], { cwd: root, env });
  let log = ""; server.stdout.on("data", d => log += d); server.stderr.on("data", d => log += d);
  const site = http.createServer((q, s) => {
    const f = path.join(root, path.normalize(new URL(q.url, ORIGIN).pathname).replace(/^\/$/, "/index.html"));
    if (!f.startsWith(root) || !fs.existsSync(f)) { s.statusCode = 404; return s.end(); }
    s.setHeader("content-type", TYPES[path.extname(f)] || "application/octet-stream"); s.end(fs.readFileSync(f));
  }).listen(SITE);
  let browser;
  try {
    for (let i = 0; ; i++) { try { await fetch(API); break; } catch { if (i > 60) throw new Error("server did not start\n" + log); await new Promise(r => setTimeout(r, 500)); } }
    const body = code => ({ p_code: code, p_device: "DEV234", p_days: { "2027-01-01": 10 }, p_progress: { best: { sort: 80 } } });

    // The server: each side takes only its own kind of code.
    for (const bad of ["AAAA-2222", "TEST-2222", "TEST-TEST-2222", "TEST-AAAA-222O", "BETA-AAAA-2222", "TEST-AAAA-2222-3333", ""])
      for (const act of ["load", "save"]) check(`tester side refuses "${bad}" (${act})`, (await post("/tester_" + act, body(bad))).status === 400);
    for (const bad of ["TEST-AAAA-2222", "TEST-2222", "test-2222"])
      for (const act of ["load", "save"]) check(`study side refuses "${bad}" (${act})`, (await post("/study_" + act, body(bad))).status === 400);
    check("nothing was saved by refused requests", codes("study").length === 0 && codes("tester").length === 0);
    await post("/tester_save", body("TEST-AAAA-2222")); await post("/study_save", body("AAAA-2222"));
    check("tester record is in the tester database only", codes("tester").join() === "TEST-AAAA-2222", codes("tester"));
    check("study record is in the study database only", codes("study").join() === "AAAA-2222", codes("study"));
    check("tester record loads back", (await post("/tester_load", { p_code: "test-aaaa-2222" })).j.progress.best.sort === 80);
    // If the tester database were missing, a save must fail and must not land in the study database.
    const tmp = path.join(store, "worker.mjs"); let touched = 0;
    fs.writeFileSync(tmp, fs.readFileSync(path.join(root, "server/worker.js"), "utf8").replace(/^import ADMIN.*$/m, 'const ADMIN = "";'));
    const ok = { limit: async () => ({ success: true }) };
    const lone = await (await import(tmp)).default.fetch(new Request("https://x/tester_save", { method: "POST", body: JSON.stringify(body("TEST-AAAA-2222")) }), { CODE_LIMIT: ok, NEW_LIMIT: ok, ALLOWED_ORIGIN: "x", DB: new Proxy({}, { get() { touched++; } }) });
    check("a missing tester database never falls back to the study's", lone.status === 500 && touched === 0, [lone.status, touched]);

    // The real game page, with its calls to the live server sent to the local copy instead.
    browser = await chromium.launch(); const errors = [], sent = [];
    const context = async (opts = {}) => {
      const ctx = await browser.newContext(opts);
      await ctx.route(u => !u.href.startsWith("http://localhost"), async x => {
        const url = x.request().url(); if (!url.startsWith(LIVE + "/")) return x.abort();
        sent.push(url.slice(LIVE.length) + " " + JSON.parse(x.request().postData() || "{}").p_code);
        try { await x.fulfill({ response: await x.fetch({ url: url.replace(LIVE, API) }) }); } catch {} // the page may have moved on
      });
      return ctx;
    };
    const visit = async (ctx, where) => { const p = await ctx.newPage(); p.on("pageerror", e => errors.push(e.message)); p.on("dialog", d => d.accept()); await p.goto(ORIGIN + where); return p; };
    const synced = p => p.waitForFunction(() => ST.Study.status === "saved" && !ST.Study.busy && !ST.Study.dirtyP, null, { timeout: 20000 });
    const items = p => p.evaluate(() => Object.keys(ST.S.items).length);
    const answer = async p => { await p.click('[data-mode="sort"]'); await p.click("[data-opt]"); await p.waitForTimeout(100); await p.click("#btnHome"); await synced(p); };
    const shot = async (p, name) => { if (SHOTS) await p.screenshot({ path: path.join(SHOTS, name + ".png") }); };
    const paste = (p, sel, text) => p.evaluate(([s, t]) => { const d = new DataTransfer(); d.setData("text", t); document.querySelector(s).dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true })); }, [sel, text]);
    const view = { viewport: { width: 1100, height: 620 }, deviceScaleFactor: 2 }, phone = { viewport: { width: 390, height: 760 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

    // A new tester, then the same tester on a phone.
    const A = await context(view), t1 = await visit(A, "/?tester=1");
    check("tester: asked as a tester, not as a participant", /Tester/.test(await t1.textContent("#studyBox")) && !/study record|new to the study/.test(await t1.textContent("#studyBox")));
    await shot(t1, "tester-start");
    await t1.click("#btnStudyNew"); await synced(t1);
    const tc = await t1.textContent("#studyCode");
    check("tester: code is labelled TEST", /^TEST-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/.test(tc), tc);
    await answer(t1); await shot(t1, "tester-code");
    check("tester: footer says tester", /As a tester/.test(await t1.textContent("#footStore")));
    const B = await context(phone), t2 = await visit(B, "/?tester=1"); await shot(t2, "tester-start-phone");
    await t2.click("#studyInA"); await t2.keyboard.type("TEST" + tc.slice(5, 9) + tc.slice(10));
    check("tester: typing TEST as well does no harm", await t2.evaluate(() => ST.Study.typed()) === tc.slice(5).replace("-", ""), await t2.evaluate(() => ST.Study.typed()));
    await t2.click("#btnStudyJoin"); await synced(t2);
    check("tester: progress follows to a second device", await items(t2) === 1); await shot(t2, "tester-code-phone");
    check("tester: nothing runs off a phone screen", await t2.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const C = await context(), t3 = await visit(C, "/?tester=1"); await paste(t3, "#studyInA", " " + tc.toLowerCase() + " "); await t3.click("#btnStudyJoin"); await synced(t3);
    check("tester: a pasted code works", await t3.textContent("#studyCode") === tc && await items(t3) === 1);

    // The study link, in a clean browser: as before.
    const D = await context(), s1 = await visit(D, "/?study=1");
    check("study: wording has no tester text", !/test/i.test(await s1.textContent("#studyBox")), await s1.textContent("#studyBox"));
    await s1.click("#btnStudyNew"); await synced(s1); const sc = await s1.textContent("#studyCode"); await answer(s1); await answer(s1);
    check("study: code has the old form", /^(?!TEST)[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/.test(sc), sc);
    check("study: box still has no tester text", !/test/i.test(await s1.textContent("#studyBox")));
    check("study: a code can never start with TEST", await s1.evaluate(() => { const o = ST.Study.rand; let n = 0; ST.Study.rand = () => (n++ ? "ABCD2345" : "TEST2345"); const c = ST.Study.newCode(); ST.Study.rand = o; return c; }) === "ABCD-2345");

    // The wrong kind of code.
    const E = await context(), w1 = await visit(E, "/?study=1"); let before = sent.length;
    await paste(w1, "#studyInA", tc); await w1.click("#btnStudyJoin");
    check("study link refuses a pasted tester code", /tester code/.test(await w1.textContent("#studyMsg")) && sent.length === before, await w1.textContent("#studyMsg"));
    const w2 = await visit(E, "/?tester=1"); await paste(w2, "#studyInA", sc); await w2.click("#btnStudyJoin"); await w2.waitForFunction(() => /No tester record/.test(document.getElementById("studyMsg").textContent));
    check("tester link refuses a study code and says why", /only with the study link/.test(await w2.textContent("#studyMsg"))); await w2.close(); await w1.close();

    // One browser, both kinds: a tester who later joins the study.
    const s2 = await visit(A, "/?study=1");
    check("both: the study link asks a tester to start fresh", await s2.isVisible("#btnStudyNew") && /new to the study/.test(await s2.textContent("#studyBox")));
    await s2.click("#btnStudyNew"); await synced(s2); const sc2 = await s2.textContent("#studyCode");
    check("both: tester progress does not reach the study", await items(s2) === 0 && Object.keys((await post("/study_load", { p_code: sc2 })).j.progress.items).length === 0);
    await answer(t1); // the tester tab is still open and still a tester
    check("both: the tester tab keeps its own code", (await t1.textContent("#studyCode")) === tc && Object.keys((await post("/study_load", { p_code: sc2 })).j.progress.items).length === 0);
    const count = async p => (await p.textContent("#studyCode").catch(() => "none"));
    await s2.goto(ORIGIN + "/"); check("both: the regular link opens the study", await count(s2) === sc2);
    await t1.goto(ORIGIN + "/?tester=1"); check("both: the tester link opens the tester record", await count(t1) === tc);
    check("both: the tester is told that play does not count", /does not count toward the study/.test(await t1.textContent("#studyBox"))); await shot(t1, "tester-with-study-code");
    await t1.click("#lnkHelp"); await t1.waitForSelector("#lnkTrainer"); await t1.click("#lnkTrainer"); await t1.waitForSelector("#studyCode");
    check("both: back from the guide, still a tester", await count(t1) === tc);
    await t1.goto(ORIGIN + "/privacy.html"); await t1.click('a[href="./"]'); await t1.waitForSelector("#studyCode");
    check("both: back from the privacy page, still a tester", await count(t1) === tc);
    await t1.click("#btnStudyLeave"); await t1.waitForFunction(c => document.getElementById("studyCode")?.textContent === c, sc2);
    check("both: after testing stops, the study code is untouched", await count(t1) === sc2 && await t1.evaluate(() => localStorage.getItem("steroidPathwayTrainer.v1.tester")) === null);
    const plain = await visit(C, "/"); check("tester only: the regular link continues as a tester", await count(plain) === tc);
    const guest = await visit(await context(), "/"); check("regular link: no box for anyone else", await guest.locator("#studyBox").count() === 0);

    // Everything above, as the databases saw it.
    check("no tester code in the study database", codes("study").every(c => !c.startsWith("TEST")) && codes("study").includes(sc) && codes("study").includes(sc2), codes("study"));
    check("only tester codes in the tester database", codes("tester").join() === ["TEST-AAAA-2222", tc].sort().join(), codes("tester"));
    check("every request went to the matching side", sent.every(x => x.startsWith("/tester_") === / TEST-/.test(x)), sent.filter(x => x.startsWith("/tester_") !== / TEST-/.test(x)));
    check("no page errors", errors.length === 0, errors);
  } catch (e) { fails.push("crash"); console.error(e, log.slice(-2000)); }
  finally { if (browser) await browser.close(); site.close(); server.kill(); }
  console.log(fails.length ? `${fails.length} of ${checks} checks failed` : `All ${checks} checks passed`);
  process.exit(fails.length ? 1 : 0);
})();
