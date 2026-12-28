import { describe, expect, it } from 'vitest';
import { config_paths } from '../../config/config-paths';
import { dropLanesOf, laneCapacityIssues } from '../../config/lane-capacity-validator';
import { loadConfigFromFile } from '../../config/loader';
import type { Config } from '../../config/schema';
import type { InserterEdge } from '../../data-types/planner-facts';
import { toPlannerFacts } from './to-planner-facts';
import { laneFeedersOf } from '../shared-lanes/shared-lane-layout';

type Belt = Config['belts'][number];

/**
 * The utility science 480 sample with its output belts 3 and 4 as either-lane belts: the item on lane 1, lane 2 empty, and
 * the drops onto them at spots that name no lane
 */
async function utility480(): Promise<Config> {
    const config = structuredClone(await loadConfigFromFile(config_paths.UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN)) as Config;
    for (const belt of config.belts.filter(it => it.id === 3 || it.id === 4)) {
        const [first] = belt.lanes;
        belt.lanes = [first, { ingredient: null, stack_size: first.stack_size }] as Belt['lanes'];
    }
    for (const { sink } of config.inserters) {
        if (sink.type === 'belt' && (sink.id === 3 || sink.id === 4) && sink.drop !== undefined) delete (sink.drop as { lane?: 1 | 2 }).lane;
    }
    return config;
}

describe('a drop that names no lane on an either-lane belt', () => {
    it('can land on either lane: dropLanesOf gives both', () => {
        const belt = { lanes: [{ ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }] } as Belt;
        expect(dropLanesOf(belt, { drop: { position: 3 } }, { name: "iron-gear-wheel", quality: "normal" })).toEqual([1, 2]);
        expect(dropLanesOf(belt, { drop: { lane: 2, position: 3 } }, { name: "iron-gear-wheel", quality: "normal" })).toEqual([2]);
    });

    it('keeps two lanes\' capacity for the 240 a second of each output belt of the utility science 480 sample', async () => {
        const config = await utility480();
        expect(config.belts.find(belt => belt.id === 3)!.lanes.map(lane => lane.ingredient)).toEqual([{ name: "utility-science-pack", quality: "normal" }, null]);
        expect(laneCapacityIssues(config)).toEqual([]);
    });

    it('is a drop edge onto lane 1 of the belt in the planner facts', async () => {
        const edges = toPlannerFacts(await utility480()).edges
            .filter((edge): edge is InserterEdge => edge.via === 'inserter' && edge.to.startsWith('belt:3/'));
        expect(edges).toHaveLength(4);
        expect(new Set(edges.map(edge => edge.to))).toEqual(new Set(['belt:3/lane:1']));
    });

    it('is a feeder of lane 1 of the belt where the inserters bring the items from outside the build', () => {
        const config: Config = {
            setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 1, copies: 1 },
            machines: [],
            belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }] }],
            chests: [1, 2, 3, 4].map(id => ({ id, type: 'infinity-chest' as const, item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 100 }] })),
            inserters: [1, 2, 3, 4].map(id => ({ id, source: { type: 'chest' as const, id }, sink: { type: 'belt' as const, id: 1, drop: { position: 6 * id } } })),
        };
        expect(laneFeedersOf(config, 1, 1).map(feeder => feeder.spot_tiles)).toEqual([0, 6, 12, 18]);
        expect(laneFeedersOf(config, 1, 2)).toEqual([]);
    });
});
