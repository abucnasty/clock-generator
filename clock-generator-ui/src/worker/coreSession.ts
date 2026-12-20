/**
 * The Rust core's session as WebAssembly: the loader of core/engine_wasm_session.wasm, the core's job session built for
 * WebAssembly in release and stripped (no path of the building machine in it) from clock-generator-core/crates/wasm-session
 * by `npm run build:core`. The module imports nothing and runs without Node.
 *
 * Text goes in as UTF-8 written into a buffer the module hands out (`input_alloc`), and comes out as the bytes at
 * `out_ptr()`, decoded, then freed (`out_free`). Views of the memory are taken after every call (a call that grows the
 * memory detaches the old buffer). Addresses and lengths come back as i32: `>>> 0` reads them unsigned.
 *
 * A panic of the core traps the module (the build aborts on a panic). The trap is caught here: the panic hook's refusal is
 * returned, `{"ok":false,"refused":"panic: <text>","panic":true}`, a new instance is made, and each open job is opened
 * again in it under its own handle when next used. A trap that is not a panic (memory exhausted) is a refusal "trap: ...".
 * The module's memory never shrinks: it goes back to the browser only when nothing holds the session any more.
 */

/** What the module exports (it imports nothing) */
interface CoreExports {
    memory: WebAssembly.Memory;
    input_alloc(len: number): number;
    out_ptr(): number;
    out_free(): void;
    take_panic(): number;
    open_builtin_job(handle: number): number;
    open_job(dataLen: number, handle: number): number;
    run_job(handle: number): number;
    close_job(handle: number): number;
    job_sizes(handle: number): number;
    output_lines_preflight(): number;
    panic_for_test(): void;
}

/** The module's memory now, the largest it was, and the counts of instances, traps, calls and answer bytes */
export interface CoreStats {
    memory_bytes: number;
    instances: number;
    traps: number;
    panics: number;
    reopened: number;
    peak_memory: number;
    calls: number;
    largest_answer: number;
    answer_bytes: number;
    /** ms inside `run_job` alone */
    export_ms: number;
    /** ms of the whole runJob: encoding and writing the request, reading the answer */
    run_ms: number;
}

