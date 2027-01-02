/**
 * Every limit of a build of several products at given rates: the cuts of the feasibility pass, and the lanes that
 * `assertLaneCapacity` weighs. Source of truth for the highest rates (max-rate.ts): each limit is the refusal's own, asked at
 * other rates, so what is offered as the highest and what is refused cannot differ.
 */
import { sameItem } from "../../data/item-ref";
import { describeFeasibilityIssue } from "../../config";
import { isOverLaneLimit, laneLimitError, laneLimitsOf, type LaneLimit } from "../../config/lane-capacity-validator";
import type { Config } from "../../config/schema";
import { laneRateOf } from "../../config/setpoint-rate";
import type { BuildSetpoint } from "../../config/setpoints-of";
import { secondarySetpointOf } from "../../config/stated-lane";
import Fraction, { fraction } from "../../data-types/fraction";
import type { PlannerFacts } from "../../data-types/planner-facts";
import { ratioOf } from "../../entities/traits/ratio";
import { plannerGraphOf } from "../graph/build-graph";
import { graphOf } from "./feasibility/assert-feasible";
import { cutsOf, refuses, type Cut } from "./feasibility/checks";
import { above, demandOf } from "./feasibility/demand";

export interface RateLimit {
    /** The same at every rate */
    readonly key: string;
    /** As `TargetRateMax.cut` names it */
    readonly cut: string;
    readonly need: Fraction;
    /** null where nobody knows, which never refuses */
    readonly capacity: Fraction | null;
    /** The part of the capacity that the need may be above it in a search: a cut's need holds the noise of floats, a lane's is exact */
    readonly noise: Fraction;
    /** Whether the build is refused for it */
    readonly refuses: boolean;
    /** The words of that refusal */
    readonly words: () => string;
}

/** The noise of floats in the need of a cut is some 1e-16 of it. This is far above that and far below the margin of `refuses`. */
export const CUT_NOISE = fraction(1, 1_000_000_000_000);
const EXACT = fraction(0);

const LANE_CUTS: Record<LaneLimit["kind"], string> = { "one copy": "lane", "output lines": "output lines", shared: "shared lane" };

export function cutsAt(facts: PlannerFacts): Cut[] {
    return cutsOf(demandOf(facts, plannerGraphOf(facts)));
}

const cutLimit = (cut: Cut): RateLimit => ({ key: cut.name, cut: cut.name, need: cut.need, capacity: cut.capacity, noise: CUT_NOISE, refuses: refuses(cut),
    words: () => cut.issues().map(describeFeasibilityIssue).join(" ") });

/** The lane limits of a configuration, as `assertLaneCapacity` weighs them */
export function laneRateLimitsOf(config: Config): RateLimit[] {
    const seen = new Map<string, number>();
    return laneLimitsOf(config).map(limit => {
        const { kind, load, asked, gives } = limit;
        const name = [kind, load.kind, load.belt_id, load.lanes.join(), load.inserter_ids.join()].join("|");
        // two sets of ends of the output lines can have the same lanes of their first belt
        const nth = (seen.get(name) ?? 0) + 1;
        seen.set(name, nth);
        return { key: `${name}#${nth}`, cut: LANE_CUTS[kind], need: asked, capacity: gives, noise: EXACT, refuses: isOverLaneLimit(limit),
            words: () => laneLimitError(config, limit).message };
    });
}

/**
 * An exact rate above 0 as a decimal that is not above it and that a config can state: the nearest double can be above it, and a
 * very small one has too many decimal places to be read. Digits are cut off until it is both; 0 where none is left
 */
export function decimalAtMost(rate: Fraction, read: (decimal: number) => Fraction = fraction): number {
    const nearest = rate.toDecimal();
    const [digits, exponent] = nearest.toExponential(16).split("e");
    for (let length = digits.length + 1; length > 0; length--) {
        const decimal = length > digits.length ? nearest : Number(`${digits.slice(0, length)}e${exponent}`);
        try {
            if (!above(read(decimal), rate)) return decimal;
        } catch {
            // too many decimal places to be read as a fraction
        }
    }
    return 0;
}

/** The config with another rate of its setpoint for one copy: as an exact pair, or as a decimal that is not above it */
export function withTargetRate(config: Config, per_copy: Fraction, form: "pair" | "decimal"): Config {
    const total = per_copy.multiply(config.setpoint.copies);
    return { ...config, setpoint: { ...config.setpoint, items_per_second: form === "pair" ? ratioOf(total) : decimalAtMost(total) } };
}

/** The config with another rate of a product after the first for one copy. Each of its lanes is scaled by the same factor. */
function withExportRate(config: Config, { item, belts = [], per_copy: stated }: BuildSetpoint, per_copy: Fraction): Config {
    const factor = per_copy.divide(stated);
    return { ...config, belts: config.belts.map(belt => !belts.includes(belt.id) ? belt : {
        ...belt, lanes: belt.lanes.map(lane => {
            const rate = secondarySetpointOf(lane);
            return rate === undefined || !sameItem(lane.ingredient, item) ? lane : { ...lane, consumption_per_second: decimalAtMost(laneRateOf(rate).multiply(factor), laneRateOf) };
        }),
    } as typeof belt) };
}

/** What a search asks of a build: its limits at a rate for one copy. Each list is one way to state that rate, the last one the most exact. */
export type LimitsAt = (per_copy: Fraction) => readonly (readonly RateLimit[])[];

/**
 * The lane limits with the setpoint at a rate, as a decimal and as an exact pair. A pair past the precision of an exact rate is
 * left out: the planner refuses it, so only the decimal can be typed.
 */
export function lanesInBothForms(config: Config, per_copy: Fraction): RateLimit[][] {
    const decimal = laneRateLimitsOf(withTargetRate(config, per_copy, "decimal"));
    try {
        return [decimal, laneRateLimitsOf(withTargetRate(config, per_copy, "pair"))];
    } catch {
        return [decimal];
    }
}

/**
 * All limits of a build with the products of `scaled` (places in `products`, the list of `setpointsOf`) at one rate for one copy, and the other products at
 * their own rates; `own` are the limits at the rates of the config. The ends of the output lines come first, then the cuts,
 * then the other lanes. Null where the facts or the graph cannot be built.
 */
export function buildLimitsOf(config: Config, products: readonly BuildSetpoint[], scaled: ReadonlySet<number>): { at: LimitsAt; own: () => RateLimit[] } | null {
    const built = graphOf(config);
    if (built === null) return null;
    const { facts } = built;
    const inOrder = (cuts: readonly RateLimit[], lanes: readonly RateLimit[]) =>
        [...lanes.filter(it => it.cut === LANE_CUTS["output lines"]), ...cuts, ...lanes.filter(it => it.cut !== LANE_CUTS["output lines"])];
    return {
        at: per_copy => {
            const rate = ratioOf(per_copy);
            const cuts = cutsAt({
                ...facts,
                target: scaled.has(0) ? { ...facts.target, per_copy: rate } : facts.target,
                other_targets: facts.other_targets?.map((other, index) => scaled.has(index + 1) ? { ...other, per_copy: rate } : other),
            }).map(cutLimit);
            const others_at_rate = products.reduce((at, product, index) => index > 0 && scaled.has(index) ? withExportRate(at, product, per_copy) : at, config);
            const lanes = scaled.has(0) ? lanesInBothForms(others_at_rate, per_copy) : [laneRateLimitsOf(others_at_rate)];
            return lanes.map(of_form => inOrder(cuts, of_form));
        },
        own: () => inOrder(cutsAt(facts).map(cutLimit), laneRateLimitsOf(config)),
    };
}
