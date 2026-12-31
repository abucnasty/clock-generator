import { compareItems, itemRef, sameItem } from "../../data/item-ref";
import { rateDecimal } from "../../config/setpoint-rate";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { loadConfigFromFile } from "../../config/loader";
import { config_paths } from "../../config/config-paths";
import type { Config } from "../../config/schema";
import { Entity, EntityId, type Inserter, type Machine } from "../../entities";
import { fraction } from "../../data-types/fraction";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { OutputCyclePlan } from "../sequence/cycle/output-cycle";
import { EntityTransferCountMap, outputPathOf } from "../sequence/cycle/swing-counts";
import { unplannedInserterClocks } from "../sequence/unplanned-inserter-clock";
import { TargetProductionRate } from "../generate/target-production-rate";
import { ClockWindowCycleLimitError } from "../plan/clock-window-cycle-limit";
import * as unplanned from "../sequence/unplanned-inserter-clock";
import { roundRobinPollingPlan, RoundRobinPollingNotApplicable, heldAtTurn, roomAtTurn, type RoundRobinPollingComposition } from "./round-robin-polling-plan";
import { assertAcyclicGroupedDependencies, constructPrimitiveRoundRobinPolling } from "./round-robin-polling-primitive";
import * as machineTraits from "../../entities/traits/traits-of";
import { gearSetpoint } from "../../../tests/configs/fractional-setpoint";
import { validateConfig } from "../plan/validate-config";
import * as unclockedRunBuild from "../plan/unclocked-run-build";

