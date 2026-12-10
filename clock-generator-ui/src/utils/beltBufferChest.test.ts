import { describe, expect, it } from 'vitest';
import type { Config, InserterCoverageIssue, InserterFixOption, OutputTransferSummary } from 'clock-generator/browser';
import type { RecipeInfo } from '../hooks/useSimulationWorker';
import { beltBufferConfig, beltBufferForm, mixedBeltForm, plainBufferForm } from '../test/beltBufferBuild';
import { infinityChest, inserter, machine } from '../test/fixtures';
import { buildFlowGraph } from './buildFlowGraph';
import { chestConfigItems, type ConfigFormData } from './configForm/formData';
import { applyInserterFix } from './configForm/inserterFix';
import { directReceiverRemovalOptions } from './directReceiverRemoval';
import { inferInserterItems } from './inferInserterItems';
import { entityOptionsOf } from './inserterOptions';

const recipes: Record<string, RecipeInfo> = { 'iron-gear-wheel': { ingredients: ['iron-plate'], results: ['iron-gear-wheel'] } };
const recipeInfo = (name: string) => recipes[name] ?? null;
const itemsOf = (form: ConfigFormData, id: number) =>
    inferInserterItems(form.inserters.find(it => it.id === id)!, form.machines, form.belts, form.chests, recipeInfo, form.inserters);

describe('an empty infinity chest that a belt arm fills', () => {
    describe('the items an arm shows', () => {
        it('are the belt\'s item for the belt arm into the chest and the taker out of it', () => {
            expect(itemsOf(beltBufferForm(), 1)).toEqual(['iron-plate']);
            expect(itemsOf(beltBufferForm(), 2)).toEqual(['iron-plate']);
        });

        it('stay as they are where two items reach the chest, or the chest is a buffer chest', () => {
            expect(itemsOf(mixedBeltForm(), 1)).toEqual([]);
            expect(itemsOf(plainBufferForm(), 2)).toEqual(['iron-plate']);
        });

        it('are none for a taker out of an infinity chest that no belt arm fills, with a filter row of no stock', () => {
            const form = beltBufferForm({ chests: [infinityChest(1, { remove_unfiltered_items: false, item_filter: [{ item_name: 'iron-plate', request_count: 0 }] })] });
            form.inserters = form.inserters.filter(it => it.id !== 1);
            expect(itemsOf(form, 2)).toEqual([]);
        });
    });

    it('shows its item on its node in the flow graph, and says it holds it', () => {
        const form = beltBufferForm();
        const node = buildFlowGraph(form.machines, form.inserters, form.belts, form.chests).nodes.find(it => it.id === 'chest-1')!;
        expect(node.data.filterIcons).toEqual(['iron-plate']);
        expect(node.ariaLabel).toContain('holds iron-plate');
    });

    it('names its item in the picker', () => {
        const form = beltBufferForm();
        const option = entityOptionsOf(form.machines, form.belts, form.chests, { recipe: id => id, item: id => id === 'iron-plate' ? 'Iron plate' : id },
            { inserters: form.inserters }).find(it => it.type === 'chest' && it.id === 1)!;
        expect(option.ingredientIcons).toEqual(['iron-plate']);
        expect(option.sublabel).toBe('Iron plate');
    });

    describe('the items the timeline gives the chest', () => {
        it('are the belt\'s item', () => {
            const config = beltBufferConfig();
            expect((chestConfigItems as (chest: unknown, config: Config) => string[])(config.chests![0], config)).toEqual(['iron-plate']);
        });

        it('are the filter rows of an infinity chest that no belt arm fills, as before', () => {
            const config = beltBufferConfig();
            const kept = { type: 'infinity-chest', id: 1, item_filter: [{ item_name: 'copper-plate', request_count: 0 }] } as NonNullable<Config['chests']>[number];
            const idle = { ...config, inserters: config.inserters.filter(it => it.id !== 1), chests: [kept] };
            expect((chestConfigItems as (chest: unknown, config: Config) => string[])(kept, idle)).toEqual(['copper-plate']);
        });
    });

    describe('the repair that turns removal on for a recycler placing its results into the chest', () => {
        const recycler = (form: ConfigFormData): ConfigFormData => ({ ...form,
            machines: [...form.machines, machine(2, { recipe: 'copper-cable-recycling', result_target: { type: 'chest', id: 1 } })] });
        const issue: InserterCoverageIssue = { kind: 'missing_output_inserter', machine_id: 2, recipe: 'copper-cable-recycling', item_name: 'copper-cable', fix_options: [] };
        const transfer: OutputTransferSummary = { source: { type: 'machine', id: 2 }, mechanism: 'result-placement', status: 'known', physical_target: { type: 'chest', id: 1 },
            results: [{ item_name: 'copper-cable', direct: 'rejected', coverage: 'missing', inserters: [] }] };
        const options = (form: ConfigFormData) =>
            (directReceiverRemovalOptions as (...args: unknown[]) => unknown[])([issue], [transfer], form.chests, { inserters: form.inserters, belts: form.belts });

        it('is not offered: a belt arm moves an item into the chest, and one that removes is refused', () => {
            expect(options(recycler(beltBufferForm()))).toEqual([]);
        });

        it('is offered for the chest that no belt arm fills', () => {
            const form = recycler(beltBufferForm());
            const idle = { ...form, inserters: form.inserters.filter(it => it.id !== 1) };
            expect(options(idle)).toEqual([{ chest: idle.chests[0], index: 0 }]);
        });
    });

    describe('a repair clicked again while coverage still describes the old form', () => {
        const missing: InserterCoverageIssue = { kind: 'missing_input_inserter', machine_id: 1, recipe: 'iron-gear-wheel', item_name: 'iron-plate', fix_options: [] };
        const fixes: InserterFixOption[] = [{ type: 'new_belt', item_name: 'iron-plate' }, { type: 'infinity_chest', item_name: 'iron-plate' }];
        const taker = (fields: object) => (form: ConfigFormData): ConfigFormData => ({ ...form,
            inserters: form.inserters.map(it => it.id === 2 ? inserter(2, { ...it, ...fields }) : it) });

        it.each(fixes)('adds nothing for $type while the taker out of the chest brings the item', fix => {
            const prev = beltBufferForm();
            expect(applyInserterFix(prev, missing, fix)).toBe(prev);
            const allows = taker({ filters: ['copper-plate'], filter_mode: 'blacklist' })(beltBufferForm());
            expect(applyInserterFix(allows, missing, fix)).toBe(allows);
        });

        it.each(fixes)('applies $type where the taker blacklists the item', fix => {
            const prev = taker({ filters: ['iron-plate'], filter_mode: 'blacklist' })(beltBufferForm());
            expect(applyInserterFix(prev, missing, fix)).not.toBe(prev);
        });
    });
});
