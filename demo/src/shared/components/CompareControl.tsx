import CompareIcon from "@mui/icons-material/Compare";
import {Box, FormControl, InputLabel, MenuItem, Select, Stack, Typography} from "@mui/material";
import {useEffect, useState} from "react";
import {autoStyle} from "ria-geotiff";
import type {Entry, Workspace} from "../workspace.js";

/**
 * A swipe of the current model against a twin of itself: the same files and caches under another period
 * (`model.withPeriod(p)`) or in true colour (`model.withStyle(style)`). A twin reads nothing twice.
 */
export function CompareControl({workspace, entry, onLine}: { workspace: Workspace; entry: Entry; onLine: (x: number | null) => void }) {
    const {model} = entry;
    const [choice, setChoice] = useState("none");
    const periods = model.getPeriods().filter((p) => p !== model.period);
    const trueColour = ["red", "green", "blue"].every((name) => model.resolveBand(name) !== null);

    useEffect(() => {
        const twins = () => workspace.entries.filter((e) => e.twinOf === entry.id);
        let cancelled = false;
        const end = () => {
            workspace.view.swipe(null, onLine);
            for (const t of twins()) workspace.remove(t.id);
        };
        end();
        if (choice === "none") return;
        void (async () => {
            const twin = await workspace.run("Making a twin…", () => (choice === "true-colour"
                ? model.withStyle({...autoStyle(["red", "green", "blue"]), ...(model.getStyle()?.mask ? {mask: model.getStyle()!.mask} : {})})
                : model.withPeriod(choice)));
            if (!twin) return;
            if (cancelled) { twin.dispose(); return; }
            const other = workspace.add(twin, `${entry.label} (${choice === "true-colour" ? "true colour" : choice})`, {twinOf: entry.id});
            workspace.view.swipe({left: entry.layer, right: other.layer}, onLine);
        })();
        return () => { cancelled = true; end(); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [choice, entry.id]);
    useEffect(() => setChoice("none"), [entry.id]);

    if (model.isElevation || (!periods.length && !trueColour)) return null;
    return (
        <Stack sx={{alignItems: "center"}} direction="row" spacing={1}>
            <CompareIcon fontSize="small" color={choice === "none" ? "disabled" : "primary"}/>
            <FormControl fullWidth>
                <InputLabel id="swipe-against">Swipe against</InputLabel>
                <Select labelId="swipe-against" label="Swipe against" value={choice} onChange={(e) => setChoice(e.target.value)}>
                    <MenuItem value="none">Nothing</MenuItem>
                    {trueColour && <MenuItem value="true-colour">True colour (a twin with another style)</MenuItem>}
                    {periods.map((p) => <MenuItem key={p} value={p}>{p} (a twin on another period)</MenuItem>)}
                </Select>
            </FormControl>
            {choice !== "none" && <Box><Typography variant="caption" color="text.secondary">Drag the line</Typography></Box>}
        </Stack>
    );
}
