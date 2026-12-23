import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { planningPeriodOf } from "../config/planning-period";
import { withoutOutsideSupply } from "../config/outside-supply";
import type { Config } from "../config";
import { generateClockAlternatives } from "./alternatives";
import { isWakeLessSwingsCandidate, splitLowerSwingDefinitions } from "./alternatives-definitions";
import { planClockAlternatives } from "./alternatives-plan";
import { type ClockAlternativesResult } from "./alternatives-types";
import * as generation from "./generate-clock";
import * as phaseShiftedBatch from "./candidates/phase-shifted-batch";
import { quiet } from "./generate-blueprint-test-helpers";
import * as study from "./candidates/time-study-windows";
import { CodedError, reasonOf, type MakerLogEvent } from "./maker-log";
import { otherSwingCountsOffered } from "./plan/allocation";
import { withStagedCapture, type StagedCapture, type StagedSlotRow } from "./staged-capture";
import { generateStaged, resumeStaged, valueKeyOf, type StagedResult } from "./staged";
import type { GenerateClockOptions } from "./plan/unclocked-run-types";
import { openNativeSession } from "../node";
import { automationRow } from "../test-data/automation-row";
import { isolatedPair } from "../../tests/configs/isolated-output-swing-pair";
import { blockedOutputClockCases, blockedOutputClockConfig } from "../../tests/game/builds/blocked-output-clock-fixtures";
import { variantJobs } from "../../tests/game/builds/variant-jobs";
import { generatedWithMakerLog, type JobLoopLedger } from "../../tests/game/builds/blast-log";

/** Runs `work` in a native session of its own, as the blast runs each job: nothing one generation left in the engine is met by another */
function inOwnSession<T>(work: () => T): T {
    const close = openNativeSession();
    try {
        return work();
    } finally {
        close();
    }
}

const POLICY = { version: "fio-1" } as const;

const deeper = (config: Config): Config => ({ ...config, overrides: { ...config.overrides, search_for_fewer_wake_ups: true } });

/** The total ticks of a generation's maker log (`ticks` event) */
function ticksOf(events: readonly MakerLogEvent[]): number {
    const ticks = events.find(event => event.event === "ticks");
    return ((ticks?.rows ?? []) as { ticks: number }[]).reduce((sum, row) => sum + row.ticks, 0);
}

/** Today's fresh deeper run, logged, and its ticks */
function deeperRun(config: Config, options: GenerateClockOptions = {}): { result: ClockAlternativesResult; ticks: number } {
    const events: MakerLogEvent[] = [];
    const result = inOwnSession(() => generateClockAlternatives(deeper(config), { search_stage: "full", logger: quiet, ...options, makerLog: event => { events.push(event); } }));
    return { result, ticks: ticksOf(events) };
}

function stagedRun(config: Config, options: GenerateClockOptions = {}): { staged: StagedResult; events: MakerLogEvent[] } {
    const events: MakerLogEvent[] = [];
    const staged = inOwnSession(() => generateStaged(config, { stages: "full", policy: POLICY, logger: quiet, ...options, makerLog: event => { events.push(event); } }));
    return { staged, events };
}

/** Every invariant of the staged result's own parts: the manifest, the pool and the ledger */
function expectStagedParts(staged: StagedResult) {
    // every listed clock is in the pool, by its generation result
    const results = new Set(staged.pool.map(entry => entry.result_key));
    for (const clock of staged.legacy.alternatives) expect(results.has(valueKeyOf(clock.result)), `${clock.id} in the pool`).toBe(true);
    // every alias names a clock of the pool by its signature, and an unassessed one is never selectable
    const signatures = new Set(staged.pool.filter(entry => entry.provenance.some(it => it.kind !== "alias")).map(entry => entry.signature));
    for (const entry of staged.pool) {
        for (const provenance of entry.provenance.filter(it => it.kind === "alias")) expect(signatures.has(provenance.aliases!)).toBe(true);
        if (!entry.assessed) expect(entry.selectable).toBe(false);
        for (const provenance of entry.provenance.filter(it => it.replaces !== undefined)) {
            expect(staged.pool.some(it => it.result_key === provenance.replaces), `${entry.id}'s replaced clock in the pool`).toBe(true);
        }
    }
    // every slot that made a clock has a manifest row in that pass, and every row that did not run names why
    for (const entry of staged.pool) {
        const first = entry.provenance[0];
        expect(staged.manifest.some(row => row.pass === first.pass && row.slot === first.slot)
            || ["per-branch", "region-layer", "takt-witness", "tighten-selected"].includes(first.slot), `a row for ${first.slot} in ${first.pass}`).toBe(true);
    }
    for (const row of staged.manifest) if (row.status !== "attempted") expect(row.reason, `${row.slot}'s reason`).toBeTruthy();
    // both views of the ticks sum to the maker log's total
    expect(staged.ledger.reconciled).toBe(true);
}

