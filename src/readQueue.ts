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
 * Whether an HTTP answer (or the lack of one: `undefined`) says "not now" rather than "no": the request did not get
 * through, the server is busy or asks to wait. 403, 404 and the like are answers, and trying again changes nothing.
 *
 * @internal
 */
export function isTransientStatus(status: number | undefined): boolean {
    return status === undefined || status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
}

// The failed reads during which a request of the file did not get through. geotiff.js does not pass the cause of a
// failed request on (its error says "Request failed" and no more), so the cause is noted where the request is made
// (AccessClient) and the error of the read is marked here. Nothing is read from the text of a message: a damaged
// file whose error happens to hold "503" is not a busy server.
const transient = new WeakSet<object>();

/** Marks the error of a read as caused by a request that did not get through. @internal */
export function markTransient(error: unknown): void {
    if (error && typeof error === "object") transient.add(error);
}

/**
 * Whether a failed read is worth trying again: a request did not get through (the network, a busy browser, a
 * server that says try later), as opposed to data that cannot be decoded or a file that is not there.
 *
 * @internal
 */
export function isTransientReadError(error: unknown): boolean {
    return !!error && typeof error === "object" && (error as { name?: string }).name !== "AbortError" && transient.has(error);
}
