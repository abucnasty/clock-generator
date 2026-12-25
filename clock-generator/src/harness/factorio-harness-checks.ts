import path from 'path';
import zlib from 'zlib';
import type { Config } from '../config';
import type { ClockSchedule } from '../crafting/installation';
import type { BuiltClock } from './built-clock';
import type { Recording } from '../verification/recording';

export const RECORDER_MOD = "clock-generator-recorder";

export const REPOSITORY_ROOT = path.resolve(__dirname, "..", "..", "..");

export const RCON_READY = "Starting RCON interface";

export const POLL_INTERVAL_MS = 100;

/** The tag of a schedule combinator in the clock blueprint the mod builds: the config ids of the inserters it enables */
export const INSERTERS_TAG = "clock_generator_inserters";

/** The tag of a window combinator for drills: the config ids of the drills it enables, read off its "Drill N for" description */
export const DRILLS_TAG = "clock_generator_drills";


/**
 * The most ticks one run in Factorio may record: 20 minutes of game time. It keeps the game-backed tests and
 * recordings from running excessively long; a longer recording is refused up front, not shortened. The ticks a build
 * warms up and settles for before it is recorded are not counted: a build takes what it takes to fill its belts and
 * settle.
 */
export const MAX_RECORDED_TICKS = 72_000;


/**
 * Ticks a recording of the requested length will hold. Without a clock, the ticks asked for. With one, the recorder
 * records whole window cycles of the clock until it has at least the ticks asked for, so the next multiple of the window cycle.
 */
export function recordedTicks(requested_ticks: number, clock_window_cycle_ticks: number | null): number {
    return clock_window_cycle_ticks === null ? requested_ticks : Math.ceil(requested_ticks / clock_window_cycle_ticks) * clock_window_cycle_ticks;
}


/**
 * Throws when the request is no whole positive number of ticks, or when what it would record is over
 * MAX_RECORDED_TICKS. `clock_window_cycle_ticks` is the window cycle the clock of the build counts, null when it has none or
 * the window cycle is not known before the run; the request alone is limited then.
 */
export function assertRecordableTicks(requested_ticks: number, clock_window_cycle_ticks: number | null = null): void {
    if (!Number.isInteger(requested_ticks) || requested_ticks <= 0) {
        throw new Error(`Ticks to record must be a whole number above 0, not ${requested_ticks}`);
    }
    const limit = `the limit of ${MAX_RECORDED_TICKS} ticks (${MAX_RECORDED_TICKS / 3600} minutes of game time) for one run in Factorio`;
    if (clock_window_cycle_ticks === null) {
        if (requested_ticks > MAX_RECORDED_TICKS) {
            throw new Error(`A recording of ${requested_ticks} ticks is over ${limit}. Record fewer ticks; warm-up and settle ticks do not count.`);
        }
        return;
    }
    const recorded = recordedTicks(requested_ticks, clock_window_cycle_ticks);
    if (recorded > MAX_RECORDED_TICKS) {
        const fits = Math.floor(MAX_RECORDED_TICKS / clock_window_cycle_ticks) * clock_window_cycle_ticks;
        throw new Error(`A request for ${requested_ticks} ticks records ${recorded}: whole window cycles of the clock, which counts ${clock_window_cycle_ticks} ticks. `
            + `That is over ${limit}. `
            + (fits > 0 ? `The most that fits is ${fits} ticks (${fits / clock_window_cycle_ticks} window cycles).` : "Not one window cycle of this clock fits.")
            + " Warm-up and settle ticks do not count.");
    }
}


/** A clock the generator made: its blueprint string, and what its combinators do as the generator made them */
export interface GeneratedClock {
    blueprint: string;
    schedule: ClockSchedule;
}


/** Items put into the build right before the recording starts */
export interface Seed {
    /** Which built entities get the items; every entity that can take them when absent */
    target?: { name?: string; type?: string; recipe?: string; unit_number?: number };
    item: string;
    /** Per entity; per lane of each belt piece for belts. Default 1 */
    count?: number;
    quality?: string;
    /** Default: wherever the entity takes the item (ingredient or fuel slot, chest, belt lanes) */
    inventory?: "input" | "output" | "fuel" | "modules" | "chest";
    /** 0 (fresh) to 1 */
    spoil_percent?: number;
}


