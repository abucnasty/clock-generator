import { useSyncExternalStore } from 'react';
import type { LayoutBuild } from 'clock-generator/browser';
import type { BuildValidationIssue } from '@/utils/buildValidation';
import type { ConfigFormData } from '@/utils/configForm/formData';
import type { BuildState } from './buildState';

interface PublishedBuildState {
    build: LayoutBuild;
    setpoint: ConfigFormData['setpoint'];
    validation_issues: readonly BuildValidationIssue[];
    state: BuildState;
}

let current: PublishedBuildState | null = null;
const listeners = new Set<() => void>();

/** Publishes the active LayoutEditor build state so Header and Generate read the exact same state as Panel and Picture. */
export function publishBuildState(next: PublishedBuildState | null): void {
    if (current === next) return;
    if (
        current !== null && next !== null
        && current.build === next.build
        && current.setpoint === next.setpoint
        && current.validation_issues === next.validation_issues
        && current.state === next.state
    ) return;
    current = next;
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

const getSnapshot = (): PublishedBuildState | null => current;

/** Returns the published LayoutEditor build state when it matches the open build, or null when LayoutEditor is not mounted. */
export function usePublishedBuildState(
    build: LayoutBuild | undefined,
    setpoint: ConfigFormData['setpoint'],
    validation_issues: readonly BuildValidationIssue[],
): BuildState | null {
    const published = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    if (build === undefined || published === null) return null;
    if (published.build !== build || published.setpoint !== setpoint || published.validation_issues !== validation_issues) return null;
    return published.state;
}
