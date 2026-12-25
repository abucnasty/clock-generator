import { isDeepStrictEqual } from "node:util";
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

/**
 * The game's opening of the nine copies of AUTOMATION_SCIENCE_240 with one output swing, from the tick the clock starts
 * to the copper stop's cut (fixtures/automation-science-240-opening-game.json.zst): per tick, each copy's taker hand,
 * the two copper feeders' hands (upstream first), and the copper lane from the feeders' tiles to copy 3's pickup, in
 * eighths of a tile from x `x0`, the first feeder's tile middle at 4.
 */
interface GameOpening {
    x0: number;
    columns: string[];
    rows: (number | string)[][];
}

const quiet: Logger = { log() { }, info() { }, warn() { }, error() { }, debug() { } } as unknown as Logger;
const COPPER = "copper-plate";
const COPIES = 9;
/** The model's tick of the probe's first row: its clock starts at 72 and every taker first picks up at 75, the game's 6 */
const OFFSET = 69;
/** The first feeder's tile middle, which is the lane's entry, in eighths of a tile from the fixture's x0 */
const ENTRY_EIGHTHS = 4;
/** The lane the fixture holds: to copy 3's pickup tile's end, in eighths from x0 */
const LAST_EIGHTHS = 244;

describe("the feeders' entry onto the copper lane of automation science 240 (#737)", () => {
    it("puts the game's stacks on the lane where and when the game's feeders do, from the opening to the copper stop", async () => {
        const game: GameOpening = JSON.parse(zlib.zstdDecompressSync(
            fs.readFileSync(path.join(__dirname, "../../../src/crafting/fixtures", "automation-science-240-opening-game.json.zst"))).toString("utf8"));
        // the sample states its scaffold's feeders, the lanes' entries
        const loaded = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        const config = { ...loaded, overrides: { ...loaded.overrides, terminal_swing_count: 1 } };
        // pitch_pickups 3c4b9b99, the clock the game ran
        const windows = new Map([["inserter:1", [OpenRange.from(1, 24)]], ["inserter:2", [OpenRange.from(0, 3), OpenRange.from(36, 39)]]]);
        const [{ under, layouts }] = sharedLaneRunsOf(config).readings;
        const copper_row = layouts[0].rows.findIndex(row => sameItem(under.belts.find(belt => belt.id === row.belt_id)!.lanes[row.lane - 1].ingredient, fixtureItem(COPPER)));
        const at = (name: string) => game.columns.indexOf(name);
        const takers = Array.from({ length: COPIES }, (_, copy) => `taker_${copy + 1}`);
        const model = recordedCopies(under, windows, 72, layouts[0], quiet, {
            start: { phase: "after_inserters", first_tick: Number(game.rows[0][0]) + OFFSET },
            rows: game.rows.length, lane: { index: copper_row, first_row: 0, last_row: game.rows.length - 1 },
        }, takers);
        const parted = new Map<string, string>();
        for (const [i, row] of game.rows.entries()) {
            const [hands, lane] = model.rows[i];
            const positions = lane!.stacks.map(([tiles, count]) => [Math.round(tiles * 8) + ENTRY_EIGHTHS, count] as const)
                .filter(([x]) => x >= 0 && x <= LAST_EIGHTHS).reverse().map(([x, n]) => n === 4 ? `${x}` : `${x}x${n}`).join(" ");
            const checks: [string, unknown, unknown][] = [
                ["lane", row[at("lane")], positions],
                ["feeders", [row[at("feeder_1")], row[at("feeder_2")]], lane!.feeders],
                ["takers", takers.map(name => row[at(name)]), hands],
            ];
            for (const [name, expected, actual] of checks) {
                if (!parted.has(name) && !isDeepStrictEqual(actual, expected)) {
                    parted.set(name, `${name} at probe tick ${row[0]}: game ${JSON.stringify(expected)}, model ${JSON.stringify(actual)}`);
                }
            }
        }
        expect(model.rows).toHaveLength(game.rows.length);
        expect([...parted.values()]).toEqual([]);
    });
});
