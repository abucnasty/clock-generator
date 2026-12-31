import { describe, expect, it } from 'vitest';
import * as engine from 'clock-generator/browser';
import type { FactorioData, LayoutBuild } from 'clock-generator/browser';
import { itemRef, placeEntities, type LayoutEdit, type NewEntity } from 'clock-generator/light';
import dataJson from 'clock-generator/resources/data-filtered.json?raw';
import { cableLayout } from '@/test/layoutBuild';
import { emptyLayoutForm } from '@/utils/configForm/layoutForm';
import {
    beaconPrototypesOf,
    editModuleSlot,
    entityModulesOf,
    fillModuleSlots,
    knownModulesOf,
    removeEntityItemRequest,
} from './modules';

const { edit_data, inputs } = cableLayout(engine);

function makeBuild(entities: NewEntity[], ...edits: LayoutEdit[]): LayoutBuild {
    const start = emptyLayoutForm(inputs.research)._layout!.build;
    const placed = placeEntities(entities)(start, edit_data);
    if (placed.kind === 'refused') throw new Error(placed.reason);
    return edits.reduce((open, edit) => {
        const outcome = edit(open, edit_data);
        if (outcome.kind === 'refused') throw new Error(outcome.reason);
        return outcome.build;
    }, placed.build);
}

function applyEdit(build: LayoutBuild, edit: LayoutEdit): LayoutBuild {
    const outcome = edit(build, edit_data);
    if (outcome.kind === 'refused') throw new Error(outcome.reason);
    return outcome.build;
}

