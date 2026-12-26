/**
 * The most a build's target rate can be before the feasibility pass or the check of the lanes the copies share refuses
 * it: the same cuts and the same lanes, asked for the largest target none of them is above. One source of truth for the
 * page's "At most N/s" and the engine's refusals.
 */
import { SharedLaneSupplyError } from "../../config/errors";
import { describeFeasibilityIssue, terminalLaneLimitsText } from "../../config";
import { siloDropRefusals } from "../../config/inserter-scope";
import { sharedLaneSupplyIssues, sharedLaneSupplyOf, laneLoads, outputLinesLimitOf } from "../../config/lane-capacity-validator";
import type { Config } from "../../config/schema";
import Fraction, { fraction } from "../../data-types/fraction";
import type { PlannerFacts } from "../../data-types/planner-facts";
import { plannerGraphOf } from "../graph/build-graph";
import { fractionOf, ratioOf, type Ratio } from "../../entities/traits/ratio";
import { graphOf } from "./feasibility/assert-feasible";
import { Cut, cutsOf, refuses } from "./feasibility/checks";
import { above, demandOf } from "./feasibility/demand";

/** The rounds that settle a cut whose need is not in proportion to the target (what a lane or a machine gives up to the others is not) */
const ROUNDS = 40;

/** How far from 1 a ratio found along a slope may be: the noise of rounded fractions, far below the margin of `refuses` */
const SLOPE_NOISE = fraction(1, 1_000_000_000_000);

export interface TargetRateMax {
    /** The most one copy's target can be, exact */
    readonly per_copy: Ratio;
    /** `per_copy` as a decimal */
    readonly per_copy_per_second: number;
    /** The cut that stops the target there, as the pass names it ("C7 inserters"), or "shared lane" for the copies' takes from a lane they share */
    readonly cut: string;
    /** What that cut says of the config's own target, as a player reads it, where the target is above the maximum; else null */
    readonly limit: string | null;
}

const cutsAt = (facts: PlannerFacts, per_copy: Fraction): Cut[] => {
    const at: PlannerFacts = { ...facts, target: { ...facts.target, per_copy: ratioOf(per_copy) } };
    return cutsOf(demandOf(at, plannerGraphOf(at)));
};

/** The tightest bounded cut with a need: the one with the least capacity over need, and that ratio */
function tightestOf(cuts: readonly Cut[]): { cut: Cut; ratio: Fraction } | null {
    let best: { cut: Cut; ratio: Fraction } | null = null;
    for (const cut of cuts) {
        if (cut.capacity === null || !(cut.need.get_numerator > 0)) continue;
        const ratio = cut.capacity.divide(cut.need);
        if (best === null || above(best.ratio, ratio)) best = { cut, ratio };
    }
    return best;
}

const isOne = (ratio: Fraction, noise: Fraction): boolean => !above(ratio, noise.add(1)) && !above(fraction(1).subtract(noise), ratio);

/** The tightest cut's need over its capacity at a target: above 1 it is refused */
interface Load { readonly per_copy: Fraction; readonly load: Fraction }

/**
 * A target between one that holds and one that is refused. The line through the loads halfway and at the refused one is
 * followed down to a load of 1, which is the maximum where no other cut takes over in between. Where one does, the next
 * round has at most half the gap left.
 */
function between(facts: PlannerFacts, holds: Fraction, refused: Load): Fraction {
    const half = refused.per_copy.subtract(holds).divide(2);
    const middle = holds.add(half);
    const tightest = tightestOf(cutsAt(facts, middle));
    const fall = tightest === null ? refused.load : refused.load.subtract(fraction(1).divide(tightest.ratio));
    if (!(fall.get_numerator > 0)) return middle;
    const next = refused.per_copy.subtract(half.multiply(refused.load.subtract(1)).divide(fall));
    return above(next, holds) ? next : middle;
}

