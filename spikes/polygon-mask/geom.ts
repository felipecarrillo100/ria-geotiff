// Polygon-mask spikes, shared harness (S0): shapes, tile lattices and the reference truth.
//
// The rule every method must reproduce: a pixel is inside when its centre is, by ray casting to +x with the
// half-open test (ay > y) !== (by > y) and x < xc, where xc is computed exactly as `crossX` does. Inside a shape
// = inside any of its polygons; within a polygon, rings combine by even-odd (holes).

/** One feature: polygons (exterior ring + holes), flattened into edges. Coordinates are planar. */
export interface Shape {
    name: string;
    rings: Float64Array[];          // interleaved x, y; not closed (the last vertex is not the first)
    ringPolygon: Int32Array;        // the polygon of each ring
    polygonCount: number;
    vertices: number;
    // Edges, without horizontal ones (they never cross a row)
    E: number;
    ax: Float64Array; ay: Float64Array; bx: Float64Array; by: Float64Array;
    edgePolygon: Int32Array;
    bbox: [number, number, number, number];
}

/** Pixel centres of an N x N tile: xs ascending, ys descending (north first), as `latticeOf` in the model. */
export interface Lattice {
    N: number;
    xs: Float64Array; ys: Float64Array;
    minX: number; minY: number; maxX: number; maxY: number;
}

export function latticeOf(minX: number, minY: number, size: number, N: number): Lattice {
    const s = size / N, maxX = minX + size, maxY = minY + size;
    const xs = new Float64Array(N), ys = new Float64Array(N);
    for (let i = 0; i < N; i++) xs[i] = minX + (i + 0.5) * s;
    for (let j = 0; j < N; j++) ys[j] = maxY - (j + 0.5) * s;
    return {N, xs, ys, minX, minY, maxX, maxY};
}

/** The x where edge (a, b) crosses row y. Every method computes it this way, so all agree to the bit. */
export function crossX(ax: number, ay: number, bx: number, by: number, y: number): number {
    return ax + (y - ay) * (bx - ax) / (by - ay);
}

export type Ring = number[][];
export type PolygonCoords = Ring[];

/** A shape from GeoJSON Polygon / MultiPolygon coordinates (closing vertices and duplicates kept as given). */
export function shapeOf(name: string, polygons: PolygonCoords[]): Shape {
    const rings: Float64Array[] = [];
    const ringPolygon: number[] = [];
    polygons.forEach((polygon, p) => {
        for (const ring of polygon) {
            let pts = ring;
            if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts = pts.slice(0, -1);
            if (pts.length < 3) continue;
            const r = new Float64Array(pts.length * 2);
            pts.forEach(([x, y], i) => { r[2 * i] = x; r[2 * i + 1] = y; });
            rings.push(r);
            ringPolygon.push(p);
        }
    });
    let E = 0, vertices = 0;
    for (const r of rings) { vertices += r.length / 2; E += r.length / 2; }
    const ax = new Float64Array(E), ay = new Float64Array(E), bx = new Float64Array(E), by = new Float64Array(E);
    const edgePolygon = new Int32Array(E);
    let k = 0, minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    rings.forEach((r, ri) => {
        const n = r.length / 2;
        for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            const x0 = r[2 * i], y0 = r[2 * i + 1], x1 = r[2 * j], y1 = r[2 * j + 1];
            if (x0 < minX) minX = x0; if (x0 > maxX) maxX = x0; if (y0 < minY) minY = y0; if (y0 > maxY) maxY = y0;
            if (y0 === y1) continue;
            ax[k] = x0; ay[k] = y0; bx[k] = x1; by[k] = y1; edgePolygon[k] = ringPolygon[ri]; k++;
        }
    });
    return {
        name, rings, ringPolygon: Int32Array.from(ringPolygon), polygonCount: polygons.length, vertices,
        E: k, ax: ax.subarray(0, k), ay: ay.subarray(0, k), bx: bx.subarray(0, k), by: by.subarray(0, k),
        edgePolygon: edgePolygon.subarray(0, k), bbox: [minX, minY, maxX, maxY],
    };
}

/** Inside one point, by the rule: union of polygons, even-odd within each. The slow, obvious definition. */
export function insideUnion(s: Shape, x: number, y: number, parity: Uint8Array): boolean {
    parity.fill(0);
    for (let e = 0; e < s.E; e++) {
        const ay = s.ay[e], by = s.by[e];
        if ((ay > y) !== (by > y) && x < crossX(s.ax[e], ay, s.bx[e], by, y)) parity[s.edgePolygon[e]] ^= 1;
    }
    for (let p = 0; p < parity.length; p++) if (parity[p]) return true;
    return false;
}

/** The truth for a tile, row by row (exact by the rule, union of polygons): 1 inside, 0 outside. */
export function truth(s: Shape, L: Lattice, out = new Uint8Array(L.N * L.N)): Uint8Array {
    const N = L.N;
    const xsC: number[] = [], ps: number[] = [];
    const parity = new Uint8Array(s.polygonCount);
    for (let j = 0; j < N; j++) {
        const y = L.ys[j];
        xsC.length = 0; ps.length = 0;
        for (let e = 0; e < s.E; e++) {
            const ay = s.ay[e], by = s.by[e];
            if ((ay > y) !== (by > y)) { xsC.push(crossX(s.ax[e], ay, s.bx[e], by, y)); ps.push(s.edgePolygon[e]); }
        }
        const order = xsC.map((_, i) => i).sort((a, b) => xsC[a] - xsC[b]);
        // Walking from +infinity leftwards: a pixel's state is the parity of the crossings to its right.
        parity.fill(0);
        let insideCount = 0, c = order.length - 1;
        for (let i = N - 1; i >= 0; i--) {
            const x = L.xs[i];
            while (c >= 0 && xsC[order[c]] > x) {
                const p = ps[order[c]];
                parity[p] ^= 1;
                insideCount += parity[p] ? 1 : -1;
                c--;
            }
            out[j * N + i] = insideCount > 0 ? 1 : 0;
        }
    }
    return out;
}

export function diffCount(a: Uint8Array, b: Uint8Array): number {
    let d = 0;
    for (let i = 0; i < a.length; i++) if ((a[i] !== 0) !== (b[i] !== 0)) d++;
    return d;
}

export function insideShare(a: Uint8Array): number {
    let k = 0;
    for (let i = 0; i < a.length; i++) if (a[i]) k++;
    return k / a.length;
}

/** A small deterministic random generator (mulberry32). */
export function rng(seed: number): () => number {
    let t = seed >>> 0;
    return () => {
        t = (t + 0x6D2B79F5) >>> 0;
        let r = Math.imul(t ^ (t >>> 15), 1 | t);
        r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
        return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
}
