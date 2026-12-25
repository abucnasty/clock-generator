import { CollectingLogger } from "../../common/logger";
import { EntityRouteError, entityRoutesOf, type EntityRoutes } from "../clock/enable-control-router";
import { clockedByConfig } from "../plan/unclocked-run-helpers";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { clockFromWindows } from "../plan/unclocked-run";
import { assessKepler } from "./isolated";
import { wire } from "../../blueprints/components";
import { decodeBlueprintFileBrowser, encodeBlueprintFileBrowser } from "../../blueprints/serde-browser";
import { CIRCUIT_LATENCY_TICKS } from "../../common/rule-constants";
import type { ClockAlternative } from "../alternatives/alternatives-types";
import { aggregateRecoveryCoverage } from "../assessment";
import { CircuitReplay } from "../clock/circuit-replay";
import type { Config } from "../../config";
import { KEPLER_RULE } from "../clock/clock-strategy";
import { chestProtocol, requirements, type Chest, type VerificationRequest } from "../search/verification/requirements";
import type { ComparisonWork } from "./ledger";
import { startPhaseProofOn } from "../trial/trial-core";
import { canonicalVerificationJson as canonical } from "../search/verification/verification-signature";

// One copy with one output arm and no shared lane. The ordinary checker owns topology and wait qualification.
// Pin this family's full coverage so a shorter search or sampled proof cannot silently qualify.
export function completeProof(clock: ClockAlternative, proposal: Chest, config: Readonly<Config>): boolean {
    const protocol = chestProtocol(config, proposal);
    return !!protocol && satisfiesProtocol(clock, proposal, protocol);
}

function satisfiesProtocol(clock: ClockAlternative, proposal: Chest, protocol: NonNullable<ReturnType<typeof chestProtocol>>): boolean {
    const { assessment, result, ranking, qualification } = clock;
    const check = result.stability_check;
    const built = check.as_built;
    const recovery = assessment.disturbance_trial;
    const ledger = assessment.proof_ledger;
    if (clock.id !== proposal.rule || clock.maker !== proposal.rule || clock.strategy.id !== proposal.rule ||
        clock.strategy.routing.router !== protocol.router || clock.strategy.tuning_method !== "calculated" ||
        clock.deadlock_risks?.length !== 0 || result.schedule.counted_ticks !== proposal.periodTicks ||
        clock.rounded || result.subtick || proposal.periodTicks !== protocol.repeat ||
        canonical(result.clock_windows) !== protocol.controls ||
        clock.judged_output_wait !== undefined || ranking.runs_fast !== undefined ||
        clock.id !== KEPLER_RULE || !qualification?.qualifies || qualification.failed_clause !== undefined ||
        clock.verdict !== "stable" || !assessment.holds || assessment.items_per_second !== 2 ||
        assessment.shared_lane_losses?.length || recovery === null || aggregateRecoveryCoverage(assessment) !== "complete" ||
        recovery.broken_by.length ||
        recovery.recovered_after_ticks == null || recovery.recovered_after_window_cycles == null ||
        !Number.isSafeInteger(recovery.recovered_after_ticks) || recovery.recovered_after_ticks < 0 ||
        !Number.isSafeInteger(recovery.recovered_after_window_cycles) || recovery.recovered_after_window_cycles < 0 ||
        ranking.recovery_ticks !== recovery.recovered_after_ticks || ranking.recovery_window_cycles !== recovery.recovered_after_window_cycles ||
        !ranking.meets_target_rate || ranking.recovery_untried || !ranking.holds_expected_output ||
        ranking.window_cycle_ticks !== proposal.periodTicks || result.simulation_duration.ticks !== proposal.periodTicks ||
        !check.holds || check.expected_output_items !== 16 || check.actual_output_items !== 16 ||
        !built?.holds || built.actual_output_items !== 16 || built.start_phases_checked !== protocol.shifts.length ||
        built.start_phases_proven !== undefined || built.unresolved_start_phases !== undefined ||
        built.confirmation_cut !== undefined ||
        built.start_up_shortfall !== undefined || !built.long_run_proven || built.export_shortfalls?.length || built.repeat_window_cycles !== 1 ||
        clock.inserter_window_count !== 17 || clock.deciders !== 3 ||
        ledger?.length !== 1 + protocol.recovery.length || clock.return_witnesses?.length !== ledger.length) return false;

    const required = new Set(protocol.recovery);
    let repeats = 0;
    for (const row of ledger) {
        if (row.status !== "proved" || row.evidence.drift_per_repeat !== 0) return false;
        if (row.part === "long_run" && row.evidence.repeat_ticks === protocol.repeat) repeats++;
        if (row.part === "recovery" && row.copies_run === undefined) required.delete(`${row.loss}/${row.plan_index}`);
    }
    return repeats === 1 && required.size === 0;
}

