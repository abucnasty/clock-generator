import { afterEach, describe, expect, it, vi } from "vitest";
import { capturePreflightRefusal } from "../../../tests/crafting/plan/preflight-test-helpers";
import { blueprintFileFor, generateClockForConfig } from "../../browser";
import type { FactorioBlueprint } from "../../blueprints/blueprint";
import { loadConfigFromFile } from "../../config/loader";
import { config_paths } from "../../config/config-paths";
import { ConfigSchema, type Config } from "../../config/schema";
import type { EnableControlOverrideConfig } from "../../config/schema-entities";
import { clockPosition } from "../../common/clock-position";
import { automationRow } from "../../test-data/automation-row";
import { currentRunBackend } from "../plan/run-backend";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { validateConfig } from "../plan/validate-config";
import { windowMap } from "../installation";
import { recordSimulationTimeline } from "../run-log/record-timeline";
import { deciderBuildOrderOf } from "../trial/trial-core";
import { finishedClockOf, startPlacesOf } from "../trial/selected-clock-check";
import { generateClockAlternatives } from "./alternatives";
import { isOfAnotherStrategy } from "../../../tests/crafting/backward-scheduling-test-helpers";
import { runTightenSelectedTask, tightenSelectedInputOf } from "./alternatives-tasks";
import { runCheckSelectedTask } from "./selected-check-task";

const quiet = { log() {}, info() {}, warn() {}, error() {}, debug() {} };
const item = (name: string) => ({ name, quality: "normal" });
const generated = (config: Config) => generateClockAlternatives(config, { logger: quiet });
const user = (start: number, end: number, window_cycle_ticks?: number) =>
    ({ mode: "CLOCKED", ranges: [{ start, end }], ...(window_cycle_ticks !== undefined && { window_cycle_ticks }) }) satisfies EnableControlOverrideConfig;

const row = () => automationRow({ machines: 1, pitch: 9, items_per_second: 80 / 3 });
/** The row with its input inserter taking from an infinity chest in place of the belt */
const chestFed = () => {
    const base = row();
    const item_filter = ["iron-gear-wheel", "copper-plate"].map(name => ({ item_name: item(name), request_count: 100 }));
    return { ...base, chests: [{ id: 1, type: "infinity-chest", item_filter }], inserters: [{ ...base.inserters[0], source: { type: "chest", id: 1 } }, ...base.inserters.slice(1)] };
};
/** A biochamber that inserter 2 brings nutrients as fuel only, and that inserter 4 clears of a by-product */
const jelly = (machine: object = {}, by_product: object = {}, items_per_second = 1) => {
    const belts = ["jellynut", "nutrients", "jelly", "jellynut-seed"].map((name, index) => {
        const lane = { ingredient: item(name), stack_size: 4, ...(index < 2 && { lane_end: { kind: "infinite" } }) };
        return { id: index + 1, type: "turbo-transport-belt", lanes: [lane, lane] };
    });
    const chamber = { type: "machine", id: 1 }, stack = { stack_size: 16, prototype: "stack-inserter", quality: "legendary" };
    return {
        setpoint: { item: item("jelly"), items_per_second, copies: 1 }, belts, chests: [],
        machines: [{ id: 1, recipe: item("jellynut-processing"), prototype: "biochamber", crafting_speed: 2, productivity: 0, ...machine }],
        inserters: [
            ...[1, 2].map(id => ({ id, source: { type: "belt", id, near_lane: 1 }, sink: chamber, ...stack })),
            ...[3, 4].map(id => ({ id, source: chamber, sink: { type: "belt", id }, filters: [item(belts[id - 1].lanes[0].ingredient.name)], ...stack, ...(id === 4 && by_product) })),
        ],
    };
};
const sample = (path: string) => () => loadConfigFromFile(`${config_paths.AUTOMATION_SCIENCE_240.replace(/science\/.*/, "")}${path}`);
const intoMachine = sample("smelting/stone-brick/stone-brick-120-drill-direct-insert.json"), intoChest = sample("smelting/iron-plate/iron-plate-80-car-chest.json");

/** The build with the control on the inserter or drill of this key */
async function controlled(make: () => unknown, key: string, enable_control: EnableControlOverrideConfig): Promise<Config> {
    const base = structuredClone(await make()) as Config, [kind, id] = key.split(":");
    const entity = kind === "drill" ? base.drills!.configs.find(it => it.id === Number(id)) : base.inserters.find((it, index) => (it.id ?? index + 1) === Number(id));
    entity!.overrides = { ...entity!.overrides, enable_control };
    return ConfigSchema.parse(base);
}

