// Polygon mask rules in the model: what is hidden, combined with other rules, statistics, the RGB fast path, the
// tiles not read, restyling, reuse of a prepared polygon, errors, and that nothing of it shows elsewhere.
import {afterEach, describe, expect, it, vi} from "vitest";
import {GeoTIFFImage} from "geotiff";
import {addReference, getReference, parseWellKnownText} from "@luciad/ria/reference/ReferenceProvider.js";
import {createPoint} from "@luciad/ria/shape/ShapeFactory.js";
import {createTransformation} from "@luciad/ria/transformation/TransformationFactory.js";
import {GeoTiffTileSetModel, StyleError, toManifest, validateManifest, type BandStyle, type GeoJsonPolygon} from "../src/index.js";
import {compileStyle} from "../src/toolkit.js";
import {openFixture, startRangeServer, tileData} from "./helpers.js";

const UTM33 = `PROJCS["WGS 84 / UTM zone 33N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],
PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],
PARAMETER["central_meridian",15],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],
UNIT["metre",1],AUTHORITY["EPSG","32633"]]`;
try { getReference("EPSG:32633"); } catch { addReference(parseWellKnownText(UTM33), "EPSG:32633"); }
// ETRS89 / UTM 33N: not built into LuciadRIA, given by the application through resolveReference
const ETRS_UTM33 = UTM33.replace("WGS 84 / UTM zone 33N", "ETRS89 / UTM zone 33N").replace('AUTHORITY["EPSG","32633"]', 'AUTHORITY["EPSG","25833"]');

const crs84 = getReference("CRS:84");
afterEach(() => vi.restoreAllMocks());

/** A GeoJSON polygon in CRS84 from corners in a model reference. */
function polygonFrom(id: string, corners: [number, number][]): GeoJsonPolygon {
    const from = getReference(id), t = createTransformation(from, crs84);
    const ring = corners.map(([x, y]) => { const p = t.transform(createPoint(from, [x, y])); return [p.x, p.y]; });
    return {type: "Polygon", coordinates: [[...ring, ring[0]]]};
}

/** s2-red-10m.tif: 128 x 128 pixels of 10 m from (500000, 5000000) in UTM 33N; red = 0.001 * column (reflectance). */
const S2 = {x0: 500000, y0: 5000000, px: 10};
/** Columns and rows 30..69 of the fixture: edges on pixel boundaries. */
const FIELD = polygonFrom("EPSG:32633", [[500300, 4999300], [500700, 4999300], [500700, 4999700], [500300, 4999700]]);
const inField = (x: number, y: number) => x > 500300 && x < 500700 && y > 4999300 && y < 4999700;

const pseudo = (extra: Partial<BandStyle> = {}): BandStyle => ({render: {type: "pseudocolor", band: "red", stretch: [0, 0.13], colorMap: "viridis"}, ...extra});

async function s2(style: BandStyle, runtime = {}) {
    return GeoTiffTileSetModel.create({file: await openFixture("s2-red-10m.tif"), bands: ["red"], tileSize: 64, style}, {pool: null, ...runtime});
}

/** Every pixel of every tile of the deepest level: its centre and whether it is drawn. */
async function pixels(model: GeoTiffTileSetModel, level = model.levelCount - 1) {
    const out: { x: number; y: number; drawn: boolean }[] = [];
    const n = 64;
    for (let ty = 0; ty < model.getTileRowCount(level)!; ty++) for (let tx = 0; tx < model.getTileColumnCount(level)!; tx++) {
        const b = model.getTileBounds({level, x: tx, y: ty});
        const rgba = new Uint8Array((await tileData(model, {level, x: tx, y: ty})).data as ArrayBuffer);
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
            out.push({x: b.x + (i + 0.5) * b.width / n, y: b.y + b.height - (j + 0.5) * b.height / n, drawn: rgba[4 * (j * n + i) + 3] !== 0});
        }
    }
    return out;
}

