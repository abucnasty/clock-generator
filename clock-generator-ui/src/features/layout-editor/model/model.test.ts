import { expect, it } from 'vitest';
import * as engine from 'clock-generator/browser';
import type { LayoutBuild } from 'clock-generator/browser';
import { itemRef, setValues, type LayoutEdit } from 'clock-generator/light';
import { cableLayout } from '@/test/layoutBuild';
import { emptyLayoutForm, layoutForm } from '@/utils/configForm/layoutForm';
import { blockingCountsText, buildStateOf, buildStateText, layoutWaitOf, queryFailureText, wholeCopiesHint } from './buildState';
import { editorEntitiesOf, firstOfEach, type EditorEntity } from './entities';
import { chooseProductEdit, clearProductChoiceEdit, factsOf, productProbeBuild, productProbeResultOf, productProblemOf } from './facts';
import { cancelledProductCheckText, clockedItemNote, needsProductChoiceText, productProblemText, productRefusalText } from './productText';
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
    const state = buildStateOf(form._layout!, form.setpoint, [], {
        query_failures: [{ kind: 'coverage', message: 'worker boom', repeated: false }],
    });
    expect(state).toMatchObject({
        kind: 'problems',
        problems: [expect.objectContaining({ key: 'query:coverage', text: 'Connections could not be checked. Press Generate to try again.' })],
    });
    const repeated = buildStateOf(form._layout!, form.setpoint, [], {
        query_failures: [{ kind: 'coverage', message: 'worker boom', repeated: true }],
    });
    expect(repeated).toMatchObject({
        kind: 'problems',
        problems: [expect.objectContaining({ key: 'query:coverage', text: 'Connections could not be checked: worker boom. Press Generate to try again.' })],
    });
});

it.each([
    ['read', 'answer', 'ready'],
    ['read', 'error', 'failed'],
    ['read', 'timeout', 'failed'],
    ['coverage', 'answer', 'ready'],
    ['coverage', 'error', 'failed'],
    ['coverage', 'timeout', 'failed'],
    ['rate-limit', 'answer', 'ready'],
    ['rate-limit', 'error', 'failed'],
    ['rate-limit', 'timeout', 'failed'],
] as const)('ends the one waiting state for %s by %s', (part, outcome, expected) => {
    const message = outcome === 'timeout' ? 'the page got no answer.' : `${part} boom`;
    const rows_wait = part === 'read' ? (outcome === 'answer' ? null : 'failed') : null;
    const coverage = part === 'coverage'
        ? { settled: true, failed: outcome !== 'answer', error: outcome === 'answer' ? null : new Error(message) }
        : { settled: true, failed: false, error: null };
    const rate_limit = part === 'rate-limit'
        ? { current: true, failed: outcome !== 'answer', error: outcome === 'answer' ? null : new Error(message) }
        : { current: true, failed: false, error: null };
    const wait = layoutWaitOf({ initialized: true, rows_wait, coverage, needs_rate_limit: true, rate_limit, repeated: outcome === 'error' || outcome === 'timeout' });
    expect(wait.pending).toBe(false);
    if (expected === 'ready') {
        expect(wait.failures).toEqual([]);
        expect(rows_wait).toBeNull();
    } else if (part === 'read') {
        expect(rows_wait).toBe('failed');
    } else {
        expect(wait.failures).toHaveLength(1);
        expect(queryFailureText(wait.failures[0])).toContain(outcome === 'timeout' ? 'the page got no answer' : `${part} boom`);
    }
});

it('still waits while rate limit is pending even after read and coverage settle', () => {
    const wait = layoutWaitOf({
        initialized: true,
        rows_wait: null,
        coverage: { settled: true, failed: false, error: null },
        needs_rate_limit: true,
        rate_limit: { current: false, failed: false, error: null },
        repeated: false,
    });
    expect(wait).toEqual({ pending: true, failures: [] });
});

