// the tests run in Node and take the engine directly, as the test files do
// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import { encodeBlueprintFileBrowser, importBlueprint, type FactorioData, type ImportBuild, type ImportInputs } from 'clock-generator/browser';
import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import allResearchJson from 'clock-generator/test-data/import/parts/all-research.json?raw';

const data = JSON.parse(factorioData) as FactorioData;
const ALL_RESEARCH = JSON.parse(allResearchJson) as ImportInputs['research'];

/** Runs the engine's blueprint import on a hand-written list of entities and wires. */
export function workerAnswerOfEntities(entities: readonly object[], wires: readonly (readonly number[])[] = []): ImportBuild {
    const text = encodeBlueprintFileBrowser({ blueprint: { item: 'blueprint', version: 562949954076673, entities, wires } } as unknown as Parameters<typeof encodeBlueprintFileBrowser>[0]);
    const outcome = importBlueprint(text, { research: ALL_RESEARCH, answers: {} }, data);
    if (outcome.kind !== 'build') throw new Error(outcome.problem);
    return outcome;
}
