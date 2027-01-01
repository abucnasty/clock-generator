// @vitest-environment happy-dom
import { createEvent, fireEvent } from '@testing-library/react';
import { act, createRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { show } from '../test/fixtures';
import { recordingContext } from '../test/routeScenes';
import { LAYOUT_TILE_PX } from '../utils/layoutBounds';
import { LAYOUT_MARKS } from '../utils/layoutColours';
import { entityKey, entitySceneOf, sceneItemOf, type PlacedEntity } from '../utils/layoutEntityScene';
import { paintRouteScene } from '../utils/layoutRouteCanvas';
import type { RouteCamera } from '../utils/layoutRouteCamera';
import type { SceneItem } from '../utils/layoutRouteScene';
import { letterItem, tintItem, type PictureHandle, type PictureLayer, type PictureTool } from '../utils/layoutTools';
import { LayoutEntityPicture } from './LayoutEntityPicture';

// the real drawing of the entities, counted: a layer, a selection and a tool must not draw them again
vi.mock('../utils/layoutRouteCanvas', async original => {
    const real = await original<typeof import('../utils/layoutRouteCanvas')>();
    return { ...real, paintRouteScene: vi.fn(real.paintRouteScene) };
});

type Context = ReturnType<typeof recordingContext>;
const contexts = new Map<HTMLCanvasElement, Context>();
let frames: FrameRequestCallback[] = [];
let resize: ((width: number, height: number) => void) | null = null;
beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
        const context = contexts.get(this) ?? recordingContext();
        contexts.set(this, context);
        return context as never;
    });
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run));
    vi.stubGlobal('cancelAnimationFrame', () => { frames = []; });
    vi.stubGlobal('ResizeObserver', class {
        targets: Element[] = [];
        run: (entries: unknown[]) => void;
        constructor(run: (entries: unknown[]) => void) {
            this.run = run;
            resize = (width, height) => {
                const target = this.targets.find(el => el.hasAttribute('data-route-diagram')) ?? this.targets[0];
                this.run([{ target, contentRect: { width, height } }]);
            };
        }
        observe(target: Element) { this.targets.push(target); }
        disconnect() { this.targets = []; }
    });
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.mocked(paintRouteScene).mockClear();
    contexts.clear();
    frames = [];
});

/** Two rows: machine 1, inserter 2, belt 3 and beacon 4 from west to east, and machine 5 below machine 1 */
const ENTITIES: PlacedEntity[] = [
    { entity_number: 1, name: 'assembling-machine-2', position: { x: 1.5, y: 1.5 } },
    { entity_number: 2, name: 'inserter', position: { x: 3.5, y: 1.5 }, direction: 4 },
    { entity_number: 3, name: 'transport-belt', position: { x: 4.5, y: 1.5 } },
    { entity_number: 4, name: 'beacon', position: { x: 8.5, y: 1.5 } },
    { entity_number: 5, name: 'assembling-machine-2', position: { x: 1.5, y: 7.5 } },
];
/** The outline of a beacon lies so many pixels inside its tiles */
const inset = LAYOUT_TILE_PX / 16;
const VIEW: RouteCamera = { x: 40, y: 40, zoom: 1 };
const names: Record<string, string> = { box: 'Box', piece: 'Belt', inserter: 'Inserter' };
const labelOf = (item: SceneItem) => `${names[item.kind]} ${item.key.split(':')[1]}`;

