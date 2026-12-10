import { existsSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { FactorioData } from "./data/factorio-data-types";
import { installRunBackend, registerRunBackend, replaceOwnedRunBackend, type CoreCall, type RunBackend } from './crafting/plan/run-backend';
import { registerOutputLinesPreflight } from './config/output-lines-plan';

/** What the add-on exports (napi-derive's camelCase names), written by hand */
export interface CoreBinding {
    openBuiltinJob(dataPath: string, dataJson?: string): string;
    openJob(dataPath: string, radiusPath: string, dataJson?: string): string;
    runJob(handle: number, request: string): string;
    /** The batch call: each answer runJob's, made on CORE_BATCH_THREADS threads */
    runJobBatch?(handle: number, requests: string[]): { answers: string[]; memberMs: number[] };
    batchThreadCount?(): number;
    closeJob(handle: number): boolean;
    jobSizes(handle: number): string;
    /** The output lines' preflight of a config (JSON text): each drop's eligible status, from the config alone */
    outputLinesPreflight(config: string): string;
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

/** A job of the core: its handle, bound as the backend calls it */
export function openCoreJob(binding: CoreBinding, radius?: string, data: string = DATA_FILE, batch = false, dataJson?: string): { handle: number; call: CoreCall; close(): void } {
    const runJobBatch = binding.runJobBatch;
    if (batch && runJobBatch === undefined) throw new Error('the native simulator does not provide runJobBatch');
    const opened = JSON.parse(radius === undefined ? binding.openBuiltinJob(data, dataJson) : binding.openJob(data, radius, dataJson));
    if (opened.ok !== true) throw new Error(`the core refused the job: ${opened.refused}`);
    const handle = opened.handle as number;
    const call: CoreCall = { run: request => binding.runJob(handle, request),
        ...(batch && runJobBatch !== undefined && { batch: (requests: string[]) => runJobBatch.call(binding, handle, requests) }) };
    return { handle, call, close: () => { binding.closeJob(handle); } };
}

let suppliedData: FactorioData | undefined;
const invalidateJobs = new Set<() => void>();

/** Each owner closes its own job. Initializing new game data discards every old prepared world. */
export function openNativeSession(): () => void {
    const binding = loadCore(process.env.CLOCK_CORE_ADDON ?? ADDON_FILE);
    const open = () => openCoreJob(binding, undefined, DATA_FILE, true, JSON.stringify(suppliedData));
    let job: ReturnType<typeof open> | undefined = open();
    let closed = false;
    const current = () => {
        if (closed) throw new Error("The native simulator session is closed.");
        return job ??= open();
    };
    const owner: RunBackend = { core: {
        run: request => current().call.run(request),
        batch: requests => current().call.batch!(requests),
    } };
    function invalidate(): void {
        job?.close();
        job = undefined;
        replaceOwnedRunBackend(owner, owner);
    }
    invalidateJobs.add(invalidate);
    installRunBackend(owner);
    registerOutputLinesPreflight(config => binding.outputLinesPreflight(config));
    return () => {
        if (closed) return;
        closed = true;
        invalidateJobs.delete(invalidate);
        job?.close();
        job = undefined;
        replaceOwnedRunBackend(owner, undefined);
    };
}

/** Pure package imports need no binary. A process that simulates shares its job until exit. */
export function useNativeSimulator(): (data: FactorioData) => void {
    // planning reads the output lines by the core's preflight, from the config alone: the add-on is loaded at the first ask
    let binding: CoreBinding | undefined;
    registerOutputLinesPreflight(config => (binding ??= loadCore(process.env.CLOCK_CORE_ADDON ?? ADDON_FILE)).outputLinesPreflight(config));
    registerRunBackend(() => {
        const close = openNativeSession();
        process.once('exit', close);
    });
    return data => {
        suppliedData = data;
        for (const invalidate of invalidateJobs) invalidate();
    };
}
