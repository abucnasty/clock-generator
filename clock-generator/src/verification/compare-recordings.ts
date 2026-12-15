import { sameItem } from "../data/item-ref";
import { Config } from "../config";
import { createEntityRegistryFromConfig } from "../crafting/sequence/config-registry";
import { configuredHandSize, Entity, EntityId } from "../entities";
import { clockWindowCycles, outputPerWindowCycle, WindowCycleRange, recipesMaking } from "../harness/recording-output";
import { EntityMatch } from "./entity-matching";
import { expandChangeList, Recording, recordedClockWindowCycle } from "./recording";
import { extractTransfers } from "./recording-history";
import { wakeUpsOfRecording } from "./recording-wake-ups";

/** A recording with which of the config's entities each of its own is, and the sample it is read from */
interface ComparedRecording {
    recording: Recording;
    match: EntityMatch;
    /** Samples before this one are left out: the start-up of a simulated run */
    from_sample?: number;
}

interface CompareRecordingsOptions {
    /** Items the build is expected to put out in each window cycle */
    expected_output_per_window_cycle?: number;
    /**
     * Config ids of inserters whose swings do not repeat with the clock: a fuel inserter on a clock of its own. Their
     * states are compared by how much of the time they show, not position by position.
     */
    free_running_inserter_ids?: ReadonlySet<number>;
    /**
     * Items a window cycle by which what an inserter moves, or a machine finishes, may differ between the two. A hand more
     * or less over the window cycles compared is allowed on top: a build that takes several window cycles to repeat is cut off
     * at another place in each.
     */
    items_tolerance: number;
    /** Share of the time the two have to show the same state for an entity not to be marked as different */
    state_agreement: number;
}

const DEFAULT_COMPARE_RECORDINGS_OPTIONS: CompareRecordingsOptions = {
    items_tolerance: 0.5,
    state_agreement: 0.95,
};

/** A stretch of clock positions at which the two show the same state less than half the time, with the state each mostly shows */
interface StateDifference {
    from: number;
    to: number;
    game: string;
    sim: string;
}

interface StateComparison {
    /** Share of the time the two show the same state, laid over each other clock position by clock position */
    agreement: number;
    /**
     * How alike the two are in how much of the time they show each state, wherever in the window cycle: an entity the
     * clock does not hold to a place in the window cycle, like the inserters of a loop of machines, can only be judged by this
     */
    share_agreement: number;
    /** Share of the time in each state */
    game: Record<string, number>;
    sim: Record<string, number>;
    /** Longest first; empty for an inserter that runs free of the clock */
    differences: StateDifference[];
}

interface WindowCycleCount {
    mean: number;
    min: number;
    max: number;
}

interface InserterComparison {
    config_id: number;
    /** Its ends, e.g. "belt 2 -> machine 3" */
    label: string;
    /** Items dropped in a window cycle */
    game_items: WindowCycleCount;
    sim_items: WindowCycleCount;
    /** Hands emptied in a window cycle, on average */
    game_swings: number;
    sim_swings: number;
    game_wake_ups_per_minute: number;
    sim_wake_ups_per_minute: number;
    states: StateComparison;
}

interface MachineComparison {
    config_id: number;
    recipe: string;
    /** Crafts and productivity bars finished in a window cycle */
    game_finished: WindowCycleCount;
    sim_finished: WindowCycleCount;
    states: StateComparison;
}

interface OutputComparison {
    expected_per_window_cycle: number | null;
    /** Items put out in each complete window cycle */
    game: number[];
    sim: number[];
}

interface RecordingComparison {
    /** Positions the clock counts, the same in both */
    clock_ticks: number;
    game_window_cycles: number;
    sim_window_cycles: number;
    output: OutputComparison;
    inserters: InserterComparison[];
    machines: MachineComparison[];
    game_wake_ups_per_minute: number;
    sim_wake_ups_per_minute: number;
    /** What makes the simulated run a different run than the recorded one: items moved, not the states shown */
    issues: string[];
    /** Worth knowing, and no difference between the two */
    notes: string[];
}

