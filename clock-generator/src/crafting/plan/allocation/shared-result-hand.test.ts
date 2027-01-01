import { describe, expect, it } from "vitest";
import { infinityChest, inserter } from "../../../../tests/crafting/feasibility/feasibility-test-helpers";
import { FeasibilityError } from "../../../config";
import { laneCapacityIssues } from "../../../config/lane-capacity-validator";
import { ConfigSchema, type Config } from "../../../config/schema";
import { itemRef } from "../../../data/item-ref";
import { generateQuietClockAlternatives } from "../../alternatives/alternatives";
import { planClockAlternatives } from "../../alternatives/alternatives-plan";
import { generateClockForConfig } from "../../generate/generate-clock";
import { computeMachineTargetRates } from "../../generate/machine-target-rates";
import { assertBuildChecks } from "../unclocked-run-build";
import { validateConfig } from "../validate-config";
import { sharedHandRefusal } from "../../candidates/exhaust";
import { createEntityRegistryFromConfig } from "../../sequence/config-registry";
import { Entity } from "../../../entities";

/**
 * An inserter that takes several results of a machine out of where the machine places them, when the target is destroyed.
 * One that does not wait for a full hand is accepted. One that does is refused by rule S2 of the feasibility pass (a
 * FeasibilityError) or by another check before it; the plain Error of `assertSeparateResultHands` is left for callers
 * that plan without that pass.
 */
type Inserter = Config["inserters"][number];
type Machine = Config["machines"][number];

const logger = { log() { }, warn() { }, error() { }, debug() { } };
const CIRCUIT = "electronic-circuit";
const RESULTS = ["copper-cable", "iron-plate"];
const chest = (id: number) => ({ type: "chest", id }) as const;
const machine = (id: number) => ({ type: "machine", id }) as const;
const items = (names: readonly string[], quality = "normal") => names.map(name => itemRef(name, quality as "normal"));
const carries = (...names: string[]) => ({ filters: items(names) });
const recycler = (id: number, item: string, extra: Partial<Machine> = {}) => ({
    id, recipe: { name: `${item}-recycling`, quality: "normal" }, productivity: 0, crafting_speed: 0.5, prototype: "recycler", result_target: chest(14), ...extra,
});

interface Build { item?: string; setpoint?: object; machines?: object[]; placed_into?: object; chests?: object[]; inserters?: Inserter[]; shared?: Partial<Inserter> }

/** A recycler destroys circuits from chest 11 and places both results into chest 14, a car; inserter 7 takes both out */
function build({ item = CIRCUIT, setpoint, machines, placed_into, chests = [], inserters = [], shared }: Build = {}): Config {
    return ConfigSchema.parse({
        setpoint: { item: itemRef(item), items_per_second: 0.5, copies: 1, counts: "destroyed", ...setpoint },
        machines: machines ?? [recycler(1, item)],
        belts: [],
        chests: [infinityChest(11, [item]), { id: 14, type: "car", ...placed_into }, { ...infinityChest(15, []), remove_unfiltered_items: true }, ...chests],
        inserters: [inserter(2, chest(11), machine(1)), ...inserters, inserter(7, chest(14), chest(15), { ...carries(...RESULTS), ...shared })],
    });
}

const BULK = { prototype: "bulk-inserter" } as const;
const second = inserter(3, chest(11), machine(2), carries(CIRCUIT));

/** The lamp recycler places its circuits into the circuit recycler, whose own results are two of the lamp's */
const intoMachine = (shared: Partial<Inserter>) => build({
    item: "small-lamp",
    machines: [recycler(1, "small-lamp", { result_target: machine(2) }), recycler(2, CIRCUIT, { result_target: undefined })],
    inserters: RESULTS.map((name, index) => inserter(4 + index, machine(1), chest(15), carries(name))),
    shared: { source: machine(2), ...shared },
});
/** Bioflux spoils */
const spoiling = (shared: Partial<Inserter>) => build({
    item: "capture-robot-rocket",
    inserters: ["flying-robot-frame", "processing-unit"].map((name, index) => inserter(4 + index, chest(14), chest(15), carries(name))),
    shared: { ...carries("bioflux", "steel-plate"), ...shared },
});
/** Inserter 2 brings normal circuits, which a machine that destroys uncommon ones does not use */
const withoutNormalCircuits = (config: Config): Config => ({ ...config, inserters: config.inserters.filter(it => it.id !== 2) });
const uncommon = (shared: Partial<Inserter>) => withoutNormalCircuits(build({
    setpoint: { item: itemRef(CIRCUIT, "uncommon") },
    machines: [recycler(1, CIRCUIT, { recipe: { name: `${CIRCUIT}-recycling`, quality: "uncommon" } })],
    chests: [{ id: 12, type: "infinity-chest", item_filter: [{ item_name: itemRef(CIRCUIT, "uncommon"), request_count: 100 }] }],
    inserters: [inserter(3, chest(12), machine(1))],
    shared: { filters: items(RESULTS, "uncommon"), ...shared },
}));
const intoInfinityChest = (shared: Partial<Inserter>) => build({ placed_into: { type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }, shared });
const intoBufferChest = (shared: Partial<Inserter>) => build({
    placed_into: { type: "buffer-chest", storage_size: 10, item_filter: itemRef("iron-plate") },
    inserters: [inserter(3, machine(1), chest(15), carries("copper-cable"))], shared,
});

