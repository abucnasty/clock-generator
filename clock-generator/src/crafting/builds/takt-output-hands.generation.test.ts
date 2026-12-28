import { itemRef as fixtureItem } from '../../data/item-ref';
import { readFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { once } from "../../../tests/crafting/once";
import { oneFoundry } from "../../../tests/configs/foundry-takers";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile, parseConfig } from "../../config/loader";
import { OpenRange } from "../../data-types";
import { planClockAlternatives, runClockAlternativeTask } from "../alternatives/alternatives-plan";
import * as exportWindows from "../generate/chest-drill-windows";
import { generateClockForConfig } from "../generate/generate-clock";
import type { AsBuiltStabilityCheck } from "../assessment";
import { withMakerLog, type MakerLogEvent } from "../run-log/maker-log";
import type { NotMadeClock } from "../explain/why-not-stable";
import { withQuietSampledStarts } from "../plan/run-memo";
import { currentRunMemo } from "../plan/run-backend";
import { checkTaktPlanningHands, checkTaktRecordedAllowance, checkTaktReplayHands } from "../plan/takt-output-hands";
import * as taktHands from "../plan/takt-output-hands";
import { checkedClock, clockOfPlan } from "../plan/unclocked-run";
import * as unclockedRuns from "../plan/unclocked-run";
import { unclockedRun } from "../plan/unclocked-run-build";
import * as tickLedger from "../run-log/tick-ledger";
import * as trialWindows from "../trial/trial-windows";
import { firstClockSpan } from "../trial/trial-core";
import * as trialCore from "../trial/trial-core";

const item = fixtureItem('iron-gear-wheel');
const first = "inserter:2", other = "inserter:3";
const quiet = { log() {}, warn() {}, error() {}, debug() {} };
const short = OpenRange.from(5, 9), wide = OpenRange.from(5, 26);
const stock = (quantity: number) => ({
    start_stock: { "machine:1": { items: [{ item, quantity }, { item: fixtureItem('iron-plate'), quantity: 0 }], crafting_progress: 0, bonus_progress: 0 } },
    warmup_window_cycles: 0,
});

/** The plan of the build of two tests below, with its maker log: one compares a falsified plan with it, one runs a task on it */
const oneSwingBlock = once(async () => {
    const sample = await loadConfigFromFile(path.join(__dirname, "..", "fixtures/takt-output-block.json"));
    const config = { ...sample, overrides: { ...sample.overrides, terminal_swing_count: 1, derive_clock_windows: false } };
    const events: MakerLogEvent[] = [];
    return { config, events, plan: withMakerLog(event => events.push(event), () => planClockAlternatives(config, { logger: quiet })) };
});

