import { describe, expect, it } from "vitest";
import { ConfigSchema } from "./schema";

const item = (name: string) => ({ name, quality: "normal" });
const gear = item("iron-gear-wheel"), stick = item("iron-stick");
const arm = (id: number, source: string, sink: string) => {
    const [from, to] = [source, sink].map(end => ({ type: end.split(" ")[0], id: Number(end.split(" ")[1]) }));
    return { id, source: from, sink: to, prototype: "stack-inserter", quality: "legendary", stack_size: 16 };
};
const maker = (id: number, recipe: ReturnType<typeof item>, crafting_speed = 1.25) =>
    ({ id, recipe, prototype: "assembling-machine-3", crafting_speed, productivity: 0 });
const lane = (ingredient: ReturnType<typeof item>, more: object = {}) => ({ ingredient, stack_size: 4, ...more });
const belt = (id: number, ...lanes: object[]) => ({ id, type: "turbo-transport-belt", lanes });

/** Gears (machine 1) and iron sticks (machine 2) from one chest of plates, both dropped onto belt 1: gears on lane 1, sticks on lane 2 */
function build(changes: object = {}) {
    return {
        format: 2,
        machines: [maker(1, gear), maker(2, stick)],
        belts: [belt(1, lane(gear), lane(stick))],
        chests: [{ id: 1, type: "infinity-chest", item_filter: [{ item_name: item("iron-plate"), request_count: 200 }] }],
        inserters: [arm(1, "chest 1", "machine 1"), arm(2, "machine 1", "belt 1"), arm(3, "chest 1", "machine 2"), arm(4, "machine 2", "belt 1")],
        ...changes,
    };
}

const listed = (changes: object = {}) => build({ setpoints: [{ item: gear, items_per_second: 2 }, { item: stick, items_per_second: 4 }], copies: 1, ...changes });
const parsed = (raw: object) => ConfigSchema.parse(raw);
const refusals = (raw: object) => {
    const result = ConfigSchema.safeParse(raw);
    return result.success ? [] : result.error.issues.map(({ path, message }) => ({ path, message }));
};
const lanesOf = (raw: object) => parsed(raw).belts.map(({ id, strategy, lanes }) =>
    ({ id, strategy, rates: lanes.map(it => "consumption_per_second" in it ? it.consumption_per_second : undefined) }));

