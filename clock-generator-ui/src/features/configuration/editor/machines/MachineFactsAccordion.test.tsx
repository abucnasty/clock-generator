// @vitest-environment happy-dom
import { fireEvent, screen } from '@testing-library/react';
import data from 'clock-generator/resources/data-filtered.json?raw';
import { computeMachineFacts, FactorioDataService } from 'clock-generator/browser';
import { expect, it } from 'vitest';
import { show } from '@/test/fixtures';
import { MachineFactsAccordion } from './MachineFactsAccordion';

FactorioDataService.initialize(JSON.parse(data));

it('says that the insertion duration ends when the output is full', async () => {
    const facts = computeMachineFacts({ recipe: { name: 'copper-cable', quality: 'normal' }, prototype: 'assembling-machine-3', crafting_speed: 0.75, productivity: 0 });
    show(<MachineFactsAccordion machine_id={1} facts={facts} inline />);
    fireEvent.mouseOver(screen.getByText('Insertion Duration:'));
    expect((await screen.findByRole('tooltip')).textContent).toBe(
        'How long items can still be inserted, in ticks, before the machine takes no more ingredients because its output is full. '
        + 'It is impacted by both crafting speed and productivity.120 ticks',
    );
});
