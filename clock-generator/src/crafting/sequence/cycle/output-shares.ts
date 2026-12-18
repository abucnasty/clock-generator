import { type PlanningOverrides } from "../../../config/planning-period";
import { itemLabel, RecipeMap } from "../../../data/item-ref";
import { composedPeriod, periodAtLimit } from "../../../config/setpoint-rate";
import type { Config } from "../../../config";
import Fraction, { fraction, gcdNumberSigned } from "../../../data-types/fraction";
import { Entity, handSizeFor, type Machine, type ReadableEntityRegistry } from "../../../entities";
import { ratioOf } from "../../../entities/traits/ratio";
import { mainProductRateOf, traitsOf } from "../../../entities/traits/traits-of";
import { CodedError, reasonOf, type MakerReason } from "../../maker-log";
import type { Balance } from "../../planner/balance";
import { counterOverLimitOf, SIMULATION_BUDGET_TICKS } from "../../plan/clock-window-cycle-limit";
import type { TargetProductionRate } from "../../target-production-rate";
import { EntityTransferCountMap, outputPathOf } from "./swing-counts";

interface OutputMachine {
    id: string;
    order: number;
    rate: Fraction;
    /** The path's evenly split arm transfers per terminal hand, and their swing times. */
    arms: { id: string; hands: Fraction; ticks: number }[];
}

interface RecipeShare {
    machines: OutputMachine[];
    rate: Fraction;
}

/** Keep each recipe's part of the target and the legacy split for equal-rate machines. */
export function recipeSharesOf(config: Config, machines: readonly Machine[], registry: ReadableEntityRegistry, hand: number): RecipeShare[] {
    const by_recipe = new RecipeMap<Machine[]>();
    for (const machine of machines) {
        const recipe = machine.metadata.recipe.ref;
        const group = by_recipe.get(recipe) ?? [];
        group.push(machine);
        by_recipe.set(recipe, group);
    }
    if (![...by_recipe.values()].some(group => group.length > 1)) return [];
    const traits = traitsOf(config);
    const shares: RecipeShare[] = [];
    for (const group of by_recipe.values()) {
        if (group.length < 2) continue;
        const rated = group.map(machine => ({ machine, rate: mainProductRateOf(traits, machine.entity_id.id) }));
        if (rated.every(({ rate }) => rate.subtract(rated[0].rate).get_numerator === 0)) continue;
        const outputs = rated.map(({ machine, rate }) => {
            const path = outputPathOf(machine, registry);
            const takers = path.container === null ? path.feeders : path.takers;
            const arms = takers.map(arm => ({ id: arm.entity_id.id, hands: fraction(1, takers.length), ticks: arm.animation.total.ticks }));
            if (path.container !== null) {
                for (const arm of path.feeders) {
                    arms.push({ id: arm.entity_id.id, hands: fraction(hand, path.feeders.length * handSizeFor(arm, machine.output.item_name)),
                        ticks: arm.animation.total.ticks });
                }
            }
            return { id: machine.entity_id.id, order: machine.entity_id.number, rate, arms };
        }).sort((a, b) => a.order - b.order);
        shares.push({ machines: outputs, rate: outputs.reduce((sum, machine) => sum.add(machine.rate), fraction(0)) });
    }
    return shares;
}

/** A unit cycle for rates has continuous shares. Its normalized hands do not set a clock's period. */
export function rateSharesOf(groups: RecipeShare[], swings: Fraction): ReadonlyMap<string, Fraction> {
    return new Map(groups.flatMap(group => group.machines.map(machine =>
        [machine.id, swings.multiply(group.machines.length).multiply(machine.rate).divide(group.rate)] as const)));
}

interface HandLimit {
    machine: OutputMachine;
    cap: number;
    path: string;
    quantum: number;
}

const floor = (value: Fraction): number => Math.floor(value.get_numerator / value.get_denominator);
const lcm = (a: number, b: number): number => a / gcdNumberSigned(a, b) * b;

function limitOf(machine: OutputMachine, period: Fraction, hand: number): HandLimit {
    let cap = floor(machine.rate.multiply(period).divide(60 * hand));
    let path = `crafting at ${machine.rate.toDecimal()} items/s`;
    let quantum = 1;
    for (const arm of machine.arms) {
        quantum = lcm(quantum, arm.hands.get_denominator);
        const arm_cap = floor(fraction(floor(period.divide(arm.ticks))).divide(arm.hands));
        if (arm_cap < cap) {
            cap = arm_cap;
            path = `${arm.id} at ${arm.ticks} ticks/hand`;
        }
    }
    return { machine, cap, path, quantum };
}

