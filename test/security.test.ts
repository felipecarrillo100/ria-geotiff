// What comes from outside (a manifest, a list of sources, an expression tree, a colour, a redirect) is not trusted:
// it cannot send the application's signer to another host, put text into generated code, show a token in a message,
// stall the page or ask for unbounded memory.
import {afterEach, describe, expect, it} from "vitest";
import {GeoTiffTileSetModel, readManifest, validateManifest, type UrlSigner} from "../src/index.js";
import {compileExpression, parseColor, type ExpressionNode} from "../src/toolkit.js";
import {startRangeServer} from "./helpers.js";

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

describe("a signer named by a source", () => {
    it("signs only the URLs it says are its own: a list of sources cannot send it elsewhere", async () => {
        const mine = await serve(), other = await serve();
        const signed: string[] = [];
        const signer: UrlSigner = {id: "my-storage", matches: (url) => url.startsWith(mine.url), sign: async (url) => { signed.push(url); return `${url}?token=SECRET`; }};
        const ok = await GeoTiffTileSetModel.create({sources: [{url: `${mine.url}/rgb-3857-uint8.tif`, sign: "my-storage"}]}, {signers: [signer], pool: null});
        expect(ok.getBandNames()).toHaveLength(3);
        const foreign = GeoTiffTileSetModel.create({sources: [{url: `${other.url}/rgb-3857-uint8.tif?x=1`, sign: "my-storage"}]}, {signers: [signer], pool: null});
        await expect(foreign).rejects.toThrow(/does not sign URLs of/);
        await expect(foreign).rejects.not.toThrow(/x=1/);
        expect(signed).toEqual([`${mine.url}/rgb-3857-uint8.tif`]);
        expect(other.requests).toHaveLength(0);
    });

    it("may sign, when named, more than it takes unprompted: signs(url) says what", async () => {
        const mine = await serve(), other = await serve();
        const signed: string[] = [];
        // Takes no URL by itself (it cannot tell from the URL alone), and says which hosts it signs for when named.
        const signer: UrlSigner = {id: "by-name", matches: () => false, signs: (url) => url.startsWith(mine.url),
            sign: async (url) => { signed.push(url); return `${url}?token=T`; }};
        await GeoTiffTileSetModel.create({url: `${mine.url}/rgb-3857-uint8.tif`}, {signers: [signer], pool: null});
        expect(signed).toEqual([]);
        await GeoTiffTileSetModel.create({sources: [{url: `${mine.url}/rgb-3857-uint8.tif`, sign: "by-name"}]}, {signers: [signer], pool: null});
        expect(signed).toEqual([`${mine.url}/rgb-3857-uint8.tif`]);
        await expect(GeoTiffTileSetModel.create({sources: [{url: `${other.url}/rgb-3857-uint8.tif`, sign: "by-name"}]}, {signers: [signer], pool: null}))
            .rejects.toThrow(/its signs\(url\) says no/);
        expect(other.requests).toHaveLength(0);
    });
});

describe("an expression tree made by hand", () => {
    const bands = ["nir", "red"];
    const band = (name: string): ExpressionNode => ({kind: "band", name});
    const hostile: [string, unknown][] = [
        ["an operator that is code", {kind: "binary", op: "+0);globalThis.__pwned=1;(0+", left: band("nir"), right: band("red")}],
        ["a function that is code", {kind: "call", fn: "abs(1));globalThis.__pwned=1;((x)=>x", args: [band("nir")]}],
        ["a function every object has", {kind: "call", fn: "constructor", args: [band("nir")]}],
        ["an operator every object has", {kind: "binary", op: "toString", left: band("nir"), right: band("red")}],
        ["a unary operator that is code", {kind: "unary", op: "-1);globalThis.__pwned=1;(", arg: band("nir")}],
        ["a number that is text", {kind: "number", value: "1);globalThis.__pwned=1;(1"}],
        ["a wrong number of arguments", {kind: "call", fn: "clamp", args: [band("nir")]}],
        ["an unknown kind", {kind: "code", text: "1"}],
    ];
    for (const mode of ["compiled", "vectorised"] as const) {
        it.each(hostile)(`is refused (${mode}): %s`, (_, tree) => {
            expect(() => compileExpression(tree as ExpressionNode, bands, mode)).toThrow(/Not an expression tree|takes/);
            expect((globalThis as { __pwned?: number }).__pwned).toBeUndefined();
        });
    }
    it("is accepted when it is of the grammar", () => {
        const f = compileExpression({kind: "binary", op: "/", left: {kind: "binary", op: "-", left: band("nir"), right: band("red")}, right: {kind: "number", value: 2}}, bands);
        const out = new Float32Array(1);
        f({nir: Float32Array.of(5), red: Float32Array.of(1)}, 1, out);
        expect(out[0]).toBe(2);
    });
    it("names of every object are not functions or operators in text or arrays either", () => {
        expect(() => compileExpression("constructor(nir)", bands)).toThrow(/Unknown function/);
        expect(() => compileExpression("toString(nir)", bands)).toThrow(/Unknown function/);
        expect(() => compileExpression(["constructor", "nir"], bands)).toThrow(/Unknown operator or function/);
        expect(() => compileExpression(["hasOwnProperty", "nir", "red"], bands)).toThrow(/Unknown operator or function/);
    });
});

