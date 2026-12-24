import { expect, test, vi } from "vitest";
import { sample, variants } from "../../../tests/configs/kepler-chest";
import { checkDispatches, readsHeldSeries } from "../../../tests/configs/kepler-trace";
import { parseConfigFromObject } from "../../config/config-browser";
import { encodeBlueprintFileBrowser } from "../../blueprints/serde-browser";
import { CircuitReplay } from "../circuit-replay";
import { withStartPhaseProof } from "../trial-core";
import { compareKepler } from "./compare";
import { inputKeyOf } from "./occurrence";
import { openNativeSession } from "../../node";
import { currentRunBackend } from "../plan/run-backend";
import { withComparisonLedger, type ComparisonCost } from "./ledger";
import { proposeChest } from "./propose";
import { completeProof, requireEvidence, verifyComparison, verifyProposal } from "./verify";

const request = { stage: "comparison", pass: "ordinary", wait: null, starts: "sampled" } as const;
const binding = { runId: 1, requestId: "independent", ordinaryRevision: "unused", inputKey: "local" };

function fixture() {
    const config = parseConfigFromObject(sample());
    const proposal = proposeChest(config);
    if (proposal.kind !== "proposal") throw Error(proposal.reason);
    return { config, proposal };
}

const runsIn = (calls: [string][]) => calls.filter(([text]) => !readsHeldSeries(text)).length;

test("an isolated proposal earns its own proof and plain replay without an ordinary clock", () => {
    const { config, proposal } = fixture();
    const close = openNativeSession();
    const backend = currentRunBackend()!;
    const run = vi.spyOn(backend.core, "run");
    try {
        const costs: ComparisonCost[] = [];
        const result = withComparisonLedger(binding, backend, cost => costs.push(cost),
            owner => verifyProposal(config, request, proposal, owner));
        expect(result.kind).toBe("verified");
        if (result.kind !== "verified") throw Error(result.reason);
        const { plan, clock, routes, bytes } = result;
        expect(costs).toMatchObject([{ dispatches: 19, unknown: 0, outcome: "verified" }]);
        expect(plan.shifts).toEqual([0, 40, 80, 120, 160, 200, 240, 280, 320, 360, 400, 440]);
        const wire = checkDispatches(clock, run.mock.calls, run.mock.results.map(r => r.value));
        expect(wire.shifts.sort((a, b) => a - b)).toEqual(plan.shifts);
        expect(plan.recovery).toHaveLength(49);
        expect(clock.return_witnesses).toHaveLength(50);
        expect(routes.size).toBe(3);
        expect(bytes.schedule).toBe(JSON.stringify(clock.result.schedule));
        expect(bytes.blueprint.startsWith("0")).toBe(true);

        // Keep the successful trial and its phase count. Neither changed routes nor a
        // different kind of start evidence may borrow that proof.
        const missing = new Map(routes);
        missing.delete("inserter:" + proposal.arms.iron);
        expect(() => requireEvidence(clock, missing, proposal, config)).toThrow("Invalid comparison routes");
        const altered = structuredClone(clock);
        altered.result.stability_check.as_built!.start_phases_proven = true;
        expect(completeProof(altered, proposal, config)).toBe(false);
        expect(completeProof(clock, proposal, config)).toBe(true);
        requireEvidence(clock, routes, proposal, config);
        const reject = (candidate: typeof proposal, owner = clock) => {
            expect(completeProof(owner, candidate, config)).toBe(false);
            expect(() => requireEvidence(owner, routes, candidate, config)).toThrow();
        };
        const { iron, cable, product } = proposal.arms;
        for (const arms of [
            { iron: cable, cable: iron, product }, { iron, cable: product, product: cable },
            { iron: product, cable, product: iron }, { iron, cable: iron, product },
            { iron: 99, cable, product }, { iron, cable: 99, product }, { iron, cable, product: 99 },
        ]) reject({ ...proposal, arms });
        reject({ ...proposal, periodTicks: proposal.periodTicks + 1 as typeof proposal.periodTicks });
        reject(proposal, { ...clock, judged_output_wait: 1 });
        reject(proposal, { ...clock, ranking: { ...clock.ranking, runs_fast: 0.01 } });
        const longer = structuredClone(clock);
        const period = proposal.periodTicks + 1;
        Object.assign(longer.result.schedule, { counted_ticks: period });
        Object.assign(longer.result.simulation_duration, { ticks: period });
        Object.assign(longer.ranking, { window_cycle_ticks: period });
        for (const row of longer.assessment.proof_ledger!) {
            if (row.status === "proved") Object.assign(row.evidence, { repeat_ticks: period });
        }
        reject({ ...proposal, periodTicks: period as typeof proposal.periodTicks }, longer);
        for (const id of [iron, cable, product]) {
            const other = structuredClone(proposal);
            other.windows["inserter:" + id][0].end++;
            reject(other);
            const borrowed = structuredClone(clock);
            Object.assign(borrowed.result, { clock_windows: other.windows });
            reject(other, borrowed);
        }
        for (const field of ["rounded", "subtick"]) {
            const owner = structuredClone(clock);
            Object.assign(field === "rounded" ? owner : owner.result, { [field]: true });
            reject(proposal, owner);
        }
        reject(proposal, altered);
        expect(runsIn(run.mock.calls)).toBe(19);
    } finally {
        run.mockRestore();
        close();
    }
});

