import fs from "fs";
import path from "path";
import zlib from "zlib";
import { beforeAll, describe, expect, it } from "vitest";
import { BeltSpeed } from "../entities/belt";
import type { OutputBeltJoin } from "../entities/belt/join/output-belt-join";
import { BeltLane } from "../simulation/components/belt-lane";
import { OutputBeltDrop, OutputBeltRun } from "./output-belt-run";
import type { Config } from "../config";
import { ConfigPaths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { simulateClockOnly, type SerializableClockWindows } from "./generate-blueprint";

// One copy's side belt (a drop tile and a turned belt, 551 long) side-loads onto an underground exit (128), which runs into
// the infinite end's loader: the automation science 240 build's copy 1, with its stretch cut short
const JOIN: OutputBeltJoin = {
    layout: {
        lines: [
            { id: "side belt", length: 551 },
            { id: "exit", length: 128, feeds: "loader" },
            { id: "loader", length: 128, end: "loader" },
        ],
        side_loads: [{ sender: "side belt", receiver: "exit", lane: "downstream", entity: "underground-exit" }],
    },
    drops: new Map([[1, { line: "side belt", spot: 551 - 128 }]]),
    infinite_end_lines: ["loader"],
};

/** The ticks a stack goes down in, trying in every tick from 1 to `ticks` */
function putDowns(run: OutputBeltRun, ticks: number): number[] {
    const down: number[] = [];
    for (let tick = 1; tick <= ticks; tick++) if (run.putDown(1, tick)) down.push(tick);
    return down;
}

describe("the output belt in the run of the copies", () => {
    it("takes a hand's four stacks 0, 1, 2 and 4 ticks after it comes, on a free side belt", () => {
        const run = new OutputBeltRun(JOIN, 0);
        expect(putDowns(run, 5)).toEqual([1, 2, 3, 5]);
        expect(run.held({ arrival: 1, last: 5, stacks: 4 })).toBe(false);
        expect(run.held({ arrival: 1, last: 7, stacks: 4 })).toBe(true);
    });

    it("puts each stack down one step past the drop tile's middle, or 64 behind the stack ahead", () => {
        const run = new OutputBeltRun(JOIN, 0);
        putDowns(run, 5);
        // put down at 96, 128, 160 and 160 from the drop tile's end (295 from the side belt's end) in ticks 1, 2, 3 and 5,
        // they stand after the movement of tick 6 five, four, three and one step on
        expect(run.stacks(6).filter(stack => stack.line === "side belt").map(stack => stack.position))
            .toEqual([295 + 96 - 5 * 32, 295 + 128 - 4 * 32, 295 + 160 - 3 * 32, 295 + 160 - 32]);
    });

    it("holds a stack only when the side belt is full: 8 stacks, with the infinite end shut", () => {
        const run = new OutputBeltRun(JOIN, 0);
        run.shutInfiniteEnd(0);
        const down = putDowns(run, 400);
        const on_side_belt = run.stacks(400).filter(stack => stack.line === "side belt").length;
        expect(on_side_belt).toBe(8);
        expect(down.length).toBeGreaterThan(8);
        expect(run.hasRoom(1, 401)).toBe(false);
    });

    it("drains again when the infinite end opens", () => {
        const run = new OutputBeltRun(JOIN, 0);
        run.shutInfiniteEnd(0);
        putDowns(run, 400);
        run.openInfiniteEnd(400);
        expect(run.hasRoom(1, 401)).toBe(false);
        expect(run.stacks(600)).toEqual([]);
        expect(run.hasRoom(1, 600)).toBe(true);
    });

    it("keys every stack by its line and position: two states that differ only in a stack on the output belt are not one repeat", () => {
        const one = new OutputBeltRun(JOIN, 0), other = new OutputBeltRun(JOIN, 0), same = new OutputBeltRun(JOIN, 0);
        one.putDown(1, 3);
        same.putDown(1, 3);
        expect(one.key(10)).not.toBe(other.key(10));
        expect(one.key(10)).toBe(same.key(10));
        // the drop slot of the first copy's hand holds the key, so the belt's key (and the state of the run) holds it
        const lane = new BeltLane({ ingredient_name: "automation-science-pack", stack_size: 4 }, BeltSpeed.TURBO_TRANSPORT_BELT);
        const twin = new BeltLane({ ingredient_name: "automation-science-pack", stack_size: 4 }, BeltSpeed.TURBO_TRANSPORT_BELT);
        lane.seedDrop("inserter:2", new OutputBeltDrop(one, 1, 1, true, () => 0, 4, BeltSpeed.TURBO_TRANSPORT_BELT));
        twin.seedDrop("inserter:2", new OutputBeltDrop(other, 1, 1, true, () => 0, 4, BeltSpeed.TURBO_TRANSPORT_BELT));
        expect(lane.dropKey("inserter:2", 10)).toBe(one.key(10));
        expect(lane.dropKey("inserter:2", 10)).not.toBe(twin.dropKey("inserter:2", 10));
    });

    it("keys the infinite end shut and the end change not yet acting", () => {
        const open = new OutputBeltRun(JOIN, 0), shut = new OutputBeltRun(JOIN, 0);
        shut.shutInfiniteEnd(5);
        expect(shut.key(5)).not.toBe(open.key(5));
        shut.openInfiniteEnd(6);
        expect(shut.key(8)).toBe(open.key(8));
    });
});

const quietLogger = { log() {}, warn() {}, error() {}, debug() {}, info() {} };

/**
 * The audit minute of the game's recording of the lithium plate build under the Coordinated Sources pick 660fda31 (4,320-tick
 * window cycle; Factorio 2.1.24, from ruling 60's start, recorded by filled-start search 2): the run's start options seed the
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
    fs.readFileSync(path.join(__dirname, "fixtures", "lithium-plate-80-silo-660fda31-audit.json.zst"))).toString("utf8"));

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
    beforeAll(async () => { sample = await loadConfigFromFile(ConfigPaths.LITHIUM_PLATE_80_SILO_CHEST); });
    const P = REPLAY.window_cycle_ticks;

    it("from the cold start, takes 58 hands of inserter 15 a window cycle, 5 of them late, and 60 of inserter 16: 11,456 plates in two", () => {
        const stock = simulateClockOnly(sample, REPLAY.clock_windows, P, 4, quietLogger);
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
