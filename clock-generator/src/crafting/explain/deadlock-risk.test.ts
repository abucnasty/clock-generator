import { beforeAll, describe, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import type { Config } from "../../config/schema";
import { deadlockRiskNote, describeSharedItem, sharedItemDeadlockRisks } from "./deadlock-risk";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";

const risksOf = (config: Config) => sharedItemDeadlockRisks(createEntityRegistryFromConfig(structuredClone(config)));

// Utility science: inserter 1 brings flying robot frames and low density structures off one belt, inserter 2 low
// density structures and processing units off another, both into the one machine. Recorded in Factorio on
// under uneven output swings with backed-up belts: the machine held 16 processing units and 16 low
// density structures and no frames, inserter 1 held 12 low density structures, and nothing moved in 53 window cycles.
describe("the deadlock risk of two inserters that bring the same item", () => {
    let utility_science: Config;

    beforeAll(async () => {
        utility_science = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_120);
    });

    it("is a machine with an inserter that brings two items, where another inserter brings one of the same", () => {
        expect(risksOf(utility_science)).toEqual([{
            machine_id: 1,
            machine: "assembling machine 3 that makes utility science pack",
            item: { name: "low-density-structure", quality: "normal" },
            inserters: [
                { inserter_id: 1, other_items: [{ name: "flying-robot-frame", quality: "normal" }] },
                { inserter_id: 2, other_items: [{ name: "processing-unit", quality: "normal" }] },
            ],
        }]);
    });

    it("is read off the build without its filters too: what an inserter brings is what its belt has of what its machine takes", () => {
        const unfiltered: Config = { ...utility_science, inserters: utility_science.inserters.map(({ filters: _filters, ...inserter }) => inserter) as Config["inserters"] };
        expect(unfiltered.inserters.some(inserter => "filters" in inserter)).toBe(false);
        expect(risksOf(unfiltered)).toEqual(risksOf(utility_science));
    });

    it("says which two inserters share which item, and what else each brings", () => {
        const [risk] = risksOf(utility_science);
        expect(describeSharedItem(risk)).toBe(
            "Inserters 1 and 2 both bring low density structure to the assembling machine 3 that makes utility science pack; inserter 1 also brings flying robot frame, inserter 2 processing unit.");
        expect(deadlockRiskNote([risk])).toContain("Deadlock risk: Inserters 1 and 2 both bring low density structure to the assembling machine 3 that makes utility science pack");
        expect(deadlockRiskNote([])).toBeNull();
    });

    it("names a machine without a kind by its number in the sentence", () => {
        const [risk] = risksOf(utility_science);
        expect(describeSharedItem({ ...risk, machine: "machine 2 that makes utility science pack" }))
            .toMatch(/ both bring low density structure to machine 2, which makes utility science pack; inserter 1 also brings/);
    });

    it("is not there when the item is brought by one inserter only", () => {
        // the low density structures of inserter 2 taken out of its filters: only inserter 1 brings them
        const one_bringer: Config = { ...utility_science, inserters: utility_science.inserters.map(inserter =>
            inserter.id === 2 ? { ...inserter, filters: [{ name: "processing-unit", quality: "normal" }] } : inserter) as Config["inserters"] };
        expect(risksOf(one_bringer)).toEqual([]);
    });

    it("is not there when neither of two inserters that bring the same item brings anything else", () => {
        const only_shared: Config = { ...utility_science, inserters: utility_science.inserters.map(inserter =>
            inserter.id === 1 || inserter.id === 2 ? { ...inserter, filters: [{ name: "low-density-structure", quality: "normal" }] } : inserter) as Config["inserters"] };
        expect(risksOf(only_shared)).toEqual([]);
    });

    it("is on no other sample that generates", async () => {
        const with_risk: string[] = [];
        for (const [key, path] of Object.entries(config_paths)) {
            if (risksOf(await loadConfigFromFile(path)).length > 0) {
                with_risk.push(key);
            }
        }
        expect(with_risk).toEqual(["UTILITY_SCIENCE_120"]);
    });
});