test("same phase count cannot authorize another stage, pass, wait, proof or arm assignment", () => {
    const { config, proposal } = fixture();
    const close = openNativeSession();
    const backend = currentRunBackend()!;
    try {
        const reject = (requested: Parameters<typeof verifyProposal>[1], candidate = proposal) => {
            const report = vi.fn();
            const result = withComparisonLedger(binding, backend, report,
                owner => verifyProposal(config, requested, candidate, owner));
            expect(result).toEqual({ kind: "abstain", reason: "unsupported" });
            expect(report).toHaveBeenCalledWith(expect.objectContaining({ dispatches: 0, attempts: 0 }));
        };
        for (const stage of ["default", "find", "improve", "full", "optimize"] as const) reject({ ...request, stage });
        reject({ ...request, pass: "unrestricted" });
        reject({ ...request, wait: 1 });
        reject({ ...request, starts: "exhaustive" });
        withStartPhaseProof(true, () => reject(request));
        const prior = process.env.CLOCK_PROOF_PHASES;
        try {
            process.env.CLOCK_PROOF_PHASES = "1";
            reject(request);
        } finally {
            if (prior === undefined) delete process.env.CLOCK_PROOF_PHASES;
            else process.env.CLOCK_PROOF_PHASES = prior;
        }
        expect(process.env.CLOCK_PROOF_PHASES).toBe(prior);
        reject(request, { ...proposal, periodTicks: proposal.periodTicks + 1 as typeof proposal.periodTicks });
        const { iron, cable } = proposal.arms;
        reject(request, { ...proposal, arms: { ...proposal.arms, iron: cable, cable: iron } });
        const changed = structuredClone(proposal);
        changed.windows["inserter:" + iron][0].end++;
        reject(request, changed);
    } finally { close(); }
});

test("direct pre-cancellation stops even when the ledger has no cancellation hook", () => {
    const { config, proposal } = fixture();
    const close = openNativeSession();
    const backend = currentRunBackend()!;
    const report = vi.fn();
    try {
        const result = withComparisonLedger(binding, backend, report,
            owner => verifyProposal(config, request, proposal, owner, () => true));
        expect(result).toEqual({ kind: "rejected", reason: "stale" });
        expect(report).toHaveBeenCalledWith(expect.objectContaining({ attempts: 0, dispatches: 0 }));
    } finally { close(); }
});

test.each(["before", "during", "throw", "corrupt", "unknown", "mutation", "encode", "cancel-encode", "throw-encode", "mutate-encode"])(
    "direct verification retains the owner's work on %s", mode => {
        const { config, proposal } = fixture();
        const close = openNativeSession();
        const backend = currentRunBackend()!;
        const core = backend.core;
        const original = core.run.bind(core);
        let cancelled = mode === "before";
        const stopped = () => cancelled;
        const run = vi.spyOn(core, "run").mockImplementationOnce(text => {
            cancelled = mode === "during" || mode === "throw";
            if (mode === "throw" || mode === "corrupt") throw Error("broken owner");
            const answer = original(text);
            if (mode === "unknown") {
                return JSON.stringify({ ...JSON.parse(answer), loop_ledger: { prepare: { stepped: -1 } } });
            }
            if (mode === "mutation") {
                proposal.arms.iron++;
                throw Error("changed proposal");
            }
            return answer;
        });
        const reports: ComparisonCost[] = [];
        try {
            const result = withComparisonLedger(binding, backend, cost => reports.push(cost),
                owner => verifyProposal(config, request, proposal, owner, stopped, file => {
                    if (mode === "encode") proposal.arms.product++;
                    if (mode === "cancel-encode" || mode === "throw-encode") cancelled = true;
                    if (mode === "mutate-encode") config.inserters.reverse();
                    if (mode === "throw-encode" || mode === "mutate-encode") throw Error("encoder stopped");
                    return encodeBlueprintFileBrowser(file);
                }), stopped);
            const failed = mode === "corrupt" || mode === "unknown";
            expect(result).toEqual(failed ? { kind: "error", reason: "engine" }
                : { kind: "rejected", reason: "stale" });
            const calls = mode === "before" ? 0 : (mode.endsWith("encode") || mode === "unknown") ? 19 : 1;
            expect(runsIn(run.mock.calls)).toBe(calls);
            expect(reports).toMatchObject([{ attempts: calls, dispatches: calls,
                unknown: ["throw", "mutation", "corrupt", "unknown"].includes(mode) ? 1 : 0,
                outcome: cancelled ? "cancelled" : result.kind, reason: failed ? "engine" : "stale" }]);
            expect(backend.core).toBe(core);
        } finally {
            run.mockRestore();
            close();
        }
    });

