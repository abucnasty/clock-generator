import { expect, it } from 'vitest';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { copyEntities, itemRef, placeEntities, recipeRef, type LayoutEdit, type NewEntity } from 'clock-generator/light';
import { cableLayout, withCircuits } from '@/test/layoutBuild';
import { emptyLayoutForm, layoutForm } from '@/utils/configForm/layoutForm';
import { stateBeltEdit } from './belts';
import { editInfinityRow, editRequestRow, editSlotFilters } from './chestFilters';
import { editorEntitiesOf, type EditorEntity, type EntityOf, type SettingsKind } from './entities';
import { answerEdit, chooseSectionEdit, factsOf } from './facts';
import { overridesOf } from './overrides';
import { recipeEdit, stateEdit, type StatedPatch } from './statements';

// What the Layout view may count on, whatever a build is saved as (docs/maintainer/layout-view-model.md). A new format or a
// new reader is put behind the model with these tests as they are: they say what is stated and what comes of it, never where it is kept.

const { build: cableBuild, edit_data, factorio_data, inputs } = cableLayout(engine);
// the engine looks up here what a recipe gives, as it does on the page
engine.FactorioDataService.initialize(factorio_data);

const made = (build: LayoutBuild, ...edits: LayoutEdit[]) => edits.reduce((open, edit) => {
    const outcome = edit(open, edit_data);
    if (outcome.kind === 'refused') throw new Error(outcome.reason);
    return outcome.build;
}, build);
/** The build as the page has it once it was read */
function seen(build: LayoutBuild) {
    const read = engine.readLayoutBuild(build, factorio_data);
    if (read.kind !== 'read') throw new Error(JSON.stringify(read));
    const form = layoutForm(build, read);
    const entities = editorEntitiesOf(form._layout!.build, form);
    return {
        entities, facts: factsOf(form._layout!.build, read),
        entityOf: <Kind extends SettingsKind>(number: number, kind: Kind) => entities.find(entity => entity.entity_number === number && entity.kind === kind) as EntityOf<Kind>,
    };
}
const empty = () => emptyLayoutForm(inputs.research)._layout!.build;
const at = (name: string, x: number, y: number, more: Partial<NewEntity> = {}): NewEntity => ({ name, position: { x, y }, ...more });
const belt = (x: number) => at('turbo-transport-belt', x + 0.5, 4.5, { direction: 4 });

const [MACHINE, INSERTER, BELT, DRILL, BEACON, WAGON, INFINITY, REQUESTER, SILO, ENTRANCE] = [1, 2, 3, 8, 10, 11, 12, 13, 14, 15];
/** One of each kind. An inserter takes from the belt for the machine, and the drill mines into the chest. */
const handMade = () => made(empty(), placeEntities([
    at('assembling-machine-3', 1.5, 1.5), at('stack-inserter', 1.5, 3.5, { direction: 8 }), ...[0, 1, 2, 3, 4].map(belt),
    at('electric-mining-drill', 11.5, 1.5, { direction: 8 }), at('steel-chest', 11.5, 3.5), at('beacon', 5.5, 1.5),
    at('cargo-wagon', 20, 5), at('infinity-chest', 30.5, 3.5), at('requester-chest', 31.5, 3.5), at('rocket-silo', 40.5, 4.5),
    at('turbo-underground-belt', 50.5, 4.5, { type: 'input', direction: 4 }),
]));
const module = itemRef('productivity-module-3', 'legendary');

it('has an entity for each one of the build, with where it stands, what it is, and its row or none', () => {
    const { entityOf, entities } = seen(handMade());
    expect(entities.map(({ entity_number }) => entity_number)).toEqual(Array.from({ length: 15 }, (_, index) => index + 1));
    expect(entityOf(MACHINE, 'machine')).toMatchObject({ prototype: 'assembling-machine-3', label: 'Machine 1', row: null, placed: { name: 'assembling-machine-3', position: { x: 1.5, y: 1.5 } } });
    expect(entityOf(MACHINE, 'machine').quality).toBeUndefined();
    expect(entityOf(BEACON, 'beacon')).toMatchObject({ label: null, id: null, row: null });
    const better = seen(made(handMade(), stateEdit([MACHINE], { prototype: 'assembling-machine-2', quality: 'epic' })));
    expect(better.entityOf(MACHINE, 'machine')).toMatchObject({ prototype: 'assembling-machine-2', quality: 'epic' });
    expect(seen(made(handMade(), stateEdit([MACHINE], { quality: 'epic' }), stateEdit([MACHINE], { quality: 'normal' }))).entityOf(MACHINE, 'machine').quality).toBeUndefined();
});

