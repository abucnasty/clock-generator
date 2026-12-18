// @vitest-environment happy-dom
import { itemRef as fixtureItem } from 'clock-generator/light';
import { cleanup, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { madeBuild, settledMadeBuild, workerAnswerOfEntities } from '../test/madeBuild';
import { show } from '../test/fixtures';
import type { PastedBlueprint } from '../worker/types';
import { CutLanes, PartPicker, ProductPicker } from './PartPicker';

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
        await user.click(controls.getByRole('checkbox', { name: 'Group 1: Machine 1' }));
        expect(onSelect).toHaveBeenLastCalledWith([1]);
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

    it('checks no radio for a set of units that is not exactly a part, and offers Clear selection', async () => {
        const { container, user, onSelect } = draw(madeBuild({ selection: [73, 78, 100] }));
        expect(checkedNames(container)).toEqual([]);
        const status = within(container).getByRole('status');
        expect(status.textContent).toContain('Custom selection: 3 of 7 groups, 3 of 7 machines, from section 1 and section 2');
        expect(status.getAttribute('aria-live')).toBe('polite');
        await user.click(within(container).getByRole('button', { name: 'Clear selection' }));
        expect(onSelect).toHaveBeenLastCalledWith([]);
    });

    it('lists the groups of each section in order and toggles one into a new selection', async () => {
        const { container, user, onSelect } = draw(madeBuild({ selection: [73, 78, 100] }));
        const boxes = within(container).getAllByRole<HTMLInputElement>('checkbox');
        expect(boxes.map(box => box.closest('label')?.textContent)).toEqual(['Group 1: Machine 1', 'Group 2: Machine 2', 'Group 3: Machine 3', 'Group 4: Machine 4',
            'Group 1: Machine 5', 'Group 2: Machine 6', 'Group 3: Machine 7']);
        expect(boxes.map(box => box.checked)).toEqual([false, false, true, true, true, false, false]);
        expect(boxes[2].closest('[data-unit-key]')?.getAttribute('data-unit-key')).toBe('73');
        await user.click(boxes[0]);
        expect(onSelect).toHaveBeenLastCalledWith([63, 73, 78, 100]);
        await user.click(boxes[3]);
        expect(onSelect).toHaveBeenLastCalledWith([73, 100]);
    });

    it('explains groups and compacts the machine numbers without hiding gaps', async () => {
        const pasted = workerAnswerOfEntities([
            { entity_number: 10, name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 }, recipe: 'iron-gear-wheel' },
            { entity_number: 20, name: 'assembling-machine-2', position: { x: 6.5, y: 1.5 }, recipe: 'iron-gear-wheel' },
            { entity_number: 30, name: 'assembling-machine-2', position: { x: 11.5, y: 1.5 }, recipe: 'copper-cable' },
            { entity_number: 40, name: 'assembling-machine-2', position: { x: 16.5, y: 1.5 }, recipe: 'iron-gear-wheel' },
        ]);
        const group = { ...pasted.units[0], machines: [40, 10, 20] };
        const { container, user, onSelect } = draw({
            ...pasted,
            parts: [{ key: 10, units: [10] }, { key: 30, units: [30] }],
            units: [group, pasted.units[2]],
        });
        const picker = within(container);
        expect(picker.getByText('Groups in section 1')).toBeDefined();
        expect(picker.getByText('Inserters join machines in a group. A belt does not join groups.')).toBeDefined();
        await user.click(picker.getByRole('checkbox', { name: 'Group 1: Machines 1–2, 4' }));
        expect(onSelect).toHaveBeenLastCalledWith([10]);
    });

    it('shows the number of identical copies and selects them by their original keys', async () => {
        const pasted = workerAnswerOfEntities([
            { entity_number: 10, name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 }, recipe: 'iron-gear-wheel' },
            { entity_number: 20, name: 'assembling-machine-2', position: { x: 6.5, y: 1.5 }, recipe: 'iron-gear-wheel' },
            { entity_number: 30, name: 'assembling-machine-2', position: { x: 11.5, y: 1.5 }, recipe: 'copper-cable' },
        ]);
        const { container, user, onSelect } = draw(pasted);
        const picker = within(container);
        expect(picker.getByRole('radio', { name: /Section 1: 2 copies, 2 machines/ })).toBeDefined();
        expect(picker.getByText('Copies in section 1')).toBeDefined();
        await user.click(picker.getByRole('checkbox', { name: 'Copy 2 of 2' }));
        expect(onSelect).toHaveBeenLastCalledWith([20]);
    });

    it('labels a group with no machine number without using blueprint entity numbers', () => {
        const pasted = workerAnswerOfEntities([
            { entity_number: 10, name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 }, recipe: 'iron-gear-wheel' },
            { entity_number: 20, name: 'assembling-machine-2', position: { x: 6.5, y: 1.5 } },
            { entity_number: 30, name: 'assembling-machine-2', position: { x: 11.5, y: 1.5 }, recipe: 'copper-cable' },
        ]);
        const { container } = draw({
            ...pasted,
            parts: [{ key: 10, units: [10, 20] }, { key: 30, units: [30] }],
            units: [...pasted.units, { key: 20, part: 10, machines: [20], drills: [], chests: [], inserters: [] }],
        });
        expect(within(container).getByRole('checkbox', { name: 'Group 2: No clocked machines' })).toBeDefined();
    });

    it('shows the lanes where the selection is cut: a taken lane with a supply field that defaults to its capacity, until a value is typed', async () => {
        const unit = madeBuild({ selection: [100] });
        const lane = unit.selection!.lanes.find(row => row.role === 'takes' && row.line === 24 && row.lane === 2)!;
        expect(lane.capacity).toBe(120);
        const { container, user, onAnswer } = draw(unit);
        const row = container.querySelector<HTMLElement>(`[data-cut-lane="${lane.supply_key}"]`)!;
        expect(row.textContent).toContain(`Takes from Belt ${lane.place}, lane 2`);
        expect(within(row).getByText('Advanced circuit')).toBeDefined();
        const field = within(row).getByRole<HTMLInputElement>('spinbutton', { name: `Supply of Belt ${lane.place}, lane 2` });
        expect(field.value).toBe('120');
        expect(within(row).getByText('please check')).toBeDefined();
        await user.clear(field);
        await user.type(field, '16/7');
        await user.tab();
        expect(onAnswer).toHaveBeenCalledExactlyOnceWith(lane.supply_key, String(16 / 7));
    });


    it('shows the terminal output lanes and their capacity in the selected part', () => {
        const pasted = madeBuild({ selection: [100] });
        const { selection } = pasted;
        const drop = { line: 31, place: 7, lane: 1 as const, item: fixtureItem('chemical-science-pack'), role: 'drops' as const, capacity: 120, target: true };
        const lane = { ...drop, terminal_lanes: [{ place: 7, lane: 1, capacity: 120 }, { place: 7, lane: 2, capacity: 120 }] };
        const { container } = draw({ ...pasted, selection: { ...selection!, lanes: [lane] } });
        expect(container.textContent).toContain('Belt 7, lane 1 carries 120 a second');
        expect(container.textContent).toContain('Belt 7, lane 2 carries 120 a second');
    });

    it('marks a typed supply as checked, removes it when emptied, and takes a value above the capacity', async () => {
        const unit = madeBuild({ selection: [100] });
        const lane = unit.selection!.lanes.find(row => row.role === 'takes' && row.line === 24 && row.lane === 2)!;
        const typed = draw(unit, { [lane.supply_key!]: '500' });
        const row = typed.container.querySelector<HTMLElement>(`[data-cut-lane="${lane.supply_key}"]`)!;
        expect(within(row).queryByText('please check')).toBeNull();
        expect(within(row).getByRole<HTMLInputElement>('spinbutton', { name: `Supply of Belt ${lane.place}, lane 2` }).value).toBe('500');
        await typed.user.clear(within(row).getByRole('spinbutton', { name: `Supply of Belt ${lane.place}, lane 2` }));
        await typed.user.tab();
        expect(typed.onAnswer).toHaveBeenLastCalledWith(lane.supply_key, '');
    });

    it('writes a supply typed equal to the capacity, so the check mark can go, and writes nothing for a pass through the field', async () => {
        const unit = madeBuild({ selection: [100] });
        const lane = unit.selection!.lanes.find(row => row.role === 'takes' && row.line === 24 && row.lane === 2)!;
        const { container, user, onAnswer } = draw(unit);
        const field = within(container.querySelector<HTMLElement>(`[data-cut-lane="${lane.supply_key}"]`)!).getByRole<HTMLInputElement>('spinbutton', { name: `Supply of Belt ${lane.place}, lane 2` });
        await user.click(field);
        await user.tab();
        expect(onAnswer).not.toHaveBeenCalled();
        await user.click(field);
        await user.clear(field);
        await user.type(field, String(lane.capacity));
        await user.tab();
        expect(onAnswer).toHaveBeenLastCalledWith(lane.supply_key, String(lane.capacity));
    });

    it('says a dropped lane is the setpoint of the part when it carries the target, and shows no row for an internal lane', () => {
        const part = draw(settledMadeBuild({ selection: [63, 68, 73, 78], setpoint: { item: { name: "advanced-circuit", quality: "normal" } } }));
        const drops = part.container.querySelector<HTMLElement>('[data-cut-lane^="drops:"]')!;
        expect(drops.textContent).toContain('Drops on Belt 2, lane 2');
        expect(drops.textContent).toContain('the setpoint of this section');
        // units 73 and 78 with unit 100: belt 2 lane 2 keeps droppers and a taker, so it is internal and has no row
        const across = draw(settledMadeBuild({ selection: [73, 78, 100] }));
        expect(across.container.textContent).not.toContain('Belt 2, lane 2');
    });
});

