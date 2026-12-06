import type {GeoTIFFImage} from "geotiff";

/**
 * A bounded cache of decoded file blocks for geotiff.js.
 *
 * geotiff.js can keep decoded blocks per image (`image.tiles`, enabled with `cache: true`) but never evicts them.
 * Models that serve tiles smaller than the file's blocks (Sentinel-2 uses 1024 x 1024 blocks) decode the same block
 * for several tiles; this cache keeps the most recently used decoded blocks across all images given to
 * {@link attach}, so a block is decoded once while its neighbourhood is being viewed.
 *
 * Bounded by count (`maxBlocks`) and by bytes (`maxBytes`): the blocks of a COG are small, so the count decides;
 * the strips of a plain file can be tens of MiB each, so the bytes do.
 */
export class DecodedBlockCache {
    private readonly entries = new Map<string, unknown>();
    private readonly sizes = new Map<string, number>();
    private bytes = 0;
    private nextId = 0;

    constructor(readonly maxBlocks = 96, readonly maxBytes = Infinity) {}

    /** Makes geotiff.js use this cache for an image's decoded blocks. */
    attach(image: GeoTIFFImage): void {
        const prefix = `${this.nextId++}/`;
        // geotiff.js reads and writes `tiles[index]` (and tests `tiles === null`): a Proxy maps that onto the LRU.
        const tiles = new Proxy([] as unknown[], {
            get: (target, property) => {
                if (typeof property === "string" && /^\d+$/.test(property)) {
                    const key = prefix + property;
                    const value = this.entries.get(key);
                    if (value !== undefined) {
                        this.entries.delete(key);
                        this.entries.set(key, value);
                    }
                    return value;
                }
                return Reflect.get(target, property);
            },
            set: (target, property, value) => {
                if (typeof property === "string" && /^\d+$/.test(property)) {
                    const key = prefix + property;
                    this.remove(key);
                    this.entries.set(key, value);
                    // A decode is a promise: its size is known when it resolves. Failed decodes must not stay cached.
                    Promise.resolve(value).then((block) => {
                        if (this.entries.get(key) !== value) return;
                        const size = (block as { data?: ArrayBufferLike } | undefined)?.data?.byteLength ?? 0;
                        this.sizes.set(key, size);
                        this.bytes += size;
                        this.evict();
                    }, () => { if (this.entries.get(key) === value) this.remove(key); });
                    this.evict();
                    return true;
                }
                return Reflect.set(target, property, value);
            },
        });
        (image as unknown as { tiles: unknown }).tiles = tiles;
    }

    get size(): number {
        return this.entries.size;
    }

    /** The bytes of the decoded blocks held (those whose decode has finished). */
    get heldBytes(): number {
        return this.bytes;
    }

    clear(): void {
        this.entries.clear();
        this.sizes.clear();
        this.bytes = 0;
    }

    /** Least recently used first, while over either bound; the newest block always stays. */
    private evict(): void {
        while (this.entries.size > 1 && (this.entries.size > this.maxBlocks || this.bytes > this.maxBytes)) {
            this.remove(this.entries.keys().next().value!);
        }
    }

    private remove(key: string): void {
        if (!this.entries.delete(key)) return;
        this.bytes -= this.sizes.get(key) ?? 0;
        this.sizes.delete(key);
    }
}
