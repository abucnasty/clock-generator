import { itemRef as fixtureItem, sameItem, type ItemRef } from "../data/item-ref";
import { describe, expect, it } from "vitest";
import { FactorioDataService } from "../data/factorio-data-service";
import { ConfigSchema } from "./schema";
import { ConfigValidationError } from "./errors";
import { refusalOfPickIn } from "./setpoint-refusal";
import { refusalOfPick } from "./setpoint-check";
import { setpointOutputOf, type SetpointOutput } from "../data/setpoint-output";

const build = (setpoint: { item?: string | ItemRef; counts?: string }, ...recipes: string[]) => ({
    setpoint: { items_per_second: 1, copies: 1, ...setpoint, item: typeof setpoint.item === "string" ? fixtureItem(setpoint.item) : setpoint.item },
    machines: recipes.map((recipe, index) => ({ id: index + 1, recipe: { name: recipe, quality: 'normal' as const }, productivity: 0, crafting_speed: 1 })),
    inserters: [],
    belts: [],
});
const parse = (config: unknown) => ConfigSchema.safeParse(config);
/** The reasons of the issues a parse found, with the path of each */
const reasonsOf = (config: unknown) => {
    const result = parse(config);
    return result.success ? [] : result.error.issues.map(issue => ({ path: issue.path.join("."), reason: (issue as { params?: { reason?: unknown } }).params?.reason }));
};
const itemOf = (config: unknown) => { const result = parse(config); return result.success ? result.data.setpoint.item : undefined; };

describe("the refusal of a pick the engine does not count yet", () => {
    it("is the code and the choice for the item that a recipe with several outputs does not count", () => {
        expect(refusalOfPick({ name: "jellynut-seed", quality: "normal" }, ["jellynut-processing"])).toEqual({ code: "not-counted-yet", item: { name: "jellynut-seed", quality: "normal" }, choice: { name: "jelly", quality: "normal" } });
        expect(refusalOfPick({ name: "copper-ore", quality: "normal" }, ["advanced-metallic-asteroid-crushing"])).toEqual({ code: "not-counted-yet", item: { name: "copper-ore", quality: "normal" }, choice: { name: "iron-ore", quality: "normal" } });
        expect(refusalOfPick({ name: "uranium-235", quality: "normal" }, ["uranium-processing"])).toEqual({ code: "not-counted-yet", item: { name: "uranium-235", quality: "normal" }, choice: { name: "uranium-238", quality: "normal" } });
    });

    it("is null for the output the engine counts, an item the recipe does not make, and an item another recipe of the build makes", () => {
        expect(refusalOfPick({ name: "jelly", quality: "normal" }, ["jellynut-processing"])).toBeNull();
        expect(refusalOfPick({ name: "iron-plate", quality: "normal" }, ["jellynut-processing"])).toBeNull();
        expect(refusalOfPick({ name: "jellynut-seed", quality: "normal" }, ["jellynut-processing", "jellynut-seed-recycling"])).toBeNull();
        expect(refusalOfPick({ name: "jellynut-seed", quality: "normal" }, [])).toBeNull();
    });

    it("takes the recipe of the build in its order: the first one that has the item as a choice it does not count", () => {
        expect(refusalOfPick({ name: "copper-ore", quality: "normal" }, ["iron-gear-wheel", "advanced-metallic-asteroid-crushing"])).toMatchObject({ choice: { name: "iron-ore", quality: "normal" } });
        expect(refusalOfPick({ name: "copper-ore", quality: "normal" }, ["advanced-metallic-asteroid-crushing", "copper-ore-recycling"])).toBeNull();
    });

    it("refuses the bacterium, not spoilage, on a build of a bacteria recipe alone (the engine counts spoilage)", () => {
        expect(refusalOfPick({ name: "iron-bacteria", quality: "normal" }, ["iron-bacteria"])).toEqual({ code: "not-counted-yet", item: { name: "iron-bacteria", quality: "normal" }, choice: { name: "spoilage", quality: "normal" } });
        expect(refusalOfPick({ name: "copper-bacteria", quality: "normal" }, ["copper-bacteria"])).toEqual({ code: "not-counted-yet", item: { name: "copper-bacteria", quality: "normal" }, choice: { name: "spoilage", quality: "normal" } });
        expect(refusalOfPick({ name: "spoilage", quality: "normal" }, ["iron-bacteria"])).toBeNull();
        // a machine of the build that makes the bacterium as its own output keeps it
        expect(refusalOfPick({ name: "iron-bacteria", quality: "normal" }, ["iron-bacteria", "iron-bacteria-cultivation"])).toBeNull();
    });

    it("judges an item from the outputs it is given, without the game data", () => {
        const output: SetpointOutput = { kind: "output", item: { name: "spoilage", quality: "normal" }, choices: [{ name: "iron-bacteria", quality: "normal" }, { name: "spoilage", quality: "normal" }] };
        expect(refusalOfPickIn({ name: "iron-bacteria", quality: "normal" }, ["x"], () => output)).toEqual({ code: "not-counted-yet", item: { name: "iron-bacteria", quality: "normal" }, choice: { name: "spoilage", quality: "normal" } });
        expect(refusalOfPickIn({ name: "spoilage", quality: "normal" }, ["x"], () => output)).toBeNull();
        expect(refusalOfPickIn({ name: "iron-bacteria", quality: "normal" }, ["x"], () => ({ kind: "none" }))).toBeNull();
        expect(refusalOfPickIn({ name: "iron-bacteria", quality: "normal" }, ["x"], () => null)).toBeNull();
    });

    it("has no refusal for the reprocessings and kovarex, which have no choice to refuse", () => {
        expect(refusalOfPick({ name: "carbonic-asteroid-chunk", quality: "normal" }, ["metallic-asteroid-reprocessing"])).toBeNull();
        expect(refusalOfPick({ name: "uranium-238", quality: "normal" }, ["kovarex-enrichment-process"])).toBeNull();
    });

    it("works for the smaller result of a recycling recipe", () => {
        const output = setpointOutputOf("atomic-bomb-recycling");
        if (output?.kind !== "output") throw new Error("a recycling recipe has an output");
        expect(output.choices.length).toBeGreaterThan(1);
        const smaller = output.choices.find(item => !sameItem(item, output.item))!;
        expect(smaller).toBeDefined();
        expect(refusalOfPick(smaller, ["atomic-bomb-recycling"])).toEqual({ code: "not-counted-yet", item: smaller, choice: output.item });
    });
});

