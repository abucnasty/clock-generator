import { describe, expect, it } from 'vitest';
import type { SerializableTransferPlan } from 'clock-generator/browser';
import { ChestType } from 'clock-generator/light';
import { belt, bufferChest, build, inserter, machine } from '../../test/fixtures';
import { formDataToConfig } from './configMapping';
import * as edits from './edits';
import { effectiveInserterStackSize } from '../inserterMetadata';
import {
    createDefaultConfig, type ConfigFormData, type DrillFormData, type EntityKind, type EnableControlOverride, type InfinityChestFormData, type InserterFormData,
} from './formData';
import { filtersLabel, removeFilterSlot, setFilterSlot, usesAutomaticFilters, usesBlacklist } from '../inserterFilters';

type End = InserterFormData['source'];
type Edit = (config: ConfigFormData) => ConfigFormData;
/** The rows of one kind in a form */
type Rows = (config: ConfigFormData) => { id: number; _uuid: string }[];

const ids = (items: { id: number }[]) => items.map((item) => item.id);

it('keeps a drill attached to its configured belt as belts move or are removed', () => {
    const target = { type: 'belt', id: 2, drop: { kind: 'side-straight', lane: 2, tile: 2, front_end_position: 6 } } as const;
    const before = edits.updateDrill(form(), 0, { target });
    expect(edits.reorderBelts(before, 1, 0).drills!.configs[0].target).toEqual({ ...target, id: 1 });
    expect(edits.removeBelt(before, 0).drills!.configs[0].target).toEqual({ ...target, id: 1 });
    expect(edits.removeBelt(before, 1).drills!.configs[0].target).toEqual({ ...target, id: 0 });
});

/** An inserter of the stack size an added one has */
const linked = (id: number, source: End, sink: InserterFormData['sink']) => inserter(id, { source, sink, stack_size: 16 });

/** Three machines, two belts, two chests, two drills and inserters between them, with the inserter fields given by index */
function form(changed: Record<number, Partial<InserterFormData>> = {}): ConfigFormData {
    let config = createDefaultConfig();
    config = edits.addMachine(edits.addMachine(config));
    config = edits.addBelt(edits.addBelt(config));
    config = edits.addChest(edits.addChest(config), ChestType.INFINITY_CHEST);
    config = edits.addDrill(edits.addDrill(config));
    config = edits.updateDrill(config, 1, { target: { type: 'machine', id: 3 } });
    return {
        ...config,
        inserters: [
            linked(1, { type: 'belt', id: 2, near_lane: 1 }, { type: 'machine', id: 3 }),
            linked(2, { type: 'machine', id: 3 }, { type: 'chest', id: 2 }),
            linked(3, { type: 'machine', id: 1 }, { type: 'belt', id: 1 }),
        ].map((ins, i) => ({ ...ins, ...changed[i] })),
    };
}

/** A transfer plan in which each inserter (by id) moves the given items */
const plan = (transfers: Record<number, string[]>) => ({
    computed_lcm: 1,
    entities: Object.entries(transfers).map(([id, items]) => ({
        entity_id: `inserter:${id}`,
        entity_type: 'inserter',
        entity_number: Number(id),
        item_transfers: items.map((item_name) => ({ item_name })),
    })),
}) as unknown as SerializableTransferPlan;

describe('nextId', () => {
    it('allocates the next ID after the highest existing one', () => {
        const cases: { why: string; config: ConfigFormData; kind: EntityKind; id: number }[] = [
            { why: 'no belts', config: createDefaultConfig(), kind: 'belts', id: 1 },
            { why: 'the one machine a new build has', config: createDefaultConfig(), kind: 'machines', id: 2 },
            { why: 'two drills', config: form(), kind: 'drills', id: 3 },
            { why: 'no drills entry at all', config: createDefaultConfig(), kind: 'drills', id: 1 },
        ];
        for (const { config, kind, id } of cases) {
            expect(edits.nextId(config, kind)).toBe(id);
        }
    });
});

describe('ids', () => {
    it('allocates IDs consistently after removals and explicit inserts', () => {
        const config = edits.addInserter(edits.removeInserter(form(), 1));
        expect(ids(config.inserters)).toEqual([1, 2, 3]);
        expect(config.inserters.at(-1)!._uuid).not.toBe('inserter-2');

        expect(ids(edits.addBelt(build({ belts: [belt(9)] })).belts)).toEqual([9, 10]);
    });
});

describe('target output', () => {
    it('sets one field, and leaves an optional one, the gap between copies, out when it is cleared', () => {
        const set = edits.updateSetpoint(edits.updateSetpoint(createDefaultConfig(), 'item', 'iron-gear-wheel'), 'copy_offset', { x: -12, y: 0 });
        expect(set.setpoint).toEqual({ item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1, copy_offset: { x: -12, y: 0 } });
        const cleared = edits.updateSetpoint(set, 'copy_offset', undefined);
        expect(cleared.setpoint).toEqual({ item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 });
        expect('copy_offset' in cleared.setpoint).toBe(false);
    });
});

