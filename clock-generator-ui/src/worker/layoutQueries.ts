import type { FactorioData } from 'clock-generator/browser';
import type { LayoutAnswers, LayoutQuery } from './layoutTypes';
import { formatSentence } from '../utils/formatProblem';
import type { EngineQuery } from './types';
import type { WorkerClockGenerator } from './workerViews';

export const isLayoutQuery = (query: EngineQuery): query is LayoutQuery => query.kind.startsWith('layout-');

/** The answers about a build that is saved as its entities. Only the worker loads the engine, so it hands over its own. */
export function answerLayoutQuery(query: LayoutQuery, engine: WorkerClockGenerator, data: FactorioData): LayoutAnswers[LayoutQuery['kind']] {
    switch (query.kind) {
        case 'layout-read': {
            const reason = formatSentence(query.build);
            return reason !== null ? { kind: 'refused', reason } : engine.readLayoutBuild(query.build, data);
        }
        case 'layout-of-paste': {
            const build = engine.importBlueprint(query.text, query.inputs, data);
            return build.kind === 'problem' ? build : engine.layoutBuildOfPaste(query.text, query.inputs, build, data, query.choices);
        }
        case 'layout-edit-data':
            return engine.editDataOf(data);
        case 'layout-setpoint-limits':
            return engine.setpointLimitsOf(query.config);
        case 'layout-belt-target-rates':
            return engine.computeBeltTargetRates(query.config, query.drop_landings);
    }
}
