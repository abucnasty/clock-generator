import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { BuildView } from '@/components/BuildPanel';
import { isPositiveRate, removeEntities, turnEntities, type EditData, type EditOutcome, type LayoutEdit } from 'clock-generator/light';
import type { Config, LayoutBuild, LayoutBuildRead, TargetRefusal } from 'clock-generator/browser';
import { useCraftingMachines } from '@/hooks/useCraftingMachines';
import { useGameNames } from '@/hooks/useGameNames';
import { useNotify } from '@/hooks/useMessages';
import type { BuildValidationIssue } from '@/utils/buildValidation';
import type { ConfigFormData } from '@/utils/configForm/formData';
import { editedTo, type LayoutChange } from '@/utils/configForm/layoutForm';
import type { LayoutRead } from '@/worker/layoutTypes';
import { askEngine } from '@/worker/engineClient';
import { entitySceneInputOf } from '@/utils/layoutEntityDetails';
import { entityKey, entitySceneOf } from '@/utils/layoutEntityScene';
import type { RouteCamera } from '@/utils/layoutRouteCamera';
import type { PictureHandle } from '@/utils/layoutTools';
import { countOf } from '@/utils/undoSnapshot';
import { LAYOUT_TILE_PX } from '@/utils/layoutBounds';
import { entriesOf, type BuildEditor, type Editor, type EditorPart, type HeldTool } from './editorPart';
import { buildStateOf, SETTLED_LAYOUT_WAIT, type BuildState, type LayoutWait } from './model/buildState';
import { publishBuildState } from './model/buildStateStore';
import { editorEntitiesOf, firstOfEach, type SettingsKind } from './model/entities';
import { isEmptyBuild, readEntityTypeMapOf, useBuildFacts } from './model/facts';
import { overridesOf } from './model/overrides';
import { readHandOf } from './model/resolved';
import { canUseCommand, canUseTool, useIsNarrow } from './narrow';
import { beltLaneAt, LANE_CLICK_TILE_PX } from './pictureLayers/beltRoute';
import type { ChoiceStorage } from './pictureLayers/pictureChoices';
import { useBeltTargetRates } from './pictureLayers/useBeltTargetRates';
import { useMachineRates, useSetpointLimits } from './pictureLayers/useMachineRates';
import { usePictureCamera } from './pictureLayers/usePictureCamera';
import { usePictureChoices } from './pictureLayers/usePictureChoices';
import { allQuestionsOf, hasBlockingQuestions } from './questions/questionState';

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

/** The last read with rows and the build that it is of. The build is read anew after each edit, and what is shown must not go meanwhile. */
function useLastRead(build: LayoutBuild, read: LayoutRead | null): { read: LayoutBuildRead; build: LayoutBuild } | null {
    const [last, setLast] = useState<{ read: LayoutBuildRead; build: LayoutBuild } | null>(null);
    if (isEmptyBuild(build)) {
        if (last !== null) setLast(null);
        return null;
    }
    if (read?.kind !== 'read' || read === last?.read) return last;
    const now = { read, build };
    setLast(now);
    return now;
}

