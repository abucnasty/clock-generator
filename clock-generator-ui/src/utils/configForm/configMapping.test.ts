import { describe, expect, it } from 'vitest';
import { ConfigSchema, planRepeatedUnitConversion, type Config } from 'clock-generator/browser';
import { ChestType } from 'clock-generator/light';
import { build, inserter } from '../../test/fixtures';
import { parseFormConfig } from '../../worker/formConfig';
import { configToFormData, formDataToConfig } from './configMapping';
import { laneFieldUpdate, machineIconName, type ConfigFormData } from './formData';
import { applyRepeatedUnitConversion } from './repeatedUnitConversion';
import { readSavedConfig } from '../../hooks/usePersistedConfigForm';
import { decodeShareLink, encodeShareLink, readShareHash } from '../shareLink';
import frontEndSample from '../../../../clock-generator/resources/config-samples/intermediates/electronic-circuit/electronic-circuit-2-front-straight-end.json';

const imported = {
    setpoint: { item: 'electronic-circuit', items_per_second: 10, copies: 1 },
    machines: [
        { id: 1, recipe: 'copper-cable', productivity: 0, crafting_speed: 2 },
        { id: 2, recipe: 'electronic-circuit', productivity: 50, crafting_speed: 2, type: 'machine' },
    ],
    inserters: [
        { source: { type: 'machine', id: 1 }, sink: { type: 'machine', id: 2 }, stack_size: 16 },
        {
            id: 5,
            source: { type: 'belt', id: 1, near_lane: 2, pickup_length: 0.5, pickup_layout: 'side-entrance' },
            sink: { type: 'machine', id: 2 },
            stack_size: 16,
            filters: ['iron-plate'],
            overrides: { enable_control: { mode: 'CLOCKED', ranges: [{ start: 0, end: 10 }], window_cycle_ticks: 60 } },
        },
    ],
    belts: [
        { id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: 'iron-plate', stack_size: 4 }] },
        { id: 2, type: 'turbo-transport-belt', strategy: 'export', lanes: [{ ingredient: 'electronic-circuit', stack_size: 4, consumption_per_second: 5 }] },
    ],
    chests: [
        { type: ChestType.BUFFER_CHEST, id: 1, storage_size: 2, item_filter: 'copper-plate' },
        { type: ChestType.INFINITY_CHEST, id: 2, item_filter: [{ item_name: 'copper-plate', request_count: 50 }] },
    ],
    drills: {
        configs: [{
            id: 1, type: 'electric-mining-drill', mined_item_name: 'iron-ore', speed_bonus: 0, productivity: 20, target: { type: 'machine', id: 1 },
            overrides: { enable_control: { mode: 'ALWAYS' } },
        }],
    },
    overrides: { lcm: 60 },
} as unknown as Config;

/** `imported` with these fields in place of its own */
const importedWith = (fields: Record<string, unknown>) => ({ ...imported, ...fields }) as unknown as Config;

it('keeps a qualified blacklist and recipe-quality opt-in through save and reopen', () => {
    const config = importedWith({
        machines: imported.machines.map(machine => ({ ...machine, use_recipe_quality: true })),
        inserters: imported.inserters.map(arm => arm.id === 5
            ? { ...arm, filters: ['iron-plate/uncommon', 'copper-plate'], filter_mode: 'blacklist' }
            : arm),
    });
    const saved = JSON.stringify(configToFormData(config));
    const reopened = formDataToConfig(readSavedConfig(saved)!);
    expect(reopened.machines[0].use_recipe_quality).toBe(true);
    expect(reopened.inserters[1]).toMatchObject({
        filters: ['iron-plate/uncommon', 'copper-plate'], filter_mode: 'blacklist',
    });
});

