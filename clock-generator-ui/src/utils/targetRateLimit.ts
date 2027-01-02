import { sameItem, type ItemRef, compareRateToCapacity, isAboveCapacity, isPositiveRate, rateDecimal, fraction, entityLabel } from 'clock-generator/light';
import type { Ratio, SetpointRate } from 'clock-generator/light';
import { copiesProblem } from './copiesProblem';
import type { SerializableMachineFacts } from 'clock-generator/browser';
import { maxRateText } from './numberText';
import type { TargetCounts } from './targetCounts';
import type { InserterFormData, MachineFormData } from './configForm/formData';

/** The machines that make the target (or, for a target that counts the item destroyed, destroy it), and the most they make or destroy together in one copy of the build */
export interface MachinesMax {
    machine_ids: number[];
    /** The sum of their Machine Facts' max rates, in items per second; for a destroyed target, the most they destroy */
    per_copy: number;
    /** Present when every machine supplied its exact capacity. */
    per_copy_ratio?: { numerator: number; denominator: number };
    /** Kept when the exact sum does not fit a single ratio. */
    per_copy_parts?: readonly Ratio[];
    /**
     * Set when something other than the machines' speed stops the target (a hand, an inserter, a belt): the engine's
     * words for it, empty while they are not yet known for the rate typed in. The most is then the engine's.
     */
    other_limit?: string;
}

/** What the engine's feasibility pass says of the build (`targetRateMaxOf`), as the page needs it */
interface FeasibleMax {
    max: { per_copy: { numerator: number; denominator: number }; per_copy_per_second: number; limit: string | null } | null;
    /** Whether `max.limit` is for the rate typed in */
    current: boolean;
}

/**
 * The most the target can be: the engine's feasibility pass's, which counts the machines' speed with the inserters, belts
 * and hands, the same pass that refuses a target above it. Null while that answer is missing, pending or failed: never
 * falls back to the machines' speed alone. Where the machines are what stops the target, the machines' clause stays;
 * otherwise `other_limit` says what does.
 */
export function rateMaxOf(machines: MachinesMax | null, feasible: FeasibleMax, rate?: SetpointRate): MachinesMax | null {
    const found = feasible.max;
    if (found === null) return null;
    // the same to within the float noise of the facts' yields, which the pass leaves unrefused too (a billionth)
    const same = machines !== null && Math.abs(machines.per_copy - found.per_copy_per_second) <= 1e-9 * found.per_copy_per_second;
    const parts = machines && capacityParts(machines);
    if (typeof rate === 'object' && parts) {
        if (!compareRateToCapacity(found.per_copy, parts, 1).below) return machines;
    } else if (same && machines) {
        if (typeof rate === 'object') {
            return { ...machines, per_copy: found.per_copy_per_second, per_copy_ratio: found.per_copy };
        }
        return machines;
    }
    return {
        machine_ids: machines?.machine_ids ?? [],
        per_copy: found.per_copy_per_second,
        per_copy_ratio: found.per_copy,
        other_limit: feasible.current && found.limit ? found.limit : '',
    };
}

function capacityParts(max: MachinesMax): readonly Ratio[] | undefined {
    return max.per_copy_parts ?? (max.per_copy_ratio && [max.per_copy_ratio]);
}

function exactSum(parts: Ratio[]) {
    const sum = parts.reduce((sum, part) => sum.add(fraction(part.numerator, part.denominator)), fraction(0));
    const ratio = { numerator: sum.get_numerator, denominator: sum.get_denominator };
    return compareRateToCapacity(ratio, parts, 1).equal ? { per_copy_ratio: ratio } : { per_copy_ratio: ratio, per_copy_parts: parts };
}

/** What a machine's facts say of its output; null when it has no recipe or they could not be worked out, undefined until they are */
type OutputFacts = (Pick<SerializableMachineFacts, 'output_item' | 'output_rate_per_second' | 'output_rate_ratio'>
    & Partial<Pick<SerializableMachineFacts, 'output_per_craft' | 'inputs'>>) | null | undefined;

/** A machine of the build with its facts; `comesBack` says that what it gives back of the item is taken back into it */
interface MachineWithFacts {
    id: number;
    facts: OutputFacts;
    comes_back?: boolean;
}

/**
 * What one machine can destroy of the target item a second: its crafts a second times what a craft uses of the item,
 * less what a craft gives back of it when its own output is that item and the build takes that back into it (the engine's
 * `targetCapacityPerSecond`). A craft gives back its output per craft, so the crafts times it are the output rate: exact
 * where the facts have the exact output rate. Null when the facts do not say what the machine uses.
 */