describe('model/modules', () => {
    it('reads slots, flags explicit count: 1 as requested, and edits slots individually or together', () => {
        const base = makeBuild([{ name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 } }]);
        const known = knownModulesOf(edit_data);
        const initial = entityModulesOf(base, 1, edit_data, known)!;
        expect(initial.slot_count).toBe(4);
        expect(initial.allowed_modules).toContain('productivity-module-3');
        expect(initial.slots.every(slot => slot.item === null && slot.raw === null)).toBe(true);

        const with_slot_1 = applyEdit(base, editModuleSlot(1, 1, itemRef('speed-module-3', 'legendary')));
        const after_slot_1 = entityModulesOf(with_slot_1, 1, edit_data, known)!;
        expect(after_slot_1.slots[0].item).toBeNull();
        expect(after_slot_1.slots[1].item).toEqual(itemRef('speed-module-3', 'legendary'));

        const filled = applyEdit(with_slot_1, fillModuleSlots(1, 4, itemRef('productivity-module-3', 'rare')));
        const after_fill = entityModulesOf(filled, 1, edit_data, known)!;
        expect(after_fill.slots.map(slot => slot.item)).toEqual([
            itemRef('productivity-module-3', 'rare'),
            itemRef('productivity-module-3', 'rare'),
            itemRef('productivity-module-3', 'rare'),
            itemRef('productivity-module-3', 'rare'),
        ]);
    });

    it('keeps unknown modules, unknown qualities, explicit count: 1, and out-of-range slots intact', () => {
        const base = makeBuild([{ name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 } }]);
        const with_raw: LayoutBuild = {
            ...base,
            entities: base.entities.map(entity => entity.entity_number === 1
                ? {
                    ...entity,
                    modules: [
                        { name: 'mod-speed-99', quality: 'mod-quality', count: 1 },
                        null,
                        { name: 'speed-module-2' },
                    ],
                }
                : entity),
        };
        const info = entityModulesOf(with_raw, 1, edit_data)!;
        expect(info.slots[0]).toMatchObject({
            item: null,
            unknown_module: true,
            unknown_quality: true,
            explicit_count: true,
            raw: { name: 'mod-speed-99', quality: 'mod-quality', count: 1 },
        });
        expect(info.extra_slots).toHaveLength(1);
        expect(info.extra_slots[0]).toMatchObject({ slot: 2, out_of_range: true });

        const updated = applyEdit(with_raw, editModuleSlot(1, 1, itemRef('speed-module-3')));
        const after = entityModulesOf(updated, 1, edit_data)!;
        expect(after.slots[0].raw).toEqual({ name: 'mod-speed-99', quality: 'mod-quality', count: 1 });
        expect(after.slots[1].item).toEqual(itemRef('speed-module-3'));
        expect(after.extra_slots).toHaveLength(1);

        const cleared_extra = applyEdit(updated, editModuleSlot(1, 2, null));
        expect(entityModulesOf(cleared_extra, 1, edit_data)!.extra_slots).toHaveLength(0);
    });

    it('partitions every entry into exactly one place (real slot or unusual line) and removes only the clicked place', () => {
        const base = makeBuild([{ name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 } }]);
        const with_reqs: LayoutBuild = {
            ...base,
            entities: base.entities.map(entity => entity.entity_number === 1
                ? {
                    ...entity,
                    modules: [{ name: 'speed-module-3' }],
                    item_requests: [
                        // fuel in wrong inventory (NOT a module request)
                        { item: { name: 'coal' }, inventory: 1, slot: 0, count: 5 },
                        // module in wrong inventory -> own unusual line (index 1)
                        { item: { name: 'speed-module-2' }, inventory: 1, slot: 0, count: 1 },
                        // duplicate real slot 0 with count > 1 -> belongs to real slot 0 (NOT duplicated in unusual_requests)
                        { item: { name: 'productivity-module-3' }, inventory: 4, slot: 0, count: 2 },
                        // no slot named -> own unusual line (index 3)
                        { item: { name: 'efficiency-module' } },
                    ],
                }
                : entity),
        };
        const info = entityModulesOf(with_reqs, 1, edit_data)!;
        expect(info.has_unusual).toBe(true);
        expect(info.slots[0].has_multiple).toBe(true);
        expect(info.slots[0].slot_reasons).toEqual(expect.arrayContaining(['duplicate-slot', 'count-above-one']));
        expect(info.unusual_requests).toHaveLength(2);
        expect(info.unusual_requests[0]).toMatchObject({ index: 1, name: 'speed-module-2', reasons: ['wrong-inventory'] });
        expect(info.unusual_requests[1]).toMatchObject({ index: 3, name: 'efficiency-module', reasons: ['no-slot'] });

        const after_remove = applyEdit(with_reqs, removeEntityItemRequest(1, 3));
        const after_info = entityModulesOf(after_remove, 1, edit_data)!;
        expect(after_info.unusual_requests.map(r => r.name)).toEqual(['speed-module-2']);
        expect(after_info.slots[0].raw).toEqual({ name: 'speed-module-3', quality: 'normal' });
    });

    it('keeps two item_requests targeting the same empty real slot together on that real slot', () => {
        const base = makeBuild([{ name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 } }]);
        const with_tie: LayoutBuild = {
            ...base,
            entities: base.entities.map(entity => entity.entity_number === 1
                ? {
                    ...entity,
                    item_requests: [
                        { item: { name: 'speed-module' }, inventory: 4, slot: 1, count: 1 },
                        { item: { name: 'speed-module', quality: 'rare' }, inventory: 4, slot: 1, count: 1 },
                    ],
                }
                : entity),
        };
        const info = entityModulesOf(with_tie, 1, edit_data)!;
        expect(info.has_unusual).toBe(true);
        expect(info.unusual_requests).toEqual([]);
        expect(info.slots[1].has_multiple).toBe(true);
        expect(info.slots[1].entries).toHaveLength(2);
    });

    it('flags wrong-inventory silo requests, full-slot duplicates on the slot, slotless silo requests, and raw blueprint_rest.items', () => {
        const silo = makeBuild([{ name: 'rocket-silo', position: { x: 4.5, y: 4.5 } }]);
        const silo_wrong_inv: LayoutBuild = {
            ...silo,
            entities: silo.entities.map(entity => entity.entity_number === 1
                ? { ...entity, item_requests: [{ item: { name: 'productivity-module-3' }, inventory: 1, slot: 0, count: 1 }] }
                : entity),
        };
        const wrong_inv_info = entityModulesOf(silo_wrong_inv, 1, edit_data)!;
        expect(wrong_inv_info.has_unusual).toBe(true);
        expect(wrong_inv_info.unusual_requests[0]).toMatchObject({ reasons: ['wrong-inventory'] });

        const asm = makeBuild([{ name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 } }]);
        const full_asm: LayoutBuild = {
            ...asm,
            entities: asm.entities.map(entity => entity.entity_number === 1
                ? {
                    ...entity,
                    modules: [{ name: 'productivity-module' }, { name: 'productivity-module' }],
                    item_requests: [{ item: { name: 'speed-module-3' }, inventory: 4, slot: 1, count: 1 }],
                }
                : entity),
        };
        const asm_info = entityModulesOf(full_asm, 1, edit_data)!;
        expect(asm_info.has_unusual).toBe(true);
        expect(asm_info.slots[1].has_multiple).toBe(true);
        expect(asm_info.unusual_requests).toEqual([]);

        const slotless_silo: LayoutBuild = {
            ...silo,
            entities: silo.entities.map(entity => entity.entity_number === 1
                ? { ...entity, item_requests: [{ item: { name: 'productivity-module-3' } }] }
                : entity),
        };
        const silo_info = entityModulesOf(slotless_silo, 1, edit_data)!;
        expect(silo_info.has_unusual).toBe(true);
        expect(silo_info.unusual_requests[0]).toMatchObject({ reasons: ['no-slot'] });

        const raw_items_build: LayoutBuild = {
            ...asm,
            entities: asm.entities.map(entity => entity.entity_number === 1
                ? { ...entity, blueprint_rest: { items: [{ id: { name: 'coal' }, items: { in_inventory: [{ inventory: 1, stack: 0.5 }] } }] } }
                : entity),
        };
        expect(entityModulesOf(raw_items_build, 1, edit_data)!.has_raw_blueprint_items).toBe(true);
    });

    it('matches the reader own_modules for every regular module configuration', () => {
        const factorio_data = JSON.parse(dataJson) as FactorioData;
        const regular = makeBuild([{
            name: 'assembling-machine-3',
            position: { x: 1.5, y: 1.5 },
            recipe: 'iron-gear-wheel',
        }]);
        const with_modules = applyEdit(
            applyEdit(regular, editModuleSlot(1, 0, itemRef('productivity-module-3'))),
            editModuleSlot(1, 2, itemRef('speed-module-3', 'rare')),
        );
        const info = entityModulesOf(with_modules, 1, edit_data)!;
        expect(info.has_unusual).toBe(false);
        expect(info.unusual_requests).toEqual([]);
        expect(info.extra_slots).toEqual([]);

        const read = engine.readLayoutBuild(with_modules, factorio_data);
        if (read.kind !== 'read') throw new Error(`read failed: ${JSON.stringify(read)}`);
        const speed_row = read.build.speeds.find(row => row.list === 'machines');
        expect(speed_row?.own_modules?.map(m => [m.item.name, m.item.quality, m.count])).toEqual([
            ['productivity-module-3', 'normal', 1],
            ['speed-module-3', 'rare', 1],
        ]);
    });

    it('keeps extra stored module and out-of-range request as separate places', () => {
        const base = makeBuild([{ name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 } }]);
        const extra_both: LayoutBuild = {
            ...base,
            entities: base.entities.map(entity => entity.entity_number === 1
                ? {
                    ...entity,
                    modules: [null, null, { name: 'speed-module-3' }],
                    item_requests: [{ item: { name: 'productivity-module-3' }, inventory: 4, slot: 2, count: 1 }],
                }
                : entity),
        };
        const info = entityModulesOf(extra_both, 1, edit_data)!;
        expect(info.extra_slots).toHaveLength(1);
        expect(info.unusual_requests).toHaveLength(1);

        const after_extra_clear = applyEdit(extra_both, editModuleSlot(1, 2, null));
        const after_info = entityModulesOf(after_extra_clear, 1, edit_data)!;
        expect(after_info.extra_slots).toHaveLength(0);
        expect(after_info.unusual_requests.map(r => r.name)).toEqual(['productivity-module-3']);
    });

    it('flags a slot with two entries or count above 1 and clears all of them in one editModuleSlot call', () => {
        const base = makeBuild([{ name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 } }]);
        const colliding: LayoutBuild = {
            ...base,
            entities: base.entities.map(entity => entity.entity_number === 1
                ? {
                    ...entity,
                    modules: [{ name: 'speed-module-3' }],
                    item_requests: [{ item: { name: 'productivity-module-3' }, inventory: 4, slot: 0, count: 1 }],
                }
                : entity),
        };
        const before = entityModulesOf(colliding, 1, edit_data)!;
        expect(before.has_unusual).toBe(true);
        expect(before.slots[0].has_multiple).toBe(true);
        expect(before.slots[0].entries).toEqual([
            { name: 'speed-module-3', quality: 'normal', count: 1 },
            { name: 'productivity-module-3', quality: 'normal', count: 1 },
        ]);

        const after_clear = applyEdit(colliding, editModuleSlot(1, 0, null));
        const info = entityModulesOf(after_clear, 1, edit_data)!;
        expect(info.has_unusual).toBe(false);
        expect(info.unusual_requests).toEqual([]);
        expect(info.slots[0]).toMatchObject({
            slot: 0,
            item: null,
            raw: null,
            has_multiple: false,
            entries: [],
            slot_reasons: [],
        });

        // A single count: 2 request also sets has_multiple on its slot
        const count_two: LayoutBuild = {
            ...base,
            entities: base.entities.map(entity => entity.entity_number === 1
                ? { ...entity, item_requests: [{ item: { name: 'speed-module-3' }, inventory: 4, slot: 0, count: 2 }] }
                : entity),
        };
        expect(entityModulesOf(count_two, 1, edit_data)!.slots[0].has_multiple).toBe(true);
        expect(entityModulesOf(count_two, 1, edit_data)!.slots[0].entries).toEqual([
            { name: 'speed-module-3', quality: 'normal', count: 2 },
        ]);
    });

    it('lists beacon prototypes from edit_data', () => {
        expect(beaconPrototypesOf(edit_data)).toEqual(['beacon']);
    });
});
