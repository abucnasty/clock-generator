import { PartScenario } from "../../../tests/core/part-scenario";
import { describe, expect, it } from 'vitest';
import { ConfigSchema } from '../../config/schema';
import { plantIntoCars, stack, steelHub } from '../../../tests/crafting/container-output.fixture';
import { CONTAINER_OUTPUT_PATH_REFUSAL } from '../../config/errors';
import { itemRef, sameItem } from '../../data/item-ref';
import { Entity } from '../../entities';
import { createEntityRegistryFromConfig } from './config-registry';
import { outputPartsOf, outputPathOf } from './cycle/swing-counts';

describe('a product that leaves through a container', () => {
    it('is taken out of the build by the inserters from the container, which the furnace puts it into', () => {
        const registry = createEntityRegistryFromConfig(steelHub());
        const steel = registry.getAll().filter(Entity.isMachine).find(machine => sameItem(machine.output.item_name, itemRef('steel-plate')))!;
        const path = outputPathOf(steel, registry);
        expect(path.containers.map(it => it.entity_id.id)).toEqual(['chest:2']);
        expect(path.feeders.map(it => it.entity_id.id)).toEqual(['inserter:2']);
        expect(path.takers.map(it => it.entity_id.id)).toEqual(['inserter:3']);
    });

    it('is as before where the product ends in a container nothing takes from', () => {
        const config = steelHub();
        const registry = createEntityRegistryFromConfig({ ...config, inserters: config.inserters.filter((_, index) => index !== 2), belts: [] });
        const steel = registry.getAll().filter(Entity.isMachine).find(machine => sameItem(machine.output.item_name, itemRef('steel-plate')))!;
        const path = outputPathOf(steel, registry);
        expect(path.containers).toEqual([]);
        expect(path.feeders.map(it => it.entity_id.id)).toEqual(['inserter:2']);
    });

    it('leaves through two cars side by side, each with its own inserters', () => {
        const config = plantIntoCars(10);
        const registry = createEntityRegistryFromConfig(config);
        const path = outputPathOf(registry.getAll().filter(Entity.isMachine)[0], registry);
        expect(path.containers.map(it => it.entity_id.id)).toEqual(['chest:1', 'chest:2']);
        expect(outputPartsOf(path).map(({ inserter, part }) => [inserter.entity_id.id, part.toString()]))
            .toEqual([['inserter:6', '1/4'], ['inserter:7', '1/4'], ['inserter:8', '1/4'], ['inserter:9', '1/4']]);
    });

    it('gives the inserters out of each car the part of the inserters into it', () => {
        const config = plantIntoCars(10);
        // both of the first car's silos but one of the second's: its one inserter has the whole half
        const registry = createEntityRegistryFromConfig({ ...config, inserters: config.inserters.slice(0, -1) });
        const parts = outputPartsOf(outputPathOf(registry.getAll().filter(Entity.isMachine)[0], registry));
        expect(parts.map(({ inserter, part }) => [inserter.entity_id.id, part.toString()]))
            .toEqual([['inserter:6', '1/4'], ['inserter:7', '1/4'], ['inserter:8', '1/2']]);
    });

    it('is refused where one inserter puts it into a car and another straight onto a belt', () => {
        const config = plantIntoCars(10);
        const registry = createEntityRegistryFromConfig(ConfigSchema.parse({ ...config,
            inserters: [...config.inserters, stack({ type: 'machine', id: 1 }, { type: 'belt', id: 4 }, ['quantum-processor'])],
            belts: [...config.belts, { id: 4, type: 'turbo-transport-belt', lanes: [1, 2].map(() => ({ ingredient: itemRef('quantum-processor'), stack_size: 4 })) }] }));
        expect(() => outputPathOf(registry.getAll().filter(Entity.isMachine)[0], registry)).toThrow(CONTAINER_OUTPUT_PATH_REFUSAL);
    });

    it('is refused when it passes through a second container', () => {
        const config = steelHub();
        const two = ConfigSchema.parse({ ...config,
            inserters: [...config.inserters.map((inserter, index) => index === 2 ? { ...inserter, sink: { type: 'chest', id: 3 } } : inserter),
                stack({ type: 'chest', id: 3 }, { type: 'belt', id: 1 }, ['steel-plate'])],
            chests: [...config.chests!, { type: 'car', id: 3 }] });
        const registry = createEntityRegistryFromConfig(two);
        const steel = registry.getAll().filter(Entity.isMachine).find(machine => sameItem(machine.output.item_name, itemRef('steel-plate')))!;
        expect(() => outputPathOf(steel, registry)).toThrow(CONTAINER_OUTPUT_PATH_REFUSAL);
    });

    it('warms up a hub per item: each inserter out of the wagon waits for its own item, not for the wagon to be full of all', () => {
        const probe = new PartScenario(steelHub());
        probe.write({prepare: {}});
        const ore = probe.quantity('chest:2', itemRef('iron-ore'));
        const iron = probe.quantity('chest:2', itemRef('iron-plate'));
        const steel = probe.quantity('chest:2', itemRef('steel-plate'));
        probe.run();
        expect(ore()).toBe(1000);
        expect(iron()).toBe(500);
        expect(steel()).toBe(500);
    });
});
