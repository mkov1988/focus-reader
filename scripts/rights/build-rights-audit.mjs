/**
 * The rights audit: for every book the app can show, who wrote it, who
 * translated or introduced it, when each of them died, and what that means
 * for selling the app outside the US. LEGAL.md makes a lawyer's review of
 * the title list the gate before payments go live; this builds that list.
 * It is a sorting aid for the lawyer, not legal advice.
 *
 *   python3 -I scripts/rights/extract-catalog.py <rdf-files.tar.bz2>   (once; see that file)
 *   node scripts/fetch-data-plane.mjs                                  (public/books, for the text scan)
 *   node scripts/rights/build-rights-audit.mjs
 *
 * Writes docs/rights-audit/:
 *   listed.csv      every book the app lists, narrates or retells, one row each
 *   long-tail.csv   the search-only books that are not clear under life + 70
 *   summary.json    the counts README.md quotes
 *
 * Sources: the official mirror's catalog records (scripts/rights/.catalog.json:
 * names, roles, birth and death years, the US rights line) and, for listed
 * books, a scan of the served text (public/books/<id>.txt) for copyright
 * lines and translation or introduction credits the catalog does not carry.
 *
 * Tiers, judged as of 1 January AS_OF (the year the app would launch). The
 * people who count are the CORE roles (author, translator, adapter, compiler,
 * librettist) plus the SEPARABLE ones (introduction, afterword, notes,
 * commentary, editor, contributor), whose material could be cut from a text;
 * illustrators and other image roles do not count because the app serves
 * plain text without pictures.
 *   R  the US rights line says copyrighted: posted with the holder's permission
 *   C  a core person died in AS_OF - 70 or later: protected in life + 70
 *      countries (EU, UK, Australia, most of the world)
 *   S  only separable material is protected that way (an introduction, notes)
 *   E  core people all died by AS_OF - 71, but some in AS_OF - 80 .. AS_OF - 71:
 *      clear in life + 70, still protected in the few life + 80 or longer
 *      countries (Spain for deaths before 1987, Colombia, Mexico)
 *   A  every counted person died by AS_OF - 101: clear even in life + 100 terms
 *   B  clear in life + 70 and life + 80, not yet in life + 100
 *   U  a core person has no death year and was born after UNKNOWN_SAFE_BIRTH,
 *      or has no dates at all: needs a look
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listedBooks } from '../deep-starts/listed-books.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, 'docs', 'rights-audit');
const read = (rel) => JSON.parse(readFileSync(path.join(ROOT, rel), 'utf8'));
const AS_OF = Number(process.env.AS_OF || 2027);
/** Someone with no death year born before this has surely been dead 100 years. */
const UNKNOWN_SAFE_BIRTH = AS_OF - 200;

const CORE = new Set(['aut', 'trl', 'adp', 'com', 'lbt', 'cmp', 'arr', 'dub']);
const SEPARABLE = new Set(['aui', 'aft', 'ann', 'cmm', 'edt', 'ctb', 'clb', 'oth', 'unk', 'trc', 'cnd', 'pbl', 'frg']);
const ROLE_NAMES = {
    aut: 'author', trl: 'translator', adp: 'adapter', com: 'compiler', lbt: 'librettist', cmp: 'composer', arr: 'arranger', dub: 'doubtful author',
    aui: 'introduction', aft: 'afterword', ann: 'annotator', cmm: 'commentator', edt: 'editor', ctb: 'contributor', clb: 'collaborator',
    oth: 'other', unk: 'unknown role', trc: 'transcriber', cnd: 'conductor', pbl: 'publisher', frg: 'forger',
};
/** Names that stand for no one in particular: no dates will ever come. */
const NOBODY = /^(anonymous|unknown|various)\b/i;

const catalog = read('scripts/rights/.catalog.json');
const meta = read('scripts/deep-starts/meta.json');
const narration = read('public/narration-v1.json').books;
const modernity = read('data-src/modernity-queue.json').works;
const vibesText = readFileSync(path.join(ROOT, 'src', 'data', 'vibes.json'), 'utf8');

