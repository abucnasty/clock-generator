import { FactorioDataService } from "../data/factorio-data-service";
import { EFFECT_LOW, EFFECT_SCALE, QUALITY_STEP } from "../import/speeds";
import type { Config } from "./schema";

/** How far a rounded speed is at most from the game's: half of the sixth decimal */
const ROUNDING = 0.0000005;

/** The distance to 12 decimals: a double's own noise puts no speed rounded at a half outside `ROUNDING` */
const isRounding = (distance: number): boolean => Number(distance.toFixed(12)) <= ROUNDING;

/**
 * The game's crafting speed where the typed one is a rounded form of it, else the typed one. The game holds the double
 * (n / 10000 + 1) x (base speed x quality factor), n the sum of the speed effects, a whole number. Without a quality every
 * quality is possible: the nearest value counts, and none where two different values are equally near.
 */
function gameSpeedOf(typed: number, base_speed: number, quality?: string): number {
    const levels = FactorioDataService.getAllQualities().filter(it => quality === undefined || it.name === quality).map(it => it.level);
    const near = levels.map(level => {
        const own_speed = base_speed * (1 + QUALITY_STEP * level);
        const effect = Math.max(EFFECT_LOW, Math.round((typed / own_speed - 1) * EFFECT_SCALE));
        const speed = (effect / EFFECT_SCALE + 1) * own_speed;
        return { speed, distance: Math.abs(speed - typed) };
    }).filter(it => isRounding(it.distance));
    const least = Math.min(...near.map(it => it.distance));
    const nearest = new Set(near.filter(it => it.distance === least).map(it => it.speed));
    return nearest.size === 1 ? [...nearest][0] : typed;
}

/** The row with the game's speed; the row itself where its speed stays, as without a prototype that the game data holds */
function withGameSpeed<T extends { crafting_speed?: number; quality?: string }>(row: T, prototype: { crafting_speed: number } | null): T {
    if (prototype === null || row.crafting_speed === undefined) return row;
    const crafting_speed = gameSpeedOf(row.crafting_speed, prototype.crafting_speed, row.quality);
    return crafting_speed === row.crafting_speed ? row : { ...row, crafting_speed };
}

type MachineSpeed = { prototype?: string; quality?: string; crafting_speed: number };

/** The machine with its rounded speed as the game's (gameSpeedOf); the machine itself where its speed stays */
export function withMachineGameSpeed<M extends MachineSpeed>(machine: M): M {
    return withGameSpeed(machine, machine.prototype === undefined ? null : FactorioDataService.findCraftingMachine(machine.prototype));
}

/**
 * Source of truth: the crafting speed that a build is calculated with. The config with each machine's and rocket silo's
 * rounded speed as the game's (gameSpeedOf); the same object where none changes. Everything that reads a speed to plan or
 * simulate reads it from here: the entities (config-registry.ts), the traits (build-traits.ts) and the simulator's config
 * (core-config.ts). The facts of a machine without its build (computeMachineFacts) take it from withMachineGameSpeed. The user's config, and what is saved, shown or compared of it, keeps the number as typed.
 */
export function withGameSpeeds<C extends Pick<Config, "machines" | "chests">>(config: C): C {
    const machines = config.machines.map(withMachineGameSpeed);
    const chests = config.chests?.map(chest => chest.type === "rocket-silo" && chest.crafting_speed !== undefined
        ? withGameSpeed(chest, FactorioDataService.findRocketSiloOrThrow(chest.type)) : chest);
    const changed = machines.some((machine, index) => machine !== config.machines[index]) || chests?.some((chest, index) => chest !== config.chests![index]);
    return changed ? { ...config, machines, ...(chests !== undefined && { chests }) } : config;
}