/** What the model draws without polygon rules: the reference (the fixture has a 4 x 4 corner of no data). */
let plainPixels: { x: number; y: number; drawn: boolean }[] | null = null;
async function plain() {
    plainPixels ??= await pixels(await s2(pseudo()));
    return plainPixels;
}
const drawnCount = (all: { drawn: boolean }[]) => all.filter((p) => p.drawn).length;

describe("a polygon mask rule", () => {
    it("hides the pixels outside the polygon", async () => {
        const all = await pixels(await s2(pseudo({mask: [{geometry: FIELD}]}))), ref = await plain();
        expect(drawnCount(all)).toBe(40 * 40);
        all.forEach((p, i) => expect(p.drawn, `(${p.x}, ${p.y})`).toBe(ref[i].drawn && inField(p.x, p.y)));
    });

    it("hides the pixels inside it with invert", async () => {
        const all = await pixels(await s2(pseudo({mask: [{geometry: FIELD, invert: true}]}))), ref = await plain();
        expect(drawnCount(all)).toBe(drawnCount(ref) - 40 * 40);
        all.forEach((p, i) => expect(p.drawn).toBe(ref[i].drawn && !inField(p.x, p.y)));
    });

    it("adds up with the other rules", async () => {
        // red = 0.001 * column: the range keeps columns up to 49; the polygon columns 30..69
        const all = await pixels(await s2(pseudo({mask: [{geometry: FIELD}, {band: "red", range: [0, 0.0495]}]}))), ref = await plain();
        expect(drawnCount(all)).toBe(20 * 40);
        all.forEach((p, i) => expect(p.drawn).toBe(ref[i].drawn && inField(p.x, p.y) && Math.floor((p.x - S2.x0) / S2.px) <= 49));
    });

    it("leaves the hidden pixels out of the statistics, so the automatic stretch follows the polygon", async () => {
        const auto: BandStyle = {render: {type: "pseudocolor", band: "red", colorMap: "viridis"}};
        const whole = (await s2(auto)).getStatistics()[0]!;
        const inside = (await s2({...auto, mask: [{geometry: FIELD}]})).getStatistics()[0]!;
        expect(whole.max).toBeGreaterThan(0.12);
        // The statistics sample is resampled: at the polygon's edge a sample mixes the neighbouring column
        expect(inside.min).toBeGreaterThanOrEqual(0.029);
        expect(inside.max).toBeLessThanOrEqual(0.071);
    });

    it("keeps the RGB fast path, with the pixels of the general path", async () => {
        const file = await openFixture("rgb-3857-uint8.tif");
        const probe = await GeoTiffTileSetModel.create({file, tileSize: 64}, {pool: null});
        const b = probe.bounds!;
        const area = polygonFrom("EPSG:3857", [[b.x + b.width * 0.2, b.y + b.height * 0.3], [b.x + b.width * 0.7, b.y + b.height * 0.2], [b.x + b.width * 0.6, b.y + b.height * 0.8]]);
        const rgb: BandStyle = {render: {type: "rgb", red: "red", green: "green", blue: "blue", stretch: [0, 255]}, mask: [{geometry: area}]};
        const fast = await GeoTiffTileSetModel.create({file, tileSize: 64, style: rgb}, {pool: null});
        const tiles = [{level: 1, x: 0, y: 0}, {level: 1, x: 1, y: 0}, {level: 1, x: 0, y: 1}, {level: 1, x: 1, y: 1}, {level: 0, x: 0, y: 0}];
        const viaFast = [];
        for (const t of tiles) viaFast.push(new Uint8Array((await tileData(fast, t)).data as ArrayBuffer));
        expect(fast.getPerformance().cacheBytes).toBe(0);   // the fast path does not fill the decoded tile cache
        // A rule that hides nothing takes the general path (a twin: it shares the cache, so measured before)
        const general = await fast.withStyle({...rgb, mask: [{geometry: area}, {band: "red", range: [-1, 1000]}]});
        let hidden = 0;
        for (let k = 0; k < tiles.length; k++) {
            const a = viaFast[k], g = new Uint8Array((await tileData(general, tiles[k])).data as ArrayBuffer);
            expect(Array.from(a)).toEqual(Array.from(g));
            for (let i = 3; i < a.length; i += 4) if (a[i] === 0) hidden++;
        }
        expect(hidden).toBeGreaterThan(1000);
    });

    it("does not read the tiles it hides entirely", async () => {
        const reads = vi.spyOn(GeoTIFFImage.prototype, "readRasters");
        const file = await openFixture("big-cog.tif");   // 4096 x 4096 pixels of 10 m from (500000, 5000000)
        const small = polygonFrom("EPSG:32633", [[505000, 4995000], [507000, 4995000], [507000, 4993000], [505000, 4993000]]);
        const count = async (style: BandStyle) => {
            const model = await GeoTiffTileSetModel.create({file, style}, {pool: null});
            reads.mockClear();
            const level = 3;
            let drawn = 0;
            for (let y = 0; y < model.getTileRowCount(level)!; y++) for (let x = 0; x < model.getTileColumnCount(level)!; x++) {
                const rgba = new Uint8Array((await tileData(model, {level, x, y})).data as ArrayBuffer);
                for (let i = 3; i < rgba.length; i += 4) if (rgba[i]) drawn++;
            }
            return {reads: reads.mock.calls.length, drawn};
        };
        const style: BandStyle = {render: {type: "pseudocolor", band: "b1", stretch: [0, 200], colorMap: "viridis"}};
        const plain = await count(style), masked = await count({...style, mask: [{geometry: small}]});
        expect(plain.reads).toBeGreaterThan(10);
        expect(masked.reads).toBeLessThanOrEqual(4);
        expect(masked.drawn).toBeGreaterThan(0);
        expect(masked.drawn).toBeLessThan(plain.drawn / 50);
    });

    it("is changed, added and removed with setStyle, the last call winning", async () => {
        const model = await s2(pseudo());
        const other = polygonFrom("EPSG:32633", [[500000, 4999000], [500200, 4999000], [500200, 4998800], [500000, 4998800]]);
        const first = model.setStyle(pseudo({mask: [{geometry: FIELD}]}));
        const second = model.setStyle(pseudo({mask: [{geometry: other}]}));
        expect([await first, await second]).toEqual(["superseded", "applied"]);
        expect(drawnCount(await pixels(model))).toBe(20 * 20);
        await model.setStyle(pseudo());
        expect(drawnCount(await pixels(model))).toBe(drawnCount(await plain()));
    });

    it("works in a twin's style, and comes back as given from getStyle and spec", async () => {
        const model = await s2(pseudo());
        const twin = await model.withStyle(pseudo({mask: [{geometry: FIELD}]}));
        expect((await pixels(twin)).filter((p) => p.drawn).length).toBe(40 * 40);
        expect(drawnCount(await pixels(model))).toBe(drawnCount(await plain()));
        expect(twin.getStyle()!.mask![0].geometry).toBe(FIELD);
        const json = JSON.parse(JSON.stringify(twin.spec));
        expect(json.style.mask[0].geometry).toEqual(FIELD);
    });

    it("goes into a manifest's style, which validates and opens as it was", async () => {
        const server = await startRangeServer();
        try {
            const model = await GeoTiffTileSetModel.create({url: `${server.url}/s2-red-10m.tif`, bands: ["red"], tileSize: 64, style: pseudo({mask: [{geometry: FIELD}]})}, {pool: null});
            const manifest = JSON.parse(JSON.stringify(toManifest(model)));
            expect(validateManifest(manifest)).toEqual([]);
            expect(manifest.style.mask[0].geometry).toEqual(FIELD);
            const again = await GeoTiffTileSetModel.create({...manifest, tileSize: 64}, {pool: null});
            expect(drawnCount(await pixels(again))).toBe(40 * 40);
        } finally {
            await server.close();
        }
    });

    it("prepares a polygon once: the same object, or an equal copy", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        // 250,000 vertices around the image's centre: kept by the clip, so the preparation warns, once per preparation
        const ring: number[][] = [];
        const toLL = createTransformation(getReference("EPSG:32633"), crs84);
        for (let i = 0; i < 250_000; i++) {
            const a = (i / 250_000) * 2 * Math.PI, r = 400 * (1 + 0.1 * Math.sin(a * 101));
            const p = toLL.transform(createPoint(getReference("EPSG:32633"), [500640 + r * Math.cos(a), 4999360 + r * Math.sin(a)]));
            ring.push([p.x, p.y]);
        }
        const big: GeoJsonPolygon = {type: "Polygon", coordinates: [[...ring, ring[0]]]};
        const model = await s2(pseudo({mask: [{geometry: big}]}));
        expect(warn).toHaveBeenCalledTimes(1);
        await model.setStyle(pseudo({mask: [{geometry: big, invert: true}]}));               // the same object
        await model.setStyle({...pseudo(), render: {type: "pseudocolor", band: "red", stretch: [0, 0.1], colorMap: "greens"}, mask: [{geometry: structuredClone(big)}]});
        await model.setStyle(pseudo({mask: [{geometry: JSON.parse(JSON.stringify(big))}]}));
        expect(warn).toHaveBeenCalledTimes(1);
        const moved: GeoJsonPolygon = {type: "Polygon", coordinates: [big.coordinates[0].map(([x, y]) => [x + 1e-6, y])]};
        await model.setStyle(pseudo({mask: [{geometry: moved}]}));
        expect(warn).toHaveBeenCalledTimes(2);
    });

    it("takes a polygon in another reference (legacy crs member), resolved as a file's", async () => {
        const square = [[500300, 4999300], [500700, 4999300], [500700, 4999700], [500300, 4999700], [500300, 4999300]];
        const etrs: GeoJsonPolygon = {type: "Polygon", coordinates: [square], crs: {type: "name", properties: {name: "urn:ogc:def:crs:EPSG::25833"}}};
        const refused = await s2(pseudo({mask: [{geometry: etrs}]})).catch((e) => e);
        expect(refused).toBeInstanceOf(StyleError);
        expect([refused.code, refused.path, refused.params?.identifier]).toEqual(["geojson.crs-unknown", "mask[0].geometry.crs", "EPSG:25833"]);
        const model = await s2(pseudo({mask: [{geometry: etrs}]}), {resolveReference: (id: string) => (id === "EPSG:25833" ? ETRS_UTM33 : null)});
        expect((await pixels(model)).filter((p) => p.drawn).length).toBe(40 * 40);
    });

    it("is refused with a code and the path of what is wrong", async () => {
        const bad = await s2(pseudo({mask: [{band: "red", values: [0]}, {geometry: {type: "Polygon", coordinates: [[[0, 0], [1, "x" as unknown as number], [1, 1]]]}}]})).catch((e) => e);
        expect(bad).toBeInstanceOf(StyleError);
        expect([bad.code, bad.path]).toEqual(["geojson.invalid", "mask[1].geometry.coordinates[0][1]"]);
        const both = await s2(pseudo({mask: [{geometry: FIELD, band: "red"}]})).catch((e) => e);
        expect([both.code, both.path]).toEqual(["style.invalid", "mask[0].band"]);
        const split = await s2(pseudo({mask: [{geometry: {type: "Polygon", coordinates: [[[179, 1], [181, 1], [181, 2], [179, 2]]]}}]})).catch((e) => e);
        expect(split.code).toBe("geojson.antimeridian");
        // compileStyle alone cannot apply it
        expect(() => compileStyle(pseudo({mask: [{geometry: FIELD}]}), ["red"])).toThrow(/applied by GeoTiffTileSetModel/);
    });

    it("leaves no trace in the bands, their values or the other styles", async () => {
        const plain = await s2(pseudo());
        const model = await s2(pseudo({mask: [{geometry: FIELD}]}));
        expect(model.getBandNames()).toEqual(plain.getBandNames());
        expect(model.getBands()).toEqual(plain.getBands());
        expect(await model.getValuesAt(500005, 4999995)).toEqual(await plain.getValuesAt(500005, 4999995));
    });
});