describe("Takt generation checks the final export ranges", () => {
    const step = { call: "primary" } as const;

    // Supply a known final range and starting stock. The native replay still moves the items and records the hands.
    function withFinalOutputRange<T>(id: string, range: (ticks: number) => OpenRange,
        start: trialCore.ClockTrialOptions, generate: () => T): T {
        const additions = exportWindows.chestDrillWindows;
        const replay = trialCore.runClockOnBuild;
        const injected = new WeakSet<OpenRange[]>();
        const exportSpy = vi.spyOn(exportWindows, "chestDrillWindows").mockImplementation((config, windows, ticks) => {
            const result = additions(config, windows, ticks);
            if (!result.windows.has(id)) return result;
            const ranges = [range(ticks)];
            injected.add(ranges);
            return { ...result, windows: new Map(result.windows).set(id, ranges) };
        });
        const replaySpy = vi.spyOn(trialCore, "runClockOnBuild").mockImplementation((config, windows, ticks, logger, options, clocks) => {
            const ranges = windows.get(id);
            const options_of_replay = ranges !== undefined && injected.has(ranges) ? { ...options, ...start } : options;
            return replay(config, windows, ticks, logger, options_of_replay, clocks);
        });
        try {
            return generate();
        } finally {
            replaySpy.mockRestore();
            exportSpy.mockRestore();
        }
    }

    it("exports a one-hand ordinary range and refuses the same range widened for a second pickup", async () => {
        const source = JSON.parse(await readFile(config_paths.IRON_GEAR_WHEEL_BULK, "utf8"));
        source.inserters[0].stack_size = 2;
        source.inserters[1].stack_size = 1;
        source.overrides = { ...source.overrides, terminal_swing_count: 1, derive_clock_windows: false };
        const config = await parseConfig(JSON.stringify(source));
        const generate = () => generateClockForConfig(config, { logger: quiet, takt_window_room: step,
            verify_as_built: false, lane_hand_room: "never", modulo_blueprint: false, fuel_consumption_view: false });

        const control = withFinalOutputRange(first, () => short, stock(2), generate);
        expect(control.stability_check).toMatchObject({ actual_output_items: 1, expected_output_items: 1 });
        expect(control.clock_windows[first]).toEqual([{ start: 5, end: 9 }]);
        expect(() => withFinalOutputRange(first, () => wide, stock(2), generate)).toThrow(expect.objectContaining({
            reason: expect.objectContaining({ code: "takt_output_hands", stage: "replay", inserter: first, item: item.name,
                allowed_hands: 1, allowed_items: 1, started: 2, picked: 2, dropped: 2 }),
        }));
    });

    it("refuses a widened steady-cycle export at replay before it can be listed", async () => {
        const { config, plan: control, events: control_events } = await oneSwingBlock();
        expect(control.primary?.alternatives[0]?.result.stability_check.as_built?.holds).toBe(true);
        const kept = control_events.find(event => event.event === "takt_step" && event.kept === true);
        expect(kept).toMatchObject({ steady_cycle: expect.any(Number) });

        const events: MakerLogEvent[] = [];
        const build = withFinalOutputRange("inserter:9", ticks => OpenRange.from(0, ticks / 2 - 1), {
            start_stock: { "machine:1": { items: [{ item: fixtureItem('supercapacitor'), quantity: 1600 }], crafting_progress: 0, bonus_progress: 0 } },
            warmup_window_cycles: 0,
        }, () => withMakerLog(event => events.push(event), () => planClockAlternatives(config, { logger: quiet })));
        expect(events).toContainEqual(expect.objectContaining({ event: "takt_step", kept: false,
            outcome: "takt_output_hands", steady_cycle: kept?.steady_cycle,
            reason: expect.stringContaining("supercapacitor output dropped 1984 against 800 items"),
        }));
        expect(build.primary?.alternatives ?? []).not.toContainEqual(expect.objectContaining({
            result: expect.objectContaining({ clock_windows: expect.objectContaining({
                "inserter:9": [{ start: 0, end: control.primary!.alternatives[0].result.simulation_duration.ticks / 2 - 1 }],
            }) }),
        }));
    }, 300_000);
});

/**
 * What the draft of a Takt clock with this window cycle goes through while `make` makes the clock: its replay over two window cycles, then
 * the long run and the start phases. `falsify` takes one item from the output of each such replay, which refuses the draft
 */
function screeningOf<T>(window_cycle_ticks: number, make: (onNotMade: (clock: NotMadeClock) => void) => T, falsify = false) {
    const events: string[] = [];
    const not_made: NotMadeClock[] = [];
    let in_draft_confirmation = false;
    const replay = trialCore.runClockOnBuild;
    const roomTrial = trialWindows.laneHandRoomTrial;
    const withPurpose = tickLedger.withTickPurpose;
    const room = vi.spyOn(trialWindows, "laneHandRoomTrial").mockImplementation((...args) => {
        in_draft_confirmation = true;
        try {
            return roomTrial(...args);
        } finally {
            in_draft_confirmation = false;
        }
    });
    const checkDraft = taktHands.checkedTaktDraft;
    const draft = vi.spyOn(taktHands, "checkedTaktDraft").mockImplementation((...args) => {
        in_draft_confirmation = true;
        try {
            return checkDraft(...args);
        } finally {
            in_draft_confirmation = false;
        }
    });
    const confirmation = vi.spyOn(tickLedger, "withTickPurpose").mockImplementation((purpose, work, options) => {
        if (in_draft_confirmation && (purpose === "start_phase" || purpose === "long_run")) events.push(purpose);
        return withPurpose(purpose, work, options);
    });
    const physical = vi.spyOn(trialCore, "runClockOnBuild").mockImplementation((...args) => {
        const [, , ticks, , options] = args;
        const recording = replay(...args);
        if (ticks !== window_cycle_ticks || options?.timeline_recording?.max_ticks !== 0 || options.main_clock_shift !== undefined) return recording;
        if (options.simulate_window_cycles === 2) {
            events.push("two-bin replay");
            if (falsify) return { ...recording, stability_check: { ...recording.stability_check,
                actual_output_items: recording.stability_check.actual_output_items - 1 } };
        }
        return recording;
    });
    try {
        return { made: make(clock => not_made.push(clock)), events, not_made };
    } finally {
        physical.mockRestore();
        confirmation.mockRestore();
        draft.mockRestore();
        room.mockRestore();
    }
}

