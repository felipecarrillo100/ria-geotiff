// The info of a file before opening it: what an application needs to decide (show it, warn, refuse, ask for a
// projection), read from the header only. Facts: the projection as the file states it, a verdict judged with the
// model's own limits, its bands and layout.
import {readFileSync, statSync} from "node:fs";
import {join} from "node:path";
import {afterEach, describe, expect, it} from "vitest";
import {addReference, getReference, parseWellKnownText} from "@luciad/ria/reference/ReferenceProvider.js";
import {GeoTiffTileSetModel} from "../src/index.js";
import {FIXTURES, startRangeServer, tileData} from "./helpers.js";

const UTM33 = `PROJCS["WGS 84 / UTM zone 33N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],
PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],
PARAMETER["central_meridian",15],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],
UNIT["metre",1],AUTHORITY["EPSG","32633"]]`;
try { getReference("EPSG:32633"); } catch { addReference(parseWellKnownText(UTM33), "EPSG:32633"); }

type Server = Awaited<ReturnType<typeof startRangeServer>>;
let server: Server | undefined;
afterEach(async () => { await server?.close(); server = undefined; });
const blob = (name: string) => new Blob([readFileSync(join(FIXTURES, name))]);

describe("the projection, as the file states it", () => {
    it("an EPSG code", async () => {
        const info = await GeoTiffTileSetModel.infoFromFile(blob("big-cog.tif"));
        expect(info.projection).toEqual({epsg: "EPSG:32633", wkt: null});
        expect(info.crsName).toBe("EPSG:32633");
    });

    it("a projection without a code: its GeoKeys, as they are", async () => {
        const info = await GeoTiffTileSetModel.infoFromFile(blob("custom-crs.tif"));
        expect(info.projection.epsg).toBeNull();
        expect(info.projection.wkt).toBeNull();
        expect(info.projection.geoKeys).toMatchObject({ProjectedCSTypeGeoKey: 32767, ProjNatOriginLongGeoKey: 7.123, ProjCoordTransGeoKey: 1});
        expect(info.crsName).toBeNull();
    });

    it("no projection at all", async () => {
        const info = await GeoTiffTileSetModel.infoFromFile(blob("no-crs.tif"));
        expect(info.projection).toEqual({epsg: null, wkt: null});
    });

    it("a .prj: next to the URL, or given with the file, reported as its text", async () => {
        const wkt = 'PROJCS["Custom TM 7.123",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],PARAMETER["central_meridian",7.123],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],UNIT["metre",1]]';
        server = await startRangeServer({"/custom-crs.prj": wkt});
        const fromUrl = await GeoTiffTileSetModel.infoFromURL(`${server.url}/custom-crs.tif`);
        expect(fromUrl.projection.wkt).toBe(wkt);
        const fromFile = await GeoTiffTileSetModel.infoFromFile(blob("custom-crs.tif"), {prj: new Blob([`${wkt}\n`])});
        expect(fromFile.projection.wkt).toBe(wkt);
        // A file that declares its EPSG code: its code, and no .prj text.
        expect((await GeoTiffTileSetModel.infoFromFile(blob("big-cog.tif"), {prj: wkt})).projection).toEqual({epsg: "EPSG:32633", wkt: null});
    });
});

