// A user saves a build and opens it again: its settings are the same, and a file that is damaged or edited by hand is refused with the place.
import { describe, expect, it } from "vitest";
import { RESEARCH } from "../../tests/import/layout-builds";
import { itemRef } from "../data/item-ref";
import { BUILD_FORMAT } from "./format";
import { readHead, referenceProblemOf, type BuildHead } from "./head";

const { profile, template, bonuses } = RESEARCH;
const gear = itemRef("iron-gear-wheel");
const needed: BuildHead = { setpoint: { item: null, items_per_second: 10, copies: 1 }, research: { profile, template, bonuses } };
const read = (more: object, entities: unknown = []) => readHead(JSON.parse(JSON.stringify({ format: BUILD_FORMAT, ...needed, ...more, entities })));
const refusedAt = (more: object, entities?: unknown) => {
    const head = read(more, entities);
    return head.kind === "refused" ? [head.path, head.reason] : "opened";
};
const wrong = (field: string) => [field, `The field ${field} has a wrong value.`];
const unknown = (field: string) => [field, `The build has a field that this version does not know: ${field}.`];
const setpoint = (more: object) => ({ setpoint: { ...needed.setpoint, ...more } });

describe("the head of a saved build", () => {
    it("opens as it was saved, with nothing added", () => {
        for (const more of [
            {}, { name: "" }, { name: "Gears" }, setpoint({ item: gear, items_per_second: { numerator: 1, denominator: 3 }, copies: 4, copy_offset: { x: 0, y: -7.5 }, counts: "destroyed" }), setpoint({ counts: "made" }),
            { research: { profile: "Mine", template: null, bonuses: { ...bonuses, recipes: {} } } }, { advanced: {} }, { advanced: { setpoint_swing_count: 3, search_for_fewer_wake_ups: false, judged_start: "cold" } },
            { section: {} }, { section: { entities: [], product: gear } }, { tiles: [{ name: "concrete", position: { x: 0, y: 0 } }], wires: [[1, 5, 2, 5]], stock_connections: [{ stock: 1, front: 2 }], schedules: [{ locomotives: [1] }] },
            { tiles: [], wires: [], stock_connections: [], schedules: [] }, { blueprint_version: 0 }, { blueprint_rest: { label: "x", tiles: [null], wires: "none", version: "x" } },
        ]) expect(read(more, [{ any: 1 }])).toStrictEqual({ kind: "head", head: { ...needed, ...more }, entities: [{ any: 1 }] });
    });

    it.each([
        [{ name: null }, "name"], [setpoint({ item: "gear" }), "setpoint.item"], [setpoint({ items_per_second: 0 }), "setpoint.items_per_second"], [setpoint({ items_per_second: { numerator: 2, denominator: 4 } }), "setpoint.items_per_second"],
        [setpoint({ copy_offset: { x: 1, y: null } }), "setpoint.copy_offset.y"], [setpoint({ counts: "both" }), "setpoint.counts"], [{ research: { profile: "", template, bonuses } }, "research.profile"], [{ research: { profile, template: "all", bonuses } }, "research.template"],
        [{ research: { profile, template, bonuses: { ...bonuses, belt_stack_size_bonus: -1 } } }, "research.bonuses.belt_stack_size_bonus"], [{ advanced: { setpoint_swing_count: 0 } }, "advanced.setpoint_swing_count"],
        [{ advanced: { search_for_fewer_wake_ups: "yes" } }, "advanced.search_for_fewer_wake_ups"], [{ advanced: { judged_start: "warm" } }, "advanced.judged_start"], [{ section: { entities: ["1"] } }, "section.entities.0"], [{ section: { product: null } }, "section.product"],
        [{ tiles: [{ name: 1, position: { x: 0, y: 0 } }] }, "tiles.0.name"], [{ tiles: [{ name: "concrete", position: { x: 0.5, y: 0 } }] }, "tiles.0.position.x"], [{ wires: [[1, 5, 2, "5"]] }, "wires.0.3"], [{ stock_connections: [{ stock: null }] }, "stock_connections.0.stock"], [{ stock_connections: [{ stock: 1, back: "2" }] }, "stock_connections.0.back"],
        [{ stock_connections: [{ stock: 1, front: 1.5 }] }, "stock_connections.0.front"], [{ schedules: [{ locomotives: 1 }] }, "schedules.0.locomotives"], [{ blueprint_version: -1 }, "blueprint_version"], [{ blueprint_rest: null }, "blueprint_rest"],
    ])("refuses the wrong value in %j", (more, field) => {
        expect(refusedAt(more)).toEqual(wrong(field));
    });

    it.each([
        [{ blueprint: {} }, "blueprint"], [setpoint({ rate: 1 }), "setpoint.rate"], [setpoint({ copy_offset: { x: 1, y: 1, z: 1 } }), "setpoint.copy_offset.z"], [{ research: { profile, template, bonuses, base: {} } }, "research.base"],
        [{ research: { profile, template, bonuses: { ...bonuses, new: 1 } } }, "research.bonuses.new"], [{ section: { entity: 1 } }, "section.entity"], [{ schedules: [{ schedule: {} }] }, "schedules.0.schedule"],
        // a configuration keeps this name
        [{ advanced: { terminal_swing_count: 3 } }, "advanced.terminal_swing_count"],
    ])("refuses the unknown field in %j", (more, field) => {
        expect(refusedAt(more)).toEqual(unknown(field));
    });

    it("names a missing field and adds none", () => {
        expect(refusedAt({ setpoint: undefined })).toEqual(["setpoint", "The build does not have the field setpoint."]);
        expect(refusedAt({ research: undefined })).toEqual(["research", "The build does not have the field research."]);
        expect(refusedAt(setpoint({ item: { name: "pipe" } }))).toEqual(["setpoint.item.quality", "The build does not have the field setpoint.item.quality."]);
        expect(readHead({ format: BUILD_FORMAT, ...needed })).toMatchObject({ path: "entities", reason: "The build does not have the field entities." });
        expect(refusedAt({}, {})).toEqual(wrong("entities"));
    });

    it("says in words of its own what is wrong with the copies, the precision and a circuit wire", () => {
        expect(refusedAt(setpoint({ copies: 1.5 }))).toEqual(["setpoint.copies", expect.stringContaining("must be a whole number")]);
        expect(refusedAt(setpoint({ items_per_second: { numerator: 1, denominator: Number.MAX_SAFE_INTEGER }, copies: 7 }))).toEqual(["setpoint.items_per_second", expect.stringContaining("exceeds the supported precision")]);
        expect(refusedAt({ wires: [[1, 5, 2, 5], [1, 1, 2, 1]] })).toEqual(["wires.1", "The build has a circuit wire, and a build is saved without its circuits."]);
    });

    it.each([
        [{ entities: [] }, "entities"], [{ version: 1 }, "version"], [{ wires: [] }, "wires"], [{ wires: ["x", [1, 1, 2, 1]] }, "wires"], [{ tiles: [null, { name: "concrete", position: { x: 0, y: 0 } }] }, "tiles"], [{ stock_connections: [] }, "stock_connections"], [{ wires: [null, [1, 5, 2, 5]] }, "wires"], [{ schedules: [{}] }, "schedules"],
    ])("refuses in the rest what the build has a place for, and circuits: %j", (blueprint_rest, key) => {
        expect(refusedAt({ blueprint_rest })).toEqual([`blueprint_rest.${key}`, expect.stringContaining("is in the wrong place")]);
    });

    it("refuses other formats before anything else", () => {
        expect(readHead({ format: "3.1" })).toMatchObject({ path: "format", reason: expect.stringContaining("update the clock generator") });
        expect(readHead({ format: 3 })).toMatchObject({ path: "format", reason: expect.stringContaining("draft") });
        expect(readHead({ format: 2 })).toMatchObject({ kind: "refused", reason: expect.stringContaining("configuration") });
        expect(readHead(null)).toMatchObject({ kind: "refused" });
    });
});

