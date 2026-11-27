import {
    Alert, Autocomplete, Box, Button, Checkbox, Chip, Collapse, Divider, FormControl, FormControlLabel, InputLabel, List, ListItemButton, ListItemText, MenuItem,
    Select, Slider, Stack, TextField, Typography,
} from "@mui/material";
import {RasterDataType} from "@luciad/ria/model/tileset/RasterDataType.js";
import {useRef, useState} from "react";
import {DEFAULT_SIGNERS, elevationHint, StacClient, type CollectionDetails, type CollectionSummary, type StacSelectionResult} from "stac-finder";
import {cogSources, type CogSources} from "stac-finder/cog";
import {mono} from "../shared/theme.js";
import {problemOf, type Workspace} from "../shared/workspace.js";
import {ENDPOINTS, RECIPES, type PickRule, type Query, type Recipe} from "./recipes.js";

const INPE = "https://data.inpe.br";
/** INPE's files have no CORS headers: the dev server relays them (vite.config.ts). An application needs its own proxy. */
const relay = (url: string) => (url.startsWith(INPE) ? `/inpe${url.slice(INPE.length)}` : url);
const isTiff = (types: string[]) => types.some((t) => t.startsWith("image/tiff"));

const EMPTY: Query = {endpoint: ENDPOINTS[0].url, collection: "", datetime: "", maxCloud: null, rule: "best", assets: "", terrain: false};
const RULES: { value: PickRule; label: string }[] = [
    {value: "best", label: "The best scene (least cloud, covering the view)"},
    {value: "mosaic", label: "A mosaic: the items that cover the view"},
    {value: "month", label: "One per month: a time series"},
    {value: "year", label: "One per year: a time series"},
];

/**
 * From a catalog to a model in four steps, each one call:
 * 1. `StacClient.connect(url)` and `client.collections({area})`;
 * 2. `client.collection(id)`: what the collection has;
 * 3. `client.select({collection, area, datetime, maxCloud, pick})`: the items;
 * 4. `cogSources(items)` then `GeoTiffTileSetModel.create({sources, signers})`.
 * Steps 1 to 3 are stac-finder's, step 4 is the hand-off. The list of sources is shown, as it is: plain JSON.
 */
