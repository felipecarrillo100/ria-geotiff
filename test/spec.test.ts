// The input of create at 1.0: a spec that says what the data is, and a runtime that says how to run it.
import {afterEach, describe, expect, it} from "vitest";
import {addReference, parseWellKnownText} from "@luciad/ria/reference/ReferenceProvider.js";
import {
    GeoTiffModelError, GeoTiffTileSetModel, ManifestError, StyleError, toManifest, validateManifest,
    type GeoTiffImageryModel, type GeoTiffSpec, type GeoTiffTerrainModel, type SourcesSpec,
} from "../src/index.js";
import {startRangeServer, tileHeights, type RecordedRequest} from "./helpers.js";

addReference(parseWellKnownText(`PROJCS["WGS 84 / UTM zone 33N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],
PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],
PARAMETER["central_meridian",15],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],
UNIT["metre",1],AUTHORITY["EPSG","32633"]]`), "EPSG:32633");

type Server = Awaited<ReturnType<typeof startRangeServer>>;
let servers: Server[] = [];
async function serve(files: Parameters<typeof startRangeServer>[0] = {}) {
    const s = await startRangeServer(files);
    servers.push(s);
    return s;
}
afterEach(async () => {
    await Promise.all(servers.map((s) => s.close()));
    servers = [];
});
const run = {pool: null};
const grey = (band: string) => ({render: {type: "pseudocolor" as const, band, stretch: [0, 1] as [number, number]}});
/** What a rejected create says; never the model itself (a model in a failed expectation is too large to report). */
const refusal = (p: Promise<unknown>) => p.then(() => "created", (e: unknown) => `${(e as Error).name}: ${(e as Error).message}`);

describe("the spec names exactly one source, and the types say so", () => {
    it("a spec with two sources, or with bands beside sources, does not compile; at run time it is refused", async () => {
        const s = await serve();
        const url = `${s.url}/s2-red-10m.tif`;
        // @ts-expect-error url and file together
        const both: GeoTiffSpec = {url, file: new ArrayBuffer(8)};
        // @ts-expect-error bands belong to each source of a list
        const listed: GeoTiffSpec = {sources: [{url}], bands: ["red"]};
        // @ts-expect-error a spec needs a source
        const none: GeoTiffSpec = {style: "ndvi"};
        expect(await refusal(GeoTiffTileSetModel.create(both, run))).toMatch(/exactly one source.*url and file/);
        expect(await refusal(GeoTiffTileSetModel.create(listed, run))).toMatch(/bands goes with url or file/);
        expect(await refusal(GeoTiffTileSetModel.create(none, run))).toMatch(/exactly one source/);
    });

    it("terrain and imagery are told apart at compile time", async () => {
        const s = await serve();
        const terrain: GeoTiffTerrainModel = await GeoTiffTileSetModel.create({url: `${s.url}/elevation-3857-float32.tif`, terrain: true}, run);
        const imagery: GeoTiffImageryModel = await GeoTiffTileSetModel.create({url: `${s.url}/s2-red-10m.tif`, bands: ["red"], style: grey("red")}, run);
        // @ts-expect-error terrain has no style to set
        const styled = () => terrain.setStyle(grey("b1"));
        // @ts-expect-error imagery is not made into imagery
        const again = () => imagery.toImagery(grey("red"));
        void [styled, again];
        expect([terrain.isTerrain, imagery.isTerrain]).toEqual([true, false]);
        // Both are the one class: a layer, a list of models, toManifest take either.
        const models: GeoTiffTileSetModel[] = [terrain, imagery];
        expect(models.map((m) => m instanceof GeoTiffTileSetModel)).toEqual([true, true]);
        // Twins of the other kind.
        const coloured = await terrain.toImagery({render: {type: "pseudocolor", band: "b1", stretch: [0, 500], colorMap: "terrain"}});
        expect(coloured.isTerrain).toBe(false);
        const heights = await coloured.toTerrain();
        expect(Array.from(await tileHeights(heights, {level: 0, x: 0, y: 0}))).toEqual(Array.from(await tileHeights(terrain, {level: 0, x: 0, y: 0})));
    });
});

