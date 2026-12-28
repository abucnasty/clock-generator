import { sameItem, type ItemRef } from '../../data/item-ref';
import type { OutputLinesStatus } from '../plan/core-result';
import type { Config } from '../../config/schema';
import type { Logger } from '../../common/logger';
import { recipeForItemTransfers } from '../../config/output-transfer';
import { withoutOutsideSupply } from '../../config/outside-supply';
import { fraction } from '../../data-types/fraction';
import { dropLoadOnLane, heaviestLoad, laneLoads } from '../../config/lane-capacity-validator';
import { isEitherLaneBelt } from '../../entities/inserter/inserter';
import { carriedItemsOf, laneFactsOfConfig } from '../../entities/traits/build-traits';
import { withByProductLanes } from '../../config/by-product-lanes';
import { beltLaneFactsOf, LaneEnd, LaneSharing } from '../../entities/traits/lane-facts';
import type { LaneRole } from '../../entities/traits/lane-role';
import { fractionOf, Ratio } from '../../entities/traits/ratio';
import { buildToNameOf } from '../names/build-names';
import { capitalized, inserterNameInText, lanesInSentence, listedInText, textWords, theName, type BuildToName } from '../names/entity-name';
import { figure } from './other-clocks';
import { takenTogether } from './shared-lane-lanes';
import type { CopiesTrialVerdict, JudgedKeyUnavailable } from './shared-lane-trial';
import type { MissedInWindowCycle, MissedSwingStops, SharedLaneLoss, CopiesMade, RateJudgeOpenCase } from './shared-lane-verdict-types';
import type { SharedLaneCheckRead } from '../assessment';
import type { LaneRowLayout } from './shared-lane-model';
import type { FlowDirection } from './shared-lane-layout';
import type { JudgedConfigHash } from './judged-config-hash';

/**
 * What a result says was checked on each lane the copies of a build share: the lanes of the build (`buildLanesOf`), and for
 * each clock its rows, its line and, for a clock that is not stable on a shared lane, the parts of the cause
 * (`checkedLanesOf`). Every figure comes from the runs a generation makes: the check of the shared lanes
 * (shared-lane-verdict.ts). A cause is written only where the run of the copies shows it; a loss is said in swings missed.
 */

/** Where the end of a lane comes from: the lane states it, an export lane, or the lane's role */
export type LaneEndGivenBy = "lane" | "export" | "role";


/** One lane of the build, as the result lists it once */
export interface BuildLane {
    belt_id: number;
    lane: 1 | 2;
    /** The lane's item, or null for an empty lane */
    item: ItemRef | null;
    role: LaneRole | null;
    end: LaneEnd["kind"];
    /** Whether the config states the end (on the lane, as an export lane) or the lane's role gives it */
    end_given_by: LaneEndGivenBy;
    sharing: LaneSharing;
    /** Items a second entering the lane at its upstream end */
    supply_rate: number;
    /** Whether the lane states no supply rate, so that its supply rate is its capacity */
    supply_rate_by_default: boolean;
    /** Items a second the lane carries */
    capacity: number;
}


/** What the copies do together on a lane: take or drop, items a second, over the lanes the figure is for */
export interface LaneTogether {
    kind: "take" | "drop";
    items_per_second: number;
    /** The lanes of the belt the figure is over: one lane, or both where a take or drop can use either */
    lanes: number[];
    /** For a drop: items a second those lanes carry */
    carries_per_second?: number;
}


/** A copy and its swings missed of the swings it makes alone (or that its target needs, at a full join) */
export interface CopyMissed {
    copy: number;
    missed: number;
    swings: number;
}


