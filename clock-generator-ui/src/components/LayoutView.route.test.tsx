// @vitest-environment happy-dom
import { fireEvent, within } from '@testing-library/react';
import { Menu, MenuItem } from '@mui/material';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { build, inserter, machine, show } from '../test/fixtures';
import { largeRouteScene, piece, recordingContext } from '../test/routeScenes';
import type { ConfigFormData } from '../utils/configForm/formData';
import { LAYOUT_TILE_PX } from '../utils/layoutBounds';
import { routeSceneOf } from '../utils/layoutRouteScene';
import { LayoutView } from './LayoutView';
import type { LayoutRouteMode } from './LayoutRouteView';

// the real scene builder, counted: an answer must not build the scene again
vi.mock('../utils/layoutRouteScene', async original => {
    const real = await original<typeof import('../utils/layoutRouteScene')>();
    return { ...real, routeSceneOf: vi.fn(real.routeSceneOf) };
});

beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => recordingContext() as never);
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(routeSceneOf).mockClear();
});

/**
 * Belt 1 runs east along row 0 through a pair of underground mouths, under machine 1; a splitter (belt 2) stands after it,
 * then belt 3, one tile; belt 4 runs south into an unpaired output entrance
 */
const ROUTE: Pick<LayoutRouteMode, 'route_pieces' | 'lines' | 'unpaired_output_entrances'> = {
    route_pieces: [
        piece(1, 0.5, 0.5, 4, 1), piece(2, 1.5, 0.5, 4, 1, { kind: 'underground', end: 'input', partner: 3 }),
        piece(3, 6.5, 0.5, 4, 1, { kind: 'underground', end: 'output', partner: 2 }), piece(4, 7.5, 0.5, 4, 1),
        piece(5, 9, 1, 4, 5, { kind: 'splitter', name: 'splitter', width: 1, height: 2, shape: undefined }),
        piece(6, 10.5, 0.5, 4, 6),
        piece(8, 10.5, 3.5, 8, 8), piece(9, 10.5, 4.5, 8, 8, { kind: 'underground', end: 'input' }),
    ],
    lines: [{ first: 1, place: 1 }, { first: 5, place: 2 }, { first: 6, place: 3 }, { first: 8, place: 4 }],
    unpaired_output_entrances: [9],
};
const FORM = build({ machines: [machine(1, { prototype: 'assembling-machine-2', position: { x: 4, y: 0.5 } })] });

/** The elements inside the diagram (itself included) that Tab stops on; the tool strip's buttons sit outside it */
const tabStops = (diagram: HTMLElement) => [diagram, ...diagram.querySelectorAll<HTMLElement>('[tabindex]')].filter(element => element.tabIndex >= 0 && element.getAttribute('tabindex') !== null);

const NO_DRILLS: never[] = [];

const draw = (route: Partial<LayoutRouteMode> = {}, form: ConfigFormData = FORM, extra: Partial<Parameters<typeof LayoutView>[0]> = {}) => {
    const onActivate = vi.fn();
    const onViewChange = vi.fn();
    const picture = (changed: Partial<LayoutRouteMode>) => (
        <LayoutView machines={form.machines} inserters={form.inserters} belts={form.belts} chests={form.chests} drills={form.drills?.configs ?? NO_DRILLS}
            orbits={null} selection={null} onSelectionChange={() => {}} height={600} {...extra}
            route={{ ...ROUTE, subjects: 'questions', onActivate, onViewChange, ...route, ...changed }} />
    );
    const view = show(picture({}));
    const diagram = view.container.querySelector<HTMLElement>('[role="application"]')!;
    const focused = () => view.container.querySelector('[data-route-focus]')?.textContent ?? '';
    const redraw = (changed: Partial<LayoutRouteMode>) => view.rerender(picture(changed));
    return { ...view, onActivate, onViewChange, diagram, focused, redraw };
};

