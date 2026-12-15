// @vitest-environment happy-dom
import data from '../../../clock-generator/resources/data-filtered.json?raw';
import { screen, within } from '@testing-library/react';
import { FactorioDataService, type FactorioData } from 'clock-generator/browser';
import { describe, expect, it, vi } from 'vitest';
import { build, drill, machine, show } from '../test/fixtures';
import { minedItemNamesOf } from '../utils/minedItems';
import { DrillsForm } from './DrillsForm';
import { EntityEditDialog } from './EntityEditDialog';

const game = JSON.parse(data) as FactorioData;
FactorioDataService.initialize(game);
const minedItemNames = minedItemNamesOf(FactorioDataService.getAllResourceNames(), FactorioDataService.getAllItemNames());
const SOLID = ['calcite', 'coal', 'copper-ore', 'iron-ore', 'scrap', 'stone', 'tungsten-ore', 'uranium-ore'];

/** The ids of the tiles the open picker offers, by the names shown */
const offered = (picker: HTMLElement) => {
    const byName = new Map(Object.entries(game.names!.item).map(([id, name]) => [name, id]));
    return within(within(picker).getByRole('group', { name: 'Choose an item' })).getAllByRole('button')
        .map(tile => byName.get(tile.getAttribute('aria-label')!) ?? tile.getAttribute('aria-label')).sort();
};

describe('the drills offer the solid resources only', () => {
    it('are the resources that are items', () => {
        expect([...minedItemNames].sort()).toEqual(SOLID);
    });

    it('in the Drills list', async () => {
        const form = build({ drills: { configs: [drill(1)] } });
        const { user } = show(<DrillsForm drills={form.drills!.configs} minedItemNames={minedItemNames} machines={form.machines} belts={[]} chests={[]}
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
        const { user } = show(<EntityEditDialog open onClose={vi.fn()} entityType="drill" entityId={1} machines={[machine()]} inserters={[]} belts={[]}
            chests={[]} drills={[drill(1)]} recipeNames={[]} itemNames={[]} minedItemNames={minedItemNames} getRecipeInfo={() => null}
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
});
