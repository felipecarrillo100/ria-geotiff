// SPIKE: visual inspection of an INCOMPLETE selection of swissALTI3D tiles as LuciadRIA terrain (see inspect.mjs
// for the complete grid).
// The tiles come from the STAC API; the camera starts above the whole grid, closes in until a few tiles fill the
// screen, tilts 45° and moves along a row, a column and a diagonal. Every view is saved as an image.
//   npx vite --config demo/vite.config.ts --port 5301     (in the repository root)
//   node spikes/terrain-grid-15x15/inspect.mjs
// Needs playwright-core and a Chromium; the paths below are this machine's.
import {createRequire} from "node:module";
import {writeFileSync} from "node:fs";
// playwright-core is not a dependency of this repository: say where one is installed, and which Chromium to run.
const require = createRequire(process.env.PLAYWRIGHT_FROM ?? import.meta.url);
// The library as the demo's dev server serves it: from its sources.
const LIBRARY = `/@fs${new URL("../../src/index.ts", import.meta.url).pathname}`;
const {chromium} = require("playwright-core");
const CHROME = process.env.CHROME;
const out = new URL("./images-ragged/", import.meta.url).pathname;

// 1. The tiles as the demo's "select all" gave them: the first 500 items the catalog returns for the area, in the
//    server's order, whatever they cover.
const STAC = "https://data.geo.admin.ch/api/stac/v1/collections/ch.swisstopo.swissalti3d/items";
const taken = new Map();
let next = `${STAC}?bbox=8.74,45.98,9.06,46.20&limit=100`, read = 0;
while (next && read < 500) {
    const page = await (await fetch(next)).json();
    for (const item of page.features ?? []) {
        if (read >= 500) break;
        read++;
        const m = /_(\d{4})_(\d{4})-(\d{4})$/.exec(item.id);
        const asset = Object.entries(item.assets).find(([k]) => /_2_2056_5728\.tif$/.test(k))?.[1];
        if (m && asset) taken.set(`${m[2]}-${m[3]}`, {x: Number(m[2]), y: Number(m[3]), url: asset.href});
    }
    next = page.links?.find((l) => l.rel === "next")?.href ?? null;
}
const have = [...taken.values()];
const urls = have.map((t) => t.url);
const xs = have.map((t) => t.x), ys = have.map((t) => t.y);
const BOX = [Math.min(...xs), Math.min(...ys), Math.max(...xs) + 1, Math.max(...ys) + 1];
const squaresInBox = (BOX[2] - BOX[0]) * (BOX[3] - BOX[1]);
console.log(`STAC: first ${read} items → ${have.length} squares with a tile, in a box of ${BOX[2] - BOX[0]}×${BOX[3] - BOX[1]} km (${squaresInBox} squares): ${squaresInBox - have.length} squares have no tile`);
// A place to look at: a square with a tile that has a missing neighbour, nearest the middle of the box.
const has = (x, y) => taken.has(`${x}-${y}`);
const mid = [(BOX[0] + BOX[2]) / 2, (BOX[1] + BOX[3]) / 2];
const border = have.filter((t) => [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => !has(t.x + dx, t.y + dy)) && has(t.x - 1, t.y) && has(t.x, t.y - 1))
    .sort((p, q) => Math.hypot(p.x - mid[0], p.y - mid[1]) - Math.hypot(q.x - mid[0], q.y - mid[1]))[0];
console.log("looking at square", border.x, border.y);

