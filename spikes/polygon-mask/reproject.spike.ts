// Polygon-mask spikes, Round 1: bringing a CRS84 polygon and a tile into one reference (R1–R4), with LuciadRIA.
// Run: npx vitest run --config spikes/vitest.config.ts spikes/polygon-mask/reproject.spike.ts
//
// R1: the polygon's vertices transformed once to the model's reference (as MapEvolution's featureWrite does, one
//     position at a time), long edges densified first; then the tile is filled in the model's reference (S3a).
// R2: every pixel centre of the tile transformed to CRS84 and tested there (exact for "edges are straight in
//     lon/lat", RFC 7946, but 65,536 transformations per tile).
// R3: a coarse grid of the tile transformed, the pixel centres interpolated, tested in CRS84.
// R4: what breaks: far outside the projection's zone, the poles, the antimeridian.
import {writeFileSync} from "node:fs";
import {afterAll, it} from "vitest";
import {addReference, getReference} from "@luciad/ria/reference/ReferenceProvider.js";
import {parseWellKnownText} from "@luciad/ria/reference/ReferenceProvider.js";
import type {CoordinateReference} from "@luciad/ria/reference/CoordinateReference.js";
import {createBounds, createPoint} from "@luciad/ria/shape/ShapeFactory.js";
import {createTransformation} from "@luciad/ria/transformation/TransformationFactory.js";
import {country} from "./datasets.js";
import {crossX, diffCount, latticeOf, type PolygonCoords, rng, shapeOf, type Shape} from "./geom.js";
import {buildBuckets, type Buckets, fillRowsBuckets} from "./methods.js";

const log = (s: string) => process.stdout.write(s + "\n");
const report: string[] = [];
const say = (s = "") => { report.push(s); log(s); };

// The application registers what LuciadRIA does not know (resolveReference); here, two standard definitions.
const WKT: Record<string, string> = {
    "EPSG:32633": 'PROJCS["WGS 84 / UTM zone 33N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",15],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],UNIT["metre",1],AUTHORITY["EPSG","32633"]]',
    "EPSG:3035": 'PROJCS["ETRS89-extended / LAEA Europe",GEOGCS["ETRS89",DATUM["European_Terrestrial_Reference_System_1989",SPHEROID["GRS 1980",6378137,298.257222101],TOWGS84[0,0,0,0,0,0,0]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Lambert_Azimuthal_Equal_Area"],PARAMETER["latitude_of_center",52],PARAMETER["longitude_of_center",10],PARAMETER["false_easting",4321000],PARAMETER["false_northing",3210000],UNIT["metre",1],AUTHORITY["EPSG","3035"]]',
};
function reference(id: string): CoordinateReference {
    try { return getReference(id); } catch {
        addReference(parseWellKnownText(WKT[id], "EPSG", id.split(":")[1]), id);
        return getReference(id);
    }
}

const crs84 = getReference("CRS:84");

/** Exact test of one point against prepared buckets (no sorting: parity of the crossings to its right). */
function pointIn(B: Buckets, x: number, y: number): number {
    const q = Math.floor((y - B.minY) / B.h);
    if (q < 0 || q >= B.K) return 0;
    const s = B.s;
    let v = 0;
    for (let t = B.start[q]; t < B.start[q + 1]; t++) {
        const e = B.idx[t], ay = s.ay[e], by = s.by[e];
        if ((ay > y) !== (by > y) && x < crossX(s.ax[e], ay, s.bx[e], by, y)) v ^= 1;
    }
    return v;
}

const autoK = (s: Shape) => Math.max(16, Math.min(1 << 16, Math.ceil(s.E / 4)));

interface Transformed { polygons: PolygonCoords[]; failures: number; added: number; ms: number }

/**
 * R1: every vertex to `to`, edges subdivided until the straight chord in `to` is within `tolerance` of the image
 * of the lon/lat edge (checked at the midpoint, recursively). `reuse`: one input and one output point for all.
 */
