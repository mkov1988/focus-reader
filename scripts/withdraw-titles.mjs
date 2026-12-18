/**
 * Apply the two hand-kept id lists to the committed data, and check that
 * nothing we must not ship is left anywhere:
 *
 *   data-src/withdrawn.json            ids we must never bundle or serve
 *                                      (their text is still under copyright)
 *   data-src/originals/originals.json  our own texts, not from Gutenberg
 *
 *   node scripts/withdraw-titles.mjs           apply (idempotent), then print the next steps
 *   node scripts/withdraw-titles.mjs --check   verify only; exit 1 on any leftover
 *
 * Why a tool and not a generator rerun: curated.json and vibes.json come from
 * Gutendex refreshes that are not safe to rerun (a refetch reshuffles hundreds
 * of books), and story-starts.json is no longer what a full build:starts
 * produces (the 2026-11 deep pass added scene maps after it was built; a full
 * rebuild would move 541 books' opening points). So withdrawal is a surgical,
 * scripted prune of exactly the listed ids, and the generators themselves skip
 * the listed ids so no later refresh brings one back (scripts/lib/withdrawn.mjs).
 *
 * What apply does, per file (each keeps its own JSON formatting; a file that
 * would not round-trip byte for byte is refused rather than reformatted):
 *   src/data/curated.json          drop withdrawn entries; an original that
 *                                  `replaces` one takes its slot; any other
 *                                  original is appended
 *   src/data/vibes.json            same, on hero rows and shelves; an
 *                                  original also goes back on every shelf
 *                                  its `vibes` list in originals.json names
 *                                  (at its download rank) when a vibes
 *                                  rebuild has dropped it
 *   src/data/rush-covers.json      drop from open, slam, pool, shelfSkip
 *   src/data/stamped-covers.json   drop from ids and reasons
 *   src/data/story-starts.json     drop keys (an original's start comes from
 *                                  build-story-starts.mjs --id <id> --merge)
 *   data-src/scenes-src.json       drop keys
 *   data-src/story-starts-overrides.json  drop keys
 *   data-src/modernity-src.json    drop works that use a withdrawn edition
 *   scripts/deploy-data-plane.json drop books and covers; add originals' books
 *   public/books, public/covers    delete the withdrawn ids' local files
 *
 * --check also reads the built and served files (scenes.json, modernity.json,
 * modernity-v1.json, narration-v1.json), the inline lists in functions/, and
 * the Android repo's bundled data when it is found (FOCUS_READER_ANDROID, else
 * ../Focus Reader Android, else ../focus-reader-android), including its
 * generated src/data/withdrawn.ts list.
 *
 * Left alone on purpose: public/about-v1, about-v2 and about-v3. Their entries
 * for withdrawn ids are our own short descriptions (hook, era, cast), never the
 * book's text, and a published piece is never changed in place (the directory
 * name is the version). build-about-pieces.mjs skips withdrawn ids, so the next
 * about version leaves them out.
 */
import { readFileSync, writeFileSync, existsSync, unlinkSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WITHDRAWN, WITHDRAWN_INFO, ORIGINALS, ORIGINAL_IDS, originalTextPath } from './lib/withdrawn.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECK = process.argv.includes('--check');
// The serving origin (the Android app's src/config.ts SERVING_ORIGIN; also
// fetch-data-plane.mjs's default BOOK_BASE).
const ORIGIN = 'https://focus-reader-48z.pages.dev';

const rel = (p) => path.relative(ROOT, p);
const findings = [];
const changes = [];

