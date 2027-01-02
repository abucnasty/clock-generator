import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ConfigSchema, type Config } from 'clock-generator/browser';
import { BELT_PICKUP_LAYOUTS } from 'clock-generator/light';
import { configSampleFiles } from 'clock-generator/test-data';
import { encodeShareLink } from '@/test/shareLink';
import { readSavedBuild } from '@/test/savedBuild';
import { startWorker } from '@/test/simulationWorker';
import { configToFormData, formDataToConfig } from '@/utils/configForm/configMapping';
import { duplicateEntity, updateDrill } from '@/utils/configForm/edits';
import { parseSavedForm } from '@/utils/configForm/formConfig';
import type { ConfigFormData, EntityKind } from '@/utils/configForm/formData';
import { removeEntity } from '@/utils/configForm/rowEdits';
import { withPickupType } from '@/utils/pickupGeometry';
import { decodeShareLink, readShareHash } from '@/utils/shareLink';
import type { EngineAnswers, WorkerResponse } from '@/worker/types';
import { serializeConfig } from './savedBuild';

// A build as the page saves it and opens it again after a reload, through the real worker

let send: Awaited<ReturnType<typeof startWorker>>;
beforeAll(async () => { send = await startWorker([]); });
afterAll(() => { vi.unstubAllGlobals(); });

async function openSaved(text: string): Promise<EngineAnswers['saved-config']> {
    const response = await send({ type: 'query', requestId: 1, query: { kind: 'saved-config', config: readSavedBuild(text) } });
    return (response as unknown as { answer: EngineAnswers['saved-config'] }).answer;
}
const openFile = (config: unknown): Promise<WorkerResponse> => send({ type: 'query', requestId: 1, query: { kind: 'config-file', config } });

/** What Check says of the fields of a build */
const checkedWords = (form: ConfigFormData) => ConfigSchema.safeParse(formDataToConfig(form)).error?.issues.map(({ path, message }) => [path.join('.'), message]) ?? [];

const SAMPLES = Object.entries(configSampleFiles()).filter(([, text]) => { const file = JSON.parse(text); return 'setpoint' in file || 'setpoints' in file; })
    .map(([file, text]): [string, string] => [file.split('/').at(-1)!, text]);
const sampleForm = (file: string) => configToFormData(ConfigSchema.parse(JSON.parse(SAMPLES.find(([name]) => name === file)![1])));

const KINDS: EntityKind[] = ['machines', 'belts', 'chests', 'inserters', 'drills'];
const EDITS = { remove: removeEntity, duplicate: duplicateEntity };

describe('a saved build after one edit', () => {
    it.each(SAMPLES)('opens again after each removal and duplication in %s', async file => {
        const form = sampleForm(file);
        const lost: string[] = [];
        for (const kind of KINDS) for (const index of (kind === 'drills' ? form.drills?.configs ?? [] : form[kind]).keys()) {
            for (const [name, edit] of Object.entries(EDITS)) {
                const edited = edit(form, kind, index);
                // the form refuses to copy an inserter with a drop position of its own
                if (edited === form) {
                    expect(name === 'duplicate' && kind === 'inserters' && form.inserters[index].sink.drop !== undefined).toBe(true);
                    continue;
                }
                const text = serializeConfig(edited);
                const { problem, form: opened } = await openSaved(text);
                if (problem !== null) { lost.push(`${name} ${kind} ${index + 1}`); continue; }
                expect(serializeConfig(opened as ConfigFormData)).toBe(text);
                expect(checkedWords(opened as ConfigFormData)).toEqual(checkedWords(edited));
            }
        }
        expect(lost).toEqual([]);
    });

    it.each(SAMPLES.filter(([, text]) => (JSON.parse(text).drills?.configs ?? []).length > 0))('opens again with another speed bonus of each drill in %s', async file => {
        const form = sampleForm(file);
        for (const [index, drill] of form.drills!.configs.entries()) {
            const edited = updateDrill(form, index, { speed_bonus: drill.speed_bonus + 0.1 });
            const text = serializeConfig(edited);
            const { problem, form: opened } = await openSaved(text);
            expect(problem).toBeNull();
            expect(serializeConfig(opened as ConfigFormData)).toBe(text);
        }
    });

    it('is refused by Check with the same words as before', () => {
        const automation = sampleForm('automation-240.json');
        const words = 'A copy has 2 output inserters, and a list of side loads steps by `setpoint.copy_offset`, one copy a step. '
            + "State each output inserter's side load at a point of its own, with its `tiles`.";
        expect(checkedWords(duplicateEntity(automation, 'inserters', 1)))
            .toEqual([['output_belt.stretches.0.points.0', words], ['output_belt.stretches.1.points.2', words]]);
        expect(checkedWords(removeEntity(sampleForm('iron-plate-80-car-chest.json'), 'chests', 0))).toContainEqual(
            ['drills.configs.0.target.id', 'Drill 1 drops into chest 0, which is not in the configuration']);
        expect(checkedWords(updateDrill(sampleForm('stone-brick-half-drill-belt.json'), 0, { speed_bonus: 0.1 }))).toContainEqual(
            ['drills.configs.0.speed_bonus', 'A drill that feeds a belt needs zero speed bonus.']);
    });

    it.each(BELT_PICKUP_LAYOUTS)('opens again with the pickup %s, which Check and the engine read as it was saved', async type => {
        const form = sampleForm('automation-240.json');
        const index = form.inserters.findIndex(({ source }) => source.type === 'belt');
        const { id } = form.inserters[index].source;
        const source = withPickupType({ type: 'belt', id }, type);
        form.inserters[index] = { ...form.inserters[index], source };
        const { problem, form: opened } = await openSaved(serializeConfig(form));
        expect(problem).toBeNull();
        expect((opened as ConfigFormData).inserters[index].source).toEqual(source);
        // nothing is filled in on the way to Check, and the form's memory of the pickup before a front pickup stays out
        const sent = formDataToConfig(opened as ConfigFormData).inserters[index].source;
        expect(sent).toEqual({ ...source, _before_front: undefined });
        expect(sent).not.toHaveProperty('_before_front');
        // a front pickup starts with lane 1, so Check asks for no lane
        expect(checkedWords(opened as ConfigFormData).filter(([path]) => path.includes('.source.')).map(([, words]) => words)).toEqual([]);
    });
});