function destroyedCapacity(item: ItemRef, facts: NonNullable<OutputFacts>, comes_back: boolean): { value: number; exact: ReturnType<typeof fraction> | null } | null {
    const used = facts.inputs?.find((input) => sameItem(input.item_name, item))?.amount_per_craft;
    const per_craft = facts.output_per_craft;
    if (used === undefined || per_craft === undefined || !(per_craft > 0) || !Number.isFinite(facts.output_rate_per_second)) return null;
    const gives_back = comes_back && sameItem(facts.output_item, item);
    const value = facts.output_rate_per_second / per_craft * used - (gives_back ? facts.output_rate_per_second : 0);
    try {
        const rate = facts.output_rate_ratio ? fraction(facts.output_rate_ratio.numerator, facts.output_rate_ratio.denominator) : null;
        const exact = rate && rate.divide(fraction(per_craft)).multiply(fraction(used));
        return { value, exact: exact && gives_back ? exact.subtract(rate) : exact };
    } catch {
        return { value, exact: null };
    }
}

/**
 * Whether what a machine puts into its result target is taken back into it by an inserter that carries the item (an
 * inserter without filters carries what its source holds): the engine counts that as given back, not destroyed
 */
export function resultComesBack(machine: Pick<MachineFormData, 'id' | 'result_target'>, inserters: readonly InserterFormData[], item: ItemRef | null): boolean {
    const target = machine.result_target;
    return item !== null && target !== undefined && inserters.some(inserter => inserter.source.type === 'chest' && inserter.source.id === target.id
        && inserter.sink.type === 'machine' && inserter.sink.id === machine.id
        && (!inserter.filters?.length || inserter.filters.some(filter => sameItem(filter, item))));
}

/**
 * The most the machines making the target can make together, from each one's max rate. They are picked as the engine's
 * check picks them (`planOutputCycle`): the machines whose output item is named as the target recipe. Null when none
 * makes it, or when any machine has no facts (no recipe, not yet worked out, or could not be worked out): it might make or destroy
 * the target, and a sum without it would be too low, and find a problem where there is none.
 *
 * For a target that counts the item destroyed, the machines that count are those that take the item as an ingredient,
 * and the most each destroys is its crafts a second times what a craft uses of the item, less what it gives back of the
 * item into itself (`comesBack`).
 */
export function machinesMaxOf(target_item: ItemRef | null, machines: MachineWithFacts[], counts: TargetCounts = 'made'): MachinesMax | null {
    if (!target_item || machines.some((machine) => machine.facts === undefined || machine.facts === null)) {
        return null;
    }
    if (counts === 'destroyed') {
        const destroying = machines.filter((machine) => machine.facts?.inputs?.some((input) => sameItem(input.item_name, target_item)));
        const capacities = destroying.map((machine) => destroyedCapacity(target_item, machine.facts!, machine.comes_back === true));
        if (destroying.length === 0 || capacities.some((capacity) => capacity === null)) return null;
        const per_copy = capacities.reduce((sum, capacity) => sum + capacity!.value, 0);
        if (!Number.isFinite(per_copy)) return null;
        const parts = capacities.map(capacity => capacity!.exact);
        const exact = parts.every(part => part !== null)
            ? exactSum(parts.map(part => ({ numerator: part.get_numerator, denominator: part.get_denominator }))) : {};
        return {
            ...exact,
            machine_ids: destroying.map((machine) => machine.id),
            per_copy,
        };
    }
    const making = machines.filter((machine) => sameItem(machine.facts?.output_item, target_item));
    if (making.length === 0 || making.some((machine) => !Number.isFinite(machine.facts?.output_rate_per_second))) {
        return null;
    }
    const rate_per_copy = making.reduce((sum, machine) => sum + (machine.facts?.output_rate_per_second ?? 0), 0);
    if (!Number.isFinite(rate_per_copy)) return null;
    try {
        const parts = making.map(machine => machine.facts!.output_rate_ratio);
        const exact = parts.every(part => part !== undefined && part !== null) ? exactSum(parts) : {};
        return {
            ...exact,
            machine_ids: making.map((machine) => machine.id),
            per_copy: rate_per_copy,
        };
    } catch {
        // Unsupported precision/overflow leaves capacity unknown. The worker still validates the retained build.
        return null;
    }
}

/** Exact current-worker capacity; legacy numeric-only facts use their approximate sum/product. Null defers unsupported arithmetic to worker validation. */
export function totalMachineCapacity(max: MachinesMax, copies: number): number | null {
    try {
        const capacity = max.per_copy_ratio
            ? fraction(max.per_copy_ratio.numerator, max.per_copy_ratio.denominator).multiply(copies).toDecimal()
            : max.per_copy * copies;
        return Number.isFinite(capacity) ? capacity : null;
    } catch {
        return null;
    }
}

/** Same comparison as planOutputCycle for supported values (isAboveCapacity); unsupported arithmetic must not crash the editable form. */
export function isTargetAboveMax(items_per_second: SetpointRate, copies: number, max: MachinesMax | null): boolean {
    if (!max || !isPositiveRate(items_per_second) || copiesProblem(copies)) return false;
    const parts = capacityParts(max);
    if (typeof items_per_second !== 'number' && parts) {
        return compareRateToCapacity(items_per_second, parts, copies).above;
    }
    const capacity = totalMachineCapacity(max, copies);
    if (capacity === null) return false;
    if (typeof items_per_second !== 'number') return isAboveCapacity(rateDecimal(items_per_second), capacity);
    try {
        const target = fraction(items_per_second).divide(60).multiply(60).toDecimal();
        return Number.isFinite(target) && isAboveCapacity(target, capacity);
    } catch {
        // The existing Check/Generate worker reports its validation error without losing the imported or saved form.
        return false;
    }
}

