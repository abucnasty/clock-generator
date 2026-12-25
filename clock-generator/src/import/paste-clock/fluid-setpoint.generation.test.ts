import { describe, expect, it } from "vitest";
import * as pako from "pako";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Config } from "../../config/schema";
import { ConfigSchema } from "../../config/schema";
import { parseConfig } from "../../config/loader";
import { generateClockForConfig } from "../../crafting/generate/generate-clock";
import { validateConfig } from "../../crafting/plan/validate-config";
import { disturbanceTrialOf } from "../../crafting/trial/trial-long-run";
import { runClockOnBuild } from "../../crafting/trial/trial-core";
import { OpenRange } from "../../data-types";
import { quiet } from "../../crafting/generate-blueprint-test-helpers";
import { importBlueprint, type ImportInputs } from "../index";
import type { FactorioData } from "../../data/factorio-data-types";
import { itemRef } from "../../data/item-ref";
import { pasteConfigOf } from "../../../tests/import/paste-clock/paste-clock-helpers";
const data = JSON.parse(readFileSync(resolve(__dirname, "../../../resources/data-filtered.json"), "utf8")) as FactorioData;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "../fixtures/fluid-setpoint-mock.json"), "utf8")) as
    { blueprint: unknown; research: ImportInputs["research"] };

const hand_config = {
    setpoint: { item: { name: "molten-iron", quality: "normal" }, items_per_second: 75, copies: 1 },
    machines: [{ id: 1, recipe: { name: "iron-ore-melting", quality: 'normal' as const }, prototype: "foundry", crafting_speed: 4, productivity: 50 }],
    inserters: [
        { id: 1, prototype: "bulk-inserter", quality: "normal", stack_size: 5, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, filters: [{ name: "iron-ore", quality: "normal" }] },
        { id: 2, prototype: "bulk-inserter", quality: "normal", stack_size: 1, source: { type: "chest", id: 2 }, sink: { type: "machine", id: 1 }, filters: [{ name: "calcite", quality: "normal" }] },
    ],
    chests: [
        { id: 1, type: "infinity-chest", item_filter: [{ item_name: { name: "iron-ore", quality: "normal" }, request_count: 50 }] },
        { id: 2, type: "infinity-chest", item_filter: [{ item_name: { name: "calcite", quality: "normal" }, request_count: 10 }] },
    ],
    belts: [],
};

function check(config: unknown): string {
    try {
        validateConfig(ConfigSchema.parse(config), { logger: quiet });
        return "valid";
    } catch (error) {
        return String(error);
    }
}

function setpointRefusalOf(config: unknown) {
    return ConfigSchema.safeParse(config).error?.issues.find(issue => issue.path.join(".") === "setpoint.item");
}

function paste(metal: "iron" | "copper", copies: number): Config {
    const { blueprint, research } = fixture;
    const original = JSON.stringify({ blueprint });
    const json = metal === "copper" ? original.replace(/iron-ore/g, "copper-ore") : original;
    const outcome = importBlueprint("0" + Buffer.from(pako.deflate(json)).toString("base64"), {
        research, answers: {}, setpoint: { item: itemRef(`molten-${metal}`), copies },
    }, data);
    if (outcome.kind === "problem") throw new Error(outcome.problem);
    return ConfigSchema.parse(pasteConfigOf(outcome, { item: itemRef(`molten-${metal}`), items_per_second: 75 * copies, copies }));
}

