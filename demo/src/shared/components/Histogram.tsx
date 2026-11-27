import {Box, Chip, Stack, Typography} from "@mui/material";
import {BarChart} from "@mui/x-charts/BarChart";
import type {GeoTiffTileSetModel} from "ria-geotiff";
import {fmt} from "../theme.js";

const COLORS = ["#f87171", "#4ade80", "#60a5fa"];

/**
 * The statistics of what the style reads (`model.getStatistics()`: one entry per band or expression), as
 * histograms, with the range the stretch resolved to (`getResolvedStretches()`).
 */
export function Histogram({model}: { model: GeoTiffTileSetModel }) {
    const statistics = model.getStatistics();
    const stretches = model.getResolvedStretches();
    const legend = model.getLegend();
    const names = legend?.kind === "rgb" ? legend.channels.map((c) => c.source) : [legend && "title" in legend && legend.title ? legend.title : "value"];
    const shown = statistics.map((s, i) => ({s, i})).filter((x) => x.s);
    if (!shown.length) return <Typography variant="caption" color="text.secondary">No statistics: the style has a fixed stretch, which needs none.</Typography>;
    const bins = 48;
    // One axis for every series: the ranges that are shown, with a margin. A few bright pixels (clouds, snow)
    // would otherwise squeeze the rest into one bar.
    const lows = shown.map(({s, i}) => stretches[i]?.min ?? s!.min), highs = shown.map(({s, i}) => stretches[i]?.max ?? s!.max);
    const span = Math.max(...highs) - Math.min(...lows) || 1;
    const min = Math.max(Math.min(...shown.map(({s}) => s!.min)), Math.min(...lows) - 0.15 * span);
    const max = Math.min(Math.max(...shown.map(({s}) => s!.max)), Math.max(...highs) + 0.15 * span);
    const labels = Array.from({length: bins}, (_, b) => fmt(min + ((b + 0.5) / bins) * (max - min)));
    const series = shown.map(({s, i}) => {
        const h = s!.histogram;
        const data = new Array<number>(bins).fill(0);
        h.counts.forEach((count, k) => {
            const value = h.min + ((k + 0.5) / h.counts.length) * (h.max - h.min);
            const b = Math.floor(((value - min) / (max - min || 1)) * bins);
            if (b >= 0 && b < bins) data[b] += count;
        });
        return {data, label: names[i] ?? `source ${i + 1}`, color: shown.length > 1 ? COLORS[i % 3] : "#38bdf8", stack: undefined};
    });
    return (
        <Box>
            <BarChart height={150} series={series} xAxis={[{data: labels, scaleType: "band", tickLabelInterval: (_, index) => index % 12 === 0}]}
                yAxis={[{position: "none"}]} margin={{left: 4, right: 4, top: 8, bottom: 4}} hideLegend skipAnimation/>
            <Stack sx={{flexWrap: "wrap"}} direction="row" spacing={0.75} useFlexGap>
                {shown.map(({s, i}) => (
                    <Chip key={i} variant="outlined" sx={{height: 20, fontSize: 10.5}}
                        label={`${shown.length > 1 ? `${names[i] ?? i}: ` : ""}shown ${fmt(stretches[i]?.min)} – ${fmt(stretches[i]?.max)} · data ${fmt(s!.min)} – ${fmt(s!.max)}${s!.declared ? " · declared" : ""}`}/>
                ))}
            </Stack>
        </Box>
    );
}
