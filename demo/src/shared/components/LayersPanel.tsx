import CenterFocusStrongIcon from "@mui/icons-material/CenterFocusStrong";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutlined";
import TerrainIcon from "@mui/icons-material/Terrain";
import {Box, Checkbox, Chip, IconButton, List, ListItemButton, ListItemText, Stack, Tooltip, Typography} from "@mui/material";
import type {Workspace} from "../workspace.js";

/** The models on the map, top layer first: show or hide, fly to, remove, and choose the one to style. */
export function LayersPanel({workspace}: { workspace: Workspace }) {
    const entries = workspace.entries.filter((e) => !e.twinOf).slice().reverse();
    if (!entries.length) return <Typography variant="body2" color="text.secondary" sx={{p: 1}}>Nothing is open yet.</Typography>;
    return (
        <List dense disablePadding>
            {entries.map((e) => (
                <ListItemButton key={e.id} selected={e.id === workspace.currentId} onClick={() => workspace.select(e.id)} sx={{borderRadius: 1, pl: 0.5, pr: 0.5}}>
                    <Checkbox size="small" checked={e.layer.visible} onClick={(event) => event.stopPropagation()}
                        onChange={(_, checked) => { e.layer.visible = checked; workspace.changed(); }}/>
                    <ListItemText primary={<Stack sx={{alignItems: "center"}} direction="row" spacing={0.75}>
                        <Typography variant="body2" noWrap>{e.label}</Typography>
                        {e.model.isElevation && <Tooltip title="Terrain: LuciadRIA shows one elevation layer at a time"><TerrainIcon fontSize="inherit" color="secondary"/></Tooltip>}
                        {e.model.getPeriods().length > 1 && <Chip label={e.model.period} variant="outlined" sx={{height: 22, fontSize: 12.5}}/>}
                    </Stack>} secondary={e.note} slotProps={{secondary: {noWrap: true, sx: {fontSize: 12.5}}}}/>
                    <Box sx={{flexShrink: 0}}>
                        <Tooltip title="Fly to it"><IconButton size="small" onClick={(event) => { event.stopPropagation(); void workspace.view.fit(e.model); }}><CenterFocusStrongIcon fontSize="inherit"/></IconButton></Tooltip>
                        <Tooltip title="Remove it and free its memory"><IconButton size="small" onClick={(event) => { event.stopPropagation(); workspace.remove(e.id); }}><DeleteOutlineIcon fontSize="inherit"/></IconButton></Tooltip>
                    </Box>
                </ListItemButton>
            ))}
        </List>
    );
}
