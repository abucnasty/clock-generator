import { execFileSync } from "child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { zstdCompressSync } from "zlib";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { itemRef } from "../../../src/data/item-ref";
import { game_fixture_paths } from "../../game/helpers/fixture-paths";
import { python } from "../../scripts/python";
import { askPartsOfConfig, type PartHand, type PartStep } from "../core-part";
import { configOfKey, readKindTraces, RECORDED_TWO_ITEMS, replayKindTrace, type KindKey, type KindTrace } from "./belt-pickup-kinds";

/**
 * The form of a recording of two items, one on each lane of a belt: what the recorder writes, how cut-fixture.py cuts it and
 * how it is replayed. The recordings here are made by hand from the simulator itself, so they say nothing about the game:
 * a match shows that the cutter and the replay lose nothing, and a changed recording that they notice a difference.
 */

const TICKS = 600, REACH = 512, SPEED = 32, NEAR = 1;
const ITEMS = RECORDED_TWO_ITEMS.items;
type Keep = [lane: number, ticks: number, period: number];
type Stack = [position: number, count: number, id: number];
/** One inserter in one sample, as the recorder writes it: held, x, y, both lanes, both lanes upstream, then the two-item fields */
type Row = [held: number, x: number, y: number, ...lanes: [Stack[], Stack[], Stack[], Stack[]], in_hand: number, first: number, second: number, kept: number];
interface Raw { meta: { job: Record<string, unknown>; [field: string]: unknown }; rows: Row[][] }

const CELLS = ["inserter", "long-handed-inserter", "fast-inserter", "bulk-inserter", "stack-inserter"].flatMap(kind =>
    ["normal", "legendary"].map(quality => ({ kind, quality, hand: kind === "stack-inserter" ? 16 : kind === "bulk-inserter" ? 12 : 4 })));

/** Runs one inserter on the core: both lanes full at the start and fed at the back, the machine emptied but for the kept item */
function rowsOf(cell: typeof CELLS[number], supply: KindKey["supply"], keep: Keep | null): Row[] {
    const key: KindKey = { ...cell, belt: "turbo-transport-belt", stack: 4, supply, layout: "side-straight", lanes: "two-items" };
    const inserter = "inserter:1", machine = "machine:1", lanes = [0, 1];
    const start = Array.from({ length: REACH / 64 }, (_, k) => [k * 64, 4]);
    const isKept = (sample: number) => keep !== null && sample % keep[2] < keep[1];
    const steps: PartStep[] = lanes.map(lane => ({ seed_fed: { inserter, lane, dead_end: supply === "backed", stacks: start } }));
    const at: number[] = [];
    for (let u = 0; u < TICKS; u++) {
        for (const lane of lanes) steps.push({ feed: { inserter, lane, position: REACH, count: 4 } });
        for (const lane of lanes) if (!(isKept(u) && keep![0] - 1 === lane)) steps.push({ set: { machine, item: itemRef(ITEMS[lane]), quantity: 0 } });
        steps.push({ tick: {} });
        at.push(steps.length);
        steps.push({ hand: { inserter, swing: true } }, { line: { inserter, lane: 0 } }, { line: { inserter, lane: 1 } },
            { machine: { machine, stock: ITEMS.map(name => itemRef(name)) } });
    }
    const { answers } = askPartsOfConfig(configOfKey(key, NEAR), steps, { any_belt_pickup: true });
    let next_id = 0;
    let before = lanes.map(() => start.map(([position, count]): Stack => [position, count, next_id++]));
    const split = (stacks: Stack[][]): [Stack[], Stack[], Stack[], Stack[]] => {
        const own = stacks.map(lane => lane.filter(([p]) => p < 256).map(([p, n, id]): Stack => [p / 256, n, id]));
        const upstream = stacks.map(lane => lane.filter(([p]) => p >= 256).map(([p, n, id]): Stack => [(p - 256) / 256, n, id]));
        return [own[0], own[1], upstream[0], upstream[1]];
    };
    const rows: Row[] = [[0, 0, 0, ...split(before), 0, 0, 0, Number(isKept(0))]];
    at.forEach((k, u) => {
        const hand = answers[k] as PartHand;
        before = lanes.map(lane => (answers[k + 1 + lane] as [number, number][]).map(([position, count]): Stack => {
            // a stack moves at most a step an update, and stacks stand two steps apart
            const same = before[lane].find(([p, n]) => p >= position && p <= position + SPEED && n >= count);
            return [position, count, same?.[2] ?? next_id++];
        }));
        const { inventory } = answers[k + 3] as { inventory: { quantity: number }[] };
        // the hand stands but for its swing to the sink, where its place is another one in each sample
        rows.push([hand.quantity, hand.swing_entered == null ? 0 : u + 1, 0, ...split(before), hand.item === null ? 0 : ITEMS.findIndex(name => name === hand.item!.name) + 1,
            inventory[0].quantity, inventory[1].quantity, Number(isKept(u + 1))]);
    });
    return rows;
}

