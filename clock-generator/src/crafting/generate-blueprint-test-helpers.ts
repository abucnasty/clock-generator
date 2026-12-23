import { loadConfigFromFile } from "../config/loader";
import type { Config } from "../config/schema";
import { EntityId } from "../entities";
import { createEntityRegistryFromConfig } from "./sequence/config-registry";
import { routesOfResult } from "./enable-control-router";
import { clockedByConfig } from "./plan/unclocked-run-helpers";
import { planClockAlternatives, runClockAlternativeTask } from "./alternatives-plan";
import type { GenerateClockOptions } from "./plan/unclocked-run-types";
import { type BlueprintGenerationResult } from "./plan/unclocked-run-types";
import { type ClockAlternative, type ClockAlternativesResult } from "./alternatives-types";
import { OutputCyclePlan } from "./sequence/cycle/output-cycle";
import { TargetProductionRate } from "./target-production-rate";
import { fraction } from "../data-types/fraction";
import { checkedLanesOf } from "./checked-lanes";
import { findTopologyOf } from "./find-topology";
import { eachRun, findFailedClause, type FindFailedClause } from "./search";
import type { CopiesTrialVerdict } from "./shared-lane-trial";

/** A logger for the generations whose log the test does not read */
export const quiet = { log() { }, warn() { }, error() { }, debug() { } };

/**
 * Find's failed clause (`findFailedClause`) for a stable clock of the config whose one-copy trial recovers and whose shared
 * lanes hold, with this verdict of the copies: undefined where Find takes the clock
 */
export function findClauseWithCopies(config: Config, on_copies: CopiesTrialVerdict, window_cycle_ticks: number): FindFailedClause | undefined {
    const checked_lanes = checkedLanesOf({ config, holds: true, judged_config: { judged_config_sha256: "0".repeat(64) }, window_cycle_ticks, copies_trial: on_copies,
        judged: { simulated: true, fast_check_passes: true, longer_run: false, losses: [], lanes: on_copies.lanes } });
    const disturbance_trial = { survives: true, broken_by: [], recovered_after_window_cycles: 2, on_copies };
    return findFailedClause({
        id: "takt_batches_observed", verdict: "stable",
        ranking: { meets_target_rate: true, rate_off_target: 0, holds_expected_output: true, wake_ups_per_minute: null, window_count: 10 },
        assessment: { holds: true, items_per_second: 2, wake_ups_per_minute: null, disturbance_trial, start_dependence: null },
        ...(checked_lanes !== null && { checked_lanes }),
    }, findTopologyOf(config));
}

/** The reason of each clock that has a cause on the shared lanes, by its id: its code and counts, or "none" */
export const reasonsOf = (result: ClockAlternativesResult) => Object.fromEntries(result.alternatives.filter(it => it.checked_lanes?.cause)
    .map(it => [it.id, it.checked_lanes!.cause!.reason ?? "none"]));

/**
 * Where the swings of a clock's cause, window cycle by window cycle (`cause.swings`), do not add up to the counts the cause
 * carries, by its id: each count that differs, as "<what>: <count> != <sum>", by copy (the headline and the cause part's
 * counts by what stopped them) and by inserter (`where`). Empty where every count is the sum. A lane cause with a cause part
 * has its swings, and one without has none; a cause at a full join has them.
 */
