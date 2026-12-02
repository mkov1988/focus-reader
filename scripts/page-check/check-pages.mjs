/**
 * The page check: a second, stronger reader goes over what the pickup page
 * says about a book before anyone reads it, and puts right what would spoil
 * the book or mislead the reader. The pages were written by small models in
 * fast passes (the lean pass, the whole-book read); the script checks those
 * passes ran (check-deep.mjs, check-lean.mjs) look at anchors and field
 * shapes, never at whether a hook gives the ending away or a cast line is
 * wrong. This does.
 *
 *   node scripts/page-check/check-pages.mjs                  every listed and read book with no result yet
 *   node scripts/page-check/check-pages.mjs --ids 1342,43
 *   node scripts/page-check/check-pages.mjs --count 50       the next 50 only
 *   node scripts/page-check/check-pages.mjs --redo            ask again where a result exists
 *
 * One call per book (`claude -p`, no tools), most downloaded first: the
 * page as the app prints it (hook, era, voice, moods, pacing, pace, cast or
 * themes, and every part's title and recap or note), and for each part the
 * opening words of the served text where it begins and how far into the
 * book that is, so the checker can tell a title from its text and an early
 * event from a late one. It answers with fixes only: a field, the kind of
 * problem (spoiler, wrong, mismatch, broken), why, and a replacement within
 * the field's rules. Fixes that break those rules are dropped here.
 *
 * Writes scripts/page-check/results/<id>.json { id, model, checked, page, fixes, summary }.
 * `page` is what was checked, so apply-page-check.mjs changes a field only
 * if it still says what the checker saw. Stops cleanly at the usage limit;
 * a rerun asks only what is missing.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokenize } from '../build-story-starts.mjs';
import { listedBooks } from '../deep-starts/listed-books.mjs';
import { VOICES, TAGS } from '../deep-starts/check-lean.mjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '..', '..');
const DEEP = path.join(ROOT, 'scripts', 'deep-starts');
const OUT = path.join(DIR, 'results');
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const MODEL = opt('--model', 'opus');
const EFFORT = opt('--effort', 'medium');
const CONCURRENCY = Number(opt('--concurrency', 8));
const EXCERPT_WORDS = 70;
mkdirSync(OUT, { recursive: true });

const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const meta = read(path.join(DEEP, 'meta.json'));
const details = read(path.join(DEEP, 'details.json'));
const levels = read(path.join(DEEP, 'levels.json'));
const scenesSrc = read(path.join(ROOT, 'data-src', 'scenes-src.json'));
const scenes = read(path.join(ROOT, 'src', 'data', 'scenes.json'));
const readParts = read(path.join(DEEP, 'read-parts.json'));
const deepScenes = read(path.join(DEEP, 'deep-scenes.json'));
const listedDeep = read(path.join(DEEP, 'listed-deep.json'));
const searchDeep = read(path.join(DEEP, 'search-deep.json'));
const nonNarrative = new Set(read(path.join(DEEP, 'non-narrative.json')).map(String));
const popular = read(path.join(DEEP, 'popular.json'));

const words = (s) => String(s ?? '').trim().split(/\s+/).filter(Boolean);
const count = (s) => words(s).length;
const BANNED = /gutenberg/i;
const PACE = ['', 'slow burn', 'unhurried', 'steady', 'quick', 'gripping'];

// ── Which books, in what order ─────────────────────────────────────────
function bookList() {
    const listed = listedBooks().map((b) => ({ id: b.id, title: b.title, author: b.author, listed: true }));
    const seen = new Set(listed.map((b) => b.id));
    const ranked = (popular.books ?? []).filter((b) => readParts[b.id] && !seen.has(b.id));
    for (const b of ranked) seen.add(b.id);
    const rest = Object.keys(readParts).filter((id) => !seen.has(id)).map((id) => ({ id, title: '', author: '' }));
    return [...listed, ...ranked.map((b) => ({ id: b.id, title: b.title, author: b.author })), ...rest];
}

// ── The served text ────────────────────────────────────────────────────
async function textOf(id) {
    for (const file of [path.join(ROOT, 'public', 'books', `${id}.txt`), path.join(ROOT, 'mirror', 'books', `${id}.txt`)]) {
        if (existsSync(file)) return readFileSync(file, 'utf8');
    }
    for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
            const res = await fetch(`https://focus-reader-48z.pages.dev/books/${id}.txt`);
            if (res.ok && !(res.headers.get('content-type') || '').includes('text/html')) {
                const text = await res.text();
                mkdirSync(path.join(ROOT, 'mirror', 'books'), { recursive: true });
                writeFileSync(path.join(ROOT, 'mirror', 'books', `${id}.txt`), text);
                return text;
            }
            if (res.status === 404) return null;
        } catch { /* try again */ }
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
    return null;
}

