import { observeVerification, type VerificationEvent } from "./record";
import { expect, test, vi } from "vitest";
import { sample } from "../../../../tests/configs/circuit-two-chests";
import { parseConfigFromObject } from "../../../config/config-browser";
import { generateClockAlternatives } from "../../alternatives/alternatives";
import { quiet } from "../../generate-blueprint-test-helpers";
import { generateStaged, resumeStaged } from "../../alternatives/staged";
import * as checks from "../../trial/trial-as-built";
import { config_paths } from "../../../config/config-paths";
import { loadConfigFromFile } from "../../../config/loader";
import { planClockAlternatives } from "../../alternatives/alternatives-plan";
import { ordinaryOutputControls } from "./worker-controls";
import { leaveOutBackwardScheduling } from "../../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

// These start counts describe the circuit-2 fixture. They do not determine the protocol. From Improve on the fixture's selected clock is
// the Time Study one, which its maker confirms from 112 starts at every stage.
test.each([
    ["default", 112], ["find", 12], ["find+improve", 112], ["full", 112],
    ["resume-improve", 112], ["resume-optimize", 112],
] as const)("retains the selected circuit-2 evidence at %s", (stage, starts) => {
    // Check the source API before loading the compiled helper.
    expect(checks.observedAsBuiltCheck).toBeTypeOf("function");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { trialFactsOf } = require("../../../../dist/crafting/search/verification/facts.js") as typeof import("./facts");
    const config = parseConfigFromObject(sample());
    const options = { logger: quiet };
    const improves = stage === "find+improve" || stage === "resume-improve";
    const resume = vi.fn(resumeStaged);
    const events: VerificationEvent[] = [];
    const capture = (event: VerificationEvent) => events.push(event);
    const staged = observeVerification(capture, () => stage === "default" ? undefined
        : stage === "resume-improve" ? resume(config, "improve", options)
        : stage === "resume-optimize" ? resume(config, "optimize", options)
        : generateStaged(config, { ...options, stages: stage, policy: { version: "fio-1" } }));
    if (stage === "resume-optimize") expect(resume).toHaveBeenCalledWith(config, "optimize", options);
    else if (stage === "resume-improve") expect(resume).toHaveBeenCalledWith(config, "improve", options);
    else expect(resume).not.toHaveBeenCalled();
    if (staged) {
        // The landed Optimize resume requests Full, including its preceding Find.
        expect(staged.stage_results.map(s => s.stage)).toEqual(stage === "find" ? ["find"]
            : ["find", improves ? "improve" : "full"]);
        expect(staged.ledger.reconciled).toBe(true);
    }
    const result = staged?.legacy ?? observeVerification(capture, () => generateClockAlternatives(config, options));
    const recommended = result.order.find(i => result.alternatives[i].qualification?.qualifies);
    expect(recommended).toBeDefined();
    expect(result.recommendation).toBe(recommended);
    const clock = result.alternatives[result.selected_index];
    const listing = events.find(event => event.kind === "listing" && event.facts.starts?.check === clock.result.stability_check.as_built);
    if (listing?.kind !== "listing") throw Error("missing original listing");
    const actual = events.find(event => event.kind === "starts" && event.trace === listing.facts.starts?.trace);
    if (actual?.kind !== "starts") throw Error("missing original check");
    expect(actual.plan.stage).toBe(stage === "default" || stage === "find" ? stage : improves ? "improve" : "full");
    expect(actual.diagnostics.coverage).toBe("sampled");
    expect(actual.trace.judged_offsets).toEqual(actual.plan.offsets);
    expect(actual.trace.judged_offsets).toHaveLength(starts);
    const facts = trialFactsOf(clock);
    expect(facts.starts).toMatchObject({ checked: starts, status: "sampled", check: { holds: true } });
    expect(facts.starts?.check.confirmation_cut).toBeUndefined();
    expect(facts.recovery.status).toBe("complete");
    expect(facts.rates.items_per_second).toBeCloseTo(2);
    expect(facts.proof?.rows.some(row => row.part === "long_run")).toBe(true);
    expect(facts.proof?.rows.some(row => row.part === "recovery" && row.status !== "not_tried")).toBe(true);
    expect(facts.events.wake_ups?.ticks).toBeGreaterThan(0);
    expect(facts.events.wake_ups?.value).toBeGreaterThan(0);
    expect(facts.events.signals?.value).toBeGreaterThan(0);
    expect(facts.events.signals?.ticks).toBe(facts.events.wake_ups?.ticks);
    expect(facts.events.wake_ups?.first_tick).toBeNull();
});

test("the ordinary generator binds its original checks, reused starts, losses and selected listing", async () => {

    const config = parseConfigFromObject(sample());
    const events: import("./record").VerificationEvent[] = [];
    const result = observeVerification(event => events.push(event), () => generateClockAlternatives(config, { logger: quiet }));
    const selected = result.alternatives[result.selected_index];
    expect(events.some(e => e.kind === "starts" && e.plan.prior && e.diagnostics.observed !== "different")).toBe(true);
    expect(events.some(e => e.kind === "loss" && !e.reused && e.reports.length)).toBe(true);
    const match = events.find(e => e.kind === "listing" && e.facts.starts?.check === selected.result.stability_check.as_built);
    if (match?.kind !== "listing") throw new Error("missing selected occurrence");
    expect(match.facts.starts?.trace?.requested_phases).toBe(112);
    expect(match.facts.events.wake_ups?.first_tick).toEqual(expect.any(Number));
    expect(match.comparison?.span).toBe("long_run");
});

test("a really generated clock keeps its routes and windows in ordinary output controls outside diagnostics", async () => {
    const config = await loadConfigFromFile(config_paths.ELECTRONIC_CIRCUIT_2_BELT_CHEST);
    const clock = planClockAlternatives(config, { logger: quiet }).primary!.alternatives[0];
    const controls = ordinaryOutputControls(clock, config);
    expect(controls.routes.length).toBeGreaterThan(0);
    expect(controls.timed).toMatchObject({ windows: clock.result.clock_windows, fuel: clock.result.fuel_hand_room_ticks });
    expect(JSON.parse(JSON.stringify(controls))).toStrictEqual(controls);
    expect(clock).not.toHaveProperty("routes");
    expect(() => ordinaryOutputControls({ ...clock, result: { ...clock.result } }, config)).toThrow();
    expect(() => ordinaryOutputControls(structuredClone(clock), config)).toThrow();
});
