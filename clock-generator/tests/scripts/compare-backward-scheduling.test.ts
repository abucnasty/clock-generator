// scripts/compare-backward-scheduling.js: the walk of Backward Scheduling against the simulator, and the check of the list of known differences
import { describe, expect, it } from 'vitest';
import type { Config } from '../../src/config';
import { config_paths } from '../../src/config/config-paths';
import { loadConfigFromFile } from '../../src/config/loader';
import { withoutOutsideSupply } from '../../src/config/outside-supply';
import { modelOf, type BuildModel } from '../../src/crafting/backward-scheduling/build-model';

type Windows = Record<string, { start: number; end: number }[]>;
interface Compared { kinds: string[]; starts_compared: number; inserters: { id: string }[] }
interface DifferenceList {
    causes: Record<string, { status: string; text: string }>;
    differences: { cause: string; kind: string; clocks: Record<string, number> }[];
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { compareRuns, checkAgainstList, problemsOfList } = require('../../scripts/compare-backward-scheduling') as {
    compareRuns: (run: { config: Config; model: BuildModel; clock_windows: Windows; window_cycle_ticks: number; hands: Map<string, number> }) => Compared;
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
        expect(await compareOpen(config_paths.COPPER_CABLE_FAST)).toMatchObject({ kinds: [], inserters: [], starts_compared: 50 });
    });

    it('with machines whose output is taken away too slowly', async () => {
        expect(await compareOpen(config_paths.ACCUMULATOR_320, ['inserter:1', 'inserter:2'])).toMatchObject({ kinds: [], inserters: [], starts_compared: 1420 });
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
