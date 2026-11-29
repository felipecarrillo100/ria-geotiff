import {Alert, Backdrop, Box, CircularProgress, Paper, Stack, Tab, Tabs, Typography} from "@mui/material";
import {useEffect, useRef, useState, type ReactNode} from "react";
import {MapView} from "../MapView.js";
import {useWorkspace, Workspace} from "../workspace.js";
import {BandTable} from "./BandTable.js";
import {CompareControl} from "./CompareControl.js";
import {Histogram} from "./Histogram.js";
import {InfoPanel} from "./InfoPanel.js";
import {Inspector} from "./Inspector.js";
import {LayersPanel} from "./LayersPanel.js";
import {LegendView} from "./LegendView.js";
import {PeriodBar} from "./PeriodBar.js";
import {RequestLog} from "./RequestLog.js";
import {StyleEditor} from "./StyleEditor.js";

/**
 * The frame both demos share: the map, and a side panel with the page's own first tab (how data is opened: files
 * and manifests in one demo, a catalog in the other) followed by what any application does with a model: layers,
 * style, bands, information, requests.
 */
export function Shell({title, subtitle, openTab, children}: {
    title: string; subtitle: string; openTab: string;
    /** The page's own tab: how it opens data. */
    children: (workspace: Workspace) => ReactNode;
}) {
    const node = useRef<HTMLDivElement>(null);
    const [workspace, setWorkspace] = useState<Workspace | null>(null);
    useEffect(() => {
        const view = new MapView(node.current!);
        const w = new Workspace(view);
        setWorkspace(w);
        // For trying things in the console, as the guide's recipes do: workspace.current.model.setStyle(...)
        (window as unknown as { workspace: Workspace }).workspace = w;
        return () => view.destroy();
    }, []);
    return (
        <Box sx={{display: "flex", height: "100%"}}>
            <Paper square elevation={0} sx={{width: 440, flexShrink: 0, display: "flex", flexDirection: "column", borderRight: 1, borderColor: "divider"}}>
                <Box sx={{px: 2, py: 1.25, borderBottom: 1, borderColor: "divider"}}>
                    <Typography variant="h6">{title}</Typography>
                    <Typography variant="caption" color="text.secondary">{subtitle}</Typography>
                </Box>
                {workspace && <Panel workspace={workspace} openTab={openTab}>{children}</Panel>}
            </Paper>
            <Box sx={{flex: 1, position: "relative", minWidth: 0}}>
                <Box ref={node} sx={{position: "absolute", inset: 0}}/>
                {workspace && <Overlays workspace={workspace}/>}
            </Box>
        </Box>
    );
}

function Panel({workspace, openTab, children}: { workspace: Workspace; openTab: string; children: (workspace: Workspace) => ReactNode }) {
    useWorkspace(workspace);
    const [tab, setTab] = useState("open");
    const entry = workspace.current;
    const [line, setLine] = useState<number | null>(null);
    useEffect(() => { swipeLine.set(line); }, [line]);
    // A model that was just opened is what the user wants to style next.
    const count = workspace.entries.filter((e) => !e.twinOf).length;
    const before = useRef(0);
    useEffect(() => {
        if (count > before.current) setTab("style");
        before.current = count;
    }, [count]);
    return (
        <>
            <Tabs value={tab} onChange={(_, v: string) => setTab(v)} variant="scrollable" scrollButtons={false} sx={{borderBottom: 1, borderColor: "divider", px: 1}}>
                <Tab value="open" label={openTab}/>
                <Tab value="style" label="Style" disabled={!entry}/>
                <Tab value="bands" label="Bands" disabled={!entry}/>
                <Tab value="info" label="Model" disabled={!entry}/>
                <Tab value="requests" label={`Requests ${workspace.requestCount || ""}`}/>
            </Tabs>
            {workspace.problem && (
                <Alert severity="error" onClose={() => { workspace.problem = null; workspace.changed(); }} sx={{m: 1, overflowWrap: "anywhere"}}>
                    {workspace.problem.message}
                    {workspace.problem.details.map((d) => <Typography key={d} variant="caption" component="div" sx={{opacity: 0.8}}>{d}</Typography>)}
                </Alert>
            )}
            <Box sx={{flex: 1, overflow: "auto", p: 1.5}}>
                <Box sx={{display: tab === "open" ? "block" : "none"}}>{children(workspace)}</Box>
                {tab === "style" && entry && (
                    <Stack spacing={2}>
                        <StyleEditor workspace={workspace} entry={entry}/>
                        <CompareControl workspace={workspace} entry={entry} onLine={setLine}/>
                        {!entry.model.isElevation && <>
                            <Section title="Legend"><LegendView model={entry.model}/></Section>
                            <Section title="Statistics"><Histogram model={entry.model}/></Section>
                        </>}
                    </Stack>
                )}
                {tab === "bands" && entry && <BandTable model={entry.model}/>}
                {tab === "info" && entry && <InfoPanel entry={entry}/>}
                {tab === "requests" && <RequestLog workspace={workspace}/>}
            </Box>
            <Box sx={{borderTop: 1, borderColor: "divider", p: 1, maxHeight: "30%", overflow: "auto"}}>
                <Typography variant="subtitle2" sx={{px: 1, pb: 0.5}}>Layers</Typography>
                <LayersPanel workspace={workspace}/>
            </Box>
        </>
    );
}

