import {readFileSync} from "node:fs";
import {join} from "node:path";
import {afterAll, beforeAll, describe, expect, it} from "vitest";
import {addReference, getReference, parseWellKnownText} from "@luciad/ria/reference/ReferenceProvider.js";
import {createPoint} from "@luciad/ria/shape/ShapeFactory.js";
import {createTransformation} from "@luciad/ria/transformation/TransformationFactory.js";
import {GeoTiffTileSetModel, toManifest, validateManifest, type StackManifest} from "../src/index.js";
import {FIXTURES, startRangeServer, tileData, tileHeights} from "./helpers.js";

// UTM zone 33N is not built into LuciadRIA: register it as an application would.
addReference(parseWellKnownText(`PROJCS["WGS 84 / UTM zone 33N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],
PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],
PARAMETER["central_meridian",15],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],
UNIT["metre",1],AUTHORITY["EPSG","32633"]]`), "EPSG:32633");

type Json = any;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
let server: Awaited<ReturnType<typeof startRangeServer>>;
let u: (path: string) => string;
beforeAll(async () => {
    server = await startRangeServer();
    u = (path) => `${server.url}/${path}`;
});
afterAll(async () => server.close());

/** What a model is: the full manifest it writes, its bands, periods, style or terrain, and the pixels of up to 36 tiles of its first and last levels. */
async function fingerprint(m: GeoTiffTileSetModel): Promise<Json> {
    const pixels: string[] = [];
    for (const level of [...new Set([0, m.levelCount - 1])]) {
        for (let x = 0; x < Math.min(6, m.getTileColumnCount(level)!); x++) for (let y = 0; y < Math.min(6, m.getTileRowCount(level)!); y++) {
            const tile = {level, x, y};
            pixels.push(m.isTerrain ? Buffer.from((await tileHeights(m, tile)).buffer).toString("base64")
                : Buffer.from(new Uint8Array((await tileData(m, tile)).data as ArrayBuffer)).toString("base64"));
        }
    }
    return {full: toManifest(m), bands: m.getBands(), periods: m.getPeriods(), period: m.period,
        terrain: m.isTerrain ? m.getTerrain() : null, style: m.isTerrain ? null : m.getStyle(), levels: m.levelCount, pixels};
}

/** A GeoJSON polygon (CRS84) from corners in a reference: the left half of the RGB fixture (128 x 96 pixels of 10 m). */
function leftHalf(): Json {
    const from = getReference("EPSG:3857"), t = createTransformation(from, getReference("CRS:84"));
    const ring = [[1000000, 6000000], [1000640, 6000000], [1000640, 5999040], [1000000, 5999040]]
        .map(([x, y]) => { const p = t.transform(createPoint(from, [x, y])); return [p.x, p.y]; });
    return {type: "Polygon", coordinates: [[...ring, ring[0]]]};
}

const two = () => [{url: u("s2-red-10m.tif"), bands: ["red"]}, {url: u("s2-nir-10m.tif"), bands: ["nir"]}];
const series = () => [{url: u("s2-red-10m.tif?a"), bands: ["red"], period: "2024-01"}, {url: u("s2-red-10m.tif?b"), bands: ["red"], period: "2024-02"}];
const create = (spec: Json): Promise<GeoTiffTileSetModel> => GeoTiffTileSetModel.create(spec);

