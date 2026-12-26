import { itemRef } from "../../data/item-ref";
import { beforeAll, describe, it, expect } from "vitest";
import { OpenRange } from "../../data-types";
import { lockWires, mergedClockTicks, splitRepeatingRanges, WIRE_REACH_TILES } from "./blueprint";
import { PART_OF_THE_CLOCK } from "./descriptions";
import { GENERATOR } from "../../generator";
import fs from "fs";
import path from "path";
import { Entity, EntityType, Position } from "../../blueprints/components";
import { ConstantCombinatorEntity } from "../../blueprints/entity/constant-combinator";

import { loadConfigFromFile } from "../../config/loader";
import { config_paths } from "../../config/config-paths";
import { ConfigSchema } from "../../config/schema";
import { generateClockForConfig } from "../generate/generate-clock";
import { generateQuietClockAlternatives } from "../alternatives/alternatives";
import { CircuitReplay } from "../clock/circuit-replay";
import { quiet } from "../generate-blueprint-test-helpers";

/**
 * Replays the circuit in positions, without the 1 every signal counts from: the clock reads the tick's position in
 * the window cycle, and a modulo of it reads that position modulo the modulus
 */
function enabledTicksMatch(ranges: OpenRange[], window_cycle_ticks: number): boolean {
    const split = splitRepeatingRanges(ranges, window_cycle_ticks);
    if (!split) {
        return true;
    }
    const inAny = (rs: OpenRange[], value: number) => rs.some(r => r.contains(value));
    for (let tick = window_cycle_ticks; tick < 3 * window_cycle_ticks; tick++) {
        const clock = tick % window_cycle_ticks;
        const modulo = clock % split.modulus;
        const expected = inAny(ranges, clock);
        const actual = inAny(split.repeating, modulo) || inAny(split.remaining, clock);
        if (expected !== actual) {
            return false;
        }
    }
    return true;
}

/**
 * The windows a decider's conditions are open for, as the values they check, with the signal each reads: a pair (at
 * least, then at most) or, for a window of one value, a single "="
 */
function conditionWindows(conditions: Condition[]): { signal: string; start: number; end: number }[] {
    return conditions.flatMap((condition, index) => {
        if (condition.comparator === "=" && condition.constant !== undefined) {
            return [{ signal: condition.first_signal.name, start: condition.constant, end: condition.constant }];
        }
        return condition.comparator === "≥" ? [{ signal: condition.first_signal.name, start: condition.constant!, end: conditions[index + 1].constant! }] : [];
    });
}

function windowsEvery(spacing: number, length: number, window_cycle_ticks: number, offset = 0): OpenRange[] {
    const ranges: OpenRange[] = [];
    for (let start = offset; start < window_cycle_ticks; start += spacing) {
        ranges.push(OpenRange.from(start, Math.min(start + length - 1, window_cycle_ticks - 1)));
    }
    return ranges;
}

describe("splitRepeatingRanges", () => {
    it("checks windows repeating every crafting cycle against the clock modulo the cycle", () => {
        const ranges = windowsEvery(48, 5, 5808, 10);
        const split = splitRepeatingRanges(ranges, 5808);
        expect(split).toEqual({ modulus: 48, repeating: [OpenRange.from(10, 14)], remaining: [] });
        expect(enabledTicksMatch(ranges, 5808)).toBe(true);
    });

    it("keeps the windows that do not repeat as clock windows", () => {
        const ranges = OpenRange.reduceRanges([...windowsEvery(48, 4, 960, 2), OpenRange.from(100, 110), OpenRange.from(500, 503)]);
        const split = splitRepeatingRanges(ranges, 960)!;
        expect(split.modulus).toBe(48);
        expect(split.remaining.length).toBeGreaterThan(0);
        expect(enabledTicksMatch(ranges, 960)).toBe(true);
    });

    it("handles windows starting at the period boundary, where the modulo signal wraps", () => {
        const ranges = windowsEvery(24, 3, 480, 0);
        expect(splitRepeatingRanges(ranges, 480)?.modulus).toBe(24);
        expect(enabledTicksMatch(ranges, 480)).toBe(true);
    });

    it("leaves windows without a repeating pattern alone", () => {
        expect(splitRepeatingRanges([OpenRange.from(3, 9), OpenRange.from(40, 47), OpenRange.from(200, 210)], 480)).toBeNull();
    });

    it("leaves fractional periods alone", () => {
        expect(splitRepeatingRanges(windowsEvery(24, 3, 480), 480.5)).toBeNull();
    });

    it("matches the windows tick for tick for irregular patterns", () => {
        let seed = 7;
        const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
        for (let trial = 0; trial < 40; trial++) {
            const window_cycle_ticks = [96, 240, 528, 960][trial % 4];
            const base = windowsEvery([12, 24, 48][trial % 3], 1 + Math.floor(random() * 6), window_cycle_ticks, Math.floor(random() * 12));
            const extra = Array.from({ length: 3 }, () => {
                const start = Math.floor(random() * (window_cycle_ticks - 5));
                return OpenRange.from(start, start + Math.floor(random() * 5));
            });
            const dropped = base.filter(() => random() > 0.1);
            expect(enabledTicksMatch(OpenRange.reduceRanges([...dropped, ...extra]), window_cycle_ticks)).toBe(true);
        }
    });
});

// Filtered tests only need their own samples. Share each generation across the read-only checks below.
function sample<T>(make: () => Promise<T>) {
    let result: Promise<T> | undefined;
    return () => result ??= make();
}

const rocketFuel = sample(async () =>
    generateClockForConfig(await loadConfigFromFile(config_paths.ROCKET_FUEL_60), { logger: quiet }).blueprint);
const agriculturalScience = sample(async () =>
    generateClockForConfig(await loadConfigFromFile(config_paths.AGRICULTURAL_SCIENCE_250), { logger: quiet }).blueprint);
const mergedFuel = sample(async () =>
    generateClockForConfig(await loadConfigFromFile(config_paths.ROCKET_FUEL_60), { logger: quiet, fuel_consumption_view: false }));
const separateFuel = sample(async () => {
    const config = await loadConfigFromFile(config_paths.ROCKET_FUEL_60);
    const slower = { ...config, setpoint: { ...config.setpoint, items_per_second: 54 } };
    return generateClockForConfig(slower, { logger: quiet, fuel_consumption_view: false });
});

