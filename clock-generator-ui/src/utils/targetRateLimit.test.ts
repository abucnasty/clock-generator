import { itemRef as fixtureItem } from "clock-generator/light";
import { describe, expect, it } from 'vitest';
import { configSampleFiles } from 'clock-generator/test-data';
import { itemRef } from 'clock-generator/light';
import type { TargetCounts } from './targetCounts';
import { maxRateText } from './numberText';
import { highestRoundedRate, highestSetpointOf, isTargetAboveMax, machinesMaxOf, rateLimitStatusOf, rateMaxOf, targetRateLineOf, totalMachineCapacity, type MachinesMax, resultComesBack } from './targetRateLimit';
import { installBrowserSimulatorForTests } from '../test/browserSimulator';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import {
    installRunBackend,
    computeMachineFacts,
    ConfigSchema,
    FactorioDataService,
    FeasibilityError,
    SharedLaneSupplyError,
    targetRateMaxOf,
    validateConfig,
    type Config,
} from 'clock-generator/browser';
import oreVoiderExact from 'clock-generator/resources/config-samples/recycling/iron-ore/iron-ore-voider-400-exact-speed.json';
import oreVoiderOverbeaconed from 'clock-generator/resources/config-samples/recycling/iron-ore/iron-ore-voider-400-overbeaconed.json';
import { targetToFill } from './pasteTarget';
import { offeredRateLabel } from './numberText';
import { configToFormData } from './configForm/configMapping';

/**
 * Machine 1 of the logistic science sample (crafting speed 68.906, productivity 100%), as the engine computes it: 11
 * copies make 252.65624125798462/s, the capacity its check names. The engine's check (validateConfig) passes 252.65 and
 * 22.96 (one copy), and refuses 252.66 and 22.97.
 */
const MACHINE_1_MAX = 22.96874920527133;

const one: MachinesMax = { machine_ids: [1], per_copy: MACHINE_1_MAX };
const two: MachinesMax = { machine_ids: [1, 2], per_copy: 30 };
const line = (items_per_second: number, copies: number, max: MachinesMax | null, counts?: TargetCounts) =>
    targetRateLineOf({ items_per_second, copies, max, counts, locale: 'en-US' });
/** The line under the rate, from the most on: what makes it, then what to do */
const atMost = (most: string) => `At most ${most}. Lower the rate or raise Copies. Describe only one copy of the build.`;
const facts = (name: string, output_rate_per_second: number) => ({ output_item: itemRef(name), output_rate_per_second });
/** A machine making gear wheels at `rate` a second, `exact` being its exact rate */
const gears = (id: number, rate: number, exact?: { numerator: number; denominator: number }) =>
    ({ id, facts: { ...facts('iron-gear-wheel', rate), output_rate_ratio: exact } });
type Machines = Parameters<typeof machinesMaxOf>[1];

describe('machinesMaxOf', () => {
    it('uses the output capacity when the target is an independently decoded equal item', () => {
        const item = itemRef('iron-gear-wheel', 'uncommon');
        const target = { ...item };
        const makers: Machines = [{ id: 1, facts: { output_item: item, output_rate_per_second: 5 } }];
        expect(machinesMaxOf(target, makers)).toEqual({ machine_ids: [1], per_copy: 5 });
    });

    it('computes a per-copy ceiling from the contributing machines', () => {
        const cases: { why: string; target?: string; machines: Machines; max: MachinesMax | null }[] = [
            { why: 'sums the machines whose output item is the target, as the engine picks them',
                machines: [gears(1, 10), { id: 2, facts: facts('iron-plate', 99) }, gears(3, 2.5)], max: { machine_ids: [1, 3], per_copy: 12.5 } },
            { why: 'goes by the output item, not the recipe: a recipe named otherwise is made by no machine', target: 'advanced-oil-processing',
                machines: [{ id: 1, facts: facts('heavy-oil', 10) }], max: null },
            { why: 'is unknown while a machine\'s facts are, whatever it makes', machines: [gears(1, 10), { id: 2, facts: undefined }], max: null },
            { why: 'is unknown when a machine\'s facts could not be worked out', machines: [gears(1, 10), { id: 2, facts: null }], max: null },
            { why: 'is null when no machine makes the target', machines: [{ id: 2, facts: facts('iron-plate', 99) }], max: null },
            { why: 'is null without machines', machines: [], max: null },
            { why: 'is null without a target', target: '', machines: [gears(1, 10)], max: null },
            // unsupported arithmetic leaves the most unknown, for the worker's check to report, rather than a numeric estimate
            { why: 'is unknown when an exact rate cannot be read', machines: [gears(1, 2, { numerator: 1, denominator: 0 })], max: null },
            { why: 'is unknown when legacy rates sum past the largest number', machines: [gears(1, 1e308), gears(2, 1e308)], max: null },
            { why: 'is unknown when exact rates sum past the largest number',
                machines: [gears(1, 1e308, { numerator: 1e308, denominator: 1 }), gears(2, 1e308, { numerator: 1e308, denominator: 1 })], max: null },
        ];
        for (const { target = 'iron-gear-wheel', machines, max } of cases) {
            expect(machinesMaxOf(target === '' ? null : itemRef(target), machines)).toStrictEqual(max);
        }
    });
});

/**
 * The recycler of the exact-speed ore voider, as the engine's facts have it: 540 crafts a second, each using 1 iron ore
 * and giving back a quarter of one on average (135 a second), and the overbeaconed one at 852.3 crafts a second.
 */
