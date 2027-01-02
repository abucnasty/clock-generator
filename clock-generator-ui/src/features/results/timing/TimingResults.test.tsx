// @vitest-environment happy-dom
import { ThemeProvider } from '@mui/material/styles';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { Config } from 'clock-generator/browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AUTOMATION_240, viewOf } from '@/test/checkedLanesFixtures';
import { oscillatingOf } from '@/test/oscillationFixture';
import { pageWidth, show } from '@/test/fixtures';
import { createAppTheme } from '@/theme/theme';
import { tokensFor } from '@/theme/tokens';
import * as client from '@/worker/timelineClient';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { TimingResults } from './TimingResults';

interface RecordedPattern {
    tile_width: number;
    tile_height: number;
    transforms: DOMMatrix[];
}
interface RecordedRect { x: number; y: number; w: number; h: number; fill: string; hatch: boolean }
interface RecordedText { text: string; x: number; y: number; fill: string; font: string }
interface RecordedCanvas {
    rects: RecordedRect[];
    texts: RecordedText[];
    transforms: number[][];
    patterns: RecordedPattern[];
    width: number;
    height: number;
}

const recorded_patterns = new WeakMap<object, RecordedPattern>();
const recorded_canvases = new WeakMap<HTMLCanvasElement, RecordedCanvas>();

function installCanvasStub() {
    const original_width = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width');
    const resetState = (canvas: HTMLCanvasElement) => {
        const state = recorded_canvases.get(canvas);
        if (state) {
            state.rects = [];
            state.texts = [];
            state.patterns = [];
            state.width = canvas.width;
            state.height = canvas.height;
        }
    };
    if (original_width?.set && original_width?.get) {
        Object.defineProperty(HTMLCanvasElement.prototype, 'width', {
            configurable: true,
            get() { return original_width.get!.call(this); },
            set(value: number) {
                original_width.set!.call(this, value);
                resetState(this as HTMLCanvasElement);
            },
        });
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, kind: string) {
        if (kind !== '2d') return null;
        let state = recorded_canvases.get(this);
        if (!state) {
            state = { rects: [], texts: [], transforms: [], patterns: [], width: this.width, height: this.height };
            recorded_canvases.set(this, state);
        }
        const ctx = {
            fillStyle: '#000000' as unknown,
            font: '',
            textBaseline: 'alphabetic',
            textAlign: 'left',
            setTransform: (...args: number[]) => {
                state!.width = this.width;
                state!.height = this.height;
                state!.transforms.push(args);
            },
            fillRect: (x: number, y: number, w: number, h: number) => {
                const hatch = typeof ctx.fillStyle === 'object' && ctx.fillStyle !== null && recorded_patterns.has(ctx.fillStyle);
                state!.rects.push({ x, y, w, h, fill: typeof ctx.fillStyle === 'string' ? ctx.fillStyle : 'pattern', hatch });
            },
            fillText: (text: string, x: number, y: number) => {
                state!.texts.push({ text, x, y, fill: typeof ctx.fillStyle === 'string' ? ctx.fillStyle : 'pattern', font: ctx.font });
            },
            createPattern: (source: HTMLCanvasElement) => {
                const meta: RecordedPattern = { tile_width: source.width, tile_height: source.height, transforms: [] };
                const pattern = {
                    __hatch: true,
                    setTransform: (matrix: DOMMatrix) => { meta.transforms.push(matrix); },
                };
                recorded_patterns.set(pattern, meta);
                state!.patterns.push(meta);
                return pattern;
            },
        };
        return ctx as unknown as CanvasRenderingContext2D;
    });
    return () => {
        if (original_width) Object.defineProperty(HTMLCanvasElement.prototype, 'width', original_width);
    };
}

let restoreCanvasWidth: (() => void) | null = null;

const canvasOps = (canvas: HTMLCanvasElement): RecordedCanvas =>
    recorded_canvases.get(canvas) ?? { rects: [], texts: [], transforms: [], patterns: [], width: canvas.width, height: canvas.height };

const barRects = (canvas: HTMLCanvasElement) =>
    canvasOps(canvas).rects.filter(rect => !rect.hatch && !(rect.x === 0 && rect.y === 0 && rect.w === canvas.width && rect.h === canvas.height));

const ore = { name: 'iron-ore', quality: 'normal' } as const;
const position = (x: number) => ({ position: { x, y: 2.5 } });
const build: Config = {
    setpoint: { item: ore, items_per_second: 1, copies: 1 }, machines: [], belts: [],
    chests: [5.5, 7.5].map((x, index) => ({ id: index + 1, type: 'buffer-chest', storage_size: 48, item_filter: ore, ...position(x) })),
    inserters: [{ id: 1, source: { type: 'chest', id: 1 }, sink: { type: 'chest', id: 2 }, ...position(6.5) }],
};
const with_drill: Config = { ...build, drills: { configs: [{ id: 1, type: 'electric-mining-drill', mined_item_name: ore, speed_bonus: 0,
    productivity: 0, target: { type: 'chest', id: 1 }, ...position(2.5) }] } };

/** A kept clock on 120 ticks, with nothing recorded and inserter 1 on in ticks 0 to 9 unless the fields say otherwise */
const clockOf = (fields: Partial<ClockAlternativeView> = {}, base = viewOf(AUTOMATION_240, 'time_study_windows')): ClockAlternativeView => ({
    ...base, simulationDurationTicks: 120, roundedWindowCycleTicks: undefined, cycleTicks: 120, inserterClocks: undefined, fuelView: null,
    stateTransitionHistory: { total_duration_ticks: 120, entities: [], reasons: [] },
    install: { book: false, wiring: [[1]], drills: [], lines: {} }, clockWindows: { 'inserter:1': [{ start: 0, end: 9 }] }, ...fields,
});
const page = (clocks: ClockAlternativeView[], props: Partial<Parameters<typeof TimingResults>[0]> = {}) =>
    <TimingResults active alternatives={clocks} selected_index={0} onSelect={() => {}} recommended_index={0} config={build} running={false}
        details={null} search={null} pending={[]} {...props} />;