/** The state of a row (a closed list) */
export type CheckedLaneState =
    | { kind: "holds"; output_line_waits?: number; not_the_cause: boolean; steady_run_only: boolean; join_waits?: { copy: number; held_hands: number; hands: number }[] }
    | { kind: "short"; copies: CopyMissed[] }
    | { kind: "join_full"; copies: (CopyMissed & { held_hands: number; hands: number })[] }
    | { kind: "takes_less"; copies: (CopyMissed & { without_output_belt?: CopyMissed })[] }
    | { kind: "rate_fits"; drop_per_second: number; carries_per_second: number }
    | { kind: "not_checked"; reason: LaneNotCheckedReason }
    | { kind: "not_run"; reason: Extract<LaneNotCheckedReason, { code: "one_copy_does_not_hold" }> };


/**
 * Why a lane was not checked or not run with the copies, as a code (a closed list) with the numbers its sentence uses (the
 * row's sentence is `laneNotCheckedText`; the page has the same words):
 * - `one_copy_does_not_hold`: the clock does not hold its output on one copy, so the copies are not run;
 * - `drop_rate_unknown`: the build's drop rate onto a plain output lane is not known;
 * - `drops_more_than_lane_carries`: the copies together drop more onto a plain output lane than it carries;
 * - `build_drops_onto_belt`: the build drops items onto the belt, and the check does not run those drops;
 * - `check_stopped`: the check of the shared lanes stopped with an error, whose message is kept as it is;
 * - `missing_feature`: the simulator does not run the check of the shared lanes yet (the loss's code `missing_feature`): a
 *   feature the generator does not have; the refusal's message is kept as it is;
 * - `output_belt_not_run`: the output belt is run only with a lane the copies take from, and none is run;
 * - `output_belt_not_modelled`: the config states an output belt that the simulator cannot run (`outputBeltsNotRun`), so the
 *   check leaves it out;
 * - `lane_not_in_model`: the check of the shared lanes does not run the lane;
 * - `taker_spacing_unknown`: in a build of one copy, the inserters that take from the lane do not all have positions, so
 *   the distance between them is not known and the lane is not run with them together (`takerSpacingUnknown`).
 */
export type LaneNotCheckedReason =
    | { code: "taker_spacing_unknown" }
    | { code: "one_copy_does_not_hold" }
    | { code: "drop_rate_unknown" }
    | { code: "drops_more_than_lane_carries"; data: { copies: number } }
    | { code: "build_drops_onto_belt" }
    | { code: "check_stopped"; data: { message: string } }
    | { code: "missing_feature"; data: { message: string } }
    | { code: "output_belt_not_run" }
    | { code: "output_belt_not_modelled" }
    | { code: "lane_not_in_model" };


/** One row of a clock: one lane the copies share. Its item, role, end and supply are the build's (`BuildLane`). */
export interface CheckedLaneRow {
    belt_id: number;
    lane: 1 | 2;
    together: LaneTogether | null;
    state: CheckedLaneState;
    /** The state's short label */
    label: string;
    /** The state's one sentence */
    sentence: string;
    /**
     * "Copy spacing assumed": the lane's check ran the copies at a step between them that the config does not give (no
     * `copy_offset`), and `step_tiles` is the step between neighbouring copies, in tiles along the copy direction, that the
     * layout of that run used. Only on a row whose lane is in `assumedCopySpacings` and whose check ran (`holds`, `short`
     * or `takes_less` on a lane the check runs); absent otherwise. It changes no state, reason or verdict.
     */
    copy_spacing_assumed?: { step_tiles: number };
    /** The state as a closed code (`rowStatusOf`): what a reader that does not read the state's kinds compares */
    status: CheckedLaneRowStatus;
    /**
     * The SHA-256 of what the check of the shared lanes judged (judged-config-hash.ts): two rows with the same hash ran the same
     * check. Absent where its key cannot be built, and then `judged_config_unavailable` says why.
     */
    judged_config_sha256?: string;
    /** Why the row has no `judged_config_sha256`: building the key of its check threw, or the key holds a value it cannot write */
    judged_config_unavailable?: JudgedKeyUnavailable;
    /** Which runs the row's state comes from (`CheckedLaneProvenance`) */
    provenance: CheckedLaneProvenance;
    /**
     * How the lane was laid out in each run of the copies that ran it, with each copy's takers in the order of the flow: on a
     * row whose lane the check ran with the copies; absent on an output lane and a row not run, not checked or checked by rate
     */
    layouts?: LaneRowLayout[];
    /** On a lane of the output lines the check ran: the statuses of the output inserters whose drops reach it (`OutputLinesStatus`) */
    output_lines_statuses?: OutputLinesStatus[];
}


