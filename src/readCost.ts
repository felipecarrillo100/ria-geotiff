/**
 * What a read costs in memory, from the file's header alone: the blocks geotiff.js decodes for a window, and the
 * array it returns. One rule, used by the model before each read (`limits.readSize`, `limits.memory`) and by the
 * file info's verdict, so that the two never disagree.
 *
 * geotiff.js decodes every block (tile or strip) a window touches, whole. For a COG the blocks are small (256 or
 * 512 pixels a side); for a file in strips a block is a band of the full image width, sometimes thousands of rows,
 * so a small window can decode far more than its own pixels.
 *
 * @internal
 */
import type {GeoTIFFImage} from "geotiff";
import {bitsPerSampleOf} from "./utils.js";

/** The cost of one read, in bytes. @internal */
export interface ReadCost {
    /** Bytes of the blocks decoded. */
    blocks: number;
    /** Bytes of the array returned (the window's pixels, the bands read). */
    output: number;
    /** Both: what the read holds at its peak. */
    total: number;
}

/**
 * The cost of reading `window` (`[x0, y0, x1, y1]`, pixels) of `image`.
 *
 * @param bands the bands read (samples), or the colour channels for a colour model read as RGB
 * @param mask whether a mask image is read with it (one byte per pixel more)
 * @internal
 */
export function readCost(image: GeoTIFFImage, window: readonly number[], bands: number, mask = false): ReadCost {
    const [x0, y0, x1, y1] = window;
    const width = image.getWidth(), height = image.getHeight();
    const tw = image.getTileWidth(), th = image.getTileHeight();
    const bytes = Math.ceil(bitsPerSampleOf(image) / 8);
    // Interleaved (planar configuration 1): a block holds every sample of its pixels, whatever is asked for.
    const planar = (image as unknown as { planarConfiguration?: number }).planarConfiguration ?? 1;
    const perPixel = planar === 2 ? bands * bytes : image.getSamplesPerPixel() * bytes;
    let blocks = 0;
    if (x1 > x0 && y1 > y0) {
        const c0 = Math.floor(Math.max(0, x0) / tw), c1 = Math.floor((Math.min(width, x1) - 1) / tw);
        const r0 = Math.floor(Math.max(0, y0) / th), r1 = Math.floor((Math.min(height, y1) - 1) / th);
        for (let r = r0; r <= r1; r++) {
            // Tiles are stored whole; the last strip holds only the rows that are left.
            const rows = image.isTiled ? th : Math.min(th, height - r * th);
            blocks += (c1 - c0 + 1) * tw * rows * perPixel;
        }
    }
    const pixels = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
    const output = pixels * (bands * bytes + (mask ? 1 : 0));
    return {blocks, output, total: blocks + output};
}
