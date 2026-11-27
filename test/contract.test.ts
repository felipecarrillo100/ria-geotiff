// What a source may say about how and when it is opened: lazily by band or by area, as whom, signed by whom, and
// with statistics known beforehand. The fields a catalog library fills in; none of them needs a catalog.
import {afterEach, describe, expect, it} from "vitest";
import {RasterDataType} from "@luciad/ria/model/tileset/RasterDataType.js";
import {addReference, parseWellKnownText} from "@luciad/ria/reference/ReferenceProvider.js";
import {ColorMapError, ExpressionError, GeoTiffModelError, GeoTiffTileSetModel, ManifestError, RiaGeoTiffError, StyleError, compileExpression, statisticsFromSummary, toManifest, validateManifest, type GeoTiffSource, type UrlSigner} from "../src/index.js";
import {startRangeServer, tileData, tileHeights, type RecordedRequest} from "./helpers.js";

addReference(parseWellKnownText(`PROJCS["WGS 84 / UTM zone 33N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],
PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],
PARAMETER["central_meridian",15],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],
UNIT["metre",1],AUTHORITY["EPSG","32633"]]`), "EPSG:32633");

type Server = Awaited<ReturnType<typeof startRangeServer>>;
let servers: Server[] = [];
async function serve() {
    const s = await startRangeServer();
    servers.push(s);
    return s;
}
afterEach(async () => {
    await Promise.all(servers.map((s) => s.close()));
    servers = [];
});
const files = (s: Server) => [...new Set(s.requests.map((r) => r.url.split("?")[0]))].sort();
const ndvi = {render: {type: "pseudocolor" as const, expression: "(nir - red) / (nir + red)", stretch: [-1, 1] as [number, number]}};
const grey = (band: string) => ({render: {type: "pseudocolor" as const, band, stretch: [0, 1] as [number, number]}});

describe("lazy sources: opened when a style first reads their bands", () => {
    it("does not request a lazy file until a style, a twin or getValuesAt needs one of its bands", async () => {
        const s = await serve();
        const model = await GeoTiffTileSetModel.create({pool: null, style: grey("red"), sources: [
            {url: `${s.url}/s2-red-10m.tif`, bands: [{name: "red", role: "red"}]},
            {url: `${s.url}/s2-nir-10m.tif`, bands: [{name: "nir", title: "Near infrared", dataType: "uint16"}], lazy: true},
        ]});
        expect(files(s)).toEqual(["/s2-red-10m.tif"]);
        // Its bands are known all the same: a style may name them, a band table lists them.
        expect(model.getBandNames()).toEqual(["red", "nir"]);
        expect(model.describeBands().map((b) => [b.name, b.opened, b.title, b.dataType])).toEqual([["red", true, undefined, "uint16"], ["nir", false, "Near infrared", "uint16"]]);
        expect(model.getBands().map((b) => b.name)).toEqual(["red"]);
        await model.setStyle(ndvi);
        expect(files(s)).toEqual(["/s2-nir-10m.tif", "/s2-red-10m.tif"]);
        expect(model.getBands().map((b) => b.name)).toEqual(["red", "nir"]);
        expect(model.describeBands().every((b) => b.opened)).toBe(true);
    });

    it("opens it once for a model and its twins", async () => {
        const s = await serve();
        const model = await GeoTiffTileSetModel.create({pool: null, style: grey("red"), sources: [
            {url: `${s.url}/s2-red-10m.tif`, bands: ["red"]}, {url: `${s.url}/s2-nir-10m.tif`, bands: ["nir"], lazy: true}]});
        const [a, b] = await Promise.all([model.withStyle(ndvi), model.withStyle(grey("nir"))]);
        const headers = s.requests.filter((r) => r.url.startsWith("/s2-nir-10m.tif") && /bytes=0-/.test(String(r.headers.range ?? "")));
        expect(headers).toHaveLength(1);
        expect(a.getBands().map((x) => x.name)).toEqual(b.getBands().map((x) => x.name));
    });

    it("refuses lazy sources that cannot work, saying why", async () => {
        const s = await serve();
        const red = {url: `${s.url}/s2-red-10m.tif`, bands: ["red"]}, nir = {url: `${s.url}/s2-nir-10m.tif`, bands: ["nir"]};
        const fail = (sources: GeoTiffSource[]) => GeoTiffTileSetModel.create({pool: null, sources});
        await expect(fail([red, {url: nir.url, lazy: true}])).rejects.toThrow(/sources\[1\] is lazy and has no bands: name its bands/);
        await expect(fail([{...red, lazy: true}, {...nir, lazy: true}])).rejects.toThrow(/Every source is lazy: at least one must be opened when the model is created/);
        await expect(fail([red, {...nir, lazy: "yes" as never}])).rejects.toThrow(/sources\[1\]\.lazy must be true or false/);
        await expect(fail([red, {...nir, lazy: true, extent: [0, 0, 0, 1]}])).rejects.toThrow(/sources\[1\]\.extent must be \[minX, minY, maxX, maxY\]/);
        await expect(fail([red, {...nir, lazy: true, resolution: -1}])).rejects.toThrow(/sources\[1\]\.resolution must be a pixel size above 0/);
        await expect(fail([red, {...nir, access: "all" as never}])).rejects.toThrow(/sources\[1\]\.access must be "none" or a function/);
    });

    it("writes sources that are not open yet to a manifest, in their order, and opens them from it", async () => {
        const s = await serve();
        const model = await GeoTiffTileSetModel.create({pool: null, style: grey("red"), sources: [
            {url: `${s.url}/s2-nir-10m.tif`, bands: [{name: "nir", role: "nir"}], lazy: true},
            {url: `${s.url}/s2-red-10m.tif`, bands: ["red"]},
        ]});
        const manifest = toManifest(model);
        expect(validateManifest(manifest)).toEqual([]);
        expect(manifest.sources!.map((x) => [x.url.split("/").pop(), x.lazy ?? false])).toEqual([["s2-nir-10m.tif", true], ["s2-red-10m.tif", false]]);
        expect(manifest.sources![0].bands).toEqual([{name: "nir", role: "nir"}]);
        const again = await GeoTiffTileSetModel.create({manifest, pool: null});
        expect(again.getBandNames()).toEqual(["nir", "red"]);
        expect(again.getBands().map((b) => b.name)).toEqual(["red"]);
        await again.setStyle(ndvi);
        expect(again.getBands().map((b) => b.name).sort()).toEqual(["nir", "red"]);
    });
});

