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
// Retold already (in the store), or only queued for it.
const retold = JSON.parse(readFileSync(path.join(ROOT, 'data-src', 'modernity-src.json'), 'utf8'));
for (const w of modernity) for (const id of w.ids) mark(id, retold[w.slug]?.beats?.length ? 'modernity' : 'modernity-queued');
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

// ── What research-unknowns.mjs found ───────────────────────────────────
const RESEARCH_DIR = path.join(ROOT, 'scripts', 'rights', 'research');
/** Its roles as relator codes. An anthology's contributors count as authors ("ctb*"). */
const RESEARCH_ROLE = { author: 'aut', translator: 'trl', editor: 'edt', introduction: 'aui', notes: 'ann', contributor: 'ctb' };
CORE.add('ctb*');
ROLE_NAMES['ctb*'] = 'contributor to an anthology';
function research(id) {
    const file = path.join(RESEARCH_DIR, `${id}.json`);
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}

// ── The text scan (listed books only) ──────────────────────────────────
const SCAN_LINES = 900;
const COPYRIGHT = /\bcopyright(ed)?\b|©|\(c\)\s*1[89]\d\d|all rights reserved/i;
const TRANSLATED = /\b(translated|translation|rendered into english|done into english|englished)\b[^.]{0,80}\bby\b/i;
const INTRO = /\b(introduction|preface|foreword|notes|afterword|commentary|edited)\b[^.]{0,30}\bby\b|\bwith an? (introduction|preface|foreword)\b/i;
function scanText(id) {
    const file = path.join(ROOT, 'public', 'books', `${id}.txt`);
    if (!existsSync(file)) return null;
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);
    const hits = { copyright: [], translated: [], intro: [], renewal: false };
    const clip = (s) => s.trim().replace(/\s+/g, ' ').slice(0, 140);
    lines.forEach((line, i) => {
        if (COPYRIGHT.test(line) && hits.copyright.length < 3) hits.copyright.push(`L${i + 1}: ${clip(line)}`);
        if (/copyright on this publication was renewed/i.test(`${lines[i - 1] ?? ''} ${line}`)) hits.renewal = true;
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
    // A researched book (research-unknowns.mjs) is judged on the people the
    // research found in its text, not on the catalog's list.
    const found = withText ? research(id) : null;
    const anthology = found?.anthology === true;
    const roster = found ? found.people.map((p) => [RESEARCH_ROLE[p.role] === 'ctb' && anthology ? 'ctb*' : (RESEARCH_ROLE[p.role] ?? 'oth'), p.name, p.born ?? null, p.died ?? null]) : rec.people;
    const counted = roster.filter((p) => CORE.has(p[0]) || SEPARABLE.has(p[0]));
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
    // The ancients and the unnamed have no death year, but research can
    // still say when the whole text is clear; take its word where it gives one.
    const clear = Number(found?.clearLife70);
    if (tier === 'U' && found && Number.isFinite(clear) && found.clearLife70 !== null) {
        if (clear <= AS_OF) { tier = 'B'; why.push(`research: every person in the text clear under life+70 by ${clear}`); }
        else { tier = 'C'; why.push(`research: protected under life+70 until ${clear}`); }
    }
    if (isTranslation && !roster.some((p) => p[0] === 'trl')) why.push('a translation with no translator on record');
    if (tier !== 'U' && unknown(separable).length) why.push(...unknown(separable).map((p) => `${who(p)}: no death year (separable)`));
    const text = withText ? scanText(id) : null;
    if (text?.copyright.length) why.push('the served text carries a copyright line');
    if (text?.renewal) why.push('a transcriber note says the US copyright was not renewed: public domain in the US only by non-renewal');
    if (!found && text?.translated.length && !rec.people.some((p) => p[0] === 'trl')) why.push('the text credits a translator the catalog does not name');
    if (!found && text?.intro.length && !separable.length) why.push('the text credits an introduction, notes or editor the catalog does not name');
    const confidence = found ? ['high', 'medium', 'low'].reduce((worst, c) => (found.people.some((p) => p.confidence === c) ? c : worst), 'high') : '';
    return { id, tier, why, rec, text, isTranslation, found, roster, confidence };
}

// ── Build ──────────────────────────────────────────────────────────────
mkdirSync(OUT, { recursive: true });
const csv = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const people = (list, roles) => (list ?? []).filter((p) => roles.has(p[0])).map(who).join('; ');
const OTHER = new Set(Object.keys(ROLE_NAMES).filter((r) => !CORE.has(r)));

const listedIds = [...surfaces.keys()];
const listedRows = listedIds.map((id) => judge(id, true));
const ORDER = 'RCUSEBA';
listedRows.sort((a, b) => ORDER.indexOf(a.tier) - ORDER.indexOf(b.tier) || Number(a.id) - Number(b.id));
const head = ['id', 'tier', 'title', 'surfaces', 'authors and translators', 'introductions, notes, editors', 'us_rights', 'language', 'translation', 'why', 'basis', 'research confidence', 'first published (research)', 'research note', 'research sources', 'text: copyright lines', 'text: translation credit', 'text: introduction credit', 'source'];
writeFileSync(path.join(OUT, 'listed.csv'), [head.map(csv).join(','), ...listedRows.map((r) => [
    r.id, r.tier, r.rec?.title ?? '', [...surfaces.get(r.id)].sort().join(' '),
    people(r.roster, CORE), people(r.roster, OTHER), r.rec?.rights ?? '', (r.rec?.lang ?? []).join(' '), r.isTranslation ? 'yes' : '',
    r.why.join(' | '), r.found ? 'web research (model, sources given)' : 'catalog', r.confidence, r.found?.firstPublished ?? '', r.found?.note ?? '',
    r.found ? [...new Set(r.found.people.map((p) => p.source).filter((u) => /^https?:/.test(u ?? '')))].join(' ') : '',
    (r.text?.copyright ?? []).join(' | '), (r.text?.translated ?? []).join(' | '), (r.text?.intro ?? []).join(' | '),
    `https://www.gutenberg.org/ebooks/${r.id}`,
].map(csv).join(','))].join('\n') + '\n');

const tail = [...reachable].filter((id) => !surfaces.has(id)).map((id) => judge(id, false));
const tailFlagged = tail.filter((r) => 'RCU'.includes(r.tier)).sort((a, b) => ORDER.indexOf(a.tier) - ORDER.indexOf(b.tier) || Number(a.id) - Number(b.id));
writeFileSync(path.join(OUT, 'long-tail.csv'), [['id', 'tier', 'title', 'authors and translators', 'why'].join(','), ...tailFlagged.map((r) => [
    r.id, r.tier, r.rec?.title ?? '', people(r.roster, CORE), r.why.join(' | '),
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
    modernityQueued: { total: by('modernity-queued').length, tiers: count(by('modernity-queued')) },
    longTail: { total: tail.length, tiers: count(tail) },
    listedTranslations: listedRows.filter((r) => r.isTranslation).length,
    listedTextCopyrightLines: listedRows.filter((r) => r.text?.copyright.length).length,
    listedNoTranslatorOnRecord: listedRows.filter((r) => r.why.includes('a translation with no translator on record')).length,
    listedResearched: listedRows.filter((r) => r.found).length,
    listedUsOnlyByNonRenewal: listedRows.filter((r) => r.text?.renewal).length,
};
writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify(summary, null, 1));

// ── Leftovers: what the strip leaves in listed texts (LEGAL.md question 1) ──
// The trademark phrase itself is stripped; these are links, "this etext"
// notes and the "PG" abbreviation. A mention of Johannes Gutenberg the
// printer is history, not a reference to the project: it is listed apart.
const LEFT = [
    ['url', /gutenberg\.(org|net)|\bpglaf\b/i],
    ['etext', /\be-?texts?\b/i],
    ['pg', /\bPG\b/],
    ['gutenberg (other)', /gutenberg/i],
];
const leftovers = [];
for (const id of listedIds) {
    const file = path.join(ROOT, 'public', 'books', `${id}.txt`);
    if (!existsSync(file)) continue;
    const found = [];
    readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
        const kind = LEFT.find(([, re]) => re.test(line))?.[0];
        if (kind) found.push({ kind, line: i + 1, text: line.trim().replace(/\s+/g, ' ').slice(0, 140) });
    });
    if (found.length) leftovers.push({ id, found });
}
const printer = (f) => f.kind === 'gutenberg (other)' && /johann|printer|printing|press|mainz|bible|type/i.test(f.text);
writeFileSync(path.join(OUT, 'leftovers.csv'), [['id', 'title', 'surfaces', 'kinds', 'lines', 'first lines'].map(csv).join(','), ...leftovers.map(({ id, found }) => [
    id, catalog[id]?.title ?? '', [...surfaces.get(id)].sort().join(' '),
    [...new Set(found.map((f) => (printer(f) ? 'printer' : f.kind)))].join(' '), found.length,
    found.slice(0, 3).map((f) => `L${f.line}: ${f.text}`).join(' | '),
].map(csv).join(','))].join('\n') + '\n');
const projectRefs = leftovers.filter(({ found }) => found.some((f) => !printer(f)));
summary.listedLeftovers = { texts: projectRefs.length, urls: leftovers.filter(({ found }) => found.some((f) => f.kind === 'url')).length,
    narrated: projectRefs.filter(({ id }) => surfaces.get(id).has('narrated')).length };
writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');

// ── README.md: the page a lawyer opens first ───────────────────────────
const md = [];
const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();
const short = (t) => esc(t).replace(/\s*:\s*\$b.*$/, '').slice(0, 70);
const tierRow = (name, s) => `| ${name} | ${s.total} | ${[...ORDER].map((t) => s.tiers[t]).join(' | ')} |`;
const surf = (id) => [...surfaces.get(id)].sort().join(', ');
const untilOf = (r) => Math.max(...r.why.map((w) => Number((/until (\d{4})/.exec(w) ?? [])[1] ?? 0)));
md.push(`# Rights audit: the title list for the lawyer

Generated by \`node scripts/rights/build-rights-audit.mjs\`; do not edit by hand.
Judged as of 1 January ${AS_OF}. **This sorts the catalogue for a lawyer's
review (the gate in ../../LEGAL.md); it is not legal advice.** Every book the
app serves is public domain in the USA by the catalogue's own record, except
the five in tier R. The question is the rest of the world.

## Tiers

| Tier | Meaning |
|---|---|
| R | The US rights line says **copyrighted**: posted with the holder's permission, not public domain. |
| C | Someone whose words are in the text (author, translator, or an anthology's contributor) died in ${AS_OF - 70} or later: **protected in life + 70 countries** (EU, UK, Australia and most of the world). |
| U | Not enough known to place it (no death year, pen name, unnamed translator). |
| S | Only separable material (an introduction, notes, an editor) is protected that way; the work itself is clear. |
| E | Clear under life + 70, still protected where the term is life + 80 or longer (Spain for authors who died before 1987, Colombia, Mexico). |
| B | Clear under life + 70 and life + 80, not yet under life + 100. |
| A | Clear even under life + 100. |

Illustrators do not count: the app serves plain text without pictures.

## Counts

| Surface | Books | ${[...ORDER].join(' | ')} |
|---|---|${[...ORDER].map(() => '---').join('|')}|
${tierRow('Listed (home screen and vibe shelves)', summary.listed)}
${tierRow('Home screen', summary.home)}
${tierRow('Vibe shelves', summary.vibe)}
${tierRow('Narrated (audio we generated)', summary.narrated)}
${tierRow('Modernity (retellings we wrote)', summary.modernity)}
${tierRow('Modernity, queued (not written yet)', summary.modernityQueued)}
${tierRow('Search only (the long tail)', summary.longTail)}

${summary.listedResearched} listed books the catalogue could not place were researched by a model with web
search (\`research-unknowns.mjs\`); their rows say so in \`basis\`, give the
model's sources and its lowest confidence, and need a human check before
anyone relies on them. ${summary.listedUsOnlyByNonRenewal} listed books carry a transcriber's note that the
US copyright was not renewed: public domain in the US only for that reason,
and usually protected elsewhere.

## Decisions before payments go live

### 1. Tier R: copyrighted in the US (remove, or get a licence)

| id | Title | Where the app uses it | Why |
|---|---|---|---|
${listedRows.filter((r) => r.tier === 'R').map((r) => `| ${r.id} | ${short(r.rec?.title)} | ${surf(r.id)} | ${esc(r.why[0]).slice(0, 120)} |`).join('\n')}

Project Gutenberg's permission covers its own free distribution, not a paid
app. Metamorphosis (5200) is a modern translation (David Wyllie) and is
narrated in three voices and retold in Modernity; Twenty Thousand Leagues
(2488) is F. P. Walter's 1999 translation. Older public-domain translations
of both exist and could replace them.

### 2. Tier C on the surfaces we built ourselves

Narration and Modernity are derived works, so a book's protection abroad
reaches them too.

| id | Title | Where | Protected until (latest) | Why |
|---|---|---|---|---|
${listedRows.filter((r) => r.tier === 'C' && ['narrated', 'modernity', 'modernity-queued'].some((k) => surfaces.get(r.id).has(k))).map((r) => `| ${r.id} | ${short(r.rec?.title)} | ${surf(r.id)} | ${untilOf(r) || '?'} | ${esc(r.why[0]).slice(0, 110)} |`).join('\n')}

All ${summary.listed.tiers.C} tier C listed books are in \`listed.csv\` (sorted by tier). The options
the lawyer can weigh: launch in the US only (the catalogue is cleared there),
geo-restrict these titles, or drop them; for a translation, a public-domain
translation of the same work can often replace it.

### 3. The long tail

The app can also reach ${summary.longTail.total.toLocaleString('en-US')} search-only books. On the catalogue's record
alone, ${summary.longTail.tiers.C.toLocaleString('en-US')} are protected in life + 70 countries and ${summary.longTail.tiers.U.toLocaleString('en-US')} cannot be placed
(\`long-tail.csv\` lists both). A worldwide launch that serves search-only
books would need a filter on this list or a US-only search.

## Questions for the lawyer

From LEGAL.md, still open:

1. Do bare \`gutenberg.org\` URLs and phrases like "this eText" left in
   served texts count as references that must also be removed? In the listed
   books: ${summary.listedLeftovers.texts} texts carry such a leftover (${summary.listedLeftovers.urls} of them a link),
   ${summary.listedLeftovers.narrated} of them narrated (the narration gate keeps leftovers out of the audio
   itself); every line is in \`leftovers.csv\`. Mentions of Johannes
   Gutenberg the printer are marked "printer" there.
2. International exposure (this audit is the list for it).
3. The provenance of the Kokoro voice packs behind the narrators.

New from this audit:

4. Tier R: is removal enough, or does anything already distributed (the
   Metamorphosis narration) need handling?
5. US-only launch versus geo-restriction for tier C and U titles.
6. Anthologies (the annual "Best Short Stories" volumes, the Journal of Negro
   History, magazine issues): many contributors, several of whom died after
   ${AS_OF - 70}. Is it the latest contributor's death that governs?
7. Peter Pan (16, 26654, narrated): Barrie died in 1937, but UK law gives
   Great Ormond Street Hospital a perpetual right to royalties on the play
   "Peter Pan". Our texts are the novel (Peter and Wendy). Does the right
   reach a novel's text and its narration?
8. The King James Bible (10): no copyright anywhere, but a perpetual Crown
   right (letters patent) in the UK.
9. French authors who died in wartime (Maurice Leblanc, 1941: Arsène Lupin is
   narrated and retold): France's wartime term extensions.
10. Modernity retellings of tier C books (the two Agatha Christie novels in its
    queue): a retelling that quotes and follows the plot is an adaptation.

## Files

- \`listed.csv\`: every listed, narrated or retold book, one row each: tier,
  people with roles and dates, the US rights line, why, the research note and
  sources where researched, copyright and credit lines found in the served
  text, and the source link.
- \`long-tail.csv\`: search-only books in tiers R, C and U.
- \`leftovers.csv\`: listed texts that still carry a link, an "etext" note or
  the "PG" abbreviation after the strip, with the lines.
- \`summary.json\`: the counts above.

To rebuild: download the mirror's catalogue records
(\`https://gutenberg.pglaf.org/cache/epub/feeds/rdf-files.tar.bz2\`), run
\`python3 -I scripts/rights/extract-catalog.py <that file>\`,
\`node scripts/fetch-data-plane.mjs\`, optionally
\`node scripts/rights/research-unknowns.mjs\`, then this script. Set
\`AS_OF=2028\` to judge a later launch year.
`);
writeFileSync(path.join(OUT, 'README.md'), md.join('\n'));
