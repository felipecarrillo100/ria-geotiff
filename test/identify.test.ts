import {readFileSync} from "node:fs";
import {join} from "node:path";
import {afterEach, describe, expect, it, vi} from "vitest";
import {identifySource, IDENTIFY_PROBE_BYTES, probeCog, type IdentifiedSource} from "../src/index.js";
import {FIXTURES, startRangeServer} from "./helpers.js";

type Server = Awaited<ReturnType<typeof startRangeServer>>;
let servers: Server[] = [];
async function serve(...args: Parameters<typeof startRangeServer>) {
    const s = await startRangeServer(...args);
    servers.push(s);
    return s;
}
afterEach(async () => {
    await Promise.all(servers.map((s) => s.close()));
    servers = [];
});

function expectKind<K extends IdentifiedSource["kind"]>(found: IdentifiedSource, kind: K): Extract<IdentifiedSource, { kind: K }> {
    expect(found.kind, JSON.stringify(found).slice(0, 300)).toBe(kind);
    return found as Extract<IdentifiedSource, { kind: K }>;
}

describe("identifySource", () => {
    it("recognises a GeoTIFF with one range request, without reading further", async () => {
        const s = await serve();
        const found = expectKind(await identifySource(`${s.url}/rgb-3857-uint8.tif`), "geotiff");
        expect(found.url).toBe(`${s.url}/rgb-3857-uint8.tif`);
        expect(found.bigTiff).toBe(false);
        expect(s.requests).toHaveLength(1);
        expect(s.requests[0].range).toBe(`bytes=0-${IDENTIFY_PROBE_BYTES - 1}`);
    });

    it("recognises a manifest and reports its problems instead of throwing", async () => {
        const s = await serve({"/broken.json": JSON.stringify({type: "ria-geotiff/stack", version: 2, sources: []})});
        const good = expectKind(await identifySource(`${s.url}/manifest-s2.json`), "manifest");
        expect(good.problems).toEqual([]);
        expect(good.manifest.title).toBe("Red and NIR sample");
        const bad = expectKind(await identifySource(`${s.url}/broken.json`), "manifest");
        expect(bad.problems.map((p) => p.path)).toEqual(expect.arrayContaining(["version", "sources"]));
    });

    it("reports an unreachable server as CORS or network failure", async () => {
        const s = await serve();
        const url = s.url;
        await s.close();
        servers = [];
        const found = expectKind(await identifySource(`${url}/x.tif`), "unknown");
        expect(found.reason).toBe("the server does not allow this page to read it (CORS), or it is unreachable");
    });

    it("sends credentials to the URL's origin, shows the URL without parameters, and applies rewriteUrl", async () => {
        const s = await serve();
        const found = await identifySource(`${s.url}/rgb-3857-uint8.tif`, {requestHeaders: {Authorization: "Bearer t"}, requestParameters: {token: "t0k"}});
        expect(found.url).toBe(`${s.url}/rgb-3857-uint8.tif`);
        expect(s.requests[0].headers.authorization).toBe("Bearer t");
        expect(s.requests[0].url).toContain("token=t0k");
        const kinds: string[] = [];
        await identifySource(`${s.url}/rgb-3857-uint8.tif`, {access: (_u, kind) => { kinds.push(kind); return null; },
            rewriteUrl: (u) => u.replace("rgb-3857-uint8", "gray-3857-uint16")});
        expect(kinds).toEqual(["source"]);
        expect(s.requests[1].url).toBe("/gray-3857-uint16.tif");
    });

    it("reads Blobs and Files, and rejects invalid arguments and aborts", async () => {
        const tif = readFileSync(join(FIXTURES, "s2-red-10m.tif"));
        const blob = new Blob([tif]);
        const found = expectKind(await identifySource(blob), "geotiff");
        expect(found.file).toBe(blob);
        expect(found.url).toBeUndefined();
        const manifest = new Blob([readFileSync(join(FIXTURES, "manifest-s2.json"))], {type: "application/json"});
        expectKind(await identifySource(manifest), "manifest");
        await expect(identifySource("")).rejects.toBeInstanceOf(RangeError);
        await expect(identifySource(42 as unknown as string)).rejects.toBeInstanceOf(RangeError);
        await expect(identifySource("relative/path.tif")).rejects.toBeInstanceOf(RangeError);
        const s = await serve();
        const controller = new AbortController();
        controller.abort(new Error("stopped"));
        await expect(identifySource(`${s.url}/rgb-3857-uint8.tif`, {signal: controller.signal})).rejects.toThrow("stopped");
    });
});

