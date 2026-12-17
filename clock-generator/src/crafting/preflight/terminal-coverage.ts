/**
 * Terminal coverage at the requested share (roadmap row 8, CEB-2, shadow mode).
 *
 * Diagnostic only: reads static build structure at planning time (`terminalCoverageOf`, wired into `preflightOf`) and
 * joins published FIO-6 (`partial_copies`, `copies_not_judged`, `copies_not_judged_reasons`, `copy_membership_assumed`)
 * and fio-7d (`checked_lanes` status, `judged_config_sha256`, `provenance`, `layouts`, `scope`) evidence at candidate
 * time (`checkTerminalCoverage`). Never proves a clock impossible, never permits a skip, never simulates a tick, never
 * mutates inputs or sibling preflight fields, and never changes Find or any existing result.
 *
 * Pure TypeScript with no Node imports, so the browser worker and Node produce identical plain-JSON results.
 */
import { withoutOutsideSupply } from "../../config/outside-supply";
import type { Config } from "../../config/schema";
import { isFluidSetpoint } from "../../config/setpoint-check";
import { subtickClockForWindowCycle, windowCycleTicks, type WindowCycle } from "../../common/subtick-window-cycle";
import type { ItemRef } from "../../data/item-ref";
import Fraction from "../../data-types/fraction";
import { Chest, Entity, type Inserter } from "../../entities";
import type { CheckedLaneRow } from "../checked-lanes";
import type { SerializableClockWindows } from "../clock";
import { judgedConfigHashOf, type JudgedConfigUnavailable } from "../judged-config-hash";
import type { LaneCheckEvent, LaneCheckScope } from "../lane-check-observer";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import type { OutputCyclePlan } from "../sequence/cycle/output-cycle";
import { outputArmsOf } from "../sequence/cycle/target-ends";
import { copyMembershipAssumed, laneFeedersOfConfig, type LaneFeeders, type SharedLaneLayout } from "../shared-lane-model";
import type { CopiesTrialVerdict, PartialCopyVerdict } from "../shared-lane-trial";
import { sharedLaneRunsOf } from "../shared-lane-verdict";

/** Default expansion bound, matching `PREFLIGHT_EXPANSION_LIMIT` without a circular import */
const DEFAULT_EXPANSION_LIMIT = 4096;
/** Exact target-scaling threshold from `clock-generator-core/crates/core/src/execution/loss.rs` */
const BRANCH_SCALE_EPSILON = 1e-9;
const SHA256_RE = /^[0-9a-f]{64}$/i;
const VALID_SCOPES: ReadonlySet<string> = new Set<LaneCheckScope>(["main", "region_cut", "region_lift", "tighten", "internal"]);

/** Reduced exact rational number serialized as base-10 strings for plain JSON */
export interface ExactRational {
    readonly numerator: string;
    readonly denominator: string;
}

/** Exact flow-ordered takers of one copy on one shared lane (never sorted) */
export interface CopyLaneMembersRow {
    readonly lane: string;
    readonly takers: readonly string[];
}

export type TerminalCoverageStatus = "covered" | "not_covered" | "unknown";

export type TerminalCoverageRowKind =
    | "part"
    | "copy"
    | "absent_branch"
    | "unmatched_obligation"
    | "unexpected_evidence"
    | "unresolved";

export type TerminalCoverageNotComputedReason =
    | "parse_failure"
    | "guard_failure"
    | "null_graph"
    | "planner_refusal"
    | "internal_error";

export interface TerminalCoverageError {
    readonly name: string;
    readonly message: string;
}

export type TerminalCoverageReason =
    | "awaiting_recovery"
    | "no_shared_lanes"
    | "unexpanded_copies"
    | "layout_failed"
    | "fluid_output_indeterminate"
    | "copy_membership_assumed"
    | "membership_unknown"
    | "missing_group"
    | "no_scorable_output"
    | "indeterminate_share"
    | "unexplained_not_judged"
    | "no_per_part_evidence"
    | "missing_judged_config_hash"
    | "judged_config_unavailable"
    | "conflicting_judged_config_hash"
    | "candidate_identity_mismatch"
    | "lane_row_rate_fits"
    | "lane_row_not_checked"
    | "lane_row_not_run"
    | "lane_row_holds_without_recovery"
    | "lane_row_failed_without_recovery"
    | "lane_row_missing"
    | "lane_layout_mismatch"
    | "lane_scope_conflict"
    | "missing_on_copies"
    | "invalid_evidence"
    | "copies_run_out_of_range"
    | "evidence_unproven"
    | "members_mismatch"
    | "outputs_mismatch"
    | "duplicate_copy"
    | "duplicate_lane"
    | "duplicate_part"
    | "unmatched_obligation"
    | "unexpected_evidence"
    | "absent_branch"
    | "conflicting_absent_branch"
    | "unresolved_target"
    | "unresolved_recovery_bin"
    | "share_mismatch"
    | "per_bin_mismatch"
    | "expected_per_bin_mismatch"
    | "recovery_failed"
    | "parse_failure"
    | "guard_failure"
    | "null_graph"
    | "planner_refusal"
    | "internal_error"
    | "not_computed";

export interface TerminalCoverageCandidateContext {
    readonly scope: LaneCheckScope;
    readonly clock_id: string;
    readonly maker: string;
    readonly judged_config_sha256: string | null;
    readonly judged_config_unavailable: JudgedConfigUnavailable | null;
    readonly window_cycle_ticks: number | null;
    readonly recovery_bin_cycles: number | null;
    readonly expected_output_items: number | null;
}

export interface TerminalCoverageEvidenceRef {
    readonly copies_run: number;
    readonly loss: string;
    readonly plan_index: number;
    readonly proven: boolean;
}

export interface TerminalCoverageRow {
    readonly kind: TerminalCoverageRowKind;
    readonly candidate: TerminalCoverageCandidateContext | null;
    readonly reading: number | null;
    readonly layout: number | null;
    readonly copies_run: number | null;
    readonly copy: number | null;
    readonly partial: boolean | null;
    readonly copy_membership_assumed: boolean;
    readonly members: readonly CopyLaneMembersRow[];
    readonly members_basis: "positioned" | "modelled_only" | "evidence_only" | "none";
    readonly outputs: readonly string[];
    readonly branch: string | null;
    readonly sink: string | null;
    readonly product: string | null;
    readonly arms: readonly string[];
    readonly requested_share_exact: ExactRational | null;
    readonly requested_per_bin_exact: ExactRational | null;
    readonly requested_share: number | null;
    readonly requested_per_bin: number | null;
    readonly requested_expected_per_bin: number | null;
    readonly judged_share: number | null;
    readonly judged_per_bin: number | null;
    readonly judged_expected_per_bin: number | null;
    readonly recovers: boolean | null;
    readonly evidence: TerminalCoverageEvidenceRef | null;
    readonly status: TerminalCoverageStatus;
    readonly reasons: readonly TerminalCoverageReason[];
    readonly error?: TerminalCoverageError;
}

export interface TerminalCoverageComputed {
    readonly status: "computed";
    readonly phase: "planning" | "candidate";
    readonly copies: number;
    readonly candidate: TerminalCoverageCandidateContext | null;
    readonly rows: readonly TerminalCoverageRow[];
}

export interface TerminalCoverageNotComputed {
    readonly status: "not_computed";
    readonly reason: TerminalCoverageNotComputedReason;
    readonly error?: TerminalCoverageError;
}

export type TerminalCoveragePreflight = TerminalCoverageComputed | TerminalCoverageNotComputed;
export type TerminalCoverageResult = TerminalCoverageComputed;

export type RationalInput =
    | Fraction
    | { readonly numerator: number | bigint | string; readonly denominator: number | bigint | string }
    | number;

export interface FrozenPlanTransfer {
    readonly entity: string;
    readonly total: RationalInput;
    readonly stack: number;
}

export interface FrozenCandidatePlan {
    readonly transfers?: readonly FrozenPlanTransfer[];
    readonly output_cycle_plan?: Pick<OutputCyclePlan, "entity_transfer_map" | "fluid_per_cycle">;
    readonly recipe_lcm: number;
    readonly fluid_per_cycle?: RationalInput | null;
    readonly expected_output_items: number;
    readonly supplied_target?: boolean;
}

export interface TerminalCoverageCandidateEvidence {
    readonly config: Config;
    readonly feeders?: LaneFeeders;
    readonly clock_windows: SerializableClockWindows;
    readonly window_cycle: WindowCycle;
    readonly plan: FrozenCandidatePlan;
    readonly scope: LaneCheckScope;
    readonly clock_id: string;
    readonly maker: string;
    readonly judged_config_sha256?: string;
    readonly judged_config_unavailable?: JudgedConfigUnavailable;
    readonly checked_lanes?: readonly CheckedLaneRow[] | null;
    readonly lane_check_events?: readonly Pick<LaneCheckEvent, "scope" | "clock_id" | "maker" | "judged_config_sha256" | "judged_config_unavailable" | "rows">[];
    readonly expected_identity?: {
        readonly scope?: LaneCheckScope;
        readonly clock_id?: string;
        readonly maker?: string;
        readonly window_cycle?: WindowCycle;
        readonly clock_windows?: SerializableClockWindows;
    };
    readonly on_copies: CopiesTrialVerdict | null | undefined;
}

export type TerminalCoveragePreflightInput =
    | TerminalCoveragePreflight
    | { readonly terminal_coverage: TerminalCoveragePreflight }
    | null
    | undefined;

interface BigRat {
    readonly n: bigint;
    readonly d: bigint;
}

const ZERO_RAT: BigRat = { n: 0n, d: 1n };

const errorOf = (error: unknown): TerminalCoverageError => error instanceof Error
    ? { name: error.name, message: error.message }
    : { name: typeof error, message: String(error) };

const cleanNumber = (value: number): number | null => !Number.isFinite(value) ? null : Object.is(value, -0) ? 0 : value;

