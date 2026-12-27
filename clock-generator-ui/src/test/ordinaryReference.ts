import type { WorkerResponse } from '../worker/types';
import type { ClockAlternativeRunView } from '../worker/resultTypes';

// The frozen archives predate output bindings and what the check of the selected clock reads. Validate those before comparing
// every pre-existing member, including merged and nested clocks.
function referenceRun(run: ClockAlternativeRunView | null): unknown {
    if (!run) return run;
    const project = ({ output_binding, finished, ...clock }: ClockAlternativeRunView['alternatives'][number]) => {
        const binding = JSON.parse(output_binding ?? 'null');
        if (!Array.isArray(binding?.routes) || binding.cycle_ticks !== clock.cycleTicks
            || !binding.timed || !binding.schedule || !binding.windows) throw Error('Invalid worker output binding');
        if (finished !== undefined && (finished.expected_output_items !== clock.expectedOutputItems || !finished.clock_windows)) throw Error('Invalid clock to check');
        return clock;
    };
    return { ...run, alternatives: run.alternatives.map(project),
        ...(run.merged_windows && { merged_windows: Object.fromEntries(Object.entries(run.merged_windows)
            .map(([index, clock]) => [index, project(clock)])) }),
        ...(run.also && { also: run.also.map(referenceRun) }) };
}

export function referenceMessage(value: unknown): unknown {
    const message = value as WorkerResponse;
    if (message.type === 'primary-completed') return { ...message, primary: referenceRun(message.primary) };
    if (message.type !== 'task-completed') return value;
    const smaller = message.smallerTimeStudy;
    return { ...message, run: referenceRun(message.run),
        ...(message.neighbours && { neighbours: message.neighbours.map(referenceRun) }),
        ...(smaller && { smallerTimeStudy: { ...smaller, run: referenceRun(smaller.run) } }) };
}
