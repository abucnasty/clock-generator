import { z } from "zod";
import { isItemRef, type ItemRef } from "../../data/item-ref";
import type { FluidBalance } from "../../config/fluid-topology";

// The corpus codec has already restored special numeric values at this boundary.
export const wire_number = z.custom<number>(value => typeof value === "number");
const numbers = z.array(wire_number);
const pair = z.tuple([wire_number, wire_number]);
export const wire_item = z.custom<ItemRef>(isItemRef);
const ids = z.array(z.string());
const count = wire_number.optional();

export const wire_transitions = z.object({
    total_duration_ticks: wire_number,
    reasons: z.array(z.object({ template: z.string(), args: z.array(z.union([z.string(), wire_number, wire_item])) })),
    entities: z.array(z.object({
        entity_id: z.string(), entity_type: z.enum(["inserter", "machine", "drill"]),
        initial_status: z.string(), initial_factorio_state: z.string(),
        tick: numbers, from: numbers, to: numbers, reason: numbers, state_tick: numbers, state: numbers,
    })),
});

type WireTransitions = z.infer<typeof wire_transitions>;

/** The final history of a run: each entity's rows, `finalHistoryOf` says what the two lengths of a row mean */
export const wire_final_history = z.array(z.tuple([z.string(), z.array(z.union([
    z.tuple([wire_item, z.number(), z.number(), z.number()]),
    z.tuple([wire_item, z.number(), z.number(), z.number(), z.number().nullable()]),
]))]));

type WireFinalHistory = z.infer<typeof wire_final_history>;

/** What `transitionsRead` and `finalHistoryRead` look at: a value whose members are not known yet */
type Unread = Readonly<Record<string, unknown>> | null | undefined;

const isText = (value: unknown): value is string => typeof value === "string";

function isEvery(value: unknown, holds: (entry: unknown) => boolean): boolean {
    if (!Array.isArray(value)) return false;
    for (let index = 0; index < value.length; index++) if (!holds(value[index])) return false;
    return true;
}

/** A loop of its own: a history has millions of numbers, and a call for each costs more than the check */
function isNumbers(value: unknown): boolean {
    if (!Array.isArray(value)) return false;
    for (let index = 0; index < value.length; index++) if (typeof value[index] !== "number") return false;
    return true;
}

function isTransitions(value: unknown): value is WireTransitions {
    const read = value as Unread;
    return typeof read?.total_duration_ticks === "number"
        && isEvery(read.reasons, entry => {
            const reason = entry as Unread;
            return isText(reason?.template) && isEvery(reason.args, arg => typeof arg === "string" || typeof arg === "number" || isItemRef(arg));
        })
        && isEvery(read.entities, entry => {
            const row = entry as Unread;
            return isText(row?.entity_id) && (row.entity_type === "inserter" || row.entity_type === "machine" || row.entity_type === "drill")
                && isText(row.initial_status) && isText(row.initial_factorio_state)
                && isNumbers(row.tick) && isNumbers(row.from) && isNumbers(row.to)
                && isNumbers(row.reason) && isNumbers(row.state_tick) && isNumbers(row.state);
        });
}

function isTransferRow(row: unknown): boolean {
    return Array.isArray(row) && (row.length === 4 || row.length === 5 && (row[4] === null || Number.isFinite(row[4])))
        && Number.isFinite(row[1]) && Number.isFinite(row[2]) && Number.isFinite(row[3]) && isItemRef(row[0]);
}

function isFinalHistory(value: unknown): value is WireFinalHistory {
    return isEvery(value, entry => Array.isArray(entry) && entry.length === 2 && isText(entry[0]) && isEvery(entry[1], isTransferRow));
}

/**
 * The state changes of an answer, checked. The rows are many and a schema of every row costs more than reading them, so they
 * are checked by hand. What that does not accept goes to the schema, which gives the refusal its message.
 */
export function transitionsRead(value: unknown): WireTransitions {
    return isTransitions(value) ? value : wire_transitions.parse(value);
}

/** The final history of an answer, checked as `transitionsRead` checks the state changes */
export function finalHistoryRead(value: unknown): WireFinalHistory {
    return isFinalHistory(value) ? value : wire_final_history.parse(value);
}

