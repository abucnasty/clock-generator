import { visibleTiles, type RouteCamera, type ViewSize } from './layoutRouteCamera';
import type { TileRect } from './layoutRouteScene';

export interface FramingTarget {
    readonly key: string;
    readonly rect: TileRect;
}

export interface FramingState {
    /** Whether the stage has a measured non-zero size yet. */
    readonly measured: boolean;
    /** Last measured stage size. */
    readonly size: ViewSize;
    /** Active keyboard focus or tile-cursor target (`null` when keyboard mode is off). */
    readonly focus: FramingTarget | null;
    /** Single selected entity (`null` when none or multiple are selected). */
    readonly selected: FramingTarget | null;
    /** Whether a pointer press (down..up) or touch pinch is currently active. */
    readonly pressing: boolean;
    /** Whether the active press/pinch dragged or pinched the camera. */
    readonly dragged: boolean;
    /** Framing target queued during a press/pinch (or before first measurement). */
    readonly pending: FramingTarget | null;
    /** Camera of the last commit. */
    readonly camera: RouteCamera | null;
    /** Whether full screen was being entered or left at the last commit. */
    readonly full_screen_changing: boolean;
    /**
     * The keys that the user had moved out of view before full screen was last entered or left, and the camera after it. They
     * stay so while that camera stays, also where the larger stage shows them again: entering and leaving gives back the same view.
     */
    readonly moved_away: { readonly keys: readonly string[]; readonly camera: RouteCamera | null };
}

export type FramingEvent =
    /**
     * Render-commit transition for `keep_selection_in_view`:
     * 1. `focus_moved`: keyboard focus or key cursor moved -> frame it.
     * 2. `selected` changed to another entity -> frame it (even if keyboard focus already stood on it).
     * 3. `size` changed -> frame keyboard focus if active, otherwise the selected entity.
     * Events 2 and 3 in one commit produce one move at the new size. Nothing else asks for a move.
     * A `size` change that comes from entering or leaving full screen does not frame what the user had moved out of view.
     */
    | {
        readonly kind: 'commit_changes';
        readonly focus_moved?: FramingTarget | null;
        readonly focus?: FramingTarget | null;
        readonly selected?: FramingTarget | null;
        readonly size?: ViewSize;
        readonly camera?: RouteCamera;
        /** Full screen was entered or left, and the browser has not yet laid the stage out for it. */
        readonly full_screen_changing?: boolean;
    }
    /** Pointer press started (down) or touch pinch started: freezes automatic moves until release. */
    | { readonly kind: 'press_start' }
    /** User dragged or pinched during the active press: manual move wins and drops any queued request. */
    | { readonly kind: 'press_drag' }
    /** Pointer press or touch pinch ended: flushes queued request only if the user did not drag/pinch. */
    | { readonly kind: 'press_end' };

export interface FramingStep {
    readonly state: FramingState;
    readonly frame: FramingTarget | null;
}

export function initialFramingState(): FramingState {
    return {
        measured: false,
        size: { width: 0, height: 0 },
        focus: null,
        selected: null,
        pressing: false,
        dragged: false,
        pending: null,
        camera: null,
        full_screen_changing: false,
        moved_away: { keys: [], camera: null },
    };
}

/** The targets whose centre does not show: an edge that is left at the border of the stage does not hold the view. */
function outOfView(camera: RouteCamera, size: ViewSize, targets: readonly (FramingTarget | null)[]): string[] {
    const seen = visibleTiles(camera, size);
    return targets.flatMap(target => {
        if (target === null) return [];
        const x = (target.rect.min_x + target.rect.max_x) / 2, y = (target.rect.min_y + target.rect.max_y) / 2;
        return x >= seen.min_x && x <= seen.max_x && y >= seen.min_y && y <= seen.max_y ? [] : [target.key];
    });
}