interface Setup { tool?: PictureTool; layers?: readonly PictureLayer[]; view?: RouteCamera | null; hold_screen_place?: boolean; onViewChange?: (next: RouteCamera | null) => void; onFitted?: (camera: RouteCamera) => void }
function open({ entities = ENTITIES, ...first }: Setup & { entities?: PlacedEntity[] } = {}) {
    const scene = entitySceneOf({ entities });
    const ref = createRef<PictureHandle>();
    const now = { view: first.view === undefined ? VIEW : first.view, selection: new Set<string>() as ReadonlySet<string> };
    let change: (next: Setup) => void = () => {};
    function Page() {
        const [setup, setSetup] = useState(first);
        const [view, setView] = useState(now.view);
        const [selection, setSelection] = useState(now.selection);
        change = next => setSetup(old => ({ ...old, ...next }));
        return <LayoutEntityPicture ref={ref} scene={scene} selection={selection} labelOf={labelOf} tool={setup.tool} layers={setup.layers} height={400} view={view} hold_screen_place={setup.hold_screen_place}
            onFitted={setup.onFitted}
            onSelectionChange={next => { now.selection = next; setSelection(next); }} onViewChange={next => { now.view = next; setView(next); first.onViewChange?.(next); }} />;
    }
    const { container } = show(<Page />);
    const diagram = container.querySelector<HTMLElement>('[data-route-diagram]')!;
    const surface = container.querySelector<HTMLElement>('[data-route-surface]')!;
    const at = (x: number, y: number, more = {}) => ({ clientX: x * now.view!.zoom * LAYOUT_TILE_PX + now.view!.x, clientY: y * now.view!.zoom * LAYOUT_TILE_PX + now.view!.y, button: 0, pointerId: 1, ...more });
    return {
        container, diagram, surface, at, now, picture: ref,
        change: (next: Setup) => act(() => change(next)),
        spoken: () => container.querySelector('[data-route-focus]')!.textContent!.trim(),
        press: (key: string, more = {}) => fireEvent.keyDown(diagram, { key, ...more }),
        click(x: number, y: number, more = {}) { fireEvent.pointerDown(surface, at(x, y, more)); fireEvent.pointerUp(surface, at(x, y, more)); },
        drag(from: [number, number], to: [number, number], more = {}) {
            const start = at(...from, more), end = at(...to, more);
            fireEvent.pointerDown(surface, start); fireEvent.pointerMove(surface, end); fireEvent.pointerUp(surface, end);
        },
        selected: () => [...now.selection].map(key => Number(key.split(':')[1])).sort(),
        /** What a canvas over the entities got */
        calls: (name: string) => contexts.get(container.querySelector<HTMLCanvasElement>(`[data-picture-${name}]`)!)!.calls,
    };
}

