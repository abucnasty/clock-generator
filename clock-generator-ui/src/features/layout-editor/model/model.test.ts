import { expect, it } from 'vitest';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { setValues, type LayoutEdit } from 'clock-generator/light';
import { cableLayout } from '@/test/layoutBuild';
import { emptyLayoutForm, layoutForm } from '@/utils/configForm/layoutForm';
import { buildStateOf, buildStateText, wholeCopiesHint } from './buildState';
import { editorEntitiesOf, firstOfEach, type EditorEntity } from './entities';
import { itemWayOf } from './itemWay';
import { machineGridOf } from './machineGrid';
import { overridesOf, withoutOverrides, type OverrideName } from './overrides';
import { stateEdit } from './statements';

const { build: cableBuild, edit_data, factorio_data } = cableLayout(engine);
const read = (build: LayoutBuild) => layoutForm(build, engine.readLayoutBuild(build, factorio_data));
const edited = (build: LayoutBuild, edit: LayoutEdit) => {
    const outcome = edit(build, edit_data);
    if (outcome.kind !== 'edited') throw new Error(JSON.stringify(outcome));
    return outcome.build;
};
const overrideEdit = (entity_number: number, name: OverrideName, value: unknown) => stateEdit([entity_number], { [name]: value });
const entitiesOf = (build: LayoutBuild) => { const form = read(build); return editorEntitiesOf(form._layout!.build, form); };
const machineOf = (build: LayoutBuild) => entitiesOf(build).find(entity => entity.kind === 'machine')!;
const stateOf = (build: LayoutBuild) => { const form = read(build); return buildStateOf(form._layout!, form.setpoint, []); };

it('gives each entity of the blueprint its number and row, also one that has no recipe yet', () => {
    const entities = entitiesOf(cableBuild());
    expect(machineOf(cableBuild())).toMatchObject({ label: 'Machine 1', id: 1, row: { recipe: { name: 'copper-cable' } } });
    expect(entities.filter(entity => entity.kind === 'inserter').map(({ row }) => row)).not.toContain(null);
    // it keeps its number while it waits for a recipe
    expect(machineOf(edited(cableBuild(), setValues([machineOf(cableBuild()).entity_number], { recipe: undefined })))).toMatchObject({ label: 'Machine 1' });
    // each belt is one row, however many pieces it has
    const belts = entities.filter(entity => entity.kind === 'belt' && entity.id !== null);
    expect(firstOfEach(belts)).toHaveLength(new Set(belts.map(({ id }) => id)).size);
});

it('shows the way of the items through a machine and through an inserter', () => {
    const entities = entitiesOf(cableBuild());
    const way = itemWayOf(entities, entities.find(entity => entity.kind === 'machine')!);
    const at = way.findIndex(stop => stop.some(({ label }) => label === 'Machine 1'));
    expect(at).toBeGreaterThan(0);
    expect(way.length).toBeGreaterThan(at + 1);
    const feeder = way[at - 1][0];
    const labels = itemWayOf(entities, feeder).map(stop => stop.map(({ label }) => label));
    const own = labels.findIndex(stop => stop.includes(feeder.label));
    expect(labels[own + 1]).toEqual(['Machine 1']);
    expect(own).toBeGreaterThan(0);
});

it('counts as an override only a value set in place of a calculated one, and takes it back', () => {
    const build = cableBuild();
    const { entity_number } = machineOf(build);
    const names = (of: LayoutBuild) => overridesOf(machineOf(of)).map(({ name }) => name);
    const others = names(build).filter(name => name !== 'crafting_speed');
    const faster = edited(build, overrideEdit(entity_number, 'crafting_speed', 12.5));
    expect(names(faster)).toEqual([...others, 'crafting_speed']);
    expect(machineOf(faster).row).toMatchObject({ crafting_speed: 12.5 });
    expect(names(edited(faster, overrideEdit(entity_number, 'crafting_speed', undefined)))).toEqual(others);

    const inserter = entitiesOf(build).find(entity => entity.kind === 'inserter')!;
    const smaller = edited(build, overrideEdit(inserter.entity_number, 'override_stack_size', 3));
    const row = entitiesOf(smaller).find(entity => entity.entity_number === inserter.entity_number)!;
    expect(row.row).toMatchObject({ stack_size: 3 });
    expect(overridesOf(row).map(({ name }) => name)).toContain('override_stack_size');
});

it('names what the build still lacks, and says Ready once it has a configuration', () => {
    expect(buildStateOf(emptyLayoutForm(cableBuild().research)._layout!, { item: null, items_per_second: 1, copies: 1 }, [])).toEqual({ kind: 'empty' });
    expect(stateOf(cableBuild())).toEqual({ kind: 'ready' });
    const { entity_number } = machineOf(cableBuild());
    const bare = stateOf(edited(cableBuild(), setValues([entity_number], { recipe: undefined })));
    expect(bare).toMatchObject({ kind: 'problems', problems: expect.arrayContaining([{ text: 'Choose a recipe for Machine 1.', target: { kind: 'layout-entity', entity_number } }]) });
    expect(buildStateText(bare)).toMatch(/problem/);
    expect(buildStateText({ kind: 'empty' })).toBeNull();
});