const recycler = (crafts: number, exact?: { numerator: number; denominator: number }) => ({
    output_item: itemRef('iron-ore'), output_per_craft: 0.25, output_rate_per_second: crafts / 4,
    ...(exact && { output_rate_ratio: exact }),
    inputs: [{ item_name: itemRef('iron-ore'), consumption_rate_per_second: crafts, automated_insertion_limit: 4, amount_per_craft: 1 }],
});
/** The voider's recycler, with its exact output rate */
const voider = recycler(540, { numerator: 135, denominator: 1 });
/** What the voider's recycler destroys, what it gives back taken back into it: 540 x (1 - 1/4) = 405 */
const voiding: MachinesMax = { machine_ids: [1], per_copy: 405, per_copy_ratio: { numerator: 405, denominator: 1 } };
const overbeaconed = { id: 1, facts: recycler(852.3), comes_back: true };
const destroying = (...machines: Machines) => machinesMaxOf(fixtureItem("iron-ore"), machines, 'destroyed');

describe('machinesMaxOf for a target that counts the item destroyed', () => {
    it('computes net ceilings for targets counted as destroyed', () => {
        const cases: { why: string; machines: Machines; max: MachinesMax | null }[] = [
            { why: 'is the crafts a second times what a craft uses less what it gives back: 540 x (1 - 1/4) = 405', machines: [{ id: 1, facts: voider, comes_back: true }], max: voiding },
            { why: 'is 639.2 for the overbeaconed recycler, 852.3 x 0.75', machines: [overbeaconed], max: { machine_ids: [1], per_copy: expect.closeTo(639.225, 6) } },
            { why: 'takes off nothing when what it gives back is not taken back into it', machines: [{ id: 1, facts: voider }],
                max: { machine_ids: [1], per_copy: 540, per_copy_ratio: { numerator: 540, denominator: 1 } } },
            { why: 'takes off nothing when the machine\'s own output is another item', machines: [{ id: 1, facts: { ...recycler(10), output_item: fixtureItem("copper-ore") }, comes_back: true }],
                max: { machine_ids: [1], per_copy: 10 } },
            { why: 'counts the machines that take the item in, not the ones that make it', machines: [
                { id: 1, facts: recycler(540), comes_back: true },
                { id: 2, facts: { output_item: fixtureItem("iron-ore"), output_rate_per_second: 99, output_per_craft: 1, inputs: [] } },
                { id: 3, facts: recycler(100), comes_back: true },
            ], max: { machine_ids: [1, 3], per_copy: 405 + 75 } },
            { why: 'is null when no machine takes the item in', machines: [{ id: 2, facts: { output_item: fixtureItem("iron-ore"), output_rate_per_second: 99 } }], max: null },
            { why: 'is unknown when a machine\'s facts could not be worked out', machines: [{ id: 1, facts: recycler(540) }, { id: 2, facts: null }], max: null },
            { why: 'is unknown while a machine\'s facts are', machines: [{ id: 1, facts: recycler(540) }, { id: 2, facts: undefined }], max: null },
            { why: 'is unknown when the facts do not say what a craft gives', machines: [{ id: 1, facts: { ...recycler(540), output_per_craft: undefined } }], max: null },
        ];
        for (const { machines, max } of cases) {
            expect(destroying(...machines)).toStrictEqual(max);
        }
    });
});

describe('maxRateText', () => {
    it('rounds displayed ceilings down to a feasible rate', () => {
        const cases = [
            { why: 'the capacity the check names', rate: 252.65624125798462, text: '252.65/s' },
            { why: 'what machine 1 makes', rate: MACHINE_1_MAX, text: '22.96/s' },
            { why: 'a rate held as 0.28999…', rate: 0.29, text: '0.29/s' },
            { why: 'a whole rate', rate: 30, text: '30/s' },
            { why: 'under 0.01, to 2 significant digits', rate: 0.0047, text: '0.0047/s' },
            { why: 'under 0.01, rounded down', rate: 0.00479, text: '0.0047/s' },
            { why: 'just under 0.01, not rounded up to it', rate: 0.00999, text: '0.0099/s' },
            { why: '0.01 but for float noise', rate: 0.009999999999999998, text: '0.01/s' },
            { why: 'from 0.005 on, with both digits', rate: 0.00745, text: '0.0074/s' },
            { why: 'nothing', rate: 0, text: '0/s' },
            { why: 'less than nothing', rate: -1, text: '0/s' },
            { why: 'what the overbeaconed recycler destroys', rate: destroying(overbeaconed)!.per_copy, text: '639.22/s' },
        ];
        for (const { rate, text } of cases) {
            expect(maxRateText(rate, 'en-US')).toBe(text);
        }
    });
});