/** Each statement that an entity of the hand-made build can have, with a value and, where there is one, the value that says "nothing" */
const STATEMENTS: readonly [number: number, stated: StatedPatch, nothing?: StatedPatch][] = [
    [MACHINE, { recipe: recipeRef('copper-cable', 'rare') }],
    [MACHINE, { fuel: itemRef('coal') }],
    [MACHINE, { crafting_speed: 12.5 }],
    [MACHINE, { productivity: 40 }, { productivity: 0 }],
    [MACHINE, { energy_consumption_bonus: 50 }, { energy_consumption_bonus: 0 }],
    [INSERTER, { filters: [itemRef('iron-plate'), itemRef('copper-plate', 'epic')], filter_mode: 'blacklist' }],
    [INSERTER, { override_stack_size: 3 }],
    [DRILL, { ore: itemRef('iron-ore') }],
    [DRILL, { speed_bonus: 2 }, { speed_bonus: 0 }],
    [WAGON, { slot_limit: 10 }, { slot_limit: 0 }],
    [WAGON, { contents: [{ slot: 1, item: itemRef('iron-plate'), count: 5 }] }, { contents: [] }],
    [INFINITY, { slot_limit: 4 }, { slot_limit: 0 }],
    [SILO, { remove_cargo: true }, { remove_cargo: false }],
    [SILO, { recipe_quality: 'rare' }],
    [SILO, { use_transitional_requests: true }],
    [ENTRANCE, { output_end: 'shut' }],
];

it.each(STATEMENTS)('keeps apart what is not stated of entity %i, what is stated as %j, and what is stated as %j', (number, stated, nothing) => {
    const statedIn = (build: LayoutBuild) => seen(build).entities[number - 1].stated as StatedPatch;
    const before = handMade();
    for (const patch of [stated, ...(nothing === undefined ? [] : [nothing])]) {
        for (const name of Object.keys(patch)) expect(statedIn(before)).not.toHaveProperty(name);
        const after = made(before, stateEdit([number], patch));
        expect(statedIn(after)).toMatchObject(patch);
        const back = Object.fromEntries(Object.keys(patch).map(name => [name, undefined])) as StatedPatch;
        expect(statedIn(made(after, stateEdit([number], back)))).toEqual(statedIn(before));
    }
});

it('keeps apart unset, set, empty, and cleared chest filter lists via row edits and whole-field clear', () => {
    const before = handMade();
    // Wagon slot filters
    expect(seen(before).entityOf(WAGON, 'chest').stated.slot_filters).toBeUndefined();
    const wagon_set = made(before, editSlotFilters(WAGON, { set: [{ slot: 2, item: itemRef('iron-plate') }] }));
    expect(seen(wagon_set).entityOf(WAGON, 'chest').stated.slot_filters).toEqual([{ slot: 2, item: itemRef('iron-plate') }]);
    const wagon_empty = made(wagon_set, editSlotFilters(WAGON, { remove: [2] }));
    expect(seen(wagon_empty).entityOf(WAGON, 'chest').stated.slot_filters).toEqual([]);
    expect(seen(made(wagon_set, stateEdit([WAGON], { slot_filters: undefined }))).entityOf(WAGON, 'chest').stated.slot_filters).toBeUndefined();

    // Infinity stock
    expect(seen(before).entityOf(INFINITY, 'chest').stated.infinity).toBeUndefined();
    const inf_set = made(before,
        editInfinityRow(INFINITY, { kind: 'add', item: itemRef('iron-plate', 'rare'), count: 7 }),
        editInfinityRow(INFINITY, { kind: 'set_remove_unfiltered', value: true }),
    );
    expect(seen(inf_set).entityOf(INFINITY, 'chest').stated.infinity).toEqual({
        stock: [{ item: itemRef('iron-plate', 'rare'), count: 7 }],
        remove_unfiltered_items: true,
    });
    const inf_empty = made(inf_set,
        editInfinityRow(INFINITY, { kind: 'remove', row: 0 }),
        editInfinityRow(INFINITY, { kind: 'set_remove_unfiltered', value: false }),
    );
    expect(seen(inf_empty).entityOf(INFINITY, 'chest').stated.infinity).toEqual({ stock: [], remove_unfiltered_items: false });
    expect(seen(made(inf_set, stateEdit([INFINITY], { infinity: undefined }))).entityOf(INFINITY, 'chest').stated.infinity).toBeUndefined();

    // Requester requests
    expect(seen(before).entityOf(REQUESTER, 'chest').stated.requests).toBeUndefined();
    const req_set = made(before,
        editRequestRow(REQUESTER, { kind: 'add', item: itemRef('iron-plate') }),
        editRequestRow(REQUESTER, { kind: 'add', item: itemRef('copper-plate', 'epic') }),
    );
    expect(seen(req_set).entityOf(REQUESTER, 'chest').stated.requests).toEqual([itemRef('iron-plate'), itemRef('copper-plate', 'epic')]);
    const req_empty = made(req_set,
        editRequestRow(REQUESTER, { kind: 'remove', place: { section: 0, row: 1 } }),
        editRequestRow(REQUESTER, { kind: 'remove', place: { section: 0, row: 0 } }),
    );
    expect(seen(req_empty).entityOf(REQUESTER, 'chest').stated.requests).toEqual([]);
    expect(seen(made(req_set, stateEdit([REQUESTER], { requests: undefined }))).entityOf(REQUESTER, 'chest').stated.requests).toBeUndefined();
});

