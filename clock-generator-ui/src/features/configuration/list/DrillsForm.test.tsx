// @vitest-environment happy-dom
import drillBeltSample from 'clock-generator/resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt.json';
import data from 'clock-generator/resources/data-filtered.json?raw';
import { screen, within } from '@testing-library/react';
import { FactorioDataService, type Config, type FactorioData } from 'clock-generator/browser';
import { describe, expect, it, vi } from 'vitest';
import { build, drill, infinityChest, inserter, machine, show } from '@/test/fixtures';
import { configurationActions, configured } from '@/test/configured';
import { configToFormData } from '@/utils/configForm/configMapping';
import type { DrillFormData } from '@/utils/configForm/formData';
import { minedItemNamesOf } from '@/utils/minedItems';
import { DrillsForm } from './DrillsForm';
import { EntityEditDialog } from '../editor/EntityEditDialog';
import { InsertersForm } from '../editor/inserters/InsertersForm';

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
        const { user } = show(configured(<DrillsForm drills={form.drills!.configs} mined_item_names={mined_item_names} machines={form.machines} belts={[]} chests={[]}
            inserters={[]} />), { names: game.names });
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
        const { user } = show(configured(<EntityEditDialog open onClose={vi.fn()} entity_type="drill" entity_id={1} />,
            { config: build({ drills: { configs: [drill(1)] } }), state: { mined_item_names } }), { names: game.names });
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
        const { user } = show(configured(<DrillsForm drills={form.drills!.configs} mined_item_names={mined_item_names} machines={form.machines} belts={[]} chests={[]}
            inserters={[]} />, { actions: { ...configurationActions(), updateDrill: onUpdate } }), { names: game.names });
        await savedVent(user, onUpdate);
    });

    it('in the drill edit dialog, where a saved fluid resource stays in sight and cannot be picked again', async () => {
        const actions = configurationActions();
        const { user } = show(configured(<EntityEditDialog open onClose={vi.fn()} entity_type="drill" entity_id={1} />, {
            config: build({ drills: { configs: [drill(1, { mined_item_name: { name: "fluorine-vent", quality: "normal" } })] } }),
            state: { mined_item_names }, actions,
        }), { names: game.names });
        await savedVent(user, actions.updateDrill);
    });
});

it('steps both drill percentages by ten in the list (11)', async () => {
    const onUpdate = vi.fn();
    const { user } = show(configured(<DrillsForm drills={[drill(1)]} mined_item_names={mined_item_names} machines={[machine()]} belts={[]} chests={[]}
        inserters={[]} />, { actions: { ...configurationActions(), updateDrill: onUpdate } }));
    await user.click(screen.getByRole('button', { name: 'Entity details for Drill 1' }));
    for (const [label, patch] of [['Mining speed bonus (%)', { speed_bonus: 0.1 }], ['Productivity (%)', { productivity: 10 }]] as const) {
        const input = screen.getByLabelText(label);
        const field = within(input.closest('.MuiFormControl-root')!);
        // productivity ends at 0; a speed bonus goes below it, as slower modules make it
        expect(field.getByRole('button', { name: 'Decrease' }).hasAttribute('disabled')).toBe(label === 'Productivity (%)');
        await user.click(field.getByRole('button', { name: 'Increase' }));
        expect(onUpdate).toHaveBeenLastCalledWith(0, patch);
    }
});

it.each(['drill', 'inserter'] as const)('keeps the captured settings of the windows of a %s when they are saved unchanged, and drops them with other windows', async kind => {
    const windows = { mode: 'CLOCKED' as const, ranges: [{ start: 1, end: 10 }], window_cycle_ticks: 120 };
    const enable_control = { ...windows, decider_build_order: 0, latency_ticks: 1 };
    const actions = configurationActions();
    const form = build({ chests: [infinityChest()], inserters: [inserter(1, { overrides: { enable_control } })],
        drills: { configs: [drill(1, { target: { type: 'chest', id: 1 }, overrides: { enable_control, extra_window_ticks: 3 } })] } });
    const lists = { machines: form.machines, belts: [], chests: form.chests, inserters: form.inserters };
    const { user } = show(configured(kind === 'drill' ? <DrillsForm drills={form.drills!.configs} mined_item_names={mined_item_names} {...lists} />
        : <InsertersForm item_names={[]} getRecipeInfo={() => null} {...lists} />, { config: form, actions }), { names: game.names });
    await user.click(screen.getByRole('button', { name: `Entity details for ${kind === 'drill' ? 'Drill' : 'Inserter'} 1` }));
    if (kind === 'inserter') await user.click(screen.getByRole('tab', { name: 'Enable control override' }));
    const update = kind === 'drill' ? actions.updateDrill : actions.updateInserter;
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(update).not.toHaveBeenCalled();
    const start = screen.getByLabelText('Start tick, enable window 1');
    await user.clear(start);
    await user.type(start, '2');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const other = { ...windows, ranges: [{ start: 2, end: 10 }] };
    expect(update.mock.calls).toStrictEqual([[0, { overrides: { enable_control: other, ...(kind === 'drill' && { extra_window_ticks: 3 }) } }]]);
});

it('offers a drill that feeds a belt only Auto and Always on, and lets a stored Clocked rule be corrected', async () => {
    const actions = configurationActions();
    const form = configToFormData(drillBeltSample as unknown as Config);
    const drillsOf = (overrides?: DrillFormData['overrides']) => configured(<DrillsForm drills={form.drills!.configs.map(row => ({ ...row, overrides }))}
        mined_item_names={mined_item_names} machines={form.machines} belts={form.belts} chests={form.chests} inserters={form.inserters} />, { config: form, actions });
    const modes = () => screen.getAllByRole<HTMLInputElement>('radio').map(radio => radio.value);
    const { user, rerender } = show(drillsOf(), { names: game.names });
    await user.click(screen.getByRole('button', { name: 'Entity details for Drill 1' }));
    expect(modes()).toEqual(['AUTO', 'ALWAYS']);

    rerender(drillsOf({ enable_control: { mode: 'CLOCKED', ranges: [{ start: 1, end: 10 }] } }));
    expect(modes()).toEqual(['AUTO', 'ALWAYS', 'CLOCKED']);
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /^Clocked/ }).checked).toBe(true);
    await user.click(screen.getByRole('radio', { name: /^Always on/ }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(actions.updateDrill).toHaveBeenCalledExactlyOnceWith(0, { overrides: { enable_control: { mode: 'ALWAYS' } } });
});
