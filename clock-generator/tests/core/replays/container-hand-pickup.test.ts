import { itemRef as fixtureItem, type ItemRef } from '../../../src/data/item-ref';
import path from "node:path";
import { expect, test } from "vitest";
import { game_fixture_paths } from "../../game/helpers/fixture-paths";
import { askCorePart, type PartHand, type PartStep } from "../core-part";
import { readCommittedJson } from "../../committed-data.cjs";

/**
 * src/simulation/components/container-hand-pickup.native.test.ts asked of the core: a stack inserter's pickup from the
 * slots of a trunk into an engine assembler (`pickup`, world/inserter.rs `pickup_pickup`: what the assembler accepts of the gears
 * and the slots the hand empties), its drop into the assembler (`drop`) and a second pickup, with the trunk's slots and
 * the assembler's inventory written from the recording. The trunk is a car with its slots past 48 blocked and the
 * recorded stock as its contents, the 48 slots of the TypeScript test's container. The recording's own event counts are
 * read alone, as in that file.
 */
interface Slot { slot: number; name: string; count: number }
interface Cell { cell: number; state: string; many: boolean; destination_input: Slot[]; destination_output: Slot[] }
interface Event { tick: number; role: string; event: string; stage: string; result?: boolean }
const fixture = readCommittedJson(path.join(game_fixture_paths.SOURCE_SEARCH, "observations.json.zst")) as {
    initial: Cell[]; interventions: { stocks?: { cell: number; slots: Slot[] }[] }[]; events: Event[]; observation_target_full_checks_excluded_each: number;
};
const INSERTER = "inserter:3", CAR = "chest:1", MACHINE = "machine:2";

test.each(fixture.initial)("Mechanics: the core's pickup from supplied inventories in native cell $cell $state / many=$many", cell => {
    const stocks = fixture.interventions.find(i => i.stocks)!.stocks!.find(s => s.cell === cell.cell)!.slots;
    const config = {
        setpoint: { item: { name: "engine-unit", quality: "normal" }, items_per_second: 1, copies: 1 }, belts: [],
        machines: [{ id: 2, recipe: { name: "engine-unit", quality: 'normal' as const }, crafting_speed: 1.25, productivity: 0 }],
        chests: [{ type: "car", id: 1, contents: stocks.map(s => ({ slot: s.slot, item: fixtureItem(s.name), count: s.count })),
            slot_filters: Array.from({ length: 32 }, (_, k) => ({ slot: 49 + k, blocked: true })) }],
        inserters: [{ id: 3, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 2 }, stack_size: 16, filters: [{ name: "iron-gear-wheel", quality: "normal" }] }],
    };
    const accepted = cell.state === "accepting";
    const steps: PartStep[] = [...Object.values(cell.destination_input), ...Object.values(cell.destination_output)]
        .map(s => ({ set: { machine: MACHINE, item: fixtureItem(s.name), quantity: s.count } }));
    const first = steps.length;
    steps.push({ pickup: { inserter: INSERTER, tick: 0 } }, { container: { container: CAR, item: { name: "iron-gear-wheel", quality: "normal" } } }, { slots: { container: CAR } });
    if (accepted) {
        // independently deliver the first hand into the otherwise inert engine assembler, then pick up again
        steps.push({ drop: { inserter: INSERTER, tick: 1 } }, { input: { machine: MACHINE, item: { name: "iron-gear-wheel", quality: "normal" } } },
            { pickup: { inserter: INSERTER, tick: 2 } }, { container: { container: CAR, item: { name: "iron-gear-wheel", quality: "normal" } } });
    }
    const { answers } = askCorePart(config, steps);
    const [hand, source, slots] = answers.slice(first, first + 3) as [PartHand, number, [ItemRef | null, number][]];
    expect(hand.quantity).toBe(accepted ? 16 : 0);
    expect(source).toBe(accepted ? 32 : 48);
    if (accepted && cell.many) expect(slots.slice(32).every(([, count]) => count === 0)).toBe(true);
    const owned = fixture.events.filter(e => e.tick === 4 && e.role === `hand_${cell.cell}`);
    const slot_events = owned.filter(e => e.event === "pickup" && e.stage === "source-slot");
    const checks = owned.filter(e => e.event === "pickup" && e.stage === "accept");
    expect(slot_events).toHaveLength(cell.state === "output-overloaded" ? 0 : cell.many ? accepted ? 16 : 48 : 1);
    expect(checks).toHaveLength(cell.state === "output-overloaded" ? 0 : cell.many && accepted ? 16 : 1);
    expect(checks.every(e => e.result === accepted)).toBe(true);
    expect(fixture.observation_target_full_checks_excluded_each).toBe(106);
    if (accepted) {
        const [, put, again, left] = answers.slice(first + 3) as [unknown, number, PartHand, number];
        expect(put).toBe(16);
        expect(again.quantity).toBe(0);
        expect(left).toBe(32);
        const later = fixture.events.filter(e => e.tick === 12 && e.role === `hand_${cell.cell}`);
        expect(later.filter(e => e.event === "pickup" && e.stage === "source-slot")).toHaveLength(cell.many ? 32 : 1);
        expect(later.filter(e => e.event === "pickup" && e.stage === "accept").map(e => e.result)).toEqual([false]);
    }
});
