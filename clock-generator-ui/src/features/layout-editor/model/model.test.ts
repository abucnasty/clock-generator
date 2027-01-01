import { expect, it } from 'vitest';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { setValues, type LayoutEdit } from 'clock-generator/light';
import { cableLayout } from '@/test/layoutBuild';
import { emptyLayoutForm, layoutForm } from '@/utils/configForm/layoutForm';
import { buildStateOf, buildStateText, wholeCopiesHint } from './buildState';
import { editorEntitiesOf, firstOfEach, type EditorEntity } from './entities';
import { factsOf } from './facts';
import { itemWayOf } from './itemWay';
import { machineGridOf } from './machineGrid';
import { overridesOf, type OverrideName } from './overrides';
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
    const empty = emptyLayoutForm(cableBuild().research)._layout!;
    expect(buildStateOf(empty, { item: null, items_per_second: 1, copies: 1 }, [])).toEqual({ kind: 'empty' });
    // Even after reading an empty layout (which returns no-entities), facts stay neutral with no read error
    expect(factsOf(empty.build, null)).toMatchObject({ read_state: 'current', read_error: null });
    expect(stateOf(cableBuild())).toEqual({ kind: 'ready' });
    const { entity_number } = machineOf(cableBuild());
    const bare_form = read(edited(cableBuild(), setValues([entity_number], { recipe: undefined })));
    const bare = buildStateOf(bare_form._layout!, bare_form.setpoint, [
        { text: 'Set the item in the Setpoint panel', target: { kind: 'target-item' }, field_target: { kind: 'target-item' }, blocks_generation: true },
        { text: 'Add a machine', target: { kind: 'add-machine' }, field_target: { kind: 'add-machine' }, blocks_generation: true },
    ]);
    expect(bare).toMatchObject({
        kind: 'problems',
        problems: [expect.objectContaining({ text: 'Choose a recipe for Machine 1.', target: { kind: 'layout-entity', entity_number } })],
    });
    expect(buildStateText(bare)).toBe('1 problem');
    expect(buildStateText({ kind: 'empty' })).toBeNull();

    // Form-only "Setpoint panel" wording is rewritten for Layout view
    const bad_rate = buildStateOf(read(cableBuild())._layout!, { item: { name: 'copper-cable', quality: 'normal' }, items_per_second: 0, copies: 1 }, [
        { text: 'Set Items per Second in the Setpoint panel to more than 0', target: { kind: 'target-rate' }, field_target: { kind: 'target-rate' }, blocks_generation: true },
    ]);
    expect(bad_rate).toMatchObject({
        kind: 'problems',
        problems: [expect.objectContaining({ text: 'Set Items per Second in Setpoint to more than 0' })],
    });
});

it('asks for whole copies', () => {
    expect(wholeCopiesHint(2)).toBeNull();
    const form = read(cableBuild());
    expect(buildStateOf(form._layout!, { ...form.setpoint, copies: 0.5 }, []))
        .toMatchObject({ kind: 'problems', problems: [{ text: expect.stringContaining('whole number'), target: { kind: 'target-copies' } }] });
});

it.each([
    ['edit', 'empty'],
    ['edit', 'problems'],
    ['answer', 'empty'],
    ['answer', 'problems'],
    ['delete', 'empty'],
    ['delete', 'problems'],
    ['undo', 'empty'],
    ['undo', 'problems'],
    ['research', 'empty'],
    ['research', 'problems'],
] as const)('while awaiting a newer read (%s, previous list: %s), shows Updating… with no number, keeps previous snapshot unmixed, and never invents "The build is not complete"', (reason, previous_kind) => {
    const base = read(cableBuild());
    const partial_read: engine.PartialBuildRead = { ...(base._layout!.read as engine.LayoutBuildRead), status: 'partial', missing: [] };
    const previous_problems = previous_kind === 'problems'
        ? [{ key: 'note:machine:no-recipe:1', kind: 'problem' as const, text: 'Choose a recipe for Machine 1.', target: { kind: 'layout-entity' as const, entity_number: 1 }, entity_number: 1, mention_name: 'Machine 1' }]
        : [];
    // On delete, entity 1 is gone from the live build (another entity remains so the build is not empty)
    const live_build = reason === 'delete'
        ? { ...base._layout!.build, entities: base._layout!.build.entities.filter(e => e.entity_number !== 1) }
        : base._layout!.build;
    const while_reading = buildStateOf({ build: live_build, read: partial_read }, base.setpoint, [], {
        reading: true,
        previous: previous_problems,
    });
    expect(while_reading.kind).toBe('reading');
    expect(buildStateText(while_reading)).toBe('Updating…');
    if (while_reading.kind === 'reading') {
        expect(while_reading.previous).toHaveLength(previous_problems.length);
        if (previous_kind === 'problems') {
            expect(while_reading.previous![0].text).toBe('Choose a recipe for Machine 1.');
            // A line whose entity is gone is not a link; otherwise its link stays
            expect(while_reading.previous![0].target).toEqual(reason === 'delete' ? null : { kind: 'layout-entity', entity_number: 1 });
            expect(while_reading.previous![0].entity_number).toBe(reason === 'delete' ? null : 1);
        }
    }
    // Only a finished read that is not ready and names no problem produces the fallback sentence
    const finished = buildStateOf({ build: base._layout!.build, read: partial_read }, base.setpoint, [], { reading: false });
    expect(finished).toMatchObject({
        kind: 'problems',
        problems: [expect.objectContaining({ key: 'read:incomplete', text: 'The build is not complete: the clock generator cannot use it as it is.' })],
    });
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

it('states no filter for an inserter whose blueprint has an empty list of them', () => {
    const build = cableBuild();
    const { entity_number } = entitiesOf(build).find(entity => entity.kind === 'inserter' && entity.stated.filters !== undefined)!;
    const emptied = edited(build, setValues([entity_number], { use_filters: true, filters: [] }));
    expect(entitiesOf(emptied).find(entity => entity.entity_number === entity_number)!.stated).not.toHaveProperty('filters');
});

it('surfaces a retryable failure instead of Ready when the coverage query fails', () => {
    const form = read(cableBuild());
    const state = buildStateOf(form._layout!, form.setpoint, [], { coverage_failed: true });
    expect(state).toMatchObject({
        kind: 'problems',
        problems: [expect.objectContaining({ key: 'coverage:failed', text: 'Connections could not be checked. Press Generate to try again.' })],
    });
});