const text = (selector: string) => document.querySelector(selector)?.textContent;
const bars = () => {
    const lane = document.querySelector('[data-timing-rows] [role="img"]');
    const label = lane?.getAttribute('aria-label') ?? '';
    const idx = label.indexOf(': ');
    if (idx < 0) return [];
    const detail = label.slice(idx + 2);
    return detail ? detail.split('; ') : [];
};
const laneMarks = (period: number, width = 300) => {
    const lane = document.querySelector<HTMLElement>('[data-timing-rows] [role="img"]');
    const canvas = lane?.querySelector('canvas');
    if (!lane || !canvas) return [];
    Object.defineProperty(lane, 'clientWidth', { value: width, configurable: true });
    Object.defineProperty(lane, 'clientHeight', { value: 22, configurable: true });
    Object.defineProperty(lane, 'clientLeft', { value: 0, configurable: true });
    Object.defineProperty(lane, 'clientTop', { value: 0, configurable: true });
    vi.spyOn(lane, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, width, 22));
    act(() => { window.dispatchEvent(new Event('resize')); });
    return barRects(canvas).map(r => [r.x - 5, r.x - 5 + r.w, period]);
};
/** The windows a preview draws, [first tick, first tick after], from the canvas marks of its strips */
const drawn = (selector: string, period: number, left = 0, width = 300) => {
    const canvas = document.querySelector<HTMLCanvasElement>(`${selector} canvas`);
    if (!canvas) return [];
    const tick = (at: number) => Math.round(at / width * period * 100) / 100;
    return barRects(canvas).map(rect => [tick(rect.x - left), tick(rect.x - left + rect.w)]);
};
const previews = (clock: ClockAlternativeView, period: number) => {
    const row = `[data-rail-clock="${clock.id}"]`;
    fireEvent.pointerMove(document.querySelector(row)!, { pointerType: 'mouse' });
    return [drawn(row, period), drawn('[data-rail-preview]', period, 26, 344)];
};

beforeEach(() => { restoreCanvasWidth = installCanvasStub(); });
afterEach(() => { restoreCanvasWidth?.(); restoreCanvasWidth = null; vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); pageWidth(1024); });

describe('the window cycle the timing view draws', () => {
    const windows = { 'inserter:1': [{ start: 350, end: 360 }] };
    it.each([
        { rounded: 356, last: 355, period: 356, until: 356 },
        { rounded: undefined, last: 356, period: 356.524, until: 357 },
    ])('takes $rounded as the rounded ticks of 356.524: the playhead ends at tick $last', ({ rounded, last, period, until }) => {
        vi.stubGlobal('IntersectionObserver', undefined);
        const clock = clockOf({ simulationDurationTicks: 356.524, cycleTicks: 356.524, roundedWindowCycleTicks: rounded, clockWindows: windows });
        show(page([clock]));
        const lane = document.querySelector<HTMLElement>('[data-timing-rows] [role="img"]')!;
        const lane_canvas = lane.querySelector('canvas')!;
        Object.defineProperty(lane, 'clientWidth', { value: 300, configurable: true });
        Object.defineProperty(lane, 'clientHeight', { value: 22, configurable: true });
        Object.defineProperty(lane, 'clientLeft', { value: 0, configurable: true });
        Object.defineProperty(lane, 'clientTop', { value: 0, configurable: true });
        vi.spyOn(lane, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 300, 22));
        act(() => { window.dispatchEvent(new Event('resize')); });

        expect(text('[data-fact="period"] dd')).toContain(rounded ? '356 ticks' : '356.52 ticks');
        expect(screen.getByRole('slider').getAttribute('aria-valuemax')).toBe(String(last));
        expect(bars()).toEqual([`On (window 350–${last}), ticks 350–${last}`]);
        // Assert drawn lane canvas marks directly (5px bleed on each side; chart domain uses ceil(period) = until).
        const lane_marks = barRects(lane_canvas).map(r => [r.x - 5, r.x - 5 + r.w]);
        expect(lane_marks).toEqual([[
            Math.round(350 / until * 300),
            Math.round(until / until * 300),
        ]]);
        for (const preview of previews(clock, period)) expect(preview).toEqual([[350, until]]);
    });
});

it.each([
    { ticks: [26.25, 52.5], note: '#2 opens 1 window per 52.5 ticks; #1 opens 2 in the same span' },
    { ticks: [27, 54], note: '#2 opens 1 window per 54 ticks; #1 opens 2 in the same span' },
])('compares the windows of two clocks over their exact window cycles: $ticks', ({ ticks, note }) => {
    const clocks = ticks.map((cycle, index) => clockOf({ id: `clock-${index}`, simulationDurationTicks: cycle, cycleTicks: cycle, clockWindows: { 'inserter:1': [{ start: 1, end: 9 }] } }));
    show(page(clocks));
    fireEvent.click(document.querySelector('[data-rail-compare]')!);
    expect(document.body.textContent).toContain(note);
});

it.each([
    { ticks: [76.8, 153.6], legend: '#1 76.8t · #2 153.6t', note: 'per 153.6 ticks' },
    { ticks: [1200, 2400], legend: '#1 1200t · #2 2400t', note: 'per 2400 ticks' },
])('gives the ticks of two clocks in the legend as in the text beside the chart: $ticks', ({ ticks, legend, note }) => {
    show(page(ticks.map((cycle, index) => clockOf({ id: `clock-${index}`, simulationDurationTicks: cycle, cycleTicks: cycle, clockWindows: { 'inserter:1': [{ start: 1, end: 9 }] } }))));
    fireEvent.click(document.querySelector('[data-rail-compare]')!);
    expect(text('[data-legend] li:last-child')).toBe(legend);
    expect(document.body.textContent).toContain(note);
});

it.each([
    { rounded: 76, end: 76 },
    { rounded: undefined, end: 77 },
])('ends the activity of a clock of 76.769 ticks where its recording does: rounded to $rounded', async ({ rounded, end }) => {
    vi.spyOn(client, 'requestTimelineRecording').mockReturnValue(new Promise(() => {}));
    show(page([clockOf({ simulationDurationTicks: 76.769, cycleTicks: 76.769, roundedWindowCycleTicks: rounded })]));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Activity' })); });
    expect(screen.getByRole('slider').getAttribute('aria-valuemax')).toBe(String(end - 1));
});

describe('the previews of an inserter on a clock of its own', () => {
    it.each([
        { modulus: 60, windows: [{ start: 0, end: 9 }], spans: [[0, 10], [60, 70]] },
        { modulus: 200, windows: [{ start: 0, end: 9 }, { start: 150, end: 159 }], spans: [[0, 10]] },
        { modulus: 120, windows: [{ start: 30, end: 39 }], spans: [[30, 40]] },
    ])('repeat its $modulus ticks over a window cycle of 120 as the timing view does', ({ modulus, windows, spans }) => {
        vi.stubGlobal('IntersectionObserver', undefined);
        const clock = clockOf({ inserterClocks: { 'inserter:1': { kind: 'own-windows', modulus, own_clock: true, window: windows[0], windows } } });
        show(page([clock]));
        expect(bars()).toHaveLength(spans.length);
        expect(laneMarks(120)).toHaveLength(spans.length);
        for (const preview of previews(clock, 120)) expect(preview).toEqual(spans);
    });
});

