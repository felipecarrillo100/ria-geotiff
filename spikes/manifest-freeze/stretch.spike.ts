// Spike 2: how far statistics-based stretches (percentile, stddev, minmax) move with the statistics sample, the
// area and the histogram, on real COGs of the session's catalogs. A frozen style format must say whether a saved
// style stores the rule (and the result may move) or the resolved range.
import {writeFileSync} from "node:fs";
import {it} from "vitest";
import {GeoTiffTileSetModel} from "../../src/index.js";
import {StacClient, type StacItemJson} from "../../src/stac/index.js";
import {referenceWkt} from "../../demo/src/references.js";

const STRETCHES = {p2_98: {type: "percentile", low: 2, high: 98}, p0_5_99_5: {type: "percentile", low: 0.5, high: 99.5}, stddev2: {type: "stddev", n: 2}, minmax: {type: "minmax"}} as const;
const SIZES = [64, 128, 256, 512, 1024, 2048];

async function sources(): Promise<{ name: string; url: string; sign?: boolean }[]> {
    const es = await StacClient.connect("https://earth-search.aws.element84.com/v1");
    const [s2] = await es.search({collections: ["sentinel-2-c1-l2a"], area: [-43.927, -19.99, -43.861, -19.946], datetime: "2024-09-02", maxItems: 1}).collect(1);
    const [ls] = await es.search({collections: ["landsat-c2-l2"], area: [-43.927, -19.99, -43.861, -19.946], datetime: "2024-09-01/2024-09-30", maxItems: 1}).collect(1);
    const href = (i: StacItemJson | undefined, k: string) => i?.assets[k]?.href;
    return [
        {name: `Sentinel-2 red (${s2?.id})`, url: href(s2, "red")!},
        {name: "Copernicus DEM 30 m (S20 W044)", url: "https://copernicus-dem-30m.s3.amazonaws.com/Copernicus_DSM_COG_10_S20_00_W044_00_DEM/Copernicus_DSM_COG_10_S20_00_W044_00_DEM.tif"},
        ...(href(ls, "nir08")?.startsWith("https") ? [{name: `Landsat nir08 (${ls?.id})`, url: href(ls, "nir08")!}] : []),
    ].filter((s) => s.url);
}

it("measures stretch drift", async () => {
    const lines: string[] = [];
    for (const src of await sources()) {
        const model = await GeoTiffTileSetModel.create({url: src.url, pool: null, resolveReference: referenceWkt, statisticsSize: 4096,
            style: {render: {type: "pseudocolor", band: "b1", stretch: STRETCHES.p2_98}}});
        const info = model.getModelInfo();
        const [minX, minY, maxX, maxY] = (() => { const b = model.bounds; return [b.x, b.y, b.x + b.width, b.y + b.height]; })();
        const whole: [number, number, number, number] = [minX, minY, maxX, maxY];
        const quarter: [number, number, number, number] = [minX + (maxX - minX) * 0.25, minY + (maxY - minY) * 0.25, minX + (maxX - minX) * 0.5, minY + (maxY - minY) * 0.5];
        const rangeOf = async (size: number, stretch: unknown, area: [number, number, number, number]) => {
            const m = await GeoTiffTileSetModel.create({url: src.url, pool: null, resolveReference: referenceWkt, statisticsSize: size,
                style: {render: {type: "pseudocolor", band: "b1", stretch: stretch as never}}});
            await m.computeStatistics(area);
            const [r] = m.getResolvedStretches();
            const [s] = m.getStatistics();
            m.dispose();
            return {min: r.min, max: r.max, stats: s};
        };
        lines.push(`\n## ${src.name}\n\n${info.width} × ${info.height}, ${info.bitsPerSample}-bit, ${info.isCog ? "COG" : "not a COG"}\n`);
        lines.push("| Stretch | Reference (4096 points) | " + SIZES.map((n) => `${n}`).join(" | ") + " | Quarter of the area (512) |");
        lines.push("|---|---|" + SIZES.map(() => "---").join("|") + "|---|");
        for (const [key, stretch] of Object.entries(STRETCHES)) {
            const ref = await rangeOf(4096, stretch, whole);
            const width = ref.max - ref.min || 1;
            const drift = async (size: number, area: [number, number, number, number]) => {
                const r = await rangeOf(size, stretch, area);
                const d = Math.max(Math.abs(r.min - ref.min), Math.abs(r.max - ref.max)) / width * 100;
                return `${d.toFixed(1)} %`;
            };
            const cells = [];
            for (const n of SIZES) cells.push(await drift(n, whole));
            lines.push(`| ${key} | ${ref.min.toFixed(4)} … ${ref.max.toFixed(4)} | ${cells.join(" | ")} | ${await drift(512, quarter)} |`);
            if (key === "p2_98" && ref.stats) {
                const bin = (ref.stats.histogram.max - ref.stats.histogram.min) / ref.stats.histogram.counts.length;
                lines.push(`| (histogram) | min ${ref.stats.min} · max ${ref.stats.max} · bin width ${bin.toFixed(4)} = ${(bin / width * 100).toFixed(1)} % of the p2–98 range | | | | | | | |`);
            }
        }
        model.dispose();
    }
    const out = "# Stretch drift spike\n\nDrift: the largest change of either end of the range, in % of the reference range (4096 sample points over the whole file).\n" + lines.join("\n");
    console.log(out);
    writeFileSync("spikes/manifest-freeze/stretch-results.md", out + "\n");
});