interface Side {
    recording: Recording;
    match: EntityMatch;
    window_cycles: WindowCycleRange[];
    positions: number[];
}

function sideOf(compared: ComparedRecording): Side {
    const positions = compared.recording.clock?.values ?? [];
    // a window cycle that starts with the recording is left out: what a hand dropped on its first tick cannot be told
    // without the sample before it, and a build may still be settling into its clock there
    const from = Math.max(compared.from_sample ?? 0, 1);
    return {
        recording: compared.recording,
        match: compared.match,
        window_cycles: clockWindowCycles(positions).filter(window_cycle => window_cycle.start >= from),
        positions,
    };
}

function windowCycleCount(values: number[]): WindowCycleCount {
    if (values.length === 0) {
        return { mean: 0, min: 0, max: 0 };
    }
    return { mean: values.reduce((sum, value) => sum + value, 0) / values.length, min: Math.min(...values), max: Math.max(...values) };
}

/** Items that left a hand in each window cycle: every fall of the held count, as a hand goes onto a belt a stack at a time */
function dropsPerWindowCycle(held: number[], window_cycles: WindowCycleRange[]): number[] {
    return window_cycles.map(window_cycle => {
        let items = 0;
        for (let i = Math.max(window_cycle.start, 1); i < window_cycle.end; i++) {
            if (held[i] < held[i - 1]) {
                items += held[i - 1] - held[i];
            }
        }
        return items;
    });
}

/** How often each state shows at each clock position over the window cycles, and over all of them */
function stateCounts(states: string[], side: Side, clock_ticks: number): { by_position: Map<string, number>[]; total: Map<string, number>; samples: number } {
    const by_position: Map<string, number>[] = Array.from({ length: clock_ticks }, () => new Map());
    const total = new Map<string, number>();
    let samples = 0;
    for (const window_cycle of side.window_cycles) {
        for (let i = window_cycle.start; i < window_cycle.end; i++) {
            const at = by_position[side.positions[i]];
            if (at === undefined) {
                continue;
            }
            at.set(states[i], (at.get(states[i]) ?? 0) + 1);
            total.set(states[i], (total.get(states[i]) ?? 0) + 1);
            samples++;
        }
    }
    return { by_position, total, samples };
}

const sumOf = (counts: Map<string, number>): number => Array.from(counts.values()).reduce((sum, count) => sum + count, 0);

function sharesOf(counts: Map<string, number>): Record<string, number> {
    const sum = sumOf(counts);
    return Object.fromEntries(Array.from(counts, ([state, count]) => [state, sum === 0 ? 0 : count / sum]));
}

/** The part of two distributions that is the same: 1 when they are equal, 0 when they share no state */
function overlap(a: Map<string, number>, b: Map<string, number>): number {
    const [sum_a, sum_b] = [sumOf(a), sumOf(b)];
    if (sum_a === 0 || sum_b === 0) {
        return 0;
    }
    let shared = 0;
    for (const [state, count] of a) {
        shared += Math.min(count / sum_a, (b.get(state) ?? 0) / sum_b);
    }
    return shared;
}

function mostCommon(counts: Map<string, number>): string {
    let best = "";
    let most = -1;
    for (const [state, count] of counts) {
        if (count > most) {
            best = state;
            most = count;
        }
    }
    return best;
}

/** How many times a bar starts over at each clock position, over the window cycles of a side: it falls where a craft finishes */
function barResets(bar: number[], side: Side, clock_ticks: number): number[] {
    const resets = new Array<number>(clock_ticks).fill(0);
    for (const window_cycle of side.window_cycles) {
        for (let i = Math.max(window_cycle.start, 1); i < window_cycle.end; i++) {
            if (bar[i] < bar[i - 1] && side.positions[i] < clock_ticks) {
                resets[side.positions[i]]++;
            }
        }
    }
    return resets;
}

/**
 * Ticks by which the crafting bar of the simulator starts over before (negative) or after (positive) the game's: the
 * shift around the window cycle that lays most of the game's resets on the simulator's, the smaller shift where two do
 * equally well. Null when either side shows no reset.
 */
