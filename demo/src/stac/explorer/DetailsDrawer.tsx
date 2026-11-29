import {useState} from "react";
import {Box, Button, Chip, Divider, IconButton, Link, Stack, Tab, Table, TableBody, TableCell, TableRow, Tabs, Typography} from "@mui/material";
import CloseIcon from "@mui/icons-material/Close";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import LayersIcon from "@mui/icons-material/Layers";
import {handoff} from "../handoff.js";
import ZoomInMapIcon from "@mui/icons-material/ZoomInMap";
import {itemKey} from "stac-finder";
import {explorer, useExplorer} from "./state/explorer.js";
import {formatOf} from "./formats.js";
import {dateOf, fmtBbox, itemBbox, thumbnailOf} from "./util.js";
import {AssetsTab, serviceCount, ServicesTab} from "./panels/AssetsTab.js";

/** Properties grouped by extension prefix (eo:, proj:, sat:, view:, ...), core ones first. */
function groups(props: Record<string, unknown>): [string, [string, unknown][]][] {
    const by = new Map<string, [string, unknown][]>();
    for (const [k, v] of Object.entries(props)) {
        const g = k.includes(":") ? k.split(":")[0] : "core";
        by.set(g, [...(by.get(g) ?? []), [k, v]]);
    }
    const label: Record<string, string> = {core: "General", eo: "Electro-optical", proj: "Projection", sat: "Satellite", view: "View geometry",
        sar: "SAR", processing: "Processing", raster: "Raster", s2: "Sentinel-2", landsat: "Landsat", grid: "Grid", mgrs: "MGRS", storage: "Storage"};
    return [...by].sort(([a], [b]) => (a === "core" ? -1 : b === "core" ? 1 : a.localeCompare(b))).map(([g, kv]) => [label[g] ?? g, kv]);
}

const show = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? (Number.isInteger(v) ? String(v) : v.toFixed(4)) : JSON.stringify(v));

function Metadata({props}: { props: Record<string, unknown> }) {
    return (
        <Stack spacing={1.5}>
            {groups(props).map(([g, kv]) => (
                <Box key={g}>
                    <Typography variant="overline" color="text.secondary">{g}</Typography>
                    <Table size="small"><TableBody>{kv.map(([k, v]) => (
                        <TableRow key={k}>
                            <TableCell sx={{color: "text.secondary", width: "42%", fontFamily: "JetBrains Mono, monospace", fontSize: 12.5, verticalAlign: "top"}}>{k}</TableCell>
                            <TableCell sx={{fontSize: 12.5, wordBreak: "break-word"}}>{show(v).slice(0, 400)}</TableCell>
                        </TableRow>
                    ))}</TableBody></Table>
                </Box>
            ))}
        </Stack>
    );
}

function Json({doc}: { doc: unknown }) {
    const text = JSON.stringify(doc, null, 2);
    return (
        <Box>
            <Button startIcon={<ContentCopyIcon fontSize="small"/>} onClick={() => void navigator.clipboard.writeText(text)}>Copy JSON</Button>
            <Box component="pre" sx={{fontFamily: "JetBrains Mono, monospace", fontSize: 12.5, whiteSpace: "pre-wrap", wordBreak: "break-all", m: 0, mt: 1, color: "text.secondary"}}>{text}</Box>
        </Box>
    );
}

function Links({links}: { links?: { rel: string; href: string; title?: string; type?: string }[] }) {
    return (
        <Stack spacing={0.75}>{(links ?? []).map((l, i) => (
            <Box key={i}><Chip label={l.rel} sx={{mr: 1}}/><Link href={l.href} target="_blank" rel="noreferrer" variant="caption" sx={{wordBreak: "break-all"}}>{l.title ?? l.href}</Link></Box>
        ))}</Stack>
    );
}