const waveOf = (ticks: number, isOpen: (tick: number) => boolean) => Array.from({ length: ticks }, (_, tick) => isOpen(tick) ? "1" : "0").join("");
/** What the user asked for, at each place of a count of `ticks` */
const usersWave = (control: ReturnType<typeof user>, cycle: number, ticks: number) =>
    waveOf(ticks, tick => control.ranges.some(({ start, end }) => tick % (control.window_cycle_ticks ?? cycle) >= start && tick % (control.window_cycle_ticks ?? cycle) <= end));

/**
 * When the one combinator of the blueprint tagged with the entity is on, at each place of its clock's count. The clock and
 * each modulo of it count from 1 (`CLOCK_FIRST_VALUE`), so a place is the constant less one.
 */
function blueprintWave({ blueprint }: { blueprint: FactorioBlueprint }, key: string, ticks: number, cycle: number, countAt = (tick: number) => tick): string {
    const [kind, id] = key.split(":");
    const deciders = blueprint.entities.filter(it => it.tags?.clock_generator?.[kind === "drill" ? "drills" : "inserters"]?.includes(Number(id)));
    expect(deciders.map(it => it.name)).toEqual(["decider-combinator"]);
    const modulus_of = new Map<string, number>(blueprint.entities.flatMap(it => {
        const conditions = it.name === "arithmetic-combinator" ? (it.control_behavior as { arithmetic_conditions: { operation: string; second_constant: number; output_signal: { name: string } } }).arithmetic_conditions : undefined;
        return conditions?.operation === "%" ? [[conditions.output_signal.name, conditions.second_constant] as const] : [];
    }));
    const { conditions } = (deciders[0].control_behavior as unknown as { decider_conditions: { conditions: { first_signal: { name: string }; comparator: string; constant: number; compare_type?: string }[] } }).decider_conditions;
    const holds = ({ first_signal, comparator, constant }: typeof conditions[number], tick: number) => {
        const place = countAt(tick) % (modulus_of.get(first_signal.name) ?? cycle) + 1;
        return comparator === "≥" ? place >= constant : comparator === "≤" ? place <= constant : comparator === "=" && place === constant;
    };
    // "and" binds before "or"
    const windows: (typeof conditions)[] = [];
    for (const condition of conditions) {
        if (windows.length > 0 && condition.compare_type === "and") windows[windows.length - 1].push(condition);
        else windows.push([condition]);
    }
    return waveOf(ticks, tick => windows.some(window => window.every(it => holds(it, tick))));
}

/** The controls of the entity in every run of a clock that `run` has the core make: the runs with no plan, driven by the enable windows alone */
function controlsRun(key: string, run: () => unknown) {
    const { core } = currentRunBackend()!;
    const calls = [vi.spyOn(core, "run"), ...(core.read ? [vi.spyOn(core as Required<typeof core>, "read")] : [])];
    const made = run();
    const configs = calls.flatMap(it => it.mock.calls).map(([request]) => JSON.parse((JSON.parse(request) as { config: string }).config) as Config);
    vi.restoreAllMocks();
    const controlOf = (config: Config, id: string) => [...config.inserters.map((it, index) => [`inserter:${it.id ?? index + 1}`, it] as const),
        ...(config.drills?.configs ?? []).map(it => [`drill:${it.id}`, it] as const)].find(([it]) => it === id)![1].overrides?.enable_control;
    const asBuilt = (config: Config) => config.inserters.some(it => it.overrides?.enable_control?.mode === "CLOCKED" && it.overrides.enable_control.decider_build_order !== undefined);
    return { made, controls: configs.filter(asBuilt).map(config => controlOf(config, key)) };
}
const controlWave = (control: EnableControlOverrideConfig | undefined, ticks: number) => {
    if (control?.mode !== "CLOCKED") throw Error("The run leaves the entity without the user's enable windows");
    return waveOf(ticks, tick => control.ranges.some(({ start, end }) => tick % control.window_cycle_ticks! >= start && tick % control.window_cycle_ticks! <= end));
};
const moved = (wave: string, ticks: number) => Array.from(wave, (_, at) => wave[(at + wave.length - ticks % wave.length) % wave.length]).join("");
const lcm = (a: number, b: number) => { let [x, y] = [a, b]; while (y > 0) [x, y] = [y, x % y]; return a / x * b; };

