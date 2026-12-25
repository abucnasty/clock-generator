import { completeProof } from "./verify";
import { expect, test } from "vitest";
import { sample } from "../../../tests/configs/kepler-chest";
import { parseConfigFromObject } from "../../config/config-browser";
import { proposeChest } from "./propose";
import { encodeBlueprintFileBrowser, decodeBlueprintFileBrowser } from "../../blueprints/serde-browser";
import type { ClockAlternative } from "../alternatives/alternatives-types";
import type { EntityRoutes } from "../clock/enable-control-router";
import { inputKeyOf, occurrenceOf, comparisonStore } from "./occurrence";

const rule = "kepler_chest_v1";
const config = parseConfigFromObject(sample());
const versions = { engine: "a", data: "b", options: "default", planning: "1" };
const request = { runId: 1, requestId: "x", ordinaryRevision: "rev", inputKey: inputKeyOf(config, versions) };
const location = { origin: "kepler", stage: "full", pass: "default", wait: null, task: "verify", lineage: ["initial"], ordinal: 0 } as const;
function fixture(candidate = true) {
    const id = candidate ? rule : "takt_batches_observed";
    const ranges = (n: number) => Array.from({ length: n }, (_, i) => ({ start: i * 56, end: i * 56 + 3 }));
    const proposal = proposeChest(config);
    if (proposal.kind !== "proposal") throw Error(proposal.reason);
    const clock_windows = candidate ? proposal.windows : { "inserter:1": ranges(2), "inserter:3": ranges(2), "inserter:4": ranges(2) };
    const routes: EntityRoutes = new Map(Object.keys(clock_windows).map(key => [key,
        { _tag: "Right", right: { kind: "catalog", id: candidate ? rule : "takt_batches", tuning_method: candidate ? "calculated" : "observed" } }]));
    const rows = [{ part: "long_run" }, { part: "recovery", loss: "none", plan_index: 0 },
        ...["supply:iron-plate", "supply:copper-cable", "output:electronic-circuit"].flatMap(loss =>
            Array.from({ length: loss === "supply:copper-cable" ? 23 : 16 }, (_, plan_index) => ({ part: "recovery", loss, plan_index })))];
    const clock = {
        id, maker: id, strategy: { id: candidate ? rule : "takt_batches", tuning_method: "calculated", routing: { router: "direct" } }, verdict: "stable", qualification: { qualifies: true },
        inserter_window_count: 17, deciders: 3, deadlock_risks: [],
        ranking: { meets_target_rate: true, holds_expected_output: true, window_cycle_ticks: 480,
            recovery_ticks: 0, recovery_window_cycles: 0, recovery_untried: false },
        assessment: { holds: true, items_per_second: 2,
            disturbance_trial: { survives: true, broken_by: [], recovered_after_ticks: 0, recovered_after_window_cycles: 0 },
            proof_ledger: rows.map(row => ({ ...row, status: "proved", evidence: { drift_per_repeat: 0, repeat_ticks: 480 } })) },
        return_witnesses: rows.map((row, ledger_index) => ({ ...row, clock: id, ledger_index, exact: true })),
        result: { clock_windows, schedule: { counted_ticks: 480, inserter_combinators: [] },
            simulation_duration: { ticks: 480 },
            stability_check: { holds: true, expected_output_items: 16, actual_output_items: 16,
                as_built: { holds: true, actual_output_items: 16, start_phases_checked: 12, long_run_proven: true, repeat_window_cycles: 1 } },
            blueprint: { label: id, entities: [{ name: "decider-combinator" }] } },
    } as unknown as ClockAlternative;
    return { clock, routes, location: { ...location, origin: candidate ? "kepler" : "ordinary" } as const };
}
const storeOf = () => comparisonStore(request, config, versions);
function plain({ clock }: ReturnType<typeof fixture>) {
    return { blueprint: encodeBlueprintFileBrowser({ blueprint: clock.result.blueprint }), schedule: JSON.stringify(clock.result.schedule) };
}

test("same legacy P480 listing and local ledger index cannot alias six and seventeen ranges", () => {
    const a = fixture(false), b = fixture();
    const legacy = { ...b, location: a.location, clock: { ...b.clock, maker: a.clock.maker, id: a.clock.id, return_witnesses: a.clock.return_witnesses } };
    const first = occurrenceOf(request, config, versions, a);
    expect(occurrenceOf(request, config, versions, legacy).controls).not.toBe(first.controls);
    expect(occurrenceOf(request, config, versions, { ...a, location: { ...a.location, ordinal: 1 } }).identity).not.toBe(first.identity);
    const store = storeOf();
    const { ref, exportKey } = store.publish(b, plain(b));
    expect(ref).toMatchObject({ ...request, rule, variant: "plain" });
    expect(store.resolve(request, ref, exportKey)).toEqual(plain(b));
    expect(decodeBlueprintFileBrowser(plain(a).blueprint)).toEqual({ blueprint: a.clock.result.blueprint });
    expect(store.resolve(request, ref, "bad")).toBeUndefined();
    for (const delta of [{ runId: 2 }, { requestId: "y" }, { ordinaryRevision: "next" }, { inputKey: "changed" }]) {
        expect(store.resolve({ ...request, ...delta }, ref, exportKey)).toBeUndefined();
        expect(store.resolve(request, { ...ref, ...delta }, exportKey)).toBeUndefined();
    }
    store.clear();
    expect(store.resolve(request, ref, exportKey)).toBeUndefined();
    expect(() => store.publish(b, plain(b))).toThrow();
});

