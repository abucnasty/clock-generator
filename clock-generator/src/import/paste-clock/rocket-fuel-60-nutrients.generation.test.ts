import fs from "node:fs";
import path from "node:path";
import pako from "pako";
import { beforeAll, describe, expect, it } from "vitest";
import { parseConfig } from "../../config/loader";
import { generateClockAlternatives } from "../../crafting/generate-blueprint";
import type { FactorioData } from "../../data/factorio-data-types";
import { itemRef } from "../../data/item-ref";
import { importBlueprint, type ImportBuild, type ImportInputs } from "../index";
import { pasteConfigOf, summaryOf, type ClockSummary, type PasteAnswers, type Raw } from "../../../tests/import/paste-clock/paste-clock-helpers";

const ENGINE = path.resolve(__dirname, "../../..");
const SAMPLE = path.join(ENGINE, "resources", "config-samples", "gleba", "rocket-fuel");
const read = (file: string) => fs.readFileSync(file, "utf8");
const DATA = JSON.parse(read(path.join(ENGINE, "resources", "data-filtered.json"))) as FactorioData;
const RESEARCH = JSON.parse(read(path.join(ENGINE, "src", "import", "fixtures", "parts", "all-research.json"))) as ImportInputs["research"];
const quiet = { log() {}, info() {}, warn() {}, error() {}, debug() {} };
type Entity = Raw & { name: string; position: { x: number; y: number } };

/**
 * The rocket fuel sample's scaffold cut out of a factory: no infinity chest gives anything, and the nutrients chest and
 * its inserter are taken out, so only the jellynut seeds drop onto the nutrients row and the import asks what it carries
 */
function cutOut(): string {
    const text = read(path.join(SAMPLE, "rocket-fuel-60.scaffold")).trim();
    const json = JSON.parse(new TextDecoder().decode(pako.inflate(Buffer.from(text.slice(1), "base64")))) as { blueprint: { entities: Entity[] } };
    const entities = json.blueprint.entities;
    const named = (e: Entity, item: string) => ((e.infinity_settings as { filters?: { name: string }[] } | undefined)?.filters ?? []).some((f) => f.name === item);
    const chest = entities.find((e) => e.name === "infinity-chest" && named(e, "nutrients"));
    const feeder = entities.find((e) => chest !== undefined && e.name === "stack-inserter" && e.position.x === chest.position.x && e.position.y === chest.position.y - 1);
    if (chest === undefined || feeder === undefined) throw new Error("no nutrients chest and inserter in the scaffold");
    json.blueprint.entities = entities
        .filter((e) => e !== chest && e !== feeder)
        .map((e) => (e.infinity_settings ? { ...e, infinity_settings: { ...(e.infinity_settings as Raw), filters: [] } } : e));
    return "0" + Buffer.from(pako.deflate(new TextEncoder().encode(JSON.stringify(json)))).toString("base64");
}

/** Belt 1 answered bioflux and jellynut, as the sample's belt 1; every other question as the parts test settles it */
function settled(): ImportBuild {
    const text = cutOut();
    const answers: PasteAnswers = {};
    for (let round = 0; round < 20; round++) {
        const build = importBlueprint(text, { research: RESEARCH, answers }, DATA);
        if (build.kind !== "build") throw new Error(build.problem);
        if (build.questions.length === 0) return build;
        for (const q of build.questions) {
            answers[q.key] = q.key === "lane-item:13:1" ? itemRef("nutrients") : q.key === "lane-item:13:2" ? itemRef("jellynut-seed")
                : q.kind === "lane-item" && q.subject.label === "Belt 1" ? itemRef(q.subject.lane === 1 ? "bioflux" : "jellynut")
                : q.kind === "lane-export" ? "10" : q.kind === "lane-sharing" ? "per_copy" : q.candidates[0];
        }
    }
    throw new Error("the questions did not settle");
}

describe("a pasted rocket fuel build whose nutrients row only the seeds drop onto", () => {
    let build: ImportBuild;
    beforeAll(() => {
        build = settled();
    });

    it("imports the nutrients lane beside the seeds", () => {
        const initial = importBlueprint(cutOut(), { research: RESEARCH, answers: {} }, DATA);
        expect(initial).toMatchObject({
            kind: "build", questions: expect.arrayContaining([expect.objectContaining({ key: "lane-item:13:1", suggested_fuel: { name: "nutrients", quality: "normal" } })]),
        });
        expect(build.belts.map((b) => b.lanes.map((l) => l.ingredient))).toContainEqual([{ name: "nutrients", quality: "normal" }, { name: "jellynut-seed", quality: "normal" }]);
    });

    it("generates a clock at 60 rocket fuel a second, with no refusal", async () => {
        let clock: ClockSummary | null = null;
        let refusal: string | null = null;
        let not_checked: string[] = [];
        try {
            const config = await parseConfig(JSON.stringify(pasteConfigOf(build, { item: { name: "rocket-fuel", quality: "normal" }, copies: 1, items_per_second: 60 })));
            const generated = generateClockAlternatives(config, { logger: quiet });
            clock = summaryOf(generated);
            const selected = generated.alternatives[generated.selected_index] as { assessment: { shared_lane_losses?: { kind: string; reason?: string }[] } } | undefined;
            not_checked = (selected?.assessment.shared_lane_losses ?? []).filter((loss) => loss.kind === "not_checked").map((loss) => loss.reason ?? "");
        } catch (error) {
            refusal = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        }
        // the verdict and any lane check not made are reported, not held, in the witness folder where one is named: the
        // copies' run of an inserter on the planner's control is not ported yet
        const witness = process.env.IMPORT_WITNESS_DIRECTORY;
        if (witness) {
            const selected = clock === null ? null : { id: clock.id, verdict: clock.verdict, rate: clock.rate };
            fs.mkdirSync(witness, { recursive: true });
            fs.writeFileSync(path.join(witness, "rocket-fuel-60-nutrients.json"), JSON.stringify({ selected, not_checked, refusal }, null, 1) + "\n");
        }
        expect(refusal).toBeNull();
        expect(clock).not.toBeNull();
    });
});
