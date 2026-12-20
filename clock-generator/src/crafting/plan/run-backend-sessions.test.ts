import { expect, test, vi } from "vitest";
import { sample } from "../../../tests/configs/kepler-chest";
import { parseConfigFromObject } from "../../config/config-browser";
import { encodeBlueprintFile } from "../../blueprints/serde";
import { CollectingLogger } from "../../common/logger";
import { readFileSync } from "node:fs";
import { parseBundledData } from "../../data/bundled-data";
import { DATA_FILE, openNativeSession, useNativeSimulator, openNativeAttempt } from "../../core-node";
import { generateClockAlternatives } from "../alternatives";
import { assessKepler } from "../kepler/isolated";
import { proposeChest } from "../kepler/propose";
import { completeProof } from "../kepler/verify";
import { withTickLedger } from "../tick-ledger";
import { clockFromWindows } from "./unclocked-run";
import { withRunMemo } from "./run-memo";
import { canonicalKey } from "./canonical-key";
import { backendRun, freshRunBackend, beginPrefetchedRuns, currentRunBackend, installRunBackend, runBackendCounts, runObservation, withRunBackend, type RunBackend, currentRunMemo } from "./run-backend";

// Exercises only existing exports so the predecessor can demonstrate the leak.
test("a fresh native job does not report the previous job's proof epoch", () => {
    const previous = currentRunBackend();
    const close = openNativeSession();
    try {
        withRunMemo(() => undefined);
        expect(runBackendCounts()?.proof_cache).toBeDefined();
        expect(freshRunBackend()).toBe(true);
        expect(runBackendCounts()?.proof_cache).toBeUndefined();
    } finally {
        close();
        installRunBackend(previous);
    }
});

test("a native report can retire the task and immediately run fallback after a throw", () => {
    const previous = currentRunBackend();
    const attempt = openNativeAttempt();
    const failure = Error("primary");
    const events: string[] = [];
    try {
        expect(() => attempt.run(() => {
            expect(() => attempt.run(() => 1)).toThrow(/owner/);
            currentRunBackend()!.core.run("{}");
            throw failure;
        }, counts => {
            expect(currentRunBackend()).toBe(previous);
            expect(counts.members).toBe(1);
            attempt.close();
            events.push("closed");
            const next = openNativeAttempt();
            try {
                next.run(() => events.push("fallback"), snapshot => expect(snapshot.members).toBe(0));
            } finally {
                next.close();
            }
        })).toThrow(failure);
        expect(events).toEqual(["closed", "fallback"]);
        expect(() => attempt.run(() => 1)).toThrow(/closed/);
    } finally {
        attempt.close();
    }
});

test("a frozen owner never exposes a reusable task binding", () => {
    const previous = currentRunBackend();
    const core = Object.freeze(fake(1).core);
    const fresh = vi.fn();
    const owner = Object.freeze({ core, fresh });
    const stale = withRunBackend(owner, () => currentRunBackend()!, () => {
        expect(currentRunBackend()).toBe(previous);
        expect(withRunBackend(owner, () => 2)).toBe(2);
    });
    expect(owner.core).toBe(core);
    expect(() => stale.core.run("{}")).toThrow(/closed/);
    expect(() => stale.core.batch!(["{}"])).toThrow(/closed/);
    expect(() => stale.fresh!()).toThrow(/closed/);
    withRunBackend(owner, () => {
        expect(() => stale.core.run("{}")).toThrow(/closed/);
        expect(currentRunBackend()!.core.run("{}")).toContain("probe");
    });
    expect(fresh).not.toHaveBeenCalled();
});

test("work, proof cleanup, snapshot and report errors survive in order", () => {
    const previous = currentRunBackend();
    const primary = Error("work");
    const cleanup = Error("end");
    const snapshot = Error("counts");
    const delivery = Error("report");
    const owner = { ...fake(1), proof_cache: {
        begin: vi.fn(), end() { throw cleanup; }, counts() { throw snapshot; },
    } };
    let caught: unknown;
    try {
        withRunBackend(owner, () => withRunMemo(() => {
            currentRunBackend()!.core.run("{}");
            throw primary;
        }), counts => {
            expect(currentRunBackend()).toBe(previous);
            expect(counts.members).toBe(1);
            throw delivery;
        });
    } catch (error) {
        caught = error;
    }
    expect(caught).toMatchObject({ cause: primary, errors: [primary, cleanup, snapshot, delivery] });
    expect(currentRunBackend()).toBe(previous);
});

