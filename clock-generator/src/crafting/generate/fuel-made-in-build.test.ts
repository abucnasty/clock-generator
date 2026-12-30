import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigSchema, type Config } from "../../config/schema";
import { itemRef } from "../../data/item-ref";
import { openNativeSession } from "../../node";
import { fluidRateHandConfig } from "../../test-data/fluid-rate-hand-config";
import { quiet } from "../generate-blueprint-test-helpers";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { withEntityNames } from "../names/entity-keys-in-text";
import { validateConfig } from "../plan/validate-config";
import { leaveOutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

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

leaveOutBackwardScheduling();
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
        // 64 jelly keep the biochamber busy for 8 of the 16 seconds of a window cycle. At 500 kW it burns 4 MJ in them: 2 nutrients,
        // which 20 spoilage make. One hand of 16 is too few, and 2 hands bring 32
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

describe("a recycler that destroys electronic circuits", () => {
    const stock = (id: number, items: string[], removes = false) =>
        ({ id, type: "infinity-chest", item_filter: items.map(it => ({ item_name: itemRef(it), request_count: 100 })), remove_unfiltered_items: removes });
    /** Machine 1 recycles 1 circuit a second from chest 1, or from `circuits`, into car 14, whose plates and cables go into the chest `results`, or the plates to `plates` */
    const recycling = (results: number, chests: object[], more: { circuits?: object; plates?: object; machines?: object[]; belts?: object[]; inserters?: object[] } = {}): Config => ConfigSchema.parse({
        setpoint: { item: itemRef("electronic-circuit"), items_per_second: 1, copies: 1, counts: "destroyed" }, belts: more.belts ?? [],
        machines: [{ ...maker(1, "electronic-circuit-recycling", "recycler", 1), result_target: chest(14) }, ...(more.machines ?? [])],
        chests: [...chests, { id: 14, type: "car" }],
        inserters: [arm(1, more.circuits ?? chest(1), machine(1), "electronic-circuit"), arm(2, chest(14), more.plates ?? chest(results), "iron-plate"), arm(3, chest(14), chest(results), "copper-cable"), ...(more.inserters ?? [])],
    });
    const stableRates = (config: Config) => generateClockAlternatives(config, { logger: quiet }).alternatives
        .filter(it => it.verdict === "stable").map(it => it.assessment.items_per_second);

    it("is planned the same where the chest that supplies the circuits also removes the results", () => {
        const shared = recycling(1, [stock(1, ["electronic-circuit"], true)]);
        expect(validateConfig(shared)).toEqual(validateConfig(recycling(2, [stock(1, ["electronic-circuit"]), stock(2, [], true)])));
        expect(stableRates(shared)).toContain(1);
    }, 60_000);

    it("is planned beside a furnace that burns coal, which brings what the recycler's plates leave of an export lane's rate", () => {
        const config = recycling(2, [stock(1, ["electronic-circuit", "iron-ore", "coal"]), stock(2, [], true)], {
            plates: belt(2), machines: [maker(2, "iron-plate", "stone-furnace", 1, "coal")],
            belts: [{ id: 2, type: "turbo-transport-belt", strategy: "export", lanes: [{ ingredient: itemRef("iron-plate"), stack_size: 4, consumption_per_second: 0.375 }, { ingredient: null, stack_size: 4 }] }],
            inserters: [arm(4, chest(1), machine(2), "iron-ore"), arm(5, machine(2), belt(2), "iron-plate"), arm(6, chest(1), machine(2), "coal")],
        });
        const { transfer_plan, cycle_ticks } = validateConfig(config);
        const platesPerSecond = (id: number) => transfer_plan.entities.filter(it => it.entity_id === `inserter:${id}`).flatMap(it => it.item_transfers)
            .reduce((sum, it) => sum + it.numerator / it.denominator, 0) * 16 / (cycle_ticks / 60);
        expect([platesPerSecond(2), platesPerSecond(5)]).toEqual([0.25, 0.125]);
        expect(stableRates(config)).toContain(1);
    }, 60_000);

    /** Machine 2 makes plates beside the recycler, and inserter 5 brings them to where inserter 2 brings the recycler's */
    const besideFurnace = (plates: object, items_per_second: number, inserters: object[] = []) => recycling(2, [stock(1, ["electronic-circuit", "iron-ore"]), stock(2, [], true), { id: 3, type: "car" }], {
        plates, machines: [maker(2, "iron-plate", "electric-furnace", 4)],
        belts: [{ id: 2, type: "turbo-transport-belt", strategy: "export", lanes: [{ ingredient: itemRef("iron-plate"), stack_size: 4, consumption_per_second: items_per_second }, { ingredient: null, stack_size: 4 }] }],
        inserters: [arm(4, chest(1), machine(2), "iron-ore"), arm(5, machine(2), plates, "iron-plate"), ...inserters],
    });
    const car_to_belt = arm(7, chest(3), belt(2), "iron-plate");

    it("leaves a furnace that fills the same car what the recycler's plates do not cover", () => {
        const config = besideFurnace(chest(3), 1, [car_to_belt]);
        const { transfer_plan, cycle_ticks } = validateConfig(config);
        expect(cycle_ticks).toBe(960);
        expect(transfer_plan.entities.find(it => it.entity_id === "inserter:5")?.item_transfers).toMatchObject([{ numerator: 3, denominator: 4 }]);
        expect(stableRates(config)).toContain(1);
    }, 60_000);

    it("leaves a furnace nothing to bring where the recycler's plates cover all that is taken", () => {
        const refusals = (config: Config) => [() => validateConfig(config), () => generateClockAlternatives(config, { logger: quiet })].map(it => errorOf(it)?.message);
        const onto_belt = "Inserter 5 has nothing to bring onto belt 2: the results that other inserters put there already meet the consumption rate of iron-plate. "
            + "Raise the consumption rate (items/s) on that lane or remove inserter 5.";
        const into_car = "Inserter 5 has nothing to bring into car 3: the results that other inserters put there already cover all the iron-plate that is taken out. "
            + "Take more iron-plate out or remove inserter 5.";
        expect(refusals(besideFurnace(belt(2), 0.25))).toEqual([onto_belt, onto_belt]);
        expect(refusals(besideFurnace(chest(3), 0.25, [car_to_belt]))).toEqual([into_car, into_car]);
    }, 60_000);

    it("gets a stable clock where a belt supplies the circuits", () => {
        const config = recycling(2, [stock(2, [], true)], { circuits: belt(1),
            belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: itemRef("electronic-circuit"), stack_size: 4, lane_end: { kind: "infinite" } }, { ingredient: null, stack_size: 4 }] }] });
        expect(stableRates(config)).toContain(1);
    }, 60_000);
});

