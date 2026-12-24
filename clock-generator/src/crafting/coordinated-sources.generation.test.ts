import { observeVerification, type VerificationEvent } from "./search/verification/record";
import { beforeAll, describe, expect, it } from "vitest";
import { loadConfigFromFile } from "../config/loader";
import { config_paths } from "../config/config-paths";
import type { Config } from "../config/schema";
import { generateClockAlternatives } from "./alternatives";
import { planClockAlternatives, runClockAlternativeTask } from "./alternatives-plan";
import { runCoordinatedSourcesTask } from "./alternatives-tasks";
import { type ClockAlternativeRun } from "./alternatives-types";
import { combineClockAlternativeRuns } from "./search";
import { coordinatedSourcesInputOf, type CoordinatedSourcesInput, type CoordinatedSourcesPart } from "./candidates/coordinated-sources-parts";
import type { NotMadeClock } from "./why-not-stable";
import { oneFoundry } from "../../tests/configs/foundry-takers";
import { withCopies } from "../../tests/configs/small-builds";
import { quiet } from "./generate-blueprint-test-helpers";
import { withRunMemo } from "./plan/run-memo";
import { currentRunMemo } from "./plan/run-backend";
import { disturbanceTrialKey } from "./trial";
import type { MakerLogEvent, MakerReason } from "./maker-log";

const options = { logger: quiet };
/** Two copies of a foundry with two assemblers. Its clocks have the same window cycle, and the copies share the lanes of their belts. */
const twoCopies = () => oneFoundry({ takers: 2, copies: 2, foundry_speed: 300, assembler_speed: 200 });
/** What a maker log says of one composition of the per-branch clock */
type Composition = MakerLogEvent & { parts: Record<string, string>; wake_ups: number | null };
/** The strategy of a part that is not a listed clock, as the input gives a way of the grouped hands construction */
const WAY = { id: "round_robin_polling", tuning_method: "calculated" } as const;

/**
 * The input of the per-branch clock as a generation makes it, from the clocks made before it (the searches and the clocks for
 * another belt left out), and the signatures of those clocks
 */
function inputOf(config: Config): { config: Config; input: CoordinatedSourcesInput; signatures: string[] } {
    let primary = "";
    const plan = planClockAlternatives(config, options, (_context, _tasks, signature) => { primary = signature ?? ""; });
    const runs = [plan.primary, ...plan.tasks.filter(task => !task.only_when_needed && task.coordinated_sources !== true && task.explored !== true)
        .map(task => runClockAlternativeTask(config, plan.context, task.id, options, [primary]))];
    const combined = combineClockAlternativeRuns(runs, it => it.ranking);
    const signatures: string[] = [];
    const walk = (run: ClockAlternativeRun) => { signatures.push(run.signature); run.also?.forEach(walk); };
    runs.forEach(run => { if (run !== null) walk(run); });
    return { config, input: coordinatedSourcesInputOf(runs, combined.order.map(index => combined.alternatives[index].id)), signatures };
}

/** The per-branch clock made from an input, and what it wrote to not_made */
function composed(config: Config, input: CoordinatedSourcesInput, signatures: readonly string[]) {
    const not_made: NotMadeClock[] = [];
    const run = runCoordinatedSourcesTask(config, input, { ...options, onNotMade: clock => { not_made.push(clock); } }, signatures);
    return { run, not_made };
}

/** The same, and how often a judgement with the copies was read again: of the shared lanes, and of the losses on the copies */
const composedWithHits = (...args: Parameters<typeof composed>) => withRunMemo(() => {
    const made = composed(...args);
    const memo = currentRunMemo()!;
    return { ...made, hits: [memo.shared_lane_check_hits, memo.copies_trial_hits] };
});

// One copy of ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED: the recycler's inserters are outside the plan, and the recommended clock is planned on
// cycles of its own (`overrides.lcm`), which set their clocks
describe("the per-branch clock of a build with inserters outside the shared plan", () => {
    it("is tried on one copy under one key by the maker and the listing: the listing's trials of the clock made are the maker's", async () => {
        // inserters of the one copy share its lanes: without the trials on those lanes, the listing asks for the ones of one copy
        const sample = withCopies(await loadConfigFromFile(config_paths.ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED), 1);
        const made = inputOf({ ...sample, overrides: { ...sample.overrides, disturbance_trials_on_copies: false } });
        const recommended = made.input.parts.find(part => part.alternative_id === made.input.recommended_id)!;
        expect(recommended.plan?.lcm).toBeDefined();
        let hits = 0;
        const { run } = withRunMemo(() => {
            const evidence: VerificationEvent[] = [];
            const composed_here = observeVerification(event => evidence.push(event), () => composed(made.config, made.input, made.signatures));
            expect(evidence.some(e => e.kind === "starts" && e.plan.pass.kind === "continue" && e.diagnostics.coverage === "sampled")).toBe(true);
            expect(evidence.some(e => e.kind === "loss" && e.reused && !e.reports.length)).toBe(true);
            hits = currentRunMemo()!.loss_hits;
            return composed_here;
        });
        expect(run?.alternatives.map(it => it.id)).toEqual(["coordinated_sources"]);
        // the maker tried every composition once and the listing asked again for the one it lists
        expect(hits).toBe(1);
        // on the plan's config, with its cycles, the key of the clock made is another
        const clock = run!.alternatives[0].result;
        const on_plan = { ...made.config, overrides: { ...made.config.overrides, lcm: recommended.plan!.lcm } };
        expect(disturbanceTrialKey(on_plan, clock)).not.toBe(disturbanceTrialKey(made.config, clock));
    });
});

