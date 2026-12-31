import { describe, expect, it } from "vitest";
import { DATA, arm, at, buildOf, readStored, recordsOf, type CaseBuild, type RawEntity } from "../../../tests/import/layout-builds";
import { EDITS, type LayoutEdit } from "../../../tests/import/edited-builds";
import { editDataOf } from "../../stored-build/edit-data";
import { beaconQualityInfo, beaconSupplyArea } from "./beacon-reach";
import { moduleSlotsOfPrototype } from "./modules";

const EDIT_DATA = editDataOf(DATA);
const SPEED_3 = { name: "speed-module-3", quality: "normal" as const };
const SPEED_3_LEG = { name: "speed-module-3", quality: "legendary" as const };
const PROD_3 = { name: "productivity-module-3", quality: "normal" as const };

const { beaconReachIn, placeEntities, removeItemRequest, setModules, setModuleSlots, setValues } = EDITS;

function edited(build: CaseBuild, apply: LayoutEdit): CaseBuild {
    const outcome = apply(build, EDIT_DATA);
    if (outcome.kind === "refused") throw new Error(`${outcome.code}: ${outcome.reason}`);
    return outcome.build;
}

const rawEntityOf = (build: CaseBuild, number: number) =>
    (build.blueprint.entities as RawEntity[]).find(entity => entity.entity_number === number)!;

const recordEntityOf = (build: CaseBuild, number: number) =>
    recordsOf(build).entities.find(entity => entity.entity_number === number)! as Record<string, unknown>;