describe('rows of each kind', () => {
    it('appends each entity with its own ID, UUID and defaults', () => {
        const cases: { what: string; before: ConfigFormData; add: Edit; rows: Rows; added: object }[] = [
            { what: 'a machine of Normal quality', before: form(), add: edits.addMachine, rows: (c) => c.machines,
                added: { id: 4, recipe: '', productivity: 0, crafting_speed: 1, quality: 'normal' } },
            { what: 'an inserter from machine 1 to belt 1', before: form(), add: edits.addInserter, rows: (c) => c.inserters,
                added: { id: 4, source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 1 } } },
            { what: 'a turbo belt with one empty lane', before: form(), add: edits.addBelt, rows: (c) => c.belts,
                added: { id: 3, type: 'turbo-transport-belt', lanes: [{ ingredient: null, stack_size: 4 }, { ingredient: null, stack_size: 4 }] } },
            { what: 'a buffer chest by default', before: form(), add: edits.addChest, rows: (c) => c.chests,
                added: { id: 3, type: ChestType.BUFFER_CHEST, storage_size: 1, item_filter: null } },
            { what: 'an infinity chest when asked', before: form(), add: (c) => edits.addChest(c, ChestType.INFINITY_CHEST), rows: (c) => c.chests,
                added: { id: 3, type: ChestType.INFINITY_CHEST, item_filter: [{ item_name: null, request_count: 1 }] } },
            { what: 'the first drill, enabling drills', before: createDefaultConfig(), add: edits.addDrill, rows: (c) => c.drills?.configs ?? [],
                added: { id: 1, type: 'electric-mining-drill', mined_item_name: null, speed_bonus: 0, productivity: 0, target: { type: 'machine', id: 1 } } },
        ];
        for (const { before, add, rows, added } of cases) {
            const after = rows(add(before));
            expect(after.slice(0, -1)).toEqual(rows(before));
            expect(after.at(-1)).toEqual({ ...added, _uuid: expect.any(String) });
            expect(rows(before).map((row) => row._uuid)).not.toContain(after.at(-1)!._uuid);
        }
    });

    it('uses automatic inserter hands and normal quality for new rows', () => {
        const added = edits.addInserter(form()).inserters.at(-1)!;
        expect(Object.keys(added)).not.toContain('stack_size');
        expect(effectiveInserterStackSize(added)).toBe(16);
        const fast = edits.updateInserter(edits.addInserter(form()), 3, { prototype: 'fast-inserter' }).inserters.at(-1)!;
        expect([fast.stack_size, effectiveInserterStackSize(fast)]).toEqual([undefined, 4]);

        expect(createDefaultConfig().machines.map((m) => m.quality)).toEqual(['normal']);
    });

    it('keeps drills on with none left', () => {
        // the stored build keeps an empty drills entry, which the generator reads as no drills
        expect(edits.removeDrill(edits.addDrill(createDefaultConfig()), 0).drills).toEqual({ configs: [] });
    });

    it('merges row updates without changing other fields or rows', () => {
        const cases: { kind: string; edit: Edit; rows: Rows; expected: object[] }[] = [
            { kind: 'machine', edit: (c) => edits.updateMachine(c, 1, 'recipe', 'copper-cable'), rows: (c) => c.machines,
                expected: [{ recipe: '' }, { recipe: 'copper-cable' }, { recipe: '' }] },
            { kind: 'inserter', edit: (c) => edits.updateInserter(c, 2, { stack_size: 4, filters: [{ name: "iron-plate", quality: "normal" }] }), rows: (c) => c.inserters,
                expected: [{ stack_size: 16 }, { stack_size: 16 }, { id: 3, stack_size: 4, filters: [{ name: "iron-plate", quality: "normal" }], source: { type: 'machine', id: 1 } }] },
            { kind: 'belt', edit: (c) => edits.updateBelt(c, 0, { type: 'transport-belt' }), rows: (c) => c.belts,
                expected: [{ type: 'transport-belt' }, { type: 'turbo-transport-belt' }] },
            { kind: 'chest', edit: (c) => edits.updateChest(c, 0, { item_filter: 'iron-plate' }), rows: (c) => c.chests,
                expected: [{ item_filter: { name: "iron-plate", quality: "normal" }, storage_size: 1 }, { item_filter: [{ item_name: null, request_count: 1 }] }] },
            { kind: 'drill', edit: (c) => edits.updateDrill(c, 1, { productivity: 490 }), rows: (c) => c.drills!.configs,
                expected: [{ productivity: 0 }, { productivity: 490 }] },
        ];
        for (const { edit, rows, expected } of cases) {
            expect(rows(edit(form()))).toMatchObject(expected);
        }
    });

    it('ignores removal of an absent or still referenced entity', () => {
        const cases: { why: string; before: ConfigFormData; edit: Edit }[] = [
            { why: 'no machine past the last', before: form(), edit: (c) => edits.removeMachine(c, 3) },
            { why: 'no machine at index -1', before: form(), edit: (c) => edits.removeMachine(c, -1) },
            { why: 'no drills at all', before: createDefaultConfig(), edit: (c) => edits.removeDrill(c, 0) },
        ];
        for (const { before, edit } of cases) {
            expect(edit(before)).toBe(before);
        }
    });
});

