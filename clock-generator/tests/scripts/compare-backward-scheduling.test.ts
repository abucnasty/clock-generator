// scripts/compare-backward-scheduling.js: the walk of Backward Scheduling against the simulator, and the check of the list of known differences
import { describe, expect, it } from 'vitest';
import type { Config } from '../../src/config';
import { config_paths } from '../../src/config/config-paths';
import { loadConfigFromFile } from '../../src/config/loader';
import { withoutOutsideSupply } from '../../src/config/outside-supply';
import { modelOf, type BuildModel } from '../../src/crafting/backward-scheduling/build-model';

type Windows = Record<string, { start: number; end: number }[]>;
interface Hand { tick: number; item: string; amount?: number }
interface Compared { kinds: string[]; starts_compared: number; inserters: { id: string; only_in_walk: Hand[]; only_in_simulator: Hand[] }[] }
interface Repeat { cycles: number; repeat: number }
interface DifferenceList {
    causes: Record<string, { status: string; text: string }>;
    differences: { cause: string; kind: string; clocks: Record<string, number> }[];
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { compareRuns, comparedSpan, differencesOf, checkAgainstList, problemsOfList } = require('../../scripts/compare-backward-scheduling') as {
    compareRuns: (run: { config: Config; model: BuildModel; clock_windows: Windows; window_cycle_ticks: number; hands: Map<string, number> }) => Compared;
    comparedSpan: (walk: Repeat, simulator: Repeat | null) => { from: number; cycles: number };
    differencesOf: (walked: Map<string, Hand[]>, simulated: Map<string, Hand[]>, span: { from: number; ticks: number }, window_cycle_ticks: number) => Compared & { shift: number };
    checkAgainstList: (found: Map<string, number>, list: DifferenceList, builds: Set<string>) => { by_status: Record<string, number>; problems: string[] };
    problemsOfList: (list: DifferenceList) => string[];
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const known = require('../../scripts/backward-scheduling-differences.json') as DifferenceList;

const CYCLE_TICKS = 240;

/**
 * Compares a build whose inserters may swing at any time, except those in `short`, which may only on the first ticks of a window
 * cycle. The machines then meet their limits, which a good clock keeps them away from: a clock that the strategy offers hides
 * most changes of a rule.
 */
async function compareOpen(path: string, short: string[] = []): Promise<Compared> {
    const config = withoutOutsideSupply(await loadConfigFromFile(path)), model = modelOf(config);
    const ids = model.inserters.map(({ id }) => id);
    const clock_windows = Object.fromEntries(ids.map(id => [id, [{ start: 0, end: short.includes(id) ? CYCLE_TICKS / 20 : CYCLE_TICKS - 1 }]]));
    return compareRuns({ config, model, clock_windows, window_cycle_ticks: CYCLE_TICKS, hands: new Map(ids.map(id => [id, 1])) });
}

/**
 * The two builds together notice when one of these rules of the walk changes: the productivity bonus, how fast its bar grows,
 * the limit of an ingredient, the block by a full output, a machine that opens for a second ingredient on the tick on which it had room, the
 * ticks of a pickup from a belt, of a swing and of a drop, crafts that go on within a tick, and the tick on which a window first opens.
 * They do not notice when a finished product no longer needs room in the output: no build is known on which that shows
 * and the unchanged walk agrees with the simulator.
 */
describe('the walk starts each hand on the tick of the simulator, and as many items leave the build', () => {
    it('with inserters that may always swing', async () => {
        expect(await compareOpen(config_paths.COPPER_CABLE_FAST)).toMatchObject({ kinds: [], inserters: [], walk_repeats: 2, simulator_repeats: 2, starts_compared: 25 });
    });

    it('with machines whose output is taken away too slowly', async () => {
        expect(await compareOpen(config_paths.ACCUMULATOR_320, ['inserter:1', 'inserter:2'])).toMatchObject({ kinds: [], inserters: [], walk_repeats: 30, simulator_repeats: 30, starts_compared: 710 });
    });
});

describe('the hands that are compared', () => {
    const CYCLE = 100;
    /** Hands of one inserter from tick 0, with an item each */
    const hands = (...all: [tick: number, item: string][]) => new Map([['inserter:1', all.map(([tick, item]) => ({ tick, item }))]]);
    const difference = (walked: Map<string, Hand[]>, simulated: Map<string, Hand[]>, cycles: number) => differencesOf(walked, simulated, { from: 0, ticks: cycles * CYCLE }, CYCLE);

    it('cover a whole number of repeats of both runs, from where both repeat', () => {
        expect(comparedSpan({ cycles: 3, repeat: 1 }, { cycles: 7, repeat: 6 })).toEqual({ from: 7, cycles: 6 });
        expect(comparedSpan({ cycles: 9, repeat: 4 }, { cycles: 7, repeat: 6 })).toEqual({ from: 9, cycles: 12 });
    });

    it('cover the second half of a simulator run that does not repeat, in whole repeats of the walk', () => {
        expect(comparedSpan({ cycles: 3, repeat: 5 }, null)).toEqual({ from: 120, cycles: 115 });
    });

    it('differ where a run of a longer repeat begins like the other', () => {
        const walked = hands([10, 'a'], [110, 'a'], [210, 'a']), simulated = hands([10, 'a'], [110, 'a'], [220, 'a']);
        expect(difference(walked, simulated, 2).kinds).toEqual([]);
        expect(difference(walked, simulated, 3)).toMatchObject({
            kinds: ['starts'], inserters: [{ only_in_walk: [{ tick: 210, item: 'a' }], only_in_simulator: [{ tick: 220, item: 'a' }] }],
        });
    });

    it('name a hand of an earlier window cycle', () => {
        expect(difference(hands([10, 'a'], [110, 'a']), hands([10, 'a'], [12, 'a'], [110, 'a']), 2)).toMatchObject({
            kinds: ['starts'], inserters: [{ only_in_walk: [], only_in_simulator: [{ tick: 12, item: 'a' }] }],
        });
    });

    it('name a hand with another item on the same tick', () => {
        expect(difference(hands([10, 'a']), hands([10, 'b']), 1)).toMatchObject({
            kinds: ['starts'], inserters: [{ only_in_walk: [{ tick: 10, item: 'a' }], only_in_simulator: [{ tick: 10, item: 'b' }] }],
        });
    });

    it('may come whole window cycles later in the one run, but as many for every inserter', () => {
        const walked = new Map([...hands([10, 'a']), ['inserter:2', [{ tick: 20, item: 'a' }]]]);
        const later = (first: number, second: number) => new Map([['inserter:1', [{ tick: first, item: 'a' }]], ['inserter:2', [{ tick: second, item: 'a' }]]]);
        expect(difference(walked, later(110, 120), 2)).toMatchObject({ kinds: [], shift: 100 });
        expect(difference(walked, later(110, 20), 2).kinds).toEqual(['shift']);
    });
});

describe('the list of known differences', () => {
    const list: DifferenceList = {
        causes: { fuel: { status: 'agreed', text: 'The walk knows no fuel.' }, late: { status: 'unexplained', text: 'Not known.' } },
        differences: [{ cause: 'fuel', kind: 'starts', clocks: { a: 2, b: 1 } }, { cause: 'late', kind: 'starts', clocks: { a: 1 } }],
    };
    const check = (found: Record<string, number>, ...builds: string[]) => checkAgainstList(new Map(Object.entries(found)), list, new Set(builds));

    it('takes what it holds, and counts the clocks by the status of their cause', () => {
        expect(check({ 'a starts': 3, 'b starts': 1 }, 'a', 'b')).toEqual({ by_status: { agreed: 3, fault: 0, unexplained: 1, 'not listed': 0 }, problems: [] });
    });

    it('names a difference that is new, one with another number of clocks and one that is gone', () => {
        const { by_status, problems } = check({ 'a starts': 4, 'a output': 1 }, 'a', 'b');
        expect(by_status).toEqual({ agreed: 0, fault: 0, unexplained: 0, 'not listed': 5 });
        expect(problems).toEqual(['a starts: 4 clocks, the list has 3', 'a output: 1 clocks, not in the list', 'b starts: 0 clocks, the list has 1']);
    });

    it('leaves out the builds that did not run', () => {
        expect(check({ 'b starts': 1 }, 'b').problems).toEqual([]);
    });

    it('says what is wrong with an entry', () => {
        expect(problemsOfList(list)).toEqual([]);
        expect(problemsOfList({
            causes: { fuel: { status: 'fine', text: '' } },
            differences: [{ cause: 'heat', kind: 'colour', clocks: { a: 1 } }],
        })).toHaveLength(5);
    });

    it('has a cause with a status and a text for each entry in the repository', () => {
        expect(problemsOfList(known)).toEqual([]);
    });
});
