/**
 * Regression tests of the code issues found by the documentation reviews (docs/history/review-findings.md, "Possible code
 * issues"). Each test failed before its fix.
 */
import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from "vitest";
import {addReference, parseWellKnownText} from "@luciad/ria/reference/ReferenceProvider.js";
import type {GeoTIFF} from "geotiff";
import {
    buildRampLut, packRGBA, resolveRamp, sampleRamp,
} from "../src/rs/colormaps.js";
import {compileExpression, ExpressionError} from "../src/rs/expression.js";
import {presetStyle} from "../src/rs/presets.js";
import {GeoTiffTileSetModel, StyleError, toManifest, validateManifest} from "../src/index.js";
import {compileStyle} from "../src/toolkit.js";
import {getReferenceFromPrjFile} from "../src/fileutils.js";
import {fixtureBytes, openFixture, startRangeServer, tileData} from "./helpers.js";
import type {GeoTiffModelError, GeoTiffReadError} from "../src/errors.js";

const UTM33 = `PROJCS["WGS 84 / UTM zone 33N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],
PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],
PARAMETER["central_meridian",15],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],
UNIT["metre",1],AUTHORITY["EPSG","32633"]]`;
addReference(parseWellKnownText(UTM33), "EPSG:32633");

let server: Awaited<ReturnType<typeof startRangeServer>>;
beforeAll(async () => { server = await startRangeServer({"/scene.prj": UTM33}); });
afterAll(async () => { await server.close(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** A STAC item over the Sentinel-2 fixtures (UTM 33N). */

/** An item over a lon/lat box, in a given coordinate reference. */

/** A minimal STAC API answering every search with `found`. */

/** A GeoTIFF of the fixtures whose images declare no EPSG reference (geo keys removed). */
async function withoutGeoKeys(name: string): Promise<GeoTIFF> {
    const tiff = await openFixture(name);
    const getImage = tiff.getImage.bind(tiff);
    tiff.getImage = async (index?: number) => {
        const image = await getImage(index);
        (image as unknown as { getGeoKeys: () => unknown }).getGeoKeys = () => ({});
        return image;
    };
    return tiff;
}

describe("model options", () => {
    it("4. requests the .prj file through rewriteUrl and with the file's HTTP options", async () => {
        const rewriteUrl = (url: string) => url.replace("https://data.test", server.url);
        const model = await GeoTiffTileSetModel.create({sources: [{file: await withoutGeoKeys("s2-red-10m.tif"), url: "https://data.test/scene.tif"}], style: {render: {type: "pseudocolor", band: "b1", stretch: [0, 1]}}}, {rewriteUrl, pool: null});
        expect(model.reference.identifier).toBe("EPSG:32633");
        // Without rewriteUrl the .prj is asked of data.test itself: answered here, never by the network (a real lookup
        // of the name can hang behind a proxy or VPN).
        const fetchSpy = vi.fn(async (_input: string | URL) => new Response("not found", {status: 404}));
        vi.stubGlobal("fetch", fetchSpy);
        await expect(GeoTiffTileSetModel.create({sources: [{file: await withoutGeoKeys("s2-red-10m.tif"), url: "https://data.test/scene.tif"}]}, {pool: null}))
            .rejects.toMatchObject({code: "file.bounds-missing"});
        expect(fetchSpy.mock.calls.map(([input]) => String(input))).toEqual(["https://data.test/scene.prj"]);
    });

    it("uses the input's crsName when the file declares no EPSG reference (user-defined GeoKeys)", async () => {
        const style = {render: {type: "pseudocolor" as const, band: "b1", stretch: [0, 1] as [number, number]}};
        // No GeoKeys, no URL (so no .prj): crsName gives the reference.
        const model = await GeoTiffTileSetModel.create({sources: [{file: await withoutGeoKeys("s2-red-10m.tif"), crsName: "EPSG:32633"}], style}, {pool: null});
        expect(model.reference.identifier).toBe("EPSG:32633");
        // The file's own EPSG reference wins over crsName.
        const own = await GeoTiffTileSetModel.create({sources: [{file: await openFixture("s2-red-10m.tif"), crsName: "EPSG:4326"}], style}, {pool: null});
        expect(own.reference.identifier).toBe("EPSG:32633");
        // crsName comes before the .prj file: no request is made.
        const fetchSpy = vi.fn(async () => new Response("not found", {status: 404}));
        vi.stubGlobal("fetch", fetchSpy);
        const before = await GeoTiffTileSetModel.create({sources: [{file: await withoutGeoKeys("s2-red-10m.tif"), url: "https://data.test/scene.tif",
            crsName: "EPSG:32633"}], style}, {pool: null});
        expect(before.reference.identifier).toBe("EPSG:32633");
        expect(fetchSpy).not.toHaveBeenCalled();
        // Written to manifests, and validated there.
        expect(toManifest(before).sources![0]).toMatchObject({url: "https://data.test/scene.tif", crsName: "EPSG:32633"});
        expect(validateManifest({...toManifest(before), sources: [{url: "a.tif", crsName: ""}]}).map((p) => p.path)).toContain("sources[0].crsName");
    });

    it("4. signs and rewrites the .prj URL (prepare), keeps the query and drops the fragment (32)", async () => {
        const requested: string[] = [];
        vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => { requested.push(String(input)); return new Response(UTM33); }));
        expect(await getReferenceFromPrjFile("https://x.test/a.tif?v=2#frag.x", null, async (u) => `${u}&sig=1`)).toBe("EPSG:32633");
        expect(await getReferenceFromPrjFile("https://x.test/dir/b.tif#part.one", null)).toBe("EPSG:32633");
        expect(requested).toEqual(["https://x.test/a.prj?v=2&sig=1", "https://x.test/dir/b.prj"]);
        expect(await getReferenceFromPrjFile("https://x.test/a.tif", null, () => { throw new Error("no token"); })).toBeNull();
    });

    it("7. rejects an invalid elevation.tileSize with a RangeError", async () => {
        const file = await openFixture("elevation-3857-float32.tif");
        await expect(GeoTiffTileSetModel.create({file, terrain: {tileSize: 1.5}}, {pool: null}))
            .rejects.toBeInstanceOf(RangeError);
        const terrain = await GeoTiffTileSetModel.create({file, terrain: true}, {pool: null});
        await expect(terrain.toTerrain({tileSize: 1})).rejects.toBeInstanceOf(RangeError);
    });

    it("8. validates the imagery tileSize", async () => {
        const file = await openFixture("rgb-3857-uint8.tif");
        for (const tileSize of [0, -256, 100.5, 8, 8192, Number.NaN]) {
            await expect(GeoTiffTileSetModel.create({file, tileSize}, {pool: null})).rejects.toBeInstanceOf(RangeError);
        }
        expect((await GeoTiffTileSetModel.create({file, tileSize: 512}, {pool: null})).getBandNames()).toEqual(["red", "green", "blue"]);
    });

    it("9. sizes the fetched-bytes cache of each input with byteCacheSize", async () => {
        const blocksOf = (m: GeoTiffTileSetModel) => (m as unknown as { _files: { tiff: { source: { blockCache: { maxSize: number } } } }[] })
            ._files[0].tiff.source.blockCache.maxSize;
        const url = `${server.url}/rgb-3857-uint8.tif`;
        expect(blocksOf(await GeoTiffTileSetModel.create({url}, {pool: null}))).toBe(256);
        expect(blocksOf(await GeoTiffTileSetModel.create({url}, {pool: null, cache: {bytes: 2}}))).toBe(32);
        await expect(GeoTiffTileSetModel.create({url}, {pool: null, cache: {bytes: 0}})).rejects.toBeInstanceOf(RangeError);
    });

    it("10. starts a withStyle twin with the statistics region of its model", async () => {
        const style = {render: {type: "pseudocolor" as const, band: "b1", stretch: {type: "minmax" as const}}};
        const model = await GeoTiffTileSetModel.create({file: await openFixture("gray-3857-uint16.tif"), style}, {pool: null});
        const [x0, y0, x1, y1] = model.getDataExtent();
        const region: [number, number, number, number] = [x0, y0, x0 + (x1 - x0) / 4, y0 + (y1 - y0) / 4];
        const [regional] = await model.computeStatistics(region);
        const [whole] = await (await model.withStyle(style)).computeStatistics();
        expect([regional!.min, regional!.max, regional!.mean]).not.toEqual([whole!.min, whole!.max, whole!.mean]);
        const twin = await model.withStyle({...style, render: {...style.render, gamma: 1.5}});
        expect(twin.getStatistics()).toEqual([regional]);
        expect(twin.getResolvedStretches()).toEqual(model.getResolvedStretches());
    });

    it("11. saves an explicit reference in the manifest, and reopens with it", async () => {
        const model = await GeoTiffTileSetModel.create({url: `${server.url}/s2-red-10m.tif`, reference: "EPSG:32633",
            style: {render: {type: "pseudocolor", band: "b1", stretch: [0, 1]}}}, {pool: null});
        const manifest = toManifest(model);
        expect(manifest.reference).toBe("EPSG:32633");
        expect(validateManifest(manifest)).toEqual([]);
        expect(validateManifest({...manifest, reference: 3})).toEqual([expect.objectContaining({path: "reference"})]);
        const reopened = await GeoTiffTileSetModel.create({manifest}, {pool: null});
        expect(reopened.reference.identifier).toBe("EPSG:32633");
        expect(toManifest(await GeoTiffTileSetModel.create({url: `${server.url}/s2-red-10m.tif`}, {pool: null})).reference).toBeUndefined();
    });
});

describe("styles and expressions", () => {
    it("21. reports invalid JSON-array expressions of compileExpression as ExpressionError", () => {
        expect(() => compileExpression("[oops", ["a"])).toThrow(ExpressionError);
        expect(() => compileExpression("[1, \"a\"]", ["a"])).toThrow(ExpressionError);
    });

    it("22. gives a StyleError without path a message without a leading colon", () => {
        expect(new StyleError("a style object is required", "").message).toBe("a style object is required");
        expect(() => compileStyle(null as never, [])).toThrow(/^a style object is required$/);
    });

    it("23. matches class tables in float32 precision", () => {
        const style = compileStyle({render: {type: "pseudocolor", band: "v", colorMap: {type: "table", entries: [{value: 0.1, color: "#ff0000"}]}}}, ["v"]);
        const rgba = style.render({v: Float32Array.of(0.1, 0.2)}, 2, []);
        expect(Array.from(rgba)).toEqual([255, 0, 0, 255, 0, 0, 0, 0]);
    });

    it("24. hides NaN mask values with and without invert, for band and expression rules", () => {
        const draw = (mask: object) => {
            const style = compileStyle({render: {type: "pseudocolor", band: "v", stretch: [0, 1]}, mask: [mask as never]}, ["v", "m"]);
            const rgba = style.render({v: Float32Array.of(0.5, 0.5, 0.5), m: Float32Array.of(Number.NaN, 1, 0)}, 3, []);
            return [rgba[3], rgba[7], rgba[11]].map((a) => (a ? "shown" : "hidden"));
        };
        expect(draw({band: "m", values: [1]})).toEqual(["hidden", "hidden", "shown"]);
        expect(draw({band: "m", values: [1], invert: true})).toEqual(["hidden", "shown", "hidden"]);
        expect(draw({expression: "m == 1"})).toEqual(["hidden", "hidden", "shown"]);
        expect(draw({expression: "m == 1", invert: true})).toEqual(["hidden", "shown", "hidden"]);
        expect(draw({expression: "m"})).toEqual(["hidden", "hidden", "shown"]);
    });

    it("25. returns a copy of a ramp's colour from sampleRamp", () => {
        const ramp = resolveRamp({stops: [{position: 0, color: "#000000"}, {position: 1, color: "#ffffff"}], blend: "stepped"});
        const c = sampleRamp(ramp, 0);
        c.r = 99;
        expect(sampleRamp(ramp, 0).r).toBe(0);
        expect(ramp.stops[0].color.r).toBe(0);
        expect(sampleRamp(resolveRamp({stops: ramp.stops.map((s) => ({position: s.position, color: s.css}))}), 1)).not.toBe(ramp.stops[1].color);
    });

    it("26. evaluates infinite literals alike in compiled and vectorised mode", () => {
        const run = (src: string, mode: "compiled" | "vectorised") => {
            const out = new Float32Array(2);
            compileExpression(src, ["b"], mode)({b: Float32Array.of(2, -3)}, 2, out);
            return Array.from(out);
        };
        for (const src of ["min(1e999, b)", "max(-1e999, b)", "b / 1e999", "where(1e999 > b, b, 0)", "1e999"]) {
            expect(run(src, "compiled")).toEqual(run(src, "vectorised"));
        }
        expect(run("min(1e999, b)", "compiled")).toEqual([2, -3]);
        expect(run("1e999", "compiled")).toEqual([Number.NaN, Number.NaN]);
    });

    it("27. throws a RangeError listing the ids for an unknown preset", () => {
        expect(() => presetStyle("nope")).toThrow(RangeError);
        expect(() => presetStyle("nope")).toThrow(/true-color/);
    });

    it("29. passes the pixel value to a colour function when gamma is not 1", () => {
        const values: number[] = [];
        const style = compileStyle({render: {type: "pseudocolor", band: "v", stretch: [0, 1], gamma: 2,
            colorMap: (t, value) => { values.push(value); return [Math.round(value * 255), Math.round(t * 255), 0]; }}}, ["v"]);
        const rgba = style.render({v: Float32Array.of(0.25)}, 1, []);
        expect(Math.abs(rgba[0] - 64)).toBeLessThanOrEqual(1);    // the value 0.25, not its position 0.5
        expect(Math.abs(rgba[1] - 128)).toBeLessThanOrEqual(1);   // drawn at position sqrt(0.25)
        expect(values[values.length - 1]).toBeCloseTo(1);
    });

    it("30. renders into an output array at a byte offset that is not a multiple of 4", () => {
        const style = compileStyle({render: {type: "pseudocolor", band: "v", stretch: [0, 1]}}, ["v"]);
        const out = new Uint8ClampedArray(new ArrayBuffer(14), 1, 12);
        expect(style.render({v: Float32Array.of(0, 1, Number.NaN)}, 3, [], out)).toBe(out);
        expect(Array.from(out)).toEqual([0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 0]);
    });

    it("34. rounds interpolated ramp channels in lookup tables", () => {
        const lut = buildRampLut(resolveRamp({stops: [{position: 0, color: "#000000"}, {position: 1, color: "#ffffff"}]}));
        // Entry 3: 255 * 3 / 1023 = 0.748, which rounds to 1.
        expect(lut[3]).toBe(packRGBA(1, 1, 1, 255));
        expect(lut[511]).toBe(packRGBA(127, 127, 127, 255));
        expect(lut[512]).toBe(packRGBA(128, 128, 128, 255));
    });
});

describe("maxReadSize: no read decodes more than the limit", () => {
    const file = () => new File([fixtureBytes("not-cog-no-overviews.tif")], "not-cog-no-overviews.tif");

    it("reports READ_TOO_LARGE and shows no data zoomed out, then reads zoomed in", async () => {
        const received: GeoTiffReadError[] = [];
        const options = {tileSize: 16, style: {render: {type: "pseudocolor" as const, band: "red", stretch: [0, 255] as [number, number]}}};
        const plain = await GeoTiffTileSetModel.create({file: file(), ...options}, {pool: null});
        const info = plain.getModelInfo();
        expect(info.zoomedOutBytes).toBe(info.width * info.height * info.bytesPerPixel);
        // A limit of a fraction of the image: the whole-file read of level 0 is refused, a deepest-level tile is not.
        // (Half: a read costs the blocks it decodes too, and one 64 x 64 block of this 128 x 96 file is a quarter.)
        const limit = info.zoomedOutBytes / 2 / 1048576;
        const model = await GeoTiffTileSetModel.create({file: file(), ...options}, {pool: null, onReadError: (e) => received.push(e), limits: {readSize: limit}});
        const zoomedOut = await tileData(model, {level: 0, x: 0, y: 0});
        expect(received[0]).toMatchObject({code: "read.failed", recovery: "nodata", image: 0});
        expect((received[0].cause as GeoTiffModelError).code).toBe("read.too-large");
        expect(Array.from(new Uint8Array(zoomedOut.data as ArrayBuffer)).every((v, i) => i % 4 !== 3 || v === 0)).toBe(true);
        // The deepest level's north-west tile (the quadtree is aligned with that corner; row 0 is the south).
        const deepest = model.levelCount - 1;
        const zoomedIn = await tileData(model, {level: deepest, x: 0, y: model.getTileRowCount(deepest)! - 1});
        expect(Array.from(new Uint8Array(zoomedIn.data as ArrayBuffer)).some((v, i) => i % 4 === 3 && v !== 0)).toBe(true);
        expect(received).toHaveLength(1);   // reported once per file and image
    });

    it("rejects a maxReadSize that is not a positive number", async () => {
        await expect(GeoTiffTileSetModel.create({file: file()}, {pool: null, limits: {readSize: 0}})).rejects.toBeInstanceOf(RangeError);
        await expect(GeoTiffTileSetModel.create({file: file()}, {pool: null, limits: {readSize: Number.NaN}})).rejects.toBeInstanceOf(RangeError);
        await expect(GeoTiffTileSetModel.create({file: file()}, {pool: null, limits: {readSize: Infinity}})).resolves.toBeDefined();
    });
});
