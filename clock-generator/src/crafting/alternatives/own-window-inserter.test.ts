import { afterEach, describe, expect, it, vi } from "vitest";
import { capturePreflightRefusal } from "../../../tests/crafting/plan/preflight-test-helpers";
import { runBuild } from "../plan/unclocked-run-build";
import { validateConfig } from "../plan/validate-config";
import { blueprintFileFor, generateClockForConfig, generateClockWithSwingBackoff } from "../../browser";
import { generateClockAlternatives } from "./alternatives";
import { isOfAnotherStrategy } from "../../../tests/crafting/backward-scheduling-test-helpers";
import { runCheckSelectedTask } from "./selected-check-task";
import { runTightenSelectedTask, tightenSelectedInputOf } from "./alternatives-tasks";
import { outsideSupplyOf, withoutOutsideSupply } from "../../config/outside-supply";
import { planRepeatedUnitConversion } from "../../config/repeated-unit-conversion";
import { ConfigSchema, type Config } from "../../config/schema";
import type { EnableControlOverrideConfig } from "../../config/schema-entities";
import { laneFactsOfConfig } from "../../entities/traits/build-traits";
import { automationRow } from "../../test-data/automation-row";
import { currentRunBackend } from "../plan/run-backend";
import { finishedClockOf, startPlacesOf } from "../trial/selected-clock-check";
import { laneFeedersOf } from "../shared-lanes/shared-lane-layout";
import { modelLanesOf } from "../shared-lanes/shared-lane-lanes";

const quiet = { log() {}, info() {}, warn() {}, error() {}, debug() {} };
const gear = { name: "iron-gear-wheel", quality: "normal" }, science = { name: "automation-science-pack", quality: "normal" };
const infinity = { type: "infinity-chest", item_filter: [{ item_name: gear, request_count: 100 }] };
const stacks = (slots: number) => Array.from({ length: slots }, (_, slot) => ({ slot: slot + 1, item: gear, count: 100 }));
const WINDOWS = { mode: "CLOCKED", ranges: [{ start: 0, end: 9 }], window_cycle_ticks: 120 } as const satisfies EnableControlOverrideConfig;

/** One assembler fed by belt 1, which inserter 1 fills from chest 1 under `enable_control` */
function fed(chest: object, enable_control?: EnableControlOverrideConfig, { belt = 1, item = gear, ...row }: { belt?: number; item?: typeof gear } & Partial<Parameters<typeof automationRow>[0]> = {}): Config {
    const base = automationRow({ machines: 1, pitch: 9, items_per_second: 80 / 3, ...row });
    return ConfigSchema.parse({
        ...base,
        // the output belt is one that entities outside the build take from, where the inserter drops onto it
        belts: base.belts.map(it => belt === 2 && it.id === 2 ? { ...it, strategy: "export", lanes: it.lanes.map(lane => ({ ...lane, consumption_per_second: 4 })) } : it),
        chests: [{ id: 1, ...chest }],
        inserters: [{ source: { type: "chest", id: 1 }, sink: { type: "belt", id: belt }, stack_size: 16, filters: [item], ...(enable_control && { overrides: { enable_control } }) }, ...base.inserters],
    });
}
const generated = (config: Config) => generateClockAlternatives(config, { logger: quiet });
// Backward Scheduling makes no clock beside windows whose period does not divide its own
const rate = (run: ReturnType<typeof generated>) => run.alternatives.filter(isOfAnotherStrategy).map(({ verdict, assessment }) => [verdict, assessment.items_per_second]);

afterEach(() => { vi.restoreAllMocks(); });

