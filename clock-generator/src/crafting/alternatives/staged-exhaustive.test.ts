import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../../config/schema";
import type { ClockAlternative, ClockAlternativeRun } from "./alternatives-types";
import { generateStagedLayerTwoPass } from "./alternatives";
import type { OutputSwingLimit } from "../generate/output-swing-pass";
import { freshRunBackend } from "../plan/run-backend";
import { openOrdinaryModel, type ClockRanking } from "../search";
import { captureStaged, inStagedPass, inStagedSlot, withStagedCapture, type StagedCapture, type StagedPass, type StagedRanked, type StagedSlotRow } from "./staged-capture";
import { compareLayers, runLayerTwo, type StagedWaits } from "./staged-exhaustive";
import { TIGHTEN_SELECTED_MAKER } from "../generate/tighten-selected-task";
import { valueKeyOf } from "./staged";

vi.mock("./alternatives", async importOriginal => ({ ...await importOriginal<typeof import("./alternatives")>(), generateStagedLayerTwoPass: vi.fn() }));
vi.mock("../plan/run-backend", async importOriginal => ({ ...await importOriginal<typeof import("../plan/run-backend")>(), freshRunBackend: vi.fn() }));

const LIMIT = { through_count: 12, wait: 6, swing_ticks: 60 } as unknown as OutputSwingLimit;
const CONFIG = {} as Config;

/** A clock with what the selection and the waits read: its ranking, verdict and judged wait */
const clock = (id: string, ranking: Partial<ClockRanking> = {}, judged_output_wait?: number): ClockAlternative => ({
    id, verdict: "stable", ...(judged_output_wait !== undefined && { judged_output_wait }), result: { id },
    ranking: { meets_target_rate: true, rate_off_target: 0, holds_expected_output: true, wake_ups_per_minute: 100, window_count: 10, ...ranking },
}) as unknown as ClockAlternative;

const runOf = (...alternatives: ClockAlternative[]): ClockAlternativeRun => ({ signature: alternatives.map(it => it.id).join("+"), alternatives });

/**
 * Layer 2 with every pass mocked: each pass captures one clock for each wait `exposes` names for it, and the build has `limit`. Gives the
 * waits, the order of the passes and fresh jobs, and what layer 1 left (`layer1`: the waits of its passes, its clocks' judged waits, and
 * the clocks its tightening of the selected clock captured, each of a kind with a judged wait).
 */
function layerTwo(layer1: { passes?: number[]; judged?: number[]; tightening?: { kind: StagedCapture["kind"]; judged: number }[] }, exposes: Partial<Record<StagedPass, number[]>>,
    limit: OutputSwingLimit | null = LIMIT, options = {}) {
    const events: string[] = [];
    vi.mocked(freshRunBackend).mockImplementation(() => { events.push("fresh"); return true; });
    vi.mocked(generateStagedLayerTwoPass).mockImplementation((_config, _options, wait) => {
        const pass: StagedPass = wait === null ? "unrestricted" : `wait:${wait}`;
        events.push(pass);
        inStagedPass(pass, () => (exposes[pass] ?? []).forEach((judged, index) =>
            captureStaged({ kind: "made", maker: `maker-${index}`, signature: `${pass}-${index}`, clock: clock(`${pass}-${index}`, {}, judged) })));
        return { result: {} as never, limit: limit ?? undefined };
    });
    const captures: StagedCapture[] = [];
    const manifest: StagedSlotRow[] = (layer1.passes ?? []).map(wait => ({ slot: "primary", layer: 1, pass: `wait:${wait}`, status: "attempted", reason: null }));
    const observer = { onCapture: (capture: StagedCapture) => { captures.push(capture); }, onSlot: () => {} };
    const { waits } = withStagedCapture(observer, 1, () => {
        (layer1.judged ?? []).forEach((judged, index) => captureStaged({ kind: "made", maker: "layer-1", signature: `l1-${index}`, clock: clock(`l1-${index}`, {}, judged) }));
        inStagedSlot(TIGHTEN_SELECTED_MAKER, () => (layer1.tightening ?? []).forEach(({ kind, judged }, index) =>
            captureStaged({ kind, maker: TIGHTEN_SELECTED_MAKER, signature: `t-${index}`, clock: clock(`t-${index}`, {}, judged) })));
        return runLayerTwo(CONFIG, options, captures, manifest);
    });
    return { waits, events };
}