function recording(supply: KindKey["supply"], keep: Keep | null): Raw {
    return {
        meta: {
            base: "2.1.24", mods: {},
            job: { belt: "turbo-transport-belt", stack: 4, supply, lanes: [1, 2], warmup: 400, feed_every: 1, at: "belt",
                items: ITEMS, ...RECORDED_TWO_ITEMS.sink, ...(keep && { keep }) },
            cells: CELLS.map(cell => ({ ...cell, target_pickup_count: cell.hand, belt_speed: SPEED / 256, line_length: [1, 1], chain_length: [[1], [1]],
                position: { x: 0.5, y: 0.5 }, belt_position: { x: 0.5, y: -0.5 } })),
        },
        rows: CELLS.map(cell => rowsOf(cell, supply, keep)),
    };
}

const cutter = path.join(game_fixture_paths.KINDS, "cut-fixture.py");
let folder = "";
beforeAll(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), "two-items-")); });
afterAll(() => fs.rmSync(folder, { recursive: true }));

let cuts = 0;
/** Writes a game as the recorder does, and cuts it with the repository's own script */
function cut(raw: Raw): KindTrace[] {
    const run = path.join(folder, String(cuts++)), game = path.join(run, "raw", "game");
    fs.mkdirSync(game, { recursive: true });
    fs.writeFileSync(path.join(game, "oin-meta.json"), JSON.stringify(raw.meta));
    const ticks = raw.rows[0].map((_, t) => JSON.stringify({ t, c: raw.rows.map(rows => rows[t]) }));
    fs.writeFileSync(path.join(game, "oin-belt-pickups.jsonl.zst"), zstdCompressSync(ticks.join("\n") + "\n"));
    execFileSync(python, ["-I", "-B", cutter, path.join(run, "raw"), path.join(run, "cut"), "--games"], { stdio: ["ignore", "ignore", "pipe"] });
    return readKindTraces(path.join(run, "cut", "new", "game.json.zst"));
}

/** The items of the delivered hands, in order */
const delivered = (trace: KindTrace) => trace.hands.map(([, , , delivery]) => trace.items![trace.in_hand![delivery - 1]!]);

const GAMES: [name: string, supply: KindKey["supply"], keep: Keep | null][] = (["moving", "backed"] as const).flatMap(supply =>
    ([["a sink that always takes both", null], ["lane 1's item kept", [1, 240, 480]], ["lane 2's item kept", [2, 240, 480]]] as const)
        .map(([name, keep]): [string, KindKey["supply"], Keep | null] => [`${supply}, ${name}`, supply, keep && [...keep]]));

