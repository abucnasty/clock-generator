// @vitest-environment happy-dom
import { itemRef as fixtureItem } from "clock-generator/light";
import { fireEvent, within, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { encodeBlueprintFileBrowser, importBlueprint, installRunBackend, validateConfig, FactorioDataService, ConfigSchema, type Config, type FactorioData, type ImportQuestion } from 'clock-generator/browser';
import { Option } from 'clock-generator/light';
import { configToFormData, formDataToConfig } from '../utils/configForm/configMapping';
import { updateBelt } from '../utils/configForm/edits';
import { readSavedConfig, serializeConfig } from '../hooks/usePersistedConfigForm';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import researchJson from '../../../clock-generator/src/import/fixtures/parts/all-research.json?raw';
import { show } from '../test/fixtures';
import { installBrowserSimulatorForTests } from '../test/browserSimulator';
import type { PastedBlueprint } from '../worker/types';
import type { ComponentProps } from 'react';
import { BlueprintImportPanel, BlueprintMachineValues, BlueprintNotes } from './BlueprintImportPanel';
import { settledMadeBuild, workerAnswerOfEntities } from '../test/madeBuild';
import { pictureKeyOf } from '../utils/selectionIds';
import { pictureOf } from '../utils/questionLayoutFeed';
import { BLUEPRINT_COPY_STEPS } from '../utils/blueprintPaste';
import { PasteFromFactorioDialog } from './PasteFromFactorioDialog';

const ITEMS = ['iron-plate', 'copper-plate', 'inserter', 'transport-belt'];
const PROFILES = [{ id: 'none', name: 'No research', is_template: true }];

/** The belt line of a lane question: its pieces run south at x, with an inserter at its west side that takes into a machine */
const lineAt = (first: number, place: number, x: number, belt: number | null = null) =>
    ({ first, place, belt, lane_lines: [1, 2], pieces: [{ entity_number: first, x: x + 0.5, y: 0.5, direction: 8, shape: 'straight' }] });
const beltRow = (id: number, lanes: string[]) => ({ id, type: 'transport-belt', lanes: lanes.map(name => ({ ingredient: name ? fixtureItem(name) : null, stack_size: 1 })) });
const takerAt = (id: number, belt: number, x: number) =>
    ({ id, source: { type: 'belt', id: belt }, sink: { type: 'machine', id }, prototype: 'inserter', position: { x: x + 1.5, y: 0.5 }, direction: 12 });
const laneQuestion = (first: number, place: number, lane: 1 | 2): ImportQuestion =>
    ({ key: `lane-item:${first}:${lane}`, kind: 'lane-item', subject: { label: `Belt ${place}`, entity_number: first, lane }, candidates: [fixtureItem('inserter'), fixtureItem('transport-belt')] });
const sharingQuestion = (first: number, place: number): ImportQuestion =>
    ({ key: `lane-sharing:${first}`, kind: 'lane-sharing', subject: { label: `Belt ${place}`, entity_number: first }, candidates: ['shared', 'per_copy'] });
const outputEndQuestion = (entrance: number, place: number): ImportQuestion =>
    ({ key: `output-end:${entrance}`, kind: 'output-end', subject: { label: `Belt ${place}`, entity_number: entrance }, candidates: ['drain', 'shut'], default_answer: 'drain' });
const exportQuestion = (first: number, place: number, lane: 1 | 2): ImportQuestion =>
    ({ key: `lane-export:${first}:${lane}`, kind: 'lane-export', subject: { label: `Belt ${place}`, entity_number: first, lane, item: fixtureItem("iron-plate") }, candidates: [] });
const drillQuestion = (): ImportQuestion =>
    ({ key: 'drill-ore:300', kind: 'drill-ore', subject: { label: 'Drill 2', entity_number: 300 }, candidates: [fixtureItem('iron-ore'), fixtureItem('copper-ore')] });

interface Hand { places?: [number, number]; questions?: ImportQuestion[]; written?: boolean; drill?: boolean }

/**
 * A pasted blueprint made by hand: two belt lines at the given places, each with a taker into a machine, and the questions
 * given. With `written`, the first line is a belt of the lists (its lanes are filled), as after one answer.
 */
function pastedOf({ places = [1, 2], questions = [], written = false, drill = false }: Hand = {}): PastedBlueprint {
    const [one, two] = places;
    const held = [beltRow(one, ['', '']), beltRow(two, ['', ''])];
    return {
        machines: [{ id: 1, recipe: { name: 'logistic-science-pack', quality: 'normal' as const }, prototype: 'assembling-machine-3', productivity: 0, crafting_speed: 1, position: { x: 3.5, y: 0.5 } },
            { id: 2, recipe: { name: 'logistic-science-pack', quality: 'normal' as const }, prototype: 'assembling-machine-3', productivity: 0, crafting_speed: 1, position: { x: 13.5, y: 0.5 } }],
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
                drills: drill ? [{ id: 2, type: 'electric-mining-drill', mined_item_name: null, speed_bonus: 0, productivity: 0, target: { type: 'machine', id: 1 }, position: { x: 20, y: 0 }, direction: 0 }] : [],
            },
            not_clocked: [],
        },
    } as unknown as PastedBlueprint;
}

const LANES = (places: [number, number] = [1, 2]) => [laneQuestion(14, places[0], 1), laneQuestion(14, places[0], 2), laneQuestion(38, places[1], 1), laneQuestion(38, places[1], 2)];

