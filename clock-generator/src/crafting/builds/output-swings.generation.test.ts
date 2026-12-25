import { rateDecimal } from "../../config/setpoint-rate";
import { describe, it, expect, beforeAll } from "vitest";
import { generateClockForConfig } from "../generate/generate-clock";
import { type BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { type ClockAlternative } from "../alternatives/alternatives-types";
import { loadConfigFromFile } from "../../config/loader";
import { config_paths } from "../../config/config-paths";
import { EntityId } from "../../entities";
import { clocksOfTasks, quiet, withSearches } from "../generate-blueprint-test-helpers";
import { clockOfPlan } from "../plan/unclocked-run";
import { unclockedRun } from "../plan/unclocked-run-build";
import { transitionsOf } from "../sequence/compact-history";

describe("generateClockForConfig", () => {

    // The builds are generated in beforeAll hooks, not in the describe bodies: those all run when the file is collected,
    // so a run of one test by name would generate every build in the file first.

    // The other checks of the production science sample with one pickup for its two input items, and of utility science with processing units and low
    // density structure on one belt, are on their jobs of the record (tests/game/builds/job-checks/variants.ts and samples.ts). The
    // record has the observed windows of the second as they are after the tightening of the selected clock, so the windows before it are checked here
    describe("Utility Science Belted with Combined Blue and LDS", async () => {
        const config = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_120_PROCESSING_UNIT_AND_LDS_ON_ONE_BELT);

        // The settled run from the staged start gives inserter 1 one window and inserter 3 two windows.
        // The busy windows of inserter 3 already hold room for one more hand.
        it("observed windows follow each inserter's activity", () => {
            // batched swings is stable, so observed windows are only made when they are asked for
            const observed = clocksOfTasks(withSearches(config), ["derived"]).find(a => a.maker === "derived")!;
            expect(observed.verdict).toBe("stable");
            expect(observed.result.clock_windows).toEqual({
                "inserter:2": [{ start: 1, end: 49 }, { start: 169, end: 209 }],
                "inserter:1": [{ start: 194, end: 204 }],
                "inserter:3": [{ start: 26, end: 58 }, { start: 194, end: 215 }],
            });
        });
    });

    describe("FLYING_ROBOT_FRAME_80 clock-only check", async () => {
        // One copy of the sample at its rate per copy. Every lane has an infinite end and the belt inserters have no near lane.
        // The output belt's lanes carry the processing unit and the frame. The checks below test the window cycle of one
        // machine, not lanes that copies share. They need a stable planned clock to shift and to cut.
        const sample = await loadConfigFromFile(config_paths.FLYING_ROBOT_FRAME_80);
        const config = structuredClone(sample);
        config.setpoint.items_per_second = rateDecimal(sample.setpoint.items_per_second) / sample.setpoint.copies;
        config.setpoint.copies = 1;
        delete config.setpoint.copy_offset;
        // the sample's output belt is stated for its 12 copies
        delete config.output_belt;
        for (const belt of config.belts) {
            for (const lane of belt.lanes) {
                lane.lane_end = { kind: "infinite" };
            }
        }
        for (const inserter of config.inserters) {
            if (inserter.source.type === "belt") {
                delete inserter.source.near_lane;
            }
        }
        const output_lanes = config.belts[0]!.lanes;
        output_lanes[0]!.ingredient = { name: "processing-unit", quality: "normal" };
        output_lanes[1]!.ingredient = { name: "flying-robot-frame", quality: "normal" };

        // the clock alternatives that the describes below read, generated once: with
        // the searches, which batched swings being stable would leave out
        let alternatives: ClockAlternative[];

        beforeAll(() => {
            alternatives = clocksOfTasks(withSearches(config), ["uneven-output", "shifted-swings", "swings-2"]);
        });

        // enable ranges as the inserters see them (decider windows shifted by the circuit latency)
        const clocked = (windows: Record<number, [number, number][]>) => generateClockForConfig({
            ...config,
            inserters: config.inserters.map(inserter => ({
                ...inserter,
                overrides: {
                    enable_control: {
                        mode: "CLOCKED" as const,
                        ranges: windows[inserter.id!].map(([start, end]) => ({ start, end })),
                        window_cycle_ticks: 288,
                    },
                },
            })),
        });

        describe("planned clock", () => {
            let planned: ClockAlternative;

            beforeAll(() => {
                planned = alternatives.find(a => a.maker === "planned-belt-slack")!;
            });

            it("is stable and repeats every period", () => {
                expect(planned.verdict).toBe("stable");
                expect(planned.result.stability_check.as_built?.repeat_window_cycles).toBe(1);
            });

            // the timelines default to this run; it differs from the planning run the windows were taken from
            it("carries the clock-only run, where both hands are dropped after the first window", () => {
                const dropsOf = (history: typeof planned.result.serializable_state_transition_history) =>
                    transitionsOf(history, history.entities.find(entity => entity.entity_id === "inserter:1")!)
                    .filter(transition => transition.to_status === "DROP")
                    .map(transition => transition.tick);

                expect(dropsOf(planned.result.serializable_state_transition_history)).toEqual([5, 149]);
                // from the staged start (empty machines) the hands drop at 7 and 151; the prepared build dropped at 7 and 19
                expect(dropsOf(planned.result.clock_only_run!.state_transition_history)).toEqual([7, 151]);
                expect(planned.result.clock_only_run!.transfer_history.total_duration_ticks).toBe(288);
            });
        });

        describe("insights", () => {
            const insightsOf = (id: string) => alternatives.find(a => a.maker === id)!.insights;
            const insight = (id: string, insight_id: string) => insightsOf(id).find(it => it.id === insight_id);

            it("says how much time the machine has to spare", () => {
                expect(insight("planned-belt-slack", "spare-time")).toMatchObject({
                    scope: "build",
                    title: "The assembling machine 3 that makes flying robot frame has 9 ticks to spare each window cycle",
                    table: { rows: [["assembling machine 3 that makes flying robot frame", "279", "9", "17.4"]] },
                });
            });

            it("lists every ingredient's insertion limit and hands per period", () => {
                expect(insight("planned-belt-slack", "insertion-limits")?.table?.rows).toEqual([
                    ["assembling machine 3 that makes flying robot frame", "steel plate", "1", "6", "inserter that takes steel plate and electric engine unit", "16", "1"],
                    ["assembling machine 3 that makes flying robot frame", "electric engine unit", "1", "6", "inserter that takes steel plate and electric engine unit", "16", "1"],
                    ["assembling machine 3 that makes flying robot frame", "electronic circuit", "3", "18", "inserter that takes electronic circuit and battery", "16", "3"],
                    ["assembling machine 3 that makes flying robot frame", "battery", "2", "12", "inserter that takes electronic circuit and battery", "16", "2"],
                ]);
                expect(insight("planned-belt-slack", "insertion-limits")?.what).toContain("takes electronic circuit only while it holds fewer than 18");
            });

            it("says how long a full output hand takes", () => {
                expect(insight("planned-belt-slack", "output-hand")?.title).toBe("A full hand of flying robot frame takes 139.4 ticks to make");
            });

            // the clock-only run from the staged start drops at 7, 151 where the plan had 5, 149: within the 4 ticks the
            // insight allows, so there is nothing to point out (the prepared build dropped at 7, 19)
            it("points out nothing where the exported clock swings as the plan does", () => {
                expect(insight("planned-belt-slack", "plan-versus-clock")).toBeUndefined();
            });

            it("does not compare shifted swings with the plan they were moved off", () => {
                expect(insight("shifted-swings", "plan-versus-clock")).toBeUndefined();
            });

            it("explains an unstable clock instead of reading build numbers from it", () => {
                const ids = insightsOf("swings-2").map(it => it.id);
                expect(ids).toContain("unstable");
                expect(ids).not.toContain("spare-time");
                expect(insight("swings-2", "unstable")?.title).toBe("This clock underproduces");
                expect(insight("swings-2", "unstable")?.what).toContain("moved 16 of 32 items in a window cycle");
                expect(insight("swings-2", "unstable")?.why).toMatch(/it cannot catch up\.$/);
                expect(insight("swings-2", "unstable")?.explanation).toMatch(/^Use a clock marked Stable\. If none is, lower the setpoint/);
                expect(insight("swings-2", "insertion-limits")?.table?.rows).toHaveLength(4);
            });
        });

        describe("uneven output swings", () => {
            let uneven: ClockAlternative;

            beforeAll(() => {
                uneven = alternatives.find(a => a.maker === "uneven-output")!;
            });

            it("is offered and stable from every start phase checked", () => {
                expect(uneven.verdict).toBe("stable");
                expect(uneven.result.stability_check.as_built?.start_phases_checked).toBe(112);
                expect(uneven.result.stability_check.as_built?.repeat_window_cycles).toBe(1);
            });

            it("moves the second output swing one craft earlier and keeps the first", () => {
                expect(uneven.result.search).toMatchObject({ kind: "moved output swing", picked: { row: 2, setting: -17 } });
                expect(uneven.result.clock_windows["inserter:1"]).toEqual([{ start: 1, end: 13 }, { start: 128, end: 140 }]);
                expect(uneven.description).toContain("Output swing 2 starts 17 ticks earlier than planned.");
            });

            it("lists every position tried with whether it passed", () => {
                const candidates = uneven.result.search!.candidates;
                expect(new Set(candidates.map(it => it.row))).toEqual(new Set([2]));
                expect(candidates.filter(it => it.holds).map(it => it.setting))
                    .toEqual([-70, -52, -35, -17, 17, 35, 52, 70]);
                // 52 works since a machine at its output block crafts the ingredients that reach it, as in game
                expect(candidates.filter(it => !it.holds).map(it => it.setting))
                    .toEqual([-105, -87, 87, 105]);
            });

            it("observes the input windows again for the moved swing", () => {
                expect(uneven.result.clock_windows["inserter:3"]).toEqual([
                    // from the staged start; the prepared build gave 128-144 and 161-177 after the first window
                    { start: 14, end: 46 }, { start: 141, end: 162 },
                ]);
            });
        });

        describe("shifted swings", () => {
            let shifted: ClockAlternative;
            let primary: ClockAlternative;

            beforeAll(() => {
                shifted = alternatives.find(a => a.maker === "shifted-swings")!;
                primary = alternatives.find(a => a.maker === "planned-belt-slack")!;
            });

            it("is offered and stable", () => {
                expect(shifted.verdict).toBe("stable");
                expect(shifted.result.stability_check.as_built?.repeat_window_cycles).toBe(1);
            });

            // the smallest shift that is at least an eighth of the cycle away from the plan and whose neighbours pass too
            it("moves the second output swing and the top-up after it 25 ticks earlier as a block", () => {
                expect(shifted.result.search).toMatchObject({
                    kind: "shifted cycle",
                    picked: { row: 2, setting: -25 },
                    // the round's last planned tick moved from 184 to 181: belt windows close before their last return swing
                    planned_ticks: { start: 145, end: 181 },
                    moved: [
                        { entity_id: EntityId.forInserter(1), item_names: [{ name: "flying-robot-frame", quality: "normal" }] },
                        { entity_id: EntityId.forInserter(3), item_names: [{ name: "battery", quality: "normal" }, { name: "electronic-circuit", quality: "normal" }] },
                    ],
                });
                expect(shifted.description).toContain("The swings planned in clock ticks 145–181 (the inserter that drops flying robot frame; "
                    + "the inserter that takes electronic circuit and battery) start 25 ticks earlier than planned.");
                expect(shifted.result.clock_windows).toEqual({
                    "inserter:1": [{ start: 1, end: 13 }, { start: 120, end: 132 }],
                    "inserter:2": [{ start: 13, end: 37 }],
                    "inserter:3": [{ start: 13, end: 48 }, { start: 132, end: 156 }],
                });
            });

            it("lists the range of shifts that work, the planned position included", () => {
                const candidates = shifted.result.search!.candidates;
                expect(new Set(candidates.map(it => it.row))).toEqual(new Set([2]));
                const stable = candidates.filter(it => it.holds).map(it => it.setting);
                // one unbroken range, checked every 5 ticks; the trimmed windows leave less room to shift on both
                // sides: -65 to 35, where the untrimmed windows reached -65 to 60 (-60 to 30 while a hand after a
                // craft start came a tick late)
                expect(stable).toEqual(Array.from({ length: 21 }, (_, n) => -65 + 5 * n));
                expect(candidates.some(it => !it.holds)).toBe(true);
            });

            it("says which machine limit ends the range on each side", () => {
                expect(shifted.result.search!.earliest).toEqual({
                    setting: -65,
                    is_search_limit: false,
                    notes: ["The inserter that takes electronic circuit and battery waits 10 ticks for the assembling machine 3 that makes flying robot frame to drop below its insertion limit for electronic circuit"],
                });
                expect(shifted.result.search!.latest).toEqual({
                    setting: 35, // 60 with the untrimmed windows, 45 from the prepared build
                    is_search_limit: false,
                    // full output while its output is at the block, then short of ingredients: one 9 tick stop
                    notes: ["The assembling machine 3 that makes flying robot frame is out of ingredients for 9 ticks until these swings arrive"],
                });
            });

            // the search shifts the plan's windows with the room for one more hand added after them; the primary may
            // be a variant with the room inside its windows, which are shorter by that room
            it("keeps the planned windows of the first cycle and the window lengths of the plan it shifts", () => {
                const lengths = (windows: typeof shifted.result.clock_windows) => Object.fromEntries(
                    Object.entries(windows).map(([key, ranges]) => [key, ranges.map(range => range.end - range.start)]));
                const options = { logger: quiet, lane_hand_room: "always" as const };
                const plan = unclockedRun({ ...config, overrides: { ...config.overrides, derive_clock_windows: false } }, options);
                const shifted_plan = Object.fromEntries(Array.from(clockOfPlan(plan, options).windows,
                    ([key, ranges]) => [key, ranges.map(range => ({ start: range.start_inclusive, end: range.end_inclusive }))]));
                expect(lengths(shifted.result.clock_windows)).toEqual(lengths(shifted_plan));
                expect(shifted.inserter_window_count).toBe(primary.inserter_window_count);
            });
        });

        // built by hand and run in game: output swings 116 and 172 ticks apart
        describe("hand-made clock with unevenly spaced output swings", () => {
            let result: BlueprintGenerationResult;

            beforeAll(() => {
                result = clocked({
                    1: [[2, 15], [118, 131]],
                    2: [[15, 35]],
                    3: [[15, 45], [131, 149]],
                });
            });

            it("is stable and repeats every period", () => {
                expect(result.stability_check.holds).toBe(true);
                expect(result.stability_check.repeat_window_cycles).toBe(1);
                expect(result.stability_check.repeat_output_items).toBeUndefined();
            });
        });

        describe("clock that reaches the expected output only every other period", () => {
            let result: BlueprintGenerationResult;

            beforeAll(() => {
                result = clocked({
                    1: [[2, 15], [59, 72]],
                    2: [[15, 35]],
                    3: [[15, 45], [201, 219]],
                });
            });

            it("moves the expected output in the simulated period", () => {
                expect(result.stability_check.actual_output_items).toBe(result.stability_check.expected_output_items);
            });

            it("is unstable because the two periods it repeats over move half of it", () => {
                expect(result.stability_check.repeat_window_cycles).toBe(2);
                expect(result.stability_check.repeat_output_items).toBe(32);
                expect(result.stability_check.holds).toBe(false);
            });
        });
    });
});
