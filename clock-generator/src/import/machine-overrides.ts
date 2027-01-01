/**
 * Stated crafting speed, productivity and energy consumption bonus for machines.
 * Kept separate from `speeds.ts` so calculated speed breakdowns and `research.base`
 * stay untouched for Reset, Effects and `researchDifferences`.
 */
import type { MachineConfiguration } from "../config";
import type { FactorioData } from "../data/factorio-data-types";
import { own } from "./assemble-data";
import type { ImportInputs } from "./outcome";
import type { SpeedRow } from "./speeds";

type MachineOverride = NonNullable<ImportInputs["machine_overrides"]>[number];
type MachineId = { id: number; entity_number: number };

/** Whether a crafting machine prototype runs on a burner energy source (the only machines whose energy bonus is modelled). */
export const machineBurnsFuel = (data: Pick<FactorioData, "crafting_machine">, prototype: string): boolean =>
    own(data.crafting_machine, prototype)?.energy_source?.type === "burner";

/**
 * The effective crafting speed and energy consumption bonus for a machine row.
 * A stated `crafting_speed` keeps the typed number (rounding to a game speed happens once in `game-speeds.ts`).
 * A stated `energy_consumption_bonus` applies only to burner machines; on electric machines it is left off so `unused` reports it.
 */
export function machineSpeedFields(
    data: Pick<FactorioData, "crafting_machine">,
    prototype: string,
    row: Pick<SpeedRow, "crafting_speed" | "energy_consumption_bonus"> | undefined,
    stated: MachineOverride | undefined,
): { crafting_speed: number; energy_consumption_bonus?: number } {
    const crafting_speed = stated?.crafting_speed ?? row?.crafting_speed?.toDecimal() ?? own(data.crafting_machine, prototype)?.crafting_speed ?? 1;
    const stated_energy = machineBurnsFuel(data, prototype) ? stated?.energy_consumption_bonus : undefined;
    const energy_consumption_bonus = stated_energy ?? row?.energy_consumption_bonus?.toDecimal();
    return { crafting_speed, ...(energy_consumption_bonus !== undefined && { energy_consumption_bonus }) };
}

/** Replaces researched machine productivities with stated total productivities (including research), keeping `research.base` unchanged. */
export function withStatedMachineProductivity(
    machines: MachineConfiguration[],
    ids: readonly MachineId[],
    machine_overrides: ImportInputs["machine_overrides"],
): MachineConfiguration[] {
    if (machine_overrides === undefined) return machines;
    let changed = false;
    const next = machines.map((machine, index) => {
        const productivity = machine_overrides[ids[index].entity_number]?.productivity;
        if (productivity === undefined || machine.productivity === productivity) return machine;
        changed = true;
        return { ...machine, productivity };
    });
    return changed ? next : machines;
}