describe('inserters', () => {
    describe('marked as side-loading onto another belt', () => {
        const marked = (): InserterFormData['sink'] => ({ type: 'belt', id: 1, drop_capture: { status: 'side-loaded', tiles: 3 } });
        const updated = (update: Partial<InserterFormData>) => edits.updateInserter(form({ 2: { sink: marked() } }), 2, update).inserters[2].sink;

        it('keeps the side-loading mark only while the receiver permits it', () => {
            const relevantEdits = [{ stack_size: 4 }, { sink: marked() }];
            for (const update of relevantEdits) {
                expect(updated(update)).toEqual(marked());
            }

            const otherSinks: InserterFormData['sink'][] = [
                { type: 'belt', id: 2 },
                { type: 'machine', id: 2 },
                { type: 'chest', id: 1 },
            ];
            for (const sink of otherSinks) {
                expect(updated({ sink })).toEqual(sink);
            }
        });
    });

    it('keeps the uuid, rule and forced flag on an inserter it renumbers', () => {
        const rule: EnableControlOverride = { mode: 'CLOCKED', ranges: [{ start: 0, end: 10 }], window_cycle_ticks: 60 };
        const config = edits.removeInserter(form({ 2: { overrides: { enable_control: rule }, _forced_always: true } }), 0);
        expect(ids(config.inserters)).toEqual([1, 2]);
        expect(config.inserters.map((ins) => ins._uuid)).toEqual(['inserter-2', 'inserter-3']);
        expect(config.inserters[1]).toMatchObject({ id: 2, _forced_always: true, overrides: { enable_control: rule } });
        expect('_forced_always' in config.inserters[0]).toBe(false);
    });
});

describe('chests', () => {
    it('switches the type of a chest, keeping its id and uuid', () => {
        const before = form();
        const config = edits.switchChestType(before, 1, ChestType.BUFFER_CHEST);
        expect(config.chests[1]).toEqual({ type: ChestType.BUFFER_CHEST, id: 2, _uuid: before.chests[1]._uuid, storage_size: 1, item_filter: null,
            _chest_settings: { buffer_filter: '', infinity_filters: [{ item_name: null, request_count: 1 }] } });
        expect(config.chests[0]).toBe(before.chests[0]);
    });

    it('preserves filter slots and counts through type changes, including edits made as a buffer chest', () => {
        const filters = [{ item_name: { name: "iron-plate", quality: "normal" }, request_count: 64 }, { item_name: { name: "copper-plate", quality: "normal" }, request_count: 32 }];
        const before = edits.updateChest(form(), 1, { item_filter: filters });
        const buffer = edits.switchChestType(before, 1, ChestType.BUFFER_CHEST);
        expect(buffer.chests[1]).toMatchObject({ item_filter: 'iron-plate', _chest_settings: { infinity_filters: filters } });
        const edited = edits.updateChest(buffer, 1, { storage_size: 24, item_filter: { name: "steel-plate", quality: "normal" } });
        const infinity = edits.switchChestType(edited, 1, ChestType.INFINITY_CHEST);
        expect(infinity.chests[1]).toMatchObject({ item_filter: [
            { item_name: { name: "steel-plate", quality: "normal" }, request_count: 1 }, filters[1],
        ] });
        expect(edits.switchChestType(infinity, 1, ChestType.BUFFER_CHEST).chests[1])
            .toMatchObject({ storage_size: 24, item_filter: { name: "steel-plate", quality: "normal" } });
        expect(before.chests[1]).toMatchObject({ item_filter: filters });
    });

    it('switches a dialog draft with the same conversion as the saved form in both directions, keeping identity', () => {
        const buffer = bufferChest(7, { item_filter: { name: "coal", quality: "normal" }, storage_size: 3 });
        const infinity = edits.switchedChest(buffer, ChestType.INFINITY_CHEST);
        expect(edits.switchChestType(build({ chests: [buffer] }), 0, ChestType.INFINITY_CHEST).chests[0]).toEqual(infinity);
        expect(infinity).toMatchObject({ id: 7, _uuid: 'chest-7', type: ChestType.INFINITY_CHEST });
        expect(edits.switchedChest(infinity, ChestType.BUFFER_CHEST)).toEqual(edits.switchChestType(build({ chests: [infinity] }), 0, ChestType.BUFFER_CHEST).chests[0]);
    });
});

