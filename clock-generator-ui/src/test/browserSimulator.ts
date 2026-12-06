import { afterAll, beforeAll } from 'vitest';
import { installRunBackend } from 'clock-generator/browser';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import { openCoreJob, type CoreJob } from '../worker/coreSession';
import { coreAssets } from './coreWasm';

/** Direct engine callers in component tests use the same WebAssembly asset as the worker. */
let job: CoreJob;
beforeAll(() => {
    job = openCoreJob(coreAssets.module, factorioData, coreAssets.radius);
    installRunBackend({ core: job, periodicStock: true });
});
afterAll(() => {
    installRunBackend(undefined);
    job?.close();
});