describe("pure primitive grouped construction", () => {
    let config: Config;
    beforeAll(async () => {
        // Same physical original as the historical diagnostic; remove all saved scheduling hints, not physical facts.
        const control = await loadConfigFromFile(config_paths.ELECTROMAGNETIC_SCIENCE_240_RECYCLER_BELT_FED);
        config = { ...control, overrides: undefined, inserters: control.inserters.map(inserter => ({ ...inserter, overrides: undefined })) };
    });

    it("constructs from the normal output unit without prepare, simulation, a forced batch or config mutation", () => {
        const before = JSON.stringify(config);
        const run = vi.spyOn(unclockedRunBuild, "unclockedRun").mockImplementation(() => { throw new Error("scheduled planning is forbidden in pure construction"); });
        try {
            const artifact = constructPrimitiveRoundRobinPolling(config);
            expect(run).not.toHaveBeenCalled();
            expect(artifact).toMatchObject({ kind: "pure-construction", terminal_swing_count: 1, base_cycle_ticks: 40, grouped_cycles: 1, window_cycle_ticks: 40 });
            expect(artifact).not.toHaveProperty("stability_check");
            expect(artifact.transfer_plan.computed_lcm).toBe(605);
            expect(artifact.attempts).toHaveLength(8);
            expect(artifact.attempts.some(attempt => attempt.result.kind === "constructed")).toBe(true);
            expect(artifact.inserters).toHaveLength(config.inserters.length);
            for (const attempt of artifact.attempts) if (attempt.result.kind === "constructed") {
                expect(attempt.result.dispositions).toHaveLength(config.inserters.length);
                expect(new Set(attempt.result.dispositions.map(row => row.inserter_id)).size).toBe(config.inserters.length);
                expect(attempt.result.dispositions.every(row => row.reason.includes("construction") || row.reason.includes("not verified"))).toBe(true);
            }
            expect(JSON.stringify(config)).toBe(before);
            expect(config.overrides).toBeUndefined();
        } finally { run.mockRestore(); }
    });

    it("counts final buffered takers once while preserving the internal drain and direct dependency", () => {
        const artifact = constructPrimitiveRoundRobinPolling(config);
        expect(artifact.final_output_inserter_ids).toEqual(["inserter:2", "inserter:1"]);
        expect(artifact.inserters.find(inserter => inserter.id === "inserter:4")!.role).toBe("internal-buffer-drain");
        expect(artifact.inserters.find(inserter => inserter.id === "inserter:2")!.role).toBe("terminal-output");
        expect(artifact.direct_dependencies).toEqual([{ source: "machine:4", target: "machine:3" }]);
        expect(artifact.transfer_plan.entities).toHaveLength(11); // twelve real arms, red only is outside demand accounting
        const count = (id: number) => artifact.transfer_plan.entities.find(entity => entity.entity_number === id)!.item_transfers[0];
        for (const id of [1, 2, 3, 4]) expect(count(id)).toMatchObject({ numerator: 1, denominator: 1 });
        expect(artifact.transfer_plan.entities.some(entity => entity.entity_id.includes("direct"))).toBe(false);
        for (const attempt of artifact.attempts) if (attempt.result.kind === "constructed") {
            for (const id of [1, 2, 3, 4, 10]) expect(attempt.result.planned_windows[`inserter:${id}`]).toBeDefined();
        }
    });

    it("moves the drain of each science plant with its plant's turn at the supercapacitor plant, so both plants are emptied at the same point of their turns", () => {
        const artifact = constructPrimitiveRoundRobinPolling(config);
        const takers = config.inserters.filter(inserter => inserter.source.type === "machine" && inserter.sink.type === "machine"
            && config.machines.find(machine => machine.id === inserter.source.id)?.recipe.name === "supercapacitor");
        expect(takers).toHaveLength(2);
        const drainOf = (machine: number) => config.inserters.find(inserter => inserter.source.type === "machine" && inserter.source.id === machine && inserter.sink.type === "chest")!;
        let checked = 0;
        for (const attempt of artifact.attempts) if (attempt.result.kind === "constructed") {
            const windows = attempt.result.planned_windows;
            // where a window opens: the start of its range that no other range of it runs into (a window may wrap the window cycle)
            const start = (id: number) => {
                const ranges = windows[`inserter:${id}`]!;
                return ranges.find(range => !ranges.some(other => (other.end + 1) % 40 === range.start))!.start;
            };
            const [first, second] = takers.map(taker => ({ taker: start(taker.id!), drain: start(drainOf(taker.sink.id).id!) }));
            // the takers take turns half a window cycle apart, and each drain keeps its place in its plant's turn
            expect((second.taker - first.taker + 40) % 40).toBe(20);
            expect((first.drain - first.taker + 40) % 40).toBe((second.drain - second.taker + 40) % 40);
            checked++;
        }
        expect(checked).toBeGreaterThan(0);
    });

    it("gives each science plant room when its supercapacitor turn opens, which the drain left where it was did not give the east plant", () => {
        const artifact = constructPrimitiveRoundRobinPolling(config);
        const registry = createEntityRegistryFromConfig(config);
        const takers = config.inserters.filter(inserter => inserter.source.type === "machine" && inserter.sink.type === "machine"
            && config.machines.find(machine => machine.id === inserter.source.id)?.recipe.name === "supercapacitor");
        const drainOf = (machine: number) => config.inserters.find(inserter => inserter.source.type === "machine" && inserter.source.id === machine && inserter.sink.type === "chest")!;
        let checked = 0;
        for (const attempt of artifact.attempts) {
            // every way of placing the windows is made: none has a turn without room
            expect(attempt.result.kind).toBe("constructed");
            if (attempt.result.kind !== "constructed") continue;
            const windows = attempt.result.planned_windows;
            const start = (id: number) => {
                const ranges = windows[`inserter:${id}`]!;
                return ranges.find(range => !ranges.some(other => (other.end + 1) % 40 === range.start))!.start;
            };
            for (const taker of takers) {
                const plant = registry.getEntityByIdOrThrow(EntityId.forMachine(taker.sink.id)) as Machine;
                expect(roomAtTurn(plant, heldAtTurn(plant, start(taker.id!), [start(drainOf(taker.sink.id).id!)], 40))).toBe(true);
                checked++;
            }
        }
        expect(checked).toBe(16);
        // before the drains moved: machine 2's turn (6) at 38, its drain (3) left at 2 with machine 1's (4): 36 ticks
        // of 0.41 packs, 14.79, over its block of 12 less one; machine 1's turn (7) at 18 came 16 ticks after its drain, 6.57 packs
        const second = registry.getEntityByIdOrThrow(EntityId.forMachine(2)) as Machine;
        expect(heldAtTurn(second, 38, [2], 40)).toBeCloseTo(14.788, 3);
        expect(roomAtTurn(second, heldAtTurn(second, 38, [2], 40))).toBe(false);
        expect(heldAtTurn(second, 18, [2], 40)).toBeCloseTo(6.5725, 3);
        expect(roomAtTurn(second, heldAtTurn(second, 18, [2], 40))).toBe(true);
    });

    it("retains the computed rejected-result control in composed windows and control keys without a planned red hand", () => {
        const artifact = constructPrimitiveRoundRobinPolling(config);
        const registry = createEntityRegistryFromConfig(config);
        const red = unplannedInserterClocks(registry, artifact.window_cycle_ticks).get("inserter:9")!;
        expect(artifact.retained_clocks["inserter:9"]).toEqual({ kind: red.kind, modulus: red.modulus, own_clock: false,
            window: { start: red.window.start_inclusive, end: red.window.end_inclusive } });
        expect(artifact.transfer_plan.entities.some(entity => entity.entity_number === 9)).toBe(false);
        for (const attempt of artifact.attempts) if (attempt.result.kind === "constructed") {
            expect(attempt.result.planned_windows["inserter:9"]).toBeUndefined();
            expect(attempt.result.control_windows["inserter:9"]).toBeDefined();
            expect(attempt.result.dispositions.find(row => row.inserter_id === "inserter:9")).toMatchObject({ control: "clocked", basis: "computed-by-product" });
            expect(JSON.parse(attempt.result.control_key).retained_clocks["inserter:9"]).toEqual(artifact.retained_clocks["inserter:9"]);
        }
    });

    it("keeps every window of a by-product clock that has several, on a window cycle of 83 ticks", () => {
        const artifact = constructPrimitiveRoundRobinPolling({ ...config, setpoint: { ...config.setpoint, items_per_second: { numerator: 9600, denominator: 83 } } });
        const windows = [{ start: 0, end: 4 }, { start: 42, end: 46 }];
        expect(artifact.retained_clocks["inserter:9"]).toMatchObject({ modulus: 83, window: windows[0], windows });
        const constructed = artifact.attempts.flatMap(({ result }) => result.kind === "constructed" ? [result.control_windows["inserter:9"]] : []);
        expect(constructed.length).toBeGreaterThan(0);
        for (const control_windows of constructed) expect(control_windows).toEqual(windows);
    });

    it("keeps both mixed items on one arm and budgets their combined occupancy with the actual stacked-belt slack", () => {
        const artifact = constructPrimitiveRoundRobinPolling(config);
        const mixed = artifact.transfer_plan.entities.find(entity => entity.entity_number === 11)!;
        expect([...mixed.item_transfers].sort((a, b) => compareItems(a.item_name, b.item_name)).map(item => [item.item_name, item.numerator, item.denominator])).toEqual([
            [itemRef("holmium-plate"), 64, 121], [itemRef("superconductor"), 64, 121],
        ]);
        for (const attempt of artifact.attempts) if (attempt.result.kind === "constructed") {
            expect(attempt.result.busy).not.toContain("inserter:11");
            const ranges = attempt.result.planned_windows["inserter:11"];
            // Two different item hands share one11-tick arm. Stack4 supply adds4 slack ticks, not16.
            expect(ranges.reduce((ticks, range) => ticks + range.end - range.start + 1, 0)).toBeGreaterThan(2 * 11);
            expect(Object.keys(attempt.result.planned_windows).filter(id => id === "inserter:11")).toHaveLength(1);
        }
    });

    it("does not invent a hand or delay for the direct edge when ordering its feeder", () => {
        const artifact = constructPrimitiveRoundRobinPolling(config);
        const compact = artifact.attempts.find(attempt => !attempt.options.share_windows && attempt.options.feeder_offset === 1 && !attempt.options.surplus_guard)!;
        expect(compact.result.kind).toBe("constructed");
        if (compact.result.kind !== "constructed") throw new Error(compact.result.reason);
        // Blue and battery both supply the capacitor chain; direct green placement adds no synthetic transfer stage.
        expect(compact.result.planned_windows["inserter:10"][0].start).toBe(compact.result.planned_windows["inserter:12"][0].start);
    });

    it.each(["iron-plate", "processing-unit"])("preserves zero/multiple accepted-result refusal for target recipe %s", recipe => {
        const unsupported = { ...config, machines: config.machines.map(machine => machine.id === 3 ? { ...machine, recipe: { name: recipe, quality: "normal" as const } } : machine) };
        expect(() => constructPrimitiveRoundRobinPolling(unsupported)).toThrow(/takes none|several results/);
    });

    it.each([{ terminal_swing_count: 1 }, { lcm: 1 }])("does not replace an explicit scheduling policy %j", overrides => {
        expect(() => constructPrimitiveRoundRobinPolling({ ...config, overrides })).toThrow(/requires automatic/);
    });

    it("keeps explicit Always and missing physical output coverage as refusals", () => {
        const forced = { ...config, inserters: config.inserters.map(inserter => inserter.id === 10 ? { ...inserter,
            overrides: { enable_control: { mode: "ALWAYS" as const } } } : inserter) };
        expect(() => constructPrimitiveRoundRobinPolling(forced)).toThrow(/requires automatic/);
        expect(() => constructPrimitiveRoundRobinPolling({ ...config, inserters: config.inserters.filter(inserter => inserter.id !== 9) })).toThrow();
    });

    it.each([500000, 600000])("rejects primitive period %s before computing/unrolling by-product clocks", window_cycle_ticks => {
        const too_slow = { ...config, setpoint: { ...config.setpoint, items_per_second: rateDecimal(config.setpoint.items_per_second) * 40 / window_cycle_ticks } };
        const compute = vi.spyOn(unplanned, "unplannedInserterClocks");
        try {
            expect(() => constructPrimitiveRoundRobinPolling(too_slow)).toThrow(ClockWindowCycleLimitError);
            expect(compute).not.toHaveBeenCalled();
        } finally { compute.mockRestore(); }
    });

    it.each([NaN, Infinity, -Infinity, 0, -1])("rejects invalid computed period %s without classifying it as retryable", window_cycle_ticks => {
        const ticks = vi.spyOn(OutputCyclePlan, "ticksOfCycles").mockReturnValue(window_cycle_ticks);
        try {
            let failure: unknown;
            try { constructPrimitiveRoundRobinPolling(config); } catch (error) { failure = error; }
            expect(failure).toBeInstanceOf(Error);
            expect(failure).not.toBeInstanceOf(ClockWindowCycleLimitError);
            expect((failure as Error).message).toMatch(/positive and finite/);
        } finally { ticks.mockRestore(); }
    });

    it("refuses an under-capacity drill's out-of-period window without clamping or advertising it as constructed", async () => {
        const grenade = await loadConfigFromFile(config_paths.GRENADE_240_FILLS_BELT_EXACTLY);
        const slow = { ...grenade, overrides: undefined, inserters: grenade.inserters.map(inserter => ({ ...inserter, overrides: undefined })),
            drills: { ...grenade.drills!, configs: grenade.drills!.configs.map(drill => ({ ...drill, overrides: undefined, speed_bonus: -0.99 })) } };
        const artifact = constructPrimitiveRoundRobinPolling(slow);
        expect(artifact.attempts.every(attempt => attempt.result.kind === "refused")).toBe(true);
        expect(artifact.attempts.map(attempt => attempt.result.kind === "refused" ? attempt.result.reason : "unexpected").join(" ")).toMatch(/drill:.*outside/);
    });

    it("preserves consecutive-hand room refusal and cannot exclude a planned loader as an unplanned clock", () => {
        const registry = createEntityRegistryFromConfig(config), target = TargetProductionRate.fromConfig(config.setpoint);
        const cycle = OutputCyclePlan.create(target, registry, config, fraction(1));
        const paths = registry.getAll().filter(Entity.isMachine).filter(machine => sameItem(machine.output.item_name, target.machine_production_rate.item)).map(machine => outputPathOf(machine, registry));
        const clocks = unplannedInserterClocks(registry, 40);
        const composition: RoundRobinPollingComposition = { retained_clocks: clocks, output_paths: paths, direct_sources: new Map([["machine:3", ["machine:4"]]]) };
        const overloaded = EntityTransferCountMap.fromEntries([...cycle.entity_transfer_map].map(([id, transfer]): [typeof id, typeof transfer] => [id,
            id.number === 11 && EntityId.isInserter(id) ? { ...transfer, item_transfers: transfer.item_transfers.map(item => ({ ...item, transfer_count: fraction(100) })) } : transfer]));
        expect(() => roundRobinPollingPlan(registry, overloaded, 1, 40, undefined, null, composition)).toThrow(/do not follow each other under the limit/);
        const forged = new Map([["inserter:10", { ...clocks.get("inserter:9")!, inserter_id: EntityId.forInserter(10) }]]);
        expect(() => roundRobinPollingPlan(registry, cycle.entity_transfer_map, 1, 40, undefined, null,
            { ...composition, retained_clocks: forged })).toThrow(/not a retained/);
    });

    it("detects direct/inserter dependency cycles rather than bypassing them with an implicit edge", () => {
        const machine = (id: number, target?: number) => ({ entity_id: EntityId.forMachine(id),
            ...(target === undefined ? {} : { result_target: EntityId.forMachine(target) }) }) as Machine;
        const feeder = { entity_id: EntityId.forInserter(1), source: { entity_id: EntityId.forMachine(2) }, sink: { entity_id: EntityId.forMachine(1) } };
        expect(() => assertAcyclicGroupedDependencies({ getAll: () => [machine(1, 2), machine(2), feeder] })).toThrow(RoundRobinPollingNotApplicable);
        expect(() => assertAcyclicGroupedDependencies({ getAll: () => [machine(1, 2), machine(2)] })).not.toThrow();
        // a machine that places into itself, two loops joined one way, and two ways to the same machine
        expect(() => assertAcyclicGroupedDependencies({ getAll: () => [machine(1, 1)] })).toThrow(RoundRobinPollingNotApplicable);
        const inserter = (id: number, source: number, sink: number) => ({ entity_id: EntityId.forInserter(id),
            source: { entity_id: EntityId.forMachine(source) }, sink: { entity_id: EntityId.forMachine(sink) } }) as Inserter;
        expect(() => assertAcyclicGroupedDependencies({ getAll: () => [machine(1, 2), machine(2, 3), machine(3, 4), machine(4),
            inserter(1, 2, 1), inserter(2, 4, 3)] })).toThrow(RoundRobinPollingNotApplicable);
        expect(() => assertAcyclicGroupedDependencies({ getAll: () => [machine(1, 2), machine(2, 4), machine(3, 4), machine(4),
            inserter(1, 1, 3)] })).not.toThrow();
    });

    it("retains ordinary grouped windows exactly when no new route composition is needed", async () => {
        const ordinary = await loadConfigFromFile(config_paths.UTILITY_SCIENCE_480_LDS_FOUNDRY_CHAIN);
        const auto = { ...ordinary, overrides: undefined, inserters: ordinary.inserters.map(inserter => ({ ...inserter, overrides: undefined })) };
        const registry = createEntityRegistryFromConfig(auto), target = TargetProductionRate.fromConfig(auto.setpoint);
        const cycle = OutputCyclePlan.create(target, registry, auto, fraction(1));
        const artifact = constructPrimitiveRoundRobinPolling(auto);
        for (const attempt of artifact.attempts) if (attempt.result.kind === "constructed") {
            const old = roundRobinPollingPlan(registry, cycle.entity_transfer_map, artifact.grouped_cycles, artifact.window_cycle_ticks, attempt.options);
            expect(attempt.result.planned_windows).toEqual(Object.fromEntries([...old.windows].map(([id, ranges]) => [id,
                ranges.map(range => ({ start: range.start_inclusive, end: range.end_inclusive }))])));
            expect(attempt.result.busy).toEqual(old.busy);
        }
    });
});


