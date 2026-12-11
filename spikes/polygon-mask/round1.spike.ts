// Polygon-mask spikes, Round 1 in Node: every method on every shape and tile, timed and compared with the truth.
// Run: npx vitest run --config spikes/vitest.config.ts spikes/polygon-mask/round1.spike.ts
// Quick run: QUICK=1 (small shapes only).
import {writeFileSync} from "node:fs";
import {afterAll, it} from "vitest";
import {datasets} from "./datasets.js";
import {diffCount, insideShare, latticeOf, rng, truth} from "./geom.js";
import {buildGrid, C1, classify, classifyByCells, type Method, S1, S1w, S2, S3a, S3b, S3c, S4, S5, S8, S9} from "./methods.js";

const log = (s: string) => process.stdout.write(s + "\n");

/** Median and p95 of repeated runs: at least 3 (1 when a run is over 100 ms), up to 25 or 40 ms in total. */
function time(fn: () => void): { median: number; p95: number } {
    const first = performance.now(); fn(); const once = performance.now() - first;
    if (once > 100) return {median: once, p95: once};
    const t: number[] = [];
    let total = 0;
    while (t.length < 3 || (t.length < 25 && total < 40)) { const s = performance.now(); fn(); const d = performance.now() - s; t.push(d); total += d; }
    t.sort((a, b) => a - b);
    return {median: t[t.length >> 1], p95: t[Math.min(t.length - 1, Math.floor(t.length * 0.95))]};
}

const pct = (v: number[], p: number) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : NaN; };
const f = (v: number, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : "–");

const quick = !!process.env.QUICK;
const only = process.env.ONLY?.split(",");
const pick = process.env.METHODS?.split(",");
const methods: Method[] = [S1, S1w, S2, S3a(256), S3a(4096), S3a("auto"), S3c("auto"), S3b("auto"), S4(false), S4(true), S9(4), S9(16), S5(4, 8), S5(4, 16), C1(4), S8(1024), S8(4096)].filter((m) => !pick || pick.includes(m.id));
const rows: any[] = [];
const summary: string[] = ["| shape | edges | N | method | prepare ms | MB | edge tiles median ms | edge p95 | random median ms | worst ms | pixels ≠ truth (tiles) |", "|---|---|---|---|---|---|---|---|---|---|---|"];
const classes: string[] = ["| shape | level | tile size | inside | outside | edge | edge but uniform (false edge) | wrong | cells only: edge | cells only: wrong |", "|---|---|---|---|---|---|---|---|---|---|"];

for (const d of datasets(quick ? "quick" : "all").filter((d) => !only || only.includes(d.shape.name))) {
    it(d.shape.name, () => {
        const s = d.shape;
        log(`\n== ${s.name}: ${s.vertices} vertices, ${s.E} edges, ${s.polygonCount} polygons, ${s.rings.length} rings`);
        for (const N of [256, 512]) {
            if (N === 512 && s.E > 200_000) continue;
            const tiles = d.tiles(N);
            const truths = tiles.map((t) => truth(s, t.L));
            const out = new Uint8Array(N * N);
            for (const m of methods) {
                const slowPerPixel = m.id.startsWith("S1");
                if (slowPerPixel && (s.E > 3000 || N === 512)) continue;
                const p0 = performance.now();
                const state = m.prepare(s);
                const prepare = performance.now() - p0;
                const bytes = m.bytes?.(state) ?? 0;
                const edgeMs: number[] = [], randomMs: number[] = [];
                let diffs = 0, diffTiles = 0, worst = 0;
                tiles.forEach((t, k) => {
                    if (slowPerPixel && t.kind === "random" && k % 3) return;  // S1 is slow: a third of the random tiles
                    const tm = time(() => m.fill(state, t.L, out));
                    const dc = diffCount(out, truths[k]);
                    diffs += dc; if (dc) diffTiles++;
                    worst = Math.max(worst, tm.median);
                    (t.kind === "random" ? randomMs : edgeMs).push(tm.median);
                    rows.push({shape: s.name, N, method: m.id, kind: t.kind, level: t.level, ms: tm.median, p95: tm.p95, diff: dc, inside: insideShare(truths[k])});
                });
                const line = `| ${s.name} | ${s.E} | ${N} | ${m.id} | ${f(prepare, 1)} | ${f(bytes / 1048576, 2)} | ${f(pct(edgeMs, 0.5))} | ${f(pct(edgeMs, 0.95))} | ${f(pct(randomMs, 0.5))} | ${f(worst)} | ${diffs} (${diffTiles}) |`;
                summary.push(line);
                log(line);
            }
        }
        // S6: how tiles classify over the shape's box, per level, and whether the classification is ever wrong
        if (s.name.startsWith("on-centres") || s.name === "overlap") return;
        const g = buildGrid(s, Math.max(4, Math.min(2048, Math.ceil(Math.sqrt(s.E / 4)))));
        const [minX, minY, maxX, maxY] = s.bbox;
        const extent = Math.max(maxX - minX, maxY - minY);
        let size = 2 ** Math.ceil(Math.log2(Math.max(extent * 1.01, d.finest * 256)));
        const r = rng(7);
        for (let level = 0; size >= (d.finest / 16) * 256 * 0.999; level++, size /= 2) {
            let inside = 0, outside = 0, edge = 0, falseEdge = 0, wrong = 0, cellEdge = 0, cellWrong = 0;
            const n = 200;
            for (let k = 0; k < n; k++) {
                const x = minX + r() * (maxX - minX), y = minY + r() * (maxY - minY);
                const L = latticeOf(Math.floor(x / size) * size, Math.floor(y / size) * size, size, 256);
                const c = classify(g, L), cc = classifyByCells(g, L);
                if (c === "inside") inside++; else if (c === "outside") outside++; else edge++;
                if (cc === "edge") cellEdge++;
                if (k < 25 && s.E <= 200_000) {
                    const share = insideShare(truth(s, L));
                    const uniform = share === 0 || share === 1;
                    if (c === "edge" && uniform) falseEdge++;
                    if (c !== "edge" && (!uniform || (c === "inside") !== (share === 1))) wrong++;
                    if (cc !== "edge" && (!uniform || (cc === "inside") !== (share === 1))) cellWrong++;
                }
            }
            classes.push(`| ${s.name} | ${level} | ${size.toPrecision(3)} | ${(100 * inside / n).toFixed(0)}% | ${(100 * outside / n).toFixed(0)}% | ${(100 * edge / n).toFixed(0)}% | ${falseEdge}/25 | ${wrong}/25 | ${(100 * cellEdge / n).toFixed(0)}% | ${cellWrong}/25 |`);
        }
    }, 3_000_000);
}

afterAll(() => {
    log("\n" + classes.join("\n"));
    writeFileSync(new URL(`./results/round1-node${only || pick ? "-" + [...(only ?? []), ...(pick ?? [])].join("-") : ""}.json`, import.meta.url), JSON.stringify(rows));
    writeFileSync(new URL(`./results/round1-node${only || pick ? "-" + [...(only ?? []), ...(pick ?? [])].join("-") : ""}.md`, import.meta.url), `# Round 1, Node ${process.version}\n\n${summary.join("\n")}\n\n## S6: tile classification over the shape's box (200 random tiles per level)\n\n${classes.join("\n")}\n`);
});