describe("a value too large for the output", () => {
    it.each(["compiled", "vectorised"] as const)("is no data, not the top colour (%s)", (mode) => {
        const out = new Float32Array(3);
        compileExpression("exp(nir)", ["nir"], mode)({nir: Float32Array.of(100, 1, 800)}, 3, out);
        expect(Number.isNaN(out[0])).toBe(true);        // e^100 is finite as a double, infinite as stored
        expect(out[1]).toBeCloseTo(Math.E, 5);
        expect(Number.isNaN(out[2])).toBe(true);
    });
});

describe("a message about a redirect", () => {
    it("does not show the token a signer added to the URL", async () => {
        const a = await serve(), b = await serve();
        const url = `${a.url}/__redirect/${encodeURIComponent(`${b.url}/rgb-3857-uint8.tif`)}`;
        const signer: UrlSigner = {matches: (u) => u.startsWith(a.url), sign: async (u) => `${u}?sig=SECRET`};
        const rejected = GeoTiffTileSetModel.create({url}, {signers: [signer], requestHeaders: {Authorization: "Bearer t"}, pool: null});
        await expect(rejected).rejects.toThrow(/withheld/);
        const error = await rejected.catch((e: unknown) => e);
        expect(a.requests.some((r) => r.url.includes("sig=SECRET"))).toBe(true);
        expect(JSON.stringify([String(error), (error as Error).message, String((error as { cause?: unknown }).cause)])).not.toContain("SECRET");
    });
});

describe("a colour", () => {
    it("that is absurdly long is not a colour, and costs no time", () => {
        const t0 = performance.now();
        expect(parseColor(`rgb(${" ".repeat(200000)}`)).toBeUndefined();
        expect(parseColor(`rgb(1${" ".repeat(100000)}2 3)`)).toBeUndefined();
        expect(performance.now() - t0).toBeLessThan(50);
        expect(parseColor("rgba(0, 0, 255, 0.5)")).toEqual({r: 0, g: 0, b: 255, a: 0.5});
    });
});

describe("the numbers of a manifest", () => {
    const manifest = (extra: object) => ({type: "ria-geotiff/stack", version: 1, sources: [{url: "a.tif"}], ...extra});
    it.each([
        ["tileSize", 0.5], ["tileSize", 1e9], ["tileSize", Number.POSITIVE_INFINITY], ["tileSize", -1], ["tileSize", "64"],
        // Memory limits are not a manifest's to set: they belong to whoever opens it.
        ["cacheSize", 64], ["byteCacheSize", 16], ["decodedBlocks", 96], ["statisticsSize", 512], ["credentials", true],
    ])("%s: %s is refused", (key, value) => {
        expect(validateManifest(manifest({[key]: value})).map((p) => p.path)).toContain(key);
    });
    it("reasonable ones pass", () => {
        expect(validateManifest(manifest({tileSize: 256}))).toEqual([]);
    });
});

describe("a manifest read from a URL", () => {
    it("is refused when it is larger than a manifest can be, without reading it all", async () => {
        const big = `{"type":"ria-geotiff/stack","version":1,"sources":[{"url":"a.tif"}],"title":"${"x".repeat(33 * 1024 * 1024)}"}`;
        const s = await serve({"/big.json": big});
        await expect(readManifest(`${s.url}/big.json`)).rejects.toThrow(/larger than 32 MiB/);
    });
});