describe("what the controls of a generation refuse", () => {
    // machine 2 fills a chest that needs nothing, so nothing asks for its spoilage
    const unasked = [arm(2, machine(2), chest(1), "nutrients"), arm(6, chest(1), machine(1), "nutrients")];
    /** A build of its own with that machine 2 next to it */
    const beside = (setpoint: object, machines: object[], inserters: object[], supply: string, more: object[] = []) => ConfigSchema.parse({ setpoint: { copies: 1, ...setpoint }, belts: [],
        machines: [...machines, maker(2, "nutrients-from-spoilage", "assembling-machine-3", 1)],
        chests: [{ id: 1, type: "infinity-chest", item_filter: ["spoilage", "nutrients"].map(it => ({ item_name: itemRef(it), request_count: 200 })) },
            { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }, { id: 3, type: "infinity-chest", item_filter: [{ item_name: itemRef(supply), request_count: 200 }] }, ...more],
        inserters: [...inserters, arm(5, chest(1), machine(2), "spoilage"), unasked[0]] });
    const gears = (items_per_second: number | object, ...speeds: [number, number][]) => beside({ item: itemRef("iron-gear-wheel"), items_per_second },
        speeds.map(([id, speed]) => maker(id, "iron-gear-wheel", "assembling-machine-3", speed)),
        speeds.flatMap(([id]) => [arm(id * 10, chest(3), machine(id), "iron-plate"), arm(id * 10 + 1, machine(id), chest(2), "iron-gear-wheel")].map(it => ({ ...it, prototype: "bulk-inserter", stack_size: 2 }))), "iron-plate");

    it.each<[string, () => Config]>([
        ["a build that is clocked whole", () => nutrients(unasked)],
        ["one with outside supply, which is clocked without it", () => {
            const config = nutrients([...unasked, arm(7, chest(3), belt(1), "jellynut")], {
                chests: [{ id: 3, type: "infinity-chest", item_filter: [{ item_name: itemRef("jellynut"), request_count: 200 }] }],
                belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: itemRef("jellynut"), stack_size: 4 }, { ingredient: null, stack_size: 4 }] }] });
            return { ...config, inserters: config.inserters.map(it => it.id === 1 ? { ...it, source: { type: "belt", id: 1 }, prototype: "bulk-inserter", stack_size: 4 } : it) } as Config;
        }],
        ["one that is planned with fewer output swings", () => gears(997 / 601, [1, 1], [3, 3])],
        ["one whose window cycle is over the limit", () => gears(0.0008, [1, 1.25])],
        ["one whose target counts an item destroyed", () => beside({ item: itemRef("electronic-circuit"), items_per_second: 1, counts: "destroyed" },
            [{ ...maker(1, "electronic-circuit-recycling", "recycler", 1), result_target: chest(14) }],
            [arm(1, chest(3), machine(1), "electronic-circuit"), arm(3, chest(14), chest(2), "iron-plate"), arm(4, chest(14), chest(2), "copper-cable")],
            "electronic-circuit", [{ id: 14, type: "car" }])],
        ["one whose target is a fluid", () => beside({ item: itemRef("water"), items_per_second: 10 }, [maker(1, "ice-melting", "chemical-plant", 1)], [arm(1, chest(3), machine(1), "ice")], "ice")],
        ["one with a pipe layout", () => {
            const piped = fluidRateHandConfig("iron");
            return ConfigSchema.parse({ ...piped, chests: [...(piped.chests ?? []), { id: 4, type: "infinity-chest", item_filter: [{ item_name: itemRef("iron-ore", "uncommon"), request_count: 200 }] }],
                inserters: [...piped.inserters, { ...arm(5, chest(4), machine(1)), filters: undefined }] });
        }],
    ])("Check refuses in words for the user: %s", (_which, made) => {
        const config = made(), error = errorOf(() => validateConfig(config));
        expect(error?.message).toBe("The plan has no enable windows for inserter 5. The clock generator cannot clock that yet.");
        expect(errorOf(() => generateClockAlternatives(config, { logger: quiet }))?.message).toBe(withEntityNames((error?.cause as Error).message, config.chests));
    }, 60_000);

    const alone = (setpoint: object, first: object, inserters: object[], supply: string, chests: object[] = []) => ConfigSchema.parse({ setpoint: { copies: 1, ...setpoint }, belts: [], machines: [first],
        chests: [{ id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }, { id: 3, type: "infinity-chest", item_filter: [{ item_name: itemRef(supply), request_count: 200 }] }, ...chests],
        inserters: [arm(1, chest(3), machine(1), supply), ...inserters] });
    const sixTakers = (rate: number) => alone({ item: itemRef("iron-gear-wheel"), items_per_second: rate }, maker(1, "iron-gear-wheel", "assembling-machine-3", 1), [2, 3, 4, 5, 6, 7].map(id => arm(id, machine(1), chest(2), "iron-gear-wheel")), "iron-plate");
    it("Check accepts a window cycle over the limit that fewer output swings shorten, where six inserters share the output", () => {
        // 4 swings are planned, and the six shares add up to a little less
        const config = sixTakers(0.002);
        for (const it of config.inserters) Object.assign(it, { prototype: "bulk-inserter", stack_size: 2 });
        expect(validateConfig(config).window_cycle_ticks).toBe(720_000);
        expect(generateClockAlternatives(config, { logger: quiet }).alternatives.map(it => it.verdict)).toContain("stable");
    }, 60_000);

    const recycled = (recipe: string, brought: string, takers: object[], machines: object[] = []) => ConfigSchema.parse({ ...alone({ item: itemRef(brought), items_per_second: 1, counts: "destroyed" },
        { ...maker(1, recipe, "recycler", 1), result_target: chest(14) }, takers, brought, [{ id: 14, type: "car" }]), machines: [{ ...maker(1, recipe, "recycler", 1), result_target: chest(14) }, ...machines] });
    const hands = (it: object, stack_size: number) => ({ ...it, prototype: "bulk-inserter", stack_size });
    it.each<[string, () => Config, string]>([
        ["the machine whose takers have two hands", () => alone({ item: itemRef("iron-gear-wheel"), items_per_second: 1 }, maker(1, "iron-gear-wheel", "assembling-machine-3", 1),
            [arm(2, machine(1), chest(2), "iron-gear-wheel"), hands(arm(3, machine(1), chest(2), "iron-gear-wheel"), 2)], "iron-plate"), "from machine 1 must"],
        ["the machine of a taker with another hand", () => { const build = alone({ item: itemRef("iron-gear-wheel"), items_per_second: 1 }, maker(1, "iron-gear-wheel", "assembling-machine-3", 1), [arm(2, machine(1), chest(2), "iron-gear-wheel"),
            arm(4, chest(3), machine(2), "iron-plate"), hands(arm(3, machine(2), chest(2), "iron-gear-wheel"), 2)], "iron-plate");
            return ConfigSchema.parse({ ...build, machines: [...build.machines, maker(2, "iron-gear-wheel", "assembling-machine-3", 1)] }); }, "for machine 2"],
        ["the machines that cannot share the output", () => { const build = gears(997 / 601, [1, 1], [3, 3]);
            return ConfigSchema.parse({ ...build, overrides: { terminal_swing_count: 4 }, machines: build.machines.filter(it => it.id !== 2), inserters: build.inserters.filter(it => it.id !== 2 && it.id !== 5) }); }, "ticks. Machine 1: "],
        ["the car whose takers have two hands", () => recycled("electronic-circuit-recycling", "electronic-circuit", [arm(3, chest(14), chest(2), "iron-plate"), hands(arm(5, chest(14), chest(2), "iron-plate"), 2), arm(4, chest(14), chest(2), "copper-cable")]), "car 14"],
        ["the car that feeds another machine", () => recycled("electronic-circuit-recycling", "electronic-circuit", [arm(3, chest(14), machine(5), "iron-plate"), arm(4, chest(14), chest(2), "copper-cable"), arm(6, machine(5), chest(2), "iron-gear-wheel")],
            [maker(5, "iron-gear-wheel", "assembling-machine-3", 1)]), "car 14"],
        ["the car whose takers bring some back", () => recycled("iron-ore-recycling", "iron-ore", [arm(3, chest(14), machine(1), "iron-ore"), arm(4, chest(14), chest(2), "iron-ore")]), "car 14"],
    ])("Check names %s as the page does", (_which, made, says) => {
        const { message } = errorOf(() => validateConfig(made()))!;
        expect(message).toContain(says);
        expect(message).not.toMatch(/\b[a-z]+:\d/);
    });

    it.each<[string, () => Config, string]>([
        ["at its plan: a destroyed target at a rate that is a fraction", () => alone({ item: itemRef("electronic-circuit"), items_per_second: { numerator: 1, denominator: 2 }, counts: "destroyed" },
            { ...maker(1, "electronic-circuit-recycling", "recycler", 1), result_target: chest(14) }, [arm(3, chest(14), chest(2), "iron-plate"), arm(4, chest(14), chest(2), "copper-cable")], "electronic-circuit", [{ id: 14, type: "car" }]),
            "A target that counts an item destroyed needs a decimal number as its rate, such as 0.5, not a fraction. The clock generator cannot clock that yet."],
        ["for a window cycle over the limit, where no shorter one is planned", () => alone({ item: itemRef("water"), items_per_second: 1 / 30 }, maker(1, "ice-melting", "chemical-plant", 1), [], "ice"),
            "Period of 576000 ticks exceeds maximum allowed 500000 ticks"],
        ["for a window cycle over the limit at one output swing", () => alone({ item: itemRef("iron-gear-wheel"), items_per_second: 0.001 }, maker(1, "iron-gear-wheel", "assembling-machine-3", 1), [arm(2, machine(1), chest(2), "iron-gear-wheel")], "iron-plate"),
            "Period of 960000 ticks exceeds maximum allowed 500000 ticks"],
        ["for a window cycle over the limit where six inserters share the output", () => sixTakers(0.001), "Period of 5760000 ticks exceeds maximum allowed 500000 ticks"],
        ["for a window cycle over the limit in a build with a pipe layout", () => { const piped = fluidRateHandConfig("iron"); return { ...piped, setpoint: { ...piped.setpoint, items_per_second: 0.01 } } as Config; },
            "Period of 18000000 ticks exceeds maximum allowed 500000 ticks"],
    ])("Check refuses %s", (_which, made, says) => {
        expect(errorOf(() => validateConfig(made()))?.message).toBe(says);
        expect(errorOf(() => generateClockAlternatives(made(), { logger: quiet }))?.message).toBe(says);
    });
});