// ── The page as the app prints it ──────────────────────────────────────
function pageOf(book) {
    const { id } = book;
    const m = meta[id] ?? {};
    const d = details[id] ?? {};
    const lv = levels[id] ?? {};
    let parts = [];
    if (book.listed) {
        const src = scenesSrc[id] ?? [];
        const built = scenes[id] ?? [];
        // scenes.json resolves scenes-src in order; take a part only where both agree.
        parts = built.map((s, i) => ({ i, label: s.label ?? '', recap: s.recap ?? '', note: s.note ?? '', startIndex: s.startIndex, anchor: src[i]?.label === s.label ? src[i].anchor : null }));
    } else {
        const anchors = deepScenes[id] ?? [];
        parts = (readParts[id] ?? []).map((s, i) => ({ i, label: s.label ?? '', recap: s.recap ?? '', note: s.note ?? '', startIndex: s.startIndex, anchor: anchors.find((a) => a.label === s.label)?.anchor ?? null }));
    }
    const ledger = book.listed ? listedDeep[id] : searchDeep[id];
    const story = ledger ? ledger.story !== false : !nonNarrative.has(id);
    return {
        hook: m.hook ?? '', era: m.era ?? '', voice: m.voice ?? '', moods: Array.isArray(m.tags) ? m.tags : [],
        pacing: d.pacing ?? '', pace: lv.pace ?? null, cast: Array.isArray(d.cast) ? d.cast : [], themes: Array.isArray(d.themes) ? d.themes : [],
        story, ownChapters: ledger?.parts === 'chapters', parts,
    };
}

const SYSTEM = 'You are the last editor before a reading app ships. You check what the app says about a book before anyone starts it, and fix only what would spoil it or mislead. You answer with one JSON object and nothing else.';

function promptOf(book, page, tokens) {
    const total = tokens.length || 1;
    const excerpt = (at) => (Number.isInteger(at) && at >= 0 ? tokens.slice(at, at + EXCERPT_WORDS).join(' ') : '(not found)');
    const partsText = page.parts.length
        ? page.parts.map((p) => `  [${p.i}] at ${Math.round((100 * p.startIndex) / total)}% of the book
      title: ${JSON.stringify(p.label)}
      ${page.story || !p.note ? `recap: ${JSON.stringify(p.recap)}` : `note: ${JSON.stringify(p.note)}`}
      the text there begins: "${excerpt(p.startIndex)}"`).join('\n')
        : '  (none: the page shows no parts)';
    return `What the app's page for this book shows a reader before they begin, and the rules each field was written to:

- hook: one sentence, at most 25 words, on what the book is and why to read it. It must not give away an ending, a death, a twist, a culprit, a secret identity, or anything else a first-time reader would want to discover, unless the book's whole premise rests on it (Frankenstein makes a creature; Gregor wakes up an insect).
- era: at most 6 words. voice: one of ${VOICES.join(', ')}. moods: 2 to 4 of ${TAGS.join(', ')}.
- pacing: one sentence, at most 40 words, on how the book reads (fast or slow, talky or eventful, plain or ornate), not what happens in it.
- cast (stories only, up to 6 lines): "Name: who they are when first met", never what becomes of them and never a secret the book reveals later.
- themes (books that are not stories, shown where a cast would be): 3 to 5 short words or phrases.
- parts, in reading order. The reader sees the title of the NEXT part before reading it, so a title must not give away what happens in it. A story's recap is shown for the part the reader is in and the parts already read: at most 25 words, the situation and what is at stake, not how it comes out. A book that is not a story shows a note under each part instead: one plain line on what it covers.
- Never the word "Gutenberg", and nothing about the edition, the transcriber or the file.

Fix ONLY these kinds of problem:
- "spoiler": gives away something a first-time reader would want to discover, earlier than the page shows it (a hook or cast line or pacing line that reveals a late event; a part title that reveals what happens in that part; a recap that tells how its own part comes out).
- "wrong": a fact you can see is wrong from the excerpts, or are certain of from knowing the book (a wrong name, relationship, place, or narrator; an era or voice that does not fit; a person in the cast who is not in the book).
- "mismatch": a part's title or recap does not describe the text that begins there.
- "broken": garbled, cut off, written about the text instead of the book ("This segment...", "The excerpt..."), in the wrong language, or mentions the edition or file.
Do NOT rewrite for style, and do not touch anything that is merely plain or could be better. If you are not sure a later event happens, or not sure of a fact, leave it alone. Most pages need no fixes at all.

THE BOOK: "${book.title || '?'}"${book.author ? ` by ${book.author}` : ''}. ${page.story ? 'A story.' : `Not a story${page.ownChapters ? ' (its parts are its own chapters)' : ''}.`} ${total} words.

THE PAGE:
hook: ${JSON.stringify(page.hook)}
era: ${JSON.stringify(page.era)}
voice: ${JSON.stringify(page.voice)}
moods: ${JSON.stringify(page.moods)}
pacing: ${JSON.stringify(page.pacing)}${page.pace ? `\npace: ${page.pace} (${PACE[page.pace]})` : ''}
${page.story ? `cast:\n${page.cast.map((c, i) => `  [${i}] ${JSON.stringify(c)}`).join('\n') || '  (none)'}` : `themes: ${JSON.stringify(page.themes)}`}
parts:
${partsText}

Answer with ONE JSON object:
{
 "fixes": [
   { "field": "hook" | "era" | "voice" | "moods" | "pacing" | "cast" | "themes" | "part",
     "index": the [number] of the cast line or part (cast and part only),
     "part_field": "label" | "recap" | "note" (part only),
     "kind": "spoiler" | "wrong" | "mismatch" | "broken",
     "why": "a few plain words",
     "new": the replacement, keeping the field's rules (moods and themes as a list; a cast line to take out entirely as "") }
 ],
 "summary": "one plain line: ok, or what was wrong"
}`;
}