it('has the modules by slot, an empty slot as null, and none where there is no slot', () => {
    const build = handMade();
    const modulesIn = (of: LayoutBuild) => seen(of).entities.map(({ stated }) => (stated as StatedPatch).modules);
    expect([MACHINE, DRILL, BEACON, SILO, WAGON].map(number => modulesIn(build)[number - 1]?.length)).toEqual([4, 3, 2, 4, undefined]);
    const filled = made(build, stateEdit([MACHINE, SILO], { modules: [null, module] }));
    expect(modulesIn(filled)[MACHINE - 1]).toEqual([null, module, null, null]);
    expect(modulesIn(filled)[SILO - 1]).toEqual([null, module, null, null]);
    expect(modulesIn(made(filled, stateEdit([SILO], { modules: undefined })))[SILO - 1]).toEqual([null, null, null, null]);
});

it('counts a value that is stated in place of the calculated one, and has the calculated one again without it', () => {
    const build = made(handMade(), recipeEdit(MACHINE, recipeRef('copper-cable'), itemRef('copper-cable')));
    const speedIn = (of: LayoutBuild) => seen(of).entityOf(MACHINE, 'machine').row!.crafting_speed;
    const calculated = speedIn(build);
    const faster = made(build, stateEdit([MACHINE], { crafting_speed: calculated + 1 }));
    expect(speedIn(faster)).toBe(calculated + 1);
    expect(overridesOf(seen(faster).entityOf(MACHINE, 'machine')).map(({ name }) => name)).toEqual(['crafting_speed']);
    expect(speedIn(made(faster, stateEdit([MACHINE], { crafting_speed: undefined })))).toBe(calculated);
});

