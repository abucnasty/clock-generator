// @vitest-environment happy-dom
import { useRef, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { itemRef, placeEntities, type ItemRef, type LayoutEdit, type NewEntity } from 'clock-generator/light';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cableLayout } from '@/test/layoutBuild';
import { editLayout, editLayoutSetpoint, emptyLayoutForm, layoutForm } from '@/utils/configForm/layoutForm';
import { formLaneFactsOf } from '@/utils/laneFacts';
import { BuildEditorContext, type BuildEditor } from '../editorPart';
import { FieldDraftsProvider } from '../inserters/FieldDraftsProvider';
import { stateBeltEdit } from '../model/belts';
import { editorEntitiesOf, type EntityOf } from '../model/entities';
import { factsOf } from '../model/facts';
import { recordsIn, stateEdit } from '../model/statements';
import { BeltGeneralTab } from './BeltGeneralTab';
import { BeltLanesTab } from './BeltLanesTab';
import { beltFieldActionKey, type BeltTypedFieldName } from './useBeltTypedField';

const { edit_data, factorio_data, inputs } = cableLayout(engine);
engine.FactorioDataService.initialize(factorio_data);

vi.mock('@/features/configuration', () => ({
    useConfigurationState: () => ({
        item_names_composite: ['iron-plate', 'copper-plate'],
        lane_facts: formLaneFactsOf({ belts: [], overrides: undefined }, []),
        config: { setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 2 }, overrides: undefined },
        engine_config: { setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 2 }, machines: [], drills: { configs: [] }, inserters: [], belts: [], chests: [] },
    }),
}));

vi.mock('@/hooks/useGameNames', () => ({
    useGameNames: () => ({
        itemLabel: (item: string | { name: string }) => (typeof item === 'string' ? item : item.name),
        plainItemLabel: (item: string | { name: string }) => (typeof item === 'string' ? item : item.name),
        iconLabel: (name: string) => name,
        recipeLabel: (name: string) => name,
        entityLabel: (name: string) => name,
    }),
}));

vi.mock('@/controls/ItemPickerField', () => ({
    ItemPickerField: ({ label, input_aria_label, onChange }: { label: string; input_aria_label?: string; onChange: (next: ItemRef | null) => void }) => (
        <button type="button" aria-label={input_aria_label ?? label} onClick={() => onChange(itemRef('copper-plate'))}>
            {label}
        </button>
    ),
}));

afterEach(cleanup);

const at = (name: string, x: number, y: number, more: Partial<NewEntity> = {}): NewEntity => ({ name, position: { x, y }, ...more });

/**
 * Joined two-tile belt on a 2-copy gear assembler with every lane-1 field stated on tile #1 (selected tile is #2):
 * - item, stack_size (2), supply_rate (12), secondary_setpoint (12), sharing ('per_copy')
 * - lane_end ('infinite') is stated alongside secondary_setpoint, so it renders as an unused card with Remove
 * This guarantees every control kind (own Reset/Clear, other fields' Reset/Clear/Remove, Held by tile #1 links,
 * item actions, selects, and tabs) is present at once.
 */
function makeFullBuild(): LayoutBuild {
    const start = emptyLayoutForm(inputs.research)._layout!.build;
    const placed = placeEntities([
        at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }), // 1 (holds every statement)
        at('turbo-transport-belt', 1.5, 0.5, { direction: 4 }), // 2 (selected)
        at('stack-inserter', 1.5, 1.5, { direction: 0 }), // 3
        at('assembling-machine-3', 1.5, 3.5), // 4
    ])(start, edit_data);
    if (placed.kind === 'refused') throw new Error(placed.reason);
    const edits: LayoutEdit[] = [
        stateEdit([4], { recipe: { name: 'iron-gear-wheel', quality: 'normal' } }),
        stateBeltEdit(1, {
            lanes: {
                1: {
                    item: itemRef('iron-plate'),
                    stack_size: 2,
                    supply_rate: 12,
                    secondary_setpoint: 12,
                    lane_end: 'infinite',
                    sharing: 'per_copy',
                },
                2: { item: null },
            },
        }),
    ];
    const done = edits.reduce((open, step) => {
        const out = step(open, edit_data);
        if (out.kind === 'refused') throw new Error(out.reason);
        return out.build;
    }, placed.build);
    return editLayoutSetpoint(
        layoutForm(done, null),
        { item: itemRef('iron-gear-wheel'), items_per_second: 1, copies: 2 },
        (form, change) => {
            const out = change(form._layout!.build);
            return out.kind === 'edited' ? editLayout(form, out.build) : null;
        },
    )._layout!.build;
}

