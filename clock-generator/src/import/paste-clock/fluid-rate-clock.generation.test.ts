import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { fluidRateHandConfig } from "../../../tests/fixtures/fluid-rate-hand-config";
import { FluidModelError } from "../../config/fluid-topology";
import { parseConfig } from "../../config/loader";
import { generateClockForConfig, validateConfig } from "../../crafting/generate-blueprint";
import { quiet } from "../../crafting/generate-blueprint-test-helpers";
import { coreFluidCheck } from "../../crafting/plan/core-check";
import { currentRunBackend, installRunBackend } from "../../crafting/plan/run-backend";
import { runClockOnBuild } from "../../crafting/trial";
import { OpenRange } from "../../data-types";
import type { FactorioData } from "../../data/factorio-data-types";
import { importBlueprint, type ImportInputs } from "../index";
import { pasteConfigOf } from "./paste-clock-helpers";

const data: FactorioData = JSON.parse(readFileSync(resolve(__dirname, "../../../resources/data-filtered.json"), "utf8"));
const { research }: { research: ImportInputs["research"] } =
    JSON.parse(readFileSync(resolve(__dirname, "../fixtures/fluid-setpoint-mock.json"), "utf8"));

type Metal = "iron" | "copper";

type FixtureVariant = "disconnected" | "boundary" | "stub";

function paste(metal: Metal, rate = 25, copies = 1, variant?: FixtureVariant) {
    const fixture: { blueprint: { entities: { entity_number: number; name: string }[] } } =
        JSON.parse(readFileSync(resolve(__dirname, `../fixtures/fluid-rate/${metal}.json`), "utf8"));
    const entities = fixture.blueprint.entities;
    if (variant === "disconnected") fixture.blueprint.entities = entities.filter(entity => entity.entity_number !== 20);
    if (variant === "boundary") {
        fixture.blueprint.entities = entities.filter(entity => ![30, 44, 45].includes(entity.entity_number))
            .map(entity => entity.entity_number === 20 ? { ...entity, name: "infinity-pipe" } : entity);
    }
    if (variant === "stub") fixture.blueprint.entities = entities.filter(entity => ![21, 22, 23, 30, 44, 45].includes(entity.entity_number));
    const target = { item: `molten-${metal}`, items_per_second: rate, copies };
    const text = "0" + deflateSync(JSON.stringify(fixture)).toString("base64");
    const build = importBlueprint(text, { research, answers: {}, setpoint: target }, data);
    if (build.kind !== "build") throw new Error(build.problem);
    return { build, target };
}

function buildConfig(metal: Metal, rate = 25, copies = 1, variant?: FixtureVariant) {
    const { build, target } = paste(metal, rate, copies, variant);
    return { ...pasteConfigOf(build, target), inserters: build.inserters, fluid_topology: build.fluid_topology };
}

function windowsOf(clock: ReturnType<typeof generateClockForConfig>) {
    return new Map(Object.entries(clock.clock_windows).map(([id, ranges]) =>
        [id, ranges.map(range => OpenRange.from(range.start, range.end))]));
}

function transfersOf(run: ReturnType<typeof runClockOnBuild> | ReturnType<typeof generateClockForConfig>, id: string) {
    return run.serializable_transfer_history.entities.find(entity => entity.entity_id === id)
        ?.transfers.reduce((sum, transfer) => sum + transfer.amount, 0);
}

