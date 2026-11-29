import {useEffect, useRef, useState} from "react";
import {Box, Button, IconButton, Paper, ToggleButton, ToggleButtonGroup, Tooltip, Typography} from "@mui/material";
import DeselectIcon from "@mui/icons-material/Deselect";
import NearMeIcon from "@mui/icons-material/NearMe";
import SelectAllIcon from "@mui/icons-material/SelectAll";
import ZoomInMapIcon from "@mui/icons-material/ZoomInMap";
import LayersIcon from "@mui/icons-material/Layers";
import HighlightAltIcon from "@mui/icons-material/HighlightAlt";
import {bboxesIntersect} from "stac-finder";
import {itemBbox} from "./util.js";
import {StacMap} from "./map/StacMap.js";
import {areaOf, drawnItems, explorer, useExplorer} from "./state/explorer.js";
import {palette} from "./theme.js";
import {useBrowseList} from "./state/browseList.js";
import {MapView} from "../../shared/MapView.js";
import {Workspace} from "../../shared/workspace.js";
import {handoff} from "../handoff.js";

/**
 * The map, kept in step with the explorer: extents, footprints, hover and selection both ways, the area. It is the
 * map of the COG demo (shared/MapView.ts) with the explorer's layers on top; the models opened from items go under
 * them, into the same workspace as in the COG demo.
 */