/** Real pointer sequence: mouseDown -> focus target (fires blur with relatedTarget) -> mouseUp -> click. MUI Select cancels its own combobox mousedown internally. */
function realPress(target: HTMLElement) {
    let not_cancelled = true;
    act(() => {
        not_cancelled = fireEvent.mouseDown(target);
    });
    if (target.getAttribute('role') !== 'combobox') {
        expect(not_cancelled, `mousedown on "${target.textContent || target.getAttribute('aria-label')}" must not be cancelled`).toBe(true);
    }
    act(() => {
        target.focus();
    });
    act(() => {
        fireEvent.mouseUp(target);
        fireEvent.click(target);
    });
}

function mountPanel(initial: LayoutBuild) {
    const state = {
        history: [initial],
        index: 0,
        last_joins: null as string | null,
        selected: 2,
        tab: 'lanes' as 'lanes' | 'general' | 'connections',
    };
    const controls: { undo: () => void; select: (tile: number) => void } = {
        undo: () => {},
        select: () => {},
    };
    function Harness() {
        const [build, setBuild] = useState(initial);
        const [tab, setTab] = useState<'lanes' | 'general' | 'connections'>('lanes');
        const [selected, setSelected] = useState(2);
        const history_ref = useRef(state);
        const read = engine.readLayoutBuild(build, factorio_data);
        if (read.kind !== 'read') throw new Error(JSON.stringify(read));
        const form = layoutForm(build, read);
        const numbered = form._layout!.build;
        const entities = editorEntitiesOf(numbered, form);
        const facts = factsOf(numbered, read);
        const entity = entities.find(item => item.entity_number === selected) as EntityOf<'belt'>;

        const edit = (wanted: LayoutEdit, joins?: string) => {
            const open = history_ref.current.history[history_ref.current.index];
            const out = wanted(open, edit_data);
            if (out.kind !== 'edited') return out;
            if (joins !== undefined && history_ref.current.last_joins === joins && history_ref.current.index > 0) {
                history_ref.current.history = [...history_ref.current.history.slice(0, history_ref.current.index), out.build];
            } else {
                history_ref.current.history = [...history_ref.current.history.slice(0, history_ref.current.index + 1), out.build];
                history_ref.current.index += 1;
                history_ref.current.last_joins = joins ?? null;
            }
            setBuild(out.build);
            return out;
        };
        controls.undo = () => {
            if (history_ref.current.index === 0) return;
            history_ref.current.index -= 1;
            history_ref.current.last_joins = null;
            setBuild(history_ref.current.history[history_ref.current.index]);
        };
        controls.select = next => {
            history_ref.current.selected = next;
            setSelected(next);
        };

        const editor = {
            build: numbered,
            entities,
            facts,
            edit_data,
            view: 'layout',
            edit,
            tryEdit: (wanted: LayoutEdit) => wanted(numbered, edit_data),
            entityOf: (num: number) => entities.find(item => item.entity_number === num) ?? null,
            select: (nums: readonly number[]) => {
                if (nums.length > 0) controls.select(nums[0]);
            },
            point: () => {},
            picture: () => null,
            openTab: (_kind: string, next: string) => setTab(next === 'general' ? 'general' : next === 'connections' ? 'connections' : 'lanes'),
        } as unknown as BuildEditor;

        return (
            <div>
                <button type="button" data-testid="picture-area" onClick={() => {}}>Picture</button>
                <button type="button" data-testid="switch-selection" onClick={() => controls.select(1)}>Switch to tile 1</button>
                <div data-testid="panel">
                    <div role="tablist">
                        <button type="button" role="tab" onClick={() => setTab('general')}>General</button>
                        <button type="button" role="tab" onClick={() => setTab('lanes')}>Lanes</button>
                        <button type="button" role="tab" onClick={() => setTab('connections')}>Connections</button>
                    </div>
                    <BuildEditorContext value={{ editor, parts: [] }}>
                        <FieldDraftsProvider entities={entities} beltOf={facts.beltOf}>
                            {tab === 'lanes' ? <BeltLanesTab entity={entity} /> : tab === 'general' ? <BeltGeneralTab entity={entity} /> : <div>Connections</div>}
                        </FieldDraftsProvider>
                    </BuildEditorContext>
                </div>
            </div>
        );
    }

    render(<Harness />);
    const laneValue = (tile: number, lane: '1' | '2', field: string) => {
        const record = recordsIn(state.history[state.index]).find(ent => ent.entity_number === tile) as unknown as {
            lanes?: Record<string, Record<string, unknown>>;
        } | undefined;
        return record?.lanes?.[lane]?.[field];
    };
    const buildSnapshot = () => JSON.stringify(recordsIn(state.history[state.index]));
    return {
        laneValue,
        buildSnapshot,
        stepCount: () => state.index,
        undo: () => act(() => { controls.undo(); }),
        select: (tile: number) => act(() => { controls.select(tile); }),
        selected: () => state.selected,
    };
}

