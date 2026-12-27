import type { Config } from "../../config";
import { costKey } from "../search";
import type { SerializableClockWindows } from "../clock/clock";
import type { BlueprintGenerationResult, GenerateClockOptions } from "../plan/unclocked-run-types";
import { reasonOf, type MakerReason } from "../run-log/maker-log";
import { compositionTrials, countOf } from "./composition-trials";
import { groupedInsertersOf, partName, sharedPlan, sourceAssembly, type PartGroup } from "./coordinated-sources-groups";
import { partKey, type CoordinatedSourcesPart } from "./coordinated-sources-parts";
import { finishedComposition } from "./finished-composition";
import { marginReasonOf } from "./round-robin-polling";

/** The settings of the end with one source on another of its settings, and the wakeups a minute the search counted for that */
export interface SourceNeighbour {
    source: string;
    /** The place of the other setting among those of the source */
    setting: number;
    /** Null where it did not hold the long run that counts them; absent where the search did not count it */
    wake_ups?: number | null;
}

/**
 * The settings the search of Coordinated Sources ended on, whether or not their clock was listed. Plain data: the page sends it from
 * the worker that searched to the one that tries the neighbours, so that no search runs twice.
 */
export interface SourcesEnd {
    /** The clock the search composed around, which gives the plan and the windows of the drills */
    recommended: CoordinatedSourcesPart;
    /** The settings of each source. Their windows are here, so their parts are kept without windows */
    groups: PartGroup[];
    /** The place of the setting each source ended on */
    choice: Record<string, number>;
    /** In the order of the sources, then of their settings */
    neighbours: SourceNeighbour[];
}

/** The end as plain data; `knownCountOf` gives what the search counted for a choice, or undefined */
export function sourcesEndOf(recommended: CoordinatedSourcesPart, groups: readonly PartGroup[], choice: ReadonlyMap<string, number>,
    knownCountOf: (choice: ReadonlyMap<string, number>) => number | null | undefined): SourcesEnd {
    const neighbours = groups.flatMap(({ source, choices }) => choices.flatMap((_, setting): SourceNeighbour[] => {
        if (setting === choice.get(source)) return [];
        const wake_ups = knownCountOf(new Map(choice).set(source, setting));
        return [{ source, setting, ...(wake_ups !== undefined && { wake_ups }) }];
    }));
    return { recommended, choice: Object.fromEntries(choice), neighbours,
        groups: groups.map(group => ({ ...group, choices: group.choices.map(it => ({ ...it,
            parts: it.parts.map(({ name, alternative_id, strategy, window_cycle_ticks, always_on, metered_takers }) =>
                ({ name, alternative_id, strategy, window_cycle_ticks, always_on, ...(metered_takers && { metered_takers }), windows: {} })) })) })) };
}

/** How many neighbours of the end are tried */
export const NEIGHBOURS_TRIED = 2;

/** The neighbours with the fewest wakeups a minute, of equals the first; `count` counts one the search did not */
export function lowestNeighbours(end: SourcesEnd, count: (neighbour: SourceNeighbour) => number | null): (SourceNeighbour & { wake_ups: number })[] {
    return end.neighbours.flatMap(it => {
        const wake_ups = it.wake_ups === undefined ? count(it) : it.wake_ups;
        return wake_ups === null ? [] : [{ ...it, wake_ups }];
    }).sort((a, b) => costKey({ wake_ups_per_minute: a.wake_ups }) - costKey({ wake_ups_per_minute: b.wake_ups })).slice(0, NEIGHBOURS_TRIED);
}

/** The end or one of its neighbours, as a composition to check */
export interface EndComposition {
    /** Null for the end itself */
    source: string | null;
    /** The clock that gives the source its setting */
    part: string | null;
    /** Its wakeups a minute before its windows are shortened, null where they are not counted */
    count: () => number | null;
    /** Whether it is the clock of these windows */
    is: (clock: { window_cycle_ticks: number; clock_windows: SerializableClockWindows }) => boolean;
    /** Why the search would not take it, or null */
    refusal: () => MakerReason | null;
    make: () => BlueprintGenerationResult;
}

/**
 * The compositions of an end on its plan, which is planned again here: the end is all that is known of the search. `options` are those
 * the clocks are made with.
 */
export function endCompositions(config: Config, end: SourcesEnd, options: GenerateClockOptions): { neighbours: () => EndComposition[]; itself: () => EndComposition } {
    const { recommended, groups } = end;
    const made = sharedPlan(config, recommended);
    const trials = compositionTrials(config, made, recommended);
    const inserters = groupedInsertersOf(made.run.entity_registry);
    const composeOf = sourceAssembly(inserters, recommended, recommended.window_cycle_ticks);
    const compositionOf = (changed: SourceNeighbour | null): EndComposition => {
        const choice = new Map(groups.map(({ source }) => [source, source === changed?.source ? changed.setting : end.choice[source]]));
        const composition = composeOf(groups, choice);
        const { windows, left_open } = composition;
        const trial = () => trials.trialOf(windows, left_open);
        let clock: BlueprintGenerationResult | undefined;
        const make = () => clock ??= finishedComposition({ config, made, trials, groups, inserters }, choice, composition, options);
        const refusal = (): MakerReason | null => {
            if (!trials.holdsOf(trial())) return reasonOf("does_not_hold", { stage: "whole_check" });
            const margin = trials.marginOf(trial());
            if (margin !== null) return marginReasonOf(margin);
            // on a build with a deadlock risk the losses do not decide, and losses that could not be tried refuse nothing
            if (!trials.deadlock_risk && trials.lossOf(trial())?.survives === false) return reasonOf("loss_trial_one_copy", { tried: true });
            return trials.holdsWithCopies(trial()) ? null : trials.copiesReasonOf(trial());
        };
        return {
            source: changed?.source ?? null,
            part: changed === null ? null : partName(groups.find(it => it.source === changed.source)!.choices[changed.setting].parts[0]),
            count: () => changed?.wake_ups === undefined ? countOf(trial()) : changed.wake_ups,
            // the clock made may hold other windows than the composition gives it, such as those the steps after the search move
            is: ({ window_cycle_ticks, clock_windows }) => {
                const key = partKey({ window_cycle_ticks, windows: clock_windows });
                const same = (own: SerializableClockWindows) => partKey({ window_cycle_ticks: recommended.window_cycle_ticks, windows: own }) === key;
                return same(windows) || (refusal() === null && same(make().clock_windows));
            },
            refusal,
            make,
        };
    };
    return {
        neighbours: () => lowestNeighbours(end, it => compositionOf(it).count()).map(compositionOf),
        itself: () => compositionOf(null),
    };
}
