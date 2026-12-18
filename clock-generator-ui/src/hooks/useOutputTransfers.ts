import { useEffect, useState } from 'react';
import type { Config, OutputTransferGenerationIssue, OutputTransferSummary } from 'clock-generator/browser';
import { useConfigSnapshot } from "./useConfigSnapshot";
import { askEngine } from '../worker/engineClient';

interface Result {
    key: string;
    transfers: OutputTransferSummary[];
    generation_issues: OutputTransferGenerationIssue[];
    error: string | null;
}

const EMPTY_ISSUES: OutputTransferGenerationIssue[] = [];

/** A read-only worker query for output-route evidence and explicit generation refusals. */
export function useOutputTransfers(config: Config, enabled = true) {
    const { key, config: asked } = useConfigSnapshot(config);
    const [result, setResult] = useState<Result | null>(null);

    useEffect(() => {
        if (!enabled) return;
        let current = true;
        const timer = setTimeout(() => {
            askEngine({ kind: 'output-transfers', config: asked }).then(
                answer => {
                    if (current) setResult({ key, transfers: answer.transfers, generation_issues: answer.generation_issues, error: null });
                },
                error => {
                    if (current) setResult({ key, transfers: [], generation_issues: [], error: error instanceof Error ? error.message : 'Could not check output routes.' });
                },
            );
        }, 180);
        return () => { current = false; clearTimeout(timer); };
    }, [enabled, key, asked]);

    const current = result?.key === key ? result : null;
    return {
        transfers: current?.transfers ?? null,
        generationIssues: current?.generation_issues ?? EMPTY_ISSUES,
        error: current?.error ?? null,
        updating: current === null,
    };
}