it('counts problems and questions with panel words in header and compact narrow form', () => {
    expect(blockingCountsText(0, 2)).toBe('2 questions');
    expect(blockingCountsText(1, 0)).toBe('1 problem');
    expect(blockingCountsText(1, 2)).toBe('1 problem, 2 questions');
    expect(blockingCountsText(1, 2, { compact: true })).toBe('1 prob, 2 q');
    expect(blockingCountsText(0, 2, { compact: true })).toBe('2 questions');
    expect(blockingCountsText(1, 0, { other: true })).toBe('1 other problem');
    expect(blockingCountsText(0, 1, { other: true })).toBe('1 other question');
    expect(buildStateText({
        kind: 'problems',
        problems: [
            { key: 'p1', kind: 'problem', text: 'p', target: null, entity_number: null },
            { key: 'q1', kind: 'question', text: 'q1', target: null, entity_number: null },
            { key: 'q2', kind: 'question', text: 'q2', target: null, entity_number: null },
        ],
    })).toBe('1 problem, 2 questions');
});

it.each([
    ['none', { item: { name: 'iron-gear-wheel', quality: 'normal' }, counts: 'made' as const }, 'iron-gear-wheel', null],
    ['fluid-quality', { item: { name: 'water', quality: 'rare' }, counts: 'made' as const }, 'ice-melting', 'fluid-quality'],
    ['not-an-item-or-fluid', { item: { name: 'not-a-real-item', quality: 'normal' }, counts: 'made' as const }, 'iron-gear-wheel', 'not-an-item-or-fluid'],
    ['unsupported-fluid-recipe', { item: { name: 'iron-gear-wheel', quality: 'normal' }, counts: 'made' as const }, 'basic-oil-processing', 'unsupported-fluid-recipe'],
    ['unsupported-fluid-output', { item: { name: 'petroleum-gas', quality: 'normal' }, counts: 'made' as const }, 'basic-oil-processing', 'unsupported-fluid-output'],
    ['no-countable-output', { item: { name: 'iron-gear-wheel', quality: 'normal' }, counts: 'made' as const }, 'ice-melting', 'no-countable-output'],
    ['not-counted-yet', { item: { name: 'jellynut-seed', quality: 'normal' }, counts: 'made' as const }, 'jellynut-processing', 'not-counted-yet'],
    ['missing-machine-made', { item: { name: 'transport-belt', quality: 'normal' }, counts: 'made' as const }, 'iron-gear-wheel', 'missing-machine'],
    ['missing-machine-destroyed', { item: { name: 'iron-plate', quality: 'normal' }, counts: 'destroyed' as const }, 'iron-gear-wheel', 'missing-machine'],
])('targetRefusalOf agrees with ConfigSchema and buildStateOf for %s', (_case, setpoint, recipe, expected) => {
    if (!engine.FactorioDataService.isAvailable()) engine.FactorioDataService.initialize(factorio_data);
    const config = {
        setpoint: { item: setpoint.item, items_per_second: 1, copies: 1, ...(setpoint.counts === 'destroyed' && { counts: 'destroyed' as const }) },
        machines: [{ id: 1, recipe: { name: recipe, quality: 'normal' as const }, crafting_speed: 1.25, productivity: 0 }],
        inserters: [],
        belts: [],
        chests: [],
    } as engine.Config;
    const schema = engine.ConfigSchema.safeParse(config);
    const schema_issue = schema.success ? undefined : schema.error.issues.find(issue => issue.path.join('.') === 'setpoint.item');
    const refusal = engine.targetRefusalOf(config);

    if (expected === null) {
        expect(schema_issue).toBeUndefined();
        expect(refusal).toBeNull();
    } else if (expected === 'missing-machine') {
        expect(schema_issue).toBeUndefined();
        expect(refusal).toMatchObject({ kind: 'missing-machine', item: setpoint.item, counts: setpoint.counts });
    } else if (expected === 'fluid-quality') {
        expect(schema_issue).toBeDefined();
        expect(refusal).toMatchObject({ kind: 'fluid-quality', message: schema_issue!.message });
    } else {
        expect(schema_issue).toBeDefined();
        expect(refusal).toMatchObject({ kind: 'reason', reason: { code: expected } });
    }

    const form = read(cableBuild());
    const whole = buildStateOf(form._layout!, form.setpoint, [], refusal === null ? {} : { target_refusal: refusal });
    expect(whole.kind).toBe(expected === null ? 'ready' : 'problems');
});