describe("generateStaged, deeper-as-today", () => {
    it.each(["IRON_GEAR_WHEEL_BULK", "ELECTRONIC_CIRCUIT_LONG_HANDED"] as const)("equals today's fresh deeper run on %s, by value and by ticks", async name => {
        const config = await loadConfigFromFile(config_paths[name]);
        const today = deeperRun(config);
        const { staged, events } = stagedRun(config);
        expect(staged.legacy).toStrictEqual({ ...today.result, find_note: staged.find_note });
        expect(staged.ledger.total - staged.stage_ticks.find).toBe(today.ticks);
        expect(staged.coverage).toBe("deeper-as-today");
        expect(staged.selection).toEqual({ selected_index: today.result.selected_index, order: today.result.order });
        expectStagedParts(staged);
        expect(events.at(-1)?.event).toBe("seconds");
        expect(events.filter(event => event.event === "staged_pool")).toHaveLength(1);
        expect(events.filter(event => event.event === "staged_manifest")).toHaveLength(1);
    });
});

/** A mock that reaches one kept condition of today's result, the options it needs and what shows that it was reached */
interface Condition {
    readonly config: () => Promise<Config> | Config;
    readonly options?: GenerateClockOptions;
    readonly reached: (result: ClockAlternativesResult) => void;
    /** What the staged result shows of it, where it shows something of its own */
    readonly staged?: (staged: StagedResult) => void;
}

const CONDITIONS: Record<string, Condition> = {
    "the start-dependence summaries (start_dependence_checked, start_dependence_note)": {
        config: async () => {
            const sample = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
            return { ...sample, overrides: { ...sample.overrides, check_start_dependence: true } };
        },
        reached: result => {
            expect(result.start_dependence_checked).toBe(true);
            expect(result.start_dependence_note).toBeTruthy();
        },
    },
    "the lane data (checked_lanes, lanes)": {
        config: () => automationRow({ machines: 9, pitch: 9, distinct: true }),
        reached: result => {
            expect(result.lanes?.length).toBeGreaterThan(0);
            expect(result.alternatives.some(clock => (clock.checked_lanes?.rows.length ?? 0) > 0)).toBe(true);
        },
    },
    "the explored results (explored)": {
        config: () => loadConfigFromFile(config_paths.IRON_PLATE_80_CAR_CHEST),
        options: { explore_strategies: true },
        reached: result => expect(result.explored).toBeDefined(),
    },
    "the output-wait reporting (output_swing_skipped, each clock's judged wait)": {
        config: isolatedPair,
        reached: result => {
            // the accepted pass reports the counts it skipped: on this build none, so the field is there and empty
            expect(result.output_swing_skipped).toEqual([]);
            expect(result.alternatives.some(clock => clock.judged_output_wait !== undefined)).toBe(true);
        },
        // more than one pass at an output wait ran (0, 6 and 12 ticks on this build), each in a tick bucket of its own
        staged: staged => {
            const waits = staged.ledger.by_pass.filter(row => row.pass?.startsWith("wait:")).map(row => row.pass);
            expect(waits.length).toBeGreaterThan(1);
        },
    },
};

describe("generateStaged, deeper-as-today, on every kept condition", () => {
    it.each(Object.keys(CONDITIONS))("equals today's fresh deeper run by value and by ticks: %s", async name => {
        const { config: make, options = {}, reached, staged: shows } = CONDITIONS[name];
        const config = await make();
        const today = deeperRun(config, options);
        reached(today.result);
        const { staged } = stagedRun(config, options);
        expect(staged.legacy).toStrictEqual({ ...today.result, find_note: staged.find_note });
        expect(staged.ledger.total - staged.stage_ticks.find).toBe(today.ticks);
        expectStagedParts(staged);
        shows?.(staged);
    }, 600_000);
});