/**
 * A row's state as a closed code: `holds` (run, and held), `rate_fits` (a plain output lane, checked by the sum of the drops and
 * not run), `failed` (`short`, `join_full` or `takes_less`), `not_checked` and `not_run` (the reason's code is the state's)
 */
export type CheckedLaneRowStatus = "holds" | "rate_fits" | "failed" | "not_checked" | "not_run";


/** The status of a state: a switch over every kind, so a new kind does not compile without one */
export function rowStatusOf(state: CheckedLaneState): CheckedLaneRowStatus {
    const kind = state.kind;
    switch (kind) {
        case "holds": return "holds";
        case "rate_fits": return "rate_fits";
        case "short":
        case "join_full":
        case "takes_less": return "failed";
        case "not_checked": return "not_checked";
        case "not_run": return "not_run";
        default: {
            const unknown: never = kind;
            throw new Error(`a lane row state with no status: ${String(unknown)}`);
        }
    }
}


/** One run of the copies a row's state comes from (`CheckedLaneProvenance`) */
export interface LaneRunProvenance {
    /** The reading of the lanes of unknown end and its layout, as `LaneRowLayout` counts them */
    reading: number;
    layout_index: number;
    /** The end the lane was run with: an output lane runs to the infinite end of its belt */
    run_as: "dead_end" | "infinite";
    /** The way the lane's items moved, on a lane the run laid out */
    flow?: FlowDirection;
    window_cycles: number;
    /** The judged window cycles, from the tick at the start up to, not including, the tick at the end */
    judged_window: [number, number];
    judge_mode: "alone_comparison" | "rate_judge";
    /** Whether the run held the config's output belt */
    output_belt: boolean;
    /** Whether the run read the config's output lines */
    output_lines: boolean;
}


/**
 * Which runs a row's state comes from: on a row that failed, the runs its losses stood in (and the run whose evidence of the
 * output lines the check kept, on a lane of the output lines); on a row that holds, every run that ran its lane (that run, on a
 * lane of the output lines; the one run, on the output belt alone); none on a row checked by rate (`rate_sum`) or not run or not
 * checked (`none`). Values only, made the same way every time.
 */
export interface CheckedLaneProvenance {
    run_kind: "copies_lanes" | "output_belt_alone" | "rate_sum" | "none";
    runs: LaneRunProvenance[];
    /** Whether the copies were run again for twice the window cycles (`SharedLaneJudgement.longer_run`) */
    longer_run?: boolean;
    /** The case the rate judge left to the comparison with one copy alone (`SharedLaneJudgement.by_rate`) */
    rate_judge_open_case?: RateJudgeOpenCase;
}


/** The line of a clock: what was checked, as data and as a sentence */
export interface CheckedLine {
    /** Whether the copies were run together on the lanes they share */
    run_with_copies: boolean;
    copies: number;
    /** Whether every copy gets its items on the lanes they take from; null where they were not run */
    every_copy_gets_items: boolean | null;
    /**
     * At a stated output belt: "none waits" no copy is held back; "waits, none misses" a copy waits for room at its join
     * but misses no swing; "misses" a copy misses swings at its join. Null where no output belt is run, also where the simulator cannot run the stated one.
     */
    output_belt: "none_waits" | "waits_none_misses" | "misses" | null;
    /** Output belts that are plain belts of the config, checked by the sum of the drops */
    plain_output_belts: number;
    /** The chests of each copy the output goes into, by kind and item */
    output_chests: { chest_id: number; kind: string; items: ItemRef[] }[];
    /** The sentence's part that names the chests the output goes into; absent where there are none */
    output_chests_text?: string;
    /** The sentence's part on the copy that is not back after a disturbance trial on the copies; absent where every copy is back */
    copies_trial_text?: string;
    sentence: string;
}


