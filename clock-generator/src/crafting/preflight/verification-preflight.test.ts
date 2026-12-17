// The verification preflight (CEB-1, shadow mode). Ported from the research suites by behaviour: Sherlock's 18 tests
// (2026-12-constraint-engine/feasibility/verify.cjs, named S1 to S18; S17, the receipt, is in tests/preflight/, the external
// comparison tool's) and Watson's groups of edges.cjs (named W:; stopped, absent run and stale proof are in tests/preflight/).
// Every preflight here runs on a deep-frozen config, with every native run refused and the tick ledger open, and the
// config's canonical hash is the same after.
import { createHash } from "crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfigFromFile } from "../../config/loader";
import { ConfigPaths } from "../../config/config-paths";
import { ConfigSchema, type Config } from "../../config/schema";
import { FeasibilityError } from "../../config/errors";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { outputLineOf } from "../../entities/belt/join/output-line";
import { checkedLanesOf } from "../checked-lanes";
import { assertFeasible } from "../feasibility/assert-feasible";
import { installRunBackend } from "../plan/run-backend";
import { beginTickLoop, withTickLedger, type TickLedgerCount } from "../tick-ledger";
import { variantJobs } from "../../../tests/game/builds/variant-jobs";
import { CURRENT_CHECKER_CAPABILITIES, laneRequirementsOf, laneRowsOf, PREFLIGHT_EXPANSION_LIMIT, preflightOf, terminalRanOnGraph,
    type CheckerCapabilities, type PreflightResult, type PreflightSeams } from "./verification-preflight";
import { solidInputConservationOf } from "./solid-input-conservation";
import { inFlightInventoryBoundOf } from "./in-flight-inventory-bound";

type Lanes = Extract<PreflightResult, { lanes: unknown }>;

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
    // any run of the simulator is refused and counted: the preflight makes none
    const refuse = (): never => { native_runs++; throw new Error("the preflight makes no run"); };
    installRunBackend({ core: { run: refuse, batch: refuse } });
});
afterAll(() => installRunBackend(undefined));

/** The preflight of a config as submitted, and of its normalized copy, both deep-frozen; the hashes, ticks and runs checked */
function preflight(given: unknown, capabilities: CheckerCapabilities = CURRENT_CHECKER_CAPABILITIES, seams: PreflightSeams = {}): PreflightResult {
    const submitted = deepFreeze(structuredClone(given));
    const before = hashOf(submitted);
    const runs = native_runs;
    let ledger: TickLedgerCount | undefined;
    const result = withTickLedger(count => { ledger = count; }, () => preflightOf(submitted, capabilities, seams), { read_shadows: false });
    expect(ledger?.rows).toEqual([]);
    expect(native_runs).toBe(runs);
    expect(hashOf(submitted)).toBe(before);
    const parsed = ConfigSchema.safeParse(submitted);
    if (parsed.success && Object.keys(seams).length === 0) {
        const normalized = deepFreeze(parsed.data);
        const normalized_before = hashOf(normalized);
        expect(preflightOf(normalized, capabilities)).toEqual(result);
        expect(hashOf(normalized)).toBe(normalized_before);
    }
    return result;
}
function lanesOf(result: PreflightResult): Lanes {
    if (!("lanes" in result)) throw new Error(`no lanes: ${JSON.stringify(result)}`);
    return result;
}
const key = (row: { belt_id: number; lane: number }) => `${row.belt_id}/${row.lane}`;
const codes = (row: { requirements: readonly { code: string }[] }) => row.requirements.map(requirement => requirement.code);
const sample = async (name: keyof typeof ConfigPaths): Promise<Config> => structuredClone(await loadConfigFromFile(ConfigPaths[name])) as Config;
const variant = async (name: string): Promise<Config> => structuredClone(await variantJobs().find(job => job.name === name)!.config()) as Config;
/** Automation 120 foundries as it was before the sample stated belt 1 per copy (#1196): the build drops onto belt 1 and the
 * checker judges it as shared, so both lanes are build-fed */
