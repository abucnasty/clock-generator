import { describe, expect, it } from 'vitest';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { itemRef, placeEntities, type LayoutEdit, type NewEntity } from 'clock-generator/light';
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

    it('classifies unusual item_requests accurately and removes only the chosen request', () => {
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
                        // module in wrong inventory
                        { item: { name: 'speed-module-2' }, inventory: 1, slot: 0, count: 1 },
                        // duplicate slot with count > 1
                        { item: { name: 'productivity-module-3' }, inventory: 4, slot: 0, count: 2 },
                        // no slot named
                        { item: { name: 'efficiency-module' } },
                    ],
                }
                : entity),
        };
        const info = entityModulesOf(with_reqs, 1, edit_data)!;
        expect(info.unusual_requests).toHaveLength(3);
        expect(info.unusual_requests[0]).toMatchObject({ name: 'speed-module-2', counted: false, counted_count: 0, reasons: ['wrong-inventory'] });
        expect(info.unusual_requests[1]).toMatchObject({ name: 'productivity-module-3', counted: true, counted_count: 2, reasons: ['duplicate-slot', 'count-above-one'] });
        expect(info.unusual_requests[2]).toMatchObject({ name: 'efficiency-module', counted: false, counted_count: 0, reasons: ['no-slot'] });
        expect(info.slots[0].requests).toHaveLength(1);

        const after_remove = applyEdit(with_reqs, removeEntityItemRequest(1, 2));
        const after_info = entityModulesOf(after_remove, 1, edit_data)!;
        expect(after_info.unusual_requests.map(r => r.name)).toEqual(['speed-module-2', 'efficiency-module']);
        expect(after_info.slots[0].raw).toEqual({ name: 'speed-module-3', quality: 'normal' });
    });

    it('counts module requests from any inventory on a rocket silo (matching speeds.ts)', () => {
        const base = makeBuild([{ name: 'rocket-silo', position: { x: 4.5, y: 4.5 } }]);
        const with_req: LayoutBuild = {
            ...base,
            entities: base.entities.map(entity => entity.entity_number === 1
                ? {
                    ...entity,
                    item_requests: [{ item: { name: 'productivity-module-3' }, inventory: 1, slot: 0, count: 1 }],
                }
                : entity),
        };
        const info = entityModulesOf(with_req, 1, edit_data)!;
        expect(info.unusual_requests[0]).toMatchObject({ counted: true, reasons: ['wrong-inventory'] });
    });

    it('marks discarded duplicate requests as not counted when slots are full and ignores slotless silo requests', () => {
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
        expect(asm_info.unusual_requests[0]).toMatchObject({ counted: false, counted_count: 0, reasons: ['duplicate-slot', 'slots-full'] });

        const silo = makeBuild([{ name: 'rocket-silo', position: { x: 4.5, y: 4.5 } }]);
        const slotless_silo: LayoutBuild = {
            ...silo,
            entities: silo.entities.map(entity => entity.entity_number === 1
                ? {
                    ...entity,
                    item_requests: [{ item: { name: 'productivity-module-3' } }],
                }
                : entity),
        };
        const silo_info = entityModulesOf(slotless_silo, 1, edit_data)!;
        expect(silo_info.unusual_requests[0]).toMatchObject({ counted: false, counted_count: 0, reasons: ['no-slot'] });

        const raw_items_build: LayoutBuild = {
            ...asm,
            entities: asm.entities.map(entity => entity.entity_number === 1
                ? { ...entity, blueprint_rest: { items: [{ id: { name: 'coal' }, items: { in_inventory: [{ inventory: 1, stack: 0.5 }] } }] } }
                : entity),
        };
        expect(entityModulesOf(raw_items_build, 1, edit_data)!.has_raw_blueprint_items).toBe(true);
    });

    it('lists beacon prototypes from edit_data', () => {
        expect(beaconPrototypesOf(edit_data)).toEqual(['beacon']);
    });
});
