import FolderOpenIcon from "@mui/icons-material/FolderOpen";
import {Alert, Box, Button, Checkbox, Chip, FormControlLabel, List, ListItemButton, ListItemText, Stack, TextField, Typography} from "@mui/material";
import {RasterDataType} from "@luciad/ria/model/tileset/RasterDataType.js";
import {useEffect, useRef, useState} from "react";
import {identifySource, type CreateModelOptions, type GeoTiffSource, type StackManifest} from "ria-geotiff";
import {mono} from "../shared/theme.js";
import type {Workspace} from "../shared/workspace.js";

interface Scene { manifest: string; group: string; view?: [number, number, number, number]; local?: boolean; title?: string; description?: string; attribution?: string }

const nameOf = (url: string) => decodeURIComponent(url.split(/[?#]/)[0].split("/").filter(Boolean).at(-1) ?? url);

/**
 * How Demo 1 opens data, each a few lines an application writes itself:
 * - a URL or a dropped file: `identifySource` says what it is, then `create({url})`, `create({file})` or
 *   `create({manifest})`;
 * - several URLs: `create({sources})`, as one mosaic or as one band per file;
 * - the gallery: manifests, the same options saved as JSON.
 */
export function OpenPanel({workspace}: { workspace: Workspace }) {
    const [text, setText] = useState("");
    const [names, setNames] = useState("");
    const [terrain, setTerrain] = useState(false);
    const [note, setNote] = useState<string | null>(null);
    const [scenes, setScenes] = useState<Scene[]>([]);
    const file = useRef<HTMLInputElement>(null);

    // The gallery is a folder of manifests: their titles and descriptions are their own.
    useEffect(() => {
        void (async () => {
            const index = await (await fetch("./scenes/index.json")).json() as { scenes: Scene[] };
            setScenes(await Promise.all(index.scenes.map(async (s) => {
                const m = await (await fetch(`./scenes/${s.manifest}`)).json() as StackManifest;
                return {...s, title: m.title, description: m.description, attribution: m.attribution};
            })));
        })().catch((e) => console.warn("No gallery", e));
    }, []);

    const dataType = terrain ? {dataType: RasterDataType.ELEVATION} : {};
    const bandList = () => names.split(/[,\s]+/).map((n) => n.trim()).filter(Boolean);

    /** One URL or one file: ask what it is first, so that one box opens anything. */
    const openOne = async (source: string | File) => {
        const label = typeof source === "string" ? nameOf(source) : source.name;
        setNote(null);
        const found = await workspace.run(`Looking at ${label}…`, () => identifySource(source, {onRequest: workspace.onRequest}));
        if (!found) return;
        if (found.kind === "geotiff") {
            if (!found.cog.isCog) setNote(`Not cloud optimized (${found.cog.reasons.join("; ")}): it opens, but zoomed-out views read more.`);
            const bands = bandList().length ? {bands: bandList()} : {};
            await workspace.open(label, {...(found.url ? {url: found.url} : {file: found.file!}), ...bands, ...dataType}, {note: found.url ?? "a file from this computer"});
        } else if (found.kind === "manifest") {
            // found.problems lists what is wrong; create rejects an invalid manifest with the same list.
            await workspace.open(found.manifest.title ?? label, {manifest: found.manifest, ...(found.url ? {base: found.url} : {})},
                {note: found.manifest.description, attribution: found.manifest.attribution});
        } else if (found.kind === "json") {
            setNote("JSON, but not a ria-geotiff manifest. If it is a STAC document, the other demo opens it: this one works without a catalog.");
        } else {
            setNote(`Cannot open it: ${found.reason}`);
        }
    };

    /** Several URLs: a list of sources. The same band names make a mosaic; a name per file makes bands. */
    const openSeveral = async (urls: string[]) => {
        const given = bandList();
        const perFile = given.length === urls.length && urls.length > 1;
        const sources: GeoTiffSource[] = urls.map((url, i) => ({url, ...(perFile ? {bands: [given[i]]} : given.length ? {bands: given} : {})}));
        await workspace.open(`${urls.length} files`, {sources, ...dataType} satisfies CreateModelOptions,
            {note: perFile ? `One band per file: ${given.join(", ")}` : "The same bands in every file: a mosaic"});
    };

    const open = () => {
        const urls = text.split(/\s+/).map((u) => u.trim()).filter(Boolean);
        if (urls.length === 1) void openOne(urls[0]);
        else if (urls.length > 1) void openSeveral(urls);
    };
    const groups = [...new Set(scenes.map((s) => s.group))];
    const urlCount = text.split(/\s+/).filter(Boolean).length;

    return (
        <Stack spacing={2}>
            <Box onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const dropped = e.dataTransfer.files[0]; if (dropped) void openOne(dropped); }}>
                <TextField label="URL of a COG or a manifest (several URLs: one per line)" fullWidth multiline minRows={2} maxRows={6} value={text}
                    onChange={(e) => setText(e.target.value)} slotProps={{htmlInput: {style: {fontFamily: mono, fontSize: 11.5}, spellCheck: false}}}/>
                <Stack direction="row" spacing={1} sx={{alignItems: "center", mt: 1}}>
                    <TextField label={urlCount > 1 ? "Band names: one per file, or the bands of each" : "Band names (optional)"} placeholder="red, green, blue, nir" value={names}
                        onChange={(e) => setNames(e.target.value)} sx={{flex: 1}} slotProps={{htmlInput: {style: {fontFamily: mono, fontSize: 11.5}}}}/>
                    <FormControlLabel label="As terrain" control={<Checkbox size="small" checked={terrain} onChange={(_, v) => setTerrain(v)}/>} sx={{mr: 0}}/>
                </Stack>
                <Stack direction="row" spacing={1} sx={{mt: 1}}>
                    <Button variant="contained" disabled={!urlCount} onClick={open}>Open</Button>
                    <Button variant="outlined" startIcon={<FolderOpenIcon/>} onClick={() => file.current?.click()}>A file from this computer</Button>
                    <input ref={file} type="file" hidden accept=".tif,.tiff,.json" onChange={(e) => { const f = e.target.files?.[0]; if (f) void openOne(f); e.target.value = ""; }}/>
                </Stack>
                <Typography variant="caption" color="text.secondary" sx={{display: "block", mt: 0.75}}>
                    Or drop a GeoTIFF or a manifest here. Files stay on this computer: they are read in the browser.
                </Typography>
            </Box>
            {note && <Alert severity="info" onClose={() => setNote(null)} sx={{py: 0}}>{note}</Alert>}

            <Box>
                <Typography variant="subtitle2">Gallery</Typography>
                <Typography variant="caption" color="text.secondary">Each entry is a manifest: a list of sources with their bands and a style, as JSON.</Typography>
                {groups.map((group) => (
                    <Box key={group} sx={{mt: 1}}>
                        <Typography variant="overline" color="text.secondary" sx={{lineHeight: 1.6}}>{group}</Typography>
                        <List dense disablePadding>
                            {scenes.filter((s) => s.group === group).map((s) => (
                                <ListItemButton key={s.manifest} sx={{borderRadius: 1, alignItems: "flex-start"}} onClick={() => void workspace.open(s.title ?? s.manifest,
                                    {manifest: new URL(`./scenes/${s.manifest}`, location.href).href}, {note: s.description, attribution: s.attribution, view: s.view})}>
                                    <ListItemText primary={<Stack sx={{alignItems: "center"}} direction="row" spacing={1}><span>{s.title ?? s.manifest}</span>
                                        {s.local && <Chip label="dev server" variant="outlined" sx={{height: 18, fontSize: 10.5}}/>}</Stack>}
                                    secondary={s.description} slotProps={{secondary: {sx: {fontSize: 11.5}}}}/>
                                </ListItemButton>
                            ))}
                        </List>
                    </Box>
                ))}
            </Box>
        </Stack>
    );
}