function barOffset(game_bar: number[], game: Side, sim_bar: number[], sim: Side, clock_ticks: number): number | null {
    const [game_resets, sim_resets] = [barResets(game_bar, game, clock_ticks), barResets(sim_bar, sim, clock_ticks)];
    if (!game_resets.some(count => count > 0) || !sim_resets.some(count => count > 0)) {
        return null;
    }
    const half = Math.floor(clock_ticks / 2);
    let best = { shift: 0, matched: -1 };
    for (let shift = -half; shift <= half; shift++) {
        let matched = 0;
        game_resets.forEach((count, position) => {
            // a reset of both at one place counts as many times as the fewer of the two shows it
            matched += Math.min(count / game.window_cycles.length, sim_resets[(position + shift + clock_ticks) % clock_ticks] / sim.window_cycles.length);
        });
        if (matched > best.matched + 1e-9 || Math.abs(matched - best.matched) <= 1e-9 && Math.abs(shift) < Math.abs(best.shift)) {
            best = { shift, matched };
        }
    }
    return best.shift;
}

/** A clock position is one where the two differ when they show the same state there less than this much of the time */
const DIFFERENT_BELOW = 0.5;

function compareStates(game_states: string[], game: Side, sim_states: string[], sim: Side, clock_ticks: number, by_position: boolean): StateComparison {
    const game_counts = stateCounts(game_states, game, clock_ticks);
    const sim_counts = stateCounts(sim_states, sim, clock_ticks);
    const shares = { game: sharesOf(game_counts.total), sim: sharesOf(sim_counts.total) };
    const share_agreement = overlap(game_counts.total, sim_counts.total);
    if (!by_position) {
        return { agreement: share_agreement, share_agreement, ...shares, differences: [] };
    }
    let agreement = 0;
    let positions = 0;
    const differences: StateDifference[] = [];
    for (let position = 0; position < clock_ticks; position++) {
        const [at_game, at_sim] = [game_counts.by_position[position], sim_counts.by_position[position]];
        if (at_game.size === 0 || at_sim.size === 0) {
            continue;
        }
        positions++;
        const same = overlap(at_game, at_sim);
        agreement += same;
        const [game_state, sim_state] = [mostCommon(at_game), mostCommon(at_sim)];
        // two states that each show half the time at a position are no difference, whichever is the more common
        if (game_state === sim_state || same >= DIFFERENT_BELOW) {
            continue;
        }
        const last = differences[differences.length - 1];
        if (last && last.to === position - 1 && last.game === game_state && last.sim === sim_state) {
            last.to = position;
        } else {
            differences.push({ from: position, to: position, game: game_state, sim: sim_state });
        }
    }
    differences.sort((a, b) => (b.to - b.from) - (a.to - a.from) || a.from - b.from);
    return { agreement: positions === 0 ? 0 : agreement / positions, share_agreement, ...shares, differences };
}

/**
 * Where the build that was recorded is not the build the config describes: the stack size of an inserter, and which
 * of the two items on its belt it takes first. A clock made for the config is not a clock for that build, and the
 * simulator laid against it differs in ways that look like a rule of the game it is missing. The utility science
 * scaffolds had one inserter at a stack size of 12 where the config said 16, which read as an open divergence for
 * two days.
 */
