import type { Config } from "../../../config";
import type { ClockAlternative, ClockAlternativeContext, SmallerTimeStudyAllowanceState } from "../../alternatives-types";
import { shouldRecordProof } from "../../alternatives-types";
import { userForcedTerminalSwingCount, type OutputSwingListing, type OutputSwingPass } from "../../output-swing-pass";
import type { StableClockOnOffer, findContextOf } from "../../rank";
import { canonicalVerificationJson as canonical, deeperVerificationSignature } from "../../verification-signature";
import { SHORT_PERIOD_CLOCK_ID } from "./eligibility";
import { recording } from "./record";
import { ordinaryOutputControls, snapshot, type Json, type OutputControls } from "./worker-controls";

interface Input {
    config: Config;
    stage: "default" | "find" | "improve" | "full" | "optimize";
    task: string;
    pass?: OutputSwingPass;
    short: boolean;
    context?: ClockAlternativeContext;
    signatures: readonly string[];
    listed_ids?: readonly string[];
    allowance?: SmallerTimeStudyAllowanceState;
    cut?: { incumbent: StableClockOnOffer; stableSignatures: readonly string[] };
    find_context?: ReturnType<typeof findContextOf>;
    finding: boolean;
    listing?: OutputSwingListing;
    unrestricted: boolean;
    model: string;
    deeper: boolean;
}

function validDispatch(input: Input) {
    const { context, pass, listing, task, short, allowance, signatures, listed_ids } = input;
    if (!task.trim() || short !== (task === SHORT_PERIOD_CLOCK_ID) || input.cut
        || (input.finding && input.stage !== "find") || (input.find_context && !input.finding)) return false;
    const strings = (values: readonly string[]) => Array.isArray(values) && values.every(v => typeof v === "string" && !!v);
    if (!strings(signatures) || (listed_ids && !strings(listed_ids))
        || (allowance && (typeof allowance.decided !== "boolean" || !strings(allowance.tried)))) return false;
    if ((short || task === "primary") && (input.finding || signatures.length || allowance || listed_ids)) return false;
    if (short) return !context && !pass && !listing && !input.unrestricted;
    if (!context || !(context.window_cycle_ticks > 0) || !Number.isFinite(context.swings)
        || typeof context.primary_stable !== "boolean" || canonical(context.output_swing_pass) !== canonical(pass)) return false;
    if (input.unrestricted && (task !== "primary" || pass)) return false;
    if (listing && (listing.swings !== context.swings || listing.window_cycle_ticks !== context.window_cycle_ticks
        || listing.planned_swings !== context.planned_swings)) return false;
    if (!pass) return !listing || input.unrestricted;
    if (pass.wait > 0 && !listing) return false;
    return input.config.output_lines !== undefined && !userForcedTerminalSwingCount(input.config)
        && canonical(pass.listing) === canonical(listing) && Number.isSafeInteger(pass.wait)
        && pass.wait >= 0 && pass.wait <= pass.limit.swing_ticks && Number.isSafeInteger(pass.limit.swing_ticks)
        && Number.isSafeInteger(pass.limit.wait) && pass.limit.wait >= 0 && !!pass.limit.placement
        && Number.isSafeInteger(pass.limit.through_count);
}

function dispatch(input: Input) {
    // Exactly the same prepared bound and ordered build. The search flag is not
    // a native output-limit input. Never call outputSwingLimitOf during replay.
    const { config, context, task, pass, short, signatures, listed_ids, allowance, listing, unrestricted } = input;
    return canonical(snapshot({ config: { ...config, overrides: { ...config.overrides, search_for_fewer_wake_ups: true } },
        context, task, pass, short, signatures: input.deeper ? signatures : signatures.map(deeperVerificationSignature),
        listed_ids, allowance, listing, unrestricted }));
}

interface Protocol {
    engine: string;
    wait: number | null;
    settings: Json;
    listing(clock: ClockAlternative): undefined | (OutputControls & {
        origin: string; always_on: Json; judged_listing: boolean; judgment: Json; flags: Json;
        pass: Json; coverage: Json; offsets: Json; proof: Json; cuts: Json; recovery: Json; copies: Json;
    });
}

function listingOf(token: object, input: Input, clock: ClockAlternative) {
    const owner = recording();
    if (!owner || owner.token !== token) return;
    const bound = owner.outputs.get(clock.assessment);
    if (!bound || !bound.result.has(clock.result) || bound.ledger !== canonical(clock.assessment.proof_ledger ?? null)) return;
    const evidence = input.deeper ? bound.deeper : bound.saved;
    if (!evidence || evidence.proof.some(p => p.short !== input.short)
        || evidence.pass.some(p => p.wait !== undefined && p.wait !== input.pass?.wait)) return;
    const output = ordinaryOutputControls(clock, input.config);
    return snapshot({
        ...output, ...evidence, origin: clock.maker, always_on: clock.result.always_on_reasons ?? {},
        period: { listed: output.period, judged: evidence.period },
        counter: { listed: output.counter, judged: evidence.counter },
        judgment: { starts: evidence.judgment, controls: bound.controls, verdict: clock.verdict,
            wait: clock.judged_output_wait ?? null, rounded: clock.rounded ?? null, ledger: bound.ledger },
    });
}

// Bind the build digest and the version used to open the ordinary model in the heavy entry.
export function workerProtocolFor(engine: string, model: string) {
    return function workerVerificationProtocol(input: Input): Protocol | undefined {
        try {
            const owner = recording();
            if (!owner?.worker || !/^[a-f0-9]{64}$/.test(engine) || !model || input.model !== model
                || owner.short !== input.short || !validDispatch(input)) return;
            const key = dispatch(input);
            if (input.deeper) {
                if (input.stage !== "improve" || input.config.overrides?.search_for_fewer_wake_ups !== true
                    || (owner.stage !== "default" && owner.stage !== "find") || key !== owner.dispatch) return;
            } else {
                if (owner.stage !== input.stage || canonical(input.config) !== owner.worker.config
                    || (owner.dispatch !== undefined && owner.dispatch !== key)) return;
                owner.dispatch = key;
            }
            const { config, short, context, pass, task } = input;
            const settings = snapshot({
                task, short, pass: pass ?? null, primary_stable: context?.primary_stable ?? null,
                prove_start_phases: owner.worker.phases,
                record_proof: shouldRecordProof(config, { record_proof_replay: owner.worker.replay }),
                confirmation_cut: owner.settings.confirmation_cut, incumbent: null,
                check_start_dependence: config.overrides?.check_start_dependence === true,
                copies: config.setpoint.copies ?? 1, disturbance_trials_on_copies: config.overrides?.disturbance_trials_on_copies !== false,
            });
            const token = owner.token;
            return { engine, wait: pass?.wait ?? null, settings: settings as unknown as Json,
                listing: (clock: ClockAlternative) => listingOf(token, input, clock) as unknown as ReturnType<Protocol["listing"]> };
        } catch {
            return;
        }
    };
}
