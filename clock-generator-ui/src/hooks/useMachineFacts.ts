import type { ItemRef, RecipeRef } from "clock-generator/light";
import { useEffect, useMemo, useState } from 'react';
import type { ComputeMachineFactsParams, SerializableMachineFacts } from 'clock-generator/browser';
import { useKeyedSnapshot } from './useConfigSnapshot';
import { askEngine } from '../worker/engineClient';
import { machinesMaxOf, type MachinesMax } from '../utils/targetRateLimit';
import type { TargetCounts } from '../utils/targetCounts';

interface UseMachineFactsResult {
    facts: SerializableMachineFacts | null;
    error: string | null;
    updating: boolean;
}

// Machines configured alike share pending work and resolved facts.
const requests = new Map<string, Promise<SerializableMachineFacts | null>>();
const known = new Map<string, SerializableMachineFacts | null>();

type DraftMachineFactsParams = Omit<ComputeMachineFactsParams, 'recipe'> & { recipe: RecipeRef | null };

function keyOf({
    recipe, productivity, crafting_speed, prototype, quality, energy_consumption_bonus, fuel,
}: DraftMachineFactsParams): string {
    // the engine reads a machine's quality only with its prototype, to tell what a rounded speed stands for
    return JSON.stringify({ recipe, productivity, crafting_speed, prototype, quality: prototype === undefined ? undefined : quality, energy_consumption_bonus, fuel });
}

function requestFacts(key: string, params: ComputeMachineFactsParams): Promise<SerializableMachineFacts | null> {
    // A request may finish between another consumer's render and its effect.
    if (known.has(key)) return Promise.resolve(known.get(key) ?? null);
    let request = requests.get(key);
    if (!request) {
        request = askEngine({ kind: 'machine-facts', params }).then(
            (facts) => {
                known.set(key, facts);
                requests.delete(key);
                return facts;
            },
            (error) => {
                requests.delete(key);
                throw error;
            },
        );
        requests.set(key, request);
    }
    return request;
}

/**
 * Hook to compute machine facts on-the-fly based on the machine's settings.
 *
 * The engine's worker computes them. Previously computed facts for these settings are at hand at once.
 */
export function useMachineFacts(params: DraftMachineFactsParams, enabled = true): UseMachineFactsResult {
    const { recipe } = params;
    const key = keyOf(params);
    const settings = useKeyedSnapshot(key, params);
    const [shown, setShown] = useState<{ key: string; facts: SerializableMachineFacts | null; error: string | null }>({ key: '', facts: null, error: null });

    useEffect(() => {
        if (!enabled || !recipe || known.has(key)) {
            return;
        }
        let current = true;
        requestFacts(key, { ...settings, recipe }).then(
            (facts) => {
                if (current) setShown({ key, facts, error: null });
            },
            (e) => {
                if (current) setShown({ key, facts: null, error: e instanceof Error ? e.message : 'Unknown error' });
            },
        );
        return () => {
            current = false;
        };
    }, [enabled, key, recipe, settings]);

    if (!enabled || !recipe) {
        return { facts: null, error: null, updating: false };
    }
    const facts = known.get(key);
    return known.has(key)
        ? { facts: facts ?? null, error: null, updating: false }
        : shown.key === key ? { facts: shown.facts, error: shown.error, updating: false }
            : { facts: null, error: null, updating: true };
}

interface MachineSettings extends DraftMachineFactsParams {
    id: number;
    /** What the machine puts into its result target is taken back into it (see `resultComesBack`) */
    comes_back?: boolean;
}

/**
 * The most the machines making the target `item` can make together in one copy of the build (or, for a target that
 * counts the item destroyed, the most they destroy), from their Machine Facts (see `machinesMaxOf`). Null when none
 * makes it, or when a machine has no facts (no recipe, still being worked out, or could not be worked out).
 */
export function useMachinesMax(item: ItemRef | null, machines: MachineSettings[], counts: TargetCounts = 'made'): MachinesMax | null {
    const keys = item === null ? [] : machines.map(machine => machine.recipe === null ? null : keyOf(machine));
    const wanted = item === null ? [] : machines.flatMap((machine, index) => {
        const key = keys[index];
        return machine.recipe === null || key === null || known.has(key) ? [] : [{ key, machine: { ...machine, recipe: machine.recipe } }];
    });
    const pending = useKeyedSnapshot(JSON.stringify(wanted.map(request => request.key)), wanted);
    // counts the facts that have come in, so that the page is drawn again with them
    const [, setArrived] = useState(0);

    useEffect(() => {
        let current = true;
        for (const { key, machine } of pending) {
            requestFacts(key, machine).then(
                () => {
                    if (current) setArrived((count) => count + 1);
                },
                // facts that fail leave the sum unknown: no problem found, rather than one from a sum that is too low
                () => {},
            );
        }
        return () => {
            current = false;
        };
    }, [pending]);

    const max = item === null ? null : machinesMaxOf(item, machines.map((machine, index) => {
        const key = keys[index];
        return { id: machine.id, facts: key === null ? null : known.get(key), comes_back: machine.comes_back };
    }), counts);
    // the same object while the machines and their sum are the same, for what is worked out from it
    const ids = max?.machine_ids.join(',') ?? null;
    const per_copy = max?.per_copy ?? null;
    const numerator = max?.per_copy_ratio?.numerator ?? null;
    const denominator = max?.per_copy_ratio?.denominator ?? null;
    return useMemo(
        () => (ids === null || per_copy === null ? null : {
            machine_ids: ids.split(',').map(Number),
            per_copy,
            ...(numerator !== null && denominator !== null && { per_copy_ratio: { numerator, denominator } }),
        }),
        [ids, per_copy, numerator, denominator],
    );
}