describe.each(GAMES)("a recording of two items: %s", (_name, supply, keep) => {
    let traces: KindTrace[] = [];
    beforeAll(() => { traces = cut(recording(supply, keep)); });

    test("the cut trace names the item of each lane once, and the item in the hand", () => {
        expect(traces.map(trace => trace.id)).toEqual(CELLS.map((_, k) => `new/game/${k}`));
        for (const trace of traces) {
            expect(trace).toMatchObject({ items: ITEMS, sink: RECORDED_TWO_ITEMS.sink, keep: keep && [keep[0] - 1, keep[1], keep[2]], key: { lanes: "two-items", supply } });
            expect(trace.in_hand!.map(lane => lane !== null)).toEqual(trace.held.map(held => held > 0));
            expect([trace.in_hand!.length, trace.in_sink!.length, trace.kept!.length]).toEqual([601, 601, 601]);
        }
    });

    test("every trace replays without a difference", () => {
        expect(traces.map(trace => replayKindTrace(trace).first)).toEqual(CELLS.map(() => null));
    });

    if (keep?.[0] === NEAR + 1) test("the hand changes to the far lane's item when the machine takes no more of the near one, and back", () => {
        for (const trace of traces) {
            const items = delivered(trace), near = ITEMS[NEAR], far = ITEMS[1 - NEAR];
            expect(items[0], trace.id).toBe(near);
            expect(items.slice(items.indexOf(far)), trace.id).toContain(near);
        }
    });
});

test("the sink takes up to two of each item, as a recipe of 10 seconds with one of each gives", () => {
    const key: KindKey = { ...CELLS[0], belt: "turbo-transport-belt", stack: 4, supply: "backed", layout: "side-straight", lanes: "two-items" };
    const [machine] = askPartsOfConfig(configOfKey(key, NEAR), [], { any_belt_pickup: true }).build.machines;
    expect(machine.inputs.filter(({ item }) => (ITEMS as readonly string[]).includes(item.name)).map(({ limit }) => limit)).toEqual([2, 2]);
});

describe("a recording of two items that differs", () => {
    const raw = recording("backed", [NEAR + 1, 240, 480]);
    /** The game with the rows of the last inserter, a legendary stack inserter, changed from a sample on */
    const changed = (change: (rows: Row[]) => void): Raw => {
        const copy = structuredClone(raw);
        change(copy.rows.at(-1)!);
        return { ...copy, meta: { ...copy.meta, cells: (copy.meta.cells as unknown[]).slice(-1) }, rows: copy.rows.slice(-1) };
    };
    const trace = () => cut(changed(() => {}))[0];

    test("the replay names the first sample with another item in the hand, and with other contents of the sink", () => {
        const good = trace(), first_grab = good.hands[0][0], delivery = good.hands[0][3];
        const in_hand = good.in_hand!.map((lane, s) => s >= first_grab && lane !== null ? (1 - lane) as 0 | 1 : lane);
        expect(replayKindTrace({ ...good, in_hand }).first).toMatchObject({ sample: first_grab, what: "item in the hand" });
        const in_sink = good.in_sink!.map((held, s): [number, number] => s === delivery ? [held[0], held[1] - 1] : held);
        expect(replayKindTrace({ ...good, in_sink }).first).toMatchObject({ sample: delivery, what: "sink stock" });
        const kept = good.kept!.map(() => 0 as const);
        expect(replayKindTrace({ ...good, kept }).first).not.toBeNull();
        expect(() => replayKindTrace({ ...good, in_sink: undefined })).toThrow("without all its fields");
    });

    test.each<[string, (rows: Row[], first_grab: number, delivery: number) => void, RegExp]>([
        ["a gain from the lane of the other item", (rows, grab, delivery) => { for (let s = grab; s < delivery; s++) rows[s][7] = 1; }, /a gain of 4 at sample \d+ with 0 lost/],
        ["a hand that changes its item", (rows, _, delivery) => { rows[delivery - 1][7] = 1; }, /changes its item/],
        ["a held count without an item", (rows, grab) => { rows[grab][7] = 0; }, /a gain|with the item 0/],
        ["a machine that used an item", (rows, _, delivery) => { rows[delivery + 1][9] -= 1; }, /a machine that holds/],
        ["an item kept against the plan", rows => { rows[300][10] = 1; }, /kept against the plan at sample 300/],
        ["a machine that is not empty at the release", rows => { rows[0][8] = 1; }, /not empty at the release/],
    ])("the cutter refuses %s", (_name, change, message) => {
        const [first_grab, , , delivery] = trace().hands[0];
        expect(() => cut(changed(rows => change(rows, first_grab, delivery)))).toThrow(message);
    });
});
