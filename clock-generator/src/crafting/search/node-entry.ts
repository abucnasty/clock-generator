import { backendTaskActive } from "../plan/run-backend";
import type { ClockAlternativesResult } from "../alternatives/alternatives-types";

export interface Invocation {
    config: object;
    options: object;
    stage: string;
    model: string;
}

export type Listing = ClockAlternativesResult | { legacy: ClockAlternativesResult; recommendation: number | null };
type Host = <R extends Listing>(request: Invocation, work: () => R) => R;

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
