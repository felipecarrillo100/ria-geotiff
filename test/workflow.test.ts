/**
 * Workflow details an application meets: one error shape, the COG check inside identifySource, requests reported
 * without secrets, the reference resolver and dispose.
 */
import {afterEach, describe, expect, it, vi} from "vitest";
import {
    ColorMapError, ExpressionError, GeoTiffModelError, GeoTiffTileSetModel, identifySource, ManifestError, parseExpression, readManifest,
    resolveRamp, RiaGeoTiffError, StyleError, compileStyle, type RiaGeoTiffRequest,
} from "../src/index.js";
import {startRangeServer, tileData} from "./helpers.js";

type Server = Awaited<ReturnType<typeof startRangeServer>>;
let servers: Server[] = [];
afterEach(async () => {
    await Promise.all(servers.map((s) => s.close()));
    servers = [];
    vi.unstubAllGlobals();
});
async function serve() {
    const s = await startRangeServer();
    servers.push(s);
    return s;
}

describe("one error shape", () => {
    it("makes every library error a RiaGeoTiffError with problems, details and JSON", async () => {
        const style = (() => { try { compileStyle({render: {type: "pseudocolor", band: "nir"}}, ["red"]); } catch (e) { return e; } })();
        const expression = (() => { try { parseExpression("(nir - red"); } catch (e) { return e; } })();
        const ramp = (() => { try { resolveRamp({stops: []} as never); } catch (e) { return e; } })();
        const manifest = await readManifest({type: "ria-geotiff/stack", version: 2} as never).catch((e: unknown) => e);
        const model = new GeoTiffModelError("unknown", "UnknownIdentifier", {identifier: "EPSG:25832"});
        for (const [error, kind] of [[style, StyleError], [expression, ExpressionError], [ramp, ColorMapError], [manifest, ManifestError],
            [model, GeoTiffModelError]] as const) {
            expect(error).toBeInstanceOf(kind);
            expect(error).toBeInstanceOf(RiaGeoTiffError);
            expect(Array.isArray((error as RiaGeoTiffError).problems)).toBe(true);
        }
        const path = (style as StyleError).path;
        expect((style as StyleError).problems).toEqual([{code: "style.invalid", path, severity: "error", message: expect.stringContaining('unknown band "nir"')}]);
        expect((style as StyleError).details()).toEqual({path});
        expect((manifest as ManifestError).problems).toContainEqual({code: "manifest.invalid", path: "version", severity: "error", message: "must be 1"});
        expect(model.details()).toEqual({cause: "UnknownIdentifier", identifier: "EPSG:25832"});
        expect(JSON.parse(JSON.stringify(model))).toEqual({name: "GeoTiffModelError", code: "reference.unknown", params: {identifier: "EPSG:25832"},
            message: "unknown", problems: [], cause: "UnknownIdentifier", identifier: "EPSG:25832"});
    });
});

describe("onRequest", () => {
    it("reports every request without secrets", async () => {
        const s = await serve();
        const seen: RiaGeoTiffRequest[] = [];
        const onRequest = (r: RiaGeoTiffRequest) => seen.push(r);
        await identifySource(`${s.url}/rgb-3857-uint8.tif`, {requestParameters: {token: "secret"}, onRequest});
        expect(seen).toEqual([expect.objectContaining({url: `${s.url}/rgb-3857-uint8.tif`, kind: "source", method: "GET", range: "bytes=0-65535", status: 206})]);
        seen.length = 0;
        const model = await GeoTiffTileSetModel.create({url: `${s.url}/not-cog-strips.tif`, requestParameters: {token: "secret"}, onRequest, pool: null});
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.every((r) => r.kind === "file" && !r.url.includes("secret") && typeof r.ms === "number")).toBe(true);
        expect(model.getBands()[0].locations[0].isCog).toBe(false);
    });
});

describe("identifySource checks COGs from the same bytes", () => {
    it("reports cog on kind geotiff, with one request for a small file", async () => {
        const s = await serve();
        const cog = await identifySource(`${s.url}/rgb-3857-uint8.tif`);
        expect(cog.kind).toBe("geotiff");
        if (cog.kind !== "geotiff") return;
        expect(cog.cog).toMatchObject({isCog: true, reasons: []});
        expect(s.requests).toHaveLength(1);
        const strips = await identifySource(`${s.url}/not-cog-strips.tif`);
        expect(strips.kind === "geotiff" && strips.cog.isCog).toBe(false);
        expect(strips.kind === "geotiff" && strips.cog.checks.tiled).toBe(false);
    });
});



// ------------------------------------------------------------------------------------------- medium findings 7–15

const UTM33N = `PROJCS["WGS 84 / UTM zone 33N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],
PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],
PARAMETER["central_meridian",15],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],
UNIT["metre",1],AUTHORITY["EPSG","32633"]]`;




describe("model: terrain flag, dispose, reference resolver", () => {
    it("resolves an unknown reference through resolveReference, once", async () => {
        const s = await serve();
        const asked: string[] = [];
        const resolveReference = async (identifier: string) => { asked.push(identifier); return identifier === "EPSG:32633" ? UTM33N : null; };
        const model = await GeoTiffTileSetModel.create({url: `${s.url}/s2-red-10m.tif`, resolveReference, pool: null});
        expect(model.reference.identifier).toBe("EPSG:32633");
        await GeoTiffTileSetModel.create({url: `${s.url}/s2-nir-10m.tif`, resolveReference, pool: null});
        expect(asked).toEqual(["EPSG:32633"]);   // registered: the second model needs no definition
        expect(model.isElevation).toBe(false);
        expect((await model.asElevation()).isElevation).toBe(true);
    });

    it("does not call resolveReference for a reference LuciadRIA knows", async () => {
        const s = await serve();
        const error = await GeoTiffTileSetModel.create({url: `${s.url}/s2-scl-20m.tif`, reference: undefined,
            resolveReference: async () => { throw new Error("offline"); }, pool: null}).catch((e: unknown) => e);
        // s2-scl is in EPSG:32633 too, registered by the previous test: no call, no error.
        expect(error).toBeInstanceOf(GeoTiffTileSetModel);
    });

    it("delivers no tiles after dispose, and frees shared data with the last twin", async () => {
        const s = await serve();
        const model = await GeoTiffTileSetModel.create({url: `${s.url}/rgb-3857-uint8.tif`, pool: null,
            style: {render: {type: "pseudocolor", band: "b1", stretch: [0, 255]}}});
        const twin = await model.withStyle({render: {type: "pseudocolor", band: "b2", stretch: [0, 255]}});
        await tileData(model, {level: 0, x: 0, y: 0});
        const shared = (model as unknown as { _shared: { entries: Map<string, unknown> } })._shared;
        expect(shared.entries.size).toBeGreaterThan(0);
        model.dispose();
        model.dispose();
        await expect(tileData(model, {level: 0, x: 0, y: 0})).rejects.toThrow("disposed");
        expect(shared.entries.size).toBeGreaterThan(0);   // the twin still uses them
        await tileData(twin, {level: 0, x: 0, y: 0});
        twin.dispose();
        expect(shared.entries.size).toBe(0);
    });
});

// ------------------------------------------------------------------------------------------- low findings 16–21