describe('the import route mode of the Layout view', () => {
    it('is one tab stop: a canvas under a thin overlay, with no focusable entity of its own', () => {
        const { container, diagram } = draw();
        expect(diagram.getAttribute('tabindex')).toBe('0');
        expect(diagram.getAttribute('aria-roledescription')).toBe('interactive layout');
        expect(diagram.querySelector('canvas')).not.toBeNull();
        expect(tabStops(diagram)).toEqual([diagram]);
        expect(diagram.querySelectorAll('[role="button"], button, a[href], input')).toHaveLength(0);
        expect(container.querySelector('[role="application"] svg')?.getAttribute('aria-hidden')).toBe('true');
        // the description the diagram is read with is live
        const [live, guide] = diagram.getAttribute('aria-describedby')!.split(' ').map(id => container.querySelector(`#${CSS.escape(id)}`)!);
        expect(live.getAttribute('aria-live')).toBe('polite');
        // before an arrow is pressed the diagram still says how to use it
        expect(guide.textContent).toMatch(/Arrow keys move between belts/);
    });

    it('draws a drill that is left out from its list, also where nothing else is placed', () => {
        const { container } = draw({ route_pieces: [], lines: [], unpaired_output_entrances: [] }, build({ machines: [] }), {
            left_out_drills: [{ entity_number: 7, name: 'electric-mining-drill', position: { x: 5.5, y: 1.5 }, direction: 0, words: 'left out: w' }],
        });
        expect(container.querySelector('[data-layout-empty]')).toBeNull();
        const scene = vi.mocked(routeSceneOf).mock.results.at(-1)!.value as ReturnType<typeof routeSceneOf>;
        expect(scene.boxes).toMatchObject([{ id: 7, name: 'electric-mining-drill', x: 5.5, y: 1.5, width: 3, height: 3 }]);
    });

    it('shows a visible focus outline on the diagram itself before any subject has the ring', () => {
        const { diagram } = draw();
        act(() => diagram.focus());
        expect(document.activeElement).toBe(diagram);
        expect(diagram.querySelector('[data-route-ring]')).toBeNull();
        // the outline is the diagram's own :focus-visible style
        const rules = [...document.querySelectorAll('style')].map(style => style.textContent ?? '').join('\n');
        const own = [...diagram.classList].filter(name => rules.includes(`${name}:focus-visible`));
        expect(own).not.toEqual([]);
    });

    it('moves the focus with the arrow keys to the closest subject that way, and activates it with Enter or Space', () => {
        const { diagram, focused, onActivate } = draw();
        act(() => diagram.focus());
        fireEvent.keyDown(diagram, { key: 'ArrowRight' });
        expect(focused()).toMatch(/^Belt 1\b/);
        fireEvent.keyDown(diagram, { key: 'ArrowRight' });
        expect(focused()).toMatch(/^Machine 1\b/);
        fireEvent.keyDown(diagram, { key: 'ArrowRight' });
        expect(focused()).toMatch(/^Belt 2\b/);
        fireEvent.keyDown(diagram, { key: 'Enter' });
        expect(onActivate).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'belt', key: 'belt:5', first: 5 }), null);
        fireEvent.keyDown(diagram, { key: 'ArrowDown' });
        expect(focused()).toMatch(/^Belt 4\b/);
        fireEvent.keyDown(diagram, { key: 'ArrowDown' });
        expect(focused()).toMatch(/^Output end 9\b/);
        fireEvent.keyDown(diagram, { key: ' ' });
        expect(onActivate).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'entrance', key: 'entrance:9' }), null);
        expect(diagram.querySelector('[data-route-ring]')).not.toBeNull();
    });

    it('zooms in with + or =, out with -, and fits with Home or 0', () => {
        const { diagram, onViewChange } = draw();
        fireEvent.keyDown(diagram, { key: '+' });
        const zoomed = onViewChange.mock.lastCall![0];
        fireEvent.keyDown(diagram, { key: '=' });
        expect(onViewChange.mock.lastCall![0].zoom).toBeGreaterThan(zoomed.zoom);
        fireEvent.keyDown(diagram, { key: '-' });
        expect(onViewChange.mock.lastCall![0].zoom).toBeCloseTo(zoomed.zoom);
        fireEvent.keyDown(diagram, { key: 'Home' });
        expect(onViewChange.mock.lastCall![0]).toBeNull();
        fireEvent.keyDown(diagram, { key: '+' });
        fireEvent.keyDown(diagram, { key: '0' });
        expect(onViewChange.mock.lastCall![0]).toBeNull();
    });

    it('handles no key that comes from inside another control', () => {
        const { diagram, onViewChange } = draw();
        const input = document.createElement('input');
        diagram.appendChild(input);
        fireEvent.keyDown(input, { key: '+' });
        expect(onViewChange).not.toHaveBeenCalled();
    });

    it('frames the first question\'s stretch at 36 to 52 pixels a tile', () => {
        const { rerender, onViewChange } = draw();
        expect(onViewChange).not.toHaveBeenCalled();
        rerender(
            <LayoutView machines={FORM.machines} inserters={FORM.inserters} belts={FORM.belts} chests={FORM.chests} drills={[]}
                orbits={null} selection={null} onSelectionChange={() => {}} height={600}
                route={{ ...ROUTE, subjects: 'questions', onActivate: vi.fn(), onViewChange, active: { first: 1 } }} />,
        );
        const framed = onViewChange.mock.lastCall![0];
        expect(framed.zoom * LAYOUT_TILE_PX).toBeGreaterThanOrEqual(36);
        expect(framed.zoom * LAYOUT_TILE_PX).toBeLessThanOrEqual(52);
    });

    it('marks the active stretch with a dotted link between its known underground pair, and the unpaired entrance with a tag', () => {
        const { container } = draw({ active: { first: 1, lane: 2 }, view: { x: 0, y: 0, zoom: 1 } });
        const link = container.querySelector('[data-route-link]')!;
        expect(link.getAttribute('stroke-dasharray')).toBeTruthy();
        expect(container.querySelectorAll('[data-route-stretch] rect')).toHaveLength(4);
        expect(container.querySelector('[data-route-lane="2"]')).not.toBeNull();
        expect(container.querySelector('[data-route-tag="belt:1"]')?.textContent).toContain('Belt 1');
        expect(container.querySelector('[data-route-tag="entrance:9"]')).not.toBeNull();
        const other = draw({ active: { first: 8 }, view: { x: 0, y: 0, zoom: 1 } });
        expect(other.container.querySelector('[data-route-link]')).toBeNull();
    });

    it('outlines what the pointer is over and changes no selection, and a click picks the belt, or its lane where the lane is large enough', () => {
        const near = draw({ view: { x: 0, y: 0, zoom: 2 } });
        const scale = 2 * LAYOUT_TILE_PX;
        const surface = near.diagram.querySelector('[data-route-surface]')!;
        fireEvent.pointerMove(surface, { clientX: 0.5 * scale, clientY: 0.25 * scale, pointerId: 1 });
        expect(near.container.querySelector('[data-route-hover]')).not.toBeNull();
        expect(near.onActivate).not.toHaveBeenCalled();
        fireEvent.pointerDown(surface, { clientX: 0.5 * scale, clientY: 0.25 * scale, pointerId: 1 });
        fireEvent.pointerUp(surface, { clientX: 0.5 * scale, clientY: 0.25 * scale, pointerId: 1 });
        expect(near.onActivate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ key: 'belt:1' }), { x: 0.5, y: 0.25, lane: 1 });
        const far = draw({ view: { x: 0, y: 0, zoom: 1 } });
        const far_surface = far.diagram.querySelector('[data-route-surface]')!;
        fireEvent.pointerDown(far_surface, { clientX: 0.5 * LAYOUT_TILE_PX, clientY: 0.75 * LAYOUT_TILE_PX, pointerId: 1 });
        fireEvent.pointerUp(far_surface, { clientX: 0.5 * LAYOUT_TILE_PX, clientY: 0.75 * LAYOUT_TILE_PX, pointerId: 1 });
        expect(far.onActivate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ key: 'belt:1' }), { x: 0.5, y: 0.75, lane: null });
    });

    it('frames the same belt again when the question comes back to it after leaving it', () => {
        const far = { x: -5000, y: -5000, zoom: 1 };
        const { redraw, onViewChange } = draw({ view: far, active: null });
        redraw({ view: far, active: { first: 1 } });
        expect(onViewChange).toHaveBeenCalledTimes(1);
        redraw({ view: far, active: null });
        redraw({ view: far, active: { first: 1 } });
        expect(onViewChange).toHaveBeenCalledTimes(2);
    });

    it('picks nothing with a button other than the main one', () => {
        const { diagram, onActivate } = draw({ view: { x: 0, y: 0, zoom: 1 } });
        const surface = diagram.querySelector('[data-route-surface]')!;
        fireEvent.pointerDown(surface, { clientX: 12, clientY: 12, pointerId: 1, button: 2 });
        fireEvent.pointerUp(surface, { clientX: 12, clientY: 12, pointerId: 1, button: 2 });
        expect(onActivate).not.toHaveBeenCalled();
    });

    it('measures each move of a pan from where it started, so no move is lost while the owner has not answered', () => {
        const { diagram, onViewChange } = draw({ view: { x: 0, y: 0, zoom: 1 } });
        const surface = diagram.querySelector('[data-route-surface]')!;
        fireEvent.pointerDown(surface, { clientX: 10, clientY: 10, pointerId: 1 });
        fireEvent.pointerMove(surface, { clientX: 40, clientY: 20, pointerId: 1 });
        fireEvent.pointerMove(surface, { clientX: 60, clientY: 30, pointerId: 1 });
        expect(onViewChange).toHaveBeenLastCalledWith({ x: 50, y: 20, zoom: 1 });
    });

    it('draws a box: outlines the machines it holds while drawn, reports them, and ends with Escape', () => {
        const onPreview = vi.fn(), onCommit = vi.fn();
        const { container, diagram, getByRole } = draw({ view: { x: 0, y: 0, zoom: 1 } }, FORM, { box: { onPreview, onCommit } });
        const surface = diagram.querySelector('[data-route-surface]')!;
        const toggle = getByRole('button', { name: 'Draw a box' });
        fireEvent.click(toggle);
        expect(toggle.getAttribute('aria-pressed')).toBe('true');
        fireEvent.pointerDown(surface, { clientX: 0, clientY: 0, pointerId: 1 });
        fireEvent.pointerMove(surface, { clientX: 200, clientY: 100, pointerId: 1 });
        expect(onPreview).toHaveBeenLastCalledWith([1]);
        expect(container.querySelectorAll('[data-route-preview]')).toHaveLength(1);
        expect(container.querySelector('[data-layout-box]')).not.toBeNull();
        fireEvent.pointerUp(surface, { clientX: 200, clientY: 100, pointerId: 1 });
        expect(onCommit).toHaveBeenCalledExactlyOnceWith([1]);
        expect(container.querySelector('[data-route-preview]')).toBeNull();
        expect(toggle.getAttribute('aria-pressed')).toBe('false');
        fireEvent.click(toggle);
        fireEvent.keyDown(window, { key: 'Escape' });
        expect(toggle.getAttribute('aria-pressed')).toBe('false');
        expect(onCommit).toHaveBeenCalledTimes(1);
    });

    it('leaves Escape to a menu or popover open above the view, and ends the box mode on the next one', () => {
        const { diagram, getByRole } = draw({ view: { x: 0, y: 0, zoom: 1 } }, FORM, { box: { onPreview: vi.fn(), onCommit: vi.fn() } });
        const toggle = getByRole('button', { name: 'Draw a box' });
        fireEvent.click(toggle);
        const onClose = vi.fn();
        const menu = show(<Menu open anchorEl={diagram} onClose={onClose}><MenuItem>Research profile</MenuItem></Menu>);
        fireEvent.keyDown(menu.getByRole('menuitem', { name: 'Research profile' }), { key: 'Escape' });
        expect(onClose).toHaveBeenCalledOnce();
        expect(toggle.getAttribute('aria-pressed')).toBe('true');
        menu.unmount();
        fireEvent.keyDown(diagram, { key: 'Escape' });
        expect(toggle.getAttribute('aria-pressed')).toBe('false');
    });

    it('frames the units a selection takes and the paste\'s units, as the picture of the build does', () => {
        const unit_outline = { of: new Map([['machine:1', 1]]), twins: new Map(), count: 1, frames: [{ unit: 1, kept: true, label: 'Group 1' }] };
        const { container } = draw({ view: { x: 0, y: 0, zoom: 1 } }, FORM, { taken: new Map([['machine:1', 2]]), unit_outline });
        expect(container.querySelectorAll('[data-taken-unit="2"] rect')).toHaveLength(2);
        expect(container.querySelector('[data-unit-frame="1"]')?.textContent).toBe('Group 1');
        expect(container.querySelector('[data-unit-frame="1"]')?.getAttribute('data-kept')).toBe('true');
    });

    it('names an output entrance\'s answer on its tag', () => {
        const { container } = draw({ view: { x: 0, y: 0, zoom: 1 }, answers: new Map([[9, { end: 'Drains' }]]) });
        expect(container.querySelector('[data-route-tag="entrance:9"]')?.textContent).toBe('End of belt 4: Drains');
    });

    it('pans on a drag and picks nothing', () => {
        const { diagram, onActivate, onViewChange } = draw({ view: { x: 0, y: 0, zoom: 1 } });
        const surface = diagram.querySelector('[data-route-surface]')!;
        fireEvent.pointerDown(surface, { clientX: 10, clientY: 10, pointerId: 1 });
        fireEvent.pointerMove(surface, { clientX: 60, clientY: 30, pointerId: 1 });
        fireEvent.pointerUp(surface, { clientX: 60, clientY: 30, pointerId: 1 });
        expect(onViewChange).toHaveBeenLastCalledWith({ x: 50, y: 20, zoom: 1 });
        expect(onActivate).not.toHaveBeenCalled();
    });

    it('reads the lane order from the visit\'s reference tile: a pick on the north stretch of a bent belt', () => {
        // belt 1 runs east, turns left and runs north; its own reference is the first straight piece, which runs east
        const bent = { route_pieces: [piece(1, 0.5, 0.5, 4, 1), piece(2, 1.5, 0.5, 0, 1, { shape: 'left' as const }), piece(3, 1.5, -0.5, 0, 1)], lines: [{ first: 1, place: 1 }], unpaired_output_entrances: [] };
        const east = draw({ ...bent, active: { first: 1, lane: 1 }, view: { x: 100, y: 100, zoom: 1 } });
        expect(east.container.querySelector('[data-route-tag="belt:1"]')?.textContent).toContain('→');
        const north = draw({ ...bent, active: { first: 1, lane: 1, reference: { x: 1.5, y: -0.5 } }, view: { x: 100, y: 100, zoom: 1 } });
        expect(north.container.querySelector('[data-route-tag="belt:1"]')?.textContent).toContain('↑');
        // lane 1 of a north stretch is its west half: tiles 1 to 1.5 of x
        const lane = north.container.querySelector('[data-route-lane="1"]')!;
        expect(Number(lane.getAttribute('x'))).toBeCloseTo(100 + 1 * LAYOUT_TILE_PX);
        expect(Number(lane.getAttribute('width'))).toBeCloseTo(0.5 * LAYOUT_TILE_PX);
    });

    it('repaints an answer without building the scene again', () => {
        const route = { ...ROUTE, subjects: 'questions' as const, onActivate: vi.fn(), active: { first: 1 }, view: { x: 0, y: 0, zoom: 1 } };
        // the owner keeps the lists and the route the same objects for the paste; only the answers change
        const drills: never[] = [];
        const picture = (answers: LayoutRouteMode['answers']) => (
            <LayoutView machines={FORM.machines} inserters={FORM.inserters} belts={FORM.belts} chests={FORM.chests} drills={drills}
                orbits={null} selection={null} onSelectionChange={() => {}} height={600} route={{ ...route, answers }} />
        );
        const { rerender } = show(picture(new Map()));
        const built = vi.mocked(routeSceneOf).mock.calls.length;
        expect(built).toBeGreaterThan(0);
        rerender(picture(new Map([[1, { lanes: [{ name: 'coal' }, null] }]])));
        rerender(picture(new Map([[1, { lanes: [{ name: 'coal' }, { name: 'coal' }] }]])));
        expect(vi.mocked(routeSceneOf).mock.calls.length).toBe(built);
    });

    it('frames the first question again once the view is measured, where the user has not moved it', () => {
        const observers: ResizeObserverCallback[] = [];
        vi.stubGlobal('ResizeObserver', class { constructor(callback: ResizeObserverCallback) { observers.push(callback); } observe() {} disconnect() {} });
        const { onViewChange } = draw({ active: { first: 1 } });
        const before = onViewChange.mock.lastCall![0];
        act(() => observers.forEach(callback => callback([{ contentRect: { width: 400, height: 300 } } as ResizeObserverEntry], {} as ResizeObserver)));
        const after = onViewChange.mock.lastCall![0];
        expect(after).not.toBe(before);
        // the reference tile (0.5, 0.5) is in the middle of a 400 by 300 view
        expect(0.5 * after.zoom * LAYOUT_TILE_PX + after.x).toBeCloseTo(200);
        expect(0.5 * after.zoom * LAYOUT_TILE_PX + after.y).toBeCloseTo(150);
        // the view shrinks as the dialog's rows settle: the frame follows, while the user has not moved it
        act(() => observers.forEach(callback => callback([{ contentRect: { width: 400, height: 160 } } as ResizeObserverEntry], {} as ResizeObserver)));
        const settled = onViewChange.mock.lastCall![0];
        expect(0.5 * settled.zoom * LAYOUT_TILE_PX + settled.y).toBeCloseTo(80);
        vi.unstubAllGlobals();
    });

    describe('a mark a message asks for', () => {
        // a machine 5,000 tiles off makes the whole build far too small to read
        const far = build({ machines: [...FORM.machines, machine(2, { prototype: 'assembling-machine-2', position: { x: 5000, y: 0.5 } })] });
        const mark = { place: { key: 'machine:1' }, request: 1 };
        const rings = (container: HTMLElement) => [...container.querySelectorAll('[data-route-mark] rect')].map(rect => ['x', 'y', 'width', 'height'].map(name => Number(rect.getAttribute(name))));

        it('zooms in from the whole build', () => {
            const { container, onViewChange } = draw({ mark }, far);
            const { zoom, x, y } = onViewChange.mock.calls.at(-1)![0];
            expect(zoom * LAYOUT_TILE_PX).toBe(52);
            expect([x + 4 * 52, y + 0.5 * 52]).toEqual([400, 300]);
            // the ring stands three pixels round the three tiles, light over dark
            expect(rings(container)).toEqual([0, 1].map(() => [400 - 1.5 * 52 - 3, 300 - 1.5 * 52 - 3, 3 * 52 + 6, 3 * 52 + 6]));
        });

        it('keeps the zoom of a closer view and pans the least, not at all for an entity in view', () => {
            const zoom = 40 / LAYOUT_TILE_PX;
            const right = draw({ mark, view: { x: -1000, y: 300, zoom } }, far);
            expect(right.onViewChange.mock.calls).toEqual([[{ x: 24 - 2.5 * 40, y: 300, zoom }]]);
            const inside = draw({ mark, view: { x: 100, y: 300, zoom } }, far);
            expect(inside.onViewChange).not.toHaveBeenCalled();
            expect(rings(inside.container)).toHaveLength(2);
        });

        /** Whether the ring round the marked entity reaches under a box on the view */
        const covered = (container: HTMLElement, cover: { left: number; top: number; right: number; bottom: number }) => {
            const [[x, y, width, height]] = rings(container);
            return x < cover.right && x + width > cover.left && y < cover.bottom && y + height > cover.top;
        };
        const zoom = 40 / LAYOUT_TILE_PX;
        /** The view after the mark's pan, which its owner takes over */
        const settled = (view: { x: number; y: number; zoom: number }, form: ConfigFormData) => {
            const { container, onViewChange, redraw } = draw({ mark, view }, form);
            redraw({ mark, view: onViewChange.mock.calls.at(-1)?.[0] ?? view });
            return container;
        };

        it('brings it into view beside the overview map, not under it', () => {
            // the machine is right of and below the view: the least pan ends in the lower right corner
            const square = build({ machines: [...FORM.machines, machine(2, { prototype: 'assembling-machine-2', position: { x: 60, y: 60 } })] });
            const container = settled({ x: 900, y: 700, zoom }, square);
            const map = container.querySelector<HTMLElement>('[data-route-locator]')!;
            const width = parseFloat(getComputedStyle(map).width), height = parseFloat(getComputedStyle(map).height);
            expect([width, height].every(side => side > 50)).toBe(true);
            expect(covered(container, { left: 800 - 8 - width - 2, top: 600 - 8 - height - 2, right: 792, bottom: 592 })).toBe(false);
        });

        it('brings it into view beside the zoom buttons, not under them, also one that was in view there', () => {
            vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(32);
            vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(92);
            for (const view of [{ x: -1000, y: 900, zoom }, { x: 24 - 2.5 * 40, y: 600 - 24 - 2 * 40, zoom }]) {
                expect(covered(settled(view, far), { left: 8, top: 500, right: 40, bottom: 592 })).toBe(false);
            }
        });

        it('rings each piece of a belt, moves to the named piece, and builds no scene for it', () => {
            const { container, redraw, onViewChange } = draw({}, far);
            const built = vi.mocked(routeSceneOf).mock.calls.length;
            redraw({ mark: { place: { line: 1, piece: 4 }, request: 1 } });
            expect(rings(container)).toHaveLength(8);
            const { zoom, x } = onViewChange.mock.calls.at(-1)![0];
            expect(x + 7.5 * zoom * LAYOUT_TILE_PX).toBeCloseTo(400);
            expect(vi.mocked(routeSceneOf).mock.calls).toHaveLength(built);
        });
    });

    it('says the build has no positions where nothing of it is placed', () => {
        const { container } = draw({ route_pieces: [piece(1, Number.NaN, 0, 4, 1)], lines: [{ first: 1, place: 1 }], unpaired_output_entrances: [] }, build());
        expect(container.querySelector('[data-layout-empty]')).not.toBeNull();
        expect(container.querySelector('[role="application"]')).toBeNull();
    });

    it('shows the locator with the viewport only while the view is cropped', () => {
        expect(draw().container.querySelector('[data-route-locator]')).toBeNull();
        expect(draw({ view: { x: 0, y: 0, zoom: 3 } }).container.querySelector('[data-route-locator]')).not.toBeNull();
    });

    it('shows a compact locator in a view as narrow as a phone, and the full one in a wide view', () => {
        const observers: ResizeObserverCallback[] = [];
        vi.stubGlobal('ResizeObserver', class { constructor(callback: ResizeObserverCallback) { observers.push(callback); } observe() {} disconnect() {} });
        const { container } = draw({ view: { x: 0, y: 0, zoom: 3 } });
        const measure = (width: number) => act(() => observers.forEach(callback => callback([{ contentRect: { width, height: 300 } } as ResizeObserverEntry], {} as ResizeObserver)));
        const box = () => container.querySelector<HTMLElement>('[data-route-locator]');
        measure(340);
        expect(box()).not.toBeNull();
        expect(parseFloat(box()!.style.width || getComputedStyle(box()!).width)).toBeLessThanOrEqual(88);
        measure(800);
        expect(parseFloat(box()!.style.width || getComputedStyle(box()!).width)).toBeGreaterThan(88);
        vi.unstubAllGlobals();
    });

    it('mounts a bounded number of elements for a 12,000-entity paste of 640 belts', () => {
        const big = largeRouteScene();
        // the machines and inserters go in as rows of the lists, as the dialog gives them
        const form = build({
            machines: big.layout.boxes.map(box => machine(box.id, { prototype: 'assembling-machine-2', position: { x: box.x, y: box.y } })),
            inserters: big.layout.inserters.map(it => inserter(it.id, { position: { x: it.x, y: it.y }, direction: 0, source: { type: 'belt', id: 1 }, sink: { type: 'machine', id: 1 } })),
        });
        const { container, diagram } = draw({ route_pieces: big.pieces, lines: big.lines, unpaired_output_entrances: [], active: { first: big.lines[3].first } }, form);
        expect(form.machines.length + form.inserters.length + big.pieces.length).toBeGreaterThanOrEqual(12_000);
        expect(container.querySelectorAll('*').length).toBeLessThan(250);
        expect(tabStops(diagram)).toEqual([diagram]);
        expect(within(diagram).queryAllByRole('button')).toHaveLength(0);
    });
});
