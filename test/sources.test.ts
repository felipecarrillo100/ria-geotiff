import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from "vitest";
import {addReference, parseWellKnownText} from "@luciad/ria/reference/ReferenceProvider.js";
import {RasterDataType} from "@luciad/ria/model/tileset/RasterDataType.js";
import {
    GeoTiffReadError, GeoTiffTileSetModel, ManifestError, readManifest, StyleError, toManifest, validateManifest, type StackManifest,
} from "../src/index.js";
import {samplePositions} from "../src/elevation.js";
import {fixtureBytes, openFixture, plane, QUANTISATION, startRangeServer, tileData, tileHeights} from "./helpers.js";

addReference(parseWellKnownText(`PROJCS["WGS 84 / UTM zone 33N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],
PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],
PARAMETER["central_meridian",15],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],
UNIT["metre",1],AUTHORITY["EPSG","32633"]]`), "EPSG:32633");

let server: Awaited<ReturnType<typeof startRangeServer>>;
beforeAll(async () => { server = await startRangeServer(); });
afterAll(async () => { await server.close(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });


const ndvi = {render: {type: "pseudocolor" as const, expression: "(nir - red) / (nir + red)", stretch: [-1, 1] as [number, number]}};

describe("create: one factory, one source", () => {
    it("opens a URL, a file in memory (ArrayBuffer, Blob, GeoTIFF) and sources", async () => {
        const byUrl = await GeoTiffTileSetModel.create({url: `${server.url}/rgb-3857-uint8.tif`}, {pool: null});
        expect(byUrl.getBandNames()).toEqual(["red", "green", "blue"]);   // a colour image says what its bands are
        expect(byUrl.getStyle()!.render).toMatchObject({type: "rgb", red: "red", green: "green", blue: "blue"});   // autoStyle
        expect(byUrl.spec.sources).toHaveLength(1);
        for (const file of [fixtureBytes("rgb-3857-uint8.tif"), new Blob([fixtureBytes("rgb-3857-uint8.tif")]), await openFixture("rgb-3857-uint8.tif")]) {
            const model = await GeoTiffTileSetModel.create({file, bands: ["red", "green", "blue"]}, {pool: null});
            expect(model.getStyle()!.render).toMatchObject({type: "rgb", red: "red", green: "green", blue: "blue"});
        }
        const two = await GeoTiffTileSetModel.create({sources: [{url: `${server.url}/s2-red-10m.tif`}, {url: `${server.url}/s2-nir-10m.tif`}]}, {pool: null});
        expect(two.getBandNames()).toEqual(["b1"]);   // sources without names that hold the same band: one band, a mosaic
        await expect(GeoTiffTileSetModel.create({sources: [{url: `${server.url}/s2-red-10m.tif`}], bands: ["red"]} as never, {pool: null}))
            .rejects.toThrow(/bands goes with url or file: with sources, give each source its own bands/);
    });

    it("makes a mosaic of the same band name in several sources: first input with data wins, union extent", async () => {
        const west = {url: `${server.url}/elevation-3857-float32-west.tif`, bands: ["h"]};
        const east = {url: `${server.url}/elevation-3857-float32-east.tif`, bands: ["h"]};
        const single = await GeoTiffTileSetModel.create({url: `${server.url}/elevation-3857-float32.tif`}, {pool: null});
        const mosaic = await GeoTiffTileSetModel.create({sources: [west, east]}, {pool: null});
        expect(mosaic.getBandNames()).toEqual(["h"]);
        expect(mosaic.getBands()[0].locations.map((l) => l.input)).toEqual([0, 1]);
        expect(mosaic.getDataExtent()).toEqual(single.getDataExtent());
        for (const [x, y] of [[1000000 + 1000, 6000000 - 1000], [1000000 + 8000, 6000000 - 5000]]) {
            expect((await mosaic.getValuesAt(x, y))!.bands.h).toBeCloseTo(plane(x, y), 2);
        }
        // Priority: the first input (raised by 1000 m) wins where both have data; elsewhere the second shows.
        const raised = await GeoTiffTileSetModel.create({sources: [{...west, offset: 1000}, {url: `${server.url}/elevation-3857-float32.tif`, bands: ["h"]}]}, {pool: null});
        const [xw, yw] = [1000000 + 1000, 6000000 - 1000], [xe, ye] = [1000000 + 8000, 6000000 - 5000];
        expect((await raised.getValuesAt(xw, yw))!.bands.h).toBeCloseTo(plane(xw, yw) + 1000, 2);
        expect((await raised.getValuesAt(xe, ye))!.bands.h).toBeCloseTo(plane(xe, ye), 2);
        const rgba = new Uint8Array((await tileData(mosaic, {level: 0, x: 0, y: 0})).data as ArrayBuffer);
        expect(rgba.some((v, i) => i % 4 === 3 && v === 255)).toBe(true);
    });

    it("rejects sources in different references with REFERENCE_MISMATCH", async () => {
        await expect(GeoTiffTileSetModel.create({
            sources: [{file: await openFixture("s2-red-10m.tif"), bands: ["red"]}, {file: await openFixture("monthly-4326-float32.tif")}]}, {pool: null})).rejects.toMatchObject({name: "GeoTiffModelError", code: "reference.mismatch"});
    });
});

describe("create: wrong options", () => {
    it("rejects (never throws) for a missing or double source and invalid options", async () => {
        const none = GeoTiffTileSetModel.create({} as never);
        await expect(none).rejects.toThrow(RangeError);
        await expect(GeoTiffTileSetModel.create({url: "a.tif", file: new ArrayBuffer(8)} as never)).rejects.toThrow(/exactly one source.*url and file/);
        // A model opens files: what finds them (a catalog, a search) stays outside, and the message says where to go.
        await expect(GeoTiffTileSetModel.create({stac: {items: []}} as never)).rejects.toThrow(/The spec has no stac: it is now a list of files.*pass it as sources/);
        await expect(GeoTiffTileSetModel.create({file: fixtureBytes("rgb-3857-uint8.tif"),
            style: {render: {type: "rgb", red: "nir", green: "b2", blue: "b3"}}}, {pool: null})).rejects.toBeInstanceOf(StyleError);
    });
});

describe("create: elevation", () => {
    const dem = () => openFixture("elevation-3857-float32.tif");
    const tile = {level: 2, x: 1, y: 1};

    it("serves one band as heights", async () => {
        const model = await GeoTiffTileSetModel.create({file: await dem(), terrain: true}, {pool: null});
        expect(model.dataType).toBe(RasterDataType.ELEVATION);
        expect(model.getStyle()).toBeNull();
        expect(model.getTerrain()).toEqual({height: "b1", tileSize: 64});
        const heights = await tileHeights(model, tile);
        const {xs, ys} = samplePositions(model.getTileBounds(tile), 64);
        for (const [i, j] of [[0, 0], [30, 20], [63, 63]]) {
            expect(Math.abs(heights[j * 64 + i] - plane(xs[i], ys[j]))).toBeLessThanOrEqual(QUANTISATION);
        }
    });

    it("computes heights from an expression over several bands", async () => {
        const model = await GeoTiffTileSetModel.create({
            sources: [{file: await dem(), bands: ["a"]}, {file: await dem(), bands: ["b"]}], terrain: {height: "(a + b) / 2 + 10"}}, {pool: null});
        const heights = await tileHeights(model, tile);
        const {xs, ys} = samplePositions(model.getTileBounds(tile), 64);
        for (const [i, j] of [[0, 0], [30, 20], [63, 63]]) {
            expect(Math.abs(heights[j * 64 + i] - plane(xs[i], ys[j]) - 10)).toBeLessThanOrEqual(QUANTISATION);
        }
        expect((await model.getValuesAt(xs[30], ys[20]))!.sources.height).toBeCloseTo(plane(xs[30], ys[20]) + 10, 3);
    });

    it("needs elevation.height with several bands, and rejects a style", async () => {
        const two = async () => [{file: await dem(), bands: ["lidar"]}, {file: await dem(), bands: ["national"]}];
        await expect(GeoTiffTileSetModel.create({sources: await two(), terrain: true}, {pool: null}))
            .rejects.toThrow(new RangeError("terrain.height is required with several bands: name one or combine them with an expression (bands: lidar, national)"));
        await expect(GeoTiffTileSetModel.create({file: await dem(), style: ndvi, terrain: true}, {pool: null}))
            .rejects.toBeInstanceOf(RangeError);
        await expect(GeoTiffTileSetModel.create({sources: await two(), terrain: {height: "lidr"}}, {pool: null}))
            .rejects.toMatchObject({name: "StyleError", path: "terrain.height"});
    });

    it("makes twins (asElevation, withStyle) that share files and decoded tiles", async () => {
        const terrain = await GeoTiffTileSetModel.create({file: await dem(), terrain: true}, {pool: null});
        const before = await tileHeights(terrain, tile);
        const coloured = await terrain.toImagery({render: {type: "pseudocolor", band: "b1", stretch: [0, 500]}});
        expect(coloured.dataType).toBe(RasterDataType.IMAGE);
        const internals = (m: GeoTiffTileSetModel) => m as unknown as { _files: unknown[]; _shared: unknown };
        expect(internals(coloured)._files).toBe(internals(terrain)._files);
        expect(internals(coloured)._shared).toBe(internals(terrain)._shared);
        await tileData(coloured, {level: 0, x: 0, y: 0});
        const again = await coloured.toTerrain();
        const spy = vi.spyOn(again as unknown as { sampleHeights: () => unknown }, "sampleHeights");
        expect(Array.from(await tileHeights(again, tile))).toEqual(Array.from(before));
        expect(spy).not.toHaveBeenCalled();   // read by the first model, served from the shared cache
        // The type says so at compile time; untyped code is told when it runs.
        await expect((terrain as GeoTiffTileSetModel).setStyle(ndvi)).rejects.toBeInstanceOf(RangeError);
    });

    it("reports read errors of imagery reads and of twins to the listeners", async () => {
        const received: GeoTiffReadError[] = [];
        const model = await GeoTiffTileSetModel.create({file: await dem(),
            style: {render: {type: "pseudocolor", band: "b1", stretch: [0, 500]}}}, {pool: null, onReadError: (e) => received.push(e)});
        const twin = await model.withStyle({render: {type: "pseudocolor", band: "b1", stretch: [0, 100]}});
        for (const image of (model as unknown as { _files: { images: { readRasters: unknown }[] }[] })._files[0].images) {
            image.readRasters = () => Promise.reject(new RangeError("damaged block"));
        }
        await tileData(twin, {level: 0, x: 0, y: 0});
        expect(received.length).toBeGreaterThan(0);
        expect(received[0]).toMatchObject({code: "read.failed", recovery: "nodata"});
    });
});

describe("manifests", () => {
    const valid: StackManifest = {type: "ria-geotiff/stack", version: 1, sources: [{url: "s2-red-10m.tif", bands: ["red"]}]};

    it("opens sources relative to the manifest URL; options next to it override the manifest's", async () => {
        const manifest: StackManifest = {
            type: "ria-geotiff/stack", version: 1, title: "two files",
            sources: [{url: "s2-red-10m.tif", bands: ["red"], nodata: 0}, {url: "s2-nir-10m.tif", bands: ["nir"], nodata: "nan", sign: "planetary-computer"}],
            style: ndvi, tileSize: 64,
        };
        vi.stubGlobal("fetch", globalThis.fetch);
        // A manifest names a signer by its id: the application passes the signers when it opens the manifest.
        const signers = [{id: "planetary-computer", matches: (url: string) => url.startsWith(server.url) && url.includes("s2-nir"), sign: async (url: string) => url}];
        await expect(GeoTiffTileSetModel.create({manifest, base: `${server.url}/x.json`}, {pool: null}))
            .rejects.toThrow(/is to be signed by "planetary-computer", but signers has none with an id: pass that signer in the signers option/);
        const model = await GeoTiffTileSetModel.create({manifest, base: `${server.url}/x.json`}, {pool: null, signers});
        expect(model.getBandNames()).toEqual(["red", "nir"]);
        expect(model.levelCount).toBe(2);   // tileSize 64 from the manifest
        expect(model.spec.title).toBe("two files");   // what the manifest says of itself stays with the model
        const bigger = await GeoTiffTileSetModel.create({manifest, base: `${server.url}/x.json`, tileSize: 128}, {pool: null, signers});
        expect(bigger.levelCount).toBe(1);
        // Round trip, including nodata and sign (regression: both were dropped).
        const saved = toManifest(model, {title: "saved"});
        expect(validateManifest(saved)).toEqual([]);
        // What both files share is said once, in defaults.
        expect(saved.defaults).toEqual({scale: 0.0001, offset: -0.1});
        expect(saved.sources).toEqual([
            {url: `${server.url}/s2-red-10m.tif`, bands: ["red"], nodata: 0},
            {url: `${server.url}/s2-nir-10m.tif`, bands: ["nir"], nodata: "nan", sign: "planetary-computer"},
        ]);
        expect(saved.tileSize).toBe(64);
    });

    it("recognises the format and reports problems with JSON paths", () => {
        expect(validateManifest(valid)).toEqual([]);
        const problems = validateManifest({type: "geojson", version: 2, sources: [{url: "", bands: ["red", "9x"], nodata: "none", colour: 1}],
            bands: {nir: "f1_b4"}, tileSze: 256, dataType: "terrain"});
        expect(problems.map((p) => p.path)).toEqual(expect.arrayContaining(["type", "version", "tileSze", "sources[0].url",
            "sources[0].bands[1]", "sources[0].nodata", "sources[0].colour", "bands", "dataType"]));
        expect(validateManifest({type: "ria-geotiff/stack", version: 1})[0]).toMatchObject({code: "manifest.invalid", path: "sources"});
        // A manifest of an earlier version with a STAC search: refused with its own code, and what to do.
        const old = validateManifest({type: "ria-geotiff/stack", version: 1, stac: {catalog: "https://stac.test/v1", collection: "s2"}});
        expect(old).toEqual([expect.objectContaining({code: "manifest.stac-unsupported", path: "stac", message: expect.stringMatching(/lists its files in sources/)})]);
    });

    it("reads manifests from JSON text and Blobs, resolves URLs through a hook, and saves elevation models", async () => {
        expect((await readManifest(JSON.stringify(valid))).manifest.sources![0].url).toBe("s2-red-10m.tif");
        expect((await readManifest(new Blob([JSON.stringify(valid)]))).manifest.version).toBe(1);
        await expect(readManifest('{"type": "x", "version": 1, "sources": []}')).rejects.toBeInstanceOf(ManifestError);
        const model = await GeoTiffTileSetModel.create({manifest: valid}, {resolve: (url) => fixtureBytes(url), pool: null});
        expect(model.getBandNames()).toEqual(["red"]);
        await expect(GeoTiffTileSetModel.create({manifest: valid}, {pool: null})).rejects.toThrow(/needs a base/);
        const terrain = await GeoTiffTileSetModel.create({manifest: {type: "ria-geotiff/stack", version: 1,
            sources: [{url: "elevation-3857-float32.tif"}], terrain: {noDataHeight: -5}}, base: `${server.url}/m.json`}, {pool: null});
        expect(terrain.dataType).toBe(RasterDataType.ELEVATION);
        expect(toManifest(terrain)).toMatchObject({terrain: {height: "b1", noDataHeight: -5}});
    });

});
