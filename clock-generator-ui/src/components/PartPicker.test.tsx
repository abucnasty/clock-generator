// @vitest-environment happy-dom
import { within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { madeBuild, settledMadeBuild, workerAnswerOfEntities } from '../test/madeBuild';
import { show } from '../test/fixtures';
import type { PastedBlueprint } from '../worker/types';
import { PartPicker } from './PartPicker';

const NAMES = { item: { 'advanced-circuit': 'Advanced circuit', 'chemical-science-pack': 'Chemical science pack', 'electronic-circuit': 'Electronic circuit', 'plastic-bar': 'Plastic bar' },
    recipe: { 'advanced-circuit': 'Advanced circuit', 'chemical-science-pack': 'Chemical science pack' } };

function draw(pasted: PastedBlueprint, answers: Record<string, string> = {}) {
    const onSelect = vi.fn(), onAnswer = vi.fn();
    const shown = show(<PartPicker pasted={pasted} answers={answers} onAnswer={onAnswer} onSelect={onSelect} />, { names: NAMES });
    return { ...shown, onSelect, onAnswer };
}
const radios = (container: HTMLElement) => within(container).getAllByRole<HTMLInputElement>('radio');
const checkedNames = (container: HTMLElement) => radios(container).filter(radio => radio.checked).map(radio => radio.closest('label')?.textContent);

describe('the part picker', () => {
    it('offers radio and checkbox controls only for sections that have a machine row', async () => {
        const pasted = workerAnswerOfEntities([
            { entity_number: 1, name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 }, recipe: 'iron-gear-wheel' },
            { entity_number: 2, name: 'assembling-machine-2', position: { x: 8.5, y: 1.5 }, recipe: 'copper-cable' },
            { entity_number: 3, name: 'assembling-machine-2', position: { x: 15.5, y: 1.5 } },
        ]);
        const { container, user, onSelect } = draw(pasted);
        const controls = within(container);
        expect(radios(container)).toHaveLength(3);
        expect(controls.getAllByRole('checkbox')).toHaveLength(2);
        await user.click(controls.getByRole('radio', { name: /^Section 2: 1 machine/ }));
        expect(onSelect).toHaveBeenLastCalledWith([2]);
        await user.click(controls.getByRole('checkbox', { name: 'Unit 1 (Machine 1)' }));
        expect(onSelect).toHaveBeenLastCalledWith([1]);
    });

    it('is not offered where the paste has fewer than two parts', () => {
        const { container } = draw({ ...madeBuild(), parts: [], units: [] });
        expect(container.querySelector('[data-part-picker]')).toBeNull();
    });

    it('lists the whole paste and each part, with the whole paste checked while nothing is selected', () => {
        const { container } = draw(madeBuild());
        expect(within(container).getByRole('radiogroup', { name: 'Section to clock' })).toBeDefined();
        expect(radios(container).map(radio => radio.closest('label')?.textContent)).toEqual(
            ['The whole paste (7 machines)', 'Section 1: 4 machines, Advanced circuit', 'Section 2: 3 machines, Chemical science pack']);
        expect(checkedNames(container)).toEqual(['The whole paste (7 machines)']);
        expect(within(container).getByRole('status').textContent).toBe('The whole paste: 7 machines');
    });

    it('picks a part by replacing the selection with exactly its unit keys, and the whole paste by the empty set', async () => {
        const { container, user, onSelect } = draw(madeBuild());
        await user.click(within(container).getByRole('radio', { name: 'Section 2: 3 machines, Chemical science pack' }));
        expect(onSelect).toHaveBeenLastCalledWith([100, 105, 110]);
        await user.click(within(container).getByRole('radio', { name: 'Section 1: 4 machines, Advanced circuit' }));
        expect(onSelect).toHaveBeenLastCalledWith([63, 68, 73, 78]);
        const picked = draw(madeBuild({ selection: [100, 105, 110] }));
        await picked.user.click(within(picked.container).getByRole('radio', { name: 'The whole paste (7 machines)' }));
        expect(picked.onSelect).toHaveBeenLastCalledWith([]);
    });

    it('checks the part that the engine\'s selection equals, and says so', () => {
        const { container } = draw(madeBuild({ selection: [100, 105, 110] }));
        expect(checkedNames(container)).toEqual(['Section 2: 3 machines, Chemical science pack']);
        expect(within(container).getByRole('status').textContent).toBe('Section 2 picked: 3 machines');
    });

    it('checks no radio for a set of units that is not exactly a part, and offers Clear selection', async () => {
        const { container, user, onSelect } = draw(madeBuild({ selection: [73, 78, 100] }));
        expect(checkedNames(container)).toEqual([]);
        const status = within(container).getByRole('status');
        expect(status.textContent).toContain('Custom selection: 3 of 7 units, 3 of 7 machines, from section 1 and section 2');
        expect(status.getAttribute('aria-live')).toBe('polite');
        await user.click(within(container).getByRole('button', { name: 'Clear selection' }));
        expect(onSelect).toHaveBeenLastCalledWith([]);
    });

    it('lists the units of each part by their order, checked as the selection holds them, and toggles one into a new set', async () => {
        const { container, user, onSelect } = draw(madeBuild({ selection: [73, 78, 100] }));
        const boxes = within(container).getAllByRole<HTMLInputElement>('checkbox');
        expect(boxes.map(box => box.closest('label')?.textContent)).toEqual(['Unit 1 (Machine 1)', 'Unit 2 (Machine 2)', 'Unit 3 (Machine 3)', 'Unit 4 (Machine 4)',
            'Unit 1 (Machine 5)', 'Unit 2 (Machine 6)', 'Unit 3 (Machine 7)']);
        expect(boxes.map(box => box.checked)).toEqual([false, false, true, true, true, false, false]);
        expect(boxes[2].closest('[data-unit-key]')?.getAttribute('data-unit-key')).toBe('73');
        await user.click(boxes[0]);
        expect(onSelect).toHaveBeenLastCalledWith([63, 73, 78, 100]);
        await user.click(boxes[3]);
        expect(onSelect).toHaveBeenLastCalledWith([73, 100]);
    });

    it('shows the lanes where the selection is cut: a taken lane with a supply field that defaults to its capacity, until a value is typed', async () => {
        const unit = madeBuild({ selection: [100] });
        const lane = unit.selection!.lanes.find(row => row.role === 'takes' && row.line === 24 && row.lane === 2)!;
        expect(lane.capacity).toBe(120);
        const { container, user, onAnswer } = draw(unit);
        const row = container.querySelector<HTMLElement>(`[data-cut-lane="${lane.supply_key}"]`)!;
        expect(row.textContent).toContain(`Takes from Belt ${lane.place}, lane 2`);
        expect(within(row).getByText('Advanced circuit')).toBeDefined();
        const field = within(row).getByRole<HTMLInputElement>('textbox', { name: `Supply of Belt ${lane.place}, lane 2` });
        expect(field.value).toBe('120');
        expect(within(row).getByText('please check')).toBeDefined();
        await user.clear(field);
        await user.type(field, '12');
        await user.tab();
        expect(onAnswer).toHaveBeenLastCalledWith(lane.supply_key, '12');
    });

    it('marks a typed supply as checked, removes it when emptied, and takes a value above the capacity', async () => {
        const unit = madeBuild({ selection: [100] });
        const lane = unit.selection!.lanes.find(row => row.role === 'takes' && row.line === 24 && row.lane === 2)!;
        const typed = draw(unit, { [lane.supply_key!]: '500' });
        const row = typed.container.querySelector<HTMLElement>(`[data-cut-lane="${lane.supply_key}"]`)!;
        expect(within(row).queryByText('please check')).toBeNull();
        expect(within(row).getByRole<HTMLInputElement>('textbox', { name: `Supply of Belt ${lane.place}, lane 2` }).value).toBe('500');
        await typed.user.clear(within(row).getByRole('textbox', { name: `Supply of Belt ${lane.place}, lane 2` }));
        await typed.user.tab();
        expect(typed.onAnswer).toHaveBeenLastCalledWith(lane.supply_key, '');
    });

    it('writes a supply typed equal to the capacity, so the check mark can go, and writes nothing for a pass through the field', async () => {
        const unit = madeBuild({ selection: [100] });
        const lane = unit.selection!.lanes.find(row => row.role === 'takes' && row.line === 24 && row.lane === 2)!;
        const { container, user, onAnswer } = draw(unit);
        const field = within(container.querySelector<HTMLElement>(`[data-cut-lane="${lane.supply_key}"]`)!).getByRole<HTMLInputElement>('textbox', { name: `Supply of Belt ${lane.place}, lane 2` });
        await user.click(field);
        await user.tab();
        expect(onAnswer).not.toHaveBeenCalled();
        await user.click(field);
        await user.clear(field);
        await user.type(field, String(lane.capacity));
        await user.tab();
        expect(onAnswer).toHaveBeenLastCalledWith(lane.supply_key, String(lane.capacity));
    });

    it('shows a settled empty lane as empty, and says only of a lane whose item is not settled that it is asked below', () => {
        const unit = madeBuild({ selection: [100] });
        const { line, place, role, capacity, target } = unit.selection!.lanes.find(row => row.role === 'takes')!;
        const taken = { line, place, role, capacity, target };
        const lanes = [{ ...taken, lane: 1 as const, item: '', empty: true as const }, { ...taken, lane: 2 as const, item: '' }];
        const { container } = draw({ ...unit, selection: { ...unit.selection!, lanes } });
        const settled = container.querySelector<HTMLElement>(`[data-cut-lane="drops:${taken.line}:1"]`)!;
        expect(settled.textContent).toContain(`Takes from Belt ${taken.place}, lane 1`);
        expect(within(settled).getByText('empty')).toBeDefined();
        expect(settled.textContent).not.toContain('asked below');
        const open = container.querySelector<HTMLElement>(`[data-cut-lane="drops:${taken.line}:2"]`)!;
        expect(open.textContent).toContain('its item is asked below');
        expect(within(open).queryByText('empty')).toBeNull();
    });

    it('says a dropped lane is the setpoint of the part when it carries the target, and shows no row for an internal lane', () => {
        const part = draw(settledMadeBuild({ selection: [63, 68, 73, 78], setpoint: { item: 'advanced-circuit' } }));
        const drops = part.container.querySelector<HTMLElement>('[data-cut-lane^="drops:"]')!;
        expect(drops.textContent).toContain('Drops on Belt 2, lane 2');
        expect(drops.textContent).toContain('the setpoint of this section');
        // units 73 and 78 with unit 100: belt 2 lane 2 keeps droppers and a taker, so it is internal and has no row
        const across = draw(settledMadeBuild({ selection: [73, 78, 100] }));
        expect(across.container.textContent).not.toContain('Belt 2, lane 2');
    });
});

describe('a unit with a machine that is not clocked', () => {
    // machine 1 has a recipe, and an inserter takes from it into machine 3, which has none: one unit; machine 4 is the second part
    const pasted = workerAnswerOfEntities([
        { entity_number: 1, name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 }, recipe: 'iron-gear-wheel' },
        { entity_number: 2, name: 'inserter', position: { x: 1.5, y: 3.5 }, direction: 0 },
        { entity_number: 3, name: 'assembling-machine-2', position: { x: 1.5, y: 5.5 } },
        { entity_number: 4, name: 'assembling-machine-2', position: { x: 6.5, y: 1.5 }, recipe: 'copper-cable' },
    ]);

    it('counts only the machines of the lists, in the box line and for the whole paste', () => {
        const { container } = show(<PartPicker pasted={pasted} answers={{}} onAnswer={vi.fn()} onSelect={vi.fn()} counted={[1]} />, { names: NAMES });
        expect(container.querySelector('[data-box-count]')?.textContent).toBe('The selection takes 1 of 2 machines (1 unit)');
        expect(radios(container)[0].closest('label')?.textContent).toBe('The whole paste (2 machines)');
        expect(within(container).getByRole('status').textContent).toBe('The whole paste: 2 machines');
    });
});