describe("the pool", () => {
    const resultsListed = (staged: StagedResult) => new Set(staged.legacy.alternatives.map(clock => valueKeyOf(clock.result)));

    // the fixtures of the pool's tests are the fastest blast jobs that keep each kind of entry
    it("holds a verified window merge as a replacement: the exact clock and the merged clock both", async () => {
        const variant = blockedOutputClockCases().find(it => it.name === "blocked-output-turbo-stack-2")!;
        const { staged } = stagedRun(blockedOutputClockConfig(variant));
        expectStagedParts(staged);
        const merges = staged.pool.filter(entry => entry.provenance.some(it => it.kind === "window_merge"));
        expect(merges.length).toBeGreaterThan(0);
        for (const merge of merges) {
            const replaced = merge.provenance.find(it => it.kind === "window_merge")!.replaces!;
            expect(staged.pool.some(entry => entry.result_key === replaced && entry.key !== merge.key && entry.provenance.some(it => it.kind === "made"))).toBe(true);
        }
    }, 600_000);

    it("holds a child run's clock that the stable-only listing drops", async () => {
        const job = variantJobs().find(it => it.name === "INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS")!;
        const { staged } = stagedRun(await job.config());
        expectStagedParts(staged);
        // the listing of a child run keeps its stable clocks only (alternatives.ts, the per-hand and the shared runs)
        const listed = resultsListed(staged);
        const dropped = staged.pool.filter(entry => entry.assessed && /-(per-hand|shared)$/.test(entry.provenance[0].maker) && entry.verdict !== "stable");
        expect(dropped.length).toBeGreaterThan(0);
        for (const entry of dropped) expect(listed.has(entry.result_key)).toBe(false);
    }, 600_000);

    it("holds the tightened clock's original", async () => {
        const { staged } = stagedRun(await loadConfigFromFile(config_paths.ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END));
        expectStagedParts(staged);
        const tightened = staged.pool.filter(entry => entry.provenance.some(it => it.kind === "tightened"));
        expect(tightened.length).toBeGreaterThan(0);
        expect(staged.manifest).toContainEqual(expect.objectContaining({ slot: "tighten-selected", status: "attempted", made: true }));
        for (const entry of tightened) {
            const original = entry.provenance.find(it => it.kind === "tightened")!.replaces!;
            expect(staged.pool.some(it => it.result_key === original && it.provenance.some(made => made.kind !== "tightened"))).toBe(true);
        }
        // the selection is the tightened clock, as today's
        expect(tightened.some(entry => entry.result_key === valueKeyOf(staged.legacy.alternatives[staged.legacy.selected_index].result))).toBe(true);
    }, 600_000);

    it("holds an early alias as an unassessed record, which adds no tick and is never selectable", async () => {
        const config = await loadConfigFromFile(config_paths.GRENADE_240_FILLS_BELT_EXACTLY);
        const today = deeperRun(config);
        const { staged } = stagedRun(config);
        expectStagedParts(staged);
        const aliases = staged.pool.filter(entry => !entry.assessed);
        expect(aliases.length).toBeGreaterThan(0);
        const made = new Set(staged.pool.filter(entry => entry.assessed).map(entry => entry.signature));
        for (const entry of aliases) {
            expect(entry).toMatchObject({ selectable: false, ranking: null, proof: null, verdict: null });
            expect(entry.raw).toBeDefined();
            expect(entry.clock).toBeUndefined();
            // its provenance names the clock it is the same as, which a maker made
            expect(entry.provenance.every(it => it.kind === "alias" && made.has(it.aliases!))).toBe(true);
        }
        // nothing was verified for it: the run's ticks are today's
        expect(staged.ledger.total - staged.stage_ticks.find).toBe(today.ticks);
    }, 600_000);
});