function transformPolygons(polygons: PolygonCoords[], to: CoordinateReference, tolerance: number, reuse: boolean, wrap = false): Transformed {
    const t = createTransformation(crs84, to, wrap ? {normalizeWrapAround: true} : undefined);
    const inP = createPoint(crs84, [0, 0]), outP = createPoint(to, [0, 0]);
    let failures = 0, added = 0;
    const one = (lon: number, lat: number): [number, number] | null => {
        try {
            if (reuse) { inP.move2D(lon, lat); t.transform(inP, outP); return [outP.x, outP.y]; }
            const q = t.transform(createPoint(crs84, [lon, lat]));
            return [q.x, q.y];
        } catch { return null; }
    };
    const t0 = performance.now();
    const out = polygons.map((polygon) => polygon.map((ring) => {
        const res: number[][] = [];
        let prev: [number, number] | null = null, prevLL: number[] | null = null;
        const subdivide = (a: number[], pa: [number, number], b: number[], pb: [number, number], depth: number) => {
            if (depth < 16 && Number.isFinite(tolerance)) {
                const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
                const pm = one(m[0], m[1]);
                if (pm && Math.hypot(pm[0] - (pa[0] + pb[0]) / 2, pm[1] - (pa[1] + pb[1]) / 2) > tolerance) {
                    subdivide(a, pa, m, pm, depth + 1);
                    res.push(pm); added++;
                    subdivide(m, pm, b, pb, depth + 1);
                }
            }
        };
        for (const ll of [...ring, ring[0]]) {
            const p = one(ll[0], ll[1]);
            if (!p) { failures++; continue; }
            if (prev && prevLL) subdivide(prevLL, prev, ll, p, 0);
            res.push(p);
            prev = p; prevLL = ll;
        }
        return res;
    }));
    return {polygons: out, failures, added, ms: performance.now() - t0};
}

/** The tiles of a polygon in `to`: one on its boundary (around a random vertex) per level, pixels from `coarse` down to `fine`. */
function tilesIn(s: Shape, coarse: number, fine: number, N: number) {
    const r = rng(3), verts: [number, number][] = [];
    for (const ring of s.rings) for (let k = 0; k < ring.length; k += 2) verts.push([ring[k], ring[k + 1]]);
    const tiles = [];
    for (let px = coarse; px >= fine * 0.999; px /= 2) {
        const size = px * N;
        for (let e = 0; e < 3; e++) {
            const [x, y] = verts[Math.floor(r() * verts.length)];
            tiles.push({px, L: latticeOf(Math.floor(x / size) * size, Math.floor(y / size) * size, size, N)});
        }
    }
    return tiles;
}

interface Case { name: string; polygons: PolygonCoords[]; to: string; pixel: number }

const cases: Case[] = [
    // A field near 15°E 59.5°N in UTM 33N (10 m pixels)
    {name: "field", to: "EPSG:32633", pixel: 10, polygons: [[[[15.0, 59.5], [15.0032, 59.5001], [15.0057, 59.5005], [15.006, 59.5018], [15.0051, 59.5028], [15.0026, 59.503], [15.0007, 59.5025], [14.9998, 59.5014], [15.0002, 59.5005], [15.0, 59.5]]]]},
    // A hand-drawn rectangle: four vertices, edges of 3° and 2° (the case that needs densification)
    {name: "rectangle 3° x 2°", to: "EPSG:32633", pixel: 10, polygons: [[[[13.5, 59], [16.5, 59], [16.5, 61], [13.5, 61], [13.5, 59]]]]},
    {name: "rectangle 3° x 2°", to: "EPSG:3035", pixel: 10, polygons: [[[[13.5, 59], [16.5, 59], [16.5, 61], [13.5, 61], [13.5, 59]]]]},
    {name: "Norway", to: "EPSG:32633", pixel: 10, polygons: country("Norway")},
    {name: "Norway", to: "EPSG:3857", pixel: 10, polygons: country("Norway")},
    {name: "Norway", to: "EPSG:3035", pixel: 10, polygons: country("Norway")},
];