export interface HarnessOptions {
    /** The Factorio executable, or the folder it is installed in */
    factorio: string;
    /** Save to build in. It is copied; the original is never written to */
    save: string;
    /** Blueprint string of the build */
    blueprint: string;
    /** Where the recording is written */
    out: string;
    /** Ticks to record. With a clock, whole window cycles until at least this many ticks */
    ticks: number;
    /** Ticks the build runs before seeding and recording, so belts are full */
    warmup_ticks: number;
    /** Ticks the build runs on its new clock and seeds before it is recorded, so its start-up is not in the recording */
    settle_ticks?: number;
    seed: Seed[];
    /** A generated clock that replaces the clock of the build; needs config */
    clock?: GeneratedClock;
    /** The config the clock was generated from: its inserter ids are the ones the clock's combinators name */
    config?: Config;
    /**
     * The clock the build came with, named by the test, for a build whose clock is not one the generator made (it has no
     * "Clock for ..." description). Without `clock` and `unclocked` that clock is kept and the recording is cut by it,
     * and its window cycle replaces the one read off a generated clock; with a generated `clock` it is the clock removed to
     * make room for it. Not with `unclocked`. A staged start takes it only with a generated `clock`: the trial build and the first
     * stage free the inserters the removed clock held (as the warm-up path does), so the copies are found and the furnaces get
     * their recipe.
     */
    built_clock?: BuiltClock;
    /**
     * How many times the build holds the config, for a build of copies that share belts: a generated `clock` is wired to the
     * inserters of each. The copies are found from the build's machines and inserters (see matchCopies) and the run is refused
     * when their count differs. Absent, the build is one copy, and a machine or inserter beyond the config is refused as a
     * mismatch. Needs `clock`. In a staged start the inserters of every copy are built, and each config id of the clock is wired to
     * one inserter of each copy.
     */
    copies?: number;
    /** Remove the clock of the build and let its inserters run freely */
    unclocked: boolean;
    surface?: string;
    position?: { x: number; y: number };
    /**
     * The resource the harness creates under every mining drill of the blueprint before it builds it, as a drill is only
     * built on its ore and the save may have none there. Absent, it is what the config's drills mine when they all mine
     * one; a blueprint with drills that mine more than one is refused.
     */
    drill_resource?: string;
    /**
     * Lua run right before the recording starts, as a chunk called with (entities, surface, area, settle). `settle.finish()`
     * ends the settle in that tick, so a probe that runs until something happens in the game ends it then; `settle_ticks` stays
     * the most it may take. `settle.record_samples(n)` shortens a recording without a clock (a staged start, `record_at_once`)
     * to n samples; `ticks` stays the most it may take
     */
    lua?: string;
    /**
     * Record exactly `ticks` from the end of the settle, without waiting for the clock to wrap: the recording carries no clock.
     * For a probe that times its run in game ticks (a clock's window cycle can be far longer than the run)
     */
    record_at_once?: boolean;
    /** Scratch folder for Factorio's write data; when absent, a folder made under `scratchRoot` and removed afterwards */
    work_dir?: string;
    /** Speed the game is set to as the build is built; absent, it stays what it is, as someone watching may have set it */
    game_speed?: number;
    /**
     * Build the cell in two stages and record from the tick its inserters and clock are placed in (see StagedStartOptions). The
     * belts, feeders, machines and chests are built first and run until the belts are saturated; then, in one tick, every inserter
     * of the cell is built in an order that is asked for and the clock is wired. `warmup_ticks` is not used. The recording starts the
     * tick after, which the new inserters need to know their ends, with the machines and their buffers empty; with `settle_ticks`
     * it starts that many ticks later (or where the probe ends the settle), the run itself still from the placement tick. A build
     * whose machines have no recipe at the placement (a furnace takes its recipe from its first ingredient) needs that: the recorder
     * does not start on machines with no recipe. Needs `config`, unless the build order is a list and there is no clock.
     */
    staged_start?: StagedStartOptions;
    /**
     * Also open the game with graphics, joined to the run as a spectator looking at the build, so it can be watched.
     * The run waits for it to join and, once recorded, for its window to be closed.
     */
    watch?: boolean;
    /** Show FPS and wake-up overlays in the graphical client. Defaults to true; disable for documentation captures. */
    watch_debug?: boolean;
    timeout_seconds: number;
    log: (message: string) => void;
    /**
     * false: this run always starts the game and keeps nothing. Without it, a recording the game already made for the same
     * game, save, mods, build, clock and probe is read back from the store of recordings instead (see recording-cache.ts), unless
     * the run is watched. For a check that proves a new clock in the game.
     */
    cache?: boolean;
}