it('retains a straight front pickup, its supply and its two dead ends through the build form', () => {
    const config = ConfigSchema.parse(frontEndSample);
    const exported = ConfigSchema.parse(formDataToConfig(configToFormData(config)));
    expect(exported.inserters[0].source).toEqual(config.inserters[0].source);
    expect(exported.belts[0].lanes.map(lane => lane.lane_end)).toEqual([{ kind: 'dead_end' }, { kind: 'dead_end' }]);
});

describe('canonical repeated-unit form application', () => {
    it.each([4, { denominator: 7, numerator: 16 }])('retains the rate, source UUIDs and forced metadata through extraction (%j)', (rate) => {
        const form = configToFormData({
            setpoint: { item: 'iron-gear-wheel', items_per_second: rate, copies: 0.5 },
            machines: Array.from({ length: 6 }, (_, i) => ({ id: i + 1, recipe: i < 4 ? 'iron-gear-wheel' : 'copper-cable', crafting_speed: 1, productivity: 0 })),
            belts: [
                { id: 1, type: 'transport-belt', lanes: [{ ingredient: 'iron-plate', stack_size: 1 }, { ingredient: 'copper-plate', stack_size: 1 }] },
                { id: 2, type: 'transport-belt', lanes: [{ ingredient: 'iron-gear-wheel', stack_size: 1 }, { ingredient: 'copper-cable', stack_size: 1 }] },
            ],
            inserters: Array.from({ length: 6 }, (_, i) => [
                { id: i * 2 + 1, source: { type: 'belt', id: 1, near_lane: i < 4 ? 1 : 2 }, sink: { type: 'machine', id: i + 1 },
                    overrides: { enable_control: { mode: 'ALWAYS' } }, filters: [i < 4 ? 'iron-plate' : 'copper-plate'] },
                { id: i * 2 + 2, source: { type: 'machine', id: i + 1 }, sink: { type: 'belt', id: 2 }, filters: [i < 4 ? 'iron-gear-wheel' : 'copper-cable'] },
            ]).flat(), chests: [], overrides: { ignored_lcm_ingredients: ['iron-plate', 'copper-plate'], kick_start_items: 0 },
        } as Config);
        form.inserters[0]._forced_always = true;
        const before = structuredClone(form), plan = planRepeatedUnitConversion(formDataToConfig(form));
        expect(plan.kind).toBe('available');
        if (plan.kind !== 'available') return;
        const next = applyRepeatedUnitConversion(form, plan)!;
        expect(next.machines.map(it => [it._uuid, it.id])).toEqual([0, 1, 4].map((index, i) => [form.machines[index]._uuid, i + 1]));
        expect(next.inserters[0]._forced_always).toBe(true);
        expect(next.inserters[4].source).toEqual({ ...form.inserters[8].source, id: 1 });
        expect(next.inserters[4].sink.id).toBe(3);
        expect(next.setpoint).toEqual({ ...form.setpoint, copies: 1 });
        expect(formDataToConfig(next)).toEqual(plan.candidate);
        const corrupted = structuredClone(plan);
        corrupted.candidate.machines[0].recipe = 'electronic-circuit';
        expect(applyRepeatedUnitConversion(form, corrupted)).toBeNull();
        const incorrectMap = structuredClone(plan);
        incorrectMap.retained.machines[2].sourceIndex = 5;
        expect(applyRepeatedUnitConversion(form, incorrectMap)).toBeNull();
        expect(applyRepeatedUnitConversion({ ...form, setpoint: { ...form.setpoint, items_per_second: 5 } }, plan)).toBeNull();
        expect(form).toEqual(before);
    });

    it('leaves out the inserters that fill the input belt from chests, with their chests', () => {
        const form = configToFormData({
            setpoint: { item: 'iron-gear-wheel', items_per_second: 2, copies: 1 },
            machines: Array.from({ length: 4 }, (_, i) => ({ id: i + 1, recipe: 'iron-gear-wheel', crafting_speed: 1, productivity: 0 })),
            belts: [
                { id: 1, type: 'transport-belt', lanes: [{ ingredient: 'iron-plate', stack_size: 1, lane_end: { kind: 'dead_end' } }] },
                { id: 2, type: 'transport-belt', lanes: [{ ingredient: 'iron-gear-wheel', stack_size: 1 }] },
            ],
            chests: [
                { type: ChestType.INFINITY_CHEST, id: 1, item_filter: [{ item_name: 'iron-plate', request_count: 100 }] },
                { type: ChestType.INFINITY_CHEST, id: 2, item_filter: [{ item_name: 'iron-plate', request_count: 100 }] },
            ],
            inserters: [
                { id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'belt', id: 1 }, filters: ['iron-plate'] },
                { id: 2, source: { type: 'chest', id: 2 }, sink: { type: 'belt', id: 1 }, filters: ['iron-plate'] },
                ...Array.from({ length: 4 }, (_, i) => [
                    { id: 2 * i + 3, source: { type: 'belt' as const, id: 1 }, sink: { type: 'machine' as const, id: i + 1 }, filters: ['iron-plate'] },
                    { id: 2 * i + 4, source: { type: 'machine' as const, id: i + 1 }, sink: { type: 'belt' as const, id: 2 }, filters: ['iron-gear-wheel'] },
                ]).flat(),
            ],
        } as Config);
        const plan = planRepeatedUnitConversion(formDataToConfig(form));
        expect(plan.kind).toBe('available');
        if (plan.kind !== 'available') return;
        const next = applyRepeatedUnitConversion(form, plan)!;
        expect(next).not.toBeNull();
        expect(next.chests).toEqual([]);
        expect(next.inserters.map(it => it._uuid)).toEqual(form.inserters.slice(2, 4).map(it => it._uuid));
        expect(next.setpoint.copies).toBe(4);
        expect(formDataToConfig(next)).toEqual(plan.candidate);
    });
});