/** The clock lists the user's windows, and its blueprint opens in them */
function expectUsersWindows(result: BlueprintGenerationResult, key: string, control: ReturnType<typeof user>) {
    const cycle = result.simulation_duration.ticks, modulus = control.window_cycle_ticks ?? cycle, ticks = lcm(cycle, modulus);
    const clock = result.unplanned_inserter_clocks?.[key], listed = result.clock_windows[key];
    expect(clock).toMatchObject({ kind: "own-windows", modulus, own_clock: cycle % modulus !== 0 });
    expect(clock!.windows ?? [clock!.window]).toEqual(control.ranges.map(({ start, end }) => ({ start, end: Math.min(end, modulus - 1) })));
    if (clock!.own_clock) expect(listed).toBeUndefined();
    else expect(waveOf(cycle, tick => listed.some(({ start, end }) => tick >= start && tick <= end))).toBe(usersWave(control, cycle, cycle));
    for (const made of [result.blueprint, result.modulo_blueprint]) {
        if (made !== undefined) expect(blueprintWave({ blueprint: made }, key, ticks, cycle)).toBe(usersWave(control, cycle, ticks));
    }
    expect(result.always_on_reasons?.[key]).toBeUndefined();
}

afterEach(() => { vi.restoreAllMocks(); });

