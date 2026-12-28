import { ItemSet, sameItem, type ItemRef } from '../../data/item-ref';
import { endsOfDrops } from '../../config/output-lines-plan';
import { outputBeltsNotRun, outputLineDropKey, outputLineOf } from '../../entities/belt/join/output-line';
import type { OutputLinesEvidence } from '../plan/core-result';
import type { Config } from '../../config/schema';
import { default_logger, type Logger } from '../../common/logger';
import { laneLoads, laneLoadsWithSides, outputLinesLoads } from '../../config/lane-capacity-validator';
import { carriedItemsOf, laneFactsOfConfig } from '../../entities/traits/build-traits';
import { buildToNameOf } from '../names/build-names';
import { capitalized, chestNameInText, inserterNameInText, listedInText, textWords, theName, type BuildToName } from '../names/entity-name';
import { machineNameInText } from '../names/machine-name';
import { figure } from './other-clocks';
import { modelLanesOf, takerSpacingUnknown } from './shared-lane-lanes';
import type { CopiesTrialVerdict } from './shared-lane-trial';
import { assumedCopySpacings, droppedOntoSharedLanes, type MissedSwingStops, type SharedLaneJudgement, type SharedLaneLoss, type SharedLaneLossFacts, type TakerSwings } from './shared-lane-verdict-types';
import { copiesRecoveryCoverage, isNotChecked, sharedLanesNotChecked } from '../assessment';
import { buildLanesOf, copiesAtFullJoin, copiesNamed, copiesShortOn, lanesNamed, missedSentence, onLane, outputEndsOf, outputInserterOf, ratio, rounded, rowStatusOf, sharedLanesOf, togetherOf } from './checked-lanes-types';
import type { BuildLane, CheckedLaneProvenance, CheckedLaneRow, CheckedLaneState, CheckedLanes, CheckedLanesInput, CheckedLine, LaneNotCheckedReason, LaneTogether, MissedSwings, SharedLaneCause } from './checked-lanes-types';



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
            return { label: "Rate fits", sentence: copies > 1
                ? `The ${figure(copies)} copies together drop no more than this lane carries. Not simulated: a copy that drops onto a belt that already carries the other copies' items.`
                : "This build drops no more than this lane carries. Not simulated: items that already lie on the belt where it drops." };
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
        case "drops_more_than_lane_carries": return reason.data.copies > 1
            ? `The ${figure(reason.data.copies)} copies together drop more than this lane carries.` : "This build drops more than this lane carries.";
        case "build_drops_onto_belt": return DROPPED_ONTO;
        case "check_stopped": return sharedLanesNotChecked(reason.data.message).text;
        case "missing_feature": return sharedLanesNotChecked(reason.data.message, "missing_feature").text;
        case "output_belt_not_run": return OUTPUT_BELT_NOT_RUN;
        case "output_belt_not_modelled": return OUTPUT_BELT_NOT_MODELLED;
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

const OUTPUT_BELT_NOT_MODELLED = "The output belt is not checked. The simulator runs only turbo belts with stacks of 4 here.";


