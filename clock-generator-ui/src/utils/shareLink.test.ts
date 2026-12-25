import type { ItemRef } from 'clock-generator/light';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigSchema, configFormatMessage, configFormatProblem, type Config } from 'clock-generator/browser';
import { readSavedConfig, serializeConfig } from '@/features/configuration/build/savedBuild';
import { parseFormConfig, readConfigFile } from '@/utils/configForm/formConfig';
import { configToFormData, formDataToConfig } from './configForm/configMapping';
import { beltStrategyUpdate } from './configForm/formData';
import { encodeShareLink, shareLinkData } from '@/test/shareLink';
import { copiesProblem } from './copiesProblem';
import {
    decodeShareLink,
    MAX_JSON_BYTES,
    MAX_LINK_CHARS,
    readShareHash,
    sharedBuildSummary,
} from './shareLink';

const BASE = 'https://clock-generator.example/';

const smallBuild = (): Config => ({
    setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 2.5, copies: 1 },
    machines: [{ id: 1, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, productivity: 0, crafting_speed: 1.25 }],
    inserters: [{ source: { type: 'machine', id: 1 }, sink: { type: 'chest', id: 1 }, stack_size: 16 }],
    belts: [],
    chests: [{ type: 'buffer-chest', id: 1, storage_size: 2, item_filter: { name: "iron-gear-wheel", quality: "normal" } }],
} as unknown as Config);

const bigBuild = (): Config => ({
    setpoint: { item: { name: "electronic-circuit", quality: "normal" }, items_per_second: 30, copies: 4 },
    machines: [
        { id: 1, recipe: { name: 'electronic-circuit', quality: 'normal' as const }, productivity: 0.5, crafting_speed: 2.5 },
        { id: 2, recipe: { name: 'copper-cable', quality: 'normal' as const }, productivity: 0, crafting_speed: 2.5 },
    ],
    drills: {
        configs: [{ id: 1, type: 'electric-mining-drill', mined_item_name: { name: "iron-ore", quality: "normal" }, speed_bonus: 0.5, productivity: 120, target: { type: 'machine', id: 2 } }],
    },
    inserters: [
        {
            source: { type: 'belt', id: 1 },
            sink: { type: 'machine', id: 1 },
            stack_size: 16,
            overrides: {
                enable_control: {
                    mode: 'CONDITIONAL',
                    rules: { operator: 'AND', conditions: [{ left: { type: 'INVENTORY_ITEM', entity: 'sink', item: 'copper-cable' }, operator: '<', right: { type: 'CONSTANT', value: 20 } }] },
                    latch: { release: { operator: 'AND', conditions: [{ left: { type: 'INVENTORY_ITEM', entity: 'sink', item: 'copper-cable' }, operator: '>=', right: { type: 'CONSTANT', value: 40 } }] } },
                },
            },
        },
        { source: { type: 'machine', id: 2 }, sink: { type: 'machine', id: 1 }, stack_size: 12, overrides: { enable_control: { mode: 'CLOCKED', ranges: [{ start: 10, end: 90 }], window_cycle_ticks: 600 } } },
    ],
    belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4 }, { ingredient: null, stack_size: 4 }] }],
    chests: [
        { type: 'buffer-chest', id: 1, storage_size: 2, item_filter: { name: "electronic-circuit", quality: "normal" } },
        { type: 'infinity-chest', id: 2, item_filter: [{ item_name: { name: "copper-plate", quality: "normal" }, request_count: 100 }] },
    ],
    overrides: { terminal_swing_count: 4 },
} as unknown as Config);

/** The `{ version, data }` of a link */
function partsOf(link: string) {
    const read = readShareHash(link.slice(link.indexOf('#')));
    if (read.kind !== 'link') throw new Error(`not a share link: ${link}`);
    return read;
}

/** The `{ version, data }` of a link made for `config` */
const linkTo = async (config: Config, name: string | null = null) => partsOf(await encodeShareLink({ name, config }, BASE));

/** Each inserter's prototype, quality and stack size, only those it has */
const metadataOf = (inserters: Record<string, unknown>[]) => inserters.map(ins =>
    Object.fromEntries(['prototype', 'quality', 'stack_size'].filter(field => Object.hasOwn(ins, field)).map(field => [field, ins[field]])));

afterEach(() => { vi.unstubAllGlobals(); });