describe("what is true of every source is said once", () => {
    it("defaults apply to the sources that do not say otherwise", async () => {
        const s = await serve();
        const model = await GeoTiffTileSetModel.create({
            sources: [{url: `${s.url}/s2-red-10m.tif`, bands: ["red"]}, {url: `${s.url}/s2-nir-10m.tif`, bands: ["nir"], scale: 2}],
            defaults: {scale: 0.0001, offset: -0.1, resampling: "nearest", access: "none"},
            style: grey("red"),
        }, {...run, requestHeaders: {Authorization: "Bearer app-token"}});
        expect(model.getBands().map((b) => [b.name, b.scale, b.offset, b.resampling])).toEqual([["red", 0.0001, -0.1, "nearest"], ["nir", 2, -0.1, "nearest"]]);
        // access: "none" for all: the application's token went to none of them.
        expect(s.requests.some((r: RecordedRequest) => r.headers.authorization !== undefined)).toBe(false);
    });

    it("bandDescriptions say what a band name means, for listed and for unlisted bands; a source's own word wins", async () => {
        const s = await serve();
        const model = await GeoTiffTileSetModel.create({
            sources: [{url: `${s.url}/s2-red-10m.tif`, bands: ["B04"]}, {url: `${s.url}/s2-nir-10m.tif`, bands: [{name: "B08", title: "its own title"}]}],
            bandDescriptions: {B04: {role: "red", scale: 0.0001, unit: "reflectance"}, B08: {role: "nir", scale: 0.0001, title: "Near infrared"}},
            style: {render: {type: "pseudocolor", expression: "(nir - red) / (nir + red)", stretch: [-1, 1]}},
        }, run);
        expect(model.getBands().map((b) => [b.name, b.role, b.scale, b.unit, b.title])).toEqual([
            ["B04", "red", 0.0001, "reflectance", undefined], ["B08", "nir", 0.0001, undefined, "its own title"]]);
        // A file whose bands are not listed gets its names from the file: what is said of such a name applies too.
        const unlisted = await GeoTiffTileSetModel.create({sources: [{url: `${s.url}/s2-red-10m.tif`}], bandDescriptions: {b1: {role: "red", unit: "dn"}}}, run);
        expect(unlisted.getBands().map((b) => [b.name, b.role, b.unit])).toEqual([["b1", "red", "dn"]]);
    });

    it("a saved model says them once, and opens the same again", async () => {
        const s = await serve();
        const spec: SourcesSpec = {
            sources: [
                {url: `${s.url}/s2-red-10m.tif`, bands: ["red"], period: "2024"}, {url: `${s.url}/s2-nir-10m.tif`, bands: ["nir"], period: "2024"},
                {url: `${s.url}/s2-red-10m.tif`, bands: ["red"], period: "2025"}, {url: `${s.url}/s2-nir-10m.tif`, bands: ["nir"], period: "2025"},
            ],
            defaults: {nodata: 0, crsName: "EPSG:32633"},
            bandDescriptions: {red: {role: "red", scale: 0.0001, offset: -0.1}, nir: {role: "nir", scale: 0.0001, offset: -0.1}},
            combine: "time",
            style: {render: {type: "pseudocolor", expression: "(nir - red) / (nir + red)", stretch: [-1, 1]}},
        };
        const model = await GeoTiffTileSetModel.create(spec, {...run, requestHeaders: {Authorization: "Bearer app-token"}});
        const saved = model.spec;
        expect(saved.defaults).toMatchObject({nodata: 0, crsName: "EPSG:32633"});
        expect(saved.bandDescriptions).toEqual({red: {role: "red", scale: 0.0001, offset: -0.1}, nir: {role: "nir", scale: 0.0001, offset: -0.1}});
        expect(saved.sources.map((x) => [x.bands, x.period])).toEqual([[["red"], "2024"], [["nir"], "2024"], [["red"], "2025"], [["nir"], "2025"]]);
        expect(saved.combine).toBe("time");
        expect(saved.period).toBe("2025");
        expect(JSON.stringify(saved)).not.toContain("app-token");
        // Plain JSON, and a manifest is the same thing in an envelope.
        const manifest = toManifest(model, {title: "Two years"});
        expect(validateManifest(JSON.parse(JSON.stringify(manifest)))).toEqual([]);
        expect(manifest).toMatchObject({type: "ria-geotiff/stack", version: 1, title: "Two years", ...JSON.parse(JSON.stringify(saved))});
        const again = await GeoTiffTileSetModel.create(JSON.parse(JSON.stringify(saved)) as SourcesSpec, run);
        const told = (m: GeoTiffTileSetModel) => m.getBands().map((b) => [b.name, b.period, b.role, b.scale, b.offset]);
        expect(told(again)).toEqual(told(model));
        expect([again.period, again.getPeriods()]).toEqual(["2025", ["2024", "2025"]]);
    });
});

