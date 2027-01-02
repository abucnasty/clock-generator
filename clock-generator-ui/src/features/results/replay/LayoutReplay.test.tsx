// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import { installRunBackend, type RecordTimelineRequest } from 'clock-generator/browser';
import chemicalScaffold from 'clock-generator/resources/config-samples/science/chemical/chemical-240-shared-foundry.scaffold?raw';
import automationBlueprint from 'clock-generator/resources/config-samples/science/automation/automation-240-build.blueprint?raw';
import automationAnswers from 'clock-generator/resources/config-samples/science/automation/automation-240-build.answers?raw';
import productionBlueprint from 'clock-generator/resources/config-samples/science/production/production-120-two-belts-build.blueprint?raw';
import productionAnswers from 'clock-generator/resources/config-samples/science/production/production-120-two-belts-build.answers?raw';
import agriculturalBlueprint from 'clock-generator/resources/config-samples/science/agricultural/agricultural-250-build.blueprint?raw';
import agriculturalAnswers from 'clock-generator/resources/config-samples/science/agricultural/agricultural-250-build.answers?raw';
import rocketFuelBlueprint from 'clock-generator/resources/config-samples/gleba/rocket-fuel/rocket-fuel-60-build.blueprint?raw';
import rocketFuelAnswers from 'clock-generator/resources/config-samples/gleba/rocket-fuel/rocket-fuel-60-build.answers?raw';
import ldsChestScaffold from 'clock-generator/resources/config-samples/intermediates/lds/lds-240.scaffold?raw';
import allResearch from 'clock-generator/test-data/import/parts/all-research.json';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBrowserSimulatorForTests } from '@/test/browserSimulator';
import { AUTOMATION_240, viewOf } from '@/test/checkedLanesFixtures';
import { pageWidth, show } from '@/test/fixtures';
import { cableLayout } from '@/test/layoutBuild';
import { recordingContext } from '@/test/routeScenes';
import { LAYOUT_TILE_PX } from '@/utils/layoutBounds';
import { buildPictureOf, keptPictureOf, type BuildPicture } from '@/utils/layoutBuildPicture';
import { routeLocatorOf } from '@/utils/layoutRouteCanvas';
import { nextSubjectOf, panIntoView, routeFitOf } from '@/utils/layoutRouteCamera';
import { queryRouteScene } from '@/utils/layoutRouteScene';
import * as client from '@/worker/timelineClient';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { buildExampleLayout, type ExampleAnswers } from '../../../../scripts/example-layout';
import { TimingResults } from '../timing/TimingResults';
import { MessageHost, MessageProvider, MessageSlot } from '@/components/Messages';
import { useNotify } from '@/hooks/useMessages';
import { ANNOUNCER_ATTRIBUTE } from '@/utils/announcer';
import { timelineStateLabel } from '../timing/timelinePresentation';
import { dockPanelScrollTop } from './replayPanelSync';
import { createLayoutReplayIndex, entityStateAt } from './replayState';

installBrowserSimulatorForTests(installRunBackend);

const { build: cableBuild, factorio_data, text: cable_text, inputs: cable_inputs } = cableLayout(engine);
engine.FactorioDataService.initialize(factorio_data);

const cable_build = cableBuild();
const cable_read = engine.readLayoutBuild(cable_build, factorio_data);
if (cable_read.kind !== 'read' || cable_read.status !== 'ready') throw new Error(cable_read.kind);
const cable_config = cable_read.config;
const cable_picture = buildPictureOf(keptPictureOf({ build: cable_build, read: cable_read }))!;

function once<T>(make: () => T): () => T {
    let cached: T | undefined;
    return () => (cached ??= make());
}

const chemicalSample = once(() => {
    const { profile, template, bonuses } = allResearch as engine.ImportInputs['research'];
    const inputs: engine.ImportInputs = { research: { profile, template, bonuses }, answers: {}, setpoint: { copies: 1 } };
    const text = chemicalScaffold.trim();
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind === 'problem') throw new Error(pasted.problem);
    const saved = engine.layoutBuildOfPaste(
        text, { ...inputs, setpoint: { copies: 1, item: pasted.suggested_target!.target.item } }, pasted, factorio_data, { items_per_second: 40 },
    );
    if ('kind' in saved) throw new Error(saved.problem);
    const read = engine.readLayoutBuild(saved, factorio_data);
    if (read.kind !== 'read' || read.status !== 'ready') throw new Error(read.kind);
    return { build: saved, read, config: read.config, picture: buildPictureOf(keptPictureOf({ build: saved, read }))! };
});

const productionSample = once(() => {
    const built = buildExampleLayout('production-science', productionBlueprint, JSON.parse(productionAnswers) as ExampleAnswers, factorio_data);
    return { ...built, config: built.read.config, picture: buildPictureOf(keptPictureOf({ build: built.build, read: built.read }))! };
});

const agriculturalSample = once(() => {
    const built = buildExampleLayout('agriculture-science', agriculturalBlueprint, JSON.parse(agriculturalAnswers) as ExampleAnswers, factorio_data);
    return { ...built, config: built.read.config, picture: buildPictureOf(keptPictureOf({ build: built.build, read: built.read }))! };
});

const ldsSample = once(() => {
    const { profile, template, bonuses } = allResearch as engine.ImportInputs['research'];
    const chest_inputs: engine.ImportInputs = { research: { profile, template, bonuses }, answers: {}, setpoint: { copies: 1 } };
    const chest_bp = ldsChestScaffold.trim();
    const chest_pasted = engine.importBlueprint(chest_bp, chest_inputs, factorio_data);
    if (chest_pasted.kind === 'problem') throw new Error(chest_pasted.problem);
    const chest_build = engine.layoutBuildOfPaste(
        chest_bp, { ...chest_inputs, setpoint: { copies: 1, item: chest_pasted.suggested_target!.target.item } }, chest_pasted, factorio_data, { items_per_second: 40 },
    );
    if ('kind' in chest_build) throw new Error(chest_build.problem);
    const chest_read = engine.readLayoutBuild(chest_build, factorio_data);
    if (chest_read.kind !== 'read' || chest_read.status !== 'ready') throw new Error(chest_read.kind);
    return { build: chest_build, read: chest_read, config: chest_read.config, picture: buildPictureOf(keptPictureOf({ build: chest_build, read: chest_read }))! };
});

const clockOf = (fields: Partial<ClockAlternativeView> = {}, base = viewOf(AUTOMATION_240, 'time_study_windows')): ClockAlternativeView => ({
    ...base,
    simulationDurationTicks: 120,
    roundedWindowCycleTicks: undefined,
    cycleTicks: 120,
    inserterClocks: undefined,
    fuelView: null,
    stateTransitionHistory: { total_duration_ticks: 120, entities: [], reasons: [] },
    install: { book: false, wiring: [], drills: [], lines: {} },
    clockWindows: {},
    ...fields,
});

const contexts = new Map<HTMLCanvasElement, ReturnType<typeof recordingContext>>();
let raf_queue: FrameRequestCallback[] = [];
let raf_now = 0;
let resize_callbacks: Array<(entries: unknown[]) => void> = [];
let stage_initial_size = { width: 900, height: 600 };

function emitResize(width: number, height: number) {
    for (const cb of [...resize_callbacks]) cb([{ contentRect: { width, height } }]);
}

function flushFrames(step_ms: number, count = 1) {
    for (let i = 0; i < count; i++) {
        raf_now += step_ms;
        const batch = raf_queue.splice(0);
        for (const cb of batch) cb(raf_now);
    }
}

function stubReducedMotion(matches: boolean) {
    vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query === '(prefers-reduced-motion: reduce)' ? matches : false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
    }));
}

function installRealRecordingSpy(transform?: (request: RecordTimelineRequest) => RecordTimelineRequest) {
    return vi.spyOn(client, 'requestTimelineRecording').mockImplementation(async (request) => {
        const effective = transform ? transform(request) : request;
        return engine.recordSimulationTimeline(effective);
    });
}

beforeEach(() => {
    pageWidth(1440);
    raf_queue = [];
    raf_now = 1000;
    resize_callbacks = [];
    stage_initial_size = { width: 900, height: 600 };
    vi.spyOn(performance, 'now').mockImplementation(() => raf_now);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
        const context = contexts.get(this) ?? recordingContext();
        contexts.set(this, context);
        return context as never;
    });
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { raf_queue.push(cb); return raf_queue.length; });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    vi.stubGlobal('ResizeObserver', class {
        private cb: (entries: unknown[]) => void;
        constructor(callback: (entries: unknown[]) => void) {
            this.cb = callback;
            resize_callbacks.push(callback);
            callback([{ contentRect: stage_initial_size }]);
        }
        observe() {}
        disconnect() { resize_callbacks = resize_callbacks.filter(fn => fn !== this.cb); }
    });
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    contexts.clear();
    client.clearTimelineRecordingCache();
    pageWidth(1024);
});

async function openLayoutReplay(props: Partial<Parameters<typeof TimingResults>[0]> = {}) {
    const view = show(<TimingResults active alternatives={[clockOf()]} selected_index={0} onSelect={() => {}} recommended_index={0}
        config={cable_config} build_picture={cable_picture} running={false} details={null} search={null} pending={[]} {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Layout replay' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Play' })).not.toHaveProperty('disabled', true));
    act(() => flushFrames(16));
    return view;
}

