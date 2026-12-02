/**
 * What the pickup page says about every book the app can reach, cut into
 * pieces by id range and served as static files:
 *
 *   node scripts/build-about-pieces.mjs            write public/about-v3/<n>.json
 *   node scripts/build-about-pieces.mjs --check    build in memory, write nothing
 *
 * A piece holds PIECE_SPAN consecutive ids: book 1342 is in piece
 * floor(1342 / SPAN), public/about-v3/<that>.json. The app works that out from
 * the id alone and downloads only the piece holding the book that was
 * tapped (the Android repo's src/services/aboutPieces.ts), then keeps it on
 * disk. Pieces stay under about 200 KB (the builder refuses a bigger one).
 *
 * Per book: the hook, era, voice and mood tags from the deep starts pass
 * (scripts/deep-starts/meta.json), and the story's word count, its Language
 * level and how many chapters the parser finds (scripts/deep-starts/
 * levels.json, measure-levels.mjs). Pacing, Pace, cast and authored parts
 * come only from a full read of a book and ship inside the app for the
 * listed books (export-native.mjs); the app's bundled entries win over
 * these.
 *
 * The directory name IS the version (the starts-v1.json rule): a published
 * piece is never changed in place. New data for books already served ships
 * under the next name (VERSION below) and one constant in the app. about-v1
 * (2026-11-28) stays on the site for installs that still ask for it. about-v2
 * (2026-11-30) adds a Language level for verse and plays, the language of a
 * text that is not English, a Pace (rated where a model read the book,
 * measured otherwise), chapter counts from the fixed chapter finder, and for
 * search-only books a model has read: pacing, cast and parts. about-v3
 * (2026-12-01) carries the model's read of the most downloaded search-only
 * books (read-books.mjs --popular): for a story its parts, pacing and cast;
 * for a book that is not a story, its own chapters as parts (ownParts) with a
 * plain line each, and its themes ("What it covers" on the page). about-v4
 * (2026-12-02) carries the page check (scripts/page-check/): hooks, cast,
 * pacing, eras and part titles and recaps that gave a book away or got it
 * wrong, rewritten by a stronger model and applied only where the field was
 * unchanged; and the next books down the download ranking a model has read.
 * about-v1 to about-v3 stay on the site, untouched, for installs that ask
 * for them.
 *
 * LEGAL.md: nothing served may carry the word "Gutenberg". A hook or era
 * that does is left out (the book keeps its measures), and the build fails
 * if the word is anywhere in what it wrote.
 */
