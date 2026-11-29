// Reading the files of a tile: a fixed number at a time, and a request that does not get through is never passed
// off as "no data here": the read is tried again, a little later each time, and the tile waits and comes whole.
// Only when the requests keep failing through every try is the area no data, and that is reported.
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {RasterDataType} from "@luciad/ria/model/tileset/RasterDataType.js";
import {GeoTiffTileSetModel, type GeoTiffReadError} from "../src/index.js";
import {startRangeServer, tileData, tileHeights} from "./helpers.js";

type Server = Awaited<ReturnType<typeof startRangeServer>>;
let servers: Server[] = [];
async function serve() {
    const s = await startRangeServer();
    servers.push(s);
    return s;
}
const delays = GeoTiffTileSetModel.readRetryDelays;
beforeEach(() => {
    GeoTiffTileSetModel.readRetryDelays = [1, 1, 1, 1];      // four further tries, a millisecond apart
});
afterEach(async () => {
    GeoTiffTileSetModel.readRetryDelays = delays;
    await Promise.all(servers.map((s) => s.close()));
    servers = [];
});

/** What geotiff.js throws when the requests of a read fail. */
const requestFailed = () => Object.assign(new Error("Request failed"), {name: "AggregateError"});
type Image = { readRasters: (...args: unknown[]) => Promise<unknown> };
const imagesOf = (model: GeoTiffTileSetModel) => (model as unknown as { _files: { images: Image[] }[] })._files.flatMap((f) => f.images);
/** Makes the reads of a model fail `times` times (each image counted on its own), as a request that does not get through. */
function failReads(model: GeoTiffTileSetModel, times: number): { restore: () => void; failed: () => number } {
    let failed = 0;
    const originals = imagesOf(model).map((image) => {
        const original = image.readRasters;
        let left = times;
        image.readRasters = (...args: unknown[]) => (left-- > 0 ? (failed++, Promise.reject(requestFailed())) : original.apply(image, args));
        return () => { image.readRasters = original; };
    });
    return {restore: () => originals.forEach((r) => r()), failed: () => failed};
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("a read whose request does not get through", () => {
    const dem = (s: Server, extra = {}) => GeoTiffTileSetModel.create({url: `${s.url}/elevation-3857-float32.tif`, bands: ["height"],
        dataType: RasterDataType.ELEVATION, pool: null, ...extra});

    it("is tried again until it does: the tile waits, and comes whole", async () => {
        const s = await serve();
        const reference = await dem(s), model = await dem(s);
        const tile = {level: model.levelCount - 1, x: 0, y: 0};
        const expected = await tileHeights(reference, tile);
        const errors: GeoTiffReadError[] = [];
        model.addReadErrorListener((e) => errors.push(e));
        const broken = failReads(model, 3);
        const heights = await tileHeights(model, tile);
        expect(broken.failed()).toBe(3);
        expect(Array.from(heights)).toEqual(Array.from(expected));
        // Said once, as trouble that is being dealt with; never as no data.
        expect(errors.map((e) => e.recovery)).toEqual(["retry"]);
        expect(errors[0].message).toMatch(/Cannot read image \d of .*\(Request failed\); trying again/);
    });

    it("that never does, through every try: its area is no data, and that is said", async () => {
        const s = await serve();
        const reference = await dem(s);
        const errors: GeoTiffReadError[] = [];
        const model = await dem(s, {onReadError: (e: GeoTiffReadError) => errors.push(e)});
        const tile = {level: model.levelCount - 1, x: 0, y: 0};
        const expected = await tileHeights(reference, tile);
        const broken = failReads(model, Infinity);
        const heights = await tileHeights(model, tile);
        expect(broken.failed()).toBe(5);                                       // the read and its four further tries
        expect(Array.from(heights).every((h) => Number.isNaN(h))).toBe(true);
        expect(Array.from(expected).some((h) => !Number.isNaN(h))).toBe(true);
        expect(errors.map((e) => e.recovery)).toEqual(["retry", "nodata"]);
    });

    it("is not confused with a damaged file, which is not tried again", async () => {
        const s = await serve();
        const errors: GeoTiffReadError[] = [];
        const model = await dem(s, {onReadError: (e: GeoTiffReadError) => errors.push(e)});
        let reads = 0;
        for (const image of imagesOf(model)) image.readRasters = () => { reads++; return Promise.reject(new RangeError("Offset is outside the bounds of the DataView")); };
        await tileHeights(model, {level: model.levelCount - 1, x: 0, y: 0});
        expect(reads).toBe(1);
        expect(errors.map((e) => e.recovery)).toEqual(["nodata"]);
    });

    it("of imagery behaves the same", async () => {
        const s = await serve();
        const style = {render: {type: "pseudocolor" as const, band: "grey", stretch: [0, 65535] as [number, number]}};
        const open = (onReadError?: (e: GeoTiffReadError) => void) => GeoTiffTileSetModel.create({url: `${s.url}/gray-3857-uint16.tif`, bands: ["grey"], pool: null, style,
            ...(onReadError ? {onReadError} : {})});
        const picture = async (model: GeoTiffTileSetModel) => Array.from(new Uint8Array((await tileData(model, {level: model.levelCount - 1, x: 0, y: 0})).data as ArrayBuffer));
        const expected = await picture(await open());
        // Fails three times, then gets through: the same picture.
        const errors: GeoTiffReadError[] = [];
        const model = await open((e) => errors.push(e));
        failReads(model, 3);
        expect(await picture(model)).toEqual(expected);
        expect(errors.map((e) => e.recovery)).toEqual(["retry"]);
        // Never gets through: nothing is drawn there, and that is said.
        const lost: GeoTiffReadError[] = [];
        const never = await open((e) => lost.push(e));
        failReads(never, Infinity);
        expect(await picture(never)).not.toEqual(expected);
        expect(lost.map((e) => e.recovery)).toEqual(["retry", "nodata"]);
    });
});

describe("the reads of a tile", () => {
    it("run a fixed number at a time, however many files the tile touches", async () => {
        const s = await serve();
        const sources = Array.from({length: 30}, () => ({url: `${s.url}/elevation-3857-float32-west.tif`, bands: ["height"]}));
        const model = await GeoTiffTileSetModel.create({sources, dataType: RasterDataType.ELEVATION, pool: null, maxConcurrentReads: 4});
        let active = 0, most = 0, reads = 0;
        for (const image of imagesOf(model)) {
            const original = image.readRasters;
            image.readRasters = async (...args: unknown[]) => {
                most = Math.max(most, ++active);
                reads++;
                try { await wait(3); return await original.apply(image, args); } finally { active--; }
            };
        }
        await tileHeights(model, {level: 0, x: 0, y: 0});
        expect(reads).toBeGreaterThanOrEqual(30);
        expect(most).toBe(4);
    });

    it("are preceded by opening the files, reported one by one", async () => {
        const s = await serve();
        const seen: string[] = [];
        await GeoTiffTileSetModel.create({pool: null, dataType: RasterDataType.ELEVATION, onProgress: ({opened, total}) => seen.push(`${opened}/${total}`), sources: [
            {url: `${s.url}/elevation-3857-float32-west.tif`, bands: ["height"]}, {url: `${s.url}/elevation-3857-float32-east.tif`, bands: ["height"]}]});
        expect(seen).toEqual(["1/2", "2/2"]);
    });

    it("refuse a limit that is not a whole number of at least 1", async () => {
        const s = await serve();
        const open = (maxConcurrentReads: number) => GeoTiffTileSetModel.create({url: `${s.url}/elevation-3857-float32.tif`, pool: null, maxConcurrentReads});
        await expect(open(0)).rejects.toThrow(/maxConcurrentReads must be a whole number of at least 1, got 0/);
        await expect(open(2.5)).rejects.toThrow(/maxConcurrentReads must be a whole number of at least 1, got 2.5/);
    });
});