it('uses active selection for section guidance on both missing-machine and schema refusals', () => {
    const form = read(cableBuild());
    const missing: engine.TargetRefusal = { kind: 'missing-machine', item: { name: 'transport-belt', quality: 'normal' }, counts: 'made' };
    // Stored section with null effective selection (Whole build shown) uses whole-build wording
    const stale = buildStateOf({ ...form._layout!, build: { ...form._layout!.build, section: { entities: [1] } } }, form.setpoint, [], { target_refusal: missing });
    expect(stale).toMatchObject({
        kind: 'problems',
        problems: [{ key: 'setpoint:no-target-machine', text: 'No machine makes transport-belt. Choose another item in Setpoint.', target: { kind: 'target-item' } }],
    });
    // Active selection (read.build.selection != null) appends section guidance
    const active_read = form._layout!.read as engine.LayoutBuildRead;
    const sectioned_layout = { ...form._layout!, read: { ...active_read, build: { ...active_read.build, selection: { parts: [0], units: [0], lanes: [] } } } };
    expect(buildStateOf(sectioned_layout, form.setpoint, [], { target_refusal: missing })).toMatchObject({
        kind: 'problems',
        problems: [{ key: 'setpoint:no-target-machine', text: 'No machine in the chosen section makes transport-belt. Choose another item in Setpoint or another section in Section to clock.', target: { kind: 'target-item' } }],
    });
    const fluid_refusal: engine.TargetRefusal = { kind: 'reason', reason: { code: 'no-countable-output', recipe: 'ice-melting' } };
    expect(buildStateOf(sectioned_layout, form.setpoint, [], { target_refusal: fluid_refusal })).toMatchObject({
        kind: 'problems',
        problems: [{ key: 'setpoint:reason', text: 'ice-melting has no output a setpoint can count; choose another item, or another section in Section to clock.', target: { kind: 'target-item' } }],
    });
});

