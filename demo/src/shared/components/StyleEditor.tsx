import {
    Alert, Box, Button, Collapse, Divider, FormControl, InputLabel, ListSubheader, MenuItem, Select, Slider, Stack, Switch, TextField, ToggleButton,
    ToggleButtonGroup, Tooltip, Typography, FormControlLabel,
} from "@mui/material";
import {useEffect, useState} from "react";
import type {BandStyle, ColorMapSpec, GeoTiffTileSetModel, RampJSON, StretchSpec} from "ria-geotiff";
import {cssGradient, isColorTable, reverseRamp} from "ria-geotiff/toolkit";
import {presetsFor, presetStyle} from "ria-geotiff/presets";
import {ramp, RAMP_GROUPS, type RampName} from "ria-geotiff/ramps";
import {mono} from "../theme.js";
import type {Entry, Workspace} from "../workspace.js";

type Mode = "rgb" | "band" | "expression" | "json";

/** The style as the form shows it. Anything the form cannot show (per-channel stretches, functions) is edited as JSON. */
interface Form {
    mode: Mode;
    red: string; green: string; blue: string;
    band: string;
    expression: string;
    /** A ready-made ramp, or "own": the colour map the style already has (a class table, a custom ramp). */
    ramp: RampName | "own";
    reverse: boolean;
    stretch: Stretch;
    gamma: number;
}

/** A stretch as an object: the form does not write the `[min, max]` short form. */
type Stretch = Exclude<StretchSpec, [number, number]>;
const DEFAULT_STRETCH: Stretch = {type: "percentile", low: 2, high: 98};
const sameRamp = (a: RampJSON, b: RampJSON) => JSON.stringify(a.stops) === JSON.stringify(b.stops);

function rampNameOf(colorMap: RampName | ColorMapSpec | undefined): { ramp: RampName | "own"; reverse: boolean } {
    if (!colorMap) return {ramp: "greys", reverse: false};
    if (typeof colorMap === "string") return {ramp: colorMap, reverse: false};
    if (isColorTable(colorMap)) return {ramp: "own", reverse: false};
    for (const name of Object.values(RAMP_GROUPS).flat()) {
        if (sameRamp(colorMap, ramp(name))) return {ramp: name, reverse: false};
        if (sameRamp(colorMap, reverseRamp(ramp(name)))) return {ramp: name, reverse: true};
    }
    return {ramp: "own", reverse: false};
}

/** The stretch as an object: `[min, max]` is short for a fixed one. */
const stretchOf = (s: StretchSpec | undefined): Stretch =>
    (Array.isArray(s) ? {type: "fixed", min: s[0], max: s[1]} : s ?? DEFAULT_STRETCH);

function formOf(model: GeoTiffTileSetModel, style: BandStyle | null): Form {
    const names = model.getBandNames();
    // A style may name a band by an alias or its role: the selects show the band it finds.
    const nameOf = (written: string) => model.resolveBand(written)?.name ?? written;
    const base: Form = {mode: "json", red: names[0] ?? "", green: names[1] ?? names[0] ?? "", blue: names[2] ?? names[0] ?? "", band: names[0] ?? "",
        expression: "", ramp: "viridis", reverse: false, stretch: DEFAULT_STRETCH, gamma: 1};
    const render = style?.render;
    if (!render || render.type === "custom") return base;
    const stretch = stretchOf(render.stretch);
    const gamma = render.gamma ?? 1;
    if (render.type === "rgb") {
        const channels = [render.red, render.green, render.blue];
        if (!channels.every((c): c is string => typeof c === "string" && model.resolveBand(c) !== null)) return {...base, stretch, gamma};
        return {...base, mode: "rgb", red: nameOf(channels[0]), green: nameOf(channels[1]), blue: nameOf(channels[2]), stretch, gamma};
    }
    if (typeof render.colorMap === "function") return {...base, stretch, gamma};
    const colours = rampNameOf(render.colorMap);
    if (render.band) return {...base, mode: "band", band: nameOf(render.band), ...colours, stretch, gamma};
    if (typeof render.expression === "string") return {...base, mode: "expression", expression: render.expression, ...colours, stretch, gamma};
    return {...base, stretch, gamma};
}

