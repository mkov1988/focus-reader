/**
 * Put the page check's fixes (check-pages.mjs) into the stores the pickup
 * page is built from, then say what to rebuild.
 *
 *   node scripts/page-check/apply-page-check.mjs            apply every result
 *   node scripts/page-check/apply-page-check.mjs --dry      only count what would change
 *
 * Where each field lives:
 *   hook, era, voice, moods        scripts/deep-starts/meta.json (moods are `tags`)
 *   pacing, cast, themes           scripts/deep-starts/details.json
 *   a listed book's parts          data-src/scenes-src.json (then npm run build:scenes)
 *   a search-only book's parts     scripts/deep-starts/deep-scenes.json (the anchors) AND
 *                                  scripts/deep-starts/read-parts.json (resolved; build-read-parts.mjs
 *                                  never rebuilds a book it already holds)
 * A fix lands only if the field still says what the checker saw (`old`),
 * so applying twice changes nothing, and a field rewritten since the check
 * is left alone and counted as stale. A cast line fixed to "" is taken out.
 *
 * Writes scripts/page-check/applied.json: per book, the fixes that landed,
 * for review and for the about-version notes. Then rebuild:
 *   npm run build:scenes
 *   node scripts/build-about-pieces.mjs     (under the next about version)
 *   npm run export:native -- --only=scenes.json,about.json   (needs the Android repo)
 */
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '..', '..');
const DEEP = path.join(ROOT, 'scripts', 'deep-starts');
const dry = process.argv.includes('--dry');
const FILES = {
    meta: path.join(DEEP, 'meta.json'),
    details: path.join(DEEP, 'details.json'),
    scenesSrc: path.join(ROOT, 'data-src', 'scenes-src.json'),
    deepScenes: path.join(DEEP, 'deep-scenes.json'),
    readParts: path.join(DEEP, 'read-parts.json'),
};
const store = Object.fromEntries(Object.entries(FILES).map(([k, f]) => [k, JSON.parse(readFileSync(f, 'utf8'))]));
const touched = new Set();
const same = (a, b) => JSON.stringify(a ?? '') === JSON.stringify(b ?? '');

const applied = {};
const tally = { applied: 0, stale: 0, books: 0, byKind: {}, byField: {} };
const results = readdirSync(path.join(DIR, 'results')).filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(path.join(DIR, 'results', f), 'utf8')));

/** The listed book's scenes-src entry for part i, if it is still the part the checker saw. */
function listedPart(id, fix) {
    const parts = store.scenesSrc[id];
    if (!Array.isArray(parts)) return null;
    const byIndex = parts[fix.index];
    if (byIndex && (!fix.anchor || byIndex.anchor === fix.anchor)) return byIndex;
    return fix.anchor ? parts.find((p) => p.anchor === fix.anchor) ?? null : null;
}

function applyOne(r, fix) {
    const id = r.id;
    const m = store.meta[id];
    const d = store.details[id];
    switch (fix.field) {
        case 'hook': case 'era': case 'voice':
            if (!m || !same(m[fix.field], fix.old)) return false;
            m[fix.field] = fix.new; touched.add('meta'); return true;
        case 'moods':
            if (!m || !same(m.tags, fix.old)) return false;
            m.tags = fix.new; touched.add('meta'); return true;
        case 'pacing': case 'themes':
            if (!d || !same(d[fix.field], fix.old)) return false;
            d[fix.field] = fix.new; touched.add('details'); return true;
        case 'cast':
            if (!d || !Array.isArray(d.cast) || !same(d.cast[fix.index], fix.old)) return false;
            d.cast[fix.index] = fix.new; touched.add('details'); return true; // "" lines are swept out below
        case 'part': {
            const key = fix.part_field;
            if (r.listed) {
                const p = listedPart(id, fix);
                if (!p || !same(p[key], fix.old)) return false;
                p[key] = fix.new; touched.add('scenesSrc'); return true;
            }
            let hit = false;
            const anchored = (store.deepScenes[id] ?? []).find((p) => fix.anchor && p.anchor === fix.anchor);
            if (anchored && same(anchored[key], fix.old)) { anchored[key] = fix.new; touched.add('deepScenes'); hit = true; }
            const resolved = (store.readParts[id] ?? [])[fix.index];
            if (resolved && same(resolved[key], fix.old)) { resolved[key] = fix.new; touched.add('readParts'); hit = true; }
            return hit;
        }
        default: return false;
    }
}

for (const r of results) {
    const landed = [];
    for (const fix of r.fixes ?? []) {
        if (applyOne(r, fix)) {
            landed.push(fix);
            tally.applied += 1;
            tally.byKind[fix.kind] = (tally.byKind[fix.kind] ?? 0) + 1;
            const f = fix.field + (fix.part_field ? `.${fix.part_field}` : '');
            tally.byField[f] = (tally.byField[f] ?? 0) + 1;
        } else if (!(fix.field === 'cast' ? same(store.details[r.id]?.cast?.[fix.index], fix.new) : false)) {
            tally.stale += 1;
        }
    }
    // Cast lines fixed to "" are taken out.
    const d = store.details[r.id];
    if (d && Array.isArray(d.cast) && d.cast.some((c) => c === '')) d.cast = d.cast.filter((c) => c !== '');
    if (landed.length) { applied[r.id] = landed.map(({ field, index, part_field, kind, why, old, new: now }) => ({ field, index, part_field, kind, why, old, new: now })); tally.books += 1; }
}

