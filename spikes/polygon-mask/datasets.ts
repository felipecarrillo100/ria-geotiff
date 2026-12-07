// Polygon-mask spikes: the shapes and the tiles they are tested on (S0).
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {latticeOf, rng, shapeOf, type Lattice, type PolygonCoords, type Shape} from "./geom.js";

export interface TileCase { kind: "edge" | "random" | "special"; level: number; L: Lattice }
export interface Dataset {
    shape: Shape;
    /** Size of the file's pixel, in the shape's units (Natural Earth: degrees). Levels go 4 deeper than it. */
    finest: number;
    tiles: (N: number) => TileCase[];
}

const DATA = fileURLToPath(new URL("./data/", import.meta.url));

/** A ragged star-shaped ring (simple), V vertices. */
function ragged(V: number, r = 100): PolygonCoords {
    const ring: number[][] = [];
    for (let i = 0; i < V; i++) {
        const a = (i / V) * 2 * Math.PI;
        const rr = r * (1 + 0.15 * Math.sin(a * 37) + 0.05 * Math.sin(a * 997) + 0.02 * Math.sin(a * 50021));
        ring.push([rr * Math.cos(a), rr * Math.sin(a)]);
    }
    return [ring];
}

let countries: any;
export function country(name: string): PolygonCoords[] {
    countries ??= JSON.parse(readFileSync(DATA + "ne_10m_admin_0_countries.geojson", "utf8"));
    const f = countries.features.find((f: any) => f.properties.ADMIN === name);
    if (!f) throw new Error(`no country ${name}`);
    return f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
}

/**
 * The tiles of a shape: per level, from a tile larger than the shape (or than a 256-pixel tile at the finest
 * pixel) down to pixels 16 times finer than the file's: `edges` tiles holding a random vertex (the boundary
 * crosses them), `randoms` tiles at random places over the shape's box.
 */
function tilesOf(shape: Shape, finest: number, N: number, edges: number, randoms: number, seed = 1): TileCase[] {
    const [minX, minY, maxX, maxY] = shape.bbox;
    const extent = Math.max(maxX - minX, maxY - minY);
    let size = 2 ** Math.ceil(Math.log2(Math.max(extent * 1.01, finest * N)));
    const smallest = (finest / 16) * N;
    const out: TileCase[] = [];
    const r = rng(seed);
    const verts: [number, number][] = [];
    for (const ring of shape.rings) for (let k = 0; k < ring.length; k += 2) verts.push([ring[k], ring[k + 1]]);
    for (let level = 0; size >= smallest * 0.999; level++, size /= 2) {
        const at = (x: number, y: number) => latticeOf(Math.floor(x / size) * size, Math.floor(y / size) * size, size, N);
        for (let e = 0; e < edges; e++) { const [x, y] = verts[Math.floor(r() * verts.length)]; out.push({kind: "edge", level, L: at(x, y)}); }
        for (let e = 0; e < randoms; e++) out.push({kind: "random", level, L: at(minX + r() * (maxX - minX), minY + r() * (maxY - minY))});
    }
    return out;
}

function dataset(shape: Shape, finest: number, edges = 2, randoms = 2, special: (N: number) => TileCase[] = () => []): Dataset {
    return {shape, finest, tiles: (N) => [...tilesOf(shape, finest, N, edges, randoms), ...special(N)]};
}

export function datasets(which: "all" | "quick" = "all"): Dataset[] {
    const list: Dataset[] = [];
    // Synthetic: radius 100 units (think km), file pixel 0.01 (10 m)
    for (const V of [8, 1000, 10_000, 100_000, 1_000_000]) {
        if (which === "quick" && V > 10_000) continue;
        list.push(dataset(shapeOf(`ragged-${V >= 1000 ? V / 1000 + "k" : V}`, [ragged(V)]), 0.01, V >= 100_000 ? 1 : 2, V >= 100_000 ? 1 : 2));
    }
    // A field parcel in UTM metres, 10 m pixels
    list.push(dataset(shapeOf("field", [[[[500000, 6600000], [500180, 6600010], [500320, 6600060], [500340, 6600200], [500290, 6600310],
        [500150, 6600330], [500040, 6600280], [499990, 6600160], [500010, 6600060], [500000, 6600000]]]]), 10));
    // A square with a square hole
    list.push(dataset(shapeOf("square-hole", [[[[0, 0], [100, 0], [100, 100], [0, 100]], [[30, 30], [70, 30], [70, 70], [30, 70]]]]), 0.01));
    // Natural Earth 1:10m, degrees, file pixel 1e-4 degree (about 10 m)
    for (const name of ["South Africa", "Fiji", "Norway", "Russia", ...(which === "all" ? ["Indonesia", "Chile"] : [])]) {
        if (which === "quick" && name !== "South Africa") continue;
        list.push(dataset(shapeOf(name.toLowerCase().replace(" ", "-"), country(name)), 1e-4));
    }
    // Adversarial
    list.push(dataset(shapeOf("sliver", [[[[0, 0], [100, 0.003], [100, -0.003]]]]), 0.01));                 // thinner than a pixel
    list.push(dataset(shapeOf("bowtie", [[[[0, 0], [10, 10], [20, 0], [20, 20], [10, 10], [0, 20]]]]), 0.01)); // touches itself
    list.push(dataset(shapeOf("tiny", [[[[5, 5], [5.004, 5], [5.004, 5.004], [5, 5.004]]]]), 0.01));         // smaller than a pixel
    list.push(dataset(shapeOf("dup-collinear", [[[[0, 0], [0, 0], [5, 0], [10, 0], [10, 0], [10, 5], [10, 10], [5, 10], [0, 10], [0, 5]]]]), 0.01));
    // Edges exactly through pixel centres of one tile (the degenerate case of the rule)
    {
        const L = latticeOf(0, 0, 2.56, 256);
        const a = L.xs[50], b = L.xs[150], c = L.ys[200], d = L.ys[60];
        const tilted = [[L.xs[10], L.ys[10]], [L.xs[240], L.ys[30]], [L.xs[200], L.ys[250]], [L.xs[20], L.ys[200]]];
        const special = (N: number): TileCase[] => (N === 256 ? [{kind: "special", level: -1, L}] : []);
        list.push(dataset(shapeOf("on-centres-square", [[[[a, c], [b, c], [b, d], [a, d]]]]), 0.01, 1, 1, special));
        list.push(dataset(shapeOf("on-centres-tilted", [[tilted]]), 0.01, 1, 1, special));
        // Two parts that overlap (invalid as a MultiPolygon, found in real data): even-odd cuts a hole, union does not
        list.push(dataset(shapeOf("overlap", [[[[a, c], [b, c], [b, d], [a, d]]], [tilted]]), 0.01, 1, 1, special));
    }
    return list;
}
