import { afterEach, describe, expect, it } from 'vitest';
import { loadConfigFromFile } from '../../config/loader';
import { config_paths } from '../../config/config-paths';
import { ADDON_FILE, loadCore, openCoreJob } from '../../node';
import { installRunBackend, SimulatorExecutionError } from './run-backend';
import { coreFluidCheck, isMissingFeature, prepareOnlyCounts } from './core-check';
import { mirroredErrorOf } from './core-result-stock';
import { ConfigSchema, type Config } from '../../config/schema';
import { itemRef } from '../../data/item-ref';
import { validateConfig } from './validate-config';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { sample } from '../../../tests/configs/circuit-two-chests';

const expected = JSON.parse(readFileSync(path.join(__dirname, '../../../tests/core/check-reference.json'), 'utf8'));

const FILLED_SILO = 'silo_filled: ' + JSON.stringify({ silo: 'chest:4', items: [itemRef('iron-ore'), itemRef('coal'), { name: 'stone', quality: 'rare' }], machine: 'machine:12', missing: { name: 'copper-plate', quality: 'legendary' } });
const FILLED_SILO_TEXT = 'Iron ore, coal and rare stone fill rocket silo 4, so machine 12 gets no legendary copper plate. Use one rocket silo for each item.';

afterEach(() => installRunBackend(undefined));

it('gives the refusal of a filled rocket silo in the same words from a run and from a plan', () => {
    expect(mirroredErrorOf(FILLED_SILO)?.message).toBe(FILLED_SILO_TEXT);
    installRunBackend({ core: { run: () => JSON.stringify({ ok: true, kind: 'prepare_only', ticks: 1, crafts: [], plan: { refused: FILLED_SILO } }) } });
    expect(() => coreFluidCheck(ConfigSchema.parse(sample()))).toThrow(FILLED_SILO_TEXT);
});

describe('simulator preparation in Check', () => {
    it.each(['AUTOMATION_SCIENCE_240', 'ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED'] as const)(
        '%s retains the complete Check result from before the simulator cutover', async sample => {
            const job = openCoreJob(loadCore(ADDON_FILE));
            const answers: unknown[] = [];
            installRunBackend({ core: { run(request) {
                const answer = job.call.run(request);
                answers.push(JSON.parse(answer));
                return answer;
            } } });
            try {
                expect(validateConfig(await loadConfigFromFile(config_paths[sample]))).toEqual(expected[sample]);
                expect(answers.length).toBeGreaterThan(0);
                expect(answers.every(answer => expect.objectContaining({ kind: 'prepare_only', ok: true }).asymmetricMatch(answer))).toBe(true);
                expect(prepareOnlyCounts()).toMatchObject({ asked: answers.length, answered: answers.length });
            } finally { job.close(); }
        }
    );

    it('reports a lost native job as a simulator failure', async () => {
        const job = openCoreJob(loadCore(ADDON_FILE));
        job.close();
        installRunBackend({ core: job.call });
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        expect(() => validateConfig(config)).toThrow(SimulatorExecutionError);
        expect(prepareOnlyCounts()).toMatchObject({ asked: 1, answered: 0 });
    });

    it.each([
        ['build refusal', (): string => '{"ok":false,"refused":"chest:1: unsupported","panic":false}', Error, 'Chest 1: unsupported'],
        ['prepare tick limit', (): string => '{"ok":false,"refused":"Simulation exceeded 1,000,000 ticks without reaching ready state"}', Error, '1,000,000 ticks'],
        ['filled rocket silo', (): string => JSON.stringify({ ok: false, refused: FILLED_SILO }), Error, FILLED_SILO_TEXT],
        ['panic', (): string => '{"ok":false,"refused":"prepare panic","panic":true}', SimulatorExecutionError, 'prepare panic'],
        ['invalid JSON', (): string => '{', SimulatorExecutionError, 'simulator prepare failed'],
        ['missing crafts', (): string => '{"kind":"prepare_only","ok":true,"ticks":2}', SimulatorExecutionError, 'malformed prepare_only'],
        ['bad craft amount', (): string => '{"kind":"prepare_only","ok":true,"ticks":2,"crafts":[["machine:1",null]]}', SimulatorExecutionError, 'malformed prepare_only'],
        ['call exception', () => { throw new Error('job closed'); }, SimulatorExecutionError, 'job closed'],
    ] as const)('propagates %s', async (_case, run, error, message) => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        installRunBackend({ core: { run } });
        let caught: unknown;
        try { validateConfig(config); } catch (failure) { caught = failure; }
        expect(caught).toBeInstanceOf(error);
        expect(caught instanceof SimulatorExecutionError).toBe(error === SimulatorExecutionError);
        expect(caught).toHaveProperty('message', expect.stringContaining(message));
        expect(prepareOnlyCounts()).toMatchObject({ asked: 1, answered: 0 });
    });
});

