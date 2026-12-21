import { encodeBlueprintFileBrowser } from "../../blueprints/serde-browser";
import type { Config } from "../../config";
import type { ClockAlternative } from "../alternatives-types";
import { EntityRouteError } from "../enable-control-router";
import { currentRunBackend } from "../plan/run-backend";
import { byRank, canRecommendClock } from "../search";
import { withComparisonLedger, type ComparisonCost, type ComparisonWork } from "./ledger";
import { comparisonStore, inputKeyOf, type Binding, type Ref, type Versions } from "./occurrence";
import { proposeChest, type Proposal } from "./propose";
import { verifyComparison } from "./verify";

export type OrdinarySelection = Pick<ClockAlternative, "id" | "qualification" | "ranking" | "verdict">;
export type ComparisonRequest = Binding & { type: "kepler-compare"; config: Config };
/* eslint-disable @typescript-eslint/naming-convention -- Wire fields match the worker DTO. */
type Outcome = Extract<Proposal, { kind: "abstain" }>
    | { kind: "rejected" | "error"; reason: "engine" | "incomplete" | "routing" | "stale" }
    | { kind: "verified"; ref: Ref; exportKey: string; periodTicks: number; delivered: number; recoveryTicks: number;
        wakesPerMinute: number; signalsPerMinute: number; comparison: "better" | "tie" | "worse" };

/* eslint-enable @typescript-eslint/naming-convention */

/** Call once in a fresh backend session after publication. Only resolve against the live publication binding. */
export function compareKepler(request: ComparisonRequest, versions: Versions, ordinary: OrdinarySelection | undefined,
    report: (cost: ComparisonCost) => void, cancelled: () => boolean = () => false, encode = encodeBlueprintFileBrowser) {
    const { runId, requestId, ordinaryRevision, inputKey, config } = request;
    const binding = { runId, requestId, ordinaryRevision, inputKey };
    let store: ReturnType<typeof comparisonStore> | undefined;
    const stale = { kind: "rejected", reason: "stale" } as const;
    const error = { kind: "error", reason: "engine" } as const;
    let stopped = false;
    const isCancelled = () => stopped ||= cancelled();
    function verify(owner: ComparisonWork): Outcome {
        const proposal = proposeChest(config);
        if (proposal.kind === "abstain") return proposal;
        if (!ordinary?.qualification?.qualifies || ordinary.qualification.failed_clause !== undefined ||
            !canRecommendClock(ordinary.id) || ordinary.id === proposal.rule || ordinary.verdict !== "stable" ||
            !ordinary.ranking.meets_target_rate || ordinary.ranking.recovery_untried || ordinary.ranking.runs_fast !== undefined) {
            return { kind: "abstain", reason: "unsupported" };
        }
        const verified = verifyComparison(config, {
            stage: "comparison", pass: "ordinary", wait: null, starts: "sampled",
        }, proposal, owner, isCancelled, encode);
        if (verified.kind !== "verified") return verified;
        const { clock, routes, bytes, recoveryTicks, wakesPerMinute, signalsPerMinute } = verified;
        const { result } = clock;
        const sign = byRank(clock.ranking, ordinary.ranking);
        const location = { origin: "kepler", stage: "comparison", pass: "ordinary", wait: null,
            task: requestId, lineage: [ordinaryRevision, ordinary.id], ordinal: 0 } as const;
        if (owner.stopped() || inputKeyOf(config, versions) !== inputKey) return stale;
        const exported = store!.publish({ clock, routes, location }, bytes);
        return { kind: "verified", ...exported, periodTicks: result.schedule.counted_ticks,
            delivered: result.stability_check.as_built!.actual_output_items, recoveryTicks,
            wakesPerMinute, signalsPerMinute,
            comparison: sign < 0 ? "better" : sign > 0 ? "worse" : "tie" };
    }
    const routing = { kind: "rejected", reason: "routing" } as const;
    function work(owner: ComparisonWork): Outcome {
        if (isCancelled() || request.type !== "kepler-compare") return stale;
        if (!backend) return error;
        try { store = comparisonStore(binding, config, versions); } catch { return stale; }
        try { return verify(owner); } catch (cause) {
            return cause instanceof EntityRouteError && !owner.cost.failure ? routing : error;
        }
    }
    let backend: ReturnType<typeof currentRunBackend>;
    try { backend = currentRunBackend(); } catch { backend = undefined; }
    const result = withComparisonLedger(binding, backend, report, work, isCancelled);
    const outcome = stopped ? stale : result;
    const clear = () => store?.clear();
    if (outcome.kind !== "verified") clear();
    return {
        reply: { ...binding, type: "kepler-result" as const, outcome }, clear,
        resolve(current: Binding, ref: Ref, key: string) {
            if (cancelled()) clear();
            return store?.resolve(current, ref, key);
        },
    };
}
