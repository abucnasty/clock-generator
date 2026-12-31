import type { NotMadeClock } from 'clock-generator/browser';
import type { ClockAlternativeView } from '@/worker/resultTypes';

/** Why Backward Scheduling has no clock on the list. The list says it, since that strategy runs last and alone and can take long. */
export function backwardSchedulingRefusal(not_made: readonly NotMadeClock[], alternatives: readonly ClockAlternativeView[]): string | null {
    if (alternatives.some(clock => clock.strategy?.id === 'backward_scheduling')) return null;
    return not_made.find(clock => clock.id === 'backward-scheduling')?.reason ?? null;
}
