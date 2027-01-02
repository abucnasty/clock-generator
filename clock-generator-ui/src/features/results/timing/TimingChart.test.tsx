// @vitest-environment happy-dom
import { ThemeProvider } from '@mui/material/styles';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { show } from '@/test/fixtures';
import { createAppTheme } from '@/theme/theme';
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

it('adds no style rule across clocks of varying periods, grid steps, recorded ends, and right-edge overhangs', () => {
    const renderEdge = (start: number, end: number, domain_end: number, recorded_end?: number, tick = 0) => {
        const row: TimingRow = {
            id: 'inserter:1', kind: 'inserter', number: 1, label: 'Inserter 1',
            items: [], repeats: false, windows_key: '[]', window_count: 1, swing_count: 0,
            recorded_end,
            bars: [{ start, end, styles: [{ color: '#0072b2', pattern: 'solid' }], text: 'On' }],
        };
        return <TimingChart view="windows" groups={groupRows([row], 'none', item => item.name)}
            other={null} other_mode="outline" tags={null}
            domain={{ start: 0, end: domain_end }} tick={tick} overview={{ changes: [], current: undefined }} legend={null}
            missed={new Map()} missed_b={new Map()} hover={null} onHover={() => {}} open={new Set()}
            onToggle={() => {}} onSeek={() => {}} row_height={24} label_width={180} note_width={200} />;
    };
    // First render establishes all static rules including the unrecorded overlay.
    const { rerender, unmount } = show(renderEdge(990, 991, 1000, 500, 123));
    const lane = screen.getByRole('img', { name: /^Inserter 1:/ });
    Object.defineProperty(lane, 'clientWidth', { value: 600, configurable: true });
    Object.defineProperty(lane, 'clientHeight', { value: 22, configurable: true });
    Object.defineProperty(lane, 'clientLeft', { value: 1, configurable: true });
    vi.spyOn(lane, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 602, 24));
    act(() => { window.dispatchEvent(new Event('resize')); });
    const baseline_rules = countStyleRules();
    expect(lane.style.getPropertyValue('--lane-right-hit')).toBe('');

    // Switching to [999, 1000) introduces a 2px overhang via inline CSS variable, with zero new style rules.
    rerender(renderEdge(999, 1000, 1000, 500, 123));
    expect(lane.style.getPropertyValue('--lane-right-hit')).toBe('2px');
    expect(countStyleRules()).toBe(baseline_rules);

    // Switching back to [990, 991) clears the overhang without adding style rules.
    rerender(renderEdge(990, 991, 1000, 500, 123));
    expect(lane.style.getPropertyValue('--lane-right-hit')).toBe('');
    expect(countStyleRules()).toBe(baseline_rules);

    // Distinct periods (1,001, 1,337, 26,136), changed grid step, recorded end, and playhead ticks add zero rules.
    rerender(renderEdge(1000, 1001, 1001, 777, 456));
    expect(lane.style.getPropertyValue('--lane-right-hit')).toBe('2px');
    expect(countStyleRules()).toBe(baseline_rules);

    rerender(renderEdge(100, 200, 1337, 999, 789));
    expect(lane.style.getPropertyValue('--lane-right-hit')).toBe('');
    expect(countStyleRules()).toBe(baseline_rules);

    rerender(renderEdge(26135, 26136, 26136, 12345, 26000));
    expect(lane.style.getPropertyValue('--lane-right-hit')).toBe('2px');
    expect(countStyleRules()).toBe(baseline_rules);

    unmount();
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
    const renderAt = (
        tick: number,
        current_row = row,
        changes = [{ tick: 0, on: ['inserter:1'], changed: true }, { tick: 29, on: ['inserter:2'], changed: true }],
        view: 'windows' | 'activity' = 'windows',
        domain_end = 100,
    ) =>
        <TimingChart view={view} groups={groupRows([current_row], 'none', item => item.name)}
            other={null} other_mode="outline" tags={null}
            domain={{ start: 0, end: domain_end }} tick={tick} overview={{ changes, current: changes[0] }} legend={null}
            missed={new Map()} missed_b={new Map()} hover={null} onHover={() => {}} open={new Set()}
            onToggle={() => {}} onSeek={() => {}} row_height={24} label_width={180} note_width={200} />;

    const { rerender } = show(renderAt(0));
    const lane = screen.getByRole('img', { name: /^Inserter 1:/ });
    const strip = screen.getByRole('img', { name: /^Number of enabled inserters over time/ });
    let mocked_width = 100;
    Object.defineProperty(lane, 'clientWidth', { get: () => mocked_width, configurable: true });
    Object.defineProperty(lane, 'clientHeight', { value: 22, configurable: true });
    Object.defineProperty(lane, 'clientLeft', { value: 1, configurable: true });
    vi.spyOn(lane, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, mocked_width + 2, 24));
    vi.spyOn(strip, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 600, 14));

    const titleLayer = () => lane.querySelector('[data-bar-title]')!;
    const hoverAt = (x: number) => {
        fireEvent.pointerMove(lane, { clientX: x + 1 });
        return titleLayer().getAttribute('title');
    };
    expect(hoverAt(0)).toBe('On (window 0–19), ticks 0–19');
    expect(hoverAt(10)).toBe('On (window 0–19), ticks 0–19');
    expect(hoverAt(19)).toBe('On (window 18–39), ticks 18–39');
    expect(hoverAt(39.5)).toBe('On (window 18–39), ticks 18–39');
    expect(hoverAt(55)).toBeNull();
    expect(hoverAt(71.5)).toBe('On (window 70–70), ticks 70–70');

    // Empty output cycle retains pointer position: playing back into a populated cycle shows hover immediately.
    const empty_row: TimingRow = { ...row, bars: [] };
    rerender(renderAt(0, empty_row));
    expect(titleLayer().getAttribute('title')).toBeNull();
    fireEvent.pointerMove(lane, { clientX: 11 });
    expect(titleLayer().getAttribute('title')).toBeNull();
    rerender(renderAt(0, row));
    expect(titleLayer().getAttribute('title')).toBe('On (window 0–19), ticks 0–19');

    // Change of clock (domain) under a stationary pointer updates hover text.
    rerender(renderAt(0, row, [{ tick: 0, on: ['inserter:1'], changed: true }], 'windows', 200));
    expect(titleLayer().getAttribute('title')).toBe('On (window 18–39), ticks 18–39');

    // Change of view under a stationary pointer updates hover text.
    const activity_row: TimingRow = {
        ...row,
        bars: [{ start: 0, end: 50, styles: [{ color: '#009e73', pattern: 'solid' }], text: 'Working' }],
    };
    rerender(renderAt(0, activity_row, [{ tick: 0, on: ['inserter:1'], changed: true }], 'activity', 200));
    expect(titleLayer().getAttribute('title')).toBe('Working, ticks 0–49');

    // Change of width under a stationary pointer updates hover text.
    rerender(renderAt(0, row));
    fireEvent.pointerMove(lane, { clientX: 21 });
    expect(titleLayer().getAttribute('title')).toBe('On (window 18–39), ticks 18–39');
    mocked_width = 200;
    act(() => { window.dispatchEvent(new Event('resize')); });
    expect(titleLayer().getAttribute('title')).toBe('On (window 0–19), ticks 0–19');

    // Strip exact boundaries: tick 7 at width 600px -> x=42 (old 7/100*600 drifted above 42),
    // and tick 29 at width 600px -> x=174 (old 174/600*100 drifted below 29).
    const strip_changes = [
        { tick: 0, on: ['inserter:1'], changed: true },
        { tick: 7, on: ['inserter:1', 'inserter:2'], changed: true },
        { tick: 29, on: ['inserter:2'], changed: true },
    ];
    rerender(renderAt(0, row, strip_changes));
    fireEvent.pointerMove(strip, { clientX: 42 - 1 / 64 });
    expect(strip.querySelector('title')?.textContent).toBe('Tick 0 · Inserters 1');
    fireEvent.pointerMove(strip, { clientX: 42 });
    expect(strip.querySelector('title')?.textContent).toBe('Tick 7 · Inserters 1, 2');
    fireEvent.pointerMove(strip, { clientX: 42 + 1 / 64 });
    expect(strip.querySelector('title')?.textContent).toBe('Tick 7 · Inserters 1, 2');
    fireEvent.pointerMove(strip, { clientX: 174 - 1 / 64 });
    expect(strip.querySelector('title')?.textContent).toBe('Tick 7 · Inserters 1, 2');
    fireEvent.pointerMove(strip, { clientX: 174 });
    expect(strip.querySelector('title')?.textContent).toBe('Tick 29 · Inserters 2');
    fireEvent.pointerMove(strip, { clientX: 174 + 1 / 64 });
    expect(strip.querySelector('title')?.textContent).toBe('Tick 29 · Inserters 2');
    rerender(renderAt(0, row, [{ tick: 0, on: [], changed: true }, { tick: 29, on: [], changed: true }]));
    expect(strip.querySelector('title')?.textContent).toBe('Tick 29 · None enabled');

    // Every tick 0..100 at 600px on the real EnableProfile strip (independent exact Number integer check).
    const all_100 = Array.from({ length: 100 }, (_, t) => ({ tick: t, on: [`inserter:${t + 1}`], changed: true }));
    rerender(renderAt(0, row, all_100));
    for (let t = 0; t < 100; t++) {
        for (const px of [t * 6 - 1 / 64, t * 6, t * 6 + 1 / 64]) {
            if (px < 0 || px > 600) continue;
            const expected_t = Math.min(99, Math.max(0, Math.floor((Math.round(px * 64) * 100) / (600 * 64))));
            fireEvent.pointerMove(strip, { clientX: px });
            expect(strip.querySelector('title')?.textContent).toBe(`Tick ${expected_t} · Inserters ${expected_t + 1}`);
        }
    }

    fireEvent.pointerLeave(lane);
    expect(titleLayer().getAttribute('title')).toBeNull();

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
    expect(new_canvas.width).toBe(210);
    expect(new_canvas.height).toBe(32);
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
    const lines: { x1: number; y1: number; x2: number; y2: number }[] = [];
    let last_pt: { x: number; y: number } | null = null;
    const onSeek = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({
        fillStyle: '#000000',
        strokeStyle: '#000000',
        lineWidth: 1,
        setTransform: () => {},
        clearRect: () => {},
        fillRect: () => {},
        fill: () => {},
        stroke: () => {},
        beginPath: () => { last_pt = null; },
        moveTo: (x: number, y: number) => { last_pt = { x, y }; },
        lineTo: (x: number, y: number) => { if (last_pt) lines.push({ x1: last_pt.x, y1: last_pt.y, x2: x, y2: y }); last_pt = { x, y }; },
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
        onToggle={() => {}} onSeek={onSeek} row_height={24} label_width={180} note_width={200} />);

    const lane = screen.getByRole('img', { name: /^Inserter 1:/ });
    const canvas = lane.querySelector('canvas')!;
    Object.defineProperty(lane, 'clientWidth', { value: 100, configurable: true });
    Object.defineProperty(lane, 'clientHeight', { value: 22, configurable: true });
    Object.defineProperty(lane, 'clientLeft', { value: 1, configurable: true });
    Object.defineProperty(lane, 'clientTop', { value: 1, configurable: true });
    vi.spyOn(lane, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 102, 24));
    // Trigger resize redraw with the mocked 100px lane width.
    act(() => { window.dispatchEvent(new Event('resize')); });

    // Bar at [999, 1000) snaps to x=100, width=2 -> painted at left=105 (with 5px bleed), inside 110px canvas.
    expect(canvas.width).toBe(110);
    const edge_bar = strokes.find(s => s.args[0] === 105 && s.args[2] === 2);
    expect(edge_bar).toBeDefined();

    // Scrub starting on the right overhang clamps to the end of the lane (999).
    fireEvent.pointerDown(lane, { button: 0, pointerId: 1, clientX: 102 });
    expect(onSeek).toHaveBeenLastCalledWith(999);

    // Compare outline uses border-box minimum of 4px and strokes each of its 4 edges independently.
    strokes.length = 0;
    lines.length = 0;
    rerender(<TimingChart view="windows" groups={groupRows([row], 'none', item => item.name)}
        other={new Map([[row.id, row]])} other_mode="outline" tags={{ a: '#1', b: '#2', period_a: 1000, period_b: 1000 }}
        domain={{ start: 0, end: 1000 }} tick={0} overview={{ changes: [], current: undefined }} legend={null}
        missed={new Map()} missed_b={new Map()} hover={null} onHover={() => {}} open={new Set()}
        onToggle={() => {}} onSeek={onSeek} row_height={24} label_width={180} note_width={200} />);
    const other_lane = screen.getByRole('img', { name: /^#2, Inserter 1:/ });
    Object.defineProperty(other_lane, 'clientWidth', { value: 100, configurable: true });
    Object.defineProperty(other_lane, 'clientHeight', { value: 14, configurable: true });
    vi.spyOn(other_lane, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 14));
    strokes.length = 0;
    lines.length = 0;
    act(() => { window.dispatchEvent(new Event('resize')); });
    const outline_fill = strokes.find(s => s.args[2] === 4);
    expect(outline_fill).toBeDefined();
    expect(lines.length).toBe(4);
});