describe('share links: round trips', () => {
    it.each<[string, string | null, Config]>([
        ['a small build', null, smallBuild()],
        ['drills, both chest types, a Conditional rule with a latch and a Clocked range', 'Circuits', bigBuild()],
        ['a name with unicode', 'Grüne Schaltkreise ⚙', smallBuild()],
    ])('carries %s', async (_, name, config) => {
        const link = await encodeShareLink({ name, config }, BASE);
        expect(link.startsWith(`${BASE}#build=1.`)).toBe(true);
        // the link carries the format, first
        const decoded = await decodeShareLink(partsOf(link));
        expect(decoded).toEqual({ kind: 'build', name, config: { format: 2, ...config } });
        expect(Object.keys((decoded as { config: object }).config)[0]).toBe('format');
    });

    it('opens a stored link', async () => {
        const stored = `${BASE}#build=1.` + 'lZBLboMwEECvEs3aRAUpXfgCvUMrhBwzwChgk_HQKkU-SLvuMbrLTXqSykCldJnVaH7vjWYGZwYEDU98_Xa4ezad4-tXjbz7-fwABda7hlrQMz'
            + 'SeByOgCwUBZfTkJJVJcEhx4xB7l7VoOHvrEHtQcJ5MT3IBDS4ReohqWQrViFwFtN7VoIv9IclGwgA6jwoGYztyKXuZgWrQuQJGSyPebRvZ15MV'
            + 'el0aDwosm0bItVUYERN6XxxiqYBcQBbkVRr8xHaxySVZ_04Ctd4TFQRyp5sB22GQ27YYe6oCvSPo_DEZjthLopdqHV5N2_pxahrk7B8lQTybFj'
            + 'dMsT6vaqgX5DtfEcsYfwE';
        expect(await decodeShareLink(partsOf(stored))).toEqual({ kind: 'build', name: 'Grüne Zahnräder ⚙', config: { format: 2, ...smallBuild() } });
    });

    it('opens a link the page made before it stopped making them', async () => {
        // made from a sample build by commit 89da76b22: never make this text again, it stands for the links people have
        const made = `${BASE}#build=1.` + 'lVLRbqMwEPyV0z6bCCdHLvVv9PEUIcds6CpmzdlL1VzEv58MtAq9trrjBRnP7MywcwO2HYKBRwmM306R3CWBAhf4TC2YG5xD7KyA2SpIKH0glv'
            + 'yZBLv8Xugp04uJDgp-DdaTXMEAZ7aHUU2EVPcY64QucANGb8ss1BMmMLtRQWfdE3E-_bwBZYSCiI56_C-lPoZmcELP00WVRaI9C3Fbpx6xAfOg'
            + 'N4cf1YSUINc8H9Cjk0iuOA-RrcPVcI8tcmPjFRT0IZFQ4OzpBUxRlbtNpeAKptDl_mFTjeNRAXHCKBhXYVIYopvCLKJLYlAzYlSQiC93gBN6eb'
            + '1V06luKKKbDRzGdYYk1l2KV-lPE0ywOtFvBKP3HyXS7xIpuFPV2xwwe1mFWzzIEE-hkGg59SFKsSTw9m2x3EZsCOce_fNW701_H9V6Dg_ev4cc'
            + 's0v3hGmyeVTQRPI-ZdG53R-5f2tBR0zcFhMHFHTE2NS5w_XseO38M8-5bvUp8JDA6GqzK5fW3fXzUJa63JTzo_Vuq0BsbFG-rMnfK9t_tbL8N8'
            + 'bxDw';
        const config = {
            setpoint: { item: { name: 'stone-brick', quality: 'normal' }, items_per_second: 120, copies: 3 },
            machines: [{ id: 1, recipe: { name: 'stone-brick', quality: 'normal' }, productivity: 50, crafting_speed: 91.875, prototype: 'electric-furnace', quality: 'legendary', position: { x: -503.5, y: -1069.5 } }],
            inserters: [{ id: 1, source: { type: 'machine', id: 1 }, sink: { type: 'belt', id: 1, belt_direction: 8 }, prototype: 'stack-inserter', quality: 'legendary', stack_size: 16, position: { x: -501.5, y: -1069.5 }, direction: 12 }],
            belts: [{ id: 1, type: 'turbo-transport-belt', lanes: [{ ingredient: { name: 'stone-brick', quality: 'normal' }, stack_size: 4 }, { ingredient: null, stack_size: 4 }] }],
            chests: [],
            drills: { configs: [{ id: 1, type: 'electric-mining-drill', mined_item_name: { name: 'stone', quality: 'normal' }, speed_bonus: 15.3075, productivity: 80010.00000001132, target: { type: 'machine', id: 1 }, position: { x: -506.5, y: -1069.5 }, direction: 4 }] },
        };
        const decoded = await decodeShareLink(partsOf(made));
        expect(decoded).toEqual({ kind: 'build', name: 'Stone bricks', config: { format: 2, ...config } });
        // checked as the page checks it before it asks to open the build
        const file = readConfigFile(JSON.stringify((decoded as { config: unknown }).config));
        expect(configFormatProblem(file)).toBeNull();
        expect(ConfigSchema.safeParse(file).success).toBe(true);
        expect(formDataToConfig(configToFormData(parseFormConfig(ConfigSchema, file).data!))).toEqual(config);
    });

    it('reads a name that is not text as none', async () => {
        const data = await shareLinkData(JSON.stringify({ name: 5, config: smallBuild() }));
        expect(await decodeShareLink({ version: '1', data })).toMatchObject({ kind: 'build', name: null });
    });
});

