/**
 * A measured Pace (1 Slow burn to 5 Gripping) for books no model has read.
 *
 *   node scripts/deep-starts/pace-model.mjs          fit, cross-check, write pace-model.json
 *
 * The 1,358 listed books a model read whole each carry a rated pace
 * (levels.json). This fits a plain weighted sum to those ratings from what
 * is already on file for every book: how the prose moves (measure-levels.mjs:
 * words per sentence and per paragraph, the share of paragraphs that open on
 * speech, exclamations and questions, commas per sentence, long and uncommon
 * words, length) and what the opening-pages pass said of it (its mood tags
 * and voice, meta.json). It then checks itself five times over on books held
 * back from the fit, and writes the weights with that score.
 *
 * measure-levels.mjs applies the weights (`paceEstimate`) to every book that
 * has no rated pace, and only if the cross-check clears GATE below. A rated
 * pace always wins. No estimate for reference works, verse, plays, texts not
 * in English or too short: the same books that get no Language level.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const MODEL = path.join(DIR, 'pace-model.json');
const TAGS = ['cozy', 'adventurous', 'grim', 'romantic', 'funny', 'eerie', 'contemplative', 'thrilling', 'tragic', 'whimsical', 'philosophical', 'pastoral'];
const VOICES = ['first-person', 'third-person', 'letters', 'diary', 'other'];
/** Shipped only if, on books held back from the fit, at least this share
 *  lands within one level of the rating and at most this share is two or
 *  more levels off. */
export const GATE = { within1: 0.9, far: 0.1 };

/** A book's features, or null where there is too little to go on. */
export function paceFeatures(m, meta) {
    if (!m || m.missing || !(m.words >= 1500) || !(m.sentences > 0) || !(m.paras > 0)) return null;
    const tags = new Set(meta?.tags ?? []);
    return [
        Math.min(60, m.words / m.sentences), Math.log(m.words / m.paras), m.quoteParas / m.paras, 1000 * m.exq / m.words,
        Math.min(8, m.commas / m.sentences), m.long / m.words, m.lower > 0 ? m.rare / m.lower : 0, Math.log(m.words),
        ...TAGS.map((t) => (tags.has(t) ? 1 : 0)), ...VOICES.map((v) => (meta?.voice === v ? 1 : 0)),
    ];
}

/** The estimate for one book from a fitted model, 1 to 5, or null. */
export function paceEstimate(model, m, meta) {
    const x = paceFeatures(m, meta);
    if (!model || !x) return null;
    let y = model.intercept;
    for (let i = 0; i < x.length; i += 1) y += model.weights[i] * (x[i] - model.mean[i]) / model.sd[i];
    return Math.min(5, Math.max(1, Math.round(y)));
}

export function loadPaceModel() {
    if (!existsSync(MODEL)) return null;
    const model = JSON.parse(readFileSync(MODEL, 'utf8'));
    return model.passes ? model : null;
}