describe('a config that states the output lines the import read', () => {
    // the site has no editor for the section: it keeps it as it was stated, and the side-load mark on the inserter with it
    const mark = { status: 'side-loaded', tiles: 1 };
    const output_lines = {
        lines: [
            { id: '10/1', length: 256, feeds: '11/1', entity: 10, line: 1 },
            { id: '10/2', length: 256, end: 'shut', entity: 10, line: 2 },
            { id: '11/1', length: 128, end: 'loader', entity: 11, line: 1 },
            { id: '12/1', length: 256, entity: 12, line: 1 },
            { id: '12/2', length: 256, end: 'shut', entity: 12, line: 2 },
        ],
        side_loads: [{ sender: '12/1', receiver: '10/1', side: 'downstream', onto: 'belt' }],
        splitters: [],
        drops: [{ inserter: 5, copy: 1, entity: 30, line: '12/1', spot: 128 }],
        terminal_lanes: [
            { line: '10/2', belt: 2, lane: 1, physical: 2 },
            { line: '11/1', belt: 2, lane: 1, physical: 1 },
            { line: '12/2', belt: 2, lane: 1, physical: 2 },
        ],
        copies: 1,
        fallbacks: [{ inserter: 5, copy: 2, entity: 30, rule: 'graph-refused', reason: 'The lines are refused.' }],
    };
    const fallbacks = { fallbacks: [{ inserter: 5, copy: 1, entity: null, rule: 'drop-no-rule', reason: 'No rule places this drop.' }] };
    // the second inserter drops electronic circuits onto belt 2, with the mark the import gives a side-loading drop
    const withLines = (section: object) => importedWith({
        output_lines: section,
        machines: imported.machines.map(({ id, recipe, productivity, crafting_speed }) => ({ id, recipe, productivity, crafting_speed })),
        inserters: [imported.inserters[0], { ...imported.inserters[1], source: { type: 'machine', id: 2 }, sink: { type: 'belt', id: 2, drop_capture: mark } }],
    });

    it.each([['the full form', output_lines], ['fallbacks alone', fallbacks]] as const)('keeps %s through the engine\'s checks, the form, a saved build and a share link', async (_, section) => {
        const config = withLines(section);
        const parsed = ConfigSchema.safeParse(config);
        expect(parsed.error?.issues ?? []).toEqual([]);
        expect(parsed.data!.output_lines).toStrictEqual(section);
        const form = configToFormData(config);
        expect(form.output_lines).toStrictEqual(section);
        expect(formDataToConfig(form).output_lines).toStrictEqual(section);
        expect(formDataToConfig(form).inserters[1].sink).toMatchObject({ drop_capture: mark });
        expect(formDataToConfig(readSavedConfig(JSON.stringify(form))!).output_lines).toStrictEqual(section);
        const link = await encodeShareLink({ name: null, config: formDataToConfig(form) }, 'https://example.test/');
        const shared = await decodeShareLink(readShareHash(link.slice(link.indexOf('#'))) as { version: string; data: string });
        expect(shared.kind === 'build' && (shared.config as Config).output_lines).toStrictEqual(section);
    });

    it('leaves a config without it without it', () => {
        expect('output_lines' in configToFormData(imported)).toBe(false);
        expect('output_lines' in formDataToConfig(configToFormData(imported))).toBe(false);
    });
});

