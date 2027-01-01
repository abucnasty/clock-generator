import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChestType, itemRef } from 'clock-generator/light';
import type { Config } from 'clock-generator/browser';
import { configToFormData, formDataToConfig } from '@/utils/configForm/configMapping';
import * as edits from '@/utils/configForm/edits';
import { bufferChest, build, containerChest, infinityChest } from '@/test/fixtures';
import { createDefaultConfig, type ChestFormData, type ConfigFormData } from '@/utils/configForm/formData';
import { readConfigFile } from '@/utils/configForm/formConfig';
import { isUntouchedForm, readSavedConfig, savedFormatProblem, serializeConfig } from './savedBuild';
import { outputChestIssues } from '@/utils/outputChestIssues';
import { beltPickupSinkRefusal, BufferChestConfigSchema } from 'clock-generator/browser';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('readSavedConfig', () => {
    it('refuses a format 1 saved build at the browser storage gate', () => {
        expect(savedFormatProblem(JSON.stringify({ ...createDefaultConfig(), format: 1 }))).toBe('old');
    });

    it('opens a format 2 saved build with the selected quality', () => {
        const item = { name: 'iron-gear-wheel', quality: 'uncommon' };
        const form = createDefaultConfig();
        const saved = JSON.stringify({ ...form, format: 2, setpoint: { ...form.setpoint, item } });
        expect(savedFormatProblem(saved)).toBeNull();
        expect(readSavedConfig(saved)?.setpoint.item).toEqual(item);
    });

    const row = { entity_number: 8, name: 'stack-inserter', quality: 'legendary', end: 'drop', chained: true, connected: { list: 'machines', id: 1 } } as const;
    const geometry = { position: { x: -25.5, y: -0.5 }, pickup: { x: -25.5, y: 0.5 }, drop: { x: -25.5, y: -1.7 } };

    it('round-trips ground inserter geometry and older notes in the saved form', () => {
        const rows = [row, { ...row, entity_number: 9, ...geometry }];
        const form = { ...createDefaultConfig(), _ground_inserters: rows };
        expect(readSavedConfig(serializeConfig(form))?._ground_inserters).toEqual(rows);
    });

    it('keeps the warning from a saved ground inserter whose geometry cannot be drawn', () => {
        const stored = JSON.stringify({ ...createDefaultConfig(), _ground_inserters: [
            { ...row, ...geometry, drop: { x: 'bad', y: 0 } },
            { ...row, position: geometry.position },
        ] });
        expect(readSavedConfig(stored)?._ground_inserters).toEqual([row, row]);
    });

    it.each([{}, [null], [{ entity_number: 8, name: 'fast-inserter', end: 'side', chained: false }]])(
        'opens a saved form with malformed ground inserter notes (%j)', bad => {
            const form = readSavedConfig(JSON.stringify({ ...createDefaultConfig(), _ground_inserters: bad }));
            expect(form).not.toBeNull();
            expect(form).not.toHaveProperty('_ground_inserters');
        },
    );

    it('keeps the Always rule of a saved inserter that the retired "Exclude from LCM" marked, and drops the mark from the export', () => {
        const saved = JSON.stringify({
            setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, productivity: 0, crafting_speed: 1 }],
            inserters: [{ id: 1, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 }, stack_size: 16,
                overrides: { enable_control: { mode: 'ALWAYS' } }, _forced_always: true }],
            chests: [{ type: ChestType.BUFFER_CHEST, id: 1, storage_size: 2, item_filter: { name: "iron-gear-wheel", quality: "normal" } }],
        });
        const form = readSavedConfig(saved)!;
        expect(form.inserters[0]).not.toHaveProperty('_forced_always');
        expect(form.inserters[0].overrides).toEqual({ enable_control: { mode: 'ALWAYS' } });
        expect(JSON.stringify(formDataToConfig(form))).not.toContain('_forced_always');
        expect(serializeConfig(form)).not.toContain('_forced_always');
    });

    it('reads the saved form state, each row with its UUID', () => {
        const saved = JSON.stringify({
            setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, productivity: 0, crafting_speed: 1 }],
            inserters: [{ id: 1, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 }, stack_size: 16 }],
            chests: [{ type: ChestType.BUFFER_CHEST, id: 1, storage_size: 2, item_filter: { name: "iron-gear-wheel", quality: "normal" } }],
        });
        const config = readSavedConfig(saved);
        expect(config?.chests[0]).toMatchObject({ type: ChestType.BUFFER_CHEST, id: 1, storage_size: 2 });
        expect(config?.inserters[0].id).toBe(1);
        expect(config?.machines[0]._uuid).toEqual(expect.any(String));
    });

    it('loads a form saved with next ids, dropping them and keeping its ids as saved', () => {
        const saved = JSON.stringify({
            setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
            machines: [1, 3].map((id) => ({ id, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, productivity: 0, crafting_speed: 1 })),
            inserters: [1, 4].map((id) => ({ id, source: { type: 'machine', id: 1 }, sink: { type: 'machine', id: 3 }, stack_size: 16 })),
            belts: [],
            chests: [],
            next_ids: { inserters: 9, machines: 7 },
        });
        const config = readSavedConfig(saved)!;
        expect('next_ids' in config).toBe(false);
        expect(config.machines.map((m) => m.id)).toEqual([1, 3]);
        expect(config.inserters.map((ins) => ins.id)).toEqual([1, 4]);
        expect(edits.addInserter(config).inserters.at(-1)!.id).toBe(5);
        expect('next_ids' in formDataToConfig(config)).toBe(false);
        expect(serializeConfig(config)).not.toContain('next_ids');
    });

    it('keeps a slot filter that names a marker as its item as that item filter, in a saved build and a config', () => {
        const slot_filters = ['iron-plate', 'deconstruction-planner', 'no-item'].map((name, index) => ({ slot: index + 1, item: { name, quality: 'normal' } }));
        const build = {
            setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, productivity: 0, crafting_speed: 1 }],
            inserters: [],
            belts: [],
            chests: [{ type: ChestType.CAR, id: 1, slot_filters }],
        };
        expect(readSavedConfig(JSON.stringify(build))?.chests[0]).toMatchObject({ slot_filters });
        expect(configToFormData(build as unknown as Config).chests[0]).toMatchObject({ slot_filters });
    });

    it('reopens an infinity chest saved without item filters as an empty one, which a belt pickup can fill', () => {
        const lane = { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 };
        const saved = JSON.stringify({
            setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, productivity: 0, crafting_speed: 1.25, prototype: 'assembling-machine-3' }],
            belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [lane, lane] }],
            inserters: [
                { id: 1, source: { type: 'belt', id: 1, near_lane: 1, pickup_length: 1, pickup_layout: 'side-straight' }, sink: { type: 'chest', id: 1 },
                    stack_size: 16, prototype: 'stack-inserter', quality: 'legendary' },
                { id: 2, source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 16 },
            ],
            chests: [{ type: ChestType.INFINITY_CHEST, id: 1, remove_unfiltered_items: false }],
        });
        const form = readSavedConfig(saved)!;
        expect(form.chests[0]).toMatchObject({ type: ChestType.INFINITY_CHEST, item_filter: [] });
        let config: Config | undefined;
        expect(() => { config = formDataToConfig(form); }).not.toThrow();
        expect(outputChestIssues(form.chests, form.inserters, form.belts)).toEqual([]);
        expect(beltPickupSinkRefusal(config!)).toBeNull();
    });

    it('gives null for what is not the form state', () => {
        vi.spyOn(console, 'warn').mockImplementation(() => { });
        expect(readSavedConfig('{ not json')).toBeNull();
        expect(readSavedConfig('{"machines": []}')).toBeNull();
        expect(readSavedConfig('{"setpoint": {}, "machines": [], "chests": 3}')).toBeNull();
    });
});

