// In-flight inventory bound (CEB-5, shadow mode). The controls are the spec's (2026-12-17-ceb-5-in-flight-inventory-bound.md,
// revision 2) from Watson Ticks' audits (2026-12-residue-review: admission/REPORT.md and admission-held/REPORT.md). The tests
// named `R2:` are the items revision 2 fixed (specs/reviews/ceb-5-spec-check-1-rulings.md). Every derivation runs on a
// deep-frozen config, with every native run refused and the tick ledger open, and the config's canonical hash is the same
// after. The pickup-gate controls call pickupAdmittedAtVisit; no test computes the gate itself.
import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfigFromFile } from "../../config/loader";
import { ConfigPaths } from "../../config/config-paths";
import { ConfigSchema, type Config } from "../../config/schema";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { FactorioDataService } from "../../data";
import type { FactorioData } from "../../data/factorio-data-types";
import { recipeRef, type ItemQuality, type ItemRef } from "../../data/item-ref";
import { installRunBackend } from "../plan/run-backend";
import { withTickLedger, type TickLedgerCount } from "../tick-ledger";
import { checkSolidInputConservation, solidInputConservationOf, type SolidInputConservationPreflight } from "./solid-input-conservation";
import { checkInFlightInventoryBound, inFlightInventoryBoundOf, IN_FLIGHT_EXCLUSION_REASONS, pickupAdmittedAtVisit, type InFlightCheck, type InFlightHand,
    type InFlightInventoryBoundPreflight, type InFlightInventoryBoundSeams, type InFlightMachineRow, type InFlightProposal } from "./in-flight-inventory-bound";
import { preflightOf } from "./verification-preflight";
import type { ExactInt } from "./solid-input-conservation";

function canonical(x: unknown): unknown {
    if (x === null || typeof x !== "object") return x;
    if (Array.isArray(x)) return x.map(canonical);
    return Object.fromEntries(Object.keys(x).sort().map(k => [k, canonical((x as Record<string, unknown>)[k])]));
}
const hashOf = (x: unknown) => createHash("sha256").update(JSON.stringify(canonical(x), (_k, v) => typeof v === "bigint" ? `${v}n` : v)).digest("hex");
function deepFreeze<T>(x: T): T {
    if (x !== null && typeof x === "object" && !Object.isFrozen(x)) {
        for (const value of Object.values(x)) deepFreeze(value);
        Object.freeze(x);
    }
    return x;
}

let native_runs = 0;
beforeAll(() => {
    const refuse = (): never => { native_runs++; throw new Error("the in-flight inventory bound makes no run"); };
    installRunBackend({ core: { run: refuse, batch: refuse } });
});
afterAll(() => installRunBackend(undefined));

/** Zero ticks and zero native runs while `work` runs */
function noTicks<T>(work: () => T): T {
    const runs = native_runs;
    let ledger: TickLedgerCount | undefined;
    const result = withTickLedger(count => { ledger = count; }, work, { read_shadows: false });
    expect(ledger?.rows).toEqual([]);
    expect(native_runs).toBe(runs);
    return result;
}

/** The rows of a config, normalized and deep-frozen, with zero ticks and the hash unchanged; the result is plain JSON and repeats */
function derive(given: unknown, seams: InFlightInventoryBoundSeams = {}): InFlightInventoryBoundPreflight {
    const config = deepFreeze(ConfigSchema.parse(structuredClone(given)) as Config);
    const before = hashOf(config);
    const result = noTicks(() => inFlightInventoryBoundOf(config, { seams }));
    expect(hashOf(config)).toBe(before);
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
    expect(noTicks(() => inFlightInventoryBoundOf(config, { seams }))).toEqual(result);
    // the rule rows go on frozen: every check and visit reads them without changing them
    return deepFreeze(result);
}
function rowsOf(given: unknown): readonly InFlightMachineRow[] {
    const result = derive(given);
    if (result.status !== "computed") throw new Error(JSON.stringify(result));
    return result.machines;
}
function rowOf(given: unknown, id: number): InFlightMachineRow {
    const row = rowsOf(given).find(it => it.machine_id === id);
    if (row === undefined) throw new Error(`no machine ${id}`);
    return row;
}
type Awaiting = Extract<InFlightMachineRow, { status: "awaiting_state" }>;
function awaiting(row: InFlightMachineRow): Awaiting {
    if (row.status !== "awaiting_state") throw new Error(JSON.stringify(row));
    return row;
}
const reasonsOf = (row: InFlightMachineRow) => row.status === "unknown" ? row.reasons : [];
const inputOf = (row: Awaiting, name: string) => {
    const input = row.inputs.find(it => it.item.name === name);
    if (input === undefined) throw new Error(`no input ${name}`);
    return input;
};

const sample = async (name: keyof typeof ConfigPaths): Promise<Config> => structuredClone(await loadConfigFromFile(ConfigPaths[name])) as Config;
/** The arm of a sample by its id: a sample's arms have no `id`, so each is its place in the list, from 1 */
const armOf = (config: Config, id: number) => {
    const arm = config.inserters.find((it, index) => (it.id ?? index + 1) === id);
    if (arm === undefined) throw new Error(`no arm ${id}`);
    return arm;
};
const item = (name: string, quality: ItemQuality = "normal"): ItemRef => ({ name, quality });
const hand = (name: string, count: ExactInt, quality: ItemQuality = "normal"): InFlightHand => ({ item: item(name, quality), count });

const ALL = { unchanged_setup: true, research_as_derived: true, complete_feeder_coverage: true, audited_pickup_gate: true, closed_history: true } as const;
const emptyHands = (row: Awaiting): Record<string, InFlightHand | null> => Object.fromEntries(row.incoming_arm_ids.map(id => [String(id), null]));

/** The check of a proposed snapshot of `row` from an empty origin (unless `more` says otherwise), every premise confirmed */
function bound(rule: InFlightMachineRow | InFlightInventoryBoundPreflight, row: Awaiting, stocks: Record<string, ExactInt>, hands: Record<string, InFlightHand | null> = {},
    more: Partial<InFlightProposal> = {}): InFlightCheck {
    const proposal = deepFreeze({ initial: { kind: "empty" }, proposed: { stocks, hands: { ...emptyHands(row), ...hands } }, confirmations: ALL, ...more } as InFlightProposal);
    const before = hashOf(proposal);
    const rule_before = hashOf(deepFreeze(rule));
    const result = noTicks(() => checkInFlightInventoryBound(rule, proposal));
    expect(hashOf(proposal)).toBe(before);
    expect(hashOf(rule)).toBe(rule_before);
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
    return result;
}
/** Every input at zero but the ones given */
const stocksOf = (row: Awaiting, given: Record<string, ExactInt>): Record<string, ExactInt> =>
    ({ ...Object.fromEntries(row.inputs.map(it => [it.item.name, 0])), ...given });
const checkedOf = (result: InFlightCheck, name: string) => {
    if (result.status === "unknown") throw new Error(JSON.stringify(result));
    const input = result.inputs.find(it => it.item === name);
    if (input === undefined) throw new Error(`no input ${name}`);
    return input;
};
const visit = (row: InFlightMachineRow, input: string, stock: ExactInt, output: ExactInt, chosen = item(input)) =>
    noTicks(() => pickupAdmittedAtVisit(row, item(input), { item: chosen, stock, output }));

/** A one-machine build: the machine fed from belts of the given lanes by the given feeders, its product taken to a belt */
function fixture(recipe: string, prototype: string, lanes: (string | null)[][], feeders: { belt: number; filters?: string[]; prototype?: string; stack_size?: number; sink?: number }[],
    machine: Record<string, unknown> = {}): Record<string, unknown> & { machines: Record<string, unknown>[]; inserters: Record<string, unknown>[] } {
    const product = FactorioDataService.findRecipeOrThrow(recipe).results[0]?.name.name ?? recipe;
    const belt = (id: number, items: (string | null)[]) => ({
        id, type: "turbo-transport-belt",
        lanes: items.map(it => ({ ingredient: it === null ? null : item(it), stack_size: 4, lane_end: { kind: "dead_end" } })),
    });
    const out = lanes.length + 1;
    return {
        format: 2,
        setpoint: { item: item(product), items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: item(recipe), prototype, crafting_speed: 1, productivity: 0, ...machine }],
        belts: [...lanes.map((items, index) => belt(index + 1, items)),
            { id: out, type: "turbo-transport-belt", lanes: [{ ingredient: null, stack_size: 1, lane_end: { kind: "infinite" } }, { ingredient: item(product), stack_size: 1, lane_end: { kind: "infinite" } }] }],
        inserters: [
            ...feeders.map((feeder, index) => ({
                id: index + 1, source: { type: "belt", id: feeder.belt }, sink: { type: "machine", id: feeder.sink ?? 1 },
                ...(feeder.prototype !== undefined && { prototype: feeder.prototype }),
                ...(feeder.stack_size !== undefined && { stack_size: feeder.stack_size }),
                ...(feeder.filters !== undefined && { filters: feeder.filters.map(name => item(name)) }),
            })),
            { id: feeders.length + 1, source: { type: "machine", id: 1 }, sink: { type: "belt", id: out }, filters: [item(product)] },
        ],
    };
}

