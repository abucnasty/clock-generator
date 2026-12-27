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
import type { SetpointRate } from "../../config/setpoint-rate";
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
 * checked where it is today. Null too where something drops straight into a rocket silo that the simulator does not run: no target makes that build run.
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

/** How near the search brings a target that holds and one that does not, items a second */
const NEAR = 1e-12;
/** The least rate the search asks for: a decimal much smaller cannot be read as a fraction */
const LEAST_RATE = 1e-5;
/**
 * A rate per copy up to this is named as 0, also where the check would accept it: it is one item in more than 30,000 years, and
 * rounded fractions, whose denominators go to 2^40, can leave as much on a lane that is used up
 */
const NOISE = 2 ** -40;
/** How far below a round number that does not hold the search names its rate, as a part of it: past the rounding of the page */
const BELOW_ROUND = 1e-5;
/** The most halvings or doublings of that search */
const MOST_ASKED = 100;

/**
 * The largest target per copy at which the copies take no more from any set of lanes they share than the lanes get
 * (`sharedLaneSupplyIssues`), whatever the config's own target is; 0 where no target holds. A take can have a part that
 * does not follow the target (what a fixed export needs), so each set's bound is read off the line through its takes at
 * two targets. That rate is asked before it is named: where it does not hold, or a slightly higher one does, the takes
 * follow no line, and halving between a target that holds and one that does not finds it. The page reads a rate just
 * under a round number as that number: where the round number does not hold, a little less is named. Null where no lane
 * bounds it or the config's target is not above 0.
 */
function sharedLaneMaxOf(config: Config, per_copy: Fraction): Fraction | null {
    if (!(per_copy.get_numerator > 0)) return null;
    const on_line = lineMaxOf(config);
    if (on_line === null) return null;
    if (on_line.toDecimal() > NOISE && on_line.toDecimal() <= LEAST_RATE) return smallRate(on_line, config.setpoint.copies);
    let holding = fraction(0);
    let refused: Fraction | null = null;
    if (on_line.toDecimal() > LEAST_RATE) {
        if (!sharedLanesHold(config, on_line)) refused = on_line;
        else if (!sharedLanesHold(config, on_line.multiply(1 + 1e-9))) return on_line;
        else holding = on_line;
    }
    const apart = () => refused === null || refused.subtract(holding).toDecimal() > (holding.get_numerator > 0 ? NEAR : LEAST_RATE);
    for (let asked = 0; asked < MOST_ASKED && apart(); asked++) {
        const next: Fraction = refused !== null ? holding.add(refused).divide(2) : holding.get_numerator > 0 ? holding.multiply(2) : fraction(1);
        if (sharedLanesHold(config, next)) holding = next;
        else refused = next;
    }
    if (refused === null) return null;
    if (!(holding.get_numerator > 0)) return holding;
    const total = holding.multiply(config.setpoint.copies).toDecimal();
    const round = Number(total.toPrecision(9));
    if (!(round > total) || sharedLaneSupplyIssues(withRate(config, round)).length === 0) return holding;
    const lower = holding.multiply(1 - BELOW_ROUND);
    return sharedLanesHold(config, lower) ? lower : holding;
}

/** Whether a config can state a decimal: some below 1e-6 have too many decimal places to be read as a fraction (1.1e-7) */
function canBeStated(decimal: number): boolean {
    try {
        return fraction(decimal).get_numerator > 0;
    } catch {
        return false;
    }
}

/**
 * A very small rate per copy. Where that of all copies is below 1e-6 a second, it is cut down to two digits that a config can
 * state: the page and a paste round it to two digits, down or to the nearest, and so all of them name this one rate
 */
function smallRate(per_copy: Fraction, copies: number): Fraction {
    const total = per_copy.multiply(copies).toDecimal();
    if (total >= 1e-6) return per_copy;
    const places = 1 - Math.floor(Math.log10(total));
    // the nudge keeps 2.9e-7, held as 2.8999…, at 2.9e-7
    for (let digits = Math.floor(total * 10 ** places + 1e-9); digits > 0; digits--) {
        if (canBeStated(digits / 10 ** places)) return fraction(digits).divide(10 ** places).divide(copies);
    }
    return per_copy;
}

const withRate = (config: Config, items_per_second: SetpointRate): Config => ({ ...config, setpoint: { ...config.setpoint, items_per_second } });

/** The least target per copy at which a set of shared lanes is used up, were each take a straight line through those at 1 and 2 a second */
function lineMaxOf(config: Config): Fraction | null {
    const copies = config.setpoint.copies;
    const takesAt = (rate: number) => laneLoads(withRate(config, fraction(copies).multiply(rate).toDecimal())).filter(load => load.kind === "take");
    const at_two = takesAt(2);
    let least: Fraction | null = null;
    for (const load of takesAt(1)) {
        const second = at_two.find(it => it.belt_id === load.belt_id && it.lanes.join() === load.lanes.join());
        const growth = (second ?? load).items_per_second.subtract(load.items_per_second);
        const left = sharedLaneSupplyOf(config, load).divide(copies).subtract(load.items_per_second);
        // a take that does not grow bounds the target only where it is too much by itself
        if (!(growth.get_numerator > 0) && !(left.get_numerator < 0)) continue;
        const bound = growth.get_numerator > 0 ? left.divide(growth).add(1) : fraction(0);
        if (least === null || above(least, bound)) least = bound;
    }
    return least;
}

/** Whether no set of shared lanes is asked for more than it gets, exact: the check itself allows the noise of decimals on top */
const takesFit = (config: Config): boolean => laneLoads(config).every(load => load.kind !== "take"
    || !above(load.items_per_second.multiply(config.setpoint.copies), sharedLaneSupplyOf(config, load)));

/** Whether the check of the shared lanes accepts a target per copy, as a decimal and, where it can be planned exactly, as a pair */
function sharedLanesHold(config: Config, per_copy: Fraction): boolean {
    const total = per_copy.multiply(config.setpoint.copies);
    if (!takesFit(withRate(config, decimalAtMost(total)))) return false;
    try {
        return takesFit(withRate(config, ratioOf(total)));
    } catch {
        // past the precision of an exact rate, which the check refuses to plan: only the decimal can be typed
        return true;
    }
}

/**
 * An exact rate above 0 as a decimal that is not above it and that a config can state: the nearest double can be above it, and a
 * very small one has too many decimal places to be read. Digits are cut off until it is both; 0 where none is left
 */
export function decimalAtMost(rate: Fraction): number {
    const nearest = rate.toDecimal();
    const [digits, exponent] = nearest.toExponential(16).split("e");
    for (let length = digits.length + 1; length > 0; length--) {
        const decimal = length > digits.length ? nearest : Number(`${digits.slice(0, length)}e${exponent}`);
        try {
            if (!above(fraction(decimal), rate)) return decimal;
        } catch {
            // too many decimal places to be read as a fraction
        }
    }
    return 0;
}