type Draft = Record<string, never> & Config;
/** The saved text of a sample after a change that the form's functions may not make */
function changedText(file: string, change: (config: Draft) => void): string {
    const saved = JSON.parse(serializeConfig(sampleForm(file))) as Draft;
    change(saved);
    return JSON.stringify(saved);
}
const beltSource = (config: Draft) => config.inserters.find(({ source }) => source.type === 'belt')!.source as Record<string, unknown>;
const AUTOMATION = 'automation-240.json', CAR = 'iron-plate-80-car-chest.json', LINES = 'electromagnetic-480.json';

describe('a saved build with a problem in it', () => {
    it.each<[string, string, (config: Draft) => void]>([
        ['a window that ends at tick 0 and starts later', AUTOMATION, config => {
            config.inserters[0].overrides = { enable_control: { mode: 'CLOCKED', ranges: [{ start: 5, end: 0 }] } };
        }],
        ['a bend that an earlier version saved without its lines', AUTOMATION, config => { Object.assign(beltSource(config), { pickup_layout: 'bend-left-terminal', pickup_length: 1, near_lane: 1 }); }],
        ['a layout that disagrees with its length', AUTOMATION, config => { Object.assign(beltSource(config), { pickup_layout: 'side-exit', pickup_length: 1 }); }],
        ['a fluid with a quality', AUTOMATION, config => { config.setpoint.item = { name: 'lubricant', quality: 'rare' }; }],
        ['an output belt and output lines', LINES, config => { config.output_belt = { stretches: [{ points: [{ drop: 1, lane: 'left' }, { tiles: 2, lane_end: { kind: 'infinite' } }] }] }; }],
    ])('opens with %s, a rule between fields', async (_, file, change) => {
        const text = changedText(file, change);
        expect(ConfigSchema.safeParse(JSON.parse(text)).success).toBe(false);
        expect((await openSaved(text)).problem).toBeNull();
    });

    it.each<[string, string, (config: Draft) => void]>([
        ['no inserters', AUTOMATION, config => { config.inserters = null as never; }],
        ['no lanes on a belt', AUTOMATION, config => { delete (config.belts[0] as Partial<Config['belts'][number]>).lanes; }],
        ['a text for a number', AUTOMATION, config => { config.machines[0].crafting_speed = 'fast' as never; }],
        ['half a slot', CAR, config => { Object.assign(config.chests![0], { contents: [{ slot: 1.5, item: { name: 'coal', quality: 'normal' }, count: 1 }] }); }],
        ['an unknown belt', AUTOMATION, config => { config.belts[0].type = 'wooden-belt' as never; }],
        ['an unknown kind of chest', CAR, config => { config.chests![0].type = 'crate' as never; }],
        ['an unknown pickup', AUTOMATION, config => { beltSource(config).pickup_layout = 'loop'; }],
        ['a fraction that is not reduced', AUTOMATION, config => { config.setpoint.items_per_second = { numerator: 2, denominator: 4 }; }],
        ['an empty path position', AUTOMATION, config => { beltSource(config).path_position = {}; }],
        ['no underground entrance in the list', AUTOMATION, config => { config.belts[0].lanes[0].underground_entrances = []; }],
        ['underground entrances out of order', AUTOMATION, config => { config.belts[0].lanes[0].underground_entrances = [-1, -4]; }],
        ['one line twice', AUTOMATION, config => { Object.assign(beltSource(config), { pickup_layout: 'bend-left-terminal', pickup_lane_lines: [1, 1], near_lane: 1 }); }],
        ['a setting of an old format', AUTOMATION, config => { config.overrides = { backed_up_belts: [1] } as never; }],
        ['an end of an old format', AUTOMATION, config => { config.belts[0].lanes[0].lane_end = { kind: 'outlet' } as never; }],
        ['a machine quality of an old format', AUTOMATION, config => { Object.assign(config.machines[0], { recipe_quality: 'rare' }); }],
    ])('stays refused with %s, beside a rule between fields too', async (_, file, change) => {
        expect((await openSaved(changedText(file, change))).problem).not.toBeNull();
        expect((await openSaved(changedText(file, config => {
            config.inserters[0].overrides = { enable_control: { mode: 'CLOCKED', ranges: [{ start: 5, end: 0 }] } };
            change(config);
        }))).problem).not.toBeNull();
    });

    it('takes a new rule for one about the shape until the schema marks it as one between fields', () => {
        const config = JSON.parse(SAMPLES[0][1]) as unknown;
        const opens = (params?: Record<string, unknown>) => parseSavedForm(ConfigSchema.superRefine((_value, context) => {
            context.addIssue({ code: 'custom', path: ['belts', 0, 'flow_direction'], message: 'A new rule', ...(params && { params }) });
        }), config).success;
        expect(opens()).toBe(false);
        expect(opens({ between_fields: true })).toBe(true);
    });
});