describe("the manifest, where the smaller Time Study runs", () => {
    // Metallurgic Science 45 makes the smaller Time Study trial (2 swings, a repeat of 5), then Coordinated Sources after it
    it("gives the smaller Time Study a row of its own, and every step after it its own slot", async () => {
        const { staged } = stagedRun(await loadConfigFromFile(config_paths.METALLURGIC_SCIENCE_45));
        expectStagedParts(staged);
        expect(staged.manifest).toContainEqual(expect.objectContaining({ pass: "unrestricted", slot: "time_study_smaller", status: "attempted", made: true }));
        for (const row of staged.manifest) expect(typeof row.slot, `the slot of a ${row.status} row`).toBe("string");
        // every clock of the pool was made in a slot with a row in its pass, Coordinated Sources' included
        for (const entry of staged.pool) {
            const first = entry.provenance[0];
            expect(staged.manifest.some(row => row.pass === first.pass && row.slot === first.slot), `a row for ${first.slot} in ${first.pass}`).toBe(true);
        }
    }, 600_000);

    it("lists a refused smaller Time Study as attempted, with nothing made", async () => {
        const make = study.timeStudyWindowsClock;
        // the trial's run (a repeat of 5 output cycles) fails; every other Time Study is made as it is
        vi.spyOn(study, "timeStudyWindowsClock").mockImplementation((...args) => {
            if (args[2] === "always" && planningPeriodOf(args[0]) === 5) throw new Error("an injected refusal");
            return make(...args);
        });
        try {
            const { staged } = stagedRun(await loadConfigFromFile(config_paths.METALLURGIC_SCIENCE_45));
            expectStagedParts(staged);
            expect(staged.legacy.not_made.filter(row => row.id === "time_study_smaller")).toHaveLength(1);
            expect(staged.manifest.filter(row => row.slot === "time_study_smaller"))
                .toEqual([expect.objectContaining({ pass: "unrestricted", status: "attempted", made: false })]);
            expect(staged.pool.some(entry => entry.provenance.some(it => it.slot === "time_study_smaller"))).toBe(false);
        } finally {
            vi.restoreAllMocks();
        }
    }, 600_000);
});