it("R1: cost of transforming the vertices, and densification", () => {
    say("## R1: the polygon to the model's reference, once");
    say("");
    say("| polygon | to | vertices | ms, new point per vertex (MapEvolution) | ms, reused points | µs per vertex | edges added for ¼ pixel (2.5 m) | for 0.25 m | densify ms (2.5 m) | failures |");
    say("|---|---|---|---|---|---|---|---|---|---|");
    const big = (() => { // 1M vertices: a ragged ring of radius 2° around 15°E 60°N
        const ring: number[][] = [];
        for (let i = 0; i < 1_000_000; i++) { const a = (i / 1e6) * 2 * Math.PI, r = 2 * (1 + 0.15 * Math.sin(a * 37) + 0.02 * Math.sin(a * 50021)); ring.push([15 + r * Math.cos(a) * 2, 60 + r * Math.sin(a)]); }
        return [[ring]];
    })();
    for (const c of [...cases, {name: "ragged 1M", to: "EPSG:32633", pixel: 10, polygons: big}]) {
        const to = reference(c.to);
        const vertices = c.polygons.flat(2).length;
        const fresh = transformPolygons(c.polygons, to, Infinity, false);
        const reused = transformPolygons(c.polygons, to, Infinity, true);
        const d1 = transformPolygons(c.polygons, to, c.pixel / 4, true);
        const d2 = transformPolygons(c.polygons, to, 0.25, true);
        say(`| ${c.name} | ${c.to} | ${vertices.toLocaleString("en-US")} | ${fresh.ms.toFixed(1)} | ${reused.ms.toFixed(1)} | ${(1000 * reused.ms / vertices).toFixed(2)} | ${d1.added.toLocaleString("en-US")} | ${d2.added.toLocaleString("en-US")} | ${d1.ms.toFixed(1)} | ${reused.failures} |`);
    }
}, 600_000);