function styleOf(form: Form, current: BandStyle | null): BandStyle {
    const mask = current?.mask ? {mask: current.mask} : {};
    const gamma = form.gamma !== 1 ? {gamma: form.gamma} : {};
    if (form.mode === "rgb") return {render: {type: "rgb", red: form.red, green: form.green, blue: form.blue, stretch: form.stretch, ...gamma}, ...mask};
    const own = current?.render.type === "pseudocolor" && typeof current.render.colorMap !== "function" ? current.render.colorMap : undefined;
    const colorMap = form.ramp === "own" ? own : form.reverse ? reverseRamp(ramp(form.ramp)) : ramp(form.ramp);
    const source = form.mode === "band" ? {band: form.band} : {expression: form.expression};
    return {render: {type: "pseudocolor", ...source, stretch: form.stretch, ...(colorMap ? {colorMap} : {}), ...gamma}, ...mask};
}

function RampSwatch({name, reverse}: { name: RampName; reverse?: boolean }) {
    return <Box sx={{width: 92, height: 12, borderRadius: 0.5, mr: 1, flexShrink: 0, background: cssGradient(reverse ? reverseRamp(ramp(name)) : ramp(name))}}/>;
}

/**
 * A style editor on `model.setStyle(style)`: ready-made styles that fit the bands (`presetsFor(model)`), three bands
 * as colours, one band or an expression through a colour ramp, the stretch, and the style as JSON. A new style is
 * applied when its statistics exist; over bands that were read before, it costs no request.
 */
