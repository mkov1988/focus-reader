/**
 * The whole-book read of the listed books, run from a script (the lean form
 * of wf-listed-deep.mjs: the same readers and editor, the same notes and
 * results, a fraction of the tokens).
 *
 *   node scripts/deep-starts/read-books.mjs --count 100
 *   node scripts/deep-starts/read-books.mjs --ids 5197,10007
 *   node scripts/deep-starts/read-books.mjs --popular --count 100   search-only books, most downloaded first
 *
 * Why this exists: run as workflow agents, a reader took about eleven turns
 * (open its brief, five Read calls, write notes, run the check, re-read to
 * fix an anchor, ...) and every turn sent the whole segment again, on top of
 * a 25,000 token agent setup. Measured 2026-11-30: 1.3 million tokens per
 * segment of 60,000. Here a reader is ONE call: the segment's text goes in
 * with the instructions and one JSON answer comes back (`claude -p`, no
 * tools, a two line system prompt). About 65,000 tokens per segment.
 *
 * What makes one call enough: the reader never copies an anchor. Each
 * paragraph of its text carries a number, [¶12], and a beat names the
 * paragraph it starts on. The script cuts the anchor from the served text at
 * that paragraph (lengthened until those words occur nowhere earlier), so
 * every anchor is verbatim by construction, and check-deep.mjs confirms it.
 * The editor likewise picks beats by number from one page of notes.
 *
 * Per book: plan (deep-queue.mjs) -> a reader per segment without passing
 * notes -> deep-work/<id>/notes-NN.json -> one editor call ->
 * deep-work/<id>/result.json, checked by check-deep.mjs (one retry with the
 * problems listed). A pure reference work gets one call on its opening and
 * the head of each chapter. Then, as before: build-listed-chunk.mjs,
 * merge-deep-pass.mjs, build:scenes, export:native.
 *
 * Stops cleanly when the account's usage limit is reached: notes already
 * written are kept, and the next run reads only what is missing.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokenize } from '../build-story-starts.mjs';
import { anchorFinder } from '../lib/anchor-finder.mjs';
import { notesProblems, bookProblems, loadPlan } from './check-deep.mjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '..', '..');
const WORK = path.join(DIR, 'deep-work');
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const READERS = Number(opt('--readers', 10));
const EDITORS = Number(opt('--editors', 6));
const READER_MODEL = opt('--reader', 'haiku');
const EDITOR_MODEL = opt('--editor', 'sonnet');
const pad = (n) => String(n).padStart(2, '0');
const words = (s) => String(s ?? '').trim().split(/\s+/).filter(Boolean);
const clip = (s, n) => words(s).slice(0, n).join(' ');

const usage = {};
let limitHit = false;

/** One call: instructions and text in, the model's text out. */
function ask(model, system, prompt, effort) {
    return new Promise((resolve) => {
        const child = spawn('claude', ['-p', '--model', model, '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence',
            '--effort', effort, '--system-prompt', system, '--output-format', 'json'], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
        let out = '';
        const timer = setTimeout(() => child.kill(), 8 * 60 * 1000);
        child.stdout.on('data', (d) => { out += d; });
        child.on('close', () => {
            clearTimeout(timer);
            try {
                const r = JSON.parse(out);
                for (const [m, u] of Object.entries(r.modelUsage ?? {})) {
                    const t = (usage[m] ??= { calls: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0 });
                    t.calls += 1; t.input += u.inputTokens ?? 0; t.cacheWrite += u.cacheCreationInputTokens ?? 0; t.cacheRead += u.cacheReadInputTokens ?? 0; t.output += u.outputTokens ?? 0;
                }
                const text = String(r.result ?? '');
                if (r.is_error && /limit/i.test(text)) limitHit = true;
                resolve(r.is_error ? null : text);
            } catch {
                if (/hit your .*limit|usage limit/i.test(out)) limitHit = true;
                resolve(null);
            }
        });
        child.stdin.end(prompt);
    });
}

/** The JSON object in a model's answer (it may wrap it in a code fence). */
function parseJson(text) {
    if (!text) return null;
    const a = text.indexOf('{');
    const b = text.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try { return JSON.parse(text.slice(a, b + 1)); } catch { return null; }
}

async function pool(jobs, size, run) {
    let next = 0;
    await Promise.all(Array.from({ length: size }, async () => {
        while (next < jobs.length && !limitHit) await run(jobs[next++]);
    }));
}

// ── A book's text, its tokens and its paragraphs ────────────────────────
const books = new Map();
function bookOf(id) {
    if (!books.has(id)) {
        const plan = loadPlan(id);
        const lines = readFileSync(path.join(ROOT, plan.file), 'utf8').replace(/\r\n?/g, '\n').split('\n');
        const tokens = tokenize(lines.join('\n'));
        // Token index at which each line begins.
        const at = new Int32Array(lines.length + 1);
        for (let i = 0; i < lines.length; i += 1) at[i + 1] = at[i] + lines[i].split(/\s+/).filter((w) => w && w !== '[P]').length;
        books.set(id, { plan, lines, tokens, at, find: anchorFinder(tokens) });
    }
    return books.get(id);
}

/** The anchor for the stretch that starts at token `start`: the words from
 *  there on, as many as it takes for them to occur nowhere earlier. */
function anchorAt(book, from) {
    // The matcher sees letters and digits only, so an anchor cannot begin on
    // a bare mark ("§", "*", a dash): begin on the first word after it.
    let start = from;
    while (start < book.tokens.length - 1 && !/[a-z0-9]/i.test(book.tokens[start])) start += 1;
    for (let k = 10; k <= 60; k += 4) {
        const anchor = book.tokens.slice(start, start + k).join(' ');
        if (book.find(anchor) === start) return { anchor, start };
    }
    return null;
}

const READER_SYSTEM = 'You are a careful reader making notes on one part of a public-domain book for an editor. You answer with one JSON object and nothing else.';

function readerPrompt(book, seg) {
    const { plan, lines, at } = book;
    // Number the paragraphs of the segment; remember where each starts.
    const paras = [];
    const text = [];
    let open = false;
    for (let i = seg.from - 1; i < seg.to; i += 1) {
        const line = lines[i];
        if (!line.trim()) { open = false; text.push(''); continue; }
        if (!open) { paras.push({ token: at[i], size: 0 }); text.push(`[¶${paras.length}] ${line}`); open = true; } else text.push(line);
        paras[paras.length - 1].size = at[i + 1] - paras[paras.length - 1].token;
    }
    const whole = plan.segments.length === 1;
    const chapters = seg.chapters.length ? seg.chapters.map((c) => `  ${c.n}: ${c.heading}`).join('\n') : '  (none)';
    const prompt = `Book: "${plan.title}" by ${plan.author}. This is segment ${seg.n} of ${plan.segments.length}${whole ? ' (the whole book)' : ''}. Each paragraph of the text below begins with its number, like [¶12].

Read all of it, then answer with ONE JSON object with these fields:
"kind": "story" if this text tells a story (a novel, a tale, a play, a narrative poem, a memoir told as a story); "not-story" for anything else (a reference work, essays, sermons, a collection of poems, a history, a report, a treatise, a collection of letters).
"summary": 3 to 6 plain sentences on what happens in this segment (or what it covers), in order. The editor needs the facts, so this may give things away.
"beats": ${whole ? '6 to 8' : '3 to 6'} places where a new stretch begins (a new scene, a turn in the story, a new piece or chapter worth marking), in order, spread over the WHOLE segment: the first near its start, the last in its final third. For each:
   "p": the number of the paragraph of running text where the stretch begins (a paragraph of sentences, not a heading, a title or a contents line).
   "label": a title for the stretch, 2 to 5 words. A reader sees it BEFORE reading the stretch, so it must not give away what happens. For a not-story text use the piece's own title where it has one.
   "recap": one plain sentence, at most 25 words, on what happens in the stretch: the situation and what is at stake, not how it comes out.
"cast": up to 8 people (or creatures) who matter here, each "Name, who they are in a few words": who they are when first met, never what becomes of them. [] for a not-story text.
"pacing": one sentence on how this stretch reads (fast or slow, eventful or talky, plain or ornate).
"pace": a whole number: 1 slow burn, 2 unhurried, 3 steady, 4 quick, 5 gripping.
"chapterNotes": if kind is "not-story" and chapters are listed here, one entry per listed chapter: {"n": its number, "note": one plain line of at most 20 words on what that chapter covers}. Otherwise [].
Never use the word "Gutenberg".

Chapters that start in this segment:
${chapters}

THE TEXT:
${text.join('\n')}`;
    return { prompt, paras };
}

async function read(job) {
    const book = bookOf(job.id);
    const seg = book.plan.segments.find((s) => s.n === job.n);
    const { prompt, paras } = readerPrompt(book, seg);
    let problems = null;
    for (let attempt = 0; attempt < 2 && !limitHit; attempt += 1) {
        const again = problems ? `\n\nYour last answer had these problems. Put them right in a new answer:\n${problems.map((p) => '  ' + p).join('\n')}` : '';
        const r = parseJson(await ask(READER_MODEL, READER_SYSTEM, prompt + again, 'low'));
        if (!r || !Array.isArray(r.beats)) continue;
        // Each beat's anchor is cut from the text at its paragraph. A beat
        // on a heading moves to the next paragraph of running text; one
        // whose words cannot be pinned is dropped.
        const beats = [];
        let last = -1;
        for (const b of r.beats) {
            // "p" may come back as 12, "12" or "¶12".
            let p = Number(String(b?.p ?? '').replace(/\D/g, '')) - 1;
            if (!(p >= 0 && p < paras.length)) continue;
            while (p < paras.length - 1 && paras[p].size < 8) p += 1;
            const pinned = anchorAt(book, paras[p].token);
            if (!pinned || pinned.start <= last) continue;
            last = pinned.start;
            beats.push({ anchor: pinned.anchor, label: clip(b.label, 6), recap: clip(b.recap, 30) });
        }
        const listed = new Set(seg.chapters.map((c) => c.n));
        const notes = {
            kind: r.kind === 'story' ? 'story' : 'not-story',
            summary: String(r.summary ?? ''),
            beats,
            cast: (Array.isArray(r.cast) ? r.cast : []).filter((c) => typeof c === 'string' && c.trim()).slice(0, 8),
            pacing: String(r.pacing ?? ''),
            pace: Number.isInteger(r.pace) ? Math.min(5, Math.max(1, r.pace)) : 3,
            chapterNotes: (Array.isArray(r.chapterNotes) ? r.chapterNotes : []).filter((c) => listed.has(c?.n) && typeof c.note === 'string' && c.note.trim()).map((c) => ({ n: c.n, note: clip(c.note, 24) })),
        };
        // More beats than asked for: keep an even spread of twelve.
        if (notes.beats.length > 12) notes.beats = Array.from({ length: 12 }, (_, i) => notes.beats[Math.round(i * (notes.beats.length - 1) / 11)]);
        writeFileSync(path.join(WORK, job.id, `notes-${pad(job.n)}.json`), JSON.stringify(notes, null, 1));
        problems = notesProblems(job.id, job.n);
        if (problems.length === 0) return;
        // Kept for whoever looks into a segment that will not pass.
        writeFileSync(path.join(WORK, job.id, `raw-${pad(job.n)}.json`), JSON.stringify({ paragraphs: paras.length, problems, answer: r }, null, 1));
    }
}

// ── The editor ──────────────────────────────────────────────────────────
const EDITOR_SYSTEM = "You are the editor of a reading app's page about one book. You have not read the book: you work only from the readers' notes you are given. You answer with one JSON object and nothing else.";

function editorPrompt(id, problems) {
    const plan = loadPlan(id);
    const beats = new Map();
    const parts = plan.segments.map((seg) => {
        const n = JSON.parse(readFileSync(path.join(WORK, id, `notes-${pad(seg.n)}.json`), 'utf8'));
        const list = n.beats.map((b, i) => { const key = `${seg.n}.${i + 1}`; beats.set(key, b); return `  [${key}] ${b.label}: ${b.recap}`; }).join('\n');
        const ch = n.chapterNotes.length ? `\nchapter notes:\n${n.chapterNotes.map((c) => `  ${c.n}: ${c.note}`).join('\n')}` : '';
        return `== Segment ${seg.n} of ${plan.segments.length} (reader says: ${n.kind}, pace ${n.pace})\nsummary: ${n.summary}\npacing: ${n.pacing}\ncast: ${n.cast.join(' | ') || 'none'}\nbeats:\n${list}${ch}`;
    }).join('\n\n');
    const short = plan.segments.length === 1 && plan.words < 30000;
    const own = plan.chapters ? plan.chapters.map((c) => `  ${c.n}: ${c.heading}`).join('\n') : null;
    const prompt = `Book: "${plan.title}" by ${plan.author}. About ${plan.words} words, read in ${plan.segments.length} segment${plan.segments.length === 1 ? '' : 's'}.
${plan.meta ? `The app already says: ${plan.meta.hook}` : 'The app says nothing about this book yet.'}

First decide whether the book is a story. A novel, tale, play, narrative poem or memoir told as a story is a story. A reference work, a collection of essays, sermons or poems, a history, a treatise, a report or a collection of letters is not. Go by what the readers found and by what the book is.

Answer with ONE JSON object:
"nonNarrative": false for a story, true otherwise.
"scenes": the book's parts, each {"beat": the number of one of the readers' beats, like "2.3", "label": ..., "recap": ...}.
"chapterNotes": [{"n": chapter number, "note": ...}].
"cast": lines of text. "pacing": one sentence. "pace": a whole number or null.
"themes": 3 to 5 single words. "contentNotes": up to 6 short notes on content some readers would want warned about ([] if none).${plan.meta ? '' : `
"hook": one spoiler-free sentence of at most 25 words. "voice": one of first-person, third-person, letters, diary, verse, play, other. "era": time and place in 6 words or fewer. "tags": 2 to 4 of cozy, adventurous, grim, romantic, funny, eerie, contemplative, thrilling, tragic, whimsical, philosophical, pastoral.`}

FOR A STORY:
 "scenes": ${short ? '3 to 8' : '6 to 12'} parts in reading order, covering the whole book from its opening to its last stretch, spaced fairly evenly (never more than a third of the book between two parts). The first must be the first beat of segment 1 that belongs to the story itself (not a preface or contents). "label": 2 to 5 words; a reader sees the title of the part they are about to read, so it must give nothing away. "recap": one plain sentence, at most 25 words, on what happens in that part: the situation and what is at stake, not how it comes out, and nothing from later in the book.
 "chapterNotes": [].
 "cast": up to six lines, the leads first, each "Name, who they are" in one short clause: who they are when first met, never what becomes of them.
 "pacing": one sentence, at most 30 words, on how the whole book reads. "pace": 1 slow burn, 2 unhurried, 3 steady, 4 quick, 5 gripping.

FOR A BOOK THAT IS NOT A STORY:
 "cast": [].
 "pacing" and "pace": only where they mean something. A history, a memoir of ideas or a book of essays reads at a pace: give the sentence and the number. A dictionary, an almanac or a table does not: give "" and null.
${own ? ` This book keeps its own chapters as its parts (listed below): "scenes" is [], and "chapterNotes" gives one plain line (at most 20 words) for each chapter where a line helps a reader know what it covers, taken from the readers' chapter notes (tidy the wording; leave out a chapter whose heading already says it all, or that no reader described).` : ` "scenes": 3 to 12 parts as for a story: each label the piece's own title where it has one, each recap a plain description of what that part covers. "chapterNotes": [].`}
Never use the word "Gutenberg".
${own ? `\nTHE BOOK'S OWN CHAPTERS:\n${own}\n` : ''}${problems ? `\nYour last answer had these problems. Put them right:\n${problems.map((p) => '  ' + p).join('\n')}\n` : ''}
THE READERS' NOTES:

${parts}`;
    return { prompt, beats, plan };
}

async function compose(id) {
    let problems = null;
    for (let attempt = 0; attempt < 2 && !limitHit; attempt += 1) {
        const { prompt, beats, plan } = editorPrompt(id, problems);
        const r = parseJson(await ask(EDITOR_MODEL, EDITOR_SYSTEM, prompt, 'medium'));
        if (!r) continue;
        const seen = new Set();
        const scenes = (Array.isArray(r.scenes) ? r.scenes : []).filter((s) => beats.has(String(s?.beat)) && !seen.has(String(s.beat)) && seen.add(String(s.beat)))
            .map((s) => ({ key: String(s.beat).split('.').map(Number), anchor: beats.get(String(s.beat)).anchor, label: clip(s.label, 6), recap: clip(s.recap, 30) }))
            .sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1]).map(({ anchor, label, recap }) => ({ anchor, label, recap }));
        const paced = Number.isInteger(r.pace) && r.pace >= 1 && r.pace <= 5 && typeof r.pacing === 'string' && r.pacing.trim();
        const nonNarrative = plan.reference ? true : r.nonNarrative === true;
        const keeps = nonNarrative && plan.chapters !== null;
        const result = {
            id, nonNarrative,
            ...(plan.meta ? {} : { hook: clip(r.hook, 25), voice: r.voice, era: clip(r.era, 6), tags: r.tags }),
            scenes: keeps ? [] : scenes,
            chapterNotes: keeps ? (Array.isArray(r.chapterNotes) ? r.chapterNotes : []).filter((c) => Number.isInteger(c?.n) && typeof c.note === 'string' && c.note.trim()).map((c) => ({ n: c.n, note: clip(c.note, 24) })) : [],
            details: {
                cast: nonNarrative ? [] : (Array.isArray(r.cast) ? r.cast : []).filter((c) => typeof c === 'string' && c.trim()).slice(0, 6),
                pacing: paced ? clip(r.pacing, 40) : '',
                contentNotes: Array.isArray(r.contentNotes) ? r.contentNotes.filter((c) => typeof c === 'string').slice(0, 6) : [],
                themes: Array.isArray(r.themes) ? r.themes.filter((c) => typeof c === 'string').slice(0, 5) : [],
            },
            pace: paced ? r.pace : null,
        };
        // Chapter notes for chapters that do not exist are dropped, not failed.
        if (keeps) { const known = new Set(plan.chapters.map((c) => c.n)); const once = new Set(); result.chapterNotes = result.chapterNotes.filter((c) => known.has(c.n) && !once.has(c.n) && once.add(c.n)); }
        writeFileSync(path.join(WORK, id, 'result.json'), JSON.stringify(result, null, 1));
        problems = bookProblems(id);
        if (problems.length === 0) return true;
    }
    return false;
}

/** A pure reference work: its opening and the head of each chapter, one call. */
async function reference(id) {
    const { plan, lines } = bookOf(id);
    const chapters = (plan.chapters ?? []).slice(0, 30);
    const heads = chapters.map((c) => `-- chapter ${c.n}: ${c.heading}\n${lines.slice(c.line - 1, c.line + 24).join('\n')}`).join('\n\n');
    const prompt = `Book: "${plan.title}" by ${plan.author}. It is a reference work (a dictionary, an almanac, an encyclopaedia, a catalogue, a roll): nobody reads it through. Below are its opening and the first lines of each of its chapters.

Answer with ONE JSON object:
"chapterNotes": for each chapter shown where a line helps a reader know what it holds, {"n": its number, "note": one plain line of at most 20 words}. Leave out a chapter whose heading already says it all. [] if no chapters are shown.
"themes": 3 to 5 single words on what the book is about.
Never use the word "Gutenberg".

THE OPENING:
${lines.slice(0, 250).join('\n')}

${heads ? `THE CHAPTERS:\n${heads}` : '(no chapters)'}`;
    const r = parseJson(await ask(READER_MODEL, READER_SYSTEM, prompt, 'low'));
    if (!r) return false;
    const known = new Set(chapters.map((c) => c.n));
    const once = new Set();
    writeFileSync(path.join(WORK, id, 'result.json'), JSON.stringify({
        id, nonNarrative: true, scenes: [],
        chapterNotes: (Array.isArray(r.chapterNotes) ? r.chapterNotes : []).filter((c) => known.has(c?.n) && !once.has(c.n) && once.add(c.n) && typeof c.note === 'string' && c.note.trim()).map((c) => ({ n: c.n, note: clip(c.note, 24) })),
        details: { cast: [], pacing: '', contentNotes: [], themes: Array.isArray(r.themes) ? r.themes.filter((t) => typeof t === 'string').slice(0, 5) : [] },
        pace: null,
    }, null, 1));
    return bookProblems(id).length === 0;
}

// ── The run ─────────────────────────────────────────────────────────────
const started = Date.now();
// --popular: the search-only books, most downloaded first (deep-queue.mjs).
const which = args.includes('--popular') ? ['--popular'] : [];
execFileSync('node', [path.join(DIR, 'deep-queue.mjs'), ...which, '--requeue'], { cwd: ROOT });
const planArgs = [...which, ...(args.includes('--ids') ? ['--ids', opt('--ids')] : ['--count', opt('--count', '50')])];
const chunk = JSON.parse(execFileSync('node', [path.join(DIR, 'deep-queue.mjs'), ...planArgs], { cwd: ROOT, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 }).toString());
const reads = chunk.filter((b) => !b.reference).flatMap((b) => (b.todo ?? Array.from({ length: b.segments }, (_, i) => i + 1)).map((n) => ({ id: b.id, n })));
console.log(`${chunk.length} books, ${reads.length} segments to read (${chunk.filter((b) => b.reference).length} reference works)`);
let done = 0;
await pool(reads, READERS, async (job) => {
    await read(job);
    done += 1;
    if (done % 50 === 0) console.log(`  read ${done}/${reads.length} (${Math.round((Date.now() - started) / 60000)} min)`);
});
const ready = chunk.filter((b) => b.reference || Array.from({ length: b.segments }, (_, i) => i + 1).every((n) => notesProblems(b.id, n).length === 0));
const composed = [];
const failed = [];
await pool(ready, EDITORS, async (b) => {
    const ok = b.reference ? await reference(b.id) : await compose(b.id);
    (ok ? composed : failed).push(b.id);
});
const unread = chunk.filter((b) => !ready.includes(b)).map((b) => b.id);
console.log(`composed ${composed.length} of ${chunk.length} in ${Math.round((Date.now() - started) / 60000)} min; editor could not pass the check: ${failed.join(', ') || 'none'}; readers left a segment without passing notes: ${unread.join(', ') || 'none'}`);
for (const [m, u] of Object.entries(usage)) console.log(`  ${m}: ${u.calls} calls, ${Math.round((u.input + u.cacheWrite) / 1000)}k tokens in, ${Math.round(u.cacheRead / 1000)}k re-read, ${Math.round(u.output / 1000)}k out`);
// A run that ended without a result for a book counts against it (not a run
// the usage limit cut short): deep-queue.mjs --popular gives up after two.
if (!limitHit) for (const id of [...failed, ...unread]) {
    const file = path.join(WORK, id, 'tries');
    writeFileSync(file, String((existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0) + 1));
}
if (limitHit) console.log('STOPPED: the usage limit was reached. Notes written so far are kept; run again after it resets.');
