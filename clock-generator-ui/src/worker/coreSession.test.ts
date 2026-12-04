import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import radius from './core/pickup-radius.json?raw';
import { describe, expect, it } from 'vitest';
import { coreModule as module } from '../test/coreWasm';
import { coreOf, openCoreJob } from './coreSession';

describe('the Rust core as WebAssembly, loaded without Node', () => {
    it('opens a job on the game data and the pickup radius table, and refuses a request it cannot read, as an answer', () => {
        const session = coreOf(module);
        const opened = JSON.parse(session.openJobText(factorioData, radius));
        expect(opened).toMatchObject({ ok: true });
        const answer = JSON.parse(session.runJob(opened.handle, '{}'));
        expect(answer).toMatchObject({ ok: false });
        expect(JSON.parse(session.jobSizes(opened.handle))).toMatchObject({ configs: 0, prepared: 0 });
        expect(session.closeJob(opened.handle)).toBe(true);
    });

    it('a panic of the core is a refusal, and the job is opened again in a new instance under its handle', () => {
        const session = coreOf(module);
        const { handle } = JSON.parse(session.openJobText(factorioData, radius));
        expect(JSON.parse(session.panicCaughtForTest())).toMatchObject({ ok: false, panic: true });
        expect(JSON.parse(session.jobSizes(handle))).toMatchObject({ configs: 0 });
        expect(session.wasmStats()).toMatchObject({ instances: 2, traps: 1, panics: 1, reopened: 1 });
    });

    it('a job the core refuses to open throws, so that the worker makes its runs in TypeScript', () => {
        expect(() => openCoreJob(module, factorioData, 'not a table')).toThrow("the core refused the job");
        const job = openCoreJob(module, factorioData, radius);
        expect(JSON.parse(job.run('{}'))).toMatchObject({ ok: false });
        expect(job.stats().memoryBytes).toBeGreaterThan(0);
        job.close();
    });
});
