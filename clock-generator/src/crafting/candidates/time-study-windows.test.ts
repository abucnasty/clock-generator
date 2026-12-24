import { withPlanningPeriod } from "../../config/planning-period";
import { CodedError } from "../maker-log";
import * as moved from "./time-study-derive";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CIRCUIT_LATENCY_TICKS } from "../../common/rule-constants";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { Duration, OpenRange } from "../../data-types";
import { InserterStatus } from "../../state";
import { withWindowsLengthened } from "../clock";
import { generateClockWithSwingBackoff } from "../generate-clock";
import type { TrialRun } from "../plan/unclocked-run-build";
import { portableFromSerializable, type SerializableEntityStateTransitions } from "../sequence/compact-history";
import { InventoryTransferHistory } from "../sequence/inventory-transfer-history";
import { pickupClockCase, pickupClockConfig } from "../../../tests/game/builds/pickup-clock-speed-coverage";
import * as windowSearch from "./search";
import { timeStudyWindowsClock } from "./time-study-windows";
import { paddedWindows } from "./transforms";
import * as trialCore from "../trial-core";

const quiet = { log() { }, info() { }, warn() { }, error() { }, debug() { } };
const ranges = (...bounds: [start: number, end: number][]) => bounds.map(([start, end]) => OpenRange.from(start, end));
const belt_inserter = "inserter:2";
const machine_inserter = "inserter:1";
const cycle = 288;

describe("negative window padding", () => {
    it.each([
        ["drops a one-tick window", ranges([14, 14]), -1, cycle, []],
        ["shortens a wrap at its closing edge even if the ranges are unsorted", ranges([280, 287], [40, 47], [0, 3]), -1, cycle, ranges([0, 2], [40, 46], [280, 287])],
        ["carries a closing edge back to the end of the cycle", ranges([0, 0], [280, 287]), -1, cycle, ranges([280, 287])],
        ["drops a wrapped window that has no ticks left", ranges([0, 0], [287, 287]), -2, cycle, []],
        ["shortens a single full-cycle window", ranges([0, 287]), -1, cycle, ranges([0, 286])],
        ["drops a subtick window before constructing an inverted range", ranges([14, 14]), -1, 288.5, []],
    ] as const)("%s", (_, before, padding, period, after) => {
        const windows = new Map([[belt_inserter, before]]);
        expect(paddedWindows(windows, windows.keys(), padding, period).get(belt_inserter)).toEqual(after);
    });
});

function inserterHistory(id: string, initial_status: InserterStatus, changes: [decider_tick: number, status: InserterStatus][]): SerializableEntityStateTransitions {
    return {
        entity_id: id, entity_type: "inserter", label: id, items: [], initial_status, initial_factorio_state: "", factorio_states: [],
        transitions: changes.map(([decider_tick, to_status], index) => ({
            tick: decider_tick + CIRCUIT_LATENCY_TICKS,
            from_status: changes[index - 1]?.[1] ?? initial_status,
            to_status,
            reason: "",
            duration_ticks: 0,
        })),
    };
}

function resultOf(period: number, entities: SerializableEntityStateTransitions[], holds: boolean, items: number): TrialRun {
    return {
        stability_check: { holds, actual_output_items: items, expected_output_items: 32, used_lcm: period },
        simulation_duration: Duration.ofTicks(period),
        transfer_history: new InventoryTransferHistory(),
        serializable_transfer_history: { total_duration_ticks: period, entities: [] },
        serializable_state_transition_history: portableFromSerializable({ total_duration_ticks: period, entities }),
        machine_facts: [],
    };
}

