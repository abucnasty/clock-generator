import { describe, expect, it } from "vitest";
import { parseConfigFromObject } from "./config-browser";
import { ConfigValidationError } from "./errors";
import { FluidTopologySchema } from "./fluid-topology";
import { ConfigSchema } from "./schema";

const item = (name: string, more: object = {}) => ({ name, ...more });
const lane = (ingredient: object | null) => ({ ingredient, stack_size: 1 });
const belt = (first: object) => ({ id: 1, type: "transport-belt", lanes: [lane(first), lane(null)] });
// a refinement of the whole config refuses `supply_tiles` on a lane that no inserter takes from
const refused_later = { ...belt(item("iron-plate")), lanes: [{ ...lane(item("iron-plate")), supply_tiles: 3 }, lane(null)] };

const config = (more: object = {}) => ({
    setpoint: { item: item("iron-gear-wheel"), items_per_second: 1, copies: 1 },
    machines: [], inserters: [], belts: [], ...more,
});

/** What the user reads for the config, a line each */
const texts = (raw: unknown): string[] => {
    const result = ConfigSchema.safeParse(raw);
    return result.success ? [] : new ConfigValidationError(result.error, raw).getFormattedIssues().split("\n");
};

const setpoint = (more: object) => ({ setpoint: { ...config().setpoint, ...more } });