type Blueprint = ReturnType<typeof generateClockForConfig>["blueprint"];
type BlueprintEntity = Blueprint["entities"][number];
type Condition = { first_signal: { name: string }; comparator: string; constant?: number; compare_type?: string };
type Output = { signal: { name: string }; copy_count_from_input?: boolean; constant?: number };
type Decider = { conditions: Condition[]; outputs: Output[]; else_outputs?: Output[] };
type Arithmetic = { operation: string; second_constant: number; output_signal: { name: string } };

const behavior = (entity: BlueprintEntity) => JSON.stringify(entity.control_behavior ?? {});
const constantOf = (entity: BlueprintEntity) => Number(/"constant":(\d+)/.exec(behavior(entity))![1]);
const deciderOf = (entity: BlueprintEntity) => (entity.control_behavior as { decider_conditions: Decider }).decider_conditions;
const arithmeticOf = (entity: BlueprintEntity) => (entity.control_behavior as { arithmetic_conditions: Arithmetic }).arithmetic_conditions;
const deciders = (blueprint: Blueprint) => blueprint.entities.filter(entity => entity.name === "decider-combinator");
const arithmetics = (blueprint: Blueprint) => blueprint.entities.filter(entity => entity.name === "arithmetic-combinator");
const lockOf = (blueprint: Blueprint) => blueprint.entities.find(entity => entity.name === "constant-combinator")!;
const clockOf = (blueprint: Blueprint) => blueprint.entities.find(entity => (entity.player_description ?? "").startsWith("Clock for"))!;
const numberOf = (entity: BlueprintEntity) => entity.entity_number;

describe("combinator descriptions of the rocket fuel biochambers", () => {
    it("name source, item and sink of every inserter, the biochambers by the machine their former type gives them", async () => {
        const blueprint = await rocketFuel();
        // each combinator's header and the line of each inserter under it, before the lines of counts and windows
        const identity_lines = (blueprint.entities ?? [])
            .map(entity => (entity.player_description ?? "").split("\n"))
            .filter(lines => /^(By-product: |Fuel: )?\d+ inserters? /.test(lines[0]))
            .map(lines => lines.filter(line => /^(By-product: |Fuel: )?\d+ inserters? /.test(line) || /^Inserters? \d/.test(line)));
        expect(identity_lines.map(lines => lines.join("\n")).sort()).toEqual([
            "2 inserters [item=rocket-fuel] (2, 4) (B)\nInserters 2, 4: [entity=biochamber] → [item=rocket-fuel] → [entity=turbo-transport-belt]",
            "2 inserters [item=bioflux] (1, 5) (A)\nInserters 1, 5: [entity=turbo-transport-belt] → [item=bioflux] → [entity=biochamber] [recipe=rocket-fuel-from-jelly]",
            "4 inserters [item=jelly] (6, 7, 8, 9) (D)\nInserters 6, 7, 8, 9: [entity=biochamber] → [item=jelly] → [entity=biochamber] [recipe=rocket-fuel-from-jelly]",
            "By-product: 1 inserter [item=jellynut-seed] (11) (F)\nInserter 11: [entity=biochamber] [recipe=jellynut-processing] → [item=jellynut-seed] → [entity=turbo-transport-belt]",
            "Fuel: 2 inserters [item=nutrients] (10, 13) (E)\nInserters 10, 13: [entity=turbo-transport-belt] → [item=nutrients] → [entity=biochamber] [recipe=rocket-fuel-from-jelly]",
            "Fuel: 1 inserter [item=nutrients] (12) (G)\nInserter 12: [entity=turbo-transport-belt] → [item=nutrients] → [entity=biochamber] [recipe=jellynut-processing]",
            "1 inserter [item=jellynut] (3) (C)\nInserter 3: [entity=turbo-transport-belt] → [item=jellynut] → [entity=biochamber] [recipe=jellynut-processing]",
        ].sort());
    });

    it("give the fuel and by-product windows as their conditions read them", async () => {
        const blueprint = await rocketFuel();
        const texts = (blueprint.entities ?? []).map(entity => entity.player_description ?? "");
        expect(texts.find(text => text.includes("(11) (F)\n"))!.split("\n")[2])
            .toBe("Clears it: open [virtual-signal=signal-clock] 7–11 of every 32 ticks; outside the main plan");
        expect(texts.find(text => text.includes("(10, 13) (E)\n"))!.split("\n")[2])
            .toBe("Open [virtual-signal=signal-B] 1–8, once every 192 ticks; does not swing while the fuel slot is full");
    });
});

describe("mergedClockTicks", () => {
    it("keeps signed and zero seeds, including an empty fold", () => {
        expect(mergedClockTicks(-6, [4])).toBe(12);
        expect(mergedClockTicks(-6, [])).toBe(-6);
        expect(mergedClockTicks(0, [])).toBe(0);
        expect(mergedClockTicks(0, [4])).toBe(0);
        expect(Object.is(mergedClockTicks(-0, []), -0)).toBe(true);
        expect(Object.is(mergedClockTicks(-0, [4]), -0)).toBe(true);
    });

    it("refuses invalid windows and fuel periods", () => {
        for (const window of [NaN, Infinity, -Infinity, 1.5]) {
            expect(mergedClockTicks(window, [])).toBeNull();
        }
        for (const fuel of [0, -1, 1.5, NaN, Infinity]) {
            expect(mergedClockTicks(6, [fuel])).toBeNull();
        }
    });

    it("is the fewest ticks that hold a whole number of periods and of every fuel clock", () => {
        expect(mergedClockTicks(128, [95, 138])).toBe(839040);
        expect(mergedClockTicks(64, [96])).toBe(192);
    });

    it("is the period when every fuel clock already fits it", () => {
        expect(mergedClockTicks(128, [64, 32])).toBe(128);
        expect(mergedClockTicks(128, [])).toBe(128);
    });

    it("is null for a period that is not a whole number of ticks", () => {
        expect(mergedClockTicks(142.5, [95])).toBeNull();
    });

    it("is null when the count does not fit a signal", () => {
        expect(mergedClockTicks(128, [9973, 9967, 9949])).toBeNull();
    });
});

