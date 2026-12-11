// Polygon-mask spikes, Round 1 in Chromium: the Node methods, plus S7 (the browser's own rasterizer), on the main
// thread and in a worker. Bundled by browser/run.mjs; the page and the worker call `runAll`.
import {compileStyle} from "../../../src/rs/render.js";
import {diffCount, latticeOf, shapeOf, truth, type Lattice, type PolygonCoords, type Shape} from "../geom.js";
import {C1, type Method, S2, S3a, S3b, S3c, S4, S8, S9} from "../methods.js";

// ------------------------------------------------------------------------------------------------ S7

interface Canvas7 { s: Shape; path: Path2D | null; ctx: OffscreenCanvasRenderingContext2D; N: number; local: boolean; ringBox: Float64Array }

/**
 * S7: the polygon filled by the canvas (even-odd), read back, alpha >= 128 is inside. `local`: the path is rebuilt
 * per tile in pixel coordinates (rings outside the tile skipped), else built once in the shape's coordinates and
 * placed by setTransform (the canvas works in float32: large coordinates lose precision).
 */
export function S7(local: boolean, willReadFrequently: boolean): Method<Canvas7> {
    return {
        id: `S7-${local ? "local" : "once"}${willReadFrequently ? "-cpu" : "-gpu"}`,
        label: `canvas fill + getImageData, path ${local ? "per tile in pixels" : "once, setTransform"}, willReadFrequently ${willReadFrequently}`,
        prepare(s) {
            let path: Path2D | null = null;
            if (!local) {
                path = new Path2D();
                for (const r of s.rings) {
                    path.moveTo(r[0], r[1]);
                    for (let k = 2; k < r.length; k += 2) path.lineTo(r[k], r[k + 1]);
                    path.closePath();
                }
            }
            const ringBox = new Float64Array(s.rings.length * 4);
            s.rings.forEach((r, i) => {
                let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
                for (let k = 0; k < r.length; k += 2) { a = Math.min(a, r[k]); c = Math.max(c, r[k]); b = Math.min(b, r[k + 1]); d = Math.max(d, r[k + 1]); }
                ringBox.set([a, b, c, d], 4 * i);
            });
            const canvas = new OffscreenCanvas(512, 512);
            const ctx = canvas.getContext("2d", {willReadFrequently})!;
            return {s, path, ctx, N: 0, local, ringBox};
        },
        fill(C, L, out) {
            const N = L.N, ctx = C.ctx;
            if (ctx.canvas.width !== N) { ctx.canvas.width = N; ctx.canvas.height = N; }
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, N, N);
            ctx.fillStyle = "#fff";
            const sx = (L.maxX - L.minX) / N, sy = (L.maxY - L.minY) / N;
            if (C.local) {
                const p = new Path2D();
                C.s.rings.forEach((r, i) => {
                    const b = C.ringBox;
                    // A ring entirely beside, above or below the tile changes nothing in it; one left of it neither.
                    if (b[4 * i] > L.maxX || b[4 * i + 2] < L.minX || b[4 * i + 1] > L.maxY || b[4 * i + 3] < L.minY) return;
                    p.moveTo((r[0] - L.minX) / sx, (L.maxY - r[1]) / sy);
                    for (let k = 2; k < r.length; k += 2) p.lineTo((r[k] - L.minX) / sx, (L.maxY - r[k + 1]) / sy);
                    p.closePath();
                });
                ctx.fill(p, "evenodd");
            } else {
                ctx.setTransform(1 / sx, 0, 0, -1 / sy, -L.minX / sx, L.maxY / sy);
                ctx.fill(C.path!, "evenodd");
            }
            const data = ctx.getImageData(0, 0, N, N).data;
            for (let i = 0; i < N * N; i++) out[i] = data[4 * i + 3] >= 128 ? 1 : 0;
        },
    };
}

// ------------------------------------------------------------------------------------------------ runs

export interface ShapeInput { name: string; polygons: PolygonCoords[]; tiles: { kind: string; level: number; minX: number; minY: number; size: number; N: number }[] }

/**
 * Median and p95 per call. Chromium rounds performance.now() to 0.1 ms here, so each sample times a batch of calls
 * lasting at least 5 ms; at least 5 samples, up to 60 ms in total (one call when it alone is over 100 ms).
 */
