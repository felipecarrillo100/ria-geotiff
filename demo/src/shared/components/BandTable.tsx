import {Chip, Table, TableBody, TableCell, TableHead, TableRow, Tooltip, Typography} from "@mui/material";
import type {GeoTiffTileSetModel} from "ria-geotiff";
import {mono} from "../theme.js";

/**
 * Every band of a model, from `model.describeBands()`: its name (what a style writes), its role (what it means),
 * other names that find it, and whether its file is open. A band table needs nothing else, and knows no catalog.
 */
export function BandTable({model}: { model: GeoTiffTileSetModel }) {
    const bands = model.describeBands();
    const periods = model.getPeriods();
    return (
        <>
            <Table size="small">
                <TableHead><TableRow><TableCell>Name</TableCell><TableCell>Role</TableCell><TableCell>Title</TableCell><TableCell>Unit</TableCell><TableCell align="right">File</TableCell></TableRow></TableHead>
                <TableBody>
                    {bands.map((b) => (
                        <TableRow key={b.name} hover>
                            <TableCell sx={{fontFamily: mono}}>
                                <Tooltip title={b.aliases?.length ? `Also found as ${b.aliases.join(", ")}` : ""}><span>{b.name}</span></Tooltip>
                            </TableCell>
                            <TableCell sx={{fontFamily: mono, color: "primary.main"}}>{b.role ?? ""}</TableCell>
                            <TableCell>{b.title ?? ""}{b.wavelength ? ` · ${b.wavelength} µm` : ""}</TableCell>
                            <TableCell>{b.unit ?? ""}</TableCell>
                            <TableCell align="right">
                                <Tooltip title={b.opened ? "Its file is open" : "Lazy: its file is opened when a style first reads the band"}>
                                    <Chip label={b.opened ? "open" : "lazy"} color={b.opened ? "primary" : "default"} variant="outlined" sx={{height: 18, fontSize: 10.5}}/>
                                </Tooltip>
                            </TableCell>
                        </TableRow>
                    ))}
                </TableBody>
            </Table>
            <Typography variant="caption" color="text.secondary" sx={{display: "block", mt: 1}}>
                A style may name a band by its name, an alias or its role.{periods.length > 1 ? ` ${periods.length} periods: the names mean the bands of the period shown (${model.period}).` : ""}
            </Typography>
        </>
    );
}
