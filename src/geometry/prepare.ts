/**
 * Prepares the area of a polygon mask rule for a model, once: clipped to the model's footprint in the area's own
 * reference, each vertex transformed to the model's reference, long edges densified, the edges indexed in
 * horizontal buckets. Asynchronous in slices, so that a large polygon does not freeze the page.
 */
import type {CoordinateReference} from "@luciad/ria/reference/CoordinateReference.js";
import {createBounds, createPoint} from "@luciad/ria/shape/ShapeFactory.js";
import {createTransformation, isTransformationRequired} from "@luciad/ria/transformation/TransformationFactory.js";
import {StyleError} from "../rs/style.js";
import {type AreaRings, SLICE_VERTICES, yieldToEventLoop} from "./geojson.js";

/** An area ready to be tested at sample positions in the model's reference. @internal */
export interface PreparedArea {
    /** Edges (horizontal ones left out: they never cross a row), with the polygon each belongs to. */
    E: number;
    ax: Float64Array; ay: Float64Array; bx: Float64Array; by: Float64Array;
    edgePolygon: Int32Array;
    polygonCount: number;
    bbox: [number, number, number, number];
    /** The bucket index: the edges of bucket q are idx[start[q] .. start[q + 1]). */
    K: number; minY: number; h: number; start: Int32Array; idx: Int32Array;
    /** Vertices given, kept by the clip, added by densification. */
    vertices: number; kept: number; added: number;
    bytes: number;
    /** Whether it covers part of the image (else it hides everything, or nothing inverted). */
    touches: boolean;
}

/** The index's memory budget. @internal */
export const INDEX_BUDGET = 32 * 1048576;
/** Above this many vertices after the clip, a warning (the guide's advice: simplify first). @internal */
export const LARGE_AREA = 200_000;

type Ring = number[];

/** Sutherland–Hodgman of one ring (interleaved) against a box; the result may be empty. */
function clipRing(r: Float64Array, [w, s, e, n]: number[]): Ring {
    let pts: Ring = Array.from(r);
    const planes: [0 | 1, number, boolean][] = [[0, w, true], [0, e, false], [1, s, true], [1, n, false]];
    for (const [axis, v, above] of planes) {
        const count = pts.length / 2;
        if (count === 0) break;
        const res: Ring = [];
        for (let i = 0; i < count; i++) {
            const j = (i + count - 1) % count;
            const px = pts[2 * j], py = pts[2 * j + 1], cx = pts[2 * i], cy = pts[2 * i + 1];
            const pv = axis === 0 ? px : py, cv = axis === 0 ? cx : cy;
            const pin = above ? pv >= v : pv <= v, cin = above ? cv >= v : cv <= v;
            if (cin !== pin) { const t = (v - pv) / (cv - pv); res.push(px + t * (cx - px), py + t * (cy - py)); }
            if (cin) res.push(cx, cy);
        }
        pts = res;
    }
    return pts.length >= 6 ? pts : [];
}

/**
 * Prepares `rings` (validated, in `from`) for a model in `to` whose data covers `extent`; edges are densified
 * until the transformed chord is within `tolerance` (model units) of the transformed lon/lat edge. `path` is the
 * rule's geometry, for messages.
 *
 * @internal
 */
