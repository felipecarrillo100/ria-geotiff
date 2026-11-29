/**
 * Lets a fixed number of reads run at a time; the others wait their turn, in order. A tile of a large mosaic
 * touches every file under it: without a limit that is thousands of requests at once, which browsers refuse.
 *
 * @internal
 */
export class ReadQueue {
    private active = 0;
    private readonly waiting: (() => void)[] = [];

    /** @param limit how many jobs run at once (at least 1) */
    constructor(readonly limit: number) {}

    /** Runs `job` when a place is free, and gives the place back when it ends, however it ends. */
    async run<T>(job: () => Promise<T>): Promise<T> {
        if (this.active >= this.limit) await new Promise<void>((resolve) => this.waiting.push(resolve));
        else this.active++;
        try {
            return await job();
        } finally {
            // The place goes straight to the next in line, or becomes free.
            const next = this.waiting.shift();
            if (next) next();
            else this.active--;
        }
    }
}

/**
 * Whether a failed read is worth trying again: the request did not get through (the network, a busy browser, a
 * server that says try later), as opposed to data that cannot be decoded.
 *
 * @internal
 */
export function isTransientReadError(error: unknown): boolean {
    const e = error as { name?: string; message?: string; errors?: unknown[] } | null | undefined;
    if (!e || e.name === "AbortError") return false;
    if (/request failed|error fetching data|failed to fetch|network ?error|load failed|timed? ?out|econnreset|socket hang up|\b(408|425|429|5\d\d)\b/i.test(`${e.name ?? ""} ${e.message ?? ""}`)) return true;
    return Array.isArray(e.errors) && e.errors.some(isTransientReadError);
}
