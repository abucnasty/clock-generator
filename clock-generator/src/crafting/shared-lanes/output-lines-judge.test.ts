import { afterEach, describe, expect, it, vi } from "vitest";
import { automationRow } from "../../test-data/automation-row";
import type { Config } from "../../config/schema";
import type { OutputLines } from "../../config/output-lines";
import { quiet } from "../generate-blueprint-test-helpers";
import { verdictWithCopies } from "./copies-verdict";
import { modelLanesOf } from "./shared-lane-lanes";
import { outputLinesEvidenceOf, queuedHandsOf } from "../plan/core-result";
import { judgedWithLines, judgeSharedLanes, ladderInputsOf, linesJudgedIn, type JudgedLoss } from "./shared-lane-verdict";
import { sharedLaneRunsOf } from "./shared-lane-layout";
import { copiesSpanOf, deliveredRunOf, ladderRunOf, runAlone, shortfallsSpanOf, targetRatesOf, type RunOfCopies, type TargetRates } from "./shared-lane-verdict-runs";
import { copyLaneTakes, type CopyMade } from "./shared-lane-verdict-types";
import type * as RunBackend from "../plan/run-backend";

/**
 * The runs of the copies the judge asks of the run seam, made here from hands given by the test (`seam.runs`); with none
 * given, the runs as they are. `lines`: the run with the config's output lines, else without them; each run is read over
 * the second half of its window cycles, [from, to).
 */
interface SeamRuns {
    made(lines: boolean, window_cycles: number, from: number, to: number): CopyMade[];
    member(window_cycles: number, from: number, to: number): unknown;
}
const seam = vi.hoisted(() => ({ runs: undefined as SeamRuns | undefined }));
const SEAM_CYCLE = 72;
/** The ticks of a run of `window_cycles` window cycles of 72 ticks that the judge reads: its last tick and the judged span */
const seamTicks = (window_cycles: number) => ({ last_tick: window_cycles * SEAM_CYCLE, from: window_cycles / 2 * SEAM_CYCLE, to: window_cycles * SEAM_CYCLE });
vi.mock("../plan/run-backend", async importOriginal => {
    const actual = await importOriginal<typeof RunBackend>();
    const linesIn = (input: RunBackend.CopiesSeamInput) => actual.statesOutputLines(input.record_config as { output_lines?: unknown });
    const takenOf = (runs: SeamRuns, lines: boolean, window_cycles: number) => {
        const { last_tick, from, to } = seamTicks(window_cycles);
        return { takes: [], made: runs.made(lines, window_cycles, from, to), last_tick, stops: [], taker_hands: new Map(),
            ...(lines && { output_lines: runs.member(window_cycles, from, to) }) };
    };
    return {
        ...actual,
        copiesSpanRun: ((input, read) => {
            const runs = seam.runs;
            if (runs === undefined) return actual.copiesSpanRun(input, read);
            const window_cycles = Number(input.options.simulate_window_cycles), lines = linesIn(input);
            const { last_tick, from, to } = seamTicks(window_cycles);
            return read(runs.made(lines, window_cycles, from, to) as never, last_tick, undefined, lines ? runs.member(window_cycles, from, to) : undefined);
        }) as typeof actual.copiesSpanRun,
        copiesTakesRun: ((input) => {
            const runs = seam.runs;
            if (runs === undefined) return actual.copiesTakesRun(input);
            return takenOf(runs, linesIn(input), Number(input.options.simulate_window_cycles)) as never;
        }) as typeof actual.copiesTakesRun,
        aloneLaneRun: ((input) => seam.runs === undefined ? actual.aloneLaneRun(input)
            : { recorders: new Map(), last_tick: 1e9, handOf: () => 1 } as never) as typeof actual.aloneLaneRun,
        // the ladder as the core runs it: each end read and judged in turn, and the run of four times the first end's window
        // cycles where the judge goes on at both
        ladderLaneRun: ((parts, judge) => {
            const runs = seam.runs;
            if (runs === undefined) return actual.ladderLaneRun(parts, judge);
            const spans = [];
            for (const window_cycles of parts.window_cycles) {
                const { last_tick, from, to } = seamTicks(window_cycles);
                const span = parts.spanOf(runs.made(true, window_cycles, from, to) as never, last_tick, undefined, runs.member(window_cycles, from, to));
                spans.push(span);
                if (!judge(span, window_cycles)) return { spans };
            }
            return { spans, four: parts.fourOf(takenOf(runs, true, 2 * parts.window_cycles[1]) as never) };
        }) as typeof actual.ladderLaneRun,
    };
});

/**
 * Two copies of a row of three automation science assemblers, 28 tiles apart, at 160 a second (80 each, the sample's
 * 26.7 an assembler). Each copy's output inserters drop onto a buffer belt of their own copy; the buffer side-loads onto
 * the output line, copy 1's upstream of copy 2's, and the line ends in a loader. Copy 2's first output inserter drops
 * onto a line of its own to a loader, so its first assembler never waits. A turbo lane at stacks of 4 takes 120 a second:
 * copy 1's 80 leaves 40 for copy 2's other two, which need 53.3, so they wait at their merge and fall behind; copy 1 waits
 * at its own merge too, but does not fall behind. The copies stand 28 tiles apart, not the row's 27: at 27 tiles, 216 ticks
 * of a turbo belt (1/8 tile a tick) or three window cycles of 72, copy 2's input taker on the shared lane is short in the
 * run, which takes the judge to the input lane's losses instead.
 */
