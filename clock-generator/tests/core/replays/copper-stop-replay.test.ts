import { itemRef as fixtureItem, sameItem } from '../../../src/data/item-ref';
import { recordedCopies } from "../copies-trace";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { config_paths } from "../../../src/config/config-paths";
import { loadConfigFromFile } from "../../../src/config/loader";
import { OpenRange } from "../../../src/data-types";
import { Logger } from "../../../src/common/logger";
import { sharedLaneRunsOf } from "../../../src/crafting/shared-lanes/shared-lane-verdict";
import { differingColumns, laneWaits } from "../copies-comparison";

/**
 * The game's copper stop on the nine copies of AUTOMATION_SCIENCE_240 with one output swing (the P1 cut): the
 * copper feeders of the scaffold stop 11 tiles before copy 1's pickup, with the belt between them full, and start again
 * 1,466 ticks later. Per tick from the cut to the end of the recording (13,998), each copy's copper, gears, packs,
 * crafting and productivity bars, its taker's hand and its output hand, as the game's probe read them at the start of
 * the tick; and every tick and place a copper stack of the row waited with room ahead, from the game's lanes
 * (fixtures/automation-science-240-copper-stop-game.json.zst).
 */
interface GameStop {
    window_cycle_ticks: number;
    cut: number;
    restore: number;
    columns: string[];
    rows: number[][];
    copper_waits: { from: number; to: number; entry_x: number; waits: [tick: number, x: number][] };
}

const quiet: Logger = { log() { }, info() { }, warn() { }, error() { }, debug() { } } as unknown as Logger;
const COPPER = "copper-plate";

describe("the copper stop of the game on the nine copies of automation science 240 (#737)", () => {
    it("follows the game from the cut through the stop and the restart to the end, the copper waiting at the entrances as the game's", async () => {
        const game: GameStop = JSON.parse(zlib.zstdDecompressSync(
            fs.readFileSync(path.join(__dirname, "../../../src/crafting/fixtures", "automation-science-240-copper-stop-game.json.zst"))).toString("utf8"));
        // the sample states its scaffold's feeders, the lanes' entries, and its underground entrances
        const loaded = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        const config = { ...loaded, overrides: { ...loaded.overrides, terminal_swing_count: 1 } };
        // pitch_pickups 3c4b9b99, the clock the game ran
        const windows = new Map([["inserter:1", [OpenRange.from(1, 24)]], ["inserter:2", [OpenRange.from(0, 3), OpenRange.from(36, 39)]]]);
        const [{ under, layouts }] = sharedLaneRunsOf(config).readings;
        const at = (row: number[], name: string) => row[game.columns.indexOf(name)];
        const first = at(game.rows[0], "t");
        const period = game.window_cycle_ticks;
        const lane = layouts[0].rows.findIndex(row => sameItem(under.belts.find(belt => belt.id === row.belt_id)!.lanes[row.lane - 1].ingredient, fixtureItem(COPPER)));
        const model = recordedCopies(under, windows, period, layouts[0], quiet, {
            start: { phase: "after_run", settle: 100 * period, clock_place: (at(game.rows[0], "reading") - 3 + period) % period },
            rows: game.rows.length,
            lane: { index: lane, first_row: 0, last_row: Math.min(game.rows.length - 1, game.copper_waits.to - first) },
            supply: { item: COPPER, cut_after_row: game.cut - first, restore_after_row: game.restore - first },
        });
        const last_stack_at_cut = model.rows[0][1]!.stacks.at(-1);
        const parted: string[] = [];
        // the copper lane where the game's probe reads it, at the start of each tick of the game's waits
        const copper_at = new Map<number, number[]>();
        game.rows.forEach((row, i) => {
            const t = at(row, "t");
            for (const differ of differingColumns(model.read(i), game.columns, row)) if (parted.length < 5) parted.push(`at ${t}: ${differ}`);
            if (t >= game.copper_waits.from && t <= game.copper_waits.to) {
                copper_at.set(t, model.rows[i][1]!.stacks.map(([x]) => game.copper_waits.entry_x + x));
            }
        });
        expect(parted).toEqual([]);
        expect(last_stack_at_cut).toEqual([-0.125, 4]);
        // every wait of the game's copper after the cut, at the underground entrances' ends, and none other
        expect(laneWaits(copper_at, 0.125)).toEqual(game.copper_waits.waits.filter(([t]) => t > game.cut));
        expect(game.copper_waits.waits).toHaveLength(55);
    });
});
