// Polygon-mask spikes, Round 2, candidate C: the polygon simplified per zoom level (Douglas–Peucker, tolerance a
// fraction of that level's pixel), measured against the exact result of the unsimplified polygon.
// Run: npx vitest run --config spikes/vitest.config.ts spikes/polygon-mask/round2/simplify.spike.ts
import {appendFileSync} from "node:fs";
import {it} from "vitest";
import {datasets} from "../datasets.js";
import {diffCount, type PolygonCoords, shapeOf, truth} from "../geom.js";
import {candidateAUnion} from "./candidates.js";

/** Douglas–Peucker of one closed ring (interleaved), iterative; keeps at least 3 vertices. */
function simplifyRing(r: Float64Array, tol: number): number[][] {
    const n = r.length / 2;
    if (n <= 4) return Array.from({length: n}, (_, i) => [r[2 * i], r[2 * i + 1]]);
    const keep = new Uint8Array(n);
    keep[0] = 1; keep[n - 1] = 1;
    const stack: [number, number][] = [[0, n - 1]];
    const t2 = tol * tol;
    while (stack.length) {
        const [a, b] = stack.pop()!;
        const ax = r[2 * a], ay = r[2 * a + 1], bx = r[2 * b], by = r[2 * b + 1];
        const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
        let worst = -1, at = -1;
        for (let i = a + 1; i < b; i++) {
            const px = r[2 * i] - ax, py = r[2 * i + 1] - ay;
            let d: number;
            if (len === 0) d = px * px + py * py;
            else { const c = px * dy - py * dx; d = (c * c) / len; }
            if (d > worst) { worst = d; at = i; }
        }
        if (worst > t2 && at > 0) { keep[at] = 1; stack.push([a, at], [at, b]); }
    }
    const out: number[][] = [];
    for (let i = 0; i < n; i++) if (keep[i]) out.push([r[2 * i], r[2 * i + 1]]);
    // the farthest vertex from the first, so that a ring never collapses to a segment
    if (out.length < 3) return Array.from({length: n}, (_, i) => [r[2 * i], r[2 * i + 1]]);
    return out;
}

it("C: per-level simplification", () => {
    const lines: string[] = ["", "## Candidate C: the polygon simplified per level (Douglas–Peucker, tolerance = ¼ of the level's pixel)", "",
        "| shape | level | pixel | vertices kept | simplify ms | A∪ tile ms (exact polygon) | A∪ tile ms (simplified) | pixels ≠ exact, per tile |", "|---|---|---|---|---|---|---|---|"];
    for (const d of datasets("all").filter((d) => ["norway", "russia", "ragged-1000k"].includes(d.shape.name))) {
        const s = d.shape, A = candidateAUnion(), exact = A.prepare(s);
        const tiles = d.tiles(256).filter((t) => t.kind === "edge");
        const levels = [...new Set(tiles.map((t) => t.level))].sort((a, b) => a - b);
        for (const level of levels.filter((_, i) => i % 2 === 0)) {
            const mine = tiles.filter((t) => t.level === level);
            const pixel = (mine[0].L.maxX - mine[0].L.minX) / 256;
            const t0 = performance.now();
            const polygons: PolygonCoords[] = [];
            s.rings.forEach((r, i) => { (polygons[s.ringPolygon[i]] ??= []).push(simplifyRing(r, pixel / 4)); });
            const simple = shapeOf(s.name + "-s", polygons.filter(Boolean));
            const simplifyMs = performance.now() - t0;
            const st = A.prepare(simple);
            let te = 0, ts = 0, diff = 0;
            const out = new Uint8Array(256 * 256);
            for (const t of mine) {
                const want = truth(s, t.L);
                let a = performance.now(); A.fill(exact, t.L, out); te += performance.now() - a;
                a = performance.now(); A.fill(st, t.L, out); ts += performance.now() - a;
                diff += diffCount(out, want);
            }
            lines.push(`| ${s.name} | ${level} | ${pixel.toPrecision(2)} | ${simple.vertices.toLocaleString("en-US")} of ${s.vertices.toLocaleString("en-US")} | ${simplifyMs.toFixed(0)} | ${(te / mine.length).toFixed(3)} | ${(ts / mine.length).toFixed(3)} | ${(diff / mine.length).toFixed(1)} |`);
        }
    }
    process.stdout.write(lines.join("\n") + "\n");
    appendFileSync(new URL("../results/round2-node.md", import.meta.url), lines.join("\n") + "\n");
}, 3_000_000);