it.each(["kept", "refused"] as const)("screens the Takt draft before lane room confirmation (%s)", async outcome => {
    // the planning run of the primary clock puts out one hand of 16 packs too many on each of the two assemblers
    const config = await oneFoundry({ takers: 2, foundry_speed: 100, assembler_speed: 100 });
    const { made: primary, events, not_made } = screeningOf(360,
        onNotMade => planClockAlternatives(config, { logger: quiet, onNotMade }).primary, outcome === "refused");

    expect(events[0], events.join(", ")).toBe("two-bin replay");
    if (outcome === "kept") {
        expect(events).toEqual(expect.arrayContaining(["long_run", "start_phase"]));
        expect(primary?.alternatives).toContainEqual(expect.objectContaining({
            verdict: "stable",
            result: expect.objectContaining({ stability_check: expect.objectContaining({ actual_output_items: 224,
                as_built: expect.objectContaining({ actual_output_items: 192, start_phases_checked: 12, holds: true }) }) }),
        }));
    } else {
        expect([...new Set(events)]).toEqual(["two-bin replay"]);
        expect(primary).toBeNull();
        expect(not_made).toContainEqual(expect.objectContaining({ id: "planned-belt-slack",
            reason: expect.stringContaining("planning period 0 (360 ticks): utility-science-pack output dropped 224 against 192 items") }));
    }
}, 60_000);

// Both swing counts plan one hand of 16 packs too many on each of the two assemblers. The draft of two output swings puts out all 192 packs a
// window cycle. With one, inserter 5 opens for its first hand before inserter 8 has filled the foundry, so assembler 1 is short of low density
// structure and inserter 1 puts out three hands of its six: 144 packs
it.each([["swings-2", "kept"], ["swings-1", "refused"]] as const)("screens the Takt draft of the clock with a set swing count before lane room confirmation (%s, %s)", async (id, outcome) => {
    const config = await oneFoundry({ takers: 2, foundry_speed: 150, assembler_speed: 70 });
    const { context, tasks } = planClockAlternatives(config, { logger: quiet });
    expect(tasks).toContainEqual(expect.objectContaining({ id }));
    const { made: run, events, not_made } = screeningOf(360, onNotMade => runClockAlternativeTask(config, context, id, { logger: quiet, onNotMade }));

    expect(events[0], events.join(", ")).toBe("two-bin replay");
    if (outcome === "kept") {
        expect(events).toEqual(expect.arrayContaining(["long_run", "start_phase"]));
        expect(run?.alternatives).toContainEqual(expect.objectContaining({
            verdict: "stable",
            result: expect.objectContaining({ stability_check: expect.objectContaining({ actual_output_items: 224,
                as_built: expect.objectContaining({ actual_output_items: 192, start_phases_checked: 12, holds: true }) }) }),
        }));
    } else {
        expect([...new Set(events)]).toEqual(["two-bin replay"]);
        expect(run).toBeNull();
        expect(not_made).toContainEqual(expect.objectContaining({ id,
            reason: expect.stringContaining("planning period 0 (360 ticks): utility-science-pack output dropped 224 against 192 items") }));
    }
}, 60_000);