describe("lazy sources with an extent: opened when the map needs their area", () => {
    // Two halves of one DEM, west and east: the east half says where it is and waits.
    const halves = (s: Server, extra: Partial<GeoTiffSource> = {}): GeoTiffSource[] => [
        {url: `${s.url}/elevation-3857-float32-west.tif`, bands: ["height"]},
        {url: `${s.url}/elevation-3857-float32-east.tif`, bands: ["height"], lazy: true, ...extra},
    ];

    it("covers the declared area without opening the file, and opens it for the first tile there", async () => {
        const s = await serve();
        const whole = await GeoTiffTileSetModel.create({url: `${s.url}/elevation-3857-float32.tif`, bands: ["height"], dataType: RasterDataType.ELEVATION, pool: null});
        // Where the east half is, and how fine: what a catalog would say (the file's extent and pixel size).
        const [minX, minY, maxX, maxY] = whole.getDataExtent();
        const east: [number, number, number, number] = [(minX + maxX) / 2, minY, maxX, maxY];
        const resolution = whole.getBands()[0].resolution;
        s.requests.length = 0;

        const mosaic = await GeoTiffTileSetModel.create({sources: halves(s, {extent: east, resolution}), dataType: RasterDataType.ELEVATION, pool: null});
        expect(files(s)).toEqual(["/elevation-3857-float32-west.tif"]);
        // The model is as large and as deep as the whole DEM.
        expect(mosaic.getDataExtent()).toEqual(whole.getDataExtent());
        expect(mosaic.levelCount).toBe(whole.levelCount);
        expect(mosaic.getBands()[0].locations).toHaveLength(1);

        // A tile of the west: the east stays closed. A tile of the east: it opens, and the heights are the DEM's.
        const level = mosaic.levelCount - 1, columns = mosaic.getTileColumnCount(level)!;
        await tileHeights(mosaic, {level, x: 0, y: 0});
        expect(files(s)).toEqual(["/elevation-3857-float32-west.tif"]);
        const x = columns - 1;
        const heights = await tileHeights(mosaic, {level, x, y: 0});
        expect(files(s)).toEqual(["/elevation-3857-float32-east.tif", "/elevation-3857-float32-west.tif"]);
        expect(mosaic.getBands()[0].locations).toHaveLength(2);
        const expected = await tileHeights(whole, {level, x, y: 0});
        expect(Array.from(heights.slice(0, 50))).toEqual(Array.from(expected.slice(0, 50)));
    });

    it("opens it for a point asked with getValuesAt, and not for statistics", async () => {
        const s = await serve();
        const whole = await GeoTiffTileSetModel.create({url: `${s.url}/elevation-3857-float32.tif`, bands: ["height"], pool: null});
        const [minX, minY, maxX, maxY] = whole.getDataExtent();
        const east: [number, number, number, number] = [(minX + maxX) / 2, minY, maxX, maxY];
        s.requests.length = 0;
        // Imagery with a percentile stretch: its statistics are read from the files that are open.
        const model = await GeoTiffTileSetModel.create({sources: halves(s, {extent: east}), pool: null,
            style: {render: {type: "pseudocolor", band: "height", stretch: {type: "percentile", low: 2, high: 98}}}});
        expect(files(s)).toEqual(["/elevation-3857-float32-west.tif"]);
        const point: [number, number] = [minX + (maxX - minX) * 0.75, (minY + maxY) / 2];
        const values = await model.getValuesAt(...point);
        expect(files(s)).toEqual(["/elevation-3857-float32-east.tif", "/elevation-3857-float32-west.tif"]);
        expect(values!.bands.height).toBeCloseTo((await whole.getValuesAt(...point))!.bands.height, 3);
    });
});