describe("the clock of a blueprint with fuel inserters", () => {
    /** The lock filter is a combinator between the clock and the combinators of the windows, which takes a tick */
    const FILTER_TICKS = 1;

    /**
     * Replays the circuit of a blueprint with one clock: the tick's count, from 1, and every modulo of it, which is
     * a tick behind the count and 1 more than the count modulo the modulus, as the combinators of the windows read
     * them through the lock filter: FILTER_TICKS after they count
     */
    const enabledTicks = (blueprint: Blueprint, item_name: string, ticks: number): number[] => {
        const clock = clockOf(blueprint);
        const counted_to = constantOf(clock);
        const modulos = arithmetics(blueprint).map(entity => {
            const conditions = arithmeticOf(entity);
            return { signal: conditions.output_signal.name, modulus: conditions.second_constant };
        });
        const decider = deciders(blueprint).find(entity => entity !== clock
            && behavior(entity).includes(`"signal":{"name":"${item_name}"`))!;
        const { conditions } = deciderOf(decider);
        const enabled: number[] = [];
        for (let tick = 1 + FILTER_TICKS; tick <= ticks; tick++) {
            const counted = tick - FILTER_TICKS;
            const signals = new Map(modulos.map(modulo => [modulo.signal, ((counted - 1) % counted_to) % modulo.modulus + 1]));
            // any window enables
            if (conditionWindows(conditions).some(window => {
                const value = signals.get(window.signal)!;
                return value >= window.start && value <= window.end;
            })) {
                enabled.push(tick);
            }
        }
        return enabled;
    };

    it("enables each fuel inserter for its window of every count of its fuel clock, and the others every period", async () => {
        const result = await mergedFuel();
        const window_cycle_ticks = result.simulation_duration.ticks;
        const fuel_clock = Object.values(result.unplanned_inserter_clocks!).find(clock => clock.own_clock)!;
        const window_ticks = fuel_clock.window.end - fuel_clock.window.start + 1;

        // the rocket fuel biochambers share a fuel clock and its combinator, and the jellynut biochamber has its own
        const blueprint = result.blueprint;
        const nutrient_deciders = deciders(blueprint).filter(entity => behavior(entity).includes('"signal":{"name":"nutrients"'));
        expect(nutrient_deciders).toHaveLength(2);

        const fuel_moduli = Array.from(new Set(Object.values(result.unplanned_inserter_clocks!)
            .filter(clock => clock.own_clock).map(clock => clock.modulus))).sort((a, b) => a - b);
        expect(fuel_moduli).toEqual([176, 220]);
        // the one clock counts a whole number of every fuel clock
        const span = 7040 * 2;
        const bioflux = enabledTicks(blueprint, "bioflux", span);
        // every window cycle has the same ticks enabled
        const ofWindowCycle = (index: number) => bioflux.filter(tick => Math.floor(tick / window_cycle_ticks) === index).map(tick => tick % window_cycle_ticks);
        expect(ofWindowCycle(1).length).toBeGreaterThan(0);
        expect(ofWindowCycle(5)).toEqual(ofWindowCycle(1));
        expect(ofWindowCycle(9)).toEqual(ofWindowCycle(1));

        // one of the two nutrient combinators is enabled for a window every 176 ticks, the other every 220
        const fuelWindows = (modulus: number) => {
            const decider = nutrient_deciders.find(entity => {
                const signal = /"first_signal":\{"name":"([^"]+)"/.exec(behavior(entity))![1];
                const modulo = arithmetics(blueprint).find(other => behavior(other).includes(`"output_signal":{"name":"${signal}"`))!;
                return behavior(modulo).includes(`"second_constant":${modulus}`);
            })!;
            return enabledTicks({ ...blueprint, entities: blueprint.entities.filter(entity => !nutrient_deciders.includes(entity) || entity === decider) }, "nutrients", span);
        };
        for (const modulus of fuel_moduli) {
            const enabled = fuelWindows(modulus);
            expect(enabled.length).toBe(Math.floor(span / modulus) * window_ticks);
            const starts = enabled.filter((tick, index) => index === 0 || tick !== enabled[index - 1] + 1);
            starts.slice(1).forEach((start, index) => expect(start - starts[index]).toBe(modulus));
        }
    });

    it("keeps a clock per fuel interval, on a network of its own, when the period is not a whole number of ticks", async () => {
        const result = await separateFuel();

        expect(Number.isInteger(result.simulation_duration.ticks)).toBe(false);
        expect(result.fuel_plan?.separate_clocks_reason).toBe("fractional_period");
        const blueprint = result.subtick!.blueprint;
        const fuel_moduli = Array.from(new Set(Object.values(result.unplanned_inserter_clocks!)
            .filter(clock => clock.own_clock).map(clock => clock.modulus)));
        const fuel_clocks = blueprint.entities.filter(entity => (entity.player_description ?? "").startsWith(`${PART_OF_THE_CLOCK} Fuel clock:`));
        expect(fuel_clocks).toHaveLength(fuel_moduli.length);
        expect(fuel_clocks.map(clock => constantOf(clock)).sort()).toEqual([...fuel_moduli].sort());
        // nothing counts on the signal of the one clock
        expect(blueprint.entities.some(entity => behavior(entity).includes('"name":"signal-T"'))).toBe(false);
    });
});

describe("the combinator that fuel inserters share", () => {
    const furnaces = (...fuels: string[]) => ConfigSchema.parse({
        setpoint: { item: itemRef("iron-plate"), items_per_second: 20, copies: 1 },
        machines: [1, 2].map(id => ({ id, prototype: "steel-furnace", recipe: itemRef("iron-plate"), crafting_speed: 40, productivity: 0 })),
        belts: [["iron-ore", "iron-ore"], ["iron-plate", "iron-plate"], fuels].map((items, index) => ({ id: index + 1, type: "turbo-transport-belt", lanes: items.map(item => ({ ingredient: itemRef(item), stack_size: 4 })) })),
        inserters: [1, 2].flatMap(id => [{ id, source: { type: "belt", id: 1 }, sink: { type: "machine", id } }, { id: id + 2, source: { type: "machine", id }, sink: { type: "belt", id: 2 } },
            { id: id + 4, source: { type: "belt", id: 3 }, sink: { type: "machine", id }, filters: [itemRef(fuels[id - 1])], stack_size: 4 }]),
    }) as Parameters<typeof generateClockForConfig>[0];
    const fuelCombinators = (...fuels: string[]) => deciders(generateClockForConfig(furnaces(...fuels), { logger: quiet, verify_as_built: false, fuel_consumption_view: false }).blueprint)
        .filter(entity => entity.player_description?.startsWith("Fuel:"));
    const iconsOf = (entity: BlueprintEntity) => deciderOf(entity).outputs.map(output => output.signal.name);

    it("names every fuel of the group, and one fuel once", () => {
        const [both, ...others] = fuelCombinators("rocket-fuel", "nuclear-fuel");
        expect(others).toEqual([]);
        expect(both.player_description).toMatch(/^Fuel: 2 inserters \[item=rocket-fuel\] \[item=nuclear-fuel\] \(5, 6\)/);
        expect(iconsOf(both)).toEqual(["rocket-fuel", "nuclear-fuel"]);
        const [one] = fuelCombinators("rocket-fuel", "rocket-fuel");
        expect(one.player_description).toMatch(/^Fuel: 2 inserters \[item=rocket-fuel\] \(5, 6\)/);
        expect(iconsOf(one)).toEqual(["rocket-fuel"]);
        expect(deciderOf(both).conditions).toEqual(deciderOf(one).conditions);
    });
});

