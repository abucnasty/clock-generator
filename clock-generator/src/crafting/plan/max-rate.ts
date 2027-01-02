/**
 * The most the target rate of a build with one product can be before the feasibility pass or the check of the lanes the copies
 * share refuses it: the same cuts and the same lanes, asked for the largest target none of them is above. One source of truth for
 * the page's "At most N/s" and the engine's refusals. For a build of several products, the highest rate of one of them beside the
 * others, and the highest rate that several of them can have together, under every limit that refuses a build (rate-limits.ts).
 */
import { SharedLaneSupplyError } from "../../config/errors";
import { describeFeasibilityIssue, terminalLaneLimitsText } from "../../config";
import { siloDropRefusals } from "../../config/inserter-scope";
import { sharedLaneSupplyIssues, outputLinesLimitOf } from "../../config/lane-capacity-validator";
import type { Config } from "../../config/schema";
import { setpointsOf, type BuildSetpoint } from "../../config/setpoints-of";
import Fraction, { fraction } from "../../data-types/fraction";
import { sameItem, type ItemRef } from "../../data/item-ref";
import type { PlannerFacts } from "../../data-types/planner-facts";
import { fractionOf, ratioOf, type Ratio } from "../../entities/traits/ratio";
import { graphOf } from "./feasibility/assert-feasible";
import { Cut, refuses } from "./feasibility/checks";
import { above } from "./feasibility/demand";
import { buildLimitsOf, CUT_NOISE, cutsAt, lanesInBothForms, type LimitsAt, type RateLimit } from "./rate-limits";

/** The rounds that settle a cut whose need is not in proportion to the target (what a lane or a machine gives up to the others is not) */
const ROUNDS = 40;

export interface TargetRateMax {
    /** The most one copy's rate can be, exact */
    readonly per_copy: Ratio;
    /** `per_copy` as a decimal */
    readonly per_copy_per_second: number;
    /**
     * The limit that stops the rate there: a cut as the pass names it ("C7 inserters"), "shared lane" for the copies' takes from a
     * lane they share, "output lines" for the lanes at the ends of those, or "lane" for a lane of one copy
     */
    readonly cut: string;
    /** What that limit says of the config's own rates, as a player reads it, where they are above it; else null */
    readonly limit: string | null;
}

const targetCutsAt = (facts: PlannerFacts, per_copy: Fraction): Cut[] => cutsAt({ ...facts, target: { ...facts.target, per_copy: ratioOf(per_copy) } });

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
    const tightest = tightestOf(targetCutsAt(facts, middle));
    const fall = tightest === null ? refused.load : refused.load.subtract(fraction(1).divide(tightest.ratio));
    if (!(fall.get_numerator > 0)) return middle;
    const next = refused.per_copy.subtract(half.multiply(refused.load.subtract(1)).divide(fall));
    return above(next, holds) ? next : middle;
}

/** The highest rate of one product of the build (`setpointsOf`), with the rates of the others held. Null for an item that is no product. */
export function highestRateOf(config: Config, item: ItemRef): TargetRateMax | null {
    return highestEqualRateOf(config, [item]);
}

/**
 * The highest rate that these products can have at once, each the same; all products of the build where none are given. A product
 * that is not among them keeps its rate. Null where an item is no product of the build.
 */
export function highestEqualRateOf(config: Config, items?: readonly ItemRef[]): TargetRateMax | null {
    return ofProducts(config, products => items === undefined ? [...products.keys()] : items.map(item => products.findIndex(product => sameItem(product.item, item))));
}

/** The highest equal rate of the products at some places of the list. Null under the conditions of `targetRateMaxOf`. */
function ofProducts(config: Config, placesOf: (products: readonly BuildSetpoint[]) => number[]): TargetRateMax | null {
    if (siloDropRefusals(config).length > 0) return null;
    try {
        const products = setpointsOf(config);
        const scaled = new Set(placesOf(products));
        if (scaled.size === 0 || scaled.has(-1)) return null;
        return products.length === 1 ? targetRateMaxOf(config) : severalProductsMaxOf(config, products, scaled);
    } catch {
        return null;
    }
}

/** Under all limits at once (rate-limits.ts), each asked at the rate that is weighed */
function severalProductsMaxOf(config: Config, products: readonly BuildSetpoint[], scaled: ReadonlySet<number>): TargetRateMax | null {
    const limits = buildLimitsOf(config, products, scaled);
    if (limits === null) return null;
    const most = highestOf(limits.at, config.setpoint.copies, REDRAWS);
    const limit = most === null ? undefined : limitAbove(limits.at, most);
    if (most === null || limit === undefined) return null;
    const own = limits.own().find(it => it.key === limit.key);
    return { per_copy: ratioOf(most), per_copy_per_second: most.toDecimal(), cut: limit.cut, limit: own?.refuses === true ? own.words() : null };
}