describe("access: who a source's requests are sent as", () => {
    const TOKEN = "s3cret-token";
    const headers = {Authorization: `Bearer ${TOKEN}`};
    const carries = (r: RecordedRequest) => r.headers.authorization !== undefined || r.url.includes(TOKEN);

    it('sends nothing of the model\'s to a source that says access: "none", not even its own options', async () => {
        const s = await serve();
        const model = await GeoTiffTileSetModel.create({pool: null, requestHeaders: headers, requestParameters: {token: TOKEN}, style: ndvi, sources: [
            {url: `${s.url}/s2-red-10m.tif`, bands: ["red"]},
            {url: `${s.url}/s2-nir-10m.tif`, bands: ["nir"], access: "none", requestHeaders: {Authorization: "Bearer other"}},
        ]});
        await tileData(model, {level: 0, x: 0, y: 0});
        const red = s.requests.filter((r) => r.url.startsWith("/s2-red")), nir = s.requests.filter((r) => r.url.startsWith("/s2-nir"));
        expect(red.length > 0 && red.every(carries)).toBe(true);
        expect(nir.length > 0 && !nir.some((r) => r.headers.authorization !== undefined || r.url.includes("token="))).toBe(true);
        // A manifest keeps the rule, never the secret.
        const manifest = toManifest(model);
        expect(manifest.sources![1].access).toBe("none");
        expect(JSON.stringify(manifest)).not.toContain(TOKEN);
    });

    it("asks a source's own hook before every request, for storage with a token of its own", async () => {
        const s = await serve();
        let token = "storage-1";
        const asked: string[] = [];
        const model = await GeoTiffTileSetModel.create({pool: null, requestHeaders: headers, style: grey("nir"), sources: [
            {url: `${s.url}/s2-nir-10m.tif`, bands: ["nir"], access: (url, kind) => { asked.push(`${kind} ${url.pathname}`); return {requestHeaders: {Authorization: `Bearer ${token}`}}; }},
        ]});
        // The hook's options go with the request, the model's do not; the hook is asked for every request.
        expect(s.requests.length > 0 && s.requests.every((r) => r.headers.authorization === "Bearer storage-1")).toBe(true);
        expect(asked[0]).toBe("file /s2-nir-10m.tif");
        expect(asked.length).toBeGreaterThanOrEqual(s.requests.length);
        token = "storage-2";
        expect(model.getBandNames()).toEqual(["nir"]);
    });
});