import { readFileSync, writeFileSync, mkdirSync, readdirSync, unlinkSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = 'about-v4';
const OUT = path.join(ROOT, 'public', VERSION);
// about-v1 was cut at 500 ids a piece and about-v2 at 250. about-v3 carries the
// parts of several hundred more books a model has read, most of them with low
// ids, so it is cut at 100 to keep every piece well under the limit.
export const PIECE_SPAN = 100;
const MAX_PIECE_BYTES = 200 * 1024;
const VOICES = new Set(['first-person', 'third-person', 'verse', 'play', 'letters', 'diary']);
const TAGS = new Set(['cozy', 'adventurous', 'grim', 'romantic', 'funny', 'eerie', 'contemplative', 'thrilling', 'tragic', 'whimsical', 'philosophical', 'pastoral']);
const BANNED = /gutenberg/i;
const check = process.argv.includes('--check');

const meta = JSON.parse(readFileSync(path.join(ROOT, 'scripts', 'deep-starts', 'meta.json'), 'utf8'));
const levels = JSON.parse(readFileSync(path.join(ROOT, 'scripts', 'deep-starts', 'levels.json'), 'utf8'));
const level = (v) => Number.isInteger(v) && v >= 1 && v <= 5;
const details = JSON.parse(readFileSync(path.join(ROOT, 'scripts', 'deep-starts', 'details.json'), 'utf8'));
const listed = new Set(Object.keys(JSON.parse(readFileSync(path.join(ROOT, 'src', 'data', 'story-starts.json'), 'utf8'))));
// Parts of search-only books a model has read, anchors already resolved to
// word indexes against the served text (build-read-parts.mjs).
const readPartsPath = path.join(ROOT, 'scripts', 'deep-starts', 'read-parts.json');
const readParts = existsSync(readPartsPath) ? JSON.parse(readFileSync(readPartsPath, 'utf8')) : {};
const searchLedgerPath = path.join(ROOT, 'scripts', 'deep-starts', 'search-deep.json');
const searchLedger = existsSync(searchLedgerPath) ? JSON.parse(readFileSync(searchLedgerPath, 'utf8')) : {};
// The export's rule for a cast line: "Name, what they are".
const splitCast = (line) => {
    const whole = String(line).trim();
    const m = /^(.{2,48}?)(?::\s+|\s+[—–]\s+|,\s+)(\S.*)$/.exec(whole);
    if (!m || /\b(?:who|whose|whom|that|which|is|are|was|were)\b/i.test(m[1])) return ['', whole];
    return [m[1], m[2]];
};
const text = (v) => (typeof v === 'string' ? v.replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim() : '');

const pieces = new Map();
const dropped = [];
let books = 0;
const tally = { hook: 0, era: 0, voice: 0, tags: 0, words: 0, language: 0, chapters: 0, lang: 0, pace: 0, pacing: 0, cast: 0, parts: 0, ownParts: 0, themes: 0 };
for (const id of new Set([...Object.keys(meta), ...Object.keys(levels)])) {
    if (!/^\d+$/.test(id)) continue;
    const m = meta[id] ?? {};
    const l = levels[id] ?? {};
    const entry = {};
    let hook = text(m.hook);
    let era = text(m.era);
    if (BANNED.test(hook) || BANNED.test(era)) {
        dropped.push(id);
        if (BANNED.test(hook)) hook = '';
        if (BANNED.test(era)) era = '';
    }
    if (hook) entry.hook = hook;
    if (era) entry.era = era;
    if (VOICES.has(m.voice)) entry.voice = m.voice;
    const tags = Array.isArray(m.tags) ? m.tags.filter((t) => TAGS.has(t)).slice(0, 4) : [];
    if (tags.length) entry.tags = tags;
    if (Number.isInteger(l.words) && l.words > 0) entry.words = l.words;
    if (level(l.language)) entry.language = l.language;
    if (Number.isInteger(l.chapters) && l.chapters > 0) entry.chapters = l.chapters;
    if (typeof l.lang === 'string' && l.lang) entry.lang = l.lang;
    // Pace: rated by a model that read the book, else measured (pace-model.mjs).
    if (level(l.pace ?? l.paceEst)) entry.pace = l.pace ?? l.paceEst;
    // A book outside the lists that a model has read whole carries what the
    // listed books bundle: its pacing sentence, its cast and its parts.
    const d = details[id];
    if (!listed.has(id) && d) {
        if (text(d.pacing) && !BANNED.test(d.pacing)) entry.pacing = text(d.pacing);
        const cast = (Array.isArray(d.cast) ? d.cast : []).map(splitCast).filter((c) => !BANNED.test(c.join(' ')));
        if (cast.length) entry.cast = cast;
        if (Array.isArray(readParts[id]) && readParts[id].length) {
            entry.parts = readParts[id];
            // The parts are the book's own chapters (a book that is not a story).
            if (searchLedger[id]?.parts === 'chapters') entry.ownParts = true;
        }
        // No cast: the page says what the book covers instead.
        const themes = cast.length ? [] : (Array.isArray(d.themes) ? d.themes : []).map(text).filter((t) => t && !BANNED.test(t)).slice(0, 5);
        if (themes.length) entry.themes = themes;
    }
    if (Object.keys(entry).length === 0) continue;
    for (const k of Object.keys(entry)) tally[k] += 1;
    books += 1;
    const n = Math.floor(Number(id) / PIECE_SPAN);
    if (!pieces.has(n)) pieces.set(n, {});
    pieces.get(n)[id] = entry;
}

let biggest = 0;
let total = 0;
const files = new Map();
for (const [n, about] of [...pieces].sort((a, b) => a[0] - b[0])) {
    const sorted = Object.fromEntries(Object.keys(about).sort((a, b) => Number(a) - Number(b)).map((id) => [id, about[id]]));
    const json = JSON.stringify({ v: 1, from: n * PIECE_SPAN, to: (n + 1) * PIECE_SPAN - 1, about: sorted });
    const bytes = Buffer.byteLength(json);
    if (BANNED.test(json)) { console.error(`piece ${n} would carry the word "Gutenberg" (LEGAL.md)`); process.exit(1); }
    if (bytes > MAX_PIECE_BYTES) { console.error(`piece ${n} is ${bytes} bytes, over the ${MAX_PIECE_BYTES} limit: lower PIECE_SPAN (a new version, the app must match)`); process.exit(1); }
    biggest = Math.max(biggest, bytes);
    total += bytes;
    files.set(`${n}.json`, json);
}

if (!check) {
    mkdirSync(OUT, { recursive: true });
    for (const f of existsSync(OUT) ? readdirSync(OUT) : []) if (!files.has(f)) unlinkSync(path.join(OUT, f));
    for (const [f, json] of files) writeFileSync(path.join(OUT, f), json);
}
console.log(`${check ? 'would write' : 'wrote'} ${files.size} pieces to public/${VERSION}/: ${books} books, ${(total / 1024 / 1024).toFixed(1)} MB in all, biggest ${(biggest / 1024).toFixed(0)} KB`);
console.log(`  with a hook ${tally.hook}, era ${tally.era}, voice ${tally.voice}, moods ${tally.tags}, length ${tally.words}, language ${tally.language}, chapters ${tally.chapters}, not in English ${tally.lang}, pace ${tally.pace}, pacing ${tally.pacing}, cast ${tally.cast}, parts ${tally.parts} (${tally.ownParts} of them the book's own chapters), themes ${tally.themes}`);
if (dropped.length) console.log(`  hook or era left out for carrying the word "Gutenberg": ${dropped.length} books (${dropped.slice(0, 12).join(', ')}${dropped.length > 12 ? ', …' : ''})`);
