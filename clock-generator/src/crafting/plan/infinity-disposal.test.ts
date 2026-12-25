import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { describe, expect, it } from 'vitest';
import { withoutOutsideSupply } from '../../config/outside-supply';
import { Config, ConfigSchema } from '../../config/schema';
import { loadConfigFromFile } from '../../config/loader';
import { config_paths } from '../../config/config-paths';
import { Chest, Entity, EntityId } from '../../entities';
import { CraftingStatus } from '../../../tests/state/phase-codes';
import { PartScenario } from '../../../tests/core/part-scenario';
import { timelineOf } from './core-timeline';
import { decodeCorpus } from './run-corpus';
import { createInserterCoverageValidator, validateInserterCoverage } from '../../config/inserter-coverage-validator';
import { validateConfig } from './validate-config';
import { itemRef, sameItem } from '../../data/item-ref';
function infinityOf(config: Config) {
    const chest = createEntityRegistryFromConfig(config).getEntityByIdOrThrow(EntityId.forChest(1));
    if (!Entity.isChest(chest) || !Chest.isInfinityChest(chest)) throw new Error('expected an infinity chest');
    return chest;
}

const item = itemRef('automation-science-pack');
async function disposalConfig(explicit = false): Promise<Config> {
    const sample = withoutOutsideSupply(await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240));
    return ConfigSchema.parse({ ...sample,
        chests: [{ id: 1, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
        inserters: sample.inserters.map(inserter => inserter.source.type === 'machine'
            ? { ...inserter, filters: explicit ? [item] : undefined, sink: { type: 'chest', id: 1 } } : inserter),
    });
}

it.each([false, true])('accepts output with explicit filters=%s, records deliveries, and never accumulates discarded items', async explicit => {
    const config = await disposalConfig(explicit);
    expect(validateConfig(config).window_cycle_ticks).toBeGreaterThan(0);
    const registry = createEntityRegistryFromConfig(config);
    const container = 'chest:1';
    const output = registry.getAll().filter(Entity.isInserter).find(ins => ins.sink.entity_id.id === container)!;
    expect([...output.filtered_items]).toEqual([item]);
    const part = new PartScenario(config);
    const options = {window_cycle_ticks: 6_000};
    part.write({timeline_start: options});
    part.advance(1_000);
    const first = part.hand(output.entity_id.id);
    part.advance(1_000);
    const delivered = part.hand(output.entity_id.id);
    const discarded = part.read<number>({container_total: {container}});
    const raw = part.read({timeline_read: {requested_ticks: 6_000, ticks_before_recording: 0}});
    part.write({refuse_container: {container, item, refused: true}});
    part.advance(1_000);
    const stopped = part.hand(output.entity_id.id);
    part.advance(1_000);
    const still = part.hand(output.entity_id.id);
    const blocked = part.machine('machine:1');
    part.write({refuse_container: {container, item, refused: false}});
    part.advance(1_000);
    const reopened = part.hand(output.entity_id.id);
    part.run();
    expect(delivered().dropped).toBeGreaterThan(first().dropped);
    expect(discarded()).toBe(0);
    const recording = timelineOf(registry, options, 1, decodeCorpus(JSON.stringify(raw())));
    expect(recording.events.some(event => event.kind === 'drop' && sameItem(event.item, item) && event.amount > 0)).toBe(true);
    expect(recording.entities.find(entity => entity.id === container)).toMatchObject({items: [], note: 'All incoming items are removed. This chest supplies no items.'});
    expect(still().dropped).toBe(stopped().dropped);
    expect(blocked().status).toBe(CraftingStatus.FULL_OUTPUT);
    expect(reopened().dropped).toBeGreaterThan(stopped().dropped);
});

it('keeps configured supplies constant while disposing of other incoming items', async () => {
    const config = await disposalConfig();
    config.chests![0] = { type: 'infinity-chest', id: 1, item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 10 }], remove_unfiltered_items: true };
    const chest = infinityOf(config);
    expect(chest.getItemFilters()).toEqual([{ name: "iron-plate", quality: "normal" }]);
    expect(chest.acceptsItem(item)).toBe(true);
    const container = chest.entity_id.id, part = new PartScenario(config);
    part.write({container_add: {container, item, quantity: 500}});
    part.write({container_take: {container, item: { name: "iron-plate", quality: "normal" }, quantity: 5}});
    const supply = part.quantity(container, itemRef('iron-plate')), discarded = part.quantity(container, item);
    part.run();
    expect(supply()).toBe(10);
    expect(discarded()).toBe(0);
});

it('does not treat a removal-only chest as an ingredient source or suggest one to fix a missing input', async () => {
    const config = await disposalConfig();
    config.inserters = [{ id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 16 }];
    const issues = validateInserterCoverage(config);
    expect(issues.filter(issue => issue.kind === 'missing_input_inserter').length).toBeGreaterThan(0);
    expect(issues.filter(issue => issue.kind === 'missing_input_inserter').flatMap(issue => issue.fix_options)
        .some(fix => fix.type === 'existing_connection' && fix.endpoint_type === 'chest' && fix.endpoint_id === 1)).toBe(false);
    const entity = createEntityRegistryFromConfig(config).getEntityByIdOrThrow(EntityId.forInserter(1));
    expect(Entity.isInserter(entity) && entity.filtered_items.size).toBe(0);
    const output = issues.find(issue => issue.kind === 'missing_output_inserter')!;
    expect(output.fix_options).toContainEqual({ type: 'existing_connection', endpoint_type: 'chest', endpoint_id: 1, item_name: item });
});