export function replaysPlain(encoded: string, clock: ClockAlternative, proposal: Chest): boolean {
    const { blueprint, blueprint_book } = decodeBlueprintFileBrowser(encoded);
    if (!blueprint || blueprint_book || CIRCUIT_LATENCY_TICKS !== 2 ||
        !blueprint.entities.some(e => e.tags?.clock_generator?.generator &&
            e.player_description?.includes("Wire every other combinator's output to the inserters it names; set them Enable if Anything > 0"))) return false;
    const groups = clock.result.schedule.inserter_combinators;
    const tagged = blueprint.entities.filter(e => e.tags?.clock_generator?.inserters || e.tags?.clock_generator?.drills);
    if (groups.length !== 3 || tagged.length !== 3 || new Set(groups.map(g => g.entity_number)).size !== 3) return false;
    const receivers = new Map([[proposal.arms.iron, "iron-plate"], [proposal.arms.cable, "copper-cable"],
        [proposal.arms.product, "electronic-circuit"]]);
    if (blueprint.wires.some(wire.mixesColors)) return false;
    const replay = new CircuitReplay(blueprint);
    for (const group of groups) {
        const entity = tagged.find(e => e.entity_number === group.entity_number);
        const tags = entity?.tags?.clock_generator;
        const [id] = group.inserter_ids;
        if (!receivers.has(id) || group.inserter_ids.length !== 1 || entity?.name !== "decider-combinator" ||
            tags?.drills || tags?.inserters?.length !== 1 || tags.inserters[0] !== id ||
            !entity.player_description?.includes(`Inserter ${id}:`)) return false;
        receivers.delete(id);
    }
    for (let tick = -2; tick < 2 * proposal.periodTicks; tick++) {
        replay.step();
        for (const { entity_number, inserter_ids: [id] } of groups) {
            const signals = replay.output(entity_number);
            const phase = tick % proposal.periodTicks;
            const enabled = tick >= 0 && proposal.windows[`inserter:${id}`].some(r => r.start <= phase && phase <= r.end);
            const item = id === proposal.arms.iron ? "iron-plate" : id === proposal.arms.cable ? "copper-cable" : "electronic-circuit";
            if (enabled ? signals.size !== 1 || signals.get(item) !== 1 : signals.size !== 0) return false;
        }
    }
    return true;
}

/** Apply the same identity checks both before returning evidence and on publication. */
export function requireEvidence(clock: ClockAlternative, routes: EntityRoutes, proposal: Chest, config: Readonly<Config>) {
    const { id, maker, strategy, assessment, return_witnesses: witnesses, result } = clock;
    if (id !== KEPLER_RULE || maker !== id || strategy.id !== id ||
        strategy.routing.router !== "direct" || strategy.tuning_method !== "calculated" ||
        result.schedule.counted_ticks !== proposal.periodTicks) throw Error("Invalid comparison listing");
    const keys = Object.keys(result.clock_windows);
    if (routes.size !== 3 || keys.length !== 3 || keys.some(key => {
        const route = routes.get(key);
        return route?._tag !== "Right" || route.right.kind !== "catalog" || route.right.id !== id ||
            route.right.tuning_method !== "calculated";
    })) throw Error("Invalid comparison routes");

    const ledger = assessment.proof_ledger;
    if (!ledger || !witnesses || !completeProof(clock, proposal, config)) throw Error("Incomplete proof");
    const seen = new Set<number>();
    for (const witness of witnesses) {
        const index = witness.ledger_index;
        const row = ledger[index];
        if (!Number.isSafeInteger(index) || seen.has(index) || witness.clock !== id ||
            row?.status !== "proved" || row.part !== witness.part || witness.exact !== (row.evidence.drift_per_repeat === 0) ||
            (row.part === "recovery" && (row.loss !== witness.loss || row.plan_index !== witness.plan_index ||
                row.copies_run !== witness.copies_run))) throw Error("Mismatched return witness");
        seen.add(index);
    }
    if (ledger.some((row, i) => row.status === "proved" && row.part !== "first_span" && !seen.has(i))) {
        throw Error("Missing return witness");
    }
}

