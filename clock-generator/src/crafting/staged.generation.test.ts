import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import type { Config } from "../config";
import { generateClockAlternatives } from "./alternatives";
import { type ClockAlternativesResult } from "./alternatives-types";
import { quiet } from "./generate-blueprint-test-helpers";
import { type MakerLogEvent } from "./maker-log";
import { generateStaged, resumeStaged, type StagedResult } from "./staged";
import type { GenerateClockOptions } from "./plan/unclocked-run-types";
import { isolatedPair } from "../../tests/configs/isolated-output-swing-pair";
import { generatedWithMakerLog, type JobLoopLedger } from "../../tests/game/builds/blast-log";
import { inOwnSession, POLICY, deeper, ticksOf, deeperRun, stagedRun, expectStagedParts } from "../../tests/crafting/staged-runs";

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
            const sample = await loadConfigFromFile(config_paths.COPPER_CABLE_FAST);
            return { ...sample, overrides: { ...sample.overrides, check_start_dependence: true } };
        },
        reached: result => {
            expect(result.start_dependence_checked).toBe(true);
            expect(result.start_dependence_note).toBeTruthy();
        },
    },
    "the lane data (checked_lanes, lanes)": {
        // two copies of 4 a second on one belt: both lanes of each belt are shared
        config: async () => {
            const sample = structuredClone(await loadConfigFromFile(config_paths.COPPER_CABLE_FAST));
            for (const belt of sample.belts) {
                belt.flow_direction = 4;
                for (const lane of belt.lanes) lane.lane_end = { kind: "dead_end" };
            }
            sample.setpoint = { ...sample.setpoint, items_per_second: 8, copies: 2, copy_offset: { x: 4, y: 0 } };
            return sample;
        },
        reached: result => {
            expect(result.lanes?.length).toBeGreaterThan(0);
            expect(result.alternatives.some(clock => (clock.checked_lanes?.rows.length ?? 0) > 0)).toBe(true);
        },
    },
    "the explored results (explored)": {
        config: () => loadConfigFromFile(config_paths.COPPER_CABLE_FAST),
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