describe("hand room in derived busy windows", () => {
    afterEach(() => { vi.restoreAllMocks(); });

    async function setup(entities: SerializableEntityStateTransitions[], room: number, period: number, holds = true) {
        const config = await loadConfigFromFile(config_paths.FLYING_ROBOT_FRAME_80);
        const result = resultOf(period, [], holds, holds ? 32 : 16);
        vi.spyOn(trialCore, "runClockOnBuild").mockReturnValue(resultOf(period, entities, true, 32));
        const quick = vi.spyOn(windowSearch, "quickTrial").mockReturnValue({
            holds, result, run: { result, check: { holds, actual_output_items: result.stability_check.actual_output_items, start_phases_checked: 1 } },
        });
        const run = (confirm_pick = false) => moved.deriveTimeStudyWindows(config, new Map(), new Map(), new Set(),
            new Map([[belt_inserter, room]]), period, "test", quiet, undefined, confirm_pick);
        return { run, quick, result };
    }

    async function derive(...args: Parameters<typeof setup>) {
        const { run, quick, result } = await setup(...args);
        return { derived: run(), quick, result };
    }

    const { IDLE, PICKUP, SWING } = InserterStatus;
    const qualifying = inserterHistory(belt_inserter, IDLE, [[14, PICKUP], [17, SWING], [22, IDLE]]);

    it("counts the room in the busy tail and picks zero padding when both neighbours hold", async () => {
        const { run, quick, result } = await setup([qualifying], 4, cycle);
        const check = { holds: true, actual_output_items: 32, start_phases_checked: 112 };
        const confirm = vi.spyOn(windowSearch, "confirm").mockReturnValue({ result, check });
        const derived = run(true);

        expect(derived.search).toMatchObject({
            candidates: [-1, 0, 1].map(setting => ({ setting, holds: true })),
            picked: { row: 1, setting: 0 },
        });
        expect(derived.end_padding_ticks).toBe(0);
        expect(derived.windows?.get(belt_inserter)).toEqual(ranges([14, 21]));
        // the setting itself first, then its neighbours
        expect(quick.mock.calls.map(([, windows]) => windows.get(belt_inserter))).toEqual([21, 22, 20].map(end => ranges([14, end])));
        expect(confirm.mock.calls.map(([, windows]) => windows.get(belt_inserter))).toEqual([ranges([14, 21])]);
        expect(derived.as_built).toEqual(check);
    });

    it.each(["zero padding", "the left neighbour", "confirmation"])("searches with full room when the tight probe fails at %s", async failure => {
        const { run, quick, result } = await setup([qualifying], 4, cycle);
        const check = { holds: true, actual_output_items: 32, start_phases_checked: 112 };
        const failed_end = failure === "zero padding" ? 21 : failure === "the left neighbour" ? 20 : null;
        quick.mockImplementation((_config, windows) => {
            const holds = windows.get(belt_inserter)![0].end_inclusive !== failed_end;
            return { holds, result, run: { result, check: { ...check, holds, start_phases_checked: 12 } } };
        });
        const confirm = vi.spyOn(windowSearch, "confirm").mockImplementation((_config, windows) =>
            failure === "confirmation" && windows.get(belt_inserter)![0].end_inclusive === 21 ? null : { result, check });

        const derived = run(true);

        expect(quick.mock.calls.map(([, windows]) => windows.get(belt_inserter))).toEqual(
            (failure === "zero padding" ? [21, 20, 22, 26, 27, 25] : [21, 22, 20, 26, 27, 25]).map(end => ranges([14, end])),
        );
        expect(confirm.mock.calls.map(([, windows]) => windows.get(belt_inserter))).toEqual(
            (failure === "confirmation" ? [21, 26] : [26]).map(end => ranges([14, end])),
        );
        expect(derived.search).toMatchObject({
            candidates: [0, 1, 2].map(setting => ({ setting, holds: true })),
            picked: { row: 1, setting: 1 },
        });
        expect(derived.windows?.get(belt_inserter)).toEqual(ranges([14, 26]));
    });

    it.each([
        ["a pickup after tick zero leaving too short a tail", inserterHistory(belt_inserter, SWING, [[0, PICKUP], [2, SWING], [4, IDLE], [280, SWING], [281, PICKUP], [285, SWING]]), ranges([0, 7], [280, 287])],
        ["only part of the room inside the shortest tail", inserterHistory(belt_inserter, IDLE, [[14, PICKUP], [17, SWING], [19, IDLE], [30, PICKUP], [32, SWING], [40, IDLE]]), ranges([14, 22], [30, 43])],
        ["no deduction for a busy window without a pickup", inserterHistory(belt_inserter, IDLE, [[14, SWING], [19, IDLE]]), ranges([14, 22])],
    ] as const)("keeps the full hand room for %s", async (_, history, expected) => {
        const { derived, quick } = await derive([history], 4, cycle);

        expect(derived.search.candidates[0]).toMatchObject({ setting: 0 });
        // setting 1 is tried first, then its neighbours 2 and 0
        expect(quick.mock.calls[2][1].get(belt_inserter)).toEqual(expected);
    });

    it("rejects an emptied non-belt window without simulating it or reporting it as the best failed trial", async () => {
        const single = inserterHistory(machine_inserter, IDLE, [[8, SWING], [9, IDLE]]);
        const { derived, quick, result } = await derive([qualifying, single], 4, cycle, false);

        expect(derived.search.candidates[0]).toMatchObject({ setting: 0, holds: false });
        expect(derived.search.picked).toBeNull();
        expect(quick).toHaveBeenCalledTimes(derived.search.candidates.length + 2);
        expect(quick.mock.calls[0][1].get(machine_inserter)).toEqual(ranges([8, 8]));
        // setting 0 of the search with the full room comes after the settings with two neighbours, all of which fail
        expect(quick.mock.calls.slice(2).map(([, windows]) => windows.get(belt_inserter))).toContainEqual(ranges([14, 25]));
        expect(derived.verification).toBe(result);
    });

    it("keeps the full room and existing candidates on a subtick cycle", async () => {
        const period = 288.5;
        const { derived, quick } = await derive([qualifying], 4, period);
        const busy = new Map([[belt_inserter, ranges([14, 21])]]);

        expect(derived.search.candidates.map(candidate => candidate.setting)).toEqual([0, 1, 2]);
        expect(derived.end_padding_ticks).toBe(1);
        expect(quick.mock.calls[2][1]).toEqual(withWindowsLengthened(busy, new Map([[belt_inserter, 4]]), period));
    });
});