/** The bundled game data with some fields changed for one test, restored after */
function withData<T>(change: (data: FactorioData) => FactorioData, work: () => T): T {
    const data = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../resources/data-filtered.json"), "utf8")) as FactorioData;
    FactorioDataService.initialize(change(structuredClone(data)));
    try {
        return work();
    } finally {
        FactorioDataService.initialize(data);
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The pinned table (spec, Acceptance): raw ceilings for an empty origin, in the order of the Inputs column
// ---------------------------------------------------------------------------------------------------------------------

interface Pin {
    readonly receiver: string;
    readonly config: () => Promise<Config>;
    readonly ids: readonly number[];
    /** The Inputs column, in its own order */
    readonly inputs: readonly string[];
    readonly limits: readonly number[];
    readonly output_threshold: number;
    readonly raw: readonly number[];
}
const heldOutCopy = async () => {
    const config = await sample("AUTOMATION_SCIENCE_240");
    config.inserters[0].stack_size = 8;
    return config;
};
const epicScience = async () => {
    const config = await sample("METALLURGIC_SCIENCE_45");
    // admission/REPORT.md: the epic variant changes only the science foundry's quality, giving speed 137.37
    Object.assign(config.machines[2], { quality: "epic", crafting_speed: 137.37 });
    return config;
};
const PINS: readonly Pin[] = [
    { receiver: "Automation 240 M1", config: () => sample("AUTOMATION_SCIENCE_240"), ids: [1], inputs: ["copper-plate", "iron-gear-wheel"], limits: [18, 18], output_threshold: 18, raw: [33, 33] },
    { receiver: "Same, held-out copy 1 with hand 8", config: heldOutCopy, ids: [1], inputs: ["copper-plate", "iron-gear-wheel"], limits: [18, 18], output_threshold: 18, raw: [25, 25] },
    { receiver: "Metallurgic 45 M1", config: () => sample("METALLURGIC_SCIENCE_45"), ids: [1], inputs: ["coal"], limits: [164], output_threshold: 82, raw: [179] },
    { receiver: "M2", config: () => sample("METALLURGIC_SCIENCE_45"), ids: [2], inputs: ["tungsten-ore", "carbon"], limits: [98, 49], output_threshold: 49, raw: [129, 64] },
    { receiver: "M3", config: () => sample("METALLURGIC_SCIENCE_45"), ids: [3], inputs: ["tungsten-carbide", "tungsten-plate"], limits: [69, 46], output_threshold: 23, raw: [84, 61] },
    { receiver: "M3 epic variant", config: epicScience, ids: [3], inputs: ["tungsten-carbide", "tungsten-plate"], limits: [54, 36], output_threshold: 18, raw: [69, 51] },
    { receiver: "M4", config: () => sample("METALLURGIC_SCIENCE_45"), ids: [4], inputs: ["tungsten-ore"], limits: [96], output_threshold: 24, raw: [111] },
    { receiver: "Advanced Circuit 230 M3 and M4", config: () => sample("ADVANCED_CIRCUIT_230"), ids: [3, 4], inputs: ["copper-cable", "electronic-circuit", "plastic-bar"], limits: [84, 42, 42], output_threshold: 21, raw: [99, 57, 57] },
    { receiver: "AC230 M5", config: () => sample("ADVANCED_CIRCUIT_230"), ids: [5], inputs: ["coal"], limits: [73], output_threshold: 146, raw: [88] },
];

describe("the pinned table: L, B and raw ceilings, both sides of each bound", () => {
    it.each(PINS.map(pin => [pin.receiver, pin] as const))("%s", async (_name, pin) => {
        const config = await pin.config();
        for (const id of pin.ids) {
            const row = awaiting(rowOf(config, id));
            expect(row.output_threshold, `${id}`).toBe(pin.output_threshold);
            expect([...row.inputs.map(it => it.item.name)].sort(), `${id}`).toEqual([...pin.inputs].sort());
            pin.inputs.forEach((name, index) => {
                const input = inputOf(row, name);
                expect([input.limit, input.raw_ceiling], `${id} ${name}`).toEqual([pin.limits[index], String(pin.raw[index])]);
                // both sides of the effective (raw) bound: empty proposed hands, every other input at zero
                const at = bound(row, row, stocksOf(row, { [name]: pin.raw[index] }));
                expect(at.status, `${id} ${name} at ${pin.raw[index]}`).toBe("not_ruled_out");
                expect(checkedOf(at, name)).toMatchObject({ proof: "general", bound: String(pin.raw[index]), excess: null });
                const over = bound(row, row, stocksOf(row, { [name]: pin.raw[index] + 1 }));
                expect(over.status, `${id} ${name} at ${pin.raw[index] + 1}`).toBe("ruled_out");
                expect(checkedOf(over, name)).toMatchObject({ total: String(pin.raw[index] + 1), excess: "1" });
            });
        }
    });

    it("R2: Inputs-column order: the row lists recipe order, the table is matched by item name", async () => {
        // advanced-circuit's recipe lists electronic circuit, plastic, cable; the Inputs column lists cable first
        const ac = awaiting(rowOf(await sample("ADVANCED_CIRCUIT_230"), 3));
        expect(ac.inputs.map(it => it.item.name)).toEqual(["electronic-circuit", "plastic-bar", "copper-cable"]);
        expect(ac.inputs.map(it => it.raw_ceiling)).toEqual(["57", "57", "99"]);
        // tungsten carbide's recipe lists ore, then carbon (its fluid between them is excluded), as the column does
        const m2 = awaiting(rowOf(await sample("METALLURGIC_SCIENCE_45"), 2));
        expect(m2.inputs.map(it => [it.item.name, it.limit, it.raw_ceiling])).toEqual([["tungsten-ore", 98, "129"], ["carbon", 49, "64"]]);
        expect(m2.excluded_inputs).toEqual([{ item: item("sulfuric-acid"), kind: "fluid", reason: "fluid_excluded" }]);
        // and a check reports its inputs in the row's order
        const result = bound(ac, ac, stocksOf(ac, {}));
        if (result.status === "unknown") throw new Error(JSON.stringify(result));
        expect(result.inputs.map(it => it.item)).toEqual(["electronic-circuit", "plastic-bar", "copper-cable"]);
    });

    it("M2's thresholds: m from the existing helper, ratio 47.004375 before the ceiling, B with no stack cap", async () => {
        const m2 = awaiting(rowOf(await sample("METALLURGIC_SCIENCE_45"), 2));
        expect(m2.multiplier_ratio).toBeCloseTo(47.004375, 9);
        expect(m2).toMatchObject({ overload_multiplier: 49, output_threshold: 49, main_output: { item: item("tungsten-carbide"), amount: 1 }, incoming_arm_ids: [1, 4, 5] });
        expect(inputOf(m2, "tungsten-ore").feeders.map(it => [it.inserter_id, it.source, it.capacity])).toEqual([[4, "belt", 16], [5, "belt", 16]]);
        expect(inputOf(m2, "carbon").feeders.map(it => [it.inserter_id, it.source, it.capacity])).toEqual([[1, "machine", 16]]);
        // AC230 M5: B = 2 × 73 = 146, above plastic's stack of 100
        expect(awaiting(rowOf(await sample("ADVANCED_CIRCUIT_230"), 5))).toMatchObject({ overload_multiplier: 73, output_threshold: 146 });
    });
});

// ---------------------------------------------------------------------------------------------------------------------
// MS45 M2: the measured snapshots, the cold frame, the even refinement and CEB-3 beside it
// ---------------------------------------------------------------------------------------------------------------------

describe("MS45 M2 (ore arms 4 and 5 of 16 each)", () => {
    const m2 = async () => awaiting(rowOf(await sample("METALLURGIC_SCIENCE_45"), 2));
    const ore = (stock: ExactInt, carbon: ExactInt = 0) => ({ "tungsten-ore": stock, carbon });
    const EVEN = { even_proof: { exclusively_even_deliveries: true } } as const;

    it("sample 208 tops up 4→8 at stock 96; 213→214: (88, 60) with two full hands, then (118, 59); both fit", async () => {
        const row = await m2();
        expect(visit(row, "tungsten-ore", 96, 48)).toMatchObject({ status: "admitted", failing: [] });
        expect(bound(row, row, ore(96), { 4: hand("tungsten-ore", 8), 5: hand("tungsten-ore", 8) }).status).toBe("not_ruled_out");
        const before = bound(row, row, ore(88, 60), { 4: hand("tungsten-ore", 16), 5: hand("tungsten-ore", 16) });
        expect(before.status).toBe("not_ruled_out");
        expect(checkedOf(before, "tungsten-ore")).toMatchObject({ stock: "88", held: "32", total: "120", bound: "129" });
        expect(bound(row, row, ore(118, 59)).status).toBe("not_ruled_out");
    });

    it("a one-arm ceiling of 113 would rule out the measured 118; counting both arms does not", async () => {
        const config = await sample("METALLURGIC_SCIENCE_45");
        // the later arms keep their ids
        config.inserters = config.inserters.map((arm, index) => ({ ...arm, id: arm.id ?? index + 1 })).filter(arm => arm.id !== 5);
        const one = awaiting(rowOf(config, 2));
        expect(inputOf(one, "tungsten-ore").raw_ceiling).toBe("113");
        expect(bound(one, one, ore(118)).status).toBe("ruled_out");
        const both = await m2();
        expect(bound(both, both, ore(118)).status).toBe("not_ruled_out");
    });

    it("cold frame 80: (128, 0) from 96 and both hands with no start; the even proof accepts 128 and rules out 129", async () => {
        const row = await m2();
        const cold = { kind: "known", snapshot: { stocks: ore(96), hands: { ...emptyHands(row), 4: hand("tungsten-ore", 16), 5: hand("tungsten-ore", 16) } } } as const;
        const landed = bound(row, row, ore(128), {}, { initial: cold });
        expect(checkedOf(landed, "tungsten-ore")).toMatchObject({ initial_total: "128", total: "128", proof: "general", bound: "129" });
        expect(landed.status).toBe("not_ruled_out");
        const even = bound(row, row, ore(128), {}, { initial: cold, ...EVEN });
        expect(checkedOf(even, "tungsten-ore")).toMatchObject({ raw_ceiling: "129", even_ceiling: "128", proof: "even_stock", ceiling: "128", bound: "128" });
        expect(even.status).toBe("not_ruled_out");
        // from an empty origin
        expect(checkedOf(bound(row, row, ore(128), {}, EVEN), "tungsten-ore")).toMatchObject({ proof: "even_stock", bound: "128", excess: null });
        expect(bound(row, row, ore(129), {}, EVEN)).toMatchObject({ status: "ruled_out" });
        expect(checkedOf(bound(row, row, ore(129), {}, EVEN), "tungsten-ore")).toMatchObject({ excess: "1" });
        // carbon's use of 1 is odd: never refined
        expect(checkedOf(bound(row, row, ore(0), {}, EVEN), "carbon")).toMatchObject({ even_ceiling: null, proof: "general", bound: "64" });
        // without the proof the raw ceiling stands
        expect(bound(row, row, ore(129)).status).toBe("not_ruled_out");
    });

    it("an odd origin stock of 1 with empty hands keeps 129 and rules out 130; an odd initial hand too", async () => {
        const row = await m2();
        const odd = { initial: { kind: "known", snapshot: { stocks: ore(1), hands: emptyHands(row) } }, ...EVEN } as const;
        expect(checkedOf(bound(row, row, ore(129), {}, odd), "tungsten-ore")).toMatchObject({ initial_total: "1", proof: "general", bound: "129", excess: null });
        expect(bound(row, row, ore(130), {}, odd).status).toBe("ruled_out");
        const odd_hand = { initial: { kind: "known", snapshot: { stocks: ore(0), hands: { ...emptyHands(row), 4: hand("tungsten-ore", 15) } } }, ...EVEN } as const;
        expect(checkedOf(bound(row, row, ore(129), {}, odd_hand), "tungsten-ore")).toMatchObject({ proof: "general", bound: "129" });
    });

    it("98 in stock with two proposed full hands is ruled out at 130, though the stock alone fits", async () => {
        const row = await m2();
        const result = bound(row, row, ore(98), { 4: hand("tungsten-ore", 16), 5: hand("tungsten-ore", 16) });
        expect(result.status).toBe("ruled_out");
        expect(checkedOf(result, "tungsten-ore")).toMatchObject({ stock: "98", held: "32", total: "130", bound: "129", excess: "1" });
        expect(bound(row, row, ore(98)).status).toBe("not_ruled_out");
    });

    it("(144, 0) from empty: CEB-3 does not rule it out, CEB-5 does; at (1, 0) the verdicts reverse", async () => {
        const config = await sample("METALLURGIC_SCIENCE_45");
        const conservation = noTicks(() => solidInputConservationOf(deepFreeze(ConfigSchema.parse(structuredClone(config)) as Config)));
        const ceb3 = (stocks: Record<string, number>) => checkSolidInputConservation(conservation,
            { machine_id: 2, proposed_stocks: stocks, initial_stock: { kind: "empty" }, extra_flows: { kind: "none" } }).status;
        const row = await m2();
        expect([ceb3(ore(144) as Record<string, number>), bound(row, row, ore(144)).status]).toEqual(["not_ruled_out", "ruled_out"]);
        expect([ceb3(ore(1) as Record<string, number>), bound(row, row, ore(1)).status]).toEqual(["ruled_out", "not_ruled_out"]);
    });

    it("the initial total: 120 ore and two full hands keep U at 152; an odd larger total; counts past 2^53 in bigint", async () => {
        const row = await m2();
        const from = (stock: ExactInt, hands = { 4: hand("tungsten-ore", 16), 5: hand("tungsten-ore", 16) }) =>
            ({ initial: { kind: "known", snapshot: { stocks: ore(stock), hands: { ...emptyHands(row), ...hands } } } }) as const;
        expect(checkedOf(bound(row, row, ore(152), {}, from(120)), "tungsten-ore")).toMatchObject({ initial_total: "152", bound: "152", excess: null });
        expect(bound(row, row, ore(152), {}, from(120)).status).toBe("not_ruled_out");
        expect(bound(row, row, ore(153), {}, from(120)).status).toBe("ruled_out");
        expect(checkedOf(bound(row, row, ore(153), {}, from(121)), "tungsten-ore")).toMatchObject({ initial_total: "153", bound: "153" });
        expect(bound(row, row, ore(154), {}, from(121)).status).toBe("ruled_out");
        const big = 2n ** 53n + 1n;
        const huge = bound(row, row, ore(big + 32n), {}, from(big));
        expect(huge.status).toBe("not_ruled_out");
        expect(checkedOf(huge, "tungsten-ore")).toMatchObject({ initial_total: String(big + 32n), total: String(big + 32n), bound: String(big + 32n) });
        expect(checkedOf(bound(row, row, ore(big + 33n), {}, from(big)), "tungsten-ore")).toMatchObject({ excess: "1" });
        // initial hands not given are unknown, never zero
        const missing = { initial: { kind: "known", snapshot: { stocks: ore(120), hands: {} } } } as const;
        expect(bound(row, row, ore(0), {}, missing)).toEqual({ status: "unknown", reasons: ["invalid_proposal_value"] });
        expect(bound(row, row, ore(0), {}, { initial: { kind: "unknown" } })).toEqual({ status: "unknown", reasons: ["unknown_initial_state"] });
    });
});

describe("held-out MS45 (admission-held: the science output hand of 8, input capacities unchanged)", () => {
    const held = async () => {
        const config = await sample("METALLURGIC_SCIENCE_45");
        armOf(config, 3).stack_size = 8;
        return config;
    };

    it("M2's bound is unchanged; the 124 peak (tick 210: 92 + 16 + 16) and its drop-preserving equivalent fit", async () => {
        const row = awaiting(rowOf(await held(), 2));
        expect(row.inputs.map(it => it.raw_ceiling)).toEqual(["129", "64"]);
        const peak = bound(row, row, { "tungsten-ore": 92, carbon: 0 }, { 4: hand("tungsten-ore", 16), 5: hand("tungsten-ore", 16) });
        expect(checkedOf(peak, "tungsten-ore")).toMatchObject({ total: "124", excess: null });
        expect(peak.status).toBe("not_ruled_out");
        expect(checkedOf(bound(row, row, { "tungsten-ore": 124, carbon: 0 }), "tungsten-ore")).toMatchObject({ total: "124", excess: null });
    });

    it("a double landing contradicts a second gate: the second hand lands on 108 ore, where a new pickup is blocked", async () => {
        const row = awaiting(rowOf(await held(), 2));
        // the first hand landed on 92: 108 in stock and the other full hand still to land
        expect(visit(row, "tungsten-ore", 108, 0)).toMatchObject({ status: "blocked", failing: ["stock_at_limit"] });
        expect(bound(row, row, { "tungsten-ore": 108, carbon: 0 }, { 5: hand("tungsten-ore", 16) }).status).toBe("not_ruled_out");
        expect(bound(row, row, { "tungsten-ore": 124, carbon: 0 }).status).toBe("not_ruled_out");
    });

    it("M4: an output take before the arm opens the gate (24→23), the reverse order keeps it closed; the inequality is the same", async () => {
        const row = awaiting(rowOf(await held(), 4));
        // grabs 623, 756, 809, 835, 942, 968, 1101, 1154 each needed a plate take first within the tick
        expect(visit(row, "tungsten-ore", 92, 23)).toMatchObject({ status: "admitted", failing: [], limit: 96, output_threshold: 24 });
        expect(visit(row, "tungsten-ore", 92, 24)).toMatchObject({ status: "blocked", failing: ["output_at_threshold"] });
        // the snapshot after the grab is the same whichever order came first: one verdict, no output in it
        const after = bound(row, row, { "tungsten-ore": 92 }, { 7: hand("tungsten-ore", 16) });
        expect(after.status).toBe("not_ruled_out");
        expect(checkedOf(after, "tungsten-ore")).toMatchObject({ total: "108", bound: "111" });
    });
});

// ---------------------------------------------------------------------------------------------------------------------
// The pickup gate at one explicit visit
// ---------------------------------------------------------------------------------------------------------------------

describe("R2: pickupAdmittedAtVisit on one explicit visit", () => {
    it("admitted where X < L and O < B; blocked with every failing side; never an order or an earlier frame", async () => {
        const row = awaiting(rowOf(await sample("METALLURGIC_SCIENCE_45"), 2));
        // M2: X = 96, O = 48 permits a top-up even with both hands at 12 (the visit reads no hand)
        expect(visit(row, "tungsten-ore", 96, 48)).toEqual({ status: "admitted", item: "tungsten-ore", stock: "96", output: "48", limit: 98, output_threshold: 49, failing: [] });
        expect(visit(row, "tungsten-ore", 97, 0)).toMatchObject({ status: "admitted" });
        expect(visit(row, "tungsten-ore", 98, 0)).toMatchObject({ status: "blocked", failing: ["stock_at_limit"] });
        expect(visit(row, "tungsten-ore", 0, 49)).toMatchObject({ status: "blocked", failing: ["output_at_threshold"] });
        expect(visit(row, "tungsten-ore", 98, 49)).toMatchObject({ status: "blocked", failing: ["stock_at_limit", "output_at_threshold"] });
        // 92 ore and 50 output: the partial hands may wait
        expect(visit(row, "tungsten-ore", 92, 50)).toMatchObject({ status: "blocked", failing: ["output_at_threshold"] });
        expect(visit(row, "carbon", 48, 0)).toMatchObject({ status: "admitted", limit: 49 });
        expect(visit(row, "carbon", 49, 0)).toMatchObject({ status: "blocked", failing: ["stock_at_limit"] });
        expect(visit(row, "tungsten-ore", 96n, 48n)).toMatchObject({ status: "admitted", stock: "96", output: "48" });
    });

    it("unknown for an unknown row, an input the row lacks, a wrong item or quality, and every invalid count", async () => {
        const rows = rowsOf(await sample("ADVANCED_CIRCUIT_230"));
        expect(visit(rows[0], "copper-cable", 0, 0)).toEqual({ status: "unknown", reasons: ["no_solid_inputs"] });
        const row = awaiting(rowOf(await sample("METALLURGIC_SCIENCE_45"), 2));
        expect(visit(row, "coal", 0, 0)).toEqual({ status: "unknown", reasons: ["input_not_found"] });
        expect(visit(row, "tungsten-ore", 0, 0, item("carbon"))).toEqual({ status: "unknown", reasons: ["wrong_item"] });
        expect(visit(row, "tungsten-ore", 0, 0, item("tungsten-ore", "uncommon"))).toEqual({ status: "unknown", reasons: ["wrong_item"] });
        for (const bad of [96.5, -1, Number.NaN, 2 ** 53, Number.POSITIVE_INFINITY, "96" as unknown as number, -1n]) {
            expect(visit(row, "tungsten-ore", bad, 0), String(bad)).toEqual({ status: "unknown", reasons: ["invalid_visit_value"] });
            expect(visit(row, "tungsten-ore", 0, bad), String(bad)).toEqual({ status: "unknown", reasons: ["invalid_visit_value"] });
        }
        expect(visit(row, "tungsten-ore", -1, 0, item("carbon"))).toEqual({ status: "unknown", reasons: ["wrong_item", "invalid_visit_value"] });
        expect(noTicks(() => pickupAdmittedAtVisit(row, item("tungsten-ore"), null as never))).toEqual({ status: "unknown", reasons: ["invalid_visit_value"] });
    });

    it("AC230 control sample 396: 16 plastic land on 18 with O = 22 above B = 21; both endpoints fit, a visit there is blocked", async () => {
        const row = awaiting(rowOf(await sample("ADVANCED_CIRCUIT_230"), 3));
        expect(visit(row, "plastic-bar", 18, 22)).toMatchObject({ status: "blocked", failing: ["output_at_threshold"] });
        expect(bound(row, row, stocksOf(row, { "plastic-bar": 18 }), { 4: hand("plastic-bar", 16) }).status).toBe("not_ruled_out");
        expect(bound(row, row, stocksOf(row, { "plastic-bar": 34 })).status).toBe("not_ruled_out");
    });
});

// ---------------------------------------------------------------------------------------------------------------------
// Other independent controls
// ---------------------------------------------------------------------------------------------------------------------

describe("other independent controls", () => {
    const pair = (copper: ExactInt, gear: ExactInt) => ({ "copper-plate": copper, "iron-gear-wheel": gear });

    it("Automation: (31, 15) fits both checks; (34, 18) only conservation; (0, 4) only the bound", async () => {
        const config = await sample("AUTOMATION_SCIENCE_240");
        const conservation = solidInputConservationOf(ConfigSchema.parse(structuredClone(config)) as Config);
        const ceb3 = (copper: number, gear: number) => checkSolidInputConservation(conservation,
            { machine_id: 1, proposed_stocks: pair(copper, gear) as Record<string, number>, initial_stock: { kind: "empty" }, extra_flows: { kind: "none" } }).status;
        const row = awaiting(rowOf(config, 1));
        const ceb5 = (copper: number, gear: number) => bound(row, row, pair(copper, gear)).status;
        expect([ceb3(31, 15), ceb5(31, 15)]).toEqual(["not_ruled_out", "not_ruled_out"]);
        expect([ceb3(34, 18), ceb5(34, 18)]).toEqual(["not_ruled_out", "ruled_out"]);
        expect([ceb3(0, 4), ceb5(0, 4)]).toEqual(["ruled_out", "not_ruled_out"]);
    });

    it("a shared arm holding four copper: 30 copper exceeds 33 with it, 30 gear gets no held increment", async () => {
        const row = awaiting(rowOf(await sample("AUTOMATION_SCIENCE_240"), 1));
        expect(row.incoming_arm_ids).toEqual([1]);
        // carriedItems: the sink's inputs in recipe order that the belt gives
        expect(row.inputs.map(it => it.feeders.map(feeder => [feeder.inserter_id, feeder.items.map(held => held.name)]))).toEqual([
            [[1, ["copper-plate", "iron-gear-wheel"]]], [[1, ["copper-plate", "iron-gear-wheel"]]],
        ]);
        const result = bound(row, row, pair(30, 30), { 1: hand("copper-plate", 4) });
        expect(result.status).toBe("ruled_out");
        expect(checkedOf(result, "copper-plate")).toMatchObject({ held: "4", total: "34", bound: "33", excess: "1" });
        expect(checkedOf(result, "iron-gear-wheel")).toMatchObject({ held: "0", total: "30", excess: null });
        // the arm holds one item: gear in its hand is never counted against copper
        expect(checkedOf(bound(row, row, pair(30, 30), { 1: hand("iron-gear-wheel", 3) }), "copper-plate")).toMatchObject({ held: "0", total: "30" });
    });

    it("held-out copy 1 (hand 8) has 25; the other copies keep their 16-item hand and 33", async () => {
        const one = awaiting(rowOf(await heldOutCopy(), 1));
        expect(one.inputs.map(it => [it.feeders[0].capacity, it.raw_ceiling])).toEqual([[8, "25"], [8, "25"]]);
        expect(bound(one, one, pair(25, 25)).status).toBe("not_ruled_out");
        expect(bound(one, one, pair(26, 0)).status).toBe("ruled_out");
        expect(bound(one, one, pair(17, 0), { 1: hand("copper-plate", 9) }).status).toBe("unknown");
        const other = awaiting(rowOf(await sample("AUTOMATION_SCIENCE_240"), 1));
        expect(other.premises.independent_per_copy).toBe(true);
        expect(other.inputs.map(it => it.raw_ceiling)).toEqual(["33", "33"]);
    });

    it("MS45 M3 (77, 14) fits; AC230's 84 cable plus a 16 hand exceeds 99; the AC230 cable foundries stay unknown", async () => {
        const m3 = awaiting(rowOf(await sample("METALLURGIC_SCIENCE_45"), 3));
        expect(bound(m3, m3, { "tungsten-carbide": 77, "tungsten-plate": 14 }).status).toBe("not_ruled_out");
        const rows = rowsOf(await sample("ADVANCED_CIRCUIT_230"));
        const ac = awaiting(rows[2]);
        expect(ac.inputs.map(it => it.feeders.map(feeder => [feeder.inserter_id, feeder.capacity]))).toEqual([[[3, 16]], [[4, 16]], [[1, 16]]]);
        const over = bound(ac, ac, stocksOf(ac, { "copper-cable": 84 }), { 1: hand("copper-cable", 16) });
        expect(over.status).toBe("ruled_out");
        expect(checkedOf(over, "copper-cable")).toMatchObject({ total: "100", excess: "1" });
        for (const row of rows.slice(0, 2)) {
            expect(row).toMatchObject({ status: "unknown", reasons: ["no_solid_inputs"], excluded_inputs: [{ item: item("molten-copper"), kind: "fluid" }] });
        }
    });

    it("CEB-3's verified hands agree with CEB-5's capacities on every shared feeder; a disagreement is an internal error", async () => {
        for (const name of ["AUTOMATION_SCIENCE_240", "METALLURGIC_SCIENCE_45", "ADVANCED_CIRCUIT_230"] as const) {
            const config = deepFreeze(ConfigSchema.parse(await sample(name)) as Config);
            const conservation = solidInputConservationOf(config);
            const own = noTicks(() => inFlightInventoryBoundOf(config));
            expect(noTicks(() => inFlightInventoryBoundOf(config, { conservation }))).toEqual(own);
            if (conservation.status !== "computed" || own.status !== "computed") throw new Error(name);
            let compared = 0;
            for (const ceb3 of conservation.machines) {
                if (ceb3.status !== "awaiting_state") continue;
                const row = awaiting(own.machines.find(it => it.machine_id === ceb3.machine_id)!);
                for (const ingredient of ceb3.ingredients) {
                    expect(inputOf(row, ingredient.item.name).feeders.map(it => [it.inserter_id, it.capacity, it.prototype]),
                        `${name} ${ceb3.machine_id} ${ingredient.item.name}`).toEqual(ingredient.feeders.map(it => [it.inserter_id, it.hand, it.prototype]));
                    expect(inputOf(row, ingredient.item.name).per_craft).toBe(ingredient.per_craft);
                    compared++;
                }
            }
            expect(compared).toBeGreaterThan(0);
        }
        const config = deepFreeze(ConfigSchema.parse(await sample("METALLURGIC_SCIENCE_45")) as Config);
        const conservation = solidInputConservationOf(config);
        if (conservation.status !== "computed") throw new Error("not computed");
        const doctored: SolidInputConservationPreflight = { status: "computed", machines: conservation.machines.map(row => row.status === "awaiting_state" && row.machine_id === 2
            ? { ...row, ingredients: row.ingredients.map(it => ({ ...it, feeders: it.feeders.map(feeder => ({ ...feeder, hand: 12 })) })) } : row) };
        const result = noTicks(() => inFlightInventoryBoundOf(config, { conservation: doctored }));
        if (result.status !== "computed") throw new Error("not computed");
        expect(result.machines.map(row => [row.machine_id, row.status, reasonsOf(row)])).toEqual([
            [1, "awaiting_state", []], [2, "unknown", ["internal_error"]], [3, "awaiting_state", []], [4, "awaiting_state", []],
        ]);
        expect(result.machines[1]).toMatchObject({ error: expect.stringContaining("CEB-3") });
    });
});

// ---------------------------------------------------------------------------------------------------------------------
// The revision-2 builder notes
// ---------------------------------------------------------------------------------------------------------------------

describe("R2: the bounded transitive spoil walk across every feeder of the machine", () => {
    // electronic circuit (iron plate, copper cable) on an electric assembler; iron plate is given a spoil chain but no spoil
    // time, so only the walk can name it
    const circuit = () => rowOf(fixture("electronic-circuit", "assembling-machine-3", [["iron-plate", "copper-cable"]],
        [{ belt: 1, filters: ["iron-plate"] }, { belt: 1, filters: ["copper-cable"] }]), 1);
    const withChain = (chain: Record<string, string>) => withData(data => {
        const fields = { ...data.item_prototype };
        for (const [from, to] of Object.entries(chain)) fields[from] = { ...fields[from], spoil_result: to };
        return { ...data, item_prototype: fields };
    }, circuit);

    it("one step or two: a held iron plate that spoils into copper cable excludes the row", () => {
        expect(circuit()).toMatchObject({ status: "awaiting_state" });
        expect(reasonsOf(withChain({ "iron-plate": "copper-cable" }))).toEqual(["spoiled_hand_feeder"]);
        // two steps: iron plate → jelly → copper cable; one step alone would not reach the cable
        expect(reasonsOf(withChain({ "iron-plate": "jelly", jelly: "copper-cable" }))).toEqual(["spoiled_hand_feeder"]);
        // iron plate → jelly → spoilage reaches no ingredient
        expect(withChain({ "iron-plate": "jelly" })).toMatchObject({ status: "awaiting_state" });
    });

    it("safe on a cycle, and a chain longer than the bound counts as reaching the ingredient", () => {
        // iron plate → jelly → nutrients → jelly …: the walk stops at jelly, seen before, and reaches no ingredient
        expect(withChain({ "iron-plate": "jelly", jelly: "nutrients", nutrients: "jelly" })).toMatchObject({ status: "awaiting_state" });
        // a cycle back through the held item reaches it: an iron plate can come back as an iron plate
        expect(reasonsOf(withChain({ "iron-plate": "jelly", jelly: "iron-plate" }))).toEqual(["spoiled_hand_feeder"]);
        const chain = withData(data => {
            const fields = { ...data.item_prototype };
            const items = { ...data.item };
            for (let n = 0; n < 200; n++) {
                items[`chain-${n}`] = { ...data.item.jelly, name: `chain-${n}`, spoil_ticks: undefined } as never;
                fields[`chain-${n}`] = { spoil_result: n === 199 ? "copper-cable" : `chain-${n + 1}` };
            }
            fields["iron-plate"] = { ...fields["iron-plate"], spoil_result: "chain-0" };
            return { ...data, item: items, item_prototype: fields };
        }, circuit);
        expect(reasonsOf(chain)).toEqual(["spoiled_hand_feeder"]);
    });

    it("a spoiling ingredient is its own reason", () => {
        const row = withData(data => ({ ...data, item: { ...data.item, "iron-plate": { ...data.item["iron-plate"], spoil_ticks: 1000 } } }), circuit);
        expect(reasonsOf(row)).toEqual(["spoiling_ingredient"]);
    });
});

describe("R2: the filter guard on non-belt sources", () => {
    const ms45 = async (change: (arm: Config["inserters"][number]) => void) => {
        const config = await sample("METALLURGIC_SCIENCE_45");
        change(armOf(config, 1));
        return config;
    };

    it("a machine-to-machine arm with a blacklist is unknown (carriedItemsOf does not filter it, the core refuses it)", async () => {
        // carriedItemsOf takes a non-belt list as it stands, so the arm now carries coal, and carbon has no feeder either
        const row = rowOf(await ms45(arm => { arm.filter_mode = "blacklist"; arm.filters = [item("coal")]; }), 2);
        expect(row).toMatchObject({ status: "unknown", reasons: ["missing_feeder", "unsupported_feeder_filter"] });
        expect(reasonsOf(rowOf(await ms45(arm => { arm.filter_mode = "blacklist"; arm.filters = []; }), 2))).toEqual(["unsupported_feeder_filter"]);
    });

    it("a machine-to-machine filter the sink does not take is unknown; one it takes stands", async () => {
        // the arm carries the listed item as it stands, so carbon has no feeder either
        expect(reasonsOf(rowOf(await ms45(arm => { arm.filters = [item("coal")]; }), 2))).toEqual(["missing_feeder", "unsupported_feeder_filter"]);
        expect(reasonsOf(rowOf(await ms45(arm => { arm.filters = [item("carbon", "uncommon")]; }), 2))).toEqual(["missing_feeder", "unsupported_feeder_filter"]);
        expect(rowOf(await ms45(arm => { arm.filters = [item("carbon")]; }), 2)).toMatchObject({ status: "awaiting_state" });
    });

    it("a belt pickup's blacklist is supported: it carries what the belt and the sink share, less the list", () => {
        const config = fixture("electronic-circuit", "assembling-machine-3", [["iron-plate", "copper-cable"]],
            [{ belt: 1, filters: ["copper-cable"] }, { belt: 1, filters: ["copper-cable"] }]);
        config.inserters[0].filter_mode = "blacklist";
        const row = awaiting(rowOf(config, 1));
        expect(row.inputs.map(it => [it.item.name, it.feeders.map(feeder => feeder.inserter_id)])).toEqual([["iron-plate", [1]], ["copper-cable", [2]]]);
    });
});

describe("R2: even eligibility after the stack clamp", () => {
    it("MS45 M3: plate (use 2, L 46) has the even ceiling 60 against raw 61; carbide (use 3) keeps 84", async () => {
        const m3 = awaiting(rowOf(await sample("METALLURGIC_SCIENCE_45"), 3));
        expect(inputOf(m3, "tungsten-plate")).toMatchObject({ per_craft: 2, limit: 46, raw_ceiling: "61", even: { eligible: true, ceiling: "60" } });
        expect(inputOf(m3, "tungsten-carbide")).toMatchObject({ per_craft: 3, limit: 69, raw_ceiling: "84", even: { eligible: false, refusals: ["odd_use"] } });
        const EVEN = { even_proof: { exclusively_even_deliveries: true } } as const;
        expect(bound(m3, m3, { "tungsten-carbide": 84, "tungsten-plate": 60 }, {}, EVEN).status).toBe("not_ruled_out");
        expect(bound(m3, m3, { "tungsten-carbide": 0, "tungsten-plate": 61 }, {}, EVEN).status).toBe("ruled_out");
        expect(bound(m3, m3, { "tungsten-carbide": 85, "tungsten-plate": 0 }, {}, EVEN).status).toBe("ruled_out");
        expect(checkedOf(bound(m3, m3, { "tungsten-carbide": 84, "tungsten-plate": 0 }, {}, EVEN), "tungsten-carbide")).toMatchObject({ proof: "general", bound: "84" });
    });

    it("the effective capacity decides: plate's stack clamped to 15 is odd (raw 60, no refinement), to 10 even (54 against 55)", async () => {
        const config = deepFreeze(ConfigSchema.parse(await sample("METALLURGIC_SCIENCE_45")) as Config);
        const plate = (stack_size: number) => withData(data => ({ ...data, item: { ...data.item, "tungsten-plate": { ...data.item["tungsten-plate"], stack_size } } }),
            () => {
                const result = noTicks(() => inFlightInventoryBoundOf(config));
                if (result.status !== "computed") throw new Error("not computed");
                return inputOf(awaiting(result.machines[2]), "tungsten-plate");
            });
        expect(plate(15)).toMatchObject({ limit: 46, feeders: [{ inserter_id: 8, capacity: 15 }], raw_ceiling: "60", even: { eligible: false, refusals: ["odd_capacity"] } });
        expect(plate(10)).toMatchObject({ feeders: [{ capacity: 10 }], raw_ceiling: "55", even: { eligible: true, ceiling: "54" } });
    });

    it("a feeder that need not wait for a full hand refuses the refinement; the row still stands", () => {
        const row = awaiting(rowOf(fixture("iron-gear-wheel", "assembling-machine-3", [["iron-plate", "iron-plate"]], [{ belt: 1, prototype: "fast-inserter" }]), 1));
        expect(inputOf(row, "iron-plate")).toMatchObject({ feeders: [{ capacity: 4, wait_for_full_hand: false }], even: { eligible: false, refusals: ["partial_hand_feeder"] } });
    });
});

// ---------------------------------------------------------------------------------------------------------------------
// Exclusions and negative paths
// ---------------------------------------------------------------------------------------------------------------------

describe("exclusions: unknown, never a pass", () => {
    it("R2: unknown rows collect every reason, none masked", () => {
        const config = fixture("iron-gear-wheel", "biochamber", [["iron-plate", "nutrients"]],
            [{ belt: 1, filters: ["iron-plate"], prototype: "burner-inserter" }, { belt: 1, filters: ["nutrients"] }, { belt: 1, filters: ["iron-plate"], stack_size: 20 }]);
        // a drill and a recycler's direct placement into it, a chest arm, and two arms that share id 2
        Object.assign(config, {
            drills: { configs: [{ id: 1, type: "electric-mining-drill", mined_item_name: item("iron-ore"), speed_bonus: 0, productivity: 0, target: { type: "machine", id: 1 } }] },
            chests: [{ type: "infinity-chest", id: 1, item_filter: [{ item_name: item("iron-plate"), request_count: 100 }] }],
        });
        config.machines.push({ id: 2, recipe: item("iron-gear-wheel-recycling"), prototype: "recycler", crafting_speed: 1, productivity: 0, result_target: { type: "machine", id: 1 } });
        config.inserters.push({ id: 2, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 } });
        const row = withData(data => ({ ...data, item: { ...data.item, "iron-plate": { ...data.item["iron-plate"], spoil_ticks: 1000 } } }), () => rowOf(config, 1));
        expect(reasonsOf(row)).toEqual([
            "not_electric", "unaccounted_drill_source", "unaccounted_direct_placement", "spoiling_ingredient", "ambiguous_feeder_identity",
            "unsupported_feeder_source", "unverified_feeder_hand", "explicit_hand_above_capacity",
        ]);
        expect(row.status === "unknown" && row.excluded_inputs).toEqual([]);
    });

    it("Electric Furnace 20: no prototype; fluid only; furnaces fed by a drill alone", async () => {
        expect(rowsOf(await sample("ELECTRIC_FURNACE_20")).map(row => [row.machine_id, row.status, reasonsOf(row)])).toEqual([
            [1, "unknown", ["missing_or_unknown_prototype"]],
            [2, "unknown", ["missing_or_unknown_prototype", "no_solid_inputs"]],
            [3, "unknown", ["not_fixed_recipe", "unaccounted_drill_source", "missing_feeder"]],
            [4, "unknown", ["not_fixed_recipe", "unaccounted_drill_source", "missing_feeder"]],
            [5, "unknown", ["not_fixed_recipe", "unaccounted_drill_source", "missing_feeder"]],
        ]);
    });

    it("a drill alongside valid arms, and a direct result target into the receiver", async () => {
        const config = await sample("AUTOMATION_SCIENCE_240");
        Object.assign(config, { drills: { configs: [{ id: 1, type: "electric-mining-drill", mined_item_name: item("copper-ore"), speed_bonus: 0, productivity: 0, target: { type: "machine", id: 1 } }] } });
        expect(reasonsOf(rowOf(config, 1))).toEqual(["unaccounted_drill_source"]);
        const placed = fixture("iron-gear-wheel", "assembling-machine-3", [["iron-plate", "iron-plate"]], [{ belt: 1 }]);
        placed.machines.push({ id: 2, recipe: item("iron-gear-wheel-recycling"), prototype: "recycler", crafting_speed: 1, productivity: 0, result_target: { type: "machine", id: 1 } });
        const rows = rowsOf(placed);
        expect(reasonsOf(rows[0])).toEqual(["unaccounted_direct_placement"]);
        // the recycler itself: a dynamic recipe, an expected result of 0.5 a craft, placed by the machine, with no feeder
        expect(reasonsOf(rows[1])).toEqual(["not_fixed_recipe", "unsupported_output", "places_own_results", "missing_feeder"]);
    });

    it("a missing or unknown prototype, an unknown recipe and a burner machine", () => {
        const base = fixture("iron-gear-wheel", "assembling-machine-3", [["iron-plate", "iron-plate"]], [{ belt: 1 }]);
        expect(reasonsOf(rowOf({ ...base, machines: [{ ...base.machines[0], prototype: undefined }] }, 1))).toEqual(["missing_or_unknown_prototype"]);
        expect(reasonsOf(rowOf({ ...base, machines: [{ ...base.machines[0], prototype: "no-such-machine" }] }, 1))).toEqual(["missing_or_unknown_prototype"]);
        expect(reasonsOf(rowOf({ ...base, machines: [{ ...base.machines[0], recipe: item("no-such-recipe") }] }, 1))).toEqual(["unknown_recipe"]);
        const burner = fixture("iron-gear-wheel", "biochamber", [["iron-plate", "nutrients"]], [{ belt: 1, filters: ["iron-plate"] }, { belt: 1, filters: ["nutrients"] }]);
        expect(reasonsOf(rowOf(burner, 1))).toEqual(["not_electric"]);
    });

    it("unsupported outputs: a byproduct, a fluid product; a self ingredient", () => {
        // uranium processing: two results by chance (the setpoint counts uranium 238)
        const uranium = fixture("uranium-processing", "assembling-machine-3", [["uranium-ore", "uranium-ore"]], [{ belt: 1 }]);
        Object.assign(uranium, { setpoint: { item: item("uranium-238"), items_per_second: 1, copies: 1 } });
        uranium.inserters[1].filters = [item("uranium-238")];
        (uranium.belts as { lanes: { ingredient: unknown }[] }[])[1].lanes[1].ingredient = item("uranium-238");
        expect(reasonsOf(rowOf(uranium, 1))).toEqual(["unsupported_output"]);
        // iron bacteria cultivation on an electric assembler: it makes its own ingredient, and both ingredients spoil
        expect(reasonsOf(rowOf(fixture("iron-bacteria-cultivation", "assembling-machine-3", [["iron-bacteria", "bioflux"]],
            [{ belt: 1, filters: ["iron-bacteria"] }, { belt: 1, filters: ["bioflux"] }]), 1))).toEqual(["spoiling_ingredient", "self_ingredient"]);
        // a single fluid product: the schema refuses such a machine, so the build is parsed first and the data changed after
        const parsed = deepFreeze(ConfigSchema.parse(fixture("iron-gear-wheel", "assembling-machine-3", [["iron-plate", "iron-plate"]], [{ belt: 1 }])) as Config);
        const fluid = withData(data => ({ ...data, recipe: { ...data.recipe, "iron-gear-wheel": { ...data.recipe["iron-gear-wheel"], results: [{ type: "fluid", name: "water", amount: 10 }] } } }),
            () => noTicks(() => inFlightInventoryBoundOf(parsed)));
        expect(fluid.status === "computed" && fluid.machines.map(reasonsOf)).toEqual([["unsupported_output"]]);
    });

    it("invalid thresholds and non-integer ingredient amounts stay unknown, never a bound", () => {
        // the build is parsed first and the recipe data changed after, as for the fluid product above
        const parsed = deepFreeze(ConfigSchema.parse(fixture("iron-gear-wheel", "assembling-machine-3", [["iron-plate", "iron-plate"]], [{ belt: 1 }])) as Config);
        const withGear = (change: (gear: FactorioData["recipe"][string]) => FactorioData["recipe"][string]) =>
            withData(data => ({ ...data, recipe: { ...data.recipe, "iron-gear-wheel": change(data.recipe["iron-gear-wheel"]) } }),
                () => noTicks(() => inFlightInventoryBoundOf(parsed)));
        const reasonsAll = (result: InFlightInventoryBoundPreflight) => result.status === "computed" ? result.machines.map(reasonsOf) : null;
        // a zero craft time gives no crafting-speed ratio; the shared reading also fails on it (a 2/0 fraction), and the row stays unknown
        const zero = withGear(gear => ({ ...gear, energy_required: 0 }));
        expect(zero.status === "computed" && zero.machines[0].status).toBe("unknown");
        expect(reasonsAll(zero)![0]).toContain("invalid_threshold");
        // an ingredient amount so large that the pickup limit L leaves the safe integers
        const huge = withGear(gear => ({ ...gear, ingredients: gear.ingredients.map(it => ({ ...it, amount: Number.MAX_SAFE_INTEGER })) }));
        expect(reasonsAll(huge)).toEqual([["invalid_threshold"]]);
        // a fractional or zero ingredient amount
        expect(reasonsAll(withGear(gear => ({ ...gear, ingredients: gear.ingredients.map(it => ({ ...it, amount: 1.5 })) })))).toEqual([["non_integer_ingredient_amount"]]);
        expect(reasonsAll(withGear(gear => ({ ...gear, ingredients: gear.ingredients.map(it => ({ ...it, amount: 0 })) })))).toEqual([["non_integer_ingredient_amount"]]);
    });

    it("feeders: missing, ambiguous identity, a chest source, an unverified hand, research in conflict, an override above capacity", async () => {
        expect(reasonsOf(rowOf(fixture("small-electric-pole", "assembling-machine-3", [["wood", "copper-cable"]], [{ belt: 1, filters: ["copper-cable"] }]), 1))).toEqual(["missing_feeder"]);
        const twice = fixture("iron-gear-wheel", "assembling-machine-3", [["iron-plate", "iron-plate"]], [{ belt: 1 }, { belt: 1 }]);
        twice.inserters[1].id = 1;
        expect(reasonsOf(rowOf(twice, 1))).toEqual(["ambiguous_feeder_identity"]);
        const chest = await sample("AUTOMATION_SCIENCE_240");
        chest.inserters.push({ id: 7, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 } } as Config["inserters"][number]);
        expect(reasonsOf(rowOf(chest, 1))).toEqual(["unsupported_feeder_source"]);
        for (const prototype of ["burner-inserter", "no-such-inserter"]) {
            expect(reasonsOf(rowOf(fixture("iron-gear-wheel", "assembling-machine-3", [["iron-plate", "iron-plate"]], [{ belt: 1, prototype }]), 1)), prototype).toEqual(["unverified_feeder_hand"]);
        }
        const research = structuredClone((await sample("ELECTROMAGNETIC_SCIENCE_480")).research!);
        const gear = (stack_size: number | undefined, bonus: number) => ({
            ...fixture("iron-gear-wheel", "assembling-machine-3", [["iron-plate", "iron-plate"]], [{ belt: 1, ...(stack_size !== undefined && { stack_size }) }]),
            research: { ...research, bonuses: { ...research.bonuses, bulk_inserter_capacity_bonus: bonus } },
        });
        expect(reasonsOf(rowOf(gear(undefined, 7), 1))).toEqual(["conflicting_research_hand_size"]);
        expect(reasonsOf(rowOf(gear(16, 7), 1))).toEqual(["conflicting_research_hand_size"]);
        expect(rowOf(gear(12, 7), 1)).toMatchObject({ status: "awaiting_state" });
        expect(reasonsOf(rowOf(fixture("iron-gear-wheel", "assembling-machine-3", [["iron-plate", "iron-plate"]], [{ belt: 1, stack_size: 20 }]), 1))).toEqual(["explicit_hand_above_capacity"]);
    });

    it("valid partial pickups alone never exclude: fast, bulk, long-handed and stack_size 1 feeders keep their rows", async () => {
        for (const name of ["COPPER_CABLE_FAST", "IRON_GEAR_WHEEL_BULK", "ELECTRONIC_CIRCUIT_LONG_HANDED"] as const) {
            const rows = rowsOf(await sample(name));
            expect(rows.map(row => row.status), name).toEqual(["awaiting_state"]);
        }
        const bulk = awaiting(rowsOf(await sample("IRON_GEAR_WHEEL_BULK"))[0]);
        expect(inputOf(bulk, "iron-plate")).toMatchObject({ feeders: [{ capacity: 12 }], raw_ceiling: String(inputOf(bulk, "iron-plate").limit - 1 + 12) });
        const one = awaiting(rowOf(fixture("iron-gear-wheel", "assembling-machine-3", [["iron-plate", "iron-plate"]], [{ belt: 1, stack_size: 1 }]), 1));
        expect(inputOf(one, "iron-plate")).toMatchObject({ feeders: [{ capacity: 1 }], capacity_sum: "1" });
    });

    it("an injected error is an internal_error row with its message, never a throw; the check's too", async () => {
        const result = derive(await sample("METALLURGIC_SCIENCE_45"), { machine: id => { if (id === 2) throw new Error("injected"); } });
        if (result.status !== "computed") throw new Error(JSON.stringify(result));
        expect(result.machines.map(row => [row.machine_id, row.status, reasonsOf(row)])).toEqual([
            [1, "awaiting_state", []], [2, "unknown", ["internal_error"]], [3, "awaiting_state", []], [4, "awaiting_state", []],
        ]);
        expect(result.machines[1]).toMatchObject({ error: "injected", recipe: item("tungsten-carbide"), prototype: "assembling-machine-3" });
        const row = awaiting(result.machines[0]);
        for (const step of ["validate", "bound"] as const) {
            const proposal = { initial: { kind: "empty" }, proposed: { stocks: { coal: 0 }, hands: emptyHands(row) }, confirmations: ALL } as const;
            const outcome = noTicks(() => checkInFlightInventoryBound(row, proposal, { check: at => { if (at === step) throw new Error(`injected at ${at}`); } }));
            expect(outcome, step).toEqual({ status: "unknown", reasons: ["internal_error"], error: `injected at ${step}` });
        }
        expect(derive(await sample("METALLURGIC_SCIENCE_45"), { rows: () => { throw new Error("before the rows"); } })).toEqual({ status: "not_computed", reason: "internal_error" });
    });

    it("the rows say no pass, supported or reachable; every unknown reason is a defined one", async () => {
        let count = 0;
        for (const name of ["AUTOMATION_SCIENCE_240", "METALLURGIC_SCIENCE_45", "ADVANCED_CIRCUIT_230", "AGRICULTURAL_SCIENCE_250", "ELECTRIC_FURNACE_20"] as const) {
            for (const row of rowsOf(await sample(name))) {
                count++;
                expect(["awaiting_state", "unknown"]).toContain(row.status);
                for (const reason of reasonsOf(row)) expect(IN_FLIGHT_EXCLUSION_REASONS).toContain(reason);
                if (row.status === "unknown") expect(row.reasons.length).toBeGreaterThan(0);
            }
        }
        expect(count).toBe(1 + 4 + 5 + 5 + 5);
        for (const row of rowsOf(await sample("AGRICULTURAL_SCIENCE_250"))) expect(reasonsOf(row)).toContain("not_electric");
    });
});