export async function prepareArea(rings: AreaRings, from: CoordinateReference, to: CoordinateReference,
    extent: [number, number, number, number], tolerance: number, path: string, budget = INDEX_BUDGET, check?: () => void): Promise<PreparedArea> {
    const transform = isTransformationRequired(from, to) ? createTransformation(from, to) : null;
    // The footprint in the area's reference, 1% wider, to clip to; without it (a footprint the reference cannot
    // hold), no clip: the transformation then refuses what it cannot take.
    let box: number[] | null = null;
    try {
        const [minX, minY, maxX, maxY] = extent;
        const b = transform ? createTransformation(to, from).transformBounds(createBounds(to, [minX, maxX - minX, minY, maxY - minY]))
            : createBounds(to, [minX, maxX - minX, minY, maxY - minY]);
        const m = 0.01 * Math.max(b.width, b.height);
        box = [b.x - m, b.y - m, b.x + b.width + m, b.y + b.height + m];
    } catch {
        box = null;
    }
    const inP = createPoint(from, [0, 0]), outP = createPoint(to, [0, 0]);
    let kept = 0, added = 0, sinceYield = 0;
    const ax: number[] = [], ay: number[] = [], bx: number[] = [], by: number[] = [], owner: number[] = [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const polygonsOut: number[][][] = [];
    for (let p = 0; p < rings.polygons.length; p++) {
        const out: number[][] = [];
        for (let r = 0; r < rings.polygons[p].length; r++) {
            const clipped = box ? clipRing(rings.polygons[p][r], box) : Array.from(rings.polygons[p][r]);
            if (!clipped.length) continue;
            const n = clipped.length / 2;
            kept += n;
            const at = (x: number, y: number): [number, number] => {
                if (!transform) return [x, y];
                try {
                    inP.move2D(x, y);
                    transform.transform(inP, outP);
                    return [outP.x, outP.y];
                } catch {
                    throw new StyleError(`the position (${x}, ${y}) cannot be transformed to the model's reference ${to.identifier}`,
                        `${rings.paths[p]}[${r}]`, undefined, {code: "geojson.position-not-transformable", params: {position: [x, y], reference: to.identifier}});
                }
            };
            const ring: number[] = [];
            const densify = (x0: number, y0: number, p0: [number, number], x1: number, y1: number, p1: [number, number], depth: number) => {
                if (!transform || depth >= 16) return;
                const mx = (x0 + x1) / 2, my = (y0 + y1) / 2, pm = at(mx, my);
                if (Math.hypot(pm[0] - (p0[0] + p1[0]) / 2, pm[1] - (p0[1] + p1[1]) / 2) > tolerance) {
                    densify(x0, y0, p0, mx, my, pm, depth + 1);
                    ring.push(pm[0], pm[1]); added++;
                    densify(mx, my, pm, x1, y1, p1, depth + 1);
                }
            };
            const first = at(clipped[0], clipped[1]);
            let prev = first, px = clipped[0], py = clipped[1];
            ring.push(first[0], first[1]);
            for (let i = 1; i <= n; i++) {
                const x = clipped[2 * (i % n)], y = clipped[2 * (i % n) + 1];
                const q = i === n ? first : at(x, y);
                densify(px, py, prev, x, y, q, 0);
                if (i < n) ring.push(q[0], q[1]);
                prev = q; px = x; py = y;
                if (++sinceYield >= SLICE_VERTICES) { sinceYield = 0; await yieldToEventLoop(); check?.(); }
            }
            out.push(ring);
        }
        if (out.length) polygonsOut.push(out);
    }
    polygonsOut.forEach((poly, p) => {
        for (const ring of poly) {
            const n = ring.length / 2;
            for (let i = 0; i < n; i++) {
                const j = (i + 1) % n;
                const x0 = ring[2 * i], y0 = ring[2 * i + 1], x1 = ring[2 * j], y1 = ring[2 * j + 1];
                if (x0 < minX) minX = x0; if (x0 > maxX) maxX = x0; if (y0 < minY) minY = y0; if (y0 > maxY) maxY = y0;
                if (y0 === y1) continue;
                ax.push(x0); ay.push(y0); bx.push(x1); by.push(y1); owner.push(p);
            }
        }
    });
    if (kept + added > LARGE_AREA) {
        console.warn(`ria-geotiff: the polygon at ${path} keeps ${(kept + added).toLocaleString("en-US")} vertices on this image: `
            + "each tile its boundary crosses costs more; simplify it first (see \"Polygon masks\" in the developer guide)");
    }
    const E = ax.length;
    const AX = Float64Array.from(ax), AY = Float64Array.from(ay), BX = Float64Array.from(bx), BY = Float64Array.from(by);
    // Buckets: one per four edges, halved while the index would need more than the budget.
    const height = maxY - minY;
    const span = (K: number) => {
        const h = height / K || 1;
        let n = 0;
        for (let e = 0; e < E; e++) {
            const lo = AY[e] < BY[e] ? AY[e] : BY[e], hi = AY[e] < BY[e] ? BY[e] : AY[e];
            n += Math.min(K - 1, Math.floor((hi - minY) / h)) - Math.max(0, Math.floor((lo - minY) / h)) + 1;
        }
        return n;
    };
    let K = Math.max(16, Math.min(1 << 16, Math.ceil(E / 4)));
    while (K > 16 && span(K) * 4 > budget) K = Math.max(16, K >> 1);
    const h = height / K || 1;
    const q = (y: number) => Math.max(0, Math.min(K - 1, Math.floor((y - minY) / h)));
    const start = new Int32Array(K + 1);
    for (let e = 0; e < E; e++) for (let k = q(Math.min(AY[e], BY[e])); k <= q(Math.max(AY[e], BY[e])); k++) start[k + 1]++;
    for (let k = 0; k < K; k++) start[k + 1] += start[k];
    const idx = new Int32Array(start[K]), cursor = start.slice(0, K);
    for (let e = 0; e < E; e++) {
        for (let k = q(Math.min(AY[e], BY[e])); k <= q(Math.max(AY[e], BY[e])); k++) idx[cursor[k]++] = e;
        if (++sinceYield >= SLICE_VERTICES) { sinceYield = 0; await yieldToEventLoop(); check?.(); }
    }
    const edgePolygon = Int32Array.from(owner);
    return {
        E, ax: AX, ay: AY, bx: BX, by: BY, edgePolygon, polygonCount: polygonsOut.length,
        bbox: E ? [minX, minY, maxX, maxY] : [0, 0, -1, -1],
        K, minY, h, start, idx, vertices: rings.vertices, kept, added,
        bytes: AX.byteLength * 4 + edgePolygon.byteLength + start.byteLength + idx.byteLength,
        touches: E > 0 && minX < extent[2] && maxX > extent[0] && minY < extent[3] && maxY > extent[1],
    };
}
