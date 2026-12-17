import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Config } from "../config";
import { expect, it, vi } from "vitest";
import { parseConfig } from "../config/loader";
import { generateClockAlternatives, planClockAlternatives, runClockAlternativeTask, type ClockAlternative, type ClockAlternativeRun } from "./alternatives";
import { publishFindRun } from "./find-production-preview";
import { qualifiesAtOutputWait, withInternalTerminalSwingCount, withOutputSwingPass, withOutputWaitEvidence, type OutputSwingPass } from "./output-swing-pass";
import { outputSwingLimitOf } from "./plan/output-swing-limit";
import { verdictWithCopies } from "./copies-verdict";
import { currentRunBackend, requestOf } from "./plan/run-backend";
import { quiet } from "./generate-blueprint-test-helpers";
import * as pricing from "./priced-proof";
import * as swing from "./output-swing-pass";

const options = { logger: quiet, factorio_states: false, fuel_consumption_view: false };

async function isolatedPair() {
    return parseConfig(JSON.stringify({
        setpoint: { item: { name: "copper-cable", quality: "normal" }, copies: 2, items_per_second: 60, copy_offset: { x: 4, y: 0 } },
        machines: [{ id: 1, prototype: "assembling-machine-3", recipe: { name: "copper-cable", quality: 'normal' as const }, crafting_speed: 7.5, productivity: 0, position: { x: 0, y: 0 } }],
        chests: [{ id: 1, type: "infinity-chest", position: { x: 0, y: -3 },
            item_filter: [{ item_name: { name: "copper-plate", quality: "normal" }, request_count: 100 }] }],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "copper-cable", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "copper-cable", quality: "normal" }, stack_size: 4 }] }],
        inserters: [
            { id: 1, prototype: "stack-inserter", quality: "legendary", stack_size: 16, position: { x: 0, y: -2 },
                overrides: { enable_control: { mode: "ALWAYS" } }, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 } },
            { id: 2, prototype: "stack-inserter", quality: "legendary", stack_size: 16, position: { x: 0, y: 2 },
                overrides: { enable_control: { mode: "ALWAYS" } }, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 } },
        ],
        output_lines: {
            copies: 2,
            lines: [
                { id: "upstream buffer", length: 256 },
                { id: "downstream buffer", length: 256 },
                { id: "upstream main", length: 256, feeds: "downstream main" },
                { id: "downstream main", length: 1024, feeds: "loader" },
                { id: "loader", length: 128, end: "loader" },
            ],
            side_loads: [
                { sender: "upstream buffer", receiver: "upstream main", side: "downstream", onto: "belt" },
                { sender: "downstream buffer", receiver: "downstream main", side: "downstream", onto: "belt" },
            ],
            splitters: [],
            drops: [
                { copy: 1, inserter: 2, entity: null, line: "upstream buffer", spot: 128 },
                { copy: 2, inserter: 2, entity: null, line: "downstream buffer", spot: 128 },
            ],
            terminal_lanes: [{ belt: 1, lane: 1, physical: 1, line: "loader" }],
            fallbacks: [],
        },
    }));
}

interface Judged {
    identity: string;
    clock: ClockAlternative;
}

function clocksOf(config: Config, pass?: OutputSwingPass): Judged[] {
    return withOutputWaitEvidence(config, () => {
        const plan = planClockAlternatives(config, options, undefined, pass);
        const list = (maker: string, clocks: readonly ClockAlternative[] = []) => clocks.map(clock => ({
            identity: JSON.stringify([maker, clock.result.used_terminal_swing_count, clock.strategy,
                clock.result.simulation_duration.ticks, clock.result.clock_windows]),
            clock,
        }));
        return [...list("primary", plan.primary?.alternatives),
            ...plan.tasks.filter(task => !task.coordinated_sources && !task.explored).flatMap(task =>
                list(task.id, runClockAlternativeTask(config, plan.context, task.id, options)?.alternatives))];
    });
}

