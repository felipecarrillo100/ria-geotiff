// Demo 2: find data in a STAC catalog, select items, and open them combined as one model. stac-finder finds the
// data and describes the selected items as a list of sources; ria-geotiff opens the list. Neither library imports
// the other: they meet in OpenAsCog.tsx.
import {CssBaseline, ThemeProvider} from "@mui/material";
import {AdapterDayjs} from "@mui/x-date-pickers/AdapterDayjs";
import {LocalizationProvider} from "@mui/x-date-pickers/LocalizationProvider";
import dayjs from "dayjs";
import timezone from "dayjs/plugin/timezone";
import utc from "dayjs/plugin/utc";
import {createRoot} from "react-dom/client";
import {theme} from "../shared/theme.js";
import {StacApp} from "./StacApp.js";

// STAC times are UTC instants: the pickers show and edit them in UTC.
dayjs.extend(utc);
dayjs.extend(timezone);

createRoot(document.getElementById("root")!).render(
    <ThemeProvider theme={theme}>
        <CssBaseline/>
        <LocalizationProvider dateAdapter={AdapterDayjs}>
            <StacApp/>
        </LocalizationProvider>
    </ThemeProvider>,
);
