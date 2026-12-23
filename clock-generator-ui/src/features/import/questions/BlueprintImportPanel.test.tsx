// @vitest-environment happy-dom
import { itemRef as fixtureItem, Option } from "clock-generator/light";
import { fireEvent, within, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { encodeBlueprintFileBrowser, importBlueprint, installRunBackend, validateConfig, FactorioDataService, ConfigSchema, type Config, type FactorioData, type ImportQuestion } from 'clock-generator/browser';
import { configToFormData, formDataToConfig } from '@/utils/configForm/configMapping';
import { updateBelt } from '@/features/configuration/editor';
import { readSavedConfig, serializeConfig } from '@/features/configuration/build/savedBuild';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import researchJson from 'clock-generator/test-data/import/parts/all-research.json?raw';
import { show } from '@/test/fixtures';
import { installBrowserSimulatorForTests } from '@/test/browserSimulator';
import type { PastedBlueprint } from '@/worker/types';
import type { ComponentProps } from 'react';
import { BlueprintImportPanel as Panel, BlueprintNotes } from './BlueprintImportPanel';
import { ImportProvider, useImportActions, useImportState, type ImportPanelActions, type ImportPanelState } from '@/features/import';
import { BlueprintMachineValues } from '../preview/ImportChoices';
import { settledMadeBuild, workerAnswerOfEntities } from '@/test/madeBuild';
import { BLUEPRINT_COPY_STEPS } from '@/utils/blueprintPaste';
import { PasteFromFactorioDialog } from '../PasteFromFactorioDialog';
import type { RouteCamera } from '@/utils/layoutRouteCamera';

/** A camera a test can pin: the view then frames a belt at the origin, one tile to 24 pixels, so a click lands on a known tile */
const framing: { camera: RouteCamera | null } = { camera: null };
vi.mock('@/utils/layoutRouteCamera', async original => {
    const actual = await original<typeof import('@/utils/layoutRouteCamera')>();
    return { ...actual, frameStretchOf: (...args: Parameters<typeof actual.frameStretchOf>) => framing.camera ?? actual.frameStretchOf(...args) };
});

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
            left_out_drills: [],
        },
    } as unknown as PastedBlueprint;
}

const LANES = (places: [number, number] = [1, 2]) => [laneQuestion(14, places[0], 1), laneQuestion(14, places[0], 2), laneQuestion(38, places[1], 1), laneQuestion(38, places[1], 2)];

it('draws the proof numbered unit of a plan on the whole paste, without a question', () => {
    const pasted = pastedOf({ places: [7, 9], written: true });
    pasted.machines[0].id = 25;
    const { container } = show(<BlueprintImportPanel pasted={pasted} profiles={PROFILES} profile_id="none" onProfileChange={() => {}}
        answers={{}} onAnswer={() => {}} item_names={ITEMS} unit_outline={{
            of: new Map([['machine:25', 3]]), twins: new Map(), count: 1,
            frames: [{ unit: 3, kept: null, label: 'Group 3: a different near lane' }], named_belts: new Set([1]),
            belt_label: 'Belt 1: filled from chests, no group takes from it',
        }} />);
    expect(within(container).getByRole('application', { name: 'The layout of the build' })).toBeDefined();
    expect(container.querySelector('[data-unit-frame="3"]')).not.toBeNull();
});

type ImportProps = Pick<ComponentProps<typeof BlueprintImportPanel>, 'answers' | 'onAnswer'>;

/** The panel under its provider, from one flat list of what a test sets */
function BlueprintImportPanel({ settings, footer, narrow, short, onProfileChange, onAnswer, onClearAnswer, onStaleAnswers, onFilterEdit, onSelectUnits, onSelectProduct, onRateDraftsChange, ...state }:
    ImportPanelState & ImportPanelActions & ComponentProps<typeof Panel>) {
    return <ImportProvider state={state} actions={{ onProfileChange, onAnswer, onClearAnswer, onStaleAnswers, onFilterEdit, onSelectUnits, onSelectProduct, onRateDraftsChange }}>
        <Panel settings={settings} footer={footer} narrow={narrow} short={short} />
    </ImportProvider>;
}

it('sends an answer only to the current profile after the import changes', () => {
    const previous = vi.fn(), current = vi.fn();
    function Answer() {
        const { profile_id } = useImportState();
        const { onAnswer } = useImportActions();
        return <button onClick={() => onAnswer('profile', profile_id)}>Answer</button>;
    }
    const form = (profile_id: string, onAnswer: ImportPanelActions['onAnswer']) =>
        <ImportProvider state={{ pasted: pastedOf(), profiles: PROFILES, profile_id, answers: {}, item_names: ITEMS }}
            actions={{ onProfileChange: vi.fn(), onAnswer }}><Answer /></ImportProvider>;
    const { rerender } = show(form('old', previous));
    rerender(form('new', current));
    fireEvent.click(screen.getByRole('button', { name: 'Answer' }));
    expect(current).toHaveBeenCalledWith('profile', 'new');
    expect(previous).not.toHaveBeenCalled();
});