/**
 * A staged start: the build is made without the inserters of the cell (those with an end on a crafting machine) and run until every
 * belt lane under a pickup of the cell is saturated; then the game is paused and, in that one tick, the inserters of the cell are
 * built one after the other and the clock is wired, and the recording starts. The game serves inserters that take from one
 * machine in the same tick in one fixed order while their hands are empty, and in an order that varies (mostly the one that went
 * to sleep first) when both hold part of a hand (docs/stability.md). The build order of a staged start therefore fixes only
 * the start, not who is served first.
 */
export interface StagedStartOptions {
    /**
 * The order the inserters of the cell are BUILT in, by config id: "ascending" (the default: the highest config id is built last
 * and was served first recording, which is what a blueprint of the cell in config order does), "descending" (the lowest is built last),
 * or a list of config ids, built in that order, followed by any not named in the order of the blueprint.
 */
    build_order?: "ascending" | "descending" | number[];
    /** Ticks in a row every lane that carries items has to be full at the pickup of an inserter of the cell. Default 30 */
    saturation_ticks?: number;
    /** Ticks the first stage may take before the run fails. Default 10,000 */
    saturation_cap_ticks?: number;
    /** Amount of the item put into every machine that makes and takes the same item (the egg loop), once, at the placement tick. Default 200 */
    loop_seed?: number;
    /** Ticks a trial build of the whole blueprint runs, to tell which built inserter is which config inserter. Default 900 */
    trial_build_ticks?: number;
    /**
     * Place the clock first: once the belts are saturated, the clock is built while the inserters of the cell are not, and runs alone
     * until its main counter (the decider described as "Clock for ...") reads this value on its own network. The counter is read with
     * the game paused, after every single tick, never worked out from the tick. In the paused tick it reads this value, the inserters
     * of the cell are built in the order asked for and wired to that same clock: nothing of the clock is built again, reset or
     * changed. 0 wires them in the tick the clock is placed in, when its counter has not counted yet. Needs a clock. Absent, the clock
     * is built in the tick the inserters are.
     */
    clock_phase?: number;
    /**
     * The backpressure start (docs/maintainer/glossary.md): once the belts are saturated, every inserter of the cell is built in
     * the order asked for and the generated clock is wired with its Clock lock on, in one tick, so the inserters the clock
     * schedules (the windowed inserters) are held off. The inserters with no window and the supply run until the part of the
     * build that no clock holds is steady (see BackpressureFillOptions), then the lock is set off and the recording starts in
     * that tick: the clock starts at its first tick. Seeds, the kick start of loops and `lua` are put in at that tick, not at
     * the placement. Needs a generated clock with a Clock lock; not with `clock_phase` or `unclocked`. Absent, nothing changes.
     */
    backpressure?: BackpressureFillOptions;
}


/** How the fill of a backpressure start ends (StagedStartOptions.backpressure) */
export interface BackpressureFillOptions {
    /**
     * Ticks of one window of the steady test. The fill is steady when every crafting machine of the build finished as many
     * products in the last window as in the window before. Windows are counted from the tick the inserters are built. Default 3,600
     */
    window_ticks?: number;
    /** Ticks the fill may take: at the cap the lock is set off whether or not the fill is steady, and the report says so. Default 36,000 */
    cap_ticks?: number;
}


export const DEFAULT_FILL_WINDOW_TICKS = 3600;

export const DEFAULT_FILL_CAP_TICKS = 36_000;


/**
 * The fill's checks of its windowed inserters (that the circuit disables each, and that its hand holds nothing) start this many
 * ticks after the tick the inserters were built. An inserter built with the clock's lock on does not know its circuit condition in
 * its first tick: a supply inserter at a full infinity chest picks up in that tick, before the circuit disables it. Both checks
 * count from the same tick: the game side takes this number in the job, the host side judges the hands from it.
 */
