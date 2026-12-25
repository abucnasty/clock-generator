import { itemRef } from "../data/item-ref";
import { expect, it } from "vitest";
import { parseConfig } from "../config/loader";
import { verdictWithCopies } from "./shared-lanes/copies-verdict";
import { clockFromWindows } from "./plan/unclocked-run";
import { currentRunBackend } from "./plan/run-backend";
import { quiet } from "./generate-blueprint-test-helpers";
import { outputSwingLimitOf } from "./plan/output-swing-limit";
import { ladderInputsOf } from "./shared-lanes/shared-lane-verdict";
import { copiesSpanOf } from "./shared-lanes/shared-lane-verdict-runs";

/** The ladder asks for the events of the lines only; this asks for each hand with what held it up */
function withWholeHands<T>(work: () => T): T {
    const backend = currentRunBackend()!, original = backend.core;
    backend.core = { ...original, run: request => {
        const { members, ...asked } = JSON.parse(request);
        delete members.line_events;
        return original.run(JSON.stringify({ ...asked, members }));
    } };
    try {
        return work();
    } finally {
        backend.core = original;
    }
}

it("can judge zero wait on shared buffers whose downstream inserters miss free-cadence puts", async () => {
    const recipe = "copper-cable";
    const item = itemRef(recipe);
    const inserter = { prototype: "stack-inserter", quality: "legendary", stack_size: 16 };
    const copies = [1, 2];
    const config = await parseConfig(JSON.stringify({
        setpoint: { item, copies: 2, items_per_second: 60, copy_offset: { x: 0, y: 4 } },
        machines: copies.map(id => ({ id, prototype: "assembling-machine-3", recipe: { name: recipe, quality: 'normal' as const }, crafting_speed: 6,
            productivity: 0, position: { x: (id - 1) * 4, y: 0 } })),
        chests: copies.map(id => ({ id, type: "infinity-chest", position: { x: (id - 1) * 4, y: -3 },
            item_filter: [{ item_name: { name: "copper-plate", quality: "normal" }, request_count: 100 }] })),
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: item, stack_size: 4 }, { ingredient: item, stack_size: 4 }] }],
        inserters: [
            ...copies.map(id => ({ ...inserter, id, position: { x: (id - 1) * 4, y: -2 },
                source: { type: "chest", id }, sink: { type: "machine", id } })),
            ...copies.map(id => ({ ...inserter, id: id + 2, position: { x: (id - 1) * 4, y: 2 },
                source: { type: "machine", id }, sink: { type: "belt", id: 1 } })),
        ],
        output_lines: {
            lines: [
                ...copies.flatMap(copy => [
                    { id: `drop ${copy}/1`, length: 256, feeds: `buffer span ${copy}` },
                    { id: `buffer span ${copy}`, length: 768, feeds: `drop ${copy}/2` },
                    { id: `drop ${copy}/2`, length: 256, feeds: `sender ${copy}` },
                    { id: `sender ${copy}`, length: 256 },
                ]),
                { id: "main 1", length: 256, feeds: "main span" },
                { id: "main span", length: 768, feeds: "main 2" },
                { id: "main 2", length: 256, feeds: "loader" },
                { id: "loader", length: 128, end: "loader" },
            ],
            side_loads: copies.map(copy => ({ sender: `sender ${copy}`, receiver: `main ${copy}`, side: "downstream", onto: "belt" })),
            splitters: [],
            drops: copies.flatMap(copy => [1, 2].map(arm => ({ copy, inserter: arm + 2, entity: null, line: `drop ${copy}/${arm}`, spot: 128 }))),
            terminal_lanes: [{ belt: 1, lane: 1, physical: 1, line: "loader" }],
            copies: 2,
            fallbacks: [],
        },
    }));
    expect(outputSwingLimitOf(config)).toBeUndefined();
    const repeated = (start: number, end: number) => [0, 64, 128, 192].map(offset => ({ start: start + offset, end: end + offset }));
    const windows = {
        "inserter:1": repeated(1, 63),
        "inserter:2": repeated(1, 63),
        "inserter:3": repeated(20, 22),
        "inserter:4": repeated(58, 60),
    };
    const clock = clockFromWindows(config, windows, 256, quiet);
    const verdict = verdictWithCopies({ config, windows, window_cycle_ticks: 256, expected_output_items: 128 },
        () => true, false, "shared buffer", quiet);
    const judged = verdict.lane_check.judgement;
    expect(clock.stability_check).toMatchObject({ expected_output_items: 128, actual_output_items: 128, holds: true });
    expect(verdict.holds).toBe(true);
    expect(judged?.losses).toEqual([]);
    expect(judged?.output_lines?.statuses).toHaveLength(4);
    expect(judged?.output_lines?.statuses.every(status => status.status === "graph")).toBe(true);
    expect(judged?.output_lines?.waits).toEqual([]);

    const input = ladderInputsOf(config, windows, 256);
    const { run } = withWholeHands(() => copiesSpanOf(config, { rows: [], copies: { later: ["whole"] } },
        input.windows, 256, input.window_cycles, quiet, input.ends));
    expect([run.from, run.to]).toEqual(judged?.output_lines?.window);
    type Hand = { copy: number; inserter: number; arrival: number; last: number | null; stacks: { put: number }[];
        blocked: number | null; free_cadence: boolean; queued: number | null; held: number | null };
    const raw = run.lines_member as { hands: Hand[] };
    const hands = raw.hands.filter(hand => hand.arrival >= run.from && hand.last !== null);
    const offsets = (hand: Hand) => hand.stacks.map(stack => stack.put - hand.arrival);
    const delayed = hands.filter(hand => hand.inserter === 4 && hand.blocked === hand.arrival + 1);
    expect(new Set(delayed.map(hand => hand.copy))).toEqual(new Set(copies));
    for (const hand of delayed) {
        expect(offsets(hand)).toEqual([0, 2, 4, 6]);
        expect(hand).toMatchObject({ free_cadence: true, queued: null, held: null });
    }
});
