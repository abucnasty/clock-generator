import { type PlanningOverrides, withPlanningPeriod } from "../../config/planning-period";
import { createHash } from "crypto";
import { createRequire } from "module";
import path from "path";
import { OpenRange } from "../../data-types";
import { itemRef } from "../../data/item-ref";
import { stockSeriesOf } from "../wake-ups/machine-stock";
import { buildAsBuiltConfig, runClockOnBuild } from "../trial/trial-core";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { planClockAlternatives, runClockAlternativeTask } from "../alternatives/alternatives-plan";
import { type ClockAlternativesResult, type ClockAlternativeRun } from "../alternatives/alternatives-types";
import { loadConfigFromFile } from "../../config/loader";
import { ConfigSchema, type Config } from "../../config/schema";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { meteredTakersClock } from "../candidates/metered-takers";
import { quiet } from "../generate-blueprint-test-helpers";
import { once } from "../../../tests/crafting/once";
import { oneFoundry } from "../../../tests/configs/foundry-takers";
import { combineClockAlternativeRuns } from "../search";
import { coordinatedSourcesInputOf } from "../candidates/coordinated-sources-parts";
import { runCoordinatedSourcesTask } from "../alternatives/alternatives-tasks";
import { runNeighbourClocksTask } from "../alternatives/neighbour-clocks-task";
import { type SourcesEnd } from "../candidates/sources-end";
import { type BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { CircuitReplay } from "../clock/circuit-replay";
import { leaveOutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

/** The science outputs of the assemblers, which the output step clocks */
const SCIENCE_OUTPUTS = [1, 4, 13];

/** Replay the exported circuits from the wires of their blueprints and compare what each enable combinator puts out, tick
 * by tick over one window cycle once the counter runs, with the command the clock was planned to give its inserters. The
 * combinator that holds the clock on the filter's output answers the count two ticks late, as the planned command does. A clock none of
 * whose windows repeats within the window cycle has no modulo export (`repeats` false). */
function checkScienceExport(config: Config, clock: BlueprintGenerationResult, ids: readonly number[], repeats = true) {
    const period = clock.simulation_duration.ticks;
    const windows = new Map(Object.entries(clock.clock_windows).map(([id, ranges]) =>
        [id, ranges.map(range => OpenRange.from(range.start, range.end))]));
    const built = buildAsBuiltConfig(config, windows, period);
    // This fixture has a whole counter and offers the floor export, and with repeating windows the modulo export too.
    expect(clock.subtick).toBeUndefined();
    expect(clock.modulo_blueprint !== undefined).toBe(repeats);
    expect(clock.modulo_schedule !== undefined).toBe(repeats);
    const forms = [{ name: "floor", blueprint: clock.blueprint, schedule: clock.schedule },
        ...(repeats ? [{ name: "modulo", blueprint: clock.modulo_blueprint!, schedule: clock.modulo_schedule! }] : [])];
    for (const { name, blueprint, schedule } of forms) {
        expect(schedule.counted_ticks, name).toBe(period);
        const replay = new CircuitReplay(blueprint);
        const seen = new Map(schedule.inserter_combinators.map(group => [group.entity_number, [] as boolean[]]));
        for (let step = 0; step < 3 * period; step++) {
            replay.step();
            // the first two window cycles let the counter and the modulo settle
            if (step < 2 * period) continue;
            for (const [entity_number, ticks] of seen) ticks.push([...replay.output(entity_number).values()].some(count => count > 0));
        }
        const clocked = new Set<number>();
        // each arm of `ids` has its own enable combinator and a window that is neither always on nor always off
        for (const id of ids) {
            const groups = schedule.inserter_combinators.filter(group => group.inserter_ids.includes(id));
            expect(groups, `${name} export of inserter ${id}`).toHaveLength(1);
            expect(blueprint.entities.find(entity => entity.entity_number === groups[0].entity_number)?.tags?.clock_generator.inserters).toContain(id);
            clocked.add(id);
        }
        for (const group of schedule.inserter_combinators) {
            for (const id of group.inserter_ids) {
                const control = built.inserters.find(arm => arm.id === id)?.overrides?.enable_control;
                if (control?.mode !== "CLOCKED") {
                    expect(clocked.has(id), `inserter ${id} is clocked`).toBe(false);
                    continue;
                }
                const expected = Array.from({ length: period }, (_, tick) => control.ranges.some(range => range.start <= tick && tick <= range.end));
                const replayed = seen.get(group.entity_number)!;
                expect(replayed, `${name} export of inserter ${id}`).toEqual(expected);
                if (clocked.has(id)) {
                    expect(replayed).toContain(true);
                    expect(replayed).toContain(false);
                }
            }
        }
    }
}

// A utility science build at 320 a second with 3 copies: two foundries each hand low density structure to three of the six assemblers.
// The maker is called as the generation calls it. The record job UTILITY_SCIENCE_320_METERED_TAKERS is the same build with the directions
// of its shared belts stated: the record pins the verdicts, rates and window cycles of its clocks and the selected clock, and its per-job
// checks (tests/game/builds/job-checks/samples.ts) the metered clock's maker, strategy and output swings.
describe("Round-Robin Polling with metered takers on a build whose foundries each feed three assemblers", () => {
    let configuration: Config;
    let metered: BlueprintGenerationResult;
    beforeAll(async () => {
        configuration = await loadConfigFromFile(path.join(__dirname, "..", "fixtures", "utility-science-320-metered-takers.json"));
        metered = meteredTakersClock(configuration, quiet);
    });

    it("clocks only the takers of the foundries, with the full pickup and the following swing entry both enabled, in turn; every other inserter is always enabled", () => {
        const enable_windows = metered.clock_windows;
        const source = (id: string) => configuration.inserters.find(inserter => `inserter:${inserter.id}` === id)!.source;
        const takers = Object.keys(enable_windows).filter(id => id.startsWith("inserter:") && !(enable_windows[id].length === 1 && enable_windows[id][0].start === 0 && enable_windows[id][0].end === 323));
        expect(takers.sort()).toEqual(["inserter:14", "inserter:16", "inserter:17", "inserter:5", "inserter:6", "inserter:9"]);
        for (const id of takers) {
            expect(source(id).type, id).toBe("machine");
            expect(enable_windows[id].map(range => range.end - range.start + 1), id).toEqual([2, 2, 2]);
            expect(enable_windows[id].map(range => range.start - enable_windows[id][0].start), id).toEqual([0, 108, 216]);
        }
        const first = (id: string) => enable_windows[id][0].start;
        // foundry 3's takers 36 apart, foundry 7's the same, 18 after foundry 3's
        expect(["inserter:5", "inserter:6", "inserter:9"].map(first)).toEqual([0, 36, 72]);
        expect(["inserter:14", "inserter:16", "inserter:17"].map(first)).toEqual([18, 54, 90]);
        const others = Object.keys(enable_windows).filter(id => id.startsWith("inserter:") && !takers.includes(id));
        expect(others).toHaveLength(15);
        for (const id of others) expect(enable_windows[id], id).toEqual([{ start: 0, end: 323 }]);
    });

    // Use the same six turn placements together from the cold start. Only the width differs.
    function coldTurns(width: number) {
        const enable_windows = new Map(Object.entries(metered.clock_windows).map(([id, ranges]) => [id,
            ranges.map(range => OpenRange.from(range.start, ranges.length === 3 ? range.start + width - 1 : range.end))]));
        const config = {...configuration, overrides: {...configuration.overrides, judged_start: "cold" as const}};
        const run = runClockOnBuild(config, enable_windows, 324, quiet, { warmup_window_cycles: 0, observation_ticks: 136,
            record_timetable: true, machine_stock: true, factorio_states: false });
        const stock = run.machine_stock!;
        const arm = (id: number, tick: number) => {
            const name = `inserter:${id}`;
            const series = stock.inserters.find(entry => entry.inserter_id === name)!;
            const timetable = run.timetable!.find(entry => entry.inserter_id === name)!;
            const held = series.held.slice(0, tick);
            let picked = 0, dropped = 0;
            for (let i = 0; i < held.length; i++) {
                const change = held[i] - (held[i - 1] ?? 0);
                if (change > 0) picked += change;
                else dropped -= change;
            }
            return { held: held[tick - 1], picked, dropped, phase: series.status[tick - 1], enabled: timetable.open(tick) };
        };
        return { arm, input: (id: number, tick: number) =>
            stockSeriesOf(stock.machines.find(it => it.machine_id === `machine:${id}`)!.inputs, itemRef("low-density-structure"))![tick - 1] };
    }

    it.each([8, 9])("tests the first return against the inclusive end of a %i-tick enable window", width => {
        const turn = coldTurns(width);
        expect(turn.arm(6, 38).held).toBe(16);
        expect([turn.arm(6, 42).dropped, turn.input(2, 42)]).toEqual([16, 13]);
        // The foundry has 8 items for the second hand: inserters 8 and 15 are on one decider and wait for the same first plastic, and 15, wired after
        // 8, takes a full hand first. Foundry 3 has its plastic from inserter 8 a tick later.
        expect(turn.arm(6, 46).picked).toBe(width === 8 ? 16 : 24);
    });

    it.each([1, 2])("keeps the cold partial until the next opening at width %i", width => {
        const turn = coldTurns(width);
        expect(turn.arm(14, 20).held).toBe(4);
        expect(turn.arm(14, 127)).toMatchObject({picked: 4, dropped: 0});
        expect(turn.arm(14, 128).held).toBe(16);
        expect(turn.arm(14, 129)).toMatchObject({phase: "SWING", enabled: width === 2});
        expect(turn.arm(14, 136)).toMatchObject({picked:16, dropped:16});
    });

});

const SERVICE_TICKS = 120;
/** The belt-fed inputs of the three assemblers (processing units and flying robot frames), and the taker that feeds each one's assembler */
const BELT_INPUTS = [2, 3, 10];
const TAKER_OF: Record<number, number> = { 2: 5, 3: 6, 10: 9 };
type Ranges = { start: number; end: number }[];
const ticksOf = (ranges: Ranges) => new Set(ranges.flatMap(range => Array.from({ length: range.end - range.start + 1 }, (_, i) => range.start + i)));

// One foundry of that build with its three assemblers (tests/configs/foundry-takers.ts), 48 packs a second. The worker's runs before the
// composition are made once, and each case composes them again.
describe("the clocks made after Round-Robin Polling with metered takers, on one foundry that feeds three assemblers", () => {
    interface Worker { configuration: Config; runs: (ClockAlternativeRun | null)[]; input: ReturnType<typeof coordinatedSourcesInputOf> }
    function workerOf(configuration: Config, left_out: readonly string[] = []): Worker {
        const plan = planClockAlternatives(configuration, { logger: quiet });
        expect(plan.tasks.map(task => task.id)).toEqual(expect.arrayContaining([...left_out]));
        const runs = [plan.primary, ...plan.tasks.filter(task => !task.coordinated_sources && !task.explored && !left_out.includes(task.id))
            .map(task => runClockAlternativeTask(configuration, plan.context, task.id, { logger: quiet }))];
        const before = combineClockAlternativeRuns(runs, alternative => alternative.ranking);
        return { configuration, runs, input: coordinatedSourcesInputOf(runs, before.order.map(index => before.alternatives[index].id)) };
    }
    let configuration: Config;
    let worker: Worker;
    // Faster assemblers, on which the whole generation selects the clock composed from the metered turns.
    let fast: Config;
    let generated: ClockAlternativesResult;
    beforeAll(async () => {
        configuration = await oneFoundry();
        // The cases test the steps of the composition from the metered turns. A generation makes those turns only while no clock is stable, and
        // these two tasks each make a stable clock of this build with fewer wake-ups than the composed one, which would be selected instead.
        worker = workerOf(configuration, ["derived", "uneven-output"]);
        fast = await oneFoundry({ assembler_speed: 80 });
        generated = generateClockAlternatives(fast, { logger: quiet });
    });
    const selectedOf = (result: Pick<ClockAlternativesResult, "alternatives" | "selected_index">) => result.alternatives[result.selected_index];

    it("uses the compatible requested count and LCM even with a different primary count", () => {
        const context = { swings: 6, primary_stable: false, window_cycle_ticks: 360,
            secondary_planning: { source: "primitive-primary" as const, terminal_swing_count: 1 } };
        const result = runClockAlternativeTask({ ...configuration, overrides: { ...configuration.overrides, terminal_swing_count: 6, lcm: 1 } as PlanningOverrides },
            context, "metered-takers", { logger: quiet });
        const clock = result?.alternatives[0]?.result;
        expect([clock?.used_terminal_swing_count, clock?.used_lcm]).toEqual([6, 1]);
    });

    it("recommends a clock with a proper enable window on each science output", () => {
        const selected = selectedOf(generated);
        const clock = selected.result;
        expect([selected.id, selected.verdict, selected.assessment.items_per_second.toFixed(2), clock.simulation_duration.ticks])
            .toEqual(["coordinated_sources", "stable", "48.00", 360]);
        for (const id of SCIENCE_OUTPUTS) {
            const width = ticksOf(clock.clock_windows[`inserter:${id}`]).size;
            expect(width, `inserter ${id}`).toBeGreaterThan(0);
            expect(width, `inserter ${id}`).toBeLessThan(360);
        }
        checkScienceExport(fast, clock, [...SCIENCE_OUTPUTS, ...BELT_INPUTS]);
    });

    it("recommends a stable clock with at most 840 wake-ups a minute where clocks made before the metered turns are stable", () => {
        const { verdict, assessment, result } = selectedOf(generateClockAlternatives(configuration, { logger: quiet }));
        expect([verdict, assessment.items_per_second.toFixed(2), result.simulation_duration.ticks]).toEqual(["stable", "48.00", 360]);
        expect(wakeUpsOf(result)).toBeLessThanOrEqual(840);
        checkScienceExport(configuration, result, [...SCIENCE_OUTPUTS, ...BELT_INPUTS, ...Object.values(TAKER_OF)], false);
    });

    type Proposed = { proposals: { form: string; changes: Record<string, Ranges> }[] };
    type StaggerProposals = { groups: { belt: string; proposals: { reference: string; changes: Record<string, Ranges> }[] }[] };
    type OutputProposals = { changes: Record<string, Ranges> };
    /** What a case makes of the proposals of the three steps, and whether the belt-fed inputs come to the composition always enabled */
    interface Case { outputs?: (it: OutputProposals) => OutputProposals; inputs?: (it: Proposed) => Proposed; staggers?: (it: StaggerProposals) => StaggerProposals; open_inputs?: boolean }
    /** The composition from the worker's runs, with the proposals of its steps altered where the composition reads them (in dist/, as the engine runs) */
    function compose({ outputs, inputs, staggers, open_inputs = false }: Case = {}, { configuration, runs, input: worker_input } = worker) {
        const step = (file: string) => createRequire(__filename)(path.join(__dirname, "..", "..", "..", "dist", "crafting", "candidates", file));
        const proposed = { outputs: [] as OutputProposals[], inputs: [] as Proposed[], staggers: [] as StaggerProposals[] };
        const altered = <T>(file: string, name: string, seen: T[], alter: (it: T) => T = it => it) => {
            const owner = step(file);
            const propose = owner[name];
            return vi.spyOn(owner, name).mockImplementation((...args: unknown[]) => {
                const made = propose(...args) as T;
                seen.push(made);
                return alter(made);
            });
        };
        const spies = [altered("metered-output-windows.js", "meteredOutputWindows", proposed.outputs, outputs),
            altered("metered-input-windows.js", "meteredInputWindows", proposed.inputs, inputs),
            altered("staggered-input-windows.js", "staggeredInputWindows", proposed.staggers, staggers)];
        const input = structuredClone(worker_input);
        if (open_inputs) {
            for (const part of input.parts) for (const id of BELT_INPUTS) part.windows[`inserter:${id}`] = [{ start: 0, end: part.window_cycle_ticks - 1 }];
        }
        try {
            const composed = runCoordinatedSourcesTask(configuration, input, { logger: quiet });
            return { selected: selectedOf(combineClockAlternativeRuns([...runs, composed], alternative => alternative.ranking)), proposed };
        } finally {
            for (const spy of spies) spy.mockRestore();
        }
    }
    const noStagger = (it: StaggerProposals) => ({ ...it, groups: it.groups.map(group => ({ ...group, proposals: [] })) });
    // the compositions several cases read or compare their own with
    const unaltered = once(() => compose());
    const unstaggered = once(() => compose({ staggers: noStagger }));
    const inputsKeptOpen = once(() => compose({ open_inputs: true, staggers: noStagger, inputs: it => ({ ...it, proposals: [] }) }));
    const exportedOf = (clock: BlueprintGenerationResult) => createHash("sha256")
        .update(JSON.stringify([clock.clock_windows, clock.blueprint, clock.schedule, clock.modulo_blueprint, clock.modulo_schedule])).digest("hex");
    const wakeUpsOf = (clock: BlueprintGenerationResult) => clock.stability_check.as_built!.wake_ups!.wake_ups_per_minute;

    /** The clock a refusal leaves is the clock made where the step proposed nothing, in its windows and its two exports */
    function expectKept(refused: Case, nothing: () => ReturnType<typeof compose>, ids: number[], field: "metered_output_windows" | "metered_input_windows" | "staggered_input_windows", decision: object) {
        const { selected: kept, proposed } = compose(refused);
        const unchanged = nothing().selected;
        expect([kept.id, kept.verdict, kept.assessment.items_per_second.toFixed(2)]).toEqual([unchanged.id, "stable", "48.00"]);
        expect(kept.result.clock_windows).toEqual(unchanged.result.clock_windows);
        expect(exportedOf(kept.result)).toBe(exportedOf(unchanged.result));
        for (const id of ids) expect(kept.result[field]?.[`inserter:${id}`], `inserter ${id}`).toEqual(decision);
        return { kept: kept.result, proposed };
    }

    it("carries the metered turns through the worker tasks to the selected clock and its two exports", () => {
        const fast_worker = workerOf(fast);
        const { selected: fast_composed } = compose({}, fast_worker);
        for (const [made_of, selected] of [[worker, unaltered().selected], [fast_worker, fast_composed]] as const) {
            expect(made_of.input.parts.some(part => part.metered_takers?.length === 3)).toBe(true);
            expect([selected.id, selected.verdict, selected.assessment.items_per_second.toFixed(2)]).toEqual(["coordinated_sources", "stable", "48.00"]);
            for (const [id, first] of [[5, 0], [6, 40], [9, 80]]) {
                expect(selected.result.clock_windows[`inserter:${id}`]).toEqual([0, 120, 240].map(turn => ({ start: first + turn, end: first + turn + 1 })));
            }
            checkScienceExport(made_of.configuration, selected.result, SCIENCE_OUTPUTS);
        }
        // the tightening of a generation moves the starts and ends of these windows, not the turns
        const whole = selectedOf(generated).result;
        for (const id of [5, 6, 9, ...SCIENCE_OUTPUTS]) expect(whole.clock_windows[`inserter:${id}`]).toEqual(fast_composed.result.clock_windows[`inserter:${id}`]);
    });

    it("makes the clock of the search again from the settings that one worker request hands to the next", () => {
        const ends: SourcesEnd[] = [];
        const searched = runCoordinatedSourcesTask(configuration, structuredClone(worker.input), { logger: quiet }, [], undefined, end => { ends.push(end); })!.alternatives[0].result;
        // as the page sends it to another worker; no clock has fewer than 0 wakeups, so the clocks are given with their windows as composed
        const input = { end: JSON.parse(JSON.stringify(ends[0])) as SourcesEnd, selected_wake_ups: 0, beside: {} };
        const again = runNeighbourClocksTask(configuration, input, { logger: quiet }).at(-1)!.alternatives[0].result;
        for (const id of SCIENCE_OUTPUTS) expect(again.metered_output_windows?.[`inserter:${id}`]?.kind, `inserter ${id}`).toBe("bounded");
        expect(again.metered_output_windows).toEqual(searched.metered_output_windows);
        expect(again.metered_input_windows).toEqual(searched.metered_input_windows);
        expect(again.staggered_input_windows).toEqual(searched.staggered_input_windows);
        expect(exportedOf(again)).toBe(exportedOf(searched));
    });

    it("keeps the selected and exported controls when the whole clock refuses a proposed output window", () => {
        // one tick of each turn, which no output can be served in; the stagger step after it is silenced on both runs
        const { kept, proposed } = expectKept({ staggers: noStagger, outputs: it => ({ ...it, changes: Object.fromEntries(Object.entries(it.changes)
            .map(([id, ranges]) => [id, ranges.map(range => ({ start: range.start, end: range.start }))])) }) },
        () => compose({ staggers: noStagger, outputs: it => ({ ...it, changes: {} }) }), SCIENCE_OUTPUTS, "metered_output_windows", { kind: "retained", reason: "joint_check_failed" });
        expect(proposed.outputs.some(it => SCIENCE_OUTPUTS.every(id => `inserter:${id}` in it.changes))).toBe(true);
        // the controls kept are the all-cycle ones, not the windows the unaltered step proposes and the clock accepts
        for (const id of SCIENCE_OUTPUTS) expect(ticksOf(kept.clock_windows[`inserter:${id}`]).size, `inserter ${id}`).toBe(360);
        const accepted = unstaggered().selected.result;
        for (const id of SCIENCE_OUTPUTS) {
            expect(accepted.metered_output_windows?.[`inserter:${id}`]?.kind).toBe("bounded");
            expect(ticksOf(accepted.clock_windows[`inserter:${id}`]).size, `inserter ${id}`).toBeLessThan(360);
        }
    });

    /** The ticks of one service interval an arm is enabled at, after checking each interval is the same */
    function intervalOf(clock: BlueprintGenerationResult, id: number): boolean[] {
        const on = ticksOf(clock.clock_windows[`inserter:${id}`]);
        const interval = (from: number) => Array.from({ length: SERVICE_TICKS }, (_, tick) => on.has(from + tick));
        for (let from = 0; from < 360; from += SERVICE_TICKS) expect(interval(from), `inserter ${id} from ${from}`).toEqual(interval(0));
        return interval(0);
    }
    /** How many windows an interval has, one over its wrap counted once */
    const openingsOf = (interval: boolean[]) => interval.filter((enabled, tick) => enabled && !interval[(tick + SERVICE_TICKS - 1) % SERVICE_TICKS]).length;
    /** The interval moved back by the turn of the arm's taker */
    const fromTurn = (clock: BlueprintGenerationResult, id: number) => {
        const turn = clock.clock_windows[`inserter:${TAKER_OF[id]}`][0].start % SERVICE_TICKS;
        const interval = intervalOf(clock, id);
        return interval.map((_, tick) => interval[(tick + turn) % SERVICE_TICKS]);
    };

    it("keeps the belt-fed inputs of metered assemblers in one window each service interval", () => {
        // the parts of this build window these inputs already: here they come always enabled, for the input step to window
        const clock = compose({ open_inputs: true }).selected.result;
        for (const id of BELT_INPUTS) {
            const interval = intervalOf(clock, id);
            expect(openingsOf(interval), `inserter ${id}`).toBe(1);
            expect(interval.filter(Boolean).length, `inserter ${id}`).toBe(18);
            expect(clock.metered_input_windows?.[`inserter:${id}`]?.kind, `inserter ${id}`).toBe("bounded");
        }
        expect(wakeUpsOf(clock)).toBe(660);
        expect(wakeUpsOf(compose({ open_inputs: true, inputs: it => ({ ...it, proposals: [] }) }).selected.result)).toBe(1260);
        checkScienceExport(configuration, clock, [...SCIENCE_OUTPUTS, ...BELT_INPUTS]);
    });

    it("staggers a shared belt-input window to each assembler's turn", () => {
        const clock = unaltered().selected.result;
        // not all at the same ticks, and the same once each is moved back by its taker's turn
        const inputs = BELT_INPUTS.map(id => intervalOf(clock, id));
        expect(inputs[1]).not.toEqual(inputs[0]);
        for (const id of BELT_INPUTS) {
            expect(fromTurn(clock, id), `inserter ${id}`).toEqual(fromTurn(clock, 2));
            expect(clock.staggered_input_windows?.[`inserter:${id}`], `inserter ${id}`).toMatchObject({ kind: "staggered", role: "input", reference: "inserter:10" });
        }
        expect(wakeUpsOf(clock)).toBe(830);
        const shared = unstaggered().selected.result;
        for (const id of BELT_INPUTS) expect(intervalOf(shared, id), `inserter ${id}`).toEqual(intervalOf(shared, 2));
        expect(wakeUpsOf(shared)).toBe(880);
    });

    const inputs = (alter: (ranges: Ranges) => Ranges) => (it: Proposed) => ({ ...it, proposals: it.proposals.slice(0, 1).map(proposal => ({ ...proposal,
        changes: Object.fromEntries(Object.entries(proposal.changes).map(([id, ranges]) => [id, alter(ranges)])) })) });
    // An assembler takes 48 items a window cycle by its belt-fed input, three hands of 16.
    it.each([
        // two windows of 13 ticks: a second hand's pick does not fit in either, and the clock falls short in its first window cycle
        { name: "windows too short for its hands", alter: (it: Ranges) => it.slice(0, 2).map(({ start }) => ({ start, end: start + 12 })),
            decision: { kind: "retained", reason: "joint_check_failed", stage: "first_window_cycle" } },
        // three windows of 4 ticks: a hand fits in each and it holds, with no tick to spare
        { name: "windows with no tick to spare", alter: (it: Ranges) => it.map(({ start }) => ({ start: start + 1, end: start + 4 })),
            decision: { kind: "retained", reason: "joint_check_failed", stage: "margin" } },
    ])("keeps the selected and exported controls when the clock refuses input $name", ({ alter, decision }) => {
        const { kept, proposed } = expectKept({ open_inputs: true, staggers: noStagger, inputs: inputs(alter) },
            inputsKeptOpen, BELT_INPUTS, "metered_input_windows", decision);
        expect(proposed.inputs.some(it => it.proposals.some(({ changes }) => BELT_INPUTS.every(id => `inserter:${id}` in changes)))).toBe(true);
        for (const id of BELT_INPUTS) expect(kept.clock_windows[`inserter:${id}`], `inserter ${id}`).toEqual([{ start: 0, end: 359 }]);
    });

    const staggers = (alter: (proposals: StaggerProposals["groups"][number]["proposals"]) => StaggerProposals["groups"][number]["proposals"]) =>
        (it: StaggerProposals) => ({ ...it, groups: it.groups.map(group => ({ ...group, proposals: alter(group.proposals) })) });
    it.each([
        // the windows moved to the turns and cut to a tick: no hand is filled in the first window cycle
        { name: "leaves no time to fill a hand", decision: { kind: "retained", reason: "joint_check_failed", stage: "first_window_cycle" },
            alter: staggers(it => it.slice(0, 1).map(proposal => ({ ...proposal, changes: Object.fromEntries(Object.entries(proposal.changes)
                .map(([id, ranges]) => [id, ranges.map(({ start }) => ({ start, end: start }))])) }))) },
        // inserter 3 keeps the shared window: it holds, and wakes the inserters as often as the shared window does
        { name: "saves no wake-up", decision: { kind: "retained", reason: "no_fewer_wake_ups" }, alter: staggers(it => it.filter(({ reference }) => reference === "inserter:3")) },
    ])("keeps the selected and exported controls when the clock refuses a stagger that $name", ({ alter, decision }) => {
        const { kept, proposed } = expectKept({ staggers: alter }, unstaggered, BELT_INPUTS, "staggered_input_windows", decision);
        // the real step proposed each of the three inputs as the one that keeps the shared window
        expect(proposed.staggers.flatMap(it => it.groups.flatMap(group => group.proposals.map(({ reference }) => reference)))).toEqual(["inserter:2", "inserter:10", "inserter:3"]);
        for (const id of BELT_INPUTS) expect(kept.clock_windows[`inserter:${id}`], `inserter ${id}`).toEqual(kept.clock_windows["inserter:2"]);
    });
});

/** Two direct takers feed the same recipe. A drill or a recycler also places its result directly. */
function placementConfiguration(
    source: { recipe: Config["machines"][number]["recipe"]; prototype: string; crafting_speed: number; ingredients: string[]; result: string },
    target: { recipe: Config["machines"][number]["recipe"]; prototype: string; crafting_speed: number },
    output_swings: number,
    drill?: { item: string; targets: number[] },
    buffer_item?: string,
) {
    const machine = (id: number) => ({ type: "machine", id });
    const chest = (id: number) => ({ type: "chest", id });
    const { ingredients, result, ...source_machine } = source;
    const target_ids = [2, 3];
    return withPlanningPeriod(ConfigSchema.parse({
        setpoint: { item: itemRef(target.recipe.name), items_per_second: 40, copies: 1 },
        machines: [{ id: 1, ...source_machine, productivity: 0, result_target: buffer_item === undefined ? undefined : chest(3) },
            ...target_ids.map(id => ({ id, ...target, productivity: 0 }))],
        inserters: [...ingredients.map((item, index) => ({ id: index + 1, source: chest(1), sink: machine(1), filters: [itemRef(item)] })),
            ...target_ids.map(id => ({ id: id + 1, source: machine(1), sink: machine(id), filters: [itemRef(result)] })),
            ...target_ids.map(id => ({ id: id + 3, source: machine(id), sink: chest(2), filters: [itemRef(target.recipe.name)] }))],
        drills: drill === undefined ? undefined : { configs: drill.targets.map(id => ({
            id: id - 1, type: "big-mining-drill", mined_item_name: itemRef(drill.item), speed_bonus: 8, productivity: 0, target: machine(id),
        })) },
        chests: [{ id: 1, type: "infinity-chest", item_filter: ingredients.map(name => ({ item_name: itemRef(name), request_count: 100 })) },
            { id: 2, type: "infinity-chest", remove_unfiltered_items: true },
            ...(buffer_item === undefined ? [] : [{ id: 3, type: "buffer-chest", item_filter: itemRef(buffer_item), storage_size: 1 }])],
        belts: [], overrides: { terminal_swing_count: output_swings },
    }), 1);
}

describe("source and target placement on a metered route", () => {
    const recycler = { recipe: { name: "iron-gear-wheel-recycling", quality: 'normal' as const }, prototype: "recycler", crafting_speed: 16,
        ingredients: ["iron-gear-wheel"], result: "iron-plate" };
    const sticks = { recipe: { name: "iron-stick", quality: 'normal' as const }, prototype: "assembling-machine-3", crafting_speed: 5 };
    const shared_route = expect.objectContaining({ reason: { code: "metered_window_unproved", inserter: 3, cause: "shared_route" } });

    it("refuses when a mining drill supplies the same coal as a metered taker", () => {
        const configuration = placementConfiguration({ recipe: { name: "coal-synthesis", quality: 'normal' as const }, prototype: "chemical-plant", crafting_speed: 40,
            ingredients: ["carbon", "sulfur"], result: "coal" }, { recipe: { name: "plastic-bar", quality: 'normal' as const }, prototype: "chemical-plant", crafting_speed: 10 }, 2, { item: "coal", targets: [2] });
        expect(() => meteredTakersClock(configuration, quiet)).toThrow(shared_route);
    });

    it("refuses when the recycler also places the metered iron plate into an accepting chest", () => {
        const configuration = placementConfiguration(recycler, sticks, 2, undefined, "iron-plate");
        expect(() => meteredTakersClock(configuration, quiet)).toThrow(shared_route);
    });

    it("refuses a recycler result aimed at a buffer for another item", () => {
        const configuration = placementConfiguration(recycler, sticks, 2, undefined, "copper-plate");
        expect(() => meteredTakersClock(configuration, quiet)).toThrow("Machine 1 places its results into buffer chest 3. The clock generator cannot clock that yet.");
    });

    it("keeps the brick takers when the drills supply iron ore to the same concrete machines", () => {
        const configuration = placementConfiguration({ recipe: { name: "stone-brick", quality: 'normal' as const }, prototype: "electric-furnace", crafting_speed: 96,
            ingredients: ["stone"], result: "stone-brick" }, { recipe: { name: "concrete", quality: 'normal' as const }, prototype: "assembling-machine-3", crafting_speed: 20 }, 10, { item: "iron-ore", targets: [2, 3] });
        const clock = meteredTakersClock(configuration, quiet);
        expect([clock.used_terminal_swing_count, clock.used_lcm, clock.stability_check.as_built?.holds]).toEqual([10, 1, true]);
    });
});