/**
 * The largest target per copy that no cut of the feasibility pass is above, found by scaling the target to the tightest
 * cut until it holds (one round where every need is in proportion to the target). Where a need is not in proportion,
 * scaling gives a target that holds and one that is refused, and the search closes in between them. Null where the config's facts or
 * graph cannot be built, nothing bounds the target, or the figures cannot be worked out exactly: the config is then
 * checked where it is today. Null too where a machine or a drill drops straight into a rocket silo: no target makes that build run.
 */
export function targetRateMaxOf(config: Config): TargetRateMax | null {
    if (siloDropRefusals(config).length > 0) return null;
    try {
        const built = graphOf(config);
        if (built === null) return null;
        const { facts } = built;
        let per_copy = facts.target.per_copy.numerator > 0 ? fractionOf(facts.target.per_copy) : fraction(1);
        let tightest = tightestOf(cutsAt(facts, per_copy));
        let holds: Fraction | null = null;
        let refused: Load | null = null;
        let noise = fraction(0);
        for (let round = 0; tightest !== null && round < ROUNDS && !isOne(tightest.ratio, noise); round++) {
            if (above(fraction(1), tightest.ratio)) refused = { per_copy, load: fraction(1).divide(tightest.ratio) };
            else holds = per_copy;
            if (holds !== null && refused !== null) {
                noise = SLOPE_NOISE;
                per_copy = between(facts, holds, refused);
            } else {
                per_copy = per_copy.multiply(tightest.ratio);
            }
            tightest = tightestOf(cutsAt(facts, per_copy));
        }
        if (tightest === null || !isOne(tightest.ratio, noise)) return null;
        // the maximum is the target at which no cut is refused: it holds, and a hair above it does not
        if (cutsAt(facts, per_copy).some(refuses)) return null;
        const original = fractionOf(facts.target.per_copy);
        const lines = config.output_lines === undefined || !(original.get_numerator > 0) ? null : outputLinesLimitOf(config);
        const output_lines = lines === null ? null : original.multiply(lines.ratio);
        const shared = sharedLaneMaxOf(config, original);
        if (shared !== null && above(per_copy, shared) && (output_lines === null || above(output_lines, shared))) {
            const issues = sharedLaneSupplyIssues(config);
            return { per_copy: ratioOf(shared), per_copy_per_second: shared.toDecimal(), cut: "shared lane",
                limit: issues.length > 0 ? new SharedLaneSupplyError(issues).message : null };
        }
        if (output_lines !== null && !above(output_lines, per_copy)) {
            return { per_copy: ratioOf(output_lines), per_copy_per_second: output_lines.toDecimal(), cut: "output lines",
                limit: above(original, output_lines) && lines!.lanes.length > 0 ? terminalLaneLimitsText(lines!.lanes) : null };
        }
        const configured = cutsAt(facts, fractionOf(facts.target.per_copy)).find(cut => cut.name === tightest!.cut.name);
        const limit = configured !== undefined && refuses(configured) ? configured.issues().map(describeFeasibilityIssue).join(" ") : null;
        return { per_copy: ratioOf(per_copy), per_copy_per_second: per_copy.toDecimal(), cut: tightest.cut.name, limit };
    } catch {
        return null;
    }
}

/**
 * The largest target per copy at which the copies take no more from any set of lanes they share than the lanes get
 * (`sharedLaneSupplyIssues`): a lane's takes follow the target, so each set's bound is the configured target scaled by
 * its supply over the copies' takes. Null where no lane bounds it or the config's target is not above 0.
 */
function sharedLaneMaxOf(config: Config, per_copy: Fraction): Fraction | null {
    if (!(per_copy.get_numerator > 0)) return null;
    const copies = fraction(config.setpoint.copies);
    let least: Fraction | null = null;
    for (const load of laneLoads(config).filter(load => load.kind === "take" && load.items_per_second.get_numerator > 0)) {
        const bound = per_copy.multiply(sharedLaneSupplyOf(config, load)).divide(load.items_per_second.multiply(copies));
        if (least === null || above(least, bound)) least = bound;
    }
    return least;
}