it("checks both planning guards against the machine capacity, a billionth over it allowed", () => {
    const capacity = vi.spyOn(machineTraits, "mainProductRateOf").mockReturnValue(fraction(7, 6));
    try {
        const equal = gearSetpoint({ numerator: 7, denominator: 6 });
        const within = gearSetpoint({ numerator: 8400000000000300, denominator: 7200000000000257 });
        const above = gearSetpoint({ numerator: 1_166_666_669, denominator: 1_000_000_000 });
        delete within.overrides;
        delete equal.overrides;
        delete above.overrides;
        for (const check of [validateConfig, constructPrimitiveRoundRobinPolling]) {
            expect(() => check(above)).toThrow(/cannot meet the setpoint.*1166666669\/1000000000/);
            for (const allowed of [equal, within]) try { check(allowed); } catch (error) {
                // A whole-only candidate can still refuse this fractional period after capacity passed.
                expect(String(error)).toMatch(/whole|integer|fractional|exceeds exact precision/i);
                expect(String(error)).not.toContain("cannot meet the setpoint");
            }
        }
    } finally { capacity.mockRestore(); }
});

// Two plates per gear, divided equally among its feeders. Only the output hand sets the grouped period.
function gearWithInputHands(hands: number[]): Config {
    const config = gearSetpoint({ numerator: 1, denominator: 1 });
    return {
        ...config, overrides: undefined,
        inserters: [
            config.inserters[1],
            ...hands.map((stack_size, index) => ({ ...config.inserters[0], id: index + 3, stack_size })),
        ],
    };
}

