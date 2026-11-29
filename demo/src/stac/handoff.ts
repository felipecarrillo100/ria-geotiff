// The one place the two libraries meet: items chosen in the explorer (stac-finder) are waiting to be opened as a
// model (ria-geotiff). A small store; the dialog (OpenAsCog.tsx) does the hand-off.
import {useSyncExternalStore} from "react";
import type {StacItemJson} from "stac-finder";
import type {Workspace} from "../shared/workspace.js";

/** What the dialog starts with; the user can change all of it. */
export interface HandoffOptions {
    /** Only these asset keys (one asset of one item, from its details); default every GeoTIFF data asset. */
    assets?: string[];
    /** Only the asset keys that match this pattern (catalogs with per-tile keys). */
    assetsMatching?: string;
    combine?: "mosaic" | "day" | "month" | "year";
    terrain?: boolean;
    /** A line about what is being opened (an example's). */
    about?: string;
}

export interface HandoffRequest extends HandoffOptions {
    items: StacItemJson[];
}

class Handoff {
    /** Where models go: the workspace of the map. */
    workspace: Workspace | null = null;
    private request: HandoffRequest | null = null;
    private readonly listeners = new Set<() => void>();

    get = () => this.request;
    subscribe = (l: () => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
    private set(request: HandoffRequest | null) { this.request = request; this.listeners.forEach((l) => l()); }

    /** Asks to open these items, combined, as one layer. */
    ask(items: StacItemJson[], options: HandoffOptions = {}) { if (items.length) this.set({items, ...options}); }
    close() { this.set(null); }
}

export const handoff = new Handoff();
export const useHandoff = () => useSyncExternalStore(handoff.subscribe, handoff.get);