const PITCH = 9, TILE = 256, MACHINES = 3;
const BUFFER = MACHINES * PITCH * TILE;
const OUTPUT_INSERTERS = [2, 4, 6];

const output_lines: OutputLines = {
    lines: [
        { id: "buffer of copy 1", length: BUFFER },
        { id: "buffer of copy 2", length: BUFFER },
        { id: "output line at copy 1", length: TILE, feeds: "output line at copy 2" },
        { id: "output line at copy 2", length: TILE, feeds: "drain" },
        { id: "drain", length: 128, end: "loader" },
        { id: "own line of copy 2", length: 2 * TILE, end: "loader" },
    ],
    side_loads: [
        { sender: "buffer of copy 1", receiver: "output line at copy 1", side: "downstream", onto: "belt" },
        { sender: "buffer of copy 2", receiver: "output line at copy 2", side: "downstream", onto: "belt" },
    ],
    splitters: [],
    // each assembler's output inserter at the middle of its own tile, the first the furthest from the buffer's end
    drops: [1, 2].flatMap(copy => OUTPUT_INSERTERS.map((inserter, k) => copy === 2 && k === 0
        ? { inserter, copy, entity: null, line: "own line of copy 2", spot: TILE / 2 }
        : { inserter, copy, entity: null, line: `buffer of copy ${copy}`, spot: BUFFER - TILE / 2 - k * PITCH * TILE })),
    terminal_lanes: [{ line: "drain", belt: 2, lane: 1, physical: 1 }, { line: "own line of copy 2", belt: 2, lane: 1, physical: 2 }],
    copies: 2,
    fallbacks: [],
};

/**
 * The lines the other way round: copy 2's buffer side-loads upstream of copy 1's, and copy 1's first output inserter has the
 * line of its own. Copy 2's 80 a second go first; copy 1's other two wait at their merge and fall behind.
 */
const copy_one_held: OutputLines = {
    lines: [
        { id: "buffer of copy 1", length: BUFFER },
        { id: "buffer of copy 2", length: BUFFER },
        { id: "output line at copy 2", length: TILE, feeds: "output line at copy 1" },
        { id: "output line at copy 1", length: TILE, feeds: "drain" },
        { id: "drain", length: 128, end: "loader" },
        { id: "own line of copy 1", length: 2 * TILE, end: "loader" },
    ],
    side_loads: output_lines.side_loads,
    splitters: [],
    drops: [1, 2].flatMap(copy => OUTPUT_INSERTERS.map((inserter, k) => copy === 1 && k === 0
        ? { inserter, copy, entity: null, line: "own line of copy 1", spot: TILE / 2 }
        : { inserter, copy, entity: null, line: `buffer of copy ${copy}`, spot: BUFFER - TILE / 2 - k * PITCH * TILE })),
    terminal_lanes: [{ line: "drain", belt: 2, lane: 1, physical: 1 }, { line: "own line of copy 1", belt: 2, lane: 1, physical: 2 }],
    copies: 2,
    fallbacks: [],
};

/** The section with the loader end of each line named taken off: a line with no way on, which the run refuses */
function broken(...lines: string[]): OutputLines {
    const section = structuredClone(output_lines) as OutputLines & { lines: { id: string; end?: string }[] };
    for (const id of lines) delete section.lines.find(line => line.id === id)!.end;
    return section;
}

/**
 * The row with each assembler fed from an infinity chest of its own, or (`shared_input`) the first assembler of each copy
 * fed from the input belt instead, a lane the copies share with room for both (53.3 a second of each ingredient)
 */
function twoCopies(shared_input: boolean, lines: OutputLines = output_lines, offset = MACHINES * PITCH + 1): Config {
    const row = automationRow({ machines: MACHINES, pitch: PITCH, copies: 2, copy_offset: { x: offset, y: 0 }, items_per_second: 160,
        input: { belt: "turbo-transport-belt", lane_end: "infinite" } });
    const config = { ...row, overrides: { terminal_swing_count: 1 }, output_lines: lines } as Config;
    const on_belt = new Set(shared_input ? [config.machines[0].id] : []);
    const chests = config.machines.filter(machine => !on_belt.has(machine.id)).map(machine => ({ type: "infinity-chest" as const, id: machine.id,
        remove_unfiltered_items: false,
        item_filter: [{ item_name: { name: "iron-gear-wheel", quality: "normal" }, request_count: 100 }, { item_name: { name: "copper-plate", quality: "normal" }, request_count: 100 }],
        position: { x: machine.position!.x, y: -2.5 } }));
    const inserters = config.inserters.map(inserter => inserter.source.type === "belt" && inserter.sink.type === "machine" && !on_belt.has(inserter.sink.id)
        ? { ...inserter, source: { type: "chest" as const, id: inserter.sink.id } } : inserter);
    return { ...config, chests, inserters, belts: shared_input ? config.belts : config.belts.filter(belt => belt.id !== 1) } as Config;
}

