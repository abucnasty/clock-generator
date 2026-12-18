import fractionalLoss from "../../../clock-generator-core/crates/core/tests/fixtures/fractional-loss.json";
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import { describe, expect, it } from 'vitest';
import { core_module } from '../test/coreWasm';
import { coreOf, openCoreJob } from './coreSession';

const module = core_module;

describe('the WebAssembly simulator session', () => {
    it('opens a job on the game data, and refuses a request it cannot read, as an answer', () => {
        const session = coreOf(module);
        const opened = JSON.parse(session.openJobText(factorioData));
        expect(opened).toMatchObject({ ok: true });
        const answer = JSON.parse(session.runJob(opened.handle, '{}'));
        expect(answer).toMatchObject({ ok: false });
        expect(JSON.parse(session.jobSizes(opened.handle))).toMatchObject({ configs: 0, prepared: 0 });
        expect(session.closeJob(opened.handle)).toBe(true);
    });

    it('a panic of the core is a refusal, and the job is opened again in a new instance under its handle', () => {
        const session = coreOf(module);
        const { handle } = JSON.parse(session.openJobText(factorioData));
        const legacy = JSON.parse(session.openJobText(factorioData, '{"layouts":[]}'));
        expect(legacy.ok).toBe(true);
        expect(legacy.handle).not.toBe(handle);
        expect(JSON.parse(session.panicCaughtForTest())).toMatchObject({ ok: false, panic: true });
        expect(JSON.parse(session.jobSizes(handle))).toMatchObject({ configs: 0 });
        expect(JSON.parse(session.jobSizes(legacy.handle))).toMatchObject({ configs: 0 });
        expect(session.wasmStats()).toMatchObject({ instances: 2, traps: 1, panics: 1, reopened: 2 });
        expect(session.closeJob(legacy.handle)).toBe(true);
        expect(session.closeJob(handle)).toBe(true);
    });

    it('a job the core refuses to open throws its reason', () => {
        expect(() => openCoreJob(module, factorioData, 'not a table')).toThrow("the core refused the job");
        const job = openCoreJob(module, factorioData);
        expect(JSON.parse(job.run('{}'))).toMatchObject({ ok: false });
        expect(job.stats().memory_bytes).toBeGreaterThan(0);
        job.close();
    });
});

it('counts all planned output loss trials when the first stop fails', () => {
    const options = {
        ...fractionalLoss.options,
        disturbance_trial: {
            ...fractionalLoss.options.disturbance_trial,
            loss: { kind: 'output', item: { name: 'iron-gear-wheel', quality: 'normal' } },
            places: Array(65_536).fill(0.25),
            shares: Array(65_536).fill(0.5),
        },
    };
    const job = openCoreJob(module, factorioData);
    try {
        const reply = JSON.parse(job.run(JSON.stringify({config: JSON.stringify(fractionalLoss.config), options: JSON.stringify(options)})));
        expect(reply.ok).toBe(true);
        const loss = reply.fields.disturbance_trial;
        expect(loss.trials).toHaveLength(1);
        expect(loss.trials[0]).toMatchObject({plan_index: 0, cut_at: 0, recovers: false, loss_ticks: 289});
        expect(loss.planned_trials).toBe(4_294_967_297);
    } finally {
        job.close();
    }
});
