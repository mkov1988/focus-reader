/**
 * The Modernity fix pass: the merged works carry the verifiers' notes in
 * REPORT.md, and some of those notes name a real slip a beat still has (the
 * wrong character does it, two events in the wrong order, an invented
 * detail, a span that stops before the moment it retells), three of them
 * marked "fix before ship". This puts each work's flagged beats in front of
 * an agent with the book's text and the voice bible, which fixes what the
 * note shows is wrong and leaves the rest.
 *
 *   node scripts/modernity/fix-flagged.mjs              every merged work with flagged notes and no fix file yet
 *   node scripts/modernity/fix-flagged.mjs --slugs moby-dick
 *   node scripts/modernity/fix-flagged.mjs --apply      write passing fixes into data-src/modernity-src.json
 *
 * A note is flagged when it reads like a factual slip (FLAG below); notes
 * about span length, standalone or spice tagging are left alone. Each work
 * leaves scripts/modernity/runs/<slug>.fix.json. --apply takes a fixed beat
 * only if its anchor and endAnchor are verbatim in the served text, in that
 * order, its quote's words are there too, and it never says "Gutenberg";
 * the store's hand fixes survive merges, so this is the place for them.
 * Then: npm run build:modernity, and a new bundle version
 * (build-modernity-bundle.mjs writes modernity-v1.json, which must not change).
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokenize, resolveAnchor } from '../build-story-starts.mjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '..', '..');
const RUNS = path.join(DIR, 'runs');
const SRC = path.join(ROOT, 'data-src', 'modernity-src.json');
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const MODEL = opt('--model', 'opus');
const CONCURRENCY = Number(opt('--concurrency', 4));
mkdirSync(RUNS, { recursive: true });

const store = JSON.parse(readFileSync(SRC, 'utf8'));
export const FLAG = /fix before|must fix|misattribut|not in the text|invent|wrong|overstat|flipped|revers|is not the|isn.t the|actually|mistak|error|incorrect|contradict|confus|conflat|should be|happens (before|after)|says only|never says|does not say|doesn.t say/i;

/** The verifier notes on each merged work, by beat title. */
function flaggedNotes() {
    const lines = readFileSync(path.join(DIR, 'REPORT.md'), 'utf8').split('\n');
    const notes = {};
    let slug = null;
    for (const l of lines) {
        let m = /^- (\S+): merged/.exec(l);
        if (m) { slug = m[1]; continue; }
        if (/^- \*\*|^## /.test(l)) { slug = null; continue; }
        m = /^ {2}- note: (.*)$/.exec(l);
        if (m && slug && store[slug] && FLAG.test(m[1])) (notes[slug] ??= new Set()).add(m[1]);
    }
    const out = {};
    for (const [s, set] of Object.entries(notes)) {
        const titles = store[s].beats.map((b) => b.title).sort((a, b) => b.length - a.length);
        for (const n of set) {
            const title = titles.find((t) => n.startsWith(`${t}:`));
            if (title) (out[s] ??= {})[title] = [...((out[s] ??= {})[title] ?? []), n.slice(title.length + 1).trim()];
        }
    }
    return out;
}

const BEAT = {
    type: 'object',
    properties: {
        title: { type: 'string' }, modern: { type: 'string' }, quote: { type: 'string' },
        anchor: { type: 'string' }, endAnchor: { type: 'string' },
        spice: { type: 'integer', minimum: 0, maximum: 2 },
        warnings: { type: 'array', items: { enum: ['self-harm-joke', 'violence', 'death', 'sexual-content', 'era-racism'] } },
        standalone: { type: 'boolean' }, group: { type: 'string' },
    },
    required: ['title', 'modern', 'anchor', 'endAnchor', 'spice', 'warnings', 'standalone'],
};
const FIX_SCHEMA = {
    type: 'object',
    properties: {
        beats: {
            type: 'array',
            items: { type: 'object', properties: { title: { type: 'string' }, action: { enum: ['fix', 'keep'] }, why: { type: 'string' }, beat: BEAT }, required: ['title', 'action', 'why'] },
        },
    },
    required: ['beats'],
};

function prompt(slug, flagged) {
    const w = store[slug];
    const beats = w.beats.filter((b) => flagged[b.title]);
    return `You are fixing factual slips in a Modernity retelling ("${w.title}" by ${w.author}): classics retold beat by beat in a modern voice. The voice bible is docs/modernity-voice.md (read its core rules first). The book's text is public/books/${w.primaryId}.txt.

A fact checker left these notes on the beats below. For EACH beat decide:
- "fix" when the note shows the beat says something the book does not (a wrong person, a wrong order, an invented detail that changes what happened, a quote that is not in the text, a span that stops before the moment the beat retells). Change as little as you can: keep the title unless it is itself wrong, keep the voice, the joke and the length (the modern text stays roughly 30 to 90 words). Return the whole corrected beat.
- "keep" when the note is about something harmless (a modernization like "hanged" for "perished on the scaffold", a fair compression, invented color that changes no fact) or when the note itself is wrong. Check the text before you agree with a note.

If you move "anchor" or "endAnchor" (to take in the moment the beat retells), each must be 8 to 14 consecutive words copied exactly from the text, the endAnchor after the anchor and at a sentence end. Confirm every anchor, endAnchor and quote you return with a fixed-string Grep against the text file (use a punctuation-free word run if quotes or commas interfere). Never write the word "Gutenberg".

THE BEATS AND THE NOTES:
${beats.map((b) => `${JSON.stringify(b, null, 1)}\nNOTES: ${flagged[b.title].map((n) => `\n  - ${n}`).join('')}`).join('\n\n')}

Return one entry per beat above: { "title", "action", "why" (a few plain words), "beat" (the whole corrected beat, for "fix" only) }.`;
}

let limitHit = false;
function agent(text) {
    return new Promise((resolve) => {
        const child = spawn('claude', ['-p', '--model', MODEL, '--tools', 'Read,Grep,Glob', '--allowedTools', 'Read,Grep,Glob', '--strict-mcp-config', '--setting-sources', '',
            '--no-session-persistence', '--effort', 'high', '--output-format', 'json', '--json-schema', JSON.stringify(FIX_SCHEMA)], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
        let out = '';
        const timer = setTimeout(() => child.kill(), 45 * 60 * 1000);
        child.stdout.on('data', (d) => { out += d; });
        child.on('close', () => {
            clearTimeout(timer);
            try {
                const r = JSON.parse(out);
                if (r.is_error && /limit/i.test(String(r.result))) limitHit = true;
                resolve(r.is_error ? null : r.structured_output ?? null);
            } catch {
                if (/hit your .*limit|usage limit/i.test(out)) limitHit = true;
                resolve(null);
            }
        });
        child.stdin.end(text);
    });
}

// ── The checks a fixed beat must pass ──────────────────────────────────
const tokensOf = new Map();
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
function beatProblems(slug, beat) {
    const w = store[slug];
    if (!tokensOf.has(w.primaryId)) tokensOf.set(w.primaryId, tokenize(readFileSync(path.join(ROOT, 'public', 'books', `${w.primaryId}.txt`), 'utf8')));
    const tokens = tokensOf.get(w.primaryId);
    const out = [];
    const a = resolveAnchor(tokens, beat.anchor);
    const e = resolveAnchor(tokens, beat.endAnchor);
    if (a < 0) out.push('anchor not in the text');
    if (e < 0) out.push('endAnchor not in the text');
    if (a >= 0 && e >= 0 && e <= a) out.push('endAnchor does not come after the anchor');
    if (beat.quote && a >= 0 && e >= 0) {
        const span = norm(tokens.slice(a, e + 40).join(' '));
        if (!span.includes(norm(beat.quote))) out.push('quote not inside the span');
    }
    if (/gutenberg/i.test(JSON.stringify(beat))) out.push('says Gutenberg');
    const words = String(beat.modern ?? '').trim().split(/\s+/).length;
    if (words < 12 || words > 130) out.push(`modern text is ${words} words`);
    return out;
}

if (args.includes('--apply')) {
    const flagged = flaggedNotes();
    let fixed = 0, kept = 0, refused = 0;
    const log = [`\n## Fix pass applied ${new Date().toISOString().slice(0, 10)} (scripts/modernity/fix-flagged.mjs)\n`];
    for (const slug of Object.keys(flagged)) {
        const file = path.join(RUNS, `${slug}.fix.json`);
        if (!existsSync(file)) continue;
        const run = JSON.parse(readFileSync(file, 'utf8'));
        for (const entry of run.beats ?? []) {
            const at = store[slug].beats.findIndex((b) => b.title === entry.title);
            if (at < 0) continue;
            if (entry.action !== 'fix' || !entry.beat) { kept += 1; continue; }
            const problems = beatProblems(slug, entry.beat);
            if (problems.length) { refused += 1; log.push(`- ${slug} / ${entry.title}: fix refused (${problems.join('; ')})`); continue; }
            if (JSON.stringify(store[slug].beats[at]) === JSON.stringify(entry.beat)) continue;
            store[slug].beats[at] = entry.beat;
            fixed += 1;
            log.push(`- ${slug} / ${entry.title}: fixed (${entry.why})`);
        }
    }
    writeFileSync(SRC, JSON.stringify(store, null, 1));
    appendFileSync(path.join(DIR, 'REPORT.md'), log.join('\n') + '\n');
    console.log(`fixed ${fixed}, kept ${kept} (the note was harmless or wrong), refused ${refused} (failed the checks); next: npm run build:modernity`);
    process.exit(0);
}

const flagged = flaggedNotes();
const only = opt('--slugs', null)?.split(',');
const jobs = Object.keys(flagged).filter((s) => (only ? only.includes(s) : true) && (only || !existsSync(path.join(RUNS, `${s}.fix.json`))));
console.log(`${jobs.length} works with flagged beats (${jobs.reduce((n, s) => n + Object.keys(flagged[s]).length, 0)} beats)`);
let next = 0;
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < jobs.length && !limitHit) {
        const slug = jobs[next++];
        let r = null;
        for (let attempt = 0; attempt < 2 && !r && !limitHit; attempt += 1) {
            const v = await agent(prompt(slug, flagged[slug]));
            if (v?.beats) r = v;
        }
        if (!r) { console.log(`  ${slug}: no answer`); continue; }
        for (const e of r.beats) if (e.action === 'fix' && e.beat) e.problems = beatProblems(slug, e.beat);
        writeFileSync(path.join(RUNS, `${slug}.fix.json`), JSON.stringify({ slug, model: MODEL, date: new Date().toISOString().slice(0, 10), notes: flagged[slug], ...r }, null, 1));
        const f = r.beats.filter((e) => e.action === 'fix');
        console.log(`  ${slug}: ${f.length} fixed (${f.filter((e) => e.problems?.length).length} failing the checks), ${r.beats.length - f.length} kept`);
    }
}));
if (limitHit) console.log('STOPPED: the usage limit was reached. Finished works are kept; run again after it resets.');