/**
 * What an application does with a model once it is on the map: style, bands, the model itself, and the list of
 * layers. For a page that has its own way of finding data and wants only this part (the STAC demo).
 */
export function LayerPanel({workspace, empty}: { workspace: Workspace; empty: ReactNode }) {
    useWorkspace(workspace);
    const [tab, setTab] = useState("style");
    const entry = workspace.current;
    const [line, setLine] = useState<number | null>(null);
    useEffect(() => { swipeLine.set(line); }, [line]);
    return (
        <>
            {workspace.problem && (
                <Alert severity="error" onClose={() => { workspace.problem = null; workspace.changed(); }} sx={{m: 1, overflowWrap: "anywhere"}}>
                    {workspace.problem.message}
                    {workspace.problem.details.map((d) => <Typography key={d} variant="caption" component="div" sx={{opacity: 0.8}}>{d}</Typography>)}
                </Alert>
            )}
            {!entry ? <Box sx={{p: 2, flex: 1}}>{empty}</Box> : <>
                <Tabs value={tab} onChange={(_, v: string) => setTab(v)} sx={{borderBottom: 1, borderColor: "divider", px: 1, flex: "none"}}>
                    <Tab value="style" label="Style"/>
                    <Tab value="bands" label="Bands"/>
                    <Tab value="info" label="Model"/>
                </Tabs>
                <Box sx={{flex: 1, overflow: "auto", p: 1.5, minHeight: 0}}>
                    {tab === "style" && (
                        <Stack spacing={2}>
                            <StyleEditor workspace={workspace} entry={entry}/>
                            <CompareControl workspace={workspace} entry={entry} onLine={setLine}/>
                            {!entry.model.isElevation && <>
                                <Section title="Legend"><LegendView model={entry.model}/></Section>
                                <Section title="Statistics"><Histogram model={entry.model}/></Section>
                            </>}
                        </Stack>
                    )}
                    {tab === "bands" && <BandTable model={entry.model}/>}
                    {tab === "info" && <InfoPanel entry={entry}/>}
                </Box>
                <Box sx={{borderTop: 1, borderColor: "divider", p: 1, maxHeight: "30%", overflow: "auto", flex: "none"}}>
                    <Typography variant="subtitle2" sx={{px: 1, pb: 0.5}}>Layers</Typography>
                    <LayersPanel workspace={workspace}/>
                </Box>
            </>}
        </>
    );
}

function Section({title, children}: { title: string; children: ReactNode }) {
    return <Box><Typography variant="subtitle2" sx={{mb: 0.5}}>{title}</Typography>{children}</Box>;
}

/** The swipe line's position, told by the side panel to the map's overlay. */
const swipeLine = (() => {
    let value: number | null = null;
    const listeners = new Set<(x: number | null) => void>();
    return {
        set(x: number | null) { value = x; for (const l of listeners) l(x); },
        use(): number | null {
            const [x, setX] = useState(value);
            useEffect(() => { listeners.add(setX); return () => { listeners.delete(setX); }; }, []);
            return x;
        },
    };
})();

/**
 * What lies over the map for the model being styled: the swipe line, the values under a click, the period slider,
 * "busy". `inspect` false leaves only the line and "busy" (a page that is doing something else with the map).
 */
export function Overlays({workspace, inspect = true}: { workspace: Workspace; inspect?: boolean }) {
    useWorkspace(workspace);
    const line = swipeLine.use();
    const entry = workspace.current;
    return (
        <>
            {line !== null && <Box sx={{position: "absolute", top: 0, bottom: 0, left: line - 1, width: 2, bgcolor: "primary.main", pointerEvents: "none", zIndex: 4, boxShadow: "0 0 6px rgba(0,0,0,0.6)"}}/>}
            <Inspector workspace={workspace} entry={inspect ? entry : null}/>
            {inspect && entry && <PeriodBar workspace={workspace} entry={entry}/>}
            <Backdrop open={workspace.busy !== null} sx={{position: "absolute", zIndex: 6, bgcolor: "rgba(11,15,23,0.35)"}}>
                <Paper sx={{px: 2, py: 1.25, display: "flex", alignItems: "center", gap: 1.5}}><CircularProgress size={18}/><Typography variant="body2">{workspace.busy}</Typography></Paper>
            </Backdrop>
        </>
    );
}