describe('a config that states its output belt', () => {
    // the site has no editor for the section: it keeps it as it was stated, as it keeps a car or a silo
    const output_belt = {
        side_belt: { lane: 'right', tiles: 2, left_curves: 1 },
        stretches: [{ points: [{ side_load: [1], lane: 'right', layout: 'side-exit' }, { tiles: 3, lane_end: { kind: 'infinite' } }] }],
    };
    // the machines without the former `type`, which the schema reads only with the game data
    const config = importedWith({ output_belt, machines: imported.machines.map(({ id, recipe, productivity, crafting_speed }) =>
        ({ id, recipe, productivity, crafting_speed })) });

    it('is checked by the engine as stated', () => {
        const parsed = ConfigSchema.safeParse(config);
        expect(parsed.error?.issues ?? []).toEqual([]);
        expect(parsed.data!.output_belt).toEqual(output_belt);
        expect(parseFormConfig(ConfigSchema, config).data!.output_belt).toEqual(output_belt);
    });

    it('keeps the section unchanged through the form, a saved build and a share link', async () => {
        const form = configToFormData(config);
        expect(form.output_belt).toEqual(output_belt);
        expect(formDataToConfig(form).output_belt).toEqual(output_belt);
        expect(formDataToConfig(readSavedConfig(JSON.stringify(form))!).output_belt).toEqual(output_belt);
        const link = await encodeShareLink({ name: null, config: formDataToConfig(form) }, 'https://example.test/');
        const shared = await decodeShareLink(readShareHash(link.slice(link.indexOf('#'))) as { version: string; data: string });
        expect(shared.kind === 'build' && (shared.config as Config).output_belt).toEqual(output_belt);
    });

    it('leaves a config without it without it', () => {
        expect('output_belt' in configToFormData(imported)).toBe(false);
        expect('output_belt' in formDataToConfig(configToFormData(imported))).toBe(false);
    });
});

