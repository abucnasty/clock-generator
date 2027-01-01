import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { compareToRecord, summaryOf, type RecordedClock } from "../../../tests/import/paste-clock/paste-clock-helpers";
import { pastedCase } from "../../../tests/import/paste-clock/pasted-builds";
import { generateQuietClockAlternatives } from "../../crafting/alternatives/alternatives";

const record = JSON.parse(readFileSync(path.resolve(__dirname, "../../../record/config-ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END.json"), "utf8")) as RecordedClock;

it("gives a pasted build with a pickup in front of a straight belt's last tile the clock of its sample", () => {
    const { settled, config, pairing } = pastedCase("electronic-circuit-2-front-straight-end");
    expect(settled.unanswered).toEqual([]);
    expect(pairing!.failures).toEqual([]);
    const summary = summaryOf(generateQuietClockAlternatives(config));
    expect(summary).not.toBeNull();
    const comparison = compareToRecord(summary!, record, pairing!.ids);
    expect(comparison.state, comparison.differences.join("; ")).toMatch(/^equal/);
});
