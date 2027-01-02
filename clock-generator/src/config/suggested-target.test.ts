import { itemRef as fixtureItem, recipeRef } from "../data/item-ref";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as O from "fp-ts/Option";
import { computeMachineFacts } from "../entities/traits/machine-facts-of";
import { targetRateMaxOf } from "../crafting/plan/max-rate";
import { BeltConfig, Config, ConfigSchema } from "./schema";
import { InserterConfig, MachineConfiguration } from "./schema-entities";
import { inferSuggestedTarget, parseSuggestedTarget, suggestedSetpointsOf, suggestedTargetOf } from "./suggested-target";
import { config_paths } from "./config-paths";
import { twoProductBuild } from "../../tests/configs/gears-and-sticks";
import { FactorioDataService } from "../data/factorio-data-service";
import type { FactorioData } from "../data/factorio-data-types";

type MachineInput = Omit<MachineConfiguration, "id"> & { id?: number };

function machines(...inputs: MachineInput[]): MachineConfiguration[] {
    return inputs.map((input, index) => ({ ...input, id: input.id ?? index + 1 }));
}

/** An assembling machine 2 with no modules */
function assembler(recipe: string, crafting_speed = 0.75, productivity = 0): MachineInput {
    return { recipe: { name: recipe, quality: 'normal' as const }, crafting_speed, productivity };
}

/** What the site's machine facts show as the output rate of this machine */
function factsRate(machine: MachineInput): number {
    return computeMachineFacts({
        recipe: machine.recipe,
        productivity: machine.productivity,
        crafting_speed: machine.crafting_speed,
        prototype: machine.prototype,
        energy_consumption_bonus: machine.energy_consumption_bonus,
        fuel: machine.fuel,
    }).output_rate_per_second;
}

describe("parseSuggestedTarget", () => {
    const valid = { item: { name: "transport-belt", quality: "normal" }, items_per_second: 3, copies: 1 };

    it("takes a valid target as it is", () => {
        expect(parseSuggestedTarget(valid)).toEqual(O.some(valid));
    });

    it.each([5.5, 2.25, 0.5, 0.001, 0.0625])("keeps supported fractional Copies %s", copies => {
        const target = { ...valid, copies };
        expect(parseSuggestedTarget(target)).toEqual(O.some(target));
    });

    it("ignores an extra key inside it", () => {
        expect(parseSuggestedTarget({ ...valid, note: "from a newer mod" })).toEqual(O.some(valid));
    });

    it.each([
        ["undefined", undefined],
        ["null", null],
        ["a string", "transport-belt"],
        ["an empty object", {}],
        ["an empty item", { ...valid, item: "" }],
        ["a rate of 0", { ...valid, items_per_second: 0 }],
        ["a negative rate", { ...valid, items_per_second: -1 }],
        ["a rate as a string", { ...valid, items_per_second: "3" }],
        ["a rate that is NaN", { ...valid, items_per_second: Number.NaN }],
        ["0 copies", { ...valid, copies: 0 }],
        ["an unsupported fraction of a copy", { ...valid, copies: 0.0001 }],
    ])("gives None for %s and does not throw", (_, raw) => {
        expect(() => parseSuggestedTarget(raw)).not.toThrow();
        expect(parseSuggestedTarget(raw)).toEqual(O.none);
    });
});

describe("the recorder's item setpoint", () => {
    const target = { item: fixtureItem("transport-belt"), items_per_second: 3, copies: 1 };

    it("reads the recorded item and its quality", () => {
        expect(parseSuggestedTarget(target)).toEqual(O.some(target));
        const uncommon = { ...target, item: fixtureItem("transport-belt", "uncommon") };
        expect(parseSuggestedTarget(uncommon)).toEqual(O.some(uncommon));
    });

    it("names the item of a target worked out from the machines", () => {
        expect(O.toNullable(inferSuggestedTarget(machines(assembler("iron-gear-wheel")))))
            .toHaveProperty("item", fixtureItem("iron-gear-wheel"));
    });
});