// ── A fix that keeps the rules, or null ────────────────────────────────
function validFix(f, page) {
    if (!f || typeof f !== 'object' || !['spoiler', 'wrong', 'mismatch', 'broken'].includes(f.kind)) return null;
    const fix = { field: f.field, kind: f.kind, why: String(f.why ?? '').slice(0, 300) };
    const text = typeof f.new === 'string' ? f.new.trim() : null;
    if (text != null && BANNED.test(text)) return null;
    switch (f.field) {
        case 'hook': if (!text || count(text) > 25) return null; return { ...fix, old: page.hook, new: text };
        case 'era': if (text == null || count(text) > 6) return null; return { ...fix, old: page.era, new: text };
        case 'voice': if (!VOICES.includes(text)) return null; return { ...fix, old: page.voice, new: text };
        case 'pacing': if (!text || count(text) > 40) return null; return { ...fix, old: page.pacing, new: text };
        case 'moods': {
            const list = Array.isArray(f.new) ? f.new.map(String) : null;
            if (!list || list.length < 2 || list.length > 4 || list.some((t) => !TAGS.includes(t))) return null;
            return { ...fix, old: page.moods, new: list };
        }
        case 'themes': {
            const list = Array.isArray(f.new) ? f.new.map((t) => String(t).trim()).filter(Boolean) : null;
            if (!list || list.length < 2 || list.length > 5 || list.some((t) => count(t) > 4 || BANNED.test(t))) return null;
            return { ...fix, old: page.themes, new: list };
        }
        case 'cast': {
            const i = Number(f.index);
            if (!(i >= 0 && i < page.cast.length) || text == null || count(text) > 30) return null;
            return { ...fix, index: i, old: page.cast[i], new: text };
        }
        case 'part': {
            const i = Number(f.index);
            const part = page.parts.find((p) => p.i === i);
            const key = f.part_field;
            if (!part || !['label', 'recap', 'note'].includes(key) || !text) return null;
            // A book's own chapter headings run longer than an invented title.
            if (key === 'label' && count(text) > (page.ownChapters ? 14 : 6)) return null;
            if (key === 'recap' && count(text) > 30) return null;
            if (key === 'note' && count(text) > 24) return null;
            return { ...fix, index: i, part_field: key, old: part[key], new: text, anchor: part.anchor };
        }
        default: return null;
    }
}