// The local choice for one copy ends on a clock of 20 wakeups a minute. There inserters 2 and 3 take from the lanes of belt 5 with the windows of
// takt_batches_swings_1, and with every inserter on these lanes each gets every second hand only. With the lanes it ends on another clock,
// which takes the windows for the belt from euclidean_swings and holds
describe("the per-branch clock of a build whose inserters share lanes", () => {
    it("is never the clock with fewest wakeups that loses swings on the lanes, but the one that holds with them", async () => {
        const compositions: Composition[] = [];
        const generated = generateClockAlternatives(await twoCopies(),
            { logger: quiet, check_every_clock: true, makerLog: event => { if (event.event === "composition") compositions.push(event as Composition); } });
        const read = (event: Composition) => [event.outcome, event.wake_ups, event.parts["belt:5"], (event.reason as MakerReason | null)?.code ?? null];
        // the clock that the choice for one copy ends on is dropped, and never listed
        const fewest = compositions.filter(event => event.wake_ups === 20).map(read);
        expect(fewest).toEqual([["taken", 20, "takt_batches_swings_1", null], ["dropped", 20, "takt_batches_swings_1", "does_not_hold_with_copies"]]);
        expect(compositions.filter(event => event.outcome === "listed").map(read)).toEqual([["listed", 40, "euclidean_swings", null]]);
        const donor = generated.alternatives.find(it => it.id === "takt_batches_swings_1")!;
        expect(donor.checked_lanes!.rows.filter(row => row.belt_id === 5).map(row => row.status)).toEqual(["failed", "failed"]);
        const selected = generated.alternatives[generated.selected_index];
        expect([selected.id, selected.verdict]).toEqual(["coordinated_sources", "stable"]);
        expect(selected.result.coordinated_sources!.parts["belt:5"]).toBe("euclidean_swings");
        expect(selected.checked_lanes!.rows.filter(row => row.belt_id === 5).map(row => row.status)).toEqual(["holds", "holds"]);
    }, 60_000);
});

// The per-branch clock of the lithium plate build (LITHIUM_PLATE_80_SILO_CHEST) is a check of that job in the record
// (tests/game/builds/job-checks/samples.ts): the record's generation is the same one

// Two copies of the utility science 120 build: the local choice keeps the recommended clock, which the maker judges with the copies before it refuses
describe("the per-branch clock of a build where the local choice keeps the recommended clock", () => {
    it("judges the recommended clock with the copies under the listing's keys: the listing's judgement is a hit", async () => {
        const config = withCopies(await loadConfigFromFile(config_paths.UTILITY_SCIENCE_120), 2);
        const hits = withRunMemo(() => {
            generateClockAlternatives(config, { logger: quiet, check_every_clock: true });
            const memo = currentRunMemo()!;
            return [memo.shared_lane_check_hits, memo.copies_trial_hits];
        });
        // the listing asks for the losses on the copies first, and for its judgement after them
        expect(hits).toEqual([4, 4]);
    });
});

// MILITARY_SCIENCE_240: the recommended clock and the best clock of one output swing have different window cycles, and a per-branch clock is
// made on each. No smaller build is known where both are made
describe("the per-branch clock of a build whose clocks have two window cycles", () => {
    it("is judged with the copies once a window cycle, and the clock of the other window cycle is listed where the first was made before", async () => {
        const { config, input, signatures } = inputOf(await loadConfigFromFile(config_paths.MILITARY_SCIENCE_240));
        const window_cycles = input.window_cycle_ids!.map(id => input.parts.find(part => part.alternative_id === id)!.window_cycle_ticks);
        expect(new Set(window_cycles).size).toBe(2);
        const ticksOf = (run: ClockAlternativeRun | null) => run?.alternatives.map(it => [it.id, it.result.simulation_duration.ticks]);

        // a clock made on each of the two window cycles, each judged by the maker and then twice by the listing: its losses, then the whole
        const both = composedWithHits(config, input, signatures);
        expect(ticksOf(both.run)).toEqual([["coordinated_sources", window_cycles[0]]]);
        expect(both.hits).toEqual([4, 4]);

        // the clock of the other window cycle is listed in its place, and nothing is in not_made
        const other = composed(config, input, [...signatures, both.run!.signature]);
        expect(ticksOf(other.run)).toEqual([["coordinated_sources", window_cycles[1]]]);
        expect(other.not_made).toEqual([]);
    }, 60_000);
});