function draw(pasted: PastedBlueprint, props: Partial<ImportProps> = {}) {
    const onAnswer = props.onAnswer ?? vi.fn();
    const shown = show(<BlueprintImportPanel pasted={pasted} profiles={PROFILES} profile_id="none" onProfileChange={() => {}} answers={props.answers ?? {}} onAnswer={onAnswer} item_names={ITEMS} />);
    const again = (next: PastedBlueprint, answers: ImportProps['answers'] = props.answers ?? {}) =>
        shown.rerender(<BlueprintImportPanel pasted={next} profiles={PROFILES} profile_id="none" onProfileChange={() => {}} answers={answers} onAnswer={onAnswer} item_names={ITEMS} />);
    return { ...shown, onAnswer, again };
}
const row = (container: HTMLElement, key: string) => container.querySelector<HTMLElement>(`[data-question="${key}"]`);
const view = (container: HTMLElement) => container.querySelector<HTMLElement>('[role="application"][aria-label="The layout of the build"]');
/** Picks the subject named `name` on the drawing by its keyboard: the arrow keys move the ring until it is on it, Enter opens it */
function pickOnDrawing(container: HTMLElement, name: string) {
    const diagram = view(container)!;
    const focused = () => container.querySelector('[data-route-focus]')?.textContent ?? '';
    for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].flatMap(key => Array<string>(6).fill(key))) {
        if (focused().startsWith(name)) break;
        fireEvent.keyDown(diagram, { key });
    }
    expect(focused()).toMatch(new RegExp(`^${name}\\b`));
    fireEvent.keyDown(diagram, { key: 'Enter' });
}
/** The labels the drawing's focus moves through from its first subject, by the arrow keys */
function focusLabelsOf(container: HTMLElement) {
    const diagram = view(container)!;
    const seen = new Set<string>();
    for (const key of ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].flatMap(key => Array<string>(8).fill(key))) {
        fireEvent.keyDown(diagram, { key });
        seen.add(container.querySelector('[data-route-focus]')?.textContent ?? '');
    }
    return [...seen].filter(Boolean).sort();
}
/** The question below the picture */
const question = () => screen.getByRole('region', { name: 'Question' });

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
    it('draws the paste for ground inserters even without questions', () => {
        const ground_inserters = [
            { entity_number: 8, name: 'stack-inserter', end: 'drop', chained: true,
                position: { x: 5.5, y: -0.5 }, pickup: { x: 4.5, y: -0.5 }, drop: { x: 6.7, y: -0.5 } },
        ] as const;
        const { container } = show(<BlueprintImportPanel pasted={pastedOf()} ground_inserters={ground_inserters}
            profiles={PROFILES} profile_id="none" onProfileChange={() => {}} answers={{}} onAnswer={() => {}} item_names={ITEMS} />);
        expect(view(container)).not.toBeNull();
    });

    it('names each belt the questions are about by its number, on the drawing and in the editor', () => {
        const { container } = draw(pastedOf({ questions: LANES() }));
        expect(within(question()).getByRole('heading', { name: 'Belt 1' })).toBeDefined();
        expect(row(container, 'lane-item:14:1')!.getAttribute('aria-label')).toMatch(/^Belt 1, south, lane 1,/);
        pickOnDrawing(container, 'Belt 2');
        expect(within(question()).getByRole('heading', { name: 'Belt 2' })).toBeDefined();
        expect(row(container, 'lane-item:38:2')!.getAttribute('aria-label')).toMatch(/^Belt 2, south, lane 2,/);
    });

    it('marks the half of the belt whose field has the focus, and moves nothing else', () => {
        const { container } = draw(pastedOf({ questions: LANES() }));
        fireEvent.focus(within(row(container, 'lane-item:14:2')!).getByRole('button', { name: 'inserter' }));
        expect(container.querySelector('[data-route-lane]')?.getAttribute('data-route-lane')).toBe('2');
        expect(within(question()).getByRole('heading', { name: 'Belt 1' })).toBeDefined();
    });

    it('opens the sharing of a belt as its own part, linked from the belt\'s items', async () => {
        const { container, user } = draw(pastedOf({ questions: [laneQuestion(38, 2, 1), sharingQuestion(38, 2)] }));
        const parts = within(question()).getByRole('navigation', { name: 'Parts of belt 2' });
        await user.click(within(parts).getByRole('button', { name: /^Sharing/ }));
        expect(within(row(container, 'lane-sharing:38')!).getAllByRole('radio')).toHaveLength(2);
        expect(row(container, 'lane-item:38:1')).toBeNull();
    });

    it('calls onAnswer with the key of the lane, and the answer shows on its row once the import accepts it', async () => {
        const onAnswer = vi.fn();
        const { container, user, again } = draw(pastedOf({ questions: LANES() }), { onAnswer });
        await user.click(within(row(container, 'lane-item:14:1')!).getByRole('button', { name: 'inserter' }));
        expect(onAnswer).toHaveBeenCalledWith('lane-item:14:1', fixtureItem('inserter'));
        again(pastedOf({ questions: LANES().slice(1) }), { 'lane-item:14:1': fixtureItem("inserter") });
        expect(within(row(container, 'lane-item:14:1')!).getByRole('button', { name: /^inserter, selected/ }).getAttribute('aria-pressed')).toBe('true');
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

    it('keeps an answered lane and the lane it filled changeable after the section changes, and answers neither', () => {
        const under = (units: number[], pasted: PastedBlueprint): PastedBlueprint => ({ ...pasted, selection: { units, parts: [1], lanes: [] } } as PastedBlueprint);
        const { container, onAnswer, again } = draw(under([1], pastedOf({ questions: [laneQuestion(14, 1, 1), laneQuestion(14, 1, 2)] })));
        const filled = under([2], pastedOf({ written: true, questions: [laneQuestion(38, 2, 1)] }));
        filled.layout.lines[0] = { ...filled.layout.lines[0], filled_lanes: [2] };
        again(filled, { 'lane-item:14:1': fixtureItem('inserter') });
        pickOnDrawing(container, 'Belt 1');
        expect(row(container, 'lane-item:14:1')!.getAttribute('data-answered')).toBe('');
        const lane2 = row(container, 'lane-item:14:2')!;
        expect(lane2.getAttribute('data-answered')).toBeNull();
        expect(within(lane2).getAllByRole('button').length).toBeGreaterThan(0);
        expect(onAnswer).not.toHaveBeenCalled();
    });

    it('keeps a lane fixed after the section changes where the import did not fill it from an answer', () => {
        const under = (units: number[], pasted: PastedBlueprint): PastedBlueprint => ({ ...pasted, selection: { units, parts: [1], lanes: [] } } as PastedBlueprint);
        const { container, again } = draw(under([1], pastedOf({ questions: [laneQuestion(14, 1, 1), laneQuestion(14, 1, 2)] })));
        again(under([2], pastedOf({ written: true, questions: [laneQuestion(38, 2, 1)] })), { 'lane-item:14:1': fixtureItem('inserter') });
        pickOnDrawing(container, 'Belt 1');
        expect(row(container, 'lane-item:14:2')).toBeNull();
        expect(within(question()).getByRole('group', { name: /lane 2, screen left/ }).getAttribute('aria-label')).toBe('Belt 1, south, lane 2, screen left, transport-belt, fixed');
    });

    it('keeps a fixed (never-asked or drop-fed) lane read-only with no row', () => {
        const fixed = pastedOf({ written: true, questions: [] });
        fixed.layout.lines[0] = { ...fixed.layout.lines[0], drop_fed_lanes: [2] };
        const { container, again } = draw(pastedOf({ questions: [laneQuestion(14, 1, 1), laneQuestion(14, 1, 2)] }));
        again(fixed, { 'lane-item:14:1': fixtureItem('inserter') });
        expect(row(container, 'lane-item:14:1')).not.toBeNull();
        expect(row(container, 'lane-item:14:2')).toBeNull();
        const lane2 = within(question()).getByRole('group', { name: /lane 2, screen left/ });
        expect(lane2.textContent).toContain('transport-belt');
        expect(lane2.textContent).toContain('Fixed');
        expect(within(lane2).queryByRole('button')).toBeNull();
        expect(within(lane2).queryByRole('combobox')).toBeNull();
    });

    it('does not remount the drawing for an answer', async () => {
        const { container, user, again } = draw(pastedOf({ questions: LANES() }));
        const before = view(container);
        await user.click(within(row(container, 'lane-item:14:1')!).getByRole('button', { name: 'inserter' }));
        again(pastedOf({ questions: LANES().slice(1) }), { 'lane-item:14:1': fixtureItem("inserter") });
        expect(view(container)).toBe(before);
    });

    it('opens on a build whose only question is a drill question, and keeps the drill editable once answered', () => {
        const { container, again } = draw(pastedOf({ drill: true, questions: [drillQuestion()] }));
        expect(view(container)).not.toBeNull();
        expect(within(question()).getByRole('heading', { name: 'Drill 2' })).toBeDefined();
        expect(row(container, 'drill-ore:300')).not.toBeNull();
        again(pastedOf({ drill: true, questions: [] }), { 'drill-ore:300': fixtureItem("iron-ore") });
        expect(row(container, 'drill-ore:300')!.getAttribute('data-answered')).toBe('');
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
        await user.type(input, '16/7');
        await user.tab();
        expect(onAnswer).toHaveBeenCalledExactlyOnceWith('lane-export:14:1', String(16 / 7));
    });

    it('keeps an answered row, marked answered with its value, after the import is asked again and has dropped its question', () => {
        const { container, again } = draw(pastedOf({ questions: [laneQuestion(14, 1, 1), exportQuestion(14, 1, 1)] }));
        // the rate stays only while its lane's item stands, so the item is answered with it
        again(pastedOf({ questions: [] }), { 'lane-item:14:1': fixtureItem('iron-plate'), 'lane-export:14:1': '40' });
        fireEvent.click(within(question()).getByRole('button', { name: /^Export rates/ }));
        const answered = row(container, 'lane-export:14:1')!;
        expect(answered.getAttribute('data-answered')).toBe('');
        expect(answered.textContent).toContain('Answered');
        expect(field(container, 'lane-export:14:1').value).toContain('40');
    });

    it('is answered under the key of the rate question, not of the lane\'s item, from the belt\'s Export rates', async () => {
        const onAnswer = vi.fn();
        const { container, user } = draw(pastedOf({ questions: [laneQuestion(14, 1, 1), exportQuestion(14, 1, 1)] }), { onAnswer });
        await user.click(within(question()).getByRole('button', { name: /^Export rates/ }));
        await user.type(field(container, 'lane-export:14:1'), '16/7');
        await user.tab();
        expect(onAnswer).toHaveBeenCalledExactlyOnceWith('lane-export:14:1', String(16 / 7));
    });

    it('refuses an invalid rate with the setpoint message, keeps it to edit, and keeps it across a move', async () => {
        const onAnswer = vi.fn();
        const onRateDraftsChange = vi.fn();
        const { container, user } = show(<BlueprintImportPanel pasted={pastedOf({ questions: [laneQuestion(14, 1, 1), exportQuestion(14, 1, 1)] })} profiles={PROFILES} profile_id="none"
            onProfileChange={() => {}} answers={{}} onAnswer={onAnswer} item_names={ITEMS} onRateDraftsChange={onRateDraftsChange} />);
        await user.click(within(question()).getByRole('button', { name: /^Export rates/ }));
        const input = field(container, 'lane-export:14:1');
        await user.type(input, '1/0');
        await user.tab();
        const message = within(row(container, 'lane-export:14:1')!).getByText('Denominator must be more than 0.');
        expect(input.getAttribute('aria-describedby')).toBe(message.id);
        expect(onAnswer).not.toHaveBeenCalled();
        // the entry survives a visit elsewhere
        await user.click(within(question()).getByRole('button', { name: /^Items/ }));
        await user.click(within(question()).getByRole('button', { name: /^Export rates/ }));
        expect(field(container, 'lane-export:14:1').value).toBe('1/0');
        await user.clear(field(container, 'lane-export:14:1'));
        await user.paste('1/9007199254740991');
        await user.tab();
        expect(onAnswer).toHaveBeenCalledExactlyOnceWith('lane-export:14:1', String(1 / Number.MAX_SAFE_INTEGER));
    });
});