describe('serializeConfig', () => {
    it('keeps the Always rule of an inserter through a save and a reload, and leaves out the uuids', () => {
        const form: ConfigFormData = {
            ...createDefaultConfig(),
            inserters: [
                {
                    id: 1, _uuid: 'inserter-1', source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 16,
                    overrides: { enable_control: { mode: 'ALWAYS' } },
                },
                { id: 2, _uuid: 'inserter-2', source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 1 }, stack_size: 16 },
            ],
        };
        const text = serializeConfig(form);
        expect(text).not.toContain('_uuid');
        const reloaded = readSavedConfig(text);
        expect(reloaded?.inserters[0].overrides?.enable_control).toEqual({ mode: 'ALWAYS' });
        expect(reloaded?.inserters[1].overrides).toBeUndefined();
    });
});

describe('fractional library document serialization', () => {
    it('preserves fractional Copies and the distinction between Automatic and explicit inserter metadata', () => {
        for (const copies of [0.0625, 0.0001, 1 / 3]) {
            const form = createDefaultConfig();
            form.setpoint.copies = copies;
            form.inserters = ([
                { prototype: 'bulk-inserter', quality: 'normal' },
                { prototype: 'fast-inserter', quality: 'normal' },
                { prototype: 'bulk-inserter', quality: 'normal', stack_size: 8 },
                { prototype: 'bulk-inserter', quality: 'normal', stack_size: 16 },
                { stack_size: 16 },
                {},
            ] as const).map((metadata, i) => ({ ...metadata, id: i + 1, _uuid: `original-${i}`,
                source: { type: 'machine' as const, id: 1 }, sink: { type: 'belt' as const, id: 1 } }));
            const text = serializeConfig(form);
            const saved = JSON.parse(text);
            const reopened = readSavedConfig(text)!;
            const exported = JSON.parse(JSON.stringify(formDataToConfig(reopened)));
            expect(reopened.setpoint.copies).toBe(copies);
            expect(exported.setpoint.copies).toBe(copies);
            expect(serializeConfig(reopened)).toBe(text);
            // Check metadata once; the remaining rows protect preservation of unsupported editable Copies.
            if (copies === 0.0625) {
                for (let i = 0; i < saved.inserters.length; i++) {
                    for (const field of ['prototype', 'quality', 'stack_size']) {
                        expect(Object.hasOwn(exported.inserters[i], field)).toBe(Object.hasOwn(saved.inserters[i], field));
                        expect(exported.inserters[i][field]).toEqual(saved.inserters[i][field]);
                    }
                    expect(reopened.inserters[i]._uuid).not.toBe(form.inserters[i]._uuid);
                }
            }
            // This reader preserves editable data; the real worker/schema boundary is tested separately.
            expect(serializeConfig(form)).toBe(text);
        }
    });
});

