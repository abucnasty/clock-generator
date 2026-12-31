// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { show } from '@/test/fixtures';
import { TimingChart } from './TimingChart';
import { groupRows, type TimingRow } from './timingRows';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const countStyleRules = () => {
    let total = 0;
    for (const sheet of document.styleSheets) {
        try { total += sheet.cssRules.length; } catch { /* ignore cross-origin */ }
    }
    return total;
};

const manyBars = (count: number, offset = 0) => Array.from({ length: count }, (_, i) => ({
    start: i * 4 + offset,
    end: i * 4 + offset + 2,
    styles: [{ color: '#0072b2', pattern: 'solid' as const }],
    text: 'On',
}));

it('opens each clock’s recorded-swing tooltip with keyboard focus', async () => {
    const row: TimingRow = {
        id: 'inserter:1', kind: 'inserter', number: 1, label: 'Inserter 1',
        items: [], bars: [], repeats: false, windows_key: '[]', window_count: 0, swing_count: 2, recorded_end: 108,
    };
    const other = { ...row, swing_count: 3 };
    show(<TimingChart view="transfers" groups={groupRows([row], 'none', item => item.name)}
        other={new Map([[row.id, other]])} other_mode="outline" tags={{ a: '#1', b: '#2', period_a: 108, period_b: 108 }}
        domain={{ start: 0, end: 108 }} tick={0} overview={{ changes: [], current: undefined }} legend={null}
        missed={new Map()} missed_b={new Map()} hover={null} onHover={() => {}} open={new Set()}
        onToggle={() => {}} onSeek={() => {}} row_height={24} label_width={180} note_width={200} />);
    for (const count of [2, 3]) {
        const detail = `${count} swings recorded over 108 ticks`;
        const lane = screen.getByRole('img', { name: count === 2 ? /^Inserter 1:/ : /^#2, Inserter 1:/ });
        expect(lane.getAttribute('aria-label')).toContain(detail);
        expect(lane.tabIndex).toBe(0);
        act(() => lane.focus());
        const tooltip = await screen.findByRole('tooltip');
        expect(tooltip.textContent).toBe(detail);
        expect(lane.getAttribute('aria-describedby')).toBe(tooltip.id);
        act(() => lane.blur());
        await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
    }
});

it('compares fuel inserters whose own clocks have different periods', () => {
    const row: TimingRow = {
        id: 'inserter:10', kind: 'inserter', number: 10, label: 'Inserter 10',
        items: [], bars: [], repeats: true, own_cycle: 192, windows_key: '192:[[[0,7]]]', window_count: 1, swing_count: 0,
    };
    const other = { ...row, own_cycle: 352, windows_key: '352:[[[0,7]]]' };
    show(<TimingChart view="windows" groups={groupRows([row], 'none', item => item.name)}
        other={new Map([[row.id, other]])} other_mode="outline" tags={{ a: '#1', b: '#2', period_a: 128, period_b: 128 }}
        domain={{ start: 0, end: 128 }} tick={0} overview={{ changes: [], current: undefined }} legend={null}
        missed={new Map()} missed_b={new Map()} hover={null} onHover={() => {}} open={new Set()}
        onToggle={() => {}} onSeek={() => {}} row_height={24} label_width={180} note_width={200} />);
    expect(screen.getByText('#2 opens 1 window per 352 ticks; #1 1 per 192')).toBeTruthy();
});

it('keeps the same number of page elements in a lane and the profile strip regardless of window count', () => {
    const countsFor = (count: number) => {
        const period = 8000;
        const row: TimingRow = {
            id: 'inserter:1', kind: 'inserter', number: 1, label: 'Inserter 1',
            items: [], bars: manyBars(count), repeats: false, windows_key: '[]', window_count: count, swing_count: 0,
        };
        const changes = Array.from({ length: count }, (_, i) => ({
            tick: i * 4,
            on: i % 2 === 0 ? ['inserter:1'] : [],
            changed: true,
        }));
        const { unmount } = show(<TimingChart view="windows" groups={groupRows([row], 'none', item => item.name)}
            other={null} other_mode="outline" tags={null}
            domain={{ start: 0, end: period }} tick={0} overview={{ changes, current: changes[0] }} legend={null}
            missed={new Map()} missed_b={new Map()} hover={null} onHover={() => {}} open={new Set()}
            onToggle={() => {}} onSeek={() => {}} row_height={24} label_width={180} note_width={200} />);
        const lane = screen.getByRole('img', { name: /^Inserter 1:/ });
        const strip = screen.getByRole('img', { name: /^Number of enabled inserters over time/ });
        const result = { lane: lane.querySelectorAll('*').length, strip: strip.querySelectorAll('*').length };
        unmount();
        return result;
    };
    expect(countsFor(2000)).toEqual(countsFor(2));
});

it('does not grow CSS style rules when bar count grows or the clock changes', () => {
    const period = 808;
    const renderClock = (count: number, offset: number) => {
        const row: TimingRow = {
            id: 'inserter:1', kind: 'inserter', number: 1, label: 'Inserter 1',
            items: [], bars: manyBars(count, offset), repeats: false, windows_key: `[]`, window_count: count, swing_count: 0,
        };
        return <TimingChart view="windows" groups={groupRows([row], 'none', item => item.name)}
            other={null} other_mode="outline" tags={null}
            domain={{ start: 0, end: period }} tick={0} overview={{ changes: [], current: undefined }} legend={null}
            missed={new Map()} missed_b={new Map()} hover={null} onHover={() => {}} open={new Set()}
            onToggle={() => {}} onSeek={() => {}} row_height={24} label_width={180} note_width={200} />;
    };
    const { rerender, unmount } = show(renderClock(2, 0));
    const after_small = countStyleRules();
    rerender(renderClock(200, 1));
    const after_large = countStyleRules();
    rerender(renderClock(200, 3));
    const after_changed = countStyleRules();
    unmount();
    expect(after_large).toBe(after_small);
    expect(after_changed).toBe(after_small);
});

it('shows exact bar hover texts at start, middle, end, gaps, and overlaps, updates when data changes under a stationary pointer, and ignores tick changes', () => {
    const drawCalls = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({
        fillStyle: '#000000',
        strokeStyle: '#000000',
        lineWidth: 1,
        setTransform: drawCalls,
        clearRect: () => {},
        fillRect: () => {},
        fill: () => {},
        stroke: () => {},
        beginPath: () => {},
        roundRect: () => {},
        rect: () => {},
        save: () => {},
        restore: () => {},
        clip: () => {},
    }) as unknown as CanvasRenderingContext2D);

    const row: TimingRow = {
        id: 'inserter:1', kind: 'inserter', number: 1, label: 'Inserter 1',
        items: [], repeats: false, windows_key: '[]', window_count: 3, swing_count: 0,
        bars: [
            { start: 0, end: 20, styles: [{ color: '#0072b2', pattern: 'solid' }], text: 'On (window 0–19)' },
            { start: 18, end: 40, styles: [{ color: '#0072b2', pattern: 'solid' }], text: 'On (window 18–39)' },
            { start: 70, end: 71, styles: [{ color: '#0072b2', pattern: 'solid' }], text: 'On (window 70–70)' },
        ],
    };
    const renderAt = (tick: number, current_row = row, changes = [{ tick: 0, on: ['inserter:1'], changed: true }, { tick: 50, on: [], changed: true }]) =>
        <TimingChart view="windows" groups={groupRows([current_row], 'none', item => item.name)}
            other={null} other_mode="outline" tags={null}
            domain={{ start: 0, end: 100 }} tick={tick} overview={{ changes, current: changes[0] }} legend={null}
            missed={new Map()} missed_b={new Map()} hover={null} onHover={() => {}} open={new Set()}
            onToggle={() => {}} onSeek={() => {}} row_height={24} label_width={180} note_width={200} />;

    const { rerender } = show(renderAt(0));
    const lane = screen.getByRole('img', { name: /^Inserter 1:/ });
    const strip = screen.getByRole('img', { name: /^Number of enabled inserters over time/ });
    Object.defineProperty(lane, 'clientWidth', { value: 100, configurable: true });
    Object.defineProperty(lane, 'clientHeight', { value: 22, configurable: true });
    Object.defineProperty(lane, 'clientLeft', { value: 1, configurable: true });
    vi.spyOn(lane, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 102, 24));
    vi.spyOn(strip, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 14));

    const hoverAt = (x: number) => {
        fireEvent.pointerMove(lane, { clientX: x + 1 });
        return lane.getAttribute('title');
    };
    expect(hoverAt(0.5)).toBe('On (window 0–19), ticks 0–19');
    expect(hoverAt(10)).toBe('On (window 0–19), ticks 0–19');
    expect(hoverAt(19)).toBe('On (window 18–39), ticks 18–39');
    expect(hoverAt(39.5)).toBe('On (window 18–39), ticks 18–39');
    expect(hoverAt(55)).toBeNull();
    expect(hoverAt(71.5)).toBe('On (window 70–70), ticks 70–70');

    // Update row bars under a stationary pointer (x=71.5 now lies in a gap).
    rerender(renderAt(0, { ...row, bars: [{ start: 0, end: 20, styles: [{ color: '#0072b2', pattern: 'solid' }], text: 'On (window 0–19)' }] }));
    expect(lane.getAttribute('title')).toBeNull();

    // Update strip changes under a stationary pointer.
    fireEvent.pointerMove(strip, { clientX: 25 });
    expect(strip.querySelector('title')?.textContent).toBe('Tick 0 · Inserters 1');
    rerender(renderAt(0, row, [{ tick: 0, on: [], changed: true }]));
    expect(strip.querySelector('title')?.textContent).toBe('Tick 0 · None enabled');

    fireEvent.pointerLeave(lane);
    expect(lane.getAttribute('title')).toBeNull();

    // Playing and scrubbing must not redraw lanes.
    const draws_before = drawCalls.mock.calls.length;
    rerender(renderAt(25));
    rerender(renderAt(50));
    expect(drawCalls.mock.calls.length).toBe(draws_before);
});