it('takes the choice of what a circuit sets, also that it is nothing', () => {
    const { entities } = seen(cableBuild());
    const number = entities.find(entity => entity.kind === 'inserter' && entity.stated.filters !== undefined)!.entity_number;
    const build = withCircuits(cableBuild(), number, ['filters']);
    expect(seen(build).facts.circuit_filters.get(number)).toBe(false);
    const filtersIn = (of: LayoutBuild) => { const { stated, row } = seen(of).entityOf(number, 'inserter'); return [stated.filters, row?.filters]; };
    const before = filtersIn(build);
    const chosen = made(build, stateEdit([number], { filters: [itemRef('copper-cable')] }));
    expect(seen(chosen).facts.circuit_filters.get(number)).toBe(true);
    expect(filtersIn(chosen)[0]).toEqual([itemRef('copper-cable')]);
    const cleared = made(chosen, stateEdit([number], { filters: [] }));
    expect(seen(cleared).facts.circuit_filters.get(number)).toBe(true);
    const [stated, used] = filtersIn(cleared);
    expect(stated).toEqual([]);
    expect(used ?? []).toEqual([]);
    const restored = made(chosen, stateEdit([number], { filters: undefined }));
    expect(seen(restored).facts.circuit_filters.get(number)).toBe(false);
    expect(filtersIn(restored)).toEqual(before);

    const wired = withCircuits(handMade(), MACHINE, ['recipe']);
    expect(seen(wired).facts.blockers.missing_circuit_recipes).toEqual([MACHINE]);
    expect(seen(wired).facts.circuit_recipes.get(MACHINE)).toContain('copper-cable');
    const answered = seen(made(wired, stateEdit([MACHINE], { recipe: recipeRef('copper-cable') })));
    expect(answered.entityOf(MACHINE, 'machine')).toMatchObject({ stated: { recipe: recipeRef('copper-cable') }, row: { recipe: recipeRef('copper-cable') } });
    expect(answered.facts.blockers.missing_circuit_recipes).toEqual([]);
    // the recipe of the blueprint is another statement, which that machine cannot have
    expect(recipeEdit(MACHINE, recipeRef('copper-cable'), itemRef('copper-cable'))(wired, edit_data)).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/circuit/) });
    // a circuit sets the recipe even when the blueprint also has a saved recipe: never taken silently, blueprint recipe offered first
    const wired_with_bp = withCircuits(made(handMade(), stateEdit([MACHINE], { recipe: recipeRef('copper-cable') })), MACHINE, ['recipe']);
    const before_answer = seen(wired_with_bp);
    expect(before_answer.facts.blockers.missing_circuit_recipes).toEqual([MACHINE]);
    expect(before_answer.facts.circuit_recipes.get(MACHINE)?.[0]).toBe('copper-cable');
    expect(before_answer.facts.circuit_blueprint_recipes?.get(MACHINE)).toEqual(recipeRef('copper-cable'));
    expect(before_answer.entityOf(MACHINE, 'machine').stated.recipe).toBeUndefined();
    const answered_bp = seen(made(wired_with_bp, stateEdit([MACHINE], { recipe: recipeRef('iron-gear-wheel') })));
    expect(answered_bp.entityOf(MACHINE, 'machine')).toMatchObject({ stated: { recipe: recipeRef('iron-gear-wheel') }, row: { recipe: recipeRef('iron-gear-wheel') } });
    expect(answered_bp.facts.blockers.missing_circuit_recipes).toEqual([]);
    const cleared_bp = seen(made(made(wired_with_bp, stateEdit([MACHINE], { recipe: recipeRef('iron-gear-wheel') })), stateEdit([MACHINE], { recipe: undefined })));
    expect(cleared_bp.entityOf(MACHINE, 'machine').stated.recipe).toBeUndefined();
    expect(cleared_bp.facts.blockers.missing_circuit_recipes).toEqual([MACHINE]);
    expect(cleared_bp.facts.circuit_blueprint_recipes?.get(MACHINE)).toEqual(recipeRef('copper-cable'));
});

it('refuses as a whole what one of the entities cannot have, with a reason', () => {
    const build = handMade();
    const refused = [
        stateEdit([MACHINE, INSERTER], { recipe: recipeRef('copper-cable') }),
        stateEdit([MACHINE], { modules: [module, module, module, module, module] }),
        stateEdit([99], { crafting_speed: 2 }),
    ];
    for (const edit of refused) expect(edit(build, edit_data)).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/\.$/) });
});

it('has the whole belt of a tile, and on which tile each value of a lane is stated', () => {
    const lanes = { 1: { item: null }, 2: { item: itemRef('iron-plate'), supply_rate: 8, stack_size: 4, sharing: 'per_copy', lane_end: 'dead_end' } } as const;
    const build = made(handMade(), stateBeltEdit(BELT + 1, { lanes, flow_direction: 4 }));
    const beltIn = (of: LayoutBuild) => { const { facts, entityOf } = seen(of); return facts.beltOf(entityOf(BELT, 'belt'))!; };
    expect(beltIn(handMade())).toMatchObject({ tiles: [3, 4, 5, 6, 7], flow_direction: [], lanes: [{ lane: 1 }, { lane: 2 }] });
    expect(beltIn(handMade()).lanes.map(({ stated }) => stated)).toEqual([{}, {}]);
    const on = <Value,>(value: Value) => [{ value, tiles: [BELT + 1] }];
    expect(beltIn(build).flow_direction).toEqual(on(4));
    expect(beltIn(build).lanes.map(({ stated }) => stated)).toEqual([{ item: on(null) },
        { item: on(lanes[2].item), supply_rate: on(8), stack_size: on(4), sharing: on('per_copy'), lane_end: on('dead_end') }]);
    // a lane says which one of the row it is
    const { facts, entityOf } = seen(build);
    const { row } = entityOf(BELT, 'belt');
    expect(facts.beltOf(entityOf(BELT, 'belt'))!.lanes.map(({ at: place }) => row!.lanes[place!].ingredient)).toEqual([null, lanes[2].item]);
    // stated on another tile it is said there alone, and taken back it is said nowhere
    expect(beltIn(made(build, stateBeltEdit(BELT, { lanes: { 2: { stack_size: 2 } } }))).lanes[1].stated.stack_size).toEqual([{ value: 2, tiles: [BELT] }]);
    const without = beltIn(made(build, stateBeltEdit(BELT, { lanes: { 1: { item: undefined } } }))).lanes;
    expect(without[0].stated).toEqual({});
    expect(without[1].stated).toHaveProperty('stack_size');
    expect(facts.beltOf(entityOf(MACHINE, 'machine'))).toBeNull();
});

