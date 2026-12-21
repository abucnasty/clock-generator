import { describe, expect, it } from "vitest";
import { configurationFromImport } from "./configuration-from-import";
import type { ResearchBlock } from "../config/research-block";

const none = { target: false, machines: false, drills: false, inserters: false, belts: false, chests: false };
const incoming = { machines: [{ id: 1 }], drills: [], inserters: [{}], belts: [{ id: 2 }], chests: [] };

describe("configurationFromImport", () => {
    it("asks for a selected target that is not supplied, and never invents one", () => {
        const asked = configurationFromImport({ selections: { ...none, target: true }, incoming, target_supplied: false });
        expect(asked).toMatchObject({ kind: "input", missing: "target", without: { kind: "ready", setpoint: "base" } });
        expect(configurationFromImport({ selections: { ...none, target: true }, incoming, target_supplied: true }))
            .toMatchObject({ kind: "ready", setpoint: "target" });
    });

    it("keeps a selected empty list in an ordinary paste and replaces it in an explicit split", () => {
        const selections = { ...none, machines: true, chests: true };
        expect(configurationFromImport({ selections, incoming, target_supplied: false }))
            .toMatchObject({ replaced: { machines: true, chests: false }, research: "clear" });
        expect(configurationFromImport({ selections, incoming, target_supplied: false, policy: "complete-candidate" }))
            .toMatchObject({ replaced: { machines: true, chests: true } });
        expect(configurationFromImport({ selections: none, incoming, target_supplied: false })).toMatchObject({ research: "keep" });
    });

    it("writes the blueprint's research for the rows it writes only", () => {
        const research: ResearchBlock = {
            profile: "My game",
            template: "all-finite-research",
            bonuses: { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0, recipes: {} },
            base: { machines: [{ id: 1, recipe: "steel-plate", productivity: 0 }, { id: 3, recipe: "steel-plate", productivity: 0 }],
                drills: [], silos: [], inserters: [], belts: [{ id: 2 }] },
        };
        const decision = configurationFromImport({ selections: { ...none, machines: true }, incoming, target_supplied: false, research });
        expect(decision).toMatchObject({ research: { base: { machines: [{ id: 1 }], belts: [] } } });
        expect(configurationFromImport({ selections: none, incoming, target_supplied: false, research })).toMatchObject({ research: "keep" });
    });
});