it('frees the lane bitmap when scrolled out of view, rebinds observers across Tooltip wrapping, uses viewport root when stacked, and redraws on uncancelled contextrestored', () => {
    const observers: { root: Element | Document | null; cb: IntersectionObserverCallback; observed: Element[] }[] = [];
    vi.stubGlobal('IntersectionObserver', class {
        entry: { root: Element | Document | null; cb: IntersectionObserverCallback; observed: Element[] };
        constructor(cb: IntersectionObserverCallback, options?: IntersectionObserverInit) {
            this.entry = { root: options?.root ?? null, cb, observed: [] };
            observers.push(this.entry);
        }
        observe(target: Element) { this.entry.observed.push(target); }
        disconnect() {}
    });
    const drawn_rects: { x: number; y: number; w: number; h: number }[] = [];
    const drawCalls = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({
        fillStyle: '#000000',
        setTransform: drawCalls,
        clearRect: () => {},
        fillRect: (x: number, y: number, w: number, h: number) => { drawn_rects.push({ x, y, w, h }); },
    }) as unknown as CanvasRenderingContext2D);

    const row: TimingRow = {
        id: 'inserter:1', kind: 'inserter', number: 1, label: 'Inserter 1',
        items: [], repeats: false, windows_key: '[]', window_count: 1, swing_count: 0,
        bars: [{ start: 0, end: 20, styles: [{ color: '#0072b2', pattern: 'solid' }], text: 'On' }],
    };
    const renderView = (view: 'windows' | 'transfers', stacked = false) =>
        <TimingChart view={view} groups={groupRows([row], 'none', item => item.name)}
            other={null} other_mode="outline" tags={null} stacked={stacked}
            domain={{ start: 0, end: 100 }} tick={0} overview={{ changes: [], current: undefined }} legend={null}
            missed={new Map()} missed_b={new Map()} hover={null} onHover={() => {}} open={new Set()}
            onToggle={() => {}} onSeek={() => {}} row_height={24} label_width={180} note_width={200} />;

    const { rerender } = show(renderView('windows'));
    const lane = screen.getByRole('img', { name: /^Inserter 1:/ });
    const canvas = lane.querySelector('canvas')!;
    Object.defineProperty(lane, 'clientWidth', { value: 200, configurable: true });
    Object.defineProperty(lane, 'clientHeight', { value: 22, configurable: true });
    Object.defineProperty(lane, 'clientLeft', { value: 1, configurable: true });
    Object.defineProperty(lane, 'clientTop', { value: 1, configurable: true });
    vi.spyOn(lane, 'getBoundingClientRect').mockReturnValue(new DOMRect(10.5, 20.25, 202, 24));

    const label_out = lane.getAttribute('aria-label');
    const elements_out = lane.querySelectorAll('*').length;
    expect(canvas.width).toBe(0);
    expect(canvas.height).toBe(0);

    // Switch to transfers so Tooltip wraps the lane, replacing its DOM node.
    const transfer_row: TimingRow = { ...row, recorded_end: 100, swing_count: 2 };
    rerender(<TimingChart view="transfers" groups={groupRows([transfer_row], 'none', item => item.name)}
        other={null} other_mode="outline" tags={null}
        domain={{ start: 0, end: 100 }} tick={0} overview={{ changes: [], current: undefined }} legend={null}
        missed={new Map()} missed_b={new Map()} hover={null} onHover={() => {}} open={new Set()}
        onToggle={() => {}} onSeek={() => {}} row_height={24} label_width={180} note_width={200} />);

    const new_lane = screen.getByRole('img', { name: /^Inserter 1:/ });
    const new_canvas = new_lane.querySelector('canvas')!;
    Object.defineProperty(new_lane, 'clientWidth', { value: 200, configurable: true });
    Object.defineProperty(new_lane, 'clientHeight', { value: 22, configurable: true });
    Object.defineProperty(new_lane, 'clientLeft', { value: 1, configurable: true });
    Object.defineProperty(new_lane, 'clientTop', { value: 1, configurable: true });
    vi.spyOn(new_lane, 'getBoundingClientRect').mockReturnValue(new DOMRect(10.5, 20.25, 202, 24));

    const active_observer = observers.find(o => o.observed.includes(new_lane));
    expect(active_observer).toBeDefined();
    act(() => {
        active_observer!.cb([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    });
    expect(new_canvas.width).toBe(208);
    expect(new_canvas.height).toBe(30);
    expect(new_lane.querySelectorAll('*').length).toBe(elements_out);
    expect(label_out).toBeTruthy();

    drawn_rects.length = 0;
    const before_restore = drawCalls.mock.calls.length;
    const lost = new Event('contextlost', { cancelable: true });
    act(() => { new_canvas.dispatchEvent(lost); });
    expect(lost.defaultPrevented).toBe(false);
    if (!lost.defaultPrevented) {
        act(() => { new_canvas.dispatchEvent(new Event('contextrestored')); });
    }
    expect(drawCalls.mock.calls.length).toBeGreaterThan(before_restore);
    expect(drawn_rects.length).toBeGreaterThan(0);

    act(() => {
        active_observer!.cb([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver);
    });
    expect(new_canvas.width).toBe(0);
    expect(new_canvas.height).toBe(0);

    // Stacked (phone width) observes against the viewport (root: null).
    rerender(renderView('windows', true));
    expect(observers.at(-1)?.root).toBeNull();
});

it('paints right-edge minimum-width bars and compare outlines without clipping', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const strokes: { args: number[] }[] = [];
    const fills: { x: number; y: number; w: number; h: number }[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({
        fillStyle: '#000000',
        strokeStyle: '#000000',
        lineWidth: 1,
        setTransform: () => {},
        clearRect: () => {},
        fillRect: (x: number, y: number, w: number, h: number) => { fills.push({ x, y, w, h }); },
        fill: () => {},
        stroke: () => {},
        beginPath: () => {},
        roundRect: (...args: number[]) => { strokes.push({ args }); },
        rect: (...args: number[]) => { strokes.push({ args }); },
        save: () => {},
        restore: () => {},
        setLineDash: () => {},
    }) as unknown as CanvasRenderingContext2D);

    const row: TimingRow = {
        id: 'inserter:1', kind: 'inserter', number: 1, label: 'Inserter 1',
        items: [], repeats: false, windows_key: '[]', window_count: 1, swing_count: 0,
        bars: [{ start: 999, end: 1000, styles: [{ color: '#0072b2', pattern: 'solid' }], text: 'On' }],
    };
    const { rerender } = show(<TimingChart view="windows" groups={groupRows([row], 'none', item => item.name)}
        other={null} other_mode="outline" tags={null}
        domain={{ start: 0, end: 1000 }} tick={0} overview={{ changes: [], current: undefined }} legend={null}
        missed={new Map()} missed_b={new Map()} hover={null} onHover={() => {}} open={new Set()}
        onToggle={() => {}} onSeek={() => {}} row_height={24} label_width={180} note_width={200} />);

    const lane = screen.getByRole('img', { name: /^Inserter 1:/ });
    const canvas = lane.querySelector('canvas')!;
    Object.defineProperty(lane, 'clientWidth', { value: 100, configurable: true });
    Object.defineProperty(lane, 'clientHeight', { value: 22, configurable: true });
    Object.defineProperty(lane, 'clientLeft', { value: 1, configurable: true });
    Object.defineProperty(lane, 'clientTop', { value: 1, configurable: true });
    vi.spyOn(lane, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 102, 24));
    // Trigger resize redraw with the mocked 100px lane width.
    act(() => { window.dispatchEvent(new Event('resize')); });

    // Bar at [999, 1000) snaps to x=100, width=2 -> painted at left=104 (with 4px bleed), inside 108px canvas.
    expect(canvas.width).toBe(108);
    const edge_bar = strokes.find(s => s.args[0] === 104 && s.args[2] === 2);
    expect(edge_bar).toBeDefined();

    // Compare outline uses border-box minimum of 4px so inner dashed rect width is 2px (never 0).
    strokes.length = 0;
    rerender(<TimingChart view="windows" groups={groupRows([row], 'none', item => item.name)}
        other={new Map([[row.id, row]])} other_mode="outline" tags={{ a: '#1', b: '#2', period_a: 1000, period_b: 1000 }}
        domain={{ start: 0, end: 1000 }} tick={0} overview={{ changes: [], current: undefined }} legend={null}
        missed={new Map()} missed_b={new Map()} hover={null} onHover={() => {}} open={new Set()}
        onToggle={() => {}} onSeek={() => {}} row_height={24} label_width={180} note_width={200} />);
    const other_lane = screen.getByRole('img', { name: /^#2, Inserter 1:/ });
    Object.defineProperty(other_lane, 'clientWidth', { value: 100, configurable: true });
    Object.defineProperty(other_lane, 'clientHeight', { value: 14, configurable: true });
    vi.spyOn(other_lane, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 14));
    strokes.length = 0;
    act(() => { window.dispatchEvent(new Event('resize')); });
    const outline_fill = strokes.find(s => s.args[2] === 4);
    const outline_stroke = strokes.find(s => s.args[2] === 2);
    expect(outline_fill).toBeDefined();
    expect(outline_stroke).toBeDefined();
});
