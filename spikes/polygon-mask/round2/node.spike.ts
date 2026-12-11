// Polygon-mask spikes, Round 2 in Node: correctness on thousands of random polygons, and repeated timings.
// Run: npx vitest run --config spikes/vitest.config.ts spikes/polygon-mask/round2/node.spike.ts
import {writeFileSync} from "node:fs";
import {afterAll, it} from "vitest";
import {datasets} from "../datasets.js";
import {diffCount, latticeOf, type Lattice, type PolygonCoords, rng, shapeOf, truth} from "../geom.js";
import {allZero, bucketCount, candidateA, candidateAUnion, candidateB} from "./candidates.js";
import type {Method} from "../methods.js";

const report: string[] = [];
const say = (s = "") => { report.push(s); process.stdout.write(s + "\n"); };
afterAll(() => writeFileSync(new URL("../results/round2-node.md", import.meta.url), `# Round 2, Node ${process.version}\n\n${report.join("\n")}\n`));

// ------------------------------------------------------------------------------------------------ generators

type Gen = (r: () => number) => { polygons: PolygonCoords[]; overlapping: boolean; snapTo?: Lattice };

const star = (r: () => number, cx: number, cy: number, R: number, n: number, ccw = true): number[][] => {
    const ring: number[][] = [];
    for (let i = 0; i < n; i++) {
        const a = ((ccw ? i : n - i) / n) * 2 * Math.PI, rr = R * (0.45 + 0.55 * r());
        ring.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]);
    }
    return [...ring, ring[0]];
};

const generators: Record<string, Gen> = {
    // A star with 0–3 holes (holes wound either way: even-odd must not care)
    "polygon with holes": (r) => {
        const n = 3 + Math.floor(r() ** 2 * 400);
        const holes = Math.floor(r() * 4);
        const rings = [star(r, 0, 0, 100, n)];
        for (let h = 0; h < holes; h++) {
            const a = r() * 2 * Math.PI, d = 15 * r();
            rings.push(star(r, d * Math.cos(a), d * Math.sin(a), 8 + 12 * r(), 3 + Math.floor(r() * 40), r() < 0.5));
        }
        return {polygons: [rings], overlapping: false};
    },
    // 2–12 parts side by side, some with a hole
    "multipolygon": (r) => {
        const parts = 2 + Math.floor(r() * 11);
        const polygons: PolygonCoords[] = [];
        for (let p = 0; p < parts; p++) {
            const cx = (p % 4) * 60, cy = Math.floor(p / 4) * 60;
            const rings = [star(r, cx, cy, 28, 3 + Math.floor(r() * 80))];
            if (r() < 0.4) rings.push(star(r, cx, cy, 6, 3 + Math.floor(r() * 12), r() < 0.5));
            polygons.push(rings);
        }
        return {polygons, overlapping: false};
    },
    // One ring crossing itself (even-odd: the overlaps alternate)
    "self-intersecting ring": (r) => {
        const n = 4 + Math.floor(r() * 60), ring: number[][] = [];
        for (let i = 0; i < n; i++) ring.push([200 * r() - 100, 200 * r() - 100]);
        return {polygons: [[[...ring, ring[0]]]], overlapping: false};
    },
    // Parts that overlap (invalid GeoJSON, found in real data)
    "overlapping parts": (r) => {
        const parts = 2 + Math.floor(r() * 4), polygons: PolygonCoords[] = [];
        for (let p = 0; p < parts; p++) polygons.push([star(r, 30 * r(), 30 * r(), 40, 3 + Math.floor(r() * 50))]);
        return {polygons, overlapping: true};
    },
    // Every vertex on a pixel centre of one tile, many edges horizontal or vertical, duplicates
    "vertices on pixel centres": (r) => {
        const N = 64, L = latticeOf(0, 0, 64, N);
        const at = () => [L.xs[Math.floor(r() * N)], L.ys[Math.floor(r() * N)]];
        const ring: number[][] = [];
        let [x, y] = at();
        for (let i = 0; i < 4 + Math.floor(r() * 30); i++) {
            ring.push([x, y]);
            if (r() < 0.15) ring.push([x, y]);                              // duplicate
            const p = at();
            if (r() < 0.6) { if (r() < 0.5) x = p[0]; else y = p[1]; }     // axis-aligned edge
            else [x, y] = p;
        }
        const polygons: PolygonCoords[] = [[[...ring, ring[0]]]];
        if (r() < 0.5) {   // a hole on centres too
            const [hx, hy] = at(), w = L.xs[1] - L.xs[0];
            polygons[0].push([[hx, hy], [hx + 3 * w, hy], [hx + 3 * w, hy + 3 * w], [hx, hy + 3 * w], [hx, hy]]);
        }
        return {polygons, overlapping: false, snapTo: L};
    },
};