const uniqueReasons = (reasons: readonly TerminalCoverageReason[]): TerminalCoverageReason[] => [...new Set(reasons)];

function bigAbs(x: bigint): bigint {
    return x < 0n ? -x : x;
}

function bigGcd(a: bigint, b: bigint): bigint {
    let x = bigAbs(a), y = bigAbs(b);
    while (y !== 0n) {
        const t = x % y;
        x = y;
        y = t;
    }
    return x;
}

function makeRat(n: bigint, d: bigint): BigRat | null {
    if (d === 0n) return null;
    if (n === 0n) return ZERO_RAT;
    const sign = d < 0n ? -1n : 1n;
    const nn = n * sign, dd = d * sign;
    const g = bigGcd(nn, dd);
    return { n: nn / g, d: dd / g };
}

function addRat(a: BigRat, b: BigRat): BigRat {
    return makeRat(a.n * b.d + b.n * a.d, a.d * b.d)!;
}

function mulRat(a: BigRat, b: BigRat): BigRat {
    return makeRat(a.n * b.n, a.d * b.d)!;
}

function divRat(a: BigRat, b: BigRat): BigRat | null {
    if (b.n === 0n) return null;
    return makeRat(a.n * b.d, a.d * b.n);
}

function parseBigIntPart(value: number | bigint | string): bigint | null {
    if (typeof value === "bigint") return value;
    if (typeof value === "number") return Number.isSafeInteger(value) ? BigInt(value) : null;
    if (typeof value === "string" && /^-?\d+$/.test(value.trim())) return BigInt(value.trim());
    return null;
}

function parseNumberToBigRat(value: number): BigRat | null {
    if (!Number.isFinite(value)) return null;
    if (Number.isSafeInteger(value)) return makeRat(BigInt(value), 1n);
    const text = value.toString();
    const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
    if (!match) return null;
    const sign = match[1] === "-" ? -1n : 1n;
    const intPart = match[2];
    const fracPart = match[3] ?? "";
    const exp = match[4] !== undefined ? Number.parseInt(match[4], 10) : 0;
    const digits = BigInt(intPart + fracPart);
    const pow10 = exp - fracPart.length;
    if (pow10 >= 0) {
        return makeRat(sign * digits * (10n ** BigInt(pow10)), 1n);
    }
    return makeRat(sign * digits, 10n ** BigInt(-pow10));
}

function parseBigRat(value: RationalInput): BigRat | null {
    if (typeof value === "number") return parseNumberToBigRat(value);
    if (value instanceof Fraction) {
        const text = value.toString();
        const slash = text.indexOf("/");
        if (slash < 0) {
            const n = parseBigIntPart(text);
            return n === null ? null : makeRat(n, 1n);
        }
        const n = parseBigIntPart(text.slice(0, slash));
        const d = parseBigIntPart(text.slice(slash + 1));
        return n === null || d === null || d === 0n ? null : makeRat(n, d);
    }
    if (typeof value === "object" && value !== null && "numerator" in value && "denominator" in value) {
        const n = parseBigIntPart(value.numerator);
        const d = parseBigIntPart(value.denominator);
        if (n === null || d === null || d === 0n) return null;
        return makeRat(n, d);
    }
    return null;
}

function ratToDecimal(value: RationalInput): number {
    if (typeof value === "number") return value;
    if (value instanceof Fraction) return value.toDecimal();
    if (typeof value === "object" && value !== null && "numerator" in value && "denominator" in value) {
        return Number(value.numerator) / Number(value.denominator);
    }
    return Number.NaN;
}

function formatRat(rat: BigRat): ExactRational {
    return { numerator: rat.n.toString(), denominator: rat.d.toString() };
}

/** Matches Rust `numeric_order` in `clock-generator-core/crates/core/src/execution/loss.rs` */
function splitNumericId(id: string): [string, bigint] | null {
    const idx = id.indexOf(":");
    if (idx < 0) return null;
    const tail = id.slice(idx + 1);
    if (!/^\d+$/.test(tail)) return null;
    return [id.slice(0, idx + 1), BigInt(tail)];
}

function numericOrder(a: string, b: string): number {
    const x = splitNumericId(a), y = splitNumericId(b);
    if (x !== null && y !== null) {
        if (x[0] !== y[0]) return x[0] < y[0] ? -1 : 1;
        return x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0;
    }
    return a < b ? -1 : a > b ? 1 : 0;
}

function codeUnitOrder(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

/** Matches Rust `product_of` in `loss.rs:545-547` */
function formatProduct(items: Iterable<ItemRef>): string {
    const out: string[] = [];
    for (const item of items) {
        out.push(item.quality === "normal" ? item.name : `${item.name}@${item.quality}`);
    }
    return out.join(",");
}

/** Matches `membersOf` in `shared-lane-trial.ts:106` (exact flow order, never sorted) */
function membersOfLayout(layout: SharedLaneLayout, copy: number): CopyLaneMembersRow[] {
    return layout.rows
        .filter(row => row.copies > 1)
        .map(row => ({
            lane: `${row.belt_id}/${row.lane}`,
            takers: row.takers.filter(taker => taker.copy === copy - 1).map(taker => taker.inserter_id),
        }));
}

function sameStringSequence(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return false;
    }
    return true;
}

function canonicalWindowsString(windows: SerializableClockWindows): string {
    const keys = Object.keys(windows).sort(codeUnitOrder);
    return JSON.stringify(keys.map(k => [k, windows[k].map(r => [r.start, r.end])]));
}

function sameWindowCycle(a: WindowCycle, b: WindowCycle): boolean {
    if (typeof a === "number" && typeof b === "number") return a === b;
    if (typeof a === "object" && typeof b === "object") {
        return a.numerator === b.numerator && a.denominator === b.denominator;
    }
    return false;
}

interface OutputArmInfo {
    readonly id: string;
    readonly source: string;
    readonly sink: string;
    readonly product: string;
    readonly never_refuses: boolean;
}

interface StaticBranch {
    readonly name: string;
    readonly arms: readonly OutputArmInfo[];
}

function extractOutputArms(planned: Config): OutputArmInfo[] {
    const registry = createEntityRegistryFromConfig(planned);
    const armSet = outputArmsOf(planned, registry);
    return registry.getAll()
        .filter(Entity.isInserter)
        .filter((ins: Inserter) => armSet.has(ins.entity_id.id))
        .map((ins: Inserter): OutputArmInfo => {
            const sinkEntity = registry.getEntityById(ins.sink.entity_id);
            return {
                id: ins.entity_id.id,
                source: ins.source.entity_id.id,
                sink: ins.sink.entity_id.id,
                product: formatProduct(ins.filtered_items),
                never_refuses: sinkEntity !== null && Entity.isChest(sinkEntity) && !Chest.isFinite(sinkEntity),
            };
        });
}

function staticBranchesOf(allOutputs: readonly OutputArmInfo[]): StaticBranch[] {
    if (allOutputs.length > 0 && allOutputs.every(arm => arm.never_refuses)) {
        const grouped = new Map<string, OutputArmInfo[]>();
        for (const arm of allOutputs) {
            const list = grouped.get(arm.source);
            if (list !== undefined) list.push(arm);
            else grouped.set(arm.source, [arm]);
        }
        return [...grouped.entries()]
            .sort(([a], [b]) => numericOrder(a, b))
            .map(([name, arms]) => ({ name, arms }));
    }
    return [{ name: "output", arms: [...allOutputs] }];
}

function baseRow(overrides: Partial<TerminalCoverageRow> & Pick<TerminalCoverageRow, "kind" | "status" | "reasons">): TerminalCoverageRow {
    const row: TerminalCoverageRow = {
        kind: overrides.kind,
        candidate: overrides.candidate ?? null,
        reading: overrides.reading ?? null,
        layout: overrides.layout ?? null,
        copies_run: overrides.copies_run ?? null,
        copy: overrides.copy ?? null,
        partial: overrides.partial ?? null,
        copy_membership_assumed: overrides.copy_membership_assumed ?? false,
        members: overrides.members ?? [],
        members_basis: overrides.members_basis ?? "none",
        outputs: overrides.outputs ?? [],
        branch: overrides.branch ?? null,
        sink: overrides.sink ?? null,
        product: overrides.product ?? null,
        arms: overrides.arms ?? [],
        requested_share_exact: overrides.requested_share_exact ?? null,
        requested_per_bin_exact: overrides.requested_per_bin_exact ?? null,
        requested_share: overrides.requested_share ?? null,
        requested_per_bin: overrides.requested_per_bin ?? null,
        requested_expected_per_bin: overrides.requested_expected_per_bin ?? null,
        judged_share: overrides.judged_share ?? null,
        judged_per_bin: overrides.judged_per_bin ?? null,
        judged_expected_per_bin: overrides.judged_expected_per_bin ?? null,
        recovers: overrides.recovers ?? null,
        evidence: overrides.evidence ?? null,
        status: overrides.status,
        reasons: uniqueReasons(overrides.reasons),
        ...(overrides.error !== undefined && { error: overrides.error }),
    };
    return row;
}

interface StaticPartSpec {
    readonly branch: string;
    readonly sink: string;
    readonly product: string;
    readonly arms: readonly string[];
}

function groupStaticParts(branches: readonly StaticBranch[], heldIds: ReadonlySet<string>): {
    parts: StaticPartSpec[];
    absent_branches: string[];
} {
    const parts: StaticPartSpec[] = [];
    const absent_branches: string[] = [];
    for (const branch of branches) {
        const here = branch.arms.filter(a => heldIds.has(a.id));
        if (here.length === 0) {
            absent_branches.push(branch.name);
            continue;
        }
        const byKey = new Map<string, { sink: string; product: string; arms: string[] }>();
        for (const arm of here) {
            const key = `${arm.sink}\0${arm.product}`;
            const existing = byKey.get(key);
            if (existing !== undefined) existing.arms.push(arm.id);
            else byKey.set(key, { sink: arm.sink, product: arm.product, arms: [arm.id] });
        }
        const branchParts = [...byKey.values()]
            .map(entry => ({
                branch: branch.name,
                sink: entry.sink,
                product: entry.product,
                arms: [...entry.arms].sort(numericOrder),
            }))
            .sort((x, y) => numericOrder(x.sink, y.sink) || codeUnitOrder(x.product, y.product));
        parts.push(...branchParts);
    }
    return { parts, absent_branches };
}

