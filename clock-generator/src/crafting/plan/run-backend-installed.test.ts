import { expect, test, vi } from "vitest";
import { sample } from "../../../tests/configs/kepler-chest";
import { parseConfigFromObject } from "../../config/config-browser";
import { openNativeSession, useNativeSimulator } from "../../core-node";
import { withTickLedger } from "../tick-ledger";
import { currentRunMemo, withQuietSampledStarts, withRunMemo } from "./run-memo";
import { assertBackendCanOpen, assertBackendUnbound, backendTaskActive, backendOwner, beginPrefetchedRuns, currentRunBackend, freshRunBackend,
    installRunBackend, registerRunBackend, replaceOwnedRunBackend, runBackendCounts, runObservation,
    withInstalledTask, withRunBackend, type RunBackend, type TaskCounts } from "./run-backend";

const accepted = '{"ok":true,"probe":2,"loops":{"span":7}}';
const refused = '{"ok":false,"refused":"limit"}';
const config = () => parseConfigFromObject(sample());

function installed(owner: RunBackend | undefined, work: () => void) {
    const previous = currentRunBackend();
    installRunBackend(owner);
    try {
        work();
    } finally {
        installRunBackend(previous);
    }
}

test("quiet proof and direct requests use the frozen job while reporting only this span", () => {
    const proof = { begin: vi.fn(), end: vi.fn(), counts: vi.fn(() => undefined) };
    const core = Object.freeze({
        run(text: string) {
            expect(this).toBe(core);
            return text === "limit" ? refused : accepted;
        },
    });
    const owner = Object.freeze({ core, proof_cache: proof });
    installed(owner, () => {
        const build = config();
        const ask = () => runObservation(build, {}, "probe", true);
        expect(ask()).toBe(2);
        const before = runBackendCounts()!;
        proof.counts.mockClear();
        withQuietSampledStarts(() => {
            const memo = currentRunMemo();
            const result = withInstalledTask(() => withRunMemo(() => {
                expect(currentRunMemo()).toBe(memo);
                const view = currentRunBackend()!;
                expect(backendOwner(view)).toBe(owner);
                expect(view.core.batch).toBeUndefined();
                expect(view.core.run("limit")).toBe(refused);
                expect(view.core.run("proof")).toBe(accepted);
                return ask();
            }), counts => {
                expect(currentRunBackend()).toBe(owner);
                expect(proof.counts).not.toHaveBeenCalled();
                expect(proof.end).not.toHaveBeenCalled();
                expect(counts).toMatchObject({ dispatches: 3, members: 3, refused: 1, answered: { observation: 1 } });
                expect(counts.core_ms).toBe(runBackendCounts()!.core_ms - before.core_ms);
                counts.answered.observation = 99;
            });
            expect(result).toBe(2);
            expect(currentRunMemo()).toBe(memo);
        }, true);
        expect(proof.begin).toHaveBeenCalledExactlyOnceWith(true);
        expect(proof.end).toHaveBeenCalledTimes(1);
        expect(runBackendCounts()!.answered.observation).toBe(2);
        expect(owner.core).toBe(core);
    });
});

test("no eager open, one lazy installation inside a memo, fresh keeps the same owner", () => {
    const owner = { core: { run: () => accepted }, fresh: vi.fn(), proof_cache: {
        begin: vi.fn(), end: vi.fn(), counts: vi.fn(),
    } };
    const open = vi.fn(() => {
        assertBackendCanOpen(); // openNativeSession entry
        installRunBackend(owner);
    });
    installed(undefined, () => {
        registerRunBackend(open);
        try {
            const reports: TaskCounts[] = [];
            withInstalledTask(() => {
                expect(() => installRunBackend(owner)).toThrow(/owner/);
            }, receipt => reports.push(receipt));
            expect(open).not.toHaveBeenCalled();
            withInstalledTask(() => {
                withRunMemo(() => currentRunBackend()!.core.run("{}"));
                expect(freshRunBackend()).toBe(true);
                currentRunBackend()!.core.run("{}");
            }, receipt => reports.push(receipt));
            expect(reports.map(row => row.dispatches)).toEqual([0, 2]);
            expect(currentRunBackend()).toBe(owner);
            expect(open).toHaveBeenCalledTimes(1);
            expect(owner.fresh).toHaveBeenCalledTimes(1);
            expect(owner.proof_cache.begin).toHaveBeenCalledTimes(1);
            expect(owner.proof_cache.end).toHaveBeenCalledTimes(1);
            expect(owner.proof_cache.counts).not.toHaveBeenCalled();
        } finally {
            useNativeSimulator();
        }
    });
});

test("a failed lazy proof begin releases the owner and a retry can install", () => {
    const failure = Error("begin");
    const owner = { core: { run: () => accepted }, proof_cache: {
        begin: vi.fn().mockImplementationOnce(() => { throw failure; }), end: vi.fn(), counts: vi.fn(),
    } };
    installed(undefined, () => {
        const open = vi.fn(() => {
            expect(() => currentRunBackend()).toThrow(/recursive/i);
            expect(() => assertBackendUnbound()).toThrow(/owner/);
            installRunBackend(owner);
        });
        registerRunBackend(open);
        try {
            const report = vi.fn();
            const run = () => withInstalledTask(() => withRunMemo(() => currentRunBackend()!.core.run("{}")), report);
            expect(run).toThrow(failure);
            expect(runBackendCounts()).toBeUndefined();
            expect(run()).toBe(accepted);
            expect(open).toHaveBeenCalledTimes(2);
            expect(report.mock.calls.map(call => (call[0] as TaskCounts).dispatches)).toEqual([0, 1]);
        } finally {
            useNativeSimulator();
        }
    });
});