describe('renumbering', () => {
    it('follows ids that were out of order or had a hole, and unsets the ends at the removed machine', () => {
        const config = {
            ...form(),
            machines: [machine(5), machine(1), machine(2)],
            inserters: [
                linked(1, { type: 'machine', id: 5 }, { type: 'machine', id: 1 }),
                linked(2, { type: 'machine', id: 2 }, { type: 'belt', id: 1 }),
            ],
        };
        const removed = edits.removeMachine(config, 1);
        expect(ids(removed.machines)).toEqual([1, 2]);
        expect(removed.inserters.map((ins) => [ins.source.id, ins.sink.id])).toEqual([[1, 0], [2, 1]]);

        // a reorder that moves nothing maps them as before
        const reordered = edits.reorderMachines(config, 0, 0);
        expect(ids(reordered.machines)).toEqual([1, 2, 3]);
        expect(reordered.inserters.map((ins) => [ins.source.id, ins.sink.id])).toEqual([[1, 2], [3, 1]]);
    });

    it('resets an invalid machine source when machines are moved or removed', () => {
        const cases: { what: string; source: End }[] = [
            { what: 'an id no machine has', source: { type: 'machine', id: 9 } },
            { what: 'no machine yet (unset)', source: { type: 'machine', id: 0 } },
        ];
        for (const { source } of cases) {
            const config = { ...form(), inserters: [linked(1, source, { type: 'belt', id: 1 })] };
            expect(edits.removeMachine(config, 0).inserters[0].source).toEqual({ type: 'machine', id: 0 });
            expect(edits.reorderMachines(config, 0, 1).inserters[0].source).toEqual({ type: 'machine', id: 0 });
        }
    });

    /** Every id of each kind is 1 to n */
    function expectNumbered(config: ConfigFormData) {
        for (const list of [config.machines, config.belts, config.chests, config.inserters, config.drills?.configs ?? []].map(ids)) {
            expect(list).toEqual(list.map((_, i) => i + 1));
        }
    }

    /** Every reference, by the uuid of the entity holding it and its role, with the uuid of the entity it names (null if none) */
    function references(config: ConfigFormData): Map<string, { end: End | DrillFormData['target']; target: string | null }> {
        const pool = { machine: config.machines, belt: config.belts, chest: config.chests };
        const target = (end: Pick<End, 'type' | 'id'>) => pool[end.type].find((e) => e.id === end.id)?._uuid ?? null;
        const refs = new Map<string, { end: End | DrillFormData['target']; target: string | null }>();
        for (const ins of config.inserters) {
            refs.set(`${ins._uuid} source`, { end: ins.source, target: target(ins.source) });
            refs.set(`${ins._uuid} sink`, { end: ins.sink, target: target(ins.sink) });
        }
        for (const drill of config.drills?.configs ?? []) {
            refs.set(`${drill._uuid} target`, { end: drill.target, target: target(drill.target) });
        }
        return refs;
    }

    /**
     * Every reference is still held, by every entity but the removed one, and still names the entity it named before the edit,
     * with its lane and all else but its id as it was, unless it named the removed entity; then it is unset, `{ type, id: 0 }` with no lane
     */
    function expectFollowed(before: ConfigFormData, after: ConfigFormData, removed?: string) {
        const was = references(before);
        expect([...references(after).keys()].sort()).toEqual([...was.keys()].filter((key) => !key.startsWith(`${removed} `)).sort());
        for (const [key, now] of references(after)) {
            const old = was.get(key)!;
            if (old.target !== null && old.target === removed) {
                expect(now.end, key).toEqual({ type: old.end.type, id: 0 });
            } else {
                expect(now.target, key).toBe(old.target);
                expect(now.end, key).toEqual({ ...old.end, id: now.end.id });
            }
        }
    }

    const kinds = [
        { name: 'machines', remove: edits.removeMachine, reorder: edits.reorderMachines, list: (c: ConfigFormData) => c.machines },
        { name: 'inserters', remove: edits.removeInserter, reorder: edits.reorderInserters, list: (c: ConfigFormData) => c.inserters },
        { name: 'belts', remove: edits.removeBelt, reorder: edits.reorderBelts, list: (c: ConfigFormData) => c.belts },
        { name: 'chests', remove: edits.removeChest, reorder: edits.reorderChests, list: (c: ConfigFormData) => c.chests },
        { name: 'drills', remove: edits.removeDrill, reorder: edits.reorderDrills, list: (c: ConfigFormData) => c.drills!.configs },
    ];

    it('renumbers moved rows and keeps references to the same entities', () => {
        for (const { remove, reorder, list } of kinds) {
            const before = form();
            const rows = list(before);
            /** The rows in the order given, each numbered by its place and otherwise as it was */
            const numbered = <T extends { id: number }>(order: T[]) => order.map((row, k) => ({ ...row, id: k + 1 }));
            for (let i = 0; i < rows.length; i++) {
                const rest = rows.filter((_, k) => k !== i);
                const removed = remove(before, i);
                expectNumbered(removed);
                expect(list(removed)).toEqual(numbered(rest));
                expectFollowed(before, removed, rows[i]._uuid);
                for (let j = 0; j < rows.length; j++) {
                    const reordered = reorder(before, i, j);
                    expectNumbered(reordered);
                    // the row taken from i is put in at j, the rest keep their order around it
                    expect(list(reordered)).toEqual(numbered([...rest.slice(0, j), rows[i], ...rest.slice(j)]));
                    expectFollowed(before, reordered);
                }
            }
        }
    });
});

