import type { FactorioData, ImportInputs } from 'clock-generator/browser';
import type { LayoutAnswers, LayoutQuery } from './layoutTypes';
import { formatSentence } from '../utils/formatProblem';
import { suggestedPasteSetpoint } from '../utils/pasteTarget';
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
        case 'layout-paste': {
            const first_inputs: ImportInputs = { research: query.research, answers: {}, setpoint: { copies: 1 } };
            const pasted = engine.importBlueprint(query.text, first_inputs, data);
            if (pasted.kind === 'problem') return pasted;
            const { setpoint, suggestion } = suggestedPasteSetpoint(pasted);
            const build_inputs: ImportInputs = {
                ...first_inputs,
                setpoint: { copies: setpoint.copies, ...(setpoint.item !== null && { item: setpoint.item }) },
            };
            const build = engine.layoutBuildOfPaste(query.text, build_inputs, pasted, data, {
                items_per_second: setpoint.items_per_second,
            });
            if ('kind' in build) return build;
            const read = engine.readLayoutBuild(build, data);
            if (read.kind === 'problem') return read;
            if (read.kind === 'refused') throw new Error(read.reason);
            const removed_circuit = pasted.notes.find(note => note.code === 'circuit:removed');
            const final_read = removed_circuit !== undefined && !read.build.notes.some(note => note.code === 'circuit:removed')
                ? { ...read, build: { ...read.build, notes: [removed_circuit, ...read.build.notes] } }
                : read;
            // Take the read's suggestion so any belt_limit or build_limit names the Layout build's own row numbers.
            return { kind: 'pasted', build, read: final_read, suggestion: suggestion === null ? null : final_read.build.suggested_target ?? suggestion };
        }
        case 'layout-edit-data':
            return engine.editDataOf(data);
        case 'layout-setpoint-limits':
            return engine.setpointLimitsOf(query.config);
        case 'layout-belt-target-rates':
            return engine.computeBeltTargetRates(query.config, query.hints);
    }
}
