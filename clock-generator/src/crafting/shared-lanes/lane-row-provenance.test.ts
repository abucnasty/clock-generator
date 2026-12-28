import path from "path";
import fs from "fs";
import { itemRef as fixtureItem } from "../../data/item-ref";
import { describe, expect, it } from "vitest";
import { Config, ConfigSchema } from "../../config/schema";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile, parseConfig } from "../../config/loader";
import type { SerializableClockWindows } from "../clock/clock";
import { checkedLanesOf } from "./checked-lanes";
import { rowStatusOf, type CheckedLaneRow, type CheckedLaneRowStatus, type CheckedLanes, type CheckedLaneState } from "./checked-lanes-types";
import { judgeSharedLanes as judgeSharedLanesOnDefault } from "./shared-lane-verdict";
import type { SharedLaneJudgement } from "./shared-lane-verdict-types";
import { sharedLanesNotChecked } from "../assessment";
import { rowMembersOf } from "./shared-lane-model";
import { type LaneRow } from "./shared-lane-layout";
import { lithiumRows } from "../../../tests/configs/lithium-rows";

// The comparison with one copy alone, as the shared-lane verdict tests pin it
const judgeSharedLanes = (...[config, windows, cycle, logger, options]: Parameters<typeof judgeSharedLanesOnDefault>) =>
    judgeSharedLanesOnDefault(config, windows, cycle, logger, { by_rate: false, ...options });
