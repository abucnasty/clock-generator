// Solid-input conservation (CEB-3, shadow mode). The controls are Watson Ticks' (2026-12-residue-review, REPORT.md and
// admission/REPORT.md: Automation 240, Metallurgic 45, Advanced Circuit 230); the exclusions and relaxations are the spec's
// (2026-12-16-ceb-3-solid-input-conservation.md, revision 3). The tests named `R3:` are the items revision 3 fixed.
// Every derivation here runs on a deep-frozen config, with every native run refused and the tick ledger open, and the
// config's canonical hash is the same after.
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
import { FeasibilityError } from "../../config/errors";
import { recipeRef } from "../../data/item-ref";
import { assertFeasible } from "../feasibility/assert-feasible";
import { installRunBackend } from "../plan/run-backend";
import { withTickLedger, type TickLedgerCount } from "../tick-ledger";
import { checkSolidInputConservation, solidInputConservationOf, SOLID_INPUT_EXCLUSION_REASONS, type ExactInt, type SolidInputCheck,
    type SolidInputConservationMachineRow, type SolidInputConservationPreflight, type SolidInputConservationSeams, type SolidInputProposal } from "./solid-input-conservation";
import { preflightOf } from "./verification-preflight";

function canonical(x: unknown): unknown {
    if (x === null || typeof x !== "object") return x;
    if (Array.isArray(x)) return x.map(canonical);
    return Object.fromEntries(Object.keys(x).sort().map(k => [k, canonical((x as Record<string, unknown>)[k])]));
}
const hashOf = (x: unknown) => createHash("sha256").update(JSON.stringify(canonical(x))).digest("hex");
function deepFreeze<T>(x: T): T {
    if (x !== null && typeof x === "object" && !Object.isFrozen(x)) {
        for (const value of Object.values(x)) deepFreeze(value);
        Object.freeze(x);
    }
    return x;
}