describe('share links: size', () => {
    it('refuses a link that inflates past the limit, without inflating it all', async () => {
        const data = await shareLinkData(JSON.stringify({ name: null, config: { padding: ' '.repeat(2_000_000) } }));
        const read = vi.spyOn(ReadableStreamDefaultReader.prototype, 'read');
        expect(await decodeShareLink({ version: '1', data })).toEqual({ kind: 'problem', problem: 'too-big' });
        // stopped near MAX_JSON_BYTES: the chunks read add up to a little over it, not to 2 MB
        const chunks = await Promise.all(read.mock.results.map((result) => result.value as Promise<ReadableStreamReadResult<Uint8Array>>));
        const counted = chunks.reduce((sum, chunk) => sum + (chunk.value?.byteLength ?? 0), 0);
        expect(counted).toBeGreaterThan(MAX_JSON_BYTES);
        expect(counted).toBeLessThan(MAX_JSON_BYTES + 200_000);
    });

    it('refuses data over the longest link', async () => {
        expect(await decodeShareLink({ version: '1', data: 'A'.repeat(MAX_LINK_CHARS + 1) })).toEqual({ kind: 'problem', problem: 'too-big' });
    });
});

describe('share links: versions and broken data', () => {
    const broken = { kind: 'problem', problem: 'broken' };
    const deflated = (...texts: string[]) => () => Promise.all(texts.map(shareLinkData));

    it('tells a newer version from a broken one', async () => {
        const { data } = await linkTo(smallBuild());
        expect(await decodeShareLink({ version: '9', data })).toEqual({ kind: 'problem', problem: 'newer-version' });
        for (const version of ['0', '-1', '1.5', 'abc', '', '01']) expect(await decodeShareLink({ version, data })).toEqual(broken);
    });

    it.each<[string, () => string[] | Promise<string[]>]>([
        ['a link cut short', async () => [(await linkTo(bigBuild())).data.slice(0, -12)]],
        ['characters outside base64url, and nothing at all', () => ['@@@', 'abc=', 'a+b/', '']],
        ['base64url that is not deflate', () => [btoa('{"name":null}').replace(/=+$/, '')]],
        ['deflated text that is not JSON', deflated('not json at all')],
        ['JSON without a build', deflated('{"name":"x"}', '{"name":"x","config":3}', '{"config":null}', '{"config":[]}', '[1]', '"text"')],
    ])('refuses %s', async (_, datas) => {
        for (const data of await datas()) expect(await decodeShareLink({ version: '1', data })).toEqual(broken);
    });
});

describe('readShareHash', () => {
    it('reads only #build=<version>.<data>', () => {
        for (const hash of ['', '#', '#other=1']) expect(readShareHash(hash)).toEqual({ kind: 'none' });
        expect(readShareHash('#build=')).toEqual({ kind: 'link', version: '', data: '' });
        expect(readShareHash('#build=1.abc')).toEqual({ kind: 'link', version: '1', data: 'abc' });
        expect(readShareHash('#build=12.abc')).toEqual({ kind: 'link', version: '12', data: 'abc' });
    });
});

describe('share links: older browsers', () => {
    it('says so when opening without CompressionStream', async () => {
        const link = await linkTo(smallBuild());
        vi.stubGlobal('CompressionStream', undefined);
        expect(await decodeShareLink(link)).toEqual({ kind: 'problem', problem: 'unsupported' });
    });
});

