import { compareBy } from "../../../common/compare-by";
import {
    compareRational,
    decimalToRational,
    fromRationalTuple,
    makeRational,
    mulRational,
    rationalToNumber,
    subRational,
    sumRationals,
    toRationalTuple,
    type ExactRationalTuple,
    type Rational,
} from "../../../common/exact-rational";
import type { ClockRanking } from "../verification/eligibility";
import {
    compareListed,
    compareListedGroup,
    PRISM_RANKING_MODEL,
    RANKING_MODEL,
    type Decision,
    type GroupKeys,
    type Preference,
    type PreferenceModel,
    type PrismRankingModelId,
    type RankingModelId,
    type RankingModelIdentity,
    type RankReason,
    type SemanticVersion,
} from "./ordinary";
import {
    distanceFromSetpointKey,
    holdsOutputKey,
    openOrdinaryModel,
    tierKey,
    windowsFirstKey,
} from "../rank";

const TICKS_PER_MINUTE = 3600;
const TICKS_PER_MINUTE_RATIONAL = makeRational(1n, BigInt(TICKS_PER_MINUTE));
const ONE_RATIONAL = makeRational(1n, 1n);
const UNPRICED_EPSILON = 1e-6;

export type PrismPartId =
    | "input_wake_ups"
    | "output_wake_ups_assembling_machine"
    | "output_wake_ups_foundry"
    | "output_wake_ups_electromagnetic_plant"
    | "output_wake_ups_other_machine"
    | "extra_pickups"
    | "switches"
    | "switch_ons_at_rest"
    | "wired_inserters"
    | "deciders"
    | "counters";

export type PrismDisputedPartId =
    | "output_wake_ups_other_machine"
    | "extra_pickups"
    | "wired_inserters"
    | "deciders"
    | "counters";

export type PrismUnpricedItemId =
    | "container_wake_ups"
    | "belt_wake_ups"
    | "belt_pickups"
    | "belt_wait_ticks"
    | "part_hand_wait_ticks"
    | "clocked_drills"
    | "drill_openings";

export type PrismCountUnit = "per_minute" | "count";

export interface PrismPriceRule {
    readonly id: PrismPartId;
    readonly label: string;
    readonly unit: PrismCountUnit;
    readonly price_ns: number;
    readonly alternative_price_ns: number | null;
    readonly borrowed: boolean;
}

export interface PrismUnpricedRule {
    readonly id: PrismUnpricedItemId;
    readonly label: string;
    readonly unit: PrismCountUnit;
}

/** Frozen price table for Prism, in ns per tick for one copy with its exported clock. */
export const PRISM_1_0_PRICES: readonly PrismPriceRule[] = Object.freeze([
    Object.freeze({ id: "input_wake_ups", label: "Input wakeup (machine)", unit: "per_minute", price_ns: 85, alternative_price_ns: null, borrowed: false }),
    Object.freeze({ id: "output_wake_ups_assembling_machine", label: "Output wakeup (assembling machine)", unit: "per_minute", price_ns: 308, alternative_price_ns: null, borrowed: false }),
    Object.freeze({ id: "output_wake_ups_foundry", label: "Output wakeup (foundry)", unit: "per_minute", price_ns: 296, alternative_price_ns: null, borrowed: false }),
    Object.freeze({ id: "output_wake_ups_electromagnetic_plant", label: "Output wakeup (electromagnetic plant)", unit: "per_minute", price_ns: 241, alternative_price_ns: null, borrowed: false }),
    Object.freeze({ id: "output_wake_ups_other_machine", label: "Output wakeup (other machine)", unit: "per_minute", price_ns: 308, alternative_price_ns: 140, borrowed: true }),
    Object.freeze({ id: "extra_pickups", label: "Extra pickup at a machine or chest", unit: "per_minute", price_ns: 68, alternative_price_ns: 155, borrowed: false }),
    Object.freeze({ id: "switches", label: "Inserter switch (on or off)", unit: "per_minute", price_ns: 19.7, alternative_price_ns: null, borrowed: false }),
    Object.freeze({ id: "switch_ons_at_rest", label: "Switch-on at rest (on top)", unit: "per_minute", price_ns: 108.4, alternative_price_ns: null, borrowed: false }),
    Object.freeze({ id: "wired_inserters", label: "Wired inserter", unit: "count", price_ns: 3.2, alternative_price_ns: 5.9, borrowed: false }),
    Object.freeze({ id: "deciders", label: "Decider or other combinator", unit: "count", price_ns: 8.4, alternative_price_ns: 31, borrowed: false }),
    Object.freeze({ id: "counters", label: "Counter of the clock", unit: "count", price_ns: 10.8, alternative_price_ns: 31, borrowed: false }),
]);