describe('a build with a rate on a lane of an export belt', () => {
    const EXPORT = 'processing-unit-80-circuit-export.json';
    /** Each belt lane with a rate: its belt, its strategy, the lane, the rate and the end the lane states */
    const ratedLanes = (config: Pick<Config, 'belts'>) => config.belts.flatMap(({ id, strategy, lanes }) => lanes.flatMap((lane, index) => {
        const { consumption_per_second: rate, lane_end } = lane as { consumption_per_second?: number; lane_end?: unknown };
        return rate === undefined ? [] : [{ belt: id, strategy, lane: index + 1, rate, lane_end }];
    }));
    // the same build as the Layout view has it: a pasted build, each row with the number of its entity
    const inLayoutView = (form: ConfigFormData): ConfigFormData => ({ ...form, pasted_build: { blueprint: '0pasted' },
        machines: form.machines.map((row, index) => ({ ...row, entity_number: 100 + index })),
        belts: form.belts.map((row, index) => ({ ...row, entity_number: 200 + index })) });

    it.each([['made in the form', (form: ConfigFormData) => form], ['in the Layout view', inLayoutView]])(
        'keeps its rate %s, after another entity is edited, saved and opened again, and in the config that Generate gets', async (_, as) => {
            const form = as(sampleForm(EXPORT));
            const stated = JSON.parse(SAMPLES.find(([name]) => name === EXPORT)![1]) as Config;
            const rated = ratedLanes(stated);
            expect(rated.length).toBeGreaterThan(0);
            expect(ratedLanes(formDataToConfig(form))).toEqual(rated);
            const edited = duplicateEntity(form, 'machines', 0);
            const { problem, form: opened } = await openSaved(serializeConfig(edited));
            expect(problem).toBeNull();
            expect(ratedLanes(formDataToConfig(opened as ConfigFormData))).toEqual(rated);
            // what Generate sends is the form as a config, which the engine reads by its schema
            expect(ratedLanes(ConfigSchema.parse(formDataToConfig(opened as ConfigFormData)))).toEqual(rated);
        });
});

it('leaves a file and a share link refused for a rule between fields, with the words of that rule', async () => {
    const config = formDataToConfig(removeEntity(sampleForm(CAR), 'chests', 0));
    const link = await encodeShareLink({ name: 'build', config }, 'https://example.invalid/');
    const hash = readShareHash(new URL(link).hash);
    if (hash.kind !== 'link') throw new Error('no link');
    const decoded = await decodeShareLink(hash);
    if (decoded.kind !== 'build') throw new Error('no build');
    for (const entered of [JSON.parse(serializeConfig(configToFormData(config))) as unknown, decoded.config]) {
        const answer = await openFile(entered);
        expect(answer).not.toMatchObject({ type: 'answer' });
        expect(JSON.stringify(answer)).toContain('Drill 1 drops into chest 0, which is not in the configuration');
    }
});