test.each([true, false])("a malformed unused member cannot hide later ledger work, fresh=%s", fresh => {
    const config = parseConfigFromObject(sample());
    const batch = vi.fn(() => ({ answers: ["{", "null", JSON.stringify({ ok: true, loops: { span: 9 } })], memberMs: [] }));
    const report = vi.fn();
    const owner = { core: { run: vi.fn(), batch }, fresh: vi.fn(), proof_cache: {
        begin: vi.fn(), end: () => undefined, counts: () => ({
            epoch: 1, saves: 0, trials: 0, hits: 0, retained_bytes: 0, peak_reserved_bytes: 0,
        }),
    } };
    let ticks = 0;
    withTickLedger(ledger => { ticks = ledger.rows.reduce((sum, row) => sum + row.ticks, 0); }, () => {
        withRunBackend(owner, () => {
            withRunMemo(() => undefined);
            beginPrefetchedRuns(() => [1, 2, 3].map(n => [config, { simulate_window_cycles: n }] as const));
            if (fresh) expect(freshRunBackend()).toBe(true);
        }, report);
    }, { read_shadows: false });
    expect(ticks).toBe(9);
    expect(batch).toHaveBeenCalledTimes(1);
    expect(owner.fresh).toHaveBeenCalledTimes(fresh ? 1 : 0);
    expect(report.mock.calls[0][0]).toMatchObject({ members: 3, unused: 3, malformed: 2 });
    expect(report.mock.calls[0][0].proof_cache?.epoch).toBe(fresh ? undefined : 1);
});

test("reports belong to admitted tasks, even when the same handle runs again", () => {
    const attempt = openNativeAttempt();
    const report = vi.fn();
    try {
        attempt.run(() => withRunMemo(() => undefined), report);
        expect(report.mock.calls[0][0].proof_cache).toBeDefined();
        attempt.run(() => expect(runBackendCounts()?.proof_cache).toBeUndefined(), report);
        expect(() => attempt.run(() => { throw Error("early"); }, report)).toThrow("early");
        expect(report.mock.calls[1][0].proof_cache).toBeUndefined();
        expect(report.mock.calls[2][0].proof_cache).toBeUndefined();
        expect(() => attempt.run(attempt.close)).toThrow(/owner/);
        expect(attempt.run(() => 7)).toBe(7);
        const entered = vi.fn();
        expect(() => attempt.run(async () => { entered(); await Promise.resolve(); })).toThrow(/synchronous/);
        expect(entered).not.toHaveBeenCalled();
        expect(() => attempt.run(() => Promise.resolve(3))).toThrow(/synchronous/);
    } finally {
        attempt.close();
    }
    expect(() => attempt.run(() => 0, report)).toThrow(/closed/);
    expect(report).toHaveBeenCalledTimes(3);
});

test("closing an idle detached job does not disturb an active sibling", () => {
    const idle = openNativeAttempt();
    const active = openNativeAttempt();
    try {
        active.run(() => {
            const installed = currentRunBackend();
            idle.close();
            expect(currentRunBackend()).toBe(installed);
            expect(() => active.close()).toThrow(/owner/);
        });
        expect(() => idle.run(() => 0)).toThrow(/closed/);
        expect(active.run(() => 7)).toBe(7);
    } finally {
        active.close();
        idle.close();
    }
});

test("invalid and async generator tasks cannot acquire a scope or issue a report", () => {
    const attempt = openNativeAttempt();
    const report = vi.fn();
    try {
        expect(() => attempt.run(null as never, report)).toThrow(/synchronous/);
        expect(() => attempt.run(async function* () { yield await Promise.resolve(1); }, report)).toThrow(/synchronous/);
        expect(report).not.toHaveBeenCalled();
        expect(attempt.run(() => 2)).toBe(2);
    } finally {
        attempt.close();
    }
});

