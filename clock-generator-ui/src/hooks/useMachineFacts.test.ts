// @vitest-environment happy-dom
import { itemRef as fixtureItem } from 'clock-generator/light';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useLayoutEffect } from 'react';
import type { SerializableMachineFacts } from 'clock-generator/browser';

const askEngine = vi.hoisted(() => vi.fn());
vi.mock('../worker/engineClient', () => ({ askEngine }));

const params = { recipe: { name: 'iron-plate', quality: 'normal' as const }, crafting_speed: 1, productivity: 0 };
const facts: SerializableMachineFacts = {
    ...params, recipe: params.recipe.name, type: 'furnace', output_item: { name: "iron-plate", quality: "normal" }, output_per_craft: 1,
    output_rate_per_second: 2, output_block_size: 1, overload_multiplier: 1,
    ticks_per_craft: 30, ticks_per_bonus_craft: 0, insertion_duration_ticks: 1, inputs: [],
};
let hooks: typeof import('./useMachineFacts');

/** A worker answer the test delivers; the cache takes it in at once, so it can come between a render and its effect */
function deferred() {
    type Handlers = [(facts: SerializableMachineFacts | null) => unknown, (error: Error) => unknown];
    let deliver!: (settle: (...handlers: Handlers) => unknown) => void;
    const promise = { then: (...handlers: Handlers) => new Promise((resolve, reject) => {
        deliver = settle => { try { resolve(settle(...handlers)); } catch (error) { reject(error); } };
    }) };
    return { promise, resolve: (answer: SerializableMachineFacts | null) => deliver(yes => yes(answer)), reject: (error: Error) => deliver((_, no) => no(error)) };
}

const renderFacts = () => renderHook(() => hooks.useMachineFacts(params));
const renderMax = () => renderHook(() => hooks.useMachinesMax({ name: "iron-plate", quality: "normal" }, [{ ...params, id: 1 }, { ...params, id: 2 }])).result.current;
const settle = () => act(() => new Promise(resolve => setTimeout(resolve)));

beforeEach(async () => {
    // the cache lives in the module: each test starts with an empty one
    vi.resetModules();
    askEngine.mockReset();
    hooks = await import('./useMachineFacts');
});