describe("setModuleSlots and removeItemRequest", () => {
    it("edits a single slot while leaving untouched unknown modules, explicit count: 1, and other requests unchanged", () => {
        const fuel = { id: { name: "nutrients" }, items: { in_inventory: [{ inventory: 1, stack: 0, count: 5 }] } };
        const unknown = { id: { name: "mod-speed-99", quality: "mod-quality" }, items: { in_inventory: [{ inventory: 4, stack: 0, count: 1 }] } };
        const duplicate = { id: { name: "speed-module-2" }, items: { in_inventory: [{ inventory: 4, stack: 0, count: 2 }] } };
        const base = buildOf([
            at(1, "assembling-machine-3", 1.5, 1.5, { recipe: "iron-gear-wheel", items: [unknown, duplicate, fuel] }),
        ]);

        // Editing slot 1 must succeed even though slot 0 holds an unknown module & unknown quality.
        const after_set = edited(base, setModuleSlots([1], [{ slot: 1, module: PROD_3 }]));
        const items_after = rawEntityOf(after_set, 1).items as unknown[];
        expect(items_after).toHaveLength(4);
        expect(items_after).toEqual(expect.arrayContaining([
            unknown,
            duplicate,
            fuel,
            { id: { name: "productivity-module-3" }, items: { in_inventory: [{ inventory: 4, stack: 1 }] } },
        ]));

        // Clearing slot 1 preserves slot 0 (with count: 1), duplicate request, and fuel.
        const after_clear = edited(after_set, setModuleSlots([1], [{ slot: 1, module: null }]));
        expect(rawEntityOf(after_clear, 1).items).toEqual(expect.arrayContaining([unknown, duplicate, fuel]));
        expect(rawEntityOf(after_clear, 1).items).toHaveLength(3);

        // Removing the single unusual item_request leaves unknown slot 0 and fuel untouched.
        const req_index = (recordEntityOf(after_clear, 1).item_requests as { item: { name: string } }[])
            .findIndex(req => req.item.name === "speed-module-2");
        const after_remove = edited(after_clear, removeItemRequest(1, req_index));
        expect(rawEntityOf(after_remove, 1).items).toHaveLength(2);
        expect(rawEntityOf(after_remove, 1).items).toEqual(expect.arrayContaining([unknown, fuel]));
    });

    it("fills multiple slots in one edit and allows clearing an out-of-range stored slot", () => {
        const base = buildOf([
            at(1, "assembling-machine-2", 1.5, 1.5, {
                items: [{ id: { name: "speed-module" }, items: { in_inventory: [{ inventory: 4, stack: 3 }] } }],
            }),
        ]);
        // Setting a module in slot 3 on a 2-slot machine is refused.
        expect(setModuleSlots([1], [{ slot: 3, module: SPEED_3 }])(base, EDIT_DATA))
            .toMatchObject({ kind: "refused", code: "no-module-room", entities: [1] });
        // Filling slots 0..1 leaves out-of-range slot 3 untouched.
        const filled = edited(base, setModuleSlots([1], [{ slot: 0, module: SPEED_3 }, { slot: 1, module: SPEED_3_LEG }]));
        expect(recordEntityOf(filled, 1).modules as unknown[]).toHaveLength(4);
        // Clearing out-of-range slot 3 succeeds.
        const cleared = edited(filled, setModuleSlots([1], [{ slot: 3, module: null }]));
        expect(recordEntityOf(cleared, 1).modules as unknown[]).toHaveLength(2);
    });

    it("refuses disallowed modules, out-of-bounds item_requests removal, and missing entities", () => {
        const base = buildOf([
            at(1, "beacon", 1.5, 1.5),
            at(2, "steel-chest", 4.5, 1.5),
        ]);
        expect(setModuleSlots([1], [{ slot: 0, module: PROD_3 }])(base, EDIT_DATA))
            .toMatchObject({ kind: "refused", code: "module-not-allowed", entities: [1] });
        expect(setModuleSlots([2], [{ slot: 0, module: SPEED_3 }])(base, EDIT_DATA))
            .toMatchObject({ kind: "refused", code: "no-module-room", entities: [2] });
        expect(setModuleSlots([99], [{ slot: 0, module: SPEED_3 }])(base, EDIT_DATA))
            .toMatchObject({ kind: "refused", code: "no-entity", entities: [99] });
        expect(removeItemRequest(1, 0)(base, EDIT_DATA))
            .toMatchObject({ kind: "refused", code: "wrong-value", entities: [1] });
        expect(removeItemRequest(1, -1)(base, EDIT_DATA))
            .toMatchObject({ kind: "refused", code: "wrong-value", entities: [1] });
    });

    it("removes the last item_requests entry cleanly without touching modules", () => {
        const base = buildOf([
            at(1, "assembling-machine-3", 1.5, 1.5, {
                items: [
                    { id: { name: "speed-module-3" }, items: { in_inventory: [{ inventory: 4, stack: 0 }] } },
                    { id: { name: "speed-module-2" }, items: { in_inventory: [{ inventory: 1, stack: 0 }] } },
                ],
            }),
        ]);
        const after = edited(base, removeItemRequest(1, 0));
        expect(recordEntityOf(after, 1)).not.toHaveProperty("item_requests");
        expect(recordEntityOf(after, 1).modules).toEqual([{ name: "speed-module-3" }]);
    });

    it("preserves entity-level blueprint_rest.modules, blueprint_rest.item_requests, and unknown keys across set, clear, fill, remove, and setModules", () => {
        const base = buildOf([
            at(1, "assembling-machine-3", 1.5, 1.5, {
                recipe: "iron-gear-wheel",
                modules: ["extra"],
                item_requests: ["keep"],
                custom_keep: 42,
                items: [
                    { id: { name: "speed-module-2" }, items: { in_inventory: [{ inventory: 1, stack: 0, count: 1 }] } },
                ],
            }),
        ]);
        const expected_rest = { modules: ["extra"], item_requests: ["keep"], custom_keep: 42 };
        const before = recordEntityOf(base, 1);
        expect(before.blueprint_rest).toEqual(expected_rest);

        // set single slot
        const after_set = edited(base, setModuleSlots([1], [{ slot: 0, module: PROD_3 }]));
        expect(recordEntityOf(after_set, 1)).toEqual({ ...before, modules: [{ name: "productivity-module-3" }] });

        // fill slots
        const after_fill = edited(after_set, setModuleSlots([1], [
            { slot: 0, module: SPEED_3 },
            { slot: 1, module: SPEED_3 },
        ]));
        expect(recordEntityOf(after_fill, 1)).toEqual({
            ...before,
            modules: [{ name: "speed-module-3" }, { name: "speed-module-3" }],
        });

        // clear slot
        const after_clear = edited(after_fill, setModuleSlots([1], [{ slot: 1, module: null }]));
        expect(recordEntityOf(after_clear, 1)).toEqual({ ...before, modules: [{ name: "speed-module-3" }] });

        // remove item request
        const after_remove = edited(after_clear, removeItemRequest(1, 0));
        const { item_requests: _removed, ...without_requests } = before;
        expect(recordEntityOf(after_remove, 1)).toEqual({ ...without_requests, modules: [{ name: "speed-module-3" }] });

        // setModules clears only blueprint key `items`, keeping modules/item_requests/custom_keep in blueprint_rest
        const with_bad_items = buildOf([
            at(1, "assembling-machine-3", 1.5, 1.5, {
                recipe: "iron-gear-wheel",
                items: 5,
                modules: ["extra"],
                item_requests: ["keep"],
                custom_keep: 42,
            }),
        ]);
        const after_replace = edited(with_bad_items, setModules([1], [PROD_3]));
        const { blueprint_rest: _old_rest, ...replace_base } = recordEntityOf(with_bad_items, 1);
        expect(recordEntityOf(after_replace, 1)).toEqual({
            ...replace_base,
            modules: [{ name: "productivity-module-3" }],
            blueprint_rest: expected_rest,
        });
    });

    it("refuses lossy edits when blueprint_rest.items holds unread raw requests", () => {
        const base = buildOf([
            at(1, "assembling-machine-3", 1.5, 1.5, {
                recipe: "iron-gear-wheel",
                items: [
                    { id: { name: "speed-module" }, items: { in_inventory: [{ inventory: 4, stack: 0 }] } },
                    { id: { name: "coal" }, items: { in_inventory: [{ inventory: 1, stack: 0.5 }] } },
                ],
            }),
        ]);
        const before_rest = (recordEntityOf(base, 1).blueprint_rest as Record<string, unknown> | undefined)?.items;
        expect(before_rest).toBeDefined();

        const slot_outcome = setModuleSlots([1], [{ slot: 1, module: SPEED_3 }])(base, EDIT_DATA);
        expect(slot_outcome).toMatchObject({ kind: "refused", code: "wrong-value", entities: [1] });
        expect((slot_outcome as { reason: string }).reason).toMatch(/unread item requests/i);
        expect((recordEntityOf(base, 1).blueprint_rest as Record<string, unknown>).items).toEqual(before_rest);

        const remove_outcome = removeItemRequest(1, 0)(base, EDIT_DATA);
        expect(remove_outcome).toMatchObject({ kind: "refused", code: "wrong-value", entities: [1] });
    });

    it("allows clearing a stored module on a zero-slot prototype such as assembling-machine-1", () => {
        const base = buildOf([
            at(1, "assembling-machine-1", 1.5, 1.5, {
                items: [{ id: { name: "speed-module" }, items: { in_inventory: [{ inventory: 4, stack: 0 }] } }],
            }),
        ]);
        const cleared = edited(base, setModuleSlots([1], [{ slot: 0, module: null }]));
        expect(recordEntityOf(cleared, 1)).not.toHaveProperty("modules");
    });

    it("replaces or clears every entry in a named slot across all 6 storage shapes while keeping other slots and inventories byte-for-byte", () => {
        const fuel = { id: { name: "nutrients" }, items: { in_inventory: [{ inventory: 1, stack: 0, count: 5 }] } };
        const far_slot = { id: { name: "efficiency-module" }, items: { in_inventory: [{ inventory: 4, stack: 300, count: 1 }] } };
        const cases: [string, unknown[]][] = [
            ["empty", []],
            ["module", [{ id: { name: "speed-module-2" }, items: { in_inventory: [{ inventory: 4, stack: 0 }] } }]],
            ["request", [{ id: { name: "productivity-module-3" }, items: { in_inventory: [{ inventory: 4, stack: 0, count: 1 }] } }]],
            ["module and request", [
                { id: { name: "speed-module-3" }, items: { in_inventory: [{ inventory: 4, stack: 0 }] } },
                { id: { name: "productivity-module-3" }, items: { in_inventory: [{ inventory: 4, stack: 0, count: 1 }] } },
            ]],
            ["two requests", [
                { id: { name: "speed-module" }, items: { in_inventory: [{ inventory: 4, stack: 0, count: 1 }] } },
                { id: { name: "productivity-module-2" }, items: { in_inventory: [{ inventory: 4, stack: 0, count: 1 }] } },
            ]],
            ["count 2", [{ id: { name: "speed-module-3" }, items: { in_inventory: [{ inventory: 4, stack: 0, count: 2 }] } }]],
        ];

        for (const [label, slot0_items] of cases) {
            const base = buildOf([
                at(1, "assembling-machine-3", 1.5, 1.5, { recipe: "iron-gear-wheel", items: [...slot0_items, fuel, far_slot] }),
            ]);
            const before_rec = recordEntityOf(base, 1);
            const expected_untouched = (before_rec.item_requests as { inventory?: number; slot?: number }[])
                .filter(req => !(req.inventory === 4 && req.slot === 0));
            expect(expected_untouched, label).toHaveLength(2);

            // set slot 0
            const after_set = edited(base, setModuleSlots([1], [{ slot: 0, module: PROD_3 }]));
            expect(recordEntityOf(after_set, 1), `${label} set`).toEqual({
                ...before_rec,
                modules: [{ name: "productivity-module-3" }],
                item_requests: expected_untouched,
            });

            // clear slot 0
            const after_clear = edited(base, setModuleSlots([1], [{ slot: 0, module: null }]));
            const { modules: _m, ...without_modules } = before_rec;
            expect(recordEntityOf(after_clear, 1), `${label} clear`).toEqual({
                ...without_modules,
                item_requests: expected_untouched,
            });

            // fill slots 0..3
            const after_fill = edited(base, setModuleSlots([1], [0, 1, 2, 3].map(slot => ({ slot, module: SPEED_3 }))));
            expect(recordEntityOf(after_fill, 1), `${label} fill`).toEqual({
                ...before_rec,
                modules: [
                    { name: "speed-module-3" },
                    { name: "speed-module-3" },
                    { name: "speed-module-3" },
                    { name: "speed-module-3" },
                ],
                item_requests: expected_untouched,
            });

            // Undo/read check: a paste with the same 4 speed modules + untouched requests gives identical speeds
            const paste_fill = buildOf([
                at(1, "assembling-machine-3", 1.5, 1.5, {
                    recipe: "iron-gear-wheel",
                    items: [{ id: { name: "speed-module-3" }, items: { in_inventory: [0, 1, 2, 3].map(stack => ({ inventory: 4, stack })) } }, fuel, far_slot],
                }),
            ]);
            expect(readStored(after_fill).build.speeds, `${label} fill paste`).toEqual(readStored(paste_fill).build.speeds);
        }
    });

    it("allows unrelated quality changes when capacity does not shrink even with duplicate requests", () => {
        const base = buildOf([
            at(1, "assembling-machine-2", 1.5, 1.5, {
                items: [
                    { id: { name: "productivity-module" }, items: { in_inventory: [{ inventory: 4, stack: 0 }, { inventory: 4, stack: 1 }] } },
                    { id: { name: "speed-module-3" }, items: { in_inventory: [{ inventory: 4, stack: 1, count: 2 }] } },
                ],
            }),
            at(2, "beacon", 5.5, 1.5, {
                items: [
                    { id: { name: "speed-module" }, items: { in_inventory: [{ inventory: 1, stack: 0 }, { inventory: 1, stack: 1 }] } },
                    { id: { name: "speed-module-3" }, items: { in_inventory: [{ inventory: 1, stack: 1, count: 2 }] } },
                ],
            }),
        ]);
        expect(setValues([1], { quality: "rare" })(base, EDIT_DATA).kind).toBe("edited");
        expect(setValues([2], { quality: "rare" })(base, EDIT_DATA).kind).toBe("edited");
    });

    it("enforces beacon quality-scaled slot counts on setModuleSlots and quality downgrades", () => {
        const custom_data = {
            ...EDIT_DATA,
            beacon: {
                ...EDIT_DATA.beacon,
                beacon: {
                    ...EDIT_DATA.beacon.beacon!,
                    quality_affects_module_slots: true,
                    by_quality: {
                        normal: { level: 0, module_slots: 2, supply_area_distance: 3, distribution_effectivity: 1.5 },
                        uncommon: { level: 1, module_slots: 3, supply_area_distance: 4, distribution_effectivity: 1.7 },
                        rare: { level: 2, module_slots: 4, supply_area_distance: 5, distribution_effectivity: 1.9 },
                        epic: { level: 3, module_slots: 5, supply_area_distance: 6, distribution_effectivity: 2.1 },
                        legendary: { level: 5, module_slots: 7, supply_area_distance: 8, distribution_effectivity: 2.5 },
                    },
                },
            },
        };
        const base = buildOf([at(1, "beacon", 1.5, 1.5, { quality: "rare" })]);
        expect(moduleSlotsOfPrototype(custom_data.beacon, "rare")).toBe(4);
        const filled = setModuleSlots([1], [
            { slot: 0, module: SPEED_3 },
            { slot: 1, module: SPEED_3 },
            { slot: 2, module: SPEED_3 },
        ])(base, custom_data);
        expect(filled.kind).toBe("edited");
        const filled_build = (filled as { build: CaseBuild }).build;
        // Downgrading to normal (2 slots) would strand slot 2 and must be refused.
        expect(setValues([1], { quality: undefined })(filled_build, custom_data))
            .toMatchObject({ kind: "refused", code: "no-module-room", entities: [1] });
        // Downgrading to uncommon (3 slots) still fits slots 0..2.
        expect(setValues([1], { quality: "uncommon" })(filled_build, custom_data).kind).toBe("edited");
        // Unknown module in slot 0 does not block raising quality when slot count fits.
        const with_unknown = buildOf([
            at(1, "beacon", 1.5, 1.5, {
                items: [{ id: { name: "mod-speed-99" }, items: { in_inventory: [{ inventory: 1, stack: 0 }] } }],
            }),
        ]);
        expect(setValues([1], { quality: "rare" })(with_unknown, custom_data).kind).toBe("edited");
    });
});

