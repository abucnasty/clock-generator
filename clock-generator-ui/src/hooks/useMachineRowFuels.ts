import { useEffect, useState } from 'react';
import type { Config } from 'clock-generator/browser';
import { askEngine } from '../worker/engineClient';
import type { EngineAnswers } from '../worker/types';

interface Result {
    config: Config;
    fuels: EngineAnswers['machine-row-fuels'];
    error: string | null;
}

/** Resolve the list's omitted fuels once for the current build. */
export function useMachineRowFuels(config: Config, enabled: boolean): Result | null {
    const [result, setResult] = useState<Result | null>(null);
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