describe("inferSuggestedTarget", () => {
    it("finds no terminal product when two productive recipes consume each other's products", () => {
        const data = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../resources/data-filtered.json"), "utf8")) as FactorioData;
        const cable = assembler("copper-cable");
        const circuit = assembler("electronic-circuit");
        FactorioDataService.initialize({ ...data, recipe: { ...data.recipe,
            "copper-cable": { ...data.recipe["copper-cable"], ingredients: [{ type: "item", name: "electronic-circuit", amount: 1 }] },
        } });
        try {
            expect(factsRate(cable)).toBeGreaterThan(0);
            expect(factsRate(circuit)).toBeGreaterThan(0);
            expect(inferSuggestedTarget(machines(cable, circuit, cable, circuit))).toEqual(O.none);
        } finally {
            FactorioDataService.initialize(data);
        }
    });

    it("suggests the product of a single machine at its output rate", () => {
        const gear = assembler("iron-gear-wheel");
        expect(inferSuggestedTarget(machines(gear))).toEqual(
            O.some({ item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: factsRate(gear), copies: 1 }),
        );
        expect(factsRate(gear)).toBeCloseTo(1.5);
    });

    it("sums the machines of one recipe", () => {
        const slow = assembler("iron-gear-wheel");
        const fast = assembler("iron-gear-wheel", 1.25);
        expect(O.toNullable(inferSuggestedTarget(machines(slow, fast)))?.items_per_second)
            .toBeCloseTo(factsRate(slow) + factsRate(fast), 10);
    });

    it("suggests only the faster quality of the same recipe at its own rate", () => {
        const normal = assembler("iron-gear-wheel");
        const uncommon = { ...assembler("iron-gear-wheel", 1.25), recipe: recipeRef("iron-gear-wheel", "uncommon") };
        const expected = O.some({ item: fixtureItem("iron-gear-wheel", "uncommon"), items_per_second: factsRate(uncommon), copies: 1 });
        expect(inferSuggestedTarget(machines(normal, uncommon))).toEqual(expected);
        expect(inferSuggestedTarget(machines(uncommon, normal))).toEqual(expected);
    });

    it("skips an intermediate product for the one that consumes it", () => {
        const belt = assembler("transport-belt");
        expect(inferSuggestedTarget(machines(assembler("iron-gear-wheel"), belt))).toEqual(
            O.some({ item: { name: "transport-belt", quality: "normal" }, items_per_second: factsRate(belt), copies: 1 }),
        );
        expect(factsRate(belt)).toBeCloseTo(3);
    });

    it("takes the final product made faster when there are several", () => {
        const gear = assembler("iron-gear-wheel");
        const cable = assembler("copper-cable");
        expect(factsRate(cable)).toBeGreaterThan(factsRate(gear));
        for (const order of [[gear, cable], [cable, gear]]) {
            expect(O.toNullable(inferSuggestedTarget(machines(...order)))?.item).toEqual({ name: "copper-cable", quality: "normal" });
        }
    });

    it("takes the product whose name sorts first when the rates are exactly equal", () => {
        const gear = assembler("iron-gear-wheel", 1.5);
        const cable = assembler("copper-cable", 0.75);
        expect(factsRate(gear)).toBe(factsRate(cable));
        for (const order of [[gear, cable], [cable, gear]]) {
            expect(O.toNullable(inferSuggestedTarget(machines(...order)))?.item).toEqual({ name: "copper-cable", quality: "normal" });
        }
    });

    it("names the main product, not the recipe", () => {
        const rocket_fuel = assembler("rocket-fuel-from-jelly", 2);
        expect(inferSuggestedTarget(machines(rocket_fuel))).toEqual(
            O.some({ item: { name: "rocket-fuel", quality: "normal" }, items_per_second: factsRate(rocket_fuel), copies: 1 }),
        );
        const foundry = assembler("casting-iron", 4);
        expect(O.toNullable(inferSuggestedTarget(machines(foundry)))).toEqual(
            { item: { name: "iron-plate", quality: "normal" }, items_per_second: factsRate(foundry), copies: 1 },
        );
    });

    it("counts productivity as the machine facts do", () => {
        const productive = assembler("iron-gear-wheel", 0.75, 50);
        expect(O.toNullable(inferSuggestedTarget(machines(productive)))?.items_per_second).toBe(factsRate(productive));
        expect(factsRate(productive)).toBeCloseTo(2.25);
    });

    it("counts the part of a product productivity ignores as the machine facts do, and a recipe consuming its own product is final", () => {
        const egg: MachineInput = { recipe: { name: "pentapod-egg", quality: 'normal' as const }, crafting_speed: 2, productivity: 50, prototype: "biochamber" };
        const suggested = O.toNullable(inferSuggestedTarget(machines(egg)));
        expect(suggested).toEqual({ item: { name: "pentapod-egg", quality: "normal" }, items_per_second: factsRate(egg), copies: 1 });
        // (2 - 1) * 1.5 + 1 eggs per 15 s craft at speed 2
        expect(suggested?.items_per_second).toBeCloseTo(2.5 * 2 / 15);
    });

    // a sample's target is the total over its copies, set a little below what the machines make at most
    it.each([
        "science/logistic/logistic-240.json",
        "science/agricultural/agricultural-250.json",
        "intermediates/advanced-circuit/advanced-circuit-240.json",
        "gleba/rocket-fuel/rocket-fuel-60.json",
    ])("agrees with the hand-written target of the sample %s", file => {
        const sample = JSON.parse(fs.readFileSync(
            path.resolve(__dirname, "../../resources/config-samples", file), "utf8",
        )) as { machines: MachineConfiguration[], setpoint: { item: string, items_per_second: number, copies: number } };
        const suggested = O.toNullable(inferSuggestedTarget(sample.machines));
        expect(suggested?.item).toEqual(sample.setpoint.item);
        expect(suggested!.items_per_second * sample.setpoint.copies).toBeGreaterThanOrEqual(sample.setpoint.items_per_second);
        expect(suggested?.copies).toBe(1);
    });

    it("suggests nothing for no machines", () => {
        expect(inferSuggestedTarget([])).toEqual(O.none);
    });

    it("skips an unknown recipe without throwing", () => {
        const gear = assembler("iron-gear-wheel");
        expect(inferSuggestedTarget(machines(assembler("no-such-recipe")))).toEqual(O.none);
        expect(inferSuggestedTarget(machines(assembler("no-such-recipe"), gear))).toEqual(
            O.some({ item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: factsRate(gear), copies: 1 }),
        );
    });

    it("suggests nothing when the recipes consume each other's products", () => {
        // the speed module is made of advanced circuits, and recycling it gives advanced circuits back
        expect(O.toNullable(inferSuggestedTarget(machines(assembler("speed-module"))))?.item).toEqual({ name: "speed-module", quality: "normal" });
        expect(O.toNullable(inferSuggestedTarget(machines(assembler("speed-module-recycling"))))?.item).toEqual({ name: "advanced-circuit", quality: "normal" });
        expect(inferSuggestedTarget(machines(assembler("speed-module"), assembler("speed-module-recycling")))).toEqual(O.none);
    });
});

