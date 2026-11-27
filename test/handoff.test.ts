// The hand-off, end to end: STAC items, a list of sources made of them, and the model that opens the list.
// The list is made here by a few lines of the application's own (sourcesOf): the library knows no catalog, and
// its tests use no catalog library. Whatever makes the list (by hand, stac-finder, another library) gives the
// model the same thing.
import {afterEach, describe, expect, it} from "vitest";
import {RasterDataType} from "@luciad/ria/model/tileset/RasterDataType.js";
import {addReference, parseWellKnownText} from "@luciad/ria/reference/ReferenceProvider.js";
import {GeoTiffTileSetModel, toManifest, validateManifest, type GeoTiffSource, type UrlSigner} from "../src/index.js";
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
const TIFF = "image/tiff; application=geotiff; profile=cloud-optimized";
const raster = [{scale: 0.0001, offset: -0.1, nodata: 0, data_type: "uint16"}];

/** As much of a STAC item as this test reads. */
interface StacItemJson {
    id: string;
    properties: Record<string, unknown>;
    assets: Record<string, { href: string; type?: string; title?: string; roles?: string[]; "eo:bands"?: { name?: string; common_name?: string }[];
        "raster:bands"?: { scale?: number; offset?: number; nodata?: number; data_type?: string; unit?: string }[] }>;
}

/**
 * What an application writes to open STAC items without a catalog library: one source per GeoTIFF asset, the band
 * named by its asset key with the catalog's common name as its role, the first of `open` opened at once and the
 * rest lazy, the place of the file when the item states it, and `access: "none"` for a URL found in a catalog.
 */
function sourcesOf(items: StacItemJson[], options: { per?: "year"; open?: string[]; assets?: string[]; sign?: string; access?: GeoTiffSource["access"] } = {}): GeoTiffSource[] {
    const period = (item: StacItemJson) => (options.per ? String(item.properties.datetime).slice(0, 4) : undefined);
    const shown = options.per ? items.map(period).sort().at(-1) : undefined;
    return items.flatMap((item, n) => Object.entries(item.assets).filter(([key, a]) => a.type?.startsWith("image/tiff") && (options.assets?.includes(key) ?? true))
        .map(([key, asset], i): GeoTiffSource => {
            const eo = asset["eo:bands"]?.[0], raster = asset["raster:bands"]?.[0];
            const role = eo?.common_name;
            const extent = item.properties["proj:bbox"] as [number, number, number, number] | undefined;
            const wanted = options.open ? options.open.some((name) => name === key || name === role) : i === 0;
            const first = period(item) === shown && n === items.findIndex((other) => period(other) === shown);
            return {
                url: asset.href,
                bands: [{name: key, ...(role ? {role} : {}), ...(eo?.name && eo.name !== key ? {aliases: [eo.name]} : {}), ...(asset.title ? {title: asset.title} : {}),
                    ...(raster?.data_type ? {dataType: raster.data_type} : {}), ...(raster?.unit ? {unit: raster.unit} : {}),
                    ...(raster?.scale !== undefined ? {scale: raster.scale} : {}), ...(raster?.offset !== undefined ? {offset: raster.offset} : {})}],
                ...(period(item) ? {period: period(item)} : {}),
                ...(raster?.nodata !== undefined ? {nodata: raster.nodata} : {}),
                ...(asset.roles?.includes("data") && !eo ? {resampling: "nearest" as const} : {}),   // a class band
                ...(typeof item.properties["proj:code"] === "string" ? {crsName: item.properties["proj:code"]} : {}),
                ...(extent ? {extent} : {}),
                ...(wanted && first ? {} : {lazy: true}),
                ...(options.sign ? {sign: options.sign} : {}),
                access: options.access ?? "none",
            };
        }));
}

