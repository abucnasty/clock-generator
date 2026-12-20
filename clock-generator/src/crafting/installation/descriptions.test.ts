import { describe, expect, it } from "vitest";
import Fraction, { fraction } from "../../data-types/fraction";
import { OpenRange } from "../../data-types";
import { ItemSet, itemRef, recipeRef, type ItemQuality } from "../../data/item-ref";
import { fitPlayerDescription, MAX_PLAYER_DESCRIPTION_BYTES, SignalId, wasCut } from "../../blueprints/components";
import { EntityId, ReadableEntityRegistry } from "../../entities";
import { chestDrillDescriptionLines, clockDescriptionLines, deciderWindows, plannedDescriptionLines, shownWindowCycleTicks, turnLine, unplannedDescriptionLines } from "./descriptions";
import { InserterClock } from "../sequence/unplanned-inserter-clock";
import { GENERATOR } from "../../generator";

describe("the description of an enabling combinator", () => {
    const machine = (id: number, recipe: string, quality?: ItemQuality) =>
        ({ entity_id: EntityId.forMachine(id), metadata: { recipe: recipeRef(recipe, quality) } });
    const inserter = (id: number, source: EntityId, sink: EntityId) =>
        ({ entity_id: EntityId.forInserter(id), source: { entity_id: source }, sink: { entity_id: sink } });
    const belt = EntityId.forBelt(1);
    const wagon = EntityId.forChest(1);
    const chest = EntityId.forChest(2);
    const entities = [
        machine(1, "rocket-fuel-from-jelly"),
        machine(2, "jellynut-processing"),
        machine(3, "rocket-fuel-from-jelly"),
        { entity_id: belt, prototype: "turbo-transport-belt" },
        { entity_id: wagon, chest_type: "cargo-wagon" },
        { entity_id: chest, chest_type: "buffer-chest" },
        inserter(1, belt, EntityId.forMachine(1)),
        inserter(2, EntityId.forMachine(1), belt),
        inserter(3, belt, EntityId.forMachine(2)),
        inserter(4, wagon, belt),
        inserter(5, belt, EntityId.forMachine(3)),
        inserter(6, chest, EntityId.forMachine(2)),
        { entity_id: EntityId.forMachine(4), metadata: { recipe: recipeRef("steel-plate"), prototype: "electric-furnace" } },
        { entity_id: EntityId.forChest(3), chest_type: "buffer-chest", prototype: "steel-chest" },
        inserter(7, EntityId.forMachine(4), EntityId.forChest(3)),
        inserter(8, EntityId.forChest(3), EntityId.forMachine(4)),
        { entity_id: EntityId.forDrill(1), meta: { type: "big-mining-drill" }, sink_id: EntityId.forMachine(1) },
        { entity_id: EntityId.forDrill(2), meta: { type: "big-mining-drill" }, sink_id: wagon, item: { name: itemRef("iron-ore") } },
        { entity_id: EntityId.forDrill(3), meta: { type: "big-mining-drill" }, sink_id: chest, item: { name: itemRef("iron-ore") } },
    ];
    const registry = {
        getEntityById: (id: EntityId) => entities.find(entity => entity.entity_id.id === id.id) ?? null,
    } as unknown as ReadableEntityRegistry;
    const values = (ranges: OpenRange[]) => ranges.map(range => OpenRange.from(range.start_inclusive + 1, range.end_inclusive + 1));
    const two_windows = deciderWindows([OpenRange.from(26, 38), OpenRange.from(71, 83)], values);
    /** `swings` is the count of every entity, or one count for each */
    const planned = (ids: EntityId[], swings: Fraction | Fraction[] = fraction(2), windows = two_windows) =>
        plannedDescriptionLines(ids, registry, [{ name: "jelly", quality: "normal" }], ids.map((entity_id, index) => ({ entity_id, swings: Array.isArray(swings) ? swings[index] : swings })), windows, "144");

    it("keeps the summary and purpose of a 48-inserter group in Factorio's 500 bytes", () => {
        const ids = Array.from({ length: 48 }, (_, index) => EntityId.forInserter(1000 + index));
        const group = ids.map((id, index) => inserter(id.number, EntityId.forMachine(index % 2 + 1), EntityId.forBelt(index % 2 + 4)));
        const large_registry = {
            getEntityById: (id: EntityId) => [...entities, ...group].find(entity => entity.entity_id.id === id.id) ?? null,
        } as unknown as ReadableEntityRegistry;
        const description = fitPlayerDescription(plannedDescriptionLines(ids, large_registry, [itemRef("jelly")],
            ids.map((entity_id, index) => ({ entity_id, swings: fraction(index % 2 + 2) })),
            two_windows, "144", turnLine(2, 676, [OpenRange.from(27, 39)], "144"), "B"));
        expect(new TextEncoder().encode(description).length).toBeLessThanOrEqual(MAX_PLAYER_DESCRIPTION_BYTES);
        expect(description.split("\n").slice(0, 4)).toEqual([
            "48 inserters · machines → Belt 4 and Belt 5 [item=jelly] (B)",
            "Wire this output to these inserters with green wire.",
            "2 to 3 swings in 2 enable windows per 144-tick window cycle: open 27–39, 72–84",
            "Group 2 of 676: takes its turn in ticks 27–39 of the 144-tick window cycle. Its combinators stand together, in the order of the turn.",
        ]);
        expect(description).toMatch(/\nSee the wiring reference for the full inserter list\.$/);
        expect(wasCut(description)).toBe(true);
    });

    it("compacts Chemical science group B without losing either route or the swing counts", () => {
        const ids = Array.from({ length: 8 }, (_, index) => EntityId.forInserter(index + 5));
        const machines = Array.from({ length: 8 }, (_, index) => ({
            entity_id: EntityId.forMachine(index + 1),
            metadata: { prototype: "assembling-machine-3", recipe: recipeRef(index < 4 ? "chemical-science-pack" : "engine-unit") },
        }));
        const second_belt = EntityId.forBelt(2);
        const parts = [...machines, { entity_id: belt, prototype: "turbo-transport-belt" },
            { entity_id: second_belt, prototype: "turbo-transport-belt" },
            ...ids.map((id, index) => ({
                ...inserter(id.number, index < 2 ? belt : index < 4 ? second_belt : machines[index].entity_id, machines[index % 4].entity_id),
                filtered_items: new ItemSet((index < 4 ? ["advanced-circuit", "sulfur"] : ["engine-unit"]).map(name => itemRef(name))),
            })),
        ];
        const chemical = { getEntityById: (id: EntityId) => parts.find(entity => entity.entity_id.id === id.id) ?? null } as unknown as ReadableEntityRegistry;
        const description = fitPlayerDescription(plannedDescriptionLines(ids, chemical, ["advanced-circuit", "sulfur", "engine-unit"].map(name => itemRef(name)),
            ids.map((entity_id, index) => ({ entity_id, swings: fraction(index < 4 ? 4 : 2) })),
            deciderWindows([OpenRange.from(50, 58)], values), "352", undefined, "B"));
        expect(description).toContain("8 inserters · Belt 1 and Belt 2 → machines · machines → machines (B)");
        expect(description).toContain("5, 6, 7, 8: [entity=turbo-transport-belt]");
        expect(description).toContain("9, 10, 11, 12: [entity=assembling-machine-3]");
        expect(description).toContain("9, 10, 11, 12: 2; 5, 6, 7, 8: 4");
        expect(wasCut(description)).toBe(false);
    });

    it("keeps all 15 IDs and the three routes master showed for Utility science 320 metered takers group A", () => {
        const assembler = { entity_id: EntityId.forMachine(1), metadata: { recipe: recipeRef("utility-science-pack"), prototype: "assembling-machine-3" } };
        const cryogenic = { entity_id: EntityId.forMachine(4), metadata: { recipe: recipeRef("plastic-bar"), prototype: "cryogenic-plant" } };
        const chemical = { entity_id: EntityId.forMachine(3), metadata: { recipe: recipeRef("flying-robot-frame"), prototype: "assembling-machine-3" } };
        const turbo = { entity_id: EntityId.forBelt(4), prototype: "turbo-transport-belt" };
        const express = { entity_id: EntityId.forBelt(1), prototype: "express-transport-belt" };
        const carrying = (ids: number[], source: EntityId, sink: EntityId, ...items: string[]) =>
            ids.map(id => ({ ...inserter(id, source, sink), filtered_items: new ItemSet(items.map(name => itemRef(name))) }));
        const group = [
            ...carrying([1, 4, 11, 13, 18, 19], assembler.entity_id, turbo.entity_id, "utility-science-pack"),
            ...carrying([2, 3, 10, 12, 20, 21], turbo.entity_id, assembler.entity_id, "flying-robot-frame", "processing-unit"),
            ...carrying([7], express.entity_id, cryogenic.entity_id, "coal"),
            ...carrying([8, 15], cryogenic.entity_id, chemical.entity_id, "plastic-bar"),
        ];
        const parts = [assembler, cryogenic, chemical, turbo, express, ...group];
        const build = { getEntityById: (id: EntityId) => parts.find(entity => entity.entity_id.id === id.id) ?? null } as unknown as ReadableEntityRegistry;
        const ids = group.map(entity => entity.entity_id);
        const lines = plannedDescriptionLines(ids, build, ["utility-science-pack", "flying-robot-frame", "processing-unit", "coal", "plastic-bar"].map(name => itemRef(name)),
            ids.map(entity_id => ({ entity_id, swings: entity_id.number === 7 ? fraction(45, 16) : fraction(12) })),
            deciderWindows([OpenRange.from(0, 323)], values), "324", undefined, "A");
        const description = fitPlayerDescription(lines);
        expect(description).toBe(lines.join("\n"));
        expect(lines[0]).toMatch(/^15 inserters.* \(A\)$/);
        expect(description).toContain("Green wire");
        expect(lines).toContain("1, 4, 11, 13, 18, 19: [entity=assembling-machine-3] → [item=utility-science-pack] → [entity=turbo-transport-belt]");
        expect(lines).toContain("2, 3, 10, 12, 20, 21: [entity=turbo-transport-belt] → [item=flying-robot-frame] [item=processing-unit] → [entity=assembling-machine-3] [recipe=utility-science-pack]");
        expect(lines).toContain("7: [entity=express-transport-belt] → [item=coal] → [entity=cryogenic-plant] [recipe=plastic-bar]");
        expect(description).toMatch(/\b8, 15\b/);
        expect(lines.at(-1)).toBe("See the wiring reference for the full inserter list.");
    });

    it("keeps the individual swing counts in a wiring reference notice when they fit", () => {
        const ids = [1, 2, 3, 4, 5, 6, 7, 8].map(id => EntityId.forInserter(id));
        const long_items = ["flying-robot-frame", "processing-unit", "quantum-processor", "promethium-science-pack",
            "electromagnetic-science-pack", "superconducting-magnet", "low-density-structure", "carbon-fiber", "holmium-plate",
            "tungsten-carbide", "fusion-power-cell", "advanced-circuit", "engine-unit", "utility-science-pack"];
        const group = ids.map(id => id.number === 8
            ? { ...inserter(id.number, wagon, belt), filtered_items: new ItemSet(long_items.map(name => itemRef(name))) }
            : inserter(id.number, belt, EntityId.forMachine(1)));
        const build = { getEntityById: (id: EntityId) => group.find(entity => entity.entity_id.id === id.id) ?? registry.getEntityById(id) } as unknown as ReadableEntityRegistry;
        const lines = plannedDescriptionLines(ids, build, [itemRef("jelly")],
            ids.map(entity_id => ({ entity_id, swings: fraction(entity_id.number < 5 ? 2 : 3) })),
            two_windows, "144");
        const description = fitPlayerDescription(lines);
        expect(description).toBe(lines.join("\n"));
        expect(lines.at(-1)).toBe("See the wiring reference for the full inserter list.");
        expect(lines).toContain("Swings: 1, 2, 3, 4: 2; 5, 6, 7, 8: 3");
    });

    it.each(["planned", "drills", "fuel", "by-product"] as const)("keeps the purpose of a large %s group with long rich text", mode => {
        const ids = Array.from({ length: 48 }, (_, index) => mode === "drills" ? EntityId.forDrill(10000 + index) : EntityId.forInserter(10000 + index));
        const silo = EntityId.forChest(98765);
        const rail = EntityId.forChest(45678);
        const parts = [
            { entity_id: silo, chest_type: "rocket-silo" },
            { entity_id: rail, chest_type: "cargo-wagon" },
            ...ids.map((entity_id, index) => mode === "drills"
                ? { entity_id, meta: { type: "big-mining-drill" }, sink_id: silo, item: { name: itemRef("tungsten-ore") } }
                : inserter(entity_id.number, index % 2 === 0 ? rail : silo, index % 2 === 0 ? silo : rail)),
        ];
        const build = { getEntityById: (id: EntityId) => parts.find(entity => entity.entity_id.id === id.id) ?? null } as unknown as ReadableEntityRegistry;
        const turn = turnLine(675, 676, [OpenRange.from(123456, 345678), OpenRange.from(1, 12345)], "9999.5");
        const windows = deciderWindows([OpenRange.from(123456, 345678)], values,
            { modulus: 99999, signal: SignalId.virtual("signal-Z") }, 16);
        const items = [itemRef("electromagnetic-science-pack", "legendary"), itemRef("promethium-science-pack", "epic"),
            itemRef("quantum-processor", "rare"), itemRef("advanced-circuit", "legendary"), itemRef("superconducting-magnet", "legendary")];
        const moves = ids.map((entity_id, index) => ({ entity_id, swings: fraction(index % 4 + 2) }));
        const lines = mode === "planned" ? plannedDescriptionLines(ids, build, items, moves, windows, "9999.5", turn, "YZ")
            : mode === "drills" ? chestDrillDescriptionLines(ids, build, items, windows, "9999.5", turn, "YZ")
                : unplannedDescriptionLines(ids, build, items,
                    { inserter_id: ids[0], kind: mode, modulus: 99999, own_clock: true, window: OpenRange.from(123456, 345678) },
                    OpenRange.from(123456, 345678), SignalId.virtual("signal-Z"), turn, "YZ");
        const description = fitPlayerDescription(lines);
        expect(new TextEncoder().encode(description).length).toBeLessThanOrEqual(MAX_PLAYER_DESCRIPTION_BYTES);
        const prefix = mode === "fuel" ? "Fuel: " : mode === "by-product" ? "By-product: " : "";
        const noun = mode === "drills" ? "drills" : "inserters";
        expect(description.split("\n")[0]).toMatch(new RegExp(`^${prefix}48 ${noun} · .+ \\(YZ\\)$`));
        expect(description).toMatch(new RegExp(`Wire this output to these ${noun} with green wire\\.|Green wire to ${noun}\\.`));
        expect(description).toContain(turn);
        if (mode === "planned" || mode === "drills") {
            expect(description).toContain("enable windows in 1/16 ticks");
            expect(description).toContain("Repeat every 99999 ticks: [virtual-signal=signal-Z]=clock mod 99999");
        }
    });

    it("names both ends by their icons, the machine it fills with its recipe, and lists a few windows", () => {
        expect(planned([EntityId.forInserter(4)])).toEqual([
            "1 inserter [item=jelly] (4)",
            "Inserter 4: [entity=cargo-wagon] → [item=jelly] → [entity=turbo-transport-belt]",
            "2 swings in 2 enable windows per 144-tick window cycle: open 27–39, 72–84",
        ]);
    });

    it("names a machine the config has no prototype for, and a plain chest, by their ids, a machine with its recipe", () => {
        expect(planned([EntityId.forInserter(2)])[1])
            .toBe("Inserter 2: machine 1 [recipe=rocket-fuel-from-jelly] → [item=jelly] → [entity=turbo-transport-belt]");
        expect(planned([EntityId.forInserter(6)])[1]).toBe("Inserter 6: chest 2 → [item=jelly] → machine 2 [recipe=jellynut-processing]");
    });

    it("names a machine and a chest the config gives a prototype by their icons, the machine it fills with its recipe", () => {
        expect(planned([EntityId.forInserter(7)])[1]).toBe("Inserter 7: [entity=electric-furnace] → [item=jelly] → [entity=steel-chest]");
        expect(planned([EntityId.forInserter(8)])[1]).toBe("Inserter 8: [entity=steel-chest] → [item=jelly] → [entity=electric-furnace] [recipe=steel-plate]");
    });

    it("says once what the inserters of one combinator share, listing the machines that differ only by their ids", () => {
        expect(planned([EntityId.forInserter(5), EntityId.forInserter(1)])).toEqual([
            "2 inserters [item=jelly] (1, 5)",
            "Inserters 1, 5: [entity=turbo-transport-belt] → [item=jelly] → machines 1, 3 [recipe=rocket-fuel-from-jelly]",
            "2 swings each in 2 enable windows per 144-tick window cycle: open 27–39, 72–84",
        ]);
    });

    it("keeps routes to different qualities of the same recipe separate", () => {
        const mixed = [...entities, machine(5, "rocket-fuel-from-jelly", "uncommon"), inserter(9, belt, EntityId.forMachine(5))];
        const mixed_registry = {
            getEntityById: (id: EntityId) => mixed.find(entity => entity.entity_id.id === id.id) ?? null,
        } as unknown as ReadableEntityRegistry;
        const ids = [EntityId.forInserter(1), EntityId.forInserter(9)];
        const lines = plannedDescriptionLines(ids, mixed_registry, [itemRef("jelly")],
            ids.map(entity_id => ({ entity_id, swings: fraction(2) })), two_windows, "144");

        expect(lines.slice(1, 3)).toEqual([
            "Inserter 1: [entity=turbo-transport-belt] → [item=jelly] → machine 1 [recipe=rocket-fuel-from-jelly]",
            "Inserter 9: [entity=turbo-transport-belt] → [item=jelly] → machine 5 [recipe=rocket-fuel-from-jelly,quality=uncommon]",
        ]);
    });

    it("gives the range and each count by who moves it when the inserters of one combinator move different numbers", () => {
        const ids = [EntityId.forInserter(1), EntityId.forInserter(5), EntityId.forInserter(3)];
        expect(planned(ids, [fraction(2), fraction(3), fraction(2)])[3])
            .toBe("2 to 3 swings (inserters 1, 3: 2; inserter 5: 3) in 2 enable windows per 144-tick window cycle: open 27–39, 72–84");
        expect(planned([EntityId.forInserter(4), EntityId.forInserter(5)], [fraction(5, 4), fraction(2)])[3])
            .toBe("1.25 to 2 swings (inserter 4: 1.25; inserter 5: 2) in 2 enable windows per 144-tick window cycle: open 27–39, 72–84");
    });

    it("gives the range and each count of the drills of one combinator that mine different amounts", () => {
        expect(planned([EntityId.forDrill(1), EntityId.forDrill(2), EntityId.forDrill(3)], [fraction(15), fraction(15), fraction(19)]).at(-1))
            .toBe("Mines 240 to 304 (drills 1, 2: 240; drill 3: 304) in 2 enable windows per 144-tick window cycle: open 27–39, 72–84");
    });

    it("gives each route a line under the header when the inserters of one combinator work with different machines", () => {
        expect(planned([EntityId.forInserter(3), EntityId.forInserter(1)])).toEqual([
            "2 inserters [item=jelly] (1, 3)",
            "Inserter 1: [entity=turbo-transport-belt] → [item=jelly] → machine 1 [recipe=rocket-fuel-from-jelly]",
            "Inserter 3: [entity=turbo-transport-belt] → [item=jelly] → machine 2 [recipe=jellynut-processing]",
            "2 swings each in 2 enable windows per 144-tick window cycle: open 27–39, 72–84",
        ]);
    });

    it("gives each inserter the items it moves itself, not those of the whole combinator", () => {
        const carrying = (id: number, source: EntityId, sink: EntityId, ...items: string[]) => ({ ...inserter(id, source, sink), filtered_items: new ItemSet(items.map(name => itemRef(name))) });
        const own = {
            getEntityById: (id: EntityId) => [
                ...entities, carrying(9, belt, EntityId.forMachine(2), "plastic-bar"), carrying(10, belt, EntityId.forMachine(2), "copper-cable", "iron-plate"),
            ].find(entity => entity.entity_id.id === id.id) ?? null,
        } as unknown as ReadableEntityRegistry;
        const lines = plannedDescriptionLines([EntityId.forInserter(9), EntityId.forInserter(10)], own, [{ name: "plastic-bar", quality: "normal" }, { name: "copper-cable", quality: "normal" }, { name: "iron-plate", quality: "normal" }],
            [9, 10].map(id => ({ entity_id: EntityId.forInserter(id), swings: fraction(2) })), two_windows, "144");
        expect(lines.slice(0, 3)).toEqual([
            "2 inserters [item=plastic-bar] [item=copper-cable] [item=iron-plate] (9, 10)",
            "Inserter 9: [entity=turbo-transport-belt] → [item=plastic-bar] → machine 2 [recipe=jellynut-processing]",
            "Inserter 10: [entity=turbo-transport-belt] → [item=copper-cable] [item=iron-plate] → machine 2 [recipe=jellynut-processing]",
        ]);
    });

    it("joins the inserters that share both ends, with all their items, when a line for each would not fit in the 500 bytes Factorio keeps", () => {
        const carrying = (id: number, source: EntityId, sink: EntityId, ...items: string[]) => ({ ...inserter(id, source, sink), filtered_items: new ItemSet(items.map(name => itemRef(name))) });
        const foundry = { entity_id: EntityId.forMachine(11), metadata: { recipe: recipeRef("casting-iron"), prototype: "foundry" } };
        const plant = { entity_id: EntityId.forMachine(12), metadata: { recipe: recipeRef("electronic-circuit"), prototype: "electromagnetic-plant" } };
        const cryo = { entity_id: EntityId.forMachine(13), metadata: { recipe: recipeRef("plastic-bar"), prototype: "cryogenic-plant" } };
        const store = { entity_id: EntityId.forChest(4), chest_type: "buffer-chest", prototype: "steel-chest" };
        const crowded = {
            getEntityById: (id: EntityId) => [
                foundry, plant, cryo, store,
                carrying(3, foundry.entity_id, store.entity_id, "copper-cable"), carrying(4, cryo.entity_id, store.entity_id, "plastic-bar"),
                carrying(11, foundry.entity_id, plant.entity_id, "iron-plate"), carrying(12, foundry.entity_id, plant.entity_id, "copper-cable"),
            ].find(entity => entity.entity_id.id === id.id) ?? null,
        } as unknown as ReadableEntityRegistry;
        const ids = [3, 4, 11, 12].map(id => EntityId.forInserter(id));
        const lines = plannedDescriptionLines(ids, crowded, [{ name: "copper-cable", quality: "normal" }, { name: "plastic-bar", quality: "normal" }, { name: "iron-plate", quality: "normal" }],
            ids.map(entity_id => ({ entity_id, swings: fraction(1) })), deciderWindows([OpenRange.from(0, 11)], values), "72");
        expect(lines).toEqual([
            "4 inserters [item=copper-cable] [item=plastic-bar] [item=iron-plate] (3, 4, 11, 12)",
            "Inserter 3: [entity=foundry] → [item=copper-cable] → [entity=steel-chest]",
            "Inserter 4: [entity=cryogenic-plant] → [item=plastic-bar] → [entity=steel-chest]",
            "Inserters 11, 12: [entity=foundry] → [item=iron-plate] [item=copper-cable] → [entity=electromagnetic-plant] [recipe=electronic-circuit]",
            "1 swing each in 1 enable window per 72-tick window cycle: open 1–12",
        ]);
        expect(new TextEncoder().encode(lines.join("\n")).length).toBeLessThanOrEqual(500);
        // the counts of each inserter make the line of counts long: the lines start at the numbers, and then the header has no items
        const counted = plannedDescriptionLines(ids, crowded, [{ name: "copper-cable", quality: "normal" }, { name: "plastic-bar", quality: "normal" }, { name: "iron-plate", quality: "normal" }],
            ids.map((entity_id, index) => ({ entity_id, swings: fraction(index + 1, 7) })), deciderWindows([OpenRange.from(0, 11), OpenRange.from(30, 41)], values), "72");
        expect(new TextEncoder().encode(counted.join("\n")).length).toBeLessThanOrEqual(500);
        expect(counted.some(line => line.endsWith("..."))).toBe(false);
        expect(counted.slice(0, 4)).toEqual([
            "4 inserters (3, 4, 11, 12)",
            "3: [entity=foundry] → [item=copper-cable] → [entity=steel-chest]",
            "4: [entity=cryogenic-plant] → [item=plastic-bar] → [entity=steel-chest]",
            "11, 12: [entity=foundry] → [item=iron-plate] [item=copper-cable] → [entity=electromagnetic-plant] [recipe=electronic-circuit]",
        ]);
        // short enough in full: one line for each item
        const two = [3, 4].map(id => EntityId.forInserter(id));
        expect(plannedDescriptionLines(two, crowded, [{ name: "copper-cable", quality: "normal" }, { name: "plastic-bar", quality: "normal" }], two.map(entity_id => ({ entity_id, swings: fraction(1) })),
            deciderWindows([OpenRange.from(0, 11)], values), "72")).toHaveLength(4);
    });

    it("puts the turn line after the counts, below the lines of the inserters", () => {
        const lines = plannedDescriptionLines([EntityId.forInserter(3), EntityId.forInserter(1)], registry, [{ name: "jelly", quality: "normal" }],
            [3, 1].map(id => ({ entity_id: EntityId.forInserter(id), swings: fraction(2) })), two_windows, "144", "Group 1 of 2: takes its turn.");
        expect(lines.map(line => line.split(":")[0])).toEqual(["2 inserters [item=jelly] (1, 3)", "Inserter 1", "Inserter 3", "2 swings each in 2 enable windows per 144-tick window cycle", "Group 1 of 2"]);
    });

    it("gives a drill's items, not the plan's unit of 16, from the drill to the machine it fills", () => {
        expect(planned([EntityId.forDrill(1)], fraction(15)).slice(0, 2)).toEqual([
            "1 drill [item=jelly] (1)",
            "Drill 1: [entity=big-mining-drill] → [item=jelly] → machine 1 [recipe=rocket-fuel-from-jelly]",
        ]);
        expect(planned([EntityId.forDrill(1)], fraction(15))[2]).toBe("Mines 240 in 2 enable windows per 144-tick window cycle: open 27–39, 72–84");
    });

    it("gives a count that is not whole to 3 decimals, and one swing as one", () => {
        expect(planned([EntityId.forInserter(4)], fraction(285, 2))[2]).toMatch(/^142\.5 swings in /);
        expect(planned([EntityId.forInserter(4)], fraction(1))[2]).toMatch(/^1 swing in /);
    });

    it("gives a window of one tick as its one value", () => {
        const one_tick = deciderWindows([OpenRange.from(27, 27), OpenRange.from(71, 83)], values);
        expect(planned([EntityId.forInserter(4)], fraction(2), one_tick)[2]).toBe("2 swings in 2 enable windows per 144-tick window cycle: open 28, 72–84");
        const by_product: InserterClock = { inserter_id: EntityId.forInserter(2), kind: "by-product", modulus: 32, own_clock: false, window: OpenRange.from(6, 6) };
        expect(unplannedDescriptionLines([EntityId.forInserter(2)], registry, [{ name: "jellynut-seed", quality: "normal" }], by_product, OpenRange.from(7, 7), SignalId.clock)[2])
            .toBe("Clears it: open [virtual-signal=signal-clock] 7 of every 32 ticks; outside the main plan");
    });

    it("lists no windows past three, nor repeating ones, and says what is unusual", () => {
        const four = deciderWindows([0, 10, 20, 30].map(at => OpenRange.from(at, at + 2)), values);
        expect(planned([EntityId.forInserter(4)], fraction(4), four)[2]).toBe("4 swings in 4 enable windows per 144-tick window cycle");
        const repeating = deciderWindows([OpenRange.from(0, 2)], values, { modulus: 48, signal: SignalId.virtual("signal-A") });
        expect(planned([EntityId.forInserter(4)], fraction(3), repeating).slice(2)).toEqual([
            "3 swings in 1 enable window per 144-tick window cycle",
            "Enable windows repeat every 48 ticks: [virtual-signal=signal-A] = clock mod 48",
        ]);
        const subtick = deciderWindows([OpenRange.from(0, 2)], values, undefined, 13);
        // the unit of the windows is on their line, so the numbers are not read as ticks
        expect(planned([EntityId.forInserter(4)], fraction(3), subtick).slice(2)).toEqual(["3 swings in 1 enable window per 144-tick window cycle: open 1–3 (in 1/13 ticks)"]);
        const many_subtick = deciderWindows([0, 10, 20, 30].map(at => OpenRange.from(at, at + 2)), values, undefined, 13);
        expect(planned([EntityId.forInserter(4)], fraction(4), many_subtick)[2]).toBe("4 swings in 4 enable windows per 144-tick window cycle; enable windows in 1/13 ticks");
    });

    it("says of a drill into a chest that it tops that chest up, named by its icon, else by its id", () => {
        const one = deciderWindows([OpenRange.from(27, 27)], values);
        expect(chestDrillDescriptionLines([EntityId.forDrill(2)], registry, [{ name: "iron-ore", quality: "normal" }], one, "72")).toEqual([
            "1 drill [item=iron-ore] (2)",
            "Drill 2: [entity=big-mining-drill] → [item=iron-ore] → [entity=cargo-wagon]",
            "Tops the [entity=cargo-wagon] up just in time, 1 enable window per 72-tick window cycle: open 28",
            "Not counted as swings: opens just before the inserters take from the [entity=cargo-wagon]",
        ]);
        expect(chestDrillDescriptionLines([EntityId.forDrill(3)], registry, [{ name: "iron-ore", quality: "normal" }], one, "72").slice(2)).toEqual([
            "Tops chest 2 up just in time, 1 enable window per 72-tick window cycle: open 28",
            "Not counted as swings: opens just before the inserters take from chest 2",
        ]);
        expect(chestDrillDescriptionLines([EntityId.forDrill(2), EntityId.forDrill(3)], registry, [{ name: "iron-ore", quality: "normal" }], one, "72").at(-1))
            .toBe("Not counted as swings: opens just before the inserters take from it");
    });

    it("gives a fuel and a by-product inserter their windows as the conditions read them", () => {
        const fuel: InserterClock = { inserter_id: EntityId.forInserter(1), kind: "fuel", modulus: 192, own_clock: true, window: OpenRange.from(0, 7) };
        expect(unplannedDescriptionLines([EntityId.forInserter(1)], registry, [{ name: "nutrients", quality: "normal" }], fuel, OpenRange.from(1, 8), null)).toEqual([
            "Fuel: 1 inserter [item=nutrients] (1)",
            "Inserter 1: [entity=turbo-transport-belt] → [item=nutrients] → machine 1 [recipe=rocket-fuel-from-jelly]",
            "Open [virtual-signal=signal-clock] 1–8 of the fuel clock, once every 192 ticks; does not swing while the fuel slot is full",
        ]);
        const by_product: InserterClock = { inserter_id: EntityId.forInserter(2), kind: "by-product", modulus: 32, own_clock: false, window: OpenRange.from(6, 10) };
        expect(unplannedDescriptionLines([EntityId.forInserter(2)], registry, [{ name: "jellynut-seed", quality: "normal" }], by_product, OpenRange.from(7, 11), SignalId.clock)).toEqual([
            "By-product: 1 inserter [item=jellynut-seed] (2)",
            "Inserter 2: machine 1 [recipe=rocket-fuel-from-jelly] → [item=jellynut-seed] → [entity=turbo-transport-belt]",
            "Clears it: open [virtual-signal=signal-clock] 7–11 of every 32 ticks; outside the main plan",
        ]);
    });
});

