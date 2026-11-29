import FolderOpenIcon from "@mui/icons-material/FolderOpen";
import GridViewIcon from "@mui/icons-material/GridView";
import LayersIcon from "@mui/icons-material/Layers";
import SearchIcon from "@mui/icons-material/Search";
import {Alert, Badge, Box, Button, Tab, Tabs, Typography} from "@mui/material";
import {Component, useEffect, useRef, useState, type ReactNode} from "react";
import {LayerPanel, Overlays} from "../shared/components/Shell.js";
import {useWorkspace, type Workspace} from "../shared/workspace.js";
import {DetailsDrawer} from "./explorer/DetailsDrawer.js";
import {MapPanel} from "./explorer/MapPanel.js";
import type {StacMap} from "./explorer/map/StacMap.js";
import {BrowsePanel} from "./explorer/panels/BrowsePanel.js";
import {ResultsPanel} from "./explorer/panels/ResultsPanel.js";
import {SearchPanel} from "./explorer/panels/SearchPanel.js";
import {RequestsDrawer} from "./explorer/RequestsDrawer.js";
import {explorer, useExplorer, type Step} from "./explorer/state/explorer.js";
import {TopBar} from "./explorer/TopBar.js";
import {OpenAsCog} from "./OpenAsCog.js";

/** One panel failing shows its error and a way back, instead of a blank page. */
class Guard extends Component<{ children: ReactNode; name: string }, { error: Error | null }> {
    override state = {error: null as Error | null};
    static getDerivedStateFromError(error: Error) { return {error}; }
    override render() {
        if (!this.state.error) return this.props.children;
        return <Alert severity="error" sx={{m: 2}} action={<Button color="inherit" onClick={() => this.setState({error: null})}>Retry</Button>}>
            The {this.props.name} could not be shown: {this.state.error.message}</Alert>;
    }
}

/**
 * Finding data in a STAC catalog, then opening what was found:
 *   Catalog  connect to any STAC URL; the collections that match an area, a period, formats and a text;
 *   Search   the items of a collection that match the search criteria;
 *   Items    the items, with their footprints on the map; select them in the list or on the map;
 *   Layers   the selected items combined into one model (a mosaic or a time series), styled as in the COG demo.
 * The first three tabs are stac-finder's explorer; the last is ria-geotiff. They meet in OpenAsCog.tsx.
 */
export function StacApp() {
    const s = useExplorer();
    const map = useRef<StacMap | null>(null);
    const [workspace, setWorkspace] = useState<Workspace | null>(null);
    // A source in the page URL (?source=…) connects at once, so a link opens the same server.
    useEffect(() => {
        const source = new URLSearchParams(location.search).get("source");
        if (source) void explorer.connect(source);
    }, []);
    // Zoom to a collection when it is chosen.
    useEffect(() => {
        const b = s.collection?.bbox;
        if (b && b[2] - b[0] < 359) map.current?.fit(b);
    }, [s.collection?.id]);
    const tab: Step = s.step === "catalog" ? "collections" : s.step;
    return (
        <Box sx={{display: "flex", flexDirection: "column", height: "100%"}}>
            <TopBar/>
            <Box sx={{display: "flex", flex: 1, minHeight: 0}}>
                <Box component="nav" aria-label="Find data" sx={{width: 460, flex: "none", borderRight: 1, borderColor: "divider", display: "flex", flexDirection: "column", bgcolor: "background.paper", minHeight: 0}}>
                    <Tabs value={tab} onChange={(_e, v: Step) => explorer.setStep(v)} variant="fullWidth" sx={{borderBottom: 1, borderColor: "divider", flex: "none"}}>
                        <Tab value="collections" icon={<FolderOpenIcon fontSize="small"/>} iconPosition="start" label="Catalog"/>
                        <Tab value="search" icon={<SearchIcon fontSize="small"/>} iconPosition="start" disabled={!s.collection}
                            label={<Badge variant="dot" color="warning" invisible={!(s.dirty && !s.autoUpdate)}>Search</Badge>}/>
                        <Tab value="results" icon={<GridViewIcon fontSize="small"/>} iconPosition="start" disabled={!s.pages.length && !s.searching && !s.items.length}
                            label={<Counted label="Items" n={s.pages.at(-1)?.matched?.value ?? s.items.length}/>}/>
                        <Tab value="layer" icon={<LayersIcon fontSize="small"/>} iconPosition="start" label={<LayerLabel workspace={workspace}/>}/>
                    </Tabs>
                    {/* Each panel keeps its header in place and scrolls only its data. */}
                    <Box sx={{flex: 1, overflow: "hidden", minHeight: 0, display: "flex", flexDirection: "column"}}>
                        <Guard name={tab} key={tab}>
                            {tab === "collections" && <BrowsePanel/>}
                            {tab === "search" && <SearchPanel/>}
                            {tab === "results" && <ResultsPanel/>}
                            {tab === "layer" && workspace && <LayerPanel workspace={workspace} empty={
                                <Typography color="text.secondary">
                                    Nothing is opened yet. Find items (Browse, Search), select the ones you want in Results or on the map, and
                                    press <strong>Show on map</strong>: they are combined into one layer, which is styled here.</Typography>}/>}
                        </Guard>
                    </Box>
                </Box>
                {/* The details float over the map: opening them does not change the map view (nor a "Map view" search). */}
                <Box sx={{position: "relative", flex: 1, minWidth: 0, display: "flex"}}>
                    <MapPanel onMap={(m, w) => { map.current = m; setWorkspace(w); }}>
                        {workspace && <Overlays workspace={workspace} inspect={tab === "layer"}/>}
                    </MapPanel>
                    <Box sx={{position: "absolute", top: 0, right: 0, bottom: 0, display: "flex", zIndex: 2, boxShadow: s.details ? 6 : 0}}>
                        <Guard name="details" key={`${s.details}:${s.selectedItem}:${s.collection?.id}`}><DetailsDrawer onZoom={(b) => map.current?.fit(b)}/></Guard>
                    </Box>
                </Box>
            </Box>
            <RequestsDrawer/>
            <OpenAsCog/>
        </Box>
    );
}

/** A tab's label with a count beside it, when there is something to count. */
function Counted({label, n}: { label: string; n: number }) {
    return <Box component="span" sx={{display: "inline-flex", alignItems: "center", gap: 0.75}}>{label}
        {n > 0 && <Box component="span" sx={{px: 0.75, borderRadius: 5, bgcolor: "action.selected", fontSize: 12, lineHeight: "18px", fontWeight: 600}}>{n > 9999 ? "9999+" : n.toLocaleString()}</Box>}</Box>;
}

function LayerLabel({workspace}: { workspace: Workspace | null }) {
    return workspace ? <LayerCount workspace={workspace}/> : <>Layers</>;
}

function LayerCount({workspace}: { workspace: Workspace }) {
    useWorkspace(workspace);
    return <Counted label="Layers" n={workspace.entries.filter((e) => !e.twinOf).length}/>;
}
