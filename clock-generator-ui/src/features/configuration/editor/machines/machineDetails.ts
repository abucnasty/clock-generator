import { useEffect, useState } from 'react';
import type { Config, MachineTargetRate, OutputTransferGenerationIssue, OutputTransferSummary } from 'clock-generator/browser';
import { useConfigSnapshot } from '@/hooks/useConfigSnapshot';
import { useMachineFacts } from '@/hooks/useMachineFacts';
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

/**
 * A machine's facts with the fuel it takes: the one it names, else the engine's pick in `row_fuels`, which is undefined
 * for a machine without an automatic fuel and null while the engine is asked
 */
export function useFuelledMachineFacts(machine: MachineFormData | null, row_fuels: FuelsResult | null | undefined, enabled = true) {
    const fuel = machine?.fuel ?? (machine ? row_fuels?.fuels[machine.id] : undefined);
    const { facts, error, updating } = useMachineFacts({ ...(machine ?? { recipe: null, productivity: 0, crafting_speed: 1 }), fuel },
        enabled && row_fuels !== null && !row_fuels?.error);
    return { fuel, facts, error: row_fuels?.error ?? error, updating: row_fuels === null || updating };
}

interface RatesResult {
    key: string;
    rates: MachineTargetRate[] | null;
    error: string | null;
}

/** Query only while the optional target view is open; never show another config's rates. */
export function useMachineTargetRates(config: Config, enabled: boolean) {
    const { key, config: asked } = useConfigSnapshot(config);
    const [result, setResult] = useState<RatesResult | null>(null);
    useEffect(() => {
        if (!enabled) return;
        let current = true;
        // Coalesce edits while typing a target or machine setting.
        const timer = setTimeout(() => {
            askEngine({ kind: 'machine-target-rates', config: asked }).then(
                rates => { if (current) setResult({ key, rates, error: null }); },
                error => { if (current) setResult({ key, rates: null, error: error instanceof Error ? error.message : 'Could not calculate rates at the setpoint.' }); },
            );
        }, 180);
        return () => { current = false; clearTimeout(timer); };
    }, [enabled, key, asked]);
    const current = result?.key === key ? result : null;
    return {
        rates: current?.rates ?? null,
        error: current?.error ?? null,
        updating: enabled && current === null,
    };
}

/** A machine's own output routes and generation issues among the build's: its row and its dialog read them alike */
export function machineOutputRoutes(transfers: readonly OutputTransferSummary[] | null | undefined, issues: OutputTransferGenerationIssue[], machine_id: number | null) {
    return { transfer: transfers?.find(transfer => transfer.source.type === 'machine' && transfer.source.id === machine_id) ?? null, issues: issues.filter(issue => issue.machine_id === machine_id) };
}
