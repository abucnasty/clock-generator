import { FactorioDataService } from "../data/factorio-data-service";
import { backendBinding, withInstalledTask } from "../crafting/plan/run-backend";
import { listingOutcome, type Invocation, type Listing } from "../crafting/search/node-entry";
import { ordinaryPlanner, routeSearch } from "../crafting/search/routing";
import { openTaskSession } from "../crafting/search/task-session";
import type { Outcome } from "../crafting/search/lifetime";

let sequence = 0;

export function nativeRoute<R extends Listing>(request: Invocation, work: () => R): R {
    // Preparation captures the request only. The first uncached run still owns
    // the ordered build checks, and outputSwingLimitOf still runs exactly once.
    const input = {
        kind: "ready" as const, request: `native-${++sequence}`, stage: request.stage,
        facts: request.config, controls: request.options, verification: { stage: request.stage, model: request.model, options: request.options },
        binding: { ...backendBinding(), data: FactorioDataService.data_revision, effective: request.config },
        capabilities: { synchronous: true, ordinary: true },
        preparation: { steps: 0, calls: 0, members: 0, hits: 0, credits: 0, unknown: true },
    };
    let diagnostic: "exhausted" | "no-clock" = "exhausted";
    let session: ReturnType<typeof openTaskSession> | undefined;
    const route = routeSearch<typeof input, null, R>(input, {
        ordinary: {
            ...ordinaryPlanner(request.model),
            unsupported: () => null,
            open(_input, owner) {
                // A single transport ticket spans all search decisions. Only the
                // caller can end the installed job or reset its accumulated counts.
                session = openTaskSession(owner, { run: withInstalledTask, close() { /* caller owns the installed job */ } });
                return reply => {
                    if (!reply) return { kind: "dispatch", tasks: [{ slot: "generation", payload: null }] };
                    if (reply.outcome.kind === "verified") {
                        return { kind: "success", source: reply.task, result: reply.outcome.evidence };
                    }
                    if (reply.outcome.kind === "observed") {
                        return { kind: diagnostic, diagnostics: reply.outcome.observation };
                    }
                    throw new Error("Unexpected synchronous generation outcome");
                };
            },
        },
        retire() { session?.close(); },
    });
    function generate(): Outcome<R> {
        const result = work();
        const kind = listingOutcome(result);
        if (kind === "success") return { kind: "verified", evidence: result };
        diagnostic = kind;
        return { kind: "observed", observation: result };
    }
    try {
        const ticket = route.pending[0];
        if (ticket && !session?.executePending<null, R>(route, ticket, generate, undefined, false)) {
            throw new Error("Lost synchronous generation ticket");
        }
        const result = route.result;
        switch (result?.kind) {
            case "success": return result.result;
            case "no-clock":
            case "exhausted": return result.diagnostics as R;
            case "cleanup-failed":
            case "inconsistent":
            case "crash": throw result.error;
            default: throw new Error("Unexpected synchronous generation stop");
        }
    } finally {
        if (route.owner) route.cancel("cancel");
    }
}
