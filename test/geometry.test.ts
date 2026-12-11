// Polygon mask rules, the parts: validation of the GeoJSON, the preparation (clip, transform, densify, index, slices)
// and the flags, against an independent per-pixel truth. The model's use of them is in polygon-mask.test.ts.
import {afterEach, describe, expect, it, vi} from "vitest";
import {addReference, getReference, parseWellKnownText} from "@luciad/ria/reference/ReferenceProvider.js";
import {createPoint} from "@luciad/ria/shape/ShapeFactory.js";
import {createTransformation} from "@luciad/ria/transformation/TransformationFactory.js";
import {hideByArea} from "../src/geometry/flags.js";
import {referenceIdOfArea, ringsOfArea, type GeoJsonArea} from "../src/geometry/geojson.js";
import {prepareArea, type PreparedArea} from "../src/geometry/prepare.js";
import {StyleError} from "../src/index.js";

const UTM33 = `PROJCS["WGS 84 / UTM zone 33N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],
PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],
PARAMETER["central_meridian",15],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],
UNIT["metre",1],AUTHORITY["EPSG","32633"]]`;
try { getReference("EPSG:32633"); } catch { addReference(parseWellKnownText(UTM33), "EPSG:32633"); }
const crs84 = getReference("CRS:84");

/** A seeded random generator (mulberry32). */
function rng(seed: number): () => number {
    let t = seed >>> 0;
    return () => {
        t = (t + 0x6D2B79F5) >>> 0;
        let r = Math.imul(t ^ (t >>> 15), 1 | t);
        r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
        return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
}

/** The truth, one point at a time: inside when inside any polygon, rings of a polygon by even-odd. */
function insideTruth(polygons: number[][][][], x: number, y: number): boolean {
    return polygons.some((rings) => {
        let odd = false;
        for (const ring of rings) {
            const n = ring.length - (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? 1 : 0);
            for (let i = 0; i < n; i++) {
                const [ax, ay] = ring[i], [bx, by] = ring[(i + 1) % n];
                if ((ay > y) !== (by > y) && x < ax + (y - ay) * (bx - ax) / (by - ay)) odd = !odd;
            }
        }
        return odd;
    });
}

/** Pixel centres of an N x N tile from (x0, y0) of `size`: xs ascending, ys north first. */
function lattice(x0: number, y0: number, size: number, N: number) {
    const s = size / N;
    return {xs: Float64Array.from({length: N}, (_, i) => x0 + (i + 0.5) * s), ys: Float64Array.from({length: N}, (_, j) => y0 + size - (j + 0.5) * s)};
}

/** Prepared without a transformation (CRS84 to CRS84) over an extent that clips nothing. */
async function prepared(area: GeoJsonArea, budget?: number): Promise<PreparedArea> {
    const rings = await ringsOfArea(area, "mask[0].geometry");
    return prepareArea(rings, crs84, crs84, [-180, -90, 180, 90], 1e-9, "mask[0].geometry", budget);
}

const star = (r: () => number, cx: number, cy: number, R: number, n: number, ccw = true): number[][] => {
    const ring: number[][] = [];
    for (let i = 0; i < n; i++) { const a = ((ccw ? i : n - i) / n) * 2 * Math.PI, rr = R * (0.45 + 0.55 * r()); ring.push([cx + rr * Math.cos(a), cy + rr * Math.sin(a)]); }
    return [...ring, ring[0]];
};

const GENERATORS: Record<string, (r: () => number) => number[][][][]> = {
    "holes wound either way": (r) => {
        const rings = [star(r, 0, 0, 50, 3 + Math.floor(r() * 120))];
        for (let h = 0; h < Math.floor(r() * 4); h++) rings.push(star(r, 10 * r() - 5, 10 * r() - 5, 5 + 8 * r(), 3 + Math.floor(r() * 20), r() < 0.5));
        return [rings];
    },
    "islands (multipolygon)": (r) => Array.from({length: 2 + Math.floor(r() * 8)}, (_, p) => {
        const rings = [star(r, (p % 4) * 30 - 45, Math.floor(p / 4) * 30 - 15, 13, 3 + Math.floor(r() * 40))];
        if (r() < 0.4) rings.push(star(r, (p % 4) * 30 - 45, Math.floor(p / 4) * 30 - 15, 3, 3 + Math.floor(r() * 8), r() < 0.5));
        return rings;
    }),
    "a ring crossing itself": (r) => {
        const ring = Array.from({length: 4 + Math.floor(r() * 30)}, () => [100 * r() - 50, 100 * r() - 50]);
        return [[[...ring, ring[0]]]];
    },
    "overlapping parts": (r) => Array.from({length: 2 + Math.floor(r() * 4)}, () => [star(r, 20 * r(), 20 * r(), 25, 3 + Math.floor(r() * 30))]),
    "vertices on pixel centres": (r) => {
        const L = lattice(-32, -32, 64, 64);
        const at = () => [L.xs[Math.floor(r() * 64)], L.ys[Math.floor(r() * 64)]];
        const ring: number[][] = [];
        let [x, y] = at();
        for (let i = 0; i < 4 + Math.floor(r() * 20); i++) {
            ring.push([x, y]);
            if (r() < 0.15) ring.push([x, y]);
            const p = at();
            if (r() < 0.6) { if (r() < 0.5) x = p[0]; else y = p[1]; } else [x, y] = p;
        }
        return [[[...ring, ring[0]]]];
    },
};

describe("the flags of a polygon rule", () => {
    for (const [name, make] of Object.entries(GENERATORS)) {
        it(`hide exactly the pixels outside the polygon, and inside with invert: ${name}`, async () => {
            const r = rng(name.length * 7919);
            let tiles = 0;
            for (let k = 0; k < 60; k++) {
                const polygons = make(r);
                let area: PreparedArea;
                try {
                    area = await prepared({type: "MultiPolygon", coordinates: polygons});
                } catch (e) {
                    if (e instanceof StyleError && e.code === "geojson.invalid") continue;   // fewer than 3 distinct positions
                    throw e;
                }
                for (const N of [16, 64]) {
                    const size = 120 * 2 ** (-4 * r()), x0 = -60 + r() * (120 - size), y0 = -60 + r() * (120 - size);
                    const {xs, ys} = name === "vertices on pixel centres" && N === 64 ? lattice(-32, -32, 64, 64) : lattice(x0, y0, size, N);
                    const hidden = new Uint8Array(xs.length * ys.length), inverted = new Uint8Array(xs.length * ys.length);
                    hideByArea(area, xs, ys, hidden, false);
                    hideByArea(area, xs, ys, inverted, true);
                    // One expect per tile (not per pixel, which is slow): the first wrong pixel, if any.
                    let wrong: string | null = null;
                    for (let j = 0; j < ys.length && !wrong; j++) for (let i = 0; i < xs.length && !wrong; i++) {
                        const inside = insideTruth(polygons, xs[i], ys[j]);
                        if (hidden[j * xs.length + i] !== (inside ? 0 : 1) || inverted[j * xs.length + i] !== (inside ? 1 : 0)) {
                            wrong = `${name} #${k} (${xs[i]}, ${ys[j]}): inside ${inside}, hidden ${hidden[j * xs.length + i]}, inverted ${inverted[j * xs.length + i]}`;
                        }
                    }
                    expect(wrong).toBeNull();
                    tiles++;
                }
            }
            expect(tiles).toBeGreaterThan(80);
        });
    }

    it("add up over several rules and leave what is already hidden", async () => {
        const a = await prepared({type: "Polygon", coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10]]]});
        const b = await prepared({type: "Polygon", coordinates: [[[2, 2], [4, 2], [4, 4], [2, 4]]]});
        const {xs, ys} = lattice(-5, -5, 20, 20);
        const hidden = new Uint8Array(400);
        hideByArea(a, xs, ys, hidden, false);   // outside the square
        hideByArea(b, xs, ys, hidden, true);    // inside the small square
        for (let j = 0; j < 20; j++) for (let i = 0; i < 20; i++) {
            const x = xs[i], y = ys[j];
            const visible = x >= 0 && x < 10 && y > 0 && y <= 10 && !(x >= 2 && x < 4 && y > 2 && y <= 4);
            expect(hidden[j * 20 + i]).toBe(visible ? 0 : 1);
        }
    });

    it("hide a whole tile outside the polygon's box without testing its pixels, and none with invert", async () => {
        const a = await prepared({type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1]]]});
        const {xs, ys} = lattice(50, 50, 10, 32);
        const hidden = new Uint8Array(1024), inverted = new Uint8Array(1024);
        hideByArea(a, xs, ys, hidden, false);
        hideByArea(a, xs, ys, inverted, true);
        expect(hidden.every((h) => h === 1)).toBe(true);
        expect(inverted.every((h) => h === 0)).toBe(true);
    });

    it("keep exact with a small index (the memory bound)", async () => {
        const r = rng(5);
        const polygons = [[star(r, 0, 0, 50, 5000)]];
        const big = await prepared({type: "MultiPolygon", coordinates: polygons});
        const small = await prepared({type: "MultiPolygon", coordinates: polygons}, 40_000);
        expect(small.K).toBeLessThan(big.K);
        const {xs, ys} = lattice(-60, -60, 120, 64);
        const a = new Uint8Array(4096), b = new Uint8Array(4096);
        hideByArea(big, xs, ys, a, false);
        hideByArea(small, xs, ys, b, false);
        expect(Array.from(b)).toEqual(Array.from(a));
        expect(small.idx.byteLength).toBeLessThanOrEqual(40_000);
    });
});