/** Cap the floors of the ideal shares, then award each residual unit to the largest remaining deficit. */
function allocate(group: RecipeShare, limits: HandLimit[], demand: number, quantum: number): number[] | undefined {
    if (demand % quantum !== 0) return undefined;
    const units = demand / quantum;
    const entries = limits.map(({ machine, cap }) => {
        const ideal = machine.rate.multiply(units).divide(group.rate);
        const max = Math.floor(cap / quantum);
        const allocated = Math.min(floor(ideal), max);
        return { allocated, max, deficit: ideal.subtract(allocated) };
    });
    if (entries.reduce((sum, entry) => sum + entry.max, 0) < units) return undefined;
    let left = units - entries.reduce((sum, entry) => sum + entry.allocated, 0);
    while (left > 0) {
        const next = entries.reduce((best, entry) => entry.allocated < entry.max &&
            (best === undefined || entry.deficit.subtract(best.deficit).get_numerator > 0) ? entry : best,
        undefined as typeof entries[number] | undefined)!;
        next.allocated++;
        next.deficit = next.deficit.subtract(1);
        left--;
    }
    return entries.map(entry => entry.allocated * quantum);
}

/** A failed weighted allocation identifies the count that may be skipped by automatic planning. */
export class OutputShareAllocationError extends CodedError {
    constructor(message: string, reason: MakerReason, readonly terminal_swing_count: number) {
        super(message, reason);
    }
}

/** Native refusals keep the same message and maker reason as the TypeScript planner. */
export function outputShareRefusal(message: string): CodedError | undefined {
    const match = /^Output shares cannot fit ([\d.e+/-]+) hands in ([\d.e+-]+) ticks/.exec(message);
    if (match === null) return undefined;
    const reason = reasonOf("output_share_limit", {
        hands_required: match[1], window_cycle_ticks: Number(match[2]),
    });
    const planned = / Planned at (\d+) whole output swings\.$/.exec(message);
    return planned === null ? new CodedError(message, reason) : new OutputShareAllocationError(message, reason, Number(planned[1]));
}

function refusal(demand: Fraction, period: Fraction, limits: HandLimit[], why: string): CodedError {
    const demand_text = demand.get_denominator === 1 ? String(demand.get_numerator) : `${demand.get_numerator}/${demand.get_denominator}`;
    const details = limits.map(({ machine, cap, path, quantum }) =>
        `${machine.id}: ${cap} ${cap === 1 ? "hand" : "hands"} (${path}${quantum === 1 ? "" : `, in multiples of ${quantum} hands`})`);
    return outputShareRefusal(`Output shares cannot fit ${demand_text} hands in ${period.toDecimal()} ticks. ${details.join(", ")}. ${why}`)!;
}

function divisors(value: number): number[] {
    const small: number[] = [], large: number[] = [];
    for (let at = 1; at * at <= value; at++) {
        if (value % at !== 0) continue;
        small.push(at);
        if (at * at !== value) large.push(value / at);
    }
    return small.concat(large.reverse());
}

/** Check the equal ledger at its ordinary repeat, or at the explicit repeat when one is set. */
export function checkEqualOutputTransfers(
    config: Config, target: TargetProductionRate, groups: RecipeShare[], swings: Fraction, ticks: Fraction, hand: number,
    overrides: Partial<PlanningOverrides>, balance: Balance, transfers: EntityTransferCountMap,
): void {
    const exact = target.exact_setpoint;
    const cycles = overrides.lcm ?? EntityTransferCountMap.lcm(transfers, undefined, exact);
    const period = composedPeriod(ticks, cycles, exact);
    const hands = swings.multiply(cycles);
    const attempts = groups.map(group => ({
        demand: hands.multiply(group.machines.length),
        limits: group.machines.map(machine => limitOf(machine, period, hand)),
    }));
    const refused = (why: string) => refusal(attempts[0].demand, period, attempts[0].limits, why);
    if (!Number.isSafeInteger(cycles) || cycles <= 0 || periodAtLimit(period, SIMULATION_BUDGET_TICKS, !!exact)
        || counterOverLimitOf(period.toDecimal(), exact && ratioOf(period)) !== null) {
        throw refused("The equal repeat exceeds the period or counter limit.");
    }
    for (const { demand, limits } of attempts) {
        if (hands.get_denominator !== 1 || limits.some(limit => hands.get_numerator > limit.cap || hands.get_numerator % limit.quantum !== 0)) {
            throw refusal(demand, period, limits, `Equal shares need ${hands.toDecimal()} hands per machine on this repeat.`);
        }
    }
    for (const transfer of transfers.values()) {
        const { entity } = transfer;
        for (const { item_name, transfer_count } of transfer.item_transfers) {
            if (transfer_count.multiply(cycles).get_denominator !== 1) {
                throw refused(`Equal shares need whole transfers at ${entity.entity_id.id} for ${itemLabel(item_name)}.`);
            }
        }
        const cap = Entity.isInserter(entity) ? period.divide(entity.animation.total.ticks)
            : period.multiply(entity.production_rate.amount_per_tick).divide(transfer.stack_size);
        if (transfer.total_transfer_count.multiply(cycles).toDecimal() > floor(cap)) {
            throw refused(`Equal shares exceed the transfer capacity of ${entity.entity_id.id}.`);
        }
    }
    const traits = traitsOf(config);
    for (const [machine, items] of balance.made) {
        const capacity = mainProductRateOf(traits, machine).multiply(period).divide(60);
        if (items.multiply(cycles).subtract(capacity).get_numerator > 0) {
            throw refused(`Equal shares exceed the crafting capacity of ${machine}.`);
        }
    }
}

