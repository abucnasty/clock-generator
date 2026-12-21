import { openResultsStore } from '@/utils/resultsStore';
import type { ResultsStorage, ResultsStore } from '@/features/results/storage/keptResults';

/** Per tab, kept over a reload: the key of the results on screen, so a reload shows them and nothing else */
const SHOWN_MARKER = 'clock-generator-results-shown';

function readShownMarker(): string | null {
    try {
        return sessionStorage.getItem(SHOWN_MARKER);
    } catch {
        return null;
    }
}

function writeShownMarker(key: string | null): void {
    try {
        if (key === null) {
            sessionStorage.removeItem(SHOWN_MARKER);
        } else {
            sessionStorage.setItem(SHOWN_MARKER, key);
        }
    } catch {
        // a page without storage opens with nothing on screen
    }
}

// Open once per page, including when StrictMode mounts the worker hook twice.
let shared: Promise<ResultsStore> | undefined;
export const page_results: ResultsStorage = {
    open: () => shared ??= openResultsStore(),
    readShownMarker,
    writeShownMarker,
};
