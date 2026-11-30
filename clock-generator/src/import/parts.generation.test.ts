import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { parseConfig } from "../config/loader";
import { generateClockAlternatives } from "../crafting/generate-blueprint";
import type { FactorioData } from "../data/factorio-data-types";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";
import { pasteConfigOf, summaryOf, type ClockSummary } from "./paste-clock/paste-clock-helpers";

const ENGINE = path.resolve(__dirname, "../..");
const TEXT = fs.readFileSync(path.join(ENGINE, "src/import/fixtures/parts/chemical-blade.scaffold"), "utf8");
const DATA = JSON.parse(fs.readFileSync(path.join(ENGINE, "resources/data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH = JSON.parse(fs.readFileSync(path.join(ENGINE, "src/import/fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];
const quiet = { log() {}, info() {}, warn() {}, error() {}, debug() {} };
function settled(supply?: string): ImportBuild {
    const answers: Record<string, string> = {
        "lane-item:83:1": "engine-unit", "lane-item:83:2": "sulfur",
        ...(supply !== undefined && { "lane-supply:24:2": supply }),
    };
    for (let round = 0; round < 20; round++) {
        const build = importBlueprint(TEXT, { research: RESEARCH, answers, selection: [100, 105, 110] }, DATA);
        if (build.kind !== "build") throw new Error(build.problem);
        if (build.questions.length === 0) return build;
        for (const q of build.questions) answers[q.key] = q.kind === "lane-export" ? "10" : q.kind === "lane-sharing" ? "per_copy" : q.candidates[0];
    }
    throw new Error("questions did not settle");
}

it("generates identical chemical-science cut clocks at capacity and one tenth capacity", async () => {
    const base = settled();
    expect(base.selection?.units).toEqual([100, 105, 110]);
    const capacity = base.selection!.lanes.find(l => l.line === 24 && l.lane === 2)!.capacity;
    expect(capacity).toBe(120); // All research, turbo belt, stacks 4: the stated rate below is 12/s.
    const results: { supply: number | null; clock: ClockSummary | null; refusal: string | null }[] = [];
    for (const supply of [undefined, String(capacity / 10)]) {
        const build = supply === undefined ? base : settled(supply);
        let clock: ClockSummary | null = null;
        let refusal: string | null = null;
        try {
            const config = await parseConfig(JSON.stringify(pasteConfigOf(build, { item: "chemical-science-pack", copies: 1, items_per_second: 0.5 })));
            clock = summaryOf(generateClockAlternatives(config, { logger: quiet }));
        } catch (error) {
            refusal = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        }
        results.push({ supply: supply === undefined ? null : Number(supply), clock, refusal });
        expect(clock !== null || (refusal !== null && refusal.length > 0)).toBe(true);
    }
    console.log(JSON.stringify({ capacity, results, equalClocks: results.every(r => r.clock !== null) ? JSON.stringify(results[0].clock) === JSON.stringify(results[1].clock) : null }));
    expect(results).toHaveLength(2);
    expect(results.map(r => r.refusal)).toEqual([null, null]);
    expect(results[0].clock).not.toBeNull();
    expect(results[1].clock).toEqual(results[0].clock);
});
