import type { ViewSize } from './layoutRouteCamera';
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
}

export type FramingEvent =
    /** Event 1: keyboard focus moved to an entity or the tile cursor moved. */
    | { readonly kind: 'focus_moved'; readonly target: FramingTarget }
    /** Keyboard focus/ring state updated without moving focus (e.g. pointer down, blur, Tab). Never asks for a move. */
    | { readonly kind: 'focus_set'; readonly target: FramingTarget | null }
    /** Event 2: single selected entity changed to another entity, or cleared (`null`). */
    | { readonly kind: 'selection_changed'; readonly target: FramingTarget | null }
    /** Event 3: stage size changed (panel opened/closed/resized, window resized). */
    | { readonly kind: 'stage_resized'; readonly size: ViewSize }
    /** Combined commit of any Events 1–3 arriving in a single render commit (executes at most one move with the new size). */
    | {
        readonly kind: 'commit_changes';
        readonly focus_moved?: FramingTarget | null;
        readonly focus?: FramingTarget | null;
        readonly selected?: FramingTarget | null;
        readonly size?: ViewSize;
    }
    /** Pointer press started (down) or touch pinch started: freezes automatic moves until release. */
    | { readonly kind: 'press_start' }
    /** User dragged or pinched during the active press: manual move wins and drops any queued request. */
    | { readonly kind: 'press_drag' }
    /** Pointer press or touch pinch ended: flushes queued request only if the user did not drag/pinch. */
    | { readonly kind: 'press_end' }
    /** Zoom, manual pan, filter/layer/speed change, playing frame, or new scene object with the same entities. */
    | { readonly kind: 'noop' };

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
    };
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
 * Pure event-driven decision for `keep_selection_in_view`: only explicit events ask for a view move:
 * 1. Keyboard focus or key cursor moved -> frame it.
 * 2. Selected entity changed to another entity -> frame it (even if keyboard focus already stood on it).
 * 3. Stage size changed -> frame keyboard focus if active, otherwise the selected entity.
 * Events 2 and 3 in one commit produce one move at the new size. Nothing else asks for a move.
 * Between pointer down and up (or during a pinch), requests wait for release and are dropped if the user dragged or pinched.
 */
export function stepFraming(state: FramingState, event: FramingEvent): FramingStep {
    switch (event.kind) {
        case 'noop':
            return { state, frame: null };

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

        case 'focus_set': {
            const pending = event.target === null
                ? dropPendingIfStale(state.pending, state.focus, state.selected)
                : state.pending;
            return { state: { ...state, focus: event.target, pending }, frame: null };
        }

        case 'focus_moved': {
            const next: FramingState = { ...state, focus: event.target };
            return requestFrame(next, event.target);
        }

        case 'selection_changed': {
            const prev = state.selected;
            if (event.target === null) {
                const pending = dropPendingIfStale(state.pending, prev, state.focus);
                return { state: { ...state, selected: null, pending }, frame: null };
            }
            const next: FramingState = { ...state, selected: event.target };
            if (prev !== null && prev.key === event.target.key) {
                return { state: next, frame: null };
            }
            return requestFrame(next, event.target);
        }

        case 'stage_resized': {
            const same = state.measured && state.size.width === event.size.width && state.size.height === event.size.height;
            if (same) return { state, frame: null };
            const next: FramingState = { ...state, measured: true, size: event.size };
            return requestFrame(next, next.focus ?? next.selected ?? next.pending);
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

            const next: FramingState = {
                ...state,
                measured: next_measured,
                size: next_size,
                focus: next_focus,
                selected: next_selected,
                pending,
            };

            let target: FramingTarget | null = null;
            if (selection_changed_to_entity) target = event.selected!;
            else if (moved_focus !== null) target = moved_focus;
            else if (size_changed) target = next_focus ?? next_selected ?? (state.measured ? null : pending);

            return requestFrame(next, target);
        }
    }
}
