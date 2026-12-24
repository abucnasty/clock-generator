import { itemRef } from 'clock-generator/light';
import type { Config } from 'clock-generator/browser';
import sampleScaffold from 'clock-generator/resources/config-samples/smelting/iron-plate/iron-plate-80-car-chest.scaffold?raw';

/** The string of a sample blueprint of the repository */
export const SAMPLE_BLUEPRINT = sampleScaffold.trim();

/**
 * Four gear assemblers from one belt, each into a chest of its own, pasted from a blueprint: every row has the number of
 * its entity. Check passes and offers one assembler as 4 copies where the chests are buffer chests.
 */
export function pastedUnits(chest: 'car' | 'cargo-wagon' | 'buffer-chest' = 'car'): Config {
    const units = Array.from({ length: 4 }, (_, index) => index + 1);
    return {
        setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 1.75, copies: 1 },
        machines: units.map(id => ({ id, recipe: itemRef('iron-gear-wheel'), crafting_speed: 1, productivity: 0, entity_number: 100 + id })),
        inserters: units.flatMap(id => [
            { id: 2 * id - 1, source: { type: 'belt', id: 1 }, sink: { type: 'machine', id }, stack_size: 1, filters: [itemRef('iron-plate')], entity_number: 200 + id },
            { id: 2 * id, source: { type: 'machine', id }, sink: { type: 'chest', id }, stack_size: 1, filters: [itemRef('iron-gear-wheel')], entity_number: 300 + id },
        ]),
        belts: [{ id: 1, type: 'transport-belt', entity_number: 7,
            lanes: [{ ingredient: itemRef('iron-plate'), stack_size: 1, lane_end: { kind: 'infinite' } }, { ingredient: null, stack_size: 1 }] }],
        chests: units.map(id => ({ id, type: chest, entity_number: 400 + id,
            ...(chest === 'buffer-chest' && { storage_size: 48, item_filter: itemRef('iron-gear-wheel') }) })),
        pasted_build: { blueprint: SAMPLE_BLUEPRINT },
    } as Config;
}

/** The numbers of a build's rows, by list; a row without one is undefined */
export function entityNumbers(build: Pick<Config, 'machines' | 'inserters' | 'belts' | 'chests' | 'drills'>) {
    const of = (rows: readonly { entity_number?: number }[] = []) => rows.map(row => row.entity_number);
    return { machines: of(build.machines), inserters: of(build.inserters), belts: of(build.belts), chests: of(build.chests), drills: of(build.drills?.configs) };
}
