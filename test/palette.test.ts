import {readFileSync} from "node:fs";
import {join} from "node:path";
import {afterEach, describe, expect, it} from "vitest";
import {GeoTiffTileSetModel} from "../src/index.js";
import {FIXTURES, startRangeServer, tileData} from "./helpers.js";

type Server = Awaited<ReturnType<typeof startRangeServer>>;
let servers: Server[] = [];
afterEach(async () => {
    await Promise.all(servers.map((s) => s.close()));
    servers = [];
});

/** The colours in a tile (RGBA), as "r,g,b" of the opaque pixels. */
async function coloursOf(model: GeoTiffTileSetModel): Promise<Set<string>> {
    const rgba = new Uint8Array((await tileData(model, {level: 0, x: 0, y: 0})).data as ArrayBuffer);
    const out = new Set<string>();
    for (let i = 0; i < rgba.length; i += 4) if (rgba[i + 3] === 255) out.add(`${rgba[i]},${rgba[i + 1]},${rgba[i + 2]}`);
    return out;
}

// Palette files (a class per pixel, a colour table in the ColorMap tag) failed to open up to 1.1.x: geotiff.js 3
// loads that tag on demand, and it was read synchronously.
describe("palette files", () => {
    // s2-scl-20m.tif's classes 4 and 9, with the fixture's table (make-fixtures.py, section 9).
    const CLASS_4 = "80,175,28", CLASS_9 = "180,75,63";

    for (const name of ["palette-uint8.tif", "palette-uint8-strips.tif"]) {
        it(`open by URL and from a Blob, drawn in the file's colours (${name})`, async () => {
            const s = await startRangeServer();
            servers.push(s);
            for (const model of [await GeoTiffTileSetModel.create({url: `${s.url}/${name}`}),
                await GeoTiffTileSetModel.create({file: new Blob([readFileSync(join(FIXTURES, name))])})]) {
                const style = model.getStyle()!;
                expect(style.render.type).toBe("pseudocolor");
                const colorMap = (style.render as { colorMap: { type: string; entries: unknown[] } }).colorMap;
                expect(colorMap.type).toBe("table");
                expect(colorMap.entries).toHaveLength(256);
                expect(model.getBands()[0].resampling).toBe("nearest");   // classes are not blended
                expect([...await coloursOf(model)].sort()).toEqual([CLASS_4, CLASS_9].sort());
            }
        });
    }
});
