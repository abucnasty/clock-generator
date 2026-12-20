// @vitest-environment happy-dom
import data from '../../../../../clock-generator/resources/data-filtered.json?raw';
import { screen, within } from '@testing-library/react';
import { FactorioDataService, type FactorioData } from 'clock-generator/browser';
import { describe, expect, it, vi } from 'vitest';
import { build, drill, machine, show } from '@/test/fixtures';
import { minedItemNamesOf } from '@/utils/minedItems';
import { DrillsForm } from './DrillsForm';
import { EntityEditDialog } from '../editor/EntityEditDialog';

const game = JSON.parse(data) as FactorioData;
FactorioDataService.initialize(game);
const mined_item_names = minedItemNamesOf(FactorioDataService.getAllResourceNames(), FactorioDataService.getAllItemNames());
const SOLID = ['calcite', 'coal', 'copper-ore', 'iron-ore', 'scrap', 'stone', 'tungsten-ore', 'uranium-ore'];

/** The ids of the tiles the open picker offers, by the names shown */
const offered = (picker: HTMLElement) => {
    const by_name = new Map(Object.entries(game.names!.item).map(([id, name]) => [name, id]));
    return within(within(picker).getByRole('group', { name: 'Choose an item' })).getAllByRole('button')
        .map(tile => by_name.get(tile.getAttribute('aria-label')!) ?? tile.getAttribute('aria-label')).sort();
};

describe('the drills offer the solid resources only', () => {
    it('are the resources that are items', () => {
        expect([...mined_item_names].sort()).toEqual(SOLID);
    });

    it('in the Drills list', async () => {
        const form = build({ drills: { configs: [drill(1)] } });
        const { user } = show(<DrillsForm drills={form.drills!.configs} mined_item_names={mined_item_names} machines={form.machines} belts={[]} chests={[]}
            inserters={[]} onAdd={vi.fn()} onUpdate={vi.fn()} onRemove={vi.fn()} onReorder={vi.fn()} onDuplicate={vi.fn()} />, { names: game.names });
        await user.click(screen.getByRole('button', { name: 'Mined Resource, Drill 1' }));
        const picker = screen.getByRole('dialog');
        const tiles = [];
        for (const tab of within(picker).getAllByRole('tab')) {
            await user.click(tab);
            tiles.push(...offered(picker));
        }
        expect(tiles.sort()).toEqual(SOLID);
        expect(tiles).not.toContain('fluorine-vent');
    });

    it('in the drill edit dialog', async () => {
        const { user } = show(<EntityEditDialog open onClose={vi.fn()} entity_type="drill" entity_id={1} machines={[machine()]} inserters={[]} belts={[]}
            chests={[]} drills={[drill(1)]} recipe_names={[]} item_names={[]} mined_item_names={mined_item_names} getRecipeInfo={() => null}
            onPatchMachine={vi.fn()} onUpdateInserter={vi.fn()} onUpdateBelt={vi.fn()} onUpdateChest={vi.fn()} onSwitchChestType={vi.fn()}
            onUpdateDrill={vi.fn()} />, { names: game.names });
        await user.click(screen.getByRole('button', { name: 'Mined Resource, Drill 1' }));
        const picker = screen.getAllByRole('dialog').at(-1)!;
        const tiles = [];
        for (const tab of within(picker).getAllByRole('tab')) {
            await user.click(tab);
            tiles.push(...offered(picker));
        }
        expect(tiles.sort()).toEqual(SOLID);
    });

    /** Opens the picker of a drill saved with a fluid resource, and checks that it shows it and offers it no more */
    async function savedVent(user: ReturnType<typeof show>['user'], on_update: ReturnType<typeof vi.fn>) {
        const field = screen.getByRole<HTMLInputElement>('button', { name: 'Mined Resource, Drill 1' });
        expect(field.value).toBe('Fluorine vent');
        await user.click(field);
        const picker = screen.getAllByRole('dialog').at(-1)!;
        const tiles = [];
        for (const tab of within(picker).getAllByRole('tab')) {
            await user.click(tab);
            tiles.push(...offered(picker));
        }
        expect(tiles.sort()).toEqual(SOLID);
        await user.type(within(picker).getByRole('textbox', { name: 'Search items' }), 'fluorine');
        expect(within(picker).getByText('No matching items.')).toBeDefined();
        // nothing is chosen until a solid resource is: Apply cannot put the vent back
        expect(within(picker).getByRole<HTMLButtonElement>('button', { name: 'Apply' }).disabled).toBe(true);
        expect(on_update).not.toHaveBeenCalled();
    }

    it('in the Drills list, where a saved fluid resource stays in sight and cannot be picked again', async () => {
        const form = build({ drills: { configs: [drill(1, { mined_item_name: { name: "fluorine-vent", quality: "normal" } })] } });
        const onUpdate = vi.fn();
        const { user } = show(<DrillsForm drills={form.drills!.configs} mined_item_names={mined_item_names} machines={form.machines} belts={[]} chests={[]}
            inserters={[]} onAdd={vi.fn()} onUpdate={onUpdate} onRemove={vi.fn()} onReorder={vi.fn()} onDuplicate={vi.fn()} />, { names: game.names });
        await savedVent(user, onUpdate);
    });

    it('in the drill edit dialog, where a saved fluid resource stays in sight and cannot be picked again', async () => {
        const onUpdate = vi.fn();
        const { user } = show(<EntityEditDialog open onClose={vi.fn()} entity_type="drill" entity_id={1} machines={[machine()]} inserters={[]} belts={[]}
            chests={[]} drills={[drill(1, { mined_item_name: { name: "fluorine-vent", quality: "normal" } })]} recipe_names={[]} item_names={[]} mined_item_names={mined_item_names} getRecipeInfo={() => null}
            onPatchMachine={vi.fn()} onUpdateInserter={vi.fn()} onUpdateBelt={vi.fn()} onUpdateChest={vi.fn()} onSwitchChestType={vi.fn()}
            onUpdateDrill={onUpdate} />, { names: game.names });
        await savedVent(user, onUpdate);
    });
});

it('steps both drill percentages by ten in the list (11)', async () => {
    const onUpdate = vi.fn();
    const { user } = show(<DrillsForm drills={[drill(1)]} mined_item_names={mined_item_names} machines={[machine()]} belts={[]} chests={[]}
        inserters={[]} onAdd={vi.fn()} onUpdate={onUpdate} onRemove={vi.fn()} onReorder={vi.fn()} onDuplicate={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Entity details for Drill 1' }));
    for (const [label, patch] of [['Mining speed bonus (%)', { speed_bonus: 0.1 }], ['Productivity (%)', { productivity: 10 }]] as const) {
        const input = screen.getByLabelText(label);
        const field = within(input.closest('.MuiFormControl-root')!);
        expect(field.getByRole('button', { name: 'Decrease' }).hasAttribute('disabled')).toBe(true);
        await user.click(field.getByRole('button', { name: 'Increase' }));
        expect(onUpdate).toHaveBeenLastCalledWith(0, patch);
    }
});