describe("the start phases a Takt draft was checked from", () => {
    const made = async (prove_start_phases: boolean) => {
        const config = await loadConfigFromFile(config_paths.COPPER_CABLE_FAST);
        const { context } = planClockAlternatives(config, { logger: quiet, prove_start_phases });
        const draft = vi.spyOn(taktHands, "checkedTaktDraft");
        try {
            const run = runClockAlternativeTask(config, context, "swings-2", { logger: quiet, prove_start_phases });
            return { run, draft_arguments: draft.mock.calls[0] };
        } finally {
            draft.mockRestore();
        }
    };

    it("lists the clock when the proof checks every start phase", async () => {
        const { run } = await made(true);
        expect(run).not.toBeNull();
        expect(run?.alternatives).toContainEqual(expect.objectContaining({
            id: "takt_batches_observed_swings_2",
            verdict: "stable",
            result: expect.objectContaining({ stability_check: expect.objectContaining({
                as_built: expect.objectContaining({ holds: true, start_phases_checked: 120, start_phases_proven: true }) }) }),
        }));
    }, 120_000);

    it("accepts the ordinary start phases or more, or a proof, and refuses fewer", async () => {
        const { draft_arguments } = await made(false);
        expect(draft_arguments).toBeDefined();
        const ordinary = taktHands.checkedTaktDraft(...draft_arguments);
        const accepts = (check: Partial<AsBuiltStabilityCheck>) => {
            const as_built = { ...ordinary.stability_check.as_built!, ...check };
            const checked = vi.spyOn(unclockedRuns, "checkedClock").mockReturnValue({ ...ordinary,
                stability_check: { ...ordinary.stability_check, as_built } });
            try {
                taktHands.checkedTaktDraft(...draft_arguments);
                return true;
            } catch (error) {
                expect(error).toBeInstanceOf(taktHands.TaktOutputHandsError);
                return false;
            } finally {
                checked.mockRestore();
            }
        };
        expect(accepts({ start_phases_checked: 12 })).toBe(true);
        expect(accepts({ start_phases_checked: 11 })).toBe(false);
        expect(accepts({ start_phases_checked: 120, start_phases_proven: true })).toBe(true);
        expect(accepts({ start_phases_checked: 120, start_phases_proven: false, unresolved_start_phases: 1 })).toBe(true);
        // a window cycle of 8 ticks has no more start phases than these
        expect(accepts({ start_phases_checked: 8, start_phases_proven: true })).toBe(true);
        expect(accepts({ start_phases_checked: 8, start_phases_proven: false })).toBe(false);
        expect(accepts({ holds: false, start_phases_checked: 120, start_phases_proven: true })).toBe(false);
    }, 120_000);
});

it("refuses a Pitch Pickups alias of the same over-allowance Takt plan", async () => {
    const { config, plan: { context } } = await oneSwingBlock();
    const plan = unclockedRun(config, { logger: quiet });
    expect(() => checkTaktPlanningHands(plan)).toThrow(expect.objectContaining({
        reason: expect.objectContaining({ code: "takt_output_hands", stage: "planning" }),
    }));

    const not_made: NotMadeClock[] = [];
    const alternative = runClockAlternativeTask(config, context, "full-hand", { logger: quiet, onNotMade: reason => not_made.push(reason) });
    expect(alternative).toBeNull();
    expect(not_made).toContainEqual(expect.objectContaining({ id: "full-hand", reason: expect.stringContaining("planning period 0") }));
}, 120_000);