it("property test: random polygons, exact against the truth", () => {
    const methods: Method[] = [candidateA(), candidateAUnion(), candidateB()];
    say("## Correctness on random polygons (each against the truth: union of polygons, even-odd within each)");
    say("");
    say("| generator | polygons | tiles | A: pixels ≠ (tiles) | A∪: pixels ≠ (tiles) | B: pixels ≠ (tiles) |");
    say("|---|---|---|---|---|---|");
    const r = rng(2026);
    for (const [name, gen] of Object.entries(generators)) {
        const count = 1000;
        const diffs = methods.map(() => ({px: 0, tiles: 0}));
        let tiles = 0;
        for (let k = 0; k < count; k++) {
            const g = gen(r);
            const s = shapeOf(`${name}-${k}`, g.polygons);
            const states = methods.map((m) => m.prepare(s));
            const [minX, minY, maxX, maxY] = s.bbox;
            const extent = Math.max(maxX - minX, maxY - minY) || 1;
            const lattices: Lattice[] = g.snapTo ? [g.snapTo] : [];
            for (let t = 0; t < 4; t++) {
                const size = extent * 2 ** (1 - 8 * r()), N = r() < 0.75 ? 64 : 256;
                lattices.push(latticeOf(minX - size / 2 + r() * (maxX - minX + size / 2), minY - size / 2 + r() * (maxY - minY + size / 2), size, N));
            }
            for (const L of lattices) {
                tiles++;
                const want = truth(s, L), out = new Uint8Array(L.N * L.N);
                methods.forEach((m, i) => {
                    m.fill(states[i], L, out);
                    const d = diffCount(out, want);
                    if (d) { diffs[i].px += d; diffs[i].tiles++; }
                });
            }
        }
        say(`| ${name} | ${count} | ${tiles} | ${diffs[0].px} (${diffs[0].tiles}) | ${diffs[1].px} (${diffs[1].tiles}) | ${diffs[2].px} (${diffs[2].tiles}) |`);
    }
}, 3_000_000);

it("repeated timings: 30 repetitions per candidate and shape", () => {
    const MiB = 1048576;
    const methods: Method[] = [candidateA(), candidateAUnion(), candidateB()];
    const shapes = datasets("all").filter((d) => ["field", "south-africa", "norway", "russia", "indonesia", "chile", "ragged-1000k"].includes(d.shape.name));
    say("");
    say("## Repeated timings (30 repetitions; median of the repetition medians, and their range)");
    say("");
    say("| shape | candidate | prepare ms | index MB | boundary tile ms (256²) | range over 30 | random tile ms | range | skip test on top (A) |");
    say("|---|---|---|---|---|---|---|---|---|");
    const med = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s[s.length >> 1]; };
    for (const d of shapes) {
        const s = d.shape, tiles = d.tiles(256);
        for (const m of methods) {
            const prep: number[] = [], edgeMeds: number[] = [], randMeds: number[] = [], skipMeds: number[] = [];
            let bytes = 0;
            for (let rep = 0; rep < 30; rep++) {
                const t0 = performance.now(); const st = m.prepare(s); prep.push(performance.now() - t0);
                bytes = m.bytes?.(st) ?? 0;
                const out = new Uint8Array(256 * 256), e: number[] = [], rnd: number[] = [], sk: number[] = [];
                for (const t of tiles) {
                    const a = performance.now(); m.fill(st, t.L, out); const ms = performance.now() - a;
                    (t.kind === "random" ? rnd : e).push(ms);
                    const b = performance.now(); allZero(out); sk.push(performance.now() - b);
                }
                edgeMeds.push(med(e)); randMeds.push(med(rnd)); skipMeds.push(med(sk));
            }
            const range = (v: number[]) => `${Math.min(...v).toFixed(3)}–${Math.max(...v).toFixed(3)}`;
            say(`| ${s.name} | ${m.id} | ${med(prep).toFixed(1)} | ${(bytes / MiB).toFixed(1)} | ${med(edgeMeds).toFixed(3)} | ${range(edgeMeds)} | ${med(randMeds).toFixed(3)} | ${range(randMeds)} | ${m.id === "A" ? med(skipMeds).toFixed(4) : ""} |`);
        }
    }
    // The memory bound on the hairy ring: bucket count, index size, tile time
    say("");
    say("### The index bounded by memory, hairy 1M ring");
    say("");
    say("| budget | buckets | index MB | prepare ms | boundary tile ms |");
    say("|---|---|---|---|---|");
    const hairy = shapes.find((d) => d.shape.name === "ragged-1000k")!;
    for (const budget of [4, 16, 64, 256]) {
        const m = candidateA(budget * MiB), t0 = performance.now(), st = m.prepare(hairy.shape), p = performance.now() - t0;
        const out = new Uint8Array(256 * 256), times: number[] = [];
        for (const t of hairy.tiles(256).filter((t) => t.kind === "edge")) { const a = performance.now(); m.fill(st, t.L, out); times.push(performance.now() - a); }
        say(`| ${budget} MiB | ${bucketCount(hairy.shape, budget * MiB)} | ${((m.bytes!(st)) / MiB).toFixed(1)} | ${p.toFixed(0)} | ${med(times).toFixed(2)} |`);
    }
}, 3_000_000);

void shapeOf;
