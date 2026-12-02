# Serving topology

The one page that describes how book data reaches installed apps. Everything
here was previously reconstructable only from wrangler.toml comments, the
function's comments, and commit messages.

```
Android app (src/config.ts: SERVING_ORIGIN)
  │
  ▼
Cloudflare Pages project "focus-reader"  →  https://focus-reader-48z.pages.dev
  │  production branch: main (deploy script targets it explicitly)
  │  preview: any other branch name (deploy --preview uses audit-preview)
  │
  ├── static assets (dist/, max 20k files — why the long tail is NOT here)
  │     /books/<id>.txt      1,401 curated texts (hot set; a CACHE of the bucket)
  │     /covers/<id>.webp    1,468 covers (same)
  │     /starts-v1.json      54,525 deep-catalog story starts (filename IS the version)
  │     /narration-v1.json   which books have narration, by voice (same contract)
  │     /about-v4/<n>.json   the same, fourth version (2026-12-02), 100 ids a piece:
  │                          the page check's fixes (spoilers, wrong facts, part
  │                          titles that did not match their text) and the next
  │                          search-only books read. The app needs ABOUT_DIR bumped
  │                          to ask for it
  │     /about-v3/<n>.json   the same, third version (2026-12-01), 100 ids a piece
  │                          (book 1342 is in piece 13): adds parts, pacing and cast
  │                          (or, for a book that is not a story, its own chapters
  │                          with a plain line each and its themes) for the 498
  │                          most downloaded search-only books a model read.
  │                          The app asks for this one from v0.9.60
  │     /about-v2/<n>.json   the same, second version (2026-12-01): adds a Language
  │                          level for verse and plays, a measured Pace, "not in
  │                          English", and chapter counts from the fixed chapter
  │                          finder, and parts, pacing and cast for search-only books a
  │                          model has read. 250 ids a piece (book 1342 is in piece 5).
  │                          about-v1 and about-v2 stay for installs that still ask for them
  │     /about-v1/<n>.json   what the pickup page says about each book (hook, era,
  │                          voice, moods, length, language, chapter count), in
  │                          pieces of 500 ids: book 1342 is in piece 2. The
  │                          directory name IS the version (same contract)
  │     caching + CORS: public/_headers
  │
  ├── Pages Function  functions/books/[id].js
  │     static asset first (ASSETS.fetch, SPA-fallback content sniff),
  │     else R2 bucket "focus-reader-books" key books/<id>.txt
  │     sets immutable cache + Access-Control-Allow-Origin on R2 responses
  │
  ├── Pages Function  functions/covers/[id].js   (added 2026-11)
  │     same ladder for covers: static first, else key covers/<id>.webp
  │
  └── Pages Function  functions/audio/[[path]].js
        /audio/<id>/<voice>/seg-NNN.opus and .../timing-v1.json from the
        same bucket's audio/ prefix; strict path shape, no Range (the app
        downloads whole segments to disk, then plays locally)

R2 bucket "focus-reader-books"  (binding BOOKS in wrangler.toml) — the ONE
place that holds everything the app can ask for:
  books/<id>.txt                 55,863 long-tail texts (~19 GB) + the 1,401
                                 curated texts (54 of them exist nowhere else
                                 in the mirror: the bulk quality gate rejected
                                 them, they were served statically all along)
  covers/<id>.webp               55,973 covers: the 1,468 curated ones plus
                                 54,505 for the long tail (2026-11-10, from the
                                 official mirror gutenberg.pglaf.org; every id
                                 in starts-v1 + curated + vibes has one)
  audio/<id>/<voice>/…           narration segments + timing
  uploaded via scripts/upload-r2.mjs, scripts/upload-audio-r2.mjs and
  .github/workflows/r2-hot-set.yml (keys in .r2.env at repo root / repo secrets)
  rebuild source: mirror/books + scripts/narration/work on Michael's machine
  (backup: docs/BACKUP.md; backup-r2.mjs covers books, covers, and audio)
```

Why the static copy stays even though the bucket has everything: a static
answer costs no R2 read, and a deploy that misses a static cover or text no
longer deletes it from production (the door answers from the bucket).

**It does not make those requests free (checked against Cloudflare's docs,
2026-12-02).** Once a project has Functions, a request on a Function's route
invokes the Function even when a static file sits at that path; the
Function's `ASSETS.fetch` is what serves the static copy. Pages counts a
request as static, and so free and unlimited, only "when it does not invoke
Functions". `functions/books/[id].js` and `functions/covers/[id].js` own every
`/books/*` and `/covers/*` path, so every book open and every cover on every
shelf paint is a Functions request, billed as a Workers request: on the
Workers Free plan, 100,000 a day across the account, reset at midnight UTC.
A shelf paints dozens of covers, so a few thousand active readers a day can
reach it.

What happens past the quota is a dashboard setting (Pages project → Settings
→ Runtime → Fail open / closed): "fail open" keeps serving static assets as
if the Functions were not there (the hot set and the JSON files work, the
long tail and narration audio do not); "fail closed" returns an error page.
The docs do not say which is the default, so check it.

Fixes, cheapest first, before the first public APK:

1. Workers Paid, $5 a month for the account: 10 million requests a month
   included, then $0.30 a million, and no daily cap. Static stays free.
2. Set "fail open" either way, so the hot set survives a bad day.
3. Only if the bill matters later: serve the hot set from a path no Function
   owns (for example `/static/books/<id>.txt`) and have the app ask there
   first. `_routes.json` cannot exclude the 1,401 static ids one by one: it
   allows 100 rules in all, with trailing wildcards. That is an app change,
   so it belongs with the custom domain change below.

## The three URLs shipped inside APKs

`Focus Reader Android/src/config.ts` is the single owner: BOOK_BASE,
COVER_BASE, STARTS_URL, all derived from SERVING_ORIGIN. Before the first
public APK, front the Pages project with a custom domain we own and change
SERVING_ORIGIN once (installed apps cannot be re-pointed afterward).

## Operations

| Task | Command |
|---|---|
| Deploy (production) | `npm run deploy` (guarded: refuses without books/covers/starts in dist) |
| Deploy (preview) | `node scripts/deploy-pages.mjs --preview` |
| Upload new/changed long-tail books | `npm run upload:r2 -- --changed` (or `--all`, `--ids=`) |
| Put the static hot set (curated texts + covers) into the bucket too | GitHub Actions → "R2 hot set" (`.github/workflows/r2-hot-set.yml`; fetches production, copies with `--ignore-existing`, reads back) |
| Upload finished narration audio | `node scripts/upload-audio-r2.mjs --ids=…` (then `node scripts/backup-r2.mjs`) |
| Re-verify strip copies | `npm run check:strip` |

Every production deploy replaces the whole static surface for installed
apps; that is why the content guard exists and why infra changes should go
through a preview deploy first.