function panelControls(panel: HTMLElement): HTMLElement[] {
    return [
        ...within(panel).queryAllByRole('button'),
        ...within(panel).queryAllByRole('combobox'),
        ...within(panel).queryAllByRole('tab'),
    ].filter(element => {
        // NumberField stepper buttons are non-focusable (tabindex="-1") spinbutton internals, tested separately.
        const label = element.getAttribute('aria-label');
        if (label === 'Increase' || label === 'Decrease') return false;
        return !element.hasAttribute('disabled') && element.getAttribute('aria-disabled') !== 'true';
    });
}

describe('belt typed draft blur rule (relatedTarget)', () => {
    const typed_fields: {
        field: BeltTypedFieldName;
        label: string;
        from: number;
        to_text: string;
        to: number;
    }[] = [
        { field: 'stack_size', label: 'Stack size, Belt 1, lane 1', from: 2, to_text: '3', to: 3 },
        { field: 'supply_rate', label: 'Supply rate /s, Belt 1, lane 1', from: 12, to_text: '15', to: 15 },
        { field: 'secondary_setpoint', label: 'Secondary setpoint /s, Belt 1, lane 1', from: 12, to_text: '15', to: 15 },
    ];

    it('discards on own Reset/Clear and saves before every other panel control gathered by role', async () => {
        // Discover control count from one initial mount; each pair gets its own fresh panel so controls never depend on order.
        const probe = mountPanel(makeFullBuild());
        const control_count = panelControls(screen.getByTestId('panel')).length;
        expect(control_count).toBeGreaterThanOrEqual(15);
        expect(probe.selected()).toBe(2);
        cleanup();

        for (const typed of typed_fields) {
            const own_action_key = beltFieldActionKey(2, 1, typed.field);
            let saw_own = false;
            let saw_other_action = false;
            let saw_holder_link = false;

            for (let index = 0; index < control_count; index += 1) {
                const view = mountPanel(makeFullBuild());
                const panel = screen.getByTestId('panel');
                const controls = panelControls(panel);
                const target = controls[index];
                const target_name = `${typed.field} -> ${target.getAttribute('aria-label') || target.textContent || target.tagName}[${index}]`;
                const is_own_action = target.dataset.fieldAction === own_action_key;
                if (is_own_action) saw_own = true;
                else if (target.dataset.fieldAction !== undefined) saw_other_action = true;
                if (target.textContent === 'tile #1') saw_holder_link = true;

                const input = within(panel).getByRole('spinbutton', { name: typed.label });
                act(() => { (input as HTMLElement).focus(); });
                act(() => { fireEvent.change(input, { target: { value: typed.to_text } }); });

                const before_control = view.buildSnapshot();
                realPress(target);

                if (target.getAttribute('role') === 'combobox') {
                    // Opening a MUI Select moves focus into the popup menu; verify the draft committed before choosing.
                    expect(view.laneValue(1, '1', typed.field), target_name).toBe(typed.to);
                    expect(view.stepCount(), target_name).toBe(1);
                    const listbox = screen.queryByRole('listbox');
                    if (listbox !== null) {
                        const options = within(listbox).queryAllByRole('option');
                        if (options.length > 1) {
                            act(() => { fireEvent.click(options[1]); });
                        }
                    }
                    cleanup();
                    continue;
                }

                if (is_own_action) {
                    expect(view.laneValue(1, '1', typed.field), target_name).toBeUndefined();
                    expect(view.stepCount(), target_name).toBe(1);
                    view.undo();
                    expect(view.laneValue(1, '1', typed.field), target_name).toBe(typed.from);
                } else {
                    expect(view.laneValue(1, '1', typed.field), target_name).toBe(typed.to);
                    const changed_twice = view.stepCount() === 2;
                    expect(view.stepCount(), target_name).toBeGreaterThanOrEqual(1);
                    expect(view.stepCount(), target_name).toBeLessThanOrEqual(2);
                    if (changed_twice) {
                        view.undo();
                        expect(view.laneValue(1, '1', typed.field), target_name).toBe(typed.to);
                    }
                    view.undo();
                    expect(view.laneValue(1, '1', typed.field), target_name).toBe(typed.from);
                    expect(view.buildSnapshot(), target_name).toBe(before_control);
                }
                cleanup();
            }

            expect(saw_own, `${typed.field} must test its own Reset/Clear`).toBe(true);
            expect(saw_other_action, `${typed.field} must test other fields' Reset/Clear/Remove`).toBe(true);
            expect(saw_holder_link, `${typed.field} must test Held by tile #1 links`).toBe(true);
        }
    });

    it('handles null relatedTarget (Safari), Tab, Shift+Tab, Enter, Escape, picture click, and selection change', () => {
        for (const typed of typed_fields) {
            const own_action_key = beltFieldActionKey(2, 1, typed.field);

            // 1. Safari / null relatedTarget on own Reset/Clear: saves draft (step 1), then clears (step 2)
            {
                const view = mountPanel(makeFullBuild());
                const panel = screen.getByTestId('panel');
                const input = within(panel).getByRole('spinbutton', { name: typed.label });
                const own = panel.querySelector(`[data-field-action="${own_action_key}"]`) as HTMLElement;
                act(() => { (input as HTMLElement).focus(); });
                act(() => { fireEvent.change(input, { target: { value: typed.to_text } }); });
                act(() => { fireEvent.blur(input, { relatedTarget: null }); });
                act(() => { fireEvent.click(own); });
                expect(view.laneValue(1, '1', typed.field), `${typed.field} null relatedTarget`).toBeUndefined();
                expect(view.stepCount(), `${typed.field} null relatedTarget steps`).toBe(2);
                view.undo();
                expect(view.laneValue(1, '1', typed.field), `${typed.field} null relatedTarget undo 1`).toBe(typed.to);
                view.undo();
                expect(view.laneValue(1, '1', typed.field), `${typed.field} null relatedTarget undo 2`).toBe(typed.from);
                cleanup();
            }

            // 2. Tab & Shift+Tab
            for (const dir of ['Tab', 'Shift+Tab'] as const) {
                const view = mountPanel(makeFullBuild());
                const panel = screen.getByTestId('panel');
                const input = within(panel).getByRole('spinbutton', { name: typed.label });
                const next = screen.getByTestId('picture-area');
                act(() => { (input as HTMLElement).focus(); });
                act(() => { fireEvent.change(input, { target: { value: typed.to_text } }); });
                act(() => {
                    fireEvent.keyDown(input, { key: 'Tab', shiftKey: dir === 'Shift+Tab' });
                    next.focus();
                });
                expect(view.laneValue(1, '1', typed.field), `${typed.field} ${dir}`).toBe(typed.to);
                expect(view.stepCount(), `${typed.field} ${dir}`).toBe(1);
                cleanup();
            }

            // 3. Enter commits immediately
            {
                const view = mountPanel(makeFullBuild());
                const panel = screen.getByTestId('panel');
                const input = within(panel).getByRole('spinbutton', { name: typed.label });
                act(() => { (input as HTMLElement).focus(); });
                act(() => { fireEvent.change(input, { target: { value: typed.to_text } }); });
                act(() => { fireEvent.keyDown(input, { key: 'Enter' }); });
                expect(view.laneValue(1, '1', typed.field), `${typed.field} Enter`).toBe(typed.to);
                expect(view.stepCount(), `${typed.field} Enter`).toBe(1);
                cleanup();
            }

            // 4. Escape leaves draft intact (and commits when subsequently blurred)
            {
                const view = mountPanel(makeFullBuild());
                const panel = screen.getByTestId('panel');
                const input = within(panel).getByRole('spinbutton', { name: typed.label }) as HTMLInputElement;
                act(() => { input.focus(); });
                act(() => { fireEvent.change(input, { target: { value: typed.to_text } }); });
                act(() => { fireEvent.keyDown(input, { key: 'Escape' }); });
                expect(input.value, `${typed.field} Escape`).toBe(typed.to_text);
                act(() => { screen.getByTestId('picture-area').focus(); });
                expect(view.laneValue(1, '1', typed.field), `${typed.field} Escape then blur`).toBe(typed.to);
                cleanup();
            }

            // 5. Click on picture
            {
                const view = mountPanel(makeFullBuild());
                const panel = screen.getByTestId('panel');
                const input = within(panel).getByRole('spinbutton', { name: typed.label });
                act(() => { (input as HTMLElement).focus(); });
                act(() => { fireEvent.change(input, { target: { value: typed.to_text } }); });
                realPress(screen.getByTestId('picture-area'));
                expect(view.laneValue(1, '1', typed.field), `${typed.field} picture click`).toBe(typed.to);
                expect(view.stepCount(), `${typed.field} picture click`).toBe(1);
                cleanup();
            }

            // 6. Change of selection
            {
                const view = mountPanel(makeFullBuild());
                const panel = screen.getByTestId('panel');
                const input = within(panel).getByRole('spinbutton', { name: typed.label });
                act(() => { (input as HTMLElement).focus(); });
                act(() => { fireEvent.change(input, { target: { value: typed.to_text } }); });
                realPress(screen.getByTestId('switch-selection'));
                expect(view.selected()).toBe(1);
                expect(view.laneValue(1, '1', typed.field), `${typed.field} selection change`).toBe(typed.to);
                expect(view.stepCount(), `${typed.field} selection change`).toBe(1);
                cleanup();
            }
        }
    });
});