describe("a config whose setpoint names an output the engine does not count yet", () => {
    it("is refused at `setpoint.item`, with the code and the data, in the issue's `params.reason`", () => {
        expect(reasonsOf(build({ item: "jellynut-seed" }, "jellynut-processing")))
            .toEqual([{ path: "setpoint.item", reason: { code: "not-counted-yet", item: fixtureItem("jellynut-seed"), choice: fixtureItem("jelly") } }]);
        expect(reasonsOf(build({ item: "copper-ore" }, "advanced-metallic-asteroid-crushing"))[0].reason).toEqual({ code: "not-counted-yet", item: fixtureItem("copper-ore"), choice: fixtureItem("iron-ore") });
        expect(reasonsOf(build({ item: "uranium-235" }, "uranium-processing"))[0].reason).toMatchObject({ item: fixtureItem("uranium-235"), choice: fixtureItem("uranium-238") });
    });

    it("is refused for the smaller result of a recycling recipe", () => {
        const output = setpointOutputOf("atomic-bomb-recycling");
        if (output?.kind !== "output") throw new Error("a recycling recipe has an output");
        const smaller = output.choices.find(item => !sameItem(item, output.item))!;
        expect(reasonsOf(build({ item: smaller }, "atomic-bomb-recycling")))
            .toEqual([{ path: "setpoint.item", reason: { code: "not-counted-yet", item: smaller, choice: output.item } }]);
        expect(itemOf(build({ item: output.item }, "atomic-bomb-recycling"))).toEqual(output.item);
    });

    it("carries the technical string in the issue's message, no sentence for a user", () => {
        const result = parse(build({ item: "jellynut-seed" }, "jellynut-processing"));
        expect(result.error?.issues[0].message).toBe("not-counted-yet: Item \"Jellynut seed\" (normal quality) choice=Item \"Jelly\" (normal quality)");
        const error = new ConfigValidationError(result.error!);
        expect(error.message).toContain("not-counted-yet: Item \"Jellynut seed\" (normal quality) choice=Item \"Jelly\" (normal quality)");
    });

    it("carries the reason in the issue of a ConfigValidationError", () => {
        const input = build({ item: "jellynut-seed" }, "jellynut-processing");
        const error = new ConfigValidationError(parse(input).error!, input);
        expect(error.issues).toEqual([expect.objectContaining({ path: "setpoint.item", reason: { code: "not-counted-yet", item: { name: "jellynut-seed", quality: "normal" }, choice: { name: "jelly", quality: "normal" } } })]);
    });

    it("loads where the engine counts the item, where another machine of the build makes it, and where the setpoint counts an item destroyed", () => {
        expect(itemOf(build({ item: "jelly" }, "jellynut-processing"))).toEqual({ name: "jelly", quality: "normal" });
        expect(itemOf(build({ item: "jellynut-seed" }, "jellynut-processing", "jellynut-seed-recycling"))).toEqual({ name: "jellynut-seed", quality: "normal" });
        expect(itemOf(build({ item: "jellynut-seed", counts: "destroyed" }, "jellynut-processing"))).toEqual({ name: "jellynut-seed", quality: "normal" });
    });
});