describe("a machine that waits for the by-product of a machine that is full of its main product", () => {
    const furnace = maker(2, "iron-plate", "steel-furnace", 2, "jellynut-seed"), soil = maker(2, "artificial-jellynut-soil", "assembling-machine-3", 1.25);
    const [ore, ground] = [["iron-ore"], ["landfill", "nutrients"]];
    /** Machine 2 makes 0.05 a second with seeds of machine 1, whose jelly chest 2 removes */
    const seedBuild = (second: typeof furnace, ingredients: string[], hand: number) => {
        const config = jellyBuild(second, [arm(2, chest(1), machine(1), "nutrients"), arm(4, machine(1), machine(2), "jellynut-seed"), arm(5, chest(1), machine(2), ...ingredients), arm(6, machine(2), chest(2), second.recipe.name)],
            { setpoint: { item: second.recipe, items_per_second: 0.05, copies: 1 } });
        return { ...config, inserters: config.inserters.map(it => ({ ...it, stack_size: hand })) } as Config;
    };
    /** The seeds come from an infinity chest, and machine 1, which nothing asks for anything then, is not there */
    const control = (config: Config) => ConfigSchema.parse({ ...config, machines: config.machines.slice(1),
        chests: [...config.chests!, { id: 9, type: "infinity-chest", item_filter: [{ item_name: itemRef("jellynut-seed"), request_count: 200 }] }],
        inserters: config.inserters.filter(it => it.id! > 3).map(it => it.id === 4 ? { ...it, source: chest(9) } : it) });
    const stableRates = (config: Config) => generateClockAlternatives(config, { logger: quiet }).alternatives
        .filter(it => it.verdict === "stable").map(it => it.assessment.items_per_second);

    it.each([
        // 6 hands of 16 plates, each 1.6 seconds at 90 kW: 144 kJ of a seed's 4 MJ. That is 3.456 seeds, which 172.8 crafts make, with
        // a jellynut each: 10.8 hands of 16
        ["its fuel", furnace, ore, 16, 11],
        // 4 hands of 10 soil, a craft each: 8 seeds, which 400 crafts make, with a jellynut each: 40 hands of 10
        ["an ingredient", soil, ground, 10, 40],
    ])("gets a stable clock as its control does, where the by-product is %s", (_as, second, ingredients, hand, jellynut_hands) => {
        const config = seedBuild(second, ingredients, hand);
        expect(validateConfig(config).transfer_plan.entities.find(it => it.entity_id === "inserter:1")?.item_transfers).toMatchObject([{ numerator: jellynut_hands, denominator: 1 }]);
        expect(stableRates(config)).toContain(0.05);
        expect(stableRates(control(config))).toContain(0.05);
    }, 60_000);

    it("asks for no crafts of its own for a by-product that also comes from outside", () => {
        const config = seedBuild(soil, ground, 10);
        const { transfer_plan } = validateConfig(ConfigSchema.parse({ ...config, chests: [...config.chests!, { id: 9, type: "infinity-chest", item_filter: [{ item_name: itemRef("jellynut-seed"), request_count: 200 }] }],
            inserters: [...config.inserters, { ...arm(7, chest(9), machine(2), "jellynut-seed"), stack_size: 10 }] }));
        // machine 1 brings 4 of the 8 seeds, asked of it as 4 jelly: one craft, which takes one jellynut
        expect(transfer_plan.entities.find(it => it.entity_id === "inserter:1")?.item_transfers).toMatchObject([{ numerator: 1, denominator: 10 }]);
    });

    /** Machine 1 makes 4 jelly a second, so 0.02 seeds, and machine 2 half a plate, which burns 0.018 */
    const jellyTarget = (config: Config) => ConfigSchema.parse({ ...config, setpoint: { item: itemRef("jelly"), items_per_second: 4, copies: 1 },
        belts: [{ id: 2, type: "turbo-transport-belt", strategy: "export", lanes: [{ ingredient: furnace.recipe, stack_size: 4, consumption_per_second: 0.5 }, { ingredient: null, stack_size: 4 }] }],
        inserters: config.inserters.map(it => it.id === 6 ? { ...it, sink: belt(2) } : it) });
    it("is planned where the main product is the target and the by-product is the fuel of another machine", () => {
        const { transfer_plan } = validateConfig(jellyTarget(seedBuild(furnace, ore, 16)));
        expect(transfer_plan.entities.map(it => it.entity_id)).not.toContain("inserter:4");
    });

    it("clears away a by-product that another machine burns, but gets from elsewhere", () => {
        const config = seedBuild(furnace, ore, 16);
        const { alternatives } = generateClockAlternatives(jellyTarget({ ...config, chests: [...config.chests!, { id: 9, type: "infinity-chest", item_filter: [{ item_name: itemRef("jellynut-seed"), request_count: 200 }] }],
            inserters: [...config.inserters.map(it => it.id === 4 ? { ...it, sink: chest(2) } : it), arm(7, chest(9), machine(2), "jellynut-seed")] } as Config), { logger: quiet });
        expect(alternatives.map(it => [it.verdict, it.assessment.items_per_second])).toContainEqual(["stable", 4]);
        expect(alternatives[0].result.unplanned_inserter_clocks!["inserter:4"].kind).toBe("by-product");
    }, 60_000);

    it("gives a by-product that goes over a belt to a burner its short windows where the main product is the target", () => {
        const config = seedBuild(furnace, ore, 16), target = jellyTarget(config);
        const { alternatives, selected_index } = generateClockAlternatives(ConfigSchema.parse({ ...target,
            belts: [...target.belts, { id: 5, type: "turbo-transport-belt", lanes: [{ ingredient: itemRef("jellynut-seed"), stack_size: 4 }, { ingredient: null, stack_size: 4 }] }],
            inserters: [...target.inserters.map(it => it.id === 4 ? { ...it, sink: belt(5) } : it), arm(7, belt(5), machine(2), "jellynut-seed")] }), { logger: quiet });
        const { verdict, assessment, ranking, result } = alternatives[selected_index];
        expect([verdict, assessment.items_per_second, result.unplanned_inserter_clocks!["inserter:4"]?.kind]).toEqual(["stable", 4, "by-product"]);
        // it woke 60 times a minute more with the window of a planned inserter
        expect(ranking.wake_ups_per_minute).toBeLessThan(10);
    }, 60_000);

    const refuses = (config: Config, says: string) => {
        expect(errorOf(() => validateConfig(config))?.message).toBe(says);
        expect(errorOf(() => generateClockAlternatives(config, { logger: quiet }))?.message).toBe(says);
    };
    it("is refused with the numbers where too little of the main product is taken away", () => {
        // 1 jelly a second is 0.25 crafts, which make 0.005 seeds. 0.05 soil is 0.005 crafts, which take 0.01
        const config = seedBuild(soil, ground, 10);
        refuses(ConfigSchema.parse({ ...config, setpoint: { item: itemRef("jelly"), items_per_second: 1, copies: 1 },
            belts: [{ id: 2, type: "turbo-transport-belt", strategy: "export", lanes: [{ ingredient: soil.recipe, stack_size: 4, consumption_per_second: 0.05 }, { ingredient: null, stack_size: 4 }] }],
            inserters: config.inserters.map(it => it.id === 6 ? { ...it, sink: belt(2) } : it) }),
        "Machine 2 needs 0.01 jellynut seed a second, but machine 1 makes only 0.005: it stops when it is full of jelly, and only 1 jelly a second are taken away. Take more jelly away from machine 1.");
    });

    const cannot_clock = "Machine 2 waits for jellynut seed, which machine 1 makes only as a by-product, and machine 1 is full of jelly before it makes enough. The clock generator cannot clock that yet.";
    it("is refused where the by-product goes through a car that the main product fills", () => {
        const config = seedBuild(furnace, ore, 16);
        refuses(ConfigSchema.parse({ ...config, chests: [...config.chests!, { id: 14, type: "car" }],
            inserters: [...config.inserters.filter(it => it.id !== 4), arm(4, machine(1), chest(14), "jellynut-seed", "jelly"), arm(7, chest(14), machine(2), "jellynut-seed")] }), cannot_clock);
    });

    it.each([["its fuel", furnace, ore, 16], ["an ingredient", soil, ground, 10]])(
        "is refused where the inserter that removes the main product removes the by-product too, which is %s", (_as, second, ingredients, hand) => {
            const config = seedBuild(second, ingredients, hand);
            refuses(ConfigSchema.parse({ ...config, inserters: config.inserters.map(it => it.id === 3 ? { ...it, filters: [itemRef("jelly"), itemRef("jellynut-seed")] } : it) }), cannot_clock);
        });
});