export function buildDifferences(recording: Recording, match: EntityMatch, config: Config): string[] {
    const differences: string[] = [];
    // on a copy: making the entities has been seen to write into the config it is given
    const registry = createEntityRegistryFromConfig(structuredClone(config));
    const configured = new Map(config.inserters.map((inserter, index) => [inserter.id ?? index + 1, inserter]));
    for (const recorded of recording.inserters) {
        const config_id = match.inserters.get(recorded.id);
        const inserter = config_id === undefined ? undefined : configured.get(config_id);
        if (config_id === undefined || inserter === undefined) {
            continue;
        }
        const label = `Inserter ${config_id} (${inserter.source.type} ${inserter.source.id} -> ${inserter.sink.type} ${inserter.sink.id})`;
        const hand = configuredHandSize(inserter);
        if (recorded.stack_size !== hand) {
            differences.push(`${label} has a stack size of ${recorded.stack_size} in the recorded build and ${hand} in the config.`);
        }
        const near_lane = recorded.source.near_lane;
        if (near_lane === undefined) {
            continue;
        }
        const lanes = recording.config.belts.find(belt => belt.id === recorded.source.id)?.lanes ?? [];
        const near_item = lanes[near_lane - 1]?.ingredient;
        const far_item = lanes[2 - near_lane]?.ingredient;
        const entity = registry.getEntityByIdOrThrow(EntityId.forInserter(config_id));
        const taken = Entity.isInserter(entity) ? Array.from(entity.filtered_items) : [];
        if (near_item && far_item && near_item !== far_item && taken.some(entry => sameItem(entry, near_item)) && taken.findIndex(entry => sameItem(entry, far_item)) >= 0
            && taken.findIndex(entry => sameItem(entry, far_item)) < taken.findIndex(entry => sameItem(entry, near_item))) {
            differences.push(`${label} is nearest to the lane of ${near_item} in the recorded build and takes it before ${far_item}; `
                + `the config has it take ${far_item} first. Set near_lane on its source to the lane of ${near_item}.`);
        }
    }
    return differences;
}

/**
 * Lays a recording of the game against a run of the simulator in the same format (see simulated-recording.ts): what
 * every inserter moved and every machine finished in a window cycle, the state each showed at each position of the
 * clock, and the wake-ups. Both are read the same way, so a difference is one between the game and the simulator
 * and not between two ways of counting.
 *
 * The two are not laid tick against tick: they start from different stocks, and a build can take several window cycles to
 * repeat. Each is folded over the positions of the clock instead, over its complete window cycles.
 */