describe("combine: what the sources are to each other, stated", () => {
    it("a list that is something else is refused, with what was found", async () => {
        const s = await serve();
        const red = `${s.url}/s2-red-10m.tif`, nir = `${s.url}/s2-nir-10m.tif`;
        const create = (spec: SourcesSpec) => refusal(GeoTiffTileSetModel.create(spec, run));
        // Two dates of one band without periods: by names alone that is a mosaic in which the first hides the second.
        expect(await create({combine: "time", sources: [{url: red, bands: ["red"]}, {url: red, bands: ["red"]}]}))
            .toMatch(/combine is "time", but 2 of the 2 sources have no period/);
        expect(await create({combine: "time", sources: [{url: red, bands: ["red"], period: "2024"}, {url: nir, bands: ["nir"], period: "2024"}]}))
            .toMatch(/the sources have one period \(2024\): a time series needs at least two/);
        expect(await create({combine: "bands", sources: [{url: red, bands: ["red"]}, {url: red, bands: ["red"]}]}))
            .toMatch(/combine is "bands", but the band "red" is in sources\[0\] and in sources\[1\]/);
        expect(await create({combine: "mosaic", sources: [{url: red, bands: ["red"], period: "2024"}, {url: red, bands: ["red"], period: "2025"}]}))
            .toMatch(/combine is "mosaic", but 2 of the 2 sources have a period/);
        expect(await create({combine: "sideways" as never, sources: [{url: red}]})).toMatch(/combine must be "bands", "mosaic" or "time"/);
    });

    it("a list that is what it says opens, and without combine the names and periods decide as before", async () => {
        const s = await serve();
        const red = `${s.url}/s2-red-10m.tif`, nir = `${s.url}/s2-nir-10m.tif`;
        const names = async (spec: SourcesSpec) => (await GeoTiffTileSetModel.create(spec, run)).getBandNames();
        expect(await names({combine: "bands", sources: [{url: red, bands: ["red"]}, {url: nir, bands: ["nir"]}]})).toEqual(["red", "nir"]);
        expect(await names({combine: "mosaic", sources: [{url: red, bands: ["red"]}, {url: red, bands: ["red"]}]})).toEqual(["red"]);
        expect(await names({combine: "time", sources: [{url: red, bands: ["red"], period: "2024"}, {url: red, bands: ["red"], period: "2025"}]})).toEqual(["red"]);
        expect(await names({sources: [{url: red, bands: ["red"]}, {url: red, bands: ["red"]}]})).toEqual(["red"]);
    });
});