test("public comparison still enters the ambient trial and accounts for dispatch failure", () => {
    const { config } = fixture();
    const versions = { engine: "a", data: "b", options: "default", planning: "1" };
    const close = openNativeSession();
    const core = currentRunBackend()!.core;
    const run = vi.spyOn(core, "run").mockImplementationOnce(() => { throw Error("first dispatch"); });
    try {
        const report = vi.fn();
        const ordinary = { id: "takt_batches_observed", verdict: "stable", qualification: { qualifies: true },
            ranking: { meets_target_rate: true, recovery_untried: false } } as import("./compare").OrdinarySelection;
        const result = withStartPhaseProof(true, () => compareKepler({
            ...binding, type: "kepler-compare", config, inputKey: inputKeyOf(config, versions),
        }, versions, ordinary, report));
        expect(result.reply.outcome).toEqual({ kind: "error", reason: "engine" });
        expect(report).toHaveBeenCalledWith(expect.objectContaining({ dispatches: 1, failure: "throw", unknown: 1 }));
    } finally {
        run.mockRestore();
        close();
    }
});

test.each(["missing", "stale", "detached"])("a %s ledger cannot dispatch through the live backend", mode => {
    const { config, proposal } = fixture();
    const close = openNativeSession();
    const backend = currentRunBackend()!;
    const core = backend.core;
    const run = vi.spyOn(core, "run");
    const report = vi.fn();
    try {
        const bound = mode === "missing" ? undefined : mode === "stale" ? { ...backend } : backend;
        const result = withComparisonLedger(binding, bound, report, owner => {
            if (mode === "detached") backend.core = core;
            return verifyProposal(config, request, proposal, owner);
        });
        expect(result).toEqual({ kind: "error", reason: "engine" });
        expect(run).not.toHaveBeenCalled();
        expect(report).toHaveBeenCalledWith(expect.objectContaining({ attempts: 0, dispatches: 0 }));
    } finally {
        run.mockRestore();
        close();
    }
});

test("a second signal never replaces an earlier cancellation source", () => {
    const { config, proposal } = fixture();
    const close = openNativeSession();
    const backend = currentRunBackend()!;
    const run = vi.spyOn(backend.core, "run");
    const report = vi.fn();
    try {
        const result = withComparisonLedger(binding, backend, report, owner => {
            let withdrawn = false;
            expect(owner.stopped(() => withdrawn)).toBe(false);
            withdrawn = true;
            return verifyProposal(config, request, proposal, owner, () => false);
        });
        expect(result).toEqual({ kind: "rejected", reason: "stale" });
        expect(run).not.toHaveBeenCalled();
        expect(report).toHaveBeenCalledWith(expect.objectContaining({ outcome: "cancelled", attempts: 0 }));
    } finally {
        run.mockRestore();
        close();
    }
});

test("an environment-requested exhaustive comparison cannot publish a sampled proof", () => {
    const { config, proposal } = fixture();
    const close = openNativeSession();
    const reports: ComparisonCost[] = [];
    try {
        vi.stubEnv("CLOCK_PROOF_PHASES", "1");
        const result = withComparisonLedger(binding, currentRunBackend(), cost => reports.push(cost),
            owner => verifyComparison(config, request, proposal, owner, () => false, encodeBlueprintFileBrowser));
        expect(result).toEqual({ kind: "error", reason: "engine" });
        expect(reports).toHaveLength(1);
        expect(reports[0].dispatches).toBe(489);
        expect(reports[0].unknown).toBe(480);
    } finally {
        vi.unstubAllEnvs();
        close();
    }
});

