// Demo 2: the same model and the same panels as Demo 1, fed by a STAC catalog. stac-finder finds the data and
// describes it as a list of sources; ria-geotiff opens the list. Neither library imports the other: they meet here.
import {CssBaseline, ThemeProvider} from "@mui/material";
import {createRoot} from "react-dom/client";
import {Shell} from "../shared/components/Shell.js";
import {theme} from "../shared/theme.js";
import {CatalogPanel} from "./CatalogPanel.js";

createRoot(document.getElementById("root")!).render(
    <ThemeProvider theme={theme}>
        <CssBaseline/>
        <Shell title="STAC to COG" subtitle="stac-finder finds and describes · ria-geotiff opens · the hand-off is a plain list of sources" openTab="Catalog">
            {(workspace) => <CatalogPanel workspace={workspace}/>}
        </Shell>
    </ThemeProvider>,
);