describe('a paste cut into parts', () => {
    const NAMES = { item: { 'advanced-circuit': 'Advanced circuit', 'chemical-science-pack': 'Chemical science pack' }, recipe: { 'advanced-circuit': 'Advanced circuit', 'chemical-science-pack': 'Chemical science pack' } };
    const whole = settledMadeBuild();
    const cut = settledMadeBuild({ selection: [100, 105, 110] });
    function drawParts(pasted: PastedBlueprint, props: { unit_outline?: Parameters<typeof BlueprintImportPanel>[0]['unit_outline'] } = {}) {
        const onSelectUnits = vi.fn();
        const shown = show(<BlueprintImportPanel pasted={pasted} profiles={PROFILES} profile_id="none" onProfileChange={() => {}} answers={{}} onAnswer={() => {}} item_names={ITEMS}
            onSelectUnits={onSelectUnits} {...props} />, { names: NAMES });
        return { ...shown, onSelectUnits };
    }

    const sectionRadio = (container: HTMLElement, name: RegExp) => within(within(container).getByRole('radiogroup', { name: 'Section to clock' })).getByRole<HTMLInputElement>('radio', { name });

    it('draws the whole paste at every selection, its sections the subjects of the drawing, and names the parts in the picker', () => {
        for (const pasted of [whole, cut]) {
            const { container, unmount } = drawParts(pasted);
            expect(focusLabelsOf(container)).toEqual(['Section 1', 'Section 2']);
            expect(sectionRadio(container, /^Section 1/)).toBeDefined();
            expect(sectionRadio(container, /^Section 2/)).toBeDefined();
            unmount();
        }
        expect(sectionRadio(drawParts(cut).container, /^Section 2/).checked).toBe(true);
    });

    it('uses the whole machine number on the drawing and in the rows, and the entity number for edits', async () => {
        const onOverride = vi.fn();
        const { container, user } = show(<BlueprintMachineValues pasted={cut} machines={cut.machines} onOverride={onOverride} />);
        const rows = [...container.querySelectorAll('[data-machine-values]')];
        expect(rows.map(row => row.querySelector('p')!.textContent)).toEqual(['Machine 5', 'Machine 6', 'Machine 7']);
        // with no section to pick, the drawing's subjects are its machines, named by the whole paste's numbers
        const drawn = show(<BlueprintImportPanel pasted={cut} profiles={PROFILES} profile_id="none" onProfileChange={() => {}} answers={{}} onAnswer={() => {}} item_names={ITEMS} />, { names: NAMES });
        const labels = focusLabelsOf(drawn.container);
        for (const row of rows) expect(labels).toContain(row.querySelector('p')!.textContent);
        const speed = within(container).getByRole('spinbutton', { name: 'Speed, Machine 5' });
        await user.clear(speed);
        await user.type(speed, '9');
        await user.tab();
        expect(onOverride).toHaveBeenLastCalledWith(100, 'crafting_speed', 9);
    });

    it('keeps an invalid supply entry across leaving the scope, and counts it as a rate entry that keeps Import off', async () => {
        const onRateDraftsChange = vi.fn();
        const { container, user } = show(<BlueprintImportPanel pasted={cut} profiles={PROFILES} profile_id="none" onProfileChange={() => {}} answers={{}} onAnswer={() => {}}
            item_names={ITEMS} onSelectUnits={() => {}} onRateDraftsChange={onRateDraftsChange} />, { names: NAMES });
        const lane = cut.selection!.lanes.find(row => row.role === 'takes' && row.supply_key !== undefined)!;
        const supply = () => within(container).getByRole<HTMLInputElement>('spinbutton', { name: `Supply of Belt ${lane.place}, lane ${lane.lane}` });
        await user.clear(supply());
        await user.type(supply(), '1/0');
        await user.tab();
        expect(onRateDraftsChange).toHaveBeenLastCalledWith(1);
        // away from the scope the field is gone; back at it the entry is as typed, and still counted
        await user.click(within(container).getByRole('button', { name: 'Import settings' }));
        expect(within(container).queryByRole('spinbutton', { name: `Supply of Belt ${lane.place}, lane ${lane.lane}` })).toBeNull();
        await user.click(within(container).getByRole('button', { name: 'Import settings' }));
        expect(supply().value).toBe('1/0');
        expect(onRateDraftsChange).toHaveBeenLastCalledWith(1);
    });

    it('offers the change of the section to clock inside Import settings', async () => {
        const { user } = drawParts(cut);
        await user.click(screen.getByRole('button', { name: 'Import settings' }));
        const change = screen.getAllByRole('button', { name: 'Change the section to clock' });
        expect(change).toHaveLength(1);
        await user.click(change[0]);
        expect(screen.getByRole('radiogroup', { name: 'Section to clock' })).toBeDefined();
    });

    it('reviews the section to clock and the lanes where it is cut', async () => {
        const { container, user } = drawParts(cut);
        await user.click(screen.getByRole('button', { name: 'Review all' }));
        expect(container.querySelector('[data-review-summary="Scope"]')?.textContent).toMatch(/Section 2/);
        const lane = cut.selection!.lanes[0];
        expect(container.querySelector('[data-review-summary="Cuts"]')?.textContent).toContain(`${lane.role === 'takes' ? 'takes from' : 'drops on'} Belt ${lane.place}, lane ${lane.lane}`);
        await user.click(screen.getByRole('button', { name: 'Edit Scope' }));
        expect(screen.getByRole('radiogroup', { name: 'Section to clock' })).toBeDefined();
    });

    it('picks the section that is chosen on the drawing, and keeps the pick on the picked section', () => {
        const { container, onSelectUnits } = drawParts(whole);
        pickOnDrawing(container, 'Section 2');
        expect(onSelectUnits).toHaveBeenLastCalledWith([100, 105, 110]);
        pickOnDrawing(container, 'Section 1');
        expect(onSelectUnits).toHaveBeenLastCalledWith([63, 68, 73, 78]);
        const picked = drawParts(cut);
        pickOnDrawing(picked.container, 'Section 2');
        expect(picked.onSelectUnits).not.toHaveBeenCalled();
    });

    it('draws the outlines of a plan, which carry cut rows, on the whole ids of the machines of those units', () => {
        const outline = { of: new Map([['machine:1', 1], ['machine:2', 2], ['machine:3', 3]]), twins: new Map(), count: 3,
            frames: [1, 2, 3].map(unit => ({ unit, kept: unit === 1 ? true : false, label: `Unit ${unit}` })) };
        const { container } = drawParts(cut, { unit_outline: outline });
        const frames = [...container.querySelectorAll('[data-unit-frame]')];
        expect(frames).toHaveLength(3);
        expect(frames.map(frame => frame.textContent)).toEqual(['Unit 1', 'Unit 2', 'Unit 3']);
        expect(frames[0].getAttribute('data-kept')).toBe('true');
    });

    describe('with a box', () => {
        it('is offered in the tool strip with the picker, and a box over the drawing takes its whole units and says what is taken, live and after', () => {
            const onSelectUnits = vi.fn();
            const drawn_panel = show(<BlueprintImportPanel pasted={whole} profiles={PROFILES} profile_id="none" onProfileChange={() => {}} answers={{}} onAnswer={() => {}} item_names={ITEMS} onSelectUnits={onSelectUnits} />, { names: NAMES });
            const surface = view(drawn_panel.container)!.querySelector('[data-route-surface]')!;
            fireEvent.click(within(drawn_panel.container).getByRole('button', { name: 'Draw a box' }));
            fireEvent.pointerDown(surface, { clientX: -100000, clientY: -100000, pointerId: 3, button: 0 });
            fireEvent.pointerMove(surface, { clientX: 100000, clientY: 100000, pointerId: 3, button: 0 });
            const count = () => drawn_panel.container.querySelector('[data-box-count]')!.textContent;
            expect(count()).toBe('The selection takes 7 of 7 machines');
            expect(drawn_panel.container.querySelector('[data-box-count]')!.getAttribute('aria-live')).toBe('polite');
            expect(drawn_panel.container.querySelector('[data-layout-box]')).not.toBeNull();
            fireEvent.pointerUp(surface, { clientX: 100000, clientY: 100000, pointerId: 3, button: 0 });
            expect(onSelectUnits).toHaveBeenCalledWith([63, 68, 73, 78, 100, 105, 110]);
            expect(count()).toBe('');
            expect(drawn_panel.container.querySelector('[data-layout-box]')).toBeNull();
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

    /** The rows of the Not clocked list of Import settings */
    const notClocked = (container: HTMLElement) => [...container.querySelectorAll('[data-not-clocked]')].map(item => item.textContent);

    it('shows the layout and the machine that has no recipe among those not clocked, with no question and no plan', () => {
        const { container } = draw(workerAnswerOfEntities(NO_RECIPE));
        expect(notClocked(container)).toEqual(['Machine 3, not clocked: it has no recipe.']);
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
        expect(focusLabelsOf(container)).toEqual(['Section 1', 'Section 2']);
        expect(notClocked(container)).toEqual([expect.stringMatching(/not clocked: it has no recipe/)]);
        pickOnDrawing(container, 'Section 2');
        expect(onSelectUnits).toHaveBeenLastCalledWith([4]);
    });

    it('gives a recycler the import leaves out its recycler note as its one reason, in the list and in what is not read', () => {
        const { container } = draw(workerAnswerOfEntities([{ entity_number: 1, name: 'recycler', position: { x: 1, y: 2 } }]));
        expect(notClocked(container)).toEqual(['Machine 1, not clocked: its results go into nothing the site reads.']);
        expect(container.textContent).toContain('(its results go into nothing the site reads)');
        expect(container.textContent).not.toContain('it has no recipe');
    });

    it('names a machine whose recipe a wired circuit sets "not clocked" with its reason, and no "not read" in front of it', () => {
        const { container } = draw(workerAnswerOfEntities([
            { entity_number: 1, name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 }, recipe: 'copper-cable', control_behavior: { set_recipe: true } },
            { entity_number: 2, name: 'constant-combinator', position: { x: 1.5, y: 4.5 } },
        ], [[1, 1, 2, 1]]));
        expect(notClocked(container)).toEqual(['Machine 1, not clocked: a circuit wire sets its recipe, so the site cannot tell what it makes.']);
        expect(notClocked(container).join('')).not.toMatch(/not read/);
    });

    /** Drill 3 drops onto the belt 5, drill 2 onto the ground, and the ore of drill 6 is asked */
    const LEFT_OUT_DRILLS = [
        { entity_number: 1, name: 'assembling-machine-2', position: { x: 40.5, y: 1.5 }, recipe: 'iron-gear-wheel' },
        { entity_number: 4, name: 'assembling-machine-2', position: { x: 46.5, y: 1.5 } },
        { entity_number: 3, name: 'electric-mining-drill', position: { x: 1.5, y: 4.5 } },
        { entity_number: 5, name: 'transport-belt', position: { x: 1.5, y: 2.5 }, direction: 4 },
        { entity_number: 2, name: 'electric-mining-drill', position: { x: 20.5, y: 4.5 } },
        { entity_number: 6, name: 'electric-mining-drill', position: { x: 30.5, y: 4.5 } },
        { entity_number: 7, name: 'electric-furnace', position: { x: 30.5, y: 1.5 } },
    ];

    it('lists the drills the import leaves out below the machines that are not clocked, each with its reason', () => {
        const { container } = draw(workerAnswerOfEntities(LEFT_OUT_DRILLS));
        const list = container.querySelector('[aria-label="Left out drills"]');
        expect([...list?.querySelectorAll('li') ?? []].map(item => item.textContent)).toEqual([
            'Drill 2, left out: it drops into nothing the site reads.',
            'Drill 3, left out: it drops onto a belt, which the site does not take from a mining drill. The site assumes this belt lane is full unless you set its supply rate.',
        ]);
        expect(notClocked(container)).toEqual([
            'Machine 4, not clocked: it has no recipe.', expect.stringMatching(/^Machine 7, not clocked: /),
        ]);
        expect(list!.previousElementSibling?.getAttribute('aria-label')).toBe('Not clocked');
    });

    it('shows no list of left out drills where the import leaves none out', () => {
        const { container } = draw(workerAnswerOfEntities(NO_RECIPE));
        expect(container.querySelector('[aria-label="Left out drills"]')).toBeNull();
    });

    /** The checker's probe: a chest shares the machine's entity number, and the world keeps the first entity of a number, the machine */
    const SHARED_NUMBER = [
        { entity_number: 1, name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 } },
        { entity_number: 1, name: 'wooden-chest', position: { x: 20.5, y: 20.5 }, direction: 4 },
    ];

    it('names the machine the world keeps where a chest shares its entity number, in its box and in what is not read', () => {
        const { container } = draw(workerAnswerOfEntities(SHARED_NUMBER));
        expect(notClocked(container)).toEqual(['Machine 1, not clocked: it has no recipe.']);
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

it('names the confirmation choices for the lane sharing question', async () => {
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
        // a question with a default is not open: it is reached from the defaults of Import settings
        await user.click(screen.getByRole('button', { name: /^Edit Belt 1/ }));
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
        const answered = pastedOf({ questions: [] });
        answered.layout = { ...answered.layout, unpaired_output_entrances: [14] } as PastedBlueprint['layout'];
        again(answered, { [question.key]: 'shut' });
        const answered_row = row(container, question.key)!;
        expect(answered_row).not.toBeNull();
        expect(answered_row.getAttribute('data-answered')).toBe('');
        const answered_group = within(answered_row).getByRole('radiogroup', { name: /underground entrance/i });
        expect(within(answered_group).getByRole<HTMLInputElement>('radio', { name: /stops here/i }).checked).toBe(true);
        await user.click(within(answered_group).getByRole('radio', { name: /drains/i }));
        expect(onAnswer).toHaveBeenLastCalledWith(question.key, 'drain');
    });

    it('supports default_answer on the shared question model (e.g. a lane-sharing question with a default)', async () => {
        const question: ImportQuestion = { ...sharingQuestion(38, 2), default_answer: 'shared' };
        const { container, user } = draw(pastedOf({ questions: [question] }));
        await user.click(screen.getByRole('button', { name: /^Edit Belt 2/ }));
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
        expect(within(sibling_row!).getByRole('button', { name: /^Uncommon iron plate, selected/ }).getAttribute('aria-pressed')).toBe('true');
        expect(sibling_row!.getAttribute('aria-label')).toMatch(/, inferred$/);

        // Pick uncommon coal on the inferred sibling lane -> dispatches lane-item:1:<other>
        await user.click(within(sibling_row!).getByRole('button', { name: 'Uncommon coal' }));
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

describe('the paired editor below the picture', () => {
    const drawWith = (pasted: PastedBlueprint, extra: Partial<ComponentProps<typeof BlueprintImportPanel>> = {}) => {
        const onAnswer = vi.fn(), onClearAnswer = vi.fn();
        const element = (next: PastedBlueprint, answers: ImportProps['answers']) => <BlueprintImportPanel pasted={next} profiles={PROFILES} profile_id="none"
            onProfileChange={() => {}} answers={answers} onAnswer={onAnswer} onClearAnswer={onClearAnswer} item_names={ITEMS} {...extra} />;
        const shown = show(element(pasted, extra.answers ?? {}));
        return { ...shown, onAnswer, onClearAnswer, again: (next: PastedBlueprint, answers: ImportProps['answers'] = {}) => shown.rerender(element(next, answers)) };
    };
    const editor = () => screen.getByRole('region', { name: 'Question' });
    const laneGroups = () => within(editor()).getAllByRole('group').filter(group => /, lane \d/.test(group.getAttribute('aria-label') ?? ''));

    it('shows both lanes of the first open belt together, in the order of its southbound stretch, and no other belt', () => {
        const { container } = drawWith(pastedOf({ questions: LANES() }));
        expect(within(editor()).getByRole('group', { name: 'Belt 1, south' }).tagName).toBe('FIELDSET');
        expect(laneGroups().map(group => group.getAttribute('aria-label'))).toEqual(['Belt 1, south, lane 2, screen left, open', 'Belt 1, south, lane 1, screen right, open']);
        expect(within(editor()).getAllByText('Open')).toHaveLength(2);
        expect(row(container, 'lane-item:38:1')).toBeNull();
        expect(container.querySelector('[data-lane-editor]')).toBeNull();
        expect(within(container).getByRole('application')).toBeDefined();
    });

    it('reviews the scope, the settings and, under All, a belt that was never asked about as Fixed', async () => {
        const { container, user } = drawWith(pastedOf({ written: true, questions: LANES().slice(2) }));
        await user.click(screen.getByRole('button', { name: 'Review all' }));
        const review = screen.getByRole('region', { name: 'Review all' });
        expect(container.querySelector('[data-review-summary="Scope"]')?.textContent).toContain('Whole paste');
        expect(container.querySelector('[data-review-summary="Settings"]')?.textContent).toContain('Research: No research');
        await user.click(within(review).getByRole('radio', { name: /^Open/ }));
        expect(container.querySelector('[data-review-key="fixed:14:1"]')).toBeNull();
        expect(container.querySelector('[data-review-summary="Scope"]')).not.toBeNull();
        await user.click(within(review).getByRole('radio', { name: /^All/ }));
        expect(container.querySelector('[data-review-key="fixed:14:1"]')?.getAttribute('aria-label')).toBe('Item lane 1, inserter, Fixed');
        expect(container.querySelector('[data-review-key="fixed:14:2"]')?.getAttribute('aria-label')).toBe('Item lane 2, transport-belt, Fixed');
        expect([...container.querySelectorAll('[data-review-row]')].map(row => row.getAttribute('data-review-row'))).toEqual(['Belt 1', 'Belt 2']);
        await user.click(within(review).getByRole('button', { name: 'Edit Settings' }));
        expect(screen.getByRole('button', { name: /^Import settings/ }).getAttribute('aria-pressed')).toBe('true');
    });

    it('says a rate a recheck took away is gone while its belt is still there, with the way on', async () => {
        const { user, again } = drawWith(pastedOf({ questions: [laneQuestion(14, 1, 1), exportQuestion(14, 1, 1), laneQuestion(38, 2, 1)] }));
        await user.click(within(editor()).getByRole('button', { name: /^Export rates/ }));
        again(pastedOf({ questions: [laneQuestion(14, 1, 1), laneQuestion(38, 2, 1)] }));
        const notice = within(editor()).getByRole('status');
        expect(notice.textContent).toMatch(/^Belt 1, export rates has nothing to answer in the selected scope.*the last check took it away\./);
        expect(within(notice).getByRole('button', { name: 'Go to Belt 1' })).toBeDefined();
    });

    it('says an output end a recheck took away is gone while its belt is still there', async () => {
        // the entrance, piece 15, is on Belt 1
        const withEntrance = (pasted: PastedBlueprint, entrances: number[]) => {
            Object.assign(pasted.layout, { output_lines: [{ first: 14, pieces: [14, 15] }], unpaired_output_entrances: entrances });
            return pasted;
        };
        const { user, again } = drawWith(withEntrance(pastedOf({ questions: [outputEndQuestion(15, 1), laneQuestion(38, 2, 1)] }), [15]));
        await user.click(screen.getByRole('button', { name: 'Review all' }));
        await user.click(screen.getByRole('button', { name: 'Edit Belt 1, underground entrance 15' }));
        expect(within(editor()).queryByRole('status')).toBeNull();
        again(withEntrance(pastedOf({ questions: [laneQuestion(38, 2, 1)] }), []));
        expect(within(editor()).getByRole('status').textContent).toMatch(/has nothing to answer in the selected scope/);
    });

    it('says one lane\'s rate a recheck took away is gone while the other lane\'s rate stays to answer', async () => {
        const { user, again } = drawWith(pastedOf({ questions: [laneQuestion(14, 1, 1), exportQuestion(14, 1, 1), exportQuestion(14, 1, 2), laneQuestion(38, 2, 1)] }));
        await user.click(within(editor()).getByRole('button', { name: /^Export rates/ }));
        expect(within(editor()).queryByRole('status')).toBeNull();
        again(pastedOf({ questions: [laneQuestion(14, 1, 1), exportQuestion(14, 1, 2), laneQuestion(38, 2, 1)] }));
        const notice = within(editor()).getByRole('status');
        expect(notice.textContent).toMatch(/^Belt 1, export rates, lane 1 has nothing to answer in the selected scope.*the last check took it away\./);
        expect(editor().querySelector('[data-question="lane-export:14:2"]')).not.toBeNull();
    });

    it('says one underground entrance a recheck took away is gone while another on the belt stays', async () => {
        const withEntrances = (pasted: PastedBlueprint, entrances: number[]) => {
            Object.assign(pasted.layout, { output_lines: [{ first: 14, pieces: [14, 15, 16] }], unpaired_output_entrances: entrances });
            return pasted;
        };
        const { user, again } = drawWith(withEntrances(pastedOf({ questions: [outputEndQuestion(15, 1), outputEndQuestion(16, 1), laneQuestion(38, 2, 1)] }), [15, 16]));
        await user.click(screen.getByRole('button', { name: 'Review all' }));
        await user.click(screen.getByRole('button', { name: 'Edit Belt 1, underground entrance 15' }));
        expect(within(editor()).queryByRole('status')).toBeNull();
        again(withEntrances(pastedOf({ questions: [outputEndQuestion(16, 1), laneQuestion(38, 2, 1)] }), [16]));
        expect(within(editor()).getByRole('status').textContent).toMatch(/^Belt 1, underground entrance 15 has nothing to answer in the selected scope/);
        expect(editor().querySelector('[data-question="output-end:16"]')).not.toBeNull();
    });

    it('reviews a fixed lane beside its asked sibling, in the one row of its belt', async () => {
        const { container, user } = drawWith(pastedOf({ written: true, questions: [laneQuestion(14, 1, 1), laneQuestion(38, 2, 1), laneQuestion(38, 2, 2)] }));
        await user.click(screen.getByRole('button', { name: 'Review all' }));
        const rows = [...container.querySelectorAll('[data-review-row="Belt 1"]')];
        expect(rows).toHaveLength(1);
        expect(rows[0].querySelector('[data-review-key="lane-item:14:1"]')).not.toBeNull();
        expect(rows[0].querySelector('[data-review-key="fixed:14:2"]')?.getAttribute('aria-label')).toBe('Item lane 2, transport-belt, Fixed');
        expect(rows[0].querySelector('[data-review-key="fixed:14:1"]')).toBeNull();
    });

    it('takes away the answer of a question whose drill is gone, once, so the next ask does not send it', () => {
        const onStaleAnswers = vi.fn();
        const answers = { 'drill-ore:300': fixtureItem('iron-ore'), 'lane-item:14:1': fixtureItem('inserter') };
        const { again } = drawWith(pastedOf({ drill: true, questions: [drillQuestion(), ...LANES()] }), { answers, onStaleAnswers });
        expect(onStaleAnswers).not.toHaveBeenCalled();
        again(pastedOf({ questions: LANES() }), answers);
        expect(onStaleAnswers).toHaveBeenCalledExactlyOnceWith(['drill-ore:300']);
        again(pastedOf({ questions: LANES() }), { 'lane-item:14:1': fixtureItem('inserter') });
        expect(onStaleAnswers).toHaveBeenCalledTimes(1);
    });

    it('orders the pair by the stretch clicked on a bent belt, and by its first stretch before that', () => {
        framing.camera = { x: 0, y: 0, zoom: 1 };
        try {
            const pasted = pastedOf({ questions: LANES() });
            // Belt 1 runs south, then turns west: its westbound stretch is at tile (-2.5, 2.5)
            (pasted.layout as unknown as { route_pieces: unknown[] }).route_pieces = [
                { entity_number: 14, name: 'transport-belt', line: 14, kind: 'belt', x: 0.5, y: 0.5, width: 1, height: 1, direction: 8, shape: 'straight' },
                { entity_number: 15, name: 'transport-belt', line: 14, kind: 'belt', x: 0.5, y: 2.5, width: 1, height: 1, direction: 12, shape: 'right' },
                { entity_number: 16, name: 'transport-belt', line: 14, kind: 'belt', x: -2.5, y: 2.5, width: 1, height: 1, direction: 12, shape: 'straight' },
                { entity_number: 38, name: 'transport-belt', line: 38, kind: 'belt', x: 10.5, y: 0.5, width: 1, height: 1, direction: 8, shape: 'straight' },
            ];
            const { container } = drawWith(pasted);
            expect(laneGroups().map(group => group.getAttribute('aria-label'))).toEqual(['Belt 1, south, lane 2, screen left, open', 'Belt 1, south, lane 1, screen right, open']);
            const surface = view(container)!.querySelector('[data-route-surface]')!;
            const at = { clientX: -2.5 * 24, clientY: 2.5 * 24, pointerId: 1, button: 0 };
            fireEvent.pointerDown(surface, at);
            fireEvent.pointerUp(surface, at);
            expect(within(editor()).getByRole('group', { name: 'Belt 1, west' })).toBeDefined();
            expect(laneGroups().map(group => group.getAttribute('aria-label'))).toEqual(['Belt 1, west, lane 2, top, open', 'Belt 1, west, lane 1, bottom, open']);
        } finally {
            framing.camera = null;
        }
    });

    it('stays on the belt after an answer, and Next then moves to the next open belt; Back returns without undoing the answer', async () => {
        const { user, again, onAnswer } = drawWith(pastedOf({ questions: LANES() }));
        expect(screen.getByRole<HTMLButtonElement>('button', { name: /^Next/ }).disabled).toBe(true);
        await user.click(within(laneGroups()[1]).getByRole('button', { name: 'inserter' }));
        expect(onAnswer).toHaveBeenLastCalledWith('lane-item:14:1', fixtureItem('inserter'));
        again(pastedOf({ questions: LANES().slice(2), written: true }), { 'lane-item:14:1': fixtureItem('inserter'), 'lane-item:14:2': fixtureItem('transport-belt') });
        // the answer moves nothing
        expect(within(editor()).getByRole('group', { name: 'Belt 1, south' })).toBeDefined();
        const next = screen.getByRole<HTMLButtonElement>('button', { name: 'Next: Belt 2' });
        expect(next.disabled).toBe(false);
        await user.click(next);
        expect(within(editor()).getByRole('group', { name: 'Belt 2, south' })).toBeDefined();
        await user.click(screen.getByRole('button', { name: 'Back' }));
        expect(within(editor()).getByRole('group', { name: 'Belt 1, south' })).toBeDefined();
        expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
        expect(onAnswer).toHaveBeenCalledTimes(1);
    });

    it('marks lane 1 Answered and its sibling Inferred, which stays editable without writing an answer', async () => {
        const { user, again, onAnswer } = drawWith(pastedOf({ questions: [laneQuestion(14, 1, 1), laneQuestion(14, 1, 2)] }));
        const filled = pastedOf({ written: true, questions: [] });
        filled.layout.lines[0] = { ...filled.layout.lines[0], filled_lanes: [2] };
        again(filled, { 'lane-item:14:1': fixtureItem('inserter') });
        const [lane2, lane1] = laneGroups();
        expect(lane1.getAttribute('aria-label')).toBe('Belt 1, south, lane 1, screen right, inserter, answered');
        expect(lane2.getAttribute('aria-label')).toBe('Belt 1, south, lane 2, screen left, transport-belt, inferred');
        expect(within(lane2).getByText('Inferred')).toBeDefined();
        expect(within(lane2).getByRole('button', { name: /^transport-belt/ }).getAttribute('aria-pressed')).toBe('true');
        expect(onAnswer).not.toHaveBeenCalled();
        await user.click(within(lane2).getByRole('button', { name: 'inserter' }));
        expect(onAnswer).toHaveBeenLastCalledWith('lane-item:14:2', fixtureItem('inserter'));
    });

    it('offers Use default on an output end that was answered, which takes the answer away', async () => {
        const question = outputEndQuestion(14, 1);
        const { user, again, onClearAnswer, onAnswer } = drawWith(pastedOf({ questions: [question] }));
        await user.click(screen.getByRole('button', { name: /^Edit Belt 1/ }));
        await user.click(within(editor()).getByRole('radio', { name: /stops here/i }));
        expect(onAnswer).toHaveBeenLastCalledWith(question.key, 'shut');
        const answered = pastedOf({ questions: [] });
        answered.layout = { ...answered.layout, unpaired_output_entrances: [14] } as PastedBlueprint['layout'];
        again(answered, { [question.key]: 'shut' });
        await user.click(within(editor()).getByRole('button', { name: 'Use default' }));
        expect(onClearAnswer).toHaveBeenCalledExactlyOnceWith(question.key);
    });

    it('lists every key in Review all with Open, Inferred, Defaults and All counts, and Edit and Back to review keep the filter', async () => {
        const { user } = drawWith(pastedOf({ questions: [...LANES(), outputEndQuestion(14, 1)] }));
        await user.click(screen.getByRole('button', { name: 'Review all' }));
        const review = screen.getByRole('region', { name: 'Review all' });
        expect(within(review).getAllByRole('radio').map(filter => filter.closest('label')!.textContent)).toEqual(['Open 4', 'Inferred 0', 'Defaults 1', 'All 5']);
        await user.click(within(review).getByRole('radio', { name: /Defaults/ }));
        await user.click(within(review).getByRole('button', { name: /^Edit Belt 1/ }));
        expect(within(editor()).getByRole('radiogroup', { name: /underground entrance/i })).toBeDefined();
        await user.click(screen.getByRole('button', { name: 'Back to review' }));
        expect(within(screen.getByRole('region', { name: 'Review all' })).getByRole<HTMLInputElement>('radio', { name: /Defaults/ }).checked).toBe(true);
        await user.click(screen.getByRole('button', { name: 'Resume at first open' }));
        expect(within(editor()).getByRole('group', { name: 'Belt 1, south' })).toBeDefined();
    });

    /** The paste cut at these lanes of its belts; a lane with an item has a supply field unless told otherwise */
    const cutAt = (pasted: PastedBlueprint, lanes: { first?: number; place?: number; lane: 1 | 2; item: string | null; supply?: boolean }[]): PastedBlueprint => ({
        ...pasted, selection: { units: [1], parts: [1], lanes: lanes.map(({ first = 14, place = 1, lane, item, supply = item !== null }) => ({
            line: first, place, lane, item: item === null ? null : fixtureItem(item), role: 'takes', capacity: 15, target: false,
            ...(supply && { supply_key: `lane-supply:${first}:${lane}` }),
        })) },
    } as unknown as PastedBlueprint);
    const supplyField = (lane: 1 | 2, place = 1) => within(editor()).queryByRole<HTMLInputElement>('spinbutton', { name: `Supply of Belt ${place}, lane ${lane}` });
    const heading = () => within(editor()).getByRole('heading', { level: 3 }).textContent;
    const BOTH_SUPPLIES = [{ lane: 1, item: 'inserter' }, { lane: 2, item: 'transport-belt' }] as const;

    it('has the supply of a belt on the screen of its items, with no part of its own', () => {
        drawWith(cutAt(pastedOf({ questions: [laneQuestion(14, 1, 2), exportQuestion(14, 1, 1)] }), [{ lane: 1, item: 'inserter' }]));
        expect(heading()).toBe('Belt 1');
        expect(supplyField(1)?.value).toBe('15');
        const parts = within(editor()).getByRole('navigation', { name: 'Parts of belt 1' });
        expect(within(parts).getAllByRole('button')).toHaveLength(2);
        expect(within(parts).queryByRole('button', { name: /^Supply/ })).toBeNull();
    });

    it('counts only the fields that hold up Next in the line that says so and in the words of a move', async () => {
        const questions = [laneQuestion(14, 1, 2), laneQuestion(38, 2, 1)];
        const { user, again } = drawWith(cutAt(pastedOf({ questions: [laneQuestion(14, 1, 1), ...questions] }), []));
        expect(within(editor()).getByText('Next waits for the open fields here.')).toBeDefined();
        again(cutAt(pastedOf({ questions }), [{ lane: 1, item: 'inserter' }]), { 'lane-item:14:1': fixtureItem('inserter') });
        expect(supplyField(1)).not.toBeNull();
        expect(within(editor()).getByText('Next waits for the open field here.')).toBeDefined();
        await user.click(screen.getByRole('button', { name: 'Review all' }));
        await user.click(screen.getByRole('button', { name: 'Resume at first open' }));
        expect(screen.getByText('Moved to Belt 1, 2 open answers')).toBeDefined();
    });

    it('opens the screen of a belt with only supplies, also where the picture has no such belt, and passes it by with Next', async () => {
        for (const place of [1, 9]) {
            const lanes = BOTH_SUPPLIES.map(lane => ({ ...lane, place, first: place === 1 ? 14 : 99 }));
            const { user, unmount } = drawWith(cutAt(pastedOf({ questions: [laneQuestion(38, 2, 1)] }), lanes));
            expect(heading()).toBe('Belt 2');
            await user.click(screen.getByRole('button', { name: 'Review all' }));
            await user.click(screen.getByRole('button', { name: `Edit Belt ${place}` }));
            expect(heading()).toBe(`Belt ${place}`);
            expect([supplyField(1, place)?.value, supplyField(2, place)?.value]).toEqual(['15', '15']);
            expect(within(editor()).queryByText(/^Next waits/)).toBeNull();
            expect(within(editor()).queryByRole('status')).toBeNull();
            await user.click(screen.getByRole('button', { name: 'Next: Belt 2' }));
            expect(heading()).toBe('Belt 2');
            unmount();
        }
    });

    it('leads to the belt\'s screen for a supply with a mistake, which keeps Import off, and keeps the entry across Next and Back', async () => {
        const onRateDraftsChange = vi.fn();
        const { user } = drawWith(cutAt(pastedOf(), BOTH_SUPPLIES.map(lane => ({ ...lane }))), { onRateDraftsChange });
        await user.click(screen.getByRole('button', { name: 'Review all' }));
        await user.click(screen.getByRole('button', { name: 'Edit Belt 1' }));
        await user.clear(supplyField(2)!);
        await user.type(supplyField(2)!, '1/0');
        await user.tab();
        expect(onRateDraftsChange).toHaveBeenLastCalledWith(1);
        expect(within(editor()).getByText('Next waits for the open field here.')).toBeDefined();
        await user.click(screen.getByRole('button', { name: 'Review all' }));
        await user.click(screen.getByRole('button', { name: 'Resume at first open' }));
        expect(heading()).toBe('Belt 1');
        expect(supplyField(2)?.value).toBe('1/0');
        expect(supplyField(2)?.getAttribute('aria-invalid')).toBe('true');
    });

    it('comes back to the belt\'s items and supply with Back after a change', async () => {
        const { user, again, onAnswer } = drawWith(cutAt(pastedOf({ questions: LANES() }), []));
        const answers = { 'lane-item:14:1': fixtureItem('inserter'), 'lane-item:14:2': fixtureItem('transport-belt') };
        const pasted = cutAt(pastedOf({ written: true, questions: LANES().slice(2) }), BOTH_SUPPLIES.map(lane => ({ ...lane })));
        again(pasted, answers);
        await user.clear(supplyField(1)!);
        await user.type(supplyField(1)!, '12');
        await user.tab();
        expect(onAnswer).toHaveBeenLastCalledWith('lane-supply:14:1', '12');
        again(pasted, { ...answers, 'lane-supply:14:1': '12' });
        await user.click(screen.getByRole('button', { name: 'Next: Belt 2' }));
        await user.click(screen.getByRole('button', { name: 'Back' }));
        expect(heading()).toBe('Belt 1');
        expect([supplyField(1)?.value, supplyField(2)?.value]).toEqual(['12', '15']);
        expect(onAnswer).toHaveBeenCalledTimes(1);
    });

    const laneBox = (lane: 1 | 2) => editor().querySelector<HTMLElement>(`[data-lane="${lane}"]`)!;

    it('shows in each lane\'s box its item first and its supply below, with one state mark, on a phone too', () => {
        for (const narrow of [false, true]) {
            const pasted = cutAt(pastedOf({ written: true, questions: [laneQuestion(14, 1, 2)] }), [{ lane: 1, item: 'inserter' }]);
            const { container, again, unmount } = drawWith(pasted, { narrow });
            const fixed = laneBox(1);
            expect(fixed.getAttribute('aria-label')).toBe('Belt 1, south, lane 1, screen right, inserter, fixed');
            expect(within(fixed).getAllByText('inserter')).toHaveLength(1);
            expect(fixed.querySelectorAll('[data-state]')).toHaveLength(1);
            expect(fixed.contains(supplyField(1))).toBe(true);
            expect(within(fixed).getByText('please check')).toBeDefined();
            expect(within(fixed).getByText('the lane\'s capacity; what feeds it is not in the selection')).toBeDefined();
            expect(within(laneBox(2)).queryByRole('spinbutton')).toBeNull();
            again(cutAt(pastedOf({ written: true }), BOTH_SUPPLIES.map(lane => ({ ...lane }))), { 'lane-item:14:2': fixtureItem('transport-belt'), 'lane-supply:14:2': '12' });
            const answered = laneBox(2);
            expect(answered.querySelectorAll('[data-state]')).toHaveLength(1);
            expect(answered.querySelector('[data-state]')?.getAttribute('data-state')).toBe('answered');
            expect(supplyField(2)?.value).toBe('12');
            expect(within(answered).queryByText('please check')).toBeNull();
            expect(within(answered).getByRole('button', { name: /^transport-belt/ }).compareDocumentPosition(within(answered).getByRole('spinbutton'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
            expect(within(editor()).queryByText(/^Takes from/)).toBeNull();
            expect(within(editor()).queryByText(/^Where the selection is cut/)).toBeNull();
            // both lanes of a southbound belt stand side by side, and below each other on a phone
            expect(getComputedStyle(laneBox(1).parentElement!).flexDirection).toBe(narrow ? 'column' : 'row');
            expect(container.querySelectorAll('[data-lane]')).toHaveLength(2);
            unmount();
        }
    });

    it('shows the known item and the supply of a lane where the picture has no such belt', async () => {
        const { user } = drawWith(cutAt(pastedOf(), BOTH_SUPPLIES.map(lane => ({ ...lane, place: 9, first: 99 }))));
        await user.click(screen.getByRole('button', { name: 'Review all' }));
        await user.click(screen.getByRole('button', { name: 'Edit Belt 9' }));
        expect(laneGroups().map(group => group.getAttribute('aria-label'))).toEqual(['Belt 9, lane 1, inserter, fixed', 'Belt 9, lane 2, transport-belt, fixed']);
        for (const lane of [1, 2] as const) expect(laneBox(lane).contains(supplyField(lane, 9))).toBe(true);
    });

    it('keeps a lane with a supply and no known item where the picture has no such belt', async () => {
        const { user } = drawWith(cutAt(pastedOf(), [{ lane: 1, item: 'inserter', place: 9, first: 99 }, { lane: 2, item: null, supply: true, place: 9, first: 99 }]));
        await user.click(screen.getByRole('button', { name: 'Review all' }));
        await user.click(screen.getByRole('button', { name: 'Edit Belt 9' }));
        expect(laneGroups().map(group => group.getAttribute('aria-label'))).toEqual(['Belt 9, lane 1, inserter, fixed', 'Belt 9, lane 2, no item']);
        expect(laneBox(2).contains(supplyField(2, 9))).toBe(true);
    });

    it('keeps the focus on the chosen item when the supply field appears after the recheck', async () => {
        const { user, again } = drawWith(cutAt(pastedOf({ questions: LANES() }), []));
        const choice = within(laneBox(1)).getByRole('button', { name: 'inserter' });
        await user.click(choice);
        expect(document.activeElement).toBe(choice);
        again(cutAt(pastedOf({ questions: LANES().slice(1) }), [{ lane: 1, item: 'inserter' }]), { 'lane-item:14:1': fixtureItem('inserter') });
        expect(laneBox(1).contains(supplyField(1))).toBe(true);
        expect(document.activeElement).toBe(choice);
    });

    it('names the link to the belt\'s items by whether it has a supply field', () => {
        const questions = [laneQuestion(14, 1, 2), exportQuestion(14, 1, 1)];
        const { again } = drawWith(cutAt(pastedOf({ questions }), [{ lane: 1, item: 'inserter' }]));
        const links = () => within(within(editor()).getByRole('navigation', { name: 'Parts of belt 1' })).getAllByRole('button').map(link => link.firstChild?.textContent);
        expect(links()).toEqual(['Items and supply', 'Export rates']);
        // the supply of another belt does not count
        again(cutAt(pastedOf({ questions }), [{ lane: 1, item: 'inserter', first: 38, place: 2 }]));
        expect(links()).toEqual(['Items', 'Export rates']);
        expect(heading()).toBe('Belt 1');
    });

    describe('a supply field a recheck took away', () => {
        const asked = [laneQuestion(14, 1, 1), laneQuestion(14, 1, 2)];
        const answered = { 'lane-item:14:1': fixtureItem('inserter'), 'lane-item:14:2': fixtureItem('transport-belt') };
        const written = (questions: ImportQuestion[] = []) => pastedOf({ written: true, questions });
        const start = () => {
            const shown = drawWith(cutAt(pastedOf({ questions: asked }), []));
            shown.again(cutAt(written(), BOTH_SUPPLIES.map(lane => ({ ...lane }))), answered);
            expect(supplyField(1)).not.toBeNull();
            return shown;
        };

        it('is not said to be gone where the user changed or cleared the item of its lane', () => {
            for (const answer of [fixtureItem('transport-belt'), null, undefined]) {
                const { again, unmount } = start();
                const answers: ImportProps['answers'] = { 'lane-item:14:2': answered['lane-item:14:2'], ...(answer !== undefined && { 'lane-item:14:1': answer }) };
                // the answer shows first, and the reply that takes the field away comes after it
                again(cutAt(written(), BOTH_SUPPLIES.map(lane => ({ ...lane }))), answers);
                again(cutAt(written(answer === null ? [] : [asked[0]]), [{ lane: 1, item: null }, { lane: 2, item: 'transport-belt' }]), answers);
                expect(supplyField(1)).toBeNull();
                expect(supplyField(2)).not.toBeNull();
                expect(within(editor()).queryByRole('status')).toBeNull();
                unmount();
            }
        });

        it('is said to be gone, by the name of its supply, where the item stayed: one of two, and the last one', () => {
            const { again } = start();
            again(cutAt(written(), [{ lane: 1, item: 'inserter', supply: false }, { lane: 2, item: 'transport-belt' }]), answered);
            expect(within(editor()).getByRole('status').textContent).toMatch(/^Belt 1, supply, lane 1 has nothing to answer in the selected scope.*the last check took it away\./);
            again(cutAt(written(), []), answered);
            expect(within(editor()).getByRole('status').textContent).toMatch(/^Belt 1, supply, lane 1; Belt 1, supply, lane 2 have nothing to answer in the selected scope/);
        });

        it('is said to be gone where it was the only field of its belt', async () => {
            const { user, again } = drawWith(cutAt(written(), [{ lane: 1, item: 'inserter' }]));
            await user.click(screen.getByRole('button', { name: 'Review all' }));
            await user.click(screen.getByRole('button', { name: /^Edit Belt 1/ }));
            again(cutAt(written(), []));
            expect(within(editor()).getByRole('status').textContent).toMatch(/^Belt 1, supply.* has nothing to answer in the selected scope/);
        });
    });

    it('marks Import settings with the count of circuit filters to check, and holds those filters there', async () => {
        const pasted = pastedOf({ questions: LANES() });
        pasted.entities = [...pasted.entities, { entity_number: 500, name: 'fast-inserter', circuit_filters: [fixtureItem('iron-plate')] }] as PastedBlueprint['entities'];
        const { user } = drawWith(pasted, { onFilterEdit: () => {} });
        expect(screen.queryByRole('group', { name: 'Inserter 1 filters' })).toBeNull();
        await user.click(screen.getByRole('button', { name: 'Import settings, 1 to check' }));
        expect(screen.getByRole('region', { name: 'Import settings' })).toBeDefined();
        expect(within(screen.getByRole('region', { name: 'Import settings' })).getAllByText(/please check/i).length).toBeGreaterThan(0);
        expect(within(screen.getByRole('region', { name: 'Import settings' })).getByRole('group', { name: 'Inserter 1 filters' })).toBeDefined();
    });
});

describe('Escape with Find a belt open on a phone', () => {
    it('closes Find a belt from the footer\'s Cancel before the dialog, and the next Escape reaches the dialog', () => {
        const onClose = vi.fn();
        const { container } = show(<div role="dialog" aria-label="Confirm" onKeyDown={event => { if (event.key === 'Escape') onClose(); }}>
            <BlueprintImportPanel narrow pasted={pastedOf({ questions: [laneQuestion(14, 1, 1)] })} profiles={PROFILES} profile_id="none" onProfileChange={() => {}}
                answers={{}} onAnswer={() => {}} item_names={ITEMS} />
            <button type="button">Cancel</button>
        </div>);
        fireEvent.click(within(container).getByRole('link', { name: 'Find by name' }));
        expect(within(container).getByRole('region', { name: 'Find a belt' })).toBeDefined();
        const cancel = within(container).getByRole('button', { name: 'Cancel' });
        cancel.focus();
        fireEvent.keyDown(cancel, { key: 'Escape' });
        expect(within(container).queryByRole('region', { name: 'Find a belt' })).toBeNull();
        expect(onClose).not.toHaveBeenCalled();
        fireEvent.keyDown(cancel, { key: 'Escape' });
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
