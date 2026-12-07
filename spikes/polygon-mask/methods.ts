// Polygon-mask spikes, Round 1: the ways of producing the polygon band for a tile (S1–S9 and composites).
// Every method fills `out` (N * N, row-major, north first) with 1 inside and 0 outside, by the rule of geom.ts.
// All but S1u combine all rings of a shape by one even-odd count (valid MultiPolygon parts do not overlap).
import {crossX, type Lattice, type Shape} from "./geom.js";

export interface Method<S = any> {
    id: string;
    label: string;
    /** Once per style: index the polygon. */
    prepare(shape: Shape): S;
    /** Once per tile. */
    fill(state: S, L: Lattice, out: Uint8Array): void;
    /** Bytes the prepared state holds (typed arrays). */
    bytes?(state: S): number;
}

const typedBytes = (...arrays: { byteLength: number }[]) => arrays.reduce((t, a) => t + a.byteLength, 0);

// ------------------------------------------------------------------------------------------------ helpers

/** Fills one row from `k` sorted crossings: inside where an odd number of crossings lie to the right. */
function fillRow(out: Uint8Array, base: number, xs: Float64Array, cross: Float64Array, k: number): void {
    const N = xs.length;
    out.fill(0, base, base + N);
    if (k === 0) return;
    const c = k === 1 ? cross : cross.subarray(0, k);
    if (k > 1) c.sort();
    // pixel inside iff #crossings <= x is odd: x in [c[2m], c[2m+1])
    let i = 0;
    for (let m = 0; m + 1 < k; m += 2) {
        const a = c[m], b = c[m + 1];
        while (i < N && xs[i] < a) i++;
        let e = i;
        while (e < N && xs[e] < b) e++;
        if (e > i) out.fill(1, base + i, base + e);
        i = e;
    }
}

let crossBuffer = new Float64Array(1 << 16);
function crossings(k: number): Float64Array {
    if (k > crossBuffer.length) crossBuffer = new Float64Array(Math.max(k, crossBuffer.length * 2));
    return crossBuffer;
}

// ------------------------------------------------------------------------------------------------ S1

/** S1: point in polygon per pixel, one even-odd count over all edges. */
export const S1: Method<Shape> = {
    id: "S1", label: "point in polygon per pixel (even-odd)",
    prepare: (s) => s,
    fill(s, L, out) {
        const N = L.N;
        for (let j = 0; j < N; j++) {
            const y = L.ys[j];
            for (let i = 0; i < N; i++) {
                const x = L.xs[i];
                let inside = 0;
                for (let e = 0; e < s.E; e++) {
                    const ay = s.ay[e], by = s.by[e];
                    if ((ay > y) !== (by > y) && x < crossX(s.ax[e], ay, s.bx[e], by, y)) inside ^= 1;
                }
                out[j * N + i] = inside;
            }
        }
    },
};

/** S1w: winding number per polygon (non-zero), union of polygons. Differs from even-odd when holes wind like their exterior. */
export const S1w: Method<Shape> = {
    id: "S1w", label: "point in polygon per pixel (winding, non-zero)",
    prepare: (s) => s,
    fill(s, L, out) {
        const N = L.N;
        const wind = new Int32Array(s.polygonCount);
        for (let j = 0; j < N; j++) {
            const y = L.ys[j];
            for (let i = 0; i < N; i++) {
                const x = L.xs[i];
                wind.fill(0);
                for (let e = 0; e < s.E; e++) {
                    const ay = s.ay[e], by = s.by[e];
                    if ((ay > y) !== (by > y) && x < crossX(s.ax[e], ay, s.bx[e], by, y)) wind[s.edgePolygon[e]] += by > ay ? 1 : -1;
                }
                let v = 0;
                for (let p = 0; p < wind.length; p++) if (wind[p] !== 0) { v = 1; break; }
                out[j * N + i] = v;
            }
        }
    },
};

// ------------------------------------------------------------------------------------------------ S2