it('asks which value holds where two belts with different ones were joined', () => {
    const apart = made(empty(), placeEntities([belt(0), belt(2)]), stateBeltEdit(1, { lanes: { 1: { secondary_setpoint: 2 } } }), stateBeltEdit(2, { lanes: { 1: { secondary_setpoint: 3 } } }));
    const joined = made(apart, placeEntities([belt(1)]));
    const { facts, entities } = seen(joined);
    const values = [{ value: 2, tiles: [1] }, { value: 3, tiles: [2] }];
    expect(facts.beltOf(entities[2])!.lanes[0].stated.secondary_setpoint).toEqual(values);
    const [question] = facts.questions.filter(({ kind }) => kind === 'belt-conflict');
    expect(question).toMatchObject({ field: 'secondary_setpoint', values, blocks: true, subject: { lane: 1 } });
    const settled = seen(made(joined, answerEdit(question, 3))).facts;
    expect(settled.questions.filter(({ kind }) => kind === 'belt-conflict')).toEqual([]);
    expect(settled.beltOf(entities[2])!.lanes[0].stated.secondary_setpoint?.map(({ value }) => value)).toEqual([3]);
});

it('takes an item with its quality as one value, however it is written', () => {
    const plate = { name: 'iron-plate', quality: 'normal' } as const, turned = { quality: 'normal', name: 'iron-plate' } as const;
    const apart = made(empty(), placeEntities([belt(0), belt(2)]), stateBeltEdit(1, { lanes: { 1: { item: plate } } }), stateBeltEdit(2, { lanes: { 1: { item: turned } } }));
    const { facts, entities } = seen(made(apart, placeEntities([belt(1)])));
    expect(facts.beltOf(entities[2])!.lanes[0].stated.item).toEqual([{ value: plate, tiles: [1, 2] }]);
    expect(facts.questions.filter(({ kind }) => kind === 'belt-conflict')).toEqual([]);
});

it('gives a lane no place in the row where the row does not show which lane is which', () => {
    // the items of this belt are seen at its loader only
    const build = made(empty(), placeEntities([
        at('turbo-transport-belt', 0.5, 0.5, { direction: 8 }), at('turbo-transport-belt', -0.5, 0.5, { direction: 4 }), at('turbo-transport-belt', -1.5, 0.5, { direction: 4 }),
        at('turbo-loader', 0.5, 2, { direction: 8, type: 'input' }), at('infinity-chest', -1.5, 2.5), at('stack-inserter', -0.5, 2.5, { direction: 12 }),
        at('stack-inserter', 0.5, -0.5, { direction: 8 }), at('steel-chest', 0.5, -1.5), at('steel-chest', -2.5, 0.5),
    ]), editInfinityRow(5, { kind: 'add', item: itemRef('iron-plate'), count: 100 }),
    stateEdit([7], { filters: [itemRef('iron-plate')] }), stateBeltEdit(1, { lanes: { 1: { stack_size: 2 } } }));
    const { facts, entityOf } = seen(build);
    expect(facts.unused).toContainEqual({ entity_number: 1, field: 'stack_size', lane: 1 });
    expect(entityOf(1, 'belt').row).not.toBeNull();
    expect(facts.beltOf(entityOf(1, 'belt'))!.lanes).toEqual([{ lane: 1, at: null, stated: { stack_size: [{ value: 2, tiles: [1] }] } }, { lane: 2, at: null, stated: {} }]);
});

