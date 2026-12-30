import { planningPeriodOf, type PlanningOverrides } from '../../config/planning-period';
import type { Config } from '../../config';
import type { Logger } from '../../common/logger';
import { itemLabel } from '../../data/item-ref';
import { compareEntityKeys, Entity, type ReadableEntityRegistry } from '../../entities';
import type { OpenRange } from '../../data-types';
import { EntityRouteError, type AlwaysOnReason, type AlwaysOnReasons } from '../clock/enable-control-router';
import type { SerializableClockWindows } from '../clock/clock';
import { BlueprintGenerationResult } from '../plan/unclocked-run-types';
import { UnclockedRun, unclockedRun } from '../plan/unclocked-run-build';
import type { AsBuiltRun } from '../trial/trial-as-built';
import type { DisturbanceTrialVerdict } from '../trial/disturbance-trial';
import type { MarginFailure } from './finished-clock';
import type { CoordinatedSourcesPart } from './coordinated-sources-parts';
import type { EnableControl, SourceControl } from '../clock/strategy-catalog';
import { CodedError, reasonOf, type MakerReason } from '../run-log/maker-log';
import type { VerdictWithCopies } from '../shared-lanes/copies-verdict';

/**
 * The per-branch clock: each part of the build gets the windows of the clock that fits it, all on one shared
 * window cycle, the window cycle of today's recommended clock. Below, "the recommended clock" is the clock it is composed around:
 * it is composed so on the window cycles of the best two clocks (`onWindowCycles`, `windowCycleClocksOf`), each time around that cycle's clock.
 *
 * - **Parts:** every clock the other makers built for the build (`CoordinatedSourcesPart`): the stable alternatives, every way of the grouped
 * hands construction (whether its clock holds as a whole or not), the per-hand shape of every way that guards takers, and the alternatives
 * that hold on one copy but are not stable (the copies on a shared lane, or a disturbance trial, make them so). A part
 * gives windows where its window cycle divides the shared one (its windows repeated) and its own clock's long run was counted as built.
 * - **One source at a time:** a part with no count gives the windows of one group where today's recommended clock with only that group's
 * windows taken from the part holds to the long run, the check that counts its wakeups (`trialOf`); each group is tried once, where
 * the part gives it windows no part before it gave. That is at most one long run for each group of each part without a count.
 * - **Groups:** the inserters that take from one source entity. A group takes the windows of all its inserters from one part, and
 * an inserter that part leaves always enabled stays so. No window is made that no part makes.
 * - **The local choice:** from today's recommended clock, the groups in turn from the output upstream, each with every choice it
 * has and the other groups as they are, ranked by the wakeups of the whole clock as built from the judged start; passes until
 * nothing changes. The clocks that hold are ranked by fewest wakeups (to a thousandth), the current choice first on a tie, and
 * the backpressure losses are tried in that order: the first that gets back from every loss is taken (`bestHolding` of
 * round-robin-polling.ts). No product over the groups is searched, and nothing is ranked by a prediction.
 * - **The starts:** the local choice also starts from each stable clock among the parts whose wakeups a minute tie the recommended
 * clock's as the selection compares them (`costKey`), every group on that clock's windows (`localChoiceStarts`). The clock is the
 * result with the fewest wakeups, of equals the recommended clock's start's (`localChoiceFromStarts`).
 * - **With the copies:** the end of the local choice is judged with the copies, as the listing judges a clock (`verdictWithCopies`); where
 * it does not hold with them, the local choice runs again and takes only compositions that do (`localChoiceWithCopies`).
 * - **The clock** is then checked as a whole: the one-tick margin here (`holdsWithMargin`), and the checks of every alternative
 * where it is listed (as built from every start, every loss).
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


export function refuse(message: string, reason: MakerReason): never {
    throw new CoordinatedSourcesNotApplicable(message, reason);
}


export const quiet: Logger = { log: () => { }, info: () => { }, warn: () => { }, error: () => { }, debug: () => { } } as unknown as Logger;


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

export function groupedInsertersOf(registry: ReadableEntityRegistry): GroupedInserter[] {
    return registry.getAll().filter(Entity.isInserter).map(it => ({ id: it.entity_id.id, source: it.source.entity_id.id, sink: it.sink.entity_id.id }));
}


/**
 * The groups in the order the local choice takes them: from the output upstream, by the fewest hops from a group's source to an
 * entity nothing is taken from (the output), then by the source (`compareEntityKeys`)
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
    return [...sinks.keys()].sort((a, b) => hopsOf(a, []) - hopsOf(b, []) || compareEntityKeys(a, b));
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


/** Bind the fixed windows once. Both admission probes and final choices yield only unverified controls.
 * Groups have already been tiled to shared_ticks by partGroups. Preserve their order for the trial keys.
 */