/** The Node add-on's exports (scripts/blast/blast.core.ts CoreBinding), with the texts in place of the paths */
interface CoreSession {
    openJobText(dataText: string, radiusText?: string): string;
    runJob(handle: number, request: string): string;
    closeJob(handle: number): boolean;
    jobSizes(handle: number): string;
    /** The output lines' preflight of a config (JSON text): each drop's eligible status, from the config alone */
    outputLinesPreflight(config: string): string;
    panicCaughtForTest(): string;
    wasmStats(): CoreStats;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function coreOf(module: WebAssembly.Module): CoreSession {
    let x!: CoreExports;
    let generation = 0;
    const jobs = new Map<number, { bytes: Uint8Array; data_len: number | undefined; generation: number }>();
    const stats = { instances: 0, traps: 0, panics: 0, reopened: 0, peak_memory: 0, calls: 0, largest_answer: 0, answer_bytes: 0, export_ms: 0, run_ms: 0 };
    const clock = typeof performance === 'undefined' ? Date.now : () => performance.now();

    function fresh() {
        x = new WebAssembly.Instance(module, {}).exports as unknown as CoreExports;
        generation++;
        stats.instances++;
    }
    fresh();

    function put(bytes: Uint8Array) {
        const at = x.input_alloc(bytes.length) >>> 0;
        new Uint8Array(x.memory.buffer, at, bytes.length).set(bytes);
    }

    function take(len: number): string {
        len >>>= 0;
        const at = x.out_ptr() >>> 0;
        const text = decoder.decode(new Uint8Array(x.memory.buffer, at, len));
        x.out_free();
        const bytes = x.memory.buffer.byteLength;
        if (bytes > stats.peak_memory) stats.peak_memory = bytes;
        stats.calls++;
        stats.answer_bytes += len;
        if (len > stats.largest_answer) stats.largest_answer = len;
        return text;
    }

    /** After a trap: the panic hook's refusal (or a trap's), and a new instance */
    function trapped(error: Error): string {
        stats.traps++;
        let text: string | undefined;
        try {
            const n = x.take_panic() >>> 0;
            if (n > 0) text = take(n);
        } catch {
            text = undefined;
        }
        if (text !== undefined) stats.panics++;
        fresh();
        return text ?? JSON.stringify({ ok: false, refused: `trap: ${error.message}`, panic: true });
    }

    /** A call into the module that may trap: its answer text, or the trap's refusal */
    function guarded(call: () => number): string {
        let n: number;
        try {
            n = call();
        } catch (error) {
            if (error instanceof WebAssembly.RuntimeError) return trapped(error);
            throw error;
        }
        return take(n);
    }

    function openIn(bytes: Uint8Array, data_len: number | undefined, handle: number): string {
        put(bytes);
        return guarded(() => data_len === undefined ? x.open_builtin_job(handle) : x.open_job(data_len, handle));
    }

    /** The job's session in this instance (opened again after a trap) */
    function ready(handle: number) {
        const job = jobs.get(handle);
        if (job === undefined || job.generation === generation) return;
        const answer = JSON.parse(openIn(job.bytes, job.data_len, handle));
        if (answer.ok !== true) throw new Error(`the core refused to open job ${handle} again: ${answer.refused}`);
        job.generation = generation;
        stats.reopened++;
    }

    return {
        openJobText(data_text, radius_text) {
            const data = encoder.encode(data_text);
            let bytes = data;
            let data_len: number | undefined;
            if (radius_text !== undefined) {
                const radius = encoder.encode(radius_text);
                data_len = data.length;
                bytes = new Uint8Array(data.length + radius.length);
                bytes.set(data);
                bytes.set(radius, data.length);
            }
            const text = openIn(bytes, data_len, 0);
            const answer = JSON.parse(text);
            if (answer.ok === true) jobs.set(answer.handle, { bytes, data_len, generation });
            return text;
        },
        runJob(handle, request) {
            ready(handle);
            const t0 = clock();
            put(encoder.encode(request));
            const t1 = clock();
            const text = guarded(() => {
                const n = x.run_job(handle);
                stats.export_ms += clock() - t1;
                return n;
            });
            stats.run_ms += clock() - t0;
            return text;
        },
        closeJob(handle) {
            const job = jobs.get(handle);
            jobs.delete(handle);
            if (job !== undefined && job.generation !== generation) return true;
            return x.close_job(handle) === 1;
        },
        jobSizes(handle) {
            ready(handle);
            return guarded(() => x.job_sizes(handle));
        },
        outputLinesPreflight(config) {
            put(encoder.encode(config));
            return guarded(() => x.output_lines_preflight());
        },
        panicCaughtForTest() {
            return guarded(() => { x.panic_for_test(); return 0; });
        },
        wasmStats() {
            const bytes = x.memory.buffer.byteLength;
            if (bytes > stats.peak_memory) stats.peak_memory = bytes;
            return { memory_bytes: bytes, ...stats };
        },
    };
}

/** A job of the core, opened on the game data: the call the run backend makes, and its close */
export interface CoreJob {
    run(request: string): string;
    close(): void;
    stats(): CoreStats;
}

/** The output lines' preflight of a config's text, on a session of its own (no job): what planning reads before a run */
export function preflightOf(module: WebAssembly.Module): (config: string) => string {
    let session: CoreSession | undefined;
    return config => (session ??= coreOf(module)).outputLinesPreflight(config);
}

/** Opens a job in a new instance of the module; throws where the core refuses the data */
export function openCoreJob(module: WebAssembly.Module, data_text: string, radius_text?: string): CoreJob {
    const session = coreOf(module);
    const opened = JSON.parse(session.openJobText(data_text, radius_text));
    if (opened.ok !== true) throw new Error(`the core refused the job: ${opened.refused}`);
    const handle = opened.handle as number;
    let closed = false;
    return {
        run(request) {
            if (closed) throw new Error(`no job ${handle}: the worker simulator session is closed.`);
            return session.runJob(handle, request);
        },
        close() {
            if (closed) return;
            closed = true;
            session.closeJob(handle);
        },
        stats: () => session.wasmStats(),
    };
}

/**
 * Bind through the engine instance that executes the task. Importing a second
 * copy of the engine here would give the worker a different backend slot.
 */
export function openWorkerAttempt<Counts>(module: WebAssembly.Module, data: string,
    bind: <T>(owner: { core: CoreJob; periodic_stock: boolean }, work: () => T, report?: (counts: Counts) => void) => T) {
    const job = openCoreJob(module, data);
    const owner = { core: job, periodic_stock: true };
    let active = false;
    let closed = false;
    return {
        stats: job.stats,
        run<T>(work: () => T, report?: (counts: Counts) => void): T {
            if (closed) throw new Error("The worker simulator session is closed.");
            if (active) throw new Error("The worker simulator session is active.");
            active = true;
            let result!: T;
            const errors: unknown[] = [];
            const receipt: { snapshot?: { counts: Counts } } = {};
            const capture = (counts: Counts) => { receipt.snapshot = { counts }; };
            try {
                result = bind(owner, work, report ? capture : undefined);
            } catch (error) {
                errors.push(error);
            } finally {
                active = false;
            }
            if (receipt.snapshot && report) {
                try {
                    report(receipt.snapshot.counts);
                } catch (error) {
                    errors.push(error);
                }
            }
            if (errors.length === 1) throw errors[0];
            if (errors.length > 1) {
                const first = errors[0];
                const nested = first instanceof Error && "errors" in first ? first.errors : undefined;
                const failures = Array.isArray(nested) && nested.length && first instanceof Error && first.cause === nested[0]
                    ? [...nested, ...errors.slice(1)] : errors;
                throw new AggregateError(failures, "Worker task and report failed", { cause: failures[0] });
            }
            return result;
        },
        close() {
            if (active) throw new Error("The worker simulator session is active.");
            if (closed) return;
            closed = true;
            job.close();
        },
    };
}