/** S2: scanline, every edge for every row. */
export const S2: Method<Shape> = {
    id: "S2", label: "scanline, all edges every row",
    prepare: (s) => s,
    fill(s, L, out) {
        const N = L.N;
        for (let j = 0; j < N; j++) {
            const y = L.ys[j];
            let k = 0;
            let c = crossings(s.E);
            for (let e = 0; e < s.E; e++) {
                const ay = s.ay[e], by = s.by[e];
                if ((ay > y) !== (by > y)) c[k++] = crossX(s.ax[e], ay, s.bx[e], by, y);
            }
            c = crossBuffer;
            fillRow(out, j * N, L.xs, c, k);
        }
    },
};

// ------------------------------------------------------------------------------------------------ S3

export interface Buckets {
    s: Shape; K: number; minY: number; h: number;
    start: Int32Array;      // CSR: edges of bucket q are idx[start[q] .. start[q + 1])
    idx: Int32Array;
}

export function buildBuckets(s: Shape, K: number): Buckets {
    const minY = s.bbox[1], h = (s.bbox[3] - s.bbox[1]) / K || 1;
    const q0 = new Int32Array(s.E), q1 = new Int32Array(s.E);
    const count = new Int32Array(K + 1);
    for (let e = 0; e < s.E; e++) {
        const lo = Math.min(s.ay[e], s.by[e]), hi = Math.max(s.ay[e], s.by[e]);
        q0[e] = Math.max(0, Math.min(K - 1, Math.floor((lo - minY) / h)));
        q1[e] = Math.max(0, Math.min(K - 1, Math.floor((hi - minY) / h)));
        for (let q = q0[e]; q <= q1[e]; q++) count[q + 1]++;
    }
    for (let q = 0; q < K; q++) count[q + 1] += count[q];
    const start = count.slice();
    const idx = new Int32Array(count[K]);
    const cursor = count.slice(0, K);
    for (let e = 0; e < s.E; e++) for (let q = q0[e]; q <= q1[e]; q++) idx[cursor[q]++] = e;
    return {s, K, minY, h, start, idx};
}

/** Rows of a lattice from a bucket index (also used by S8 for its raster and by the composites). */
export function fillRowsBuckets(B: Buckets, xs: Float64Array, ys: Float64Array, out: Uint8Array, j0 = 0, j1 = ys.length): void {
    const {s} = B, N = xs.length;
    for (let j = j0; j < j1; j++) {
        const y = ys[j];
        const q = Math.floor((y - B.minY) / B.h);
        let k = 0;
        if (q >= 0 && q < B.K) {
            const from = B.start[q], to = B.start[q + 1];
            const c = crossings(to - from);
            for (let t = from; t < to; t++) {
                const e = B.idx[t], ay = s.ay[e], by = s.by[e];
                if ((ay > y) !== (by > y)) c[k++] = crossX(s.ax[e], ay, s.bx[e], by, y);
            }
        }
        fillRow(out, j * N, xs, crossBuffer, k);
    }
}

/** S3a: prepared scanline, edges in K horizontal buckets; each row reads only its bucket. */
export function S3a(K: number | "auto"): Method<Buckets> {
    return {
        id: `S3a-${K}`, label: `prepared scanline, ${K} y-buckets`,
        prepare: (s) => buildBuckets(s, K === "auto" ? Math.max(16, Math.min(1 << 16, Math.ceil(s.E / 4))) : K),
        fill: (B, L, out) => fillRowsBuckets(B, L.xs, L.ys, out),
        bytes: (B) => typedBytes(B.start, B.idx),
    };
}

/**
 * S3c: S3a, but per row only the crossings inside the tile are kept and sorted; those right of it only flip the
 * row's starting state, those left of it are ignored.
 */