/** Every kind of model, and every way to reach one. */
const cases: [string, () => Promise<GeoTiffTileSetModel>][] = [
    ["plain RGB", () => create({url: u("rgb-3857-uint8.tif")})],
    ["one band, UInt16", () => create({url: u("gray-3857-uint16.tif")})],
    ["a palette file", () => create({url: u("palette-uint8.tif")})],
    ["a palette file in strips", () => create({url: u("palette-uint8-strips.tif")})],
    ["12 bands named by GDAL descriptions", () => create({url: u("monthly-4326-float32.tif")})],
    ["nodata, scale and offset in the file", () => create({url: u("s2-red-10m.tif")})],
    ["scale and offset in the file, Int16 point data", () => create({url: u("elevation-4326-int16-scaled.tif")})],
    ["terrain, default", () => create({url: u("elevation-3857-float32.tif"), terrain: true})],
    ["terrain, the defaults given", () => create({url: u("elevation-3857-float32.tif"), terrain: {height: "b1", tileSize: 64}})],
    ["terrain, other options", () => create({url: u("elevation-3857-float32.tif"), terrain: {noDataHeight: 0, tileSize: 32}})],
    ["terrain, an expression", () => create({url: u("elevation-3857-float32.tif"), terrain: {height: "b1 * 2"}})],
    ["terrain mosaic", () => create({sources: [{url: u("elevation-3857-float32-west.tif")}, {url: u("elevation-3857-float32-east.tif")}], combine: "mosaic", terrain: true})],
    ["imagery mosaic", () => create({sources: [{url: u("elevation-3857-float32-west.tif")}, {url: u("elevation-3857-float32-east.tif")}], combine: "mosaic"})],
    ["two files as bands, default style", () => create({sources: two()})],
    ["two files, an expression", () => create({sources: two(), style: {render: {type: "pseudocolor", expression: "(nir - red) / (nir + red)", stretch: [-0.2, 0.9]}}})],
    ["two files, a ready-made style", () => create({sources: two(), style: "ndvi"})],
    ["bands with roles and titles", () => create({sources: [{url: u("s2-red-10m.tif"), bands: [{name: "B04", role: "red", title: "Red"}]},
        {url: u("s2-nir-10m.tif"), bands: [{name: "B08", role: "nir", title: "NIR"}]}]})],
    ["one file, bandDescriptions for its own names", () => create({sources: [{url: u("rgb-3857-uint8.tif")}], bandDescriptions: {red: {role: "red", title: "Red"}}})],
    ["sources with defaults and bandDescriptions", () => create({sources: two(), defaults: {nodata: 0}, bandDescriptions: {red: {unit: "reflectance"}}})],
    ["two of twelve bands, out of order", () => create({url: u("monthly-4326-float32.tif"), bands: [{name: "Mar", band: 3}, {name: "Jan", band: 1}]})],
    ["a time series, the last period shown", () => create({sources: series(), combine: "time"})],
    ["a time series, the first period shown", async () => { const m = await create({sources: series(), combine: "time"}); await m.setPeriod("2024-01"); return m; }],
    ["a time series opened on its first period", () => create({sources: series(), combine: "time", period: "2024-01"})],
    ["a time series, there and back", async () => { const m = await create({sources: series(), combine: "time"}); await m.setPeriod("2024-01"); await m.setPeriod("2024-02"); return m; }],
    ["withPeriod twin", async () => (await create({sources: series(), combine: "time"})).withPeriod("2024-01")],
    ["given equal to the file's", () => create({sources: [{url: u("s2-red-10m.tif"), nodata: 0, scale: 0.0001, offset: -0.1}], reference: "EPSG:32633", tileSize: 256})],
    ["resampling given", () => create({sources: [{url: u("rgb-3857-uint8.tif"), resampling: "nearest"}]})],
    ["a lazy source not opened", () => create({sources: [{url: u("s2-red-10m.tif"), bands: ["red"]}, {url: u("s2-nir-10m.tif"), bands: ["nir"], lazy: true}]})],
    ["a lazy source opened by a style", async () => {
        const m = await create({sources: [{url: u("s2-red-10m.tif"), bands: ["red"]}, {url: u("s2-nir-10m.tif"), bands: ["nir"], lazy: true}]});
        await m.setStyle({render: {type: "pseudocolor", band: "nir"}});
        return m;
    }],
    ["restyled, the default put back", async () => {
        const m = await create({url: u("rgb-3857-uint8.tif")});
        const original = clone(m.getStyle()!);
        await m.setStyle({render: {type: "pseudocolor", band: "red", colorMap: "viridis"}});
        await m.setStyle(original);
        return m;
    }],
    ["the default given in another key order", async () => {
        const m = await create({url: u("rgb-3857-uint8.tif")});
        const r = m.getStyle()!.render as Json;
        await m.setStyle({render: Object.fromEntries(Object.entries(r).reverse())} as Json);
        return m;
    }],
    ["a style edited", async () => {
        const m = await create({url: u("rgb-3857-uint8.tif")});
        const s = clone(m.getStyle()!) as Json;
        s.render.gamma = 2;
        await m.setStyle(s);
        return m;
    }],
    ["a polygon mask (1.3.0)", async () => {
        const m = await create({url: u("rgb-3857-uint8.tif")});
        await m.setStyle({...clone(m.getStyle()!), mask: [{geometry: leftHalf()}]});
        return m;
    }],
    ["a polygon mask, inverted, with another rule", async () => {
        const m = await create({url: u("rgb-3857-uint8.tif")});
        await m.setStyle({...clone(m.getStyle()!), mask: [{geometry: leftHalf(), invert: true}, {band: "red", range: [0, 10]}]});
        return m;
    }],
    ["withStyle twin", async () => (await create({url: u("rgb-3857-uint8.tif")})).withStyle({render: {type: "pseudocolor", band: "green", colorMap: "viridis"}})],
    ["opened from a manifest", () => create({manifest: JSON.parse(readFileSync(join(FIXTURES, "manifest-s2.json"), "utf8")), base: `${server.url}/manifest-s2.json`})],
    ["opened from a compact manifest", async () => create({manifest: toManifest(await create({url: u("rgb-3857-uint8.tif")}), {compact: true})})],
];

