// The code a developer copies must work: every TypeScript snippet of the README, the developer guide and the
// manifest specification is type-checked here against the library's own sources.
//
// A snippet is wrapped in an async function (so it may await and declare what it likes), its imports are moved to
// the top of the module, and `...` (a value of the application) becomes a value of any type. Names that a snippet
// uses without declaring them (`map`, `model`, a URL) are declared once, below, as the guide says they exist.
import {readdirSync, readFileSync} from "node:fs";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import ts from "typescript";
import {describe, expect, it} from "vitest";
import {validateManifest} from "../src/index.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Imports the guide's snippets take for granted; left out when a snippet imports the name itself. */
const PRELUDE_IMPORTS: [string, string][] = [
    ["WebGLMap", 'import type {WebGLMap} from "@luciad/ria/view/WebGLMap.js";'],
    ["RasterTileSetLayer", 'import {RasterTileSetLayer} from "@luciad/ria/view/tileset/RasterTileSetLayer.js";'],
    ["RasterDataType", 'import {RasterDataType} from "@luciad/ria/model/tileset/RasterDataType.js";'],
    ["GeoTiffTileSetModel", 'import {GeoTiffTileSetModel} from "ria-geotiff";'],
];
/** Values the guide's snippets take for granted. A snippet's own declaration of the same name wins. */
const PRELUDE = `
declare const map: WebGLMap;
declare const model: GeoTiffTileSetModel;
declare const url: string, redUrl: string, greenUrl: string, blueUrl: string, nirUrl: string, farRedUrl: string, naipUrl: string, b04Url: string;
declare const demUrl: string, multiBandUrl: string, lidarUrl: string, nationalUrl: string;
declare const red2018: string, nir2018: string, red2024: string, nir2024: string, itemUrl: string, manifestUrl: string;
declare const ndvi: GeoTiffTileSetModel;
void [RasterTileSetLayer, RasterDataType];
`;

/**
 * Values of the application that the examples in the comments of src/ take for granted, each said in the example's
 * own words ("slider: your time slider"). An example's own declaration of the same name wins.
 */
const EXAMPLE_PRELUDE = `
declare const slider: HTMLInputElement & {value: any}, legendElement: HTMLElement, legend: HTMLElement, bar: HTMLElement & {set(v: number): void};
declare const minLabel: HTMLElement, maxLabel: HTMLElement;
declare const token: string, catalogToken: string, sameHostUrl: string, discoveredUrl: string, storageUrl: string;
declare function storageToken(): string;
declare function currentToken(): Promise<string>;
declare function myCatalogCode(document: unknown, url?: string): Promise<import("ria-geotiff").GeoTiffSource[]>;
declare const sources: import("ria-geotiff").GeoTiffSource[];
declare const myRamp: import("ria-geotiff").RampJSON, t: number;
declare const red: Float32Array, nir: Float32Array, scl: Float32Array, values: Float32Array;
declare const compiled: import("ria-geotiff/toolkit").CompiledStyle, stats: import("ria-geotiff").BandStatistics;
`;

interface Snippet { file: string; line: number; code: string }

function snippetsOf(file: string): Snippet[] {
    const lines = readFileSync(join(root, file), "utf8").split("\n");
    const out: Snippet[] = [];
    for (let i = 0; i < lines.length; i++) {
        if (!/^\s*```ts\s*$/.test(lines[i])) continue;
        const start = i + 1;
        const body: string[] = [];
        for (i++; i < lines.length && !/^\s*```\s*$/.test(lines[i]); i++) body.push(lines[i]);
        out.push({file, line: start + 1, code: body.join("\n")});
    }
    return out;
}

