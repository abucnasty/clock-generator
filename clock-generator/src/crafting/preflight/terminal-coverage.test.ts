/**
 * CEB-2: Terminal coverage at the requested share, shadow mode.
 * Tests written red-first against the stub before implementation.
 */
import { createHash } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { automationRow } from "../../../tests/configs/automation-row";
import { variantJobs } from "../../../tests/game/builds/variant-jobs";
import { ConfigPaths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { ConfigSchema, type Config } from "../../config/schema";
import { fraction } from "../../data-types/fraction";
import { generateClockAlternatives, runAlternativeOf, type ClockAlternative } from "../alternatives";
import { checkedLanesOf, type CheckedLaneRow } from "../checked-lanes";
import { quiet } from "../generate-blueprint-test-helpers";
import { judgedConfigHashOf } from "../judged-config-hash";
import { withInternalTerminalSwingCount } from "../output-swing-pass";
import { installRunBackend } from "../plan/run-backend";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { OutputCyclePlan } from "../sequence/cycle/output-cycle";
import { EntityTransferCountMap } from "../sequence/cycle/swing-counts";
import { copyMembershipAssumed, laneFeedersOfConfig } from "../shared-lane-model";
import { copiesDisturbanceTrial, type CopiesTrialVerdict } from "../shared-lane-trial";
import { judgeSharedLanes, sharedLaneRunsOf } from "../shared-lane-verdict";
import { TargetProductionRate } from "../target-production-rate";
import { beginTickLoop, withTickLedger, type TickLedgerCount } from "../tick-ledger";
import { clockFromWindows, withExportedWiring } from "../trial";
import { solidInputConservationOf } from "./solid-input-conservation";
import {
    checkTerminalCoverage,
    frozenPlanFromOutputCyclePlan,
    terminalCoverageOf,
    type FrozenCandidatePlan,
    type TerminalCoverageCandidateEvidence,
    type TerminalCoverageRow,
} from "./terminal-coverage";
import { CURRENT_CHECKER_CAPABILITIES, PREFLIGHT_EXPANSION_LIMIT, preflightOf } from "./verification-preflight";

function canonical(value: unknown): unknown {
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(canonical);
    if (value instanceof Map) return { "<Map>": [...value.entries()].map(([k, v]) => [canonical(k), canonical(v)]) };
    if (value instanceof Set) return { "<Set>": [...value.values()].map(canonical) };
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical((value as Record<string, unknown>)[k])]));
}

const canonicalSha = (value: unknown): string =>
    createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");

function deepFreeze<T>(value: T): T {
    if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
        for (const entry of Object.values(value)) deepFreeze(entry);
        Object.freeze(value);
    }
    return value;
}

/** Run `work` with every native core run refused and counted, and tick ledger open (0 ticks, 0 native calls). */
function zeroTickBlocked<T>(work: () => T): { result: T; native_calls: number; ledger_rows: TickLedgerCount["rows"] } {
    let native_calls = 0;
    const refuse = (): never => {
        native_calls++;
        throw new Error("CEB-2 zero-tick guard: native core run refused");
    };
    installRunBackend({ core: { run: refuse, batch: refuse } });
    let ledger: TickLedgerCount | undefined;
    try {
        const result = withTickLedger(count => { ledger = count; }, work, { read_shadows: false });
        return { result, native_calls, ledger_rows: ledger?.rows ?? [] };
    } finally {
        installRunBackend(undefined);
    }
}

/** Positive calibration outside the diagnostic: 17 ticks must be visible to the same ledger. */
function calibrateTickLedger(): number {
    let count: TickLedgerCount | undefined;
    withTickLedger(sink => { count = sink; }, () => beginTickLoop("simulate_step", () => 17)?.close(), { read_shadows: false });
    return count?.rows.reduce((sum, row) => sum + row.ticks, 0) ?? 0;
}

function nextUpFloat64(x: number): number {
    const buf = new ArrayBuffer(8);
    const f64 = new Float64Array(buf);
    const u64 = new BigUint64Array(buf);
    f64[0] = x;
    u64[0] = u64[0] + 1n;
    return f64[0];
}

const withoutPositions = (config: Config): Config => ({
    ...config,
    inserters: config.inserters.map(({ position: _p, ...inserter }) => inserter),
});

const reverseWithExplicitIds = (config: Config): Config => ({
    ...config,
    inserters: config.inserters.map((arm, index) => ({ ...arm, id: arm.id ?? index + 1 })).reverse(),
});

const sample = async (name: keyof typeof ConfigPaths): Promise<Config> =>
    structuredClone(await loadConfigFromFile(ConfigPaths[name])) as Config;

/** Automation 1.5-copy positioned fixture matching partial-copy-recovery.test.ts */
const AUTO_MACHINES = 3;
const AUTO_WINDOWS: Record<string, { start: number; end: number }[]> = Object.fromEntries(
    Array.from({ length: AUTO_MACHINES }, (_, index) => [
        [`inserter:${2 * index + 1}`, [{ start: 1, end: 24 }]],
        [`inserter:${2 * index + 2}`, [{ start: 0, end: 3 }, { start: 36, end: 39 }]],
    ]).flat(),
);

function automationRecoveryConfig(): Config {
    const config = automationRow({ machines: AUTO_MACHINES, pitch: 9, copies: 1.5, copy_offset: { x: 27, y: 0 }, items_per_second: 120 });
    return ConfigSchema.parse({
        ...config,
        overrides: { terminal_swing_count: 1 },
        inserters: config.inserters.map((inserter, index) => ({ id: index + 1, ...inserter })),
    }) as Config;
}

/** Automation 1.5-copy failing fixture matching partial-copy-short.test.ts */
const AUTO_SHORT_WINDOWS: Record<string, { start: number; end: number }[]> = Object.fromEntries(
    Array.from({ length: 3 }, (_, index) => [
        [`inserter:${2 * index + 1}`, [{ start: 1, end: 50 }]],
        [`inserter:${2 * index + 2}`, [{ start: 0, end: 3 }, { start: 36, end: 39 }]],
    ]).flat(),
);

function automationShortConfig(): Config {
    const config = automationRow({
        machines: 3, pitch: 9, copies: 1.5, copy_offset: { x: 29, y: 0 }, items_per_second: 120,
        input: { belt: "turbo-transport-belt", lane_end: "infinite" },
    });
    return ConfigSchema.parse({
        ...config,
        overrides: { terminal_swing_count: 1 },
        inserters: config.inserters.map((inserter, index) => ({ id: index + 1, ...inserter })),
    }) as Config;
}

function planForConfig(config: Config, expected_output_items: number, supplied_target?: boolean): FrozenCandidatePlan {
    const stripped = withoutOutsideSupply(config);
    const registry = createEntityRegistryFromConfig(stripped);
    const target = TargetProductionRate.fromConfig(stripped.setpoint);
    const swing = stripped.overrides?.terminal_swing_count ?? 1;
    const cycle = OutputCyclePlan.create(target, registry, stripped, fraction(swing), stripped.overrides);
    const lcm = EntityTransferCountMap.lcm(cycle.entity_transfer_map, undefined, target.exact_setpoint);
    return frozenPlanFromOutputCyclePlan(cycle, lcm, expected_output_items, supplied_target);
}

/** Build real checked_lanes rows and candidate evidence from a real simulation fixture (runs outside diagnostic). */
function buildRealEvidenceFromCopiesTrial(
    config: Config,
    windows: Record<string, { start: number; end: number }[]>,
    window_cycle: number,
    expected_output_items: number,
    clock_id: string,
    maker: string,
    supplied_target?: boolean,
): TerminalCoverageCandidateEvidence {
    const feeders = laneFeedersOfConfig(config);
    const stripped = withoutOutsideSupply(config);
    const judgement = judgeSharedLanes(stripped, windows, window_cycle, quiet, { feeders });
    const on_copies = copiesDisturbanceTrial(stripped, windows, window_cycle, expected_output_items, quiet, feeders);
    const hash = judgedConfigHashOf({ config: stripped, windows, window_cycle, feeders });
    const checked = checkedLanesOf({
        config: stripped,
        holds: true,
        judged: judgement,
        window_cycle_ticks: window_cycle,
        copies_trial: on_copies,
        judged_config: hash,
    });
    return {
        config,
        clock_windows: windows,
        window_cycle,
        plan: planForConfig(config, expected_output_items, supplied_target),
        scope: "main",
        clock_id,
        maker,
        ...hash,
        checked_lanes: checked!.rows,
        on_copies,
    };
}

function buildEvidenceFromAlternative(config: Config, alt: ClockAlternative, scope: "main" | "region_cut" | "region_lift" | "tighten" | "internal" = "main"): TerminalCoverageCandidateEvidence {
    const feeders = laneFeedersOfConfig(config);
    const stripped = withoutOutsideSupply(config);
    const judged_config = withExportedWiring(
        withInternalTerminalSwingCount(stripped, alt.result.used_terminal_swing_count),
        alt.result,
    );
    const window_cycle = alt.result.simulation_duration.exact_ticks ?? alt.result.simulation_duration.ticks;
    const expected_output_items = alt.result.stability_check.expected_output_items;
    const hash = judgedConfigHashOf({ config: judged_config, windows: alt.result.clock_windows, window_cycle, feeders });
    return {
        config: judged_config,
        feeders,
        clock_windows: alt.result.clock_windows,
        window_cycle,
        plan: frozenPlanFromOutputCyclePlan(
            alt.result.output_cycle_plan,
            alt.result.used_lcm,
            expected_output_items,
            alt.result.output_witness !== undefined,
        ),
        scope,
        clock_id: alt.id,
        maker: alt.maker,
        ...hash,
        checked_lanes: alt.checked_lanes?.rows ?? [],
        on_copies: alt.assessment.disturbance_trial?.on_copies,
    };
}