describe('selecting', () => {
    it('takes one entity with a click, adds and removes with Shift or Ctrl, and tells a screen reader', () => {
        const page = open();
        page.click(8, 1);
        expect(page.selected()).toEqual([4]);
        expect(page.spoken()).toBe('Box 4, selected');
        page.click(3.5, 1.5, { ctrlKey: true });
        page.click(1, 1, { shiftKey: true });
        expect(page.selected()).toEqual([1, 2, 4]);
        expect(page.spoken()).toBe('3 entities selected');
        page.click(8, 1, { ctrlKey: true });
        expect(page.selected()).toEqual([1, 2]);
        page.click(6, 5);
        expect(page.selected()).toEqual([]);
        expect(page.spoken()).toBe('Nothing selected');
    });

    it('takes what a box holds by its centre, with Shift or after "Draw a box", and a plain drag only moves the picture', () => {
        const page = open();
        page.drag([3.1, 0], [9, 3], { shiftKey: true });
        expect(page.selected()).toEqual([2, 3, 4]);
        page.drag([6, 5], [7, 6]);
        expect(page.selected()).toEqual([2, 3, 4]);
        expect(page.now.view).toEqual({ x: VIEW.x + LAYOUT_TILE_PX, y: VIEW.y + LAYOUT_TILE_PX, zoom: 1 });
        const button = page.container.querySelector<HTMLElement>('[aria-label="Draw a box"]')!;
        fireEvent.click(button);
        page.drag([0, 0], [2, 9]);
        expect(page.selected()).toEqual([1, 5]);
        expect(button.getAttribute('aria-pressed')).toBe('false');
    });

    it('selects one, many, all and none by keyboard', () => {
        const page = open();
        page.press('ArrowRight');
        expect(page.spoken()).toBe('Box 1');
        page.press(' ');
        expect(page.selected()).toEqual([1]);
        page.press('ArrowRight', { shiftKey: true });
        expect(page.selected()).toEqual([1, 2]);
        expect(page.spoken()).toBe('Inserter 2, 2 selected');
        page.press('ArrowRight');
        page.press('ArrowRight');
        page.press('Enter', { shiftKey: true });
        expect(page.selected()).toEqual([1, 2, 4]);
        page.press('Enter', { shiftKey: true });
        expect(page.selected()).toEqual([1, 2]);
        page.press('a', { ctrlKey: true });
        expect(page.spoken()).toBe('5 entities selected');
        page.press('Escape');
        expect(page.selected()).toEqual([]);
    });

    it('says a selection that replaces another of the same size', () => {
        const page = open();
        const live = page.container.querySelector('[data-route-focus]')!;
        const heard = [[1, 2], [3, 4], [1, 5]].map(numbers => { act(() => page.picture.current!.select(numbers.map(entityKey))); return live.textContent!; });
        expect(heard.map(text => text.trim())).toEqual(Array(3).fill('2 entities selected'));
        // a live region is read only when its text changes
        expect(heard[1]).not.toBe(heard[0]);
        expect(heard[2]).not.toBe(heard[1]);
    });

    it('draws the same outline of a selection, but thinner and in another colour, where it is quiet', () => {
        const scene = entitySceneOf({ entities: ENTITIES }), chosen = new Set([entityKey(3)]);
        const outlineOf = (quiet_selection: boolean) => {
            const { container } = show(<LayoutEntityPicture scene={scene} selection={chosen} quiet_selection={quiet_selection} onSelectionChange={() => {}} labelOf={labelOf} height={400} view={VIEW} />);
            const { calls } = contexts.get(container.querySelector<HTMLCanvasElement>('[data-picture-marks]')!)!;
            const valuesOf = (name: string) => calls.filter(call => call[0] === name).map(call => call[1]);
            return { rects: valuesOf('rect'), widest: Math.max(...valuesOf('set:lineWidth').map(([width]) => width as number)), colours: valuesOf('set:strokeStyle').flat() };
        };
        const loud = outlineOf(false), quiet = outlineOf(true);
        expect(quiet.rects).toEqual(loud.rects);
        expect(quiet.rects.length).toBeGreaterThan(0);
        expect(quiet.widest).toBeLessThan(loud.widest);
        expect(loud.colours).toContain(LAYOUT_MARKS.selection.light);
        expect(quiet.colours).not.toContain(LAYOUT_MARKS.selection.light);
    });

    it('takes the box off the picture where it changes no selection', () => {
        const page = open();
        const start = page.at(5.5, 4), end = page.at(8, 6);
        fireEvent.pointerDown(page.surface, { ...start, shiftKey: true });
        fireEvent.pointerMove(page.surface, { ...end, shiftKey: true });
        page.calls('marks').length = 0;
        fireEvent.pointerUp(page.surface, { ...end, shiftKey: true });
        expect(page.calls('marks').map(([name]) => name)).toContain('clearRect');
        expect(page.calls('marks').map(([name]) => name)).not.toContain('strokeRect');
    });

    it('reaches with Page Down and Page Up every entity, also one that no arrow leads to', () => {
        const entities = [[1, 0.5, 0.5], [2, 1.5, 1.5], [3, 2.5, 2.5], [4, 3.5, 3.5], [5, 3.5, 0.5]].map(([entity_number, x, y]) => ({ entity_number, name: 'transport-belt', position: { x, y } }));
        const page = open({ entities });
        const heard = ['PageDown', 'PageDown', 'PageDown', 'PageDown', 'PageDown', 'PageDown', 'PageUp'].map(key => { page.press(key); return page.spoken(); });
        expect(heard).toEqual(['Belt 1', 'Belt 5', 'Belt 2', 'Belt 3', 'Belt 4', 'Belt 4', 'Belt 3']);
        page.press('PageDown', { shiftKey: true });
        expect(page.selected()).toEqual([3, 4]);
    });

    it('goes back with the opposite arrow, unless something else was selected in between', () => {
        // the way east from 1 leads to 2, and the closest entity west of 2 is 3
        const entities = [[1, 0.5, 0.5], [2, 3.5, 2.5], [3, 2.5, 3.5]].map(([entity_number, x, y]) => ({ entity_number, name: 'inserter', position: { x, y } }));
        const page = open({ entities });
        page.press('ArrowRight');
        page.press('ArrowRight');
        expect(page.spoken()).toBe('Inserter 2');
        page.press('ArrowLeft');
        expect(page.spoken()).toBe('Inserter 1');
        page.press('ArrowRight');
        page.press(' ');
        page.press('ArrowLeft');
        expect(page.spoken()).toBe('Inserter 1');
        page.press('ArrowRight');
        act(() => page.picture.current!.select([entityKey(1)]));
        page.press('ArrowLeft');
        expect(page.spoken()).toBe('Inserter 3');
    });
});

