import { describe, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { type Config, ConfigSchema } from "../../config/schema";
import { itemRef } from "../../data/item-ref";
import { generateClockForConfig } from "../generate/generate-clock";
import { quiet } from "../generate-blueprint-test-helpers";
import { buildToNameOf } from "../names/build-names";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { clockInsights } from "./insights";

const made = (config: Config) => generateClockForConfig(config, { logger: quiet, verify_as_built: false, fuel_consumption_view: false });
const insightOf = (config: Config, id: string, result: BlueprintGenerationResult = made(config), kick_start_items?: number) =>
    clockInsights(result, true, config.machines, kick_start_items, buildToNameOf(config)).find(it => it.id === id);
const sample = async (path: string, change?: (config: Config) => void) => {
    const config = structuredClone(await loadConfigFromFile(path));
    change?.(config);
    return config;
};
const belt = (id: number, ...items: string[]) => ({ id, type: "turbo-transport-belt", lanes: [0, 1].map(index => ({ ingredient: items[index] ? itemRef(items[index]) : null, stack_size: 4 })) });
const machine = (id: number, recipe: string, crafting_speed: number, more: object = {}) => ({ id, recipe: itemRef(recipe), crafting_speed, productivity: 0, ...more });
const arm = (id: number, source: string, sink: string, more: object = {}) => {
    const end = (text: string) => ({ type: text.split(":")[0], id: Number(text.split(":")[1]) });
    return { id, source: end(source), sink: end(sink), ...more };
};
const build = (item: string, items_per_second: number, parts: object) => ConfigSchema.parse({ setpoint: { item: itemRef(item), items_per_second, copies: 1 }, belts: [], ...parts }) as Config;

/** A recycler of advanced circuits and the machine that makes them again, `arms` from the one to the other */
const recycler = (arms: object[]) => build("advanced-circuit", 1, {
    machines: [machine(1, "advanced-circuit-recycling", 4, { prototype: "recycler" }), machine(2, "advanced-circuit", 12, { prototype: "assembling-machine-3" })],
    belts: [belt(1, "advanced-circuit"), belt(2, "advanced-circuit")],
    inserters: [arm(1, "belt:1", "machine:1"), ...arms, arm(5, "machine:2", "belt:2")],
});
const cable = (more: object) => build("copper-cable", 4, { machines: [machine(1, "copper-cable", 10)], belts: [belt(1, "copper-plate"), belt(2, "copper-cable")],
    inserters: [arm(1, "belt:1", "machine:1"), arm(2, "machine:1", "belt:2", more)] });

describe("the insight on a full output hand", () => {
    const HELD = "the held items leave the machine's output free";

    it("says that a stack inserter waits with a partial hand", async () => {
        const insight = insightOf(await sample(config_paths.AUTOMATION_SCIENCE_240), "output-hand")!;
        expect(insight.why).toBe("A stack inserter leaves with a full hand. If it finds less, it picks up what is there and waits, and when its enable window closes "
            + "it keeps holding those items until the next enable window.");
        expect(insight.explanation).toContain(HELD);
    });

    it("says that a fast inserter leaves with what is there, and nothing of held items", () => {
        const insight = insightOf(cable({ prototype: "fast-inserter" }), "output-hand")!;
        expect(insight.why).toBe("This inserter takes what is there and leaves, also with a partial hand. The clock is planned so that a full hand is ready when its enable window opens.");
        expect(insight.explanation).toMatch(/^A swing that comes sooner than [\d.]+ ticks after the last one finds a partial hand unless the machine had items left over\.$/);
    });

    it("gives each inserter of a recycler the product it carries, with its amount a craft", () => {
        const one_each = ["copper-cable", "electronic-circuit", "plastic-bar"].map((item, index) => arm(index + 2, "machine:1", "machine:2", { filters: [itemRef(item)] }));
        const insight = insightOf(recycler(one_each), "output-hand")!;
        expect(insight.table!.rows.filter(row => row[0].startsWith("recycler")).map(row => [row[1], ...row.slice(3, 6)])).toEqual([
            ["copper cable", "16", "1", "16"], ["electronic circuit", "16", "0.5", "32"], ["plastic bar", "16", "0.5", "32"]]);
    });

    it("gives an inserter that carries several products a row for each", () => {
        const insight = insightOf(recycler([arm(2, "machine:1", "machine:2")]), "output-hand")!;
        expect(insight.table!.rows.filter(row => row[0].startsWith("recycler")).map(row => row[1])).toEqual(["copper cable", "electronic circuit", "plastic bar"]);
    });

    it("says 1 craft and several crafts", () => {
        expect(insightOf(cable({ stack_size: 2 }), "output-hand")!.what).toContain("take 1 craft, about");
        expect(insightOf(cable({ stack_size: 4 }), "output-hand")!.what).toContain("take 2 crafts, about");
    });
});

describe("the insight on the insertion limits", () => {
    it("gives the hand of each item: 1 promethium asteroid chunk and 12 quantum processors", () => {
        const items = ["promethium-asteroid-chunk", "quantum-processor", "biter-egg"];
        const config = build("promethium-science-pack", 1, { machines: [machine(1, "promethium-science-pack", 20)], belts: [belt(1, "promethium-science-pack")],
            chests: [{ id: 1, type: "infinity-chest", item_filter: items.map(item => ({ item_name: itemRef(item), request_count: 1000 })) }],
            inserters: [arm(1, "chest:1", "machine:1", { prototype: "bulk-inserter" }), arm(2, "machine:1", "belt:1")] });
        const rows = insightOf(config, "insertion-limits")!.table!.rows;
        expect(Object.fromEntries(rows.map(row => [row[1], row[5]]))).toEqual({ "promethium asteroid chunk": "1", "quantum processor": "12", "biter egg": "12" });
    });

    it("says 1 hand where the number is rounded to 1", async () => {
        const config = await sample(config_paths.AUTOMATION_SCIENCE_240);
        const result = made(config);
        const hands = (count: number) => insightOf(config, "insertion-limits", { ...result, used_lcm: 1, serializable_transfer_plan: { ...result.serializable_transfer_plan,
            entities: result.serializable_transfer_plan.entities.map(it => ({ ...it, item_transfers: it.item_transfers.map(transfer => ({ ...transfer, numerator: count, denominator: 1 })) })) } })!.what;
        expect(hands(1.001)).toMatch(/needs 1 hand of it\.$/);
        expect(hands(2)).toMatch(/needs 2 hands of it\.$/);
    });
});

describe("the insight on a recipe that makes its own ingredient", () => {
    it("is left out where the simulator gives no kick start: a recycler gives back less ore than it takes", async () => {
        expect(insightOf(await sample(config_paths.IRON_ORE_VOIDER_400_EXACT_SPEED), "looping-recipe")).toBeUndefined();
    });

    it("is left out where the config asks for a kick start of 0, and says the items of any other", async () => {
        const config = await sample(config_paths.IRON_BACTERIA_380_CULTIVATION);
        const result = made(config);
        expect(insightOf(config, "looping-recipe", result, 0)).toBeUndefined();
        expect(insightOf(config, "looping-recipe", result, 30)!.what).toContain("starts with 30 iron bacteria");
    });

    it.each(["legendary", "normal"] as const)("names the recipe with its quality: %s", async quality => {
        const config = await sample(config_paths.IRON_BACTERIA_380_CULTIVATION);
        const of_quality = ConfigSchema.parse(JSON.parse(JSON.stringify(config), (_, value) => value?.quality && value.name !== "nutrients" ? { ...value, quality } : value)) as Config;
        const insight = insightOf(of_quality, "looping-recipe")!;
        const prefix = quality === "normal" ? "" : `${quality} `;
        expect(insight.title).toBe(`The ${prefix}iron bacteria cultivation recipe needs ${prefix}iron bacteria to make ${prefix}iron bacteria`);
        expect(insight.table!.rows[0].slice(1, 3)).toEqual([`${prefix}iron bacteria cultivation`, `${prefix}iron bacteria`]);
    });
});

describe("the insight on the plan against the clock", () => {
    it("says that an inserter does not drop, and the ticks where it does", async () => {
        const config = await sample(config_paths.AUTOMATION_SCIENCE_240);
        const result = made(config);
        const history = result.serializable_state_transition_history;
        const what = (plan: typeof history, clocked: typeof history) => insightOf(config, "plan-versus-clock", { ...result, serializable_state_transition_history: plan,
            clock_only_run: { state_transition_history: clocked } as BlueprintGenerationResult["clock_only_run"] })!.what;
        const idle = { ...history, entities: history.entities.map(it => it.entity_type === "inserter" ? { ...it, columns: { ...it.columns, tick: it.columns.tick.slice(0, 0) } } : it) };
        expect(what(history, idle)).toMatch(/^The plan has the inserter .* drop at ticks \d.*\. Run by the clock alone, as in the game, it does not drop\./);
        expect(what(idle, history)).toMatch(/^In the plan, the inserter .* does not drop\. Run by the clock alone, as in the game, it drops at ticks \d/);
    });
});