const browser = await chromium.launch({executablePath: CHROME, headless: true, args: ["--enable-unsafe-webgpu", "--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"]});
const page = await browser.newPage({viewport: {width: 1500, height: 900}});
const problems = {};
page.on("pageerror", (e) => { problems["pageerror: " + e.message.slice(0, 160)] = 1; });
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") { const t = `${m.type()}: ${m.text().replace(/https?:\S+/g, "<url>").slice(0, 140)}`; problems[t] = (problems[t] ?? 0) + 1; } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(f, what, ms = 240000) { const t = Date.now(); for (;;) { if (await page.evaluate(f)) return; if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await wait(250); } }
const shots = [];
try {
    await page.goto("http://localhost:5301/stac.html");
    await page.evaluate((library) => { window.__LIBRARY = library; }, LIBRARY);
    await until(() => !!window.workspace && !!window.stacMap, "app start");
    await wait(2000);
    // Only the map: the panels are not what is inspected.
    await page.addStyleTag({content: "nav, header { display: none !important; } .__grid { position: absolute; inset: 0; pointer-events: none; z-index: 8; }"});
    await page.evaluate(() => window.workspace.view.map.resize?.());
    await wait(500);
    const info = await page.evaluate(async ([urls, G]) => {
        const lib = await import(window.__LIBRARY);
        const {referenceWkt} = await import("/src/shared/references.ts");
        const resources = performance.getEntriesByType("resource").map((r) => r.name);
        const shapes = await import(resources.find((n) => /ShapeFactory/.test(n)));
        const tf = await import(resources.find((n) => /TransformationFactory/.test(n)));
        const M = lib.GeoTiffTileSetModel;
        // The tiles LuciadRIA asks for, to know when it has nothing pending.
        const asked = window.__asked = [];
        const original = M.prototype.getTileData;
        M.prototype.getTileData = function (tile, ok, fail, signal) {
            const e = {level: tile.level, t0: performance.now()};
            asked.push(e);
            const done = (w) => { e.result ??= w; };
            signal?.addEventListener("abort", () => done("aborted"));
            return original.call(this, tile, (t, d) => { done("ok"); ok(t, d); }, (t, err) => { done("error"); fail(t, err); }, signal);
        };
        window.__pending = () => asked.filter((e) => !e.result).length;
        window.__tiles = () => { const by = {}; for (const e of asked) { const k = `L${e.level} ${e.result ?? "pending"}`; by[k] = (by[k] ?? 0) + 1; } return {asked: asked.length, by}; };
        const model = window.__model = await M.create({sources: urls.map((u) => ({url: u})), dataType: "tileset/elevation", resolveReference: referenceWkt});
        const view = window.workspace.view, map = view.map;
        view.addModel(model, "swissALTI3D, first 500");
        view.worldTerrainVisible = false;
        const name = model.getBandNames()[0];
        const crs84 = view.toLonLat.transform(map.camera.eyePoint).reference;
        const lvToGeo = tf.createTransformation(model.reference, crs84);
        const geoToWorld = tf.createTransformation(crs84, map.reference);
        const heights = new Map();
        const heightAt = async (x, y) => { const k = `${Math.round(x)}:${Math.round(y)}`; if (!heights.has(k)) { const v = await model.getValuesAt(x, y).catch(() => null); heights.set(k, v ? v.bands[name] : NaN); } return heights.get(k); };
        const world = async (x, y, h) => { const g = lvToGeo.transform(shapes.createPoint(model.reference, [x, y, 0])); return geoToWorld.transform(shapes.createPoint(crs84, [g.x, g.y, h ?? await heightAt(x, y)])); };
        // The camera: `distance` metres from a place on the ground, `pitch` degrees down, facing `yaw` (0 north).
        window.__look = async (x, y, yaw, pitch, distance) => {
            const ground = await heightAt(x, y);
            const r = (yaw * Math.PI) / 180, p = (pitch * Math.PI) / 180;
            const back = distance * Math.cos(p), up = distance * Math.sin(p);
            await map.mapNavigator.lookFrom(await world(x - Math.sin(r) * back, y - Math.cos(r) * back, (Number.isNaN(ground) ? 1500 : ground) + up), yaw, -pitch, 0, {animate: false});
        };
        // The 1 km grid of the tiles, drawn over the picture at the height of the data (so it lies on the terrain
        // where the terrain is shown, and floats where it is not).
        window.__grid = async (on) => {
            document.querySelector(".__grid")?.remove();
            if (!on) return;
            const toView = map.mapToViewTransformation;
            const [w, h] = map.viewSize;
            const project = async (x, y) => { try { const v = toView.transform(await world(x, y)); return v.x > -w && v.x < 2 * w && v.y > -h && v.y < 2 * h ? [v.x, v.y] : null; } catch { return null; } };
            const lines = [];
            const sub = 2;
            for (const [sx, sy] of G) {
                const X = sx * 1000, Y = sy * 1000;
                for (const [p0, p1] of [[[X, Y], [X + 1000, Y]], [[X + 1000, Y], [X + 1000, Y + 1000]], [[X + 1000, Y + 1000], [X, Y + 1000]], [[X, Y + 1000], [X, Y]]]) {
                    for (let s2 = 0; s2 < sub; s2++) {
                        const p = [p0[0] + ((p1[0] - p0[0]) * s2) / sub, p0[1] + ((p1[1] - p0[1]) * s2) / sub], q = [p0[0] + ((p1[0] - p0[0]) * (s2 + 1)) / sub, p0[1] + ((p1[1] - p0[1]) * (s2 + 1)) / sub];
                        const [u, v] = await Promise.all([project(...p), project(...q)]);
                        if (u && v && Math.hypot(u[0] - v[0], u[1] - v[1]) < 700) lines.push(`<line x1="${u[0].toFixed(1)}" y1="${u[1].toFixed(1)}" x2="${v[0].toFixed(1)}" y2="${v[1].toFixed(1)}" stroke="#ffe14a" stroke-width="1.4" opacity="0.95"/>`);
                    }
                }
            }
            const el = document.createElement("div");
            el.className = "__grid";
            el.innerHTML = `<svg width="${w}" height="${h}">${lines.join("")}</svg>`;
            map.domNode.appendChild(el);
        };
        return {levels: model.levelCount, extent: model.getDataExtent().map(Math.round)};
    }, [urls, have.map((t) => [t.x, t.y])]);
    console.log("model", JSON.stringify(info));

    const settle = async (max = 12000) => { const t0 = Date.now(); let quiet = 0; while (Date.now() - t0 < max && quiet < 800) { await wait(100); quiet = (await page.evaluate(() => window.__pending())) === 0 ? quiet + 100 : 0; } await wait(1500); return Date.now() - t0; };
    const shot = async (name, caption, {grid = false, immediate = false} = {}) => {
        const waited = immediate ? (await wait(250), 250) : await settle();
        if (grid) await page.evaluate(() => window.__grid(true));
        await page.screenshot({path: `${out}${name}.png`});
        if (grid) await page.evaluate(() => window.__grid(false));
        shots.push({name, caption, waitedMs: waited, tiles: await page.evaluate(() => window.__tiles())});
        console.log(name, "|", caption, "|", waited, "ms");
    };
    const look = (x, y, yaw, pitch, distance) => page.evaluate((a) => window.__look(...a), [x, y, yaw, pitch, distance]);
    const cx = (BOX[0] + BOX[2]) * 500, cy = (BOX[1] + BOX[3]) * 500, span = Math.max(BOX[2] - BOX[0], BOX[3] - BOX[1]) * 1000;
    const px = border.x * 1000 + 500, py = border.y * 1000 + 500;
    // A. Everything that was loaded, from above.
    await look(cx, cy, 0, 89, span * 1.25);
    await wait(25000);
    await shot("A1-all-from-above", "The 500 items from above");
    await shot("A2-all-with-tiles", "The same, with the outline of every tile that exists (no outline: no tile)", {grid: true});
    // B. Close, from above, at a place where tiles are missing next to tiles that exist.
    await look(px, py, 0, 89, 4500);
    await shot("B1-close-from-above", "Close, from above, at the border between tiles and no tiles");
    await shot("B2-close-from-above-tiles", "The same, with the existing tiles outlined", {grid: true});
    // C. Tilted 45° there, in four directions, each with and without the outlines.
    for (const [yaw, word] of [[0, "north"], [90, "east"], [180, "south"], [270, "west"]]) {
        await look(px, py, yaw, 45, 4500);
        await shot(`C-tilt45-${word}`, `Tilted 45°, looking ${word}`);
        await shot(`C-tilt45-${word}-tiles`, `Looking ${word}, existing tiles outlined`, {grid: true});
    }
    // D. A pan across the border in 500 m steps, looking north: just after each move and settled.
    for (let k = 0; k < 7; k++) {
        await look(px - 1500 + k * 500, py, 0, 45, 4500);
        await shot(`D-pan-${k + 1}a-just-moved`, `Pan, step ${k + 1} of 7, 0.25 s after the move`, {immediate: true});
        await shot(`D-pan-${k + 1}b-settled`, `Pan, step ${k + 1} of 7, settled`);
    }
    await look(px, py, 0, 45, 4500);
    await shot("D-pan-middle-tiles", "The middle of the pan, existing tiles outlined", {grid: true});
    // E. The same place from further and nearer: does the wall move with the distance?
    for (const d of [12000, 8000, 5000, 3000, 1800]) {
        await look(px, py, 0, 45, d);
        await shot(`E-distance-${String(d).padStart(5, "0")}m`, `The same place from ${d} m`);
        await shot(`E-distance-${String(d).padStart(5, "0")}m-tiles`, `From ${d} m, existing tiles outlined`, {grid: true});
    }
} catch (e) { console.log("FAILED", String(e).slice(0, 500)); await page.screenshot({path: `${out}failed.png`}); }
writeFileSync(new URL("./shots-ragged.json", import.meta.url).pathname, JSON.stringify({problems, shots}, null, 1));
console.log(JSON.stringify({problems, images: shots.length, tiles: shots.at(-1)?.tiles}));
await browser.close();
