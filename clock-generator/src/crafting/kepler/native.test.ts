import { afterEach, expect, test, vi } from "vitest";
import { misses, sample, variants } from "../../../tests/configs/kepler-chest";
import { checkColdTrace, checkDispatches } from "../../../tests/configs/kepler-trace";
import { isolatedPair } from "../../../tests/configs/isolated-output-swing-pair";
import { encodeBlueprintFile } from "../../blueprints/serde";
import { decodeBlueprintFileBrowser } from "../../blueprints/serde-browser";
import { CollectingLogger } from "../../common/logger";
import { sha256 } from "../../common/sha256";
import { parseConfigFromObject } from "../../config/config-browser";
import { openNativeSession } from "../../node";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { withoutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";
import { clockIdentity } from "../clock/clock-identity";
import { currentRunBackend, freshRunBackend } from "../plan/run-backend";
import * as backends from "../plan/run-backend";
import { completeProof, replaysPlain } from "./verify";
import { compareKepler } from "./compare";
import type { ComparisonCost } from "./ledger";
import * as isolated from "./isolated";
import { exportKeyOf, inputKeyOf } from "./occurrence";
import { proposeChest } from "./propose";

const versions = { engine: "0.33.0", planning: "3bbefc08c", options: "default",
    data: "94255b3df8cc1e7f2e8242467d798382b829dbbe9b9344f85869d9c1ab5a33c9" };
function request(config: ReturnType<typeof parseConfigFromObject>) {
    return { type: "kepler-compare" as const, config, runId: 1, requestId: "compare", ordinaryRevision: "completed",
        inputKey: inputKeyOf(config, versions) };
}
afterEach(() => { vi.restoreAllMocks(); });

const ordinary_cache = new Map<string, ReturnType<typeof generateClockAlternatives>>();
function ordinaryOf(config: ReturnType<typeof parseConfigFromObject>) {
    const key = JSON.stringify(config);
    let made = ordinary_cache.get(key);
    if (!made) {
        const last_step = withoutBackwardScheduling();
        made = generateClockAlternatives(config, { logger: new CollectingLogger() });
        last_step.mockRestore();
        ordinary_cache.set(key, made);
    }
    return made;
}

const native_variants: typeof variants = [...variants, ["UI mapped", () => {}, { iron: 1, cable: 3, product: 4 }]];
test.each(native_variants)("native comparison and exact plain export for %s", (name, edit, arms) => {
    const raw = sample();
    edit(raw);
    const config = parseConfigFromObject(raw);
    if (name === "UI mapped") {
        Object.assign(config, { drills: undefined, overrides: undefined });
        Object.assign(config.machines[0], { energy_consumption_bonus: undefined });
    }
    const before = structuredClone(config);
    const ordinary = ordinaryOf(config);
    const winner = ordinary.alternatives[ordinary.selected_index];
    const snapshot = JSON.stringify(ordinary);
    const binding = request(config);
    const close = openNativeSession();
    try {
        const assess = vi.spyOn(isolated, "assessKepler");
        const core = vi.spyOn(currentRunBackend()!.core, "run");
        const costs: ComparisonCost[] = [];
        const result = compareKepler(binding, versions, winner, cost => costs.push(cost),
            undefined, encodeBlueprintFile);
        expect(assess).toHaveBeenCalledTimes(1);
        const clock = assess.mock.results[0].value!.alternatives[0];
        const wire = checkDispatches(clock, core.mock.calls, core.mock.results.map(r => r.value));
        const [cost] = costs;
        expect(costs).toHaveLength(1);
        expect(cost).toMatchObject({ attempts: core.mock.calls.length, dispatches: core.mock.calls.length,
            refused: 0, unknown: 0, outcome: "verified" });
        expect(cost.ledger!.rows.reduce((sum, row) => sum + row.ticks, 0)).toBe(wire.stepped);
        core.mockRestore();
        console.log(JSON.stringify({ name, cost, wire }));
        const trace = checkColdTrace(config, clock, arms);
        const outcome = result.reply.outcome;
        expect(outcome).toMatchObject({ kind: "verified", delivered: 16, periodTicks: 480, recoveryTicks: 0,
            wakesPerMinute: 52.5, signalsPerMinute: 127.5, comparison: "better" });
        if (outcome.kind !== "verified") throw Error(outcome.reason);
        const { ref, exportKey: key } = outcome;
        const bytes = result.resolve(binding, ref, key)!;
        expect(bytes.blueprint).toBe(encodeBlueprintFile({ blueprint: clock.result.blueprint }));
        expect(bytes.schedule).toBe(JSON.stringify(clock.result.schedule));
        expect(exportKeyOf(bytes)).toBe(key);
        expect(result.resolve({ ...binding, ordinaryRevision: "later" }, ref, key)).toBeUndefined();
        expect(result.resolve(binding, ref, "bad")).toBeUndefined();
        const proposal = proposeChest(config);
        expect(proposal).toMatchObject({ kind: "proposal", arms, windows: clock.result.clock_windows });
        const other = ordinary.alternatives.find(c => c.id === "takt_batches_observed")!;
        expect(other).toMatchObject({ inserter_window_count: 6, result: { schedule: { counted_ticks: 480 } } });
        expect(other.return_witnesses![0].ledger_index).toBe(clock.return_witnesses![0].ledger_index);
        const plain = encodeBlueprintFile({ blueprint: other.result.blueprint });
        expect(plain).not.toBe(bytes.blueprint);
        expect(JSON.stringify(decodeBlueprintFileBrowser(plain))).toBe(JSON.stringify({ blueprint: other.result.blueprint }));
        console.log(JSON.stringify({ name, outcome, trace, ordinary: winner.id, ranking: winner.ranking,
            controls: clock.result.clock_windows, verdict: clock.verdict, qualification: clock.qualification,
            behavior: sha256(JSON.stringify(clockIdentity(clock.result))), schedule: bytes.schedule,
            decoded: sha256(JSON.stringify(decodeBlueprintFileBrowser(bytes.blueprint))) }));
        result.clear();
        expect(result.resolve(binding, ref, key)).toBeUndefined();
        expect(config).toStrictEqual(before);
        expect(JSON.stringify(ordinary)).toBe(snapshot);
    } finally { close(); }
});

test("loaded misses make zero native calls", async () => {
    const capped = await isolatedPair();
    const backend = currentRunBackend()!;
    const run = vi.spyOn(backend.core, "run");
    function abstains(config: typeof capped, reason: string) {
        const report = vi.fn();
        expect(compareKepler(request(config), versions, undefined, report).reply.outcome).toEqual({ kind: "abstain", reason });
        expect(report).toHaveBeenCalledWith(expect.objectContaining({ attempts: 0, dispatches: 0 }));
    }
    for (const [, edit, reason] of misses) {
        const raw = sample();
        edit(raw);
        abstains(parseConfigFromObject(raw), reason);
    }
    abstains(capped, "unsupported");
    expect(run).not.toHaveBeenCalled();
});

test("native failures, incomplete coverage and altered exports never publish", () => {
    const config = parseConfigFromObject(sample());
    const ordinary = ordinaryOf(config);
    const winner = ordinary.alternatives[ordinary.selected_index];
    const before = JSON.stringify(ordinary);
    const binding = request(config);
    const real = isolated.assessKepler;
    const spy = vi.spyOn(isolated, "assessKepler");
    const costs: ComparisonCost[] = [];
    const compare = (encode = encodeBlueprintFile) => {
        expect(freshRunBackend()).toBe(true);
        costs.length = 0;
        return compareKepler(binding, versions, winner, cost => costs.push(cost), undefined, encode);
    };
    const good = compare().reply.outcome;
    if (good.kind !== "verified") throw Error(good.reason);
    const { ref, exportKey: key } = good;
    const candidate: typeof winner = spy.mock.results[0].value!.alternatives[0];
    // Exercise the default browser encoder and both remaining comparator signs with synthetic ranking inputs.
    for (const [wakes, expected] of [[52.5, "tie"], [50, "worse"]] as const) {
        expect(freshRunBackend()).toBe(true);
        const ranking = { ...candidate.ranking, wake_ups_per_minute: wakes };
        const browser = compareKepler(binding, versions, { ...winner, ranking }, vi.fn());
        const outcome = browser.reply.outcome;
        expect(outcome).toMatchObject({ kind: "verified", comparison: expected, ref });
        if (outcome.kind !== "verified") throw Error(outcome.reason);
        const resolved = browser.resolve(binding, outcome.ref, outcome.exportKey)!;
        expect(exportKeyOf(resolved)).toBe(outcome.exportKey);
        expect(JSON.stringify(decodeBlueprintFileBrowser(resolved.blueprint))).toBe(JSON.stringify({ blueprint: candidate.result.blueprint }));
        expect(resolved.schedule).toBe(JSON.stringify(candidate.result.schedule));
        browser.clear();
    }
    type Change = (c: typeof winner) => void;
    const failures: Record<string, Change> = {
        duration: c => { c.result.schedule.counted_ticks++; },
        proof: c => { c.assessment.proof_ledger = []; },
        recovery: c => { c.assessment.disturbance_trial!.survives = false; },
        starts: c => { c.result.stability_check.as_built!.start_phases_checked--; },
        startup: c => Object.assign(c.result.stability_check.as_built!, { start_up_shortfall: 1 }),
        witness: c => { c.return_witnesses = []; },
        route: c => Object.assign(c.result, { always_on_reasons: { "inserter:1": { kind: "override" } } }),
        listing: c => { c.id = winner.id; },
        maker: c => { c.maker = winner.maker; },
        strategy: c => { c.strategy = winner.strategy; },
        deadlock: c => Object.assign(c, { deadlock_risks: [{}] }),
        schedule: c => { c.result.schedule.inserter_combinators.reverse(); },
        bytes: c => { c.result.blueprint.label += " changed"; },
        qualification: c => { c.qualification = undefined; },
        exception: () => { throw Error("unexpected"); },
    };
    const proposal = proposeChest(config);
    if (proposal.kind !== "proposal") throw Error(proposal.reason);
    for (const name of ["duration", "listing", "maker", "strategy", "deadlock"]) {
        const changed = structuredClone(candidate);
        failures[name](changed);
        expect.soft(completeProof(changed, proposal, config), name).toBe(false);
    }
    const original = candidate.result.blueprint;
    const book = encodeBlueprintFile({ blueprint_book: { item: "blueprint-book", label: "book", active_index: 0,
        version: original.version, blueprints: [{ index: 0, blueprint: original }] } });
    const routing = { kind: "rejected", reason: "routing" };
    const rejectReplay = (encoded: string, problem: string) => {
        expect.soft(replaysPlain(encoded, candidate, proposal), problem).toBe(false);
        check(compare(() => encoded), costs, routing, 19);
    };
    rejectReplay(book, "book");
    for (const problem of ["extra arm", "missing description", "delay", "missing nested tags", "mixed wire colours"]) {
        const blueprint = structuredClone(original);
        const arm = blueprint.entities.find(e => e.tags?.clock_generator.inserters)!;
        if (problem === "extra arm") arm.tags!.clock_generator.inserters!.push(2);
        if (problem === "missing description") delete arm.player_description;
        if (problem === "missing nested tags") Object.assign(arm, { tags: {} });
        // joins two outputs that nothing reads, so only the wire itself is wrong
        if (problem === "mixed wire colours") blueprint.wires.push([arm.entity_number, 3, arm.entity_number, 4]);
        if (problem === "delay") {
            for (const condition of arm.control_behavior!.decider_conditions!.conditions!) {
                if (condition.constant !== undefined) Object.assign(condition, { constant: condition.constant + 1 });
            }
        }
        rejectReplay(encodeBlueprintFile({ blueprint }), problem);
    }
    for (const [name, change] of Object.entries(failures)) {
        spy.mockImplementationOnce((...args) => {
            const run = real(...args)!;
            change(run.alternatives[0]);
            return run;
        });
        check(compare(), costs, name === "exception" ? { kind: "error", reason: "engine" }
            : name === "route" ? routing : { kind: "rejected", reason: "incomplete" }, 19);
    }
    check(compare(() => encodeBlueprintFile({ blueprint: winner.result.blueprint })), costs, routing, 19);
    const error = { kind: "error", reason: "engine" };
    const stale = { kind: "rejected", reason: "stale" };
    function check(result: ReturnType<typeof compare>, reports: ComparisonCost[], expected: { kind: string; reason: string },
        calls = 0, failure?: string, cancelled = false) {
        expect.soft(result.resolve(binding, ref, key), expected.reason).toBeUndefined();
        expect.soft(result.reply.outcome).toEqual(expected);
        expect.soft(reports).toHaveLength(1);
        expect.soft(reports[0]).toMatchObject({ attempts: calls, dispatches: calls,
            outcome: cancelled ? "cancelled" : expected.kind, reason: expected.reason,
            refused: failure === "refusal" ? 1 : 0, unknown: failure ? 1 : 0, ...(failure && { failure }) });
    }
    expect(freshRunBackend()).toBe(true);
    const core = currentRunBackend()!.core;
    const run = core.run.bind(core);
    const corrupt = vi.spyOn(core, "run").mockImplementationOnce(text =>
        JSON.stringify({ ...JSON.parse(run(text)), loop_ledger: { prepare: { stepped: -1 } } }));
    const unpriced: ComparisonCost[] = [];
    const rejected = compareKepler(binding, versions, winner, cost => unpriced.push(cost));
    corrupt.mockRestore();
    expect(unpriced[0]).toMatchObject({ unknown: 1, refused: 0, dispatches: 19 });
    expect(rejected.reply.outcome).toEqual(error);
    expect(rejected.resolve(binding, ref, key)).toBeUndefined();
    for (const at of [1, 18]) {
        for (const failure of ["refusal", "throw", "timeout", "cancelled"]) {
            expect(freshRunBackend()).toBe(true);
            const core = currentRunBackend()!.core;
            const run = core.run.bind(core);
            let calls = 0, cancelled = false;
            const inject = vi.spyOn(core, "run").mockImplementation(text => {
                if (++calls === at) {
                    if (failure === "refusal") return '{"ok":false,"refused":"injected"}';
                    if (failure !== "cancelled") throw Error(failure);
                    cancelled = true;
                }
                return run(text);
            });
            const reports: ComparisonCost[] = [];
            const result = compareKepler(binding, versions, winner, cost => reports.push(cost), () => cancelled);
            inject.mockRestore();
            expect.soft(calls).toBe(at);
            check(result, reports, cancelled ? stale : error, at, cancelled ? undefined : failure, cancelled);
        }
    }
    const reports: ComparisonCost[] = [];
    const report = (cost: ComparisonCost) => reports.push(cost);
    check(compareKepler(binding, versions, winner, report, () => true), reports.splice(0), stale, 0, undefined, true);
    check(compareKepler(binding, versions, { ...winner, qualification: undefined }, report), reports.splice(0),
        { kind: "abstain", reason: "unsupported" });
    check(compareKepler({ ...binding, inputKey: "old" }, versions, winner, report), reports.splice(0), stale);
    for (const field of Object.keys(versions)) {
        const invalid = { ...versions, [field]: " " };
        check(compareKepler({ ...binding, inputKey: inputKeyOf(config, invalid) }, invalid, winner, report),
            reports.splice(0), stale);
    }
    const backend = vi.spyOn(backends, "currentRunBackend");
    backend.mockImplementationOnce(() => { throw Error("unavailable"); });
    check(compareKepler(binding, versions, winner, report), reports.splice(0), error);
    backend.mockReturnValueOnce(undefined);
    check(compareKepler(binding, versions, winner, report), reports.splice(0), error);
    expect(JSON.stringify(ordinary)).toBe(before);
});
