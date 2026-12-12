import { describe, expect, it } from 'vitest';
import { BeltConfigSchema, ConfigSchema, InserterConfigSchema, type Config } from 'clock-generator/browser';
import { Option } from 'clock-generator/light';
import { ConfigPaths } from '../../../../clock-generator/dist/config/config-paths.js';
import { readConfigFile, readSavedConfig, serializeConfig } from '../../hooks/usePersistedConfigForm';
import { parseFormConfig } from '../../worker/formConfig';
import type { PastedEntities } from '../../worker/types';
import { applyPaste } from '../pastePreview';
import { decodeShareLink, encodeShareLink, readShareHash } from '../shareLink';
import { checkKeyOf } from '../checkThenGenerate';
import { configKeyOf, generatedForOf, isStale } from '../resultsStaleness';
import { configToFormData, formDataToConfig } from './configMapping';
import { updateBelt, updateSetpoint } from './edits';
import { laneFieldUpdate, type BeltLaneFormData, type ConfigFormData } from './formData';

const SAMPLE_FILES = import.meta.glob('../../../../clock-generator/resources/config-samples/**/*.json', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;
/** The text of a sample, by the path the catalog gives it */
function sampleText(file: string): string {
    const key = Object.keys(SAMPLE_FILES).find(it => file.endsWith(it.replace(/^(\.\.\/)+clock-generator/, '')));
    if (key === undefined) throw new Error(`no sample ${file}`);
    return SAMPLE_FILES[key];
}

/** A configuration file as the page reads it, then the worker's 'config-file' */
function configFile(text: string): Config {
    const result = parseFormConfig(ConfigSchema, readConfigFile(text));
    if (!result.success) throw new Error(result.error.message);
    return result.data as Config;
}
const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;
/** The build a configuration holds: without the format, which is of the file or link */
const unmarked = (value: unknown) => { const { format: _format, ...build } = plain(value) as Record<string, unknown>; void _format; return build; };
/** Every path at which two JSON values differ */
function differences(a: unknown, b: unknown, path = ''): string[] {
    if (JSON.stringify(a) === JSON.stringify(b)) return [];
    if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
        const keys = Array.isArray(a) ? [...Array(Math.max(a.length, (b as unknown[]).length)).keys()].map(String)
            : [...new Set([...Object.keys(a), ...Object.keys(b as object)])];
        return keys.flatMap(key => differences((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key], `${path}/${key}`));
    }
    return [path];
}
/**
 * What the form writes that a sample's file does not state, before the lane fields were added: an inserter's number and
 * its pickup length, an empty list of chests, and a chest's filter it fills in
 */
const WRITTEN_BEFORE = [/^\/inserters\/\d+\/id$/, /^\/inserters\/\d+\/source\/pickup_length$/, /^\/chests$/, /^\/chests\/\d+\/item_filter$/];

async function throughShareLink(config: Config): Promise<Config> {
    const link = await encodeShareLink({ name: 'build', config }, 'https://example.invalid/');
    const hash = readShareHash(new URL(link).hash);
    if (hash.kind !== 'link') throw new Error('no link');
    const decoded = await decodeShareLink(hash);
    if (decoded.kind !== 'build') throw new Error(decoded.problem);
    return configFile(JSON.stringify(decoded.config));
}
const throughSave = (form: ConfigFormData) => formDataToConfig(readSavedConfig(serializeConfig(form)) as ConfigFormData);

describe('nothing is written that the user did not state', () => {
    const samples = Object.entries(ConfigPaths) as [string, string][];

    it('has 40 registered samples', () => {
        expect(samples).toHaveLength(40);
    });

    it.each(samples)('%s: through the form, a share link and a saved build, only what the form wrote before, and nothing under belts', async (_name, file) => {
        const text = sampleText(file);
        const stated = unmarked(JSON.parse(text));
        const form = configToFormData(configFile(text), 'sample');
        for (const after of [formDataToConfig(form), await throughShareLink(formDataToConfig(form)), throughSave(form)]) {
            const found = differences(stated, unmarked(after));
            expect(found.filter(path => !WRITTEN_BEFORE.some(pattern => pattern.test(path)))).toEqual([]);
            expect(plain(after.belts)).toEqual((stated as Config).belts);
        }
    });
});

describe('each lane fact round-trips', () => {
    const automation = sampleText(ConfigPaths.AUTOMATION_SCIENCE_240);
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
        const lane = { ingredient: 'iron-gear-wheel', stack_size: 4, ...(lane_end && { lane_end }), supply_tiles: 11,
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
        const lane = { ingredient: 'iron-plate', stack_size: 4 };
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
        const form = configToFormData(configFile(sampleText(ConfigPaths.AUTOMATION_SCIENCE_240)));
        const generated = generatedForOf(formDataToConfig(form));
        const edited = formDataToConfig({ ...form, belts: [{ ...form.belts[0], lanes: [edit(form), form.belts[0].lanes[1]!] }, ...form.belts.slice(1)] });
        expect(isStale(generated, configKeyOf(edited))).toBe(true);
        expect(checkKeyOf(edited)).not.toBe(checkKeyOf(formDataToConfig(form)));
    });

    it('goes stale when a belt\'s flow direction is edited', () => {
        const form = configToFormData(configFile(sampleText(ConfigPaths.AUTOMATION_SCIENCE_240)));
        const generated = generatedForOf(formDataToConfig(form));
        expect(isStale(generated, configKeyOf(formDataToConfig({ ...form, belts: [{ ...form.belts[0], flow_direction: 8 }, ...form.belts.slice(1)] })))).toBe(true);
    });
});

describe('belt pickup path positions', () => {
    function formWithPath() {
        const form = configToFormData(ConfigSchema.parse({
            setpoint: { item: 'iron-gear-wheel', copies: 1, items_per_second: 1 },
            machines: [{ id: 1, recipe: 'iron-gear-wheel', crafting_speed: 1, productivity: 0 }],
            belts: [{ id: 1, type: 'transport-belt', lanes: [
                { ingredient: 'iron-plate', stack_size: 1 }, { ingredient: 'iron-plate', stack_size: 1 },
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

    it('prunes removed lanes in the belt edit, mapper and saved build', () => {
        const { form, index } = formWithPath();
        const [belt, ...otherBelts] = form.belts;
        const lanes: [BeltLaneFormData] = [belt.lanes[0]];
        const stale = { ...form, belts: [{ ...belt, lanes }, ...otherBelts] };
        expect(pickup(updateBelt(form, 0, { lanes }), index)).toHaveProperty('path_position', { 1: 0 });
        expect(formDataToConfig(stale).inserters[index].source).toHaveProperty('path_position', { 1: 0 });
        expect(restored(stale).inserters[index].source).toHaveProperty('path_position', { 1: 0 });
        const row = form.inserters[index];
        form.inserters[index] = { ...row, source: { ...row.source, path_position: { 2: 4.5 } } };
        expect(pickup(updateBelt(form, 0, { lanes }), index)).not.toHaveProperty('path_position');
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