test("changed data retires all detached handles before another task can enter", () => {
    const update = useNativeSimulator();
    const data = parseBundledData(readFileSync(DATA_FILE, "utf8"));
    const first = openNativeAttempt();
    const second = openNativeAttempt();
    const report = vi.fn();
    const work = vi.fn();
    try {
        expect(() => first.run(() => update(data))).toThrow(/owner/);
        update(data);
        expect(() => first.run(work, report)).toThrow(/closed/);
        expect(() => second.run(work, report)).toThrow(/closed/);
        expect(work).not.toHaveBeenCalled();
        expect(report).not.toHaveBeenCalled();
        const replacement = openNativeAttempt();
        try {
            expect(replacement.run(() => 2)).toBe(2);
        } finally {
            replacement.close();
        }
    } finally {
        first.close();
        second.close();
    }
});

const refused = JSON.stringify({ ok: false, refused: "fixture refusal" });
const accepted = JSON.stringify({ ok: true, probe: 2 });

test("caught scalar errors retain envelope counts and original error order", () => {
    const config = parseConfigFromObject(sample());
    const report = vi.fn();
    const run = vi.fn().mockReturnValueOnce(refused).mockReturnValueOnce("{")
        .mockReturnValueOnce("{}").mockReturnValueOnce('{"ok":false}').mockReturnValueOnce(accepted);
    withRunBackend({ core: { run } }, () => {
        const ask = () => runObservation(config, {}, "probe", true);
        expect(ask).toThrow(/fixture refusal/);
        expect(ask).toThrow(/Simulator request failed/);
        expect(ask).toThrow(/expected an ok flag/);
        expect(ask).toThrow(/Malformed simulator refusal/);
        expect(ask()).toBe(2);
    }, report);
    expect(run).toHaveBeenCalledTimes(5);
    expect(report.mock.calls[0][0]).toMatchObject({ dispatches: 5, members: 5, refused: 1,
        malformed: 3, missing_replies: 0, answered: { observation: 1 } });
});

test("prefetched refusals count once and unused bad text stays lazy", () => {
    const config = parseConfigFromObject(sample());
    const batch = vi.fn(() => ({ answers: [refused, "{", refused, accepted], memberMs: [] }));
    const run = vi.fn(() => accepted);
    const report = vi.fn();
    withRunBackend({ core: { run, batch } }, () => {
        const pending = beginPrefetchedRuns(() => [1, 2, 3, 4].map(n => [config, { simulate_window_cycles: n }] as const));
        expect(() => backendRun(config, { simulate_window_cycles: 1 }, {
            alwaysEnabledByConfig: () => new Set<string>(), setFractionalStart: vi.fn(),
        })).toThrow(/fixture refusal/);
        pending!.end();
    }, report);
    expect(batch).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
    expect(report.mock.calls[0][0]).toMatchObject({ dispatches: 1, members: 4, batch_members: 4,
        refused: 2, malformed: 1, missing_replies: 0, unused: 3 });
});

test("the ledger receives unused work exactly once", () => {
    const config = parseConfigFromObject(sample());
    const batch = vi.fn(() => ({ answers: [JSON.stringify({ ok: true, loops: { span: 7 } })], memberMs: [] }));
    const report = vi.fn();
    let ticks = 0;
    withTickLedger(ledger => { ticks = ledger.rows.reduce((sum, row) => sum + row.ticks, 0); }, () => {
        withRunBackend({ core: { run: vi.fn(), batch } }, () => {
            const pending = beginPrefetchedRuns(() => [[config, {}]]);
            pending!.end();
            pending!.end();
        }, report);
    }, { read_shadows: false });
    expect(ticks).toBe(7);
    expect(batch).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0][0]).toMatchObject({ members: 1, unused: 1 });
});

test("caught short, overlong and lost batches retain all known work", () => {
    const config = parseConfigFromObject(sample());
    const report = vi.fn();
    const batch = vi.fn().mockReturnValueOnce({ answers: [refused] })
        .mockReturnValueOnce({ answers: [accepted, "{", refused] })
        .mockImplementationOnce(() => { throw Error("lost batch"); });
    withRunBackend({ core: { run: vi.fn(), batch } }, () => {
        const ask = () => beginPrefetchedRuns(() => [[config, {}], [config, { cold_start: true }]]);
        expect(ask).toThrow(/Malformed simulator batch/);
        expect(ask).toThrow(/Malformed simulator batch/);
        expect(ask).toThrow(/lost batch/);
    }, report);
    expect(batch).toHaveBeenCalledTimes(3);
    expect(report.mock.calls[0][0]).toMatchObject({ dispatches: 3, members: 6, batch_members: 6,
        refused: 1, malformed: 1, malformed_batches: 2, extra_replies: 1, missing_replies: 3, unused: 3 });
});