const buildFedAutomation120 = async (): Promise<Config> => {
    const config = await sample("AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER");
    for (const lane of config.belts.find(belt => belt.id === 1)!.lanes) delete (lane as { sharing?: string }).sharing;
    return config;
};
/** A config as it was before the sample stated shared-lane taker positions: array order decides within-copy order */
const withoutPositions = (config: Config): Config => {
    for (const arm of config.inserters) delete (arm as { position?: unknown }).position;
    return config;
};
/** Synthetic path positions on every belt taker: metamorphic geometry for the tests, never an estimate of a build */
function paths(config: Config): Config {
    for (const [n, arm] of config.inserters.entries()) {
        if (arm.source.type !== "belt") continue;
        const two = config.belts.find(belt => belt.id === arm.source.id)!.lanes.length === 2;
        (arm.source as { path_position?: Record<string, number> }).path_position = { "1": 1.5 + n * 3, ...(two && { "2": 2 + n * 3 }) };
    }
    return config;
}

it("the calibration: a 17-tick loop outside the preflight is counted by the same ledger", () => {
    let count: TickLedgerCount | undefined;
    withTickLedger(sink => { count = sink; }, () => beginTickLoop("simulate_step", () => 17)?.close(), { read_shadows: false });
    expect(count?.rows.map(row => row.ticks)).toEqual([17]);
});

describe("planner refusal", () => {
    it("S1 an existing planner refusal outranks coverage", async () => {
        const config = await sample("IRON_GEAR_WHEEL_BULK");
        config.setpoint.items_per_second = 100000;
        const result = preflight(config);
        expect(result.status).toBe("planner_refusal");
        if (result.status !== "planner_refusal") return;
        expect(result.refusal.rules.some(rule => /^C[1-7]$/.test(rule))).toBe(true);
        expect("lanes" in result).toBe(false);
    });

    // an S2 refusal names the chest the shared hand fills: the preflight keeps the chest context, so its text is the generation's
    it("a shared-hand refusal (feasibility rule S2) keeps its chests and its text word for word", () => {
        const config = {
            setpoint: { item: { name: "electronic-circuit", quality: "normal" }, items_per_second: 0.1, copies: 1 },
            machines: [{ id: 1, recipe: { name: "processing-unit-recycling", quality: "normal" }, prototype: "recycler", crafting_speed: 1,
                productivity: 0, result_target: { type: "chest", id: 14 } }],
            belts: [],
            chests: [
                { id: 11, type: "infinity-chest", item_filter: [{ item_name: { name: "processing-unit", quality: "normal" }, request_count: 100 }], remove_unfiltered_items: true },
                { id: 14, type: "cargo-wagon" },
                { id: 15, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true },
            ],
            inserters: [
                { id: 2, source: { type: "chest", id: 11 }, sink: { type: "machine", id: 1 }, prototype: "stack-inserter" },
                { id: 7, source: { type: "chest", id: 14 }, sink: { type: "chest", id: 15 }, prototype: "stack-inserter",
                    filters: [{ name: "electronic-circuit", quality: "normal" }, { name: "advanced-circuit", quality: "normal" }] },
            ],
        };
        const result = preflight(config);
        if (result.status !== "planner_refusal") throw new Error(JSON.stringify(result));
        expect(result.refusal.rules).toEqual(["S2"]);
        expect(result.refusal.shared_hand_chests.map(chest => chest.id)).toContain(14);
        let thrown: unknown;
        try { assertFeasible(withoutOutsideSupply(ConfigSchema.parse(config) as Config)); } catch (error) { thrown = error; }
        if (!(thrown instanceof FeasibilityError)) throw new Error("the generation path did not refuse");
        // the chests make the text: "the cargo wagon", where without them it would be "chest 14"
        expect(result.refusal.problems).toEqual(thrown.problems);
        expect(result.refusal.message).toBe(thrown.message);
        expect(result.refusal.message).toContain("out of the cargo wagon");
        expect(new FeasibilityError([...result.refusal.issues], null).message).not.toBe(thrown.message);
    });

    // Watson's MF-2 check: the planner refuses the build it sees, without the outside supply
    it.each([["AUTOMATION_SCIENCE_240", 3000], ["ELECTROMAGNETIC_SCIENCE_480", 1000]] as const)(
        "%s at %d/s: the refusal is the generation path's, every issue in order and its text word for word", async (name, rate) => {
            const config = await sample(name);
            config.setpoint.items_per_second = rate;
            const result = preflight(config);
            if (result.status !== "planner_refusal") throw new Error(JSON.stringify(result));
            // the generation path: assertTheRunChecks on the build without its outside supply
            let thrown: unknown;
            try { assertFeasible(withoutOutsideSupply(ConfigSchema.parse(config) as Config)); } catch (error) { thrown = error; }
            if (!(thrown instanceof FeasibilityError)) throw new Error("the generation path did not refuse");
            expect(result.refusal.issues).toEqual(JSON.parse(JSON.stringify(thrown.issues)));
            expect(result.refusal.message).toBe(thrown.message);
            expect(result.refusal.problems).toEqual(thrown.problems);
            // the submitted graph, outside supply kept, gives another list: the preflight does not read it
            let submitted: unknown;
            try { assertFeasible(ConfigSchema.parse(config) as Config); } catch (error) { submitted = error; }
            const rules = (error: unknown) => error instanceof FeasibilityError ? error.issues.map(issue => issue.rule) : [];
            expect(rules(submitted)).not.toEqual(result.refusal.rules);
            if (name === "AUTOMATION_SCIENCE_240") {
                expect(rules(submitted)).toEqual(["C1", "C3", "C4"]);
                expect(result.refusal.rules).toEqual(["C1", "C2", "C2", "C3", "C4"]);
            } else {
                expect(result.refusal.issues).toHaveLength(8);
                expect(rules(submitted)).toHaveLength(2);
            }
            // plain data: the worker posts it as it is
            expect(structuredClone(result)).toEqual(result);
        });

    it("S2 invalid input has no proof: a parse failure is unknown with its error", () => {
        const result = preflight({});
        expect(result).toMatchObject({ status: "unknown", reason: "parse_failed", step: "parse", error: { name: "ZodError" } });
    });

    it("an earlier guard's refusal is its own unknown, never a planner refusal", async () => {
        const config = await sample("IRON_GEAR_WHEEL_BULK");
        // an inserter that takes an ingredient no belt or machine gives: the coverage guard refuses
        config.machines = [];
        const result = preflight(config);
        expect(result.status).toBe("unknown");
        if (!("reason" in result)) throw new Error(JSON.stringify(result));
        expect(["guard_failed", "planner_graph_unavailable"]).toContain(result.reason);
        if (result.reason === "guard_failed") expect(result.guard).toBeDefined();
    });

    it("a planner graph that cannot be built (graphOf null) is its own unknown, after the guards pass", async () => {
        const config = await sample("IRON_GEAR_WHEEL_BULK");
        const steps: string[] = [];
        // the seam stands in for `graphOf`, which returns null where the planner's facts or graph cannot be built
        const result = preflight(config, CURRENT_CHECKER_CAPABILITIES, { at: step => steps.push(step), graphOf: () => null });
        // CEB-3's, CEB-5's, and CEB-2's rows are not computed on a null graph, under their own names
        expect(result).toEqual({ status: "unknown", reason: "planner_graph_unavailable", step: "planner",
            solid_input_conservation: { status: "not_computed", reason: "null_graph" },
            in_flight_inventory_bound: { status: "not_computed", reason: "null_graph" },
            terminal_coverage: { status: "not_computed", reason: "null_graph" } });
        expect(steps).toEqual(["parse", "guards", "planner"]);
    });
});