function requestFrame(next: FramingState, target: FramingTarget | null): FramingStep {
    if (target === null) return { state: next, frame: null };
    if (!next.measured) return { state: { ...next, pending: target }, frame: null };
    if (next.pressing) {
        return { state: next.dragged ? next : { ...next, pending: target }, frame: null };
    }
    return { state: { ...next, pending: null }, frame: target };
}

function dropPendingIfStale(pending: FramingTarget | null, cleared: FramingTarget | null, kept: FramingTarget | null): FramingTarget | null {
    if (pending === null || cleared === null) return pending;
    if (pending.key === cleared.key && kept?.key !== cleared.key) return null;
    return pending;
}

/**
 * Pure event-driven decision for `keep_selection_in_view`.
 * Only explicit focus-move, selection-change, and stage-resize events ask for a view move.
 * Between pointer down and up (or during a pinch), requests wait for release and are dropped if the user dragged or pinched.
 */
export function stepFraming(state: FramingState, event: FramingEvent): FramingStep {
    switch (event.kind) {
        case 'press_start':
            return { state: { ...state, pressing: true, dragged: false }, frame: null };

        case 'press_drag':
            if (!state.pressing) return { state, frame: null };
            return { state: { ...state, dragged: true, pending: null }, frame: null };

        case 'press_end': {
            if (!state.pressing) return { state, frame: null };
            const queued = state.dragged ? null : state.pending;
            const next: FramingState = { ...state, pressing: false, dragged: false, pending: null };
            return queued !== null && next.measured ? { state: next, frame: queued } : { state: next, frame: null };
        }

        case 'commit_changes': {
            const size_changed = event.size !== undefined
                && (!state.measured || event.size.width !== state.size.width || event.size.height !== state.size.height);
            const next_measured = state.measured || event.size !== undefined;
            const next_size = event.size ?? state.size;
            const moved_focus = event.focus_moved ?? null;
            const next_focus = moved_focus ?? (event.focus !== undefined ? event.focus : state.focus);
            const next_selected = event.selected !== undefined ? event.selected : state.selected;
            const selection_changed_to_entity = event.selected !== undefined
                && event.selected !== null
                && event.selected.key !== state.selected?.key;
            const selection_cleared = event.selected === null && state.selected !== null;
            const focus_cleared = moved_focus === null && event.focus === null && state.focus !== null;

            let pending = state.pending;
            if (selection_cleared) pending = dropPendingIfStale(pending, state.selected, next_focus);
            if (focus_cleared) pending = dropPendingIfStale(pending, state.focus, next_selected);

            // Judged once, with the camera and the size from before the change; the commit that brings the new size still belongs to it
            const full_screen_changing = event.full_screen_changing === true;
            const by_full_screen = full_screen_changing || state.full_screen_changing;
            let away = state.moved_away.keys;
            if (full_screen_changing && !state.full_screen_changing) {
                away = [
                    ...(state.camera === state.moved_away.camera ? away : []),
                    ...(state.measured && state.camera !== null ? outOfView(state.camera, state.size, [next_focus, next_selected]) : []),
                ];
            }
            const framed_key = selection_changed_to_entity ? event.selected!.key : moved_focus?.key;
            if (framed_key !== undefined) away = away.filter(key => key !== framed_key);
            const next_camera = event.camera ?? state.camera;

            const next: FramingState = {
                ...state,
                measured: next_measured,
                size: next_size,
                focus: next_focus,
                selected: next_selected,
                pending,
                camera: next_camera,
                full_screen_changing,
                moved_away: { keys: away, camera: by_full_screen ? next_camera : state.moved_away.camera },
            };

            let target: FramingTarget | null = null;
            if (selection_changed_to_entity) target = event.selected!;
            else if (moved_focus !== null) target = moved_focus;
            else if (size_changed) {
                target = next_focus ?? next_selected ?? (state.measured ? null : pending);
                if (by_full_screen && target !== null && away.includes(target.key)) target = null;
            }

            return requestFrame(next, target);
        }
    }
}