function fake(value: number): RunBackend {
    const run = () => JSON.stringify({ ok: true, probe: value });
    return { core: { run, batch: requests => ({ answers: requests.map(run), memberMs: [] }) } };
}

test("restore the previous job, pending batch and counters on success and failure", () => {
    const config = parseConfigFromObject(sample());
    const previous = currentRunBackend();
    const outer = fake(1);
    const inner = fake(2);
    const batch = () => beginPrefetchedRuns(() => [[config, {}]]);
    installRunBackend(outer);
    try {
        const pending = batch();
        expect(pending).toBeDefined();
        const before = runBackendCounts();
        for (const fail of [false, true]) {
            const report = vi.fn();
            const execute = () => withRunBackend(inner, () => {
                expect(currentRunBackend()).not.toBe(inner);
                expect(batch()).toBeDefined(); // intentionally abandon the batch
                expect(runObservation(config, {}, "probe", true)).toBe(2);
                expect(() => installRunBackend(undefined)).toThrow(/owner/);
                expect(() => withRunBackend(fake(3), () => 0)).toThrow(/owner/);
                if (fail) throw Error("cancel");
                return 42;
            }, report);
            if (fail) expect(execute).toThrow("cancel");
            else expect(execute()).toBe(42);
            expect(report).toHaveBeenCalledTimes(1);
            expect(report.mock.calls[0][0]).toMatchObject({ answered: { observation: 1 },
                dispatches: 2, members: 2, batch_members: 1, unused: 1, missing_replies: 0 });
            expect(currentRunBackend()).toBe(outer);
            expect(runBackendCounts()).toEqual(before);
            expect(batch()).toBeUndefined();
        }
        pending!.end();
        batch()!.end();
    } finally {
        installRunBackend(previous);
    }
});

test("an attempt cannot inherit a memo or leak proof state on a throw", () => {
    const previous = currentRunBackend();
    const begin = vi.fn();
    const end = vi.fn(() => undefined);
    const owner = { ...fake(1), proof_cache: { begin, end, counts: () => undefined } };
    withRunMemo(() => expect(() => withRunBackend(owner, () => 0)).toThrow(/memo/));
    expect(() => withRunBackend(owner, () => withRunMemo(() => {
        expect(currentRunMemo()).toBeDefined();
        throw Error("stopped");
    }))).toThrow("stopped");
    expect(begin).toHaveBeenCalledExactlyOnceWith(true);
    expect(end).toHaveBeenCalledTimes(1);
    expect(currentRunMemo()).toBeUndefined();
    expect(() => withRunBackend(owner, () => 1, () => { throw Error("report"); })).toThrow("report");
    expect(currentRunBackend()).toBe(previous);
});

test("a lost reply keeps its dispatch and never turns into a completed run", () => {
    const config = parseConfigFromObject(sample());
    const report = vi.fn();
    const owner = { core: { run() { throw Error("lost"); } } };
    expect(() => withRunBackend(owner, () => runObservation(config, {}, "probe", 1), report)).toThrow(/lost/);
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0][0]).toMatchObject({ answered: { observation: 0 },
        dispatches: 1, members: 1, missing_replies: 1 });
});

test("a forced digest collision cannot reuse another verification judgement", () => {
    const input = { config: { setpoint: 2 }, controls: [7], entity_order: [2, 1], routes: ["a"],
        timing: { period: 480 }, plan: { starts: 12 }, engine: "e", data: "d" };
    const key = (change = {}) => verificationMemoKey("collision", { ...input, ...change })!;
    withRunMemo(() => {
        const memo = currentRunMemo()!;
        expect(memo.judgement(key(), () => "first")).toBe("first");
        expect(memo.judgement(key({ controls: [7] }), () => null)).toBe("first");
        for (const change of [{ config: { setpoint: 3 } }, { controls: [8] }, { entity_order: [1, 2] },
            { routes: ["b"] }, { timing: { period: 481 } }, { plan: { starts: 11 } }, { engine: "E" }, { data: "D" }]) {
            expect(memo.judgement(key(change), () => null)).toBeNull();
        }
        const reordered = { data: input.data, engine: input.engine, ...Object.fromEntries(Object.entries(input).reverse()) };
        expect(verificationMemoKey("collision", Object.assign(reordered, input))).toBe(key());
        expect(key({ unrelated: true })).toBe(key());
        expect(key({ controls: () => 1 })).toBeNull();
        expect(verificationMemoKey(" ", input)).toBeNull();
        for (const field of Object.keys(input)) {
            expect(key({ [field]: "  " })).toBeNull();
            expect(key({ [field]: undefined })).toBeNull();
        }
    });
});

