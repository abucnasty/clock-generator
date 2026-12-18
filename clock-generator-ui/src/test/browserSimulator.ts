import { afterAll, beforeAll } from 'vitest';
import type { installRunBackend } from 'clock-generator/browser';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import { openCoreJob, type CoreJob } from '../worker/coreSession';
import { core_assets } from './coreWasm';

/** Direct engine callers in component tests use the same WebAssembly asset as the worker. */
export function installBrowserSimulatorForTests(install: typeof installRunBackend): void {
    let job: CoreJob;
    beforeAll(() => {
        job = openCoreJob(core_assets.module, factorioData);
        install({ core: job, periodic_stock: true });
    });
    afterAll(() => {
        install(undefined);
        job?.close();
    });
}
