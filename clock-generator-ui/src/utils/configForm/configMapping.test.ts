import { itemRef as fixtureItem, ChestType, Option } from "clock-generator/light";
import { describe, expect, it } from 'vitest';
import { ConfigSchema, planRepeatedUnitConversion, type Config, BeltConfigSchema, InserterConfigSchema, FactorioDataService } from 'clock-generator/browser';
import { build, inserter } from '@/test/fixtures';
import { parseFormConfig, readConfigFile } from '@/utils/configForm/formConfig';
import { configToFormData, formDataToConfig } from './configMapping';
import { createDefaultConfig, laneFieldUpdate, machineIconName, type ConfigFormData } from './formData';
import { applyRepeatedUnitConversion } from './repeatedUnitConversion';
import { readSavedConfig, serializeConfig } from '@/features/configuration/build/savedBuild';
import { encodeShareLink } from '@/test/shareLink';
import { decodeShareLink, readShareHash } from '@/utils/shareLink';
import frontEndSample from 'clock-generator/resources/config-samples/intermediates/electronic-circuit/electronic-circuit-2-front-straight-end.json';
import drillBeltSample from 'clock-generator/resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt.json';
import type { PastedEntities } from '@/worker/types';
import { applyPaste } from '@/utils/pastePreview';
import { checkKeyOf } from '@/utils/checkThenGenerate';
import { configKeyOf, generatedForOf, isStale } from '@/utils/resultsStaleness';
import { removeChest, removeMachine, reorderChests, reorderMachines, updateDrill } from './edits';
import { patchMachine, updateMachine, updateSetpoint } from '@/features/configuration/editor';
import automation from 'clock-generator/resources/config-samples/science/automation/automation-240.json?raw';
import data from 'clock-generator/resources/data-filtered.json?raw';
import exact from 'clock-generator/resources/config-samples/recycling/iron-ore/iron-ore-voider-400-exact-speed.json';
import overbeaconed from 'clock-generator/resources/config-samples/recycling/iron-ore/iron-ore-voider-400-overbeaconed.json';
import { describeConfigEdit, removalMessage } from '@/utils/undoSnapshot';
import { buildChangesOf } from '@/utils/buildChanges';

const imported = {
    setpoint: { item: fixtureItem("electronic-circuit"), items_per_second: 10, copies: 1 },
    machines: [
        { id: 1, recipe: { name: 'copper-cable', quality: 'normal' as const }, productivity: 0, crafting_speed: 2 },
        { id: 2, recipe: { name: 'electronic-circuit', quality: 'normal' as const }, productivity: 50, crafting_speed: 2, type: 'machine' },
    ],
    inserters: [
        { source: { type: 'machine', id: 1 }, sink: { type: 'machine', id: 2 }, stack_size: 16 },
        {
            id: 5,
            source: { type: 'belt', id: 1, near_lane: 2, pickup_length: 0.5, pickup_layout: 'side-entrance' },
            sink: { type: 'machine', id: 2 },
            stack_size: 16,
            filters: [fixtureItem("iron-plate")],
            overrides: { enable_control: { mode: 'CLOCKED', ranges: [{ start: 0, end: 10 }], window_cycle_ticks: 60 } },
        },
    ],
    belts: [
        { id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: fixtureItem("iron-plate"), stack_size: 4 }, { ingredient: null, stack_size: 4 }] },
        { id: 2, type: 'turbo-transport-belt', strategy: 'export', lanes: [{ ingredient: fixtureItem("electronic-circuit"), stack_size: 4, consumption_per_second: 5 }, { ingredient: fixtureItem("electronic-circuit"), stack_size: 4 }] },
    ],
    chests: [
        { type: ChestType.BUFFER_CHEST, id: 1, storage_size: 2, item_filter: fixtureItem("copper-plate") },
        { type: ChestType.INFINITY_CHEST, id: 2, item_filter: [{ item_name: fixtureItem("copper-plate"), request_count: 50 }] },
    ],
    drills: {
        configs: [{
            id: 1, type: 'electric-mining-drill', mined_item_name: fixtureItem("iron-ore"), speed_bonus: 0, productivity: 20, target: { type: 'machine', id: 1 },
            overrides: { enable_control: { mode: 'ALWAYS' } },
        }],
    },
    overrides: { terminal_swing_count: 6 },
} as unknown as Config;

/** `imported` with these fields in place of its own */
const importedWith = (fields: Record<string, unknown>) => ({ ...imported, ...fields }) as unknown as Config;

