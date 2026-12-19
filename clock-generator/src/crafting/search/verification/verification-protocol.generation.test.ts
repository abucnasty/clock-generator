import { expect, test, vi } from "vitest";
import { sample } from "../../../../tests/configs/kepler-chest";
import { parseConfigFromObject } from "../../../config/config-browser";
import { generateClockAlternatives } from "../../alternatives";
import { quiet } from "../../generate-blueprint-test-helpers";
import { generateStaged, resumeStaged } from "../../staged";
import * as checks from "../../trial-as-built";

// Provisional circuit-2 sentinels for A0. Do not use these counts to choose a protocol.
test.each([
    ["default", 112], ["find", 12], ["find+improve", 12], ["full", 112],
    ["resume-improve", 12], ["resume-optimize", 112],
] as const)("retains the selected circuit-2 evidence at %s", (stage, starts) => {
    // Only load the new built module after an executable red assertion on the existing module.
    expect(checks.observedAsBuiltCheck).toBeTypeOf("function");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { trialFactsOf } = require("../../../../dist/crafting/search/verification/facts.js") as typeof import("./facts");
    const config = parseConfigFromObject(sample());
    const options = { logger: quiet };
    const resume = vi.fn(resumeStaged);
    const staged = stage === "default" ? undefined
        : stage === "resume-improve" ? resume(config, "improve", options)
        : stage === "resume-optimize" ? resume(config, "optimize", options)
        : generateStaged(config, { ...options, stages: stage, policy: { version: "fio-1" } });
    if (stage === "resume-optimize") expect(resume).toHaveBeenCalledWith(config, "optimize", options);
    else if (stage === "resume-improve") expect(resume).toHaveBeenCalledWith(config, "improve", options);
    else expect(resume).not.toHaveBeenCalled();
    if (staged) {
        // The landed Optimize resume requests Full, including its preceding Find.
        expect(staged.stage_results.map(s => s.stage)).toEqual(stage === "find" ? ["find"]
            : ["find", starts === 12 ? "improve" : "full"]);
        expect(staged.ledger.reconciled).toBe(true);
    }
    const result = staged?.legacy ?? generateClockAlternatives(config, options);
    const recommended = result.order.find(i => result.alternatives[i].qualification?.qualifies);
    expect(recommended).toBeDefined();
    expect(result.recommendation).toBe(recommended);
    const clock = result.alternatives[result.selected_index];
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