it('asks for whole copies', () => {
    expect(wholeCopiesHint(2)).toBeNull();
    const form = read(cableBuild());
    expect(buildStateOf(form._layout!, { ...form.setpoint, copies: 0.5 }, []))
        .toMatchObject({ kind: 'problems', problems: [{ text: expect.stringContaining('whole number'), target: { kind: 'target-copies' } }] });
});

const machinesAt = (places: readonly (readonly [x: number, y: number, recipe?: string])[]) => places.map(([x, y, name = 'iron-gear-wheel'], at) => ({
    kind: 'machine', id: at + 1, entity_number: at + 1, key: `${at + 1}`, label: `Machine ${at + 1}`, placed: { entity_number: at + 1, name: 'assembling-machine-3', position: { x, y } }, row: { recipe: { name, quality: 'normal' } },
}) as unknown as EditorEntity);
const linesOf = (entities: readonly EditorEntity[]) => machineGridOf(entities)?.lines.map(({ label, machines }) => [label, machines.map(({ id }) => id).join()]);

it('puts machines that make the same in lines where they stand in a complete grid, along its longer side', () => {
    expect(linesOf(machinesAt([[4.5, 0.5], [0.5, 0.5], [8.5, 0.5]]))).toEqual([['Machines', '2,1,3']]);
    expect(linesOf(machinesAt([[0.5, 9.5], [0.5, 0.5], [4.5, 0.5], [4.5, 9.5], [8.5, 0.5], [8.5, 9.5]]))).toEqual([['Top row', '2,3,5'], ['Bottom row', '1,4,6']]);
    expect(linesOf(machinesAt([[0.5, 0.5], [9.5, 0.5], [0.5, 4.5], [9.5, 4.5], [0.5, 8.5], [9.5, 8.5]]))).toEqual([['Left column', '1,3,5'], ['Right column', '2,4,6']]);
    // rows where both sides are the same
    expect(linesOf(machinesAt([[0, 0], [4, 0], [0, 4], [4, 4]]))).toEqual([['Top row', '1,2'], ['Bottom row', '3,4']]);
    expect(linesOf(machinesAt([0, 4, 8].flatMap(y => [0, 4, 8].map(x => [x, y] as const))))).toEqual([['Row 1', '1,2,3'], ['Row 2', '4,5,6'], ['Row 3', '7,8,9']]);
    expect(linesOf(machinesAt([0, 4, 8].flatMap(x => [0, 4, 8, 12].map(y => [x, y] as const))))?.map(([label]) => label)).toEqual(['Column 1', 'Column 2', 'Column 3']);
});

it('has no lines where the recipes differ, a machine has none, or the grid has a gap', () => {
    expect(linesOf([])).toBeUndefined();
    expect(linesOf(machinesAt([[0, 0], [4, 0, 'copper-cable']]))).toBeUndefined();
    expect(linesOf([...machinesAt([[0, 0], [4, 0]]).slice(0, 1), { ...machinesAt([[0, 0], [4, 0]])[1], row: null } as EditorEntity])).toBeUndefined();
    expect(linesOf(machinesAt([[0, 0], [4, 0], [0, 4]]))).toBeUndefined();
    expect(linesOf(machinesAt([[0, 0], [4, 0], [1, 4], [5, 4]]))).toBeUndefined();
});

it('gives the calculated values of several entities from one build without their overrides', () => {
    const build = cableBuild();
    const [machine, inserter] = (['machine', 'inserter'] as const).map(kind => entitiesOf(build).find(entity => entity.kind === kind)!);
    const changed = edited(edited(build, overrideEdit(machine.entity_number, 'crafting_speed', 12.5)), overrideEdit(inserter.entity_number, 'override_stack_size', 3));
    const calculated = entitiesOf(withoutOverrides(changed, entitiesOf(changed)));
    const plain = entitiesOf(withoutOverrides(build, entitiesOf(build)));
    for (const { entity_number } of [machine, inserter]) {
        const rowOf = (entities: EditorEntity[]) => Object.fromEntries(Object.entries(entities.find(entity => entity.entity_number === entity_number)!.row!).filter(([key]) => key !== '_uuid'));
        expect(rowOf(calculated)).toEqual(rowOf(plain));
        expect(rowOf(entitiesOf(changed))).not.toEqual(rowOf(plain));
    }
    // of the other one the override stays
    const one = withoutOverrides(changed, [machine]);
    expect(overridesOf(entitiesOf(one).find(entity => entity.entity_number === inserter.entity_number)!).map(({ name }) => name)).toContain('override_stack_size');
});

it('states no filter for an inserter whose blueprint has an empty list of them', () => {
    const build = cableBuild();
    const { entity_number } = entitiesOf(build).find(entity => entity.kind === 'inserter' && entity.stated.filters !== undefined)!;
    const emptied = edited(build, setValues([entity_number], { use_filters: true, filters: [] }));
    expect(entitiesOf(emptied).find(entity => entity.entity_number === entity_number)!.stated).not.toHaveProperty('filters');
});
