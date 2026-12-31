import { describe, expect, it } from 'vitest';
import * as engine from 'clock-generator/browser';
import type { FactorioData, ImportInputs, LayoutBuild } from 'clock-generator/browser';
import {
    copyEntities, itemRef, moveEntities, placeEntities, recipeRef, removeEntities,
    type LayoutEdit, type NewEntity,
} from 'clock-generator/light';
import allResearch from 'clock-generator/test-data/import/parts/all-research.json';
import bladeScaffold from 'clock-generator/test-data/import/parts/chemical-blade.scaffold?raw';
import bladeBeaconScaffold from 'clock-generator/test-data/import/parts/chemical-blade-beacon.scaffold?raw';
import dataJson from 'clock-generator/resources/data-filtered.json?raw';
import { emptyLayoutForm, layoutForm } from '@/utils/configForm/layoutForm';
import { editorEntitiesOf, rowsOf } from '../model/entities';
import { chooseSectionEdit, factsOf, type BuildFacts, type BuildGroup, type BuildSection } from '../model/facts';
import { stateEdit } from '../model/statements';
import {
    addToSectionEdit,
    connectedOutsideOf,
    copiesCountHint,
    matchingSectionOf,
    sectionAccessibleSuffix,
    sectionIndexOf,
    sectionOptionLabel,
} from './sectionState';

const factorio_data = JSON.parse(dataJson) as FactorioData;
engine.FactorioDataService.initialize(factorio_data);
const edit_data = engine.editDataOf(factorio_data);
const { profile, template, bonuses } = allResearch as ImportInputs['research'];
const research = { profile, template, bonuses };

function loadScaffold(text: string, answers: ImportInputs['answers'] = {}): LayoutBuild {
    const inputs: ImportInputs = { research, answers, setpoint: { copies: 1 } };
    const pasted = engine.importBlueprint(text.trim(), inputs, factorio_data);
    if (pasted.kind === 'problem') throw new Error(pasted.problem);
    const saved = engine.layoutBuildOfPaste(text.trim(), inputs, pasted, factorio_data, { items_per_second: 1 });
    if ('kind' in saved) throw new Error(saved.problem);
    return saved;
}

function apply(build: LayoutBuild, ...edits: LayoutEdit[]): LayoutBuild {
    return edits.reduce((open, edit) => {
        const outcome = edit(open, edit_data);
        if (outcome.kind !== 'edited') throw new Error(JSON.stringify(outcome));
        return outcome.build;
    }, build);
}

function seen(build: LayoutBuild) {
    const read = engine.readLayoutBuild(build, factorio_data);
    if (read.kind !== 'read') throw new Error(JSON.stringify(read));
    const form = layoutForm(build, read);
    const entities = editorEntitiesOf(form._layout!.build, form);
    const facts = factsOf(form._layout!.build, read);
    return { read, form, entities, facts };
}

function stripUuids<T>(value: T): T {
    return JSON.parse(JSON.stringify(value, (key, inner) => key === '_uuid' ? undefined : inner)) as T;
}

function makeGroup(key: number, section: number, machines: number, start = key * 100): BuildGroup {
    return { key, section, machines, entities: Array.from({ length: machines }, (_, i) => start + i) };
}

function makeSection(key: number, groups: BuildGroup[]): BuildSection {
    return { key, groups, entities: groups.flatMap(g => g.entities) };
}

function rowsOfBuild(build: LayoutBuild) {
    return stripUuids(rowsOf(seen(build).entities));
}

function normalizeRowIds(rows: ReturnType<typeof rowsOfBuild>) {
    const mapOf = (items: { id: number }[]) => new Map(items.map((item, i) => [item.id, i + 1]));
    const maps: Record<string, Map<number, number>> = {
        machine: mapOf(rows.machines),
        drill: mapOf(rows.drills),
        inserter: mapOf(rows.inserters),
        belt: mapOf(rows.belts),
        chest: mapOf(rows.chests),
    };
    const remapEnd = (end: { type: string; id: number }) => ({ ...end, id: maps[end.type]?.get(end.id) ?? end.id });
    return {
        machines: rows.machines.map(m => ({ ...m, id: maps.machine.get(m.id)! })),
        drills: rows.drills.map(d => ({ ...d, id: maps.drill.get(d.id)! })),
        inserters: rows.inserters.map(ins => ({ ...ins, id: maps.inserter.get(ins.id)!, source: remapEnd(ins.source), sink: remapEnd(ins.sink) })),
        belts: rows.belts.map(b => ({ ...b, id: maps.belt.get(b.id)! })),
        chests: rows.chests.map(c => ({ ...c, id: maps.chest.get(c.id)! })),
    };
}

