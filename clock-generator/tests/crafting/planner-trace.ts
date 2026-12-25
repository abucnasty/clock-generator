// What the ordinary planner did in one generation of the built engine: the spies, and what holds of every generation's plans, passes and
// tickets. Shared by staged-exhaustive and region-layer (*.generation.test.ts), which generate the builds it is read on.
import { createRequire } from "node:module";
import { expect, vi, type MockInstance } from "vitest";
import type { State } from "../../src/crafting/search/ordinary/planner";

const requireBuilt = createRequire(__filename);
const planner = requireBuilt("../../dist/crafting/search/ordinary/planner.js") as typeof import("../../src/crafting/search/ordinary/planner");
const plans = requireBuilt("../../dist/crafting/alternatives/alternatives-plan.js") as typeof import("../../src/crafting/alternatives/alternatives-plan");
const layers = requireBuilt("../../dist/crafting/alternatives/staged-exhaustive.js") as typeof import("../../src/crafting/alternatives/staged-exhaustive");
const tasks = requireBuilt("../../dist/crafting/alternatives/alternatives-tasks.js") as typeof import("../../src/crafting/alternatives/alternatives-tasks");

type Spied = (...args: never[]) => unknown;
interface Kept<F extends Spied> { mock: Pick<MockInstance<F>["mock"], "calls" | "results" | "invocationCallOrder"> }
/** The calls and results of a spy as they are now: restoring the spy forgets them */
const kept = <F extends Spied>({ mock }: MockInstance<F>): Kept<F> =>
    ({ mock: { calls: [...mock.calls], results: [...mock.results], invocationCallOrder: [...mock.invocationCallOrder] } });

/** Watches the planner while `work` runs, and only then: gives its result and what the planner did */
export function tracePlanner<T>(work: () => T) {
    const spies = {
        compose: vi.spyOn(tasks, "runCoordinatedSourcesTaskWithModel"),
        compared: vi.spyOn(layers, "compareLayers"),
        prepared: vi.spyOn(plans, "planClockAlternativesWithModel"),
        opened: vi.spyOn(planner, "open"),
        continued: vi.spyOn(planner, "continuePass"),
        advance: vi.spyOn(planner, "advance"),
        dispatch: vi.spyOn(planner, "dispatchInput"),
    };
    try {
        const result = work();
        return { result, observed: observationsOf({
            compose: kept(spies.compose), compared: kept(spies.compared), prepared: kept(spies.prepared), opened: kept(spies.opened),
            continued: kept(spies.continued), advance: kept(spies.advance), dispatch: kept(spies.dispatch),
        }) };
    } finally {
        for (const spy of Object.values(spies)) spy.mockRestore();
    }
}

function observationsOf({ compose, compared, prepared, opened, continued, advance, dispatch }: {
    compose: Kept<typeof tasks.runCoordinatedSourcesTaskWithModel>;
    compared: Kept<typeof layers.compareLayers>;
    prepared: Kept<typeof plans.planClockAlternativesWithModel>;
    opened: Kept<typeof planner.open>;
    continued: Kept<typeof planner.continuePass>;
    advance: Kept<typeof planner.advance>;
    dispatch: Kept<typeof planner.dispatchInput>;
}) {
    return {
        states: () => [...opened.mock.results, ...continued.mock.results].map(result => result.value as State),
        exhaustive() {
            const full = opened.mock.calls.find(([q]) => q.stage === "full" && !q.nested && !q.exhaustive);
            expect(full?.[1]).toBeDefined();
            expect(compared.mock.calls).toHaveLength(1);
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
