import path from "path";
import fs from "fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Config } from "../../config/schema";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { SerializableClockWindows } from "../clock/clock";
import { automationRow } from "../../test-data/automation-row";
import { judgeSharedLanes, ladderInputsOf, rateOpenCaseOfBuild } from "./shared-lane-verdict";
import { sharedLaneRunsOf } from "./shared-lane-layout";
import { BehindTarget, CopyMade } from "./shared-lane-verdict-types";
import { CopiesSpan, copiesSpanOf, ladderRunOf, rateBehind, runAlone, RunOfCopies, shortfallsSpanOf, TargetRates } from "./shared-lane-verdict-runs";
import { growing, rateBehindSince } from "./shared-lane-rate-growth";
import { ladderSeamInput } from "./shared-lane-model";
import { ladderLaneRun } from "../plan/run-backend";
import { withTickLedger } from "../run-log/tick-ledger";

const quiet = { log: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
const FIXTURES = path.join(__dirname, "..", "fixtures");
type Clocks = Record<string, { window_cycle_ticks: number; windows: SerializableClockWindows; terminal_swing_count?: number }>;
const clocksOf = (file: string): Clocks => JSON.parse(fs.readFileSync(path.join(FIXTURES, file), "utf8"));

/** The config with lane facts stated on lanes of it, by "belt/lane" */
function withFacts(config: Config, facts: Record<string, Record<string, unknown>>): Config {
    return { ...config, belts: config.belts.map(belt => ({ ...belt,
        lanes: belt.lanes.map((lane, index) => ({ ...lane, ...(facts[`${belt.id}/${index + 1}`] ?? {}) })) as typeof belt.lanes })) };
}
const dead_end = { lane_end: { kind: "dead_end" } };

/** One clock recorded in the game on a build whose copies share lanes, and what the game did */
interface Recorded { name: string; holds_in_game: boolean; config: Config; windows: SerializableClockWindows; window_cycle_ticks: number }

const rate_cache = new WeakMap<Pick<Recorded, "config" | "windows" | "window_cycle_ticks">, ReturnType<typeof judgeSharedLanes>>();
const byRate = (it: Pick<Recorded, "config" | "windows" | "window_cycle_ticks">) => {
    let judged = rate_cache.get(it);
    if (!judged) {
        judged = judgeSharedLanes(it.config, it.windows, it.window_cycle_ticks, quiet, { by_rate: true });
        rate_cache.set(it, judged);
    }
    return judged;
};

// off unless a test asks for it, whatever the environment of the test run says
const judgeWholeRepeats = (on = true) => vi.stubEnv("CLOCK_ORBIT_JUDGING", on ? "1" : "0");
beforeEach(() => { judgeWholeRepeats(false); });
afterEach(() => vi.unstubAllEnvs());
/** `byRate` with whole repeats judged: judged anew each time, since `rate_cache` holds the answers without the setting */
const byRateOfWholeRepeats = (it: Pick<Recorded, "config" | "windows" | "window_cycle_ticks">) => {
    judgeWholeRepeats();
    try {
        return judgeSharedLanes(it.config, it.windows, it.window_cycle_ticks, quiet, { by_rate: true });
    } finally {
        judgeWholeRepeats(false);
    }
};
// Two assemblers, one a copy, each with one open window a window cycle for its input. The productivity bonus and the
// output hands decide after how many window cycles the state is back.
const bonusRow = (productivity: number, items_per_second = 2): Config => {
    const row = automationRow({ machines: 1, pitch: 9, copies: 2, copy_offset: { x: 9, y: 0 }, items_per_second });
    return { ...row, machines: row.machines.map(machine => ({ ...machine, productivity })) };
};
/** `bonusRow` with both lanes of its input belt supplied at `supply_rate` items a second */
const suppliedRow = (productivity: number, items_per_second: number, supply_rate: number): Config => {
    const row = bonusRow(productivity, items_per_second);
    return { ...row, belts: row.belts.map(belt => belt.id !== 1 ? belt
        : { ...belt, lanes: belt.lanes.map(lane => ({ ...lane, supply_rate })) as typeof belt.lanes }) };
};

// the clocks recorded in the game on builds whose copies share lanes, as counts them (17). Two are not here: the
// Round-Robin Polling clocks with 4 swings (48 ticks) and 2 swings (24 ticks) recorded on the inserter build of three copies
// before the sample stated its ore lanes' ends. Their windows were not kept, and no clock in the repository is known to be
// theirs. The game's result of each clock is that of the tests and fixtures named.
describe("the rate judge on the clocks recorded in the game on copies that share lanes (#733)", async () => {
    const recorded: Recorded[] = [];
    // shared-lane-verdict.test.ts: three copies on ore lanes into loaders; under Takt Batches with 6 swings copy 3 made
    // about 4,000 of 4,800 a minute, and every copy made 4,800 under the other four
    const d1 = withFacts(await loadConfigFromFile(path.join(FIXTURES, "inserter-crafting-240-3-copies-ore-lines.json")), { "2/1": dead_end, "2/2": dead_end });
    // takt_batches_swings_6, the one that loses in the game, takes over 70 s on CI: its tests are in
    // shared-lane-rate-judge.generation.test.ts
    for (const [id, clock] of Object.entries(clocksOf("inserter-crafting-240-recorded-clocks.json"))) {
        if (id === "takt_batches_swings_6") continue;
        recorded.push({ name: `inserter build, ore lanes into loaders: ${id}`, holds_in_game: true, config: d1, ...clock });
    }
    // the same build with its ore lanes' ends stated (the sample): Coordinated Sources (the clock of the game recording
    // generated-three-copies, inserter-crafting-240-shared-signal-clock-controls.json) and Time-Study Windows (as
    // shared-lane-verdict.test.ts gives it), both held by the game on every copy
    const sample = await loadConfigFromFile(config_paths.INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK);
    const third_copy_speeds: Record<number, number> = { 4: 40.3125, 5: 86.1655 };
    for (const [id, { terminal_swing_count, ...clock }] of Object.entries(clocksOf("inserter-crafting-240-ends-stated-recorded-clocks.json"))) {
        const at_speeds = id === "time_study_windows"
            ? { ...sample, machines: sample.machines.map(machine => third_copy_speeds[machine.id] === undefined ? machine : { ...machine, crafting_speed: third_copy_speeds[machine.id] }) }
            : sample;
        recorded.push({ name: `inserter build, ore lanes' ends stated: ${id}`, holds_in_game: true,
            config: { ...at_speeds, overrides: { ...at_speeds.overrides, terminal_swing_count } }, ...clock });
    }
    // abucnasty's flying robot frame build of 12 copies: every copy held 400 a minute under the job file's two
    // clocks; under the planner's Time-Study Windows copies 4 and 5 made 50 % and 68 %
    const frame = await loadConfigFromFile(path.join(FIXTURES, "flying-robot-frame-80-12-copies-recorded.json"));
    for (const [id, clock] of Object.entries(clocksOf("flying-robot-frame-80-recorded-clocks.json"))) {
        recorded.push({ name: `flying robot frame build: ${id}`, holds_in_game: id !== "time_study_windows_planner", config: frame, ...clock });
    }
    // LOGISTIC_SCIENCE_240, shared-lane-verdict.test.ts: 704 packs in every one of 21 window cycles in each row
    recorded.push({ name: "logistic science build of 11 copies: batched swings", holds_in_game: true,
        config: withFacts(await loadConfigFromFile(config_paths.LOGISTIC_SCIENCE_240), { "2/1": dead_end, "2/2": dead_end }), window_cycle_ticks: 176,
        windows: { "inserter:1": [{ start: 52, end: 71 }, { start: 76, end: 95 }], "inserter:2": [{ start: 1, end: 49 }] } });

    it.each(recorded)("$name: judged by the rate, as the game", it => {
        const judged = byRate(it);
        expect(judged.by_rate).toMatchObject({ spans: expect.any(Array) });
        expect(judged.losses.length === 0).toBe(it.holds_in_game);
    });

    it.each(recorded.filter(it => it.holds_in_game))("$name: no machine more than one craft behind, so no run longer than the long run", it => {
        expect(byRate(it).by_rate!.spans).toHaveLength(1);
    });

    it.each(recorded.filter(it => !it.holds_in_game))("$name: a loss only after four times the run, its machine further behind at each doubling", it => {
        const judged = byRate(it);
        expect(judged.by_rate!.spans).toHaveLength(3);
        const behind = judged.losses[0].behind!;
        expect(behind.kind).toBe("machine");
        // more than a craft a window cycle behind over the run four times as long: a shortfall that grows with the run
        expect(behind.behind).toBeGreaterThan(judged.by_rate!.spans![2] / 2);
    });

    // abucnasty's chemical science build of 5.5 copies, shared-lane-verdict.test.ts: a part copy is one of the cases
    // leaves open, so the comparison with the run of one copy alone judges its four recorded clocks
    it("leaves the chemical science build of 5.5 copies to the run of one copy alone, as the game: a part copy", async () => {
        const base = await loadConfigFromFile(path.join(FIXTURES, "chemical-science-120-5.5-copies-one-circuit-lane.json"));
        const config = withFacts({ ...base, belts: base.belts.map(belt => [1, 2].includes(belt.id) ? { ...belt, flow_direction: 4 as const } : belt) },
            { "1/1": dead_end, "1/2": dead_end, "2/1": dead_end, "2/2": dead_end });
        for (const [id, clock] of Object.entries(clocksOf("chemical-science-120-recorded-clocks.json"))) {
            const judged = byRate({ config, ...clock });
            expect(judged.by_rate).toEqual({ open_case: "part_copy" });
            expect(judged.losses.length === 0).toBe(!["coordinated_sources", "takt_batches_observed"].includes(id));
        }
    });
});

// ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED: five copies, machines with 175 % productivity, which make their crafts in
// bursts. Under Coordinated Sources on 40 ticks (the clock the generator makes for the sample) machine 2 of copy 5 is 2.8
// crafts ahead, 5.3 behind and 5.6 ahead in the runs of 1, 2 and 4 times the long run's window cycles:
// it grows at the first doubling and not at the second, a band that holds. Two runs alone would fail it.
describe("a band of crafts behind under 175 % productivity", () => {
    it("holds the clock after four times the run", async () => {
        const config = { ...await loadConfigFromFile(config_paths.ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED) };
        const clock = clocksOf("electromagnetic-science-240-recycler-coordinated-sources.json").coordinated_sources;
        const { terminal_swing_count, ...run } = clock;
        const judged = byRate({ config: { ...config, overrides: { ...config.overrides, terminal_swing_count } }, ...run });
        expect(judged.losses).toEqual([]);
        expect(judged.by_rate!.spans).toHaveLength(3);
    });

    // the same build with seven of its inserters rare: the output of copy 1 is 5 hands behind after 950 window cycles, 7 after 3,300 and
    // still 7 after 7,600, so nothing is lost for good. Machine 1 of copy 1 is ahead after the first and the second reading.
    it("holds a clock whose copies fall behind slowly and then no further", async () => {
        const sample = await loadConfigFromFile(config_paths.ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED);
        const { terminal_swing_count, ...run } = clocksOf("electromagnetic-science-240-recycler-slow-start-clock.json").slow_start;
        const config: Config = { ...sample, overrides: { ...sample.overrides, terminal_swing_count },
            inserters: sample.inserters.map((it, index) => [0, 1, 2, 3, 5, 6, 8].includes(index) ? { ...it, quality: "rare" as const } : it) };
        const judged = byRate({ config, ...run });
        expect(judged.losses).toEqual([]);
        expect(judged.by_rate!.spans).not.toHaveLength(1);
    });
});

describe("what the rate judge reads of a run of the copies", () => {
    // a whole copy over 10 seconds: machine 7 makes 2 crafts a second (20 in the span); output inserters 8 and 9 take its
    // product into one chest, each with a target of 4 items a second (40 in the span) and a hand of 4
    const rates: TargetRates = {
        crafts_per_second: new Map([[7, 2]]),
        output_inserters: new Map([[8, { items_per_second: 4, hand: 4 }], [9, { items_per_second: 4, hand: 4 }]]),
        takers: new Map(),
    };
    const run = (made: CopyMade[]): RunOfCopies => ({ shortfalls: [], made, from: 0, to: 600, window_cycles: 10, holds: [] });
    const output = (id: number, items: number): CopyMade => ({ copy: 0, kind: "output_inserter", id, counts: [{ tick: 300, amount: items }] });

    it("judges a copy's output inserters together: one that puts down the hands of the other's target is not behind", () => {
        expect(rateBehind(run([output(8, 80), output(9, 0)]), rates)).toEqual([{ copy: 1, kind: "output_inserter", id: 8, made: 80, target: 80, behind: 0 }]);
        expect(rateBehind(run([output(8, 60), output(9, 0)]), rates)).toEqual([{ copy: 1, kind: "output_inserter", id: 8, made: 60, target: 80, behind: 5 }]);
    });

    const behind = (copy: number, crafts: number): BehindTarget => ({ copy, kind: "machine", id: 7, made: 0, target: 0, behind: crafts });

    it("counts a growth by more than one craft on the behind side only", () => {
        expect(growing([behind(1, 3)], [behind(1, 5)]).map(it => it.behind)).toEqual([5]);
        // one craft more is the grain, not a growth
        expect(growing([behind(1, 3)], [behind(1, 4)])).toEqual([]);
        // a machine further ahead, or one that came back, grows nothing
        expect(growing([behind(1, -2)], [behind(1, -9)])).toEqual([]);
        expect(growing([behind(1, 5)], [behind(1, 0.5)])).toEqual([]);
        // from ahead to more than a craft behind is a growth
        expect(growing([behind(1, -3)], [behind(1, 2)]).map(it => it.behind)).toEqual([2]);
    });

    // window cycles of 60 ticks, in each of which machine 7 makes its 2 crafts, but `short` of them in those of `where`
    // each reading over 13 to 15 window cycles, the last over fewer than the one before
    const readings = (short: number, where: (cycle: number) => boolean, spans = [[12, 24], [15, 30], [14, 27]]) => {
        const made: CopyMade[] = [{ copy: 0, kind: "machine", id: 7, counts: Array.from({ length: 40 }, (_, cycle) => ({ tick: cycle * 60, amount: where(cycle) ? 2 - short : 2 })) }];
        return spans.map(([from, to]): RunOfCopies => ({ ...run(made), from: from * 60, to: to * 60, window_cycles: to - from }));
    };

    it("counts each reading from the first one's start: a loss that goes on grows, though the last reading covers fewer window cycles", () => {
        const [first, second, last] = readings(1, () => true);
        expect([first, second, last].map(it => rateBehind(it, rates)[0].behind)).toEqual([12, 15, 13]);
        expect(rateBehindSince(first, second, rates)[0].behind).toBe(18);
        expect(growing(rateBehind(first, rates), rateBehindSince(first, second, rates))).toHaveLength(1);
        // the last reading goes to its run's own end: cut to 27 window cycles, it would cover fewer than the second one
        const whole = { ...last, to: 40 * 60 };
        expect(rateBehindSince(first, last, rates)[0].behind).toBe(15);
        expect(rateBehindSince(first, whole, rates)[0].behind).toBe(28);
        expect(growing(rateBehindSince(first, second, rates), rateBehindSince(first, last, rates))).toEqual([]);
        expect(growing(rateBehindSince(first, second, rates), rateBehindSince(first, whole, rates))).toHaveLength(1);
    });

    it("finds the loss where the last run ends one window cycle later and rounding gives its reading the same length", () => {
        const [first, second, last] = readings(1, () => true, [[7, 14], [9, 18], [10, 19]]);
        expect([first, second, last].map(it => rateBehind(it, rates)[0].behind)).toEqual([7, 9, 9]);
        const whole = { ...last, to: 26 * 60 };
        expect([second, whole].map(it => rateBehindSince(first, it, rates)[0].behind)).toEqual([11, 19]);
        expect(growing(rateBehindSince(first, second, rates), rateBehindSince(first, whole, rates))).toHaveLength(1);
    });

    it("finds no growth where a shortfall has stopped by the end of the first reading", () => {
        const [first, second] = readings(1, cycle => cycle < 20);
        expect(rateBehind(first, rates)[0].behind).toBe(8);
        expect(rateBehindSince(first, second, rates)[0].behind).toBe(8);
        expect(growing(rateBehind(first, rates), rateBehindSince(first, second, rates))).toEqual([]);
    });
});

// The one run of the copies of the rate judge stops each count of window cycles where a run made for that many has run its
// last tick: its recorded window cycles, then the window cycles of its stability check's repeat where the warm-up proved
// one, each step ending on its own tick. A run stopped there runs that repeat on as it ends, so each reading is made there.
describe("the rate judge's one run of the copies, stopped where a run made for that many window cycles ends", () => {
    /** The recorded runs of `work`, the ticks they ran, and what it gives */
    const counted = <T>(work: () => T): { runs: number; ticks: number; given: T } => {
        let runs = 0, ticks = 0;
        const given = withTickLedger(count => {
            const steps = count.rows.filter(it => it.loop === "simulate_step");
            runs = steps.reduce((sum, it) => sum + it.runs, 0);
            ticks = steps.reduce((sum, it) => sum + it.ticks, 0);
        }, work);
        return { runs, ticks, given };
    };
    const goesNoFurther = (): never => { throw new Error("the run went on to its end"); };

    it("on a window cycle of a part of a tick, where twice the window cycles are not twice the ticks", () => {
        const exact = { numerator: 105, denominator: 4 };
        const window_cycles = 2;
        const row = automationRow({ machines: 1, pitch: 9, copies: 2, copy_offset: { x: 9, y: 0 }, items_per_second: 2 });
        const { lanes, windows, ends } = ladderInputsOf(row, { "inserter:1": [{ start: 1, end: 24 }] }, exact);
        const { under, layouts } = sharedLaneRunsOf(row).readings[0];
        const made = [1, 2].map(multiple => counted(() => copiesSpanOf(under, layouts[0], windows, exact, multiple * window_cycles, quiet, ends)));
        // a window cycle of a part of a tick proves no repeat: each run made is its recorded run alone
        expect(made.map(it => it.runs)).toEqual([1, 1]);
        expect(made[1].ticks).not.toBe(2 * made[0].ticks);
        for (const multiple of [1, 2] as const) {
            const read = counted(() => ladderRunOf(under, lanes, layouts[0], windows, exact, window_cycles, quiet, ends, null, (_, at) => at < multiple, goesNoFurther));
            expect(read.given.four).toBeUndefined();
            expect(read.given.spans).toHaveLength(multiple);
            expect(read.given.spans[multiple - 1].last_tick).toBe(made[multiple - 1].given.last_tick);
            expect(read.given.spans[multiple - 1]).toStrictEqual(made[multiple - 1].given);
            expect(read.ticks).toBe(made[multiple - 1].ticks);
        }
    });

    // the flying robot frame build under the planner's Time-Study Windows: the warm-up proves its state repeating over
    // several window cycles of 288 ticks, so a run made for its window cycles runs more of them in its stability check.
    // The stability check reads a repeat on whole ticks only, so no window cycle of a part of a tick has one.
    it("with the repeat of the stability check, on the flying robot frame build", async () => {
        const frame = await loadConfigFromFile(path.join(FIXTURES, "flying-robot-frame-80-12-copies-recorded.json"));
        const { windows: clock_windows, window_cycle_ticks } = clocksOf("flying-robot-frame-80-recorded-clocks.json").time_study_windows_planner;
        const { lanes, windows, ends, output_ids } = ladderInputsOf(frame, clock_windows, window_cycle_ticks);
        const window_cycles = 2;
        const { under, layouts } = sharedLaneRunsOf(frame).readings[0];
        const made = [1, 2].map(multiple => counted(() => copiesSpanOf(under, layouts[0], windows, window_cycle_ticks, multiple * window_cycles, quiet, ends)));
        // each run made is its recorded run and the repeat of its stability check
        expect(made.map(it => it.runs)).toEqual([2, 2]);
        for (const multiple of [1, 2] as const) {
            const read = counted(() => ladderRunOf(under, lanes, layouts[0], windows, window_cycle_ticks, window_cycles, quiet, ends, null,
                (_, at) => at < multiple, goesNoFurther));
            expect(read.given.four).toBeUndefined();
            expect(read.given.spans).toHaveLength(multiple);
            expect(read.given.spans[multiple - 1].last_tick).toBe(made[multiple - 1].given.last_tick);
            expect(read.given.spans[multiple - 1]).toStrictEqual(made[multiple - 1].given);
        }
        // told to go on at each end, it reads the same there, and at its end of four times as many what a run made for them gives
        const taker_ids = [...new Set(layouts[0].rows.flatMap(row => row.takers.map(taker => taker.inserter_id)))];
        const alone = runAlone(under, taker_ids, windows, window_cycle_ticks, 4 * window_cycles, quiet, output_ids);
        const read = ladderRunOf(under, lanes, layouts[0], windows, window_cycle_ticks, window_cycles, quiet, ends, null, () => true, () => alone);
        expect(read.spans).toStrictEqual(made.map(it => it.given));
        const { alone: four_alone, whole, ...four } = read.four!;
        expect(four_alone).toBe(alone);
        expect(four).toStrictEqual(shortfallsSpanOf(under, lanes, layouts[0], alone, windows, window_cycle_ticks, 4 * window_cycles, quiet, ends));
    });

    // The run of 4 times the window cycles ends its repeat `repeat - 1` window cycles after its recorded end. The end of
    // twice the window cycles comes before that recorded end up to a repeat of twice the window cycles, then at it or later.
    const repeats = [
        { window_cycles: 1, repeat: 2, productivity: 125, open: 60 },
        { window_cycles: 1, repeat: 3, productivity: 100 + 100 / 3, open: 60 },
        { window_cycles: 1, repeat: 4, productivity: 112.5, open: 60 },
        { window_cycles: 1, repeat: 6, productivity: 100 + 100 / 3, open: 24 },
        { window_cycles: 2, repeat: 4, productivity: 112.5, open: 60 },
        { window_cycles: 2, repeat: 5, productivity: 120, open: 60 },
        { window_cycles: 2, repeat: 6, productivity: 100 + 100 / 3, open: 24 },
    ];
    it.each(repeats)("with a state that is back after $repeat window cycles, on a long run of $window_cycles", ({ window_cycles, repeat, productivity, open }) => {
        // its own window cycle for each long run, so that no run made here is one an earlier case made
        const ticks = 240 * window_cycles;
        const row = bonusRow(productivity);
        const { lanes, windows, ends, output_ids } = ladderInputsOf(row, { "inserter:1": [{ start: 1, end: open }] }, ticks);
        const { under, layouts } = sharedLaneRunsOf(row).readings[0];
        const made = [1, 2].map(multiple => counted(() => copiesSpanOf(under, layouts[0], windows, ticks, multiple * window_cycles, quiet, ends)));
        // each run made is its recorded window cycles and the rest of the repeat
        expect(made.map(it => it.ticks)).toEqual([1, 2].map(multiple => (multiple * window_cycles + repeat - 1) * ticks));

        // a run of so many window cycles that it is asked long before its recorded end
        const long: CopiesSpan[] = ladderLaneRun<CopiesSpan, never>({
            input: () => ladderSeamInput(under, windows, ticks, layouts[0], 40, quiet, { window_cycles: [window_cycles, 2 * window_cycles], stop_at: null }),
            window_cycles: [window_cycles, 2 * window_cycles],
            spanOf: (counts, last_tick) => ({ run: { ...made[0].given.run, made: counts }, last_tick }),
            fourOf: goesNoFurther,
        }, (_, count) => count === window_cycles).spans;
        expect(long.map(it => it.last_tick)).toEqual(made.map(it => it.given.last_tick));
        expect(long.map(it => it.run.made)).toStrictEqual(made.map(it => it.given.run.made));

        for (const multiple of [1, 2] as const) {
            const read = ladderRunOf(under, lanes, layouts[0], windows, ticks, window_cycles, quiet, ends, null, (_, at) => at < multiple, goesNoFurther);
            expect(read.four).toBeUndefined();
            expect(read.spans).toStrictEqual(made.slice(0, multiple).map(it => it.given));
        }
        const taker_ids = [...new Set(layouts[0].rows.flatMap(it => it.takers.map(taker => taker.inserter_id)))];
        const alone = runAlone(under, taker_ids, windows, ticks, 4 * window_cycles, quiet, output_ids);
        const read = ladderRunOf(under, lanes, layouts[0], windows, ticks, window_cycles, quiet, ends, null, () => true, () => alone);
        expect(read.spans).toStrictEqual(made.map(it => it.given));
        const { alone: _alone, whole, ...four } = read.four!;
        // read up to its own end too, as a run made for them, whatever the run of one copy alone covers
        expect(whole).toStrictEqual(copiesSpanOf(under, layouts[0], windows, ticks, 4 * window_cycles, quiet, ends).run);
        expect(four).toStrictEqual(shortfallsSpanOf(under, lanes, layouts[0], alone, windows, ticks, 4 * window_cycles, quiet, ends));
    });

    // Judged over whole repeats, a run could end with its first repeat: every end that lies in it would be one reading, between
    // which no shortfall grows. Longer than once, twice and four times the long run, the repeat holds one, two and three ends.
    it.each(repeats.filter(it => it.repeat > it.window_cycles))(
        "with whole repeats judged, reads at least $window_cycles window cycles apart where the state is back after $repeat", ({ window_cycles, repeat, productivity, open }) => {
            judgeWholeRepeats();
            const ticks = 240 * window_cycles;
            const row = bonusRow(productivity);
            const { lanes, windows, ends, output_ids } = ladderInputsOf(row, { "inserter:1": [{ start: 1, end: open }] }, ticks);
            const { under, layouts } = sharedLaneRunsOf(row).readings[0];
            const taker_ids = [...new Set(layouts[0].rows.flatMap(it => it.takers.map(taker => taker.inserter_id)))];
            const read = ladderRunOf(under, lanes, layouts[0], windows, ticks, window_cycles, quiet, ends, null, () => true,
                () => runAlone(under, taker_ids, windows, ticks, 4 * window_cycles, quiet, output_ids));
            const made = [1, 2, 4].map(multiple => counted(() => copiesSpanOf(under, layouts[0], windows, ticks, multiple * window_cycles, quiet, ends)));
            // each end where a run made for that many window cycles has run the rest of the repeat, each reading that run's
            expect(read.spans.map(it => it.last_tick)).toEqual(made.slice(0, 2).map(it => it.given.last_tick));
            expect(read.spans).toStrictEqual(made.slice(0, 2).map(it => it.given));
            expect(read.four!.whole).toStrictEqual(made[2].given.run);
            const [once, twice, four] = made.map(it => it.given.last_tick);
            expect(twice - once).toBeGreaterThanOrEqual(window_cycles * ticks);
            expect(four - twice).toBeGreaterThanOrEqual(window_cycles * ticks);
            expect(made.map(it => it.ticks)).toEqual([1, 2, 4].map(multiple => (multiple * window_cycles + repeat - 1) * ticks));
        });

    // a long run of one window cycle, and a state that is back after 3: each copy makes 112 in them
    it("judges a clock of ten minutes a window cycle whose state is back after three", () => {
        const ticks = 36_000;
        const row = bonusRow(100 + 100 / 3, 112 / 3 * 60 / ticks);
        const judged = judgeSharedLanes(row, { "inserter:1": [{ start: 1, end: 60 }] }, ticks, quiet, { by_rate: true });
        expect(judged.lanes).not.toHaveLength(0);
        expect(judged.losses).toEqual([]);
    });
});

// ELECTROMAGNETIC_SCIENCE_330: 11 copies on an accumulator lane with a dead end. The same clock written out several times in
// one longer window cycle opens the same inserters at the same ticks, so its verdict cannot depend on how often it is written.
describe("a clock written out several times in one window cycle", async () => {
    const config = await loadConfigFromFile(config_paths.ELECTROMAGNETIC_SCIENCE_330);
    const clocks = clocksOf("electromagnetic-science-330-clocks-to-repeat.json");
    // one object for each clock and length, by which `byRate` keeps its judgement
    const all_written = new Map<string, Pick<Recorded, "config" | "windows" | "window_cycle_ticks">>();
    const written = (id: string, times: number) => {
        const { windows, window_cycle_ticks } = clocks[id];
        const key = `${id}|${times}`;
        if (!all_written.has(key)) {
            all_written.set(key, { config, window_cycle_ticks: times * window_cycle_ticks, windows: Object.fromEntries(Object.entries(windows).map(([of, ranges]) =>
                [of, Array.from({ length: times }, (_, i) => ranges.map(it => ({ start: it.start + i * window_cycle_ticks, end: it.end + i * window_cycle_ticks }))).flat()])) });
        }
        return all_written.get(key)!;
    };

    // from 704 to 144,320 ticks
    it.each([1, 7, 9, 13, 26, 52, 128, 205])("is a loss on a clock that loses, written %i times", times => {
        const judged = byRate(written("euclidean_swings", times));
        expect(judged.by_rate!.spans).toHaveLength(3);
        expect(judged.losses).not.toEqual([]);
    });

    // from 2,112 to 143,616 ticks
    it.each([1, 3, 6, 17, 43, 68])("is no loss on a clock that holds, written %i times", times => {
        const judged = byRate(written("takt_batches_observed", times));
        expect(judged.by_rate!.spans).toEqual(expect.any(Array));
        expect(judged.losses).toEqual([]);
    });

    // 36,608 ticks: a long run of one window cycle, and a state that is back after two
    it("is the same loss with whole repeats judged, written 52 times", () => {
        const whole = byRateOfWholeRepeats(written("euclidean_swings", 52));
        expect(whole.losses).not.toEqual([]);
        expect(whole).toEqual(byRate(written("euclidean_swings", 52)));
    });

    // 90,816 ticks: a long run of one window cycle
    it("is no loss with whole repeats judged on the clock that holds, written 43 times", () => {
        const whole = byRateOfWholeRepeats(written("takt_batches_observed", 43));
        expect(whole.losses).toEqual([]);
        expect(whole).toEqual(byRate(written("takt_batches_observed", 43)));
    });
});

// Two copies behind their targets for good, each clock on a long run of one window cycle
describe("a loss of two copies, with whole repeats judged", () => {
    const window_cycle_ticks = 36_000;
    const clockOf = (config: Config, period: number, open: number) => ({ config, window_cycle_ticks,
        windows: { "inserter:1": Array.from({ length: window_cycle_ticks / period }, (_, i) => ({ start: 1 + i * period, end: open + i * period })) } });

    it.each([
        // the lanes bring half of what the copies take
        { name: "with a state that is back after 2 window cycles", clock: clockOf(suppliedRow(100 + 100 / 3, 30, 15), 480, 60) },
        { name: "with a state that is back after 4 window cycles", clock: clockOf(suppliedRow(100, 30, 15), 480, 100) },
        { name: "with a state that is back after 8 window cycles", clock: clockOf(suppliedRow(112.5, 30, 15), 360, 100) },
        // the taker is short by two hands in five window cycles, and by only one in the three that shorter runs leave
        { name: "where a shorter run of one copy alone names no taker", clock: clockOf(suppliedRow(100, 1, 1), window_cycle_ticks, 24) },
        { name: "where a shorter warm-up of the copies names no taker", clock: clockOf(suppliedRow(100, 2, 1.99), 2_400, 24) },
    ])("is judged as without the setting, $name", ({ clock }) => {
        const whole = byRateOfWholeRepeats(clock);
        expect(whole.losses).not.toEqual([]);
        expect(whole.by_rate).toEqual({ spans: [1, 2, 4] });
        expect(whole).toEqual(byRate(clock));
    });
});

describe("the cases #733 leaves open", () => {
    // AGRICULTURAL_SCIENCE_250: its biochambers burn nutrients (and nutrients and bioflux spoil)
    it("leaves a build whose machines burn fuel to the run of one copy alone", async () => {
        expect(rateOpenCaseOfBuild(await loadConfigFromFile(config_paths.AGRICULTURAL_SCIENCE_250))).toBe("fuel");
    });

    it("leaves a part copy to the run of one copy alone, and judges a build of whole copies whose items do not spoil", async () => {
        const config = await loadConfigFromFile(config_paths.LOGISTIC_SCIENCE_240);
        expect(rateOpenCaseOfBuild({ ...config, setpoint: { ...config.setpoint, copies: 10.5 } })).toBe("part_copy");
        expect(rateOpenCaseOfBuild(config)).toBeNull();
    });

    it("with the switch off for the call: the run of one copy alone judges, and the judgement says nothing of the rate", async () => {
        const config = withFacts(await loadConfigFromFile(config_paths.LOGISTIC_SCIENCE_240), { "2/1": dead_end, "2/2": dead_end });
        const judged = judgeSharedLanes(config, { "inserter:1": [{ start: 52, end: 71 }, { start: 76, end: 95 }], "inserter:2": [{ start: 1, end: 49 }] }, 176, quiet, { by_rate: false });
        expect(judged.by_rate).toBeUndefined();
    });
});
