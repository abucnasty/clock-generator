import { expect, it } from "vitest";
import data from "../../resources/data-filtered.json";
import { encodeBlueprintFile } from "../blueprints/serde";
import { ConfigSchema } from "../config/schema";
import { generateClockAlternatives } from "../crafting/alternatives/alternatives";
import { validateConfig } from "../crafting/plan/validate-config";
import { itemRef } from "../data/item-ref";
import type { FactorioData } from "../data/factorio-data-types";
import { pasteConfigOf, summaryOf } from "../../tests/import/paste-clock/paste-clock-helpers";
import research from "./fixtures/parts/all-research.json";
import fixture from "./fixtures/captive-spawner.json";
import { importBlueprint, type ImportInputs } from "./index";

const quiet = { log() {}, info() {}, warn() {}, error() {}, debug() {} };

it("imports a captive biter spawner between two chests, passes Build check and generates a stable clock", () => {
    const text = encodeBlueprintFile({ blueprint: { item: "blueprint", version: 562949954076673, entities: [fixture.spawner, ...fixture.around] } } as never);
    const build = importBlueprint(text, { research: research as ImportInputs["research"], answers: {} }, data as unknown as FactorioData);
    if (build.kind !== "build") throw new Error(JSON.stringify(build));
    const config = ConfigSchema.parse(pasteConfigOf(build, { item: itemRef("biter-egg"), copies: 1, items_per_second: 0.5 }));
    expect(() => validateConfig(config)).not.toThrow();
    const generated = generateClockAlternatives(config, { logger: quiet });
    expect(summaryOf(generated)).toMatchObject({ verdict: "stable", rate: 0.5 });
    expect(generated.alternatives[generated.selected_index].result.stability_check.holds).toBe(true);
});
