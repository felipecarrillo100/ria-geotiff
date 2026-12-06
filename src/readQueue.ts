/**
 * Lets a fixed number of reads run at a time, and no more bytes than a budget; the others wait their turn, in
 * order. A tile of a large mosaic touches every file under it: without a limit that is thousands of requests at
 * once, which browsers refuse. A read of a file without overviews can hold hundreds of MiB: without a budget, many
 * of them at once exhaust the tab's memory. A read of a COG holds a few MiB, so the budget never makes one wait.
 *
 * @internal
 */
export class ReadQueue {
    private active = 0;
    private reserved = 0;
    private readonly waiting: { weight: number; go: () => void }[] = [];

    /**
     * @param limit how many jobs run at once (at least 1)
     * @param budget how many bytes the running jobs may hold together; one job alone always runs
     */
    constructor(readonly limit: number, readonly budget = Infinity) {}

    /** The bytes the running jobs hold now (for tests). */
    get held(): number {
        return this.reserved;
    }

    /**
     * Runs `job` when a place is free and its `weight` (the bytes it will hold) fits the budget, and gives both back
     * when it ends, however it ends. Jobs start in the order they arrived: a large one is not passed by small ones.
     */
    async run<T>(job: () => Promise<T>, weight = 0): Promise<T> {
        if (this.waiting.length || !this.fits(weight)) await new Promise<void>((go) => this.waiting.push({weight, go}));
        else this.admit(weight);
        try {
            return await job();
        } finally {
            this.active--;
            this.reserved -= weight;
            while (this.waiting.length && this.fits(this.waiting[0].weight)) {
                const next = this.waiting.shift()!;
                this.admit(next.weight);
                next.go();
            }
        }
    }

    private fits(weight: number): boolean {
        return this.active < this.limit && (this.active === 0 || this.reserved + weight <= this.budget);
    }

    private admit(weight: number): void {
        this.active++;
        this.reserved += weight;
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
