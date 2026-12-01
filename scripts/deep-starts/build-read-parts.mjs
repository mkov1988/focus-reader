/**
 * The parts of search-only books a model has read whole, resolved for
 * serving: deep-scenes.json holds them as anchors (merge-deep-pass.mjs puts
 * a book's scenes there when it is not one of the listed, bundled books);
 * this turns each anchor into a word index against the served text.
 *
 *   node scripts/deep-starts/build-read-parts.mjs
 *
 * Fetches each book's text once from the Pages site (the bytes the app
 * reads), or uses mirror/books/<id>.txt when it is on disk, resolves every
 * anchor with the matcher build-scenes.mjs uses, and keeps a book only if at
 * least three of its parts resolve in reading order. Nothing of the text is
 * kept. Writes scripts/deep-starts/read-parts.json,
 * { id: [{ startIndex, label, recap, note? }] }, which build-about-pieces.mjs
 * puts into each such book's served entry. Resumable: a book already in the
 * file is not fetched again.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokenize } from '../build-story-starts.mjs';
import { anchorFinder } from '../lib/anchor-finder.mjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '..', '..');
const OUT = path.join(DIR, 'read-parts.json');
const deep = JSON.parse(readFileSync(path.join(DIR, 'deep-scenes.json'), 'utf8'));
const listed = new Set(Object.keys(JSON.parse(readFileSync(path.join(ROOT, 'src', 'data', 'story-starts.json'), 'utf8'))));
const out = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : {};
const todo = Object.keys(deep).filter((id) => !listed.has(id) && !(id in out) && Array.isArray(deep[id]) && deep[id].length);

async function textOf(id) {
    const local = path.join(ROOT, 'mirror', 'books', `${id}.txt`);
    if (existsSync(local)) return readFileSync(local, 'utf8');
    for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
            const res = await fetch(`https://focus-reader-48z.pages.dev/books/${id}.txt`);
            if (res.ok && !(res.headers.get('content-type') || '').includes('text/html')) return await res.text();
            if (res.status === 404) return null;
        } catch { /* try again */ }
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
    return null;
}

let next = 0;
let dropped = 0;
await Promise.all(Array.from({ length: 12 }, async () => {
    while (next < todo.length) {
        const id = todo[next++];
        const text = await textOf(id);
        if (text === null) { dropped += 1; continue; }
        const find = anchorFinder(tokenize(text));
        const parts = [];
        let prev = -1;
        for (const s of deep[id]) {
            const at = find(String(s.anchor ?? ''));
            if (at <= prev || /gutenberg/i.test(`${s.label} ${s.recap} ${s.note ?? ''}`)) continue;
            prev = at;
            parts.push({ startIndex: at, label: String(s.label ?? '').trim(), recap: String(s.recap ?? '').trim(), ...(s.note ? { note: String(s.note).trim() } : {}) });
        }
        if (parts.length >= 3) out[id] = parts; else dropped += 1;
    }
}));
const keys = Object.keys(out).sort((a, b) => Number(a) - Number(b));
writeFileSync(OUT, '{\n' + keys.map((k) => `${JSON.stringify(k)}:${JSON.stringify(out[k])}`).join(',\n') + '\n}\n');
console.log(`read-parts.json: ${keys.length} search-only books with parts (${todo.length} looked at this run, ${dropped} dropped for fewer than three parts resolving or no served text)`);