export function S3c(K: number | "auto"): Method<Buckets> {
    return {
        id: `S3c-${K}`, label: `prepared scanline, ${K} y-buckets, only crossings inside the tile sorted`,
        prepare: (s) => buildBuckets(s, K === "auto" ? Math.max(16, Math.min(1 << 16, Math.ceil(s.E / 4))) : K),
        fill(B, L, out) {
            const {s} = B, N = L.N, xs = L.xs, x0 = xs[0], x1 = xs[N - 1];
            for (let j = 0; j < N; j++) {
                const y = L.ys[j], base = j * N;
                const q = Math.floor((y - B.minY) / B.h);
                let k = 0, right = 0;
                if (q >= 0 && q < B.K) {
                    const from = B.start[q], to = B.start[q + 1];
                    const c = crossings(to - from);
                    for (let t = from; t < to; t++) {
                        const e = B.idx[t], ay = s.ay[e], by = s.by[e];
                        if ((ay > y) !== (by > y)) {
                            const xc = crossX(s.ax[e], ay, s.bx[e], by, y);
                            if (xc > x1) right ^= 1;
                            else if (xc > x0) c[k++] = xc;
                        }
                    }
                }
                // state of pixel 0 = parity of all crossings right of it; then flip at each sorted crossing
                if (k > 1) crossBuffer.subarray(0, k).sort();
                let state = (right + k) & 1, i = 0;
                for (let m = 0; m < k; m++) {
                    const xc = crossBuffer[m];
                    let e = i;
                    while (e < N && xs[e] < xc) e++;
                    out.fill(state, base + i, base + e);
                    i = e;
                    state ^= 1;
                }
                out.fill(state, base + i, base + N);
            }
        },
        bytes: (B) => typedBytes(B.start, B.idx),
    };
}

/** S3b: active edge table per tile: candidates from the buckets of the tile's rows, walked north to south. */
export function S3b(K: number | "auto"): Method<Buckets & { mark: Uint32Array; stamp: number[] }> {
    return {
        id: `S3b-${K}`, label: `active edge table, ${K} y-buckets for candidates`,
        prepare: (s) => ({...buildBuckets(s, K === "auto" ? Math.max(16, Math.min(1 << 16, Math.ceil(s.E / 4))) : K), mark: new Uint32Array(s.E), stamp: [0]}),
        fill(B, L, out) {
            const {s} = B, N = L.N;
            const stamp = ++B.stamp[0];
            const yTop = L.ys[0], yBottom = L.ys[N - 1];
            const q0 = Math.max(0, Math.floor((yBottom - B.minY) / B.h)), q1 = Math.min(B.K - 1, Math.floor((yTop - B.minY) / B.h));
            const cand: number[] = [];
            for (let q = q0; q <= q1; q++) {
                for (let t = B.start[q]; t < B.start[q + 1]; t++) {
                    const e = B.idx[t];
                    if (B.mark[e] === stamp) continue;
                    B.mark[e] = stamp;
                    const hi = Math.max(s.ay[e], s.by[e]), lo = Math.min(s.ay[e], s.by[e]);
                    if (hi > yBottom && lo <= yTop) cand.push(e);
                }
            }
            // by top (largest y) descending: an edge becomes active once y < top
            const top = (e: number) => Math.max(s.ay[e], s.by[e]);
            cand.sort((a, b) => top(b) - top(a));
            let active: number[] = [], next = 0;
            for (let j = 0; j < N; j++) {
                const y = L.ys[j];
                while (next < cand.length && top(cand[next]) > y) active.push(cand[next++]);
                let k = 0;
                const c = crossings(active.length);
                const keep: number[] = [];
                for (const e of active) {
                    const ay = s.ay[e], by = s.by[e];
                    if (Math.min(ay, by) > y) continue;           // left behind (south of its bottom)
                    keep.push(e);
                    if ((ay > y) !== (by > y)) c[k++] = crossX(s.ax[e], ay, s.bx[e], by, y);
                }
                active = keep;
                fillRow(out, j * N, L.xs, crossBuffer, k);
            }
        },
        bytes: (B) => typedBytes(B.start, B.idx, B.mark),
    };
}

// ------------------------------------------------------------------------------------------------ S4

