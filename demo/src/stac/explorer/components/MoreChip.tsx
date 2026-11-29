import {Chip, Tooltip} from "@mui/material";

/** "+3" after a shortened list of chips: what was left out is counted, and named in the tooltip. */
export function MoreChip({rest, height = 20, fontSize}: { rest: string[]; height?: number; fontSize?: number }) {
    if (!rest.length) return null;
    return (
        <Tooltip title={rest.join(", ")}>
            <Chip label={`+${rest.length}`} variant="outlined" aria-label={`${rest.length} more: ${rest.join(", ")}`} sx={{height, ...(fontSize ? {fontSize} : {})}}/>
        </Tooltip>
    );
}
