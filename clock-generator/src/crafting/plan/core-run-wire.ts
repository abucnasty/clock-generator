import { z } from "zod";
import { isItemRef, type ItemRef } from "../../data/item-ref";
import type { FluidBalance } from "../../config/fluid-topology";

// The corpus codec has already restored special numeric values at this boundary.
export const WireNumber = z.custom<number>(value => typeof value === "number");
const Numbers = z.array(WireNumber);
const Pair = z.tuple([WireNumber, WireNumber]);
export const WireItem = z.custom<ItemRef>(isItemRef);
const Ids = z.array(z.string());
const Count = WireNumber.optional();

export const WireTransitions = z.object({
    total_duration_ticks: WireNumber,
    reasons: z.array(z.object({ template: z.string(), args: z.array(z.union([z.string(), WireNumber, WireItem])) })),
    entities: z.array(z.object({
        entity_id: z.string(), entity_type: z.enum(["inserter", "machine", "drill"]),
        initial_status: z.string(), initial_factorio_state: z.string(),
        tick: Numbers, from: Numbers, to: Numbers, reason: Numbers, state_tick: Numbers, state: Numbers,
    })),
});

const WireShortfall = z.object({
    belt_id: WireNumber, item: WireItem, item_label: z.string(), expected_per_second: WireNumber,
    delivered_per_second: WireNumber, inserter_ids: Numbers,
});
const WireLoss = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("none") }),
    z.object({ kind: z.enum(["supply", "output"]), item: WireItem }),
    z.object({ kind: z.literal("excess"), at: z.array(z.object({ machine_id: z.string(), item: WireItem, count: WireNumber })) }),
]);
const WirePartCopy = z.object({
    outputs: Ids, expected_per_bin: WireNumber,
    shares: z.array(z.object({ branch: z.string(), sink: z.string(), product: z.string(), arms: Ids, share: WireNumber, per_bin: WireNumber })),
    absent_branches: Ids.optional(),
});
const WireCopyAfterLoss = z.object({
    copy: WireNumber, recovers: z.boolean(), ends_in: Numbers,
    ends_in_on_the_clock: Numbers.optional(), recovered_after_bins: Count, part: WirePartCopy.optional(),
});
const WireCopyNotJudged = z.object({
    copy: WireNumber, reason: z.enum(["membership_unknown", "missing_group", "no_scorable_output", "indeterminate_share"]),
});
const WireRepeatCertificate = z.object({
    first_bin: z.number(), closing_bin: z.number(), repeat_ticks: z.number(), observed_repeats: z.number(),
    epsilon: z.number(), margin: z.number().nullable(), drift_per_repeat: z.number(), safe_repeats: z.number().nullable(),
    margin_below: z.number().nullable(), margin_above: z.number().nullable(), ulp_per_repeat: z.number(),
    safe_ticks: z.number().nullable(), safe_ticks_two_sided: z.number().nullable(), safe_ticks_strict: z.number().nullable(),
});
const WireRepeatProof = z.discriminatedUnion("status", [
    z.object({ status: z.literal("proved"), evidence: WireRepeatCertificate }),
    z.object({ status: z.literal("sampled"), window_cycles: z.number(), reason: z.literal("exact_key_failed").optional() }),
]);

const WireForkReason = z.enum(["cap", "fork_failed"]);
const WirePricedRecovery = z.discriminatedUnion("status", [
    z.object({ status: z.literal("sampled"), bins: z.number(), ticks_added: z.number(), reason: WireForkReason }),
    z.object({ status: z.literal("proved"), bins: z.number(), ticks_added: z.number(), evidence: WireRepeatCertificate,
        judgment: z.object({ recovers: z.boolean(), proven: z.boolean(), ends_in: Numbers, ends_in_on_the_clock: Numbers.optional() }),
        copies: z.array(WireCopyAfterLoss).nullable() }),
]);

const WireLossTrial = z.object({
    plan_index: WireNumber, cut_at: WireNumber, restore_at: WireNumber, until_stopped: z.boolean(),
    loss_ticks: WireNumber, ended_at_limit: z.literal(true).optional(), output_during_loss: WireNumber,
    stopped_after_ticks: WireNumber.nullable(), output_per_bin: Numbers, recovers: z.boolean(),
    recovered_after_bins: WireNumber.nullable(), proven: z.boolean(), ends_in: Numbers,
    ends_in_on_the_clock: Numbers.optional(), ran_on_bins: Count, backlog_per_bin: Numbers.optional(),
    repeat_proof: WireRepeatProof.optional(),
    priced_repeat: WirePricedRecovery.optional(),
    copies: z.array(WireCopyAfterLoss).optional(), copies_not_judged: Numbers.optional(),
    copies_not_judged_reasons: z.array(WireCopyNotJudged).optional(), export_shortfalls: z.array(WireShortfall).optional(),
});
export const WireLossOutcome = z.object({
    loss: WireLoss, bin_ticks: WireNumber, window_cycles_per_bin: WireNumber, expected_per_bin: WireNumber,
    no_proof_stride: z.literal(true).optional(),
    trials: z.array(WireLossTrial), planned_trials: WireNumber,
    every_trial: z.object({ run: WireNumber, recovered: WireNumber }).optional(),
    recovers: z.boolean(), recovered_after_bins: WireNumber.nullable(), stopped_after_ticks: WireNumber.nullable(), ticks: WireNumber,
});