export function sourceAssembly(inserters: readonly GroupedInserter[], recommended: CoordinatedSourcesPart, shared_ticks: number) {
    // the windows the clock has beside its inserters' (drills), from the recommended clock
    const fixed = Object.fromEntries(Object.entries(tiledWindows(recommended.windows, recommended.window_cycle_ticks, shared_ticks))
        .filter(([id]) => !inserters.some(it => it.id === id)));
    // the clock of a choice of each group among the choices of the groups given
    return (of: readonly PartGroup[], choice: ReadonlyMap<string, number>) => {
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
        return { window_cycle_ticks: shared_ticks, windows, left_open };
    };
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


/** The clock of a choice of each group, with the clock and the strategy each source has from it */
export function withSources(config: Config, result: BlueprintGenerationResult, groups: readonly PartGroup[], chosen: ReadonlyMap<string, number>, logger: Logger): BlueprintGenerationResult {
    return { ...result, coordinated_sources: { parts: Object.fromEntries(groups.map(group => [group.source, partName(group.choices[chosen.get(group.source)!].parts[0])])),
        sources: sourceControlsOf(groups, chosen, result.always_on_reasons ?? {}, logger, itemLabel(config.setpoint.item)) } };
}


/**
 * What a composed clock was found to do: its clock, whether it holds as built, its wakeups a minute. Its check is made up to the
 * long run, which counts the wakeups; the start phases, which only find that it does not hold, are
 * made where the local choice reads whether it holds (`holdsOf`).
 */
export interface Trial {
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
export const partName = (part: CoordinatedSourcesPart): string => part.alternative_id ?? part.name;


/** A part whose windows the per-branch clock does not take, and why */
export interface NotAdmittedPart {
    part: string;
    why: string;
}


/** A reason a per-branch clock is not listed, with the parts not taken after it, where a part was not */
export function withNotAdmitted(reason: string, not_admitted: readonly NotAdmittedPart[]): string {
    return not_admitted.length === 0 ? reason : `${reason.replace(/\.$/, "")}. ${notAdmittedNote(not_admitted)}`;
}


export function notAdmittedNote(not_admitted: readonly NotAdmittedPart[]): string {
    return `Not taken: ${not_admitted.map(it => `${it.part} (${it.why})`).join("; ")}.`;
}


/** Why a clock that was checked up to its long run does not hold there: "does not hold its first window cycle on 168 ticks: 320 of 384 items" */
export function notHeldOf(trial: Trial, shared_ticks: number): string {
    const as_built = trial.result.stability_check.as_built;
    if (as_built === undefined) return `was not checked as built on ${shared_ticks} ticks`;
    const items = `${Number(as_built.actual_output_items.toFixed(3))} of ${trial.result.stability_check.expected_output_items} items`;
    if (as_built.first_check_failed === true) return `does not hold its first period on ${shared_ticks} ticks: ${items}`;
    if (as_built.failed_pickup_phases !== undefined) return `does not hold from another pickup phase on ${shared_ticks} ticks: ${items}`;
    return `does not hold to the long run on ${shared_ticks} ticks: ${items}`;
}


/** What a check up to the long run found of a clock that does not hold there, as the fields of a reason */
export function notHeldFields(trial: Trial): { check: string; items: number | null; expected_items: number | null } {
    const as_built = trial.result.stability_check.as_built;
    if (as_built === undefined) return { check: "not_checked", items: null, expected_items: null };
    return { check: as_built.first_check_failed === true ? "first_window_cycle" : as_built.failed_pickup_phases !== undefined ? "pickup_phase" : "long_run",
        items: Number(as_built.actual_output_items.toFixed(3)), expected_items: trial.result.stability_check.expected_output_items };
}


/**
 * The plan the composed clocks run on: the config with the recommended clock's output swings, cycles and fractional swings; where its
 * window cycle is not the shared one, planned again with the cycles that make it so
 */
export function sharedPlan(config: Config, recommended: CoordinatedSourcesPart): UnclockedRun {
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