describe("the letter at the end of the first line of an enabling combinator", () => {
    const machine = (id: number, recipe: string, prototype: string) => ({ entity_id: EntityId.forMachine(id), metadata: { recipe: recipeRef(recipe), prototype } });
    const carrying = (id: number, source: EntityId, sink: EntityId, ...items: string[]) =>
        ({ entity_id: EntityId.forInserter(id), source: { entity_id: source }, sink: { entity_id: sink }, filtered_items: new ItemSet(items.map(name => itemRef(name))) });
    const belt = { entity_id: EntityId.forBelt(1), prototype: "turbo-transport-belt" };
    const foundry = machine(11, "casting-iron", "foundry");
    const plant = machine(12, "electronic-circuit", "electromagnetic-plant");
    const cryo = machine(13, "plastic-bar", "cryogenic-plant");
    const store = { entity_id: EntityId.forChest(4), chest_type: "buffer-chest", prototype: "steel-chest" };
    const entities = [
        belt, foundry, plant, cryo, store,
        carrying(1, belt.entity_id, plant.entity_id, "iron-plate"),
        carrying(3, foundry.entity_id, store.entity_id, "copper-cable"), carrying(4, cryo.entity_id, store.entity_id, "plastic-bar"),
        carrying(11, foundry.entity_id, plant.entity_id, "iron-plate"), carrying(12, foundry.entity_id, plant.entity_id, "copper-cable"),
        { entity_id: EntityId.forDrill(2), meta: { type: "big-mining-drill" }, sink_id: store.entity_id, item: { name: itemRef("iron-ore") } },
    ];
    const registry = { getEntityById: (id: EntityId) => entities.find(entity => entity.entity_id.id === id.id) ?? null } as unknown as ReadableEntityRegistry;
    const values = (ranges: OpenRange[]) => ranges.map(range => OpenRange.from(range.start_inclusive + 1, range.end_inclusive + 1));
    const windows = deciderWindows([OpenRange.from(0, 11)], values);
    const bytes = (lines: string[]) => new TextEncoder().encode(lines.join("\n")).length;
    const planned = (ids: number[], letter?: string, window_cycle_text = "72") => {
        const entity_ids = ids.map(id => EntityId.forInserter(id));
        return plannedDescriptionLines(entity_ids, registry, [{ name: "copper-cable", quality: "normal" }, { name: "plastic-bar", quality: "normal" }, { name: "iron-plate", quality: "normal" }],
            entity_ids.map(entity_id => ({ entity_id, swings: fraction(1) })), windows, window_cycle_text, undefined, letter);
    };

    it("ends the header of a planned combinator in its letter, and changes no other line", () => {
        const without = planned([3, 4]);
        const lines = planned([3, 4], "E");
        expect(lines[0]).toBe("2 inserters [item=copper-cable] [item=plastic-bar] [item=iron-plate] (3, 4) (E)");
        expect(lines.slice(1)).toEqual(without.slice(1));
        expect(lines[0]).toBe(`${without[0]} (E)`);
    });

    it("ends the header of a drill, a drill into a chest, a fuel and a by-product inserter in its letter", () => {
        const one = deciderWindows([OpenRange.from(27, 27)], values);
        const drill = chestDrillDescriptionLines([EntityId.forDrill(2)], registry, [{ name: "iron-ore", quality: "normal" }], one, "72", undefined, "AA");
        expect(drill[0]).toBe("1 drill [item=iron-ore] (2) (AA)");
        expect(drill.slice(1)).toEqual(chestDrillDescriptionLines([EntityId.forDrill(2)], registry, [{ name: "iron-ore", quality: "normal" }], one, "72").slice(1));
        const fuel: InserterClock = { inserter_id: EntityId.forInserter(1), kind: "fuel", modulus: 192, own_clock: true, window: OpenRange.from(0, 7) };
        expect(unplannedDescriptionLines([EntityId.forInserter(1)], registry, [{ name: "nutrients", quality: "normal" }], fuel, OpenRange.from(1, 8), null, undefined, "G")[0]).toBe("Fuel: 1 inserter [item=nutrients] (1) (G)");
        const by_product: InserterClock = { inserter_id: EntityId.forInserter(1), kind: "by-product", modulus: 32, own_clock: false, window: OpenRange.from(6, 10) };
        expect(unplannedDescriptionLines([EntityId.forInserter(1)], registry, [{ name: "jellynut-seed", quality: "normal" }], by_product, OpenRange.from(7, 11), SignalId.clock, undefined, "B")[0])
            .toBe("By-product: 1 inserter [item=jellynut-seed] (1) (B)");
    });

    it("counts the letter's bytes before it keeps lines: a description that fits by one letter takes the next compaction instead of losing lines", () => {
        // the window cycle's text is only interpolated: pad it until the lines without a letter are exactly the 500 bytes the game keeps
        const padding = "1".repeat(500 - bytes(planned([3, 4], undefined, "1")) + 1);
        const fits = planned([3, 4], undefined, padding);
        expect(bytes(fits)).toBe(500);
        expect(fits[1]).toBe("Inserter 3: [entity=foundry] → [item=copper-cable] → [entity=steel-chest]");
        const lettered = planned([3, 4], "E", padding);
        // the letter's 4 bytes do not fit: the lines start at the numbers of their inserters, and no line is cut
        expect(lettered.some(line => line.endsWith("..."))).toBe(false);
        expect(bytes(lettered)).toBeLessThanOrEqual(500);
        expect(lettered[0]).toBe("2 inserters [item=copper-cable] [item=plastic-bar] [item=iron-plate] (3, 4) (E)");
        expect(lettered[1]).toBe("3: [entity=foundry] → [item=copper-cable] → [entity=steel-chest]");
        expect(lettered).toHaveLength(fits.length);
    });
});