describe('the highest rounded setpoint', () => {
    it.each([121.33, 9.99, 0.29, 0.0101, 0.01, 0.00999, 0.0099, 0.00745, 0.005, 0.0012])('is never more than the most printed beside it: %s', most => {
        expect(highestRoundedRate(most)).toBeLessThanOrEqual(parseFloat(maxRateText(most, 'en-US')));
    });

    it.each([
        // at 10 or more, a whole number
        [121.33, 121, 'Use 121/s'], [121, 121, 'Use 121/s'], [120.99999999999999, 121, 'Use 121/s'], [12345.6, 12345, 'Use 12345/s'],
        [10.99, 10, 'Use 10/s'], [10, 10, 'Use 10/s'], [9.999999999999998, 10, 'Use 10/s'],
        // below 10, one decimal
        [9.99, 9.9, 'Use 9.9/s'], [1.8000000000000003, 1.8, 'Use 1.8/s'], [1.7999999999999998, 1.8, 'Use 1.8/s'],
        [1.01, 1, 'Use 1/s'], [1, 1, 'Use 1/s'], [0.9999999999999999, 1, 'Use 1/s'],
        // below 1, two decimals
        [0.999, 0.99, 'Use 0.99/s'], [0.29, 0.29, 'Use 0.29/s'], [0.2899999999999999, 0.29, 'Use 0.29/s'],
        [0.0101, 0.01, 'Use 0.01/s'], [0.01, 0.01, 'Use 0.01/s'], [0.009999999999999998, 0.01, 'Use 0.01/s'],
        // below 0.01, two significant digits
        [0.00999, 0.0099, 'Use 0.0099/s'], [0.0099, 0.0099, 'Use 0.0099/s'], [0.00745, 0.0074, 'Use 0.0074/s'],
        [0.001239, 0.0012, 'Use 0.0012/s'], [0.001, 0.001, 'Use 0.001/s'], [0.000099999, 0.000099, 'Use 0.000099/s'],
    ])('rounds %d down to %d, which the button names (%s) and the check of the target takes', (most, rounded, label) => {
        expect(highestRoundedRate(most)).toBe(rounded);
        expect(highestRoundedRate(rounded)).toBe(rounded);
        expect(offeredRateLabel(rounded, { locale: 'en-US' })).toBe(label);
        for (const copies of [1, 3, 11, 0.5]) {
            const max: MachinesMax = { machine_ids: [1], per_copy: most / copies };
            const highest = highestSetpointOf(max, copies);
            expect(highest).toBe(rounded);
            expect(isTargetAboveMax(highest!, copies, max)).toBe(false);
        }
    });

    it('stays above 0 and accepted over all sizes, and gives none where nothing is made', () => {
        for (let most = 1.37e-8; most < 1e7; most *= 1.0937) {
            const highest = highestRoundedRate(most);
            expect(highest).toBeGreaterThan(0);
            expect(isTargetAboveMax(highest, 1, { machine_ids: [1], per_copy: most })).toBe(false);
        }
        for (const per_copy of [0, -2]) expect(highestSetpointOf({ machine_ids: [1], per_copy }, 1)).toBeNull();
    });

    it("writes the number in the user's locale without grouping, with the unit of a fluid", () => {
        expect(offeredRateLabel(0.0099, { locale: 'de-DE' })).toBe('Use 0,0099/s');
        expect(offeredRateLabel(12345, { locale: 'de-DE', product_kind: 'fluid' })).toBe('Use 12345 fluid/s');
    });
});

describe('targetRateLineOf', () => {
    it('explains the rate ceiling for each kind of output and copy count', () => {
        const cases: { why: string; rate: number; copies: number; max: MachinesMax | null; counts?: TargetCounts; text: string | null }[] = [
            { why: 'gives the most first, then what makes it, then what to do', rate: 240200, copies: 11, max: one, text: atMost('252.65/s: Machine 1 makes 22.96/s, times 11 copies') },
            { why: 'names several machines, and what they make together', rate: 400, copies: 11, max: two, text: atMost('330/s: Machines 1 and 2 make 30/s together, times 11 copies') },
            { why: 'names three machines', rate: 50, copies: 1, max: { machine_ids: [1, 2, 4], per_copy: 45.5 }, text: atMost('45.5/s: Machines 1, 2 and 4 make 45.5/s together') },
            { why: 'counts every copy: one', rate: 240, copies: 1, max: one, text: atMost('22.96/s: Machine 1 makes 22.96/s') },
            { why: 'counts every copy: a target the copies can make has no line', rate: 240, copies: 11, max: one, text: null },
            { why: 'counts every copy: ten', rate: 240, copies: 10, max: one, text: atMost('229.68/s: Machine 1 makes 22.96/s, times 10 copies') },
            // without exact ratios, the legacy numeric facts pass and refuse what the engine's check does
            { why: 'uses the legacy numeric facts: passes what the engine passes', rate: 252.65, copies: 11, max: one, text: null },
            { why: 'uses the legacy numeric facts: passes the capacity the check names', rate: 252.65624125798462, copies: 11, max: one, text: null },
            { why: 'uses the legacy numeric facts: passes a target just under it', rate: 252.656, copies: 11, max: one, text: null },
            { why: 'uses the legacy numeric facts: refuses what the engine refuses', rate: 252.66, copies: 11, max: one, text: atMost('252.65/s: Machine 1 makes 22.96/s, times 11 copies') },
            { why: 'uses the legacy numeric facts: passes what the engine passes for one copy', rate: 22.96, copies: 1, max: one, text: null },
            { why: 'uses the legacy numeric facts: refuses what the engine refuses for one copy', rate: 22.97, copies: 1, max: one, text: atMost('22.96/s: Machine 1 makes 22.96/s') },
            { why: 'says nothing without a target', rate: 0, copies: 11, max: one, text: null },
            { why: 'says nothing while the machines\' most is not known', rate: 240200, copies: 11, max: null, text: null },
            // a target that counts the item destroyed says destroys; one that counts the item made, makes, as before
            { why: 'has no line for a target the machines can destroy', rate: 400, copies: 1, max: voiding, counts: 'destroyed', text: null },
            { why: 'says destroys', rate: 406, copies: 1, max: voiding, counts: 'destroyed', text: atMost('405/s: Machine 1 destroys 405/s') },
            { why: 'says destroys, times the copies', rate: 4000, copies: 2, max: voiding, counts: 'destroyed', text: atMost('810/s: Machine 1 destroys 405/s, times 2 copies') },
            { why: 'says destroy of several machines', rate: 400, copies: 1, max: two, counts: 'destroyed', text: atMost('30/s: Machines 1 and 2 destroy 30/s together') },
            { why: 'says make of several machines for a target that counts the item made', rate: 400, copies: 1, max: two, counts: 'made',
                text: atMost('30/s: Machines 1 and 2 make 30/s together') },
        ];
        for (const { rate, copies, max, counts, text } of cases) {
            expect(line(rate, copies, max, counts)).toBe(text);
        }
    });
});

