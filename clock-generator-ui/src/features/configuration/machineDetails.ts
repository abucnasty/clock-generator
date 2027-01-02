import { useEffect, useState } from 'react';
import type { Config } from 'clock-generator/browser';
import type { MachineFormData } from '@/utils/configForm/formData';
import { burnsFuel, craftingMachineOf } from '@/utils/machinePrototype';
import { askEngine } from '@/worker/engineClient';
import type { CraftingMachineData, EngineAnswers } from '@/worker/types';

interface FuelsResult {
    config: Config;
    fuels: EngineAnswers['machine-row-fuels'];
    error: string | null;
}

/** Whether the engine picks the fuel of a machine: it may burn one, and names none */
export function hasAutomaticFuel(machine: MachineFormData, crafting_machines: CraftingMachineData): boolean {
    return machine.recipe !== null && machine.fuel === undefined && machine.prototype !== undefined
        && (craftingMachineOf(crafting_machines, machine.prototype) === undefined || burnsFuel(machine, crafting_machines));
}

/** Resolve the list's omitted fuels once for the current build. */
export function useMachineRowFuels(config: Config, enabled: boolean): FuelsResult | null {
    const [result, setResult] = useState<FuelsResult | null>(null);
    useEffect(() => {
        if (!enabled) return;
        let current = true;
        askEngine({ kind: 'machine-row-fuels', config }).then(
            fuels => { if (current) setResult({ config, fuels, error: null }); },
            error => {
                if (current) setResult({ config, fuels: {}, error: error instanceof Error ? error.message : 'Could not determine machine fuel.' });
            },
        );
        return () => { current = false; };
    }, [config, enabled]);
    return result?.config === config ? result : null;
}
