/**
 * Exercises functions/books/[id].js locally with a mocked Pages context: the
 * static-first ladder (including the SPA-fallback sniff), the R2 door, the
 * withdrawn-id refusal, the method guard and the 404 headers, without a
 * deploy. (A preview deploy's curl checks are still the truth for the real
 * edge; this pins the logic.) Twin of test-covers-function.mjs.
 *
 *   node scripts/test-books-function.mjs
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { onRequest } = await import(pathToFileURL(path.join(ROOT, 'functions', 'books', '[id].js')).href);

let failures = 0;
const check = (label, cond, detail = '') => {
    if (cond) { console.log(`ok  ${label}`); } else { console.error(`FAIL ${label} ${detail}`); failures++; }
};

// Static surface: 84.txt is bundled, and so is a stale copy of a withdrawn
// book; everything else gets the SPA fallback (index.html, status 200)
// exactly like Pages does.
const STATIC = { '84.txt': 'static-text', '5200.txt': 'stale-static-copy', '9000001.txt': 'our-own-text' };
const STORE = {
    'books/1342.txt': { body: 'r2-text', size: 7 },
    'books/34323.txt': { body: 'r2-copy-of-withdrawn', size: 20 },
};
const ctx = (method, id) => ({
    request: { method },
    params: { id },
    env: {
        ASSETS: {
            fetch: async () => STATIC[id]
                ? new Response(STATIC[id], { status: 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
                : new Response('<!doctype html><title>Focus Reader</title>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
        },
        BOOKS: { get: async (key) => STORE[key] ?? null },
    },
});

{
    const res = await onRequest(ctx('GET', '84.txt'));
    check('GET static book: 200 from ASSETS', res.status === 200 && (await res.text()) === 'static-text');
}
{
    const res = await onRequest(ctx('GET', '9000001.txt'));
    check('GET original 9000001: 200 from ASSETS', res.status === 200 && (await res.text()) === 'our-own-text');
}
{
    const res = await onRequest(ctx('GET', '1342.txt'));
    check('GET R2 book: 200', res.status === 200);
    check('GET R2 book: text/plain', (res.headers.get('Content-Type') || '').startsWith('text/plain'));
    check('GET R2 book: immutable cache', (res.headers.get('Cache-Control') || '').includes('immutable'));
    check('GET R2 book: CORS wildcard', res.headers.get('Access-Control-Allow-Origin') === '*');
    check('GET R2 book: body from the bucket', (await res.text()) === 'r2-text');
}
{
    const res = await onRequest(ctx('HEAD', '1342.txt'));
    check('HEAD R2 book: 200 with Content-Length, empty body', res.status === 200 && res.headers.get('Content-Length') === '7' && res.body === null);
}
// Withdrawn ids (data-src/withdrawn.json) are 404 even when a stale static
// copy or an R2 object still exists.
for (const id of ['5200.txt', '34323.txt']) {
    const res = await onRequest(ctx('GET', id));
    check(`GET withdrawn ${id}: 404 with CORS`, res.status === 404 && res.headers.get('Access-Control-Allow-Origin') === '*');
}
{
    const res = await onRequest(ctx('HEAD', '5200.txt'));
    check('HEAD withdrawn 5200.txt: 404, empty body', res.status === 404 && res.body === null);
}
{
    const res = await onRequest(ctx('GET', '85.txt'));
    check('GET missing everywhere: 404 with CORS, not the SPA page', res.status === 404 && res.headers.get('Access-Control-Allow-Origin') === '*');
}
{
    const res = await onRequest(ctx('POST', '84.txt'));
    check('POST: 405 with Allow', res.status === 405 && res.headers.get('Allow') === 'GET, HEAD');
}

console.log('');
if (failures) { console.error(`${failures} failure(s).`); process.exit(1); }
console.log('books function contract holds.');
