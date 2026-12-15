import { itemRef as fixtureItem, sameItem, type ItemRef } from '../../../src/data/item-ref';
import { expect, test } from "vitest";
import { FactorioDataService } from "../../../src/data";
import { containerClockCases, containerClockConfig } from "../../game/builds/container-clock-fixtures";
import { askCorePart, type PartStep } from "../core-part";

/**
 * The container family's fill of tests/game/builds/container-clock-mechanics.test.ts ("the supplies fill the container")
 * asked of the core: a car, tank or cargo wagon between its supplies and a machine, run with no clock for 15000 ticks
 * (`tick`, world/update.rs `World::run_tick`), what it holds of each cut input read each tick (`container`), and its slots at the
 * end (`slots`). The supplies fill the container as far as its slots allow: the most it held of an item is what its free
 * slots and the slots filtered to the item hold (`SlotContainer.getCapacity`, from the config's slot filters). The
 * TypeScript ticked the build by hand (`TickByHand`: machines, then every inserter); the core ticks it in the shipped order.
 */
interface Expected {
    /** Slots of the container, from the game data (a wagon 40, legendary 100; a car and a tank 80) */
    slots: number;
    /** Per cut input: the most the container holds of it (its free and filtered slots times the stack size) */
    stock: Record<string, number>;
}

const EXPECTED: Record<string, Expected> = {
    "container-wagon-normal": { slots: 40, stock: { "iron-plate": 4000 } },
    "container-wagon-legendary": { slots: 100, stock: { "iron-plate": 10000 } },
    // 10 slots filtered to iron plates, 30 to copper plates: the copper slots take no iron
    "container-wagon-filtered": { slots: 40, stock: { "iron-plate": 1000 } },
    "container-wagon-legendary-mixed": { slots: 100, stock: { "iron-plate": 5000, "copper-cable": 10000 } },
    "container-car-mixed": { slots: 80, stock: { "iron-plate": 4000, "copper-cable": 8000 } },
    "container-tank-mixed": { slots: 80, stock: { "iron-plate": 4000, "copper-cable": 8000 } },
};
const CONTAINER = "chest:1";
const TICKS = 15_000;

for (const variant of containerClockCases()) {
    test(`${variant.name}: the core's supplies fill the container to its slots' stock and no further`, () => {
        const expected = EXPECTED[variant.name];
        const items = Object.keys(expected.stock);
        const config = containerClockConfig(variant);
        const steps: PartStep[] = [];
        for (let tick = 0; tick < TICKS; tick++) {
            steps.push({ tick: {} }, ...items.map(item => ({ container: { container: CONTAINER, item: fixtureItem(item) } })));
        }
        steps.push({ slots: { container: CONTAINER } });
        const { answers } = askCorePart(config, steps);
        const slots = answers.at(-1) as [ItemRef | null, number][];
        expect(slots.length).toBe(expected.slots);
        // getCapacity: the slots free or filtered to the item, a stack each
        const chest = config.chests!.find(c => c.id === 1)!;
        const filters = new Map(("slot_filters" in chest ? chest.slot_filters ?? [] : []).map(f => [f.slot, f.blocked ? null : f.item]));
        const per = 1 + items.length;
        for (const [k, item] of items.entries()) {
            const capacity = Array.from({ length: slots.length }, (_, s) => s + 1)
                .filter(slot => !filters.has(slot) || sameItem(filters.get(slot), fixtureItem(item))).length * FactorioDataService.findItemOrThrow(fixtureItem(item)).stack_size;
            const peak = Math.max(0, ...Array.from({ length: TICKS }, (_, tick) => answers[tick * per + 1 + k] as number));
            expect(capacity, `${item} fits in its filtered and free slots`).toBe(expected.stock[item]);
            expect(peak, `${item} fills the container, and no more`).toBe(expected.stock[item]);
        }
    });
}
