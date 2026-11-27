import {Box, Stack, Typography} from "@mui/material";
import {mono} from "../theme.js";
import type {Workspace} from "../workspace.js";

/** Every request the models made (`onRequest`): what streaming costs, and that restyling costs nothing. */
export function RequestLog({workspace}: { workspace: Workspace }) {
    const recent = workspace.requests.slice(-60).reverse();
    return (
        <Stack spacing={1}>
            <Typography variant="body2">{workspace.requestCount} requests · {(workspace.bytesAsked / 1048576).toFixed(1)} MiB asked for</Typography>
            <Typography variant="caption" color="text.secondary">Range requests of whole 64 KiB blocks. Change a style over bands that are already read and this number stays.</Typography>
            <Box sx={{fontFamily: mono, fontSize: 10.5, lineHeight: 1.5, color: "text.secondary", overflowWrap: "anywhere"}}>
                {recent.map((r, i) => (
                    <Box key={`${workspace.requestCount}-${i}`} sx={{color: r.error || (r.status ?? 200) >= 400 ? "error.light" : undefined}}>
                        {r.status ?? "ERR"} {r.kind} {r.range ? r.range.replace("bytes=", "") : ""} {decodeURIComponent(r.url.split("/").slice(-1)[0]).slice(0, 48)} · {Math.round(r.ms)} ms
                    </Box>
                ))}
            </Box>
        </Stack>
    );
}