/** One part of the cause of a clock that is not stable on a shared lane: its sentence, and its numbers beside it */
export interface CausePart<T = Record<string, never>> {
    text: string;
    data: T;
}


/**
 * The reason beside the status of a clock not stable on a shared lane, as a code (a closed list) and its counts:
 * - `belt_gaps`: at least one missed swing shows the gap that the copy before leaves on the lane; the missed swings and
 *   those that show the gap, over the copies of the cause part;
 * - `target_full`: the side belt of a copy is full where it joins the output belt (the game's "target full" of its output
 *   inserter); the missed output swings and the output
 *   swings its target needs, over the copies of the headline;
 * - `unknown`: on a lane loss, no missed swing shows the gap that the copy before leaves, and none shows the output of its
 *   machine full (or the run of the copies kept no such record); the missed swings over the copies of the headline.
 */
export type SharedLaneReason =
    | { code: "belt_gaps"; data: { missed: number; with_gap: number } }
    | { code: "target_full"; data: { missed: number; swings: number } }
    | { code: "unknown"; data: { missed: number } };


/** The codes of the reason (a closed list) */
export type SharedLaneReasonCode = SharedLaneReason["code"];


/**
 * The swings of a clock not stable on a shared lane, window cycle by window cycle, as codes with numbers and no sentence (the
 * page has the words):
 * - `lane`: a row for each inserter of each copy of the cause part (`SharedLaneCause.cause`), with the items it takes, its
 *   swings in each window cycle of the judged span in the run of one copy alone (one number where every window cycle has
 *   the same, else one for each), and each window cycle where it made fewer, with the swings it missed there and what
 *   stopped them. A missed swing is a missed hand of the inserter: it has no item of its own. By copy, by inserter and by
 *   what stopped them, the missed swings add up to the cause part's counts and those of `where`.
 * - `join`: for each copy at a full join, its output swings in each window cycle of the span, and those the clock gives it
 *   in one; and whether its output inserter drops onto a side belt that side-loads onto the output belt (`side_belt`, the
 *   config's `output_belt.side_belt`) or straight onto the output belt.
 */
export type MissedSwings =
    | { kind: "lane"; rows: { copy: number; inserter_id: number; items: ItemRef[]; lanes: { belt_id: number; lane: number }[]; window_cycles: number;
        swings_per_window_cycle: number | number[]; missed: MissedInWindowCycle[] }[] }
    | { kind: "join"; side_belt: boolean; copies: { copy: number; window_cycles: number; made: number[]; gives: number }[] };


/** The parts of the cause of a clock that is not stable on a shared lane, as the page lays them out */
export interface SharedLaneCause {
    /** "lane": a copy gets too few items; "join": a copy's side belt is full where it joins the output belt */
    kind: "lane" | "join";
    headline: CausePart<{ copies: CopyMissed[] }>;
    /** What the run of the copies shows stopped the missed swings; null where it shows nothing it can name */
    cause: CausePart<{ copies: ({ copy: number } & Partial<MissedSwingStops>)[] }> | null;
    /**
     * The reason beside the status of the clock, as a code and its counts (the page has the words): `belt_gaps` on a lane
     * loss where at least one missed swing shows the gap that the copy before leaves; `target_full` at a full join; `unknown`
     * on a lane loss where no missed swing shows the gap or a full output. Absent on a lane loss where no missed swing shows
     * the gap and at least one shows a full output.
     */
    reason?: SharedLaneReason;
    /** The reason from the spacing: only where the run shows the gap that the copy before leaves */
    spacing: CausePart<{ step_tiles: number; travel_ticks: number; window_cycle_ticks: number; take_all: boolean }> | null;
    where: CausePart<{ takers: { copy: number; inserter_id: number; missed: number; swings: number; items: { item: ItemRef; missed: number; swings: number }[] }[] }>;
    alone: CausePart<{ makes_all: boolean; missed: number; swings: number }>;
    /** What changes it: another clock of the result that holds with all copies (other-clocks.ts) */
    changes: CausePart<{
        /** Always null; kept for the export format */
        fewer_copies: null;
        other_clock: { id: string; label: string; window_cycle_ticks: number } | null;
    }> | null;
    /**
     * The swings, window cycle by window cycle (`MissedSwings`); absent on a lane loss with no cause part, at a full join whose run kept no
     * output swings, and in a result of an older engine
     */
    swings?: MissedSwings;
}


