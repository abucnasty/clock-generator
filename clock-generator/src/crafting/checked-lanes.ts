import { ItemSet, sameItem, type ItemRef } from "../data/item-ref";
import { endsOfDrops } from "../config/output-lines-plan";
import { outputLineDropKey, outputLineOf } from "../entities/belt/join/output-line";
import type { OutputLinesEvidence, OutputLinesStatus } from "./plan/core-result";
import type { Config } from "../config/schema";
import { defaultLogger, type Logger } from "../common/logger";
import { recipeForItemTransfers } from "../config/output-transfer";
import { withoutOutsideSupply } from "../config/outside-supply";
import { heaviestLoad, laneLoads, laneLoadsWithSides, outputLinesLoads } from "../config/lane-capacity-validator";
import { isEitherLaneBelt } from "../entities/inserter/inserter";
import { carriedItemsOf, laneFactsOfConfig } from "../entities/traits/build-traits";
import { beltLaneFactsOf, LaneEnd, LaneSharing } from "../entities/traits/lane-facts";
import type { LaneRole } from "../entities/traits/lane-role";
import { fractionOf, Ratio } from "../entities/traits/ratio";
import { buildToNameOf } from "./build-names";
import { capitalized, chestNameInText, inserterNameInText, lanesInSentence, listedInText, textWords, theName, type BuildToName } from "./entity-name";
import { machineNameInText } from "./machine-name";
import { figure } from "./other-clocks";
import { modelLanesOf, takenTogether, takerSpacingUnknown } from "./shared-lane-lanes";
import type { CopiesTrialVerdict } from "./shared-lane-trial";
import { assumedCopySpacings, droppedOntoSharedLanes, isNotChecked, sharedLanesNotChecked, type SharedLanesNotChecked, type MissedInWindowCycle, type MissedSwingCause, type MissedSwingStops, type SharedLaneJudgement, type SharedLaneLoss,
    type SharedLaneLossFacts, type TakerSwings, type CopiesMade, type RateJudgeOpenCase } from "./shared-lane-verdict";
import type { FlowDirection, LaneRowLayout } from "./shared-lane-model";
import type { JudgedConfigHash, JudgedConfigUnavailable } from "./judged-config-hash";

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
    judged_config_unavailable?: JudgedConfigUnavailable;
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
     * but misses no swing; "misses" a copy misses swings at its join. Null where no output belt is run.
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

export type { MissedInWindowCycle, MissedSwingCause };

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
    judged: SharedLaneJudgement | { stopped: SharedLanesNotChecked } | null;
    window_cycle_ticks: number;
    /** The disturbance trials on the copies, where they were made */
    copies_trial: CopiesTrialVerdict | null;
    /** The hash of what the check of the shared lanes judged, from the inputs the check was given (judged-config-hash.ts) */
    judged_config: JudgedConfigHash;
    /** Where an error of the copy spacing label goes (`withCopySpacingLabels`); the default logger where none is given */
    logger?: Logger;
}

