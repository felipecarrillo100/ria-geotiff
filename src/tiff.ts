import type {GeoTIFF, GeoTIFFImage} from "geotiff";

/**
 * Access to TIFF tags and GeoKeys. All reads of geotiff.js internals go through here.
 *
 * Works with geotiff.js 2.x (plain `fileDirectory` object, `geoKeys` property) and 3.x (`ImageFileDirectory`
 * with `getValue()`, `getGeoKeys()`), so upgrading geotiff.js later only needs a dependency bump.
 * Only "eager" tags are read: image structure, georeferencing, GDAL_NODATA and GDAL_METADATA.
 */
export function tag<T = unknown>(image: GeoTIFFImage, name: string): T | undefined {
    const fd = image.fileDirectory as unknown as { getValue?: (name: string) => unknown } & Record<string, unknown>;
    const value = typeof fd.getValue === "function" ? fd.getValue(name) : fd[name];
    return (value === null ? undefined : value) as T | undefined;
}

export function hasTag(image: GeoTIFFImage, name: string): boolean {
    return tag(image, name) !== undefined;
}

/** Parsed GeoKey directory (`{}` when the image has none; overviews normally have none). */
export function geoKeysOf(image: GeoTIFFImage): Record<string, unknown> {
    try {
        const img = image as unknown as { getGeoKeys?: () => unknown; geoKeys?: unknown };
        const keys = typeof img.getGeoKeys === "function" ? img.getGeoKeys() : img.geoKeys;
        return (keys ?? {}) as Record<string, unknown>;
    } catch {
        return {};
    }
}

/** Byte offset of the first image directory. */
export function firstIFDOffsetOf(tiff: GeoTIFF): number | undefined {
    const offset = (tiff as unknown as { firstIFDOffset?: unknown }).firstIFDOffset;
    return typeof offset === "number" ? offset : undefined;
}

/** NewSubfileType bit 2: the image is a transparency mask. */
export function isMaskImage(image: GeoTIFFImage): boolean {
    return ((tag<number>(image, "NewSubfileType") ?? 0) & 0b100) !== 0;
}

/** PhotometricInterpretation (2 = RGB, 3 = palette, ...). */
export function photometricOf(image: GeoTIFFImage): number | undefined {
    return tag<number>(image, "PhotometricInterpretation");
}

/**
 * The names an image's own tags give its samples, when it is a colour image: `red`, `green`, `blue` for RGB
 * (PhotometricInterpretation 2), then `alpha` for an extra sample the file declares as alpha (ExtraSamples 1 or 2).
 * Null for anything else, and for extra samples the file does not explain (a fourth band of unknown meaning).
 */
export function colourSampleNames(image: GeoTIFFImage, count: number): string[] | null {
    if (photometricOf(image) !== 2 || count < 3) return null;
    const extra = tag<ArrayLike<number> | number>(image, "ExtraSamples");
    const kinds = extra === undefined ? [] : typeof extra === "number" ? [extra] : Array.from(extra);
    const names = ["red", "green", "blue"];
    for (let i = 3; i < count; i++) {
        const kind = kinds[i - 3];
        // Only one alpha, and only when the file says so.
        if ((kind === 1 || kind === 2) && !names.includes("alpha")) names.push("alpha");
        else return null;
    }
    return names;
}

/** Palette (`ColorMap` tag) of palette images: 3 * 2^bits entries, all reds, then greens, then blues. */
export function colorMapOf(image: GeoTIFFImage): ArrayLike<number> | null {
    return photometricOf(image) === 3 ? (tag<ArrayLike<number>>(image, "ColorMap") ?? null) : null;
}

async function gdalMetadata(image: GeoTIFFImage, band: number): Promise<Record<string, unknown>> {
    try {
        // Synchronous in geotiff.js 2.x, asynchronous in 3.x: await handles both.
        return ((await image.getGDALMetadata(band)) ?? {}) as Record<string, unknown>;
    } catch {
        return {};
    }
}

/** GDAL band scale and offset (`value = raw * scale + offset`), `{scale: 1, offset: 0}` when absent. */
export async function gdalScaleOffset(image: GeoTIFFImage, band = 0): Promise<{ scale: number; offset: number }> {
    const metadata = await gdalMetadata(image, band);
    const scale = Number(metadata.SCALE);
    const offset = Number(metadata.OFFSET);
    return {scale: Number.isFinite(scale) && scale !== 0 ? scale : 1, offset: Number.isFinite(offset) ? offset : 0};
}

/** GDAL band description (`gdal_edit.py -bandmeta` / `SetDescription`), if present. */
export async function gdalBandDescription(image: GeoTIFFImage, band = 0): Promise<string | null> {
    const metadata = await gdalMetadata(image, band);
    const description = metadata.DESCRIPTION;
    return typeof description === "string" && description.trim() ? description.trim() : null;
}