it('keeps both the recording summary tooltip and the native bar title in Item transfers', async () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const row: TimingRow = {
        id: 'inserter:1', kind: 'inserter', number: 1, label: 'Inserter 1',
        items: [], repeats: false, windows_key: '[]', window_count: 1, swing_count: 2, recorded_end: 100,
        bars: [{ start: 10, end: 30, styles: [{ color: '#0072b2', pattern: 'solid' }], text: 'Swing' }],
    };
    show(<TimingChart view="transfers" groups={groupRows([row], 'none', item => item.name)}
        other={null} other_mode="outline" tags={null}
        domain={{ start: 0, end: 100 }} tick={0} overview={{ changes: [], current: undefined }} legend={null}
        missed={new Map()} missed_b={new Map()} hover={null} onHover={() => {}} open={new Set()}
        onToggle={() => {}} onSeek={() => {}} row_height={24} label_width={180} note_width={200} />);

    const lane = screen.getByRole('img', { name: /^Inserter 1:/ });
    const layer = lane.querySelector('[data-bar-title]')!;
    Object.defineProperty(lane, 'clientWidth', { value: 100, configurable: true });
    Object.defineProperty(lane, 'clientLeft', { value: 0, configurable: true });
    vi.spyOn(lane, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 24));
    fireEvent.pointerMove(lane, { clientX: 20 });
    expect(layer.getAttribute('title')).toBe('Swing, ticks 10–29');
    act(() => { lane.focus(); });
    await waitFor(() => expect(screen.getByRole('tooltip').textContent).toBe('2 swings recorded over 100 ticks'));
    expect(layer.getAttribute('title')).toBe('Swing, ticks 10–29');
});