test("ambient comparison cancellation stops before the next native dispatch", () => {
    const { config, proposal } = fixture();
    const close = openNativeSession();
    const backend = currentRunBackend()!;
    const run = vi.spyOn(backend.core, "run");
    const report = vi.fn();
    try {
        const result = withStartPhaseProof(true, () => withComparisonLedger(binding, backend, report,
            owner => verifyComparison(config, request, proposal, owner, () => run.mock.calls.length > 0,
                encodeBlueprintFileBrowser)));
        expect(result).toEqual({ kind: "rejected", reason: "stale" });
        expect(run).toHaveBeenCalledTimes(1);
        expect(report).toHaveBeenCalledWith(expect.objectContaining({ dispatches: 1, outcome: "cancelled" }));
    } finally {
        run.mockRestore();
        close();
    }
});

test("remapped controls prove only their own resolved build", () => {
    const other = fixture();
    const raw = sample();
    const [, edit, arms] = variants.find(([name]) => name === "remapped")!;
    edit(raw);
    const config = parseConfigFromObject(raw);
    const proposal = proposeChest(config);
    if (proposal.kind !== "proposal") throw Error(proposal.reason);
    expect(proposal.arms).toEqual(arms);
    const close = openNativeSession();
    const backend = currentRunBackend()!;
    try {
        const report = vi.fn();
        const wrong = withComparisonLedger(binding, backend, report,
            owner => verifyProposal(other.config, request, proposal, owner));
        expect(wrong).toEqual({ kind: "abstain", reason: "unsupported" });
        expect(report).toHaveBeenCalledWith(expect.objectContaining({ dispatches: 0 }));
        const result = withComparisonLedger(binding, backend, report,
            owner => verifyProposal(config, request, proposal, owner));
        if (result.kind !== "verified") throw Error(result.reason);
        const { clock, routes } = result;
        expect(completeProof(clock, proposal, config)).toBe(true);
        requireEvidence(clock, routes, proposal, config);
        expect(completeProof(clock, proposal, other.config)).toBe(false);
        expect(() => requireEvidence(clock, routes, proposal, other.config)).toThrow();
        expect(completeProof(clock, other.proposal, other.config)).toBe(false);
    } finally { close(); }
});

test("pre-cancelled compatibility under ambient proof never resolves or dispatches", () => {
    const { config, proposal } = fixture();
    const close = openNativeSession();
    const report = vi.fn();
    try {
        const result = withStartPhaseProof(true, () => withComparisonLedger(binding, currentRunBackend(), report,
            owner => verifyComparison(config, request, proposal, owner, () => true, encodeBlueprintFileBrowser)));
        expect(result).toEqual({ kind: "rejected", reason: "stale" });
        expect(report).toHaveBeenCalledWith(expect.objectContaining({ outcome: "cancelled", dispatches: 0 }));
    } finally { close(); }
});

test.each(["ledger", "direct"])("one cancellation pulse from %s stops later dispatches", source => {
    const { config, proposal } = fixture();
    const close = openNativeSession();
    const backend = currentRunBackend()!;
    const run = vi.spyOn(backend.core, "run");
    let fired = false;
    const pulse = () => {
        if (fired || runsIn(run.mock.calls) < 5) return false;
        fired = true;
        return true;
    };
    const report = vi.fn();
    try {
        const result = withComparisonLedger(binding, backend, report,
            owner => verifyProposal(config, request, proposal, owner, source === "direct" ? pulse : undefined),
            source === "ledger" ? pulse : undefined);
        expect(result).toEqual({ kind: "rejected", reason: "stale" });
        expect(runsIn(run.mock.calls)).toBe(5);
        expect(report).toHaveBeenCalledWith(expect.objectContaining({
            outcome: "cancelled", attempts: 5, dispatches: 5, unknown: 0, reason: "stale",
        }));
    } finally {
        run.mockRestore();
        close();
    }
});

test("a build edited during plain replay cannot return evidence", () => {
    const { config, proposal } = fixture();
    const close = openNativeSession();
    const report = vi.fn();
    const step = CircuitReplay.prototype.step;
    const replay = vi.spyOn(CircuitReplay.prototype, "step");
    try {
        const result = withComparisonLedger(binding, currentRunBackend(), report,
            owner => verifyProposal(config, request, proposal, owner, undefined, file => {
                replay.mockImplementationOnce(function (this: CircuitReplay) {
                    config.inserters.reverse();
                    step.call(this);
                });
                return encodeBlueprintFileBrowser(file);
            }));
        expect(result).toEqual({ kind: "rejected", reason: "stale" });
        expect(report).toHaveBeenCalledWith(expect.objectContaining({ dispatches: 19, unknown: 0 }));
    } finally {
        replay.mockRestore();
        close();
    }
});