describe("the references of a build", () => {
    const entities = [{ entity_number: 1 }, { entity_number: 2 }];
    const lists = { wires: [[1, 5, 2, 5]], stock_connections: [{ stock: 1, front: 2, back: 2 }], schedules: [{ locomotives: [1, 2] }, {}], section: { entities: [2, 1] } } as unknown as Partial<BuildHead>;
    const problemOf = (more: object) => referenceProblemOf({ ...needed, ...more }, entities);

    it("are to entities that exist", () => {
        expect(problemOf({})).toBeUndefined();
        expect(problemOf(lists)).toBeUndefined();
    });

    it.each([
        [{ wires: [[1, 5, 2, 5], [9, 5, 1, 5]] }, "wires.1.0"], [{ wires: [[1, 5, 9, 5]] }, "wires.0.2"], [{ stock_connections: [{ stock: 9 }] }, "stock_connections.0.stock"], [{ stock_connections: [{ stock: 1, front: 9 }] }, "stock_connections.0.front"],
        [{ stock_connections: [{ stock: 1, back: 9 }] }, "stock_connections.0.back"], [{ schedules: [{}, { locomotives: [1, 9] }] }, "schedules.1.locomotives.1"], [{ section: { entities: [1, 9] } }, "section.entities.1"],
        // a later entity 9 would get the wire, the wagon or the schedule
        [{ blueprint_rest: { wires: [null, [1, 5, 9]] } }, "blueprint_rest.wires.1.2"], [{ blueprint_rest: { stock_connections: [{ front: 9 }] } }, "blueprint_rest.stock_connections.0.front"],
        [{ schedules: [{ blueprint_rest: { locomotives: [9, null] } }] }, "schedules.0.blueprint_rest.locomotives.0"],
    ])("are refused where the entity does not exist: %j", (more, path) => {
        expect(problemOf(more)).toEqual({ kind: "refused", path, reason: `The field ${path} names entity 9, and the build has no entity with this number.` });
    });

    it("need one entity for each number", () => {
        expect(referenceProblemOf(needed, [...entities, { entity_number: 1 }])).toEqual({ kind: "refused", path: "entities.2.entity_number", reason: "The build has more than one entity with the number 1." });
    });
});