describe('a config that states its research block', () => {
    // the site has no editor for the block: it keeps it as it was stated, as it keeps the output belt
    const research = {
        profile: 'My game',
        template: 'all-finite-research',
        bonuses: {
            mining_drill_productivity_bonus: 79990.00000001134,
            inserter_stack_size_bonus: 3,
            bulk_inserter_capacity_bonus: 11,
            belt_stack_size_bonus: 3,
            recipes: { 'electronic-circuit': { productivity_bonus: 10 } },
        },
        base: {
            machines: [{ id: 1, recipe: 'copper-cable', productivity: 0 }, { id: 2, recipe: 'electronic-circuit', productivity: 50 }],
            drills: [{ id: 1, productivity: 0 }],
            silos: [],
            inserters: [{ id: 5 }],
            belts: [{ id: 1 }, { id: 2 }],
        },
    };
    const config = importedWith({ research, machines: imported.machines.map(({ id, recipe, productivity, crafting_speed }) =>
        ({ id, recipe, productivity, crafting_speed })) });

    it('is checked by the engine as stated', () => {
        const parsed = ConfigSchema.safeParse(config);
        expect(parsed.error?.issues ?? []).toEqual([]);
        expect(parsed.data!.research).toEqual(research);
        expect(parseFormConfig(ConfigSchema, config).data!.research).toEqual(research);
    });

    it('keeps the block unchanged through the form, a saved build and a share link', async () => {
        const form = configToFormData(config);
        expect(form.research).toEqual(research);
        expect(formDataToConfig(form).research).toEqual(research);
        expect(formDataToConfig(readSavedConfig(JSON.stringify(form))!).research).toEqual(research);
        const link = await encodeShareLink({ name: null, config: formDataToConfig(form) }, 'https://example.test/');
        const shared = await decodeShareLink(readShareHash(link.slice(link.indexOf('#'))) as { version: string; data: string });
        expect(shared.kind === 'build' && (shared.config as Config).research).toEqual(research);
    });

    it('leaves a config without it without it', () => {
        expect('research' in configToFormData(imported)).toBe(false);
        expect('research' in formDataToConfig(configToFormData(imported))).toBe(false);
    });
});

describe('configToFormData', () => {
    it('gives every entity a uuid of its own', () => {
        const form = configToFormData(imported);
        const uuids = [...form.machines, ...form.inserters, ...form.belts, ...form.chests, ...form.drills!.configs].map((it) => it._uuid);
        expect(new Set(uuids).size).toBe(uuids.length);
    });

    it('numbers inserters without an id by their place', () => {
        expect(configToFormData(imported).inserters.map((ins) => ins.id)).toEqual([1, 5]);
    });

    it('maps the enable control overrides of inserters and drills', () => {
        const form = configToFormData(imported);
        expect(form.inserters[1].overrides).toEqual({
            animation: undefined,
            enable_control: { mode: 'CLOCKED', ranges: [{ start: 0, end: 10 }], window_cycle_ticks: 60 },
        });
        expect(form.drills!.configs[0].overrides).toEqual({ enable_control: { mode: 'ALWAYS' } });
    });

    it('fills in an empty rule set for a conditional override without one', () => {
        const config = importedWith({ inserters: [{ ...imported.inserters[0], overrides: { enable_control: { mode: 'CONDITIONAL' } } }] });
        expect(configToFormData(config).inserters[0].overrides!.enable_control).toEqual({
            mode: 'CONDITIONAL', rule_set: { operator: 'AND', rules: [] }, latch: undefined,
        });
    });

    it('treats a chest without a type as a buffer chest', () => {
        expect(configToFormData(importedWith({ chests: [{ id: 1, item_filter: 'copper-plate' }] })).chests).toEqual([
            { type: ChestType.BUFFER_CHEST, id: 1, _uuid: expect.any(String), storage_size: 1, item_filter: 'copper-plate' },
        ]);
    });

    it('imports an infinity chest without item_filter as empty while preserving removal disabled through a round trip', () => {
        const raw = {
            setpoint: { item: 'iron-gear-wheel', items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: 'iron-gear-wheel', crafting_speed: 1, productivity: 0 }],
            inserters: [{ id: 1, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 }, stack_size: 1, filters: ['iron-gear-wheel'] }],
            chests: [{ id: 1, type: ChestType.INFINITY_CHEST, remove_unfiltered_items: false }],
            belts: [],
        } as unknown as Config;
        const strict = ConfigSchema.safeParse(raw);
        expect(strict.success).toBe(false);
        expect(!strict.success && strict.error.issues.some(issue => issue.code === 'custom' && issue.params?.editable_chest_settings === true)).toBe(true);
        const parsed = parseFormConfig(ConfigSchema, raw);
        expect(parsed.error?.issues ?? []).toEqual([]);
        if (!parsed.success) return;
        expect(parsed.data.chests?.[0]).not.toHaveProperty('item_filter');
        const form = configToFormData(parsed.data);
        expect(form.chests[0]).toMatchObject({ item_filter: [], remove_unfiltered_items: false });
        expect(formDataToConfig(form).chests).toMatchObject([
            { id: 1, type: ChestType.INFINITY_CHEST, item_filter: [], remove_unfiltered_items: false },
        ]);
    });

    it('never flags an inserter, even one with an ALWAYS rule', () => {
        const always = importedWith({ inserters: imported.inserters.map((ins) => ({ ...ins, overrides: { enable_control: { mode: 'ALWAYS' } } })) });
        expect(configToFormData(always).inserters.some((ins) => '_forced_always' in ins)).toBe(false);
        expect(configToFormData(imported).inserters.some((ins) => '_forced_always' in ins)).toBe(false);
    });
});

