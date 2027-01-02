import { describe, expect, it } from "vitest";
import { arm, at, belts, blueprintOf, encode, importOf, type RawEntity } from "../../tests/import/layout-builds";
import { GEARS } from "../../tests/import/made-builds";
import { ConfigSchema, type Config } from "../config/schema";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { itemRef } from "../data/item-ref";
import { pasteConfigOf } from "../../tests/import/paste-clock/paste-clock-helpers";

const machine = (n: number, x: number, y: number, recipe: string) => at(n, "assembling-machine-3", x, y, { recipe });
const source = (n: number, x: number, y: number, ...items: string[]) => at(n, "infinity-chest", x, y, {
    infinity_settings: { remove_unfiltered_items: false, filters: items.map((name, index) => ({ index: index + 1, name, quality: "normal", comparator: "=", count: 200, mode: "at-least" })) },
});
const turbo = (n: number, x: number, y: number, direction: number) => at(n, "turbo-transport-belt", x, y, { direction });

/**
 * Gears (machine 1) and sticks (machine 2) from one chest of plates. An inserter picks up on the side of its direction and drops
 * onto the far lane. Inserter 12 drops east onto the belt while it runs south: the left lane. Inserter 14 drops south onto
 * it after its turn to the east: the right lane.
 */
const DIRECT = [
    machine(1, 1.5, 3.5, "iron-gear-wheel"), machine(2, 7.5, 1.5, "iron-stick"), source(3, 4.5, 2.5, "iron-plate"),
    arm(11, 3.5, 2.5, { direction: 4 }), arm(12, 3.5, 3.5, { direction: 12 }), arm(13, 5.5, 2.5, { direction: 12 }), arm(14, 7.5, 3.5),
    turbo(21, 4.5, 3.5, 8), ...belts(22, 6, 4.5, 4.5),
];

/**
 * Gears (machine 1) go straight into the machines of inserters (2) and transport belts (3), and one chest gives all three the rest.
 * Inserter 16 drops south onto the belt while it runs west: the left lane. Inserter 17 drops south onto it where it runs east: the right lane.
 */
const SIDELOADED = [
    machine(1, 1.5, -2.5, "iron-gear-wheel"), machine(2, -2.5, -0.5, "inserter"), machine(3, 3.5, 1.5, "transport-belt"), source(4, 0.5, 0.5, "iron-plate", "electronic-circuit"),
    arm(11, 0.5, -0.5, { direction: 8 }), arm(12, -0.5, -1.5, { direction: 4 }), arm(13, 2.5, -0.5), arm(14, -0.5, 0.5, { direction: 4 }), arm(15, 1.5, 0.5, { direction: 12 }),
    arm(16, -1.5, 1.5), arm(17, 3.5, 3.5),
    turbo(21, -1.5, 2.5, 12), turbo(22, -2.5, 2.5, 12), turbo(23, -3.5, 2.5, 12), turbo(24, -4.5, 2.5, 8), turbo(25, -4.5, 3.5, 8), ...belts(26, 11, -4.5, 4.5),
];

/** The sticks of `DIRECT` go into a chest. They come second in the order of the names, and only the first setpoint may leave into a chest. */
const STICKS_IN_CHEST = [...DIRECT.filter(({ entity_number }) => entity_number <= 21), turbo(22, 4.5, 4.5, 8), turbo(23, 4.5, 5.5, 8), at(30, "steel-chest", 7.5, 4.5)];

const paste = (entities: readonly RawEntity[]) => importOf(encode(blueprintOf(entities)));

/** Who feeds whom and what each lane carries, with machines by their recipe, so that two lists of rows with other numbers compare */
function joined({ machines, belts: belt_rows, inserters }: Pick<Config, "machines" | "belts" | "inserters">) {
    const recipes = new Map(machines.map(it => [it.id, it.recipe.name]));
    const name = (end: { type: string; id: number }) => end.type === "machine" ? recipes.get(end.id) : end.type;
    return {
        machines: machines.map(it => `${it.recipe.name} at ${it.crafting_speed}`).sort(),
        belts: belt_rows.map(({ type, lanes }) => [type, ...lanes.map(lane => `${lane.ingredient?.name} x${lane.stack_size}`)]),
        inserters: inserters.map(it => `${name(it.source)} to ${name(it.sink)}, hand ${it.stack_size}`).sort(),
    };
}

// The machines run at speed 1.25 and a craft of each recipe takes half a second: 2.5 crafts a second.
describe("the setpoints that an import of several products suggests", () => {
    // Direct: 2.5 gears and 5 sticks a second, so the gears decide. Side-loaded: an inserter takes a gear and a belt half of one, so
    // both at r take 1.5 r gears of 2.5 a second, and r is 5/3.
    it.each([
        ["gears and sticks", DIRECT, config_paths.IRON_GEAR_WHEEL_AND_IRON_STICK_DIRECT, ["iron-gear-wheel", "iron-stick"], 2.5],
        ["inserters and transport belts", SIDELOADED, config_paths.INSERTER_AND_TRANSPORT_BELT_SIDELOADED, ["inserter", "transport-belt"], 5 / 3],
    ] as const)("%s: the highest equal rate of both, with the machine that limits it", async (_, entities, sample, items, rate) => {
        const build = paste(entities);
        expect(build.questions).toEqual([]);
        expect(joined(build)).toEqual(joined(await loadConfigFromFile(sample)));
        expect(build.suggested_target).toBeNull();
        const { setpoints, copies, limit } = build.suggested_setpoints!;
        expect(copies).toBe(1);
        expect(setpoints.map(it => it.item)).toEqual(items.map(name => itemRef(name)));
        for (const { items_per_second } of setpoints) {
            expect(items_per_second).toBeCloseTo(rate, 12);
            expect(items_per_second).toBeLessThanOrEqual(rate);
        }
        expect(limit).toMatch(/^Machine \d+ \(iron gear wheel\) crafts at most 2\.5 a second/);
    });

    it("states a product that leaves into a chest first, as a list needs it", () => {
        const build = paste(STICKS_IN_CHEST);
        expect(build.questions).toEqual([]);
        expect(build.suggested_setpoints?.setpoints).toEqual([
            { item: itemRef("iron-stick"), items_per_second: 2.5 }, { item: itemRef("iron-gear-wheel"), items_per_second: 2.5 },
        ]);
        const { setpoint: _setpoint, ...rows } = pasteConfigOf(build, { item: itemRef("iron-stick"), copies: 1, items_per_second: 1 }) as Record<string, unknown>;
        expect(ConfigSchema.safeParse({ ...rows, setpoints: build.suggested_setpoints!.setpoints, copies: 1 }).success).toBe(true);
    });

    it("has none for a single product", () => {
        const build = paste(GEARS);
        expect(build.suggested_target?.target.item).toEqual(itemRef("iron-gear-wheel"));
        expect(build).not.toHaveProperty("suggested_setpoints");
    });
});