/** The `ts` examples in the comments of a source file: what a developer reads in the editor's hover. */
function examplesOf(file: string): Snippet[] {
    const lines = readFileSync(join(root, file), "utf8").split("\n");
    const out: Snippet[] = [];
    for (let i = 0; i < lines.length; i++) {
        if (!/^\s*\*\s*```ts\s*$/.test(lines[i])) continue;
        const start = i + 1;
        const body: string[] = [];
        for (i++; i < lines.length && !/^\s*\*\s*```\s*$/.test(lines[i]); i++) body.push(lines[i].replace(/^\s*\* ?/, ""));
        out.push({file, line: start + 1, code: body.join("\n")});
    }
    return out;
}

/** Every TypeScript file under src/. */
function sourceFiles(dir = "src"): string[] {
    return readdirSync(join(root, dir), {withFileTypes: true}).flatMap((e) => (e.isDirectory() ? sourceFiles(`${dir}/${e.name}`) : e.name.endsWith(".ts") ? [`${dir}/${e.name}`] : []));
}

/** A snippet as a module: imports on top, the rest in an async function. */
function moduleOf(code: string, library?: Map<string, string>): string | null {
    const lines = code.split("\n");
    // Fragments that are not statements (an object literal, a property list) are shown for reading, not copied.
    const first = lines.find((l) => l.trim() && !l.trim().startsWith("//"))?.trim() ?? "";
    if (first.startsWith("{") || /^[A-Za-z]+: /.test(first)) return null;
    const imports: string[] = [], body: string[] = [];
    for (let i = 0; i < lines.length; i++) {
        if (/^\s*import\s/.test(lines[i])) {
            let statement = lines[i];
            while (!/from\s+["'][^"']+["'];?\s*(\/\/.*)?$|^\s*import\s+["'][^"']+["'];?\s*(\/\/.*)?$/.test(statement) && i + 1 < lines.length) statement += `\n${lines[++i]}`;
            imports.push(statement);
        } else body.push(lines[i]);
    }
    // "..." standing for a value of the application; a spread (...name, ...(x)) is left alone.
    const text = body.join("\n").replace(/\.\.\.(?=\s*[;,)\n]|\s*\/\/|\s*$)/g, "(undefined as any)");
    // The bootstrap snippet imports the application itself.
    if (text.includes('import("./app.js")')) return null;
    const own = imports.join("\n");
    const assumed = PRELUDE_IMPORTS.filter(([name]) => !new RegExp(`\\b${name}\\b`).test(own)).map(([, line]) => line);
    // An example in a comment of the library names the library's own things without importing them.
    if (library) {
        const taken = new Set(PRELUDE_IMPORTS.map(([name]) => name));
        for (const [name, module] of library) {
            if (taken.has(name) || new RegExp(`\\b${name}\\b`).test(own) || !new RegExp(`\\b${name}\\b`).test(text)) continue;
            // Not when the example declares the name itself.
            if (new RegExp(`\\b(const|let|function|class|interface|type)\\s+${name}\\b`).test(text)) continue;
            assumed.push(`import {${name}} from "${module}";`);
        }
        assumed.push(EXAMPLE_PRELUDE);
    }
    return `${own}\n${assumed.join("\n")}\n${PRELUDE}\nexport async function snippet() {\n${text}\n}\n`;
}

const COMPILER_PATHS = {"ria-geotiff": ["src/index.ts"], "ria-geotiff/ramps": ["src/rs/ramps.ts"], "ria-geotiff/presets": ["src/rs/presets.ts"],
    "ria-geotiff/toolkit": ["src/toolkit.ts"]};

/** What the library exports, and from which entry: the names an example in its comments may use as they are. */
function libraryExports(): Map<string, string> {
    const entries = Object.entries(COMPILER_PATHS).map(([module, [file]]) => [module, join(root, file)] as const);
    const program = ts.createProgram(entries.map(([, file]) => file), {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler, noEmit: true, skipLibCheck: true, types: []});
    const checker = program.getTypeChecker();
    const names = new Map<string, string>();
    for (const [module, file] of entries) {
        const symbol = checker.getSymbolAtLocation(program.getSourceFile(file)!);
        for (const e of symbol ? checker.getExportsOfModule(symbol) : []) if (!names.has(e.name)) names.set(e.name, module);
    }
    // Documented for those who read the sources, not exported.
    names.set("getReferenceFromPrjFile", join(root, "src/fileutils"));
    return names;
}

