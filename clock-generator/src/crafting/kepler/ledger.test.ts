import { expect, test, vi } from "vitest";
import { beginTickLoop, tickLedgerOn, withTickLedger } from "../tick-ledger";
import { withComparisonLedger, type ComparisonCost } from "./ledger";

const request = { runId: 1, requestId: "test", inputKey: "key", ordinaryRevision: "rev" };
test("one outer ledger accounts for missing loops, batch members, cancellation and partial steps", () => {
    const reports: ComparisonCost[] = [];
    let cancelled = false;
    const core = { run: () => '{"ok":true}', batch: () => { cancelled = true; throw Error("cancelled"); } };
    const backend: import("../plan/run-backend").RunBackend = { core };
    expect(() => withComparisonLedger(request, backend, report => reports.push(report), () => {
        beginTickLoop("simulate_step", () => 9);
        backend.core.run("{}");
        backend.core.batch!(["{}", "{}"]);
        return { kind: "verified" } as const;
    }, () => cancelled)).toThrow("cancelled");
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ outcome: "cancelled", dispatches: 2, batch_members: 2, unknown: 3, refused: 0,
        ledger: { rows: [{ ticks: 9 }] } });
    expect(backend.core).toBe(core);
    expect(tickLedgerOn()).toBe(false);
});

test("abstention costs zero dispatches, nested ledgers fail closed", () => {
    const reports: ComparisonCost[] = [];
    const run = () => withComparisonLedger(request, { core: { run: () => "" } }, r => reports.push(r),
        () => ({ kind: "abstain", reason: "rate" } as const));
    run();
    expect(reports[0]).toMatchObject({ dispatches: 0, outcome: "abstain", reason: "rate" });
    expect(() => withTickLedger(() => {}, run)).toThrow();
});

test("a batch distinguishes exposed steps and missing costs without logging input", () => {
    const reports: ComparisonCost[] = [];
    const backend = { core: { run: () => "", batch: (_requests: string[]) => ({
        answers: ['{"ok":true,"loop_ledger":{"span":{"stepped":4}}}', '{"ok":true,"loops":{"other":1}}', "bad"], memberMs: [],
    }) } };
    withComparisonLedger({ ...request, config: "secret" } as typeof request, backend, r => reports.push(r), () => {
        backend.core.batch(["secret", "secret", "secret"]);
        return { kind: "rejected", reason: "incomplete" };
    });
    expect(reports[0]).toMatchObject({ outcome: "rejected", reason: "incomplete", attempts: 3, dispatches: 1, batch_members: 3, unknown: 2 });
    expect(JSON.stringify(reports)).not.toContain("secret");
});

test("one valid loop cannot hide malformed work in the same answer", () => {
    const answers = [
        { loops: { span: 4, loss: -1 } },
        { loop_ledger: { span: { stepped: 4 }, fill: {} } },
        { loop_ledger: { span: { stepped: 4 }, loss: { stepped: 0.5 } } },
        { loop_ledger: { span: { stepped: 4, left_out: -1 } } },
        { loops: { span: 0, loss: null } },
    ].map(fields => JSON.stringify({ ok: true, ...fields }));
    const backend = { core: { run: () => "", batch: (_requests: string[]) => ({ answers, memberMs: [] }) } };
    const report = vi.fn();
    withComparisonLedger(request, backend, report, () => {
        backend.core.batch(answers);
        return { kind: "rejected", reason: "incomplete" };
    });
    expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ attempts: 5, unknown: 4 }));
});
