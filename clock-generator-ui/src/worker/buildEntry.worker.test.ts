import { core_assets } from '@/test/coreWasm';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { configSampleFiles } from 'clock-generator/test-data';
import type { Config } from 'clock-generator/browser';
import { config_paths } from 'clock-generator/testing';
import type { EngineAnswers, EngineQuery, WorkerRequest, WorkerResponse } from './types';
import { readConfigFile } from '@/utils/configForm/formConfig';
import { serializeConfig } from '@/features/configuration/build/savedBuild';
import { readSavedBuild } from '@/test/savedBuild';
import { configToFormData, formDataToConfig } from '@/utils/configForm/configMapping';
import type { ConfigFormData } from '@/utils/configForm/formData';
import { encodeShareLink } from '@/test/shareLink';
import { decodeShareLink, readShareHash } from '@/utils/shareLink';

// Each way a build enters the form, through the real worker as the page asks it: the copy spacing and the facts the
// belts state of their lanes come out of the form as they went in, and nothing is added

let send: (data: WorkerRequest) => Promise<WorkerResponse>;

beforeAll(async () => {
    const posted: WorkerResponse[] = [];
    const port = { postMessage: (response: WorkerResponse) => posted.push(response), onmessage: null as ((event: { data: WorkerRequest }) => Promise<void>) | null };
    vi.stubGlobal('self', port);
    await import('./simulation.worker');
    send = async data => {
        posted.length = 0;
        await port.onmessage!({ data });
        return posted.at(-1)!;
    };
    expect(await send({ type: 'initialize', factorioData, core: core_assets })).toEqual({ type: 'initialized' });
});
afterAll(() => { vi.unstubAllGlobals(); });

let request_id = 0;

async function ask<K extends EngineQuery['kind']>(query: Extract<EngineQuery, { kind: K }>): Promise<EngineAnswers[K]> {
    const response = await send({ type: 'query', requestId: ++request_id, query });
    if (response.type !== 'answer') throw new Error(`no answer: ${JSON.stringify(response)}`);
    return (response as unknown as { answer: EngineAnswers[K] }).answer;
}

const SAMPLE_FILES = configSampleFiles();
function sampleText(file: string): string {
    const key = Object.keys(SAMPLE_FILES).find(it => file.endsWith(it));
    if (key === undefined) throw new Error(`no sample ${file}`);
    return SAMPLE_FILES[key];
}
const samples = Object.entries(config_paths) as [string, string][];

const plain = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

type Entry = Pick<Config['setpoint'], 'item' | 'items_per_second' | 'counts'>;
type ListFile = Omit<Config, 'setpoint'> & { setpoints: Entry[]; copies?: number; copy_offset?: Config['setpoint']['copy_offset'] };
const isListFile = (file: Config | ListFile): file is ListFile => 'setpoints' in file;
const sameItem = (a: Entry['item'] | null, b: Entry['item']) => a !== null && a.name === b.name && a.quality === b.quality;

/**
 * What a file with `setpoints` means, written with one setpoint: the first product is the setpoint, and the lane of each
 * other one is taken off at one copy's rate on an export belt. Worked out from the file alone, without the engine's reader,
 * so each other product may have one lane only.
 */
function withOneSetpoint(file: Config | ListFile): Config {
    if (!isListFile(file)) return file;
    const { setpoints: [first, ...others], copies = 1, copy_offset, ...rest } = file;
    const belts = structuredClone(rest.belts);
    for (const { item, items_per_second } of others) {
        const found = belts.flatMap(belt => belt.lanes.filter(lane => sameItem(lane.ingredient, item)).map(lane => ({ belt, lane })));
        if (found.length !== 1 || typeof items_per_second !== 'number') throw new Error(`state by hand how ${item.name} leaves the build`);
        const [{ belt, lane }] = found;
        delete lane.lane_end;
        Object.assign(belt, { strategy: 'export' });
        Object.assign(lane, { consumption_per_second: items_per_second / copies });
    }
    return { ...rest, belts, setpoint: { ...first, copies, ...(copy_offset !== undefined && { copy_offset }) } } as Config;
}