interface Clip { s: Shape; ringBox: Float64Array; skipRings: boolean }

/** Sutherland–Hodgman of one ring (interleaved) against the tile rectangle. */
function clipRing(r: Float64Array, minX: number, minY: number, maxX: number, maxY: number): number[] {
    let pts: number[] = Array.from(r);
    const planes: [number, number, boolean][] = [[0, minX, true], [0, maxX, false], [1, minY, true], [1, maxY, false]];
    for (const [axis, v, keepAbove] of planes) {
        const n = pts.length / 2;
        if (n === 0) break;
        const res: number[] = [];
        for (let i = 0; i < n; i++) {
            const j = (i + n - 1) % n;
            const px = pts[2 * j], py = pts[2 * j + 1], cx = pts[2 * i], cy = pts[2 * i + 1];
            const pv = axis === 0 ? px : py, cv = axis === 0 ? cx : cy;
            const pin = keepAbove ? pv >= v : pv <= v, cin = keepAbove ? cv >= v : cv <= v;
            if (cin) {
                if (!pin) { const t = (v - pv) / (cv - pv); res.push(px + t * (cx - px), py + t * (cy - py)); }
                res.push(cx, cy);
            } else if (pin) { const t = (v - pv) / (cv - pv); res.push(px + t * (cx - px), py + t * (cy - py)); }
        }
        pts = res;
    }
    return pts;
}

/** S4: rings cut to the tile (Sutherland–Hodgman), then a scanline over the few edges left. */
export function S4(skipRings: boolean): Method<Clip> {
    return {
        id: skipRings ? "S4-box" : "S4-all", label: `clip rings to the tile, then fill${skipRings ? " (rings outside skipped by their box)" : " (every ring clipped)"}`,
        prepare(s) {
            const ringBox = new Float64Array(s.rings.length * 4);
            s.rings.forEach((r, i) => {
                let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
                for (let k = 0; k < r.length; k += 2) { a = Math.min(a, r[k]); c = Math.max(c, r[k]); b = Math.min(b, r[k + 1]); d = Math.max(d, r[k + 1]); }
                ringBox.set([a, b, c, d], 4 * i);
            });
            return {s, ringBox, skipRings};
        },
        fill(C, L, out) {
            const N = L.N;
            const ex: number[] = [];
            C.s.rings.forEach((r, i) => {
                const b = C.ringBox;
                if (C.skipRings && (b[4 * i] > L.maxX || b[4 * i + 2] < L.minX || b[4 * i + 1] > L.maxY || b[4 * i + 3] < L.minY)) return;
                const p = clipRing(r, L.minX, L.minY, L.maxX, L.maxY);
                const n = p.length / 2;
                for (let a = 0; a < n; a++) {
                    const c = (a + 1) % n;
                    if (p[2 * a + 1] !== p[2 * c + 1]) ex.push(p[2 * a], p[2 * a + 1], p[2 * c], p[2 * c + 1]);
                }
            });
            const E = ex.length / 4;
            const c = crossings(E);
            for (let j = 0; j < N; j++) {
                const y = L.ys[j];
                let k = 0;
                for (let e = 0; e < E; e++) {
                    const ay = ex[4 * e + 1], by = ex[4 * e + 3];
                    if ((ay > y) !== (by > y)) c[k++] = crossX(ex[4 * e], ay, ex[4 * e + 2], by, y);
                }
                fillRow(out, j * N, L.xs, crossBuffer, k);
            }
        },
        bytes: (C) => C.ringBox.byteLength,
    };
}

// ------------------------------------------------------------------------------------------------ S9 / S5 / S6

/** A G x G grid over the shape: per cell, the edges touching it (all edges, horizontal ones too) and its centre's state. */
export interface Grid {
    G: number; minX: number; minY: number; cw: number; ch: number;
    ex: Float64Array;                 // all ring edges, 4 numbers each
    start: Int32Array; idx: Int32Array;
    centre: Uint8Array;               // state of each cell centre
    buckets: Buckets;
}

