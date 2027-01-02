import allResearch from 'clock-generator/test-data/import/parts/all-research.json';
import cableScaffold from 'clock-generator/resources/config-samples/intermediates/copper-cable/copper-cable-fast.scaffold?raw';
import data from 'clock-generator/resources/data-filtered.json?raw';
import type { FactorioData, ImportInputs, LayoutBuild, LayoutBuildRead } from 'clock-generator/browser';
import { itemRef, setBeltAdditions, setValues, type ItemRef } from 'clock-generator/light';
import { buildKey, LIBRARY_KEY, TAB_BUILD_KEY } from '@/utils/buildLibrary';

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

export interface SeededLayoutBuild {
    id?: string;
    name?: string | null;
    build: LayoutBuild;
    created_at?: number;
    opened_at?: number;
}

/** Seeds one saved Layout build into localStorage and selects it in sessionStorage as the tab's open build. */
export function seedLayoutBuild(build: LayoutBuild, options: { id?: string; name?: string | null } = {}): string {
    const id = options.id ?? 'default';
    return seedLayoutBuilds([{ id, name: options.name ?? null, build }], id);
}

/** Seeds saved Layout builds into localStorage and selects `active_id` (first by default) in sessionStorage. */
export function seedLayoutBuilds(entries: readonly SeededLayoutBuild[], active_id?: string): string {
    const builds = entries.map((entry, index) => {
        const id = entry.id ?? `build-${index + 1}`;
        const at = entries.length - index;
        localStorage.setItem(buildKey(id), JSON.stringify(entry.build));
        return {
            id,
            name: entry.name ?? null,
            item: entry.build.setpoint.item,
            createdAt: entry.created_at ?? at,
            openedAt: entry.opened_at ?? at,
        };
    });
    localStorage.setItem(LIBRARY_KEY, JSON.stringify({ version: 1, builds }));
    const open_id = active_id ?? builds[0].id;
    sessionStorage.setItem(TAB_BUILD_KEY, open_id);
    return open_id;
}

/** Builds a saved LayoutBuild from hand-written blueprint entities, with the given setpoint and research. */
export function layoutBuildOfEntities(
    engine: Pick<typeof import('clock-generator/browser'), 'encodeBlueprintFileBrowser' | 'importBlueprint' | 'layoutBuildOfPaste'>,
    factorio_data: FactorioData,
    research: ImportInputs['research'],
    entities: readonly object[],
    setpoint: { item: ItemRef | null; items_per_second?: LayoutBuild['setpoint']['items_per_second']; copies?: number },
    wires: readonly (readonly number[])[] = [],
): LayoutBuild {
    const text = engine.encodeBlueprintFileBrowser({
        blueprint: { item: 'blueprint', version: 562949954076673, entities, wires },
    } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0]);
    const inputs: ImportInputs = { research, answers: {}, setpoint: { item: setpoint.item, copies: setpoint.copies ?? 1 } };
    const pasted = engine.importBlueprint(text, inputs, factorio_data);
    if (pasted.kind === 'problem') throw new Error(pasted.problem);
    const saved = engine.layoutBuildOfPaste(text, inputs, pasted, factorio_data, {
        items_per_second: setpoint.items_per_second ?? 1,
    });
    if ('kind' in saved) throw new Error(saved.problem);
    return saved;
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

/** Edits that a test makes without a look into the build: what is on the two lanes of a belt, the recipe of a machine, the one item in the filter of an inserter */
export const carriesItems = (belt: number, lane_1: ItemRef | null, lane_2: ItemRef | null) => setBeltAdditions(belt, { lane_1: { item: lane_1 }, lane_2: { item: lane_2 } });
export const makesRecipe = (machine: number, recipe: string) => setValues([machine], { recipe });
export const allowsItem = (inserter: number, { name, quality }: ItemRef, more: { filter_mode?: 'blacklist' } = {}) =>
    setValues([inserter], { use_filters: true, filters: [{ index: 1, name, quality, comparator: '=' }], ...more });
/** What the read of a build says of its belts: the lane of each drop, the line that each inserter takes from, the pieces */
export const beltReadOf = ({ build: { layout: { drop_lanes, inserter_lines, route_pieces = [] } } }: LayoutBuildRead) => ({ drop_lanes, inserter_lines, route_pieces });
