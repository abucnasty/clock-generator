import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FactorioBlueprintFile } from "../blueprints/blueprint";
import { encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import type { FactorioData } from "../data/factorio-data-types";
import { itemRef } from "../data/item-ref";
import { importBlueprint, type ImportBuild, type ImportInputs } from "./index";

const ENGINE = path.resolve(__dirname, "../..");
const DATA = JSON.parse(fs.readFileSync(path.join(ENGINE, "resources/data-filtered.json"), "utf8")) as FactorioData;
const RESEARCH = JSON.parse(fs.readFileSync(path.join(ENGINE, "src/import/fixtures/parts/all-research.json"), "utf8")) as ImportInputs["research"];

type Raw = Record<string, unknown>;
const at = (entity_number: number, name: string, x: number, y: number, extra: Raw = {}): Raw => ({
    entity_number,
    name,
    position: { x, y },
    ...extra,
});
const beltStrip = (start: number, x: number, y: number, count: number, direction = 4): Raw[] =>
    Array.from({ length: count }, (_, i) => at(start + i, "turbo-transport-belt", x + i, y, { direction }));
const stock = (...items: ReturnType<typeof itemRef>[]) => ({
    infinity_settings: {
        filters: items.map(({ name, quality }, index) => ({ index: index + 1, name, quality, comparator: "=", count: 50, mode: "at-least" })),
    },
});
const requests = (...items: ReturnType<typeof itemRef>[]) => ({
    request_filters: {
        sections: [{
            index: 1,
            active: true,
            filters: items.map(({ name, quality }, index) => ({ index: index + 1, name, quality, comparator: "=", count: 100 })),
        }],
    },
});
const extraSection = (base: number): Raw[] => [
    at(base, "infinity-chest", 60.5, -2.5, stock(itemRef("copper-plate"))),
    at(base + 1, "bulk-inserter", 60.5, -1.5, { direction: 0 }),
    at(base + 2, "assembling-machine-3", 60.5, 0.5, { recipe: "copper-cable" }),
    at(base + 3, "bulk-inserter", 60.5, 2.5, { direction: 0 }),
    at(base + 4, "steel-chest", 60.5, 3.5),
];

const run = (entities: Raw[], inputs: Pick<Partial<ImportInputs>, "selection" | "answers"> = {}, wires?: number[][]): ImportBuild => {
    const file = { blueprint: { item: "blueprint", version: 562949958139904, entities, ...(wires ? { wires } : {}) } };
    const text = encodeBlueprintFileBrowser(file as unknown as FactorioBlueprintFile);
    const out = importBlueprint(text, { research: RESEARCH, answers: {}, ...inputs }, DATA);
    if (out.kind !== "build") throw new Error(out.problem);
    return out;
};

const iron = itemRef("iron-plate");
const copper = itemRef("copper-plate");
const gear = itemRef("iron-gear-wheel");

describe("section shared supply notes", () => {
    it("names a left-out fixed-recipe machine taking from the same input belt upstream or downstream, once per belt", () => {
        const entities = [
            ...beltStrip(101, 0.5, 0.5, 14),
            at(90, "infinity-chest", 0.5, -1.5, stock(iron)),
            at(91, "bulk-inserter", 0.5, -0.5, { direction: 0 }),
            // upstream taker (machine 20)
            at(21, "bulk-inserter", 2.5, 1.5, { direction: 0 }),
            at(20, "assembling-machine-3", 2.5, 3.5, { recipe: "iron-stick" }),
            at(22, "bulk-inserter", 2.5, 5.5, { direction: 0 }),
            at(24, "steel-chest", 2.5, 6.5),
            // middle section (machine 10)
            at(11, "bulk-inserter", 7.5, 1.5, { direction: 0 }),
            at(10, "assembling-machine-3", 7.5, 3.5, { recipe: "iron-gear-wheel" }),
            at(12, "bulk-inserter", 7.5, 5.5, { direction: 0 }),
            at(14, "steel-chest", 7.5, 6.5),
            // downstream taker (machine 30)
            at(31, "bulk-inserter", 12.5, 1.5, { direction: 0 }),
            at(30, "assembling-machine-3", 12.5, 3.5, { recipe: "pipe" }),
            at(32, "bulk-inserter", 12.5, 5.5, { direction: 0 }),
            at(34, "steel-chest", 12.5, 6.5),
        ];

        // Whole paste has no left-out machines
        expect(run(entities).shared_supply).toBeUndefined();

        // Selecting middle machine 10 sees both upstream 20 and downstream 30 in one note for belt 101
        const middle = run(entities, { selection: [10] });
        expect(middle.shared_lanes).toBeUndefined();
        expect(middle.shared_supply).toEqual([
            { kind: "belt", line: 101, place: 1, way: "takes", machines: [20, 30] },
        ]);

        // Selecting upstream machine 20 sees downstream 10 and 30
        const upstream = run(entities, { selection: [20] });
        expect(upstream.shared_supply).toEqual([
            { kind: "belt", line: 101, place: 1, way: "takes", machines: [10, 30] },
        ]);
    });

    it("names a left-out wired circuit-recipe machine taking from the same input belt without blocking the section", () => {
        const entities = [
            ...beltStrip(101, 0.5, 0.5, 10),
            at(90, "infinity-chest", 0.5, -1.5, stock(iron)),
            at(91, "bulk-inserter", 0.5, -0.5, { direction: 0 }),
            at(21, "bulk-inserter", 2.5, 1.5, { direction: 0 }),
            at(20, "assembling-machine-3", 2.5, 3.5, { recipe: "iron-stick", control_behavior: { set_recipe: true } }),
            at(25, "constant-combinator", 5.5, 3.5),
            at(11, "bulk-inserter", 7.5, 1.5, { direction: 0 }),
            at(10, "assembling-machine-3", 7.5, 3.5, { recipe: "iron-gear-wheel" }),
            at(12, "bulk-inserter", 7.5, 5.5, { direction: 0 }),
            at(14, "steel-chest", 7.5, 6.5),
            ...extraSection(200),
        ];

        const section = run(entities, { selection: [10] }, [[20, 1, 25, 1]]);
        expect(section.missing_circuit_recipes).toBeUndefined();
        expect(section.shared_supply).toEqual([
            { kind: "belt", line: 101, place: 1, way: "takes", machines: [20], possible: true },
        ]);
    });

    it("names a left-out fixed-recipe machine feeding the section through an output loader, and leaves output-only belts unnoted", () => {
        const via_chest = [
            at(1, "infinity-chest", -5.5, 0.5, stock(iron)),
            at(2, "bulk-inserter", -4.5, 0.5, { direction: 12 }),
            at(3, "assembling-machine-3", -2.5, 0.5, { recipe: "iron-gear-wheel" }),
            at(4, "bulk-inserter", -0.5, 0.5, { direction: 12 }),
            at(5, "steel-chest", 0.5, 0.5),
            at(6, "turbo-loader", 2, 0.5, { direction: 4, type: "output" }),
            ...beltStrip(10, 3.5, 0.5, 6),
            at(21, "bulk-inserter", 6.5, 1.5, { direction: 0 }),
            at(20, "assembling-machine-3", 6.5, 3.5, { recipe: "transport-belt" }),
            at(25, "infinity-chest", 9.5, 3.5, stock(iron)),
            at(26, "bulk-inserter", 8.5, 3.5, { direction: 4 }),
            at(22, "bulk-inserter", 6.5, 5.5, { direction: 0 }),
            at(24, "steel-chest", 6.5, 6.5),
        ];

        const consumer = run(via_chest, { selection: [20], answers: { "lane-item:10:1": gear, "lane-item:10:2": gear } });
        expect(consumer.shared_supply).toEqual([
            { kind: "belt", line: 10, place: 1, way: "feeds", machines: [3] },
        ]);

        // Selecting producer 3 only puts its product onto belt 10 (via chest + output loader), so no shared supply note
        const producer = run(via_chest, { selection: [3] });
        expect(producer.shared_supply).toBeUndefined();

        // Direct machine -> output loader -> belt
        const direct = [
            at(1, "infinity-chest", -5.5, 0.5, stock(iron)),
            at(2, "bulk-inserter", -4.5, 0.5, { direction: 12 }),
            at(3, "assembling-machine-3", -2.5, 0.5, { recipe: "iron-gear-wheel" }),
            at(6, "turbo-loader", 0, 0.5, { direction: 4, type: "output" }),
            ...beltStrip(10, 1.5, 0.5, 6),
            at(21, "bulk-inserter", 4.5, 1.5, { direction: 0 }),
            at(20, "assembling-machine-3", 4.5, 3.5, { recipe: "transport-belt" }),
            at(25, "infinity-chest", 7.5, 3.5, stock(iron)),
            at(26, "bulk-inserter", 6.5, 3.5, { direction: 4 }),
            at(22, "bulk-inserter", 4.5, 5.5, { direction: 0 }),
            at(24, "steel-chest", 4.5, 6.5),
        ];
        expect(run(direct, { selection: [20], answers: { "lane-item:10:1": gear, "lane-item:10:2": gear } }).shared_supply).toEqual([
            { kind: "belt", line: 10, place: 1, way: "feeds", machines: [3] },
        ]);

        // Wired circuit-recipe machine feeding through an output loader already blocks in missing_circuit_recipes (not left out)
        const wired_loader = [
            ...via_chest.map(e => e.entity_number === 3 ? { ...e, control_behavior: { set_recipe: true } } : e),
            at(99, "constant-combinator", -2.5, -2.5),
            ...extraSection(200),
        ];
        const wired_consumer = run(wired_loader, { selection: [20], answers: { "lane-item:10:1": gear, "lane-item:10:2": gear } }, [[3, 1, 99, 1]]);
        expect(wired_consumer.missing_circuit_recipes).toEqual([3]);
        expect(wired_consumer.shared_supply).toBeUndefined();
    });

    it("names a left-out fixed-recipe or wired machine reaching the section through logistic chests, and ignores unrelated items", () => {
        const logistic = [
            at(1, "infinity-chest", 0.5, -2.5, stock(iron)),
            at(2, "bulk-inserter", 0.5, -1.5, { direction: 0 }),
            at(3, "assembling-machine-3", 0.5, 0.5, { recipe: "iron-gear-wheel" }),
            at(4, "bulk-inserter", 0.5, 2.5, { direction: 0 }),
            at(5, "passive-provider-chest", 0.5, 3.5),
            // unrelated fixed-recipe provider making copper-cable
            at(31, "infinity-chest", 10.5, -2.5, stock(copper)),
            at(32, "bulk-inserter", 10.5, -1.5, { direction: 0 }),
            at(33, "assembling-machine-3", 10.5, 0.5, { recipe: "copper-cable" }),
            at(34, "bulk-inserter", 10.5, 2.5, { direction: 0 }),
            at(35, "passive-provider-chest", 10.5, 3.5),
            // section machine 20 supplied by requester-chest 15 requesting iron-gear-wheel
            at(15, "requester-chest", 20.5, -2.5, requests(gear)),
            at(16, "bulk-inserter", 20.5, -1.5, { direction: 0 }),
            at(20, "assembling-machine-3", 20.5, 0.5, { recipe: "transport-belt" }),
            at(25, "infinity-chest", 23.5, 0.5, stock(iron)),
            at(26, "bulk-inserter", 22.5, 0.5, { direction: 4 }),
            at(22, "bulk-inserter", 20.5, 2.5, { direction: 0 }),
            at(24, "steel-chest", 20.5, 3.5),
        ];

        // Only machine 3 (making iron-gear-wheel) matches requester-chest 15; unrelated copper-cable machine 33 does not
        expect(run(logistic, { selection: [20] }).shared_supply).toEqual([
            { kind: "chest", entity_number: 15, way: "logistic", machines: [3] },
        ]);
        // Selecting producer 3 has no logistic supply chest of its own
        expect(run(logistic, { selection: [3] }).shared_supply).toBeUndefined();

        // Wired circuit-recipe machine dropping into passive-provider-chest 5 has an open recipe, so it may supply requester-chest 15
        const wired_logistic = [
            ...logistic.map(e => e.entity_number === 3 ? { ...e, control_behavior: { set_recipe: true } } : e),
            at(99, "constant-combinator", 4.5, 0.5),
        ];
        const wired_section = run(wired_logistic, { selection: [20] }, [[3, 1, 99, 1]]);
        expect(wired_section.missing_circuit_recipes).toBeUndefined();
        expect(wired_section.shared_supply).toEqual([
            { kind: "chest", entity_number: 15, way: "logistic", machines: [3], possible: true },
        ]);

        // Quality mismatch: uncommon gear machine does not match a normal gear requester
        const uncommon_iron = itemRef("iron-plate", "uncommon");
        const uncommon_gear = itemRef("iron-gear-wheel", "uncommon");
        const quality_mismatch = logistic.map(e =>
            e.entity_number === 1 ? at(1, "infinity-chest", 0.5, -2.5, stock(uncommon_iron))
                : e.entity_number === 3 ? at(3, "assembling-machine-3", 0.5, 0.5, { recipe: "iron-gear-wheel", recipe_quality: "uncommon" })
                    : e,
        );
        expect(run(quality_mismatch, { selection: [20] }).shared_supply).toBeUndefined();

        // Matching uncommon quality on both producer and requester matches exactly
        const quality_match = quality_mismatch.map(e =>
            e.entity_number === 15 ? at(15, "requester-chest", 20.5, -2.5, requests(uncommon_gear)) : e,
        );
        expect(run(quality_match, { selection: [20] }).shared_supply).toEqual([
            { kind: "chest", entity_number: 15, way: "logistic", machines: [3] },
        ]);

        // Normal gear machine without quality modules does not match an uncommon requester; with a quality module it may supply it
        const normal_to_uncommon = logistic.map(e =>
            e.entity_number === 15 ? at(15, "requester-chest", 20.5, -2.5, requests(uncommon_gear)) : e,
        );
        expect(run(normal_to_uncommon, { selection: [20] }).shared_supply).toBeUndefined();
        const with_quality_module = normal_to_uncommon.map(e => e.entity_number === 3 ? {
            ...e,
            items: [{ id: { name: "quality-module-3" }, items: { in_inventory: [{ inventory: 4, stack: 0, count: 1 }] } }],
        } : e);
        expect(run(with_quality_module, { selection: [20] }).shared_supply).toEqual([
            { kind: "chest", entity_number: 15, way: "logistic", machines: [3], possible: true },
        ]);

        // Inserter filters on the route into the provider chest control which qualities can reach the logistic network
        const gearFilter = (mode: "whitelist" | "blacklist") => ({
            use_filters: true,
            filter_mode: mode,
            filters: [{ index: 1, name: "iron-gear-wheel", quality: "normal", comparator: "=" }],
        });
        const splitQualityOutputs = (
            provider_mode: "whitelist" | "blacklist",
            requested: ReturnType<typeof itemRef>,
            extra: Raw[] = [],
        ) => [
            ...logistic.map(e =>
                e.entity_number === 3 ? {
                    ...e,
                    items: [{ id: { name: "quality-module-3" }, items: { in_inventory: [{ inventory: 4, stack: 0, count: 1 }] } }],
                } : e.entity_number === 4 ? { ...e, ...gearFilter(provider_mode) }
                    : e.entity_number === 15 ? at(15, "requester-chest", 20.5, -2.5, requests(requested))
                        : e,
            ),
            // Opposite-filtered output into a plain steel chest
            at(6, "bulk-inserter", 2.5, 0.5, { direction: 12, ...gearFilter(provider_mode === "blacklist" ? "whitelist" : "blacklist") }),
            at(7, "steel-chest", 3.5, 0.5),
            ...extra,
        ];
        // Blacklisting normal gears on the provider inserter keeps normal gears out of provider 5
        expect(run(splitQualityOutputs("blacklist", gear), { selection: [20] }).shared_supply).toBeUndefined();
        // Whitelisting normal gears on the provider inserter keeps uncommon gears out of provider 5
        expect(run(splitQualityOutputs("whitelist", uncommon_gear), { selection: [20] }).shared_supply).toBeUndefined();
        // Whitelisting normal gears on the provider inserter while requesting normal gears warns
        expect(run(splitQualityOutputs("whitelist", gear), { selection: [20] }).shared_supply).toEqual([
            { kind: "chest", entity_number: 15, way: "logistic", machines: [3] },
        ]);
        // Preserves alternate valid routes into another provider chest
        expect(run(splitQualityOutputs("blacklist", gear, [
            at(8, "bulk-inserter", -1.5, 0.5, { direction: 4, ...gearFilter("whitelist") }),
            at(9, "passive-provider-chest", -2.5, 0.5),
        ]), { selection: [20] }).shared_supply).toEqual([
            { kind: "chest", entity_number: 15, way: "logistic", machines: [3] },
        ]);

        // Filtered provider route also governs requesters upstream of a section input belt (via output loader)
        const beltViaRequester = (provider_mode: "whitelist" | "blacklist", requested: ReturnType<typeof itemRef>) => [
            at(1, "infinity-chest", 0.5, -2.5, stock(iron)),
            at(2, "bulk-inserter", 0.5, -1.5, { direction: 0 }),
            at(3, "assembling-machine-3", 0.5, 0.5, {
                recipe: "iron-gear-wheel",
                items: [{ id: { name: "quality-module-3" }, items: { in_inventory: [{ inventory: 4, stack: 0, count: 1 }] } }],
            }),
            at(4, "bulk-inserter", 0.5, 2.5, { direction: 0, ...gearFilter(provider_mode) }),
            at(5, "passive-provider-chest", 0.5, 3.5),
            at(6, "bulk-inserter", 2.5, 0.5, { direction: 12, ...gearFilter(provider_mode === "blacklist" ? "whitelist" : "blacklist") }),
            at(7, "steel-chest", 3.5, 0.5),
            at(15, "requester-chest", 20.5, 0.5, requests(requested)),
            at(16, "turbo-loader", 22, 0.5, { direction: 4, type: "output" }),
            ...beltStrip(30, 23.5, 0.5, 6),
            at(21, "bulk-inserter", 26.5, 1.5, { direction: 0 }),
            at(20, "assembling-machine-3", 26.5, 3.5, { recipe: "transport-belt" }),
            at(25, "infinity-chest", 29.5, 3.5, stock(iron)),
            at(26, "bulk-inserter", 28.5, 3.5, { direction: 4 }),
            at(22, "bulk-inserter", 26.5, 5.5, { direction: 0 }),
            at(24, "steel-chest", 26.5, 6.5),
        ];
        expect(run(beltViaRequester("blacklist", gear), { selection: [20], answers: { "lane-item:30:1": gear, "lane-item:30:2": gear } }).shared_supply).toBeUndefined();
        expect(run(beltViaRequester("whitelist", gear), { selection: [20], answers: { "lane-item:30:1": gear, "lane-item:30:2": gear } }).shared_supply).toEqual([
            { kind: "belt", line: 30, place: 1, way: "feeds", machines: [3] },
        ]);

        // Wired circuit-recipe machine behind an inserter whitelisting an unrelated item cannot supply the requested item
        const wired_filtered = wired_logistic.map(e => e.entity_number === 4 ? {
            ...e,
            use_filters: true,
            filter_mode: "whitelist",
            filters: [{ index: 1, name: "copper-cable", quality: "normal", comparator: "=" }],
        } : e);
        expect(run(wired_filtered, { selection: [20] }, [[3, 1, 99, 1]]).shared_supply).toBeUndefined();
    });

    it("does not warn for an ordinary requester chest with no requests or only inactive requests", () => {
        const provider_cable = [
            at(31, "infinity-chest", 10.5, -2.5, stock(copper)),
            at(32, "bulk-inserter", 10.5, -1.5, { direction: 0 }),
            at(33, "assembling-machine-3", 10.5, 0.5, { recipe: "copper-cable" }),
            at(34, "bulk-inserter", 10.5, 2.5, { direction: 0 }),
            at(35, "passive-provider-chest", 10.5, 3.5),
        ];
        const inactive_requests = {
            request_filters: {
                sections: [{
                    index: 1,
                    active: false,
                    filters: [{ index: 1, name: "copper-cable", quality: "normal", comparator: "=", count: 50 }],
                }],
            },
        };
        for (const extra of [{}, inactive_requests]) {
            const entities = [
                at(10, "infinity-chest", 0.5, -1.5, stock(iron)),
                at(11, "bulk-inserter", 0.5, -0.5, { direction: 0 }),
                at(1, "requester-chest", 0.5, 0.5, extra),
                at(2, "bulk-inserter", 0.5, 1.5, { direction: 0 }),
                at(3, "assembling-machine-2", 0.5, 3.5, { recipe: "iron-gear-wheel" }),
                at(4, "bulk-inserter", 0.5, 5.5, { direction: 0 }),
                at(5, "steel-chest", 0.5, 6.5),
                ...provider_cable,
            ];
            expect(run(entities, { selection: [3] }).shared_supply).toBeUndefined();
        }
    });

    it("names a left-out fixed-recipe or wired machine sharing linked chests only when link_id matches", () => {
        const linked_loader = [
            at(1, "infinity-chest", 0.5, -2.5, stock(iron)),
            at(2, "bulk-inserter", 0.5, -1.5, { direction: 0 }),
            at(3, "assembling-machine-3", 0.5, 0.5, { recipe: "iron-gear-wheel" }),
            at(4, "bulk-inserter", 0.5, 2.5, { direction: 0 }),
            at(5, "linked-chest", 0.5, 3.5),
            at(15, "linked-chest", 20.5, 0.5),
            at(16, "turbo-loader", 22, 0.5, { direction: 4, type: "output" }),
            ...beltStrip(30, 23.5, 0.5, 6),
            at(21, "bulk-inserter", 26.5, 1.5, { direction: 0 }),
            at(20, "assembling-machine-3", 26.5, 3.5, { recipe: "transport-belt" }),
            at(25, "infinity-chest", 29.5, 3.5, stock(iron)),
            at(26, "bulk-inserter", 28.5, 3.5, { direction: 4 }),
            at(22, "bulk-inserter", 26.5, 5.5, { direction: 0 }),
            at(24, "steel-chest", 26.5, 6.5),
        ];

        // Both omit link_id (default 0) -> same group
        expect(run(linked_loader, { selection: [20], answers: { "lane-item:30:1": gear, "lane-item:30:2": gear } }).shared_supply).toEqual([
            { kind: "belt", line: 30, place: 1, way: "feeds", machines: [3] },
        ]);

        // Different link IDs on chests 5 and 15 -> separate groups -> no note
        const different_loader_links = linked_loader.map(e =>
            e.entity_number === 5 ? { ...e, link_id: 1 } : e.entity_number === 15 ? { ...e, link_id: 2 } : e,
        );
        expect(run(different_loader_links, { selection: [20], answers: { "lane-item:30:1": gear, "lane-item:30:2": gear } }).shared_supply).toBeUndefined();

        // Matching non-zero link_id -> same group
        const matching_loader_links = linked_loader.map(e =>
            e.entity_number === 5 || e.entity_number === 15 ? { ...e, link_id: 7 } : e,
        );
        expect(run(matching_loader_links, { selection: [20], answers: { "lane-item:30:1": gear, "lane-item:30:2": gear } }).shared_supply).toEqual([
            { kind: "belt", line: 30, place: 1, way: "feeds", machines: [3] },
        ]);

        const wired_linked = [
            ...linked_loader.map(e => e.entity_number === 3 ? { ...e, control_behavior: { set_recipe: true } } : e),
            at(99, "constant-combinator", 4.5, 0.5),
            ...extraSection(200),
        ];
        const wired_cut = run(wired_linked, { selection: [20], answers: { "lane-item:30:1": gear, "lane-item:30:2": gear } }, [[3, 1, 99, 1]]);
        expect(wired_cut.missing_circuit_recipes).toBeUndefined();
        expect(wired_cut.shared_supply).toEqual([
            { kind: "belt", line: 30, place: 1, way: "feeds", machines: [3], possible: true },
        ]);

        // Direct linked-chest pickup on the section reports on the section's linked chest only when link_id matches
        const linked_direct = [
            at(1, "infinity-chest", 0.5, -2.5, stock(iron)),
            at(2, "bulk-inserter", 0.5, -1.5, { direction: 0 }),
            at(3, "assembling-machine-3", 0.5, 0.5, { recipe: "iron-gear-wheel" }),
            at(4, "bulk-inserter", 0.5, 2.5, { direction: 0 }),
            at(5, "linked-chest", 0.5, 3.5),
            at(15, "linked-chest", 20.5, -2.5),
            at(16, "bulk-inserter", 20.5, -1.5, { direction: 0 }),
            at(20, "assembling-machine-3", 20.5, 0.5, { recipe: "transport-belt" }),
            at(25, "infinity-chest", 23.5, 0.5, stock(iron)),
            at(26, "bulk-inserter", 22.5, 0.5, { direction: 4 }),
            at(22, "bulk-inserter", 20.5, 2.5, { direction: 0 }),
            at(24, "steel-chest", 20.5, 3.5),
        ];
        expect(run(linked_direct, { selection: [20] }).shared_supply).toEqual([
            { kind: "chest", entity_number: 15, way: "linked", machines: [3] },
        ]);
        const different_direct_links = linked_direct.map(e =>
            e.entity_number === 5 ? { ...e, link_id: 1 } : e.entity_number === 15 ? { ...e, link_id: 2 } : e,
        );
        expect(run(different_direct_links, { selection: [20] }).shared_supply).toBeUndefined();
    });

    it("marks a left-out taker on the other branch of an upstream splitter as 'upstream' and reports 'both' when left-out machines both feed and take", () => {
        // Belt 100..101 -> splitter 105 -> north branch 110..113 (section machine 10) and south branch 120..123 (left-out machine 20)
        const split_build = [
            at(90, "infinity-chest", -1.5, 0.5, stock(iron)),
            at(91, "bulk-inserter", -0.5, 0.5, { direction: 12 }),
            ...beltStrip(100, 0.5, 0.5, 2),
            at(105, "turbo-splitter", 2.5, 1, { direction: 4 }),
            ...beltStrip(110, 3.5, 0.5, 4),
            ...beltStrip(120, 3.5, 1.5, 4),
            // section machine 10 takes from north branch (y = 0.5)
            at(11, "bulk-inserter", 5.5, -0.5, { direction: 8 }),
            at(10, "assembling-machine-3", 5.5, -2.5, { recipe: "iron-gear-wheel" }),
            at(12, "bulk-inserter", 5.5, -4.5, { direction: 8 }),
            at(14, "steel-chest", 5.5, -5.5),
            // left-out machine 20 takes from south branch (y = 1.5)
            at(21, "bulk-inserter", 5.5, 2.5, { direction: 0 }),
            at(20, "assembling-machine-3", 5.5, 4.5, { recipe: "iron-stick" }),
            at(22, "bulk-inserter", 5.5, 6.5, { direction: 0 }),
            at(24, "steel-chest", 5.5, 7.5),
        ];
        expect(run(split_build, { selection: [10] }).shared_supply).toEqual([
            { kind: "belt", line: 110, place: 2, way: "upstream", machines: [20] },
        ]);

        // Left-out machine 3 feeds belt 100, left-out machine 30 also takes from belt 100, section machine 20 takes from belt 100
        const feed_and_take = [
            at(1, "infinity-chest", -2.5, -2.5, stock(iron)),
            at(2, "bulk-inserter", -2.5, -1.5, { direction: 0 }),
            at(3, "assembling-machine-3", -2.5, 0.5, { recipe: "iron-gear-wheel" }),
            at(4, "bulk-inserter", -2.5, 2.5, { direction: 0 }),
            ...beltStrip(100, -2.5, 3.5, 12),
            at(21, "bulk-inserter", 2.5, 4.5, { direction: 0 }),
            at(20, "assembling-machine-3", 2.5, 6.5, { recipe: "transport-belt" }),
            at(25, "infinity-chest", 5.5, 6.5, stock(iron)),
            at(26, "bulk-inserter", 4.5, 6.5, { direction: 4 }),
            at(22, "bulk-inserter", 2.5, 8.5, { direction: 0 }),
            at(24, "steel-chest", 2.5, 9.5),
            at(31, "bulk-inserter", 7.5, 4.5, { direction: 0 }),
            at(30, "assembling-machine-3", 7.5, 6.5, { recipe: "transport-belt" }),
            at(35, "infinity-chest", 10.5, 6.5, stock(iron)),
            at(36, "bulk-inserter", 9.5, 6.5, { direction: 4 }),
            at(32, "bulk-inserter", 7.5, 8.5, { direction: 0 }),
            at(34, "steel-chest", 7.5, 9.5),
        ];
        expect(run(feed_and_take, { selection: [20] }).shared_supply).toEqual([
            { kind: "belt", line: 100, place: 1, way: "both", machines: [3, 30] },
        ]);
    });

    it("emits no note when sections are independent or share only an output belt", () => {
        const independent = [
            at(1, "infinity-chest", 0.5, -2.5, stock(iron)),
            at(2, "bulk-inserter", 0.5, -1.5, { direction: 0 }),
            at(3, "assembling-machine-3", 0.5, 0.5, { recipe: "iron-gear-wheel" }),
            at(4, "bulk-inserter", 0.5, 2.5, { direction: 0 }),
            ...beltStrip(10, 0.5, 3.5, 10),
            at(21, "infinity-chest", 6.5, -2.5, stock(copper)),
            at(22, "bulk-inserter", 6.5, -1.5, { direction: 0 }),
            at(23, "assembling-machine-3", 6.5, 0.5, { recipe: "copper-cable" }),
            at(24, "bulk-inserter", 6.5, 2.5, { direction: 0 }),
        ];
        // Both drop onto belt 10, neither takes from belt 10; section 3 gets no shared_supply note (shared_lanes handles mixed output drops)
        expect(run(independent, { selection: [3] }).shared_supply).toBeUndefined();
    });

    describe("per-route filter acceptance table (belt, provider-to-requester, linked chest)", () => {
        const filterFor = (item: ReturnType<typeof itemRef>, mode: "whitelist" | "blacklist" = "whitelist") => ({
            use_filters: true,
            filter_mode: mode,
            filters: [{ index: 1, name: item.name, quality: item.quality, comparator: "=" }],
        });
        const wiredFilter = () => ({ control_behavior: { circuit_set_filters: true } });

        type FilterCase = "allows" | "blocks" | "second-route" | "circuit-filter";
        const expectedOf = (
            filter_case: FilterCase,
            entry: Record<string, unknown>,
        ) => filter_case === "blocks"
            ? undefined
            : [filter_case === "circuit-filter" ? { ...entry, possible: true } : entry];

        it.each<FilterCase>(["allows", "blocks", "second-route", "circuit-filter"])(
            "belt feeding (output loader): %s",
            filter_case => {
                const arm_filter = filter_case === "allows"
                    ? filterFor(gear)
                    : filter_case === "circuit-filter"
                        ? wiredFilter()
                        : filterFor(copper);
                const entities: Raw[] = [
                    at(1, "infinity-chest", -5.5, 0.5, stock(iron)),
                    at(2, "bulk-inserter", -4.5, 0.5, { direction: 12 }),
                    at(3, "assembling-machine-3", -2.5, 0.5, { recipe: "iron-gear-wheel" }),
                    at(4, "bulk-inserter", -0.5, 0.5, { direction: 12, ...arm_filter }),
                    at(5, "steel-chest", 0.5, 0.5),
                    at(6, "turbo-loader", 2, 0.5, { direction: 4, type: "output" }),
                    ...beltStrip(10, 3.5, 0.5, 6),
                    at(21, "bulk-inserter", 6.5, 1.5, { direction: 0 }),
                    at(20, "assembling-machine-3", 6.5, 3.5, { recipe: "transport-belt" }),
                    at(25, "infinity-chest", 9.5, 3.5, stock(iron)),
                    at(26, "bulk-inserter", 8.5, 3.5, { direction: 4 }),
                    at(22, "bulk-inserter", 6.5, 5.5, { direction: 0 }),
                    at(24, "steel-chest", 6.5, 6.5),
                ];
                if (filter_case === "second-route") {
                    entities.push(
                        at(40, "bulk-inserter", -2.5, 2.5, { direction: 0, ...filterFor(gear) }),
                        at(41, "steel-chest", -2.5, 3.5),
                        at(42, "turbo-loader", -1, 3.5, { direction: 4, type: "output" }),
                        ...beltStrip(43, 0.5, 3.5, 4),
                        at(47, "turbo-transport-belt", 4.5, 3.5, { direction: 0 }),
                        at(48, "turbo-transport-belt", 4.5, 2.5, { direction: 0 }),
                        at(49, "turbo-transport-belt", 4.5, 1.5, { direction: 0 }),
                    );
                }
                const wires = filter_case === "circuit-filter"
                    ? (entities.push(at(99, "constant-combinator", -0.5, -1.5)), [[4, 1, 99, 1]])
                    : undefined;
                const build = run(entities, { selection: [20], answers: { "lane-item:10:1": gear, "lane-item:10:2": gear } }, wires);
                expect(build.shared_supply).toEqual(expectedOf(filter_case, { kind: "belt", line: 10, place: 1, way: "feeds", machines: [3] }));
            },
        );

        it.each<FilterCase>(["allows", "blocks", "second-route", "circuit-filter"])(
            "belt taking: %s",
            filter_case => {
                const arm_filter = filter_case === "allows"
                    ? filterFor(iron)
                    : filter_case === "circuit-filter"
                        ? wiredFilter()
                        : filterFor(copper);
                const entities: Raw[] = [
                    ...beltStrip(101, 0.5, 0.5, 10),
                    at(90, "infinity-chest", 0.5, -1.5, stock(iron)),
                    at(91, "bulk-inserter", 0.5, -0.5, { direction: 0 }),
                    at(21, "bulk-inserter", 2.5, 1.5, { direction: 0, ...arm_filter }),
                    at(20, "assembling-machine-3", 2.5, 3.5, { recipe: "iron-stick" }),
                    at(22, "bulk-inserter", 2.5, 5.5, { direction: 0 }),
                    at(24, "steel-chest", 2.5, 6.5),
                    at(11, "bulk-inserter", 7.5, 1.5, { direction: 0 }),
                    at(10, "assembling-machine-3", 7.5, 3.5, { recipe: "iron-gear-wheel" }),
                    at(12, "bulk-inserter", 7.5, 5.5, { direction: 0 }),
                    at(14, "steel-chest", 7.5, 6.5),
                ];
                if (filter_case === "second-route") {
                    entities.push(at(23, "bulk-inserter", 3.5, 1.5, { direction: 0, ...filterFor(iron) }));
                }
                const wires = filter_case === "circuit-filter"
                    ? (entities.push(at(99, "constant-combinator", 4.5, 1.5)), [[21, 1, 99, 1]])
                    : undefined;
                const build = run(entities, { selection: [10] }, wires);
                expect(build.shared_supply).toEqual(expectedOf(filter_case, { kind: "belt", line: 101, place: 1, way: "takes", machines: [20] }));
            },
        );

        it("splitter filter routing the section's item away from the other branch suppresses the upstream warning", () => {
            const entities = [
                at(90, "infinity-chest", -1.5, 0.5, stock(iron)),
                at(91, "bulk-inserter", -0.5, 0.5, { direction: 12 }),
                ...beltStrip(100, 0.5, 0.5, 2),
                at(105, "turbo-splitter", 2.5, 1, { direction: 4, output_priority: "left", filter: { name: "iron-plate", quality: "normal", comparator: "=" } }),
                ...beltStrip(110, 3.5, 0.5, 4),
                ...beltStrip(120, 3.5, 1.5, 4),
                at(11, "bulk-inserter", 5.5, -0.5, { direction: 8 }),
                at(10, "assembling-machine-3", 5.5, -2.5, { recipe: "iron-gear-wheel" }),
                at(12, "bulk-inserter", 5.5, -4.5, { direction: 8 }),
                at(14, "steel-chest", 5.5, -5.5),
                at(21, "bulk-inserter", 5.5, 2.5, { direction: 0 }),
                at(20, "assembling-machine-3", 5.5, 4.5, { recipe: "iron-stick" }),
                at(22, "bulk-inserter", 5.5, 6.5, { direction: 0 }),
                at(24, "steel-chest", 5.5, 7.5),
            ];
            expect(run(entities, { selection: [10] }).shared_supply).toBeUndefined();
        });

        it.each<FilterCase>(["allows", "blocks", "second-route", "circuit-filter"])(
            "provider-to-requester feeding: %s",
            filter_case => {
                const arm_filter = filter_case === "allows"
                    ? filterFor(gear)
                    : filter_case === "circuit-filter"
                        ? wiredFilter()
                        : filterFor(gear, "blacklist");
                const entities: Raw[] = [
                    at(1, "infinity-chest", 0.5, -2.5, stock(iron)),
                    at(2, "bulk-inserter", 0.5, -1.5, { direction: 0 }),
                    at(3, "assembling-machine-3", 0.5, 0.5, { recipe: "iron-gear-wheel" }),
                    at(4, "bulk-inserter", 0.5, 2.5, { direction: 0, ...arm_filter }),
                    at(5, "passive-provider-chest", 0.5, 3.5),
                    at(15, "requester-chest", 20.5, -2.5, requests(gear)),
                    at(16, "bulk-inserter", 20.5, -1.5, { direction: 0 }),
                    at(20, "assembling-machine-3", 20.5, 0.5, { recipe: "transport-belt" }),
                    at(25, "infinity-chest", 23.5, 0.5, stock(iron)),
                    at(26, "bulk-inserter", 22.5, 0.5, { direction: 4 }),
                    at(22, "bulk-inserter", 20.5, 2.5, { direction: 0 }),
                    at(24, "steel-chest", 20.5, 3.5),
                ];
                if (filter_case === "second-route") {
                    entities.push(
                        at(8, "bulk-inserter", 2.5, 0.5, { direction: 12, ...filterFor(gear) }),
                        at(9, "passive-provider-chest", 3.5, 0.5),
                    );
                }
                const wires = filter_case === "circuit-filter"
                    ? (entities.push(at(99, "constant-combinator", 2.5, 2.5)), [[4, 1, 99, 1]])
                    : undefined;
                const build = run(entities, { selection: [20] }, wires);
                expect(build.shared_supply).toEqual(expectedOf(filter_case, { kind: "chest", entity_number: 15, way: "logistic", machines: [3] }));
            },
        );

        it.each<FilterCase>(["allows", "blocks", "second-route", "circuit-filter"])(
            "linked chest feeding: %s",
            filter_case => {
                const arm_filter = filter_case === "allows"
                    ? filterFor(gear)
                    : filter_case === "circuit-filter"
                        ? wiredFilter()
                        : filterFor(copper);
                const entities: Raw[] = [
                    at(1, "infinity-chest", 0.5, -2.5, stock(iron)),
                    at(2, "bulk-inserter", 0.5, -1.5, { direction: 0 }),
                    at(3, "assembling-machine-3", 0.5, 0.5, { recipe: "iron-gear-wheel" }),
                    at(4, "bulk-inserter", 0.5, 2.5, { direction: 0, ...arm_filter }),
                    at(5, "linked-chest", 0.5, 3.5, { link_id: 4 }),
                    at(15, "linked-chest", 20.5, -2.5, { link_id: 4 }),
                    at(16, "bulk-inserter", 20.5, -1.5, { direction: 0 }),
                    at(20, "assembling-machine-3", 20.5, 0.5, { recipe: "transport-belt" }),
                    at(25, "infinity-chest", 23.5, 0.5, stock(iron)),
                    at(26, "bulk-inserter", 22.5, 0.5, { direction: 4 }),
                    at(22, "bulk-inserter", 20.5, 2.5, { direction: 0 }),
                    at(24, "steel-chest", 20.5, 3.5),
                ];
                if (filter_case === "second-route") {
                    entities.push(
                        at(8, "bulk-inserter", 2.5, 0.5, { direction: 12, ...filterFor(gear) }),
                        at(9, "linked-chest", 3.5, 0.5, { link_id: 4 }),
                    );
                }
                const wires = filter_case === "circuit-filter"
                    ? (entities.push(at(99, "constant-combinator", 2.5, 2.5)), [[4, 1, 99, 1]])
                    : undefined;
                const build = run(entities, { selection: [20] }, wires);
                expect(build.shared_supply).toEqual(expectedOf(filter_case, { kind: "chest", entity_number: 15, way: "linked", machines: [3] }));
            },
        );

        it.each<FilterCase>(["allows", "blocks", "second-route", "circuit-filter"])(
            "linked chest taking: %s",
            filter_case => {
                const arm_filter = filter_case === "allows"
                    ? filterFor(iron)
                    : filter_case === "circuit-filter"
                        ? wiredFilter()
                        : filterFor(copper);
                const entities: Raw[] = [
                    // Left-out machine 3 takes iron-plate from linked-chest 5 (link_id 9)
                    at(5, "linked-chest", 0.5, -2.5, { link_id: 9 }),
                    at(4, "bulk-inserter", 0.5, -1.5, { direction: 0, ...arm_filter }),
                    at(3, "assembling-machine-3", 0.5, 0.5, { recipe: "iron-stick" }),
                    at(6, "bulk-inserter", 0.5, 2.5, { direction: 0 }),
                    at(7, "steel-chest", 0.5, 3.5),
                    // Section machine 20 takes iron-plate from linked-chest 15 (same link_id 9)
                    at(15, "linked-chest", 20.5, -2.5, { link_id: 9 }),
                    at(16, "bulk-inserter", 20.5, -1.5, { direction: 0 }),
                    at(20, "assembling-machine-3", 20.5, 0.5, { recipe: "iron-gear-wheel" }),
                    at(22, "bulk-inserter", 20.5, 2.5, { direction: 0 }),
                    at(24, "steel-chest", 20.5, 3.5),
                ];
                if (filter_case === "second-route") {
                    entities.push(
                        at(8, "linked-chest", 3.5, 0.5, { link_id: 9 }),
                        at(9, "bulk-inserter", 2.5, 0.5, { direction: 4, ...filterFor(iron) }),
                    );
                }
                const wires = filter_case === "circuit-filter"
                    ? (entities.push(at(99, "constant-combinator", 2.5, -1.5)), [[4, 1, 99, 1]])
                    : undefined;
                const build = run(entities, { selection: [20] }, wires);
                expect(build.shared_supply).toEqual(expectedOf(filter_case, { kind: "chest", entity_number: 15, way: "linked", machines: [3] }));
            },
        );
    });
});
