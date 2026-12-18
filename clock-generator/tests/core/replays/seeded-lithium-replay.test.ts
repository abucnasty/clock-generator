import { itemRef as fixtureItem, sameItem } from '../../../src/data/item-ref';
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { beforeAll, describe, expect, it } from "vitest";
import type { Config } from "../../../src/config";
import { config_paths } from "../../../src/config/config-paths";
import { loadConfigFromFile } from "../../../src/config/loader";
import type { SerializableClockWindows } from "../../../src/crafting/generate-blueprint";
import { runClockOnBuild, type ClockTrialOptions } from "../../../src/crafting/trial";
import { OpenRange } from "../../../src/data-types";

/**
 * The seeded replay of src/crafting/output-belt-run.test.ts ("lays the seeded run on the game's audit minute"): the audit
 * minute of the game's recording of the lithium plate build under the pick 660fda31 (Factorio 2.1.24), the run seeded from
 * its first sample. Run here with `factorio_states: false`: the test reads no game state, and the core does not give the game
 * states of a run that starts from a named start with no warm-up tick (its trackers would remember the prepare). The run is
 * otherwise `simulateClockOnly`'s.
 */
interface SeededReplay {
    window_cycle_ticks: number;
    clock_windows: SerializableClockWindows;
    start: ClockTrialOptions;
    game: { samples: number; held: Record<string, number[]>; "machine:7 lithium-plate": number[] };
}
const REPLAY: SeededReplay = JSON.parse(zlib.zstdDecompressSync(
    fs.readFileSync(path.resolve(__dirname, "../../../src/crafting/fixtures/lithium-plate-80-silo-660fda31-audit.json.zst"))).toString("utf8"));
const quiet = { log: () => { }, warn: () => { }, error: () => { }, debug: () => { }, info: () => { } };

describe("the output belt in the run of one copy, on the lithium plate build's pick 660fda31", () => {
    let sample: Config;
    beforeAll(async () => { sample = await loadConfigFromFile(config_paths.LITHIUM_PLATE_80_SILO_CHEST); });
    const P = REPLAY.window_cycle_ticks;

    it("lays the seeded run on the game's audit minute: every hand, and furnace 7's plates, at every sample", () => {
        const windows = new Map(Object.entries(REPLAY.clock_windows).map(([id, ranges]) =>
            [id, ranges.map(range => OpenRange.from(range.start, range.end))] as const));
        const stock = runClockOnBuild({ ...sample, overrides: { ...sample.overrides, derive_clock_windows: false } }, windows, P, quiet,
            { ...REPLAY.start, simulate_window_cycles: 2, machine_stock: true, factorio_states: false }).machine_stock!;
        const samples = REPLAY.game.samples;
        for (const [id, game] of Object.entries(REPLAY.game.held)) {
            const held = stock.inserters.find(it => it.inserter_id === id)!.held.slice(0, samples);
            expect({ id, first_parting: held.findIndex((value, tick) => value !== game[tick]) }).toEqual({ id, first_parting: -1 });
        }
        const furnace = stock.machines.find(it => it.machine_id === "machine:7")!;
        expect(furnace.outputs.find(({ item }) => sameItem(item, fixtureItem('lithium-plate')))!.series.slice(0, samples)).toEqual(REPLAY.game["machine:7 lithium-plate"]);
    });
});