export const FILL_CHECKS_FROM_TICKS = 2;


/** The first tick of the fill the windowed inserters are checked in */
export function fillChecksFromTick(started_tick: number): number {
    return started_tick + FILL_CHECKS_FROM_TICKS;
}


/** What the game reports of a backpressure start at the tick its lock is set off (harness.lua, the fill) */
export interface BackpressureOpening {
    /** The tick the lock was set off and the recording started in */
    tick: number;
    /** The tick the inserters of the cell were built and the clock wired with its lock on */
    started_tick: number;
    /** steady: every machine made as many products in its last two windows; cap: the fill reached its cap */
    ended: "steady" | "cap";
    window_ticks: number;
    /** The main counter of the clock in the tick the lock was set off, before the clock has counted with the lock off */
    counter: number;
    /** Ticks of the fill in which a windowed inserter was not disabled by the circuit, the first, and the inserters */
    leaks: { ticks: number; first_tick?: number; units: number[] | Record<string, number> };
    /**
     * Every crafting machine of the build. fed_by: "unclocked" when an inserter with no window drops into it, "windowed" when
     * only windowed inserters do, "none" when no inserter does (fluids or loaders only). drill_fed_by: the same for the mining
     * drills that drop into it (a drill with a window is one the clock wires); older reports have none. Read both through
     * `machineFedBy`. windows: products finished in each window
     */
    machines: BackpressureMachine[] | Record<string, BackpressureMachine>;
    /** Every inserter of the cell, whether the clock holds it, what its hand holds at the opening and the ticks of the fill its hand held an item in */
    inserters: BackpressureInserter[] | Record<string, BackpressureInserter>;
    /** The main counter after each of the first ticks with the lock off */
    counter_after?: number[] | Record<string, number>;
}


export interface BackpressureMachine {
    unit_number: number;
    name: string;
    recipe?: string;
    fed_by: "unclocked" | "windowed" | "none";
    drill_fed_by?: "unclocked" | "windowed" | "none";
    input: number;
    output: number;
    products_finished: number;
    windows: number[] | Record<string, number>;
}


interface BackpressureInserter {
    unit_number: number;
    config_id?: number;
    windowed: boolean;
    held: number;
    /** The first and the last tick the hand held an item from the tick the inserter was built on; absent when it held nothing */
    first_held_tick?: number;
    last_held_tick?: number;
}


/** Whether the hand of an inserter held an item in a tick of the fill from which the fill checks its windowed inserters (fillChecksFromTick) */
export function heldInChecks(inserter: BackpressureInserter, started_tick: number): boolean {
    return inserter.last_held_tick !== undefined && inserter.last_held_tick >= fillChecksFromTick(started_tick);
}


/**
 * What fills a machine at the opening: "unclocked" when an inserter or a mining drill with no window drops into it (in the
 * backpressure start, what does not depend on a clocked entity is full), else "windowed" when only windowed inserters or drills do, else "none"
 */
export function machineFedBy(machine: Pick<BackpressureMachine, "fed_by" | "drill_fed_by">): "unclocked" | "windowed" | "none" {
    const feeders = [machine.fed_by, machine.drill_fed_by ?? "none"];
    return feeders.includes("unclocked") ? "unclocked" : feeders.includes("windowed") ? "windowed" : "none";
}


/** A list the game wrote: as an object of its keys when it has one entry, or none */
export function listOf<T>(written: T[] | Record<string, T> | undefined): T[] {
    return written === undefined ? [] : Object.values(written);
}


/**
 * Throws when a backpressure start did not open as the start asks: the game did not report the opening, a windowed inserter was
 * enabled while the lock was on, a windowed inserter holds items at the opening, a machine that only windowed inserters fill holds
 * items or made products, or a fill reported steady has a machine that made a different count in its last two windows. A fill
 * that reached its cap is not refused: it is reported.
 */