export function DetailsDrawer({onZoom}: { onZoom: (b: [number, number, number, number]) => void }) {
    const s = useExplorer();
    const [tab, setTab] = useState(0);
    const item = s.details === "item" ? s.items.find((i) => itemKey(i) === s.selectedItem) : undefined;
    const collection = s.details === "collection" ? s.collection : null;
    if (!item && !collection) return null;
    const doc = item ?? collection!.raw;
    const thumb = thumbnailOf(doc as never);
    const bbox = item ? itemBbox(item) : collection!.bbox;
    // Assets and services as stac-finder describes them: for items, and for collections that have their own.
    const holder = item ?? collection!.raw;
    const hasAssets = Object.keys(holder.assets ?? {}).length > 0;
    const services = serviceCount(holder);
    const tabs = ["Overview", "Metadata", ...(hasAssets ? ["Assets"] : []), ...(services ? ["Services"] : []), "Links", "JSON"];
    const t = Math.min(tab, tabs.length - 1);
    return (
        <Box sx={{width: 420, flex: "none", borderLeft: 1, borderColor: "divider", display: "flex", flexDirection: "column", bgcolor: "background.paper", minHeight: 0}}>
            <Box sx={{p: 2, pb: 0, display: "flex", gap: 1}}>
                <Box sx={{flex: 1, minWidth: 0}}>
                    <Typography variant="caption" color="text.secondary">{item ? "Item" : "Collection"}</Typography>
                    <Typography variant="subtitle2" sx={{wordBreak: "break-word"}}>{item ? item.id : collection!.title ?? collection!.id}</Typography>
                </Box>
                <IconButton aria-label="Close details" onClick={() => explorer.showDetails(null)}><CloseIcon/></IconButton>
            </Box>
            <Tabs value={t} onChange={(_e, v) => setTab(v)} variant="scrollable" sx={{px: 1}}>{tabs.map((l) => <Tab key={l} label={l === "Services" ? `Services · ${services}` : l}/>)}</Tabs>
            <Divider/>
            <Box sx={{p: 2, overflow: "auto", flex: 1}}>
                {tabs[t] === "Overview" && (
                    <Stack spacing={1.5}>
                        {thumb && <img src={thumb} alt="Preview" style={{width: "100%", borderRadius: 8}} onError={(e) => { e.currentTarget.style.display = "none"; }}/>}
                        {item ? <Typography variant="body2">{dateOf(item).replace("T", " ").slice(0, 19)} · {item.collection}</Typography>
                            : <Typography variant="body2" color="text.secondary" sx={{whiteSpace: "pre-wrap"}}>{(collection!.description ?? "").slice(0, 800)}</Typography>}
                        {item && <Box><Button variant="contained" startIcon={<LayersIcon fontSize="small"/>} onClick={() => handoff.ask([item])}>Show this item on the map</Button></Box>}
                        {collection?.license && <Typography variant="caption">License: {collection.license}</Typography>}
                        {bbox && <Box sx={{display: "flex", alignItems: "center", gap: 1}}>
                            <Typography variant="caption" sx={{fontFamily: "JetBrains Mono, monospace"}}>{fmtBbox(bbox)}</Typography>
                            <Button size="small" startIcon={<ZoomInMapIcon fontSize="small"/>} onClick={() => onZoom(bbox)}>Zoom to</Button>
                        </Box>}
                        {collection && !!collection.assets.length && <Box>
                            <Typography variant="overline" color="text.secondary">Item assets</Typography>
                            {collection.assets.map((a) => <Typography key={a.key} variant="caption" component="div">
                                <strong>{a.key}</strong> · {formatOf(a.mediaType)}{a.bands.some((b) => b.commonName ?? b.name) ? ` · ${a.bands.map((b) => b.commonName ?? b.name).filter(Boolean).join(", ")}` : ""}</Typography>)}
                        </Box>}
                    </Stack>
                )}
                {tabs[t] === "Metadata" && <Metadata props={item ? item.properties as Record<string, unknown> : Object.fromEntries(Object.entries(collection!.raw).filter(([k]) => !["links", "assets", "item_assets", "extent", "description"].includes(k)))}/>}
                {tabs[t] === "Assets" && <AssetsTab holder={holder} collection={item && s.collection && s.collection.id === item.collection ? s.collection.raw : undefined}/>}
                {tabs[t] === "Services" && <ServicesTab holder={holder}/>}
                {tabs[t] === "Links" && <Links links={(doc as {links?: never}).links}/>}
                {tabs[t] === "JSON" && <Json doc={doc}/>}
            </Box>
        </Box>
    );
}