describe('Check of a target that counts the items destroyed', () => {
    const too_slow = "Machine 1 makes some of its results too slowly to fill an inserter's hand in each part of the period. The clock generator cannot clock that yet.";
    /** A recycler destroys processing units and places its results into a car, with an inserter for each of them */
    const recycler = (items_per_second: number) => ConfigSchema.parse({
        setpoint: { item: itemRef('processing-unit'), items_per_second, copies: 1, counts: 'destroyed' },
        machines: [{ id: 1, recipe: { name: 'processing-unit-recycling', quality: 'normal' }, prototype: 'recycler', crafting_speed: 1, productivity: 0,
            result_target: { type: 'chest', id: 14 } }],
        belts: [],
        chests: [{ id: 11, type: 'infinity-chest', item_filter: [{ item_name: itemRef('processing-unit'), request_count: 100 }] }, { id: 14, type: 'car' },
            { id: 15, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
        inserters: [{ id: 2, source: { type: 'chest', id: 11 }, sink: { type: 'machine', id: 1 }, prototype: 'stack-inserter' },
            ...['electronic-circuit', 'advanced-circuit'].map((name, index) => ({ id: 7 + index, prototype: 'bulk-inserter',
                source: { type: 'chest', id: 14 }, sink: { type: 'chest', id: 15 }, filters: [itemRef(name)] }))],
    });

    it('takes the refusal of results too slow for whole hands from the plan of the simulator, and accepts a higher rate', () => {
        const job = openCoreJob(loadCore(ADDON_FILE));
        installRunBackend({ core: job.call });
        try {
            expect(() => validateConfig(recycler(0.1))).toThrow(new Error(too_slow));
            expect(validateConfig(recycler(0.5))).toMatchObject({ counts: 'destroyed', cycle_ticks: 1920, window_cycle_ticks: 5760 });
            expect(prepareOnlyCounts()).toMatchObject({ asked: 2, answered: 2 });
        } finally { job.close(); }
        expect(isMissingFeature(too_slow)).toBe(true);
    });

    describe('of a machine that places its results into a chest', () => {
        /** A recycler destroys the item, or makes one of its results, and places the results into chest 14 */
        const placing = (item: string, chest: object, made?: string) => ConfigSchema.parse({
            setpoint: { item: itemRef(made ?? item), items_per_second: 0.5, copies: 1, counts: made === undefined ? 'destroyed' : 'made' },
            machines: [{ id: 1, recipe: { name: `${item}-recycling`, quality: 'normal' }, prototype: 'recycler', crafting_speed: 1, productivity: 0,
                result_target: { type: 'chest', id: 14 } }],
            belts: [],
            chests: [{ id: 11, type: 'infinity-chest', item_filter: [{ item_name: itemRef(item), request_count: 100 }] }, { id: 14, ...chest },
                { id: 15, type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true }],
            inserters: [{ id: 2, source: { type: 'chest', id: 11 }, sink: { type: 'machine', id: 1 }, prototype: 'stack-inserter' },
                ...[{ type: 'chest', id: 14 }, { type: 'machine', id: 1 }].map((source, index) => ({ id: 7 + index, source, sink: { type: 'chest', id: 15 },
                    prototype: 'bulk-inserter', filters: [itemRef('iron-plate')] }))],
        });
        const infinity = { type: 'infinity-chest', item_filter: [], remove_unfiltered_items: true };
        const buffer = (item: string) => ({ type: 'buffer-chest', storage_size: 10, item_filter: itemRef(item) });
        const checked = (config: Config) => {
            const job = openCoreJob(loadCore(ADDON_FILE));
            installRunBackend({ core: job.call });
            try { return validateConfig(config); } finally { job.close(); }
        };

        it.each([
            ['an infinity chest', 'infinity chest', infinity],
            ['a buffer chest of another item', 'buffer chest', buffer('copper-plate')],
        ])('refuses %s in the words of the simulator, whichever way the target counts', (_case, name, chest) => {
            const says = `Machine 1 places its results into ${name} 14. The clock generator cannot clock that yet.`;
            for (const made of [undefined, 'iron-plate']) {
                expect.soft(() => checked(placing('iron-gear-wheel', chest, made))).toThrow(new Error(says));
            }
            expect(isMissingFeature(says)).toBe(true);
        });

        it("accepts a buffer chest of the machine's only result", () => {
            expect(checked(placing('iron-gear-wheel', buffer('iron-plate')))).toMatchObject({ counts: 'destroyed' });
            expect(checked(placing('iron-gear-wheel', buffer('iron-plate'), 'iron-plate'))).toMatchObject({ counts: 'made' });
        });
    });

    it.each([
        ['of its plan', '{"ok":true,"kind":"prepare_only","controls_refused":"machine:1: another case"}', 'machine 1'],
        ['of the build', '{"ok":false,"refused":"chest:14: another case","panic":false}', 'this build'],
    ])('puts any other refusal %s in words for the user', (_case, answer, what) => {
        installRunBackend({ core: { run: () => answer } });
        expect(() => validateConfig(recycler(0.5))).toThrow(new Error(`There is no plan for ${what}. The clock generator cannot clock that yet.`));
    });

    it('reports a failure of the simulator', () => {
        installRunBackend({ core: { run: () => '{"ok":false,"refused":"plan panic","panic":true}' } });
        expect(() => validateConfig(recycler(0.5))).toThrow(SimulatorExecutionError);
    });
});