describe("what the library does not know is refused, by name", () => {
    it("an unknown field of the spec, a source, the runtime or its groups", async () => {
        const s = await serve();
        const url = `${s.url}/s2-red-10m.tif`;
        const create = (spec: unknown, runtime: unknown = run) => refusal(GeoTiffTileSetModel.create(spec as GeoTiffSpec, runtime as object));
        expect(await create({url, stile: grey("b1")})).toMatch(/The spec has no property "stile". It may have: url, bands, period, style/);
        expect(await create({sources: [{url, band: ["red"]}]})).toMatch(/sources\[0\] has no property "band"/);
        expect(await create({sources: [{url}], defaults: {period: "2024"}})).toMatch(/The spec's defaults has no property "period"/);
        expect(await create({sources: [{url}], bandDescriptions: {b1: {name: "x"}}})).toMatch(/bandDescriptions.b1 has no property "name"/);
        expect(await create({url}, {pool: null, cashe: {}})).toMatch(/The runtime has no property "cashe"/);
        expect(await create({url}, {pool: null, cache: {tile: 64}})).toMatch(/The runtime's cache has no property "tile". It may have: tiles, bytes, blocks/);
        expect(await create({url}, {pool: null, limits: {reads: 4}})).toMatch(/The runtime's limits has no property "reads"/);
        expect(await create({url, terrain: {heigth: "b1"}})).toMatch(/The spec's terrain has no property "heigth"/);
        expect(s.requests).toHaveLength(0);
    });

    it("what moved since 0.x is refused with where it went", async () => {
        const url = "https://example.test/a.tif";
        const create = (spec: unknown, runtime: unknown = run) => refusal(GeoTiffTileSetModel.create(spec as GeoTiffSpec, runtime as object));
        expect(await create({url, dataType: 1})).toMatch(/The spec has no dataType: it is now terrain: true in the spec/);
        expect(await create({url, elevation: {height: "b1"}})).toMatch(/has no elevation: it is now terrain in the spec/);
        expect(await create({url, cacheSize: 64})).toMatch(/has no cacheSize: it is now cache: \{tiles\} in the runtime/);
        expect(await create({url, maxConcurrentReads: 8})).toMatch(/has no maxConcurrentReads: it is now limits: \{concurrentReads\} in the runtime/);
        expect(await create({url, pool: null}, {})).toMatch(/The spec has no pool: it says how the model is run, and goes in the runtime/);
        expect(await create({url, requestHeaders: {A: "b"}}, {})).toMatch(/The spec has no requestHeaders.*goes in the runtime/);
        expect(await create({sources: [{url, sign: async (u: string) => u}]})).toMatch(/sources\[0\].sign must be the id of a signer: a signing function goes in the runtime/);
        expect(await create({sources: [{url, access: () => null}]})).toMatch(/sources\[0\].access must be "none": a function that decides per request goes in the runtime/);
        expect(validateManifest({type: "ria-geotiff/stack", version: 1, sources: [{url: "a.tif"}], dataType: "elevation", elevation: {}, cacheSize: 64})
            .map((p) => `${p.path}: ${p.message}`)).toEqual([
            'dataType: is no longer part of the format: write "terrain": true for terrain, and nothing for imagery',
            'elevation: is no longer part of the format: write it as "terrain": {"height": ..., "tileSize": ..., "noDataHeight": ...}',
            "cacheSize: is no longer part of the format: memory limits are given when the manifest is opened (the runtime's cache)",
        ]);
    });
});

describe("short forms of a style", () => {
    it("a ready-made style by its id, and a ready-made ramp by its name", async () => {
        const s = await serve();
        const model = await GeoTiffTileSetModel.create({url: `${s.url}/rgb-3857-uint8.tif`, style: "true-color"}, run);
        expect(model.getStyle()!.render).toMatchObject({type: "rgb", red: "red", green: "green", blue: "blue"});
        expect(await model.setStyle({render: {type: "pseudocolor", band: "red", stretch: [0, 255], colorMap: "viridis"}})).toBe("applied");
        const legend = model.getLegend()!;
        expect(legend.kind).toBe("ramp");
        expect(JSON.stringify(model.spec.style)).toContain('"colorMap":"viridis"');   // saved as it was said
        expect(await refusal(GeoTiffTileSetModel.create({url: `${s.url}/rgb-3857-uint8.tif`, style: "truecolour"}, run))).toMatch(/Unknown preset "truecolour". Available: /);
        const unknown = await model.setStyle({render: {type: "pseudocolor", band: "red", colorMap: "virdis" as never}}).catch((e: unknown) => e);
        expect(unknown).toBeInstanceOf(StyleError);
        expect(unknown).toMatchObject({path: "render.colorMap", message: expect.stringContaining('unknown ramp "virdis". Ready-made ramps: ')});
    });

    it("setStyle says whether its style was applied, or overtaken by a later call", async () => {
        const s = await serve();
        const model = await GeoTiffTileSetModel.create({sources: [{url: `${s.url}/s2-red-10m.tif`, bands: ["red"]}, {url: `${s.url}/s2-nir-10m.tif`, bands: ["nir"], lazy: true}],
            style: grey("red")}, run);
        const first = model.setStyle({render: {type: "pseudocolor", band: "nir"}});          // opens a file and reads statistics
        const second = model.setStyle(grey("red"));
        expect(await Promise.all([first, second])).toEqual(["superseded", "applied"]);
        expect(model.getStyle()!.render).toMatchObject({band: "red"});
    });
});

describe("classes are not blended", () => {
    it("a band a style draws as classes, or tests in a mask, is read with nearest neighbour from then on", async () => {
        const s = await serve();
        const sources = [{url: `${s.url}/s2-red-10m.tif`, bands: ["red"]}, {url: `${s.url}/s2-scl-20m.tif`, bands: ["scl"]}];
        const model = await GeoTiffTileSetModel.create({sources, style: grey("red")}, run);
        const how = (m: GeoTiffTileSetModel) => Object.fromEntries(m.getBands().map((b) => [b.name, b.resampling]));
        expect(how(model)).toEqual({red: "bilinear", scl: "bilinear"});
        await model.setStyle({...grey("red"), mask: [{band: "scl", values: [8, 9]}]});
        expect(how(model)).toEqual({red: "bilinear", scl: "nearest"});
        // What the model then reads of the class band are class codes: whole numbers, never a value in between.
        const internals = model as unknown as { sampleBands: (names: string[], lattice: unknown, signal: null, full: boolean) => Promise<Record<string, Float32Array>> };
        const [x0, y0, x1, y1] = model.getDataExtent();
        const n = 97, xs = Float64Array.from({length: n}, (_, i) => x0 + (i + 0.5) * (x1 - x0) / n), ys = Float64Array.from({length: n}, (_, i) => y1 - (i + 0.5) * (y1 - y0) / n);
        const read = await internals.sampleBands(["scl"], {xs, ys, spacingX: (x1 - x0) / n, spacingY: (y1 - y0) / n}, null, true);
        const values = Array.from(read.scl).filter((v) => !Number.isNaN(v));
        expect(values.length).toBeGreaterThan(0);
        expect(values.every((v) => Number.isInteger(v))).toBe(true);
        // A source that says how to resample is taken at its word.
        const told = await GeoTiffTileSetModel.create({sources: [sources[0], {...sources[1], resampling: "bilinear"}],
            style: {...grey("red"), mask: [{band: "scl", values: [8, 9]}]}}, run);
        expect(how(told)).toEqual({red: "bilinear", scl: "bilinear"});
    });
});

describe("one shape of error", () => {
    it("a code, the values of the message, and the standard cause", async () => {
        const s = await serve({"/not-json": "<html>", "/missing.json": {status: 404}});
        const missing = await GeoTiffTileSetModel.create({url: `${s.url}/nothing-here.tif`}, run).catch((e: unknown) => e) as GeoTiffModelError;
        expect(missing).toBeInstanceOf(GeoTiffModelError);
        expect(missing.code).toBe("file.load-failed");
        expect(missing.cause).toBeInstanceOf(Error);                   // what geotiff.js said
        expect(missing).not.toHaveProperty("originalError");
        const notJson = await GeoTiffTileSetModel.create({manifest: `${s.url}/not-json`}, run).catch((e: unknown) => e) as ManifestError;
        expect(notJson).toBeInstanceOf(ManifestError);
        expect([notJson.code, notJson.cause instanceof SyntaxError]).toEqual(["manifest.not-json", true]);
        const notThere = await GeoTiffTileSetModel.create({manifest: `${s.url}/missing.json`}, run).catch((e: unknown) => e) as ManifestError;
        expect(notThere).toBeInstanceOf(ManifestError);
        expect([notThere.code, notThere.params]).toEqual(["manifest.fetch-failed", {status: 404}]);
        const unreachable = await GeoTiffTileSetModel.create({manifest: "http://127.0.0.1:9/m.json"}, run).catch((e: unknown) => e) as ManifestError;
        expect(unreachable).toBeInstanceOf(ManifestError);
        expect([unreachable.code, unreachable.params, unreachable.cause instanceof Error]).toEqual(["manifest.fetch-failed", {}, true]);
        const invalid = await GeoTiffTileSetModel.create({manifest: {type: "ria-geotiff/stack", version: 1} as never}, run).catch((e: unknown) => e) as ManifestError;
        expect([invalid.code, invalid.problems.map((p) => p.path)]).toEqual(["manifest.invalid", ["sources"]]);
    });
});

describe("what a spec says that JSON cannot", () => {
    it("a no-data value of NaN is written as \"nan\", and read back as NaN", async () => {
        const s = await serve();
        const model = await GeoTiffTileSetModel.create({sources: [{url: `${s.url}/s2-red-10m.tif`, bands: ["red"], nodata: "nan"}], style: grey("red")}, run);
        const text = JSON.stringify(model.spec);
        expect(text).toContain('"nodata":"nan"');
        const internals = (m: GeoTiffTileSetModel) => (m as unknown as { _files: { nodata: number | null }[] })._files.map((f) => f.nodata);
        expect(internals(model).map((v) => Number.isNaN(v))).toEqual([true]);
        const again = await GeoTiffTileSetModel.create(JSON.parse(text) as SourcesSpec, run);
        expect(internals(again).map((v) => Number.isNaN(v))).toEqual([true]);
        // Said once for all sources, the same.
        const both = await GeoTiffTileSetModel.create({sources: [{url: `${s.url}/s2-red-10m.tif`, bands: ["red"]}, {url: `${s.url}/s2-nir-10m.tif`, bands: ["nir"]}],
            defaults: {nodata: "nan"}, style: grey("red")}, run);
        expect(internals(both).map((v) => Number.isNaN(v))).toEqual([true, true]);
        expect(both.spec.defaults).toMatchObject({nodata: "nan"});
    });
});

describe("a manifest lists files by http or https URLs", () => {
    it.each(["javascript:alert(1)", "file:///etc/passwd", "data:image/tiff;base64,AAAA", "ftp://example.test/a.tif"])("%s is refused before any request", async (url) => {
        const s = await serve();
        const manifest = {type: "ria-geotiff/stack" as const, version: 1 as const, sources: [{url}]};
        expect(await refusal(GeoTiffTileSetModel.create({manifest, base: `${s.url}/m.json`}, run))).toMatch(/sources\[0\] of the manifest has a [a-z]+ URL: a manifest lists files by http or https URLs/);
        expect(s.requests).toHaveLength(0);
    });
    it("what the application's own resolve returns is the application's", async () => {
        const s = await serve();
        const manifest = {type: "ria-geotiff/stack" as const, version: 1 as const, sources: [{url: "local:red", bands: ["red"]}]};
        const model = await GeoTiffTileSetModel.create({manifest}, {...run, resolve: () => `${s.url}/s2-red-10m.tif`});
        expect(model.getBandNames()).toEqual(["red"]);
    });
});

describe("the runtime", () => {
    it("access: a hook may take its time (a token being renewed), and its failure is the model's", async () => {
        const s = await serve();
        const url = `${s.url}/s2-red-10m.tif`;
        const renew = () => new Promise<string>((resolve) => setTimeout(() => resolve("renewed"), 5));
        const model = await GeoTiffTileSetModel.create({url, bands: ["red"]}, {...run, access: async () => ({requestHeaders: {Authorization: `Bearer ${await renew()}`}})});
        expect(model.getBandNames()).toEqual(["red"]);
        expect(s.requests.length).toBeGreaterThan(0);
        expect(s.requests.every((r: RecordedRequest) => r.headers.authorization === "Bearer renewed")).toBe(true);
        const failed = await GeoTiffTileSetModel.create({url}, {...run, access: () => Promise.reject(new Error("the login expired"))}).catch((e: unknown) => e) as GeoTiffModelError;
        expect(failed).toBeInstanceOf(GeoTiffModelError);
        expect(failed.code).toBe("file.load-failed");
    });

    it("signal: creating is given up, and no more files are opened", async () => {
        const s = await serve();
        const url = `${s.url}/s2-red-10m.tif`;
        const before = new AbortController();
        before.abort();
        expect(await refusal(GeoTiffTileSetModel.create({url}, {...run, signal: before.signal}))).toMatch(/AbortError/);
        expect(s.requests).toHaveLength(0);
        // During: twelve files, two at a time, stopped after the first is open.
        const during = new AbortController();
        const sources = Array.from({length: 12}, () => ({url, bands: ["red"]}));
        const outcome = await refusal(GeoTiffTileSetModel.create({sources}, {...run, signal: during.signal, limits: {concurrentOpens: 2},
            onProgress: () => during.abort()}));
        expect(outcome).toMatch(/AbortError/);
        expect(new Set(s.requests.map((r) => r.url)).size).toBe(1);
        expect(s.requests.length).toBeLessThan(12);
    });

    it("limits and caches are checked before any request", async () => {
        const s = await serve();
        const url = `${s.url}/s2-red-10m.tif`;
        expect(await refusal(GeoTiffTileSetModel.create({url}, {...run, limits: {concurrentOpens: 0}}))).toMatch(/limits.concurrentOpens must be a whole number of at least 1/);
        expect(await refusal(GeoTiffTileSetModel.create({url}, {...run, limits: {concurrentReads: 1.5}}))).toMatch(/whole number of at least 1/);
        expect(await refusal(GeoTiffTileSetModel.create({url}, {...run, cache: {bytes: -1}}))).toMatch(/positive number of MiB/);
        expect(s.requests).toHaveLength(0);
        const model = await GeoTiffTileSetModel.create({url, bands: ["red"]}, {...run, cache: {tiles: 32, bytes: 4, blocks: 8}, limits: {concurrentReads: 2, readSize: 64, statisticsSize: 64}});
        expect(model.getBandNames()).toEqual(["red"]);
    });
});