/** What a result says was checked of one clock on the lanes its copies share */
export interface CheckedLanes {
    line: CheckedLine;
    rows: CheckedLaneRow[];
    cause: SharedLaneCause | null;
    /**
     * What the output inserters of all the copies put down of the target's item in the run of the copies, over the judged
     * span: items a second, and the span in window cycles. From the run the verdict judged by (`judgedCopiesMade`). Absent
     * where the copies were not run, where no output inserter is recorded, and in a result of an older engine.
     */
    copies_made?: CopiesMade;
    /** The statuses of the output inserters on the config's output lines, as the check of the shared lanes kept them (`OutputLinesEvidence`) */
    output_lines_statuses?: OutputLinesStatus[];
}


/** What a clock's check of its shared lanes gives the rows */
export interface CheckedLanesInput {
    config: Config;
    /** Whether the clock holds its output on one copy: only such a clock is run with the copies */
    holds: boolean;
    /** The check of the shared lanes; null where it was not made; the loss that says it stopped, where it stopped */
    judged: SharedLaneCheckRead;
    window_cycle_ticks: number;
    /** The disturbance trials on the copies, where they were made */
    copies_trial: CopiesTrialVerdict | null;
    /** The hash of what the check of the shared lanes judged, from the inputs the check was given (judged-config-hash.ts) */
    judged_config: JudgedConfigHash;
    /** Where an error of the copy spacing label goes (`withCopySpacingLabels`); the default logger where none is given */
    logger?: Logger;
}


/** A rate as data: a decimal to the ninth place, so that a sum of float rates reads as the rate it is */
export const rounded = (value: number) => Math.round(value * 1e9) / 1e9;

export const ratio = (value: Ratio) => rounded(fractionOf(value).toDecimal());


/** Where the end of lane `index` of `belt` comes from */
function endGivenBy(config: Config, belt: Config["belts"][number], index: number): LaneEndGivenBy {
    const listed: readonly { ingredient: ItemRef | null; lane_end?: unknown; consumption_per_second?: unknown }[] = belt.lanes;
    const stated = listed[index];
    if (stated.lane_end !== undefined) return "lane";
    if (stated.consumption_per_second !== undefined) return "export";
    // a lane with no item has the end of the other lane of its belt
    const other = listed[1 - index];
    if (stated.ingredient === null && other !== undefined && other.ingredient !== null) return other.lane_end !== undefined ? "lane" : other.consumption_per_second !== undefined ? "export" : "role";
    return "role";
}


/** Every lane the belts of a config state, belt by belt and lane 1 first: what the result lists once, whatever the copies */
export function buildLanesOf(given: Config): BuildLane[] {
    const config = withByProductLanes(given);
    const facts = laneFactsOfConfig(config);
    const roles = { of: (belt_id: number, lane: 1 | 2) => facts.of(belt_id, lane).role };
    return beltLaneFactsOf(config, roles).map(lane => {
        const belt = config.belts.find(it => it.id === lane.belt_id)!;
        return { belt_id: lane.belt_id, lane: lane.lane, item: belt.lanes[lane.lane - 1].ingredient, role: lane.role, end: lane.lane_end.kind,
            end_given_by: endGivenBy(config, belt, lane.lane - 1), sharing: lane.sharing, supply_rate: ratio(lane.supply_rate),
            supply_rate_by_default: lane.supply_rate_by_default, capacity: ratio(lane.capacity) };
    });
}


