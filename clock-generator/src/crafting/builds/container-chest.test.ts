import { itemLabel, itemRef } from "../../data/item-ref";
import { PartScenario } from "../../../tests/core/part-scenario";
import { CraftingStatus, InserterPhase } from "../../../tests/state/phase-codes";
import { expect, it } from 'vitest';
import { withoutOutsideSupply } from '../../config/outside-supply';
import { loadConfigFromFile } from '../../config/loader';
import { config_paths } from '../../config/config-paths';
import { ConfigSchema } from '../../config/schema';

const item = itemRef('automation-science-pack');

it('fills a cargo wagon at the end of the line to its last free slot, then holds its output inserter at target full', async () => {
    const sample = withoutOutsideSupply(await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240));
    // 39 of its 40 slots hold wood: one slot, a stack of 200 packs, is left
    const contents = Array.from({ length: 39 }, (_, index) => ({ slot: index + 2, item: { name: "wood", quality: "normal" }, count: 100 }));
    const config = ConfigSchema.parse({ ...sample,
        chests: [{ id: 1, type: 'cargo-wagon', contents }],
        inserters: sample.inserters.map(inserter => inserter.source.type === 'machine' ? { ...inserter, sink: { type: 'chest', id: 1 } } : inserter),
    });
    const probe = new PartScenario(config);
    const out = config.inserters.findIndex(i => i.sink.type === 'chest' && i.sink.id === 1);
    const id = `inserter:${config.inserters[out].id ?? out + 1}`;
    const slots = probe.slots('chest:1');
    probe.advance(40_000);
    const stock = probe.quantity('chest:1', item), room = probe.room('chest:1', item);
    const filled = probe.hand(id), made = probe.machine('machine:1');
    probe.advance(2_000);
    const end = probe.machine('machine:1'), held = probe.hand(id);
    probe.run();
    expect(slots()).toHaveLength(40);
    expect(stock()).toBe(200);
    expect(room().full).toBe(true);
    expect(filled().dropped).toBe(200);
    expect(end().total_crafted).toBe(made().total_crafted);
    expect(end().status).toBe(CraftingStatus.FULL_OUTPUT);
    expect(held().item === null || held().phase === InserterPhase.TARGET_FULL).toBe(true);
});

it('gives a mixed car the item of its last slot first, across stacks, and waits for a full hand', () => {
    // as the game did: iron 40 in slot 1, copper 100 in 2, gears 30 in 5, iron 100 in 9; an unfiltered inserter into a
    // disposal chest took iron (16 from slot 9 at a time, then 4 of it and 12 from slot 1), then the gears of slot 5
    const config = ConfigSchema.parse({
        setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
        inserters: [
            { id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'chest', id: 2 } },
            { id: 2, source: { type: 'chest', id: 3 }, sink: { type: 'machine', id: 1 } },
            { id: 3, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 2 } },
        ],
        belts: [],
        chests: [
            { id: 1, type: 'car', contents: [
                { slot: 1, item: { name: "iron-plate", quality: "normal" }, count: 40 }, { slot: 2, item: { name: "copper-plate", quality: "normal" }, count: 100 },
                { slot: 5, item: { name: "iron-gear-wheel", quality: "normal" }, count: 30 }, { slot: 9, item: { name: "iron-plate", quality: "normal" }, count: 100 }] },
            { id: 2, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true },
            { id: 3, type: 'infinity-chest', item_filter: [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 100 }] },
        ],
    });
    const probe = new PartScenario(config, {machines: false});
    const reads = Array.from({length: 400}, () => { probe.advance(1); return probe.hand('inserter:1'); });
    const slots = probe.slots('chest:1');
    const gears = probe.quantity('chest:1', itemRef('iron-gear-wheel'));
    const copper = probe.quantity('chest:1', itemRef('copper-plate'));
    probe.run();
    const hands: string[] = [];
    let last = '';
    for (const read of reads) {
        const {item, quantity} = read();
        const held = item === null ? '' : `${itemLabel(item)}:${quantity}`;
        if (held !== last && held !== '') hands.push(held);
        last = held;
    }
    // seven hands of iron, the last 4 from slot 9 and 12 from slot 1; then slot 5 is the last that holds anything
    expect(hands).toEqual([...new Array(7).fill('iron-plate:16'), 'iron-gear-wheel:16', 'iron-gear-wheel:14']);
    expect(slots()[8][0]).toBeNull();
    expect(slots()[0]).toEqual([itemRef('iron-plate'), 28]);
    // the hand of 14 gears waits for more gears, with iron and copper beside them
    expect(reads[399]()).toMatchObject({ item: { name: "iron-gear-wheel", quality: "normal" }, quantity: 14 });
    expect(gears()).toBe(0);
    expect(copper()).toBe(100);
});
