import allResearch from 'clock-generator/test-data/import/parts/all-research.json';
import cableScaffold from 'clock-generator/resources/config-samples/intermediates/copper-cable/copper-cable-fast.scaffold?raw';
import data from 'clock-generator/resources/data-filtered.json?raw';
import type { FactorioData, ImportInputs, LayoutBuild } from 'clock-generator/browser';
import { itemRef } from 'clock-generator/light';

/** The copper cable sample, a build with one machine, as a paste of it is saved. The engine comes from the test, which alone may load it. */
export function cableLayout(engine: Pick<typeof import('clock-generator/browser'), 'importBlueprint' | 'layoutBuildOfPaste' | 'editDataOf'>) {
    const factorio_data = JSON.parse(data) as FactorioData;
    const text = cableScaffold.trim();
    const { profile, template, bonuses } = allResearch as ImportInputs['research'];
    const inputs: ImportInputs = { research: { profile, template, bonuses }, answers: {}, setpoint: { item: itemRef('copper-cable'), copies: 1 } };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind === 'problem') throw new Error(pasted.problem);
    /** Its entities with what is stated of each */
    const build = (items_per_second = 4): LayoutBuild => {
        const saved = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, { items_per_second });
        if ('kind' in saved) throw new Error(saved.problem);
        return saved;
    };
    return { factorio_data, text, inputs, build, edit_data: engine.editDataOf(factorio_data) };
}

/** The build of a paste in which circuits set these things on an entity: a test that knows no format of a build has it from here */
export const withCircuits = (build: LayoutBuild, entity_number: number, sets: readonly ('recipe' | 'filters')[]): LayoutBuild => ({ ...build, entities: build.entities.map(record => {
    if (record.entity_number !== entity_number) return record;
    // null: the user has not said yet what to calculate with
    return { ...record, circuit_set: Object.fromEntries(sets.map(set => [set, null])) } as typeof record;
}) });

/** The record of one entity of a build, with whatever its kind has */
export const recordIn = (build: LayoutBuild | null, entity_number: number) => build!.entities.find(record => record.entity_number === entity_number) as unknown as Record<string, unknown> & { overrides?: Record<string, unknown>; number?: number };
/** The build with another record of one entity */
export const withRecord = (build: LayoutBuild, entity_number: number, change: object): LayoutBuild =>
    ({ ...build, entities: build.entities.map(record => record.entity_number === entity_number ? { ...record, ...change } as typeof record : record) });
