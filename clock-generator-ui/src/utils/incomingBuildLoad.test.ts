import { describe, expect, it, vi } from 'vitest';
import { IncomingBuildLoads } from './incomingBuildLoad';

describe('IncomingBuildLoads', () => {
    it('tracks a single load and makes its end handle idempotent', () => {
        const changes: boolean[] = [];
        const loads = new IncomingBuildLoads(active => changes.push(active));
        expect(loads.active).toBe(false);

        const end = loads.begin();
        expect(loads.active).toBe(true);
        expect(changes).toEqual([true]);

        end();
        expect(loads.active).toBe(false);
        expect(changes).toEqual([true, false]);

        // Ending a second time does nothing
        end();
        expect(loads.active).toBe(false);
        expect(changes).toEqual([true, false]);
    });

    it('stays active across overlapping or replaced loads until every active handle ends', () => {
        const onChange = vi.fn();
        const loads = new IncomingBuildLoads(onChange);

        const endFirst = loads.begin();
        const endSecond = loads.begin();
        expect(loads.active).toBe(true);
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenLastCalledWith(true);

        // Ending the first (or second) while the other is active keeps it active
        endFirst();
        expect(loads.active).toBe(true);
        expect(onChange).toHaveBeenCalledTimes(1);

        // Ending the remaining load releases it
        endSecond();
        expect(loads.active).toBe(false);
        expect(onChange).toHaveBeenCalledTimes(2);
        expect(onChange).toHaveBeenLastCalledWith(false);
    });

    it('clears all active loads on clear and ignores stale handles afterwards', () => {
        const changes: boolean[] = [];
        const loads = new IncomingBuildLoads(active => changes.push(active));

        const endFirst = loads.begin();
        const endSecond = loads.begin();
        loads.clear();
        expect(loads.active).toBe(false);
        expect(changes).toEqual([true, false]);

        // Stale handles do not interfere with a subsequent load
        const endThird = loads.begin();
        endFirst();
        endSecond();
        expect(loads.active).toBe(true);
        endThird();
        expect(loads.active).toBe(false);
        expect(changes).toEqual([true, false, true, false]);
    });
});
