import LayersIcon from "@mui/icons-material/Layers";
import LinkIcon from "@mui/icons-material/Link";
import SearchIcon from "@mui/icons-material/Search";
import SelectAllIcon from "@mui/icons-material/SelectAll";
import {Alert, Box, Button, LinearProgress, Stack, TextField, Typography} from "@mui/material";
import {useState, type ReactNode} from "react";
import {ENDPOINTS} from "./explorer/endpoints.js";
import {explorer, useExplorer} from "./explorer/state/explorer.js";
import {explainError} from "./explorer/util.js";

const STEPS: [ReactNode, string, string][] = [
    [<LinkIcon fontSize="small"/>, "Connect", "Give the URL of a STAC API, a static catalog or a collection."],
    [<SearchIcon fontSize="small"/>, "Find", "Filter its collections, then search items by area, period and cloud cover."],
    [<SelectAllIcon fontSize="small"/>, "Select", "Items show their footprints on the map. Select them there or in the list."],
    [<LayersIcon fontSize="small"/>, "Show", "The selected items open as one layer: a mosaic or a time series."],
];

/** What the side panel shows before a catalog is connected: where to start, and what will happen. */
export function Welcome() {
    const s = useExplorer();
    const [url, setUrl] = useState("");
    const connect = (u: string) => { if (u.trim()) void explorer.connect(u.trim()); };
    return (
        <Box sx={{p: 2.5, overflow: "auto"}}>
            <Typography variant="h5" sx={{fontWeight: 600, mb: 0.5}}>Find data in a STAC catalog</Typography>
            <Typography color="text.secondary" sx={{mb: 2}}>Connect to your catalog, select the items you need on the map, and see them as a layer.</Typography>

            <Box component="form" onSubmit={(e) => { e.preventDefault(); connect(url); }}>
                <TextField fullWidth autoFocus size="medium" label="STAC catalog URL" placeholder="https://your-server/stac/v1" value={url} onChange={(e) => setUrl(e.target.value)}/>
                <Button type="submit" fullWidth variant="contained" size="large" disabled={!url.trim() || s.connecting} sx={{mt: 1}}>{s.connecting ? "Connecting…" : "Connect"}</Button>
            </Box>
            {s.connecting && <LinearProgress sx={{mt: 1}}/>}
            {s.error && <Alert severity="error" sx={{mt: 1.5}}><strong>{explainError(s.error).title}</strong><br/>{explainError(s.error).hint}</Alert>}

            <Typography variant="subtitle2" sx={{mt: 3, mb: 1}}>Or try a public catalog</Typography>
            <Stack spacing={0.75}>
                {ENDPOINTS.map((e) => (
                    <Box key={e.url} component="button" type="button" disabled={s.connecting} onClick={() => { setUrl(e.url); connect(e.url); }}
                        sx={{all: "unset", cursor: "pointer", display: "block", px: 1.5, py: 1, borderRadius: 1.5, border: 1, borderColor: "divider",
                            "&:hover, &:focus-visible": {borderColor: "primary.main", bgcolor: "action.hover"}}}>
                        <Typography variant="body2" sx={{fontWeight: 600}}>{e.label}</Typography>
                        <Typography variant="caption" color="text.secondary" component="div">{e.about}</Typography>
                    </Box>
                ))}
            </Stack>

            <Typography variant="subtitle2" sx={{mt: 3, mb: 1}}>How it works</Typography>
            <Stack spacing={1.25}>
                {STEPS.map(([icon, title, text], i) => (
                    <Stack key={title} direction="row" spacing={1.5}>
                        <Box sx={{width: 32, height: 32, flex: "none", borderRadius: "50%", display: "grid", placeItems: "center", bgcolor: "action.selected", color: "primary.main"}}>{icon}</Box>
                        <Box>
                            <Typography variant="body2" sx={{fontWeight: 600}}>{i + 1}. {title}</Typography>
                            <Typography variant="caption" color="text.secondary" component="div">{text}</Typography>
                        </Box>
                    </Stack>
                ))}
            </Stack>
            <Typography variant="caption" color="text.secondary" component="div" sx={{mt: 2.5}}>
                New here, or presenting? <strong>Examples</strong>, at the top right, runs these steps for you on public data.</Typography>
        </Box>
    );
}