// ── Which surfaces carry each book ─────────────────────────────────────
const listed = listedBooks();
const surfaces = new Map();
const mark = (id, s) => { id = String(id); if (!surfaces.has(id)) surfaces.set(id, new Set()); surfaces.get(id).add(s); };
for (const b of listed) mark(b.id, b.shelf ? 'shelf' : 'home');
for (const b of listed) if (vibesText.includes(`"${b.id}"`)) mark(b.id, 'vibe');
for (const id of Object.keys(narration)) mark(id, 'narrated');
for (const w of modernity) for (const id of w.ids) mark(id, 'modernity');
const reachable = new Set([...Object.keys(meta), ...surfaces.keys()]);

// ── One person's standing ──────────────────────────────────────────────
/** The year this person's work is clear under a life + `term` rule (or null if unknown). */
function clearYear(p, term) {
    const [, name, birth, death] = p;
    if (death != null) return death + term + 1;
    // The catalog dates the ancients by century: "Sunzi, active 6th century B.C.".
    const active = /\bactive\b.*?(\d+)(st|nd|rd|th) century( B\.C\.)?/i.exec(name);
    if (active) return (active[3] ? -100 * (Number(active[1]) - 1) : 100 * Number(active[1])) + term + 1;
    if (/\bB\.C\./.test(name)) return term + 1;
    if (birth != null && birth < UNKNOWN_SAFE_BIRTH) return birth + 100 + term + 1;
    if (NOBODY.test(name)) return null;
    return null;
}
const who = (p) => `${p[1] || '?'} (${ROLE_NAMES[p[0]] ?? p[0]}, ${p[2] ?? '?'}-${p[3] ?? '?'})`;

// ── The text scan (listed books only) ──────────────────────────────────
const SCAN_LINES = 900;
const COPYRIGHT = /\bcopyright(ed)?\b|©|\(c\)\s*1[89]\d\d|all rights reserved/i;
const TRANSLATED = /\b(translated|translation|rendered into english|done into english|englished)\b[^.]{0,80}\bby\b/i;
const INTRO = /\b(introduction|preface|foreword|notes|afterword|commentary|edited)\b[^.]{0,30}\bby\b|\bwith an? (introduction|preface|foreword)\b/i;
function scanText(id) {
    const file = path.join(ROOT, 'public', 'books', `${id}.txt`);
    if (!existsSync(file)) return null;
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    const hits = { copyright: [], translated: [], intro: [] };
    const clip = (s) => s.trim().replace(/\s+/g, ' ').slice(0, 140);
    lines.forEach((line, i) => {
        if (COPYRIGHT.test(line) && hits.copyright.length < 3) hits.copyright.push(`L${i + 1}: ${clip(line)}`);
        if (i >= SCAN_LINES) return;
        if (TRANSLATED.test(line) && hits.translated.length < 2) hits.translated.push(`L${i + 1}: ${clip(line)}`);
        if (INTRO.test(line) && hits.intro.length < 2) hits.intro.push(`L${i + 1}: ${clip(line)}`);
    });
    return hits;
}

// ── One book's tier ────────────────────────────────────────────────────
function judge(id, withText) {
    const rec = catalog[id];
    if (!rec) return { id, tier: 'U', why: ['no catalog record'], rec: null, text: withText ? scanText(id) : null };
    const why = [];
    const counted = rec.people.filter((p) => CORE.has(p[0]) || SEPARABLE.has(p[0]));
    const core = counted.filter((p) => CORE.has(p[0]));
    const separable = counted.filter((p) => SEPARABLE.has(p[0]));
    const isTranslation = rec.alt.some((a) => /\.\s*english\b/i.test(a)) || rec.people.some((p) => p[0] === 'trl');
    let tier;
    const late = (ps, term) => ps.filter((p) => { const y = clearYear(p, term); return y != null && y > AS_OF; });
    const unknown = (ps) => ps.filter((p) => clearYear(p, 70) == null);
    if (/copyright/i.test(rec.rights)) {
        tier = 'R';
        why.push(`US rights line: "${rec.rights}"`);
    } else if (late(core, 70).length) {
        tier = 'C';
        why.push(...late(core, 70).map((p) => `${who(p)}: protected under life+70 until ${p[3] + 71}`));
    } else if (unknown(core).length || !core.length) {
        tier = 'U';
        if (!core.length) why.push('no author or translator on record');
        why.push(...unknown(core).map((p) => `${who(p)}: no death year`));
    } else if (late(separable, 70).length) {
        tier = 'S';
        why.push(...late(separable, 70).map((p) => `${who(p)}: protected under life+70 until ${p[3] + 71}`));
    } else if (late(core, 80).length) {
        tier = 'E';
        why.push(...late(core, 80).map((p) => `${who(p)}: life+80 countries until ${p[3] + 81}`));
    } else if (late(counted, 100).length || unknown(separable).length) {
        tier = 'B';
    } else {
        tier = 'A';
    }
    if (isTranslation && !rec.people.some((p) => p[0] === 'trl')) why.push('a translation with no translator on record');
    if (tier !== 'U' && unknown(separable).length) why.push(...unknown(separable).map((p) => `${who(p)}: no death year (separable)`));
    const text = withText ? scanText(id) : null;
    if (text?.copyright.length) why.push('the served text carries a copyright line');
    if (text?.translated.length && !rec.people.some((p) => p[0] === 'trl')) why.push('the text credits a translator the catalog does not name');
    if (text?.intro.length && !separable.length) why.push('the text credits an introduction, notes or editor the catalog does not name');
    return { id, tier, why, rec, text, isTranslation };
}