export function StyleEditor({workspace, entry}: { workspace: Workspace; entry: Entry }) {
    const {model} = entry;
    const style = model.getStyle();
    const [form, setForm] = useState<Form>(() => formOf(model, style));
    const [json, setJson] = useState("");
    const [showJson, setShowJson] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // Another model, another period, or a style set elsewhere (a preset, a manifest): the form follows.
    const signature = JSON.stringify(style, (_, v) => (typeof v === "function" ? "(function)" : v));
    useEffect(() => {
        // The expression typed last stays in its box while another mode is shown.
        setForm((before) => {
            const next = formOf(model, model.getStyle());
            const roles = ["nir", "red"].every((r) => model.resolveBand(r) !== null);
            return next.expression ? next : {...next, expression: before.expression || (roles ? "(nir - red) / (nir + red)" : model.getBandNames()[0] ?? "")};
        });
        setJson(JSON.stringify(model.getStyle(), null, 2) ?? "");
        setError(null);
    }, [model, signature]);

    const bands = model.describeBands();
    const presets = presetsFor(model);

    const apply = async (next: BandStyle) => {
        setError(null);
        try {
            await model.setStyle(next);   // rejects with a StyleError that names the property
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        }
        workspace.changed();
    };
    const change = (patch: Partial<Form>, now = true) => {
        const next = {...form, ...patch};
        setForm(next);
        if (now && next.mode !== "json") void apply(styleOf(next, style));
    };
    const bandSelect = (label: string, value: string, set: (v: string) => void) => (
        <FormControl fullWidth>
            <InputLabel id={`style-band-${label}`}>{label}</InputLabel>
            <Select labelId={`style-band-${label}`} label={label} value={bands.some((b) => b.name === value) ? value : ""} onChange={(e) => set(e.target.value)}>
                {bands.map((b) => (
                    <MenuItem key={b.name} value={b.name}>
                        <Typography variant="body2" sx={{fontFamily: mono}}>{b.name}</Typography>
                        {b.role && b.role !== b.name && <Typography variant="caption" color="primary" sx={{ml: 1}}>{b.role}</Typography>}
                        {!b.opened && <Typography variant="caption" color="text.secondary" sx={{ml: 1}}>lazy</Typography>}
                    </MenuItem>
                ))}
            </Select>
        </FormControl>
    );
    const stretch = form.stretch;

    if (model.isTerrain) {
        return <Alert severity="info">Terrain has no style: its heights are the data. Open the same file as imagery to colour it.
            <br/>Outside this layer the ground is flat: LuciadRIA shows one terrain layer at a time, so the world's terrain is off while this one is on.</Alert>;
    }
    return (
        <Stack spacing={1.5}>
            {presets.length > 0 && (
                <FormControl fullWidth>
                    <InputLabel id="style-preset">Ready-made style</InputLabel>
                    <Select labelId="style-preset" label="Ready-made style" value="" onChange={(e) => void apply(presetStyle(e.target.value))}
                        renderValue={() => ""} displayEmpty={false}>
                        {(["composite", "index", "classes"] as const).flatMap((group) => {
                            const list = presets.filter((p) => p.group === group);
                            return list.length ? [<ListSubheader key={group}>{group === "composite" ? "Composites" : group === "index" ? "Indices" : "Classes"}</ListSubheader>,
                                ...list.map((p) => <MenuItem key={p.id} value={p.id}><Tooltip title={p.description} placement="right"><span>{p.name}</span></Tooltip></MenuItem>)] : [];
                        })}
                    </Select>
                </FormControl>
            )}
            <ToggleButtonGroup exclusive fullWidth size="small" value={form.mode} onChange={(_, mode: Mode | null) => mode && change({mode}, mode !== "expression" || form.expression !== "")}>
                <ToggleButton value="rgb" disabled={bands.length < 2}>Three bands</ToggleButton>
                <ToggleButton value="band">One band</ToggleButton>
                <ToggleButton value="expression">Expression</ToggleButton>
            </ToggleButtonGroup>

            {form.mode === "rgb" && (
                <Stack direction="row" spacing={1}>
                    {bandSelect("Red", form.red, (red) => change({red}))}
                    {bandSelect("Green", form.green, (green) => change({green}))}
                    {bandSelect("Blue", form.blue, (blue) => change({blue}))}
                </Stack>
            )}
            {form.mode === "band" && bandSelect("Band", form.band, (band) => change({band}))}
            {form.mode === "expression" && (
                <Stack spacing={0.75}>
                    <TextField label="Expression" fullWidth multiline minRows={2} value={form.expression} placeholder="(nir - red) / (nir + red)"
                        onChange={(e) => change({expression: e.target.value}, false)}
                        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void apply(styleOf(form, style)); } }}
                        slotProps={{htmlInput: {style: {fontFamily: mono, fontSize: 12.5}, spellCheck: false}}}/>
                    <Stack sx={{flexWrap: "wrap", alignItems: "center"}} direction="row" spacing={0.5} useFlexGap>
                        {bands.slice(0, 14).map((b) => (
                            <Button key={b.name} size="small" variant="text" sx={{minWidth: 0, px: 0.75, py: 0, fontFamily: mono, fontSize: 12.5}}
                                onClick={() => change({expression: `${form.expression}${b.role ?? b.name}`}, false)}>{b.role ?? b.name}</Button>
                        ))}
                        <Box sx={{flex: 1}}/>
                        <Button variant="contained" onClick={() => void apply(styleOf(form, style))}>Apply</Button>
                    </Stack>
                    <Typography variant="caption" color="text.secondary">Band math in a fixed grammar, never run as code: + - * / ^, comparisons, where(), min(), max(), abs(), sqrt()…</Typography>
                </Stack>
            )}
            {(form.mode === "band" || form.mode === "expression") && (
                <Stack sx={{alignItems: "center"}} direction="row" spacing={1}>
                    <FormControl fullWidth>
                        <InputLabel id="style-colours">Colours</InputLabel>
                        <Select labelId="style-colours" label="Colours" value={form.ramp} onChange={(e) => change({ramp: e.target.value as Form["ramp"]})}
                            renderValue={(v) => (v === "own" ? "The style's own colours" : <Stack sx={{alignItems: "center"}} direction="row"><RampSwatch name={v} reverse={form.reverse}/>{v}</Stack>)}>
                            {form.ramp === "own" && <MenuItem value="own">The style's own colours</MenuItem>}
                            {Object.entries(RAMP_GROUPS).flatMap(([group, names]) => [<ListSubheader key={group}>{group}</ListSubheader>,
                                ...names.map((name) => <MenuItem key={name} value={name}><RampSwatch name={name}/>{name}</MenuItem>)])}
                        </Select>
                    </FormControl>
                    <FormControlLabel label="Reverse" disabled={form.ramp === "own"} control={<Switch size="small" checked={form.reverse} onChange={(_, reverse) => change({reverse})}/>}/>
                </Stack>
            )}

            {form.mode !== "json" && (
                <>
                    <Divider/>
                    <Stack direction="row" spacing={1}>
                        <FormControl sx={{minWidth: 150}}>
                            <InputLabel id="style-stretch">Stretch</InputLabel>
                            <Select labelId="style-stretch" label="Stretch" value={stretch.type} onChange={(e) => {
                                const type = e.target.value as Stretch["type"];
                                const [resolved] = model.getResolvedStretches();
                                change({stretch: type === "percentile" ? DEFAULT_STRETCH : type === "stddev" ? {type, n: 2} : type === "minmax" ? {type}
                                    : {type: "fixed", min: Number((resolved?.min ?? 0).toPrecision(3)), max: Number((resolved?.max ?? 1).toPrecision(3))}});
                            }}>
                                <MenuItem value="percentile">Percent clip</MenuItem>
                                <MenuItem value="stddev">Standard deviations</MenuItem>
                                <MenuItem value="minmax">Minimum to maximum</MenuItem>
                                <MenuItem value="fixed">Fixed range</MenuItem>
                            </Select>
                        </FormControl>
                        {stretch.type === "percentile" && <>
                            <TextField label="Low %" type="number" value={stretch.low} onChange={(e) => change({stretch: {...stretch, low: Number(e.target.value)}})}/>
                            <TextField label="High %" type="number" value={stretch.high} onChange={(e) => change({stretch: {...stretch, high: Number(e.target.value)}})}/>
                        </>}
                        {stretch.type === "stddev" && <TextField label="n" type="number" value={stretch.n ?? 2} onChange={(e) => change({stretch: {...stretch, n: Number(e.target.value)}})}/>}
                        {stretch.type === "fixed" && <>
                            <TextField label="Min" type="number" value={stretch.min} onChange={(e) => change({stretch: {...stretch, min: Number(e.target.value)}})}/>
                            <TextField label="Max" type="number" value={stretch.max} onChange={(e) => change({stretch: {...stretch, max: Number(e.target.value)}})}/>
                        </>}
                    </Stack>
                    {stretch.type !== "fixed" && (
                        <Stack direction="row" spacing={1}>
                            <Tooltip title="Statistics of what the map shows now: computeStatistics(bounds)">
                                <Button variant="outlined" onClick={() => {
                                    const bounds = workspace.view.viewBoundsIn(model);
                                    if (bounds) void workspace.run("Statistics of the view…", () => model.computeStatistics(bounds));
                                }}>Stretch to the view</Button>
                            </Tooltip>
                            <Button onClick={() => void workspace.run("Statistics of the whole extent…", () => model.computeStatistics())}>Whole extent</Button>
                        </Stack>
                    )}
                    <Stack sx={{alignItems: "center"}} direction="row" spacing={2}>
                        <Typography variant="caption" sx={{width: 56}}>Gamma {form.gamma.toFixed(1)}</Typography>
                        <Slider size="small" min={0.4} max={2.5} step={0.1} value={form.gamma} onChange={(_, gamma) => setForm({...form, gamma: gamma as number})}
                            onChangeCommitted={(_, gamma) => change({gamma: gamma as number})}/>
                    </Stack>
                </>
            )}
            {form.mode === "json" && <Alert severity="info" sx={{py: 0}}>This style has parts the form does not show (per-channel stretches, expressions as channels, or functions): edit it as JSON.</Alert>}
            {error && <Alert severity="error" sx={{py: 0, overflowWrap: "anywhere"}}>{error}</Alert>}

            <Box>
                <Button size="small" onClick={() => setShowJson(!showJson)}>{showJson ? "Hide" : "Show"} the style as JSON</Button>
                <Collapse in={showJson || form.mode === "json"}>
                    <TextField fullWidth multiline minRows={6} maxRows={18} value={json} onChange={(e) => setJson(e.target.value)}
                        slotProps={{htmlInput: {style: {fontFamily: mono, fontSize: 12.5}, spellCheck: false}}} sx={{mt: 0.5}}/>
                    <Button variant="outlined" sx={{mt: 0.75}} onClick={() => {
                        try { void apply(JSON.parse(json) as BandStyle); } catch (e) { setError(`Not JSON: ${(e as Error).message}`); }
                    }}>Apply the JSON</Button>
                </Collapse>
            </Box>
        </Stack>
    );
}
