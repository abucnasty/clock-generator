import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { fluidRateBeltConfig, fluidRateHandConfig } from "../../test-data/fluid-rate-hand-config";
import { FluidModelError } from "../../config/fluid-topology";
import { parseConfig } from "../../config/loader";
import type { Config } from "../../config/schema";
import { generateClockAlternatives } from "../../crafting/alternatives/alternatives";
import { generateClockForConfig } from "../../crafting/generate/generate-clock";
import { validateConfig } from "../../crafting/plan/validate-config";
import { quiet } from "../../crafting/generate-blueprint-test-helpers";
import { coreFluidCheck } from "../../crafting/plan/core-check";
import { backendOwner, currentRunBackend, installRunBackend } from "../../crafting/plan/run-backend";
import { withRunMemo } from "../../crafting/plan/run-memo";
import { clockOfPlan, exportClock } from "../../crafting/plan/unclocked-run";
import { unclockedRun } from "../../crafting/plan/unclocked-run-build";
import { type RunOptions, withTrialWiring } from "../../crafting/plan/unclocked-run-types";
import { exhaustiveStartPhases } from "../../crafting/trial/trial-start-phases";
import { loopWindowsMargin } from "../../crafting/trial/trial-windows";
import { runClockOnBuild } from "../../crafting/trial/trial-core";
import { simulateClockOnly } from "../../crafting/trial/trial-long-run";
import { OpenRange } from "../../data-types";
import type { FactorioData } from "../../data/factorio-data-types";
import { ItemMap, itemRef } from "../../data/item-ref";
import { importBlueprint, type ImportInputs } from "../index";
import { pasteConfigOf } from "../../../tests/import/paste-clock/paste-clock-helpers";

const data: FactorioData = JSON.parse(readFileSync(resolve(__dirname, "../../../resources/data-filtered.json"), "utf8"));
const { research }: { research: ImportInputs["research"] } =
    JSON.parse(readFileSync(resolve(__dirname, "../fixtures/fluid-setpoint-mock.json"), "utf8"));

type Metal = "iron" | "copper";

type FixtureVariant = "disconnected" | "boundary" | "stub" | "overlong";

function paste(metal: Metal, rate = 25, copies = 1, variant?: FixtureVariant) {
    const fixture: { blueprint: { entities: { entity_number: number; name: string; position: { x: number; y: number } }[] } } =
        JSON.parse(readFileSync(resolve(__dirname, `../fixtures/fluid-rate/${metal}.json`), "utf8"));
    const entities = fixture.blueprint.entities;
    if (variant === "disconnected") fixture.blueprint.entities = entities.filter(entity => entity.entity_number !== 20);
    if (variant === "boundary") {
        fixture.blueprint.entities = entities.filter(entity => ![30, 44, 45].includes(entity.entity_number))
            .map(entity => entity.entity_number === 20 ? { ...entity, name: "infinity-pipe" } : entity);
    }
    if (variant === "stub") fixture.blueprint.entities = entities.filter(entity => ![21, 22, 23, 30, 44, 45].includes(entity.entity_number));
    if (variant === "overlong") {
        fixture.blueprint.entities = [
            ...entities.filter(entity => entity.entity_number !== 20).map(entity =>
                [30, 44, 45].includes(entity.entity_number)
                    ? { ...entity, position: { ...entity.position, y: entity.position.y - 321 } }
                    : entity),
            ...Array.from({ length: 322 }, (_, i) =>
                ({ entity_number: 100 + i, name: "pipe", position: { x: -0.5, y: -2.5 - i } })),
        ];
    }
    const target = { item: itemRef(`molten-${metal}`), items_per_second: rate, copies };
    const text = "0" + deflateSync(JSON.stringify(fixture)).toString("base64");
    const build = importBlueprint(text, { research, answers: {}, setpoint: target }, data);
    if (build.kind !== "build") throw new Error(build.problem);
    return { build, target };
}

function buildConfig(metal: Metal, rate = 25, copies = 1, variant?: FixtureVariant) {
    const { build, target } = paste(metal, rate, copies, variant);
    return {
        ...pasteConfigOf(build, target),
        inserters: build.inserters,
        chests: build.chests,
        fluid_topology: build.fluid_topology,
    };
}