describe("injected failure", () => {
    it("S3 a failed lane calculation cannot become a proof: unknown at its step, the error kept", async () => {
        const config = await sample("IRON_BACTERIA_380_CULTIVATION");
        for (const step of ["lanes", "rates", "scopes", "terminals"] as const) {
            const result = preflight(config, CURRENT_CHECKER_CAPABILITIES, { at: at => { if (at === step) throw new Error(`forced ${step}`); } });
            // CEB-3's and CEB-5's rows are made before the lanes; CEB-2 runs after terminals so a failure here leaves it not_computed
            const { solid_input_conservation, in_flight_inventory_bound, terminal_coverage, ...reading } = result;
            expect(reading).toEqual({ status: "unknown", reason: "internal_error", step, error: { name: "Error", message: `forced ${step}` } });
            expect(solid_input_conservation).toEqual(solidInputConservationOf(withoutOutsideSupply(ConfigSchema.parse(config) as Config)));
            expect(in_flight_inventory_bound).toEqual(inFlightInventoryBoundOf(withoutOutsideSupply(ConfigSchema.parse(config) as Config)));
            expect(terminal_coverage).toEqual({ status: "not_computed", reason: "internal_error" });
        }
    });
});

describe("complete and incomplete paths, mixed coordinate systems", () => {
    it("S4 complete path evidence survives the absence of map coordinates (outside supply)", async () => {
        const config = await sample("ELECTROMAGNETIC_SCIENCE_480");
        for (const arm of config.inserters) if (arm.source.type === "belt") delete (arm as { position?: unknown }).position;
        const result = lanesOf(preflight(config));
        expect(result.lanes).toHaveLength(4);
        expect(result.lanes.every(lane => lane.basis === "walked_or_stated_path" && lane.needs.length === 0)).toBe(true);
        expect(result.outside_supply_ids).toHaveLength(8);
        expect(result.lanes.every(lane => lane.outside_feeder_ids.every(id => result.outside_supply_ids.includes(id)))).toBe(true);
        expect(result.lanes.every(lane => lane.belt_dropper_ids.length === 0)).toBe(true);
    });

    it("S5 path evidence is per lane and per arm", async () => {
        const config = paths(await sample("IRON_BACTERIA_380_CULTIVATION"));
        delete (config.inserters.find(arm => arm.id === 10)!.source as { path_position?: Record<string, number> }).path_position!["2"];
        const [one, two] = lanesOf(preflight(config)).lanes;
        expect(codes(one)).toEqual(["awaiting_judgement"]);
        expect(two.missing_path_ids).toEqual([10]);
        expect(two.requirements[0]).toMatchObject({ class: "needs_input", code: "taker_spacing_unknown" });
    });

    it("S6 map evidence can resolve missing path evidence", async () => {
        const config = await sample("IRON_BACTERIA_380_CULTIVATION");
        for (const arm of config.inserters) if (arm.source.type === "belt") arm.position = { x: arm.id! * 5 + 0.5, y: 0.5 };
        const result = lanesOf(preflight(config));
        expect(result.lanes).toHaveLength(2);
        expect(result.lanes.every(lane => lane.basis === "map" && codes(lane).join() === "awaiting_judgement")).toBe(true);
        expect(result.status).toBe("defer_to_judge");
    });

    it("S7 each arm having some coordinate is insufficient when the systems differ", async () => {
        const config = await sample("IRON_BACTERIA_380_CULTIVATION");
        config.inserters.find(arm => arm.id === 9)!.position = { x: 5, y: 1 };
        (config.inserters.find(arm => arm.id === 10)!.source as { path_position?: Record<string, number> }).path_position = { "1": 1.5, "2": 1.5 };
        const result = lanesOf(preflight(config));
        expect(result.lanes).toHaveLength(2);
        for (const lane of result.lanes) {
            expect(lane.requirements[0]).toMatchObject({ class: "needs_input", code: "taker_spacing_unknown" });
            expect(lane.missing_map_ids).toEqual([10]);
            expect(lane.missing_path_ids).toEqual([9]);
        }
        expect(result.status).toBe("verification_gap");
    });
});