export function swingSumsOf(result: ClockAlternativesResult): Record<string, string[]> {
    const out: Record<string, string[]> = {};
    for (const clock of result.alternatives) {
        const cause = clock.checked_lanes?.cause;
        if (!cause) continue;
        const off: string[] = [];
        const same = (what: string, count: number, sum: number) => { if (count !== sum) off.push(`${what}: ${count} != ${sum}`); };
        const swings = cause.swings;
        if (cause.kind === "lane") {
            same("swings given", cause.cause === null ? 0 : 1, swings === undefined ? 0 : 1);
            if (swings?.kind === "lane") {
                const aloneOf = (row: typeof swings.rows[number], window_cycle: number) => typeof row.swings_per_window_cycle === "number"
                    ? row.swings_per_window_cycle : row.swings_per_window_cycle[window_cycle - 1];
                for (const row of swings.rows) {
                    for (const it of row.missed) {
                        if (!(it.missed >= 1 && it.missed <= aloneOf(row, it.window_cycle))) off.push(`copy ${row.copy} inserter ${row.inserter_id} window cycle ${it.window_cycle}: ${it.missed} missed`);
                    }
                }
                for (const part of cause.cause!.data.copies) {
                    const of_copy = swings.rows.filter(it => it.copy === part.copy).flatMap(it => it.missed);
                    const count = (test: (it: typeof of_copy[number]) => boolean) => of_copy.filter(test).reduce((sum, it) => sum + it.missed, 0);
                    same(`copy ${part.copy} missed`, part.missed!, count(() => true));
                    same(`copy ${part.copy} headline`, cause.headline.data.copies.find(it => it.copy === part.copy)!.missed, count(() => true));
                    same(`copy ${part.copy} lane_empty`, part.lane_empty!, count(it => it.lane_empty));
                    same(`copy ${part.copy} gap_from_copy_before`, part.gap_from_copy_before!, count(it => it.cause === "gap" || it.cause === "both"));
                    same(`copy ${part.copy} machine_full`, part.machine_full!, count(it => it.cause === "full" || it.cause === "both"));
                    same(`copy ${part.copy} both`, part.both!, count(it => it.lane_empty && (it.cause === "full" || it.cause === "both")));
                    same(`copy ${part.copy} neither`, part.neither!, count(it => !it.lane_empty && (it.cause === "gap" || it.cause === "neither")));
                }
                for (const taker of cause.where.data.takers.filter(it => cause.cause!.data.copies.some(part => part.copy === it.copy))) {
                    const row = swings.rows.find(it => it.copy === taker.copy && it.inserter_id === taker.inserter_id);
                    if (row === undefined) { off.push(`copy ${taker.copy} inserter ${taker.inserter_id}: no row`); continue; }
                    same(`copy ${taker.copy} inserter ${taker.inserter_id} missed`, taker.missed, row.missed.reduce((sum, it) => sum + it.missed, 0));
                    same(`copy ${taker.copy} inserter ${taker.inserter_id} swings`, taker.swings,
                        Array.from({ length: row.window_cycles }, (_, i) => aloneOf(row, i + 1)).reduce((sum, it) => sum + it, 0));
                }
                same("rows", cause.where.data.takers.filter(it => cause.cause!.data.copies.some(part => part.copy === it.copy)).length, swings.rows.length);
            }
        } else {
            same("swings given", 1, swings?.kind === "join" ? 1 : 0);
            if (swings?.kind === "join") {
                for (const copy of cause.headline.data.copies) {
                    const of_copy = swings.copies.find(it => it.copy === copy.copy);
                    if (of_copy === undefined) { off.push(`copy ${copy.copy}: no output swings`); continue; }
                    same(`copy ${copy.copy} swings`, copy.swings, Math.round(of_copy.gives * of_copy.window_cycles));
                    same(`copy ${copy.copy} made`, copy.swings - copy.missed, of_copy.made.reduce((sum, it) => sum + it, 0));
                    same(`copy ${copy.copy} missed`, copy.missed, of_copy.made.reduce((sum, it) => sum + Math.max(0, of_copy.gives - it), 0));
                }
            }
        }
        out[clock.id] = off;
    }
    return out;
}

export const SEARCH_MAKERS =["derived", "uneven-output", "shifted-swings", "full-hand"];
export const SEARCH_LABELS = ["Time-Study Windows", "Moved Output Swing", "Phase-Shifted Batch", "Pitch Pickups"];
export const alternativeMakersOf = (generated: ClockAlternativesResult) => generated.alternatives.map(alternative => alternative.maker);
export const selectedAlternativeOf = (generated: ClockAlternativesResult) => generated.alternatives[generated.selected_index];

/**
 * The config with the four searches asked for (`overrides.search_for_fewer_wake_ups`): for a test of a search's clock
 * on a sample where a clock made without a search is stable, so that the searches would not run
 */
export const withSearches = (config: Config): Config =>
    ({ ...config, overrides: { ...config.overrides, search_for_fewer_wake_ups: true } });

/**
 * The config without what it states about the lanes its copies share: no `setpoint.copy_offset`, no belt's
 * `flow_direction`, and an infinite end on each lane that is not an export lane in place of the `lane_end` it states. The
 * engine then takes a spacing of its own, lanes that flow on past the copies, and items that move either way along them. For a test whose case is a lane that flows on, on a sample that
 * states its lanes end.
 */
export function withoutSharedLaneFacts(config: Config): Config {
    const { copy_offset: _copy_offset, ...setpoint } = config.setpoint;
    return {
        ...config,
        setpoint,
        belts: config.belts.map(({ flow_direction: _flow_direction, ...belt }) => ({
            ...belt,
            lanes: belt.lanes.map(({ lane_end: _lane_end, ...lane }) =>
                "consumption_per_second" in lane && lane.consumption_per_second !== undefined ? lane : { ...lane, lane_end: { kind: "infinite" } }) as typeof belt.lanes,
        })),
    };
}

/**
 * The clock as the "Euclidean Swings" alternative would have made it: its cycle plan made again at its output swings
 * a cycle with fractional swings asked for, which the checks of the clock read (`fractionalSwingsOf`)
 */
