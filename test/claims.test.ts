// The claims of the API review that nobody had re-checked (docs/api-review.md, marked R). Each test here failed
// before its fix; the claims that could not be made to fail have no test and are listed in the changelog.
import {afterEach, describe, expect, it} from "vitest";
import {GeoTiffTileSetModel, identifySource, toManifest, type BandStyle} from "../src/index.js";
import {compileExpression, compileStyle, legendOf} from "../src/toolkit.js";
import {accessFetch} from "../src/http.js";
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

describe("COR-8: equality with a band stored in 32 bits", () => {
    it.each(["compiled", "vectorised"] as const)("b == 0.1 is true where the band holds 0.1 (%s)", (mode) => {
        const out = new Float32Array(3);
        compileExpression("b == 0.1", ["b"], mode)({b: Float32Array.of(0.1, 0.2, 0.1)}, 3, out);
        expect(Array.from(out)).toEqual([1, 0, 1]);
        compileExpression("b != 0.1", ["b"], mode)({b: Float32Array.of(0.1, 0.2, 0.1)}, 3, out);
        expect(Array.from(out)).toEqual([0, 1, 0]);
    });
    it("a mask by values hides the pixels that hold such a value", () => {
        const style = compileStyle({render: {type: "pseudocolor", band: "b", stretch: [0, 1]}, mask: [{band: "b", values: [0.1]}]}, ["b"]);
        const px = new Uint32Array(style.render({b: Float32Array.of(0.1, 0.5)}, 2, [null]).buffer);
        expect(px[0]).toBe(0);
        expect(px[1]).not.toBe(0);
    });
});

describe("COR-9: gamma on a colour ramp", () => {
    const style = (gamma?: number): BandStyle => ({render: {type: "pseudocolor", band: "b", stretch: [0, 1000], ...(gamma ? {gamma} : {}),
        colorMap: {stops: [{position: 0, color: "#000000"}, {position: 0.5, color: "#808080"}, {position: 1, color: "#ffffff"}]}}});
    it("the legend says which value is drawn at each stop", () => {
        const legend = legendOf(compileStyle(style(2), ["b"]), [null]);
        if (legend.kind !== "ramp") throw new Error("a ramp legend");
        // With gamma 2 the middle of the ramp is drawn at a quarter of the range: position = (t)^(1/2).
        expect(legend.stops.map((s) => Math.round(s.value))).toEqual([0, 250, 1000]);
        const plain = legendOf(compileStyle(style(), ["b"]), [null]);
        if (plain.kind !== "ramp") throw new Error("a ramp legend");
        expect(plain.stops.map((s) => Math.round(s.value))).toEqual([0, 500, 1000]);
    });
});

describe("COR-10: a stretch that says nothing usable", () => {
    const withStretch = (stretch: unknown) => () => compileStyle({render: {type: "pseudocolor", band: "b", stretch}} as unknown as BandStyle, ["b"]);
    it.each([
        ["a type that does not exist", {type: "percentil", low: 2, high: 98}],
        ["low above high", {type: "percentile", low: 98, high: 2}],
        ["percentages outside 0..100", {type: "percentile", low: -5, high: 120}],
        ["a fixed range that is empty", {type: "fixed", min: 5, max: 5}],
        ["a pair that runs backwards", [10, 0]],
        ["a pair that is not numbers", ["a", "b"]],
        ["a standard deviation count below zero", {type: "stddev", n: -1}],
    ])("is refused: %s", (_, stretch) => {
        expect(withStretch(stretch)).toThrow(/stretch/);
    });
    it.each([[[0, 1]], [{type: "percentile"}], [{type: "percentile", low: 1, high: 99}], [{type: "minmax"}], [{type: "stddev", n: 2}], [{type: "fixed", min: 0, max: 1}]])("is accepted: %j", (stretch) => {
        expect(withStretch(stretch)).not.toThrow();
    });
});

describe("COR-12: headers given as a Headers object", () => {
    it("keep the Range", async () => {
        const s = await serve();
        const response = await accessFetch(`${s.url}/rgb-3857-uint8.tif`, {requestHeaders: {"X-Key": "k"}}, {headers: new Headers({Range: "bytes=0-9"})}, fetch);
        expect(response.status).toBe(206);
        expect(s.requests[0].headers["x-key"]).toBe("k");
    });
});

describe("COR-14: a manifest of a model whose bands have scales of their own", () => {
    it("keeps each band's scale and offset", async () => {
        const s = await serve();
        const model = await GeoTiffTileSetModel.create({ sources: [{url: `${s.url}/rgb-3857-uint8.tif`,
            bands: [{name: "a", scale: 2, offset: 1}, {name: "b", scale: 0.5}, {name: "c"}]}]}, {pool: null});
        expect(model.getBands().map((b) => [b.scale, b.offset])).toEqual([[2, 1], [0.5, 0], [1, 0]]);
        const again = await GeoTiffTileSetModel.create({manifest: JSON.parse(JSON.stringify(toManifest(model)))}, {pool: null});
        expect(again.getBands().map((b) => [b.name, b.scale, b.offset])).toEqual([["a", 2, 1], ["b", 0.5, 0], ["c", 1, 0]]);
    });
});

describe("COR-15: what a channel says", () => {
    it("a band and an expression together are refused, not one of them dropped", () => {
        expect(() => compileStyle({render: {type: "pseudocolor", band: "b", expression: "b * 2"}} as unknown as BandStyle, ["b"])).toThrow(/band or an expression, not both/);
    });
    it("an error in an expression keeps its position", () => {
        const error = (() => { try { compileStyle({render: {type: "pseudocolor", expression: "(b + "}}, ["b"]); } catch (e) { return e; } return null; })() as { path: string; params: Record<string, unknown> };
        expect(error.path).toBe("render.expression");
        expect(error.params).toMatchObject({path: "render.expression", position: 5});
    });
});

describe("COR-16: a source that cannot be identified", () => {
    it("says so when it is the application's rewriteUrl or signer that failed, not CORS", async () => {
        const s = await serve();
        const found = await identifySource(`${s.url}/rgb-3857-uint8.tif`, {rewriteUrl: () => { throw new TypeError("proxy is not defined"); }});
        expect(found.kind).toBe("unknown");
        expect((found as { reason: string }).reason).toMatch(/rewriteUrl or the signer failed: proxy is not defined/);
        expect((found as { reason: string }).reason).not.toMatch(/CORS/);
    });
});
