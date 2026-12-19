import type { Config } from "../../../config";
import { CIRCUIT_LATENCY_TICKS } from "../../../common/rule-constants";
import { proposeChest, type Proposal } from "../../kepler/propose";
import { AS_BUILT_START_PHASES } from "../../trial-core";
import { startShiftsOf } from "../../trial-start-phases";
import { canonicalVerificationJson as canonical } from "../../verification-signature";

export type Chest = Extract<Proposal, { kind: "proposal" }>;
export type VerificationRequest = Readonly<{
    stage: "comparison" | "default" | "find" | "improve" | "full" | "optimize";
    pass: "ordinary" | "unrestricted" | "short_attempt" | "outside" | `wait:${number}`;
    wait: number | null;
    starts: "sampled" | "exhaustive";
}>;

/** One fixed-clock copy. A sample of shifted starts, a proved unshifted repeat and every cold loss.
 * The comparison has no output wait pass. Its sample cannot certify any ordinary stage. */
export function chestProtocol(config: Readonly<Config>, proposal: Chest) {
    const expected = proposeChest(config);
    if (expected.kind !== "proposal" || canonical(expected) !== canonical(proposal)) return;
    const repeat = expected.periodTicks;
    const controls = canonical(expected.windows);
    const recovery = ["none/0"];
    for (const loss of ["supply:iron-plate", "supply:copper-cable", "output:electronic-circuit"]) {
        for (let i = 0; i < 16; i++) recovery.push(`${loss}/${i}`);
    }
    const shifts = [0, ...startShiftsOf(repeat, null, AS_BUILT_START_PHASES)];
    return Object.freeze({
        shifts: Object.freeze(shifts), recovery: Object.freeze(recovery),
        controls, repeat, copies: 1, router: "direct", latency: CIRCUIT_LATENCY_TICKS,
    } as const);
}

/** Bind the entire loaded input (including update order) and proposed controls before dispatch.
 * A proposal from a different build must not supply its own arm roles or coverage. */
export function requirements(config: Readonly<Config>, request: VerificationRequest, proposal: Chest) {
    if (request.stage !== "comparison" || request.pass !== "ordinary" || request.wait !== null ||
        request.starts !== "sampled" || CIRCUIT_LATENCY_TICKS !== 2 || AS_BUILT_START_PHASES !== 12) return;
    const protocol = chestProtocol(config, proposal);
    if (!protocol) return;
    return Object.freeze({ ...protocol, binding: canonical({ config, request, proposal }) });
}
