import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { isolatedPair } from "../../tests/configs/isolated-output-swing-pair";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { openNativeSession } from "../core-node";
import { generateClockAlternatives } from "./alternatives";
import { quiet, withSearches } from "./generate-blueprint-test-helpers";
import { generateStaged } from "./staged";
import type { State } from "./search/ordinary/planner";

// Observe the actual compiled dependency used by the generation suite.
function trace() {
    const planner: typeof import("./search/ordinary/planner") = createRequire(__filename)(
        path.resolve(__dirname, "../../dist/crafting/search/ordinary/planner.js"));
    const plans: typeof import("./alternatives-plan") = createRequire(__filename)(
        path.resolve(__dirname, "../../dist/crafting/alternatives-plan.js"));
    const layers: typeof import("./staged-exhaustive") = createRequire(__filename)(
        path.resolve(__dirname, "../../dist/crafting/staged-exhaustive.js"));
    const tasks: typeof import("./alternatives-tasks") = createRequire(__filename)(
        path.resolve(__dirname, "../../dist/crafting/alternatives-tasks.js"));
    const compose = vi.spyOn(tasks, "runCoordinatedSourcesTaskWithModel");
    const compared = vi.spyOn(layers, "compareLayers");
    const prepared = vi.spyOn(plans, "planClockAlternativesWithModel");
    const opened = vi.spyOn(planner, "open");
    const continued = vi.spyOn(planner, "continuePass");
    const advance = vi.spyOn(planner, "advance");
    const dispatch = vi.spyOn(planner, "dispatchInput");
    return {
        states: () => [...opened.mock.results, ...continued.mock.results].map(result => result.value as State),
        exhaustive() {
            const full = opened.mock.calls.find(([q]) => q.stage === "full" && !q.nested && !q.exhaustive);
            expect(full?.[1]).toBeDefined();
            expect(compared).toHaveBeenCalledTimes(1);
            expect(compared.mock.calls[0][5]).toBe(full![1]);
            for (const [request, model] of opened.mock.calls) {
                if (request.stage === "full") expect(model).toBe(full![1]);
            }
        },
        accepted() {
            // Each prepared pass either opens a model-bound search or continues one.
            const bindings = new Map<State, Parameters<typeof plans.planClockAlternativesWithModel>[0]>();
            const calls = [
                ...opened.mock.invocationCallOrder.map((order, i) => ({ order, index: i, fresh: true })),
                ...continued.mock.invocationCallOrder.map((order, i) => ({ order, index: i, fresh: false })),
            ].sort((a, b) => a.order - b.order);
            expect(calls).toHaveLength(prepared.mock.calls.length);
            calls.forEach(({ fresh, index }, i) => {
                const model = prepared.mock.calls[i][0];
                const bound = fresh ? opened.mock.calls[index][1] : bindings.get(continued.mock.calls[index][0]);
                expect(bound).toBe(model);
                expect(Object.isFrozen(model)).toBe(true);
                const state = (fresh ? opened : continued).mock.results[index].value as State;
                expect(structuredClone(state.request).model).toBe(model.version);
                if (state.request.nested) {
                    const parent = opened.mock.calls.find(([q]) => !q.nested && q.stage === state.request.stage);
                    expect(model).toBe(parent?.[1]);
                }
                bindings.set(state, model);
            });
            expect(advance.mock.calls.length).toBeGreaterThan(0);
            for (const result of advance.mock.results) expect(result.value).toBe(true);
            const replies = advance.mock.calls.flatMap(([, event]) =>
                event.kind === "reply" && event.ticket.slot > 0 ? [event.ticket] : []);
            expect(replies.length).toBeGreaterThan(0);
            // Nested work replies before its enclosing region ticket.
            const dispatched = dispatch.mock.calls.map(([, ticket]) => ticket);
            expect(dispatched).toHaveLength(replies.length);
            const key = (t: typeof replies[number]) => JSON.stringify([t.run, t.attempt, t.stage, t.pass, t.slot, t.try, t.id, t.kind]);
            expect(new Set(dispatched.map(key)).size).toBe(replies.length);
            expect(dispatched.map(key).sort()).toEqual(replies.map(key).sort());
            // The native maker must receive the planner's list, not a second walk over the rich runs.
            const inputs = dispatch.mock.calls.flatMap(([, ticket], i) =>
                ticket.id === "per-branch" ? [dispatch.mock.results[i].value.assessed_signatures] : []);
            expect(compose.mock.calls).toHaveLength(inputs.length);
            compose.mock.calls.forEach((args, i) => expect(args[4]).toBe(inputs[i]));
        },
    };
}

