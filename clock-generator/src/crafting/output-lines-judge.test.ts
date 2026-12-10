import { describe, expect, it } from "vitest";
import { automationRow } from "../../tests/configs/automation-row";
import type { Config } from "../config/schema";
import type { OutputLines } from "../config/output-lines";
import { quiet } from "./generate-blueprint-test-helpers";
import { verdictWithCopies } from "./copies-verdict";
import { modelLanesOf } from "./shared-lane-lanes";
import { judgeSharedLanes, ladderInputsOf, runAlone, sharedLaneRunsOf, shortfallsSpanOf } from "./shared-lane-verdict";

/**
 * Two copies of a row of three automation science assemblers, 27 tiles apart, at 160 a second (80 each, the sample's
 * 26.7 an assembler). Each copy's three output inserters drop onto a buffer belt of their own copy; the buffer side-loads
 * onto the output line, copy 1's upstream of copy 2's, and the line ends in a loader. A turbo lane at stacks of 4 takes 120
 * a second: copy 1's 80 leaves 40 for copy 2, which needs 80, so copy 2 waits at its merge and falls behind; copy 1 does not.
 */
const PITCH = 9, TILE = 256, MACHINES = 3;
const BUFFER = MACHINES * PITCH * TILE;
const OUTPUT_INSERTERS = [2, 4, 6];

const outputLines: OutputLines = {
    lines: [
        { id: "buffer of copy 1", length: BUFFER },
        { id: "buffer of copy 2", length: BUFFER },
        { id: "output line at copy 1", length: TILE, feeds: "output line at copy 2" },
        { id: "output line at copy 2", length: TILE, feeds: "drain" },
        { id: "drain", length: 128, end: "loader" },
    ],
    side_loads: [
        { sender: "buffer of copy 1", receiver: "output line at copy 1", side: "downstream", onto: "belt" },
        { sender: "buffer of copy 2", receiver: "output line at copy 2", side: "downstream", onto: "belt" },
    ],
    splitters: [],
    // each assembler's output inserter at the middle of its own tile, the first the furthest from the buffer's end
    drops: [1, 2].flatMap(copy => OUTPUT_INSERTERS.map((inserter, k) => ({
        inserter, copy, entity: null, line: `buffer of copy ${copy}`, spot: BUFFER - TILE / 2 - k * PITCH * TILE }))),
    terminal_lanes: [{ line: "drain", belt: 2, lane: 1, physical: 1 }],
    copies: 2,
    fallbacks: [],
};

/** The row with the copies on its input belt (a lane the copies share), or each assembler fed from an infinity chest of its own */
function twoCopies(shared_input: boolean): Config {
    const row = automationRow({ machines: MACHINES, pitch: PITCH, copies: 2, copy_offset: { x: MACHINES * PITCH, y: 0 }, items_per_second: 160,
        input: { belt: "turbo-transport-belt", lane_end: "infinite" } });
    const config = { ...row, overrides: { terminal_swing_count: 1 }, output_lines: outputLines } as Config;
    if (shared_input) return config;
    const chests = config.machines.map(machine => ({ type: "infinity-chest" as const, id: machine.id, remove_unfiltered_items: false,
        item_filter: [{ item_name: "iron-gear-wheel", request_count: 100 }, { item_name: "copper-plate", request_count: 100 }],
        position: { x: machine.position!.x, y: -2.5 } }));
    const inserters = config.inserters.map(inserter => inserter.source.type === "belt" && inserter.sink.type === "machine"
        ? { ...inserter, source: { type: "chest" as const, id: inserter.sink.id } } : inserter);
    return { ...config, chests, inserters, belts: config.belts.filter(belt => belt.id !== 1) } as Config;
}

// the windows of the automation science sample's clock (copies-verdict.test.ts): one input swing and two output swings in 72 ticks
const windows = Object.fromEntries([
    ...[1, 3, 5].map(id => [`inserter:${id}`, [{ start: 1, end: 24 }]] as const),
    ...OUTPUT_INSERTERS.map(id => [`inserter:${id}`, [{ start: 0, end: 3 }, { start: 36, end: 39 }]] as const),
]);
const WINDOW_CYCLE = 72;

describe("a build of two copies whose output lines hold copy 2 back at its merge", () => {
    it.each([false, true])("routes copy 2's miss into the losses and holds copy 1 (a lane shared on the input: %s)", shared_input => {
        const config = twoCopies(shared_input);
        expect(modelLanesOf(config).length > 0).toBe(shared_input);
        const judgement = judgeSharedLanes(config, windows, WINDOW_CYCLE, quiet, { by_rate: false });
        expect(judgement.simulated).toBe(true);
        expect(judgement.losses.length).toBeGreaterThan(0);
        expect(judgement.losses.every(loss => loss.copy === 2)).toBe(true);
        for (const loss of judgement.losses) {
            expect(loss.on_output_belt).toBe(true);
            expect(loss.behind?.kind).toBe("output_inserter");
            expect(OUTPUT_INSERTERS).toContain(loss.behind?.id);
        }
        // the miss by inserter and copy, at the merge of copy 2's buffer
        const misses = judgement.output_lines?.misses ?? [];
        expect(misses.length).toBeGreaterThan(0);
        expect(misses.every(miss => miss.copy === 2 && OUTPUT_INSERTERS.includes(miss.inserter))).toBe(true);
        expect(misses[0].join).toEqual({ kind: "side_load", sender: "buffer of copy 2", receiver: "output line at copy 2" });
        const verdict = verdictWithCopies({ config, windows, window_cycle_ticks: WINDOW_CYCLE, expected_output_items: 0 }, () => true, false, "test", quiet,
            { sharedLanes: () => judgement, trials: () => { throw new Error("no trials"); } });
        expect(verdict.holds).toBe(false);
    });
});

describe("the evidence of the output lines over the ticks the verdict judged", () => {
    it("gives the window of the shortfall judge, which reads the earlier of the run alone's and the copies' last ticks", () => {
        const config = twoCopies(true);
        const { lanes, windows: ranges, window_cycles, ends, output_ids } = ladderInputsOf(config, windows, WINDOW_CYCLE);
        const [{ under, layouts }] = sharedLaneRunsOf(config).readings;
        const taker_ids = [...new Set(layouts[0].rows.flatMap(row => row.takers.map(taker => taker.inserter_id)))];
        // the run alone is shorter than the run of the copies: the judge reads up to its last tick
        const alone = runAlone(under, taker_ids, ranges, WINDOW_CYCLE, 2 * window_cycles, quiet, output_ids);
        const span = shortfallsSpanOf(under, lanes, layouts[0], alone, ranges, WINDOW_CYCLE, 4 * window_cycles, quiet, ends);
        expect(span.last_tick).toBe(alone.last_tick);
        expect(span.run.output_lines?.window).toEqual([span.run.from, span.run.to]);
    });
});
