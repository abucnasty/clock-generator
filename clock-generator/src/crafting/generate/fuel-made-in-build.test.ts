import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema, type Config } from "../../config/schema";
import { itemRef } from "../../data/item-ref";
import { openNativeSession } from "../../node";
import { quiet } from "../generate-blueprint-test-helpers";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { validateConfig } from "../plan/validate-config";

const chest = (id: number) => ({ type: "chest", id }), machine = (id: number) => ({ type: "machine", id }), belt = (id: number) => ({ type: "belt", id });
const arm = (id: number, source: object, sink: object, ...items: string[]) =>
    ({ id, source, sink, prototype: "stack-inserter", quality: "legendary", stack_size: 16, filters: items.map(it => itemRef(it)) });
const maker = (id: number, recipe: string, prototype: string, crafting_speed: number, fuel?: string) =>
    ({ id, recipe: itemRef(recipe), prototype, crafting_speed, productivity: 0, ...(fuel && { fuel: itemRef(fuel) }) });
/** Machine 1 makes jelly from chest 1, and chest 2 removes what comes out; machine 2 and what goes with it are `more` */
const jellyBuild = (second: object, inserters: object[], more: { setpoint?: object; chests?: object[]; belts?: object[] } = {}): Config => ConfigSchema.parse({
    setpoint: more.setpoint ?? { item: itemRef("jelly"), items_per_second: 4, copies: 1 }, belts: more.belts ?? [],
    machines: [maker(1, "jellynut-processing", "biochamber", 2, "nutrients"), second],
    chests: [{ id: 1, type: "infinity-chest", item_filter: ["jellynut", "spoilage", "nutrients", "iron-ore", "landfill"].map(it => ({ item_name: itemRef(it), request_count: 200 })) },
        { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }, ...(more.chests ?? [])],
    inserters: [arm(1, chest(1), machine(1), "jellynut"), arm(3, machine(1), chest(2), "jelly"), ...inserters],
});
const nutrients = (inserters: object[], more = {}) => jellyBuild(maker(2, "nutrients-from-spoilage", "assembling-machine-3", 1),
    [arm(4, machine(1), chest(2), "jellynut-seed"), arm(5, chest(1), machine(2), "spoilage"), ...inserters], more);
const errorOf = (run: () => unknown) => { try { run(); } catch (error) { return error as Error; } return undefined; };

let close: () => void;
beforeEach(() => { close = openNativeSession(); });
afterEach(() => close());

describe("a biochamber whose nutrients another machine of the build makes", () => {
    it.each([
        ["straight", [arm(2, machine(2), machine(1), "nutrients")], {}],
        ["through a buffer chest", [arm(2, machine(2), chest(3), "nutrients"), arm(6, chest(3), machine(1), "nutrients")],
            { chests: [{ id: 3, type: "buffer-chest", storage_size: 1, item_filter: itemRef("nutrients") }] }],
        ["over a belt", [arm(2, machine(2), belt(1), "nutrients"), arm(6, belt(1), machine(1), "nutrients")],
            { belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: itemRef("nutrients"), stack_size: 4 }, { ingredient: null, stack_size: 4 }] }] }],
    ])("gets a stable clock with the spoilage in the plan, where they come %s", (_way, inserters, more) => {
        const config = nutrients(inserters, more);
        // 0.23 nutrients a second at most, which 2.3 spoilage make: 2 hands of 16 in the 16 seconds of a window cycle leave room
        const { transfer_plan, window_cycle_ticks } = validateConfig(config);
        expect(window_cycle_ticks).toBe(960);
        expect(transfer_plan.entities.find(it => it.entity_id === "inserter:5")?.item_transfers).toMatchObject([{ numerator: 2, denominator: 1 }]);
        const stable = generateClockAlternatives(config, { logger: quiet }).alternatives.filter(it => it.verdict === "stable");
        expect(stable.map(it => it.assessment.items_per_second)).toContain(4);
    }, 60_000);

    it("plans a machine that burns what it puts onto the belt of the target as if its fuel came from elsewhere", () => {
        const loop = (fuel_from: object) => ConfigSchema.parse({ setpoint: { item: itemRef("nutrients"), items_per_second: 10, copies: 1 },
            machines: [{ ...maker(1, "nutrients-from-bioflux", "biochamber", 2, "nutrients"), productivity: 50 }],
            belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: itemRef("nutrients"), stack_size: 4 }, { ingredient: null, stack_size: 4 }] }],
            chests: [{ id: 1, type: "infinity-chest", item_filter: ["bioflux", "nutrients"].map(it => ({ item_name: itemRef(it), request_count: 200 })) }],
            inserters: [arm(1, chest(1), machine(1), "bioflux"), arm(2, machine(1), belt(1), "nutrients"), arm(3, fuel_from, machine(1), "nutrients")] });
        expect(validateConfig(loop(belt(1)))).toEqual(validateConfig(loop(chest(1))));
    });
});

it("refuses in Check, in words for the user, what the controls of the generation refuse", () => {
    // machine 2 fills a chest that needs nothing, so nothing asks for its spoilage
    const config = nutrients([arm(2, machine(2), chest(1), "nutrients"), arm(6, chest(1), machine(1), "nutrients")]);
    const error = errorOf(() => validateConfig(config));
    expect(error?.message).toBe("The plan has no enable windows for inserter 5. The clock generator cannot clock that yet.");
    expect((error?.cause as Error).message).toBe(errorOf(() => generateClockAlternatives(config, { logger: quiet }))?.message);
});

it.each([
    ["its fuel", maker(2, "iron-plate", "steel-furnace", 2, "jellynut-seed"), ["iron-ore"]],
    ["an ingredient", maker(2, "artificial-jellynut-soil", "assembling-machine-3", 1.25), ["landfill", "nutrients"]],
])("says why a machine never starts that waits for the by-product of a full machine as %s", (_as, second, ingredients) => {
    const config = jellyBuild(second, [arm(2, chest(1), machine(1), "nutrients"), arm(4, machine(1), machine(2), "jellynut-seed"), arm(5, chest(1), machine(2), ...ingredients), arm(6, machine(2), chest(2), second.recipe.name)],
        { setpoint: { item: second.recipe, items_per_second: 0.05, copies: 1 } });
    const says = "Machine 2 waits for jellynut seed, which machine 1 makes only as a by-product, and machine 1 is full of jelly before it makes enough. The clock generator cannot clock that yet.";
    expect(errorOf(() => validateConfig(config))?.message).toBe(says);
    expect(errorOf(() => generateClockAlternatives(config, { logger: quiet }))?.message).toBe(says);
}, 60_000);
