import path from "node:path";

/** The config ids the long run is read by */
export const OUTPUT_INSERTER = 2;
export const ADVANCED_CIRCUIT_INSERTER = 8;
export const ELECTRONIC_CIRCUIT_INSERTER = 10;
export const MODULE_MACHINE = 3;
export const PERIOD = 72;
export const HAND = 16;
/** The first window cycle that is judged: before it the empty build fills */
export const FIRST_JUDGED_CYCLE = 11;

/** The clocks of the long run, by the id of their alternative, each with its hash and the window cycles it is recorded for. `selected` was selected when it was recorded */
export const LONG_RUNS = {
    selected: {alternative: "coordinated_sources", clock_sha256: "92a73336dee8ab123406715cfb580d2ad4df0971f01267ae76392401894edf1d", cycles: 410},
    control: {alternative: "round_robin_polling", clock_sha256: "8c68f363b8f074687f01c8ac5461f1ab72062d757b80c981ba5e61d067413c11", cycles: 320},
    // tightened again with the check of the selected clock at each step: as long as the clock that lost a hand every 103 window cycles
    checked_steps: {alternative: "coordinated_sources", clock_sha256: "4d2c42f06b398068905a9cb3aaef1bf6a374d456f2d492fc3d7851e3553c604e", cycles: 410},
} as const;

export const long_run_fixture = path.join(__dirname, "fixtures", "chest-chain-long-run");

interface MachineState {status: number; finished: number; input: number; output: number; progress: number; bonus: number; fluids: Record<string, number>}

export interface LongRunHeader {
    columns: string[];
    period: number;
    last_tick: number;
    started: number;
    clock_at_start: number;
    /** Items in the hands and the chests in tick 0 */
    stock_at_start: number;
    game_version: string;
    machines: {id: number; unit: number; recipe: string; speed: number; productivity: number;
        /** The machine takes only fluid, so it ran before the clock was there and stands at its output block */
        only_fluid: boolean; at_start: MachineState}[];
    inserters: {id: number; unit: number; capacity: number}[];
    powered: number;
    stack_size_before: number;
    stack_size: number;
    status_names: Record<string, string>;
}

export interface LongRun {
    header: LongRunHeader;
    /** One row for each tick from tick 1: the state the update of that tick starts from */
    rows: number[][];
    ended: number;
    reason: string;
    paused?: number;
}

/** The probe's JSON lines: the header, a row for each tick, and how the run ended */
export function parseLongRun(text: string): LongRun {
    const [header, ...rest] = text.trim().split("\n").map(line => JSON.parse(line));
    const rows = rest.filter(Array.isArray) as number[][];
    const notes = Object.assign({}, ...rest.filter(line => !Array.isArray(line))) as Pick<LongRun, "ended" | "reason" | "paused">;
    return {header: header as LongRunHeader, rows, ...notes};
}

/** The column of a run by its name, one value for each tick */
export function columnOf(run: LongRun, name: string): number[] {
    const index = run.header.columns.indexOf(name);
    if (index < 0) throw new Error(`The recording has no column ${name}`);
    return run.rows.map(row => row[index]);
}

export interface LongRunCycle {
    /** From 1: cycle n is what the updates of the n-th 72 ticks after the placement did */
    cycle: number;
    output: number;
    /** Items each inserter took into its hand, by config id */
    taken: Record<number, number>;
    /** The hand of the output inserter at the end of the cycle */
    output_hand: number;
    /** Finished modules in the machine in the tick before the output hand first takes from it; at the start of the cycle when it takes none */
    modules_at_turn: number;
}

export function cyclesOf(run: LongRun): LongRunCycle[] {
    const {period, inserters} = run.header;
    const hands = new Map(inserters.map(({id}) => [id, columnOf(run, `hand_${id}`)]));
    const modules = columnOf(run, `machine_${MODULE_MACHINE}_output`);
    const out = hands.get(OUTPUT_INSERTER)!;
    // the change from row t to row t + 1 is what update t did, so n whole cycles need one row more than their ticks, or end one update short
    return Array.from({length: Math.round(run.rows.length / period)}, (_, k) => {
        const from = k * period, to = Math.min((k + 1) * period, run.rows.length - 1);
        const taken: Record<number, number> = {};
        for (const [id, hand] of hands) {
            taken[id] = 0;
            for (let i = from; i < to; i++) taken[id] += Math.max(0, hand[i + 1] - hand[i]);
        }
        let output = 0, turn = from;
        for (let i = from; i < to; i++) output += Math.max(0, out[i] - out[i + 1]);
        for (let i = from; i < to; i++) if (out[i + 1] > out[i]) {turn = i; break;}
        return {cycle: k + 1, output, taken, output_hand: out[to], modules_at_turn: modules[turn]};
    });
}

/**
 * The missing hands of the judged cycles: each cycle from which on the output stays one more hand behind. A hand put down over two
 * neighbouring cycles, in either order, makes up for itself and is no miss. `short` is what the output is behind at the end:
 * anything but 16 for each miss is a loss that is no whole hand, or a hand cut by the last cycle, and says so.
 */
