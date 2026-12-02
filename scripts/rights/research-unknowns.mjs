/**
 * Look up what the catalog does not say, for the listed books the rights
 * audit (build-rights-audit.mjs) cannot place: a person with no death year,
 * a work with no author on record, a translation whose translator is not
 * named, or a text that credits someone the catalog leaves out. One model
 * call per book, with web search, reading the title pages of the served
 * text; the answer names its sources so the lawyer can check them.
 *
 *   node scripts/rights/research-unknowns.mjs              every book that needs it and has no answer yet
 *   node scripts/rights/research-unknowns.mjs --ids 2638,21
 *   node scripts/rights/research-unknowns.mjs --redo        ask again even where an answer exists
 *
 * Writes scripts/rights/research/<id>.json; build-rights-audit.mjs reads them.
 * Stops cleanly at the account's usage limit; a rerun asks only what is missing.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '..', '..');
const OUT = path.join(DIR, 'research');
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const MODEL = opt('--model', 'sonnet');
const CONCURRENCY = Number(opt('--concurrency', 6));
mkdirSync(OUT, { recursive: true });

const catalog = JSON.parse(readFileSync(path.join(DIR, '.catalog.json'), 'utf8'));
let limitHit = false;

function ask(prompt) {
    return new Promise((resolve) => {
        const child = spawn('claude', ['-p', '--model', MODEL, '--tools', 'WebSearch', '--allowedTools', 'WebSearch', '--strict-mcp-config', '--setting-sources', '',
            '--no-session-persistence', '--effort', 'medium', '--output-format', 'json',
            '--system-prompt', 'You research the copyright standing of old books for a lawyer. You check facts with web search and never guess a date you cannot support. You answer with one JSON object and nothing else.'],
        { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
        let out = '';
        const timer = setTimeout(() => child.kill(), 10 * 60 * 1000);
        child.stdout.on('data', (d) => { out += d; });
        child.on('close', () => {
            clearTimeout(timer);
            try {
                const r = JSON.parse(out);
                if (r.is_error && /limit/i.test(String(r.result))) limitHit = true;
                resolve(r.is_error ? null : String(r.result ?? ''));
            } catch {
                if (/hit your .*limit|usage limit/i.test(out)) limitHit = true;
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

/** The title pages: the first lines of the served text that carry words. */
function opening(id) {
    const file = path.join(ROOT, 'public', 'books', `${id}.txt`);
    if (!existsSync(file)) return '(text not available)';
    const lines = readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim());
    return lines.slice(0, 140).map((l) => l.slice(0, 200)).join('\n');
}

function prompt(id, why) {
    const rec = catalog[id];
    const people = (rec?.people ?? []).map(([role, name, b, d]) => `  ${role}: ${name} (born ${b ?? '?'}, died ${d ?? '?'})`).join('\n') || '  (none)';
    return `A reading app sells access to this book worldwide. Its text is public domain in the USA. Outside the USA most countries protect a work until 70 years after the death of each person whose words are in it (the author; for a translation, the translator too; for an anthology, each contributor; an introduction or notes by someone else count separately).

Book id ${id}: "${rec?.title ?? '?'}"
Language of the text: ${(rec?.lang ?? []).join(', ') || '?'}
What the catalog records (relator codes: aut author, trl translator, edt editor, aui introduction, ctb contributor, com compiler):
${people}
Why it needs research: ${why.join('; ')}

The opening lines of the text as the app serves it (its title pages):
---
${opening(id)}
---

Work out whose words are in THIS text and when each of them died. Use web search for anyone whose death year you are not certain of (obscure translators, pen names, editors). If the text is an anthology or a periodical with many contributors, say so and name the latest-dying contributors you can identify, or say they cannot be determined.

Answer with ONE JSON object:
{
 "people": [ { "name": "...", "role": "author" | "translator" | "editor" | "introduction" | "notes" | "contributor", "born": year or null, "died": year or null, "confidence": "high" | "medium" | "low", "source": "a URL you used, or \\"general knowledge\\"" } ],
 "anthology": true if many separate contributors' words are in the text, else false,
 "firstPublished": the year this text (this edition or translation) was first published, or null,
 "clearLife70": the first year (from 1 January) in which every person's words in this text are clear under a life + 70 rule, or null if it cannot be determined,
 "note": one or two plain sentences for the lawyer: what decides this book's standing outside the USA, and anything doubtful
}`;
}

/** The books the audit leaves unplaced (the same reasons build-rights-audit.mjs prints). */
function needy() {
    const file = path.join(ROOT, 'docs', 'rights-audit', 'listed.csv');
    if (!existsSync(file)) throw new Error('run node scripts/rights/build-rights-audit.mjs first');
    const rows = parseCsv(readFileSync(file, 'utf8'));
    const head = rows.shift();
    const col = (n) => head.indexOf(n);
    return rows.filter((r) => r[col('tier')] === 'U'
        || /no translator on record|credits a translator the catalog does not name/.test(r[col('why')]))
        .map((r) => ({ id: r[col('id')], why: r[col('why')].split(' | ').filter(Boolean) }));
}

function parseCsv(text) {
    const rows = [];
    let row = [], cell = '', quoted = false;
    for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        if (quoted) {
            if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') quoted = false; else cell += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else cell += ch;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows;
}

const only = opt('--ids', null)?.split(',');
let jobs = only ? only.map((id) => ({ id, why: ['asked for by id'] })) : needy();
if (!args.includes('--redo')) jobs = jobs.filter((j) => !existsSync(path.join(OUT, `${j.id}.json`)));
console.log(`${jobs.length} books to research`);
let next = 0, done = 0, failed = 0;
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < jobs.length && !limitHit) {
        const job = jobs[next++];
        let answer = null;
        for (let attempt = 0; attempt < 2 && !answer && !limitHit; attempt += 1) {
            const r = parseJson(await ask(prompt(job.id, job.why)));
            if (r && Array.isArray(r.people) && typeof r.note === 'string') answer = r;
        }
        if (answer) {
            writeFileSync(path.join(OUT, `${job.id}.json`), JSON.stringify({ id: job.id, model: MODEL, asked: new Date().toISOString().slice(0, 10), why: job.why, ...answer }, null, 1) + '\n');
            done += 1;
        } else if (!limitHit) failed += 1;
        if ((done + failed) % 20 === 0) console.log(`  ${done} answered, ${failed} failed`);
    }
}));
console.log(`answered ${done}, failed ${failed}${limitHit ? '; STOPPED at the usage limit, run again after it resets' : ''}`);
