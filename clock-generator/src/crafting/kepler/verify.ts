import { decodeBlueprintFileBrowser } from "../../blueprints/serde-browser";
import { CIRCUIT_LATENCY_TICKS } from "../../common/rule-constants";
import type { ClockAlternative } from "../alternatives-types";
import { CircuitReplay } from "../circuit-replay";
import { canRecommendClock } from "../rank";
import { canonicalVerificationJson as canonical } from "../verification-signature";
import type { Proposal } from "./propose";

type Chest = Extract<Proposal, { kind: "proposal" }>;

// One copy with one output arm and no shared lane. The ordinary checker owns topology and wait qualification.
// Pin this family's full coverage so a shorter search or sampled proof cannot silently qualify.
export function completeProof(clock: ClockAlternative, proposal: Chest): boolean {
    const { assessment, result, ranking, qualification } = clock;
    const check = result.stability_check;
    const built = check.as_built;
    const recovery = assessment.disturbance_trial;
    const ledger = assessment.proof_ledger;
    if (clock.id !== proposal.rule || clock.maker !== proposal.rule || clock.strategy.id !== proposal.rule ||
        clock.strategy.routing.router !== "direct" || clock.strategy.tuning_method !== "calculated" ||
        clock.deadlock_risks?.length !== 0 || result.schedule.counted_ticks !== proposal.periodTicks ||
        !canRecommendClock(clock.id) || !qualification?.qualifies || qualification.failed_clause !== undefined ||
        clock.verdict !== "stable" || !assessment.holds || assessment.items_per_second !== 2 ||
        assessment.shared_lane_losses?.length || assessment.disturbance_trial_not_tried !== undefined ||
        recovery?.survives !== true || recovery.not_tried !== undefined || recovery.broken_by.length ||
        recovery.recovered_after_ticks == null || recovery.recovered_after_window_cycles == null ||
        !Number.isSafeInteger(recovery.recovered_after_ticks) || recovery.recovered_after_ticks < 0 ||
        !Number.isSafeInteger(recovery.recovered_after_window_cycles) || recovery.recovered_after_window_cycles < 0 ||
        ranking.recovery_ticks !== recovery.recovered_after_ticks || ranking.recovery_window_cycles !== recovery.recovered_after_window_cycles ||
        !ranking.meets_target_rate || ranking.recovery_untried || !ranking.holds_expected_output ||
        ranking.window_cycle_ticks !== proposal.periodTicks || result.simulation_duration.ticks !== proposal.periodTicks ||
        !check.holds || check.expected_output_items !== 16 || check.actual_output_items !== 16 ||
        !built?.holds || built.actual_output_items !== 16 || built.start_phases_checked !== 12 ||
        built.start_up_shortfall !== undefined || !built.long_run_proven || built.export_shortfalls?.length || built.repeat_window_cycles !== 1 ||
        clock.inserter_window_count !== 17 || clock.deciders !== 3 ||
        canonical(result.clock_windows) !== canonical(proposal.windows) ||
        ledger?.length !== 50 || clock.return_witnesses?.length !== ledger.length) return false;

    const required = new Set(["none/0"]);
    for (const loss of ["supply:iron-plate", "supply:copper-cable", "output:electronic-circuit"]) {
        for (let i = 0; i < 16; i++) required.add(`${loss}/${i}`);
    }
    let repeats = 0;
    for (const row of ledger) {
        if (row.status !== "proved" || row.evidence.drift_per_repeat !== 0) return false;
        if (row.part === "long_run" && row.evidence.repeat_ticks === proposal.periodTicks) repeats++;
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
