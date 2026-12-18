/**
 * The build made for the part tests (two stages on one belt: four advanced circuit units and three chemical science units), pasted
 * through the real import, so a test reads the engine's own units, parts, cut lanes and whole paste.
 */
// the tests run in Node and take the engine directly, as the test files do
// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import { encodeBlueprintFileBrowser, importBlueprint, type FactorioData, type ImportInputs } from 'clock-generator/browser';
import { Option } from 'clock-generator/light';
import factorioData from '../../../clock-generator/resources/data-filtered.json?raw';
import madeScaffold from '../../../clock-generator/src/import/fixtures/parts/chemical-blade.scaffold?raw';
import allResearchJson from '../../../clock-generator/src/import/fixtures/parts/all-research.json?raw';
import type { PastedBlueprint } from '../worker/types';

const data = JSON.parse(factorioData) as FactorioData;
const ALL_RESEARCH = JSON.parse(allResearchJson) as ImportInputs['research'];

/** The pasted blueprint the worker would give for a blueprint string and these inputs; the lists are the import's own */
export function workerAnswerOf(text: string, inputs: Partial<Omit<ImportInputs, 'research'>> = {}, research: ImportInputs['research'] = ALL_RESEARCH, game_data = data): PastedBlueprint {
    const outcome = importBlueprint(text, { research, answers: {}, ...inputs }, game_data);
    if (outcome.kind !== 'build') throw new Error(outcome.problem);
    return { ...outcome, guidance: Option.none, suggested_target: Option.fromNullable(outcome.suggested_target) } as unknown as PastedBlueprint;
}

/** The same for a hand-written blueprint, given as its entities and wires */
export function workerAnswerOfEntities(entities: readonly object[], wires: readonly (readonly number[])[] = []): PastedBlueprint {
    return workerAnswerOf(encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities, wires } } as unknown as Parameters<typeof encodeBlueprintFileBrowser>[0]));
}

/** The pasted blueprint the worker would give for these inputs; the lists are the import's own */
export function madeBuild(inputs: Partial<Omit<ImportInputs, 'research'>> = {}, research: ImportInputs['research'] = ALL_RESEARCH): PastedBlueprint {
    return workerAnswerOf(madeScaffold.trim(), inputs, research);
}

/** The same, once every question it asks has an answer (the first candidate; 10 items a second for an export), as the dialog's user would give */
export function settledMadeBuild(inputs: Partial<Omit<ImportInputs, 'research'>> = {}): PastedBlueprint {
    const answers: Record<string, ImportInputs['answers'][string]> = { ...inputs.answers };
    for (let round = 0; round < 20; round++) {
        const build = madeBuild({ ...inputs, answers });
        if (build.questions.length === 0) return build;
        for (const question of build.questions) answers[question.key] = question.kind === 'lane-export' ? '10' : question.kind === 'lane-sharing' ? 'per_copy' : question.candidates[0];
    }
    throw new Error('the questions did not settle');
}