// the windows of the automation science sample's clock (copies-verdict.test.ts): one input swing and two output swings in 72 ticks
const windows = Object.fromEntries([
    ...[1, 3, 5].map(id => [`inserter:${id}`, [{ start: 1, end: 24 }]] as const),
    ...OUTPUT_INSERTERS.map(id => [`inserter:${id}`, [{ start: 0, end: 3 }, { start: 36, end: 39 }]] as const),
]);
const WINDOW_CYCLE = 72;

describe("a build of two copies whose output lines hold copy 2 back at its merge", () => {
    it.each([[false, false], [true, false], [false, true], [true, true]])("routes copy 2's miss into the losses and holds copy 1 (a lane shared on the input: %s, judged by rate: %s)", (shared_input, by_rate) => {
        const config = twoCopies(shared_input);
        expect(modelLanesOf(config).length > 0).toBe(shared_input);
        const judgement = judgeSharedLanes(config, windows, WINDOW_CYCLE, quiet, { by_rate });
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
        // each terminal line with the hands the plan puts down there and fewer crossed: the drain takes copy 2's other two
        // short, its own line all of copy 2's first
        const deliveries = new Map(judgement.output_lines!.deliveries.map(delivery => [delivery.line, delivery]));
        expect([...deliveries.keys()].sort()).toEqual(["drain", "own line of copy 2"]);
        expect(deliveries.get("drain")!.expected).toBeGreaterThan(deliveries.get("drain")!.crossed + 1);
        expect(deliveries.get("own line of copy 2")!.expected).toBeGreaterThan(0);
        const verdict = verdictWithCopies({ config, windows, window_cycle_ticks: WINDOW_CYCLE, expected_output_items: 0 }, () => true, false, "test", quiet,
            { sharedLanes: () => judgement, trials: () => { throw new Error("no trials"); } });
        expect(verdict.holds).toBe(false);
    });
});

describe("the rate judge with a loss on the input lane and a miss at a merge of another copy", () => {
    it("names copy 2's input loss and copy 1's miss at its merge, by the inserter's own wait", () => {
        // 27 tiles apart: copy 2's first input taker on the shared lane is short, and copy 1 waits at its merge
        const config = twoCopies(true, copy_one_held, MACHINES * PITCH);
        const judgement = judgeSharedLanes(config, windows, WINDOW_CYCLE, quiet, { by_rate: true });
        expect(judgement.by_rate).toEqual({ spans: [120, 240, 480] });
        const input = judgement.losses.filter(loss => loss.on_output_belt !== true);
        expect(input.length).toBeGreaterThan(0);
        expect(input.every(loss => loss.copy === 2 && loss.belt_id === 1)).toBe(true);
        // the graph miss of copy 1 is a loss on the output belt, by its output inserter furthest behind
        const merged = judgement.losses.filter(loss => loss.on_output_belt === true);
        expect(merged.map(loss => [loss.copy, loss.behind?.kind])).toEqual([[1, "output_inserter"]]);
        const misses = judgement.output_lines?.misses ?? [];
        expect(misses.map(miss => [miss.inserter, miss.copy])).toEqual([[merged[0].behind!.id, 1]]);
        // its join and tick are its own first wait's, at copy 1's merge
        const own = judgement.output_lines!.waits.find(wait => wait.inserter === misses[0].inserter && wait.copy === 1);
        expect(misses[0].join).toEqual({ kind: "side_load", sender: "buffer of copy 1", receiver: "output line at copy 1" });
        expect(misses[0].tick).toBe(own?.start);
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
        // nothing after the judged window's end: the run of the copies goes on past it
        const waits = span.run.output_lines!.waits;
        expect(waits.length).toBeGreaterThan(0);
        expect(waits.every(wait => wait.start < span.run.to && (wait.recovery === "open" || wait.recovery < span.run.to))).toBe(true);
        expect(span.run.output_lines!.deliveries.every(delivery => delivery.crossed > 0)).toBe(true);
    });

    it("is read at every end of the ladder as the run made for that end reads it", () => {
        const config = twoCopies(true);
        const { lanes, windows: ranges, window_cycles, ends, output_ids } = ladderInputsOf(config, windows, WINDOW_CYCLE);
        const [{ under, layouts }] = sharedLaneRunsOf(config).readings;
        const taker_ids = [...new Set(layouts[0].rows.flatMap(row => row.takers.map(taker => taker.inserter_id)))];
        const alone = runAlone(under, taker_ids, ranges, WINDOW_CYCLE, 4 * window_cycles, quiet, output_ids);
        const ladder = ladderRunOf(under, lanes, layouts[0], ranges, WINDOW_CYCLE, window_cycles, quiet, ends, null, () => true, () => alone);
        expect(ladder.spans).toHaveLength(2);
        ladder.spans.forEach((span, at) => {
            const made = copiesSpanOf(under, layouts[0], ranges, WINDOW_CYCLE, (at + 1) * window_cycles, quiet, ends);
            expect(span.run.output_lines).toBeDefined();
            expect(span.run.output_lines).toEqual(made.run.output_lines);
        });
        const four = shortfallsSpanOf(under, lanes, layouts[0], alone, ranges, WINDOW_CYCLE, 4 * window_cycles, quiet, ends);
        expect(ladder.four?.run.output_lines).toEqual(four.run.output_lines);
        // an earlier end reads fewer hands than a later one
        expect(ladder.spans[0].run.output_lines!.window[1]).toBeLessThan(ladder.spans[1].run.output_lines!.window[1]);
    });
});