describe("a molten setpoint through a passive caster pool", () => {
    it.each(["iron", "copper"] as const)("pastes the %s inserters one tile outside the foundries", metal => {
        const { build } = paste(metal);
        expect(build.inserters).toMatchObject([
            { position: { x: -0.5, y: 3.5 }, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 } },
            { position: { x: 1.5, y: 3.5 }, source: { type: "chest", id: 2 }, sink: { type: "machine", id: 1 } },
            { position: metal === "iron" ? { x: 3.5, y: -5.5 } : { x: 16.5, y: 0.5 },
                source: { type: "machine", id: 2 }, sink: { type: "chest", id: 3 } },
        ]);
    });

    it.each(["iron", "copper"] as const)("refuses the %s target above the ore feeder's ceiling", async metal => {
        const config = await parseConfig(JSON.stringify(buildConfig(metal)));
        const constrained = { ...config, inserters: config.inserters.map(arm =>
            arm.id === 1 ? { ...arm, prototype: "inserter", stack_size: 1 } : arm) };
        expect(() => validateConfig(constrained, { logger: quiet })).toThrow(`brings at most 0.86 a second of ${metal} ore`);
        expect(() => coreFluidCheck(constrained)).toThrow(new FluidModelError("InfeasibleQuota"));
    });

    it.each(["iron", "copper"] as const)("refuses the %s target when its calcite source cannot feed the foundry", async metal => {
        const config = await parseConfig(JSON.stringify(buildConfig(metal)));
        const constrained = { ...config, chests: config.chests?.map(chest =>
            chest.id === 2 && chest.type === "infinity-chest" ? { ...chest, item_filter: [] } : chest) };
        expect(() => validateConfig(constrained, { logger: quiet })).toThrow(expect.objectContaining({
            name: "InserterCoverageError",
            message: `Missing inserter coverage (1 issue):\n  - Machine 1 (${metal}-ore-melting): missing input inserter for 'calcite'`,
        }));
    });

    it.each(["iron", "copper"] as const)("keeps the assumed %s rate for a stub pipe without a consumer", async metal => {
        const config = await parseConfig(JSON.stringify(buildConfig(metal, 25, 1, "stub")));
        const check = validateConfig(config, { logger: quiet });
        expect(check.fluid_balance).toBeUndefined();
        const clock = generateClockForConfig(config, { logger: quiet, verify_as_built: true });
        expect(clock.stability_check).toMatchObject({ holds: true, as_built: { holds: true } });
    });

    it.each(["iron", "copper"] as const)("refuses shared lanes for %s copies with a model", async metal => {
        const raw = buildConfig(metal, 50, 2);
        const config = await parseConfig(JSON.stringify({
            ...raw,
            belts: [{ id: 1, type: "turbo-transport-belt", lanes: [
                { ingredient: `${metal}-ore`, stack_size: 4, sharing: "shared" },
                { ingredient: `${metal}-ore`, stack_size: 4, sharing: "per_copy" },
            ] }],
            inserters: raw.inserters.map(arm => arm.id === 1 ? { ...arm, prototype: "stack-inserter", quality: "legendary",
                stack_size: 16, source: { type: "belt", id: 1 } } : arm),
        }));
        expect(() => validateConfig(config, { logger: quiet })).toThrow(new FluidModelError("SharedLanes"));
    });

    it.each(["iron", "copper"] as const)("offers molten %s for the whole paste", metal => {
        const { build, target } = paste(metal);
        expect(build.fluid_products ?? []).toContain(target.item);
        expect(build.suggested_target).toMatchObject({ target: { item: target.item }, product_kind: "fluid" });
    });

    it("checks a native candidate with a fluid consumer and real solid arms", () => {
        const config = { ...buildConfig("iron"), research: undefined, format: undefined };
        expect(config.fluid_topology?.machines[0].boxes[0].capacity).toMatchObject({ kind: "unresolved" });
        const request = { kind: "prepare_only", config: JSON.stringify(config), options: '{"plan":true}' };
        const answer = JSON.parse(currentRunBackend()!.core.run(JSON.stringify(request)));
        expect(answer, answer.refused).toMatchObject({ ok: true, kind: "prepare_only", plan: { window_cycle_ticks: expect.any(Number) } });
    });

    it.each(["iron", "copper"] as const)("still refuses the unmodeled %s producer when the build consumes its fluid", async metal => {
        const config = await parseConfig(JSON.stringify(fluidRateHandConfig(metal)));
        const { fluid_topology: _topology, ...unmodeled } = config;
        expect(() => coreFluidCheck(unmodeled)).toThrow(`recipe ${metal}-ore-melting: no item product`);
    });

    it.each([["iron", 1], ["copper", 1], ["iron", 2], ["copper", 2]] as const)(
        "checks and generates molten %s across %i copies", async (metal, copies) => {
            const config = await parseConfig(JSON.stringify(buildConfig(metal, 25 * copies, copies)));
            const reloaded = await parseConfig(JSON.stringify(config));
            const check = validateConfig(config, { logger: quiet });
            expect(validateConfig(reloaded, { logger: quiet })).toEqual(check);
            expect(check).toMatchObject({ fluid_topology: {
                machines: [
                    { boxes: [{ capacity: { volume: 2250, source: "measured", version: "2.1.24", build: 87808 } }] },
                    { boxes: [{ capacity: { volume: 220, source: "measured", version: "2.1.24", build: 87808 } }] },
                ],
                segments: [{ capacity: { volume: metal === "iron" ? 100 : 25300, source: "prototype" } }],
            } });
            const hand = await parseConfig(JSON.stringify(fluidRateHandConfig(metal, copies)));
            expect(validateConfig(hand, { logger: quiet })).toEqual(check);
            const clock = generateClockForConfig(reloaded, { logger: quiet, verify_as_built: true });
            const handClock = generateClockForConfig(hand, { logger: quiet, verify_as_built: true });
            expect(handClock.clock_windows).toEqual(clock.clock_windows);
            expect(handClock.stability_check).toEqual(clock.stability_check);
            expect(clock.stability_check).toMatchObject({ holds: true, as_built: { holds: true } });
            const ticks = clock.simulation_duration.ticks;
            const repeats = clock.stability_check.repeat_window_cycles ?? 1;
            expect(ticks * repeats % 3600).toBe(0);
            expect(clock.stability_check.repeat_output_items ?? clock.stability_check.actual_output_items)
                .toBeCloseTo(3000 * ticks * repeats / 7200);

            const period = ticks * repeats;
            const units = period / 7200;
            const expected = {
                pools: [{ capacity: metal === "iron" ? 2570 : 27770, opening: 0, closing: 0,
                    made: 3000 * units, used: 3000 * units, draw: 3000 * units, imported: 0, exported: 0 }],
                machines: [
                    { id: "machine:1", starts: 4 * units, completions: 4 * units, ordinary_paid: 4 * units, bonus_paid: 2 * units },
                    { id: "machine:2", starts: 150 * units, completions: 150 * units, ordinary_paid: 150 * units, bonus_paid: 75 * units },
                ],
                met_quotas: true,
            };
            expect(clock.stability_check).toMatchObject({ fluid_balance: { verdict: "Steady", period_ticks: period, first: expected, second: expected } });
            const observation = clock.stability_check.fluid_balance?.observation;
            const melter = observation?.find(machine => machine.id === "machine:1");
            const stockChange = (item: string) => (new Map(melter?.closing_items).get(item) ?? 0)
                - (new Map(melter?.opening_items).get(item) ?? 0);
            expect(melter).toBeDefined();
            expect(transfersOf(clock, "inserter:1")! - stockChange(`${metal}-ore`)).toBeCloseTo(200 * ticks / 7200);
            expect(transfersOf(clock, "inserter:2")! - stockChange("calcite")).toBeCloseTo(4 * ticks / 7200);
            expect(transfersOf(clock, "inserter:3")).toBeCloseTo(450 * ticks / 7200);
        });

    it.each(["iron", "copper"] as const)("distinguishes starvation and blockage on the %s clock", async metal => {
        const config = await parseConfig(JSON.stringify(buildConfig(metal)));
        const clock = generateClockForConfig(config, { logger: quiet, verify_as_built: true });
        const ticks = clock.simulation_duration.ticks;
        const oneTick = [OpenRange.from(1, 1)];
        const reducedOre = windowsOf(clock);
        reducedOre.set("inserter:1", oneTick);
        const noSolidSink = windowsOf(clock);
        noSolidSink.set("inserter:3", oneTick);
        const cycles = metal === "iron" ? 1 : 10;
        expect(ticks).toBe(7200);
        const starved = runClockOnBuild(config, reducedOre, ticks, quiet,
            { simulate_window_cycles: cycles, warmup_window_cycles: 0 });
        const capacity = metal === "iron" ? 2570 : 27770;
        const demand = 3000 * cycles;
        const balance = starved.stability_check.fluid_balance!;
        const empty = balance.first.pools[0];
        const drained = balance.draining_buffer!;
        const first = drained.first.pools[0];
        const second = drained.second.pools[0];
        // Five ore per cycle gives at most one copper craft. Only the replay can carry a half-full bonus bar.
        expect(empty.made).toBeLessThanOrEqual(metal === "iron" ? 0 : 500);
        expect(first.made).toBeLessThanOrEqual(metal === "iron" ? 0 : 500);
        expect(second.made).toBeLessThanOrEqual(metal === "iron" ? 0 : 1000);
        // Both pools strand their last 10 units because a start needs 20.
        const usable = capacity - 10;
        expect(starved.stability_check).toMatchObject({ holds: false, fluid_balance: {
            first: { pools: [{ opening: 0, used: empty.made, closing: 0, starvation: demand - empty.made, output_blockage: null }] },
            draining_buffer: {
                period_ticks: ticks * cycles,
                first: { pools: [{ opening: capacity, closing: 10, used: usable + first.made,
                    starvation: demand - usable - first.made }] },
                second: { pools: [{ opening: 10, closing: 10, used: second.made, starvation: demand - second.made }] },
            },
        } });
        const blocked = runClockOnBuild(config, noSolidSink, ticks, quiet);
        const blockedBalance = blocked.stability_check.fluid_balance;
        expect(blocked.stability_check.holds).toBe(false);
        expect(blockedBalance?.exhausted_buffer ?? blockedBalance).toMatchObject({
            first: { pools: [{ starvation: null, output_blockage: expect.any(Number) }] },
        });
    });

    it("rejects an unsolved fluid repeat as a typed clock refusal", async () => {
        const config = await parseConfig(JSON.stringify(buildConfig("iron")));
        const clock = generateClockForConfig(config, { logger: quiet, verify_as_built: true });
        const backend = currentRunBackend()!;
        installRunBackend({ core: { run: () => JSON.stringify({ ok: false, refused: "fluid_topology: Unsolved" }) } });
        try {
            expect(() => runClockOnBuild(config, windowsOf(clock), clock.simulation_duration.ticks, quiet))
                .toThrow(new FluidModelError("Unsolved"));
        } finally {
            installRunBackend(backend);
        }
    });

    it.each(["iron", "copper"] as const)("paces the %s feeders at half the draw when plate removal is slower", async metal => {
        const original = await parseConfig(JSON.stringify(buildConfig(metal)));
        const baseline = generateClockForConfig(original, { logger: quiet, verify_as_built: true });
        const constrained = { ...original, inserters: original.inserters.map(inserter =>
            inserter.source.type === "machine" ? { ...inserter, stack_size: 1 } : inserter) };
        // One plate per 24 ticks at best, with 20 molten units used for every three plates.
        const aboveCeiling = { ...constrained, setpoint: { ...constrained.setpoint, items_per_second: 17 } };
        expect(() => validateConfig(aboveCeiling, { logger: quiet })).toThrow(new FluidModelError("InfeasibleQuota"));
        expect(() => validateConfig(constrained, { logger: quiet })).toThrow(new FluidModelError("InfeasibleQuota"));
        const half = { ...constrained, setpoint: { ...constrained.setpoint, items_per_second: 12.5 } };
        const clock = generateClockForConfig(half, { logger: quiet, verify_as_built: true });
        expect(clock.stability_check).toMatchObject({ holds: true, as_built: { holds: true } });
        const ticks = clock.simulation_duration.ticks;
        const baselineBalance = baseline.stability_check.fluid_balance!;
        const halfBalance = clock.stability_check.fluid_balance!;
        const startsPerTick = (balance: typeof halfBalance) => balance.first.machines.find(machine => machine.id === "machine:2")!.starts
            / balance.period_ticks;
        expect(startsPerTick(halfBalance)).toBeCloseTo(startsPerTick(baselineBalance) / 2, 12);
        expect(halfBalance.first.pools[0].draw / halfBalance.period_ticks * 60).toBe(12.5);
        expect(transfersOf(clock, "inserter:1")).toBeCloseTo(100 * ticks / 7200);
        expect(transfersOf(clock, "inserter:2")).toBeCloseTo(2 * ticks / 7200);
        expect(clock.clock_windows["inserter:1"]).not.toEqual(baseline.clock_windows["inserter:1"]);
    });

    it.each(["iron", "copper"] as const)("reports an unresolved %s capacity for a changed effective recipe profile", async metal => {
        const raw = buildConfig(metal);
        const config = await parseConfig(JSON.stringify(raw));
        const machines = config.machines.map(machine => machine.recipe === `casting-${metal}`
            ? { ...machine, productivity: 51 } : machine);
        expect(() => validateConfig({ ...config, machines }, { logger: quiet })).toThrow(new FluidModelError("UnresolvedCapacity"));
    });

    it.each(["iron", "copper"] as const)("refuses a disconnected %s melter and caster without assuming an export", async metal => {
        const config = await parseConfig(JSON.stringify(buildConfig(metal, 25, 1, "disconnected")));
        expect(() => validateConfig(config, { logger: quiet })).toThrow(new FluidModelError("InvalidPort"));
    });

    it.each(["iron", "copper"] as const)("refuses stale %s topology after a foundry is moved", async metal => {
        const config = await parseConfig(JSON.stringify(buildConfig(metal)));
        const machines = config.machines.map(machine => machine.id === 2
            ? { ...machine, position: { x: 25, y: 25 } } : machine);
        expect(() => validateConfig({ ...config, machines }, { logger: quiet }))
            .toThrow(new FluidModelError("StaleTopology"));
    });

    it("refuses stale topology that refers to a missing caster", async () => {
        const config = await parseConfig(JSON.stringify(buildConfig("iron")));
        const withoutCaster = { ...config,
            machines: config.machines.filter(machine => machine.id !== 2),
            inserters: config.inserters.filter(arm => arm.source.type !== "machine"),
        };
        expect(() => validateConfig(withoutCaster, { logger: quiet }))
            .toThrow(new FluidModelError("StaleTopology"));
    });

    it("refuses unresolved infinity-pipe capacity even with a quantified boundary", async () => {
        const raw = buildConfig("iron", 25, 1, "boundary");
        expect(raw.fluid_topology?.segments[0].capacity).toEqual({ kind: "unresolved", reason: "storage-volume" });
        const config = await parseConfig(JSON.stringify(raw));
        expect(() => validateConfig(config, { logger: quiet })).toThrow(/UnresolvedBoundary/);
        const declared = {
            ...config,
            fluid_topology: {
                ...config.fluid_topology!,
                declared_boundaries: [{ id: "20", pool: "system:10:1", direction: "output" as const,
                    units_per_second: { numerator: 25, denominator: 1 } }],
            },
        };
        const saved = await parseConfig(JSON.stringify({ ...raw, fluid_topology: declared.fluid_topology }));
        expect(() => validateConfig(saved, { logger: quiet })).toThrow(new FluidModelError("UnresolvedCapacity"));
    });

    it("checks the quantified export through a pipe with known storage", async () => {
        const config = await parseConfig(JSON.stringify(buildConfig("iron", 25, 1, "stub")));
        const checked = validateConfig({
            ...config,
            fluid_topology: {
                ...config.fluid_topology!,
                declared_boundaries: [{ id: "20", pool: "system:10:1", direction: "output", units_per_second: 25 }],
            },
        }, { logger: quiet });
        expect(checked.fluid_balance).toMatchObject({ verdict: "Steady", first: { pools: [{
            used: 0, exported: 25 * checked.window_cycle_ticks / 60, imported: 0, opening: 0, closing: 0,
        }] } });
    });
});
