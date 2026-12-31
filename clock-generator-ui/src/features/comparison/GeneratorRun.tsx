import { useEffect, useRef } from 'react';
import type { Config } from 'clock-generator/browser';
import { useSimulationWorker } from '@/features/generation';
import type { ResultsStorage } from '@/features/results/storage/keptResults';
import type { ClockAlternativeView } from '@/worker/resultTypes';
import type { OutputWait } from './clockOrder';

// the page's own results stay as they are
const nothing_kept: ResultsStorage = {
    open: () => Promise.resolve({
        persistent: false, entries: () => [], has: () => false, get: () => Promise.resolve(null),
        put: () => Promise.resolve(), setPick: () => Promise.resolve(), touch: () => Promise.resolve(),
    }),
    readShownMarker: () => null,
    writeShownMarker: () => {},
};

export interface GeneratorRunProps {
    config: Config;
    onStart: () => void;
    /** Every clock so far, called when the list changes */
    onClocks: (clocks: ClockAlternativeView[]) => void;
    onEnd: (best: ClockAlternativeView | null, wait: OutputWait) => void;
    onFail: (message: string) => void;
}

/** One run of the page's own Generate without Backward Scheduling, which the comparison runs alone. Its workers are new and end when this unmounts. Shows nothing. */
export function GeneratorRun({ config, onStart, onClocks, onEnd, onFail }: GeneratorRunProps) {
    const { initialize, is_initialized, runSimulation, is_running, generated_for, alternatives, selected_alternative_index, output_wait, error } = useSimulationWorker(nothing_kept, false, true);
    const is_asked_ref = useRef(false);

    useEffect(() => { initialize(); }, [initialize]);
    useEffect(() => {
        if (!is_initialized || is_asked_ref.current) return;
        is_asked_ref.current = true;
        onStart();
        runSimulation(config, false);
    }, [is_initialized, onStart, runSimulation, config]);
    useEffect(() => { onClocks(alternatives); }, [alternatives, onClocks]);
    useEffect(() => {
        if (error !== null) onFail(error);
        else if (generated_for !== null && !is_running) onEnd(alternatives.at(selected_alternative_index) ?? null, output_wait);
    }, [error, generated_for, is_running, alternatives, selected_alternative_index, output_wait, onEnd, onFail]);
    return null;
}