describe("output lines the run of the copies does not take", () => {
    it("give their runtime records in the judgement where every component is refused, and the build is judged as one with no output belt", () => {
        const config = { ...twoCopies(false), output_lines: broken("drain", "own line of copy 2") } as Config;
        const judgement = judgeSharedLanes(config, windows, WINDOW_CYCLE, quiet, { by_rate: false });
        expect(judgement.simulated).toBe(false);
        expect(judgement.losses).toEqual([]);
        const statuses = judgement.output_lines?.statuses ?? [];
        expect(statuses).toHaveLength(6);
        expect(statuses.every(it => it.status === "fallback" && it.rule === "runtime-refused")).toBe(true);
    });

    it("with a lane the copies share, judged by rate: one runtime record for each drop, and the judgement of the build with no output section", () => {
        const config = { ...twoCopies(true), output_lines: broken("drain", "own line of copy 2") } as Config;
        const judgement = judgeSharedLanes(config, windows, WINDOW_CYCLE, quiet, { by_rate: true });
        const statuses = judgement.output_lines?.statuses ?? [];
        expect(statuses.map(it => `${it.inserter}/${it.copy}`).sort()).toEqual(output_lines.drops.map(drop => `${drop.inserter}/${drop.copy}`).sort());
        expect(statuses.every(it => it.status === "fallback" && it.rule === "runtime-refused")).toBe(true);
        const { output_lines: _lines, ...without } = config as Config & { output_lines?: unknown };
        const { output_lines: _member, provenance, ...rest } = judgement;
        const { provenance: provenance_without, ...rest_without } = judgeSharedLanes(without as Config, windows, WINDOW_CYCLE, quiet, { by_rate: true });
        expect(rest).toEqual(rest_without);
        // the provenance names the section each run read: the output lines here, none without them; the rest of it is the same
        expect(provenance!.output_lines_run).toBe(0);
        expect(provenance!.runs[0].output_lines).toBe(true);
        expect(provenance_without!.output_lines_run).toBeUndefined();
        expect(provenance_without!.runs.some(run => run.output_lines)).toBe(false);
        const sectionApart = (of: NonNullable<typeof provenance>) => ({ ...of, output_lines_run: undefined, runs: of.runs.map(run => ({ ...run, output_lines: false })) });
        expect(sectionApart(provenance!)).toEqual(sectionApart(provenance_without!));
    });

    it("are refused with words in a run of other copies than they hold", () => {
        const config = twoCopies(false);
        const { windows: ranges, window_cycles, ends } = ladderInputsOf(config, windows, WINDOW_CYCLE);
        expect(() => copyLaneTakes(config, ranges, WINDOW_CYCLE, { rows: [], copies: { later: [] } }, window_cycles, quiet, ends))
            .toThrow(/The output lines hold 2 copies, and the run of the copies runs 1\. The run takes the output lines only at the copies they hold\./);
    });
});

describe("a queue after placement, read by the graph judge", () => {
    // one copy: inserter 2 drops on a buffer that side-loads onto a line into a loader
    const section: OutputLines = {
        lines: [{ id: "buffer", length: 512 }, { id: "line", length: 256, feeds: "drain" }, { id: "drain", length: 128, end: "loader" }],
        side_loads: [{ sender: "buffer", receiver: "line", side: "downstream", onto: "belt" }],
        splitters: [],
        drops: [{ inserter: 2, copy: 1, entity: null, line: "buffer", spot: 448 }],
        terminal_lanes: [{ line: "drain", belt: 2, lane: 1, physical: 1 }],
        copies: 1,
        fallbacks: [],
    };
    const config = { output_lines: section } as unknown as Config;
    const join = { kind: "side_load", sender: "buffer", receiver: "line" } as const;
    const drain = { line: "drain", belt: 2, lane: 1 };
    /**
     * Ten hands of one stack of 4, one every 60 ticks from tick 0: each put down at its first try. The last two (`end`) are
     * placed before the window's end at 600: `held`, they stand held at the merge from 10 ticks after their put and cross only
     * after 600; else they are in free travel there.
     */
    const runOf = (end: "held" | "free"): { run: RunOfCopies; reference: RunOfCopies } => {
        const hands = Array.from({ length: 10 }, (_, k) => {
            const tick = 60 * k, late = k >= 8, held = late && end === "held";
            return { inserter: 2, copy: 1, line: "buffer", arrival: tick, stacks: [{ put: tick, merged: late ? null : tick + 20, terminal: late ? null : drain }], last: tick,
                blocked: null, free_cadence: false, queued: null, held: held ? tick + 10 : null, join: held ? join : null, crossed: late ? null : tick + 20 };
        });
        const member = { statuses: [{ inserter: 2, copy: 1, status: "graph" }], window: [0, 600], hands };
        // the items each hand put down, at its put: what the run of the copies counts of the inserter
        const made = [{ copy: 0, kind: "output_inserter" as const, id: 2, counts: hands.map(hand => ({ tick: hand.arrival, amount: 4 })) }];
        const reference: RunOfCopies = { shortfalls: [], made, from: 0, to: 600, window_cycles: 1, holds: [] };
        return { run: { ...reference, output_lines: outputLinesEvidenceOf(member, [0, 600]), lines_member: member }, reference };
    };
    // 4 items a second in hands of 4: ten hands over the 600 ticks
    const rates: TargetRates = { crafts_per_second: new Map(), output_inserters: new Map([[2, { items_per_second: 4, hand: 4 }]]), takers: new Map() };

    it("counts two hands placed before the end and held at the merge past it short: more than one hand short of the reference, a miss", () => {
        const { run, reference } = runOf("held");
        expect(linesJudgedIn(config, run, () => reference, rates)?.misses).toEqual([{ inserter: 2, copy: 1, belt: 2, lane: 1, join, tick: 490 }]);
    });

    it("attributes a failed one-copy shortfall to recorded holds without a reference", () => {
        const rateOf = (id: number) => rates.output_inserters.get(id);
        const held = outputLinesEvidenceOf(runOf("held").run.lines_member, [0, 600], { section, rateOf, infer_misses_from_waits: true });
        const free = outputLinesEvidenceOf(runOf("free").run.lines_member, [0, 600], { section, rateOf, infer_misses_from_waits: true });
        expect(held.misses).toMatchObject([{ inserter: 2, copy: 1, belt: 2, lane: 1, join, tick: 490 }]);
        expect(free.misses).toEqual([]);
    });

    it("counts two hands placed before the end and in free travel there as delivered: no miss", () => {
        const { run, reference } = runOf("free");
        expect(linesJudgedIn(config, run, () => reference, rates)?.misses).toEqual([]);
    });
});

