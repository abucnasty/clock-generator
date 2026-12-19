import { encodeBlueprintFileBrowser } from "../../blueprints/serde-browser";
import { CollectingLogger } from "../../common/logger";
import type { Config } from "../../config";
import type { ClockAlternative } from "../alternatives-types";
import { EntityRouteError, entityRoutesOf } from "../enable-control-router";
import { currentRunBackend } from "../plan/run-backend";
import { clockedByConfig } from "../plan/unclocked-run";
import { byRank, canRecommendClock } from "../rank";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { clockFromWindows } from "../trial-long-run";
import { assessKepler } from "./isolated";
import { withComparisonLedger, type ComparisonCost } from "./ledger";
import { comparisonStore, type Binding, type Ref, type Versions } from "./occurrence";
import { proposeChest, type Proposal } from "./propose";
import { completeProof, replaysPlain } from "./verify";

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
    function verify(cost: Readonly<ComparisonCost>): Outcome {
        const proposal = proposeChest(config);
        if (proposal.kind === "abstain") return proposal;
        if (!ordinary?.qualification?.qualifies || ordinary.qualification.failed_clause !== undefined ||
            !canRecommendClock(ordinary.id) || ordinary.id === proposal.rule || ordinary.verdict !== "stable" ||
            !ordinary.ranking.meets_target_rate || ordinary.ranking.recovery_untried || ordinary.ranking.runs_fast !== undefined) {
            return { kind: "abstain", reason: "unsupported" };
        }
        const logger = new CollectingLogger();
        let tested: string | undefined;
        const run = assessKepler(config, logger, () => {
            if (tested !== undefined) throw Error("Unexpected comparison remake");
            const made = clockFromWindows(config, proposal.windows, proposal.periodTicks, logger);
            tested = JSON.stringify([made.blueprint, made.schedule]);
            return made;
        });
        if (isCancelled()) return stale;
        if (cost.failure || cost.unknown !== 0 || cost.refused !== 0 || !(cost.dispatches > 0)) return error;
        const incomplete = { kind: "rejected", reason: "incomplete" } as const;
        if (!run || run.alternatives.length !== 1 || run.also?.length || run.merged_windows) return incomplete;
        const [clock] = run.alternatives;
        if (!completeProof(clock, proposal)) return incomplete;
        const { result, strategy, ranking } = clock;
        if (tested !== JSON.stringify([result.blueprint, result.schedule])) return incomplete;
        const routes = entityRoutesOf(createEntityRegistryFromConfig(config), result, clockedByConfig(config), strategy);
        const { recovery_ticks, wake_ups_per_minute, signals_per_minute } = ranking;
        if (recovery_ticks == null || wake_ups_per_minute == null || signals_per_minute == null ||
            ![recovery_ticks, wake_ups_per_minute, signals_per_minute].every(n => Number.isFinite(n) && n >= 0)) return incomplete;
        const sign = byRank(ranking, ordinary.ranking);
        const bytes = { blueprint: encode({ blueprint: result.blueprint }), schedule: JSON.stringify(result.schedule) };
        if (tested !== JSON.stringify([result.blueprint, result.schedule])) return incomplete;
        if (!replaysPlain(bytes.blueprint, clock, proposal)) return { kind: "rejected", reason: "routing" };
        if (isCancelled()) return stale;
        const location = { origin: "kepler", stage: "comparison", pass: "ordinary", wait: null,
            task: requestId, lineage: [ordinaryRevision, ordinary.id], ordinal: 0 } as const;
        const exported = store!.publish({ clock, routes, location }, bytes);
        return { kind: "verified", ...exported, periodTicks: result.schedule.counted_ticks,
            delivered: result.stability_check.as_built!.actual_output_items, recoveryTicks: recovery_ticks,
            wakesPerMinute: wake_ups_per_minute, signalsPerMinute: signals_per_minute,
            comparison: sign < 0 ? "better" : sign > 0 ? "worse" : "tie" };
    }
    const routing = { kind: "rejected", reason: "routing" } as const;
    function work(cost: Readonly<ComparisonCost>): Outcome {
        if (isCancelled() || request.type !== "kepler-compare") return stale;
        if (!backend) return error;
        try { store = comparisonStore(binding, config, versions); } catch { return stale; }
        try { return verify(cost); } catch (cause) {
            return cause instanceof EntityRouteError && !cost.failure ? routing : error;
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
