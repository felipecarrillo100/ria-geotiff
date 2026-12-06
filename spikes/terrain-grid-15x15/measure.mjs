// How long does a grid take to open and to show? node measure.mjs <manifest>
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
// playwright-core is not a dependency of this repository: say where one is installed, and which Chromium to run.
const require = createRequire(process.env.PLAYWRIGHT_FROM ?? import.meta.url);
// The library as the demo's dev server serves it: from its sources.
const LIBRARY = `/@fs${new URL("../../src/index.ts", import.meta.url).pathname}`;
const {chromium} = require("playwright-core");
const CHROME = process.env.CHROME;
const manifest = JSON.parse(readFileSync(process.argv[2], "utf8"));
const browser = await chromium.launch({executablePath: CHROME, headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"]});
const page = await browser.newPage({viewport: {width: 1440, height: 900}});
const errs = {}; page.on("pageerror", (e) => { errs[e.message.slice(0, 120)] = 1; });
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") { const t = m.text().replace(/https?:\S+/g, "<url>").slice(0, 110); errs[t] = (errs[t] ?? 0) + 1; } });
await page.goto("http://localhost:5301/cog.html");
await page.evaluate((library) => { window.__LIBRARY = library; }, LIBRARY);
await page.waitForFunction(() => !!window.workspace, null, {timeout: 60000});
await new Promise((r) => setTimeout(r, 2500));
const r = await page.evaluate(async ([manifest, LIMIT]) => {
    const lib = await import(window.__LIBRARY);
    const {referenceWkt} = await import("/src/shared/references.ts");
    const M = lib.GeoTiffTileSetModel;
    const tiles = [];
    const original = M.prototype.getTileData;
    M.prototype.getTileData = function (tile, ok, fail, signal) {
        const e = {level: tile.level, t0: performance.now(), req0: reqs.n};
        tiles.push(e);
        const done = (w) => { if (!e.result) { e.result = w; e.t1 = performance.now(); e.req1 = reqs.n; } };
        signal?.addEventListener("abort", () => done("aborted"));
        return original.call(this, tile, (t, d) => { done("ok"); ok(t, d); }, (t, err) => { done("error:" + String(err?.message ?? err).slice(0, 80)); fail(t, err); }, signal);
    };
    const reqs = {n: 0, bytes: 0, failed: 0, ms: 0};
    const onRequest = (q) => { reqs.n++; reqs.ms += q.ms; if (q.status === undefined || q.status >= 400) reqs.failed++; const m = /bytes=(\d+)-(\d+)/.exec(q.range ?? ""); if (m) reqs.bytes += Number(m[2]) - Number(m[1]) + 1; };
    const mem = () => (performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null);
    const m0 = mem(), t0 = performance.now();
    const model = await M.create({manifest}, {resolveReference: referenceWkt, onRequest, ...(LIMIT ? {limits: {concurrentReads: LIMIT}} : {})});
    const opened = {seconds: (performance.now() - t0) / 1000, requests: reqs.n, megabytes: reqs.bytes / 1048576, failed: reqs.failed, heapBefore: m0, heapAfter: mem(), levels: model.levelCount};
    const view = window.workspace.view;
    view.addModel(model, "grid");
    view.worldTerrainVisible = false;
    const t1 = performance.now();
    await view.fit(model);
    // Until LuciadRIA has what it asked for, for 3 s in a row (at most 6 minutes).
    let quiet = 0;
    while (performance.now() - t1 < 360000 && quiet < 3000) { await new Promise((r) => setTimeout(r, 250)); quiet = tiles.length && tiles.every((e) => e.result) ? quiet + 250 : 0; }
    const shown = (performance.now() - t1) / 1000 - 3;
    return {files: manifest.sources.length, opened, firstView: {seconds: shown, tiles: tiles.map((e) => ({level: e.level, result: e.result ?? "pending", seconds: e.t1 ? (e.t1 - e.t0) / 1000 : null, requests: e.req1 !== undefined ? e.req1 - e.req0 : null})), requestsTotal: reqs.n, megabytesTotal: reqs.bytes / 1048576, failed: reqs.failed, heap: mem()}};
}, [manifest, Number(process.env.LIMIT ?? 0)]);
const f = (n) => (n === null || n === undefined ? "?" : n.toFixed(1));
console.log(`${r.files} files, reads at a time: ${process.env.LIMIT ?? "default"}`);
console.log(`  opening: ${f(r.opened.seconds)} s | ${r.opened.requests} requests (${(r.opened.requests / r.files).toFixed(2)} per file) | ${f(r.opened.megabytes)} MB asked | failed ${r.opened.failed} | memory ${r.opened.heapBefore} → ${r.opened.heapAfter} MB | levels ${r.opened.levels}`);
console.log(`  first view from above: ${f(r.firstView.seconds)} s | tiles: ${r.firstView.tiles.map((t) => `L${t.level} ${t.result} ${f(t.seconds)} s`).join(", ")}`);
console.log(`  in total: ${r.firstView.requestsTotal} requests, ${f(r.firstView.megabytesTotal)} MB asked, failed ${r.firstView.failed}, memory ${r.firstView.heap} MB`);
console.log(JSON.stringify(errs));
await browser.close();