describe("the GeoJSON of a polygon rule", () => {
    const code = async (area: unknown) => {
        try { await ringsOfArea(area, "mask[0].geometry"); return null; } catch (e) { return e instanceof StyleError ? {code: e.code, path: e.path} : e; }
    };

    it("takes Polygon, MultiPolygon, Feature (also without geometry) and FeatureCollection", async () => {
        const square = [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]];
        expect((await ringsOfArea({type: "Polygon", coordinates: square}, "")).polygons).toHaveLength(1);
        expect((await ringsOfArea({type: "MultiPolygon", coordinates: [square, square]}, "")).polygons).toHaveLength(2);
        expect((await ringsOfArea({type: "Feature", geometry: {type: "Polygon", coordinates: square}, properties: null}, "")).polygons).toHaveLength(1);
        expect((await ringsOfArea({type: "Feature", geometry: null, properties: {}}, "")).polygons).toHaveLength(0);
        const fc = {type: "FeatureCollection", features: [{type: "Feature", geometry: {type: "Polygon", coordinates: square}}, {type: "Feature", geometry: {type: "MultiPolygon", coordinates: [square]}}]};
        expect((await ringsOfArea(fc, "")).polygons).toHaveLength(2);
        // The closing position is dropped, an unclosed ring taken as it is: the same ring
        const open = await ringsOfArea({type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1]]]}, "");
        const closed = await ringsOfArea({type: "Polygon", coordinates: square}, "");
        expect(Array.from(open.polygons[0][0])).toEqual(Array.from(closed.polygons[0][0]));
        expect(open.hash).toBe(closed.hash);
    });

    it("refuses what is not an area, with geojson.invalid at the path", async () => {
        expect(await code(null)).toEqual({code: "geojson.invalid", path: "mask[0].geometry"});
        expect(await code({type: "LineString", coordinates: [[0, 0], [1, 1]]})).toEqual({code: "geojson.invalid", path: "mask[0].geometry.type"});
        expect(await code({type: "Polygon", coordinates: [[[0, 0], [1, "a"], [1, 1]]]})).toEqual({code: "geojson.invalid", path: "mask[0].geometry.coordinates[0][1]"});
        expect(await code({type: "Polygon", coordinates: [[[0, 0], [1, 1], [0, 0], [1, 1]]]})).toEqual({code: "geojson.invalid", path: "mask[0].geometry.coordinates[0]"});
        expect(await code({type: "MultiPolygon", coordinates: [[[[0, 0], [1, 0], [1, 1]]], []]})).toEqual({code: "geojson.invalid", path: "mask[0].geometry.coordinates[1]"});
        expect(await code({type: "FeatureCollection", features: [{type: "Feature", geometry: {type: "Point", coordinates: [0, 0]}}]}))
            .toEqual({code: "geojson.invalid", path: "mask[0].geometry.features[0].geometry.type"});
    });

    it("refuses a ring not split at the antimeridian, with geojson.antimeridian", async () => {
        expect(await code({type: "Polygon", coordinates: [[[179, -17], [181, -17], [181, -16], [179, -16], [179, -17]]]}))
            .toEqual({code: "geojson.antimeridian", path: "mask[0].geometry.coordinates[0][1]"});
        expect(await code({type: "Polygon", coordinates: [[[179, -17], [-179, -17], [-179, -16], [179, -16], [179, -17]]]}))
            .toEqual({code: "geojson.antimeridian", path: "mask[0].geometry.coordinates[0][1]"});
        // Split at 180°, as RFC 7946 asks: taken
        expect(await code({type: "MultiPolygon", coordinates: [[[[179, -17], [180, -17], [180, -16], [179, -16]]], [[[-180, -17], [-179, -17], [-179, -16], [-180, -16]]]]})).toBeNull();
        // Not a longitude in a projected reference: no such rule
        expect(await code({type: "Polygon", coordinates: [[[0, 0], [500000, 0], [500000, 1000]]], crs: {type: "name", properties: {name: "EPSG:32633"}}})).toBeNull();
    });

    it("reads the reference of a legacy crs member, CRS84 without one", () => {
        const crs = (name: string) => ({type: "Polygon", coordinates: [], crs: {type: "name", properties: {name}}});
        expect(referenceIdOfArea({type: "Polygon", coordinates: []})).toBe("CRS:84");
        expect(referenceIdOfArea(crs("urn:ogc:def:crs:EPSG::32633"))).toBe("EPSG:32633");
        expect(referenceIdOfArea(crs("EPSG:25832"))).toBe("EPSG:25832");
        expect(referenceIdOfArea(crs("urn:ogc:def:crs:OGC:1.3:CRS84"))).toBe("CRS:84");
    });
});

