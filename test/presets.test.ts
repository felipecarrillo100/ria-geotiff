// presetsFor on the bands of one real item per catalog (test/fixtures/bands-by-catalog.json, from MapEvolution's
// request 5: the bands and roles stac-finder 1.0.0 gives them), and the case rule of findBand.
import {readFileSync} from "node:fs";
import {describe, expect, it} from "vitest";
import {BAND_ROLES} from "../src/index.js";
import {findBand, type BandEntry} from "../src/bands.js";
import {presetsFor, presetStyle, STYLE_PRESETS} from "../src/rs/presets.js";
import {compileStyle} from "../src/toolkit.js";
import {GeoTiffTileSetModel} from "../src/index.js";
import {addReference, parseWellKnownText} from "@luciad/ria/reference/ReferenceProvider.js";
import {openFixture} from "./helpers.js";

// UTM zone 33N is not built into LuciadRIA: register it as an application would.
addReference(parseWellKnownText(`PROJCS["WGS 84 / UTM zone 33N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],
PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],
PARAMETER["central_meridian",15],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],
UNIT["metre",1],AUTHORITY["EPSG","32633"]]`), "EPSG:32633");

type Row = { role?: string; aliases?: string[]; wavelength?: number };
const catalogs = (JSON.parse(readFileSync(new URL("./fixtures/bands-by-catalog.json", import.meta.url), "utf8")) as
    { catalogs: Record<string, { bands: Record<string, Row> }> }).catalogs;

/** The model a catalog's bands make: `give` adds roles (what stac-finder 1.1 gives red-edge bands). */
function modelOf(catalog: string, give: Record<string, string> = {}) {
    const bands = catalogs[catalog].bands;
    return {
        getBandNames: () => Object.keys(bands),
        getRoles: () => Object.entries(bands).flatMap(([name, b]) => (give[name] ?? b.role ? [give[name] ?? b.role!] : [])),
    };
}
const ndre = (model: ReturnType<typeof modelOf>) => presetsFor(model).find((p) => p.id === "ndre");

describe("the red-edge role names", () => {
    it("are in BAND_ROLES: stac-finder writes these strings", () => {
        expect(BAND_ROLES.filter((r) => r.startsWith("rededge"))).toEqual(["rededge", "rededge071", "rededge075", "rededge078"]);
    });
});

describe("NDRE on the real bands of each catalog", () => {
    it("Earth Search: found by its asset key rededge1, as an equivalent", () => {
        const p = ndre(modelOf("es-sentinel-2-l2a"))!;
        expect(p.substituted).toEqual([{wanted: "rededge071", used: "rededge1", kind: "equivalent"}]);
        expect(JSON.stringify(p.style)).toContain("rededge1");
        expect(JSON.stringify(p.style)).not.toContain("rededge071");
        expect(() => compileStyle(p.style, ["nir", "rededge1"])).not.toThrow();
    });

    it("Maxar: its single rededge role is accepted as an equivalent", () => {
        const p = ndre(modelOf("eoapi-maxar-tonga"))!;
        expect(p.substituted).toEqual([{wanted: "rededge071", used: "rededge", kind: "equivalent"}]);
    });

    it("Planetary Computer and HLS S30: offered once the red-edge band has the role rededge071", () => {
        expect(ndre(modelOf("pc-sentinel-2-l2a"))).toBeUndefined();
        expect(ndre(modelOf("pc-hls2-s30"))).toBeUndefined();
        for (const [catalog, band] of [["pc-sentinel-2-l2a", "B05"], ["pc-hls2-s30", "B05"]]) {
            const p = ndre(modelOf(catalog, {[band]: "rededge071"}))!;
            expect(p.substituted).toBeUndefined();
            expect(p).toBe(STYLE_PRESETS.find((x) => x.id === "ndre"));   // nothing replaced: the shared preset
        }
    });

    it("HLS L30 has no red-edge band: not offered", () => {
        expect(ndre(modelOf("pc-hls2-l30"))).toBeUndefined();
    });

    it("presets that need no substitution stay the shared objects", () => {
        for (const p of presetsFor(modelOf("es-sentinel-2-l2a")).filter((x) => x.id !== "ndre")) {
            expect(p).toBe(STYLE_PRESETS.find((x) => x.id === p.id));
        }
    });

    it("the shared NDRE preset is not changed by a substitution", () => {
        const before = JSON.stringify(STYLE_PRESETS.find((p) => p.id === "ndre"));
        ndre(modelOf("es-sentinel-2-l2a"));
        expect(JSON.stringify(STYLE_PRESETS.find((p) => p.id === "ndre"))).toBe(before);
        expect(presetStyle("ndre")).toEqual(STYLE_PRESETS.find((p) => p.id === "ndre")!.style);
    });

    it("an exact name wins over an equivalent", () => {
        const p = presetsFor(["nir", "rededge071", "rededge"]).find((x) => x.id === "ndre")!;
        expect(p.substituted).toBeUndefined();
    });
});