describe('the cut lanes in section and product pickers', () => {
    const unit = madeBuild({ selection: [100] });
    const lane = { line: 24, place: 1, lane: 2 as const, role: 'takes' as const, item: null, capacity: 120, target: false };
    const itemQuestion = (line: number, lane: 1 | 2): PastedBlueprint['questions'][number] => ({
        key: `lane-item:${line}:${lane}`, kind: 'lane-item', subject: { label: 'Belt 1', entity_number: line, lane }, candidates: ['iron-plate'],
    });
    const drill: PastedBlueprint['questions'][number] = {
        key: 'drill-ore:31', kind: 'drill-ore', subject: { label: 'Drill 1', entity_number: 31 }, candidates: ['iron-ore'],
    };

    it('shows the same qualified product with pips in the choices and selected line', () => {
        const item = fixtureItem('advanced-circuit', 'uncommon');
        const pasted = { ...unit, products: [{ item, units: [100] }], selection: { ...unit.selection!, product: item } };
        show(<ProductPicker pasted={pasted} requested={item} answers={{}} onAnswer={vi.fn()} onSelect={vi.fn()} />, { names: NAMES });
        const choice = screen.getByRole('radio', { name: 'Uncommon advanced circuit' }).closest('label')!;
        for (const row of [choice, screen.getByRole('status')]) {
            expect.soft(row.querySelector('img[src$="/badge-uncommon.png"]')).not.toBeNull();
            expect.soft(within(row).queryByText('Advanced circuit')?.getAttribute('aria-hidden')).toBe('true');
            expect.soft(within(row).queryByTitle('Uncommon advanced circuit (advanced-circuit)')).not.toBeNull();
        }
    });

    it('distinguishes unanswered, empty and filled cut lanes in both pickers', () => {
        const cases = [
            { name: 'a question for the other lane', fields: {}, questions: [itemQuestion(24, 1)], label: 'item unknown' },
            { name: 'a question for another belt', fields: {}, questions: [itemQuestion(25, 2)], label: 'item unknown' },
            { name: 'an item question for this lane', fields: {}, questions: [itemQuestion(24, 2)], label: 'Item needed' },
            { name: 'a drill question for this lane', fields: { awaits_drill_ore: true as const }, questions: [drill], label: 'Waiting for drill' },
            { name: 'a settled empty lane', fields: { empty: true as const }, questions: [], label: 'empty' },
            { name: 'a lane after its item was answered', fields: { item: fixtureItem('electronic-circuit') }, questions: [], label: 'Electronic circuit' },
        ];
        for (const { fields, questions, label } of cases) {
            const product = fixtureItem('advanced-circuit');
            const pasted = { ...unit, questions, selection: { ...unit.selection!, product, lanes: [{ ...lane, ...fields }] } };
            const section = draw(pasted);
            const by_product = show(<ProductPicker pasted={pasted} requested={product} answers={{}} onAnswer={vi.fn()} onSelect={vi.fn()} />, { names: NAMES });
            for (const { container } of [section, by_product]) {
                const row = within(container.querySelector<HTMLElement>('[data-cut-lane="drops:24:2"]')!);
                expect(row.getByText('Takes from Belt 1, lane 2')).toBeDefined();
                expect.soft(row.queryByText(label)).not.toBeNull();
                expect(row.queryByRole('spinbutton', { name: 'Supply of Belt 1, lane 2' })).toBeNull();
            }
            cleanup();
        }
    });
});

