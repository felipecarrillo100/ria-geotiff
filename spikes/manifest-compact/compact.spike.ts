// Compact manifests: which values of toManifest's output can be left out with the model still recovered, case by
// case. Every candidate is removed alone, the manifest reopened and compared with the full manifest's model; then
// all the removals that held, together. Then what a compact manifest depends on (fragility).
// Run from the repository root (after sh spikes/manifest-compact/make-data.sh):
//   npx vitest run --config spikes/vitest.config.ts spikes/manifest-compact/compact.spike.ts
import {readFileSync, writeFileSync} from "node:fs";
import {afterAll, it} from "vitest";
import {addReference} from "@luciad/ria/reference/ReferenceProvider.js";
import {parseWellKnownText} from "@luciad/ria/reference/ReferenceProvider.js";
import {GeoTiffTileSetModel, toManifest, validateManifest, type StackManifest} from "../../src/index.js";
import {presetStyle, STYLE_PRESETS} from "../../src/rs/presets.js";
import {startRangeServer, tileData, tileHeights} from "../../test/helpers.js";

// UTM zone 33N (the Sentinel-2 fixtures) is not built into LuciadRIA: registered as an application would.
addReference(parseWellKnownText(`PROJCS["WGS 84 / UTM zone 33N",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],
PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",0],
PARAMETER["central_meridian",15],PARAMETER["scale_factor",0.9996],PARAMETER["false_easting",500000],PARAMETER["false_northing",0],
UNIT["metre",1],AUTHORITY["EPSG","32633"]]`), "EPSG:32633");

const DATA = new URL("./data/", import.meta.url);
const OUT = new URL("./RESULTS.md", import.meta.url);
type Json = any;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

let server: Awaited<ReturnType<typeof startRangeServer>>;
afterAll(async () => server?.close());

// ---------------------------------------------------------------- the cases