describe("suggestedTargetOf", () => {
    const gear = machines(assembler("iron-gear-wheel"));

    it("takes the mod's target over the machines", () => {
        const from_mod = { item: fixtureItem("transport-belt"), items_per_second: 10, copies: 1 };
        expect(suggestedTargetOf(from_mod, gear)).toEqual(O.some({ target: { item: { name: "transport-belt", quality: "normal" }, items_per_second: 10, copies: 1 }, source: "mod" }));
    });

    it("works it out from the machines when the mod's target is invalid or missing", () => {
        const inferred = O.some({
            target: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: factsRate(gear[0]), copies: 1 },
            source: "inferred",
        });
        expect(suggestedTargetOf({ item: { name: "" }, items_per_second: -1 }, gear)).toEqual(inferred);
        expect(suggestedTargetOf(undefined, gear)).toEqual(inferred);
    });

    it("suggests nothing with no target and no usable machines", () => {
        expect(suggestedTargetOf(undefined, [])).toEqual(O.none);
        expect(suggestedTargetOf(null, machines(assembler("no-such-recipe")))).toEqual(O.none);
    });
});

describe("suggestedTargetOf, held to the belt the product is put on", () => {
    // the automation science sample's unit, nine times in one selection as a paste gives it: copies 1, nine machines
    // that make 248.006 a second together, all dropping onto belt 2, a turbo belt with stacks of 4 (240 a second)
    const sample = JSON.parse(fs.readFileSync(
        path.resolve(__dirname, "../../resources/config-samples/science/automation/automation-240.json"), "utf8",
    )) as Config;
    const pasted = (count: number, output_belt: Partial<BeltConfig> = {}) => {
        const unit = sample.machines[0];
        const machines = Array.from({ length: count }, (_, index) => ({ ...unit, id: index + 1 }));
        const inserters: InserterConfig[] = machines.flatMap(machine => [
            { ...sample.inserters[0], sink: { type: "machine" as const, id: machine.id } },
            { ...sample.inserters[1], source: { type: "machine" as const, id: machine.id } },
        ]).map((inserter, index) => ({ ...inserter, id: index + 1 }));
        const belts = [sample.belts[0], { ...sample.belts[1], ...output_belt } as BeltConfig];
        return { machines, outputs: { inserters, belts } };
    };
    const fromMod = (machines: readonly MachineConfiguration[]) => O.toNullable(inferSuggestedTarget(machines))!;

    it("lowers the suggestion to what the output belt carries: 248.006 a second against 240", () => {
        const { machines, outputs } = pasted(9);
        expect(fromMod(machines).items_per_second).toBeCloseTo(248.006, 3);
        for (const raw of [fromMod(machines), undefined]) {
            const suggested = O.toNullable(suggestedTargetOf(raw, machines, outputs));
            expect(suggested?.target).toEqual({ item: { name: "automation-science-pack", quality: "normal" }, items_per_second: 240, copies: 1 });
            expect(suggested?.belt_limit).toEqual({ belt_id: 2, machines_per_second: fromMod(machines).items_per_second });
        }
    });

    describe("with the rest of the paste, held to the most the build can hold", () => {
        // the input belt is a fast belt: each ingredient lane carries 60 a second, so the build holds at most 120 a
        // second, less than the turbo output belt's 240
        const slowInput = () => {
            const { machines, outputs } = pasted(9);
            const belts = [{ ...outputs.belts[0], type: "fast-transport-belt" } as BeltConfig, outputs.belts[1]];
            return { machines, outputs: { ...outputs, belts } };
        };
        const configAt = (items_per_second: number, machines: MachineConfiguration[], outputs: { inserters: InserterConfig[], belts: BeltConfig[] }) =>
            ConfigSchema.parse({ setpoint: { item: { name: "automation-science-pack", quality: "normal" }, items_per_second, copies: 1 }, overrides: {}, machines,
                inserters: outputs.inserters, belts: outputs.belts, chests: [] }) as Config;

        it("lowers it to an input lane that allows less than the output belt, and gives the engine's words for that limit", () => {
            const { machines, outputs } = slowInput();
            const made = fromMod(machines).items_per_second;
            const suggested = O.toNullable(suggestedTargetOf(fromMod(machines), machines, outputs, { chests: [], drills: [] }));
            const most = targetRateMaxOf(configAt(made, machines, outputs));
            expect(most?.cut).toMatch(/^C2 /);
            expect(suggested).toEqual({ target: { item: { name: "automation-science-pack", quality: "normal" }, items_per_second: 120, copies: 1 }, source: "mod",
                build_limit: { machines_per_second: made, text: most!.limit } });
            expect(most!.limit).toMatch(/^At most 60 a second of (copper plate|iron gear wheel) reaches the machines/);
            // at the suggested rate the site's check finds nothing above the most
            const at_suggested = targetRateMaxOf(configAt(suggested!.target.items_per_second, machines, outputs));
            expect(at_suggested!.per_copy_per_second).toBeGreaterThanOrEqual(suggested!.target.items_per_second);
            expect(at_suggested!.limit).toBeNull();
        });

        it("names the output belt where it is the lower limit, as without the rest of the paste", () => {
            const { machines, outputs } = pasted(9, { type: "fast-transport-belt" });
            expect(suggestedTargetOf(fromMod(machines), machines, outputs, { chests: [], drills: [] }))
                .toEqual(suggestedTargetOf(fromMod(machines), machines, outputs));
        });

        it("leaves a paste with no belts as it is", () => {
            const { machines, outputs } = pasted(9);
            const no_belts = { inserters: outputs.inserters.filter(inserter => inserter.sink.type !== "belt" && inserter.source.type !== "belt"), belts: [] };
            expect(O.toNullable(suggestedTargetOf(fromMod(machines), machines, no_belts, { chests: [], drills: [] })))
                .toEqual({ target: fromMod(machines), source: "mod" });
        });
    });

    it("keeps the reason for an export the sidecar already lowered to what the belt carries", () => {
        const { machines, outputs } = pasted(9);
        const lowered = { item: fixtureItem("automation-science-pack"), items_per_second: 240, copies: 1 };
        expect(O.toNullable(suggestedTargetOf(lowered, machines, outputs))).toEqual({ target: { item: lowered.item, items_per_second: 240, copies: 1 }, source: "mod",
            belt_limit: { belt_id: 2, machines_per_second: fromMod(machines).items_per_second } });
    });

    it("lowers it to a slower belt: a fast belt carries 120, which the engine's most for the build says too", () => {
        const { machines, outputs } = pasted(9, { type: "fast-transport-belt" });
        const suggested = O.toNullable(suggestedTargetOf(fromMod(machines), machines, outputs));
        expect(suggested?.target.items_per_second).toBe(120);
        // the build as the paste gives it, with the suggestion as its setpoint
        const config = { setpoint: { item: { name: "automation-science-pack", quality: "normal" }, items_per_second: 120, copies: 1 }, overrides: {}, machines,
            inserters: outputs.inserters, belts: outputs.belts, chests: [] };
        const most = targetRateMaxOf(ConfigSchema.parse(config) as Config);
        expect(most?.cut).toBe("C3 automation-science-pack");
        expect(most?.per_copy_per_second).toBe(suggested?.target.items_per_second);
    });

    it("keeps the machines' rate when the belt carries more", () => {
        const { machines, outputs } = pasted(1);
        const suggested = O.toNullable(suggestedTargetOf(fromMod(machines), machines, outputs));
        expect(suggested).toEqual({ target: fromMod(machines), source: "mod" });
    });

    it("keeps the machines' rate when the product goes into a chest, not onto a belt", () => {
        const { machines, outputs } = pasted(9);
        const into_chest = outputs.inserters.map(inserter => inserter.sink.type === "belt"
            ? { ...inserter, sink: { type: "chest" as const, id: 1 } } : inserter);
        const suggested = O.toNullable(suggestedTargetOf(fromMod(machines), machines, { ...outputs, inserters: into_chest }));
        expect(suggested).toEqual({ target: fromMod(machines), source: "mod" });
    });

    it("keeps the machines' rate when the product goes onto more than one belt", () => {
        const { machines, outputs } = pasted(9);
        const third = { ...outputs.belts[1], id: 3 } as BeltConfig;
        const split = outputs.inserters.map((inserter, index) => inserter.sink.type === "belt" && index > 9
            ? { ...inserter, sink: { ...inserter.sink, id: 3 } } : inserter);
        const suggested = O.toNullable(suggestedTargetOf(fromMod(machines), machines, { inserters: split, belts: [...outputs.belts, third] }));
        expect(suggested).toEqual({ target: fromMod(machines), source: "mod" });
    });
});