const quiet = { log: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
const HASH = { judged_config_sha256: "0".repeat(64) };

const lanesOf = (config: Config, judged: SharedLaneJudgement | { stopped: ReturnType<typeof sharedLanesNotChecked> } | null, window_cycle_ticks: number, holds = true): CheckedLanes =>
    checkedLanesOf({ config, holds, judged_config: HASH, judged, window_cycle_ticks, copies_trial: null })!;
const rowOf = (lanes: CheckedLanes, key: string): CheckedLaneRow => lanes.rows.find(row => `${row.belt_id}/${row.lane}` === key)!;

/** The config with its lanes' facts by "belt/lane", and its belts' flow where given */
function withLanes(config: Config, facts: Record<string, Record<string, unknown>>, flow?: 0 | 4 | 8 | 12): Config {
    return { ...config, belts: config.belts.map(belt => ({ ...belt, ...(flow !== undefined && [1, 2].includes(belt.id) && { flow_direction: flow }),
        lanes: belt.lanes.map((lane, index) => ({ ...lane, ...(facts[`${belt.id}/${index + 1}`] ?? {}) })) as typeof belt.lanes })) };
}

// abucnasty's chemical science build (shared-lane-verdict.test.ts): 5.5 copies 18 tiles apart, so the sixth copy on each
// lane is a part copy with one of its two takers. Its recorded clocks: Time-Study Windows holds; Coordinated Sources fails copy 2.
describe("the lane rows of the chemical science build of 5.5 copies", async () => {
    const config = await loadConfigFromFile(path.join(__dirname, "..", "fixtures", "chemical-science-120-5.5-copies-one-circuit-lane.json"));
    const clocks: Record<string, { window_cycle_ticks: number; windows: SerializableClockWindows }> =
        JSON.parse(fs.readFileSync(path.join(__dirname, "..", "fixtures", "chemical-science-120-recorded-clocks.json"), "utf8"));
    const dead = { lane_end: { kind: "dead_end" } };
    // dead ends that state no flow: each lane runs both ways along the copies, two runs
    const both_ways = withLanes(config, { "1/1": dead, "1/2": dead, "2/1": dead, "2/2": dead });
    // flowing east, with the circuit lane's end unknown: a reading of it as a dead end and one as an infinite end
    const unknown_end = withLanes(config, { "1/1": dead, "1/2": dead, "2/1": { lane_end: { kind: "unknown" } }, "2/2": dead }, 4);
    const lanesUnder = (on: Config, id: string) => {
        const judged = judgeSharedLanes(on, clocks[id].windows, clocks[id].window_cycle_ticks, quiet);
        return { judged, lanes: lanesOf(on, judged, clocks[id].window_cycle_ticks) };
    };
    const window = [20064, 39776];

    it("lays out each lane run with the copies: its reading, layout, end, flow, copies, step and members, copy 1 first and the part copy last", () => {
        const { lanes } = lanesUnder(both_ways, "time_study_windows");
        const circuit = rowOf(lanes, "2/1");
        const members = (takers: string[]) => [1, 2, 3, 4, 5].map(copy => ({ copy, takers }));
        // the part copy has one of its two takers on the lane: inserter 3, which comes first along the lane either way
        // (the flow names the takers in the order the items pass them: inserter 3 first going east, inserter 6 first going west)
        expect(circuit.layouts).toEqual([
            { reading: 0, layout_index: 0, run_as: "dead_end", flow: { x: 1, y: 0 }, copies: 6, step_tiles: 18, step_stated: true,
                members: [...members(["inserter:3", "inserter:6"]), { copy: 6, takers: ["inserter:3"] }] },
            { reading: 0, layout_index: 1, run_as: "dead_end", flow: { x: -1, y: 0 }, copies: 6, step_tiles: 18, step_stated: true,
                members: [...members(["inserter:6", "inserter:3"]), { copy: 6, takers: ["inserter:6"] }] },
        ]);
        expect(rowOf(lanes, "1/1").layouts![0].members.at(-1)).toEqual({ copy: 6, takers: ["inserter:7"] });
    });

    it("gives a row that holds every run that ran its lane, with the judged window and its window cycles", () => {
        const { lanes } = lanesUnder(both_ways, "time_study_windows");
        for (const key of ["1/1", "1/2", "2/1", "2/2"]) {
            const row = rowOf(lanes, key);
            expect([row.state.kind, row.status]).toEqual(["holds", "holds"]);
            expect(row.provenance).toEqual({ run_kind: "copies_lanes", longer_run: false, runs: [
                { reading: 0, layout_index: 0, run_as: "dead_end", flow: { x: 1, y: 0 }, window_cycles: 56, judged_window: window, judge_mode: "alone_comparison", output_belt: false, output_lines: false },
                { reading: 0, layout_index: 1, run_as: "dead_end", flow: { x: -1, y: 0 }, window_cycles: 56, judged_window: window, judge_mode: "alone_comparison", output_belt: false, output_lines: false },
            ] });
            // [from, to): the start is before the end
            for (const run of row.provenance.runs) expect(run.judged_window[0]).toBeLessThan(run.judged_window[1]);
        }
    });

    it("gives a short row the runs its losses stood in, not every run of its lane", () => {
        const { judged, lanes } = lanesUnder(unknown_end, "time_study_windows");
        // two runs ran every lane: the unknown end as a dead end (reading 0) and as an infinite end (reading 1); copy 6 is short in the second only
        expect(judged.provenance!.runs.map(run => [run.reading, run.layout_index, run.lanes])).toEqual([[0, 0, ["1/1", "1/2", "2/1", "2/2"]], [1, 0, ["1/1", "1/2", "2/1", "2/2"]]]);
        const circuit = rowOf(lanes, "2/1");
        expect([circuit.state.kind, circuit.status]).toEqual(["short", "failed"]);
        expect(circuit.provenance.runs.map(run => [run.reading, run.layout_index, run.run_as])).toEqual([[1, 0, "infinite"]]);
        expect(rowOf(lanes, "1/1").provenance.runs.map(run => [run.reading, run.layout_index, run.run_as])).toEqual([[1, 0, "dead_end"]]);
        // the layouts are still every run that ran the lane, the unknown end as each end
        expect(circuit.layouts!.map(layout => [layout.reading, layout.run_as])).toEqual([[0, "dead_end"], [1, "infinite"]]);
    });

    it("gives no layout and no run to a row checked by rate", () => {
        const { lanes } = lanesUnder(both_ways, "coordinated_sources");
        const output = rowOf(lanes, "3/1");
        expect([output.state.kind, output.status, output.layouts, output.provenance]).toEqual(["rate_fits", "rate_fits", undefined, { run_kind: "rate_sum", runs: [] }]);
        expect(rowOf(lanes, "2/1").status).toBe("failed");
    });
});

// a build of three copies on one shared iron plate lane, gears dropped onto a plain belt (checked-lanes.test.ts)
const gears = (more: Partial<Config> = {}) => ConfigSchema.parse({
    setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 3, copies: 3, copy_offset: { x: 4, y: 0 } },
    machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: "normal" }, crafting_speed: 1, productivity: 0 }],
    belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: fixtureItem("iron-plate"), stack_size: 4, lane_end: { kind: "dead_end" } }, { ingredient: null, stack_size: 4 }] },
        { id: 2, type: "turbo-transport-belt", lanes: [{ ingredient: fixtureItem("iron-gear-wheel"), stack_size: 4 }, { ingredient: fixtureItem("iron-gear-wheel"), stack_size: 4 }] }],
    inserters: [{ id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 } }, { id: 2, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 2 } }],
    ...more,
}) as Config;