let native_runs = 0;
beforeAll(() => {
    const refuse = (): never => { native_runs++; throw new Error("solid-input conservation makes no run"); };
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

/** The rows of a config, normalized and deep-frozen, with zero ticks and the hash unchanged; the result is plain JSON */
function derive(given: unknown, seams: SolidInputConservationSeams = {}): SolidInputConservationPreflight {
    const config = deepFreeze(ConfigSchema.parse(structuredClone(given)) as Config);
    const before = hashOf(config);
    const result = noTicks(() => solidInputConservationOf(config, seams));
    expect(hashOf(config)).toBe(before);
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
    return result;
}
function rowsOf(given: unknown): readonly SolidInputConservationMachineRow[] {
    const result = derive(given);
    if (result.status !== "computed") throw new Error(JSON.stringify(result));
    return result.machines;
}
function rowOf(given: unknown, id: number): SolidInputConservationMachineRow {
    const row = rowsOf(given).find(it => it.machine_id === id);
    if (row === undefined) throw new Error(`no machine ${id}`);
    return row;
}
const reasonsOf = (row: SolidInputConservationMachineRow) => row.status === "unknown" ? row.reasons : [];
const excludedOf = (row: SolidInputConservationMachineRow) => row.excluded_inputs.map(it => `${it.kind}:${it.item.name}`);

const empty = { kind: "empty" } as const;
const none = { kind: "none" } as const;
function check(rule: SolidInputConservationMachineRow | SolidInputConservationPreflight, stocks: Record<string, ExactInt>, more: Partial<SolidInputProposal> = {}): SolidInputCheck {
    const result = checkSolidInputConservation(rule, { proposed_stocks: stocks, initial_stock: empty, extra_flows: none, ...more });
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
    return result;
}
/** How many stocks of the grid are not ruled out, and how many are ruled out; no other status is allowed */
function enumerate(rule: SolidInputConservationMachineRow, ranges: Record<string, number>): { not_ruled_out: number; ruled_out: number } {
    const items = Object.keys(ranges);
    const counts = { not_ruled_out: 0, ruled_out: 0 };
    const walk = (index: number, stocks: Record<string, number>) => {
        if (index === items.length) {
            const status = checkSolidInputConservation(rule, { proposed_stocks: stocks, initial_stock: empty, extra_flows: none }).status;
            if (status !== "not_ruled_out" && status !== "ruled_out") throw new Error(`${JSON.stringify(stocks)}: ${status}`);
            counts[status]++;
            return;
        }
        for (let q = 0; q <= ranges[items[index]]; q++) walk(index + 1, { ...stocks, [items[index]]: q });
    };
    walk(0, {});
    return counts;
}

const sample = async (name: keyof typeof ConfigPaths): Promise<Config> => structuredClone(await loadConfigFromFile(ConfigPaths[name])) as Config;
const item = (name: string) => ({ name, quality: "normal" });

/** A one-machine build: the machine fed from belts of the given lanes by the given feeders, its product taken to a belt */
function fixture(recipe: string, prototype: string, lanes: (string | null)[][], feeders: { belt: number; filters?: string[]; prototype?: string; stack_size?: number; sink?: number }[],
    machine: Record<string, unknown> = {}): Record<string, unknown> {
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
                ...(feeder.filters !== undefined && { filters: feeder.filters.map(item) }),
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

describe("Automation 240 (M1 automation-science-pack, a = (1, 1), d = (16, 16))", () => {
    const pair = (copper: ExactInt, gear: ExactInt) => ({ "copper-plate": copper, "iron-gear-wheel": gear });

    it("the rule: awaiting a state, period 16, nothing excluded, the research premise, one start count per copy", async () => {
        const row = rowOf(await sample("AUTOMATION_SCIENCE_240"), 1);
        expect(row).toMatchObject({
            status: "awaiting_state", machine_id: 1, recipe: item("automation-science-pack"), prototype: "assembling-machine-3",
            lcm_period: "16", excluded_inputs: [],
            premises: {
                fixed_recipe_no_circuit_change: true, no_circuit_stack_size_or_filter_override: true, assumes_full_inserter_research: true,
                requires_known_initial_stock_and_extra_flows: true, independent_start_count_per_copy: true,
            },
        });
        if (row.status !== "awaiting_state") return;
        expect(row.ingredients.map(it => [it.item.name, it.per_craft, it.delivery_modulus, it.delivery_mode, it.relax_reasons])).toEqual([
            ["copper-plate", 1, 16, "proven_gcd", []], ["iron-gear-wheel", 1, 16, "proven_gcd", []],
        ]);
        expect(row.ingredients[0].feeders).toEqual([{ inserter_id: 1, prototype: "stack-inserter", hand: 16, hand_source: "explicit", wait_for_full_hand: true }]);
    });

    it("positive controls: (31, 15) in one start, and the nine measured handover pairs", async () => {
        const row = rowOf(await sample("AUTOMATION_SCIENCE_240"), 1);
        expect(check(row, pair(31, 15))).toMatchObject({
            status: "not_ruled_out", min_starts: "1", period: "16",
            ingredients: [
                { item: "copper-plate", delta: "31", delivered_items: "32", delivery_modulus: "16", delivery_quanta: "2" },
                { item: "iron-gear-wheel", delta: "15", delivered_items: "16", delivery_modulus: "16", delivery_quanta: "1" },
            ],
        });
        for (const [copper, gear] of [[31, 15], [30, 14], [23, 23], [27, 27], [25, 25], [14, 14], [23, 23], [23, 7], [24, 24]]) {
            expect(check(row, pair(copper, gear)).status, `${copper}, ${gear}`).toBe("not_ruled_out");
        }
    });

    it("negative controls: (31, 14), (1, 0), (0, 4) and (12, 0) have no common craft count", async () => {
        const row = rowOf(await sample("AUTOMATION_SCIENCE_240"), 1);
        for (const [copper, gear] of [[31, 14], [1, 0], [0, 4], [12, 0]]) {
            expect(check(row, pair(copper, gear)), `${copper}, ${gear}`).toMatchObject({ status: "ruled_out", reason: "no_common_craft_count" });
        }
    });

    it("the research premise: (12, 0) with full research not met is unknown, an explicit stack_size too", async () => {
        const row = rowOf(await sample("AUTOMATION_SCIENCE_240"), 1);
        expect(check(row, pair(12, 0), { premises_check: { full_inserter_research: false } })).toEqual({ status: "unknown", reasons: ["premise_not_met"] });
    });

    it("a known preload and accounted extra flows are subtracted; unknown ones are never assumed empty", async () => {
        const row = rowOf(await sample("AUTOMATION_SCIENCE_240"), 1);
        expect(check(row, pair(1, 0), { initial_stock: { kind: "known", stocks: pair(1, 0) } })).toMatchObject({
            status: "not_ruled_out", min_starts: "0",
            ingredients: [{ delivery_quanta: "0" }, { delivery_quanta: "0" }],
        });
        expect(check(row, pair(1, 0), { initial_stock: { kind: "unknown" } })).toEqual({ status: "unknown", reasons: ["unknown_initial_stock"] });
        expect(check(row, pair(0, 4), { extra_flows: { kind: "accounted", net: pair(0, 4) } }).status).toBe("not_ruled_out");
        expect(check(row, pair(0, 4), { extra_flows: { kind: "unaccounted" } })).toEqual({ status: "unknown", reasons: ["unaccounted_extra_flow"] });
    });

    it("the held-out copy 1 with stack_size 8: d = (8, 8), period 8", async () => {
        const config = await sample("AUTOMATION_SCIENCE_240");
        config.inserters[0].stack_size = 8;
        const row = rowOf(config, 1);
        expect(row).toMatchObject({ status: "awaiting_state", lcm_period: "8" });
        if (row.status !== "awaiting_state") return;
        expect(row.ingredients.map(it => it.delivery_modulus)).toEqual([8, 8]);
        expect(check(row, pair(8, 0)).status).toBe("not_ruled_out");
        expect(check(row, pair(15, 7)).status).toBe("not_ruled_out");
        expect(check(row, pair(8, 1)).status).toBe("ruled_out");
        expect(check(rowOf(await sample("AUTOMATION_SCIENCE_240"), 1), pair(8, 0)).status).toBe("ruled_out");
    });

    it("the enumeration over [0..33] × [0..33]: 74 not ruled out, 1,082 ruled out", async () => {
        const row = rowOf(await sample("AUTOMATION_SCIENCE_240"), 1);
        expect(enumerate(row, { "copper-plate": 33, "iron-gear-wheel": 33 })).toEqual({ not_ruled_out: 74, ruled_out: 1082 });
    });

    it("exact bigint stocks above 2^53, and every unsafe or invalid value refused without a throw", async () => {
        const row = rowOf(await sample("AUTOMATION_SCIENCE_240"), 1);
        expect(check(row, pair(2n ** 60n + 31n, 2n ** 60n + 15n))).toMatchObject({ status: "not_ruled_out", min_starts: "1" });
        expect(check(row, pair(2n ** 60n + 31n, 2n ** 60n + 14n))).toMatchObject({ status: "ruled_out", reason: "no_common_craft_count" });
        for (const bad of [Number.MAX_SAFE_INTEGER + 2, 1.5, -1, Number.NaN, Number.POSITIVE_INFINITY, -1n, "3" as unknown as number]) {
            expect(check(row, pair(bad, 0)), String(bad)).toEqual({ status: "unknown", reasons: ["invalid_proposal_value"] });
        }
        expect(check(row, { "copper-plate": 1 })).toEqual({ status: "unknown", reasons: ["invalid_proposal_value"] });
        expect(check(row, { ...pair(1, 1), "iron-plate": 0 })).toEqual({ status: "unknown", reasons: ["invalid_proposal_value"] });
        expect(check(row, pair(1, 1), { initial_stock: { kind: "known", stocks: pair(0.5, 0) } })).toEqual({ status: "unknown", reasons: ["invalid_proposal_value"] });
        expect(check(row, pair(1, 1), { extra_flows: { kind: "accounted", net: pair(Number.NaN, 0) } })).toEqual({ status: "unknown", reasons: ["invalid_proposal_value"] });
        // a negative accounted flow is a valid integer
        expect(check(row, pair(0, 0), { extra_flows: { kind: "accounted", net: pair(-16, 0) } }).status).toBe("not_ruled_out");
    });

    it("every broken premise a caller names makes the check unknown", async () => {
        const row = rowOf(await sample("AUTOMATION_SCIENCE_240"), 1);
        for (const premise of ["circuit_set_recipe", "circuit_set_stack_size", "circuit_set_filters", "partial_delivery_possible"] as const) {
            expect(check(row, pair(31, 15), { premises_check: { [premise]: true } }), premise).toEqual({ status: "unknown", reasons: ["premise_not_met"] });
        }
        expect(check(row, pair(31, 15), { premises_check: { full_inserter_research: true, circuit_set_recipe: false } }).status).toBe("not_ruled_out");
    });

    it("R3: explicit hand above capacity: a stack inserter at 20 is unknown, and (16, 0) is never ruled out", async () => {
        const config = await sample("AUTOMATION_SCIENCE_240");
        config.inserters[0].stack_size = 20;
        const row = rowOf(config, 1);
        expect(row).toMatchObject({ status: "unknown", reasons: ["explicit_hand_above_capacity"] });
        expect(check(row, pair(16, 0))).toEqual({ status: "unknown", reasons: ["explicit_hand_above_capacity"] });
    });
});

describe("Metallurgic 45 (empty start)", () => {
    it("all four machines await a state, with their fluids excluded", async () => {
        const rows = rowsOf(await sample("METALLURGIC_SCIENCE_45"));
        expect(rows.map(row => [row.machine_id, row.status, excludedOf(row), row.status === "awaiting_state" ? row.lcm_period : null])).toEqual([
            [1, "awaiting_state", ["fluid:sulfuric-acid"], "8"],
            [2, "awaiting_state", ["fluid:sulfuric-acid"], "16"],
            [3, "awaiting_state", ["fluid:molten-copper"], "16"],
            [4, "awaiting_state", ["fluid:molten-iron"], "4"],
        ]);
        const premises = rows.map(row => row.status === "awaiting_state" && row.premises.independent_start_count_per_copy);
        expect(premises).toEqual([false, false, false, false]);
    });

    it("M1 carbon: 178 and 12 are not ruled out; 177, 1 and 13 are indivisible; 90 of 180", async () => {
        const row = rowOf(await sample("METALLURGIC_SCIENCE_45"), 1);
        expect(check(row, { coal: 178 })).toMatchObject({ status: "not_ruled_out", min_starts: "7" });
        expect(check(row, { coal: 12 })).toMatchObject({ status: "not_ruled_out", min_starts: "2" });
        for (const coal of [177, 1, 13]) expect(check(row, { coal })).toMatchObject({ status: "ruled_out", reason: "single_ingredient_indivisible" });
        expect(check(row, { coal: 177 })).toMatchObject({ witness: { item: "coal", delta: "177", gcd: "2", remainder: "1" } });
        expect(enumerate(row, { coal: 179 })).toEqual({ not_ruled_out: 90, ruled_out: 90 });
    });

    it("M2 tungsten carbide: two ore arms; the double drop and the cold frame are not ruled out; 529 of 8,450", async () => {
        const row = rowOf(await sample("METALLURGIC_SCIENCE_45"), 2);
        if (row.status !== "awaiting_state") throw new Error(JSON.stringify(row));
        expect(row.ingredients.find(it => it.item.name === "tungsten-ore")?.feeders.map(it => it.inserter_id)).toEqual([4, 5]);
        const pair = (ore: number, carbon: number) => ({ "tungsten-ore": ore, carbon });
        expect(check(row, pair(86, 59))).toMatchObject({ status: "not_ruled_out", min_starts: "5" });
        expect(check(row, pair(118, 59))).toMatchObject({ status: "not_ruled_out", min_starts: "5" });
        expect(check(row, pair(128, 0))).toMatchObject({ status: "not_ruled_out", min_starts: "0" });
        expect(check(row, pair(85, 59))).toMatchObject({ status: "ruled_out", reason: "single_ingredient_indivisible" });
        expect(check(row, pair(86, 58))).toMatchObject({ status: "ruled_out", reason: "no_common_craft_count" });
        expect(enumerate(row, { "tungsten-ore": 129, carbon: 64 })).toEqual({ not_ruled_out: 529, ruled_out: 8450 - 529 });
    });

    it("M3 metallurgic science: 330 of 5,270", async () => {
        const row = rowOf(await sample("METALLURGIC_SCIENCE_45"), 3);
        const pair = (carbide: number, plate: number) => ({ "tungsten-carbide": carbide, "tungsten-plate": plate });
        expect(check(row, pair(77, 14))).toMatchObject({ status: "not_ruled_out", min_starts: "1" });
        expect(check(row, pair(63, 42))).toMatchObject({ status: "not_ruled_out", min_starts: "11" });
        expect(check(row, pair(13, 14))).toMatchObject({ status: "not_ruled_out", min_starts: "1" });
        expect(check(row, pair(77, 15))).toMatchObject({ status: "ruled_out", reason: "single_ingredient_indivisible" });
        expect(check(row, pair(77, 16))).toMatchObject({ status: "ruled_out", reason: "no_common_craft_count" });
        expect(enumerate(row, { "tungsten-carbide": 84, "tungsten-plate": 61 })).toEqual({ not_ruled_out: 330, ruled_out: 5270 - 330 });
    });

    it("M4 tungsten plate: 0 and 60 are not ruled out, 2 and 62 indivisible; 28 of 112; the product of the four", async () => {
        const rows = rowsOf(await sample("METALLURGIC_SCIENCE_45"));
        const row = rows[3];
        expect(check(row, { "tungsten-ore": 0 }).status).toBe("not_ruled_out");
        expect(check(row, { "tungsten-ore": 60 }).status).toBe("not_ruled_out");
        for (const ore of [2, 62]) expect(check(row, { "tungsten-ore": ore })).toMatchObject({ status: "ruled_out", reason: "single_ingredient_indivisible" });
        expect(enumerate(row, { "tungsten-ore": 111 })).toEqual({ not_ruled_out: 28, ruled_out: 84 });
        const counts = [
            enumerate(rows[0], { coal: 179 }), enumerate(rows[1], { "tungsten-ore": 129, carbon: 64 }),
            enumerate(rows[2], { "tungsten-carbide": 84, "tungsten-plate": 61 }), enumerate(rows[3], { "tungsten-ore": 111 }),
        ];
        expect(counts.reduce((product, it) => product * BigInt(it.not_ruled_out), 1n)).toBe(439_916_400n);
        expect(counts.reduce((product, it) => product * BigInt(it.not_ruled_out + it.ruled_out), 1n)).toBe(897_755_040_000n);
    });
});

describe("Advanced Circuit 230 (tuples keyed by item name)", () => {
    it("M1 and M2 cast cable from fluid only: no_solid_inputs alone, molten copper excluded", async () => {
        const rows = rowsOf(await sample("ADVANCED_CIRCUIT_230"));
        expect(rows.map(row => row.machine_id)).toEqual([1, 2, 3, 4, 5]);
        for (const row of rows.slice(0, 2)) {
            expect(row).toMatchObject({ status: "unknown", reasons: ["no_solid_inputs"] });
            expect(excludedOf(row)).toEqual(["fluid:molten-copper"]);
        }
    });

    it("M3 and M4 advanced circuit: period 8; (20, 2, 18) in 7 starts; 674 of 336,400", async () => {
        const rows = rowsOf(await sample("ADVANCED_CIRCUIT_230"));
        for (const row of [rows[2], rows[3]]) {
            expect(row).toMatchObject({ status: "awaiting_state", lcm_period: "8" });
            if (row.status !== "awaiting_state") return;
            expect(Object.fromEntries(row.ingredients.map(it => [it.item.name, [it.per_craft, it.delivery_modulus]])))
                .toEqual({ "copper-cable": [4, 16], "electronic-circuit": [2, 16], "plastic-bar": [2, 16] });
            expect(check(row, { "plastic-bar": 18, "electronic-circuit": 2, "copper-cable": 20 })).toMatchObject({ status: "not_ruled_out", min_starts: "7", period: "8" });
            expect(check(row, { "copper-cable": 20, "electronic-circuit": 4, "plastic-bar": 18 })).toMatchObject({ status: "ruled_out", reason: "no_common_craft_count" });
        }
        expect(enumerate(rows[2], { "copper-cable": 99, "electronic-circuit": 57, "plastic-bar": 57 })).toEqual({ not_ruled_out: 674, ruled_out: 336_400 - 674 });
    });

    it("R3: witness order: the ingredients fold in item-name order, whatever the recipe's order", async () => {
        const row = rowOf(await sample("ADVANCED_CIRCUIT_230"), 3);
        // copper cable gives N ≡ 3 (mod 4) first; the circuit's N ≡ 6 (mod 8) is the first to conflict with it
        const witness = { accumulated: { residue: "3", modulus: "4" }, conflicting_item: "electronic-circuit", item_congruence: { residue: "6", modulus: "8" }, gcd: "4" };
        expect(check(row, { "copper-cable": 20, "electronic-circuit": 4, "plastic-bar": 18 })).toEqual({
            status: "ruled_out", reason: "no_common_craft_count", witness, premises: row.status === "awaiting_state" ? row.premises : null,
        });
        if (row.status !== "awaiting_state") return;
        // the same rule with its ingredients listed backwards gives the same witness
        const reversed = { ...row, ingredients: [...row.ingredients].reverse() };
        expect(check(reversed, { "plastic-bar": 18, "electronic-circuit": 4, "copper-cable": 20 })).toMatchObject({ witness });
        // and the Metallurgic M2 witness names the ore after carbon (c < t)
        const m2 = rowOf(await sample("METALLURGIC_SCIENCE_45"), 2);
        expect(check(m2, { "tungsten-ore": 86, carbon: 58 })).toMatchObject({
            witness: { accumulated: { residue: "6", modulus: "16" }, conflicting_item: "tungsten-ore", item_congruence: { residue: "5", modulus: "8" }, gcd: "8" },
        });
    });

    it("M5 plastic bar: coal alone with a = 1 can never rule a valid stock out", async () => {
        const row = rowOf(await sample("ADVANCED_CIRCUIT_230"), 5);
        expect(row).toMatchObject({ status: "awaiting_state", lcm_period: "16" });
        expect(excludedOf(row)).toEqual(["fluid:petroleum-gas"]);
        expect(check(row, { coal: 0 })).toMatchObject({ status: "not_ruled_out", min_starts: "0", ingredients: [{ delivery_quanta: "0" }] });
        expect(check(row, { coal: 1 })).toMatchObject({ status: "not_ruled_out", min_starts: "15", ingredients: [{ delivery_quanta: "1" }] });
        expect(enumerate(row, { coal: 200 })).toEqual({ not_ruled_out: 201, ruled_out: 0 });
    });
});

describe("variable deliveries, spoiled hands and relaxations", () => {
    it("two stack inserters at 12 and 16 on tungsten plate: d = gcd = 4, period 1; 4 is not ruled out, 2 is indivisible", () => {
        const row = rowOf(fixture("tungsten-plate", "foundry", [["tungsten-ore", "tungsten-ore"]], [{ belt: 1, stack_size: 12 }, { belt: 1, stack_size: 16 }]), 1);
        expect(row).toMatchObject({ status: "awaiting_state", lcm_period: "1", ingredients: [{ item: item("tungsten-ore"), per_craft: 4, delivery_modulus: 4, delivery_mode: "proven_gcd" }] });
        expect(excludedOf(row)).toEqual(["fluid:molten-iron"]);
        expect(check(row, { "tungsten-ore": 4 })).toMatchObject({ status: "not_ruled_out", min_starts: "0", ingredients: [{ delivery_quanta: "1" }] });
        expect(check(row, { "tungsten-ore": 2 })).toMatchObject({ status: "ruled_out", reason: "single_ingredient_indivisible" });
    });

    it("a fast inserter relaxes its ingredient to 1; the stack-fed one still rules out odd stocks", () => {
        const row = rowOf(fixture("small-electric-pole", "assembling-machine-3", [["wood", "copper-cable"]],
            [{ belt: 1, filters: ["wood"], prototype: "fast-inserter" }, { belt: 1, filters: ["copper-cable"] }]), 1);
        expect(row).toMatchObject({ status: "awaiting_state" });
        if (row.status !== "awaiting_state") return;
        expect(row.ingredients.map(it => [it.item.name, it.delivery_modulus, it.delivery_mode, it.relax_reasons])).toEqual([
            ["wood", 1, "relaxed_variable_delivery", ["non_full_hand_feeder"]], ["copper-cable", 16, "proven_gcd", []],
        ]);
        expect(check(row, { wood: 7, "copper-cable": 3 })).toMatchObject({ status: "ruled_out", reason: "single_ingredient_indivisible", witness: { item: "copper-cable" } });
        expect(check(row, { wood: 7, "copper-cable": 4 }).status).toBe("not_ruled_out");
    });

    it("a stack inserter holding nutrients can drop a spoiled hand of spoilage: the sole ingredient relaxes, so the row is unknown", () => {
        const row = rowOf(fixture("nutrients-from-spoilage", "biochamber", [["spoilage", "nutrients"]],
            [{ belt: 1, filters: ["spoilage"] }, { belt: 1, filters: ["nutrients"] }]), 1);
        expect(row).toEqual({
            status: "unknown", machine_id: 1, recipe: item("nutrients-from-spoilage"), prototype: "biochamber",
            reasons: ["variable_deliveries_unconstrained"], excluded_inputs: [{ item: item("nutrients"), kind: "fuel", reason: "fuel_excluded" }],
        });
    });

    it("a spoil target among two ingredients relaxes alone; the other still rules out odd stocks", () => {
        // synthetic: jelly spoils into wood here, and a feeder carries jelly with the wood
        const row = withData(data => ({ ...data, item_prototype: { ...data.item_prototype, jelly: { ...data.item_prototype.jelly, spoil_result: "wood" } } }),
            () => rowOf(fixture("small-electric-pole", "assembling-machine-3", [["wood", "jelly"], ["copper-cable", "copper-cable"]],
                [{ belt: 1, filters: ["wood", "jelly"] }, { belt: 2 }]), 1));
        expect(row).toMatchObject({ status: "awaiting_state" });
        if (row.status !== "awaiting_state") return;
        expect(row.ingredients.map(it => [it.item.name, it.delivery_modulus, it.relax_reasons])).toEqual([["wood", 1, ["spoiled_hand_feeder"]], ["copper-cable", 16, []]]);
        expect(check(row, { wood: 3, "copper-cable": 5 })).toMatchObject({ status: "ruled_out", reason: "single_ingredient_indivisible" });
        expect(check(row, { wood: 3, "copper-cable": 6 }).status).toBe("not_ruled_out");
    });

    it("R3: the spoil walk is transitive, bounded and safe on a cycle", () => {
        const fed = () => rowOf(fixture("nutrients-from-spoilage", "biochamber", [["spoilage", "nutrients"]],
            [{ belt: 1, filters: ["spoilage"] }, { belt: 1, filters: ["nutrients"] }]), 1);
        // two steps: nutrients → jelly → spoilage; one step alone would not reach spoilage
        const two = withData(data => ({ ...data, item_prototype: { ...data.item_prototype, nutrients: { ...data.item_prototype.nutrients, spoil_result: "jelly" } } }), fed);
        expect(two).toMatchObject({ status: "unknown", reasons: ["variable_deliveries_unconstrained"] });
        // a cycle that never reaches spoilage: nutrients → jelly → nutrients; the walk ends and spoilage keeps its full hands
        const cycle = withData(data => ({ ...data, item_prototype: { ...data.item_prototype,
            nutrients: { ...data.item_prototype.nutrients, spoil_result: "jelly" }, jelly: { ...data.item_prototype.jelly, spoil_result: "nutrients" } } }), fed);
        expect(cycle).toMatchObject({ status: "awaiting_state", lcm_period: "8", ingredients: [{ item: item("spoilage"), delivery_modulus: 16, relax_reasons: [] }] });
        // a chain longer than any bound in the data: the walk stops and relaxes rather than prove a full hand
        const chain = withData(data => {
            const fields = { ...data.item_prototype };
            const items = { ...data.item };
            for (let n = 0; n < 200; n++) {
                items[`chain-${n}`] = { ...data.item.jelly, name: `chain-${n}` } as never;
                fields[`chain-${n}`] = { spoil_result: n === 199 ? "spoilage" : `chain-${n + 1}` };
            }
            fields.nutrients = { ...data.item_prototype.nutrients, spoil_result: "chain-0" };
            return { ...data, item: items, item_prototype: fields };
        }, fed);
        expect(chain).toMatchObject({ status: "unknown", reasons: ["variable_deliveries_unconstrained"] });
    });

    it.each(["COPPER_CABLE_FAST", "IRON_GEAR_WHEEL_BULK", "ELECTRONIC_CIRCUIT_LONG_HANDED"] as const)("%s: every ingredient relaxed is unknown, never a pass", async name => {
        const rows = rowsOf(await sample(name));
        expect(rows.map(row => [row.status, reasonsOf(row)])).toEqual([["unknown", ["variable_deliveries_unconstrained"]]]);
        expect(check(rows[0], { anything: 1 })).toMatchObject({ status: "unknown", reasons: ["variable_deliveries_unconstrained"] });
    });

    it("stack_size 1 gives modulus 1 everywhere: unknown, never a pass", () => {
        const row = rowOf(fixture("iron-gear-wheel", "assembling-machine-3", [["iron-plate", "iron-plate"]], [{ belt: 1, stack_size: 1 }]), 1);
        expect(row).toMatchObject({ status: "unknown", reasons: ["variable_deliveries_unconstrained"] });
    });
});

describe("exclusions: unknown, never a pass", () => {
    it("Electric Furnace 20: no prototype; fluid only; furnaces fed by a drill alone", async () => {
        const rows = rowsOf(await sample("ELECTRIC_FURNACE_20"));
        expect(rows.map(row => [row.machine_id, row.status, reasonsOf(row)])).toEqual([
            [1, "unknown", ["missing_or_unknown_prototype"]],
            [2, "unknown", ["missing_or_unknown_prototype", "no_solid_inputs"]],
            [3, "unknown", ["not_fixed_recipe", "unaccounted_drill_source", "missing_feeder"]],
            [4, "unknown", ["not_fixed_recipe", "unaccounted_drill_source", "missing_feeder"]],
            [5, "unknown", ["not_fixed_recipe", "unaccounted_drill_source", "missing_feeder"]],
        ]);
        expect(excludedOf(rows[1])).toEqual(["fluid:molten-iron"]);
    });

    it("the recycler: not a fixed recipe, and it makes its own ingredient", async () => {
        expect(rowsOf(await sample("IRON_ORE_VOIDER_400_EXACT_SPEED")).map(reasonsOf)).toEqual([["not_fixed_recipe", "self_ingredient"]]);
    });

    it("a drill into a furnace with no inserter: every reason, none masked", async () => {
        expect(rowsOf(await sample("STONE_BRICK_120_DRILL_DIRECT_INSERT")).map(reasonsOf)).toEqual([["not_fixed_recipe", "unaccounted_drill_source", "missing_feeder"]]);
    });

    it("a missing or unknown prototype and an unknown recipe", () => {
        const base = fixture("iron-gear-wheel", "assembling-machine-3", [["iron-plate", "iron-plate"]], [{ belt: 1 }]);
        const machines = (base.machines as Record<string, unknown>[]);
        expect(reasonsOf(rowOf({ ...base, machines: [{ ...machines[0], prototype: undefined }] }, 1))).toEqual(["missing_or_unknown_prototype"]);
        expect(reasonsOf(rowOf({ ...base, machines: [{ ...machines[0], prototype: "no-such-machine" }] }, 1))).toEqual(["missing_or_unknown_prototype"]);
        expect(reasonsOf(rowOf({ ...base, machines: [{ ...machines[0], recipe: item("no-such-recipe") }] }, 1))).toEqual(["unknown_recipe"]);
    });

    it("a machine whose result_target is another machine: unaccounted direct placement", () => {
        const config = fixture("iron-gear-wheel", "assembling-machine-3", [["iron-plate", "iron-plate"]], [{ belt: 1 }]);
        const machines = config.machines as Record<string, unknown>[];
        // a recycler places its results itself: its iron plate goes straight into machine 1
        config.machines = [...machines, { id: 2, recipe: item("iron-gear-wheel-recycling"), prototype: "recycler", crafting_speed: 1, productivity: 0, result_target: { type: "machine", id: 1 } }];
        expect(reasonsOf(rowOf(config, 1))).toEqual(["unaccounted_direct_placement"]);
    });

    it("a burner whose fuel category is a solid ingredient's: fuel overlaps (synthetic chemical burner, wood or solid fuel, coal ingredient)", () => {
        for (const fuel of ["wood", "solid-fuel"]) {
            const row = withData(data => ({ ...data, crafting_machine: { ...data.crafting_machine,
                "test-burner-assembler": { ...data.crafting_machine["assembling-machine-3"], name: "test-burner-assembler",
                    energy_source: { type: "burner", fuel_categories: ["chemical"], fuel_inventory_size: 1 } as never, burner_fuel_categories: ["chemical"] } } }),
            () => rowOf(fixture("grenade", "test-burner-assembler", [["coal", "iron-plate"], [fuel, fuel]],
                [{ belt: 1, filters: ["coal"] }, { belt: 1, filters: ["iron-plate"] }, { belt: 2 }], { fuel: item(fuel) }), 1));
            expect(row, fuel).toMatchObject({ status: "unknown", reasons: ["fuel_overlaps_ingredient"] });
        }
    });

    it("a burner whose fuel shares no category with a solid ingredient: the fuel is excluded and the rule stands", () => {
        const row = rowOf(fixture("iron-gear-wheel", "biochamber", [["iron-plate", "nutrients"]], [{ belt: 1, filters: ["iron-plate"] }, { belt: 1, filters: ["nutrients"] }]), 1);
        expect(row).toMatchObject({ status: "awaiting_state", lcm_period: "8", excluded_inputs: [{ item: item("nutrients"), kind: "fuel", reason: "fuel_excluded" }] });
    });

    it("Agricultural 250: spoiling ingredients; the egg machines also make their egg and take their fuel as an ingredient", async () => {
        const rows = rowsOf(await sample("AGRICULTURAL_SCIENCE_250"));
        expect(rows.map(row => [row.machine_id, reasonsOf(row), excludedOf(row)])).toEqual([
            [1, ["spoiling_ingredient"], ["fuel:nutrients"]],
            [2, ["spoiling_ingredient"], ["fuel:nutrients"]],
            [3, ["fuel_overlaps_ingredient", "spoiling_ingredient", "self_ingredient"], ["fluid:water"]],
            [4, ["fuel_overlaps_ingredient", "spoiling_ingredient", "self_ingredient"], ["fluid:water"]],
            [5, ["spoiling_ingredient"], ["fuel:nutrients"]],
        ]);
    });

    it("Iron Bacteria 380 cultivation: spoiling and self ingredients, nutrients excluded", async () => {
        const rows = rowsOf(await sample("IRON_BACTERIA_380_CULTIVATION"));
        expect(rows.map(row => [reasonsOf(row), excludedOf(row)])).toEqual([
            [["spoiling_ingredient", "self_ingredient"], ["fuel:nutrients"]],
            [["spoiling_ingredient", "self_ingredient"], ["fuel:nutrients"]],
        ]);
    });

    it("a solid ingredient no inserter brings: missing feeder", () => {
        const row = rowOf(fixture("small-electric-pole", "assembling-machine-3", [["wood", "copper-cable"]], [{ belt: 1, filters: ["copper-cable"] }]), 1);
        expect(reasonsOf(row)).toEqual(["missing_feeder"]);
    });

    it("a burner inserter or an unknown prototype cannot vouch for its hand", () => {
        for (const prototype of ["burner-inserter", "no-such-inserter"]) {
            const row = rowOf(fixture("iron-gear-wheel", "assembling-machine-3", [["iron-plate", "iron-plate"]], [{ belt: 1, prototype }]), 1);
            expect(reasonsOf(row), prototype).toEqual(["unverified_feeder_hand"]);
        }
    });

    it("research the build states that disagrees with the hands; full-hand rows keep the research premise either way", async () => {
        const research = structuredClone((await sample("ELECTROMAGNETIC_SCIENCE_480")).research!);
        const gear = (stack_size: number | undefined, bonus: number) => ({
            ...fixture("iron-gear-wheel", "assembling-machine-3", [["iron-plate", "iron-plate"]], [{ belt: 1, ...(stack_size !== undefined && { stack_size }) }]),
            research: { ...research, bonuses: { ...research.bonuses, bulk_inserter_capacity_bonus: bonus } },
        });
        // omitted stack_size and a stated bonus other than the data's 11
        expect(reasonsOf(rowOf(gear(undefined, 7), 1))).toEqual(["conflicting_research_hand_size"]);
        // explicit 16 with a stated capacity of 1 + 4 + 7 = 12
        expect(reasonsOf(rowOf(gear(16, 7), 1))).toEqual(["conflicting_research_hand_size"]);
        // explicit 12 within the stated 12, and omitted with the data's 11: both rules stand on the research premise
        for (const row of [rowOf(gear(12, 7), 1), rowOf(gear(undefined, 11), 1)]) {
            expect(row).toMatchObject({ status: "awaiting_state", premises: { assumes_full_inserter_research: true } });
            expect(check(row, { "iron-plate": 0 }, { premises_check: { full_inserter_research: false } })).toEqual({ status: "unknown", reasons: ["premise_not_met"] });
        }
    });

    it("an injected error is an internal_error row with its message, never a throw; the check's too", async () => {
        const config = await sample("METALLURGIC_SCIENCE_45");
        const result = derive(config, { machine: id => { if (id === 2) throw new Error("injected"); } });
        if (result.status !== "computed") throw new Error(JSON.stringify(result));
        expect(result.machines.map(row => [row.status, reasonsOf(row)])).toEqual([
            ["awaiting_state", []], ["unknown", ["internal_error"]], ["awaiting_state", []], ["awaiting_state", []],
        ]);
        expect(result.machines[1]).toMatchObject({ error: "injected" });
        const row = result.machines[0];
        for (const step of ["validate", "solve", "self_check"] as const) {
            const outcome = noTicks(() => checkSolidInputConservation(row, { proposed_stocks: { coal: 178 }, initial_stock: empty, extra_flows: none },
                { check: at => { if (at === step) throw new Error(`injected at ${at}`); } }));
            expect(outcome, step).toEqual({ status: "unknown", reasons: ["internal_error"], error: `injected at ${step}` });
        }
    });

    it("the check of an unknown row keeps every reason; of a whole preflight it takes the machine named", async () => {
        const rows = rowsOf(await sample("AGRICULTURAL_SCIENCE_250"));
        expect(check(rows[2], {})).toEqual({ status: "unknown", reasons: ["fuel_overlaps_ingredient", "spoiling_ingredient", "self_ingredient"] });
        const whole = derive(await sample("METALLURGIC_SCIENCE_45"));
        expect(check(whole, { coal: 178 }, { machine_id: 1 })).toMatchObject({ status: "not_ruled_out", min_starts: "7" });
        expect(check(whole, { coal: 178 }, { machine_id: 9 })).toEqual({ status: "unknown", reasons: ["machine_not_found"] });
        expect(check(whole, { coal: 178 })).toEqual({ status: "unknown", reasons: ["machine_not_found"] });
    });

    it("the rows say no pass, supported or reachable; every unknown reason is a defined one", async () => {
        let count = 0;
        for (const name of ["AUTOMATION_SCIENCE_240", "METALLURGIC_SCIENCE_45", "ADVANCED_CIRCUIT_230", "AGRICULTURAL_SCIENCE_250", "ELECTRIC_FURNACE_20"] as const) {
            for (const row of rowsOf(await sample(name))) {
                count++;
                expect(["awaiting_state", "unknown"]).toContain(row.status);
                for (const reason of reasonsOf(row)) expect(SOLID_INPUT_EXCLUSION_REASONS).toContain(reason);
                if (row.status === "unknown") expect(row.reasons.length).toBeGreaterThan(0);
            }
        }
        expect(count).toBe(1 + 4 + 5 + 5 + 5);
    });
});

describe("R3: relax_reasons on every ingredient", () => {
    it("empty for a proven full hand; non_full_hand_feeder and spoiled_hand_feeder together where both apply", () => {
        // a fast inserter and a stack inserter holding nutrients both bring spoilage: both reasons, in that order
        const row = withData(data => data, () => rowOf(fixture("biosulfur", "biochamber", [["spoilage", "nutrients"], ["bioflux", "bioflux"]],
            [{ belt: 1, filters: ["spoilage"], prototype: "fast-inserter" }, { belt: 1, filters: ["nutrients"] }, { belt: 2 }]), 1));
        // bioflux spoils, so the row is unknown; the spoilage reasons are read from a row without that ingredient below
        expect(reasonsOf(row)).toContain("spoiling_ingredient");
        const pole = rowOf(fixture("small-electric-pole", "assembling-machine-3", [["wood", "copper-cable"]],
            [{ belt: 1, filters: ["wood"], prototype: "fast-inserter" }, { belt: 1, filters: ["copper-cable"] }]), 1);
        if (pole.status !== "awaiting_state") throw new Error(JSON.stringify(pole));
        expect(pole.ingredients.map(it => it.relax_reasons)).toEqual([["non_full_hand_feeder"], []]);
        const both = withData(data => ({ ...data, item_prototype: { ...data.item_prototype, jelly: { ...data.item_prototype.jelly, spoil_result: "wood" } } }),
            () => rowOf(fixture("small-electric-pole", "assembling-machine-3", [["wood", "jelly"], ["copper-cable", "copper-cable"]],
                [{ belt: 1, filters: ["wood"], prototype: "fast-inserter" }, { belt: 1, filters: ["jelly"] }, { belt: 2 }]), 1));
        if (both.status !== "awaiting_state") throw new Error(JSON.stringify(both));
        expect(both.ingredients.map(it => [it.item.name, it.delivery_mode, it.relax_reasons])).toEqual([
            ["wood", "relaxed_variable_delivery", ["non_full_hand_feeder", "spoiled_hand_feeder"]], ["copper-cable", "proven_gcd", []],
        ]);
    });
});

describe("R3: no_solid_inputs takes priority over variable_deliveries_unconstrained", () => {
    it("a fluid-only recipe fed by a fast inserter of nothing solid names no_solid_inputs alone", () => {
        const row = rowOf(fixture("casting-copper-cable", "foundry", [["copper-plate", "copper-plate"]], [{ belt: 1, prototype: "fast-inserter" }]), 1);
        expect(reasonsOf(row)).toEqual(["no_solid_inputs"]);
        const cast = rowOf(fixture("casting-copper-cable", "foundry", [], []), 1);
        expect(reasonsOf(cast)).toEqual(["no_solid_inputs"]);
    });
});

describe("through the preflight (CEB-1)", () => {
    const preflight = (given: unknown) => noTicks(() => preflightOf(deepFreeze(structuredClone(given)))) as ReturnType<typeof preflightOf> & { solid_input_conservation?: SolidInputConservationPreflight };

    it("a build CEB-1 reads to the end carries the rows of solidInputConservationOf, once", async () => {
        const config = await sample("AUTOMATION_SCIENCE_240");
        const result = preflight(config);
        // the preflight derives from its own stripped copy; the function strips the outside supply itself
        expect(result.solid_input_conservation).toEqual(derive(config));
        expect(result.solid_input_conservation).toEqual(derive(withoutOutsideSupply(ConfigSchema.parse(config) as Config)));
    });

    it("planner_refusal: Automation 240 at 3000/s is not computed, and CEB-1's refusal is unchanged", async () => {
        const config = await sample("AUTOMATION_SCIENCE_240");
        config.setpoint.items_per_second = 3000;
        const result = preflight(config);
        expect(result.status).toBe("planner_refusal");
        expect(result.solid_input_conservation).toEqual({ status: "not_computed", reason: "planner_refusal" });
        if (result.status !== "planner_refusal") return;
        let thrown: unknown;
        try { assertFeasible(withoutOutsideSupply(ConfigSchema.parse(config) as Config)); } catch (error) { thrown = error; }
        if (!(thrown instanceof FeasibilityError)) throw new Error("the generation path did not refuse");
        expect(result.refusal.issues).toEqual(JSON.parse(JSON.stringify(thrown.issues)));
        expect(result.refusal.message).toBe(thrown.message);
        expect(result.refusal.rules).toEqual(["C1", "C2", "C2", "C3", "C4"]);
        expect(Object.keys(result).sort()).toEqual(["in_flight_inventory_bound", "refusal", "solid_input_conservation", "status", "terminal_coverage"]);
    });

    it("guard_failure: CEB-1's guard_failed (the inserter coverage guard) is not computed", async () => {
        const config = await sample("IRON_BACTERIA_380_CULTIVATION");
        const parsed = ConfigSchema.parse(config) as Config;
        const arm = parsed.inserters.find(it => it.id === 10)!;
        arm.filters = [parsed.belts[0].lanes[0].ingredient!];
        arm.filter_mode = "blacklist";
        const result = preflight(parsed);
        expect(result).toMatchObject({ status: "unknown", reason: "guard_failed", guard: "inserter_coverage" });
        expect(result.solid_input_conservation).toEqual({ status: "not_computed", reason: "guard_failure" });
    });

    it("null_graph: CEB-1's planner_graph_unavailable is not computed (a machine of an unknown recipe)", async () => {
        const result = preflight(await nullGraph());
        expect(result).toMatchObject({ status: "unknown", reason: "planner_graph_unavailable" });
        expect(result.solid_input_conservation).toEqual({ status: "not_computed", reason: "null_graph" });
    });

    it("parse_failure and an early internal error are not computed under their own names", async () => {
        const parsed = preflight({});
        expect(parsed).toMatchObject({ status: "unknown", reason: "parse_failed" });
        expect(parsed.solid_input_conservation).toEqual({ status: "not_computed", reason: "parse_failure" });
        const graphless = deepFreeze(await nullGraph());
        const early = noTicks(() => preflightOf(graphless, undefined, { at: step => { if (step === "guards") throw new Error("injected"); } })) as ReturnType<typeof preflightOf> & { solid_input_conservation?: SolidInputConservationPreflight };
        expect(early).toMatchObject({ status: "unknown", reason: "internal_error" });
        expect(early.solid_input_conservation).toEqual({ status: "not_computed", reason: "internal_error" });
    });

    it("an error of CEB-1 after the rows were made keeps them", async () => {
        const config = await sample("METALLURGIC_SCIENCE_45");
        const late = noTicks(() => preflightOf(deepFreeze(structuredClone(config)), undefined, { at: step => { if (step === "terminals") throw new Error("injected"); } })) as ReturnType<typeof preflightOf> & { solid_input_conservation?: SolidInputConservationPreflight };
        expect(late).toMatchObject({ status: "unknown", reason: "internal_error", step: "terminals" });
        expect(late.solid_input_conservation).toEqual(derive(config));
    });

    it("passing a not-computed preflight to the check gives its reason back", () => {
        for (const reason of ["planner_refusal", "guard_failure", "null_graph", "parse_failure", "internal_error"] as const) {
            expect(check({ status: "not_computed", reason }, { coal: 1 }, { machine_id: 1 })).toEqual({ status: "unknown", reasons: [reason] });
        }
    });
});

/** A build CEB-1's guards pass but whose planner graph cannot be built (`graphOf` null): its one machine's recipe is unknown */
async function nullGraph(): Promise<Config> {
    const config = await sample("IRON_GEAR_WHEEL_BULK");
    config.machines[0].recipe = recipeRef("no-such-recipe");
    return config;
}
