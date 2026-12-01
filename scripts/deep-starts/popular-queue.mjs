/**
 * The most downloaded books that are served but not listed (the search-only
 * books), in download order: the queue for extending the whole-book read
 * past the listed books.
 *
 *   node scripts/deep-starts/popular-queue.mjs --pages 90
 *
 * Reads the public ranking the app's own search uses (gutendex.com,
 * sort=popular, English), 32 books a page and slow (about 45 s a page), six
 * pages at a time. Keeps id, title, author and download count for every
 * ranked book that has a served text (levels.json) and is not on the app's
 * lists. Writes scripts/deep-starts/popular.json; a rerun keeps what it has
 * and fetches only the pages it lacks.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '..', '..');
const OUT = path.join(DIR, 'popular.json');
const pages = Number(process.argv[process.argv.indexOf('--pages') + 1] || 60);
const store = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : { pages: {}, books: [] };
const served = JSON.parse(readFileSync(path.join(DIR, 'levels.json'), 'utf8'));
const listed = new Set(Object.keys(JSON.parse(readFileSync(path.join(ROOT, 'src', 'data', 'story-starts.json'), 'utf8'))));

async function page(n) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
        try {
            const res = await fetch(`https://gutendex.com/books/?sort=popular&languages=en&page=${n}`, { signal: AbortSignal.timeout(180000) });
            if (res.status === 404) return [];
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return (await res.json()).results.map((b) => ({ id: String(b.id), title: b.title, author: (b.authors?.[0]?.name ?? '').replace(/^(.*?), (.*)$/, '$2 $1'), downloads: b.download_count }));
        } catch { await new Promise((r) => setTimeout(r, 5000 * (attempt + 1))); }
    }
    return null;
}

const todo = Array.from({ length: pages }, (_, i) => i + 1).filter((n) => !store.pages[n]);
let next = 0;
await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < todo.length) {
        const n = todo[next++];
        const got = await page(n);
        if (got) { store.pages[n] = got; writeFileSync(OUT, JSON.stringify(store)); }
    }
}));
const seen = new Set();
store.books = Object.keys(store.pages).map(Number).sort((a, b) => a - b).flatMap((n) => store.pages[n])
    .filter((b) => served[b.id]?.words && !listed.has(b.id) && !seen.has(b.id) && seen.add(b.id)).sort((a, b) => b.downloads - a.downloads);
writeFileSync(OUT, JSON.stringify(store));
console.log(`${Object.keys(store.pages).length} pages on file; ${store.books.length} served books that are not listed, by downloads (the first: ${store.books.slice(0, 3).map((b) => `${b.title} ${b.downloads}`).join('; ')})`);