describe("the target rate in a blueprint", () => {
    it("is in the description of the blueprint, with the clock period", async () => {
        const rocket_fuel = await rocketFuel();
        expect(rocket_fuel.description).toBe([
            "Setpoint: 60 [item=rocket-fuel] per second",
            "Window cycle time: 128 ticks",
            `Made by Clock Generator ${GENERATOR.version}: https://clock.abucnasty.dev`,
            "Source: https://github.com/abucnasty/clock-generator",
        ].join("\n"));
    });

    it("has the whole ticks of a rounded clock, as its combinator counts them, and the exact ones of a subtick clock", async () => {
        const result = await separateFuel();
        const cycle = (blueprint: Blueprint) => blueprint.description!.split("\n").find(line => line.startsWith("Window cycle time"));
        expect(cycle(result.blueprint)).toBe("Window cycle time: 142 ticks (142.222 rounded down)");
        expect(clockOf(result.blueprint).player_description).toContain("142");
        expect(cycle(result.subtick!.blueprint)).toBe("Window cycle time: 142.222 ticks");
    });

    it("says on the clock decider which generator made it, in its last line and in its tags", async () => {
        const rocket_fuel = await rocketFuel();
        const clock = clockOf(rocket_fuel);
        expect((clock.player_description ?? "").split("\n").at(-1)).toBe(`Made by Clock Generator ${GENERATOR.version}: clock.abucnasty.dev`);
        expect(clock.tags).toEqual({ clock_generator: { generator: {
            name: "Clock Generator", version: GENERATOR.version,
            site: "https://clock.abucnasty.dev", source: "https://github.com/abucnasty/clock-generator",
        } } });
        expect(GENERATOR.version).toBe(JSON.parse(fs.readFileSync(path.join(__dirname, "../../../package.json"), "utf8")).version);
    });

    it("is on the clock combinator, with the period and how the one clock counts", async () => {
        const rocket_fuel = await rocketFuel();
        expect((clockOf(rocket_fuel).player_description ?? "").split("\n").slice(0, 2)).toEqual([
            "Clock for [item=rocket-fuel] 60/s. Window cycle time 128 ticks; counts 1–2688 on [virtual-signal=signal-T] (21 window cycles, for the fuel clocks); [virtual-signal=signal-clock] = that mod 128",
            "Wire every other combinator's output to the inserters it names; set them Enable if Anything > 0",
        ]);
    });

    it("says on each modulo of the clock that it is part of the clock, and what it counts", async () => {
        const rocket_fuel = await rocketFuel();
        const modulo_descriptions = arithmetics(rocket_fuel).map(entity => entity.player_description ?? "");
        expect(modulo_descriptions).toEqual([
            "Part of the clock: do not wire or change. [virtual-signal=signal-clock] = [virtual-signal=signal-T] mod 128",
            "Part of the clock: do not wire or change. [virtual-signal=signal-B] = [virtual-signal=signal-T] mod 192",
            "Part of the clock: do not wire or change. [virtual-signal=signal-C] = [virtual-signal=signal-T] mod 224",
        ]);
    });

    it("gives the rate of all copies and of one", async () => {
        const blueprint = await agriculturalScience();
        expect(blueprint.description?.split("\n")[0])
            .toBe("Setpoint: 250 [item=agricultural-science-pack] per second over 5 copies (50 each)");
    });
});