describe('an inserter that the blueprint gives no combinator', () => {
    const lineAt = (tick: number) => {
        fireEvent.change(screen.getByLabelText('Tick'), { target: { value: String(tick) } });
        return text('[data-on-now]');
    };
    it('is on at every tick, in the chart, the line and the previews, and the chart says why', () => {
        const clock = clockOf({ install: { book: false, wiring: [], drills: [], lines: {} } });
        show(page([clock]));
        const lane = document.querySelector<HTMLElement>('[data-timing-rows] [role="img"]')!;
        Object.defineProperty(lane, 'clientWidth', { value: 120, configurable: true });
        Object.defineProperty(lane, 'clientLeft', { value: 1, configurable: true });
        vi.spyOn(lane, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 122, 24));
        fireEvent.pointerMove(lane, { clientX: 6 });
        expect(lane.querySelector('[data-bar-title]')?.getAttribute('title')).toBe('Always on, ticks 0–119');
        expect(text('[data-row="inserter:1"]')).toContain('Not on the clock, so not wired.');
        for (const tick of [5, 30]) expect(lineAt(tick)).toContain('1 enabled · 1 always on');
    });
    it('is in the count of enabled inserters at every tick', () => {
        const two: Config = { ...build, inserters: [build.inserters[0], { ...build.inserters[0], id: 2, ...position(9.5) }] };
        const windows = [{ start: 0, end: 9 }];
        const enabledAt = (wiring: number[][]) => {
            const { unmount } = show(page([clockOf({ clockWindows: { 'inserter:1': windows, 'inserter:2': windows },
                install: { book: false, wiring, drills: [], lines: {} } })], { config: two }));
            const counts = [5, 30].map(tick => { lineAt(tick); return screen.getByText(/^\d+ enabled$/).textContent!.trim(); });
            unmount();
            return counts;
        };
        expect(enabledAt([[1, 2]])).toEqual(['2 enabled', '0 enabled']);
        expect(enabledAt([[1]])).toEqual(['2 enabled', '1 enabled']);
    });
    it('replays only the blueprint wiring without a simulation selector', async () => {
        vi.spyOn(client, 'requestTimelineRecording').mockReturnValue(new Promise(() => {}));
        show(page([clockOf({ install: { book: false, wiring: [], drills: [], lines: {} } })]));
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Activity' })); });
        expect(lineAt(30)).toContain('1 enabled · 1 always on');
        expect(screen.queryByRole('button', { name: 'Plan' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Clock' })).toBeNull();
        expect(vi.mocked(client.requestTimelineRecording).mock.calls.map(([request]) => request.mode)).toEqual(['clock']);
    });
    it('names the compared clock that leaves it on', () => {
        show(page([clockOf({ id: 'a' }), clockOf({ id: 'b', install: { book: false, wiring: [], drills: [], lines: {} } })]));
        fireEvent.click(document.querySelector('[data-rail-compare]')!);
        expect(text('[data-always-on-reason]')).toBe('#2: Not on the clock, so not wired.');
    });
    it('dismisses the focused ID tooltip before exiting comparison', async () => {
        const { user } = show(page([clockOf({ id: 'a' }), clockOf({ id: 'b', install: { book: false, wiring: [], drills: [], lines: {} } })]));
        fireEvent.click(document.querySelector('[data-rail-compare]')!);
        const [first, second] = document.querySelectorAll<HTMLElement>('[data-enabled-summary]');
        expect(first.textContent).toBe('#1 1 enabled');
        expect(second.textContent).toBe('#2 1 enabled · 1 always on');
        act(() => first.focus());
        await user.tab();
        expect(document.activeElement).toBe(second);
        expect((await screen.findByRole('tooltip')).textContent).toContain('Always on: Inserters 1');
        await user.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
        expect(document.activeElement).toBe(second);
        await user.keyboard('{Escape}');
        expect(document.querySelector('[data-compare-chip]')).toBeNull();
        expect(document.activeElement).toBe(first);
    });
    it('keeps its own row beside another that is always on for another reason', () => {
        const two: Config = { ...build, inserters: [build.inserters[0], { ...build.inserters[0], id: 2, ...position(9.5) }] };
        show(page([clockOf({ install: { book: false, wiring: [], drills: [], lines: {} } })], { config: two }));
        expect(text('[data-row="inserter:1"]')).toContain('Not on the clock, so not wired.');
        expect(text('[data-row="inserter:2"]')).not.toContain('Not on the clock');
    });
    it('keeps its windows in a saved clock without a wiring list', () => {
        vi.stubGlobal('IntersectionObserver', undefined);
        show(page([clockOf({ install: undefined })]));
        expect(bars()).toEqual(['On (window 0–9), ticks 0–9']);
        expect(laneMarks(120)).toEqual([[0, 25, 120]]);
        expect(lineAt(30)).toBe('Tick 30 · 0 enabled');
        expect(document.body.textContent).not.toContain('Not on the clock');
    });
});

describe('mining drills in the enabled entities', () => {
    const clock = clockOf({ clockWindows: { 'inserter:1': [{ start: 0, end: 9 }], 'drill:1': [{ start: 5, end: 19 }] } });
    const at = (tick: number) => {
        fireEvent.change(screen.getByLabelText('Tick'), { target: { value: String(tick) } });
        return [text('[data-on-now]'), text('[data-build-dock] div div span'), document.querySelectorAll('[data-build-dock] [data-on]').length];
    };
    it('reveals inserter and drill IDs on hover without listing them in the summary', async () => {
        const { user } = show(page([clock], { config: with_drill }));
        fireEvent.change(screen.getByLabelText('Tick'), { target: { value: '7' } });
        const summary = screen.getByText('2 enabled').closest<HTMLElement>('[tabindex]')!;
        expect(summary.tabIndex).toBe(0);
        expect(summary.textContent).not.toContain('Inserters');
        await user.hover(summary);
        expect((await screen.findByRole('tooltip')).textContent).toContain('Inserters 1, drill 1');
        await user.unhover(summary);
        await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());
    });
    it('counts drill 1 apart from inserter 1 in the profile, the line, the next changes and the build', () => {
        pageWidth(1920);
        vi.stubGlobal('ResizeObserver', class {
            callback: ResizeObserverCallback;
            constructor(callback: ResizeObserverCallback) { this.callback = callback; }
            observe() { this.callback([{ contentRect: { height: 500 } } as ResizeObserverEntry], this as never); }
            disconnect() {}
        });
        show(page([clock], { config: with_drill }));
        const profile = screen.getByRole('img', { name: 'Number of enabled inserters and drills over time' });
        vi.spyOn(profile, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 120, 14));
        const titles = [0, 5, 10, 20].map(tick => {
            fireEvent.pointerMove(profile, { clientX: tick + 0.5 });
            return profile.querySelector('title')?.textContent;
        });
        expect(titles).toEqual([
            'Tick 0 · Inserters 1', 'Tick 5 · Inserters 1, drill 1', 'Tick 10 · Drill 1', 'Tick 20 · None enabled']);
        for (const change of [/5t.*On · Drill 1$/, /10t.*Off · Inserters 1$/, /20t.*Off · Drill 1$/]) expect(screen.getByRole('button', { name: change })).toBeTruthy();
        expect(at(7)).toEqual(['Tick 7 · 2 enabled', '2 on', 2]);
        expect(at(15)).toEqual(['Tick 15 · 1 enabled', '1 on', 1]);
        expect(document.querySelector('[data-build-dock] [data-box-number-bg][data-on]')).not.toBeNull();
        expect(at(30)).toEqual(['Tick 30 · 0 enabled', '0 on', 0]);
    });
    it('keeps the texts of a clock with no drill', () => {
        pageWidth(1920);
        show(page([clockOf()]));
        const profile = screen.getByRole('img', { name: 'Number of enabled inserters over time' });
        vi.spyOn(profile, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 120, 14));
        fireEvent.pointerMove(profile, { clientX: 0.5 });
        expect(profile.querySelector('title')?.textContent).toBe('Tick 0 · Inserters 1');
        fireEvent.pointerMove(profile, { clientX: 10.5 });
        expect(profile.querySelector('title')?.textContent).toBe('Tick 10 · None enabled');
        expect(screen.getByRole('button', { name: /10t.*Off · 1$/ })).toBeTruthy();
    });
});