function windowsOf(clock: ReturnType<typeof generateClockForConfig>) {
    return new Map(Object.entries(clock.clock_windows).map(([id, ranges]) =>
        [id, ranges.map(range => OpenRange.from(range.start, range.end))]));
}

function transfersOf(run: ReturnType<typeof runClockOnBuild> | ReturnType<typeof generateClockForConfig>, id: string) {
    return run.serializable_transfer_history.entities.find(entity => entity.entity_id === id)
        ?.transfers.reduce((sum, transfer) => sum + transfer.amount, 0);
}

function lateIronFeeds(third_ore_feed = 2509, third_calcite_feed = third_ore_feed) {
    const ore = [1, 1801, third_ore_feed, 6226];
    const calcite = [1, 1801, third_calcite_feed, 6226];
    return new Map([
        ["inserter:1", ore.map(tick => OpenRange.from(tick, tick + 229))],
        ["inserter:2", calcite.map(tick => OpenRange.from(tick, tick + 13))],
        ["inserter:3", Array.from({ length: 150 }, (_, i) => OpenRange.from(1 + 48 * i, 24 + 48 * i))],
    ]);
}

describe("a molten setpoint through a passive caster pool", () => {
    it("shares a decider only between scheduled arms with identical windows", async () => {
        const config = await parseConfig(JSON.stringify(buildConfig("iron")));
        const plan = unclockedRun(config, { logger: quiet });
        const clock = clockOfPlan(plan);
        const shared = clock.windows.get("inserter:1")!;
        // Put the unwired arm first so it would otherwise represent the group.
        const windows = new Map(["inserter:3", "inserter:1", "inserter:2"].map(id => [id, shared]));
        const exported = exportClock(plan, clock, windows);
        expect(exported.clock_windows["inserter:3"]).toEqual(exported.clock_windows["inserter:1"]);
        expect(exported.schedule.inserter_combinators.map(group => group.inserter_ids)).toEqual([[1, 2]]);
        const [group] = exported.schedule.inserter_combinators;
        expect(exported.blueprint.entities.find(entity => entity.entity_number === group.entity_number)
            ?.tags?.clock_generator.inserters).toEqual([1, 2]);
    });

    it.each(["iron", "copper"] as const)("switches only the wired arms in the %s clock", async metal => {
        const config = await parseConfig(JSON.stringify(buildConfig(metal)));
        const clock = generateClockForConfig(config, { logger: quiet, verify_as_built: true });
        const schedule = (clock.subtick ?? clock).schedule;
        expect(schedule.inserter_combinators.flatMap(decider => decider.inserter_ids)).toEqual([1, 2]);
        expect(clock.clock_windows["inserter:3"].length).toBeGreaterThan(0);
        const counters = clock.stability_check.as_built!.counters!.inserters;
        expect(counters.find(arm => arm.inserter_id === "inserter:1")!.switch_ons_per_minute).toBeGreaterThan(0);
        expect(counters.find(arm => arm.inserter_id === "inserter:3")!.switch_ons_per_minute).toBe(0);
    });

    it("judges the same plate arm windows separately when the arm is wired", async () => {
        const config = await parseConfig(JSON.stringify(buildConfig("iron")));
        const clock = generateClockForConfig(config, { logger: quiet, verify_as_built: true });
        const windows = windowsOf(clock);
        windows.set("inserter:3", [OpenRange.from(5, 5)]);
        const unwired = withTrialWiring(config, () => new Set(["inserter:1", "inserter:2"]));
        const wired = withTrialWiring(config, () => new Set(["inserter:1", "inserter:2", "inserter:3"]));
        const margin = (build: Config) =>
            loopWindowsMargin(build, windows, ["inserter:3"], clock.simulation_duration.ticks, quiet);

        expect(margin(unwired)).toBeNull();
        expect(margin(wired)).toBe("the enable windows of inserter:3 do not hold moved -1 tick");
        withRunMemo(() => {
            expect(margin(unwired)).toBeNull();
            expect(margin(wired)).toBe("the enable windows of inserter:3 do not hold moved -1 tick");
        });
    });

    async function sweep67() {
        const raw = buildConfig("iron", 24);
        const config = await parseConfig(JSON.stringify({
            ...raw,
            inserters: raw.inserters.map(arm => arm.id === 1 ? { ...arm, prototype: "fast-inserter", stack_size: 3 } : arm),
        }));
        // The witness export wires only the ore and calcite arms.
        const windows = {
            "inserter:1": Array.from({ length: 4 }, (_, i) => ({ start: 1 + i * 5625, end: 1190 + i * 5625 })),
            "inserter:2": Array.from({ length: 12 }, (_, i) => ({ start: 1 + i * 1875, end: 14 + i * 1875 })),
        };
        return { config, windows };
    }

    async function sweep67Stock() {
        const { config, windows } = await sweep67();
        return simulateClockOnly(config, windows, 22500, 4, quiet, { main_clock_shift: 1875, warmup_window_cycles: 0 });
    }

    it("accepts the shifted sweep-67 witness with a free plate arm", async () => {
        const { config, windows } = await sweep67();
        const feeds = new Map(Object.entries(windows).map(([id, ranges]) =>
            [id, ranges.map(range => OpenRange.from(range.start, range.end))]));
        feeds.set("inserter:3", Array.from({ length: 450 }, (_, i) => OpenRange.from(1 + 50 * i, 24 + 50 * i)));
        const as_exported = withTrialWiring(config, () => new Set(["inserter:1", "inserter:2"]));
        const { stability_check: stability } = runClockOnBuild(as_exported, feeds, 22500, quiet, { main_clock_shift: 1875 });
        expect(stability.fluid_balance).toMatchObject({
            verdict: "Steady", first: { met_quotas: true, pools: [{ made: 9000, draw: 9000 }] },
        });
        expect(stability.holds).toBe(true);
    });

    it("accepts the shifted hand-6 witness with a free plate arm", async () => {
        const raw = buildConfig("iron");
        const config = await parseConfig(JSON.stringify({
            ...raw,
            inserters: raw.inserters.map(arm => arm.id === 1 ? { ...arm, stack_size: 6 } : arm),
        }));
        const feeds = new Map([
            ["inserter:1", Array.from({ length: 4 }, (_, i) => OpenRange.from(1 + i * 5400, 590 + i * 5400))],
            ["inserter:2", Array.from({ length: 12 }, (_, i) => OpenRange.from(1 + i * 1800, 14 + i * 1800))],
        ]);
        const { stability_check: stability } = runClockOnBuild(config, feeds, 21600, quiet, { main_clock_shift: 1800 });
        expect(stability.fluid_balance).toMatchObject({
            verdict: "Steady", first: { met_quotas: true, pools: [{ made: 9000, draw: 9000 }] },
        });
        expect(stability.holds).toBe(true);
    });

    it("matches melter stock before calcite pickups in the 24 fluid/s clock", async () => {
        const { machines, inserters } = await sweep67Stock();
        const [melter, caster] = machines;
        const calcite = inserters.find(arm => arm.inserter_id === "inserter:2")!;
        const period_start = 3 * 22500;
        for (const [tick, measured, pipe_refill] of [
            [3, 980, 0], [3753, 920, 0], [11253, 980, 0], [15003, 920, 0],
            [5628, 629.316, 9.316], [16878, 629.316, 9.316],
        ]) {
            // The stock series samples after each tick. Use the sample before pickup, so same-tick payouts are excluded.
            const sample = period_start + tick - 2;
            expect(calcite.held.slice(sample, sample + 2)).toEqual([0, 1]);
            const pool = melter.fluid_produced![sample] - 20 * caster.crafts_started[sample];
            const box = Math.max(0, pool - 320);
            expect(Math.abs(box + pipe_refill - measured), `box before tick ${tick}: ${box}`).toBeLessThanOrEqual(0.04);
        }
    });

    it("casts every 48 ticks while stocked and runs dry twice per cycle at 24 fluid/s", async () => {
        const { machines } = await sweep67Stock();
        const starts = machines[1].crafts_started;
        const period = 22500;
        const ticks = starts.flatMap((count, i) => count > (starts[i - 1] ?? 0) ? [i + 1] : [])
            .filter(tick => tick > 3 * period);
        const previous = [ticks.at(-1)! - period, ...ticks];
        const gaps = ticks.map((tick, i) => tick - previous[i]);
        expect(gaps).toHaveLength(450);
        expect(gaps.filter(gap => gap === 48)).toHaveLength(446);
        expect(gaps.filter(gap => gap < 48)).toEqual([47, 47]);
        expect(gaps.filter(gap => gap > 48)).toEqual([499, 499]);
    });

    it("refuses a molten setpoint through the 322-pipe route", async () => {
        const raw = buildConfig("iron", 25, 1, "overlong");
        expect(raw.fluid_topology?.diagnostics).toContainEqual(expect.objectContaining({
            reason: "pipeline-extent", segment: expect.any(String),
        }));
        const config = await parseConfig(JSON.stringify(raw));
        expect(() => validateConfig(config, { logger: quiet })).toThrow(new FluidModelError("UnsupportedPath"));
        expect(() => generateClockForConfig(config, { logger: quiet })).toThrow(new FluidModelError("UnsupportedPath"));
    });

    function recordedWindows(feeds: Map<string, OpenRange[]>) {
        return Object.fromEntries(Array.from(feeds, ([id, spans]) =>
            [id, spans.map(span => ({ start: span.start_inclusive, end: span.end_inclusive }))]));
    }

    function expectCycleProduction(
        stock: ReturnType<typeof simulateClockOnly>, period: number, production: number[],
    ) {
        const paid = stock.machines[0].fluid_produced!;
        expect(production.map((_, i) => paid[(i + 1) * period - 1] - (paid[i * period - 1] ?? 0))).toEqual(production);
    }

    it("holds the frozen over-limit clock after the second cycle loses a craft", async () => {
        const config = await parseConfig(JSON.stringify(buildConfig("iron")));
        const feeds = lateIronFeeds();
        feeds.delete("inserter:3");
        const period = 7200;
        const stock = simulateClockOnly(config, recordedWindows(feeds), period, 4, quiet, { warmup_window_cycles: 0 });
        expectCycleProduction(stock, period, [3000, 2000, 3000, 3000]);
        const ore = stock.inserters.find(arm => arm.inserter_id === "inserter:1")!;
        // In cycle 2 the ore hand empties before the gate closes and waits until
        // the box drops below the limit. The trace starts with the result of tick 1.
        const retry_tick = period + 2569;
        expect(ore.held.slice(retry_tick - 2, retry_tick)).toEqual([0, 5]);
        expect(runClockOnBuild(config, feeds, period, quiet).stability_check).toMatchObject({
            holds: true,
            fluid_balance: { settling: { startup_denied_pickups: 34, repeat_denied_pickups: 0 } },
        });
    });

    it("holds frozen sweep case 208 after losing its first ore window", async () => {
        const raw = buildConfig("iron", 15);
        const config = await parseConfig(JSON.stringify({
            ...raw,
            inserters: raw.inserters.map(arm => arm.id === 2 ? { ...arm, stack_size: 3 } : arm),
        }));
        const feeds = new Map([
            ["inserter:1", Array.from({ length: 12 }, (_, i) => OpenRange.from(1 + i * 3000, 230 + i * 3000))],
            ["inserter:2", Array.from({ length: 4 }, (_, i) => OpenRange.from(1 + i * 9000, 14 + i * 9000))],
        ]);
        const period = 36_000;
        const start = { main_clock_shift: 6_000, warmup_window_cycles: 0 };
        const stock = simulateClockOnly(config, recordedWindows(feeds), period, 4, quiet, start);
        expectCycleProduction(stock, period, [8000, 9000, 9000, 9000]);
        expect(runClockOnBuild(config, feeds, period, quiet, start).stability_check.holds).toBe(true);
    });

    it("lets an iron melter's loaded calcite hand finish picking up after a payout", async () => {
        const raw = buildConfig("iron");
        const config = await parseConfig(JSON.stringify({
            ...raw,
            chests: raw.chests.map(chest => chest.id === 2
                ? { ...chest, item_filter: [{ item_name: { name: "calcite", quality: "normal" }, request_count: 1 }] } : chest),
            inserters: raw.inserters.map(arm => arm.id === 2
                ? { ...arm, prototype: "stack-inserter", stack_size: 2 } : arm),
        }));
        const feeds = lateIronFeeds(2041);
        // The chest supplies one calcite at a time. The hand starts filling on tick
        // 2,511 before the payout, then takes the second calcite at a box stock of 1,020.
        feeds.set("inserter:2", [OpenRange.from(1, 14), OpenRange.from(2509, 2522)]);
        const result = runClockOnBuild(config, feeds, 7200, quiet);
        expect(result.stability_check).toMatchObject({
            holds: true,
            fluid_balance: { verdict: "Steady", first: { met_quotas: true, pools: [{ made: 3000, draw: 3000 }] } },
        });
        expect(transfersOf(result, "inserter:2")).toBe(4);
        const period = 7200;
        const stock = simulateClockOnly(config, recordedWindows(feeds), period, 2, quiet, { warmup_window_cycles: 0 });
        const calcite = stock.inserters.find(arm => arm.inserter_id === "inserter:2")!;
        // In cycle 2 the payout fills the box between the first and second pickups.
        expect(calcite.held.slice(period + 2510, period + 2512)).toEqual([1, 2]);
    });

    it("uses the box before a payout on the tick an empty calcite hand picks up", async () => {
        const config = await parseConfig(JSON.stringify(buildConfig("iron")));
        // Finish the ore pickups early so the only pickup at the payout is the
        // calcite hand's. The payout moves the box from 20 to 1,020 on tick 2,511.
        const feeds = lateIronFeeds(2041, 2509);
        const period = 7200;
        const stock = simulateClockOnly(config, recordedWindows(feeds), period, 2, quiet, { warmup_window_cycles: 0 });
        const calcite = stock.inserters.find(arm => arm.inserter_id === "inserter:2")!;
        // The second cycle is the one where the payout reaches the limit.
        expect(calcite.held.slice(period + 2509, period + 2511)).toEqual([0, 1]);
        const { stability_check: stability } = runClockOnBuild(config, feeds, period, quiet);
        expect(stability).toMatchObject({
            holds: true,
            fluid_balance: { verdict: "Steady", first: { met_quotas: true, pools: [{ made: 3000, draw: 3000 }] } },
        });
    });

    it("keeps one caster draw of allowance before the first dry spell", async () => {
        const config = await parseConfig(JSON.stringify(buildConfig("iron")));
        const period = 7200;
        const stock = simulateClockOnly(config, {
            "inserter:1": [{ start: 1, end: period - 1 }],
            "inserter:2": [{ start: 1, end: period - 1 }],
        }, period, 1, quiet, { warmup_window_cycles: 0 });
        const [melter, caster] = stock.machines;
        const ore = stock.inserters.find(arm => arm.inserter_id === "inserter:1")!;
        // The caster draws without going dry. On tick 5,943 the box falls to
        // 980 (3,500 paid, 2,200 drawn, 320 downstream).
        const tick_at980 = 5943;
        const retry_tick = 5992;
        const starts = caster.crafts_started.slice(0, retry_tick);
        const draw_ticks = starts.flatMap((count, i) => count > (starts[i - 1] ?? 0) ? [i + 1] : []);
        expect(draw_ticks).toHaveLength(111);
        expect(draw_ticks.slice(1).every((tick, i) => tick - draw_ticks[i] <= 48)).toBe(true);
        expect(caster.crafts_started[tick_at980 - 1]).toBe(110);
        expect(melter.fluid_produced![tick_at980 - 1]).toBe(3500);
        // The allowance holds the ore hand until the next draw takes the box to 960.
        const first_pickup = ore.held.slice(tick_at980, retry_tick).findIndex(held => held > 0);
        expect(tick_at980 + 1 + first_pickup).toBe(retry_tick);
    });

    it("refuses a recurring pickup hold even when the repeat meets its fluid target", async () => {
        const config = await parseConfig(JSON.stringify(buildConfig("iron")));
        const period = 7200;
        const feeds = lateIronFeeds();
        feeds.delete("inserter:3");
        const ore = feeds.get("inserter:1")!;
        // The extra ore window opens while the box is still full in the settled repeat.
        ore.splice(3, 0, OpenRange.from(3200, 3202));
        expect(runClockOnBuild(config, feeds, period, quiet).stability_check).toMatchObject({
            actual_output_items: 3000,
            expected_output_items: 3000,
            holds: false,
            fluid_balance: {
                verdict: "Steady",
                period_ticks: period,
                first: { met_quotas: true, pools: [{ made: 3000, draw: 3000 }] },
                settling: { repeat_denied_pickups: 3 },
            },
        });
    });

    it("refuses a clock with a repeated empty-hand denial when the caster's output backs up", async () => {
        const raw = buildConfig("iron");
        const config = await parseConfig(JSON.stringify({
            ...raw,
            chests: raw.chests.map(chest => chest.id === 3
                ? { ...chest, type: "buffer-chest", storage_size: 1, item_filter: { name: "iron-plate", quality: "normal" } } : chest),
        }));
        const windows = new Map([
            ["inserter:1", [OpenRange.from(1, 7199)]],
            ["inserter:2", [OpenRange.from(1, 7199)]],
        ]);
        const { stability_check: stability } = runClockOnBuild(config, windows, 7200, quiet);
        expect(stability.holds).toBe(false);
        expect(stability.fluid_balance?.settling?.repeat_denied_pickups).toBeGreaterThan(0);
        expect(exhaustiveStartPhases(config, windows, 7200, quiet)).toMatchObject({
            holds: false, proven: true, failed_start_offset: 0,
        });
    });

    it("keeps the selected clock when a later fluid run does not hold", async () => {
        const config = await parseConfig(JSON.stringify(buildConfig("iron")));
        const planned = generateClockForConfig(config, { logger: quiet, lane_hand_room: "always" });
        const existing = runClockOnBuild(config, windowsOf(planned), planned.simulation_duration.ticks, quiet);
        expect(existing.stability_check.holds).toBe(true);

        const real = currentRunBackend()!;
        let tested = false;
        let observed_owner: typeof real | undefined;
        let held: boolean | undefined;
        const wrapper: typeof real = {
            ...real,
            core: { run(request) {
                const { options }: { options: string } = JSON.parse(request);
                const { disturbance_trial }: Pick<RunOptions, "disturbance_trial"> = JSON.parse(options);
                if (tested || disturbance_trial?.loss.kind !== "none") return real.core.run(request);
                tested = true;
                // Give the loss-free follow-up the refusal from a real run after the primary has held.
                observed_owner = backendOwner(currentRunBackend()!);
                const curtailed = lateIronFeeds();
                curtailed.set("inserter:1", [OpenRange.from(1, 1)]);
                const refusal = runClockOnBuild(config, curtailed, 7200, quiet);
                held = refusal.stability_check.holds;
                const answer = JSON.parse(real.core.run(request));
                answer.fields.stability_check.holds = refusal.stability_check.holds;
                return JSON.stringify(answer);
            } },
        };
        installRunBackend(wrapper);
        try {
            const after = generateClockAlternatives(config, { logger: quiet });
            expect(tested).toBe(true);
            expect(observed_owner).toBe(wrapper);
            expect(held).toBe(false);
            const selected = after.alternatives[after.selected_index];
            expect(selected.verdict).toBe("stable");
            expect(selected.result.clock_windows).toEqual(planned.clock_windows);
        } finally {
            installRunBackend(real);
        }
        expect(currentRunBackend()).toBe(real);
    });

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
                { ingredient: itemRef(`${metal}-ore`), stack_size: 4, sharing: "shared" },
                { ingredient: itemRef(`${metal}-ore`), stack_size: 4, sharing: "per_copy" },
            ] }],
            inserters: raw.inserters.map(arm => arm.id === 1 ? { ...arm, prototype: "stack-inserter", quality: "legendary",
                stack_size: 16, source: { type: "belt", id: 1 } } : arm),
        }));
        expect(() => validateConfig(config, { logger: quiet })).toThrow(new FluidModelError("SharedLanes"));
    });

    const oreBelt = (...lanes: Parameters<typeof fluidRateBeltConfig>[0]) =>
        parseConfig(JSON.stringify({ ...fluidRateBeltConfig(lanes), format: 2 }));

    it("clocks copies with an empty belt lane as if the lane were stated per copy", async () => {
        const answersOf = (config: Config) => {
            const clock = generateClockForConfig(config, { logger: quiet, verify_as_built: true });
            return { check: validateConfig(config, { logger: quiet }), windows: clock.clock_windows, ticks: clock.simulation_duration.ticks,
                stability: clock.stability_check };
        };
        const control = answersOf(await oreBelt({ ore: true, sharing: "per_copy" }, { ore: false, sharing: "per_copy" }));
        expect(control.stability).toMatchObject({ holds: true, as_built: { holds: true } });
        expect(answersOf(await oreBelt({ ore: true, sharing: "per_copy" }, { ore: false }))).toEqual(control);
        expect(answersOf(await oreBelt({ ore: false, sharing: "shared" }, { ore: true, sharing: "per_copy" }))).toMatchObject({ stability: { holds: true } });
    });

    it.each(["shared", undefined] as const)("tells the user what to do about an ore lane the copies share (sharing: %s)", async sharing => {
        const config = await oreBelt({ ore: true, sharing }, { ore: false });
        const refusal = "Give each copy its own belt lanes and set Sharing to Per copy on them: a fluid setpoint cannot use lanes that copies share.";
        expect(() => validateConfig(config, { logger: quiet })).toThrow(refusal);
        expect(() => generateClockForConfig(config, { logger: quiet })).toThrow(refusal);
    });

    it.each(["iron", "copper"] as const)("offers molten %s for the whole paste", metal => {
        const { build, target } = paste(metal);
        expect(build.fluid_products ?? []).toContainEqual(target.item);
        expect(build.suggested_target).toMatchObject({ target: { item: target.item }, product_kind: "fluid" });
    });

    it("checks a native candidate with a fluid consumer and real solid arms", () => {
        const config = { ...buildConfig("iron"), research: undefined, format: undefined };
        expect(config.fluid_topology?.machines[0].boxes[0].capacity).toMatchObject({ kind: "unresolved" });
        const request = { kind: "prepare_only", config: JSON.stringify(config), options: '{"plan":true}' };
        const answer = JSON.parse(currentRunBackend()!.core.run(JSON.stringify(request)));
        expect(answer, answer.refused).toMatchObject({ ok: true, kind: "prepare_only", plan: { window_cycle_ticks: expect.any(Number) } });
    });

    it("checks a repeating 17.5 fluid/s clock with fractional feed budgets", async () => {
        const config = await parseConfig(JSON.stringify(buildConfig("iron", 17.5)));
        const checked = validateConfig(config, { logger: quiet });
        expect(checked.fluid_balance).toMatchObject({
            verdict: "Steady", first: { met_quotas: true, pools: [{ made: 21_000, draw: 21_000 }] },
        });
    });

    it("checks molten iron with the unscheduled plate arm running free", async () => {
        const raw = buildConfig("iron");
        // A one-tick plate window would starve the draw if Check applied it to this unscheduled arm.
        const config = await parseConfig(JSON.stringify({
            ...raw,
            inserters: raw.inserters.map(arm => arm.id === 3 ? { ...arm, overrides: {
                enable_control: { mode: "CLOCKED", ranges: [{ start: 1, end: 1 }] },
            } } : arm),
        }));
        const check = coreFluidCheck(config);
        expect(check.fluid_balance).toMatchObject({ verdict: "Steady", first: { met_quotas: true } });
    });

    it.each(["iron", "copper"] as const)("still refuses the unmodeled %s producer when the build consumes its fluid", async metal => {
        const config = await parseConfig(JSON.stringify(fluidRateHandConfig(metal)));
        const { fluid_topology: _topology, ...unmodeled } = config;
        expect(() => coreFluidCheck(unmodeled)).toThrow(expect.objectContaining({
            message: "There is no plan for this build. The clock generator cannot clock that yet.",
            cause: expect.objectContaining({ message: expect.stringContaining(`recipe ${metal}-ore-melting: no item product`) }),
        }));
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
            const hand_clock = generateClockForConfig(hand, { logger: quiet, verify_as_built: true });
            expect(hand_clock.clock_windows).toEqual(clock.clock_windows);
            expect(hand_clock.stability_check).toEqual(clock.stability_check);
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
            const stockChange = (item: string) => (new ItemMap(melter?.closing_items).get(itemRef(item)) ?? 0)
                - (new ItemMap(melter?.opening_items).get(itemRef(item)) ?? 0);
            expect(melter).toBeDefined();
            expect(transfersOf(clock, "inserter:1")! - stockChange(`${metal}-ore`)).toBeCloseTo(200 * ticks / 7200);
            expect(transfersOf(clock, "inserter:2")! - stockChange("calcite")).toBeCloseTo(4 * ticks / 7200);
            expect(transfersOf(clock, "inserter:3")).toBeCloseTo(450 * ticks / 7200);
        });

    it.each(["iron", "copper"] as const)("distinguishes starvation and blockage on the %s clock", async metal => {
        const config = await parseConfig(JSON.stringify(buildConfig(metal)));
        const clock = generateClockForConfig(config, { logger: quiet, verify_as_built: true });
        const ticks = clock.simulation_duration.ticks;
        const one_tick = [OpenRange.from(1, 1)];
        const reduced_ore = windowsOf(clock);
        reduced_ore.set("inserter:1", one_tick);
        const no_solid_sink = windowsOf(clock);
        no_solid_sink.set("inserter:3", one_tick);
        const cycles = metal === "iron" ? 1 : 10;
        expect(ticks).toBe(7200);
        const starved = runClockOnBuild(config, reduced_ore, ticks, quiet,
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
        const blocked = runClockOnBuild(config, no_solid_sink, ticks, quiet);
        const blocked_balance = blocked.stability_check.fluid_balance;
        expect(blocked.stability_check.holds).toBe(false);
        if (metal === "iron") {
            // The iron melter's limit holds the feeds before the whole pool runs out of room.
            expect(blocked_balance?.first.pools[0].made).toBeLessThan(3000);
            expect(blocked_balance?.first.pools[0].output_blockage).toBeNull();
        } else {
            expect(blocked_balance?.exhausted_buffer ?? blocked_balance).toMatchObject({
                first: { pools: [{ starvation: null, output_blockage: expect.any(Number) }] },
            });
        }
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
        const above_ceiling = { ...constrained, setpoint: { ...constrained.setpoint, items_per_second: 17 } };
        expect(() => validateConfig(above_ceiling, { logger: quiet })).toThrow(new FluidModelError("InfeasibleQuota"));
        expect(() => validateConfig(constrained, { logger: quiet })).toThrow(new FluidModelError("InfeasibleQuota"));
        const half = { ...constrained, setpoint: { ...constrained.setpoint, items_per_second: 12.5 } };
        const clock = generateClockForConfig(half, { logger: quiet, verify_as_built: true });
        expect(clock.stability_check).toMatchObject({ holds: true, as_built: { holds: true } });
        const ticks = clock.simulation_duration.ticks;
        const baseline_balance = baseline.stability_check.fluid_balance!;
        const half_balance = clock.stability_check.fluid_balance!;
        const startsPerTick = (balance: typeof half_balance) => balance.first.machines.find(machine => machine.id === "machine:2")!.starts
            / balance.period_ticks;
        expect(startsPerTick(half_balance)).toBeCloseTo(startsPerTick(baseline_balance) / 2, 12);
        expect(half_balance.first.pools[0].draw / half_balance.period_ticks * 60).toBe(12.5);
        expect(transfersOf(clock, "inserter:1")).toBeCloseTo(100 * ticks / 7200);
        expect(transfersOf(clock, "inserter:2")).toBeCloseTo(2 * ticks / 7200);
        expect(clock.clock_windows["inserter:1"]).not.toEqual(baseline.clock_windows["inserter:1"]);
    });

    it.each(["iron", "copper"] as const)("reports an unresolved %s capacity for a changed effective recipe profile", async metal => {
        const raw = buildConfig(metal);
        const config = await parseConfig(JSON.stringify(raw));
        const machines = config.machines.map(machine => machine.recipe.name === `casting-${metal}`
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
        const without_caster = { ...config,
            machines: config.machines.filter(machine => machine.id !== 2),
            inserters: config.inserters.filter(arm => arm.source.type !== "machine"),
        };
        expect(() => validateConfig(without_caster, { logger: quiet }))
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