describe("the manifest, where long lower output swing lists defer counts", () => {
    const stoneLowerCounts = (config: Config) => {
        const { lower } = otherSwingCountsOffered(101, 101, false, 1200);
        const eligible = lower
            .filter(count => !isWakeLessSwingsCandidate(config, count))
            .map(count => ({ id: `swings-${count}`, lower_swing_count: count }));
        const { first_run, deferred_lower } = splitLowerSwingDefinitions(config, eligible);
        return { initial_ids: first_run.map(def => def.id), deferred_ids: deferred_lower.map(def => def.id) };
    };

    it("notes each deferred lower count that never runs as attempted with nothing made, without shifting later slots", async () => {
        const config = withoutOutsideSupply(await loadConfigFromFile(config_paths.STONE_BRICK_HALF_DRILL_BELT));
        const { initial_ids, deferred_ids } = stoneLowerCounts(config);
        expect(initial_ids.length).toBe(8);
        expect(deferred_ids.length).toBe(53);

        const captures: StagedCapture[] = [];
        const manifest: StagedSlotRow[] = [];
        inOwnSession(() => withStagedCapture(
            { onCapture: capture => { captures.push(capture); }, onSlot: row => { manifest.push(row); } },
            1,
            () => generateClockAlternatives(config, { logger: quiet }),
        ));

        for (const id of initial_ids) {
            expect(manifest.filter(row => row.pass === "unrestricted" && row.slot === id)).toHaveLength(1);
        }
        for (const id of deferred_ids) {
            expect(manifest.filter(row => row.pass === "unrestricted" && row.slot === id))
                .toEqual([expect.objectContaining({ layer: 1, pass: "unrestricted", slot: id, status: "attempted", reason: null, made: false })]);
        }
        for (const step of ["per-branch", "region-layer", "takt-witness", "tighten-selected"]) {
            expect(manifest.filter(row => row.pass === "unrestricted" && row.slot === step)).toHaveLength(1);
        }
        for (const capture of captures) {
            expect(manifest.some(row => row.pass === capture.pass && row.slot === capture.slot), `a row for ${capture.slot} in ${capture.pass}`).toBe(true);
        }
    }, 600_000);

    it("gives each deferred lower count that runs a normal manifest row in its own slot, without shifting later slots", async () => {
        const config = withoutOutsideSupply(await loadConfigFromFile(config_paths.STONE_BRICK_HALF_DRILL_BELT));
        const { initial_ids, deferred_ids } = stoneLowerCounts(config);
        const stone_plan = inOwnSession(() => planClockAlternatives(config, { logger: quiet }));
        const primary_result = stone_plan.primary!.alternatives[0].result;
        const unstable_primary = {
            ...primary_result,
            stability_check: {
                ...primary_result.stability_check,
                as_built: primary_result.stability_check.as_built === undefined
                    ? undefined
                    : { ...primary_result.stability_check.as_built, holds: false },
            },
        };
        const refusal = () => new CodedError("stub refused", reasonOf("no_search_pick", { search: "stub" }));
        const originalForConfig = generation.generateClockForConfig;
        const ran_lower: number[] = [];

        vi.spyOn(phaseShiftedBatch, "phaseShiftedBatchClock").mockImplementation(() => { throw refusal(); });
        vi.spyOn(generation, "generateClockWithSwingBackoff").mockImplementation((_given, _opts, make) => {
            if (make !== undefined) throw refusal();
            return unstable_primary;
        });
        vi.spyOn(generation, "generateClockForConfig").mockImplementation((given, opts) => {
            if (opts?.takt_window_room?.call === "lower_swings") {
                if (opts.takt_window_room.swings !== undefined) ran_lower.push(opts.takt_window_room.swings);
                if (opts.takt_window_room.swings === 100) return originalForConfig(given, opts);
                throw refusal();
            }
            return originalForConfig(given, opts);
        });

        try {
            const captures: StagedCapture[] = [];
            const manifest: StagedSlotRow[] = [];
            inOwnSession(() => withStagedCapture(
                { onCapture: capture => { captures.push(capture); }, onSlot: row => { manifest.push(row); } },
                1,
                () => generateClockAlternatives(config, { logger: quiet }),
            ));

            expect(ran_lower.filter(count => !isWakeLessSwingsCandidate(config, count)).map(count => `swings-${count}`)).toEqual([...initial_ids, ...deferred_ids]);
            for (const id of [...initial_ids, ...deferred_ids]) {
                expect(manifest.filter(row => row.pass === "unrestricted" && row.slot === id))
                    .toEqual([expect.objectContaining({ layer: 1, pass: "unrestricted", slot: id, status: "attempted", reason: null, made: id === "swings-100" })]);
            }
            for (const step of ["per-branch", "region-layer", "takt-witness", "tighten-selected"]) {
                expect(manifest.filter(row => row.pass === "unrestricted" && row.slot === step)).toHaveLength(1);
            }
            for (const capture of captures) {
                expect(manifest.some(row => row.pass === capture.pass && row.slot === capture.slot), `a row for ${capture.slot} in ${capture.pass}`).toBe(true);
            }
        } finally {
            vi.restoreAllMocks();
        }
    }, 600_000);
});

describe("generateStaged for a caller with no maker log", () => {
    // the staged generation keeps a maker log of its own for its ledger: the result is today's all the same
    it("equals today's fresh deeper run made with no maker log", async () => {
        const config = await loadConfigFromFile(config_paths.ELECTRONIC_CIRCUIT_LONG_HANDED);
        const today = inOwnSession(() => generateClockAlternatives(deeper(config), { search_stage: "full", logger: quiet }));
        const staged = inOwnSession(() => generateStaged(config, { stages: "full", policy: POLICY, logger: quiet }));
        expect(staged.legacy).toStrictEqual({ ...today, find_note: staged.find_note });
    }, 600_000);
});