describe('overrides', () => {
    it('sets an override and drops the overrides once none is left', () => {
        const config = edits.updateOverrides(createDefaultConfig(), 'lcm', 120);
        expect(config.overrides).toEqual({ lcm: 120 });
        expect('overrides' in edits.updateOverrides(config, 'lcm', undefined)).toBe(false);
    });

    it('carries the start a build is judged from into the config the engine reads, and takes it out again', () => {
        const cold = edits.updateOverrides(build(), 'judged_start', 'cold');
        expect(formDataToConfig(cold).overrides).toEqual({ judged_start: 'cold' });
        const back = edits.updateOverrides(cold, 'judged_start', undefined);
        expect(formDataToConfig(back).overrides).toBeUndefined();
    });

    const ironPlan = plan({ 1: ['iron-plate'] });

    /** Forced to ALWAYS by Exclude from LCM, and flagged so */
    function expectForced(ins: InserterFormData, overrides: InserterFormData['overrides'] = { enable_control: { mode: 'ALWAYS' } }) {
        expect(ins.overrides).toEqual(overrides);
        expect(ins._forced_always).toBe(true);
    }

    /** Not flagged, with the overrides given or none at all */
    function expectUnforced(ins: InserterFormData, overrides?: InserterFormData['overrides']) {
        expect('_forced_always' in ins).toBe(false);
        if (overrides) expect(ins.overrides).toEqual(overrides);
        else expect('overrides' in ins).toBe(false);
    }

    it('sets and clears only the automatic Always rule for fully excluded items', () => {
        const cases: [string, Partial<InserterFormData>, InserterFormData['overrides']][] = [
            ['no rule', {}, undefined],
            ['an explicit AUTO rule', { overrides: { enable_control: { mode: 'AUTO' } } }, undefined],
            ['other overrides', { overrides: { animation: { pickup_duration_ticks: 12 } } }, { animation: { pickup_duration_ticks: 12 } }],
        ];
        for (const [, fields, kept] of cases) {
            const config = form({ 0: fields });
            const ignored = edits.updateIgnoredIngredients(config, [{ name: "iron-plate", quality: "normal" }], ironPlan);
            expect(ignored.overrides).toEqual({ ignored_lcm_ingredients: [{ name: "iron-plate", quality: "normal" }] });
            expectForced(ignored.inserters[0], { ...kept, enable_control: { mode: 'ALWAYS' } });
            expect(ignored.inserters[1]).toBe(config.inserters[1]);
            const reverted = edits.updateIgnoredIngredients(ignored, [], ironPlan);
            expect('overrides' in reverted).toBe(false);
            expectUnforced(reverted.inserters[0], kept);
        }
    });

    it('retains explicit Enable rules when items are excluded and restored', () => {
        const cases: EnableControlOverride[] = [
            { mode: 'CLOCKED', ranges: [{ start: 0, end: 10 }], window_cycle_ticks: 60 },
            { mode: 'CONDITIONAL', rule_set: { operator: 'AND', rules: [] } },
            { mode: 'ALWAYS' },
        ];
        for (const rule of cases) {
            const config = form({ 0: { overrides: { enable_control: rule } } });
            const ignored = edits.updateIgnoredIngredients(config, [{ name: "iron-plate", quality: "normal" }], ironPlan);
            expect(ignored.inserters[0]).toBe(config.inserters[0]);
            expect('_forced_always' in ignored.inserters[0]).toBe(false);
            expect(edits.updateIgnoredIngredients(ignored, [], ironPlan).inserters[0]).toBe(config.inserters[0]);
        }
    });

    it('forces an inserter with two items only once both are excluded, and reverts it when one is included', () => {
        const twoItems = plan({ 1: ['iron-plate', 'copper-plate'] });
        const config = form();
        const one = edits.updateIgnoredIngredients(config, [{ name: "iron-plate", quality: "normal" }], twoItems);
        expect(one.inserters[0]).toBe(config.inserters[0]);
        const both = edits.updateIgnoredIngredients(one, [{ name: "iron-plate", quality: "normal" }, { name: "copper-plate", quality: "normal" }], twoItems);
        expectForced(both.inserters[0]);
        expectUnforced(edits.updateIgnoredIngredients(both, [{ name: "copper-plate", quality: "normal" }], twoItems).inserters[0]);
    });

    it('leaves a forced inserter forced when run again with the same items', () => {
        const ignored = edits.updateIgnoredIngredients(form(), [{ name: "iron-plate", quality: "normal" }], ironPlan);
        const again = edits.updateIgnoredIngredients(ignored, [{ name: "iron-plate", quality: "normal" }], ironPlan);
        expect(again.inserters[0]).toBe(ignored.inserters[0]);
        expect(again.inserters[0]._forced_always).toBe(true);
    });

    it('drops the flag but keeps the rule of a flagged inserter whose rule is not ALWAYS', () => {
        const config = form({ 0: { overrides: { enable_control: { mode: 'CLOCKED', ranges: [{ start: 0, end: 10 }] } }, _forced_always: true } });
        expectUnforced(edits.updateIgnoredIngredients(config, [], ironPlan).inserters[0], { enable_control: { mode: 'CLOCKED', ranges: [{ start: 0, end: 10 }] } });
    });

    it('unflags an inserter whose rule is replaced, and keeps the flag through other edits', () => {
        const forced = edits.updateIgnoredIngredients(form(), [{ name: "iron-plate", quality: "normal" }], ironPlan);
        const replaced = edits.updateInserter(forced, 0, { overrides: { enable_control: { mode: 'ALWAYS' } } });
        expectUnforced(replaced.inserters[0], { enable_control: { mode: 'ALWAYS' } });
        expect(edits.updateInserter(forced, 0, { stack_size: 12 }).inserters[0]).toMatchObject({ _forced_always: true, stack_size: 12 });
    });

    it('keeps the flag on the inserter, not its id, through a reorder', () => {
        const forced = edits.updateIgnoredIngredients(form(), [{ name: "iron-plate", quality: "normal" }], ironPlan);
        const reordered = edits.reorderInserters(forced, 0, 2);
        expect(reordered.inserters.map((ins) => [ins._uuid, ins.id, ins._forced_always])).toEqual([
            ['inserter-2', 1, undefined],
            ['inserter-3', 2, undefined],
            ['inserter-1', 3, true],
        ]);
    });

    it('finds the inserters by their ids as they are now, after a remove', () => {
        const config = edits.addInserter(edits.removeInserter(edits.addInserter(form()), 0));
        expect(ids(config.inserters)).toEqual([1, 2, 3, 4]);
        const ignored = edits.updateIgnoredIngredients(config, [{ name: "iron-plate", quality: "normal" }], plan({ 3: ['iron-plate'] }));
        expect(ignored.inserters.map((ins) => ins._forced_always ?? false)).toEqual([false, false, true, false]);
        // the inserter now numbered 3 was inserter 4 before the remove
        expect(ignored.inserters[2]._uuid).toBe(config.inserters[2]._uuid);
    });
});