describe('a view whose recording does not come', () => {
    const open = async (view: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: view })); }); };
    it.each(['Item transfers', 'Activity'])('says the error of a failed recording once in %s', async view => {
        vi.spyOn(client, 'requestTimelineRecording').mockRejectedValue(new Error('The replay stopped.'));
        show(page([clockOf()]));
        await open(view);
        expect(screen.getAllByText('The replay stopped.')).toHaveLength(1);
        expect(screen.queryByText(/^Recording(…| this)/)).toBeNull();
        expect(text('[data-row="inserter:1"]')).toContain('Not recorded');
        await open('Enable windows');
        expect(screen.queryByText('The replay stopped.')).toBeNull();
    });
    it.each(['Item transfers', 'Activity'])('says Not recorded in %s of a clock that cannot be recorded', async view => {
        show(page([clockOf({ fuelView: {} as ClockAlternativeView['fuelView'] })]));
        await open(view);
        expect(screen.getAllByText('Not recorded')).toHaveLength(1);
        expect(screen.queryByText(/^Recording(…| this)/)).toBeNull();
    });
    it.each(['Item transfers', 'Activity'])('says in %s of two clocks which recording failed', async view => {
        const other = clockOf({ id: 'other', simulationDurationTicks: 60, cycleTicks: 60 });
        vi.spyOn(client, 'requestTimelineRecording').mockImplementation(request =>
            Promise.reject(new Error(JSON.stringify(request).includes('60') ? 'The second stopped.' : 'The first stopped.')));
        show(page([clockOf(), other]));
        fireEvent.click(screen.getByRole('option', { name: /^Rank 2/ }), { shiftKey: true });
        await open(view);
        expect(screen.getByText('#1: The first stopped.')).toBeTruthy();
        expect(screen.getByText('#2: The second stopped.')).toBeTruthy();
        expect(screen.getAllByText('Not recorded')).toHaveLength(2);
    });
    it.each(['Item transfers', 'Activity'])('says Not recorded in %s for the other clock alone', async view => {
        vi.spyOn(client, 'requestTimelineRecording').mockReturnValue(new Promise(() => {}));
        show(page([clockOf(), clockOf({ id: 'other', fuelView: {} as ClockAlternativeView['fuelView'] })]));
        fireEvent.click(screen.getByRole('option', { name: /^Rank 2/ }), { shiftKey: true });
        await open(view);
        expect(screen.getAllByText('Recording…')).toHaveLength(1);
        expect(screen.getAllByText('Not recorded')).toHaveLength(1);
    });
    it('says Recording… while the recording runs', async () => {
        vi.spyOn(client, 'requestTimelineRecording').mockReturnValue(new Promise(() => {}));
        show(page([clockOf()]));
        await open('Item transfers');
        expect(screen.getByText('Recording…')).toBeTruthy();
    });
});

it('downloads a plain text report of the selected build even if clipboard access is denied', async () => {
    const { user } = show(page([clockOf({ copies: 1 })]));
    const copy = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:report');
    let file_name = '';
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { file_name = this.download; });
    await user.click(screen.getByRole('button', { name: 'Diagnostics' }));
    await user.click(screen.getByRole('button', { name: 'Copy report' }));
    expect(screen.getByText(/Could not copy/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Download .txt' }));
    expect(file_name).toBe('clock-report.txt');
    const file = create.mock.calls[0][0] as Blob;
    expect(file.type).toMatch(/^text\/plain/);
    const report = await file.text();
    expect(report).toBe(copy.mock.calls[0][0]);
    expect(report).toContain('Iron ore at 1/s');
    expect(report).toContain('1 inserter');
    expect(report).toContain('120 ticks');
    expect(report).toContain('Time-Study Windows');
});

describe('the reason a clock fails', () => {
    const what = 'In a long run the build moved 288 of 288 items a period on average over a long run. It repeats.';
    const failing = (clock: ClockAlternativeView): ClockAlternativeView => ({ ...clock,
        insights: [{ id: 'unstable', scope: 'clock', title: 'Not stable', what, why: 'The hands are late.', explanation: '' }] });
    it('gives the numbers of the status for a clock that oscillates', async () => {
        const { user } = show(page([failing({ ...oscillatingOf(clockOf()), copies: 1 })]));
        expect(text('[data-failing-test="one-copy"]')).toBe('Clock alone: Oscillates. Makes 432 then 144 items a period, 288 expected · repeats every 26 periods');
        await user.click(screen.getByRole('button', { name: 'Diagnostics' }));
        await user.click(screen.getByRole('button', { name: 'Copy report' }));
        const report = await navigator.clipboard.readText();
        expect(report).toContain('Not stable. It repeats. The hands are late.');
        expect(report).not.toContain('288 of 288');
    });
    it('keeps the note of a clock that underproduces', async () => {
        const { user } = show(page([failing(clockOf({}, viewOf(AUTOMATION_240, 'takt_batches_observed_swings_4')))]));
        expect(text('[data-failing-test="one-copy"]')).toBe(`One copy alone: Makes 180/s of 240/s. ${what}`);
        await user.click(screen.getByRole('button', { name: 'Diagnostics' }));
        await user.click(screen.getByRole('button', { name: 'Copy report' }));
        const report = await navigator.clipboard.readText();
        expect(report).toContain(`Not stable. ${what} The hands are late.`);
    });
});

it.each([['destroyed', 'Destroys', 'destroys'], ['made', 'Makes', 'makes']] as const)('says what a build that counts items %s does', (counts, title, third) => {
    show(page([clockOf({ counts })]));
    expect(text('[data-fact="rate"] dt')).toBe(`${title}, all copies`);
    expect(screen.getByRole('option').getAttribute('aria-label')).toContain(`; ${third} 240/s;`);
});

it.each([[0.5, '5 per second on one copy'], [1, '5 per second'], [2, '5 per second on one copy · other copies pending']])('names the copy of a preview on a build of %s copies', (copies, line) => {
    show(page([clockOf()], { find_previews: [{ id: { run: '1', pass: 0, task: 'primary', attempt: 1, windows: 'w' }, copies, items_per_second: 5, ticks: 200 }] as never }));
    expect(text('[data-find-preview] p + *')).toBe(line);
});

it('offers Compare only with another clock in the list', () => {
    const { rerender } = show(page([clockOf()]));
    expect(screen.queryByRole('button', { name: 'Compare…' })).toBeNull();
    rerender(page([clockOf(), clockOf({ id: 'other' })]));
    expect(screen.getByRole('button', { name: 'Compare…' })).toBeTruthy();
});

it('holds the playback while the view is not active and goes on from the same tick', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    const clocks = [clockOf()];
    const { rerender } = show(page(clocks));
    const tick = () => Number(document.querySelector<HTMLInputElement>('[data-tick-input]')!.value);
    const run = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    run(500);
    const held = tick();
    expect(held).toBeGreaterThan(20);
    rerender(page(clocks, { active: false }));
    run(700);
    expect(tick()).toBe(held);
    rerender(page(clocks));
    run(100);
    expect(tick()).toBeGreaterThan(held);
    expect(tick()).toBeLessThan(held + 10);
});