/** Chest 11 as a buffer chest: an infinity chest brings the circuits from outside also where the build puts some back */
const fromBufferChest = (config: Config): Config => ({ ...config, chests: config.chests!.map(it => it.id === 11 ? { id: 11, type: "buffer-chest", storage_size: 10, item_filter: itemRef(CIRCUIT) } : it) });

const withAssembler = (shared: Partial<Inserter>) => build({
    machines: [recycler(1, CIRCUIT), { id: 2, recipe: { name: "display-panel", quality: "normal" }, productivity: 0, crafting_speed: 1.25 }],
    chests: [infinityChest(12, ["iron-plate"])],
    inserters: [second, inserter(4, chest(12), machine(2)), inserter(5, machine(2), chest(15))],
    shared,
});
const withUnlikeRecyclers = (shared: Partial<Inserter>) => build({
    setpoint: { items_per_second: 4 }, machines: [recycler(1, CIRCUIT), recycler(2, CIRCUIT, { productivity: 50 })], inserters: [second], shared,
});

const refusal = (taken: string, where: string) => `Inserter 7 takes ${taken} out of ${where}. An inserter that holds part of a hand of one of them takes only `
    + `more of that one, so the others pile up in ${where}, and once it is full the one it waits for cannot come in: the build stops for good. Give each result `
    + "an inserter of its own. An inserter whose filters the clock sets by signal would not wait; such a clock is not planned yet.";
const BOTH = "copper cable and iron plate";

const ways_in: [string, (config: Config) => unknown][] = [
    ["the check of the page", validateConfig],
    ["the generation of the page", config => planClockAlternatives(config, { logger })],
    ["the generation of the command line", generateQuietClockAlternatives],
    ["the generation of one clock", config => generateClockForConfig(config, { logger })],
    ["the rates of the machines", computeMachineTargetRates],
];

function refusedBy(call: () => unknown): Error {
    try {
        call();
    } catch (error) {
        return error as Error;
    }
    throw new Error("Nothing refused the build");
}

function expectPlainError(error: Error, text: string) {
    expect(error.message).toBe(text);
    expect(error.constructor).toBe(Error);
}

const accepted: [string, () => Config][] = [
    ["a bulk inserter at a car", () => build({ shared: BULK })],
    ["a fast inserter at a car", () => build({ shared: { prototype: "fast-inserter" } })],
    ["a long-handed inserter at a car", () => build({ shared: { prototype: "long-handed-inserter" } })],
    ["a basic inserter at a car", () => build({ shared: { prototype: "inserter" } })],
    ["a bulk inserter for uncommon results", () => uncommon(BULK)],
    ["a bulk inserter, with two recyclers of unlike productivity", () => withUnlikeRecyclers(BULK)],
];

describe("a shared result hand of an inserter that does not wait for a full hand", () => {
    it.each(accepted)("%s: no check refuses it for sharing", (_, configOf) => {
        const config = configOf();
        expect(() => assertBuildChecks(config)).not.toThrow();
        const registry = createEntityRegistryFromConfig(config);
        for (const it of registry.getAll().filter(Entity.isMachine)) expect(sharedHandRefusal(it, registry)).toBeNull();
        expect(laneCapacityIssues(config)).toEqual([]);
        expect(() => validateConfig(config)).not.toThrow();
        expect(() => computeMachineTargetRates(config)).not.toThrow();
    });

    it.each([
        ["a bulk inserter for a result that spoils: refused only since the results come too slowly", () => spoiling(BULK),
            "Machine 1 makes some of its results too slowly to fill an inserter's hand in each part of the period. The clock generator cannot clock that yet."],
        ["a bulk inserter at an infinity chest: refused only for the chest", () => intoInfinityChest(BULK),
            "Machine 1 places its results into infinity chest 14. The clock generator cannot clock that yet."],
        ["a bulk inserter at a buffer chest: refused only for the chest", () => intoBufferChest(BULK),
            "Machine 1 places its results into buffer chest 14. The clock generator cannot clock that yet."],
    ])("%s", (_, configOf, text) => {
        const config = configOf();
        expect(() => assertBuildChecks(config)).not.toThrow();
        expect(laneCapacityIssues(config)).toEqual([]);
        for (const enter of [validateConfig, (it: Config) => generateClockForConfig(it, { logger })]) {
            expectPlainError(refusedBy(() => enter(config)), text);
        }
        expect(() => computeMachineTargetRates(config)).not.toThrow();
    });
});

