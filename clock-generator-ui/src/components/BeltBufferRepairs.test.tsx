// @vitest-environment happy-dom
import { screen } from '@testing-library/react';
import type { InserterCoverageIssue, OutputTransferSummary, SerializableMachineFacts } from 'clock-generator/browser';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { beltBufferForm } from '../test/beltBufferBuild';
import { machine, names, show } from '../test/fixtures';
import { buildValidationIssues } from '../utils/buildValidation';
import type { ConfigFormData } from '../utils/configForm/formData';
import { outputChestIssues } from '../utils/outputChestIssues';
import { BuildValidationPanel } from './BuildValidationPanel';
import { OutputTransferPanel } from './OutputTransferPanel';

/** The panel of the build's checks with the given coverage issues, as the page shows it */
function panel(form: ConfigFormData, coverage: InserterCoverageIssue[], outputTransfers?: OutputTransferSummary[]) {
    const chestIssues = outputChestIssues(form.chests, form.inserters, form.belts);
    const issues = buildValidationIssues({ fieldProblems: [], coverage, chests: form.chests, inserters: form.inserters, machines: form.machines, chestIssues,
        coverageText: () => 'Missing connection' });
    return show(<BuildValidationPanel issues={issues} machines={form.machines} belts={form.belts} chests={form.chests} inserters={form.inserters}
        outputTransfers={outputTransfers} onApplyFix={vi.fn()} onSwitchType={vi.fn()} onEnableRemoval={vi.fn()} onReview={vi.fn()} />,
    { names: names({ 'iron-plate': 'Iron plate', 'copper-cable': 'Copper cable' }) });
}

/** Machine 2, a recycler of copper cable, places its results into chest 1, which takes none of them */
const recycler = (form: ConfigFormData): ConfigFormData => ({ ...form,
    machines: [...form.machines, machine(2, { recipe: 'copper-cable-recycling', result_target: { type: 'chest', id: 1 } })] });
const rejected: InserterCoverageIssue = { kind: 'missing_output_inserter', machine_id: 2, recipe: 'copper-cable-recycling', item_name: 'copper-cable', fix_options: [] };
const transfer: OutputTransferSummary = { source: { type: 'machine', id: 2 }, mechanism: 'result-placement', status: 'known', physical_target: { type: 'chest', id: 1 },
    results: [{ item_name: 'copper-cable', direct: 'rejected', coverage: 'missing', inserters: [] }] };
const ENABLE = /Enable “Also remove unfiltered items” on Chest 1/;

describe('an empty infinity chest that a belt arm fills, in the repairs', () => {
    it('is offered as a source of its item, named by it', () => {
        const form = beltBufferForm();
        const missing: InserterCoverageIssue = { kind: 'missing_input_inserter', machine_id: 1, recipe: 'iron-gear-wheel', item_name: 'iron-plate',
            fix_options: [{ type: 'existing_connection', endpoint_type: 'chest', endpoint_id: 1, item_name: 'iron-plate' }] };
        panel({ ...form, inserters: form.inserters.filter(it => it.id !== 2) }, [missing]);
        expect(screen.getByRole('button', { name: /^Connect Chest 1 \(Iron plate\) to Machine 1/ })).toBeDefined();
    });

    it('has no repair that turns removal on, as the belt arm into a chest that removes is refused', async () => {
        const { user } = panel(recycler(beltBufferForm()), [rejected], [transfer]);
        // with no other repair, the menu itself is not offered
        const more = screen.queryByRole('button', { name: /Other options|Add destination/ });
        if (more) await user.click(more);
        expect(screen.queryByRole('menuitem', { name: ENABLE })).toBeNull();
        expect(screen.queryByText(ENABLE)).toBeNull();
    });

    it('has the repair where no belt arm fills the chest', async () => {
        const form = recycler(beltBufferForm());
        const { user } = panel({ ...form, inserters: form.inserters.filter(it => it.id !== 1) }, [rejected], [transfer]);
        await user.click(screen.getByRole('button', { name: /Other options|Add destination/ }));
        expect(screen.getByRole('menuitem', { name: ENABLE })).toBeDefined();
    });
});

describe('an empty infinity chest that a belt arm fills, at a recycler\'s output', () => {
    const facts = { recipe: 'copper-cable-recycling', crafting_speed: 1, productivity: 0, type: 'recycler', output_item: 'copper-cable', output_per_craft: 1,
        output_rate_per_second: 1, output_block_size: 10, overload_multiplier: 1, ticks_per_craft: 60, ticks_per_bonus_craft: 60, insertion_duration_ticks: 1, inputs: [],
        outputs: [{ item_name: 'copper-cable', amount_per_craft: 1, rate_per_second: 1, rate_ratio: { numerator: 1, denominator: 1 }, output_block_size: 10, stochastic: false }] } as SerializableMachineFacts;
    const showPanel = (form: ConfigFormData) => show(<OutputTransferPanel {...{ summary: transfer, chests: form.chests, facts, inserters: form.inserters, belts: form.belts } as ComponentProps<typeof OutputTransferPanel>} />);

    it('is not advised to remove unfiltered items', () => {
        showPanel(beltBufferForm());
        expect(screen.getByText(/takes none of these results/)).toBeDefined();
        expect(screen.queryByText(/Also remove unfiltered items/)).toBeNull();
    });

    it('is advised so where no belt arm fills it', () => {
        const form = beltBufferForm();
        showPanel({ ...form, inserters: form.inserters.filter(it => it.id !== 1) });
        expect(screen.getByText(/On Chest 1, enable “Also remove unfiltered items”/)).toBeDefined();
    });
});