describe("a name in another letter case", () => {
    it("Planetary Computer's SCL offers the scl preset, using SCL", () => {
        const p = presetsFor(modelOf("pc-sentinel-2-l2a")).find((x) => x.id === "scl")!;
        expect(p.substituted).toEqual([{wanted: "scl", used: "SCL", kind: "case"}]);
        expect(JSON.stringify(p.style)).toContain('"band":"SCL"');
    });

    it("is not guessed when two names differ only in case", () => {
        expect(presetsFor(["SCL", "scL"]).some((x) => x.id === "scl")).toBe(false);
    });
});

describe("findBand: letter case is the last resort", () => {
    const entry = (name: string, extra: Partial<BandEntry> = {}): BandEntry => ({key: name, name, aliases: [], ...extra});

    it("finds SCL for scl when it is the only candidate", () => {
        expect(findBand("scl", [entry("SCL"), entry("B04")], null)).toMatchObject({name: "SCL", via: "name"});
        expect(findBand("B04", [entry("red", {aliases: ["b04"]})], null)).toMatchObject({name: "red", via: "alias"});
        expect(findBand("NIR", [entry("B08", {role: "nir"})], null)).toMatchObject({name: "B08", via: "role"});
    });

    it("exact matches come first and several candidates find nothing", () => {
        expect(findBand("scl", [entry("SCL"), entry("scl")], null)).toMatchObject({name: "scl"});
        expect(findBand("scl", [entry("SCL"), entry("Scl")], null)).toBeUndefined();
        expect(findBand("nothing", [entry("SCL")], null)).toBeUndefined();
    });
});

describe("a preset given by its id finds the model's own names", () => {
    const open = async (names: [string, string, string]) => GeoTiffTileSetModel.create({
        sources: [
            {file: await openFixture("s2-red-10m.tif"), bands: [names[0]]},
            {file: await openFixture("s2-nir-10m.tif"), bands: [names[1]]},
            {file: await openFixture("s2-scl-20m.tif"), bands: [names[2]], resampling: "nearest"},
        ], tileSize: 64}, {pool: null});

    it("setStyle('ndre') works on Earth Search's names, and presetStyle(id, mask, model) names them", async () => {
        const model = await open(["rededge1", "nir", "scl"]);
        expect(await model.setStyle("ndre")).toBe("applied");
        expect(JSON.stringify(presetStyle("ndre", undefined, model))).toContain("rededge1");
        expect(JSON.stringify(presetStyle("ndre"))).toContain("rededge071");
    });

    it("withStyle('scl') works on Planetary Computer's SCL, with the shared cloud mask", async () => {
        const model = await open(["red", "nir", "SCL"]);
        const twin = await model.withStyle("scl");
        expect(twin).toBeDefined();
        expect(await model.setStyle(presetStyle("ndvi", {band: "scl", values: [8, 9, 10]}))).toBe("applied");
    });

    it("a preset the bands cannot fit still says which band is missing", async () => {
        const model = await open(["red", "nir", "scl"]);
        await expect(model.setStyle("ndre")).rejects.toThrow(/rededge071/);
    });
});