describe("the plain error of a shared result hand, for callers that plan without the feasibility pass", () => {
    it("is refused with the plain error by the lane check on its own, which does not run the feasibility pass", () => {
        expectPlainError(refusedBy(() => laneCapacityIssues(build())), refusal(BOTH, "the car"));
    });

    it("is refused with the plain error where the caller changes a config in place after its check", () => {
        const config = build({ inserters: [inserter(6, chest(14), chest(15), carries("copper-cable"))], shared: carries("iron-plate") });
        expect(() => validateConfig(config)).not.toThrow();
        config.inserters.find(it => it.id === 7)!.filters = items(RESULTS);
        expectPlainError(refusedBy(() => generateClockForConfig(config, { logger })), refusal(BOTH, "the car"));
        expect(refusedBy(() => generateClockForConfig(structuredClone(config), { logger }))).toBeInstanceOf(FeasibilityError);
    });
});

describe("a shared result hand that a check of the build refuses", () => {
    const by_rule: [string, FeasibilityError["issues"][number]["rule"], () => Config][] = [
        ["a stack inserter at a car", "S2", () => build()],
        ["a stack inserter without filters", "S2", () => build({ shared: { filters: undefined } })],
        ["a stack inserter at an infinity chest", "S2", () => intoInfinityChest({})],
        ["a stack inserter at a buffer chest", "S2", () => intoBufferChest({})],
        ["a stack inserter at another machine", "S2", () => intoMachine({})],
        ["a stack inserter for uncommon results", "S2", () => uncommon({})],
        ["a stack inserter for a result that spoils", "S2", () => spoiling({})],
        ["a stack inserter, with two recyclers of unlike speed", "S2",
            () => build({ machines: [recycler(1, CIRCUIT), recycler(2, CIRCUIT, { crafting_speed: 1 })], inserters: [second] })],
        ["a stack inserter, with an assembling machine that uses the target too", "S2", () => withAssembler({})],
        ["a stack inserter, with two recyclers of unlike productivity", "S2", () => withUnlikeRecyclers({})],
        ["a filter that names a result at another quality", "S1",
            () => build({ shared: { ...BULK, filters: [itemRef("copper-cable"), itemRef("iron-plate", "uncommon")] } })],
        ["a target above what the recycler destroys", "C7", () => build({ setpoint: { items_per_second: 500 }, shared: BULK })],
    ];
    it.each(by_rule)("%s: rule %s", (_, rule, configOf) => {
        for (const [, enter] of ways_in) {
            const error = refusedBy(() => enter(configOf()));
            expect(error).toBeInstanceOf(FeasibilityError);
            expect((error as FeasibilityError).issues[0].rule).toBe(rule);
        }
    });

    it.each([["an assembling machine", withAssembler], ["a recycler of unlike productivity", withUnlikeRecyclers]] as const)(
        "the refusal beside %s has the words of any other shared hand", (_, configOf) => {
            expect(refusedBy(() => validateConfig(configOf({}))).message).toContain(refusal(BOTH, "the car"));
        });

    it.each([
        ["a rocket silo as the result target", () => build({ placed_into: { type: "rocket-silo" }, shared: BULK }),
            "Machine 1 drops straight into rocket silo 14. The clock generator cannot clock that yet."],
        ["another machine as the result target, whose results are not planned for a destroyed target", () => intoMachine(BULK), "no inserter takes it out: it fills up"],
        ["a blacklist", () => build({ shared: { ...BULK, filters: [itemRef("coal")], filter_mode: "blacklist" } }), "Inserter 7: `filter_mode` \"blacklist\" is refused"],
        ["a chest that is not in the build, which leaves the feasibility pass without a graph",
            () => build({ inserters: [inserter(8, chest(99), chest(15), carries("coal"))] }), "99 does not exist"],
        ["a target that the build also puts into its supply, which leaves no machine to destroy it",
            () => fromBufferChest(build({
                machines: [recycler(1, CIRCUIT), { id: 2, recipe: itemRef(CIRCUIT), productivity: 0, crafting_speed: 1.25 }],
                chests: [infinityChest(12, RESULTS)],
                inserters: [inserter(9, chest(12), machine(2)), inserter(8, machine(2), chest(11), carries(CIRCUIT))],
                shared: BULK,
            })), "No machine takes electronic-circuit in from outside the build"],
    ])("%s", (_, configOf, text) => {
        for (const [, enter] of ways_in) expect(refusedBy(() => enter(configOf())).message).toContain(text);
    });
});
