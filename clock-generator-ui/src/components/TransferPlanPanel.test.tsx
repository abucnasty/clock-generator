// @vitest-environment happy-dom
import { itemRef as fixtureItem } from 'clock-generator/light';
import { installBrowserSimulatorForTests } from '../test/browserSimulator';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import circuitExport from '../../../clock-generator/resources/config-samples/intermediates/processing-unit/processing-unit-80-circuit-export.json?raw';
import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installRunBackend, ConfigSchema, FactorioDataService, validateConfig, type SerializableTransferPlan } from 'clock-generator/browser';
import { names, show } from '../test/fixtures';
import { TransferPlanPanel } from './TransferPlanPanel';

installBrowserSimulatorForTests(installRunBackend);

FactorioDataService.initialize(JSON.parse(factorioData));

afterEach(() => { vi.restoreAllMocks(); });

const transfer_plan = { computed_lcm: 2, entities: [{ entity_id: 'inserter-one', entity_type: 'inserter', entity_number: 1,
    item_transfers: [{ item_name: { name: "iron-plate", quality: "normal" }, numerator: 3, denominator: 2 }] }] } as SerializableTransferPlan;
describe('Swing Plan', () => {
    it('shows each swing and the calculated LCM, and offers no way to change them', () => {
        show(<TransferPlanPanel transfer_plan={transfer_plan} />);
        expect(screen.getByText('LCM: 2')).toBeDefined();
        const rows = screen.getAllByRole('row').map(row => within(row).queryAllByRole('cell').map(cell => cell.textContent));
        expect(rows.at(-1)).toEqual(['InserterInserter 1', 'iron-plate', '3/2']);
        expect(screen.queryByText(/Exclude/)).toBeNull();
        expect(screen.queryByRole('button', { name: /LCM: iron-plate$/ })).toBeNull();
    });
});

it('lists the swing plan of the circuit export build, whose export inserters fill both lanes of a belt with circuits, with no key twice', () => {
    const plan = validateConfig(ConfigSchema.parse(JSON.parse(circuitExport))).transfer_plan;
    const exports = plan.entities.filter(entity => ['inserter:16', 'inserter:17'].includes(entity.entity_id));
    expect(exports.map(entity => entity.item_transfers.map(transfer => transfer.item_name))).toEqual([
        [{ name: "electronic-circuit", quality: "normal" }, { name: "electronic-circuit", quality: "normal" }],
        [{ name: "electronic-circuit", quality: "normal" }, { name: "electronic-circuit", quality: "normal" }],
    ]);
    // React says in the console when two rows of a list have the same key
    const error = vi.spyOn(console, 'error');
    show(<TransferPlanPanel transfer_plan={plan} />);
    expect(error).not.toHaveBeenCalled();
    // a row for each lane, the entity's type and name on its first
    const rows = screen.getAllByRole('row').map(row => within(row).queryAllByRole('cell').map(cell => cell.textContent));
    const first = rows.findIndex(([entity]) => entity === 'InserterInserter 16');
    expect(rows.slice(first, first + 4)).toEqual([
        ['InserterInserter 16', 'electronic-circuit', '2'], ['', 'electronic-circuit', '2'],
        ['InserterInserter 17', 'electronic-circuit', '2'], ['', 'electronic-circuit', '2'],
    ]);
});

it('shows the quality of each swing with a pip and reads it with the item name', () => {
    const item = fixtureItem('iron-plate', 'rare');
    const [entity] = transfer_plan.entities;
    const qualified_plan = { ...transfer_plan, entities: [{
        ...entity, item_transfers: [{ ...entity.item_transfers[0], item_name: item }],
    }] };
    show(<TransferPlanPanel transfer_plan={qualified_plan} />,
        { names: names({ 'iron-plate': 'Iron plate' }) });
    const cell = screen.getByRole('cell', { name: /Rare iron plate/i });
    expect(cell.querySelector('img[src$="/badge-rare.png"]')).not.toBeNull();
    expect(within(cell).getByText('Iron plate').closest('[title]')?.getAttribute('title')).toMatch(/Rare iron plate/i);
});