export function compareRecordings(
    game_recording: ComparedRecording,
    sim_recording: ComparedRecording,
    config: Config,
    options: Partial<CompareRecordingsOptions> = {},
): RecordingComparison {
    const { expected_output_per_window_cycle, free_running_inserter_ids, items_tolerance } = { ...DEFAULT_COMPARE_RECORDINGS_OPTIONS, ...options };
    const game = sideOf(game_recording);
    const sim = sideOf(sim_recording);
    const issues: string[] = buildDifferences(game.recording, game.match, config)
        .map(difference => `The config does not describe the recorded build. ${difference}`);
    const notes: string[] = [];
    // a hand, or a craft, more or less over the window cycles compared
    const window_cycles_compared = Math.max(1, Math.min(game.window_cycles.length, sim.window_cycles.length));

    const game_clock = recordedClockWindowCycle(game.recording);
    const clock_ticks = recordedClockWindowCycle(sim.recording) ?? 0;
    if (game_clock === null) {
        issues.push("The recording has no clock values, so it cannot be laid against the clock: was the clock combinator part of what was recorded?");
    } else if (game_clock !== clock_ticks) {
        issues.push(`The recorded clock counts ${game_clock} ticks, the clock of this config ${clock_ticks}: the blueprint that was recorded is not this clock.`);
    }
    if (game.window_cycles.length === 0 && game_clock !== null) {
        issues.push("The recording does not hold one complete clock period.");
    }

    const by_config_id = <T extends { id: number }>(side: Side, entities: T[], matched: Map<number, number>) =>
        new Map(entities.flatMap(entity => matched.has(entity.id) ? [[matched.get(entity.id)!, entity] as const] : []));
    const statesOf = (side: Side, changes: [number, string][]) => expandChangeList(changes, side.recording.sample_count, "none");
    const wakeUpsBy = (side: Side) => {
        const from = side.window_cycles[0]?.start ?? 0;
        const to = side.window_cycles[side.window_cycles.length - 1]?.end ?? 0;
        return wakeUpsOfRecording(side.recording, side.match, from, to, config);
    };
    const [game_wake_ups, sim_wake_ups] = [wakeUpsBy(game), wakeUpsBy(sim)];
    const wakeUpsOfInserter = (wake_ups: typeof game_wake_ups, config_id: number) =>
        wake_ups.inserters.find(it => it.inserter_id === EntityId.forInserter(config_id).id)?.wake_ups_per_minute ?? 0;

    const game_inserters = by_config_id(game, game.recording.inserters, game.match.inserters);
    const sim_inserters = by_config_id(sim, sim.recording.inserters, sim.match.inserters);
    const inserters: InserterComparison[] = [];
    for (const [config_id, sim_inserter] of Array.from(sim_inserters).sort(([a], [b]) => a - b)) {
        const game_inserter = game_inserters.get(config_id);
        if (game_inserter === undefined) {
            continue;
        }
        const swingsIn = (side: Side, inserter: typeof sim_inserter) => {
            const swings = extractTransfers(inserter, side.positions).filter(swing => !swing.truncated_end);
            const counted = side.window_cycles.map(window_cycle => swings.filter(swing => swing.end_index > window_cycle.start && swing.end_index <= window_cycle.end).length);
            return windowCycleCount(counted).mean;
        };
        const comparison: InserterComparison = {
            config_id,
            label: `${sim_inserter.source.type} ${sim_inserter.source.id} -> ${sim_inserter.sink.type} ${sim_inserter.sink.id}`,
            game_items: windowCycleCount(dropsPerWindowCycle(game_inserter.samples.held_count, game.window_cycles)),
            sim_items: windowCycleCount(dropsPerWindowCycle(sim_inserter.samples.held_count, sim.window_cycles)),
            game_swings: swingsIn(game, game_inserter),
            sim_swings: swingsIn(sim, sim_inserter),
            game_wake_ups_per_minute: wakeUpsOfInserter(game_wake_ups, config_id),
            sim_wake_ups_per_minute: wakeUpsOfInserter(sim_wake_ups, config_id),
            states: compareStates(
                statesOf(game, game_inserter.samples.status), game, statesOf(sim, sim_inserter.samples.status), sim,
                clock_ticks, !free_running_inserter_ids?.has(config_id),
            ),
        };
        inserters.push(comparison);
        if (Math.abs(comparison.game_items.mean - comparison.sim_items.mean) > items_tolerance + sim_inserter.stack_size / window_cycles_compared) {
            issues.push(`Inserter ${config_id} (${comparison.label}) moves ${comparison.game_items.mean.toFixed(2)} items a period in the game `
                + `and ${comparison.sim_items.mean.toFixed(2)} in the simulator.`);
        }
    }

    const game_machines = by_config_id(game, game.recording.machines, game.match.machines);
    const sim_machines = by_config_id(sim, sim.recording.machines, sim.match.machines);
    const machines: MachineComparison[] = [];
    for (const [config_id, sim_machine] of Array.from(sim_machines).sort(([a], [b]) => a - b)) {
        const game_machine = game_machines.get(config_id);
        if (game_machine === undefined) {
            continue;
        }
        const finishedIn = (side: Side, finished: number[]) =>
            windowCycleCount(side.window_cycles.map(window_cycle => finished[window_cycle.end - 1] - finished[Math.max(window_cycle.start - 1, 0)]));
        const comparison: MachineComparison = {
            config_id,
            recipe: sim_machine.recipe,
            game_finished: finishedIn(game, game_machine.samples.products_finished),
            sim_finished: finishedIn(sim, sim_machine.samples.products_finished),
            states: compareStates(statesOf(game, game_machine.samples.status), game, statesOf(sim, sim_machine.samples.status), sim, clock_ticks, true),
        };
        machines.push(comparison);
        // the bars, when both sides recorded them: a note, as the bar is not what the clock or the output are judged by
        const [game_bar, sim_bar] = [game_machine.samples.crafting_progress, sim_machine.samples.crafting_progress];
        if (game_bar.length === game.recording.sample_count && sim_bar.length === sim.recording.sample_count) {
            const offset = barOffset(game_bar, game, sim_bar, sim, clock_ticks);
            if (offset !== null && offset !== 0) {
                notes.push(`Machine ${config_id}'s crafting bar runs ${Math.abs(offset)} ticks out of step with the game's: `
                    + `the simulator's crafts finish ${Math.abs(offset)} ticks ${offset < 0 ? "before" : "after"} the game's, most often.`);
            }
        }
        const spread = Math.max(comparison.game_finished.max - comparison.game_finished.min, comparison.sim_finished.max - comparison.sim_finished.min);
        if (Math.abs(comparison.game_finished.mean - comparison.sim_finished.mean) > items_tolerance + spread / window_cycles_compared) {
            issues.push(`Machine ${config_id} (${comparison.recipe}) finishes ${comparison.game_finished.mean.toFixed(2)} crafts and productivity bars a period `
                + `in the game and ${comparison.sim_finished.mean.toFixed(2)} in the simulator.`);
        }
    }

    const recipes = recipesMaking(config, config.setpoint.item);
    const window_cycles_from = (side: Side) => new Set(side.window_cycles.map(window_cycle => window_cycle.start));
    const outputOf = (side: Side) => {
        const kept = window_cycles_from(side);
        return outputPerWindowCycle(side.recording, recipes).filter(window_cycle => kept.has(window_cycle.start)).map(window_cycle => window_cycle.items);
    };
    const output: OutputComparison = { expected_per_window_cycle: expected_output_per_window_cycle ?? null, game: outputOf(game), sim: outputOf(sim) };
    if (expected_output_per_window_cycle !== undefined) {
        const off = (who: string, items: number[]) => {
            const window_cycles = items.flatMap((it, index) => it === expected_output_per_window_cycle ? [] : [`${index + 1}: ${it}`]);
            if (window_cycles.length > 0) {
                issues.push(`The ${who} put out something other than the expected ${expected_output_per_window_cycle} items in ${window_cycles.length} of ${items.length} `
                    + `clock periods (${window_cycles.slice(0, 8).join(", ")}${window_cycles.length > 8 ? ", ..." : ""}).`);
            }
        };
        off("game", output.game);
        off("simulator", output.sim);
    }

    const { match } = game;
    if (match.unmatched_recorded_inserters.length > 0) {
        notes.push(`Recorded inserters that are not in the config, such as those that load a scaffold: ${match.unmatched_recorded_inserters.join(", ")}`);
    }
    if (match.unmatched_config_inserters.length > 0) issues.push(`Config inserters not found in recording: ${match.unmatched_config_inserters.join(", ")}`);
    if (match.unmatched_config_machines.length > 0) issues.push(`Config machines not found in recording: ${match.unmatched_config_machines.join(", ")}`);

    return {
        clock_ticks,
        game_window_cycles: game.window_cycles.length,
        sim_window_cycles: sim.window_cycles.length,
        output,
        inserters,
        machines,
        game_wake_ups_per_minute: game_wake_ups.wake_ups_per_minute,
        sim_wake_ups_per_minute: sim_wake_ups.wake_ups_per_minute,
        issues,
        notes,
    };
}

