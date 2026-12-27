/**
 * The most starts that one generation tries to see whether tightened clocks hold from every start (`everyStartCheck`), over all of
 * those clocks. That many cost about as much as the whole search of a large build. A clock needs two starts for each tick of its
 * window cycle, so one of more than 500 ticks is not tried at all.
 */
export const EVERY_START_LIMIT = 1_000;

/** Whether `EVERY_START_LIMIT` covers every start of one clock with this counter */
export function canTryEveryStart(counter_ticks: number): boolean {
    return 2 * counter_ticks <= EVERY_START_LIMIT;
}