function check(snippets: Snippet[], library?: Map<string, string>): string[] {
    const files = new Map<string, string>();
    const origin = new Map<string, Snippet>();
    snippets.forEach((s, n) => {
        const text = moduleOf(s.code, library);
        if (text === null) return;
        const name = join(root, `test/.docs/snippet-${n}.ts`);
        files.set(name, text);
        origin.set(name, s);
    });
    const options: ts.CompilerOptions = {
        target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, strict: true, noEmit: true,
        skipLibCheck: true, lib: ["lib.es2023.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"], types: [], noUnusedLocals: false,
        baseUrl: root, paths: COMPILER_PATHS,
    };
    const host = ts.createCompilerHost(options);
    const read = host.readFile.bind(host), exists = host.fileExists.bind(host), source = host.getSourceFile.bind(host);
    host.readFile = (f) => files.get(f) ?? read(f);
    host.fileExists = (f) => files.has(f) || exists(f);
    host.getSourceFile = (f, v, ...rest) => (files.has(f) ? ts.createSourceFile(f, files.get(f)!, v) : source(f, v, ...rest));
    const program = ts.createProgram([...files.keys()], options, host);
    const problems: string[] = [];
    for (const d of ts.getPreEmitDiagnostics(program)) {
        const s = d.file ? origin.get(d.file.fileName) : undefined;
        if (!s) continue;   // only what the snippets say; the library is checked by its own build
        problems.push(`${s.file}:${s.line} (snippet): ${ts.flattenDiagnosticMessageText(d.messageText, " ")}\n    ${d.file!.text.slice(d.start!, d.start! + Math.min(d.length ?? 60, 100)).split("\n")[0]}`);
    }
    return problems;
}

describe("the manifests in the documentation are valid", () => {
    it("docs/manifest.md", () => {
        const text = readFileSync(join(root, "docs/manifest.md"), "utf8");
        const blocks = [...text.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]) as Record<string, unknown>);
        const manifests = blocks.filter((b) => Array.isArray(b.sources));
        expect(manifests.length).toBeGreaterThanOrEqual(3);
        for (const manifest of manifests) expect(validateManifest(manifest), JSON.stringify(manifest).slice(0, 80)).toEqual([]);
    });
});

describe("the code in the documentation compiles", () => {
    it("the check itself finds a wrong option, a wrong method and a wrong type", () => {
        const wrong = (code: string) => check([{file: "self", line: 1, code}]).length;
        expect(wrong('const n: number = "a";')).toBe(1);
        expect(wrong("await GeoTiffTileSetModel.create({stac: {items: []}});")).toBe(1);
        expect(wrong("model.getSource().periods;")).toBe(1);
        expect(wrong('await GeoTiffTileSetModel.create({sources: [{url, bands: "red"}]});')).toBe(1);
        expect(wrong("const value = ...;\nawait model.setPeriod(value);\nmap.layerTree.addChild(new RasterTileSetLayer(model, {label: \"x\"}));")).toBe(0);
    }, 120_000);

    it("the examples in the comments of src/", () => {
        const snippets = sourceFiles().flatMap(examplesOf);
        expect(snippets.length).toBeGreaterThan(50);
        expect(check(snippets, libraryExports())).toEqual([]);
    }, 120_000);

    for (const file of ["README.md", "docs/developer-guide.md", "docs/manifest.md"]) {
        it(file, () => {
            const snippets = snippetsOf(file);
            expect(snippets.length).toBeGreaterThan(0);
            expect(check(snippets)).toEqual([]);
        }, 120_000);
    }
});
