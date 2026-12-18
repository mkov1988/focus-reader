/**
 * The two id lists that sit outside the Gutenberg catalog's normal flow:
 *
 *   WITHDRAWN  ids we must never bundle or serve (data-src/withdrawn.json):
 *              their text is still under copyright.
 *   ORIGINALS  books that are not from Gutenberg at all, whose text we own
 *              and keep committed in data-src/originals/<id>.txt
 *              (data-src/originals/originals.json). They have no gutenberg.org
 *              edition, so nothing may fetch, "repair" or re-mirror them from
 *              there; stageOriginals() copies them into public/books instead.
 *
 * Every generator that pulls ids from Gutendex or the mirror imports this, so
 * a catalog refresh cannot bring a withdrawn book back and cannot overwrite an
 * original with someone else's edition.
 */
import { readFileSync, existsSync, mkdirSync, copyFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const withdrawnDoc = JSON.parse(readFileSync(path.join(ROOT, 'data-src', 'withdrawn.json'), 'utf8'));
const originalsDoc = JSON.parse(readFileSync(path.join(ROOT, 'data-src', 'originals', 'originals.json'), 'utf8'));

/** id -> { title, author, reason, withdrawn, replacedBy? } */
export const WITHDRAWN_INFO = withdrawnDoc.ids;
export const WITHDRAWN = new Set(Object.keys(WITHDRAWN_INFO));
export const isWithdrawn = (id) => WITHDRAWN.has(String(id));

/** id -> { title, author, source, replaces?, ... } */
export const ORIGINALS = originalsDoc.books;
export const ORIGINAL_IDS = new Set(Object.keys(ORIGINALS));
export const isOriginal = (id) => ORIGINAL_IDS.has(String(id));

/** The committed text of an original. */
export const originalTextPath = (id) => path.join(ROOT, 'data-src', 'originals', `${id}.txt`);

/**
 * Copy every original's committed text into public/books/<id>.txt. An
 * original's served bytes must never change under the same id (phones cache
 * book text forever and the site serves it immutable), so a target that
 * already exists with different bytes is an error: a revised text ships under
 * a new id. Returns the ids staged.
 */
export function stageOriginals({ booksDir = path.join(ROOT, 'public', 'books') } = {}) {
    mkdirSync(booksDir, { recursive: true });
    const staged = [];
    for (const id of ORIGINAL_IDS) {
        const src = originalTextPath(id);
        if (!existsSync(src)) throw new Error(`original ${id}: missing ${path.relative(ROOT, src)}`);
        const dest = path.join(booksDir, `${id}.txt`);
        const want = readFileSync(src);
        if (existsSync(dest)) {
            if (!readFileSync(dest).equals(want)) {
                throw new Error(`original ${id}: ${path.relative(ROOT, dest)} differs from ${path.relative(ROOT, src)}. A served text never changes under the same id; give a revised text a new id (data-src/originals/README.md).`);
            }
        } else {
            copyFileSync(src, dest);
        }
        staged.push(id);
    }
    return staged;
}