const SHORT_STATE: Record<string, string> = {
    working: "working",
    waiting_for_source_items: "source",
    waiting_for_more_items: "more",
    waiting_for_space_in_destination: "space",
    disabled_by_control_behavior: "off",
    item_ingredient_shortage: "shortage",
    full_output: "full",
    no_fuel: "no fuel",
};

const short = (state: string): string => SHORT_STATE[state] ?? state;

function formatShares(states: StateComparison): string {
    const names = Array.from(new Set([...Object.keys(states.game), ...Object.keys(states.sim)])).sort();
    const percent = (share: number | undefined) => `${((share ?? 0) * 100).toFixed(1)}`;
    return names.map(name => `${short(name)} ${percent(states.game[name])}/${percent(states.sim[name])}`).join(", ");
}

function formatCount(count: WindowCycleCount): string {
    const mean = Number.isInteger(count.mean) ? `${count.mean}` : count.mean.toFixed(2);
    return count.min === count.max ? mean : `${mean} (${count.min}-${count.max})`;
}

function formatOutput(items: number[]): string {
    const counts = new Map<number, number>();
    items.forEach(it => counts.set(it, (counts.get(it) ?? 0) + 1));
    return Array.from(counts).sort(([, a], [, b]) => b - a).map(([amount, window_cycles]) => `${amount} in ${window_cycles}`).join(", ") || "none";
}

