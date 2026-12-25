import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import type { FactorioData } from "../../data/factorio-data-types";
import { importBlueprint, type ImportBuild, type ImportInputs } from "../../import";

/**
 * The map positions of the shared-lane takers of the two sample configs with a part copy on lanes of more than one taker
 * (Utility 480 LDS, and Inserter crafting 240, which the 220 part copy variant is made from) are those a one-copy import
 * of their source scaffold gives. The import numbers entities its own way, so each config inserter is matched to the
 * import's by its ends:
 * - Utility 480 LDS: config inserter i is import inserter i + 5 (the import's first five are the scaffold's chest
 *   feeders, which the config has not); the machines have the same ids, the belts are matched by their lanes' items.
 * - Inserter crafting 240: the harness's own structural match of the one-copy recording (`matchRecordingToConfig`), whose
 *   numbers are the import's. Arms 1 and 2, and 3 and 4, are wired alike; that match keeps the config's order upstream first.
 */
const ENGINE = path.resolve(__dirname, "../../..");
const DATA = JSON.parse(fs.readFileSync(path.join(ENGINE, "resources", "data-filtered.json"), "utf8")) as FactorioData;
const NO_RESEARCH = { profile: "No research", template: "no-research",
    bonuses: { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0, recipes: {} } } as ImportInputs["research"];

function imported(config_file: string, item: { name: string; quality: string }): ImportBuild {
    const text = fs.readFileSync(config_file.replace(/\.json$/, ".scaffold"), "utf8").trim();
    const outcome = importBlueprint(text, { research: NO_RESEARCH, answers: {}, setpoint: { item: item as never, copies: 1 } }, DATA);
    if (outcome.kind !== "build") throw new Error(`the import of ${config_file}: ${outcome.problem}`);
    return outcome;
}

const CASES = [
    {
        name: "Utility 480 LDS", file: config_paths.UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN, item: { name: "utility-science-pack", quality: "normal" },
        importOf: (id: number) => id + 5, belts: { 1: 2, 2: 3, 3: 4, 4: 5, 5: 1 } as Record<number, number>,
        machines: (id: number) => id, takers: [1, 2, 11, 14, 15, 16, 17, 28, 29],
    },
    {
        name: "Inserter crafting 240", file: config_paths.INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK, item: { name: "inserter", quality: "normal" },
        importOf: (id: number) => ({ 1: 14, 2: 18, 3: 17, 4: 22, 5: 20, 6: 15, 7: 19, 8: 13, 9: 23, 10: 16, 11: 21 } as Record<number, number>)[id],
        belts: { 1: 1, 2: 3, 3: 4, 4: 2 } as Record<number, number>,
        machines: (id: number) => ({ 1: 4, 2: 1, 3: 5, 4: 3, 5: 2, 6: 6 } as Record<number, number>)[id], takers: [1, 2, 3, 4, 8],
    },
];

describe("the shared-lane takers of the part-copy samples stand where their scaffold puts them", () => {
    for (const c of CASES) {
        it(`${c.name}: every config inserter has its import inserter's ends, and every shared-lane taker its position`, async () => {
            const config = await loadConfigFromFile(c.file);
            const build = imported(c.file, c.item);
            const end = (e: { type: string; id: number }, mapped: boolean) =>
                `${e.type}:${!mapped ? e.id : e.type === "belt" ? c.belts[e.id] : e.type === "machine" ? c.machines(e.id) : e.id}`;
            const placed: number[] = [];
            config.inserters.forEach((inserter, index) => {
                const id = inserter.id ?? index + 1;
                const twin = build.inserters.find(it => it.id === c.importOf(id))!;
                expect([end(inserter.source, true), end(inserter.sink, true)], `config inserter ${id}`).toEqual([end(twin.source, false), end(twin.sink, false)]);
                if (inserter.position !== undefined) {
                    expect(inserter.position, `config inserter ${id}`).toEqual(twin.position);
                    placed.push(id);
                }
            });
            // the config places exactly its belt takers, and no other field of theirs comes from the import
            expect(placed).toEqual(c.takers);
            expect(config.inserters.filter(inserter => inserter.source.type === "belt").map((inserter, _, all) => inserter.id ?? config.inserters.indexOf(inserter) + 1).sort((a, b) => a - b))
                .toEqual(c.takers);
        });
    }
});