describe('duplicateEntity', () => {
    /** The form with an inserter that has every optional field but a stack size, which it leaves to its prototype */
    function full() {
        const config = form({ 0: { prototype: 'bulk-inserter', quality: 'epic', overrides: { enable_control: { mode: 'ALWAYS' } }, _forced_always: true, filters: [{ name: "iron-plate", quality: "normal" }] } });
        delete config.inserters[0].stack_size;
        return config;
    }

    it('appends a copy of each entity kind without changing references', () => {
        const cases: EntityKind[] = ['machines', 'inserters', 'belts', 'chests', 'drills'];
        for (const kind of cases) {
            const before = full();
            const original = structuredClone(before);
            const after = edits.duplicateEntity(before, kind, 0);
            const oldRows = kind === 'drills' ? before.drills!.configs : before[kind];
            const newRows = kind === 'drills' ? after.drills!.configs : after[kind];
            const copy = newRows.at(-1)!;
            expect(newRows).toHaveLength(oldRows.length + 1);
            expect(copy.id).toBe(edits.nextId(before, kind));
            expect(copy._uuid).not.toBe(oldRows[0]._uuid);
            // strict: no field is added to the copy, not even an undefined one (the inserter gets no stack size)
            expect({ ...copy, id: oldRows[0].id, _uuid: oldRows[0]._uuid }).toStrictEqual(oldRows[0]);
            expect(newRows.slice(0, -1)).toEqual(oldRows);
            expect(after.inserters.slice(0, before.inserters.length)).toEqual(before.inserters);
            expect(before).toEqual(original);
            expect(edits.duplicateEntity(before, kind, -1)).toBe(before);
            expect(edits.duplicateEntity(before, kind, oldRows.length)).toBe(before);
        }
    });

    it('leaves original nested data unchanged when editing its copy', () => {
        const cases: { what: string; kind: EntityKind; index: number; change: (after: ConfigFormData) => void }[] = [
            { what: 'the lane of a belt', kind: 'belts', index: 0, change: (c) => { c.belts.at(-1)!.lanes[0].ingredient = { name: "changed", quality: "normal" }; } },
            { what: 'the filters and source of an inserter', kind: 'inserters', index: 0, change: (c) => {
                c.inserters.at(-1)!.filters!.push({ name: "changed", quality: "normal" });
                c.inserters.at(-1)!.source.near_lane = 2;
            } },
            { what: 'the filters of an infinity chest', kind: 'chests', index: 1, change: (c) => {
                (c.chests.at(-1) as InfinityChestFormData).item_filter[0].item_name = { name: "changed", quality: "normal" };
            } },
        ];
        for (const { kind, index, change } of cases) {
            const before = full();
            const original = structuredClone(before);
            change(edits.duplicateEntity(before, kind, index));
            expect(before).toEqual(original);
        }
    });
});

