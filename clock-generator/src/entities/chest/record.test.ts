// A user saves a build with chests and opens it again: each one still has its red bar, the items that it gives and what robots bring.
import { expect, it } from "vitest";
import { expectOwned, expectStored, expectThroughRecord, expectWrong, readEntity, refusedAt, samplesOf, throughRecord } from "../../../tests/import/entity-records";
import { at } from "../../../tests/import/layout-builds";
import { CHEST, type ChestRecord } from "./record";

const infinity = { index: 1, name: "coal", quality: "normal", count: 100, mode: "at-least" };
const request = {
    index: 1, count: 50, type: "item", name: "coal", quality: "rare", comparator: "=", import_from: "nauvis", request_from: "planet", max_count: 100, minimum_delivery_count: 0,
};
const section = { index: 1, active: false, group: "Coal", multiplier: 0.5, filters: [request, { index: 2, count: 0 }] };

it("gives every chest of the samples back to its blueprint", () => {
    const samples = samplesOf(CHEST);
    expect(samples.length).toBeGreaterThan(400);
    expectThroughRecord(CHEST, samples);
});

it.each(["steel-chest", "requester-chest", "infinity-chest", "linked-chest"])("has each field that the blueprint of a %s states", name => {
    expectOwned(CHEST, name, [{ bar: 0 }, { bar: 4 }, { infinity_settings: {} }, { infinity_settings: { remove_unfiltered_items: false } }, { infinity_settings: { filters: [] } }, { infinity_settings: { filters: [infinity, { name: "wood" }], remove_unfiltered_items: true } },
        { request_filters: {} }, { request_filters: { sections: [] } }, { request_filters: { sections: [{ index: 1 }, { index: 2, filters: [] }], trash_not_requested: false } }, { request_filters: { sections: [section], trash_not_requested: true } }]);
    expectWrong(CHEST, name, [{ bar: 1.5 }, { bar: -1 }, { bar: "4" }, { infinity_settings: null }, { request_filters: [] }]);
});

it("keeps a wrong or unread value where it was, and names the wrong one", () => {
    for (const [more, wrong] of [
        [{ infinity_settings: { filters: [{ index: 1 }] } }, ["infinity_settings.filters"]],
        [{ infinity_settings: { filters: [{ name: "coal", index: "1", quality: 1, count: "1", mode: 1 }], remove_unfiltered_items: 1 } }, ["filters.0.index", "filters.0.quality", "filters.0.count", "filters.0.mode", "remove_unfiltered_items"].map(key => `infinity_settings.${key}`)],
        [{ request_filters: { sections: [{ active: true }], trash_not_requested: 1 } }, ["request_filters.sections", "request_filters.trash_not_requested"]],
        [{ request_filters: { sections: [{ index: 1, active: 1, group: 1, multiplier: "1", filters: [{ index: 1 }] }] } }, ["active", "group", "multiplier", "filters"].map(key => `request_filters.sections.0.${key}`)],
        [{ request_filters: { sections: [{ index: 1, filters: [{ index: 1, count: 1, type: 1, name: 1, quality: 1, comparator: 1, import_from: 1, request_from: 1, max_count: "1", minimum_delivery_count: "1" }] }] } },
            ["type", "name", "quality", "comparator", "import_from", "request_from", "max_count", "minimum_delivery_count"].map(key => `request_filters.sections.0.filters.0.${key}`)],
        // nothing reads these
        [{ link_id: 7, filters: [{ index: 1, name: "coal" }], override_logistic_mode: "requester", request_filters: { request_from_buffers: true } }, []],
    ] as const) {
        const raw = at(5, "requester-chest", 0.5, 0.5, { ...more });
        expect(readEntity(CHEST, raw).wrong.map(({ path }) => path.join("."))).toEqual(wrong);
        expect(throughRecord(CHEST, raw)).toStrictEqual(raw);
    }
});

it("has the items that are requested for it", () => {
    const raw = at(5, "steel-chest", 0.5, 0.5, { items: [{ id: { name: "coal" }, items: { in_inventory: [{ inventory: 1, stack: 0, count: 5 }] } }] });
    expect(readEntity(CHEST, raw).record.item_requests).toStrictEqual([{ item: { name: "coal" }, inventory: 1, slot: 0, count: 5 }]);
    expect(throughRecord(CHEST, raw)).toStrictEqual(raw);
});

it("keeps what a circuit sets where a wire is on it, without the circuit", () => {
    const raw = at(5, "requester-chest", 0.5, 0.5), circuitSet = (control_behavior: object, wired = true) => readEntity(CHEST, { ...raw, control_behavior }, wired).record.circuit_set;
    expect(circuitSet({ set_requests: true })).toStrictEqual({ requests: true });
    expect(circuitSet({ circuit_condition_enabled: true })).toStrictEqual({ enabled: true });
    expect(circuitSet({ circuit_condition_enabled: true, set_requests: true })).toStrictEqual({ enabled: true, requests: true });
    expect(circuitSet({ circuit_condition_enabled: true, set_requests: true }, false)).toBeUndefined();
    expect(circuitSet({ read_contents: true })).toBeUndefined();
    expect(throughRecord(CHEST, { ...raw, control_behavior: { set_requests: true } }, true)).toStrictEqual(raw);
});

it("opens as it was saved, and is refused with a wrong value", () => {
    const stored: Partial<ChestRecord>[] = [{ circuit_set: { requests: true } }, { circuit_set: { enabled: true } }];
    expectStored(CHEST, "requester-chest", stored);
    const inRequest = (more: object) => ({ request_filters: { sections: [{ index: 1, filters: [{ ...request, ...more }] }] } });
    for (const [more, refused] of [
        [{ bar: -1 }, "wrong bar"], [{ infinity_settings: { filters: [{ index: 1 }] } }, "missing infinity_settings.filters.0.name"], [{ infinity_settings: { filters: [{ ...infinity, mode: 1 }] } }, "wrong infinity_settings.filters.0.mode"], [{ infinity_settings: { name: "water" } }, "unknown infinity_settings.name"],
        [{ request_filters: { sections: [{}] } }, "missing request_filters.sections.0.index"], [{ request_filters: { sections: [{ index: 1, active: "no" }] } }, "wrong request_filters.sections.0.active"], [{ request_filters: { trash_not_requested: null } }, "wrong request_filters.trash_not_requested"],
        [inRequest({ count: undefined }), "missing request_filters.sections.0.filters.0.count"], [inRequest({ max_count: "1" }), "wrong request_filters.sections.0.filters.0.max_count"], [inRequest({ level: 1 }), "unknown request_filters.sections.0.filters.0.level"],
        [inRequest({ name: undefined, blueprint_rest: { name: "coal" } }), "misplaced request_filters.sections.0.filters.0.blueprint_rest.name"],
        [{ circuit_set: { requests: false } }, "wrong circuit_set.requests"], [{ circuit_set: { enabled: null } }, "wrong circuit_set.enabled"], [{ circuit_set: { filters: null } }, "unknown circuit_set.filters"], [{ modules: [] }, "unknown modules"],
    ] as const) expect(refusedAt(CHEST, "requester-chest", more)).toBe(refused);
});