describe("the preparation of a polygon rule", () => {
    afterEach(() => vi.restoreAllMocks());
    const utm = getReference("EPSG:32633");

    it("clips to the image: around it, the image's box; outside it, nothing", async () => {
        const extent: [number, number, number, number] = [500000, 4990000, 510000, 5000000];
        const toLL = createTransformation(utm, crs84);
        const ll = (x: number, y: number) => { const p = toLL.transform(createPoint(utm, [x, y])); return [p.x, p.y]; };
        const around = await ringsOfArea({type: "Polygon", coordinates: [[ll(400000, 4900000), ll(600000, 4900000), ll(600000, 5100000), ll(400000, 5100000)]]}, "g");
        const a = await prepareArea(around, crs84, utm, extent, 2.5, "g");
        expect(a.kept).toBe(4);   // the image's box, 1% wider
        const away = await ringsOfArea({type: "Polygon", coordinates: [[ll(700000, 4990000), ll(710000, 4990000), ll(710000, 5000000)]]}, "g");
        const b = await prepareArea(away, crs84, utm, extent, 2.5, "g");
        expect(b.E).toBe(0);
        const hidden = new Uint8Array(4), {xs, ys} = lattice(500000, 4990000, 10000, 2);
        hideByArea(b, xs, ys, hidden, false);
        expect(Array.from(hidden)).toEqual([1, 1, 1, 1]);
    });

    it("densifies long edges: the transformed edge stays within a quarter pixel", async () => {
        const rect = [[13.5, 59], [16.5, 59], [16.5, 61], [13.5, 61], [13.5, 59]];
        const rings = await ringsOfArea({type: "Polygon", coordinates: [rect]}, "g");
        const area = await prepareArea(rings, crs84, utm, [-1e7, -1e7, 1e7, 1e7], 2.5, "g");
        expect(area.added).toBeGreaterThan(40);
        const toUtm = createTransformation(crs84, utm);
        // Points along each lon/lat edge (straight in lon/lat, RFC 7946), transformed: their distance to the
        // prepared boundary is at most the tolerance.
        const segDist = (px: number, py: number) => {
            let best = Infinity;
            for (let e = 0; e < area.E; e++) {
                const ax = area.ax[e], ay = area.ay[e], dx = area.bx[e] - ax, dy = area.by[e] - ay;
                const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
                best = Math.min(best, Math.hypot(px - ax - t * dx, py - ay - t * dy));
            }
            return best;
        };
        let worst = 0;
        for (let k = 0; k < 4; k++) {
            const [a, b] = [rect[k], rect[k + 1]];
            if (a[1] === b[1]) continue;   // a horizontal edge in lon/lat stays out of the index: tested by the others
            for (let s = 1; s < 50; s++) {
                const p = toUtm.transform(createPoint(crs84, [a[0] + (b[0] - a[0]) * s / 50, a[1] + (b[1] - a[1]) * s / 50]));
                worst = Math.max(worst, segDist(p.x, p.y));
            }
        }
        expect(worst).toBeLessThanOrEqual(2.5 + 1e-6);
    });

    it("refuses a vertex the transformation cannot take, with geojson.position-not-transformable", async () => {
        // Far from UTM 33N's zone: LuciadRIA refuses these positions (no clip: an extent the reference cannot hold)
        const rings = await ringsOfArea({type: "Polygon", coordinates: [[[100, 10], [170, 10], [170, 40], [100, 40]]]}, "mask[2].geometry");
        const e = await prepareArea(rings, crs84, utm, [-1e9, -1e9, 1e9, 1e9], 2.5, "mask[2].geometry").catch((x) => x);
        expect(e).toBeInstanceOf(StyleError);
        expect(e.code).toBe("geojson.position-not-transformable");
        expect(e.path).toBe("mask[2].geometry.coordinates[0]");
    });

    it("prepares a large polygon in slices, and warns above 200,000 vertices", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const ring: number[][] = [];
        for (let i = 0; i < 300_000; i++) { const a = (i / 3e5) * 2 * Math.PI, r = 1 + 0.1 * Math.sin(a * 997); ring.push([r * Math.cos(a), r * Math.sin(a)]); }
        let ticks = 0, longest = 0, last = performance.now();
        const timer = setInterval(() => { const t = performance.now(); longest = Math.max(longest, t - last); last = t; ticks++; }, 0);
        try {
            await prepared({type: "Polygon", coordinates: [ring]});
        } finally {
            clearInterval(timer);
        }
        expect(ticks).toBeGreaterThan(5);           // the event loop ran while it was prepared
        expect(longest).toBeLessThan(250);          // no long freeze (generous for slow CI machines)
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0][0])).toMatch(/300,000 vertices/);
    });
});

