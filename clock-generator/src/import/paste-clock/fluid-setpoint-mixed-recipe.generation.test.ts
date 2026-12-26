import { expect, it } from "vitest";
import * as pako from "pako";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ConfigSchema } from "../../config/schema";
import { generateClockForConfig } from "../../crafting/generate/generate-clock";
import { planClockAlternatives } from "../../crafting/alternatives/alternatives-plan";
import { validateConfig } from "../../crafting/plan/validate-config";
import { type ClockAlternative } from "../../crafting/alternatives/alternatives-types";
import { disturbanceTrialOf } from "../../crafting/trial/trial-long-run";
import { runClockOnBuild } from "../../crafting/trial/trial-core";
import { quiet } from "../../crafting/generate-blueprint-test-helpers";
import { importBlueprint, type ImportInputs } from "../index";
import type { FactorioData } from "../../data/factorio-data-types";
import { itemRef } from "../../data/item-ref";
import { pasteConfigOf, type PasteSetpoint } from "../../../tests/import/paste-clock/paste-clock-helpers";

const data = JSON.parse(readFileSync(resolve(__dirname, "../../../resources/data-filtered.json"), "utf8")) as FactorioData;
const fixture = JSON.parse(readFileSync(resolve(__dirname, "../fixtures/fluid-setpoint-mixed-recipe.json"), "utf8")) as {
    blueprint: { entities: { entity_number: number; name: string; position: { x: number; y: number }; recipe?: string }[] };
    research: ImportInputs["research"];
};

function paste(metal: "iron" | "copper", setpoint: PasteSetpoint, options: { consumer?: boolean; slow?: boolean; steel_sink?: boolean } = {}) {
    const entities = fixture.blueprint.entities.map(entity => {
        if (entity.entity_number === 1) return { ...entity, recipe: `molten-${metal}-from-lava` };
        if (entity.entity_number === 4 && options.slow) return { ...entity, override_stack_size: 1 };
        if (entity.entity_number === 5 && options.steel_sink) {
            return { entity_number: entity.entity_number, name: "steel-chest", position: entity.position };
        }
        return entity;
    });
    if (options.consumer) entities.push({
        entity_number: 6, name: "foundry", position: { x: 8.5, y: 0.5 }, recipe: "casting-pipe-to-ground",
    });
    const json = JSON.stringify({ blueprint: { ...fixture.blueprint, entities } });
    const imported = importBlueprint("0" + Buffer.from(pako.deflate(json)).toString("base64"), {
        research: fixture.research, answers: {}, setpoint: { item: setpoint.item, copies: setpoint.copies },
    }, data);
    if (imported.kind === "problem") throw new Error(imported.problem);
    return pasteConfigOf(imported, setpoint);
}

function check(config: unknown): unknown {
    const parsed = ConfigSchema.safeParse(config);
    if (!parsed.success) return parsed.error.issues.find(issue => issue.path.join(".") === "setpoint.item") ?? parsed.error;
    try {
        validateConfig(parsed.data, { logger: quiet });
        return "valid";
    } catch (error) {
        return error;
    }
}

const molten = { item: itemRef("molten-iron"), items_per_second: 37.5, copies: 1 };

it("accepts the terminal mixed molten-iron target and refuses it with a fluid consumer", () => {
    const terminal = check(paste("iron", molten));
    const with_consumer = check(paste("iron", molten, { consumer: true }));
    expect(terminal).toBe("valid");
    expect(with_consumer).toMatchObject({
        params: { reason: { code: "no-countable-output", recipe: "molten-iron-from-lava" } },
    });
});

it("limits the fluid target by the stone taker's capacity", () => {
    expect(check(paste("iron", { ...molten, items_per_second: 75 }, { slow: true }))).toMatchObject({
        name: "FeasibilityError",
        issues: expect.arrayContaining([expect.objectContaining({
            rule: "C1",
            terms: expect.objectContaining({ limits: expect.arrayContaining([expect.objectContaining({ kind: "output", machines: [1] })]) }),
        })]),
    });
});

it("refuses a wrong or destroyed fluid target on the lava foundry", () => {
    expect(check(paste("iron", { ...molten, item: { name: "molten-copper", quality: "normal" } }))).toMatchObject({
        message: "No machine with output item molten-copper found",
    });
    expect(check(paste("iron", { ...molten, counts: "destroyed" }))).toMatchObject({
        params: { reason: { code: "no-countable-output", recipe: "molten-iron-from-lava" } },
    });
});

