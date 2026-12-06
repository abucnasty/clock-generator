import { afterAll, beforeAll } from 'vitest';
import type { installRunBackend } from 'clock-generator/browser';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import { openCoreJob, type CoreJob } from '../worker/coreSession';
import { coreAssets } from './coreWasm';

/** Direct engine callers in component tests use the same WebAssembly asset as the worker. */
export function installBrowserSimulatorForTests(install: typeof installRunBackend): void {
    let job: CoreJob;
    beforeAll(() => {
        job = openCoreJob(coreAssets.module, factorioData, coreAssets.radius);
        install({ core: job, periodicStock: true });
    });
    afterAll(() => {
        install(undefined);
        job?.close();
    });
}