describe("compact manifests: the model is restored from every one", () => {
    for (const [name, make] of cases) {
        it(name, async () => {
            const model = await make();
            const compact = toManifest(model, {compact: true});
            const full = toManifest(model);
            expect(validateManifest(compact)).toEqual([]);
            expect(JSON.stringify(compact).length).toBeLessThanOrEqual(JSON.stringify(full).length);
            // Restored: the same model as from the full manifest, pixels included.
            const restored = await create({manifest: compact});
            expect(await fingerprint(restored)).toEqual(await fingerprint(await create({manifest: full})));
            // Stable: the restored model writes the same compact manifest.
            expect(toManifest(restored, {compact: true})).toEqual(compact);
            expect("compact" in compact).toBe(false);
        });
    }
});

describe("compact manifests: what is left out", () => {
    const sources = (m: StackManifest) => m.sources as Json[];

    it("a plain file is its URL", async () => {
        for (const file of ["rgb-3857-uint8.tif", "gray-3857-uint16.tif", "palette-uint8.tif", "monthly-4326-float32.tif", "s2-red-10m.tif"]) {
            expect(toManifest(await create({url: u(file)}), {compact: true}), file).toEqual({type: "ria-geotiff/stack", version: 1, sources: [{url: u(file)}]});
        }
    });

    it("terrain: true with the default options, only the others otherwise", async () => {
        expect(toManifest(await create({url: u("elevation-3857-float32.tif"), terrain: true}), {compact: true}).terrain).toBe(true);
        expect(toManifest(await create({url: u("elevation-3857-float32.tif"), terrain: {height: "b1", tileSize: 64}}), {compact: true}).terrain).toBe(true);
        expect(toManifest(await create({url: u("elevation-3857-float32.tif"), terrain: {noDataHeight: 0, tileSize: 32}}), {compact: true}).terrain)
            .toEqual({tileSize: 32, noDataHeight: 0});
        expect(toManifest(await create({url: u("elevation-3857-float32.tif"), terrain: {height: "b1 * 2"}}), {compact: true}).terrain)
            .toEqual({height: "b1 * 2"});
    });

    it("a ready-made style is its id; a style that is neither default nor ready-made is written", async () => {
        expect(toManifest(await create({sources: two(), style: "ndvi"}), {compact: true}).style).toBe("ndvi");
        const expression = {render: {type: "pseudocolor", expression: "(nir - red) / (nir + red)", stretch: [-0.2, 0.9]}};
        expect(toManifest(await create({sources: two(), style: expression}), {compact: true}).style).toEqual(expression);
        expect(toManifest(await create({sources: two()}), {compact: true}).style).toBeUndefined();
    });

    it("the period only when it is not the last", async () => {
        const m = await create({sources: series(), combine: "time"});
        expect(toManifest(m, {compact: true}).period).toBeUndefined();
        await m.setPeriod("2024-01");
        expect(toManifest(m, {compact: true}).period).toBe("2024-01");
    });

    it("what the application gave is kept: names, roles, nodata, reference, tileSize, combine, lazy, resampling", async () => {
        const given = toManifest(await create({sources: [{url: u("s2-red-10m.tif"), nodata: 0, scale: 0.0001, offset: -0.1}],
            reference: "EPSG:32633", tileSize: 256}), {compact: true});
        expect(given).toMatchObject({reference: "EPSG:32633", tileSize: 256});
        expect(sources(given)[0]).toEqual({url: u("s2-red-10m.tif"), nodata: 0, scale: 0.0001, offset: -0.1});
        const lazy = toManifest(await create({sources: [{url: u("s2-red-10m.tif"), bands: ["red"]}, {url: u("s2-nir-10m.tif"), bands: ["nir"], lazy: true}]}), {compact: true});
        expect(sources(lazy)[1]).toMatchObject({bands: ["nir"], lazy: true});
        const roles = toManifest(await create({sources: [{url: u("rgb-3857-uint8.tif")}], bandDescriptions: {red: {role: "red", title: "Red"}}}), {compact: true});
        expect(sources(roles)[0].bands[0]).toEqual({name: "red", role: "red", title: "Red"});   // a described band: the list is written
        expect(sources(toManifest(await create({sources: [{url: u("rgb-3857-uint8.tif"), resampling: "nearest"}]}), {compact: true}))[0].resampling).toBe("nearest");
        expect(toManifest(await create({sources: series(), combine: "time"}), {compact: true}).combine).toBe("time");
    });

    it("the file's scale, offset and resampling are not repeated", async () => {
        expect(sources(toManifest(await create({url: u("s2-red-10m.tif")})))[0]).toMatchObject({scale: 0.0001, offset: -0.1});
        expect(sources(toManifest(await create({url: u("s2-red-10m.tif")}), {compact: true}))[0]).toEqual({url: u("s2-red-10m.tif")});
        expect(sources(toManifest(await create({url: u("palette-uint8.tif")})))[0].resampling).toBe("nearest");
    });
});
