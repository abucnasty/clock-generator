import { useSyncExternalStore } from 'react';
import type { ClockAlternativeTask, GenerationProgress } from 'clock-generator/browser';
import { pendingClockName } from '@/utils/strategyNames';
import type { Generation } from '../simulationWorkerState';

const PRIMARY_STEP = 'First clock';

export interface GenerationProgressStore {
    get: () => GenerationProgress | null;
    set: (progress: GenerationProgress | null) => void;
    subscribe: (listener: () => void) => () => void;
}

export function createProgressStore(): GenerationProgressStore {
    let value: GenerationProgress | null = null;
    const listeners = new Set<() => void>();
    return {
        get: () => value,
        set: (progress) => {
            value = progress;
            listeners.forEach(listener => listener());
        },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
    };
}

export function useGenerationProgress(store: GenerationProgressStore): GenerationProgress | null {
    return useSyncExternalStore(store.subscribe, store.get);
}

type ProgressSource = Pick<Generation, 'running' | 'primary_pending' | 'context' | 'detail' | 'completed' | 'tasks' | 'waiting' | 'skipped'>;

/** What the progress row shows for a generation; `reused` names a slot replayed without a worker */
function progressOf(generation: ProgressSource, reused?: ClockAlternativeTask): GenerationProgress {
    const running = Array.from(generation.running.values(), pendingClockName);
    if (reused !== undefined) running.push(pendingClockName(reused));
    if (generation.primary_pending) running.unshift(PRIMARY_STEP);
    return {
        step: generation.context ? running.join(', ') : PRIMARY_STEP,
        detail: generation.detail,
        completed: generation.completed,
        // the searches are counted once it is known that they run
        total: generation.context ? 1 + generation.tasks.length - generation.waiting.length - generation.skipped.length : null,
    };
}

/** Shows the generation's progress now; a listener may cancel or replace the run before this returns */
export function reportProgress(store: GenerationProgressStore, generation: ProgressSource, reused?: ClockAlternativeTask): void {
    store.set(progressOf(generation, reused));
}
