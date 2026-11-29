import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import DownloadIcon from "@mui/icons-material/Download";
import LayersIcon from "@mui/icons-material/Layers";
import RefreshIcon from "@mui/icons-material/Refresh";
import ZoomInMapIcon from "@mui/icons-material/ZoomInMap";
import {Alert, Box, Button, Checkbox, FormControlLabel, IconButton, LinearProgress, Stack, Switch, Tooltip, Typography} from "@mui/material";
import {useEffect} from "react";
import {itemKey, itemMediaTypes, type StacItemJson} from "stac-finder";
import {handoff} from "../../handoff.js";
import {Thumbnail} from "../components/Thumbnail.js";
import {Timeline} from "../components/Timeline.js";
import {bucketOf, byDays, DISPLAY_PAGE, drawnItems, explorer, shownItems, useExplorer} from "../state/explorer.js";
import {cloudOf, dateOf, explainError, itemBbox, thumbnailOf} from "../util.js";
import {PickOutcomeNote} from "./PickOutcomeNote.js";

const hasTiff = (item: StacItemJson) => itemMediaTypes(item).some((t) => /^image\/tiff/.test(t));

/**
 * One item, on two short lines. The checkbox selects (through the map, so the footprint follows); a click on the
 * row shows the item's details and selects nothing; the mouse on the row highlights its footprint.
 */
function Row({item, thumbnails}: { item: StacItemJson; thumbnails: boolean }) {
    const s = useExplorer();
    const key = itemKey(item);
    const cloud = cloudOf(item);
    const chosen = !!s.chosen[key];
    const box = itemBbox(item);
    return (
        <Box id={`row-${key}`} role="row" aria-selected={chosen} tabIndex={0}
            onClick={() => explorer.selectItem(key)} onKeyDown={(e) => { if (e.key === " ") { e.preventDefault(); explorer.toggleChosen(key); } else if (e.key === "Enter") explorer.selectItem(key); }}
            onMouseEnter={() => explorer.hoverItem(key)} onMouseLeave={() => explorer.hoverItem(null)}
            sx={{display: "flex", alignItems: "center", gap: 1, pl: 0.5, pr: 0.5, py: 0.5, cursor: "pointer", borderBottom: 1, borderColor: "divider", outline: "none",
                bgcolor: chosen ? "rgba(56,189,248,0.14)" : "transparent",
                boxShadow: s.selectedItem === key ? (t) => `inset 3px 0 0 ${t.palette.primary.main}` : "none",
                "&:hover, &:focus-visible": {bgcolor: chosen ? "rgba(56,189,248,0.2)" : "action.hover"}}}>
            <Checkbox size="small" checked={chosen} sx={{p: 0.75}} slotProps={{input: {"aria-label": `Select ${item.id}`}}}
                onClick={(e) => { e.stopPropagation(); explorer.toggleChosen(key); }}/>
            {thumbnails && <Thumbnail src={thumbnailOf(item as never)} size={40}/>}
            <Box sx={{minWidth: 0, flex: 1}}>
                <Typography variant="body2" sx={{fontWeight: 600, lineHeight: 1.35}}>{dateOf(item).replace("T", " ").slice(0, 16) || "No date"}</Typography>
                <Typography variant="caption" color="text.secondary" component="div" noWrap title={item.id}>{item.id}</Typography>
            </Box>
            {!hasTiff(item) && <Tooltip title="This item has no GeoTIFF asset: it cannot be shown as a layer here"><Typography variant="caption" color="warning.main" sx={{flex: "none"}}>no GeoTIFF</Typography></Tooltip>}
            {cloud !== undefined && <Tooltip title="Cloud cover"><Typography variant="body2" color="text.secondary" sx={{flex: "none", width: 52, textAlign: "right"}}>☁ {cloud.toFixed(0)} %</Typography></Tooltip>}
            {box && <Tooltip title="Zoom to this item"><IconButton size="small" aria-label={`Zoom to ${item.id}`} onClick={(e) => { e.stopPropagation(); explorer.zoomTo(box); }}><ZoomInMapIcon fontSize="inherit"/></IconButton></Tooltip>}
        </Box>
    );
}