test("the real registered native opener can install once under quiet ownership", () => {
    installed(undefined, () => {
        const handle: { close?: () => void } = {};
        registerRunBackend(() => { handle.close = openNativeSession(); });
        try {
            const report = vi.fn();
            withQuietSampledStarts(() => withInstalledTask(() => currentRunBackend()!.core.run("{}"), report), true);
            expect(report.mock.calls[0][0]).toMatchObject({ dispatches: 1, members: 1, missing_replies: 0 });
            expect(runBackendCounts()?.proof_cache).toBeDefined();
        } finally {
            handle.close?.();
            useNativeSimulator();
        }
    });
});

test("a parent batch survives, local discarded answers reach the existing ledger once", () => {
    const core = Object.freeze({
        run: () => accepted,
        batch(requests: string[]) {
            expect(this).toBe(core);
            return { answers: requests.map(() => accepted), memberMs: [] };
        },
    });
    installed({ core }, () => {
        const build = config();
        const batch = () => beginPrefetchedRuns(() => [[build, {}]]);
        const parent = batch()!;
        const report = vi.fn();
        withInstalledTask(() => expect(batch()).toBeUndefined(), report);
        expect(batch()).toBeUndefined();
        parent.end();
        let ticks = 0;
        withTickLedger(ledger => { ticks = ledger.rows.reduce((sum, row) => sum + row.ticks, 0); }, () => {
            withInstalledTask(() => {
                const pending = batch()!;
                pending.end();
                pending.end();
            }, report);
        }, { read_shadows: false });
        expect(ticks).toBe(7);
        expect(report.mock.calls[0][0]).toMatchObject({ dispatches: 0, unused: 0 });
        expect(report.mock.calls[1][0]).toMatchObject({ dispatches: 1, batch_members: 1, unused: 1 });
    });
});

test("batch loss, panic and cleanup errors keep the original failure and restore before delivery", () => {
    const primary = Error("batch");
    const cleanup = Error("end");
    const delivery = Error("delivery");
    const owner = { core: { run: () => '{"ok":true,"panic":true,"probe":2}', batch() { throw primary; } },
        proof_cache: { begin: vi.fn(), end: vi.fn(), counts: vi.fn() } };
    installed(owner, () => {
        const build = config();
        runObservation(build, {}, "probe", true);
        owner.proof_cache.end.mockImplementationOnce(() => { throw cleanup; });
        let caught: unknown;
        try {
            withInstalledTask(() => withRunMemo(() => {
                runObservation(build, {}, "probe", true);
                currentRunBackend()!.core.batch!(["a", "b"]);
            }), counts => {
                expect(counts).toMatchObject({ dispatches: 2, members: 3, missing_replies: 2, panics: 1 });
                expect(currentRunBackend()).toBe(owner);
                expect(withInstalledTask(() => 9)).toBe(9);
                throw delivery;
            });
        } catch (error) {
            caught = error;
        }
        expect(caught).toMatchObject({ cause: primary, errors: [primary, cleanup, delivery] });
        expect(runBackendCounts()!.panics).toBe(2);
    });
});

test("owners cannot overlap, replace, or reuse a captured task view", () => {
    const owner = { core: { run: () => accepted } };
    installed(owner, () => {
        const detached = { core: { run: () => accepted } };
        const report = vi.fn();
        const view = withInstalledTask(() => {
            expect(backendTaskActive()).toBe(true);
            expect(() => withRunBackend(detached, () => 0)).toThrow(/owner/);
            expect(() => withInstalledTask(() => 0)).toThrow(/owner/);
            expect(() => replaceOwnedRunBackend(owner, undefined)).toThrow(/owner/);
            expect(() => installRunBackend(owner)).toThrow(/owner/);
            expect(() => registerRunBackend(vi.fn())).toThrow(/owner/);
            return currentRunBackend()!;
        });
        expect(backendTaskActive()).toBe(false);
        expect(() => view.core.run("{}")).toThrow(/closed/);
        withRunBackend(detached, () => {
            expect(backendTaskActive()).toBe(true);
            expect(() => withInstalledTask(() => 0, report)).toThrow(/owner/);
            currentRunBackend()!.core.run("{}");
        }, report);
        expect(report).toHaveBeenCalledTimes(1);
        expect(report.mock.calls[0][0].dispatches).toBe(1);
        expect(currentRunBackend()).toBe(owner);
    });
});

test("declared async work never enters and an unexpected thenable releases the scope", () => {
    const entered = vi.fn();
    const report = vi.fn();
    expect(() => withInstalledTask(async () => { entered(); await Promise.resolve(); }, report)).toThrow(/synchronous/);
    expect(entered).not.toHaveBeenCalled();
    expect(() => withInstalledTask(() => Promise.resolve(1), report)).toThrow(/synchronous/);
    expect(report).toHaveBeenCalledTimes(1);
    expect(backendTaskActive()).toBe(false);
});