function segmentTouchesBox(x0: number, y0: number, x1: number, y1: number, a: number, b: number, c: number, d: number): boolean {
    // Liang–Barsky on the closed box [a, c] x [b, d]
    let t0 = 0, t1 = 1;
    const dx = x1 - x0, dy = y1 - y0;
    const p = [-dx, dx, -dy, dy], q = [x0 - a, c - x0, y0 - b, d - y0];
    for (let i = 0; i < 4; i++) {
        if (p[i] === 0) { if (q[i] < 0) return false; continue; }
        const t = q[i] / p[i];
        if (p[i] < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
    }
    return true;
}

export function buildGrid(s: Shape, G: number): Grid {
    const [minX, minY, maxX, maxY] = s.bbox;
    const cw = (maxX - minX) / G || 1, ch = (maxY - minY) / G || 1;
    const all: number[] = [];
    for (const r of s.rings) {
        const n = r.length / 2;
        for (let i = 0; i < n; i++) { const j = (i + 1) % n; all.push(r[2 * i], r[2 * i + 1], r[2 * j], r[2 * j + 1]); }
    }
    const ex = Float64Array.from(all), E = ex.length / 4;
    const lists: number[][] = Array.from({length: G * G}, () => []);
    const cell = (v: number, o: number, w: number) => Math.max(0, Math.min(G - 1, Math.floor((v - o) / w)));
    for (let e = 0; e < E; e++) {
        const x0 = ex[4 * e], y0 = ex[4 * e + 1], x1 = ex[4 * e + 2], y1 = ex[4 * e + 3];
        const i0 = cell(Math.min(x0, x1), minX, cw), i1 = cell(Math.max(x0, x1), minX, cw);
        const j0 = cell(Math.min(y0, y1), minY, ch), j1 = cell(Math.max(y0, y1), minY, ch);
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
            if (i0 === i1 && j0 === j1 || segmentTouchesBox(x0, y0, x1, y1, minX + i * cw, minY + j * ch, minX + (i + 1) * cw, minY + (j + 1) * ch)) lists[j * G + i].push(e);
        }
    }
    const start = new Int32Array(G * G + 1);
    lists.forEach((l, k) => { start[k + 1] = start[k] + l.length; });
    const idx = new Int32Array(start[G * G]);
    lists.forEach((l, k) => idx.set(l, start[k]));
    // Cell centres' states: one prepared scanline per grid row, through the cell centres.
    const buckets = buildBuckets(s, Math.max(16, Math.min(1 << 16, Math.ceil(s.E / 4))));
    const xs = Float64Array.from({length: G}, (_, i) => minX + (i + 0.5) * cw);
    const ys = Float64Array.from({length: G}, (_, j) => minY + (j + 0.5) * ch);   // south first: row j = grid row j
    const centre = new Uint8Array(G * G);
    fillRowsBuckets(buckets, xs, ys, centre);
    return {G, minX, minY, cw, ch, ex, start, idx, centre, buckets};
}

/** The state of one point: its cell centre's state, changed by the edges of the cell crossed on the way there. */
export function locate(g: Grid, px: number, py: number): number {
    const ci = Math.floor((px - g.minX) / g.cw), cj = Math.floor((py - g.minY) / g.ch);
    if (ci < 0 || cj < 0 || ci >= g.G || cj >= g.G) return 0;
    const k = cj * g.G + ci;
    let state = g.centre[k];
    const cx = g.minX + (ci + 0.5) * g.cw, cy = g.minY + (cj + 0.5) * g.ch;
    const ylo = Math.min(cy, py), yhi = Math.max(cy, py), xlo = Math.min(cx, px), xhi = Math.max(cx, px);
    const ex = g.ex;
    for (let t = g.start[k]; t < g.start[k + 1]; t++) {
        const e = g.idx[t] * 4;
        const ax = ex[e], ay = ex[e + 1], bx = ex[e + 2], by = ex[e + 3];
        // vertical leg x = cx, from cy to py
        if ((ax > cx) !== (bx > cx)) {
            const yc = ay + (cx - ax) * (by - ay) / (bx - ax);
            if (yc > ylo && yc <= yhi) state ^= 1;
        }
        // horizontal leg y = py, from cx to px: the truth's own test
        if ((ay > py) !== (by > py)) {
            const xc = crossX(ax, ay, bx, by, py);
            if (xc > xlo && xc <= xhi) state ^= 1;
        }
    }
    return state;
}