it('shows the proof numbered unit and named config belt on its layout line place without a question', () => {
    const pasted = pastedOf({ places: [7, 9], written: true });
    pasted.machines[0].id = 25;
    const { container } = show(<BlueprintImportPanel pasted={pasted} profiles={PROFILES} profile_id="none" onProfileChange={() => {}}
        answers={{}} onAnswer={() => {}} item_names={ITEMS} show_layout unit_outline={{
            of: new Map([['machine:25', 3]]), twins: new Map(), count: 1,
            frames: [{ unit: 3, kept: null, label: 'Group 3: a different near lane' }], named_belts: new Set([1]),
            belt_label: 'Belt 1: filled from chests, no group takes from it',
        }} />);
    expect(within(container).getByRole('group', { name: 'The layout of the build' })).toBeDefined();
    expect(container.querySelector('[data-unit-frame="3"]')).not.toBeNull();
    expect(container.querySelector('[data-layout-legend]')!.textContent).toContain('Group 3: a different near lane: machines 25');
    expect(container.querySelectorAll('[data-named-belt="7"]')).toHaveLength(1);
    expect(container.querySelector('[data-named-belt="1"]')).toBeNull();
});

type ImportProps = Pick<ComponentProps<typeof BlueprintImportPanel>, 'answers' | 'onAnswer'>;

function draw(pasted: PastedBlueprint, props: Partial<ImportProps> = {}) {
    const onAnswer = props.onAnswer ?? vi.fn();
    const shown = show(<BlueprintImportPanel pasted={pasted} profiles={PROFILES} profile_id="none" onProfileChange={() => {}} answers={props.answers ?? {}} onAnswer={onAnswer} item_names={ITEMS} />);
    const again = (next: PastedBlueprint, answers: ImportProps['answers'] = props.answers ?? {}) =>
        shown.rerender(<BlueprintImportPanel pasted={next} profiles={PROFILES} profile_id="none" onProfileChange={() => {}} answers={answers} onAnswer={onAnswer} item_names={ITEMS} />);
    return { ...shown, onAnswer, again };
}
const row = (container: HTMLElement, key: string) => container.querySelector<HTMLElement>(`[data-question="${key}"]`);
const view = (container: HTMLElement) => container.querySelector('svg[aria-label="The layout of the build"]');

it('shows the machine quality beside its values in the paste confirmation', () => {
    const pasted = pastedOf();
    pasted.machines[0].quality = 'rare';
    show(<BlueprintMachineValues pasted={pasted} machines={pasted.machines} onOverride={() => {}} />);
    const rows = screen.getByRole('group', { name: 'Machine values' });
    expect(rows.querySelector('[data-machine-values="1"] img[src$="/badge-rare.png"]')).not.toBeNull();
    expect(rows.querySelector('[data-machine-values="2"] img[src*="/badge-"]')).toBeNull();
});