describe('isTargetAboveMax', () => {
    it('compares the target with the exact capacity of the copies', () => {
        const cases: { why: string; rate: number; copies: number; max: MachinesMax; capacity: number; above: boolean }[] = [
            { why: 'a target under what the copies destroy', rate: 400, copies: 1, max: voiding, capacity: 405, above: false },
            { why: 'a target of just what they destroy', rate: 405, copies: 1, max: voiding, capacity: 405, above: false },
            { why: 'a target just above it', rate: 405.01, copies: 1, max: voiding, capacity: 405, above: true },
            { why: 'a target that is not finite', rate: Number.POSITIVE_INFINITY, copies: 1, max: one, capacity: MACHINE_1_MAX, above: false },
            { why: 'no copies', rate: 240200, copies: 0, max: one, capacity: 0, above: false },
        ];
        for (const { rate, copies, max, capacity, above } of cases) {
            expect(totalMachineCapacity(max, copies)).toBe(capacity);
            expect(isTargetAboveMax(rate, copies, max)).toBe(above);
        }
    });
});

describe('unsupported rate arithmetic remains an editable worker-validation concern', () => {
    const exact: MachinesMax = { machine_ids: [1], per_copy: 2, per_copy_ratio: { numerator: 2, denominator: 1 } };
    it('omits limits for unrepresentable capacities', () => {
        const cases: { why: string; rate: number; copies: number; max: MachinesMax; capacity: number | null }[] = [
            { why: 'a target of more precision than is supported', rate: 1e-23, copies: 1, max: exact, capacity: 2 },
            { why: 'an exact capacity whose product with the copies overflows', rate: 1, copies: 1e308, max: exact, capacity: null },
            { why: 'a legacy capacity whose product with the copies overflows', rate: 1, copies: 1e308, max: { machine_ids: [1], per_copy: 2 }, capacity: null },
            { why: 'an exact ratio that cannot be read, never replaced by a numeric estimate', rate: 3, copies: 1, max: { ...exact, per_copy_ratio: { numerator: 1, denominator: 0 } }, capacity: null },
        ];
        for (const { rate, copies, max, capacity } of cases) {
            expect(totalMachineCapacity(max, copies)).toBe(capacity);
            expect(isTargetAboveMax(rate, copies, max)).toBe(false);
            expect(line(rate, copies, max)).toBeNull();
        }
    });
});

describe('rateMaxOf', () => {
    const feasible = (per_copy_per_second: number, limit: string | null, current = true) => ({
        max: { per_copy: { numerator: per_copy_per_second, denominator: 1 }, per_copy_per_second, limit }, current,
    });
    const exact: MachinesMax = { machine_ids: [1], per_copy: 30, per_copy_ratio: { numerator: 30, denominator: 1 } };

    it('uses the machine ceiling when the reported engine bound matches, and returns null while the engine bound is missing', () => {
        expect(rateMaxOf(exact, feasible(30, null))).toBe(exact);
        expect(rateMaxOf(two, feasible(30, null))).toBe(two);
        // to within the float noise of the facts' yields
        expect(rateMaxOf(exact, feasible(30 * (1 + 1e-12), null))).toBe(exact);

        expect(rateMaxOf(exact, { max: null, current: false })).toBeNull();
        expect(rateMaxOf(exact, { max: null, current: true })).toBeNull();
        expect(rateMaxOf(null, { max: null, current: false })).toBeNull();
    });

    it('is the engine\'s where something other than the machines stops the target, and says what once it knows for the rate', () => {
        const words = 'Inserters 3 and 4 can bring at most 20 a second of iron ore into the build, and the target is 25 a second. Lower the target.';
        const max = rateMaxOf(exact, feasible(20, words))!;
        expect(totalMachineCapacity(max, 2)).toBe(40);
        expect(isTargetAboveMax(41, 2, max)).toBe(true);
        expect(isTargetAboveMax(40, 2, max)).toBe(false);
        expect(line(41, 2, max)).toBe(`At most 40/s. For one copy: ${words}`);
        expect(line(25, 1, max)).toBe(`At most 20/s: ${words}`);
        expect(line(25, 1, rateMaxOf(exact, feasible(20, words, false)))).toBe(atMost('20/s'));
    });

    it('is the engine\'s where the machines\' facts are not known yet', () => {
        expect(totalMachineCapacity(rateMaxOf(null, feasible(20, null))!, 1)).toBe(20);
    });
});

describe('rateLimitStatusOf', () => {
    const machines: MachinesMax = { machine_ids: [1], per_copy: 121.33 };
    const base = {
        has_item: true,
        has_unknown_recipe: false,
        items_per_second: 300,
        copies: 1,
        machines_only_max: machines,
        feasible: { max: null, failed: false },
        checking: true,
    };

    it('reports checking while pending and above machine capacity, quiet when within capacity or settled with null, and unavailable on failure', () => {
        expect(rateLimitStatusOf(base)).toBe('checking');
        expect(rateLimitStatusOf({ ...base, items_per_second: 100 })).toBeNull();
        expect(rateLimitStatusOf({ ...base, checking: false })).toBeNull();
        expect(rateLimitStatusOf({ ...base, feasible: { max: null, failed: true }, checking: false })).toBe('unavailable');
        expect(rateLimitStatusOf({ ...base, items_per_second: 10, feasible: { max: null, failed: true }, checking: false })).toBe('unavailable');
        expect(rateLimitStatusOf({ ...base, feasible: { max: { per_copy: { numerator: 15, denominator: 1 }, per_copy_per_second: 15, limit: null }, failed: false } })).toBeNull();
        expect(rateLimitStatusOf({ ...base, has_item: false })).toBeNull();
        expect(rateLimitStatusOf({ ...base, has_unknown_recipe: true })).toBeNull();
    });
});

it('takes a rational target within a billionth of the capacity as the capacity, and one further above it as above', () => {
    const bound = { numerator: 7, denominator: 6 };
    const above = { numerator: 1_166_666_669, denominator: 1_000_000_000 };
    const max = { per_copy_ratio: bound, per_copy: 7 / 6, machine_ids: [1] };
    expect(isTargetAboveMax({ numerator: 8400000000000300, denominator: 7200000000000257 }, 1, max)).toBe(false);
    expect(isTargetAboveMax(bound, 1, max)).toBe(false);
    expect(isTargetAboveMax(above, 1, max)).toBe(true);
});

