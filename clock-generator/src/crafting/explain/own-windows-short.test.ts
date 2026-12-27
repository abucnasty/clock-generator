import { describe, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { ConfigSchema, type Config } from "../../config/schema";
import type { EnableControlOverrideConfig } from "../../config/schema-entities";
import { automationRow } from "../../test-data/automation-row";
import { generateClockAlternatives } from "../alternatives/alternatives";
import type { ClockAlternative, ClockAlternativeContext } from "../alternatives/alternatives-types";
import { quiet } from "../generate-blueprint-test-helpers";
import { generateClockForConfig } from "../generate/generate-clock";
import { buildToNameOf } from "../names/build-names";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { nodeAttempt, nodePass } from "../search/node-host";
import { openOrdinaryModel } from "../search";
import type { RatedClockLoss } from "../trial/selected-clock-check";
import { clockInsights } from "./insights";
import { ownWindowsShort } from "./own-windows-short";

const user = (start: number, end: number, window_cycle_ticks?: number) =>
    ({ mode: "CLOCKED", ranges: [{ start, end }], ...(window_cycle_ticks !== undefined && { window_cycle_ticks }) }) satisfies EnableControlOverrideConfig;
type Controls = Record<number, EnableControlOverrideConfig>;
/** Automation science with enable windows on some inserters: the inserters into the assemblers are 1, 3, ..., those out of them 2, 4, ... */
const row = (controls: Controls, { items_per_second = 25, machines = 1, second_input = false } = {}): Config => {
    const base = automationRow({ machines, pitch: 9, items_per_second });
    const inserters = second_input ? [...base.inserters, { ...base.inserters[0], position: { x: 11.5, y: -1.5 } }] : base.inserters;
    return ConfigSchema.parse({ ...base, inserters: inserters.map((it, index) => controls[index + 1] === undefined ? it : { ...it, overrides: { enable_control: controls[index + 1] } }) });
};
const withDrillWindows = async (path: string, enable_control: EnableControlOverrideConfig) => {
    const config = structuredClone(await loadConfigFromFile(path));
    config.drills!.configs[0].overrides = { enable_control };
    return ConfigSchema.parse(config);
};
const STONE_BRICK = config_paths.AUTOMATION_SCIENCE_240.replace(/science\/.*/, "smelting/stone-brick/stone-brick-120-drill-direct-insert.json");

const generated = (config: Config) => generateClockAlternatives(config, { logger: quiet });
const unstableOf = (clock: Pick<ClockAlternative, "insights">) => clock.insights.find(it => it.id === "unstable");
/** The note of a clock of this length that moved half of what it should */
function noteOf(config: Config, cycle: number, made: BlueprintGenerationResult = generateClockForConfig(config, { logger: quiet, verify_as_built: false })) {
    const as_built = { holds: false, actual_output_items: 32, start_phases_checked: 1 };
    const result = { ...made, stability_check: { ...made.stability_check, holds: false, expected_output_items: 64, as_built } };
    return clockInsights(result, false, config.machines, undefined, buildToNameOf(config), { config, ticks: cycle }).find(it => it.id === "unstable")!;
}

const INPUT = "the inserter that takes iron gear wheel and copper plate";
const blamed = (names: string) => `Your own enable windows give ${names} too little time in this clock`;
const EXAMPLE = `${blamed(INPUT)}. In the 153.6 ticks of the clock, it can move at most 48 items, and the target needs 64.`;
const OLD_WHY = /^A clock has to work from wherever the machines happen to be/;

describe("the note of an unstable clock whose cause is the user's own enable windows", () => {
    it("names the input inserter on the long clock of a generation, beside the shorter clock that holds", () => {
        const { alternatives } = generated(row({ 1: user(0, 24) }));
        const at = (ticks: number, verdict: string) => alternatives.filter(it => it.result.simulation_duration.ticks === ticks && it.verdict === verdict);
        expect(at(76.8, "stable").length).toBeGreaterThan(0);
        const [long] = at(153.6, "unstable");
        expect(long.assessment.items_per_second).toBe(13.75);
        expect(unstableOf(long)).toMatchObject({ title: "This clock underproduces", why: EXAMPLE, explanation:
            "Give this inserter more time: make the enable windows wider, add another window, or remove them so that the generator sets them. "
            + "A clock marked Stable, where there is one, holds with your windows as they are." });
    });

    it("counts a clock rounded down to whole ticks by the ticks it is listed with", () => {
        const long = generated(row({ 1: user(0, 24) }, { items_per_second: 24.013 })).alternatives.find(it => it.verdict === "unstable" && it.rounded?.window_cycle_ticks === 159)!;
        expect(long.result.simulation_duration.ticks).toBeCloseTo(159.913, 3);
        expect(unstableOf(long)!.why).toBe(`${blamed(INPUT)}. In the 159 ticks of the clock, it can move at most 48 items, and the target needs 63.63.`);
    });

    it("blames no windows that another inserter to the same machine makes up for", () => {
        expect(noteOf(row({ 1: user(0, 24) }, { second_input: true }), 153.6).why).toMatch(OLD_WHY);
        // both have windows of one tick, which the clock of 768/5 ticks comes by once in five repeats: a hand each
        expect(noteOf(row({ 1: user(0, 0), 3: user(0, 0) }, { second_input: true }), 153.6).why)
            .toBe(`${blamed("the inserters (1 and 3) that take iron gear wheel and copper plate")}. In the 153.6 ticks of the clock, they can move at most 6.4 items on average, and the target needs 64.`);
    });

    it("names only the windows that take time from their inserter", () => {
        const config = row({ 1: user(0, 0, 5000), 3: user(0, 59, 60) }, { second_input: true });
        config.inserters[2].stack_size = 1;
        const long = generated(config).alternatives.find(it => it.result.simulation_duration.ticks === 153.6 && it.verdict === "unstable")!;
        // inserter 3 is on at every tick, so its windows are no cause; what it moves counts
        expect(unstableOf(long)!.why).toMatch(/^Your own enable windows give the inserter \(inserter 1\) that takes iron gear wheel and copper plate too little time in this clock\. In the 153\.6 ticks of the clock, it, together with what else moves the same items there, can move at most [\d.]+ items on average, and the target needs 64\.$/);
        expect(unstableOf(long)!.explanation).toContain("Give this inserter more time: ");
    });

    it("counts windows that are too close together for a swing each as one", () => {
        const split = (...ranges: [number, number][]) => row({ 1: { mode: "CLOCKED", ranges: ranges.map(([start, end]) => ({ start, end })) } });
        const { alternatives } = generated(split([0, 0], [2, 24]));
        const at = (ticks: number, verdict: string) => alternatives.filter(it => it.result.simulation_duration.ticks === ticks && it.verdict === verdict);
        expect(at(76.8, "stable").length).toBeGreaterThan(0);
        const long = at(153.6, "unstable");
        expect(long.length).toBeGreaterThan(0);
        // three swings where the clock comes by tick 0 exactly, once in five repeats, and two in the others
        for (const clock of long) expect(unstableOf(clock)!.why).toBe(EXAMPLE.replace("48 items", "35.2 items on average"));
        // on a clock of whole ticks every repeat is the same
        const short = (...ranges: [number, number][]) => noteOf(split(...ranges), 153).why;
        const three = EXAMPLE.replace("153.6", "153").replace("64.", "63.75.");
        expect(short([0, 0], [2, 24])).toBe(three);
        // far enough apart, each window starts a swing of its own: four in all
        expect([short([0, 0], [11, 33]), short([0, 0], [11, 32])]).toEqual([expect.stringMatching(OLD_WHY), three]);
        // the last window of one repeat is too close to the first of the next: one repeat can hold both, but not each repeat
        expect(short([0, 22], [149, 149])).toBe(three.replace("48 items", "48 items on average"));
    });

    it("says that a limit is an average where a single repeat can hold more", () => {
        const config = row({ 1: user(0, 0) }, { second_input: true });
        config.inserters[2].stack_size = 1;
        // the inserter with no windows starts 19.2 swings in 153.6 ticks: 20 in some repeats
        expect(noteOf(config, 153.6).why).toContain("it, together with what else moves the same items there, can move at most 22.4 items on average, and the target needs 64.");
    });

    it("counts the open ticks of a clock of a fraction of a tick in each of its repeats", () => {
        const long = generated(row({ 1: user(0, 33) })).alternatives.filter(it => it.result.simulation_duration.ticks === 153.6 && it.verdict === "unstable");
        expect(long.map(it => it.assessment.items_per_second)).toContain(12.5);
        // four swings where the clock comes by ticks 0 and 33 exactly, once in five repeats, and three in the others
        for (const clock of long) expect(unstableOf(clock)!.why).toBe(EXAMPLE.replace("48 items", "51.2 items on average"));
        expect(noteOf(row({ 1: user(0, 34) }), 153.6).why).toMatch(OLD_WHY);
    });

    it("counts no swing in a window that opens before the last one is over", () => {
        const config = (counter: number) => {
            const made = row({ 1: user(0, 0, counter) }, { items_per_second: 20 });
            made.inserters[0].stack_size = 4;
            return made;
        };
        const short = generated(config(7)).alternatives.filter(it => it.result.simulation_duration.ticks === 96 && it.verdict === "unstable");
        expect(short.map(it => it.assessment.items_per_second)).toContain(15);
        // a swing takes 8 ticks, so every other window starts one: 4 items in 14 ticks
        for (const clock of short) expect(unstableOf(clock)!.why).toContain("In the 96 ticks of the clock, it can move at most 27.43 items on average, and the target needs 32.");
        expect(noteOf(config(8), 96).why).toMatch(OLD_WHY);
    });

    it("names the inserters of machines that cannot make up for each other", () => {
        const both = generated(row({ 1: user(0, 24), 3: user(0, 24) }, { machines: 2 })).alternatives.filter(it => it.result.simulation_duration.ticks === 307.2 && it.verdict === "unstable");
        expect(both.map(it => it.assessment.items_per_second)).toContain(12.5);
        for (const clock of both) {
            expect(unstableOf(clock)!.why).toBe(`${blamed("the inserters (1 and 3) that take iron gear wheel and copper plate")}. In the 307.2 ticks of the clock, they can move at most 96 items, and the target needs 128.`);
        }
        // one is short at its input and the other at its output: 24 and 24 of 64 crafts
        const mixed = noteOf(row({ 1: user(0, 24), 4: user(0, 24) }, { machines: 2 }), 307.2).why;
        expect(mixed).toContain(blamed("the inserter (inserter 1) that takes iron gear wheel and copper plate"));
        expect(mixed).toContain("it can move at most 48 items, and the target needs 80.");
        expect(mixed.match(/Your own enable windows/g)).toHaveLength(2);
    });

    it("asks an inserter into a chest for what all the machines that take from the chest need", () => {
        const base = automationRow({ machines: 2, pitch: 9, items_per_second: 25 });
        const [into, out] = base.inserters, copper = { name: "copper-plate", quality: "normal" as const }, chest = { type: "chest" as const, id: 1 };
        const machine = (id: number, x: number) => [{ ...into, source: chest, sink: { type: "machine", id }, filters: [copper], position: { x, y: -1.5 } },
            { ...into, sink: { type: "machine", id }, filters: [{ name: "iron-gear-wheel", quality: "normal" }], position: { x: x + 1, y: -1.5 } },
            { ...out, source: { type: "machine", id }, position: { x, y: 2.5 } }];
        const why = (enable_control?: EnableControlOverrideConfig) => {
            const config = ConfigSchema.parse({ ...base, chests: [{ type: "buffer-chest", id: 1, storage_size: 48, item_filter: copper, position: { x: 14.5, y: -2.5 } }],
                inserters: [...machine(1, 10.5), ...machine(2, 19.5), { ...into, sink: chest, filters: [copper], position: { x: 14.5, y: -3.5 }, ...(enable_control && { overrides: { enable_control } }) }] });
            return ownWindowsShort(config, 153.6, buildToNameOf(config))?.why;
        };
        expect(why(user(0, 10))).toMatch(/too little time in this clock\. In the 153\.6 ticks of the clock, it can move at most 16 items, and the target needs 32\.$/);
        expect([why(user(0, 12)), why()]).toEqual([undefined, undefined]);
    });

    it("blames no windows that the user did not give, and counts the user's by their own length", () => {
        const made = generateClockForConfig(row({ 1: user(0, 24) }), { logger: quiet, verify_as_built: false });
        const own_counter = { ...made, unplanned_inserter_clocks: { "inserter:1": { kind: "own-windows" as const, modulus: 400, own_clock: true, window: { start: 0, end: 24 } } } };
        expect(noteOf(row({}), 153.6, own_counter).why).toMatch(OLD_WHY);
        // the same window opens twice as often where it repeats every 76 ticks
        expect(noteOf(row({ 1: user(0, 24, 76) }), 153.6).why).toMatch(OLD_WHY);
        expect(noteOf(row({ 1: user(0, 24, 400) }), 153.6).why).toContain(`${blamed(INPUT)}. In the 153.6 ticks of the clock, it can move at most 18.44 items on average, and the target needs 64.`);
    });

    it("blames no windows that open for long enough where the clock is unstable for another reason", () => {
        const config = row({ 1: user(0, 24) });
        expect(noteOf(config, 76.8).why).toMatch(OLD_WHY);
        expect(noteOf(config, 153.6).why).toBe(EXAMPLE);
        // a fourth swing starts on the last open tick
        expect([noteOf(row({ 1: user(0, 32) }), 153.6).why, noteOf(row({ 1: user(0, 33) }), 153).why]).toEqual([EXAMPLE, expect.stringMatching(OLD_WHY)]);
    });

    it("names a drill whose windows are too short, and counts what both its bars mine", async () => {
        const DRILL = "the drill that mines stone";
        for (const path of [STONE_BRICK, config_paths.IRON_PLATE_80_CAR_CHEST]) {
            const short = generated(await withDrillWindows(path, user(0, 0, 5000))).alternatives.filter(it => it.verdict === "unstable");
            expect(short.length).toBeGreaterThan(0);
            for (const clock of short) {
                expect(unstableOf(clock)!.why).toContain(blamed(path === STONE_BRICK ? DRILL : "the drill that mines iron ore"));
                expect(unstableOf(clock)!.explanation).toContain("Give this drill more time: ");
            }
        }
        const drilled = async (productivity: number, ranges: [number, number], speed_bonus = 14) => {
            const config = await withDrillWindows(STONE_BRICK, user(...ranges));
            Object.assign(config.drills!.configs[0], { speed_bonus, productivity });
            return config;
        };
        const said = async (...args: Parameters<typeof drilled>) => noteOf(await drilled(...args), 72).why;
        // 7 stone from the mining bar and one from the bonus bar in each of 56 ticks, which pays a little early: 63 items, not 62.99
        const why = await said(799.928, [0, 55]);
        expect(why).toBe(`${blamed(DRILL)}. In the 72 ticks of the clock, it can move at most 63 items, and the target needs 64.`);
        // the two bars do not give the same in each repeat: 5, then 7
        expect(await said(1100, [0, 3])).toContain("it can move at most 6 items on average, and the target needs 64.");
        // a mining bar of 1/8 and a little more a tick gives an item more than 7 in 56 ticks once in many repeats: not "63 items on average"
        for (const more of [2 ** -30, 2 ** -47, 2 ** -50]) {
            expect(await said(800, [0, 55], 14 + 120 * more)).toContain("it can move at most 63.01 items on average, and the target needs 64.");
        }
        // 0.9 a tick has no exact sum, so nor has the 63 of 70 ticks
        expect(await said(0, [0, 69], 107)).toContain("it can move at most 63.01 items on average, and the target needs 64.");
        // both bars repeat, and their 63.01 items and a 10^13th on average are not shown as 63.01
        const long = await withDrillWindows(STONE_BRICK, user(0, 20298, 24535));
        Object.assign(long.drills!.configs[0], { speed_bonus: 125.9195556640625, productivity: 0.009465219503121182 });
        expect(noteOf(long, 72).why).toContain("it can move at most 63.02 items on average, and the target needs 64.");
        // the tick more that brings the 64th item: another cause
        expect(await said(799.928, [0, 56])).toMatch(OLD_WHY);
    });

    it("counts a drill beside an inserter that brings the same item", async () => {
        const config = await loadConfigFromFile(STONE_BRICK), [out] = config.inserters, stone = { name: "stone", quality: "normal" };
        const fed = (more: object, enable_control = user(0, 0)) => ConfigSchema.parse({ ...config, ...more, chests: [{ type: "infinity-chest", id: 1, item_filter: [{ item_name: stone, request_count: 100 }], position: { x: -503.5, y: -1072.5 } }],
            inserters: [out, { ...out, id: 2, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, filters: [stone], position: { x: -503.5, y: -1071.5 }, overrides: { enable_control } }] });
        const drills = (enable_control?: EnableControlOverrideConfig) => ({ drills: { configs: [{ ...config.drills!.configs[0], speed_bonus: 14, productivity: 0, ...(enable_control && { overrides: { enable_control } }) }] } });
        const why = (it: Config) => ownWindowsShort(it, 72, buildToNameOf(it))?.why;
        expect(why(fed({ drills: undefined }))).toContain("too little time in this clock. In the 72 ticks of the clock, it can move at most 16 items, and the target needs 64.");
        // the drill of the sample mines enough alone; one of 9 items a repeat does not
        expect(why(fed({}))).toBeUndefined();
        expect(why(fed(drills()))).toMatch(/^Your own enable windows give the inserter that takes stone out of a chest too little .* it, together with what else moves the same items there, can move at most 25 items, and the target needs 64\.$/);
        expect(why(fed(drills(user(0, 7))))).toMatch(/^Your own enable windows give the inserter that takes stone out of a chest and the drill that mines stone too little .* they can move at most 17 items, and the target needs 64\.$/);
        // the output of the furnace is another place, which no drill serves
        out.overrides = { enable_control: user(0, 0) };
        expect(why(ConfigSchema.parse(config))).toContain("it can move at most 16 items, and the target needs 48.");
    });

    it("counts what machines of one item with different productivity give out, and leaves what goes into them", () => {
        const mixed = (controls: Controls, items_per_second = 25) => {
            const config = row(controls, { machines: 2, items_per_second });
            config.machines[1].productivity = 0;
            return config;
        };
        const short = generated(mixed({ 2: user(0, 24), 4: user(0, 24) })).alternatives.filter(it => it.result.simulation_duration.ticks === 460.8 && it.verdict === "unstable");
        expect(short.length).toBeGreaterThan(0);
        for (const clock of short) {
            expect(unstableOf(clock)!.why).toBe(`${blamed("the inserters (2 and 4) that drop automation science pack")}. In the 460.8 ticks of the clock, they can move at most 96 items, and the target needs 192.`);
        }
        // the other machine makes 105.82 at most in this time, so it makes up for the first at 13 a second and not at 25
        const why = (config: Config) => ownWindowsShort(config, 460.8, buildToNameOf(config))?.why;
        expect(why(mixed({ 2: user(0, 24) }))).toContain("it can move at most 48 items, and the target needs 86.18.");
        expect(why(mixed({ 2: user(0, 24) }, 13))).toBeUndefined();
        // how much goes into each is not known
        expect(why(mixed({ 1: user(0, 0), 3: user(0, 0) }))).toBeUndefined();
    });

    it("compares what comes from outside with a target whose items are destroyed", async () => {
        const voider = async (ids: number[], enable_control: EnableControlOverrideConfig) => {
            const config = structuredClone(await loadConfigFromFile(config_paths.IRON_ORE_VOIDER_400_EXACT_SPEED));
            for (const it of config.inserters) if (ids.includes(it.id!)) it.overrides = { enable_control };
            return ConfigSchema.parse(config);
        };
        const short = generated(await voider([3, 4, 5, 6], user(0, 0))).alternatives.filter(it => it.result.simulation_duration.ticks === 144 && it.verdict === "unstable");
        expect(short.length).toBeGreaterThan(0);
        for (const clock of short) expect(unstableOf(clock)!.why).toMatch(/^Your own enable windows give the inserters \(3, 4, 5 and 6\) that .* too little time in this clock\. In the 144 ticks of the clock, they can move at most 64 items, and the target needs 960\.$/);
        // ore that comes back does not count toward the target
        const why = (config: Config) => ownWindowsShort(config, 144, buildToNameOf(config))?.why;
        expect(why(await voider([1, 2], user(0, 0)))).toBeUndefined();
        expect(why(await voider([3, 4, 5, 6], user(0, 142)))).toBeUndefined();
    });

    it("shows as many decimals as tell the limit from the need and from 0", () => {
        const said = (config: Config, cycle = 153.6) => noteOf(config, cycle).why.match(/at most .*$/)?.[0];
        expect(said(row({ 1: user(0, 44, 192) }, { items_per_second: 25.001 }))).toBe("at most 64 items on average, and the target needs 64.003.");
        expect(said(row({ 1: user(0, 0, 1_000_000) }))).toBe("at most 0.0025 items on average, and the target needs 64.");
        const one = row({ 1: user(0, 0) }, { items_per_second: 5 });
        one.inserters[0].stack_size = 1;
        expect(said(one, 153)).toBe("at most 1 item, and the target needs 12.75.");
    });

    it("names an inserter that takes the output out, and leaves a machine that another can make up for", () => {
        expect(noteOf(row({ 2: user(0, 24) }), 153.6).why)
            .toBe(`${blamed("the inserter that drops automation science pack")}. In the 153.6 ticks of the clock, it can move at most 48 items, and the target needs 64.`);
        expect(noteOf(row({ 1: user(0, 24) }, { machines: 2, items_per_second: 25 }), 153.6).why).toMatch(OLD_WHY);
        expect(noteOf(row({ 1: user(0, 24) }, { machines: 2, items_per_second: 55 }), 153.6).why).toContain(blamed("the inserter (inserter 1) that takes iron gear wheel and copper plate"));
    });

    it("says the same of a clock that the longer run refuses, where the search has the build", () => {
        const config = row({ 1: user(0, 24) });
        const long = generated(config).alternatives.find(it => it.result.simulation_duration.ticks === 153.6)!;
        const loss: RatedClockLoss = { start: "judged", clock_tick: 900, output_items_per_window_cycle: 35.2, expected_output_items: 64, items_per_second: 13.75, rate_off_target: -11.25 };
        const refused = (build: Config) => {
            const context = { window_cycle_ticks: 153.6, initial_task_ids: [] } as unknown as ClockAlternativeContext;
            const { state, settleChecks } = nodePass(openOrdinaryModel(), nodeAttempt(build), build, { logger: quiet }, context, [], null, false, false, false);
            state.pending.length = 0;
            state.changes.push({ kind: "marked", slot: 0, offset: 0, longer_run: { answer: "falls_short", loss } });
            const held = { runs: [{ alternatives: [{ ...long, insights: [] }], signature: "" }] };
            return unstableOf(settleChecks(held, slot => slot, () => ({ answer: "holds" }), () => null).runs[0]!.alternatives[0])!;
        };
        expect(refused(config).why).toBe(EXAMPLE);
        expect(refused(row({})).why).toMatch(OLD_WHY);
    });

    it("is said of the selected clock where no clock holds", () => {
        const { alternatives, selected_index, why_not_stable } = generated(row({ 1: user(0, 0, 5000) }));
        const { why } = unstableOf(alternatives[selected_index])!;
        expect(why).toContain(`${blamed(INPUT)}. `);
        expect(why_not_stable).toMatchObject({ cause: "nothing holds", message: expect.stringContaining(` under the target. ${why}`) });
    });
});