it('asks what a drill mines among the solid resources at normal quality only', async () => {
    const onAnswer = vi.fn();
    const game = JSON.parse(factorioData) as FactorioData;
    const { user } = show(<BlueprintImportPanel pasted={pastedOf({ drill: true, questions: [drillQuestion()] })} profiles={PROFILES} profile_id="none"
        onProfileChange={() => {}} answers={{}} onAnswer={onAnswer} item_names={[...ITEMS, 'iron-ore', 'copper-ore', 'stone']}
        mined_item_names={['coal', 'copper-ore', 'iron-ore', 'stone']} />, { names: game.names });
    await user.click(screen.getByRole('button', { name: 'Drill 2 mines' }));
    const picker = screen.getByRole('dialog');
    const tiles: string[] = [];
    for (const tab of within(picker).getAllByRole('tab')) {
        await user.click(tab);
        tiles.push(...within(within(picker).getByRole('group', { name: 'Choose an item' })).getAllByRole('button').map(tile => tile.getAttribute('aria-label')!));
    }
    // the ores the blueprint names first, then the solid resources: no plate, no belt
    expect([...new Set(tiles)].sort()).toEqual(['Coal', 'Copper ore', 'Iron ore', 'Stone']);
    const quality = within(within(picker).getByRole('radiogroup', { name: 'Quality' }));
    expect(quality.getByRole<HTMLButtonElement>('radio', { name: 'Rare' }).disabled).toBe(true);
    expect(within(picker).getByText('Drills mine normal quality')).toBeDefined();
    await user.click(within(picker).getAllByRole('button', { name: 'Iron ore' })[0]);
    await user.click(within(picker).getByRole('button', { name: 'Apply' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('drill-ore:300', fixtureItem('iron-ore'));
});

describe('the layout view of the import dialog', () => {
    it('opens a drawing for ground inserters even without questions or an explicit request', () => {
        const ground_inserters = [
            { entity_number: 8, name: 'stack-inserter', end: 'drop', chained: true,
                position: { x: 5.5, y: -0.5 }, pickup: { x: 4.5, y: -0.5 }, drop: { x: 6.7, y: -0.5 } },
            { entity_number: 9, name: 'stack-inserter', end: 'pickup', chained: true,
                position: { x: 6.5, y: 0.5 }, pickup: { x: 6.5, y: -0.5 }, drop: { x: 6.5, y: 1.7 } },
        ] as const;
        const { container } = show(<BlueprintImportPanel pasted={pastedOf()} ground_inserters={ground_inserters}
            profiles={PROFILES} profile_id="none" onProfileChange={() => {}} answers={{}} onAnswer={() => {}} item_names={ITEMS} />);
        expect([...view(container)!.querySelectorAll('[data-ground-inserter] text')].map(text => text.textContent)).toEqual(['8', '9']);
    });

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

    it.each([
        ['an item button', (r: HTMLElement) => within(r).getByRole('button', { name: 'inserter' })],
        ['the item field', (r: HTMLElement) => r.querySelector<HTMLElement>('[aria-haspopup="dialog"]')!],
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

    it('calls onAnswer with the row\'s key for an answer made on the layout, and the answer shows in its row', async () => {
        const onAnswer = vi.fn();
        const { container, user, again } = draw(pastedOf({ questions: LANES() }), { onAnswer });
        fireEvent.focus(within(row(container, 'lane-item:14:1')!).getByRole('button', { name: 'transport-belt' }));
        await user.click(within(container).getByRole('button', { name: 'inserter for lane 1' }));
        expect(onAnswer).toHaveBeenCalledWith('lane-item:14:1', fixtureItem('inserter'));
        // the dialog gives the answer back
        again(pastedOf({ questions: LANES().slice(1) }), { 'lane-item:14:1': fixtureItem("inserter") });
        expect(within(row(container, 'lane-item:14:1')!).getByRole('button', { name: 'inserter' }).getAttribute('aria-pressed')).toBe('true');
    });

    it('keeps an answered lane row, marked answered with its answer, after the import is asked again and has dropped its question', () => {
        const { container, again } = draw(pastedOf({ questions: LANES() }));
        again(pastedOf({ questions: LANES().slice(1) }), { 'lane-item:14:1': fixtureItem("inserter") });
        const answered = row(container, 'lane-item:14:1')!;
        expect(answered).not.toBeNull();
        expect(answered.getAttribute('data-answered')).toBe('');
        expect(answered.textContent).toContain('Answered');
        expect(row(container, 'lane-item:14:2')!.getAttribute('data-answered')).toBeNull();
    });

    it('keeps a lane inferred from its sibling answer editable in Questions and the layout popover without marking it answered', async () => {
        const onAnswer = vi.fn();
        const { container, user, again } = draw(pastedOf({ questions: [laneQuestion(14, 1, 1), laneQuestion(14, 1, 2)] }), { onAnswer });
        // lane 1 is answered and lane 2 is inferred: the first line is a belt of the lists now
        const filled = pastedOf({ written: true, questions: [] });
        filled.layout.lines[0] = { ...filled.layout.lines[0], filled_lanes: [2] };
        again(filled, { 'lane-item:14:1': fixtureItem("inserter") });
        expect(row(container, 'lane-item:14:1')!.getAttribute('data-answered')).toBe('');
        const inferred_row = row(container, 'lane-item:14:2');
        expect(inferred_row).not.toBeNull();
        expect(inferred_row!.getAttribute('data-answered')).toBeNull();
        expect(inferred_row!.textContent).not.toContain('Answered');
        expect(within(inferred_row!).getByRole('button', { name: 'transport-belt' }).getAttribute('aria-pressed')).toBe('true');
        await user.click(within(inferred_row!).getByRole('button', { name: 'inserter' }));
        expect(onAnswer).toHaveBeenLastCalledWith('lane-item:14:2', fixtureItem('inserter'));

        fireEvent.click(within(container).getByRole('button', { name: 'Belt 1' }));
        const popover_lane = container.querySelector<HTMLElement>('[data-lane-editor="2"]')!;
        expect(within(popover_lane).getByRole('button', { name: 'transport-belt for lane 2' }).getAttribute('aria-pressed')).toBe('true');
        await user.click(within(popover_lane).getByRole('button', { name: 'inserter for lane 2' }));
        expect(onAnswer).toHaveBeenLastCalledWith('lane-item:14:2', fixtureItem('inserter'));
    });

    it('does not unlock or change a filled lane through stale questions asked under another selection', () => {
        const under = (units: number[], pasted: PastedBlueprint): PastedBlueprint => ({ ...pasted, selection: { units, parts: [1], lanes: [] } } as PastedBlueprint);
        // selection A asks both lanes of the first line
        const { container, onAnswer, again } = draw(under([1], pastedOf({ questions: [laneQuestion(14, 1, 1), laneQuestion(14, 1, 2)] })));
        // selection B never asked them and asks a lane of the other line; its import fills lane 2 from the answer to lane 1
        const filled = under([2], pastedOf({ written: true, questions: [laneQuestion(38, 2, 1)] }));
        filled.layout.lines[0] = { ...filled.layout.lines[0], filled_lanes: [2] };
        again(filled, { 'lane-item:14:1': fixtureItem('inserter') });
        expect(row(container, 'lane-item:14:2')).toBeNull();
        fireEvent.click(within(container).getByRole('button', { name: 'Belt 1' }));
        const lane2 = container.querySelector<HTMLElement>('[data-lane-editor="2"]')!;
        expect(lane2.textContent).toContain('transport-belt');
        expect(within(lane2).queryByRole('button')).toBeNull();
        expect(onAnswer).not.toHaveBeenCalled();
    });

    it('keeps a fixed (never-asked or drop-fed) lane read-only with no row', () => {
        const fixed = pastedOf({ written: true, questions: [] });
        fixed.layout.lines[0] = { ...fixed.layout.lines[0], drop_fed_lanes: [2] };
        const { container, again } = draw(pastedOf({ questions: [laneQuestion(14, 1, 1), laneQuestion(14, 1, 2)] }));
        again(fixed, { 'lane-item:14:1': fixtureItem('inserter') });
        expect(row(container, 'lane-item:14:1')).not.toBeNull();
        expect(row(container, 'lane-item:14:2')).toBeNull();
        fireEvent.click(within(container).getByRole('button', { name: 'Belt 1' }));
        const lane2 = container.querySelector<HTMLElement>('[data-lane-editor="2"]')!;
        expect(lane2.textContent).toContain('transport-belt');
        expect(within(lane2).queryByRole('button')).toBeNull();
        expect(within(lane2).queryByRole('combobox')).toBeNull();
    });

    it('does not remount the view for an answer: a lane picked on the layout keeps the view\'s own svg', async () => {
        const { container, user, again } = draw(pastedOf({ questions: LANES() }));
        const before = view(container);
        fireEvent.focus(within(row(container, 'lane-item:14:1')!).getByRole('button', { name: 'transport-belt' }));
        await user.click(within(container).getByRole('button', { name: 'inserter for lane 1' }));
        again(pastedOf({ questions: LANES().slice(1) }), { 'lane-item:14:1': fixtureItem("inserter") });
        expect(view(container)).toBe(before);
    });

    it('shows the view for a build whose only question is a drill question, and marks that drill', () => {
        const { container, again } = draw(pastedOf({ drill: true, questions: [drillQuestion()] }));
        expect(view(container)).not.toBeNull();
        fireEvent.focus(row(container, 'drill-ore:300')!.querySelector<HTMLElement>('[aria-haspopup="dialog"]')!);
        expect(container.textContent).toContain('Selected: Drill 2.');
        expect(row(container, 'drill-ore:300')!.getAttribute('data-marked')).toBe('');
        // the answer takes the question away, as before, and the view stays
        again(pastedOf({ drill: true, questions: [] }), { 'drill-ore:300': fixtureItem("iron-ore") });
        expect(row(container, 'drill-ore:300')).toBeNull();
        expect(view(container)).not.toBeNull();
    });

});

describe('the rate of a lane', () => {
    const RATE = /a second leave Belt 1, lane 1\?$/;
    const field = (container: HTMLElement, key: string) => within(row(container, key)!).getByRole('spinbutton', { name: RATE }) as HTMLInputElement;

    it('asks how many items a second leave the lane, in a number field, and sends the typed value as the answer when it is left', async () => {
        const onAnswer = vi.fn();
        const { container, user } = draw(pastedOf({ questions: [exportQuestion(14, 1, 1)] }), { onAnswer });
        const input = field(container, 'lane-export:14:1');
        expect(row(container, 'lane-export:14:1')!.textContent).toContain('How many');
        await user.type(input, '16/7');
        await user.tab();
        expect(onAnswer).toHaveBeenCalledExactlyOnceWith('lane-export:14:1', String(16 / 7));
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
        const input = within(editor).getByRole('spinbutton', { name: 'Items a second for lane 1' });
        await user.type(input, '16/7');
        await user.tab();
        expect(onAnswer).toHaveBeenCalledExactlyOnceWith('lane-export:14:1', String(16 / 7));
    });

    it('refuses an invalid rate with the setpoint message and keeps it available to edit', async () => {
        const onAnswer = vi.fn();
        const { container, user } = draw(pastedOf({ questions: [exportQuestion(14, 1, 1)] }), { onAnswer });
        const input = field(container, 'lane-export:14:1');
        await user.type(input, '1/0');
        await user.keyboard('{Enter}');
        const message = within(row(container, 'lane-export:14:1')!).getByText('Denominator must be more than 0.');
        expect(input.getAttribute('aria-describedby')).toBe(message.id);
        expect(input.value).toBe('1/0');
        expect(onAnswer).not.toHaveBeenCalled();
        await user.clear(input);
        await user.paste('1/9007199254740991');
        await user.tab();
        expect(onAnswer).toHaveBeenCalledExactlyOnceWith('lane-export:14:1', String(1 / Number.MAX_SAFE_INTEGER));
    });
});

describe('a paste cut into parts', () => {
    const NAMES = { item: { 'advanced-circuit': 'Advanced circuit', 'chemical-science-pack': 'Chemical science pack' }, recipe: { 'advanced-circuit': 'Advanced circuit', 'chemical-science-pack': 'Chemical science pack' } };
    const whole = settledMadeBuild();
    const cut = settledMadeBuild({ selection: [100, 105, 110] });
    const wholeId = (pasted: PastedBlueprint, number: number) => Number(pictureKeyOf(pictureOf(pasted), number)!.split(':')[1]);
    function drawParts(pasted: PastedBlueprint, props: { unit_outline?: Parameters<typeof BlueprintImportPanel>[0]['unit_outline'] } = {}) {
        const onSelectUnits = vi.fn();
        const shown = show(<BlueprintImportPanel pasted={pasted} profiles={PROFILES} profile_id="none" onProfileChange={() => {}} answers={{}} onAnswer={() => {}} item_names={ITEMS}
            onSelectUnits={onSelectUnits} {...props} />, { names: NAMES });
        return { ...shown, onSelectUnits };
    }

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

    it('uses the whole machine number in the picture and rows, and the entity number for edits', async () => {
        const onOverride = vi.fn();
        const { container, user } = show(<BlueprintMachineValues pasted={cut} machines={cut.machines} onOverride={onOverride} />);
        const rows = [...container.querySelectorAll('[data-machine-values]')];
        expect(rows).toHaveLength(3);
        const pictured = drawParts(cut).container.querySelectorAll('svg[aria-label="The layout of the build"] g[role="button"][aria-label^="Machine"]');
        const labels = [...pictured].map(box => box.getAttribute('aria-label')!);
        for (const row of rows) expect(labels).toContain(row.querySelector('p')!.textContent);
        expect(rows.map(row => row.querySelector('p')!.textContent)).toEqual(['Machine 5', 'Machine 6', 'Machine 7']);
        const speed = within(container).getByRole('spinbutton', { name: 'Speed, Machine 5' });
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
        const { container } = drawParts(cut, { unit_outline: outline });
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
        expect(legend.textContent).not.toContain('Outside the groups');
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
            const view = show(<BlueprintImportPanel pasted={whole} profiles={PROFILES} profile_id="none" onProfileChange={() => {}} answers={{}} onAnswer={() => {}} item_names={ITEMS} onSelectUnits={onSelectUnits} />, { names: NAMES });
            const { centre, toggle, pointer } = boxer(view.container);
            toggle();
            const at = centre(5);
            pointer('pointerDown', { x: at.x - 6, y: at.y - 6 });
            pointer('pointerMove', { x: at.x + 6, y: at.y + 6 });
            const count = () => view.container.querySelector('[data-box-count]')!.textContent;
            expect(count()).toBe('The selection takes 1 of 7 machines (1 copy)');
            expect(view.container.querySelector('[data-box-count]')!.getAttribute('aria-live')).toBe('polite');
            // the units that would be taken carry a stroke on the picture, and the box is drawn
            expect(view.container.querySelectorAll('[data-taken-unit]')).toHaveLength(1);
            expect(view.container.querySelector('[data-layout-box]')).not.toBeNull();
            pointer('pointerUp', { x: at.x + 6, y: at.y + 6 });
            expect(onSelectUnits).toHaveBeenCalledWith([100]);
            expect(count()).toBe('');
            // the engine's answer for that set: the count stays, from the engine's selection, with the stroke on the unit and the box gone
            view.rerender(<BlueprintImportPanel pasted={settledMadeBuild({ selection: [100] })} profiles={PROFILES} profile_id="none" onProfileChange={() => {}} answers={{}} onAnswer={() => {}} item_names={ITEMS} onSelectUnits={onSelectUnits} />);
            expect(count()).toBe('The selection takes 1 of 7 machines (1 copy)');
            expect(view.container.querySelectorAll('[data-taken-unit]')).toHaveLength(1);
            expect(view.container.querySelector('[data-layout-box]')).toBeNull();
            expect(within(view.container).getByRole('status').textContent).toContain('Custom selection: 1 of 3 copies, 1 of 7 machines, from section 2');
            expect(within(view.container).getAllByRole('button', { name: 'Clear selection' })).toHaveLength(1);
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

    it('draws a standalone machine without a row without giving it a selectable section', () => {
        const onSelectUnits = vi.fn();
        const pasted = workerAnswerOfEntities([MIXED_UNIT[0], MIXED_UNIT[3],
            { ...MIXED_UNIT[2], position: { x: 20.5, y: 1.5 } },
        ]);
        const { container } = show(<BlueprintImportPanel pasted={pasted} profiles={PROFILES} profile_id="none" onProfileChange={() => {}} answers={{}} onAnswer={() => {}} item_names={ITEMS} onSelectUnits={onSelectUnits} />);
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
        const not_read = /Not read: 1 × ([^(]*) \(it has no recipe\)/.exec(container.textContent ?? '');
        expect(not_read?.[1]).toMatch(/^assembling.machine.2$/i);
    });

    it('renders the real kept and dropped identities after an invalid entry, through a section cut', async () => {
        const kept = { ...SHARED_NUMBER[0], recipe: 'iron-gear-wheel' };
        const same_place = { ...kept, recipe: 'advanced-circuit' };
        const chest = SHARED_NUMBER[1];
        const bad = { ...chest, name: 'iron-chest', position: { x: 'non-finite', y: 0.5 } };
        const other = { ...kept, entity_number: 2, recipe: 'copper-cable', position: { x: 10.5, y: 1.5 } };
        const raw = JSON.stringify({ blueprint: { entities: [bad, kept, chest, other, same_place] } }).replace('"non-finite"', '1e400');
        const stream = new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'));
        const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
        const text = '0' + btoa(String.fromCharCode(...bytes));
        const read = (selection?: number[]) => {
            const build = importBlueprint(text, { research: JSON.parse(researchJson), answers: {}, selection }, JSON.parse(factorioData) as FactorioData);
            if (build.kind !== 'build') throw new Error(build.problem);
            return { ...build, guidance: Option.none, suggested_target: Option.fromNullable(build.suggested_target) };
        };
        const cut = read([1]);
        const other_cut = read([2]);
        expect(cut.selection?.units).toEqual([1]);
        expect(other_cut.selection?.units).toEqual([2]);
        for (const selected of [cut, other_cut]) expect(selected.whole?.machines).toHaveLength(2);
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
        const { container } = show(<BlueprintNotes pasted={other_cut} />);
        expect(container.querySelector('[data-note="world:duplicate-number"]')).toBeNull();
    });

});

it('identifies omitted supply inserters by blueprint number and explains both reasons', () => {
    const pasted = workerAnswerOfEntities([
        { entity_number: 52, name: 'fast-inserter', position: { x: 0.5, y: 0.5 } },
        { entity_number: 54, name: 'fast-inserter', position: { x: 2.5, y: 0.5 } },
    ]);
    const { container } = show(<BlueprintNotes pasted={{
        ...pasted,
        notes: [
            { code: 'inserter-left-out:unused-supply', entity_number: 52, please_check: false },
            { code: 'inserter-left-out:splitter-supply', entity_number: 54, please_check: true },
        ],
    }} />);
    expect(container.querySelector('[data-note="inserter-left-out:unused-supply"]')?.textContent)
        .toContain('Inserter 52 in the blueprint: left out because its items reach nothing in the selected section.');
    expect(container.querySelector('[data-note="inserter-left-out:splitter-supply"]')?.textContent)
        .toContain('Inserter 54 in the blueprint: left out because the clock generator cannot follow its items through the splitter.');
    expect(screen.getByText('please check')).toBeTruthy();
});

describe('the note on dropped circuit conditions', () => {
    /**
     * `count` rows of a chest, an inserter with a circuit condition and a machine, four tiles apart; the inserters of the
     * rows in `spoiled` also take spoiled items first, which gives each of them a note of its own after its circuit note
     */
    const enabledRows = (count: number, spoiled: readonly number[] = []) => Array.from({ length: count }, (_, row) => {
        const x = row * 4 + 1.5;
        return [
            { entity_number: row * 3 + 1, name: 'wooden-chest', position: { x, y: 0.5 } },
            { entity_number: row * 3 + 2, name: 'inserter', position: { x, y: 1.5 }, direction: 0, ...(spoiled.includes(row) && { spoil_priority: 'spoiled-first' }),
                control_behavior: { circuit_enabled: true, circuit_condition: { first_signal: { type: 'item', name: 'iron-plate' }, comparator: '>', constant: 0 } } },
            { entity_number: row * 3 + 3, name: 'assembling-machine-2', position: { x, y: 3.5 }, recipe: 'iron-gear-wheel' },
        ];
    }).flat();
    const enableLines = (container: HTMLElement) => [...container.querySelectorAll('[data-note="circuit:enable"]')];

    it('says once how many inserters lost their circuit condition, where the first of their notes stood', () => {
        const pasted = workerAnswerOfEntities(enabledRows(5, [0, 2]));
        expect(pasted.notes.filter(note => note.code === 'circuit:enable')).toHaveLength(5);
        const { container } = show(<BlueprintNotes pasted={pasted} />);
        const lines = enableLines(container);
        expect(lines).toHaveLength(1);
        expect(lines[0].textContent).toBe('Dropped the circuit conditions from 5 inserters upon import. The generated clock controls them.');
        // one inserter icon, with its quality badge
        expect([...lines[0].querySelectorAll('img')].map(icon => icon.getAttribute('alt'))).toEqual(['inserter', '']);
        // the engine's notes: circuit 2, spoiled 2, circuit 5, circuit 8, spoiled 8, circuit 11, circuit 14
        expect(pasted.notes.map(note => note.code)).toEqual(['circuit:enable', 'inserter:spoiled-first', 'circuit:enable', 'circuit:enable',
            'inserter:spoiled-first', 'circuit:enable', 'circuit:enable']);
        expect([...container.querySelectorAll('[data-note]')].map(line => line.getAttribute('data-note')))
            .toEqual(['circuit:enable', 'inserter:spoiled-first', 'inserter:spoiled-first']);
    });

    it('shows a plain inserter icon when the inserters differ in type', () => {
        const rows = enabledRows(3).map(entity => entity.entity_number === 2 ? { ...entity, name: 'fast-inserter' } : entity);
        const { container } = show(<BlueprintNotes pasted={workerAnswerOfEntities(rows)} />);
        const lines = enableLines(container);
        expect(lines).toHaveLength(1);
        expect(lines[0].textContent).toBe('Dropped the circuit conditions from 3 inserters upon import. The generated clock controls them.');
        expect([...lines[0].querySelectorAll('img')].map(icon => icon.getAttribute('alt'))[0]).toBe('inserter');
        expect(lines[0].querySelector('img[alt="fast-inserter"]')).toBeNull();
    });

    it('says it in the singular for one inserter', () => {
        const { container } = show(<BlueprintNotes pasted={workerAnswerOfEntities(enabledRows(1))} />);
        expect(enableLines(container).map(line => line.textContent))
            .toEqual(['Dropped the circuit condition from 1 inserter upon import. The generated clock controls it.']);
    });
});

describe('the Paste from Factorio guide', () => {
    it('says how to copy a blueprint, and leads to no mod', () => {
        show(<PasteFromFactorioDialog prompt={null} prompt_id={0} onSubmit={vi.fn()} onClose={vi.fn()} />);
        const dialog = screen.getByRole('dialog');
        const text = dialog.textContent ?? '';
        for (const step of BLUEPRINT_COPY_STEPS) expect(text).toContain(step);
        expect(text).not.toContain('Sidecar');
        // case-sensitive: the copy step "click Export to string" stays
        expect(text).not.toContain('export');
        expect(screen.queryByRole('link')).toBeNull();
    });

    it('sends a blueprint pasted into its box at once', async () => {
        const onSubmit = vi.fn();
        const { user } = show(<PasteFromFactorioDialog prompt={null} prompt_id={0} onSubmit={onSubmit} onClose={vi.fn()} />);
        await user.click(screen.getByRole('textbox'));
        await user.paste('0eNqblueprint');
        expect(onSubmit).toHaveBeenCalledWith('0eNqblueprint');
    });
});

it('steps crafting speed by one tenth and commits the paste override (12)', async () => {
    const pasted = settledMadeBuild({ selection: [100, 105, 110] });
    const onOverride = vi.fn();
    const { user } = show(<BlueprintMachineValues pasted={pasted} machines={pasted.machines} onOverride={onOverride} />);
    const speed = screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Speed, Machine 5' });
    const initial = Number(speed.value);
    await user.click(speed);
    await user.keyboard('{ArrowUp}');
    expect(onOverride).toHaveBeenLastCalledWith(100, 'crafting_speed', expect.closeTo(initial + 0.1, 8));
});

it('commits a paste lane rate with Enter (13)', async () => {
    const question = exportQuestion(14, 1, 1);
    const onAnswer = vi.fn();
    const { user, container } = draw(pastedOf({ questions: [question] }), { onAnswer });
    const input = within(row(container, question.key)!).getByRole('spinbutton');
    await user.type(input, '2.5');
    expect(onAnswer).not.toHaveBeenCalled();
    await user.keyboard('{Enter}');
    expect(onAnswer).toHaveBeenLastCalledWith(question.key, '2.5');
});

it('names the confirmation choices for the lane sharing question (15)', async () => {
    const question = sharingQuestion(38, 2);
    const onAnswer = vi.fn();
    const { user, container } = draw(pastedOf({ questions: [question] }), { onAnswer });
    const group = within(row(container, question.key)!).getByRole('radiogroup', { name: /share|copies/i });
    await user.click(within(group).getByRole('radio', { name: /each copy/i }));
    expect(onAnswer).toHaveBeenLastCalledWith(question.key, 'per_copy');
});

describe('non-blocking questions with a default answer', () => {
    it('preselects drains on an output-end question without marking it answered, and keeps the row editable after choosing shut', async () => {
        const question = outputEndQuestion(14, 1);
        const onAnswer = vi.fn();
        const { user, container, again } = draw(pastedOf({ questions: [question] }), { onAnswer });
        const q_row = row(container, question.key)!;
        expect(q_row).not.toBeNull();
        expect(q_row.getAttribute('data-answered')).toBeNull();
        const group = within(q_row).getByRole('radiogroup', { name: /underground entrance/i });
        const drain_radio = within(group).getByRole<HTMLInputElement>('radio', { name: /drains/i });
        const shut_radio = within(group).getByRole<HTMLInputElement>('radio', { name: /stops here/i });
        expect(drain_radio.checked).toBe(true);
        expect(shut_radio.checked).toBe(false);

        await user.click(shut_radio);
        expect(onAnswer).toHaveBeenLastCalledWith(question.key, 'shut');

        // After the import accepts the answer and drops the question from pasted.questions, the row remains editable
        again(pastedOf({ questions: [] }), { [question.key]: 'shut' });
        const answered_row = row(container, question.key)!;
        expect(answered_row).not.toBeNull();
        expect(answered_row.getAttribute('data-answered')).toBe('');
        const answered_group = within(answered_row).getByRole('radiogroup', { name: /underground entrance/i });
        expect(within(answered_group).getByRole<HTMLInputElement>('radio', { name: /stops here/i }).checked).toBe(true);
        await user.click(within(answered_group).getByRole('radio', { name: /drains/i }));
        expect(onAnswer).toHaveBeenLastCalledWith(question.key, 'drain');
    });

    it('supports default_answer on the shared question model (e.g. a lane-sharing question with a default)', () => {
        const question: ImportQuestion = { ...sharingQuestion(38, 2), default_answer: 'shared' };
        const { container } = draw(pastedOf({ questions: [question] }));
        const q_row = row(container, question.key)!;
        expect(q_row.getAttribute('data-answered')).toBeNull();
        const group = within(q_row).getByRole('radiogroup', { name: /share|copies/i });
        expect(within(group).getByRole<HTMLInputElement>('radio', { name: /one belt/i }).checked).toBe(true);
    });
});

describe('setting both lanes of an unfed input belt to the same item with quality', () => {
    const GAME = JSON.parse(factorioData) as FactorioData;
    const RESEARCH = JSON.parse(researchJson);
    const UNCOMMON_COAL = fixtureItem('coal', 'uncommon');
    const UNCOMMON_IRON = fixtureItem('iron-plate', 'uncommon');
    const UNCOMMON_GRENADE = fixtureItem('grenade', 'uncommon');
    beforeAll(() => FactorioDataService.initialize(GAME));
    installBrowserSimulatorForTests(installRunBackend);

    // Minimal mock blueprint: one uncommon-grenade assembler taking from an unfed turbo belt (coal + iron-plate)
    // and dropping onto a side-loaded turbo output belt that drains at the blueprint edge.
    const grenade_mock = encodeBlueprintFileBrowser({
        blueprint: {
            item: 'blueprint',
            label: 'minimal uncommon grenade lanes',
            version: 562954250027018,
            entities: [
                { entity_number: 1, name: 'turbo-transport-belt', position: { x: 0.5, y: 0.5 }, direction: 8 },
                { entity_number: 2, name: 'turbo-transport-belt', position: { x: 0.5, y: 1.5 }, direction: 8 },
                { entity_number: 3, name: 'stack-inserter', quality: 'legendary', position: { x: 1.5, y: 0.5 }, direction: 12 },
                { entity_number: 4, name: 'assembling-machine-3', position: { x: 3.5, y: 0.5 }, recipe: 'grenade', recipe_quality: 'uncommon' },
                { entity_number: 5, name: 'stack-inserter', quality: 'legendary', position: { x: 5.5, y: 0.5 }, direction: 12 },
                { entity_number: 6, name: 'turbo-transport-belt', position: { x: 6.5, y: 0.5 }, direction: 8 },
                { entity_number: 7, name: 'turbo-transport-belt', position: { x: 5.5, y: 1.5 }, direction: 4 },
                { entity_number: 8, name: 'turbo-transport-belt', position: { x: 6.5, y: 1.5 }, direction: 4 },
                { entity_number: 9, name: 'turbo-transport-belt', position: { x: 7.5, y: 1.5 }, direction: 4 },
            ],
        },
    } as never);

    const importMock = (answers: Record<string, string | ReturnType<typeof fixtureItem> | null>) => {
        const outcome = importBlueprint(grenade_mock, { research: RESEARCH, answers }, GAME);
        if (outcome.kind !== 'build') throw new Error(`import failed: ${JSON.stringify(outcome)}`);
        return { ...outcome, guidance: Option.none, suggested_target: outcome.suggested_target ? Option.some(outcome.suggested_target) : Option.none } as unknown as PastedBlueprint;
    };

    it.each([
        ['lane 1 first', 1, 2],
        ['lane 2 first', 2, 1],
    ] as const)('allows setting both lanes to uncommon coal (%s), preserves format-2 round trip, and supports form edits afterwards', async (_, first_lane, other_lane) => {
        const answers: Record<string, string | ReturnType<typeof fixtureItem> | null> = {};
        const first_key = `lane-item:1:${first_lane}`;
        const other_key = `lane-item:1:${other_lane}`;
        const onAnswer = vi.fn((key: string, value: string | ReturnType<typeof fixtureItem> | null) => {
            answers[key] = value;
        });

        const initial = importMock(answers);
        expect(initial.questions.map(q => q.key)).toEqual(['lane-item:1:1', 'lane-item:1:2']);
        const { container, user, rerender } = show(
            <BlueprintImportPanel pasted={initial} profiles={PROFILES} profile_id="none" onProfileChange={() => {}}
                answers={{ ...answers }} onAnswer={onAnswer} item_names={['coal', 'iron-plate', 'grenade']} />,
            { names: GAME.names },
        );

        // Answer the first lane with uncommon coal -> engine infers the other lane as uncommon iron plate
        await user.click(within(row(container, first_key)!).getByRole('button', { name: 'Uncommon coal' }));
        expect(answers[first_key]).toEqual(UNCOMMON_COAL);
        const split_pasted = importMock(answers);
        expect(split_pasted.questions).toEqual([]);
        expect(split_pasted.belts[0].lanes.map(l => l.ingredient)).toEqual(
            first_lane === 1 ? [UNCOMMON_COAL, UNCOMMON_IRON] : [UNCOMMON_IRON, UNCOMMON_COAL],
        );

        rerender(
            <BlueprintImportPanel pasted={split_pasted} profiles={PROFILES} profile_id="none" onProfileChange={() => {}}
                answers={{ ...answers }} onAnswer={onAnswer} item_names={['coal', 'iron-plate', 'grenade']} />,
        );

        // Inferred sibling row stays visible with uncommon iron plate preselected and not marked Answered
        const sibling_row = row(container, other_key);
        expect(sibling_row).not.toBeNull();
        expect(sibling_row!.getAttribute('data-answered')).toBeNull();
        expect(sibling_row!.textContent).not.toContain('Answered');
        expect(within(sibling_row!).getByRole('button', { name: 'Uncommon iron plate' }).getAttribute('aria-pressed')).toBe('true');

        // Layout popover also keeps the inferred sibling editable with both candidates
        fireEvent.click(within(container).getByRole('button', { name: 'Belt 1' }));
        const popover_lane = container.querySelector<HTMLElement>(`[data-lane-editor="${other_lane}"]`)!;
        expect(within(popover_lane).getByRole('button', { name: `Uncommon iron plate for lane ${other_lane}` }).getAttribute('aria-pressed')).toBe('true');

        // Pick uncommon coal on the inferred sibling lane -> dispatches lane-item:1:<other>
        await user.click(within(popover_lane).getByRole('button', { name: `Uncommon coal for lane ${other_lane}` }));
        expect(answers[other_key]).toEqual(UNCOMMON_COAL);

        // Re-import yields both lanes as uncommon coal, survives format-2 export/reload, and keeps output_lines
        const both_coal = importMock(answers);
        expect(both_coal.questions).toEqual([]);
        expect(both_coal.belts[0].lanes.map(l => l.ingredient)).toEqual([UNCOMMON_COAL, UNCOMMON_COAL]);
        expect(both_coal.output_lines).not.toBeNull();

        const config: Config = {
            machines: both_coal.machines,
            inserters: both_coal.inserters,
            belts: both_coal.belts,
            chests: both_coal.chests,
            output_lines: both_coal.output_lines!,
            setpoint: { item: UNCOMMON_GRENADE, items_per_second: 0.1, copies: 1 },
        };
        const form = configToFormData(config);
        const reloaded = ConfigSchema.parse(formDataToConfig(readSavedConfig(serializeConfig(form))!));
        expect(reloaded.belts[0].lanes.map(l => l.ingredient)).toEqual([UNCOMMON_COAL, UNCOMMON_COAL]);
        expect(reloaded.output_lines).toEqual(both_coal.output_lines);

        // Editing lane 2 in the form afterwards preserves output_lines, pickup capture and other fields
        const edited_form = updateBelt(form, 0, {
            lanes: [form.belts[0].lanes[0], { ...form.belts[0].lanes[1], ingredient: UNCOMMON_IRON }],
        });
        const edited_config = ConfigSchema.parse(formDataToConfig(edited_form));
        expect(edited_config.belts[0].lanes.map(l => l.ingredient)).toEqual([UNCOMMON_COAL, UNCOMMON_IRON]);
        expect(edited_config.output_lines).toEqual(both_coal.output_lines);
        expect(edited_config.inserters).toEqual(config.inserters);
        // Check only accepts the edited configuration
        expect(() => validateConfig(edited_config)).not.toThrow();
    });
});