describe('sharedBuildSummary', () => {
    it('says the target and what the build holds, leaving out what it has none of', () => {
        const label = (item: ItemRef) => item.name === 'iron-gear-wheel' ? 'Iron gear wheel' : item.name;
        expect(sharedBuildSummary(smallBuild(), label)).toBe('Iron gear wheel at 2.5/s · 1 copy · 1 machine, 1 inserter, 1 chest');
        expect(sharedBuildSummary(bigBuild(), item => item.name)).toBe('Electronic circuit at 30/s · 4 copies · 2 machines, 1 drill, 2 inserters, 1 belt, 2 chests');
        expect(sharedBuildSummary(smallBuild(), label, { withItem: false })).toBe('2.5/s · 1 copy · 1 machine, 1 inserter, 1 chest');
    });
});

describe('shared builds through the real file and worker boundary', () => {
    it('refuses a format 1 build stored in a share link', async () => {
        const config = { ...smallBuild(), format: 1 };
        const data = await shareLinkData(JSON.stringify({ name: 'Old build', config }));
        const decoded = await decodeShareLink({ version: '1', data });
        expect(decoded.kind).toBe('build');
        if (decoded.kind !== 'build') return;
        const problem = configFormatProblem(readConfigFile(JSON.stringify(decoded.config)));
        expect(problem).toBe('old');
        expect(problem && configFormatMessage(problem)).toContain('before 0.34.0');
    });

    it('opens a format 2 build with its selected quality', async () => {
        const build = {
            format: 2, setpoint: { item: { name: 'iron-gear-wheel', quality: 'uncommon' }, copies: 1, items_per_second: 1 },
            belts: [], machines: [], inserters: [],
        };
        const data = await shareLinkData(JSON.stringify({ name: 'Qualified gear', config: build }));
        const decoded = await decodeShareLink({ version: '1', data });
        expect(decoded.kind).toBe('build');
        if (decoded.kind !== 'build') return;
        const config = readConfigFile(JSON.stringify(decoded.config));
        expect(configFormatProblem(config)).toBeNull();
        expect(ConfigSchema.parse(config).setpoint.item).toEqual(build.setpoint.item);
    });

    it('restores a draft with an unset item and refuses it at generation validation', () => {
        const config = {
            setpoint: { item: null, copies: 1, items_per_second: 1 },
            belts: [], machines: [], inserters: [],
        };
        const parsed = parseFormConfig(ConfigSchema, config);
        expect(parsed.success).toBe(true);
        expect(parsed.data?.setpoint.item).toBeNull();
        expect(ConfigSchema.safeParse(config).success).toBe(false);
    });

    it.each([0.0625, 0.0001, 1 / 3])('preserves Copies %s and inserter metadata', async copies => {
        const config = smallBuild();
        config.setpoint.copies = copies;
        config.inserters = [
            { prototype: 'bulk-inserter', quality: 'normal' },
            { prototype: 'fast-inserter', quality: 'normal' },
            { prototype: 'bulk-inserter', quality: 'normal', stack_size: 8 },
            { prototype: 'bulk-inserter', quality: 'normal', stack_size: 16 },
            { stack_size: 16 },
            {},
        ].map(metadata => ({ ...config.inserters[0], stack_size: undefined, ...metadata })) as Config['inserters'];
        const original = JSON.stringify(config);
        const decoded = await decodeShareLink(await linkTo(config, 'Fractional build'));
        if (decoded.kind !== 'build') throw new Error(`Expected a decoded build, not ${decoded.problem}`);
        const file = readConfigFile(JSON.stringify(decoded.config));
        const parsed = parseFormConfig(ConfigSchema, file);
        expect(parsed.success).toBe(true);
        expect(ConfigSchema.safeParse(file).success).toBe(copiesProblem(copies) === null);
        const exported = JSON.parse(JSON.stringify(formDataToConfig(configToFormData(parsed.data!))));
        expect(exported.setpoint.copies).toBe(copies);
        // Metadata is independent of the Copies refinement; keep its full presence/value matrix once.
        if (copies === 0.0625) expect(metadataOf(exported.inserters)).toStrictEqual(metadataOf(JSON.parse(original).inserters));
        expect(JSON.stringify(config)).toBe(original);
    });

    it('keeps the lane facts and the way a belt moves when the build is opened, edited elsewhere, saved and shared again', async () => {
        const lanes = [
            { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, supply_rate: 120.7, lane_end: { kind: 'dead_end' }, sharing: 'per_copy' },
            { ingredient: { name: "copper-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: 'infinite' } },
        ];
        // what leaves the end of an export lane is its consumption: it states no lane end beside it
        const export_lane = { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, consumption_per_second: 5, sharing: 'shared' };
        const second_lane = { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, sharing: 'shared' };
        const build = smallBuild();
        const config = { ...build, inserters: [{ source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 16 }, ...build.inserters],
            belts: [
                { id: 1, type: 'turbo-transport-belt', flow_direction: 12, lanes },
                { id: 2, type: 'turbo-transport-belt', strategy: 'export', lanes: [export_lane, second_lane] },
            ] } as unknown as Config;
        /** The form of a link as the site opens it: decoded, read as a file, checked against the config schema at the worker boundary */
        const open = async (link: { version: string; data: string }) => {
            const decoded = await decodeShareLink(link);
            if (decoded.kind !== 'build') throw new Error(`Expected a decoded build, not ${decoded.problem}`);
            const file = readConfigFile(JSON.stringify(decoded.config));
            expect(ConfigSchema.safeParse(file).success).toBe(true);
            const parsed = parseFormConfig(ConfigSchema, file);
            expect(parsed.success).toBe(true);
            return configToFormData(parsed.data!);
        };
        const form = await open(await linkTo(config, 'Lanes'));
        // another field edited, and the export belt switched to normal, which drops its consumption only
        const edited = { ...form, machines: form.machines.map(machine => ({ ...machine, crafting_speed: 3 })),
            belts: form.belts.map(belt => belt.strategy === 'export' ? { ...belt, ...beltStrategyUpdate(belt, 'normal') } : belt) };
        const saved = readSavedConfig(serializeConfig(edited));
        expect(saved).not.toBeNull();
        const reopened = formDataToConfig(await open(await linkTo(formDataToConfig(saved!), 'Lanes')));
        const { consumption_per_second: _c, ...normal_lane } = export_lane;
        void _c;
        expect(reopened.belts.map(belt => belt.lanes)).toEqual([lanes, [normal_lane, second_lane]]);
        expect(reopened.belts.map(belt => belt.flow_direction)).toEqual([12, undefined]);
        expect(reopened.machines.every(machine => machine.crafting_speed === 3)).toBe(true);
    });

    it('rejects malformed decoded config at the worker boundary even with editable Copies', async () => {
        const config = { ...smallBuild(), machines: 'broken', setpoint: { ...smallBuild().setpoint, copies: 0.0001 } };
        const decoded = await decodeShareLink({ version: '1', data: await shareLinkData(JSON.stringify({ name: 'Broken', config })) });
        if (decoded.kind !== 'build') throw new Error(`Expected unknown decoded config, not ${decoded.problem}`);
        expect(parseFormConfig(ConfigSchema, readConfigFile(JSON.stringify(decoded.config))).success).toBe(false);
    });
});

describe('the start a build is judged from, kept by a share link and a saved build', () => {
    const open = async (link: { version: string; data: string }) => {
        const decoded = await decodeShareLink(link);
        if (decoded.kind !== 'build') throw new Error(`Expected a decoded build, not ${decoded.problem}`);
        const parsed = parseFormConfig(ConfigSchema, readConfigFile(JSON.stringify(decoded.config)));
        expect(parsed.success).toBe(true);
        return configToFormData(parsed.data!);
    };

    it('keeps the cold start through a share link', async () => {
        const form = await open(await linkTo({ ...smallBuild(), overrides: { judged_start: 'cold' } } as Config));
        expect(form.overrides?.judged_start).toBe('cold');
    });

    it('keeps the cold start through a saved build', () => {
        const form = configToFormData(ConfigSchema.parse({ ...smallBuild(), overrides: { judged_start: 'cold' } }));
        expect(readSavedConfig(serializeConfig(form))?.overrides?.judged_start).toBe('cold');
    });

    it('opens a link and a saved build made before the field existed with no start named, so on the default', async () => {
        const form = await open(await linkTo(smallBuild()));
        expect(form.overrides?.judged_start).toBeUndefined();
        const saved = readSavedConfig(serializeConfig(form));
        expect(saved).not.toBeNull();
        expect(saved!.overrides?.judged_start).toBeUndefined();
        expect(formDataToConfig(saved!).overrides?.judged_start).toBeUndefined();
    });
});

it('shares a reduced pair and opens it through the editable config reader', async () => {
    const config = smallBuild();
    config.setpoint.items_per_second = { denominator: 7, numerator: 16 };
    const decoded = await decodeShareLink(await linkTo(config));
    expect(decoded.kind).toBe('build');
    if (decoded.kind !== 'build') throw new Error('expected a shared build');
    const opened = parseFormConfig(ConfigSchema, decoded.config);
    expect(JSON.stringify(opened.data?.setpoint.items_per_second)).toBe('{"numerator":16,"denominator":7}');
    expect(sharedBuildSummary(opened.data!, item => item.name)).toContain('16/7');
});