/** An item over the Sentinel-2 fixtures, with the asset keys of Earth Search (`red`) or of Planetary Computer (`B04`). */
function s2Item(origin: string, id: string, datetime: string, keys: "meaning" | "codes" = "meaning", properties: Record<string, unknown> = {}): StacItemJson {
    const [red, nir, scl] = keys === "meaning" ? ["red", "nir", "scl"] : ["B04", "B08", "SCL"];
    return {
        type: "Feature", stac_version: "1.0.0", id, collection: "s2", bbox: [15.0, 45.12, 15.03, 45.15], geometry: null, links: [],
        properties: {datetime, "proj:code": "EPSG:32633", ...properties},
        assets: {
            [red]: {href: `${origin}/s2-red-10m.tif`, type: TIFF, title: "Red", "eo:bands": [{name: "B04", common_name: "red"}], "raster:bands": raster},
            [nir]: {href: `${origin}/s2-nir-10m.tif`, type: TIFF, title: "Near infrared", "eo:bands": [{name: "B08", common_name: "nir"}], "raster:bands": raster},
            [scl]: {href: `${origin}/s2-scl-20m.tif`, type: TIFF, roles: ["data"]},
            thumbnail: {href: `${origin}/thumb.jpg`, type: "image/jpeg", roles: ["thumbnail"]},
        },
    } as unknown as StacItemJson;
}
const ndvi = {render: {type: "pseudocolor" as const, expression: "(nir - red) / (nir + red)", stretch: [-1, 1] as [number, number]}};