// The API review of 1.3.0 (before release): world and polar areas, latitude, one crs, stopping between slices.
describe("ringsOfArea: the review's fixes", () => {
    const code = async (area: unknown) => {
        try { await ringsOfArea(area, "mask[0].geometry"); return null; } catch (e) { return e instanceof StyleError ? {code: e.code, path: e.path} : e; }
    };
    const square = [[10, 45], [11, 45], [11, 46], [10, 46], [10, 45]];

    it("takes a world polygon and polar caps: edges along ±180° are not jumps", async () => {
        expect(await code({type: "Polygon", coordinates: [[[-180, -90], [180, -90], [180, 90], [-180, 90], [-180, -90]]]})).toBeNull();
        expect(await code({type: "Polygon", coordinates: [[[-180, 60], [180, 60], [180, 90], [-180, 90], [-180, 60]]]})).toBeNull();
        expect(await code({type: "Polygon", coordinates: [[[-180, -90], [180, -90], [180, -60], [-180, -60], [-180, -90]]]})).toBeNull();
        // Across the antimeridian unsplit: still refused
        expect(await code({type: "Polygon", coordinates: [[[179, 10], [-179, 10], [-179, 11], [179, 11], [179, 10]]]}))
            .toEqual({code: "geojson.antimeridian", path: "mask[0].geometry.coordinates[0][1]"});
        expect(await code({type: "Polygon", coordinates: [[[180, 10], [-179, 10], [-179, 11], [180, 11], [180, 10]]]}))
            .toEqual({code: "geojson.antimeridian", path: "mask[0].geometry.coordinates[0][1]"});
    });

    it("refuses a latitude beyond ±90° (longitude and latitude swapped)", async () => {
        expect(await code({type: "Polygon", coordinates: [[[45, 10], [95, 10], [95, 11], [45, 11], [45, 10]].map(([a, b]) => [b, a])]}))
            .toEqual({code: "geojson.invalid", path: "mask[0].geometry.coordinates[0][1]"});
        // In metres (a crs), not checked: not degrees
        expect(await code({type: "Polygon", coordinates: [[[500000, 5e6], [500100, 5e6], [500100, 5000100], [500000, 5e6]]],
            crs: {type: "name", properties: {name: "EPSG:32633"}}})).toBeNull();
    });

    it("takes one crs, on the outer object: an inner one may only repeat it", async () => {
        const utm = {type: "name", properties: {name: "EPSG:32633"}};
        const ring = [[500000, 5e6], [500100, 5e6], [500100, 5000100], [500000, 5e6]];
        expect((await ringsOfArea({type: "Feature", crs: utm, geometry: {type: "Polygon", coordinates: [ring], crs: {type: "name", properties: {name: "urn:ogc:def:crs:EPSG::32633"}}}}, "g")).referenceId)
            .toBe("EPSG:32633");
        expect(await code({type: "Feature", properties: {}, geometry: {type: "Polygon", coordinates: [ring], crs: utm}}))
            .toEqual({code: "geojson.crs-conflict", path: "mask[0].geometry.geometry.crs"});
        expect(await code({type: "FeatureCollection", features: [{type: "Feature", geometry: {type: "Polygon", coordinates: [square]}},
            {type: "Feature", crs: utm, geometry: {type: "Polygon", coordinates: [ring]}}]}))
            .toEqual({code: "geojson.crs-conflict", path: "mask[0].geometry.features[1].crs"});
        expect((await ringsOfArea({type: "Polygon", coordinates: [ring], crs: utm}, "g")).referencePath).toBe(".crs");
        expect((await ringsOfArea({type: "Polygon", coordinates: [square]}, "g")).referencePath).toBe("");
    });

    it("stops between slices when asked", async () => {
        const ring = Array.from({length: 100_000}, (_, i) => [10 + Math.cos(i / 1e5 * 2 * Math.PI), 45 + Math.sin(i / 1e5 * 2 * Math.PI)]);
        let calls = 0;
        const stop = new Error("stop");
        await expect(ringsOfArea({type: "Polygon", coordinates: [ring]}, "g", () => { if (++calls === 1) throw stop; })).rejects.toBe(stop);
        expect(calls).toBe(1);
    });
});