type Case = { name: string; what: string; make: (u: (path: string) => string) => Promise<GeoTiffTileSetModel> };
const create = (spec: Json) => GeoTiffTileSetModel.create(spec);
const cases: Case[] = [
    {name: "rgb", what: "plain RGB COG", make: (u) => create({url: u("rgb-3857-uint8.tif")})},
    {name: "gray", what: "one band, UInt16, imagery", make: (u) => create({url: u("gray-3857-uint16.tif")})},
    {name: "palette", what: "a palette file (256 colours)", make: (u) => create({url: u("palette-uint8.tif")})},
    {name: "gdal-names", what: "12 bands named by GDAL descriptions", make: (u) => create({url: u("monthly-4326-float32.tif")})},
    {name: "s2-scaled", what: "a band with nodata, scale and offset in the file", make: (u) => create({url: u("s2-red-10m.tif")})},
    {name: "terrain", what: "elevation, terrain: true", make: (u) => create({url: u("elevation-3857-float32.tif"), terrain: true})},
    {name: "terrain-given", what: "elevation, height, tileSize given equal to the defaults", make: async (u) => {
        const probe = await create({url: u("elevation-3857-float32.tif"), terrain: true});
        return create({url: u("elevation-3857-float32.tif"), terrain: {height: probe.getTerrain()!.height, tileSize: probe.getTerrain()!.tileSize}});
    }},
    {name: "terrain-options", what: "elevation, a noDataHeight and another tileSize", make: (u) =>
        create({url: u("elevation-3857-float32.tif"), terrain: {noDataHeight: 0, tileSize: 32}})},
    {name: "terrain-mosaic", what: "elevation from two tiles", make: (u) =>
        create({sources: [{url: u("elevation-3857-float32-west.tif")}, {url: u("elevation-3857-float32-east.tif")}], combine: "mosaic", terrain: true})},
    {name: "rgb-mosaic", what: "an RGB mosaic of two tiles", make: (u) =>
        create({sources: [{url: u("data/rgb-west.tif")}, {url: u("data/rgb-east.tif")}], combine: "mosaic"})},
    {name: "stack", what: "two files as bands (names needed), default style", make: (u) =>
        create({sources: [{url: u("s2-red-10m.tif"), bands: ["red"]}, {url: u("s2-nir-10m.tif"), bands: ["nir"]}]})},
    {name: "stack-ndvi", what: "the same with an NDVI expression", make: (u) =>
        create({sources: [{url: u("s2-red-10m.tif"), bands: ["red"]}, {url: u("s2-nir-10m.tif"), bands: ["nir"]}],
            style: {render: {type: "pseudocolor", expression: "(nir - red) / (nir + red)", stretch: [-0.2, 0.9]}}})},
    {name: "preset", what: "the same with the ndvi preset", make: (u) =>
        create({sources: [{url: u("s2-red-10m.tif"), bands: ["red"]}, {url: u("s2-nir-10m.tif"), bands: ["nir"]}], style: "ndvi"})},
    {name: "roles", what: "bands with roles and titles", make: (u) =>
        create({sources: [{url: u("s2-red-10m.tif"), bands: [{name: "B04", role: "red", title: "Red"}]},
            {url: u("s2-nir-10m.tif"), bands: [{name: "B08", role: "nir", title: "NIR"}]}]})},
    {name: "subset", what: "two of the twelve bands, out of order", make: (u) =>
        create({url: u("monthly-4326-float32.tif"), bands: [{name: "Mar", band: 3}, {name: "Jan", band: 1}]})},
    {name: "time-last", what: "a time series, the last period shown", make: (u) => create({sources: [
        {url: u("s2-red-10m.tif?a"), bands: ["red"], period: "2024-01"}, {url: u("s2-red-10m.tif?b"), bands: ["red"], period: "2024-02"}], combine: "time"})},
    {name: "time-first", what: "the same, the first period shown", make: async (u) => {
        const m = await create({sources: [{url: u("s2-red-10m.tif?a"), bands: ["red"], period: "2024-01"},
            {url: u("s2-red-10m.tif?b"), bands: ["red"], period: "2024-02"}], combine: "time"});
        await m.setPeriod("2024-01");
        return m;
    }},
    {name: "given-equal", what: "nodata, scale, offset, reference, tileSize given equal to the file's or the default", make: (u) =>
        create({sources: [{url: u("s2-red-10m.tif"), nodata: 0, scale: 0.0001, offset: -0.1}], reference: "EPSG:32633", tileSize: 256})},
    {name: "lazy", what: "a lazy source not opened", make: (u) =>
        create({sources: [{url: u("s2-red-10m.tif"), bands: ["red"]}, {url: u("s2-nir-10m.tif"), bands: ["nir"], lazy: true}]})},
    {name: "style-back", what: "RGB restyled, then the default style put back", make: async (u) => {
        const m = await create({url: u("rgb-3857-uint8.tif")});
        const original = m.getStyle()!;
        await m.setStyle({render: {type: "pseudocolor", band: "red", colorMap: "viridis"}});
        await m.setStyle(clone(original));
        return m;
    }},
    {name: "style-edited", what: "RGB with the gamma changed", make: async (u) => {
        const m = await create({url: u("rgb-3857-uint8.tif")});
        const s = clone(m.getStyle()!) as Json;
        s.render.gamma = 2;
        await m.setStyle(s);
        return m;
    }},
    {name: "twin", what: "a twin (withStyle) of the RGB model", make: async (u) => {
        const m = await create({url: u("rgb-3857-uint8.tif")});
        return m.withStyle({render: {type: "pseudocolor", band: "green", colorMap: "viridis"}});
    }},
];

// ---------------------------------------------------------------- what a model is, to compare