describe("a masked second requirement", () => {
    it("S8 adding spacing exposes the second requirement of Rocket Fuel 3/1, which the first never hides", async () => {
        const before = lanesOf(preflight(await sample("ROCKET_FUEL_60")));
        const after = lanesOf(preflight(paths(await sample("ROCKET_FUEL_60"))));
        const lane = before.lanes.find(row => key(row) === "3/1")!;
        expect(lane.needs).toEqual(["taker_spacing", "build_fed_flow"]);
        expect(lane.requirements).toEqual([
            expect.objectContaining({ class: "needs_input", code: "taker_spacing_unknown" }),
            expect.objectContaining({ class: "unsupported", code: "build_drops_onto_belt", flow: "build_fed_flow", for: "TCK" }),
        ]);
        expect(before.obligations.find(row => key(row) === "3/1")!.structural_gap).toBe(true);
        expect(after.lanes.filter(row => row.requirements.some(r => r.class !== "unknown")).map(row => [key(row), codes(row)]))
            .toEqual([["3/1", ["build_drops_onto_belt"]]]);
        expect(after.status).toBe("verification_gap");
    });

    it("scopesOf reads every requirement: Rocket Fuel 3/1 under unplaced_takers keeps build_drops_onto_belt in its scope checks", async () => {
        const config = await sample("ROCKET_FUEL_60");
        const checksOf = (result: Lanes) => result.scopes.flatMap(scope => "checks" in scope ? scope.checks : [])
            .filter(check => key(check) === "3/1");
        const today = checksOf(lanesOf(preflight(config)));
        const capable = lanesOf(preflight(config, { build_fed_lanes: false, unplaced_takers: true }));
        expect(codes(capable.lanes.find(row => key(row) === "3/1")!)).toEqual(["awaiting_judgement", "build_drops_onto_belt"]);
        const checks = checksOf(capable);
        expect(checks.length).toBe(today.length);
        // where today's checker reads the spacing need first, a checker that places takers still meets the build-fed flow
        const read = today.flatMap((check, index) => check.status === "needs_input" ? [checks[index]] : []);
        expect(read.length).toBeGreaterThan(0);
        for (const check of read) {
            expect(check).toMatchObject({ status: "unsupported", why: "build_drops_onto_belt" });
            expect(codes(check)).toEqual(["awaiting_judgement", "build_drops_onto_belt"]);
        }
    });

    it("S9 unknown graph participation and mismatched model inputs stay unresolved; a capable checker waits instead", async () => {
        const config = ConfigSchema.parse(await buildFedAutomation120()) as Config;
        const result = lanesOf(preflight(config));
        const { requirements: _requirements, ...lane } = result.lanes[0];
        expect(codes(result.lanes[0])).toEqual(["build_drops_onto_belt"]);
        const of = (row: typeof lane, c: Config, dropped: boolean, capabilities = CURRENT_CHECKER_CAPABILITIES) =>
            laneRequirementsOf(row, c, dropped, capabilities).map(r => `${r.class}:${r.code}`);
        for (const field of ["output_lines", "output_belt"] as const) {
            expect(of(lane, { ...config, [field]: {} } as Config, true)).toEqual(["unknown:unresolved_lane"]);
        }
        expect(of({ ...lane, modelled_shared: true }, config, true)).toEqual(["unknown:unresolved_lane"]);
        expect(of(lane, config, false)).toEqual(["unknown:unresolved_lane"]);
        expect(of(lane, config, true, { build_fed_lanes: true, unplaced_takers: false })).toEqual(["unknown:awaiting_judgement"]);
    });
});

