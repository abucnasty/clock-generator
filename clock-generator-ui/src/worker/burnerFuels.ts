import type { FactorioData } from 'clock-generator/browser';
import type { CraftingMachineInfo } from './types';

type ItemFields = NonNullable<FactorioData['item_prototype']>;

/**
 * The machines, each burner with the items it burns: those with a fuel value in one of its fuel categories. They keep the
 * game data's order, in which the engine picks the fuel of a machine that names none.
 */
export function withBurnerFuels(machines: readonly CraftingMachineInfo[], items: Readonly<Partial<ItemFields>>): CraftingMachineInfo[] {
    const fuels = Object.entries(items).flatMap(([name, fields]) => fields?.fuel_value === undefined ? [] : [{ name, categories: fields.fuel_categories ?? [] }]);
    return machines.map(machine => machine.burner_fuel_categories.length === 0 ? machine : {
        ...machine,
        burner_fuels: fuels.filter(fuel => fuel.categories.some(category => machine.burner_fuel_categories.includes(category))).map(fuel => fuel.name),
    });
}
