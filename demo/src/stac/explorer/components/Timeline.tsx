import {Box, Tooltip, Typography} from "@mui/material";

/**
 * A strip of bars, one per time bucket (a month or a day), as tall as the bucket has items. A click on a bar
 * limits what is shown to that bucket; a second click on it shows all again. Knows nothing about STAC.
 */
export function Timeline({buckets, value, onChange, unit}: {
    /** The buckets in time order, with how many items each holds. */
    buckets: { label: string; count: number }[];
    /** The bucket shown alone, or null. */
    value: string | null;
    onChange: (label: string | null) => void;
    /** "month" or "day", for the labels read by screen readers. */
    unit: string;
}) {
    if (buckets.length < 2) return null;
    const max = Math.max(...buckets.map((b) => b.count));
    return (
        <Box sx={{mt: 1}}>
            <Box role="group" aria-label={`Items per ${unit}`} sx={{display: "flex", alignItems: "flex-end", gap: "2px", height: 44}}>
                {buckets.map((b) => (
                    <Tooltip key={b.label} title={`${b.label}: ${b.count} item${b.count === 1 ? "" : "s"}`} placement="top">
                        <Box component="button" type="button" aria-pressed={value === b.label} aria-label={`${b.label}: ${b.count} items`}
                            onClick={() => onChange(value === b.label ? null : b.label)}
                            sx={{flex: 1, minWidth: 3, maxWidth: 28, height: `${Math.max(8, (b.count / max) * 100)}%`, p: 0, border: 0, borderRadius: "2px 2px 0 0", cursor: "pointer",
                                bgcolor: value === b.label ? "primary.main" : value ? "rgba(148,163,184,0.35)" : "rgba(56,189,248,0.55)",
                                "&:hover": {bgcolor: "warning.main"}, "&:focus-visible": {outline: "2px solid", outlineColor: "warning.main"}}}/>
                    </Tooltip>
                ))}
            </Box>
            <Box sx={{display: "flex", justifyContent: "space-between"}}>
                <Typography variant="caption" color="text.secondary">{buckets[0].label}</Typography>
                <Typography variant="caption" color={value ? "primary" : "text.secondary"}>{value ? `Only ${value} · click it again for all` : `per ${unit}`}</Typography>
                <Typography variant="caption" color="text.secondary">{buckets[buckets.length - 1].label}</Typography>
            </Box>
        </Box>
    );
}