export function missesOf(cycles: readonly Pick<LongRunCycle, "cycle" | "output">[], from = FIRST_JUDGED_CYCLE): {misses: number[]; short: number} {
    let short = 0;
    const behind = cycles.filter(({cycle}) => cycle >= from).map(({cycle, output}) => ({cycle, short: short += HAND - output}));
    const misses: number[] = [];
    // from the end: the first cycle after which the output was never again less than this far behind
    for (let hand = 1; hand <= Math.floor(short / HAND); hand++) {
        let first = behind.length - 1;
        while (first > 0 && behind[first - 1].short > (hand - 1) * HAND) first--;
        misses.push(behind[first].cycle);
    }
    return {misses, short};
}

/** The ticks of the window cycle each inserter's windows hold, by config id, counted from 0 to period - 1 as a clock's windows are */
export type WindowTicks = Map<number, Set<number>>;

/** The most ticks between a value of the clock and the inserters it lets work that are tried. A recorded clock has 3 */
const MOST_DELAY = 5;

/** The tick of the window cycle a value of the clock is: the clock counts from 1 to the period. None while it has not started to count */
export function windowTickOf(clock: number): number | undefined {
    return clock === 0 ? undefined : clock - 1;
}

/**
 * How many ticks after the clock reads a value the inserters are let work by it, the same for every inserter in every tick. Undefined
 * when no one delay fits: the windows or the wires of the build are then not the clock's.
 */
export function delayOf(clock: readonly number[], inserters: readonly {works: (row: number) => boolean; window: ReadonlySet<number>}[]): number | undefined {
    const opens = (window: ReadonlySet<number>, value: number) => {const at = windowTickOf(value); return at !== undefined && window.has(at);};
    return Array.from({length: MOST_DELAY + 1}, (_, delay) => delay).find(delay => clock.every((_, row) => row < delay
        || inserters.every(({works, window}) => works(row) === opens(window, clock[row - delay]))));
}

export function enableDelay(run: LongRun, windows: WindowTicks): number | undefined {
    const enabled = columnOf(run, "enabled");
    return delayOf(columnOf(run, "clock"), run.header.inserters.map(({id}, bit) =>
        ({works: row => Boolean(enabled[row] & (1 << bit)), window: windows.get(id)!})));
}

/** The inserter that takes the coal from its belt */
const COAL_INSERTER = 1;

/**
 * The ticks in which the build lacks coal: none on the belt under the pickup, and a hand that is not full and does not grow in the next
 * tick. An empty belt alone is no lack: the hand empties it with the last coal it takes.
 */
export function ticksWithoutCoal(coal: readonly number[], hand: readonly number[]): number[] {
    return coal.flatMap((count, i) => count === 0 && hand[i] < HAND && i + 1 < hand.length && hand[i + 1] <= hand[i] ? [i + 1] : []);
}

/** What the foundries hold at their output block, where the simulator's start has them */
const FULL_OUTPUT: Record<string, number> = {"casting-copper-cable": 200, "casting-iron": 100};

/** What of the setup is wrong, one line each: a build without power, coal, fluid or the start the simulator has says nothing about the clock */
export function setupProblems(run: LongRun, ticks: number): string[] {
    const {header} = run, problems: string[] = [];
    const check = (ok: boolean, what: string) => {if (!ok) problems.push(what);};
    check(run.reason === "complete", `the run ended at tick ${run.ended}: ${run.reason}`);
    check(run.rows.length === ticks + 1, `${run.rows.length} rows of ${ticks + 1}`);
    check(run.rows.every((row, i) => row[0] === i + 1), "a tick is missing");
    check(header.stock_at_start === 0, `the hands and chests held ${header.stock_at_start} items at the start`);
    for (const {id, recipe, only_fluid, at_start} of header.machines) {
        // the start the simulator has: the foundries at their output block, everything a clocked inserter feeds as it was built
        if (only_fluid) check(at_start.output >= FULL_OUTPUT[recipe], `machine ${id} held ${at_start.output} at the start, not the ${FULL_OUTPUT[recipe]} of its output block`);
        else check(at_start.input === 0 && at_start.output === 0 && at_start.progress === 0 && at_start.bonus === 0 && at_start.finished === 0, `machine ${id} was not empty at the start`);
    }
    check(header.inserters.every(({capacity}) => capacity === HAND), "an inserter's hand is not 16");
    const clock = columnOf(run, "clock");
    // it may stand still in its first ticks, then it counts 1 to the period without a gap
    check(clock.every((value, i) => i === 0 || value === clock[i - 1] % header.period + 1 || (i <= MOST_DELAY && value === clock[i - 1])), "the clock did not count by one each tick");
    const without_power = columnOf(run, "without_power").slice(2).filter(count => count > 0).length;
    check(without_power === 0, `${without_power} ticks with an entity without power`);
    const no_coal = ticksWithoutCoal(columnOf(run, "coal_on_belt"), columnOf(run, `hand_${COAL_INSERTER}`)).length;
    check(no_coal === 0, `${no_coal} ticks in which the coal inserter had no coal to take`);
    for (const name of header.columns.filter(it => it.includes("_fluid_"))) {
        const lowest = columnOf(run, name).reduce((a, b) => Math.min(a, b));
        check(lowest > 0, `${name} ran out`);
    }
    return problems;
}