describe('the entity in focus', () => {
    const isInView = ({ now }: ReturnType<typeof open>, [left, top, right, bottom]: number[], width: number, height: number) => {
        const { x, y, zoom } = now.view!;
        const scale = zoom * LAYOUT_TILE_PX;
        return left * scale + x >= 0 && top * scale + y >= 0 && right * scale + x <= width && bottom * scale + y <= height;
    };
    const FOURTH = [7, 0, 10, 3];

    it('stays in view when the view is zoomed, moved by its owner and resized', () => {
        const page = open();
        act(() => resize!(800, 400));
        for (const key of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowRight']) page.press(key);
        expect(page.spoken()).toBe('Box 4');
        for (let step = 0; step < 6; step++) page.press('+');
        expect(page.now.view!.zoom).toBeGreaterThan(3);
        expect(isInView(page, FOURTH, 800, 400)).toBe(true);
                for (let step = 0; step < 3; step++) {
            // happy-dom's wheel event has no place of its own
            const wheel = Object.assign(createEvent.wheel(page.diagram, { deltaY: 100 }), { clientX: 790, clientY: 390 });
            fireEvent(page.diagram, wheel);
        }
        expect(isInView(page, FOURTH, 800, 400)).toBe(true);
        const prev_w = window.innerWidth, prev_h = window.innerHeight;
        try {
            Object.assign(window, { innerWidth: 330, innerHeight: 260 });
            act(() => resize!(330, 260));
            expect(isInView(page, FOURTH, 330, 260)).toBe(true);
        } finally {
            Object.assign(window, { innerWidth: prev_w, innerHeight: prev_h });
        }
    });

    it('anchors squares to their page place on non-window changes, ignores scroll and hidden frames, and refits on window resize', () => {
        const rect = { left: 408, top: 93, width: 872, height: 631 };
        const scroll = { y: 0 };
        const prev_w = window.innerWidth, prev_h = window.innerHeight;
        const orig_scroll_y = Object.getOwnPropertyDescriptor(window, 'scrollY');
        const onViewChange = vi.fn();
        Object.assign(window, { innerWidth: 1280, innerHeight: 800 });
        Object.defineProperty(window, 'scrollY', { configurable: true, get: () => scroll.y });
        const origBcr = Element.prototype.getBoundingClientRect;
        vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            if (this.hasAttribute('data-route-diagram') || this.hasAttribute('data-route-surface')) {
                return { left: rect.left, top: rect.top, width: rect.width, height: rect.height, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top, toJSON: () => ({}) } as DOMRect;
            }
            return origBcr.call(this);
        });
        try {
            const page = open({ view: null, hold_screen_place: true, onViewChange });
            act(() => resize!(rect.width, rect.height));
            const initial = page.picture.current!.camera();
            const screen_x = rect.left + 1.5 * initial.zoom * LAYOUT_TILE_PX + initial.x;
            const screen_y = rect.top + 1.5 * initial.zoom * LAYOUT_TILE_PX + initial.y;

            // Two rapid non-window frame shifts before React commits do not double-count or write back to view
            act(() => {
                rect.top = 133; rect.height = 591;
                resize!(rect.width, rect.height);
                rect.top = 185; rect.height = 539;
                resize!(rect.width, rect.height);
            });
            const shifted = page.picture.current!.camera();
            expect(shifted.zoom).toBe(initial.zoom);
            expect(rect.left + 1.5 * shifted.zoom * LAYOUT_TILE_PX + shifted.x).toBeCloseTo(screen_x, 5);
            expect(rect.top + 1.5 * shifted.zoom * LAYOUT_TILE_PX + shifted.y).toBeCloseTo(screen_y, 5);
            expect(onViewChange).not.toHaveBeenCalled();

            // Returning the frame to its original page place returns the exact original camera
            act(() => {
                rect.top = 93; rect.height = 631;
                resize!(rect.width, rect.height);
            });
            expect(page.picture.current!.camera()).toEqual(initial);

            // Scrolling moves rect.top and scrollY by opposite amounts so page place is unchanged
            scroll.y = 200;
            rect.top = -107;
            act(() => resize!(rect.width, rect.height));
            expect(page.picture.current!.camera()).toEqual(initial);

            // Hidden frame (display: none -> zero rect) changes nothing, even while scrolled
            const saved_w = rect.width, saved_h = rect.height;
            rect.width = 0; rect.height = 0;
            act(() => resize!(0, 0));
            expect(page.picture.current!.camera()).toEqual(initial);
            scroll.y = 0;
            rect.left = 408; rect.top = 93; rect.width = saved_w; rect.height = saved_h;
            act(() => resize!(rect.width, rect.height));
            expect(page.picture.current!.camera()).toEqual(initial);

            // Window size change / phone rotation still refits when the user has not moved the picture
            Object.assign(window, { innerWidth: 844, innerHeight: 390 });
            rect.width = 436; rect.height = 297;
            act(() => resize!(rect.width, rect.height));
            expect(page.picture.current!.camera().zoom).not.toBe(initial.zoom);
            expect(onViewChange).not.toHaveBeenCalled();

            // Calling fit() while view is already null re-anchors to the current frame and keeps auto-refit active
            const before_fit_shift = page.picture.current!.camera();
            act(() => {
                rect.top = 19;
                resize!(rect.width, rect.height);
            });
            expect(page.picture.current!.camera().y).toBeCloseTo(before_fit_shift.y + 74, 5);
            act(() => { page.picture.current!.fit?.(); });
            expect(page.picture.current!.camera()).toEqual(before_fit_shift);
            Object.assign(window, { innerWidth: 390, innerHeight: 844 });
            rect.width = 390; rect.height = 338;
            act(() => resize!(rect.width, rect.height));
            expect(page.picture.current!.camera().zoom).not.toBe(before_fit_shift.zoom);

            // Keyboard cursor ring visible while frame shrinks does not auto-pan
            page.press('ArrowRight');
            const before_shrink = page.picture.current!.camera();
            act(() => {
                rect.top = 240; rect.height = 120;
                resize!(rect.width, rect.height);
            });
            const after_shrink = page.picture.current!.camera();
            expect(after_shrink.zoom).toBe(before_shrink.zoom);
            expect(rect.top + 1.5 * after_shrink.zoom * LAYOUT_TILE_PX + after_shrink.y)
                .toBeCloseTo(19 + 1.5 * before_shrink.zoom * LAYOUT_TILE_PX + before_shrink.y, 5);
        } finally {
            Object.assign(window, { innerWidth: prev_w, innerHeight: prev_h });
            if (orig_scroll_y) Object.defineProperty(window, 'scrollY', orig_scroll_y);
            else Reflect.deleteProperty(window, 'scrollY');
        }
    });

    it('keeps the frame shift when the focused entity was already in view and when a middle-button drag is held', () => {
        const rect = { left: 0, top: 93, width: 800, height: 400 };
        const prev_w = window.innerWidth, prev_h = window.innerHeight;
        Object.assign(window, { innerWidth: 1280, innerHeight: 800 });
        const origBcr = Element.prototype.getBoundingClientRect;
        vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            if (this.hasAttribute('data-route-diagram') || this.hasAttribute('data-route-surface')) {
                return { left: rect.left, top: rect.top, width: rect.width, height: rect.height, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top, toJSON: () => ({}) } as DOMRect;
            }
            return origBcr.call(this);
        });
        const onFitted = vi.fn();
        try {
            const page = open({ view: { x: 40, y: 40, zoom: 1 }, hold_screen_place: true, onFitted });
            act(() => resize!(rect.width, rect.height));
            // Box 1 is already in view at (40, 40); ArrowRight returns early without panning
            page.press('ArrowRight');
            expect(page.picture.current!.camera()).toEqual({ x: 40, y: 40, zoom: 1 });
            // Move the frame down 40 px: compensation must stick instead of auto-panning back, and onFitted reports drawn camera
            act(() => {
                rect.top = 133;
                resize!(rect.width, rect.height);
            });
            expect(page.picture.current!.camera()).toEqual({ x: 40, y: 0, zoom: 1 });
            expect(onFitted).toHaveBeenLastCalledWith({ x: 40, y: 0, zoom: 1 });

            // Hold middle button while frame moves down another 40 px, then move 1 px right
            fireEvent.pointerDown(page.surface, { clientX: 200, clientY: 200, button: 1, pointerId: 1 });
            act(() => {
                rect.top = 173;
                resize!(rect.width, rect.height);
            });
            expect(page.picture.current!.camera()).toEqual({ x: 40, y: -40, zoom: 1 });
            fireEvent.pointerMove(page.surface, { clientX: 201, clientY: 200, button: 1, pointerId: 1 });
            fireEvent.pointerUp(page.surface, { clientX: 201, clientY: 200, button: 1, pointerId: 1 });
            expect(page.picture.current!.camera()).toEqual({ x: 41, y: -40, zoom: 1 });

            // Two-finger pinch held still while the frame moves down 30 px must not double-count the shift
            fireEvent.pointerDown(page.surface, { clientX: 100, clientY: 200, pointerType: 'touch', pointerId: 10 });
            fireEvent.pointerDown(page.surface, { clientX: 300, clientY: 200, pointerType: 'touch', pointerId: 11 });
            act(() => {
                rect.top = 203;
                resize!(rect.width, rect.height);
            });
            expect(page.picture.current!.camera()).toEqual({ x: 41, y: -70, zoom: 1 });
            fireEvent.pointerMove(page.surface, { clientX: 100, clientY: 200, pointerType: 'touch', pointerId: 10 });
            expect(page.picture.current!.camera()).toEqual({ x: 41, y: -70, zoom: 1 });
            fireEvent.pointerUp(page.surface, { clientX: 100, clientY: 200, pointerType: 'touch', pointerId: 10 });
            fireEvent.pointerUp(page.surface, { clientX: 300, clientY: 200, pointerType: 'touch', pointerId: 11 });
        } finally {
            Object.assign(window, { innerWidth: prev_w, innerHeight: prev_h });
        }
    });

    it('keeps the drawn shift on window resize after a user move without keep_center_on_resize', () => {
        const rect = { left: 0, top: 93, width: 800, height: 400 };
        const prev_w = window.innerWidth, prev_h = window.innerHeight;
        Object.assign(window, { innerWidth: 1280, innerHeight: 800 });
        const origBcr = Element.prototype.getBoundingClientRect;
        vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            if (this.hasAttribute('data-route-diagram') || this.hasAttribute('data-route-surface')) {
                return { left: rect.left, top: rect.top, width: rect.width, height: rect.height, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top, toJSON: () => ({}) } as DOMRect;
            }
            return origBcr.call(this);
        });
        try {
            const page = open({ view: { x: 40, y: 40, zoom: 1 }, hold_screen_place: true });
            act(() => resize!(rect.width, rect.height));
            // Non-window shift moves the frame down 40 px so drawn camera is y: 0
            act(() => {
                rect.top = 133;
                resize!(rect.width, rect.height);
            });
            expect(page.picture.current!.camera()).toEqual({ x: 40, y: 0, zoom: 1 });
            // Window resize must preserve the drawn camera (y: 0) rather than reverting to cur.view (y: 40)
            Object.assign(window, { innerWidth: 1100, innerHeight: 750 });
            rect.top = 150;
            act(() => resize!(rect.width, rect.height));
            expect(page.picture.current!.camera()).toEqual({ x: 40, y: 0, zoom: 1 });
        } finally {
            Object.assign(window, { innerWidth: prev_w, innerHeight: prev_h });
        }
    });

    it('comes into view with each step, also one after a step that moved the view', () => {
        const entities = [0.5, 50.5, 100.5].map((x, i) => ({ entity_number: i + 1, name: 'transport-belt', position: { x, y: 1.5 } }));
        const page = open({ entities });
        for (const x of [0, 50, 100]) {
            page.press('ArrowRight');
            expect(isInView(page, [x, 1, x + 1, 2], 800, 400), String(x)).toBe(true);
        }
    });

    it('may leave the view while the pointer moves the picture, and the next key brings it back', () => {
        const page = open();
        page.press('ArrowRight');
        page.drag([5, 5], [60, 5]);
        expect(isInView(page, [0, 0, 3, 3], 800, 400)).toBe(false);
        page.press(' ');
        expect(page.selected()).toEqual([1]);
        expect(isInView(page, [0, 0, 3, 3], 800, 400)).toBe(true);
    });

    it('is put on an entity from outside, selected and brought into view', () => {
        const page = open({ view: { x: -5000, y: 40, zoom: 2 } });
        let found: boolean | undefined;
        act(() => { found = page.picture.current!.selectAndShow(entityKey(4)); });
        expect(found).toBe(true);
        expect(page.selected()).toEqual([4]);
        expect(isInView(page, FOURTH, 800, 400)).toBe(true);
        page.press('ArrowLeft');
        expect(page.spoken()).toBe('Belt 3');
        act(() => { found = page.picture.current!.selectAndShow(entityKey(99)); });
        expect(found).toBe(false);
        expect(page.selected()).toEqual([4]);
    });
});