// The express moving underground pickups: observed windows at 3 output swings hold 528 a window cycle from every start, and
// did in the game with exact recovery after every disturbance, while the run they are observed in moves 560. Judged by
// that run, the swing backoff went past 3 and the build had no clock for moving belts.
it("holds observed windows by their own clock-only check, not by the run they were observed in", async () => {
    const variant = pickupClockCase("electromagnetic", "express", "underground-entrance", false);
    const config = await pickupClockConfig(variant);
    const result = generateClockWithSwingBackoff({ ...config, overrides: { ...config.overrides, derive_clock_windows: false } },
        { logger: quiet }, (swings_config, options) => timeStudyWindowsClock(swings_config, options, "always"));

    expect(result.used_terminal_swing_count).toBe(3);
    expect(result.stability_check.holds).toBe(true);
    expect(result.stability_check.as_built).toMatchObject({ holds: true, actual_output_items: 528 });
    expect(result.swing_backoff_report?.attempts.at(-1)).toMatchObject({ terminal_swing_count: 3, holds: true,
        actual_output_items: 560, expected_output_items: 528 });
});

describe("observed windows shorter than the feeder swing interval", () => {
    afterEach(() => { vi.restoreAllMocks(); });

    async function shortCycle() {
        const base = await loadConfigFromFile(config_paths.IRON_BACTERIA_380_CULTIVATION);
        return withPlanningPeriod({ ...base, overrides: { ...base.overrides, terminal_swing_count: 2 } }, 3);
    }

    it.each(["always", "moved_output_swing"] as const)("refuses an incomplete %s export", async mode => {
        const config = await shortCycle();
        if (mode === "moved_output_swing") {
            vi.spyOn(moved, "movedOutputSwingWindows").mockReturnValue({
                windows: new Map(), verification: resultOf(31, [], true, 32), end_padding_ticks: 1,
                as_built: { holds: true, actual_output_items: 32, start_phases_checked: 1 }, even_output_windows: null,
                search: { kind: "moved output swing", candidates: [], picked: null },
            });
        }
        expect(() => timeStudyWindowsClock(config, { logger: quiet }, mode)).toThrow(expect.objectContaining({
            constructor: CodedError, reason: expect.objectContaining({ code: "time_study_missing_window" }),
        }));
    });

    it("keeps explicit Always on overrides for both silent feeders", async () => {
        const config = await shortCycle();
        const inserters = config.inserters.map(it => it.id === 9 || it.id === 10
            ? { ...it, overrides: { ...it.overrides, enable_control: { mode: "ALWAYS" as const } } } : it);
        expect(timeStudyWindowsClock({ ...config, inserters }, { logger: quiet }, "always").always_on_reasons)
            .toMatchObject({ "inserter:9": { kind: "override" }, "inserter:10": { kind: "override" } });
    });
});