export function assertBackpressureOpening(opening: BackpressureOpening | undefined): void {
    if (!opening) {
        throw new Error("The game did not report the opening of the backpressure fill");
    }
    if (opening.leaks.ticks > 0) {
        throw new Error(`Windowed inserters were enabled for ${opening.leaks.ticks} ticks of the fill with the lock on, first at tick ${opening.leaks.first_tick}: `
            + `units ${listOf(opening.leaks.units).join(", ")}`);
    }
    const holding = listOf(opening.inserters).filter(inserter => inserter.windowed && inserter.held > 0);
    if (holding.length > 0) {
        throw new Error(`Windowed inserters hold items at the opening: ${holding.map(it => `unit ${it.unit_number} (config id ${it.config_id}) holds ${it.held}`).join("; ")}`);
    }
    const moved = listOf(opening.inserters).filter(inserter => inserter.windowed && heldInChecks(inserter, opening.started_tick));
    if (moved.length > 0) {
        throw new Error(`Windowed inserters held items during the fill with the lock on: ${moved.map(it => `unit ${it.unit_number} (config id ${it.config_id})`).join("; ")}`);
    }
    const machines = listOf(opening.machines);
    const filled = machines.filter(machine => machineFedBy(machine) === "windowed" && (machine.input > 0 || machine.output > 0 || machine.products_finished > 0));
    if (filled.length > 0) {
        throw new Error(`Machines that only windowed inserters fill hold items at the opening: `
            + filled.map(it => `${it.name} (unit ${it.unit_number}): ${it.input} in, ${it.output} out, ${it.products_finished} made`).join("; "));
    }
    if (opening.ended === "steady") {
        for (const machine of machines) {
            const windows = listOf(machine.windows);
            const [before, last] = windows.slice(-2);
            if (windows.length < 2 || before !== last) {
                throw new Error(`The fill ended as steady, and ${machine.name} (unit ${machine.unit_number}) made ${windows.slice(-2).join(", then ")} in its last two windows`);
            }
        }
    }
}


/** Whether a clock blueprint has a Clock lock: a constant combinator that puts out the Lock signal */
export function hasClockLock(blueprint: string): boolean {
    let entities: any[];
    try {
        entities = decodeBlueprintString(blueprint).blueprint?.entities ?? [];
    } catch {
        return false;
    }
    return entities.some(entity => entity.name === "constant-combinator"
        && (entity.control_behavior?.sections?.sections ?? []).some((section: any) => (section.filters ?? []).some((filter: any) => filter.name === "signal-lock")));
}


/** One inserter of the cell in a staged start, in the order the inserters are built: its config id, its copy (0 for the first) and where it stands from the middle of the blueprint */
export interface StagedInserter {
    config_id: number;
    copy: number;
    x: number;
    y: number;
}


/**
 * The order a staged start builds the inserters of the cell in (StagedStartOptions.build_order), from where each config inserter of
 * each copy stands. "ascending": by config id, and the copies of one id in the order of the copies; "descending": exactly that order
 * reversed; a list: the config ids named, each in every copy in the order of the copies, then the rest ascending. Refused when a
 * listed id matches no inserter of a copy.
 */
export function stagedBuildOrder(copies: Map<number, { x: number; y: number }>[], build_order: StagedStartOptions["build_order"]): StagedInserter[] {
    const ascending = copies
        .flatMap((stands_at, copy) => Array.from(stands_at, ([config_id, at]) => ({ config_id, copy, x: at.x, y: at.y })))
        .sort((a, b) => a.config_id - b.config_id || a.copy - b.copy);
    if (Array.isArray(build_order)) {
        const named = build_order.flatMap(id => copies.map((stands_at, copy) => {
            const found = ascending.find(it => it.config_id === id && it.copy === copy);
            if (!found) {
                const matched = Array.from(stands_at.keys()).sort((a, b) => a - b).join(", ");
                throw new Error(`The build order names config inserter ${id}, which matches no inserter of the build`
                    + `${copies.length > 1 ? ` in copy ${copy + 1} of ${copies.length}` : ""} (matched: ${matched})`);
            }
            return found;
        }));
        return [...named, ...ascending.filter(it => !build_order.includes(it.config_id))];
    }
    return build_order === "descending" ? [...ascending].reverse() : ascending;
}


/** One reading of the main counter of a clock placed first, with the game paused after the tick */
export interface ClockReading {
    tick: number;
    counter: number;
}


