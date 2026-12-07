// Polygon-mask spikes, Round 2: the shortlisted candidates, in the form they would take in the library.
//   A  : S3c on every tile, its bucket index bounded by memory.
//   A∪ : A with a union of polygons (parity per polygon): for MultiPolygons whose parts overlap.
//   B  : the tile classified first (S6: grid + exact segment test, bounded by memory); S3c only on boundary tiles.
import {crossX, type Lattice, type Shape} from "../geom.js";
import {type Buckets, classify, type Grid, type Method} from "../methods.js";

/** Index entries for K buckets (each edge is in every bucket its y-range touches). */
function entriesFor(s: Shape, K: number): number {
    const h = (s.bbox[3] - s.bbox[1]) / K || 1;
    let n = 0;
    for (let e = 0; e < s.E; e++) {
        const lo = Math.min(s.ay[e], s.by[e]), hi = Math.max(s.ay[e], s.by[e]);
        n += Math.min(K - 1, Math.floor((hi - s.bbox[1]) / h)) - Math.max(0, Math.floor((lo - s.bbox[1]) / h)) + 1;
    }
    return n;
}

/** The bucket count: one per four edges, halved while the index would need more than `budget` bytes. */
export function bucketCount(s: Shape, budget: number): number {
    let K = Math.max(16, Math.min(1 << 16, Math.ceil(s.E / 4)));
    while (K > 16 && entriesFor(s, K) * 4 > budget) K = Math.max(16, K >> 1);
    return K;
}

export function buildBucketsBounded(s: Shape, budget: number): Buckets {
    const K = bucketCount(s, budget);
    const minY = s.bbox[1], h = (s.bbox[3] - s.bbox[1]) / K || 1;
    const q = (y: number) => Math.max(0, Math.min(K - 1, Math.floor((y - minY) / h)));
    const start = new Int32Array(K + 1);
    for (let e = 0; e < s.E; e++) for (let k = q(Math.min(s.ay[e], s.by[e])); k <= q(Math.max(s.ay[e], s.by[e])); k++) start[k + 1]++;
    for (let k = 0; k < K; k++) start[k + 1] += start[k];
    const idx = new Int32Array(start[K]), cur = start.slice(0, K);
    for (let e = 0; e < s.E; e++) for (let k = q(Math.min(s.ay[e], s.by[e])); k <= q(Math.max(s.ay[e], s.by[e])); k++) idx[cur[k]++] = e;
    return {s, K, minY, h, start, idx};
}

let cross = new Float64Array(4096);
let owner = new Int32Array(4096);
let order = new Int32Array(4096);
function room(n: number) {
    if (n > cross.length) { cross = new Float64Array(2 * n); owner = new Int32Array(2 * n); order = new Int32Array(2 * n); }
}

/** S3c over rows j0..j1 of a lattice (even-odd over all rings). */
export function fillS3c(B: Buckets, xs: Float64Array, ys: Float64Array, out: Uint8Array): void {
    const {s} = B, N = xs.length, x0 = xs[0], x1 = xs[N - 1];
    // A tile outside the polygon's box is outside the polygon: one box test, nothing else.
    if (x1 < s.bbox[0] || x0 > s.bbox[2] || ys[0] < s.bbox[1] || ys[ys.length - 1] > s.bbox[3]) { out.fill(0); return; }
    for (let j = 0; j < ys.length; j++) {
        const y = ys[j], base = j * N, qb = Math.floor((y - B.minY) / B.h);
        let k = 0, right = 0;
        if (qb >= 0 && qb < B.K) {
            const from = B.start[qb], to = B.start[qb + 1];
            room(to - from);
            for (let t = from; t < to; t++) {
                const e = B.idx[t], ay = s.ay[e], by = s.by[e];
                if ((ay > y) !== (by > y)) {
                    const xc = crossX(s.ax[e], ay, s.bx[e], by, y);
                    if (xc > x1) right ^= 1; else if (xc > x0) cross[k++] = xc;
                }
            }
        }
        if (k > 1) cross.subarray(0, k).sort();
        let state = (right + k) & 1, i = 0;
        for (let m = 0; m <= k; m++) {
            const xc = m < k ? cross[m] : Infinity;
            let e = i;
            while (e < N && xs[e] < xc) e++;
            out.fill(state, base + i, base + e);
            i = e; state ^= 1;
        }
    }
}

