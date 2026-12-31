// @vitest-environment happy-dom
import { useRef, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

const { edit_data, factorio_data, inputs } = cableLayout(engine);
engine.FactorioDataService.initialize(factorio_data);

vi.setConfig({ testTimeout: 20_000 });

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
 * This guarantees every control kind (Reset, Clear, Remove, Held by tile #1 links, item actions, selects, and tabs)
 * is present at once.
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

/** Real pointer sequence on the pressed node: mouseDown -> focus moves (blur fires) -> mouseUp -> click on that node. */
function realPress(target: HTMLElement, onAfterBlur?: () => void) {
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
    onAfterBlur?.();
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
        // NumberField stepper buttons are non-focusable (tabindex="-1") spinbutton internals.
        const label = element.getAttribute('aria-label');
        if (label === 'Increase' || label === 'Decrease') return false;
        return !element.hasAttribute('disabled') && element.getAttribute('aria-disabled') !== 'true';
    });
}

describe('belt typed draft blur rule (always save valid draft on blur)', () => {
    const typed_fields: {
        field: 'stack_size' | 'supply_rate' | 'secondary_setpoint';
        label: string;
        field_id: string;
        from: number;
        to_text: string;
        to: number;
        invalid_text: string;
        invalid_error: RegExp;
        own_button: RegExp;
    }[] = [
        { field: 'stack_size', label: 'Stack size, Belt 1, lane 1', field_id: 'layout-override-belt-lane-1-stack_size', from: 2, to_text: '3', to: 3, invalid_text: '9', invalid_error: /whole number|between 1 and 4/i, own_button: /^Reset/ },
        { field: 'supply_rate', label: 'Supply rate /s, Belt 1, lane 1', field_id: 'layout-override-belt-lane-1-supply_rate', from: 12, to_text: '15', to: 15, invalid_text: 'abc', invalid_error: /positive|number/i, own_button: /^Reset/ },
        { field: 'secondary_setpoint', label: 'Secondary setpoint /s, Belt 1, lane 1', field_id: 'layout-override-belt-lane-1-secondary_setpoint', from: 12, to_text: '15', to: 15, invalid_text: 'abc', invalid_error: /positive|number/i, own_button: /^Clear$/ },
    ];

    const control_groups = [
        {
            name: 'buttons',
            matches: (element: HTMLElement) => element.getAttribute('role') !== 'combobox' && element.getAttribute('role') !== 'tab',
            check_own: true,
        },
        {
            name: 'comboboxes and tabs',
            matches: (element: HTMLElement) => element.getAttribute('role') === 'combobox' || element.getAttribute('role') === 'tab',
            check_own: false,
        },
    ] as const;

    const matrix_cases = typed_fields.flatMap(typed => control_groups.map(group => ({
        typed,
        group,
        label: `${typed.field} (${group.name})`,
    })));

    it.each(matrix_cases)('always saves a valid $label draft as its own Undo step before every control gathered by role', async ({ typed, group }) => {
        const probe = mountPanel(makeFullBuild());
        const all_probe = panelControls(screen.getByTestId('panel'));
        expect(all_probe.length).toBeGreaterThanOrEqual(15);
        const group_indices = all_probe.flatMap((element, index) => group.matches(element) ? [index] : []);
        expect(group_indices.length, `${typed.field} (${group.name}) must cover controls`).toBeGreaterThan(0);
        expect(probe.selected()).toBe(2);
        cleanup();

        let saw_own = false;
        let saw_holder_link = false;

        for (const index of group_indices) {
            const view = mountPanel(makeFullBuild());
            const panel = screen.getByTestId('panel');
            const controls = panelControls(panel);
            const target = controls[index];
            const own_box = document.getElementById(typed.field_id) as HTMLElement;
            const is_own = own_box.contains(target) && typed.own_button.test(target.textContent ?? '');
            if (is_own) saw_own = true;
            if (target.textContent === 'tile #1') saw_holder_link = true;
            const target_name = `${typed.field} -> ${target.getAttribute('aria-label') || target.textContent || target.tagName}[${index}]`;

            const input = within(panel).getByRole('spinbutton', { name: typed.label });
            act(() => { (input as HTMLElement).focus(); });
            act(() => { fireEvent.change(input, { target: { value: typed.to_text } }); });

            const before_control = view.buildSnapshot();
            realPress(target, () => {
                // One uniform rule for every control: valid draft is saved on blur before click runs.
                expect(view.laneValue(1, '1', typed.field), `${target_name} (after blur)`).toBe(typed.to);
                expect(view.stepCount(), `${target_name} (after blur steps)`).toBe(1);
            });

            if (target.getAttribute('role') === 'combobox') {
                const listbox = screen.queryByRole('listbox');
                if (listbox !== null) {
                    const options = within(listbox).queryAllByRole('option');
                    if (options.length > 1) act(() => { fireEvent.click(options[1]); });
                }
                cleanup();
                continue;
            }

            const changed_twice = view.stepCount() === 2;
            expect(view.stepCount(), target_name).toBeGreaterThanOrEqual(1);
            expect(view.stepCount(), target_name).toBeLessThanOrEqual(2);
            if (is_own) {
                // Own Reset/Clear acts as a deliberate second Undo step.
                expect(view.laneValue(1, '1', typed.field), target_name).toBeUndefined();
                expect(view.stepCount(), target_name).toBe(2);
            }
            if (changed_twice) {
                view.undo();
                expect(view.laneValue(1, '1', typed.field), `${target_name} (undo 1)`).toBe(typed.to);
            }
            view.undo();
            expect(view.laneValue(1, '1', typed.field), `${target_name} (undo 2)`).toBe(typed.from);
            expect(view.buildSnapshot(), target_name).toBe(before_control);
            cleanup();
        }

        if (group.check_own) {
            expect(saw_own, `${typed.field} must test its own Reset/Clear`).toBe(true);
            expect(saw_holder_link, `${typed.field} must test Held by tile #1 links`).toBe(true);
        }
    });

    it('saves on real userEvent.tab() and Shift+Tab, supports Tab+Enter on Reset/Clear, and handles Enter, Escape, picture click, and selection change', async () => {
        const user = userEvent.setup();
        for (const typed of typed_fields) {
            // 1. Real userEvent.tab() and Shift+Tab (natural browser order, nothing forced)
            for (const shift of [false, true]) {
                const view = mountPanel(makeFullBuild());
                const panel = screen.getByTestId('panel');
                const input = within(panel).getByRole('spinbutton', { name: typed.label });
                await user.click(input);
                await user.clear(input);
                await user.type(input, typed.to_text);
                await user.tab({ shift });
                expect(view.laneValue(1, '1', typed.field), `${typed.field} ${shift ? 'Shift+Tab' : 'Tab'}`).toBe(typed.to);
                expect(view.stepCount(), `${typed.field} ${shift ? 'Shift+Tab' : 'Tab'} steps`).toBe(1);
                cleanup();
            }

            // 2. Real Tab straight to own Reset/Clear followed by Enter: saved on Tab, cleared on Enter (2 Undo steps)
            {
                const view = mountPanel(makeFullBuild());
                const panel = screen.getByTestId('panel');
                const own_box = document.getElementById(typed.field_id) as HTMLElement;
                const own = within(own_box).getByRole('button', { name: typed.own_button });
                const input = within(panel).getByRole('spinbutton', { name: typed.label });
                await user.click(input);
                await user.clear(input);
                await user.type(input, typed.to_text);
                await user.tab();
                // On secondary setpoint, the "Held by tile #1" link precedes Clear in tab order.
                if (document.activeElement !== own) await user.tab();
                expect(document.activeElement, `${typed.field} Tab lands on own Reset/Clear`).toBe(own);
                expect(view.laneValue(1, '1', typed.field), `${typed.field} saved on Tab before Enter`).toBe(typed.to);
                await user.keyboard('{Enter}');
                expect(view.laneValue(1, '1', typed.field), `${typed.field} cleared on Enter`).toBeUndefined();
                expect(view.stepCount(), `${typed.field} Tab+Enter steps`).toBe(2);
                view.undo();
                expect(view.laneValue(1, '1', typed.field), `${typed.field} Undo 1 gives typed value`).toBe(typed.to);
                view.undo();
                expect(view.laneValue(1, '1', typed.field), `${typed.field} Undo 2 gives old value`).toBe(typed.from);
                cleanup();
            }

            // 3. Enter commits immediately
            {
                const view = mountPanel(makeFullBuild());
                const panel = screen.getByTestId('panel');
                const input = within(panel).getByRole('spinbutton', { name: typed.label });
                act(() => { (input as HTMLElement).focus(); fireEvent.change(input, { target: { value: typed.to_text } }); });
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
                act(() => { input.focus(); fireEvent.change(input, { target: { value: typed.to_text } }); });
                act(() => { fireEvent.keyDown(input, { key: 'Escape' }); });
                expect(input.value, `${typed.field} Escape`).toBe(typed.to_text);
                act(() => { screen.getByTestId('picture-area').focus(); });
                expect(view.laneValue(1, '1', typed.field), `${typed.field} Escape then blur`).toBe(typed.to);
                cleanup();
            }

            // 5. Picture click & selection change
            for (const target_id of ['picture-area', 'switch-selection'] as const) {
                const view = mountPanel(makeFullBuild());
                const panel = screen.getByTestId('panel');
                const input = within(panel).getByRole('spinbutton', { name: typed.label });
                act(() => { (input as HTMLElement).focus(); fireEvent.change(input, { target: { value: typed.to_text } }); });
                realPress(screen.getByTestId(target_id));
                if (target_id === 'switch-selection') expect(view.selected()).toBe(1);
                expect(view.laneValue(1, '1', typed.field), `${typed.field} ${target_id}`).toBe(typed.to);
                expect(view.stepCount(), `${typed.field} ${target_id}`).toBe(1);
                cleanup();
            }
        }
    });

    it('handles invalid drafts and emptied fields on Tab and on click of own Reset/Clear', async () => {
        const user = userEvent.setup();
        for (const typed of typed_fields) {
            // Invalid draft on Tab: stays with its error, saved value untouched
            {
                const view = mountPanel(makeFullBuild());
                const own_box = document.getElementById(typed.field_id) as HTMLElement;
                const input = within(own_box).getByRole('spinbutton', { name: typed.label }) as HTMLInputElement;
                act(() => { input.focus(); fireEvent.change(input, { target: { value: typed.invalid_text } }); });
                await user.tab();
                expect(input.value, `${typed.field} invalid Tab keeps text`).toBe(typed.invalid_text);
                expect(own_box.textContent, `${typed.field} invalid Tab shows error`).toMatch(typed.invalid_error);
                expect(view.laneValue(1, '1', typed.field), `${typed.field} invalid Tab leaves build`).toBe(typed.from);
                expect(view.stepCount(), `${typed.field} invalid Tab no step`).toBe(0);
                cleanup();
            }

            // Invalid draft on click own Reset/Clear: drops draft and error, clears the field
            {
                const view = mountPanel(makeFullBuild());
                const own_box = document.getElementById(typed.field_id) as HTMLElement;
                const own = within(own_box).getByRole('button', { name: typed.own_button });
                const input = within(own_box).getByRole('spinbutton', { name: typed.label }) as HTMLInputElement;
                act(() => { input.focus(); fireEvent.change(input, { target: { value: typed.invalid_text } }); });
                realPress(own);
                expect(view.laneValue(1, '1', typed.field), `${typed.field} invalid Reset clears`).toBeUndefined();
                expect(own_box.textContent, `${typed.field} invalid Reset drops error`).not.toMatch(typed.invalid_error);
                expect(view.stepCount(), `${typed.field} invalid Reset 1 step`).toBe(1);
                view.undo();
                expect(view.laneValue(1, '1', typed.field), `${typed.field} invalid Reset Undo`).toBe(typed.from);
                cleanup();
            }

            // Emptied field on Tab: clears once
            {
                const view = mountPanel(makeFullBuild());
                const own_box = document.getElementById(typed.field_id) as HTMLElement;
                const input = within(own_box).getByRole('spinbutton', { name: typed.label });
                act(() => { (input as HTMLElement).focus(); fireEvent.change(input, { target: { value: '' } }); });
                await user.tab();
                expect(view.laneValue(1, '1', typed.field), `${typed.field} empty Tab clears`).toBeUndefined();
                expect(view.stepCount(), `${typed.field} empty Tab 1 step`).toBe(1);
                view.undo();
                expect(view.laneValue(1, '1', typed.field), `${typed.field} empty Tab Undo`).toBe(typed.from);
                cleanup();
            }

            // Emptied field on click own Reset/Clear: clears once, NO second empty Undo step
            {
                const view = mountPanel(makeFullBuild());
                const own_box = document.getElementById(typed.field_id) as HTMLElement;
                const own = within(own_box).getByRole('button', { name: typed.own_button });
                const input = within(own_box).getByRole('spinbutton', { name: typed.label });
                act(() => { (input as HTMLElement).focus(); fireEvent.change(input, { target: { value: '' } }); });
                realPress(own);
                expect(view.laneValue(1, '1', typed.field), `${typed.field} empty Reset clears`).toBeUndefined();
                expect(view.stepCount(), `${typed.field} empty Reset 1 step only`).toBe(1);
                view.undo();
                expect(view.laneValue(1, '1', typed.field), `${typed.field} empty Reset Undo`).toBe(typed.from);
                cleanup();
            }
        }
    });
});