it('probes, commits, and validates product choices including unavailable rate/route and fluid/destroyed exemptions', () => {
    const base = cableBuild();
    const form = read(base);
    const active_read = form._layout!.read as engine.LayoutBuildRead;
    const cable = itemRef('copper-cable');
    const gear = itemRef('iron-gear-wheel');

    // Probe build clears setpoint.item and keeps existing section entities if any
    const with_entities: LayoutBuild = { ...base, section: { entities: [base.entities[0].entity_number] }, setpoint: { ...base.setpoint, copies: 2 } };
    const probed = productProbeBuild(with_entities, cable);
    expect(probed.setpoint.item).toBeNull();
    expect(probed.section).toEqual({ entities: [base.entities[0].entity_number], product: cable });

    // Probe result accepts only when selection.product matches, scaling suggested rate by copies
    const ok_read: engine.LayoutBuildRead = {
        ...active_read,
        build: {
            ...active_read.build,
            selection: { parts: [0], units: [0], lanes: [], product: cable },
            suggested_target: { source: 'inferred', target: { item: cable, items_per_second: 3, copies: 1 } },
        },
    };
    expect(productProbeResultOf(ok_read, cable, with_entities)).toEqual({
        kind: 'ok',
        suggested: { items_per_second: 6, copies: 2 },
    });

    // When engine falls back without selection.product, reports unavailable reason (route, rate, or missing)
    const rate_refused: engine.LayoutBuildRead = {
        ...active_read,
        build: {
            ...active_read.build,
            selection: null,
            products: [{ item: cable, units: [0], unavailable: 'rate' }, { item: gear, units: [1] }],
        },
    };
    expect(productProbeResultOf(rate_refused, cable, base)).toEqual({ kind: 'unavailable', reason: 'rate' });
    expect(productProbeResultOf({ kind: 'failed', message: 'worker crashed' }, cable, base)).toEqual({
        kind: 'unavailable', reason: 'error', message: 'worker crashed',
    });

    // chooseProductEdit preserves section entities, keeps a positive hand-typed rate when item matches, and uses suggested rate when item changes
    const with_typed_rate: LayoutBuild = {
        ...with_entities,
        setpoint: { item: cable, items_per_second: 0.5, copies: 2 },
    };
    const kept_rate = edited(with_typed_rate, chooseProductEdit(cable, { items_per_second: 6, copies: 2 }));
    expect(kept_rate.setpoint).toMatchObject({ item: cable, items_per_second: 0.5, copies: 2 });
    const with_no_item: LayoutBuild = { ...with_entities, setpoint: { item: null, items_per_second: 1, copies: 2 } };
    const chosen = edited(with_no_item, chooseProductEdit(cable, { items_per_second: 6, copies: 2 }));
    expect(chosen.section).toEqual({ entities: [base.entities[0].entity_number], product: cable });
    expect(chosen.setpoint).toMatchObject({ item: cable, items_per_second: 6, copies: 2 });
    const cleared = edited(chosen, clearProductChoiceEdit());
    expect(cleared.section).toEqual({ entities: [base.entities[0].entity_number] });

    // productProblemOf reports route/rate/missing with after_edit, and stays null when narrowed section makes only that product
    const stored_whole: LayoutBuild = { ...base, section: { product: cable } };
    expect(productProblemOf(stored_whole, rate_refused)).toEqual({ item: cable, reason: 'rate', in_section: false, after_edit: false });
    expect(productProblemOf(stored_whole, rate_refused, true)).toEqual({ item: cable, reason: 'rate', in_section: false, after_edit: true });
    const single_in_section_read: engine.LayoutBuildRead = {
        ...active_read,
        build: {
            ...active_read.build,
            selection: { parts: [0], units: [0], lanes: [] },
            products: [{ item: cable, units: [0] }],
        },
    };
    expect(productProblemOf(chosen, single_in_section_read)).toBeNull();

    // Product text helpers distinguish build vs section, initial open vs after edit, intermediate item, and cancelled checks
    const label = (item: engine.ItemRef | string) => typeof item === 'string' ? item : item.name;
    expect(productRefusalText({ item: cable, reason: 'route' }, label, false)).toContain('rest of this build');
    expect(productRefusalText({ item: cable, reason: 'route' }, label, true)).toContain('rest of this section');
    expect(productProblemText({ item: cable, reason: 'route', in_section: false, after_edit: false }, label)).not.toContain('no longer');
    expect(productProblemText({ item: cable, reason: 'route', in_section: false, after_edit: true }, label)).toContain('no longer possible');
    expect(needsProductChoiceText(false, itemRef('iron-plate'), label)).toContain('set Item back to iron-plate');
    expect(clockedItemNote(cable, gear, label)).toBe('Clocks copper-cable using the machines kept for iron-gear-wheel.');
    expect(cancelledProductCheckText(cable, label)).toBe('The build changed while checking copper-cable. Choose a product again.');

    // Two-product build blocks solid setpoints, but allows fluid or destroyed setpoints
    const two_product_layout = { ...form._layout!, read: rate_refused };
    expect(buildStateOf(two_product_layout, { item: cable, items_per_second: 1, copies: 1 }, [])).toMatchObject({
        kind: 'problems',
        problems: [{ key: 'section:choose-product', target: { kind: 'layout-product' } }],
    });
    expect(buildStateOf(two_product_layout, { item: itemRef('water'), items_per_second: 1, copies: 1 }, [])).toEqual({ kind: 'ready' });
    expect(buildStateOf(two_product_layout, { item: cable, items_per_second: 1, copies: 1, counts: 'destroyed' }, [])).toEqual({ kind: 'ready' });
});
