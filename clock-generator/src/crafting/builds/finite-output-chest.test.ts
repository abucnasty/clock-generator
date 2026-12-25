import { PartScenario } from "../../../tests/core/part-scenario";
import { ConfigSchema } from "../../config";
import { CraftingStatus } from "../../../tests/state/phase-codes";
import { expect, it } from 'vitest';
import { withoutOutsideSupply } from '../../config/outside-supply';
import { ChestType } from '../../common/entity-types';
import { loadConfigFromFile } from '../../config/loader';
import { config_paths } from '../../config/config-paths';
import { itemRef } from '../../data/item-ref';

it('fills a finite terminal chest and stops production, while an infinity chest keeps accepting output', async () => {
    const sample = withoutOutsideSupply(await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240));
    const item = itemRef('automation-science-pack');
    for (const infinity of [false, true]) {
        const config = ConfigSchema.parse({ ...sample,
            chests: infinity
                ? [{ id: 1, type: ChestType.INFINITY_CHEST, item_filter: [{ item_name: item, request_count: 1 }] }]
                : [{ id: 1, type: ChestType.BUFFER_CHEST, storage_size: 1, item_filter: item }],
            inserters: sample.inserters.map(inserter => inserter.source.type === 'machine'
                ? { ...inserter, sink: { type: 'chest', id: 1 } } : inserter),
        });
        const probe = new PartScenario(config);
        const index = config.inserters.findIndex(i => i.sink.type === 'chest' && i.sink.id === 1);
        const id = `inserter:${config.inserters[index].id ?? index + 1}`;
        probe.advance(5_000);
        const first = probe.hand(id), made = probe.machine('machine:1');
        probe.advance(1_000);
        const second = probe.hand(id), end = probe.machine('machine:1');
        const room = probe.room('chest:1', item), stock = probe.quantity('chest:1', item);
        const capacity = infinity ? undefined : probe.read<number>({container_capacity: {container: 'chest:1'}});
        probe.run();
        expect(first().dropped).toBeGreaterThan(0);
        if (infinity) {
            expect(room()).toEqual({full: false, room: 'unbounded'});
            expect(second().dropped).toBeGreaterThan(first().dropped!);
            expect(end().total_crafted).toBeGreaterThan(made().total_crafted);
        } else {
            expect(room().full).toBe(true);
            expect(stock()).toBe(capacity!());
            expect(first().dropped).toBe(capacity!());
            expect(second().dropped).toBe(first().dropped);
            expect(end().total_crafted).toBe(made().total_crafted);
            expect(end().status).toBe(CraftingStatus.FULL_OUTPUT);
        }
    }
});