/** Build a `FrozenCandidatePlan` from an `OutputCyclePlan` with zero simulator ticks. */
export function frozenPlanFromOutputCyclePlan(
    plan: Pick<OutputCyclePlan, "entity_transfer_map" | "fluid_per_cycle">,
    recipe_lcm: number,
    expected_output_items: number,
    supplied_target?: boolean,
): FrozenCandidatePlan {
    const transfers: FrozenPlanTransfer[] = [];
    for (const [id, entry] of plan.entity_transfer_map.entries()) {
        transfers.push({ entity: id.id, total: entry.total_transfer_count, stack: entry.stack_size });
    }
    return {
        transfers,
        recipe_lcm,
        ...(plan.fluid_per_cycle !== undefined && { fluid_per_cycle: plan.fluid_per_cycle }),
        expected_output_items,
        ...(supplied_target !== undefined && { supplied_target }),
    };
}

/**
 * Planning-time read (zero simulator ticks): enumerates every copy, its exact flow-ordered shared-lane takers,
 * `copy_membership_assumed`, held output arms, and static terminal-part structure. Every row stays `unknown` with
 * `awaiting_recovery` (never `covered` or `not_covered`). Total: never throws.
 */
export function terminalCoverageOf(
    given: Config,
    preStripped?: Config,
    expansion_limit: number = DEFAULT_EXPANSION_LIMIT,
): TerminalCoveragePreflight {
    try {
        const planned = preStripped ?? withoutOutsideSupply(given);
        const copies = planned.setpoint.copies;
        const whole = Math.floor(copies);
        const copyCount = Math.ceil(copies);

        if (!Number.isSafeInteger(copyCount) || copyCount < 1 || copyCount > expansion_limit) {
            return {
                status: "computed",
                phase: "planning",
                copies: cleanNumber(copies) ?? 0,
                candidate: null,
                rows: [baseRow({
                    kind: "unresolved",
                    status: "unknown",
                    reasons: ["unexpanded_copies", "awaiting_recovery"],
                })],
            };
        }

        let runs: ReturnType<typeof sharedLaneRunsOf>;
        try {
            runs = sharedLaneRunsOf(planned, undefined, laneFeedersOfConfig(given));
        } catch (error) {
            return {
                status: "computed",
                phase: "planning",
                copies: cleanNumber(copies) ?? 0,
                candidate: null,
                rows: [baseRow({
                    kind: "unresolved",
                    status: "unknown",
                    reasons: ["layout_failed", "awaiting_recovery"],
                    error: errorOf(error),
                })],
            };
        }

        const totalLayouts = runs.readings.reduce((sum, r) => sum + r.layouts.length, 0);
        if (
            (runs.lanes.length > 0 && copyCount * runs.lanes.length > expansion_limit)
            || (totalLayouts > 0 && totalLayouts * copyCount > expansion_limit)
        ) {
            return {
                status: "computed",
                phase: "planning",
                copies: cleanNumber(copies) ?? 0,
                candidate: null,
                rows: [baseRow({
                    kind: "unresolved",
                    status: "unknown",
                    reasons: ["unexpanded_copies", "awaiting_recovery"],
                })],
            };
        }

        const isFluid = isFluidSetpoint(planned);
        const allOutputs = isFluid ? [] : extractOutputArms(planned);
        const branches = isFluid ? [] : staticBranchesOf(allOutputs);
        const rows: TerminalCoverageRow[] = [];

        if (!runs.lanes.some(lane => lane.shared)) {
            for (let copy = 1; copy <= copyCount; copy++) {
                const partial = copy > whole;
                if (partial) {
                    rows.push(baseRow({
                        kind: "copy",
                        copy,
                        partial: true,
                        status: "unknown",
                        reasons: ["no_shared_lanes", "awaiting_recovery"],
                    }));
                    continue;
                }
                if (isFluid) {
                    rows.push(baseRow({
                        kind: "copy",
                        copy,
                        partial: false,
                        status: "unknown",
                        reasons: ["no_shared_lanes", "fluid_output_indeterminate", "awaiting_recovery"],
                    }));
                    continue;
                }
                if (allOutputs.length === 0) {
                    rows.push(baseRow({
                        kind: "copy",
                        copy,
                        partial: false,
                        status: "unknown",
                        reasons: ["no_shared_lanes", "missing_group", "awaiting_recovery"],
                    }));
                    continue;
                }
                const heldIds = new Set(allOutputs.map(a => a.id));
                const sortedOutputs = [...heldIds].sort(numericOrder);
                const { parts, absent_branches } = groupStaticParts(branches, heldIds);
                for (const part of parts) {
                    rows.push(baseRow({
                        kind: "part",
                        copy,
                        partial: false,
                        outputs: sortedOutputs,
                        branch: part.branch,
                        sink: part.sink,
                        product: part.product,
                        arms: part.arms,
                        status: "unknown",
                        reasons: ["no_shared_lanes", "awaiting_recovery"],
                    }));
                }
                for (const branch of absent_branches) {
                    rows.push(baseRow({
                        kind: "absent_branch",
                        copy,
                        partial: false,
                        outputs: sortedOutputs,
                        branch,
                        status: "unknown",
                        reasons: ["no_shared_lanes", "absent_branch", "awaiting_recovery"],
                    }));
                }
            }
            return { status: "computed", phase: "planning", copies: cleanNumber(copies) ?? 0, candidate: null, rows };
        }

        let copiesRun = 0;
        for (let r = 0; r < runs.readings.length; r++) {
            const { under, layouts } = runs.readings[r];
            for (let l = 0; l < layouts.length; l++) {
                copiesRun++;
                const layout = layouts[l];
                const assumed = copyMembershipAssumed(under, layout);
                for (let copy = 1; copy <= copyCount; copy++) {
                    const partial = copy > whole;
                    const members = membersOfLayout(layout, copy);
                    const membersBasis = members.length === 0 ? "none" : assumed ? "modelled_only" : "positioned";
                    const holds = copy === 1 ? "whole" : layout.copies.later[copy - 2];
                    const heldArms = isFluid
                        ? []
                        : holds === "whole" || holds === undefined
                            ? allOutputs
                            : allOutputs.filter(a => holds.has(a.id));
                    const heldIds = new Set(heldArms.map(a => a.id));
                    const sortedOutputs = [...heldIds].sort(numericOrder);
                    const staticReasons: TerminalCoverageReason[] = [
                        ...(assumed ? ["copy_membership_assumed" as const] : []),
                        "awaiting_recovery",
                    ];

                    if (isFluid) {
                        rows.push(baseRow({
                            kind: "copy",
                            reading: r,
                            layout: l,
                            copies_run: copiesRun,
                            copy,
                            partial,
                            copy_membership_assumed: assumed,
                            members,
                            members_basis: membersBasis,
                            outputs: sortedOutputs,
                            status: "unknown",
                            reasons: [...(assumed ? ["copy_membership_assumed" as const] : []), "fluid_output_indeterminate", "awaiting_recovery"],
                        }));
                        continue;
                    }
                    if (heldArms.length === 0) {
                        rows.push(baseRow({
                            kind: "copy",
                            reading: r,
                            layout: l,
                            copies_run: copiesRun,
                            copy,
                            partial,
                            copy_membership_assumed: assumed,
                            members,
                            members_basis: membersBasis,
                            outputs: [],
                            status: "unknown",
                            reasons: [...(assumed ? ["copy_membership_assumed" as const] : []), "missing_group", "awaiting_recovery"],
                        }));
                        continue;
                    }

                    const { parts, absent_branches } = groupStaticParts(branches, heldIds);
                    for (const part of parts) {
                        rows.push(baseRow({
                            kind: "part",
                            reading: r,
                            layout: l,
                            copies_run: copiesRun,
                            copy,
                            partial,
                            copy_membership_assumed: assumed,
                            members,
                            members_basis: membersBasis,
                            outputs: sortedOutputs,
                            branch: part.branch,
                            sink: part.sink,
                            product: part.product,
                            arms: part.arms,
                            status: "unknown",
                            reasons: staticReasons,
                        }));
                    }
                    for (const branch of absent_branches) {
                        rows.push(baseRow({
                            kind: "absent_branch",
                            reading: r,
                            layout: l,
                            copies_run: copiesRun,
                            copy,
                            partial,
                            copy_membership_assumed: assumed,
                            members,
                            members_basis: membersBasis,
                            outputs: sortedOutputs,
                            branch,
                            status: "unknown",
                            reasons: [...(assumed ? ["copy_membership_assumed" as const] : []), "absent_branch", "awaiting_recovery"],
                        }));
                    }
                }
            }
        }

        return { status: "computed", phase: "planning", copies: cleanNumber(copies) ?? 0, candidate: null, rows };
    } catch (error) {
        return { status: "not_computed", reason: "internal_error", error: errorOf(error) };
    }
}

interface ComputedBranch {
    readonly name: string;
    readonly member_ids: readonly string[];
    readonly target_f64: number;
    readonly target_exact: BigRat;
}

interface ComputedPartPlan {
    readonly branch: string;
    readonly sink: string;
    readonly product: string;
    readonly arms: readonly string[];
    readonly requested_share_exact: ExactRational;
    readonly requested_per_bin_exact: ExactRational;
    readonly requested_share: number;
    readonly requested_per_bin: number;
}

interface ComputedCopyPlan {
    readonly parts: readonly ComputedPartPlan[];
    readonly absent_branches: readonly string[];
    readonly requested_expected_per_bin: number;
    readonly outputs: readonly string[];
}