it.each([["iron", 1, 30], ["copper", 1, 45], ["iron", 2, 30]] as const)(
    "generates molten %s at 37.5 fluid/s per copy across %i copies",
    (metal, copies, stone_per1200) => {
        const raw = paste(metal, { item: itemRef(`molten-${metal}`), items_per_second: 37.5 * copies, copies });
        let clock: ClockAlternative | string;
        try {
            const plan = planClockAlternatives(ConfigSchema.parse(raw), { logger: quiet });
            clock = plan.primary?.alternatives[0] ?? "The primary run produced no clock";
        }
        catch (error) { clock = String(error); }
        expect(clock, typeof clock === "string" ? clock : undefined).toMatchObject({
            verdict: "stable",
            assessment: {
                holds: true, product_kind: "fluid", items_per_second: 37.5 * copies,
                disturbance_trial: { survives: true, broken_by: [] },
            },
            ranking: { meets_target_rate: true, holds_expected_output: true, rate_off_target: 0 },
        });
        if (typeof clock === "string") return;
        const generated = clock.result;
        const details = JSON.stringify({
            expected: generated.stability_check.expected_output_items,
            planned: generated.stability_check.actual_output_items,
            asBuilt: generated.stability_check.as_built?.actual_output_items,
        });
        expect(generated, details).toMatchObject({ stability_check: { holds: true, as_built: { holds: true } } });
        expect(Object.keys(generated.clock_windows).sort()).toEqual(["inserter:1", "inserter:2"]);
        const repeats = generated.stability_check.repeat_window_cycles ?? 1;
        const ticks = generated.simulation_duration.ticks;
        expect(ticks * repeats % 1200).toBe(0);
        expect(generated.stability_check.repeat_output_items ?? generated.stability_check.actual_output_items)
            .toBeCloseTo(750 * ticks * repeats / 1200);
        const transferred = (id: string) => generated.serializable_transfer_history.entities.find(entity => entity.entity_id === id)
            ?.transfers.reduce((sum, transfer) => sum + transfer.amount, 0);
        expect(transferred("inserter:1")).toBeCloseTo(2 * ticks / 1200);
        expect(transferred("inserter:2")).toBeCloseTo(stone_per1200 * ticks / 1200);
    },
);

it.each([1, 2])("tries every loss of a molten target whose stone goes on an export belt by %i inserters", exporters => {
    const stack = { prototype: "stack-inserter", quality: "legendary", stack_size: 16 };
    const machine = { type: "machine", id: 1 };
    const plan = planClockAlternatives(ConfigSchema.parse({
        setpoint: { ...molten, items_per_second: 50 },
        machines: [{ id: 1, recipe: itemRef("molten-iron-from-lava"), prototype: "foundry", crafting_speed: 4, productivity: 50 }],
        belts: [{ id: 1, type: "turbo-transport-belt", strategy: "export", lanes: [
            { ingredient: itemRef("stone"), stack_size: 4, consumption_per_second: 1 }, { ingredient: null, stack_size: 4 },
        ] }],
        chests: [{ id: 1, type: "infinity-chest", item_filter: [{ item_name: itemRef("calcite"), request_count: 100 }] }],
        inserters: [
            { id: 1, source: { type: "chest", id: 1 }, sink: machine, ...stack },
            ...Array.from({ length: exporters }, (_, i) => ({ id: 2 + i, source: machine, sink: { type: "belt", id: 1 }, ...stack })),
        ],
    }), { logger: quiet });
    const clock = plan.primary?.alternatives[0];
    expect(clock?.assessment.disturbance_trial_not_tried).toBeUndefined();
    expect(clock).toMatchObject({ verdict: "stable", assessment: { holds: true, disturbance_trial: { survives: true, broken_by: [] } } });
});

it("reports no recovery when an unemptied 48-slot stone chest fills", () => {
    const finite = ConfigSchema.parse(paste("iron", molten, { steel_sink: true }));
    expect(finite.chests).toContainEqual(expect.objectContaining({ type: "buffer-chest", item_filter: { name: "stone", quality: "normal" }, storage_size: 48 }));
    const plan = planClockAlternatives(finite, { logger: quiet });
    const clock = plan.primary?.alternatives[0];
    expect(clock).toMatchObject({
        verdict: "no recovery",
        assessment: { holds: true, disturbance_trial: { survives: false, broken_by: ["calcite stops arriving"] } },
    });

    // Replay the finite build's windows with only the stone sink changed.
    const { clock_windows, simulation_duration, stability_check } = clock!.result;
    const clearing = ConfigSchema.parse(paste("iron", molten));
    const recovered = disturbanceTrialOf(clearing, clock_windows, simulation_duration.ticks, stability_check.expected_output_items, quiet);
    expect(recovered).toMatchObject({
        survives: true,
        losses: [
            { loss: { kind: "supply", item: { name: "calcite", quality: "normal" } }, planned_trials: 16, recovers: true },
            { loss: { kind: "output", item: { name: "stone", quality: "normal" } }, planned_trials: 16, recovers: true },
        ],
    });
});

it.each([["iron", 1.5], ["copper", 2.25]] as const)(
    "keeps stone as an item target on the %s lava fixture",
    (metal, rate) => {
        const raw = paste(metal, { item: { name: "stone", quality: "normal" }, items_per_second: rate, copies: 1 });
        expect(check(raw)).toBe("valid");
        const generated = generateClockForConfig(ConfigSchema.parse(raw), { logger: quiet, verify_as_built: true });
        expect(generated.stability_check.expected_output_items).toBeCloseTo(rate * generated.simulation_duration.ticks / 60);
        expect(generated.output_cycle_plan.fluid_per_cycle).toBeUndefined();
        const run = runClockOnBuild(ConfigSchema.parse(raw), new Map(), 1200, quiet, {
            machine_stock: true, observation_ticks: 2400,
        });
        const dropped = run.serializable_transfer_history.entities.find(entity => entity.entity_id === "inserter:2")
            ?.transfers.reduce((total, transfer) => total + transfer.amount, 0);
        expect(dropped).toBeGreaterThan(0);
        expect(run.stability_check.actual_output_items).toBe(dropped);
        expect(run.machine_stock?.machines[0]?.fluid_produced?.at(-1)).toBeGreaterThan(0);
    },
);