const FluidPeriod = z.object({
    pools: z.array(z.object({
        id: z.string(), capacity: WireNumber, opening: WireNumber, closing: WireNumber, made: WireNumber, used: WireNumber,
        imported: WireNumber, exported: WireNumber, draw: WireNumber, starvation: WireNumber.nullable(), output_blockage: WireNumber.nullable(),
    })),
    machines: z.array(z.object({
        id: z.string(), starts: WireNumber, completions: WireNumber, ordinary_paid: WireNumber, bonus_paid: WireNumber,
    })),
    met_quotas: z.boolean(),
});
const FluidBalanceOf: z.ZodType<FluidBalance> = z.lazy(() => z.object({
    period_ticks: WireNumber, verdict: z.enum(["Steady", "FiniteBuffering", "Constrained", "MachineStateChanged"]),
    first: FluidPeriod, second: FluidPeriod,
    observation: z.array(z.object({
        id: z.string(), starts: WireNumber, completions: WireNumber, bonus_paid: WireNumber, craft_phase: Pair, bonus_phase: Pair,
        opening_items: z.array(z.tuple([WireItem, WireNumber])), closing_items: z.array(z.tuple([WireItem, WireNumber])),
    })).optional(),
    exhausted_buffer: FluidBalanceOf.optional(), draining_buffer: FluidBalanceOf.optional(),
    settling: z.object({ first_repeat_tick: WireNumber, startup_denied_pickups: WireNumber, repeat_denied_pickups: WireNumber }).optional(),
}));

export const WireStability = z.object({
    holds: z.boolean(), actual_output_items: WireNumber, expected_output_items: WireNumber, used_lcm: WireNumber,
    repeat_window_cycles: Count, repeat_output_items: Count, fluid_balance: FluidBalanceOf.optional(),
    full_output_chests: z.array(z.object({ chest: z.string(), item: WireItem, held: WireNumber, inserters: Ids })).optional(),
    export_shortfalls: z.array(WireShortfall).optional(),
});
const WireStateRepeat = z.object({
    bin_ticks: WireNumber, window_cycles_per_bin: WireNumber, from_bin: WireNumber, cycle_bins: WireNumber,
    certification: WireRepeatCertificate.optional(),
});
export const WirePricedSpan = z.discriminatedUnion("status", [
    z.object({ status: z.literal("sampled"), ticks_added: z.number(), reason: WireForkReason }),
    z.object({ status: z.literal("proved"), ticks_added: z.number(), repeat: WireStateRepeat, stock: z.unknown() }),
]);

export const WireRunFields = z.object({
    stability_check: WireStability,
    state_repeat: WireStateRepeat.optional(),
    repeat_proof: WireRepeatProof.optional(),
    disturbance_trial: WireLossOutcome.optional(), ticks_simulated: WireNumber, "recorded_duration.ticks": WireNumber,
    clock_tick_at_start: WireNumber, every_clock_runs_through: z.boolean(), total_expected_output: WireNumber,
    used_terminal_swing_count: WireNumber, pickups_from_the_take: WireNumber,
    inserter_clocks: z.record(z.string(), z.object({
        kind: z.enum(["fuel", "by-product"]), modulus: WireNumber, own_clock: z.boolean(),
        window: z.object({ start: WireNumber, end: WireNumber }),
    })).optional(),
    output_dropped_at_first_tick: Count,
});

const CyclePlan = z.object({
    total_duration_ticks: Pair, fluid_per_cycle: Pair.optional(), fractional_swings_enabled: z.boolean(),
    terminal_swing_count_overridden: z.boolean(), output_machines: Ids, output_inserters: Ids, all_output_inserters: Ids,
    window_cycle_ticks: WireNumber,
});
export const WireCyclePlan = z.union([CyclePlan.extend({
    swing_distribution: z.array(z.tuple([z.string(), Numbers])), cycle_multiplier: WireNumber,
}), CyclePlan.extend({ swing_distribution: z.undefined(), cycle_multiplier: Count })]);
export const WirePlanMarks = z.object({
    fractional_start: Pair.optional(), planned_terminal_swing_count: Count,
    output_swing_pruning: z.object({ wait: WireNumber, skipped: Numbers }).optional(),
    planned_with_fractional_swings: z.boolean(), has_output_shares: z.boolean().optional(),
    transfer_counts: z.array(z.tuple([z.string(), Pair, z.union([Pair, z.undefined()])])),
});
const WireTransferCount = z.object({
    entity_id: z.string(), entity_type: z.enum(["inserter", "drill"]), entity_number: WireNumber, stack_size: WireNumber,
    item_transfers: z.array(z.object({ item_name: WireItem, numerator: WireNumber, denominator: WireNumber })),
});
export const WireTransferPlan = z.object({
    recipe_lcm: WireNumber, computed_lcm: WireNumber,
    serializable_transfer_plan: z.object({ entities: z.array(WireTransferCount), computed_lcm: WireNumber }),
    crafting_shares: z.array(z.tuple([z.string(), WireNumber])),
    late_output_hands: Ids,
    late_output_hands_check: z.object({
        repeat_window_cycles: z.union([WireNumber, z.undefined()]),
        output_items: z.union([WireNumber, z.undefined()]),
        expected_items: z.union([WireNumber, z.undefined()]),
        holds: z.boolean(),
    }).optional(),
});

export const WireFuel = z.array(z.object({
    machine_id: z.string(), machine_number: WireNumber, ticks_per_sample: WireNumber,
    min: Numbers, max: Numbers, start_level: WireNumber, end_level: WireNumber, min_level: WireNumber, max_level: WireNumber,
    inserted: WireNumber, burned: WireNumber, empty_ticks: WireNumber,
    first_empty_tick: WireNumber.nullable(), limit_lasts_ticks: WireNumber.nullable(),
}));