function extractTransfers(plan: FrozenCandidatePlan): readonly FrozenPlanTransfer[] | null {
    if (plan.transfers !== undefined) return plan.transfers;
    if (plan.output_cycle_plan !== undefined) {
        const list: FrozenPlanTransfer[] = [];
        for (const [id, entry] of plan.output_cycle_plan.entity_transfer_map.entries()) {
            list.push({ entity: id.id, total: entry.total_transfer_count, stack: entry.stack_size });
        }
        return list;
    }
    return null;
}

function lastTransferOf(transfers: readonly FrozenPlanTransfer[], entityId: string): FrozenPlanTransfer | undefined {
    for (let i = transfers.length - 1; i >= 0; i--) {
        if (transfers[i].entity === entityId) return transfers[i];
    }
    return undefined;
}

function computeBranches(
    allOutputs: readonly OutputArmInfo[],
    transfers: readonly FrozenPlanTransfer[],
    recipeLcm: number,
    recipeLcmRat: BigRat,
    expectedItems: number,
    expectedItemsRat: BigRat,
    recoveryBinW: number,
): ComputedBranch[] | "indeterminate_share" {
    const wRat = makeRat(BigInt(recoveryBinW), 1n)!;
    const armTransfers = new Map<string, FrozenPlanTransfer>();
    for (const arm of allOutputs) {
        const found = lastTransferOf(transfers, arm.id);
        if (found !== undefined) armTransfers.set(arm.id, found);
    }

    const neverBlocking = allOutputs.length > 0
        && allOutputs.every(arm => arm.never_refuses && armTransfers.has(arm.id));

    if (!neverBlocking) {
        return [{
            name: "output",
            member_ids: allOutputs.map(a => a.id),
            target_f64: expectedItems * recoveryBinW,
            target_exact: mulRat(expectedItemsRat, wRat),
        }];
    }

    interface Acc {
        source: string;
        ids: string[];
        p_f64: number;
        p_exact: BigRat;
    }
    const grouped: Acc[] = [];
    for (const arm of allOutputs) {
        const t = armTransfers.get(arm.id)!;
        const totalDec = ratToDecimal(t.total);
        const totalRat = parseBigRat(t.total);
        const stackRat = parseBigRat(t.stack);
        if (!Number.isFinite(totalDec) || !Number.isFinite(t.stack) || totalRat === null || stackRat === null) {
            return "indeterminate_share";
        }
        // Matches loss.rs:540: t.total.to_decimal() * t.stack * plan.recipe_lcm
        const shareF64 = totalDec * t.stack * recipeLcm;
        const shareRat = mulRat(mulRat(totalRat, stackRat), recipeLcmRat);
        const existing = grouped.find(g => g.source === arm.source);
        if (existing !== undefined) {
            existing.ids.push(arm.id);
            existing.p_f64 += shareF64;
            existing.p_exact = addRat(existing.p_exact, shareRat);
        } else {
            grouped.push({ source: arm.source, ids: [arm.id], p_f64: shareF64, p_exact: shareRat });
        }
    }
    grouped.sort((x, y) => numericOrder(x.source, y.source));

    // Matches loss.rs:1099-1105
    const totalP = grouped.reduce((sum, br) => sum + br.p_f64, 0);
    const totalPRat = grouped.reduce((sum, br) => addRat(sum, br.p_exact), ZERO_RAT);
    const scale = totalP > 0 && Math.abs(totalP - expectedItems) >= BRANCH_SCALE_EPSILON;
    const out: ComputedBranch[] = [];
    for (const br of grouped) {
        const bF64 = (scale ? (br.p_f64 * expectedItems) / totalP : br.p_f64) * recoveryBinW;
        let bExact: BigRat;
        if (scale) {
            const scaled = divRat(mulRat(br.p_exact, expectedItemsRat), totalPRat);
            if (scaled === null) return "indeterminate_share";
            bExact = mulRat(scaled, wRat);
        } else {
            bExact = br.p_exact;
            bExact = mulRat(bExact, wRat);
        }
        if (!Number.isFinite(bF64)) return "indeterminate_share";
        out.push({ name: br.source, member_ids: br.ids, target_f64: bF64, target_exact: bExact });
    }
    return out;
}

/** Matches `part_copy_plan` in `loss.rs:742-798` plus exact BigInt rational shares */
function computePartCopyPlan(
    branches: readonly ComputedBranch[],
    armMap: ReadonlyMap<string, OutputArmInfo>,
    transfers: readonly FrozenPlanTransfer[],
    recipeLcm: number,
    recipeLcmRat: BigRat,
    heldIds: ReadonlySet<string>,
): ComputedCopyPlan | "indeterminate_share" | "no_scorable_output" {
    const armWeight = (id: string): { f64: number; exact: BigRat } | null => {
        const t = lastTransferOf(transfers, id);
        if (t === undefined) return null;
        const totalDec = ratToDecimal(t.total);
        const totalRat = parseBigRat(t.total);
        const stackRat = parseBigRat(t.stack);
        if (!Number.isFinite(totalDec) || !Number.isFinite(t.stack) || totalRat === null || stackRat === null) return null;
        // Matches loss.rs:551 & 743: (t.total.to_decimal() * plan.recipe_lcm) * t.stack
        const hands = totalDec * recipeLcm;
        const f64 = hands * t.stack;
        if (!Number.isFinite(f64)) return null;
        const exact = mulRat(mulRat(totalRat, recipeLcmRat), stackRat);
        return { f64, exact };
    };

    const parts: ComputedPartPlan[] = [];
    const absent_branches: string[] = [];
    let heldAny = false;

    for (const branch of branches) {
        const here: OutputArmInfo[] = [];
        for (const id of branch.member_ids) {
            if (!heldIds.has(id)) continue;
            const info = armMap.get(id);
            if (info !== undefined) here.push(info);
        }
        if (here.length === 0) {
            absent_branches.push(branch.name);
            continue;
        }
        heldAny = true;

        // Whole branch denominator in full-branch member order (loss.rs:756-760)
        let wholeF64 = 0;
        let wholeExact = ZERO_RAT;
        for (const id of branch.member_ids) {
            const w = armWeight(id);
            if (w === null) return "indeterminate_share";
            wholeF64 += w.f64;
            wholeExact = addRat(wholeExact, w.exact);
        }
        if (!(wholeF64 > 0 && Number.isFinite(wholeF64)) || wholeExact.n <= 0n) {
            return "indeterminate_share";
        }

        // Accumulate held parts in held-branch-member order BEFORE presentation sorting (loss.rs:762-776)
        const acc: { sink: string; product: string; arms: string[]; carriedF64: number; carriedExact: BigRat }[] = [];
        for (const arm of here) {
            const w = armWeight(arm.id);
            if (w === null) return "indeterminate_share";
            const existing = acc.find(p => p.sink === arm.sink && p.product === arm.product);
            if (existing !== undefined) {
                existing.arms.push(arm.id);
                existing.carriedF64 += w.f64;
                existing.carriedExact = addRat(existing.carriedExact, w.exact);
            } else {
                acc.push({ sink: arm.sink, product: arm.product, arms: [arm.id], carriedF64: w.f64, carriedExact: w.exact });
            }
        }

        const branchParts: ComputedPartPlan[] = [];
        for (const entry of acc) {
            // Matches loss.rs:782-783: share = carried / whole; per_bin = (rate.share * carried) / whole
            const reqShareF64 = entry.carriedF64 / wholeF64;
            const reqPerBinF64 = (branch.target_f64 * entry.carriedF64) / wholeF64;
            if (!Number.isFinite(reqShareF64) || !Number.isFinite(reqPerBinF64)) return "indeterminate_share";
            if (!(reqShareF64 > 0) || entry.carriedExact.n <= 0n) continue; // loss.rs:786
            const shareExact = divRat(entry.carriedExact, wholeExact);
            const perBinExact = divRat(mulRat(branch.target_exact, entry.carriedExact), wholeExact);
            if (shareExact === null || perBinExact === null) return "indeterminate_share";
            branchParts.push({
                branch: branch.name,
                sink: entry.sink,
                product: entry.product,
                arms: [...entry.arms].sort(numericOrder),
                requested_share_exact: formatRat(shareExact),
                requested_per_bin_exact: formatRat(perBinExact),
                requested_share: cleanNumber(reqShareF64)!,
                requested_per_bin: cleanNumber(reqPerBinF64)!,
            });
        }

        branchParts.sort((x, y) => numericOrder(x.sink, y.sink) || codeUnitOrder(x.product, y.product));
        parts.push(...branchParts);
    }

    if (!heldAny || parts.length === 0) {
        return "no_scorable_output";
    }
    // Matches loss.rs:1173: ordered sum in post-sort part order
    const expectedPerBin = parts.reduce((sum, part) => sum + part.requested_per_bin, 0);
    if (!Number.isFinite(expectedPerBin)) return "indeterminate_share";
    return {
        parts,
        absent_branches,
        requested_expected_per_bin: cleanNumber(expectedPerBin)!,
        outputs: [...heldIds].sort(numericOrder),
    };
}

function isValidEvidenceRef(ev: unknown): ev is TerminalCoverageEvidenceRef {
    if (ev === null || typeof ev !== "object") return false;
    const rec = ev as Record<string, unknown>;
    return typeof rec.copies_run === "number" && Number.isSafeInteger(rec.copies_run) && rec.copies_run >= 1
        && typeof rec.loss === "string" && rec.loss.length > 0
        && typeof rec.plan_index === "number" && Number.isSafeInteger(rec.plan_index) && rec.plan_index >= 0
        && typeof rec.proven === "boolean";
}

function resolvePreflightInput(input: TerminalCoveragePreflightInput): TerminalCoveragePreflight | null {
    if (input === null || input === undefined) return null;
    if (typeof input === "object" && "terminal_coverage" in input) {
        return input.terminal_coverage;
    }
    return input;
}

