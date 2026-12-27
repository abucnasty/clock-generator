import { ConfigSchema, type Config } from '../config/schema';
import { itemRef } from '../data/item-ref';

const end = (type: 'chest' | 'machine' | 'belt') => (id: number) => ({ type, id });
export const chest = end('chest'), machine = end('machine'), belt = end('belt');
export const stack = (source: object, sink: object, more = {}) => ({ source, sink, prototype: 'stack-inserter', quality: 'legendary', stack_size: 16, ...more });
export const lanes = (id: number, item: string, taken?: number) => ({ id, type: 'turbo-transport-belt', ...(taken && { strategy: 'export' }),
    lanes: [1, 2].map(() => ({ ingredient: itemRef(item), stack_size: 4, ...(taken && { consumption_per_second: taken }) })) });
export const furnace = (id: number, item = 'iron-plate') => ({ id, recipe: itemRef(item), crafting_speed: 86.18, productivity: 50, prototype: 'electric-furnace' });
export const drill = (id: number, ore: string, productivity = 80000, silo = 1) =>
    ({ id, type: 'big-mining-drill', mined_item_name: itemRef(ore), speed_bonus: 17.5, productivity, target: chest(silo) });
export const supply = (id: number, item: string) => ({ id, type: 'infinity-chest', item_filter: [{ item_name: itemRef(item), request_count: 200 }] });
export const silo = { id: 1, type: 'rocket-silo' };
export const plates = supply(2, 'copper-plate'), PLATES_IN = stack(chest(2), chest(1));

/** Drills into silo 1, which two furnaces on iron plates empty, with the inserters `more` as the fifth and on */
export const build = (items_per_second: number, { drills = [drill(1, 'iron-ore')], chests = [], more = [], belts = [], machines = [furnace(1), furnace(2)] }:
    { drills?: object[]; chests?: object[]; more?: object[]; belts?: object[]; machines?: object[] } = {}): Config => ConfigSchema.parse({
    setpoint: { item: itemRef('iron-plate'), items_per_second, copies: 1 }, machines, drills: { configs: drills }, chests: [silo, ...chests],
    belts: [lanes(1, 'iron-plate'), ...belts],
    inserters: [stack(chest(1), machine(1)), stack(chest(1), machine(2)), stack(machine(1), belt(1)), stack(machine(2), belt(1)), ...more],
});

/** The same silo with no drill: a stack inserter brings the ore from an infinity chest, and `plates_in` the copper plates that nothing takes out */
export const siloWithoutDrill = (items_per_second: number, plates_in: object = { ...PLATES_IN, prototype: 'inserter', quality: 'normal', stack_size: 1 }): Config =>
    build(items_per_second, { drills: [], chests: [plates, supply(3, 'iron-ore')], more: [stack(chest(3), chest(1)), plates_in] });
