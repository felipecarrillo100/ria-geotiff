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
        fontSize: 13,
        h6: {fontSize: 15, fontWeight: 600},
        subtitle2: {fontWeight: 600, fontSize: 13},
        caption: {fontSize: 11.5},
    },
    components: {
        MuiCssBaseline: {styleOverrides: {
            "*": {scrollbarWidth: "thin", scrollbarColor: "rgba(148,163,184,0.35) transparent"},
            "*::-webkit-scrollbar": {width: 6, height: 6},
            "*::-webkit-scrollbar-thumb": {background: "rgba(148,163,184,0.35)", borderRadius: 3},
        }},
        MuiButton: {defaultProps: {size: "small", disableElevation: true}, styleOverrides: {root: {textTransform: "none", fontWeight: 600}}},
        MuiTab: {styleOverrides: {root: {textTransform: "none", minHeight: 40, minWidth: 0, fontWeight: 600, padding: "6px 12px"}}},
        MuiTabs: {styleOverrides: {root: {minHeight: 40}}},
        MuiChip: {defaultProps: {size: "small"}},
        MuiTextField: {defaultProps: {size: "small"}},
        MuiSelect: {defaultProps: {size: "small"}},
        MuiFormControl: {defaultProps: {size: "small"}},
        MuiToggleButton: {styleOverrides: {root: {textTransform: "none", paddingTop: 3, paddingBottom: 3}}},
        MuiTooltip: {defaultProps: {arrow: true}},
        MuiPaper: {styleOverrides: {root: {backgroundImage: "none"}}},
        MuiTableCell: {styleOverrides: {root: {padding: "4px 8px", fontSize: 12}}},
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