/** The state of the Layout view: the entities of the open build with their rows, the selection, the tool in hand and the picture */
export function useLayoutEditor(layout: EditedLayout, rows: ConfigFormData, config: Config, validation_issues: readonly BuildValidationIssue[], storage: ChoiceStorage, parts: readonly EditorPart[], view: BuildView, wait: LayoutWait = SETTLED_LAYOUT_WAIT, target_refusal?: TargetRefusal) {
    const { build, edit: change, passEditsThrough, undo, redo, can_undo, can_redo } = layout;
    const narrow = useIsNarrow();
    const notify = useNotify();
    const crafting_machines = useCraftingMachines();
    const { itemLabel, names } = useGameNames();
    const edit_data = useEditData();
    const last = useLastRead(build, layout.read);
    const read = last?.read ?? null;
    const { machines, inserters, belts, chests, drills } = rows;
    const read_entity_type_of = useMemo(() => readEntityTypeMapOf(read), [read]);
    const entities = useMemo(() => editorEntitiesOf(build, { machines, inserters, belts, chests, drills }, read_entity_type_of), [build, machines, inserters, belts, chests, drills, read_entity_type_of]);
    const by_number = useMemo(() => new Map(entities.map(entity => [entity.entity_number, entity])), [entities]);
    const entityOf = useCallback((entity_number: number) => by_number.get(entity_number) ?? null, [by_number]);
    const facts = useBuildFacts(build, read, layout.read, can_undo);

    // Snapshot of the last finished read's questions and build state — stays in Updating… until read, coverage and rate limit settle
    const open_questions = useMemo(() => allQuestionsOf(facts, entityOf), [facts, entityOf]);
    const [last_settled_state, setLastSettledState] = useState<BuildState | null>(null);
    const settled_state = useMemo((): BuildState | null => {
        if (isEmptyBuild(build)) return { kind: 'empty' };
        if (layout.read === null || wait.pending) return null;
        return buildStateOf(
            { build, read: layout.read },
            rows.setpoint,
            validation_issues,
            { itemLabel, names, entities, all_validation_issues: validation_issues, query_failures: wait.failures, target_refusal, after_edit: can_undo },
        );
    }, [build, layout.read, wait, target_refusal, rows.setpoint, validation_issues, itemLabel, names, entities, can_undo]);
    if (isEmptyBuild(build)) {
        if (last_settled_state !== null) setLastSettledState(null);
    } else if (settled_state !== null && settled_state !== last_settled_state) {
        setLastSettledState(settled_state);
    }

    const effective_read = layout.read ?? last?.read ?? null;
    const build_state = useMemo((): BuildState => settled_state ?? buildStateOf(
        { build, read: effective_read },
        rows.setpoint,
        validation_issues,
        {
            itemLabel, entities, all_validation_issues: validation_issues,
            reading: true,
            after_edit: can_undo,
            previous: last_settled_state?.kind === 'problems' ? last_settled_state.problems : [],
        },
    ), [settled_state, build, effective_read, rows.setpoint, validation_issues, itemLabel, entities, last_settled_state, can_undo]);
    useLayoutEffect(() => {
        publishBuildState({ build, setpoint: rows.setpoint, validation_issues, state: build_state });
    }, [build, rows.setpoint, validation_issues, build_state]);
    useEffect(() => () => publishBuildState(null), []);
    const layers = useMemo(() => entriesOf(parts, part => part.layers), [parts]);
    const { rate_view, setRateView, look, setLook, layers_on, toggleLayer, resetLayers } = usePictureChoices(storage, layers);
    const { rates, rates_error } = useMachineRates(entities, config, rate_view);
    const setpoint_limits = useSetpointLimits(entities, config);
    const belt_rates_ready = facts.read_ready === true
        && !hasBlockingQuestions(open_questions)
        && config.setpoint.item !== null
        && isPositiveRate(config.setpoint.items_per_second);
    const { rates: belt_rates, status: belt_rates_status, error: belt_rates_error } = useBeltTargetRates(config, facts.belt_rate_hints, belt_rates_ready, look.belts.rates);
    const scene = useMemo(() => {
        // The picture shows the last complete read, whole and unchanged, until the next one is in.
        const input = entitySceneInputOf({ build, read, read_build: last?.build, rates, belt_rates, crafting_machines });
        const details = new Map(entities.map(entity => {
            const { speed: _speed, productivity: _productivity, hand: _hand, overridden: _overridden, ...rest } = input.details.get(entity.entity_number) ?? {};
            void [_speed, _productivity, _hand, _overridden];
            const active = overridesOf(entity, crafting_machines);
            const overridden = active.map(({ name }) =>
                name === 'crafting_speed' ? 'speed' as const
                    : name === 'productivity' ? 'productivity' as const
                        : 'other' as const);
            const speed = entity.kind === 'machine' ? entity.row?.crafting_speed
                : entity.kind === 'chest' && entity.row?.type === 'rocket-silo' ? entity.row.crafting_speed : undefined;
            const productivity = entity.kind === 'machine' || entity.kind === 'drill' ? entity.row?.productivity
                : entity.kind === 'chest' && entity.row?.type === 'rocket-silo' ? entity.row.productivity : undefined;
            const hand = readHandOf(entity, facts);
            return [entity.entity_number, {
                ...rest,
                ...(entity.id !== null && { number: entity.id }),
                ...(speed !== undefined && { speed }),
                ...(productivity !== undefined && { productivity }),
                ...(hand !== null && { hand }),
                ...(overridden.length > 0 && { overridden: [...new Set(overridden)] }),
            }];
        }));
        return entitySceneOf({ ...input, details });
    }, [build, read, last, entities, facts, rates, belt_rates, crafting_machines]);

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
    const [followed, setFollowed] = useState<{ entity_number: number; lane: 1 | 2 } | null>(null);
    const followLane = useCallback((entity_number: number, lane: 1 | 2 | null) => setFollowed(lane === null ? null : { entity_number, lane }), []);
    // it does not come back when its belt is selected again
    if (followed !== null && followed.entity_number !== selected?.entity_number) setFollowed(null);
    const followed_lane = followed?.lane ?? null;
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
    const shown_camera = fitted ?? camera;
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
    // Putting down whatever was in hand when the viewport becomes narrow leaves the build unchanged.
    const active_held = narrow ? null : held;
    if (narrow && held !== null) setHeld(null);
    const takeTool = useCallback((key: string | null) => {
        const taken = tools.find(tool => tool.key === key);
        if (key !== null && !canUseTool(taken ?? key, current.current.narrow)) {
            setHeld(null);
            return;
        }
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
        if (!canUseCommand('turn', current.current.narrow)) return;
        if (active_held !== null) active_held.tool.turn?.(quarters);
        else if (current.current.selection.size > 0) {
            const count = current.current.selection.size;
            const outcome = edit(turnEntities([...current.current.selection], quarters));
            if (outcome?.kind === 'edited') picture_ref.current?.say(`${countOf(count, 'entity', 'entities')} turned`);
        }
    }, [active_held, edit]);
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
    const tool = active_held?.key ?? null;
    const build_editor = useMemo((): BuildEditor => ({
        view, narrow, build, facts, build_state, open_questions, entities, entityOf, scene, selection, select, selected, followed_lane, followLane, pointed, point,
        edit, tryEdit, edit_data, undo: undoWithFocus, redo: redoWithFocus, can_undo, can_redo, tool, takeTool, turn, remove,
        rate_view, setRateView, rates, rates_error, belt_rates_status, belt_rates_error, setpoint_limits, look, setLook, layers_on, toggleLayer, resetLayers, setCamera, showWhole, focusSelection, following, setFollowing, picture_size, picture, tabOf, openTab,
    }), [view, narrow, build, facts, build_state, open_questions, entities, entityOf, scene, selection, select, selected, followed_lane, followLane, pointed, point, edit, tryEdit, edit_data, undoWithFocus, redoWithFocus, can_undo, can_redo, tool, takeTool, turn, remove,
        rate_view, setRateView, rates, rates_error, belt_rates_status, belt_rates_error, setpoint_limits, look, setLook, layers_on, toggleLayer, resetLayers, setCamera, showWhole, focusSelection, following, setFollowing, picture_size, picture, tabOf, openTab]);
    const editor = useMemo((): Editor => ({ ...build_editor, camera, shown_camera }), [build_editor, camera, shown_camera]);
    useLayoutEffect(() => { current.current = editor; });

    // the picture has its entities by key
    const selected_keys = useMemo(() => new Set([...selection].map(entityKey)), [selection]);
    /** A click on a lane of a belt also follows that lane from there; one between the lanes, or on a belt too small to aim at a lane, shows the whole belt */
    const followClicked = useCallback(([key]: ReadonlySet<string>, at?: { x: number; y: number }) => {
        const { scene, shown_camera } = current.current;
        const item = scene.by_key.get(key);
        if (at === undefined || item?.kind !== 'piece') return;
        const is_aimed = shown_camera !== null && shown_camera.zoom * LAYOUT_TILE_PX >= LANE_CLICK_TILE_PX;
        followLane(item.piece.entity_number, is_aimed ? beltLaneAt(item.piece, at) : null);
    }, [followLane]);
    const selectKeys = useCallback((keys: ReadonlySet<string>, at?: { x: number; y: number }) => {
        select(current.current.entities.filter(({ key }) => keys.has(key)).map(({ entity_number }) => entity_number));
        followClicked(keys, at);
    }, [select, followClicked]);
    return {
        editor, build_editor, picture_ref, held: active_held?.tool ?? null, selected_keys, selectKeys, setPictureSize, setFitted, removal, clearRemoval,
        settings: settings_closed ? null : selected,
        selected_many,
        settings_many: settings_closed ? null : selected_many,
        closeSettings: useCallback(() => setSettingsClosed(true), []),
        selectSameKeys: useCallback((keys: ReadonlySet<string>, at?: { x: number; y: number }) => { setSettingsClosed(false); followClicked(keys, at); }, [followClicked]),
    };
}
export type LayoutEditorState = ReturnType<typeof useLayoutEditor>;
