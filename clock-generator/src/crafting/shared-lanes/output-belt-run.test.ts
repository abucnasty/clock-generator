import fs from "fs";
import path from "path";
import zlib from "zlib";
import { beforeAll, describe, expect, it } from "vitest";
import type { Config } from "../../config";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { simulateClockOnly } from "../trial/trial-long-run";
import { type SerializableClockWindows } from "../clock/clock";

import { freeSpanOf } from "./output-belt-run";
import { outputBeltOf } from "../plan/core-result";

it("classifies the four-stack hand by the span of a free drop", () => {
    const belt = outputBeltOf({hands: []});
    expect(belt.held({ arrival: 1, last: 5, stacks: 4 })).toBe(false);
    expect(belt.held({ arrival: 1, last: 7, stacks: 4 })).toBe(true);
});

it("judges a hand that carries its free span by that span", () => {
    const stated = { hands: [[1, [{ arrival: 1, free_span: 5, last: 6, stacks: 4 }, { arrival: 11, free_span: 5, last: 17, stacks: 4 }, { arrival: 21, last: 26, stacks: 4 }]]] };
    const belt = outputBeltOf(stated), hands = belt.hands.get(1)!;
    expect(hands).toStrictEqual(stated.hands[0][1]);
    expect(hands.map(hand => belt.held(hand))).toEqual([false, true, true]);
});

// recorded: a hand of 4 stacks goes down at +0, +1, +2 and +4 on an empty lane (tests/game/mechanics/belt-drop-timing); each further
// stack needs the lane to move a quarter tile, two ticks of a turbo belt
it("gives a hand of any size the ticks that a free lane takes for it", () => {
    expect(Array.from({ length: 16 }, (_, index) => freeSpanOf(index + 1))).toEqual([0, 1, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28]);
});

const quiet_logger = { log() {}, warn() {}, error() {}, debug() {}, info() {} };

/**
 * The audit minute of the game's recording of the lithium plate build under the Coordinated Sources pick 660fda31 (4,320-tick
 * window cycle, from the backpressure start, recorded by filled-start search 2): the run's start options seed the
 * simulator from its first sample (scripts/seeded-run.js: the machines and hands; the clock at position 1,075; the silo, which
 * the recording does not hold, at 100 lithium), and `game` holds every inserter's hand and furnace 7's plates from sample 1 on.
 * Made by filled-start search 5's make-replay-fixture.js.
 */
interface SeededReplay {
    window_cycle_ticks: number;
    clock_windows: SerializableClockWindows;
    start: Parameters<typeof simulateClockOnly>[5];
    game: { samples: number; held: Record<string, number[]>; "machine:7 lithium-plate": number[] };
}
const REPLAY: SeededReplay = JSON.parse(zlib.zstdDecompressSync(
    fs.readFileSync(path.join(__dirname, "..", "fixtures", "lithium-plate-80-silo-660fda31-audit.json.zst"))).toString("utf8"));

/** Each hand of an inserter in a series of what it holds: the tick of its first stack, and the ticks its stacks went down in from there */
function handsOf(held: readonly number[]): { tick: number; offsets: string }[] {
    const hands: { tick: number; offsets: string }[] = [];
    let start: number | null = null, offsets: number[] = [];
    for (let tick = 1; tick < held.length; tick++) {
        if (held[tick] >= held[tick - 1]) continue;
        if (start === null) {
            start = tick;
            offsets = [];
        }
        offsets.push(tick - start);
        if (held[tick] === 0) {
            hands.push({ tick: start, offsets: offsets.join(",") });
            start = null;
        }
    }
    return hands;
}

// Inserter 15 (furnace 7) drops onto an underground entrance whose exit side-loads onto its row's line, from the line's right
// side. The game puts four of each of its window's hands down 0, 1, 3 and 5 ticks after the first, not 0, 1, 2 and 4: in those
// hands the stub stands full to the drop spot, held at the side load by the plates of inserters 3 and 11 on the line, and it moves on
// a stack every 2 ticks from the hand's first stack (filled-start search 5's lane recording). Where those plates stand on the line
// comes from where inserters 3 and 11 put their stacks down on their underground ends (`drop_tile`).
describe("the output belt in the run of one copy, on the lithium plate build's pick 660fda31", () => {
    let sample: Config;
    beforeAll(async () => { sample = await loadConfigFromFile(config_paths.LITHIUM_PLATE_80_SILO_CHEST); });
    const P = REPLAY.window_cycle_ticks;

    it("from the cold start, takes 58 hands of inserter 15 a window cycle, 5 of them late, and 60 of inserter 16: 11,456 plates in two", () => {
        const stock = simulateClockOnly(sample, REPLAY.clock_windows, P, 4, quiet_logger);
        const judged = (id: string) => handsOf(stock.inserters.find(it => it.inserter_id === id)!.held)
            .filter(hand => hand.tick >= P && hand.tick < 3 * P);
        const late = (id: string) => judged(id).filter(hand => hand.offsets !== "0,1,2,4");
        // the game's late hands stand at clock values 622, 1,486, 2,350, 3,214 and 4,078: 4 more than the run's ticks of the window cycle
        expect(late("inserter:15").map(hand => [hand.tick % P, hand.offsets])).toEqual([618, 1482, 2346, 3210, 4074, 618, 1482, 2346, 3210, 4074]
            .map(tick => [tick, "0,1,3,5"]));
        expect(judged("inserter:15")).toHaveLength(2 * 58);
        for (const id of ["inserter:3", "inserter:6", "inserter:11", "inserter:12", "inserter:16"]) {
            expect({ id, hands: judged(id).length, late: late(id).length }).toEqual({ id, hands: 2 * 60, late: 0 });
        }
        // the game's baseline over two window cycles: 11,456 of the 11,520 the target asks
        const outputs = ["inserter:3", "inserter:6", "inserter:11", "inserter:12", "inserter:15", "inserter:16"];
        expect(outputs.reduce((sum, id) => sum + judged(id).length * 16, 0)).toBe(11_456);
    });
});