describe("the count of a clock", () => {
    const conditionsOf = (blueprint: Blueprint): Condition[] => deciders(blueprint).flatMap(entity => deciderOf(entity).conditions ?? []);
    const readsLock = (entity: BlueprintEntity) => deciderOf(entity).conditions.some(condition => condition.first_signal.name === "signal-lock");
    const isFilter = (entity: BlueprintEntity) => readsLock(entity) && deciderOf(entity).outputs.some(output => output.signal.name === "signal-everything");
    /** A decider that counts: it outputs the count it reads back, at most up to its window cycle */
    const isLoop = (entity: BlueprintEntity) => readsLock(entity) && !isFilter(entity);
    const windowDeciders = (blueprint: Blueprint) => deciders(blueprint).filter(entity => !readsLock(entity));

    const merged = async () => (await mergedFuel()).blueprint;
    const subtick = async () => (await separateFuel()).subtick!.blueprint;
    const samples = { agriculturalScience, merged, subtick };
    const blueprints: [string, keyof typeof samples][] = [
        ["agricultural science", "agriculturalScience"],
        ["rocket fuel, one clock with the fuel clocks", "merged"],
        ["rocket fuel, subtick clock and fuel clocks of their own", "subtick"],
    ];

    /** The networks of one colour of a blueprint, as the sets of connectors ("entity number:connector") a wire joins */
    const networksOf = (blueprint: Blueprint, red: boolean): Set<string>[] => {
        const adj = new Map<string, string[]>();
        const connect = (a: string, b: string) => adj.set(a, [...(adj.get(a) ?? []), b]);
        for (const [from, from_connector, to, to_connector] of blueprint.wires) {
            // the red connectors are 1 and 3, the green 2 and 4
            if ((from_connector % 2 === 1) === red) {
                connect(`${from}:${from_connector}`, `${to}:${to_connector}`);
                connect(`${to}:${to_connector}`, `${from}:${from_connector}`);
            }
        }
        const seen = new Set<string>();
        const networks: Set<string>[] = [];
        for (const start of adj.keys()) {
            if (seen.has(start)) continue;
            const net = new Set<string>([start]);
            seen.add(start);
            for (const node of net) for (const next of adj.get(node) ?? []) {
                if (!seen.has(next)) { seen.add(next); net.add(next); }
            }
            networks.push(net);
        }
        return networks;
    };
    const networkOf = (networks: Set<string>[], entity: BlueprintEntity, connector: number): Set<string> =>
        networks.find(members => members.has(`${numberOf(entity)}:${connector}`)) ?? new Set<string>();

    it.each(blueprints)("starts at 1 for every window (%s), so a switched-off clock, which reads as 0, enables nothing", async (_, kind) => {
        const blueprint = await samples[kind]();
        const lower_bounds = conditionsOf(blueprint).filter(condition => condition.comparator === "≥" || (condition.comparator === "=" && condition.first_signal.name !== "signal-lock"));
        expect(lower_bounds.length).toBeGreaterThan(0);
        expect(lower_bounds.every(condition => condition.constant! >= 1)).toBe(true);
        expect(conditionsOf(blueprint).filter(condition => condition.comparator === "≤").every(condition => condition.constant! >= 1)).toBe(true);
    });

    it.each(blueprints)("has one constant combinator, the lock, which is off (%s)", async (_, kind) => {
        const blueprint = await samples[kind]();
        const constants = blueprint.entities.filter(entity => entity.name === "constant-combinator");
        expect(constants).toHaveLength(1);
        expect(constants[0].control_behavior).toEqual({
            sections: { sections: [{ index: 1, filters: [{ index: 1, type: "virtual", name: "signal-lock", quality: "normal", comparator: "=", count: 1 }] }] },
            is_on: false,
        });
        expect(constants[0].player_description).toBe(
            "Clock lock: switch on to stop every clock; no inserter or drill is enabled while it is on. Off by default. Switching off starts the clocks again from the beginning, and the first window cycle after may be a tick off");
    });

    it.each(blueprints)("is counted by deciders that start over at 1 and wait there while the lock is on (%s)", async (_, kind) => {
        const blueprint = await samples[kind]();
        const loops = deciders(blueprint).filter(isLoop);
        expect(loops.length).toBeGreaterThan(0);
        const rows = (list: Output[] | undefined, signal: string, copy: boolean) =>
            (list ?? []).filter(row => row.signal.name === signal && (row.copy_count_from_input ?? true) === copy);
        for (const loop of loops) {
            const { conditions, outputs, else_outputs } = deciderOf(loop);
            const counted = conditions[0].first_signal.name;
            expect(conditions[0]).toMatchObject({ comparator: "<" });
            expect(conditions[0].constant).toBeGreaterThan(1);
            // the lock is off: absent, not compared with a constant
            expect(conditions).toHaveLength(2);
            expect(conditions[1]).toMatchObject({ first_signal: { name: "signal-lock" }, comparator: "=", compare_type: "and" });
            expect(conditions[1].constant).toBeUndefined();
            // the count and 1 more while counting, 1 otherwise
            expect(rows(outputs, counted, true)).toHaveLength(1);
            expect(rows(outputs, counted, false).map(row => row.constant)).toEqual([1]);
            expect(rows(else_outputs, counted, false).map(row => row.constant)).toEqual([1]);
            expect(rows(else_outputs, counted, true)).toHaveLength(0);
            // every other signal it puts out counts from 1 as well, in the same two places
            const constants = outputs.filter(row => row.copy_count_from_input === false);
            expect(constants.every(row => row.constant === 1)).toBe(true);
            expect((else_outputs ?? []).map(row => row.signal.name).sort()).toEqual(constants.map(row => row.signal.name).sort());
        }
    });

    it.each(blueprints)("is read through one filter per clock, which the lock switches off (%s)", async (_, kind) => {
        const blueprint = await samples[kind]();
        const filters = deciders(blueprint).filter(isFilter);
        expect(filters).toHaveLength(deciders(blueprint).filter(isLoop).length);
        for (const filter of filters) {
            const { conditions, outputs, else_outputs } = deciderOf(filter);
            expect(conditions).toHaveLength(1);
            expect(conditions[0]).toMatchObject({ first_signal: { name: "signal-lock" }, comparator: "=" });
            expect(conditions[0].constant).toBeUndefined();
            expect(outputs[0]).toMatchObject({ signal: { name: "signal-everything" }, copy_count_from_input: true });
            expect(else_outputs).toEqual([]);
            // the harness and the recorder find the clock and the inserters' combinators by what their descriptions start with
            const lines = (filter.player_description ?? "").split("\n");
            expect(lines[0]).toMatch(/^Part of the clock: do not wire or change\. Passes the (fuel )?clock while \[virtual-signal=signal-lock\] is off$/);
            expect(lines[0].startsWith("Clock for")).toBe(false);
            expect(lines).toHaveLength(1);
            expect(lines.some(line => /^Inserters? ([\d, ]+) for/.test(line))).toBe(false);
        }
    });

    it.each(blueprints)("reaches every clock and every filter with the lock, on red wires within reach (%s)", async (_, kind) => {
        const blueprint = await samples[kind]();
        const lock = lockOf(blueprint);
        const network = networkOf(networksOf(blueprint, true), lock, 1);
        deciders(blueprint).filter(entity => isLoop(entity) || isFilter(entity)).forEach(receiver =>
            expect(network.has(`${numberOf(receiver)}:1`), `${receiver.player_description?.split("\n")[0]}`).toBe(true));
        // never on a green network, which would join clocks that count on the same signal
        expect(blueprint.wires.some(([from, from_connector, to, to_connector]) =>
            (from === numberOf(lock) || to === numberOf(lock)) && (from_connector % 2 === 0 || to_connector % 2 === 0))).toBe(false);
        // and no wire is longer than a copper wire reaches
        const position = (entity_number: number) => blueprint.entities.find(entity => entity.entity_number === entity_number)!.position;
        blueprint.wires.forEach(([from, , to]) =>
            expect(Math.hypot(position(from).x - position(to).x, position(from).y - position(to).y)).toBeLessThanOrEqual(9));
    });

    it.each(blueprints)("is read by the combinators of the windows only through a filter (%s)", async (_, kind) => {
        const blueprint = await samples[kind]();
        const green = networksOf(blueprint, false);
        const filters = new Set(deciders(blueprint).filter(isFilter).map(numberOf));
        const windows = windowDeciders(blueprint);
        const window_inputs = new Set(windows.map(window => `${numberOf(window)}:2`));
        expect(windows.length).toBeGreaterThan(0);
        for (const window of windows) {
            const members = Array.from(networkOf(green, window, 2));
            // the output of exactly one filter, and the inputs of combinators of the windows
            const outputs = members.filter(member => member.endsWith(":4"));
            expect(outputs).toHaveLength(1);
            expect(filters.has(Number(outputs[0].split(":")[0]))).toBe(true);
            members.filter(member => member !== outputs[0]).forEach(member => expect(window_inputs.has(member), member).toBe(true));
            // and their outputs, which the game wires to inserters, are not wired here; the red wire of the lock may pass by their inputs
            blueprint.wires.filter(([from, , to]) => from === numberOf(window) || to === numberOf(window)).forEach(([from, from_connector, , to_connector]) =>
                expect([1, 2]).toContain(from === numberOf(window) ? from_connector : to_connector));
        }
    });

    it.each(blueprints)("keeps the clock off the network of the combinators of the windows (%s)", async (_, kind) => {
        const blueprint = await samples[kind]();
        const green = networksOf(blueprint, false);
        const windows = new Set(windowDeciders(blueprint).map(numberOf));
        for (const filter of deciders(blueprint).filter(isFilter)) {
            const members = Array.from(networkOf(green, filter, 2));
            expect(members.length).toBeGreaterThan(1);
            members.forEach(member => expect(windows.has(Number(member.split(":")[0])), member).toBe(false));
        }
    });

    it("ends at the period, where the clock starts over", async () => {
        const blueprint = await agriculturalScience();
        const window_cycle_ticks = Number(/Window cycle time: (\d+) ticks/.exec(blueprint.description ?? "")![1]);
        const clock = clockOf(blueprint);
        expect(deciderOf(clock).conditions[0]).toMatchObject({ first_signal: { name: "signal-clock" }, comparator: "<", constant: window_cycle_ticks });
        expect(Math.max(...conditionsOf(blueprint).flatMap(it => it.constant === undefined ? [] : [it.constant]))).toBe(window_cycle_ticks);
        expect((clock.player_description ?? "").split("\n")[0]).toContain(`Window cycle time ${window_cycle_ticks} ticks; counts 1–${window_cycle_ticks}`);
    });

    it("is, with no modulo and no fuel clock, a clock, the lock and a filter, like the example it follows", async () => {
        const blueprint = await agriculturalScience();
        expect(blueprint.entities.filter(entity => entity.name !== "decider-combinator" || readsLock(entity)).map(entity => entity.name))
            .toEqual(["decider-combinator", "constant-combinator", "decider-combinator"]);
        const clock = blueprint.entities.find(isLoop)!;
        expect(deciderOf(clock).outputs.map(row => row.signal.name)).toEqual(["signal-clock", "signal-clock"]);
        expect(deciderOf(clock).else_outputs!.map(row => row.signal.name)).toEqual(["signal-clock"]);
    });

    it("gives each modulo of the one clock 1 more than its position, from the decider that counts", async () => {
        const blueprint = await merged();
        const clock = blueprint.entities.find(isLoop)!;
        const derived = deciderOf(clock).else_outputs!.map(row => row.signal.name).filter(name => name !== "signal-T");
        const modulo_outputs = arithmetics(blueprint).map(entity => arithmeticOf(entity).output_signal.name);
        expect(derived.sort()).toEqual(modulo_outputs.sort());
        expect(derived).toContain("signal-clock");
    });

    it("gives the subtick clock its 1 in the filter after it, and not on the network it counts on", async () => {
        const blueprint = await subtick();
        // the decider of the clock and the fuel clocks add 1 to their own count only
        deciders(blueprint).filter(isLoop).forEach(loop =>
            expect(deciderOf(loop).outputs.filter(row => row.copy_count_from_input === false)).toHaveLength(1));
        const with_row = deciders(blueprint).filter(isFilter).filter(filter => deciderOf(filter).outputs.length > 1);
        expect(with_row).toHaveLength(1);
        expect(deciderOf(with_row[0]).outputs[1]).toMatchObject({ signal: { name: "signal-clock" }, copy_count_from_input: false, constant: 1 });
    });

    it.each(blueprints)("wires the filter of the main network to the output of the last combinator of it, not to the clock (%s)", async (_, kind) => {
        const blueprint = await samples[kind]();
        const entity = (entity_number: number) => blueprint.entities.find(it => it.entity_number === entity_number)!;
        // what the input of each filter is wired to directly, by the output connector of the other end
        const sources = (filter: BlueprintEntity) => blueprint.wires.flatMap(([from, from_connector, to, to_connector]) => {
            if (from === numberOf(filter) && from_connector === 2 && to_connector === 4) return [entity(to)];
            if (to === numberOf(filter) && to_connector === 2 && from_connector === 4) return [entity(from)];
            return [];
        });
        const filters = deciders(blueprint).filter(isFilter);
        const sourced = filters.map(filter => sources(filter).map(it => it.name === "arithmetic-combinator"
            ? `${it.name} ${arithmeticOf(it).operation} ${arithmeticOf(it).second_constant}`
            : (it.player_description ?? "").split(". ")[0]));
        const arithmetic = arithmetics(blueprint);
        const last_arithmetic = arithmetic.length === 0 ? null : arithmetic.reduce((last, it) => it.position.x > last.position.x ? it : last);
        const wired = (filter: BlueprintEntity) => sources(filter).map(numberOf);
        if (last_arithmetic === null) {
            // a plain clock: the filter reads the clock
            expect(sourced).toEqual([["Clock for [item=agricultural-science-pack] 250/s over 5 copies (50/s each)"]]);
        } else if (kind === "merged") {
            // modulos of the one clock: the filter reads the last of them
            expect(filters.map(wired)).toEqual([[numberOf(last_arithmetic)]]);
        } else {
            // a subtick clock: the filter reads the modulo of the subtick, which is a network of its own and not the clock's,
            // and each fuel clock is read by the filter after it
            const [main, ...fuel] = filters;
            expect(wired(main)).toEqual([numberOf(last_arithmetic)]);
            expect(last_arithmetic.player_description).toContain("the position in 1/");
            fuel.forEach(filter => expect(sources(filter).map(it => it.player_description ?? "")).toEqual([expect.stringMatching(/^Part of the clock: do not wire or change\. Fuel clock: /)]));
            const green = networksOf(blueprint, false);
            const clock = clockOf(blueprint);
            expect(networkOf(green, main, 2).has(`${numberOf(clock)}:4`)).toBe(false);
        }
    });

    it.each(blueprints)("has red wires between inputs only, so nothing outputs onto the red network of the lock (%s)", async (_, kind) => {
        const blueprint = await samples[kind]();
        const red = blueprint.wires.filter(([, from_connector]) => from_connector % 2 === 1);
        expect(red.length).toBeGreaterThan(0);
        // the red connector of the input is 1; the lock is a constant combinator, whose only one is 1 as well
        red.forEach(([from, from_connector, to, to_connector]) => expect([from_connector, to_connector], `${from} to ${to}`).toEqual([1, 1]));
        const names = new Map(blueprint.entities.map(entity => [entity.entity_number, entity.name]));
        const lock = lockOf(blueprint);
        const network = networkOf(networksOf(blueprint, true), lock, 1);
        // the red network joins the lock and combinators and nothing else
        Array.from(network).forEach(member => expect(["constant-combinator", "decider-combinator", "arithmetic-combinator"]).toContain(names.get(Number(member.split(":")[0]))));
        expect(Array.from(network).every(member => member.endsWith(":1"))).toBe(true);
    });

    describe("replaying the circuit", () => {
        const windowCycleOf = (blueprint: Blueprint) => Number(/Window cycle time: (\d+) ticks/.exec(blueprint.description ?? "")?.[1]);
        const countedBy = (loop: BlueprintEntity) => deciderOf(loop).conditions[0].first_signal.name;
        const windowCycleOfLoop = (loop: BlueprintEntity) => deciderOf(loop).conditions[0].constant!;
        const valueOf = (replay: CircuitReplay, entity: BlueprintEntity, connector: number, signal: string) => replay.network(numberOf(entity), connector).get(signal) ?? 0;
        /** The windows a combinator is open for, as positions in the window cycle: the values it checks for less 1 */
        const windowsOf = (decider: BlueprintEntity) => conditionWindows(deciderOf(decider).conditions).map(window => [window.start - 1, window.end - 1]);
        /** The combinators of the windows that read the clock of the window cycle and nothing else */
        const readingTheClock = (blueprint: Blueprint) => windowDeciders(blueprint)
            .filter(decider => deciderOf(decider).conditions.every(condition => condition.first_signal.name === "signal-clock"));
        const recordAndCheckWindows = (
            replay: CircuitReplay,
            clock_entity: BlueprintEntity,
            deciders_to_check: BlueprintEntity[],
            window_cycle_ticks: number,
            total_ticks: number,
            mark: number,
        ) => {
            const counts: number[] = [];
            const enabled = deciders_to_check.map(() => [] as boolean[]);
            for (let tick = 0; tick < total_ticks; tick++) {
                replay.step();
                counts.push(replay.output(numberOf(clock_entity)).get(countedBy(clock_entity)) ?? 0);
                deciders_to_check.forEach((decider, index) => enabled[index].push(replay.output(numberOf(decider)).size > 0));
            }
            deciders_to_check.forEach((decider, index) => {
                const windows_of = windowsOf(decider);
                const expected = counts.map(count => {
                    const position = (count - 1) % window_cycle_ticks;
                    return windows_of.some(([a, b]) => position >= a && position <= b);
                });
                expect(enabled[index].slice(mark + 2)).toEqual(expected.slice(mark, total_ticks - 2));
            });
            return { counts, enabled };
        };

        it.each(blueprints)("counts 1 to the period on every clock and starts over (%s)", async (_, kind) => {
            const blueprint = await samples[kind]();
            const replay = new CircuitReplay(blueprint);
            const loops = deciders(blueprint).filter(isLoop);
            const longest = Math.max(...loops.map(windowCycleOfLoop));
            const counts = loops.map(() => [] as number[]);
            for (let tick = 0; tick < 2.5 * longest; tick++) {
                replay.step();
                loops.forEach((loop, index) => counts[index].push(replay.output(numberOf(loop)).get(countedBy(loop)) ?? 0));
            }
            loops.forEach((loop, index) => expect(counts[index]).toEqual(counts[index].map((_, tick) => tick % windowCycleOfLoop(loop) + 1)));
        });

        it.each(blueprints)("gives the combinators of the windows a clock that counts 1 to its period (%s)", async (_, kind) => {
            const blueprint = await samples[kind]();
            const replay = new CircuitReplay(blueprint);
            const [first] = windowDeciders(blueprint);
            const seen: number[] = [];
            for (let tick = 0; tick < 2.2 * Math.max(...deciders(blueprint).filter(isLoop).map(windowCycleOfLoop)); tick++) {
                replay.step();
                seen.push(valueOf(replay, first, 2, "signal-clock"));
            }
            const steady = seen.slice(20);
            if (kind === "subtick") {
                // the subtick clock: the position in the window cycle in 1/9 ticks, from 1, a step of the scale each tick
                const [scale, modulus] = arithmetics(blueprint).map(it => arithmeticOf(it).second_constant);
                steady.slice(1).forEach((value, tick) => expect(value - 1).toBe((steady[tick] - 1 + scale) % modulus));
                expect(Math.min(...steady)).toBeGreaterThanOrEqual(1);
            } else {
                const window_cycle_ticks = windowCycleOf(blueprint);
                expect(steady.slice(1)).toEqual(steady.slice(1).map((_, tick) => steady[tick] % window_cycle_ticks + 1));
                expect(Math.min(...steady)).toBe(1);
                expect(Math.max(...steady)).toBe(window_cycle_ticks);
            }
        });

        it.each(blueprints.filter(([, kind]) => kind !== "subtick"))("enables a combinator of a window for its planned window, two ticks after the clock counts it (%s)", async (_, kind) => {
            const blueprint = await samples[kind]();
            const replay = new CircuitReplay(blueprint);
            const loop = blueprint.entities.find(isLoop)!;
            const window_cycle_ticks = windowCycleOf(blueprint);
            const deciders_read = readingTheClock(blueprint);
            expect(deciders_read.length).toBeGreaterThan(0);
            // the filter and the combinator are a tick each: what the clock counted two ticks ago is what the combinator answers
            const { enabled } = recordAndCheckWindows(replay, loop, deciders_read, window_cycle_ticks, 4 * window_cycle_ticks + 30, 2 * window_cycle_ticks + 10);
            enabled.forEach(series => expect(series.some(Boolean)).toBe(true));
        });

        it.each(blueprints)("enables nothing from the third tick the lock is on, for as long as it is, and exactly again from the second period after it is off (%s)", async (_, kind) => {
            const blueprint = await samples[kind]();
            const replay = new CircuitReplay(blueprint);
            const lock = lockOf(blueprint);
            const loops = deciders(blueprint).filter(isLoop);
            const filters = deciders(blueprint).filter(isFilter);
            const windows = windowDeciders(blueprint);
            const window_cycle_ticks = Number.isInteger(windowCycleOf(blueprint)) ? windowCycleOf(blueprint) : windowCycleOfLoop(loops[0]);
            // the windows of the subtick clock are in 1/9 ticks and left to the other tests
            const reading = kind === "subtick" ? [] : readingTheClock(blueprint);
            const counted = loops[0];
            const quietNow = () => [...filters, ...windows].every(entity => replay.output(numberOf(entity)).size === 0);

            for (let tick = 0; tick < 1000; tick++) replay.step();
            expect(quietNow()).toBe(false);
            replay.setOn(numberOf(lock), true);
            const counts_locked: number[] = [];
            const quiet_from_third: boolean[] = [];
            for (let ticks_on = 1; ticks_on <= 3000; ticks_on++) {
                replay.step();
                counts_locked.push(...loops.map(loop => replay.output(numberOf(loop)).get(countedBy(loop)) ?? 0));
                if (ticks_on >= 3) quiet_from_third.push(quietNow());
            }
            expect(quiet_from_third.every(Boolean)).toBe(true);
            expect(quiet_from_third).toHaveLength(2998);
            // every clock waits at 1
            expect(counts_locked.slice(3 * loops.length).every(count => count === 1)).toBe(true);

            replay.setOn(numberOf(lock), false);
            const { counts } = recordAndCheckWindows(replay, counted, reading, window_cycle_ticks, 4 * window_cycle_ticks + 20, 2 * window_cycle_ticks + 10);
            // the count goes on from the 1 it waited at, and starts over at its window cycle
            expect(counts.slice(0, 5)).toEqual([2, 3, 4, 5, 6]);
            expect(counts.slice(0, windowCycleOfLoop(counted) - 1).every((count, tick) => count === tick + 2)).toBe(true);
        });
    });
});