describe("filters and outside supply", () => {
    it("S10 filter matching respects blacklist, item and quality; the coverage guard still governs the edited build", async () => {
        const config = ConfigSchema.parse(await sample("IRON_BACTERIA_380_CULTIVATION")) as Config;
        const arm = config.inserters.find(it => it.id === 10)!;
        arm.filters = [config.belts[0].lanes[0].ingredient!];
        arm.filter_mode = "blacklist";
        expect(laneRowsOf(deepFreeze(structuredClone(config))).lanes.map(key)).toEqual(["1/2"]);
        expect(preflight(config)).toMatchObject({ status: "unknown", reason: "guard_failed", guard: "inserter_coverage" });
        arm.filters = [{ ...arm.filters[0], quality: "legendary" }];
        expect(laneRowsOf(deepFreeze(structuredClone(config))).lanes.map(key)).toEqual(["1/1", "1/2"]);
        expect(lanesOf(preflight(config)).lanes.map(key)).toEqual(["1/1", "1/2"]);
    });

    it("S11 outside feeders stay separate from the build's droppers", async () => {
        const result = lanesOf(preflight(await sample("AUTOMATION_SCIENCE_240")));
        expect(result.lanes.flatMap(lane => lane.outside_feeder_ids).sort((a, b) => a - b)).toEqual([3, 4, 5, 6]);
        expect(result.lanes.every(lane => lane.belt_dropper_ids.length === 0)).toBe(true);
    });

    it("S12 no lane waiver for unrelated missing evidence", async () => {
        for (const name of ["UTILITY_SCIENCE_320_METERED_TAKERS", "UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN", "ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED"] as const) {
            expect(preflight(await sample(name)).status).toBe("defer_to_judge");
        }
    });
});