afterEach(() => { vi.restoreAllMocks(); });

it("uses fresh Find and Full plans, continues waits and opens each exhaustive pass independently", async () => {
    const config = await isolatedPair();
    const observed = trace();
    const close = openNativeSession();
    try {
        const result = generateStaged(config, { stages: "full", coverage: "exhaustive", policy: { version: "fio-1" }, logger: quiet });
        const states = observed.states().filter(s => !s.request.nested);
        expect(states.length).toBeGreaterThan(0);
        observed.accepted();
        observed.exhaustive();
        const full = states.filter(s => !s.request.exhaustive && s.request.stage === "full")
            .sort((a, b) => a.request.pass - b.request.pass);
        expect(states[0].request.stage).toBe("find");
        expect(full.map(s => s.request.output?.wait)).toEqual([0, 6, 12]);
        expect(full.map(s => s.status)).toEqual(["advanced", "advanced", "complete"]);
        expect(new Set(full.map(s => s.request.run)).size).toBe(1);
        expect(full[0].request.run).not.toBe(states[0].request.run);
        expect(full[0].request.original).toEqual(config);
        expect(full[0].request.effective).toMatchObject({ overrides: { search_for_fewer_wake_ups: true } });
        expect(full[2].result?.order).toEqual(result.legacy.order);
        expect(full[2].result?.recommendation).toBe(result.recommendation);
        expect(result.legacy.find_note).toEqual(result.find_note);
        expect(result.ledger.reconciled).toBe(true);
        const layer = states.filter(s => s.request.exhaustive);
        expect(layer.map(s => s.request.output?.wait ?? null)).toEqual([null, 0, 6, 12]);
        for (const s of layer) {
            expect(s.status).toBe("complete");
            expect(s.receipts.every(r => r.kind === "failure" || r.ticket.slot >= 0)).toBe(true);
        }
    } finally {
        close();
    }
}, 600_000);

it("dispatches the region cut as a nested plan and replaces the selected occurrence in its source slot", async () => {
    const config = withSearches(await loadConfigFromFile(config_paths.UTILITY_SCIENCE_320_METERED_TAKERS));
    const observed = trace();
    const close = openNativeSession();
    try {
        const result = generateClockAlternatives(config, { search_stage: "full", logger: quiet });
        expect(result).not.toHaveProperty("model");
        const states = observed.states();
        observed.accepted();
        const nested = states.filter(s => s.request.nested);
        expect(nested.length).toBeGreaterThan(0);
        for (const s of nested) {
            expect(s.found).toBeUndefined();
            expect(s.receipts.every(r => r.kind === "reply" && r.ticket.slot >= 0 &&
                !["region-layer", "takt-witness"].includes(r.ticket.id))).toBe(true);
        }
        const last = states.find(s => !s.request.nested && s.status === "complete")!;
        expect(last.receipts.some(r => r.kind === "reply" && r.ticket.slot === -2)).toBe(true);
        expect(last.result?.occurrences[result.selected_index].task).toBe("region-layer");
        expect(last.result?.alternatives.map(row => row.id)).toEqual(result.alternatives.map(row => row.id));
        expect(result.alternatives[result.selected_index]).not.toHaveProperty("lineage");
    } finally {
        close();
    }
}, 600_000);