it("R1 vs R2 vs R3: the same tiles three ways", () => {
    say("");
    say("## R1 / R2 / R3 on boundary tiles (256 x 256), pixels differing from R2 (exact for straight lon/lat edges)");
    say("");
    say("| polygon | to | pixel m | R1 ms (fill only) | R1 ≠ R2, undensified | R1 ≠ R2, densified ¼ px | R2 ms (65,536 transforms + test) | R3 17×17 ms | R3 ≠ R2 | R3 33×33 ≠ R2 |");
    say("|---|---|---|---|---|---|---|---|---|---|");
    for (const c of cases) {
        const to = reference(c.to);
        const toLL = createTransformation(to, crs84);
        const ll = shapeOf("ll", c.polygons);
        const B84 = buildBuckets(ll, autoK(ll));
        const raw = shapeOf("raw", transformPolygons(c.polygons, to, Infinity, true).polygons);
        const Braw = buildBuckets(raw, autoK(raw));
        const inP = createPoint(to, [0, 0]), outP = createPoint(crs84, [0, 0]);
        const toLonLat = (x: number, y: number) => { inP.move2D(x, y); toLL.transform(inP, outP); return [outP.x, outP.y]; };
        for (const px of [c.pixel * 64, c.pixel * 8, c.pixel]) {
            const dense = shapeOf("dense", transformPolygons(c.polygons, to, px / 4, true).polygons);
            const Bd = buildBuckets(dense, autoK(dense));
            const tiles = tilesIn(raw, px, px, 256);
            const acc = {r1: 0, r1raw: 0, r1d: 0, r2: 0, r3: 0, r3d: 0, r3b: 0, n: 0};
            for (const {L} of tiles) {
                const N = L.N, n = N * N;
                const a = new Uint8Array(n), araw = new Uint8Array(n), b = new Uint8Array(n), g = new Uint8Array(n), g2 = new Uint8Array(n);
                let t = performance.now(); fillRowsBuckets(Bd, L.xs, L.ys, a); acc.r1 += performance.now() - t;
                fillRowsBuckets(Braw, L.xs, L.ys, araw);
                t = performance.now();
                for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const [lon, lat] = toLonLat(L.xs[i], L.ys[j]); b[j * N + i] = pointIn(B84, lon, lat); }
                acc.r2 += performance.now() - t;
                const grid = (G: number, out: Uint8Array) => {
                    const lon = new Float64Array(G * G), lat = new Float64Array(G * G);
                    for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) {
                        const x = L.minX + (i / (G - 1)) * (L.maxX - L.minX), y = L.maxY - (j / (G - 1)) * (L.maxY - L.minY);
                        const p = toLonLat(x, y); lon[j * G + i] = p[0]; lat[j * G + i] = p[1];
                    }
                    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
                        const u = ((L.xs[i] - L.minX) / (L.maxX - L.minX)) * (G - 1), v = ((L.maxY - L.ys[j]) / (L.maxY - L.minY)) * (G - 1);
                        const i0 = Math.min(G - 2, Math.floor(u)), j0 = Math.min(G - 2, Math.floor(v)), fu = u - i0, fv = v - j0;
                        const k = j0 * G + i0;
                        const bl = (arr: Float64Array) => (arr[k] * (1 - fu) + arr[k + 1] * fu) * (1 - fv) + (arr[k + G] * (1 - fu) + arr[k + G + 1] * fu) * fv;
                        out[j * N + i] = pointIn(B84, bl(lon), bl(lat));
                    }
                };
                t = performance.now(); grid(17, g); acc.r3 += performance.now() - t;
                grid(33, g2);
                acc.r1raw += diffCount(araw, b); acc.r1d += diffCount(a, b); acc.r3d += diffCount(g, b); acc.r3b += diffCount(g2, b); acc.n++;
            }
            const m = (v: number) => (v / acc.n).toFixed(2);
            say(`| ${c.name} | ${c.to} | ${px} | ${m(acc.r1)} | ${acc.r1raw} | ${acc.r1d} | ${m(acc.r2)} | ${m(acc.r3)} | ${acc.r3d} | ${acc.r3b} |`);
        }
    }
}, 1_200_000);

it("R4: what breaks", () => {
    say("");
    say("## R4: failure cases");
    say("");
    const tries: [string, PolygonCoords[], string, boolean][] = [
        ["Russia (crosses 180°, split there by Natural Earth)", country("Russia"), "EPSG:32633", false],
        ["Russia", country("Russia"), "EPSG:3857", false],
        ["Fiji (split at 180°)", country("Fiji"), "EPSG:3857", false],
        ["a ring 179°E → 181°E (not split, as some tools write it)", [[[[179, -17], [181, -17], [181, -16], [179, -16], [179, -17]]]], "EPSG:3857", false],
        ["the same ring, normalizeWrapAround", [[[[179, -17], [181, -17], [181, -16], [179, -16], [179, -17]]]], "EPSG:3857", true],
        ["a ring around the North Pole (80°N)", [[[[0, 80], [90, 80], [180, 80], [-90, 80], [0, 80]]]], "EPSG:3857", false],
        ["a ring reaching 90°N", [[[[0, 80], [10, 80], [10, 90], [0, 90], [0, 80]]]], "EPSG:3857", false],
        ["Antarctica", country("Antarctica"), "EPSG:3031", false],
        ["Antarctica", country("Antarctica"), "EPSG:3857", false],
    ];
    say("| polygon | to | vertices | failed vertices | result's box (km) | note |");
    say("|---|---|---|---|---|---|");
    for (const [name, polygons, id, wrap] of tries) {
        const to = reference(id);
        const r = transformPolygons(polygons, to, Infinity, true, wrap);
        const xs = r.polygons.flat(2).filter((_, i) => i % 2 === 0), all = r.polygons.flat(1).flat(1) as unknown as number[][];
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, nonFinite = 0;
        for (const p of all) { if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) { nonFinite++; continue; } minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
        void xs;
        const box = `${((maxX - minX) / 1000).toFixed(0)} x ${((maxY - minY) / 1000).toFixed(0)}`;
        say(`| ${name} | ${id}${wrap ? " (wrap)" : ""} | ${polygons.flat(2).length} | ${r.failures} | ${box} | ${nonFinite ? nonFinite + " non-finite" : ""} |`);
    }
}, 600_000);

