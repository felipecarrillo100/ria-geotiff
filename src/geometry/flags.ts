/**
 * Which sample positions a prepared area hides: the prepared scanline (edges in horizontal buckets; per row only
 * the crossings inside the sampled span are sorted), with a parity per polygon so that overlapping parts do not cut
 * each other. A position is inside when its centre is, by ray casting to +x with the half-open test.
 */
import type {PreparedArea} from "./prepare.js";

let cross = new Float64Array(1024);
let owner = new Int32Array(1024);
let order = new Int32Array(1024);
let parity = new Uint8Array(64);

function room(n: number, polygons: number): void {
    if (n > cross.length) { cross = new Float64Array(2 * n); owner = new Int32Array(2 * n); order = new Int32Array(2 * n); }
    if (polygons > parity.length) parity = new Uint8Array(2 * polygons);
}

/**
 * Sets `hidden[j * xs.length + i]` to 1 where the area hides the position (`xs[i]`, `ys[j]`): outside the area, or
 * inside it with `invert`. Leaves the other entries as they are, so that several rules add up. `xs` ascending.
 *
 * @internal
 */
export function hideByArea(a: PreparedArea, xs: Float64Array, ys: Float64Array, hidden: Uint8Array, invert: boolean): void {
    const N = xs.length, x0 = xs[0], x1 = xs[N - 1];
    let yMin = Infinity, yMax = -Infinity;
    for (let j = 0; j < ys.length; j++) { if (ys[j] < yMin) yMin = ys[j]; if (ys[j] > yMax) yMax = ys[j]; }
    // Positions outside the area's box are outside the area.
    if (a.E === 0 || x1 < a.bbox[0] || x0 > a.bbox[2] || yMax < a.bbox[1] || yMin > a.bbox[3]) {
        if (!invert) hidden.fill(1, 0, N * ys.length);
        return;
    }
    const multi = a.polygonCount > 1;
    room(0, a.polygonCount);
    for (let j = 0; j < ys.length; j++) {
        const y = ys[j], base = j * N, q = Math.floor((y - a.minY) / a.h);
        let k = 0, right = 0;
        if (multi) parity.fill(0, 0, a.polygonCount);
        if (q >= 0 && q < a.K) {
            const from = a.start[q], to = a.start[q + 1];
            room(to - from, a.polygonCount);
            for (let t = from; t < to; t++) {
                const e = a.idx[t], ay = a.ay[e], by = a.by[e];
                if ((ay > y) !== (by > y)) {
                    const xc = a.ax[e] + (y - ay) * (a.bx[e] - a.ax[e]) / (by - ay);
                    if (xc > x1) { if (multi) parity[a.edgePolygon[e]] ^= 1; else right ^= 1; }
                    else if (xc > x0) { cross[k] = xc; owner[k] = a.edgePolygon[e]; order[k] = k; k++; }
                }
            }
        }
        // The state of the first position: the parity of every crossing to its right (per polygon when several).
        let inside: number;
        if (multi) {
            for (let m = 0; m < k; m++) parity[owner[m]] ^= 1;
            inside = 0;
            for (let p = 0; p < a.polygonCount; p++) inside += parity[p];
        } else inside = (right + k) & 1;
        if (k > 1) {
            if (multi) order.subarray(0, k).sort((u, v) => cross[u] - cross[v]);
            else cross.subarray(0, k).sort();
        }
        let i = 0;
        for (let m = 0; m <= k; m++) {
            const xc = m < k ? cross[multi ? order[m] : m] : Infinity;
            let e = i;
            while (e < N && xs[e] < xc) e++;
            if ((inside > 0) === invert && e > i) hidden.fill(1, base + i, base + e);
            i = e;
            if (m < k) {
                if (multi) { const p = owner[order[m]]; parity[p] ^= 1; inside += parity[p] ? 1 : -1; }
                else inside ^= 1;
            }
        }
    }
}
