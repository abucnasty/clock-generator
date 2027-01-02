import { describe, expect, it } from 'vitest';
import { LAYOUT_TILE_PX } from './layoutBounds';
import { panIntoView, zoomAbout, type RouteCamera, type ViewBox, type ViewSize } from './layoutRouteCamera';
import type { TileRect } from './layoutRouteScene';
import { initialFramingState, stepFraming, type FramingState, type FramingTarget } from './layoutSelectionFraming';

const PAN_MARGIN = 24;
const RING_ROOM = 8;

const ENTITY_A: FramingTarget = { key: 'top', rect: { min_x: 2, min_y: 2, max_x: 3, max_y: 3 } };
const ENTITY_B: FramingTarget = { key: 'bottom', rect: { min_x: 20, min_y: 24, max_x: 21, max_y: 25 } };
const ALL_ENTITIES = [ENTITY_A, ENTITY_B] as const;

const SMALL: ViewSize = { width: 400, height: 300 }, TALL: ViewSize = { width: 400, height: 700 }, LARGE: ViewSize = { width: 900, height: 700 };
/** `HERE` shows the top entity and not the bottom one; `AWAY` shows neither */
const HERE: RouteCamera = { x: 0, y: 0, zoom: 1 }, AWAY: RouteCamera = { x: -900, y: -800, zoom: 1 };
interface FullScreenCommit { changing?: boolean; size?: ViewSize; selected?: FramingTarget; camera?: RouteCamera; focus_moved?: FramingTarget; focus?: FramingTarget }

function coversOf(size: ViewSize): ViewBox[] {
    return [
        { left: 8, top: size.height - 8 - 104, width: 32, height: 104 },
        { left: size.width - 8 - 88, top: size.height - 8 - 100, width: 88, height: 100 },
    ];
}

function screenBoxOf(camera: RouteCamera, rect: TileRect) {
    const scale = camera.zoom * LAYOUT_TILE_PX;
    return {
        left: rect.min_x * scale + camera.x,
        top: rect.min_y * scale + camera.y,
        right: rect.max_x * scale + camera.x,
        bottom: rect.max_y * scale + camera.y,
    };
}

function entityAtPixel(camera: RouteCamera, px: number, py: number): FramingTarget | null {
    const scale = camera.zoom * LAYOUT_TILE_PX;
    const tx = (px - camera.x) / scale;
    const ty = (py - camera.y) / scale;
    for (const entity of ALL_ENTITIES) {
        if (tx >= entity.rect.min_x && tx <= entity.rect.max_x && ty >= entity.rect.min_y && ty <= entity.rect.max_y) {
            return entity;
        }
    }
    return null;
}

function overlapsCover(box: { left: number; top: number; right: number; bottom: number }, cover: ViewBox, pad: number): boolean {
    return box.right > cover.left - pad && box.left < cover.left + cover.width + pad
        && box.bottom > cover.top - pad && box.top < cover.top + cover.height + pad;
}

function assertFramed(camera: RouteCamera, prev_zoom: number, rect: TileRect, size: ViewSize, context: string) {
    expect(camera.zoom, `${context}: zoom unchanged`).toBe(prev_zoom);
    const box = screenBoxOf(camera, rect);
    const covers = coversOf(size);
    const w = box.right - box.left;
    const h = box.bottom - box.top;
    const eff_x = w + 2 * PAN_MARGIN <= size.width ? PAN_MARGIN : 0;
    const eff_y = h + 2 * PAN_MARGIN <= size.height ? PAN_MARGIN : 0;
    expect(box.left, `${context}: left edge`).toBeGreaterThanOrEqual(eff_x - 0.5);
    expect(box.right, `${context}: right edge`).toBeLessThanOrEqual(size.width - eff_x + 0.5);
    expect(box.top, `${context}: top edge`).toBeGreaterThanOrEqual(eff_y - 0.5);
    expect(box.bottom, `${context}: bottom edge`).toBeLessThanOrEqual(size.height - eff_y + 0.5);
    for (const cover of covers) {
        expect(overlapsCover(box, cover, RING_ROOM - 0.5), `${context}: clear of cover`).toBe(false);
    }
}

type InputKind =
    | 'click_a'
    | 'click_b'
    | 'key_b'
    | 'enter'
    | 'escape'
    | 'zoom_in'
    | 'drag'
    | 'toggle_panel'
    | 'stage_narrower'
    | 'play_frame';

const INPUTS: readonly InputKind[] = [
    'click_a', 'click_b', 'key_b', 'enter', 'escape', 'zoom_in', 'drag', 'toggle_panel', 'stage_narrower', 'play_frame',
];