// The per-branch clock is made from the clocks before it and listed
describe("the per-branch clock made from given parts", () => {
    let made: Awaited<ReturnType<typeof inputOf>>;
    let recommended: CoordinatedSourcesPart;
    beforeAll(async () => {
        made = inputOf(await twoCopies());
        recommended = made.input.parts.find(part => part.alternative_id === made.input.recommended_id)!;
        expect(made.input.window_cycle_ids).toBeUndefined();
    });

    it("is listed where it is another clock than those made before it", () => {
        const { run, not_made } = composed(made.config, made.input, made.signatures);
        expect(run?.alternatives.map(it => it.id)).toEqual(["coordinated_sources"]);
        expect(not_made).toEqual([]);
    });

    it("is judged with the copies once: the listing's judgement of the clock made is the maker's", () => {
        const { run, hits } = composedWithHits(made.config, made.input, made.signatures);
        expect(run?.alternatives.map(it => it.id)).toEqual(["coordinated_sources"]);
        // the listing asks twice: for the losses, then for the whole judgement
        expect(hits).toEqual([2, 2]);
    });

    it("is in not_made where it is the same clock as one made before it", () => {
        const first = composed(made.config, made.input, made.signatures).run!;
        const { run, not_made } = composed(made.config, made.input, [...made.signatures, first.signature]);
        expect(run).toBeNull();
        expect(not_made.map(it => [it.id, it.label])).toEqual([["per-branch", "Coordinated Sources"]]);
        expect(not_made[0].reason).toMatch(/^Made, and the same clock as one made before it, which is listed\./);
    });

    it("is in not_made where it is refused, with the parts it takes no windows from and why", () => {
        // a window cycle that does not divide the recommended clock's, and windows of one tick a window cycle for every inserter
        const uneven: CoordinatedSourcesPart = { ...recommended, name: "uneven", alternative_id: undefined, verdict: undefined, window_cycle_ticks: 7 };
        const starved: CoordinatedSourcesPart = { name: "starved", window_cycle_ticks: recommended.window_cycle_ticks, counted: undefined,
            windows: Object.fromEntries(Object.keys(recommended.windows).map(id => [id, [{ start: 0, end: 0 }]])) };
        const { run, not_made } = composed(made.config, { ...made.input, parts: [recommended, uneven, starved] }, made.signatures);
        expect(run).toBeNull();
        expect(not_made.map(it => it.id)).toEqual(["per-branch"]);
        const ticks = recommended.window_cycle_ticks;
        expect(not_made[0].reason).toContain("no source has another choice than the recommended clock's. Not taken: "
            + `uneven (its window cycle of 7 ticks does not divide the shared one of ${ticks}); starved (its clock does not hold its first window cycle on ${ticks} ticks: `);
    });

    it("takes no source's windows from a part where the recommended clock with only those windows does not hold to the long run, and says so", () => {
        const starved: CoordinatedSourcesPart = { name: "starved", window_cycle_ticks: recommended.window_cycle_ticks, counted: undefined,
            windows: Object.fromEntries(Object.keys(recommended.windows).map(id => [id, [{ start: 0, end: 0 }]])) };
        const { run, not_made } = composed(made.config, { ...made.input, parts: [recommended, starved] }, made.signatures);
        expect(run).toBeNull();
        const reason = not_made[0].reason;
        // every source the starved part gives other windows is tried alone, and named with what its check found
        const sources = [...reason.matchAll(/with only its windows for ([a-z]+:\d+), the recommended clock does not hold /g)].map(it => it[1]);
        expect(sources.length).toBeGreaterThan(0);
        expect(new Set(sources).size).toBe(sources.length);
        expect(reason).not.toContain("taken for");
    });

    it("takes one source's windows from a part whose clock does not hold as a whole, where the recommended clock with only those windows holds", () => {
        const listed = composed(made.config, made.input, made.signatures).run!.alternatives[0];
        const { parts, sources } = listed.result.coordinated_sources!;
        // a source the listed clock takes from another clock than the recommended one, with windows for each of its inserters
        const source = sources.find(it => parts[it.source] !== made.input.recommended_id && Object.values(it.entities).every(entity => entity.kind === "strategy"))!;
        const ids = Object.keys(source.entities);
        // its windows from the listed clock, and windows of one tick a window cycle for every other inserter
        const one_source: CoordinatedSourcesPart = { name: "one source", strategy: WAY, window_cycle_ticks: recommended.window_cycle_ticks, counted: undefined,
            windows: Object.fromEntries(Object.keys(recommended.windows).map(id => [id, ids.includes(id) ? listed.result.clock_windows[id] : [{ start: 0, end: 0 }]])) };
        const { run } = composed(made.config, { ...made.input, parts: [recommended, one_source] }, made.signatures);
        expect(run?.alternatives.map(it => [it.id, it.verdict])).toEqual([["coordinated_sources", "stable"]]);
        const taken = run!.alternatives[0].result.coordinated_sources!.parts;
        expect(Object.entries(taken).filter(([, part]) => part === "one source").map(([it]) => it)).toEqual([source.source]);
    });
});
