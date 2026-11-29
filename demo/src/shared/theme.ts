import {createTheme} from "@mui/material/styles";

/** Dark, dense and calm: one accent for chosen things, the same in both demos. */
export const theme = createTheme({
    palette: {
        mode: "dark",
        primary: {main: "#38bdf8"},
        secondary: {main: "#a78bfa"},
        warning: {main: "#fbbf24"},
        background: {default: "#0b0f17", paper: "#111827"},
        divider: "rgba(148,163,184,0.16)",
    },
    shape: {borderRadius: 8},
    typography: {
        fontFamily: "Inter, system-ui, sans-serif",
        // MUI's own scale: 14 px text, 12.5 px for secondary lines, nothing smaller.
        fontSize: 14,
        h6: {fontSize: 16, fontWeight: 600},
        subtitle2: {fontWeight: 600, fontSize: 14},
        caption: {fontSize: 12.5, lineHeight: 1.45},
        overline: {fontSize: 12, letterSpacing: "0.06em", lineHeight: 2},
    },
    components: {
        MuiCssBaseline: {styleOverrides: {
            "*": {scrollbarWidth: "thin", scrollbarColor: "rgba(148,163,184,0.35) transparent"},
            "*::-webkit-scrollbar": {width: 6, height: 6},
            "*::-webkit-scrollbar-thumb": {background: "rgba(148,163,184,0.35)", borderRadius: 3},
        }},
        MuiButton: {defaultProps: {size: "small", disableElevation: true}, styleOverrides: {root: {textTransform: "none", fontWeight: 600}}},
        MuiTab: {styleOverrides: {root: {textTransform: "none", minHeight: 42, minWidth: 0, fontWeight: 600, fontSize: 14, padding: "6px 12px"}}},
        MuiTabs: {styleOverrides: {root: {minHeight: 42}}},
        MuiChip: {defaultProps: {size: "small"}, styleOverrides: {root: {fontSize: 12.5}}},
        MuiTextField: {defaultProps: {size: "small"}},
        MuiSelect: {defaultProps: {size: "small"}},
        MuiFormControl: {defaultProps: {size: "small"}},
        MuiToggleButton: {styleOverrides: {root: {textTransform: "none", paddingTop: 3, paddingBottom: 3}}},
        MuiTooltip: {defaultProps: {arrow: true}, styleOverrides: {tooltip: {fontSize: 12.5}}},
        MuiPaper: {styleOverrides: {root: {backgroundImage: "none"}}},
        MuiTableCell: {styleOverrides: {root: {padding: "5px 8px", fontSize: 13}}},
    },
});

export const mono = "'JetBrains Mono', ui-monospace, monospace";

/** A number for people: few digits, no noise. */
export function fmt(v: number | undefined | null): string {
    if (v === undefined || v === null || Number.isNaN(v)) return "–";
    if (v === 0) return "0";
    const a = Math.abs(v);
    return a >= 10000 || a < 0.001 ? v.toExponential(2) : a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : a >= 1 ? v.toFixed(2) : v.toFixed(3);
}
