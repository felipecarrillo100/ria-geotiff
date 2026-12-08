import {readFileSync} from "node:fs";
import {createServer, type Server} from "node:http";
import type {AddressInfo} from "node:net";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";
import {inflateSync} from "node:zlib";
import {expect} from "vitest";
import {fromArrayBuffer, type GeoTIFF} from "geotiff";
import type {TileCoordinate} from "@luciad/ria/model/tileset/TileCoordinate.js";
import type {TileData} from "@luciad/ria/model/tileset/TileData.js";
import type {GeoTiffTileSetModel} from "../src/index.js";

export const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

export function fixtureBytes(name: string): ArrayBuffer {
    const buf = readFileSync(join(FIXTURES, name));
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

export function openFixture(name: string): Promise<GeoTIFF> {
    return fromArrayBuffer(fixtureBytes(name));
}

/** Promise wrapper around the callback style getTileData. */
export function tileData(model: GeoTiffTileSetModel, tile: TileCoordinate): Promise<TileData> {
    return new Promise((resolve, reject) => {
        model.getTileData(tile, (_t, data) => resolve(data), (_t, error) => reject(error), null);
    });
}

/**
 * Decodes a LuciadElev0 elevation PNG with a standard inflater (node:zlib), independently of the library's encoder,
 * checking every chunk CRC. Returns heights (row 0 = north) with NaN for nodata.
 */
export function decodeElevationPng(png: ArrayBuffer): { width: number; height: number; p: number; q: number; heights: Float64Array } {
    const bytes = new Uint8Array(png);
    const view = new DataView(png);
    expect(Array.from(bytes.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    let i = 8, width = 0, height = 0, p = NaN, q = NaN;
    const idat: Uint8Array[] = [];
    const types: string[] = [];
    while (i < bytes.length) {
        const length = view.getUint32(i);
        const type = String.fromCharCode(...bytes.subarray(i + 4, i + 8));
        types.push(type);
        expect(view.getUint32(i + 8 + length)).toBe(crc32(bytes.subarray(i + 4, i + 8 + length)));
        const body = bytes.subarray(i + 8, i + 8 + length);
        if (type === "IHDR") {
            width = view.getUint32(i + 8);
            height = view.getUint32(i + 12);
            expect([body[8], body[9], body[12]]).toEqual([16, 0, 0]); // 16-bit grayscale, not interlaced
        } else if (type === "IDAT") {
            idat.push(body);
        } else if (type === "biNy") {
            expect(String.fromCharCode(...body.subarray(0, 11))).toBe("LuciadElev0");
            p = view.getFloat64(i + 8 + 11);
            q = view.getFloat64(i + 8 + 19);
        }
        i += 12 + length;
    }
    expect(types).toEqual(["IHDR", "IDAT", "biNy", "IEND"]);
    const raw = inflateSync(Buffer.concat(idat));
    const stride = 1 + 2 * width;
    expect(raw.length).toBe(stride * height);
    const heights = new Float64Array(width * height);
    for (let y = 0; y < height; y++) {
        expect(raw[y * stride]).toBe(0); // filter type None
        for (let x = 0; x < width; x++) {
            const v = raw.readUInt16BE(y * stride + 1 + 2 * x);
            heights[y * width + x] = v === 0 ? NaN : p + (v * (q - p)) / 65535;
        }
    }
    return {width, height, p, q, heights};
}

function crc32(data: Uint8Array): number {
    let crc = 0xffffffff;
    for (const byte of data) {
        crc ^= byte;
        for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    return (crc ^ 0xffffffff) >>> 0;
}

/** Heights of an elevation tile as delivered to LuciadRIA. */
export async function tileHeights(model: GeoTiffTileSetModel, tile: TileCoordinate): Promise<Float64Array> {
    const data = await tileData(model, tile);
    expect(data.mimeType).toBe("image/png");
    return decodeElevationPng(data.data as ArrayBuffer).heights;
}

/** Height quantisation of the LuciadElev0 encoding (0.4 m step): decoded heights are within half a step. */
export const QUANTISATION = 26213.6 / 65535 / 2 + 1e-6;

/** The analytic surface written by make-fixtures.py for elevation-3857-float32.tif. */
export const PLANE_ORIGIN = {x: 1000000, y: 6000000};
export function plane(x: number, y: number): number {
    return 100 + 0.01 * (x - PLANE_ORIGIN.x) - 0.02 * (y - PLANE_ORIGIN.y);
}

export interface RecordedRequest {
    url: string;
    range?: string;
    headers: Record<string, string | string[] | undefined>;
}

/** A document served with a status and content type of its own. */
export interface ServedDocument {
    status?: number;
    body?: string;
    /** Binary content, instead of `body`. */
    bytes?: Uint8Array;
    contentType?: string;
}

/**
 * Minimal static server with HTTP Range support, recording the requests it receives. `files` adds documents by path
 * (text, or a function of the server's own origin, or a {@link ServedDocument}); `/__redirect/<encoded URL>` answers
 * 302 to it. Other paths are read from test/fixtures. `options.ignoreRange` answers 200 with the whole body, as
 * servers without range support do.
 */
export async function startRangeServer(files: Record<string, string | ((origin: string) => string) | ServedDocument> = {},
    options: {
        ignoreRange?: boolean;
        /** Range answers stop at this byte of the file, as a cache in front of a server that compresses 206 answers
         *  cuts them; without `Content-Range` (another origin that does not expose it) unless `keepContentRange`. */
        cutRanges?: number;
        keepContentRange?: boolean;
    } = {}): Promise<{ url: string; requests: RecordedRequest[]; close: () => Promise<void> }> {
    const requests: RecordedRequest[] = [];
    let origin = "";
    const server: Server = createServer((req, res) => {
        const path = (req.url ?? "/").split("?")[0];
        requests.push({url: req.url ?? "", range: req.headers.range, headers: req.headers});
        if (path.startsWith("/__redirect/")) {
            res.writeHead(302, {Location: decodeURIComponent(path.slice("/__redirect/".length))}).end();
            return;
        }
        let body: Buffer;
        let contentType: string | undefined;
        try {
            const doc = files[path];
            if (doc !== undefined && typeof doc === "object") {
                if (doc.status && doc.status >= 400) {
                    res.writeHead(doc.status, {"Content-Type": doc.contentType ?? "text/plain"}).end(doc.body ?? "");
                    return;
                }
                contentType = doc.contentType;
                body = doc.bytes ? Buffer.from(doc.bytes) : Buffer.from(doc.body ?? "");
            } else {
                body = doc !== undefined ? Buffer.from(typeof doc === "function" ? doc(origin) : doc)
                    : readFileSync(join(FIXTURES, decodeURIComponent(path)));
            }
        } catch {
            res.writeHead(404).end();
            return;
        }
        const match = options.ignoreRange ? null : /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
        const type = contentType ? {"Content-Type": contentType} : {};
        if (match && body.length === 0) {
            res.writeHead(416, {"Content-Range": "bytes */0"}).end();
        } else if (match) {
            const start = Number(match[1]);
            const end = Math.min(match[2] ? Number(match[2]) : body.length - 1, body.length - 1);
            const sent = options.cutRanges !== undefined ? Math.min(end, options.cutRanges - 1) : end;
            const range = options.cutRanges === undefined || options.keepContentRange ? {"Content-Range": `bytes ${start}-${end}/${body.length}`} : {};
            res.writeHead(206, {
                ...range,
                "Content-Length": Math.max(0, sent - start + 1),
                "Accept-Ranges": "bytes", ...type,
            });
            res.end(body.subarray(start, Math.max(start, sent + 1)));
        } else {
            res.writeHead(200, {"Content-Length": body.length, ...(options.ignoreRange ? {} : {"Accept-Ranges": "bytes"}), ...type});
            res.end(body);
        }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const {port} = server.address() as AddressInfo;
    origin = `http://127.0.0.1:${port}`;
    return {
        url: origin,
        requests,
        close: () => new Promise((resolve) => server.close(() => resolve())),
    };
}

/**
 * A tiled, uncompressed TIFF whose directories are spread through the file, as some writers place them (each after
 * its image data): a 512 x 512 image in four 256 x 256 tiles, its directory past the first 64 KiB, and a 256 x 256
 * overview whose directory lies more than 4 MiB further. The tiles hold zeros. Not georeferenced.
 */
export function spreadDirectoriesTiff(): Uint8Array {
    const TILE = 256 * 256, GAP = 5 * 1024 * 1024;
    const entries = (width: number, offsets: number[], overview: boolean, arrays: number): [number, number, number, number][] => [
        ...(overview ? [[254, 4, 1, 1] as [number, number, number, number]] : []),
        [256, 4, 1, width], [257, 4, 1, width], [258, 3, 1, 8], [259, 3, 1, 1], [262, 3, 1, 1], [277, 3, 1, 1],
        [322, 3, 1, 256], [323, 3, 1, 256],
        [324, 4, offsets.length, offsets.length === 1 ? offsets[0] : arrays],
        [325, 4, offsets.length, offsets.length === 1 ? TILE : arrays + 4 * offsets.length], [339, 3, 1, 1],
    ];
    const ifdSize = (n: number) => 2 + 12 * n + 4;
    const mainTiles = [8, 8 + TILE, 8 + 2 * TILE, 8 + 3 * TILE];
    const ifd0 = 8 + 4 * TILE;
    const main = entries(512, mainTiles, false, 0);
    const arrays0 = ifd0 + ifdSize(main.length);
    const overviewTile = arrays0 + 32 + GAP;
    const ifd1 = overviewTile + TILE;
    const overview = entries(256, [overviewTile], true, 0);
    const bytes = new Uint8Array(ifd1 + ifdSize(overview.length));
    const view = new DataView(bytes.buffer);
    view.setUint8(0, 0x49); view.setUint8(1, 0x49); view.setUint16(2, 42, true); view.setUint32(4, ifd0, true);
    const write = (at: number, list: [number, number, number, number][], next: number) => {
        view.setUint16(at, list.length, true);
        list.forEach(([tag, type, count, value], i) => {
            const e = at + 2 + 12 * i;
            view.setUint16(e, tag, true); view.setUint16(e + 2, type, true); view.setUint32(e + 4, count, true);
            if (type === 3 && count === 1) view.setUint16(e + 8, value, true); else view.setUint32(e + 8, value, true);
        });
        view.setUint32(at + 2 + 12 * list.length, next, true);
    };
    write(ifd0, entries(512, mainTiles, false, arrays0), ifd1);
    mainTiles.forEach((o, i) => { view.setUint32(arrays0 + 4 * i, o, true); view.setUint32(arrays0 + 16 + 4 * i, TILE, true); });
    write(ifd1, overview, 0);
    return bytes;
}