describe("reversed takers", () => {
    const assumed = [["config", "INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK"], ["config", "UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN"],
        ["variants", "INSERTER_CRAFTING_220_PART_COPY_INFINITE_ENDS"], ["variants", "INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK_BACKED_UP"]] as const;
    const load = async (group: string, name: string) => withoutPositions(await (group === "config" ? sample(name as keyof typeof ConfigPaths) : variant(name)));
    const reversed = (config: Config): Config => ({ ...config, inserters: config.inserters.map((arm, i) => ({ ...arm, id: arm.id ?? i + 1 })).reverse() });

    it("S13 W:reorder reversing the input order reverses the model order on 16 lanes of 4 jobs; only Utility 480's part copy changes members", async () => {
        const results: { job: string; lane: string; changed: boolean }[] = [];
        for (const [group, name] of assumed) {
            const config = await load(group, name);
            const before = lanesOf(preflight(config)), after = lanesOf(preflight(reversed(config)));
            for (const lane of before.lanes.filter(row => codes(row)[0] === "within_copy_order_assumed")) {
                expect(lane.assumptions).toContain("within_copy_order_assumed");
                const scopes = (r: Lanes) => r.scopes.flatMap(s => "checks" in s ? [s] : []);
                const ids = (r: Lanes, copy: number) => scopes(r).find(s => s.copy === copy)!.checks.find(c => key(c) === key(lane))!.taker_ids;
                expect(after.obligations.find(o => key(o) === key(lane))!.takers).toEqual(before.obligations.find(o => key(o) === key(lane))!.takers);
                expect(ids(after, 1)).toEqual([...ids(before, 1)!].reverse());
                const part = scopes(before).find(s => s.partial)?.copy;
                const sorted = (x: readonly number[] | null | undefined) => x == null ? x : [...x].sort((a, b) => a - b);
                const changed = part !== undefined && JSON.stringify(sorted(ids(before, part))) !== JSON.stringify(sorted(ids(after, part)));
                expect(changed).toBe(name === "UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN");
                results.push({ job: name, lane: key(lane), changed });
            }
        }
        expect(results).toHaveLength(16);
        expect(results.filter(r => r.changed)).toHaveLength(4);
    });

    it("Utility 480 copy 4: belt 1 goes from 1, 14 to 16, 28 and belt 2 from 2, 15 to 17, 29", async () => {
        const config = withoutPositions(await sample("UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN"));
        const copy4 = (r: Lanes, lane: string) => r.scopes.flatMap(s => "checks" in s && s.copy === 4 ? s.checks : []).find(c => key(c) === lane)!.taker_ids;
        const before = lanesOf(preflight(config)), after = lanesOf(preflight(reversed(config)));
        for (const lane of ["1/1", "1/2"]) {
            expect(copy4(before, lane)).toEqual([1, 14]);
            expect([...copy4(after, lane)!].sort((a, b) => a - b)).toEqual([16, 28]);
        }
        for (const lane of ["2/1", "2/2"]) {
            expect(copy4(before, lane)).toEqual([2, 15]);
            expect([...copy4(after, lane)!].sort((a, b) => a - b)).toEqual([17, 29]);
        }
    });
});