function ambientProof() {
    return startPhaseProofOn() || (typeof process !== "undefined" && process.env?.CLOCK_PROOF_PHASES === "1");
}

/** The ledger observes the direct cancellation signal before each native dispatch. */
export function verifyProposal(config: Config, request: VerificationRequest, proposal: Chest,
    owner: ComparisonWork, cancelled?: () => boolean, encode = encodeBlueprintFileBrowser) {
    return runProposal(config, request, proposal, owner, cancelled, encode, false);
}

/** The explicit API runs ambient exhaustive trials before testing the sampled contract. */
export function verifyComparison(config: Config, request: VerificationRequest, proposal: Chest,
    owner: ComparisonWork, cancelled: () => boolean, encode: typeof encodeBlueprintFileBrowser) {
    if (!ambientProof()) return verifyProposal(config, request, proposal, owner, cancelled, encode);
    return runProposal(config, request, proposal, owner, cancelled, encode, true);
}

function runProposal(config: Config, request: VerificationRequest, proposal: Chest,
    owner: ComparisonWork, cancelled: (() => boolean) | undefined, encode: typeof encodeBlueprintFileBrowser, compatibility: boolean) {
    const stale = { kind: "rejected", reason: "stale" } as const;
    const error = { kind: "error", reason: "engine" } as const;
    const routing = { kind: "rejected", reason: "routing" } as const;
    const { cost, stopped } = owner;
    if (stopped(cancelled)) return stale;
    if (!compatibility && ambientProof()) return { kind: "abstain", reason: "unsupported" } as const;
    const plan = requirements(config, request, proposal);
    if (!plan) {
        return { kind: "abstain", reason: "unsupported" } as const;
    }
    if (!owner.ownsBackend()) return error;
    const expired = () => {
        if (stopped()) return true;
        try { return canonical({ config, request, proposal }) !== plan.binding; } catch { return true; }
    };
    try {
        const logger = new CollectingLogger();
        let tested: string | undefined;
        const run = assessKepler(config, logger, () => {
            if (tested !== undefined) throw Error("Unexpected comparison remake");
            const made = clockFromWindows(config, proposal.windows, proposal.periodTicks, logger);
            tested = JSON.stringify([made.blueprint, made.schedule]);
            return made;
        });
        if (expired()) return stale;
        if (cost.failure || cost.unknown !== 0 || cost.refused !== 0 || !(cost.dispatches > 0)) return error;
        const incomplete = { kind: "rejected", reason: "incomplete" } as const;
        if (!run || run.alternatives.length !== 1 || run.also?.length || run.merged_windows) return incomplete;
        const [clock] = run.alternatives;
        if (!satisfiesProtocol(clock, proposal, plan)) return incomplete;
        const { result, strategy, ranking } = clock;
        if (tested !== JSON.stringify([result.blueprint, result.schedule])) return incomplete;
        const routes = entityRoutesOf(createEntityRegistryFromConfig(config), result, clockedByConfig(config), strategy);
        const { recovery_ticks, wake_ups_per_minute, signals_per_minute } = ranking;
        if (recovery_ticks == null || wake_ups_per_minute == null || signals_per_minute == null ||
            ![recovery_ticks, wake_ups_per_minute, signals_per_minute].every(n => Number.isFinite(n) && n >= 0)) return incomplete;
        const bytes = { blueprint: encode({ blueprint: result.blueprint }), schedule: JSON.stringify(result.schedule) };
        if (expired()) return stale;
        if (tested !== JSON.stringify([result.blueprint, result.schedule])) return incomplete;
        const replayed = replaysPlain(bytes.blueprint, clock, proposal);
        if (expired()) return stale;
        if (!replayed) return routing;
        if (!bytes.blueprint.startsWith("0") ||
            JSON.stringify(decodeBlueprintFileBrowser(bytes.blueprint)) !== JSON.stringify({ blueprint: result.blueprint })) return error;
        requireEvidence(clock, routes, proposal, config);
        if (expired()) return stale;
        return { kind: "verified", plan, clock, routes, bytes, recoveryTicks: recovery_ticks,
            wakesPerMinute: wake_ups_per_minute, signalsPerMinute: signals_per_minute } as const;
    } catch (cause) {
        if (expired()) return stale;
        return cause instanceof EntityRouteError && !cost.failure ? routing : error;
    }
}
