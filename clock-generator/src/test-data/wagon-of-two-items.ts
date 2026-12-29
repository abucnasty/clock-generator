import { ConfigSchema, type Config } from '../config/schema';
import { itemRef } from '../data/item-ref';
import { chest, machine, stack, supply } from './silo-builds';

const onlyItem = (item: string) => ({ filters: [itemRef(item)] });

/** An assembler that makes one circuit a second from a cargo wagon with its own slots for each ingredient, and an inserter for each item on both sides of the wagon */
export const wagonOfTwoItems = (): Config => ConfigSchema.parse({
    format: 2,
    setpoint: { item: itemRef('electronic-circuit'), items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: itemRef('electronic-circuit'), prototype: 'assembling-machine-3', crafting_speed: 2, productivity: 0 }],
    belts: [],
    chests: [
        supply(1, 'iron-plate'), supply(4, 'copper-cable'),
        { id: 2, type: 'cargo-wagon', slot_filters: Array.from({ length: 40 }, (_, index) => ({ slot: index + 1, item: itemRef(index < 20 ? 'iron-plate' : 'copper-cable') })) },
        { id: 3, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true },
    ],
    inserters: [
        stack(chest(1), chest(2), { id: 1, ...onlyItem('iron-plate') }), stack(chest(4), chest(2), { id: 2, ...onlyItem('copper-cable') }),
        stack(chest(2), machine(1), { id: 3, ...onlyItem('iron-plate') }), stack(chest(2), machine(1), { id: 5, ...onlyItem('copper-cable') }),
        stack(machine(1), chest(3), { id: 4 }),
    ],
});
