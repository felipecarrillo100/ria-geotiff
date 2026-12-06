// Reading the files of a tile: a fixed number at a time, and a request that does not get through is never passed
// off as "no data here": the read is tried again, a little later each time, and the tile waits and comes whole.
// Only when the requests keep failing through every try is the area no data, and that is reported.
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {RasterDataType} from "@luciad/ria/model/tileset/RasterDataType.js";
import {GeoTiffTileSetModel, type GeoTiffReadError} from "../src/index.js";
import {AccessClient} from "../src/http.js";
import {noteRequestNotThrough} from "../src/shared.js";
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

/** What geotiff.js throws when the requests of a read fail: it does not say why. */
const requestFailed = () => Object.assign(new Error("Request failed"), {name: "AggregateError"});
type Image = { readRasters: (...args: unknown[]) => Promise<unknown> };
type OpenFile = { tiff: Parameters<typeof noteRequestNotThrough>[0]; images: Image[] };
const filesOf = (model: GeoTiffTileSetModel) => (model as unknown as { _files: OpenFile[] })._files;
const imagesOf = (model: GeoTiffTileSetModel) => filesOf(model).flatMap((f) => f.images);
/**
 * Makes the reads of a model fail `times` times (each image counted on its own), as a request that does not get
 * through: the file's client notes the request (as it does for no answer, or a 503), and geotiff.js rejects the read.
 */