describe("the description of the clock", () => {
    it("gives the rate of every copy and of one, and how to wire the rest", () => {
        expect(clockDescriptionLines({ item_name: { name: "iron-plate", quality: "normal" }, items_per_second: 120, copies: 7, window_cycle_text: "Period 336 ticks; counts 1–336", drills: true,
            not_clocked: { inserters: [], drills: [] } })).toEqual([
            "Clock for [item=iron-plate] 120/s over 7 copies (17.143/s each). Period 336 ticks; counts 1–336",
            "Wire every other combinator's output to the inserters and drills it names, in every copy; set them Enable if Anything > 0, drills with Read resources off",
            `Made by Clock Generator ${GENERATOR.version}: clock.abucnasty.dev`,
        ]);
    });

    it("lists the inserters and drills not on the clock before the generator's line, when that fits", () => {
        const lines = (inserters: number[]) => clockDescriptionLines({ item_name: { name: "iron-plate", quality: "normal" }, items_per_second: 80, copies: 1,
            window_cycle_text: "Period 72 ticks; counts 1–72", drills: false, not_clocked: { inserters, drills: [1] } });
        expect(lines([5, 8, 11]).slice(2)).toEqual([
            "Not on the clock, so not wired: inserters 5, 8, 11; drill 1",
            `Made by Clock Generator ${GENERATOR.version}: clock.abucnasty.dev`,
        ]);
        // too many to fit: left out, and the generator's line stays last
        const many = lines(Array.from({ length: 120 }, (_, index) => index + 1));
        expect(many).toHaveLength(3);
        expect(many[2]).toMatch(/^Made by Clock Generator /);
    });

    it("gives the period of a clock of whole ticks of a fractional period as the ticks it counts", () => {
        expect(shownWindowCycleTicks(82.28571428571429, false)).toBe("82");
        expect(shownWindowCycleTicks(886.1538461538462, true)).toBe("886.154");
        expect(shownWindowCycleTicks(72, false)).toBe("72");
    });
});
