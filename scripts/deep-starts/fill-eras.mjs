/**
 * Give a listed book its era where the opening-pages pass left it blank:
 * one small call per book, from its opening pages and (where the whole-book
 * read left notes) the readers' summaries.
 *
 *   node scripts/deep-starts/fill-eras.mjs
 *
 * Writes meta.json's `era` (six words or fewer) only where it is empty. A
 * work with no setting gets when and where it was written.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listedBooks } from './listed-books.mjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '..', '..');
const meta = JSON.parse(readFileSync(path.join(DIR, 'meta.json'), 'utf8'));
const todo = listedBooks().filter((b) => meta[b.id] && !String(meta[b.id].era ?? '').trim());

function ask(prompt) {
    return new Promise((resolve) => {
        const child = spawn('claude', ['-p', '--model', 'sonnet', '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence', '--effort', 'low',
            '--system-prompt', 'You answer with one JSON object and nothing else.', '--output-format', 'json'], { cwd: ROOT, stdio: ['pipe', 'pipe', 'ignore'] });
        let out = '';
        child.stdout.on('data', (d) => { out += d; });
        child.on('close', () => { try { const t = String(JSON.parse(out).result ?? ''); resolve(JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1))); } catch { resolve(null); } });
        child.stdin.end(prompt);
    });
}

let filled = 0;
let next = 0;
await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < todo.length) {
        const b = todo[next++];
        const opening = readFileSync(path.join(ROOT, 'public', 'books', `${b.id}.txt`), 'utf8').split('\n').slice(0, 160).join('\n');
        let notes = '';
        for (let n = 1; n <= 3; n += 1) {
            const f = path.join(DIR, 'deep-work', b.id, `notes-0${n}.json`);
            if (existsSync(f)) notes += `\n${JSON.parse(readFileSync(f, 'utf8')).summary}`;
        }
        const r = await ask(`Book: "${b.title}" by ${b.author}. The app says of it: ${meta[b.id].hook}

Answer {"era": "..."}: the time and place the book is set in, in SIX WORDS OR FEWER (like "Regency England" or "1860s Pacific island"). For a work with no setting (essays, a treatise, a reference work, poems), give when and where it was written, like "Written in 1840s England". Give "" only if nothing below tells you. Never use the word "Gutenberg".
${notes ? `\nWhat readers of the book noted:${notes}\n` : ''}
THE OPENING PAGES:
${opening}`);
        const era = String(r?.era ?? '').replace(/\s+/g, ' ').trim();
        if (era && era.split(' ').length <= 6 && !/gutenberg/i.test(era)) { meta[b.id].era = era; filled += 1; }
    }
}));
writeFileSync(path.join(DIR, 'meta.json'), JSON.stringify(meta));
console.log(`era filled for ${filled} of ${todo.length} listed books that had none`);