describe("a paste whose machines make a recipe with several outputs", () => {
    // the paste counts what the engine counts (`outputItemOf`), whatever the setpoint's rule offers
    it.each([
        ["iron-bacteria", "spoilage"],
        ["copper-bacteria", "spoilage"],
        ["metallic-asteroid-reprocessing", "metallic-asteroid-chunk"],
        ["kovarex-enrichment-process", "uranium-235"],
        ["jellynut-processing", "jelly"],
    ])("suggests the item the engine counts for %s: %s", (recipe, item) => {
        const machine = assembler(recipe);
        expect(inferSuggestedTarget(machines(machine))).toEqual(O.some({ item: fixtureItem(item), items_per_second: factsRate(machine), copies: 1 }));
        expect(O.toNullable(suggestedTargetOf(undefined, machines(machine), { inserters: [], belts: [] }, { chests: [], drills: [] }))?.target.item).toEqual(fixtureItem(item));
    });

    it("counts the machines of the two bacteria recipes as the one product spoilage, and takes the group that makes the most", () => {
        const iron = assembler("iron-bacteria");
        const copper = assembler("copper-bacteria");
        const both = machines(iron, copper);
        const best = Math.max(factsRate(both[0]), factsRate(both[1]));
        expect(inferSuggestedTarget(both)).toEqual(O.some({ item: { name: "spoilage", quality: "normal" }, items_per_second: best, copies: 1 }));
    });

    it("keeps a pasted setpoint that names an item the engine does not count yet as pasted, without a build limit: the check of the build refuses it", () => {
        const pasted = { item: fixtureItem("jellynut-seed"), items_per_second: 1, copies: 1 };
        const sample = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../resources/config-samples/science/automation/automation-240.json"), "utf8")) as Config;
        const build = machines(assembler("jellynut-processing"));
        const suggested = O.toNullable(suggestedTargetOf(pasted, build, { inserters: [], belts: [sample.belts[1]] }, { chests: [], drills: [] }));
        expect(suggested).toEqual({ target: { item: { name: "jellynut-seed", quality: "normal" }, items_per_second: 1, copies: 1 }, source: "mod" });
        expect(suggested).not.toHaveProperty("build_limit");
        const refused = ConfigSchema.safeParse({ setpoint: suggested!.target, machines: build, inserters: [], belts: [] });
        expect(refused.success).toBe(false);
        expect(refused.error?.issues.some(issue => issue.path.join(".") === "setpoint.item")).toBe(true);
    });
});