function failReads(model: GeoTiffTileSetModel, times: number): { restore: () => void; failed: () => number } {
    let failed = 0;
    const originals = filesOf(model).flatMap((file) => file.images.map((image) => {
        const original = image.readRasters;
        let left = times;
        image.readRasters = (...args: unknown[]) => {
            if (left-- <= 0) return original.apply(image, args);
            failed++;
            noteRequestNotThrough(file.tiff);
            return Promise.reject(requestFailed());
        };
        return () => { image.readRasters = original; };
    }));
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

    it("is told from an error that only reads like one: a message is not evidence", async () => {
        const s = await serve();
        const errors: GeoTiffReadError[] = [];
        const model = await dem(s, {onReadError: (e: GeoTiffReadError) => errors.push(e)});
        let reads = 0;
        // No request failed: whatever the text says, the file is what is wrong, and waiting does not mend it.
        for (const image of imagesOf(model)) image.readRasters = () => { reads++; return Promise.reject(new Error("Request failed: unsupported compression 512, HTTP 503 timeout")); };
        await tileHeights(model, {level: model.levelCount - 1, x: 0, y: 0});
        expect(reads).toBe(1);
        expect(errors.map((e) => e.recovery)).toEqual(["nodata"]);
    });

    it("is reported again when it happens again, after the file has read in between", async () => {
        const s = await serve();
        const errors: GeoTiffReadError[] = [];
        const model = await dem(s, {onReadError: (e: GeoTiffReadError) => errors.push(e)});
        const last = model.levelCount - 1;
        const first = failReads(model, 2);
        await tileHeights(model, {level: last, x: 0, y: 0});
        first.restore();
        expect(errors.map((e) => e.recovery)).toEqual(["retry"]);
        // A second outage, on another tile of the same file and image.
        failReads(model, 2);
        await tileHeights(model, {level: last, x: 1, y: 0});
        expect(errors.map((e) => e.recovery)).toEqual(["retry", "retry"]);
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

describe("an imagery mosaic", () => {
    it("reads, for a tile, only the files under it, and shows what one file of the whole would", async () => {
        const s = await serve();
        const style = {render: {type: "pseudocolor" as const, band: "h", stretch: [0, 3000] as [number, number]}};
        const whole = await GeoTiffTileSetModel.create({url: `${s.url}/elevation-3857-float32.tif`, bands: ["h"], style, pool: null});
        const mosaic = await GeoTiffTileSetModel.create({
            sources: ["west", "east"].map((half) => ({url: `${s.url}/elevation-3857-float32-${half}.tif`, bands: ["h"]})), style, pool: null,
        });
        const internals = mosaic as unknown as { sampleFile: (...args: unknown[]) => Promise<unknown> };
        const original = internals.sampleFile.bind(mosaic);
        let files = 0;
        internals.sampleFile = (...args) => { files++; return original(...args); };
        const last = mosaic.levelCount - 1;
        const picture = async (model: GeoTiffTileSetModel, x: number, y: number) => Array.from(new Uint8Array((await tileData(model, {level: last, x, y})).data as ArrayBuffer));
        // Every tile of the finest level: under one half, under both (on their border) or beside the data.
        const counts = new Map<number, number>();
        for (let x = 0; x < mosaic.getTileColumnCount(last)!; x++) {
            for (let y = 0; y < mosaic.getTileRowCount(last)!; y++) {
                files = 0;
                const shown = await picture(mosaic, x, y);
                counts.set(files, (counts.get(files) ?? 0) + 1);
                expect(shown).toEqual(await picture(whole, x, y));
                if (files === 0) expect(shown.every((v) => v === 0)).toBe(true);
            }
        }
        expect(counts.get(1) ?? 0).toBeGreaterThan(0);      // before: both files, for every tile
        // The coarsest tile covers both.
        files = 0;
        await tileData(mosaic, {level: 0, x: 0, y: 0});
        expect(files).toBe(2);
    });
});

describe("what the model says and guards", () => {
    it("sources in different references: the error says which source is in which, the largest group first", async () => {
        const s = await serve();
        const error = await GeoTiffTileSetModel.create({
            sources: [{url: `${s.url}/elevation-4326-int16-scaled.tif`}, {url: `${s.url}/elevation-3857-float32-west.tif`}, {url: `${s.url}/elevation-3857-float32-east.tif`}],
            dataType: RasterDataType.ELEVATION, pool: null,
        }).catch((e: unknown) => e) as { cause: string; params: { references: { identifier: string; inputs: number[] }[] } };
        expect(error.cause).toBe("REFERENCE_MISMATCH");
        expect(error.params.references).toEqual([{identifier: "EPSG:3857", inputs: [2, 3]}, {identifier: "EPSG:4326", inputs: [1]}]);
        expect(JSON.stringify(error.params)).not.toContain("http");
    });

    it("two period changes of terrain end on the later one, whichever finishes first", async () => {
        const s = await serve();
        const month = (band: number, period: string) => ({url: `${s.url}/monthly-4326-float32.tif`, bands: [{name: "tavg", band}], period});
        const model = await GeoTiffTileSetModel.create({sources: [month(1, "2024-01"), month(7, "2024-07"), month(12, "2024-12")],
            dataType: RasterDataType.ELEVATION, pool: null});
        expect(model.period).toBe("2024-12");
        const internals = model as unknown as { openBands: (keys: unknown) => Promise<void> };
        const original = internals.openBands.bind(model);
        let calls = 0;
        internals.openBands = (keys) => (calls++ === 0 ? wait(30).then(() => original(keys)) : original(keys));   // the first is the slow one
        await Promise.all([model.setPeriod("2024-01"), model.setPeriod("2024-07")]);
        expect(model.period).toBe("2024-07");
    });

    it("an exception of the host's tile callback is said on the console and goes no further", async () => {
        const s = await serve();
        const model = await GeoTiffTileSetModel.create({url: `${s.url}/rgb-3857-uint8.tif`, pool: null});
        const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const failed = vi.fn();
        model.getTileData({level: 0, x: 0, y: 0}, () => { throw new Error("the host's own bug"); }, failed, null);
        await vi.waitFor(() => expect(said).toHaveBeenCalled());
        expect(String(said.mock.calls[0][0])).toMatch(/callback of tile 0\/0\/0 threw/);
        expect(failed).not.toHaveBeenCalled();
        said.mockRestore();
    });

    it("the client of a file counts the requests that did not get through: a busy server, not a missing file", async () => {
        const s = await startRangeServer({"/busy.tif": {status: 503}, "/late.tif": {status: 429}, "/gone.tif": {status: 404}, "/no.tif": {status: 403}});
        servers.push(s);
        const count = async (path: string) => {
            const client = new AccessClient(`${s.url}${path}`, () => null);
            await client.request({headers: {Range: "bytes=0-9"}});
            return client.notThrough;
        };
        expect(await count("/busy.tif")).toBe(1);
        expect(await count("/late.tif")).toBe(1);
        expect(await count("/gone.tif")).toBe(0);
        expect(await count("/no.tif")).toBe(0);
        expect(await count("/rgb-3857-uint8.tif")).toBe(0);
        // No answer at all.
        const nobody = new AccessClient("http://127.0.0.1:9/x.tif", () => null);
        await expect(nobody.request({})).rejects.toBeDefined();
        expect(nobody.notThrough).toBe(1);
    });
});
