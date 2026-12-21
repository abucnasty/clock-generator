// @vitest-environment happy-dom
import { act, fireEvent, screen, within } from '@testing-library/react';
import type { OutputTransferSummary, SerializableMachineFacts } from 'clock-generator/browser';
import { itemRef as fixtureItem, type ItemRef } from 'clock-generator/light';
import { describe, expect, it, vi } from 'vitest';
import { build, machine, names, show } from '@/test/fixtures';
import { configured } from '@/test/configured';
import type { EngineQuery } from '@/worker/types';
import { EntityEditDialog } from './EntityEditDialog';

const answer = vi.hoisted(() => vi.fn());
vi.mock('@/worker/engineClient', () => ({ askEngine: answer }));

describe('qualified items', { timeout: 20_000 }, () => {
    const recipe = 'iron-plate';
    const normal = fixtureItem(recipe);
    const uncommon = fixtureItem(recipe, 'uncommon');
    const transfer = (item_name: ItemRef, inserter_id: number): OutputTransferSummary => ({
        source: { type: 'machine', id: 1 }, physical_target: null, mechanism: 'inserters', status: 'known',
        results: [{ item_name, direct: 'none', coverage: 'covered', inserters: [{ inserter_id, target: { type: 'chest', id: 1 } }] }],
    });

    it('keeps the edited draft current with or without a configured lookup', async () => {
        for (const variant_available of [true, false]) {
            const row = machine(1, { recipe: fixtureItem(recipe, 'uncommon'), prototype: 'electric-furnace', crafting_speed: variant_available ? 4 : 6 });
            const edited_prototype = 'steel-furnace';
            const facts: SerializableMachineFacts = {
                recipe, crafting_speed: row.crafting_speed, productivity: 0, type: 'furnace', output_item: normal,
                output_per_craft: 1, output_rate_per_second: 1, output_block_size: 1, overload_multiplier: 1,
                ticks_per_craft: 60, ticks_per_bonus_craft: 0, insertion_duration_ticks: 1, inputs: [],
            };
            let resolveFacts!: (facts: SerializableMachineFacts) => void;
            const pending = new Promise<SerializableMachineFacts>(resolve => { resolveFacts = resolve; });
            answer.mockImplementation(async (query: EngineQuery) => query.kind === 'machine-facts' && query.params.prototype === edited_prototype ? pending : facts);
            const dialog_ui = <EntityEditDialog open entity_type="machine" entity_id={1} onClose={vi.fn()} />;
            const state = {
                recipe_names: [recipe],
                getRecipeInfo: ({ quality }: import('clock-generator/light').RecipeRef) => quality === 'uncommon'
                    ? variant_available ? { ingredients: [], results: [uncommon] } : null : { ingredients: [], results: [normal] },
            };
            const { rerender, unmount } = show(configured(dialog_ui, { config: build({ machines: [row] }), state: { ...state, output_transfers: [transfer(normal, 7)] } }), {
                names: names({ 'iron-plate': 'Iron plate', 'electric-furnace': 'Electric furnace', 'steel-furnace': 'Steel furnace' }),
                crafting_machines: {
                    machines: ['electric-furnace', 'steel-furnace'].map(name => ({
                        name, type: 'furnace', crafting_speed: 2, crafting_categories: ['smelting'], burner_fuel_categories: [],
                    })),
                    recipeCategories: { [recipe]: ['smelting'] },
                },
            });
            await act(async () => {});
            const dialog = within(screen.getByRole('dialog', { name: 'Machine 1' }));
            expect(dialog.getByRole('button', { name: 'Edit Inserter 7' })).toBeDefined();
            fireEvent.click(dialog.getByRole('button', { name: 'Machine' }));
            fireEvent.click(screen.getByRole('button', { name: 'Steel furnace' }));
            fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
            expect(dialog.queryByRole('button', { name: 'Edit Inserter 7' })).toBeNull();
            expect(dialog.queryByRole('group', { name: 'Iron plate' })).toBeNull();
            expect(dialog.queryAllByText('Output routes unavailable').length).toBeGreaterThan(0);
            expect(Boolean(dialog.queryByRole('group', { name: 'Uncommon iron plate' }))).toBe(variant_available);

            await act(async () => resolveFacts({ ...facts, output_item: uncommon }));
            expect(dialog.getByRole('group', { name: 'Uncommon iron plate' })).toBeDefined();
            fireEvent.click(dialog.getByRole('button', { name: /Machine Facts/i }));
            expect(dialog.getAllByText('Uncommon iron plate')).toHaveLength(3);
            rerender(configured(dialog_ui, {
                config: build({ machines: [{ ...row, prototype: edited_prototype }] }), state: { ...state, output_transfers: [transfer(uncommon, 8)] },
            }));
            expect(dialog.getByRole('button', { name: 'Edit Inserter 8' })).toBeDefined();
            expect(dialog.queryByRole('button', { name: 'Edit Inserter 7' })).toBeNull();
            unmount();
        }
    });
});
