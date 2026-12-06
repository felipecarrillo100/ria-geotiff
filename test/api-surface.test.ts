// The frozen surface: what the main entry, the presets and the ramps export, and the fields and members of the
// types an application writes against. Compared with a committed list (api/ria-geotiff.api.txt), so that a change to
// what 1.0 promises is a diff someone makes on purpose: UPDATE_API=1 npx vitest run test/api-surface.test.ts
// rewrites the list. The toolkit entry is not in it: it may change in a minor release.
import {existsSync, readFileSync, writeFileSync} from "node:fs";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import ts from "typescript";
import {expect, it} from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ENTRIES: [string, string][] = [["ria-geotiff", "src/index.ts"], ["ria-geotiff/presets", "src/rs/presets.ts"], ["ria-geotiff/ramps", "src/rs/ramps.ts"]];
/** The types whose fields or members are part of the promise. */
const SHAPES = ["UrlSpec", "FileSpec", "SourcesSpec", "ManifestSpec", "SpecOptions", "GeoTiffSource", "SourceDefaults", "BandDetails", "TerrainOptions",
    "GeoTiffRuntime", "CacheLimits", "WorkLimits", "HttpAccessOptions", "UrlSigner", "BandDescription", "StackManifest", "ManifestSource",
    "RiaGeoTiffProblem", "RiaGeoTiffRequest", "RiaGeoTiffError", "GeoTiffModelError", "GeoTiffReadError", "StyleError", "ManifestError",
    "BandStyle", "RgbRender", "PseudocolorRender", "CustomRender", "MaskRule", "BandInfo", "BandLocation", "BandOverview", "GeoTiffTileSetModel"];

function surface(): string {
    const program = ts.createProgram(ENTRIES.map(([, file]) => join(root, file)), {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, noEmit: true, skipLibCheck: true, types: []});
    const checker = program.getTypeChecker();
    const lines: string[] = [];
    const ours = (s: ts.Symbol) => (s.declarations ?? []).some((d) => d.getSourceFile().fileName.startsWith(join(root, "src")));
    for (const [name, file] of ENTRIES) {
        const module = checker.getSymbolAtLocation(program.getSourceFile(join(root, file))!)!;
        const exports = checker.getExportsOfModule(module).sort((a, b) => a.name.localeCompare(b.name));
        lines.push(`## ${name}`);
        for (const e of exports) {
            const target = e.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(e) : e;
            const value = (target.flags & ts.SymbolFlags.Value) !== 0;
            lines.push(`${value ? (target.flags & ts.SymbolFlags.Class ? "class" : target.flags & ts.SymbolFlags.Function ? "function" : "const") : "type"} ${e.name}`);
        }
        lines.push("");
        if (name !== "ria-geotiff") continue;
        for (const shape of SHAPES) {
            const symbol = exports.find((e) => e.name === shape);
            if (!symbol) { lines.push(`### ${shape}: NOT EXPORTED`, ""); continue; }
            const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
            const type = checker.getDeclaredTypeOfSymbol(target);
            const members = checker.getPropertiesOfType(type).filter(ours).filter((p) => !p.name.startsWith("_") && !(ts.getCombinedModifierFlags(p.declarations![0] as ts.Declaration) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)));
            const statics = target.flags & ts.SymbolFlags.Class ? checker.getPropertiesOfType(checker.getTypeOfSymbol(target)).filter(ours)
                .filter((p) => p.name !== "prototype" && !(ts.getCombinedModifierFlags(p.declarations![0] as ts.Declaration) & ts.ModifierFlags.Private)
                    && !ts.getJSDocTags(p.declarations![0]).some((t) => t.tagName.text === "internal")) : [];
            lines.push(`### ${shape}`);
            for (const p of statics.sort((a, b) => a.name.localeCompare(b.name))) lines.push(`static ${p.name}`);
            for (const p of members.sort((a, b) => a.name.localeCompare(b.name))) lines.push(`${p.name}${p.flags & ts.SymbolFlags.Optional ? "?" : ""}`);
            lines.push("");
        }
    }
    return lines.join("\n");
}

it("the frozen API is what api/ria-geotiff.api.txt says", () => {
    const file = join(root, "api/ria-geotiff.api.txt");
    const now = surface();
    if (process.env.UPDATE_API || !existsSync(file)) writeFileSync(file, now);
    expect(now.split("\n")).toEqual(readFileSync(file, "utf8").split("\n"));
}, 120_000);
