/** Runs `work` with Find's arrivals in its maker log (`find_examined` and `find_confirmed` events), without previews */
export function withFindEvents<T>(work: () => T): T {
    const before = process.env.CLOCK_FIND_PREVIEW;
    process.env.CLOCK_FIND_PREVIEW = "0";
    try {
        return work();
    } finally {
        if (before === undefined) delete process.env.CLOCK_FIND_PREVIEW;
        else process.env.CLOCK_FIND_PREVIEW = before;
    }
}