describe("signers", () => {
    it("signs nothing by default, a matching URL with a signer given, and a source that names a signer by its id", async () => {
        const s = await serve();
        const url = `${s.url}/s2-red-10m.tif`;
        const signed = (): string[] => [...new Set(s.requests.map((r) => r.url.split("?")[1] ?? ""))];
        await GeoTiffTileSetModel.create({url, pool: null});
        expect(signed()).toEqual([""]);

        s.requests.length = 0;
        const matching: UrlSigner = {id: "by-host", matches: (u) => u.includes("s2-red"), sign: async (u) => `${u}?sig=host`};
        await GeoTiffTileSetModel.create({url, pool: null, signers: [matching]});
        expect(signed()).toEqual(["sig=host"]);

        // Named by id: used even though it does not say the URL is its own; the id is what a manifest writes.
        s.requests.length = 0;
        const named: UrlSigner = {id: "storage", matches: () => false, sign: async (u) => `${u}?sig=named`};
        const model = await GeoTiffTileSetModel.create({sources: [{url, bands: ["red"], sign: "storage"}], pool: null, signers: [matching, named]});
        expect(signed()).toEqual(["sig=named"]);
        expect(toManifest(model).sources![0]).toMatchObject({sign: "storage"});
        expect(JSON.stringify(toManifest(model))).not.toContain("sig=");

        await expect(GeoTiffTileSetModel.create({sources: [{url, sign: "nobody"}], pool: null, signers: [matching]}))
            .rejects.toThrow(/is to be signed by "nobody", but signers has only by-host: pass that signer in the signers option/);
    });
});

describe("statistics known beforehand", () => {
    it("draws a percentile stretch without reading a sample of the data", async () => {
        const s = await serve();
        const url = `${s.url}/s2-red-10m.tif`;
        const stretch = {type: "percentile" as const, low: 2, high: 98};
        // Without statistics: the model reads a sample when it is created.
        const sampled = await GeoTiffTileSetModel.create({url, bands: ["red"], pool: null, style: {render: {type: "pseudocolor", band: "red", stretch}}});
        expect(sampled.getStatistics()[0]?.declared).toBeUndefined();

        s.requests.length = 0;
        const sample = sampled.getStatistics()[0]!, scale = sampled.getBands()[0].scale, offset = sampled.getBands()[0].offset;
        const raw = (v: number) => (v - offset) / scale;
        const declared = await GeoTiffTileSetModel.create({url, pool: null, style: {render: {type: "pseudocolor", band: "red", stretch}},
            bands: [{name: "red", statistics: {minimum: raw(sample.min), maximum: raw(sample.max), mean: raw(sample.mean), stddev: sample.std / scale}}]});
        const stats = declared.getStatistics()[0]!;
        expect(stats.declared).toBe(true);
        expect([stats.min, stats.max]).toEqual([expect.closeTo(sample.min, 6), expect.closeTo(sample.max, 6)]);
        const [range] = declared.getResolvedStretches();
        expect(range.fromStatistics).toBe(true);
        expect(range.min).toBeGreaterThanOrEqual(sample.min);
        expect(range.max).toBeLessThanOrEqual(sample.max);
        expect(declared.getBands()[0].statistics).toMatchObject({minimum: raw(sample.min)});

        // Asked for: read from the data, and no longer the declared ones.
        await declared.computeStatistics();
        expect(declared.getStatistics()[0]!.declared).toBeUndefined();
    });

    it("makes statistics from a summary: the range, a bell curve around the mean, or a given histogram", () => {
        const range = statisticsFromSummary({minimum: 0, maximum: 100})!;
        expect([range.min, range.max, range.mean, range.declared]).toEqual([0, 100, 50, true]);
        const bell = statisticsFromSummary({minimum: 0, maximum: 10000, mean: 1200, stddev: 600}, 0.0001, -0.1)!;
        expect([bell.min, bell.max]).toEqual([expect.closeTo(-0.1, 9), expect.closeTo(0.9, 9)]);
        expect(bell.mean).toBeCloseTo(0.02, 9);
        expect(bell.std).toBeCloseTo(0.06, 9);
        const given = statisticsFromSummary({minimum: 0, maximum: 4, histogram: {min: 0, max: 4, counts: [1, 0, 0, 9]}})!;
        expect(given.histogram.counts).toEqual([1, 0, 0, 9]);
        expect(given.count).toBe(10);
        expect(statisticsFromSummary({minimum: Number.NaN, maximum: 1})).toBeNull();
    });
});