/** S3c with a union of polygons: parity per polygon, a pixel inside when any polygon holds it. */
export function fillS3cUnion(B: Buckets, xs: Float64Array, ys: Float64Array, out: Uint8Array, parity: Uint8Array): void {
    const {s} = B, N = xs.length, x0 = xs[0], x1 = xs[N - 1];
    if (s.polygonCount === 1) return fillS3c(B, xs, ys, out);
    for (let j = 0; j < ys.length; j++) {
        const y = ys[j], base = j * N, qb = Math.floor((y - B.minY) / B.h);
        parity.fill(0);
        let k = 0;
        if (qb >= 0 && qb < B.K) {
            const from = B.start[qb], to = B.start[qb + 1];
            room(to - from);
            for (let t = from; t < to; t++) {
                const e = B.idx[t], ay = s.ay[e], by = s.by[e];
                if ((ay > y) !== (by > y)) {
                    const xc = crossX(s.ax[e], ay, s.bx[e], by, y);
                    if (xc > x1) parity[s.edgePolygon[e]] ^= 1;
                    else if (xc > x0) { cross[k] = xc; owner[k] = s.edgePolygon[e]; order[k] = k; k++; }
                }
            }
        }
        // State of pixel 0: parity of every crossing right of it, per polygon
        for (let m = 0; m < k; m++) parity[owner[m]] ^= 1;
        let inside = 0;
        for (let p = 0; p < parity.length; p++) inside += parity[p];
        const ord = order.subarray(0, k);
        if (k > 1) ord.sort((a, b) => cross[a] - cross[b]);
        let i = 0;
        for (let m = 0; m <= k; m++) {
            const xc = m < k ? cross[ord[m]] : Infinity;
            let e = i;
            while (e < N && xs[e] < xc) e++;
            out.fill(inside > 0 ? 1 : 0, base + i, base + e);
            i = e;
            if (m < k) { const p = owner[ord[m]]; parity[p] ^= 1; inside += parity[p] ? 1 : -1; }
        }
    }
}

const MiB = 1048576;

export function candidateA(budget = 32 * MiB): Method<Buckets> {
    return {id: "A", label: "S3c, index bounded by memory", prepare: (s) => buildBucketsBounded(s, budget),
        fill: (B, L, out) => fillS3c(B, L.xs, L.ys, out), bytes: (B) => B.start.byteLength + B.idx.byteLength};
}

export function candidateAUnion(budget = 32 * MiB): Method<{ B: Buckets; parity: Uint8Array }> {
    return {id: "A∪", label: "S3c with a union of polygons", prepare: (s) => ({B: buildBucketsBounded(s, budget), parity: new Uint8Array(s.polygonCount)}),
        fill: ({B, parity}, L, out) => fillS3cUnion(B, L.xs, L.ys, out, parity), bytes: ({B}) => B.start.byteLength + B.idx.byteLength};
}

/** A grid of at most `budget` bytes of edge lists (cells halved until it fits). */
export function buildGridBounded(s: Shape, B: Buckets, budget: number, perCell = 4): Grid {
    let G = Math.max(4, Math.min(2048, Math.ceil(Math.sqrt(s.E / perCell))));
    for (;;) {
        const g = gridOf(s, B, G);
        if (g.idx.byteLength + g.start.byteLength + g.ex.byteLength <= budget || G <= 4) return g;
        G = Math.max(4, G >> 1);
    }
}

function gridOf(s: Shape, B: Buckets, G: number): Grid {
    const [minX, minY, maxX, maxY] = s.bbox;
    const cw = (maxX - minX) / G || 1, ch = (maxY - minY) / G || 1;
    const all: number[] = [];
    for (const r of s.rings) { const n = r.length / 2; for (let i = 0; i < n; i++) { const j = (i + 1) % n; all.push(r[2 * i], r[2 * i + 1], r[2 * j], r[2 * j + 1]); } }
    const ex = Float64Array.from(all), E = ex.length / 4;
    const cell = (v: number, o: number, w: number) => Math.max(0, Math.min(G - 1, Math.floor((v - o) / w)));
    const count = new Int32Array(G * G + 1);
    const range = (e: number) => [cell(Math.min(ex[4 * e], ex[4 * e + 2]), minX, cw), cell(Math.max(ex[4 * e], ex[4 * e + 2]), minX, cw),
        cell(Math.min(ex[4 * e + 1], ex[4 * e + 3]), minY, ch), cell(Math.max(ex[4 * e + 1], ex[4 * e + 3]), minY, ch)];
    // Conservative (an edge is listed in every cell of its box): the classification tests the segment exactly.
    for (let e = 0; e < E; e++) { const [i0, i1, j0, j1] = range(e); for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) count[j * G + i + 1]++; }
    for (let k = 0; k < G * G; k++) count[k + 1] += count[k];
    const idx = new Int32Array(count[G * G]), cur = count.slice(0, G * G);
    for (let e = 0; e < E; e++) { const [i0, i1, j0, j1] = range(e); for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) idx[cur[j * G + i]++] = e; }
    return {G, minX, minY, cw, ch, ex, start: count, idx, centre: new Uint8Array(0), buckets: B};
}

export function candidateB(budget = 32 * MiB): Method<{ B: Buckets; g: Grid }> {
    return {
        id: "B", label: "classify the tile (grid), S3c only on the boundary",
        prepare(s) { const B = buildBucketsBounded(s, budget / 2); return {B, g: buildGridBounded(s, B, budget / 2)}; },
        fill({B, g}, L, out) {
            const c = classify(g, L);
            if (c === "inside") out.fill(1);
            else if (c === "outside") out.fill(0);
            else fillS3c(B, L.xs, L.ys, out);
        },
        bytes: ({B, g}) => B.start.byteLength + B.idx.byteLength + g.idx.byteLength + g.start.byteLength + g.ex.byteLength,
    };
}

/** A's own skip test: the tile's band computed (A), then "all zero?" — what the prototype does. */
export function allZero(out: Uint8Array): boolean {
    for (let i = 0; i < out.length; i++) if (out[i]) return false;
    return true;
}

export type {Lattice};