const gridSize = (s: Shape, perCell: number) => Math.max(4, Math.min(2048, Math.ceil(Math.sqrt(s.E / perCell))));

/** S9: point location per pixel through the grid (the "mathematical comparison", indexed). */
export function S9(perCell = 4): Method<Grid> {
    return {
        id: `S9-${perCell}`, label: `grid point location per pixel (~${perCell} edges per cell)`,
        prepare: (s) => buildGrid(s, gridSize(s, perCell)),
        fill(g, L, out) {
            const N = L.N;
            for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) out[j * N + i] = locate(g, L.xs[i], L.ys[j]);
        },
        bytes: (g) => typedBytes(g.ex, g.start, g.idx, g.centre, g.buckets.start, g.buckets.idx),
    };
}

/** Whether the grid cells under a rectangle hold no edge (then everything in it has one state). */
export function cellsEmpty(g: Grid, minX: number, minY: number, maxX: number, maxY: number): boolean {
    const i0 = Math.max(0, Math.floor((minX - g.minX) / g.cw)), i1 = Math.min(g.G - 1, Math.floor((maxX - g.minX) / g.cw));
    const j0 = Math.max(0, Math.floor((minY - g.minY) / g.ch)), j1 = Math.min(g.G - 1, Math.floor((maxY - g.minY) / g.ch));
    if (i0 > i1 || j0 > j1) return true;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const k = j * g.G + i; if (g.start[k + 1] > g.start[k]) return false; }
    return true;
}

export type TileClass = "inside" | "outside" | "edge";

/** S6 (first version): a whole tile from the grid cells alone, its state by point location (fragile: see ROUND-1.md). */
export function classifyByCells(g: Grid, L: Lattice): TileClass {
    if (!cellsEmpty(g, L.xs[0], L.ys[L.N - 1], L.xs[L.N - 1], L.ys[0])) return "edge";
    return locate(g, L.xs[0], L.ys[0]) ? "inside" : "outside";
}

/** The state of one point by the truth's own rule: one row of the prepared scanline. */
export function stateAt(B: Buckets, x: number, y: number): number {
    const out = new Uint8Array(1);
    fillRowsBuckets(B, Float64Array.of(x), Float64Array.of(y), out);
    return out[0];
}

/**
 * S6: a whole tile: "edge" when an edge of the grid cells under it really touches the tile's box (exact segment
 * test), else uniform, its state from one row of the scanline (exact by the rule).
 */
export function classify(g: Grid, L: Lattice): TileClass {
    const minX = L.xs[0], maxX = L.xs[L.N - 1], minY = L.ys[L.N - 1], maxY = L.ys[0];
    const i0 = Math.max(0, Math.floor((minX - g.minX) / g.cw)), i1 = Math.min(g.G - 1, Math.floor((maxX - g.minX) / g.cw));
    const j0 = Math.max(0, Math.floor((minY - g.minY) / g.ch)), j1 = Math.min(g.G - 1, Math.floor((maxY - g.minY) / g.ch));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const k = j * g.G + i;
        for (let t = g.start[k]; t < g.start[k + 1]; t++) {
            const e = g.idx[t] * 4;
            if (segmentTouchesBox(g.ex[e], g.ex[e + 1], g.ex[e + 2], g.ex[e + 3], minX, minY, maxX, maxY)) return "edge";
        }
    }
    return stateAt(g.buckets, minX, maxY) ? "inside" : "outside";
}