/** Sutherland–Hodgman of a lon/lat ring against a lon/lat box (straight lon/lat edges: exact for RFC 7946). */
function clipRingLL(ring: number[][], [w, s, e, n]: number[]): number[][] {
    let pts = ring.slice(0, ring.length - (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? 1 : 0));
    const planes: [number, number, boolean][] = [[0, w, true], [0, e, false], [1, s, true], [1, n, false]];
    for (const [axis, v, above] of planes) {
        const res: number[][] = [];
        for (let i = 0; i < pts.length; i++) {
            const p = pts[(i + pts.length - 1) % pts.length], c = pts[i];
            const pin = above ? p[axis] >= v : p[axis] <= v, cin = above ? c[axis] >= v : c[axis] <= v;
            const cut = () => { const t = (v - p[axis]) / (c[axis] - p[axis]); return [p[0] + t * (c[0] - p[0]), p[1] + t * (c[1] - p[1])]; };
            if (cin) { if (!pin) res.push(cut()); res.push(c); } else if (pin) res.push(cut());
        }
        pts = res;
        if (!pts.length) break;
    }
    return pts.length >= 3 ? [...pts, pts[0]] : [];
}

it("R5: clip to the image's footprint in CRS84 first, then transform", () => {
    say("");
    say("## R5: clip the lon/lat polygon to the image's footprint (its bounds in CRS84, 1% margin), then transform");
    say("");
    say("| polygon | image | to | vertices | after the clip | clip ms | transform ms | failed vertices |");
    say("|---|---|---|---|---|---|---|---|");
    // A Sentinel-2 tile of 109.8 km near 15°E 60°N, in UTM 33N; a Mercator image over Norway
    const images: [string, string, number[]][] = [
        ["a Sentinel-2-sized tile in Sweden (15°E 60°N)", "EPSG:32633", [500000, 6600000, 609800, 6709800]],
        ["a Sentinel-2-sized tile over the Oslo fjord", "EPSG:32633", [240000, 6560000, 349800, 6669800]],
        ["Mercator image over Norway", "EPSG:3857", [500000, 8000000, 3500000, 11500000]],
    ];
    for (const [polyName, polygons] of [["Russia", country("Russia")], ["Norway", country("Norway")]] as const) {
        for (const [imageName, id, [minX, minY, maxX, maxY]] of images) {
            const to = reference(id);
            const back = createTransformation(to, crs84);
            const b = back.transformBounds(createBoundsOf(to, minX, minY, maxX - minX, maxY - minY));
            const m = 0.01 * Math.max(b.width, b.height);
            const box = [b.x - m, b.y - m, b.x + b.width + m, b.y + b.height + m];
            const t0 = performance.now();
            const clipped = polygons.map((p) => p.map((r) => clipRingLL(r, box)).filter((r) => r.length)).filter((p) => p.length && p[0].length);
            const clipMs = performance.now() - t0;
            const r = transformPolygons(clipped, to, Infinity, true);
            say(`| ${polyName} | ${imageName} | ${id} | ${polygons.flat(2).length.toLocaleString("en-US")} | ${clipped.flat(2).length.toLocaleString("en-US")} | ${clipMs.toFixed(1)} | ${r.ms.toFixed(1)} | ${r.failures} |`);
        }
    }
}, 600_000);

function createBoundsOf(r: CoordinateReference, x: number, y: number, w: number, h: number) { return createBounds(r, [x, w, y, h]); }

afterAll(() => writeFileSync(new URL("./results/reproject.md", import.meta.url), `# Round 1, reprojection (Node ${process.version})\n\n${report.join("\n")}\n`));