console.log(`${results.length} results: ${tally.applied} fixes landed in ${tally.books} books, ${tally.stale} left alone (the field changed since the check, or already applied)`);
console.log('  by kind', JSON.stringify(tally.byKind));
console.log('  by field', JSON.stringify(tally.byField));
if (dry) process.exit(0);
// Each store keeps the layout its own writer gives it (merge-deep-pass.mjs,
// build-read-parts.mjs), so a diff shows only what changed.
for (const k of touched) {
    const s = store[k];
    const text = k === 'scenesSrc' ? JSON.stringify(s, null, 1)
        : k === 'readParts' ? '{\n' + Object.keys(s).map((id) => `${JSON.stringify(id)}:${JSON.stringify(s[id])}`).join(',\n') + '\n}\n'
            : JSON.stringify(s);
    writeFileSync(FILES[k], text);
}
const appliedFile = path.join(DIR, 'applied.json');
const before = existsSync(appliedFile) ? JSON.parse(readFileSync(appliedFile, 'utf8')) : {};
for (const [id, list] of Object.entries(applied)) before[id] = [...(before[id] ?? []), ...list];
writeFileSync(appliedFile, JSON.stringify(before, null, 1) + '\n');
console.log(`wrote ${[...touched].map((k) => path.relative(ROOT, FILES[k])).join(', ') || 'nothing'}; next: npm run build:scenes, then build-about-pieces.mjs under the next version`);

// REPORT.md: what changed, for a person to skim (applied.json is the record).
// Most downloaded first, so the examples are books people know.
const downloads = new Map();
const titles = new Map();
for (const b of JSON.parse(readFileSync(path.join(DEEP, 'popular.json'), 'utf8')).books ?? []) { downloads.set(String(b.id), b.downloads ?? 0); titles.set(String(b.id), b.title); }
for (const b of JSON.parse(readFileSync(path.join(ROOT, 'src', 'data', 'curated.json'), 'utf8'))) { downloads.set(String(b.id), Math.max(downloads.get(String(b.id)) ?? 0, b.downloadCount ?? 0)); titles.set(String(b.id), b.title); }
const all = Object.entries(before).sort((a, b) => (downloads.get(b[0]) ?? 0) - (downloads.get(a[0]) ?? 0));
const kinds = {};
const fields = {};
for (const [, list] of all) for (const f of list) {
    kinds[f.kind] = (kinds[f.kind] ?? 0) + 1;
    const k = f.field + (f.part_field ? `.${f.part_field}` : '');
    fields[k] = (fields[k] ?? 0) + 1;
}
const checked = results.length;
const show = (v) => (Array.isArray(v) ? v.join(', ') : String(v ?? '')).replace(/\|/g, '\\|');
const example = (kind, n) => all.flatMap(([id, list]) => list.filter((f) => f.kind === kind).map((f) => ({ id, ...f }))).slice(0, n)
    .map((f) => `| ${show(String(titles.get(f.id) ?? f.id).replace(/\s*[:;].*$/, ''))} | ${f.field}${f.part_field ? ` ${f.index + 1} ${f.part_field}` : f.field === 'cast' ? ` ${f.index + 1}` : ''} | ${show(f.old)} | ${show(f.new)} | ${show(f.why)} |`).join('\n');
writeFileSync(path.join(DIR, 'REPORT.md'), `# Page check: what changed

Generated by \`node scripts/page-check/apply-page-check.mjs\`; the full record
is \`applied.json\` (every fix with its old and new text and the checker's
reason), and each book's answer is in \`results/<id>.json\`.

${checked} pages checked (the ${results.filter((r) => r.listed).length} listed books and ${results.filter((r) => !r.listed).length} search-only books a model has read);
${all.length} pages changed, ${all.reduce((n, [, l]) => n + l.length, 0)} fixes in all.

| Kind | Fixes |
|---|---|
${Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([k, n]) => `| ${k} | ${n} |`).join('\n')}

| Field | Fixes |
|---|---|
${Object.entries(fields).sort((a, b) => b[1] - a[1]).map(([k, n]) => `| ${k} | ${n} |`).join('\n')}

Kinds: **spoiler** gave away something a first-time reader would want to
discover earlier than the page shows it; **wrong** a fact the checker could
see was wrong; **mismatch** a part's title or recap did not describe the text
where the part begins; **broken** garbled, cut off, or written about the file
instead of the book.

## Examples (most downloaded books first)

### Spoilers

| Book | Field | Was | Now | Why |
|---|---|---|---|---|
${example('spoiler', 12)}

### Wrong

| Book | Field | Was | Now | Why |
|---|---|---|---|---|
${example('wrong', 12)}

### Mismatch and broken

| Book | Field | Was | Now | Why |
|---|---|---|---|---|
${example('mismatch', 6)}
${example('broken', 6)}
`);

