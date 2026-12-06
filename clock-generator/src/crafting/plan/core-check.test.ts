import { afterEach, describe, expect, it } from 'vitest';
import { loadConfigFromFile } from '../../config/loader';
import { ConfigPaths } from '../../config/config-paths';
import { ADDON_FILE, loadCore, openCoreJob, RADIUS_FILE } from '../../core-node';
import { installRunBackend } from './run-backend';
import { prepareOnlyCounts, SimulatorExecutionError } from './core-check';
import { validateConfig } from './validate-config';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const expected = JSON.parse(readFileSync(path.join(__dirname, '../../../tests/core/check-reference.json'), 'utf8'));

afterEach(() => installRunBackend(undefined));

describe('simulator preparation in Check', () => {
    it.each(['AUTOMATION_SCIENCE_240', 'ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED'] as const)(
        '%s retains the complete Check result from before the simulator cutover', async sample => {
            const job = openCoreJob(loadCore(ADDON_FILE), RADIUS_FILE);
            const answers: unknown[] = [];
            installRunBackend({ core: { run(request) {
                const answer = job.call.run(request);
                answers.push(JSON.parse(answer));
                return answer;
            } } });
            try {
                expect(validateConfig(await loadConfigFromFile(ConfigPaths[sample]))).toEqual(expected[sample]);
                expect(answers.length).toBeGreaterThan(0);
                expect(answers.every(answer => expect.objectContaining({ kind: 'prepare_only', ok: true }).asymmetricMatch(answer))).toBe(true);
                expect(prepareOnlyCounts()).toMatchObject({ asked: answers.length, answered: answers.length });
            } finally { job.close(); }
        }
    );

    it('reports a lost native job as a simulator failure', async () => {
        const job = openCoreJob(loadCore(ADDON_FILE), RADIUS_FILE);
        job.close();
        installRunBackend({ core: job.call });
        const config = await loadConfigFromFile(ConfigPaths.AUTOMATION_SCIENCE_240);
        expect(() => validateConfig(config)).toThrow(SimulatorExecutionError);
        expect(prepareOnlyCounts()).toMatchObject({ asked: 1, answered: 0 });
    });

    it.each([
        ['build refusal', (): string => '{"ok":false,"refused":"chest:1: unsupported","panic":false}', Error, 'chest:1: unsupported'],
        ['prepare tick limit', (): string => '{"ok":false,"refused":"Simulation exceeded 1,000,000 ticks without reaching ready state"}', Error, '1,000,000 ticks'],
        ['panic', (): string => '{"ok":false,"refused":"prepare panic","panic":true}', SimulatorExecutionError, 'prepare panic'],
        ['invalid JSON', (): string => '{', SimulatorExecutionError, 'simulator prepare failed'],
        ['missing crafts', (): string => '{"kind":"prepare_only","ok":true,"ticks":2}', SimulatorExecutionError, 'malformed prepare_only'],
        ['bad craft amount', (): string => '{"kind":"prepare_only","ok":true,"ticks":2,"crafts":[["machine:1",null]]}', SimulatorExecutionError, 'malformed prepare_only'],
        ['call exception', () => { throw new Error('job closed'); }, SimulatorExecutionError, 'job closed'],
    ] as const)('propagates %s', async (_case, run, error, message) => {
        const config = await loadConfigFromFile(ConfigPaths.AUTOMATION_SCIENCE_240);
        installRunBackend({ core: { run } });
        let caught: unknown;
        try { validateConfig(config); } catch (failure) { caught = failure; }
        expect(caught).toBeInstanceOf(error);
        expect(caught instanceof SimulatorExecutionError).toBe(error === SimulatorExecutionError);
        expect(caught).toHaveProperty('message', expect.stringContaining(message));
        expect(prepareOnlyCounts()).toMatchObject({ asked: 1, answered: 0 });
    });
});