/**
 * The largest target per copy that no cut of the feasibility pass is above, found by scaling the target to the tightest
 * cut until it holds (one round where every need is in proportion to the target). Where a need is not in proportion,
 * scaling gives a target that holds and one that is refused, and the search closes in between them. Null where the config's facts or
 * graph cannot be built, nothing bounds the target, or the figures cannot be worked out exactly: the config is then
 * checked where it is today. Null too where something drops straight into a rocket silo that the simulator does not run: no target makes that build run.
 * For a build of several products it is the highest rate of the first one (`highestRateOf`), which weighs every limit at once.
 */
export function targetRateMaxOf(config: Config): TargetRateMax | null {
    if (siloDropRefusals(config).length > 0) return null;
    try {
        const products = setpointsOf(config);
        if (products.length > 1) return severalProductsMaxOf(config, products, new Set([0]));
        const built = graphOf(config);
        if (built === null) return null;
        const { facts } = built;
        let per_copy = facts.target.per_copy.numerator > 0 ? fractionOf(facts.target.per_copy) : fraction(1);
        let tightest = tightestOf(targetCutsAt(facts, per_copy));
        let holds: Fraction | null = null;
        let refused: Load | null = null;
        let noise = fraction(0);
        for (let round = 0; tightest !== null && round < ROUNDS && !isOne(tightest.ratio, noise); round++) {
            if (above(fraction(1), tightest.ratio)) refused = { per_copy, load: fraction(1).divide(tightest.ratio) };
            else holds = per_copy;
            if (holds !== null && refused !== null) {
                noise = CUT_NOISE;
                per_copy = between(facts, holds, refused);
            } else {
                per_copy = per_copy.multiply(tightest.ratio);
            }
            tightest = tightestOf(targetCutsAt(facts, per_copy));
        }
        if (tightest === null || !isOne(tightest.ratio, noise)) return null;
        // the maximum is the target at which no cut is refused: it holds, and a hair above it does not
        if (targetCutsAt(facts, per_copy).some(refuses)) return null;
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
        const configured = targetCutsAt(facts, fractionOf(facts.target.per_copy)).find(cut => cut.name === tightest!.cut.name);
        const limit = configured !== undefined && refuses(configured) ? configured.issues().map(describeFeasibilityIssue).join(" ") : null;
        return { per_copy: ratioOf(per_copy), per_copy_per_second: per_copy.toDecimal(), cut: tightest.cut.name, limit };
    } catch {
        return null;
    }
}

/** How near the search brings a rate that holds and one that does not, items a second */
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
/** How far above the highest rate one is asked that must not hold, as a part of it */
const A_LITTLE = 1e-9;
/** The most halvings or doublings of that search */
const MOST_ASKED = 100;
/** How often the lines are drawn again near a rate where a limit has a bend, before the search halves */
const REDRAWS = 8;

/**
 * The largest target per copy at which the copies take no more from any set of lanes they share than the lanes get
 * (`sharedLaneSupplyIssues`), whatever the config's own target is; 0 where no target holds. Null where no lane bounds it or the
 * config's target is not above 0.
 */
function sharedLaneMaxOf(config: Config, per_copy: Fraction): Fraction | null {
    if (!(per_copy.get_numerator > 0)) return null;
    return highestOf(rate => lanesInBothForms(config, rate).map(limits => limits.filter(limit => limit.cut === "shared lane")), config.setpoint.copies, 0);
}

/**
 * The largest rate per copy at which no limit is passed; 0 where no rate holds. A need can have a part that does not follow the
 * rate (what a fixed export needs), so each limit's bound is read off the line through its needs at two rates. The least of
 * these is asked before it is named: where it does not hold, or a slightly higher one does, a need follows no line. The lines
 * are then drawn again close to the rate asked last, `redraws` times at most, and after that, halving between a rate that holds
 * and one that does not finds it. The page reads a rate just under a round number as that number: where halving found the rate
 * and the round number does not hold, a little less is named. Null where nothing bounds it.
 */