describe('formDataToConfig', () => {
    it('gives back the imported config without the uuids', () => {
        const config = formDataToConfig(configToFormData(imported));
        expect(JSON.stringify(config)).not.toContain('_uuid');
        expect(config.belts).toEqual(imported.belts);
        expect(config.chests).toEqual(imported.chests);
        expect(config.inserters[1]).toMatchObject(imported.inserters[1]);
        expect(config.drills).toMatchObject(imported.drills!);
        expect(config.overrides).toEqual(imported.overrides);
    });

    it('leaves out the forced flag of an inserter and keeps its ALWAYS rule', () => {
        const config = formDataToConfig(build({ inserters: [inserter(1, { overrides: { enable_control: { mode: 'ALWAYS' } }, _forced_always: true })] }));
        expect(JSON.stringify(config)).not.toContain('_forced_always');
        expect(config.inserters[0].overrides).toEqual({ enable_control: { mode: 'ALWAYS' } });
    });
});

describe('what goes through the form and back as the config gave it', () => {
    const at = { position: { x: 2.5, y: -1.5 } };
    const mark = { status: 'side-loaded', tiles: 3 };
    // `inForm`: the form holds it as the config gave it, too
    it.each<[what: string, fields: Record<string, unknown>, kept: (config: Config | ConfigFormData) => unknown, inForm: boolean]>([
        ['a machine\'s prototype and qualities and a buffer chest\'s prototype', {
            machines: [{ id: 1, recipe: 'iron-plate', productivity: 0, crafting_speed: 2, prototype: 'electric-furnace', quality: 'legendary', recipe_quality: 'normal' }],
            chests: [{ type: ChestType.BUFFER_CHEST, id: 1, storage_size: 2, item_filter: 'copper-plate', prototype: 'steel-chest' }],
        }, c => [c.machines, c.chests], false],
        ['where the inserters, drills, machines and chests stand, and the way inserters and drills face', {
            machines: imported.machines.map(m => ({ ...m, ...at })),
            inserters: imported.inserters.map((ins, index) => ({ id: index + 1, ...ins, ...at, direction: 8 })),
            chests: [...imported.chests!.map(c => ({ ...c, ...at })), { type: ChestType.CAR, id: 3, ...at }],
            drills: { configs: imported.drills!.configs.map(d => ({ ...d, ...at, direction: 4 })) },
        }, c => [c.machines.map(m => m.position), c.inserters.map(ins => [ins.position, ins.direction]),
            c.chests!.map(ch => (ch as { position?: unknown }).position), c.drills!.configs.map(d => [d.position, d.direction])], false],
        ['a drop marked as side-loading onto another belt', {
            inserters: [{ id: 1, source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 1, drop_capture: mark }, stack_size: 16 }],
        }, c => c.inserters[0].sink, true],
        ['the way the belt runs at a drop and the gap between copies', {
            setpoint: { ...imported.setpoint, copies: 7, copy_offset: { x: 12, y: 0 } },
            inserters: [{ id: 1, source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 1, belt_direction: 12 }, stack_size: 16,
                position: { x: 1.5, y: 2.5 }, direction: 8 }],
        }, c => [c.setpoint.copy_offset, c.inserters[0].sink], true],
        ['the lane facts of a normal and an export belt, and the way a belt moves', {
            belts: [
                { id: 1, type: 'turbo-transport-belt', flow_direction: 4, lanes: [
                    { ingredient: 'iron-plate', stack_size: 4, supply_rate: 88, lane_end: { kind: 'dead_end' }, sharing: 'per_copy' },
                    { ingredient: 'copper-plate', stack_size: 4, lane_end: { kind: 'unknown' } },
                ] },
                { id: 2, type: 'turbo-transport-belt', strategy: 'export', lanes: [
                    { ingredient: 'electronic-circuit', stack_size: 4, consumption_per_second: 5, sharing: 'shared' },
                ] },
            ],
        }, c => c.belts.map(belt => [belt.flow_direction, belt.lanes]), true],
        ['cars, tanks, cargo wagons and rocket silos', {
            chests: [
                { id: 1, type: ChestType.CAR, slot_filters: [{ slot: 1, item: 'iron-plate' }], contents: [{ slot: 2, item: 'coal', count: 50 }] },
                { id: 2, type: ChestType.TANK },
                { id: 3, type: ChestType.CARGO_WAGON, quality: 'legendary' },
                { id: 4, type: ChestType.ROCKET_SILO, recipe_quality: 'rare', crafting_speed: 2, contents: [{ item: 'iron-plate', count: 100 }] },
            ],
        }, c => c.chests, false],
    ])('keeps %s', (_, fields, kept, inForm) => {
        const config = importedWith(fields), expected = structuredClone(kept(config)), form = configToFormData(config);
        if (inForm) expect(kept(form)).toEqual(expected);
        expect(kept(formDataToConfig(form))).toEqual(expected);
    });
});

