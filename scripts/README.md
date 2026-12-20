# Pipelines

The map for every script here: what belongs to which pipeline, what order
things run in, and which scripts are one time backfills that should NOT be
rerun casually. Authored source data lives in `../data-src/` (precious,
committed); `scripts/` itself is code plus gitignored scratch (dotfiles) plus
the committed deep pass stores under `deep-starts/`.

**Every pipeline ends the same way:** `npm run export:native` writes the
bundled data files into the Android repo in native schema. Hand copying is
retired; if you changed data and the app should see it, run the export and
bump `APP_VERSION` in its `src/version.ts` (the export prints the reminder).

Two switches for a checkout that is not Michael's desk (a cloud session):
`FOCUS_READER_ANDROID=<path>` points the export at an Android repo that is
not at `../Focus Reader Android`, and `--only=about.json` (any of the file
names, comma separated) writes just those files. The rush covers and the
shelf need `public/covers/`, a gitignored local mirror, so `--only` is how a
checkout without it still exports the JSON data.

## 1. Curated catalog

The 988 book curated set in `src/data/curated.json`.

| Step | Command | Notes |
|---|---|---|
| 1 | `node scripts/fetch_curated_books.mjs` | **Backfill, every few months at most.** Fully OVERWRITES curated.json; steps 2 to 4 MUST rerun after it. |
| 2 | `npm run mirror:books -- --curated` | mirror any new texts |
| 3 | `node scripts/repair-curated.mjs` | swap dead editions (run AFTER mirror:books) |
| 4 | `npm run build:downloads` | refresh download counts |
| 5 | `npm run export:native` | ship to the app |

## 2. Covers and curated book text (the hot set)

Outputs are gitignored local artifacts served as Pages static assets; the
deploy guard in deploy-pages.mjs counts them before any push. Since 2026-11
the same files also live in the `focus-reader-books` bucket (`books/`,
`covers/`) and `functions/covers/[id].js` / `functions/books/[id].js` serve
them from there when a deploy lacks the static copy: after any cover or
curated-text mirror AND a deploy, run the GitHub Actions workflow "R2 hot set"
(`.github/workflows/r2-hot-set.yml`) so the bucket catches up.

- `npm run mirror:covers` → `public/covers/` (1,468 webp)
- `node scripts/classify-stamped-covers.mjs` → `src/data/stamped-covers.json`,
  the covers that carry Project Gutenberg's name (a pixel pass over the
  mirrored webp files; `--sheets=<folder>` draws contact sheets to check
  by eye). The paywall's shelf shows our generated cover for those. Rerun
  after any cover mirror, then `npm run export:native`.
- `npm run mirror:books` → `public/books/` (1,401 txt, stripped at mirror
  time by `lib/strip-gutenberg.mjs`)
- Covers for the whole catalog (~55k ids, bucket only — Pages caps a deploy
  at 20k files): GitHub Actions workflow "Covers for the long tail"
  (`.github/workflows/covers-long-tail.yml` → `scripts/mirror-covers-all.mjs`).
  Fetches from the official mirror gutenberg.pglaf.org at concurrency 4,
  same WebP as above, into `covers/<id>.webp`; resumable, re-run until it
  reports "to fetch 0". Books without a cover are listed in the bucket's
  `covers/_no-cover.json`. First full run 2026-11-10 (run 42768188504): 54,505
  covers in 55 minutes, none missing, none failed; with the 1,468 curated
  ones the bucket holds a cover for every one of the 55,973 ids the app can
  show. The Android app has to ask `COVER_BASE/<id>.webp` for long-tail ids
  too before any of this shows.

## 3. Bulk mirror and R2 (the 55,863 book long tail)

Long runs: Michael's terminal, never in a session.