describe("a band whose files are all lazy by area", () => {
    it("has statistics from one of its files, and no data where none of them is", async () => {
        const s = await serve();
        const probe = await GeoTiffTileSetModel.create({url: `${s.url}/s2-red-10m.tif`, pool: null});
        const extent = [...probe.getDataExtent()] as [number, number, number, number];
        const width = extent[2] - extent[0];
        const far: [number, number, number, number] = [extent[0] + 10 * width, extent[1], extent[2] + 10 * width, extent[3]];
        s.requests.length = 0;
        const model = await GeoTiffTileSetModel.create({pool: null, style: grey("red"), sources: [
            {url: `${s.url}/s2-red-10m.tif`, bands: ["red"]},
            {url: `${s.url}/s2-nir-10m.tif`, bands: ["nir"], lazy: true, extent},
            {url: `${s.url}/far/s2-nir-10m.tif`, bands: ["nir"], lazy: true, extent: far},
        ]});
        expect(files(s)).toEqual(["/s2-red-10m.tif"]);
        // A stretch from statistics needs data: one nir file is opened for it, not all of them.
        await model.setStyle({render: {type: "pseudocolor", expression: "(nir - red) / (nir + red)"}});
        expect(files(s)).toEqual(["/s2-nir-10m.tif", "/s2-red-10m.tif"]);
        expect(model.getStatistics()[0]).toMatchObject({min: expect.any(Number), max: expect.any(Number)});
        // A band that is declared but has no file at a place gives no data there, not an error.
        const only = await GeoTiffTileSetModel.create({pool: null, style: grey("red"), sources: [
            {url: `${s.url}/s2-red-10m.tif`, bands: ["red"]}, {url: `${s.url}/far/s2-nir-10m.tif`, bands: ["nir"], lazy: true, extent: far}]});
        const [x, y] = [(extent[0] + extent[2]) / 2, (extent[1] + extent[3]) / 2];
        const values = (await only.getValuesAt(x, y, {bands: ["nir", "red"]}))!.bands;
        expect(Number.isNaN(values.nir)).toBe(true);
        expect(values.red).toBeGreaterThan(0);
    });
});

describe("error codes: what an application translates", () => {
    it("gives every library error a stable code and the values of its message", async () => {
        const s = await serve();
        const url = `${s.url}/s2-red-10m.tif`;
        const style = await GeoTiffTileSetModel.create({url, pool: null, bands: ["red"], style: grey("nir")}).catch((e: unknown) => e);
        expect(style).toBeInstanceOf(StyleError);
        expect(style).toMatchObject({code: "style.invalid", params: {path: "render.band"}});
        expect((style as StyleError).problems[0]).toMatchObject({code: "style.invalid", path: "render.band", severity: "error"});

        let expression: unknown;
        try { compileExpression("red +", ["red"]); } catch (e) { expression = e; }
        expect(expression).toBeInstanceOf(ExpressionError);
        expect(expression).toMatchObject({code: "expression.invalid", params: {position: expect.any(Number)}});

        const manifest = await GeoTiffTileSetModel.create({manifest: {type: "ria-geotiff-stack", version: 1, inputs: []} as never}).catch((e: unknown) => e);
        expect(manifest).toBeInstanceOf(ManifestError);
        expect((manifest as ManifestError).code).toBe("manifest.invalid");
        expect((manifest as ManifestError).problems.every((p) => p.code === "manifest.invalid")).toBe(true);

        const missing = await GeoTiffTileSetModel.create({url: `${s.url}/nothing-here.tif`, pool: null}).catch((e: unknown) => e);
        expect(missing).toBeInstanceOf(GeoTiffModelError);
        expect((missing as GeoTiffModelError).code).toBe("file.load-failed");

        // In JSON: the code and the params beside the message; details() leaves them out.
        const json = (style as RiaGeoTiffError).toJSON();
        expect(json).toMatchObject({name: "StyleError", code: "style.invalid", params: {path: "render.band"}, message: expect.any(String)});
        expect((style as RiaGeoTiffError).details()).not.toHaveProperty("code");
        expect(new RiaGeoTiffError("x")).toMatchObject({code: "geotiff.error", params: {}});
        expect(new ColorMapError("empty", "stops")).toMatchObject({code: "colormap.invalid", params: {path: "stops"}});
    });
});