describe("scopes and partial copies", () => {
    it("S14 one scope per copy and reading, no guessed layout for build-fed lanes", async () => {
        const result = lanesOf(preflight(await buildFedAutomation120()));
        const scopes = result.scopes.flatMap(s => "checks" in s ? [s] : []);
        expect(scopes.map(s => s.copy)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
        expect(scopes.every(s => s.checks.length === 2 && s.checks.every(c => c.modelled_positions === null && c.status === "unsupported"))).toBe(true);
    });

    it("S15 a part copy carries only the model's members, with the assumption explicit", async () => {
        const result = lanesOf(preflight(withoutPositions(await sample("UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN"))));
        const get = (copy: number) => result.scopes.flatMap(s => "checks" in s && s.copy === copy ? [s] : [])[0];
        const lane = (copy: number) => get(copy).checks.find(c => key(c) === "1/1")!;
        expect(lane(1).taker_ids).toEqual([1, 14, 16, 28]);
        expect(lane(4).taker_ids).toEqual([1, 14]);
        expect(lane(4).status).toBe("needs_input");
        expect(lane(4).requirements[0]).toMatchObject({ class: "needs_input", code: "within_copy_order_assumed" });
        expect(get(4).partial).toBe(true);
        expect(result.obligations.find(o => key(o) === "1/1")!.structural_gap).toBe(false);
    });

    it("S18 bounded expansion falls back to one unknown scope, and the build keeps its obligations", async () => {
        const config = await buildFedAutomation120();
        const lanes = lanesOf(preflight(config)).lanes.length;
        config.setpoint.copies = Math.floor(PREFLIGHT_EXPANSION_LIMIT / lanes) + 1;
        const result = lanesOf(preflight(config));
        expect(result.scopes).toEqual([{ status: "unknown", reason: "unexpanded_copies" }]);
        expect(result.obligations.length).toBeGreaterThan(0);
    });
});

describe("outputUnknown", () => {
    it("S16 W:outputUnknown an empty matching transfer and a thrown calculation stay distinct unknowns", async () => {
        const config = await sample("ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED");
        const normal = lanesOf(preflight(config)).rates;
        expect(normal.map(key)).toEqual(["3/1", "3/2"]);
        expect(normal.every(rate => rate.requirement.code === "no_matching_transfer" && rate.requirement.class === "unknown")).toBe(true);
        const failed = lanesOf(preflight(config, CURRENT_CHECKER_CAPABILITIES, { laneLoads: () => { throw new Error("injected"); } })).rates;
        expect(failed.map(rate => rate.requirement)).toEqual([
            { class: "unknown", code: "rate_calculation_failed", error: { name: "Error", message: "injected" } },
            { class: "unknown", code: "rate_calculation_failed", error: { name: "Error", message: "injected" } },
        ]);
        expect(lanesOf(preflight(await sample("UTILITY_SCIENCE_320_METERED_TAKERS"))).rates.every(rate => rate.requirement.class === "unknown")).toBe(true);
    });
});

describe("structural gaps and missing takers", () => {
    it("W:missing Utility 480 without arm 14, and Iron Bacteria with one taker removed; validation still governs the edited input", async () => {
        const lds = ConfigSchema.parse(await sample("UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN")) as Config;
        const one = (lanes: { belt_id: number; lane: number; taker_ids: readonly number[] }[]) => lanes.find(l => key(l) === "1/1")!;
        expect(one(laneRowsOf(lds).lanes).taker_ids).toContain(14);
        lds.inserters = lds.inserters.filter(arm => arm.id !== 14);
        const rows = laneRowsOf(deepFreeze(structuredClone(lds)));
        expect(one(rows.lanes).taker_ids).not.toContain(14);
        const members = rows.scopes.flatMap(s => "checks" in s ? s.checks.filter(c => key(c) === "1/1") : []);
        expect(members.length).toBeGreaterThan(0);
        expect(members.every(c => !(c.taker_ids ?? []).includes(14))).toBe(true);
        expect(preflight(lds)).toMatchObject({ status: "unknown", reason: "guard_failed", guard: "inserter_coverage" });

        const iron = ConfigSchema.parse(await sample("IRON_BACTERIA_380_CULTIVATION")) as Config;
        expect(lanesOf(preflight(iron)).obligations).toHaveLength(2);
        iron.inserters = iron.inserters.filter(arm => arm.id !== 10);
        expect(laneRowsOf(deepFreeze(structuredClone(iron))).lanes).toHaveLength(0);
        const removed = preflight(iron);
        expect(removed.status === "unknown" || ("obligations" in removed && removed.obligations.length === 0)).toBe(true);
    });

    it("the 10 structural-gap lanes of the 4 jobs, the 2 of a build-fed Automation 120, and nothing of the assumed order among them", async () => {
        const jobs = [
            [await sample("IRON_BACTERIA_380_CULTIVATION"), ["1/1", "1/2"]],
            [await sample("ROCKET_FUEL_60"), ["1/1", "1/2", "3/1"]],
            [await variant("ROCKET_FUEL_60_JELLY_HANDS_15_BACKED_UP"), ["1/1", "1/2", "3/1"]],
            [await variant("PRODUCTION_SCIENCE_120_TWO_BELTS_SHARED_PICKUP"), ["2/1", "2/2"]],
        ] as const;
        let lanes = 0;
        for (const [config, expected] of jobs) {
            const result = lanesOf(preflight(config));
            expect(result.status).toBe("verification_gap");
            expect(result.obligations.filter(o => o.structural_gap).map(key)).toEqual(expected);
            lanes += expected.length;
        }
        expect(lanes).toBe(10);
        // the sample states belt 1 per copy (#1196): no structural gap; the same build without it has its two
        const automation = lanesOf(preflight(await sample("AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER")));
        expect(automation.status).toBe("defer_to_judge");
        expect(automation.obligations.filter(o => o.structural_gap)).toEqual([]);
        const buildFed = lanesOf(preflight(await buildFedAutomation120()));
        expect(buildFed.status).toBe("verification_gap");
        expect(buildFed.obligations.filter(o => o.structural_gap).map(key)).toEqual(["1/1", "1/2"]);
        const assumed = lanesOf(preflight(await sample("INSERTER_CRAFTING_240_SHARED_SIGNAL_CLOCK")));
        expect(assumed.obligations.filter(o => codes(o)[0] === "within_copy_order_assumed").every(o => !o.structural_gap)).toBe(true);
        expect(assumed.status).toBe("defer_to_judge");
    });

    it("no supported requirement, ever", async () => {
        for (const name of ["ROCKET_FUEL_60", "ELECTROMAGNETIC_SCIENCE_480", "UTILITY_SCIENCE_320_METERED_TAKERS", "AUTOMATION_SCIENCE_240"] as const) {
            expect(JSON.stringify(preflight(await sample(name)))).not.toContain('"supported"');
        }
    });
});

describe("graph outputs", () => {
    it("W:graph each of Electromagnetic 480's four terminals runs on the graph only with one graph status for every drop", async () => {
        const config = withoutOutsideSupply(ConfigSchema.parse(await sample("ELECTROMAGNETIC_SCIENCE_480")) as Config);
        const result = lanesOf(preflight(await sample("ELECTROMAGNETIC_SCIENCE_480")));
        if (!Array.isArray(result.terminals)) throw new Error("no terminals");
        expect(result.terminals).toHaveLength(4);
        // the statuses a run would give, synthesized from the drops of the config's output lines
        const drops = [...outputLineOf(config)!.drops.values()];
        const all = drops.map(drop => ({ inserter: drop.inserter, copy: drop.copy, status: "graph" }));
        let negatives = 0;
        for (const terminal of result.terminals) {
            expect(terminal.contributors.length).toBeGreaterThan(0);
            expect(terminalRanOnGraph(terminal, all)).toBe(true);
            expect(terminalRanOnGraph(terminal, undefined)).toBe(false);
            const [inserter, copy] = terminal.contributors[0];
            const match = (s: { inserter: number; copy: number }) => s.inserter === inserter && s.copy === copy;
            expect(terminalRanOnGraph(terminal, all.filter(s => !match(s)))).toBe(false);
            expect(terminalRanOnGraph(terminal, [...all, all.find(match)!])).toBe(false);
            expect(terminalRanOnGraph(terminal, all.map(s => match(s) ? { ...s, copy: copy + 1 } : s))).toBe(false);
            expect(terminalRanOnGraph(terminal, all.map(s => match(s) ? { ...s, status: "fallback" } : s))).toBe(false);
            negatives += 4;
        }
        expect(negatives).toBe(16);
        expect(result.terminals.map(t => key(t)).sort()).toEqual(expect.arrayContaining(["3/1", "4/2"]));
    });
});

describe("rulings Q605 and Q606", () => {
    const probe = (config: Config) => checkedLanesOf({ config, holds: true, judged_config: { judged_config_sha256: "0".repeat(64) }, judged: null, window_cycle_ticks: 324, copies_trial: null })?.rows ?? [];

    it("W:Q606 Automation 120 with belt 1 per copy: only the two belt 2 output obligations remain", async () => {
        const config = await sample("AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER");
        for (const lane of config.belts.find(belt => belt.id === 1)!.lanes) (lane as { sharing?: string }).sharing = "per_copy";
        const result = lanesOf(preflight(config));
        expect(result.obligations.map(key)).toEqual(["2/1", "2/2"]);
        expect(result.status).toBe("defer_to_judge");
        expect(probe(ConfigSchema.parse(config) as Config).map(key)).toEqual(["2/1", "2/2"]);
    });

    it("W:Q605 the Utility 320 route fixture: one loader lane each, the structural and rate checks rerun", async () => {
        const config = await sample("UTILITY_SCIENCE_320_METERED_TAKERS");
        const old = probe(ConfigSchema.parse(config) as Config);
        expect(old.find(r => key(r) === "4/1")!.together!.items_per_second).toBe(160);
        for (const [a, b] of [[3, 6], [4, 7]]) {
            const belt = config.belts.find(it => it.id === a)!;
            belt.lanes[1].ingredient = null;
            config.belts.push({ ...structuredClone(belt), id: b });
        }
        for (const arm of config.inserters) if ([4, 13, 19].includes(arm.id!)) (arm.sink as { id: number }).id = arm.id === 19 ? 6 : 7;
        expect(config.setpoint.copy_offset).toBeUndefined();
        const fixed = ConfigSchema.parse(config) as Config;
        expect(preflight(fixed).status).toBe("defer_to_judge");
        const rates = probe(fixed).filter(r => [3, 4, 6, 7].includes(r.belt_id))
            .map(r => [key(r), r.state.kind, r.together!.items_per_second, r.together!.carries_per_second] as const);
        expect(rates.map(r => r[0])).toEqual(["3/1", "4/1", "6/1", "7/1"]);
        rates.forEach(([, state, rate, carries], i) => {
            expect(state).toBe("rate_fits");
            expect(carries).toBe(120);
            expect(rate).toBeCloseTo([320 / 3, 160 / 3, 160 / 3, 320 / 3][i], 7);
        });
    });
});