| Step | Command | Notes |
|---|---|---|
| 1 | `npm run crawl:catalog` | full Gutenberg catalog crawl → `mirror/catalog.json` |
| 2 | `npm run mirror:all` | download + quality gate + strip → `mirror/books/` (~19 GB); resumable; rejects logged to `mirror/_rejected.json` |
| 3 | `node scripts/upload-r2.mjs --all` | sync into the `focus-reader-books` bucket (keys in `.r2.env` at repo root) |

After any resweep or strip fix: `node scripts/resweep-trademark.mjs` then
`node scripts/upload-r2.mjs --changed`.

## 4. Vibes

- `npm run build:vibes` rebuilds `src/data/vibes.json` from `crawl-vibes`
  era research plus curation; then `npm run export:native` (the export owns
  the native schema rename, do not hand edit).
- `node scripts/add-vibe-wordcounts.mjs` refreshes the `words` fields
  (HEAD Content-Length based; resumable cache in `.vibe-wordcounts.json`).

## 5. Story starts, scenes, and the deep pass

The precision pipeline: anchors are token indexes against the EXACT mirrored
bytes (see ../docs/BACKUP.md for why that makes backups load bearing).

| Step | Command | Notes |
|---|---|---|
| authored + verdicts | `data-src/scenes-src.json`, `data-src/story-starts-overrides.json` | precious, committed, hand + agent authored |
| build starts | `npm run build:starts` | resolves anchors → `src/data/story-starts.json`. Caution: a full rebuild moves 541 committed starts (the deep pass added scene maps after it was last built); for one new book use `node scripts/build-story-starts.mjs --id <id> --merge` |
| merge verdicts | `npm run merge:starts` | folds overrides in |
| build scenes | `npm run build:scenes` | resolves anchors → `src/data/scenes.json` |
| deep pass merge | `node scripts/merge-deep-pass.mjs <results.json>` | one funnel: updates the `deep-starts/` stores, appends to scenes-src, refreshes ../DEEP-PASS-CHECKLIST.md |
| bulk starts file | `node scripts/build-starts-bundle.mjs` | → `public/starts-v1.json` (filename IS the version, never mutate v1) |
| levels (pickup meters) | `node scripts/deep-starts/measure-levels.mjs --long` | → `deep-starts/levels.json` `{ words, language?, pace?, chapters? }` for every book with a served text (55,917: the ids in meta.json, starts-v1.json and the app's lists). Fetches each text once from the Pages site, 16 at a time over 4 processes, measures the story only, keeps only counts; about 28 minutes for the whole catalog, in a session. Resumable: one appended line per book in `deep-starts/levels-measures.jsonl`, and a rerun skips what is there. `--band` re-cuts the levels from that file without fetching; `--show=<ids>` prints a book's measures. The calibration is frozen in `deep-starts/levels-reference.json` (the 476 books the bands were cut on and the words a fifth of them use), so a book already graded never moves. No language level for plays, verse, reference works, other languages and texts too short. `chapters` is how many of the book's own chapters make parts the page can show. `pace` (1 Slow burn to 5 Gripping) comes from a whole-book read and the script never touches it. A rerun also rewrites the 428 rows the whole-book read left with both `pace` and `paceEst` (it drops the unused `paceEst`); nothing served changes. Originals (`data-src/originals/`) are read from their file, so they can be measured before a deploy. |
| serve it for every book | `node scripts/build-about-pieces.mjs` | → `public/about-v3/<n>.json`, 100 ids a piece (book 1342 is in piece 13): 791 pieces, the biggest 145 KB, each holding hook, era, voice, moods (meta.json), length, language, chapter count, `lang` when the text is not English, and pace (rated, else measured: levels.json), plus pacing, cast and parts for search-only books a model has read (`details.json`, `deep-starts/read-parts.json` from `node scripts/deep-starts/build-read-parts.mjs`). The app fetches only the piece holding the book that was picked up. **The directory name IS the version: a published piece is never changed.** A read book that is not a story also carries `ownParts` (its parts are its own chapters) and `themes`. `about-v1` (500 ids a piece) and `about-v2` (250) stay in `public/` for installs that still ask for them; the next change to served data is `about-v4` and one constant in the Android `src/services/aboutPieces.ts` (two if the piece size changes). A hook carrying the word "Gutenberg" fails the build. Then deploy, preview first. |
| a measured Pace | `node scripts/deep-starts/pace-model.mjs` then `node scripts/deep-starts/measure-levels.mjs --band` | Fits a weighted sum to the rated paces of the listed books from what is on file for every book (measures + mood tags + voice), checks it on books held back, writes `deep-starts/pace-model.json`. `--band` then writes `paceEst` for every book without a rated pace, only if the check passed its gate. Refit after a read adds rated books. |
| eras left blank | `node scripts/deep-starts/fill-eras.mjs` | one small call per listed book with no era |
| hook, voice, era, moods for a listed book with none | `node scripts/deep-starts/lean-queue.mjs` → Workflow `deep-starts/wf-listed-lean.mjs` → `node scripts/deep-starts/check-lean.mjs --all` → `node scripts/deep-starts/merge-lean.mjs` | The opening-pages pass for listed books (the prompt and fields of `wf-chunk-lean.mjs`, the opening 170 lines only). Agents write to `deep-starts/lean-results/` and run the check on their own batch. Ran once, 2026-11-28: 925 books in 24 batches, all passing on the smallest model (haiku). The books it called pure reference works are in `deep-starts/listed-reference.json`. |
| the same read for search-only books, most downloaded first | `node scripts/deep-starts/popular-queue.mjs --pages 90` → `node scripts/deep-starts/read-books.mjs --popular --count 60` (repeat) → `node scripts/deep-starts/build-listed-chunk.mjs` → `node scripts/merge-deep-pass.mjs <the file it prints>` → `node scripts/deep-starts/build-read-parts.mjs` → `node scripts/build-about-pieces.mjs` under a NEW version name → deploy → the app's `ABOUT_DIR` | Ran 2026-12-01 over the 500 most downloaded search-only books that have a Language level, are in English, are under 600,000 words and had not been read: 498 passed the checks (187 stories; 311 books that are not stories, 134 of them keeping their own chapters), about 145 million tokens, about 90 minutes. `popular-queue.mjs` fetches the ranking the app's search uses (gutendex.com, 32 books a page, about a minute a page; a rerun fetches only pages it lacks) into `deep-starts/popular.json`. `deep-queue.mjs --popular` takes the ranking's pages from the first up to the first one missing, fetches each text once from the Pages site into `mirror/books/` (ignored), and gives up on a book two runs could not get past the checks (`deep-work/<id>/tries`). The ledger is `deep-starts/search-deep.json`. Results reach the phone only through the served pieces, so each such run needs a new piece version (the row above). |
| parts, pacing, pace, cast for a listed book (a whole-book read) | `node scripts/deep-starts/read-books.mjs --count 150` → `node scripts/deep-starts/build-listed-chunk.mjs` → `node scripts/merge-deep-pass.mjs <the file it prints>` → `npm run build:scenes` → `npm run export:native -- --only=scenes.json,about.json` | The deep pass for listed books with no authored parts, most downloaded first, then the vibe shelf books. Ran 2026-11-28 to 2026-11-30 over all 924 such books: 412 stories, 512 books that are not stories (249 of them keeping their own chapters, 17 reference works left with no parts). Needs `public/books/` (`node scripts/fetch-data-plane.mjs`) and the `claude` CLI. Each book is cut into segments of about 240 KB; a reader (haiku) takes each segment and leaves notes, an editor (sonnet) composes the book from the notes. **Use `read-books.mjs`, not the workflow**: it makes ONE call per segment (the text goes in with the instructions, the reader names the numbered paragraph each beat starts on, and the script cuts the anchor from the served text), about 85,000 tokens a segment and 150 books in 15 to 30 minutes. The workflow form (`deep-queue.mjs \| split-chunk.mjs 8`, then one run of `wf-listed-deep.mjs` per line) did the first 250 books and is kept as the record of them; its readers took eleven turns each and cost about nine times as much. `deep-starts/check-deep.mjs` checks every anchor against the served text (inside its segment, in reading order) before anything is gathered, and `build:scenes` resolves them again. A book that is not a story keeps its own chapters as its parts, each with a plain `note`, and has no cast; pure reference works are not read through. The pace goes to `levels.json`. `deep-starts/listed-deep.json` is the ledger (a story or not, authored parts or its own chapters), and how a resumed run knows where to go on: `deep-queue.mjs --left`, and `--requeue` after a run was cut short (reader notes already made are kept). Working files are in `deep-starts/deep-work/` (ignored). |
| ship | `npm run export:native` | scenes + starts + about into the app |

**What the app says about a book** (`about.json`, the Android pickup page: the
page a held book opens to). The export builds it straight from the deep pass
stores, for the bundled books only: hook, era, narrative voice and mood tags
from `deep-starts/meta.json`; pacing, cast and themes from
`deep-starts/details.json`; word count, language level and pace from
`deep-starts/levels.json` (not the content notes: many name a twist or an
ending, so they need a spoiler pass before any page shows them). No build step of its own: merge a deep pass
round, run the export. Every listed book has an entry (hook, era, voice,
moods, length, language); pacing, pace, cast and authored parts are there
for the books a whole-book read has reached. The export refuses to write if
any of it carries the word "Gutenberg". Every other book the app can reach
gets its hook, era, voice, moods, length, language and chapter count from the
served pieces (`about-v1`, the row above); the bundled entries win.

The page shows a book's own chapters as its parts only where the parser's
confidence is high AND the list holds up (`partStarts`: no contents pages, no
list with most of the book in one part, none that starts late). That function
lives twice: in the Android `src/open/pickup.ts` (what the page runs on the
parsed text) and in `measure-levels.mjs` (what counts `chapters` ahead of
time, so the page can hold the block's place). Change them together, and ship
a new about version if the counts move. The Android `chapterDetection.ts` and
the readable bounds in its `textProcessing.ts` must stay the same as
`src/utils/` here for those counts to agree.

`build:scenes` and the deep pass checks match anchors through
`lib/anchor-finder.mjs`: one normalised stream per book, the same answers as
the per-anchor matcher in build-story-starts.mjs.

Deep pass tooling lives in `deep-starts/` (wf-chunk, collect-journal,
merge-redo and friends, committed together with the stores they produced).
`deep-pass-verify-batches.mjs`, `apply-deep-pass-verdicts.mjs`, and
`harvest-deep-pass.mjs` drive the verification rounds; if another round ever
runs, persist the verdicts JSON next to the chunk (audit D21 note).

## 6. Narration (voice audio for the shelf)

Full design and desk runbook: `../docs/narration-plan.md`. Synthesis is a
LONG RUN: Michael's terminal, never a session. One-time venv setup lives in
`narration/requirements.txt` (plus system `espeak-ng` and `ffmpeg`).

| Step | Command | Notes |
|---|---|---|
| plan + leftover gate | `node scripts/narration/plan.mjs --ids=84,1342,14838` | needs `public/books/` mirrored; excluded books land in the checklist |
| audition voices | `python scripts/narration/synth.py --sample` | then lock each persona's pack in `narration/voices.json` |
| chapter listen test | `python scripts/narration/synth.py --chapter-test --ids=84` | one chapter × all personas → `work/_samples/` WAVs; the go/no-go before a full run |
| synthesize | `python scripts/narration/synth.py --ids=… --voices=marlowe,rowan,hazel` | resumable; overnight on CPU, minutes on GPU |
| align + encode | `node scripts/narration/finish.mjs --ids=… --voices=…` | hard rails; Opus segments + timing-v1.json |
| verify | `node scripts/narration/verify.mjs --ids=… --voices=…` | independent re-check; `--deep` re-transcribes spot windows |
| manifest + ledger | `node scripts/narration/build-manifest.mjs && node scripts/narration/build-narration-checklist.mjs` | → `public/narration-v1.json`, ../NARRATION-CHECKLIST.md |
| upload | `node scripts/upload-audio-r2.mjs --ids=…` | then `node scripts/backup-r2.mjs`, then deploy |

Contract tests (no Kokoro needed): `node scripts/narration/test-narration.mjs`
and `node scripts/test-audio-function.mjs`.

The Android app's intro tutorial has a voice track too, but it ships INSIDE
the app rather than through R2 and the manifest: the Android repo's
`node scripts/build-intro-narration.mjs` runs this same plan → synth →
finish → verify chain over the intro text (work dir `narration/work/intro/`,
ignored like the rest) and copies the verified output into that repo. Nothing
here needs committing for it; build-manifest.mjs skips the non-numeric id.

## 7. Key-idea summaries (the Key Ideas shelf)

Short, own-words cards for best-selling self-help titles (in copyright) plus
a few public-domain ones, shipped as very short "books". The contract is
`scripts/summaries/lib.mjs`; the legal shape it enforces is in ../LEGAL.md.
Ids are 800001 upward, assigned once in `data-src/summaries-src.json` and
never reused. Step 1 needs `ANTHROPIC_API_KEY` (Claude Opus 5.5, roughly
$0.20 a title, half on the Batch API); everything else is offline.

| Step | Command | Notes |
|---|---|---|
| 0 | `data-src/summaries-src.json` | the title list (authored; append new titles, never renumber). An entry's `vibe` (a vibe page key, such as `levelheads`) is the page the app lists it on; with none it is found by search only. Titles never go on the app's front page (Michael, 2026-12-19) |
| 1 | `npm run summaries:generate -- --pilot=5` (or `--ids=…`, `--all`, `--batch`) | two model runs per title → `scripts/summaries/work/<id>/run-*.json` (resumable). Public-domain titles are fed their full stripped text and never written from memory |
| 2 | `npm run summaries:verify -- --ids=…` | mechanical gates + cross-run consensus → `data-src/summaries/<id>.json` and `../SUMMARIES-CHECKLIST.md`, the hard-copy spot-check list. Set `"checked": true` in a card file once a title is checked; verify then leaves it alone, as it does a card file whose run files are gone (work/ is scratch), so a fresh clone cannot wipe verified cards |
| 3 | `npm run summaries:build` (`-- --hide=800003` pulls a title) | renders `public/summaries/<id>.txt`, writes `public/summaries-v1.json` (served with a short cache: the kill switch) and `src/data/summaries.json` |
| 3b | `data-src/summaries-long/<id>.json` (authored, optional) | the long read: sections of plain paragraphs, up to 4,500 words, same rules as the cards except length (`lib.mjs` `checkLong`, ../LEGAL.md). When it exists, step 3 serves it as the title's text (manifest `form: "long"`) and the cards stay as the short form. A long read that breaks a rule stops the build by name. Delete the file and rebuild to serve the cards again. Optional extras for the app's book page: a `note` under every section (one line, at most 20 words; all or none) and a `page` (`hook`, `era`, `tags` from the twelve moods, `pacing`, `themes`, and `language`/`pace` 1 to 5 only when measured by `deep-starts/measure-levels.mjs` or `pace-model.mjs`, with `measured` saying how; `checkPage`). The build adds `page` and `parts` (each section's start word, title and note, in the reader's own tokens) to the manifest, and the app shows them as the book page and the reader's parts list |
| 4 | `npm run export:native` | ships `summaries.json` to the app |
| 5 | deploy first, then dispatch the Narration batch workflow with `ids=800112` | a summary is a numeric-id book to the narration pipeline. The workflow reads `/summaries/<id>.txt` for ids 800001 to 899999 (`narration/ci/text-url.sh`), so the title must be live before the run. Local check: `node scripts/narration/plan.mjs --ids=800112 --text-dir=public/summaries`. The voice is made from the exact text: change a narrated title's text and it must be narrated again; pulling it (`--hide`) should also drop it from narration (`build-manifest.mjs --drop=<id>/<voice>`) |

Contract test, no network and no key: `npm run summaries:test`. It runs the
three scripts in mock mode and the narration planner over a rendered text.
Deploys: `deploy-pages.mjs` runs the build step itself (the texts are not
committed), then requires `summaries-v1.json` and the text of every title on
the shelf in the build, and reads each back from the deployed site.

## Legal toolkit (read ../LEGAL.md first)

- `lib/strip-gutenberg.mjs`, THE canonical strip, imported by both mirror scripts
- `check-strip-sync.mjs`, verifies every strip copy agrees (run after touching any)
- `resweep-trademark.mjs`, cleans stored files after a strip fix

### Withdrawn titles and our own texts

- `data-src/withdrawn.json`, books we must never bundle or serve because
  their text is still under copyright (5 since 2026-12-14: #79, #2488, #5200,
  #34318, #34323). Every generator skips them (`lib/withdrawn.mjs`), the three
  serving functions 404 them (each keeps an inline copy of the list), and the
  Android app gets `src/data/withdrawn.ts` from `export-native.mjs`: it never
  downloads them and live search never offers them.
- `data-src/originals/`, texts we made ourselves, under ids from 9000001 up
  (never a Gutenberg id). 9000002 is our translation of Kafka's
  Metamorphosis from the German, replacing #5200; like Hagakure (9000001,
  kept in `data-src/hagakure-src.json`) its text is bundled in the Android
  app. See the folder's README.
- `node scripts/withdraw-titles.mjs` prunes the listed ids from the committed
  data and prints the rebuilds to run next; `--check` (with
  `FOCUS_READER_ANDROID` in a session) proves nothing withdrawn is left in
  either repo and every original is wired in. Adding an id: list it in
  withdrawn.json and in the three functions, run the tool, follow its steps,
  then deploy and purge the id's files from both R2 buckets. Old Pages
  deployments still serve their own copies at their
  `https://<hash>.focus-reader-48z.pages.dev` addresses until they are
  deleted (Cloudflare dashboard, or the Pages API), so delete the ones built
  before the withdrawal; that gives up rolling back to them.

## Deploy and QA

- `node scripts/deploy-pages.mjs` (`--preview` for a non production URL);
  content guard counts come from `deploy-manifest.json`. After the upload it
  reads every `mustExist` file back from the site it deployed and compares
  it with the build, so a preview run proves a new static file loads. In a
  session, deploy through the GitHub Actions workflow "Deploy Pages"
  (`preview: true` on the branch first, then on master)
- `.github/workflows/r2-hot-set.yml`, copies the static hot set into the
  bucket (never overwrites, reads back); `test-covers-function.mjs` and
  `test-audio-function.mjs`, contract tests for the R2 doors
- `test-bounds.mjs` (`npm test`), readable bounds integration test
- `build-parity-viewer.mjs`, the parity pack viewer

## One time backfills, do not rerun casually

`fetch_curated_books.mjs` (overwrites curated.json), `repair-curated.mjs`,
`add-curated-downloads.mjs`, `build-scene-labels.mjs`,
`segment-books-local.mjs` (local heuristic scenes, superseded by the deep
pass), `deep-starts-night.mjs` / `deep-starts-pass.mjs` / `merge-recap-night.mjs`
/ `merge-snippets.mjs` / `harvest-deep-pass.mjs` (the finished deep pass
grind), `fetch_curated_books.mjs`. When in doubt, read the script header;
every script states its own contract.