/** The terminal lanes of the output lines the check ran, by "belt/lane", each with the keys of the drops that reach it (`outputLineDropKey`) */
function modelledOutputLanes(config: Config, evidence: OutputLinesEvidence | undefined): Map<string, Set<string>> {
    if (config.output_lines === undefined || evidence === undefined) return new Map();
    const line = outputLineOf(config);
    if (line === null || line.drops.size === 0) return new Map();
    const drops = [...line.drops.values()];
    const reaches = endsOfDrops({ line, drops });
    const graph = new Set(evidence.statuses.filter(it => it.status === "graph").map(it => outputLineDropKey(it.inserter, it.copy)));
    const carried = carriedItemsOf(config);
    const fallback_belts = new Set(config.inserters.flatMap((inserter, index) => {
        if (inserter.sink.type !== "belt" || !carried(index).has(config.setpoint.item)) return [];
        const id = inserter.id ?? index + 1;
        const all = Array.from({ length: Math.ceil(config.setpoint.copies) }, (_, copy) => outputLineDropKey(id, copy + 1));
        return all.every(key => graph.has(key)) ? [] : [inserter.sink.id];
    }));
    return new Map(line.terminal_lanes.flatMap(terminal => {
        const contributors = drops.filter(drop => reaches.get(outputLineDropKey(drop.inserter, drop.copy))?.includes(terminal.line));
        return !fallback_belts.has(terminal.belt) && contributors.length > 0 && contributors.every(drop => graph.has(outputLineDropKey(drop.inserter, drop.copy)))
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
    // the output belt of the run: the config's hand section where the simulator can run it, or its output lines where a component of them installed
    const lines_ran = judged !== null && !("stopped" in judged) && judged.output_lines?.statuses.some(it => it.status === "graph") === true;
    const belts_not_run = outputBeltsNotRun(config);
    const states_run_belt = config.output_belt !== undefined && belts_not_run.size === 0;
    const belt_ran = states_run_belt || lines_ran;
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
    const stated_output_belt = states_run_belt && ends.belts.size === 1 ? [...ends.belts][0] : undefined;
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
    const trial_failed = copiesRecoveryCoverage(copies_trial) === "failed";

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
            if (lane.role === "output" && belts_not_run.has(lane.belt_id)) return { kind: "not_checked", reason: { code: "output_belt_not_modelled" } };
            if (!plain_output && dropped.has(key) && !modelled.has(key)) return { kind: "not_checked", reason: { code: "build_drops_onto_belt" } };
            if (stopped !== null) {
                return { kind: "not_checked", reason: { code: stopped.code === "missing_feature" ? "missing_feature" : "check_stopped", data: { message: stopped.reason } } };
            }
            if (plain_output) {
                if (together === null || together.carries_per_second === undefined) return { kind: "not_checked", reason: { code: "drop_rate_unknown" } };
                return together.items_per_second <= together.carries_per_second + 1e-9
                    ? { kind: "rate_fits", drop_per_second: together.items_per_second, carries_per_second: together.carries_per_second }
                    : { kind: "not_checked", reason: { code: "drops_more_than_lane_carries", data: { copies } } };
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
    withCopySpacingLabels(rows, ran_rows, config, judgement, input.logger ?? default_logger);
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
        // a copy behind on the output belt itself, not by a taker short on a lane: the output inserters of each copy together, in line or on side belts
        const on_belt = losses.some(loss => loss.on_output_belt === true);
        const inserters = (copy: number) => `the output inserters of ${config.setpoint.copies > 1 ? `copy ${copy}` : "the build"}`;
        if (on_belt) {
            const alone_swings = losses.map(factsOf).find(it => it?.alone_output_swings !== undefined)?.alone_output_swings;
            const needed = at_join[0].swings;
            const makes_all = alone_swings !== undefined && alone_swings >= needed;
            const output_swings = at_join.map(it => ({ copy: it.copy, of: losses.filter(loss => loss.copy === it.copy).map(factsOf).find(facts => facts?.output_swings !== undefined)?.output_swings }));
            const swings: MissedSwings | undefined = output_swings.every(it => it.of !== undefined)
                ? { kind: "join", side_belt: config.output_belt?.side_belt !== undefined, copies: output_swings.map(it => ({ copy: it.copy, window_cycles: it.of!.made.length, made: [...it.of!.made], gives: it.of!.gives })) } : undefined;
            const namedBy = (copy: number) => losses.find(loss => loss.copy === copy && loss.on_output_belt === true)?.inserter_id ?? output_inserter ?? 0;
            return {
                kind,
                headline: { text: missedSentence(at_join), data: { copies: at_join.map(({ copy, missed, swings }) => ({ copy, missed, swings })) } },
                reason: { code: "target_full", data: { missed: at_join.reduce((sum, it) => sum + it.missed, 0), swings: at_join.reduce((sum, it) => sum + it.swings, 0) } },
                cause: { text: named.map(copy => `The output belt has no room where ${inserters(copy)} drop.`).join(" "),
                    data: { copies: named.map(copy => ({ copy })) } },
                spacing: null,
                where: { text: at_join.map(it => `${capitalized(inserters(it.copy))} miss ${figure(it.missed)} of their ${figure(it.swings)} swings in ${losses[0].window_cycles} periods. `
                    + `${figure(it.held_hands)} of the ${figure(it.hands)} swings they make wait for room.`).join(" "),
                data: { takers: at_join.map(it => ({ copy: it.copy, inserter_id: namedBy(it.copy), missed: it.missed, swings: it.swings,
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
            ? `${capitalized(swinger(at_join[0].copy))} misses ${figure(at_join[0].missed)} of its ${figure(at_join[0].swings)} swings in ${losses[0].window_cycles} periods`
                + (one ? "." : `, and so ${at_join.length === 2 ? "does that" : "do those"} of ${copiesNamed(named.slice(1))}.`)
                + ` ${figure(at_join[0].held_hands)} of the ${figure(at_join[0].hands)} swings ${one ? "it makes wait" : "each one makes wait"} for room.`
            : at_join.map(it => `${capitalized(swinger(it.copy))} misses ${figure(it.missed)} of its ${figure(it.swings)} swings in ${losses[0].window_cycles} periods. `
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
        return `${capitalized(inserterOfCopy(taker.inserter_id, taker.copy, build))} misses ${figure(missed)} of its ${figure(swings)} swings in ${taker.window_cycles} periods${by_item}.${hand}`;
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
        const ofTotal = (count: number) => count === total ? "" : `In ${figure(count)} of the ${figure(total)} missed swings, `;
        const lanesOfItems = (items: readonly ItemRef[]) => lanesNamed(ran.filter(it => items.some(entry => sameItem(entry, config.belts.find(belt => belt.id === it.belt_id)?.lanes[it.lane - 1]?.ingredient ?? null))), config, build);
        const sentences: string[] = [];
        if (found.gap_from_copy_before > 0) {
            const prefix = ofTotal(found.gap_from_copy_before);
            sentences.push(`${prefix}${prefix === "" ? "The" : "the"} gap that copy ${copy.copy - 1} leaves on ${lanesOfItems(found.gap_items)} reaches copy ${copy.copy} when its inserter must pick up.`);
            found.gap_items.forEach(it => spacing_items.add(it));
            spacing_facts ??= lane_losses.filter(loss => loss.copy === copy.copy).map(factsOf).find(it => it !== undefined);
        }
        const empty_other = found.lane_empty - found.gap_from_copy_before;
        if (empty_other > 0) {
            const prefix = ofTotal(empty_other);
            sentences.push(`${prefix}${prefix === "" ? "C" : "c"}opy ${copy.copy} finds ${lanesOfItems(found.lane_items)} empty in the reach of its inserter while its hand fills.`);
        }
        if (found.machine_full > 0) {
            const machines = [...new Set(own.map(it => sinkMachineOf(config, it.inserter_id)))];
            // "the assembling machine 3 of copy 2 that makes automation science pack"
            const machine = machines.length === 1 && machines[0] !== undefined
                ? `the ${/ that makes /.test(machines[0]) ? machines[0].replace(/ that makes /, ` of copy ${copy.copy} that makes `) : `${machines[0]} of copy ${copy.copy}`}`
                : `the machine of copy ${copy.copy}`;
            const prefix = ofTotal(found.machine_full);
            sentences.push(`${prefix}${prefix === "" ? capitalized(machine) : machine} has its output full and takes no more items.`
                + (found.both === 0 ? "" : found.both === total ? " Each of them shows both." : ` ${figure(found.both)} of the ${figure(total)} show both.`));
        }
        if (found.neither > 0) sentences.push(`${ofTotal(found.neither) === "" ? "In each" : `In ${figure(found.neither)} of the ${figure(total)}`}, the run shows neither an empty reach nor a full output.`);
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
                + `and the period is ${figure(window_cycle_ticks)} ticks.`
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
