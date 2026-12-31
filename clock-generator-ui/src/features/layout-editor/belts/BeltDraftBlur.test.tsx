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

function makeBuild(field: 'stack_size' | 'supply_rate' | 'secondary_setpoint', value: number): LayoutBuild {
    const start = emptyLayoutForm(inputs.research)._layout!.build;
    const placed = placeEntities([
        at('turbo-transport-belt', 0.5, 0.5, { direction: 4 }), // 1 (holds item)
        at('turbo-transport-belt', 1.5, 0.5, { direction: 4 }), // 2 (selected, holds rates/stack)
        at('stack-inserter', 1.5, 1.5, { direction: 0 }),
        at('assembling-machine-3', 1.5, 3.5),
    ])(start, edit_data);
    if (placed.kind === 'refused') throw new Error(placed.reason);
    const edits: LayoutEdit[] = [
        stateEdit([4], { recipe: { name: 'iron-gear-wheel', quality: 'normal' } }),
        stateBeltEdit(1, { lanes: { 1: { item: itemRef('iron-plate') }, 2: { item: null } } }),
        stateBeltEdit(2, { lanes: { 1: { [field]: value } } }),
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

function pressLikeBrowser(input: Element, target: Element) {
    const down_not_cancelled = fireEvent.mouseDown(target);
    if (down_not_cancelled || document.activeElement !== input) fireEvent.blur(input);
    fireEvent.mouseUp(target);
    fireEvent.click(target);
}

function mountPanel(initial: LayoutBuild) {
    const state = {
        history: [initial],
        index: 0,
        last_joins: null as string | null,
        selected: 2,
        tab: 'lanes' as 'lanes' | 'general',
    };
    const controls: { undo: () => void; setTab: (tab: 'lanes' | 'general') => void } = {
        undo: () => {},
        setTab: () => {},
    };
    function Harness() {
        const [build, setBuild] = useState(initial);
        const [tab, setTab] = useState<'lanes' | 'general'>('lanes');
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
        controls.setTab = next => {
            history_ref.current.tab = next;
            setTab(next);
        };

        const editor = {
            build: numbered,
            entities,
            facts,
            edit_data,
            view: 'layout',
            edit,
            tryEdit: (wanted: LayoutEdit) => wanted(build, edit_data),
            entityOf: (num: number) => entities.find(item => item.entity_number === num) ?? null,
            select: (nums: readonly number[]) => {
                if (nums.length > 0) {
                    history_ref.current.selected = nums[0];
                    setSelected(nums[0]);
                }
            },
            point: () => {},
            picture: () => null,
            openTab: (_kind: string, next: string) => controls.setTab(next === 'general' ? 'general' : 'lanes'),
        } as unknown as BuildEditor;

        return (
            <BuildEditorContext value={{ editor, parts: [] }}>
                <FieldDraftsProvider entities={entities} beltOf={facts.beltOf}>
                    <button type="button" onClick={() => controls.setTab('general')}>General tab</button>
                    {tab === 'lanes' ? <BeltLanesTab entity={entity} /> : <BeltGeneralTab entity={entity} />}
                </FieldDraftsProvider>
            </BuildEditorContext>
        );
    }

    render(<Harness />);
    const saved = (num: number) => recordsIn(state.history[state.index]).find(ent => ent.entity_number === num) as unknown as Record<string, unknown>;
    return {
        saved,
        stepCount: () => state.index,
        undo: () => act(() => { controls.undo(); }),
    };
}

describe('belt typed draft blur rule', () => {
    const typed_fields = [
        { field: 'stack_size' as const, label: 'Stack size, Belt 1, lane 1', from: 2, to_text: '3', to: 3, own_action: /Reset/ },
        { field: 'supply_rate' as const, label: 'Supply rate /s, Belt 1, lane 1', from: 12, to_text: '15', to: 15, own_action: /Reset/ },
        { field: 'secondary_setpoint' as const, label: 'Secondary setpoint /s, Belt 1, lane 1', from: 12, to_text: '15', to: 15, own_action: /^Clear$/ },
    ];

    it('drops the draft in one Undo step when clicking a field own Reset or Clear', () => {
        for (const typed of typed_fields) {
            const view = mountPanel(makeBuild(typed.field, typed.from));
            const lane1 = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
            const input = lane1.getByRole('spinbutton', { name: typed.label });
            act(() => { (input as HTMLElement).focus(); });
            fireEvent.change(input, { target: { value: typed.to_text } });
            const own = lane1.getByRole('button', { name: typed.own_action });
            pressLikeBrowser(input, own);
            expect(view.stepCount(), typed.field).toBe(1);
            expect((view.saved(2).lanes as Record<string, Record<string, unknown>>)?.['1']?.[typed.field]).toBeUndefined();
            view.undo();
            expect((view.saved(2).lanes as Record<string, Record<string, unknown>>)['1'][typed.field]).toBe(typed.from);
            cleanup();
        }
    });

    it('commits a valid draft as its own Undo step before every other panel control (3 x 8)', async () => {
        const other_controls: {
            name: string;
            edits: boolean;
            run: (input: Element) => Promise<void>;
            check: (t1: Record<string, unknown>, t2: Record<string, unknown>) => void;
        }[] = [
            {
                name: 'Mark as empty',
                edits: true,
                run: async input => {
                    const btn = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement).getByRole('button', { name: 'Mark as empty, Belt 1, lane 1' });
                    pressLikeBrowser(input, btn);
                },
                check: t1 => expect((t1.lanes as Record<string, { item?: unknown }>)['1'].item).toBeNull(),
            },
            {
                name: 'Use automatic item',
                edits: true,
                run: async input => {
                    const btn = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement).getByRole('button', { name: 'Use automatic item' });
                    pressLikeBrowser(input, btn);
                },
                check: t1 => expect((t1.lanes as Record<string, { item?: unknown }>)['1']?.item).toBeUndefined(),
            },
            {
                name: 'Item picker',
                edits: true,
                run: async input => {
                    const btn = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement).getByRole('button', { name: 'Item, Belt 1, lane 1' });
                    pressLikeBrowser(input, btn);
                },
                check: t1 => expect((t1.lanes as Record<string, { item?: unknown }>)['1'].item).toEqual(itemRef('copper-plate')),
            },
            {
                name: 'Lane end',
                edits: true,
                run: async input => {
                    const combo = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement).getByRole('combobox', { name: 'Lane end, Belt 1, lane 1' });
                    pressLikeBrowser(input, combo);
                    const listbox = await screen.findByRole('listbox');
                    fireEvent.click(within(listbox).getByRole('option', { name: /^Infinite$/ }));
                },
                check: (_t1, t2) => expect((t2.lanes as Record<string, { lane_end?: string }>)['1'].lane_end).toBe('infinite'),
            },
            {
                name: 'Sharing',
                edits: true,
                run: async input => {
                    const combo = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement).getByRole('combobox', { name: 'Sharing, Belt 1, lane 1' });
                    pressLikeBrowser(input, combo);
                    const listbox = await screen.findByRole('listbox');
                    fireEvent.click(within(listbox).getByRole('option', { name: /^Per copy$/ }));
                },
                check: (_t1, t2) => expect((t2.lanes as Record<string, { sharing?: string }>)['1'].sharing).toBe('per_copy'),
            },
            {
                name: 'Line tier',
                edits: true,
                run: async input => {
                    pressLikeBrowser(input, screen.getByRole('button', { name: 'General tab' }));
                    const combo = screen.getByRole('combobox', { name: 'Line tier' });
                    fireEvent.mouseDown(combo);
                    const listbox = await screen.findByRole('listbox');
                    fireEvent.click(within(listbox).getByRole('option', { name: /Blue/ }));
                },
                check: (t1, t2) => {
                    expect(t1.prototype).toBe('express-transport-belt');
                    expect(t2.prototype).toBe('express-transport-belt');
                },
            },
            {
                name: 'General tab',
                edits: false,
                run: async input => { pressLikeBrowser(input, screen.getByRole('button', { name: 'General tab' })); },
                check: () => {},
            },
            {
                name: 'tile #1 link',
                edits: false,
                run: async input => {
                    const link = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement).getByRole('button', { name: 'tile #1' });
                    pressLikeBrowser(input, link);
                },
                check: () => {},
            },
        ];

        for (const typed of typed_fields) {
            for (const control of other_controls) {
                const view = mountPanel(makeBuild(typed.field, typed.from));
                const lane1 = within(document.querySelector('[data-belt-lane="1"]') as HTMLElement);
                const input = lane1.getByRole('spinbutton', { name: typed.label });
                act(() => { (input as HTMLElement).focus(); });
                fireEvent.change(input, { target: { value: typed.to_text } });
                await control.run(input);
                const ctx = `${typed.field} -> ${control.name}`;
                expect((view.saved(2).lanes as Record<string, Record<string, unknown>>)['1'][typed.field], ctx).toBe(typed.to);
                control.check(view.saved(1), view.saved(2));
                expect(view.stepCount(), ctx).toBe(control.edits ? 2 : 1);
                if (control.edits) {
                    view.undo();
                    expect((view.saved(2).lanes as Record<string, Record<string, unknown>>)['1'][typed.field], ctx).toBe(typed.to);
                }
                view.undo();
                expect((view.saved(2).lanes as Record<string, Record<string, unknown>>)['1'][typed.field], ctx).toBe(typed.from);
                cleanup();
            }
        }
    });
});