/**
 * A lane each copy has its own of (`sharing: "per_copy"`) that the build both drops onto and takes from (a buffer): the
 * check of the shared lanes leaves it out, and nothing tests that the items dropped onto it reach its takers in time. One
 * entry a lane, beside the rows of the clocks and never one of them: it changes no row, verdict, Find gate or count of gaps.
 */
export interface LocalFeedEntry {
    belt_id: number;
    lane: 1 | 2;
    item: ItemRef;
    copies: number;
    /** The build's inserters that take the lane's item from the belt */
    taker_ids: number[];
    /** The build's inserters that drop the lane's item onto the belt: which lane each drop reaches is not looked up */
    possible_dropper_ids: number[];
    /** Drills that put the lane's item onto the belt, where any do: a feed whose supply is not that of a lane filled ahead */
    possible_drill_ids?: number[];
    /** Whether the feed arrives in time is not known */
    evidence_status: "unknown";
    reason: "local_delivery_not_modelled";
    label: "Not modelled";
    sentence: string;
}


/**
 * The local feeds of a build (`LocalFeedEntry`): on the build without its outside supply, so that a lane fed from outside is
 * none, each lane with an item, each copy's own, that the build drops onto and takes from. From the config alone: no run.
 */
export function localFeedsOf(config: Config): LocalFeedEntry[] {
    const build = withoutOutsideSupply(config);
    const facts = laneFactsOfConfig(build);
    const carried = carriedItemsOf(build);
    const names = buildToNameOf(build);
    const words = textWords();
    const idOf = (index: number) => build.inserters[index].id ?? index + 1;
    return build.belts.flatMap(belt => belt.lanes.flatMap((stated, index): LocalFeedEntry[] => {
        const lane = (index + 1) as 1 | 2;
        const item = stated.ingredient;
        if (item === null) return [];
        const fact = facts.of(belt.id, lane);
        if (fact.sharing !== "per_copy" || fact.role !== "buffer") return [];
        const inserters = (end: "source" | "sink") => build.inserters.flatMap((inserter, at) => {
            const target = inserter[end];
            return target.type === "belt" && target.id === belt.id && carried(at).has(item) ? [idOf(at)] : [];
        });
        const taker_ids = inserters("source");
        const drills = (build.drills?.configs ?? []).filter(drill => drill.target.type === "belt" && drill.target.id === belt.id && sameItem(drill.mined_item_name, item))
            .map(drill => drill.id);
        const sentence = drills.length > 0 ? "Each copy has its own feed belt. Local delivery onto this lane is not modelled."
            : `Each copy has its own feed of ${words.item(item)} to ${listedInText(taker_ids.map(id => theName(inserterNameInText(id, names))))}; `
                + "the check does not test whether it arrives in time.";
        return [{ belt_id: belt.id, lane, item, copies: build.setpoint.copies, taker_ids, possible_dropper_ids: inserters("sink"),
            ...(drills.length > 0 && { possible_drill_ids: drills }), evidence_status: "unknown", reason: "local_delivery_not_modelled", label: "Not modelled", sentence }];
    }));
}


/**
 * The lanes that have a row: those the copies share, with an item and a role, that two or more inserters use, counting
 * those of every copy: the takers of a lane the build takes from (`takenTogether`), the inserters that drop onto an output
 * lane. A build of one copy has a row for a lane only where several of its inserters use it.
 */
export function sharedLanesOf(config: Config, lanes: readonly BuildLane[] = buildLanesOf(config)): BuildLane[] {
    const carried = lanes.some(lane => lane.role === "output") ? carriedItemsOf(config) : null;
    const droppers = (lane: BuildLane) => config.inserters.filter((inserter, index) =>
        inserter.sink.type === "belt" && inserter.sink.id === lane.belt_id && lane.item !== null && carried!(index).has(lane.item)).length;
    const together = (lane: BuildLane) => lane.role === "output"
        ? droppers(lane) * Math.ceil(config.setpoint.copies) >= 2 : takenTogether(config, lane.belt_id, lane.lane);
    return lanes.filter(lane => lane.sharing === "shared" && lane.item !== null && lane.role !== null && together(lane));
}