describe("generateStaged inside the blast's job ledger", () => {
    // the blast counts each job in a tick ledger of its own, quiet or logged (blast-log.ts `generatedWithMakerLog`); a ledger opened
    // inside another counts to the outer one
    it("keeps the ledger it keeps alone, quiet and logged, and the job's ledger counts every tick of it", async () => {
        const config = await loadConfigFromFile(config_paths.ELECTRONIC_CIRCUIT_LONG_HANDED);
        const alone = stagedRun(config).staged;
        const job = { key: "staged-job", group: "test", name: "staged-job" };
        const asJob = (env: Record<string, string>, out: string) => {
            let work: JobLoopLedger | undefined;
            const staged = inOwnSession(() => generatedWithMakerLog(env, out, job,
                sink => generateStaged(config, { stages: "full", policy: POLICY, logger: quiet, ...(sink !== undefined && { makerLog: sink }) }),
                it => { work = it; }));
            return { staged, work: work! };
        };
        const out = fs.mkdtempSync(path.join(os.tmpdir(), "staged-job-"));
        try {
            for (const env of [{}, { BLAST_LOG: "1" }] as Record<string, string>[]) {
                const { staged, work } = asJob(env, out);
                expect(staged.legacy).toStrictEqual(alone.legacy);
                expect(staged.ledger).toStrictEqual(alone.ledger);
                expect(work.stepped).toBe(alone.ledger.total);
            }
            // the job's log has the job's ticks and the staged run's ticks by layer and pass, once each
            const events = fs.readFileSync(path.join(out, "maker-log", `${job.key}.jsonl`), "utf8").trim().split("\n").map(line => JSON.parse(line));
            expect(events.filter(event => event.event === "ticks")).toHaveLength(1);
            const stage_ticks = events.filter(event => event.event === "stage_ticks");
            expect(stage_ticks).toHaveLength(1);
            expect(stage_ticks[0].rows.reduce((sum: number, row: { ticks: number }) => sum + row.ticks, 0)).toBe(alone.ledger.total);
        } finally {
            fs.rmSync(out, { recursive: true, force: true });
        }
    }, 600_000);
});

describe("the per-job options", () => {
    // the copper cable proof job of the blast (tests/game/builds/variant-jobs.ts, COPPER_CABLE_FAST_PROOF_PHASES)
    const options: GenerateClockOptions = { prove_start_phases: true };

    it("gives the same result and the same ticks through generateStaged as through generateClockAlternatives, and through resumeStaged", async () => {
        const config = await loadConfigFromFile(config_paths.COPPER_CABLE_FAST);
        const today = deeperRun(config, options);
        const { staged } = stagedRun(config, options);
        expect(staged.legacy).toStrictEqual({ ...today.result, find_note: staged.find_note });
        expect(staged.ledger.total - staged.stage_ticks.find).toBe(today.ticks);
        // the option reaches the generation: its proof of every start phase adds ticks
        expect(deeperRun(config).ticks).not.toBe(today.ticks);
        const events: MakerLogEvent[] = [];
        const resumed = inOwnSession(() => resumeStaged(config, "improve", { logger: quiet, ...options, makerLog: event => { events.push(event); } }));
        const fresh = inOwnSession(() => generateStaged(config, { ...options, logger: quiet, stages: "find+improve", policy: POLICY }));
        expect(resumed).toStrictEqual(fresh);
        expect(ticksOf(events)).toBe(resumed.ledger.total);
        expect(resumed.stage_results.map(it => it.stage)).toEqual(["find", "improve"]);
        expectStagedParts(resumed);
    }, 600_000);

    it("runs deeper-as-today where the coverage is left out, and refuses what it cannot run", async () => {
        const config = await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK);
        const named = inOwnSession(() => generateStaged(config, { stages: "full", coverage: "deeper-as-today", policy: POLICY, logger: quiet }));
        const left_out = inOwnSession(() => generateStaged(config, { stages: "full", policy: POLICY, logger: quiet }));
        expect(left_out.coverage).toBe("deeper-as-today");
        expect(left_out.legacy).toStrictEqual(named.legacy);
        expect(() => generateStaged(config, { stages: "unknown" as never, policy: POLICY })).toThrow(/stages/);
        expect(() => generateStaged(config, { stages: "full", policy: { version: "fio-2" as never } })).toThrow(/policy/);
        expect(() => generateStaged(config, { stages: "full", coverage: "all" as never, policy: POLICY })).toThrow(/coverage/);
        expect(() => resumeStaged(config, "improve", { stages: "full" } as GenerateClockOptions)).toThrow(/takes no stages/);
    }, 600_000);
});
