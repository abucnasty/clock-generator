import { expect, test } from "vitest";
import type { Config } from "../../../config";
import type { ClockAlternative } from "../../alternatives/alternatives-types";
import type { AsBuiltRun } from "../../trial/trial-as-built";
import type { StartTrace } from "./coverage";
import { ordinaryPlan } from "./ordinary-plan";
import { bindJudgment } from "./provenance";
import { observeVerification, recordListing, recordStarts, verificationRequest, type VerificationEvent } from "./record";
import { bindOutputControls } from "./worker-controls";
import { ORDINARY_MODEL_VERSION } from "..";
import { workerProtocolFor } from "./worker-protocol";

test("rounded fallback retains the actual prefix without crediting the listed clock", () => {
    const config = { inserters: [], setpoint: { copies: 2 } } as unknown as Config;
    const events: VerificationEvent[] = [];
    observeVerification(event => events.push(event), () => verificationRequest(config, { record_proof_replay: true }, () => {
        const request = { prove_selected_clock: false, prove_start_phases: false, confirmation_cut: true };
        const plan = ordinaryPlan(request, "default", { kind: "quick" }, {
            cycle: { numerator: 49, denominator: 2 }, pickup_phase_cycles: false, pickups: () => [],
        });
        const trace: StartTrace = {
            period: 24.5, counter: plan.counter, requested_offsets: plan.offsets, requested_phases: 12,
            long_run_ticks: 0, pickup_phase_cycles: false, pickups: [], mode: "sampled", exhaustive_requested: false,
            effective_phases: 12, reused_first_span: false, reused_long_run: false, judged_offsets: [0, 2],
        };
        const check = { holds: false, actual_output_items: 0, start_phases_checked: 2, failed_start_offset: 2 };
        bindJudgment(check, trace);
        const run = { check, result: {}, stock: { secret: "no transport" } } as unknown as AsBuiltRun;
        recordStarts(plan, { run, trace }, config, "controls");
        const clock = { maker: "maker", rounded: { window_cycle_ticks: 24, tried_on_its_window_cycle: false },
            assessment: { holds: false, disturbance_trial: null }, result: { stability_check: { as_built: check },
                clock_windows: {}, output_cycle_plan: {}, simulation_duration: { ticks: 24.5 } },
        } as unknown as ClockAlternative;
        bindOutputControls(clock, config, new Map(), new Set());
        recordListing(clock, undefined, { copies_skipped: true, early_stop: false },
            () => [{ loss: "none" }, { loss: "none", copies_run: 1, reading: 0, layout_index: 0 }], check);
        expect(events[events.length - 1]).toMatchObject({ kind: "listing", comparison: undefined, facts: { starts: { trace: null } } });
        const protocol = workerProtocolFor("b".repeat(64), ORDINARY_MODEL_VERSION)({
            task: "primary", stage: "default", signatures: [], finding: false,
            unrestricted: false, model: ORDINARY_MODEL_VERSION, deeper: false, config,
            context: { swings: 1, window_cycle_ticks: 24, primary_stable: false },
        })!;
        const row = protocol.listing(clock);
        expect(row).toMatchObject({ judged_listing: false, flags: { copies_skipped: true },
            offsets: [{ judged_offsets: [0, 2] }], period: { listed: 24, judged: [{ ticks: 24.5 }] },
            coverage: [{ coverage: "failed" }], copies: [{ copies_run: 1 }] });
        expect(JSON.stringify(row)).not.toContain("no transport");
    }));
});