it('keeps the zoom, the selection and the tick while the build is in fullscreen, and Escape only leaves it', () => {
    pageWidth(1700);
    let size = { width: 400, height: 500 };
    const observers = new Set<() => void>();
    vi.stubGlobal('ResizeObserver', class {
        run: () => void;
        constructor(callback: (entries: unknown[]) => void) { this.run = () => callback([{ contentRect: size }]); }
        observe() { observers.add(this.run); this.run(); }
        disconnect() { observers.delete(this.run); }
    });
    const resize = (width: number, height: number) => act(() => { size = { width, height }; observers.forEach(run => run()); });
    show(page([clockOf(), clockOf({ id: 'other' })]));
    fireEvent.click(screen.getByRole('option', { name: /^Rank 2/ }), { shiftKey: true });
    const layout = screen.getByRole('group', { name: 'The layout of the build' });
    const shown = () => ({ transform: layout.querySelector('g[transform^="translate"]')!.getAttribute('transform'),
        selected: screen.getByText(/^Selected: /).textContent, tick: document.querySelector<HTMLInputElement>('[data-tick-input]')!.value });
    fireEvent.click(layout.querySelector('[data-entity="inserter:1"], [aria-label^="Inserter 1"]')!);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    fireEvent.click(screen.getByRole('button', { name: 'Step forward one tick' }));
    const before = shown();
    expect(before.tick).toBe('1');

    fireEvent.click(screen.getByRole('button', { name: 'Fullscreen' }));
    resize(1600, 800);
    const dialog = screen.getByRole('dialog', { name: 'Build · Layout' });
    expect(dialog.contains(layout)).toBe(true);
    expect(within(dialog).getByRole('button', { name: 'Play' })).toBeTruthy();
    fireEvent.keyDown(dialog, { key: 'ArrowRight' });
    // turned or resized across the widths where the page puts the build elsewhere
    for (const width of [1200, 800, 1000, 800]) {
        pageWidth(width);
        expect(screen.getByRole('dialog').contains(layout)).toBe(true);
    }
    fireEvent.keyDown(dialog, { key: 'Escape' });
    resize(400, 500);

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(layout.isConnected).toBe(true);
    expect(shown()).toEqual({ ...before, tick: '2' });
    expect(document.querySelector('[data-compare-chip]')).toBeTruthy();
});

it('renders a workspace-supplied check action in the selected clock header controls and displays explicit longer-check outcomes', () => {
    const loss = { start: 'full' as const, clock_tick: 3, output_items_per_window_cycle: 9, expected_output_items: 10, items_per_second: 216, rate_off_target: -24 };
    const cases = [
        { outcome: { answer: 'unchecked' as const }, header: 'Longer check: not checked', rail: 'Not checked' },
        { outcome: { answer: 'holds' as const }, header: 'Longer check: passed', rail: 'Longer check: passed' },
        { outcome: { answer: 'falls_short' as const, loss }, header: 'Longer check: unstable', rail: 'Longer check: unstable' },
        { outcome: { answer: 'none' as const }, header: 'Longer check: no answer', rail: 'Longer check: no answer' },
    ];
    for (const entry of cases) {
        const { unmount } = show(page([clockOf({ longer_check: entry.outcome })], {
            longer_check_action: <button type="button">Run longer check</button>,
        } as Parameters<typeof page>[1]));
        const header = document.querySelector<HTMLElement>('[data-clock-header]')!;
        const controls = header.querySelector<HTMLElement>('[data-clock-controls]')!;
        expect(within(controls).getByRole('button', { name: 'Run longer check' })).toBeTruthy();
        expect(header.querySelector('details')).toBeNull();
        const row = screen.getByRole('option');
        expect(screen.queryByText('All checks passed')).toBeNull();
        if (entry.outcome.answer === 'holds' || entry.outcome.answer === 'unchecked') {
            expect(row.textContent).not.toContain(entry.rail);
            if (entry.outcome.answer === 'holds') expect(row.getAttribute('aria-label')).toContain('passed longer stability check');
            else expect(row.getAttribute('aria-label')).not.toContain('longer stability check not run');
            expect(within(header).getByText('Stable')).toBeTruthy();
            expect(header.textContent).not.toContain(entry.header);
            fireEvent.click(within(controls).getByRole('button', { name: 'Diagnostics' }));
            const dialog = screen.getByRole('dialog');
            expect(dialog.textContent).toContain(entry.header);
            expect(dialog.textContent).toContain('Recommended');
        } else {
            expect(header.textContent).toContain(entry.header);
            expect(row.textContent).toContain(entry.rail);
        }
        unmount();
    }
});

it('keeps the same number of page elements on a clock card and its larger preview regardless of window count', () => {
    const windowsOf = (count: number) => Array.from({ length: count }, (_, i) => ({ start: i * 4, end: i * 4 + 1 }));
    const elementCount = (count: number) => {
        const period = count * 4;
        const clock = clockOf({ id: `c-${count}`, simulationDurationTicks: period, cycleTicks: period, clockWindows: { 'inserter:1': windowsOf(count) } });
        const { unmount } = show(page([clock]));
        const card = document.querySelector(`[data-rail-clock="${clock.id}"]`)!;
        fireEvent.pointerMove(card, { pointerType: 'mouse' });
        const preview = document.querySelector('[data-rail-preview]')!;
        const counts = { card: card.querySelectorAll('*').length, preview: preview.querySelectorAll('*').length };
        unmount();
        return counts;
    };
    expect(elementCount(2000)).toEqual(elementCount(2));
});

