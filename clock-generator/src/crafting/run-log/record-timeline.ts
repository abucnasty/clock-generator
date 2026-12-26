import { Config } from "../../config";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { normalizePickupCaptureConfig } from "../../config/pickup-capture";
import { EntityId } from "../../entities";
import { OpenRange } from "../../data-types";
import { Logger } from "../../common/logger";
import { SerializableClockWindows } from "../clock/clock";
import { windowMap } from "../installation";
import { SIMULATION_BUDGET_TICKS } from "../plan/clock-window-cycle-limit";
import { runBuild } from "../plan/unclocked-run-build";
import { SerializableInserterClock } from "../plan/unclocked-run-types";
import { runClockOnBuild } from "../trial/trial-core";
import { TimelineRecording } from "./timeline-recording";
import { InserterClock } from "../sequence/unplanned-inserter-clock";

export interface RecordTimelineRequest {
    config: Config;
    mode: "clock" | "plan";
    window_cycle_ticks: number;
    terminal_swing_count: number;
    windows: SerializableClockWindows;
    inserter_clocks?: Record<string, SerializableInserterClock>;
    /**
     * Window cycles the clock runs from the judged start before the recorded one (mode "clock"): the clock's first judged tick
     * in window cycles, `as_built.first_judged_tick`, so that the recording shows a settled window cycle. Absent: the first window cycle
     * after the warm-up.
     */
    settle_window_cycles?: number;
    /**
     * Ticks the clock runs from the judged start before the recorded window cycle (mode "clock"), the warm-up included: the tick
     * the long run judged the build from, `as_built.clock_tick_at_first_judged`, where the check names one (the new
     * dispatch). Takes precedence over `settle_window_cycles`.
     */
    settle_ticks?: number;
}

/** Replay the saved build, never the form being edited. This is independent of generation and its assessment. */
export function recordSimulationTimeline(request: RecordTimelineRequest): TimelineRecording {
    if (!Number.isFinite(request.window_cycle_ticks) || request.window_cycle_ticks <= 0 || request.window_cycle_ticks >= SIMULATION_BUDGET_TICKS) {
        throw new Error("This window cycle time cannot be recorded safely.");
    }
    if (request.mode === "clock" && request.settle_ticks !== undefined
        && (!Number.isInteger(request.settle_ticks) || request.settle_ticks < 0
            || request.settle_ticks > request.window_cycle_ticks * Math.floor((SIMULATION_BUDGET_TICKS - 1) / request.window_cycle_ticks))) {
        throw new Error("This window cycle time cannot be recorded safely.");
    }
    // the build that was clocked: outside supply has no window and is not run (outside-supply.ts)
    // a saved result keeps the build as the version that made it wrote it
    const clocked = withoutOutsideSupply(normalizePickupCaptureConfig(request.config) as Config);
    const config = { ...clocked, overrides: { ...clocked.overrides, terminal_swing_count: request.terminal_swing_count, derive_clock_windows: false } };
    const logger: Logger = { log() {}, warn() {}, error() {}, debug() {} };
    const settling = request.mode !== "clock" ? {} : request.settle_ticks !== undefined ? {settle_ticks: request.settle_ticks}
        : request.settle_window_cycles !== undefined && request.settle_window_cycles > 0 ? {settle_window_cycles: Math.floor(request.settle_window_cycles)} : {};
    const options = { logger, timeline_recording: { window_cycle_ticks: request.window_cycle_ticks, ...settling }, factorio_states: false };
    const windows = windowMap(request.windows);
    const idOf = (id: string) => id.startsWith("drill:") ? EntityId.forDrill(Number(id.slice("drill:".length))) : EntityId.forInserter(Number(id.slice("inserter:".length)));
    const fuel_clocks = new Map<string, InserterClock>(Object.entries(request.inserter_clocks ?? {}).map(([id, clock]) => [id, {
        ...clock, inserter_id: idOf(id), window: OpenRange.from(clock.window.start, clock.window.end),
        windows: clock.windows?.map(window => OpenRange.from(window.start, window.end)),
    }]));
    // The exported run includes circuit latency, explicit controls and the actual independent fuel clocks.
    const recording = request.mode === "clock"
        ? runClockOnBuild(config, windows, request.window_cycle_ticks, logger, options, fuel_clocks).timeline_recording
        : runBuild(config, options).timeline_recording;
    if (!recording) throw new Error("The simulator returned no detailed recording.");
    return { ...recording, mode: request.mode };
}