describe("lockWires", () => {
    const combinator = (x: number): Entity => ({ name: EntityType.DECIDER_COMBINATOR, position: Position.fromXY(x, 0) });
    const lock = ConstantCombinatorEntity.lock({ position: Position.fromXY(0.5, 1.5) });
    const distance = (a: Entity, b: Entity) => Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y);
    /** The entities the lock reaches over the wires, as a graph walk from the lock */
    const reached = (root: Entity, wires: ReturnType<typeof lockWires>): Set<Entity> => {
        const seen = new Set<Entity>([root]);
        for (let changed = true; changed;) {
            changed = false;
            for (const { from, to } of wires) {
                if (seen.has(from.entity) !== seen.has(to.entity)) {
                    seen.add(from.entity).add(to.entity);
                    changed = true;
                }
            }
        }
        return seen;
    };
    const row = Array.from({ length: 40 }, (_, index) => combinator(0.5 + index));

    it("reaches a receiver beside the lock with one wire", () => {
        const wires = lockWires(lock, [row[0]], row);
        expect(wires).toHaveLength(1);
        expect(wires[0]).toMatchObject({ color: "red", from: { entity: lock }, to: { entity: row[0], side: "input" } });
    });

    it("passes by the combinators between receivers that are further apart than a wire reaches, and reaches every receiver", () => {
        const receivers = [row[0], row[1], row[22], row[39]];
        const wires = lockWires(lock, receivers, row);
        const seen = reached(lock, wires);
        receivers.forEach(receiver => expect(seen.has(receiver)).toBe(true));
        expect(wires.length).toBeGreaterThan(receivers.length);
        wires.forEach(wire => {
            expect(wire.color).toBe("red");
            expect(distance(wire.from.entity, wire.to.entity)).toBeLessThanOrEqual(WIRE_REACH_TILES);
        });
        // it hops over the row and not back: each wire goes on to a combinator further along, and only inputs are wired
        wires.forEach(wire => expect(wire.to.side).toBe("input"));
        wires.slice(1).forEach(wire => expect(wire.to.entity.position.x).toBeGreaterThan(wire.from.entity.position.x));
    });

    it("takes receivers in the order of the row whatever order they come in", () => {
        const wires = lockWires(lock, [row[30], row[0], row[15]], row);
        expect(wires.every(wire => distance(wire.from.entity, wire.to.entity) <= WIRE_REACH_TILES)).toBe(true);
        [row[0], row[15], row[30]].forEach(receiver => expect(reached(lock, wires).has(receiver)).toBe(true));
    });

    it("fails where no combinator on the way lets the lock reach a receiver", () => {
        const far = combinator(20.5);
        expect(() => lockWires(lock, [row[0], far], [row[0], far])).toThrow(/does not reach the combinator at \(20.5, 0\)/);
    });
});

