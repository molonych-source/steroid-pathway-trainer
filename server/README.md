# Study server

A small program on Cloudflare Workers that stores study records in a Cloudflare D1 database restricted to the United
States. The website stays on GitHub Pages. This file is public, like the rest of the repository: no passwords go here.

- **What it does:** `POST /study_load` returns the record for a code, or `null`. `POST /study_save` saves this browser's
  active seconds per day and, when sent, the game progress. Nothing lists codes.
- **What is stored:** code, progress, active seconds per browser tag and day, and when the record was made and last saved.
- **Logs:** request logging is off in `wrangler.jsonc`. Keep it off.
- **Limits:** 5,000 records, 40 browsers per code, 120 days per browser, 120 requests a minute per code, 60 new codes a minute.
- **Minutes per code, for the analysis:** `SELECT * FROM study_minutes;` in the D1 console, after both surveys close.
- **Publishing:** Cloudflare publishes `main` when files named in its build watch paths change. Do not merge server
  changes while a cohort is open.
- **Tables:** `schema.sql`, applied by hand. It is safe to run again.
- **Two databases:** `DB` holds study records. `TESTER_DB` holds the records of people trying out the game, through
  `/tester_load` and `/tester_save`. Tester codes start with TEST, and each side refuses the other's codes. Both have the
  tables in `schema.sql`.

Test it on a private copy: `npm ci`, then `node tools/test_server.js` and `node tools/test_tester.js` (needs Playwright's Chromium).