const wire_shortfall = z.object({
    belt_id: wire_number, belt_ids: numbers.optional(), item: wire_item, item_label: z.string(), expected_per_second: wire_number,
    delivered_per_second: wire_number, inserter_ids: numbers, taker_ids: numbers.optional(),
});
const wire_loss = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("none") }),
    z.object({ kind: z.enum(["supply", "output"]), item: wire_item }),
    z.object({ kind: z.literal("excess"), at: z.array(z.object({ machine_id: z.string(), item: wire_item, count: wire_number })) }),
]);
const wire_part_copy = z.object({
    outputs: ids, expected_per_bin: wire_number,
    shares: z.array(z.object({ branch: z.string(), sink: z.string(), product: z.string(), arms: ids, share: wire_number, per_bin: wire_number })),
    absent_branches: ids.optional(),
});
const wire_copy_after_loss = z.object({
    copy: wire_number, recovers: z.boolean(), ends_in: numbers,
    ends_in_on_the_clock: numbers.optional(), recovered_after_bins: count, part: wire_part_copy.optional(),
});
const wire_copy_not_judged = z.object({
    copy: wire_number, reason: z.enum(["membership_unknown", "missing_group", "no_scorable_output", "indeterminate_share"]),
});
const wire_repeat_certificate = z.object({
    first_bin: z.number(), closing_bin: z.number(), repeat_ticks: z.number(), observed_repeats: z.number(),
    epsilon: z.number(), margin: z.number().nullable(), drift_per_repeat: z.number(), safe_repeats: z.number().nullable(),
    margin_below: z.number().nullable(), margin_above: z.number().nullable(), ulp_per_repeat: z.number(),
    safe_ticks: z.number().nullable(), safe_ticks_two_sided: z.number().nullable(), safe_ticks_strict: z.number().nullable(),
});
const wire_repeat_proof = z.discriminatedUnion("status", [
    z.object({ status: z.literal("proved"), evidence: wire_repeat_certificate }),
    z.object({ status: z.literal("sampled"), window_cycles: z.number(), reason: z.literal("exact_key_failed").optional() }),
]);

const wire_fork_reason = z.enum(["cap", "fork_failed"]);
const wire_priced_recovery = z.discriminatedUnion("status", [
    z.object({ status: z.literal("sampled"), bins: z.number(), ticks_added: z.number(), reason: wire_fork_reason }),
    z.object({ status: z.literal("proved"), bins: z.number(), ticks_added: z.number(), evidence: wire_repeat_certificate,
        judgment: z.object({ recovers: z.boolean(), proven: z.boolean(), ends_in: numbers, ends_in_on_the_clock: numbers.optional() }),
        copies: z.array(wire_copy_after_loss).nullable() }),
]);

const wire_loss_trial = z.object({
    plan_index: wire_number, cut_at: wire_number, restore_at: wire_number, until_stopped: z.boolean(),
    loss_ticks: wire_number, ended_at_limit: z.literal(true).optional(), output_during_loss: wire_number,
    stopped_after_ticks: wire_number.nullable(), output_per_bin: numbers, recovers: z.boolean(),
    recovered_after_bins: wire_number.nullable(), proven: z.boolean(), ends_in: numbers,
    ends_in_on_the_clock: numbers.optional(), ran_on_bins: count, backlog_per_bin: numbers.optional(),
    repeat_proof: wire_repeat_proof.optional(),
    priced_repeat: wire_priced_recovery.optional(),
    copies: z.array(wire_copy_after_loss).optional(), copies_not_judged: numbers.optional(),
    copies_not_judged_reasons: z.array(wire_copy_not_judged).optional(), export_shortfalls: z.array(wire_shortfall).optional(),
});
export const wire_loss_outcome = z.object({
    loss: wire_loss, bin_ticks: wire_number, window_cycles_per_bin: wire_number, expected_per_bin: wire_number,
    no_proof_stride: z.literal(true).optional(),
    trials: z.array(wire_loss_trial), planned_trials: wire_number,
    every_trial: z.object({ run: wire_number, recovered: wire_number }).optional(),
    recovers: z.boolean(), recovered_after_bins: wire_number.nullable(), stopped_after_ticks: wire_number.nullable(), ticks: wire_number,
});

const fluid_period = z.object({
    pools: z.array(z.object({
        id: z.string(), capacity: wire_number, opening: wire_number, closing: wire_number, made: wire_number, used: wire_number,
        imported: wire_number, exported: wire_number, draw: wire_number, starvation: wire_number.nullable(), output_blockage: wire_number.nullable(),
    })),
    machines: z.array(z.object({
        id: z.string(), starts: wire_number, completions: wire_number, ordinary_paid: wire_number, bonus_paid: wire_number,
    })),
    met_quotas: z.boolean(),
});
const fluid_balance_of: z.ZodType<FluidBalance> = z.lazy(() => z.object({
    period_ticks: wire_number, verdict: z.enum(["Steady", "FiniteBuffering", "Constrained", "MachineStateChanged"]),
    first: fluid_period, second: fluid_period,
    observation: z.array(z.object({
        id: z.string(), starts: wire_number, completions: wire_number, bonus_paid: wire_number, craft_phase: pair, bonus_phase: pair,
        opening_items: z.array(z.tuple([wire_item, wire_number])), closing_items: z.array(z.tuple([wire_item, wire_number])),
    })).optional(),
    exhausted_buffer: fluid_balance_of.optional(), draining_buffer: fluid_balance_of.optional(),
    settling: z.object({ first_repeat_tick: wire_number, startup_denied_pickups: wire_number, repeat_denied_pickups: wire_number }).optional(),
}));