function partRows(rows: readonly TerminalCoverageRow[], copy: number): TerminalCoverageRow[] {
    return rows.filter(r => r.copy === copy && r.kind === "part");
}

describe("CEB-2 terminal coverage at the requested share (shadow mode)", () => {
    let utilityConfig: Config;
    let utilityAlt: ClockAlternative;
    let utilityEvidence: TerminalCoverageCandidateEvidence;
    let autoRecoveryConfig: Config;
    let autoRecoveryEvidence: TerminalCoverageCandidateEvidence;
    let autoShortConfig: Config;
    let autoShortEvidence: TerminalCoverageCandidateEvidence;
    let inserter220Config: Config;
    let inserter220Alt: ClockAlternative;
    let inserter220Evidence: TerminalCoverageCandidateEvidence;

    beforeAll(async () => {
        utilityConfig = await sample("UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN");
        const utilityGen = generateClockAlternatives(utilityConfig, { logger: quiet });
        utilityAlt = utilityGen.alternatives.find(a => a.id === "round_robin_polling")!;
        expect(utilityAlt).toBeDefined();
        utilityEvidence = buildEvidenceFromAlternative(utilityConfig, utilityAlt);

        autoRecoveryConfig = automationRecoveryConfig();
        autoRecoveryEvidence = buildRealEvidenceFromCopiesTrial(
            autoRecoveryConfig, AUTO_WINDOWS, 72, 96, "auto_recovery_control", "fixture",
        );

        autoShortConfig = automationShortConfig();
        autoShortEvidence = buildRealEvidenceFromCopiesTrial(
            autoShortConfig, AUTO_SHORT_WINDOWS, 72, 96, "auto_short_control", "fixture",
        );

        inserter220Config = await variantJobs().find(j => j.name === "INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS")!.config();
        const ins220Gen = generateClockAlternatives(inserter220Config, { logger: quiet });
        inserter220Alt = ins220Gen.alternatives.find(a => a.verdict === "stable")!;
        expect(inserter220Alt).toBeDefined();
        inserter220Evidence = buildEvidenceFromAlternative(inserter220Config, inserter220Alt);
    }, 300_000);

    describe("Acceptance 1: Utility 480 LDS first", () => {
        it("planning-time read enumerates copies 1-4 with exact flow-ordered copy 4 members and awaiting_recovery only", () => {
            const { result, native_calls, ledger_rows } = zeroTickBlocked(() => preflightOf(utilityConfig));
            expect(native_calls).toBe(0);
            expect(ledger_rows).toEqual([]);
            const tc = result.terminal_coverage;
            expect(tc.status).toBe("computed");
            if (tc.status !== "computed") throw new Error("expected computed");
            expect(tc.phase).toBe("planning");
            expect(tc.copies).toBe(3.5);
            // Never emits covered or not_covered at planning time
            expect(tc.rows.length).toBeGreaterThan(0);
            expect(tc.rows.every(r => r.status === "unknown" && r.reasons.includes("awaiting_recovery"))).toBe(true);

            const c4 = partRows(tc.rows, 4);
            expect(c4).toHaveLength(2);
            expect(c4[0]).toMatchObject({
                copy: 4,
                partial: true,
                copy_membership_assumed: false,
                members_basis: "positioned",
                members: [
                    { lane: "1/1", takers: ["inserter:1", "inserter:14"] },
                    { lane: "1/2", takers: ["inserter:1", "inserter:14"] },
                    { lane: "2/1", takers: ["inserter:2", "inserter:15"] },
                    { lane: "2/2", takers: ["inserter:2", "inserter:15"] },
                    { lane: "5/1", takers: ["inserter:11"] },
                    { lane: "5/2", takers: ["inserter:11"] },
                ],
                outputs: ["inserter:3", "inserter:4", "inserter:9", "inserter:13"],
                branch: "output",
                sink: "belt:3",
                product: "utility-science-pack",
                arms: ["inserter:3", "inserter:9"],
                status: "unknown",
            });
            expect(c4[1]).toMatchObject({
                copy: 4,
                partial: true,
                branch: "output",
                sink: "belt:4",
                product: "utility-science-pack",
                arms: ["inserter:4", "inserter:13"],
                status: "unknown",
            });
            // Full copies 1-3 are also visible at planning time
            for (const copy of [1, 2, 3]) {
                const rows = tc.rows.filter(r => r.copy === copy);
                expect(rows.length).toBeGreaterThan(0);
                expect(rows.every(r => r.partial === false && r.status === "unknown")).toBe(true);
            }
        });

        it("candidate-evidence read covers copy 4 both parts at exact 1/4 (96/bin, 192 total), keeps rate_fits separate, and leaves copies 1-3 unknown", () => {
            // Verify Utility 480 actually carries unrelated rate_fits rows on belts 3 and 4
            const rateRows = utilityEvidence.checked_lanes!.filter(r => r.status === "rate_fits");
            expect(rateRows.map(r => `${r.belt_id}/${r.lane}`).sort()).toEqual(["3/1", "4/1"]);

            const pf = preflightOf(utilityConfig);
            const { result, native_calls, ledger_rows } = zeroTickBlocked(() => checkTerminalCoverage(pf, utilityEvidence));
            expect(native_calls).toBe(0);
            expect(ledger_rows).toEqual([]);
            expect(result.status).toBe("computed");
            expect(result.phase).toBe("candidate");
            expect(result.candidate?.expected_output_items).toBe(384);
            expect(result.candidate?.recovery_bin_cycles).toBe(1);

            const c4 = partRows(result.rows, 4);
            expect(c4).toHaveLength(2);
            expect(c4[0]).toMatchObject({
                copy: 4,
                partial: true,
                copy_membership_assumed: false,
                members_basis: "positioned",
                members: [
                    { lane: "1/1", takers: ["inserter:1", "inserter:14"] },
                    { lane: "1/2", takers: ["inserter:1", "inserter:14"] },
                    { lane: "2/1", takers: ["inserter:2", "inserter:15"] },
                    { lane: "2/2", takers: ["inserter:2", "inserter:15"] },
                    { lane: "5/1", takers: ["inserter:11"] },
                    { lane: "5/2", takers: ["inserter:11"] },
                ],
                outputs: ["inserter:3", "inserter:4", "inserter:9", "inserter:13"],
                branch: "output",
                sink: "belt:3",
                product: "utility-science-pack",
                arms: ["inserter:3", "inserter:9"],
                requested_share_exact: { numerator: "1", denominator: "4" },
                requested_per_bin_exact: { numerator: "96", denominator: "1" },
                requested_share: 0.25,
                requested_per_bin: 96,
                requested_expected_per_bin: 192,
                judged_share: 0.25,
                judged_per_bin: 96,
                judged_expected_per_bin: 192,
                recovers: true,
                evidence: { copies_run: 1, loss: "output:utility-science-pack", plan_index: 15, proven: true },
                status: "covered",
                reasons: [],
            });
            expect(c4[1]).toMatchObject({
                copy: 4,
                partial: true,
                branch: "output",
                sink: "belt:4",
                product: "utility-science-pack",
                arms: ["inserter:4", "inserter:13"],
                requested_share_exact: { numerator: "1", denominator: "4" },
                requested_per_bin_exact: { numerator: "96", denominator: "1" },
                requested_share: 0.25,
                requested_per_bin: 96,
                requested_expected_per_bin: 192,
                judged_share: 0.25,
                judged_per_bin: 96,
                judged_expected_per_bin: 192,
                recovers: true,
                evidence: { copies_run: 1, loss: "output:utility-science-pack", plan_index: 15, proven: true },
                status: "covered",
                reasons: [],
            });

            // Copies 1-3 (full copies) stay unknown (no_per_part_evidence)
            for (const copy of [1, 2, 3]) {
                const rows = result.rows.filter(r => r.copy === copy);
                expect(rows.length).toBeGreaterThan(0);
                expect(rows.every(r => r.status === "unknown" && r.reasons.includes("no_per_part_evidence"))).toBe(true);
            }
        });

        it("deleting one part while preserving 192 total keeps the missing obligation visible and unknown (never covered)", () => {
            const pf = preflightOf(utilityConfig);
            const deleted = structuredClone(utilityEvidence);
            deleted.on_copies!.partial_copies![0].judged_at.shares = [deleted.on_copies!.partial_copies![0].judged_at.shares[0]];
            deleted.on_copies!.partial_copies![0].judged_at.expected_per_bin = 192;

            const result = checkTerminalCoverage(pf, deleted);
            const unmatched = result.rows.filter(r => r.copy === 4 && r.kind === "unmatched_obligation");
            expect(unmatched).toHaveLength(1);
            expect(unmatched[0]).toMatchObject({ sink: "belt:4", status: "unknown" });
            expect(unmatched[0].reasons).toContain("unmatched_obligation");
            expect(result.rows.filter(r => r.copy === 4).every(r => r.status === "unknown")).toBe(true);
        });

        it("swapping a part's sink while preserving 192 total keeps both unmatched obligation and unexpected evidence visible and unknown", () => {
            const pf = preflightOf(utilityConfig);
            const swapped = structuredClone(utilityEvidence);
            swapped.on_copies!.partial_copies![0].judged_at.shares[1].sink = "belt:99";
            swapped.on_copies!.partial_copies![0].judged_at.expected_per_bin = 192;

            const result = checkTerminalCoverage(pf, swapped);
            const unmatched = result.rows.filter(r => r.copy === 4 && r.kind === "unmatched_obligation");
            const unexpected = result.rows.filter(r => r.copy === 4 && r.kind === "unexpected_evidence");
            expect(unmatched).toHaveLength(1);
            expect(unmatched[0]).toMatchObject({ sink: "belt:4", status: "unknown" });
            expect(unexpected).toHaveLength(1);
            expect(unexpected[0]).toMatchObject({ sink: "belt:99", status: "unknown" });
            expect(result.rows.filter(r => r.copy === 4).every(r => r.status === "unknown")).toBe(true);
        });
    });

    describe("Acceptance 2: Order regression (exact flow order, explicit-ID reversal, straddling tie)", () => {
        it("withoutPositions Utility 480 explicit-ID reversal preserves ID-to-endpoint map, changes copy 4 exact flow sequences and arms, stays unknown, and rejects positioned receipt", () => {
            const unpos = withoutPositions(utilityConfig);
            const rev = reverseWithExplicitIds(unpos);
            const mapOf = (cfg: Config) => new Map(
                cfg.inserters.map((arm, idx) => [arm.id ?? idx + 1, { source: arm.source, sink: arm.sink, filters: arm.filters ?? [] }]),
            );
            expect(mapOf(rev)).toEqual(mapOf(unpos));

            const before = preflightOf(unpos).terminal_coverage;
            const after = preflightOf(rev).terminal_coverage;
            if (before.status !== "computed" || after.status !== "computed") throw new Error("expected computed");

            const c4Before = partRows(before.rows, 4);
            const c4After = partRows(after.rows, 4);
            expect(c4Before).toHaveLength(2);
            expect(c4After).toHaveLength(2);

            expect(c4Before[0].members).toEqual([
                { lane: "1/1", takers: ["inserter:1", "inserter:14"] },
                { lane: "1/2", takers: ["inserter:1", "inserter:14"] },
                { lane: "2/1", takers: ["inserter:2", "inserter:15"] },
                { lane: "2/2", takers: ["inserter:2", "inserter:15"] },
                { lane: "5/1", takers: ["inserter:11"] },
                { lane: "5/2", takers: ["inserter:11"] },
            ]);
            expect(c4After[0].members).toEqual([
                { lane: "1/1", takers: ["inserter:28", "inserter:16"] },
                { lane: "1/2", takers: ["inserter:28", "inserter:16"] },
                { lane: "2/1", takers: ["inserter:29", "inserter:17"] },
                { lane: "2/2", takers: ["inserter:29", "inserter:17"] },
                { lane: "5/1", takers: ["inserter:11"] },
                { lane: "5/2", takers: ["inserter:11"] },
            ]);
            expect(c4Before.map(r => r.arms)).toEqual([["inserter:3", "inserter:9"], ["inserter:4", "inserter:13"]]);
            expect(c4After.map(r => r.arms)).toEqual([["inserter:18", "inserter:24"], ["inserter:21", "inserter:27"]]);

            for (const rows of [c4Before, c4After]) {
                expect(rows.every(r => r.copy_membership_assumed === true)).toBe(true);
                expect(rows.every(r => r.members_basis === "modelled_only")).toBe(true);
                expect(rows.every(r => r.status === "unknown" && r.reasons.includes("copy_membership_assumed"))).toBe(true);
            }

            // Replaying the positioned copy 4 receipt against the reversed unpositioned config rejects it (unknown)
            const replayed = checkTerminalCoverage(after, { ...utilityEvidence, config: rev });
            expect(replayed.rows.filter(r => r.copy === 4).every(r => r.status === "unknown")).toBe(true);
            expect(replayed.rows.filter(r => r.copy === 4).some(r => r.reasons.includes("copy_membership_assumed"))).toBe(true);
        });

        it("swapping two takers in a positioned receipt's members[].takers yields unknown (no sorting occurs)", () => {
            const pf = preflightOf(utilityConfig);
            const swapped = structuredClone(utilityEvidence);
            swapped.on_copies!.partial_copies![0].members[0].takers = ["inserter:14", "inserter:1"];

            const result = checkTerminalCoverage(pf, swapped);
            const c4 = partRows(result.rows, 4);
            expect(c4).toHaveLength(2);
            expect(c4.every(r => r.status === "unknown" && r.reasons.includes("members_mismatch"))).toBe(true);
        });

        it("positioned partial-copy-recovery control preserves flow-ordered membership and coverage when inserter array is reversed with explicit IDs and positions", () => {
            const revConfig = reverseWithExplicitIds(autoRecoveryConfig);
            const revEvidence = buildRealEvidenceFromCopiesTrial(
                revConfig, AUTO_WINDOWS, 72, 96, "auto_recovery_rev", "fixture",
            );
            const pf = preflightOf(revConfig);
            const result = checkTerminalCoverage(pf, revEvidence);
            const c2 = partRows(result.rows, 2);
            expect(c2).toHaveLength(1);
            expect(c2[0]).toMatchObject({
                copy: 2,
                partial: true,
                copy_membership_assumed: false,
                members: [{ lane: "1/1", takers: ["inserter:1", "inserter:3"] }, { lane: "1/2", takers: ["inserter:1", "inserter:3"] }],
                arms: ["inserter:2", "inserter:4"],
                requested_share_exact: { numerator: "2", denominator: "3" },
                requested_per_bin_exact: { numerator: "64", denominator: "1" },
                status: "covered",
                reasons: [],
            });
        });

        it("straddling flow tie (inserter 5 moved to inserter 3's flow coordinate) yields unknown (copy_membership_assumed)", () => {
            const pos3 = autoRecoveryConfig.inserters.find(i => i.id === 3)!.position!;
            const tied: Config = {
                ...autoRecoveryConfig,
                inserters: autoRecoveryConfig.inserters.map(i => i.id === 5 ? { ...i, position: { x: pos3.x, y: pos3.y - 2 } } : i),
            };
            expect(copyMembershipAssumed(tied, sharedLaneRunsOf(tied).readings[0].layouts[0])).toBe(true);

            const pf = preflightOf(tied);
            expect(pf.terminal_coverage.status).toBe("computed");
            if (pf.terminal_coverage.status !== "computed") throw new Error("expected computed");
            const planC2 = partRows(pf.terminal_coverage.rows, 2);
            expect(planC2).toHaveLength(1);
            expect(planC2[0].copy_membership_assumed).toBe(true);
            expect(planC2[0].members_basis).toBe("modelled_only");
            expect(planC2[0].status).toBe("unknown");
            expect(planC2[0].reasons).toContain("copy_membership_assumed");

            // Even if handed a synthetic positive partial_copies receipt with matching hash, strict precedence yields unknown
            const hash = judgedConfigHashOf({ config: withoutOutsideSupply(tied), windows: AUTO_WINDOWS, window_cycle: 72 });
            const synthetic = structuredClone(autoRecoveryEvidence);
            const checked = checkedLanesOf({
                config: withoutOutsideSupply(tied),
                holds: true,
                judged: {
                    lanes: ["1/1", "1/2"],
                    fast_check_passes: true,
                    losses: [],
                    layouts: new Map([
                        ["1/1", [{ reading: 0, layout_index: 0, run_as: "dead_end", flow: { x: 1, y: 0 }, copies: 2, step_tiles: 27, step_stated: true, members: [{ copy: 1, takers: ["inserter:1", "inserter:3", "inserter:5"] }, { copy: 2, takers: ["inserter:1", "inserter:3"] }] }]],
                        ["1/2", [{ reading: 0, layout_index: 0, run_as: "dead_end", flow: { x: 1, y: 0 }, copies: 2, step_tiles: 27, step_stated: true, members: [{ copy: 1, takers: ["inserter:1", "inserter:3", "inserter:5"] }, { copy: 2, takers: ["inserter:1", "inserter:3"] }] }]],
                    ]),
                    provenance: new Map([
                        ["1/1", { run_kind: "copies_lanes", runs: [{ reading: 0, layout_index: 0, run_as: "dead_end", flow: { x: 1, y: 0 }, window_cycles: 4, judged_window: [0, 288], judge_mode: "alone_comparison", output_belt: false, output_lines: false }] }],
                        ["1/2", { run_kind: "copies_lanes", runs: [{ reading: 0, layout_index: 0, run_as: "dead_end", flow: { x: 1, y: 0 }, window_cycles: 4, judged_window: [0, 288], judge_mode: "alone_comparison", output_belt: false, output_lines: false }] }],
                    ]),
                } as never,
                window_cycle_ticks: 72,
                copies_trial: synthetic.on_copies ?? null,
                judged_config: hash,
            });
            const cand = checkTerminalCoverage(pf, {
                ...synthetic,
                config: tied,
                ...hash,
                checked_lanes: checked!.rows,
            });
            const c2 = partRows(cand.rows, 2);
            expect(c2).toHaveLength(1);
            expect(c2[0].status).toBe("unknown");
            expect(c2[0].copy_membership_assumed).toBe(true);
            expect(c2[0].reasons).toContain("copy_membership_assumed");
        });
    });

    describe("Acceptance 3: FIO-6 positive, negative, witness, and full-copy controls", () => {
        it("partial-copy-recovery control: copy 2 covered at exact 2/3 (64/bin), copy 1 unknown (no_per_part_evidence)", () => {
            const pf = preflightOf(autoRecoveryConfig);
            const result = checkTerminalCoverage(pf, autoRecoveryEvidence);
            const c2 = partRows(result.rows, 2);
            expect(c2).toHaveLength(1);
            expect(c2[0]).toMatchObject({
                copy: 2,
                partial: true,
                members: [{ lane: "1/1", takers: ["inserter:1", "inserter:3"] }, { lane: "1/2", takers: ["inserter:1", "inserter:3"] }],
                outputs: ["inserter:2", "inserter:4"],
                branch: "output",
                sink: "belt:2",
                product: "automation-science-pack",
                arms: ["inserter:2", "inserter:4"],
                requested_share_exact: { numerator: "2", denominator: "3" },
                requested_per_bin_exact: { numerator: "64", denominator: "1" },
                requested_share: 2 / 3,
                requested_per_bin: 64,
                requested_expected_per_bin: 64,
                judged_share: 2 / 3,
                judged_per_bin: 64,
                judged_expected_per_bin: 64,
                recovers: true,
                evidence: { copies_run: 1, loss: "output:automation-science-pack", plan_index: 15, proven: true },
                status: "covered",
                reasons: [],
            });
            const c1 = result.rows.filter(r => r.copy === 1);
            expect(c1.length).toBeGreaterThan(0);
            expect(c1.every(r => r.status === "unknown" && r.reasons.includes("no_per_part_evidence"))).toBe(true);
        });

        it("partial-copy-short control: copy 2 not_covered (recovery_failed) at exact 2/3 (64/bin), copy 1 unknown", () => {
            const pf = preflightOf(autoShortConfig);
            const result = checkTerminalCoverage(pf, autoShortEvidence);
            const c2 = partRows(result.rows, 2);
            expect(c2).toHaveLength(1);
            expect(c2[0]).toMatchObject({
                copy: 2,
                partial: true,
                requested_share_exact: { numerator: "2", denominator: "3" },
                requested_per_bin_exact: { numerator: "64", denominator: "1" },
                requested_share: 2 / 3,
                requested_per_bin: 64,
                judged_share: 2 / 3,
                judged_per_bin: 64,
                recovers: false,
                evidence: { copies_run: 1, loss: "supply:copper-plate", plan_index: 15, proven: true },
                status: "not_covered",
                reasons: ["recovery_failed"],
            });
            const c1 = result.rows.filter(r => r.copy === 1);
            expect(c1.length).toBeGreaterThan(0);
            expect(c1.every(r => r.status === "unknown" && r.reasons.includes("no_per_part_evidence"))).toBe(true);
        });

        it("witness-partial-copy control: positioned witness (survives=false, partial recovers=true) covers copy 2; unpositioned witness stays unknown", () => {
            const witnessRun = (cfg: Config, inputEnd: number) => {
                const wins: Record<string, { start: number; end: number }[]> = Object.fromEntries(
                    Array.from({ length: 3 }, (_, index) => [
                        [`inserter:${2 * index + 1}`, [{ start: 1, end: inputEnd }]],
                        [`inserter:${2 * index + 2}`, [{ start: 0, end: 3 }, { start: 36, end: 39 }]],
                    ]).flat(),
                );
                const clock = clockFromWindows(cfg, wins, 72, quiet);
                const output_witness = { terminal: [], settled_bins: 1, start_shifts: [0], feed_gates: { wake_ups_per_minute: 1, reference_wake_ups_per_minute: 1 } };
                const run = runAlternativeOf(
                    { id: "takt_batches_observed_witness", label: "Witness", strategy: "batched_swings", description: "", run: () => ({ ...clock, output_witness }) },
                    cfg,
                    quiet,
                );
                return run!.alternatives[0];
            };

            const posAlt = witnessRun(autoRecoveryConfig, 24);
            expect(posAlt.assessment.disturbance_trial?.on_copies?.survives).toBe(false);
            expect(posAlt.assessment.disturbance_trial?.on_copies?.partial_copies?.[0].recovers).toBe(true);
            const posEvidence = buildEvidenceFromAlternative(autoRecoveryConfig, posAlt);
            const posRes = checkTerminalCoverage(preflightOf(autoRecoveryConfig), posEvidence);
            const posC2 = partRows(posRes.rows, 2);
            expect(posC2).toHaveLength(1);
            expect(posC2[0].status).toBe("covered");
            expect(posC2[0].recovers).toBe(true);
            expect(posC2[0].evidence?.proven).toBe(true);

            const unposCfg = withoutPositions(autoRecoveryConfig);
            const unposAlt = witnessRun(unposCfg, 36);
            const unposEvidence = buildEvidenceFromAlternative(unposCfg, unposAlt);
            const unposRes = checkTerminalCoverage(preflightOf(unposCfg), unposEvidence);
            const unposC2 = partRows(unposRes.rows, 2);
            expect(unposC2).toHaveLength(1);
            expect(unposC2[0].status).toBe("unknown");
            expect(unposC2[0].reasons).toContain("copy_membership_assumed");
            expect(unposC2[0].reasons).toContain("membership_unknown");
        });

        it("full copies and full-output partial copy (Inserter 220 copy 3) stay visible and unknown (no_per_part_evidence) even when survives=true", () => {
            expect(inserter220Evidence.on_copies?.survives).toBe(true);
            expect(inserter220Evidence.on_copies?.partial_copies).toBeUndefined();
            const pf = preflightOf(inserter220Config);
            const res = checkTerminalCoverage(pf, inserter220Evidence);
            const c3 = res.rows.filter(r => r.copy === 3);
            expect(c3.length).toBeGreaterThan(0);
            expect(c3.every(r => r.partial === true && r.status === "unknown" && r.reasons.includes("no_per_part_evidence"))).toBe(true);
            for (const copy of [1, 2]) {
                const full = res.rows.filter(r => r.copy === copy);
                expect(full.length).toBeGreaterThan(0);
                expect(full.every(r => r.partial === false && r.status === "unknown" && r.reasons.includes("no_per_part_evidence"))).toBe(true);
            }
        });
    });

    describe("Acceptance 4: Adversarial soundness and hand-calculated arithmetic controls", () => {
        it("every CopyNotJudgedReason and unexplained copies_not_judged yields unknown with exact reason", () => {
            const pf = preflightOf(autoRecoveryConfig);
            for (const reason of ["membership_unknown", "missing_group", "no_scorable_output", "indeterminate_share"] as const) {
                const ev: TerminalCoverageCandidateEvidence = {
                    ...structuredClone(autoRecoveryEvidence),
                    on_copies: {
                        ...structuredClone(autoRecoveryEvidence.on_copies!),
                        copies_not_judged: [2],
                        copies_not_judged_reasons: [{ copy: 2, reason }],
                        partial_copies: undefined,
                    },
                };
                const res = checkTerminalCoverage(pf, ev);
                const c2 = res.rows.filter(r => r.copy === 2);
                expect(c2.length).toBeGreaterThan(0);
                expect(c2.every(r => r.status === "unknown" && r.reasons.includes(reason))).toBe(true);
            }

            const unexplained: TerminalCoverageCandidateEvidence = {
                ...structuredClone(autoRecoveryEvidence),
                on_copies: {
                    ...structuredClone(autoRecoveryEvidence.on_copies!),
                    copies_not_judged: [2],
                    copies_not_judged_reasons: undefined,
                    partial_copies: undefined,
                },
            };
            const res = checkTerminalCoverage(pf, unexplained);
            const c2 = res.rows.filter(r => r.copy === 2);
            expect(c2.length).toBeGreaterThan(0);
            expect(c2.every(r => r.status === "unknown" && r.reasons.includes("unexplained_not_judged"))).toBe(true);
        });

        it("strict precedence: copies_not_judged_reasons or copy_membership_assumed alongside recovers=true/proven=true yields unknown", () => {
            const pf = preflightOf(autoRecoveryConfig);

            const withNotJudged = structuredClone(autoRecoveryEvidence);
            withNotJudged.on_copies!.copies_not_judged = [2];
            withNotJudged.on_copies!.copies_not_judged_reasons = [{ copy: 2, reason: "indeterminate_share" }];
            const res1 = checkTerminalCoverage(pf, withNotJudged);
            expect(partRows(res1.rows, 2)[0].status).toBe("unknown");
            expect(partRows(res1.rows, 2)[0].reasons).toContain("indeterminate_share");

            const withAssumed = structuredClone(autoRecoveryEvidence);
            withAssumed.on_copies!.copy_membership_assumed = true;
            const res2 = checkTerminalCoverage(pf, withAssumed);
            expect(partRows(res2.rows, 2)[0].status).toBe("unknown");
            expect(partRows(res2.rows, 2)[0].reasons).toContain("copy_membership_assumed");

            const withBoth = structuredClone(withNotJudged);
            withBoth.on_copies!.copy_membership_assumed = true;
            const res3 = checkTerminalCoverage(pf, withBoth);
            expect(partRows(res3.rows, 2)[0].status).toBe("unknown");
            expect(partRows(res3.rows, 2)[0].reasons).toContain("copy_membership_assumed");
            expect(partRows(res3.rows, 2)[0].reasons).toContain("indeterminate_share");
        });

        it("lane row statuses: rate_fits, not_checked, not_run on required shared-pickup lane, and holds alone without partial_copies yield unknown", () => {
            const pf = preflightOf(autoRecoveryConfig);

            const cases: [string, (row: CheckedLaneRow) => CheckedLaneRow, string][] = [
                ["rate_fits", row => ({ ...row, status: "rate_fits", state: { kind: "rate_fits", drop_per_second: 10, carries_per_second: 120 }, provenance: { run_kind: "rate_sum", runs: [] }, layouts: undefined }), "lane_row_rate_fits"],
                ["not_checked", row => ({ ...row, status: "not_checked", state: { kind: "not_checked", reason: { code: "lane_not_in_model" } }, provenance: { run_kind: "none", runs: [] }, layouts: undefined }), "lane_row_not_checked"],
                ["not_run", row => ({ ...row, status: "not_run", state: { kind: "not_run", reason: { code: "one_copy_does_not_hold" } }, provenance: { run_kind: "none", runs: [] }, layouts: undefined }), "lane_row_not_run"],
            ];
            for (const [label, mutate, expectedReason] of cases) {
                const baseEv = structuredClone(autoRecoveryEvidence);
                const ev: TerminalCoverageCandidateEvidence = {
                    ...baseEv,
                    checked_lanes: baseEv.checked_lanes!.map((r, idx) => idx === 0 ? mutate(r) : r),
                };
                const res = checkTerminalCoverage(pf, ev);
                const c2 = partRows(res.rows, 2);
                expect(c2, label).toHaveLength(1);
                expect(c2[0].status, label).toBe("unknown");
                expect(c2[0].reasons, label).toContain(expectedReason);
            }

            // holds alone without on_copies / partial_copies -> unknown
            const holdsOnly: TerminalCoverageCandidateEvidence = { ...structuredClone(autoRecoveryEvidence), on_copies: null };
            const resHolds = checkTerminalCoverage(pf, holdsOnly);
            expect(partRows(resHolds.rows, 2)[0].status).toBe("unknown");
            expect(partRows(resHolds.rows, 2)[0].reasons).toContain("missing_on_copies");
        });

        it("absent, unavailable, malformed, or conflicting judged_config_sha256 yields unknown even on proven recovering receipt", () => {
            const pf = preflightOf(autoRecoveryConfig);

            for (const unavailable of ["key_threw", "key_not_canonical"] as const) {
                const baseEv = structuredClone(autoRecoveryEvidence);
                const { judged_config_sha256: _dropHash, ...restEv } = baseEv;
                const ev: TerminalCoverageCandidateEvidence = {
                    ...restEv,
                    judged_config_unavailable: unavailable,
                    checked_lanes: baseEv.checked_lanes!.map(r => {
                        const copy = { ...r };
                        delete copy.judged_config_sha256;
                        copy.judged_config_unavailable = unavailable;
                        return copy;
                    }),
                };
                const res = checkTerminalCoverage(pf, ev);
                expect(partRows(res.rows, 2)[0].status).toBe("unknown");
                expect(partRows(res.rows, 2)[0].reasons).toContain("judged_config_unavailable");
            }

            // Both hash fields omitted
            const baseOmitted = structuredClone(autoRecoveryEvidence);
            const { judged_config_sha256: _dropOmitted, ...restOmitted } = baseOmitted;
            const omitted: TerminalCoverageCandidateEvidence = {
                ...restOmitted,
                checked_lanes: baseOmitted.checked_lanes!.map(r => {
                    const copy = { ...r };
                    delete copy.judged_config_sha256;
                    delete copy.judged_config_unavailable;
                    return copy;
                }),
            };
            const resOmitted = checkTerminalCoverage(pf, omitted);
            expect(partRows(resOmitted.rows, 2)[0].status).toBe("unknown");
            expect(partRows(resOmitted.rows, 2)[0].reasons).toContain("missing_judged_config_hash");

            // Conflicting hashes across joined lane rows
            const baseConflicting = structuredClone(autoRecoveryEvidence);
            const conflicting: TerminalCoverageCandidateEvidence = {
                ...baseConflicting,
                checked_lanes: baseConflicting.checked_lanes!.map((r, idx) =>
                    idx === 1 ? { ...r, judged_config_sha256: "f".repeat(64) } : r,
                ),
            };
            const resConflict = checkTerminalCoverage(pf, conflicting);
            expect(partRows(resConflict.rows, 2)[0].status).toBe("unknown");
            expect(partRows(resConflict.rows, 2)[0].reasons).toContain("conflicting_judged_config_hash");
        });

        it("missing/malformed evidence, out-of-range copies_run, unproven recovery, and unproven failure all yield unknown", () => {
            const pf = preflightOf(autoRecoveryConfig);

            // Unproven recovery (recovers: true, proven: false)
            const unprovenPass = structuredClone(autoRecoveryEvidence);
            unprovenPass.on_copies!.partial_copies![0].evidence.proven = false;
            expect(partRows(checkTerminalCoverage(pf, unprovenPass).rows, 2)[0]).toMatchObject({
                status: "unknown",
                reasons: expect.arrayContaining(["evidence_unproven"]),
            });

            // Unproven failure (recovers: false, proven: false)
            const unprovenFail = structuredClone(autoRecoveryShortEvidence(autoShortEvidence));
            unprovenFail.on_copies!.partial_copies![0].evidence.proven = false;
            expect(partRows(checkTerminalCoverage(preflightOf(autoShortConfig), unprovenFail).rows, 2)[0]).toMatchObject({
                status: "unknown",
                reasons: expect.arrayContaining(["evidence_unproven"]),
            });

            // Out-of-range copies_run
            const oor = structuredClone(autoRecoveryEvidence);
            oor.on_copies!.partial_copies![0].evidence.copies_run = 99;
            const oorRes = checkTerminalCoverage(pf, oor);
            expect(oorRes.rows.filter(r => r.copy === 2).every(r => r.status === "unknown")).toBe(true);
            expect(oorRes.rows.some(r => r.reasons.includes("copies_run_out_of_range"))).toBe(true);

            // Malformed evidence (empty loss, negative plan_index)
            const malformed = structuredClone(autoRecoveryEvidence);
            malformed.on_copies!.partial_copies![0].evidence = { copies_run: 1, loss: "", plan_index: -1, proven: true };
            expect(partRows(checkTerminalCoverage(pf, malformed).rows, 2)[0]).toMatchObject({
                status: "unknown",
                reasons: expect.arrayContaining(["invalid_evidence"]),
            });
        });

        it("duplicate copy/lane/part, wrong candidate/window/cycle identity, conflicting absent_branch, swapped layouts, and cross-scope confusion yield unknown", () => {
            const pf = preflightOf(autoRecoveryConfig);

            // Duplicate copy
            const dupCopy = structuredClone(autoRecoveryEvidence);
            dupCopy.on_copies!.partial_copies!.push(structuredClone(dupCopy.on_copies!.partial_copies![0]));
            expect(checkTerminalCoverage(pf, dupCopy).rows.filter(r => r.copy === 2).every(r => r.status === "unknown" && r.reasons.includes("duplicate_copy"))).toBe(true);

            // Duplicate lane in members
            const dupLane = structuredClone(autoRecoveryEvidence);
            dupLane.on_copies!.partial_copies![0].members.push(structuredClone(dupLane.on_copies!.partial_copies![0].members[0]));
            expect(partRows(checkTerminalCoverage(pf, dupLane).rows, 2)[0]).toMatchObject({
                status: "unknown",
                reasons: expect.arrayContaining(["duplicate_lane"]),
            });

            // Duplicate part in shares
            const dupPart = structuredClone(autoRecoveryEvidence);
            dupPart.on_copies!.partial_copies![0].judged_at.shares.push(structuredClone(dupPart.on_copies!.partial_copies![0].judged_at.shares[0]));
            expect(checkTerminalCoverage(pf, dupPart).rows.filter(r => r.copy === 2).every(r => r.status === "unknown" && r.reasons.includes("duplicate_part"))).toBe(true);

            // Wrong candidate identity (clock_id / window_cycle)
            const wrongId = {
                ...structuredClone(autoRecoveryEvidence),
                expected_identity: { clock_id: "different_clock", window_cycle: 999 },
            };
            expect(partRows(checkTerminalCoverage(pf, wrongId).rows, 2)[0]).toMatchObject({
                status: "unknown",
                reasons: expect.arrayContaining(["candidate_identity_mismatch"]),
            });

            // Conflicting absent_branch (branch in both shares and absent_branches)
            const conflictAbsent = structuredClone(autoRecoveryEvidence);
            conflictAbsent.on_copies!.partial_copies![0].judged_at.absent_branches = ["output"];
            const conflictRes = checkTerminalCoverage(pf, conflictAbsent);
            expect(conflictRes.rows.filter(r => r.copy === 2).every(r => r.status === "unknown")).toBe(true);
            expect(conflictRes.rows.some(r => r.reasons.includes("conflicting_absent_branch"))).toBe(true);

            // Swapped layouts (layout_index changed in lane row)
            const baseSwapped = structuredClone(autoRecoveryEvidence);
            const swappedLayout: TerminalCoverageCandidateEvidence = {
                ...baseSwapped,
                checked_lanes: baseSwapped.checked_lanes!.map(r => ({
                    ...r,
                    layouts: r.layouts?.map(l => ({ ...l, layout_index: 1 })),
                })),
            };
            expect(partRows(checkTerminalCoverage(pf, swappedLayout).rows, 2)[0]).toMatchObject({
                status: "unknown",
                reasons: expect.arrayContaining(["lane_layout_mismatch"]),
            });

            // Cross-scope confusion: same lane across main and region_cut events with conflicting hashes
            const crossScope: TerminalCoverageCandidateEvidence = {
                ...structuredClone(autoRecoveryEvidence),
                lane_check_events: [
                    { scope: "main", clock_id: "auto_recovery_control", maker: "fixture", judged_config_sha256: autoRecoveryEvidence.judged_config_sha256, rows: autoRecoveryEvidence.checked_lanes! as CheckedLaneRow[] },
                    { scope: "region_cut", clock_id: "auto_recovery_control", maker: "fixture", judged_config_sha256: "a".repeat(64), rows: autoRecoveryEvidence.checked_lanes!.map(r => ({ ...r, judged_config_sha256: "a".repeat(64) })) },
                ],
                scope: "region_lift",
            };
            expect(partRows(checkTerminalCoverage(pf, crossScope).rows, 2)[0]).toMatchObject({
                status: "unknown",
                reasons: expect.arrayContaining(["lane_scope_conflict"]),
            });

            // Multiple judgements in the same (scope, clock_id, maker) stream (e.g. swing-pass retries) disambiguate by judged_config_sha256.
            // Omit checked_lanes so activeLaneRows must come from the matching lane_check_events entry.
            const multiJudgementBase = structuredClone(autoRecoveryEvidence);
            const multiJudgementSameScope: TerminalCoverageCandidateEvidence = {
                ...multiJudgementBase,
                checked_lanes: undefined,
                lane_check_events: [
                    {
                        scope: "main",
                        clock_id: "auto_recovery_control",
                        maker: "fixture",
                        judged_config_sha256: "b".repeat(64),
                        rows: multiJudgementBase.checked_lanes!.map(r => ({ ...r, status: "not_run" as const, judged_config_sha256: "b".repeat(64) })),
                    },
                    {
                        scope: "main",
                        clock_id: "auto_recovery_control",
                        maker: "fixture",
                        judged_config_sha256: multiJudgementBase.judged_config_sha256,
                        rows: multiJudgementBase.checked_lanes! as CheckedLaneRow[],
                    },
                ],
                scope: "main",
            };
            expect(partRows(checkTerminalCoverage(pf, multiJudgementSameScope).rows, 2)[0]).toMatchObject({
                status: "covered",
                reasons: [],
            });
        });

        it("non-normal product quality (item@legendary), numeric_order arms [3, 9, 13], fluid-output partial copy, and non-repeating subtick cycle", () => {
            // Non-normal quality + numeric_order arms [inserter:3, inserter:9, inserter:13]
            const base = automationRow({ machines: 4, pitch: 9, copies: 1.75, copy_offset: { x: 36, y: 0 }, items_per_second: 160 });
            const legendaryItem = { name: "automation-science-pack", quality: "legendary" as const };
            const ids = [1, 3, 2, 9, 4, 13, 5, 20];
            const qualConfig = ConfigSchema.parse({
                ...base,
                setpoint: { ...base.setpoint, item: legendaryItem },
                belts: base.belts.map(b => b.id === 1 ? {
                    ...b,
                    lanes: b.lanes.map(l => l.ingredient ? { ...l, ingredient: { name: l.ingredient.name, quality: "legendary" as const } } : l),
                } : b),
                machines: base.machines.map(m => ({ ...m, recipe: { ...m.recipe, quality: "legendary" as const } })),
                inserters: base.inserters.map((ins, i) => ({
                    ...ins,
                    id: ids[i],
                    ...(ins.filters ? { filters: ins.filters.map(f => ({ name: f.name, quality: "legendary" as const })) } : {}),
                })),
            }) as Config;
            const stripped = withoutOutsideSupply(qualConfig);
            const wins: Record<string, { start: number; end: number }[]> = Object.fromEntries(
                stripped.inserters.map(i => [`inserter:${i.id}`, [{ start: 0, end: 10 }]]),
            );
            const hash = judgedConfigHashOf({ config: stripped, windows: wins, window_cycle: 72 });
            const runs = sharedLaneRunsOf(stripped);
            const layout = runs.readings[0].layouts[0];
            const checkedRows: CheckedLaneRow[] = layout.rows.filter(r => r.copies > 1).map(row => ({
                belt_id: row.belt_id,
                lane: row.lane,
                together: null,
                state: { kind: "holds", not_the_cause: false, steady_run_only: false },
                label: "holds",
                sentence: "holds",
                status: "holds",
                ...hash,
                provenance: { run_kind: "copies_lanes", runs: [{ reading: 0, layout_index: 0, run_as: "dead_end", flow: row.flow, window_cycles: 4, judged_window: [0, 288], judge_mode: "alone_comparison", output_belt: false, output_lines: false }] },
                layouts: [{
                    reading: 0, layout_index: 0, run_as: "dead_end", flow: row.flow, copies: row.copies,
                    step_tiles: row.step_tiles, step_stated: row.step_stated,
                    members: [1, 2].map(c => ({ copy: c, takers: row.takers.filter(t => t.copy === c - 1).map(t => t.inserter_id) })),
                }],
            }));
            const onCopies: CopiesTrialVerdict = {
                survives: true,
                lanes: ["1/1", "1/2"],
                expected_output_items: 128,
                recovered_after_window_cycles: 2,
                partial_copies: [{
                    copy: 2,
                    members: layout.rows.filter(r => r.copies > 1).map(r => ({
                        lane: `${r.belt_id}/${r.lane}`,
                        takers: r.takers.filter(t => t.copy === 1).map(t => t.inserter_id),
                    })),
                    judged_at: {
                        outputs: ["inserter:3", "inserter:9", "inserter:13"],
                        expected_per_bin: 96,
                        shares: [{
                            branch: "output",
                            sink: "belt:2",
                            product: "automation-science-pack@legendary",
                            arms: ["inserter:3", "inserter:9", "inserter:13"],
                            share: 3 / 4,
                            per_bin: 96,
                        }],
                    },
                    recovers: true,
                    evidence: { copies_run: 1, loss: "output:automation-science-pack@legendary", plan_index: 0, proven: true },
                }],
            };
            const qualRes = checkTerminalCoverage(preflightOf(qualConfig), {
                config: qualConfig,
                clock_windows: wins,
                window_cycle: 72,
                plan: {
                    transfers: [
                        { entity: "inserter:3", total: fraction(2), stack: 16 },
                        { entity: "inserter:9", total: fraction(2), stack: 16 },
                        { entity: "inserter:13", total: fraction(2), stack: 16 },
                        { entity: "inserter:20", total: fraction(2), stack: 16 },
                    ],
                    recipe_lcm: 1,
                    expected_output_items: 128,
                },
                scope: "main",
                clock_id: "qual_numeric",
                maker: "fixture",
                ...hash,
                checked_lanes: checkedRows,
                on_copies: onCopies,
            });
            const qC2 = partRows(qualRes.rows, 2);
            expect(qC2).toHaveLength(1);
            expect(qC2[0]).toMatchObject({
                product: "automation-science-pack@legendary",
                arms: ["inserter:3", "inserter:9", "inserter:13"],
                outputs: ["inserter:3", "inserter:9", "inserter:13"],
                requested_share_exact: { numerator: "3", denominator: "4" },
                requested_per_bin_exact: { numerator: "96", denominator: "1" },
                status: "covered",
            });

            // Fluid-output 1.5-copy candidate with shared lanes:
            // Copy 1 (full copy) must take the full-copy path (partial: false, unknown / no_per_part_evidence),
            // while copy 2 (partial copy) stays partial: true, unknown / indeterminate_share.
            const baseFluid = structuredClone(autoRecoveryEvidence);
            const fluidEv: TerminalCoverageCandidateEvidence = {
                ...baseFluid,
                plan: { ...baseFluid.plan, fluid_per_cycle: fraction(50), expected_output_items: 50 },
                on_copies: {
                    survives: true,
                    lanes: ["1/1", "1/2"],
                    expected_output_items: 50,
                    recovered_after_window_cycles: 1,
                    copies_not_judged: [2],
                    copies_not_judged_reasons: [{ copy: 2, reason: "indeterminate_share" }],
                },
            };
            const fluidRes = checkTerminalCoverage(preflightOf(autoRecoveryConfig), fluidEv);
            const fluidCopy1 = fluidRes.rows.filter(r => r.copy === 1);
            expect(fluidCopy1).toHaveLength(1);
            expect(fluidCopy1[0]).toMatchObject({
                kind: "copy",
                copy: 1,
                partial: false,
                status: "unknown",
                reasons: ["no_per_part_evidence"],
            });
            const fluidCopy2 = fluidRes.rows.filter(r => r.copy === 2);
            expect(fluidCopy2).toHaveLength(1);
            expect(fluidCopy2[0]).toMatchObject({
                kind: "copy",
                copy: 2,
                partial: true,
                status: "unknown",
                reasons: expect.arrayContaining(["indeterminate_share"]),
            });

            // Non-repeating subtick window_cycle (subtickClockForWindowCycle === null) -> unresolved_recovery_bin (unknown)
            const badSubtick: TerminalCoverageCandidateEvidence = {
                ...structuredClone(autoRecoveryEvidence),
                window_cycle: { numerator: 100003, denominator: 1001 }, // denominator > 1000 => null
            };
            const subtickRes = checkTerminalCoverage(preflightOf(autoRecoveryConfig), badSubtick);
            expect(subtickRes.rows.filter(r => r.copy === 2).every(r => r.status === "unknown" && r.reasons.includes("unresolved_recovery_bin"))).toBe(true);
        });

        it("hand-calculated arithmetic: unequal hands, two infinity-chest branches with target scaling threshold |P-E| >= 1e-9 vs < 1e-9, W > 1, and non-integral per_bin", () => {
            // Build with 2 infinity-chest output branches (machine:1 with arms 2 [stack 16] & 3 [stack 12], machine:2 with arm 5 [stack 16])
            // Partial copy (1.5 copies) holds taker 1 (machine 1, arms 2 & 3) and NOT taker 4 (machine 2, arm 5 => absent_branch "machine:2")
            // Also test arm 2 alone in another case: weight_2 = 16, weight_3 = 12 => D_1 = 28, share_2 = 16/28 = 4/7!
            const base = automationRow({ machines: 2, pitch: 9, copies: 1.5, copy_offset: { x: 18, y: 0 }, items_per_second: 40 });
            const infConfig = ConfigSchema.parse({
                ...base,
                belts: base.belts.filter(b => b.id === 1),
                chests: [
                    // Infinity chests with remove_unfiltered_items: true act as never-blocking output sinks;
                    // chest 1 & 2 also supply gears/copper to machine 1 so partCopyOf reaches them for copy 2
                    { id: 1, type: "infinity-chest", item_filter: [{ item_name: { name: "iron-gear-wheel", quality: "normal" }, request_count: 100 }], remove_unfiltered_items: true, position: { x: 0, y: 3 } },
                    { id: 2, type: "infinity-chest", item_filter: [{ item_name: { name: "copper-plate", quality: "normal" }, request_count: 100 }], remove_unfiltered_items: true, position: { x: 1, y: 3 } },
                    { id: 3, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true, position: { x: 9, y: 3 } },
                ],
                inserters: [
                    // machine 1: taker 1 (belt 1 -> m1), chest feeders 6 & 7 (chest 1 & 2 -> m1), unequal output arms 2 (stack 16 -> chest 1) and 3 (stack 12 -> chest 1)
                    { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, filters: [{ name: "copper-plate", quality: "normal" }, { name: "iron-gear-wheel", quality: "normal" }], position: { x: 0, y: -1 } },
                    { id: 6, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, filters: [{ name: "iron-gear-wheel", quality: "normal" }], position: { x: 0, y: 1 } },
                    { id: 7, source: { type: "chest", id: 2 }, sink: { type: "machine", id: 1 }, filters: [{ name: "copper-plate", quality: "normal" }], position: { x: 1, y: 1 } },
                    { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 }, stack_size: 16, filters: [{ name: "automation-science-pack", quality: "normal" }], position: { x: 0, y: 2 } },
                    { id: 3, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 }, stack_size: 12, filters: [{ name: "automation-science-pack", quality: "normal" }], position: { x: 1, y: 2 } },
                    // machine 2: taker 4 (belt 1 -> m2), output arm 5 (stack 16 -> chest 3)
                    { id: 4, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 2 }, filters: [{ name: "copper-plate", quality: "normal" }, { name: "iron-gear-wheel", quality: "normal" }], position: { x: 9, y: -1 } },
                    { id: 5, source: { type: "machine", id: 2 }, sink: { type: "chest", id: 3 }, stack_size: 16, filters: [{ name: "automation-science-pack", quality: "normal" }], position: { x: 9, y: 2 } },
                ],
            }) as Config;
            const infPf = preflightOf(infConfig);
            expect(infPf.terminal_coverage.status).toBe("computed");
            const stripped = withoutOutsideSupply(infConfig);
            const wins: Record<string, { start: number; end: number }[]> = Object.fromEntries(
                stripped.inserters.map(i => [`inserter:${i.id}`, [{ start: 0, end: 10 }]]),
            );
            // Subtick window_cycle = 145/2 => W = 2
            const wc = { numerator: 145, denominator: 2 };
            const hash = judgedConfigHashOf({ config: stripped, windows: wins, window_cycle: wc });
            const runs = sharedLaneRunsOf(stripped);
            const layout = runs.readings[0].layouts[0];
            const checkedRows: CheckedLaneRow[] = layout.rows.filter(r => r.copies > 1).map(row => ({
                belt_id: row.belt_id,
                lane: row.lane,
                together: null,
                state: { kind: "holds", not_the_cause: false, steady_run_only: false },
                label: "holds",
                sentence: "holds",
                status: "holds",
                ...hash,
                provenance: { run_kind: "copies_lanes", runs: [{ reading: 0, layout_index: 0, run_as: "dead_end", flow: row.flow, window_cycles: 4, judged_window: [0, 290], judge_mode: "alone_comparison", output_belt: false, output_lines: false }] },
                layouts: [{
                    reading: 0, layout_index: 0, run_as: "dead_end", flow: row.flow, copies: row.copies,
                    step_tiles: row.step_tiles, step_stated: row.step_stated,
                    members: [1, 2].map(c => ({ copy: c, takers: row.takers.filter(t => t.copy === c - 1).map(t => t.inserter_id) })),
                }],
            }));
            const members2 = layout.rows.filter(r => r.copies > 1).map(r => ({
                lane: `${r.belt_id}/${r.lane}`,
                takers: r.takers.filter(t => t.copy === 1).map(t => t.inserter_id),
            }));

            // Case A: |P - E| >= 1e-9 (target scaling applies), W = 2, non-integral per_bin!
            // Branch machine:1 has arm 2 (1 * 16 = 16) + arm 3 (1 * 12 = 12) => P_1 = 28
            // Branch machine:2 has arm 5 (1 * 16 = 16) => P_2 = 16; P = 44
            // Supplied target E = 50 (|44 - 50| = 6 >= 1e-9) => scaled B_1 = ((28 * 50) / 44) * 2 = 700 / 11 (non-integral!)
            // Copy 2 holds machine:1 (arms 2, 3 => share 1/1 of machine:1, per_bin = 700/11), and machine:2 is absent!
            const scaledPerBin = ((28 * 50) / 44) * 2;
            const scaledRes = checkTerminalCoverage(preflightOf(infConfig), {
                config: infConfig,
                clock_windows: wins,
                window_cycle: wc,
                plan: {
                    transfers: [
                        { entity: "inserter:2", total: fraction(1), stack: 16 },
                        { entity: "inserter:3", total: fraction(1), stack: 12 },
                        { entity: "inserter:5", total: fraction(1), stack: 16 },
                    ],
                    recipe_lcm: 1,
                    expected_output_items: 50,
                    supplied_target: true,
                },
                scope: "main",
                clock_id: "inf_scaled",
                maker: "fixture",
                ...hash,
                checked_lanes: checkedRows,
                on_copies: {
                    survives: true,
                    lanes: ["1/1", "1/2"],
                    expected_output_items: 50,
                    recovered_after_window_cycles: 1,
                    partial_copies: [{
                        copy: 2,
                        members: members2,
                        judged_at: {
                            outputs: ["inserter:2", "inserter:3"],
                            expected_per_bin: scaledPerBin,
                            shares: [{
                                branch: "machine:1",
                                sink: "chest:1",
                                product: "automation-science-pack",
                                arms: ["inserter:2", "inserter:3"],
                                share: 1,
                                per_bin: scaledPerBin,
                            }],
                            absent_branches: ["machine:2"],
                        },
                        recovers: true,
                        evidence: { copies_run: 1, loss: "output:automation-science-pack", plan_index: 0, proven: true },
                    }],
                },
            });
            expect(scaledRes.candidate?.recovery_bin_cycles).toBe(2);
            const scaledPart = partRows(scaledRes.rows, 2);
            expect(scaledPart).toHaveLength(1);
            expect(scaledPart[0]).toMatchObject({
                branch: "machine:1",
                sink: "chest:1",
                arms: ["inserter:2", "inserter:3"],
                requested_share_exact: { numerator: "1", denominator: "1" },
                requested_per_bin_exact: { numerator: "700", denominator: "11" },
                requested_per_bin: scaledPerBin,
                status: "covered",
                reasons: [],
            });
            const absentRow = scaledRes.rows.find(r => r.copy === 2 && r.kind === "absent_branch");
            expect(absentRow).toMatchObject({ branch: "machine:2", status: "unknown" });

            // Case B: |P - E| < 1e-9 (no scaling!) AND unequal hands split across two sinks (chest:1 arm 2 stack 16, chest:2 arm 3 stack 12)
            // Arm 2 -> share = 16/28 = 4/7, per_bin = (28 * 2) * (16/28) = 32; Arm 3 -> share = 12/28 = 3/7, per_bin = 24
            const splitSinkConfig = ConfigSchema.parse({
                ...infConfig,
                inserters: infConfig.inserters.map(i => i.id === 3 ? { ...i, sink: { type: "chest", id: 2 } } : i),
            }) as Config;
            const splitStripped = withoutOutsideSupply(splitSinkConfig);
            const splitHash = judgedConfigHashOf({ config: splitStripped, windows: wins, window_cycle: wc });
            const splitChecked = checkedRows.map(r => ({ ...r, ...splitHash }));
            const share2 = 16 / 28, share3 = 12 / 28;
            const pb2 = (28 * 2 * 16) / 28, pb3 = (28 * 2 * 12) / 28;
            const unscaledRes = checkTerminalCoverage(preflightOf(splitSinkConfig), {
                config: splitSinkConfig,
                clock_windows: wins,
                window_cycle: wc,
                plan: {
                    transfers: [
                        { entity: "inserter:2", total: fraction(1), stack: 16 },
                        { entity: "inserter:3", total: fraction(1), stack: 12 },
                        { entity: "inserter:5", total: fraction(1), stack: 16 },
                    ],
                    recipe_lcm: 1,
                    expected_output_items: 44 + 5e-10, // |P - E| = 5e-10 < 1e-9 => NO scaling!
                    supplied_target: true,
                },
                scope: "main",
                clock_id: "inf_unscaled",
                maker: "fixture",
                ...splitHash,
                checked_lanes: splitChecked,
                on_copies: {
                    survives: true,
                    lanes: ["1/1", "1/2"],
                    expected_output_items: 44 + 5e-10,
                    recovered_after_window_cycles: 1,
                    partial_copies: [{
                        copy: 2,
                        members: members2,
                        judged_at: {
                            outputs: ["inserter:2", "inserter:3"],
                            expected_per_bin: pb2 + pb3,
                            shares: [
                                { branch: "machine:1", sink: "chest:1", product: "automation-science-pack", arms: ["inserter:2"], share: share2, per_bin: pb2 },
                                { branch: "machine:1", sink: "chest:2", product: "automation-science-pack", arms: ["inserter:3"], share: share3, per_bin: pb3 },
                            ],
                            absent_branches: ["machine:2"],
                        },
                        recovers: true,
                        evidence: { copies_run: 1, loss: "output:automation-science-pack", plan_index: 0, proven: true },
                    }],
                },
            });
            const splitParts = partRows(unscaledRes.rows, 2);
            expect(splitParts).toHaveLength(2);
            expect(splitParts[0]).toMatchObject({
                sink: "chest:1",
                requested_share_exact: { numerator: "4", denominator: "7" },
                requested_per_bin_exact: { numerator: "32", denominator: "1" },
                status: "covered",
            });
            expect(splitParts[1]).toMatchObject({
                sink: "chest:2",
                requested_share_exact: { numerator: "3", denominator: "7" },
                requested_per_bin_exact: { numerator: "24", denominator: "1" },
                status: "covered",
            });
        });

        it("zero tolerance: 1-ULP perturbation to share, per_bin, or expected_per_bin yields unknown with exact mismatch reason (never not_covered)", () => {
            const pf = preflightOf(autoRecoveryConfig);

            const badShare = structuredClone(autoRecoveryEvidence);
            badShare.on_copies!.partial_copies![0].judged_at.shares[0].share = nextUpFloat64(2 / 3);
            expect(partRows(checkTerminalCoverage(pf, badShare).rows, 2)[0]).toMatchObject({
                status: "unknown",
                reasons: ["share_mismatch"],
            });

            const badPerBin = structuredClone(autoRecoveryEvidence);
            badPerBin.on_copies!.partial_copies![0].judged_at.shares[0].per_bin = nextUpFloat64(64);
            expect(partRows(checkTerminalCoverage(pf, badPerBin).rows, 2)[0]).toMatchObject({
                status: "unknown",
                reasons: ["per_bin_mismatch"],
            });

            const badExpected = structuredClone(autoRecoveryEvidence);
            badExpected.on_copies!.partial_copies![0].judged_at.expected_per_bin = nextUpFloat64(64);
            expect(partRows(checkTerminalCoverage(pf, badExpected).rows, 2)[0]).toMatchObject({
                status: "unknown",
                reasons: ["expected_per_bin_mismatch"],
            });

            // A failing receipt at a mismatched share also stays unknown (proves nothing at the requested share)
            const badShareFailing = structuredClone(autoRecoveryEvidence);
            badShareFailing.on_copies!.partial_copies![0].recovers = false;
            badShareFailing.on_copies!.partial_copies![0].judged_at.shares[0].share = nextUpFloat64(2 / 3);
            expect(partRows(checkTerminalCoverage(pf, badShareFailing).rows, 2)[0]).toMatchObject({
                status: "unknown",
                reasons: ["share_mismatch"],
                recovers: false,
            });
        });

        it("planning-time bounds and early stops: PREFLIGHT_EXPANSION_LIMIT with/without shared lanes, no_shared_lanes, and CEB-1 early stops", async () => {
            // No shared lanes (1 copy) -> explicit copy obligation with reading=null, layout=null, no_shared_lanes
            const single = await sample("IRON_GEAR_WHEEL_BULK");
            const singlePf = preflightOf(single);
            expect(singlePf.terminal_coverage.status).toBe("computed");
            if (singlePf.terminal_coverage.status !== "computed") throw new Error("expected computed");
            expect(singlePf.terminal_coverage.rows.length).toBeGreaterThan(0);
            expect(singlePf.terminal_coverage.rows.every(r =>
                r.reading === null && r.layout === null && r.status === "unknown"
                && r.reasons.includes("no_shared_lanes") && r.reasons.includes("awaiting_recovery"),
            )).toBe(true);

            // Expansion limit without shared lanes: copy_count > PREFLIGHT_EXPANSION_LIMIT -> unexpanded_copies
            const hugeNoShared = structuredClone(single);
            hugeNoShared.setpoint.copies = PREFLIGHT_EXPANSION_LIMIT + 1;
            const hugeNoSharedTc = terminalCoverageOf(ConfigSchema.parse(hugeNoShared) as Config);
            expect(hugeNoSharedTc.status).toBe("computed");
            if (hugeNoSharedTc.status !== "computed") throw new Error("expected computed");
            expect(hugeNoSharedTc.rows).toHaveLength(1);
            expect(hugeNoSharedTc.rows[0]).toMatchObject({
                kind: "unresolved",
                status: "unknown",
                reasons: expect.arrayContaining(["unexpanded_copies", "awaiting_recovery"]),
            });

            // Early stops mirror CEB-3
            expect(preflightOf({}).terminal_coverage).toEqual({ status: "not_computed", reason: "parse_failure" });

            const badGuard = await sample("IRON_BACTERIA_380_CULTIVATION");
            const badArm = badGuard.inserters.find(it => it.id === 10)!;
            badArm.filters = [badGuard.belts[0].lanes[0].ingredient!];
            badArm.filter_mode = "blacklist";
            const badGuardPf = preflightOf(badGuard);
            expect(badGuardPf).toMatchObject({ status: "unknown", reason: "guard_failed", guard: "inserter_coverage" });
            expect(badGuardPf.terminal_coverage).toEqual({ status: "not_computed", reason: "guard_failure" });

            expect(preflightOf(single, CURRENT_CHECKER_CAPABILITIES, { graphOf: () => null }).terminal_coverage)
                .toEqual({ status: "not_computed", reason: "null_graph" });

            const refused = await sample("AUTOMATION_SCIENCE_240");
            refused.setpoint.items_per_second = 3000;
            expect(preflightOf(refused).terminal_coverage).toEqual({ status: "not_computed", reason: "planner_refusal" });
        });

        it("sibling isolation: injected CEB-2 error preserves CEB-1 and CEB-3, and mock CEB-5/CEB-6 siblings remain untouched", () => {
            const normal = preflightOf(utilityConfig);
            const injected = preflightOf(utilityConfig, CURRENT_CHECKER_CAPABILITIES, {
                terminalCoverage: () => { throw new Error("injected CEB-2 fault"); },
            });
            expect(injected.terminal_coverage).toEqual({
                status: "not_computed",
                reason: "internal_error",
                error: { name: "Error", message: "injected CEB-2 fault" },
            });
            const { terminal_coverage: _tc1, ...normalRest } = normal;
            const { terminal_coverage: _tc2, ...injectedRest } = injected;
            expect(injectedRest).toEqual(normalRest);
            expect(injected.solid_input_conservation).toEqual(solidInputConservationOf(withoutOutsideSupply(ConfigSchema.parse(utilityConfig) as Config)));

            // Mock CEB-5 and CEB-6 sibling fields on preflight object remain untouched
            const withMocks = deepFreeze({
                ...structuredClone(normal),
                in_flight_inventory_bound: { status: "computed", machines: [{ machine_id: 1, bound: "42" }] },
                cyclic_transfer_balance: { status: "computed", cycles: [{ id: "c1", balance: "0" }] },
            });
            const beforeSha = canonicalSha(withMocks);
            const res = checkTerminalCoverage(withMocks, utilityEvidence);
            expect(res.status).toBe("computed");
            expect(canonicalSha(withMocks)).toBe(beforeSha);
        });
    });

    describe("Acceptance 5: Zero simulator ticks, zero native calls, zero mutation, and determinism", () => {
        it("0 ticks and 0 native calls on both reads with positive 17-tick calibration control, zero mutation on deep-frozen inputs, and deterministic output", () => {
            expect(calibrateTickLedger()).toBe(17);

            const frozenConfig = deepFreeze(structuredClone(utilityConfig));
            const frozenEvidence = deepFreeze(structuredClone(utilityEvidence));
            const cfgBefore = canonicalSha(frozenConfig);
            const evBefore = canonicalSha(frozenEvidence);

            const run1 = zeroTickBlocked(() => preflightOf(frozenConfig));
            expect(run1.native_calls).toBe(0);
            expect(run1.ledger_rows).toEqual([]);
            const frozenPf = deepFreeze(structuredClone(run1.result));
            const pfBefore = canonicalSha(frozenPf);

            const check1 = zeroTickBlocked(() => checkTerminalCoverage(frozenPf, frozenEvidence));
            expect(check1.native_calls).toBe(0);
            expect(check1.ledger_rows).toEqual([]);

            const check2 = zeroTickBlocked(() => checkTerminalCoverage(frozenPf, frozenEvidence));
            expect(check2.native_calls).toBe(0);
            expect(check2.ledger_rows).toEqual([]);

            expect(run1.result.terminal_coverage.status).toBe("computed");
            const c4 = partRows(check1.result.rows, 4);
            expect(c4).toHaveLength(2);
            expect(c4.every(r => r.status === "covered")).toBe(true);

            expect(canonicalSha(frozenConfig)).toBe(cfgBefore);
            expect(canonicalSha(frozenEvidence)).toBe(evBefore);
            expect(canonicalSha(frozenPf)).toBe(pfBefore);
            expect(check2.result).toEqual(check1.result);
            expect(structuredClone(check1.result)).toEqual(check1.result);
        });

        it("never expands a single deciding trial (copies_run = 1) into observations of another reading or layout (copies_run = 2)", () => {
            // Omit flow_direction on belt 1 so sharedLaneRunsOf produces 2 layouts (+x and -x: copies_run 1 and copies_run 2)
            const twoLayouts = ConfigSchema.parse({
                ...autoRecoveryConfig,
                belts: autoRecoveryConfig.belts.map(b => b.id === 1
                    ? { ...b, flow_direction: undefined } : b),
            }) as Config;
            const runs = sharedLaneRunsOf(withoutOutsideSupply(twoLayouts));
            const totalLayouts = runs.readings.reduce((s, r) => s + r.layouts.length, 0);
            expect(totalLayouts).toBeGreaterThanOrEqual(2);
            const ev = buildRealEvidenceFromCopiesTrial(
                twoLayouts, AUTO_WINDOWS, 72, 96, "multi_layout_control", "fixture",
            );
            // Force deciding trial onto copies_run = 1 only (matching layout 1's members & output arms)
            const layout1 = runs.readings[0].layouts[0];
            const members1 = layout1.rows.filter(r => r.copies > 1).map(r => ({
                lane: `${r.belt_id}/${r.lane}`,
                takers: r.takers.filter(t => t.copy === 1).map(t => t.inserter_id),
            }));
            const holds1 = layout1.copies.later[0];
            const expectedOutputs1 = holds1 === "whole"
                ? ["inserter:2", "inserter:4", "inserter:6"]
                : ["inserter:2", "inserter:4", "inserter:6"].filter(id => holds1.has(id));
            expect(ev.on_copies?.partial_copies?.[0]).toBeDefined();
            ev.on_copies!.partial_copies![0].members = members1;
            ev.on_copies!.partial_copies![0].judged_at.outputs = expectedOutputs1;
            ev.on_copies!.partial_copies![0].judged_at.shares[0].arms = expectedOutputs1;
            ev.on_copies!.partial_copies![0].evidence.copies_run = 1;
            const res = checkTerminalCoverage(preflightOf(twoLayouts), ev);
            const run1C2 = res.rows.filter(r => r.copy === 2 && r.copies_run === 1 && r.kind === "part");
            const run2C2 = res.rows.filter(r => r.copy === 2 && r.copies_run === 2 && r.kind === "part");
            expect(run1C2).toHaveLength(1);
            expect(run1C2[0].status).toBe("covered");
            expect(run2C2).toHaveLength(1);
            expect(run2C2[0].status).toBe("unknown");
            expect(run2C2[0].evidence).toBeNull();
        });
    });
});

function autoRecoveryShortEvidence(ev: TerminalCoverageCandidateEvidence): TerminalCoverageCandidateEvidence {
    return structuredClone(ev);
}