describe("the text of a config error", () => {
    it("is about the unknown key alone, and not about what the config would be refused for without it", () => {
        expect(texts(config({ belts: [refused_later] }))).toEqual([expect.stringContaining("belts[0].lanes[0].supply_tiles: Lane 1 of belt 1 states supply_tiles 3")]);
        expect(texts(config({ belts: [refused_later], ...setpoint({ item: item("iron-gear-wheel", { extra: 1 }) }) })))
            .toEqual(['setpoint.item: Unrecognized key: "extra"']);
    });

    it("names an unknown key beside the other errors of the object", () => {
        expect(texts(config(setpoint({ item: { name: 1, extra: 1, another: 1 } })))).toEqual([
            "setpoint.item.name: Invalid input: expected string, received number (expected string)",
            'setpoint.item: Unrecognized keys: "extra", "another"',
        ]);
    });

    it("keeps an unknown key when the object is described, made optional or refined", () => {
        const output_belt = { stretches: [{ points: [{ lane_end: { kind: "infinite", extra: 1 } }] }] };
        expect(texts(config({ belts: [refused_later], output_belt }))).toEqual(['output_belt.stretches[0].points[0].lane_end: Unrecognized key: "extra"']);
        const source = { type: "belt", id: 1, path_position: { 1: 1, 3: 1 } };
        expect(texts(config({ belts: [refused_later], inserters: [{ source, sink: { type: "machine", id: 1 }, stack_size: 1 }] })))
            .toEqual(['inserters[0].source.path_position: Unrecognized key: "3"']);
    });

    it("is of the union where an option has an unknown key", () => {
        expect(texts(config({ belts: [belt(item("iron-plate", { extra: 1 }))] }))).toEqual(["belts[0]: Invalid input"]);
        expect(texts(config(setpoint({ items_per_second: { numerator: 1, denominator: 2, extra: 1 } })))).toEqual(["setpoint.items_per_second: Invalid input"]);
    });

    it("names the allowed values for a type that no option has", () => {
        const chests = "Expected one of: buffer-chest, infinity-chest, car, tank, cargo-wagon, rocket-silo";
        expect(texts(config({ chests: [{ type: "wooden", id: 1 }] }))).toEqual([`chests[0].type: ${chests}`]);
        expect(texts(config({ chests: [{ id: 1 }] }))).toEqual([`chests[0].type: ${chests}`]);
        expect(() => parseConfigFromObject(config({ chests: [{ type: "wooden", id: 1 }] }))).toThrow(`Configuration check failed at 'chests[0].type': ${chests}`);
    });

    it("names the allowed values wherever a field says which kind an entry is", () => {
        const machine = { type: "machine", id: 1 };
        const inserter = (more: object) => ({ source: machine, sink: machine, stack_size: 1, ...more });
        const enabled = (enable_control: object) => config({ inserters: [inserter({ overrides: { enable_control } })] });
        const drill = { id: 1, type: "electric-mining-drill", mined_item_name: item("iron-ore"), speed_bonus: 0, productivity: 0, target: { type: "lab", id: 1 } };
        const recycler = { id: 1, recipe: item("iron-gear-wheel-recycling"), crafting_speed: 1, productivity: 0, result_target: { type: "drill", id: 1 } };
        const cases: [object, string][] = [
            [config({ inserters: [inserter({ source: { type: "lab", id: 1 }, sink: { id: 1 } })] }),
                "inserters[0].source.type: \"lab\" is not supported yet: labs are not modelled: they consume no recipe\ninserters[0].sink.type: Expected one of: belt, machine, chest"],
            [config({ inserters: [inserter({ source: { type: "drill", id: 1 } })] }), "inserters[0].source.type: Expected one of: belt, machine, chest"],
            [enabled({ mode: "NEVER" }), "inserters[0].overrides.enable_control.mode: Expected one of: AUTO, ALWAYS, CLOCKED, CONDITIONAL"],
            [config({ drills: { configs: [{ ...drill, target: { type: "tank", id: 1 } }] } }), "drills.configs[0].target.type: Expected one of: machine, chest, belt"],
            [config({ machines: [recycler] }), "machines[0].result_target.type: Expected one of: chest, machine"],
            [config({ inserters: [inserter({ source: { type: "belt", id: 1, pickup_capture: { status: "open" } } })] }),
                "inserters[0].source.pickup_capture.status: Expected one of: supported, unsupported, unclassified"],
        ];
        for (const [raw, expected] of cases) expect(texts(raw)).toEqual(expected.split("\n"));
        const capacity = FluidTopologySchema.safeParse({ segments: [{ id: "a", capacity: { kind: "guessed" } }] });
        expect(capacity.error!.issues.map(issue => issue.message)).toContain("Expected one of: known, unresolved");
    });

    it("is of the union around it where such a field is in an option of another union", () => {
        const lanes = [{ ...lane(null), lane_end: { kind: "open" } }, lane(null)];
        expect(texts(config({ belts: [{ ...belt(item("iron-plate")), lanes }] }))).toEqual(["belts[0]: Invalid input"]);
        const rule = { left: { type: "TIME" }, operator: ">", right: { type: "CONSTANT", value: 1 } };
        const enable_control = { mode: "CONDITIONAL", rule_set: { operator: "AND", rules: [rule] } };
        const machine = { type: "machine", id: 1 };
        expect(texts(config({ inserters: [{ source: machine, sink: machine, stack_size: 1, overrides: { enable_control } }] })))
            .toEqual(["inserters[0].overrides.enable_control.rule_set.rules[0]: Invalid input"]);
    });

    it("calls an infinite number a number", () => {
        for (const copies of [Infinity, -Infinity]) {
            expect(texts(config(setpoint({ copies })))).toEqual(['setpoint.copies: Invalid input: expected number, received number (expected number, received "Infinity")']);
        }
    });

    it("says the limit of a whole number", () => {
        const chest = (id: number) => ({ chests: [{ type: "infinity-chest", id }] });
        expect(texts(config(chest(2 ** 53)))).toEqual(["chests[0].id: Too big: expected int to be <9007199254740991 (expected value < 9007199254740991)"]);
        expect(texts(config(chest(-(2 ** 53))))[0]).toBe("chests[0].id: Too small: expected int to be >-9007199254740991 (expected value > -9007199254740991)");
    });

    it("counts the values of a pair", () => {
        const ticks = (values: unknown) => {
            const segments = [{ id: "a", capacity: { kind: "known", volume: 1, source: "measured", ticks: values } }];
            const result = FluidTopologySchema.safeParse({ segments });
            return result.error!.issues.flatMap(({ path, message }) => path.includes("ticks") ? [`${path.join(".")}: ${message}`] : []);
        };
        expect(ticks([1, 2])).toEqual([]);
        expect(ticks([])).toEqual(["segments.0.capacity.ticks: Too small: expected array to have >2 items"]);
        expect(ticks([1])).toEqual(["segments.0.capacity.ticks.1: Invalid input: expected number, received undefined"]);
        expect(ticks([1, 2, 3])).toEqual(["segments.0.capacity.ticks: Too big: expected array to have <2 items"]);
    });
});
