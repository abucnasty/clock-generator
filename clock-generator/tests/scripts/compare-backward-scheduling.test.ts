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
const { compareRuns, compareCopies, simulateCopies, comparedSpan, differencesOf, checkAgainstList } = require('../../scripts/compare-backward-scheduling') as {
    compareRuns: (run: { config: Config; model: BuildModel; clock_windows: Windows; window_cycle_ticks: number; hands: Map<string, number>; exact_ticks?: { numerator: number; denominator: number } }) => Compared;
    compareCopies: (run: Parameters<typeof compareRuns>[0], simulated: typeof simulateCopies) => { kinds: string[]; ways: Compared[] } | null;
    simulateCopies: (...run: unknown[]) => { held: Map<string, Float32Array> };
    comparedSpan: (walk: Repeat, simulator: Repeat | null) => { from: number; cycles: number };
    differencesOf: (walked: Map<string, Hand[]>, simulated: Map<string, Hand[]>, span: { from: number; ticks: number }, window_cycle_ticks: number) => Compared;
    checkAgainstList: (found: Map<string, number>, list: DifferenceList, builds: Set<string>) => { by_status: Record<string, number>; problems: string[] };
};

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

it('starts each hand on the tick of the simulator with a window cycle of 768/5 ticks', async () => {
    const config = withoutOutsideSupply(await loadConfigFromFile(config_paths.COPPER_CABLE_FAST)), model = modelOf(config), exact_ticks = { numerator: 768, denominator: 5 };
    const ids = model.inserters.map(({ id }) => id), clock_windows = Object.fromEntries(ids.map((id, index) => [id, [{ start: 10.4 * index, end: 10.4 * index + 5.8 }]]));
    const compared = compareRuns({ config, model, clock_windows, window_cycle_ticks: 768 / 5, exact_ticks, hands: new Map(ids.map(id => [id, 5])) });
    expect(compared).toMatchObject({ kinds: [], inserters: [] });
    // five window cycles at least, each with a hand of every inserter
    expect(compared.starts_compared).toBeGreaterThanOrEqual(5 * ids.length);
});

describe('the walk of 11 copies that take from the same lanes', () => {
    async function compareLogistic(simulated = simulateCopies, exact_ticks?: { numerator: number; denominator: number }) {
        const config = withoutOutsideSupply(await loadConfigFromFile(config_paths.LOGISTIC_SCIENCE_240)), model = modelOf(config);
        const ids = model.inserters.map(({ id }) => id), clock_windows = Object.fromEntries(ids.map(id => [id, [{ start: 0, end: 11 }]]));
        const window_cycle_ticks = exact_ticks ? exact_ticks.numerator / exact_ticks.denominator : CYCLE_TICKS;
        return compareCopies({ config, model, clock_windows, window_cycle_ticks, exact_ticks, hands: new Map(ids.map(id => [id, exact_ticks?.denominator ?? 1])) }, simulated);
    }

    it('starts each hand of every inserter on the tick of the simulator', async () => {
        expect(await compareLogistic()).toMatchObject({ kinds: [], ways: [{ inserters: [], copies: [], unnamed: [], walk_repeats: 3 }] });
    });

    // the simulator's clock would start again after the warm-up, between two of its ticks
    it('starts each hand on the tick of the simulator with a window cycle of 725/3 ticks', async () => {
        const compared = await compareLogistic(simulateCopies, { numerator: 725, denominator: 3 });
        expect(compared).toMatchObject({ kinds: [], ways: [{ inserters: [], copies: [], unnamed: [] }] });
        expect(compared!.ways[0].starts_compared).toBeGreaterThan(0);
    });

    it('is found to differ where one hand of one output inserter on a later copy starts a tick later and is put down on time', async () => {
        const compared = await compareLogistic((...run) => {
            const recorded = simulateCopies(...run), held = recorded.held.get('inserter:2#10')!;
            // the first pickup of a hand that starts within the compared span
            held[held.findIndex((amount, row) => row > CYCLE_TICKS && amount > 0 && held[row - 1] === 0)] = 0;
            return recorded;
        });
        expect(compared).toMatchObject({ kinds: ['copies_starts'], ways: [{ inserters: [{ id: 'inserter:2#10', only_in_walk: [{}], only_in_simulator: [{}] }] }] });
        const [{ only_in_walk: [walk], only_in_simulator: [simulator] }] = compared!.ways[0].inserters;
        expect(simulator.tick).toBe(walk.tick + 1);
    });

    it('is found to differ where the hands of one output inserter on a later copy hold fewer items on the same ticks', async () => {
        const compared = await compareLogistic((...run) => {
            const recorded = simulateCopies(...run), held = recorded.held.get('inserter:2#10')!;
            held.forEach((amount, row) => { held[row] = Math.min(amount, 12); });
            return recorded;
        });
        expect(compared).toMatchObject({ kinds: ['copies_output'], ways: [{ inserters: [], copies: [{ copy: 10 }] }] });
    });
});

const hands = (...all: [tick: number, item: string][]) => new Map([['inserter:1', all.map(([tick, item]) => ({ tick, item }))]]);

it('compares over whole repeats of both runs, so a longer repeat that begins like the other differs', () => {
    const { from, cycles } = comparedSpan({ cycles: 2, repeat: 1 }, { cycles: 4, repeat: 3 });
    expect({ from, cycles }).toEqual({ from: 4, cycles: 3 });
    const walked = hands([10, 'a'], [110, 'a'], [210, 'a']), simulated = hands([10, 'a'], [110, 'a'], [220, 'a']);
    expect(differencesOf(walked, simulated, { from: 0, ticks: cycles * 100 }, 100).kinds).toEqual(['starts']);
});

it('names each hand that only one run has, with its item and from every window cycle', () => {
    const { inserters } = differencesOf(hands([10, 'a'], [110, 'a']), hands([10, 'b'], [30, 'a'], [110, 'a']), { from: 0, ticks: 200 }, 100);
    expect(inserters).toMatchObject([{ only_in_walk: [{ tick: 10, item: 'a' }], only_in_simulator: [{ tick: 10, item: 'b' }, { tick: 30, item: 'a' }] }]);
});

it('fails on a difference that is not in the list of known ones', () => {
    const list = { causes: { fuel: { status: 'fault', text: 'The walk knows no fuel.' } }, differences: [{ cause: 'fuel', kind: 'starts', clocks: { a: 2 } }] };
    expect(checkAgainstList(new Map([['a starts', 2]]), list, new Set(['a'])).problems).toEqual([]);
    expect(checkAgainstList(new Map([['a starts', 2], ['a output', 1]]), list, new Set(['a'])).problems).toEqual(['a output: 1 clocks, not in the list']);
});