async function fingerprint(m: GeoTiffTileSetModel): Promise<{ facts: string; pixels: string[] }> {
    const facts = JSON.stringify({full: toManifest(m), bands: m.getBands(), periods: m.getPeriods(), period: m.period,
        terrain: m.isTerrain ? m.getTerrain() : null, style: m.isTerrain ? null : m.getStyle(), levels: m.levelCount});
    const pixels: string[] = [];
    for (const level of [...new Set([0, m.levelCount - 1])]) {
        const cols = m.getTileColumnCount(level)!, rows = m.getTileRowCount(level)!;
        for (let x = 0; x < cols && x < 6; x++) for (let y = 0; y < rows && y < 6; y++) {
            const tile = {level, x, y};
            if (m.isTerrain) pixels.push(Buffer.from((await tileHeights(m, tile)).buffer).toString("base64"));
            else pixels.push(Buffer.from(new Uint8Array((await tileData(m, tile)).data as ArrayBuffer)).toString("base64"));
        }
    }
    return {facts, pixels};
}

async function recovered(manifest: Json, reference: { facts: string; pixels: string[] }): Promise<string> {
    const problems = validateManifest(manifest);
    if (problems.length) return `invalid: ${problems[0].path} ${problems[0].message}`;
    let m: GeoTiffTileSetModel;
    try {
        m = await GeoTiffTileSetModel.create({manifest});
    } catch (e) {
        return `refused: ${(e as Error).message.slice(0, 90)}`;
    }
    const f = await fingerprint(m);
    if (f.facts !== reference.facts) {
        const a = JSON.parse(f.facts), b = JSON.parse(reference.facts);
        const which = Object.keys(b).filter((k) => !same(a[k], b[k]));
        const pixelsSame = f.pixels.length === reference.pixels.length && f.pixels.every((p, i) => p === reference.pixels[i]);
        // The same model, but its manifest no longer repeats a value that was given (and equals what is found).
        if (same(which, ["full"]) && pixelsSame) return `echo: ${changedKeys(a.full, b.full).join(", ")}`;
        return `differs: ${which.join(", ")}${pixelsSame ? "" : ", pixels"}`;
    }
    if (f.pixels.length !== reference.pixels.length || f.pixels.some((p, i) => p !== reference.pixels[i])) return "differs: pixels";
    return "ok";
}

/** The paths where two manifests differ. */
function changedKeys(a: Json, b: Json, at = ""): string[] {
    if (same(a, b)) return [];
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return [at || "(root)"];
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => changedKeys(a[k], b[k], at ? `${at}.${k}` : k));
}

// ---------------------------------------------------------------- the candidates

type Candidate = { label: string; field: string; apply: (m: Json) => Json | null };
function candidatesOf(full: Json): Candidate[] {
    const out: Candidate[] = [];
    const drop = (label: string, field: string, edit: (m: Json) => boolean) => out.push({label, field, apply: (m) => {
        const c = clone(m);
        return edit(c) ? c : null;
    }});
    full.sources.forEach((s: Json, i: number) => {
        for (const key of ["bands", "nodata", "scale", "offset", "resampling", "crsName"]) {
            if (s[key] !== undefined) drop(`sources[${i}].${key}`, `source.${key}`, (m) => delete m.sources[i][key]);
        }
    });
    if (full.sources.length > 1 && full.sources.every((s: Json) => s.bands !== undefined)) {
        drop("every source's bands", "bands of all", (m) => { for (const s of m.sources) delete s.bands; return true; });
        if (full.style !== undefined) drop("every source's bands, and style", "bands of all + style", (m) => { for (const s of m.sources) delete s.bands; delete m.style; return true; });
    }
    for (const key of ["period", "tileSize", "combine", "reference", "bandDescriptions", "defaults"]) {
        if (full[key] !== undefined) drop(key, key, (m) => delete m[key]);
    }
    if (full.style !== undefined) {
        drop("style", "style", (m) => delete m.style);
        for (const p of STYLE_PRESETS) {
            if (same(presetStyle(p.id), full.style)) drop(`style → "${p.id}"`, "style→preset id", (m) => { m.style = p.id; return true; });
        }
        for (const key of Object.keys(full.style)) if (key !== "render") drop(`style.${key}`, "style field", (m) => delete m.style[key]);
        for (const key of Object.keys(full.style.render ?? {})) {
            if (key !== "type") drop(`style.render.${key}`, "style field", (m) => delete m.style.render[key]);
        }
    }
    if (full.terrain !== undefined && typeof full.terrain === "object") {
        drop("terrain → true", "terrain → true", (m) => { m.terrain = true; return true; });
        for (const key of Object.keys(full.terrain)) drop(`terrain.${key}`, `terrain.${key}`, (m) => delete m.terrain[key]);
    }
    return out;
}