describe("from STAC items to a model, through a plain list of sources", () => {
    it("opens what is shown first and the rest when a style reads it; a style by roles works on both key styles", async () => {
        for (const keys of ["meaning", "codes"] as const) {
            const s = await serve();
            const sources = sourcesOf([s2Item(s.url, "a", "2024-06-01T10:00:00Z", keys)]);
            const names = keys === "meaning" ? ["red", "nir", "scl"] : ["B04", "B08", "SCL"];
            const model = await GeoTiffTileSetModel.create({sources, pool: null});
            expect(files(s)).toEqual(["/s2-red-10m.tif"]);
            expect(model.getBandNames()).toEqual(names);
            expect(model.describeBands().map((b) => [b.name, b.role, b.opened])).toEqual([[names[0], "red", true], [names[1], "nir", false], [names[2], undefined, false]]);
            // The same style on both: names by meaning find the bands whatever their keys.
            await model.setStyle(ndvi);
            expect(files(s)).toEqual(["/s2-nir-10m.tif", "/s2-red-10m.tif"]);
            expect(model.resolveBand("nir")).toMatchObject({name: names[1]});
            const tile = await tileData(model, {level: 0, x: 0, y: 0});
            expect(tile.data).toBeDefined();
            // Scale and offset of the catalog: reflectance, not raw counts.
            expect(model.getBands()[0]).toMatchObject({scale: 0.0001, offset: -0.1, title: "Red", dataType: "uint16"});
            // Classes are read with nearest neighbour.
            expect(sources[2].resampling).toBe("nearest");
            expect(JSON.parse(JSON.stringify(sources))).toEqual(sources);   // the list is plain JSON
        }
    });

    it("makes a time series of items grouped by period, with a slider's worth of API", async () => {
        const s = await serve();
        const items = [s2Item(s.url, "y24", "2024-06-01T10:00:00Z"), s2Item(s.url, "y25", "2025-06-03T10:00:00Z")];
        const sources = sourcesOf(items, {per: "year", open: ["red", "nir"]});
        const model = await GeoTiffTileSetModel.create({sources, style: ndvi, pool: null});
        expect(model.getPeriods()).toEqual(["2024", "2025"]);
        expect(model.period).toBe("2025");
        expect(model.getBandNames()).toEqual(["red", "nir", "scl"]);
        // The legend speaks as the style does: names, not the bands of one period they mean.
        expect(model.getLegend()).toMatchObject({kind: "ramp", title: "(nir - red) / (nir + red)"});
        const grey = await model.withStyle({render: {type: "pseudocolor", band: "red", stretch: [0, 1]}});
        expect(grey.getLegend()).toMatchObject({title: "red"});
        await model.setPeriod("2024");   // opens that period's files; the style stays
        expect(model.period).toBe("2024");
        expect(model.getStyle()).toMatchObject(ndvi);
        const twin = await model.withPeriod("2025");
        expect([model.period, twin.period]).toEqual(["2024", "2025"]);
    });

    it("never sends the application's token to the files of a catalog, unless a hook says how", async () => {
        const s = await serve();
        const carries = (r: RecordedRequest) => r.headers.authorization !== undefined;
        const requestHeaders = {Authorization: "Bearer catalog-token"};
        const sources = sourcesOf([s2Item(s.url, "a", "2024-06-01T10:00:00Z")]);
        await GeoTiffTileSetModel.create({sources, requestHeaders, pool: null});
        expect(s.requests.length).toBeGreaterThan(0);
        expect(s.requests.some(carries)).toBe(false);
        // The storage has a token of its own: the hook gives it, per request.
        s.requests.length = 0;
        const stored = sourcesOf([s2Item(s.url, "a", "2024-06-01T10:00:00Z")], {access: () => ({requestHeaders: {Authorization: "Bearer storage-token"}})});
        await GeoTiffTileSetModel.create({sources: stored, requestHeaders, pool: null});
        expect(s.requests.every((r) => r.headers.authorization === "Bearer storage-token")).toBe(true);
    });

    it("signs through the signer the source names, given to both sides by the application", async () => {
        const s = await serve();
        const signed: string[] = [];
        const signer: UrlSigner = {
            id: "my-storage", matches: (url) => url.startsWith(s.url),
            sign: async (url) => { signed.push(url); return `${url}?sig=abc`; },
        };
        const sources = sourcesOf([s2Item(s.url, "a", "2024-06-01T10:00:00Z")], {sign: "my-storage"});
        const model = await GeoTiffTileSetModel.create({sources, signers: [signer], pool: null});
        expect(signed).toEqual([`${s.url}/s2-red-10m.tif`]);
        expect(s.requests.every((r) => r.url.includes("sig=abc"))).toBe(true);
        // Without the signer the model says which one is missing.
        await expect(GeoTiffTileSetModel.create({sources, pool: null})).rejects.toThrow(/my-storage/);
        // Saved and opened again: the list is plain JSON.
        const manifest = toManifest(model);
        expect(validateManifest(JSON.parse(JSON.stringify(manifest)))).toEqual([]);
        expect(manifest.sources.map((x) => [x.sign, x.lazy ?? false, x.access])).toEqual([["my-storage", false, "none"], ["my-storage", true, "none"], ["my-storage", true, "none"]]);
        const again = await GeoTiffTileSetModel.create({manifest, signers: [signer], pool: null});
        expect(again.getBandNames()).toEqual(model.getBandNames());
    });

    it("opens the tiles of a mosaic by area when the catalog says where they are", async () => {
        const s = await serve();
        // The place of the fixture, as a catalog would state it.
        const probe = await GeoTiffTileSetModel.create({url: `${s.url}/s2-red-10m.tif`, pool: null});
        const bbox = [...probe.getDataExtent()];
        const width = bbox[2] - bbox[0];
        const far = [bbox[0] + 10 * width, bbox[1], bbox[2] + 10 * width, bbox[3]];
        s.requests.length = 0;
        const items = [s2Item(s.url, "here", "2024-06-01T10:00:00Z", "meaning", {"proj:bbox": bbox}), s2Item(`${s.url}/far`, "there", "2024-06-01T10:00:00Z", "meaning", {"proj:bbox": far})];
        const sources = sourcesOf(items, {assets: ["red"]});
        expect(sources.map((x) => [x.lazy ?? false, x.extent])).toEqual([[false, bbox], [true, far]]);
        const model = await GeoTiffTileSetModel.create({sources, pool: null});
        // The model covers both tiles, and has asked only for the first.
        const all = model.getDataExtent();
        expect(all[2] - all[0]).toBeGreaterThan(10 * width);
        expect(s.requests.some((r) => r.url.includes("/far/"))).toBe(false);
    });

    it("opens an elevation asset as terrain", async () => {
        const s = await serve();
        const dem = {type: "Feature", stac_version: "1.0.0", id: "dem", geometry: null, bbox: [0, 0, 1, 1], links: [], properties: {datetime: "2020-01-01T00:00:00Z"},
            assets: {elevation: {href: `${s.url}/elevation-3857-float32.tif`, type: TIFF, "raster:bands": [{unit: "m", data_type: "float32"}]}}} as unknown as StacItemJson;
        const model = await GeoTiffTileSetModel.create({sources: sourcesOf([dem]), dataType: RasterDataType.ELEVATION, pool: null});
        expect(model.dataType).toBe(RasterDataType.ELEVATION);
        const heights = await tileHeights(model, {level: 0, x: 0, y: 0});
        expect(heights.length).toBeGreaterThan(0);
        expect(model.getBands()[0]).toMatchObject({name: "elevation", unit: "m"});
    });
});