describe('independent entities in equal groups', () => {
    const oneGroup = (x: number): NewEntity[] => [
        { name: 'infinity-chest', position: { x: x + 1.5, y: -1.5 } },
        { name: 'stack-inserter', position: { x: x + 1.5, y: -0.5 }, direction: 8 },
        { name: 'assembling-machine-3', position: { x: x + 1.5, y: 1.5 } },
        { name: 'stack-inserter', position: { x: x + 1.5, y: 3.5 }, direction: 8 },
        { name: 'steel-chest', position: { x: x + 1.5, y: 4.5 } },
    ];
    const stock = { infinity: { stock: [{ item: itemRef('iron-plate'), count: 100 }], remove_unfiltered_items: false } };
    const handBuild = () => apply(
        emptyLayoutForm(research)._layout!.build,
        placeEntities([...oneGroup(0), ...oneGroup(20)]),
        stateEdit([1, 6], stock),
        stateEdit([3, 8], { recipe: recipeRef('iron-gear-wheel') }),
    );
    const blueprintBuild = (changed?: (entities: Record<string, unknown>[]) => Record<string, unknown>[]) => {
        const { entities: model_entities } = seen(handBuild());
        const raw = model_entities.map(({ entity_number, prototype, placed, stated }) => ({
            entity_number,
            name: prototype,
            position: placed.position,
            ...(placed.direction !== undefined && { direction: placed.direction }),
            ...(entity_number === 1 || entity_number === 6 ? { infinity_settings: { remove_unfiltered_items: false, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', count: 100 }] } } : {}),
            ...('recipe' in stated && stated.recipe !== undefined ? { recipe: stated.recipe.name } : {}),
        }));
        const entities = changed ? changed(raw) : raw;
        const text = engine.encodeBlueprintFileBrowser({
            blueprint: { item: 'blueprint', version: 562949954076673, entities },
        } as unknown as Parameters<typeof engine.encodeBlueprintFileBrowser>[0]);
        return loadScaffold(text);
    };

    it('edits one entity alone for a setting, a move and a removal in a pasted build with equal groups', () => {
        const pasted = blueprintBuild();
        const before = seen(pasted);
        expect(sectionIndexOf(before.entities, before.facts).left_out_keys.size).toBe(0);

        // Setting change on machine 3 alone (machine 8 stays untouched); compare against an independent raw blueprint paste
        const with_setting = apply(pasted, stateEdit([3], { recipe: recipeRef('copper-cable') }));
        const after_setting = seen(with_setting);
        const m3 = after_setting.entities.find((e): e is Extract<typeof e, { kind: 'machine' }> => e.entity_number === 3 && e.kind === 'machine')!;
        const m8 = after_setting.entities.find((e): e is Extract<typeof e, { kind: 'machine' }> => e.entity_number === 8 && e.kind === 'machine')!;
        expect(m3.row?.recipe?.name).toBe('copper-cable');
        expect(m8.row?.recipe?.name).toBe('iron-gear-wheel');
        const fresh_setting = blueprintBuild(entities => entities.map(e => e.entity_number === 3 ? { ...e, recipe: 'copper-cable' } : e));
        expect(rowsOfBuild(with_setting)).toEqual(rowsOfBuild(fresh_setting));

        // Move entity 3 alone (entity 8 stays at its position)
        const with_move = apply(pasted, moveEntities([3], { by: { x: 4, y: 0 } }));
        const after_move = seen(with_move);
        const fresh_move = blueprintBuild(entities => entities.map(e => e.entity_number === 3 ? { ...e, position: { x: (e.position as { x: number; y: number }).x + 4, y: (e.position as { x: number; y: number }).y } } : e));
        expect(after_move.entities.find(e => e.entity_number === 8)?.placed.position).toEqual(before.entities.find(e => e.entity_number === 8)?.placed.position);
        expect(rowsOfBuild(with_move)).toEqual(rowsOfBuild(fresh_move));

        // Remove entity 3 alone (entity 8 stays intact and keeps its own row number)
        const with_removal = apply(pasted, removeEntities([3]));
        const fresh_removal = blueprintBuild(entities => entities.filter(e => e.entity_number !== 3));
        expect(seen(with_removal).entities.find(e => e.entity_number === 8)?.id).toBe(2);
        expect(normalizeRowIds(rowsOfBuild(with_removal))).toEqual(normalizeRowIds(rowsOfBuild(fresh_removal)));
    });

    it('matches the pasted build for the same edits on a hand-made build with equal groups', () => {
        const hand = handBuild();
        const hand_setting = apply(hand, stateEdit([3], { recipe: recipeRef('copper-cable') }));
        expect(rowsOfBuild(hand_setting)).toEqual(rowsOfBuild(blueprintBuild(entities => entities.map(e =>
            e.entity_number === 3 ? { ...e, recipe: 'copper-cable' } : e))));

        const hand_move = apply(hand, moveEntities([3], { by: { x: 4, y: 0 } }));
        expect(rowsOfBuild(hand_move)).toEqual(rowsOfBuild(blueprintBuild(entities => entities.map(e =>
            e.entity_number === 3 ? { ...e, position: { x: (e.position as { x: number; y: number }).x + 4, y: (e.position as { x: number; y: number }).y } } : e))));

        const hand_removal = apply(hand, removeEntities([3]));
        expect(normalizeRowIds(rowsOfBuild(hand_removal))).toEqual(normalizeRowIds(rowsOfBuild(blueprintBuild(entities => entities.filter(e => e.entity_number !== 3)))));
    });
});

describe('section indexing, dimming and labels', () => {
    it('dims only left-out entities, keeps shared belts and reaching beacons in full colour, and names sections', () => {
        const base = loadScaffold(bladeBeaconScaffold);
        const whole = seen(base);
        expect(whole.facts.sections).toHaveLength(2);
        expect(sectionIndexOf(whole.entities, whole.facts).left_out_keys.size).toBe(0);

        const first_section = whole.facts.sections[0];
        const second_section = whole.facts.sections[1];
        const chosen_build = apply(base, chooseSectionEdit({ entities: first_section.entities }));
        const chosen = seen(chosen_build);
        const index = sectionIndexOf(chosen.entities, chosen.facts);

        // First section entities are full colour; second section entities are pale
        for (const n of first_section.entities) {
            const entity = chosen.entities.find(e => e.entity_number === n)!;
            expect(index.infoOf(entity).left_out).toBe(false);
            expect(index.infoOf(entity).section_index).toBe(1);
        }
        for (const n of second_section.entities) {
            const entity = chosen.entities.find(e => e.entity_number === n)!;
            expect(index.infoOf(entity).left_out).toBe(true);
            expect(index.infoOf(entity).section_index).toBe(2);
            expect(sectionAccessibleSuffix(index.infoOf(entity))).toBe(', Section 2, Left out');
        }

        // Belt used by the chosen section (row !== null or in chosen.lanes) stays full colour
        const lane_lines = new Set(chosen.facts.chosen!.lanes.map(l => l.line));
        const used_belts = chosen.entities.filter(e => e.kind === 'belt' && (e.row !== null || (chosen.facts.beltOf(e)?.tiles.some(t => lane_lines.has(t)) ?? false)));
        expect(used_belts.length).toBeGreaterThan(0);
        for (const belt of used_belts) expect(index.infoOf(belt).left_out).toBe(false);

        // Entities outside every unit that stay clocked (row !== null, e.g. infinity chests feeding a belt) stay full colour and offer no Add to section
        const unit_members = new Set(chosen.facts.groups.flatMap(g => g.entities));
        for (const entity of chosen.entities.filter(e => e.kind !== 'belt' && e.kind !== 'beacon' && e.row !== null && !unit_members.has(e.entity_number))) {
            expect(index.infoOf(entity).left_out).toBe(false);
            expect(index.infoOf(entity).can_add).toBe(false);
        }

        // Beacons are dimmed iff they reach no entity in the chosen section
        const chosen_set = new Set(chosen.facts.chosen!.entities);
        for (const beacon of chosen.entities.filter(e => e.kind === 'beacon')) {
            const reaches_chosen = (chosen.facts.reaches.get(beacon.entity_number) ?? []).some(n => chosen_set.has(n));
            expect(index.infoOf(beacon).left_out).toBe(!reaches_chosen);
        }

        // Section option label uses group counts and stated recipes even for unchosen sections
        const label2 = sectionOptionLabel(
            chosen.facts.sections[1],
            1,
            n => chosen.entities.find(e => e.entity_number === n) ?? null,
            recipe => recipe.name,
        );
        expect(label2).toBe('Section 2: 3 machines, chemical-science-pack');
    });

    it('keeps the chosen section when copying an entity, and adds outside entities with addToSectionEdit', () => {
        const base = loadScaffold(bladeScaffold);
        const whole = seen(base);
        const first = whole.facts.sections[0];
        const chosen_build = apply(base, chooseSectionEdit({ entities: first.entities }));

        // Copying a machine+inserter group outside keeps the original section exact and leaves the copy outside
        const unit0 = whole.facts.groups[0];
        const copied_build = apply(chosen_build, copyEntities(unit0.entities, { by: { x: 0, y: 15 } }));
        const after_copy = seen(copied_build);
        expect(after_copy.facts.chosen).not.toBeNull();
        expect(matchingSectionOf(after_copy.facts)).not.toBeNull();
        for (const n of after_copy.facts.chosen?.entities ?? []) {
            expect(first.entities).toContain(n);
        }

        // Placing a machine + inserter connected to Section 1's belt joins Section 1; connectedOutsideOf finds them
        const with_connected = apply(
            chosen_build,
            placeEntities([
                { name: 'assembling-machine-3', position: { x: 37.5, y: 1.5 } },
                { name: 'stack-inserter', position: { x: 37.5, y: 3.5 }, direction: 0 },
            ]),
        );
        const new_machine = seen(with_connected).entities.at(-2)!.entity_number;
        const new_inserter = seen(with_connected).entities.at(-1)!.entity_number;
        const with_recipe = apply(with_connected, stateEdit([new_machine], { recipe: recipeRef('advanced-circuit') }));
        const after_place = seen(with_recipe);
        const connected = connectedOutsideOf(after_place.facts);
        expect(connected).toEqual([new_machine, new_inserter].sort((a, b) => a - b));
        const added = seen(apply(with_recipe, addToSectionEdit(after_place.facts, connected)));
        expect(added.facts.chosen?.entities).toContain(new_machine);
        expect(added.facts.chosen?.entities).toContain(new_inserter);
    });

    it('reports matchingSectionOf as null when moving one machine splits the chosen section', () => {
        const base = loadScaffold(bladeScaffold);
        const whole = seen(base);
        const first = whole.facts.sections[0];
        const chosen_build = apply(base, chooseSectionEdit({ entities: first.entities }));
        const machine = chosen.machineOf(chosen_build, first.entities);
        const split = seen(apply(chosen_build, moveEntities([machine.entity_number], { by: { x: 0, y: 20 } })));
        expect(split.facts.sections.length).toBeGreaterThan(2);
        expect(matchingSectionOf(split.facts)).toBeNull();
    });
});

const chosen = {
    machineOf: (build: LayoutBuild, numbers: readonly number[]) =>
        seen(build).entities.find(e => numbers.includes(e.entity_number) && e.kind === 'machine')!,
};

describe('copiesCountHint', () => {
    const factsOfGroups = (groups: BuildGroup[], sections: BuildSection[] = [], active_chosen: BuildFacts['chosen'] = null) =>
        ({ groups, sections, chosen: active_chosen });

    it('explains when the last group is smaller', () => {
        const chem_groups = [
            makeGroup(1, 1, 9), makeGroup(2, 1, 9), makeGroup(3, 1, 9),
            makeGroup(4, 1, 9), makeGroup(5, 1, 9), makeGroup(6, 1, 5),
        ];
        expect(copiesCountHint(factsOfGroups(chem_groups), 1))
            .toBe('The last group is smaller (5 machines instead of 9), so this build counts as 1 copy.');
        const foundry_groups = [makeGroup(10, 10, 1), makeGroup(11, 10, 1)];
        const sections = [makeSection(10, foundry_groups), makeSection(1, chem_groups)];
        expect(copiesCountHint(factsOfGroups([...foundry_groups, ...chem_groups], sections), 1))
            .toBe('The last group is smaller (5 machines instead of 9), so this build counts as 1 copy.');
        // Selecting only the five 9-machine groups excludes the 5-machine group, so no hint appears
        const five_nines = chem_groups.slice(0, 5);
        expect(copiesCountHint(factsOfGroups([...foundry_groups, ...chem_groups], sections, { sections: [1], entities: five_nines.flatMap(g => g.entities), lanes: [] }), 1))
            .toBeNull();
        // Choosing the equal foundry section shows no hint
        expect(copiesCountHint(factsOfGroups([...foundry_groups, ...chem_groups], sections, { sections: [10], entities: foundry_groups.flatMap(g => g.entities), lanes: [] }), 1))
            .toBeNull();
        expect(copiesCountHint(factsOfGroups([makeGroup(1, 1, 2), makeGroup(2, 1, 2), makeGroup(3, 1, 1)]), 1))
            .toBe('The last group is smaller (1 machine instead of 2), so this build counts as 1 copy.');
    });

    it('explains other unequal group sizes and hides when copies is above 1 or groups match', () => {
        expect(copiesCountHint(factsOfGroups([makeGroup(1, 1, 4), makeGroup(2, 1, 2), makeGroup(3, 1, 4)]), 1))
            .toBe('The groups are not all equal, so this build counts as 1 copy.');
        expect(copiesCountHint(factsOfGroups([makeGroup(1, 1, 9), makeGroup(2, 1, 5)]), 2)).toBeNull();
        expect(copiesCountHint(factsOfGroups([makeGroup(1, 1, 4), makeGroup(2, 1, 4)]), 1)).toBeNull();
    });
});