describe("an inserter with enable windows of its own, from a container that nothing fills onto a belt", () => {
    describe("is refused by Check and by the generation where the container never gets its items", () => {
        const unsourced = (name: string) =>
            `${name} is emptied, and nothing in the build puts items into it. Add an inserter, a drill or a recycler that fills it, or use an infinity chest that supplies its item.`;
        const unsourcedSilo = (name: string) =>
            `${name} is emptied, and nothing in the build puts items into it. Add an inserter or a drill that fills it, or use an infinity chest that supplies its item.`;

        it.each([
            ["Car 1", { type: "car" }, unsourced("Car 1")],
            ["Car 1", { type: "car", contents: stacks(80) }, unsourced("Car 1")],
            ["Tank 1", { type: "tank" }, unsourced("Tank 1")],
            ["Cargo wagon 1", { type: "cargo-wagon", contents: stacks(40) }, unsourced("Cargo wagon 1")],
            ["Rocket silo 1", { type: "rocket-silo" }, unsourcedSilo("Rocket silo 1")],
            ["Rocket silo 1", { type: "rocket-silo", contents: [{ item: gear, count: 100 }] }, unsourcedSilo("Rocket silo 1")],
            ["Chest 1", { type: "buffer-chest", storage_size: 48, item_filter: gear }, unsourced("Chest 1")],
            ["chest 1", { type: "infinity-chest", item_filter: [{ item_name: science, request_count: 100 }] },
                "Inserter 1 has its own enable windows, but nothing puts its items into chest 1: remove the enable windows, or take the items from an infinity chest that supplies them."],
        ])("%s: %j", (_name, chest, refusal) => {
            for (const belt of [1, 2]) {
                const config = fed(chest, WINDOWS, { belt });
                expect(() => validateConfig(config)).toThrow(new Error(refusal));
                expect(() => generated(config)).toThrow(new Error(refusal));
            }
        });
    });

    describe("keeps its windows where an infinity chest supplies it", () => {
        const enabledTicks = (windows: readonly { start: number; end: number }[], modulus: number) =>
            Array.from({ length: modulus }, (_, tick) => tick).filter(tick => windows.some(({ start, end }) => tick >= start && tick <= end));

        it.each<[string, EnableControlOverrideConfig, number | null, number[]]>([
            ["a window cycle that no clock's holds", WINDOWS, 120, [0, 9]],
            ["several windows", { ...WINDOWS, ranges: [{ start: 60, end: 64 }, { start: 0, end: 9 }] }, 120, [0, 9, 60, 64]],
            ["a window cycle that repeats within the clock's", { ...WINDOWS, window_cycle_ticks: 36 }, 36, [0, 9]],
            ["no window cycle: the clock's", { mode: "CLOCKED", ranges: [{ start: 0, end: 9 }] }, null, [0, 9]],
        ])("%s", (_, control, stated, ends) => {
            const config = fed(infinity, control);
            expect(() => validateConfig(config)).not.toThrow();
            const run = generated(config);
            // the belt stays supplied as its lanes state: neither more nor less than without the inserter's windows
            expect(rate(run)).toEqual(rate(generated(fed(infinity))));
            for (const { result } of run.alternatives) {
                const cycle = result.simulation_duration.ticks, modulus = stated ?? cycle;
                const user = Array.from({ length: ends.length / 2 }, (_, at) => ({ start: ends[2 * at], end: ends[2 * at + 1] }));
                const clock = result.unplanned_inserter_clocks?.["inserter:1"];
                expect(clock).toMatchObject({ modulus, own_clock: cycle % modulus !== 0 });
                expect(clock!.windows ?? [clock!.window]).toEqual(user);
                if (clock!.own_clock) expect(result.clock_windows["inserter:1"]).toBeUndefined();
                else expect(enabledTicks(result.clock_windows["inserter:1"], cycle)).toEqual(enabledTicks(
                    Array.from({ length: cycle / modulus }, (_, at) => user.map(({ start, end }) => ({ start: start + at * modulus, end: end + at * modulus }))).flat(), cycle));
                // one combinator, whose conditions read the windows on a count from 1
                const [combinator, ...others] = result.schedule.inserter_combinators.filter(it => it.inserter_ids.includes(1));
                expect(others).toEqual([]);
                const entity = result.blueprint.entities!.find(it => it.entity_number === combinator.entity_number)!;
                expect(JSON.stringify(entity)).toContain(`${user.length * (clock!.own_clock ? 1 : cycle / modulus)} enable window`);
                expect(result.always_on_reasons?.["inserter:1"]).toBeUndefined();
            }
            const { as_built } = run.alternatives[run.selected_index].result.stability_check;
            expect(as_built!.wake_ups!.inserters.map(it => it.inserter_id)).toEqual(["inserter:1", "inserter:2", "inserter:3"]);
            // the search for narrower windows leaves them as they are too
            const observed = run.alternatives.find(it => it.id === "takt_batches_observed")!;
            const tightened = runTightenSelectedTask(config, tightenSelectedInputOf(observed)!, { logger: quiet })!.alternatives[0].result;
            expect(tightened.clock_windows).not.toEqual(observed.result.clock_windows);
            expect(tightened.clock_windows["inserter:1"]).toEqual(observed.result.clock_windows["inserter:1"]);
            expect(tightened.unplanned_inserter_clocks).toEqual(observed.result.unplanned_inserter_clocks);
        });

        it.each([
            ["on a counter of its own", 120],
            ["on the clock's counter", 36],
        ])("in every run of the longer check of the selected clock, %s", (_, modulus) => {
            const config = fed(infinity, { ...WINDOWS, window_cycle_ticks: modulus });
            const { alternatives, selected_index } = generated(config);
            const clock = finishedClockOf(alternatives[selected_index])!;
            const own_counter = modulus === 120, cycle = clock.window_cycle_ticks;
            expect(cycle).toBe(72);
            const { core } = currentRunBackend()!;
            const calls = [vi.spyOn(core, "run"), ...(core.read ? [vi.spyOn(core as Required<typeof core>, "read")] : [])];
            expect(runCheckSelectedTask(config, clock, { logger: quiet })).toEqual({ answer: "holds" });
            const controls = calls.flatMap(it => it.mock.calls).map(([request]) =>
                (JSON.parse((JSON.parse(request) as { config: string }).config) as Config).inserters[0].overrides!.enable_control);
            // the start it is judged from, then every place the clock starts at on a full build
            const places = [0, ...startPlacesOf(clock.counter.ticks)];
            expect(controls).toHaveLength(places.length);
            controls.forEach((control, run) => {
                if (control?.mode !== "CLOCKED") throw Error(`Run ${run} leaves inserter 1 without its windows`);
                expect(control.window_cycle_ticks).toBe(own_counter ? modulus : cycle);
                // the windows start where the clock does, and the circuit network brings them two ticks later
                const moved = modulus + 2 - places[run] % modulus;
                const users = (own_counter ? [0] : [0, modulus]).map(start => ({ start, end: start + 9 }));
                expect(enabledTicks(control.ranges, control.window_cycle_ticks!)).toEqual(
                    enabledTicks(users, control.window_cycle_ticks!).map(tick => (tick + moved) % control.window_cycle_ticks!).sort((a, b) => a - b));
            });
        });

        it("onto an export belt", () => {
            const config = fed({ type: "infinity-chest", item_filter: [{ item_name: science, request_count: 100 }] }, WINDOWS, { belt: 2, item: science });
            expect(() => validateConfig(config)).not.toThrow();
            const { result } = generated(config).alternatives[0];
            expect(result.unplanned_inserter_clocks?.["inserter:1"]).toMatchObject({ modulus: 120, window: { start: 0, end: 9 } });
            expect(result.schedule.inserter_combinators.filter(it => it.inserter_ids.includes(1))).toHaveLength(1);
        });

        it("onto a belt that nothing takes from: the generation refuses it in the words of Check", () => {
            const config = fed({ type: "infinity-chest", item_filter: [{ item_name: science, request_count: 100 }] }, WINDOWS, { belt: 2, item: science });
            config.belts[1] = automationRow({ machines: 1, pitch: 9 }).belts[1];
            const refusal = "Inserter 1 puts automation-science-pack onto belt 2, but nothing in the configuration takes it off. "
                + "Make it an export belt with a consumption rate (items/s) on that lane.";
            expect(() => validateConfig(config)).toThrow(new Error(refusal));
            expect(() => generated(config)).toThrow(new Error(refusal));
        });

        it("in every copy, on input lanes that the copies share and the check runs", () => {
            const copies = { copies: 3, copy_offset: { x: 9, y: 0 } };
            const [with_windows, without] = [fed(infinity, WINDOWS, copies), fed(infinity, undefined, copies)];
            expect(modelLanesOf(with_windows)).toEqual(modelLanesOf(without));
            expect(modelLanesOf(with_windows).map(lane => `${lane.belt_id}/${lane.lane} ${lane.shared}`)).toEqual(["1/1 true", "1/2 true"]);
            const run = generated(with_windows);
            expect(run.alternatives.map(it => it.checked_lanes?.rows.map(row => [row.belt_id, row.lane, row.state])))
                .toEqual(generated(without).alternatives.filter(isOfAnotherStrategy).map(it => it.checked_lanes?.rows.map(row => [row.belt_id, row.lane, row.state])));
            expect(run.alternatives[run.selected_index].result.unplanned_inserter_clocks?.["inserter:1"]).toMatchObject({ modulus: 120, window: { start: 0, end: 9 } });
        });
    });

    describe("whose windows can never open", () => {
        const closed = (inserter: number, cycle: string, last: number) => `Inserter ${inserter} has its own enable windows, but none of them can open in the `
            + `period of ${cycle} ticks: set a window within ticks 0 to ${last}, or remove the enable windows.`;
        /** The build with the control on one inserter: 1 fills the belt from the chest, 2 takes from it to the machine, 3 takes from the machine */
        const controlled = (inserter: number, control: EnableControlOverrideConfig, row = {}): Config => {
            const config = fed(infinity, inserter === 1 ? control : undefined, row);
            if (inserter > 1) config.inserters[inserter - 1].overrides = { enable_control: control };
            return config;
        };
        const messageOf = (run: () => unknown): string | null => {
            try { run(); } catch (error) { return (error as Error).message; }
            return null;
        };
        const refusals = (config: Config) => [messageOf(() => validateConfig(config)), messageOf(() => generated(config))];
        const clocked = (ranges: { start: number; end: number }[], window_cycle_ticks?: number): EnableControlOverrideConfig =>
            ({ mode: "CLOCKED", ranges, ...(window_cycle_ticks !== undefined && { window_cycle_ticks }) });

        it.each([1, 2, 3])("is refused by Check and by the generation on a window cycle that the user gives: inserter %i", inserter => {
            const refusal = closed(inserter, "120", 119);
            // the first pass of the build must not spare one that differs in its windows alone
            expect(messageOf(() => generated(controlled(inserter, WINDOWS)))).toBeNull();
            expect(refusals(controlled(inserter, clocked([{ start: 200, end: 210 }], 120)))).toEqual([refusal, refusal]);
            expect(refusals(controlled(inserter, clocked([{ start: 120, end: 130 }, { start: 50, end: 10 }], 120)))).toEqual([refusal, refusal]);
        });

        it.each([1, 2, 3])("is refused before anything is simulated: inserter %i", inserter => {
            const config = controlled(inserter, clocked([{ start: 200, end: 210 }], 120));
            const makers: ((build: Config) => unknown)[] = [build => validateConfig(build), generated, build => generateClockForConfig(build, { logger: quiet }),
                build => generateClockWithSwingBackoff(build, { logger: quiet }), build => runBuild(build, { logger: quiet })];
            for (const make of makers) {
                const { error, asked } = capturePreflightRefusal(() => make(structuredClone(config)));
                expect([(error as Error).message, asked.length]).toEqual([closed(inserter, "120", 119), 0]);
            }
            // the same build with windows that open does reach the simulator, which this helper lets answer nothing
            expect(capturePreflightRefusal(() => runBuild(controlled(inserter, WINDOWS), { logger: quiet })).asked.length).toBeGreaterThan(0);
        });

        it("is accepted with a window on the last tick, and with one window that opens beside one that does not", () => {
            for (const ranges of [[{ start: 119, end: 130 }], [{ start: 200, end: 210 }, { start: 119, end: 119 }]]) {
                const config = controlled(1, clocked(ranges, 120));
                expect(messageOf(() => validateConfig(config))).toBeNull();
                for (const { result } of generated(config).alternatives) {
                    expect(result.unplanned_inserter_clocks?.["inserter:1"]).toMatchObject({ modulus: 120, window: { start: 119, end: 119 } });
                }
            }
        });

        it.each([
            ["whole", 80 / 3, [[71, [72, 144, 216]], [72, [144, 216]], [215, [216]]], 216, "216"],
            ["fractional", 25, [[76, [76.8, 153.6]], [77, [153.6]], [153, [153.6]]], 154, "153.6"],
        ] as const)("without a window cycle, leaves out each clock in whose %s window cycle none opens", (_, items_per_second, starts, past, longest) => {
            for (const [start, cycles] of starts) {
                const config = controlled(1, clocked([{ start, end: start + 8 }]), { items_per_second });
                expect(messageOf(() => validateConfig(config))).toBeNull();
                const { alternatives, not_made } = generated(config);
                expect([...new Set(alternatives.map(it => it.result.simulation_duration.ticks))].sort((a, b) => a - b), `start ${start}`).toEqual(cycles);
                for (const { result } of alternatives) {
                    const cycle = result.simulation_duration.ticks;
                    expect(result.unplanned_inserter_clocks?.["inserter:1"]?.window).toEqual({ start, end: Math.min(start + 8, cycle % 1 === 0 ? cycle - 1 : cycle - 1e-4) });
                }
                expect(not_made!.some(it => it.closed_window_cycle_ticks !== undefined)).toBe(start !== starts[0][0]);
            }
            // Check knows only the cycle of its first plan, so it accepts what no clock of the generation can open
            const config = controlled(1, clocked([{ start: past, end: past + 8 }]), { items_per_second });
            expect(refusals(config)).toEqual([null, closed(1, longest, past - 1)]);
        });

        it.each([2, 3])("without a window cycle, holds for an inserter that the plan enables as well: inserter %i", inserter => {
            const { alternatives, not_made } = generated(controlled(inserter, clocked([{ start: 200, end: 210 }])));
            expect(alternatives.length).toBeGreaterThan(0);
            expect(new Set(alternatives.map(it => it.result.simulation_duration.ticks))).toEqual(new Set([216]));
            expect(not_made!.some(it => it.closed_window_cycle_ticks === 72 && it.reason === closed(inserter, "72", 71))).toBe(true);
            expect(refusals(controlled(inserter, clocked([{ start: 10000, end: 10010 }])))).toEqual([null, closed(inserter, "216", 215)]);
        });

        it.each([1, 2, 3])("without a window cycle, is refused where one clock alone is made: inserter %i", inserter => {
            const once = (start: number) => [generateClockForConfig, generateClockWithSwingBackoff].map(generate =>
                messageOf(() => generate(controlled(inserter, clocked([{ start, end: start + 9 }])), { logger: quiet })));
            expect(once(0)).toEqual([null, null]);
            for (const message of once(10000)) {
                const cycle = Number(/period of (\d+) ticks/.exec(message ?? "")?.[1]);
                expect(message).toBe(closed(inserter, String(cycle), cycle - 1));
            }
        });

        it.each([
            ["generateClockForConfig", generateClockForConfig],
            ["generateClockWithSwingBackoff", generateClockWithSwingBackoff],
        ])("%s judges a fractional window cycle as the blueprint it gives first counts it, though a subtick clock exists", (_, generate) => {
            // 153.6 ticks: the clock signal of the plain blueprint goes from 1 to 153, and a window on tick 153 needs 154
            const once = (tick: number) => generate(controlled(1, clocked([{ start: tick, end: tick }]), { items_per_second: 25 }), { logger: quiet });
            const kept = once(152);
            expect(kept.simulation_duration.ticks).toBeCloseTo(153.6, 9);
            expect(kept.subtick).toBeDefined();
            const { blueprint } = blueprintFileFor(kept);
            const { entity_number } = kept.schedule.inserter_combinators.find(it => it.inserter_ids.includes(1))!;
            expect(JSON.stringify(blueprint!.entities.find(it => it.entity_number === entity_number))).toContain('"constant":153');
            expect(messageOf(() => once(153))).toBe(closed(1, "153", 152));
        });

        it("counts a clock that is rounded down to whole ticks as its blueprint does", () => {
            // 76.77 ticks with no subtick clock: the clock signal goes from 1 to 76, and a window on tick 76 needs 77
            const rounded = (tick: number) => {
                const { alternatives, not_made } = generated(controlled(1, clocked([{ start: tick, end: tick }]), { items_per_second: 25.01 }));
                return { not_made, opens_at: alternatives.filter(it => it.rounded !== undefined).map(({ rounded, result }) => {
                    const { entity_number } = result.schedule.inserter_combinators.find(it => it.inserter_ids.includes(1))!;
                    const { control_behavior } = result.blueprint.entities.find(it => it.entity_number === entity_number) as unknown as
                        { control_behavior: { decider_conditions: { conditions: { constant: number }[] } } };
                    return [rounded!.window_cycle_ticks, ...control_behavior.decider_conditions.conditions.map(it => it.constant)];
                }) };
            };
            const last = rounded(75), past = rounded(76);
            expect(last.opens_at.length).toBeGreaterThan(0);
            expect(new Set(last.opens_at.map(String))).toEqual(new Set(["76,76"]));
            expect(past.opens_at).toEqual([]);
            expect(new Set(past.not_made!.filter(it => it.closed_window_cycle_ticks !== undefined).map(it => it.reason))).toEqual(new Set([closed(1, "76", 75)]));
        }, 180_000);
    });

    it("shares one combinator with another of the same windows that never swung, as the build order has it", () => {
        // the recorded run of the listed clock on 72 ticks passes tick 71 of these 144 by
        const config = fed(infinity, { mode: "CLOCKED", ranges: [{ start: 71, end: 71 }], window_cycle_ticks: 144 });
        config.inserters.push(structuredClone(config.inserters[0]));
        const { alternatives } = generated(config);
        const swung = alternatives.map(({ result }) => result.serializable_transfer_history.entities.some(it => it.entity_id === "inserter:1"));
        expect(new Set(swung)).toEqual(new Set([true, false]));
        expect(alternatives.map(({ result }) => result.schedule.inserter_combinators.map(it => it.inserter_ids).filter(ids => ids.includes(1))))
            .toEqual(alternatives.map(() => [[1, 4]]));
    });

    it("belongs to the build; any other enable control leaves it outside supply", () => {
        const supply = (control?: EnableControlOverrideConfig) => [...outsideSupplyOf(fed(infinity, control)).inserters];
        const rule: EnableControlOverrideConfig = { mode: "CONDITIONAL", rule_set: { operator: "AND", rules: [
            { left: { type: "HAND_QUANTITY" }, operator: "<", right: { type: "CONSTANT", value: 16 } }] } } as never;
        expect([undefined, { mode: "ALWAYS" } as const, { mode: "AUTO" } as const, rule].map(supply)).toEqual([[0], [0], [0], [0]]);
        const config = fed(infinity, WINDOWS);
        expect(withoutOutsideSupply(config)).toBe(config);
        // beside outside supply it stays with its number and its chest, and a second call changes nothing
        const both: Config = { ...config, chests: [...config.chests!, { ...config.chests![0], id: 2 }],
            inserters: [{ ...config.inserters[0], source: { type: "chest", id: 2 }, overrides: undefined }, ...config.inserters] };
        const clocked = withoutOutsideSupply(both);
        expect([clocked.inserters.map(it => it.id), clocked.chests!.map(it => it.id)]).toEqual([[2, 3, 4], [1]]);
        expect(withoutOutsideSupply(clocked)).toBe(clocked);
    });

    it("leaves its belt an input lane, whichever of two builds that differ only in the windows is asked first", () => {
        const roles = (control?: EnableControlOverrideConfig) => [1, 2].map(lane => laneFactsOfConfig(fed(infinity, control)).of(1, lane as 1 | 2).role);
        expect([roles(WINDOWS), roles(), roles(WINDOWS)]).toEqual([["input", "input"], ["input", "input"], ["input", "input"]]);
    });

    it("takes the place of no feeder: its lane is a flow at its supply rate, not only what the other feeders bring", () => {
        const bare = automationRow({ machines: 1, pitch: 9, feeders: true });
        const row = { ...bare, inserters: bare.inserters.map((inserter, index) => index > 3 || inserter.sink.type !== "belt" ? inserter
            : { ...inserter, sink: { ...inserter.sink, drop: { position: index, lane: index < 2 ? 1 as const : 2 as const } } }) };
        expect(laneFeedersOf(row, 1, 1).length + laneFeedersOf(row, 1, 2).length).toBe(4);
        const clocked = { ...row, inserters: row.inserters.map((inserter, index) => index > 0 ? inserter : { ...inserter, overrides: { enable_control: WINDOWS } }) };
        expect([laneFeedersOf(clocked, 1, 1).length, laneFeedersOf(clocked, 1, 2).length]).toEqual([0, 2]);
    });

    it("is not dropped by the conversion to one copy: that is not offered", () => {
        const two = automationRow({ machines: 2, pitch: 9, feeders: true });
        expect(planRepeatedUnitConversion(two)).toMatchObject({ kind: "available" });
        const clocked = { ...two, inserters: two.inserters.map((inserter, index) => index > 0 ? inserter : { ...inserter, overrides: { enable_control: WINDOWS } }) };
        expect(planRepeatedUnitConversion(clocked)).toMatchObject({ kind: "unavailable", reason: { code: "unassigned-entities" } });
    });
});
