// One file of the 15×15 grid is unreachable for a while after the layer is created. Does its terrain arrive?
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
// playwright-core is not a dependency of this repository: say where one is installed, and which Chromium to run.
const require = createRequire(process.env.PLAYWRIGHT_FROM ?? import.meta.url);
// The library as the demo's dev server serves it: from its sources.
const LIBRARY = `/@fs${new URL("../../src/index.ts", import.meta.url).pathname}`;
const {chromium} = require("playwright-core");
const CHROME = process.env.CHROME;
const manifest = JSON.parse(readFileSync(new URL("./grid-15x15.manifest.json", import.meta.url), "utf8"));
const OUTAGE = Number(process.env.OUTAGE ?? 9000);
const victim = manifest.sources.find((x) => /_2662-1187_/.test(x.url)).url;     // a square in the middle
const browser = await chromium.launch({executablePath: CHROME, headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"]});
const page = await browser.newPage({viewport: {width: 1440, height: 900}});
const messages = {};
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") { const t = m.text().replace(/https?:\S+/g, "<url>").slice(0, 150); messages[t] = (messages[t] ?? 0) + 1; } });
let blocked = false, refused = 0;
await page.route((u) => u.href.split("?")[0] === victim, (route) => { if (blocked) { refused++; route.abort("connectionrefused"); } else route.continue(); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
await page.goto("http://localhost:5301/cog.html");
await page.evaluate((library) => { window.__LIBRARY = library; }, LIBRARY);
await page.waitForFunction(() => !!window.workspace, null, {timeout: 60000});
await wait(2500);
await page.evaluate(async (manifest) => {
    const lib = await import(window.__LIBRARY);
    const {referenceWkt} = await import("/src/shared/references.ts");
    const M = lib.GeoTiffTileSetModel;
    window.__asked = [];
    const original = M.prototype.getTileData;
    M.prototype.getTileData = function (tile, ok, fail, signal) { const e = {id: `${tile.level}/${tile.x}/${tile.y}`, t: performance.now()}; window.__asked.push(e); return original.call(this, tile, (t, d) => { e.result = "ok"; ok(t, d); }, (t, err) => { e.result = "error"; fail(t, err); }, signal); };
    window.__invalidated = 0;
    window.__errors = [];
    const model = window.__model = await M.create({manifest}, {resolveReference: referenceWkt, onReadError: (e) => window.__errors.push({recovery: e.recovery, image: e.image, at: Math.round(performance.now())})});
    const invalidate = model.invalidate.bind(model);
    model.invalidate = () => { window.__invalidated++; invalidate(); };
    window.__name = model.getBandNames()[0];
}, manifest);
blocked = true;                                    // the file is open; from now its data cannot be fetched
const t0 = Date.now();
await page.evaluate(async () => { const view = window.workspace.view; view.addModel(window.__model, "grid"); view.worldTerrainVisible = false; await view.fit(window.__model); });
setTimeout(() => { blocked = false; }, OUTAGE);
// What LuciadRIA is shown at the middle of the unreachable square, over time (picked on the displayed terrain).
const probe = () => page.evaluate(async () => {
    const view = window.workspace.view, map = view.map, model = window.__model;
    const [x0, y0, x1, y1] = model.getDataExtent();
    const fx = (2662500 - x0) / (x1 - x0), fy = (1187500 - y0) / (y1 - y0);
    const res = performance.getEntriesByType("resource").map((r) => r.name);
    const shapes = await import(res.find((n) => /ShapeFactory/.test(n)));
    // Top-down view of the whole grid: the square's centre on screen, from the view's ground bounds.
    const [w, h] = map.viewSize;
    let best = null;
    for (let i = 0; i <= 60; i++) for (let j = 0; j <= 40; j++) { const p = view.pointIn(model, (i / 60) * w, (j / 40) * h); if (!p) continue; const d = Math.hypot(p.x - 2662500, p.y - 1187500); if (!best || d < best.d) best = {d, vx: (i / 60) * w, vy: (j / 40) * h}; }
    let shown = null;
    try { shown = view.toLonLat.transform(map.getViewToMapTransformation("TERRAIN").transform(shapes.createPoint(null, [best.vx, best.vy]))).z; } catch { /* nothing */ }
    void fx; void fy;
    return {shownM: shown === null ? null : Math.round(shown), offM: Math.round(best.d), tilesAsked: window.__asked.length, invalidated: window.__invalidated, errors: window.__errors.map((e) => e.recovery + "@" + e.image)};
});
const timeline = [];
for (const at of (process.env.AT ?? "4000,8000,12000,16000,22000,30000,40000").split(",").map(Number)) { await wait(Math.max(0, at - (Date.now() - t0))); timeline.push({seconds: at / 1000, ...(await probe())}); }
const truth = await page.evaluate(async () => (await window.__model.getValuesAt(2662500, 1187500)).bands[window.__name]);
console.log(`outage ${OUTAGE / 1000} s; requests refused during it: ${refused}; height in the data at the square's centre: ${Math.round(truth)} m`);
for (const t of timeline) console.log(JSON.stringify(t));
console.log(JSON.stringify(messages));
await browser.close();
