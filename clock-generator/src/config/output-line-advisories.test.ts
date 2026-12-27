import { describe, expect, it } from "vitest";
import { OUTPUT_LINE_ADVISORY_COPY, outputLineFallbackFact } from "./output-line-advisories";
import type { OutputLinesFallback } from "./output-lines";

const OLD_DROP_PLACEMENT = {
    title: "These drops need a straight belt beside the inserter",
    why: "The simulator uses a simpler drop for this inserter position.",
    fix: "Use a straight belt beside the inserter or check these drops in Factorio.",
};
/** The reasons an older import wrote for a drop that it had no spot for */
const OLD_REASONS = [
    "An inserter of this line drops onto a splitter; that is not modelled.",
    "An inserter of this line drops onto a belt curve; that is not modelled.",
    "An inserter of this line drops onto a loader; that is not modelled.",
    "An inserter of this line drops in line onto a straight belt from upstream, and such a drop has no measured spot.",
    "An inserter of this line drops in line onto a straight belt from downstream, and such a drop has no measured spot.",
];
const textOf = (row: Pick<OutputLinesFallback, "rule" | "reason" | "cause">) => {
    const kind = outputLineFallbackFact({ inserter: 1, copy: 1, ...row }).kind;
    return kind === null ? null : { kind, ...OUTPUT_LINE_ADVISORY_COPY[kind] };
};

describe("the advisory of a drop that the import has no spot for", () => {
    it("keeps the old text for a saved fallback with the cause drop-placement", () => {
        for (const reason of OLD_REASONS) {
            expect(textOf({ rule: "drop-no-rule", reason, cause: "drop-placement" }), reason).toEqual({ kind: "drop-placement", ...OLD_DROP_PLACEMENT });
        }
    });

    it("keeps the old text for each old reason saved without a cause", () => {
        for (const reason of OLD_REASONS) expect(textOf({ rule: "drop-no-rule", reason }), reason).toEqual({ kind: "drop-placement", ...OLD_DROP_PLACEMENT });
    });

    it("gives a drop onto a splitter or a loader that a new import writes the new text", () => {
        for (const reason of OLD_REASONS.slice(0, 3).filter(text => !text.includes("curve"))) {
            expect(textOf({ rule: "drop-no-rule", reason, cause: "splitter-or-loader-drop" }), reason).toEqual({
                kind: "splitter-or-loader-drop",
                title: "These drops land on a splitter or a loader",
                why: "The simulator uses a simpler drop for this inserter position.",
                fix: "Use a belt or an underground belt beside the inserter, or check these drops in Factorio.",
            });
        }
    });
});