describe('shared machine facts cache', () => {
    it('asks separately for normal and uncommon recipes, independent of machine quality', async () => {
        const qualified = { ...params, recipe: { ...params.recipe, quality: 'uncommon' as const } };
        const labelled = { ...params, quality: 'uncommon' as const };
        const uncommon_facts = { ...facts, output_item: fixtureItem('iron-plate', 'uncommon') };
        askEngine.mockResolvedValueOnce(facts).mockResolvedValueOnce(uncommon_facts);
        const normal_result = renderFacts();
        const uncommon_result = renderHook(() => hooks.useMachineFacts(qualified));
        const labelled_result = renderHook(() => hooks.useMachineFacts(labelled));
        const capacity = renderHook(() => hooks.useMachinesMax({ name: "iron-plate", quality: "uncommon" }, [{ ...qualified, id: 1 }, { ...labelled, id: 2 }]));
        await settle();

        expect(askEngine.mock.calls).toEqual([params, qualified].map(params => [{ kind: 'machine-facts', params }]));
        expect(normal_result.result.current.facts?.output_item).toEqual({ name: "iron-plate", quality: "normal" });
        expect(uncommon_result.result.current.facts?.output_item).toEqual({ name: "iron-plate", quality: "uncommon" });
        expect(labelled_result.result.current.facts?.output_item).toEqual({ name: "iron-plate", quality: "normal" });
        expect(capacity.result.current).toEqual({ machine_ids: [1], per_copy: 2 });
    });

    it('asks separately for each quality of a machine with a prototype, which tells what its rounded speed stands for', async () => {
        const rounded = { ...params, prototype: 'assembling-machine-3', crafting_speed: 63.007813 };
        const asked = [rounded, { ...rounded, quality: 'normal' as const }, { ...rounded, quality: 'legendary' as const }];
        const answers = [63.00781250000001, 63.007813, 63.00781250000001].map(crafting_speed => ({ ...facts, crafting_speed }));
        for (const answer of answers) askEngine.mockResolvedValueOnce(answer);
        const results = asked.map(machine => renderHook(() => hooks.useMachineFacts(machine)));
        await settle();
        expect(askEngine.mock.calls).toEqual(asked.map(params => [{ kind: 'machine-facts', params }]));
        expect(results.map(it => it.result.current.facts?.crafting_speed)).toEqual(answers.map(it => it.crafting_speed));
    });

    it('drops settled facts on a draft change and ignores a late answer for the previous draft', async () => {
        const older = deferred();
        const current = deferred();
        const qualified = { ...params, recipe: { ...params.recipe, quality: 'uncommon' as const } };
        askEngine.mockResolvedValueOnce(facts).mockReturnValueOnce(older.promise).mockReturnValueOnce(current.promise);
        const draft = renderHook(({ crafting_speed }) => hooks.useMachineFacts(
            crafting_speed === 1 ? params : { ...qualified, crafting_speed }), { initialProps: { crafting_speed: 1 } });
        await settle();
        expect(draft.result.current.facts).toBe(facts);

        draft.rerender({ crafting_speed: 2 });
        expect(draft.result.current).toEqual({ facts: null, error: null, updating: true });
        draft.rerender({ crafting_speed: 3 });
        const new_facts = { ...facts, crafting_speed: 3, output_item: fixtureItem('iron-plate', 'uncommon') };
        await act(async () => current.resolve(new_facts));
        await act(async () => older.resolve({ ...new_facts, crafting_speed: 2 }));
        expect(draft.result.current).toEqual({ facts: new_facts, error: null, updating: false });
    });

    it('deduplicates pending work across machine facts and capacity consumers, then serves cached facts immediately', async () => {
        const pending = deferred();
        askEngine.mockReturnValue(pending.promise);
        expect(renderFacts().result.current.updating).toBe(true);
        expect(renderMax()).toBeNull();
        expect(askEngine).toHaveBeenCalledExactlyOnceWith({ kind: 'machine-facts', params });

        pending.resolve(facts);
        await settle();
        expect(renderFacts().result.current).toEqual({ facts, error: null, updating: false });
        expect(renderMax()).toEqual({ machine_ids: [1, 2], per_copy: 4 });
        expect(askEngine).toHaveBeenCalledOnce();
    });

    it('retries rejected work for the next consumer instead of caching failure', async () => {
        const pending = deferred();
        askEngine.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(facts);
        const first = renderFacts();
        renderFacts();
        expect(askEngine).toHaveBeenCalledOnce();
        pending.reject(new Error('Worker unavailable'));
        await settle();
        expect(first.result.current).toEqual({ facts: null, error: 'Worker unavailable', updating: false });

        expect(renderFacts().result.current.updating).toBe(true);
        expect(askEngine).toHaveBeenCalledTimes(2);
        await settle();
        expect(renderFacts().result.current).toEqual({ facts, error: null, updating: false });
        expect(askEngine).toHaveBeenCalledTimes(2);
    });

    it('reuses facts that arrive before a capacity consumer commits its effect', async () => {
        const answer = facts;
        const pending = deferred();
        askEngine.mockReturnValue(pending.promise);
        renderFacts();
        const max = renderHook(() => {
            const value = hooks.useMachinesMax({ name: "iron-plate", quality: "normal" }, [{ ...params, id: 1 }]);
            // layout effects run before the consumer's own effect
            useLayoutEffect(() => pending.resolve(answer), []);
            return value;
        });
        await settle();
        expect(askEngine).toHaveBeenCalledOnce();
        expect(max.result.current).toEqual(answer === null ? null : { machine_ids: [1], per_copy: 2 });
        expect(renderMax()).toEqual(answer === null ? null : { machine_ids: [1, 2], per_copy: 4 });
    });

    it('retains null as a completed answer without repeatedly asking the worker', async () => {
        askEngine.mockResolvedValue(null);
        renderFacts();
        await settle();
        expect(renderFacts().result.current).toEqual({ facts: null, error: null, updating: false });
        expect(renderMax()).toBeNull();
        expect(askEngine).toHaveBeenCalledOnce();
    });

    it('keeps facts for future consumers when the requesting consumer unmounts before resolution', async () => {
        const pending = deferred();
        askEngine.mockReturnValue(pending.promise);
        renderFacts().unmount();
        pending.resolve(facts);
        await settle();
        expect(renderFacts().result.current).toEqual({ facts, error: null, updating: false });
        expect(askEngine).toHaveBeenCalledOnce();
    });

    it('returns null for made and destroyed targets while a machine has no recipe, without asking for its facts, and updates cleanly when chosen', async () => {
        const other = { ...params, recipe: { name: 'copper-cable', quality: 'normal' as const } };
        const other_facts: SerializableMachineFacts = { ...facts, recipe: 'copper-cable', output_item: fixtureItem('copper-cable'), inputs: [] };
        const recycler_params = { ...params, recipe: { name: 'iron-ore-recycling', quality: 'normal' as const } };
        const recycler_facts: SerializableMachineFacts = {
            ...facts, recipe: 'iron-ore-recycling', output_item: fixtureItem('iron-ore'), output_per_craft: 0.25, output_rate_per_second: 1,
            inputs: [{ item_name: fixtureItem('iron-ore'), consumption_rate_per_second: 4, automated_insertion_limit: 4, amount_per_craft: 1 }],
        };
        const no_recipe = { ...params, recipe: null };
        const pending_other = deferred();
        const pending_same = deferred();

        askEngine.mockImplementation(({ params: asked }) => {
            if (asked.recipe.name === 'iron-plate' && asked.crafting_speed === 1) return Promise.resolve(facts);
            if (asked.recipe.name === 'iron-ore-recycling') return Promise.resolve(recycler_facts);
            if (asked.recipe.name === 'copper-cable') return pending_other.promise;
            return pending_same.promise;
        });

        // Made target: machine 2 has no recipe
        const made = renderHook(
            ({ machines }) => hooks.useMachinesMax(fixtureItem('iron-plate'), machines, 'made'),
            { initialProps: { machines: [{ ...params, id: 1 }, { ...no_recipe, id: 2 }] } },
        );
        await settle();
        expect(made.result.current).toBeNull();
        expect(askEngine).toHaveBeenCalledExactlyOnceWith({ kind: 'machine-facts', params: { ...params, id: 1 } });

        // Destroyed target: machine 2 has no recipe
        const destroyed = renderHook(
            () => hooks.useMachinesMax(fixtureItem('iron-ore'), [{ ...recycler_params, id: 1 }, { ...no_recipe, id: 2 }], 'destroyed'),
        );
        await settle();
        expect(destroyed.result.current).toBeNull();

        // Choose a recipe that does not make the item: stays null while loading, then returns machine 1's limit
        made.rerender({ machines: [{ ...params, id: 1 }, { ...other, id: 2 }] });
        expect(made.result.current).toBeNull();
        pending_other.resolve(other_facts);
        await settle();
        expect(made.result.current).toEqual({ machine_ids: [1], per_copy: 2 });

        // Choose a recipe that makes the item (distinct speed so it loads uncached): stays null while loading, then sums both machines
        const second_maker = { ...params, crafting_speed: 2 };
        made.rerender({ machines: [{ ...params, id: 1 }, { ...second_maker, id: 2 }] });
        expect(made.result.current).toBeNull();
        pending_same.resolve({ ...facts, crafting_speed: 2, output_rate_per_second: 4 });
        await settle();
        expect(made.result.current).toEqual({ machine_ids: [1, 2], per_copy: 6 });
    });
});