/** Differences listed for an entity before the rest is summed up in a line */
const LISTED_DIFFERENCES = 4;

export function formatRecordingComparison(report: RecordingComparison, options: Partial<CompareRecordingsOptions> = {}): string[] {
    const { state_agreement } = { ...DEFAULT_COMPARE_RECORDINGS_OPTIONS, ...options };
    const lines: string[] = [];
    const mark = (states: StateComparison) => states.agreement >= state_agreement ? "OK  " : "DIFF";
    const agreementOf = (states: StateComparison) => `same state ${(states.agreement * 100).toFixed(1)}%`
        + (states.agreement >= state_agreement ? "" : ` at the same place in the period, ${(states.share_agreement * 100).toFixed(1)}% wherever in it`);
    const differences = (states: StateComparison) => {
        states.differences.slice(0, LISTED_DIFFERENCES).forEach(it => lines.push(
            `         positions ${it.from}-${it.to}: game ${short(it.game)}, simulator ${short(it.sim)}`));
        if (states.differences.length > LISTED_DIFFERENCES) {
            const ticks = states.differences.slice(LISTED_DIFFERENCES).reduce((sum, it) => sum + it.to - it.from + 1, 0);
            lines.push(`         and ${states.differences.length - LISTED_DIFFERENCES} more stretches, ${ticks} positions in all`);
        }
    };

    lines.push(`Clock: ${report.clock_ticks} ticks | complete periods: ${report.game_window_cycles} recorded, ${report.sim_window_cycles} simulated`);
    lines.push("Every pair of figures is game/simulator.");
    lines.push("");
    lines.push(`Output a period${report.output.expected_per_window_cycle === null ? "" : `, ${report.output.expected_per_window_cycle} expected`}:`);
    lines.push(`  game:      ${formatOutput(report.output.game)} periods`);
    lines.push(`  simulator: ${formatOutput(report.output.sim)} periods`);
    lines.push("");
    lines.push(`Wake-ups a minute: ${report.game_wake_ups_per_minute.toFixed(1)}/${report.sim_wake_ups_per_minute.toFixed(1)}`);
    lines.push("");
    lines.push("Inserters (config id): items and swings a period, wake-ups a minute, and how much of the time the two show the same state");
    for (const it of report.inserters) {
        lines.push(`  ${mark(it.states)} inserter ${it.config_id} (${it.label}): items ${formatCount(it.game_items)}/${formatCount(it.sim_items)}, `
            + `swings ${it.game_swings.toFixed(2)}/${it.sim_swings.toFixed(2)}, wake-ups ${it.game_wake_ups_per_minute.toFixed(1)}/${it.sim_wake_ups_per_minute.toFixed(1)}, `
            + agreementOf(it.states));
        if (it.states.agreement < state_agreement) {
            lines.push(`         % of the time: ${formatShares(it.states)}`);
            differences(it.states);
        }
    }
    lines.push("");
    lines.push("Machines (config id): crafts and productivity bars finished a period, and how much of the time the two show the same state");
    for (const it of report.machines) {
        lines.push(`  ${mark(it.states)} machine ${it.config_id} (${it.recipe}): finished ${formatCount(it.game_finished)}/${formatCount(it.sim_finished)}, `
            + agreementOf(it.states));
        if (it.states.agreement < state_agreement) {
            lines.push(`         % of the time: ${formatShares(it.states)}`);
            differences(it.states);
        }
    }
    const different = [...report.inserters, ...report.machines].filter(it => it.states.agreement < state_agreement).length;
    lines.push("");
    report.notes.forEach(note => lines.push(`Note: ${note}`));
    if (report.issues.length === 0) {
        lines.push(`RESULT: the simulator moves what the game moved.${different === 0 ? "" : ` ${different} entities show another state than in the game more than ${((1 - state_agreement) * 100).toFixed(0)}% of the time.`}`);
    } else {
        lines.push(`RESULT: ${report.issues.length} issue(s):`);
        report.issues.forEach(issue => lines.push(`  - ${issue}`));
    }
    return lines;
}
