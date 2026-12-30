// @vitest-environment happy-dom
import { itemRef as fixtureItem } from 'clock-generator/light';
import { installBrowserSimulatorForTests } from '../test/browserSimulator';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import circuitExport from 'clock-generator/resources/config-samples/intermediates/processing-unit/processing-unit-80-circuit-export.json?raw';
import stoneBrickDrill from 'clock-generator/resources/config-samples/smelting/stone-brick/stone-brick-120-drill-direct-insert.json?raw';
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
describe('Transfer plan', () => {
    const swingsOf = (numerator: number, denominator: number, parts: number) => {
        const [entity] = transfer_plan.entities;
        const plan = { ...transfer_plan, entities: [{ ...entity, item_transfers: [{ ...entity.item_transfers[0], numerator, denominator }] }] };
        const { unmount } = show(<TransferPlanPanel transfer_plan={plan} parts={parts} />);
        const row = within(screen.getAllByRole('row').at(-1)!).getAllByRole('cell').map(cell => cell.textContent);
        unmount();
        return row;
    };
    it('shows the swings of a whole period: an inserter with 15/4 of a swing in each of 4 parts makes 15', () => {
        expect(swingsOf(15, 4, 4)).toEqual(['InserterInserter 1', 'iron-plate', '15 swings']);
        expect(swingsOf(1, 1, 4).at(-1)).toBe('4 swings');
        expect(swingsOf(1, 4, 4).at(-1)).toBe('1 swing');
    });
    it('shows a fraction in lowest terms where the swings do not come out whole each period', () => {
        expect(swingsOf(3, 2, 1).at(-1)).toBe('3/2 swings');
        expect(swingsOf(15, 8, 4).at(-1)).toBe('15/2 swings');
    });
    it('offers no way to change the swings, and does not name the LCM', () => {
        show(<TransferPlanPanel transfer_plan={transfer_plan} parts={2} />);
        const rows = screen.getAllByRole('row').map(row => within(row).queryAllByRole('cell').map(cell => cell.textContent));
        expect(rows.at(-1)).toEqual(['InserterInserter 1', 'iron-plate', '3 swings']);
        expect(screen.queryByText(/LCM/)).toBeNull();
        expect(screen.queryByText(/Exclude/)).toBeNull();
        expect(screen.queryByRole('button', { name: /LCM: iron-plate$/ })).toBeNull();
    });
});

it('lists the transfer plan of the circuit export build, whose export inserters fill both lanes of a belt with circuits, with no key twice', () => {
    const { transfer_plan: plan, used_lcm } = validateConfig(ConfigSchema.parse(JSON.parse(circuitExport)));
    // 2 swings in each of the 11 parts of the period
    expect(used_lcm).toBe(11);
    const exports = plan.entities.filter(entity => ['inserter:16', 'inserter:17'].includes(entity.entity_id));
    expect(exports.map(entity => entity.item_transfers.map(transfer => transfer.item_name))).toEqual([
        [{ name: "electronic-circuit", quality: "normal" }, { name: "electronic-circuit", quality: "normal" }],
        [{ name: "electronic-circuit", quality: "normal" }, { name: "electronic-circuit", quality: "normal" }],
    ]);
    // React says in the console when two rows of a list have the same key
    const error = vi.spyOn(console, 'error');
    show(<TransferPlanPanel transfer_plan={plan} parts={used_lcm} />);
    expect(error).not.toHaveBeenCalled();
    // a row for each lane, the entity's type and name on its first
    const rows = screen.getAllByRole('row').map(row => within(row).queryAllByRole('cell').map(cell => cell.textContent));
    const first = rows.findIndex(([entity]) => entity === 'InserterInserter 16');
    expect(rows.slice(first, first + 4)).toEqual([
        ['InserterInserter 16', 'electronic-circuit', '22 swings'], ['', 'electronic-circuit', '22 swings'],
        ['InserterInserter 17', 'electronic-circuit', '22 swings'], ['', 'electronic-circuit', '22 swings'],
    ]);
});

it('gives the items of a drill, not swings: 128 stone in a period of 6 swings', () => {
    const { transfer_plan: plan, used_lcm } = validateConfig(ConfigSchema.parse(JSON.parse(stoneBrickDrill)));
    show(<TransferPlanPanel transfer_plan={plan} parts={used_lcm} />);
    expect(screen.getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['Entity', 'Item', 'Each period']);
    const rows = screen.getAllByRole('row').map(row => within(row).queryAllByRole('cell').map(cell => cell.textContent));
    expect(rows.filter(([entity]) => entity?.startsWith('Drill'))).toEqual([['DrillDrill 1', 'stone', '128 items']]);
    expect(rows.filter(([entity]) => entity?.startsWith('Inserter')).every(([, , amount]) => /^\S+ swings?$/.test(amount!))).toBe(true);
});

it('shows the quality of each swing with a pip and reads it with the item name', () => {
    const item = fixtureItem('iron-plate', 'rare');
    const [entity] = transfer_plan.entities;
    const qualified_plan = { ...transfer_plan, entities: [{
        ...entity, item_transfers: [{ ...entity.item_transfers[0], item_name: item }],
    }] };
    show(<TransferPlanPanel transfer_plan={qualified_plan} parts={2} />,
        { names: names({ 'iron-plate': 'Iron plate' }) });
    const cell = screen.getByRole('cell', { name: /Rare iron plate/i });
    expect(cell.querySelector('img[src$="/badge-rare.png"]')).not.toBeNull();
    expect(within(cell).getByText('Iron plate').closest('[title]')?.getAttribute('title')).toMatch(/Rare iron plate/i);
});
