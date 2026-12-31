import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BuildView } from '@/components/BuildPanel';
import { removeEntities, turnEntities, type EditData, type EditOutcome, type LayoutEdit } from 'clock-generator/light';
import type { Config, LayoutBuild, LayoutBuildRead } from 'clock-generator/browser';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { useNotify } from '@/hooks/useMessages';
import type { ConfigFormData } from '@/utils/configForm/formData';
import { editedTo, type LayoutChange } from '@/utils/configForm/layoutForm';
import type { LayoutRead } from '@/worker/layoutTypes';
import { askEngine } from '@/worker/engineClient';
import { entitySceneInputOf } from '@/utils/layoutEntityDetails';
import { entityKey, entitySceneOf } from '@/utils/layoutEntityScene';
import type { RouteCamera } from '@/utils/layoutRouteCamera';
import type { PictureHandle } from '@/utils/layoutTools';
import { countOf } from '@/utils/undoSnapshot';
import { entriesOf, type BuildEditor, type Editor, type EditorPart, type HeldTool } from './editorPart';
import { editorEntitiesOf, firstOfEach, type SettingsKind } from './model/entities';
import { ownDetailsByNumber, readEntityTypeMapOf, useBuildFacts } from './model/facts';
import { overridesOf } from './model/overrides';
import { hasStaleReadType, resolvedFieldOf, withOpenEdits } from './model/resolved';
import type { ChoiceStorage } from './pictureLayers/pictureChoices';
import { useMachineRates } from './pictureLayers/useMachineRates';
import { usePictureCamera } from './pictureLayers/usePictureCamera';
import { usePictureChoices } from './pictureLayers/usePictureChoices';

/** The open build and its edits, as the form gives them */
export interface EditedLayout {
    build: LayoutBuild;
    read: LayoutRead | null;
    edit: (change: LayoutChange, joins?: string) => EditOutcome | null;
    passEditsThrough: (step: { step: (change: LayoutChange) => LayoutChange; onRefused: (reason: string) => void } | null) => void;
    undo: () => void;
    redo: () => void;
    can_undo: boolean;
    can_redo: boolean;
}

/** For an edit that a part changes before the game data is there */
const STILL_LOADING = 'The game data is still loading. Try again in a moment.';

const NOTHING: ReadonlySet<number> = new Set();

/** What the edits need of the game data, asked once for the page; null until it is there */
function useEditData(): EditData | null {
    const [data, setData] = useState<EditData | null>(null);
    useEffect(() => {
        let live = true;
        askEngine({ kind: 'layout-edit-data' }).then(answer => { if (live) setData(answer); }, error => console.error('Edit data error:', error));
        return () => { live = false; };
    }, []);
    return data;
}

/** The last read with rows. The build is read anew after each edit, and what is shown must not go meanwhile. */
function useLastRead(read: LayoutRead | null): LayoutBuildRead | null {
    const [last, setLast] = useState<LayoutBuildRead | null>(null);
    const now = read?.kind === 'read' ? read : null;
    if (now !== null && now !== last) setLast(now);
    return now ?? last;
}