it('takes the answer to a question as a statement, and asks again once it is taken back', () => {
    const build = handMade();
    const open = seen(build).facts.questions;
    const [ore] = open.filter(({ kind }) => kind === 'drill-ore'), [item] = open.filter(({ kind }) => kind === 'lane-item');
    expect(ore).toMatchObject({ blocks: true, subject: { entity_number: DRILL }, candidates: expect.arrayContaining([itemRef('iron-ore')]) });
    const answered = made(build, answerEdit(ore, itemRef('iron-ore')), answerEdit(item, null));
    const { facts, entityOf } = seen(answered);
    expect(entityOf(DRILL, 'drill')).toMatchObject({ stated: { ore: itemRef('iron-ore') }, row: { mined_item_name: itemRef('iron-ore') } });
    const keys = facts.questions.map(({ key }) => key);
    expect(keys).not.toContain(ore.key);
    expect(keys).not.toContain(item.key);
    expect(seen(made(answered, answerEdit(ore, undefined))).facts.questions.map(({ key }) => key)).toContain(ore.key);
});

it('names what is stated and changes nothing', () => {
    const { facts } = seen(made(handMade(), stateEdit([MACHINE], { fuel: itemRef('coal') }), stateBeltEdit(BELT, { lanes: { 1: { item: null, secondary_setpoint: 2 }, 2: { item: itemRef('iron-plate') } } })));
    expect(facts.unused).toEqual(expect.arrayContaining([{ entity_number: MACHINE, field: 'fuel' }, { entity_number: BELT, field: 'secondary_setpoint', lane: 1 }]));
});

it('has the beacons that reach an entity, and what its productivity is made of', () => {
    const build = made(handMade(), stateEdit([MACHINE], { modules: [module] }), stateEdit([BEACON], { modules: [itemRef('speed-module-3')] }), recipeEdit(MACHINE, recipeRef('copper-cable'), itemRef('copper-cable')));
    const { facts, entityOf } = seen(build);
    const machine = entityOf(MACHINE, 'machine');
    expect(facts.reaches.get(BEACON)).toContain(MACHINE);
    expect(facts.reached_by.get(MACHINE)).toEqual([BEACON]);
    const parts = facts.speedPartsOf(machine)!;
    expect(parts).toMatchObject({ modules: 1, beacons: 1 });
    const { base, modules, research } = parts.productivity;
    expect(modules).toBeGreaterThan(0);
    expect(base + modules + research).toBe(machine.row!.productivity);
    // the parts are of the calculated value, whatever is stated in its place
    const stated = seen(made(build, stateEdit([MACHINE], { productivity: 1 })));
    expect(stated.facts.speedPartsOf(stated.entityOf(MACHINE, 'machine'))).toEqual(parts);
    expect(facts.speedPartsOf(entityOf(INSERTER, 'inserter'))).toBeNull();
});

it('has the sections and the products of a build, and uses one section until the whole build is chosen again', () => {
    const { entities } = seen(cableBuild());
    const two = made(cableBuild(), copyEntities(entities.map(({ entity_number }) => entity_number), { by: { x: 60, y: 0 } }));
    const whole = seen(two);
    const machinesWithRow = (of: readonly EditorEntity[]) => of.filter(({ kind, row }) => kind === 'machine' && row !== null).map(({ entity_number }) => entity_number);
    expect(whole.facts.chosen).toBeNull();
    expect(machinesWithRow(whole.entities)).toHaveLength(2);
    expect(whole.facts.sections.flatMap(({ entities: own }) => own)).toEqual(expect.arrayContaining(machinesWithRow(whole.entities)));
    const { entities: own } = whole.facts.sections.at(-1)!;
    const build = made(two, chooseSectionEdit({ entities: own }));
    const { facts, entities: used } = seen(build);
    expect(facts.chosen).toMatchObject({ entities: own });
    expect(machinesWithRow(used)).toEqual(own.filter(number => machinesWithRow(whole.entities).includes(number)));
    // the parts are those of its own row, by the number that it has in the whole build
    for (const number of machinesWithRow(used)) expect(facts.speedPartsOf(used.find(({ entity_number }) => entity_number === number)!)).not.toBeNull();
    // an excluded wired inserter stays in circuit_filters (unanswered as false, answered as true) and keeps its whole-build row in whole_rows
    const excluded_ins = whole.entities.find(entity => entity.kind === 'inserter' && entity.row !== null && !own.includes(entity.entity_number))!;
    const wired_excluded = withCircuits(build, excluded_ins.entity_number, ['filters']);
    const seen_unanswered = seen(wired_excluded);
    expect(seen_unanswered.facts.circuit_filters.get(excluded_ins.entity_number)).toBe(false);
    expect(seen_unanswered.facts.whole_rows?.inserters.some(row => row.id === excluded_ins.id)).toBe(true);
    const seen_answered = seen(made(wired_excluded, stateEdit([excluded_ins.entity_number], { filters: [itemRef('copper-cable')] })));
    expect(seen_answered.facts.circuit_filters.get(excluded_ins.entity_number)).toBe(true);
    expect(seen(made(build, chooseSectionEdit(null))).facts.chosen).toBeNull();
});

