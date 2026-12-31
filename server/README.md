# Study server

A small program on Cloudflare Workers that stores study records in a Cloudflare D1 database restricted to the United
States. The website stays on GitHub Pages. This file is public, like the rest of the repository: no passwords go here.

- **What it does:** `POST /study_load` returns the record for a code, or `null`. `POST /study_save` saves this browser's
  active seconds per day and, when sent, the game progress. The game cannot list codes.
- **What is stored:** code, progress, active seconds per browser tag and day, and when the record was made and last saved.
- **Logs:** request logging is off in `wrangler.jsonc`. Keep it off.
- **Limits:** 5,000 records, 40 browsers per code, 120 days per browser, 120 requests a minute per code, 60 new codes a minute.
- **Admin page:** `/admin`, opened with the `ADMIN_KEY` secret (20 characters or more, set in Cloudflare as a runtime
  secret, never in this repository). It shows three totals, and any number from 1 to 4 appears as "fewer than 5". It
  never lists codes on screen.
- **Minutes per code, for the analysis:** downloaded from the admin page after a group's surveys close. The server refuses
  any range that includes codes made in the last 28 days. The file has no dates, and its rows are in code order.
- **Publishing:** Cloudflare publishes `main` when files named in its build watch paths change. Do not merge server
  changes while a cohort is open.
- **Tables:** `schema.sql`, applied by hand. It is safe to run again.

Test it on a private copy: `npm ci`, then `node tools/test_server.js` (needs Playwright's Chromium).
