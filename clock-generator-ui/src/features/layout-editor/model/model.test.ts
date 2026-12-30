import { expect, it } from 'vitest';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { setValues, type LayoutEdit } from 'clock-generator/light';
import { cableLayout } from '@/test/layoutBuild';
import { emptyLayoutForm, layoutForm } from '@/utils/configForm/layoutForm';
import { placeTool } from '../placeTool';
import type { Editor } from '../editorPart';
import { buildStateOf, buildStateText, wholeCopiesHint } from './buildState';
import { editorEntitiesOf, firstOfEach } from './entities';
import { itemWayOf } from './itemWay';
import { overrideEdit, overridesOf } from './overrides';

const { build: cableBuild, edit_data, factorio_data } = cableLayout(engine);
const read = (build: LayoutBuild) => layoutForm(build, engine.readLayoutBuild(build, factorio_data));
const edited = (build: LayoutBuild, edit: LayoutEdit) => {
    const outcome = edit(build, edit_data);
    if (outcome.kind !== 'edited') throw new Error(JSON.stringify(outcome));
    return outcome.build;
};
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
    const names = (of: LayoutBuild) => overridesOf(of, machineOf(of)).map(({ name }) => name);
    const others = names(build).filter(name => name !== 'crafting_speed');
    const faster = edited(build, overrideEdit(entity_number, 'crafting_speed', 12.5));
    expect(names(faster)).toEqual([...others, 'crafting_speed']);
    expect(machineOf(faster).row).toMatchObject({ crafting_speed: 12.5 });
    expect(names(edited(faster, overrideEdit(entity_number, 'crafting_speed', undefined)))).toEqual(others);

    const inserter = entitiesOf(build).find(entity => entity.kind === 'inserter')!;
    const smaller = edited(build, overrideEdit(inserter.entity_number, 'override_stack_size', 3));
    const row = entitiesOf(smaller).find(entity => entity.entity_number === inserter.entity_number)!;
    expect(row.row).toMatchObject({ stack_size: 3 });
    expect(overridesOf(smaller, row).map(({ name }) => name)).toContain('override_stack_size');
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

it('places what is in hand on the tile under the pointer, turned as it was turned, and selects it', () => {
    const calls: unknown[] = [];
    let { build } = emptyLayoutForm(cableBuild().research)._layout!;
    const editor = {
        edit: (edit: LayoutEdit) => { const outcome = edit(build, edit_data); if (outcome.kind === 'edited') build = outcome.build; return outcome; },
        takeTool: (key: string | null) => calls.push(['tool', key]),
        select: (numbers: Iterable<number>) => calls.push(['select', [...numbers]]),
    } as unknown as Editor;
    const held = placeTool('stack-inserter', 'Stack inserter').start(() => editor);
    const session = held.tool.start({ redraw: () => {}, say: () => {} } as unknown as Parameters<typeof held.tool.start>[0]);
    held.turn!();
    session.pointer!({ phase: 'up', x: 3.2, y: -1.7 } as unknown as Parameters<NonNullable<typeof session.pointer>>[0]);
    expect(build.blueprint.entities).toMatchObject([{ name: 'stack-inserter', position: { x: 3.5, y: -1.5 }, direction: 4 }]);
    expect(calls).toEqual([['tool', null], ['select', [1]]]);
    // a chest has nothing to turn
    expect(placeTool('steel-chest', 'Steel chest').start(() => editor).turn).toBeUndefined();
});