it.each([
    { hands: [11, 13], expected: 143 },
    // All nine denominators share a factor of nine. The repeated 59 adds no factor to their LCM.
    { hands: [59, 61, 67, 71, 73, 79, 83, 89, 59], expected: 6_564_105_581_825_223 },
])("reports the full transfer LCM $expected with a one-cycle grouped output", ({ hands, expected }) => {
    const result = constructPrimitiveRoundRobinPolling(gearWithInputHands(hands));
    expect(result.grouped_cycles).toBe(1);
    expect(result.transfer_plan.computed_lcm).toBe(expected);
});

it("refuses an unrepresentable reported LCM even when the grouped output needs only one cycle", () => {
    // Replacing the repeated 59 with 97 grows the true LCM to 636718241437046631.
    const config = gearWithInputHands([59, 61, 67, 71, 73, 79, 83, 89, 97]);
    const legacy = constructPrimitiveRoundRobinPolling({ ...config, setpoint: { ...config.setpoint, items_per_second: 1 } });
    expect(legacy.grouped_cycles).toBe(1);
    expect(Number.isSafeInteger(legacy.transfer_plan.computed_lcm)).toBe(false);
    expect(() => constructPrimitiveRoundRobinPolling(config)).toThrow(/number of parts of the period at 1\/1 items\/s exceeds exact precision/);
});