it('saves and reopens the total rate when Copies makes it too precise to run', () => {
    const form = createDefaultConfig();
    form.setpoint.items_per_second = { denominator: 100000000000000, numerator: 1 };
    form.setpoint.copies = 2;
    const saved = serializeConfig(form);
    expect(JSON.stringify(JSON.parse(saved).setpoint.items_per_second)).toBe('{"numerator":1,"denominator":100000000000000}');
    expect(readSavedConfig(saved)?.setpoint).toEqual(form.setpoint);
});

const setpoint = { item: { name: "electromagnetic-science-pack", quality: "normal" }, items_per_second: 240, copies: 5 };
/** The native metadata of a steel chest, besides its id and position */
const steel_chest = { storage_size: 48, item_filter: { name: "electromagnetic-science-pack", quality: "normal" }, prototype: 'steel-chest' };
const typed_chest = { type: ChestType.BUFFER_CHEST, id: 3, ...steel_chest, position: { x: -598.5, y: 0 } };

function serializedConfig(chest: object): string {
    return JSON.stringify({ ...formDataToConfig(createDefaultConfig()), setpoint, chests: [chest] });
}

/** The one chest of the list, after checking it is the only one */
function onlyChest<T>(chests: T[] | undefined): T {
    expect(chests).toHaveLength(1);
    return chests![0]!;
}

