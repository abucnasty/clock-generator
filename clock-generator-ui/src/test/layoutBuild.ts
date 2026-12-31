import allResearch from 'clock-generator/test-data/import/parts/all-research.json';
import cableScaffold from 'clock-generator/resources/config-samples/intermediates/copper-cable/copper-cable-fast.scaffold?raw';
import data from 'clock-generator/resources/data-filtered.json?raw';
import type { CircuitKind, FactorioData, ImportInputs, LayoutBuild } from 'clock-generator/browser';
import { itemRef } from 'clock-generator/light';

/** The copper cable sample, a build with one machine, as a paste of it is saved. The engine comes from the test, which alone may load it. */
export function cableLayout(engine: Pick<typeof import('clock-generator/browser'), 'importBlueprint' | 'layoutBuildOfPaste' | 'editDataOf'>) {
    const factorio_data = JSON.parse(data) as FactorioData;
    const text = cableScaffold.trim();
    const { profile, template, bonuses } = allResearch as ImportInputs['research'];
    const inputs: ImportInputs = { research: { profile, template, bonuses }, answers: {}, setpoint: { item: itemRef('copper-cable'), copies: 1 } };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind === 'problem') throw new Error(pasted.problem);
    /** Its blueprint and what the user added */
    const build = (items_per_second = 4): LayoutBuild => {
        const saved = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, { items_per_second });
        if ('kind' in saved) throw new Error(saved.problem);
        return saved;
    };
    return { factorio_data, text, inputs, build, edit_data: engine.editDataOf(factorio_data) };
}

/** The build of a paste in which circuits set these things on an entity: a test that knows no format of a build has it from here */
export const withCircuits = (build: LayoutBuild, entity_number: number, sets: readonly CircuitKind[]): LayoutBuild =>
    ({ ...build, circuit_set: { ...build.circuit_set, [entity_number]: [...sets] } });
