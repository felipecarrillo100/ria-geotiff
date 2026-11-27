import {Box, Stack, Typography} from "@mui/material";
import type {GeoTiffTileSetModel} from "ria-geotiff";
import {fmt, mono} from "../theme.js";

/** The legend of a model's style, as `model.getLegend()` describes it: a ramp, classes, or the three channels. */
export function LegendView({model}: { model: GeoTiffTileSetModel }) {
    const legend = model.getLegend();
    if (!legend) return null;
    if (legend.kind === "classes") {
        return (
            <Box sx={{display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 0.5}}>
                {legend.entries.map((e) => (
                    <Stack sx={{alignItems: "center"}} key={e.value} direction="row" spacing={0.75}>
                        <Box sx={{width: 12, height: 12, borderRadius: 0.5, bgcolor: e.color, flexShrink: 0}}/>
                        <Typography variant="caption" noWrap>{e.label}</Typography>
                    </Stack>
                ))}
            </Box>
        );
    }
    if (legend.kind === "rgb") {
        return (
            <Stack spacing={0.25}>
                {legend.channels.map((c) => (
                    <Stack sx={{alignItems: "center"}} key={c.name} direction="row" spacing={1}>
                        <Box sx={{width: 10, height: 10, borderRadius: "50%", bgcolor: c.name === "red" ? "#f87171" : c.name === "green" ? "#4ade80" : "#60a5fa"}}/>
                        <Typography variant="caption" sx={{fontFamily: mono, flex: 1}} noWrap>{c.source}</Typography>
                        <Typography variant="caption" color="text.secondary">{fmt(c.min)} – {fmt(c.max)}</Typography>
                    </Stack>
                ))}
            </Stack>
        );
    }
    return (
        <Box>
            {legend.kind === "ramp" && <Box sx={{height: 12, borderRadius: 0.75, background: legend.gradient}}/>}
            <Stack sx={{justifyContent: "space-between"}} direction="row">
                <Typography variant="caption" color="text.secondary">{fmt(legend.min)}</Typography>
                {"title" in legend && legend.title && <Typography variant="caption" sx={{fontFamily: mono}} noWrap>{legend.title}</Typography>}
                <Typography variant="caption" color="text.secondary">{fmt(legend.max)}</Typography>
            </Stack>
        </Box>
    );
}
