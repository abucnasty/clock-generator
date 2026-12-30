// What the clock generator does not read of an entity comes back at its place, also in rows that an edit moves or removes.
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { comparable, readEntity, throughRecord } from "../../tests/import/entity-records";
import { at } from "../../tests/import/layout-builds";
import { object, rows, value } from "../entities/record/fields";
import { recordKind } from "../entities/record/kind";
import { entityOfRecord, recordOfEntity } from "./entity";

/** A kind with an object, rows, and rows in rows, as inserters, splitters and requester chests have them */
const MADE_UP = recordKind({
    kind: "made-up", types: [],
    blueprint: {
        filter: object({}, { name: value(z.string()) }),
        filters: rows({ index: value(z.number()) }, { name: value(z.string()) }),
        request_filters: object({}, { sections: rows({ index: value(z.number()) }, { filters: rows({ index: value(z.number()) }, {}) }) }),
    },
    items: { module_inventory: 4 },
    stated: {},
});
const entity = (more: object) => at(1, "thing", 0.5, 0.5, { ...more });
const slots = (...places: object[]) => ({ in_inventory: places });

describe("the rest of an entity", () => {
    it("stays in the object or the row that it stood in", () => {
        const raw = JSON.parse(`{ "entity_number": 1, "name": "thing", "position": { "x": 0.5, "y": 0.5, "z": 1 }, "tags": { "a": [1] }, "kind": "x", "number": 3, "blueprint_rest": 1, "constructor": 2, "__proto__": { "b": 1 },
            "filter": { "name": "pipe", "new": 1 }, "filters": [{ "index": 1, "name": "pipe", "new": 1 }, { "index": 2, "new": 2 }],
            "request_filters": { "new": 1, "sections": [{ "index": 1, "new": 2, "filters": [{ "index": 1, "new": 3 }] }] } }`);
        const { record, wrong } = readEntity(MADE_UP, raw);
        expect(wrong).toEqual([]);
        expect(record.filters).toEqual([{ index: 1, name: "pipe", blueprint_rest: { new: 1 } }, { index: 2, blueprint_rest: { new: 2 } }]);
        expect(record.request_filters).toEqual({ sections: [{ index: 1, filters: [{ index: 1, blueprint_rest: { new: 3 } }], blueprint_rest: { new: 2 } }], blueprint_rest: { new: 1 } });
        expect(JSON.parse(JSON.stringify(entityOfRecord(MADE_UP, record)))).toEqual(raw);
        expect(throughRecord(MADE_UP, raw)).toEqual(raw);
        // an edit removes the first row
        expect(entityOfRecord(MADE_UP, { ...record, filters: record.filters!.slice(1) }).filters).toEqual([{ index: 2, new: 2 }]);
        // and one clears a field
        expect(entityOfRecord(MADE_UP, { ...record, filter: undefined })).not.toHaveProperty("filter");
    });

    it("has a wrong value at the smallest place that can hold it, with its path", () => {
        const raw = entity({ filter: null, filters: [{ index: 1, name: 5 }], request_filters: { sections: [{ index: "1" }] } });
        const { record, wrong } = readEntity(MADE_UP, raw);
        expect(record.filters).toEqual([{ index: 1, blueprint_rest: { name: 5 } }]);
        expect(record.request_filters).toEqual({ blueprint_rest: { sections: [{ index: "1" }] } });
        expect(record.blueprint_rest).toEqual({ filter: null });
        expect(wrong).toEqual([{ path: ["filter"], value: null }, { path: ["filters", 0, "name"], value: 5 }, { path: ["request_filters", "sections"], value: [{ index: "1" }] }]);
        expect(throughRecord(MADE_UP, raw)).toEqual(raw);
    });

    it("cannot make up for a missing name, number or position", () => {
        const { name: _name, ...nameless } = entity({});
        for (const [raw, path] of [[nameless, "name"], [entity({ entity_number: "1" }), "entity_number"], [entity({ position: { x: 1 } }), "position"]] as const) {
            expect(recordOfEntity(MADE_UP, raw, { wired: false })).toEqual({ kind: "refused", path, reason: `An entity of the blueprint has no ${path}, or a wrong one.` });
        }
        expect(recordOfEntity(MADE_UP, null, { wired: false })).toMatchObject({ kind: "refused" });
    });
});

describe("the items of an entity", () => {
    const speed = { name: "speed-module" };

    it("are modules by slot, and requests for all else", () => {
        const { record } = readEntity(MADE_UP, entity({ items: [
            { id: speed, items: slots({ inventory: 4, stack: 1 }, { inventory: 4, stack: 3, count: 1 }, { inventory: 4, stack: 300 }, { inventory: 1, stack: 0, count: 5 }) },
            { id: { name: "coal", quality: "rare" }, items: slots({ inventory: 4, stack: 1 }) }, { id: { name: "wood" } },
        ] }));
        expect(record.modules).toStrictEqual([null, speed, null, { ...speed, count: 1 }]);
        expect(record.item_requests).toEqual([
            { item: speed, inventory: 4, slot: 300 }, { item: speed, inventory: 1, slot: 0, count: 5 }, { item: { name: "coal", quality: "rare" }, inventory: 4, slot: 1 }, { item: { name: "wood" } },
        ]);
    });

    it.each([
        [[{ id: speed, items: slots({ inventory: 4, stack: 1 }, { inventory: 4, stack: 300 }, { inventory: 4, stack: 1, count: 2 }) }, { id: { name: "coal" }, items: slots({ inventory: 4, stack: 1 }) }]],
        [[{ id: { ...speed, level: 2 }, new: 1, items: { grid: [1], ...slots({ inventory: 4, stack: 0, new: 2 }, { inventory: 4, stack: 1 }) } }]],
        [[{ id: speed }, { id: speed, items: {} }, { id: speed, items: slots() }, { id: speed, new: 1, items: { grid: [1] } }]],
        [[{ id: speed, items: slots({ inventory: 4, stack: 0, count: 1 }, { inventory: 4, stack: 1 }) }, { id: { ...speed, quality: "normal" }, items: slots({ inventory: 4, stack: 2 }) }]],
    ])("come back from the record: %j", items => {
        const written = throughRecord(MADE_UP, entity({ items })) as Record<string, unknown>;
        expect(comparable(written)).toEqual(comparable(entity({ items })));
        expect(written.items).toHaveLength(items.length);
    });

    it.each([[{}], [[1]], [[{ id: { name: 1 } }]], [[{ id: { ...speed, quality: 1 } }]], [[{ id: speed, items: 1 }]], [[{ id: speed, items: { in_inventory: {} } }]], [[{ id: speed, items: slots({ inventory: 4 }) }]], [[{ id: speed, items: slots({ inventory: 4, stack: 0, count: "1" }) }]]])("stay in the rest where they are not what the game writes: %j", items => {
        const { record, wrong } = readEntity(MADE_UP, entity({ items }));
        expect([record.blueprint_rest, wrong]).toEqual([{ items }, [{ path: ["items"], value: items }]]);
    });
});

it("refuses a kind that states a field twice", () => {
    expect(() => recordKind({ kind: "twice", types: [], blueprint: { quality: value(z.string()) }, stated: {} })).toThrow("The record of twice states quality twice");
});