function falseSkips(unpruned: readonly Judged[], pruned: readonly Judged[], wait: number) {
    const eligible = new Set(pruned.map(clock => clock.identity));
    return unpruned.filter(({ identity, clock }) => qualifiesAtOutputWait(clock, wait) && !eligible.has(identity));
}

it("records a wait when two isolated buffers put full hands at the same phase", async () => {
    const config = await isolatedPair();
    const prepared = requestOf(config, { logger: quiet });
    const answer = JSON.parse(currentRunBackend()!.core.run(JSON.stringify({
        kind: "output_swing_limit", config: prepared.config_text, options: "{}",
    })));
    expect(answer).toMatchObject({ ok: true, bound: { through_count: 12, wait: 6, swing_ticks: 12 } });

    const made = generateClockAlternatives(config, options);
    const selected = made.alternatives[made.selected_index];
    expect(selected).toBeDefined();
    expect(selected.insights.find(insight => insight.id === "output-swing-limit")?.what)
        .toBe("This clock holds with up to 12 ticks of wait.");
    const { clock_windows: windows, simulation_duration, stability_check } = selected.result;
    const { holds, lane_check } = verdictWithCopies({ config, windows, window_cycle_ticks: simulation_duration.ticks, expected_output_items: stability_check.expected_output_items },
        () => true, false, "isolated buffers", quiet);
    const waits = lane_check.judgement?.output_lines?.waits ?? [];
    expect(holds).toBe(true);
    expect(waits.some(wait => wait.copy === 2 && wait.recovery !== "open" && wait.recovery - wait.start >= answer.bound.wait)).toBe(true);
}, 120_000);

it("prices the selected clock once after closing Find and discarding an output wait pass", async () => {
    const config = await isolatedPair();
    const nextPass = vi.spyOn(swing, "nextOutputSwingPass");
    const arrivals: ClockAlternativeRun[] = [];
    const examined = vi.fn();
    const price = vi.spyOn(pricing, "priceClockLedger").mockImplementation(() => {
        const count = examined.mock.calls.length;
        expect(count).toBeGreaterThan(0);
        // Even a proof that revisits an observed candidate cannot publish another Find event.
        arrivals.forEach(publishFindRun);
        expect(examined).toHaveBeenCalledTimes(count);
        return undefined;
    });
    try {
        const made = generateClockAlternatives(config, { ...options, prove_selected_clock: true,
            on_clock_arrival: run => arrivals.push(run), find_preview: { run: "priced-proof", on_examined: examined } });
        expect(nextPass).toHaveBeenCalled();
        expect(price).toHaveBeenCalledExactlyOnceWith(made.alternatives[made.selected_index].assessment.proof_ledger);
        expect(nextPass.mock.invocationCallOrder.at(-1)!).toBeLessThan(price.mock.invocationCallOrder[0]);
    } finally {
        price.mockRestore();
        nextPass.mockRestore();
    }
}, 120_000);

it("prunes a clock with the production bound and detects an intentionally false skip", async () => {
    const config = await isolatedPair();
    const limit = outputSwingLimitOf(config)!;
    expect(limit).toBeDefined();
    const unpruned = clocksOf(config);
    expect(unpruned.some(({ clock }) => qualifiesAtOutputWait(clock, limit.swing_ticks))).toBe(true);
    const first = clocksOf(config, { limit, wait: 0 });
    const first_ids = new Set(first.map(clock => clock.identity));
    expect(unpruned.some(clock => !first_ids.has(clock.identity))).toBe(true);
    for (const wait of [0, limit.wait, limit.swing_ticks]) {
        const pruned = wait === 0 ? first : clocksOf(config, { limit, wait });
        expect(falseSkips(unpruned, pruned, wait).map(clock => clock.identity)).toEqual([]);
    }
    const wrong = clocksOf(config, { limit: { ...limit, wait: limit.wait + limit.swing_ticks }, wait: limit.swing_ticks });
    expect(falseSkips(unpruned, wrong, limit.swing_ticks).length).toBeGreaterThan(0);
    for (const { clock } of unpruned) {
        if (clock.verdict === "unstable" || clock.result.used_terminal_swing_count > limit.through_count
            || clock.result.output_cycle_plan.fractional_swings_enabled) continue;
        expect(clock.judged_output_wait === "open" || (clock.judged_output_wait ?? -1) >= limit.wait).toBe(true);
    }
}, 120_000);