/**
 * Candidate-evidence read (zero simulator ticks): joins published FIO-6 and fio-7d candidate evidence against the
 * candidate's frozen pre-loss plan and exact flow-ordered shared-lane layout. Pure and total: never throws, never
 * mutates inputs, never calls the simulator.
 */
export function checkTerminalCoverage(
    preflight: TerminalCoveragePreflightInput,
    candidateEvidence: TerminalCoverageCandidateEvidence,
): TerminalCoverageResult {
    try {
        const pf = resolvePreflightInput(preflight);
        if (pf !== null && pf.status === "not_computed") {
            return {
                status: "computed",
                phase: "candidate",
                copies: 0,
                candidate: null,
                rows: [baseRow({
                    kind: "unresolved",
                    status: "unknown",
                    reasons: ["not_computed", pf.reason],
                    ...(pf.error !== undefined && { error: pf.error }),
                })],
            };
        }

        const globalGuards: TerminalCoverageReason[] = [];

        // 1. Validate candidate identity
        const scopeValid = VALID_SCOPES.has(candidateEvidence.scope);
        const clockIdValid = typeof candidateEvidence.clock_id === "string" && candidateEvidence.clock_id.length > 0;
        const makerValid = typeof candidateEvidence.maker === "string" && candidateEvidence.maker.length > 0;
        if (!scopeValid || !clockIdValid || !makerValid) {
            globalGuards.push("candidate_identity_mismatch");
        }
        if (candidateEvidence.expected_identity !== undefined) {
            const exp = candidateEvidence.expected_identity;
            if (
                (exp.scope !== undefined && exp.scope !== candidateEvidence.scope)
                || (exp.clock_id !== undefined && exp.clock_id !== candidateEvidence.clock_id)
                || (exp.maker !== undefined && exp.maker !== candidateEvidence.maker)
                || (exp.window_cycle !== undefined && !sameWindowCycle(exp.window_cycle, candidateEvidence.window_cycle))
                || (exp.clock_windows !== undefined && canonicalWindowsString(exp.clock_windows) !== canonicalWindowsString(candidateEvidence.clock_windows))
            ) {
                globalGuards.push("candidate_identity_mismatch");
            }
        }

        // 2. Scope & lane_check_events resolution
        let activeLaneRows: readonly CheckedLaneRow[] | null | undefined = candidateEvidence.checked_lanes;
        let scopedEventHash: string | undefined = candidateEvidence.judged_config_sha256;
        let scopedEventUnavailable: JudgedConfigUnavailable | undefined = candidateEvidence.judged_config_unavailable;

        if (candidateEvidence.lane_check_events !== undefined && candidateEvidence.lane_check_events.length > 0) {
            let matching = candidateEvidence.lane_check_events.filter(
                e => e.scope === candidateEvidence.scope && e.clock_id === candidateEvidence.clock_id && e.maker === candidateEvidence.maker,
            );
            if (matching.length > 1 && scopedEventHash !== undefined) {
                const byHash = matching.filter(
                    e => typeof e.judged_config_sha256 === "string" && e.judged_config_sha256.toLowerCase() === scopedEventHash!.toLowerCase(),
                );
                if (byHash.length > 0) matching = byHash;
            }
            if (matching.length === 0) {
                globalGuards.push("lane_scope_conflict");
            } else {
                const hashes = new Set(matching.map(m => m.judged_config_sha256 ?? ""));
                if (matching.length > 1 && hashes.size > 1) {
                    globalGuards.push("lane_scope_conflict", "conflicting_judged_config_hash");
                }
                const chosen = matching[0];
                if (activeLaneRows === undefined || activeLaneRows === null) {
                    activeLaneRows = chosen.rows;
                }
                if (scopedEventHash === undefined && chosen.judged_config_sha256 !== undefined) {
                    scopedEventHash = chosen.judged_config_sha256;
                }
                if (scopedEventUnavailable === undefined && chosen.judged_config_unavailable !== undefined) {
                    scopedEventUnavailable = chosen.judged_config_unavailable;
                }
                if (chosen.judged_config_sha256 !== undefined && scopedEventHash !== undefined && chosen.judged_config_sha256 !== scopedEventHash) {
                    globalGuards.push("lane_scope_conflict", "conflicting_judged_config_hash");
                }
            }
        }

        // 3. Rebuild obligations from the actual judged config
        const feeders = candidateEvidence.feeders ?? laneFeedersOfConfig(candidateEvidence.config);
        const planned = withoutOutsideSupply(candidateEvidence.config);
        const copies = planned.setpoint.copies;
        const whole = Math.floor(copies);
        const copyCount = Math.ceil(copies);

        // 4. Compute expected judged_config_sha256 and validate hashes across candidate + lane rows
        const expectedHashResult = judgedConfigHashOf({
            config: planned,
            windows: candidateEvidence.clock_windows,
            window_cycle: candidateEvidence.window_cycle,
            feeders,
        });
        const laneRowsList = activeLaneRows ?? [];
        const laneRowByKey = new Map<string, CheckedLaneRow>();
        let duplicateLaneRow = false;
        for (const row of laneRowsList) {
            const key = `${row.belt_id}/${row.lane}`;
            if (laneRowByKey.has(key)) duplicateLaneRow = true;
            else laneRowByKey.set(key, row);
        }
        if (duplicateLaneRow) {
            globalGuards.push("duplicate_lane");
        }

        const observedHashes = new Set<string>();
        let observedUnavailable: JudgedConfigUnavailable | null = null;
        let hashMissingOrMalformed = false;

        if ("judged_config_unavailable" in expectedHashResult && expectedHashResult.judged_config_unavailable !== undefined) {
            observedUnavailable = expectedHashResult.judged_config_unavailable;
            globalGuards.push("judged_config_unavailable");
        }
        if (scopedEventUnavailable !== undefined) {
            observedUnavailable = scopedEventUnavailable;
            globalGuards.push("judged_config_unavailable");
        }
        if (scopedEventHash !== undefined) {
            if (SHA256_RE.test(scopedEventHash)) observedHashes.add(scopedEventHash.toLowerCase());
            else hashMissingOrMalformed = true;
        }
        for (const row of laneRowsList) {
            if (row.judged_config_unavailable !== undefined) {
                observedUnavailable = row.judged_config_unavailable;
                globalGuards.push("judged_config_unavailable");
            } else if (typeof row.judged_config_sha256 === "string" && SHA256_RE.test(row.judged_config_sha256)) {
                observedHashes.add(row.judged_config_sha256.toLowerCase());
            } else {
                hashMissingOrMalformed = true;
            }
        }
        if (observedHashes.size === 0 && observedUnavailable === null) {
            hashMissingOrMalformed = true;
        }
        if (hashMissingOrMalformed && observedUnavailable === null) {
            globalGuards.push("missing_judged_config_hash");
        } else if (hashMissingOrMalformed) {
            globalGuards.push("missing_judged_config_hash");
        }
        if (observedHashes.size > 1) {
            globalGuards.push("conflicting_judged_config_hash");
        } else if (
            observedHashes.size === 1
            && "judged_config_sha256" in expectedHashResult
            && expectedHashResult.judged_config_sha256 !== undefined
            && !observedHashes.has(expectedHashResult.judged_config_sha256.toLowerCase())
        ) {
            globalGuards.push("conflicting_judged_config_hash");
        }

        // 5. Window cycle and recovery bin factor W
        const wTicks = windowCycleTicks(candidateEvidence.window_cycle);
        let recoveryBinW: number | null = null;
        if (!Number.isFinite(wTicks) || wTicks <= 0) {
            globalGuards.push("unresolved_recovery_bin");
        } else if (Number.isInteger(wTicks)) {
            recoveryBinW = 1;
        } else {
            const exact = typeof candidateEvidence.window_cycle === "number" ? undefined : candidateEvidence.window_cycle;
            const sub = subtickClockForWindowCycle(wTicks, exact);
            if (sub === null) {
                globalGuards.push("unresolved_recovery_bin");
            } else {
                recoveryBinW = sub.scale;
            }
        }

        // 6. Candidate target E and frozen plan validation
        const plan = candidateEvidence.plan;
        const isFluid = (plan.fluid_per_cycle !== undefined && plan.fluid_per_cycle !== null)
            || plan.output_cycle_plan?.fluid_per_cycle !== undefined
            || isFluidSetpoint(planned);
        const expectedOutputItems = plan.expected_output_items;
        const expectedOutputRat = parseBigRat(expectedOutputItems);
        const recipeLcm = plan.recipe_lcm;
        const recipeLcmRat = parseBigRat(recipeLcm);
        const transfers = extractTransfers(plan);

        const allOutputs = isFluid ? [] : extractOutputArms(planned);
        const armMap = new Map(allOutputs.map(a => [a.id, a] as const));
        const outputArmSet = new Set(allOutputs.map(a => a.id));

        const planGuards: TerminalCoverageReason[] = [];
        if (isFluid) {
            planGuards.push("indeterminate_share");
        } else {
            if (!Number.isFinite(expectedOutputItems) || expectedOutputItems <= 0 || expectedOutputRat === null) {
                planGuards.push("unresolved_target");
            }
            if (!Number.isFinite(recipeLcm) || recipeLcm <= 0 || recipeLcmRat === null || transfers === null) {
                planGuards.push("unresolved_target");
            } else if (!plan.supplied_target) {
                // Verify E against total_expected_output (plan.rs:233-250)
                let sum = 0;
                for (const t of transfers) {
                    if (outputArmSet.has(t.entity)) {
                        sum += ratToDecimal(t.total) * t.stack * recipeLcm;
                    }
                }
                const rounded = Math.round(sum);
                if (!Number.isFinite(rounded) || rounded <= 0 || expectedOutputItems !== rounded) {
                    planGuards.push("unresolved_target");
                }
            }
        }

        let computedBranches: ComputedBranch[] | null = null;
        if (!isFluid && planGuards.length === 0 && recoveryBinW !== null && transfers !== null && recipeLcmRat !== null && expectedOutputRat !== null) {
            const brResult = computeBranches(allOutputs, transfers, recipeLcm, recipeLcmRat, expectedOutputItems, expectedOutputRat, recoveryBinW);
            if (brResult === "indeterminate_share") planGuards.push("indeterminate_share");
            else computedBranches = brResult;
        }
        const staticBranches = isFluid ? [] : staticBranchesOf(allOutputs);

        const candidateContext: TerminalCoverageCandidateContext = {
            scope: candidateEvidence.scope,
            clock_id: candidateEvidence.clock_id,
            maker: candidateEvidence.maker,
            judged_config_sha256: observedHashes.size === 1 ? [...observedHashes][0] : null,
            judged_config_unavailable: observedUnavailable,
            window_cycle_ticks: cleanNumber(wTicks),
            recovery_bin_cycles: recoveryBinW,
            expected_output_items: cleanNumber(expectedOutputItems),
        };

        // 7. Expansion limit & sharedLaneRunsOf
        if (!Number.isSafeInteger(copyCount) || copyCount < 1 || copyCount > DEFAULT_EXPANSION_LIMIT) {
            return {
                status: "computed",
                phase: "candidate",
                copies: cleanNumber(copies) ?? 0,
                candidate: candidateContext,
                rows: [baseRow({
                    kind: "unresolved",
                    candidate: candidateContext,
                    status: "unknown",
                    reasons: [...globalGuards, ...planGuards, "unexpanded_copies"],
                })],
            };
        }

        let runs: ReturnType<typeof sharedLaneRunsOf>;
        try {
            runs = sharedLaneRunsOf(planned, undefined, feeders);
        } catch (error) {
            return {
                status: "computed",
                phase: "candidate",
                copies: cleanNumber(copies) ?? 0,
                candidate: candidateContext,
                rows: [baseRow({
                    kind: "unresolved",
                    candidate: candidateContext,
                    status: "unknown",
                    reasons: [...globalGuards, ...planGuards, "layout_failed"],
                    error: errorOf(error),
                })],
            };
        }

        const totalLayouts = runs.readings.reduce((sum, r) => sum + r.layouts.length, 0);
        if (
            (runs.lanes.length > 0 && copyCount * runs.lanes.length > DEFAULT_EXPANSION_LIMIT)
            || (totalLayouts > 0 && totalLayouts * copyCount > DEFAULT_EXPANSION_LIMIT)
        ) {
            return {
                status: "computed",
                phase: "candidate",
                copies: cleanNumber(copies) ?? 0,
                candidate: candidateContext,
                rows: [baseRow({
                    kind: "unresolved",
                    candidate: candidateContext,
                    status: "unknown",
                    reasons: [...globalGuards, ...planGuards, "unexpanded_copies"],
                })],
            };
        }

        const rows: TerminalCoverageRow[] = [];
        const onCopies = candidateEvidence.on_copies;

        if (!runs.lanes.some(lane => lane.shared)) {
            for (let copy = 1; copy <= copyCount; copy++) {
                const partial = copy > whole;
                rows.push(baseRow({
                    kind: "copy",
                    candidate: candidateContext,
                    copy,
                    partial,
                    status: "unknown",
                    reasons: [...globalGuards, ...planGuards, "no_shared_lanes", ...(onCopies == null ? ["missing_on_copies" as const] : [])],
                }));
            }
            return { status: "computed", phase: "candidate", copies: cleanNumber(copies) ?? 0, candidate: candidateContext, rows };
        }

        // 8. Index FIO-6 verdict evidence: copies_not_judged, copies_not_judged_reasons, partial_copies
        const verdictAssumed = onCopies?.copy_membership_assumed === true;
        const notJudgedReasonsByCopy = new Map<number, TerminalCoverageReason[]>();
        for (const entry of onCopies?.copies_not_judged_reasons ?? []) {
            const list = notJudgedReasonsByCopy.get(entry.copy) ?? [];
            list.push(entry.reason);
            notJudgedReasonsByCopy.set(entry.copy, list);
        }
        for (const copyNum of onCopies?.copies_not_judged ?? []) {
            if (!notJudgedReasonsByCopy.has(copyNum)) {
                notJudgedReasonsByCopy.set(copyNum, ["unexplained_not_judged"]);
            }
        }

        const partialEntries = onCopies?.partial_copies ?? [];
        const partialCountByCopy = new Map<number, number>();
        for (const pc of partialEntries) {
            partialCountByCopy.set(pc.copy, (partialCountByCopy.get(pc.copy) ?? 0) + 1);
        }

        // Bind valid partial_copies entries strictly to (copies_run, copy) without expanding to other runs
        const byRunAndCopy = new Map<string, PartialCopyVerdict[]>();
        const invalidEvidenceByCopy = new Map<number, PartialCopyVerdict[]>();
        const outOfRangeEntries: PartialCopyVerdict[] = [];

        for (const pc of partialEntries) {
            if (!isValidEvidenceRef(pc.evidence)) {
                const list = invalidEvidenceByCopy.get(pc.copy) ?? [];
                list.push(pc);
                invalidEvidenceByCopy.set(pc.copy, list);
                continue;
            }
            if (pc.evidence.copies_run < 1 || pc.evidence.copies_run > totalLayouts) {
                outOfRangeEntries.push(pc);
                continue;
            }
            const key = `${pc.evidence.copies_run}:${pc.copy}`;
            const list = byRunAndCopy.get(key) ?? [];
            list.push(pc);
            byRunAndCopy.set(key, list);
        }

        const consumedPartialEntries = new Set<PartialCopyVerdict>();

        // 9. Traverse sharedLaneRunsOf in exact recovery order
        let copiesRun = 0;
        for (let r = 0; r < runs.readings.length; r++) {
            const { under, layouts } = runs.readings[r];
            for (let l = 0; l < layouts.length; l++) {
                copiesRun++;
                const layout = layouts[l];
                const layoutAssumed = copyMembershipAssumed(under, layout);
                const sharedRows = layout.rows.filter(row => row.copies > 1);

                for (let copy = 1; copy <= copyCount; copy++) {
                    const partial = copy > whole;
                    const expectedMembers = membersOfLayout(layout, copy);
                    const assumed = layoutAssumed || verdictAssumed;
                    const membersBasis = expectedMembers.length === 0 ? "none" : assumed ? "modelled_only" : "positioned";

                    // Validate required shared-pickup lane rows for this layout & copy (keep unrelated rate_fits rows separate)
                    const laneGuards: TerminalCoverageReason[] = [];
                    let sawHolds = false;
                    let sawFailed = false;
                    for (const sRow of sharedRows) {
                        const laneKey = `${sRow.belt_id}/${sRow.lane}`;
                        const checkedRow = laneRowByKey.get(laneKey);
                        if (checkedRow === undefined) {
                            laneGuards.push("lane_row_missing");
                            continue;
                        }
                        if (checkedRow.status === "rate_fits") {
                            laneGuards.push("lane_row_rate_fits");
                            continue;
                        }
                        if (checkedRow.status === "not_checked") {
                            laneGuards.push("lane_row_not_checked");
                            continue;
                        }
                        if (checkedRow.status === "not_run") {
                            laneGuards.push("lane_row_not_run");
                            continue;
                        }
                        if (checkedRow.status === "holds") sawHolds = true;
                        else if (checkedRow.status === "failed") sawFailed = true;

                        if (checkedRow.provenance.run_kind !== "copies_lanes") {
                            laneGuards.push("lane_layout_mismatch");
                            continue;
                        }
                        const matchedLayout = checkedRow.layouts?.find(it => it.reading === r && it.layout_index === l);
                        if (matchedLayout === undefined) {
                            laneGuards.push("lane_layout_mismatch");
                            continue;
                        }
                        const copyMem = matchedLayout.members.find(m => m.copy === copy);
                        const expectedTakers = expectedMembers.find(m => m.lane === laneKey)?.takers ?? [];
                        if (copyMem === undefined || !sameStringSequence(copyMem.takers, expectedTakers)) {
                            laneGuards.push("lane_layout_mismatch");
                        }
                    }

                    const holds = copy === 1 ? "whole" : layout.copies.later[copy - 2];
                    const heldArms = isFluid
                        ? []
                        : holds === "whole" || holds === undefined
                            ? allOutputs
                            : allOutputs.filter(a => holds.has(a.id));
                    const heldIds = new Set(heldArms.map(a => a.id));
                    const sortedOutputs = [...heldIds].sort(numericOrder);
                    const isFullOutputCopy = !partial || (!isFluid && allOutputs.length > 0 && heldArms.length === allOutputs.length);

                    // Full copies & full-output partial copies stay unknown (no_per_part_evidence) per CEB ruling
                    if (isFullOutputCopy) {
                        const fullReasons: TerminalCoverageReason[] = [
                            ...globalGuards,
                            ...laneGuards,
                            ...(assumed ? ["copy_membership_assumed" as const] : []),
                            ...(notJudgedReasonsByCopy.get(copy) ?? []),
                            ...(onCopies == null ? ["missing_on_copies" as const] : []),
                            "no_per_part_evidence",
                        ];
                        if (isFluid) {
                            rows.push(baseRow({
                                kind: "copy",
                                candidate: candidateContext,
                                reading: r,
                                layout: l,
                                copies_run: copiesRun,
                                copy,
                                partial,
                                copy_membership_assumed: assumed,
                                members: expectedMembers,
                                members_basis: membersBasis,
                                outputs: [],
                                status: "unknown",
                                reasons: fullReasons,
                            }));
                        } else if (heldArms.length === 0) {
                            rows.push(baseRow({
                                kind: "copy",
                                candidate: candidateContext,
                                reading: r,
                                layout: l,
                                copies_run: copiesRun,
                                copy,
                                partial,
                                copy_membership_assumed: assumed,
                                members: expectedMembers,
                                members_basis: membersBasis,
                                outputs: [],
                                status: "unknown",
                                reasons: [...fullReasons, "missing_group"],
                            }));
                        } else {
                            const { parts, absent_branches } = groupStaticParts(staticBranches, heldIds);
                            for (const part of parts) {
                                rows.push(baseRow({
                                    kind: "part",
                                    candidate: candidateContext,
                                    reading: r,
                                    layout: l,
                                    copies_run: copiesRun,
                                    copy,
                                    partial,
                                    copy_membership_assumed: assumed,
                                    members: expectedMembers,
                                    members_basis: membersBasis,
                                    outputs: sortedOutputs,
                                    branch: part.branch,
                                    sink: part.sink,
                                    product: part.product,
                                    arms: part.arms,
                                    status: "unknown",
                                    reasons: fullReasons,
                                }));
                            }
                            for (const branch of absent_branches) {
                                rows.push(baseRow({
                                    kind: "absent_branch",
                                    candidate: candidateContext,
                                    reading: r,
                                    layout: l,
                                    copies_run: copiesRun,
                                    copy,
                                    partial,
                                    copy_membership_assumed: assumed,
                                    members: expectedMembers,
                                    members_basis: membersBasis,
                                    outputs: sortedOutputs,
                                    branch,
                                    status: "unknown",
                                    reasons: [...fullReasons, "absent_branch"],
                                }));
                            }
                        }
                        continue;
                    }

                    // Partial copy holding a proper subset of output inserters (or fluid)
                    const copyGuards: TerminalCoverageReason[] = [
                        ...globalGuards,
                        ...laneGuards,
                        ...planGuards,
                        ...(assumed ? ["copy_membership_assumed" as const] : []),
                        ...(notJudgedReasonsByCopy.get(copy) ?? []),
                    ];

                    if ((partialCountByCopy.get(copy) ?? 0) > 1) {
                        copyGuards.push("duplicate_copy");
                    }

                    // Locate matching FIO-6 PartialCopyVerdict for this exact (copiesRun, copy)
                    const runMatches = byRunAndCopy.get(`${copiesRun}:${copy}`) ?? [];
                    const invalidMatches = copiesRun === 1 ? (invalidEvidenceByCopy.get(copy) ?? []) : [];
                    for (const entry of runMatches) consumedPartialEntries.add(entry);
                    for (const entry of invalidMatches) consumedPartialEntries.add(entry);

                    const primaryVerdict: PartialCopyVerdict | undefined = runMatches[0] ?? invalidMatches[0];
                    if (runMatches.length === 0 && invalidMatches.length > 0) {
                        copyGuards.push("invalid_evidence");
                    }
                    if (onCopies == null) {
                        copyGuards.push("missing_on_copies");
                        if (sawHolds) copyGuards.push("lane_row_holds_without_recovery");
                        if (sawFailed) copyGuards.push("lane_row_failed_without_recovery");
                    } else if (primaryVerdict === undefined && (notJudgedReasonsByCopy.get(copy)?.length ?? 0) === 0) {
                        // No verdict for this copies_run (e.g. another layout had the deciding trial, or holds-only)
                        const hasOutOfRangeForCopy = outOfRangeEntries.some(e => e.copy === copy);
                        if (hasOutOfRangeForCopy) copyGuards.push("copies_run_out_of_range");
                        else copyGuards.push("awaiting_recovery");
                    }

                    // Fluid or empty held output arms -> copy row
                    if (isFluid || heldArms.length === 0) {
                        const rawEv = primaryVerdict !== undefined && isValidEvidenceRef(primaryVerdict.evidence) ? primaryVerdict.evidence : null;
                        rows.push(baseRow({
                            kind: "copy",
                            candidate: candidateContext,
                            reading: r,
                            layout: l,
                            copies_run: copiesRun,
                            copy,
                            partial,
                            copy_membership_assumed: assumed,
                            members: expectedMembers,
                            members_basis: membersBasis,
                            outputs: sortedOutputs,
                            recovers: primaryVerdict?.recovers ?? null,
                            evidence: rawEv,
                            status: "unknown",
                            reasons: [...copyGuards, ...(isFluid ? ["indeterminate_share" as const] : ["missing_group" as const])],
                        }));
                        continue;
                    }

                    // Compute requested parts & shares from frozen plan (when plan is resolved)
                    let computedPlan: ComputedCopyPlan | null = null;
                    if (computedBranches !== null && transfers !== null && recipeLcmRat !== null) {
                        const calc = computePartCopyPlan(computedBranches, armMap, transfers, recipeLcm, recipeLcmRat, heldIds);
                        if (calc === "indeterminate_share" || calc === "no_scorable_output") {
                            copyGuards.push(calc);
                        } else {
                            computedPlan = calc;
                        }
                    }

                    // Validate primaryVerdict's members, outputs, duplicates, and absent_branches
                    const rawEvidence = primaryVerdict !== undefined && isValidEvidenceRef(primaryVerdict.evidence)
                        ? {
                            copies_run: primaryVerdict.evidence.copies_run,
                            loss: primaryVerdict.evidence.loss,
                            plan_index: primaryVerdict.evidence.plan_index,
                            proven: primaryVerdict.evidence.proven,
                        }
                        : null;
                    const rawRecovers = primaryVerdict !== undefined && typeof primaryVerdict.recovers === "boolean"
                        ? primaryVerdict.recovers : null;

                    const judgedSharesMap = new Map<string, PartialCopyVerdict["judged_at"]["shares"][number]>();
                    const duplicatePartKeys = new Set<string>();
                    const unexpectedShares: PartialCopyVerdict["judged_at"]["shares"][number][] = [];
                    const judgedAbsentSet = new Set<string>();
                    const conflictingAbsentSet = new Set<string>();

                    if (primaryVerdict !== undefined) {
                        // Validate members exact sequence (never sort!)
                        const seenMemberLanes = new Set<string>();
                        let membersDuplicate = false;
                        for (const m of primaryVerdict.members) {
                            if (seenMemberLanes.has(m.lane)) membersDuplicate = true;
                            seenMemberLanes.add(m.lane);
                        }
                        if (membersDuplicate) {
                            copyGuards.push("duplicate_lane");
                        }
                        const memberMap = new Map(primaryVerdict.members.map(m => [m.lane, m.takers] as const));
                        const membersMatch = !membersDuplicate
                            && primaryVerdict.members.length === expectedMembers.length
                            && expectedMembers.every(exp => {
                                const got = memberMap.get(exp.lane);
                                return got !== undefined && sameStringSequence(got, exp.takers);
                            });
                        if (!membersMatch) {
                            copyGuards.push("members_mismatch");
                        }

                        // Validate outputs
                        if (!sameStringSequence(primaryVerdict.judged_at.outputs, sortedOutputs)) {
                            copyGuards.push("outputs_mismatch");
                        }

                        // Index judged shares & detect duplicate parts
                        for (const share of primaryVerdict.judged_at.shares) {
                            const key = `${share.branch}\0${share.sink}\0${share.product}`;
                            if (judgedSharesMap.has(key)) {
                                duplicatePartKeys.add(key);
                            } else {
                                judgedSharesMap.set(key, share);
                            }
                        }
                        if (duplicatePartKeys.size > 0) {
                            copyGuards.push("duplicate_part");
                        }

                        // Detect conflicting absent_branches
                        const shareBranches = new Set(primaryVerdict.judged_at.shares.map(s => s.branch));
                        for (const br of primaryVerdict.judged_at.absent_branches ?? []) {
                            judgedAbsentSet.add(br);
                            if (shareBranches.has(br)) conflictingAbsentSet.add(br);
                        }
                        if (conflictingAbsentSet.size > 0) {
                            copyGuards.push("conflicting_absent_branch");
                        }
                    }

                    // Build parts list (either computed or static fallback when plan was unresolved)
                    const fallbackStatic = computedPlan === null ? groupStaticParts(staticBranches, heldIds) : null;
                    const expectedPartKeys = new Set<string>();
                    const plannedPartCount = computedPlan !== null ? computedPlan.parts.length : fallbackStatic!.parts.length;

                    if (computedPlan !== null) {
                        for (const p of computedPlan.parts) expectedPartKeys.add(`${p.branch}\0${p.sink}\0${p.product}`);
                    } else {
                        for (const p of fallbackStatic!.parts) expectedPartKeys.add(`${p.branch}\0${p.sink}\0${p.product}`);
                    }

                    let hasMissingExpectedPart = false;
                    if (primaryVerdict !== undefined) {
                        for (const key of expectedPartKeys) {
                            if (!judgedSharesMap.has(key)) hasMissingExpectedPart = true;
                        }
                        for (const share of primaryVerdict.judged_at.shares) {
                            const key = `${share.branch}\0${share.sink}\0${share.product}`;
                            if (!expectedPartKeys.has(key)) unexpectedShares.push(share);
                        }
                    }
                    const groupingCorrupted = hasMissingExpectedPart || unexpectedShares.length > 0;
                    const copyGroupingGuards: TerminalCoverageReason[] = [
                        ...(hasMissingExpectedPart ? ["unmatched_obligation" as const] : []),
                        ...(unexpectedShares.length > 0 ? ["unexpected_evidence" as const] : []),
                    ];

                    if (plannedPartCount === 0) {
                        rows.push(baseRow({
                            kind: "copy",
                            candidate: candidateContext,
                            reading: r,
                            layout: l,
                            copies_run: copiesRun,
                            copy,
                            partial: true,
                            copy_membership_assumed: assumed,
                            members: expectedMembers,
                            members_basis: membersBasis,
                            outputs: sortedOutputs,
                            recovers: rawRecovers,
                            evidence: rawEvidence,
                            status: "unknown",
                            reasons: [...copyGuards, "no_scorable_output"],
                        }));
                    } else if (computedPlan !== null) {
                        for (const part of computedPlan.parts) {
                            const key = `${part.branch}\0${part.sink}\0${part.product}`;
                            const judged = judgedSharesMap.get(key);
                            if (primaryVerdict !== undefined && judged === undefined) {
                                rows.push(baseRow({
                                    kind: "unmatched_obligation",
                                    candidate: candidateContext,
                                    reading: r,
                                    layout: l,
                                    copies_run: copiesRun,
                                    copy,
                                    partial: true,
                                    copy_membership_assumed: assumed,
                                    members: expectedMembers,
                                    members_basis: membersBasis,
                                    outputs: sortedOutputs,
                                    branch: part.branch,
                                    sink: part.sink,
                                    product: part.product,
                                    arms: part.arms,
                                    requested_share_exact: part.requested_share_exact,
                                    requested_per_bin_exact: part.requested_per_bin_exact,
                                    requested_share: part.requested_share,
                                    requested_per_bin: part.requested_per_bin,
                                    requested_expected_per_bin: computedPlan.requested_expected_per_bin,
                                    judged_expected_per_bin: cleanNumber(primaryVerdict.judged_at.expected_per_bin),
                                    recovers: rawRecovers,
                                    evidence: rawEvidence,
                                    status: "unknown",
                                    reasons: [...copyGuards, "unmatched_obligation"],
                                }));
                                continue;
                            }

                            const partGuards: TerminalCoverageReason[] = [...copyGuards, ...copyGroupingGuards];
                            if (judged !== undefined && !sameStringSequence(judged.arms, part.arms)) {
                                partGuards.push("outputs_mismatch");
                            }

                            const judgedShareClean = judged !== undefined ? cleanNumber(judged.share) : null;
                            const judgedPerBinClean = judged !== undefined ? cleanNumber(judged.per_bin) : null;
                            const judgedExpectedClean = primaryVerdict !== undefined ? cleanNumber(primaryVerdict.judged_at.expected_per_bin) : null;

                            let status: TerminalCoverageStatus;
                            let reasons: TerminalCoverageReason[];

                            if (partGuards.length > 0 || primaryVerdict === undefined || judged === undefined || rawEvidence === null || rawRecovers === null || groupingCorrupted) {
                                status = "unknown";
                                reasons = partGuards.length > 0 ? partGuards : ["awaiting_recovery"];
                            } else if (!rawEvidence.proven) {
                                // Both recovers===true && proven===false AND recovers===false && proven===false => unknown/evidence_unproven
                                status = "unknown";
                                reasons = ["evidence_unproven"];
                            } else {
                                // Exact IEEE-754 binary64 comparison (zero tolerance, no epsilon)
                                const mismatches: TerminalCoverageReason[] = [];
                                if (judged.share !== part.requested_share) mismatches.push("share_mismatch");
                                if (judged.per_bin !== part.requested_per_bin) mismatches.push("per_bin_mismatch");
                                if (primaryVerdict.judged_at.expected_per_bin !== computedPlan.requested_expected_per_bin) {
                                    mismatches.push("expected_per_bin_mismatch");
                                }
                                if (mismatches.length > 0) {
                                    status = "not_covered";
                                    reasons = rawRecovers === false ? [...mismatches, "recovery_failed"] : mismatches;
                                } else if (rawRecovers === false) {
                                    status = "not_covered";
                                    reasons = ["recovery_failed"];
                                } else {
                                    status = "covered";
                                    reasons = [];
                                }
                            }

                            rows.push(baseRow({
                                kind: "part",
                                candidate: candidateContext,
                                reading: r,
                                layout: l,
                                copies_run: copiesRun,
                                copy,
                                partial: true,
                                copy_membership_assumed: assumed,
                                members: expectedMembers,
                                members_basis: membersBasis,
                                outputs: sortedOutputs,
                                branch: part.branch,
                                sink: part.sink,
                                product: part.product,
                                arms: part.arms,
                                requested_share_exact: part.requested_share_exact,
                                requested_per_bin_exact: part.requested_per_bin_exact,
                                requested_share: part.requested_share,
                                requested_per_bin: part.requested_per_bin,
                                requested_expected_per_bin: computedPlan.requested_expected_per_bin,
                                judged_share: judgedShareClean,
                                judged_per_bin: judgedPerBinClean,
                                judged_expected_per_bin: judgedExpectedClean,
                                recovers: rawRecovers,
                                evidence: rawEvidence,
                                status,
                                reasons,
                            }));
                        }
                    } else {
                        for (const part of fallbackStatic!.parts) {
                            const key = `${part.branch}\0${part.sink}\0${part.product}`;
                            const judged = judgedSharesMap.get(key);
                            rows.push(baseRow({
                                kind: primaryVerdict !== undefined && judged === undefined ? "unmatched_obligation" : "part",
                                candidate: candidateContext,
                                reading: r,
                                layout: l,
                                copies_run: copiesRun,
                                copy,
                                partial: true,
                                copy_membership_assumed: assumed,
                                members: expectedMembers,
                                members_basis: membersBasis,
                                outputs: sortedOutputs,
                                branch: part.branch,
                                sink: part.sink,
                                product: part.product,
                                arms: part.arms,
                                judged_share: judged !== undefined ? cleanNumber(judged.share) : null,
                                judged_per_bin: judged !== undefined ? cleanNumber(judged.per_bin) : null,
                                judged_expected_per_bin: primaryVerdict !== undefined ? cleanNumber(primaryVerdict.judged_at.expected_per_bin) : null,
                                recovers: rawRecovers,
                                evidence: rawEvidence,
                                status: "unknown",
                                reasons: primaryVerdict !== undefined && judged === undefined ? [...copyGuards, "unmatched_obligation"] : copyGuards,
                            }));
                        }
                    }

                    // Preserve unexpected evidence shares for this copy
                    for (const share of unexpectedShares) {
                        rows.push(baseRow({
                            kind: "unexpected_evidence",
                            candidate: candidateContext,
                            reading: r,
                            layout: l,
                            copies_run: copiesRun,
                            copy,
                            partial: true,
                            copy_membership_assumed: assumed,
                            members: expectedMembers,
                            members_basis: membersBasis,
                            outputs: sortedOutputs,
                            branch: share.branch,
                            sink: share.sink,
                            product: share.product,
                            arms: [...share.arms],
                            judged_share: cleanNumber(share.share),
                            judged_per_bin: cleanNumber(share.per_bin),
                            judged_expected_per_bin: primaryVerdict !== undefined ? cleanNumber(primaryVerdict.judged_at.expected_per_bin) : null,
                            recovers: rawRecovers,
                            evidence: rawEvidence,
                            status: "unknown",
                            reasons: [...copyGuards, "unexpected_evidence"],
                        }));
                    }

                    // Preserve explicit absent_branch rows (union of planned and judged absent_branches)
                    const plannedAbsent = computedPlan !== null ? computedPlan.absent_branches : fallbackStatic!.absent_branches;
                    const allAbsent = [...new Set([...plannedAbsent, ...judgedAbsentSet])].sort(numericOrder);
                    for (const br of allAbsent) {
                        rows.push(baseRow({
                            kind: "absent_branch",
                            candidate: candidateContext,
                            reading: r,
                            layout: l,
                            copies_run: copiesRun,
                            copy,
                            partial: true,
                            copy_membership_assumed: assumed,
                            members: expectedMembers,
                            members_basis: membersBasis,
                            outputs: sortedOutputs,
                            branch: br,
                            recovers: rawRecovers,
                            evidence: rawEvidence,
                            status: "unknown",
                            reasons: [
                                ...copyGuards,
                                ...(conflictingAbsentSet.has(br) ? ["conflicting_absent_branch" as const] : []),
                                "absent_branch",
                            ],
                        }));
                    }
                }
            }
        }

        // 10. Preserve any out-of-range or unconsumed partial_copies entries as explicit unexpected_evidence rows (never drop!)
        for (const pc of outOfRangeEntries) {
            const rawEv = isValidEvidenceRef(pc.evidence) ? { ...pc.evidence } : null;
            rows.push(baseRow({
                kind: "unexpected_evidence",
                candidate: candidateContext,
                copies_run: rawEv?.copies_run ?? null,
                copy: pc.copy,
                partial: null,
                copy_membership_assumed: verdictAssumed,
                members: pc.members.map(m => ({ lane: m.lane, takers: [...m.takers] })),
                members_basis: "evidence_only",
                outputs: [...pc.judged_at.outputs],
                judged_expected_per_bin: cleanNumber(pc.judged_at.expected_per_bin),
                recovers: typeof pc.recovers === "boolean" ? pc.recovers : null,
                evidence: rawEv,
                status: "unknown",
                reasons: [...globalGuards, "copies_run_out_of_range", "unexpected_evidence"],
            }));
        }
        for (const pc of partialEntries) {
            if (consumedPartialEntries.has(pc) || outOfRangeEntries.includes(pc)) continue;
            const rawEv = isValidEvidenceRef(pc.evidence) ? { ...pc.evidence } : null;
            rows.push(baseRow({
                kind: "unexpected_evidence",
                candidate: candidateContext,
                copies_run: rawEv?.copies_run ?? null,
                copy: pc.copy,
                partial: null,
                copy_membership_assumed: verdictAssumed,
                members: pc.members.map(m => ({ lane: m.lane, takers: [...m.takers] })),
                members_basis: "evidence_only",
                outputs: [...pc.judged_at.outputs],
                judged_expected_per_bin: cleanNumber(pc.judged_at.expected_per_bin),
                recovers: typeof pc.recovers === "boolean" ? pc.recovers : null,
                evidence: rawEv,
                status: "unknown",
                reasons: [...globalGuards, "unexpected_evidence"],
            }));
        }

        return { status: "computed", phase: "candidate", copies: cleanNumber(copies) ?? 0, candidate: candidateContext, rows };
    } catch (error) {
        return {
            status: "computed",
            phase: "candidate",
            copies: 0,
            candidate: null,
            rows: [baseRow({
                kind: "unresolved",
                status: "unknown",
                reasons: ["internal_error"],
                error: errorOf(error),
            })],
        };
    }
}