// The API review of 1.3.0 (before release).
describe("polygon mask rules: the review's fixes", () => {
    afterEach(() => vi.restoreAllMocks());

    it("sees a polygon edited in place", async () => {
        const area: GeoJsonPolygon = structuredClone(FIELD);
        const model = await s2(pseudo({mask: [{geometry: area}]}));
        const before = drawnCount(await pixels(model));
        // The same object, edited: the field's east half only
        const half = polygonFrom("EPSG:32633", [[500500, 4999300], [500700, 4999300], [500700, 4999700], [500500, 4999700]]);
        area.coordinates = half.coordinates;
        expect(await model.setStyle(pseudo({mask: [{geometry: area}]}))).toBe("applied");
        const after = drawnCount(await pixels(model));
        expect(after).toBe(before / 2);
    });

    it("takes a world polygon: nothing hidden", async () => {
        const world: GeoJsonPolygon = {type: "Polygon", coordinates: [[[-180, -90], [180, -90], [180, 90], [-180, 90], [-180, -90]]]};
        expect(drawnCount(await pixels(await s2(pseudo({mask: [{geometry: world}]}))))).toBe(drawnCount(await plain()));
    });

    it("warns once when a polygon is outside the image (it hides everything)", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const far = polygonFrom("EPSG:32633", [[600000, 5100000], [600100, 5100000], [600100, 5100100], [600000, 5100100]]);
        const model = await s2(pseudo({mask: [{geometry: far}]}));
        expect(drawnCount(await pixels(model))).toBe(0);
        await model.setStyle(pseudo({mask: [{geometry: far, invert: true}]}));
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0][0])).toMatch(/mask\[0\]\.geometry is outside the image/);
        const empty = await s2(pseudo({mask: [{geometry: {type: "FeatureCollection", features: []}}]}));
        expect(drawnCount(await pixels(empty))).toBe(0);
        expect(String(warn.mock.calls[1][0])).toMatch(/it is empty/);
    });

    it("compileStyle refuses a polygon rule as unsupported, not as invalid", () => {
        let error: unknown;
        try { compileStyle(pseudo({mask: [{geometry: FIELD}]}), ["red"]); } catch (e) { error = e; }
        expect(error).toBeInstanceOf(StyleError);
        expect([(error as StyleError).code, (error as StyleError).path]).toEqual(["style.unsupported", "mask[0].geometry"]);
    });

    it("a setStyle overtaken by a newer one stops preparing its polygon", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const toLL = createTransformation(getReference("EPSG:32633"), crs84);
        const ring: number[][] = [];
        for (let i = 0; i < 300_000; i++) {
            const a = (i / 300_000) * 2 * Math.PI, r = 400 * (1 + 0.1 * Math.sin(a * 101));
            const p = toLL.transform(createPoint(getReference("EPSG:32633"), [500640 + r * Math.cos(a), 4999360 + r * Math.sin(a)]));
            ring.push([p.x, p.y]);
        }
        const big = (dx: number): GeoJsonPolygon => ({type: "Polygon", coordinates: [ring.map(([x, y]) => [x + dx, y])]});
        const model = await s2(pseudo());
        let t = performance.now();
        await model.setStyle(pseudo({mask: [{geometry: big(1e-7)}]}));
        const whole = performance.now() - t;
        t = performance.now();
        const first = model.setStyle(pseudo({mask: [{geometry: big(2e-7)}]})).then((r) => ({r, ms: performance.now() - t}));
        const second = model.setStyle(pseudo({mask: [{geometry: FIELD}]}));
        const done = await first;
        expect(done.r).toBe("superseded");
        expect(done.ms).toBeLessThan(whole / 2);
        expect(await second).toBe("applied");
        expect(model.getStyle()!.mask![0].geometry).toBe(FIELD);
    });
});
