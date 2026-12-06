import {
    Alert, Autocomplete, Box, Button, Checkbox, Chip, Collapse, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, Stack, TextField,
    ToggleButton, ToggleButtonGroup, Typography,
} from "@mui/material";
import {useEffect, useMemo, useState} from "react";
import {DEFAULT_SIGNERS, elevationHint, type StacItemJson} from "stac-finder";
import {cogSources, type CogSources} from "stac-finder/cog";
import {mono} from "../shared/theme.js";
import {problemOf} from "../shared/workspace.js";
import {relay} from "./explorer/endpoints.js";
import {explorer, useExplorer} from "./explorer/state/explorer.js";
import {dateOf} from "./explorer/util.js";
import {handoff, useHandoff, type HandoffRequest} from "./handoff.js";

type Combine = "mosaic" | "day" | "month" | "year";

/** A kind of GeoTIFF asset the items have: one key, or (catalogs that put the item's id in every key) one suffix. */
interface AssetKind { label: string; keys: string[]; items: number; /** Ground sample distance in metres, when the catalog says. */ gsd?: number; perItem: boolean }

/**
 * The GeoTIFF assets of the items, by kind. Most catalogs use the same key in every item (`red`, `B04`). Some put
 * the item's id in it (swisstopo: `{id}_2_2056_5728.tif`): those are one kind per ending, not one per item.
 */
function tiffAssets(items: StacItemJson[]): AssetKind[] {
    const kinds = new Map<string, AssetKind>();
    for (const item of items) {
        for (const [key, asset] of Object.entries(item.assets ?? {})) {
            if (!/^image\/tiff/.test(String((asset as { type?: string }).type ?? ""))) continue;
            const perItem = key.startsWith(item.id) && key.length > item.id.length;
            const a = asset as Record<string, unknown>;
            const gsd = typeof a.gsd === "number" ? a.gsd : typeof a["eo:gsd"] === "number" ? a["eo:gsd"] as number : undefined;
            const label = `${perItem ? `…${key.slice(item.id.length)}` : key}${gsd !== undefined ? ` · ${gsd} m` : ""}`;
            const kind = kinds.get(label) ?? {label, keys: [], items: 0, perItem, ...(gsd !== undefined ? {gsd} : {})};
            kind.keys.push(key);
            kind.items++;
            kinds.set(label, kind);
        }
    }
    return [...kinds.values()];
}

/**
 * The hand-off, and the only place this demo uses both libraries: the items selected in the explorer become a plain
 * list of sources (`cogSources`, stac-finder), and the list becomes a model (`GeoTiffTileSetModel.create`,
 * ria-geotiff). The list is shown as it is, because any other way of writing it would do.
 */
export function OpenAsCog() {
    const request = useHandoff();
    return request ? <HandoffDialog key={request.items.map((i) => i.id).join("|")} request={request}/> : null;
}

