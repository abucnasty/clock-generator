import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pastedConfigOf } from "../../tests/paste-suites";
import { requestOf } from "../crafting/plan/run-backend";
import { createEntityRegistryFromConfig } from "../crafting/sequence/config-registry";
import { Chest, Entity, EntityId } from "../entities";
import { buildTraits, type MachineTraits } from "../entities/traits/build-traits";
import { computeMachineFacts, machineFactsOfEntity } from "../entities/traits/machine-facts-of";
import { parseConfigFromObject } from "./config-browser";
import { config_paths } from "./config-paths";
import type { Config } from "./schema";
import type { MachineConfiguration } from "./schema-entities";
import { pastedMachineFacts } from "./suggested-target";

const read = (file: string): Config => parseConfigFromObject(JSON.parse(fs.readFileSync(file, "utf8")));

/** The speeds that the entities, their facts, the planner's traits, the simulator's request and the facts of the machine alone hold for each machine */
function speedsUsed(config: Config) {
    const registry = createEntityRegistryFromConfig(config);
    const traits = buildTraits(config);
    const sent = JSON.parse(requestOf(config, {}).config_text) as Config;
    return config.machines.map((machine, index) => {
        const id = EntityId.forMachine(machine.id);
        const entity = registry.getEntityByIdOrThrow(id);
        if (!Entity.isMachine(entity)) throw new Error(`${id.id} is no machine`);
        return [
            entity.metadata.crafting_speed, machineFactsOfEntity(entity).crafting_speed, (traits[id.id] as MachineTraits).production.speed,
            sent.machines[index].crafting_speed, computeMachineFacts(machine).crafting_speed, pastedMachineFacts(machine)?.crafting_speed,
        ];
    });
}

const everywhere = (speed: number) => Array.from({ length: 6 }, () => speed);

/** A sample's build with this machine as its first */
function buildWith(machine: Partial<MachineConfiguration>): Config {
    const config = read(config_paths.AUTOMATION_SCIENCE_240);
    const { prototype: _prototype, quality: _quality, ...first } = config.machines[0];
    return { ...config, machines: [{ ...first, ...machine }, ...config.machines.slice(1)] };
}

type Case = [name: string, machine: Partial<MachineConfiguration>, used: number];
const AM3 = "assembling-machine-3";

describe("the crafting speed that a build is calculated with", () => {
    it.each<Case>([
        ["the exact decimal, with its quality", { prototype: AM3, quality: "legendary", crafting_speed: 63.0078125 }, 63.00781250000001],
        ["the exact decimal, without a quality", { prototype: AM3, crafting_speed: 63.0078125 }, 63.00781250000001],
        ["cut to 6 decimals, with its quality", { prototype: AM3, quality: "legendary", crafting_speed: 63.007813 }, 63.00781250000001],
        ["cut to 6 decimals, without a quality", { prototype: AM3, crafting_speed: 63.007813 }, 63.00781250000001],
        ["a half rounded down", { prototype: AM3, crafting_speed: 63.007812 }, 63.00781250000001],
        ["another quality's double, with its own quality", { prototype: AM3, quality: "normal", crafting_speed: 26.634375 }, 26.634375000000002],
    ])("is the game's for a rounded speed: %s", (_name, machine, used) => {
        const config = buildWith(machine);
        const before = structuredClone(config);
        expect(speedsUsed(config)[0]).toEqual(everywhere(used));
        expect(config).toEqual(before);
    });

    it.each<Case>([
        ["0.000001 from the game's", { prototype: AM3, crafting_speed: 63.0078135 }, 63.0078135],
        ["far from every value", { prototype: AM3, crafting_speed: 63.00783 }, 63.00783],
        ["rounded for another quality only", { prototype: AM3, quality: "normal", crafting_speed: 63.007813 }, 63.007813],
        ["no prototype", { crafting_speed: 63.0078125 }, 63.0078125],
        ["a prototype the game data does not have", { prototype: "mod-assembler", crafting_speed: 63.0078125 }, 63.0078125],
        ["the game's double", { prototype: AM3, crafting_speed: 63.00781250000001 }, 63.00781250000001],
        ["the game's double for one quality, near another's", { prototype: AM3, crafting_speed: 26.634375 }, 26.634375],
        ["equally near to two values", { prototype: AM3, crafting_speed: 0.329875 }, 0.329875],
        ["below the lowest speed effect", { prototype: AM3, quality: "normal", crafting_speed: 0.24 }, 0.24],
    ])("is the typed one: %s", (_name, machine, used) => {
        expect(speedsUsed(buildWith(machine))[0]).toEqual(everywhere(used));
    });

    it.each([[1.0868, 1.0868], [1.1001000004, 1.1001], [1.100102, 1.100102], [undefined, 1]])("of a rocket silo typed as %s is %s", (typed, used) => {
        const base = buildWith({});
        const config: Config = { ...base, chests: [...base.chests ?? [], { type: "rocket-silo", id: 99, ...(typed !== undefined && { crafting_speed: typed }) }] };
        const silo = createEntityRegistryFromConfig(config).getEntityByIdOrThrow(EntityId.forChest(99));
        if (!Entity.isChest(silo) || !Chest.isRocketSilo(silo)) throw new Error("chest 99 is no rocket silo");
        expect(silo.crafting_speed).toBe(used);
        const sent = JSON.parse(requestOf(config, {}).config_text) as Config;
        expect(sent.chests?.find(chest => chest.id === 99)).toHaveProperty(...(typed === undefined ? ["type", "rocket-silo"] : ["crafting_speed", used]) as [string, unknown]);
        expect(config.chests?.find(chest => chest.id === 99)).toEqual({ type: "rocket-silo", id: 99, ...(typed !== undefined && { crafting_speed: typed }) });
    });

    it("is the game's double for a pasted blueprint, which keeps the exact decimal", () => {
        const config = parseConfigFromObject(JSON.parse(JSON.stringify(pastedConfigOf("utility-320", 1).config)));
        const pasted = config.machines.flatMap((machine, index) => machine.crafting_speed === 63.0078125 ? [index] : []);
        expect(pasted.length).toBeGreaterThan(0);
        const used = speedsUsed(config);
        for (const index of pasted) expect(used[index]).toEqual(everywhere(63.00781250000001));
    });

    it("differs from the typed one in four sample configs only", () => {
        const changed = Object.values(config_paths).flatMap(file => {
            const config = read(file);
            const used = speedsUsed(config);
            return config.machines.flatMap((machine, index) => used[index].every(speed => speed === machine.crafting_speed) ? []
                : [`${path.basename(file)}: ${machine.crafting_speed} -> ${[...new Set(used[index])].join(", ")}`]);
        });
        expect([...new Set(changed)].sort()).toEqual([
            "inserter-crafting-240-shared-signal-clock.json: 86.1655 -> 86.16550000000001",
            "iron-ore-voider-400-overbeaconed.json: 26.634375 -> 26.634375000000002",
            "military-240.json: 63.0078125 -> 63.00781250000001",
            "utility-480-lds-foundry-chain.json: 63.007813 -> 63.00781250000001",
        ]);
    });
});