/** A rate as data: a decimal to the ninth place, so that a sum of float rates reads as the rate it is */
const rounded = (value: number) => Math.round(value * 1e9) / 1e9;
const ratio = (value: Ratio) => rounded(fractionOf(value).toDecimal());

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
export function buildLanesOf(config: Config): BuildLane[] {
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

/** The belts the config's output inserters drop the target's item onto, and the chests they or the machines put it into */
function outputEndsOf(config: Config): { belts: Set<number>; chests: Set<number> } {
    const item = config.setpoint.item;
    const belts = new Set<number>(), chests = new Set<number>();
    const makers = new Set(config.machines.filter(machine =>
        recipeForItemTransfers(machine.recipe).results.some(result => sameItem(result.name, item))).map(machine => machine.id));
    for (const inserter of config.inserters) {
        if (inserter.source.type !== "machine" || !makers.has(inserter.source.id)) continue;
        if (inserter.sink.type === "belt" && config.belts.find(belt => belt.id === inserter.sink.id)?.lanes.some(lane => sameItem(lane.ingredient, item))) belts.add(inserter.sink.id);
        if (inserter.sink.type === "chest") chests.add(inserter.sink.id);
    }
    for (const machine of config.machines) {
        if (makers.has(machine.id) && machine.result_target?.type === "chest") chests.add(machine.result_target.id);
    }
    return { belts, chests };
}

/** The output inserter of the config that drops the target's item onto a belt, by number; undefined where there is not one */
function outputInserterOf(config: Config): number | undefined {
    const item = config.setpoint.item;
    const found = config.inserters.flatMap((inserter, index) => inserter.sink.type === "belt"
        && config.belts.find(belt => belt.id === inserter.sink.id)?.lanes.some(lane => sameItem(lane.ingredient, item)) ? [inserter.id ?? index + 1] : []);
    return found.length === 1 ? found[0] : undefined;
}

/**
 * Lanes named by their items in a sentence: "the copper plate lane", "the iron gear wheel and copper plate lanes"; where an
 * item is on more than one lane of the build, as lanesInSentence names them
 */
function lanesNamed(lanes: readonly { belt_id: number; lane: number }[], config: Config, build: BuildToName): string {
    const items = lanes.map(it => config.belts.find(belt => belt.id === it.belt_id)?.lanes[it.lane - 1]?.ingredient ?? null);
    const all = config.belts.flatMap(belt => belt.lanes.map(lane => lane.ingredient));
    const unique = items.every(item => item !== null && all.filter(it => sameItem(it, item)).length === 1);
    if (!unique || lanes.length === 0) return lanesInSentence(lanes, build);
    return `the ${listedInText(items.flatMap(item => item === null ? [] : [textWords().item(item)]))} ${lanes.length === 1 ? "lane" : "lanes"}`;
}

/** "copy 2", "copies 4 and 8" */
const copiesNamed = (copies: readonly number[]) => copies.length === 1 ? `copy ${copies[0]}` : `copies ${listedInText(copies.map(String))}`;

/** "Copy 2 misses 3 of 65 swings", "Copies 4 and 8 miss 42 of 378 swings each", "Copy 2 misses 9 of 65 swings, and copy 3 misses 4 of 65" */
function missedSentence(copies: readonly CopyMissed[]): string {
    const same = copies.every(it => it.missed === copies[0].missed && it.swings === copies[0].swings);
    if (copies.length === 1) return `Copy ${copies[0].copy} misses ${figure(copies[0].missed)} of ${figure(copies[0].swings)} swings`;
    if (same) return `${capitalized(copiesNamed(copies.map(it => it.copy)))} miss ${figure(copies[0].missed)} of ${figure(copies[0].swings)} swings each`;
    const [first, ...rest] = copies;
    return `Copy ${first.copy} misses ${figure(first.missed)} of ${figure(first.swings)} swings, and `
        + listedInText(rest.map(it => `copy ${it.copy} misses ${figure(it.missed)} of ${figure(it.swings)}`));
}

/** Whether a loss is on lane `lane` of belt `belt_id`: its own lane or one of its other lanes */
const onLane = (loss: SharedLaneLoss, belt_id: number, lane: number) => loss.belt_id === belt_id
    && (loss.lane === lane || (loss.other_lanes ?? []).some(other => other.lane === lane));

/** The copies short on a lane: each copy's swings missed of its swings alone, summed over its takers of the lane */
function copiesShortOn(losses: readonly SharedLaneLoss[]): CopyMissed[] {
    const by_copy = new Map<number, CopyMissed>();
    for (const loss of losses) {
        const known = by_copy.get(loss.copy) ?? { copy: loss.copy, missed: 0, swings: 0 };
        by_copy.set(loss.copy, { copy: loss.copy, missed: known.missed + Math.max(0, loss.alone_swings - loss.swings), swings: known.swings + loss.alone_swings });
    }
    return [...by_copy.values()].sort((a, b) => a.copy - b.copy);
}

/** Each copy at a full join once: its swings missed of those its target needs, and its held hands */
function copiesAtFullJoin(losses: readonly SharedLaneLoss[], sum = false): (CopyMissed & { held_hands: number; hands: number })[] {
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
 * The copies' together on a lane, from the targets' takes and drops of one copy (laneLoads) times the copies. The drops
 * onto a belt whose drops name no lane are read by their sides (laneLoadsWithSides): the side that is fullest for what it
 * carries, given as the belt's lane 1.
 */
function togetherOf(config: Config, lane: BuildLane, loads: ReturnType<typeof laneLoads> | null, side_loads: ReturnType<typeof laneLoads> | null): LaneTogether | null {
    const kind = lane.role === "output" ? "drop" : "take";
    const one_lane = kind === "drop" && isEitherLaneBelt(config.inserters, lane.belt_id);
    const from = one_lane ? side_loads : loads;
    if (from === null) return null;
    const of_belt = from.filter(load => load.kind === kind && load.belt_id === lane.belt_id && (one_lane || load.lanes.includes(lane.lane)));
    if (of_belt.length === 0) return null;
    const load = one_lane ? heaviestLoad(of_belt)
        : of_belt.find(it => it.lanes.length === 1) ?? of_belt.reduce((a, b) => b.lanes.length > a.lanes.length ? b : a);
    const copies = config.setpoint.copies;
    return { kind, items_per_second: rounded(load.items_per_second.toDecimal() * copies), lanes: one_lane && load.lanes.length === 1 ? [1] : [...load.lanes],
        ...(kind === "drop" && { carries_per_second: rounded(load.capacity_per_second.toDecimal()) }) };
}

/** A label and a sentence for each state */
function wordsOf(state: CheckedLaneState, copies: number): { label: string; sentence: string } {
    switch (state.kind) {
        case "holds": {
            const steady = state.steady_run_only ? " in the steady run" : "";
            const label = state.not_the_cause ? "Not the cause" : "Holds";
            if (state.output_line_waits !== undefined) return { label, sentence: state.output_line_waits === 0
                ? "No output inserter waits at this lane."
                : `${figure(state.output_line_waits)} held ${state.output_line_waits === 1 ? "hand" : "hands"} on this lane. No swing is missed.` };
            if (state.join_waits === undefined) return { label, sentence: `Every copy gets its items${steady}.` };
            const waiting = state.join_waits.filter(it => it.held_hands > 0);
            if (waiting.length === 0) return { label, sentence: `No copy waits at its join${steady}.` };
            const same = waiting.every(it => it.held_hands === waiting[0].held_hands && it.hands === waiting[0].hands);
            const one = waiting.length === 1;
            const counts = same ? `${figure(waiting[0].held_hands)} of ${one ? "its" : "their"} ${figure(waiting[0].hands)} swings`
                : listedInText(waiting.map(it => `${figure(it.held_hands)} of ${figure(it.hands)} swings of copy ${it.copy}`));
            return { label, sentence: `${capitalized(copiesNamed(waiting.map(it => it.copy)))} ${one ? "waits" : "wait"} for room at ${one ? "its" : "their"} join in ${counts}${steady}. No swing is missed.` };
        }
        case "short":
            return { label: `Swings missed on ${copiesNamed(state.copies.map(it => it.copy))}`, sentence: `${missedSentence(state.copies)}.` };
        case "join_full": {
            const same = state.copies.every(it => it.missed === state.copies[0].missed && it.swings === state.copies[0].swings);
            const sentence = state.copies.length === 1 ? `${figure(state.copies[0].missed)} of ${figure(state.copies[0].swings)} swings missed.`
                : same ? `${figure(state.copies[0].missed)} of ${figure(state.copies[0].swings)} swings missed, on each.`
                    : state.copies.map(it => `Copy ${it.copy}: ${figure(it.missed)} of ${figure(it.swings)} swings missed.`).join(" ");
            return { label: `Join full on ${copiesNamed(state.copies.map(it => it.copy))}`, sentence };
        }
        case "takes_less": {
            const one = state.copies.length === 1;
            const still = state.copies.filter(it => it.without_output_belt !== undefined && it.without_output_belt.missed > 0)
                .map(it => ` Without the output belt, copy ${it.copy} still misses ${figure(it.without_output_belt!.missed)} of ${figure(it.without_output_belt!.swings)} swings here.`).join("");
            return { label: `${capitalized(copiesNamed(state.copies.map(it => it.copy)))} ${one ? "takes" : "take"} less`,
                sentence: `${one ? "It waits" : "They wait"} for the output belt.${still}` };
        }
        case "rate_fits":
            return { label: "Rate fits", sentence: `The ${figure(copies)} copies together drop no more than this lane carries. `
                + "Not simulated: a copy that drops onto a belt that already carries the other copies' items." };
        case "not_checked":
            return { label: "Not checked", sentence: laneNotCheckedText(state.reason) };
        case "not_run":
            return { label: "Not run with the copies", sentence: laneNotCheckedText(state.reason) };
    }
}

/** The sentence of why a lane was not checked or not run with the copies */
function laneNotCheckedText(reason: LaneNotCheckedReason): string {
    switch (reason.code) {
        case "one_copy_does_not_hold": return NOT_RUN;
        case "drop_rate_unknown": return NO_DROP_RATE;
        case "drops_more_than_lane_carries": return `The ${figure(reason.data.copies)} copies together drop more than this lane carries.`;
        case "build_drops_onto_belt": return DROPPED_ONTO;
        case "check_stopped": return sharedLanesNotChecked(reason.data.message).text;
        case "missing_feature": return sharedLanesNotChecked(reason.data.message, "missing_feature").text;
        case "output_belt_not_run": return OUTPUT_BELT_NOT_RUN;
        case "lane_not_in_model": return NOT_IN_MODEL;
        case "taker_spacing_unknown": return SPACING_UNKNOWN;
    }
}

const SPACING_UNKNOWN = "Not every inserter on this lane has a position, so the distance between them is not known.";

const NOT_RUN = "The clock does not hold its output on one copy, so the copies are not run.";
const DROPPED_ONTO = "The build drops items onto this belt, and the check of a shared lane does not run those drops yet.";
const NO_DROP_RATE = "The build's drop rate onto this lane is not known.";
const NOT_IN_MODEL = "The check of the shared lanes does not run this lane.";
const OUTPUT_BELT_NOT_RUN ="The output belt is run with the copies only together with a lane they take from, and no such lane is run.";

/** The terminal lanes of the output lines the check ran, by "belt/lane", each with the keys of the drops that reach it (`outputLineDropKey`) */
function modelledOutputLanes(config: Config, evidence: OutputLinesEvidence | undefined): Map<string, Set<string>> {
    if (config.output_lines === undefined || evidence === undefined) return new Map();
    const line = outputLineOf(config);
    if (line === null || line.drops.size === 0) return new Map();
    const drops = [...line.drops.values()];
    const reaches = endsOfDrops({ line, drops });
    const graph = new Set(evidence.statuses.filter(it => it.status === "graph").map(it => outputLineDropKey(it.inserter, it.copy)));
    const carried = carriedItemsOf(config);
    const fallbackBelts = new Set(config.inserters.flatMap((inserter, index) => {
        if (inserter.sink.type !== "belt" || !carried(index).has(config.setpoint.item)) return [];
        const id = inserter.id ?? index + 1;
        const all = Array.from({ length: Math.ceil(config.setpoint.copies) }, (_, copy) => outputLineDropKey(id, copy + 1));
        return all.every(key => graph.has(key)) ? [] : [inserter.sink.id];
    }));
    return new Map(line.terminal_lanes.flatMap(terminal => {
        const contributors = drops.filter(drop => reaches.get(outputLineDropKey(drop.inserter, drop.copy))?.includes(terminal.line));
        return !fallbackBelts.has(terminal.belt) && contributors.length > 0 && contributors.every(drop => graph.has(outputLineDropKey(drop.inserter, drop.copy)))
            ? [[`${terminal.belt}/${terminal.lane}`, new Set(contributors.map(drop => outputLineDropKey(drop.inserter, drop.copy)))] as const] : [];
    }));
}

/**
 * The rows, the line and the parts of the cause of one clock, from its check of the lanes its copies share (see the
 * module's description); null for a build of one copy with no lane that several of its inserters use (`sharedLanesOf`),
 * unless the check ran its output belt alone (`judgedOnOutputBelt` in shared-lane-verdict.ts)
 */
export function checkedLanesOf(input: CheckedLanesInput): CheckedLanes | null {
    const { config, holds, judged, window_cycle_ticks, copies_trial } = input;
    const copies = config.setpoint.copies;
    const evidence = judged !== null && !("stopped" in judged) ? judged.output_lines : undefined;
    const contributors = modelledOutputLanes(config, evidence);
    const modelled = new Set(contributors.keys());
    const listed = buildLanesOf(config);
    const selected = new Map<string, BuildLane>(sharedLanesOf(config, listed).map(lane => [`${lane.belt_id}/${lane.lane}`, lane] as const));
    for (const lane of listed) {
        const key = `${lane.belt_id}/${lane.lane}`;
        if (modelled.has(key)) selected.set(key, { ...lane, role: "output" });
    }
    const lanes = [...selected.values()];
    // the output belt of the run: the config's hand section, or its output lines where a component of them installed
    const lines_ran = judged !== null && !("stopped" in judged) && judged.output_lines?.statuses.some(it => it.status === "graph") === true;
    const belt_ran = config.output_belt !== undefined || lines_ran;
    // the copies run on the output belt alone: a build that states its output belt and shares no lane the check runs
    const on_output_belt = judged !== null && !("stopped" in judged) && judged.simulated && judged.lanes.length === 0 && belt_ran;
    if (!(copies > 1) && lanes.length === 0 && !on_output_belt) return null;
    const build = buildToNameOf(config);
    let loads: ReturnType<typeof laneLoads> | null;
    let side_loads: ReturnType<typeof laneLoads> | null;
    let terminal_loads: ReturnType<typeof outputLinesLoads> = [];
    try {
        ({ loads, side_loads } = laneLoadsWithSides(config));
        if (modelled.size > 0) terminal_loads = outputLinesLoads(config);
    } catch {
        loads = null;
        side_loads = null;
    }
    const dropped = new Set(droppedOntoSharedLanes(config).map(it => `${it.belt_id}/${it.lane}`));
    const ends = outputEndsOf(config);
    const stated_output_belt = config.output_belt !== undefined && ends.belts.size === 1 ? [...ends.belts][0] : undefined;
    const judgement = judged !== null && !("stopped" in judged) ? judged : null;
    const stopped = judged !== null && "stopped" in judged ? judged.stopped : null;
    // a build of one copy is run with its inserters together only on a lane they share: a lane of unknown end that is not,
    // run as one copy alone, does not count
    const run = holds && judgement !== null && judgement.simulated && (copies > 1 || modelLanesOf(config).some(lane => lane.shared) || on_output_belt);
    const ran_lanes = new Set(judgement?.lanes ?? []);
    const losses = (judgement?.losses ?? []).filter(loss => !isNotChecked(loss));
    const facts = judgement?.loss_facts ?? [];
    const lane_losses = losses.filter(loss => loss.join_full === undefined);
    const join_losses = losses.filter(loss => loss.join_full !== undefined);
    const unstable_on_lanes = losses.length > 0;
    const trial_failed = copies_trial !== null && !copies_trial.survives && copies_trial.not_tried === undefined;

    // the rows whose lane the check ran with the copies: only these can carry the copy spacing label
    const ran_rows = new Set<string>();
    const rows: CheckedLaneRow[] = lanes.map(lane => {
        const key = `${lane.belt_id}/${lane.lane}`;
        const terminal = terminal_loads.find(load => load.terminals.length === 1 && load.belt_id === lane.belt_id && load.lanes[0] === lane.lane);
        const together: LaneTogether | null = modelled.has(key) ? (terminal === undefined ? null : {
            kind: "drop", lanes: [lane.lane], items_per_second: terminal.items_per_second.toDecimal(),
            carries_per_second: terminal.capacity_per_second.toDecimal(),
        }) : togetherOf(config, lane, loads, side_loads);
        const plain_output = lane.role === "output" && lane.belt_id !== stated_output_belt && !modelled.has(key);
        const state = ((): CheckedLaneState => {
            // a fact of the build, whatever the clock
            if (lane.role !== "output" && takerSpacingUnknown(config, lane.belt_id, lane.lane)) return { kind: "not_checked", reason: { code: "taker_spacing_unknown" } };
            if (!holds) return { kind: "not_run", reason: { code: "one_copy_does_not_hold" } };
            if (plain_output) {
                if (together === null || together.carries_per_second === undefined) return { kind: "not_checked", reason: { code: "drop_rate_unknown" } };
                return together.items_per_second <= together.carries_per_second + 1e-9
                    ? { kind: "rate_fits", drop_per_second: together.items_per_second, carries_per_second: together.carries_per_second }
                    : { kind: "not_checked", reason: { code: "drops_more_than_lane_carries", data: { copies } } };
            }
            if (dropped.has(key) && !modelled.has(key)) return { kind: "not_checked", reason: { code: "build_drops_onto_belt" } };
            if (stopped !== null) {
                return { kind: "not_checked", reason: { code: stopped.code === "missing_feature" ? "missing_feature" : "check_stopped", data: { message: stopped.reason } } };
            }
            if (!run) return { kind: "not_checked", reason: { code: lane.role === "output" ? "output_belt_not_run" : "lane_not_in_model" } };
            if (lane.role === "output") {
                if (modelled.has(key)) {
                    const misses = join_losses.filter(loss => loss.output_line !== undefined && loss.belt_id === lane.belt_id && loss.lane === lane.lane);
                    if (misses.length > 0) return { kind: "join_full", copies: copiesAtFullJoin(misses, true) };
                    const waits = evidence!.waits.filter(wait => wait.belt === lane.belt_id && wait.lane === lane.lane);
                    return { kind: "holds", not_the_cause: unstable_on_lanes, steady_run_only: trial_failed && !unstable_on_lanes, output_line_waits: waits.length };
                }
                const at_join = copiesAtFullJoin(join_losses);
                if (at_join.length > 0) return { kind: "join_full", copies: at_join };
                return { kind: "holds", not_the_cause: unstable_on_lanes, steady_run_only: trial_failed && !unstable_on_lanes, join_waits: judgement!.join_waits ?? [] };
            }
            if (!ran_lanes.has(key)) return { kind: "not_checked", reason: { code: "lane_not_in_model" } };
            const short = lane_losses.filter(loss => onLane(loss, lane.belt_id, lane.lane));
            if (short.length > 0) return { kind: "short", copies: copiesShortOn(short) };
            const waiting = join_losses.filter(loss => onLane(loss, lane.belt_id, lane.lane));
            if (waiting.length > 0) {
                const by_copy = copiesShortOn(waiting);
                return { kind: "takes_less", copies: by_copy.map(it => {
                    const without = waiting.filter(loss => loss.copy === it.copy).map(loss => facts[losses.indexOf(loss)]?.without_output_belt)
                        .filter((there): there is NonNullable<SharedLaneLossFacts["without_output_belt"]> => there !== undefined);
                    return without.length === 0 ? it : { ...it, without_output_belt: { copy: it.copy,
                        missed: without.reduce((sum, there) => sum + Math.max(0, there.alone_swings - there.swings), 0),
                        swings: without.reduce((sum, there) => sum + there.alone_swings, 0) } };
                }) };
            }
            return { kind: "holds", not_the_cause: unstable_on_lanes, steady_run_only: trial_failed && !unstable_on_lanes };
        })();
        if (lane.role !== "output" && run && ran_lanes.has(key) && (state.kind === "holds" || state.kind === "short" || state.kind === "takes_less")) ran_rows.add(key);
        const layouts = ran_rows.has(key) ? judgement?.provenance?.row_layouts[key] : undefined;
        const reaching = contributors.get(key);
        const statuses = reaching === undefined ? undefined : evidence!.statuses.filter(it => reaching.has(outputLineDropKey(it.inserter, it.copy)));
        return { belt_id: lane.belt_id, lane: lane.lane, together, state, ...wordsOf(state, copies), status: rowStatusOf(state), ...input.judged_config,
            provenance: provenanceOf({ key, lane, state, judgement, on_output_belt, modelled: modelled.has(key), losses, lane_losses, join_losses }),
            ...(layouts !== undefined && { layouts: layouts.map(layout => ({ ...layout, members: layout.members.map(member => ({ ...member, takers: [...member.takers] })) })) }),
            ...(statuses !== undefined && { output_lines_statuses: statuses }) };
    });
    withCopySpacingLabels(rows, ran_rows, config, judgement, input.logger ?? defaultLogger);
    // the lanes that are short or full first, then by belt and lane
    const first = (row: CheckedLaneRow) => row.state.kind === "short" || row.state.kind === "join_full" ? 0 : 1;
    rows.sort((a, b) => first(a) - first(b) || a.belt_id - b.belt_id || a.lane - b.lane);

    const line = lineOf({ config, build, rows, run, holds, lane_losses, join_losses, judgement, trial_failed, copies_trial, ends, stated_output_belt, on_output_belt, modelled });
    const cause = run && losses.length > 0 ? causeOf({ config, build, losses, facts, window_cycle_ticks, loads, lanes: [...ran_lanes] }) : null;
    const made = run ? judgement!.copies_made : undefined;
    return { line, rows, cause, ...(made !== undefined && { copies_made: { items_per_second: rounded(made.items_per_second), window_cycles: made.window_cycles } }),
        ...(evidence !== undefined && { output_lines_statuses: [...evidence.statuses] }) };
}

/** Which runs a row's state comes from (`CheckedLaneProvenance`), from the judgement's record of its runs */
function provenanceOf(input: { key: string; lane: BuildLane; state: CheckedLaneState; judgement: SharedLaneJudgement | null; on_output_belt: boolean;
    modelled: boolean; losses: readonly SharedLaneLoss[]; lane_losses: readonly SharedLaneLoss[]; join_losses: readonly SharedLaneLoss[] }): CheckedLaneProvenance {
    const { key, lane, state, judgement, on_output_belt, modelled } = input;
    if (state.kind === "rate_fits") return { run_kind: "rate_sum", runs: [] };
    if (state.kind === "not_checked" || state.kind === "not_run") return { run_kind: "none", runs: [] };
    const run_kind = on_output_belt ? "output_belt_alone" as const : "copies_lanes" as const;
    const extra = { ...(judgement !== null && { longer_run: judgement.longer_run }),
        ...(judgement?.by_rate?.open_case !== undefined && { rate_judge_open_case: judgement.by_rate.open_case }) };
    const record = judgement?.provenance;
    if (judgement === null || record === undefined) return { run_kind, runs: [], ...extra };
    const [belt_id, lane_number] = key.split("/").map(Number);
    const runsOfLosses = (of: readonly SharedLaneLoss[]) => of.flatMap(loss => {
        const run = record.loss_runs[judgement.losses.indexOf(loss)];
        return run === null || run === undefined ? [] : [run];
    });
    const lines = record.output_lines_run === undefined ? [] : [record.output_lines_run];
    const indices = ((): number[] => {
        if (lane.role === "output") {
            if (modelled) return state.kind === "holds" ? lines
                : [...runsOfLosses(input.join_losses.filter(loss => loss.output_line !== undefined && loss.belt_id === belt_id && loss.lane === lane_number)), ...lines];
            if (state.kind === "holds") return record.runs.flatMap((run, index) => on_output_belt || run.output_belt ? [index] : []);
            return runsOfLosses(input.join_losses);
        }
        if (state.kind === "holds") return record.runs.flatMap((run, index) => run.lanes.includes(key) ? [index] : []);
        const of_lane = (state.kind === "short" ? input.lane_losses : input.join_losses).filter(loss => onLane(loss, belt_id, lane_number));
        return runsOfLosses(of_lane);
    })();
    const runs = [...new Set(indices)].sort((a, b) => a - b).map(index => {
        const run = record.runs[index];
        const laid = record.row_layouts[key]?.find(it => it.reading === run.reading && it.layout_index === run.layout_index);
        return { reading: run.reading, layout_index: run.layout_index, run_as: laid?.run_as ?? (lane.end === "dead_end" ? "dead_end" as const : "infinite" as const),
            ...(laid !== undefined && { flow: { x: laid.flow.x, y: laid.flow.y } }), window_cycles: run.window_cycles,
            judged_window: [run.judged_window[0], run.judged_window[1]] as [number, number], judge_mode: run.judge_mode, output_belt: run.output_belt, output_lines: run.output_lines };
    });
    return { run_kind, runs, ...extra };
}

/**
 * Puts the "copy spacing assumed" label (`CheckedLaneRow.copy_spacing_assumed`) on each row of `ran` whose lane is in
 * `assumedCopySpacings(config)`, with the step the judgement's runs used on it (`SharedLaneJudgement.copy_steps`). A row with
 * no such step gets none. It runs after every row's state is made and touches nothing but the label: where it throws, or
 * the runs used more than one step on a lane, no row gets one and the error goes to the logger.
 */
function withCopySpacingLabels(rows: CheckedLaneRow[], ran: ReadonlySet<string>, config: Config, judgement: SharedLaneJudgement | null, logger: Logger): void {
    if (ran.size === 0 || judgement === null) return;
    let labels: Map<CheckedLaneRow, { step_tiles: number }>;
    try {
        const assumed = new Set(assumedCopySpacings(config).map(it => `${it.belt_id}/${it.lane}`));
        if (assumed.size === 0) return;
        const steps = new Map<string, readonly number[]>((judgement.copy_steps ?? []).map(it => [`${it.belt_id}/${it.lane}`, it.steps_tiles]));
        labels = new Map(rows.flatMap(row => {
            const key = `${row.belt_id}/${row.lane}`;
            const of_lane = steps.get(key);
            if (!ran.has(key) || !assumed.has(key) || of_lane === undefined || of_lane.length === 0) return [];
            if (of_lane.length > 1) throw new Error(`the runs of the copies put them at more than one step on lane ${row.lane} of belt ${row.belt_id}: ${of_lane.join(", ")} tiles`);
            return [[row, { step_tiles: of_lane[0] }] as const];
        }));
    } catch (error) {
        logger.error(`The lane rows carry no "copy spacing assumed" label: ${error instanceof Error ? error.message : String(error)}`);
        return;
    }
    for (const [row, label] of labels) row.copy_spacing_assumed = label;
}

function lineOf(input: { config: Config; build: BuildToName; rows: readonly CheckedLaneRow[]; run: boolean; holds: boolean; lane_losses: readonly SharedLaneLoss[];
    join_losses: readonly SharedLaneLoss[]; judgement: SharedLaneJudgement | null; trial_failed: boolean; copies_trial: CopiesTrialVerdict | null;
    ends: { belts: Set<number>; chests: Set<number> }; stated_output_belt: number | undefined; on_output_belt: boolean; modelled: ReadonlySet<string> }): CheckedLine {
    const { config, build, rows, run, holds, lane_losses, join_losses, judgement, trial_failed, copies_trial, ends, stated_output_belt, on_output_belt, modelled } = input;
    const copies = config.setpoint.copies;
    const plain_output_belts = new Set(rows.filter(row => row.state.kind === "rate_fits").map(row => row.belt_id)).size;
    const output_chests = [...ends.chests].map(id => {
        const chest = build.chests.find(it => it.id === id);
        return { chest_id: id, kind: chest?.kind ?? "", items: [...chest?.holds ?? []] };
    });
    const plain = plain_output_belts === 0 ? "" : plain_output_belts === 1 ? " On the output belt, only the sum of the drops is checked."
        : ` On the ${plain_output_belts} output belts, only the sum of the drops is checked.`;
    const chests = output_chests.length === 0 ? "" : ` The output goes into a chest of each copy: ${listedInText(output_chests.map(it => theName(chestNameInText(it.chest_id, build))))}.`;
    const base = { copies, plain_output_belts, output_chests, ...(chests !== "" && { output_chests_text: chests.trimStart() }) };
    if (!holds) {
        return { ...base, run_with_copies: false, every_copy_gets_items: null, output_belt: null,
            sentence: `Not run with the copies: the clock does not hold its output on one copy.${plain}${chests}` };
    }
    if (!run) {
        return { ...base, run_with_copies: false, every_copy_gets_items: null, output_belt: null,
            sentence: `Checked on one copy. No lane the copies take from is run with every copy on it.${plain}${chests}` };
    }
    const short_copies = [...new Set(lane_losses.map(loss => loss.copy))].sort((a, b) => a - b);
    const join_copies = [...new Set(join_losses.map(loss => loss.copy))].sort((a, b) => a - b);
    const waits = (judgement?.join_waits ?? []).some(it => it.held_hands > 0);
    const evidence = judgement?.output_lines;
    const graph_misses = evidence?.misses ?? [];
    if (evidence !== undefined && modelled.size > 0) {
        const terminal_belts = [...new Set([...modelled].map(key => Number(key.split("/")[0])))].sort((a, b) => a - b);
        const belt_words = terminal_belts.length === 1 ? `belt ${terminal_belts[0]}` : `belts ${listedInText(terminal_belts.map(String))}`;
        const output_belt = graph_misses.length > 0 ? "misses" : evidence.waits.length > 0 ? "waits_none_misses" : "none_waits";
        const names = graph_misses.map(miss => `Inserter ${miss.inserter}${miss.copy > 1 ? ` of copy ${miss.copy}` : ""} misses swings`
            + (miss.belt === undefined ? "." : ` on lane ${miss.lane} of belt ${miss.belt}.`));
        const status = output_belt === "misses" ? names.join(" ")
            : output_belt === "waits_none_misses" ? "Hands wait for room. No output inserter misses a swing." : "No output inserter waits for room.";
        const inputs = on_output_belt ? "" : short_copies.length === 0 ? " Every copy gets its items."
            : ` ${capitalized(copiesNamed(short_copies))} ${short_copies.length === 1 ? "does not get all its" : "do not get all their"} items.`;
        const trial = trial_failed && copies_trial?.text !== undefined ? ` ${copies_trial.text}` : "";
        return { ...base, run_with_copies: true, every_copy_gets_items: on_output_belt ? null : short_copies.length === 0, output_belt,
            ...(trial !== "" && { copies_trial_text: trial.trimStart() }),
            sentence: `Checked the output lines on ${belt_words}. ${status}${inputs}${plain}${chests}${trial}` };
    }
    const output_belt = stated_output_belt === undefined ? null : join_copies.length > 0 ? "misses" as const
        : judgement?.join_waits === undefined ? null : waits ? "waits_none_misses" as const : "none_waits" as const;
    const steady = trial_failed && short_copies.length === 0 && join_copies.length === 0 ? " in the steady run" : "";
    const items = short_copies.length === 0 ? `Every copy gets its items${steady}` : `${capitalized(copiesNamed(short_copies))} ${short_copies.length === 1 ? "does" : "do"} not get all ${short_copies.length === 1 ? "its" : "their"} items`;
    const at_belt = output_belt === null ? "" : output_belt === "misses" ? `, and ${copiesNamed(join_copies)} ${join_copies.length === 1 ? "misses" : "miss"} swings at the output belt`
        : output_belt === "waits_none_misses" ? ", and no copy misses a swing at the output belt" : ", and no copy is held back at the output belt";
    const trial = trial_failed && copies_trial?.text !== undefined ? ` ${copies_trial.text}` : "";
    if (on_output_belt) {
        // no lane is taken from: only the output belt was run
        const belt = output_belt === "misses" ? `${join_copies.length === 1 && copies <= 1 ? "The build misses" : `${capitalized(copiesNamed(join_copies))} ${join_copies.length === 1 ? "misses" : "miss"}`} swings at the output belt.`
            : output_belt === "waits_none_misses" ? "No output inserter misses a swing at the output belt."
                : output_belt === "none_waits" ? "No output inserter is held back at the output belt." : "";
        return { ...base, run_with_copies: true, every_copy_gets_items: null, output_belt, ...(trial !== "" && { copies_trial_text: trial.trimStart() }),
            sentence: `${copies > 1 ? `Checked with all ${figure(copies)} copies on the output belt.` : "Checked with every output inserter on the output belt."}${belt === "" ? "" : ` ${belt}`}${plain}${chests}${trial}` };
    }
    return { ...base, run_with_copies: true, every_copy_gets_items: short_copies.length === 0, output_belt, ...(trial !== "" && { copies_trial_text: trial.trimStart() }),
        sentence: `${copies > 1 ? `Checked with all ${figure(copies)} copies on the lanes they share.` : "Checked with every inserter on the lanes several of them take from."} ${items}${at_belt}.${plain}${chests}${trial}` };
}

/** "the inserter of copy 2 that takes iron gear wheel and copper plate": the name of an inserter with its copy */
function inserterOfCopy(inserter_id: number, copy: number, build: BuildToName): string {
    const name = inserterNameInText(inserter_id, build);
    const of_copy = /^inserter( \(inserter \d+\))?/.test(name) ? name.replace(/^inserter( \(inserter \d+\))?/, match => `${match} of copy ${copy}`) : `${name} of copy ${copy}`;
    return theName(of_copy);
}

/** The machine an inserter of the config puts into, named; undefined where it puts into no machine */
function sinkMachineOf(config: Config, inserter_id: number): string | undefined {
    const inserter = config.inserters.find((it, index) => (it.id ?? index + 1) === inserter_id);
    if (inserter?.sink.type !== "machine") return undefined;
    const sink_id = inserter.sink.id;
    const machine = config.machines.find(it => it.id === sink_id);
    return machine === undefined ? undefined : machineNameInText(machine, config.machines);
}

function causeOf(input: { config: Config; build: BuildToName; losses: readonly SharedLaneLoss[]; facts: readonly SharedLaneLossFacts[]; window_cycle_ticks: number;
    loads: ReturnType<typeof laneLoads> | null; lanes: string[] }): SharedLaneCause {
    const { config, build, losses, facts, window_cycle_ticks, loads } = input;
    const words = textWords();
    const factsOf = (loss: SharedLaneLoss) => facts[losses.indexOf(loss)];
    const graph_losses = losses.filter(loss => loss.output_line !== undefined && loss.join_full !== undefined);
    if (graph_losses.length > 0) {
        const copies = copiesAtFullJoin(graph_losses, true);
        const rows = graph_losses.map(loss => {
            const swings = loss.join_full!.target_swings ?? loss.alone_swings;
            return { copy: loss.copy, inserter_id: loss.inserter_id, missed: Math.max(0, swings - loss.swings), swings,
                belt_id: loss.belt_id, lane: loss.lane };
        });
        const missed = rows.reduce((total, row) => total + row.missed, 0);
        const swings = rows.reduce((total, row) => total + row.swings, 0);
        const alone = graph_losses.reduce((total, loss) => total + loss.alone_swings, 0);
        return {
            kind: "join",
            headline: { text: missedSentence(copies), data: { copies } },
            reason: { code: "target_full", data: { missed, swings } },
            cause: { text: "Hands were held on the output lines.", data: { copies: copies.map(it => ({ copy: it.copy })) } },
            spacing: null,
            where: { text: rows.map(row => `Inserter ${row.inserter_id}${row.copy > 1 ? ` of copy ${row.copy}` : ""} misses ${figure(row.missed)} of ${figure(row.swings)} swings on lane ${row.lane} of belt ${row.belt_id}.`).join(" "),
                data: { takers: rows.map(row => ({ ...row, items: [{ item: config.setpoint.item, missed: row.missed, swings: row.swings }] })) } },
            alone: { text: `With a separate belt for each inserter, they make ${figure(alone)} of ${figure(swings)} swings.`,
                data: { makes_all: alone >= swings, missed: Math.max(0, swings - alone), swings } },
            changes: null,
        };
    }
    const lane_losses = losses.filter(loss => loss.join_full === undefined);
    const kind = lane_losses.length > 0 ? "lane" as const : "join" as const;
    const ran = input.lanes.map(key => { const [belt_id, lane] = key.split("/").map(Number); return { belt_id, lane }; });
    if (kind === "join") {
        const at_join = copiesAtFullJoin(losses);
        const named = at_join.map(it => it.copy);
        const output_item = words.item(config.setpoint.item);
        const one = named.length === 1;
        const output_inserter = outputInserterOf(config);
        const swinger = (copy: number) => output_inserter === undefined ? `the output inserter of copy ${copy}` : inserterOfCopy(output_inserter, copy, build);
        const same = at_join.every(it => it.missed === at_join[0].missed && it.swings === at_join[0].swings && it.held_hands === at_join[0].held_hands && it.hands === at_join[0].hands);
        // the output belt run alone, with no lane taken from: the output inserters of each copy together, in line or on side belts
        const on_belt = losses.some(loss => loss.on_output_belt === true);
        const inserters = (copy: number) => `the output inserters of ${config.setpoint.copies > 1 ? `copy ${copy}` : "the build"}`;
        if (on_belt) {
            const alone_swings = losses.map(factsOf).find(it => it?.alone_output_swings !== undefined)?.alone_output_swings;
            const needed = at_join[0].swings;
            const makes_all = alone_swings !== undefined && alone_swings >= needed;
            const output_swings = at_join.map(it => ({ copy: it.copy, of: losses.filter(loss => loss.copy === it.copy).map(factsOf).find(facts => facts?.output_swings !== undefined)?.output_swings }));
            const swings: MissedSwings | undefined = output_swings.every(it => it.of !== undefined)
                ? { kind: "join", side_belt: config.output_belt?.side_belt !== undefined, copies: output_swings.map(it => ({ copy: it.copy, window_cycles: it.of!.made.length, made: [...it.of!.made], gives: it.of!.gives })) } : undefined;
            const named_by = (copy: number) => losses.find(loss => loss.copy === copy)?.inserter_id ?? 0;
            return {
                kind,
                headline: { text: missedSentence(at_join), data: { copies: at_join.map(({ copy, missed, swings }) => ({ copy, missed, swings })) } },
                reason: { code: "target_full", data: { missed: at_join.reduce((sum, it) => sum + it.missed, 0), swings: at_join.reduce((sum, it) => sum + it.swings, 0) } },
                cause: { text: named.map(copy => `The output belt has no room where ${inserters(copy)} drop.`).join(" "),
                    data: { copies: named.map(copy => ({ copy })) } },
                spacing: null,
                where: { text: at_join.map(it => `${capitalized(inserters(it.copy))} miss ${figure(it.missed)} of their ${figure(it.swings)} swings in ${losses[0].window_cycles} window cycles. `
                    + `${figure(it.held_hands)} of the ${figure(it.hands)} swings they make wait for room.`).join(" "),
                data: { takers: at_join.map(it => ({ copy: it.copy, inserter_id: named_by(it.copy), missed: it.missed, swings: it.swings,
                    items: [{ item: config.setpoint.item, missed: it.missed, swings: it.swings }] })) } },
                alone: { text: alone_swings === undefined ? "The run with each output inserter on a tile of its own does not record them."
                    : makes_all ? `With each on a tile of its own, the same inserters make all ${figure(needed)} swings. The clock is right for one copy.`
                        : `With each on a tile of its own, the same inserters make ${figure(alone_swings)} of the ${figure(needed)} swings their target needs.`,
                data: { makes_all, missed: alone_swings === undefined ? 0 : Math.max(0, needed - alone_swings), swings: needed } },
                changes: null,
                ...(swings !== undefined && { swings }),
            };
        }
        const where = same
            ? `${capitalized(swinger(at_join[0].copy))} misses ${figure(at_join[0].missed)} of its ${figure(at_join[0].swings)} swings in ${losses[0].window_cycles} window cycles`
                + (one ? "." : `, and so ${at_join.length === 2 ? "does that" : "do those"} of ${copiesNamed(named.slice(1))}.`)
                + ` ${figure(at_join[0].held_hands)} of the ${figure(at_join[0].hands)} swings ${one ? "it makes wait" : "each one makes wait"} for room.`
            : at_join.map(it => `${capitalized(swinger(it.copy))} misses ${figure(it.missed)} of its ${figure(it.swings)} swings in ${losses[0].window_cycles} window cycles. `
                + `${figure(it.held_hands)} of the ${figure(it.hands)} swings it makes wait for room.`).join(" ");
        const alone_swings = losses.map(factsOf).find(it => it?.alone_output_swings !== undefined)?.alone_output_swings;
        const needed = at_join[0].swings;
        const makes_all = alone_swings !== undefined && alone_swings >= needed;
        const output_swings = at_join.map(it => ({ copy: it.copy, of: losses.filter(loss => loss.copy === it.copy).map(factsOf).find(facts => facts?.output_swings !== undefined)?.output_swings }));
        const swings: MissedSwings | undefined = output_swings.every(it => it.of !== undefined)
            ? { kind: "join", side_belt: config.output_belt?.side_belt !== undefined, copies: output_swings.map(it => ({ copy: it.copy, window_cycles: it.of!.made.length, made: [...it.of!.made], gives: it.of!.gives })) } : undefined;
        return {
            kind,
            headline: { text: missedSentence(at_join), data: { copies: at_join.map(({ copy, missed, swings }) => ({ copy, missed, swings })) } },
            reason: { code: "target_full", data: { missed: at_join.reduce((sum, it) => sum + it.missed, 0), swings: at_join.reduce((sum, it) => sum + it.swings, 0) } },
            cause: { text: `The side ${one ? "belt" : "belts"} of ${copiesNamed(named)} ${one ? "is" : "are"} full where ${one ? "it joins" : "they join"} the ${output_item} output belt.`,
                data: { copies: named.map(copy => ({ copy })) } },
            spacing: null,
            where: { text: where, data: { takers: at_join.map(it => ({ copy: it.copy, inserter_id: output_inserter ?? 0, missed: it.missed, swings: it.swings,
                items: [{ item: config.setpoint.item, missed: it.missed, swings: it.swings }] })) } },
            alone: { text: alone_swings === undefined ? "The run of one copy alone does not record the output inserter."
                : makes_all ? `The same inserter makes all ${figure(needed)} swings. The clock is right for one copy.`
                    : `Alone, the same inserter makes ${figure(alone_swings)} of the ${figure(needed)} swings its target needs.`,
            data: { makes_all, missed: alone_swings === undefined ? 0 : Math.max(0, needed - alone_swings), swings: needed } },
            changes: null,
            ...(swings !== undefined && { swings }),
        };
    }
    // a lane loss: each copy short, each of its takers with its items, and what stopped its missed swings
    const short = copiesShortOn(lane_losses);
    const takers = new Map<string, { copy: number; inserter_id: number; items: { item: ItemRef; missed: number; swings: number; short_swings: number; hand: number;
        lanes: { belt_id: number; lane: number }[] }[]; stops?: MissedSwingStops; swings?: TakerSwings; window_cycles: number }>();
    for (const loss of lane_losses) {
        const key = `${loss.copy}|${loss.inserter_id}`;
        const taker = takers.get(key) ?? { copy: loss.copy, inserter_id: loss.inserter_id, items: [], window_cycles: loss.window_cycles };
        taker.items.push({ item: loss.item, missed: Math.max(0, loss.alone_swings - loss.swings), swings: loss.alone_swings, short_swings: loss.short_swings, hand: factsOf(loss)?.hand ?? 0,
            lanes: [loss.lane, ...(loss.other_lanes ?? []).map(other => other.lane)].map(lane => ({ belt_id: loss.belt_id, lane })) });
        taker.stops ??= factsOf(loss)?.stops;
        taker.swings ??= factsOf(loss)?.swings;
        takers.set(key, taker);
    }
    const of_takers = [...takers.values()].sort((a, b) => a.copy - b.copy || a.inserter_id - b.inserter_id);
    const where = of_takers.map(taker => {
        const missed = taker.items.reduce((sum, it) => sum + it.missed, 0), swings = taker.items.reduce((sum, it) => sum + it.swings, 0);
        const by_item = taker.items.length < 2 ? "" : `: ${listedInText(taker.items.map(it => `${figure(it.missed)} with ${words.item(it.item)}`))}`;
        const hands = new Set(taker.items.map(it => it.hand));
        const fewer_items = taker.items.reduce((sum, it) => sum + it.short_swings, 0);
        const hand = fewer_items > 0 ? ` ${figure(fewer_items)} of the swings it makes carry fewer items.` : hands.size === 1 ? ` Each swing is a hand of ${figure([...hands][0])}.` : "";
        return `${capitalized(inserterOfCopy(taker.inserter_id, taker.copy, build))} misses ${figure(missed)} of its ${figure(swings)} swings in ${taker.window_cycles} window cycles${by_item}.${hand}`;
    }).join(" ");
    // the cause, copy by copy, only where its missed swings by window cycle add up to its swings missed
    const cause_parts: ({ copy: number } & Partial<MissedSwingStops>)[] = [];
    const cause_texts: string[] = [];
    const spacing_items = new ItemSet();
    let spacing_facts: SharedLaneLossFacts | undefined;
    for (const copy of short) {
        const own = of_takers.filter(it => it.copy === copy.copy);
        const stops = own.map(it => it.stops);
        if (stops.some(it => it === undefined)) continue;
        const sum = (key: "missed" | "lane_empty" | "gap_from_copy_before" | "machine_full" | "both" | "neither") => stops.reduce((total, it) => total + it![key], 0);
        const total = sum("missed");
        if (total !== copy.missed || total === 0) continue;
        const found = { missed: total, lane_empty: sum("lane_empty"), gap_from_copy_before: sum("gap_from_copy_before"), machine_full: sum("machine_full"),
            both: sum("both"), neither: sum("neither"), lane_items: [...new ItemSet(stops.flatMap(it => it!.lane_items))], gap_items: [...new ItemSet(stops.flatMap(it => it!.gap_items))] };
        cause_parts.push({ copy: copy.copy, ...found });
        const of_total = (count: number) => count === total ? "" : `In ${figure(count)} of the ${figure(total)} missed swings, `;
        const lanesOfItems = (items: readonly ItemRef[]) => lanesNamed(ran.filter(it => items.some(entry => sameItem(entry, config.belts.find(belt => belt.id === it.belt_id)?.lanes[it.lane - 1]?.ingredient ?? null))), config, build);
        const sentences: string[] = [];
        if (found.gap_from_copy_before > 0) {
            const prefix = of_total(found.gap_from_copy_before);
            sentences.push(`${prefix}${prefix === "" ? "The" : "the"} gap that copy ${copy.copy - 1} leaves on ${lanesOfItems(found.gap_items)} reaches copy ${copy.copy} when its inserter must pick up.`);
            found.gap_items.forEach(it => spacing_items.add(it));
            spacing_facts ??= lane_losses.filter(loss => loss.copy === copy.copy).map(factsOf).find(it => it !== undefined);
        }
        const empty_other = found.lane_empty - found.gap_from_copy_before;
        if (empty_other > 0) {
            const prefix = of_total(empty_other);
            sentences.push(`${prefix}${prefix === "" ? "C" : "c"}opy ${copy.copy} finds ${lanesOfItems(found.lane_items)} empty in the reach of its inserter while its hand fills.`);
        }
        if (found.machine_full > 0) {
            const machines = [...new Set(own.map(it => sinkMachineOf(config, it.inserter_id)))];
            // "the assembling machine 3 of copy 2 that makes automation science pack"
            const machine = machines.length === 1 && machines[0] !== undefined
                ? `the ${/ that makes /.test(machines[0]) ? machines[0].replace(/ that makes /, ` of copy ${copy.copy} that makes `) : `${machines[0]} of copy ${copy.copy}`}`
                : `the machine of copy ${copy.copy}`;
            const prefix = of_total(found.machine_full);
            sentences.push(`${prefix}${prefix === "" ? capitalized(machine) : machine} has its output full and takes no more items.`
                + (found.both === 0 ? "" : found.both === total ? " Each of them shows both." : ` ${figure(found.both)} of the ${figure(total)} show both.`));
        }
        if (found.neither > 0) sentences.push(`${of_total(found.neither) === "" ? "In each" : `In ${figure(found.neither)} of the ${figure(total)}`}, the run shows neither an empty reach nor a full output.`);
        cause_texts.push(sentences.join(" "));
    }
    // the reason from the spacing: only where the run shows the copy before's gap
    let spacing: SharedLaneCause["spacing"] = null;
    if (spacing_facts !== undefined && spacing_items.size > 0) {
        const gap_lanes = ran.filter(it => {
            const item = config.belts.find(belt => belt.id === it.belt_id)?.lanes[it.lane - 1]?.ingredient;
            return item != null && spacing_items.has(item);
        });
        const lane_facts = laneFactsOfConfig(config);
        const take_all = loads !== null && gap_lanes.every(it => {
            const load = loads.find(one => one.kind === "take" && one.belt_id === it.belt_id && one.lanes.length === 1 && one.lanes[0] === it.lane);
            return load !== undefined && load.items_per_second.toDecimal() * config.setpoint.copies >= ratio(lane_facts.of(it.belt_id, it.lane as 1 | 2).supply_rate) - 1e-9;
        });
        const items = listedInText([...spacing_items].map(words.item));
        spacing = {
            text: `The copies stand ${figure(spacing_facts.step_tiles)} tiles apart. It takes ${figure(spacing_facts.travel_ticks)} ticks for items to travel between copies, `
                + `and the window cycle is ${figure(window_cycle_ticks)} ticks.`
                + (take_all ? ` The ${figure(config.setpoint.copies)} copies take every ${items} the ${gap_lanes.length === 1 ? "lane brings" : `${gap_lanes.length === 2 ? "two " : ""}lanes bring`}, so the gap does not close on the way.` : ""),
            data: { step_tiles: spacing_facts.step_tiles, travel_ticks: spacing_facts.travel_ticks, window_cycle_ticks, take_all },
        };
    }
    // the reason beside the status: belt gaps where at least one missed swing shows the copy before's gap; unknown where none
    // shows the gap or a full output
    const with_gap = cause_parts.reduce((sum, it) => sum + (it.gap_from_copy_before ?? 0), 0);
    const with_full = cause_parts.reduce((sum, it) => sum + (it.machine_full ?? 0), 0);
    const reason: SharedLaneCause["reason"] = with_gap > 0
        ? { code: "belt_gaps", data: { missed: cause_parts.reduce((sum, it) => sum + (it.missed ?? 0), 0), with_gap } }
        : with_full === 0 ? { code: "unknown", data: { missed: short.reduce((sum, it) => sum + it.missed, 0) } } : undefined;
    // the swings, window cycle by window cycle, of the copies of the cause part: from the same record as their counts
    const of_cause = of_takers.filter(taker => cause_parts.some(it => it.copy === taker.copy));
    const swings: MissedSwings | undefined = cause_parts.length === 0 || of_cause.some(taker => taker.swings === undefined) ? undefined : {
        kind: "lane",
        rows: of_cause.map(taker => {
            const alone = taker.swings!.alone;
            const lanes = [...new Map(taker.items.flatMap(it => it.lanes).map(it => [`${it.belt_id}/${it.lane}`, it])).values()];
            // its items in the order of their lanes, belt by belt and lane 1 first
            const at = (item: ItemRef) => Math.min(...taker.items.filter(it => sameItem(it.item, item)).flatMap(it => it.lanes.map(lane => lane.belt_id * 3 + lane.lane)));
            const items = [...taker.swings!.items].sort((a, b) => (at(a) - at(b)) || 0);
            return { copy: taker.copy, inserter_id: taker.inserter_id, items, lanes: lanes.sort((a, b) => a.belt_id - b.belt_id || a.lane - b.lane), window_cycles: alone.length,
                swings_per_window_cycle: alone.every(it => it === alone[0]) && alone.length > 0 ? alone[0] : [...alone], missed: taker.swings!.missed.map(it => ({ ...it })) };
        }),
    };
    // one copy alone: the copy that misses the most
    const worst = [...short].sort((a, b) => b.missed - a.missed || a.copy - b.copy)[0];
    const worst_takers = of_takers.filter(it => it.copy === worst.copy).map(it => it.inserter_id);
    const plural = worst_takers.length > 1;
    const alone = { text: `The same ${plural ? "inserters make" : "inserter makes"} all ${figure(worst.swings)} swings. The clock is right for one copy.`, data: { makes_all: true, missed: 0, swings: worst.swings } };
    return {
        kind,
        headline: { text: missedSentence(short), data: { copies: short } },
        cause: cause_texts.length === 0 ? null : { text: cause_texts.join(" "), data: { copies: cause_parts } },
        ...(reason !== undefined && { reason }),
        spacing,
        where: { text: where, data: { takers: of_takers.map(it => ({ copy: it.copy, inserter_id: it.inserter_id, missed: it.items.reduce((s, x) => s + x.missed, 0),
            swings: it.items.reduce((s, x) => s + x.swings, 0), items: it.items.map(({ item, missed, swings }) => ({ item, missed, swings })) })) } },
        alone,
        changes: null,
        ...(swings !== undefined && { swings }),
    };
}

/** Each clock's "what changes it" with another clock of the same result (other-clocks.ts) */
export { withOtherClocks } from "./other-clocks";