/** Approved unpriced cost items for Prism 1.0, never added to the ns/tick sum. */
export const PRISM_1_0_UNPRICED_ITEMS: readonly PrismUnpricedRule[] = Object.freeze([
    Object.freeze({ id: "container_wake_ups", label: "Wakeups at a container", unit: "per_minute" }),
    Object.freeze({ id: "belt_wake_ups", label: "Wakeups at a belt", unit: "per_minute" }),
    Object.freeze({ id: "belt_pickups", label: "Pickups from a belt", unit: "per_minute" }),
    Object.freeze({ id: "belt_wait_ticks", label: "Ticks waiting at a belt", unit: "per_minute" }),
    Object.freeze({ id: "part_hand_wait_ticks", label: "Ticks waiting at source with items in hand", unit: "per_minute" }),
    Object.freeze({ id: "clocked_drills", label: "Clocked mining drills", unit: "count" }),
    Object.freeze({ id: "drill_openings", label: "Clocked drill openings", unit: "per_minute" }),
]);

const DISPUTED_RULES: readonly (PrismPriceRule & { readonly id: PrismDisputedPartId; readonly alternative_price_ns: number })[] =
    Object.freeze(PRISM_1_0_PRICES.filter(
        (rule): rule is PrismPriceRule & { readonly id: PrismDisputedPartId; readonly alternative_price_ns: number } =>
            rule.alternative_price_ns !== null,
    ));

interface ExactPriceRule {
    readonly scaled_price: Rational;
    readonly scaled_alt_price: Rational | null;
    readonly scaled_alt_delta: Rational | null;
}

const EXACT_PRICE_BY_ID: Readonly<Record<PrismPartId, ExactPriceRule>> = Object.freeze(
    Object.fromEntries(PRISM_1_0_PRICES.map(rule => {
        const unit_scale = rule.unit === "per_minute" ? TICKS_PER_MINUTE_RATIONAL : ONE_RATIONAL;
        const base = decimalToRational(rule.price_ns);
        const alt = rule.alternative_price_ns === null ? null : decimalToRational(rule.alternative_price_ns);
        return [rule.id, Object.freeze({
            scaled_price: mulRational(base, unit_scale),
            scaled_alt_price: alt === null ? null : mulRational(alt, unit_scale),
            scaled_alt_delta: alt === null ? null : mulRational(subRational(alt, base), unit_scale),
        })];
    })) as Record<PrismPartId, ExactPriceRule>,
);

const ASSEMBLING_MACHINE_OUTPUT_PRICE_NS = 308;
const OTHER_MACHINE_OUTPUT_PRICE_NS = 308;
const OTHER_MACHINE_OUTPUT_ALT_PRICE_NS = 140;

export interface PrismBorrowedCount {
    readonly part: "output_wake_ups_assembling_machine" | "output_wake_ups_other_machine";
    readonly prototype: string;
    readonly count_per_minute: number;
}

export interface PrismClockCounts {
    readonly priced: Readonly<Record<PrismPartId, number>>;
    readonly unpriced: Readonly<Record<PrismUnpricedItemId, number>>;
    readonly borrowed: readonly PrismBorrowedCount[];
    readonly start_count: number;
    /** Optional exact reduced `[numerator, denominator]` priced counts preserved across clones and serialization. */
    readonly exact_priced?: Readonly<Partial<Record<PrismPartId, ExactRationalTuple>>>;
}

export interface PrismEstimatePart {
    readonly id: PrismPartId;
    readonly label: string;
    readonly unit: PrismCountUnit;
    readonly count: number;
    /** Exact reduced `[numerator, denominator]` count preserved across copies and serialization. */
    readonly exact_count?: ExactRationalTuple;
    readonly price_ns: number;
    readonly ns_per_tick: number;
    readonly alternative_price_ns: number | null;
    readonly alternative_ns_per_tick: number | null;
    readonly borrowed: boolean;
}