/** The state of the Layout view: the entities of the open build with their rows, the selection, the tool in hand and the picture */
export function useLayoutEditor(layout: EditedLayout, rows: ConfigFormData, config: Config, storage: ChoiceStorage, parts: readonly EditorPart[], view: BuildView) {
    const { build, edit: change, passEditsThrough, undo, redo, can_undo, can_redo } = layout;
    const notify = useNotify();
    const crafting_machines = useCraftingMachines();
    const edit_data = useEditData();
    const read = useLastRead(layout.read);
    const { machines, inserters, belts, chests, drills } = rows;
    const read_entity_type_of = useMemo(() => readEntityTypeMapOf(read), [read]);
    const raw_entities = useMemo(() => editorEntitiesOf(build, { machines, inserters, belts, chests, drills }, read_entity_type_of), [build, machines, inserters, belts, chests, drills, read_entity_type_of]);
    const facts = useBuildFacts(build, read, layout.read);
    const entities = useMemo(() => withOpenEdits(raw_entities, facts), [raw_entities, facts]);
    const by_number = useMemo(() => new Map(entities.map(entity => [entity.entity_number, entity])), [entities]);
    const entityOf = useCallback((entity_number: number) => by_number.get(entity_number) ?? null, [by_number]);
    const layers = useMemo(() => entriesOf(parts, part => part.layers), [parts]);
    const { rate_view, setRateView, look, setLook, layers_on, toggleLayer, resetLayers } = usePictureChoices(storage, layers);
    const rates = useMachineRates(entities, config, rate_view);
    const scene = useMemo(() => {
        const input = entitySceneInputOf({ build, read, rates, crafting_machines });
        const own_details = ownDetailsByNumber(build);
        // Picture reads values directly from each entity's resolved `row` (and live `ownDetailsOf` when its type changed since the last read).
        const details = new Map(entities.map(entity => {
            const stale_type = hasStaleReadType(entity, facts);
            const base = stale_type
                ? (own_details.get(entity.entity_number) ?? {})
                : (input.details.get(entity.entity_number) ?? {});
            const active = overridesOf(entity, crafting_machines);
            const overridden = active.map(({ name }) =>
                name === 'crafting_speed' ? 'speed' as const
                    : name === 'productivity' ? 'productivity' as const
                        : 'other' as const);
            const unique_overridden = overridden.length > 0 ? [...new Set(overridden)] : undefined;
            const speed_val = entity.kind === 'machine'
                ? entity.row?.crafting_speed
                : entity.kind === 'chest' && entity.row?.type === 'rocket-silo'
                    ? entity.row.crafting_speed
                    : undefined;
            const prod_val = entity.kind === 'machine'
                ? entity.row?.productivity
                : entity.kind === 'drill'
                    ? entity.row?.productivity
                    : entity.kind === 'chest' && entity.row?.type === 'rocket-silo'
                        ? entity.row.productivity
                        : undefined;
            const hand_val = entity.kind === 'inserter'
                ? (entity.row !== null ? entity.row.stack_size : resolvedFieldOf(entity, facts, 'override_stack_size').value ?? undefined)
                : undefined;
            const belt_lanes = entity.kind === 'belt' && entity.row !== null && !stale_type
                ? (() => {
                    const belt_row = entity.row;
                    const stated_belt = facts.beltOf(entity);
                    const laneItemOf = (physical: 1 | 2) => {
                        const at = stated_belt?.lanes[physical - 1].at;
                        const lane_row = at != null ? belt_row.lanes[at] : undefined;
                        if (lane_row === undefined) return base.lanes?.[physical - 1] ?? { items: [] };
                        return lane_row.ingredient === null ? { items: [] } : { items: [lane_row.ingredient] };
                    };
                    return [laneItemOf(1), laneItemOf(2)] as [typeof laneItemOf extends (p: 1 | 2) => infer T ? T : never, typeof laneItemOf extends (p: 1 | 2) => infer T ? T : never];
                })()
                : base.lanes;
            const { speed: _bs, productivity: _bp, hand: _bh, lanes: _bl, ...rest } = base;
            void _bs;
            void _bp;
            void _bh;
            void _bl;
            return [entity.entity_number, {
                ...rest,
                ...(entity.id !== null && { number: entity.id }),
                ...(speed_val !== undefined && { speed: speed_val }),
                ...(prod_val !== undefined && { productivity: prod_val }),
                ...(hand_val !== undefined && { hand: hand_val }),
                ...(belt_lanes !== undefined && { lanes: belt_lanes }),
                ...(unique_overridden !== undefined ? { overridden: unique_overridden } : base.overridden !== undefined ? { overridden: undefined } : {}),
            }];
        }));
        const lines = input.lines.map(line => {
            const first_entity = by_number.get(line.first);
            if (first_entity === undefined || first_entity.kind !== 'belt') return line;
            if (hasStaleReadType(first_entity, facts)) return { ...line, stacks: [null, null] as const };
            const row = first_entity.row;
            if (row === null) return line;
            const stated_belt = facts.beltOf(first_entity);
            const stackOf = (physical: 1 | 2) => {
                const at = stated_belt?.lanes[physical - 1].at;
                return at != null ? (row.lanes[at]?.stack_size ?? null) : null;
            };
            return { ...line, stacks: [stackOf(1), stackOf(2)] as const };
        });
        return entitySceneOf({ ...input, details, lines });
    }, [build, read, entities, by_number, facts, rates, crafting_machines]);

    const [chosen, setChosen] = useState(NOTHING);
    // an entity that an edit or Undo took away is not selected; the choice comes back with it
    const selection = useMemo(() => new Set([...chosen].filter(entity_number => by_number.has(entity_number))), [chosen, by_number]);
    const [pointed, setPointed] = useState(NOTHING);
    const [settings_closed, setSettingsClosed] = useState(false);
    const select = useCallback((entity_numbers: Iterable<number>) => {
        setChosen(new Set(entity_numbers));
        setSettingsClosed(false);
        // the settings take the place of the row that the pointer was on, which then never tells that it left
        setPointed(NOTHING);
    }, []);
    const selected = useMemo(() => {
        const each = firstOfEach(entities.filter(({ entity_number }) => selection.has(entity_number)));
        return each.length === 1 ? each[0] : null;
    }, [entities, selection]);
    const selected_many = useMemo(() => {
        const each = firstOfEach(entities.filter(({ entity_number }) => selection.has(entity_number)));
        if (each.length <= 1) return null;
        const kind = each[0].kind;
        if (!each.every(entity => entity.kind === kind)) return null;
        return entriesOf(parts, part => part.multi_tabs).some(tab => tab.kind === kind) ? each : null;
    }, [entities, selection, parts]);
    const point = useCallback((entity_numbers: Iterable<number>) => setPointed(new Set(entity_numbers)), []);

    // the picture beside the List is another one: each view keeps its place and zoom
    const [cameras, setCameras] = useState<Partial<Record<BuildView, RouteCamera | null>>>({});
    const camera = cameras[view] ?? null;
    const setCamera = useCallback((next: RouteCamera | null) => setCameras(each => ({ ...each, [view]: next })), [view]);
    const [fitted, setFitted] = useState<RouteCamera | null>(null);
    const shown_camera = camera ?? fitted;
    const [picture_size, setPictureSize] = useState({ width: 800, height: 600 });
    const picture_ref = useRef<PictureHandle | null>(null);
    const picture = useCallback(() => picture_ref.current, []);
    const [tabs, setTabs] = useState<Partial<Record<SettingsKind, string>>>({});
    const tabOf = useCallback((kind: SettingsKind) => tabs[kind] ?? null, [tabs]);
    const openTab = useCallback((kind: SettingsKind, key: string) => setTabs(open => ({ ...open, [kind]: key })), []);

    // what a tool in hand, the keys and the buttons call long after the render that gave it to them
    const current = useRef<Editor>(null!);
    const { focusSelection, following, setFollowing, showWhole } = usePictureCamera(current, selection, setCamera);
    const isLostFocus = (active: Element | null) =>
        active === null
        || active === document.body
        || !active.isConnected
        || ((active instanceof HTMLButtonElement || active instanceof HTMLInputElement || active instanceof HTMLSelectElement || active instanceof HTMLTextAreaElement) && active.disabled);
    const pending_focus = useRef<'issues' | 'settings' | 'picture' | null>(null);
    const keepFocus = useCallback((preferred?: 'issues' | 'settings') => {
        pending_focus.current = preferred ?? 'picture';
    }, []);
    useLayoutEffect(() => {
        const preferred = pending_focus.current;
        if (preferred === null) return;
        pending_focus.current = null;
        if (isLostFocus(document.activeElement)) {
            const target = (preferred === 'issues' ? document.getElementById('layout-issues') : preferred === 'settings' ? document.getElementById('layout-settings') : null)
                ?? document.querySelector<HTMLElement>('[data-route-diagram]');
            target?.focus({ preventScroll: true });
        }
    });
    const focusArea = () => {
        const active = document.activeElement;
        if (active?.closest('[data-layout-issues]') !== null && active?.closest('[data-layout-issues]') !== undefined) return 'issues' as const;
        if (active?.closest('#layout-settings') !== null && active?.closest('#layout-settings') !== undefined) return 'settings' as const;
        return undefined;
    };
    const [held, setHeld] = useState<{ key: string; tool: HeldTool } | null>(null);
    const tools = useMemo(() => entriesOf(parts, part => part.tools), [parts]);
    const takeTool = useCallback((key: string | null) => {
        const taken = tools.find(tool => tool.key === key);
        setHeld(taken === undefined ? null : { key: taken.key, tool: taken.start(() => current.current) });
        if (taken !== undefined) {
            queueMicrotask(() => {
                const active = document.activeElement;
                if (active === null || active === document.body || active.closest('[data-layout-editor]') !== null) {
                    document.querySelector<HTMLElement>('[data-route-diagram]')?.focus({ preventScroll: true });
                }
            });
        }
    }, [tools]);

    const edit = useCallback((wanted: LayoutEdit, joins?: string): EditOutcome | null => {
        // the Diagram only looks and selects, whatever stands beside it
        if (edit_data === null || view === 'diagram') return null;
        const area = focusArea();
        const outcome = change(open => wanted(open, edit_data), joins);
        if (outcome?.kind === 'edited') keepFocus(area);
        return outcome;
    }, [edit_data, change, view, keepFocus]);
    /** The edit as the parts change it before it is made */
    const throughParts = useCallback((wanted: LayoutEdit) => parts.reduce((before, part) => part.editStep?.(before, current.current) ?? before, wanted), [parts]);
    const tryEdit = useCallback((wanted: LayoutEdit) => edit_data === null ? null : throughParts(wanted)(current.current.build, edit_data), [edit_data, throughParts]);
    // the setpoint, the research and the Advanced settings are edited outside the editor, and go through the parts all the same
    useLayoutEffect(() => {
        const onRefused = (text: string) => notify({ severity: 'warning', text });
        passEditsThrough({ onRefused, step: made => {
            const wanted: LayoutEdit = open => made(open);
            const stepped = throughParts(wanted);
            if (stepped === wanted) return made;
            if (edit_data !== null) return open => stepped(open, edit_data);
            onRefused(STILL_LOADING);
            return editedTo;
        } });
        return () => passEditsThrough(null);
    }, [edit_data, throughParts, passEditsThrough, notify]);
    const turn = useCallback((quarters: 1 | -1 = 1) => {
        if (held !== null) held.tool.turn?.(quarters);
        else if (current.current.selection.size > 0) {
            const count = current.current.selection.size;
            const outcome = edit(turnEntities([...current.current.selection], quarters));
            if (outcome?.kind === 'edited') picture_ref.current?.say(`${countOf(count, 'entity', 'entities')} turned`);
        }
    }, [held, edit]);
    const removal_seq = useRef(0);
    const [removal, setRemoval] = useState<{ count: number; seq: number } | null>(null);
    const remove = useCallback(() => {
        if (current.current.selection.size > 0) {
            const count = current.current.selection.size;
            const outcome = edit(removeEntities([...current.current.selection]));
            if (outcome?.kind === 'edited') {
                setRemoval({ count, seq: ++removal_seq.current });
                keepFocus();
            }
        }
    }, [edit, keepFocus]);
    const clearRemoval = useCallback((seq: number) => {
        setRemoval(current => current?.seq === seq ? null : current);
    }, []);
    const undoWithFocus = useCallback(() => {
        setRemoval(null);
        undo();
        picture_ref.current?.say('Undone');
        keepFocus();
    }, [undo, keepFocus]);
    const redoWithFocus = useCallback(() => {
        setRemoval(null);
        redo();
        picture_ref.current?.say('Redone');
        keepFocus();
    }, [redo, keepFocus]);
    const tool = held?.key ?? null;
    const build_editor = useMemo((): BuildEditor => ({
        view, build, facts, entities, entityOf, scene, selection, select, selected, pointed, point,
        edit, tryEdit, edit_data, undo: undoWithFocus, redo: redoWithFocus, can_undo, can_redo, tool, takeTool, turn, remove,
        rate_view, setRateView, rates, look, setLook, layers_on, toggleLayer, resetLayers, setCamera, showWhole, focusSelection, following, setFollowing, picture_size, picture, tabOf, openTab,
    }), [view, build, facts, entities, entityOf, scene, selection, select, selected, pointed, point, edit, tryEdit, edit_data, undoWithFocus, redoWithFocus, can_undo, can_redo, tool, takeTool, turn, remove,
        rate_view, setRateView, rates, look, setLook, layers_on, toggleLayer, resetLayers, setCamera, showWhole, focusSelection, following, setFollowing, picture_size, picture, tabOf, openTab]);
    const editor = useMemo((): Editor => ({ ...build_editor, camera, shown_camera }), [build_editor, camera, shown_camera]);
    useLayoutEffect(() => { current.current = editor; });

    // the picture has its entities by key
    const selected_keys = useMemo(() => new Set([...selection].map(entityKey)), [selection]);
    const selectKeys = useCallback((keys: ReadonlySet<string>) => select(current.current.entities.filter(({ key }) => keys.has(key)).map(({ entity_number }) => entity_number)), [select]);
    return {
        editor, build_editor, picture_ref, held: held?.tool ?? null, selected_keys, selectKeys, setPictureSize, setFitted, removal, clearRemoval,
        settings: settings_closed ? null : selected,
        selected_many,
        settings_many: settings_closed ? null : selected_many,
        closeSettings: useCallback(() => setSettingsClosed(true), []),
    };
}
export type LayoutEditorState = ReturnType<typeof useLayoutEditor>;
