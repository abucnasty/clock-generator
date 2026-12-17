import { planningPeriodOf, type PlanningOverrides } from "../../config/planning-period";
import { itemLabel } from "../../data/item-ref";
import type { Config } from "../../config";
import { defaultLogger, Logger } from "../../common/logger";
import { OpenRange } from "../../data-types";
import { Entity } from "../../entities";
import { EntityRouteError, type AlwaysOnReason, type AlwaysOnReasons } from "../enable-control-router";
import type { SerializableClockWindows } from "../clock";
import { sharedItemDeadlockRisks } from "../deadlock-risk";
import { BlueprintGenerationResult, completedClockCheck, GenerateClockOptions, UnclockedRun, unclockedRun } from "../plan/unclocked-run";
import { type AsBuiltRun, disturbanceTrialVerdictOf } from "../trial";
import type { DisturbanceTrialVerdict } from "../disturbance-trial";
import { finishedClock, marginFailureOf, marginReasonOf, marginText, type MarginFailure } from "./round-robin-polling";
import { partEvent, partKey, type CoordinatedSourcesInput, type CoordinatedSourcesPart } from "./coordinated-sources-parts";
import type { EnableControl, SourceControl } from "../strategy-catalog";
import { costKey } from "../rank";
import { CodedError, emitMakerLog, makerLogOn, reasonOf, type MakerReason } from "../maker-log";
import { noteMakerCopiesVerdict, verdictWithCopies, type VerdictWithCopies } from "../copies-verdict";
import { withLaneCheckScope } from "../lane-check-observer";
import { meteredOutputWindows } from "./metered-output-windows";
import { chooseInputWindows, meteredInputWindows, type InputJointStage, type InputWindowJudge, type InputWindowProposal } from "./metered-input-windows";
import { chooseStaggeredGroups, staggeredInputWindows } from "./staggered-input-windows";
import { chooseRegionCopies, regionCopies } from "./region-copies";
import { currentRegionScope, regionJudgeOf } from "./region-lift";

/**
 * The per-branch clock (DESIGN D7, PR 18): each part of the build gets the windows of the clock that fits it, all on one shared
 * window cycle, the window cycle of today's recommended clock. Below, "the recommended clock" is the clock it is composed around:
 * it is composed so on the window cycles of the best two clocks (`onWindowCycles`, `windowCycleClocksOf`), each time around that cycle's clock.
 *
 * - **Parts:** every clock the other makers built for the build (`CoordinatedSourcesPart`): the stable alternatives, every way of the grouped
 *   hands construction (whether its clock holds as a whole or not), the per-hand shape of every way that guards takers, and the alternatives
 *   that hold on one copy but are not stable (the copies on a shared lane, or a disturbance trial, make them so). A part
 *   gives windows where its window cycle divides the shared one (its windows repeated) and its own clock's long run was counted as built.
 * - **One source at a time:** a part with no count gives the windows of one group where today's recommended clock with only that group's
 *   windows taken from the part holds to the long run, the check that counts its wakeups (`trialOf`); each group is tried once, where
 *   the part gives it windows no part before it gave. That is at most one long run for each group of each part without a count.
 * - **Groups:** the inserters that take from one source entity. A group takes the windows of all its inserters from one part, and
 *   an inserter that part leaves always enabled stays so. No window is made that no part makes.
 * - **The local choice:** from today's recommended clock, the groups in turn from the output upstream, each with every choice it
 *   has and the other groups as they are, ranked by the wakeups of the whole clock as built from the cold start; passes until
 *   nothing changes. The clocks that hold are ranked by fewest wakeups (to a thousandth), the current choice first on a tie, and
 *   the backpressure losses are tried in that order: the first that gets back from every loss is taken (`bestHolding` of
 *   round-robin-polling.ts). No product over the groups is searched, and nothing is ranked by a prediction.
 * - **The starts:** the local choice also starts from each stable clock among the parts whose wakeups a minute tie the recommended
 *   clock's as the selection compares them (`costKey`), every group on that clock's windows (`localChoiceStarts`). The clock is the
 *   result with the fewest wakeups, of equals the recommended clock's start's (`localChoiceFromStarts`). With `CLOCK_SEARCH_FROM_EVERY_START=1`
 *   every stable part is a start, tied or not (off by default).
 * - **With the copies:** the end of the local choice is judged with the copies, as the listing judges a clock (`verdictWithCopies`); where
 *   it does not hold with them, the local choice runs again and takes only compositions that do (`localChoiceWithCopies`).
 * - **The clock** is then checked as a whole: the one-tick margin here (`holdsWithMargin`), and the checks of every alternative
 *   where it is listed (as built from every start, every loss).
 *
 * Throws CoordinatedSourcesNotApplicable where there is nothing to compose: no recommended clock among the parts, a window cycle that is not
 * whole, no group with a choice, or a local choice that keeps the recommended clock.
 */
export class CoordinatedSourcesNotApplicable extends CodedError {
    constructor(message: string, reason: MakerReason = reasonOf("other")) {
        super(message, reason);
    }
}

/** The most passes over the groups: a pass that changes nothing ends it sooner */
export const COORDINATED_SOURCES_MAX_PASSES = 8;

function refuse(message: string, reason: MakerReason): never {
    throw new CoordinatedSourcesNotApplicable(message, reason);
}

const quiet: Logger = { log: () => { }, info: () => { }, warn: () => { }, error: () => { }, debug: () => { } } as unknown as Logger;

/** The windows of a window cycle repeated over a window cycle that is a whole number of times as long */
export function tiledWindows(windows: SerializableClockWindows, window_cycle_ticks: number, shared_ticks: number): SerializableClockWindows {
    if (window_cycle_ticks === shared_ticks) return windows;
    const times = shared_ticks / window_cycle_ticks;
    return Object.fromEntries(Object.entries(windows).map(([id, ranges]) => [id,
        Array.from({ length: times }, (_, k) => ranges.map(range => ({ start: range.start + k * window_cycle_ticks, end: range.end + k * window_cycle_ticks }))).flat()]));
}

/** One choice of a group: the windows of each of its inserters (null: always enabled), and the parts that give them */
export interface GroupChoice {
    windows: Record<string, { start: number; end: number }[] | null>;
    parts: CoordinatedSourcesPart[];
}

/** The inserters that take from one source entity, and the choices the parts give them */
export interface PartGroup {
    source: string;
    inserters: string[];
    choices: GroupChoice[];
}

/** An inserter as the groups read it: its id and the entities it takes from and puts into */
export interface GroupedInserter {
    id: string;
    source: string;
    sink: string;
}

/**
 * The groups in the order the local choice takes them: from the output upstream, by the fewest hops from a group's source to an
 * entity nothing is taken from (the output), then by the source's id
 */