// ---------------------------------------------------------------- the run

type Row = { name: string; what: string; vsLibrary: string; full: number; compact: number; held: string[]; echoes: string[]; failed: [string, string][];
    together: string; stable: string; compactJson: Json };
const rows: Row[] = [];
const fragility: string[] = [];
const fulls: Record<string, string> = {};

it("compact manifests: what can be left out", async () => {
    server = await startRangeServer(Object.fromEntries(["palette.tif", "rgb-west.tif", "rgb-east.tif", "monthly-no-descriptions.tif",
        "elevation-other-nodata.tif"].map((f) => [`/data/${f}`, {bytes: readFileSync(new URL(f, DATA))}])));
    const u = (path: string) => `${server.url}/${path}`;
    for (const c of cases) {
        let model: GeoTiffTileSetModel;
        try {
            model = await c.make(u);
        } catch (e) {
            rows.push({name: c.name, what: c.what, vsLibrary: "–", full: 0, compact: 0, held: [], echoes: [], failed: [], together: `cannot be opened: ${(e as Error).message.slice(0, 90)}`,
                stable: "–", compactJson: null});
            continue;
        }
        const full = toManifest(model) as Json;
        fulls[c.name] = JSON.stringify(full).replaceAll(server.url, "…");
        const library = toManifest(model, {compact: true} as Json) as Json;
        const libraryHasCompact = !("compact" in library);
        const reference = await fingerprint(await GeoTiffTileSetModel.create({manifest: full}));
        const held: Candidate[] = [];
        const failed: [string, string][] = [];
        const echoes: string[] = [];
        for (const cand of candidatesOf(full)) {
            const edited = cand.apply(full);
            if (!edited) continue;
            const result = await recovered(edited, reference);
            if (result === "ok") held.push(cand);
            else if (result.startsWith("echo:")) echoes.push(`${cand.label} (${result.slice(6)})`);
            else failed.push([cand.label, result]);
        }
        // All that held, together: a whole style left out wins over a preset id or its fields.
        let compact = clone(full);
        const styleGone = held.some((h) => h.label === "style");
        const terrainTrue = held.some((h) => h.label === "terrain → true");
        const allBands = held.find((h) => h.label === "every source's bands, and style") ?? held.find((h) => h.label === "every source's bands");
        for (const h of held) {
            if (styleGone && (h.label.startsWith("style.") || h.label.startsWith("style →"))) continue;
            if (terrainTrue && h.label.startsWith("terrain.")) continue;
            if (allBands && h !== allBands && (/^sources\[\d+\]\.bands$/.test(h.label) || h.label.startsWith("every source"))) continue;
            compact = h.apply(compact) ?? compact;
        }
        const together = await recovered(compact, reference);
        // Stable: the reopened compact model writes the same full manifest (fingerprint), and the same compact one
        // when the same removals are applied again.
        let stable = "–";
        if (together === "ok") {
            const again = toManifest(await GeoTiffTileSetModel.create({manifest: compact})) as Json;
            stable = same(again, full) ? "full manifest identical" : "full manifest differs";
        }
        const vsLibrary = !libraryHasCompact ? "–" : JSON.stringify(library) === JSON.stringify(compact) ? "same"
            : `library: ${JSON.stringify(library).replaceAll(server.url, "…")}`;
        rows.push({name: c.name, what: c.what, vsLibrary, full: JSON.stringify(full).length, compact: JSON.stringify(compact).length,
            held: held.map((h) => h.label), echoes, failed, together, stable, compactJson: compact});
    }

    // Fragility: the compact manifest against a file whose metadata changed.
    const monthly = await create({url: u("monthly-4326-float32.tif")});
    const fullM = toManifest(monthly) as Json, compactM = clone(fullM);
    delete compactM.sources[0].bands; delete compactM.style;
    for (const [label, man] of [["full", fullM], ["compact", compactM]] as const) {
        const m2 = clone(man);
        m2.sources[0].url = u("data/monthly-no-descriptions.tif");
        try {
            const r = await GeoTiffTileSetModel.create({manifest: m2});
            fragility.push(`| GDAL descriptions removed from the file | ${label} | opens; bands ${r.getBandNames().slice(0, 3).join(", ")}, …; style ${JSON.stringify(r.getStyle()!.render).slice(0, 70)} |`);
        } catch (e) {
            fragility.push(`| GDAL descriptions removed from the file | ${label} | refused: ${(e as Error).message.slice(0, 80)} |`);
        }
    }
    const elev = await create({url: u("elevation-3857-float32.tif"), terrain: true});
    const fullE = toManifest(elev) as Json, compactE = clone(fullE);
    delete compactE.sources[0].bands; compactE.terrain = true;
    for (const [label, man] of [["full", fullE], ["compact", compactE]] as const) {
        const m2 = clone(man);
        m2.sources[0].url = u("data/elevation-other-nodata.tif");
        const r = await GeoTiffTileSetModel.create({manifest: m2});
        const h = await tileHeights(r, {level: 0, x: 0, y: 0});
        fragility.push(`| nodata changed in the file (−9999 → −1) | ${label} | opens; band ${r.getBandNames()[0]}; ${h.filter(Number.isNaN).length} nodata heights in tile 0 |`);
    }

    // ---------------------------------------------------------------- the report
    const lines = ["# Compact manifests: what can be left out (spike)", "",
        "Each case's full manifest (`toManifest`), every candidate removed alone, reopened and compared with the full",
        "manifest's model: the full manifest it writes, `getBands()`, the periods, the style or terrain, and the pixels of",
        "up to 36 tiles of the first and last levels (terrain: the heights). Then all the removals that held, together.",
        "`spikes/manifest-compact/compact.spike.ts`.", "",
        "| case | what | full bytes | compact bytes | left out (held) | same model, only the given value no longer repeated | together | reopened compact writes | `toManifest(m, {compact: true})` |",
        "|---|---|---|---|---|---|---|---|---|"];
    for (const r of rows) lines.push(`| ${r.name} | ${r.what} | ${r.full} | ${r.compact} | ${r.held.join(", ") || "–"} | ${r.echoes.join(", ") || "–"} | ${r.together} | ${r.stable} | ${r.vsLibrary} |`);
    lines.push("", "## Removals that did not hold", "", "| case | removed | result |", "|---|---|---|");
    for (const r of rows) for (const [label, result] of r.failed) lines.push(`| ${r.name} | ${label} | ${result} |`);
    lines.push("", "## Fragility: a compact manifest against a changed file", "", "| change | manifest | result |", "|---|---|---|", ...fragility);
    lines.push("", "## The compact manifests", "");
    for (const r of rows) if (r.compactJson) lines.push(`**${r.name}**`, "", "```json", JSON.stringify(r.compactJson).replaceAll(server.url, "…"), "```", "");
    if (process.env.FULL_OUT) writeFileSync(process.env.FULL_OUT, JSON.stringify(fulls, null, 1));
    else writeFileSync(OUT, lines.join("\n") + "\n");
    process.stdout.write(lines.slice(0, 7 + rows.length).join("\n") + "\n");
});