/**
 * Throws when the readings of a clock placed first are not one a tick from its placement on: each after exactly one more tick than
 * the one before, the last the first to read the phase asked for, and within two window cycles and two ticks of the placement.
 */
export function assertClockPriming(trace: ClockReading[], clock_phase: number, window_cycle_ticks: number): void {
    if (trace.length === 0) {
        throw new Error("The clock placed first was never read");
    }
    for (let index = 1; index < trace.length; index++) {
        if (trace[index].tick !== trace[index - 1].tick + 1) {
            throw new Error(`The clock placed first was read at tick ${trace[index - 1].tick} and next at tick ${trace[index].tick}: every tick is read`);
        }
    }
    const first = trace.findIndex(it => it.counter === clock_phase);
    if (first !== trace.length - 1) {
        throw new Error(first === -1
            ? `The main counter of the clock placed first never read ${clock_phase}: it read ${trace.map(it => it.counter).join(", ")}`
            : `The main counter of the clock placed first read ${clock_phase} at tick ${trace[first].tick}, before its last reading`);
    }
    if (trace.length - 1 > 2 * window_cycle_ticks + 2) {
        throw new Error(`The main counter of the clock placed first took ${trace.length - 1} ticks to read ${clock_phase}, over two window cycles of ${window_cycle_ticks} ticks and two`);
    }
}


/** What the game reports of a clock placed first, when it is placed (harness_place_clock) and when the inserters are wired to it (harness_start) */
interface PlacedClockReport {
    tick: number;
    counter: number;
    main_unit: number;
    combinators: Record<string, number> | number[];
    cell_ghosts: number;
    stock?: Record<string, { type: string; name: string; unit_number: number; input?: number; output?: number }> | { type: string; name: string; unit_number: number; input?: number; output?: number }[];
    placed_tick?: number;
}


/**
 * Throws when the inserters of a staged start were not wired to the clock placed first as it was placed and read: in the tick of its
 * last reading, with its counter reading the phase then, the same combinators and main counter, no inserter of the cell built
 * before, and the crafting machines empty.
 */
export function assertClockAttached(priming: { target: number; placed: PlacedClockReport; trace: ClockReading[] }, attach: PlacedClockReport | undefined): void {
    if (!attach) {
        throw new Error("The game did not report wiring the inserters to the clock placed first");
    }
    const last = priming.trace[priming.trace.length - 1];
    if (attach.tick !== last.tick || attach.placed_tick !== priming.placed.tick) {
        throw new Error(`The inserters were wired at tick ${attach.tick} to a clock placed at tick ${attach.placed_tick}, not at tick ${last.tick} to the one placed at tick ${priming.placed.tick}`);
    }
    if (attach.counter !== priming.target) {
        throw new Error(`The main counter read ${attach.counter} when the inserters were wired, not ${priming.target}`);
    }
    const placed_units = Object.values(priming.placed.combinators);
    const attach_units = Object.values(attach.combinators);
    if (attach.main_unit !== priming.placed.main_unit || attach_units.length !== placed_units.length || attach_units.some((unit, index) => unit !== placed_units[index])) {
        throw new Error(`The clock the inserters were wired to is not the one placed first: combinators ${attach_units.join(", ")} against ${placed_units.join(", ")}`);
    }
    if (attach.cell_ghosts !== priming.placed.cell_ghosts) {
        throw new Error(`${priming.placed.cell_ghosts - attach.cell_ghosts} inserters of the cell were built while the clock ran alone`);
    }
    const filled = Object.values(attach.stock ?? {}).filter(row => row.type !== "container" && ((row.input ?? 0) > 0 || (row.output ?? 0) > 0));
    if (filled.length > 0) {
        throw new Error(`Machines of the cell hold items before its inserters are built: ${filled.map(row => `${row.name} (unit ${row.unit_number}): ${row.input ?? 0} in, ${row.output ?? 0} out`).join("; ")}`);
    }
}


export interface HarnessResult {
    recording_path: string;
    recording: Recording;
    build: Record<string, unknown>;
    start: Record<string, unknown>;
}


export function decodeBlueprintString(blueprint: string): any {
    return JSON.parse(zlib.inflateSync(Buffer.from(blueprint.slice(1), "base64")).toString("utf-8"));
}