it('uses the lower exact worker bound even if it is within a few billionths of the machines\'', () => {
    const bound = { numerator: 7, denominator: 6 };
    const above = { numerator: 1_166_666_669, denominator: 1_000_000_000 };
    const machine = { machine_ids: [1], per_copy: 7 / 6, per_copy_ratio: above };
    const worker = { current: true, max: { per_copy: bound, per_copy_per_second: 7 / 6, limit: null } };
    const max = rateMaxOf(machine, worker, above);
    expect(isTargetAboveMax(bound, 1, max)).toBe(false);
    expect(isTargetAboveMax(above, 1, max)).toBe(true);
    expect(targetRateLineOf({ items_per_second: above, copies: 1, max })).toBe('At most 1.16/s. Lower the rate or raise Copies. Describe only one copy of the build.');
});

it('checks the worker ceiling of a rational target when the machines report only a matching decimal', () => {
    const bound = { numerator: 7, denominator: 6 };
    const above = { numerator: 1_166_666_669, denominator: 1_000_000_000 };
    const machines = machinesMaxOf(fixtureItem("iron-gear-wheel"), [gears(1, 7 / 6)]);
    const worker = { current: true, max: { per_copy: bound, per_copy_per_second: 7 / 6, limit: null } };
    expect(rateMaxOf(machines, worker, 7 / 6)).toBe(machines);
    const max = rateMaxOf(machines, worker, above);
    expect(isTargetAboveMax(bound, 1, max)).toBe(false);
    expect(targetRateLineOf({ items_per_second: bound, copies: 1, max })).toBeNull();
    expect(isTargetAboveMax(above, 1, max)).toBe(true);
    expect(targetRateLineOf({ items_per_second: above, copies: 1, max }))
        .toBe(atMost('1.16/s: Machine 1 makes 1.16/s'));
});

