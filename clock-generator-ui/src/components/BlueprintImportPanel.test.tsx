// @vitest-environment happy-dom
import { fireEvent, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import { importBlueprint, type FactorioData, type ImportQuestion } from 'clock-generator/browser';
import { Option } from 'clock-generator/light';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import researchJson from '../../../clock-generator/src/import/fixtures/parts/all-research.json?raw';
import { show } from '../test/fixtures';
import type { PastedBlueprint } from '../worker/types';
import { BlueprintImportPanel, BlueprintMachineValues, BlueprintNotes } from './BlueprintImportPanel';
import { madeBuild, settledMadeBuild, workerAnswerOfEntities } from '../test/madeBuild';
import { pictureKeyOf } from '../utils/selectionIds';
import { pictureOf } from '../utils/questionLayoutFeed';

const ITEMS = ['iron-plate', 'copper-plate', 'inserter', 'transport-belt'];
const PROFILES = [{ id: 'none', name: 'No research', isTemplate: true }];

/** The belt line of a lane question: its pieces run south at x, with an inserter at its west side that takes into a machine */
const lineAt = (first: number, place: number, x: number, belt: number | null = null) =>
    ({ first, place, belt, lane_lines: [1, 2], pieces: [{ entity_number: first, x: x + 0.5, y: 0.5, direction: 8, shape: 'straight' }] });
const beltRow = (id: number, lanes: string[]) => ({ id, type: 'transport-belt', lanes: lanes.map(ingredient => ({ ingredient, stack_size: 1 })) });
const takerAt = (id: number, belt: number, x: number) =>
    ({ id, source: { type: 'belt', id: belt }, sink: { type: 'machine', id }, prototype: 'inserter', position: { x: x + 1.5, y: 0.5 }, direction: 12 });
const laneQuestion = (first: number, place: number, lane: 1 | 2): ImportQuestion =>
    ({ key: `lane-item:${first}:${lane}`, kind: 'lane-item', subject: { label: `Belt ${place}`, entity_number: first, lane }, candidates: ['inserter', 'transport-belt'] });
const sharingQuestion = (first: number, place: number): ImportQuestion =>
    ({ key: `lane-sharing:${first}`, kind: 'lane-sharing', subject: { label: `Belt ${place}`, entity_number: first }, candidates: ['shared', 'per_copy'] });
const exportQuestion = (first: number, place: number, lane: 1 | 2): ImportQuestion =>
    ({ key: `lane-export:${first}:${lane}`, kind: 'lane-export', subject: { label: `Belt ${place}`, entity_number: first, lane, item: 'iron-plate' }, candidates: [] });
const drillQuestion = (): ImportQuestion =>
    ({ key: 'drill-ore:300', kind: 'drill-ore', subject: { label: 'Drill 2', entity_number: 300 }, candidates: ['iron-ore', 'copper-ore'] });

interface Hand { places?: [number, number]; questions?: ImportQuestion[]; written?: boolean; drill?: boolean }

/**
 * A pasted blueprint made by hand: two belt lines at the given places, each with a taker into a machine, and the questions
 * given. With `written`, the first line is a belt of the lists (its lanes are filled), as after one answer.
 */
function pastedOf({ places = [1, 2], questions = [], written = false, drill = false }: Hand = {}): PastedBlueprint {
    const [one, two] = places;
    const held = [beltRow(one, ['', '']), beltRow(two, ['', ''])];
    return {
        machines: [{ id: 1, recipe: 'logistic-science-pack', prototype: 'assembling-machine-3', productivity: 0, crafting_speed: 1, position: { x: 3.5, y: 0.5 } },
            { id: 2, recipe: 'logistic-science-pack', prototype: 'assembling-machine-3', productivity: 0, crafting_speed: 1, position: { x: 13.5, y: 0.5 } }],
        drills: [], inserters: written ? [takerAt(1, 1, 0)] : [], belts: written ? [beltRow(1, ['inserter', 'transport-belt'])] : [], chests: [],
        guidance: { _tag: 'None' }, suggested_target: { _tag: 'None' },
        questions, notes: [], read: [{ name: 'belt', count: 2 }], ignored: [], copy_offset: null,
        research: { profile: 'No research', template: 'no-research', bonuses: { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0, recipes: {} } },
        entities: [{ entity_number: 14, name: 'transport-belt' }, { entity_number: 38, name: 'transport-belt' }, { entity_number: 300, name: 'electric-mining-drill' }],
        speeds: [], units: [], parts: [], selection: null, whole: null,
        layout: {
            drop_lanes: [], drop_positions: [], output_lines: [],
            lines: [lineAt(14, one, 0, written ? 1 : null), lineAt(38, two, 10)],
            drills: drill ? [{ entity_number: 300, place: 2, drill: null }] : [],
            inserter_lines: [{ entity_number: 500, id: written ? 1 : 1, held_back: !written, source_line: 14, sink_line: null }, { entity_number: 501, id: 2, held_back: true, source_line: 38, sink_line: null }],
            held_back: {
                belts: written ? [held[1]] : held,
                inserters: [...(written ? [] : [takerAt(1, one, 0)]), takerAt(2, two, 10)],
                drills: drill ? [{ id: 2, type: 'electric-mining-drill', mined_item_name: '', speed_bonus: 0, productivity: 0, target: { type: 'machine', id: 1 }, position: { x: 20, y: 0 }, direction: 0 }] : [],
            },
            not_clocked: [],
        },
    } as unknown as PastedBlueprint;
}

const LANES = (places: [number, number] = [1, 2]) => [laneQuestion(14, places[0], 1), laneQuestion(14, places[0], 2), laneQuestion(38, places[1], 1), laneQuestion(38, places[1], 2)];

it('shows the proof numbered unit and named config belt on its layout line place without a question', () => {
    const pasted = pastedOf({ places: [7, 9], written: true });
    pasted.machines[0].id = 25;
    const { container } = show(<BlueprintImportPanel pasted={pasted} profiles={PROFILES} profileId="none" onProfileChange={() => {}}
        answers={{}} onAnswer={() => {}} itemNames={ITEMS} showLayout unitOutline={{
            of: new Map([['machine:25', 3]]), twins: new Map(), count: 1,
            frames: [{ unit: 3, kept: null, label: 'Unit 3: a different near lane' }], namedBelts: new Set([1]),
            beltLabel: 'Belt 1: filled from chests, no unit takes from it',
        }} />);
    expect(within(container).getByRole('group', { name: 'The layout of the build' })).toBeDefined();
    expect(container.querySelector('[data-unit-frame="3"]')).not.toBeNull();
    expect(container.querySelector('[data-layout-legend]')!.textContent).toContain('Unit 3: a different near lane: machines 25');
    expect(container.querySelectorAll('[data-named-belt="7"]')).toHaveLength(1);
    expect(container.querySelector('[data-named-belt="1"]')).toBeNull();
});

function draw(pasted: PastedBlueprint, props: { answers?: Record<string, string>; onAnswer?: (key: string, value: string) => void } = {}) {
    const onAnswer = props.onAnswer ?? vi.fn();
    const shown = show(<BlueprintImportPanel pasted={pasted} profiles={PROFILES} profileId="none" onProfileChange={() => {}} answers={props.answers ?? {}} onAnswer={onAnswer} itemNames={ITEMS} />);
    const again = (next: PastedBlueprint, answers: Record<string, string> = props.answers ?? {}) =>
        shown.rerender(<BlueprintImportPanel pasted={next} profiles={PROFILES} profileId="none" onProfileChange={() => {}} answers={answers} onAnswer={onAnswer} itemNames={ITEMS} />);
    return { ...shown, onAnswer, again };
}
const row = (container: HTMLElement, key: string) => container.querySelector<HTMLElement>(`[data-question="${key}"]`);
const view = (container: HTMLElement) => container.querySelector('svg[aria-label="The layout of the build"]');

describe('the layout view of the import dialog', () => {
    it('draws each belt that the questions name with the number of its label: the tile label, its accessible name and its legend row', () => {
        const { container } = draw(pastedOf({ questions: LANES() }));
        expect(view(container)).not.toBeNull();
        expect([...container.querySelectorAll('[data-belt-label]')].map(label => label.textContent).sort()).toEqual(['b1', 'b2']);
        expect(within(container).getAllByRole('button', { name: /^Belt \d+$/ }).map(tile => tile.getAttribute('aria-label')).sort()).toEqual(['Belt 1', 'Belt 2']);
        const legend = container.querySelector('[data-layout-legend]')!;
        expect(legend.textContent).toContain('Belt 1');
        expect(legend.textContent).toContain('Belt 2');
        // the rows say the same numbers
        expect(row(container, 'lane-item:14:1')!.textContent).toContain('Belt 1, lane 1');
        expect(row(container, 'lane-item:38:2')!.textContent).toContain('Belt 2, lane 2');
    });

    it('draws a build whose place numbers skip, 3 and 5, with 3 and 5', () => {
        const { container } = draw(pastedOf({ places: [3, 5], questions: LANES([3, 5]) }));
        expect([...container.querySelectorAll('[data-belt-label]')].map(label => label.textContent).sort()).toEqual(['b3', 'b5']);
        expect(within(container).getAllByRole('button', { name: /^Belt \d+$/ }).map(tile => tile.getAttribute('aria-label')).sort()).toEqual(['Belt 3', 'Belt 5']);
        expect(container.querySelector('[data-layout-legend]')!.textContent).toMatch(/Belt 3.*Belt 5/);
    });

    it.each([
        ['an item button', (r: HTMLElement) => within(r).getByRole('button', { name: 'inserter' })],
        ['the select', (r: HTMLElement) => within(r).getByRole('combobox')],
    ])('focusing %s of a lane row selects its belt and marks its lane, and only that lane\'s row', (_, control) => {
        const { container } = draw(pastedOf({ questions: LANES() }));
        const target = row(container, 'lane-item:38:2')!;
        fireEvent.focus(control(target));
        expect(container.textContent).toContain('Selected: Belt 2.');
        const marked = [...container.querySelectorAll('[data-question][data-marked]')].map(it => it.getAttribute('data-question'));
        expect(marked).toEqual(['lane-item:38:2']);
        expect(container.querySelector('[data-lane-editor="2"]')?.getAttribute('data-marked')).toBe('');
        expect(container.querySelector('[data-lane-editor="1"]')?.getAttribute('data-marked')).toBeNull();
    });

    it('marks the whole belt for a sharing row, and a pointer on a row selects as focus does', () => {
        const { container } = draw(pastedOf({ questions: [...LANES(), sharingQuestion(38, 2)] }));
        fireEvent.focus(within(row(container, 'lane-sharing:38')!).getAllByRole('radio')[0]);
        expect(container.textContent).toContain('Selected: Belt 2.');
        expect([...container.querySelectorAll('[data-question][data-marked]')].map(it => it.getAttribute('data-question')).sort())
            .toEqual(['lane-item:38:1', 'lane-item:38:2', 'lane-sharing:38']);
        fireEvent.pointerEnter(row(container, 'lane-item:14:1')!);
        expect(container.textContent).toContain('Selected: Belt 1.');
        expect([...container.querySelectorAll('[data-question][data-marked]')].map(it => it.getAttribute('data-question'))).toEqual(['lane-item:14:1']);
    });

    it('marks the rows of a belt that is selected on the layout', async () => {
        const { container, user } = draw(pastedOf({ questions: LANES() }));
        await user.click(within(container).getByRole('button', { name: 'Belt 2' }));
        expect([...container.querySelectorAll('[data-question][data-marked]')].map(it => it.getAttribute('data-question')).sort()).toEqual(['lane-item:38:1', 'lane-item:38:2']);
    });

    it('calls onAnswer with the row\'s key for an answer made on the layout, and the answer shows in its row', async () => {
        const onAnswer = vi.fn();
        const { container, user, again } = draw(pastedOf({ questions: LANES() }), { onAnswer });
        fireEvent.focus(within(row(container, 'lane-item:14:1')!).getByRole('button', { name: 'transport-belt' }));
        await user.click(within(container).getByRole('button', { name: 'inserter for lane 1' }));
        expect(onAnswer).toHaveBeenCalledWith('lane-item:14:1', 'inserter');
        // the dialog gives the answer back
        again(pastedOf({ questions: LANES().slice(1) }), { 'lane-item:14:1': 'inserter' });
        expect(within(row(container, 'lane-item:14:1')!).getByRole('button', { name: 'inserter' }).getAttribute('aria-pressed')).toBe('true');
    });

    it('keeps an answered lane row, marked answered with its answer, after the import is asked again and has dropped its question', () => {
        const { container, again } = draw(pastedOf({ questions: LANES() }));
        again(pastedOf({ questions: LANES().slice(1) }), { 'lane-item:14:1': 'inserter' });
        const answered = row(container, 'lane-item:14:1')!;
        expect(answered).not.toBeNull();
        expect(answered.getAttribute('data-answered')).toBe('');
        expect(answered.textContent).toContain('Answered');
        expect(row(container, 'lane-item:14:2')!.getAttribute('data-answered')).toBeNull();
    });

    it('shows a lane that the import filled with its item and no control, and gives it no row', () => {
        const { container, again } = draw(pastedOf({ questions: [laneQuestion(14, 1, 1), laneQuestion(14, 1, 2)] }));
        // lane 1 is answered and lane 2 is filled: the first line is a belt of the lists now
        again(pastedOf({ written: true, questions: [] }), { 'lane-item:14:1': 'inserter' });
        expect(row(container, 'lane-item:14:1')).not.toBeNull();
        expect(row(container, 'lane-item:14:2')).toBeNull();
        fireEvent.click(within(container).getByRole('button', { name: 'Belt 1' }));
        const filled = container.querySelector('[data-lane-editor="2"]')!;
        expect(filled.textContent).toContain('transport-belt');
        expect(within(filled as HTMLElement).queryByRole('button')).toBeNull();
        expect(within(filled as HTMLElement).queryByRole('combobox')).toBeNull();
    });

    it('keeps the view after the last question is answered, while the panel is shown', () => {
        const { container, again } = draw(pastedOf({ questions: LANES() }));
        again(pastedOf({ written: true, questions: [] }), { 'lane-item:14:1': 'inserter', 'lane-item:38:1': 'inserter', 'lane-item:38:2': 'transport-belt' });
        expect(view(container)).not.toBeNull();
        expect(container.querySelector('[role="group"][aria-label="Questions"]')).not.toBeNull();
    });

    it('does not remount the view for an answer: a lane picked on the layout keeps the view\'s own svg', async () => {
        const { container, user, again } = draw(pastedOf({ questions: LANES() }));
        const before = view(container);
        fireEvent.focus(within(row(container, 'lane-item:14:1')!).getByRole('button', { name: 'transport-belt' }));
        await user.click(within(container).getByRole('button', { name: 'inserter for lane 1' }));
        again(pastedOf({ questions: LANES().slice(1) }), { 'lane-item:14:1': 'inserter' });
        expect(view(container)).toBe(before);
    });

    it('shows the view for a build whose only question is a drill question, and marks that drill', () => {
        const { container, again } = draw(pastedOf({ drill: true, questions: [drillQuestion()] }));
        expect(view(container)).not.toBeNull();
        fireEvent.focus(within(row(container, 'drill-ore:300')!).getByRole('combobox'));
        expect(container.textContent).toContain('Selected: Drill 2.');
        expect(row(container, 'drill-ore:300')!.getAttribute('data-marked')).toBe('');
        // the answer takes the question away, as before, and the view stays
        again(pastedOf({ drill: true, questions: [] }), { 'drill-ore:300': 'iron-ore' });
        expect(row(container, 'drill-ore:300')).toBeNull();
        expect(view(container)).not.toBeNull();
    });

    it('shows a sharing row until it is answered, as before', () => {
        const { container, again } = draw(pastedOf({ questions: [sharingQuestion(14, 1)] }));
        expect(row(container, 'lane-sharing:14')).not.toBeNull();
        again(pastedOf({ questions: [] }), { 'lane-sharing:14': 'shared' });
        expect(row(container, 'lane-sharing:14')).toBeNull();
    });

    it('shows no layout view for a build that asks no question', () => {
        const { container } = draw(pastedOf({ questions: [] }));
        expect(view(container)).toBeNull();
        expect(container.querySelector('[data-layout-legend]')).toBeNull();
        expect(container.querySelector('[role="group"][aria-label="Questions"]')).toBeNull();
    });
});

describe('the rate of a lane', () => {
    const RATE = /a second leave Belt 1, lane 1\?$/;
    const field = (container: HTMLElement, key: string) => within(row(container, key)!).getByRole('textbox', { name: RATE }) as HTMLInputElement;

    it('asks how many items a second leave the lane, in a number field, and sends the typed value as the answer when it is left', async () => {
        const onAnswer = vi.fn();
        const { container, user } = draw(pastedOf({ questions: [exportQuestion(14, 1, 1)] }), { onAnswer });
        const input = field(container, 'lane-export:14:1');
        expect(row(container, 'lane-export:14:1')!.textContent).toContain('How many');
        await user.type(input, '40');
        await user.tab();
        expect(onAnswer).toHaveBeenLastCalledWith('lane-export:14:1', '40');
    });

    it('selects its belt and marks its lane on focus, and no other lane\'s row', () => {
        const { container } = draw(pastedOf({ questions: [...LANES(), exportQuestion(14, 1, 1), exportQuestion(14, 1, 2)] }));
        fireEvent.focus(field(container, 'lane-export:14:1'));
        expect(container.textContent).toContain('Selected: Belt 1.');
        expect([...container.querySelectorAll('[data-question][data-marked]')].map(it => it.getAttribute('data-question'))).toEqual(['lane-item:14:1', 'lane-export:14:1']);
    });

    it('lists the rate rows after the lane rows and before the sharing rows', () => {
        const { container } = draw(pastedOf({ questions: [sharingQuestion(14, 1), exportQuestion(14, 1, 2), laneQuestion(14, 1, 1), exportQuestion(14, 1, 1)] }));
        expect([...container.querySelectorAll('[data-question]')].map(it => it.getAttribute('data-question')))
            .toEqual(['lane-item:14:1', 'lane-export:14:1', 'lane-export:14:2', 'lane-sharing:14']);
    });

    it('keeps an answered row, marked answered with its value, after the import is asked again and has dropped its question', () => {
        const { container, again } = draw(pastedOf({ questions: [exportQuestion(14, 1, 1)] }));
        again(pastedOf({ questions: [] }), { 'lane-export:14:1': '40' });
        const answered = row(container, 'lane-export:14:1')!;
        expect(answered.getAttribute('data-answered')).toBe('');
        expect(answered.textContent).toContain('Answered');
        expect(field(container, 'lane-export:14:1').value).toContain('40');
    });

    it('is answered in the lane editor under the key of the rate question, not of the lane\'s item', async () => {
        const onAnswer = vi.fn();
        const { container, user } = draw(pastedOf({ questions: [laneQuestion(14, 1, 1), exportQuestion(14, 1, 1)] }), { onAnswer });
        await user.click(within(container).getByRole('button', { name: 'Belt 1' }));
        const editor = container.querySelector<HTMLElement>('[data-lane-editor="1"]')!;
        const input = within(editor).getByRole('textbox', { name: 'Items a second for lane 1' });
        await user.type(input, '25');
        await user.tab();
        expect(onAnswer).toHaveBeenLastCalledWith('lane-export:14:1', '25');
        expect(onAnswer).not.toHaveBeenCalledWith('lane-item:14:1', expect.anything());
    });
});


describe('a paste cut into parts', () => {
    const NAMES = { item: { 'advanced-circuit': 'Advanced circuit', 'chemical-science-pack': 'Chemical science pack' }, recipe: { 'advanced-circuit': 'Advanced circuit', 'chemical-science-pack': 'Chemical science pack' } };
    const whole = settledMadeBuild();
    const cut = settledMadeBuild({ selection: [100, 105, 110] });
    const wholeId = (pasted: PastedBlueprint, number: number) => Number(pictureKeyOf(pictureOf(pasted), number)!.split(':')[1]);
    function drawParts(pasted: PastedBlueprint, props: { unitOutline?: Parameters<typeof BlueprintImportPanel>[0]['unitOutline'] } = {}) {
        const onSelectUnits = vi.fn();
        const shown = show(<BlueprintImportPanel pasted={pasted} profiles={PROFILES} profileId="none" onProfileChange={() => {}} answers={{}} onAnswer={() => {}} itemNames={ITEMS}
            onSelectUnits={onSelectUnits} {...props} />, { names: NAMES });
        return { ...shown, onSelectUnits };
    }

    it('shows the picker and the layout where two parts are found, with no question asked, and no picker for one part', () => {
        expect(whole.questions).toEqual([]);
        const { container } = drawParts(whole);
        expect(container.querySelector('[data-part-picker]')).not.toBeNull();
        expect(within(container).getByRole('group', { name: 'The layout of the build' })).toBeDefined();
        const single = drawParts({ ...whole, parts: [], units: [] });
        expect(single.container.querySelector('[data-part-picker]')).toBeNull();
        expect(single.container.querySelector('svg[aria-label="The layout of the build"]')).toBeNull();
    });

    it('draws the whole paste at every selection, every part tinted at once, and names the parts in the legend', () => {
        for (const pasted of [whole, cut]) {
            const { container } = drawParts(pasted);
            expect(container.querySelectorAll('svg[aria-label="The layout of the build"] g[role="button"][aria-label^="Machine"]')).toHaveLength(7);
            expect(container.querySelectorAll('rect[fill="#cde1fa"]').length).toBeGreaterThan(0);
            expect(container.querySelectorAll('rect[fill="#fde2be"]').length).toBeGreaterThan(0);
            const legend = container.querySelector('[data-layout-legend]')!.textContent!;
            expect(legend).toContain('Section 1: machines 1, 2, 3, 4');
            expect(legend).toContain('Section 2: machines 5, 6, 7');
        }
        expect(drawParts(cut).container.querySelector('[data-layout-legend]')!.textContent).toContain('Section 2: machines 5, 6, 7 (picked)');
    });

    it('labels a machine by its whole id in the picture and in the picker, whatever the cut renumbers', () => {
        const { container } = drawParts(cut);
        const id = wholeId(cut, 100);
        expect(id).toBe(5);
        expect(cut.entities.find(entity => entity.entity_number === 100)!.row!.id).not.toBe(id);
        expect(within(container).getByRole('button', { name: `Machine ${id}` })).toBeDefined();
        expect(container.querySelector('[data-unit-key="100"]')!.textContent).toBe(`Unit 1 (Machine ${id})`);
    });

    it('labels the machine rows by the whole id too, so the picture, the rows and the unit boxes say the same number, and typing still goes by the entity number', async () => {
        const onOverride = vi.fn();
        const { container, user } = show(<BlueprintMachineValues pasted={cut} machines={cut.machines} onOverride={onOverride} />);
        const rows = [...container.querySelectorAll('[data-machine-values]')];
        expect(rows).toHaveLength(3);
        const pictured = drawParts(cut).container.querySelectorAll('svg[aria-label="The layout of the build"] g[role="button"][aria-label^="Machine"]');
        const labels = [...pictured].map(box => box.getAttribute('aria-label')!);
        for (const row of rows) expect(labels).toContain(row.querySelector('p')!.textContent);
        expect(rows.map(row => row.querySelector('p')!.textContent)).toEqual(['Machine 5', 'Machine 6', 'Machine 7']);
        const speed = within(container).getByRole('textbox', { name: 'Speed, Machine 5' });
        await user.clear(speed);
        await user.type(speed, '9');
        await user.tab();
        expect(onOverride).toHaveBeenLastCalledWith(100, 'crafting_speed', 9);
    });

    it('picks the part of a machine, an inserter or a chest that is clicked, and keeps the pick on a click in the picked part', () => {
        const { container, onSelectUnits } = drawParts(whole);
        fireEvent.click(within(container).getByRole('button', { name: `Machine ${wholeId(whole, 105)}` }));
        expect(onSelectUnits).toHaveBeenLastCalledWith([100, 105, 110]);
        const inserter = whole.units[0].inserters[0];
        fireEvent.click(within(container).getByRole('button', { name: `Inserter ${wholeId(whole, inserter)}` }));
        expect(onSelectUnits).toHaveBeenLastCalledWith([63, 68, 73, 78]);
        const chest = whole.units.find(unit => unit.chests.length > 0)?.chests[0];
        if (chest !== undefined) {
            fireEvent.click(within(container).getByRole('button', { name: `Chest ${wholeId(whole, chest)}` }));
            expect(onSelectUnits).toHaveBeenCalledTimes(3);
        }
        const picked = drawParts(cut);
        fireEvent.click(within(picked.container).getByRole('button', { name: `Machine ${wholeId(cut, 110)}` }));
        expect(picked.onSelectUnits).not.toHaveBeenCalled();
    });

    it('picks a part from a machine box by the keyboard', () => {
        const { container, onSelectUnits } = drawParts(whole);
        fireEvent.keyDown(within(container).getByRole('button', { name: `Machine ${wholeId(whole, 68)}` }), { key: 'Enter' });
        expect(onSelectUnits).toHaveBeenLastCalledWith([63, 68, 73, 78]);
    });

    it('draws the outlines of a plan, which carry cut rows, on the whole ids of the machines of those units', () => {
        const outline = { of: new Map([['machine:1', 1], ['machine:2', 2], ['machine:3', 3]]), twins: new Map(), count: 3,
            frames: [1, 2, 3].map(unit => ({ unit, kept: unit === 1 ? true : false, label: `Unit ${unit}` })) };
        const { container } = drawParts(cut, { unitOutline: outline });
        const frames = [...container.querySelectorAll('[data-unit-frame]')];
        expect(frames).toHaveLength(3);
        // unit 1 of the plan is the cut's machine 1, which is the whole's machine 5: its frame stands on machine 5's box
        const box = container.querySelectorAll('g[role="button"][aria-label="Machine 5"] rect')[1];
        const frame = frames[0].querySelector('rect')!;
        expect(Number(frame.getAttribute('x'))).toBeLessThan(Number(box.getAttribute('x')));
        expect(Number(frame.getAttribute('x')) + Number(frame.getAttribute('width'))).toBeGreaterThan(Number(box.getAttribute('x')) + Number(box.getAttribute('width')));
        // the legend marks a unit by its outline, not by a colour that a part's fill already has
        const legend = container.querySelector('[data-layout-legend]')!;
        expect(legend.querySelectorAll('[data-outline-mark]')).toHaveLength(3);
        expect(legend.textContent).not.toContain('Not in a unit');
        // and not on a machine of the first part
        const other = container.querySelectorAll('g[role="button"][aria-label="Machine 1"] rect')[1];
        expect(Number(frame.getAttribute('x'))).toBeGreaterThan(Number(other.getAttribute('x')) + Number(other.getAttribute('width')));
    });

    describe('with a box', () => {
        const FRAME = { left: 20, top: 10 };
        /** The box the user would draw from the corner of one machine's centre to another's, in client pixels, and the events to draw it */
        function boxer(container: HTMLElement) {
            const svg = container.querySelector<SVGSVGElement>('svg[aria-label="The layout of the build"]')!;
            svg.getBoundingClientRect = () => ({ left: FRAME.left, top: FRAME.top, right: FRAME.left + 800, bottom: FRAME.top + 640, width: 800, height: 640, x: FRAME.left, y: FRAME.top, toJSON: () => ({}) });
            Object.assign(svg, { setPointerCapture: () => {}, releasePointerCapture: () => {} });
            const [x, y, zoom] = /translate\((-?[\d.e+-]+) (-?[\d.e+-]+)\) scale\((-?[\d.e+-]+)\)/.exec(container.querySelector('svg g[transform^="translate"]')!.getAttribute('transform')!)!.slice(1).map(Number);
            const centre = (machine: number) => {
                const rect = container.querySelectorAll(`g[role="button"][aria-label="Machine ${machine}"] rect`)[1];
                return { x: FRAME.left + x + (Number(rect.getAttribute('x')) + Number(rect.getAttribute('width')) / 2) * zoom, y: FRAME.top + y + (Number(rect.getAttribute('y')) + Number(rect.getAttribute('height')) / 2) * zoom };
            };
            const toggle = () => fireEvent.click(within(container).getByRole('button', { name: 'Draw a box' }));
            const pointer = (type: 'pointerDown' | 'pointerMove' | 'pointerUp', at: { x: number; y: number }) => fireEvent[type](svg, { clientX: at.x, clientY: at.y, pointerId: 3, button: 0 });
            return { centre, toggle, pointer, svg };
        }

        it('is offered in the tool strip with the picker, and a box over one machine takes its whole unit and says what is taken, live and after', () => {
            const onSelectUnits = vi.fn();
            const view = show(<BlueprintImportPanel pasted={whole} profiles={PROFILES} profileId="none" onProfileChange={() => {}} answers={{}} onAnswer={() => {}} itemNames={ITEMS} onSelectUnits={onSelectUnits} />, { names: NAMES });
            const { centre, toggle, pointer } = boxer(view.container);
            toggle();
            const at = centre(5);
            pointer('pointerDown', { x: at.x - 6, y: at.y - 6 });
            pointer('pointerMove', { x: at.x + 6, y: at.y + 6 });
            const count = () => view.container.querySelector('[data-box-count]')!.textContent;
            expect(count()).toBe('The selection takes 1 of 7 machines (1 unit)');
            expect(view.container.querySelector('[data-box-count]')!.getAttribute('aria-live')).toBe('polite');
            // the units that would be taken carry a stroke on the picture, and the box is drawn
            expect(view.container.querySelectorAll('[data-taken-unit]')).toHaveLength(1);
            expect(view.container.querySelector('[data-layout-box]')).not.toBeNull();
            pointer('pointerUp', { x: at.x + 6, y: at.y + 6 });
            expect(onSelectUnits).toHaveBeenCalledWith([100]);
            expect(count()).toBe('');
            // the engine's answer for that set: the count stays, from the engine's selection, with the stroke on the unit and the box gone
            view.rerender(<BlueprintImportPanel pasted={settledMadeBuild({ selection: [100] })} profiles={PROFILES} profileId="none" onProfileChange={() => {}} answers={{}} onAnswer={() => {}} itemNames={ITEMS} onSelectUnits={onSelectUnits} />);
            expect(count()).toBe('The selection takes 1 of 7 machines (1 unit)');
            expect(view.container.querySelectorAll('[data-taken-unit]')).toHaveLength(1);
            expect(view.container.querySelector('[data-layout-box]')).toBeNull();
            expect(within(view.container).getByRole('status').textContent).toContain('Custom selection: 1 of 7 units, 1 of 7 machines, from section 2');
            expect(within(view.container).getAllByRole('button', { name: 'Clear selection' })).toHaveLength(1);
        });

        it('takes the units of both parts when a box lies across the belt between them, and the status and the legend name both', () => {
            const onSelectUnits = vi.fn();
            const view = show(<BlueprintImportPanel pasted={whole} profiles={PROFILES} profileId="none" onProfileChange={() => {}} answers={{}} onAnswer={() => {}} itemNames={ITEMS} onSelectUnits={onSelectUnits} />, { names: NAMES });
            const { centre, toggle, pointer } = boxer(view.container);
            toggle();
            const from = centre(4), to = centre(5);
            pointer('pointerDown', { x: from.x - 6, y: from.y - 6 });
            pointer('pointerMove', { x: to.x + 6, y: to.y + 6 });
            pointer('pointerUp', { x: to.x + 6, y: to.y + 6 });
            expect(onSelectUnits).toHaveBeenCalledWith([78, 100]);
            view.rerender(<BlueprintImportPanel pasted={settledMadeBuild({ selection: [78, 100] })} profiles={PROFILES} profileId="none" onProfileChange={() => {}} answers={{}} onAnswer={() => {}} itemNames={ITEMS} onSelectUnits={onSelectUnits} />);
            expect(within(view.container).getByRole('status').textContent).toContain('from section 1 and section 2');
            const legend = view.container.querySelector('[data-layout-legend]')!.textContent!;
            expect(legend).toContain('(picked)');
            expect(legend.match(/\(picked\)/g)).toHaveLength(2);
        });

        it('keeps the selection when the box holds no machine, and when the drag is under 4 pixels', () => {
            const onSelectUnits = vi.fn();
            const view = show(<BlueprintImportPanel pasted={cut} profiles={PROFILES} profileId="none" onProfileChange={() => {}} answers={{}} onAnswer={() => {}} itemNames={ITEMS} onSelectUnits={onSelectUnits} />, { names: NAMES });
            const { centre, toggle, pointer } = boxer(view.container);
            toggle();
            const empty = centre(1);
            pointer('pointerDown', { x: empty.x + 40, y: empty.y + 160 });
            pointer('pointerMove', { x: empty.x + 60, y: empty.y + 180 });
            expect(view.container.querySelector('[data-box-count]')!.textContent).toBe('');
            pointer('pointerUp', { x: empty.x + 60, y: empty.y + 180 });
            expect(onSelectUnits).not.toHaveBeenCalled();
            toggle();
            const near = centre(5);
            pointer('pointerDown', near);
            pointer('pointerUp', { x: near.x + 1, y: near.y + 1 });
            expect(onSelectUnits).not.toHaveBeenCalled();
            expect(within(view.container).getByRole('status').textContent).toBe('Section 2 picked: 3 machines');
        });

        it('keeps an answered export rate in the row and in the lane editor across part A, part B and part A', () => {
            // the setpoint is the other section's product, so section 1's lane to the common belt is an export lane that asks its rate
            const A = { selection: [63, 68, 73, 78], setpoint: { item: 'chemical-science-pack' } };
            const asked = madeBuild(A);
            const exportKey = 'lane-export:24:2';
            expect(asked.questions.map(question => question.key)).toContain(exportKey);
            const answeredA = madeBuild({ ...A, answers: { [exportKey]: '5' } });
            expect(answeredA.questions.map(question => question.key)).not.toContain(exportKey);
            const B = madeBuild({ selection: [100, 105, 110], setpoint: { item: 'chemical-science-pack' } });
            const props = { profiles: PROFILES, profileId: 'none', onProfileChange: () => {}, answers: { [exportKey]: '5' }, onAnswer: () => {}, itemNames: ITEMS, onSelectUnits: () => {} };
            const view = show(<BlueprintImportPanel pasted={asked} {...props} />, { names: NAMES });
            view.rerender(<BlueprintImportPanel pasted={answeredA} {...props} />);
            expect(view.container.querySelector(`[data-question="${exportKey}"][data-answered]`)).not.toBeNull();
            view.rerender(<BlueprintImportPanel pasted={B} {...props} />);
            expect(view.container.querySelector(`[data-question="${exportKey}"]`)).toBeNull();
            view.rerender(<BlueprintImportPanel pasted={answeredA} {...props} />);
            expect(view.container.querySelector(`[data-question="${exportKey}"][data-answered]`)).not.toBeNull();
            fireEvent.click(within(view.container).getAllByRole('button', { name: 'Belt 2' })[0]);
            const editor = view.container.querySelector<HTMLElement>('[data-lane-editor="2"]')!;
            expect(within(editor).getByRole<HTMLInputElement>('textbox', { name: 'Items a second for lane 2' }).value).toBe('5');
        });
    });
});

describe('the machines that are not clocked', () => {
    /** One assembling machine with no recipe, fed by an inserter from a chest, and nothing else */
    const NO_RECIPE = [
        { entity_number: 1, name: 'wooden-chest', position: { x: 1.5, y: 0.5 } },
        { entity_number: 2, name: 'inserter', position: { x: 1.5, y: 1.5 }, direction: 0 },
        { entity_number: 3, name: 'assembling-machine-2', position: { x: 1.5, y: 3.5 } },
    ];
    /** Machine 1 has a recipe, and an inserter takes from it into machine 3, which has none: one unit. Machine 4 is a second part */
    const MIXED_UNIT = [
        { entity_number: 1, name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 }, recipe: 'iron-gear-wheel' },
        { entity_number: 2, name: 'inserter', position: { x: 1.5, y: 3.5 }, direction: 0 },
        { entity_number: 3, name: 'assembling-machine-2', position: { x: 1.5, y: 5.5 } },
        { entity_number: 4, name: 'assembling-machine-2', position: { x: 6.5, y: 1.5 }, recipe: 'copper-cable' },
    ];

    it('shows the layout with the box of a machine that has no recipe, with no question and no plan', () => {
        const { container } = draw(workerAnswerOfEntities(NO_RECIPE));
        expect(within(container).queryByRole('img', { name: /not clocked: it has no recipe/ })).not.toBeNull();
        expect(view(container)).not.toBeNull();
    });

    it('takes no machine of the lists where a box holds only a machine that is not clocked, and a click on it picks no part', () => {
        const onSelectUnits = vi.fn();
        const shown = show(<BlueprintImportPanel pasted={workerAnswerOfEntities(MIXED_UNIT)} profiles={PROFILES} profileId="none" onProfileChange={() => {}} answers={{}} onAnswer={() => {}} itemNames={ITEMS} onSelectUnits={onSelectUnits} />);
        const mark = within(shown.container).getByRole('img', { name: /not clocked: it has no recipe/ });
        fireEvent.click(mark);
        expect(onSelectUnits).not.toHaveBeenCalled();
        const svg = shown.container.querySelector<SVGSVGElement>('svg[aria-label="The layout of the build"]')!;
        svg.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 400, width: 800, height: 400, x: 0, y: 0, toJSON: () => ({}) });
        Object.assign(svg, { setPointerCapture: () => {}, releasePointerCapture: () => {} });
        const [x, y, zoom] = /translate\((-?[\d.e+-]+) (-?[\d.e+-]+)\) scale\((-?[\d.e+-]+)\)/.exec(shown.container.querySelector('svg g[transform^="translate"]')!.getAttribute('transform')!)!.slice(1).map(Number);
        const rect = mark.querySelector('rect')!;
        const at = { x: x + (Number(rect.getAttribute('x')) + Number(rect.getAttribute('width')) / 2) * zoom, y: y + (Number(rect.getAttribute('y')) + Number(rect.getAttribute('height')) / 2) * zoom };
        fireEvent.click(within(shown.container).getByRole('button', { name: 'Draw a box' }));
        const pointer = (type: 'pointerDown' | 'pointerMove' | 'pointerUp', to: { x: number; y: number }) => fireEvent[type](svg, { clientX: to.x, clientY: to.y, pointerId: 3, button: 0 });
        pointer('pointerDown', { x: at.x - 6, y: at.y - 6 });
        pointer('pointerMove', { x: at.x + 6, y: at.y + 6 });
        expect(shown.container.querySelector('[data-box-count]')!.textContent).toBe('');
        pointer('pointerUp', { x: at.x + 6, y: at.y + 6 });
        expect(onSelectUnits).not.toHaveBeenCalled();
    });

    it('draws a standalone machine without a row without giving it a selectable section', () => {
        const onSelectUnits = vi.fn();
        const pasted = workerAnswerOfEntities([MIXED_UNIT[0], MIXED_UNIT[3],
            { ...MIXED_UNIT[2], position: { x: 20.5, y: 1.5 } },
        ]);
        const { container } = show(<BlueprintImportPanel pasted={pasted} profiles={PROFILES} profileId="none" onProfileChange={() => {}} answers={{}} onAnswer={() => {}} itemNames={ITEMS} onSelectUnits={onSelectUnits} />);
        const panel = within(container);
        expect(panel.getAllByRole('radio')).toHaveLength(3);
        fireEvent.click(panel.getByRole('img', { name: /not clocked: it has no recipe/ }));
        expect(onSelectUnits).not.toHaveBeenCalled();
        fireEvent.click(panel.getByRole('button', { name: 'Machine 2' }));
        expect(onSelectUnits).toHaveBeenLastCalledWith([4]);
    });

    it('gives a recycler the import leaves out its recycler note as its one reason, in its box and in what is not read', () => {
        const { container } = draw(workerAnswerOfEntities([{ entity_number: 1, name: 'recycler', position: { x: 1, y: 2 } }]));
        expect(within(container).queryByRole('img', { name: 'Machine 1, not clocked: its results go into nothing the site reads.' })).not.toBeNull();
        expect(container.textContent).toContain('(its results go into nothing the site reads)');
        expect(container.textContent).not.toContain('it has no recipe');
    });

    it('names a machine whose recipe a wired circuit sets "not clocked" with its reason, and no "not read" in front of it', () => {
        const { container } = draw(workerAnswerOfEntities([
            { entity_number: 1, name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 }, recipe: 'copper-cable', control_behavior: { set_recipe: true } },
            { entity_number: 2, name: 'constant-combinator', position: { x: 1.5, y: 4.5 } },
        ], [[1, 1, 2, 1]]));
        expect(within(container).queryByRole('img', { name: 'Machine 1, not clocked: a circuit wire sets its recipe, so the site cannot tell what it makes.' })).not.toBeNull();
        expect(within(container).queryByRole('img', { name: /not read/ })).toBeNull();
    });

    /** The checker's probe: a chest shares the machine's entity number, and the world keeps the first entity of a number, the machine */
    const SHARED_NUMBER = [
        { entity_number: 1, name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 } },
        { entity_number: 1, name: 'wooden-chest', position: { x: 20.5, y: 20.5 }, direction: 4 },
    ];

    it('names the machine the world keeps where a chest shares its entity number, in its box and in what is not read', () => {
        const { container } = draw(workerAnswerOfEntities(SHARED_NUMBER));
        expect(within(container).queryByRole('img', { name: /not clocked: it has no recipe/ })).not.toBeNull();
        const notRead = /Not read: 1 × ([^(]*) \(it has no recipe\)/.exec(container.textContent ?? '');
        expect(notRead?.[1]).toMatch(/^assembling.machine.2$/i);
    });

    it('names the machine the world keeps where a chest shares its entity number, in its note', () => {
        const { container } = show(<BlueprintNotes pasted={workerAnswerOfEntities(SHARED_NUMBER)} />);
        expect(container.querySelector('[data-note="machine:no-recipe"]')?.textContent).toMatch(/^assembling.machine.2: not clocked: it has no recipe\.$/i);
        expect(container.querySelector('[data-note="world:duplicate-number"]')?.textContent).toMatch(/Entity number 1 is used more than once\. The paste kept assembling.machine.2 at \(1\.5, 1\.5\)\./i);
        expect(container.textContent).toMatch(/wooden.chest at \(20\.5, 20\.5\) was left out\./i);
    });

    it('renders the real kept and dropped identities after an invalid entry, through a section cut', async () => {
        const kept = { ...SHARED_NUMBER[0], recipe: 'iron-gear-wheel' };
        const samePlace = { ...kept, recipe: 'advanced-circuit' };
        const chest = SHARED_NUMBER[1];
        const bad = { ...chest, name: 'iron-chest', position: { x: 'non-finite', y: 0.5 } };
        const other = { ...kept, entity_number: 2, recipe: 'copper-cable', position: { x: 10.5, y: 1.5 } };
        const raw = JSON.stringify({ blueprint: { entities: [bad, kept, chest, other, samePlace] } }).replace('"non-finite"', '1e400');
        const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'));
        const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
        const text = '0' + btoa(String.fromCharCode(...bytes));
        const read = (selection?: number[]) => {
            const build = importBlueprint(text, { research: JSON.parse(researchJson), answers: {}, selection }, JSON.parse(factorioData) as FactorioData);
            if (build.kind !== 'build') throw new Error(build.problem);
            return { ...build, guidance: Option.none, suggested_target: Option.fromNullable(build.suggested_target) };
        };
        const cut = read([1]);
        const otherCut = read([2]);
        expect(cut.selection?.units).toEqual([1]);
        expect(otherCut.selection?.units).toEqual([2]);
        for (const selected of [cut, otherCut]) expect(selected.whole?.machines).toHaveLength(2);
        for (const pasted of [read(), cut]) {
            const { container } = show(<BlueprintNotes pasted={pasted} />);
            const group = container.querySelector('[data-note="world:duplicate-number"]')!;
            expect(group.firstElementChild?.textContent).toMatch(/^Entity number 1 is used more than once\. The paste kept assembling.machine.2 at \(1\.5, 1\.5\) \(entry 2\)\.$/i);
            const drops = [...group.querySelectorAll('li')].map(row => row.textContent);
            expect(drops).toEqual([
                expect.stringMatching(/^wooden.chest at \(20\.5, 20\.5\) was left out\.$/i),
                expect.stringMatching(/^assembling.machine.2 at \(1\.5, 1\.5\) \(entry 4\) was left out\.$/i),
            ]);
            expect(container.querySelector('[data-note="world:bad-entity"]')?.textContent).toMatch(/^iron.chest: not read:/i);
        }
        const { container } = show(<BlueprintNotes pasted={otherCut} />);
        expect(container.querySelector('[data-note="world:duplicate-number"]')).toBeNull();
    });

    it('draws the same machines as before where every machine is clocked, and no mark', () => {
        const { container } = show(<BlueprintImportPanel pasted={settledMadeBuild()} profiles={PROFILES} profileId="none" onProfileChange={() => {}} answers={{}} onAnswer={() => {}} itemNames={ITEMS} onSelectUnits={() => {}} />);
        expect(within(container).getAllByRole('button', { name: /^Machine \d+$/ })).toHaveLength(7);
        expect(within(container).queryAllByRole('img', { name: /not clocked/ })).toEqual([]);
    });
});