describe('a lane edited in the form', () => {
    it('drops its lane end when it gets a consumption rate, which states what leaves the end of an export lane', () => {
        const lane = { ingredient: 'iron-plate', stack_size: 4, lane_end: { kind: 'dead_end' as const }, sharing: 'per_copy' as const };
        expect(laneFieldUpdate(lane, 'consumption_per_second', 5)).toEqual({ ingredient: 'iron-plate', stack_size: 4, sharing: 'per_copy', consumption_per_second: 5 });
        expect(laneFieldUpdate(lane, 'consumption_per_second', undefined)).toEqual({ ...lane, consumption_per_second: undefined });
        expect(laneFieldUpdate(lane, 'stack_size', 2)).toEqual({ ...lane, stack_size: 2 });
    });
});

describe('imported inserter metadata', () => {
    it.each([undefined, 8, 16])('preserves normal bulk type, quality and stack override %s through file round trips', stack_size => {
        const form = configToFormData(importedWith({ inserters: [{ ...imported.inserters[0], prototype: 'bulk-inserter', quality: 'normal', stack_size }] }));
        const file = JSON.parse(JSON.stringify(formDataToConfig(form))) as Config;
        expect(file.inserters[0]).toMatchObject({ prototype: 'bulk-inserter', quality: 'normal' });
        expect(file.inserters[0].stack_size).toBe(stack_size);
        expect(Object.hasOwn(file.inserters[0], 'stack_size')).toBe(stack_size !== undefined);
        expect(configToFormData(file).inserters[0].stack_size).toBe(stack_size);
    });
});

describe('machineIconName', () => {
    it('draws a machine by its prototype, else by its type', () => {
        expect([{ prototype: 'foundry' }, {}, undefined].map(machineIconName)).toEqual(['foundry', 'assembling-machine-3', 'assembling-machine-3']);
    });
});