describe("the lane rows that were not run or not checked", () => {
    it("carry no run and no layout", () => {
        const not_run = lanesOf(gears(), null, 60, false);
        const stopped = lanesOf(gears(), { stopped: sharedLanesNotChecked("Lane 1 of belt 9 is not in the config") }, 60);
        for (const row of [...not_run.rows, ...stopped.rows.filter(it => it.state.kind === "not_checked")]) {
            expect(row.provenance).toEqual({ run_kind: "none", runs: [] });
            expect(row.layouts).toBeUndefined();
        }
        expect(not_run.rows.map(row => row.status)).toEqual(["not_run", "not_run", "not_run"]);
    });
});

describe("the status of a lane row", () => {
    // a record over every kind of state: a kind added to CheckedLaneState without a status here does not compile
    const STATUS: Record<CheckedLaneState["kind"], CheckedLaneRowStatus> = {
        holds: "holds", short: "failed", join_full: "failed", takes_less: "failed", rate_fits: "rate_fits", not_checked: "not_checked", not_run: "not_run",
    };

    it("is given for every kind of state, and a kind with none throws", () => {
        for (const [kind, status] of Object.entries(STATUS)) expect(rowStatusOf({ kind } as CheckedLaneState)).toBe(status);
        expect(() => rowStatusOf({ kind: "a_new_kind" } as unknown as CheckedLaneState)).toThrow(/a lane row state with no status: a_new_kind/);
    });

    it("is not checked or not run only with the code of the reason in the state", () => {
        // the type holds the code on both kinds
        const codes: [Extract<CheckedLaneState, { kind: "not_checked" }>["reason"]["code"], Extract<CheckedLaneState, { kind: "not_run" }>["reason"]["code"]] = ["check_stopped", "one_copy_does_not_hold"];
        expect(codes).toHaveLength(2);
        const buffer = gears({
            belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: fixtureItem("iron-plate"), stack_size: 4 }, { ingredient: fixtureItem("iron-gear-wheel"), stack_size: 4 }] }] as Config["belts"],
            inserters: [{ id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 } }, { id: 2, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 } }] as Config["inserters"],
        });
        const rows = [
            ...lanesOf(gears(), null, 60, false).rows,
            ...lanesOf(gears(), { stopped: sharedLanesNotChecked("Lane 1 of belt 9 is not in the config") }, 60).rows,
            ...lanesOf(gears(), { stopped: sharedLanesNotChecked("a run of the copies with a made-up entity (not ported)", "missing_feature") }, 60).rows,
            ...lanesOf(buffer, { losses: [], loss_facts: [], fast_check_passes: true, simulated: false, longer_run: false, lanes: [] }, 60).rows,
        ].filter(row => row.status === "not_checked" || row.status === "not_run");
        expect(new Set(rows.map(row => row.state.kind === "not_checked" || row.state.kind === "not_run" ? row.state.reason.code : "none")))
            .toEqual(new Set(["one_copy_does_not_hold", "check_stopped", "missing_feature", "build_drops_onto_belt"]));
        for (const row of rows) expect(typeof (row.state as { reason: { code: unknown } }).reason.code).toBe("string");
    });
});