export const wire_stability = z.object({
    holds: z.boolean(), actual_output_items: wire_number, expected_output_items: wire_number, used_lcm: wire_number,
    repeat_window_cycles: count, repeat_output_items: count, fluid_balance: fluid_balance_of.optional(),
    full_output_chests: z.array(z.object({ chest: z.string(), item: wire_item, held: wire_number, inserters: ids })).optional(),
    export_shortfalls: z.array(wire_shortfall).optional(),
});
const wire_state_repeat = z.object({
    bin_ticks: wire_number, window_cycles_per_bin: wire_number, from_bin: wire_number, cycle_bins: wire_number,
    certification: wire_repeat_certificate.optional(),
});
export const wire_priced_span = z.discriminatedUnion("status", [
    z.object({ status: z.literal("sampled"), ticks_added: z.number(), reason: wire_fork_reason }),
    z.object({ status: z.literal("proved"), ticks_added: z.number(), repeat: wire_state_repeat, stock: z.unknown() }),
]);

export const wire_run_fields = z.object({
    stability_check: wire_stability,
    state_repeat: wire_state_repeat.optional(),
    repeat_proof: wire_repeat_proof.optional(),
    disturbance_trial: wire_loss_outcome.optional(), ticks_simulated: wire_number, "recorded_duration.ticks": wire_number,
    clock_tick_at_start: wire_number, every_clock_runs_through: z.boolean(), total_expected_output: wire_number,
    used_terminal_swing_count: wire_number, pickups_from_the_take: wire_number,
    inserter_clocks: z.record(z.string(), z.object({
        kind: z.enum(["fuel", "by-product", "off"]), modulus: wire_number, own_clock: z.boolean(),
        window: z.object({ start: wire_number, end: wire_number }),
        windows: z.array(z.object({ start: wire_number, end: wire_number })).optional(),
    })).optional(),
    output_dropped_at_first_tick: count,
});

const cycle_plan = z.object({
    total_duration_ticks: pair, fluid_per_cycle: pair.optional(), fractional_swings_enabled: z.boolean(),
    terminal_swing_count_overridden: z.boolean(), output_machines: ids, output_inserters: ids, all_output_inserters: ids,
    window_cycle_ticks: wire_number,
});
export const wire_cycle_plan = z.union([cycle_plan.extend({
    swing_distribution: z.array(z.tuple([z.string(), numbers])), cycle_multiplier: wire_number,
}), cycle_plan.extend({ swing_distribution: z.undefined(), cycle_multiplier: count })]);
export const wire_plan_marks = z.object({
    fractional_start: pair.optional(), planned_terminal_swing_count: count,
    output_swing_pruning: z.object({ wait: wire_number, skipped: numbers }).optional(),
    planned_with_fractional_swings: z.boolean(), has_output_shares: z.boolean().optional(),
    unused_machines: z.array(z.object({ machine: z.string(), off: ids, kept: ids })).optional(),
    transfer_counts: z.array(z.tuple([z.string(), pair, z.union([pair, z.undefined()])])),
});
const wire_transfer_count = z.object({
    entity_id: z.string(), entity_type: z.enum(["inserter", "drill"]), entity_number: wire_number, items_per_count: wire_number,
    item_transfers: z.array(z.object({ item_name: wire_item, numerator: wire_number, denominator: wire_number })),
});
export const wire_transfer_plan = z.object({
    recipe_lcm: wire_number, computed_lcm: wire_number,
    serializable_transfer_plan: z.object({ entities: z.array(wire_transfer_count), computed_lcm: wire_number }),
    crafting_shares: z.array(z.tuple([z.string(), wire_number])),
    late_output_hands: ids,
    late_output_hands_check: z.object({
        repeat_window_cycles: z.union([wire_number, z.undefined()]),
        output_items: z.union([wire_number, z.undefined()]),
        expected_items: z.union([wire_number, z.undefined()]),
        holds: z.boolean(),
    }).optional(),
});

export const wire_fuel = z.array(z.object({
    machine_id: z.string(), machine_number: wire_number, ticks_per_sample: wire_number,
    min: numbers, max: numbers, start_level: wire_number, end_level: wire_number, min_level: wire_number, max_level: wire_number,
    inserted: wire_number, burned: wire_number, empty_ticks: wire_number,
    first_empty_tick: wire_number.nullable(), limit_lasts_ticks: wire_number.nullable(),
}));