describe("the losses the output line graph finds, by a judged run of two copies whose every hand of inserter 2 is held at its merge", () => {
    // two copies, each with its own buffer side-loading onto the line into a loader; inserter 2 of each drops on its buffer
    const section: OutputLines = {
        lines: [{ id: "buffer 1", length: 512 }, { id: "buffer 2", length: 512 }, { id: "line", length: 256, feeds: "drain" }, { id: "drain", length: 128, end: "loader" }],
        side_loads: [1, 2].map(copy => ({ sender: `buffer ${copy}`, receiver: "line", side: "downstream" as const, onto: "belt" as const })),
        splitters: [],
        drops: [1, 2].map(copy => ({ inserter: 2, copy, entity: null, line: `buffer ${copy}`, spot: 448 })),
        terminal_lanes: [{ line: "drain", belt: 7, lane: 1, physical: 1 }],
        copies: 2,
        fallbacks: [],
    };
    const config = { setpoint: { item: { name: "iron-plate", quality: "normal" }, copies: 2 }, inserters: [{ id: 2, sink: { type: "belt", id: 7 } }], belts: [{ id: 7, lanes: [{ ingredient: "iron-plate" }] }],
        output_lines: section } as unknown as Config;
    const join = (copy: number) => ({ kind: "side_load", sender: `buffer ${copy}`, receiver: "line" } as const);
    // ten hands of one stack of 4 a copy, one every 60 ticks; each held at its merge 10 ticks after its put and crossed 130 ticks
    // after it: the last two of each copy cross only after the window's end at 600
    const hands = [1, 2].flatMap(copy => Array.from({ length: 10 }, (_, k) => {
        const tick = 60 * k, crossed = tick + 130 < 600 ? tick + 130 : null;
        return { inserter: 2, copy, line: `buffer ${copy}`, arrival: tick, stacks: [{ put: tick, merged: crossed, terminal: crossed === null ? null : { line: "drain", belt: 7, lane: 1 } }],
            last: tick, blocked: null, free_cadence: false, queued: null, held: tick + 10, join: join(copy), crossed };
    }));
    const member = { statuses: [1, 2].map(copy => ({ inserter: 2, copy, status: "graph" })), window: [0, 600], hands };
    const made = [0, 1].map(copy => ({ copy, kind: "output_inserter" as const, id: 2, counts: Array.from({ length: 10 }, (_, k) => ({ tick: 60 * k, amount: 4 })) }));
    const reference: RunOfCopies = { shortfalls: [], made, from: 0, to: 600, window_cycles: 1, holds: ["whole"] };
    const run: RunOfCopies = { ...reference, output_lines: outputLinesEvidenceOf(member, [0, 600]), lines_member: member };
    const rates: TargetRates = { crafts_per_second: new Map(), output_inserters: new Map([[2, { items_per_second: 4, hand: 4 }]]), takers: new Map() };
    // an input loss of copy 2 the lanes judge found in the run
    const input_loss = { loss: { copy: 2, belt_id: 1, lane: 1, on_output_belt: false }, facts: {} } as unknown as JudgedLoss;
    const misses = [1, 2].map(copy => ({ inserter: 2, copy, belt: 7, lane: 1, join: join(copy), tick: 10 }));

    it("delivers each hand at its crossing: two hands of each copy short at the window's end", () => {
        const delivered = deliveredRunOf(run).made.map(it => it.counts.map(count => count.tick));
        expect(delivered).toEqual([0, 1].map(() => [130, 190, 250, 310, 370, 430, 490, 550]));
    });

    it("counts a hand put before the window and crossed in it: a standing queue nets out over the window", () => {
        const late: RunOfCopies = { ...run, from: 120 };
        const inWindow = (of: RunOfCopies) => of.made.map(it => it.counts.filter(count => count.tick >= of.from && count.tick < of.to).length);
        // puts at 120 to 540 against crossings at 130 to 550 (the hands put at 0 and 60 carried in, those at 480 and 540 out)
        expect(inWindow(deliveredRunOf(late))).toEqual(inWindow(late));
        expect(inWindow(late)).toEqual([8, 8]);
    });

    it("counts the same hands crossed in the evidence as the verdict over the window from 120: every expected hand crossed, so the lane is not left exactly full", () => {
        const late: RunOfCopies = { ...run, from: 120 };
        const delivered = deliveredRunOf(late).made.map(it => it.counts.filter(count => count.tick >= late.from && count.tick < late.to).length);
        const rateOf = (inserter: number) => rates.output_inserters.get(inserter);
        const evidence = outputLinesEvidenceOf(member, [120, 600], { section, rateOf });
        expect(evidence.deliveries).toEqual([{ line: "drain", belt: 7, lane: 1, expected: 16, crossed: 16, free_travel: 0 }]);
        expect(evidence.deliveries[0].crossed).toBe(delivered.reduce((a, b) => a + b, 0));
        // piece 9's rule: "Lanes exactly full" stays unless every contributor is `graph` and the crossed hands equal the expected
        const exactly_full_stays = !evidence.statuses.every(it => it.status === "graph") || evidence.deliveries.some(it => it.crossed !== it.expected);
        expect(exactly_full_stays).toBe(false);
    });

    it("reports each graph miss alongside an input loss of the same copy", () => {
        const { losses, lines } = judgedWithLines(config, run, [input_loss], () => reference, rates, { name: "iron-plate", quality: "normal" }, 60);
        expect(losses.map(it => [it.loss.copy, it.loss.on_output_belt === true, it.loss.inserter_id ?? null])).toEqual([[2, false, null], [1, true, 2], [2, true, 2]]);
        expect(lines?.misses).toEqual(misses);
    });

    it("counts graph losses when there are no input losses", () => {
        const { losses, lines } = judgedWithLines(config, run, [], () => reference, rates, { name: "iron-plate", quality: "normal" }, 60);
        expect(losses).toHaveLength(2);
        expect(lines?.misses).toEqual(misses);
    });
});