describe("solid setpoint item recognition", () => {
    it.each(["power-armor-mk2", "tank"])("loads %s as a solid target with its inventory data", name => {
        const item = fixtureItem(name);
        expect(itemOf(build({ item }, name))).toEqual(item);
        expect(FactorioDataService.findItemOrThrow(item).stack_size).toBe(1);
        expect(FactorioDataService.itemWeightOrThrow(item)).toBe(1_000_000);
        expect(FactorioDataService.itemInventoryRankOrThrow(item)).toBeGreaterThanOrEqual(0);
    });

    it("refuses an entity with no corresponding item as a target", () => {
        expect(reasonsOf(build({ item: "crash-site-spaceship" }, "tank")))
            .toEqual([{ path: "setpoint.item", reason: { code: "not-an-item-or-fluid", name: "crash-site-spaceship" } }]);
    });

    it("refuses a recipe-only name in the item field", () => {
        expect(reasonsOf(build({ item: "jellynut-processing" }, "jellynut-processing")))
            .toEqual([{ path: "setpoint.item", reason: { code: "not-an-item-or-fluid", name: "jellynut-processing" } }]);
    });
});

describe("a config whose setpoint names a fluid without a countable output", () => {
    it("is refused with the unsupported fluid product and its recipe", () => {
        expect(reasonsOf(build({ item: "sulfuric-acid" }, "sulfuric-acid")))
            .toEqual([{ path: "setpoint.item", reason: { code: "unsupported-fluid-output", recipe: "sulfuric-acid",
                item: { name: "sulfuric-acid", quality: "normal" } } }]);
        const result = parse(build({ item: "sulfuric-acid" }, "sulfuric-acid"));
        expect(result.error?.issues[0].message).toContain("unsupported-fluid-output: recipe=sulfuric-acid");
    });

    it("loads with `counts: destroyed`", () => {
        expect(itemOf(build({ item: "sulfuric-acid", counts: "destroyed" }, "iron-gear-wheel"))).toEqual({ name: "sulfuric-acid", quality: "normal" });
    });


    it("refuses an unknown item or fluid at the setpoint", () => {
        expect(reasonsOf(build({ item: "no-such-thing" }, "iron-gear-wheel")))
            .toEqual([{ path: "setpoint.item", reason: { code: "not-an-item-or-fluid", name: "no-such-thing" } }]);
    });
});

describe("a config whose machines make an output with nothing to choose (counted as today)", () => {
    it("loads the own chunk of a reprocessing and finds a machine; another chunk loads and finds none, as before", () => {
        expect(itemOf(build({ item: "metallic-asteroid-chunk" }, "metallic-asteroid-reprocessing"))).toEqual({ name: "metallic-asteroid-chunk", quality: "normal" });
        expect(itemOf(build({ item: "carbonic-asteroid-chunk" }, "metallic-asteroid-reprocessing"))).toEqual({ name: "carbonic-asteroid-chunk", quality: "normal" });
    });

    it("reads the item counted by kovarex enrichment", () => {
        expect(itemOf(build({ item: "uranium-235" }, "kovarex-enrichment-process"))).toEqual(fixtureItem("uranium-235"));
    });
});

describe("the two bacteria recipes (the engine counts spoilage)", () => {
    it("load `spoilage` and refuse a bacterium whose output is counted as spoilage", () => {
        expect(itemOf(build({ item: "spoilage" }, "iron-bacteria"))).toEqual({ name: "spoilage", quality: "normal" });
        expect(reasonsOf(build({ item: "iron-bacteria" }, "iron-bacteria")))
            .toEqual([{ path: "setpoint.item", reason: { code: "not-counted-yet", item: fixtureItem("iron-bacteria"), choice: fixtureItem("spoilage") } }]);
        expect(reasonsOf(build({ item: "copper-bacteria" }, "copper-bacteria")))
            .toEqual([{ path: "setpoint.item", reason: { code: "not-counted-yet", item: fixtureItem("copper-bacteria"), choice: fixtureItem("spoilage") } }]);
    });

    it("keep the bacterium where a build of the cultivation recipe makes it", () => {
        expect(itemOf(build({ item: "iron-bacteria" }, "iron-bacteria", "iron-bacteria-cultivation"))).toEqual({ name: "iron-bacteria", quality: "normal" });
        expect(itemOf(build({ item: "iron-bacteria" }, "iron-bacteria-cultivation"))).toEqual({ name: "iron-bacteria", quality: "normal" });
    });
});