test("rejects wrong proof, ambiguous publication, changed attachment or build order", () => {
    const b = fixture(), store = storeOf();
    expect(() => storeOf().publish(b, plain(fixture(false)))).toThrow();
    expect(() => storeOf().publish(b, { ...plain(b), schedule: "{}" })).toThrow();
    expect(() => storeOf().publish(fixture(false), plain(fixture(false)))).toThrow();
    expect(inputKeyOf({ ...config, inserters: [...config.inserters].reverse() }, versions)).not.toBe(request.inputKey);
    const { ref, exportKey } = store.publish(b, plain(b));
    expect(() => store.publish(b, plain(b))).toThrow();
    expect(store.resolve(request, ref, exportKey)).toBeUndefined();
    b.clock.return_witnesses![0].clock = "takt_batches_observed";
    expect(() => storeOf().publish(b, plain(b))).toThrow();
});

test.each(["controls", "proof", "schedule", "blueprint"])("rechecks %s before resolving", field => {
    const b = fixture(), store = storeOf();
    const { ref, exportKey } = store.publish(b, plain(b));
    if (field === "controls") b.clock.result.clock_windows["inserter:3"].reverse();
    if (field === "proof") b.clock.return_witnesses = [];
    if (field === "schedule") b.clock.result.schedule.counted_ticks++;
    if (field === "blueprint") b.clock.result.blueprint.label = "changed";
    expect(store.resolve(request, ref, exportKey)).toBeUndefined();
});

test("a stale request or missing occurrence metadata cannot be published", () => {
    const b = fixture();
    expect(() => comparisonStore({ ...request, ordinaryRevision: "" }, config, versions)).toThrow();
    expect(() => storeOf().publish({ ...b, location: { ...b.location, ordinal: -1 } }, plain(b))).toThrow();
    const store = storeOf();
    const { ref, exportKey } = store.publish(b, plain(b));
    b.clock.return_witnesses![0].ledger_index = 5;
    expect(store.resolve(request, ref, exportKey)).toBeUndefined();
});

test.each<[string, (b: ReturnType<typeof fixture>) => void]>([
    ["missing recovery", ({ clock }) => { clock.assessment.disturbance_trial = null; }],
    ["contradicted recovery", ({ clock }) => {
        Object.assign(clock.assessment.proof_ledger![1], { status: "contradicted", window_cycles: 1 });
        clock.return_witnesses!.splice(1, 1);
    }],
    ["missing cuts", ({ clock }) => { clock.assessment.proof_ledger = clock.assessment.proof_ledger!.slice(0, 1); clock.return_witnesses!.splice(1); }],
    ["failed hold", ({ clock }) => { clock.assessment.holds = false; }],
    ["failed build", ({ clock }) => { clock.result.stability_check.as_built!.holds = false; }],
    ["failed survival", ({ clock }) => { clock.assessment.disturbance_trial!.survives = false; }],
    ["broken loss", ({ clock }) => { clock.assessment.disturbance_trial!.broken_by.push("iron"); }],
    ["untried loss", ({ clock }) => { clock.assessment.disturbance_trial!.not_tried = ["iron"]; }],
    ["untried ranking", ({ clock }) => { clock.ranking.recovery_untried = true; }],
    ["different recovery", ({ clock }) => { clock.ranking.recovery_ticks = 1; }],
    ["wrong router", ({ clock }) => { clock.strategy.routing = { router: "coordinated_sources" }; }],
    ["observed", ({ clock }) => { clock.strategy.tuning_method = "observed"; }],
    ["route tuning", b => {
        b.routes = new Map(b.routes).set("inserter:1", { _tag: "Right", right: { kind: "catalog", id: rule, tuning_method: "observed" } });
    }],
])("rejects %s at publication and resolution", (_, change) => {
    const b = fixture(), store = storeOf();
    const { ref, exportKey } = store.publish(b, plain(b));
    change(b);
    expect(() => storeOf().publish(b, plain(b))).toThrow();
    expect(store.resolve(request, ref, exportKey)).toBeUndefined();
});

test("a changed recovery duration invalidates even a matching ranking", () => {
    const b = fixture(), store = storeOf();
    const { ref, exportKey } = store.publish(b, plain(b));
    b.clock.assessment.disturbance_trial!.recovered_after_ticks = 1;
    b.clock.ranking.recovery_ticks = 1;
    expect(store.resolve(request, ref, exportKey)).toBeUndefined();
});

test("a matching ledger does not prove changed role assignments or jointly edited windows", () => {
    const proposal = proposeChest(config);
    if (proposal.kind !== "proposal") throw Error(proposal.reason);
    const { clock } = fixture();
    const { iron, cable, product } = proposal.arms;
    expect(completeProof(clock, proposal, config)).toBe(true);
    expect.soft(completeProof(clock, { ...proposal, arms: { iron, cable: product, product: cable } }, config)).toBe(false);
    expect.soft(completeProof(clock, { ...proposal, arms: { iron, cable: iron, product } }, config)).toBe(false);
    expect.soft(completeProof(clock, { ...proposal, arms: { iron: 99, cable, product } }, config)).toBe(false);
    const rounded = structuredClone(clock);
    Object.assign(rounded, { rounded: true });
    expect.soft(completeProof(rounded, proposal, config)).toBe(false);
    Object.assign(clock.result, { subtick: true });
    expect.soft(completeProof(clock, proposal, config)).toBe(false);
    const edited = fixture().clock;
    proposal.windows["inserter:" + cable][0].end++;
    Object.assign(edited.result, { clock_windows: proposal.windows });
    expect(completeProof(edited, proposal, config)).toBe(false);
});