export interface PrismBorrowedEstimate {
    readonly part: "output_wake_ups_assembling_machine" | "output_wake_ups_other_machine";
    readonly prototype: string;
    readonly count_per_minute: number;
    readonly price_ns: number;
    readonly ns_per_tick: number;
    readonly alternative_price_ns: number | null;
    readonly alternative_ns_per_tick: number | null;
}

export interface PrismUnpricedItem {
    readonly id: PrismUnpricedItemId;
    readonly label: string;
    readonly unit: PrismCountUnit;
    readonly count: number;
}

export interface PrismClockEstimate {
    readonly model: PrismRankingModelId;
    readonly version: SemanticVersion;
    readonly ns_per_tick: number;
    readonly parts: readonly PrismEstimatePart[];
    readonly borrowed: readonly PrismBorrowedEstimate[];
    readonly unpriced: readonly PrismUnpricedItem[];
}

export interface FinishedListClock {
    readonly ranking: Readonly<ClockRanking>;
    readonly prism_estimate?: PrismClockEstimate | null;
    readonly preference?: number;
}

export type FinishedListReason = RankReason<Preference> | "estimate" | "preferredWait" | "listing";

export interface PrismPriceReversal {
    readonly rival_index: number;
    readonly lead_ns: number;
    readonly worst_case_lead_ns: number;
    readonly parts: readonly PrismDisputedPartId[];
    readonly alone_enough: readonly PrismDisputedPartId[];
}

export interface PrismUnpricedDifference {
    readonly id: PrismUnpricedItemId;
    readonly label: string;
    readonly unit: PrismCountUnit;
    readonly pick_count: number;
    readonly compared_count: number;
}

export interface PrismPickUncertainty {
    readonly pick_index: number;
    readonly has_estimate: boolean;
    readonly uncertain: boolean;
    readonly price_uncertain: boolean;
    readonly disputed_prices: readonly PrismDisputedPartId[];
    readonly turning_rivals: readonly PrismPriceReversal[];
    readonly unpriced_comparison_index: number | null;
    readonly unpriced_differences: readonly PrismUnpricedDifference[];
}

export interface RankedFinishedList {
    readonly model: RankingModelIdentity<RankingModelId>;
    readonly order: number[];
    readonly first_index: number | null;
    readonly reasons: readonly FinishedListReason[];
    readonly uncertainty: PrismPickUncertainty | null;
}

const compareKey = compareBy<number>(value => value);
const group_keys: GroupKeys = Object.freeze({ tierKey, windowsFirstKey, distanceFromSetpointKey, holdsOutputKey });