/** Try the ordinary repeat first. Where shares change its ingredients' LCM, try whole transfer batches and then longer repeats. */
export function allocateOutputTransfers(
    target: TargetProductionRate, groups: RecipeShare[], swings: Fraction, ticks: Fraction, hand: number,
    overrides: Partial<PlanningOverrides>, fractional_swings: boolean,
    balance: (shares?: ReadonlyMap<string, Fraction>) => EntityTransferCountMap,
): EntityTransferCountMap {
    const legacy = balance();
    if (groups.length === 0) return legacy;
    const exact = target.exact_setpoint;
    const forced = overrides.lcm;
    const first = forced ?? EntityTransferCountMap.lcm(legacy, undefined, exact);
    const batch_sizes = Number.isSafeInteger(first) && first > 0 ? divisors(first) : [1];
    let last: { demand: Fraction; period: Fraction; limits: HandLimit[] } | undefined;
    for (let cycles = first; Number.isSafeInteger(cycles) && cycles > 0; cycles += first) {
        const period = composedPeriod(ticks, cycles, exact);
        if (periodAtLimit(period, SIMULATION_BUDGET_TICKS, !!exact)) {
            // The ordinary repeat is already too long. Pass it on for the existing duration rejection.
            if (forced === undefined && !fractional_swings && cycles === first) return legacy;
            break;
        }
        if (counterOverLimitOf(period.toDecimal(), exact && ratioOf(period)) !== null) break;
        const attempts = groups.map(group => ({
            group,
            demand: swings.multiply(group.machines.length).multiply(cycles),
            limits: group.machines.map(machine => limitOf(machine, period, hand)),
        }));
        for (const batch of batch_sizes) {
            const shares = new Map<string, Fraction>();
            for (const { group, demand, limits } of attempts) {
                last = { demand, period, limits };
                const quantum = limits.reduce((step, limit) => lcm(step, limit.quantum), batch);
                const allocation = demand.get_denominator === 1 ? allocate(group, limits, demand.get_numerator, quantum) : undefined;
                if (allocation === undefined) break;
                limits.forEach(({ machine }, at) => shares.set(machine.id, fraction(allocation[at], cycles)));
            }
            if (shares.size !== attempts.reduce((sum, { limits }) => sum + limits.length, 0)) continue;
            const transfers = balance(shares);
            const computed = EntityTransferCountMap.lcm(transfers, undefined, exact);
            if (forced === undefined ? computed === cycles : cycles % computed === 0) return transfers;
        }
        if (forced !== undefined || attempts.some(({ group, demand }) => group.rate.multiply(period).divide(60 * hand).subtract(demand).get_numerator < 0)) break;
    }
    const period = composedPeriod(ticks, first, exact);
    const group = groups[0];
    const attempted = last ?? { demand: swings.multiply(group.machines.length).multiply(first), period,
        limits: group.machines.map(machine => limitOf(machine, period, hand)) };
    const whole_count = fractional_swings ? "" : ` Planned at ${swings.get_numerator} whole output swings.`;
    throw refusal(attempted.demand, attempted.period, attempted.limits, forced === undefined
        ? `No balanced whole-hand repeat fits below the ${SIMULATION_BUDGET_TICKS}-tick period and counter limit.${whole_count}`
        : `The forced repeat of ${forced} cycles must also fit the balanced transfers and the ${SIMULATION_BUDGET_TICKS}-tick limit.`);
}
