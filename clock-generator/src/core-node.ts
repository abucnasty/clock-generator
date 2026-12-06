import { existsSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { installRunBackend, registerRunBackend, type CoreCall } from './crafting/plan/run-backend';
import { PROVEN_CORE_PARTS, setExactRuns, setMergedParts, setPlanningRuns } from './crafting/plan/core-result';

/** What the add-on exports (napi-derive's camelCase names), written by hand */
export interface CoreBinding {
    openJob(dataPath: string, radiusPath: string): string;
    runJob(handle: number, request: string): string;
    /** The batch call: each answer runJob's, made on CORE_BATCH_THREADS threads */
    runJobBatch?(handle: number, requests: string[]): { answers: string[]; memberMs: number[] };
    batchThreadCount?(): number;
    closeJob(handle: number): boolean;
    jobSizes(handle: number): string;
    panicCaughtForTest(): string;
}

/** Loads the add-on: a native module by Node's own require, which a Vite-transformed file reaches through createRequire */
export function loadCore(file: string): CoreBinding {
    const resolved = path.resolve(file);
    if (!existsSync(resolved)) throw new Error(`No native simulator at ${resolved}. Build it with npm run build:core-addon.`);
    return createRequire(__filename)(resolved) as CoreBinding;
}

export const DATA_FILE = path.resolve(__dirname, '../resources/data-filtered.json');
const CORE_WORKSPACE = path.resolve(__dirname, '../../clock-generator-core');
export const ADDON_FILE = path.join(CORE_WORKSPACE, 'target/engine-node.node');
export const RADIUS_FILE = path.join(CORE_WORKSPACE, 'data/pickup-radius.json');

/** A job of the core: its handle, bound as the backend calls it */
export function openCoreJob(binding: CoreBinding, radius: string, data: string = DATA_FILE, batch = false): { handle: number; call: CoreCall; close(): void } {
    const runJobBatch = binding.runJobBatch;
    if (batch && runJobBatch === undefined) throw new Error('the native simulator does not provide runJobBatch');
    const opened = JSON.parse(binding.openJob(data, radius));
    if (opened.ok !== true) throw new Error(`the core refused the job: ${opened.refused}`);
    const handle = opened.handle as number;
    const call: CoreCall = { run: request => binding.runJob(handle, request),
        ...(batch && runJobBatch !== undefined && { batch: (requests: string[]) => runJobBatch.call(binding, handle, requests) }) };
    return { handle, call, close: () => { binding.closeJob(handle); } };
}

/** Open one job on the native simulator. The caller closes it when its generation work ends. */
export function openNativeSession(): () => void {
    const binding = loadCore(process.env.CLOCK_CORE_ADDON ?? ADDON_FILE);
    const job = openCoreJob(binding, RADIUS_FILE, DATA_FILE, true);
    setExactRuns(PROVEN_CORE_PARTS.exact);
    setMergedParts(PROVEN_CORE_PARTS.merged);
    setPlanningRuns(PROVEN_CORE_PARTS.planning);
    installRunBackend({ mode: 'core', core: job.call, unread: true, refuseAhead: true, ...PROVEN_CORE_PARTS.hooks, log() {} });
    return () => {
        installRunBackend(undefined);
        job.close();
    };
}

/** Pure package imports need no binary. A process that simulates shares its job until exit. */
export function useNativeSimulator(): void {
    registerRunBackend(() => {
        const close = openNativeSession();
        process.once('exit', close);
    });
}
