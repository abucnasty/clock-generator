import { installNodeHost } from "../crafting/search/node-entry";
import { nativeRoute } from "./route";
import { existsSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { FactorioData } from "../data/factorio-data-types";
import { assertBackendCanOpen, assertBackendUnbound, withRunBackend, type TaskCounts, installRunBackend, registerRunBackend, replaceOwnedRunBackend, type CoreCall, type ProofCacheCounts, type ProofCacheOwner, type RunBackend } from '../crafting/plan/run-backend';
import { registerOutputLinesPreflight, type OutputLinesPreflight } from '../config/output-lines-plan';

/** What the add-on exports (napi-derive's camelCase names), written by hand */
export interface CoreBinding {
    openBuiltinJob(dataPath: string, dataJson?: string): string;
    openJob(dataPath: string, radiusPath: string, dataJson?: string): string;
    runJob(handle: number, request: string): string;
    /** The batch call: each answer runJob's, made on CORE_BATCH_THREADS threads */
    runJobBatch?(handle: number, requests: string[]): { answers: string[]; memberMs: number[] };
    closeJob(handle: number): boolean;
    beginProofCache?(handle: number, epoch: number, budget: number, minimumBin: number): void;
    proofCacheCounts?(handle: number): string;
    endProofCache?(handle: number): string;
    runProofRequest?(handle: number, request: string, key: string): string;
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

export const DATA_FILE = path.resolve(__dirname, '../../resources/data-filtered.json');
const CORE_WORKSPACE = path.resolve(__dirname, '../../../clock-generator-core');
export const ADDON_FILE = path.join(CORE_WORKSPACE, 'target/engine-node.node');
const loadAddon = () => loadCore(process.env.CLOCK_CORE_ADDON ?? ADDON_FILE);

/** A job of the core: its handle, bound as the backend calls it */
export function openCoreJob(binding: CoreBinding, radius?: string, data: string = DATA_FILE, batch = false, data_json?: string): { handle: number; call: CoreCall; close(): void } {
    const runJobBatch = binding.runJobBatch;
    if (batch && runJobBatch === undefined) throw new Error('the native simulator does not provide runJobBatch');
    const opened = JSON.parse(radius === undefined ? binding.openBuiltinJob(data, data_json) : binding.openJob(data, radius, data_json));
    if (opened.ok !== true) throw new Error(`the core refused the job: ${opened.refused}`);
    const handle = opened.handle as number;
    const call: CoreCall = { run: request => binding.runJob(handle, request),
        ...(batch && runJobBatch !== undefined && { batch: (requests: string[]) => runJobBatch.call(binding, handle, requests) }) };
    return { handle, call, close: () => { binding.closeJob(handle); } };
}

let supplied_data: FactorioData | undefined;
const invalidate_jobs = new Set<() => void>();

type NativeSessionOptions = { proof_cache_bytes?: number };

function proofRequestKey(text: string): string | undefined {
    if (!text.includes("disturbance_trial")) return undefined;
    try {
        const request = JSON.parse(text);
        if (typeof request?.options !== "string") return undefined;
        const options = JSON.parse(request.options);
        if (options?.disturbance_trial === null || typeof options?.disturbance_trial !== "object") return undefined;
        delete options.disturbance_trial.recover_to_certificate;
        request.options = JSON.stringify(options);
        return JSON.stringify(request);
    } catch (error) {
        if (error instanceof SyntaxError) return undefined;
        throw error;
    }
}

function proofCacheOf(binding: CoreBinding, budget: number, current: () => ReturnType<typeof openCoreJob>) {
    const { beginProofCache, runProofRequest, endProofCache, proofCacheCounts } = binding;
    if (budget === 0 || !beginProofCache || !runProofRequest || !endProofCache || !proofCacheCounts) return undefined;
    // The blast can restore the measured bin floor for a paired comparison.
    const minimum_bin = process.env.CLOCK_PROOF_CACHE_UNFILTERED === "0" ? 10_000 : 0;
    let handle: number | undefined;
    let epoch = 0;
    let last: ProofCacheCounts | undefined;
    const cache: ProofCacheOwner = {
        begin(enabled) {
            epoch++;
            last = undefined;
            if (!enabled) return;
            handle = current().handle;
            beginProofCache(handle, epoch, budget, minimum_bin);
        },
        end() {
            if (handle === undefined) return undefined;
            const closing = handle;
            handle = undefined;
            last = JSON.parse(endProofCache(closing)) ?? undefined;
            return last;
        },
        counts: () => handle === undefined ? last : JSON.parse(proofCacheCounts(handle)) ?? undefined,
    };
    return { ...cache, forget() { handle = undefined; last = undefined; }, run(active: ReturnType<typeof openCoreJob>, request: string): string {
        const key = handle === active.handle ? proofRequestKey(request) : undefined;
        return key === undefined ? active.call.run(request) : runProofRequest(active.handle, request, key);
    } };
}

/** Search runs through the native route, and planning reads output lines through the add-on's preflight. */
function installHost(preflight: OutputLinesPreflight): void {
    installNodeHost(nativeRoute);
    registerOutputLinesPreflight(preflight);
}

/** A job is detached unless the native session installs it on the current thread. */
export function openNativeAttempt(options: NativeSessionOptions = {}, detached = true) {
    if (detached) assertBackendUnbound();
    else assertBackendCanOpen();
    const { owner, close, assertOpen, binding } = nativeJob(options, detached);
    return {
        install() {
            if (detached) throw new Error("Cannot install a detached attempt");
            assertOpen();
            installRunBackend(owner);
            installHost(config => binding.outputLinesPreflight(config));
        },
        run<T>(work: () => T, report?: (counts: TaskCounts) => void): T {
            assertOpen();
            return withRunBackend(owner, work, report);
        },
        close,
    };
}

export function openNativeSession(options: NativeSessionOptions = {}): () => void {
    const { install, close } = openNativeAttempt(options, false);
    try {
        install();
        return close;
    } catch (error) {
        try {
            close();
        } catch (cleanup) {
            throw Object.assign(new Error("Failed to open and release native session"), { cause: error, errors: [error, cleanup] });
        }
        throw error;
    }
}

function nativeJob(options: NativeSessionOptions, detached: boolean) {
    const budget = options.proof_cache_bytes ?? 64 * 1024 * 1024;
    if (!Number.isInteger(budget) || budget < 0 || budget > 0xffffffff) {
        throw new RangeError("The proof cache budget must be an unsigned 32-bit byte count.");
    }
    const binding = loadAddon();
    const open = () => openCoreJob(binding, undefined, DATA_FILE, true, JSON.stringify(supplied_data));
    let job: ReturnType<typeof open> | undefined = open();
    let closed = false;
    const assertOpen = () => {
        if (closed) throw new Error("The native simulator session is closed.");
    };
    const current = () => {
        assertOpen();
        return job ??= open();
    };
    const proof_cache = proofCacheOf(binding, budget, current);
    const owner: RunBackend = { periodic_stock: true, core: {
        run: proof_cache === undefined ? request => current().call.run(request) : request => proof_cache.run(current(), request),
        batch: requests => current().call.batch!(requests),
    }, ...(proof_cache !== undefined && { proof_cache }),
    // a new job at the next request: nothing the old one kept (prepared builds, kept answers) is read again
    fresh() { assertOpen(); releaseJob(); } };
    function releaseJob(): void {
        const previous = job;
        job = undefined;
        proof_cache?.forget();
        previous?.close();
    }
    function invalidate(): void {
        if (detached) return close();
        try {
            releaseJob();
        } finally {
            replaceOwnedRunBackend(owner, owner);
        }
    }
    invalidate_jobs.add(invalidate);
    function close() {
        if (closed) return;
        assertBackendUnbound(owner);
        closed = true;
        invalidate_jobs.delete(invalidate);
        try {
            replaceOwnedRunBackend(owner, undefined);
        } finally {
            releaseJob();
        }
    }
    return { owner, binding, assertOpen, close };
}

/** Pure package imports need no binary. A process that simulates shares its job until exit. */
export function useNativeSimulator(options?: NativeSessionOptions): (data: FactorioData) => void {
    assertBackendUnbound();
    // planning reads the output lines by the core's preflight, from the config alone: the add-on is loaded at the first ask
    let binding: CoreBinding | undefined;
    installHost(config => (binding ??= loadAddon()).outputLinesPreflight(config));
    registerRunBackend(() => {
        const close = openNativeSession(options);
        process.once('exit', close);
    });
    return data => {
        assertBackendUnbound();
        supplied_data = data;
        const errors: unknown[] = [];
        for (const invalidate of [...invalidate_jobs]) {
            try {
                invalidate();
            } catch (error) {
                errors.push(error);
            }
        }
        if (errors.length === 1) throw errors[0];
        if (errors.length > 1) throw Object.assign(new Error("Multiple invalidation failures"), { cause: errors[0], errors });
    };
}
