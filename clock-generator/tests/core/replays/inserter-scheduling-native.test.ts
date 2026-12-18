import path from "node:path";
import { expect, test } from "vitest";
import { game_fixture_paths } from "../../game/helpers/fixture-paths";
import { askCorePart, type PartEvent, type PartHand, type PartMachine, type PartStep } from "../core-part";
import { readCommittedJson } from "../../committed-data.cjs";

/**
 * src/simulation/inserter-scheduling-native.test.ts asked of the core: three copper cable cells (an assembling machine 3,
 * a legendary stack inserter of 16, a buffer chest), whole ticks of the build (`tick`,
 * world/update.rs `World::run_tick`) with its update list observed (`observe`, `events`), the machines' outputs written as the
 * recording's probe wrote them (`add`, `progress`, `output_insert`: an insert that tells the output's subscribers). Each
 * tick's hands, outputs, products finished and chest contents are read before the tick (`hand`, `machine`, `container`),
 * and each inserter's events of the ticks up to 20 are laid against the game's. The core's tick k is the TypeScript test's
 * tick k - 1 (its first update ran at tick 0), so the events are told by the TypeScript's tick.
 */
const observed_event_names = { alarm: "Alarm", wake: "Activation", sleep: "Deactivation", update: "Update" } as const;

interface NativePartial {
    visible: { tick: number; hands: number[]; source_output: number[]; finished: number[]; sink_cable: number[] }[];
    events: { probe_tick: number; event: keyof typeof observed_event_names; role: string }[];
}

/** The measured independent AM3 -> stack16 -> empty48-slot sink topology, with no injected held items (inserter-scheduling.fixture.ts) */
const CONFIG = {
    setpoint: { item: { name: "copper-cable", quality: "normal" as const }, items_per_second: 5, copies: 3 },
    machines: [1, 2, 3].map(id => ({ id, recipe: { name: "copper-cable", quality: 'normal' as const }, productivity: 0, crafting_speed: 1.25, prototype: "assembling-machine-3" })),
    inserters: [1, 2, 3].map(id => ({ id, source: { type: "machine", id }, sink: { type: "chest", id },
        prototype: "stack-inserter", quality: "legendary", stack_size: 16, filters: [{ name: "copper-cable", quality: "normal" as const }] })),
    belts: [],
    chests: [1, 2, 3].map(id => ({ id, type: "buffer-chest", storage_size: 4800, item_filter: { name: "copper-cable", quality: "normal" as const }, prototype: "steel-chest" })),
};
const CELLS = [1, 2, 3];

test("Mechanics: the core's production source transfers derive RI5 partial sleep, activation and top-up outcomes", () => {
    const native: NativePartial = readCommittedJson(path.join(game_fixture_paths.PARTIAL_HAND_NOTIFICATIONS, "observations.json.zst"));
    const steps: PartStep[] = [
        ...CELLS.map((n, k) => ({ add: { machine: `machine:${n}`, item: { name: "copper-cable", quality: "normal" as const }, quantity: [0, 8, 16][k] } })),
        { observe: {} },
        // the setup pickups (the TypeScript's tick 0): empty, 8 and 16 in the hands before the mapped native window
        { tick: {} },
        ...CELLS.map(n => ({ hand: { inserter: `inserter:${n}` } })),
        { events: {} },
    ];
    const setup = steps.length - 1 - CELLS.length;
    const at: { tick: number; reads: number; events: number }[] = [];
    for (let tick = 1; tick <= 24; tick++) {
        const reads = steps.length;
        steps.push(...CELLS.map(n => ({ hand: { inserter: `inserter:${n}` } })), ...CELLS.map(n => ({ machine: { machine: `machine:${n}` } })),
            ...CELLS.map(n => ({ container: { container: `chest:${n}`, item: { name: "copper-cable", quality: "normal" as const } } })));
        if (tick === 8) {
            for (const n of CELLS) steps.push({ add: { machine: `machine:${n}`, item: { name: "copper-plate", quality: "normal" }, quantity: 1 } }, { progress: { machine: `machine:${n}`, progress: 0.99, bonus: 0 } });
        }
        if (tick === 14) for (const n of CELLS) steps.push({ output_insert: { machine: `machine:${n}`, item: { name: "copper-cable", quality: "normal" as const }, quantity: 8 } });
        steps.push({ tick: {} }, { events: {} });
        at.push({ tick, reads, events: steps.length - 1 });
    }
    const { answers } = askCorePart(CONFIG, steps);
    expect(answers.slice(setup, setup + CELLS.length).map(hand => (hand as PartHand).quantity)).toEqual([0, 8, 16]);
    const visible = at.map(({ tick, reads }) => {
        const read = answers.slice(reads, reads + 3 * CELLS.length);
        const machines = read.slice(CELLS.length, 2 * CELLS.length) as PartMachine[];
        return { tick, hands: read.slice(0, CELLS.length).map(hand => (hand as PartHand).quantity),
            source_output: machines.map(machine => machine.output), finished: machines.map(machine => machine.finished),
            sink_cable: read.slice(2 * CELLS.length) as number[] };
    });
    const first = visible.findIndex((row, k) => JSON.stringify(row) !== JSON.stringify(native.visible[k]));
    expect(first < 0 ? null : visible[first].tick, "the first tick the core's visible state differs from the game's").toBeNull();
    expect(visible).toEqual(native.visible);
    // each inserter's own sequence, as that file compares it: independent sources have differing native traversal orders
    const events = at.flatMap(({ tick, events }) => (answers[events] as PartEvent[]).map(([event, entity]) => ({ tick, event, entity })));
    for (const n of CELLS) {
        expect(events.filter(it => it.entity === `inserter:${n}` && it.tick <= 20).map(it => [it.tick, it.event]), `inserter:${n}`)
            .toEqual(native.events.filter(it => it.role === `hand_${n}`).map(it => [it.probe_tick, observed_event_names[it.event]]));
    }
});