describe('what is added from outside', () => {
    it('draws a tint and letters over the entities without drawing these again', () => {
        const page = open();
        vi.mocked(paintRouteScene).mockClear();
        const pale: PictureLayer = { key: 'pale', paint: surface => { for (const item of surface.inView()) if (item.kind === 'box') tintItem(surface, item, '#123456', 0.6); } };
        const letters: PictureLayer = { key: 'letters', paint: surface => letterItem(surface, surface.scene.by_key.get(entityKey(2))!, 'B', { fill: '#ffffff', ink: '#000000' }) };
        page.calls('marks').length = 0;
        page.change({ layers: [pale, letters] });
        const calls = page.calls('marks');
        expect(calls.filter(([name, args]) => name === 'set:fillStyle' && args[0] === '#123456')).toHaveLength(3);
        // machine 1 covers its three tiles
        expect(calls).toContainEqual(['fillRect', [VIEW.x, VIEW.y, 3 * LAYOUT_TILE_PX, 3 * LAYOUT_TILE_PX]]);
        expect(calls.filter(([name]) => name === 'fillText').map(([, args]) => args[0])).toEqual(['B']);
        expect(paintRouteScene).not.toHaveBeenCalled();
    });

    it('draws a moving layer for each frame, and nothing else with it', () => {
        const seen: number[] = [];
        const hand: PictureLayer = { key: 'hand', moving: true, paint: ({ now, ctx, at }) => { seen.push(now); const { x, y } = at({ x: now / 1000, y: 0 }); ctx.fillRect(x, y, 4, 4); } };
        const page = open({ layers: [hand] });
        vi.mocked(paintRouteScene).mockClear();
        page.calls('marks').length = 0;
        for (const time of [1000, 2000, 3000]) frames.splice(0).forEach(run => run(time));
        expect(seen).toEqual([1000, 2000, 3000]);
        expect(page.calls('moving').filter(([name]) => name === 'fillRect').map(([, args]) => args[0])).toEqual([1, 2, 3].map(x => x * LAYOUT_TILE_PX + VIEW.x));
        expect(page.calls('marks')).toEqual([]);
        expect(paintRouteScene).not.toHaveBeenCalled();
        page.change({ layers: [{ ...hand, moving: false }] });
        expect(page.container.querySelector('[data-picture-moving]')).toBeNull();
        expect(frames).toEqual([]);
    });

    /** Moves the entity under the pointer by whole tiles, as an editor would */
    function moveTool(onMove: (key: string, dx: number, dy: number) => void): PictureTool {
        return { key: 'move', start(picture) {
            let held: { item: SceneItem; x: number; y: number; by: { x: number; y: number } } | null = null;
            return {
                pointer({ phase, x, y }) {
                    if (phase === 'down') {
                        const item = picture.itemAt({ x, y });
                        if (item === null) return false;
                        held = { item, x, y, by: { x: 0, y: 0 } };
                        return true;
                    }
                    if (held === null) return;
                    if (phase === 'move') { held.by = { x: Math.round(x - held.x), y: Math.round(y - held.y) }; picture.redraw(); }
                    if (phase === 'up') { onMove(held.item.key, held.by.x, held.by.y); held = null; picture.say('Moved'); picture.redraw(); }
                },
                cancel() { const had = held !== null; held = null; picture.redraw(); return had; },
                paint: surface => { if (held !== null) surface.drawItems([held.item], held.by); },
            };
        } };
    }

    it('gives a tool the pointer: it draws what it holds within the event, and the entities are not drawn again', () => {
        const onMove = vi.fn();
        const page = open({ tool: moveTool(onMove) });
        vi.mocked(paintRouteScene).mockClear();
        page.calls('marks').length = 0;
        fireEvent.pointerDown(page.surface, page.at(8.5, 1.5));
        fireEvent.pointerMove(page.surface, page.at(10.4, 4.4));
        // the beacon's box, two tiles east and three south
        expect(page.calls('marks')).toContainEqual(['roundRect', [9 * LAYOUT_TILE_PX + VIEW.x + inset, 3 * LAYOUT_TILE_PX + VIEW.y + inset, 3 * LAYOUT_TILE_PX - 2 * inset, 3 * LAYOUT_TILE_PX - 2 * inset, 2 * inset]]);
        expect(paintRouteScene).not.toHaveBeenCalled();
        fireEvent.pointerUp(page.surface, page.at(10.4, 4.4));
        expect(onMove).toHaveBeenCalledExactlyOnceWith(entityKey(4), 2, 3);
        expect(page.spoken()).toBe('Moved');
        expect(page.selected()).toEqual([]);
        // on the ground the tool takes nothing, and the drag moves the picture
        page.drag([6, 6], [7, 6]);
        expect(page.now.view!.x).toBe(VIEW.x + LAYOUT_TILE_PX);
        expect(onMove).toHaveBeenCalledOnce();
    });

    it('stops what a tool holds with Escape and when the pointer is lost', () => {
        const onMove = vi.fn();
        const page = open({ tool: moveTool(onMove) });
        fireEvent.pointerDown(page.surface, page.at(8.5, 1.5));
        page.press('Escape');
        fireEvent.pointerUp(page.surface, page.at(10.5, 1.5));
        fireEvent.pointerDown(page.surface, page.at(8.5, 1.5));
        fireEvent.pointerCancel(page.surface, page.at(8.5, 1.5));
        fireEvent.pointerUp(page.surface, page.at(10.5, 1.5));
        expect(onMove).not.toHaveBeenCalled();
    });

    it('ends a press with the tool that began it', () => {
        const onMove = vi.fn();
        const page = open({ tool: moveTool(onMove) });
        fireEvent.pointerDown(page.surface, page.at(8.5, 1.5));
        page.change({ tool: undefined });
        fireEvent.pointerUp(page.surface, page.at(4.5, 1.5));
        expect(onMove).not.toHaveBeenCalled();
        expect(page.selected()).toEqual([]);
        page.click(4.5, 1.5);
        expect(page.selected()).toEqual([3]);
    });

    it('gives a tool the tile cursor of the keyboard as its pointer, also on an empty grid', () => {
        const placed: { x: number; y: number }[] = [];
        const stamp: PictureTool = { key: 'stamp', start(picture) {
            let held: SceneItem | null = null;
            return {
                pointer({ phase, x, y, by }) {
                    if (phase === 'hover') { held = sceneItemOf({ entity_number: 1, name: 'beacon', position: { x, y } }); picture.redraw(); }
                    if (phase === 'down' && by === 'keys') placed.push({ x, y });
                    return true;
                },
                paint: surface => { if (held !== null) surface.drawItems([held]); },
            };
        } };
        vi.useFakeTimers();
        try {
            const page = open({ entities: [], tool: stamp, view: null });
            page.press('ArrowRight');
            page.press('Enter');
            page.press('ArrowRight');
            page.press('ArrowDown', { shiftKey: true });
            act(() => { vi.advanceTimersByTime(250); });
            expect(page.spoken()).toBe('1, 5');
            page.press(' ');
            expect(placed).toEqual([{ x: 0.5, y: 0.5 }, { x: 1.5, y: 5.5 }]);
            // the beacon it holds is drawn around the cursor, though it stands nowhere yet; the origin is in the middle of 800 by 400
            expect(page.calls('marks')).toContainEqual(['roundRect', [400 + inset, 200 + 4 * LAYOUT_TILE_PX + inset, 3 * LAYOUT_TILE_PX - 2 * inset, 3 * LAYOUT_TILE_PX - 2 * inset, 2 * inset]]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('zooms on a two-finger touch pinch without selecting, and pans on a single-finger touch drag', () => {
        const page = open({ view: { x: 0, y: 0, zoom: 1 } });
        const start = { pointerType: 'touch', button: 0 };
        fireEvent.pointerDown(page.surface, { ...start, pointerId: 1, clientX: 200, clientY: 200 });
        fireEvent.pointerDown(page.surface, { ...start, pointerId: 2, clientX: 300, clientY: 200 });
        fireEvent.pointerMove(page.surface, { ...start, pointerId: 2, clientX: 400, clientY: 200 });
        expect(page.now.view!.zoom).toBeCloseTo(2, 5);
        fireEvent.pointerUp(page.surface, { ...start, pointerId: 2, clientX: 400, clientY: 200 });
        fireEvent.pointerUp(page.surface, { ...start, pointerId: 1, clientX: 200, clientY: 200 });
        expect(page.selected()).toEqual([]);

        const zoomed = page.now.view!;
        fireEvent.pointerDown(page.surface, { ...start, pointerId: 3, clientX: 100, clientY: 100 });
        fireEvent.pointerMove(page.surface, { ...start, pointerId: 3, clientX: 140, clientY: 120 });
        fireEvent.pointerUp(page.surface, { ...start, pointerId: 3, clientX: 140, clientY: 120 });
        expect(page.now.view!.x).toBeCloseTo(zoomed.x + 40, 5);
        expect(page.now.view!.y).toBeCloseTo(zoomed.y + 20, 5);
        expect(page.selected()).toEqual([]);
    });

    it('keeps touch selection working after a pinch whose first finger lifts outside the picture', () => {
        const page = open({ view: { x: 0, y: 0, zoom: 1 } });
        const start = { pointerType: 'touch', button: 0 };
        fireEvent.pointerDown(page.surface, { ...start, pointerId: 1, clientX: 200, clientY: 200 });
        fireEvent.pointerDown(page.surface, { ...start, pointerId: 2, clientX: 300, clientY: 200 });
        // First finger leaves the surface and lifts on window
        fireEvent.pointerUp(window, { ...start, pointerId: 1, clientX: -20, clientY: 200 });
        fireEvent.pointerUp(page.surface, { ...start, pointerId: 2, clientX: 300, clientY: 200 });
        // Next single-finger tap on machine 1 selects it cleanly
        const tap = page.at(1.5, 1.5);
        fireEvent.pointerDown(page.surface, { ...start, ...tap, pointerId: 3 });
        fireEvent.pointerUp(page.surface, { ...start, ...tap, pointerId: 3 });
        expect(page.selected()).toEqual([1]);
    });

    it('uses the live camera at release when keep_selection_in_view is off and wheel zoom shifts the view between press and release', () => {
        const page = open({ view: { x: VIEW.x, y: VIEW.y, zoom: 1 } });
        // Press down on the empty space just west of entity 1 (tile x = -0.2, y = 1.5); wheel zoom in about entity 4 brings entity 1 under that pixel
        const down_px = page.at(-0.2, 1.5);
        fireEvent.pointerDown(page.surface, { ...down_px, button: 0, pointerId: 11 });
        const about = page.at(8.5, 1.5);
        fireEvent(page.diagram, Object.assign(createEvent.wheel(page.diagram, { deltaY: -150 }), { clientX: about.clientX, clientY: about.clientY }));
        expect(page.now.view!.zoom).toBeGreaterThan(1);
        // At the new live camera, down_px now falls inside entity 1 (x in [0, 3])
        fireEvent.pointerUp(page.surface, { ...down_px, button: 0, pointerId: 11 });
        expect(page.selected()).toEqual([1]);
    });
});