describe("clocks for an electronic circuit chain with recipe quality", () => {
    function circuitChain(qualified: boolean) {
        const key = (item: string) => itemRef(item, qualified ? "uncommon" : "normal");
        const stock = (id: number, item: string) => ({ id, type: "infinity-chest", item_filter: [{ item_name: key(item), request_count: 100 }] });
        const arm = (id: number, source: object, sink: object) => ({ id, source, sink, prototype: "fast-inserter", quality: "normal", stack_size: 2 });
        const config = ConfigSchema.parse({
            setpoint: { item: key("electronic-circuit"), items_per_second: 1, copies: 1 },
            belts: [],
            machines: ["copper-cable", "electronic-circuit"].map((recipe, index) => ({
                id: index + 1, recipe: { name: recipe, quality: qualified ? "uncommon" : "normal" }, crafting_speed: 2, productivity: 0,
            })),
            chests: [stock(1, "copper-plate"), stock(2, "iron-plate"), { id: 3, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true }],
            inserters: [
                arm(1, { type: "chest", id: 1 }, { type: "machine", id: 1 }),
                arm(2, { type: "machine", id: 1 }, { type: "machine", id: 2 }),
                arm(3, { type: "chest", id: 2 }, { type: "machine", id: 2 }),
                arm(4, { type: "machine", id: 2 }, { type: "chest", id: 3 }),
            ],
        });
        return generateQuietClockAlternatives(config);
    }

    let normal: ReturnType<typeof circuitChain>;
    let uncommon: ReturnType<typeof circuitChain>;
    beforeAll(() => {
        normal = circuitChain(false);
        uncommon = circuitChain(true);
    });

    it("offers the same candidates, clocks and insights as the normal chain", () => {
        const planning = (result: typeof normal) => result.alternatives.map(alternative => ({
            id: alternative.id,
            windows: alternative.result.clock_windows,
            rate: alternative.assessment.items_per_second,
            insights: alternative.insights.map(insight => insight.id),
        }));
        expect(planning(normal)[0].insights).toContain("insertion-limits");
        expect(planning(uncommon)).toEqual(planning(normal));
        expect(uncommon.not_made).toEqual(normal.not_made);
    });

    it("labels an uncommon clock with the quality before the item name", () => {
        const normal_blueprint = normal.alternatives[0].result.blueprint;
        const uncommon_blueprint = uncommon.alternatives[0].result.blueprint;
        expect(normal_blueprint.label).toBe("[item=electronic-circuit] Electronic circuit clock");
        expect(uncommon_blueprint.label).toBe("[item=electronic-circuit,quality=uncommon] Uncommon electronic circuit clock");
        expect(JSON.stringify(uncommon_blueprint)).not.toContain("/uncommon");
    });
});
