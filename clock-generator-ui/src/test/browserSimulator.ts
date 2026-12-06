import { afterAll, beforeAll } from 'vitest';
import { installRunBackend, PROVEN_CORE_PARTS, setExactRuns, setMergedParts, setPlanningRuns } from 'clock-generator/browser';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import { openCoreJob, type CoreJob } from '../worker/coreSession';
import { coreAssets } from './coreWasm';

/** Direct engine callers in component tests use the same WebAssembly asset as the worker. */
let job: CoreJob;
beforeAll(() => {
    job = openCoreJob(coreAssets.module, factorioData, coreAssets.radius);
    setExactRuns(PROVEN_CORE_PARTS.exact);
    setMergedParts(PROVEN_CORE_PARTS.merged);
    setPlanningRuns(PROVEN_CORE_PARTS.planning);
    installRunBackend({ mode: 'core', core: job, ...PROVEN_CORE_PARTS.hooks, log() {} });
});
afterAll(() => {
    installRunBackend(undefined);
    job?.close();
});
