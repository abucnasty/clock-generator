// @vitest-environment happy-dom
import { act, fireEvent, screen } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AUTOMATION_240, viewOf } from '@/test/checkedLanesFixtures';
import { pageWidth, show } from '@/test/fixtures';
import { cableLayout } from '@/test/layoutBuild';
import { recordingContext } from '@/test/routeScenes';
import { COMBINATOR_COLOURS } from '@/utils/combinatorColours';
import { buildPictureOf, keptPictureOf } from '@/utils/layoutBuildPicture';
import { BADGE_FILL } from '@/utils/layoutColours';
import { layoutOf } from '@/utils/layoutOf';
import { tileSizeOf } from '@/utils/layoutSizes';
import type { ClockInstallFacts } from '@/worker/installFacts';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { WiringList } from '../copy/InstallSteps';
import { TimingResults } from './TimingResults';

const { build: cableBuild, factorio_data } = cableLayout(engine);
const build = cableBuild();
const read = engine.readLayoutBuild(build, factorio_data);
if (read.kind !== 'read' || read.status !== 'ready') throw new Error(read.kind);
const config = read.config;
const picture = buildPictureOf(keptPictureOf({ build, read }))!;
const [first, second] = config.inserters.map(({ id }) => id!);

const contexts = new Map<HTMLCanvasElement, ReturnType<typeof recordingContext>>();
beforeEach(() => {
    pageWidth(1920);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
        const context = contexts.get(this) ?? recordingContext();
        contexts.set(this, context);
        return context as never;
    });
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => { run(0); return 1; });
    vi.stubGlobal('ResizeObserver', class {
        run: () => void;
        constructor(callback: (entries: unknown[]) => void) { this.run = () => callback([{ contentRect: { width: 600, height: 600 } }]); }
        observe() { this.run(); }
        disconnect() {}
    });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); contexts.clear(); pageWidth(1024); });

/** What the picture painted since the last look: each text with the fill of its badge, the colours of its strokes, and where the numbers of what is on stand */
function painted() {
    const calls = [...contexts.values()].flatMap(context => context.calls.splice(0));
    const texts: [text: string, fill: unknown][] = [], strokes = new Set<unknown>(), places = new Map<string, [number, number]>();
    let fills: unknown[] = [];
    for (const [name, args] of calls) {
        if (name === 'set:fillStyle') fills = [...fills.slice(-1), args[0]];
        else if (name === 'set:strokeStyle') strokes.add(args[0]);
        else if (name === 'fillText') {
            texts.push([args[0] as string, fills[0]]);
            if (fills[0] === BADGE_FILL.on) places.set(args[0] as string, [args[1] as number, args[2] as number]);
        }
    }
    return { texts, strokes, places };
}
const install: ClockInstallFacts = { book: false, wiring: [[first], [second]], drills: [], lines: {},
    letters: { [`inserter:${first}`]: { letter: 'A', colour: 0, round: false }, [`inserter:${second}`]: { letter: 'C', colour: 2, round: false } } };
const clock = { ...viewOf(AUTOMATION_240, 'time_study_windows'), simulationDurationTicks: 120, roundedWindowCycleTicks: undefined, cycleTicks: 120, inserterClocks: undefined, fuelView: null,
    stateTransitionHistory: { total_duration_ticks: 120, entities: [], reasons: [] }, install,
    clockWindows: { [`inserter:${first}`]: [{ start: 0, end: 9 }], [`inserter:${second}`]: [{ start: 50, end: 59 }] } } as ClockAlternativeView;
const showTiming = () => show(<TimingResults active alternatives={[clock]} selected_index={0} onSelect={() => {}} recommended_index={0} config={config} running={false}
    details={null} search={null} pending={[]} build_picture={picture} />);
const HOVERED = '#ffa600';

it('has the letter of each combinator, and fills the number of what is on at the playhead', () => {
    showTiming();
    expect(document.querySelector('[data-build-dock] [data-route-surface]')).not.toBeNull();
    const { texts } = painted();
    expect(texts).toContainEqual(['A', COMBINATOR_COLOURS[0]]);
    expect(texts).toContainEqual(['C', COMBINATOR_COLOURS[2]]);
    expect(texts).toContainEqual([String(first), BADGE_FILL.on]);
    expect(texts).not.toContainEqual([String(second), BADGE_FILL.on]);
    fireEvent.change(screen.getByLabelText('Tick'), { target: { value: '55' } });
    const later = painted().texts;
    expect(later).toContainEqual([String(second), BADGE_FILL.on]);
    expect(later).not.toContainEqual([String(first), BADGE_FILL.on]);
});

it('outlines the inserter of the row that the pointer is on', () => {
    showTiming();
    expect(painted().strokes.has(HOVERED)).toBe(false);
    const row = document.querySelector(`[data-row="inserter:${first}"] > *`)!;
    fireEvent.mouseEnter(row);
    expect(painted().strokes.has(HOVERED)).toBe(true);
    fireEvent.mouseLeave(row);
    expect(painted().strokes.has(HOVERED)).toBe(false);
});

it('keeps the row of the inserter under the pointer lit, also while the tick changes', () => {
    showTiming();
    const surface = document.querySelector('[data-build-dock] [data-route-surface]')!;
    const row = () => document.querySelector(`[data-row="inserter:${first}"] > *`)!.className;
    const plain = row();
    const [x, y] = painted().places.get(String(first))!;
    act(() => { fireEvent.pointerMove(surface, { clientX: x, clientY: y, pointerId: 1 }); });
    expect(row()).not.toBe(plain);
    fireEvent.change(screen.getByLabelText('Tick'), { target: { value: '55' } });
    expect(row()).not.toBe(plain);
    act(() => { fireEvent.pointerLeave(surface, { pointerId: 1 }); });
    expect(row()).toBe(plain);
});

it('pins what a combinator of the legend switches on, one entity at a time', async () => {
    showTiming();
    const picture_frame = document.querySelector('[data-build-dock] [data-route-diagram]')!;
    // and it tells of no key that would add another
    const guide = document.querySelector('[data-build-dock] [data-route-guide]')!.textContent;
    expect(guide).toContain('Enter or Space selects the one in focus');
    expect(guide).not.toMatch(/Shift|Ctrl/);
    expect(screen.queryByText(/^Selected: /)).toBeNull();
    await act(async () => { fireEvent.click(document.querySelector('[data-layout-legend] button')!); });
    expect(screen.getByText(/^Selected: /).textContent).toContain(`Inserter ${first}`);
    expect(screen.getByText(/^Selected: /).textContent).toContain('Combinator A');
    // Ctrl+A would select more than the one that the dock can name
    await act(async () => { fireEvent.keyDown(picture_frame, { key: 'a', ctrlKey: true }); });
    expect(screen.getByText(/^Selected: /).textContent).toContain(`Inserter ${first}`);
    await act(async () => { fireEvent.keyDown(picture_frame, { key: 'Escape' }); });
    expect(screen.queryByText(/^Selected: /)).toBeNull();
});

it('shows a step of the installation on it, outlined in the colour of its combinator', () => {
    const { container } = show(<WiringList install={install} movesOf={() => ({ items: [], route: '' })} pictures={{ layout: layoutOf(read.build, tileSizeOf), regions: null, build_picture: picture }} />);
    expect(container.querySelectorAll('[data-row-picture] canvas').length).toBeGreaterThan(0);
    const { strokes } = painted();
    for (const colour of [0, 2]) expect(strokes.has(COMBINATOR_COLOURS[colour])).toBe(true);
});