describe("the Takt allowance of a stocked output arm", () => {
    let single: ReturnType<typeof unclockedRun>;
    let paired: ReturnType<typeof unclockedRun>;

    beforeAll(async () => {
        const source = JSON.parse(await readFile(config_paths.IRON_GEAR_WHEEL_BULK, "utf8"));
        source.inserters[0].stack_size = 4;
        source.inserters[1].stack_size = 2;
        source.overrides = { ...source.overrides, terminal_swing_count: 1, derive_clock_windows: false };
        single = unclockedRun(await parseConfig(JSON.stringify(source)), { logger: quiet });
        const second = structuredClone(source.inserters[1]);
        second.id = 3;
        second.sink.drop.lane = 1;
        second.sink.drop.position = 1;
        source.inserters.push(second);
        source.belts[1].lanes[0].ingredient = item;
        paired = unclockedRun(await parseConfig(JSON.stringify(source)), { logger: quiet });
    });

    function emitted(plan: typeof single, output: OpenRange[], second?: OpenRange) {
        const T = plan.run.duration.ticks;
        const windows = new Map([["inserter:1", [OpenRange.from(T - 9, T - 8)]], [first, output]]);
        if (second !== undefined) windows.set(other, [second]);
        const result = checkedClock(plan, clockOfPlan(plan, { lane_hand_room: "never" }), windows,
            { modulo_blueprint: false, fuel_consumption_view: false });
        return new Map(Object.entries(result.clock_windows).map(([id, ranges]) =>
            [id, ranges.map(({ start, end }) => OpenRange.from(start, end))]));
    }

    function checkCarry(opening: number, first_bin: readonly number[], second_bin: readonly number[],
        continued_first_bin = first_bin) {
        const windows = emitted(single, [short]);
        const run = trialCore.runClockOnBuild;
        const spy = vi.spyOn(trialCore, "runClockOnBuild").mockImplementation((config, ranges, cycle, logger, options, clocks) => {
            const recording = run(config, ranges, cycle, logger, options, clocks);
            const ticks = single.run.duration.ticks;
            const arm = recording.machine_stock!.inserters.find(series => series.inserter_id === first)!;
            const signals = recording.timeline_recording!.entities.find(entity => entity.id === first)!.signals;
            signals.find(signal => signal.id === "hand")!.values[0] = opening;
            signals.find(signal => signal.id === "hand-item")!.values[0] = opening > 0 ? item : null;

            // The values are successive hand amounts. Hold the last amount through the end of each bin.
            const bins = options?.simulate_window_cycles === 2 ? [continued_first_bin, second_bin] : [first_bin];
            let held = opening;
            let dropped = 0;
            for (const [bin, amounts] of bins.entries()) {
                for (let index = 0; index < ticks; index++) {
                    const next = amounts[Math.min(Math.floor(index / 10), amounts.length - 1)];
                    dropped += Math.max(0, held - next);
                    held = next;
                    arm.held[bin * ticks + index] = held;
                    arm.held_item![bin * ticks + index] = held > 0 ? item : null;
                }
            }
            recording.stability_check.actual_output_items = dropped;
            return recording;
        });
        try {
            checkTaktReplayHands(single, windows, undefined, stock(0));
        } finally {
            spy.mockRestore();
        }
    }

    it("refuses the ordinary planning reference and keeps it out of the primary listing", () => {
        expect(single.run.stability_check).toMatchObject({ expected_output_items: 2, actual_output_items: 4, holds: false });
        expect(() => checkTaktPlanningHands(single)).toThrow(expect.objectContaining({ reason: expect.objectContaining({
            stage: "planning", inserter: first, item: item.name, allowed_hands: 1, allowed_items: 2, started: 2, picked: 4, dropped: 4,
        }) }));
        const not_made: NotMadeClock[] = [];
        const listing = planClockAlternatives(single.config, { logger: quiet, onNotMade: result => not_made.push(result) });
        expect(listing.primary).toBeNull();
        expect(listing.tasks.length).toBeGreaterThan(0);
        expect(not_made).toContainEqual(expect.objectContaining({
            id: "planned-belt-slack", reason: expect.stringContaining("planning period 0"),
        }));
    });

    it("permits the planned hand and rejects the second pickup after widening its exported range", () => {
        const T = single.run.duration.ticks;
        const narrow = emitted(single, [short]), widened = emitted(single, [wide]);
        expect(widened.get("inserter:1")).toEqual(narrow.get("inserter:1"));
        expect(firstClockSpan(single.config, narrow, T, quiet, stock(4)).stability_check.actual_output_items).toBe(2);
        expect(firstClockSpan(single.config, widened, T, quiet, stock(4)).stability_check)
            .toMatchObject({ expected_output_items: 2, actual_output_items: 4, holds: false });
        expect(() => checkTaktReplayHands(single, narrow, undefined, stock(4))).not.toThrow();
        expect(() => checkTaktReplayHands(single, widened, undefined, stock(4))).toThrow(expect.objectContaining({
            reason: expect.objectContaining({ stage: "replay", inserter: first, item: item.name, allowed_hands: 1, allowed_items: 2,
                started: 2, picked: 4, dropped: 4, first_excess_tick: 20 }),
        }));
    });

    it("reuses a complete short shifted hand audit and reruns a different shift", () => {
        let ledger: tickLedger.TickLedgerCount | undefined;
        const windows = emitted(single, [short]);
        const check = (shift: number) => checkTaktReplayHands(single, windows, undefined, { main_clock_shift: shift });
        const expected = [check(0), check(1)];
        tickLedger.withTickLedger(count => { ledger = count; }, () => withQuietSampledStarts(() => {
            expect([check(0), check(0), check(1)]).toEqual([expected[0], ...expected]);
            expect(currentRunMemo()!.hits).toBe(0);
        }), { read_shadows: false });
        expect(ledger?.memo_hits).toContainEqual({ maker: null, purpose: "start_phase", hits: 1 });
    });

    it("allows a different arm split that delivers the same target item total", () => {
        const T = paired.run.duration.ticks;
        const second = OpenRange.from(34, 38);
        const narrow = emitted(paired, [short], second), widened = emitted(paired, [wide], second);
        expect(widened.get(other)).toEqual(narrow.get(other));
        for (const windows of [narrow, widened]) {
            expect(firstClockSpan(paired.config, windows, T, quiet, stock(4)).stability_check)
                .toMatchObject({ holds: true, expected_output_items: 4, actual_output_items: 4 });
        }
        expect(() => checkTaktReplayHands(paired, narrow, undefined, stock(4))).not.toThrow();
        expect(() => checkTaktReplayHands(paired, widened, undefined, stock(4))).not.toThrow();
    });

    it("checks the one-item surplus separately from the existing first-span tolerance", () => {
        const widened = emitted(single, [wide]), T = single.run.duration.ticks;
        for (const [quantity, holds] of [[0, false], [1, true], [2, true], [3, true], [4, false]] as const) {
            expect(firstClockSpan(single.config, widened, T, quiet, stock(quantity)).stability_check)
                .toMatchObject({ holds, expected_output_items: 2, actual_output_items: quantity });
        }
        expect(() => checkTaktReplayHands(single, widened, undefined, stock(3))).toThrow(expect.objectContaining({
            reason: expect.objectContaining({ started: 2, picked: 3, dropped: 3, first_excess_tick: 20 }),
        }));
    });

    it("allows a pickup before the cycle edge with delivery after it", () => {
        const T = single.run.duration.ticks;
        const windows = emitted(single, [OpenRange.from(T - 5, T - 1)]);
        const observed = firstClockSpan(single.config, windows, T, quiet, { ...stock(2), machine_stock: true, simulate_window_cycles: 2 });
        const held = observed.machine_stock?.inserters.find(series => series.inserter_id === first)?.held;
        expect(held?.[T - 1]).toBe(2);
        expect(held?.slice(T, T + 2)).toEqual([1, 0]);
        expect(() => checkTaktReplayHands(single, windows, undefined, stock(2))).not.toThrow();
    });

    it("isolates a second partial hand at the boundary and refuses its extra physical drop in the drain", () => {
        const T = single.run.duration.ticks;
        const windows = emitted(single, [short, OpenRange.from(T - 5, T - 1)]);
        // Run the active windows once, leaving the second bin closed so it can only drain carry.
        const recording = trialCore.runClockOnBuild(single.config, windows, 2 * T, quiet, { ...stock(3),
            machine_stock: true, stock_detail: "loop-windows", timeline_recording: { window_cycle_ticks: 2 * T, max_ticks: 0 },
        });
        const span = { stage: "replay", period: T, first_cycle: 0, recording, roster: [{ inserter: first, item }], target: [{ item, count: 2 }] } as const;
        expect(checkTaktRecordedAllowance({ ...span, cycles: 1, actual_output: 2 })).toEqual([
            { item, limit: 2, opening: 0, closing: 1, picked: 3, dropped: 2, needsCarryCheck: true },
        ]);
        expect(recording.stability_check.actual_output_items).toBe(3);
        expect(() => checkTaktRecordedAllowance({ ...span, cycles: 2, actual_output: 3 })).toThrow(expect.objectContaining({
            reason: expect.objectContaining({ started: 2, picked: 3, dropped: 3, first_excess_tick: T + 1 }),
        }));
    });

    it("allows a warm first bin whose carry falls in an in-budget continuation", () => {
        expect(() => checkCarry(1, [0, 2], [0, 1])).not.toThrow();
    });

    it("refuses growing warm carry that produces a second-bin surplus", () => {
        expect(() => checkCarry(1, [0, 2], [0, 2, 1])).toThrow("output dropped 3 against 2 items");
    });

    it("refuses carry that keeps growing on the continued replay", () => {
        expect(() => checkCarry(0, [2, 0, 1], [0, 2])).toThrow("carry is unresolved after the next bin");
    });

    it("allows a continued replay with balanced carry and target drops", () => {
        expect(() => checkCarry(0, [2, 0, 1], [0, 2, 1])).not.toThrow();
    });

    it("refuses a continuation with mismatched boundary carry", () => {
        expect(() => checkCarry(0, [2, 0, 1], [0, 2, 0], [2, 0]))
            .toThrow("the continued replay disagrees with the first bin's closing carry");
    });

    it("refuses an excess carried drop when the continued replay only drains", () => {
        expect(() => checkCarry(0, [2, 0, 1], [0])).toThrow("output dropped 3 against 2 items");
    });
});