describe('the open question of a cut lane', () => {
    const lane = { line: 24, place: 1, lane: 2 as const, role: 'takes' as const, item: null, capacity: 120, target: false };
    const asked: PastedBlueprint['questions'] = [{ key: 'lane-item:24:2', kind: 'lane-item', subject: { label: 'Belt 1', entity_number: 24, lane: 2 }, candidates: [] }];
    const none: PastedBlueprint['questions'] = [];

    it.each([
        ['an item question', {}, asked, 'Item needed', 'item'],
        ['a drill question', { awaits_drill_ore: true as const }, none, 'Waiting for drill', 'drill'],
    ] as const)('links %s to its question where the dialog can open it', async (_name, fields, questions, label, kind) => {
        const onOpenLane = vi.fn();
        const { user } = show(<CutLanes lanes={[{ ...lane, ...fields }]} questions={questions} answers={{}} onAnswer={vi.fn()} onOpenLane={onOpenLane} />, { names: NAMES });
        await user.click(screen.getByRole('button', { name: label }));
        expect(onOpenLane).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ line: 24, lane: 2 }), kind);
    });

    it('names an open question in words where nothing can open it', () => {
        show(<CutLanes lanes={[lane]} questions={asked} answers={{}} onAnswer={vi.fn()} />, { names: NAMES });
        expect(screen.queryByRole('button', { name: 'Item needed' })).toBeNull();
        expect(screen.getByText('Item needed')).toBeDefined();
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
        expect(container.querySelector('[data-box-count]')?.textContent).toBe('The selection takes 1 of 2 machines (1 group)');
        expect(within(container).getByRole('checkbox', { name: 'Group 1: Machine 1' })).toBeDefined();
        expect(radios(container)[0].closest('label')?.textContent).toBe('The whole paste (2 machines)');
        expect(within(container).getByRole('status').textContent).toBe('The whole paste: 2 machines');
    });
});