it('paints idle stripes, missed outline, ghost dashed top, every pattern from the correct origin, theme changes, and device-pixel ratios 1.25 and 2', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    const original_dpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
    const ops = {
        fillRects: [] as { x: number; y: number; w: number; h: number; fill: string }[],
        fills: [] as { rule?: string; fill: string }[],
        lines: [] as { x1: number; y1: number; x2: number; y2: number; dash: number[] }[],
        patterns: [] as { rotate: number; tile_w: number; tile_h: number; arcs: number }[],
        last_pt: null as { x: number; y: number } | null,
        cur_dash: [] as number[],
        cur_fill: '#000000',
        tile_arcs: 0,
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
        if (!this.hasAttribute('data-lane-canvas')) {
            return {
                fillStyle: '#000000',
                setTransform: () => {},
                fillRect: () => {},
                beginPath: () => {},
                arc: () => { ops.tile_arcs++; },
                fill: () => {},
            } as unknown as CanvasRenderingContext2D;
        }
        const ctx = {
            fillStyle: '#000000' as unknown,
            strokeStyle: '#000000',
            lineWidth: 1,
            setTransform: () => {},
            clearRect: () => {},
            translate: () => {},
            fillRect: (x: number, y: number, w: number, h: number) => { ops.fillRects.push({ x, y, w, h, fill: typeof ctx.fillStyle === 'string' ? ctx.fillStyle : 'pattern' }); },
            fill: (rule?: string) => { ops.fills.push({ rule, fill: typeof ctx.fillStyle === 'string' ? ctx.fillStyle : 'pattern' }); },
            stroke: () => {},
            beginPath: () => { ops.last_pt = null; },
            moveTo: (x: number, y: number) => { ops.last_pt = { x, y }; },
            lineTo: (x: number, y: number) => {
                if (ops.last_pt) ops.lines.push({ x1: ops.last_pt.x, y1: ops.last_pt.y, x2: x, y2: y, dash: [...ops.cur_dash] });
                ops.last_pt = { x, y };
            },
            roundRect: () => {},
            rect: () => {},
            save: () => {},
            restore: () => { ops.cur_dash = []; },
            clip: () => {},
            setLineDash: (d: number[]) => { ops.cur_dash = [...d]; },
            createPattern: (tile: HTMLCanvasElement) => {
                const meta = { rotate: 0, tile_w: tile.width, tile_h: tile.height, arcs: ops.tile_arcs };
                ops.tile_arcs = 0;
                ops.patterns.push(meta);
                return {
                    setTransform: (m: DOMMatrix) => { meta.rotate = Math.round(Math.atan2(m.b, m.a) * 180 / Math.PI); },
                };
            },
        };
        return ctx as unknown as CanvasRenderingContext2D;
    });

    const reset = () => { ops.fillRects = []; ops.fills = []; ops.lines = []; ops.patterns = []; ops.tile_arcs = 0; };
    const setDpr = (value: number) => {
        Object.defineProperty(window, 'devicePixelRatio', { value, configurable: true });
    };
    const renderLane = (row: TimingRow, other_mode: 'outline' | 'ghost' = 'outline', missed = new Map(), scheme: 'dark' | 'light' = 'dark') =>
        <ThemeProvider theme={createAppTheme(scheme)}>
            <TimingChart view="windows" groups={groupRows([row], 'none', item => item.name)}
                other={other_mode === 'ghost' ? new Map([[row.id, row]]) : null} other_mode={other_mode}
                tags={other_mode === 'ghost' ? { a: '#1', b: '#2', period_a: 100, period_b: 100 } : null}
                domain={{ start: 0, end: 100 }} tick={0} overview={{ changes: [], current: undefined }} legend={null}
                missed={missed} missed_b={new Map()} hover={null} onHover={() => {}} open={new Set()}
                onToggle={() => {}} onSeek={() => {}} row_height={24} label_width={180} note_width={200} />
        </ThemeProvider>;

    try {
        setDpr(1);
        const mixed_row: TimingRow = {
            id: 'inserter:1', kind: 'inserter', number: 1, label: 'Inserter 1',
            items: [], repeats: false, windows_key: '[]', window_count: 5, swing_count: 0,
            bars: [
                { start: 0, end: 20, idle: true, styles: [{ color: '#0072b2', pattern: 'solid' }], text: 'Idle' },
                { start: 20, end: 40, styles: [{ color: '#0072b2', pattern: 'horizontal' }], text: 'Horiz' },
                { start: 40, end: 60, styles: [{ color: '#0072b2', pattern: 'diagonal' }], text: 'Diag' },
                { start: 60, end: 80, styles: [{ color: '#0072b2', pattern: 'dots' }], text: 'Dots' },
            ],
        };
        const missed = new Map([[1, { copies: [{ missed: 1, swings: 10 }], text: 'Missed' }]]);
        const { rerender } = show(renderLane(mixed_row, 'ghost', missed, 'dark'));
        const lane = screen.getByRole('img', { name: /^Inserter 1:/ });
        const ghost_lane = screen.getByRole('img', { name: /^#2, Inserter 1:/ });
        for (const el of [lane, ghost_lane]) {
            Object.defineProperty(el, 'clientWidth', { value: 100, configurable: true });
            Object.defineProperty(el, 'clientHeight', { value: 24, configurable: true });
            Object.defineProperty(el, 'clientLeft', { value: 0, configurable: true });
            Object.defineProperty(el, 'clientTop', { value: 0, configurable: true });
            vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 24));
        }
        reset();
        act(() => { window.dispatchEvent(new Event('resize')); });

        // Idle stripes (width 1) + evenodd inset border.
        expect(ops.fillRects.filter(r => r.w === 1 && r.x >= 5 && r.x < 25).length).toBeGreaterThanOrEqual(4);
        expect(ops.fills.some(f => f.rule === 'evenodd')).toBe(true);
        // Horizontal stripes measured upward from bottom on both fill (bottom=26 -> 21,16,11) and ghost (bottom=28 -> 23,18,13,8).
        const horiz_ys = ops.fillRects.filter(r => r.x === 25 && r.w === 20 && r.h === 1).map(r => r.y);
        expect(horiz_ys).toEqual([21, 16, 11, 23, 18, 13, 8]);
        // Diagonal pattern rotated 45 degrees and dots pattern draws tile arcs.
        expect(ops.patterns.some(p => p.rotate === 45)).toBe(true);
        expect(ops.patterns.some(p => p.arcs > 0)).toBe(true);
        // Missed-swing ring drawn with evenodd using studio-miss color.
        expect(ops.fills.filter(f => f.rule === 'evenodd').length).toBeGreaterThanOrEqual(2);
        // Ghost dashed top stroke present.
        expect(ops.lines.some(l => l.dash.length === 2)).toBe(true);

        // Device pixel ratio 1.25: whole-device-pixel bleed ceil(5 * 1.25) = 7, canvas = 125 + 14 = 139.
        setDpr(1.25);
        reset();
        act(() => { window.dispatchEvent(new Event('resize')); });
        expect(lane.querySelector('canvas')!.width).toBe(139);
        // Device pixel ratio 2: bleed 10, canvas = 200 + 20 = 220.
        setDpr(2);
        reset();
        act(() => { window.dispatchEvent(new Event('resize')); });
        expect(lane.querySelector('canvas')!.width).toBe(220);

        // Theme change (dark -> light) repaints lane with updated resolved --studio-track token.
        const dark_idle_bg = ops.fillRects[0]?.fill;
        reset();
        rerender(renderLane(mixed_row, 'ghost', missed, 'light'));
        expect(ops.fillRects.length).toBeGreaterThan(0);
        expect(ops.fillRects[0]?.fill).not.toBe(dark_idle_bg);
    } finally {
        if (original_dpr) Object.defineProperty(window, 'devicePixelRatio', original_dpr);
    }
});