describe("an inserter or drill with enable windows of the user's opens in exactly these", () => {
    // one generation for each test: with Backward Scheduling as the last step it takes several seconds, more on a busy machine
    describe.each<[string, () => unknown, string]>([
        ["an inserter from a belt to a machine", row, "inserter:1"],
        ["an inserter from a machine to a belt", row, "inserter:2"],
        ["an inserter from an infinity chest to a machine", chestFed, "inserter:1"],
        ["an inserter that brings only fuel", jelly, "inserter:2"],
        ["an inserter that takes only a by-product", jelly, "inserter:4"],
        ["a drill into a machine", intoMachine, "drill:1"],
        ["a drill into a chest", intoChest, "drill:1"],
    ])("in every listed clock, its checks and its blueprint: %s", (_, make, key) => {
        it.each([
            ["ticks 0 to 9", user(0, 9)], ["ticks 0 to 9 of 50", user(0, 9, 50)], ["tick 0 of 5000", user(0, 0, 5000)],
        ])("%s", async (_windows, control) => {
            const config = await controlled(make, key, control);
            const { made, controls } = controlsRun(key, () => generated(config));
            const { alternatives } = made as ReturnType<typeof generated>;
            expect(alternatives.length).toBeGreaterThan(0);
            for (const { result } of alternatives) expectUsersWindows(result, key, control);
            // the verdicts and the wakeups are counted in these runs
            expect(controls.length).toBeGreaterThan(0);
            for (const checked of controls) {
                const modulus = checked?.mode === "CLOCKED" ? checked.window_cycle_ticks! : 0;
                if (!Number.isInteger(modulus)) continue;
                const wave = usersWave(control, modulus, modulus);
                expect(wave + wave).toContain(controlWave(checked, modulus));
            }
        });
    });

    it.each<[string, () => unknown, string, number]>([["an inserter", row, "inserter:1", 0.9375], ["a drill into a machine", intoMachine, "drill:1", 0.97],
        ["a drill into a chest", intoChest, "drill:1", 0.97]])("at each part of a tick that a fractional window cycle comes by: %s", async (_, make, key, rate) => {
        // touching windows, which leave the parts of a tick between them shut, and one that runs past the end
        const ranges = [[0, 0], [1, 1], [140, 200]].map(([start, end]) => ({ start, end })), config = await controlled(make, key, { mode: "CLOCKED", ranges });
        config.setpoint.items_per_second = Number(config.setpoint.items_per_second) * rate;
        const { made, controls } = controlsRun(key, () => generateClockForConfig(config, { logger: quiet, verify_as_built: true }));
        const result = made as BlueprintGenerationResult, cycle = result.simulation_duration.ticks, { clock: { window_cycle_ticks: p, scale: q }, blueprint } = result.subtick!;
        const waveOn = (windows: readonly { start: number; end: number }[]) => waveOf(p, tick => windows.some(({ start, end }) => clockPosition(tick, cycle) >= start - 1e-9 && clockPosition(tick, cycle) <= end + 1e-9));
        const users = waveOn(ranges);
        expect([controls.length > 0, waveOn(result.clock_windows[key])]).toEqual([true, users]);
        for (const checked of controls) expect(users + users).toContain(waveOn((checked as { ranges: typeof ranges }).ranges));
        // the decider reads the count times q, mod p and plus 1, two ticks late
        expect(blueprintWave({ blueprint }, key, p, p, tick => (tick + p - 1) * q)).toBe(users);
    });

    it("in a loop of machines", async () => {
        const config = await controlled(() => loadConfigFromFile(config_paths.AGRICULTURAL_SCIENCE_250), "inserter:5", user(0, 9, 50));
        for (const { result } of generated(config).alternatives) {
            expectUsersWindows(result, "inserter:5", user(0, 9, 50));
            expect(JSON.stringify(result.loop_windows ?? {})).not.toContain("inserter:5");
        }
    });

    it("whether the clock holds with them or not", async () => {
        const verdicts = async (make: () => unknown, key: string, control: EnableControlOverrideConfig) =>
            new Set(generated(await controlled(make, key, control)).alternatives.map(it => it.verdict));
        expect(await verdicts(row, "inserter:1", user(0, 9, 36))).toContain("stable");
        expect(await verdicts(row, "inserter:1", user(0, 0, 5000))).toEqual(new Set(["unstable"]));
        expect(await verdicts(intoMachine, "drill:1", user(0, 9))).toContain("stable");
        expect(await verdicts(intoMachine, "drill:1", user(0, 0, 5000))).toEqual(new Set(["unstable"]));
    });

    it("also after the search for narrower windows", async () => {
        const control = user(0, 9, 36), config = await controlled(row, "inserter:1", control);
        const selected = generated(config).alternatives.map(it => [it, tightenSelectedInputOf(it)] as const).filter(([, input]) => input !== undefined);
        const tightened = selected.flatMap(([, input]) => runTightenSelectedTask(config, input!, { logger: quiet })?.alternatives ?? []);
        expect(tightened.length).toBeGreaterThan(0);
        for (const { result } of tightened) expectUsersWindows(result, "inserter:1", control);
    });

    it.each<[string, () => unknown, string]>([["an inserter", row, "inserter:1"], ["a drill", intoMachine, "drill:1"]])(
        "from the first tick of the longer check as the blueprint's counter has it, on a counter of its own: %s", async (_, make, key) => {
            const control = user(0, 9, 50), config = await controlled(make, key, control);
            const { alternatives, selected_index } = generated(config);
            const { result } = alternatives[selected_index], clock = finishedClockOf(alternatives[selected_index])!, cycle = clock.window_cycle_ticks;
            expect(cycle % 50).not.toBe(0);
            const { controls } = controlsRun(key, () => runCheckSelectedTask(config, clock, { logger: quiet }));
            const ticks = lcm(cycle, 50), blueprint = blueprintWave(result, key, ticks, cycle);
            expect(blueprint).toBe(usersWave(control, cycle, ticks));
            const places = [0, ...startPlacesOf(clock.counter.ticks)];
            expect(controls.length).toBeGreaterThan(0);
            // the count stands at the place at tick 0, and the circuit network brings it two ticks later
            controls.forEach((checked, run) => expect(controlWave(checked, ticks), `run ${run}`).toBe(moved(blueprint, ticks - places[run] + 2)));
        });

    it("on one combinator for the drills and one for the inserters that have the same", async () => {
        const base = await controlled(intoMachine, "drill:1", user(0, 9, 50));
        base.inserters[0].overrides = { enable_control: user(0, 9, 50) };
        for (const { result } of generated(base).alternatives) {
            expectUsersWindows(result, "drill:1", user(0, 9, 50));
            expectUsersWindows(result, "inserter:1", user(0, 9, 50));
            const { blueprint } = blueprintFileFor(result) as { blueprint?: FactorioBlueprint };
            const letters = (blueprint ?? result.blueprint).entities.flatMap(it => it.tags?.clock_generator?.drills ?? it.tags?.clock_generator?.inserters ? [/\(([A-Z])\)/.exec(it.player_description ?? "")?.[1]] : []);
            expect(letters).toEqual(expect.arrayContaining(["A", "B"]));
        }
        // the detailed recording of a clock builds them in the same order
        const { result } = generated(base).alternatives[0], window_cycle_ticks = result.simulation_duration.ticks;
        const order = deciderBuildOrderOf(base, windowMap(result.clock_windows), window_cycle_ticks);
        for (const key of ["drill:1", "inserter:1"]) {
            const { controls } = controlsRun(key, () => recordSimulationTimeline({ config: base, mode: "clock", window_cycle_ticks, windows: result.clock_windows,
                terminal_swing_count: result.used_terminal_swing_count, inserter_clocks: result.unplanned_inserter_clocks }));
            expect(controls).toEqual([expect.objectContaining({ decider_build_order: order[key] })]);
            expect(order[key]).toBeTypeOf("number");
        }
    });

    it.each<[string, () => unknown, string, string]>([
        ["fuel", () => jelly({ crafting_speed: 56.122, productivity: 150, energy_consumption_bonus: 100_000 }, {}, 60), "inserter:2", "Inserter 2 cannot keep up"],
        ["a by-product", () => jelly({ crafting_speed: 400 }, { prototype: "inserter", quality: "normal", stack_size: 1 }, 60), "inserter:4", "Inserter 4 cannot keep up"],
    ])("where the generator can make no clock for its %s", async (_, make, key, refusal) => {
        expect(() => generated(ConfigSchema.parse(make()))).toThrow(refusal);
        const { alternatives } = generated(await controlled(make, key, user(0, 9, 20)));
        expect(alternatives.length).toBeGreaterThan(0);
        for (const { result } of alternatives) expectUsersWindows(result, key, user(0, 9, 20));
    });

    it("without a window cycle as with the clock's own named, where that is several output cycles", () => {
        const arm = { prototype: "stack-inserter", quality: "legendary", stack_size: 16 }, chest = (id: number) => ({ type: "chest", id });
        const recycler = (window_cycle_ticks?: number) => ConfigSchema.parse({
            format: 2, setpoint: { item: item("electronic-circuit"), items_per_second: 1, copies: 1, counts: "destroyed" }, belts: [],
            machines: [{ id: 1, recipe: item("electronic-circuit-recycling"), prototype: "recycler", crafting_speed: 1, productivity: 0, result_target: chest(14) }],
            chests: [{ id: 1, type: "infinity-chest", item_filter: [{ item_name: item("electronic-circuit"), request_count: 100 }] },
                { id: 2, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }, { id: 14, type: "car" }],
            inserters: [
                { id: 1, source: chest(1), sink: { type: "machine", id: 1 }, ...arm, filters: [item("electronic-circuit")], overrides: { enable_control: user(1921, 1960, window_cycle_ticks) } },
                ...["iron-plate", "copper-cable"].map((name, index) => ({ id: index + 2, source: chest(14), sink: chest(2), ...arm, filters: [item(name)] })),
            ],
        });
        // Backward Scheduling reads windows without a window cycle as none that it can keep, and makes no clock
        const clocks = (window_cycle_ticks?: number) => generated(recycler(window_cycle_ticks)).alternatives.filter(isOfAnotherStrategy).map(({ id, verdict, result }) =>
            ({ id, verdict, windows: result.clock_windows, wakeups: result.stability_check.as_built?.wake_ups?.wake_ups_per_minute }));
        const named = clocks(3840);
        expect(named.length).toBeGreaterThan(0);
        expect(clocks()).toEqual(named);
    });
});

describe("a drill whose own enable windows can never open", () => {
    const closed = (cycle: number) => `Drill 1 has its own enable windows, but none of them can open in the period of ${cycle} ticks: `
        + `set a window within ticks 0 to ${cycle - 1}, or remove the enable windows.`;

    it.each([["a machine", intoMachine], ["a chest", intoChest]])("is refused before anything is simulated: into %s", async (_, make) => {
        const config = await controlled(make, "drill:1", user(200, 210, 120));
        for (const maker of [(build: Config) => validateConfig(build), generated, (build: Config) => generateClockForConfig(build, { logger: quiet })]) {
            const { error, asked } = capturePreflightRefusal(() => maker(structuredClone(config)));
            expect([(error as Error).message, asked.length]).toEqual([closed(120), 0]);
        }
    });

    it("without a window cycle, is refused where no clock's window cycle holds one", async () => {
        const config = await controlled(intoMachine, "drill:1", user(90_000, 90_010));
        expect(() => validateConfig(config)).not.toThrow();
        expect(() => generated(config)).toThrow(/^Drill 1 has its own enable windows, but none of them can open in the period of/);
    });
});