/**
 * The belts the target's item is dropped onto, and the chests the machines that make it or their inserters put it into: by the
 * inserters that carry it, out of such a machine or out of such a chest (a buffer)
 */
export function outputEndsOf(config: Config): { belts: Set<number>; chests: Set<number> } {
    const item = config.setpoint.item;
    const belts = new Set<number>(), chests = new Set<number>();
    const makers = new Set(config.machines.filter(machine =>
        recipeForItemTransfers(machine.recipe).results.some(result => sameItem(result.name, item))).map(machine => machine.id));
    const carried = carriedItemsOf(config);
    const carriers = config.inserters.filter((_, index) => carried(index).has(item));
    for (const inserter of carriers) {
        if (inserter.source.type === "machine" && makers.has(inserter.source.id) && inserter.sink.type === "chest") chests.add(inserter.sink.id);
    }
    for (const machine of config.machines) {
        if (makers.has(machine.id) && machine.result_target?.type === "chest") chests.add(machine.result_target.id);
    }
    for (const { source, sink } of carriers) {
        const gives = source.type === "machine" ? makers : source.type === "chest" ? chests : null;
        if (sink.type === "belt" && gives?.has(source.id) && config.belts.find(belt => belt.id === sink.id)?.lanes.some(lane => sameItem(lane.ingredient, item))) belts.add(sink.id);
    }
    return { belts, chests };
}


/** The output inserter of the config that drops the target's item onto a belt, by number; undefined where there is not one */
export function outputInserterOf(config: Config): number | undefined {
    const item = config.setpoint.item;
    const found = config.inserters.flatMap((inserter, index) => inserter.sink.type === "belt"
        && config.belts.find(belt => belt.id === inserter.sink.id)?.lanes.some(lane => sameItem(lane.ingredient, item)) ? [inserter.id ?? index + 1] : []);
    return found.length === 1 ? found[0] : undefined;
}


/**
 * Lanes named by their items in a sentence: "the copper plate lane", "the iron gear wheel and copper plate lanes"; where an
 * item is on more than one lane of the build, as lanesInSentence names them
 */
export function lanesNamed(lanes: readonly { belt_id: number; lane: number }[], config: Config, build: BuildToName): string {
    const items = lanes.map(it => config.belts.find(belt => belt.id === it.belt_id)?.lanes[it.lane - 1]?.ingredient ?? null);
    const all = config.belts.flatMap(belt => belt.lanes.map(lane => lane.ingredient));
    const unique = items.every(item => item !== null && all.filter(it => sameItem(it, item)).length === 1);
    if (!unique || lanes.length === 0) return lanesInSentence(lanes, build);
    return `the ${listedInText(items.flatMap(item => item === null ? [] : [textWords().item(item)]))} ${lanes.length === 1 ? "lane" : "lanes"}`;
}


/** "copy 2", "copies 4 and 8" */
export const copiesNamed = (copies: readonly number[]) => copies.length === 1 ? `copy ${copies[0]}` : `copies ${listedInText(copies.map(String))}`;


/** "Copy 2 misses 3 of 65 swings", "Copies 4 and 8 miss 42 of 378 swings each", "Copy 2 misses 9 of 65 swings, and copy 3 misses 4 of 65" */
export function missedSentence(copies: readonly CopyMissed[]): string {
    const same = copies.every(it => it.missed === copies[0].missed && it.swings === copies[0].swings);
    if (copies.length === 1) return `Copy ${copies[0].copy} misses ${figure(copies[0].missed)} of ${figure(copies[0].swings)} swings`;
    if (same) return `${capitalized(copiesNamed(copies.map(it => it.copy)))} miss ${figure(copies[0].missed)} of ${figure(copies[0].swings)} swings each`;
    const [first, ...rest] = copies;
    return `Copy ${first.copy} misses ${figure(first.missed)} of ${figure(first.swings)} swings, and `
        + listedInText(rest.map(it => `copy ${it.copy} misses ${figure(it.missed)} of ${figure(it.swings)}`));
}