describe("layer 2's worklist of output waits", () => {
    beforeEach(() => { vi.mocked(freshRunBackend).mockReset(); vi.mocked(generateStagedLayerTwoPass).mockReset(); });

    it("runs the pass with no wait once, first, then every wait layer 1 reached in ascending order, each after a fresh job", () => {
        const { waits, events } = layerTwo({ passes: [30, 10], judged: [20] }, {});
        expect(waits.layer1).toEqual([10, 20, 30]);
        expect(waits.passes).toEqual(["unrestricted", "wait:10", "wait:20", "wait:30"]);
        expect(events).toEqual(["fresh", "unrestricted", "fresh", "wait:10", "fresh", "wait:20", "fresh", "wait:30"]);
    });

    it("takes no wait from a clock that layer 1's tightening captured, of any kind", () => {
        // tightening trials, accepted and rejected, are captured as made or window-merged clocks in the tightening slot
        const tightening = (["made", "window_merge", "tightened"] as const).map((kind, index) => ({ kind, judged: 40 + index }));
        const { waits } = layerTwo({ passes: [30], judged: [20], tightening }, {});
        expect(waits.layer1).toEqual([20, 30]);
        expect(waits.passes).toEqual(["unrestricted", "wait:20", "wait:30"]);
    });

    it("adds a wait only layer 2 exposes and runs its pass", () => {
        const { waits } = layerTwo({ passes: [10] }, { "wait:10": [40] });
        expect(waits.passes).toEqual(["unrestricted", "wait:10", "wait:40"]);
        expect(waits.exposed).toContainEqual({ pass: "wait:10", waits: [40] });
    });

    it("runs a lower wait a pass exposes, in ascending order among the waits not visited, and no wait twice", () => {
        const { waits } = layerTwo({ passes: [30, 50] }, { "wait:30": [10, 30], "wait:10": [30, 50] });
        expect(waits.passes).toEqual(["unrestricted", "wait:30", "wait:10", "wait:50"]);
    });

    it("goes on after a wait where a clock qualifies", () => {
        // the clock of the 10-tick pass qualifies at 10 (judged 5): the 20-tick pass and the pass with no wait run all the same
        const { waits } = layerTwo({ passes: [10, 20] }, { "wait:10": [5] });
        expect(waits.passes).toEqual(["unrestricted", "wait:10", "wait:5", "wait:20"]);
    });

    it("adds a wait only the pass with no wait exposes, and runs that pass once", () => {
        const { waits, events } = layerTwo({}, { unrestricted: [25], "wait:25": [25] });
        expect(waits.passes).toEqual(["unrestricted", "wait:25"]);
        expect(events.filter(it => it === "unrestricted")).toHaveLength(1);
    });

    it("runs no pass at a wait on a build with no output swing limit, and lists its waits with the reason", () => {
        const { waits } = layerTwo({ judged: [3] }, { unrestricted: [0] }, null);
        expect(waits.passes).toEqual(["unrestricted"]);
        expect(waits.unrun).toEqual([{ wait: 0, reason: "no_swing_limit" }, { wait: 3, reason: "no_swing_limit" }]);
        expect(layerTwo({}, { unrestricted: [0] }, LIMIT, { fractional_swings: true }).waits.unrun).toEqual([{ wait: 0, reason: "fractional_swings" }]);
    });

    it("refuses where the backend cannot start a fresh job", () => {
        vi.mocked(freshRunBackend).mockReturnValue(false);
        const observer = { onCapture: () => {}, onSlot: () => {} };
        expect(() => withStagedCapture(observer, 1, () => runLayerTwo(CONFIG, {}, [], []))).toThrow(/fresh job/);
    });
});

