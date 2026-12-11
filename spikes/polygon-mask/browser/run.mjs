// Polygon-mask spikes, Round 1 in Chromium. Run from the repository root:
//   node --experimental-transform-types --no-warnings --import ./spikes/polygon-mask/browser/register.mjs spikes/polygon-mask/browser/run.mjs
// Uses playwright-core and the Chromium that MapEvolution installed (CHROME, PLAYWRIGHT to override).
import {writeFileSync} from "node:fs";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {build} from "vite";
import {datasets} from "../datasets.ts";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const RESULTS = fileURLToPath(new URL("../results/", import.meta.url));
const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT ?? `${process.env.HOME}/hackaton/MapEvolution/node_modules/playwright-core`);
const CHROME = process.env.CHROME ?? `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
const only = process.env.ONLY?.split(",");

// 1. The bundle: one IIFE, used by the page and, as a Blob, by the worker.
const out = await build({
    logLevel: "warn", configFile: false,
    build: {write: false, minify: false, lib: {entry: HERE + "entry.ts", formats: ["iife"], name: "spikeBundle"}},
});
const bundle = out[0].output[0].code;

// 2. The shapes and tiles of the Node run, as plain data.
const shapes = datasets("all").filter((d) => !only || only.includes(d.shape.name)).map((d) => ({
    name: d.shape.name,
    polygons: polygonsOf(d.shape),
    tiles: [256, 512].flatMap((N) => (N === 512 && d.shape.E > 200_000 ? [] : d.tiles(N)).map((t) => ({kind: t.kind, level: t.level, minX: t.L.minX, minY: t.L.minY, size: t.L.maxX - t.L.minX, N}))),
}));

function polygonsOf(s) {
    const polygons = [];
    s.rings.forEach((r, i) => {
        const ring = [];
        for (let k = 0; k < r.length; k += 2) ring.push([r[k], r[k + 1]]);
        (polygons[s.ringPolygon[i]] ??= []).push(ring);
    });
    return polygons.filter(Boolean);
}

// 3. Chromium: the main thread, then a worker.
const browser = await chromium.launch({executablePath: CHROME, headless: true, args: ["--js-flags=--max-old-space-size=8192"]});
const page = await browser.newPage();
page.on("console", (m) => process.stdout.write(`[page] ${m.text()}\n`));
await page.setContent("<!doctype html><title>polygon-mask spikes</title>");
await page.addScriptTag({content: bundle});
const version = browser.version();
const rows = [];
for (const shape of shapes) {
    process.stdout.write(`${shape.name}: main thread… `);
    rows.push(...await page.evaluate((s) => globalThis.spike.runAll([s], "main"), shape));
    process.stdout.write("worker… ");
    rows.push(...await page.evaluate(([code, s]) => new Promise((resolve, reject) => {
        const w = new Worker(URL.createObjectURL(new Blob([code], {type: "text/javascript"})));
        w.onmessage = (e) => { w.terminate(); e.data.error ? reject(new Error(e.data.error)) : resolve(e.data.ok); };
        w.onerror = (e) => { w.terminate(); reject(new Error(e.message)); };
        w.postMessage({what: "runAll", args: [[s], "worker"]});
    }), [bundle, shape]));
    process.stdout.write("done\n");
}
const band = [];
for (const N of [256, 512]) band.push(...await page.evaluate((n) => globalThis.spike.bandRoute(n, "main"), N));
await browser.close();
writeFileSync(RESULTS + `round1-chromium${only ? "-" + only.join("-") : ""}.json`, JSON.stringify({version, rows, band}));

// 4. Summary
const pct = (v, p) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : NaN; };
const f = (v, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : "–");
const lines = [`# Round 1, Chromium ${version}`, "", "| shape | edges | N | method | where | prepare ms | edge median ms | edge p95 | random median ms | worst ms | pixels ≠ truth (tiles) |", "|---|---|---|---|---|---|---|---|---|---|---|"];
const groups = new Map();
for (const r of rows) {
    const key = [r.shape, r.edges, r.N, r.method, r.where].join("|");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
}
for (const [key, g] of groups) {
    const [shape, edges, N, method, where] = key.split("|");
    const edge = g.filter((r) => r.kind !== "random").map((r) => r.ms), random = g.filter((r) => r.kind === "random").map((r) => r.ms);
    const diff = g.reduce((t, r) => t + r.diff, 0), dt = g.filter((r) => r.diff).length;
    lines.push(`| ${shape} | ${edges} | ${N} | ${method} | ${where} | ${f(g[0].prepare, 1)} | ${f(pct(edge, 0.5))} | ${f(pct(edge, 0.95))} | ${f(pct(random, 0.5))} | ${f(Math.max(...g.map((r) => r.ms)))} | ${diff} (${dt}) |`);
}
lines.push("", "## I1 (first look): the band route, today's style compiler, main thread", "", "| N | style | ms per tile |", "|---|---|---|");
for (const b of band) lines.push(`| ${b.N} | ${b.label} | ${f(b.ms)} |`);
writeFileSync(RESULTS + `round1-chromium${only ? "-" + only.join("-") : ""}.md`, lines.join("\n") + "\n");
process.stdout.write(lines.join("\n") + "\n");