// ── The run ────────────────────────────────────────────────────────────
let limitHit = false;
const usage = { calls: 0, input: 0, output: 0, cacheRead: 0 };
function ask(prompt) {
    return new Promise((resolve) => {
        const child = spawn('claude', ['-p', '--model', MODEL, '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence',
            '--effort', EFFORT, '--system-prompt', SYSTEM, '--output-format', 'json'], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
        let out = '';
        const timer = setTimeout(() => child.kill(), 10 * 60 * 1000);
        child.stdout.on('data', (d) => { out += d; });
        child.on('close', () => {
            clearTimeout(timer);
            try {
                const r = JSON.parse(out);
                for (const u of Object.values(r.modelUsage ?? {})) {
                    usage.calls += 1; usage.input += (u.inputTokens ?? 0) + (u.cacheCreationInputTokens ?? 0); usage.cacheRead += u.cacheReadInputTokens ?? 0; usage.output += u.outputTokens ?? 0;
                }
                if (r.is_error && /limit/i.test(String(r.result))) {
                    if (!limitHit) console.log(`  limit: ${String(r.result).slice(0, 300)}`);
                    limitHit = true;
                }
                resolve(r.is_error ? null : String(r.result ?? ''));
            } catch {
                if (/hit your .*limit|usage limit/i.test(out)) {
                    if (!limitHit) console.log(`  limit: ${out.slice(0, 300)}`);
                    limitHit = true;
                }
                resolve(null);
            }
        });
        child.stdin.end(prompt);
    });
}
function parseJson(text) {
    if (!text) return null;
    const a = text.indexOf('{');
    const b = text.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try { return JSON.parse(text.slice(a, b + 1)); } catch { return null; }
}

// --revalidate: run the checks again over saved answers (after a rule
// changes here), without asking the model again.
if (args.includes('--revalidate')) {
    let moved = 0;
    for (const f of readdirSync(OUT).filter((n) => n.endsWith('.json'))) {
        const file = path.join(OUT, f);
        const r = read(file);
        if (!r.droppedFixes?.length) continue;
        const now = r.droppedFixes.map((x) => validFix(x, r.page));
        const passing = now.filter(Boolean);
        if (!passing.length) continue;
        r.fixes = [...r.fixes, ...passing];
        r.droppedFixes = r.droppedFixes.filter((x, i) => !now[i]);
        if (!r.droppedFixes.length) delete r.droppedFixes;
        writeFileSync(file, JSON.stringify(r, null, 1) + '\n');
        moved += passing.length;
    }
    console.log(`revalidated: ${moved} fixes now pass`);
    process.exit(0);
}

const only = opt('--ids', null)?.split(',');
let jobs = bookList();
if (only) jobs = only.map((id) => jobs.find((b) => b.id === id) ?? { id, title: '', author: '' });
if (!args.includes('--redo')) jobs = jobs.filter((b) => !existsSync(path.join(OUT, `${b.id}.json`)));
jobs = jobs.filter((b) => meta[b.id]?.hook);
if (args.includes('--count')) jobs = jobs.slice(0, Number(opt('--count')));
console.log(`${jobs.length} pages to check (${MODEL}, effort ${EFFORT})`);
const started = Date.now();
let next = 0, done = 0, fixed = 0, failed = 0;
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < jobs.length && !limitHit) {
        const book = jobs[next++];
        const text = await textOf(book.id);
        const tokens = text ? tokenize(text) : [];
        const page = pageOf(book);
        let r = null;
        for (let attempt = 0; attempt < 2 && !r && !limitHit; attempt += 1) {
            const answer = parseJson(await ask(promptOf(book, page, tokens)));
            if (answer && Array.isArray(answer.fixes)) r = answer;
        }
        if (!r) { if (!limitHit) failed += 1; continue; }
        const fixes = r.fixes.map((f) => validFix(f, page)).filter(Boolean);
        const dropped = r.fixes.length - fixes.length;
        writeFileSync(path.join(OUT, `${book.id}.json`), JSON.stringify({
            id: book.id, model: MODEL, checked: new Date().toISOString().slice(0, 10), listed: !!book.listed,
            summary: String(r.summary ?? ''), fixes, ...(dropped ? { droppedFixes: r.fixes.filter((f) => !validFix(f, page)) } : {}),
            page: { ...page, parts: page.parts.map(({ i, label, recap, note, anchor }) => ({ i, label, recap, note, anchor })) },
        }, null, 1) + '\n');
        done += 1;
        if (fixes.length) fixed += 1;
        if (done % 25 === 0) console.log(`  ${done}/${jobs.length} checked, ${fixed} with fixes (${Math.round((Date.now() - started) / 60000)} min)`);
    }
}));
console.log(`checked ${done}, ${fixed} with fixes, ${failed} failed, in ${Math.round((Date.now() - started) / 60000)} min; ${usage.calls} calls, ${Math.round(usage.input / 1000)}k in, ${Math.round(usage.cacheRead / 1000)}k re-read, ${Math.round(usage.output / 1000)}k out`);
if (limitHit) console.log('STOPPED: the usage limit was reached. Results so far are kept; run again after it resets.');
