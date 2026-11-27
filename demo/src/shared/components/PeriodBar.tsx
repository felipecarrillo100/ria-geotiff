import PauseIcon from "@mui/icons-material/Pause";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import {IconButton, Paper, Slider, Stack, Typography} from "@mui/material";
import {useEffect, useRef, useState} from "react";
import type {Entry, Workspace} from "../workspace.js";

/**
 * A time slider over `model.getPeriods()`: each step is `model.setPeriod(p)`. The style stays; its band names then
 * mean the bands of that period. Shown only for a model with several periods.
 */
export function PeriodBar({workspace, entry}: { workspace: Workspace; entry: Entry }) {
    const {model} = entry;
    const periods = model.getPeriods();
    const [playing, setPlaying] = useState(false);
    const busy = useRef(false);
    const index = Math.max(0, periods.indexOf(model.period ?? ""));

    const show = async (i: number) => {
        if (busy.current) return;
        busy.current = true;
        try {
            await model.setPeriod(periods[i]);
        } catch (e) {
            console.warn(e);
            setPlaying(false);
        } finally {
            busy.current = false;
            workspace.changed();
        }
    };

    useEffect(() => {
        if (!playing) return;
        const timer = setInterval(() => void show((Math.max(0, periods.indexOf(model.period ?? "")) + 1) % periods.length), 1400);
        return () => clearInterval(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [playing, model]);
    useEffect(() => setPlaying(false), [model]);

    if (periods.length < 2) return null;
    return (
        <Paper elevation={6} sx={{position: "absolute", left: 16, right: 16, bottom: 16, px: 2, py: 0.5, zIndex: 5, maxWidth: 760, mx: "auto"}}>
            <Stack sx={{alignItems: "center"}} direction="row" spacing={2}>
                <IconButton size="small" onClick={() => setPlaying(!playing)}>{playing ? <PauseIcon/> : <PlayArrowIcon/>}</IconButton>
                <Slider size="small" min={0} max={periods.length - 1} step={1} value={index} marks
                    onChange={(_, v) => void show(v as number)} valueLabelDisplay="auto" valueLabelFormat={(v) => periods[v]}/>
                <Typography variant="subtitle2" sx={{minWidth: 84, textAlign: "right"}}>{model.period}</Typography>
            </Stack>
        </Paper>
    );
}