/** S5: quadtree inside the tile: blocks over empty cells filled at once, else split; leaves by point location. */
export function S5(perCell = 4, leaf = 8): Method<Grid> {
    return {
        id: `S5-${perCell}-${leaf}`, label: `quadtree in the tile over the grid (~${perCell} edges/cell, leaves ${leaf}²)`,
        prepare: (s) => buildGrid(s, gridSize(s, perCell)),
        fill(g, L, out) {
            const N = L.N;
            const block = (i0: number, j0: number, w: number) => {
                const i1 = i0 + w - 1, j1 = j0 + w - 1;
                if (cellsEmpty(g, L.xs[i0], L.ys[j1], L.xs[i1], L.ys[j0])) {
                    const v = locate(g, L.xs[i0], L.ys[j0]);
                    for (let j = j0; j <= j1; j++) out.fill(v, j * N + i0, j * N + i1 + 1);
                    return;
                }
                if (w <= leaf) {
                    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) out[j * N + i] = locate(g, L.xs[i], L.ys[j]);
                    return;
                }
                const h = w / 2;
                block(i0, j0, h); block(i0 + h, j0, h); block(i0, j0 + h, h); block(i0 + h, j0 + h, h);
            };
            block(0, 0, N);
        },
        bytes: (g) => typedBytes(g.ex, g.start, g.idx, g.centre, g.buckets.start, g.buckets.idx),
    };
}

/** C1 (composite): S6 classification, then S3a scanline only for tiles the boundary crosses. */
export function C1(perCell = 4): Method<{ g: Grid; B: Buckets }> {
    return {
        id: `C1-${perCell}`, label: "classify the tile (S6), scanline (S3a) only on the boundary",
        prepare(s) { const g = buildGrid(s, gridSize(s, perCell)); return {g, B: g.buckets}; },
        fill({g, B}, L, out) {
            const c = classify(g, L);
            if (c === "inside") out.fill(1);
            else if (c === "outside") out.fill(0);
            else fillRowsBuckets(B, L.xs, L.ys, out);
        },
        bytes: ({g}) => typedBytes(g.ex, g.start, g.idx, g.centre, g.buckets.start, g.buckets.idx),
    };
}

// ------------------------------------------------------------------------------------------------ S8

interface Raster { M: number; minX: number; maxY: number; cell: number; W: number; H: number; data: Uint8Array }

/** S8: the shape rasterized once (M cells along its longer side), each tile pixel taking its nearest cell. */
export function S8(M: number): Method<Raster> {
    return {
        id: `S8-${M}`, label: `pre-rasterized mask, ${M} cells on the longer side, nearest`,
        prepare(s) {
            const [minX, minY, maxX, maxY] = s.bbox;
            const cell = Math.max(maxX - minX, maxY - minY) / M;
            const W = Math.max(1, Math.ceil((maxX - minX) / cell)), H = Math.max(1, Math.ceil((maxY - minY) / cell));
            const xs = Float64Array.from({length: W}, (_, i) => minX + (i + 0.5) * cell);
            const ys = Float64Array.from({length: H}, (_, j) => maxY - (j + 0.5) * cell);
            const data = new Uint8Array(W * H);
            fillRowsBuckets(buildBuckets(s, Math.max(16, Math.min(1 << 16, Math.ceil(s.E / 4)))), xs, ys, data);
            return {M, minX, maxY, cell, W, H, data};
        },
        fill(R, L, out) {
            const N = L.N;
            const col = new Int32Array(N);
            for (let i = 0; i < N; i++) col[i] = Math.floor((L.xs[i] - R.minX) / R.cell);
            for (let j = 0; j < N; j++) {
                const r = Math.floor((R.maxY - L.ys[j]) / R.cell);
                const base = j * N;
                if (r < 0 || r >= R.H) { out.fill(0, base, base + N); continue; }
                const row = r * R.W;
                for (let i = 0; i < N; i++) { const c = col[i]; out[base + i] = c >= 0 && c < R.W ? R.data[row + c] : 0; }
            }
        },
        bytes: (R) => R.data.byteLength,
    };
}