describe("a configuration with setpoints", () => {
    it("reads as the same build written with setpoint and the rate of the sticks on their lane", () => {
        const by_hand = build({
            setpoint: { item: gear, items_per_second: 2, copies: 1 },
            belts: [{ ...belt(1, lane(gear), lane(stick, { consumption_per_second: 4 })), strategy: "export" }],
        });
        expect(parsed(listed())).toEqual(parsed(by_hand));
    });

    it("of one setpoint reads as setpoint", () => {
        const one = build({ setpoints: [{ item: gear, items_per_second: 2 }], copies: 2, copy_offset: { x: 0, y: 4 } });
        expect(parsed(one)).toEqual(parsed(build({ setpoint: { item: gear, items_per_second: 2, copies: 2, copy_offset: { x: 0, y: 4 } } })));
    });

    it("reads the same when it is parsed again", () => {
        const once = parsed(listed());
        expect(parsed(once)).toEqual(once);
    });

    it("divides the rate of a copy evenly over the output inserters, and a belt's part evenly over its lanes of the item", () => {
        // 8 a second over 2 copies is 4 a copy: 2 onto each belt, and 1 on each lane of belt 2
        const raw = listed({
            setpoints: [{ item: gear, items_per_second: 4 }, { item: stick, items_per_second: 8 }], copies: 2,
            belts: [belt(1, lane(gear), lane(stick)), belt(2, lane(stick), lane(stick))],
            inserters: [...build().inserters, arm(5, "machine 2", "belt 2")],
        });
        expect(lanesOf(raw)).toEqual([
            { id: 1, strategy: "export", rates: [undefined, 2] },
            { id: 2, strategy: "export", rates: [1, 1] },
        ]);
    });

    it("gives machines of one recipe parts by their speed", () => {
        // machine 2 crafts twice as fast as machine 3: of 6 sticks a second, 4 come from machine 2 and 2 from machine 3
        const raw = listed({
            setpoints: [{ item: gear, items_per_second: 2 }, { item: stick, items_per_second: 6 }],
            machines: [maker(1, gear), maker(2, stick, 1.25), maker(3, stick, 0.625)],
            belts: [belt(1, lane(gear), lane(stick)), belt(2, lane(stick), { ingredient: null, stack_size: 4 })],
            inserters: [...build().inserters, arm(5, "chest 1", "machine 3"), arm(6, "machine 3", "belt 2")],
        });
        expect(lanesOf(raw).map(it => it.rates)).toEqual([[undefined, 4], [2, undefined]]);
    });

    it("gives no part to a belt that the build takes the item from while another output belt of it exists", () => {
        // inserters 4 and 5 each take half of machine 2's sticks, to belts 1 and 2; inserter 6 takes sticks off belt 2,
        // so belt 2 is no output belt and belt 1 gets all 4 a second on its one lane of sticks
        const raw = listed({
            belts: [belt(1, lane(gear), lane(stick)), belt(2, lane(stick), lane(stick))],
            chests: [...build().chests, { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }],
            inserters: [...build().inserters, arm(5, "machine 2", "belt 2"), arm(6, "belt 2", "chest 2")],
        });
        expect(lanesOf(raw).map(it => it.rates)).toEqual([[undefined, 4], [undefined, undefined]]);
    });

    it("puts first the first product that the build does not take back, and the others after it in their order", () => {
        // machine 3 makes transport belts from gears that inserter 5 takes back off belt 1: the gears cannot set the clock
        const takes_gears = { machines: [maker(1, gear), maker(2, stick), maker(3, item("transport-belt"))],
            inserters: [...build().inserters, arm(5, "belt 1", "machine 3"), arm(6, "chest 1", "machine 3")] };
        const gears_first = listed(takes_gears);
        const sticks_first = listed({ ...takes_gears, setpoints: [{ item: stick, items_per_second: 4 }, { item: gear, items_per_second: 2 }] });
        expect(parsed(gears_first)).toEqual(parsed(sticks_first));
        expect(parsed(gears_first).setpoint).toMatchObject({ item: stick, items_per_second: 4 });
        expect(lanesOf(gears_first)).toEqual([{ id: 1, strategy: "export", rates: [2, undefined] }]);
        // a setpoint written by hand stays as it is written
        const by_hand = build({ ...takes_gears, setpoint: { item: gear, items_per_second: 2, copies: 1 },
            belts: [{ ...belt(1, lane(gear), lane(stick, { consumption_per_second: 4 })), strategy: "export" }] });
        expect(parsed(by_hand).setpoint.item).toEqual(gear);
    });

    it("drops a stated infinite end of a lane that gets a rate", () => {
        const raw = listed({ belts: [belt(1, lane(gear), lane(stick, { lane_end: { kind: "infinite" } }))] });
        expect(parsed(raw).belts[0].lanes[1]).toEqual(lane(stick, { consumption_per_second: 4 }));
    });
});

