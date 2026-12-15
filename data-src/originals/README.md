# Originals: book texts that are ours, not Gutenberg's

Most of what the app serves is a Project Gutenberg text, stripped of the
Gutenberg name (LEGAL.md). A few books are our own texts instead, kept here as
`<id>.txt` and registered in `originals.json`. Today there is one here,
Metamorphosis (9000002). Our other own text, Hagakure (9000001), is kept
differently: its source and readings are in `data-src/hagakure-src.json`, its
text is bundled in the Android app and served from the data plane like any
other book, and it is not listed in this folder.

## 9000002: Metamorphosis (Franz Kafka), a new translation

Why it exists: the English Metamorphosis we used to serve, Gutenberg 5200, is
David Wyllie's 2002 translation, which is still under copyright (Gutenberg's
own record page says so; `data-src/rights-src.json`). No public-domain English
translation exists either: the earliest ones (Jolas, Lloyd, the Muirs) date
from 1936 to 1948. Kafka's German, though, is public domain everywhere (he
died in 1924). So 5200 was withdrawn (`data-src/withdrawn.json`) and this
translation replaces it.

How it was made (2026-12-14, in a Claude Code session):

- Source: *Die Verwandlung*, Kurt Wolff Verlag, Leipzig, 1917 printing, as
  transcribed in Gutenberg ebook 22367 (fetched, stripped, split at its three
  parts).
- A shared style sheet (`9000002.style.md`) fixed the register and the
  glossary first, so parallel translators stayed consistent.
- Six model translators each translated one piece directly from the German,
  paragraph for paragraph (97 paragraphs). They were told not to consult or
  imitate any published translation and had no network access.
- An independent reviewer per part checked every sentence against the German
  and made 25 corrections; a final editor made 9 consistency edits.
- Independence check against the Wyllie text, run after translation (the
  translators never saw it): every passage sharing a run of 11 or more words
  with it (55 places, mostly plain sentences any literal translator would
  write the same way) was re-expressed and re-checked against the German. Final
  figures: 0.18% of 10-word sequences and 0.02% of 12-word sequences appear in
  Wyllie; no run of 11 or more words inside a paragraph matches.

Licence: decide before marketing it as ours. A machine-made translation likely
carries no copyright in the US; dedicating it to the public domain (CC0) would
keep the app's About line ("works in the public domain") true.

## Rules

- The served bytes of an original never change under the same id. Phones keep
  book text forever and the site serves it as immutable, so a corrected text
  ships under a NEW id, and the old id goes into `withdrawn.json` with
  `replacedBy`. `stageOriginals()` refuses a staged copy that differs.
- Ids start at 9000001 and stay numeric: the covers and audio functions and
  the data-plane scripts accept digits only, and Gutenberg's own numbering is
  nowhere near. 9000001 is Hagakure and 9000002 is Metamorphosis; the next
  free id is 9000003. Check both this folder and the catalog before taking one.
- No gutenberg.org URL anywhere in an original's entries. Its `textUrl` points
  at our site, so the app's live-Gutenberg fallback can never fetch someone
  else's edition.
- The text must not contain "Project Gutenberg", "produced by" or "this
  ebook" (the app's strip drops such lines, and the narration gate refuses
  the word).

## How an original reaches the app

1. `<id>.txt` here plus an entry in `originals.json`.
2. `node scripts/withdraw-titles.mjs` adds its catalog entry to
   `src/data/curated.json` (and, when it `replaces` a withdrawn book, takes
   that book's place in curated and on its vibe shelves) and adds the id to
   `scripts/deploy-data-plane.json`. List the shelves in the entry's `vibes`
   (`[{ "key", "shelf" }]`): build-vibes.mjs only knows Gutendex ids, so a
   vibes rebuild drops an original, and withdraw-titles puts it back on
   those shelves at its download rank (`--check` reports it missing).
3. `scripts/lib/withdrawn.mjs` `stageOriginals()` copies the text into
   `public/books/` (fetch-data-plane.mjs and deploy-pages.mjs call it).
   build-scenes, build-story-starts, measure-levels and add-vibe-wordcounts
   read the text from here directly, so they work without that copy.
4. A scene map in `data-src/scenes-src.json` with anchors cut from THIS text
   (start each anchor on the part's first word),
   then `npm run build:scenes`, then
   `node scripts/build-story-starts.mjs --id <id> --merge`.
5. Bundle the text in the Android app (`src/data/bundled-books/<id>.json`,
   `{ id, title, author, text }` with the text from here byte for byte, and
   a case in `src/bundledBooks.ts`), so the book opens without the server,
   as Hagakure does.
6. `npm run export:native`, then the app's OTA. The site picks up the served
   copy at its next deploy (preview first).