describe("negative paths of a proposal: unknown, and the whole proposal checked before any comparison", () => {
    const m2 = async () => awaiting(rowOf(await sample("METALLURGIC_SCIENCE_45"), 2));
    const ore = (stock: ExactInt, carbon: ExactInt = 0) => ({ "tungsten-ore": stock, carbon });
    const INVALID = { status: "unknown", reasons: ["invalid_proposal_value"] };

    it("every invalid stock: non-integer, unsafe, negative, NaN, a string, a missing or an extra name", async () => {
        const row = await m2();
        for (const bad of [1.5, 2 ** 53, -1, Number.NaN, "3" as unknown as number, -1n]) {
            expect(bound(row, row, ore(bad)), String(bad)).toEqual(INVALID);
        }
        expect(bound(row, row, { "tungsten-ore": 0 })).toEqual(INVALID);
        expect(bound(row, row, { ...ore(0), coal: 0 })).toEqual(INVALID);
    });

    it("every invalid hand: duplicated identity, missing, extra, wrong item or quality, over capacity, zero, not the arm's item", async () => {
        const row = await m2();
        const proposal = (hands: Record<string, unknown>): InFlightProposal => ({ initial: { kind: "empty" }, proposed: { stocks: ore(0), hands: hands as never }, confirmations: ALL });
        const run = (hands: Record<string, unknown>) => noTicks(() => checkInFlightInventoryBound(row, proposal(hands)));
        expect(run({ 1: null, 4: null, 5: null })).toMatchObject({ status: "not_ruled_out" });
        expect(run({ 1: null, 4: null, "04": hand("tungsten-ore", 4), 5: null })).toEqual(INVALID);
        expect(run({ 1: null, 4: null })).toEqual(INVALID);
        expect(run({ 1: null, 4: null, 5: null, 9: null })).toEqual(INVALID);
        expect(run({ 1: null, 4: hand("carbon", 4), 5: null })).toEqual(INVALID);
        expect(run({ 1: null, 4: hand("tungsten-ore", 4, "uncommon"), 5: null })).toEqual(INVALID);
        expect(run({ 1: null, 4: hand("tungsten-ore", 17), 5: null })).toEqual(INVALID);
        expect(run({ 1: null, 4: hand("tungsten-ore", 0), 5: null })).toEqual(INVALID);
        expect(run({ 1: hand("tungsten-ore", 4), 4: null, 5: null })).toEqual(INVALID);
        expect(run({ 1: null, 4: { item: item("tungsten-ore") }, 5: null })).toEqual(INVALID);
        expect(run({ 1: null, 4: hand("tungsten-ore", 4.5), 5: null })).toEqual(INVALID);
    });

    it("a bad second input never leaves a verdict on the first", async () => {
        const row = await m2();
        expect(bound(row, row, ore(200, -1))).toEqual(INVALID);
        expect(bound(row, row, ore(200, 0), { 1: hand("carbon", 99) })).toEqual(INVALID);
        expect(bound(row, row, ore(200, 0)).status).toBe("ruled_out");
    });

    it("an unconfirmed premise, an unknown origin and an incomplete history are unknown, every reason collected", async () => {
        const row = await m2();
        for (const name of Object.keys(ALL)) {
            expect(bound(row, row, ore(200), {}, { confirmations: { ...ALL, [name]: false } }), name).toEqual({ status: "unknown", reasons: ["premise_not_confirmed"] });
            const { [name as keyof typeof ALL]: _, ...rest } = ALL;
            expect(bound(row, row, ore(200), {}, { confirmations: rest }), name).toEqual({ status: "unknown", reasons: ["premise_not_confirmed"] });
        }
        expect(bound(row, row, ore(-1), {}, { initial: { kind: "unknown" }, confirmations: {} }))
            .toEqual({ status: "unknown", reasons: ["invalid_proposal_value", "unknown_initial_state", "premise_not_confirmed"] });
        for (const garbage of [null, {}, { initial: { kind: "empty" } }, { initial: { kind: "other" }, proposed: { stocks: ore(0), hands: emptyHands(row) }, confirmations: ALL }]) {
            const outcome = noTicks(() => checkInFlightInventoryBound(row, garbage as never));
            expect(outcome.status, JSON.stringify(garbage)).toBe("unknown");
        }
    });

    it("an unknown row keeps every reason; a whole preflight takes the machine named; a not-computed one gives its reason", async () => {
        const rows = rowsOf(await sample("ELECTRIC_FURNACE_20"));
        const proposal = { initial: { kind: "empty" }, proposed: { stocks: {}, hands: {} }, confirmations: ALL } as const;
        expect(noTicks(() => checkInFlightInventoryBound(rows[2], proposal))).toEqual({ status: "unknown", reasons: ["not_fixed_recipe", "unaccounted_drill_source", "missing_feeder"] });
        const whole = derive(await sample("METALLURGIC_SCIENCE_45"));
        const row = await m2();
        expect(bound(whole, row, ore(129), {}, { machine_id: 2 })).toMatchObject({ status: "not_ruled_out", machine_id: 2 });
        expect(bound(whole, row, ore(129), {}, { machine_id: 9 })).toEqual({ status: "unknown", reasons: ["machine_not_found"] });
        expect(bound(whole, row, ore(129))).toEqual({ status: "unknown", reasons: ["machine_not_found"] });
        for (const reason of ["planner_refusal", "guard_failure", "null_graph", "parse_failure", "internal_error"] as const) {
            expect(bound({ status: "not_computed", reason }, row, ore(0), {}, { machine_id: 2 })).toEqual({ status: "unknown", reasons: [reason] });
        }
    });
});

