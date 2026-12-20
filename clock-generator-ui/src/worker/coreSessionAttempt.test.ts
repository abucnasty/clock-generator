import { expect, it } from "vitest";
import data from "../../../clock-generator/resources/data-filtered.json?raw";
import { core_module } from "../test/coreWasm";
import { openCoreJob, openWorkerAttempt, type CoreJob } from "./coreSession";

it("rejects a stale call before it can reach a retired WASM handle", () => {
    const job = openCoreJob(core_module, data);
    job.close();
    const calls = job.stats().calls;
    expect(() => job.run("{}")).toThrow(/closed/);
    expect(job.stats().calls).toBe(calls);
});

it("keeps a worker job for its own tasks and rejects calls after retirement", () => {
    const jobs: CoreJob[] = [];
    function bind<T>(backend: { core: CoreJob; periodic_stock: boolean }, work: () => T): T {
        expect(backend.periodic_stock).toBe(true);
        jobs.push(backend.core);
        return work();
    }
    const first = openWorkerAttempt(core_module, data, bind);
    try {
        expect(() => first.run(() => { throw Error("cancelled"); })).toThrow("cancelled");
        expect(first.run(() => 7)).toBe(7);
        expect(jobs[0]).toBe(jobs[1]);
        expect(() => first.run(() => first.close())).toThrow(/active/);
    } finally {
        first.close();
        first.close();
    }
    expect(() => first.run(() => 0)).toThrow(/closed/);
    expect(() => jobs[0].run("{}")).toThrow(/closed/);
    const second = openWorkerAttempt(core_module, data, bind);
    try {
        second.run(() => {
            const next = jobs[jobs.length - 1];
            expect(next).not.toBe(jobs[0]);
            expect(JSON.parse(next.run("{}")).ok).toBe(false);
        });
    } finally {
        second.close();
    }
});

it("preserves primary, cleanup and report errors in order", () => {
    const primary = Error("simulation");
    const cleanup = Error("cleanup");
    const delivery = Error("delivery");
    function bind<T>(_owner: { core: CoreJob }, _work: () => T, report?: (calls: number) => void): T {
        report?.(1);
        throw Object.assign(Error("multiple"), { cause: primary, errors: [primary, cleanup] });
    }
    const attempt = openWorkerAttempt<number>(core_module, data, bind);
    let caught: unknown;
    try {
        attempt.run(() => 3, () => { throw delivery; });
    } catch (error) {
        caught = error;
    } finally {
        attempt.close();
    }
    expect(caught).toMatchObject({ cause: primary, errors: [primary, cleanup, delivery] });
});

it("releases both scopes before a worker report closes the job and starts fallback", () => {
    let bound = false;
    function bind<T>(owner: { core: CoreJob }, work: () => T, report?: (calls: number) => void): T {
        if (bound) throw Error("nested binding");
        bound = true;
        try {
            owner.core.run("{}");
            return work();
        } finally {
            try {
                report?.(owner.core.stats().calls);
            } finally {
                bound = false;
            }
        }
    }
    const first = openWorkerAttempt<number>(core_module, data, bind);
    const before = first.stats().calls;
    const primary = Error("worker task");
    const secondary = Error("worker report");
    let caught: unknown;
    let replacement = 0;
    try {
        first.run(() => {
            expect(() => first.run(() => 1)).toThrow(/active/);
            throw primary;
        }, calls => {
            expect(bound).toBe(false);
            expect(calls).toBe(before + 1);
            expect(first.stats().calls).toBe(calls);
            first.close();
            const next = openWorkerAttempt<number>(core_module, data, bind);
            try {
                replacement = next.run(() => 7, () => next.close());
            } finally {
                next.close();
            }
            throw secondary;
        });
    } catch (error) {
        caught = error;
    } finally {
        first.close();
    }
    expect(replacement).toBe(7);
    expect(caught).toMatchObject({ cause: primary, errors: [primary, secondary] });
    expect(() => first.run(() => 1)).toThrow(/closed/);
});