describe("the comparison of the union's pick with layer 1's", () => {
    const keyOf = (value: object) => valueKeyOf(value);
    const waits: StagedWaits = { layer1: [], exposed: [], passes: ["unrestricted"], unrun: [] };
    const ranked = (layer: 1 | 2, pass: StagedPass, ...clocks: ClockAlternative[]): StagedRanked => ({ layer, pass, runs: clocks.map(it => runOf(it)) });

    it("uses one preference for the union, its verdict and each pass without changing later attempts", () => {
        const a = clock("a", { signals_per_minute: 1 });
        const b = clock("b", { signals_per_minute: 2 });
        const list = [ranked(1, "unrestricted", a), ranked(2, "unrestricted", a, b)];
        const ordinary = openOrdinaryModel();
        const reverse = Object.freeze({
            version: "test",
            compare(left: ClockRanking, right: ClockRanking) {
                const decision = ordinary.compare(left, right);
                return decision.reason === "signals" ? { ...decision, order: -decision.order } : decision;
            },
        });
        const before = compareLayers(list, null, waits, undefined, keyOf);
        expect(before.union_pick?.id).toBe("a");
        const changed = compareLayers(list, null, waits, undefined, keyOf, reverse);
        expect(changed).toMatchObject({ verdict: "better", layer1_pick: { id: "a" }, union_pick: { id: "b" } });
        expect(changed.per_pass.map(row => row.pick?.id)).toEqual(["a", "b"]);
        expect(compareLayers(list, null, waits, undefined, keyOf)).toEqual(before);
    });

    it("passes a tie on every key in both list orders, and reports a value difference as a diagnostic", () => {
        const one = ranked(1, "unrestricted", clock("a"));
        const two = ranked(2, "unrestricted", clock("b"));
        // listed first, layer 1's clock is the union's pick too; listed second, layer 2's is, and it differs by value
        for (const [list, differs] of [[[one, two], false], [[two, one], true]] as const) {
            const comparison = compareLayers(list, null, waits, undefined, keyOf);
            expect(comparison).toMatchObject({ stated_wait: null, verdict: "tie", passes: true, tie_value_differs: differs, layer1_pick: { id: "a", layer: 1 } });
        }
    });

    it("passes where the union's pick ranks better, by the ranking and not by the order of the list", () => {
        const comparison = compareLayers([ranked(1, "unrestricted", clock("a")), ranked(2, "unrestricted", clock("b", { wake_ups_per_minute: 40 }))],
            null, waits, undefined, keyOf);
        expect(comparison).toMatchObject({ verdict: "better", passes: true, union_pick: { id: "b", layer: 2, wake_ups_per_minute: 40 } });
    });

    it("decides at the wait of layer 1's selection alone, the other waits and each pass's pick reported beside it", () => {
        // at 10 the clock judged 5 qualifies and the one judged 15 does not: layer 1's clock stays the pick there, though at 20 the
        // other ranks first
        const list = [ranked(1, "wait:10", clock("a", {}, 5)), ranked(2, "wait:20", clock("b", { wake_ups_per_minute: 10 }, 15))];
        const comparison = compareLayers(list, 10, { ...waits, layer1: [10], exposed: [{ pass: "wait:20", waits: [15] }] }, LIMIT, keyOf);
        expect(comparison).toMatchObject({ stated_wait: 10, verdict: "tie", passes: true, union_pick: { id: "a", qualifies: true } });
        expect(comparison.other_waits).toEqual([{ wait: 15, pick: expect.objectContaining({ id: "b", qualifies: true }) }]);
        expect(comparison.per_pass.map(it => [it.pass, it.pick?.id])).toEqual([["wait:10", "a"], ["wait:20", "b"]]);
    });

    it("keeps layer 1's composed clock the pick where layer 2's composition takes other parts", () => {
        // an added fallback ranks second on a new window cycle, and layer 2's composition, made of it, ranks below layer 1's
        const list = [ranked(1, "unrestricted", clock("composed-1", { wake_ups_per_minute: 50 }), clock("primary-1")),
            ranked(2, "unrestricted", clock("fallback-2", { wake_ups_per_minute: 55 }), clock("composed-2", { wake_ups_per_minute: 60 }))];
        const comparison = compareLayers(list, null, waits, undefined, keyOf);
        expect(comparison).toMatchObject({ verdict: "tie", passes: true, union_pick: { id: "composed-1", layer: 1 }, tie_value_differs: false });
    });

    it("has no pick where no pass listed a clock, and passes", () => {
        const none = compareLayers([], null, waits, undefined, keyOf);
        expect(none).toMatchObject({ verdict: "no_pick", passes: true, layer1_pick: null, union_pick: null });
    });
});
