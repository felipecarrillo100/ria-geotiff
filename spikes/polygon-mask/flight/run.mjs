// Polygon-mask spikes, on the implementation: the flights in headless Chromium (GPU through Metal), at CPU ×1 and
// ×4, written to ../results/round2-fastpath.{json,md}. From the repository root:
//   node spikes/polygon-mask/flight/run.mjs        (QUICK=1: one flight each, ×1 only)
// Needs the demo's local license and Zermatt data (demo/README.md) and the Natural Earth file of this spike
// (spikes/polygon-mask/data/), playwright-core and a Chromium (PLAYWRIGHT, CHROME to point at them).
import {writeFileSync} from "node:fs";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {createServer} from "vite";

const here = fileURLToPath(new URL(".", import.meta.url));
const OUT = fileURLToPath(new URL("../results/", import.meta.url));
const require = createRequire(import.meta.url);
const {chromium} = require(process.env.PLAYWRIGHT ?? `${process.env.HOME}/hackaton/MapEvolution/node_modules/playwright-core`);
const CHROME = process.env.CHROME ?? `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
const quick = !!process.env.QUICK;

const server = await createServer({configFile: here + "vite.config.ts", logLevel: "warn"});
await server.listen();
const browser = await chromium.launch({executablePath: CHROME, headless: true, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-precise-memory-info"]});
const results = [];
const plan = [];
const flights = [
    ["imagery", "none", "field"], ["imagery", "none+general", "field"], ["imagery", "rule", "field"], ["imagery", "rule+general", "field"],
    ["imagery", "rule", "switzerland"], ["imagery", "rule", "hairy"],
    ["dem", "none", "field"], ["dem", "rule", "field"], ["dem", "rule", "switzerland"],
];
for (const rate of quick ? [1] : [1, 4]) for (const [image, variant, polygon] of flights) {
    if (rate === 4 && polygon === "hairy") continue;
    for (let rep = 0; rep < (quick ? 1 : rate === 1 ? 3 : 2); rep++) plan.push({rate, image, variant, polygon, rep});
}
try {
    let page = null;
    for (const p of plan) {
        await page?.close();
        page = await browser.newPage({viewport: {width: 1280, height: 720}});
        page.on("pageerror", (e) => process.stdout.write(`[pageerror] ${e.message}\n`));
        await page.goto("http://localhost:5301/index.html");
        await page.waitForFunction(() => window.__ready === true, null, {timeout: 120000});
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Emulation.setCPUThrottlingRate", {rate: p.rate});
        const t0 = Date.now();
        const r = await page.evaluate((c) => window.__run(c), {variant: p.variant, polygon: p.polygon, image: p.image});
        results.push({...p, ...r});
        process.stdout.write(`${results.length}/${plan.length} ×${p.rate} ${p.image} ${p.variant} ${p.polygon}: ${((Date.now() - t0) / 1000).toFixed(1)} s, ${r.requests} requests\n`);
    }
} finally {
    await browser.close();
    await server.close();
}
const version = "Chromium 159 (headless, GPU through Metal), Apple M1 Max, macOS 26.5";
writeFileSync(OUT + `round2-fastpath${quick ? "-quick" : ""}.json`, JSON.stringify({version, results}));

const med = (v) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : NaN; };
const f = (v, d = 0) => (Number.isFinite(v) ? v.toFixed(d) : "–");
const lines = [`# Polygon mask rule on the implementation (1.3.0 branch): flights on a LuciadRIA map (${version})`, "",
    "The flight of Round 2 (the whole image, zooms down to the file's finest level towards the polygon's boundary, 10 pans along it, then the polygon changed with setStyle). `+general`: a second rule that hides nothing, which turns the RGB fast path off. Medians of 2–3 flights.", "",
    "| CPU | image | variant | polygon | flight s | render ms per tile | tile median ms | long tasks | longest ms | requests | KiB | setStyle with the rule ms | polygon changed ms | peak heap MB |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|"];
const groups = new Map();
for (const r of results) { const k = [r.rate, r.image, r.variant, r.polygon].join("|"); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
for (const [k, g] of groups) {
    const [rate, image, variant, polygon] = k.split("|");
    const fl = g.map((r) => r.steps.filter((s) => s.name !== "polygon changed"));
    const change = g.map((r) => r.steps.find((s) => s.name === "polygon changed")).filter(Boolean);
    const rule = variant.startsWith("rule");
    lines.push(`| ×${rate} | ${image} | ${variant} | ${rule ? polygon : "–"} | ${f(med(fl.map((s) => s.reduce((t, x) => t + x.ms, 0) / 1000)), 2)} | ${f(med(g.map((r) => r.perf.renderMs / Math.max(1, r.perf.tiles))), 2)} | ${f(med(fl.map((s) => med(s.map((x) => x.tileMedian)))), 1)} | ${f(med(fl.map((s) => s.reduce((t, x) => t + x.longTasks, 0))))} | ${f(med(fl.map((s) => Math.max(...s.map((x) => x.longMax)))))} | ${f(med(g.map((r) => r.requests)))} | ${f(med(g.map((r) => r.kib)))} | ${rule ? f(med(g.map((r) => r.styleMs)), 1) : "–"} | ${change.length ? f(med(change.map((c) => c.ms))) : "–"} | ${f(med(g.map((r) => r.peakHeap)))} |`);
}
writeFileSync(OUT + `round2-fastpath${quick ? "-quick" : ""}.md`, lines.join("\n") + "\n");
process.stdout.write(lines.join("\n") + "\n");
