// What reading a file costs in memory: the blocks geotiff.js decodes, and the reads that are in flight at the same
// time. The fixtures are large in pixels and small on disk (test/fixtures/make-large-fixtures.py); small limits
// stand in for the defaults, so a 4096 x 4096 file behaves here as a file of gigabytes does with 256 MiB.
//
// The measures are taken by wrapping geotiff.js's own functions in the test: the library is not instrumented.
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {GeoTIFFImage} from "geotiff";
import {addReference, getReference, parseWellKnownText} from "@luciad/ria/reference/ReferenceProvider.js";
import {GeoTiffTileSetModel} from "../src/index.js";
import {startRangeServer, tileData} from "./helpers.js";

const UTM33 = `PROJCS["WGS 84 / UTM zone 33N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],
PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],
PARAMETER["central_meridian",15],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],
UNIT["metre",1],AUTHORITY["EPSG","32633"]]`;
try { getReference("EPSG:32633"); } catch { addReference(parseWellKnownText(UTM33), "EPSG:32633"); }

const MiB = 1024 * 1024;

/** What geotiff.js decodes and holds while the model reads: per read, and at the same time. */
interface Measure { blocksPerRead: number[]; peakInFlight: number; reads: number }
let measure: Measure;
const original = {block: GeoTIFFImage.prototype.getTileOrStrip, raster: GeoTIFFImage.prototype.readRasters};
let inFlight = 0;

beforeEach(() => {
    measure = {blocksPerRead: [], peakInFlight: 0, reads: 0};
    inFlight = 0;
    // A read's decoded blocks are counted while it runs; what a read holds is the blocks it decoded.
    GeoTIFFImage.prototype.readRasters = async function (this: GeoTIFFImage, ...args: Parameters<GeoTIFFImage["readRasters"]>) {
        let decoded = 0;
        const image = this as GeoTIFFImage & { getTileOrStrip: typeof original.block };
        const own = image.getTileOrStrip;
        image.getTileOrStrip = async function (this: GeoTIFFImage, ...a: Parameters<typeof original.block>) {
            const block = await original.block.apply(this, a);
            const bytes = (block.data as ArrayBuffer).byteLength;
            decoded += bytes;
            inFlight += bytes;
            measure.peakInFlight = Math.max(measure.peakInFlight, inFlight);
            return block;
        };
        measure.reads++;
        try {
            return await original.raster.apply(this, args);
        } finally {
            image.getTileOrStrip = own;
            inFlight -= decoded;
            measure.blocksPerRead.push(decoded);
        }
    } as GeoTIFFImage["readRasters"];
});
afterEach(() => {
    GeoTIFFImage.prototype.readRasters = original.raster;
});

type Server = Awaited<ReturnType<typeof startRangeServer>>;
let server: Server | undefined;
afterEach(async () => { await server?.close(); server = undefined; });

/** Every tile of `level`, all asked at once (as a map does when it shows that level). */
async function allTiles(model: GeoTiffTileSetModel, level: number): Promise<number> {
    const tiles = [];
    for (let y = 0; y < model.getTileRowCount(level)!; y++) for (let x = 0; x < model.getTileColumnCount(level)!; x++) tiles.push({level, x, y});
    const results = await Promise.allSettled(tiles.map((t) => tileData(model, t)));
    return results.filter((r) => r.status === "fulfilled").length;
}

describe("a COG of any size reads small blocks", () => {
    it("decodes at most a few of its 256 x 256 blocks per tile, at every level", async () => {
        server = await startRangeServer();
        const model = await GeoTiffTileSetModel.create({url: `${server.url}/big-cog.tif`}, {pool: null, limits: {readSize: 4}});
        for (let level = 0; level < model.levelCount; level++) {
            const columns = model.getTileColumnCount(level)!, rows = model.getTileRowCount(level)!;
            await tileData(model, {level, x: Math.floor(columns / 2), y: Math.floor(rows / 2)});
        }
        // A 256 x 256 tile touches at most 4 blocks of 256 x 256 Float32 (256 KiB each).
        expect(Math.max(...measure.blocksPerRead)).toBeLessThanOrEqual(4 * 256 * 1024);
        expect(measure.reads).toBeGreaterThan(3);
    });

    it("keeps little in flight when a whole level is asked at once", async () => {
        server = await startRangeServer();
        const model = await GeoTiffTileSetModel.create({url: `${server.url}/big-cog.tif`}, {pool: null, limits: {readSize: 4}});
        expect(await allTiles(model, 2)).toBe(model.getTileRowCount(2)! * model.getTileColumnCount(2)!);
        expect(measure.peakInFlight).toBeLessThanOrEqual(24 * 4 * 256 * 1024);
    });
});

// Today's behaviour of a plain file, measured. These tests describe the gaps; the steps that close them change
// what they expect.
describe("a large file without overviews, today", () => {
    it("gap 1: the limit is per read, so the reads in flight together decode more than it", async () => {
        server = await startRangeServer();
        const model = await GeoTiffTileSetModel.create({url: `${server.url}/big-no-overviews.tif`}, {pool: null, limits: {readSize: 16}});
        // Level 1: 2 x 2 tiles, each read from the full-resolution image: 2048 x 2048 Float32 = 16 MiB each.
        expect(await allTiles(model, 1)).toBe(4);
        expect(measure.peakInFlight).toBeGreaterThan(16 * MiB);
        console.log(`no overviews, level 1: ${(measure.peakInFlight / MiB).toFixed(0)} MiB in flight with readSize 16 MiB`);
    });

    it("gap 2: the check counts the window, not the strips geotiff.js decodes", async () => {
        server = await startRangeServer();
        const model = await GeoTiffTileSetModel.create({url: `${server.url}/big-strips.tif`}, {pool: null, limits: {readSize: 4}});
        const finest = model.levelCount - 1;
        await tileData(model, {level: finest, x: 0, y: 0});
        // The tile's window is 256 x 256 bytes (64 KiB), under the 4 MiB limit; its strip is 4096 x 2048 = 8 MiB.
        expect(Math.max(...measure.blocksPerRead)).toBe(8 * MiB);
    });
});

describe("the projection a file holds, today", () => {
    it("a projection without an EPSG code is reported as null, and its parameters nowhere", async () => {
        server = await startRangeServer();
        const info = await GeoTiffTileSetModel.infoFromURL(`${server.url}/custom-crs.tif`);
        expect(info.crsName).toBeNull();
        expect(JSON.stringify(info)).not.toContain("7.123");
        const none = await GeoTiffTileSetModel.infoFromURL(`${server.url}/no-crs.tif`);
        expect(none.crsName).toBeNull();
    });
});