describe('saved buffer chest metadata', () => {
    it('takes a typed buffer chest as a valid buffer chest config as it is', () => {
        expect(BufferChestConfigSchema.parse(typed_chest)).toEqual(typed_chest);
    });

    it('through saved-form round trips, with a UI-only UUID', () => {
        const in_form = { ...typed_chest, _uuid: expect.any(String) };
        const first = readSavedConfig(serializedConfig(typed_chest))!;
        expect(onlyChest(first.chests)).toStrictEqual(in_form);
        expect(BufferChestConfigSchema.parse(onlyChest(formDataToConfig(first).chests))).toEqual(typed_chest);

        const saved = serializeConfig(first);
        expect(JSON.parse(saved).chests[0]).not.toHaveProperty('_uuid');
        const reopened = readSavedConfig(saved)!;
        expect(onlyChest(reopened.chests)).toStrictEqual(in_form);

        const exported = onlyChest(formDataToConfig(reopened).chests);
        expect(exported).not.toHaveProperty('_uuid');
        expect(BufferChestConfigSchema.parse(exported)).toEqual(typed_chest);
    });

    it('from an imported config file', () => {
        const imported = readConfigFile(serializedConfig(typed_chest)) as { chests: unknown[] };
        expect(BufferChestConfigSchema.parse(imported.chests[0])).toEqual(typed_chest);
    });
});

describe('what a chest remembers while it has another type', () => {
    const plate = itemRef('iron-plate');
    const remembered: ChestFormData[] = [
        bufferChest(1, { item_filter: plate, prototype: 'steel-chest', position: { x: 1.5, y: 2.5 }, entity_number: 7 }),
        infinityChest(1, { item_filter: [{ item_name: plate, request_count: 5 }, { item_name: itemRef('coal'), request_count: 2 }] }),
        ...[ChestType.CAR, ChestType.TANK, ChestType.CARGO_WAGON].map(type => containerChest(1, type as 'car', {
            slot_filters: [{ slot: 2, item: plate }], contents: [{ slot: 1, item: plate, count: 5 }], position: { x: 3, y: 4 } })),
        containerChest(1, ChestType.ROCKET_SILO, { crafting_speed: 2, contents: [{ item: plate, count: 100 }] }),
    ];
    const switches = remembered.flatMap(chest => Object.values(ChestType).filter(type => type !== chest.type).map(type => [chest.type, type, chest] as const));

    it.each(switches)('gives a %s back from a %s after a reload', (type, other, chest) => {
        const away = edits.switchChestType(build({ chests: [chest] }), 0, other);
        const reopened = readSavedConfig(serializeConfig(away))!;
        expect(formDataToConfig(reopened).chests![0]).not.toHaveProperty('_chest_settings');
        const back = edits.switchChestType(reopened, 0, type);
        expect(formDataToConfig(back).chests).toEqual(formDataToConfig(build({ chests: [chest] })).chests);
    });

    it('opens a build whose buffer chest remembers an item that cannot be read, without the memory', () => {
        const chest = { ...bufferChest(1, { item_filter: plate }), _chest_settings: { infinity_filters: [{ item_name: 'iron-plate', request_count: 1 }] } };
        const opened = readSavedConfig(JSON.stringify({ ...build(), format: 2, chests: [chest] }));
        expect(opened?.chests).toEqual([bufferChest(1, { item_filter: plate })]);
    });
});

describe('isUntouchedForm', () => {
    it('accepts a fresh form with reordered keys and rejects one with an edited field', () => {
        const fresh = createDefaultConfig();
        const reordered = {
            ...Object.fromEntries(Object.entries(fresh).reverse()),
            setpoint: Object.fromEntries(Object.entries(fresh.setpoint).reverse()),
        } as ConfigFormData;
        expect(isUntouchedForm(reordered)).toBe(true);
        expect(isUntouchedForm({ ...fresh, setpoint: { ...fresh.setpoint, items_per_second: 120 } })).toBe(false);
    });
});