describe("the provenance of a row of the output belt", () => {
    it("is the run of one copy on its output belt in a build of one copy that shares no lane", async () => {
        const sample = await loadConfigFromFile(config_paths.LITHIUM_PLATE_80_SILO_CHEST);
        const clocks = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "fixtures", "lithium-plate-80-recorded-clocks.json"), "utf8"));
        const clock = clocks.short_in_game;
        const config = lithiumRows(sample, "as built");
        const under = clock.output_swings === undefined ? config : { ...config, overrides: { ...config.overrides, terminal_swing_count: clock.output_swings } };
        const lanes = lanesOf(under, judgeSharedLanes(under, clock.windows, clock.window_cycle_ticks, quiet), clock.window_cycle_ticks);
        const ran = lanes.rows.filter(row => row.provenance.run_kind !== "rate_sum" && row.provenance.run_kind !== "none");
        expect(ran.length).toBeGreaterThan(0);
        for (const row of ran) {
            expect(row.provenance.run_kind).toBe("output_belt_alone");
            expect(row.provenance.runs.length).toBeGreaterThan(0);
            expect(row.provenance.runs.every(run => run.output_belt)).toBe(true);
        }
        expect(ran.some(row => row.status === "failed")).toBe(true);
    });

    it("is the failing run of the copies at a full join, and the statuses of the output lines on a config that states them", async () => {
        // automation science 240 from the cold start, Takt Batches as measured: copies 4 and 8 full at their joins (shared-lane-verdict.test.ts)
        const sample = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
        const cold = { ...sample, overrides: { ...sample.overrides, judged_start: "cold" as const } };
        const windows: SerializableClockWindows = { "inserter:2": [{ start: 1, end: 37 }, { start: 109, end: 145 }],
            "inserter:1": [{ start: 13, end: 38 }, { start: 42, end: 65 }, { start: 133, end: 154 }, { start: 181, end: 193 }] };
        const belt = lanesOf(cold, judgeSharedLanes(cold, windows, 216, quiet), 216);
        const join = rowOf(belt, "2/1");
        expect([join.state.kind, join.status, join.provenance.run_kind, join.layouts]).toEqual(["join_full", "failed", "copies_lanes", undefined]);
        expect(join.provenance.runs.length).toBeGreaterThan(0);
        expect(join.provenance.runs.every(run => run.output_belt)).toBe(true);
        expect(belt.output_lines_statuses).toBeUndefined();
        // the input lane the waiting copies take less from: the runs of the losses at their joins, and the lane's layouts
        const input = rowOf(belt, "1/1");
        expect([input.state.kind, input.status, input.provenance.run_kind]).toEqual(["takes_less", "failed", "copies_lanes"]);
        expect(input.provenance.runs.map(run => [run.reading, run.layout_index])).toEqual(join.provenance.runs.map(run => [run.reading, run.layout_index]));
        expect(input.layouts!.length).toBeGreaterThan(0);
        expect(input.layouts!.map(layout => [layout.reading, layout.layout_index])).toEqual(expect.arrayContaining(input.provenance.runs.map(run => [run.reading, run.layout_index])));

        // the same build with its output belt written as output lines (src/entities/belt/join/fixtures/converted-output-lines)
        const raw = JSON.parse(fs.readFileSync(config_paths.AUTOMATION_SCIENCE_240, "utf8"));
        const section = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "entities", "belt", "join", "fixtures", "converted-output-lines", "automation-240.json"), "utf8"));
        const { output_belt: _output_belt, ...without } = raw;
        const lined = await parseConfig(JSON.stringify({ ...without, output_lines: section, overrides: { ...raw.overrides, judged_start: "cold" } }));
        const lanes = lanesOf(lined, judgeSharedLanes(lined, windows, 216, quiet), 216);
        expect(lanes.output_lines_statuses!.length).toBeGreaterThan(0);
        const terminal = lanes.rows.filter(row => row.output_lines_statuses !== undefined);
        expect(terminal.length).toBeGreaterThan(0);
        for (const row of terminal) {
            expect(row.output_lines_statuses!.length).toBeGreaterThan(0);
            for (const status of row.output_lines_statuses!) expect(lanes.output_lines_statuses).toContainEqual(status);
            expect(row.provenance.runs.every(run => run.output_lines)).toBe(true);
        }
    });
});

describe("the members of each copy on a lane of a row", () => {
    it("are one entry a copy, 1 first, the takers in the order of the flow, with the part copy's takers only and none for a copy that takes from its own stock", () => {
        const taker = (copy: number, inserter_id: string) => ({ copy, inserter_id }) as unknown as LaneRow["takers"][number];
        // 3.5 copies with two takers each, read off the flow: the part copy (copy 4) has one; copy 3 takes from a stock of its own
        const row = { belt_id: 1, lane: 1, length_tiles: 16, copies: 4, flow: { x: 1, y: 0 }, step_tiles: 4, step_stated: true,
            takers: [taker(0, "inserter:2"), taker(0, "inserter:5"), taker(1, "inserter:2"), taker(1, "inserter:5"), taker(3, "inserter:2")] } as unknown as LaneRow;
        expect(rowMembersOf(row)).toEqual([
            { copy: 1, takers: ["inserter:2", "inserter:5"] },
            { copy: 2, takers: ["inserter:2", "inserter:5"] },
            { copy: 3, takers: [] },
            { copy: 4, takers: ["inserter:2"] },
        ]);
    });
});
