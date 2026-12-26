import path from "node:path";
import zlib from "node:zlib";
import type {Config} from "../../../../src/config";
import {config_paths} from "../../../../src/config/config-paths";
import {loadConfigFromFile} from "../../../../src/config/loader";
import {generateClockAlternatives} from "../../../../src/crafting/alternatives/alternatives";
import {clockHash} from "../../../../src/crafting/clock/clock-identity";
import {windowMap} from "../../../../src/crafting/installation";
import {PERIOD, SWITCH_TICKS, placesOf, workOf} from "../../builds/agricultural-science-250-clock-stop";
import {composeProbeSource} from "../../helpers/probe-source";

/** The inserters between the two egg biochambers: each takes from the one and puts into the other */
export const EGG_INSERTERS = [5, 8];
/** The clock of the runs, which the generator selected with both set to Always on, and its hash (clockHash) */
export const CLOCK_ALTERNATIVE = "takt_batches_observed_swings_2";
export const CLOCK_SHA256 = "e31a3d699177992b4b00757a0fb01e8ed160bb7de502a52628432f3dd7bc0489";

/** The lock goes on in the tick the clock reads `count` in its `cycle`-th window cycle (from the start, or from the restart before), and off `off` ticks later */
export const STOPS = [
    {cycle: 6, count: 455, off: 300},
    {cycle: 9, count: 566, off: 300},
    {cycle: 9, count: 940, off: 300},
    {cycle: 9, count: 462, off: 9_000},
];
/** Whole window cycles after the last restart */
const LAST_CYCLES = 10;
/** Rows to spare for a lock or a clock that is late */
const SPARE_TICKS = 16;
/** The most ticks the belts may take to fill (1,057 in an earlier run of this build); the harness stops the run there */
export const BELT_CAP_TICKS = 1_500;
/** The tick the lock goes off for the last time: window tick 0 first shows in tick 1 + SWITCH_TICKS, and again SWITCH_TICKS after each time the lock goes off */
const last_lock_off = STOPS.reduce((shown, {cycle, count, off}) => shown + (cycle - 1) * PERIOD + count + off, 1);
export const LAST_TICK = last_lock_off + SWITCH_TICKS - 1 + LAST_CYCLES * PERIOD + SPARE_TICKS;

const quiet = {log() {}, info() {}, warn() {}, error() {}, debug() {}};

/** The config with both egg inserters set to Always on */
export function setAlwaysOn(config: Config): Config {
    for (const inserter of config.inserters) {
        if (EGG_INSERTERS.includes(inserter.id!)) inserter.overrides = {...inserter.overrides, enable_control: {mode: "ALWAYS"}};
    }
    return config;
}

/** The rows of a run: `cycles` whole window cycles from row 5, the first that shows window tick 0, and some to spare */
export const lastTickWithoutStop = (cycles: number) => SWITCH_TICKS + cycles * PERIOD + SPARE_TICKS;

/** The config of the sample with both inserters set to Always on, its clock CLOCK_SHA256 (picked by its hash, also when the generator selects another one), and the probe */
export async function preparedBuild(stops: readonly (typeof STOPS)[number][] = STOPS, last_tick = LAST_TICK) {
    const config = setAlwaysOn(await loadConfigFromFile(config_paths.AGRICULTURAL_SCIENCE_250));
    const pinned = generateClockAlternatives(config, {logger: quiet}).alternatives.find(({result}) => clockHash(result) === CLOCK_SHA256);
    if (!pinned) throw new Error(`The generator no longer lists the clock ${CLOCK_SHA256}, which the runs were predicted for`);
    const {id, result} = pinned;
    const clock = {alternative: id, clock_sha256: clockHash(result), windows: Object.fromEntries(windowMap(result.clock_windows))};
    const anchor = config.machines.find(machine => machine.recipe.name === config.setpoint.item.name)!.position!;
    const [stop, ...more_stops] = stops;
    const lua = composeProbeSource(path.join(__dirname, "../../builds/agricultural-science-250-clock-stop-probe.lua"), {
        item: config.setpoint.item.name, egg: "pentapod-egg", period: PERIOD, copies: config.setpoint.copies!, copy_dx: config.setpoint.copy_offset!.x, stack_size: 4,
        inserters: placesOf(config.inserters, anchor).map((place, i) => ({...place, ...workOf(config.inserters[i])})), machines: placesOf(config.machines, anchor),
        belts: config.inserters.filter(it => it.source.type === "belt").map(it => it.id!), egg_machines: config.machines.filter(it => it.recipe.name === "pentapod-egg").map(it => it.id!),
        stop, more_stops, look_every: PERIOD, last_tick,
    });
    return {config, result, clock, lua};
}

/** What the probe wrote, one line each: the header, a row a tick, and an object for each thing done */
export interface Recorded {
    header?: {columns: string[]};
    rows: number;
    /** The first rows whose tick is not the one after the row before */
    gaps: number[];
    /** For each column but the tick: rows since the last change, new value, and so on, from row 0 on */
    changes: Record<string, number[]>;
    lines: unknown[];
    /** A last line that was cut off */
    cut_off?: string;
}

/** The recording without its repetition: each column as the distances and values of its changes */
export function changesOf(text: string): Recorded {
    const recorded: Recorded = {rows: 0, gaps: [], changes: {}, lines: []};
    const held: {last: number; at: number; list: number[]}[] = [];
    for (const line of text.split("\n")) {
        if (line === "") continue;
        let value: unknown;
        try {
            value = JSON.parse(line);
        } catch {
            recorded.cut_off = line.slice(0, 200);
            continue;
        }
        if (!Array.isArray(value)) {
            if (recorded.header) recorded.lines.push(value);
            else recorded.header = value as Recorded["header"];
            continue;
        }
        const row = ++recorded.rows;
        if (value[0] !== row && recorded.gaps.length < 10) recorded.gaps.push(row);
        for (let i = 1; i < value.length; i++) {
            const column = held[i] ??= {last: NaN, at: 0, list: recorded.changes[recorded.header!.columns[i]] = []};
            if (value[i] === column.last) continue;
            column.list.push(row - column.at, value[i]);
            column.last = value[i];
            column.at = row;
        }
    }
    return recorded;
}

/** The most bytes of the packed recording, so that it stays small enough to commit */
const MOST_BYTES = 200_000;
/** Columns that no verdict needs, in the order they are left out: the bars, then the finished crafts */
const SPARE_COLUMNS = [/_(progress|bonus)$/, /_finished$/];

/** The size as it is packed at the end: the highest level, with matches over the whole text */
function packedBytes(value: unknown): number {
    const {ZSTD_c_compressionLevel, ZSTD_c_windowLog, ZSTD_c_enableLongDistanceMatching} = zlib.constants;
    return zlib.zstdCompressSync(JSON.stringify(value), {params: {[ZSTD_c_compressionLevel]: 22, [ZSTD_c_windowLog]: 27, [ZSTD_c_enableLongDistanceMatching]: 1}}).byteLength;
}

/** The recording, without the spare columns if it is too large with them; `left_out` names what is missing */
export function fitting<T extends {recorded: Recorded}>(recording: T, most_bytes = MOST_BYTES): T & {left_out: string[]} {
    let kept = {...recording, left_out: [] as string[]};
    for (const spare of SPARE_COLUMNS) {
        if (packedBytes(kept) <= most_bytes) break;
        const changes = Object.fromEntries(Object.entries(kept.recorded.changes).filter(([column]) => !spare.test(column)));
        kept = {...kept, recorded: {...kept.recorded, changes}, left_out: [...kept.left_out, spare.source]};
    }
    return kept;
}
