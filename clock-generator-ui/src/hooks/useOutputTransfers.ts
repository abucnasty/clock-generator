import type { Config, OutputTransferGenerationIssue, OutputTransferSummary } from 'clock-generator/browser';
import { useConfigSnapshot } from './useConfigSnapshot';
import { useDelayedEngineQuery } from './useDelayedEngineQuery';

const EMPTY_TRANSFERS: OutputTransferSummary[] = [];
const EMPTY_ISSUES: OutputTransferGenerationIssue[] = [];

/** A read-only worker query for output-route evidence and explicit generation refusals. */
export function useOutputTransfers(config: Config, enabled = true) {
    const { key, config: asked } = useConfigSnapshot(config);
    const { answer, failed, error, current } = useDelayedEngineQuery({ key, delay_ms: 180, enabled, buildQuery: () => ({ kind: 'output-transfers', config: asked }) });
    return {
        transfers: failed ? EMPTY_TRANSFERS : answer?.transfers ?? null,
        generationIssues: answer?.generation_issues ?? EMPTY_ISSUES,
        error: failed ? (error instanceof Error ? error.message : 'Could not check output routes.') : null,
        updating: !current,
    };
}