it('draws unmerged fractional geometry matching the previous SVG across 11px, 16px, and preview surfaces', () => {
    const period = 12000;
    const dense_windows = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [
        `inserter:${i + 1}`,
        i === 0 ? [{ start: 0, end: 1 }, { start: 10, end: 11 }] : [{ start: 0, end: period - 1 }],
    ]));
    const wiring = [Array.from({ length: 14 }, (_, i) => i + 1)];
    const clock = clockOf({ simulationDurationTicks: period, cycleTicks: period, clockWindows: dense_windows, install: { book: false, wiring, drills: [], lines: {} } });

    const checkSurface = (selector: string, height: number, left: number, plot_width: number, compact: boolean) => {
        pageWidth(1024, compact ? 700 : 900);
        const { unmount } = show(page([clock]));
        const card = document.querySelector(`[data-rail-clock="${clock.id}"]`)!;
        if (selector === '[data-rail-preview]') fireEvent.pointerMove(card, { pointerType: 'mouse' });
        const canvas = document.querySelector<HTMLCanvasElement>(`${selector} canvas`)!;
        const rects = barRects(canvas);
        const pitch = height / 14;
        const band = Math.max(0.7, pitch - 0.35);
        // 2 bars on row 1 that overlap after min_width=1.5 (drawn separately, unmerged) + 1 bar on each of rows 2..14
        expect(rects).toHaveLength(15);
        expect(rects[0].x).toBeCloseTo(left, 5);
        expect(rects[0].w).toBeCloseTo(1.5, 5);
        expect(rects[0].y).toBeCloseTo(0, 5);
        expect(rects[0].h).toBeCloseTo(band, 5);
        expect(rects[1].x).toBeCloseTo(left + 10 / period * plot_width, 5);
        expect(rects[1].w).toBeCloseTo(1.5, 5);
        expect(rects[1].y).toBeCloseTo(0, 5);
        expect(rects[1].h).toBeCloseTo(band, 5);
        for (let r = 1; r < 14; r++) {
            expect(rects[r + 1].y).toBeCloseTo(r * pitch, 5);
            expect(rects[r + 1].h).toBeCloseTo(band, 5);
            expect(rects[r + 1].x).toBeCloseTo(left, 5);
            expect(rects[r + 1].w).toBeCloseTo(plot_width, 5);
        }
        unmount();
    };

    checkSurface(`[data-rail-clock="${clock.id}"]`, 11, 0, 300, true);
    checkSurface(`[data-rail-clock="${clock.id}"]`, 16, 0, 300, false);
    checkSurface('[data-rail-preview]', 133, 26, 344, false);
});

it('changes drawn output on a compact 14-row card when row 3 toggles under solid row 4', () => {
    pageWidth(1024, 700);
    const wiring = [Array.from({ length: 14 }, (_, i) => i + 1)];
    const renderWith = (row3_windows: { start: number; end: number }[]) => {
        const windows = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [
            `inserter:${i + 1}`,
            i === 2 ? row3_windows : i === 3 ? [{ start: 0, end: 119 }] : [],
        ]));
        const clock = clockOf({ clockWindows: windows, install: { book: false, wiring, drills: [], lines: {} } });
        const { unmount } = show(page([clock]));
        const canvas = document.querySelector<HTMLCanvasElement>(`[data-rail-clock="${clock.id}"] canvas`)!;
        const rects = barRects(canvas);
        unmount();
        return rects;
    };
    const without_row3 = renderWith([]);
    const with_row3 = renderWith([{ start: 10, end: 50 }]);
    expect(with_row3).toHaveLength(without_row3.length + 1);
    const pitch = 11 / 14;
    expect(with_row3[0].y).toBeCloseTo(2 * pitch, 5);
    expect(with_row3[1].y).toBeCloseTo(3 * pitch, 5);
});

it('scales the responsive card from 300-unit coordinates and keeps the fixed preview at 370 units', () => {
    const original_dpr = window.devicePixelRatio;
    const resize_callbacks = new Map<Element, ResizeObserverCallback>();
    vi.stubGlobal('ResizeObserver', class {
        callback: ResizeObserverCallback;
        constructor(callback: ResizeObserverCallback) { this.callback = callback; }
        observe(target: Element) { resize_callbacks.set(target, this.callback); }
        disconnect() {}
    });
    Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
    try {
        const clock = clockOf({
            simulationDurationTicks: 12000,
            cycleTicks: 12000,
            clockWindows: { 'inserter:1': [{ start: 0, end: 1 }, { start: 50, end: 51 }] },
        });
        show(page([clock]));
        const card = document.querySelector(`[data-rail-clock="${clock.id}"]`)!;
        const card_canvas = card.querySelector('canvas')!;
        act(() => {
            resize_callbacks.get(card_canvas)?.([{ contentRect: { width: 600 } } as ResizeObserverEntry], {} as ResizeObserver);
        });
        expect(card_canvas.width).toBe(1200);
        expect(canvasOps(card_canvas).transforms.at(-1)).toEqual([4, 0, 0, 2, 0, 0]);
        const card_bars = barRects(card_canvas);
        expect(card_bars).toHaveLength(2);
        expect(card_bars[0].w).toBeCloseTo(1.5, 5);
        expect(card_bars[1].x).toBeCloseTo(50 / 12000 * 300, 5);
        expect(card_bars[1].w).toBeCloseTo(1.5, 5);

        fireEvent.pointerMove(card, { pointerType: 'mouse' });
        const preview_canvas = document.querySelector<HTMLCanvasElement>('[data-rail-preview] canvas')!;
        expect(canvasOps(preview_canvas).transforms.at(-1)).toEqual([2, 0, 0, 2, 0, 0]);
        const preview_bars = barRects(preview_canvas);
        expect(preview_bars).toHaveLength(2);
        expect(preview_bars[0].x).toBeCloseTo(26, 5);
        expect(preview_bars[0].w).toBeCloseTo(1.5, 5);
        expect(preview_bars[1].x).toBeCloseTo(26 + 50 / 12000 * 344, 5);
        expect(preview_bars[1].w).toBeCloseTo(1.5, 5);
    } finally {
        Object.defineProperty(window, 'devicePixelRatio', { value: original_dpr, configurable: true });
    }
});

