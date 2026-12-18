import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import type { Config } from "../../../src/config";
import { config_paths } from "../../../src/config/config-paths";
import { loadConfigFromFile } from "../../../src/config/loader";
import { OpenRange } from "../../../src/data-types";
import type { SerializableClockWindows } from "../../../src/crafting/generate-blueprint";
import { clockSeamInputs } from "../../../src/crafting/trial";
import { requestOf } from "../../../src/crafting/plan/run-backend";
import { recordedCoreRun } from "../core-backend";

const quiet_logger = { log() {}, warn() {}, error() {}, debug() {}, info() {} };

/**
 * The game's output block on the iron plate car build (Factorio 2.1.24, the car probe with `CAR_SERIES=1`): the probe fills the
 * chest that the output belt's loader empties into, then empties it again (the release). For each case, the game's state of both
 * furnaces at the seed tick, the block's and release's ticks, the game's ticks of a whole window cycle, and from the seed on, every
 * tick's plates in each furnace and in each output inserter's hand. Made by the output belt backup's make-fixture.js.
 */
interface CarBlockCase {
    name: string;
    terminal_swing_count: number;
    window_cycle_ticks: number;
    windows: SerializableClockWindows;
    seed: { tick: number; clock: number; furnaces: { plates: number; ore: number; crafting_progress: number; bonus_progress: number }[] };
    block_tick: number;
    release_tick: number;
    cycle_ticks: number[];
    game: Record<"stock_1" | "stock_2" | "out_hand_1" | "out_hand_2", number[]>;
}
const CAR_BLOCK: { cases: CarBlockCase[] } = JSON.parse(zlib.zstdDecompressSync(
    fs.readFileSync(path.join(__dirname, "../../../src/crafting/fixtures", "iron-plate-80-car-output-block.json.zst"))).toString("utf8"));
/** The game's clock counter against the simulator's clock position (verdict gaps 11's alignment of the car's series) */
const CAR_CLOCK_SHIFT = 3;

/**
 * The simulator put at the game's state at the seed tick, after its own steady state, then the game's block and release at the
 * game's ticks through the loss trials' own switch: from there every tick is a game tick. Each tick's row is read before the
 * probe acts in it, then the tick runs, as the game's rows are.
 */
function replayCarBlock(sample: Config, run: CarBlockCase): CarBlockCase["game"] {
    const P = run.window_cycle_ticks;
    const config: Config = { ...sample, overrides: { ...sample.overrides, terminal_swing_count: run.terminal_swing_count, derive_clock_windows: false } };
    const windows = new Map(Object.entries(run.windows).map(([id, ranges]) => [id, ranges.map(range => OpenRange.from(range.start, range.end))]));
    const [built, options] = clockSeamInputs(config, windows, P, quiet_logger, {
        warmup_window_cycles: 0, simulate_window_cycles: 1, record_histories: false, factorio_states: false,
    });
    const ids = config.machines.map((it, index) => it.id ?? index + 1).sort((a, b) => a - b);
    const seeds = ids.map((id, index) => {
        const output = config.inserters.findIndex(it => it.source.type === "machine" && it.source.id === id);
        const seed = run.seed.furnaces[index];
        return { machine: `machine:${id}`, output_inserter: `inserter:${config.inserters[output].id ?? output + 1}`,
            stock: seed.plates, ingredient: seed.ore, progress: seed.crafting_progress, bonus_progress: seed.bonus_progress };
    });
    const trace = { stock_item: { name: "iron-plate", quality: "normal" }, ingredient_item: { name: "iron-ore", quality: "normal" }, seeds, settle_ticks: 7200,
        clock_place: ((run.seed.clock - CAR_CLOCK_SHIFT) % P + P) % P, rows: run.game.stock_1.length,
        cut_after_row: run.block_tick - run.seed.tick, restore_after_row: run.release_tick - run.seed.tick };
    const req = requestOf(built, options, {});
    const encoded = JSON.stringify({ ...JSON.parse(req.options_text), align_fill: true, output_block_trace: trace });
    const samples: [number, number][][] = recordedCoreRun(JSON.stringify({ config: req.config_text, options: encoded, members: {} })).output_block_rows;
    const rows: CarBlockCase["game"] = { stock_1: [], stock_2: [], out_hand_1: [], out_hand_2: [] };
    for (const [[stock1, hand1], [stock2, hand2]] of samples) {
        rows.stock_1.push(stock1);
        rows.stock_2.push(stock2);
        rows.out_hand_1.push(hand1);
        rows.out_hand_2.push(hand2);
    }
    return rows;
}

/** The first tick from which a hand holds plates for more than `ticks` ticks on end: the hand cannot put them down. Null where it never does. */
function firstHeld(held: readonly number[], from: number, ticks = 8): number | null {
    for (let run = 0, at = 0; at < held.length; at++) {
        run = held[at] > 0 ? run + 1 : 0;
        if (run > ticks) return from + at - ticks;
    }
    return null;
}

// The two furnaces' output inserters drop in line onto the ends of one underground pair: furnace 2's onto the entrance, on the
// right lane, furnace 1's onto the exit, on the left lane, 11 tiles before the loader. Under the block the left lane backs up to
// the exit first: furnace 1's hand is held, and its plates fill it to its output limit, while furnace 2's are taken in full all through
// the block (its lane is 9 tiles longer, through the tunnel). The simulator refused both furnaces' plates from the block's first tick.
describe("the output belt in the run of one copy, under the output block of the iron plate car build", () => {
    let sample: Config;
    beforeAll(async () => { sample = await loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST); });

    for (const run of CAR_BLOCK.cases) {
        it(`${run.name}: holds furnace 1's hand at the game's tick, never furnace 2's, and both furnaces' plates are the game's in every window cycle`, () => {
            const replay = replayCarBlock(sample, run);
            const at = (series: number[], tick: number) => series[tick - run.seed.tick];
            const cycle_ticks = run.cycle_ticks;
            const cycles = cycle_ticks.map(tick => ({ tick, plates: [at(replay.stock_1, tick), at(replay.stock_2, tick)] }));
            expect(cycles).toEqual(cycle_ticks.map(tick => ({ tick, plates: [at(run.game.stock_1, tick), at(run.game.stock_2, tick)] })));
            expect(firstHeld(replay.out_hand_1, run.seed.tick)).toBe(firstHeld(run.game.out_hand_1, run.seed.tick));
            expect(firstHeld(run.game.out_hand_1, run.seed.tick)).toBeGreaterThan(run.block_tick);
            expect(firstHeld(replay.out_hand_2, run.seed.tick)).toBeNull();
            expect(firstHeld(run.game.out_hand_2, run.seed.tick)).toBeNull();
        });

        it(`${run.name}: lays on the game's plates in every tick from the seed, through the block and past the release`, () => {
            const replay = replayCarBlock(sample, run);
            for (const key of ["stock_1", "stock_2"] as const) {
                const parted = replay[key].flatMap((plates, at) => plates === run.game[key][at] ? [] : [run.seed.tick + at]);
                expect({ key, parted }).toEqual({ key, parted: [] });
            }
        });
    }
});