it("preserves forced counts and honors a permitted internal count above the plan", async () => {
    const config = await isolatedPair();
    const limit = outputSwingLimitOf(config)!;
    const forced = { ...config, overrides: { ...config.overrides, terminal_swing_count: 1 } };
    expect(outputSwingLimitOf(forced)).toBeUndefined();

    const count = limit.through_count + 1;
    const internal = withInternalTerminalSwingCount(config, count);
    const read = (asked: Config) => {
        const request = withOutputSwingPass(config, { limit, wait: 0 },
            () => requestOf(asked, { factorio_states: false }, { plan_marks: true, output_cycle_plan: true }));
        return JSON.parse(currentRunBackend()!.core.run(request.text));
    };
    const forced_answer = read(forced);
    expect(forced_answer).toMatchObject({ ok: true, plan_marks: { planned_terminal_swing_count: 1 },
        output_cycle_plan: { terminal_swing_count_overridden: true } });
    expect(forced_answer.plan_marks.output_swing_pruning).toBeUndefined();
    const internal_answer = read(internal);
    expect(internal_answer).toMatchObject({ ok: true, plan_marks: { planned_terminal_swing_count: count,
        output_swing_pruning: { wait: 0, skipped: Array.from({ length: limit.through_count }, (_, index) => index + 1) } },
        output_cycle_plan: { terminal_swing_count_overridden: false } });
    expect(read(withInternalTerminalSwingCount(config, 1))).toMatchObject({ ok: false, refused: "NO_ALLOWED_OUTPUT_SWING_COUNT" });
}, 120_000);

it("leaves untrusted tiers, small stacks and upstream joins eligible", async () => {
    const config = await isolatedPair();
    const full = config.output_lines!;
    if (!("drops" in full)) throw new Error("Expected a graph");
    expect(outputSwingLimitOf({ ...config, belts: [{ ...config.belts[0], type: "express-transport-belt" }] })).toBeUndefined();
    expect(outputSwingLimitOf({ ...config, belts: [{ ...config.belts[0], lanes: [{ ...config.belts[0].lanes[0], stack_size: 1 }, config.belts[0].lanes[1]] }] })).toBeUndefined();
    expect(outputSwingLimitOf({ ...config, output_lines: { ...full,
        side_loads: full.side_loads.map(load => ({ ...load, side: "upstream" })) } })).toBeUndefined();
});

const converted = [
    "science/automation/automation-240.json",
    "intermediates/flying-robot-frame/flying-robot-frame-80.json",
    "smelting/iron-plate/iron-plate-80-car-chest.json",
    "smelting/lithium-plate/lithium-plate-80-silo-chest.json",
    "science/logistic/logistic-240.json",
    "science/military/military-240.json",
    "science/utility/utility-120-processing-unit-and-lds-on-one-belt.json",
] as const;

it.each(converted)("preserves every offered clock where the geometry is outside the proven scope (%s)", async sample => {
    const root = resolve(__dirname, "../..");
    const { output_belt: _hand, ...config } = JSON.parse(readFileSync(resolve(root, "resources/config-samples", sample), "utf-8"));
    const output_lines = JSON.parse(readFileSync(resolve(root, "src/entities/belt/join/fixtures/converted-output-lines", sample.split("/").at(-1)!), "utf-8"));
    const parsed = await parseConfig(JSON.stringify({ ...config, output_lines }));
    // Both paths have the identical eligible universe when Rust returns unknown.
    expect(outputSwingLimitOf(parsed)).toBeUndefined();
    const plan = planClockAlternatives(parsed, options);
    expect(plan.context.output_swing_skipped).toBeUndefined();
    expect(plan.primary?.alternatives.length).toBeGreaterThan(0);
}, 120_000);