describe('agreement with the engine', () => {
    installBrowserSimulatorForTests(installRunBackend);

    FactorioDataService.initialize(JSON.parse(factorioData));

    /** The engine refuses a target above what the build can carry before any simulation, with this error */
    function expectNoClockCanHold(error: unknown): void {
        expect(error).toBeInstanceOf(FeasibilityError);
        expect((error as Error).message).toMatch(/^No clock can hold this build's setpoint/);
    }

    function refusalOf(config: Config): unknown {
        try { validateConfig(config); } catch (error) { return error; }
        return undefined;
    }

    /**
     * One gear machine, with hands of 4 so that its inserters carry more than it makes and the machine is what limits the
     * target; each copy has a plate lane of its own, so that the copies' takes from it limit nothing
     */
    function build(copies: number, items_per_second: number, crafting_speed: number, sharing: 'per_copy' | 'shared' = 'per_copy') {
        return ConfigSchema.parse({
            setpoint: { item: fixtureItem("iron-gear-wheel"), copies, items_per_second },
            machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, productivity: 0, crafting_speed }],
            inserters: [
                { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 4, filters: [fixtureItem("iron-plate")] },
                { source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 2 }, stack_size: 4, filters: [fixtureItem("iron-gear-wheel")] },
            ],
            belts: [
                { id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: fixtureItem("iron-plate"), stack_size: 1, sharing, lane_end: { kind: 'infinite' } }, { ingredient: null, stack_size: 1 }] },
                { id: 2, type: 'turbo-transport-belt', lanes: [{ ingredient: fixtureItem("iron-gear-wheel"), stack_size: 1 }, { ingredient: fixtureItem("iron-gear-wheel"), stack_size: 1 }] },
            ],
        });
    }

    describe('the most the field allows knows the copies\' takes from a lane they share', () => {
        it('caps the rate at one shared lane and rejects an excess', () => {
            for (const copies of [2.25, 5.5]) {
                // 2 plates a gear, of a lane of 30 a second: the copies may make 15 gears a second together, below the 10 a
                // second each copy's machine makes
                const config = build(copies, 20, 5, 'shared');
                const max = targetRateMaxOf(config)!;
                expect(max.cut).toBe('shared lane');
                expect(max.per_copy_per_second * copies).toBeCloseTo(15, 9);
                expect(max.limit).toMatch(/^The [0-9.]+ copies share lane 1 of belt 1\./);
                const at = (rate: number) => refusalOf(build(copies, rate, 5, 'shared'));
                expect(at(15)).toBeUndefined();
                expect(at(15.001)).toBeInstanceOf(SharedLaneSupplyError);
            }
        });

        it('names no rate the engine refuses where the coal beside a fixed export is rounded up', () => {
            const lane = (item: string, supply_rate: number) => ({ ingredient: fixtureItem(item), stack_size: 4, supply_rate, sharing: 'shared', lane_end: { kind: 'dead_end' } });
            const arm = (id: number, source: [string, number], sink: [string, number]) => ({ id, source: { type: source[0], id: source[1] }, sink: { type: sink[0], id: sink[1] }, prototype: 'stack-inserter', quality: 'legendary', stack_size: 16 });
            const steel = (items_per_second: number) => ConfigSchema.parse({ format: 2, setpoint: { item: fixtureItem('steel-plate'), items_per_second, copies: 2 },
                machines: [{ id: 1, recipe: fixtureItem('iron-plate'), prototype: 'steel-furnace', crafting_speed: 200, productivity: 0, fuel: fixtureItem('coal') },
                    { id: 2, recipe: fixtureItem('steel-plate'), prototype: 'electric-furnace', crafting_speed: 400, productivity: 0 }],
                chests: [{ id: 1, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
                belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [lane('iron-ore', 120), lane('coal', 16)] },
                    { id: 2, type: 'turbo-transport-belt', strategy: 'export', lanes: [{ ingredient: fixtureItem('iron-plate'), stack_size: 4, consumption_per_second: 10, sharing: 'per_copy' }, { ingredient: null, stack_size: 4, sharing: 'per_copy' }] }],
                inserters: [arm(1, ['belt', 1], ['machine', 1]), arm(2, ['machine', 1], ['machine', 2]), arm(3, ['machine', 1], ['belt', 2]), arm(4, ['machine', 2], ['chest', 1])] });
            const max = rateMaxOf(null, { max: targetRateMaxOf(steel(33)), current: true });
            expect(targetRateLineOf({ items_per_second: 33, copies: 2, max, locale: 'en-US' })).toContain('At most 19.99/s');
            expect(highestSetpointOf(max, 2)).toBe(19);
            expect([19.99, 19].map(rate => refusalOf(steel(rate)))).toEqual([undefined, undefined]);
            expect(refusalOf(steel(20))).toBeInstanceOf(SharedLaneSupplyError);
        });

        it('names a very small rate that a config can state', () => {
            const at = (items_per_second: number, supply_rate: number, copies: number) => {
                const config = build(copies, items_per_second, 5, 'shared');
                const [first, ...others] = config.belts;
                const [plates, empty] = first.lanes;
                return ConfigSchema.parse({ ...config, belts: [{ ...first, lanes: [{ ...plates, supply_rate }, empty] }, ...others] });
            };
            // 2 plates a gear: 4.5e-7 gears a second in all cannot be read as a fraction, nor can 1.1e-7, just above the most of the other
            for (const supply of [9e-7, 2.19999999934e-7]) {
                for (const copies of [1, 2]) {
                    const most = targetRateMaxOf(at(1, supply, copies))!;
                    const max = rateMaxOf(null, { max: most, current: true });
                    const shown = Number(maxRateText(totalMachineCapacity(max!, copies)!, 'en-US').replace('/s', ''));
                    expect(shown).toBeGreaterThan(supply * 0.45);
                    expect(highestSetpointOf(max, copies)).toBe(shown);
                    // the rate is read and planned, and only its period is too long for a clock
                    expect(refusalOf(at(shown, supply, copies))).toMatchObject({ message: expect.stringMatching(/^Period of [0-9.]+ ticks exceeds maximum allowed 500000 ticks$/) });
                    // a paste fills in the rate of one copy
                    const pasted = targetToFill({ target: { item: fixtureItem('iron-gear-wheel'), items_per_second: most.per_copy_per_second, copies: 1 }, source: 'inferred' });
                    if (copies === 1) expect(pasted.items_per_second).toBe(shown);
                }
            }
        });
    });

    describe('target capacity agrees with actual engine validation', () => {
        it('accepts the exact maximum and rejects excess across fractional copy counts', () => {
            for (const copies of [0.5, 2.25, 5.5, 0.001, 0.0625]) {
                for (const crafting_speed of [5, 1.123456789]) {
                    const config = build(copies, 1, crafting_speed);
                    const facts = computeMachineFacts(config.machines[0]);
                    expect(facts.output_rate_ratio).toBeDefined();
                    const max = machinesMaxOf(config.setpoint.item, [{ id: 1, facts }])!;
                    const capacity = totalMachineCapacity(max, copies);
                    expect(capacity).not.toBeNull();
                    if (capacity === null) throw new Error('Expected supported exact capacity');
                    for (const rate of [capacity, capacity + Math.max(Number.EPSILON * capacity, Number.EPSILON), capacity + 0.001]) {
                        const candidate = build(copies, rate, crafting_speed);
                        const above = isTargetAboveMax(rate, copies, max);
                        let engine_rejected = false;
                        try { validateConfig(candidate); } catch (error) {
                            // the feasibility pass refuses a clear excess first; one a rounding error above the maximum is left to the exact check
                            if (rate === capacity + 0.001) expectNoClockCanHold(error);
                            else expect(String(error)).toMatch(/No clock can hold this build's setpoint|cannot meet the setpoint/);
                            engine_rejected = true;
                        }
                        expect(above).toBe(engine_rejected);
                        if (rate === capacity) expect(above).toBe(false);
                        if (rate === capacity + 0.001) expect(above).toBe(true);
                    }
                }
            }
        });

        it('a machine making 10/s supports 5/s but not 6/s with half a copy', () => {
            const config = build(0.5, 5, 5);
            const facts = computeMachineFacts(config.machines[0]);
            expect(facts.output_rate_per_second).toBe(10);
            const max = machinesMaxOf(fixtureItem("iron-gear-wheel"), [{ id: 1, facts }])!;
            expect(totalMachineCapacity(max, 0.5)).toBe(5);
            expect(isTargetAboveMax(5, 0.5, max)).toBe(false);
            expect(isTargetAboveMax(6, 0.5, max)).toBe(true);
            expect(() => validateConfig(config)).not.toThrow();
            expectNoClockCanHold(refusalOf(build(0.5, 6, 5)));
        });

        it('preserves engine normalization for exact setpoints', () => {
            const cases = [
                [2.25, 1.35, false],
                [2.25, 1.3500000000000003, false],
                [2.25, 1.351, true],
                [0.5, 0.3, false],
                [0.5, 0.30000000000000004, false],
                [0.5, 0.301, true],
            ] as const;
            for (const [copies, rate, refused] of cases) {
                const config = build(copies, rate, 0.3);
                const facts = computeMachineFacts(config.machines[0]);
                expect(facts.output_rate_ratio).toEqual({ numerator: 3, denominator: 5 });
                const max = machinesMaxOf(fixtureItem("iron-gear-wheel"), [{ id: 1, facts }])!;
                expect(isTargetAboveMax(rate, copies, max)).toBe(refused);
                if (refused) expectNoClockCanHold(refusalOf(config));
                else expect(() => validateConfig(config)).not.toThrow();
            }
        });

        it('defers a schema-valid tiny rate to the engine without changing it', () => {
            const config = build(2.25, 1e-23, 0.3);
            const facts = computeMachineFacts(config.machines[0]);
            const max = machinesMaxOf(fixtureItem("iron-gear-wheel"), [{ id: 1, facts }])!;
            expect(isTargetAboveMax(config.setpoint.items_per_second, 2.25, max)).toBe(false);
            expect(() => validateConfig(config)).toThrow(/fraction: too many decimal places/);
            expect(config.setpoint.items_per_second).toBe(1e-23);
        });

        it('sums exact ratios before applying Copies and marks mixed legacy facts as approximate', () => {
            const facts = { output_item: itemRef('iron-gear-wheel'), output_rate_per_second: 1 / 3, output_rate_ratio: { numerator: 1, denominator: 3 } };
            const max = machinesMaxOf(fixtureItem("iron-gear-wheel"), [1, 2, 3].map(id => ({ id, facts })))!;
            expect(max.per_copy_ratio).toEqual({ numerator: 1, denominator: 1 });
            expect(totalMachineCapacity(max, 0.5)).toBe(0.5);
            const legacy = machinesMaxOf(fixtureItem("iron-gear-wheel"), [{ id: 1, facts }, { id: 2, facts: { output_item: fixtureItem("iron-gear-wheel"), output_rate_per_second: 1 / 3 } }])!;
            expect(legacy.per_copy_ratio).toBeUndefined();
            expect(totalMachineCapacity(legacy, 0.5)).toBe(legacy.per_copy * 0.5);
        });
    });

    describe('a machine with a rounded crafting speed', () => {
        // automation science from one machine, with hands that carry more than it makes
        const build = (crafting_speed: number, quality?: 'normal' | 'legendary') => ConfigSchema.parse({
            setpoint: { item: fixtureItem('automation-science-pack'), copies: 1, items_per_second: 1 },
            machines: [{ id: 1, prototype: 'assembling-machine-3', quality, recipe: { name: 'automation-science-pack', quality: 'normal' }, productivity: 0, crafting_speed }],
            inserters: [
                { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 12, filters: [fixtureItem('copper-plate')] },
                { source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 12, filters: [fixtureItem('iron-gear-wheel')] },
                { source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 2 }, stack_size: 12, filters: [fixtureItem('automation-science-pack')] },
            ],
            belts: [
                { id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: fixtureItem('copper-plate'), stack_size: 4, sharing: 'per_copy', lane_end: { kind: 'infinite' } }, { ingredient: fixtureItem('iron-gear-wheel'), stack_size: 4, sharing: 'per_copy', lane_end: { kind: 'infinite' } }] },
                { id: 2, type: 'turbo-transport-belt', lanes: [{ ingredient: fixtureItem('automation-science-pack'), stack_size: 4 }, { ingredient: fixtureItem('automation-science-pack'), stack_size: 4 }] },
            ],
        });

        it.each([
            ['cut to 6 decimals, with its quality', 63.007813, 'legendary'],
            ['cut to 6 decimals, without a quality', 63.007813, undefined],
            ['the exact decimal', 63.0078125, undefined],
            ['the game\'s number', 63.00781250000001, 'legendary'],
            ['near no speed of its quality', 63.007813, 'normal'],
        ] as const)('stays what stops the target: %s', (_name, crafting_speed, quality) => {
            const config = build(crafting_speed, quality);
            const facts = computeMachineFacts(config.machines[0]);
            const machines = machinesMaxOf(config.setpoint.item, [{ id: 1, facts }])!;
            const feasible = { max: targetRateMaxOf(config), current: true };
            expect(feasible.max!.per_copy_per_second).toBe(machines.per_copy);
            const max = rateMaxOf(machines, feasible);
            expect(max).toBe(machines);
            expect(line(20, 1, max)).toBe(atMost('12.6/s: Machine 1 makes 12.6/s'));
        });

        it.each([[5.1375, 1.0275], [5.45, 1.09], [4.7, 0.94], [5.0125, 1.0025]])('lets the page and the engine take the target that speed %s makes, and neither takes 0.001 more', (speed, most) => {
            const config = build(speed, 'normal');
            const max = machinesMaxOf(config.setpoint.item, [{ id: 1, facts: computeMachineFacts(config.machines[0]) }])!;
            expect(max.per_copy).toBeLessThan(most);
            expect(isTargetAboveMax(most, 1, max)).toBe(false);
            expect(refusalOf(withRate(config, most))).toBeUndefined();
            expect(isTargetAboveMax(most + 0.001, 1, max)).toBe(true);
            expectNoClockCanHold(refusalOf(withRate(config, most + 0.001)));
            const filled = targetToFill({ target: { item: config.setpoint.item, items_per_second: max.per_copy, copies: 1 }, source: 'inferred' }).items_per_second;
            expect(filled).toBe(highestRoundedRate(most));
            expect(isTargetAboveMax(filled, 1, max)).toBe(false);
        });
    });

    const withRate = (config: Config, items_per_second: number) =>
        ConfigSchema.parse({ ...config, setpoint: { ...config.setpoint, items_per_second } });

    describe('the most a recycler destroys agrees with the engine\'s check of the ore voider samples', () => {
        const maxOf = (sample: unknown) => {
            const config = ConfigSchema.parse(sample);
            const form = configToFormData(config);
            const facts = computeMachineFacts(config.machines[0]);
            const comes_back = resultComesBack(form.machines[0], form.inserters, fixtureItem("iron-ore"));
            return { config, max: machinesMaxOf(fixtureItem("iron-ore"), [{ id: 1, facts, comes_back }], 'destroyed')! };
        };

        it('is 405 a second for the exact-speed recycler: 400 passes, and the engine refuses just above it', () => {
            const { config, max } = maxOf(oreVoiderExact);
            expect(config.setpoint.counts).toBe('destroyed');
            expect(totalMachineCapacity(max, 1)).toBe(405);
            expect(isTargetAboveMax(400, 1, max)).toBe(false);
            expect(() => validateConfig(withRate(config, 400))).not.toThrow();
            expect(isTargetAboveMax(405.01, 1, max)).toBe(true);
            expectNoClockCanHold(refusalOf(withRate(config, 405.01)));
        });

        it('is 480 a second for the overbeaconed recycler: its inserters 3 to 6 bring in 480 of the 639.2 its machine could destroy', () => {
            const { config, max: machines } = maxOf(oreVoiderOverbeaconed);
            expect(totalMachineCapacity(machines, 1)).toBeCloseTo(639.225, 2);
            const feasible = { max: targetRateMaxOf(config), current: true };
            const max = rateMaxOf(machines, feasible)!;
            expect(totalMachineCapacity(max, 1)).toBe(480);
            expect(isTargetAboveMax(400, 1, max)).toBe(false);
            expect(() => validateConfig(withRate(config, 400))).not.toThrow();
            // the engine's check and the page's maximum agree on both sides of 480
            expect(isTargetAboveMax(480, 1, max)).toBe(false);
            expect(() => validateConfig(withRate(config, 480))).not.toThrow();
            for (const rate of [480.01, 639, 639.3]) {
                expect(isTargetAboveMax(rate, 1, max)).toBe(true);
                const refusal = refusalOf(withRate(config, rate));
                expectNoClockCanHold(refusal);
                expect((refusal as Error).message).toContain('Inserters 3, 4, 5 and 6 can bring at most 480 a second of iron ore into the build');
            }
        });

        it('says what stops a target above 480 a second in the engine\'s words', () => {
            const { config, max: machines } = maxOf(oreVoiderOverbeaconed);
            const above = withRate(config, 500);
            const max = rateMaxOf(machines, { max: targetRateMaxOf(above), current: true })!;
            expect(targetRateLineOf({ items_per_second: 500, copies: 1, max, counts: 'destroyed' })).toBe(
                'At most 480/s: Inserters 3, 4, 5 and 6 can bring at most 480 a second of iron ore into the build (4 hands of 16 every 8 ticks), and the target is 500 a second. '
                + 'Lower the target, or give the machines more inserters or bigger hands.');
            // another rate of the same build: the maximum stands, the words wait for the engine
            const waiting = rateMaxOf(machines, { max: targetRateMaxOf(above), current: false })!;
            expect(targetRateLineOf({ items_per_second: 600, copies: 1, max: waiting, counts: 'destroyed' }))
                .toBe('At most 480/s. Lower the rate or raise Copies. Describe only one copy of the build.');
        });

        it('is the machines\' where they are what stops the target', () => {
            const { config, max: machines } = maxOf(oreVoiderExact);
            expect(rateMaxOf(machines, { max: targetRateMaxOf(config), current: true })).toBe(machines);
        });
    });

    describe('what comes back into a recycler', () => {
        const form = configToFormData(ConfigSchema.parse(oreVoiderExact));
        it('is what an inserter takes from the result target into the machine, with the item or with no filter', () => {
            expect(resultComesBack(form.machines[0], form.inserters, fixtureItem("iron-ore"))).toBe(true);
            expect(resultComesBack(form.machines[0], form.inserters, fixtureItem("copper-ore"))).toBe(false);
            expect(resultComesBack({ ...form.machines[0], result_target: undefined }, form.inserters, fixtureItem("iron-ore"))).toBe(false);
            const unfiltered = form.inserters.map(inserter => ({ ...inserter, filters: undefined }));
            expect(resultComesBack(form.machines[0], unfiltered, fixtureItem("iron-ore"))).toBe(true);
            // the inserters that bring the ore in from the infinity chest do not count
            expect(resultComesBack(form.machines[0], form.inserters.filter(inserter => inserter.source.id !== 1), fixtureItem("iron-ore"))).toBe(false);
        });
    });

    describe('over the samples, a target the field allows is never refused by a feasibility check, and one above it always is', () => {
        const files = configSampleFiles();
        const builds = Object.entries(files).flatMap(([file, text]) => {
            const parsed = ConfigSchema.safeParse(JSON.parse(text));
            return parsed.success ? [{ file, config: parsed.data }] : [];
        });
        const refusedByFeasibility = (config: Config): boolean => {
            try { validateConfig(config); return false; } catch (error) { return error instanceof FeasibilityError || error instanceof SharedLaneSupplyError; }
        };

        it('agrees with the rate field for each sample that passes the engine Check', () => {
            let checked = 0;
            for (const { file, config } of builds) {
                const sample = file.slice(file.indexOf('config-samples/') + 'config-samples/'.length);
                // a sample that is refused for another reason is not the one the field speaks for
                if (refusalOf(config) !== undefined) continue;
                const form = configToFormData(config);
                const counts = config.setpoint.counts ?? 'made';
                const machines = config.machines.map((machine, index) => ({
                    id: machine.id,
                    facts: computeMachineFacts(machine),
                    comes_back: resultComesBack(form.machines[index], form.inserters, config.setpoint.item),
                }));
                const machines_max = machinesMaxOf(config.setpoint.item, machines, counts);
                const max = rateMaxOf(machines_max, { max: targetRateMaxOf(config), current: true });
                if (max === null) continue;
                checked++;
                const copies = config.setpoint.copies;
                const capacity = totalMachineCapacity(max, copies)!;
                // the field allows what it prints, rounded down
                const allowed = Math.floor(capacity * 1000) / 1000;
                expect(isTargetAboveMax(allowed, copies, max), sample).toBe(false);
                expect(refusedByFeasibility(withRate(config, allowed)), sample).toBe(false);
                const above = Math.ceil(capacity * 1.01 * 1000) / 1000;
                expect(isTargetAboveMax(above, copies, max), sample).toBe(true);
                expect(refusedByFeasibility(withRate(config, above)), sample).toBe(true);
            }
            expect(checked).toBeGreaterThan(32);
        });
    });
});
