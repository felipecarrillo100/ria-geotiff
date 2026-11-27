import CloseIcon from "@mui/icons-material/Close";
import {Box, IconButton, Paper, Stack, Table, TableBody, TableCell, TableRow, Typography} from "@mui/material";
import {useEffect, useState} from "react";
import {fmt, mono} from "../theme.js";
import type {Entry, Workspace} from "../workspace.js";

interface Reading { lon: number; lat: number; bands: Record<string, number>; sources: Record<string, number> }

/**
 * The values under a click: `model.getValuesAt(x, y)` in the model's reference. The bands of the period shown go by
 * their names; what the style computes (an index) is in `sources`.
 */
export function Inspector({workspace, entry}: { workspace: Workspace; entry: Entry | null }) {
    const [reading, setReading] = useState<Reading | null>(null);
    useEffect(() => {
        setReading(null);
        if (!entry) return;
        return workspace.view.onClick(async (x, y) => {
            const p = workspace.view.pointIn(entry.model, x, y);
            if (!p) return;
            try {
                const values = await entry.model.getValuesAt(p.x, p.y);
                setReading(values ? {lon: p.lon, lat: p.lat, ...values} : null);
            } catch (e) {
                console.warn(e);
            }
        });
    }, [workspace, entry]);
    if (!reading || !entry) return null;
    const computed = Object.entries(reading.sources).filter(([name]) => !(name in reading.bands));
    return (
        <Paper elevation={6} sx={{position: "absolute", right: 16, top: 16, zIndex: 5, width: 250, maxHeight: "60%", overflow: "auto", p: 1}}>
            <Stack sx={{alignItems: "center", justifyContent: "space-between"}} direction="row">
                <Typography variant="subtitle2">Values at {reading.lat.toFixed(5)}, {reading.lon.toFixed(5)}</Typography>
                <IconButton size="small" onClick={() => setReading(null)}><CloseIcon fontSize="inherit"/></IconButton>
            </Stack>
            <Table size="small">
                <TableBody>
                    {computed.map(([name, value]) => (
                        <TableRow key={`s-${name}`}><TableCell sx={{fontFamily: mono, color: "primary.main", wordBreak: "break-all"}}>{name}</TableCell><TableCell align="right">{fmt(value)}</TableCell></TableRow>
                    ))}
                    {Object.entries(reading.bands).map(([name, value]) => (
                        <TableRow key={name}><TableCell sx={{fontFamily: mono}}>{name}</TableCell><TableCell align="right">{fmt(value)}</TableCell></TableRow>
                    ))}
                </TableBody>
            </Table>
            <Box sx={{mt: 0.5}}><Typography variant="caption" color="text.secondary">{entry.label} · click the map to read another place</Typography></Box>
        </Paper>
    );
}
