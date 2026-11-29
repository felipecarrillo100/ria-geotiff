import {Box, Button, CircularProgress, ListItemText, Menu, MenuItem, Typography} from "@mui/material";
import {useState} from "react";
import {EXAMPLES, runExample} from "./examples.js";

/**
 * Ready examples, out of the way in the top bar: for a presentation, or for someone asked to show the demo. An
 * example runs the same steps as the tabs, where they can be followed and changed.
 */
export function ExamplesMenu() {
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const [step, setStep] = useState<string | null>(null);
    return (
        <>
            <Button variant="outlined" color="inherit" disabled={step !== null} onClick={(e) => setAnchor(e.currentTarget)} sx={{flex: "none"}}
                startIcon={step !== null ? <CircularProgress size={14} color="inherit"/> : undefined}>{step ?? "Examples"}</Button>
            <Menu anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(null)} slotProps={{paper: {sx: {maxWidth: 460}}}}>
                <Box sx={{px: 2, pb: 1}}>
                    <Typography variant="caption" color="text.secondary">Each example connects, searches and selects items for you, then asks how to open them. Every step stays in the tabs.</Typography>
                </Box>
                {EXAMPLES.map((e) => (
                    <MenuItem key={e.title} onClick={() => { setAnchor(null); void runExample(e, setStep); }} sx={{whiteSpace: "normal", alignItems: "flex-start"}}>
                        <ListItemText primary={e.title} secondary={e.about}/>
                    </MenuItem>
                ))}
            </Menu>
        </>
    );
}