function isValidNonNegative(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function nsPerTickOf(count: number, price_ns: number, unit: PrismCountUnit): number {
    return count * price_ns / (unit === "per_minute" ? TICKS_PER_MINUTE : 1);
}

/** Estimate one copy's game time in ns per tick under Prism. Returns null when any required count is missing. */
export function estimatePrismClock(counts: PrismClockCounts | null | undefined): PrismClockEstimate | null {
    if (counts == null || !Number.isInteger(counts.start_count) || counts.start_count < 1) return null;
    for (const rule of PRISM_1_0_PRICES) {
        if (!isValidNonNegative(counts.priced[rule.id])) return null;
    }
    for (const rule of PRISM_1_0_UNPRICED_ITEMS) {
        if (!isValidNonNegative(counts.unpriced[rule.id])) return null;
    }
    const borrowed: PrismBorrowedEstimate[] = [];
    let borrowed_assembling_machine = false;
    for (const entry of counts.borrowed) {
        if (!isValidNonNegative(entry.count_per_minute)) return null;
        if (entry.count_per_minute === 0) continue;
        if (entry.part === "output_wake_ups_assembling_machine") {
            borrowed_assembling_machine = true;
            borrowed.push({
                part: entry.part,
                prototype: entry.prototype,
                count_per_minute: entry.count_per_minute,
                price_ns: ASSEMBLING_MACHINE_OUTPUT_PRICE_NS,
                ns_per_tick: nsPerTickOf(entry.count_per_minute, ASSEMBLING_MACHINE_OUTPUT_PRICE_NS, "per_minute"),
                alternative_price_ns: null,
                alternative_ns_per_tick: null,
            });
        } else {
            borrowed.push({
                part: entry.part,
                prototype: entry.prototype,
                count_per_minute: entry.count_per_minute,
                price_ns: OTHER_MACHINE_OUTPUT_PRICE_NS,
                ns_per_tick: nsPerTickOf(entry.count_per_minute, OTHER_MACHINE_OUTPUT_PRICE_NS, "per_minute"),
                alternative_price_ns: OTHER_MACHINE_OUTPUT_ALT_PRICE_NS,
                alternative_ns_per_tick: nsPerTickOf(entry.count_per_minute, OTHER_MACHINE_OUTPUT_ALT_PRICE_NS, "per_minute"),
            });
        }
    }
    const part_ns_rationals: Rational[] = [];
    const parts: PrismEstimatePart[] = [];
    for (const rule of PRISM_1_0_PRICES) {
        const count = counts.priced[rule.id];
        const exact_tuple = counts.exact_priced?.[rule.id];
        let count_r: Rational;
        if (exact_tuple !== undefined) {
            const parsed = fromRationalTuple(exact_tuple);
            if (parsed === null || parsed.num < 0n) return null;
            count_r = parsed;
        } else {
            count_r = decimalToRational(count);
        }
        const exact_rule = EXACT_PRICE_BY_ID[rule.id];
        const ns_r = mulRational(count_r, exact_rule.scaled_price);
        part_ns_rationals.push(ns_r);
        const ns_per_tick = rationalToNumber(ns_r);
        const alternative_ns_per_tick = exact_rule.scaled_alt_price === null
            ? null : rationalToNumber(mulRational(count_r, exact_rule.scaled_alt_price));
        parts.push({
            id: rule.id,
            label: rule.label,
            unit: rule.unit,
            count,
            exact_count: toRationalTuple(count_r),
            price_ns: rule.price_ns,
            ns_per_tick,
            alternative_price_ns: rule.alternative_price_ns,
            alternative_ns_per_tick,
            borrowed: rule.borrowed || (rule.id === "output_wake_ups_assembling_machine" && borrowed_assembling_machine),
        });
    }
    const total_r = sumRationals(part_ns_rationals);
    const total_ns = rationalToNumber(total_r);
    const unpriced: PrismUnpricedItem[] = PRISM_1_0_UNPRICED_ITEMS.map(rule => ({
        id: rule.id,
        label: rule.label,
        unit: rule.unit,
        count: counts.unpriced[rule.id],
    }));
    return {
        model: PRISM_RANKING_MODEL.short_name,
        version: PRISM_RANKING_MODEL.version,
        ns_per_tick: total_ns,
        parts,
        borrowed,
        unpriced,
    };
}

interface FinishedRow {
    readonly index: number;
    readonly ranking: Readonly<ClockRanking>;
    readonly preference: number;
    readonly prism_estimate: PrismClockEstimate | null;
}

function exactCountOfPart(part: PrismEstimatePart): Rational {
    return fromRationalTuple(part.exact_count) ?? decimalToRational(part.count);
}

function exactTotalOf(estimate: PrismClockEstimate): Rational {
    if (estimate.parts.length === 0) return decimalToRational(estimate.ns_per_tick);
    return sumRationals(estimate.parts.map(part => mulRational(exactCountOfPart(part), EXACT_PRICE_BY_ID[part.id].scaled_price)));
}

function exactPartCountOf(estimate: PrismClockEstimate, part_id: PrismPartId): Rational {
    const part = estimate.parts.find(entry => entry.id === part_id);
    return part === undefined ? decimalToRational(0) : exactCountOfPart(part);
}

function comparePrismRows(ordinary: PreferenceModel<Preference>, a: FinishedRow, b: FinishedRow): Decision<FinishedListReason> {
    const group = compareListedGroup(group_keys, a, b);
    if (group.order !== 0) return group as Decision<FinishedListReason>;
    if (a.prism_estimate !== null || b.prism_estimate !== null) {
        if (a.prism_estimate === null) return { order: 1, reason: "estimate" };
        if (b.prism_estimate === null) return { order: -1, reason: "estimate" };
        const cost = compareRational(exactTotalOf(a.prism_estimate), exactTotalOf(b.prism_estimate));
        if (cost !== 0) return { order: cost, reason: "estimate" };
    }
    const tie = ordinary.compare(a.ranking, b.ranking);
    if (tie.order !== 0) return tie;
    if (a.index === b.index) return { order: 0, reason: "tie" };
    return { order: compareKey(a.index, b.index), reason: "listing" };
}

function unpricedCountOf(estimate: PrismClockEstimate, item_id: PrismUnpricedItemId): number {
    return estimate.unpriced.find(item => item.id === item_id)?.count ?? 0;
}

function reversalAgainstRival(
    ordinary: PreferenceModel<Preference>,
    pick: FinishedRow & { readonly prism_estimate: PrismClockEstimate },
    rival: FinishedRow & { readonly prism_estimate: PrismClockEstimate },
): PrismPriceReversal | null {
    const lead_r = subRational(exactTotalOf(rival.prism_estimate), exactTotalOf(pick.prism_estimate));
    const shifts: { readonly id: PrismDisputedPartId; readonly shift_r: Rational }[] = [];
    for (const rule of DISPUTED_RULES) {
        const diff_r = subRational(
            exactPartCountOf(pick.prism_estimate, rule.id),
            exactPartCountOf(rival.prism_estimate, rule.id),
        );
        const shift_r = mulRational(diff_r, EXACT_PRICE_BY_ID[rule.id].scaled_alt_delta!);
        if (shift_r.num > 0n) {
            shifts.push({ id: rule.id, shift_r });
        }
    }
    const total_shift_r = sumRationals(shifts.map(entry => entry.shift_r));
    const tie_order = ordinary.compare(rival.ranking, pick.ranking).order;
    const rival_wins_tie = tie_order < 0 || (tie_order === 0 && rival.index < pick.index);
    const turns = (shift_sum: Rational): boolean =>
        compareRational(shift_sum, lead_r) > 0
        || (rival_wins_tie && shift_sum.num > 0n && compareRational(shift_sum, lead_r) === 0);
    if (!turns(total_shift_r)) return null;

    // Identify every disputed part belonging to at least one minimal turning combination.
    const count = shifts.length;
    const full_masks = 1 << count;
    const minimal_parts = new Set<PrismDisputedPartId>();
    for (let mask = 1; mask < full_masks; mask++) {
        const subset: Rational[] = [];
        for (let bit = 0; bit < count; bit++) {
            if ((mask & (1 << bit)) !== 0) subset.push(shifts[bit].shift_r);
        }
        if (!turns(sumRationals(subset))) continue;
        let minimal = true;
        for (let bit = 0; bit < count; bit++) {
            if ((mask & (1 << bit)) !== 0) {
                const without: Rational[] = [];
                for (let other = 0; other < count; other++) {
                    if (other !== bit && (mask & (1 << other)) !== 0) without.push(shifts[other].shift_r);
                }
                if (turns(sumRationals(without))) {
                    minimal = false;
                    break;
                }
            }
        }
        if (minimal) {
            for (let bit = 0; bit < count; bit++) {
                if ((mask & (1 << bit)) !== 0) minimal_parts.add(shifts[bit].id);
            }
        }
    }
    const parts = DISPUTED_RULES.map(rule => rule.id).filter(id => minimal_parts.has(id));
    const alone_enough = shifts.filter(entry => turns(entry.shift_r)).map(entry => entry.id);
    return {
        rival_index: rival.index,
        lead_ns: rationalToNumber(lead_r),
        worst_case_lead_ns: rationalToNumber(subRational(lead_r, total_shift_r)),
        parts,
        alone_enough,
    };
}

function prismUncertaintyOf(
    ordinary: PreferenceModel<Preference>,
    prism_sorted: readonly FinishedRow[],
    axiom_sorted: readonly FinishedRow[],
): PrismPickUncertainty | null {
    const pick = prism_sorted[0];
    if (pick === undefined) return null;
    if (pick.prism_estimate === null) {
        return {
            pick_index: pick.index,
            has_estimate: false,
            uncertain: false,
            price_uncertain: false,
            disputed_prices: [],
            turning_rivals: [],
            unpriced_comparison_index: null,
            unpriced_differences: [],
        };
    }
    const estimated_pick = pick as FinishedRow & { readonly prism_estimate: PrismClockEstimate };
    const turning_rivals: PrismPriceReversal[] = [];
    const disputed_set = new Set<PrismDisputedPartId>();
    for (const rival of prism_sorted.slice(1)) {
        if (compareListedGroup(group_keys, pick, rival).order !== 0 || rival.prism_estimate === null) continue;
        const reversal = reversalAgainstRival(
            ordinary,
            estimated_pick,
            rival as FinishedRow & { readonly prism_estimate: PrismClockEstimate },
        );
        if (reversal !== null) {
            turning_rivals.push(reversal);
            for (const part of reversal.parts) disputed_set.add(part);
        }
    }
    const disputed_prices = DISPUTED_RULES.map(rule => rule.id).filter(id => disputed_set.has(id));

    // Separate unpriced comparison rule: Axiom's first clock when models disagree, else Prism's second in the same group.
    const axiom_first = axiom_sorted[0];
    const candidate = axiom_first !== undefined && axiom_first.index !== pick.index ? axiom_first : prism_sorted[1];
    const comparable = candidate !== undefined && compareListedGroup(group_keys, pick, candidate).order === 0 && candidate.prism_estimate !== null
        ? candidate as FinishedRow & { readonly prism_estimate: PrismClockEstimate }
        : null;
    const unpriced_differences: PrismUnpricedDifference[] = comparable === null ? [] : PRISM_1_0_UNPRICED_ITEMS.flatMap(rule => {
        const pick_count = unpricedCountOf(estimated_pick.prism_estimate, rule.id);
        const compared_count = unpricedCountOf(comparable.prism_estimate, rule.id);
        return Math.abs(pick_count - compared_count) > UNPRICED_EPSILON
            ? [{ id: rule.id, label: rule.label, unit: rule.unit, pick_count, compared_count }] : [];
    });

    const price_uncertain = turning_rivals.length > 0;
    return {
        pick_index: pick.index,
        has_estimate: true,
        uncertain: price_uncertain || unpriced_differences.length > 0,
        price_uncertain,
        disputed_prices,
        turning_rivals,
        unpriced_comparison_index: comparable?.index ?? null,
        unpriced_differences,
    };
}

/** Order a finished list of clocks under Axiom 1.0 or Prism 1.0 without mutating the input list or running any simulation. */
export function rankFinishedList<T extends FinishedListClock>(
    clocks: readonly T[],
    model_id: RankingModelId,
    preferred?: (clock: T) => boolean,
): RankedFinishedList {
    const ordinary = openOrdinaryModel();
    const rows: FinishedRow[] = clocks.map((clock, index) => ({
        index,
        ranking: clock.ranking,
        preference: preferred !== undefined ? (preferred(clock) ? 0 : 1) : (clock.preference ?? 1),
        prism_estimate: clock.prism_estimate ?? null,
    }));
    const axiom_sorted = [...rows].sort((a, b) => compareListed(group_keys, ordinary, a, b).order);
    if (model_id === RANKING_MODEL.short_name) {
        const reasons = axiom_sorted.slice(1).map((row, i) => compareListed(group_keys, ordinary, axiom_sorted[i], row).reason);
        const order = axiom_sorted.map(row => row.index);
        return { model: RANKING_MODEL, order, first_index: order[0] ?? null, reasons, uncertainty: null };
    }
    const prism_sorted = [...rows].sort((a, b) => comparePrismRows(ordinary, a, b).order);
    const reasons = prism_sorted.slice(1).map((row, i) => comparePrismRows(ordinary, prism_sorted[i], row).reason);
    const order = prism_sorted.map(row => row.index);
    return {
        model: PRISM_RANKING_MODEL,
        order,
        first_index: order[0] ?? null,
        reasons,
        uncertainty: prismUncertaintyOf(ordinary, prism_sorted, axiom_sorted),
    };
}