describe("the verdict, judged with the model's limits", () => {
    it("a COG is ok at any size", async () => {
        const info = await GeoTiffTileSetModel.infoFromFile(blob("big-cog.tif"), {limits: {readSize: 4}});
        expect(info.view).toMatchObject({status: "ok", problems: []});
        expect(info.view.worstReadBytes).toBeLessThanOrEqual(2 * 1048576);
    });

    it("a large file without overviews can be shown zoomed in only, and says from which resolution", async () => {
        const info = await GeoTiffTileSetModel.infoFromFile(blob("big-no-overviews.tif"), {limits: {readSize: 40}});
        expect(info.view.status).toBe("zoomed-in-only");
        expect(info.view.coarsestResolution).toBe(80);   // 10 m pixels, 2048-pixel windows of 32 MiB at 80 m
        expect(info.view.problems.map((p) => [p.code, p.params])).toEqual([["view.zoomed-in-only", {resolution: 80}]]);
        // With the default limit, 256 MiB, the same file is ok (zoomed out it reads 128 MiB).
        expect((await GeoTiffTileSetModel.infoFromFile(blob("big-no-overviews.tif"))).view.status).toBe("ok");
    });

    it("a file whose strips alone are over the limit cannot be shown", async () => {
        const info = await GeoTiffTileSetModel.infoFromFile(blob("big-strips.tif"), {limits: {readSize: 4}});
        expect(info.view.status).toBe("too-large");
        expect(info.view.problems[0]).toMatchObject({code: "view.too-large", params: {limit: 4 * 1048576}});
        expect((await GeoTiffTileSetModel.infoFromFile(blob("big-strips.tif"), {limits: {readSize: 16}})).view.status).not.toBe("too-large");
    });

    it("agrees with what the model reads: a level has data exactly where the verdict says", async () => {
        server = await startRangeServer();
        const model = await GeoTiffTileSetModel.create({url: `${server.url}/big-no-overviews.tif`}, {pool: null, limits: {readSize: 40}});
        const view = model.getModelInfo().view;
        expect(view.status).toBe("zoomed-in-only");
        const finest = 10, levels = model.levelCount;
        const seen: string[] = [];
        for (let level = levels - 1; level >= 0; level--) {
            const tile = await tileData(model, {level, x: 0, y: model.getTileRowCount(level)! - 1});
            const rgba = new Uint8Array(tile.data as ArrayBuffer);
            const shown = rgba.some((v, i) => i % 4 === 3 && v !== 0);
            const spacing = finest * 2 ** (levels - 1 - level);
            seen.push(`${spacing} m: ${shown ? "data" : "no data"}`);
        }
        // The verdict: down to 80 m per pixel; coarser, no data (nothing is invented).
        expect(seen).toEqual(["10 m: data", "20 m: data", "40 m: data", "80 m: data", "160 m: no data"]);
        expect(view.coarsestResolution).toBe(80);
    });
});

describe("the rest of what the header says", () => {
    it("bands, layout, size and range requests", async () => {
        server = await startRangeServer();
        const info = await GeoTiffTileSetModel.infoFromURL(`${server.url}/big-cog.tif`);
        expect(info.cog?.isCog).toBe(true);
        expect(info.rangeRequests).toBe(true);
        expect(info.fileSize).toBe(statSync(join(FIXTURES, "big-cog.tif")).size);
        expect(info.compression).toBe("deflate");
        expect(info.colour).toBe("gray");
        expect(info.extent).toEqual([500000, 5000000 - 40960, 540960, 5000000]);
        expect(info.tileMatrix?.map((t) => t.resolution)).toEqual([10, 20, 40, 80, 160]);
        expect(info.fileBands).toEqual([{name: "b1", dataType: "float32", nodata: -9999, scale: 1, offset: 0}]);
    });

    it("a server that ignores range requests is said so", async () => {
        server = await startRangeServer({}, {ignoreRange: true});
        const info = await GeoTiffTileSetModel.infoFromURL(`${server.url}/big-cog.tif`);
        expect(info.rangeRequests).toBe(false);
        expect(info.fileSize).toBe(statSync(join(FIXTURES, "big-cog.tif")).size);
    });

    it("GDAL's band names, units and statistics", async () => {
        const info = await GeoTiffTileSetModel.infoFromFile(blob("monthly-4326-float32.tif"));
        expect(info.fileBands.map((b) => b.name)).toEqual(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]);
        expect(info.fileBands[0]).toMatchObject({dataType: "float32", nodata: -9999});
    });

    it("a model's info holds the same facts", async () => {
        server = await startRangeServer();
        const model = await GeoTiffTileSetModel.create({url: `${server.url}/big-cog.tif`}, {pool: null});
        const fromModel = model.getModelInfo();
        const fromUrl = await GeoTiffTileSetModel.infoFromURL(`${server.url}/big-cog.tif`);
        const keys = Object.keys(fromUrl) as (keyof typeof fromUrl)[];
        const differ = keys.filter((k) => JSON.stringify(fromModel[k]) !== JSON.stringify(fromUrl[k]));
        expect(differ.map((k) => `${k}: ${JSON.stringify(fromModel[k])} / ${JSON.stringify(fromUrl[k])}`)).toEqual([]);
    });

    it("refuses what is not a GeoTIFF", async () => {
        await expect(GeoTiffTileSetModel.infoFromFile(new Blob(["not a tiff"]))).rejects.toMatchObject({code: "file.load-failed"});
    });
});