it("keeps Sidecar suggestions numeric", () => {
    expect(parseSuggestedTarget({ item: fixtureItem("iron-gear-wheel"), copies: 1, items_per_second: { numerator: 16, denominator: 7 } })).toEqual(O.none);
});

describe("suggestedSetpointsOf", () => {
    const INSERTER = fixtureItem("inserter"), BELT = fixtureItem("transport-belt"), GEAR = fixtureItem("iron-gear-wheel");
    /** The machines of both products make 2.5 crafts a second, of one inserter or two transport belts */
    const products = [{ item: INSERTER, producers: [{ rate: 2.5 }] }, { item: BELT, producers: [{ rate: 5 }] }];
    const sample = twoProductBuild(config_paths.INSERTER_AND_TRANSPORT_BELT_SIDELOADED);
    /** The side-loaded sample as a paste, the lanes of its belt with a rate each, and gears that leave on belt 2 */
    const pasted = (gears?: number) => {
        const [belt] = sample.belts;
        const outlet = { ...sample.inserters.find(it => it.id === 2)!, id: 8, sink: { type: "belt", id: 2 } };
        const gear_belt = { ...belt, id: 2, strategy: "export", lanes: [{ ingredient: GEAR, stack_size: 4, consumption_per_second: gears }, { ingredient: null, stack_size: 4 }] };
        return {
            machines: sample.machines as unknown as MachineConfiguration[],
            outputs: { inserters: [...sample.inserters, ...(gears === undefined ? [] : [outlet])] as InserterConfig[],
                belts: [{ ...belt, strategy: "export", lanes: belt.lanes.map(lane => ({ ...lane, consumption_per_second: 4 })) }, ...(gears === undefined ? [] : [gear_belt])] as unknown as BeltConfig[] },
            rest: { chests: sample.chests as NonNullable<Config["chests"]>, drills: [] },
        };
    };
    const suggested = ({ machines: rows, outputs, rest }: ReturnType<typeof pasted>) => suggestedSetpointsOf(products, rows, outputs, rest).suggested_setpoints;

    it("drops the stated rates of the products' lanes, and holds the rate of another product", () => {
        // 2.5 gears a second, and an inserter with a transport belt takes 1.5. With 1 gear a second that leaves, 1.5 are left.
        expect(suggested(pasted())?.setpoints.map(it => it.items_per_second)).toEqual([expect.closeTo(5 / 3, 12), expect.closeTo(5 / 3, 12)]);
        expect(suggested(pasted(1))?.setpoints).toEqual([{ item: INSERTER, items_per_second: 1 }, { item: BELT, items_per_second: 1 }]);
    });

    it("suggests nothing where no rate is left, where no list is accepted and where the rows cannot be read", () => {
        expect(suggested(pasted(3))).toBeUndefined();
        const both_in_chest = pasted();
        const inserters = both_in_chest.outputs.inserters.map(it => it.sink.type === "belt" ? { ...it, sink: { type: "chest", id: 1 } } : it) as InserterConfig[];
        expect(suggested({ ...both_in_chest, outputs: { ...both_in_chest.outputs, inserters } })).toBeUndefined();
        expect(suggested({ ...pasted(), machines: [{ id: 1 }] as unknown as MachineConfiguration[] })).toBeUndefined();
    });
});