it('draws always-on hatch, inserter numbers, theme colors, width, and device resolution on clock previews', () => {
    const original_dpr = window.devicePixelRatio;
    const listeners = new Set<() => void>();
    const resize_callbacks = new Map<Element, ResizeObserverCallback>();
    vi.stubGlobal('matchMedia', (query: string) => ({
        matches: false,
        media: query,
        addEventListener: (_: string, listener: () => void) => { listeners.add(listener); },
        removeEventListener: (_: string, listener: () => void) => { listeners.delete(listener); },
    }));
    vi.stubGlobal('ResizeObserver', class {
        callback: ResizeObserverCallback;
        constructor(callback: ResizeObserverCallback) { this.callback = callback; }
        observe(target: Element) { resize_callbacks.set(target, this.callback); }
        disconnect() {}
    });
    Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });
    try {
        const clock = clockOf({ install: { book: false, wiring: [], drills: [], lines: {} } });
        const { rerender } = show(<ThemeProvider theme={createAppTheme('dark')}>{page([clock])}</ThemeProvider>);
        const card = document.querySelector(`[data-rail-clock="${clock.id}"]`)!;
        const card_canvas = card.querySelector('canvas')!;
        expect(canvasOps(card_canvas).rects[0]).toEqual({
            x: 0, y: 0, w: card_canvas.width, h: card_canvas.height,
            fill: tokensFor('dark').studio['--studio-track'], hatch: false,
        });
        expect(canvasOps(card_canvas).rects.some(rect => rect.hatch)).toBe(true);
        const dark_fill = barRects(card_canvas)[0].fill;
        expect(dark_fill).toBe(tokensFor('dark').studio['--studio-neutral']);

        fireEvent.pointerMove(card, { pointerType: 'mouse' });
        const preview_canvas = document.querySelector<HTMLCanvasElement>('[data-rail-preview] canvas')!;
        expect(canvasOps(preview_canvas).texts.map(item => item.text)).toEqual(['1']);

        rerender(<ThemeProvider theme={createAppTheme('light')}>{page([clock])}</ThemeProvider>);
        const light_fill = barRects(card_canvas)[0].fill;
        expect(light_fill).toBe(tokensFor('light').studio['--studio-neutral']);
        expect(light_fill).not.toBe(dark_fill);

        act(() => {
            resize_callbacks.get(card_canvas)?.([{ contentRect: { width: 220 } } as ResizeObserverEntry], {} as ResizeObserver);
        });
        expect(card_canvas.width).toBe(220);
        expect(canvasOps(card_canvas).transforms.at(-1)).toEqual([220 / 300, 0, 0, 1, 0, 0]);

        act(() => {
            Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
            [...listeners].forEach(listener => listener());
        });
        expect(card_canvas.width).toBe(440);
        expect(canvasOps(card_canvas).transforms.at(-1)).toEqual([440 / 300, 0, 0, 2, 0, 0]);
        const pattern = canvasOps(card_canvas).patterns.at(-1);
        expect(pattern).toBeDefined();
        expect(pattern!.tile_width).toBe(12);
        expect(pattern!.tile_height).toBe(12);
        const matrix = pattern!.transforms.at(-1);
        expect(matrix).toBeDefined();
        const rad = 35 * Math.PI / 180;
        expect(matrix!.a).toBeCloseTo(Math.cos(rad) / 2, 5);
        expect(matrix!.b).toBeCloseTo(Math.sin(rad) / 2, 5);
        expect(matrix!.c).toBeCloseTo(-Math.sin(rad) / 2, 5);
        expect(matrix!.d).toBeCloseTo(Math.cos(rad) / 2, 5);
    } finally {
        Object.defineProperty(window, 'devicePixelRatio', { value: original_dpr, configurable: true });
    }
});

it('redraws a card image and its larger preview after contextlost and contextrestored', () => {
    const clock = clockOf();
    show(page([clock]));
    const card = document.querySelector(`[data-rail-clock="${clock.id}"]`)!;
    const card_canvas = card.querySelector('canvas')!;
    fireEvent.pointerMove(card, { pointerType: 'mouse' });
    const preview_canvas = document.querySelector<HTMLCanvasElement>('[data-rail-preview] canvas')!;

    for (const canvas of [card_canvas, preview_canvas]) {
        const before_bars = barRects(canvas).length;
        expect(before_bars).toBeGreaterThan(0);
        const before_count = canvasOps(canvas).transforms.length;
        const lost = new Event('contextlost', { cancelable: true });
        act(() => { canvas.dispatchEvent(lost); });
        // In 2D canvas, canceling contextlost suppresses restoration attempts.
        expect(lost.defaultPrevented).toBe(false);
        if (!lost.defaultPrevented) {
            act(() => { canvas.dispatchEvent(new Event('contextrestored')); });
        }
        expect(canvasOps(canvas).transforms.length).toBeGreaterThan(before_count);
        expect(barRects(canvas)).toHaveLength(before_bars);
    }
});