it('has the products of a build that makes two, each with the entities that it takes', () => {
    const line = (x: number) => [at('infinity-chest', x + 1.5, -1.5), at('stack-inserter', x + 1.5, -0.5), at('assembling-machine-3', x + 1.5, 1.5), at('stack-inserter', x + 1.5, 3.5), at('steel-chest', x + 1.5, 4.5)];
    const { facts } = seen(made(empty(), placeEntities([...line(0), ...line(20)]),
        editInfinityRow(1, { kind: 'add', item: itemRef('copper-plate'), count: 100 }), stateEdit([3], { recipe: recipeRef('copper-cable') }),
        editInfinityRow(6, { kind: 'add', item: itemRef('iron-plate'), count: 100 }), stateEdit([8], { recipe: recipeRef('iron-gear-wheel') })));
    expect(facts.products.map(({ item, entities }) => [item.name, [...entities].sort((a, b) => a - b)])).toEqual([['copper-cable', [2, 3, 4, 5]], ['iron-gear-wheel', [7, 8, 9, 10]]]);
});

it('says of an entity what the open build says, before a read of it is in', () => {
    const build = made(handMade(), stateEdit([MACHINE], { crafting_speed: 3 }));
    const entities = editorEntitiesOf(build, { machines: [], inserters: [], belts: [], chests: [] });
    expect(entities[0]).toMatchObject({ stated: { crafting_speed: 3 }, row: null });
    const { questions, notes, sections, chosen, beltOf } = factsOf(build, null);
    expect([questions, notes, sections, chosen, beltOf(entities[2])]).toEqual([[], [], [], null, null]);
});

it('exposes ground-pickup and ground-drop inserters with their connected entity from the read', () => {
    const build = made(empty(), placeEntities([
        at('assembling-machine-3', 1.5, 1.5), // 1
        at('stack-inserter', 1.5, 3.5, { direction: 0 }), // 2: picks north from machine (1.5, 2.5), drops south on ground (1.5, 4.5)
        at('stack-inserter', 3.5, 1.5, { direction: 4 }), // 3: picks east from ground (4.5, 1.5), drops west into machine (2.5, 1.5)
        at('stack-inserter', 10.5, 1.5, { direction: 8 }), // 4: ground at both ends
        at('stack-inserter', 14.5, 1.5, { direction: 12 }), // 5: drops east on ground (15.5, 1.5)
        at('stack-inserter', 16.5, 1.5, { direction: 12 }), // 6: picks west from ground (15.5, 1.5), chained with 5
    ]), stateEdit([1], { recipe: recipeRef('iron-gear-wheel') }));
    const { facts } = seen(build);
    expect(facts.ground_inserters.get(2)).toEqual({ end: 'drop', chained: false, connected: { type: 'machine', id: 1 } });
    expect(facts.ground_inserters.get(3)).toEqual({ end: 'pickup', chained: false, connected: { type: 'machine', id: 1 } });
    expect(facts.ground_inserters.get(4)).toEqual({ end: 'both', chained: false });
    expect(facts.ground_inserters.get(5)).toEqual({ end: 'both', chained: true });
    expect(facts.ground_inserters.get(6)).toEqual({ end: 'both', chained: true });
});

it('keeps the same object for an entity that an edit did not change', () => {
    const build = cableBuild();
    const form = layoutForm(build, engine.readLayoutBuild(build, factorio_data));
    const before = editorEntitiesOf(form._layout!.build, form);
    const after = editorEntitiesOf(made(form._layout!.build, stateEdit([before[0].entity_number], { productivity: 5 })), form);
    expect(after.filter((entity, index) => entity !== before[index]).map(({ entity_number }) => entity_number)).toEqual([before[0].entity_number]);
});

