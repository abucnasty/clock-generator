// @vitest-environment happy-dom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import data from 'clock-generator/resources/data-filtered.json?raw';
import { computeMachineFacts, FactorioDataService, type SerializableMachineFacts } from 'clock-generator/browser';
import { expect, it } from 'vitest';
import { show } from '@/test/fixtures';
import { MachineFactsAccordion } from './MachineFactsAccordion';
import { MachineProductionSummary } from './MachineProductionSummary';

FactorioDataService.initialize(JSON.parse(data));

it('says that the insertion duration ends when the output is full', async () => {
    const facts = computeMachineFacts({ recipe: { name: 'copper-cable', quality: 'normal' }, prototype: 'assembling-machine-3', crafting_speed: 0.75, productivity: 0 });
    show(<MachineFactsAccordion facts={facts} />);
    fireEvent.mouseOver(screen.getByText('Insertion Duration:'));
    expect((await screen.findByRole('tooltip')).textContent).toBe(
        'How long items can still be inserted, in ticks, before the machine takes no more ingredients because its output is full. '
        + 'It is impacted by both crafting speed and productivity.120 ticks',
    );
});

it('rounds maximum output, input and fuel rates down, shows the exact fuel rate on hover, and keeps ordinary rounding at target', async () => {
    const facts: SerializableMachineFacts = {
        ...computeMachineFacts({ recipe: { name: 'grenade', quality: 'normal' }, prototype: 'assembling-machine-3', crafting_speed: 1.25, productivity: 0 }),
        fuel: { item_name: { name: 'coal', quality: 'normal' }, amount_per_craft: 1, consumption_rate_per_second: 0.15625, energy_consumption_bonus: 0 },
    };
    const max_view = show(<MachineFactsAccordion facts={facts} />);
    // 0.15625/s output, 0.78125/s iron-plate, 1.5625/s coal, 0.15625/s fuel -> all floored
    expect(screen.getAllByText(/^0\.15\/s/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('0.78/s')).toBeDefined();
    expect(screen.getByText('1.56/s')).toBeDefined();
    expect(screen.queryByText(/0\.16\/s/)).toBeNull();
    await max_view.user.hover(screen.getByText('Fuel:'));
    expect((await screen.findByRole('tooltip')).textContent).toBe('Fuel items burned per second while crafting0.15625/s while crafting');

    cleanup();
    const target_view = show(<MachineFactsAccordion facts={facts} target_rate={{ machine_id: 1, output_rate_per_second: 0.15625, crafting_share: 1, outputs: [{ item_name: facts.output_item, rate_per_second: 0.15625 }] }} />);
    expect(screen.getAllByText(/^0\.16\/s/).length).toBeGreaterThanOrEqual(2);
    await target_view.user.hover(screen.getByText('Fuel at target:'));
    expect((await screen.findByRole('tooltip')).textContent).toBe('Average fuel demand per second at the requested target0.15625/s averaged at target');

    // Form MachineProductionSummary agrees with MachineFactsAccordion at Max (0.15/s) and keeps ordinary rounding at target (0.16/s)
    cleanup();
    show(<MachineProductionSummary facts={facts} />);
    expect(screen.getByRole('img', { name: /0\.15\/s/ })).toBeDefined();
    expect(screen.getByRole('img', { name: /maximum consumption 0\.78 per second/ })).toBeDefined();
    expect(screen.getByRole('img', { name: /0\.15 per second while crafting/ })).toBeDefined();
    expect(screen.queryByText(/0\.16\/s/)).toBeNull();

    cleanup();
    show(<MachineProductionSummary facts={facts} at_target target_rate={{ machine_id: 1, output_rate_per_second: 0.15625, crafting_share: 1, outputs: [{ item_name: facts.output_item, rate_per_second: 0.15625 }] }} />);
    expect(screen.getByRole('img', { name: /0\.16\/s/ })).toBeDefined();
    expect(screen.getByRole('img', { name: /0\.16 per second averaged at target/ })).toBeDefined();
});