describe("beaconReachIn and beaconSupplyArea", () => {
    it("matches readStoredBuild beacons.reaches for edge-touching receivers and excludes chests, inserters, and out-of-range entities", () => {
        // Beacon 3x3 at (1.5, 1.5) occupies tiles [0..2] x [0..2].
        // With supply_area_distance 3, area is [-3..5] x [-3..5] (rect -3,-3 -> 6,6).
        const base = buildOf([
            at(1, "assembling-machine-3", 7.5, 1.5), // occupies x: 6..8 -> outside [-3, 6)
            at(2, "assembling-machine-3", 6.5, 1.5), // occupies x: 5..7 -> edge tile x=5 is inside [-3, 6)
            at(3, "steel-chest", -3.5, -3.5),        // tile (-4, -4) -> 1 tile outside
            at(4, "steel-chest", -2.5, -2.5),        // chest inside corner -> ignored by beaconReachIn
            arm(5, 5.5, 5.5),                        // inserter inside corner -> ignored by beaconReachIn
        ]);
        const reach = beaconReachIn(base, EDIT_DATA, { name: "beacon", position: { x: 1.5, y: 1.5 } });
        expect(reach).toEqual({
            rect: { min_x: -3, min_y: -3, max_x: 6, max_y: 6 },
            reaches: [2],
            supply_area_distance: 3,
        });
        expect(beaconSupplyArea(EDIT_DATA, { name: "beacon", position: { x: 1.5, y: 1.5 } }))
            .toEqual({ rect: reach!.rect, supply_area_distance: 3 });

        const placed = edited(base, placeEntities([{ name: "beacon", position: { x: 1.5, y: 1.5 } }]));
        const read = readStored(placed);
        expect(read.beacons).toHaveLength(1);
        // The reader still records every entity in the supply area; beaconReachIn keeps only machines, drills, and silos.
        expect(read.beacons[0].reaches).toEqual([2, 4, 5]);
    });

    it("excludes moved beacon from its old position when given `without`", () => {
        const base = buildOf([
            at(1, "beacon", 1.5, 1.5),
            at(2, "electric-mining-drill", 5.5, 1.5),
            at(3, "steel-chest", 4.5, 1.5),
        ]);
        const moving = beaconReachIn(base, EDIT_DATA, { name: "beacon", position: { x: 3.5, y: 1.5 } }, new Set([1]));
        expect(moving?.reaches).toEqual([2]);
    });

    it("uses quality-scaled supply_area_distance when enabled in data", () => {
        const custom_data = {
            ...EDIT_DATA,
            beacon: {
                ...EDIT_DATA.beacon,
                beacon: {
                    ...EDIT_DATA.beacon.beacon!,
                    quality_affects_supply_area_distance: true,
                    by_quality: {
                        ...EDIT_DATA.beacon.beacon!.by_quality,
                        legendary: { level: 5, module_slots: 2, supply_area_distance: 8, distribution_effectivity: 2.5 },
                    },
                },
            },
        };
        const base = buildOf([at(1, "assembling-machine-3", 11.5, 1.5)]); // occupies x: 10..12
        expect(beaconReachIn(base, custom_data, { name: "beacon", position: { x: 1.5, y: 1.5 }, quality: "normal" })?.reaches).toEqual([]);
        expect(beaconReachIn(base, custom_data, { name: "beacon", position: { x: 1.5, y: 1.5 }, quality: "legendary" })?.reaches).toEqual([1]);
        expect(beaconQualityInfo(custom_data.beacon, "mod-unknown-quality")?.supply_area_distance).toBe(3);
    });

    it("exposes exact Factorio beacon scaling values via editDataOf", () => {
        expect(beaconQualityInfo(EDIT_DATA.beacon, "normal")).toEqual({
            level: 0, module_slots: 2, supply_area_distance: 3, distribution_effectivity: 1.5,
        });
        expect(beaconQualityInfo(EDIT_DATA.beacon, "rare")).toEqual({
            level: 2, module_slots: 2, supply_area_distance: 3, distribution_effectivity: 1.9,
        });
        expect(beaconQualityInfo(EDIT_DATA.beacon, "legendary")).toEqual({
            level: 5, module_slots: 2, supply_area_distance: 3, distribution_effectivity: 2.5,
        });
    });
});