it("counts both misses of one copy at their terminal lanes, even at a rate judge exit", () => {
    const section: OutputLines = {
        lines: [1, 2].flatMap(belt => [{ id: `drop ${belt}`, length: 512, feeds: `end ${belt}` },
            { id: `end ${belt}`, length: 128, end: "loader" as const }]),
        side_loads: [], splitters: [], fallbacks: [], copies: 1,
        drops: [1, 2].map(inserter => ({ inserter, copy: 1, entity: null, line: `drop ${inserter}`, spot: 448 })),
        terminal_lanes: [{ line: "end 1", belt: 7, lane: 1, physical: 1 }, { line: "end 2", belt: 8, lane: 2, physical: 2 }],
    };
    const config = { setpoint: { item: { name: "iron-plate", quality: "normal" }, copies: 1 }, output_lines: section,
        inserters: [1, 2].map(id => ({ id, sink: { type: "belt", id: 7 } })),
        belts: [7, 8].map(id => ({ id, lanes: [{ ingredient: "iron-plate" }] })) } as unknown as Config;
    const rates: TargetRates = { crafts_per_second: new Map(), takers: new Map(),
        output_inserters: new Map([1, 2].map(id => [id, { items_per_second: 4, hand: 4 }])) };
    const puts = Array.from({ length: 10 }, (_, i) => i * 60);
    const made = [1, 2].map(id => ({ copy: 0, kind: "output_inserter" as const, id, counts: puts.map(tick => ({ tick, amount: 4 })) }));
    const hands = [1, 2].flatMap(inserter => puts.slice(7).map(tick => ({
        inserter, copy: 1, line: `drop ${inserter}`, arrival: tick, stacks: [{ put: tick, merged: null, terminal: null }],
        last: tick, blocked: null, free_cadence: false, queued: null, held: tick + 10, crossed: null, join: { kind: "end", line: `end ${inserter}` },
    })));
    const member = { statuses: [1, 2].map(inserter => ({ inserter, copy: 1, status: "graph" })), window: [0, 600], hands };
    const reference: RunOfCopies = { shortfalls: [], made, from: 0, to: 600, window_cycles: 10, holds: [] };
    const run: RunOfCopies = { ...reference, lines_member: member, output_lines: outputLinesEvidenceOf(member, [0, 600]) };
    const { losses, lines } = judgedWithLines(config, run, [], () => reference, rates, { name: "iron-plate", quality: "normal" }, 60);
    expect(losses.map(({ loss }) => [loss.inserter_id, loss.copy, loss.belt_id, loss.lane])).toEqual([[1, 1, 7, 1], [2, 1, 8, 2]]);
    expect(lines?.misses?.map(miss => [miss.inserter, miss.copy, miss.belt, miss.lane])).toEqual([[1, 1, 7, 1], [2, 1, 8, 2]]);
});

