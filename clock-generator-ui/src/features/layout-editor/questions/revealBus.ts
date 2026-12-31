export interface RevealRequest {
    key: string;
    seq: number;
}

type RevealListener = (request: RevealRequest | null) => void;

let next_seq = 0;
let pending: RevealRequest | null = null;
const listeners = new Set<RevealListener>();

/** Asks the questions panel to show and scroll to `key`, even if it is beyond the first page or not mounted yet */
export function revealQuestion(key: string): void {
    pending = { key, seq: ++next_seq };
    for (const listener of listeners) listener(pending);
}

export const getPendingReveal = (): RevealRequest | null => pending;

export const hasPendingReveal = (): boolean => pending !== null;

export function clearPendingReveal(expected_seq: number): void {
    if (pending?.seq === expected_seq) {
        pending = null;
        for (const listener of listeners) listener(null);
    }
}

/** Clears a pending reveal once a current read no longer has that question */
export function clearStaleReveal(hasKey: (key: string) => boolean): void {
    if (pending !== null && !hasKey(pending.key)) {
        pending = null;
        for (const listener of listeners) listener(null);
    }
}

export function subscribeRevealQuestion(listener: RevealListener): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
