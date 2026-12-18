import path from "node:path";
import { expect, test } from "vitest";
import { game_fixture_paths } from "../../game/helpers/fixture-paths";
import { askCorePart, type PartHand, type PartMachine, type PartStep } from "../core-part";
import { readCommittedJson } from "../../committed-data.cjs";

/**
 * src/simulation/components/hand-native-carry.test.ts asked of the core: a stack inserter from an assembler of 32 copper
 * cables into a trunk of 48 slots, ticked whole (`tick`, world/update.rs `World::run_tick`), its enable written before each tick
 * from the game's measured circuit stream (`control`, a game-clock control that looks no tick ahead, as the TypeScript
 * test's), and the trunk filled with iron plates after the first tick as the probe did (`container_add`). The trunk is a
 * car with its slots past 48 blocked, the 48 slots of the TypeScript test's container. Its first slot is filtered to
 * iron plates, which the recorded container was not: the build lists only the items a config names. The plates fill
 * all 48 slots after the first tick, before any cable is dropped, so the filter changes no slot.
 */
interface Row { tick: number; hand: { held: number; disabled: boolean } }
const INSERTER = "inserter:3", MACHINE = "machine:1", CAR = "chest:2";

test("Mechanics: the core's real pickup stays carried across full-destination clock edges", () => {
    const native = readCommittedJson(path.join(game_fixture_paths.CIRCUIT_EVALUATION, "visible-window.json.zst")) as {
        rows: Row[]; interventions: { tick: number; inserted: number }[];
    };
    const config = {
        setpoint: { item: { name: "copper-cable", quality: "normal" }, items_per_second: 1, copies: 1 }, belts: [],
        machines: [{ id: 1, recipe: { name: "copper-cable", quality: 'normal' as const }, crafting_speed: 1.25, productivity: 0 }],
        chests: [{ type: "car", id: 2, slot_filters: [{ slot: 1, item: { name: "iron-plate", quality: "normal" } }, ...Array.from({ length: 32 }, (_, k) => ({ slot: 49 + k, blocked: true }))] }],
        inserters: [{ id: 3, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, stack_size: 16, filters: [{ name: "copper-cable", quality: "normal" }] }],
    };
    const steps: PartStep[] = [{ set: { machine: MACHINE, item: { name: "copper-cable", quality: "normal" }, quantity: 32 } }];
    const hands: number[] = [];
    for (const row of native.rows) {
        steps.push({ control: { inserter: INSERTER, enabled: !row.hand.disabled, looks_ahead: false, game_clock: true } }, { tick: {} });
        hands.push(steps.length);
        steps.push({ hand: { inserter: INSERTER } });
        if (row.tick === native.interventions[0].tick) steps.push({ container_add: { container: CAR, item: { name: "iron-plate", quality: "normal" }, quantity: native.interventions[0].inserted } });
    }
    steps.push({ machine: { machine: MACHINE } }, { container: { container: CAR, item: { name: "iron-plate", quality: "normal" } } });
    const { answers } = askCorePart(config, steps);
    native.rows.forEach((row, k) => expect(answers[hands[k] - 1], "the tick the world stands at").toBe(row.tick));
    const last = answers[hands.at(-1)!] as Required<PartHand>;
    expect(last.picked).toBe(16); // pickup is derived, never injected into the hand
    expect(last.dropped).toBe(0);
    expect((answers.at(-2) as PartMachine).output).toBe(16);
    expect(answers.at(-1)).toBe(4800);
    expect(hands.map(at => (answers[at] as PartHand).quantity)).toEqual(native.rows.map(row => row.hand.held));
    expect(new Set(native.rows.map(row => row.hand.disabled))).toEqual(new Set([true, false]));
});