it('gives an actionable error for an empty receiving chest with removal disabled, while preserving old filtered configs', async () => {
    const config = await disposalConfig();
    const disabled = { ...config, chests: [{ type: 'infinity-chest', id: 1, item_filter: [] }] };
    const parsed = ConfigSchema.safeParse(disabled);
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(parsed.error.issues[0].message).toContain('enable Remove unfiltered items');
    config.chests![0] = { type: 'infinity-chest', id: 1, item_filter: [{ item_name: item, request_count: 1 }] };
    const chest = infinityOf(config);
    const part = new PartScenario(config);
    const stock = part.quantity(chest.entity_id.id, item);
    part.run();
    expect(chest.remove_unfiltered_items).toBe(false);
    expect(stock()).toBe(1);
    expect(chest.acceptsItem({ name: "iron-plate", quality: "normal" })).toBe(false);
});

it('supports zero-stock filters as accepting endpoints without turning them into supplies', async () => {
    const config = await disposalConfig();
    config.chests![0] = { type: 'infinity-chest', id: 1, item_filter: [{ item_name: item, request_count: 0 }] };
    expect(ConfigSchema.safeParse(config).success).toBe(true);
    const chest = infinityOf(config);
    expect(chest.getItemFilters()).toEqual([]);
    expect(chest.acceptsItem(item)).toBe(true);
    expect(chest.getItemQuantity(item)).toBe(0);
});


it('invalidates cached connection coverage when the removal switch changes', async () => {
    const config = await disposalConfig(), validate = createInserterCoverageValidator();
    expect(validate(config).filter(issue => issue.kind === 'missing_output_inserter')).toHaveLength(0);
    const disabled: Config = { ...config, chests: [{ type: 'infinity-chest', id: 1, item_filter: [], remove_unfiltered_items: false }] };
    expect(validate(disabled).filter(issue => issue.kind === 'missing_output_inserter')).toHaveLength(1);
    expect(validate(config).filter(issue => issue.kind === 'missing_output_inserter')).toHaveLength(0);
});

describe('an empty infinity chest that keeps what a belt pickup gives it', () => {
    const lane = (name: string) => ({ ingredient: name ? itemRef(name) : null, stack_size: 4, lane_end: { kind: 'dead_end' } });
    const fedBy = (lanes: string[], filters?: string[]) => ({
        setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, prototype: 'assembling-machine-3', crafting_speed: 1.25, productivity: 0 }],
        belts: [{ id: 1, type: 'turbo-transport-belt', lanes: lanes.map(lane) }],
        inserters: [
            { id: 1, source: { type: 'belt', id: 1, near_lane: 1, pickup_length: 1, pickup_layout: 'side-straight' }, sink: { type: 'chest', id: 1 },
                prototype: 'stack-inserter', quality: 'legendary', stack_size: 16, ...(filters ? { filters: filters.map(name => itemRef(name)) } : {}) },
            { id: 2, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, prototype: 'stack-inserter', quality: 'legendary', stack_size: 16 },
            { id: 3, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 2 }, prototype: 'stack-inserter', quality: 'legendary', stack_size: 16 },
        ],
        chests: [{ type: 'infinity-chest', id: 1, item_filter: [], remove_unfiltered_items: false },
            { type: 'infinity-chest', id: 2, item_filter: [], remove_unfiltered_items: true }],
    });

    it('parses when a belt pickup that moves an item feeds it, and keeps it an infinity chest', () => {
        const parsed = ConfigSchema.safeParse(fedBy(['iron-plate', 'iron-plate']));
        expect(parsed.success ? null : parsed.error.issues[0].message).toBeNull();
        if (parsed.success) expect(parsed.data.chests![0]).toEqual({ type: 'infinity-chest', id: 1, item_filter: [], remove_unfiltered_items: false });
    });

    it('still asks for removal when only a machine output, or a belt arm with no filters that moves nothing, feeds it', () => {
        const machine_fed = fedBy(['iron-plate', 'iron-plate']);
        machine_fed.inserters = [machine_fed.inserters[1], { ...machine_fed.inserters[2], sink: { type: 'chest', id: 1 } }];
        for (const config of [machine_fed, fedBy(['', ''])]) {
            const parsed = ConfigSchema.safeParse(config);
            expect(parsed.success).toBe(false);
            if (!parsed.success) expect(parsed.error.issues[0].message).toBe('Chest 1: enable Remove unfiltered items to use an empty infinity chest as an output, or configure a filter.');
        }
    });

    it('leaves a belt arm whose filters name only an item its belt does not carry to the check, which names its filters', () => {
        const parsed = ConfigSchema.safeParse(fedBy(['iron-plate', 'iron-plate'], ['copper-plate']));
        expect(parsed.success ? null : parsed.error.issues[0].message).toBeNull();
        if (parsed.success) expect(() => validateConfig(parsed.data)).toThrow('Inserter 1 takes from Belt 1 and drops into Chest 1, which gets no '
            + 'item: the filters of Inserter 1 name copper plate, and Belt 1 carries iron plate. A belt pickup into a chest moves one item, so this '
            + 'build cannot be clocked. Set the filters of Inserter 1 to iron plate only.');
    });
});