describe('the composable regions of the part picker', () => {
    it('shows only the regions asked for, and all of them by default', () => {
        const pasted = madeBuild({ selection: [100] });
        const sections = draw(pasted);
        expect(within(sections.container).getByRole('radiogroup', { name: 'Section to clock' })).toBeDefined();
        expect(within(sections.container).getByRole('group', { name: 'Where the selection is cut' })).toBeDefined();
        expect(sections.container.querySelectorAll('details')).toHaveLength(2);
        cleanup();
        const only_cut = show(<PartPicker pasted={pasted} answers={{}} onAnswer={vi.fn()} onSelect={vi.fn()} regions={['cut']} />, { names: NAMES });
        expect(within(only_cut.container).queryByRole('radiogroup')).toBeNull();
        expect(only_cut.container.querySelectorAll('details')).toHaveLength(0);
        expect(within(only_cut.container).getByRole('group', { name: 'Where the selection is cut' })).toBeDefined();
        cleanup();
        const groups = show(<PartPicker pasted={pasted} answers={{}} onAnswer={vi.fn()} onSelect={vi.fn()} regions={['groups']} />, { names: NAMES });
        expect(within(groups.container).queryByRole('radiogroup')).toBeNull();
        expect(groups.container.querySelectorAll('details')).toHaveLength(2);
        expect(within(groups.container).queryByRole('group', { name: 'Where the selection is cut' })).toBeNull();
    });

    it('exports the cut lanes on their own, and deletes a cleared supply through its own handler', async () => {
        const unit = madeBuild({ selection: [100] });
        const lane = unit.selection!.lanes.find(row => row.role === 'takes' && row.line === 24 && row.lane === 2)!;
        const onAnswer = vi.fn(), onClearAnswer = vi.fn();
        const { container, user } = show(<CutLanes lanes={unit.selection!.lanes} questions={unit.questions} answers={{ [lane.supply_key!]: '40' }}
            onAnswer={onAnswer} onClearAnswer={onClearAnswer} />, { names: NAMES });
        const field = within(container).getByRole('spinbutton', { name: `Supply of Belt ${lane.place}, lane 2` });
        await user.clear(field);
        await user.tab();
        expect(onClearAnswer).toHaveBeenCalledExactlyOnceWith(lane.supply_key);
        expect(onAnswer).not.toHaveBeenCalled();
    });

    it('says on the last checked unit that unchecking it restores the whole paste', () => {
        const { container } = draw(madeBuild({ selection: [100] }));
        const last = within(container).getByRole('checkbox', { checked: true });
        const note = (last.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent).join(' ');
        expect(note).toContain('Unchecking it selects the whole paste again.');
        expect(within(container).getByText('Unchecking it selects the whole paste again.')).toBeDefined();
        cleanup();
        const two = draw(madeBuild({ selection: [100, 105] }));
        expect(within(two.container).queryByText('Unchecking it selects the whole paste again.')).toBeNull();
    });
});

describe('the composable regions of the product picker', () => {
    it('shows the product choices without the cut lanes where only products are asked for', () => {
        const pasted = madeBuild({ selection: [100] });
        const { container } = show(<ProductPicker pasted={pasted} answers={{}} onAnswer={vi.fn()} requested={null} onSelect={vi.fn()} regions={['products']} />, { names: NAMES });
        expect(within(container).getByRole('radiogroup', { name: 'Section to clock' })).toBeDefined();
        expect(within(container).queryByRole('group', { name: 'Where the selection is cut' })).toBeNull();
    });
});
