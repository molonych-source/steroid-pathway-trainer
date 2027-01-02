# Steroid Pathway Trainer

A single-page study game for adrenal steroidogenesis and congenital adrenal
hyperplasia: rebuild the pathway from memory, then break it one enzyme at a time.

A study aid for clinicians and trainees. Not clinical guidance.

## What is here

- `index.html`: the whole game. It has no build step and no dependencies, and
  it works offline when opened as a file.
- `study.html`: the page research participants start from.
- `server/`: the study server on Cloudflare. See `server/README.md`.
- `supabase_setup.sql` and `supabase_study_setup.sql`: the earlier database,
  which the page no longer uses. Kept until that project is retired.

## Saving

There are no accounts. Progress stays in the player's own browser. Research
participants get a random study code, and the page saves their progress and
active time under it on the study server, at the address set by `STUDY_API` in
`index.html`.

People trying out the game open it with `?tester=1`. They get a code that starts
with TEST and the same saving, in a separate database. Nothing they do reaches
the study records.

## Source of truth

This repository is the only copy. Edit `index.html` here, commit, and push to
`main`; the GitHub Actions workflow in `.github/workflows/pages.yml` publishes
it to GitHub Pages within a minute.

- `assets/`: the logo as SVG and PNG.
- `preview.png` and `icon-180.png`: the link preview card and home-screen icon.
- `tools/make_images.py`: regenerates the logo, preview card and icon.
- `tools/check_live.py`: check of the published site and its link to the study
  server.
- `tools/test_server.js`: tests the study server and the game on a local copy.
- `tools/test_tester.js`: tests that tester records and study records stay apart.
- `googlea06cf89ef8c2e172.html`: proves site ownership to Google. Keep it.

## Sources

Endotext, Congenital Adrenal Hyperplasia (Speiser and White); the Wikimedia
Commons diagram File:Steroidogenesis.svg; PubChem for structures; and the
papers listed in the page footer.
