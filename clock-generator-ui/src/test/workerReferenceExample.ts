import factorioData from 'clock-generator/resources/data-filtered.json?raw';
import type { Config, FactorioData } from 'clock-generator/browser';
import { withoutPastedBuild } from 'clock-generator/light';
import { buildExampleLayout, exampleAnswersPath, exampleBlueprintPath, type ExampleAnswers } from '../../scripts/example-layout.ts';
import { EXAMPLES } from '../../scripts/examples.ts';
import { formDataToConfig } from '../utils/configForm/configMapping';
import { layoutForm } from '../utils/configForm/layoutForm';

declare const process: { getBuiltinModule(name: 'node:fs'): { readFileSync(file: string, encoding: 'utf8'): string } };
const { readFileSync } = process.getBuiltinModule('node:fs');

const FACTORIO_DATA = JSON.parse(factorioData) as FactorioData;
const samplePath = (relative: string) => decodeURIComponent(new URL(import.meta.resolve(`clock-generator/resources/config-samples/${relative}`)).pathname);

export type WorkerReferenceExample = 'utility' | 'chemical' | 'electromagnetic';

const EXAMPLE_IDS: Record<WorkerReferenceExample, string> = {
    utility: 'utility-science',
    chemical: 'chemical-science',
    electromagnetic: 'electromagnetic-science',
};

const cached = new Map<WorkerReferenceExample, Config>();

/** The shipped example's Layout build, read as the page opens it and sends it to the worker. */
export function workerReferenceExample(name: WorkerReferenceExample): Config {
    const existing = cached.get(name);
    if (existing !== undefined) return structuredClone(existing);
    const id = EXAMPLE_IDS[name];
    const entry = EXAMPLES.find(example => example.id === id);
    if (entry === undefined) throw new Error(`Missing shipped example ${id}`);
    const blueprint = readFileSync(samplePath(exampleBlueprintPath(entry.path)), 'utf8');
    const answers = JSON.parse(readFileSync(samplePath(exampleAnswersPath(entry.path)), 'utf8')) as ExampleAnswers;
    const { build, read } = buildExampleLayout(id, blueprint, answers, FACTORIO_DATA);
    const config = withoutPastedBuild(formDataToConfig(layoutForm(build, read)));
    cached.set(name, config);
    return structuredClone(config);
}
