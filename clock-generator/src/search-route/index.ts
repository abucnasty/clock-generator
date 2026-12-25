// clock-generator/search-route: the simulator-free worker/coordinator contract. Only the UI imports it.
import { admitPlanner, ordinaryPlanner } from "../crafting/search/routing";
import type { Owner } from "../crafting/search/lifetime";
import { ORDINARY_MODEL_VERSION } from "../crafting/search";
import { canonicalVerificationJson } from "../crafting/search/verification/verification-signature";
export { ordinaryAdvance, ordinaryOutcome, routeSearch } from "../crafting/search/routing";
export { addWork, checkedWork, type Work } from "../crafting/search/lifetime";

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

// A later wait can change the pass, listing and limit. Retain every other
// input from the first choice, independently of each dispatch's echo.
function invariant(input: BrowserInput) {
    const { run, stage, original, effective, normalized, model, engine, available, verification, options } = input;
    return canonicalVerificationJson({ run, stage, original, effective, normalized, model, engine, available, verification, options });
}

function key(input: BrowserInput) {
    return canonicalVerificationJson({ ...input, data: undefined });
}

export function browserPlanner(input: BrowserInput) {
    return {
        ...ordinaryPlanner(ORDINARY_MODEL_VERSION),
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
    const owner = Object.freeze({ ...decision.owner, invariant: invariant(input), data: input.data });
    return { owner, key: key(input), normalized: input.normalized, limit: input.limit };
}

export function continueBrowser(input: BrowserInput, owner: Owner): Admission {
    const record = { owner, key: key(input), normalized: input.normalized, limit: input.limit };
    validateAdmission(input, record);
    return record;
}

export function validateAdmission(input: BrowserInput, admission: Admission) {
    const { owner } = admission;
    const planner = browserPlanner(input);
    if (!("invariant" in owner) || owner.invariant !== invariant(input)
        || !("data" in owner) || owner.data !== input.data || planner.unsupported() !== null
        || key(input) !== admission.key || owner.request !== input.run || owner.stage !== input.stage
        || owner.model !== input.model || owner.model !== planner.model || owner.planner !== planner.id
        || owner.version !== planner.version || owner.budget !== planner.budget || owner.attempt !== 1
        || Object.keys(owner.preferences).length) throw new Error("Mismatched ordinary admission");
    return Object.freeze({ ...owner, preferences: Object.freeze({ ...owner.preferences }) });
}