export function MapPanel({onMap, children}: { onMap: (m: StacMap, workspace: Workspace) => void; children?: React.ReactNode }) {
    const node = useRef<HTMLDivElement>(null);
    const ref = useRef<StacMap | null>(null);
    const s = useExplorer();
    const [boxing, setBoxing] = useState(false);

    useEffect(() => {
        const view = new MapView(node.current!);
        const workspace = new Workspace(view);
        // One request log for the catalog and for the files.
        workspace.onLog = (r) => explorer.logRequest(r as never);
        handoff.workspace = workspace;
        const m = new StacMap(view, palette);
        ref.current = m;
        m.onViewChange = () => explorer.setView(m.viewBbox());
        m.onCollectionClick = (id) => void explorer.chooseCollection(id);
        // LuciadRIA's own selection is the only one: the list shows it, and changes it through the map.
        m.onSelectionChange = (keys) => explorer.setMapSelection(keys);
        explorer.attachSelection((keys, mode) => m.select(keys, mode));
        onMap(m, workspace);
        // For trying things in the console, as in the COG demo.
        Object.assign(window, {stacMap: m, explorer, workspace});
        // The map follows its container (the details drawer opens and closes beside it).
        let sized = false;
        const resize = new ResizeObserver(() => {
            m.map.resize();
            // The first real size: show the inhabited world. Any size change changes the map view.
            if (!sized && node.current!.clientWidth > 0) { sized = true; m.fit([-150, -50, 160, 70]); }
            window.setTimeout(() => explorer.setView(m.viewBbox()), 400);
        });
        resize.observe(node.current!);
        return () => { resize.disconnect(); m.destroy(); view.destroy(); };
    }, []);

    // Collection extents while browsing, item footprints after a search.
    // The extents of the collections Browse lists (text search and format filter included), unsure ones faint.
    const browse = useBrowseList();
    useEffect(() => {
        const unsure = new Set(browse.unsure.map((c) => c.id));
        ref.current?.setExtents(s.step === "collections" || s.step === "catalog"
            ? browse.shown.filter((c) => c.bbox).map((c) => ({id: c.id, title: c.title ?? c.id, bbox: c.bbox!, subBboxes: c.subBboxes, faint: unsure.has(c.id)})) : []);
    }, [browse.shown, browse.unsure, s.step]);
    // The footprints of the display page shown, as in the list.
    // Every item loaded has its footprint, whatever page the list shows: what is drawn is what can be selected.
    const shown = drawnItems(s);
    useEffect(() => { ref.current?.setItems(shown); }, [s.items, s.bucket]);
    useEffect(() => { ref.current?.hoverItem(s.hoveredItem); }, [s.hoveredItem]);
    useEffect(() => { ref.current?.hoverCollection(s.hoveredCollection); }, [s.hoveredCollection]);
    useEffect(() => { ref.current?.focusItem(s.selectedItem); }, [s.selectedItem, s.items, s.view]);
    // The box tool: every footprint of the page shown that a box touches is added to the selection. It stays on
    // until the pointer tool is chosen again, so several boxes can follow each other.
    useEffect(() => {
        const m = ref.current;
        if (!m || !boxing) return;
        let on = true;
        const arm = () => m.drawBox((box) => {
            if (box) explorer.chooseItems(drawnItems(explorer.get()).filter((i) => { const b = itemBbox(i); return b && bboxesIntersect(b, box); }));
            window.setTimeout(() => { if (on) arm(); }, 0);
        });
        arm();
        return () => { on = false; m.cancelDraw(); };
    }, [boxing]);
    // Leaving the results puts the box tool away.
    useEffect(() => { if (s.step !== "results") setBoxing(false); }, [s.step]);
    const areaMode = s.step === "collections" || s.step === "catalog" ? s.collectionFilters.area : s.form.area;
    useEffect(() => { ref.current?.setArea(areaMode === "bbox" ? s.bbox : null); }, [areaMode, s.bbox]);
    useEffect(() => {
        const m = ref.current;
        if (!m || boxing) return;
        if (s.drawing) m.drawBox((b) => explorer.setBbox(b));
        else m.cancelDraw();
    }, [s.drawing]);
    // A place asked for from a list (a collection's extent in Browse).
    useEffect(() => { if (s.zoom) ref.current?.fit(s.zoom.bbox); }, [s.zoom]);
    // A whole-world search moves the map to what it found (the user may not know where the data is).
    useEffect(() => {
        if (s.pages.length === 1 && s.form.area === "world" && s.items.length) {
            const boxes = shown.map((i) => itemBbox(i)).filter((b): b is [number, number, number, number] => !!b);
            if (boxes.length) ref.current?.fit([Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))]);
        }
    }, [s.pages.length]);

    // While a layer is styled, the explorer's drawings are out of the way (and a click reads values, not footprints).
    useEffect(() => { ref.current?.setVisible(s.step !== "layer"); }, [s.step]);
    const chosenCount = Object.keys(s.chosen).length;
    const hint = s.drawing ? "Drag a box on the map to set the area."
        : s.step === "results" && !s.items.length && !s.searching && s.form.area !== "world" && !areaOf(s.form.area, s) ? "The view shows no ground: zoom in." : null;
    return (
        <Box sx={{position: "relative", flex: 1, minWidth: 0}}>
            <Box ref={node} sx={{position: "absolute", inset: 0}}/>
            {children}
            {s.dirty && !s.autoUpdate && s.step === "results" && s.form.area === "view" && !s.searching && (
                <Button variant="contained" onClick={() => explorer.reload()}
                    sx={{position: "absolute", top: 64, left: "50%", transform: "translateX(-50%)", boxShadow: 3, zIndex: 3}}>Search this area</Button>
            )}
            {hint && <Paper sx={{position: "absolute", top: 64, left: "50%", transform: "translateX(-50%)", px: 2, py: 1, zIndex: 3}}>
                <Typography variant="body2">{hint}</Typography></Paper>}
            {/* The selection tools, where the footprints are. They change the map's selection; the list follows. */}
            {s.step === "results" && s.items.length > 0 && (
                <Paper elevation={6} aria-label="Selection tools" sx={{position: "absolute", top: 12, left: 12, zIndex: 3, px: 0.75, py: 0.5, display: "flex", gap: 0.5, alignItems: "center", whiteSpace: "nowrap"}}>
                    <ToggleButtonGroup exclusive size="small" value={boxing ? "box" : "click"} onChange={(_, v: string | null) => { if (v) setBoxing(v === "box"); }}>
                        <ToggleButton value="click" aria-label="Select by clicking"><Tooltip title="Click a footprint to select it; Shift-click adds or removes"><NearMeIcon fontSize="small"/></Tooltip></ToggleButton>
                        <ToggleButton value="box" aria-label="Select with a box"><Tooltip title="Drag a box: every footprint it touches is added to the selection"><HighlightAltIcon fontSize="small"/></Tooltip></ToggleButton>
                    </ToggleButtonGroup>
                    <Tooltip title="Select every footprint on the map"><IconButton size="small" aria-label="Select every footprint shown" onClick={() => explorer.chooseItems(shown)}><SelectAllIcon fontSize="small"/></IconButton></Tooltip>
                    <Tooltip title="Clear the selection"><span><IconButton size="small" aria-label="Clear the selection" disabled={!chosenCount} onClick={() => explorer.unchoose()}><DeselectIcon fontSize="small"/></IconButton></span></Tooltip>
                    <Tooltip title="Zoom to the selection"><span><IconButton size="small" aria-label="Zoom to the selection" disabled={!chosenCount} onClick={() => {
                        const boxes = Object.values(s.chosen).map(itemBbox).filter((b): b is [number, number, number, number] => !!b);
                        if (boxes.length) ref.current?.fit([Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))]);
                    }}><ZoomInMapIcon fontSize="small"/></IconButton></span></Tooltip>
                    <Typography variant="body2" sx={{mx: 1}}>{chosenCount ? <><strong>{chosenCount.toLocaleString()}</strong> of {shown.length.toLocaleString()} selected</> : `${shown.length.toLocaleString()} footprints`}</Typography>
                    <Button variant="contained" startIcon={<LayersIcon/>} disabled={!chosenCount} onClick={() => handoff.ask(Object.values(s.chosen))}>Show on map</Button>
                </Paper>
            )}
        </Box>
    );
}