describe("identifySource: JSON that is not a manifest is handed to the application", () => {
    const feature = (id: string) => ({type: "Feature", stac_version: "1.0.0", id, geometry: null, properties: {}, assets: {data: {href: "data.tif"}}});

    it("works with a server that ignores Range (200 with the whole file)", async () => {
        const s = await serve({}, {ignoreRange: true});
        expectKind(await identifySource(`${s.url}/s2-red-10m.tif`), "geotiff");
        const big = JSON.stringify({type: "FeatureCollection", features: Array.from({length: 600}, (_, i) => feature(`item-${i}`))});
        expect(big.length).toBeGreaterThan(IDENTIFY_PROBE_BYTES);
        const s2 = await serve({"/big.json": big}, {ignoreRange: true});
        const found = expectKind(await identifySource(`${s2.url}/big.json`), "json");
        expect((found.document as { features: unknown[] }).features).toHaveLength(600);
        expect(s2.requests).toHaveLength(1);   // the rest of the same body, no second request
    });

    it("reads a JSON document larger than the probe with a second plain GET, and gives it as it was read", async () => {
        const doc = {type: "FeatureCollection", features: Array.from({length: 600}, (_, i) => feature(`item-${i}`)), links: [{rel: "next", href: "big.json?page=2"}]};
        const s = await serve({"/big.json": JSON.stringify(doc)});
        const found = expectKind(await identifySource(`${s.url}/big.json`), "json");
        expect(found.url).toBe(`${s.url}/big.json`);
        expect(found.document).toEqual(doc);   // untouched: links and hrefs are the reader's to resolve
        expect(s.requests.map((r) => r.range)).toEqual([`bytes=0-${IDENTIFY_PROBE_BYTES - 1}`, undefined]);
    });

    it("does not judge other JSON: a catalog, a GeoJSON feature, an array", async () => {
        const s = await serve({
            "/catalog.json": JSON.stringify({type: "Catalog", stac_version: "1.0.0", id: "c", links: []}),
            "/other.json": JSON.stringify({name: "something else"}),
            "/list.json": JSON.stringify([1, 2, 3]),
        });
        expect(expectKind(await identifySource(`${s.url}/catalog.json`), "json").document).toMatchObject({type: "Catalog", id: "c"});
        expect(expectKind(await identifySource(`${s.url}/other.json`), "json").document).toEqual({name: "something else"});
        expect(expectKind(await identifySource(`${s.url}/list.json`), "json").document).toEqual([1, 2, 3]);
        const file = new Blob([JSON.stringify({type: "Feature", properties: {}, geometry: null})]);
        expect(expectKind(await identifySource(file), "json").file).toBe(file);
    });

    it("explains what it cannot open: HTTP status, HTML, broken JSON, empty bodies", async () => {
        const s = await serve({
            "/secret.tif": {status: 403, body: "Forbidden"},
            "/page": {body: "<!DOCTYPE html><html><body>Hello</body></html>", contentType: "text/html"},
            "/broken.json": "{\"type\": ",
            "/empty": "",
            "/text": "hello world",
        });
        const forbidden = expectKind(await identifySource(`${s.url}/secret.tif`), "unknown");
        expect(forbidden.status).toBe(403);
        expect(forbidden.reason).toMatch(/403.*credentials/);
        expect(expectKind(await identifySource(`${s.url}/missing.tif`), "unknown").reason).toMatch(/404/);
        expect(expectKind(await identifySource(`${s.url}/page`), "unknown").reason).toMatch(/HTML page/);
        expect(expectKind(await identifySource(`${s.url}/broken.json`), "unknown").reason).toMatch(/cannot be parsed/);
        expect(expectKind(await identifySource(`${s.url}/empty`), "unknown").reason).toMatch(/empty/);
        expect(expectKind(await identifySource(`${s.url}/text`), "unknown").reason).toMatch(/neither a TIFF nor JSON/);
    });
});

// MapEvolution's report (1.1.1): behind `serve`, which compresses 206 answers, Chrome's cache answered the probe with
// the document cut at its compressed size, and on another origin Content-Range is not readable.
describe("identifySource and probeCog: partial answers cut short on the way", () => {
    const manifest = readFileSync(join(FIXTURES, "manifest-s2.json"), "utf8");

    it("never lets the browser cache answer or keep the probes", async () => {
        const s = await serve();
        const spy = vi.spyOn(globalThis, "fetch");
        try {
            await identifySource(`${s.url}/big-cog.tif`);
            await probeCog(`${s.url}/big-cog.tif`);
            expect(spy.mock.calls.length).toBeGreaterThanOrEqual(2);
            for (const [, init] of spy.mock.calls) expect(init?.cache).toBe("no-store");
        } finally {
            spy.mockRestore();
        }
    });

    it("reads a manifest once more, whole, when the probe's JSON was cut where the page cannot see it", async () => {
        const s = await serve({"/m.json": manifest}, {cutRanges: 100});
        const found = expectKind(await identifySource(`${s.url}/m.json`), "manifest");
        expect(found.manifest.title).toBe("Red and NIR sample");
        expect(s.requests.map((r) => r.range)).toEqual([`bytes=0-${IDENTIFY_PROBE_BYTES - 1}`, undefined]);
    });

    it("says what may have happened when the whole document does not parse either", async () => {
        const s = await serve({"/broken.json": "{\"type\": \"ria-geotiff/stack\", "}, {cutRanges: 10});
        const found = expectKind(await identifySource(`${s.url}/broken.json`), "unknown");
        expect(found.reason).toMatch(/cannot be parsed.*compresses partial answers/);
        expect(s.requests).toHaveLength(2);
    });

    it("keeps one request for broken JSON when the answer shows it is complete", async () => {
        const s = await serve({"/broken.json": "{\"type\": "});
        const found = expectKind(await identifySource(`${s.url}/broken.json`), "unknown");
        expect(found.reason).toMatch(/cannot be parsed/);
        expect(found.reason).not.toMatch(/compresses/);
        expect(s.requests).toHaveLength(1);
    });

    it("says a GeoTIFF header was cut instead of misreading it, when the answer shows the file's size", async () => {
        const s = await serve({}, {cutRanges: 1000, keepContentRange: true});
        const probe = await probeCog(`${s.url}/big-cog.tif`);
        expect(probe.isCog).toBe(false);
        expect(probe.reasons[0]).toMatch(/answered 1000 of the 65536 bytes asked for at 0.*compresses partial answers/);
        const found = expectKind(await identifySource(`${s.url}/big-cog.tif`), "geotiff");
        expect(found.cog.reasons[0]).toMatch(/compresses partial answers/);
        // Uncut, the same file is a COG.
        const whole = await serve();
        expect((await probeCog(`${whole.url}/big-cog.tif`)).isCog).toBe(true);
    });
});