// ── Build ──────────────────────────────────────────────────────────────
mkdirSync(OUT, { recursive: true });
const csv = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const people = (rec, roles) => (rec?.people ?? []).filter((p) => roles.has(p[0])).map(who).join('; ');
const OTHER = new Set(Object.keys(ROLE_NAMES).filter((r) => !CORE.has(r)));

const listedIds = [...surfaces.keys()];
const listedRows = listedIds.map((id) => judge(id, true));
const ORDER = 'RCUSEBA';
listedRows.sort((a, b) => ORDER.indexOf(a.tier) - ORDER.indexOf(b.tier) || Number(a.id) - Number(b.id));
const head = ['id', 'tier', 'title', 'surfaces', 'authors and translators', 'introductions, notes, editors', 'us_rights', 'language', 'translation', 'why', 'text: copyright lines', 'text: translation credit', 'text: introduction credit', 'source'];
writeFileSync(path.join(OUT, 'listed.csv'), [head.map(csv).join(','), ...listedRows.map((r) => [
    r.id, r.tier, r.rec?.title ?? '', [...surfaces.get(r.id)].sort().join(' '),
    people(r.rec, CORE), people(r.rec, OTHER), r.rec?.rights ?? '', (r.rec?.lang ?? []).join(' '), r.isTranslation ? 'yes' : '',
    r.why.join(' | '), (r.text?.copyright ?? []).join(' | '), (r.text?.translated ?? []).join(' | '), (r.text?.intro ?? []).join(' | '),
    `https://www.gutenberg.org/ebooks/${r.id}`,
].map(csv).join(','))].join('\n') + '\n');

const tail = [...reachable].filter((id) => !surfaces.has(id)).map((id) => judge(id, false));
const tailFlagged = tail.filter((r) => 'RCU'.includes(r.tier)).sort((a, b) => ORDER.indexOf(a.tier) - ORDER.indexOf(b.tier) || Number(a.id) - Number(b.id));
writeFileSync(path.join(OUT, 'long-tail.csv'), [['id', 'tier', 'title', 'authors and translators', 'why'].join(','), ...tailFlagged.map((r) => [
    r.id, r.tier, r.rec?.title ?? '', people(r.rec, CORE), r.why.join(' | '),
].map(csv).join(','))].join('\n') + '\n');

const count = (rows) => Object.fromEntries([...ORDER].map((t) => [t, rows.filter((r) => r.tier === t).length]));
const by = (s) => listedRows.filter((r) => surfaces.get(r.id).has(s));
const summary = {
    asOf: AS_OF,
    listed: { total: listedRows.length, tiers: count(listedRows) },
    home: { total: by('home').length, tiers: count(by('home')) },
    vibe: { total: by('vibe').length, tiers: count(by('vibe')) },
    narrated: { total: by('narrated').length, tiers: count(by('narrated')) },
    modernity: { total: by('modernity').length, tiers: count(by('modernity')) },
    longTail: { total: tail.length, tiers: count(tail) },
    listedTranslations: listedRows.filter((r) => r.isTranslation).length,
    listedTextCopyrightLines: listedRows.filter((r) => r.text?.copyright.length).length,
    listedNoTranslatorOnRecord: listedRows.filter((r) => r.why.includes('a translation with no translator on record')).length,
};
writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify(summary, null, 1));