interface Harness {
    framing: FramingState;
    camera: RouteCamera;
    panel_open: boolean;
    base_width: number;
    height: number;
}

function stageSizeOf(h: Harness): ViewSize {
    return { width: Math.max(320, h.base_width - (h.panel_open ? 336 : 0)), height: h.height };
}

function runInput(h: Harness, input: InputKind, label: string) {
    const applyFrame = (target: FramingTarget | null) => {
        if (target === null) return;
        const size = stageSizeOf(h);
        h.camera = panIntoView(h.camera, target.rect, size, PAN_MARGIN, coversOf(size));
    };

    const runClick = (target: FramingTarget) => {
        const press_camera = h.camera;
        const box = screenBoxOf(press_camera, target.rect);
        const px = (box.left + box.right) / 2;
        const py = (box.top + box.bottom) / 2;
        const under_at_down = entityAtPixel(press_camera, px, py);
        expect(under_at_down?.key, `${label}: target under pointer at down`).toBe(target.key);

        // Pointer down starts press and clears keyboard focus via the same commit_changes path the component uses
        let step = stepFraming(h.framing, { kind: 'press_start' });
        h.framing = step.state;
        expect(step.frame, `${label}: no frame on press_start`).toBeNull();
        step = stepFraming(h.framing, {
            kind: 'commit_changes',
            focus_moved: null,
            focus: null,
            selected: h.framing.selected,
            size: stageSizeOf(h),
        });
        h.framing = step.state;
        expect(step.frame, `${label}: losing ring asks for no move`).toBeNull();
        expect(h.camera, `${label}: camera frozen between down and up`).toBe(press_camera);

        // Pointer up hit-tests against the press-start camera
        const under_at_up = entityAtPixel(h.camera, px, py);
        expect(under_at_up?.key, `${label}: click selects entity under pointer at down`).toBe(under_at_down?.key);

        const prev_selected = h.framing.selected?.key ?? null;
        const prev_zoom = h.camera.zoom;
        const prev_size = stageSizeOf(h);
        h.panel_open = true;
        const next_size = stageSizeOf(h);
        const size_changed = next_size.width !== prev_size.width || next_size.height !== prev_size.height;
        const selection_changed = prev_selected !== target.key;

        step = stepFraming(h.framing, {
            kind: 'commit_changes',
            focus_moved: null,
            focus: null,
            selected: target,
            size: next_size,
        });
        h.framing = step.state;
        expect(step.frame, `${label}: still queued until release`).toBeNull();

        step = stepFraming(h.framing, { kind: 'press_end' });
        h.framing = step.state;
        if (selection_changed || size_changed) {
            expect(step.frame?.key, `${label}: click frames clicked entity`).toBe(target.key);
            applyFrame(step.frame);
            assertFramed(h.camera, prev_zoom, target.rect, next_size, label);
        } else {
            expect(step.frame, `${label}: re-clicking selected entity with same size asks for no move`).toBeNull();
            expect(h.camera, `${label}: camera unchanged`).toBe(press_camera);
        }
    };

    switch (input) {
        case 'click_a':
            runClick(ENTITY_A);
            return;

        case 'click_b':
            runClick(ENTITY_B);
            return;

        case 'key_b': {
            const prev_zoom = h.camera.zoom;
            const step = stepFraming(h.framing, {
                kind: 'commit_changes',
                focus_moved: ENTITY_B,
                focus: ENTITY_B,
                selected: h.framing.selected,
                size: stageSizeOf(h),
            });
            h.framing = step.state;
            expect(step.frame?.key, `${label}: keyboard focus move frames target`).toBe(ENTITY_B.key);
            applyFrame(step.frame);
            assertFramed(h.camera, prev_zoom, ENTITY_B.rect, stageSizeOf(h), label);
            return;
        }

        case 'enter': {
            const prev_camera = h.camera;
            const prev_zoom = h.camera.zoom;
            const prev_selected = h.framing.selected?.key ?? null;
            const focus = h.framing.focus;
            if (focus === null) {
                const step = stepFraming(h.framing, {
                    kind: 'commit_changes',
                    focus_moved: null,
                    focus: null,
                    selected: h.framing.selected,
                    size: stageSizeOf(h),
                });
                h.framing = step.state;
                expect(step.frame, `${label}: Enter without focus asks for no move`).toBeNull();
                expect(h.camera, `${label}: camera unchanged`).toBe(prev_camera);
                return;
            }
            const prev_size = stageSizeOf(h);
            h.panel_open = true;
            const next_size = stageSizeOf(h);
            const size_changed = next_size.width !== prev_size.width || next_size.height !== prev_size.height;
            const selection_changed = prev_selected !== focus.key;
            const step = stepFraming(h.framing, {
                kind: 'commit_changes',
                focus_moved: null,
                focus,
                selected: focus,
                size: next_size,
            });
            h.framing = step.state;
            if (selection_changed || size_changed) {
                expect(step.frame?.key, `${label}: Enter frames newly selected entity`).toBe(focus.key);
                applyFrame(step.frame);
                assertFramed(h.camera, prev_zoom, focus.rect, next_size, label);
            } else {
                expect(step.frame, `${label}: Enter on already-selected entity asks for no move`).toBeNull();
                expect(h.camera, `${label}: camera unchanged`).toBe(prev_camera);
            }
            return;
        }

        case 'escape': {
            const prev_camera = h.camera;
            const prev_zoom = h.camera.zoom;
            const prev_size = stageSizeOf(h);
            if (h.framing.selected !== null) h.panel_open = false;
            const next_size = stageSizeOf(h);
            const size_changed = next_size.width !== prev_size.width || next_size.height !== prev_size.height;
            const step = stepFraming(h.framing, {
                kind: 'commit_changes',
                focus_moved: null,
                focus: h.framing.focus,
                selected: null,
                size: next_size,
            });
            h.framing = step.state;
            if (size_changed && h.framing.focus !== null) {
                expect(step.frame?.key, `${label}: stage resize frames remaining keyboard focus`).toBe(h.framing.focus.key);
                applyFrame(step.frame);
                assertFramed(h.camera, prev_zoom, h.framing.focus.rect, next_size, label);
            } else {
                expect(step.frame, `${label}: clearing selection asks for no move`).toBeNull();
                expect(h.camera, `${label}: camera unchanged`).toBe(prev_camera);
            }
            return;
        }

        case 'zoom_in': {
            const size = stageSizeOf(h);
            const zoomed = zoomAbout(h.camera, 3, { x: size.width / 2, y: size.height / 2 }, 0.1);
            h.camera = zoomed;
            const step = stepFraming(h.framing, {
                kind: 'commit_changes',
                focus_moved: null,
                focus: h.framing.focus,
                selected: h.framing.selected,
                size,
            });
            h.framing = step.state;
            expect(step.frame, `${label}: zoom asks for no move`).toBeNull();
            expect(h.camera, `${label}: camera equals zoom alone`).toBe(zoomed);
            return;
        }

        case 'drag': {
            let step = stepFraming(h.framing, { kind: 'press_start' });
            h.framing = step.state;
            step = stepFraming(h.framing, { kind: 'press_drag' });
            h.framing = step.state;
            const dragged: RouteCamera = { ...h.camera, x: h.camera.x - 420, y: h.camera.y - 260 };
            h.camera = dragged;
            step = stepFraming(h.framing, { kind: 'press_end' });
            h.framing = step.state;
            expect(step.frame, `${label}: manual drag asks for no move`).toBeNull();
            expect(h.camera, `${label}: camera equals drag alone`).toBe(dragged);
            return;
        }

        case 'toggle_panel': {
            const prev_camera = h.camera;
            const prev_zoom = h.camera.zoom;
            h.panel_open = !h.panel_open;
            const next_size = stageSizeOf(h);
            const step = stepFraming(h.framing, {
                kind: 'commit_changes',
                focus_moved: null,
                focus: h.framing.focus,
                selected: h.framing.selected,
                size: next_size,
            });
            h.framing = step.state;
            const expected_target = h.framing.focus ?? h.framing.selected;
            if (expected_target !== null) {
                expect(step.frame?.key, `${label}: stage resize frames focus or selected entity`).toBe(expected_target.key);
                applyFrame(step.frame);
                assertFramed(h.camera, prev_zoom, expected_target.rect, next_size, label);
            } else {
                expect(step.frame, `${label}: resize with no focus or selection asks for no move`).toBeNull();
                expect(h.camera, `${label}: camera unchanged`).toBe(prev_camera);
            }
            return;
        }

        case 'stage_narrower': {
            const prev_camera = h.camera;
            const prev_zoom = h.camera.zoom;
            const prev_size = stageSizeOf(h);
            h.base_width = Math.max(520, h.base_width - 140);
            const next_size = stageSizeOf(h);
            const size_changed = next_size.width !== prev_size.width || next_size.height !== prev_size.height;
            const step = stepFraming(h.framing, {
                kind: 'commit_changes',
                focus_moved: null,
                focus: h.framing.focus,
                selected: h.framing.selected,
                size: next_size,
            });
            h.framing = step.state;
            const expected_target = size_changed ? (h.framing.focus ?? h.framing.selected) : null;
            if (expected_target !== null) {
                expect(step.frame?.key, `${label}: stage resize frames focus or selected entity`).toBe(expected_target.key);
                applyFrame(step.frame);
                assertFramed(h.camera, prev_zoom, expected_target.rect, next_size, label);
            } else {
                expect(step.frame, `${label}: no target or unchanged size asks for no move`).toBeNull();
                expect(h.camera, `${label}: camera unchanged`).toBe(prev_camera);
            }
            return;
        }

        case 'play_frame': {
            const prev_camera = h.camera;
            const step = stepFraming(h.framing, {
                kind: 'commit_changes',
                focus_moved: null,
                focus: h.framing.focus ? { ...h.framing.focus } : null,
                selected: h.framing.selected ? { ...h.framing.selected } : null,
                size: stageSizeOf(h),
            });
            h.framing = step.state;
            expect(step.frame, `${label}: play frame or same-entity scene asks for no move`).toBeNull();
            expect(h.camera, `${label}: camera unchanged`).toBe(prev_camera);
            return;
        }
    }
}

