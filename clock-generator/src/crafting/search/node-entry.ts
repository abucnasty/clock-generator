import { backendTaskActive } from "../plan/run-backend";
import type { ClockAlternativesResult } from "../alternatives-types";

export interface Invocation {
    config: object;
    options: object;
    stage: string;
    model: string;
}

export type Listing = ClockAlternativesResult | { legacy: ClockAlternativesResult; recommendation: number | null };
type Host = <R extends Listing>(request: Invocation, work: () => R) => R;

/** How a host settles a finished listing: a recommended clock, a clock without enable windows, or nothing. */
export function listingOutcome(result: Listing): "success" | "no-clock" | "exhausted" {
    const listing = "legacy" in result ? result.legacy : result;
    const index = result.recommendation ?? listing.selected_index;
    const row = listing.alternatives[index];
    if (row?.ranking.no_enable_windows) return "no-clock";
    return result.recommendation != null && row ? "success" : "exhausted";
}

// The browser and backend-free callers retain the original synchronous entry.
// Only the Node host (src/node) installs the native driver. No request or model is registered.
let native: Host | undefined;
let running = false;

export function installNodeHost(host: Host) {
    native = host;
}

export function directNode<R extends Listing>(_request: () => Invocation, work: () => R): R {
    return work();
}

export function invokeNode<R extends Listing>(request: () => Invocation, work: () => R): R {
    if (!native || running || backendTaskActive()) return directNode(request, work);
    running = true;
    try {
        return native(request(), work);
    } finally {
        running = false;
    }
}