it('keeps a qualified blacklist and recipe quality through save and reopen', () => {
    const config = importedWith({
        machines: imported.machines.map(machine => ({ ...machine, recipe: { ...machine.recipe, quality: 'uncommon' } })),
        inserters: imported.inserters.map(arm => arm.id === 5
            ? { ...arm, filters: [fixtureItem("iron-plate", "uncommon"), fixtureItem("copper-plate")], filter_mode: 'blacklist' }
            : arm),
    });
    const saved = JSON.stringify(configToFormData(config));
    const reopened = formDataToConfig(readSavedConfig(saved)!);
    expect(reopened.machines[0].recipe.quality).toBe('uncommon');
    expect(reopened.inserters[1]).toMatchObject({
        filters: [fixtureItem("iron-plate", "uncommon"), fixtureItem("copper-plate")], filter_mode: 'blacklist',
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
            setpoint: { item: fixtureItem("iron-gear-wheel"), items_per_second: rate, copies: 0.5 },
            machines: Array.from({ length: 6 }, (_, i) => ({ id: i + 1, recipe: { name: i < 4 ? 'iron-gear-wheel' : 'copper-cable', quality: 'normal' as const }, crafting_speed: 1, productivity: 0 })),
            belts: [
                { id: 1, type: 'transport-belt', lanes: [{ ingredient: fixtureItem("iron-plate"), stack_size: 1 }, { ingredient: fixtureItem("copper-plate"), stack_size: 1 }] },
                { id: 2, type: 'transport-belt', lanes: [{ ingredient: fixtureItem("iron-gear-wheel"), stack_size: 1 }, { ingredient: fixtureItem("copper-cable"), stack_size: 1 }] },
            ],
            inserters: Array.from({ length: 6 }, (_, i) => [
                { id: i * 2 + 1, source: { type: 'belt', id: 1, near_lane: i < 4 ? 1 : 2 }, sink: { type: 'machine', id: i + 1 },
                    overrides: { enable_control: { mode: 'ALWAYS' } }, filters: [fixtureItem(i < 4 ? 'iron-plate' : 'copper-plate')] },
                { id: i * 2 + 2, source: { type: 'machine', id: i + 1 }, sink: { type: 'belt', id: 2 }, filters: [fixtureItem(i < 4 ? 'iron-gear-wheel' : 'copper-cable')] },
            ]).flat(), chests: [], overrides: { kick_start_items: 0 },
        } as Config);
        const before = structuredClone(form), plan = planRepeatedUnitConversion(formDataToConfig(form));
        expect(plan.kind).toBe('available');
        if (plan.kind !== 'available') return;
        const next = applyRepeatedUnitConversion(form, plan)!;
        expect(next.machines.map(it => [it._uuid, it.id])).toEqual([0, 1, 4].map((index, i) => [form.machines[index]._uuid, i + 1]));
        expect(next.inserters[0].overrides).toEqual({ enable_control: { mode: 'ALWAYS' } });
        expect(next.inserters[4].source).toEqual({ ...form.inserters[8].source, id: 1 });
        expect(next.inserters[4].sink.id).toBe(3);
        expect(next.setpoint).toEqual({ ...form.setpoint, copies: 1 });
        expect(formDataToConfig(next)).toEqual(plan.candidate);
        const corrupted = structuredClone(plan);
        corrupted.candidate.machines[0].recipe = { name: 'electronic-circuit', quality: 'normal' as const };
        expect(applyRepeatedUnitConversion(form, corrupted)).toBeNull();
        const incorrect_map = structuredClone(plan);
        incorrect_map.retained.machines[2].sourceIndex = 5;
        expect(applyRepeatedUnitConversion(form, incorrect_map)).toBeNull();
        expect(applyRepeatedUnitConversion({ ...form, setpoint: { ...form.setpoint, items_per_second: 5 } }, plan)).toBeNull();
        expect(form).toEqual(before);
    });

    it('leaves out the inserters that fill the input belt from chests, with their chests', () => {
        const form = configToFormData({
            setpoint: { item: fixtureItem("iron-gear-wheel"), items_per_second: 2, copies: 1 },
            machines: Array.from({ length: 4 }, (_, i) => ({ id: i + 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, crafting_speed: 1, productivity: 0 })),
            belts: [
                { id: 1, type: 'transport-belt', lanes: [{ ingredient: fixtureItem("iron-plate"), stack_size: 1, lane_end: { kind: 'dead_end' } }, { ingredient: null, stack_size: 1 }] },
                { id: 2, type: 'transport-belt', lanes: [{ ingredient: fixtureItem("iron-gear-wheel"), stack_size: 1 }, { ingredient: fixtureItem("iron-gear-wheel"), stack_size: 1 }] },
            ],
            chests: [
                { type: ChestType.INFINITY_CHEST, id: 1, item_filter: [{ item_name: fixtureItem("iron-plate"), request_count: 100 }] },
                { type: ChestType.INFINITY_CHEST, id: 2, item_filter: [{ item_name: fixtureItem("iron-plate"), request_count: 100 }] },
            ],
            inserters: [
                { id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'belt', id: 1 }, filters: [fixtureItem("iron-plate")] },
                { id: 2, source: { type: 'chest', id: 2 }, sink: { type: 'belt', id: 1 }, filters: [fixtureItem("iron-plate")] },
                ...Array.from({ length: 4 }, (_, i) => [
                    { id: 2 * i + 3, source: { type: 'belt' as const, id: 1 }, sink: { type: 'machine' as const, id: i + 1 }, filters: [fixtureItem("iron-plate")] },
                    { id: 2 * i + 4, source: { type: 'machine' as const, id: i + 1 }, sink: { type: 'belt' as const, id: 2 }, filters: [fixtureItem("iron-gear-wheel")] },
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
        fallbacks: [{ inserter: 5, copy: 2, entity: 30, rule: 'graph-refused', cause: 'copies-mismatch', reason: 'The lines are refused.' }],
    };
    const fallbacks = { fallbacks: [{ inserter: 5, copy: 1, entity: null, rule: 'drop-no-rule', reason: 'No rule places this drop.' }] };
    // the second inserter drops electronic circuits onto belt 2, with the mark the import gives a side-loading drop
    const withLines = (section: object) => importedWith({
        output_lines: section,
        machines: imported.machines.map(({ id, recipe, productivity, crafting_speed }) => ({ id, recipe, productivity, crafting_speed })),
        inserters: [imported.inserters[0], { ...imported.inserters[1], source: { type: 'machine', id: 2 }, sink: { type: 'belt', id: 2, drop_capture: mark } }],
    });

    it('keeps explicit metadata through validation, saved builds and links', async () => {
        for (const [, section] of [['the full form', output_lines], ['fallbacks alone', fallbacks]] as const) {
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
        }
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

    it('keeps the output belt through validation, the form, saved builds and links', async () => {
        const parsed = ConfigSchema.safeParse(config);
        expect(parsed.error?.issues ?? []).toEqual([]);
        expect(parsed.data!.output_belt).toEqual(output_belt);
        expect(parseFormConfig(ConfigSchema, config).data!.output_belt).toEqual(output_belt);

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

    it('keeps the research block through validation, the form, saved builds and links', async () => {
        const parsed = ConfigSchema.safeParse(config);
        expect(parsed.error?.issues ?? []).toEqual([]);
        expect(parsed.data!.research).toEqual(research);
        expect(parseFormConfig(ConfigSchema, config).data!.research).toEqual(research);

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
    it('assigns unique row UUIDs and numbers imported inserters missing IDs', () => {
        const form = configToFormData(imported);
        const uuids = [...form.machines, ...form.inserters, ...form.belts, ...form.chests, ...form.drills!.configs].map((it) => it._uuid);
        expect(new Set(uuids).size).toBe(uuids.length);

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
        expect(configToFormData(importedWith({ chests: [{ id: 1, item_filter: fixtureItem('copper-plate') }] })).chests).toEqual([
            { type: ChestType.BUFFER_CHEST, id: 1, _uuid: expect.any(String), storage_size: 1, item_filter: fixtureItem("copper-plate") },
        ]);
    });

    it('imports an infinity chest without item_filter as empty while preserving removal disabled through a round trip', () => {
        const raw = {
            setpoint: { item: fixtureItem("iron-gear-wheel"), items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
            inserters: [{ id: 1, source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 }, stack_size: 1, filters: [fixtureItem("iron-gear-wheel")] }],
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

    it('keeps the ALWAYS rule of an inserter', () => {
        const config = formDataToConfig(build({ inserters: [inserter(1, { overrides: { enable_control: { mode: 'ALWAYS' } } })] }));
        expect(config.inserters[0].overrides).toEqual({ enable_control: { mode: 'ALWAYS' } });
    });
});

describe('what goes through the form and back as the config gave it', () => {
    const at = { position: { x: 2.5, y: -1.5 } };
    const mark = { status: 'side-loaded', tiles: 3 };
    // `inForm`: the form holds it as the config gave it, too
    it('preserves fields with no corresponding editor', () => {
        const cases: [what: string, fields: Record<string, unknown>, kept: (config: Config | ConfigFormData) => unknown, inForm: boolean][] = [
            ['a machine\'s prototype and qualities and a buffer chest\'s prototype', {
                machines: [{ id: 1, recipe: { name: 'iron-plate', quality: 'normal' as const }, productivity: 0, crafting_speed: 2, prototype: 'electric-furnace', quality: 'legendary' }],
                chests: [{ type: ChestType.BUFFER_CHEST, id: 1, storage_size: 2, item_filter: fixtureItem("copper-plate"), prototype: 'steel-chest' }],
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
                        { ingredient: fixtureItem("iron-plate"), stack_size: 4, supply_rate: 88, lane_end: { kind: 'dead_end' }, sharing: 'per_copy' },
                        { ingredient: fixtureItem("copper-plate"), stack_size: 4, lane_end: { kind: 'unknown' } },
                    ] },
                    { id: 2, type: 'turbo-transport-belt', strategy: 'export', lanes: [
                        { ingredient: fixtureItem("electronic-circuit"), stack_size: 4, consumption_per_second: 5, sharing: 'shared' },
                        { ingredient: fixtureItem("electronic-circuit"), stack_size: 4, sharing: 'shared' },
                    ] },
                ],
            }, c => c.belts.map(belt => [belt.flow_direction, belt.lanes]), true],
            ['cars, tanks, cargo wagons and rocket silos', {
                chests: [
                    { id: 1, type: ChestType.CAR, slot_filters: [{ slot: 1, item: 'iron-plate' }], contents: [{ slot: 2, item: fixtureItem("coal"), count: 50 }] },
                    { id: 2, type: ChestType.TANK },
                    { id: 3, type: ChestType.CARGO_WAGON, quality: 'legendary' },
                    { id: 4, type: ChestType.ROCKET_SILO, recipe_quality: 'rare', crafting_speed: 2, contents: [{ item: 'iron-plate', count: 100 }] },
                ],
            }, c => c.chests, false],
        ];
        for (const [, fields, kept, in_form] of cases) {
            const config = importedWith(fields), expected = structuredClone(kept(config)), form = configToFormData(config);
            if (in_form) expect(kept(form)).toEqual(expected);
            expect(kept(formDataToConfig(form))).toEqual(expected);
        }
    });
});

describe('the window settings that have no field on the page', () => {
    const windows = { mode: 'CLOCKED', ranges: [{ start: 1, end: 10 }], window_cycle_ticks: 120 };
    const captured = { ...windows, decider_build_order: 0, latency_ticks: 1 };
    const into_chest = { ...imported.drills!.configs[0], target: { type: 'chest', id: 1 } };
    const fileWith = (enable_control: object, drills: object[]) => importedWith({
        inserters: [{ ...imported.inserters[1], overrides: { enable_control } }], drills: { configs: drills } });
    const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;
    const throughForm = (config: Config) => plain(formDataToConfig(configToFormData(config))) as Config;

    it('stay from file to form to file, and are not added to a file without them', () => {
        const drill = (id: number, overrides?: object) => ({ ...into_chest, id, overrides });
        const files = [
            fileWith(captured, [drill(1, { extra_window_ticks: 3 }), drill(2, { enable_control: captured, extra_window_ticks: 0 })]),
            fileWith(windows, [drill(1), drill(2, { enable_control: windows })]),
        ];
        for (const file of files) {
            const back = throughForm(file);
            expect(back.inserters[0].overrides).toStrictEqual(file.inserters[0].overrides);
            expect(back.drills!.configs.map(row => row.overrides)).toStrictEqual(file.drills!.configs.map(row => row.overrides));
        }
    });

    it('keep the extra ticks of a drill through other edits and a move to a machine and back', () => {
        const form = configToFormData(fileWith(windows, [{ ...into_chest, overrides: { extra_window_ticks: 3 } }]));
        const moved = updateDrill(updateDrill(form, 0, { productivity: 20 }), 0, { target: { type: 'machine', id: 1 } });
        const back = updateDrill(moved, 0, { target: { type: 'chest', id: 1 } });
        expect(formDataToConfig(back).drills!.configs[0]).toMatchObject({ productivity: 20, target: { type: 'chest', id: 1 }, overrides: { extra_window_ticks: 3 } });
    });

    it('stay on a drill into a belt, which Check refuses', () => {
        const file = structuredClone(drillBeltSample) as unknown as Config;
        expect(ConfigSchema.safeParse(throughForm(file)).success).toBe(true);
        file.drills!.configs[0].overrides = { extra_window_ticks: 3 };
        const back = throughForm(file);
        expect(back.drills!.configs[0].overrides).toStrictEqual({ extra_window_ticks: 3 });
        expect(ConfigSchema.safeParse(back).error?.issues.map(issue => issue.message)).toEqual(['A drill that feeds a belt can only use the Always on override.']);
    });
});

describe('a lane edited in the form', () => {
    it('drops its lane end when it gets a consumption rate, which states what leaves the end of an export lane', () => {
        const lane = { ingredient: fixtureItem("iron-plate"), stack_size: 4, lane_end: { kind: 'dead_end' as const }, sharing: 'per_copy' as const };
        expect(laneFieldUpdate(lane, 'consumption_per_second', 5)).toEqual({ ingredient: fixtureItem("iron-plate"), stack_size: 4, sharing: 'per_copy', consumption_per_second: 5 });
        expect(laneFieldUpdate(lane, 'consumption_per_second', undefined)).toEqual({ ...lane, consumption_per_second: undefined });
        expect(laneFieldUpdate(lane, 'stack_size', 2)).toEqual({ ...lane, stack_size: 2 });
    });
});

describe('imported inserter metadata', () => {
    it('preserves bulk type, quality and stack overrides through files', () => {
        for (const stack_size of [undefined, 8, 16]) {
            const form = configToFormData(importedWith({ inserters: [{ ...imported.inserters[0], prototype: 'bulk-inserter', quality: 'normal', stack_size }] }));
            const file = JSON.parse(JSON.stringify(formDataToConfig(form))) as Config;
            expect(file.inserters[0]).toMatchObject({ prototype: 'bulk-inserter', quality: 'normal' });
            expect(file.inserters[0].stack_size).toBe(stack_size);
            expect(Object.hasOwn(file.inserters[0], 'stack_size')).toBe(stack_size !== undefined);
            expect(configToFormData(file).inserters[0].stack_size).toBe(stack_size);
        }
    });
});

describe('machineIconName', () => {
    it('draws a machine by its prototype, else by its type', () => {
        expect([{ prototype: 'foundry' }, {}, undefined].map(machineIconName)).toEqual(['foundry', 'assembling-machine-3', 'assembling-machine-3']);
    });
});

describe('lane facts through edits and persistence', () => {
    /** A configuration file as the page reads it, then the worker's 'config-file' */
    function configFile(text: string): Config {
        const result = parseFormConfig(ConfigSchema, readConfigFile(text));
        if (!result.success) throw new Error(result.error.message);
        return result.data as Config;
    }
    const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;
    async function throughShareLink(config: Config): Promise<Config> {
        const link = await encodeShareLink({ name: 'build', config }, 'https://example.invalid/');
        const hash = readShareHash(new URL(link).hash);
        if (hash.kind !== 'link') throw new Error('no link');
        const decoded = await decodeShareLink(hash);
        if (decoded.kind !== 'build') throw new Error(decoded.problem);
        return configFile(JSON.stringify(decoded.config));
    }
    const throughSave = (form: ConfigFormData) => formDataToConfig(readSavedConfig(serializeConfig(form)) as ConfigFormData);

    describe('each lane fact round-trips', () => {
        /** The example with every lane fact of the form set on belt 1 by the form's own edit */
        function edited(lane_end: { kind: 'dead_end' | 'infinite' | 'unknown' } | undefined): ConfigFormData {
            const form = configToFormData(configFile(automation));
            const belt = form.belts[0];
            let lane = laneFieldUpdate(belt.lanes[0], 'lane_end', lane_end);
            lane = laneFieldUpdate(lane, 'supply_rate', 45);
            lane = laneFieldUpdate(lane, 'sharing', 'per_copy');
            form.belts[0] = { ...belt, flow_direction: 12, lanes: [lane, belt.lanes[1]!] };
            return form;
        }

        it.each([{ kind: 'dead_end' as const }, { kind: 'infinite' as const }, { kind: 'unknown' as const }, undefined])('lane end %o, a supply rate, a sharing and a flow direction, through a file, a saved build, a share link and a paste', async lane_end => {
            const form = edited(lane_end);
            const config = formDataToConfig(form);
            // the sample's supply length and underground entrances stay as the file states them
            const lane = { ingredient: fixtureItem("iron-gear-wheel"), stack_size: 4, ...(lane_end && { lane_end }), supply_tiles: 11,
                underground_entrances: [-7, 1, 10, 19, 28, 37, 46, 55, 64], supply_rate: 45, sharing: 'per_copy' };
            expect(plain(config.belts[0])).toEqual({ id: 1, type: 'turbo-transport-belt', flow_direction: 12, lanes: [lane, plain(config.belts[0].lanes[1])] });
            const file = formDataToConfig(configToFormData(configFile(JSON.stringify(config))));
            const pasted = formDataToConfig(applyPaste(configToFormData(configFile(automation)), { machines: [], drills: [], inserters: [], chests: [],
                belts: config.belts.map(belt => BeltConfigSchema.parse(plain(belt))), guidance: Option.none, suggested_target: Option.none } satisfies PastedEntities,
                { machines: false, drills: false, inserters: false, belts: true, chests: false, target: false }));
            for (const after of [file, throughSave(form), await throughShareLink(config), pasted]) {
                expect(plain(after.belts)).toEqual(plain(config.belts));
            }
        });

        it('takes a stated fact away again, leaving no key', () => {
            const form = edited({ kind: 'infinite' });
            const lane = ['lane_end', 'supply_rate', 'sharing', 'supply_tiles', 'underground_entrances'].reduce((it, field) => laneFieldUpdate(it, field as 'lane_end', undefined), form.belts[0].lanes[0]);
            expect(Object.keys(lane)).toEqual(['ingredient', 'stack_size']);
        });

        it('drops a stated lane end where a consumption rate is set, as the config takes only one, and nothing drops a consumption rate but its own field', () => {
            const lane = { ingredient: fixtureItem("iron-plate"), stack_size: 4 };
            expect(laneFieldUpdate({ ...lane, lane_end: { kind: 'dead_end' } }, 'consumption_per_second', 5)).toEqual({ ...lane, consumption_per_second: 5 });
            expect(laneFieldUpdate({ ...lane, consumption_per_second: 5 }, 'supply_rate', 30)).toEqual({ ...lane, consumption_per_second: 5, supply_rate: 30 });
        });
    });

    describe('a kept result', () => {
        it.each([
            ['a lane end', (form: ConfigFormData) => laneFieldUpdate(form.belts[0].lanes[0], 'lane_end', { kind: 'infinite' })],
            ['a supply rate', (form: ConfigFormData) => laneFieldUpdate(form.belts[0].lanes[0], 'supply_rate', 30)],
            ['a sharing', (form: ConfigFormData) => laneFieldUpdate(form.belts[0].lanes[0], 'sharing', 'per_copy')],
        ])('goes stale when %s is edited, as for any other edit, and so does the check', (_what, edit) => {
            const form = configToFormData(configFile(automation));
            const generated = generatedForOf(formDataToConfig(form));
            const edited = formDataToConfig({ ...form, belts: [{ ...form.belts[0], lanes: [edit(form), form.belts[0].lanes[1]!] }, ...form.belts.slice(1)] });
            expect(isStale(generated, configKeyOf(edited))).toBe(true);
            expect(checkKeyOf(edited)).not.toBe(checkKeyOf(formDataToConfig(form)));
        });

        it('goes stale when a belt\'s flow direction is edited', () => {
            const form = configToFormData(configFile(automation));
            const generated = generatedForOf(formDataToConfig(form));
            expect(isStale(generated, configKeyOf(formDataToConfig({ ...form, belts: [{ ...form.belts[0], flow_direction: 8 }, ...form.belts.slice(1)] })))).toBe(true);
        });
    });

    describe('belt pickup path positions', () => {
        function formWithPath() {
            const form = configToFormData(ConfigSchema.parse({
                setpoint: { item: fixtureItem("iron-gear-wheel"), copies: 1, items_per_second: 1 },
                machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
                belts: [{ id: 1, type: 'transport-belt', lanes: [
                    { ingredient: fixtureItem("iron-plate"), stack_size: 1 }, { ingredient: fixtureItem("iron-plate"), stack_size: 1 },
                ] }],
                inserters: [{ id: 1, source: { type: 'belt', id: 1, path_position: { 1: 0, 2: 4.5 } },
                    sink: { type: 'machine', id: 1 } }],
            }));
            return { form, index: 0 };
        }

        const pickup = (form: ConfigFormData, index: number) => form.inserters[index].source;
        const restored = (form: ConfigFormData) => configFile(serializeConfig(form));

        it('keeps the positions at one copy through form mapping and reload', () => {
            const { form, index } = formWithPath();
            expect(formDataToConfig(form).inserters[index].source).toHaveProperty('path_position', { 1: 0, 2: 4.5 });
            const loaded = configToFormData(restored(form));
            expect(pickup(loaded, index)).toHaveProperty('path_position', { 1: 0, 2: 4.5 });
        });

        it('strips positions when copies increase in the edit, mapper and saved build', () => {
            const { form, index } = formWithPath();
            const stale = { ...form, setpoint: { ...form.setpoint, copies: 2 } };
            expect(pickup(updateSetpoint(form, 'copies', 2), index)).not.toHaveProperty('path_position');
            expect(formDataToConfig(stale).inserters[index].source).not.toHaveProperty('path_position');
            expect(JSON.parse(serializeConfig(stale)).inserters[index].source).not.toHaveProperty('path_position');
            expect(restored(stale).setpoint.copies).toBe(2);
        });

        it('strips positions when only inserters are pasted into a build of several copies', () => {
            const { form, index } = formWithPath();
            const current = { ...form, setpoint: { ...form.setpoint, copies: 2 } };
            const incoming = { machines: [], drills: [], inserters: form.inserters.map(row =>
                InserterConfigSchema.parse(row)),
                chests: [], belts: [], guidance: Option.none, suggested_target: Option.none };
            const pasted = applyPaste(current, incoming, { machines: false, drills: false,
                inserters: true, belts: false, chests: false, target: false });
            expect(pickup(pasted, index)).not.toHaveProperty('path_position');
            expect(restored(pasted).setpoint.copies).toBe(2);
        });
    });
});

describe('recycler output and destroyed-item targets', () => {
    FactorioDataService.initialize(JSON.parse(data));

    // one recycler voiding iron ore: four infinity-chest inserters in, a car for its results, two inserters from the car back in
    const recycler_config = ConfigSchema.parse(exact);

    describe('a target that counts the item destroyed, and a recycler\'s result target', () => {
        it('are read from the sample as they are written', () => {
            const form = configToFormData(recycler_config);
            expect(form.setpoint).toEqual({ item: fixtureItem("iron-ore"), items_per_second: 400, copies: 1, counts: 'destroyed' });
            expect(form.machines[0].result_target).toEqual({ type: 'chest', id: 1 });
            expect(form.chests.map(chest => [chest.id, chest.type])).toEqual([[1, 'car'], [2, 'infinity-chest']]);
        });

        it('preserves the recycler samples through import, save and export', () => {
            const cases = [['exact speed', exact], ['overbeaconed', overbeaconed]] satisfies [unknown, unknown, ...unknown[]][];
            for (const [, sample] of cases) {
                const parsed = ConfigSchema.parse(sample);
                const form = configToFormData(parsed);
                expect(formDataToConfig(form)).toEqual(parsed);
                expect(formDataToConfig(readSavedConfig(serializeConfig(form))!)).toEqual(parsed);
                expect(ConfigSchema.parse(formDataToConfig(form))).toEqual(parsed);
                expect(formDataToConfig(form).setpoint.counts).toBe('destroyed');
                expect(formDataToConfig(form).machines[0].result_target).toEqual({ type: 'chest', id: 1 });
            }
        });

        it('leave a config without them as it was: it counts the item made, and its machines have no result target', () => {
            const plain: Config = { setpoint: { item: fixtureItem("iron-plate"), items_per_second: 1, copies: 1 },
                machines: [{ id: 1, recipe: { name: 'iron-plate', quality: 'normal' as const }, crafting_speed: 5, productivity: 0, prototype: 'electric-furnace' }], belts: [], inserters: [], chests: [] };
            const form = configToFormData(plain);
            expect('counts' in form.setpoint).toBe(false);
            expect('result_target' in form.machines[0]).toBe(false);
            expect(formDataToConfig(form)).toEqual(plain);
        });

        it('are edited as other fields are: Counts set, and cleared back to the default', () => {
            const form = configToFormData(recycler_config);
            const made = updateSetpoint(form, 'counts', undefined);
            expect('counts' in made.setpoint).toBe(false);
            expect(updateSetpoint(made, 'counts', 'destroyed').setpoint.counts).toBe('destroyed');
            const own = patchMachine(form, 0, { result_target: undefined });
            expect('result_target' in own.machines[0]).toBe(false);
            expect(patchMachine(own, 0, { result_target: { type: 'chest', id: 2 } }).machines[0].result_target).toEqual({ type: 'chest', id: 2 });
            expect(updateMachine(form, 0, 'crafting_speed', 20).machines[0].result_target).toEqual({ type: 'chest', id: 1 });
        });
    });

    describe('the container a machine puts its results into', () => {
        it('is unset, as a drill\'s target is, when the container is deleted, and kept when another is', () => {
            const form = configToFormData(recycler_config);
            expect(removeChest(form, 0).machines[0].result_target).toEqual({ type: 'chest', id: 0 });
            expect(removeChest(form, 1).machines[0].result_target).toEqual({ type: 'chest', id: 1 });
            expect(removeMachine(configToFormData({ ...recycler_config, machines: [...recycler_config.machines, { ...recycler_config.machines[0], id: 2, result_target: undefined }] }), 1)
                .machines[0].result_target).toEqual({ type: 'chest', id: 1 });
        });

        it('follows the container when the containers are put in another order', () => {
            const form = configToFormData(recycler_config);
            const moved = reorderChests(form, 0, 1);
            expect(moved.chests.map(chest => chest.type)).toEqual(['infinity-chest', 'car']);
            expect(moved.machines[0].result_target).toEqual({ type: 'chest', id: 2 });
        });

        it('is named in the message that says what deleting its container did', () => {
            const form = configToFormData(recycler_config);
            expect(removalMessage(form, 'chests', 0)).toBe('Deleted Car 1. Chest 2 is now 1. Inserters 1–2 have no Source now. Machine 1 has no Direct output target now.');
            expect(removalMessage(form, 'chests', 1)).toBe('Deleted Chest 2. Inserters 3–6 have no Source now.');
        });
    });

    describe('Counts in the messages of an edit and of the changes since the clocks were made', () => {
        const form = configToFormData(recycler_config);
        it('is named when it is the field that changed', () => {
            expect(describeConfigEdit(form, updateSetpoint(form, 'counts', undefined)).message).toBe('Updated Counts.');
            expect(describeConfigEdit(form, updateSetpoint(form, 'counts', undefined)).key).toBe('target:counts');
        });

        it('is listed with the words of its choices', () => {
            const made = formDataToConfig(updateSetpoint(form, 'counts', undefined));
            expect(buildChangesOf(recycler_config, made)).toEqual(['Counts (Items destroyed → Items made)']);
            expect(buildChangesOf(made, recycler_config)).toEqual(['Counts (Items made → Items destroyed)']);
            expect(buildChangesOf(recycler_config, recycler_config)).toEqual([]);
        });

        it('lists a result target that changed as the machine', () => {
            const other = formDataToConfig(patchMachine(form, 0, { result_target: { type: 'chest', id: 2 } }));
            expect(buildChangesOf(recycler_config, other)).toEqual(['Machine 1']);
        });
    });

    describe('a recycler putting its results into another machine', () => {
        const direct = ConfigSchema.parse({...exact, machines: [
            {...exact.machines[0], recipe: fixtureItem('processing-unit-recycling'), result_target: {type: 'machine', id: 2}},
            {id: 2, recipe: { name: 'supercapacitor', quality: 'normal' as const }, crafting_speed: 1, productivity: 50, prototype: 'electromagnetic-plant'},
        ]});
        it('round trips through editing, save, reload and export with the endpoint type intact', () => {
            const form = configToFormData(direct);
            expect(formDataToConfig(form)).toEqual(direct);
            expect(formDataToConfig(readSavedConfig(serializeConfig(form))!)).toEqual(direct);
            expect(ConfigSchema.parse(formDataToConfig(form))).toEqual(direct);
            expect(removeChest(form, 0).machines[0].result_target).toEqual({type: 'machine', id: 2});
            expect(reorderMachines(form, 0, 1).machines[1].result_target).toEqual({type: 'machine', id: 1});
            expect(removeMachine(form, 1).machines[0].result_target).toEqual({type: 'machine', id: 0});
        });
    });
});

it('keeps ground inserter notes out of exported configs and ignores them when opening a config', () => {
    const ground = [{
        entity_number: 8, name: 'stack-inserter', end: 'drop', chained: true,
        position: { x: 2.5, y: -0.5 }, pickup: { x: 1.5, y: -0.5 }, drop: { x: 3.7, y: -0.5 },
    }] as const;
    const form = { ...createDefaultConfig(), _ground_inserters: [...ground] };
    const exported = formDataToConfig(form);
    expect(exported).not.toHaveProperty('_ground_inserters');
    const with_notes = { ...exported, _ground_inserters: ground };
    expect(configToFormData(with_notes)).not.toHaveProperty('_ground_inserters');
});