describe('layoutSelectionFraming', () => {
    it('satisfies click, framing, and no-spurious-move invariants across every ordered sequence of up to three inputs (1,110 sequences)', () => {
        let sequences_checked = 0;

        const runSequence = (seq: readonly InputKind[]) => {
            sequences_checked += 1;
            const initial_size: ViewSize = { width: 1000, height: 360 };
            const init = stepFraming(initialFramingState(), { kind: 'commit_changes', size: initial_size });
            const harness: Harness = {
                framing: init.state,
                camera: { x: 40, y: 10, zoom: 1 },
                panel_open: false,
                base_width: 1000,
                height: 360,
            };
            seq.forEach((input, idx) => {
                runInput(harness, input, `[${seq.join(' -> ')}]#${idx + 1}(${input})`);
            });
        };

        for (const a of INPUTS) {
            runSequence([a]);
            for (const b of INPUTS) {
                runSequence([a, b]);
                for (const c of INPUTS) {
                    runSequence([a, b, c]);
                }
            }
        }
        expect(sequences_checked).toBe(10 + 100 + 1000);
    });

    it('combines selection and stage resize in one commit, defers mid-press requests until non-drag release, and drops them on drag, pinch, or deselect', () => {
        let state = stepFraming(initialFramingState(), { kind: 'commit_changes', size: { width: 1000, height: 360 } }).state;

        // Selection change + stage resize in one commit -> single move for the newly selected entity at the new size
        let step = stepFraming(state, { kind: 'commit_changes', selected: ENTITY_B, size: { width: 664, height: 360 } });
        state = step.state;
        expect(step.frame?.key).toBe(ENTITY_B.key);
        expect(state.size).toEqual({ width: 664, height: 360 });

        // Mid-press resize without drag waits until release, then flushes once
        state = stepFraming(state, { kind: 'press_start' }).state;
        step = stepFraming(state, { kind: 'commit_changes', selected: ENTITY_B, size: { width: 520, height: 360 } });
        state = step.state;
        expect(step.frame).toBeNull();
        expect(state.pending?.key).toBe(ENTITY_B.key);
        step = stepFraming(state, { kind: 'press_end' });
        state = step.state;
        expect(step.frame?.key).toBe(ENTITY_B.key);

        // Mid-press resize followed by drag (or pinch) drops the queued move because manual move wins
        state = stepFraming(state, { kind: 'press_start' }).state;
        state = stepFraming(state, { kind: 'commit_changes', selected: ENTITY_B, size: { width: 664, height: 360 } }).state;
        expect(state.pending?.key).toBe(ENTITY_B.key);
        state = stepFraming(state, { kind: 'press_drag' }).state;
        expect(state.pending).toBeNull();
        step = stepFraming(state, { kind: 'press_end' });
        state = step.state;
        expect(step.frame).toBeNull();

        // Mid-press resize followed by clicking empty space (clearing selection) drops stale pending move
        state = stepFraming(state, { kind: 'press_start' }).state;
        state = stepFraming(state, { kind: 'commit_changes', selected: ENTITY_B, size: { width: 1000, height: 360 } }).state;
        expect(state.pending?.key).toBe(ENTITY_B.key);
        state = stepFraming(state, { kind: 'commit_changes', selected: null, size: { width: 1000, height: 360 } }).state;
        expect(state.pending).toBeNull();
        step = stepFraming(state, { kind: 'press_end' });
        state = step.state;
        expect(step.frame).toBeNull();

        // Oversized footprint that does not fit in any cover-free strip centres in the largest free area with no zoom change
        const huge: FramingTarget = { key: 'huge', rect: { min_x: 0, min_y: 0, max_x: 20, max_y: 18 } };
        step = stepFraming(state, { kind: 'commit_changes', selected: huge, size: { width: 664, height: 360 } });
        expect(step.frame?.key).toBe(huge.key);
        const cam_before: RouteCamera = { x: -240, y: -180, zoom: 1.5 };
        const size: ViewSize = { width: 664, height: 360 };
        const covers = coversOf(size);
        const centered = panIntoView(cam_before, huge.rect, size, PAN_MARGIN, covers);
        expect(centered.zoom).toBe(cam_before.zoom);
        const scale = centered.zoom * LAYOUT_TILE_PX;
        // Largest cover-free area on 664x360 sits between left zoom buttons (x=40) and right locator (x=568): 528x360, centre (304, 180)
        expect(((huge.rect.min_x + huge.rect.max_x) / 2) * scale + centered.x).toBeCloseTo(304, 0);
        expect(((huge.rect.min_y + huge.rect.max_y) / 2) * scale + centered.y).toBeCloseTo(180, 0);
        expect(panIntoView(centered, huge.rect, size, PAN_MARGIN, covers)).toBe(centered);
    });

    it.each<[string, FramingTarget | null, RouteCamera, FullScreenCommit[], (string | null)[]]>([
        ['out of view: kept through every size of the change', null, AWAY, [{ changing: true }, { changing: true, size: TALL }, { size: LARGE }], [null, null, null]],
        ['in view: framed', null, HERE, [{ changing: true }, { size: LARGE }], [null, 'top']],
        ['cut off, its centre in view: framed', null, { ...HERE, x: -55 }, [{ changing: true }, { size: LARGE }], [null, 'top']],
        ['only its edge in view: kept', null, { ...HERE, x: -65 }, [{ changing: true }, { size: LARGE }], [null, null]],
        ['the focus goes before the selection', ENTITY_B, HERE, [{ changing: true }, { size: LARGE }], [null, null]],
        ['the focus in view, the selection not', { key: 'focus', rect: { min_x: 40, min_y: 36, max_x: 41, max_y: 37 } }, AWAY, [{ changing: true }, { size: LARGE }], [null, 'focus']],
        ['the size stays: a later resize frames', null, AWAY, [{ changing: true }, {}, { size: LARGE }], [null, null, 'top']],
        ['a resize after the change frames', null, AWAY, [{ changing: true }, { size: LARGE }, { size: TALL }], [null, null, 'top']],
        ['another entity selected during the change is framed', null, AWAY, [{ changing: true }, { changing: true, selected: ENTITY_B }, { size: LARGE }], [null, 'bottom', 'bottom']],
        ['a key that moves to the entity during the change frames it', null, AWAY, [{ changing: true }, { changing: true, focus_moved: ENTITY_A, focus: ENTITY_A }, { size: LARGE }], [null, 'top', 'top']],
        ['shown by the larger stage and not moved since: kept when left again', null, AWAY, [{ changing: true }, { size: LARGE, camera: HERE }, { changing: true }, { size: SMALL }], [null, null, null, null]],
        ['moved into view by the user in full screen: framed when left', null, AWAY, [{ changing: true }, { size: LARGE }, { camera: HERE }, { changing: true }, { size: SMALL }], [null, null, null, null, 'top']],
        ['selected again in full screen: framed when left', null, AWAY, [{ changing: true }, { size: LARGE, camera: HERE }, { selected: ENTITY_B }, { selected: ENTITY_A }, { changing: true }, { size: SMALL }], [null, null, 'bottom', 'top', null, 'top']],
        ['a resize without full screen frames', null, AWAY, [{ size: LARGE }], ['top']],
    ])('on entering or leaving full screen, %s', (_, focus, camera, commits, framed) => {
        let state = stepFraming(initialFramingState(), { kind: 'commit_changes', size: SMALL, selected: ENTITY_A, focus, camera }).state;
        expect(commits.map(({ changing, ...changes }) => {
            const step = stepFraming(state, { kind: 'commit_changes', full_screen_changing: changing ?? false, ...changes });
            state = step.state;
            return step.frame?.key ?? null;
        })).toEqual(framed);
    });
});
