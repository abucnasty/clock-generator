// Private, simulator-free worker/coordinator contract.
import { admitPlanner } from "./crafting/search/routing";
import type { Owner } from "./crafting/search/lifetime";
import { ORDINARY_MODEL_VERSION } from "./crafting/search/ordinary/planner";
import { canonicalVerificationJson } from "./crafting/verification-signature";
export { routeSearch } from "./crafting/search/routing";
export { addWork, checkedWork, type Work } from "./crafting/search/lifetime";

export interface BrowserInput {
    run: string;
    stage: string;
    original: object;
    effective: object;
    normalized: object;
    data: string;
    model: string;
    engine: string;
    available: boolean;
    verification: boolean;
    options: object;
    pass: number;
    limit?: unknown;
    wait?: number | null;
    listing?: unknown;
}

export type Admission = { owner: Owner; key: string; normalized: object; limit?: unknown };

// The initialized pool owns the immutable data text. Resume separately checks
// exact data equality. Keep that text out of every cross-thread response.
function key(input: BrowserInput) {
    return canonicalVerificationJson({ ...input, data: undefined });
}

export function browserPlanner(input: BrowserInput) {
    return {
        id: "ordinary", version: "1", model: ORDINARY_MODEL_VERSION, preferences: {}, budget: 1,
        unsupported: () => {
            if (input.model !== ORDINARY_MODEL_VERSION) return "Wrong ordinary model";
            if (!input.available || !input.verification) return "Ordinary verification unavailable";
            if (!input.data || !input.engine || !input.original || !input.effective || !input.normalized
                || !["default", "find", "improve"].includes(input.stage)) return "Missing ordinary binding";
            return null;
        },
    };
}

export function browserReady(input: BrowserInput) {
    return {
        kind: "ready" as const, request: input.run, stage: input.stage,
        facts: { config: input.normalized, limit: input.limit, wait: input.wait, listing: input.listing },
        capabilities: { browser: input.available }, binding: { original: input.original, data: input.data, engine: input.engine },
        controls: input.effective, verification: { supported: input.verification, options: input.options },
        // No separate preparation charge. The first dispatch settles the entire prefix.
        preparation: { calls: 0, members: 0, hits: 0, credits: 0, steps: 0, unknown: false },
    };
}

export function admitBrowser(input: BrowserInput): Admission {
    const decision = admitPlanner(browserReady(input), browserPlanner(input), 1);
    if (decision.kind === "unsupported") throw new Error(String(decision.reason));
    return { owner: decision.owner, key: key(input), normalized: input.normalized, limit: input.limit };
}

export function continueBrowser(input: BrowserInput, owner: Owner): Admission {
    const record = { owner, key: key(input), normalized: input.normalized, limit: input.limit };
    validateAdmission(input, record);
    return record;
}

export function validateAdmission(input: BrowserInput, admission: Admission) {
    const { owner } = admission;
    const planner = browserPlanner(input);
    if (key(input) !== admission.key || owner.request !== input.run || owner.stage !== input.stage
        || owner.model !== input.model || owner.model !== planner.model || owner.planner !== planner.id
        || owner.version !== planner.version || owner.budget !== planner.budget || owner.attempt !== 1
        || Object.keys(owner.preferences).length) throw new Error("Mismatched ordinary admission");
    return Object.freeze({ ...owner, preferences: Object.freeze({ ...owner.preferences }) });
}