/**
 * Source of truth: the highest rounded setpoint under a most, for the button beside the problem line and for an import.
 * Down to a whole number from 10 on, to one decimal from 1, to two from 0.01, and to 2 significant digits below. A most
 * that is round but for float noise (120.99999999999999) is that round number, as the check of a target allows it
 * (isAboveCapacity). 0 only where the most is not above 0.
 */
export function highestRoundedRate(most: number): number {
    if (!(most > 0)) return 0;
    const decimals = most >= 10 ? 0 : most >= 1 ? 1 : most >= 0.01 ? 2 : 1 - Math.floor(Math.log10(most));
    const scale = 10 ** decimals;
    const nearest = Math.round(most * scale);
    return (isAboveCapacity(nearest / scale, most) ? nearest - 1 : nearest) / scale;
}

/** The highest rounded setpoint for all copies of a build; null while the most is not known, or not above 0 */
export function highestSetpointOf(max: MachinesMax | null, copies: number): number | null {
    return (max && highestRoundedRate(totalMachineCapacity(max, copies) ?? 0)) || null;
}

/** "Machine 1", "Machines 1 and 2", "Machines 1, 2 and 3" */
function machinesText(ids: number[]): string {
    if (ids.length === 1) {
        return entityLabel('machine', ids[0]);
    }
    return `Machines ${ids.slice(0, -1).join(', ')} and ${ids[ids.length - 1]}`;
}

/**
 * The line under Items per Second when the target is more than the machines can make, a problem: the most first, what
 * makes it, then what to do. "At most 252.65/s: Machine 1 makes 22.96/s, times 11 copies. Lower the rate, or raise Copies
 * or add machines." Null when the target is not more. A target that counts the item destroyed says "destroys".
 */
export function targetRateLineOf(
    { items_per_second, copies, max, counts = 'made', locale, fluid = false }: {
        items_per_second: SetpointRate;
        copies: number;
        max: MachinesMax | null;
        /** What the rate counts: a target that counts the item destroyed says what the machines destroy */
        counts?: TargetCounts;
        locale?: Intl.LocalesArgument;
        fluid?: boolean;
    },
): string | null {
    if (!max || !isTargetAboveMax(items_per_second, copies, max)) {
        return null;
    }
    const capacity = totalMachineCapacity(max, copies);
    if (capacity === null) return null;
    const maximum = (rate: number) => maxRateText(rate, locale, fluid);
    if (max.other_limit !== undefined) {
        const total = maximum(capacity);
        if (max.other_limit === '') return `At most ${total}. Lower the rate or raise Copies. Describe only one copy of the build.`;
        return copies !== 1 ? `At most ${total}. For one copy: ${max.other_limit}` : `At most ${total}: ${max.other_limit}`;
    }
    const one = max.machine_ids.length === 1;
    const verb = counts === 'destroyed' ? (one ? 'destroys' : 'destroy') : (one ? 'makes' : 'make');
    const machines = `${machinesText(max.machine_ids)} ${verb} ${maximum(max.per_copy)}${one ? '' : ' together'}`;
    const total = maximum(capacity);
    return copies !== 1
        ? `At most ${total}: ${machines}, times ${copies} copies. Lower the rate or raise Copies. Describe only one copy of the build.`
        : `At most ${total}: ${machines}. Lower the rate or raise Copies. Describe only one copy of the build.`;
}

/** Non-numeric status of the rate field while the real build limit is not available. */
export type RateLimitStatus = 'checking' | 'unavailable' | null;

export const RATE_LIMIT_STATUS_TEXT: Record<Exclude<RateLimitStatus, null>, string> = {
    checking: 'Checking rate limit…',
    unavailable: 'The rate limit could not be checked.',
};

/**
 * Status note for the rate field when the real build limit is not available:
 * - `'unavailable'` when the limit query failed (or timed out), so the page says so instead of falling back.
 * - `'checking'` while the limit is still being worked out and the typed rate already exceeds what the machines alone can
 *   make, holding the line with no number so it does not jump when the real limit arrives while normal builds stay quiet.
 * - `null` otherwise (real limit is known, no setpoint item, build cannot be read yet, or normal pending build).
 */
export function rateLimitStatusOf({
    has_item,
    has_unknown_recipe,
    items_per_second,
    copies,
    machines_only_max,
    feasible,
    checking,
}: {
    has_item: boolean;
    has_unknown_recipe: boolean;
    items_per_second: SetpointRate;
    copies: number;
    machines_only_max: MachinesMax | null;
    feasible: Pick<FeasibleMax, 'max'> & { failed: boolean };
    checking: boolean;
}): RateLimitStatus {
    if (!has_item || has_unknown_recipe || feasible.max !== null) return null;
    if (feasible.failed) return 'unavailable';
    if (checking && isTargetAboveMax(items_per_second, copies, machines_only_max)) return 'checking';
    return null;
}