function time(fn: () => void): { median: number; p95: number } {
    const first = performance.now(); fn(); const once = performance.now() - first;
    if (once > 100) return {median: once, p95: once};
    let batch = 1;
    for (;;) { const s = performance.now(); for (let i = 0; i < batch; i++) fn(); if (performance.now() - s >= 5 || batch >= 4096) break; batch *= 2; }
    const t: number[] = [];
    let total = 0;
    while (t.length < 5 || (t.length < 25 && total < 60)) {
        const s = performance.now();
        for (let i = 0; i < batch; i++) fn();
        const d = performance.now() - s;
        t.push(d / batch); total += d;
    }
    t.sort((a, b) => a - b);
    return {median: t[t.length >> 1], p95: t[Math.min(t.length - 1, Math.floor(t.length * 0.95))]};
}

function methods(): Method[] {
    return [S2, S3a("auto"), S3c("auto"), S3b("auto"), S4(true), S9(4), C1(4), S8(4096), S7(false, true), S7(false, false), S7(true, true), S7(true, false)];
}

/** Every method on every tile of the shapes: timings and pixels differing from the truth. */
export function runAll(shapes: ShapeInput[], where: string) {
    const rows: any[] = [];
    for (const input of shapes) {
        const s = shapeOf(input.name, input.polygons);
        const tiles: { kind: string; level: number; L: Lattice }[] = input.tiles.map((t) => ({kind: t.kind, level: t.level, L: latticeOf(t.minX, t.minY, t.size, t.N)}));
        const truths = tiles.map((t) => truth(s, t.L));
        for (const m of methods()) {
            if (m.id.startsWith("S2") && s.E > 200_000) continue;
            const p0 = performance.now();
            const state = m.prepare(s);
            const prepare = performance.now() - p0;
            tiles.forEach((t, k) => {
                const out = new Uint8Array(t.L.N * t.L.N);
                const tm = time(() => m.fill(state, t.L, out));
                rows.push({where, shape: s.name, edges: s.E, N: t.L.N, method: m.id, kind: t.kind, level: t.level, prepare, ms: tm.median, p95: tm.p95, diff: diffCount(out, truths[k])});
            });
        }
    }
    return rows;
}

/** I1 (first look): the band route against a dedicated flag pass, with today's style compiler. */
export function bandRoute(N: number, where: string) {
    const n = N * N;
    const rnd = (k: number) => Float32Array.from({length: n}, (_, i) => ((i * 2654435761 + k) % 10000) / 10000);
    const flags = new Uint8Array(n);
    for (let i = 0; i < n; i++) flags[i] = (i % N) < N / 2 ? 1 : 0;
    const aoi = Float32Array.from(flags);
    const bands = {red: rnd(1), green: rnd(2), blue: rnd(3), nir: rnd(4), aoi};
    const names = Object.keys(bands);
    const ndvi = {type: "pseudocolor", expression: "(nir - red) / (nir + red)", stretch: [0, 1], colorMap: "greens"} as const;
    const styles: Record<string, any> = {
        "NDVI, no polygon": {render: ndvi},
        "NDVI + mask {band: aoi, values: [0]}": {render: ndvi, mask: [{band: "aoi", values: [0]}]},
        "NDVI + mask {band: aoi, values: [0], invert}": {render: ndvi, mask: [{band: "aoi", values: [0], invert: true}]},
        "NDVI as where(aoi == 1, …, 0 / 0)": {render: {...ndvi, expression: "where(aoi == 1, (nir - red) / (nir + red), 0 / 0)"}},
        "RGB, no polygon": {render: {type: "rgb", red: "red", green: "green", blue: "blue", stretch: [0, 1]}},
        "RGB + mask {band: aoi, values: [0]}": {render: {type: "rgb", red: "red", green: "green", blue: "blue", stretch: [0, 1]}, mask: [{band: "aoi", values: [0]}]},
    };
    const out = new Uint8ClampedArray(4 * n);
    const rows: any[] = [];
    for (const [label, style] of Object.entries(styles)) {
        const c = compileStyle(style, names);
        rows.push({where, N, label, ms: time(() => c.render(bands, n, [], out)).median});
    }
    rows.push({where, N, label: "dedicated flag pass (alpha = 0 where outside)", ms: time(() => { for (let i = 0; i < n; i++) if (!flags[i]) out[4 * i + 3] = 0; }).median});
    rows.push({where, N, label: "flags → Float32 band", ms: time(() => { for (let i = 0; i < n; i++) aoi[i] = flags[i]; }).median});
    return rows;
}

(globalThis as any).spike = {runAll, bandRoute};
if (typeof (globalThis as any).WorkerGlobalScope !== "undefined") {
    self.onmessage = (e: MessageEvent) => {
        const {what, args} = e.data;
        try { (self as any).postMessage({ok: (globalThis as any).spike[what](...args)}); } catch (error) { (self as any).postMessage({error: String((error as Error)?.stack ?? error)}); }
    };
}
