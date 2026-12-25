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

/** The two clocks of the long run, by the id of their alternative, each with its hash and the window cycles it is recorded for */
export const LONG_RUNS = {
    selected: {alternative: "coordinated_sources", clock_sha256: "92a73336dee8ab123406715cfb580d2ad4df0971f01267ae76392401894edf1d", cycles: 410},
    control: {alternative: "round_robin_polling", clock_sha256: "8c68f363b8f074687f01c8ac5461f1ab72062d757b80c981ba5e61d067413c11", cycles: 325},
} as const;

export const long_run_fixture = path.join(__dirname, "fixtures", "chest-chain-long-run");

export interface LongRunHeader {
    columns: string[];
    period: number;
    last_tick: number;
    started: number;
    clock_at_start: number;
    stock_at_start: number;
    game_version: string;
    machines: {id: number; unit: number; recipe: string; speed: number; productivity: number}[];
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

/** The missing hands of the judged cycles. A hand put down over two neighbouring cycles is no miss as long as the two make 32 */
export function missesOf(cycles: readonly LongRunCycle[], from = FIRST_JUDGED_CYCLE): number[] {
    const output = (cycle: number) => cycles[cycle - 1]?.output ?? HAND;
    const misses: number[] = [];
    for (let cycle = from; cycle <= cycles.length; cycle++) {
        const short = HAND - output(cycle);
        if (short <= 0) continue;
        if (short === HAND) {misses.push(cycle); continue;}
        // a part of a hand: whole with the cycle after it, or one missing hand shared by both
        if (cycle < cycles.length) {
            const pair = output(cycle) + output(cycle + 1);
            if (pair < 2 * HAND) misses.push(cycle);
            cycle++;
        } else misses.push(cycle);
    }
    return misses;
}

/** The clock ticks each inserter's windows hold, by config id, in the clock's own count of 0 to period - 1 */
export type WindowTicks = Map<number, Set<number>>;

/**
 * How many ticks after the clock reads a value the inserters are let work by it, for every inserter in every tick: the wiring and
 * the windows of the build are the clock's. Undefined when no one offset fits.
 */
export function enableDelay(run: LongRun, windows: WindowTicks, from = 1): number | undefined {
    const {period, inserters} = run.header;
    const clock = columnOf(run, "clock"), enabled = columnOf(run, "enabled");
    return [0, 1, 2, 3, 4].find(delay => enabled.every((mask, i) => i < from + delay
        || inserters.every(({id}, bit) => Boolean(mask & (1 << bit)) === windows.get(id)!.has(clock[i - delay] % period))));
}

/** What of the setup is wrong, one line each: a build without power, coal, fluid or the staged start's empty machines says nothing about the clock */
export function setupProblems(run: LongRun, ticks: number): string[] {
    const {header} = run, problems: string[] = [];
    const check = (ok: boolean, what: string) => {if (!ok) problems.push(what);};
    check(run.reason === "complete", `the run ended at tick ${run.ended}: ${run.reason}`);
    check(run.rows.length === ticks + 1, `${run.rows.length} rows of ${ticks + 1}`);
    check(run.rows.every((row, i) => row[0] === i + 1), "a tick is missing");
    check(header.stock_at_start === 0, `the build held or had made ${header.stock_at_start} items at the start`);
    check(header.inserters.every(({capacity}) => capacity === HAND), "an inserter's hand is not 16");
    const clock = columnOf(run, "clock");
    check(clock.every((value, i) => i === 0 || (value - clock[i - 1] + header.period) % header.period === 1 || (i < 5 && value === clock[i - 1])), "the clock did not count by one each tick");
    const without_power = columnOf(run, "without_power").slice(2).filter(count => count > 0).length;
    check(without_power === 0, `${without_power} ticks with an entity without power`);
    const no_coal = columnOf(run, "coal_on_belt").filter(count => count === 0).length;
    check(no_coal === 0, `${no_coal} ticks with no coal under the pickup`);
    for (const name of header.columns.filter(it => it.includes("_fluid_"))) {
        const lowest = columnOf(run, name).reduce((a, b) => Math.min(a, b));
        check(lowest > 0, `${name} ran out`);
    }
    return problems;
}