export function CatalogPanel({workspace}: { workspace: Workspace }) {
    const [query, setQuery] = useState<Query>(EMPTY);
    const [collections, setCollections] = useState<CollectionSummary[]>([]);
    const [details, setDetails] = useState<CollectionDetails | null>(null);
    const [found, setFound] = useState<StacSelectionResult | null>(null);
    const [handoff, setHandoff] = useState<CogSources | null>(null);
    const [showJson, setShowJson] = useState(false);
    const [note, setNote] = useState<string | null>(null);
    const clients = useRef(new Map<string, Promise<StacClient>>());
    const set = (patch: Partial<Query>) => setQuery((q) => ({...q, ...patch}));

    /** One client per catalog: what it learns about the server serves every later search. */
    const clientOf = (url: string): Promise<StacClient> => {
        if (!clients.current.has(url)) {
            const promise = StacClient.connect(url, {rewriteUrl: relay});
            promise.catch(() => clients.current.delete(url));
            clients.current.set(url, promise);
        }
        return clients.current.get(url)!;
    };
    const fail = (e: unknown) => { workspace.problem = problemOf(e); workspace.changed(); };
    const busy = async <T,>(what: string, job: () => Promise<T>): Promise<T | undefined> => {
        workspace.busy = what; workspace.problem = null; workspace.changed();
        try { return await job(); } catch (e) { fail(e); return undefined; } finally { workspace.busy = null; workspace.changed(); }
    };

    // 1. Connect, and list the collections that have data in the view.
    const connect = async (q: Query = query) => {
        setCollections([]); setDetails(null); setFound(null); setHandoff(null);
        const area = workspace.view.viewBoundsLonLat() ?? undefined;
        const list = await busy("Connecting…", async () => (await clientOf(q.endpoint)).collections(area ? {area, include: q.collection ? [q.collection] : []} : {}));
        if (list) setCollections(list);
        return list;
    };

    // 2. What the collection has: bands, properties to filter on, whether it looks like elevation.
    const choose = async (id: string, q: Query = query) => {
        setFound(null); setHandoff(null);
        const d = await busy("Reading the collection…", async () => (await clientOf(q.endpoint)).collection(id));
        if (!d) return undefined;
        setDetails(d);
        const hint = elevationHint(d.raw);
        setQuery((before) => ({...before, ...q, collection: id, terrain: q === query ? hint !== null : q.terrain}));
        setNote(hint ? `Looks like elevation (${hint}): opened as terrain unless you say otherwise.` : null);
        return d;
    };

    // 3. Search and pick.
    const find = async (q: Query = query) => {
        setHandoff(null);
        const area = workspace.view.viewBoundsLonLat();
        if (!area) { setNote("The map shows no ground: zoom to a place first."); return undefined; }
        const pick = q.rule === "best" ? {coverage: "auto" as const} : q.rule === "mosaic" ? {coverage: "best" as const} : {per: q.rule, coverage: "best" as const};
        const result = await busy("Searching…", async () => (await clientOf(q.endpoint)).select({
            collection: q.collection, area, ...(q.datetime ? {datetime: q.datetime} : {}), ...(q.maxCloud !== null ? {maxCloud: q.maxCloud} : {}), pick,
        }));
        if (result) setFound(result);
        return result;
    };

    // 4. The hand-off: items become a list of sources, and the list a model.
    const describe = (result: StacSelectionResult, q: Query = query, d: CollectionDetails | null = details): CogSources | undefined => {
        try {
            const assets = q.assets.split(/[,\s]+/).filter(Boolean);
            const per = q.rule === "month" || q.rule === "year" ? q.rule : undefined;
            const sources = cogSources(result.items, {...(per ? {per} : {}), ...(assets.length ? {assets} : {}), ...(d ? {collection: d.raw} : {})});
            setHandoff(sources);
            return sources;
        } catch (e) {
            fail(e);
            return undefined;
        }
    };
    const open = async (h: CogSources, q: Query = query, d: CollectionDetails | null = details) => {
        const label = `${d?.title ?? q.collection}${h.periods?.length ? ` · ${h.periods.length} periods` : ""}`;
        await workspace.open(label, {
            sources: h.sources,
            signers: DEFAULT_SIGNERS,        // the Planetary Computer's: sources that need signing name their signer
            rewriteUrl: relay,
            ...(q.terrain ? {dataType: RasterDataType.ELEVATION} : {}),
        }, {note: `${new Set(h.from.map((f) => f.item)).size} item(s) of ${new URL(q.endpoint).hostname}`, attribution: d?.license ? `License: ${d.license}` : undefined});
    };

    const runRecipe = async (recipe: Recipe) => {
        const q = recipe.query;
        setQuery(q); setNote(recipe.about);
        await workspace.view.fit(recipe.view);
        await new Promise((r) => setTimeout(r, 1600));   // the search area is what the map shows
        if (!await connect(q)) return;
        const d = await choose(q.collection, q);
        if (!d) return;
        const result = await find(q);
        if (!result) return;
        const h = describe(result, q, d);
        if (h) await open(h, q, d);
    };

    const endpoint = ENDPOINTS.find((e) => e.url === query.endpoint);
    const lazy = handoff?.sources.filter((s) => s.lazy).length ?? 0;
    return (
        <Stack spacing={1.75}>
            <Box>
                <Typography variant="subtitle2">Ready scenes</Typography>
                <List dense disablePadding>
                    {RECIPES.map((r) => (
                        <ListItemButton key={r.title} sx={{borderRadius: 1}} onClick={() => void runRecipe(r)}>
                            <ListItemText primary={r.title} secondary={r.about} slotProps={{secondary: {sx: {fontSize: 11.5}}}}/>
                        </ListItemButton>
                    ))}
                </List>
            </Box>
            <Divider/>

            <Step n={1} title="Connect to a catalog">
                <Autocomplete freeSolo options={ENDPOINTS.map((e) => e.url)} value={query.endpoint} onInputChange={(_, endpoint) => set({endpoint})}
                    getOptionLabel={(url) => url} renderOption={(props, url) => {
                        const e = ENDPOINTS.find((x) => x.url === url)!;
                        return <li {...props} key={url}><Box><Typography variant="body2">{e.label}</Typography><Typography variant="caption" color="text.secondary">{e.note}</Typography></Box></li>;
                    }}
                    renderInput={(params) => <TextField {...params} label="STAC API or catalog URL"/>}/>
                <Stack direction="row" spacing={1} sx={{alignItems: "center", mt: 1}}>
                    <Button variant="contained" onClick={() => void connect()}>Connect</Button>
                    <Typography variant="caption" color="text.secondary">{endpoint?.note ?? "Lists the collections with data in the map view."}</Typography>
                </Stack>
            </Step>

            {collections.length > 0 && (
                <Step n={2} title="Choose a collection">
                    <Autocomplete options={collections} value={collections.find((c) => c.id === query.collection) ?? null} onChange={(_, c) => { if (c) void choose(c.id); }}
                        getOptionLabel={(c) => c.title ?? c.id} isOptionEqualToValue={(a, b) => a.id === b.id}
                        renderOption={(props, c) => (
                            <li {...props} key={c.id}>
                                <Box sx={{minWidth: 0}}>
                                    <Typography variant="body2" noWrap>{c.title ?? c.id}</Typography>
                                    <Stack direction="row" spacing={0.5}>
                                        <Typography variant="caption" color="text.secondary" sx={{fontFamily: mono}} noWrap>{c.id}</Typography>
                                        {isTiff(c.mediaTypes) && <Chip label="GeoTIFF" color="primary" variant="outlined" sx={{height: 16, fontSize: 10}}/>}
                                    </Stack>
                                </Box>
                            </li>
                        )}
                        renderInput={(params) => <TextField {...params} label={`${collections.length} collections in the map view`}/>}/>
                    {details && !isTiff(details.raw.item_assets ? Object.values(details.raw.item_assets).map((a) => String((a as { type?: string }).type ?? "")) : ["image/tiff"]) && (
                        <Alert severity="warning" sx={{py: 0, mt: 1}}>This collection declares no GeoTIFF assets: its items may not open here.</Alert>
                    )}
                </Step>
            )}

            {details && (
                <Step n={3} title="Say what you need, in the map view">
                    <Stack direction="row" spacing={1}>
                        <TextField label="When" placeholder="2024 · 2024-06/2024-09" value={query.datetime} onChange={(e) => set({datetime: e.target.value})} sx={{flex: 1}}/>
                        <FormControl sx={{flex: 1.4}}>
                            <InputLabel id="pick-rule">Which items</InputLabel>
                            <Select labelId="pick-rule" label="Which items" value={query.rule} onChange={(e) => set({rule: e.target.value as PickRule})}>
                                {RULES.map((r) => <MenuItem key={r.value} value={r.value}>{r.label}</MenuItem>)}
                            </Select>
                        </FormControl>
                    </Stack>
                    {details.raw.summaries?.["eo:cloud_cover"] !== undefined || details.queryables.some((q) => q.name === "eo:cloud_cover") || query.maxCloud !== null ? (
                        <Stack direction="row" spacing={2} sx={{alignItems: "center", mt: 1}}>
                            <Typography variant="caption" sx={{width: 110}}>{query.maxCloud === null ? "Any cloud cover" : `Cloud ≤ ${query.maxCloud} %`}</Typography>
                            <Slider size="small" min={0} max={100} step={1} value={query.maxCloud ?? 100} onChange={(_, v) => set({maxCloud: v === 100 ? null : v as number})}/>
                        </Stack>
                    ) : null}
                    <Button variant="contained" sx={{mt: 1}} onClick={() => void find()}>Find items</Button>
                </Step>
            )}

            {found && (
                <Step n={4} title="Hand over: items → sources → model">
                    <Typography variant="body2">{found.items.length} item{found.items.length === 1 ? "" : "s"} picked of {found.found} found{found.periods?.length ? ` · ${found.periods.join(", ")}` : ""}</Typography>
                    {found.problems.map((p) => <Alert key={p.code + p.message} severity={p.severity === "error" ? "error" : "info"} sx={{py: 0, mt: 0.5}}>{p.message}</Alert>)}
                    <Box sx={{fontFamily: mono, fontSize: 10.5, color: "text.secondary", mt: 0.5, maxHeight: 84, overflow: "auto"}}>
                        {found.items.map((i) => <div key={i.id}>{i.id}{typeof i.properties["eo:cloud_cover"] === "number" ? ` · ${(i.properties["eo:cloud_cover"] as number).toFixed(1)} % cloud` : ""}</div>)}
                    </Box>
                    <Stack direction="row" spacing={1} sx={{alignItems: "center", mt: 1}}>
                        <TextField label="Assets (optional)" placeholder="every GeoTIFF asset" value={query.assets} onChange={(e) => set({assets: e.target.value})} sx={{flex: 1}}
                            slotProps={{htmlInput: {style: {fontFamily: mono, fontSize: 11.5}}}}/>
                        <FormControlLabel label="As terrain" control={<Checkbox size="small" checked={query.terrain} onChange={(_, terrain) => set({terrain})}/>} sx={{mr: 0}}/>
                    </Stack>
                    <Stack direction="row" spacing={1} sx={{mt: 1}}>
                        <Button variant="contained" disabled={!found.items.length} onClick={() => { const h = describe(found); if (h) void open(h); }}>Open on the map</Button>
                        <Button disabled={!found.items.length} onClick={() => { if (describe(found)) setShowJson(true); }}>Show the list of sources</Button>
                    </Stack>
                    {handoff && (
                        <Box sx={{mt: 1}}>
                            <Typography variant="caption" color="text.secondary">
                                cogSources: {handoff.sources.length} sources ({handoff.sources.length - lazy} opened at once, {lazy} lazy) · {handoff.bands.length} bands
                                {handoff.reference ? ` · ${handoff.reference}` : ""}{handoff.elevation ? ` · elevation: ${handoff.elevation.reason}` : ""}
                                {handoff.skipped.length ? ` · ${handoff.skipped.length} left out (${[...new Set(handoff.skipped.map((s) => s.reason.code))].join(", ")})` : ""}
                            </Typography>
                            <Stack direction="row" spacing={0.5} useFlexGap sx={{flexWrap: "wrap", mt: 0.5}}>
                                {handoff.bands.slice(0, 24).map((b) => <Chip key={b.name} label={b.role && b.role !== b.name ? `${b.name} = ${b.role}` : b.name} color={b.open ? "primary" : "default"} variant="outlined"
                                    sx={{height: 18, fontSize: 10.5, fontFamily: mono}}/>)}
                            </Stack>
                            <Button size="small" sx={{mt: 0.5}} onClick={() => setShowJson(!showJson)}>{showJson ? "Hide" : "Show"} the list as JSON</Button>
                            <Collapse in={showJson}>
                                <Box component="pre" sx={{m: 0, p: 1, borderRadius: 1, bgcolor: "background.default", fontFamily: mono, fontSize: 10.5, overflow: "auto", maxHeight: 280}}>
                                    {JSON.stringify(handoff.sources.slice(0, 6), null, 2)}{handoff.sources.length > 6 ? `\n… and ${handoff.sources.length - 6} more` : ""}
                                </Box>
                            </Collapse>
                        </Box>
                    )}
                </Step>
            )}
            {note && <Alert severity="info" onClose={() => setNote(null)} sx={{py: 0}}>{note}</Alert>}
        </Stack>
    );
}

function Step({n, title, children}: { n: number; title: string; children: React.ReactNode }) {
    return (
        <Box>
            <Stack direction="row" spacing={1} sx={{alignItems: "center", mb: 1}}>
                <Chip label={n} color="primary" sx={{height: 20, minWidth: 20, fontWeight: 700}}/>
                <Typography variant="subtitle2">{title}</Typography>
            </Stack>
            {children}
        </Box>
    );
}