describe("a configuration with setpoints is refused", () => {
    it("without a setpoint in the list", () => {
        expect(refusals(build({ setpoints: [], copies: 1 })).map(it => it.path)).toEqual([["setpoints"]]);
    });

    it("with setpoint beside it", () => {
        expect(refusals(listed({ setpoint: { item: gear, items_per_second: 2, copies: 1 } })))
            .toEqual([{ path: ["setpoints"], message: "The configuration states setpoint and setpoints. State one of them." }]);
    });

    it("without copies", () => {
        expect(refusals(listed({ copies: undefined })).map(it => it.path)).toEqual([["copies"]]);
    });

    it("with the same item twice", () => {
        expect(refusals(listed({ setpoints: [{ item: gear, items_per_second: 2 }, { item: gear, items_per_second: 1 }] })))
            .toEqual([{ path: ["setpoints", 1, "item"], message: "The list names iron gear wheel twice. State each item once." }]);
    });

    it("with an item destroyed beside another setpoint", () => {
        expect(refusals(listed({ setpoints: [{ item: gear, items_per_second: 2 }, { item: stick, items_per_second: 4, counts: "destroyed" }] })))
            .toEqual([{ path: ["setpoints", 1, "counts"], message: "A setpoint that counts an item destroyed is the only setpoint of a build. Use setpoint for it." }]);
    });

    it("with a fluid beside another setpoint", () => {
        expect(refusals(listed({ setpoints: [{ item: gear, items_per_second: 2 }, { item: item("water"), items_per_second: 4 }] })))
            .toEqual([{ path: ["setpoints", 1, "item"], message: "Setpoint 2 is water, a fluid. A fluid is the only setpoint of a build. Use setpoint for it." }]);
    });

    it("with an item that no machine makes", () => {
        expect(refusals(listed({ setpoints: [{ item: gear, items_per_second: 2 }, { item: item("copper-cable"), items_per_second: 4 }] })))
            .toEqual([{ path: ["setpoints", 1, "item"], message: "No machine of the build makes copper cable. A setpoint names an item that the build makes." }]);
    });

    it("with an output that the engine does not count, as setpoint is", () => {
        const u235 = item("uranium-235");
        const machines = [...build().machines, { id: 3, recipe: item("uranium-processing"), prototype: "centrifuge", crafting_speed: 1, productivity: 0 }];
        const [refusal] = refusals(listed({ machines, setpoints: [{ item: gear, items_per_second: 2 }, { item: u235, items_per_second: 1 }] }));
        const [alone] = refusals(build({ machines, setpoint: { item: u235, items_per_second: 1, copies: 1 } }));
        expect({ ...refusal, alone: alone.path }).toEqual({ path: ["setpoints", 1, "item"], message: alone.message, alone: ["setpoint", "item"] });
    });

    it("with an item that no output inserter drops onto a belt", () => {
        expect(refusals(listed({ inserters: build().inserters.slice(0, 3) }))).toEqual([{ path: ["setpoints", 1, "item"],
            message: "No output inserter drops iron stick onto a belt that lists it. Each setpoint after the first leaves the build on a belt." }]);
    });

    it("with an item that leaves the build in a chest", () => {
        const into_chest = listed({
            chests: [...build().chests, { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }],
            inserters: [...build().inserters.slice(0, 3), arm(4, "machine 2", "chest 2")],
        });
        expect(refusals(into_chest)).toEqual([{ path: ["setpoints", 1, "item"],
            message: "Inserter 4 puts iron stick into a chest. Each setpoint after the first leaves the build on a belt." }]);
    });

    it("with output inserters of different hand sizes for an item, in either order of the list", () => {
        const [gears, sticks] = [{ item: gear, items_per_second: 2 }, { item: stick, items_per_second: 4 }];
        const inserters = [...build().inserters, { ...arm(5, "machine 2", "belt 1"), stack_size: 12 }];
        const message = "The output inserters of iron stick have hands of different sizes: inserter 4 has 16 and inserter 5 has 12. Give them the same hand size.";
        expect(refusals(listed({ inserters, setpoints: [gears, sticks] }))).toEqual([{ path: ["setpoints", 1, "item"], message }]);
        expect(refusals(listed({ inserters, setpoints: [sticks, gears] }))).toEqual([{ path: ["setpoints", 0, "item"], message }]);
        // a rate stated on the lane keeps its build as it was
        expect(refusals(build({ inserters, setpoint: { ...gears, copies: 1 }, belts: [{ ...belt(1, lane(gear), lane(stick, { consumption_per_second: 4 })), strategy: "export" }] }))).toEqual([]);
    });

    it("with an item whose output lane is a dead end", () => {
        expect(refusals(listed({ belts: [belt(1, lane(gear), lane(stick, { lane_end: { kind: "dead_end" } }))] }))).toEqual([{ path: ["setpoints", 1, "item"],
            message: "Lane 2 of belt 1 is a dead end, and iron stick leaves the build on it. Remove the lane end: the rate in setpoints gives the lane an infinite end." }]);
    });

    it("with a rate on a lane of an item of the list, and not with one of another item", () => {
        const stated = listed({ belts: [{ ...belt(1, lane(gear), lane(stick, { consumption_per_second: 4 })), strategy: "export" }] });
        expect(refusals(stated)).toEqual([{ path: ["belts", 0, "lanes", 1, "consumption_per_second"],
            message: "Lane 2 of belt 1 states a consumption rate for an item of setpoints. The rate in setpoints is enough. Remove the consumption rate." }]);
        const other = build({ setpoints: [{ item: gear, items_per_second: 2 }], copies: 1,
            belts: [{ ...belt(1, lane(gear), lane(stick, { consumption_per_second: 4 })), strategy: "export" }] });
        expect(refusals(other)).toEqual([]);
    });
});
