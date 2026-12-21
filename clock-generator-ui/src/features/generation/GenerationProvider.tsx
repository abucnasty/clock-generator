import { useMemo, type ReactNode } from 'react';
import { useEventCallback } from '@mui/material/utils';
import { GenerationStateContext, GenerationActionsContext, type GenerationState, type GenerationActions } from './useGeneration';

export function GenerationProvider({ state, actions, children }: { state: GenerationState; actions: GenerationActions; children: ReactNode }) {
    const current = useEventCallback(() => actions);
    const commands = useMemo<GenerationActions>(() => ({
        generate: () => current().generate(), checkOnly: () => current().checkOnly(), copy: () => current().copy(),
        goToProblem: problem => current().goToProblem(problem), cancel: () => current().cancel(),
    }), [current]);
    return (
        <GenerationActionsContext value={commands}>
            <GenerationStateContext value={state}>{children}</GenerationStateContext>
        </GenerationActionsContext>
    );
}