describe("the delivered count of a run of the copies the core made", () => {
    it("finds each put of a hand that met a queue among the items the run counted, at the same tick, and moves it", () => {
        const config = twoCopies(false);
        const { windows: ranges, window_cycles, ends } = ladderInputsOf(config, windows, WINDOW_CYCLE);
        const { run } = copiesSpanOf(config, { rows: [], copies: { later: ["whole"] } }, ranges, WINDOW_CYCLE, window_cycles, quiet, ends);
        const queued = queuedHandsOf(run.lines_member, run.to);
        expect(queued.length).toBeGreaterThan(0);
        for (const hand of queued) {
            const counted = run.made.find(it => it.kind === "output_inserter" && it.id === hand.inserter && it.copy + 1 === hand.copy)!.counts.map(it => it.tick);
            expect(hand.puts.filter(put => !counted.includes(put))).toEqual([]);
        }
        expect(deliveredRunOf(run).made).not.toEqual(run.made);
    });
});

describe("a copy whose output inserter furthest behind is behind for another cause than the lines (round 4, finding 1)", () => {
    // one copy: inserters 2 (A) and 4 (B) drop on the buffer, which side-loads onto the line into a loader
    const section: OutputLines = {
        lines: [{ id: "buffer", length: 512 }, { id: "line", length: 256, feeds: "drain" }, { id: "drain", length: 128, end: "loader" }],
        side_loads: [{ sender: "buffer", receiver: "line", side: "downstream", onto: "belt" }],
        splitters: [],
        drops: [2, 4].map(inserter => ({ inserter, copy: 1, entity: null, line: "buffer", spot: 448 })),
        terminal_lanes: [{ line: "drain", belt: 7, lane: 1, physical: 1 }],
        copies: 1,
        fallbacks: [],
    };
    const config = { setpoint: { item: { name: "iron-plate", quality: "normal" }, copies: 1 }, inserters: [2, 4].map(id => ({ id, sink: { type: "belt", id: 7 } })),
        belts: [{ id: 7, lanes: [{ ingredient: "iron-plate" }] }], output_lines: section } as unknown as Config;
    const join = { kind: "side_load", sender: "buffer", receiver: "line" } as const;
    // 4 items a second in hands of 4 each: ten hands over the 600 ticks. A puts down six (four hands short) in both runs; B puts
    // down ten in both, but its last three stand held at the merge past the window's end with the lines: three hands short
    const rates: TargetRates = { crafts_per_second: new Map(), output_inserters: new Map([2, 4].map(id => [id, { items_per_second: 4, hand: 4 }])), takers: new Map() };
    const puts = (count: number) => Array.from({ length: count }, (_, k) => 60 * k);
    const made = [{ copy: 0, kind: "output_inserter" as const, id: 2, counts: puts(6).map(tick => ({ tick, amount: 4 })) },
        { copy: 0, kind: "output_inserter" as const, id: 4, counts: puts(10).map(tick => ({ tick, amount: 4 })) }];
    const hands = puts(10).slice(7).map(tick => ({ inserter: 4, copy: 1, line: "buffer", arrival: tick, stacks: [{ put: tick, merged: null, terminal: null }], last: tick,
        blocked: null, free_cadence: false, queued: null, held: tick + 10, join, crossed: null }));
    const member = { statuses: [2, 4].map(inserter => ({ inserter, copy: 1, status: "graph" })), window: [0, 600], hands };
    const reference: RunOfCopies = { shortfalls: [], made, from: 0, to: 600, window_cycles: 1, holds: [] };
    const run: RunOfCopies = { ...reference, output_lines: outputLinesEvidenceOf(member, [0, 600]), lines_member: member };

    it("names the copy's loss by B, the furthest behind of those the lines hold back, and attributes B's miss", () => {
        const { losses, lines } = judgedWithLines(config, run, [], () => reference, rates, { name: "iron-plate", quality: "normal" }, 60);
        expect(losses.map(it => [it.loss.copy, it.loss.on_output_belt === true, it.loss.inserter_id])).toEqual([[1, true, 4]]);
        expect(lines?.misses?.map(it => [it.inserter, it.copy])).toEqual([[4, 1]]);
    });

    it("keeps the graph loss of a copy with an input loss", () => {
        const input_loss = { loss: { copy: 1, belt_id: 1, lane: 1, on_output_belt: false }, facts: {} } as unknown as JudgedLoss;
        const { losses } = judgedWithLines(config, run, [input_loss], () => reference, rates, { name: "iron-plate", quality: "normal" }, 60);
        expect(losses).toMatchObject([input_loss, { loss: { copy: 1, belt_id: 7, lane: 1, inserter_id: 4 } }]);
    });
});