describe('One output cycle view and Flow replay removal', () => {
    it('omits Flow replay and Period parts, shows cycle readout and explanation, and advances while playing', () => {
        vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
        try {
            const multi = clockOf({ id: 'multi', cycleTicks: 64, simulationDurationTicks: 384 });
            show(page([multi]));
            expect(screen.queryByRole('button', { name: 'Flow replay' })).toBeNull();
            expect(screen.queryByRole('button', { name: 'Period parts' })).toBeNull();
            fireEvent.click(screen.getByRole('button', { name: 'One output cycle' }));

            expect(text('[data-cycle-now]')).toBe('Cycle 1 of 6 · ticks 0–63');
            expect(text('[data-cycle-explanation]')).toContain('from one group of output swings to the next');
            expect(document.querySelector('[data-cycle-compare]')).toBeNull();
            expect(text('[data-on-now]')).not.toContain('Part ');
            const ruler = () => screen.getByRole('slider', { name: 'Playhead tick scrubber' });
            expect(ruler().getAttribute('aria-valuemin')).toBe('0');
            expect(ruler().getAttribute('aria-valuemax')).toBe('63');

            // Play across the boundary at tick 64 (at 1x = 60 ticks/s, 1100 ms -> tick 66)
            fireEvent.click(document.querySelector('[data-play]')!);
            act(() => { vi.advanceTimersByTime(1100); });
            expect(text('[data-cycle-now]')).toBe('Cycle 2 of 6 · ticks 64–127');
            expect(ruler().getAttribute('aria-valuemin')).toBe('64');
            expect(ruler().getAttribute('aria-valuemax')).toBe('127');
            fireEvent.click(document.querySelector('[data-play]')!);
        } finally {
            vi.useRealTimers();
        }
    });

    it('explains a single-cycle clock so it does not look like a broken copy of Enable windows', () => {
        show(page([clockOf({ id: 'single', cycleTicks: 120, simulationDurationTicks: 120 })]));
        fireEvent.click(screen.getByRole('button', { name: 'One output cycle' }));
        expect(text('[data-cycle-now]')).toBe('Cycle 1 of 1 · ticks 0–119');
        expect(text('[data-cycle-explanation]')).toBe('This clock’s whole period is one output cycle, so this view matches Enable windows.');
    });

    it('matches chart ticks on a rounded clock and on fractional output cycles without leaving out a tick', () => {
        const rounded = clockOf({ id: 'rounded', cycleTicks: 38.3845, simulationDurationTicks: 76.769, roundedWindowCycleTicks: 76 });
        const { unmount } = show(page([rounded]));
        fireEvent.click(screen.getByRole('button', { name: 'One output cycle' }));
        expect(text('[data-cycle-now]')).toBe('Cycle 1 of 2 · ticks 0–37');
        expect(screen.getByRole('slider', { name: 'Playhead tick scrubber' }).getAttribute('aria-valuemax')).toBe('37');
        const tickInput = () => document.querySelector<HTMLInputElement>('[data-tick-input]')!;
        fireEvent.change(tickInput(), { target: { value: '38' } });
        expect(text('[data-cycle-now]')).toBe('Cycle 2 of 2 · ticks 38–75');
        expect(screen.getByRole('slider', { name: 'Playhead tick scrubber' }).getAttribute('aria-valuemin')).toBe('38');
        expect(screen.getByRole('slider', { name: 'Playhead tick scrubber' }).getAttribute('aria-valuemax')).toBe('75');
        unmount();

        const fractional = clockOf({ id: 'frac', cycleTicks: 33.5, simulationDurationTicks: 100.5 });
        show(page([fractional]));
        fireEvent.click(screen.getByRole('button', { name: 'One output cycle' }));
        const seen: [number, number][] = [];
        for (const t of [0, 34, 67]) {
            fireEvent.change(tickInput(), { target: { value: String(t) } });
            const slider = screen.getByRole('slider', { name: 'Playhead tick scrubber' });
            const min = Number(slider.getAttribute('aria-valuemin'));
            const max = Number(slider.getAttribute('aria-valuemax'));
            seen.push([min, max]);
            expect(text('[data-cycle-now]')).toContain(`ticks ${min}–${max}`);
        }
        expect(seen).toEqual([[0, 33], [34, 66], [67, 100]]);
        fireEvent.change(tickInput(), { target: { value: '33' } });
        expect(text('[data-cycle-now]')).toBe('Cycle 1 of 3 · ticks 0–33');
        fireEvent.change(tickInput(), { target: { value: '34' } });
        expect(text('[data-cycle-now]')).toBe('Cycle 2 of 3 · ticks 34–66');
    });

    it('uses clock A for both clocks during comparison and notes only when the two cycles differ', () => {
        const a = clockOf({ id: 'cmp-a', cycleTicks: 60, simulationDurationTicks: 120 });
        const equal_b = clockOf({ id: 'cmp-same', cycleTicks: 60, simulationDurationTicks: 120 });
        const diff_b = clockOf({ id: 'cmp-diff', cycleTicks: 40, simulationDurationTicks: 120 });
        const longer_b = clockOf({ id: 'cmp-long', cycleTicks: 60, simulationDurationTicks: 240 });
        show(page([a, equal_b, diff_b, longer_b]));
        fireEvent.click(screen.getByRole('button', { name: 'One output cycle' }));

        // Equal cycles: no comparison difference note
        fireEvent.click(screen.getByRole('option', { name: /^Rank 2/ }), { shiftKey: true });
        expect(text('[data-cycle-now]')).toBe('Cycle 1 of 2 · ticks 0–59');
        expect(document.querySelector('[data-cycle-compare]')).toBeNull();

        // Different cycle count & length: note names both clocks and A keeps ticks 0..119
        fireEvent.click(screen.getByRole('option', { name: /^Rank 3/ }), { shiftKey: true });
        expect(text('[data-cycle-now]')).toBe('Cycle 1 of 2 · ticks 0–59');
        expect(text('[data-cycle-compare]')).toBe('#1 sets the output cycle and ticks for both (#3 has 3 output cycles of 40 ticks).');

        // Different period (B longer than A): transport still uses A's period (120) and ticks stay within A's cycles
        fireEvent.click(screen.getByRole('option', { name: /^Rank 4/ }), { shiftKey: true });
        expect(text('[data-transport]')).toContain('/ 120');
        expect(text('[data-cycle-compare]')).toBe('#1 sets the output cycle and ticks for both (#4 has 4 output cycles of 60 ticks).');
    });

    it('keeps the One output cycle tab label and names input swings for a destroyed-item setpoint', () => {
        const destroyed = clockOf({ id: 'destroyed', counts: 'destroyed', cycleTicks: 1920, simulationDurationTicks: 5760 });
        show(page([destroyed]));
        fireEvent.click(screen.getByRole('button', { name: 'One output cycle' }));
        expect(text('[data-cycle-now]')).toBe('Cycle 1 of 3 · ticks 0–1919');
        expect(text('[data-cycle-explanation]')).toBe('The enable windows from one group of input swings to the next. Move the tick to see another output cycle.');
    });

    it('says nothing of output swings in One output cycle for a fluid setpoint', () => {
        const base_assessment = clockOf({ id: 'base' }).assessment;
        const fluid = clockOf({
            id: 'fluid',
            cycleTicks: 60,
            simulationDurationTicks: 180,
            assessment: { ...base_assessment, product_kind: 'fluid' },
        });
        show(page([fluid]));
        fireEvent.click(screen.getByRole('button', { name: 'One output cycle' }));
        expect(text('[data-cycle-now]')).toBe('Cycle 1 of 3 · ticks 0–59');
        expect(text('[data-cycle-explanation]')).toBe('The enable windows for one output cycle of the period. Move the tick to see another output cycle.');
        expect(text('[data-cycle-explanation]')).not.toMatch(/swing/i);
    });

    it('wraps the shared play loop back to tick 0 at the end of the period without drift', () => {
        vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
        try {
            const period = 120;
            show(page([clockOf({ id: 'wrap', cycleTicks: 60, simulationDurationTicks: period })]));
            fireEvent.click(screen.getByRole('button', { name: 'One output cycle' }));
            const tick = () => Number(document.querySelector<HTMLInputElement>('[data-tick-input]')!.value);
            const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

            // At 1x (60 ticks/s), 120 ticks = 2000 ms: tick 119 wraps cleanly to 0 on the next tick
            fireEvent.click(document.querySelector('[data-play]')!);
            advance(1984);
            expect(tick()).toBe(period - 1);
            expect(text('[data-cycle-now]')).toBe('Cycle 2 of 2 · ticks 60–119');
            advance(16);
            expect(tick()).toBe(0);
            expect(text('[data-cycle-now]')).toBe('Cycle 1 of 2 · ticks 0–59');
            // A second full period lands on tick 0 again with no 1-tick drift
            advance(2000);
            expect(tick()).toBe(0);
            fireEvent.click(document.querySelector('[data-play]')!);
        } finally {
            vi.useRealTimers();
        }
    });
});