export function plannedFractionally(planned_on: Config, made: BlueprintGenerationResult): BlueprintGenerationResult {
    const count = made.used_terminal_swing_count;
    const output_cycle_plan = OutputCyclePlan.create(TargetProductionRate.fromConfig(planned_on.setpoint),
        createEntityRegistryFromConfig(planned_on), planned_on, fraction(count), { ...planned_on.overrides, terminal_swing_count: count }, undefined, true);
    return { ...made, output_cycle_plan };
}

/**
 * The production science sample with the two pickups of its input belt made one inserter with two filters, and the packs
 * put onto that belt: the build whose input inserter has a fractional hand count (3/2 swings a cycle) when fractional
 * swings are on. Built from the sample, with no override.
 */
export const productionScienceSharedPickup = (config: Config): Config => {
    const [output_belt, input_belt] = config.belts;
    const pickups = config.inserters.filter(inserter => inserter.source.type === "belt" && inserter.source.id === input_belt.id);
    const [first, ...others] = pickups;
    const merged = { ...first, filters: pickups.flatMap(inserter => inserter.filters ?? []) };
    return {
        ...config,
        belts: [input_belt],
        inserters: config.inserters
            .filter(inserter => !others.includes(inserter))
            .map(inserter => inserter === first ? merged
                : inserter.sink.type === "belt" && inserter.sink.id === output_belt.id ? { ...inserter, sink: { ...inserter.sink, id: input_belt.id } } : inserter),
    };
};

/**
 * The clocks of the build's plan and of the tasks named, each checked as a generation checks it, with none ranked or selected: for a
 * test of what a clock is, where the choice between the clocks is not the case
 */
export function clocksOfTasks(config: Config, task_ids: readonly string[] = [], options: GenerateClockOptions = { logger: quiet }): ClockAlternative[] {
    const { primary, context } = planClockAlternatives(config, options);
    return [...eachRun([primary, ...task_ids.map(id => runClockAlternativeTask(config, context, id, options))])].flatMap(run => run.alternatives);
}

export interface RocketFuelSample {
    config: Config;
    alternatives: ClockAlternative[];
    alternative: (id: string) => ClockAlternative;
    /** Items an inserter moves in the planned window cycle */
    moved: (inserter_id: string) => number;
    window_cycle_ticks: number;
    jelly_inserter_ids: string[];
    output_inserter_ids: string[];
    jellynut_inserter_id: string;
    bioflux_inserter_ids: string[];
}

/** What the rocket fuel samples have in common: two rocket fuel biochambers fed jelly by one jellynut biochamber */
export const rocketFuelSample = async (source: string | Config, task_ids: readonly string[]): Promise<RocketFuelSample> => {
    const config = typeof source === "string" ? await loadConfigFromFile(source) : source;
    const ids = (matches: (inserter: Config["inserters"][number]) => boolean) =>
        config.inserters.filter(matches).map(inserter => EntityId.forInserter(inserter.id!).id);
    const alternatives = clocksOfTasks(config, task_ids);
    const alternative = (id: string) => alternatives.find(a => a.maker === id)!;
    const moved = (inserter_id: string): number => alternative("planned-belt-slack").result.serializable_transfer_history.entities
        .find(entity => entity.entity_id === inserter_id)!.transfers.reduce((sum, t) => sum + t.amount, 0);
    return {
        config,
        alternatives,
        alternative,
        moved,
        window_cycle_ticks: alternative("planned-belt-slack").result.simulation_duration.ticks,
        jelly_inserter_ids: ids(it => it.source.type === "machine" && it.sink.type === "machine"),
        output_inserter_ids: ids(it => it.source.type === "machine" && it.sink.type === "belt" && it.source.id !== 2),
        // belt 1 carries bioflux and jellynut: machine 2 takes the jellynut, the rocket fuel machines the bioflux
        jellynut_inserter_id: ids(it => it.source.type === "belt" && it.source.id === 1 && it.sink.id === 2)[0],
        bioflux_inserter_ids: ids(it => it.source.type === "belt" && it.source.id === 1 && it.sink.id !== 2),
    };
};

/**
 * Where the routes of the clock's inserters and drills break (see routesOfResult): one always on with no reason has no route, one
 * that has windows (or a clock of its own) has a reason too, a reason names an entity the build does not have:
 * "swings-2: inserter:2 is always on with no reason", "planned: drill:1 has a reason and is not always on". Empty when every
 * inserter and drill has exactly one route and the clock's reasons are its Lefts.
 */
export function entityRouteProblems(config: Config, result: BlueprintGenerationResult, label: string): string[] {
    return routesOfResult(createEntityRegistryFromConfig(config), result, clockedByConfig(config)).problems.map(problem => `${label}: ${problem}`);
}

/** The problems of every alternative of a generation (see entityRouteProblems) */
export const entityRouteProblemsOf = (config: Config, generated: Pick<ClockAlternativesResult, "alternatives">): string[] =>
    generated.alternatives.flatMap(alternative => entityRouteProblems(config, alternative.result, alternative.id));