test("ordinary and synthetic work match isolated sessions in both orders and after cancellation", () => {
    const previous = currentRunBackend();
    function capture(synthetic: boolean) {
        const attempt = openNativeAttempt();
        try {
            return attempt.run(() => {
                const config = parseConfigFromObject(sample());
                const logger = new CollectingLogger();
                const ordinary = synthetic ? undefined : generateClockAlternatives(config, { logger });
                const selected = ordinary?.selected_index ?? 0;
                const clock = ordinary ? ordinary.alternatives[selected] : (() => {
                    const proposal = proposeChest(config);
                    if (proposal.kind !== "proposal") throw Error(proposal.reason);
                    const found = assessKepler(config, logger, () =>
                        clockFromWindows(config, proposal.windows, proposal.periodTicks, logger))!.alternatives[0];
                    expect(completeProof(found, proposal, config)).toBe(true);
                    return found;
                })();
                const { answered, panics, proof_cache } = runBackendCounts()!;
                expect(answered.seam).toBeGreaterThan(0);
                const listings = (ordinary?.alternatives ?? [clock]).map(item => ({
                    id: item.id, maker: item.maker, strategy: item.strategy, verdict: item.verdict,
                    ranking: item.ranking, qualification: item.qualification, windows: item.result.clock_windows,
                    schedule: item.result.schedule, bytes: encodeBlueprintFile({ blueprint: item.result.blueprint }),
                    state: item.result.stability_check, proof: item.assessment.proof_ledger,
                    trials: item.assessment.disturbance_trial,
                }));
                return { full: JSON.stringify(ordinary ?? [clock]), listings, order: ordinary?.order, recommendation: ordinary?.recommendation,
                    skipped: ordinary?.skipped_searches, failures: ordinary?.not_made, selected, id: clock.id, verdict: clock.verdict, qualification: clock.qualification,
                    trials: clock.assessment.disturbance_trial, state: clock.result.stability_check,
                    proof: clock.assessment.proof_ledger, ranking: clock.ranking,
                    bytes: encodeBlueprintFile({ blueprint: clock.result.blueprint }), answered, panics, proof_cache };
            });
        } finally {
            attempt.close();
            expect(currentRunBackend()).toBe(previous);
        }
    }
    const ordinary = capture(false);
    const synthetic = capture(true);
    expect(capture(true)).toEqual(synthetic);
    expect(capture(false)).toEqual(ordinary);
    const cancelled = openNativeAttempt();
    try {
        expect(() => cancelled.run(() => withRunMemo(() => {
            currentRunBackend()!.core.run("{}");
            throw Error("cancelled");
        }))).toThrow("cancelled");
    } finally {
        cancelled.close();
        cancelled.close();
    }
    expect(() => cancelled.run(() => 0)).toThrow(/closed/);
    expect(capture(false)).toEqual(ordinary);
    expect(capture(true)).toEqual(synthetic);
}, 120_000);

/** A digest is a lookup hint only. Null means bypass reuse, never a shared key. */
function verificationMemoKey(digest: string, input: {
    config: unknown; controls: unknown; entity_order: unknown; routes: unknown;
    timing: unknown; plan: unknown; engine: string; data: string;
}): string | null {
    const { config, controls, entity_order, routes, timing, plan, engine, data } = input;
    if (![digest, engine, data].every(value => typeof value === "string" && value.trim().length > 0)) return null;
    const fields = [config, controls, entity_order, routes, timing, plan];
    if (fields.some(value => value === undefined || value === null || (typeof value === "string" && !value.trim()))) return null;
    const full = canonicalKey([...fields, engine, data]);
    return full === null ? null : JSON.stringify(["verification", digest, full]);
}
