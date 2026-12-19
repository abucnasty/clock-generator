import { canonicalRate } from 'clock-generator/light';
import type { KeplerCost, KeplerExport, OrdinarySelection } from 'clock-generator/browser';
import type { CoreAssets, KeplerBinding, KeplerReply, KeplerRequest } from './types';
import type { WorkerClockGenerator } from './workerViews';
import { runKepler } from './kepler';
import { versions } from './keplerVersion';

export interface KeplerOpen {
    type: 'kepler-open';
    expected: KeplerBinding;
    ordinary: OrdinarySelection;
    factorio_data: string;
    core: CoreAssets;
}

export type KeplerResult = KeplerReply & { plain?: KeplerExport; cost?: KeplerCost };

export async function verifyComparison(engine: WorkerClockGenerator, session: KeplerOpen, request: KeplerRequest,
    withCore: <T>(id: number, work: () => T, report: boolean) => T): Promise<KeplerResult> {
    const { expected, ordinary, factorio_data } = session;
    const revision = await versions(factorio_data);
    let cost: KeplerCost | undefined;
    let plain: KeplerExport | undefined;
    const reply = await runKepler(request, expected, config => engine.keplerInputKey(config, revision), async raw => {
        // The publication key was computed independently on the page from the ordinary plan.
        const parsed = engine.ConfigSchema.safeParse(canonicalRate(raw.config));
        const proposal = parsed.success ? engine.proposeChest(parsed.data) : { kind: 'abstain', reason: 'unsupported' } as const;
        if (!parsed.success || proposal.kind === 'abstain') {
            const reason = proposal.kind === 'abstain' ? proposal.reason : 'unsupported';
            cost = { ...expected, stage: 'comparison', rule: 'kepler_chest_v1', outcome: 'abstain', reason,
                dispatches: 0, attempts: 0, batch_members: 0, refused: 0, unknown: 0 };
            return { ...expected, type: 'kepler-result', outcome: { kind: 'abstain', reason } };
        }
        const input = { ...raw, config: parsed.data };
        if (engine.keplerInputKey(input.config, revision) !== expected.inputKey) {
            return { ...expected, type: 'kepler-result', outcome: { kind: 'error', reason: 'stale' } };
        }
        return withCore(expected.runId, () => {
            const comparison = engine.compareKepler(input, revision, ordinary, value => { cost = value; });
            try {
                const { outcome } = comparison.reply;
                if (outcome.kind === 'verified') {
                    plain = comparison.resolve(expected, outcome.ref, outcome.exportKey);
                    if (!plain || engine.keplerExportKey(plain) !== outcome.exportKey) throw Error('Expired export');
                }
                return comparison.reply;
            } finally {
                comparison.clear();
            }
        }, false);
    });
    return { ...reply, cost, ...(reply.outcome.kind === 'verified' && { plain }) };
}
