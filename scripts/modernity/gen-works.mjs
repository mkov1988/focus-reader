/**
 * Generate and verify Modernity works from a script: the prompts of
 * wf-chunk.js (one generator, then one cold-reader verifier per work), each
 * run as a `claude -p` agent with read-only file tools (Read, Grep, Glob)
 * over this checkout, instead of as a workflow. The output is the shape
 * merge-modernity-run.mjs already takes.
 *
 *   node scripts/modernity/gen-works.mjs                      every queue work not in the store yet
 *   node scripts/modernity/gen-works.mjs --slugs macbeth,the-jungle-book
 *   node scripts/modernity/gen-works.mjs --stitch             gather finished runs into one file for the merge
 *   node scripts/modernity/merge-modernity-run.mjs <the file --stitch prints>
 *   npm run build:modernity && node scripts/build-modernity-queue.mjs
 *
 * Each work leaves scripts/modernity/runs/<slug>.gen.json and
 * <slug>.verify.json; a rerun skips what is on disk, so a run the usage
 * limit stopped picks up where it was. Works whose primary book the rights
 * audit puts in tier C or R (docs/rights-audit/listed.csv) go last.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '..', '..');
const RUNS = path.join(DIR, 'runs');
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const MODEL = opt('--model', 'opus');
const CONCURRENCY = Number(opt('--concurrency', 4));
mkdirSync(RUNS, { recursive: true });

const queue = JSON.parse(readFileSync(path.join(ROOT, 'data-src', 'modernity-queue.json'), 'utf8'));
const store = JSON.parse(readFileSync(path.join(ROOT, 'data-src', 'modernity-src.json'), 'utf8'));
const VOICE = 'docs/modernity-voice.md';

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
const WORK_SCHEMA = {
    type: 'object',
    properties: { slug: { type: 'string' }, feelings: { type: 'array', items: { type: 'string' } }, intensity: { enum: ['gentle', 'steady', 'gripping'] }, beats: { type: 'array', items: BEAT } },
    required: ['slug', 'feelings', 'intensity', 'beats'],
};
const VERIFY_SCHEMA = {
    type: 'object',
    properties: {
        verdicts: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, keep: { type: 'boolean' }, issue: { type: 'string' } }, required: ['title', 'keep'] } },
        overall: { type: 'object', properties: { voiceOk: { type: 'boolean' }, accuracyOk: { type: 'boolean' }, notes: { type: 'string' } }, required: ['voiceOk', 'accuracyOk', 'notes'] },
    },
    required: ['verdicts', 'overall'],
};

// The prompts of wf-chunk.js, with this checkout's paths.
function genPrompt(w) {
    const file = `public/books/${w.primaryId}.txt`;
    const streamGuide = 'Format STREAM: the book\'s events retold in plot order as clips from the protagonist\'s live stream. Pick the book\'s protagonist as the streamer (first person, present tense); if the book has no usable single protagonist (tale collections, episodic histories), use a narrator streamer covering the material. Scale beat count to the book: play or novella 18 to 26 beats, standard novel 26 to 36, long epic 36 to 50. Cover the WHOLE arc start to finish; spoilers are the point. Famous lines get verbatim "quote" fields.';
    const stackGuide = 'Format STACK: no plot. 30 to 45 items, each one a REAL idea from the book rewritten as a modern post by the author (first person). Group items with the "group" field into 5 to 7 themes. Every item must trace to an actual passage; anchor each at its passage. Famous passages get verbatim "quote" fields.';
    const testimonyGuide = w.register === 'testimony'
        ? '\n\nREGISTER TESTIMONY (critical): jokes OFF. No gamer idiom, no bits, no chat address. The modern voice stays (direct, present tense, first person, short beats), but this is a person telling you what happened with total clarity. The power is the directness. See the voice bible\'s register section.'
        : '';
    return `You are writing the Modernity retelling of "${w.title.replace(/\s*:\s*\$b.*$/, '')}" by ${w.author}.
Text file: ${file}

FIRST read the voice bible: ${VOICE} — it is the spec: golden standard, core rules, templates, registers, beat fields, anchor/endAnchor/span discipline.

${w.format === 'stack' ? stackGuide : streamGuide}${testimonyGuide}

Hard rules:
1. Work from THIS text file. Skim its structure first (Read the first ~150 lines, Grep for chapter markers). Anchor beats inside the actual work's text, never inside a translator's preface, introduction, or table of contents. If the file looks like an abridged or partial edition, still retell only what THIS text contains. The file can be large: read it in pieces with Read's offset and limit, and use Grep to find passages.
2. Every beat needs "anchor" (verbatim 8 to 14 consecutive words where the scene/passage begins) AND "endAnchor" (verbatim 8 to 14 words where the retold span ends, at a sentence boundary, AFTER the anchor). The span must contain the retold moment and the quote if any; keep spans tight per the bible.
3. CONFIRM every anchor, endAnchor, and quote with a fixed-string Grep against the file before returning (use a distinctive punctuation-free word run when quotes or commas interfere; the returned field is still the verbatim text). A dead anchor kills the beat at build time.
4. ${w.format === 'stack' ? 'Stack items need no ordering.' : 'Stream beats and their anchors must be in ASCENDING order through the book.'}
5. Mark "standalone": true only on beats that work with ZERO context (aim for 3 to 8). Tag "warnings" honestly. "spice": 0 none, 1 mild, 2 full send.
6. Never write the words "Project Gutenberg" anywhere, and never quote a line that carries an edition or file notice.

slug: "${w.slug}". Return the work as the structured output.`;
}

function verifyPrompt(w, work) {
    const file = `public/books/${w.primaryId}.txt`;
    return `You are a cold reader and fact checker for a Modernity retelling (classics retold in modern voice).

The voice bible (golden standard): ${VOICE} — read it first.
The book: "${w.title}" by ${w.author} (${w.format}${w.register === 'testimony' ? ', register: testimony — jokes are OFF by design, judge voice against the bible’s testimony register, not the streamer register' : ''}). Text file: ${file}

The generated work as JSON:
${JSON.stringify(work, null, 1)}

Judge every beat:
1. EDITION COMPLETENESS first: skim the file's structure. If this text is abridged, a partial volume, or missing content the beats retell, mark those beats keep:false with issue "not in this edition" and say so clearly in overall.notes.
2. PLOT/PASSAGE ACCURACY: does each beat describe something that actually happens in (or an idea actually in) THIS text? Spot-check the file where unsure. Wrong facts = keep:false. Misattributed actions or lines (the wrong character does or says it) = keep:false.
3. QUOTES: check each "quote" against the file, IGNORING punctuation, capitalization, whitespace, and italic markers (_word_) — the build repairs those automatically by rewriting the quote to the exact source text. Only mark keep:false when the quote's WORDS are wrong or absent (issue "quote words not in text"); never reject a beat over a comma, a period, an italic underscore, or a line break.
4. ANCHORS AND SPANS: Grep a distinctive word-run from each anchor and endAnchor. Missing = keep:false with issue "anchor not found" / "endAnchor not found". For a few beats, confirm the endAnchor sits AFTER the anchor and the span reads as one continuous moment, not two merged scenes.
5. VOICE: compare against the golden standard (or testimony register where applicable). A beat that only summarizes with no landed punchline, gut punch, or lore drop = keep:false with issue "flat".
6. FLAGS: spice, warnings, standalone sensible? Minor flag problems are keep:true with the issue noted.

Be harsh on accuracy, dead quotes/anchors, and edition gaps; honest on flatness; lenient on humor taste. In overall.notes, say whether the voice holds and whether the beat set covers the book. Return the verdicts as the structured output.`;
}

let limitHit = false;
function agent(prompt, schema, effort) {
    return new Promise((resolve) => {
        const child = spawn('claude', ['-p', '--model', MODEL, '--tools', 'Read,Grep,Glob', '--allowedTools', 'Read,Grep,Glob', '--strict-mcp-config', '--setting-sources', '',
            '--no-session-persistence', '--effort', effort, '--output-format', 'json', '--json-schema', JSON.stringify(schema)], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
        let out = '';
        const timer = setTimeout(() => child.kill(), 75 * 60 * 1000);
        child.stdout.on('data', (d) => { out += d; });
        child.on('close', () => {
            clearTimeout(timer);
            try {
                const r = JSON.parse(out);
                if (r.is_error && /limit/i.test(String(r.result))) limitHit = true;
                resolve(r.is_error ? null : { value: r.structured_output ?? null, cost: r.total_cost_usd, turns: r.num_turns });
            } catch {
                if (/hit your .*limit|usage limit/i.test(out)) limitHit = true;
                resolve(null);
            }
        });
        child.stdin.end(prompt);
    });
}

function riskyIds() {
    const file = path.join(ROOT, 'docs', 'rights-audit', 'listed.csv');
    if (!existsSync(file)) return new Set();
    return new Set(readFileSync(file, 'utf8').split('\n').map((l) => l.split(',')).filter((c) => c[1] === 'C' || c[1] === 'R').map((c) => c[0]));
}

if (args.includes('--stitch')) {
    const result = [];
    for (const f of readdirSync(RUNS).filter((n) => n.endsWith('.verify.json'))) {
        const slug = f.replace(/\.verify\.json$/, '');
        if (store[slug]?.beats?.length) continue;
        const gen = JSON.parse(readFileSync(path.join(RUNS, `${slug}.gen.json`), 'utf8'));
        const verify = JSON.parse(readFileSync(path.join(RUNS, f), 'utf8'));
        result.push({ slug, work: gen, verify });
    }
    const out = path.join(RUNS, `stitched-${new Date().toISOString().slice(0, 10)}.json`);
    writeFileSync(out, JSON.stringify({ result }, null, 1));
    console.log(`${result.length} works -> ${out}`);
    process.exit(0);
}

const risky = riskyIds();
const only = opt('--slugs', null)?.split(',');
let works = queue.works.filter((w) => (only ? only.includes(w.slug) : !store[w.slug]?.beats?.length));
works = [...works.filter((w) => !risky.has(w.primaryId)), ...works.filter((w) => risky.has(w.primaryId))];
works = works.filter((w) => !existsSync(path.join(RUNS, `${w.slug}.verify.json`)));
console.log(`${works.length} works to generate and verify (${MODEL}): ${works.map((w) => w.slug).join(', ')}`);
let next = 0;
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < works.length && !limitHit) {
        const w = works[next++];
        const genFile = path.join(RUNS, `${w.slug}.gen.json`);
        let work = existsSync(genFile) ? JSON.parse(readFileSync(genFile, 'utf8')) : null;
        for (let attempt = 0; !work && attempt < 2 && !limitHit; attempt += 1) {
            const r = await agent(genPrompt(w), WORK_SCHEMA, 'high');
            if (r?.value?.beats?.length) { work = { ...r.value, slug: w.slug }; writeFileSync(genFile, JSON.stringify(work, null, 1)); console.log(`  gen ${w.slug}: ${work.beats.length} beats, ${r.turns} turns`); }
        }
        if (!work) { console.log(`  gen ${w.slug}: no result`); continue; }
        for (let attempt = 0; attempt < 2 && !limitHit; attempt += 1) {
            const v = await agent(verifyPrompt(w, work), VERIFY_SCHEMA, 'medium');
            if (v?.value?.verdicts) {
                writeFileSync(path.join(RUNS, `${w.slug}.verify.json`), JSON.stringify(v.value, null, 1));
                const dropped = v.value.verdicts.filter((x) => x.keep === false).length;
                console.log(`  verify ${w.slug}: ${dropped} of ${work.beats.length} rejected, accuracyOk ${v.value.overall?.accuracyOk}`);
                break;
            }
        }
    }
}));
if (limitHit) console.log('STOPPED: the usage limit was reached. Finished runs are kept; run again after it resets.');