export function upstreamOrder(inserters: readonly GroupedInserter[]): string[] {
    const sinks = new Map<string, string[]>();
    for (const inserter of inserters) sinks.set(inserter.source, [...(sinks.get(inserter.source) ?? []), inserter.sink]);
    const hops = new Map<string, number>();
    const hopsOf = (entity: string, path: readonly string[]): number => {
        const known = hops.get(entity);
        if (known !== undefined) return known;
        const next = sinks.get(entity);
        if (next === undefined || path.includes(entity)) return 0;
        const value = 1 + Math.min(...next.map(sink => hopsOf(sink, [...path, entity])));
        hops.set(entity, value);
        return value;
    };
    return [...sinks.keys()].sort((a, b) => hopsOf(a, []) - hopsOf(b, []) || (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * The groups of the inserters by source, each with the distinct windows the parts give it, in the order of the parts; where `takes`
 * is given, a part gives windows only to the groups whose source it is taken for
 */
export function partGroups(
    inserters: readonly GroupedInserter[],
    parts: readonly CoordinatedSourcesPart[],
    shared_ticks: number,
    takes?: (part: CoordinatedSourcesPart, source: string) => boolean,
): PartGroup[] {
    const groups = upstreamOrder(inserters).map(source => ({ source, inserters: inserters.filter(it => it.source === source).map(it => it.id),
        choices: [] as GroupChoice[], keys: new Map<string, GroupChoice>() }));
    for (const part of parts) {
        const windows = tiledWindows(part.windows, part.window_cycle_ticks, shared_ticks);
        for (const group of groups) {
            if (takes !== undefined && !takes(part, group.source)) continue;
            const own = Object.fromEntries(group.inserters.map(id => [id, windows[id]?.length ? windows[id] : null]));
            const key = JSON.stringify(own);
            const known = group.keys.get(key);
            if (known !== undefined) { known.parts.push(part); continue; }
            const choice = { windows: own, parts: [part] };
            group.keys.set(key, choice);
            group.choices.push(choice);
        }
    }
    return groups.map(({ source, inserters: ids, choices }) => ({ source, inserters: ids, choices }));
}

/**
 * What the router gave each entity of the groups, source by source in the order the groups were taken: the strategy of the part the
 * group took, or, for an inserter the part leaves without windows, the reason it stays always enabled (the part's own, else the clock's:
 * `always_on_reasons`). An inserter whose reason is not known (a fuel inserter on a clock of its own) is left out of its source's
 * entities and named in a debug line of the log. An inserter given windows by a part with no strategy is an internal error.
 */
export function sourceControlsOf(
    groups: readonly PartGroup[],
    chosen: ReadonlyMap<string, number>,
    always_on_reasons: AlwaysOnReasons,
    logger: Logger,
    build: string,
): SourceControl[] {
    return groups.map(group => {
        const choice = group.choices[chosen.get(group.source)!];
        const part = choice.parts[0];
        const entities: Record<string, EnableControl> = {};
        for (const id of group.inserters) {
            if (choice.windows[id] !== null && choice.windows[id] !== undefined) {
                if (part.strategy === undefined) throw new EntityRouteError(`Internal error: Coordinated Sources, ${build}: ${id} has enable windows from the clock ${partName(part)}, which has no strategy`);
                entities[id] = { kind: "strategy", id: part.strategy.id, tuning_method: part.strategy.tuning_method };
                continue;
            }
            const reason = choice.parts.map(it => it.always_on?.[id]).find(it => it !== undefined) ?? always_on_reasons[id];
            if (reason === undefined) { logger.debug(`Coordinated Sources, ${build}: ${id} left out of the sources, it is always enabled with no reason known`); continue; }
            entities[id] = { kind: "always_on", reason };
        }
        return { source: group.source, entities };
    });
}

/**
 * What a composed clock was found to do: its clock, whether it holds as built, its wakeups a minute. Its check is made up to the
 * long run, which counts the wakeups; the other taker orders and the start phases, which only find that it does not hold, are
 * made where the local choice reads whether it holds (`holdsOf`).
 */
interface Trial {
    /** The windows it was composed of */
    windows: SerializableClockWindows;
    /** The windows as the check ran on them */
    map: Map<string, OpenRange[]>;
    /** The clock, with its check up to the long run; with the whole check once `holdsOf` has made it */
    result: BlueprintGenerationResult;
    /** Whether it holds up to the long run */
    holds_to_long_run: boolean;
    /**
     * The check up to the long run, which `holdsOf` finishes: what it reads of it (the check and the run's result), never the long
     * run's stock, which is of the length of the window cycle times its window cycles for every machine and inserter. Left out once
     * `holdsOf` has finished it, and where the clock does not hold to the long run, which nothing finishes.
     */
    check_to_long_run: Pick<AsBuiltRun, "result" | "check"> | undefined;
    /** Whether it holds as built (its whole check); undefined until `holdsOf` asks */
    holds?: boolean;
    wake_ups: number | null;
    loss?: DisturbanceTrialVerdict | null;
    /** Where it does not hold a tick either way (`marginFailureOf`), or null where it does */
    margin?: MarginFailure | null;
    /** Its verdict with the copies (`verdictWithCopies`), null where it does not hold as a whole; undefined until asked */
    with_copies?: VerdictWithCopies | null;
}

/** How a part is shown in the log */
const partName = (part: CoordinatedSourcesPart): string => part.alternative_id ?? part.name;

/** A part whose windows the per-branch clock does not take, and why */
export interface NotAdmittedPart {
    part: string;
    why: string;
}

/** A reason a per-branch clock is not listed, with the parts not taken after it, where a part was not */
export function withNotAdmitted(reason: string, not_admitted: readonly NotAdmittedPart[]): string {
    return not_admitted.length === 0 ? reason : `${reason.replace(/\.$/, "")}. ${notAdmittedNote(not_admitted)}`;
}

function notAdmittedNote(not_admitted: readonly NotAdmittedPart[]): string {
    return `Not taken: ${not_admitted.map(it => `${it.part} (${it.why})`).join("; ")}.`;
}

/** Why a clock that was checked up to its long run does not hold there: "does not hold its first window cycle on 168 ticks: 320 of 384 items" */
function notHeldOf(trial: Trial, shared_ticks: number): string {
    const as_built = trial.result.stability_check.as_built;
    if (as_built === undefined) return `was not checked as built on ${shared_ticks} ticks`;
    const items = `${Number(as_built.actual_output_items.toFixed(3))} of ${trial.result.stability_check.expected_output_items} items`;
    if (as_built.first_check_failed === true) return `does not hold its first window cycle on ${shared_ticks} ticks: ${items}`;
    if (as_built.failed_pickup_phases !== undefined) return `does not hold from another pickup phase on ${shared_ticks} ticks: ${items}`;
    return `does not hold to the long run on ${shared_ticks} ticks: ${items}`;
}

/** What a check up to the long run found of a clock that does not hold there, as the fields of a reason */
function notHeldFields(trial: Trial): { check: string; items: number | null; expected_items: number | null } {
    const as_built = trial.result.stability_check.as_built;
    if (as_built === undefined) return { check: "not_checked", items: null, expected_items: null };
    return { check: as_built.first_check_failed === true ? "first_window_cycle" : as_built.failed_pickup_phases !== undefined ? "pickup_phase" : "long_run",
        items: Number(as_built.actual_output_items.toFixed(3)), expected_items: trial.result.stability_check.expected_output_items };
}

/**
 * The plan the composed clocks run on: the config with the recommended clock's output swings, cycles and fractional swings; where its
 * window cycle is not the shared one, planned again with the cycles that make it so
 */
function sharedPlan(config: Config, recommended: CoordinatedSourcesPart): UnclockedRun {
    const plan = recommended.plan ?? {};
    const planned = (lcm?: number) => {
        const overrides: PlanningOverrides = { ...config.overrides, derive_clock_windows: false,
            ...(plan.terminal_swing_count !== undefined && { terminal_swing_count: plan.terminal_swing_count }),
            ...(lcm !== undefined && { lcm }) };
        return unclockedRun({ ...config, overrides }, { logger: quiet, fractional_swings: plan.fractional_swings, equal_output_shares: plan.equal_output_shares });
    };
    let made = planned(plan.lcm);
    const window_cycle_ticks = recommended.window_cycle_ticks;
    if (made.run.duration.ticks !== window_cycle_ticks && planningPeriodOf(config) === undefined) {
        const cycles = window_cycle_ticks / (made.run.duration.ticks / made.run.recipe_lcm);
        if (Number.isInteger(cycles) && cycles >= 1) made = planned(cycles);
    }
    if (made.run.duration.ticks !== window_cycle_ticks) refuse(`the build plans on ${made.run.duration.ticks} ticks, not the recommended clock's ${window_cycle_ticks}`,
        reasonOf("plans_on_other_window_cycle", { planned_ticks: made.run.duration.ticks, recommended_ticks: window_cycle_ticks }));
    return made;
}

/** The per-branch clock of a build from its parts (see CoordinatedSourcesNotApplicable above) */
export function coordinatedSourcesClock(
    config: Config,
    input: CoordinatedSourcesInput,
    options: GenerateClockOptions = {},
    /** Given the parts whose windows are not taken, and why, once that is known: before the clock is composed or refused */
    on_admission?: (not_admitted: readonly NotAdmittedPart[]) => void,
): BlueprintGenerationResult {
    const logger = options.logger ?? defaultLogger;
    const recommended = input.parts.find(part => part.alternative_id === input.recommended_id);
    if (recommended === undefined) refuse(`the recommended clock ${input.recommended_id} is not among the clocks made for the build`, reasonOf("recommended_not_a_part"));
    const shared_ticks = recommended.window_cycle_ticks;
    // the parts of one fractional window cycle compose as they are, but the selection they make there is not yet
    // recorded in the game
    if (!Number.isInteger(shared_ticks)) refuse(`not offered on a fractional window cycle (${shared_ticks} ticks)`,
        reasonOf("window_cycle_not_whole", { window_cycle_ticks: shared_ticks }));
    const made = sharedPlan(config, recommended);
    if (made.run.duration.exact_ticks && made.run.duration.exact_ticks.denominator !== 1) refuse(`not offered on a fractional window cycle (${shared_ticks} ticks)`,
        reasonOf("window_cycle_not_whole", { window_cycle_ticks: shared_ticks }));
    const registry = made.run.entity_registry;
    const inserters: GroupedInserter[] = registry.getAll().filter(Entity.isInserter)
        .map(it => ({ id: it.entity_id.id, source: it.source.entity_id.id, sink: it.sink.entity_id.id }));
    const lean: GenerateClockOptions = { logger: quiet, verify_as_built: true, loop_windows: false, modulo_blueprint: false, fuel_consumption_view: false };

    const trials = new Map<string, Trial>();
    const trialOf = (windows: SerializableClockWindows, left_open: ReadonlyMap<string, AlwaysOnReason>): Trial => {
        const key = partKey({ window_cycle_ticks: shared_ticks, windows });
        const known = trials.get(key);
        if (known !== undefined) return known;
        const map = new Map(Object.entries(windows).map(([id, ranges]) => [id, ranges.map(range => OpenRange.from(range.start, range.end))] as const));
        let check_to_long_run: Trial["check_to_long_run"];
        const result = finishedClock(made, map, [], lean, left_open, undefined, { through: "long-run", on_as_built: run => { check_to_long_run = { result: run.result, check: run.check }; } });
        const as_built = result.stability_check.as_built;
        const holds_to_long_run = as_built?.holds === true;
        const trial: Trial = { windows, map, result, holds_to_long_run, check_to_long_run: holds_to_long_run ? check_to_long_run : undefined,
            wake_ups: as_built?.wake_ups?.wake_ups_per_minute ?? null };
        trials.set(key, trial);
        return trial;
    };
    // the whole check of a composed clock, made once: the check run through gives the same (completedClockCheck)
    const holdsOf = (trial: Trial): boolean => {
        if (trial.holds === undefined) {
            if (!trial.holds_to_long_run || trial.check_to_long_run === undefined) trial.holds = trial.holds_to_long_run;
            else {
                const check = completedClockCheck(made, trial.map, trial.check_to_long_run).check;
                trial.result = { ...trial.result, stability_check: { ...trial.result.stability_check, holds: check.holds, as_built: check } };
                trial.holds = check.holds;
                trial.check_to_long_run = undefined;
            }
        }
        return trial.holds;
    };
    // an alternative that is not stable gives windows where it holds on one copy: the composition is judged as a whole
    const fits = (part: CoordinatedSourcesPart) => Number.isInteger(part.window_cycle_ticks) && Number.isInteger(shared_ticks / part.window_cycle_ticks)
        && (part === recommended || part.alternative_id === undefined || part.verdict === "stable" || part.holds === true);
    // the windows the clock has beside its inserters' (drills), from the recommended clock
    const fixed = Object.fromEntries(Object.entries(tiledWindows(recommended.windows, recommended.window_cycle_ticks, shared_ticks))
        .filter(([id]) => !inserters.some(it => it.id === id)));
    // the clock of a choice of each group among the choices of the groups given
    const composeOf = (of: readonly PartGroup[], choice: ReadonlyMap<string, number>): { windows: SerializableClockWindows; left_open: Map<string, AlwaysOnReason> } => {
        const windows: SerializableClockWindows = { ...fixed };
        const left_open = new Map<string, AlwaysOnReason>();
        for (const group of of) {
            const chosen = group.choices[choice.get(group.source)!];
            for (const [id, ranges] of Object.entries(chosen.windows)) {
                if (ranges !== null) { windows[id] = ranges; continue; }
                const reason = chosen.parts.map(part => part.always_on?.[id]).find(it => it !== undefined);
                if (reason !== undefined) left_open.set(id, reason);
            }
        }
        return { windows, left_open };
    };

    // the parts whose windows are not taken, with why, in the order of the parts
    const refused = new Map<CoordinatedSourcesPart, string>();
    // the same, as the codes the log gives
    const refused_reasons = new Map<CoordinatedSourcesPart, MakerReason[]>();
    const candidates = input.parts.filter(part => {
        if (part === recommended) return false;
        const divides = Number.isInteger(part.window_cycle_ticks) && Number.isInteger(shared_ticks / part.window_cycle_ticks);
        const why = !divides
            ? `its window cycle of ${part.window_cycle_ticks} ticks does not divide the shared one of ${shared_ticks}`
            : !fits(part) ? `it is ${part.verdict}` : undefined;
        if (why !== undefined) {
            refused.set(part, why);
            refused_reasons.set(part, [!divides ? reasonOf("cycle_does_not_divide", { part_window_cycle_ticks: part.window_cycle_ticks, shared_window_cycle_ticks: shared_ticks })
                : reasonOf("not_stable", { verdict: part.verdict })]);
        }
        return why === undefined;
    });
    // a part gives windows where its own clock on the shared window cycle was counted as built: one of that window cycle counted already (its own
    // check), any other counted here, once, where it gives a group a choice the parts before it do not
    const given = new Set(partGroups(inserters, [recommended], shared_ticks).map(group => `${group.source}|${JSON.stringify(group.choices[0].windows)}`));
    let counted_here = 0;
    // a part without a count, one source at a time: the sources whose windows it gives
    const taken_for = new Map<CoordinatedSourcesPart, string[]>();
    let tried_alone = 0;
    const admitted = candidates.filter(part => {
        const own = partGroups(inserters, [part], shared_ticks).map(group => `${group.source}|${JSON.stringify(group.choices[0].windows)}`);
        if (own.every(key => given.has(key))) return false;
        let counted = part.counted === true && part.window_cycle_ticks === shared_ticks;
        let why = "the long run of its own clock was not counted";
        let why_reason = reasonOf("not_counted");
        if (!counted && part.counted !== false) {
            counted_here++;
            const windows = tiledWindows(part.windows, part.window_cycle_ticks, shared_ticks);
            const trial = trialOf(windows, leftOpenOf(part, inserters, windows));
            counted = trial.result.stability_check.as_built?.wake_ups !== undefined;
            why = `its clock ${notHeldOf(trial, shared_ticks)}`;
            why_reason = reasonOf("does_not_hold_alone", { source: null, ...notHeldFields(trial) });
        }
        if (counted) {
            own.forEach(key => given.add(key));
            return true;
        }
        // each source it gives new windows, alone: today's recommended clock with only that source's windows taken from the part
        const pair = partGroups(inserters, [recommended, part], shared_ticks);
        const sources: string[] = [];
        const failed: string[] = [];
        const failed_reasons: MakerReason[] = [];
        for (const group of pair) {
            const key = group.choices.length < 2 ? undefined : `${group.source}|${JSON.stringify(group.choices[1].windows)}`;
            if (key === undefined || given.has(key)) continue;
            tried_alone++;
            const { windows, left_open } = composeOf(pair, new Map(pair.map(it => [it.source, it === group ? 1 : 0])));
            const trial = trialOf(windows, left_open);
            if (trial.holds_to_long_run) {
                given.add(key);
                sources.push(group.source);
            } else {
                failed.push(`with only its windows for ${group.source}, the recommended clock ${notHeldOf(trial, shared_ticks)}`);
                failed_reasons.push(reasonOf("does_not_hold_alone", { source: group.source, ...notHeldFields(trial) }));
            }
        }
        if (sources.length > 0) taken_for.set(part, sources);
        if (failed.length > 0) {
            refused.set(part, [why, ...failed, ...(sources.length > 0 ? [`its windows are taken for ${sources.join(", ")}`] : [])].join("; "));
            refused_reasons.set(part, [why_reason, ...failed_reasons]);
        }
        return false;
    });
    const not_admitted = input.parts.filter(part => refused.has(part)).map(part => ({ part: partName(part), why: refused.get(part)! }));
    on_admission?.(not_admitted);
    if (makerLogOn()) {
        for (const part of input.parts) {
            const sources = taken_for.get(part) ?? [];
            if (part === recommended) partEvent(part, "recommended");
            else if (refused.has(part)) partEvent(part, "refused", { reasons: refused_reasons.get(part) ?? [], sources });
            else partEvent(part, admitted.includes(part) ? "admitted" : "no_new_windows", { sources });
        }
    }
    if (not_admitted.length > 0) logger.log(`Coordinated Sources: ${notAdmittedNote(not_admitted)}`);
    const taking = candidates.filter(part => admitted.includes(part) || taken_for.has(part));
    const groups = partGroups(inserters, [recommended, ...taking], shared_ticks, (part, source) => taken_for.get(part)?.includes(source) ?? true);
    const choosing = groups.filter(group => group.choices.length > 1);
    logger.log(`Coordinated Sources: the clocks ${[recommended, ...taking].map(part => `${partName(part)} (${part.window_cycle_ticks} ticks`
        + `${taken_for.has(part) ? `, for ${taken_for.get(part)!.join(", ")} alone` : ""})`).join(", ")}`);
    logger.log(`Coordinated Sources: ${taking.length + 1} clocks on ${shared_ticks} ticks (${counted_here} counted here, ${tried_alone} sources tried alone), `
        + `${groups.length} groups of inserters, ${choosing.length} with a choice: ${choosing.map(group => `${group.source} ${group.choices.length}`).join(", ") || "none"}`);
    if (choosing.length === 0) refuse("no source has another choice than the recommended clock's", reasonOf("no_source_has_choice"));

    const compose = (choice: ReadonlyMap<string, number>) => composeOf(groups, choice);
    const trialOfChoice = (choice: ReadonlyMap<string, number>): Trial => {
        const { windows, left_open } = compose(choice);
        return trialOf(windows, left_open);
    };
    const deadlock_risk = sharedItemDeadlockRisks(registry).length > 0;
    // the disturbance trials of a composition on one copy, asked on the build's config as the listing asks for the clock it lists: one key
    // from both sides (disturbanceTrialKey), so that the listing's trials of the clock made are the maker's. The plan's config would carry
    // the recommended clock's cycles (`overrides.lcm`), which the key keeps on a build with inserters outside the plan.
    const lossOf = (trial: Trial): DisturbanceTrialVerdict | null => {
        if (trial.loss === undefined) trial.loss = disturbanceTrialVerdictOf(config, trial.result, quiet).disturbance_trial;
        return trial.loss;
    };
    const marginOf = (trial: Trial): MarginFailure | null => {
        if (trial.margin === undefined) {
            trial.margin = marginFailureOf(made, new Map(Object.entries(trial.windows).map(([id, ranges]) =>
                [id, ranges.map(range => OpenRange.from(range.start, range.end))] as const)), shared_ticks);
        }
        return trial.margin;
    };
    // each judged composition once for each outcome, as the log gives it: the clock of each source, its window cycle and its wakeups on one copy
    const logged = new Set<string>();
    const compositionEvent = (choice: ReadonlyMap<string, number>, trial: Trial, outcome: string, reason: MakerReason | null, final = false): void => {
        if (!makerLogOn() || [...choice.values()].every(index => index === 0)) return;
        const key = `${JSON.stringify([...choice])}|${outcome}|${final}`;
        if (logged.has(key)) return;
        logged.add(key);
        emitMakerLog(() => ({ event: "composition", outcome, final, window_cycle_ticks: shared_ticks, wake_ups: trial.wake_ups,
            parts: Object.fromEntries(groups.map(group => [group.source, partName(group.choices[choice.get(group.source)!].parts[0])])),
            reason }));
    };

    // the verdict with the copies of a composition that holds as a whole, made once a composition, as the listing judges the clock it
    // lists (copies-verdict.ts): on the build's config with the clock's output swings, the clock's own windows and its expected items,
    // so that the run memo's keys are the listing's and the listing's judgement of the clock made is no second run
    // The keys keep the order of the windows' members. The recommended clock composed is the recommended clock, which the listing judges
    // on its own windows: its members are put in the recommended clock's order, so that its judgement is a hit too.
    const recommended_windows = tiledWindows(recommended.windows, recommended.window_cycle_ticks, shared_ticks);
    const recommended_key = partKey({ window_cycle_ticks: shared_ticks, windows: recommended_windows });
    const judgedWindowsOf = (trial: Trial): SerializableClockWindows => {
        const windows = trial.result.clock_windows;
        if (partKey({ window_cycle_ticks: shared_ticks, windows: trial.windows }) !== recommended_key) return windows;
        const order = Object.keys(recommended_windows).filter(id => id in windows);
        return Object.fromEntries([...order, ...Object.keys(windows).filter(id => !(id in recommended_windows))].map(id => [id, windows[id]]));
    };
    const copiesVerdictOf = (trial: Trial): VerdictWithCopies | null => {
        if (trial.with_copies === undefined) {
            const clock = { config: { ...config, overrides: { ...config.overrides, terminal_swing_count: trial.result.used_terminal_swing_count } },
                windows: judgedWindowsOf(trial), window_cycle_ticks: shared_ticks, expected_output_items: trial.result.stability_check.expected_output_items };
            // the maker's own judgement, in the scope of its own for the observer of the lane checks (lane-check-observer.ts)
            trial.with_copies = withLaneCheckScope("internal", () => {
                const made = !holdsOf(trial) ? null : verdictWithCopies(clock, () => lossOf(trial)?.survives === true,
                    config.overrides?.disturbance_trials_on_copies !== false, "Coordinated Sources", quiet);
                noteMakerCopiesVerdict("Coordinated Sources", clock, made, quiet);
                return made;
            });
        }
        return trial.with_copies;
    };
    const holdsWithCopies = (trial: Trial): boolean => copiesVerdictOf(trial)?.holds === true;
    const copiesReasonOf = (trial: Trial): MakerReason => reasonOf("does_not_hold_with_copies",
        { check: (copiesVerdictOf(trial)?.lane_check.losses.length ?? 0) > 0 ? "shared_lanes" : "loss_trials" });

    // the judge of the local choice; with the copies, a composition is taken, or kept as the current choice, only where it also holds with
    // the copies, and a clock that does not is no result. A composition whose loss trial on one copy fails is passed as before, unjudged.
    const judgeOf = (with_copies: boolean): LocalChoiceJudge => {
        const judged = (choice: ReadonlyMap<string, number>, trial: Trial): boolean => {
            if (!with_copies || holdsWithCopies(trial)) return true;
            compositionEvent(choice, trial, "dropped", copiesReasonOf(trial));
            return false;
        };
        return {
            wakeUpsOf: choice => {
                const trial = trialOfChoice(choice);
                if (!trial.holds_to_long_run) compositionEvent(choice, trial, "dropped", reasonOf("does_not_hold", { stage: "long_run" }));
                return trial.holds_to_long_run ? trial.wake_ups : null;
            },
            // the current choice where it holds as a whole; another where it also holds a tick either way and gets back from every loss (on a
            // build with a deadlock risk the losses do not decide), else where its losses could not be tried
            takes: (choice, current) => {
                const trial = trialOfChoice(choice);
                if (!holdsOf(trial)) { compositionEvent(choice, trial, "dropped", reasonOf("does_not_hold", { stage: "whole_check" })); return "passed"; }
                if (current) return judged(choice, trial) ? "taken" : "passed";
                const margin = marginOf(trial);
                if (margin !== null) { compositionEvent(choice, trial, "dropped", marginReasonOf(margin)); return "passed"; }
                const loss = deadlock_risk ? undefined : lossOf(trial);
                if (deadlock_risk || loss?.survives === true) {
                    if (!judged(choice, trial)) return "passed";
                    compositionEvent(choice, trial, "taken", null);
                    return "taken";
                }
                if (loss === null && !judged(choice, trial)) return "passed";
                compositionEvent(choice, trial, loss === null ? "untried" : "dropped", reasonOf("loss_trial_one_copy", { tried: loss !== null }));
                return loss === null ? "untried" : "passed";
            },
            refusal: choice => {
                const { windows, left_open } = compose(choice);
                if (partKey({ window_cycle_ticks: shared_ticks, windows }) === recommended_key) return "the local choice keeps the recommended clock";
                const trial = trialOf(windows, left_open);
                const margin = marginOf(trial);
                if (margin !== null) compositionEvent(choice, trial, "dropped", marginReasonOf(margin), true);
                if (margin === null && with_copies && !holdsWithCopies(trial)) return "the composed clock does not hold with the copies";
                return margin === null ? null : `the composed clock: ${marginText(margin)}`;
            },
            refusalReason: choice => {
                const { windows, left_open } = compose(choice);
                if (partKey({ window_cycle_ticks: shared_ticks, windows }) === recommended_key) return reasonOf("keeps_recommended_clock");
                const trial = trialOf(windows, left_open);
                const margin = marginOf(trial);
                if (margin === null && with_copies && !holdsWithCopies(trial)) return copiesReasonOf(trial);
                return margin === null ? null : marginReasonOf(margin);
            },
        };
    };
    const starts = localChoiceStarts(inserters, groups, recommended, candidates, shared_ticks);
    // the end of the local choice on one copy is judged with the copies; where it does not hold, the local choice runs again with them
    const endHolds = (choice: ReadonlyMap<string, number>): boolean => {
        const trial = trialOfChoice(choice);
        if (holdsWithCopies(trial)) return true;
        compositionEvent(choice, trial, "dropped", copiesReasonOf(trial));
        return false;
    };
    const { start, choice: current } = localChoiceWithCopies(groups, starts, { one_copy: judgeOf(false), with_copies: judgeOf(true) }, endHolds, logger);
    const { windows, left_open } = compose(current);
    const map = new Map(Object.entries(windows).map(([id, ranges]) => [id, ranges.map(range => OpenRange.from(range.start, range.end))] as const));
    logger.log(`Coordinated Sources: ${starts.length > 1 ? `from ${partName(start.part)}, ` : ""}`
        + `${groups.map(group => `${group.source} from ${partName(group.choices[current.get(group.source)!].parts[0])}`).join(", ")}; `
        + `${trials.size} clocks simulated`);
    const metered = new Set<string>();
    for (const group of groups) {
        for (const part of group.choices[current.get(group.source)!].parts) {
            for (const id of part.metered_takers ?? []) if (group.inserters.includes(id)) metered.add(id);
        }
    }
    const finish = { ...options, loop_windows: false as const };
    let service: ReturnType<typeof meteredOutputWindows> | undefined;
    // the input step reads the stock of the check that made the clock the output step leaves (`composed`)
    let inputs: ReturnType<typeof meteredInputWindows> | undefined;
    let composed = windows;
    let result = finishedClock(made, map, [], finish, left_open, undefined, metered.size === 0 ? {} : {
        on_as_built: run => {
            service = meteredOutputWindows(made, windows, metered, run);
            inputs = meteredInputWindows(made, windows, metered, run);
        },
    });
    let output_decisions: NonNullable<BlueprintGenerationResult["metered_output_windows"]> | undefined;
    if (service) {
        const { changes, decisions } = service;
        if (Object.keys(changes).length > 0) {
            const trial = trialOf({ ...windows, ...changes }, left_open);
            if (holdsOf(trial) && marginOf(trial) === null && lossOf(trial)?.survives === true && holdsWithCopies(trial)) {
                composed = trial.windows;
                result = finishedClock(made, trial.map, [], finish, left_open, undefined, {
                    on_as_built: run => { inputs = meteredInputWindows(made, composed, metered, run); },
                });
            } else {
                for (const id of Object.keys(changes)) decisions[id] = { kind: "retained", reason: "joint_check_failed" };
            }
        }
        output_decisions = decisions;
    }
    // the proposal the input step takes, which the stagger step's clock carries
    let inputs_taken: InputWindowProposal | null = null;
    if (inputs) {
        const { proposals, decisions, witnesses } = inputs;
        if (proposals.length > 0) {
            // the clock the output step leaves with a proposal's windows; with none, that clock itself
            const trialWith = (changes: SerializableClockWindows) => trialOf({ ...composed, ...changes }, left_open);
            const judge: InputWindowJudge = {
                longRun: changes => {
                    const trial = trialWith(changes);
                    return { holds: trial.holds_to_long_run, wake_ups: trial.wake_ups,
                        stage: trial.holds_to_long_run ? null : notHeldFields(trial).check as InputJointStage };
                },
                // the whole check the output step asks, part by part
                wholeCheck: changes => {
                    const trial = trialWith(changes);
                    if (!holdsOf(trial)) return "whole_check";
                    if (marginOf(trial) !== null) return "margin";
                    if (lossOf(trial)?.survives !== true) return "loss";
                    return holdsWithCopies(trial) ? null : "copies";
                },
                recovery: changes => {
                    const trial = trialWith(changes);
                    return { one_copy: lossOf(trial)?.recovered_after_window_cycles ?? null,
                        copies: copiesVerdictOf(trial)?.copies_trial?.recovered_after_window_cycles ?? null };
                },
            };
            const choice = chooseInputWindows(proposals, witnesses, judge);
            Object.assign(decisions, choice.decisions);
            inputs_taken = choice.taken;
            if (choice.taken !== null) result = finishedClock(made, trialWith(choice.taken.changes).map, [], finish, left_open);
        }
        result = { ...result, metered_input_windows: decisions };
    }
    if (output_decisions) result = { ...result, metered_output_windows: output_decisions };
    // the judge of the clock `base` with a proposal's windows, with the gates of the input step: the stagger step and the copy step ask it
    const judgeOn = (base: SerializableClockWindows): InputWindowJudge => {
        const trialWith = (changes: SerializableClockWindows) => trialOf({ ...base, ...changes }, left_open);
        return {
            longRun: changes => {
                const trial = trialWith(changes);
                return { holds: trial.holds_to_long_run, wake_ups: trial.wake_ups,
                    stage: trial.holds_to_long_run ? null : notHeldFields(trial).check as InputJointStage };
            },
            wholeCheck: changes => {
                const trial = trialWith(changes);
                if (!holdsOf(trial)) return "whole_check";
                if (marginOf(trial) !== null) return "margin";
                if (lossOf(trial)?.survives !== true) return "loss";
                return holdsWithCopies(trial) ? null : "copies";
            },
            recovery: changes => {
                const trial = trialWith(changes);
                return { one_copy: lossOf(trial)?.recovered_after_window_cycles ?? null,
                    copies: copiesVerdictOf(trial)?.copies_trial?.recovered_after_window_cycles ?? null };
            },
        };
    };
    // the stagger step: a belt-fed window that inputs share, moved to each machine's turn, on the clock the input step leaves
    const left: SerializableClockWindows = { ...composed, ...inputs_taken?.changes };
    let staggered = left;
    // inside a repeated group's generation (region-lift.ts): the step judges each proposal on the clock lifted onto the whole build,
    // with recovery by the worse of the two readings, and it also proposes what a group planned alone can give (RegionStaggerOptions)
    const region = currentRegionScope();
    const region_judge = region === undefined || metered.size === 0 ? null : regionJudgeOf(region, made, left_open);
    let clusters: SerializableClockWindows = {};
    if (region_judge !== null && result.metered_input_windows !== undefined) {
        // the inputs the input step left already bounded, observed as that step observes an input with no window: their windows
        // opened on the clock it leaves, each one's main cluster
        const bounded = Object.entries(result.metered_input_windows).filter(([, decision]) => decision.kind === "already_bounded").map(([id]) => id);
        if (bounded.length > 0) {
            const opened: SerializableClockWindows = { ...left, ...Object.fromEntries(bounded.map(id => [id, [{ start: 0, end: made.run.duration.ticks - 1 }]])) };
            const opened_map = new Map(Object.entries(opened).map(([id, ranges]) => [id, ranges.map(range => OpenRange.from(range.start, range.end))] as const));
            let seen: ReturnType<typeof meteredInputWindows> | undefined;
            finishedClock(made, opened_map, [], finish, left_open, undefined, { on_as_built: run => { seen = meteredInputWindows(made, opened, metered, run); } });
            const main = seen?.proposals.find(proposal => proposal.form === "main_cluster");
            if (main !== undefined) clusters = Object.fromEntries(bounded.filter(id => main.changes[id] !== undefined).map(id => [id, main.changes[id]]));
        }
    }
    const staggers = metered.size === 0 ? null : staggeredInputWindows(made, left, metered, output_decisions ?? {}, region_judge === null ? undefined : { clusters });
    if (staggers) {
        // each group judged against the clock the group before leaves, with the gates of the input step
        const { clock, decisions } = region_judge === null ? chooseStaggeredGroups(staggers.groups, left, judgeOn)
            : chooseStaggeredGroups(staggers.groups, left, region_judge, "worse_of_two", (belt, outcomes) => {
                for (const outcome of outcomes) {
                    const reason = outcome.decision?.kind === "retained" ? outcome.decision.reason : null;
                    region!.stagger_log.push({ window_cycle_ticks: made.run.duration.ticks, belt, reference: outcome.reference,
                        wake_ups: outcome.cost === Infinity ? null : outcome.cost / 1000,
                        outcome: outcome.taken ? "taken" : outcome.decision === null ? "not_reached" : "retained", reason,
                        ...(outcome.decision?.kind === "retained" && outcome.decision.reason === "joint_check_failed" && { stage: outcome.decision.stage }),
                        ...(outcome.recovery !== undefined && { recovery: outcome.recovery }) });
                }
            });
        if (clock !== left) {
            const { metered_input_windows, metered_output_windows } = result;
            result = { ...finishedClock(made, trialOf(clock, left_open).map, [], finish, left_open),
                ...(metered_input_windows && { metered_input_windows }), ...(metered_output_windows && { metered_output_windows }) };
        }
        staggered = clock;
        result = { ...result, staggered_input_windows: { ...staggers.decisions, ...decisions } };
    }
    // the copy step: where parts of the build are copies of one another, one region's windows on every copy, on the clock the stagger step leaves
    const open = new Set([...left_open.keys(), ...made.run.always_enabled_by_config, ...made.run.inserter_clocks.keys()]);
    const copies = regionCopies(config, staggered, shared_ticks, metered, open);
    if (copies) {
        const { clock, decisions } = chooseRegionCopies(copies, staggered, shared_ticks, inserters.map(it => it.id), judgeOn);
        if (clock !== staggered) {
            const { metered_input_windows, metered_output_windows, staggered_input_windows } = result;
            result = { ...finishedClock(made, trialOf(clock, left_open).map, [], finish, left_open),
                ...(metered_input_windows && { metered_input_windows }), ...(metered_output_windows && { metered_output_windows }),
                ...(staggered_input_windows && { staggered_input_windows }) };
        }
        result = { ...result, region_copies: decisions };
    }
    return { ...result, coordinated_sources: { parts: Object.fromEntries(groups.map(group => [group.source, partName(group.choices[current.get(group.source)!].parts[0])])),
        sources: sourceControlsOf(groups, current, result.always_on_reasons ?? {}, logger, itemLabel(config.setpoint.item)) } };
}

/**
 * The per-branch clock on the window cycle of each clock of `input.window_cycle_ids` in turn (the recommended clock's alone where
 * there are none), each composed around its own clock: `make` is given the input with that clock as the recommended one and gives
 * what is listed of it, or null. The clock listed is the one `first` puts first of those made (by its index in them), of equals
 * the earlier window cycle's; `index` is its window cycle's place. Null where none is made.
 */
export function onWindowCycles<T>(
    input: CoordinatedSourcesInput,
    make: (around: CoordinatedSourcesInput, index: number) => T | null,
    first: (made: readonly T[]) => number,
): { made: T; index: number } | null {
    const made: { made: T; index: number }[] = [];
    (input.window_cycle_ids ?? [input.recommended_id]).forEach((id, index) => {
        const it = make({ recommended_id: id, parts: input.parts }, index);
        if (it !== null) made.push({ made: it, index });
    });
    return made.length === 0 ? null : made[first(made.map(it => it.made))];
}

/** A start of the local choice: the clock it starts from, and the choice of each group that has that clock's windows */
export interface LocalChoiceStart {
    part: CoordinatedSourcesPart;
    choice: ReadonlyMap<string, number>;
}

/** What the local choice reads of a composed clock, by the choice of each group */
export interface LocalChoiceJudge {
    /** Its wakeups a minute where it holds up to the long run (the check that counts them), else null */
    wakeUpsOf(choice: ReadonlyMap<string, number>): number | null;
    /**
     * Where its turn comes in the ranking, whether a group's choice is taken: "untried" where it would be taken but its losses could
     * not be tried (taken where no other is), "passed" where it is not taken
     */
    takes(choice: ReadonlyMap<string, number>, current: boolean): "taken" | "untried" | "passed";
    /** Why the clock a start ends on is not the per-branch clock (it is the recommended clock, or fails the margin), else null */
    refusal(choice: ReadonlyMap<string, number>): string | null;
    /** The same reason as a code, for the maker log; read only where `refusal` gave one */
    refusalReason?(choice: ReadonlyMap<string, number>): MakerReason | null;
}

/**
 * The environment variable that starts the local choice from every stable part, not only from those that tie the recommended clock
 * ("1" turns it on; off where it is not set). It changes what the generator makes, so `scripts/blast/key.py` keys it.
 */
export const SEARCH_FROM_EVERY_START_VARIABLE = "CLOCK_SEARCH_FROM_EVERY_START";

/** Whether the switch is on; read where the starts are made, so a test sets it for one generation */
function searchesFromEveryStart(): boolean {
    return typeof process !== "undefined" && process.env?.[SEARCH_FROM_EVERY_START_VARIABLE] === "1";
}

/**
 * The starts of the local choice: the recommended clock (every group at its first choice), then each stable part whose wakeups a
 * minute tie the recommended clock's as the selection compares them (`costKey`), in the order of the parts, where every group has
 * its windows and it is another start than those before it. With the switch on (`searchesFromEveryStart`), every stable part is a
 * start, tied or not
 */
export function localChoiceStarts(
    inserters: readonly GroupedInserter[],
    groups: readonly PartGroup[],
    recommended: CoordinatedSourcesPart,
    parts: readonly CoordinatedSourcesPart[],
    shared_ticks: number,
): LocalChoiceStart[] {
    const starts: LocalChoiceStart[] = [{ part: recommended, choice: new Map(groups.map(group => [group.source, 0])) }];
    const wake_ups = recommended.wake_ups_per_minute;
    if (wake_ups === undefined || wake_ups === null) return starts;
    const keys = new Set([JSON.stringify([...starts[0].choice])]);
    const from_every_start = searchesFromEveryStart();
    for (const part of parts) {
        const own_wake_ups = part.wake_ups_per_minute;
        if (part === recommended || part.alternative_id === undefined || part.verdict !== "stable" || own_wake_ups === undefined
            || own_wake_ups === null
            || (!from_every_start && costKey({ wake_ups_per_minute: own_wake_ups }) !== costKey({ wake_ups_per_minute: wake_ups }))) continue;
        const own = partGroups(inserters, [part], shared_ticks);
        const choice = new Map(groups.map((group, index) => [group.source,
            group.choices.findIndex(it => JSON.stringify(it.windows) === JSON.stringify(own[index].choices[0].windows))]));
        const key = JSON.stringify([...choice]);
        if ([...choice.values()].includes(-1) || keys.has(key)) continue;
        keys.add(key);
        starts.push({ part, choice });
    }
    return starts;
}

/**
 * The local choice from one start: the groups in turn, each with every choice it has and the other groups as they are, ranked by
 * the wakeups of the whole clock (to a thousandth), the current choice first on a tie; passes until nothing changes
 */
function localChoice(choosing: readonly PartGroup[], start: LocalChoiceStart, judge: LocalChoiceJudge, logger: Logger, from: string): Map<string, number> {
    const current = new Map(start.choice);
    for (let pass = 0; pass < COORDINATED_SOURCES_MAX_PASSES; pass++) {
        let changed = false;
        for (const group of choosing) {
            const at = current.get(group.source)!;
            const choiceOf = (index: number) => new Map(current).set(group.source, index);
            const tried = group.choices.map((_, index) => ({ index, wake_ups: judge.wakeUpsOf(choiceOf(index)) }));
            // ranked by the check up to the long run; one that does not hold its whole check is passed over where its turn comes,
            // so the clocks read are those that hold, in the same order, and no clock ranked after the one taken is checked further
            const ranked = tried.filter(it => it.wake_ups !== null)
                .sort((a, b) => Math.round(a.wake_ups! * 1000) - Math.round(b.wake_ups! * 1000)
                    || (a.index === at ? -1 : b.index === at ? 1 : 0) || a.index - b.index);
            // the current choice stays where it ranks first
            let taken: number | undefined;
            let untried: number | undefined;
            for (const it of ranked) {
                const verdict = judge.takes(choiceOf(it.index), it.index === at);
                if (verdict === "taken") { taken = it.index; break; }
                if (verdict === "untried") untried ??= it.index;
            }
            taken ??= untried;
            if (taken !== undefined && taken !== at) {
                current.set(group.source, taken);
                changed = true;
                logger.log(`Coordinated Sources${from}, pass ${pass + 1}: ${group.source} takes ${partName(group.choices[taken].parts[0])} `
                    + `(${tried[taken].wake_ups} wakeups a minute)`);
            }
        }
        if (!changed) break;
    }
    return current;
}

/**
 * The local choice from every start (`localChoiceStarts`): the clock is the result with the fewest wakeups a minute (`costKey`),
 * of equals the one of the start listed first (the recommended clock's). A start other than the recommended clock's gives no result
 * where it takes no move; a result the judge refuses gives none. Throws CoordinatedSourcesNotApplicable where no start gives one,
 * with the recommended clock's start's reason.
 */
export function localChoiceFromStarts(
    groups: readonly PartGroup[],
    starts: readonly LocalChoiceStart[],
    judge: LocalChoiceJudge,
    logger: Logger,
): { start: LocalChoiceStart; choice: Map<string, number> } {
    const choosing = groups.filter(group => group.choices.length > 1);
    let best: { start: LocalChoiceStart; choice: Map<string, number>; cost: number } | undefined;
    let reason: string | undefined;
    let reason_code: MakerReason | undefined;
    for (const start of starts) {
        if (start !== starts[0]) {
            logger.log(`Coordinated Sources: also from ${partName(start.part)}, whose wakeups a minute tie the recommended clock's (${start.part.wake_ups_per_minute})`);
        }
        const choice = localChoice(choosing, start, judge, logger, starts.length > 1 ? `, from ${partName(start.part)}` : "");
        if (start !== starts[0] && [...choice].every(([source, index]) => start.choice.get(source) === index)) continue;
        const refusal = judge.refusal(choice);
        if (refusal !== null) {
            if (reason === undefined) { reason = refusal; reason_code = judge.refusalReason?.(choice) ?? reasonOf("other"); }
            continue;
        }
        const cost = costKey({ wake_ups_per_minute: judge.wakeUpsOf(choice) });
        if (best === undefined || cost < best.cost) best = { start, choice, cost };
    }
    if (best === undefined) refuse(reason ?? "the local choice keeps the recommended clock", reason_code ?? reasonOf("keeps_recommended_clock"));
    return { start: best.start, choice: best.choice };
}

/**
 * The local choice with the copies, end first: the local choice from every start on one copy (`localChoiceFromStarts` with
 * `judges.one_copy`), then its end judged with the copies (`endHolds`). The end is the clock it makes; where every start is refused,
 * the end the recommended clock's start was refused on (the recommended clock itself, or a composition that fails its margin). Where
 * the end holds with the copies, the outcome of the first local choice stands, the clock or the refusal. Where it does not, the local
 * choice runs again from the same starts with `judges.with_copies`, which takes, or keeps as the current choice, only a composition that
 * holds with the copies, and its outcome is the result.
 */
export function localChoiceWithCopies(
    groups: readonly PartGroup[],
    starts: readonly LocalChoiceStart[],
    judges: { one_copy: LocalChoiceJudge; with_copies: LocalChoiceJudge },
    endHolds: (choice: ReadonlyMap<string, number>) => boolean,
    logger: Logger,
): { start: LocalChoiceStart; choice: Map<string, number> } {
    let first_refused: Map<string, number> | undefined;
    const one_copy: LocalChoiceJudge = { ...judges.one_copy, refusal: choice => {
        const refusal = judges.one_copy.refusal(choice);
        if (refusal !== null) first_refused ??= new Map(choice);
        return refusal;
    } };
    let made: { start: LocalChoiceStart; choice: Map<string, number> } | undefined;
    let refused: unknown;
    try {
        made = localChoiceFromStarts(groups, starts, one_copy, logger);
    } catch (error) {
        if (!(error instanceof CoordinatedSourcesNotApplicable)) throw error;
        refused = error;
    }
    const end = made?.choice ?? first_refused;
    if (end === undefined || endHolds(end)) {
        if (made === undefined) throw refused;
        return made;
    }
    logger.log("Coordinated Sources: the clock does not hold with the copies; the local choice runs again with them");
    return localChoiceFromStarts(groups, starts, judges.with_copies, logger);
}

/** The inserters a part leaves always enabled, with its reasons */
function leftOpenOf(part: CoordinatedSourcesPart, inserters: readonly GroupedInserter[], windows: SerializableClockWindows): Map<string, AlwaysOnReason> {
    return new Map(inserters.flatMap(it => {
        const reason = windows[it.id]?.length ? undefined : part.always_on?.[it.id];
        return reason === undefined ? [] : [[it.id, reason] as const];
    }));
}