// ---------------------------------------------------------------------------------------------------------------------
// Through the preflight (CEB-1), beside CEB-3
// ---------------------------------------------------------------------------------------------------------------------

describe("through the preflight (CEB-1), beside CEB-3", () => {
    type Result = ReturnType<typeof preflightOf>;
    const preflight = (given: unknown, seams?: Parameters<typeof preflightOf>[2]): Result => noTicks(() => preflightOf(deepFreeze(structuredClone(given)), undefined, seams));

    it("a build CEB-1 reads to the end carries the rows of inFlightInventoryBoundOf, once, and CEB-3's rows unchanged", async () => {
        const config = await sample("AUTOMATION_SCIENCE_240");
        const result = preflight(config);
        expect(result.in_flight_inventory_bound).toEqual(derive(config));
        expect(result.in_flight_inventory_bound).toEqual(derive(withoutOutsideSupply(ConfigSchema.parse(config) as Config)));
        expect(result.solid_input_conservation).toEqual(solidInputConservationOf(withoutOutsideSupply(ConfigSchema.parse(config) as Config)));
    });

    it("an error inside CEB-5 leaves CEB-1's reading and CEB-3's rows as they are without it", async () => {
        const config = await sample("METALLURGIC_SCIENCE_45");
        const clean = preflight(config);
        const broken = preflight(config, { in_flight: { rows: () => { throw new Error("injected"); } } });
        expect(broken.in_flight_inventory_bound).toEqual({ status: "not_computed", reason: "internal_error" });
        const { in_flight_inventory_bound: _a, ...rest_clean } = clean;
        const { in_flight_inventory_bound: _b, ...rest_broken } = broken;
        expect(rest_broken).toEqual(rest_clean);
        const row_error = preflight(config, { in_flight: { machine: () => { throw new Error("row"); } } });
        expect(row_error.in_flight_inventory_bound.status === "computed" && row_error.in_flight_inventory_bound.machines.map(row => reasonsOf(row))).toEqual([
            ["internal_error"], ["internal_error"], ["internal_error"], ["internal_error"],
        ]);
    });

    it("planner_refusal, guard_failure, null_graph, parse_failure and an early internal error are not computed under their own names", async () => {
        const refused = await sample("AUTOMATION_SCIENCE_240");
        refused.setpoint.items_per_second = 3000;
        expect(preflight(refused)).toMatchObject({ status: "planner_refusal", solid_input_conservation: { reason: "planner_refusal" },
            in_flight_inventory_bound: { status: "not_computed", reason: "planner_refusal" } });
        const guarded = ConfigSchema.parse(await sample("IRON_BACTERIA_380_CULTIVATION")) as Config;
        const arm = guarded.inserters.find(it => it.id === 10)!;
        arm.filters = [guarded.belts[0].lanes[0].ingredient!];
        arm.filter_mode = "blacklist";
        expect(preflight(guarded)).toMatchObject({ reason: "guard_failed", in_flight_inventory_bound: { status: "not_computed", reason: "guard_failure" } });
        const graphless = await sample("IRON_GEAR_WHEEL_BULK");
        graphless.machines[0].recipe = recipeRef("no-such-recipe");
        expect(preflight(graphless)).toMatchObject({ reason: "planner_graph_unavailable", in_flight_inventory_bound: { status: "not_computed", reason: "null_graph" } });
        expect(preflight({})).toMatchObject({ reason: "parse_failed", in_flight_inventory_bound: { status: "not_computed", reason: "parse_failure" } });
        expect(preflight(graphless, { at: step => { if (step === "guards") throw new Error("injected"); } }))
            .toMatchObject({ reason: "internal_error", in_flight_inventory_bound: { status: "not_computed", reason: "internal_error" } });
    });

    it("an error of CEB-1 after the rows were made keeps both fields", async () => {
        const config = await sample("METALLURGIC_SCIENCE_45");
        const late = preflight(config, { at: step => { if (step === "terminals") throw new Error("injected"); } });
        expect(late).toMatchObject({ status: "unknown", reason: "internal_error", step: "terminals" });
        expect(late.in_flight_inventory_bound).toEqual(derive(config));
        expect(late.solid_input_conservation).toEqual(solidInputConservationOf(ConfigSchema.parse(config) as Config));
    });
});