describe("the judge's runs of the copies made of hands given through the run seam", () => {
    afterEach(() => {
        seam.runs = undefined;
    });
    const OUTPUTS = OUTPUT_INSERTERS;
    /**
     * The runs of `config`: each output inserter of each copy puts down whole hands evenly over the judged span, as many as
     * its target less `placed` hands behind (by copy and inserter, "copy/inserter"; else on target). With the lines, the last
     * `queued(window_cycles)` hands of copy 1's inserter 4 stand held at its merge past the span's end. The run without the
     * lines puts down `reference` hands behind. Before the judged span each is on target, as a run counts from its first tick.
     */
    const seamRunsOf = (config: Config, spec: { placed?: Record<string, number>; reference?: Record<string, number>; queued: (window_cycles: number) => number }): SeamRuns => {
        const rates = targetRatesOf(config, ladderInputsOf(config, windows, WINDOW_CYCLE).ends!)!;
        const putsOf = (copy: number, id: number, behind: number, from: number, to: number) => {
            const { items_per_second, hand } = rates.output_inserters.get(id)!;
            const count = Math.round(items_per_second * (to - from) / 60 / hand - behind);
            return Array.from({ length: count }, (_, k) => from + Math.floor(k * (to - from) / count));
        };
        const made = (lines: boolean, _window_cycles: number, from: number, to: number): CopyMade[] => [0, 1].flatMap(copy => OUTPUTS.map(id => {
            const behind = (lines ? spec.placed : spec.reference)?.[`${copy + 1}/${id}`] ?? 0;
            return { copy, kind: "output_inserter" as const, id, counts: [...putsOf(copy, id, 0, 0, from), ...putsOf(copy, id, behind, from, to)].map(tick => ({ tick, amount: rates.output_inserters.get(id)!.hand })) };
        }));
        const member = (window_cycles: number, from: number, to: number) => {
            const queued = putsOf(0, 4, spec.placed?.["1/4"] ?? 0, from, to).slice(-spec.queued(window_cycles));
            const hands = spec.queued(window_cycles) === 0 ? [] : queued.map(tick => ({ inserter: 4, copy: 1, line: "buffer of copy 1", arrival: tick,
                stacks: [{ put: tick, merged: null, terminal: null }], last: tick, blocked: null, free_cadence: false, queued: null, held: tick + 1,
                join: { kind: "side_load", sender: "buffer of copy 1", receiver: "output line at copy 1" }, crossed: null }));
            const statuses = output_lines.drops.map(drop => ({ inserter: drop.inserter, copy: drop.copy, status: "graph" }));
            return { statuses, window: [0, to + 1], hands };
        };
        return { made, member };
    };

    it("the output belt judge, copies that share no lane: A four hands short in both runs, B three short only with the lines, names copy 1's loss by B", () => {
        const config = twoCopies(false);
        expect(modelLanesOf(config)).toEqual([]);
        seam.runs = seamRunsOf(config, { placed: { "1/2": 4 }, reference: { "1/2": 4 }, queued: () => 3 });
        const judgement = judgeSharedLanes(config, windows, WINDOW_CYCLE, quiet, { by_rate: false });
        expect(judgement.losses.map(loss => [loss.copy, loss.on_output_belt === true, loss.inserter_id])).toEqual([[1, true, 4]]);
        expect(judgement.output_lines?.misses?.map(miss => [miss.inserter, miss.copy])).toEqual([[4, 1]]);
    });

    // the rate judge: every output inserter puts down its target's hands; with the lines, copy 1's inserter 4 delivers fewer,
    // its last hands standing at its merge past each end. Placement alone never goes on; the deliveries go on where more than
    // one hand of copy 1 stands at an end.
    const config = twoCopies(true);
    const { window_cycles } = ladderInputsOf(config, windows, WINDOW_CYCLE);
    const judged = (queued: (window_cycles: number) => number, placed?: Record<string, number>) => {
        seam.runs = seamRunsOf(config, { queued, ...(placed !== undefined && { placed }) });
        return judgeSharedLanes(config, windows, WINDOW_CYCLE, quiet, { by_rate: true });
    };
    const missesOf = (judgement: ReturnType<typeof judgeSharedLanes>) => judgement.output_lines?.misses?.map(miss => [miss.inserter, miss.copy]);

    it("stops at the first end where the copy's deliveries are within one hand there: inserter 2 a hand ahead, 4 two hands short", () => {
        const judgement = judged(() => 2, { "1/2": -1 });
        expect(judgement.by_rate).toEqual({ spans: [window_cycles] });
        expect(missesOf(judgement)).toEqual([[4, 1]]);
        expect(judgement.losses).toMatchObject([{ on_output_belt: true, belt_id: 2, lane: 1, inserter_id: 4, copy: 1 }]);
    });

    it("goes on where placement is on target and deliveries fall three hands short, and stops at twice as many where they grew no further", () => {
        const judgement = judged(() => 3);
        expect(judgement.by_rate).toEqual({ spans: [window_cycles, 2 * window_cycles] });
        expect(missesOf(judgement)).toEqual([[4, 1]]);
        expect(judgement.losses).toMatchObject([{ on_output_belt: true, belt_id: 2, lane: 1, inserter_id: 4, copy: 1 }]);
    });

    it("goes on to four times as many where the shortfall grew, and keeps the miss where the loss grew no further there", () => {
        const judgement = judged(count => count === window_cycles ? 3 : 6);
        expect(judgement.by_rate).toEqual({ spans: [window_cycles, 2 * window_cycles, 4 * window_cycles] });
        expect(missesOf(judgement)).toEqual([[4, 1]]);
        expect(judgement.losses).toMatchObject([{ on_output_belt: true, belt_id: 2, lane: 1, inserter_id: 4, copy: 1 }]);
    });
});