describe("a terminal fluid setpoint", () => {
    it("passes Check on the hand config", () => {
        expect(check(hand_config)).toBe("valid");
    });

    it("opens, checks, saves and reopens the same decimal or fraction and copies", async () => {
        for (const rate of [75.5, { numerator: 151, denominator: 2 }]) {
            const setpoint = { ...hand_config.setpoint, items_per_second: rate, counts: "made", copies: 2 };
            const opened = await parseConfig(JSON.stringify({ ...hand_config, setpoint }));
            expect(check(opened)).toBe("valid");
            expect((await parseConfig(JSON.stringify(opened))).setpoint).toEqual(setpoint);
        }
    });

    it("uses the same config gate for water", () => {
        expect(check({
            ...hand_config,
            machines: [{ id: 1, recipe: { name: "ice-melting", quality: 'normal' as const }, prototype: "chemical-plant", crafting_speed: 1, productivity: 0 }],
            inserters: [{ ...hand_config.inserters[0], stack_size: 1, filters: [itemRef("ice")] }],
            chests: [{ id: 1, type: "infinity-chest", item_filter: [{ item_name: { name: "ice", quality: "normal" }, request_count: 50 }] }],
            setpoint: { ...hand_config.setpoint, item: { name: "water", quality: "normal" }, items_per_second: 10 },
        })).toBe("valid");
    });

    it("refuses fluid from an unsupported mixed recipe at the result boundary", () => {
        const refusal = setpointRefusalOf({
            ...hand_config,
            setpoint: { ...hand_config.setpoint, item: { name: "ammonia", quality: "normal" } },
            machines: [{ ...hand_config.machines[0], recipe: { name: "ammoniacal-solution-separation", quality: "normal" } }],
        });
        expect(refusal).toMatchObject({
            params: { reason: { code: "not-counted-yet", item: itemRef("ammonia"), choice: itemRef("ice") } },
        });
    });

    it.each([
        ["fluid consumer", { ...hand_config, machines: [...hand_config.machines, { ...hand_config.machines[0], id: 2, recipe: { name: "casting-pipe-to-ground", quality: "normal" } }] }, "iron-ore-melting"],
        ["upstream fluid", { ...hand_config, machines: [...hand_config.machines, { ...hand_config.machines[0], id: 2, recipe: { name: "casting-pipe-to-ground", quality: "normal" } }], setpoint: { ...hand_config.setpoint, item: { name: "pipe-to-ground", quality: "normal" } } }, "iron-ore-melting"],
        ["wrong product", { ...hand_config, setpoint: { ...hand_config.setpoint, item: { name: "molten-copper", quality: "normal" } } }, "iron-ore-melting"],
        ["fluid ingredient", { ...hand_config, machines: [{ ...hand_config.machines[0], recipe: { name: "acid-neutralisation", quality: "normal" } }], setpoint: { ...hand_config.setpoint, item: { name: "steam", quality: "normal" } } }, "acid-neutralisation"],
        ["destroyed fluid", { ...hand_config, setpoint: { ...hand_config.setpoint, counts: "destroyed" } }, "iron-ore-melting"],
    ])("refuses %s at the setpoint boundary", (_boundary, config, recipe) => {
        expect(setpointRefusalOf(config)).toMatchObject({
            params: { reason: recipe === "acid-neutralisation"
                ? { code: "unsupported-fluid-output", recipe, item: itemRef("steam") }
                : { code: "no-countable-output", recipe } },
        });
    });

    it.each([
        ["machine ceiling", { ...hand_config, setpoint: { ...hand_config.setpoint, items_per_second: 94 } }, { kind: "crafts", machines: [1] }],
        ["feed ceiling", { ...hand_config, inserters: [{ ...hand_config.inserters[0], stack_size: 1 }, hand_config.inserters[1]] }, { kind: "input", machines: [1], per_craft: 50 }],
    ])("refuses the %s in Check", (_boundary, config, limit) => {
        expect(() => validateConfig(ConfigSchema.parse(config), { logger: quiet })).toThrow(expect.objectContaining({
            name: "FeasibilityError",
            issues: expect.arrayContaining([
                expect.objectContaining({ rule: "C1", terms: expect.objectContaining({ limits: [expect.objectContaining(limit)] }) }),
            ]),
        }));
    });

    it.each([["iron", 1], ["iron", 2], ["copper", 1]] as const)(
        "generates a clock for molten %s across %i copies",
        (metal, copies) => {
            const config = paste(metal, copies);
            let result: ReturnType<typeof generateClockForConfig> | string;
            try { result = generateClockForConfig(config, { logger: quiet, verify_as_built: true }); }
            catch (error) { result = String(error); }
            expect(result).toMatchObject({ stability_check: { holds: true, as_built: { holds: true } } });
            if (typeof result === "string") return;
            expect(config.belts).toEqual([]);
            expect(config.inserters.map(({ stack_size, sink }) => [stack_size, sink.type])).toEqual([[5, "machine"], [1, "machine"]]);
            expect(Object.keys(result.clock_windows).sort()).toEqual(["inserter:1", "inserter:2"]);

            // Two base crafts and one bonus craft pay 1,500 fluid and use 100 ore and 2 calcite in 1,200 ticks.
            const duration = result.simulation_duration.ticks;
            const per_window = duration / 1200;
            expect(result.stability_check.expected_output_items).toBeCloseTo(1500 * per_window);
            const repeats = result.stability_check.repeat_window_cycles ?? 1;
            expect(duration * repeats % 1200).toBe(0);
            expect(result.stability_check.repeat_output_items ?? result.stability_check.actual_output_items).toBeCloseTo(1500 * per_window * repeats);
            const count = (id: string) => result.serializable_transfer_history.entities.find(entity => entity.entity_id === id)
                ?.transfers.reduce((sum, transfer) => sum + transfer.amount, 0);
            expect(count("inserter:1")).toBeCloseTo(100 * per_window);
            expect(count("inserter:2")).toBeCloseTo(2 * per_window);

            if (metal === "iron" && copies === 1) {
                const trials = disturbanceTrialOf(config, result.clock_windows, duration, 1500, quiet);
                expect(trials.undisturbed).toMatchObject({ expected_per_bin: 1500, recovers: true });
                expect([...trials.losses.map(loss => loss.loss), ...trials.not_tried]).toEqual([
                    { kind: "supply", item: { name: "iron-ore", quality: "normal" } }, { kind: "supply", item: { name: "calcite", quality: "normal" } },
                ]);
                const windows = new Map(Object.entries(result.clock_windows).map(([id, ranges]) =>
                    [id, ranges.map(range => OpenRange.from(range.start, range.end))]));
                windows.set("inserter:1", [OpenRange.from(1, 1)]);
                const starved = runClockOnBuild(config, windows, duration, quiet);
                expect(starved.stability_check).toMatchObject({ holds: false, expected_output_items: 1500 });
                expect(starved.stability_check.actual_output_items).toBeLessThan(1500);
            }
        },
    );
});