it('flags finite chests taken from with no supply and omits supplied, requester, and stocked ones', () => {
    const build = made(empty(), placeEntities([
        at('steel-chest', 1.5, -0.5), // 1: unsupplied buffer chest
        at('stack-inserter', 1.5, 0.5, { direction: 0 }), // 2: takes from 1 into 3
        at('assembling-machine-3', 1.5, 2.5), // 3: iron-gear-wheel
        at('stack-inserter', 1.5, 4.5, { direction: 0 }), // 4: takes from 3 into 5
        at('steel-chest', 1.5, 5.5), // 5: output chest (nothing takes from it)
    ]), stateEdit([3], { recipe: recipeRef('iron-gear-wheel') }));
    const { facts } = seen(build);
    expect(facts.unsupplied_chests.has(1)).toBe(true);
    expect(facts.unsupplied_chests.has(5)).toBe(false);
    // Switching to a requester chest with iron-plate removes it from unsupplied_chests
    const supplied = seen(made(build, stateEdit([1], { prototype: 'requester-chest' }), editRequestRow(1, { kind: 'add', item: itemRef('iron-plate') })));
    expect(supplied.facts.unsupplied_chests.has(1)).toBe(false);
    // An infinity chest with zero stock is still flagged as unsupplied until stock > 0 is set
    const zero_inf = seen(made(build, stateEdit([1], { prototype: 'infinity-chest' }), editInfinityRow(1, { kind: 'add', item: itemRef('iron-plate'), count: 0 })));
    expect(zero_inf.facts.unsupplied_chests.has(1)).toBe(true);
    const stocked_inf = seen(made(build, stateEdit([1], { prototype: 'infinity-chest' }), editInfinityRow(1, { kind: 'add', item: itemRef('iron-plate'), count: 50 })));
    expect(stocked_inf.facts.unsupplied_chests.has(1)).toBe(false);
});

it('preserves inactive or zero-count requester requests and non-equality wagon slot filters when editing another filter', () => {
    const build = made(empty(), placeEntities([
        at('requester-chest', 1.5, -0.5, {
            request_filters: {
                sections: [
                    { index: 1, filters: [{ index: 1, name: 'iron-plate', quality: 'normal', comparator: '=', count: 50 }, { index: 2, name: 'coal', quality: 'normal', comparator: '=', count: 0 }] },
                    { index: 2, active: false, filters: [{ index: 1, name: 'copper-plate', quality: 'normal', comparator: '=', count: 50 }] },
                ],
            },
        }),
        at('stack-inserter', 1.5, 0.5, { direction: 0 }),
        at('assembling-machine-3', 1.5, 2.5),
        at('cargo-wagon', 10.5, 3.5, {
            orientation: 0,
            inventory: { filters: [{ index: 1, name: 'iron-ore', quality: 'rare', comparator: '>=' }] },
        }),
        at('stack-inserter', 12.5, 3.5, { direction: 12 }),
        at('assembling-machine-3', 14.5, 3.5),
    ]), stateEdit([3], { recipe: recipeRef('iron-gear-wheel') }), stateEdit([6], { recipe: recipeRef('iron-gear-wheel') }));

    const before = seen(build);
    // Only the active positive-count request is exposed; inactive/zero-count rows are ignored
    expect(before.entityOf(1, 'chest').stated.requests).toEqual([itemRef('iron-plate')]);
    // Non-equality wagon filter is not shown as an active equality filter
    expect(before.entityOf(4, 'chest').stated.slot_filters).toEqual([]);

    // Adding stone to requester keeps copper inactive and coal at count 0
    const req_added = made(build, editRequestRow(1, { kind: 'add', item: itemRef('stone') }));
    const req_seen = seen(req_added);
    expect(req_seen.entityOf(1, 'chest').stated.requests).toEqual([itemRef('iron-plate'), itemRef('stone')]);
    const req_row = req_seen.entityOf(1, 'chest').row;
    expect(req_row?.type === 'infinity-chest' ? req_row.item_filter.map(f => f.item_name?.name) : []).toEqual(['iron-plate', 'stone']);

    // Painting wagon slot 2 does NOT rewrite slot 1's non-equality filter into an active filter
    const wagon_edited = made(build, editSlotFilters(4, { set: [{ slot: 2, item: itemRef('copper-ore') }] }));
    const wagon_seen = seen(wagon_edited);
    expect(wagon_seen.entityOf(4, 'chest').stated.slot_filters).toEqual([{ slot: 2, item: itemRef('copper-ore') }]);
    expect(wagon_seen.facts.notes.some(n => n.code === 'filter-inexact-quality:inventory' && n.entity_number === 4)).toBe(true);
});