describe('updateInserters', () => {
    it('changes only selected rows and preserves untouched metadata and rules', () => {
        const before = form({ 0: { overrides: { enable_control: { mode: 'ALWAYS' } }, _forced_always: true, prototype: 'fast-inserter', quality: 'legendary' } });
        const after = edits.updateInserters(before, [before.inserters[0]._uuid, before.inserters[2]._uuid], { stack_size: 12 });
        expect(after.inserters.map(row => row.stack_size)).toEqual([12, 16, 12]);
        expect(after.inserters[1]).toBe(before.inserters[1]);
        expect(after.inserters[0].source).toBe(before.inserters[0].source);
        expect(after.inserters[0]).toMatchObject({ prototype: 'fast-inserter', quality: 'legendary', _forced_always: true });
        expect(after.inserters[0].overrides).toBe(before.inserters[0].overrides);
        expect(edits.updateInserters(before, [], { stack_size: 3 })).toBe(before);
    });
    it('merges rules with each row’s own other overrides and removes the forced flag', () => {
        const before = form({ 0: { overrides: { animation: { pickup_duration_ticks: 4 }, enable_control: { mode: 'ALWAYS' } }, _forced_always: true },
            2: { overrides: { animation: { pickup_duration_ticks: 8 } } } });
        const after = edits.updateInserters(before, before.inserters.map(row => row._uuid), { overrides: { enable_control: { mode: 'CLOCKED', ranges: [{ start: 0, end: 10 }] } } });
        expect(after.inserters[0].overrides).toEqual({ animation: { pickup_duration_ticks: 4 }, enable_control: { mode: 'CLOCKED', ranges: [{ start: 0, end: 10 }] } });
        expect(after.inserters[2].overrides).toEqual({ animation: { pickup_duration_ticks: 8 }, enable_control: { mode: 'CLOCKED', ranges: [{ start: 0, end: 10 }] } });
        expect(after.inserters[0]).not.toHaveProperty('_forced_always');
        expect(before.inserters[0]._forced_always).toBe(true);
    });
    it('applies Auto to mixed rules and clears only selected forced flags', () => {
        const before = form({ 0: { overrides: { animation: { pickup_duration_ticks: 4 }, enable_control: { mode: 'ALWAYS' } }, _forced_always: true },
            1: { overrides: { enable_control: { mode: 'CLOCKED', ranges: [{ start: 0, end: 10 }] } } }, 2: { overrides: { enable_control: { mode: 'ALWAYS' } }, _forced_always: true } });
        const after = edits.updateInserters(before, before.inserters.slice(0, 2).map(row => row._uuid), { overrides: { enable_control: undefined } });
        expect(after.inserters.slice(0, 2).every(row => row.overrides?.enable_control === undefined && row._forced_always === undefined)).toBe(true);
        expect(after.inserters[0].overrides?.animation).toEqual({ pickup_duration_ticks: 4 });
        expect(after.inserters[2]).toBe(before.inserters[2]);
    });
    it('removes filter and stack keys for Automatic only on selected UUIDs', () => {
        const before = form({ 0: { filters: [{ name: "iron-plate", quality: "normal" }] }, 1: { filters: [{ name: "copper-plate", quality: "normal" }] } });
        const after = edits.updateInserters(before, [before.inserters[0]._uuid], { filters: undefined, stack_size: undefined });
        expect(after.inserters[0]).not.toHaveProperty('filters');
        expect(after.inserters[0]).not.toHaveProperty('stack_size');
        expect(after.inserters[1]).toBe(before.inserters[1]);
    });
});

describe('a captured blacklist', () => {
    /** The form with its first inserter's filters captured as a blacklist of iron plates */
    const blacklisted = () => form({ 0: { filters: [{ name: "iron-plate", quality: "normal" }], filter_mode: 'blacklist' } });

    it('preserves captured mode until the last named filter is cleared', () => {
        const clearingEdits: { how: string; edit: Edit; gone: (keyof InserterFormData)[] }[] = [
            { how: 'cleared', edit: (c) => edits.updateInserter(c, 0, { filters: undefined }), gone: ['filter_mode'] },
            { how: 'emptied', edit: (c) => edits.updateInserter(c, 0, { filters: [] }), gone: ['filter_mode'] },
            { how: 'cleared in a bulk edit', edit: (c) => edits.updateInserters(c, [c.inserters[0]._uuid, c.inserters[1]._uuid], { filters: undefined }),
                gone: ['filter_mode', 'filters'] },
        ];
        for (const { how, edit, gone } of clearingEdits) {
            const before = blacklisted();
            const after = edit(before);
            for (const key of gone) expect(after.inserters[0], how).not.toHaveProperty(key);
            // filters picked by hand afterwards are the items to move, not a blacklist the engine refuses
            expect(edits.updateInserter(after, 0, { filters: [{ name: "iron-gear-wheel", quality: "normal" }] }).inserters[0]).not.toHaveProperty('filter_mode');
            expect(before.inserters[0].filter_mode).toBe('blacklist');
        }

        const preservingEdits: { how: string; edit: Edit }[] = [
            { how: 'more items', edit: (c) => edits.updateInserter(c, 0, { filters: [{ name: "iron-plate", quality: "normal" }, { name: "copper-plate", quality: "normal" }] }) },
            { how: 'other items, in a bulk edit', edit: (c) => edits.updateInserters(c, [c.inserters[0]._uuid], { filters: [{ name: "copper-plate", quality: "normal" }] }) },
            { how: 'its items, as another field changes', edit: (c) => edits.updateInserter(c, 0, { stack_size: 4 }) },
        ];
        for (const { how, edit } of preservingEdits) {
            expect(edit(blacklisted()).inserters[0].filter_mode, how).toBe('blacklist');
        }
    });
});

