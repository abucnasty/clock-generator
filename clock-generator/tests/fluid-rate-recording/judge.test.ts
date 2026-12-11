import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { capture, goodCapture, PERIOD } from "./samples";

const { judge } = createRequire(__filename)("../../scripts/fluid-rate-recording/judge.cjs");

describe.each(["iron", "copper"] as const)("%s fluid recording", metal => {
    it("accepts independent measured periods and both controls", () => {
        const result = judge(goodCapture(metal));
        expect(result).toMatchObject({
            status: "pass",
            healthy: {
                first_repeat: 2,
                periods: [
                    { cycle: 2, counts: { made: 3000, draw: 3000, plates: 450 } },
                    { cycle: 3, counts: { made: 3000, draw: 3000, plates: 450 } },
                ],
            },
            supply: { status: "pass" },
            draw: {
                status: "pass",
                pre_boundary: { counts: { melter_starts: 1, made: 500 } },
                melter_box: { highest_start: 900, lowest_full_output: 1400, highest_full_output: 1400 },
                boundary: { tick: 1501, expected_starts: 3, observed_starts: 0 },
            },
        });
    });

    it("does not join the repeats when only an arm differs", () => {
        const run = capture(metal, 2);
        run.samples[PERIOD + 5].arms[0].x += 0.5;
        expect(judge(run)).toMatchObject({ status: "inconclusive", reason: "no-repeat" });
    });

    it("fails a first repeat at cycle 14", () => {
        const run = capture(metal, 14);
        for (let cycle = 1; cycle <= 12; cycle++) run.samples[(cycle - 1) * PERIOD + 5].arms[0].x += cycle;
        expect(judge(run)).toMatchObject({ status: "mismatch", reason: "repeat-after-13", first_repeat: 14 });
    });

    it("fails a short judged period even when the aggregate reaches target", () => {
        const run = capture(metal, 4, [150, 150, 148, 152]);
        expect(judge(run)).toMatchObject({ status: "mismatch", reason: "period-counts", cycle: 3 });
    });
});

describe("iron observer evidence", () => {
    it("rejects an empty trace", () => {
        const run = capture("iron", 0);
        run.samples.length = 0;
        expect(judge(run)).toMatchObject({ status: "inconclusive", reason: "empty" });
    });

    it("rejects a trace truncated before the second judged cycle", () => {
        const run = capture("iron", 3);
        run.samples.pop();
        expect(judge(run)).toMatchObject({ status: "inconclusive", reason: "truncated" });
    });

    it("rejects a missing intermediate sample", () => {
        const run = capture("iron", 3);
        run.samples.splice(100, 1);
        expect(judge(run)).toMatchObject({ status: "inconclusive", reason: "missed-sample" });
    });

    it("accepts a counter that starts after three leading zero samples", () => {
        const run = goodCapture("iron");
        for (const [index, sample] of run.supply.samples.entries()) {
            sample.counter = index < 3 ? 0 : (index - 3) % PERIOD + 1;
        }
        expect(judge(run)).toMatchObject({ status: "pass", supply: { status: "pass" } });
    });

    it("rejects a counter that never starts at the first tick beyond the startup allowance", () => {
        const run = capture("iron", 3);
        for (const sample of run.samples) sample.counter = 0;
        expect(judge(run)).toMatchObject({
            status: "inconclusive", reason: "clock-counter", tick: run.wired_tick + 3, counter: 0,
        });
    });

    it("rejects a return to zero after the counter has started", () => {
        const run = capture("iron", 3);
        run.samples[2].counter = 0;
        expect(judge(run)).toMatchObject({
            status: "inconclusive", reason: "clock-counter", tick: run.wired_tick + 2, counter: 0,
        });
    });

    it("rejects a forged combined finish count", () => {
        const run = capture("iron", 3);
        for (const sample of run.samples.slice(2 * PERIOD + 151)) sample.melter.finished++;
        expect(judge(run)).toMatchObject({ status: "inconclusive", reason: "counter-decomposition" });
    });

    it("accounts for storage drift when the configured rates are equal", () => {
        const run = capture("iron", 3);
        for (const sample of run.samples.slice(2 * PERIOD + 5800)) {
            sample.caster.box.amount += 20;
            sample.caster.box.fluid = "molten-iron";
        }
        expect(judge(run)).toMatchObject({ status: "mismatch", reason: "period-counts", cycle: 3 });
    });
});

describe("independent copper inputs", () => {
    it("rejects a duplicate segment read", () => {
        const run = capture("copper", 3);
        run.layout.segments.push(structuredClone(run.layout.segments[0]));
        expect(judge(run)).toMatchObject({ status: "inconclusive", reason: "segment-identity" });
    });

    it("rejects a dropped tank", () => {
        const run = capture("copper", 3);
        run.layout.segments[0].members.pop();
        expect(judge(run)).toMatchObject({ status: "mismatch", reason: "caster-port" });
    });

    it("rejects fluid of the wrong type", () => {
        const run = capture("copper", 3);
        run.samples[151].melter.box.fluid = "molten-iron";
        expect(judge(run)).toMatchObject({ status: "mismatch", reason: "wrong-fluid" });
    });

    it("leaves a cut that never reaches its boundary inconclusive", () => {
        const run = goodCapture("copper");
        for (const sample of run.draw.samples) {
            if (sample.melter.status === "full_output") sample.melter.status = "not_enough_space_in_output";
        }
        expect(judge(run)).toMatchObject({ status: "inconclusive", reason: "draw-boundary" });
    });

    it("reports the box range when the draw copy opens already blocked", () => {
        const run = goodCapture("copper");
        for (const [index, sample] of run.draw.samples.entries()) {
            const drained = index > 1 ? 220 : 0;
            sample.melter = {
                ...sample.melter, in_craft: false, finished: 0, bonus: 0, ore: 0, calcite: 0,
                box: { amount: 1600 - drained, fluid: "molten-copper" }, status: "full_output",
            };
            sample.caster.box = { amount: drained, fluid: drained ? "molten-copper" : "" };
        }
        expect(judge(run)).toMatchObject({
            status: "inconclusive", reason: "draw-opened-blocked",
            draw: { control: { melter_box: { highest_start: null, lowest_full_output: 1380, highest_full_output: 1600 } } },
        });
    });
});