export function ResultsPanel() {
    const s = useExplorer();
    const last = s.pages.at(-1);
    const matched = last?.matched;
    const shown = shownItems(s);
    const start = s.view * DISPLAY_PAGE;
    const more = s.hasMore && s.items.length < s.form.maxItems;
    const canNext = s.items.length > start + DISPLAY_PAGE || more;
    const paged = s.view > 0 || canNext;
    const chosen = Object.values(s.chosen);
    const chosenHere = shown.filter((i) => s.chosen[itemKey(i)]).length;
    // An item selected on the map: its row comes into view (its page is already shown).
    useEffect(() => {
        const key = s.reveal?.key;
        if (key) requestAnimationFrame(() => document.getElementById(`row-${key}`)?.scrollIntoView({block: "nearest"}));
    }, [s.reveal?.n, s.view]);
    const download = () => {
        const blob = new Blob([JSON.stringify(explorer.itemCollection(chosen.length ? "chosen" : "loaded"), null, 2)], {type: "application/geo+json"});
        const a = Object.assign(document.createElement("a"), {href: URL.createObjectURL(blob), download: `${s.collection?.id ?? "items"}.json`});
        a.click();
        URL.revokeObjectURL(a.href);
    };
    // The timeline: the loaded items per month, or per day when they span under two months.
    const days = byDays(s.items);
    const counts = new Map<string, number>();
    for (const i of s.items) { const b = bucketOf(i, days); if (b) counts.set(b, (counts.get(b) ?? 0) + 1); }
    const buckets = [...counts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([label, count]) => ({label, count}));
    if (!s.items.length && !s.searching && !s.searchError && !s.pages.length) {
        return <Typography color="text.secondary" sx={{p: 2}}>Run a search to see items here.</Typography>;
    }
    // A column of placeholders says nothing: previews are shown when some item has one.
    const thumbnails = shown.some((i) => !!thumbnailOf(i as never));
    const drawn = drawnItems(s);
    const foundText = matched ? matched.value.toLocaleString() : s.hasMore ? `${s.items.length.toLocaleString()}+` : s.items.length.toLocaleString();
    const total = matched ? `${matched.exact ? "" : "about "}${matched.value.toLocaleString()}` : null;
    return (
        <Stack sx={{flex: 1, minHeight: 0}}>
            <Box sx={{px: 2, pt: 1.5, pb: 1, flex: "none"}}>
                <Stack direction="row" sx={{alignItems: "center"}}>
                    <Box sx={{flex: 1, minWidth: 0}}>
                        <Typography variant="subtitle1" role="status" aria-live="polite" sx={{fontWeight: 600, lineHeight: 1.3}}>
                            {s.items.length ? `${s.items.length.toLocaleString()} item${s.items.length === 1 ? "" : "s"}` : s.searching ? "Searching…" : "No items"}
                            {total && String(matched!.value) !== String(s.items.length) ? ` of ${total}` : s.hasMore ? ", more available" : ""}
                        </Typography>
                        <Typography variant="caption" color="text.secondary" component="div" noWrap>
                            {s.collection?.title ?? s.collection?.id ?? ""}
                            {s.picked && !s.picked.error ? ` · picked among ${s.picked.found.toLocaleString()} found` : ""}
                            {s.items.length >= s.form.maxItems && s.hasMore ? ` · stopped at ${s.form.maxItems.toLocaleString()}` : ""}
                        </Typography>
                    </Box>
                    <Tooltip title="Search again by itself when the search or the map view changes">
                        <FormControlLabel sx={{mr: 0.5}} control={<Switch size="small" checked={s.autoUpdate} onChange={(e) => explorer.setAutoUpdate(e.target.checked)}/>}
                            label={<Typography variant="caption">Auto</Typography>}/>
                    </Tooltip>
                    <Tooltip title={`Search again${s.fetchedAt ? ` (last at ${new Date(s.fetchedAt).toLocaleTimeString()})` : ""}`}><span>
                        <IconButton aria-label="Search again" disabled={s.searching} onClick={() => explorer.reload()}><RefreshIcon fontSize="small"/></IconButton></span></Tooltip>
                    <Tooltip title={chosen.length ? "Download the selected items as a GeoJSON item collection" : "Download every loaded item as a GeoJSON item collection"}><span>
                        <IconButton aria-label="Download the items" disabled={!s.items.length} onClick={download}><DownloadIcon fontSize="small"/></IconButton></span></Tooltip>
                </Stack>
                {s.picked && !s.picked.error && <PickOutcomeNote/>}
                {buckets.length > 1 && <Timeline buckets={buckets} value={s.bucket} onChange={(b) => explorer.setBucket(b)} unit={days ? "day" : "month"}/>}
                {s.dirty && !s.autoUpdate && (
                    <Alert severity="warning" sx={{mt: 1}} action={<Button color="inherit" onClick={() => explorer.reload()}>Search again</Button>}>
                        The search changed since these results.</Alert>
                )}
                {s.searching && <LinearProgress sx={{mt: 1}}/>}
                {s.searchError && <Alert severity="error" sx={{mt: 1}}><strong>{explainError(s.searchError).title}</strong><br/>{explainError(s.searchError).hint}</Alert>}
                {!s.items.length && !s.searching && !s.searchError && (
                    <Alert severity="info" sx={{mt: 1}} action={<Stack>
                        {s.form.area !== "world" && <Button color="inherit" onClick={() => { explorer.setForm({area: "world"}); void explorer.runSearch(); }}>Search the world</Button>}
                        {(s.form.from || s.form.to) && <Button color="inherit" onClick={() => { explorer.setForm({from: "", to: ""}); void explorer.runSearch(); }}>Any period</Button>}
                        {s.form.maxCloud !== null && <Button color="inherit" onClick={() => { explorer.setForm({maxCloud: null}); void explorer.runSearch(); }}>Any cloud cover</Button>}
                        {!!s.form.formats.length && <Button color="inherit" onClick={() => { explorer.setForm({formats: []}); void explorer.runSearch(); }}>Any format</Button>}
                    </Stack>}>No item matches. Widen the search:</Alert>
                )}
            </Box>

            {/* The selection: one bar, always in the same place. What it says is the map's selection. */}
            {!!shown.length && (
                <Box sx={{display: "flex", alignItems: "center", gap: 0.5, pl: 0.5, pr: 1.5, py: 0.5, flex: "none", borderTop: 1, borderBottom: 1, borderColor: "divider", bgcolor: "background.default"}}>
                    <Tooltip title={chosenHere === shown.length ? "Clear the selection" : "Select every item listed"}>
                        <Checkbox size="small" sx={{p: 0.75}} checked={chosenHere === shown.length} indeterminate={chosenHere > 0 && chosenHere < shown.length}
                            slotProps={{input: {"aria-label": "Select every item of this page"}}}
                            onChange={(e) => (e.target.checked ? explorer.chooseItems(shown) : explorer.unchoose(shown))}/>
                    </Tooltip>
                    <Typography variant="body2" sx={{flex: 1}}>
                        {chosen.length ? <><strong>{chosen.length.toLocaleString()}</strong> of {foundText} found selected</>
                            : <Box component="span" sx={{color: "text.secondary"}}>Tick items, or select footprints on the map</Box>}
                    </Typography>
                    {chosen.length > 0 && <Button size="small" onClick={() => explorer.unchoose()}>Clear</Button>}
                    <Button variant="contained" startIcon={<LayersIcon fontSize="small"/>} disabled={!chosen.length} onClick={() => handoff.ask(chosen)}>Show on map</Button>
                </Box>
            )}

            {/* The whole answer, not its first page: loads what is not read yet, then selects all of it. */}
            {!!shown.length && (s.hasMore || drawn.length > chosen.length) && (
                <Box sx={{px: 1.5, py: 0.5, flex: "none", borderBottom: 1, borderColor: "divider", display: "flex", alignItems: "center", gap: 1}}>
                    {s.loadingAll ? <>
                        <Typography variant="caption" sx={{flex: 1}}>Loading every item found: {s.items.length.toLocaleString()} so far…</Typography>
                        <Button size="small" color="warning" onClick={() => explorer.cancelSearch()}>Cancel</Button>
                    </> : <>
                        <Typography variant="caption" color="text.secondary" sx={{flex: 1}}>
                            {s.hasMore ? `${s.items.length.toLocaleString()} of ${foundText} items are loaded.` : `${drawn.length.toLocaleString()} items have a footprint on the map.`}</Typography>
                        <Button size="small" onClick={() => void explorer.selectAllFound()}>Select all {foundText} found</Button>
                    </>}
                </Box>
            )}

            <Box role="table" aria-label="Items found" sx={{overflow: "auto", flex: 1, minHeight: 0, opacity: s.searching && s.pages.length === 0 ? 0.45 : 1, transition: "opacity .2s"}}>
                {shown.map((item) => <Row key={itemKey(item)} item={item} thumbnails={thumbnails}/>)}
            </Box>

            {(paged || s.searching) && (
                <Stack direction="row" spacing={1} sx={{alignItems: "center", px: 1.5, py: 0.75, borderTop: 1, borderColor: "divider", flex: "none"}}>
                    <Typography variant="caption" color="text.secondary" sx={{flex: 1}}>{shown.length ? `Showing ${(start + 1).toLocaleString()}–${(start + shown.length).toLocaleString()}` : ""}</Typography>
                    {s.searching && <Button size="small" color="warning" onClick={() => explorer.cancelSearch()}>Cancel</Button>}
                    <Button size="small" startIcon={<ChevronLeftIcon/>} disabled={s.view === 0} onClick={() => explorer.previousPage()}>Previous</Button>
                    <Button size="small" endIcon={<ChevronRightIcon/>} disabled={!canNext || s.searching} onClick={() => void explorer.nextPage()}>Next</Button>
                </Stack>
            )}
        </Stack>
    );
}
