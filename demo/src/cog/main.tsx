// Demo 1: the library alone. Nothing here knows a catalog: data comes from URLs, files and manifests.
import {CssBaseline, ThemeProvider} from "@mui/material";
import {createRoot} from "react-dom/client";
import {Shell} from "../shared/components/Shell.js";
import {theme} from "../shared/theme.js";
import {OpenPanel} from "./OpenPanel.js";

createRoot(document.getElementById("root")!).render(
    <ThemeProvider theme={theme}>
        <CssBaseline/>
        <Shell title="COG viewer" subtitle="ria-geotiff · Cloud Optimized GeoTIFFs in LuciadRIA, from URLs, files and manifests" openTab="Open">
            {(workspace) => <OpenPanel workspace={workspace}/>}
        </Shell>
    </ThemeProvider>,
);