// ── JSON files that keep their own formatting ────────────────────────────────
function loadJson(file) {
    const raw = readFileSync(file, 'utf8');
    const data = JSON.parse(raw);
    const m = raw.match(/^[[{]\n( +)/);
    const fmt = { indent: m ? m[1].length : 0, newline: raw.endsWith('\n') };
    const ser = (d) => JSON.stringify(d, null, fmt.indent || undefined) + (fmt.newline ? '\n' : '');
    if (ser(data) !== raw) throw new Error(`${rel(file)} does not round-trip with indent ${fmt.indent}; refusing to rewrite it (fix the tool's formatting first).`);
    return { data, raw, ser };
}
function saveJson(file, doc, data, what) {
    const out = doc.ser(data);
    if (out === doc.raw) return;
    if (!CHECK) writeFileSync(file, out);
    changes.push(`${rel(file)}: ${what}`);
}

const words = (id) => readFileSync(originalTextPath(id), 'utf8').split(/\s+/).filter(Boolean).length;
const replacementFor = (wid) => [...ORIGINAL_IDS].find((o) => ORIGINALS[o].replaces === String(wid)) ?? null;
const curatedEntry = (id) => ({
    id,
    title: ORIGINALS[id].title,
    author: ORIGINALS[id].author,
    textUrl: `${ORIGIN}/books/${id}.txt`,
    downloadCount: ORIGINALS[id].downloadCount,
});
const vibeEntry = (id) => ({ ...curatedEntry(id), words: words(id) });

/** Replace withdrawn books in a list (an original that replaces one takes its
 *  slot unless already present), returning the new list and what changed. */
function swapList(list, makeEntry) {
    const present = new Set(list.map((b) => String(b.id)));
    const out = [];
    const notes = [];
    for (const b of list) {
        const id = String(b.id);
        if (!WITHDRAWN.has(id)) { out.push(b); continue; }
        const r = replacementFor(id);
        if (r && !present.has(r)) { out.push(makeEntry(r)); present.add(r); notes.push(`${id} -> ${r}`); }
        else notes.push(`-${id}`);
    }
    return { out, notes };
}

// ── curated.json ─────────────────────────────────────────────────────────────
{
    const file = path.join(ROOT, 'src/data/curated.json');
    const doc = loadJson(file);
    const { out, notes } = swapList(doc.data, curatedEntry);
    const have = new Set(out.map((b) => String(b.id)));
    for (const id of ORIGINAL_IDS) if (!have.has(id)) { out.push(curatedEntry(id)); notes.push(`+${id}`); }
    saveJson(file, doc, out, notes.join(', '));
}

// ── vibes.json ───────────────────────────────────────────────────────────────
{
    const file = path.join(ROOT, 'src/data/vibes.json');
    const doc = loadJson(file);
    const notes = [];
    const next = doc.data.map((v) => {
        const hero = swapList(v.hero ?? [], vibeEntry);
        notes.push(...hero.notes.map((n) => `${v.key} hero ${n}`));
        const shelves = (v.shelves ?? []).map((s) => {
            const r = swapList(s.books ?? [], vibeEntry);
            notes.push(...r.notes.map((n) => `${v.key}/${s.title} ${n}`));
            let books = r.out;
            // build-vibes.mjs only knows Gutendex ids, so a rebuild drops an
            // original from its shelf: put it back where its downloads rank it.
            for (const id of ORIGINAL_IDS) {
                const placed = (ORIGINALS[id].vibes ?? []).some((p) => p.key === v.key && p.shelf === s.title);
                if (!placed || books.some((b) => String(b.id) === id)) continue;
                const at = books.findIndex((b) => (b.downloadCount ?? 0) < (ORIGINALS[id].downloadCount ?? 0));
                books = at < 0 ? [...books, vibeEntry(id)] : [...books.slice(0, at), vibeEntry(id), ...books.slice(at)];
                notes.push(`${v.key}/${s.title} +${id}`);
            }
            return { ...s, books };
        });
        return { ...v, hero: hero.out, shelves };
    });
    for (const id of ORIGINAL_IDS) {
        for (const p of ORIGINALS[id].vibes ?? []) {
            const shelf = next.find((v) => v.key === p.key)?.shelves?.find((s) => s.title === p.shelf);
            if (!shelf) findings.push(`original ${id}: originals.json names vibe shelf ${p.key}/${p.shelf}, which src/data/vibes.json does not have`);
        }
    }
    saveJson(file, doc, next, notes.join(', '));
}

// ── rush-covers.json, stamped-covers.json ────────────────────────────────────
{
    const file = path.join(ROOT, 'src/data/rush-covers.json');
    const doc = loadJson(file);
    const next = { ...doc.data };
    const notes = [];
    for (const k of ['open', 'slam', 'pool', 'shelfSkip']) {
        if (!Array.isArray(next[k])) continue;
        const kept = next[k].filter((id) => !WITHDRAWN.has(String(id)));
        if (kept.length !== next[k].length) notes.push(`${k} -${next[k].filter((id) => WITHDRAWN.has(String(id))).join(',')}`);
        next[k] = kept;
    }
    saveJson(file, doc, next, notes.join(', '));
}
{
    const file = path.join(ROOT, 'src/data/stamped-covers.json');
    const doc = loadJson(file);
    const gone = doc.data.ids.filter((id) => WITHDRAWN.has(String(id)));
    const reasons = Object.fromEntries(Object.entries(doc.data.reasons).filter(([id]) => !WITHDRAWN.has(id)));
    saveJson(file, doc, { ...doc.data, ids: doc.data.ids.filter((id) => !WITHDRAWN.has(String(id))), reasons }, `-${gone.join(',')}`);
}

// ── keyed maps: story starts, scene sources, overrides ───────────────────────
for (const f of ['src/data/story-starts.json', 'data-src/scenes-src.json', 'data-src/story-starts-overrides.json']) {
    const file = path.join(ROOT, f);
    const doc = loadJson(file);
    const gone = Object.keys(doc.data).filter((k) => WITHDRAWN.has(k));
    const next = Object.fromEntries(Object.entries(doc.data).filter(([k]) => !WITHDRAWN.has(k)));
    saveJson(file, doc, next, `-${gone.join(',')}`);
}

// ── modernity source: works built on a withdrawn edition ─────────────────────
{
    const file = path.join(ROOT, 'data-src/modernity-src.json');
    const doc = loadJson(file);
    const usesWithdrawn = (w) => w && typeof w === 'object' && [w.primaryId, ...(w.ids ?? [])].some((id) => id != null && WITHDRAWN.has(String(id)));
    const gone = Object.keys(doc.data).filter((k) => usesWithdrawn(doc.data[k]));
    const next = Object.fromEntries(Object.entries(doc.data).filter(([k]) => !gone.includes(k)));
    saveJson(file, doc, next, `-${gone.join(',')}`);
}

// ── the static data plane a deploy must carry ────────────────────────────────
{
    const file = path.join(ROOT, 'scripts/deploy-data-plane.json');
    const doc = loadJson(file);
    const num = (a) => [...new Set(a)].map(String).sort((x, y) => Number(x) - Number(y));
    const books = num([...doc.data.books.filter((id) => !WITHDRAWN.has(String(id))), ...ORIGINAL_IDS]);
    const covers = doc.data.covers.filter((id) => !WITHDRAWN.has(String(id)));
    const notes = [];
    const droppedB = doc.data.books.filter((id) => WITHDRAWN.has(String(id)));
    const droppedC = doc.data.covers.filter((id) => WITHDRAWN.has(String(id)));
    const addedB = [...ORIGINAL_IDS].filter((id) => !doc.data.books.map(String).includes(id));
    if (droppedB.length) notes.push(`books -${droppedB.join(',')}`);
    if (addedB.length) notes.push(`books +${addedB.join(',')}`);
    if (droppedC.length) notes.push(`covers -${droppedC.join(',')}`);
    saveJson(file, doc, { ...doc.data, books, covers }, notes.join(', '));
}

// ── local served artifacts ───────────────────────────────────────────────────
for (const [dir, ext] of [['public/books', '.txt'], ['public/covers', '.webp']]) {
    for (const id of WITHDRAWN) {
        const f = path.join(ROOT, dir, `${id}${ext}`);
        if (!existsSync(f)) continue;
        if (!CHECK) unlinkSync(f);
        changes.push(`${dir}/${id}${ext}: deleted`);
    }
}

// ── check-only: built, served and shipped surfaces ───────────────────────────
function scanKeys(label, obj) {
    const hit = Object.keys(obj ?? {}).filter((k) => WITHDRAWN.has(k));
    if (hit.length) findings.push(`${label}: ${hit.join(', ')}`);
}
function scanIds(label, value) {
    const hit = new Set();
    const walk = (v) => {
        if (Array.isArray(v)) v.forEach(walk);
        else if (v && typeof v === 'object') {
            for (const [k, x] of Object.entries(v)) {
                if ((k === 'id' || k === 'primaryId') && WITHDRAWN.has(String(x))) hit.add(String(x));
                else if (k === 'ids' && Array.isArray(x)) x.forEach((i) => WITHDRAWN.has(String(i)) && hit.add(String(i)));
                else walk(x);
            }
        }
    };
    walk(value);
    if (hit.size) findings.push(`${label}: ${[...hit].join(', ')}`);
}
const readJson = (f) => JSON.parse(readFileSync(path.join(ROOT, f), 'utf8'));

if (CHECK) {
    scanKeys('src/data/scenes.json', readJson('src/data/scenes.json'));
    scanIds('src/data/modernity.json', readJson('src/data/modernity.json'));
    scanIds('public/modernity-v1.json', readJson('public/modernity-v1.json').works);
    scanKeys('public/narration-v1.json', readJson('public/narration-v1.json').books);

    // The functions carry the list inline (no build step reads data-src).
    for (const f of ['functions/books/[id].js', 'functions/covers/[id].js', 'functions/audio/[[path]].js']) {
        const src = readFileSync(path.join(ROOT, f), 'utf8');
        const m = src.match(/const WITHDRAWN = new Set\(\[([^\]]*)\]\)/);
        const inline = m ? new Set([...m[1].matchAll(/'(\d+)'/g)].map((x) => x[1])) : null;
        const same = inline && inline.size === WITHDRAWN.size && [...WITHDRAWN].every((id) => inline.has(id));
        if (!same) findings.push(`${f}: inline WITHDRAWN list missing or out of sync with data-src/withdrawn.json`);
    }

    // Originals must be wired in.
    const curatedIds = new Set(readJson('src/data/curated.json').map((b) => String(b.id)));
    const plane = new Set(readJson('scripts/deploy-data-plane.json').books.map(String));
    for (const id of ORIGINAL_IDS) {
        if (!curatedIds.has(id)) findings.push(`original ${id}: not in src/data/curated.json`);
        if (!plane.has(id)) findings.push(`original ${id}: not in scripts/deploy-data-plane.json books`);
    }
    // ...and carry what a book in its slot has: a story start, and its scenes
    // when scenes-src lists some.
    const webStarts = readJson('src/data/story-starts.json');
    const webScenes = readJson('src/data/scenes.json');
    const scenesSrc = readJson('data-src/scenes-src.json');
    for (const id of ORIGINAL_IDS) {
        if (!(id in webStarts)) findings.push(`original ${id}: no story start in src/data/story-starts.json (node scripts/build-story-starts.mjs --id ${id} --merge)`);
        if (id in scenesSrc && !(id in webScenes)) findings.push(`original ${id}: in data-src/scenes-src.json but not in src/data/scenes.json (npm run build:scenes)`);
    }

    // The Android app's bundled data.
    const androidRoot = [process.env.FOCUS_READER_ANDROID, path.join(ROOT, '..', 'Focus Reader Android'), path.join(ROOT, '..', 'focus-reader-android')]
        .filter(Boolean).map((p) => path.resolve(p)).find((p) => existsSync(path.join(p, 'src', 'data')));
    if (androidRoot) {
        const data = path.join(androidRoot, 'src', 'data');
        const aj = (f) => JSON.parse(readFileSync(path.join(data, f), 'utf8'));
        scanIds('android catalog.json', aj('catalog.json'));
        scanIds('android vibes.json', aj('vibes.json'));
        for (const f of ['about.json', 'scenes.json', 'story-starts.json']) scanKeys(`android ${f}`, aj(f));
        for (const f of ['shelf.ts', 'rushCovers.ts']) {
            const src = readFileSync(path.join(data, f), 'utf8');
            const hit = [...WITHDRAWN].filter((id) => src.includes(`id: '${id}'`));
            if (hit.length) findings.push(`android ${f}: ${hit.join(', ')}`);
        }
        const covers = path.join(androidRoot, 'assets', 'covers');
        if (existsSync(covers)) {
            const hit = readdirSync(covers).filter((f) => WITHDRAWN.has(f.replace(/\.webp$/, '')));
            if (hit.length) findings.push(`android assets/covers: ${hit.join(', ')}`);
        }
        const wPath = path.join(data, 'withdrawn.ts');
        if (!existsSync(wPath)) findings.push('android src/data/withdrawn.ts: missing (run npm run export:native)');
        else {
            const listed = new Set([...readFileSync(wPath, 'utf8').matchAll(/^ {4}'(\d+)',/gm)].map((x) => x[1]));
            const same = listed.size === WITHDRAWN.size && [...WITHDRAWN].every((id) => listed.has(id));
            if (!same) findings.push('android src/data/withdrawn.ts: out of sync with data-src/withdrawn.json (run npm run export:native)');
        }
        const catalogIds = new Set(aj('catalog.json').map((b) => String(b.id)));
        const aStarts = aj('story-starts.json');
        const aScenes = aj('scenes.json');
        const aAbout = aj('about.json');
        const aVibes = aj('vibes.json');
        for (const id of ORIGINAL_IDS) {
            if (!catalogIds.has(id)) findings.push(`original ${id}: not in android catalog.json (run npm run export:native)`);
            if (!(id in aStarts)) findings.push(`original ${id}: not in android story-starts.json (run npm run export:native)`);
            if (id in webScenes && !(id in aScenes)) findings.push(`original ${id}: not in android scenes.json (run npm run export:native)`);
            if (!(id in aAbout)) findings.push(`original ${id}: not in android about.json (run npm run export:native)`);
            for (const p of ORIGINALS[id].vibes ?? []) {
                const shelf = aVibes.find((v) => v.key === p.key)?.shelves?.find((s) => s.title === p.shelf);
                if (!shelf?.books?.some((b) => String(b.id) === id)) findings.push(`original ${id}: not on android vibe shelf ${p.key}/${p.shelf} (run npm run export:native)`);
            }
        }
    } else {
        console.log('(Android repo not found; its bundled data was not checked.)');
    }
}

// ── report ───────────────────────────────────────────────────────────────────
const label = (id) => `${id} (${WITHDRAWN_INFO[id].title})`;
console.log(`Withdrawn: ${[...WITHDRAWN].map(label).join('; ')}`);
console.log(`Originals: ${[...ORIGINAL_IDS].map((id) => `${id} (${ORIGINALS[id].title}${ORIGINALS[id].replaces ? `, replaces ${ORIGINALS[id].replaces}` : ''})`).join('; ')}`);
if (CHECK) {
    const all = [...changes.map((c) => `would change ${c}`), ...findings];
    if (all.length) {
        console.error(`\n${all.length} problem(s):`);
        for (const f of all) console.error('  ' + f);
        process.exit(1);
    }
    console.log('\nCheck OK: nothing withdrawn remains, and every original is wired in.');
} else {
    console.log(changes.length ? `\nChanged:\n${changes.map((c) => '  ' + c).join('\n')}` : '\nNothing to change.');
    if (findings.length) {
        console.error(`\n${findings.length} problem(s) to fix by hand:`);
        for (const f of findings) console.error('  ' + f);
        process.exitCode = 1;
    }
    console.log(`
Next (in order):
  1. node scripts/narration/build-manifest.mjs --drop=<id>/<voice> for any narrated withdrawn id,
     then node scripts/narration/build-narration-checklist.mjs
  2. node scripts/build-modernity-queue.mjs && npm run build:modernity && node scripts/build-modernity-bundle.mjs
  3. npm run build:scenes, then node scripts/build-story-starts.mjs --id <original> --merge for each original
  4. FOCUS_READER_ANDROID=<path> npm run export:native   (a full export: shelf and rush covers need public/covers)
  5. node scripts/withdraw-titles.mjs --check
  6. update scripts/deploy-manifest.json floors, deploy --preview, then production, then the app's OTA
  7. delete the withdrawn ids' objects from both R2 buckets (books/<id>.txt, covers/<id>.webp, audio/<id>/)
  8. old Cloudflare Pages deployments keep their own copy of every file at their own
     https://<hash>.focus-reader-48z.pages.dev address, with functions that predate the
     withdrawal: delete the ones built before it (this gives up rolling back to them)`);
}