function HandoffDialog({request}: { request: HandoffRequest }) {
    const s = useExplorer();
    const {items} = request;
    const collection = s.collection && items.every((i) => i.collection === s.collection!.id) ? s.collection : null;
    const days = new Set(items.map((i) => dateOf(i).slice(0, 10)).filter(Boolean));
    const available = useMemo(() => tiffAssets(items), [items]);
    const [combine, setCombine] = useState<Combine>(request.combine ?? "mosaic");
    // The kinds chosen, by label; none means every GeoTIFF data asset.
    const [kinds, setKinds] = useState<string[]>(() => available.filter((k) => (request.assets ? k.keys.some((key) => request.assets!.includes(key))
        : request.assetsMatching ? k.keys.some((key) => new RegExp(request.assetsMatching!).test(key)) : false)).map((k) => k.label)
        // The same data at several resolutions (one file per tile and per resolution): one of them, the lightest.
        .concat(!request.assets && !request.assetsMatching && available.length > 1 && available.every((k) => k.perItem)
            ? [[...available].sort((a, b) => (b.gsd ?? 0) - (a.gsd ?? 0))[0].label] : []));
    const assets = useMemo(() => available.filter((k) => kinds.includes(k.label)).flatMap((k) => k.keys), [available, kinds]);
    const [terrain, setTerrain] = useState(request.terrain ?? false);
    const [showJson, setShowJson] = useState(false);
    const [opening, setOpening] = useState(false);
    const hint = collection ? elevationHint(collection.raw) : null;
    useEffect(() => { if (request.terrain === undefined) setTerrain(hint !== null); }, [hint]);

    // items → sources: one call, no request. Its problems come with codes.
    const built = useMemo((): { sources?: CogSources; error?: ReturnType<typeof problemOf> } => {
        try {
            // In a mosaic the first file with data shows: the newest items go first.
            const ordered = combine === "mosaic" ? [...items].sort((a, b) => (dateOf(a) < dateOf(b) ? 1 : dateOf(a) > dateOf(b) ? -1 : 0)) : items;
            // The chosen kinds, as the assets each item has of them (a key that holds the item's id is its own).
            const wanted = new Set(assets);
            const input = assets.length ? ordered.map((i) => ({...i, assets: Object.fromEntries(Object.entries(i.assets ?? {}).filter(([k]) => wanted.has(k)))})) : ordered;
            return {sources: cogSources(input, {...(combine !== "mosaic" ? {per: combine} : {}), ...(collection ? {collection: collection.raw} : {})})};
        } catch (e) {
            return {error: problemOf(e)};
        }
    }, [items, combine, assets, collection]);
    const h = built.sources;
    const eager = h ? h.spec.sources.filter((x) => !x.lazy).length : 0;
    // The selection against what the search found (when these items come from the results shown).
    const matched = s.pages.at(-1)?.matched?.value;
    const fromResults = items.length > 1 && items.every((i) => i.collection === s.collection?.id);
    const total = matched ?? s.items.length;
    const partial = fromResults && !s.picked && (items.length < total || s.hasMore);
    const found = matched !== undefined ? matched.toLocaleString() : s.hasMore ? `${s.items.length.toLocaleString()} or more` : s.items.length.toLocaleString();
    // Terrain is one band of heights.
    const terrainNeedsOne = terrain && !!h && h.bands.length > 1;
    const lazy = h?.spec.sources.filter((x) => x.lazy).length ?? 0;

    const open = async () => {
        if (!h || !handoff.workspace) return;
        setOpening(true);
        const title = collection?.title ?? items[0].collection ?? "Items";
        const label = items.length === 1 ? `${items[0].id}${kinds.length ? ` · ${kinds.join(", ")}` : ""}`
            : `${title} · ${h.periods?.length ? `${h.periods.length} periods` : `${items.length} items`}`;
        // The dialog makes way: the map says how far the opening is, and the Layers tab is where to look next.
        handoff.close();
        explorer.setStep("layer");
        // The spec is stac-finder's, as it is; whether it is terrain is this dialog's to say. How it is run (signing the
        // Planetary Computer's URLs, the demo's relay) is the runtime.
        await handoff.workspace.open(label, {...h.spec, ...(terrain ? {terrain: true} : {})},
            {note: `${items.length} item${items.length === 1 ? "" : "s"} of ${s.client ? new URL(s.client.url).hostname : "a catalog"}`,
                attribution: collection?.license ? `License: ${collection.license}` : undefined},
            {signers: DEFAULT_SIGNERS, rewriteUrl: relay});
        setOpening(false);
    };

    return (
        <Dialog open onClose={() => handoff.close()} maxWidth="sm" fullWidth>
            <DialogTitle sx={{pb: 0.5}}>Show {items.length === 1 ? "this item" : `${items.length} items`} on the map as one layer</DialogTitle>
            <DialogContent>
                <Typography variant="caption" color="text.secondary" component="div" sx={{mb: 1.5}}>
                    {collection?.title ?? items[0].collection ?? ""}{days.size ? ` · ${days.size} date${days.size === 1 ? "" : "s"} (${[...days].sort()[0]}${days.size > 1 ? ` to ${[...days].sort().at(-1)}` : ""})` : ""}
                </Typography>
                <Stack spacing={1.75}>
                    {request.about && <Alert severity="info" icon={false}>{request.about}</Alert>}
                    {items.length > 1 && <Box>
                        <Typography variant="subtitle2" sx={{mb: 0.5}}>How to combine them</Typography>
                        <ToggleButtonGroup exclusive size="small" value={combine} onChange={(_, v: Combine | null) => { if (v) setCombine(v); }}>
                            <ToggleButton value="mosaic">One mosaic</ToggleButton>
                            <ToggleButton value="day">Time series, by day</ToggleButton>
                            <ToggleButton value="month">by month</ToggleButton>
                            <ToggleButton value="year">by year</ToggleButton>
                        </ToggleButtonGroup>
                        <Typography variant="caption" color="text.secondary" component="div" sx={{mt: 0.5}}>
                            {combine === "mosaic" ? "All items side by side in one layer; where they overlap, the newest with data shows."
                                : "The items of each period are one mosaic; the layer gets a time slider and can swipe two periods."}</Typography>
                    </Box>}
                    <Autocomplete multiple size="small" options={available.map((a) => a.label)} value={kinds} onChange={(_, v) => setKinds(v)}
                        renderOption={(props, k) => <li {...props} key={k}><Box sx={{fontFamily: mono, fontSize: 12.5, flex: 1}}>{k}</Box>
                            <Typography variant="caption" color="text.secondary">in {available.find((a) => a.label === k)?.items} of {items.length}</Typography></li>}
                        renderInput={(params) => <TextField {...params} label="Assets to use" placeholder={kinds.length ? "" : "All GeoTIFF data assets"}
                            helperText={kinds.length ? undefined : `Leave empty to use every GeoTIFF data asset (${available.length} kind${available.length === 1 ? "" : "s"}); bands open only when a style needs them.`}/>}/>
                    <Box>
                        <FormControlLabel label="These are heights: show them as terrain" control={<Checkbox size="small" checked={terrain} onChange={(_, v) => setTerrain(v)}/>}/>
                        {hint && <Typography variant="caption" color="text.secondary" component="div">The collection looks like elevation: {hint}.</Typography>}
                        {terrainNeedsOne && <Alert severity="warning" sx={{mt: 1}}>Terrain is one band of heights, and these assets give {h!.bands.length}. Choose one kind under “Assets to use”.</Alert>}
                    </Box>
                    {partial && <Alert severity="warning">
                        These are {items.length.toLocaleString()} of the {found} items the search found. The layer will cover only these: where no item
                        was selected there is nothing to show.</Alert>}
                    {h && eager > 500 && <Alert severity="info">
                        {eager.toLocaleString()} files are opened before the layer appears, one small request each. This takes a while; the map shows how far it is.</Alert>}
                    {built.error && <Alert severity="error">{built.error.message}{built.error.details.map((d) => <Typography key={d} variant="caption" component="div">{d}</Typography>)}</Alert>}
                    {h && (
                        <Box>
                            <Typography variant="subtitle2">The list of sources</Typography>
                            <Typography variant="caption" color="text.secondary" component="div">
                                {h.spec.sources.length} file{h.spec.sources.length === 1 ? "" : "s"} ({h.spec.sources.length - lazy} opened at once, {lazy} when a style first needs them) · {h.bands.length} band{h.bands.length === 1 ? "" : "s"}
                                {h.periods?.length ? ` · ${h.periods.length} periods` : ""}{h.reference ? ` · ${h.reference}` : ""}
                            </Typography>
                            {h.skipped.length > 0 && <Alert severity="info" sx={{py: 0, mt: 0.5}}>
                                {h.skipped.length} asset{h.skipped.length === 1 ? "" : "s"} left out: {[...new Set(h.skipped.map((x) => x.reason.code))].join(", ")}</Alert>}
                            <Stack direction="row" spacing={0.5} useFlexGap sx={{flexWrap: "wrap", mt: 0.75}}>
                                {h.bands.slice(0, 30).map((b) => <Chip key={b.name} label={b.role && b.role !== b.name ? `${b.name} = ${b.role}` : b.name} color={b.open ? "primary" : "default"} variant="outlined"
                                    sx={{height: 22, fontSize: 12.5, fontFamily: mono}}/>)}
                                {h.bands.length > 30 && <Chip label={`+${h.bands.length - 30}`} sx={{height: 22, fontSize: 12.5}}/>}
                            </Stack>
                            <Button size="small" sx={{mt: 0.5}} onClick={() => setShowJson(!showJson)}>{showJson ? "Hide" : "Show"} it as JSON</Button>
                            <Collapse in={showJson}>
                                <Box component="pre" sx={{m: 0, p: 1, borderRadius: 1, bgcolor: "background.default", fontFamily: mono, fontSize: 12.5, overflow: "auto", maxHeight: 260}}>
                                    {JSON.stringify(h.spec.sources.slice(0, 6), null, 2)}{h.spec.sources.length > 6 ? `\n… and ${h.spec.sources.length - 6} more` : ""}
                                </Box>
                            </Collapse>
                        </Box>
                    )}
                </Stack>
            </DialogContent>
            <DialogActions>
                <Button onClick={() => handoff.close()}>Cancel</Button>
                <Button variant="contained" disabled={!h || opening || terrainNeedsOne} onClick={() => void open()}>{opening ? "Opening…" : "Show on map"}</Button>
            </DialogActions>
        </Dialog>
    );
}
