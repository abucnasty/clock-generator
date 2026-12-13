import { describe, expect, it } from "vitest";
import { isPlainData } from "../common/plain-data";
import type { Config } from "../config";
import { internalTerminalSwingCount, maximumOutputWait, nextOutputSwingPass, outputSwingLimitInsights, qualifiesAtOutputWait, swingCountAllowed,
    withInternalTerminalSwingCount, withoutInternalTerminalSwingCount, type OutputSwingPass } from "./output-swing-pass";
import { swingCountsListed } from "./planner/window-cycles";
import type { OutputLinesEvidence } from "./plan/core-result";

const pass: OutputSwingPass = {
    wait: 0,
    limit: { through_count: 2, wait: 6, swing_ticks: 12,
        placement: { belt: 1, tiles: 1, sender: "buffer", receiver: "main", copy: 2, upstream_copy: 1 } },
};

describe("the output swing passes", () => {
    it("keeps above-plan counts from the frozen listing when others are skipped", () => {
        expect(swingCountsListed(3, 3, false, 120)).toEqual({ lower: [2, 1], higher: [4, 5, 6] });
        expect(swingCountsListed(3, 3, false, 120, pass)).toEqual({ lower: [], higher: [4, 5, 6] });
        expect(swingCountAllowed(pass, 2)).toBe(false);
        expect(swingCountAllowed(pass, 3)).toBe(true);
        expect(swingCountAllowed({ ...pass, wait: 6 }, 2)).toBe(true);
    });

    it("uses newly observed waits to select the smallest next tolerance", () => {
        const seen = new Set<number>();
        expect(nextOutputSwingPass(pass, [{ verdict: "stable", judged_output_wait: 4 }], seen)).toBe(4);
        expect(nextOutputSwingPass({ ...pass, wait: 4 }, [], seen)).toBe(6);
        expect(nextOutputSwingPass({ ...pass, wait: 6 }, [{ verdict: "stable", judged_output_wait: 9 }], seen)).toBe(9);
        expect(nextOutputSwingPass({ ...pass, wait: 9 }, [{ verdict: "stable", judged_output_wait: 15 }], seen)).toBeNull();
    });

    it("requires a holding copy verdict and a finite wait at or below tolerance", () => {
        expect(qualifiesAtOutputWait({ verdict: "stable", judged_output_wait: 0 }, 0)).toBe(true);
        expect(qualifiesAtOutputWait({ verdict: "stable", judged_output_wait: 2 }, 0)).toBe(false);
        expect(qualifiesAtOutputWait({ verdict: "no recovery", judged_output_wait: 2 }, 2)).toBe(true);
        expect(qualifiesAtOutputWait({ verdict: "unstable", judged_output_wait: 0 }, 2)).toBe(false);
        expect(qualifiesAtOutputWait({ verdict: "stable", judged_output_wait: "open" }, 12)).toBe(false);
        expect(qualifiesAtOutputWait({ verdict: "stable" }, 12)).toBe(false);
    });

    it("keeps a wait cut off at the end of the judged run open", () => {
        const evidence: OutputLinesEvidence = { statuses: [{ copy: 2, inserter: 2, status: "graph" }], window: [100, 200],
            deliveries: [], misses: [], waits: [{ copy: 2, inserter: 2, line: "buffer", start: 197, recovery: "open", join: null }] };
        expect(maximumOutputWait(evidence)).toBe("open");
        expect(maximumOutputWait({ ...evidence, waits: [] })).toBe(0);
    });

    it("formats singular and plural tick counts in the output belt wait insight", () => {
        const placement = pass.limit.placement;
        expect(outputSwingLimitInsights({ wait: 1, skipped: [1], placement })[0]?.what)
            .toBe("This clock holds with up to 1 tick of wait. Swing counts skipped during the search were 1.");
        expect(outputSwingLimitInsights({ wait: 12, skipped: [1, 2], placement })[0]?.what)
            .toBe("This clock holds with up to 12 ticks of wait. Swing counts skipped during the search were 1, 2.");
        expect(outputSwingLimitInsights({ wait: null, skipped: [], placement })[0]?.what)
            .toBe("No clock held with a wait within one swing. The search tried all swing counts.");
    });

    it("keeps internal terminal swing overrides plain data when output lines are absent or stripped", () => {
        const without_lines = withInternalTerminalSwingCount({ overrides: { derive_clock_windows: false } } as Config, 2);
        expect(isPlainData(without_lines.overrides)).toBe(true);
        expect(internalTerminalSwingCount(without_lines.overrides)).toBe(false);

        const with_lines = withInternalTerminalSwingCount({ output_lines: {}, overrides: { derive_clock_windows: false } } as Config, 2);
        expect(internalTerminalSwingCount(with_lines.overrides)).toBe(true);
        const stripped = withoutInternalTerminalSwingCount(with_lines.overrides);
        expect(isPlainData(stripped)).toBe(true);
        expect(internalTerminalSwingCount(stripped)).toBe(false);
    });
});