function fit(rows, lambda = 3) {
    const n = rows[0].x.length;
    const mean = Array.from({ length: n }, (_, j) => rows.reduce((s, r) => s + r.x[j], 0) / rows.length);
    const sd = Array.from({ length: n }, (_, j) => Math.sqrt(rows.reduce((s, r) => s + (r.x[j] - mean[j]) ** 2, 0) / rows.length) || 1);
    const intercept = rows.reduce((s, r) => s + r.y, 0) / rows.length;
    // Ridge: (Z'Z + lambda I) w = Z'(y - mean y)
    const A = Array.from({ length: n }, () => new Float64Array(n + 1));
    for (const r of rows) {
        const z = r.x.map((v, j) => (v - mean[j]) / sd[j]);
        for (let i = 0; i < n; i += 1) { for (let j = 0; j < n; j += 1) A[i][j] += z[i] * z[j]; A[i][n] += z[i] * (r.y - intercept); }
    }
    for (let i = 0; i < n; i += 1) A[i][i] += lambda;
    for (let i = 0; i < n; i += 1) {
        let p = i;
        for (let k = i + 1; k < n; k += 1) if (Math.abs(A[k][i]) > Math.abs(A[p][i])) p = k;
        [A[i], A[p]] = [A[p], A[i]];
        for (let k = i + 1; k < n; k += 1) { const f = A[k][i] / A[i][i]; for (let j = i; j <= n; j += 1) A[k][j] -= f * A[i][j]; }
    }
    const weights = new Array(n).fill(0);
    for (let i = n - 1; i >= 0; i -= 1) { let s = A[i][n]; for (let j = i + 1; j < n; j += 1) s -= A[i][j] * weights[j]; weights[i] = s / A[i][i]; }
    return { mean, sd, intercept, weights };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const levels = JSON.parse(readFileSync(path.join(DIR, 'levels.json'), 'utf8'));
    const meta = JSON.parse(readFileSync(path.join(DIR, 'meta.json'), 'utf8'));
    const measures = {};
    for (const line of readFileSync(path.join(DIR, 'levels-measures.jsonl'), 'utf8').split('\n')) if (line) { const m = JSON.parse(line); measures[m.id] = m; }
    const rows = [];
    for (const [id, l] of Object.entries(levels)) {
        if (!l.pace) continue;
        const x = paceFeatures(measures[id], meta[id]);
        if (x) rows.push({ id, x, y: l.pace });
    }
    // Five folds, by a fixed shuffle of the ids.
    const order = rows.slice().sort((a, b) => (Number(a.id) * 7919) % 1009 - (Number(b.id) * 7919) % 1009);
    let exact = 0, within1 = 0, far = 0;
    const byRating = {};
    for (let f = 0; f < 5; f += 1) {
        const test = order.filter((_, i) => i % 5 === f);
        const model = fit(order.filter((_, i) => i % 5 !== f));
        for (const r of test) {
            let y = model.intercept;
            for (let i = 0; i < r.x.length; i += 1) y += model.weights[i] * (r.x[i] - model.mean[i]) / model.sd[i];
            const p = Math.min(5, Math.max(1, Math.round(y)));
            const d = Math.abs(p - r.y);
            if (d === 0) exact += 1; if (d <= 1) within1 += 1; if (d >= 2) far += 1;
            const b = (byRating[r.y] ??= { n: 0, within1: 0, sum: 0 }); b.n += 1; b.sum += p; if (d <= 1) b.within1 += 1;
        }
    }
    const n = rows.length;
    const counts = [1, 2, 3, 4, 5].map((k) => rows.filter((r) => r.y === k).length);
    const mode = counts.indexOf(Math.max(...counts)) + 1;
    const baseline = rows.filter((r) => Math.abs(r.y - mode) <= 1).length / n;
    const cv = { books: n, exact: +(exact / n).toFixed(3), within1: +(within1 / n).toFixed(3), far: +(far / n).toFixed(3), alwaysTheCommonestLevelWithin1: +baseline.toFixed(3) };
    const passes = cv.within1 >= GATE.within1 && cv.far <= GATE.far;
    const model = fit(rows);
    writeFileSync(MODEL, JSON.stringify({ note: 'pace-model.mjs: a weighted sum fitted to the rated paces of the listed books; applied by measure-levels.mjs only if `passes`.', tags: TAGS, voices: VOICES, cv, passes, ...model }, null, 1) + '\n');
    console.log(`pace model on ${n} rated books: exact ${cv.exact}, within one level ${cv.within1}, two or more off ${cv.far} (always guessing level ${mode} would be within one for ${cv.alwaysTheCommonestLevelWithin1}). ${passes ? 'PASSES the gate' : 'DOES NOT pass the gate: no estimates will be written'}.`);
    console.log('  by rating: ' + Object.entries(byRating).map(([k, b]) => `${k}: n=${b.n}, within one ${(b.within1 / b.n).toFixed(2)}, average estimate ${(b.sum / b.n).toFixed(1)}`).join(' | '));
}
