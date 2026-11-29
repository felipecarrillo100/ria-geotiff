import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import DownloadIcon from "@mui/icons-material/Download";
import {Alert, Box, Button, Stack, Typography} from "@mui/material";
import {toManifest, type GeoTiffTileSetModel, type StackManifest} from "ria-geotiff";
import {mono} from "../theme.js";
import type {Entry} from "../workspace.js";

function manifestOf(model: GeoTiffTileSetModel, title: string): StackManifest | string {
    try {
        return toManifest(model, {title});
    } catch (e) {
        return e instanceof Error ? e.message : String(e);   // a file in memory, or a style with functions
    }
}

/**
 * What a model is, and the model as JSON: `toManifest(model)` is the list of sources with the bands and the style,
 * without secrets. Saved, it reopens with `GeoTiffTileSetModel.create({manifest})`.
 */
export function InfoPanel({entry}: { entry: Entry }) {
    const {model} = entry;
    const bands = model.getBands();
    const manifest = manifestOf(model, entry.label);
    const text = typeof manifest === "string" ? "" : JSON.stringify(manifest, null, 2);
    const files = new Set(bands.flatMap((b) => b.locations.map((l) => l.url ?? `file ${l.input}`)));
    const notCog = bands.flatMap((b) => b.locations).filter((l) => l.isCog === false).length;
    const performance = model.getPerformance();
    const save = () => {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([text], {type: "application/json"}));
        a.download = `${entry.label.replace(/[^\w.-]+/g, "_")}.json`;
        a.click();
        URL.revokeObjectURL(a.href);
    };
    return (
        <Stack spacing={1.25}>
            <Typography variant="body2">
                {model.isElevation ? "Terrain" : "Imagery"} · {model.reference.identifier} · {files.size} file{files.size === 1 ? "" : "s"} open · {model.getBandNames().length} band{model.getBandNames().length === 1 ? "" : "s"}
                {model.getPeriods().length > 1 ? ` · ${model.getPeriods().length} periods` : ""}
            </Typography>
            {entry.attribution && <Typography variant="caption" color="text.secondary">{entry.attribution}</Typography>}
            {notCog > 0 && <Alert severity="warning" sx={{py: 0}}>{notCog} file{notCog === 1 ? " is" : "s are"} not cloud optimized: zoomed-out views read more.</Alert>}
            <Typography variant="caption" color="text.secondary">
                {performance.tiles} tiles drawn · {performance.cacheHits} from the cache · read {performance.readMs.toFixed(0)} ms, render {performance.renderMs.toFixed(1)} ms on average · {(performance.cacheBytes / 1048576).toFixed(0)} MiB of decoded tiles
            </Typography>
            {typeof manifest === "string" ? <Alert severity="info" sx={{py: 0}}>No manifest: {manifest}</Alert> : (
                <>
                    <Stack direction="row" spacing={1}>
                        <Button variant="outlined" startIcon={<DownloadIcon/>} onClick={save}>Save as manifest</Button>
                        <Button startIcon={<ContentCopyIcon/>} onClick={() => void navigator.clipboard.writeText(text)}>Copy</Button>
                    </Stack>
                    <Typography variant="caption" color="text.secondary">The model as plain JSON: its sources, their bands and the style. No secrets. Open it again from the Open tab.</Typography>
                    <Box component="pre" sx={{m: 0, p: 1, borderRadius: 1, bgcolor: "background.default", fontFamily: mono, fontSize: 12.5, overflow: "auto", maxHeight: 360}}>{text}</Box>
                </>
            )}
        </Stack>
    );
}
