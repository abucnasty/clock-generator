import { observeVerification, type VerificationEvent } from "../search/verification/record";
import { createRequire } from "module";
import path from "path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateClockAlternatives } from "./alternatives";
import { planClockAlternatives } from "./alternatives-plan";
import { type ClockAlternativeContext, type ClockAlternativesResult } from "./alternatives-types";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import type { Config } from "../../config/schema";
import type { MakerLogEvent } from "../run-log/maker-log";
import { quiet, withSearches } from "../generate-blueprint-test-helpers";
import { decidersOf } from "../candidates/region-copies";
import type { BuildRegions } from "../graph/build-regions";
import type { RegionOrbit } from "../graph/regions";
import type { LaneCheckEvent } from "../shared-lanes/lane-check-observer";
import type { JudgedConfigHash } from "../shared-lanes/judged-config-hash";
import type { ClockOnCopies } from "../shared-lanes/copies-verdict";
import type { TightenSelectedInput } from "../generate/tighten-selected-task";
import { twoFoundries } from "../../../tests/configs/foundry-takers";
import { once } from "../../../tests/crafting/once";
import { tracePlanner } from "../../../tests/crafting/planner-trace";
import { captureTightenSelectedInput, expectWorkerParityOn, selectedBeforeTightening } from "../../../tests/crafting/tighten-worker-parity";
import { leaveOutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

/** The first orbit of a detection that is not refused */
const firstOrbitOf = (regions: BuildRegions | undefined): RegionOrbit | undefined =>
    regions?.orbits?.flatMap(it => it.kind === "orbit" ? [it.orbit] : [])[0];

// the generation tests run the engine from dist/ (vitest.config.ts): the finder is watched on the module the engine calls
const regions = createRequire(__filename)(path.join(__dirname, "..", "..", "..", "dist", "crafting", "graph", "regions.js"));
// and the checks of the lanes the copies share, on the modules that make them
const crafting = (...file: string[]) => createRequire(__filename)(path.join(__dirname, "..", "..", "..", "dist", "crafting", ...file));
const copies = crafting("shared-lanes", "copies-verdict.js");
const hashing = crafting("shared-lanes", "judged-config-hash.js");
const { windowKey } = crafting("installation", "index.js");
const { RunMemo } = crafting("plan", "run-memo.js");

/** One check of the copies a site made: its clock, and the hash `judgedConfigHashOf` gives of the inputs it passed */
interface SiteCall { label: string; clock_id: string; windows: unknown; hash: JudgedConfigHash; published: JudgedConfigHash }

/**
 * Two groups of a foundry and two assemblers about one plant (tests/configs/foundry-takers.ts). One group's clock, made for that
 * group alone, is used on both and recommended.
 */
describe("the repeated groups of machines of a build", () => {
    let build: Config;
    let finder: ReturnType<typeof vi.spyOn>;
    let found_at_tasks: number | undefined;
    let context: ClockAlternativeContext | undefined;
    let generated: ClockAlternativesResult;
    let tighten_input: TightenSelectedInput | undefined;
    let found_in_generation: number;
    let planned: ReturnType<typeof tracePlanner>["observed"];
    const events: MakerLogEvent[] = [];
    const lane_checks: LaneCheckEvent[] = [];
    const sites: SiteCall[] = [];
    const memo_hits: string[] = [];
    // the calls of the finder with the whole build (a cut group has fewer machines)
    const wholeCalls = () => finder.mock.calls.filter(([config]: [Config]) => config.machines.length === build.machines.length).length;
    beforeEach(once(async () => {
        build = await twoFoundries();
        finder = vi.spyOn(regions, "regionOrbitsOfConfig");
        planClockAlternatives(build, { logger: quiet }, given => { found_at_tasks = wholeCalls(); context = given; });
        finder.mockClear();
        // every check of the copies, with the hash of the inputs it was given, and the checks the run memo answers
        const verdict = copies.verdictWithCopies;
        const checks = vi.spyOn(copies, "verdictWithCopies").mockImplementation((...args: unknown[]) => {
            const clock = args[0] as ClockOnCopies;
            const hash = hashing.judgedConfigHashOf({ config: clock.config, windows: clock.windows, window_cycle: clock.window_cycle_ticks, feeders: copies.buildFeeders() });
            const made = verdict(...args);
            sites.push({ label: args[3] as string, clock_id: windowKey(clock.windows, clock.window_cycle_ticks), windows: clock.windows, hash, published: made.judgedConfig() });
            return made;
        });
        const memo_check = RunMemo.prototype.sharedLaneCheck;
        const memo = vi.spyOn(RunMemo.prototype, "sharedLaneCheck").mockImplementation(function (this: { shared_lane_checks: Map<string, unknown> }, ...args: unknown[]) {
            if (this.shared_lane_checks.has(args[0] as string)) memo_hits.push(hashing.judgedConfigHashOfKey({ key: args[0] }).judged_config_sha256);
            return memo_check.apply(this, args);
        });
        try {
            const observations: VerificationEvent[] = [];
            const { result: captured, observed } = tracePlanner(() => observeVerification(event => observations.push(event), () => captureTightenSelectedInput(() =>
                generateClockAlternatives(withSearches(build), { search_stage: "full", logger: quiet, makerLog: event => { events.push(event); },
                    onLaneCheck: event => { lane_checks.push(event); } }))));
            ({ result: generated, input: tighten_input } = captured);
            planned = observed;
            expect(observations.some(e => e.kind === "starts" && e.plan.pass.kind === "continue" && e.diagnostics.coverage === "sampled")).toBe(true);
        } finally {
            checks.mockRestore();
            memo.mockRestore();
        }
        found_in_generation = wholeCalls();
        finder.mockRestore();
    }));

    it("are found once, before the primary clock is planned, and reach every planner", () => {
        expect(found_at_tasks).toBe(1);
        expect(firstOrbitOf(context?.regions)?.anchor[0]).toBe("machine:4");
        expect(context?.regions?.copies_conversion).toBe("not-repeated");
        expect(found_in_generation).toBe(1);
    });

    it("give one group's clock on every group, recommended", () => {
        const selected = generated.alternatives[generated.selected_index];
        expect([selected.maker, selected.verdict]).toEqual(["region-layer", "stable"]);
        const clock = selected.result;
        expect([selected.id, selected.assessment.items_per_second.toFixed(2), clock.simulation_duration.ticks])
            .toEqual(["coordinated_sources_region", "64.00", 360]);
        // the build's own clock costs more
        const own = generated.alternatives.find(it => it.id === "coordinated_sources")!;
        expect([own.verdict, own.assessment.wake_ups_per_minute, selected.assessment.wake_ups_per_minute]).toEqual(["stable", 1290, 600]);
        expect(clock.stability_check.as_built?.wake_ups?.wake_ups_per_minute).toBe(600);
        expect(selected.deciders).toBe(clock.schedule.inserter_combinators.length);
        expect(decidersOf(clock.clock_windows, clock.simulation_duration.ticks)).toBe(selected.deciders);
        expect(selected.deciders).toBe(8);
        for (const [first, second] of [[1, 11], [2, 12], [3, 20], [4, 18], [5, 14], [6, 16]]) {
            expect(clock.clock_windows[`inserter:${first}`], `inserter ${first} and ${second}`).toEqual(clock.clock_windows[`inserter:${second}`]);
        }
        expect(clock.region_layer).toEqual({ region: "machine:4/region:1", strategy: "coordinated_sources",
            lifted: [11, 12, 20, 18, 14, 16, 15].map(id => `inserter:${id}`) });
        expect(clock.region_copies).toBeUndefined();
        expect([clock.metered_output_windows, clock.metered_input_windows, clock.staggered_input_windows]).toEqual([undefined, undefined, undefined]);
        expect(selected.assessment.disturbance_trial?.recovered_after_window_cycles).toBe(2);
        expect(selected.assessment.disturbance_trial?.on_copies?.recovered_after_window_cycles).toBe(2);
        // each arm of the second group has the windows of its partner in the first, at no shift; the plastic arms too
        const orbit = firstOrbitOf(context?.regions)!;
        const windows = selected.result.clock_windows;
        const pairs = [...Object.entries(orbit.maps[1]).filter(([from]) => from.startsWith("inserter:")), ["inserter:8", "inserter:15"]];
        expect(pairs.length).toBe(7);
        for (const [from, to] of pairs) expect(windows[to], `${from} and ${to}`).toEqual(windows[from]);
    });

    it("keep their own windows in the build's own clock, where one group's windows on both are not better", () => {
        // the other refusals are tested on the step itself (candidates/region-copies.test.ts)
        const own = generated.alternatives.find(it => it.id === "coordinated_sources")!.result;
        for (const id of [1, 11, 2, 12, 3, 20, 4, 18, 5, 14, 6, 16]) {
            expect(own.region_copies?.[`inserter:${id}`], `inserter ${id}`).toEqual({ kind: "retained", reason: "not_better" });
        }
        for (const id of [7, 8, 15]) expect(own.region_copies?.[`inserter:${id}`], `inserter ${id}`).toEqual({ kind: "retained", reason: "no_orbit" });
    });

    it("take one set of windows in the build's own clock where the copy step finds it better: each arm has its partner's", async () => {
        const config = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_320_METERED_TAKERS);
        // before the tightening, which narrows the windows of each arm by itself. The record job of the build checks the clock it ends on.
        const untightened = selectedBeforeTightening(() => generateClockAlternatives(config, { logger: quiet }));
        expect(untightened.id).toBe("coordinated_sources");
        const own = untightened.result;
        for (const pair of [[1, 11], [2, 12], [3, 20], [4, 18], [5, 14], [6, 16], [9, 17], [10, 21], [13, 19]]) {
            for (const id of pair) expect(own.region_copies?.[`inserter:${id}`]?.kind, `inserter ${id}`).toBe("copied");
            expect(own.clock_windows[`inserter:${pair[0]}`], `inserters ${pair}`).toEqual(own.clock_windows[`inserter:${pair[1]}`]);
        }
        for (const id of [7, 8, 15]) expect(own.region_copies?.[`inserter:${id}`], `inserter ${id}`).toEqual({ kind: "retained", reason: "no_orbit" });
    }, 120_000);

    it("give the notice of joined groups on no clock: the groups are found", () => {
        expect(generated.alternatives.flatMap(it => it.insights).filter(it => it.id.startsWith("repeated-groups-joined"))).toEqual([]);
    });

    it("log each stagger proposal of the group's generation, and count its seconds to the region step", () => {
        const proposals = events.filter(it => it.event === "region_stagger");
        expect(proposals.length).toBeGreaterThan(0);
        for (const proposal of proposals) {
            expect(proposal).toMatchObject({ region: "machine:4/region:1", outcome: expect.stringMatching(/^(taken|retained|not_reached)$/) });
            if (proposal.outcome === "retained") expect(proposal.reason).toEqual(expect.any(String));
        }
        expect(proposals.filter(it => it.outcome === "taken").length).toBeGreaterThan(0);
        const seconds = events.find(it => it.event === "seconds") as unknown as { makers: Record<string, number> };
        expect(seconds.makers["region-layer"]).toBeGreaterThan(0);
    });
    it("are watched in each scope of the lane checks: the main makers, the cut groups, the lifted clock, its tightening and the makers' own checks", () => {
        expect(new Set(lane_checks.map(event => event.scope))).toEqual(new Set(["main", "region_cut", "region_lift", "tighten", "internal"]));
        // every check of the copies publishes the hash its inputs give, from the run memo's key or from the key helper alike
        expect(sites.length).toBeGreaterThan(0);
        for (const site of sites) expect(site.published).toEqual(site.hash);
    });

    it("give each row of the recommended clock the hash of the inputs its check was given", () => {
        const selected = generated.alternatives[generated.selected_index];
        expect(selected.id).toBe("coordinated_sources_region");
        const rows = selected.checked_lanes!.rows;
        expect(rows.length).toBeGreaterThanOrEqual(6);
        const hash = rows[0].judged_config_sha256!;
        expect(hash).toMatch(/^[0-9a-f]{64}$/);
        for (const row of rows) expect([row.judged_config_sha256, row.judged_config_unavailable]).toEqual([hash, undefined]);
        expect(sites.filter(site => JSON.stringify(site.windows) === JSON.stringify(selected.result.clock_windows)).map(site => site.hash.judged_config_sha256)).toContain(hash);
    });

    it("give an event at each check the groups' lift makes (region_lift), with the hash of the inputs it passed", () => {
        const lifted = lane_checks.filter(event => event.scope === "region_lift" && event.maker === "Repeated groups");
        expect(lifted.length).toBeGreaterThan(0);
        for (const event of lifted) {
            expect(sites.filter(site => site.label === "Repeated groups" && site.clock_id === event.clock_id).map(site => site.hash.judged_config_sha256))
                .toContain(event.judged_config_sha256);
        }
    });

    it("hash a check of a cut group apart from the whole build's, and a lifted clock apart from a plain one", () => {
        const hashes = (scope: LaneCheckEvent["scope"], maker: string) =>
            new Set(lane_checks.filter(event => event.scope === scope && event.maker === maker).map(event => event.judged_config_sha256));
        const cut = hashes("region_cut", "per-branch");
        const whole = hashes("main", "per-branch");
        expect([cut.size > 0, whole.size > 0]).toEqual([true, true]);
        expect([...cut].some(hash => whole.has(hash))).toBe(false);
        const lift = hashes("region_lift", "region-layer");
        expect(lift.size).toBeGreaterThan(0);
        expect([...lift].some(hash => whole.has(hash))).toBe(false);
    });

    it("give an event for a check the run memo answers, with the hash of the check it answered", () => {
        expect(memo_hits.length).toBeGreaterThan(0);
        for (const hash of new Set(memo_hits)) {
            const checks = sites.filter(site => site.hash.judged_config_sha256 === hash).length;
            expect(lane_checks.filter(event => event.judged_config_sha256 === hash).length).toBeGreaterThanOrEqual(checks);
        }
    });

    it("dispatches the region cut as a nested plan and replaces the selected occurrence in its source slot", () => {
        expect(generated).not.toHaveProperty("model");
        const states = planned.states();
        planned.accepted();
        const nested = states.filter(s => s.request.nested);
        expect(nested.length).toBeGreaterThan(0);
        for (const s of nested) {
            expect(s.found).toBeUndefined();
            expect(s.receipts.every(r => r.kind === "reply" && r.ticket.slot >= 0 &&
                !["region-layer", "takt-witness"].includes(r.ticket.id))).toBe(true);
        }
        const last = states.find(s => !s.request.nested && s.status === "complete")!;
        expect(last.receipts.some(r => r.kind === "reply" && r.ticket.slot === -2)).toBe(true);
        expect(last.result?.occurrences[generated.selected_index].task).toBe("region-layer");
        expect(last.result?.alternatives.map(row => row.id)).toEqual(generated.alternatives.map(row => row.id));
        expect(generated.alternatives[generated.selected_index]).not.toHaveProperty("lineage");
    });

    it("matches stateless worker inputs to the CLI on Region Layer", () => {
        expectWorkerParityOn("Region Layer", withSearches(build), generated, tighten_input);
    });
});
