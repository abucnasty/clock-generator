/**
 * The values that the import gives for the entities of a build, for the test of the Rust core that reads the same values where
 * the simulator uses them (clock-generator-core/crates/core/src/build/import_values_tests.rs). docs/maintainer/entity-records.md
 * says how the two are run.
 */
import type { Config } from "../../src/config";
import { withMachineGameSpeed } from "../../src/config/game-speeds";
import { withoutOutsideSupply } from "../../src/config/outside-supply";
import { pickupLaneEnds } from "../../src/config/pickup-capture";
import { machineFuelOf } from "../../src/config/supplied-fuel";
import { configForSimulator } from "../../src/crafting/plan/core-config";
import { encodeCorpus } from "../../src/crafting/plan/run-corpus";
import { laneFeedersOfConfig, sharedLaneRunsOf } from "../../src/crafting/shared-lanes/shared-lane-layout";
import type { ItemRef } from "../../src/data/item-ref";
import { MiningDrill } from "../../src/entities/drill/mining-drill";
import { buildTraits, laneFactsOfConfig } from "../../src/entities/traits/build-traits";

/** What the import gives for an entity, by its row, as in "belt:1 lane 2" */
interface ImportValue {
    entity: string;
    /** The judged end is the one that a pickup is looked up by among the game's recordings */
    fact: "speed" | "productivity" | "fuel" | "stack" | "lane end" | "judged end" | "supply" | "hand" | "hand of an item" | "drop ticks" | "step" | "bonus step";
    item?: string;
    /** An item is its quality and name, an amount a second a reduced ratio, and a productivity a share: 0.4 for 40% */
    value: string | number | [numerator: number, denominator: number] | null;
}

/** A build as the simulator gets it for one run, and what the import gives for its entities */
interface ValueRun {
    run: string;
    config: unknown;
    /** The copies and the lanes they share, in a run of the copies */
    copies?: unknown;
    values: ImportValue[];
}
export interface ValueCase { build: string; runs: ValueRun[] }

const nameOf = (item: ItemRef): string => `${item.quality} ${item.name}`;

function valuesOf(config: Config): ImportValue[] {
    const values: ImportValue[] = [];
    for (const machine of config.machines) {
        const entity = `machine:${machine.id}`, fuel = machineFuelOf(machine, config);
        values.push({ entity, fact: "speed", value: withMachineGameSpeed(machine).crafting_speed }, { entity, fact: "productivity", value: machine.productivity / 100 },
            { entity, fact: "fuel", value: fuel === undefined ? null : nameOf(fuel) });
    }
    for (const chest of config.chests ?? []) if (chest.type === "rocket-silo") {
        const entity = `chest:${chest.id}`;
        if (chest.crafting_speed !== undefined) values.push({ entity, fact: "speed", value: chest.crafting_speed });
        if (chest.productivity !== undefined) values.push({ entity, fact: "productivity", value: chest.productivity / 100 });
    }
    const facts = laneFactsOfConfig(config);
    for (const belt of config.belts) belt.lanes.forEach((lane, index) => {
        const judged = pickupLaneEnds(belt.lanes)[index], entity = `belt:${belt.id} lane ${index + 1}`, { lane_end, supply_rate } = facts.lanesOf(belt.id)[index];
        values.push({ entity, fact: "stack", value: lane.stack_size }, { entity, fact: "lane end", value: lane_end.kind }, { entity, fact: "judged end", value: judged },
            { entity, fact: "supply", value: [supply_rate.numerator, supply_rate.denominator] });
    });
    for (const traits of Object.values(buildTraits(config))) if (traits.kind === "inserter") {
        const { entity, hand, timing } = traits;
        values.push({ entity, fact: "hand", value: hand.nominal }, ...hand.by_item.map(({ item, hand: value }) => ({ entity, fact: "hand of an item" as const, item: nameOf(item), value })));
        if (config.inserters.some(({ id, sink }, index) => `inserter:${id ?? index + 1}` === entity && sink.type === "belt")) values.push({ entity, fact: "drop ticks", value: timing.planned.drop });
    }
    for (const drill of config.drills?.configs ?? []) {
        const entity = `drill:${drill.id}`, { mining_step, bonus_step } = MiningDrill.fromConfig(drill);
        values.push({ entity, fact: "step", value: mining_step }, { entity, fact: "bonus step", value: bonus_step });
    }
    return values;
}

/** The runs of a build, each with the text that the product sends: one copy alone, and each run of the copies that share a lane */
export function valueCaseOf(build: string, given: Config): ValueCase {
    const textOf = (value: unknown) => {
        const { text, live } = encodeCorpus(value);
        if (live.length > 0) throw new Error(`${build}: ${live.join(", ")} cannot be sent`);
        return JSON.parse(text) as unknown;
    };
    const runOf = (run: string, config: Config, layout?: object): ValueRun => ({ run, config: textOf(configForSimulator(config)), ...(layout && { copies: textOf(layout) }), values: valuesOf(config) });
    const runs = [
        runOf("one copy", withoutOutsideSupply(given)),
        ...sharedLaneRunsOf(given, undefined, laneFeedersOfConfig(given)).readings.flatMap(({ under, layouts }, reading) =>
            layouts.map((layout, way) => runOf(`copies, reading ${reading + 1}, way ${way + 1}`, withoutOutsideSupply(under), layout))),
    ];
    if (runs.some(({ values }) => values.length === 0)) throw new Error("no entity with a value");
    return { build, runs };
}

const listOf = (rows: readonly unknown[], open: string, close: string): string => `${open}\n${rows.map(row => typeof row === "string" ? row : JSON.stringify(row)).join(",\n")}\n${close}`;

/** The text of a file with these cases: a line for each list of a configuration and for each value */
export const textOfCases = (cases: readonly ValueCase[]): string => `${listOf(cases.map(({ build, runs }) =>
    `{"build":${JSON.stringify(build)},"runs":${listOf(runs.map(({ run, config, copies, values }) => listOf([
        `"run":${JSON.stringify(run)}`, `"config":${listOf(Object.entries(config as object).map(([key, value]) => `${JSON.stringify(key)}:${JSON.stringify(value)}`), "{", "}")}`,
        ...(copies === undefined ? [] : [`"copies":${JSON.stringify(copies)}`]), `"values":${listOf(values, "[", "]")}`], "{", "}")), "[", "]")}}`), "[", "]")}\n`;