function highestOf(at: LimitsAt, copies: number, redraws: number): Fraction | null {
    const holds = (per_copy: Fraction) => at(per_copy).every(limits => limits.every(fits));
    const steady = redraws > 0 ? CUT_NOISE : fraction(0);
    let on_line = lineMaxOf(at, fraction(1), fraction(2), steady);
    if (on_line === null) return null;
    // a need that stops to grow far above the highest rate looks as if it were always passed
    if (redraws > 0 && on_line.toDecimal() <= LEAST_RATE) on_line = lineMaxOf(at, fraction(LEAST_RATE), fraction(2 * LEAST_RATE), steady) ?? fraction(1);
    if (on_line.toDecimal() > NOISE && on_line.toDecimal() <= LEAST_RATE) return smallRate(on_line, copies);
    let holding = fraction(0);
    let refused: Fraction | null = null;
    /** Asks a rate and moves the end of the gap that it is. True where it is the highest: a slightly higher one does not hold. */
    const isHighest = (per_copy: Fraction): boolean => {
        if (!holds(per_copy)) refused = per_copy;
        else if (!holds(per_copy.multiply(1 + A_LITTLE))) return true;
        else holding = per_copy;
        return false;
    };
    if (on_line.toDecimal() > LEAST_RATE && isHighest(on_line)) return on_line;
    const apart = () => refused === null || refused.subtract(holding).toDecimal() > (holding.get_numerator > 0 ? NEAR : LEAST_RATE);
    const halfway = (): Fraction => refused !== null ? holding.add(refused).divide(2) : holding.get_numerator > 0 ? holding.multiply(2) : fraction(1);
    let asked = on_line;
    for (let drawn = 0; drawn < redraws && asked.toDecimal() > LEAST_RATE && apart(); drawn++) {
        const drawn_at = lineMaxOf(at, ...closeTo(asked, asked === refused, drawn), steady);
        // the lines above a rate that holds meet at that rate: a limit that grows slowly is passed there
        if (drawn_at !== null && holding.get_numerator > 0 && drawn_at.compare(holding) === 0) return holding;
        asked = drawn_at !== null && above(drawn_at, holding) && (refused === null || above(refused, drawn_at)) ? drawn_at : halfway();
        if (isHighest(asked)) return asked;
    }
    for (let times = 0; times < MOST_ASKED && apart(); times++) {
        const next = halfway();
        if (holds(next)) holding = next;
        else refused = next;
    }
    if (refused === null) return null;
    if (!(holding.get_numerator > 0)) return holding;
    const total = holding.multiply(copies).toDecimal();
    const round = Number(total.toPrecision(9));
    if (!(round > total) || !at(fraction(round).divide(copies))[0].some(limit => limit.refuses)) return holding;
    const lower = holding.multiply(1 - BELOW_ROUND);
    return holds(lower) ? lower : holding;
}

/** Two rates just below a rate, or just above it, with few digits, so that the needs at them are exact. Each time they are closer. */
function closeTo(per_copy: Fraction, below: boolean, time: number): [Fraction, Fraction] {
    const places = 2 + time - Math.floor(Math.log10(per_copy.toDecimal()));
    const unit = places >= 0 ? fraction(1, 10 ** places) : fraction(10 ** -places);
    const first = per_copy.divide(unit).floor() + (below ? -1 : 1);
    return [unit.multiply(first), unit.multiply(first + 1)];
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

/**
 * The least rate per copy at which a limit is used up, were each need the straight line through those at two rates. A need that
 * grows by no more than the part `steady` of its capacity does not grow: it bounds the rate only where it is too much by itself.
 */
function lineMaxOf(at: LimitsAt, low: Fraction, high: Fraction, steady: Fraction): Fraction | null {
    const limitsAt = (per_copy: Fraction) => new Map(at(per_copy).at(-1)!.map(limit => [limit.key, limit] as const));
    const [first, second] = [limitsAt(low), limitsAt(high)];
    let least: Fraction | null = null;
    for (const limit of [...first.values(), ...[...second.values()].filter(({ key }) => !first.has(key))]) {
        if (limit.capacity === null) continue;
        // a limit that is there at the higher rate only has no need yet at the lower one
        const need = first.has(limit.key) ? limit.need : fraction(0);
        const growth = (second.get(limit.key) ?? limit).need.subtract(need);
        const grows = above(growth, limit.capacity.multiply(steady));
        if (!grows && fits(limit)) continue;
        const bound = grows ? limit.capacity.subtract(need).divide(growth).multiply(high.subtract(low)).add(low) : fraction(0);
        if (least === null || above(least, bound)) least = bound;
    }
    return least;
}

/** Whether a limit is not passed: exact for a lane, as the check itself allows the noise of decimals on top */
const fits = ({ need, capacity, noise }: RateLimit): boolean => capacity === null || !above(need, capacity.add(capacity.multiply(noise)));

/** The first limit that is passed a little above the highest rate. One whose need grows slowly is passed only further above. */
function limitAbove(at: LimitsAt, most: Fraction): RateLimit | undefined {
    for (const part of [A_LITTLE, 1e-6, 1e-3]) {
        const above_it = most.toDecimal() > LEAST_RATE ? most.multiply(1 + part) : fraction(2 * LEAST_RATE);
        const passed = at(above_it).at(-1)!.find(limit => !fits(limit));
        if (passed !== undefined) return passed;
    }
    return undefined;
}