describe('LayoutReplay in TimingResults', () => {
    it('shows the Layout replay tab only when build_picture is present and falls back cleanly when cleared', async () => {
        installRealRecordingSpy();
        const no_picture = show(<TimingResults active alternatives={[clockOf()]} selected_index={0} onSelect={() => {}} recommended_index={0}
            config={cable_config} build_picture={null} running={false} details={null} search={null} pending={[]} />);
        expect(screen.queryByRole('button', { name: 'Layout replay' })).toBeNull();
        no_picture.unmount();

        const { rerender } = await openLayoutReplay();
        expect(document.querySelector('[data-layout-replay]')).not.toBeNull();
        expect(document.querySelector('[data-build-dock]')).toBeNull();
        expect(document.querySelector('[data-replay-note]')?.textContent).toBe(
            'Belt items are not recorded. Arm turns come from recorded pickups and drops.',
        );

        rerender(<TimingResults active alternatives={[clockOf()]} selected_index={0} onSelect={() => {}} recommended_index={0}
            config={cable_config} build_picture={null} running={false} details={null} search={null} pending={[]} />);
        expect(document.querySelector('[data-layout-replay]')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Layout replay' })).toBeNull();
    });

    it('plays, steps, jumps transfers, draws moving arms without duplicating static arms, and matches entityStateAt', async () => {
        const real_recording = engine.recordSimulationTimeline({
            config: cable_config, mode: 'clock', window_cycle_ticks: 120, terminal_swing_count: 1, windows: {},
        });
        let deliver!: (rec: typeof real_recording) => void;
        vi.spyOn(client, 'requestTimelineRecording').mockImplementation(() => new Promise(resolve => { deliver = resolve; }));

        show(<TimingResults active alternatives={[clockOf()]} selected_index={0} onSelect={() => {}} recommended_index={0}
            config={cable_config} build_picture={cable_picture} running={false} details={null} search={null} pending={[]} />);
        fireEvent.click(screen.getByRole('button', { name: 'Layout replay' }));
        act(() => flushFrames(16));

        // Clear pre-recording draw calls, then deliver the real recording so base canvas repaints with hidden_arms.
        const all_canvases = [...document.querySelectorAll<HTMLCanvasElement>('[data-layout-replay] canvas')];
        expect(all_canvases.length).toBeGreaterThan(0);
        for (const c of all_canvases) contexts.get(c)?.calls.splice(0);
        await act(async () => { deliver(real_recording); });
        await waitFor(() => expect(screen.getByRole('button', { name: 'Play' })).not.toHaveProperty('disabled', true));
        act(() => flushFrames(16));

        const index = createLayoutReplayIndex(cable_picture, real_recording, cable_config);
        const unrecorded_inserters = cable_picture.scene.items.filter(
            item => item.kind === 'inserter' && !index.recorded_inserter_keys.has(item.key),
        ).length;
        const static_arm_strokes = contexts.get(all_canvases[0])!.calls.filter(([n, a]) => n === 'set:strokeStyle' && a[0] === '#e0c060').length;
        expect(static_arm_strokes).toBe(unrecorded_inserters);
        const pickup = real_recording.events.find(e => e.kind === 'pickup')!;
        const drop = real_recording.events.find(e => e.kind === 'drop' && e.entity_id === pickup.entity_id && e.tick > pickup.tick)!;
        const ins_key = cable_picture.keys.get(pickup.entity_id)![0];
        const mid_tick = Math.floor((pickup.tick + drop.tick) / 2);

        const tick_input = document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')!;
        for (const [target_tick, checkAngle] of [
            [pickup.tick, (a: number) => expect(a).toBe(0)],
            [mid_tick, (a: number) => { expect(a).toBeGreaterThanOrEqual(0); expect(a).toBeLessThanOrEqual(1); }],
            [drop.tick, (a: number) => expect(a).toBe(1)],
        ] as const) {
            fireEvent.change(tick_input, { target: { value: String(target_tick) } });
            fireEvent.blur(tick_input);
            act(() => flushFrames(16));
            expect(document.querySelector('[data-replay-readout]')?.textContent).toContain(`${target_tick} / ${real_recording.end_tick}`);
            const state = entityStateAt(index, ins_key, target_tick);
            expect(state.kind).toBe('recorded');
            if (state.kind === 'recorded') checkAngle(state.arm_angle!);
        }

        // Step forward/back & transfer jump buttons
        fireEvent.click(screen.getByRole('button', { name: 'Step forward one tick' }));
        expect(tick_input.value).toBe(String((drop.tick + 1) % (real_recording.end_tick + 1)));
        fireEvent.click(screen.getByRole('button', { name: 'Step back one tick' }));
        expect(tick_input.value).toBe(String(drop.tick));
        fireEvent.click(screen.getByRole('button', { name: 'Previous transfer' }));
        expect(Number(tick_input.value)).toBeLessThan(drop.tick);

        // Slider keyboard nav
        const slider = screen.getByRole('slider', { name: 'Replay tick slider' });
        fireEvent.keyDown(slider, { key: 'Home' });
        expect(tick_input.value).toBe('0');
        fireEvent.keyDown(slider, { key: 'ArrowRight', shiftKey: true });
        expect(tick_input.value).toBe('15');
        fireEvent.keyDown(slider, { key: 'End' });
        expect(tick_input.value).toBe(String(real_recording.end_tick));

        // Play mounts moving canvas, replaces NumberField with read-only live tick, and slider ArrowRight steps from live tick (30 -> 31)
        fireEvent.keyDown(slider, { key: 'Home' });
        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
        expect(document.querySelector('[data-picture-moving]')).not.toBeNull();
        expect(document.querySelector('[data-layout-replay] [data-tick-input]')).toBeNull();
        expect(screen.queryByRole('spinbutton', { name: 'Tick' })).toBeNull();
        // First painted frame anchors clock at 0 with zero jump; second frame 500 ms later advances to 30
        act(() => { flushFrames(0, 1); flushFrames(500, 1); });
        expect(document.querySelector('[data-replay-readout]')?.textContent).toContain(`30 / ${real_recording.end_tick}`);
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe('30');
        expect(slider.getAttribute('aria-valuenow')).toBe('30');
        fireEvent.keyDown(slider, { key: 'ArrowRight' });
        expect(document.querySelector('[data-picture-moving]')).toBeNull();
        expect(document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')?.value).toBe('31');

        // Pointer scrub matches thumb track coordinates 1-to-1 (clicking at 60 / end_tick lands on 60, not 61)
        vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, real_recording.end_tick, 18));
        fireEvent.pointerDown(slider, { button: 0, pointerId: 1, clientX: 60 });
        fireEvent.pointerUp(slider, { button: 0, pointerId: 1, clientX: 60 });
        expect(document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')?.value).toBe('60');

        // Speed SelectField changes playback rate (2x advances 60 ticks in 500 ms)
        fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Replay speed' }));
        fireEvent.click(screen.getByRole('option', { name: '2×' }));
        fireEvent.keyDown(slider, { key: 'Home' });
        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
        act(() => { flushFrames(0, 1); flushFrames(500, 1); });
        fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
        expect(document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')?.value).toBe('60');
    });

    it('keeps every bar control, ARIA value, disabled state, speed change and focus consistent during smooth play', async () => {
        const real_recording = engine.recordSimulationTimeline({
            config: cable_config, mode: 'clock', window_cycle_ticks: 120, terminal_swing_count: 1, windows: {},
        });
        const index = createLayoutReplayIndex(cable_picture, real_recording, cable_config);
        const end_tick = real_recording.end_tick;
        const first_transfer = index.flow.transferTicks[0];
        const last_transfer = index.flow.transferTicks.at(-1)!;
        expect(first_transfer).toBeGreaterThan(0);
        expect(last_transfer).toBeLessThan(end_tick);

        installRealRecordingSpy();
        await openLayoutReplay();

        const slider = screen.getByRole('slider', { name: 'Replay tick slider' });
        const prev_btn = screen.getByRole('button', { name: 'Previous transfer' }) as HTMLButtonElement;
        const next_btn = screen.getByRole('button', { name: 'Next transfer' }) as HTMLButtonElement;
        const step_back = screen.getByRole('button', { name: 'Step back one tick' }) as HTMLButtonElement;
        const step_fwd = screen.getByRole('button', { name: 'Step forward one tick' }) as HTMLButtonElement;
        const play_btn = document.querySelector<HTMLButtonElement>('[data-replay-play]')!;

        // Starting from Tick field (Enter moves focus to Play/Pause, then Play keeps focus on Play/Pause)
        const tick_input_start = document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')!;
        act(() => { tick_input_start.focus(); });
        fireEvent.keyDown(tick_input_start, { key: 'Enter' });
        expect(document.activeElement).toBe(play_btn);
        fireEvent.click(play_btn);
        expect(document.activeElement).toBe(play_btn);
        expect(screen.queryByRole('spinbutton')).toBeNull();

        // At start (tick 0, before first_transfer): prev disabled, next & step buttons enabled
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe('0');
        expect(slider.getAttribute('aria-valuenow')).toBe('0');
        expect(prev_btn.disabled).toBe(true);
        expect(next_btn.disabled).toBe(false);
        expect(step_back.disabled).toBe(false);
        expect(step_fwd.disabled).toBe(false);

        // After anchor + 500 ms at 1x -> tick 30 (middle): all controls & ARIA match 30, both transfer buttons enabled
        act(() => { flushFrames(0, 1); flushFrames(500, 1); });
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe('30');
        expect(document.querySelector('[data-replay-readout]')?.textContent).toContain(`30 / ${end_tick}`);
        expect(slider.getAttribute('aria-valuenow')).toBe('30');
        expect(prev_btn.disabled).toBe(false);
        expect(next_btn.disabled).toBe(false);
        expect(step_back.disabled).toBe(false);
        expect(step_fwd.disabled).toBe(false);

        // Changing speed mid-play (1x -> 2x at tick 30): HUD stays at 30 immediately, next frame anchors with zero jump, then 250 ms -> 60
        fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Replay speed' }));
        fireEvent.click(screen.getByRole('option', { name: '2×' }));
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe('30');
        expect(slider.getAttribute('aria-valuenow')).toBe('30');
        act(() => { flushFrames(16, 1); });
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe('30');
        act(() => { flushFrames(250, 1); });
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe('60');
        expect(slider.getAttribute('aria-valuenow')).toBe('60');

        // Advance past last_transfer to end_tick - 1 (59 ticks at 2x = 492 ms): next disabled, prev & step buttons enabled
        const ms_to_last = Math.ceil(((end_tick - 1 - 60) / (60 * 2)) * 1000);
        act(() => flushFrames(ms_to_last, 1));
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe(String(end_tick - 1));
        expect(slider.getAttribute('aria-valuenow')).toBe(String(end_tick - 1));
        expect(prev_btn.disabled).toBe(false);
        expect(next_btn.disabled).toBe(true);
        expect(step_back.disabled).toBe(false);
        expect(step_fwd.disabled).toBe(false);

        // Reaching 500 ms total from tick 60 at 2x (+60 ticks = 120 ticks total) repeats at 0, not 120
        act(() => flushFrames(500 - ms_to_last, 1));
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe('0');
        expect(slider.getAttribute('aria-valuenow')).toBe('0');
        expect(prev_btn.disabled).toBe(true);
        expect(next_btn.disabled).toBe(false);

        // Reset to 1x and verify each step/transfer button acts on the live tick 30 after 500 ms from tick 0
        fireEvent.click(play_btn);
        fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Replay speed' }));
        fireEvent.click(screen.getByRole('option', { name: '1×' }));
        const playTo30 = () => {
            fireEvent.keyDown(slider, { key: 'Home' });
            fireEvent.click(play_btn);
            act(() => { flushFrames(0, 1); flushFrames(500, 1); });
            expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe('30');
        };

        playTo30();
        fireEvent.click(step_fwd);
        expect(document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')?.value).toBe('31');

        playTo30();
        fireEvent.click(step_back);
        expect(document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')?.value).toBe('29');

        playTo30();
        const expected_prev = index.flow.transferTicks.filter(t => t < 30).at(-1)!;
        fireEvent.click(prev_btn);
        expect(document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')?.value).toBe(String(expected_prev));

        playTo30();
        const expected_next = index.flow.transferTicks.find(t => t > 30)!;
        fireEvent.click(next_btn);
        expect(document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')?.value).toBe(String(expected_next));

        // Play started from another control (slider via Space) keeps focus on that control
        act(() => { slider.focus(); });
        fireEvent.keyDown(slider, { key: ' ' });
        expect(document.querySelector('[data-picture-moving]')).not.toBeNull();
        expect(document.activeElement).toBe(slider);
        fireEvent.keyDown(slider, { key: ' ' });
        expect(document.querySelector('[data-picture-moving]')).toBeNull();
        expect(document.activeElement).toBe(slider);
    });

    it('scopes keyboard shortcuts to focused replay and keeps Space on buttons as that button key', async () => {
        installRealRecordingSpy();
        const outside = document.createElement('button');
        outside.textContent = 'Outside';
        document.body.append(outside);
        try {
            await openLayoutReplay();
            const replay = document.querySelector<HTMLElement>('[data-layout-replay]')!;
            const tick_input = document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')!;

            // Keys outside the replay do nothing
            outside.focus();
            fireEvent.keyDown(outside, { key: ' ' });
            fireEvent.keyDown(outside, { key: 'ArrowRight' });
            fireEvent.keyDown(outside, { key: ']' });
            expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
            expect(tick_input.value).toBe('0');

            // Keys on focused replay work
            replay.focus();
            fireEvent.keyDown(replay, { key: 'ArrowRight' });
            expect(tick_input.value).toBe('1');
            fireEvent.keyDown(replay, { key: 'ArrowRight', shiftKey: true });
            expect(tick_input.value).toBe('16');
            fireEvent.keyDown(replay, { key: 'ArrowLeft' });
            expect(tick_input.value).toBe('15');
            fireEvent.keyDown(replay, { key: ' ' });
            expect(screen.getByRole('button', { name: 'Pause' })).toBeDefined();
            fireEvent.keyDown(replay, { key: ' ' });
            expect(screen.getByRole('button', { name: 'Play' })).toBeDefined();

            // Space on a focused button inside replay does NOT toggle replay playback directly
            const step_btn = screen.getByRole('button', { name: 'Step forward one tick' });
            act(() => { step_btn.focus(); });
            fireEvent.keyDown(step_btn, { key: ' ' });
            expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
        } finally {
            outside.remove();
        }
    });

    it('respects prefers-reduced-motion with a notice, no moving canvas, and distinct discrete speeds', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        stubReducedMotion(true);
        installRealRecordingSpy();
        await openLayoutReplay();

        expect(document.querySelector('[data-replay-notices]')?.textContent).toContain('Reduced motion');
        const tick_input = document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')!;
        // 1x: 1 tick per 250 ms -> 2 ticks in 500 ms
        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
        expect(document.querySelector('[data-picture-moving]')).toBeNull();
        act(() => { vi.advanceTimersByTime(500); });
        expect(tick_input.value).toBe('2');
        // 0.5x: 1 tick per 500 ms -> 1 additional tick in 500 ms (distinct from 1x)
        fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Replay speed' }));
        fireEvent.click(screen.getByRole('option', { name: '0.5×' }));
        act(() => { vi.advanceTimersByTime(500); });
        expect(tick_input.value).toBe('3');
        fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    });

    it('pauses active playback when the page becomes hidden and stops/resets on a second build', async () => {
        installRealRecordingSpy();
        const { rerender } = await openLayoutReplay();

        // Hide document -> pauses
        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
        act(() => flushFrames(200, 1));
        expect(screen.getByRole('button', { name: 'Pause' })).toBeDefined();
        Object.defineProperty(document, 'hidden', { value: true, configurable: true });
        act(() => { document.dispatchEvent(new Event('visibilitychange')); });
        expect(screen.getByRole('button', { name: 'Play' })).toBeDefined();
        Object.defineProperty(document, 'hidden', { value: false, configurable: true });

        // Replace with a second real build while playing -> stops playback and resets tick to 0
        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
        act(() => flushFrames(250, 1));
        const chem = chemicalSample();
        rerender(<TimingResults active alternatives={[clockOf({ id: 'chem-1' })]} selected_index={0} onSelect={() => {}} recommended_index={0}
            config={chem.config} build_picture={chem.picture} running={false} details={null} search={null} pending={[]} />);
        await waitFor(() => expect(screen.getByRole('button', { name: 'Play' })).not.toHaveProperty('disabled', true));
        expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
        expect(document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')?.value).toBe('0');
    });

    it('shows notices for comparing two clocks, two copies, truncated long period, and unrecordable period', async () => {
        installRealRecordingSpy();
        // Two-copy build read through the real layout reader produces a real recording with copies === 2
        const two_copy_inputs: engine.ImportInputs = {
            ...cable_inputs,
            setpoint: { ...cable_inputs.setpoint, copies: 2 },
            answers: { 'lane-sharing:4': 'per_copy', 'lane-sharing:22': 'per_copy' },
        };
        const two_copy_pasted = engine.importBlueprint(cable_text, two_copy_inputs, factorio_data);
        if (two_copy_pasted.kind === 'problem') throw new Error(two_copy_pasted.problem);
        const two_copy_build = engine.layoutBuildOfPaste(cable_text, two_copy_inputs, two_copy_pasted, factorio_data, { items_per_second: 8 });
        if ('kind' in two_copy_build) throw new Error(two_copy_build.problem);
        const two_copy_read = engine.readLayoutBuild(two_copy_build, factorio_data);
        if (two_copy_read.kind !== 'read' || two_copy_read.status !== 'ready') throw new Error(two_copy_read.kind);
        const two_copy_picture = buildPictureOf(keptPictureOf({ build: two_copy_build, read: two_copy_read }))!;
        const clock_a = clockOf({ id: 'clock-a', copies: 2 });
        const clock_b = clockOf({ id: 'clock-b', copies: 2, simulationDurationTicks: 180, cycleTicks: 180 }, viewOf(AUTOMATION_240, 'time_study_windows'));
        const { rerender } = await openLayoutReplay({
            alternatives: [clock_a, clock_b], config: two_copy_read.config, build_picture: two_copy_picture,
        });

        // Two copies notice from real recording.copies === 2
        expect(document.querySelector('[data-replay-notices]')?.textContent).toContain('One modelled copy');

        // Comparing two clocks shows which clock is replayed
        fireEvent.click(document.querySelector('[data-compare-button]')!);
        fireEvent.click(screen.getByRole('menuitem'));
        expect(document.querySelector('[data-replay-notices]')?.textContent).toMatch(/Showing #1:/);

        // Long period that exceeds the simulator's recording cap produces a real truncated recording
        const long_clock = clockOf({ id: 'long', simulationDurationTicks: 25_000, cycleTicks: 25_000 });
        rerender(<TimingResults active alternatives={[long_clock]} selected_index={0} onSelect={() => {}} recommended_index={0}
            config={cable_config} build_picture={cable_picture} running={false} details={null} search={null} pending={[]} />);
        await waitFor(() => expect(document.querySelector('[data-replay-notices]')?.textContent).toMatch(/Recording truncated at tick/));

        // Period beyond the simulation budget produces a real error notice and disables Play
        const huge_clock = clockOf({ id: 'huge', simulationDurationTicks: 2_000_000, cycleTicks: 2_000_000 });
        rerender(<TimingResults active alternatives={[huge_clock]} selected_index={0} onSelect={() => {}} recommended_index={0}
            config={cable_config} build_picture={cable_picture} running={false} details={null} search={null} pending={[]} />);
        await waitFor(() => expect(document.querySelector('[data-replay-notices]')?.textContent).toContain('cannot be recorded safely'));
        expect(screen.getByRole('button', { name: 'Play' })).toHaveProperty('disabled', true);
    });

    it('handles a section build cleanly and classifies entities outside the active section as other-section', async () => {
        const auto = buildExampleLayout('automation-science', automationBlueprint, JSON.parse(automationAnswers) as ExampleAnswers, factorio_data);
        const first_unit_entity = auto.build.entities.find(e => e.kind === 'machine')!.entity_number;
        const sectioned_build: engine.LayoutBuild = {
            ...auto.build,
            setpoint: { ...auto.build.setpoint, items_per_second: 20 },
            section: { entities: [first_unit_entity] },
        };
        const sectioned_read = engine.readLayoutBuild(sectioned_build, factorio_data);
        if (sectioned_read.kind !== 'read' || sectioned_read.status !== 'ready') throw new Error(sectioned_read.kind);
        const sectioned_picture = buildPictureOf(keptPictureOf({ build: sectioned_build, read: sectioned_read }))!;
        const recording = engine.recordSimulationTimeline({
            config: sectioned_read.config, mode: 'plan', window_cycle_ticks: 120, terminal_swing_count: 1, windows: {},
        });
        const index = createLayoutReplayIndex(sectioned_picture, recording, sectioned_read.config);
        const reasons = sectioned_picture.scene.items.map(item => entityStateAt(index, item.key, 0));
        expect(reasons.some(state => state.kind === 'recorded')).toBe(true);
        expect(reasons.some(state => state.kind === 'unrecorded' && state.reason === 'other-section')).toBe(true);

        installRealRecordingSpy();
        await openLayoutReplay({ config: sectioned_read.config, build_picture: sectioned_picture });
        expect(document.querySelector('[data-layout-replay]')).not.toBeNull();
    });

    it('renders every held inventory item including outputs on multi-ingredient machines at detail zoom', async () => {
        const chem = chemicalSample();
        const recording = engine.recordSimulationTimeline({
            config: chem.config, mode: 'plan', window_cycle_ticks: 240, terminal_swing_count: 1, windows: {},
        });
        const index = createLayoutReplayIndex(chem.picture, recording, chem.config);
        // Find a real tick and machine with 4+ held items (3 ingredients + output) on the chemical build
        let target_key = '', target_tick = 0, expected_counts: string[] = [];
        outer: for (let t = 0; t <= recording.end_tick; t += 5) {
            for (const item of chem.picture.scene.items) {
                if (item.kind !== 'box' || !index.recorded_keys.has(item.key)) continue;
                const state = entityStateAt(index, item.key, t);
                if (state.kind !== 'recorded' || state.entity_type !== 'machine') continue;
                const held = state.inventory.filter(s => s.item !== undefined && typeof s.value === 'number' && s.value > 0);
                if (held.length >= 4 && held.some(s => s.kind === 'output')) {
                    target_key = item.key;
                    target_tick = t;
                    expected_counts = held.map(s => String(Math.round(s.value as number)));
                    break outer;
                }
            }
        }
        expect(expected_counts.length).toBeGreaterThanOrEqual(4);
        const target_box = chem.picture.scene.items.find(item => item.key === target_key && item.kind === 'box')!;
        if (target_box.kind !== 'box') throw new Error('expected box');

        // Paint the replay layer directly at detail zoom centered on that machine and verify all 4+ counts are drawn
        const { layoutReplayLayer } = await import('./replayLayer');
        const ctx = recordingContext();
        const scale = 36;
        const layer = layoutReplayLayer(index, () => target_tick, { moving: false, reduced_motion: false });
        layer.paint({
            ctx: ctx as unknown as CanvasRenderingContext2D,
            scene: chem.picture.scene,
            camera: { zoom: scale / 24, x: 200 - target_box.box.x * scale, y: 200 - target_box.box.y * scale },
            width: 400,
            height: 400,
            scale,
            now: 0,
            at: ({ x, y }) => ({ x: (x - target_box.box.x) * scale + 200, y: (y - target_box.box.y) * scale + 200 }),
            boxOf: (rect) => ({
                x: (rect.min_x - target_box.box.x) * scale + 200,
                y: (rect.min_y - target_box.box.y) * scale + 200,
                width: (rect.max_x - rect.min_x) * scale,
                height: (rect.max_y - rect.min_y) * scale,
            }),
            inView: () => [target_box],
            drawItems: () => {},
            icon: () => null,
        });
        const drawn_texts = ctx.calls.filter(([name]) => name === 'fillText').map(([, args]) => String(args[0]));
        for (const count of expected_counts) expect(drawn_texts, `expected count ${count} in ${drawn_texts.join(',')}`).toContain(count);
    });

    it('preserves non-replay playback across view switches and clock changes, and stops only on Plan/Clock', async () => {
        installRealRecordingSpy();
        const clock_a = clockOf({ id: 'clock-a', simulationDurationTicks: 120, cycleTicks: 120 });
        const clock_b = clockOf({ id: 'clock-b', simulationDurationTicks: 180, cycleTicks: 180 });
        let selected = 0;
        const view = show(<TimingResults active alternatives={[clock_a, clock_b]} selected_index={selected}
            onSelect={i => { selected = i; }} recommended_index={0}
            config={cable_config} build_picture={cable_picture} running={false} details={null} search={null} pending={[]} />);

        // Start playing on Windows
        fireEvent.click(document.querySelector('[data-play]')!);
        act(() => flushFrames(500, 1));
        expect(document.querySelector('[data-play]')?.textContent).toBe('Pause');
        expect(document.querySelector('[data-on-now]')?.textContent).toContain('On at tick 30');

        // Switch between non-replay views (Windows -> Item transfers -> Activity) -> stays playing and keeps tick
        fireEvent.click(screen.getByRole('button', { name: 'Item transfers' }));
        expect(document.querySelector('[data-play]')?.textContent).toBe('Pause');
        expect(document.querySelector('[data-on-now]')?.textContent).toContain('On at tick 30');

        fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
        expect(document.querySelector('[data-play]')?.textContent).toBe('Pause');
        expect(document.querySelector('[data-on-now]')?.textContent).toContain('On at tick 30');

        // Switch to another clock while playing -> stays playing and keeps tick
        view.rerender(<TimingResults active alternatives={[clock_a, clock_b]} selected_index={1}
            onSelect={i => { selected = i; }} recommended_index={0}
            config={cable_config} build_picture={cable_picture} running={false} details={null} search={null} pending={[]} />);
        expect(document.querySelector('[data-play]')?.textContent).toBe('Pause');
        expect(document.querySelector('[data-on-now]')?.textContent).toContain('On at tick 30');

        // Toggle Clock -> Plan -> pauses playback while keeping tick (matching master)
        fireEvent.click(screen.getByRole('button', { name: 'Plan' }));
        expect(document.querySelector('[data-play]')?.textContent).toBe('Play');
        expect(document.querySelector('[data-on-now]')?.textContent).toContain('On at tick 30');
    });

    it('commits the live tick and pauses when leaving Layout replay by view switch or tab switch, and does not auto-start on return', async () => {
        installRealRecordingSpy();
        const { rerender } = await openLayoutReplay();

        // 1. Leave Layout replay by switching to Enable windows while playing at live tick 30
        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
        act(() => { flushFrames(0, 1); flushFrames(500, 1); });
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe('30');
        fireEvent.click(screen.getByRole('button', { name: 'Enable windows' }));
        expect(document.querySelector('[data-on-now]')?.textContent).toContain('On at tick 30');
        expect(document.querySelector('[data-play]')?.textContent).toBe('Play');

        // Returning to Layout replay stays paused at tick 30
        fireEvent.click(screen.getByRole('button', { name: 'Layout replay' }));
        expect(document.querySelector('[data-picture-moving]')).toBeNull();
        expect(screen.getByRole('button', { name: 'Play' })).toBeDefined();
        expect(document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')?.value).toBe('30');

        // 2. Leave Results tab (active: true -> false -> true) while playing from tick 30 -> 60
        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
        act(() => { flushFrames(0, 1); flushFrames(500, 1); });
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe('60');
        rerender(<TimingResults active={false} alternatives={[clockOf()]} selected_index={0} onSelect={() => {}} recommended_index={0}
            config={cable_config} build_picture={cable_picture} running={false} details={null} search={null} pending={[]} />);
        rerender(<TimingResults active alternatives={[clockOf()]} selected_index={0} onSelect={() => {}} recommended_index={0}
            config={cable_config} build_picture={cable_picture} running={false} details={null} search={null} pending={[]} />);
        expect(document.querySelector('[data-picture-moving]')).toBeNull();
        expect(screen.getByRole('button', { name: 'Play' })).toBeDefined();
        expect(document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')?.value).toBe('60');
    });

    it.each([
        { label: '8x mid-period (tick 48)', speed: '8×', speed_num: 8, paint_ms: 100, expected_shown: 48, gap_ms: 10 },
        { label: '8x near wrap (tick 119)', speed: '8×', speed_num: 8, paint_ms: 248, expected_shown: 119, gap_ms: 10 },
        { label: '1x mid-period (tick 48)', speed: '1×', speed_num: 1, paint_ms: 800, expected_shown: 48, gap_ms: 20 },
        { label: '1x near wrap (tick 119)', speed: '1×', speed_num: 1, paint_ms: 1984, expected_shown: 119, gap_ms: 20 },
    ])('every command between painted frames acts on the last-painted tick ($label)', async ({ speed, speed_num, paint_ms, expected_shown, gap_ms }) => {
        const real_recording = engine.recordSimulationTimeline({
            config: cable_config, mode: 'clock', window_cycle_ticks: 120, terminal_swing_count: 1, windows: {},
        });
        const index = createLayoutReplayIndex(cable_picture, real_recording, cable_config);
        const end_tick = real_recording.end_tick;
        const clock_a = clockOf({ id: 'clock-a' });
        const clock_b = clockOf({ id: 'clock-b', simulationDurationTicks: 180, cycleTicks: 180 });
        installRealRecordingSpy();

        const view = await openLayoutReplay({ alternatives: [clock_a, clock_b] });

        const playToShownWithGap = () => {
            // Ensure we are back on Layout replay, paused at 0, at requested speed
            if (!document.querySelector('[data-layout-replay]')) {
                fireEvent.click(screen.getByRole('button', { name: 'Layout replay' }));
            }
            const slider = screen.getByRole('slider', { name: 'Replay tick slider' });
            fireEvent.keyDown(slider, { key: 'Home' });
            const speed_select = screen.getByRole('combobox', { name: 'Replay speed' });
            if (speed_select.textContent?.trim() !== speed) {
                fireEvent.mouseDown(speed_select);
                fireEvent.click(screen.getByRole('option', { name: speed }));
            }
            fireEvent.click(screen.getByRole('button', { name: 'Play' }));
            // Frame 1 anchors at 0; Frame 2 paints `expected_shown`; then wall clock advances `gap_ms` with NO frame painted.
            act(() => { flushFrames(0, 1); flushFrames(paint_ms, 1); });
            raf_now += gap_ms;
            expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe(String(expected_shown));
            expect(slider.getAttribute('aria-valuenow')).toBe(String(expected_shown));
            return slider;
        };

        const shownInput = () => Number(document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')!.value);
        const prev_expected = index.flow.transferTicks.filter(t => t < expected_shown).at(-1)!;
        const next_expected = index.flow.transferTicks.find(t => t > expected_shown) ?? null;

        // 1. Pause
        playToShownWithGap();
        fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
        expect(shownInput()).toBe(expected_shown);

        // 2. Step back one tick
        playToShownWithGap();
        fireEvent.click(screen.getByRole('button', { name: 'Step back one tick' }));
        expect(shownInput()).toBe((expected_shown - 1 + end_tick + 1) % (end_tick + 1));

        // 3. Step forward one tick
        playToShownWithGap();
        fireEvent.click(screen.getByRole('button', { name: 'Step forward one tick' }));
        expect(shownInput()).toBe((expected_shown + 1) % (end_tick + 1));

        // 4. Slider ArrowLeft
        const slider_left = playToShownWithGap();
        fireEvent.keyDown(slider_left, { key: 'ArrowLeft' });
        expect(shownInput()).toBe(Math.max(0, expected_shown - 1));

        // 5. Slider ArrowRight
        const slider_right = playToShownWithGap();
        fireEvent.keyDown(slider_right, { key: 'ArrowRight' });
        expect(shownInput()).toBe(Math.min(end_tick, expected_shown + 1));

        // 6. Previous transfer
        playToShownWithGap();
        fireEvent.click(screen.getByRole('button', { name: 'Previous transfer' }));
        expect(shownInput()).toBe(prev_expected);

        // 7. Next transfer (when available before last transfer)
        if (next_expected !== null) {
            playToShownWithGap();
            fireEvent.click(screen.getByRole('button', { name: 'Next transfer' }));
            expect(shownInput()).toBe(next_expected);
        }

        // 8. Hiding the page commits the shown tick and resumes cleanly with zero jump on the first frame
        playToShownWithGap();
        Object.defineProperty(document, 'hidden', { value: true, configurable: true });
        act(() => { document.dispatchEvent(new Event('visibilitychange')); });
        expect(shownInput()).toBe(expected_shown);
        Object.defineProperty(document, 'hidden', { value: false, configurable: true });
        act(() => { document.dispatchEvent(new Event('visibilitychange')); });
        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
        act(() => flushFrames(50, 1)); // First frame after resume anchors at expected_shown with zero jump
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe(String(expected_shown));
        fireEvent.click(screen.getByRole('button', { name: 'Pause' }));

        // 9. Switching speed keeps the shown tick immediately and anchors time anew on the next frame without jumping
        const next_speed = speed_num === 8 ? '1×' : '2×';
        const next_speed_num = speed_num === 8 ? 1 : 2;
        playToShownWithGap();
        fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Replay speed' }));
        fireEvent.click(screen.getByRole('option', { name: next_speed }));
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe(String(expected_shown));
        act(() => flushFrames(20, 1)); // Anchor frame at new speed: zero jump
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe(String(expected_shown));
        act(() => flushFrames(Math.ceil((2 / (60 * next_speed_num)) * 1000), 1)); // +2 ticks at new speed
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe(String((expected_shown + 2) % end_tick));
        fireEvent.click(screen.getByRole('button', { name: 'Pause' }));

        // 10. Switching view to Enable windows commits the shown tick and stays paused on return
        playToShownWithGap();
        fireEvent.click(screen.getByRole('button', { name: 'Enable windows' }));
        expect(document.querySelector('[data-on-now]')?.textContent).toContain(`On at tick ${expected_shown}`);
        expect(document.querySelector('[data-play]')?.textContent).toBe('Play');
        fireEvent.click(screen.getByRole('button', { name: 'Layout replay' }));
        expect(shownInput()).toBe(expected_shown);

        // 11. Leaving and returning to Results tab (`active` false -> true) commits the shown tick and stays paused
        playToShownWithGap();
        view.rerender(<TimingResults active={false} alternatives={[clock_a, clock_b]} selected_index={0} onSelect={() => {}} recommended_index={0}
            config={cable_config} build_picture={cable_picture} running={false} details={null} search={null} pending={[]} />);
        view.rerender(<TimingResults active alternatives={[clock_a, clock_b]} selected_index={0} onSelect={() => {}} recommended_index={0}
            config={cable_config} build_picture={cable_picture} running={false} details={null} search={null} pending={[]} />);
        expect(shownInput()).toBe(expected_shown);

        // 12. Switching to another clock stops and resets to tick 0
        playToShownWithGap();
        view.rerender(<TimingResults active alternatives={[clock_a, clock_b]} selected_index={1} onSelect={() => {}} recommended_index={0}
            config={cable_config} build_picture={cable_picture} running={false} details={null} search={null} pending={[]} />);
        await waitFor(() => expect(screen.getByRole('button', { name: 'Play' })).not.toHaveProperty('disabled', true));
        expect(shownInput()).toBe(0);
    });

    const clickEntity = (picture: BuildPicture, key: string) => {
        const item = picture.scene.by_key.get(key)!;
        const fit = routeFitOf(picture.scene.bounds, { width: 900, height: 600 })!;
        const surface = document.querySelector<HTMLElement>('[data-layout-replay] [data-route-surface]')!;
        const cx = ((item.rect.min_x + item.rect.max_x) / 2) * fit.camera.zoom * LAYOUT_TILE_PX + fit.camera.x;
        const cy = ((item.rect.min_y + item.rect.max_y) / 2) * fit.camera.zoom * LAYOUT_TILE_PX + fit.camera.y;
        fireEvent.pointerDown(surface, { clientX: cx, clientY: cy, button: 0, pointerId: 1 });
        fireEvent.pointerUp(surface, { clientX: cx, clientY: cy, button: 0, pointerId: 1 });
    };

    it('opens the entity panel for machine, inserter, drill, chest and belt with exact entityStateAt values across real builds', async () => {
        const recSpy = installRealRecordingSpy();

        // 1. Production science build: real drill, chest, machine, inserter, and belt
        const prod = productionSample();
        const prod_picture = prod.picture;
        const view = await openLayoutReplay({ config: prod.config, build_picture: prod_picture });
        const prod_rec = await recSpy.mock.results.at(-1)!.value as engine.TimelineRecording;
        const prod_index = createLayoutReplayIndex(prod_picture, prod_rec, prod.config);

        const tickInput = () => document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')!;
        const seekTo = (t: number) => {
            fireEvent.change(tickInput(), { target: { value: String(t) } });
            fireEvent.keyDown(tickInput(), { key: 'Enter' });
        };

        // Drill
        const drill_key = prod_picture.keys.get('drill:1')![0];
        seekTo(12);
        clickEntity(prod_picture, drill_key);
        const drill_panel = document.querySelector('[data-replay-panel]')!;
        expect(drill_panel.getAttribute('data-replay-panel-entity')).toBe(drill_key);
        const drill_st = entityStateAt(prod_index, drill_key, 12);
        expect(drill_st.kind).toBe('recorded');
        if (drill_st.kind === 'recorded') {
            expect(drill_panel.textContent).toContain('Tick 12');
            expect(drill_panel.textContent).toContain(timelineStateLabel(drill_st.state!));
            expect(drill_panel.textContent).toContain('does not simulate a mining-progress bar');
        }

        // Inserter at a real pickup tick
        const ins_pickup = prod_rec.events.find(e => e.kind === 'pickup')!;
        const ins_key = prod_picture.keys.get(ins_pickup.entity_id)![0];
        seekTo(ins_pickup.tick);
        clickEntity(prod_picture, ins_key);
        const ins_panel = document.querySelector('[data-replay-panel]')!;
        expect(ins_panel.textContent).toContain(`Tick ${ins_pickup.tick}`);
        expect(ins_panel.textContent).toContain('At pickup');
        expect(ins_panel.textContent).toContain('Worked out from recorded pickups and drops');
        expect(ins_panel.textContent).toContain('Picked up');

        // Belt at a real local transfer tick (pickup from belt or drop into belt)
        const belt_ev = prod_rec.events.find(e => (e.kind === 'pickup' && e.source?.startsWith('belt:')) || (e.kind === 'drop' && e.sink?.startsWith('belt:')))!;
        const belt_id = belt_ev.kind === 'pickup' ? belt_ev.source! : belt_ev.sink!;
        const belt_key = prod_picture.keys.get(belt_id)![0];
        seekTo(belt_ev.tick);
        clickEntity(prod_picture, belt_key);
        const belt_panel = document.querySelector('[data-replay-panel]')!;
        expect(belt_panel.querySelector('[data-panel-reason="belt"]')).not.toBeNull();
        expect(belt_panel.textContent).toContain('Items on belts are not recorded');
        expect(belt_panel.querySelectorAll('[data-panel-events] li').length).toBeGreaterThan(0);

        view.unmount();

        // 2. Agricultural burner build: machine (fuel items + burning MJ + craft/bonus + events) and recorded chest
        const agri = agriculturalSample();
        const agri_picture = agri.picture;
        await openLayoutReplay({ config: agri.config, build_picture: agri_picture });
        const agri_rec = await recSpy.mock.results.at(-1)!.value as engine.TimelineRecording;
        const agri_index = createLayoutReplayIndex(agri_picture, agri_rec, agri.config);
        const craft_ev = agri_rec.events.find(e => e.kind === 'craft-start' || e.kind === 'craft-complete' || e.kind === 'produce')!;
        const burner_key = agri_picture.keys.get(craft_ev.entity_id)![0];
        seekTo(craft_ev.tick);
        clickEntity(agri_picture, burner_key);
        const burner_panel = document.querySelector('[data-replay-panel]')!;
        const burner_st = entityStateAt(agri_index, burner_key, craft_ev.tick);
        expect(burner_st.kind).toBe('recorded');
        if (burner_st.kind === 'recorded') {
            expect(burner_panel.textContent).toContain(`Tick ${craft_ev.tick}`);
            expect(burner_panel.textContent).toContain(timelineStateLabel(burner_st.state!));
            expect(burner_panel.textContent).toContain('MJ');
            expect(burner_panel.querySelectorAll('[data-panel-events] li').length).toBeGreaterThan(0);
        }

        // Recorded chest on agricultural build
        const rec_chest = agri_rec.entities.find(e => e.type === 'chest')!;
        const chest_key = agri_picture.keys.get(rec_chest.id)![0];
        clickEntity(agri_picture, chest_key);
        const chest_panel = document.querySelector('[data-replay-panel]')!;
        expect(chest_panel.getAttribute('data-replay-panel-entity')).toBe(chest_key);
        expect(chest_panel.querySelector('[data-panel-recorded="chest"]')).not.toBeNull();
    });

    it('explains every unrecorded reason with certainty on whole, sectioned, and legacy saved pictures', async () => {
        installRealRecordingSpy();
        const chem = chemicalSample();
        const chem_rec = engine.recordSimulationTimeline({
            config: chem.config, mode: 'clock', window_cycle_ticks: 120, terminal_swing_count: 1, windows: {},
        });
        const chem_index = createLayoutReplayIndex(chem.picture, chem_rec, chem.config);

        // Whole chemical build: outside-supply inserter + beacon (not-clocked)
        const outside_item = chem.picture.scene.items.find(item => {
            const st = entityStateAt(chem_index, item.key, 0);
            return st.kind === 'unrecorded' && st.reason === 'outside-supply';
        })!;
        const beacon_item = chem.picture.scene.items.find(item => item.kind === 'box' && item.box.kind === 'beacon')!;
        const whole_view = await openLayoutReplay({ config: chem.config, build_picture: chem.picture });
        clickEntity(chem.picture, outside_item.key);
        expect(document.querySelector('[data-panel-reason]')?.getAttribute('data-panel-reason')).toBe('outside-supply');
        expect(document.querySelector('[data-replay-panel]')?.textContent).toContain('Outside supply');

        clickEntity(chem.picture, beacon_item.key);
        expect(document.querySelector('[data-panel-reason]')?.getAttribute('data-panel-reason')).toBe('not-clocked');
        expect(document.querySelector('[data-replay-panel]')?.textContent).toContain('Not part of the clock');
        whole_view.unmount();

        // Sectioned multi-unit build (automation-science): entity in another section says "Not in the clocked section"
        const auto = buildExampleLayout('automation-science', automationBlueprint, JSON.parse(automationAnswers) as ExampleAnswers, factorio_data);
        const first_unit_entity = auto.build.entities.find(e => e.kind === 'machine')!.entity_number;
        const sectioned_build: engine.LayoutBuild = {
            ...auto.build,
            setpoint: { ...auto.build.setpoint, items_per_second: 20 },
            section: { entities: [first_unit_entity] },
        };
        const sectioned_read = engine.readLayoutBuild(sectioned_build, factorio_data);
        if (sectioned_read.kind !== 'read' || sectioned_read.status !== 'ready') throw new Error(sectioned_read.kind);
        const sectioned_picture = buildPictureOf(keptPictureOf({ build: sectioned_build, read: sectioned_read }))!;
        const other_section_key = [...sectioned_picture.outside_section!].find(k => sectioned_picture.scene.by_key.get(k)?.kind === 'box')!;
        const sec_view = await openLayoutReplay({ config: sectioned_read.config, build_picture: sectioned_picture });
        clickEntity(sectioned_picture, other_section_key);
        expect(document.querySelector('[data-panel-reason]')?.getAttribute('data-panel-reason')).toBe('other-section');
        expect(document.querySelector('[data-replay-panel]')?.textContent).toContain('Not in the clocked section');
        sec_view.unmount();

        // Legacy saved picture (without `outside_section`): says only that this clock has no recording of it
        const auto_kept = keptPictureOf({ build: auto.build, read: auto.read })!;
        const legacy_kept = { ...auto_kept };
        delete legacy_kept.outside_section;
        const legacy_picture = buildPictureOf(legacy_kept)!;
        const legacy_beacon = legacy_picture.scene.items.find(item => item.kind === 'box' && item.box.kind === 'beacon')!;
        await openLayoutReplay({ config: auto.read.config, build_picture: legacy_picture });
        clickEntity(legacy_picture, legacy_beacon.key);
        expect(document.querySelector('[data-panel-reason]')?.getAttribute('data-panel-reason')).toBe('unrecorded');
        expect(document.querySelector('[data-replay-panel]')?.textContent).toContain('This clock has no recording of this entity');
        expect(document.querySelector('[data-replay-panel]')?.textContent).not.toContain('Not part of the clock');
    });

    it('keeps the open panel in lockstep with the canvas at 8x between painted frames and across mid-play switches', async () => {
        installRealRecordingSpy();
        const real_recording = engine.recordSimulationTimeline({
            config: cable_config, mode: 'clock', window_cycle_ticks: 120, terminal_swing_count: 1, windows: {},
        });
        const index = createLayoutReplayIndex(cable_picture, real_recording, cable_config);
        const machine_key = cable_picture.keys.get('machine:1')![0];
        const inserter_key = cable_picture.keys.get('inserter:1')![0];

        await openLayoutReplay();
        clickEntity(cable_picture, machine_key);
        expect(document.querySelector('[data-panel-tick]')?.textContent).toBe('Tick 0');

        // Play at 8x to tick 48, then advance wall clock 10ms without painting another frame
        fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Replay speed' }));
        fireEvent.click(screen.getByRole('option', { name: '8×' }));
        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
        act(() => { flushFrames(0, 1); flushFrames(100, 1); });
        raf_now += 10;

        const expected_machine = entityStateAt(index, machine_key, 48);
        expect(expected_machine.kind).toBe('recorded');
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe('48');
        expect(document.querySelector('[data-panel-tick]')?.textContent).toBe('Tick 48');
        if (expected_machine.kind === 'recorded') {
            expect(document.querySelector('[data-panel-state-label]')?.textContent).toBe(timelineStateLabel(expected_machine.state!));
            expect(document.querySelector('[data-panel-craft-val]')?.textContent).toContain(`${Math.round(expected_machine.craft! * 100) / 100}`);
        }

        // Mid-play filter switch at tick 48 (+10ms gap) must NEVER flash Tick 0
        fireEvent.click(screen.getByRole('button', { name: 'States' }));
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe('48');
        expect(document.querySelector('[data-panel-tick]')?.textContent).toBe('Tick 48');

        // Mid-play entity switch to Inserter 1 at tick 48 (+10ms gap) immediately shows Tick 48 and its state
        clickEntity(cable_picture, inserter_key);
        const expected_ins = entityStateAt(index, inserter_key, 48);
        expect(expected_ins.kind).toBe('recorded');
        expect(document.querySelector('[data-panel-tick]')?.textContent).toBe('Tick 48');
        if (expected_ins.kind === 'recorded') {
            expect(document.querySelector('[data-panel-state-label]')?.textContent).toBe(timelineStateLabel(expected_ins.state!));
        }

        // Pause commits 48 everywhere
        fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
        expect(document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')?.value).toBe('48');
        expect(document.querySelector('[data-panel-tick]')?.textContent).toBe('Tick 48');

        // Regression: playing from a tick with events across a tick with no events and pausing must not break React reconciliation
        const transfer_ev = real_recording.events.find(e => e.entity_id === 'inserter:1' && (e.kind === 'pickup' || e.kind === 'drop'))!;
        const tick_in = document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')!;
        fireEvent.change(tick_in, { target: { value: String(transfer_ev.tick) } });
        fireEvent.keyDown(tick_in, { key: 'Enter' });
        expect(document.querySelectorAll('[data-panel-events] li').length).toBeGreaterThan(0);
        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
        act(() => { flushFrames(0, 1); flushFrames(500, 1); });
        fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
        expect(document.querySelector('[data-replay-panel]')).not.toBeNull();

        // Fractional arm-phase resync: half a tick after the last drop of a run is "Turning" (while floor(tick) is "At drop").
        // Switching filters before another painted frame must keep "Turning", not snap back to "At drop".
        const ins_drops = real_recording.events.filter(e => e.entity_id === 'inserter:1' && e.kind === 'drop');
        const last_drop_of_run = ins_drops.find(d => {
            const at_int = entityStateAt(index, inserter_key, d.tick);
            const at_half = entityStateAt(index, inserter_key, d.tick + 0.5);
            return at_int.kind === 'recorded' && at_half.kind === 'recorded'
                && at_int.arm_angle === 1 && at_half.arm_angle! > 0.001 && at_half.arm_angle! < 0.999;
        })!;
        expect(last_drop_of_run).toBeDefined();
        const frac_tick_input = document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')!;
        fireEvent.change(frac_tick_input, { target: { value: String(last_drop_of_run.tick) } });
        fireEvent.keyDown(frac_tick_input, { key: 'Enter' });
        expect(document.querySelector('[data-panel-arm-phase]')?.textContent).toBe('At drop');
        fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Replay speed' }));
        fireEvent.click(screen.getByRole('option', { name: '1×' }));
        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
        // Anchor at last_drop_of_run.tick, then advance 0.5 ticks (8.333 ms at 1x) -> fractional tick = tick + 0.5
        act(() => { flushFrames(0, 1); flushFrames(500 / 60, 1); });
        expect(document.querySelector('[data-panel-tick]')?.textContent).toBe(`Tick ${last_drop_of_run.tick}`);
        expect(document.querySelector('[data-panel-arm-phase]')?.textContent).toBe('Turning');
        fireEvent.click(screen.getByRole('button', { name: 'Hands' }));
        expect(document.querySelector('[data-panel-tick]')?.textContent).toBe(`Tick ${last_drop_of_run.tick}`);
        expect(document.querySelector('[data-panel-arm-phase]')?.textContent).toBe('Turning');
        fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    });

    it('keeps drill, chest and belt panels in 8x lockstep with real recordings across buffer, stock and transfer changes', async () => {
        const recSpy = installRealRecordingSpy();

        // 1. Production science: drill buffer + state and belt local transfers at 8x
        const prod = productionSample();
        const prod_picture = prod.picture;
        const prod_view = await openLayoutReplay({ config: prod.config, build_picture: prod_picture });
        const prod_rec = await recSpy.mock.results.at(-1)!.value as engine.TimelineRecording;
        const prod_index = createLayoutReplayIndex(prod_picture, prod_rec, prod.config);
        const drill_key = prod_picture.keys.get('drill:1')![0];
        const drill_t0 = entityStateAt(prod_index, drill_key, 0);
        let drill_changed_tick = -1;
        for (let t = 1; t < prod_rec.end_tick; t++) {
            const st = entityStateAt(prod_index, drill_key, t);
            if (drill_t0.kind === 'recorded' && st.kind === 'recorded' && st.inventory[0]?.value !== drill_t0.inventory[0]?.value) {
                drill_changed_tick = t;
                break;
            }
        }
        expect(drill_changed_tick).toBeGreaterThan(0);

        clickEntity(prod_picture, drill_key);
        fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Replay speed' }));
        fireEvent.click(screen.getByRole('option', { name: '8×' }));
        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
        // Advance at 8x (480 ticks/s -> tick / 0.48 ms) to drill_changed_tick + 0.25, plus a 10ms gap without another paint
        act(() => { flushFrames(0, 1); flushFrames((drill_changed_tick + 0.25) / 0.48, 1); });
        raf_now += 10;
        const expected_drill = entityStateAt(prod_index, drill_key, drill_changed_tick);
        expect(expected_drill.kind).toBe('recorded');
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe(String(drill_changed_tick));
        expect(document.querySelector('[data-panel-tick]')?.textContent).toBe(`Tick ${drill_changed_tick}`);
        if (expected_drill.kind === 'recorded') {
            expect(document.querySelector('[data-panel-state-label]')?.textContent).toBe(timelineStateLabel(expected_drill.state!));
            expect(document.querySelector('[data-panel-stock="buffer"]')?.textContent).toBe(String(expected_drill.inventory[0].value));
        }
        fireEvent.click(screen.getByRole('button', { name: 'Pause' }));

        // Belt local transfers appear at a transfer tick and clear at a quiet tick during 8x playback
        const belt_ev = prod_rec.events.find(e => (e.kind === 'pickup' && e.source?.startsWith('belt:')) || (e.kind === 'drop' && e.sink?.startsWith('belt:')))!;
        const belt_id = belt_ev.kind === 'pickup' ? belt_ev.source! : belt_ev.sink!;
        const belt_key = prod_picture.keys.get(belt_id)![0];
        let belt_quiet_tick = -1;
        for (let t = belt_ev.tick + 10; t < prod_rec.end_tick; t++) {
            const st = entityStateAt(prod_index, belt_key, t);
            if (st.kind === 'belt' && st.transfers.length === 0) { belt_quiet_tick = t; break; }
        }
        expect(belt_quiet_tick).toBeGreaterThan(belt_ev.tick);
        const prod_tick_in = document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')!;
        fireEvent.change(prod_tick_in, { target: { value: '0' } });
        fireEvent.keyDown(prod_tick_in, { key: 'Enter' });
        clickEntity(prod_picture, belt_key);
        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
        act(() => { flushFrames(0, 1); flushFrames((belt_ev.tick + 0.25) / 0.48, 1); });
        raf_now += 10;
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe(String(belt_ev.tick));
        expect(document.querySelector('[data-panel-tick]')?.textContent).toBe(`Tick ${belt_ev.tick}`);
        expect(document.querySelectorAll('[data-panel-events] li').length).toBeGreaterThan(0);
        // Advance to belt_quiet_tick + 0.25 (accounting for the 10ms gap already added to raf_now)
        act(() => { flushFrames((belt_quiet_tick - belt_ev.tick) / 0.48 - 10, 1); });
        expect(document.querySelector('[data-panel-tick]')?.textContent).toBe(`Tick ${belt_quiet_tick}`);
        expect(document.querySelectorAll('[data-panel-events] li')).toHaveLength(0);
        fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
        prod_view.unmount();

        // 2. Real buffer-chest scaffold (LDS): chest stock and local transfer events at 8x
        const lds = ldsSample();
        const chest_picture = lds.picture;
        const chestSpy = installRealRecordingSpy();
        await openLayoutReplay({ config: lds.config, build_picture: chest_picture });
        fireEvent.click(screen.getByRole('button', { name: 'Plan' }));
        await waitFor(() => expect(screen.getByRole('button', { name: 'Play' })).not.toHaveProperty('disabled', true));
        act(() => flushFrames(16));
        const chest_rec = await chestSpy.mock.results.at(-1)!.value as engine.TimelineRecording;
        const chest_index = createLayoutReplayIndex(chest_picture, chest_rec, lds.config);
        const chest_row = chest_rec.entities.find(e => e.type === 'chest' && e.signals.some(s => s.group === 'inventory'))!;
        const chest_key = chest_picture.keys.get(chest_row.id)![0];
        const chest_t0 = entityStateAt(chest_index, chest_key, 0);
        let chest_changed_tick = -1;
        let changed_stock_id = '';
        for (let t = 1; t < chest_rec.end_tick; t++) {
            const st = entityStateAt(chest_index, chest_key, t);
            if (chest_t0.kind === 'recorded' && st.kind === 'recorded' && st.transfers.length > 0) {
                const moved = st.inventory.find((s, i) => s.value !== chest_t0.inventory[i]?.value);
                if (moved) {
                    chest_changed_tick = t;
                    changed_stock_id = moved.id;
                    break;
                }
            }
        }
        expect(chest_changed_tick).toBeGreaterThan(0);

        clickEntity(chest_picture, chest_key);
        fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Replay speed' }));
        fireEvent.click(screen.getByRole('option', { name: '8×' }));
        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
        act(() => { flushFrames(0, 1); flushFrames((chest_changed_tick + 0.25) / 0.48, 1); });
        raf_now += 10;
        const expected_chest = entityStateAt(chest_index, chest_key, chest_changed_tick);
        expect(expected_chest.kind).toBe('recorded');
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe(String(chest_changed_tick));
        expect(document.querySelector('[data-panel-tick]')?.textContent).toBe(`Tick ${chest_changed_tick}`);
        if (expected_chest.kind === 'recorded') {
            const stock = expected_chest.inventory.find(s => s.id === changed_stock_id)!;
            expect(document.querySelector(`[data-panel-stock="${stock.id}"]`)?.textContent).toContain(String(stock.value));
            expect(document.querySelectorAll('[data-panel-events] li').length).toBe(expected_chest.transfers.length);
        }
        fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    });

    it('keeps a pointer-selected entity clear of edges, locator, and zoom buttons on panel resize, without moving when already clear or fighting manual pans', async () => {
        installRealRecordingSpy();
        const chem = chemicalSample();
        stage_initial_size = { width: 1000, height: 600 };
        await openLayoutReplay({ config: chem.config, build_picture: chem.picture });

        const surface = document.querySelector<HTMLElement>('[data-layout-replay] [data-route-surface]')!;
        vi.spyOn(surface, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 1000, 600));
        // Give the bottom-left zoom controls real dimensions (32 x 104) so cover clearance is exercised in happy-dom
        const zoom_cover = document.querySelector<HTMLElement>('[data-layout-replay] [data-picture-cover]')!;
        Object.defineProperty(zoom_cover, 'offsetWidth', { value: 32, configurable: true });
        Object.defineProperty(zoom_cover, 'offsetHeight', { value: 104, configurable: true });
        vi.spyOn(zoom_cover, 'getBoundingClientRect').mockReturnValue(new DOMRect(8, 488, 32, 104));

        const fit = routeFitOf(chem.picture.scene.bounds, { width: 1000, height: 600 })!;
        // Zoom in via real Zoom in button (ZOOM_STEP = 1.25 about canvas centre (500, 300)) until scale >= 24 px/tile
        const zoom_btn = screen.getByRole('button', { name: 'Zoom in' });
        const zoom_steps = Math.max(1, Math.ceil(Math.log(1 / fit.camera.zoom) / Math.log(1.25)));
        for (let i = 0; i < zoom_steps; i++) fireEvent.click(zoom_btn);
        const ins_key = chem.picture.keys.get('inserter:1')![0];
        const ins = chem.picture.scene.by_key.get(ins_key)!;
        const ins_cx = (ins.rect.min_x + ins.rect.max_x) / 2;
        const ins_cy = (ins.rect.min_y + ins.rect.max_y) / 2;
        const readDrawnSelectionRect = () => {
            const marks = [...document.querySelectorAll<HTMLCanvasElement>('[data-layout-replay] canvas')][1];
            const rect_calls = contexts.get(marks)!.calls.filter(([n]) => n === 'rect');
            const last = rect_calls.at(-1);
            expect(last, 'expected selection outline rect on marks canvas').toBeDefined();
            const [x, y, w, h] = last![1] as number[];
            return { x, y, w, h };
        };
        const overlaps = (a: { x: number; y: number; w: number; h: number }, b: { left: number; top: number; width: number; height: number }) =>
            a.x + a.w > b.left && a.x < b.left + b.width && a.y + a.h > b.top && a.y < b.top + b.height;

        const zoom_factor = Math.pow(1.25, zoom_steps);
        const scale = fit.camera.zoom * zoom_factor * LAYOUT_TILE_PX;
        const current_x = 500 + (fit.camera.x - 500) * zoom_factor + ins_cx * scale;
        const current_y = 300 + (fit.camera.y - 300) * zoom_factor + ins_cy * scale;

        // 1. Left edge (40, 300) -> panel opens (1000 -> 664) -> stays inside [24, 640]
        fireEvent.pointerDown(surface, { clientX: 500, clientY: 300, button: 0, pointerId: 2 });
        fireEvent.pointerMove(surface, { clientX: 500 + (40 - current_x), clientY: 300 + (300 - current_y), button: 0, pointerId: 2 });
        fireEvent.pointerUp(surface, { clientX: 500 + (40 - current_x), clientY: 300 + (300 - current_y), button: 0, pointerId: 2 });
        fireEvent.pointerDown(surface, { clientX: 40, clientY: 300, button: 0, pointerId: 3 });
        fireEvent.pointerUp(surface, { clientX: 40, clientY: 300, button: 0, pointerId: 3 });
        expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(ins_key);
        act(() => emitResize(664, 600));
        const left_drawn = readDrawnSelectionRect();
        expect(left_drawn.x).toBeGreaterThanOrEqual(22);
        expect(left_drawn.x + left_drawn.w).toBeLessThanOrEqual(642);

        // 2. Manual pan afterward wins (does not snap back) and playing never pans
        const before_manual = readDrawnSelectionRect();
        fireEvent.pointerDown(surface, { clientX: 300, clientY: 300, button: 0, pointerId: 4 });
        fireEvent.pointerMove(surface, { clientX: 160, clientY: 250, button: 0, pointerId: 4 });
        fireEvent.pointerUp(surface, { clientX: 160, clientY: 250, button: 0, pointerId: 4 });
        const after_manual = readDrawnSelectionRect();
        expect(after_manual.x).toBeCloseTo(before_manual.x - 140, 0);
        expect(after_manual.y).toBeCloseTo(before_manual.y - 50, 0);
        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
        act(() => { flushFrames(0, 1); flushFrames(200, 1); });
        fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
        expect(readDrawnSelectionRect().x).toBeCloseTo(after_manual.x, 0);

        // 3. Selection already clear in the centre does not move at all
        fireEvent.click(screen.getByRole('button', { name: 'Close entity panel' }));
        act(() => emitResize(1000, 600));
        const after_close_x = after_manual.x + after_manual.w / 2 + (1000 - 664) / 2;
        const after_close_y = after_manual.y + after_manual.h / 2;
        fireEvent.pointerDown(surface, { clientX: 500, clientY: 300, button: 0, pointerId: 5 });
        fireEvent.pointerMove(surface, { clientX: 500 + (500 - after_close_x), clientY: 300 + (260 - after_close_y), button: 0, pointerId: 5 });
        fireEvent.pointerUp(surface, { clientX: 500 + (500 - after_close_x), clientY: 300 + (260 - after_close_y), button: 0, pointerId: 5 });
        fireEvent.pointerDown(surface, { clientX: 500, clientY: 260, button: 0, pointerId: 6 });
        fireEvent.pointerUp(surface, { clientX: 500, clientY: 260, button: 0, pointerId: 6 });
        const clear_rect = readDrawnSelectionRect();
        expect(clear_rect.x + clear_rect.w / 2).toBeCloseTo(500, 0);
        expect(clear_rect.y + clear_rect.h / 2).toBeCloseTo(260, 0);
        act(() => emitResize(664, 600));
        const clear_after_resize = readDrawnSelectionRect();
        expect(clear_after_resize.x + clear_after_resize.w / 2).toBeCloseTo(500 - 168, 0);
        expect(clear_after_resize.y + clear_after_resize.h / 2).toBeCloseTo(260, 0);

        // 4. Behind the opaque overview locator after panel opens (chemical science cropped, entity lands at (602, 540) behind bottom-right locator)
        const locator_dim = routeLocatorOf(chem.picture.scene, () => ({ canvas: document.createElement('canvas'), context: recordingContext() as unknown as CanvasRenderingContext2D }), false)!;
        const locator_box = {
            left: 664 - 8 - (locator_dim.width + 2),
            top: 600 - 8 - (locator_dim.height + 2),
            width: locator_dim.width + 2,
            height: locator_dim.height + 2,
        };
        const target_loc_x = locator_box.left + locator_box.width / 2 + 168;
        const target_loc_y = locator_box.top + locator_box.height / 2;
        fireEvent.click(screen.getByRole('button', { name: 'Close entity panel' }));
        act(() => emitResize(1000, 600));
        const pre_loc_x = clear_after_resize.x + clear_after_resize.w / 2 + 168;
        const pre_loc_y = clear_after_resize.y + clear_after_resize.h / 2;
        fireEvent.pointerDown(surface, { clientX: 500, clientY: 300, button: 0, pointerId: 7 });
        fireEvent.pointerMove(surface, { clientX: 500 + (target_loc_x - pre_loc_x), clientY: 300 + (target_loc_y - pre_loc_y), button: 0, pointerId: 7 });
        fireEvent.pointerUp(surface, { clientX: 500 + (target_loc_x - pre_loc_x), clientY: 300 + (target_loc_y - pre_loc_y), button: 0, pointerId: 7 });
        fireEvent.pointerDown(surface, { clientX: target_loc_x, clientY: target_loc_y, button: 0, pointerId: 8 });
        fireEvent.pointerUp(surface, { clientX: target_loc_x, clientY: target_loc_y, button: 0, pointerId: 8 });
        act(() => emitResize(664, 600));
        const cleared_locator = readDrawnSelectionRect();
        expect(overlaps(cleared_locator, locator_box)).toBe(false);
        expect(cleared_locator.x).toBeGreaterThanOrEqual(22);
        expect(cleared_locator.x + cleared_locator.w).toBeLessThanOrEqual(642);

        // 5. Behind the bottom-left zoom buttons after panel opens (lands at (24, 540) inside zoom box [8..40, 488..592])
        const zoom_box = { left: 8, top: 488, width: 32, height: 104 };
        fireEvent.click(screen.getByRole('button', { name: 'Close entity panel' }));
        act(() => emitResize(1000, 600));
        const pre_zoom_x = cleared_locator.x + cleared_locator.w / 2 + 168;
        const pre_zoom_y = cleared_locator.y + cleared_locator.h / 2;
        const target_zoom_x = 24 + 168;
        const target_zoom_y = 540;
        fireEvent.pointerDown(surface, { clientX: 500, clientY: 300, button: 0, pointerId: 9 });
        fireEvent.pointerMove(surface, { clientX: 500 + (target_zoom_x - pre_zoom_x), clientY: 300 + (target_zoom_y - pre_zoom_y), button: 0, pointerId: 9 });
        fireEvent.pointerUp(surface, { clientX: 500 + (target_zoom_x - pre_zoom_x), clientY: 300 + (target_zoom_y - pre_zoom_y), button: 0, pointerId: 9 });
        fireEvent.pointerDown(surface, { clientX: target_zoom_x, clientY: target_zoom_y, button: 0, pointerId: 10 });
        fireEvent.pointerUp(surface, { clientX: target_zoom_x, clientY: target_zoom_y, button: 0, pointerId: 10 });
        act(() => emitResize(664, 600));
        const cleared_zoom = readDrawnSelectionRect();
        expect(overlaps(cleared_zoom, zoom_box)).toBe(false);
        expect(cleared_zoom.x).toBeGreaterThanOrEqual(22);
        expect(cleared_zoom.y + cleared_zoom.h).toBeLessThanOrEqual(578);

        // 6. Footprint larger than the free area: centres in the largest cover-free area with no loop and no zoom change
        const huge_rect = { min_x: 0, min_y: 0, max_x: 20, max_y: 18 };
        const huge_cam = { x: -300, y: -200, zoom: 1.5 };
        const centered = panIntoView(huge_cam, huge_rect, { width: 664, height: 600 }, 24, [zoom_box, locator_box]);
        expect(centered.zoom).toBe(huge_cam.zoom);
        // Largest free area above the bottom covers (y = 0..488, width 664) has centre (332, 244)
        const huge_scale = centered.zoom * LAYOUT_TILE_PX;
        expect(((huge_rect.min_x + huge_rect.max_x) / 2) * huge_scale + centered.x).toBeCloseTo(332, 0);
        expect(((huge_rect.min_y + huge_rect.max_y) / 2) * huge_scale + centered.y).toBeCloseTo(244, 0);
        // Calling again on the centred result is a fixed point (no loop)
        expect(panIntoView(centered, huge_rect, { width: 664, height: 600 }, 24, [zoom_box, locator_box])).toBe(centered);
    });

    it('handles mixed keyboard focus -> pointer click, focus -> zoom -> Enter, and mid-press resize without selecting the wrong entity', async () => {
        installRealRecordingSpy();
        const chem = chemicalSample();
        stage_initial_size = { width: 1000, height: 360 };
        await openLayoutReplay({ config: chem.config, build_picture: chem.picture });

        const surface = document.querySelector<HTMLElement>('[data-layout-replay] [data-route-surface]')!;
        const frame = document.querySelector<HTMLElement>('[data-layout-replay] [data-route-diagram]')!;
        let stage_w = 1000;
        const stage_h = 360;
        vi.spyOn(surface, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, stage_w, stage_h));

        const stops = chem.picture.scene.items.map((item, order) => ({
            key: item.key,
            order,
            x: (item.rect.min_x + item.rect.max_x) / 2,
            y: (item.rect.min_y + item.rect.max_y) / 2,
        }));
        const reading_order = [...stops].sort((a, b) => a.y - b.y || a.x - b.x || a.order - b.order);
        const top_item = chem.picture.scene.by_key.get(reading_order[0].key)!;
        const walkUntil = (start_key: string, arrow: 'ArrowDown' | 'ArrowUp', min_dy: number) => {
            let cur = stops.find(s => s.key === start_key)!;
            let steps = 0;
            const start_y = chem.picture.scene.by_key.get(start_key)!.rect.min_y;
            while (steps < 40) {
                const next = nextSubjectOf(stops, cur, arrow);
                if (next === null) break;
                cur = next;
                steps += 1;
                const cur_y = chem.picture.scene.by_key.get(cur.key)!.rect.min_y;
                if ((arrow === 'ArrowDown' ? cur_y - start_y : start_y - cur_y) >= min_dy) break;
            }
            return { item: chem.picture.scene.by_key.get(cur.key)!, steps };
        };
        const down_first = walkUntil(top_item.key, 'ArrowDown', 20);
        const far_item = down_first.item;
        expect(far_item.rect.min_y - top_item.rect.min_y).toBeGreaterThanOrEqual(20);
        const up_back = walkUntil(far_item.key, 'ArrowUp', 20);
        const up_item = up_back.item;
        expect(far_item.rect.min_y - up_item.rect.min_y).toBeGreaterThanOrEqual(20);

        // Zoom in until scale >= 24 px/tile
        const fit = routeFitOf(chem.picture.scene.bounds, { width: stage_w, height: stage_h })!;
        const zoom_btn = screen.getByRole('button', { name: 'Zoom in' });
        const zoom_steps = Math.max(1, Math.ceil(Math.log(1 / fit.camera.zoom) / Math.log(1.25)));
        for (let i = 0; i < zoom_steps; i++) fireEvent.click(zoom_btn);

        const marks = () => [...document.querySelectorAll<HTMLCanvasElement>('[data-layout-replay] canvas')][1];
        const lastRect = () => {
            const rect_calls = contexts.get(marks())!.calls.filter(([n]) => n === 'rect');
            const last = rect_calls.at(-1);
            expect(last, 'expected drawn rect on marks canvas').toBeDefined();
            const [x, y, w, h] = last![1] as number[];
            return { x, y, w, h };
        };

        // Select the first entity in reading order via keyboard navigation and Enter
        act(() => { frame.focus(); });
        fireEvent.keyDown(frame, { key: 'PageDown' });
        fireEvent.keyDown(frame, { key: 'Enter' });
        expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(top_item.key);

        // Move focus down at least 20 tiles without Enter, then click its visible centre
        for (let i = 0; i < down_first.steps; i++) fireEvent.keyDown(frame, { key: 'ArrowDown' });
        expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(top_item.key);
        const far_ring = lastRect();
        const click_x = far_ring.x + far_ring.w / 2;
        const click_y = far_ring.y + far_ring.h / 2;
        expect(click_x).toBeGreaterThan(20);
        expect(click_x).toBeLessThan(stage_w - 20);
        expect(click_y).toBeGreaterThan(20);
        expect(click_y).toBeLessThan(stage_h - 20);

        fireEvent.pointerDown(surface, { clientX: click_x, clientY: click_y, button: 0, pointerId: 21 });
        fireEvent.pointerUp(surface, { clientX: click_x, clientY: click_y, button: 0, pointerId: 21 });
        expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(far_item.key);

        // With the distant entity selected, move keyboard focus back north at least 20 tiles (near top edge), zoom '+' until it leaves the viewport, then press Enter
        act(() => { frame.focus(); });
        for (let i = 0; i < up_back.steps; i++) fireEvent.keyDown(frame, { key: 'ArrowUp' });
        expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(far_item.key);
        for (let i = 0; i < 6; i++) fireEvent.keyDown(frame, { key: '+' });
        const zoomed_ring = lastRect();
        expect(zoomed_ring.y + zoomed_ring.h).toBeLessThan(20);
        // Press Enter -> selection changes to the focused entity; even though the ring already stood on it, it must now be framed
        fireEvent.keyDown(frame, { key: 'Enter' });
        expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(up_item.key);
        const framed_after_enter = lastRect();
        // Focus ring is drawn with 4 px padding outside the entity's footprint (`PAN_MARGIN = 24` -> ring top >= 20)
        expect(framed_after_enter.y + 4).toBeGreaterThanOrEqual(23.5);
        expect(framed_after_enter.y + framed_after_enter.h - 4).toBeLessThanOrEqual(stage_h - 23.5);

        // Mid-press stage resize waits until release; click still hits the press-start entity,
        // and release frames it back inside the narrowed 664 px right margin.
        for (let i = 0; i < up_back.steps; i++) fireEvent.keyDown(frame, { key: 'ArrowDown' });
        const press_ring = lastRect();
        const ring_cx = press_ring.x + press_ring.w / 2;
        const py = press_ring.y + press_ring.h / 2;
        const px = 760;
        const shift_x = px - ring_cx;
        fireEvent.pointerDown(surface, { clientX: 300, clientY: 180, button: 0, pointerId: 22 });
        fireEvent.pointerMove(surface, { clientX: 300 + shift_x, clientY: 180, button: 0, pointerId: 22 });
        fireEvent.pointerUp(surface, { clientX: 300 + shift_x, clientY: 180, button: 0, pointerId: 22 });
        expect(px + (press_ring.w - 8) / 2).toBeGreaterThan(664 - 22);

        fireEvent.pointerDown(surface, { clientX: px, clientY: py, button: 0, pointerId: 23 });
        // Resize arrives while pointer is held down -> must NOT move camera before release
        stage_w = 664;
        act(() => emitResize(664, stage_h));
        fireEvent.pointerUp(surface, { clientX: px, clientY: py, button: 0, pointerId: 23 });
        expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(far_item.key);
        const after_press_resize = lastRect();
        expect(after_press_resize.x).toBeGreaterThanOrEqual(22);
        expect(after_press_resize.x + after_press_resize.w).toBeLessThanOrEqual(664 - 22);

        // Drag during mid-press resize drops the queued move and keeps the user's manual drag
        const drag_start_rect = lastRect();
        fireEvent.pointerDown(surface, { clientX: 300, clientY: 180, button: 0, pointerId: 24 });
        stage_w = 600;
        act(() => emitResize(600, stage_h));
        fireEvent.pointerMove(surface, { clientX: 300 - 400, clientY: 180, button: 0, pointerId: 24 });
        fireEvent.pointerUp(surface, { clientX: 300 - 400, clientY: 180, button: 0, pointerId: 24 });
        const after_drag_resize = lastRect();
        expect(after_drag_resize.x).toBeCloseTo(drag_start_rect.x - 400, 0);
    });

    it('switches overlay filters, opens Legend, layers Escape cleanly, ignores single-letter/number keys, keeps last tick on Play, and docks panel below bar on narrow/phone', async () => {
        installRealRecordingSpy();
        const clock_a = clockOf({ id: 'clock-a' });
        const clock_b = clockOf({ id: 'clock-b', simulationDurationTicks: 180, cycleTicks: 180 });
        const { unmount } = await openLayoutReplay({ alternatives: [clock_a, clock_b] });

        // Start comparing clock B so we can test Escape order: Legend -> Panel -> Compare
        fireEvent.click(document.querySelector('[data-compare-button]')!);
        fireEvent.click(screen.getByRole('menuitem'));
        expect(document.querySelector('[data-compare-chip]')).not.toBeNull();

        // Single-letter/number keys (1-4, l, f, c) do not change filter or open Legend
        const root = document.querySelector<HTMLElement>('[data-layout-replay]')!;
        for (const key of ['1', '2', '3', '4', 'l', 'f', 'c']) fireEvent.keyDown(root, { key });
        expect(screen.getByRole('button', { name: 'Everything' }).getAttribute('aria-pressed')).toBe('true');
        expect(screen.queryByRole('dialog', { name: 'Layout replay legend' })).toBeNull();

        // Filters toggle cleanly via button clicks and change canvas output
        const chem = chemicalSample();
        const chem_rec = engine.recordSimulationTimeline({
            config: chem.config, mode: 'plan', window_cycle_ticks: 120, terminal_swing_count: 1, windows: {},
        });
        const chem_index = createLayoutReplayIndex(chem.picture, chem_rec, chem.config);
        const { layoutReplayLayer } = await import('./replayLayer');
        const paintWithFilter = (f: 'everything' | 'states' | 'hands' | 'inventories') => {
            const ctx = recordingContext();
            const scale = 36;
            const layer = layoutReplayLayer(chem_index, () => 20, { moving: false, reduced_motion: false, filter: f });
            layer.paint({
                ctx: ctx as unknown as CanvasRenderingContext2D,
                scene: chem.picture.scene,
                camera: { zoom: scale / 24, x: 200, y: 200 },
                width: 800, height: 800, scale, now: 0,
                at: ({ x, y }) => ({ x: x * scale + 200, y: y * scale + 200 }),
                boxOf: rect => ({ x: rect.min_x * scale + 200, y: rect.min_y * scale + 200, width: (rect.max_x - rect.min_x) * scale, height: (rect.max_y - rect.min_y) * scale }),
                inView: () => chem.picture.scene.items,
                drawItems: () => {},
                icon: () => null,
            });
            return ctx.calls;
        };
        const all_calls = paintWithFilter('everything');
        const states_calls = paintWithFilter('states');
        const hands_calls = paintWithFilter('hands');
        const inv_calls = paintWithFilter('inventories');
        expect(all_calls.filter(([n]) => n === 'fillText').length).toBeGreaterThan(0);
        expect(states_calls.filter(([n]) => n === 'fillText').length).toBe(0);
        expect(hands_calls.filter(([n]) => n === 'fillRect').length).toBe(0);
        expect(inv_calls.filter(([n]) => n === 'fillRect').length).toBe(0);
        expect(inv_calls.filter(([n]) => n === 'fillText').length).toBeGreaterThan(0);

        for (const label of ['States', 'Hands', 'Inventories', 'Everything']) {
            fireEvent.click(screen.getByRole('button', { name: label }));
            expect(screen.getByRole('button', { name: label }).getAttribute('aria-pressed')).toBe('true');
        }

        // Open entity panel + Legend -> Escape closes Legend first, second Escape closes panel while keeping Compare active
        const machine_key = cable_picture.keys.get('machine:1')![0];
        clickEntity(cable_picture, machine_key);
        expect(document.querySelector('[data-replay-panel]')).not.toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'Legend' }));
        const dialog = screen.getByRole('dialog', { name: 'Layout replay legend' });
        expect(dialog.textContent).toContain('Working');
        expect(dialog.textContent).toContain('worked out from recorded pickups and drops');

        fireEvent.keyDown(dialog, { key: 'Escape' });
        expect(screen.queryByRole('dialog', { name: 'Layout replay legend' })).toBeNull();
        expect(document.querySelector('[data-replay-panel]')).not.toBeNull();
        expect(document.querySelector('[data-compare-chip]')).not.toBeNull();

        // Escape while focus is on the Clocks rail (permanent listbox) must still close the entity panel first, keeping Compare active
        const clock_option = document.querySelector<HTMLElement>('[role="listbox"] [role="option"]')!;
        expect(clock_option).not.toBeNull();
        act(() => { clock_option.focus(); });
        fireEvent.keyDown(clock_option, { key: 'Escape' });
        expect(document.querySelector('[data-replay-panel]')).toBeNull();
        expect(document.querySelector('[data-compare-chip]')).not.toBeNull();

        // A second Escape on the Clocks rail (panel already closed) now clears Compare
        fireEvent.keyDown(clock_option, { key: 'Escape' });
        expect(document.querySelector('[data-compare-chip]')).toBeNull();

        // With entity panel open AND Compare menu open, moving focus out of the menu (e.g. Shift+Tab to ClockRail)
        // and pressing Escape closes ONLY the Compare menu; a second Escape closes the entity panel.
        clickEntity(cable_picture, machine_key);
        expect(document.querySelector('[data-replay-panel]')).not.toBeNull();
        fireEvent.click(document.querySelector('[data-compare-button]')!);
        expect(screen.getByRole('menu')).toBeDefined();
        act(() => { clock_option.focus(); });
        fireEvent.keyDown(clock_option, { key: 'Escape' });
        expect(screen.queryByRole('menu')).toBeNull();
        expect(document.querySelector('[data-replay-panel]')).not.toBeNull();
        fireEvent.keyDown(clock_option, { key: 'Escape' });
        expect(document.querySelector('[data-replay-panel]')).toBeNull();

        // Re-open Compare and verify Escape on body also closes the entity panel while keeping Compare
        fireEvent.click(document.querySelector('[data-compare-button]')!);
        fireEvent.click(screen.getByRole('menuitem'));
        expect(document.querySelector('[data-compare-chip]')).not.toBeNull();
        clickEntity(cable_picture, machine_key);
        expect(document.querySelector('[data-replay-panel]')).not.toBeNull();
        fireEvent.keyDown(document.body, { key: 'Escape' });
        expect(document.querySelector('[data-replay-panel]')).toBeNull();
        expect(document.querySelector('[data-compare-chip]')).not.toBeNull();

        // Play from the last tick (120) retains 120 on the first frame; Pause keeps 120; elapsed time wraps cleanly
        const slider = screen.getByRole('slider', { name: 'Replay tick slider' });
        fireEvent.keyDown(slider, { key: 'End' });
        expect(document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')?.value).toBe('120');
        clickEntity(cable_picture, machine_key);
        expect(document.querySelector('[data-panel-tick]')?.textContent).toBe('Tick 120');

        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe('120');
        expect(document.querySelector('[data-panel-tick]')?.textContent).toBe('Tick 120');
        act(() => flushFrames(0, 1));
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe('120');
        expect(document.querySelector('[data-panel-tick]')?.textContent).toBe('Tick 120');
        fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
        expect(document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')?.value).toBe('120');

        // Playing past the first frame wraps from 120 into the period (e.g. +500ms at 1x = tick 30)
        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
        act(() => { flushFrames(0, 1); flushFrames(500, 1); });
        expect(document.querySelector('[data-replay-live-tick]')?.textContent).toBe('30');
        expect(document.querySelector('[data-panel-tick]')?.textContent).toBe('Tick 30');
        fireEvent.click(screen.getByRole('button', { name: 'Pause' }));

        // Short-window scrollability on desktop
        expect(getComputedStyle(root).overflowY).toBe('auto');
        unmount();

        // Phone (390px) and narrow desktop (1024px): panel sits below the transport bar
        for (const width of [390, 1024]) {
            pageWidth(width);
            const narrow_view = await openLayoutReplay();
            clickEntity(cable_picture, machine_key);
            const bar = document.querySelector('[data-replay-bar]')!;
            const panel = document.querySelector('[data-replay-panel]')!;
            expect(bar.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING, `width ${width}`).toBeTruthy();
            narrow_view.unmount();
        }
    });

    it('fixes the docked bottom panel height at 1024px, keeps replay keys working after pointer clicks, plays with Space on the picture, and restores focus on panel close', async () => {
        installRealRecordingSpy();

        // 1. At 1024px (md..lg), the docked bottom panel has its own scroll and a window-based height so content changes never resize the stage
        pageWidth(1024);
        const dock_view = await openLayoutReplay();
        const machine_key = cable_picture.keys.get('machine:1')![0];
        clickEntity(cable_picture, machine_key);
        const docked_panel = document.querySelector<HTMLElement>('[data-replay-panel]')!;
        expect(docked_panel.getAttribute('data-replay-panel-variant')).toBe('dock');
        expect(getComputedStyle(docked_panel).overflowY).toBe('auto');
        dock_view.unmount();

        // 2. Desktop: clicking an entity leaves focus on the replay region so Space, arrows, Shift+arrows, and [ / ] work immediately
        pageWidth(1440);
        await openLayoutReplay();
        const root = document.querySelector<HTMLElement>('[data-layout-replay]')!;
        const diagram = document.querySelector<HTMLElement>('[data-layout-replay] [data-route-diagram]')!;
        const surface = document.querySelector<HTMLElement>('[data-layout-replay] [data-route-surface]')!;

        // Simulate browser focus landing on the diagram before a pointer click completes
        act(() => { diagram.focus(); });
        clickEntity(cable_picture, machine_key);
        expect(document.activeElement).toBe(root);

        // Space, ArrowRight, Shift+ArrowRight, and ] work directly on activeElement after a pointer click
        fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
        expect(document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')?.value).toBe('1');
        fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight', shiftKey: true });
        expect(document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')?.value).toBe('16');
        fireEvent.keyDown(document.activeElement!, { key: ' ' });
        expect(screen.getByRole('button', { name: 'Pause' })).toBeDefined();
        fireEvent.keyDown(document.activeElement!, { key: ' ' });
        expect(screen.getByRole('button', { name: 'Play' })).toBeDefined();

        // 3. Closing a pointer-opened panel with its Close button or Escape puts focus on the replay region (never document.body)
        const close_btn = screen.getByRole('button', { name: 'Close entity panel' });
        act(() => { close_btn.focus(); });
        fireEvent.click(close_btn);
        expect(document.querySelector('[data-replay-panel]')).toBeNull();
        expect(document.activeElement).toBe(root);

        clickEntity(cable_picture, machine_key);
        const close_btn2 = screen.getByRole('button', { name: 'Close entity panel' });
        act(() => { close_btn2.focus(); });
        fireEvent.keyDown(close_btn2, { key: 'Escape' });
        expect(document.querySelector('[data-replay-panel]')).toBeNull();
        expect(document.activeElement).toBe(root);

        // 4. Reaching the picture via Tab keeps arrows for entities and Enter for the panel, while Space still plays; closing returns focus to the picture
        act(() => { diagram.focus(); });
        fireEvent.keyDown(diagram, { key: 'PageDown' });
        fireEvent.keyDown(diagram, { key: 'Enter' });
        expect(document.querySelector('[data-replay-panel]')).not.toBeNull();
        // Space on the focused picture plays/pauses instead of toggling selection
        fireEvent.keyDown(diagram, { key: ' ' });
        expect(screen.getByRole('button', { name: 'Pause' })).toBeDefined();
        fireEvent.keyDown(diagram, { key: ' ' });
        expect(screen.getByRole('button', { name: 'Play' })).toBeDefined();

        // Closing a keyboard-opened panel via Close button returns focus to the picture (not document.body)
        const close_btn3 = screen.getByRole('button', { name: 'Close entity panel' });
        act(() => { close_btn3.focus(); });
        fireEvent.click(close_btn3);
        expect(document.querySelector('[data-replay-panel]')).toBeNull();
        expect(document.activeElement).toBe(diagram);

        // Closing a keyboard-opened panel via Escape also returns focus to the picture
        fireEvent.keyDown(diagram, { key: 'Enter' });
        expect(document.querySelector('[data-replay-panel]')).not.toBeNull();
        const close_btn4 = screen.getByRole('button', { name: 'Close entity panel' });
        act(() => { close_btn4.focus(); });
        fireEvent.keyDown(close_btn4, { key: 'Escape' });
        expect(document.querySelector('[data-replay-panel]')).toBeNull();
        expect(document.activeElement).toBe(diagram);

        // Legend documents the picture shortcuts in one short line
        fireEvent.click(screen.getByRole('button', { name: 'Legend' }));
        const legend = screen.getByRole('dialog', { name: 'Layout replay legend' });
        expect(legend.textContent).toMatch(/picture/i);
        expect(legend.textContent).toMatch(/Enter/i);
        void surface;
    });

    it('names the main product on multi-product recipes and renders threshold limits separately from hard capacities', async () => {
        const recSpy = installRealRecordingSpy();
        const rf = buildExampleLayout('rocket-fuel', rocketFuelBlueprint, JSON.parse(rocketFuelAnswers) as ExampleAnswers, factorio_data);
        const rf_picture = buildPictureOf(keptPictureOf({ build: rf.build, read: rf.read }))!;
        const rf_config = rf.read.config;

        // Multi-product machine (jellynut-processing produces jelly + jellynut-seed)
        const multi_machine = rf_config.machines.find(m => m.recipe.name === 'jellynut-processing')!;
        expect(multi_machine).toBeDefined();
        const multi_key = rf_picture.keys.get(`machine:${multi_machine.id}`)![0];

        const view = await openLayoutReplay({ config: rf_config, build_picture: rf_picture });
        const rf_rec = await recSpy.mock.results.at(-1)!.value as engine.TimelineRecording;
        clickEntity(rf_picture, multi_key);
        const panel = document.querySelector('[data-replay-panel]')!;
        // Multi-product recipes name the main product in both Made since tick 0 and Awaiting output room
        expect(panel.textContent).toContain('Made since tick 0 (jelly)');
        expect(panel.textContent).toContain('Awaiting output room (jelly)');

        // Ingredients, fuel, and outputs show count alone plus quiet threshold text (never "a / b")
        const stock_notes = [...panel.querySelectorAll('[data-panel-stock-note]')].map(el => el.textContent);
        expect(stock_notes.some(t => /^inserters stop at \d/.test(t ?? ''))).toBe(true);
        expect(stock_notes.some(t => /^inputs stop at \d/.test(t ?? ''))).toBe(true);
        for (const el of panel.querySelectorAll('[data-panel-stock]')) {
            expect(el.textContent).not.toContain('/');
        }

        // Hand keeps "a / b" when holding items, verified on a real pickup from the page's own recording
        const rf_index = createLayoutReplayIndex(rf_picture, rf_rec, rf_config);
        const pickup = rf_rec.events.find(ev => {
            if (ev.kind !== 'pickup') return false;
            const key = rf_picture.keys.get(ev.entity_id)?.[0];
            if (!key) return false;
            const st = entityStateAt(rf_index, key, ev.tick);
            return st.kind === 'recorded' && (st.hand ?? 0) > 0 && st.hand_limit !== undefined;
        });
        expect(pickup).toBeDefined();
        const ins_key = rf_picture.keys.get(pickup!.entity_id)![0];
        const ins_st = entityStateAt(rf_index, ins_key, pickup!.tick);
        expect(ins_st.kind).toBe('recorded');
        clickEntity(rf_picture, ins_key);
        const tick_input = document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')!;
        fireEvent.change(tick_input, { target: { value: String(pickup!.tick) } });
        fireEvent.keyDown(tick_input, { key: 'Enter' });
        const hand_held = document.querySelector<HTMLElement>('[data-panel-hand-held]')!;
        const hand_empty = document.querySelector<HTMLElement>('[data-panel-hand-empty]')!;
        const hand_count = document.querySelector<HTMLElement>('[data-panel-hand-count]')!;
        expect(hand_held.hidden).toBe(false);
        expect(hand_empty.hidden).toBe(true);
        for (let node: HTMLElement | null = hand_count; node && node !== document.body; node = node.parentElement) {
            expect(node.hidden).toBe(false);
            expect(node.getAttribute('aria-hidden')).not.toBe('true');
            expect(getComputedStyle(node).display).not.toBe('none');
            expect(getComputedStyle(node).visibility).not.toBe('hidden');
        }
        if (ins_st.kind === 'recorded') {
            expect(hand_count.textContent).toBe(`${ins_st.hand} / ${ins_st.hand_limit}`);
        }
        view.unmount();

        // Finite buffer chest keeps "a / b" because its limit is physical chest capacity
        const lds = ldsSample();
        const chest_picture = lds.picture;
        const lds_view = await openLayoutReplay({ config: lds.config, build_picture: chest_picture });
        const chest_rec = await recSpy.mock.results.at(-1)!.value as engine.TimelineRecording;
        const chest_row = chest_rec.entities.find(e => e.type === 'chest' && e.signals.some(s => s.group === 'inventory' && s.limit !== undefined))!;
        expect(chest_row).toBeDefined();
        const chest_key = chest_picture.keys.get(chest_row.id)![0];
        clickEntity(chest_picture, chest_key);
        const chest_stocks = [...document.querySelectorAll('[data-panel-stock]')];
        expect(chest_stocks.length).toBeGreaterThan(0);
        expect(chest_stocks.some(el => el.textContent?.includes('/'))).toBe(true);
        lds_view.unmount();
    });

    it('scrolls the docked panel head and first rows into sight once on open, respects reduced motion, and leaves user and page scroll alone', async () => {
        // Pure geometry decision checks
        expect(dockPanelScrollTop(
            { scroll_top: 0, client_height: 298, scroll_height: 514, top: 464, bottom: 762 },
            { top: 754, bottom: 978, height: 224 },
        )).toBe(152);
        expect(dockPanelScrollTop(
            { scroll_top: 152, client_height: 298, scroll_height: 514, top: 464, bottom: 762 },
            { top: 602, bottom: 826, height: 224 },
        )).toBeNull();
        expect(dockPanelScrollTop(
            { scroll_top: 0, client_height: 520, scroll_height: 514, top: 242, bottom: 762 },
            { top: 538, bottom: 762, height: 224 },
        )).toBeNull();

        installRealRecordingSpy();
        pageWidth(1024, 800);
        let reduced = false;
        const origMatchMedia = window.matchMedia.bind(window);
        const reduced_listeners = new Set<() => void>();
        vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => {
            if (query === '(prefers-reduced-motion: reduce)') {
                return {
                    get matches() { return reduced; },
                    media: query,
                    addEventListener: (_type: string, fn: () => void) => { reduced_listeners.add(fn); },
                    removeEventListener: (_type: string, fn: () => void) => { reduced_listeners.delete(fn); },
                    addListener: () => {},
                    removeListener: () => {},
                    onchange: null,
                    dispatchEvent: () => true,
                } as unknown as MediaQueryList;
            }
            return origMatchMedia(query);
        });
        const windowScrollSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
        const first_key = cable_picture.keys.get('machine:1')![0];
        const second_key = cable_picture.keys.get('inserter:1')![0];
        const view = await openLayoutReplay();

        const root = document.querySelector<HTMLElement>('[data-layout-replay]')!;
        let root_scroll_top = 0;
        let panel_hidden_below = true;
        Object.defineProperty(root, 'clientHeight', { get: () => 298, configurable: true });
        Object.defineProperty(root, 'scrollHeight', { get: () => (document.querySelector('[data-replay-panel]') ? 514 : 298), configurable: true });
        Object.defineProperty(root, 'scrollTop', { get: () => root_scroll_top, set: (v: number) => { root_scroll_top = v; }, configurable: true });
        vi.spyOn(root, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 464, 700, 298));
        const rootScrollSpy = vi.spyOn(root, 'scrollTo').mockImplementation(((arg?: ScrollToOptions | number, y?: number) => {
            root_scroll_top = typeof arg === 'number' ? (y ?? 0) : (arg?.top ?? 0);
        }) as typeof root.scrollTo);

        const origGetRect = HTMLElement.prototype.getBoundingClientRect;
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            if (this.hasAttribute('data-replay-panel')) {
                const top = panel_hidden_below ? 754 - root_scroll_top : 540 - root_scroll_top;
                return new DOMRect(0, top, 700, 224);
            }
            return origGetRect.call(this);
        });

        // 1. Opening the docked panel scrolls once by the smallest amount with smooth behavior
        clickEntity(cable_picture, first_key);
        expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-variant')).toBe('dock');
        expect(rootScrollSpy).toHaveBeenCalledTimes(1);
        expect(rootScrollSpy).toHaveBeenLastCalledWith({ top: 152, behavior: 'smooth' });
        expect(windowScrollSpy).not.toHaveBeenCalled();

        // 2. Playing and switching to another entity while open never re-scroll (even if the user scrolled back up)
        root_scroll_top = 0;
        fireEvent.click(screen.getByRole('button', { name: 'Play' }));
        act(() => flushFrames(200, 4));
        fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
        clickEntity(cable_picture, second_key);
        expect(rootScrollSpy).toHaveBeenCalledTimes(1);
        expect(root_scroll_top).toBe(0);

        // 3. Closing and reopening under prefers-reduced-motion uses behavior: 'auto'
        fireEvent.click(screen.getByRole('button', { name: 'Close entity panel' }));
        act(() => {
            reduced = true;
            for (const fn of reduced_listeners) fn();
        });
        clickEntity(cable_picture, first_key);
        expect(rootScrollSpy).toHaveBeenCalledTimes(2);
        expect(rootScrollSpy).toHaveBeenLastCalledWith({ top: 152, behavior: 'auto' });

        // 4. Reopening when already in sight does not scroll
        fireEvent.click(screen.getByRole('button', { name: 'Close entity panel' }));
        root_scroll_top = 0;
        panel_hidden_below = false;
        clickEntity(cable_picture, first_key);
        expect(rootScrollSpy).toHaveBeenCalledTimes(2);

        // 5. Phone width never scrolls the outer page or replay container
        fireEvent.click(screen.getByRole('button', { name: 'Close entity panel' }));
        panel_hidden_below = true;
        act(() => {
            reduced = false;
            for (const fn of reduced_listeners) fn();
        });
        pageWidth(390, 844);
        clickEntity(cable_picture, first_key);
        expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-variant')).toBe('phone');
        expect(rootScrollSpy).toHaveBeenCalledTimes(2);
        expect(windowScrollSpy).not.toHaveBeenCalled();
        view.unmount();
    });

    it('keeps canvas, selection and tick in place for full screen, layers Escape, hides background, and restores page scroll on every exit', async () => {
        installRealRecordingSpy();
        pageWidth(1440, 900);
        const clock_a = clockOf({ id: 'fs-a' });
        const clock_b = clockOf({ id: 'fs-b' });
        const view = await openLayoutReplay({ alternatives: [clock_a, clock_b] });

        fireEvent.click(screen.getByRole('button', { name: 'Compare…' }));
        fireEvent.click(screen.getByRole('menuitem'));
        const machine_key = cable_picture.keys.get('machine:1')![0];
        clickEntity(cable_picture, machine_key);
        const tickInput = () => document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')!;
        fireEvent.change(tickInput(), { target: { value: '42' } });
        fireEvent.keyDown(tickInput(), { key: 'Enter' });

        const canvas_before = document.querySelector('[data-layout-replay] [data-route-surface] canvas');
        const transport = document.querySelector<HTMLElement>('[data-transport]')!;

        // Enter full screen in place without remounting the canvas or losing selection/tick
        fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
        const root = document.querySelector<HTMLElement>('[data-layout-replay]')!;
        expect(root.hasAttribute('data-replay-fullscreen')).toBe(true);
        expect(root.getAttribute('role')).toBe('dialog');
        expect(root.getAttribute('aria-modal')).toBe('true');
        expect(document.querySelector('[data-layout-replay] [data-route-surface] canvas')).toBe(canvas_before);
        expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(machine_key);
        expect(tickInput().value).toBe('42');
        expect(document.documentElement.style.overflow).toBe('hidden');
        expect(transport.inert).toBe(true);
        expect(transport.getAttribute('aria-hidden')).toBe('true');

        // Escape order: 1) Legend dialog, 2) entity panel, 3) full screen; outside full screen Escape stops comparing
        fireEvent.click(screen.getByRole('button', { name: 'Legend' }));
        const legend = screen.getByRole('dialog', { name: 'Layout replay legend' });
        fireEvent.keyDown(legend, { key: 'Escape' });
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Layout replay legend' })).toBeNull());
        expect(document.querySelector('[data-replay-panel]')).not.toBeNull();
        expect(root.hasAttribute('data-replay-fullscreen')).toBe(true);

        fireEvent.keyDown(root, { key: 'Escape' });
        expect(document.querySelector('[data-replay-panel]')).toBeNull();
        expect(root.hasAttribute('data-replay-fullscreen')).toBe(true);
        expect(document.documentElement.style.overflow).toBe('hidden');

        fireEvent.keyDown(root, { key: 'Escape' });
        expect(root.hasAttribute('data-replay-fullscreen')).toBe(false);
        expect(document.documentElement.style.overflow).toBe('');
        expect(transport.inert).toBe(false);
        expect(transport.getAttribute('aria-hidden')).toBeNull();
        expect(document.querySelector('[data-compare-chip]')).not.toBeNull();

        fireEvent.keyDown(root, { key: 'Escape' });
        expect(document.querySelector('[data-compare-chip]')).toBeNull();

        // Phone width keeps full screen button reachable and restores scroll on exit
        pageWidth(390, 844);
        fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
        expect(root.hasAttribute('data-replay-fullscreen')).toBe(true);
        expect(document.documentElement.style.overflow).toBe('hidden');
        fireEvent.click(screen.getByRole('button', { name: 'Exit full screen' }));
        expect(root.hasAttribute('data-replay-fullscreen')).toBe(false);
        expect(document.documentElement.style.overflow).toBe('');

        // Leaving Results (active=false) ends full screen and restores page scroll
        pageWidth(1440, 900);
        fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
        expect(document.documentElement.style.overflow).toBe('hidden');
        view.rerender(<TimingResults active={false} alternatives={[clock_a, clock_b]} selected_index={0} onSelect={() => {}}
            recommended_index={0} config={cable_config} build_picture={cable_picture} running={false} details={null} search={null} pending={[]} />);
        expect(root.hasAttribute('data-replay-fullscreen')).toBe(false);
        expect(document.documentElement.style.overflow).toBe('');

        // Starting a new run (running=true) ends full screen and restores page scroll
        view.rerender(<TimingResults active alternatives={[clock_a, clock_b]} selected_index={0} onSelect={() => {}}
            recommended_index={0} config={cable_config} build_picture={cable_picture} running={false} details={null} search={null} pending={[]} />);
        fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
        expect(document.documentElement.style.overflow).toBe('hidden');
        view.rerender(<TimingResults active alternatives={[clock_a, clock_b]} selected_index={0} onSelect={() => {}}
            recommended_index={0} config={cable_config} build_picture={cable_picture} running details={null} search={null} pending={[]} />);
        expect(root.hasAttribute('data-replay-fullscreen')).toBe(false);
        expect(document.documentElement.style.overflow).toBe('');

        // Build change (new build_picture) ends full screen and restores page scroll
        view.rerender(<TimingResults active alternatives={[clock_a, clock_b]} selected_index={0} onSelect={() => {}}
            recommended_index={0} config={cable_config} build_picture={cable_picture} running={false} details={null} search={null} pending={[]} />);
        fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
        expect(document.documentElement.style.overflow).toBe('hidden');
        const other_picture = { ...cable_picture };
        view.rerender(<TimingResults active alternatives={[clock_a, clock_b]} selected_index={0} onSelect={() => {}}
            recommended_index={0} config={cable_config} build_picture={other_picture} running={false} details={null} search={null} pending={[]} />);
        expect(root.hasAttribute('data-replay-fullscreen')).toBe(false);
        expect(document.documentElement.style.overflow).toBe('');

        // Unmounting while in full screen restores page scroll
        fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
        expect(document.documentElement.style.overflow).toBe('hidden');
        view.unmount();
        expect(document.documentElement.style.overflow).toBe('');
    });

    it('keeps the replay room reserved in the page while full screen is active and releases it on every exit', async () => {
        installRealRecordingSpy();
        pageWidth(390, 844);
        const clock_a = clockOf({ id: 'fs-room' });
        const view = await openLayoutReplay({ alternatives: [clock_a] });

        const root = document.querySelector<HTMLElement>('[data-layout-replay]')!;
        const host = root.parentElement!;
        vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(
            { x: 0, y: 175, width: 374, height: 607, top: 175, right: 374, bottom: 782, left: 0, toJSON: () => ({}) } as DOMRect,
        );

        expect(host.style.display).toBe('contents');
        expect(host.style.height).toBe('');

        // Button enter / exit
        fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
        expect(host.style.display).toBe('block');
        expect(host.style.height).toBe('607px');
        fireEvent.click(screen.getByRole('button', { name: 'Exit full screen' }));
        expect(host.style.display).toBe('contents');
        expect(host.style.height).toBe('');

        // Escape exit
        fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
        expect(host.style.height).toBe('607px');
        fireEvent.keyDown(root, { key: 'Escape' });
        expect(host.style.display).toBe('contents');
        expect(host.style.height).toBe('');

        // New run exit
        fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
        expect(host.style.height).toBe('607px');
        view.rerender(<TimingResults active alternatives={[clock_a]} selected_index={0} onSelect={() => {}}
            recommended_index={0} config={cable_config} build_picture={cable_picture} running details={null} search={null} pending={[]} />);
        expect(host.style.display).toBe('contents');
        expect(host.style.height).toBe('');

        // Build change exit
        view.rerender(<TimingResults active alternatives={[clock_a]} selected_index={0} onSelect={() => {}}
            recommended_index={0} config={cable_config} build_picture={cable_picture} running={false} details={null} search={null} pending={[]} />);
        fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
        expect(host.style.height).toBe('607px');
        const other_picture = { ...cable_picture };
        view.rerender(<TimingResults active alternatives={[clock_a]} selected_index={0} onSelect={() => {}}
            recommended_index={0} config={cable_config} build_picture={other_picture} running={false} details={null} search={null} pending={[]} />);
        expect(host.style.display).toBe('contents');
        expect(host.style.height).toBe('');

        view.unmount();
    });

    it('moves an active message into full screen and back to the header without re-announcing or restarting its timer', async () => {
        installRealRecordingSpy();
        pageWidth(390, 844);
        const clock_a = clockOf({ id: 'fs-msg-handoff' });
        let notifyFn!: ReturnType<typeof useNotify>;
        function Trigger() {
            notifyFn = useNotify();
            return null;
        }
        const view = show(
            <MessageProvider>
                <Trigger />
                <div data-test-header=""><MessageSlot active /></div>
                <TimingResults active alternatives={[clock_a]} selected_index={0} onSelect={() => {}}
                    recommended_index={0} config={cable_config} build_picture={cable_picture} running={false} details={null} search={null} pending={[]} />
                <MessageHost />
            </MessageProvider>,
        );
        fireEvent.click(screen.getByRole('button', { name: 'Layout replay' }));
        await waitFor(() => expect(document.querySelector('[data-replay-fullscreen-button]')).not.toBeNull());

        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const header_slot = document.querySelector<HTMLElement>('[data-test-header]')!;
        const announcer = () => document.querySelector<HTMLElement>(`[${ANNOUNCER_ATTRIBUTE}]`)!;

        act(() => { notifyFn({ text: 'Copied blueprint.', severity: 'info' }); });
        expect(header_slot.querySelector('[data-message]')?.textContent).toContain('Copied blueprint.');
        expect(announcer().textContent).toBe('Copied blueprint.');
        const first_span = announcer().firstElementChild;
        expect(first_span).not.toBeNull();

        // Advance 4 s of the 6 s duration, then enter full screen: moves in without re-announcing
        act(() => { vi.advanceTimersByTime(4000); });
        fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
        const full_root = document.querySelector<HTMLElement>('[data-replay-fullscreen]')!;
        expect(header_slot.querySelector('[data-message]')).toBeNull();
        expect(full_root.querySelector('[data-message]')?.textContent).toContain('Copied blueprint.');
        expect(announcer().firstElementChild).toBe(first_span);

        // Still visible at 5 s, then moves back to header on exit without re-announcing
        act(() => { vi.advanceTimersByTime(1000); });
        expect(full_root.querySelector('[data-message]')?.textContent).toContain('Copied blueprint.');
        fireEvent.click(screen.getByRole('button', { name: 'Exit full screen' }));
        expect(header_slot.querySelector('[data-message]')?.textContent).toContain('Copied blueprint.');
        expect(document.querySelector('[data-layout-replay] [data-message]')).toBeNull();
        expect(announcer().firstElementChild).toBe(first_span);

        // Expires right at 6 s total (1 s later) — timer never started anew
        act(() => { vi.advanceTimersByTime(1000); });
        expect(document.querySelector('[data-message]')).toBeNull();
        view.unmount();
    });

    it('shows a message raised during full screen inside full screen and keeps Escape order intact', async () => {
        installRealRecordingSpy();
        pageWidth(390, 844);
        const clock_a = clockOf({ id: 'fs-msg-escape' });
        let notifyFn!: ReturnType<typeof useNotify>;
        function Trigger() {
            notifyFn = useNotify();
            return null;
        }
        const view = show(
            <MessageProvider>
                <Trigger />
                <div data-test-header=""><MessageSlot active /></div>
                <TimingResults active alternatives={[clock_a]} selected_index={0} onSelect={() => {}}
                    recommended_index={0} config={cable_config} build_picture={cable_picture} running={false} details={null} search={null} pending={[]} />
                <MessageHost />
            </MessageProvider>,
        );
        fireEvent.click(screen.getByRole('button', { name: 'Layout replay' }));
        await waitFor(() => expect(document.querySelector('[data-replay-fullscreen-button]')).not.toBeNull());

        const header_slot = document.querySelector<HTMLElement>('[data-test-header]')!;
        const root = document.querySelector<HTMLElement>('[data-layout-replay]')!;
        fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));

        const onUndo = vi.fn();
        act(() => {
            notifyFn({ text: 'Opened Copper cable.', severity: 'info', duration_ms: null, action: { label: 'Undo', onClick: onUndo } });
        });
        expect(header_slot.querySelector('[data-message]')).toBeNull();
        expect(root.querySelector('[data-message]')?.textContent).toContain('Opened Copper cable.');

        // Escape closes Legend -> entity panel -> full screen, leaving the Undo message intact until back in header
        const machine_key = cable_picture.keys.get('machine:1')![0];
        clickEntity(cable_picture, machine_key);
        fireEvent.click(screen.getByRole('button', { name: 'Legend' }));
        const legend = screen.getByRole('dialog', { name: 'Layout replay legend' });

        fireEvent.keyDown(legend, { key: 'Escape' });
        await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Layout replay legend' })).toBeNull());
        expect(root.hasAttribute('data-replay-fullscreen')).toBe(true);
        expect(document.querySelector('[data-replay-panel]')).not.toBeNull();
        expect(root.querySelector('[data-message]')?.textContent).toContain('Opened Copper cable.');

        fireEvent.keyDown(root, { key: 'Escape' });
        expect(document.querySelector('[data-replay-panel]')).toBeNull();
        expect(root.hasAttribute('data-replay-fullscreen')).toBe(true);
        expect(root.querySelector('[data-message]')?.textContent).toContain('Opened Copper cable.');

        fireEvent.keyDown(root, { key: 'Escape' });
        expect(root.hasAttribute('data-replay-fullscreen')).toBe(false);
        expect(header_slot.querySelector('[data-message]')?.textContent).toContain('Opened Copper cable.');
        expect(onUndo).not.toHaveBeenCalled();
        view.unmount();
    });

    describe('the view in full screen', () => {
        const PAGE = { width: 900, height: 500 }, FULL = { width: 1100, height: 760 };
        const key = cable_picture.keys.get('machine:1')![0];
        const { rect } = cable_picture.scene.by_key.get(key)!;

        /** The page with a selected and zoomed machine. As in a browser, an observer reports when the page is laid out: each new size, and once after it starts. */
        async function openZoomed() {
            const observers = new Set<{ run: (entries: unknown[]) => void; seen: Map<Element, unknown> }>();
            vi.stubGlobal('ResizeObserver', class {
                own: { run: (entries: unknown[]) => void; seen: Map<Element, unknown> };
                constructor(run: (entries: unknown[]) => void) { this.own = { run, seen: new Map() }; observers.add(this.own); }
                observe(target: Element) { this.own.seen.set(target, null); }
                unobserve(target: Element) { this.own.seen.delete(target); }
                disconnect() { observers.delete(this.own); }
            });
            let size = PAGE;
            const layOut = (next: typeof PAGE) => {
                size = next;
                act(() => {
                    for (const { run, seen } of [...observers]) {
                        const entries = [...seen].filter(([, last]) => last !== next).map(([target]) => ({ target, contentRect: next }));
                        for (const { target } of entries) seen.set(target, next);
                        if (entries.length > 0) run(entries);
                    }
                });
            };
            installRealRecordingSpy();
            await openLayoutReplay();
            layOut(PAGE);
            const surface = document.querySelector<HTMLElement>('[data-layout-replay] [data-route-surface]')!;
            const drag = (dx: number, dy: number) => {
                fireEvent.pointerDown(surface, { clientX: 400, clientY: 300, button: 1, pointerId: 1 });
                fireEvent.pointerMove(surface, { clientX: 400 + dx, clientY: 300 + dy, button: 1, pointerId: 1 });
                fireEvent.pointerUp(surface, { clientX: 400 + dx, clientY: 300 + dy, button: 1, pointerId: 1 });
            };
            /** What the outline of the machine tells of the camera: its box on the stage, and the centre of the view in tiles with the scale */
            const look = () => {
                const marks = document.querySelector<HTMLCanvasElement>('[data-layout-replay] [data-picture-marks]')!;
                const [x, y, width, height] = contexts.get(marks)!.calls.filter(([name]) => name === 'rect').at(-1)![1] as number[];
                const scale = (width - 2) / (rect.max_x - rect.min_x);
                return {
                    bottom: y + height,
                    shows: x + width > 0 && x < size.width && y + height > 0 && y < size.height,
                    whole: x >= 0 && x + width <= size.width && y >= 0 && y + height <= size.height,
                    view: [rect.min_x + (size.width / 2 - x - 1) / scale, rect.min_y + (size.height / 2 - y - 1) / scale, scale].map(value => value.toFixed(3)),
                };
            };
            const fit = routeFitOf(cable_picture.scene.bounds, PAGE)!.camera;
            const scale = fit.zoom * LAYOUT_TILE_PX;
            const at = { clientX: (rect.min_x + rect.max_x) / 2 * scale + fit.x, clientY: (rect.min_y + rect.max_y) / 2 * scale + fit.y, button: 0, pointerId: 1 };
            fireEvent.pointerDown(surface, at);
            fireEvent.pointerUp(surface, at);
            expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(key);
            fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
            const toggle = (name: 'Full screen' | 'Exit full screen', next: typeof PAGE) => {
                fireEvent.click(screen.getByRole('button', { name }));
                layOut(next);
            };
            return { layOut, drag, look, toggle };
        }

        it('keeps centre and zoom when full screen is entered with the selected entity moved out of view, and when it is left again', async () => {
            const { drag, look, toggle } = await openZoomed();
            drag(0, -look().bottom - 20);
            const on_page = look();
            expect(on_page.shows).toBe(false);
            toggle('Full screen', FULL);
            expect(look().view).toEqual(on_page.view);
            // also where the larger stage shows a part of it
            expect(look().shows).toBe(true);
            toggle('Exit full screen', PAGE);
            expect(look().view).toEqual(on_page.view);
        });

        it('keeps centre and zoom when full screen is left with the selected entity moved out of view there, and frames it again on an ordinary resize', async () => {
            const { layOut, drag, look, toggle } = await openZoomed();
            toggle('Full screen', FULL);
            drag(300, -2000);
            const in_full_screen = look();
            expect(in_full_screen.shows).toBe(false);
            toggle('Exit full screen', PAGE);
            expect(look().view).toEqual(in_full_screen.view);

            // full screen that leaves the size as it was holds nothing back from a later resize
            toggle('Full screen', PAGE);
            toggle('Exit full screen', PAGE);
            expect(look().view).toEqual(in_full_screen.view);
            layOut({ ...PAGE, width: 700 });
            expect(look().whole).toBe(true);
        });

        it('keeps the selected entity in view both ways when it was in view', async () => {
            const { drag, look, toggle } = await openZoomed();
            toggle('Full screen', FULL);
            expect(look().whole).toBe(true);
            // at the left edge of the large stage, which the small one cuts off round the same centre
            const before = look();
            const [centre_x, , scale] = before.view.map(Number);
            drag((centre_x - rect.min_x) * scale - FULL.width / 2 + 30, 0);
            expect(look().whole).toBe(true);
            toggle('Exit full screen', PAGE);
            expect(look().whole).toBe(true);
            expect(look().view[2]).toBe(before.view[2]);
            toggle('Full screen', FULL);
            expect(look().whole).toBe(true);
        });
    });

    describe('double click opening the docked panel', () => {
        const screenPointOf = (picture: BuildPicture, key: string, size: { width: number; height: number }) => {
            const item = picture.scene.by_key.get(key)!;
            const fit = routeFitOf(picture.scene.bounds, size)!;
            const scale = fit.camera.zoom * LAYOUT_TILE_PX;
            return {
                x: ((item.rect.min_x + item.rect.max_x) / 2) * scale + fit.camera.x,
                y: ((item.rect.min_y + item.rect.max_y) / 2) * scale + fit.camera.y,
            };
        };

        const entityAtScreenPoint = (picture: BuildPicture, pt: { x: number; y: number }, size: { width: number; height: number }) => {
            const fit = routeFitOf(picture.scene.bounds, size)!;
            const scale = fit.camera.zoom * LAYOUT_TILE_PX;
            const tile = { x: (pt.x - fit.camera.x) / scale, y: (pt.y - fit.camera.y) / scale };
            return queryRouteScene(picture.scene, {
                min_x: tile.x - 1e-6, min_y: tile.y - 1e-6, max_x: tile.x + 1e-6, max_y: tile.y + 1e-6,
            }).items.at(-1)?.key ?? null;
        };

        /** Fires the browser mouse click sequence: pointerdown -> mousedown -> pointerup -> mouseup -> click. */
        const mouseClick = (target: Element, at: { x: number; y: number }, detail: number, pointer_detail = 0) => {
            const point = { clientX: at.x, clientY: at.y };
            fireEvent.pointerDown(target, { ...point, button: 0, pointerId: 1, pointerType: 'mouse', detail: pointer_detail });
            fireEvent.mouseDown(target, { ...point, button: 0, detail });
            fireEvent.pointerUp(target, { ...point, button: 0, pointerId: 1, pointerType: 'mouse', detail: pointer_detail });
            fireEvent.mouseUp(target, { ...point, button: 0, detail });
            fireEvent.click(target, { ...point, button: 0, detail });
        };

        /** Fires a touch tap: pointerdown -> pointerup, then compatibility mousedown -> mouseup -> click. */
        const touchTap = (down_target: Element, compat_target: Element, at: { x: number; y: number }, detail: number) => {
            const point = { clientX: at.x, clientY: at.y };
            fireEvent.pointerDown(down_target, { ...point, button: 0, pointerId: 2, pointerType: 'touch', detail: 0 });
            fireEvent.pointerUp(down_target, { ...point, button: 0, pointerId: 2, pointerType: 'touch', detail: 0 });
            fireEvent.mouseDown(compat_target, { ...point, button: 0, detail });
            fireEvent.mouseUp(compat_target, { ...point, button: 0, detail });
            fireEvent.click(compat_target, { ...point, button: 0, detail });
        };

        it('keeps the first-clicked entity when opening the docked panel scrolls another entity under the pointer', async () => {
            installRealRecordingSpy();
            const first_key = cable_picture.keys.get('machine:1')![0];

            pageWidth(1024, 800);
            const scroll_size = { width: 700, height: 500 };
            stage_initial_size = scroll_size;
            const first_pt = screenPointOf(cable_picture, first_key, scroll_size);
            const other_item = cable_picture.scene.items.find(item => {
                if (item.key === first_key) return false;
                const pt = screenPointOf(cable_picture, item.key, scroll_size);
                return Math.abs(pt.x - first_pt.x) < 12 && Math.abs(pt.y - first_pt.y) >= 24;
            }) ?? cable_picture.scene.items.find(item => item.key !== first_key)!;
            const other_pt = screenPointOf(cable_picture, other_item.key, scroll_size);
            const shift_x = other_pt.x - first_pt.x;
            const shift_y = other_pt.y - first_pt.y;
            expect(entityAtScreenPoint(cable_picture, { x: first_pt.x + shift_x, y: first_pt.y + shift_y }, scroll_size)).toBe(other_item.key);

            const view = await openLayoutReplay();
            const root = document.querySelector<HTMLElement>('[data-layout-replay]')!;
            const surface = document.querySelector<HTMLElement>('[data-layout-replay] [data-route-surface]')!;
            let scrolled = false;
            Object.defineProperty(root, 'clientHeight', { get: () => 298, configurable: true });
            Object.defineProperty(root, 'scrollHeight', { get: () => (document.querySelector('[data-replay-panel]') ? 514 : 298), configurable: true });
            vi.spyOn(root, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 464, 700, 298));
            vi.spyOn(root, 'scrollTo').mockImplementation(() => { scrolled = true; });
            const origGetRect = HTMLElement.prototype.getBoundingClientRect;
            vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
                if (this.hasAttribute('data-replay-panel')) return new DOMRect(0, scrolled ? 540 : 754, 700, 224);
                if (this === surface) return new DOMRect(scrolled ? -shift_x : 0, scrolled ? -shift_y : 0, scroll_size.width, scroll_size.height);
                return origGetRect.call(this);
            });

            // Click 1 opens the docked panel on first_key and triggers scroll; Click 2 (Chromium detail=2, pointer detail=0) hits other_item's coordinates.
            mouseClick(surface, first_pt, 1, 0);
            expect(scrolled).toBe(true);
            expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(first_key);

            mouseClick(surface, first_pt, 2, 0);
            expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(first_key);
            // Triple click and WebKit pointer detail=2 also stay on first_key.
            mouseClick(surface, first_pt, 3, 0);
            expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(first_key);
            mouseClick(surface, first_pt, 2, 2);
            expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(first_key);
            view.unmount();
        });

        it('keeps the first-clicked entity when opening the docked panel shrinks the stage without scrolling', async () => {
            installRealRecordingSpy();
            pageWidth(1024, 900);
            const tall_size = { width: 700, height: 640 };
            const short_size = { width: 700, height: 380 };
            const shrink_pair = cable_picture.scene.items.map(item => {
                const pt = screenPointOf(cable_picture, item.key, tall_size);
                const after_key = entityAtScreenPoint(cable_picture, pt, short_size);
                return after_key !== null && after_key !== item.key ? { key: item.key, after_key, pt } : null;
            }).find((entry): entry is NonNullable<typeof entry> => entry !== null);
            expect(shrink_pair).toBeDefined();

            stage_initial_size = tall_size;
            const view = await openLayoutReplay();
            const surface = document.querySelector<HTMLElement>('[data-layout-replay] [data-route-surface]')!;
            mouseClick(surface, shrink_pair!.pt, 1, 0);
            expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(shrink_pair!.key);

            act(() => emitResize(short_size.width, short_size.height));
            mouseClick(surface, shrink_pair!.pt, 2, 0);
            expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(shrink_pair!.key);
            view.unmount();
        });

        it('keeps the panel open and tick unchanged when opening the docked panel moves the close button or tick slider under the pointer', async () => {
            installRealRecordingSpy();
            const first_key = cable_picture.keys.get('machine:1')![0];
            pageWidth(1024, 800);
            stage_initial_size = { width: 900, height: 600 };
            const view = await openLayoutReplay();
            const surface = document.querySelector<HTMLElement>('[data-layout-replay] [data-route-surface]')!;
            const pt = screenPointOf(cable_picture, first_key, { width: 900, height: 600 });
            mouseClick(surface, pt, 1, 0);
            expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(first_key);

            const close_btn = screen.getByRole('button', { name: 'Close entity panel' });
            mouseClick(close_btn, pt, 2, 0);
            expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(first_key);

            const slider = screen.getByRole('slider', { name: 'Replay tick slider' });
            vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 120, 18));
            mouseClick(slider, { x: 60, y: 9 }, 2, 0);
            expect(slider.getAttribute('aria-valuenow')).toBe('0');
            expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(first_key);
            view.unmount();
        });

        it('keeps quick clicks elsewhere, slow clicks, touch, keyboard, and non-opening double clicks working as before', async () => {
            installRealRecordingSpy();
            pageWidth(1024, 800);
            const size = { width: 900, height: 600 };
            stage_initial_size = size;
            const first_key = cable_picture.keys.get('machine:1')![0];
            const second_key = cable_picture.keys.get('inserter:1')![0];
            const first_pt = screenPointOf(cable_picture, first_key, size);
            const second_pt = screenPointOf(cable_picture, second_key, size);

            const view = await openLayoutReplay();
            const surface = document.querySelector<HTMLElement>('[data-layout-replay] [data-route-surface]')!;
            const diagram = document.querySelector<HTMLElement>('[data-layout-replay] [data-route-diagram]')!;
            const step_next = screen.getByRole('button', { name: 'Step forward one tick' });
            const tickInput = () => document.querySelector<HTMLInputElement>('[data-layout-replay] [data-tick-input]')!;

            // 1. Double-clicking a control when the panel stays closed runs both clicks.
            mouseClick(step_next, { x: 100, y: 100 }, 1, 0);
            mouseClick(step_next, { x: 100, y: 100 }, 2, 0);
            expect(tickInput().value).toBe('2');

            // 2. After opening the panel (and even after a blocked double click), a quick click elsewhere (detail=1) works immediately.
            mouseClick(surface, first_pt, 1, 0);
            expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(first_key);
            mouseClick(surface, first_pt, 2, 0);
            expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(first_key);

            mouseClick(surface, second_pt, 1, 0);
            expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(second_key);

            // 3. Double-clicking a control while the panel is already open runs both clicks.
            mouseClick(step_next, { x: 100, y: 100 }, 1, 0);
            mouseClick(step_next, { x: 100, y: 100 }, 2, 0);
            expect(tickInput().value).toBe('4');

            // 4. Two slow clicks at one place (both detail=1): second click closes the panel.
            mouseClick(screen.getByRole('button', { name: 'Close entity panel' }), first_pt, 1, 0);
            expect(document.querySelector('[data-replay-panel]')).toBeNull();
            mouseClick(surface, first_pt, 1, 0);
            expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(first_key);
            mouseClick(screen.getByRole('button', { name: 'Close entity panel' }), first_pt, 1, 0);
            expect(document.querySelector('[data-replay-panel]')).toBeNull();

            // 5. Touch: tap 1 opens on pointerup before compatibility mousedown(d=1), so tap 2 acts as in master.
            touchTap(surface, surface, first_pt, 1);
            expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(first_key);
            touchTap(surface, surface, second_pt, 2);
            expect(document.querySelector('[data-replay-panel]')?.getAttribute('data-replay-panel-entity')).toBe(second_key);
            const close_touch = screen.getByRole('button', { name: 'Close entity panel' });
            touchTap(close_touch, close_touch, first_pt, 2);
            expect(document.querySelector('[data-replay-panel]')).toBeNull();

            // 6. Keyboard: Enter on picture opens panel; Enter/Space on Close button (click detail=0) closes it.
            act(() => { diagram.focus(); });
            fireEvent.keyDown(diagram, { key: 'PageDown' });
            fireEvent.keyDown(diagram, { key: 'Enter' });
            expect(document.querySelector('[data-replay-panel]')).not.toBeNull();
            fireEvent.click(screen.getByRole('button', { name: 'Close entity panel' }), { detail: 0 });
            expect(document.querySelector('[data-replay-panel]')).toBeNull();

            // 7. Single mouse click on the replay tick slider still seeks normally.
            const slider = screen.getByRole('slider', { name: 'Replay tick slider' });
            vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 120, 18));
            mouseClick(slider, { x: 60, y: 9 }, 1, 0);
            expect(slider.getAttribute('aria-valuenow')).toBe('60');
            view.unmount();
        });
    });
});