/** What a config states of the copy spacing and of its belts' lanes, each fact by where it is */
function statedLaneFacts(config: Pick<Config, 'setpoint' | 'belts'>): Record<string, unknown> {
    const facts: Record<string, unknown> = {};
    if (config.setpoint.copy_offset !== undefined) facts['setpoint copy_offset'] = config.setpoint.copy_offset;
    for (const belt of config.belts) {
        if (belt.flow_direction !== undefined) facts[`belt ${belt.id} flow_direction`] = belt.flow_direction;
        if (belt.strategy !== undefined) facts[`belt ${belt.id} strategy`] = belt.strategy;
        belt.lanes.forEach((lane, index) => {
            for (const field of ['lane_end', 'stack_size', 'supply_rate', 'sharing'] as const) {
                if (lane[field] !== undefined) facts[`belt ${belt.id} lane ${index + 1} ${field}`] = lane[field];
            }
            const { consumption_per_second: rate } = lane as { consumption_per_second?: number };
            if (rate !== undefined) facts[`belt ${belt.id} lane ${index + 1} consumption_per_second`] = rate;
        });
    }
    return plain(facts) as Record<string, unknown>;
}

/** A config file as Open build file and Try an example read it: the worker's 'config-file', then the form */
async function opened(text: string, prototype_source?: 'sample'): Promise<ConfigFormData> {
    return configToFormData(await ask({ kind: 'config-file', config: readConfigFile(text) }), prototype_source);
}

const PATHS: Record<string, (text: string) => Promise<Config>> = {
    'a build file opened': async text => formDataToConfig(await opened(text)),
    'an example tried': async text => formDataToConfig(await opened(text, 'sample')),
    'a share link opened': async text => {
        const link = await encodeShareLink({ name: 'build', config: formDataToConfig(await opened(text)) }, 'https://example.invalid/');
        const hash = readShareHash(new URL(link).hash);
        if (hash.kind !== 'link') throw new Error('no link');
        const decoded = await decodeShareLink(hash);
        if (decoded.kind !== 'build') throw new Error(decoded.problem);
        return formDataToConfig(await opened(JSON.stringify(decoded.config)));
    },
    'a saved build reopened': async text => {
        const saved = readSavedBuild(serializeConfig(await opened(text)));
        const checked = await ask({ kind: 'saved-config', config: saved });
        if (checked.problem !== null) throw new Error(checked.problem);
        return formDataToConfig(checked.form as ConfigFormData);
    },
};

/** The rate of each product for all copies together, as the opened build states it: the setpoint, then the lanes with a rate */
const productsOf = ({ setpoint, belts }: Config) => [
    { item: setpoint.item, items_per_second: setpoint.items_per_second },
    ...belts.flatMap(belt => belt.lanes.flatMap(lane => {
        const { ingredient: item, consumption_per_second: rate } = lane as { ingredient: Entry['item'] | null; consumption_per_second?: number };
        return rate === undefined ? [] : [{ item, items_per_second: rate * setpoint.copies }];
    })),
];
const list_samples = samples.filter(([, file]) => isListFile(JSON.parse(sampleText(file)) as Config | ListFile));

for (const [name, open] of Object.entries(PATHS)) {
    it(`keeps the copy spacing and every lane fact when ${name}`, async () => {
        for (const [sample, file] of samples) {
            const text = sampleText(file);
            const stated = statedLaneFacts(withOneSetpoint(JSON.parse(text) as Config | ListFile));
            expect(statedLaneFacts(await open(text)), sample).toEqual(stated);
        }
    }, 30_000);

    it(`keeps every product of a list with its rate, and the copies, when ${name}`, async () => {
        expect(list_samples.map(([sample]) => sample).sort()).toEqual(['INSERTER_AND_TRANSPORT_BELT_SIDELOADED', 'IRON_GEAR_WHEEL_AND_IRON_STICK_DIRECT']);
        for (const [sample, file] of list_samples) {
            const stated = JSON.parse(sampleText(file)) as ListFile;
            // the samples have one copy, so each is opened with two as well: a rate of the list counts for both together
            for (const copies of [stated.copies, 2]) {
                const config = await open(JSON.stringify({ ...stated, copies }));
                expect(plain(productsOf(config)), sample).toEqual(stated.setpoints.map(({ item, items_per_second }) => ({ item, items_per_second })));
                expect(config.setpoint.copies, sample).toBe(copies);
            }
        }
    }, 30_000);
}