/** Whether a loss is on lane `lane` of belt `belt_id`: its own lane or one of its other lanes */
export const onLane = (loss: SharedLaneLoss, belt_id: number, lane: number) => loss.belt_id === belt_id
    && (loss.lane === lane || (loss.other_lanes ?? []).some(other => other.lane === lane));


/** The copies short on a lane: each copy's swings missed of its swings alone, summed over its takers of the lane */
export function copiesShortOn(losses: readonly SharedLaneLoss[]): CopyMissed[] {
    const by_copy = new Map<number, CopyMissed>();
    for (const loss of losses) {
        const known = by_copy.get(loss.copy) ?? { copy: loss.copy, missed: 0, swings: 0 };
        by_copy.set(loss.copy, { copy: loss.copy, missed: known.missed + Math.max(0, loss.alone_swings - loss.swings), swings: known.swings + loss.alone_swings });
    }
    return [...by_copy.values()].sort((a, b) => a.copy - b.copy);
}


/** Each copy at a full join once: its swings missed of those its target needs, and its held hands */
export function copiesAtFullJoin(losses: readonly SharedLaneLoss[], sum = false): (CopyMissed & { held_hands: number; hands: number })[] {
    const by_copy = new Map<number, CopyMissed & { held_hands: number; hands: number }>();
    for (const loss of losses) {
        const join = loss.join_full!;
        const swings = join.target_swings ?? join.hands;
        const other = sum ? by_copy.get(loss.copy) : undefined;
        by_copy.set(loss.copy, { copy: loss.copy, missed: Math.max(0, swings - join.hands) + (other?.missed ?? 0), swings: swings + (other?.swings ?? 0),
            held_hands: join.held_hands + (other?.held_hands ?? 0), hands: join.hands + (other?.hands ?? 0) });
    }
    return [...by_copy.values()].sort((a, b) => a.copy - b.copy);
}


/**
 * The copies' together on a lane, from the targets' takes and drops of one copy (laneLoads) times the copies. Drops that name
 * no lane are read by the side they land on, as the warnings read them (laneLoadsWithSides): on a belt that lists the item on
 * both lanes, what lands on this lane (dropLoadOnLane); on an either-lane belt, the side that is fullest for what it carries,
 * given as the belt's lane 1.
 */
export function togetherOf(config: Config, lane: BuildLane, loads: ReturnType<typeof laneLoads> | null, side_loads: ReturnType<typeof laneLoads> | null): LaneTogether | null {
    const kind = lane.role === "output" ? "drop" : "take";
    const one_lane = kind === "drop" && isEitherLaneBelt(config.inserters, lane.belt_id);
    if (loads === null || side_loads === null) return null;
    const onBelt = (from: ReturnType<typeof laneLoads>) => from.filter(load => load.kind === kind && load.belt_id === lane.belt_id);
    const of_lane = onBelt(loads).filter(load => one_lane || load.lanes.includes(lane.lane));
    if (of_lane.length === 0) return null;
    const copies = config.setpoint.copies;
    const load = one_lane ? heaviestLoad(onBelt(side_loads))
        : kind === "drop" ? dropLoadOnLane(config.belts.find(belt => belt.id === lane.belt_id)!, onBelt(side_loads), lane.lane, fraction(copies))
        : of_lane.find(it => it.lanes.length === 1) ?? of_lane.reduce((a, b) => b.lanes.length > a.lanes.length ? b : a);
    return { kind, items_per_second: rounded(load.items_per_second.toDecimal() * copies), lanes: one_lane && load.lanes.length === 1 ? [1] : [...load.lanes],
        ...(kind === "drop" && { carries_per_second: rounded(load.capacity_per_second.toDecimal()) }) };
}