describe('inserter filter edits', () => {
    it('starts from the automatic list, preserving the other items and never making holes', () => {
        expect(removeFilterSlot(undefined, [{ name: "a", quality: "normal" }, { name: "b", quality: "normal" }, { name: "c", quality: "normal" }], 1)).toEqual({ filters: ['a', 'c'], becameExplicit: true });
        expect(setFilterSlot(undefined, [{ name: "a", quality: "normal" }, { name: "b", quality: "normal" }, { name: "c", quality: "normal" }], 2, { name: "x", quality: "normal" })).toEqual({ filters: ['a', 'b', 'x'], becameExplicit: true });
        expect(setFilterSlot(undefined, [], 0, { name: "x", quality: "normal" })).toEqual({ filters: ['x'], becameExplicit: true });
        expect(setFilterSlot(undefined, [{ name: "a", quality: "normal" }], 4, { name: "x", quality: "normal" })).toEqual({ filters: ['a', 'x'], becameExplicit: true });
        expect(setFilterSlot(undefined, [{ name: "a", quality: "normal" }, { name: "b", quality: "normal" }], 2, { name: "x", quality: "normal" })).toEqual({ filters: ['a', 'b', 'x'], becameExplicit: true });
        expect(setFilterSlot([], [{ name: "a", quality: "normal" }, { name: "b", quality: "normal" }], 0, { name: "x", quality: "normal" })).toEqual({ filters: ['x', 'b'], becameExplicit: true });
        expect(removeFilterSlot(undefined, [{ name: "a", quality: "normal" }], 0)).toEqual({ filters: undefined, becameExplicit: false });
    });
    it('edits explicit lists without mutating them and returns empty lists to Automatic', () => {
        const filters = ['a'];
        expect(setFilterSlot(filters, [{ name: "b", quality: "normal" }], 1, { name: "x", quality: "normal" })).toEqual({ filters: ['a', 'x'], becameExplicit: false });
        expect(filters).toEqual(['a']);
        expect(removeFilterSlot(filters, [{ name: "b", quality: "normal" }], 0)).toEqual({ filters: undefined, becameExplicit: false });
        expect(setFilterSlot([{ name: "a", quality: "normal" }, '', ''], [], 0, { name: "x", quality: "normal" })).toEqual({ filters: ['x'], becameExplicit: false });
        expect(setFilterSlot([{ name: "a", quality: "normal" }], [{ name: "b", quality: "normal" }], 0, { name: "x", quality: "normal" })).toEqual({ filters: ['x'], becameExplicit: false });
        expect(setFilterSlot([{ name: "a", quality: "normal" }, { name: "b", quality: "normal" }], [], 1, '')).toEqual({ filters: ['a'], becameExplicit: false });
        expect(removeFilterSlot([{ name: "a", quality: "normal" }, { name: "x", quality: "normal" }], [{ name: "b", quality: "normal" }], 1)).toEqual({ filters: ['a'], becameExplicit: false });
        expect(usesAutomaticFilters(undefined)).toBe(true);
        expect(usesAutomaticFilters([])).toBe(true);
        expect(usesAutomaticFilters([{ name: "a", quality: "normal" }])).toBe(false);
    });
    it('tells a captured blacklist apart, which only matters while it names items', () => {
        expect(usesBlacklist({ filters: [{ name: "a", quality: "normal" }], filter_mode: 'blacklist' })).toBe(true);
        expect(usesBlacklist({ filters: [{ name: "a", quality: "normal" }], filter_mode: 'whitelist' })).toBe(false);
        expect(usesBlacklist({ filters: [{ name: "a", quality: "normal" }] })).toBe(false);
        expect(usesBlacklist({ filters: undefined, filter_mode: 'blacklist' })).toBe(false);
    });
    it('names a captured blacklist so in each view, never as filters set by hand', () => {
        const blacklist = { filters: [{ name: "a", quality: "normal" }], filter_mode: 'blacklist' };
        expect(filtersLabel(blacklist, 'Auto', 'Explicit')).toBe('Blacklist');
        expect(filtersLabel({ filters: [{ name: "a", quality: "normal" }] }, 'Auto', 'Explicit')).toBe('Explicit');
        expect(filtersLabel({ filters: [], filter_mode: 'blacklist' }, 'Auto', 'Explicit')).toBe('Auto');
    });
});

it('follows the machine linked to a ground inserter as that machine moves or is removed', () => {
    const connected = { list: 'machines', id: 2 } as const;
    const row = { entity_number: 8, name: 'stack-inserter', end: 'drop', chained: true } as const;
    const before = { ...form(), _ground_inserters: [{ ...row, connected }] };
    expect(edits.reorderMachines(before, 1, 0)._ground_inserters).toEqual([{ ...row, connected: { ...connected, id: 1 } }]);
    expect(edits.removeMachine(before, 1)._ground_inserters).toEqual([row]);
});
