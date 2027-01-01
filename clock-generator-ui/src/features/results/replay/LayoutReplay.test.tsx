// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import * as engine from 'clock-generator/browser';
import { installRunBackend, type RecordTimelineRequest } from 'clock-generator/browser';
import chemicalScaffold from 'clock-generator/resources/config-samples/science/chemical/chemical-240-shared-foundry.scaffold?raw';
import allResearch from 'clock-generator/test-data/import/parts/all-research.json';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installBrowserSimulatorForTests } from '@/test/browserSimulator';
import { AUTOMATION_240, viewOf } from '@/test/checkedLanesFixtures';
import { pageWidth, show } from '@/test/fixtures';
import { cableLayout } from '@/test/layoutBuild';
import { recordingContext } from '@/test/routeScenes';
import { buildPictureOf, keptPictureOf } from '@/utils/layoutBuildPicture';
import * as client from '@/worker/timelineClient';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import { TimingResults } from '../timing/TimingResults';
import { createLayoutReplayIndex, entityStateAt } from './replayState';

installBrowserSimulatorForTests(installRunBackend);

const { build: cableBuild, factorio_data, text: cable_text, inputs: cable_inputs } = cableLayout(engine);
engine.FactorioDataService.initialize(factorio_data);

const cable_build = cableBuild();
const cable_read = engine.readLayoutBuild(cable_build, factorio_data);
if (cable_read.kind !== 'read' || cable_read.status !== 'ready') throw new Error(cable_read.kind);
const cable_config = cable_read.config;
const cable_picture = buildPictureOf(keptPictureOf({ build: cable_build, read: cable_read }))!;

function chemicalSample() {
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
}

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
    vi.spyOn(performance, 'now').mockImplementation(() => raf_now);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
        const context = contexts.get(this) ?? recordingContext();
        contexts.set(this, context);
        return context as never;
    });
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { raf_queue.push(cb); return raf_queue.length; });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    vi.stubGlobal('ResizeObserver', class {
        constructor(callback: (entries: unknown[]) => void) { callback([{ contentRect: { width: 900, height: 600 } }]); }
        observe() {}
        disconnect() {}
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
        const chem = chemicalSample();
        const first_machine = chem.build.entities.find(e => e.kind === 'machine')!;
        const sectioned_build: engine.LayoutBuild = { ...chem.build, section: { entities: [first_machine.entity_number] } };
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

        // Switch between non-replay views (Windows -> Activity -> Flow replay) -> stays playing and keeps tick
        fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
        expect(document.querySelector('[data-play]')?.textContent).toBe('Pause');
        expect(document.querySelector('[data-on-now]')?.textContent).toContain('On at tick 30');

        fireEvent.click(screen.getByRole('button', { name: 'Flow replay' }));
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
            fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Replay speed' }));
            fireEvent.click(screen.getByRole('option', { name: speed }));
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
});
