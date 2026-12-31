import { describe, expect, it } from 'vitest';
import * as engine from 'clock-generator/browser';
import type { FactorioData, LayoutBuild, LayoutBuildRead } from 'clock-generator/browser';
import {
    EnableControlMode,
    itemRef,
    moveEntities,
    placeEntities,
    setBeltAdditions,
    setEntityAdditions,
    setValues,
    type LayoutEdit,
    type NewEntity,
} from 'clock-generator/light';
import dataJson from 'clock-generator/resources/data-filtered.json?raw';
import stoneBrickDrillScaffold from 'clock-generator/resources/config-samples/smelting/stone-brick/stone-brick-half-drill-belt.scaffold?raw';
import { cableLayout } from '@/test/layoutBuild';
import { emptyLayoutForm, layoutForm } from '@/utils/configForm/layoutForm';
import { entitySceneInputOf } from '@/utils/layoutEntityDetails';
import { editorEntitiesOf, type EditorEntity } from './entities';
import { chooseSectionEdit, factsOf, type BuildFacts } from './facts';
import { calculatedValueOf, calculatedValueOr, entityRowOf, resolvedFieldOf, withOpenEdits, type ResolvedEntityField, type ResolvedFieldValue, type ResolvedLaneField } from './resolved';
import { overridesOf } from './overrides';
import { stateEdit } from './statements';

const factorio_data = JSON.parse(dataJson) as FactorioData;
const { edit_data, inputs } = cableLayout(engine);
engine.FactorioDataService.initialize(factorio_data);

function applyEdits(build: LayoutBuild, ...edits: LayoutEdit[]): LayoutBuild {
    return edits.reduce((open, edit) => {
        const outcome = edit(open, edit_data);
        if (outcome.kind !== 'edited') throw new Error(`edit refused: ${outcome.reason}`);
        return outcome.build;
    }, build);
}

function readOf(build: LayoutBuild): { build: LayoutBuild; read: LayoutBuildRead; entities: EditorEntity[]; facts: BuildFacts } {
    const read = engine.readLayoutBuild(build, factorio_data);
    if (read.kind !== 'read') throw new Error(`expected read, got ${JSON.stringify(read)}`);
    const form = layoutForm(build, read);
    const live = form._layout!.build;
    const entities = editorEntitiesOf(live, form);
    const facts = factsOf(live, read);
    return { build: live, read, entities, facts };
}

const at = (name: string, x: number, y: number, more: Partial<NewEntity> = {}): NewEntity => ({ name, position: { x, y }, ...more });

function emptyBuild(): LayoutBuild {
    return emptyLayoutForm(inputs.research)._layout!.build;
}

/** Builds a clean two-unit layout (machine A in section, machine B / drill / silo / belt outside section) plus open-question belt/inserter/drill. */
function makeTableBuild(): {
    base: LayoutBuild;
    burner: number;
    assembler: number;
    inserter_on_assembler: number;
    front_inserter: number;
    front_belt: number;
    drill: number;
    silo: number;
    belt: number;
    outside_section: number;
} {
    const base = applyEdits(
        emptyBuild(),
        placeEntities([
            // Unit 1: burner furnace (2x2 -> occupies x:[1,3], y:[1,3]) fed iron-ore from infinity chest via inserter (direction 8 picks up South, drops North)
            at('steel-furnace', 2, 2),
            at('infinity-chest', 1.5, 4.5),
            at('stack-inserter', 1.5, 3.5, { direction: 8 }),
            at('steel-chest', 1.5, -0.5),
            at('stack-inserter', 1.5, 0.5, { direction: 8 }),
            // Unit 2: gear assembler + inserter + infinity chest
            at('assembling-machine-3', 10.5, 1.5, { recipe: 'iron-gear-wheel' }),
            at('infinity-chest', 10.5, 4.5),
            at('stack-inserter', 10.5, 3.5, { direction: 8 }),
            // Unit 3: front-straight-end belt pickup
            at('turbo-transport-belt', 20.5, 1.5, { direction: 4 }),
            at('turbo-transport-belt', 21.5, 1.5, { direction: 4 }),
            at('stack-inserter', 22.5, 1.5, { direction: 12 }),
            at('steel-chest', 23.5, 1.5),
            // Unit 4: drill -> steel furnace fed by iron-ore chest? Use an active iron-ore drill feeding steel-furnace via chest+inserter
            at('electric-mining-drill', 31.5, 1.5, { direction: 8 }),
            at('steel-chest', 31.5, 3.5),
            at('stack-inserter', 31.5, 4.5, { direction: 0 }),
            at('steel-furnace', 32, 6),
            // Unit 5: rocket silo (fed by infinity chest via inserter)
            at('rocket-silo', 44.5, 4.5),
            at('infinity-chest', 44.5, 10.5),
            at('stack-inserter', 44.5, 9.5, { direction: 8 }),
            // Unit 6: belt feeding a machine via inserter (items unanswered -> held back belt + inserter!)
            at('turbo-transport-belt', 60.5, 1.5, { direction: 4 }),
            at('turbo-transport-belt', 61.5, 1.5, { direction: 4 }),
            at('stack-inserter', 61.5, 2.5, { direction: 8 }),
            at('assembling-machine-3', 61.5, 4.5, { recipe: 'iron-gear-wheel' }),
        ]),
    );
    const burner = base.entities.find(e => e.prototype === 'steel-furnace')!.entity_number;
    const infs = base.entities.filter(e => e.prototype === 'infinity-chest');
    const assembler = base.entities.find(e => e.prototype === 'assembling-machine-3' && e.position.x === 10.5)!.entity_number;
    const inserter_on_assembler = base.entities.find(e => e.prototype === 'stack-inserter' && e.position.x === 10.5)!.entity_number;
    const front_belt = base.entities.find(e => e.prototype === 'turbo-transport-belt' && e.position.x === 20.5)!.entity_number;
    const front_inserter = base.entities.find(e => e.prototype === 'stack-inserter' && e.position.x === 22.5)!.entity_number;
    const drill = base.entities.find(e => e.prototype === 'electric-mining-drill')!.entity_number;
    const silo = base.entities.find(e => e.prototype === 'rocket-silo')!.entity_number;
    const belt = base.entities.find(e => e.prototype === 'turbo-transport-belt' && e.position.x === 60.5)!.entity_number;

    const configured = applyEdits(
        base,
        setValues([infs[0].entity_number], {
            infinity_settings: { filters: [{ name: 'iron-ore', count: 100, mode: 'exactly', index: 1 }], remove_unfiltered_items: false },
        }),
        setValues([infs[1].entity_number], {
            infinity_settings: { filters: [{ name: 'iron-plate', count: 100, mode: 'exactly', index: 1 }], remove_unfiltered_items: false },
        }),
        setValues([infs[2].entity_number], {
            infinity_settings: { filters: [{ name: 'processing-unit', count: 100, mode: 'exactly', index: 1 }], remove_unfiltered_items: false },
        }),
        // Stack inserter at (1.5, 3.5) with direction 0 picks up from (1.5, 4.5) and drops into furnace at (2, 2); add iron-ore filter.
        setValues([base.entities.find(e => e.prototype === 'stack-inserter' && e.position.y === 3.5 && e.position.x === 1.5)!.entity_number], {
            use_filters: true,
            filters: [{ index: 1, name: 'iron-ore', quality: 'normal', comparator: '=' }],
        }),
    );
    return {
        base: { ...configured, setpoint: { ...configured.setpoint, item: itemRef('iron-gear-wheel') } },
        burner,
        assembler,
        inserter_on_assembler,
        front_inserter,
        front_belt,
        drill,
        silo,
        belt,
        outside_section: assembler,
    };
}

describe('resolvedFieldOf table test (Reset names what shows after Reset)', () => {
    const setup = makeTableBuild();

    type Case = {
        label: string;
        build: LayoutBuild;
        entity: number;
        field: ResolvedEntityField | ResolvedLaneField | 'flow_direction';
        lane?: 1 | 2;
        apply: (b: LayoutBuild) => LayoutBuild;
        clear: (b: LayoutBuild) => LayoutBuild;
        when_null?: unknown;
    };

    const withSection = (b: LayoutBuild, keep: number) => applyEdits(b, chooseSectionEdit({ entities: [keep] }));
    // Real held-back drill fixture: drill 7 mining onto a belt with setpoint item null (row sits in `held_back.drills`).
    const held_drill_build = (() => {
        const text = stoneBrickDrillScaffold.trim();
        const research = {
            ...inputs.research,
            bonuses: { ...inputs.research.bonuses, mining_drill_productivity_bonus: 0, belt_stack_size_bonus: 3 },
        };
        const paste_inputs = { research, answers: {}, setpoint: { item: itemRef('stone-brick'), copies: 1 } };
        const imp = engine.importBlueprint(text, paste_inputs, factorio_data);
        if (imp.kind !== 'build') throw new Error(imp.problem);
        const stored = engine.layoutBuildOfPaste(text, paste_inputs, imp, factorio_data, { items_per_second: 0.5 });
        if ('kind' in stored) throw new Error(stored.problem);
        return { ...stored, setpoint: { ...stored.setpoint, item: null } };
    })();
    const held_drill_num = 7;
    const ready_base = applyEdits(
        setup.base,
        setEntityAdditions([setup.drill], { ore: itemRef('iron-ore') }),
        setBeltAdditions(setup.belt, { lane_1: { item: itemRef('iron-plate') }, lane_2: { item: null } }),
        setBeltAdditions(setup.front_belt, { lane_1: { item: itemRef('iron-plate') }, lane_2: { item: null } }),
    );
    const ready_base_2c: LayoutBuild = { ...ready_base, setpoint: { ...ready_base.setpoint, copies: 2, copy_offset: { x: 0, y: 12 } } };

    const cases: Case[] = [
        // --- Machine (burner): in section and outside section ---
        { label: 'burner machine crafting_speed (in section)', build: ready_base, entity: setup.burner, field: 'crafting_speed',
            apply: b => applyEdits(b, setEntityAdditions([setup.burner], { crafting_speed: 9.5 })),
            clear: b => applyEdits(b, setEntityAdditions([setup.burner], { crafting_speed: undefined })) },
        { label: 'burner machine crafting_speed (outside section)', build: withSection(ready_base, setup.assembler), entity: setup.burner, field: 'crafting_speed',
            apply: b => applyEdits(b, setEntityAdditions([setup.burner], { crafting_speed: 9.5 })),
            clear: b => applyEdits(b, setEntityAdditions([setup.burner], { crafting_speed: undefined })) },
        { label: 'burner machine productivity (in section)', build: ready_base, entity: setup.burner, field: 'productivity',
            apply: b => applyEdits(b, setEntityAdditions([setup.burner], { productivity: 40 })),
            clear: b => applyEdits(b, setEntityAdditions([setup.burner], { productivity: undefined })) },
        { label: 'burner machine productivity (outside section)', build: withSection(ready_base, setup.assembler), entity: setup.burner, field: 'productivity',
            apply: b => applyEdits(b, setEntityAdditions([setup.burner], { productivity: 40 })),
            clear: b => applyEdits(b, setEntityAdditions([setup.burner], { productivity: undefined })) },
        { label: 'burner machine energy_consumption_bonus (in section)', build: ready_base, entity: setup.burner, field: 'energy_consumption_bonus', when_null: 0,
            apply: b => applyEdits(b, setEntityAdditions([setup.burner], { energy_consumption_bonus: 50 })),
            clear: b => applyEdits(b, setEntityAdditions([setup.burner], { energy_consumption_bonus: undefined })) },
        { label: 'burner machine energy_consumption_bonus (outside section)', build: withSection(ready_base, setup.assembler), entity: setup.burner, field: 'energy_consumption_bonus', when_null: 0,
            apply: b => applyEdits(b, setEntityAdditions([setup.burner], { energy_consumption_bonus: 50 })),
            clear: b => applyEdits(b, setEntityAdditions([setup.burner], { energy_consumption_bonus: undefined })) },

        // --- Drill: in section, outside section, held back (ore unanswered) ---
        { label: 'drill speed_bonus (in section)', build: ready_base, entity: setup.drill, field: 'speed_bonus',
            apply: b => applyEdits(b, setEntityAdditions([setup.drill], { speed_bonus: 0.5 })),
            clear: b => applyEdits(b, setEntityAdditions([setup.drill], { speed_bonus: undefined })) },
        { label: 'drill speed_bonus (outside section)', build: withSection(ready_base, setup.assembler), entity: setup.drill, field: 'speed_bonus',
            apply: b => applyEdits(b, setEntityAdditions([setup.drill], { speed_bonus: 0.5 })),
            clear: b => applyEdits(b, setEntityAdditions([setup.drill], { speed_bonus: undefined })) },
        { label: 'drill speed_bonus (held back)', build: held_drill_build, entity: held_drill_num, field: 'speed_bonus',
            apply: b => applyEdits(b, setEntityAdditions([held_drill_num], { speed_bonus: 0.5 })),
            clear: b => applyEdits(b, setEntityAdditions([held_drill_num], { speed_bonus: undefined })) },
        { label: 'drill productivity (in section)', build: ready_base, entity: setup.drill, field: 'productivity',
            apply: b => applyEdits(b, setEntityAdditions([setup.drill], { productivity: 30 })),
            clear: b => applyEdits(b, setEntityAdditions([setup.drill], { productivity: undefined })) },
        { label: 'drill productivity (outside section)', build: withSection(ready_base, setup.assembler), entity: setup.drill, field: 'productivity',
            apply: b => applyEdits(b, setEntityAdditions([setup.drill], { productivity: 30 })),
            clear: b => applyEdits(b, setEntityAdditions([setup.drill], { productivity: undefined })) },
        { label: 'drill productivity (held back)', build: held_drill_build, entity: held_drill_num, field: 'productivity',
            apply: b => applyEdits(b, setEntityAdditions([held_drill_num], { productivity: 30 })),
            clear: b => applyEdits(b, setEntityAdditions([held_drill_num], { productivity: undefined })) },
        { label: 'drill enable_control (in section)', build: ready_base, entity: setup.drill, field: 'enable_control',
            apply: b => applyEdits(b, setEntityAdditions([setup.drill], { enable_control: { mode: EnableControlMode.ALWAYS } })),
            clear: b => applyEdits(b, setEntityAdditions([setup.drill], { enable_control: undefined })) },
        { label: 'drill enable_control (outside section)', build: withSection(ready_base, setup.assembler), entity: setup.drill, field: 'enable_control',
            apply: b => applyEdits(b, setEntityAdditions([setup.drill], { enable_control: { mode: EnableControlMode.ALWAYS } })),
            clear: b => applyEdits(b, setEntityAdditions([setup.drill], { enable_control: undefined })) },
        { label: 'drill enable_control (held back)', build: held_drill_build, entity: held_drill_num, field: 'enable_control',
            apply: b => applyEdits(b, setEntityAdditions([held_drill_num], { enable_control: { mode: EnableControlMode.ALWAYS } })),
            clear: b => applyEdits(b, setEntityAdditions([held_drill_num], { enable_control: undefined })) },

        // --- Inserter: in section, outside section, held back (belt lane unanswered) ---
        { label: 'inserter override_stack_size (in section)', build: ready_base, entity: setup.inserter_on_assembler, field: 'override_stack_size',
            apply: b => applyEdits(b, setValues([setup.inserter_on_assembler], { override_stack_size: 3 })),
            clear: b => applyEdits(b, setValues([setup.inserter_on_assembler], { override_stack_size: undefined })) },
        { label: 'inserter override_stack_size (outside section)', build: withSection(ready_base, setup.burner), entity: setup.inserter_on_assembler, field: 'override_stack_size',
            apply: b => applyEdits(b, setValues([setup.inserter_on_assembler], { override_stack_size: 3 })),
            clear: b => applyEdits(b, setValues([setup.inserter_on_assembler], { override_stack_size: undefined })) },
        { label: 'inserter override_stack_size (held back)', build: setup.base, entity: setup.base.entities.find(e => e.prototype === 'stack-inserter' && e.position.x === 61.5)!.entity_number, field: 'override_stack_size',
            apply: b => applyEdits(b, setValues([setup.base.entities.find(e => e.prototype === 'stack-inserter' && e.position.x === 61.5)!.entity_number], { override_stack_size: 3 })),
            clear: b => applyEdits(b, setValues([setup.base.entities.find(e => e.prototype === 'stack-inserter' && e.position.x === 61.5)!.entity_number], { override_stack_size: undefined })) },
        { label: 'inserter enable_control (in section)', build: ready_base, entity: setup.inserter_on_assembler, field: 'enable_control',
            apply: b => applyEdits(b, setEntityAdditions([setup.inserter_on_assembler], { enable_control: { mode: EnableControlMode.ALWAYS } })),
            clear: b => applyEdits(b, setEntityAdditions([setup.inserter_on_assembler], { enable_control: undefined })) },
        { label: 'inserter enable_control (outside section)', build: withSection(ready_base, setup.burner), entity: setup.inserter_on_assembler, field: 'enable_control',
            apply: b => applyEdits(b, setEntityAdditions([setup.inserter_on_assembler], { enable_control: { mode: EnableControlMode.ALWAYS } })),
            clear: b => applyEdits(b, setEntityAdditions([setup.inserter_on_assembler], { enable_control: undefined })) },
        { label: 'inserter front_end_supply (in section)', build: ready_base, entity: setup.front_inserter, field: 'front_end_supply',
            apply: b => applyEdits(b, setEntityAdditions([setup.front_inserter], { front_end_supply: 'moving' })),
            clear: b => applyEdits(b, setEntityAdditions([setup.front_inserter], { front_end_supply: undefined })) },
        { label: 'inserter front_end_supply (outside section)', build: withSection(ready_base, setup.assembler), entity: setup.front_inserter, field: 'front_end_supply',
            apply: b => applyEdits(b, setEntityAdditions([setup.front_inserter], { front_end_supply: 'moving' })),
            clear: b => applyEdits(b, setEntityAdditions([setup.front_inserter], { front_end_supply: undefined })) },

        // --- Rocket silo: in section and outside section ---
        { label: 'silo crafting_speed (in section)', build: ready_base, entity: setup.silo, field: 'crafting_speed',
            apply: b => applyEdits(b, setEntityAdditions([setup.silo], { crafting_speed: 3 })),
            clear: b => applyEdits(b, setEntityAdditions([setup.silo], { crafting_speed: undefined })) },
        { label: 'silo crafting_speed (outside section)', build: withSection(ready_base, setup.assembler), entity: setup.silo, field: 'crafting_speed',
            apply: b => applyEdits(b, setEntityAdditions([setup.silo], { crafting_speed: 3 })),
            clear: b => applyEdits(b, setEntityAdditions([setup.silo], { crafting_speed: undefined })) },
        { label: 'silo productivity (in section)', build: ready_base, entity: setup.silo, field: 'productivity',
            apply: b => applyEdits(b, setEntityAdditions([setup.silo], { productivity: 20 })),
            clear: b => applyEdits(b, setEntityAdditions([setup.silo], { productivity: undefined })) },
        { label: 'silo productivity (outside section)', build: withSection(ready_base, setup.assembler), entity: setup.silo, field: 'productivity',
            apply: b => applyEdits(b, setEntityAdditions([setup.silo], { productivity: 20 })),
            clear: b => applyEdits(b, setEntityAdditions([setup.silo], { productivity: undefined })) },
        { label: 'silo remove_cargo (in section)', build: ready_base, entity: setup.silo, field: 'remove_cargo',
            apply: b => applyEdits(b, setEntityAdditions([setup.silo], { remove_cargo: true })),
            clear: b => applyEdits(b, setEntityAdditions([setup.silo], { remove_cargo: undefined })) },
        { label: 'silo remove_cargo (outside section)', build: withSection(ready_base, setup.assembler), entity: setup.silo, field: 'remove_cargo',
            apply: b => applyEdits(b, setEntityAdditions([setup.silo], { remove_cargo: true })),
            clear: b => applyEdits(b, setEntityAdditions([setup.silo], { remove_cargo: undefined })) },

        // --- Belt and lane: in section, outside section, held back ---
        { label: 'belt lane 1 stack_size (in section)', build: ready_base, entity: setup.belt, field: 'stack_size', lane: 1,
            apply: b => applyEdits(b, setBeltAdditions(setup.belt, { lane_1: { stack_size: 2 } })),
            clear: b => applyEdits(b, setBeltAdditions(setup.belt, { lane_1: { stack_size: undefined } })) },
        { label: 'belt lane 1 stack_size (outside section)', build: withSection(ready_base, setup.assembler), entity: setup.belt, field: 'stack_size', lane: 1,
            apply: b => applyEdits(b, setBeltAdditions(setup.belt, { lane_1: { stack_size: 2 } })),
            clear: b => applyEdits(b, setBeltAdditions(setup.belt, { lane_1: { stack_size: undefined } })) },
        { label: 'belt lane 1 stack_size (held back)', build: setup.base, entity: setup.belt, field: 'stack_size', lane: 1,
            apply: b => applyEdits(b, setBeltAdditions(setup.belt, { lane_1: { stack_size: 2 } })),
            clear: b => applyEdits(b, setBeltAdditions(setup.belt, { lane_1: { stack_size: undefined } })) },
        { label: 'belt lane 1 lane_end (in section)', build: ready_base, entity: setup.belt, field: 'lane_end', lane: 1,
            apply: b => applyEdits(b, setBeltAdditions(setup.belt, { lane_1: { lane_end: 'infinite' } })),
            clear: b => applyEdits(b, setBeltAdditions(setup.belt, { lane_1: { lane_end: undefined } })) },
        { label: 'belt lane 1 supply_rate (in section)', build: ready_base, entity: setup.belt, field: 'supply_rate', lane: 1,
            apply: b => applyEdits(b, setBeltAdditions(setup.belt, { lane_1: { supply_rate: 15 } })),
            clear: b => applyEdits(b, setBeltAdditions(setup.belt, { lane_1: { supply_rate: undefined } })) },
        { label: 'belt lane 1 sharing (2 copies, in section)', build: ready_base_2c, entity: setup.belt, field: 'sharing', lane: 1,
            apply: b => applyEdits(b, setBeltAdditions(setup.belt, { lane_1: { sharing: 'per_copy' } })),
            clear: b => applyEdits(b, setBeltAdditions(setup.belt, { lane_1: { sharing: undefined } })) },
        { label: 'belt flow_direction (in section)', build: ready_base, entity: setup.belt, field: 'flow_direction',
            apply: b => applyEdits(b, setBeltAdditions(setup.belt, { flow_direction: 12 })),
            clear: b => applyEdits(b, setBeltAdditions(setup.belt, { flow_direction: undefined })) },
    ];

    it.each(cases)('$label: Reset names what shows after Reset', (c) => {
        const overridden = readOf(c.apply(c.build));
        const cleared = readOf(c.clear(c.build));
        const entity_before = overridden.entities.find(e => e.entity_number === c.entity)!;
        const entity_after = cleared.entities.find(e => e.entity_number === c.entity)!;

        const lookup = (entity: EditorEntity, facts: BuildFacts): ResolvedFieldValue<unknown> => (c.lane !== undefined
            ? resolvedFieldOf(entity, facts, c.field as ResolvedLaneField, c.lane)
            : resolvedFieldOf(entity, facts, c.field as ResolvedEntityField | 'flow_direction'));

        const before_val = lookup(entity_before, overridden.facts);
        const after_val = lookup(entity_after, cleared.facts);
        expect(entityRowOf(entity_after, cleared.facts), c.label).not.toBeNull();
        expect(before_val.is_stated).toBe(true);
        expect(before_val.state).not.toBe('unused');
        expect(after_val.is_stated).toBe(false);

        const reset_value = c.when_null !== undefined
            ? calculatedValueOr(before_val, c.when_null as never)
            : calculatedValueOf(before_val);
        const shown_after = c.when_null !== undefined ? (after_val.value ?? c.when_null) : after_val.value;

        expect(reset_value).toEqual(shown_after);
        // Picture agrees with List/settings for speed, productivity, and hand
        if (c.field === 'crafting_speed' && entity_after.row !== null && entity_after.kind === 'machine') {
            const pic = entitySceneInputOf({ build: cleared.build, read: cleared.read });
            expect(pic.details.get(c.entity)?.speed).toEqual(shown_after);
        }
        if (c.field === 'override_stack_size' && entity_after.row !== null && entity_after.kind === 'inserter') {
            const pic = entitySceneInputOf({ build: cleared.build, read: cleared.read });
            expect(pic.details.get(c.entity)?.hand).toEqual(shown_after);
        }
    });

    it('keeps Reset naming no value when lane_end is masked by an agreed export_rate in force', () => {
        const ready_base = applyEdits(
            setup.base,
            setEntityAdditions([setup.drill], { ore: itemRef('iron-ore') }),
            setBeltAdditions(setup.belt, { lane_1: { item: itemRef('iron-plate'), export_rate: 5, lane_end: 'infinite' }, lane_2: { item: null } }),
        );
        const state = readOf(ready_base);
        const belt = state.entities.find(e => e.entity_number === setup.belt)!;
        const resolved = resolvedFieldOf(belt, state.facts, 'lane_end', 1);
        expect(resolved.is_stated).toBe(true);
        expect(resolved.calculated).toEqual({ kind: 'none' });
    });

    it('handles the transition between an edit and its answer without jumping or flashing the old override', () => {
        const ready_base = applyEdits(
            setup.base,
            setEntityAdditions([setup.drill], { ore: itemRef('iron-ore') }),
            setBeltAdditions(setup.belt, { lane_1: { item: itemRef('iron-plate') }, lane_2: { item: null } }),
            setBeltAdditions(setup.front_belt, { lane_1: { sharing: 'shared' }, lane_2: { sharing: 'shared' } }),
        );
        const before = readOf(ready_base);
        const assembler = before.entities.find(e => e.entity_number === setup.assembler)!;
        const calc_speed = assembler.kind === 'machine' ? assembler.row!.crafting_speed : undefined;
        expect(calc_speed).toBeDefined();

        // 1. User just typed crafting_speed: 9.5, while `read` is STILL the old read (before the answer returns).
        const edited_build = applyEdits(before.build, setEntityAdditions([setup.assembler], { crafting_speed: 9.5 }));
        const stale_form = layoutForm(edited_build, before.read);
        const stale_entities = editorEntitiesOf(edited_build, stale_form);
        const stale_facts = factsOf(edited_build, before.read);
        const just_stated = resolvedFieldOf(stale_entities.find(e => e.entity_number === setup.assembler)!, stale_facts, 'crafting_speed');
        expect(just_stated).toEqual({
            is_stated: true,
            value: 9.5,
            calculated: { kind: 'calculated', value: calc_speed },
            state: null,
        });

        // 2. Now the answer for 9.5 arrives, then user clicks Reset (before Reset's read arrives).
        const after_edit = readOf(edited_build);
        const reset_build = applyEdits(after_edit.build, setEntityAdditions([setup.assembler], { crafting_speed: undefined }));
        const stale_reset_form = layoutForm(reset_build, after_edit.read);
        const stale_reset_entities = editorEntitiesOf(reset_build, stale_reset_form);
        const stale_reset_facts = factsOf(reset_build, after_edit.read);
        const just_cleared = resolvedFieldOf(stale_reset_entities.find(e => e.entity_number === setup.assembler)!, stale_reset_facts, 'crafting_speed');
        expect(just_cleared).toEqual({
            is_stated: false,
            value: calc_speed,
            calculated: { kind: 'calculated', value: calc_speed },
            state: null,
        });
    });

    it('reports exact calculated hand from read.stated and caps effective value for inserter override_stack_size', () => {
        const ready_base = applyEdits(
            setup.base,
            setEntityAdditions([setup.drill], { ore: itemRef('iron-ore') }),
            setBeltAdditions(setup.belt, { lane_1: { item: itemRef('iron-plate') }, lane_2: { item: null } }),
            setValues([setup.inserter_on_assembler], { override_stack_size: 20 }),
        );
        const state = readOf(ready_base);
        const ins = state.entities.find(e => e.entity_number === setup.inserter_on_assembler)!;
        const resolved = resolvedFieldOf(ins, state.facts, 'override_stack_size');
        expect(resolved).toEqual({
            is_stated: true,
            value: 16,
            calculated: { kind: 'calculated', value: 16 },
            state: 'used',
        });
        expect(state.read.stated).not.toContainEqual(expect.objectContaining({ field: 'override_stack_size', state: 'unused' }));
    });

    it('uses the new stated hand (capped by researched capacity) during a deferred edit instead of the old row value', () => {
        const settled_2 = readOf(applyEdits(
            setup.base,
            setEntityAdditions([setup.drill], { ore: itemRef('iron-ore') }),
            setBeltAdditions(setup.belt, { lane_1: { item: itemRef('iron-plate') }, lane_2: { item: null } }),
            setValues([setup.inserter_on_assembler], { override_stack_size: 2 }),
        ));
        const edited_8 = applyEdits(settled_2.build, setValues([setup.inserter_on_assembler], { override_stack_size: 8 }));
        const stale_form = layoutForm(edited_8, settled_2.read);
        const stale_entities = editorEntitiesOf(edited_8, stale_form);
        const stale_facts = factsOf(edited_8, settled_2.read);
        const ins = stale_entities.find(e => e.entity_number === setup.inserter_on_assembler)!;
        expect(resolvedFieldOf(ins, stale_facts, 'override_stack_size')).toEqual({
            is_stated: true,
            value: 8,
            calculated: { kind: 'calculated', value: 16 },
            state: 'used',
        });
    });

    it('keeps unused saved overrides in overridesOf so Reset stays reachable', () => {
        // Assembling machine with crafting_speed: 9.5 and cleared recipe -> unused, no row, calculated none
        const cleared_recipe = readOf(applyEdits(
            setup.base,
            setEntityAdditions([setup.assembler], { crafting_speed: 9.5 }),
            setValues([setup.assembler], { recipe: undefined }),
        ));
        const assembler = cleared_recipe.entities.find(e => e.entity_number === setup.assembler)!;
        expect(assembler.row).toBeNull();
        expect(resolvedFieldOf(assembler, cleared_recipe.facts, 'crafting_speed')).toEqual({
            is_stated: true,
            value: 9.5,
            calculated: { kind: 'none' },
            state: 'unused',
        });
        expect(overridesOf(assembler).map(o => o.name)).toContain('crafting_speed');

        // Drill with ALWAYS moved off its target -> unused, no row, calculated none
        const moved_drill = readOf(applyEdits(
            setup.base,
            setEntityAdditions([setup.drill], { ore: itemRef('iron-ore'), enable_control: { mode: EnableControlMode.ALWAYS } }),
            moveEntities([setup.drill], { by: { x: 49, y: 79 } }),
        ));
        const drill = moved_drill.entities.find(e => e.entity_number === setup.drill)!;
        expect(drill.row).toBeNull();
        expect(resolvedFieldOf(drill, moved_drill.facts, 'enable_control').calculated).toEqual({ kind: 'none' });
        expect(overridesOf(drill).map(o => o.name)).toContain('enable_control');
    });

    it('treats override_stack_size 0 as the calculated hand, exposes ground inserter hands by type, ignores AUTO rules, and rejects stale entity types', () => {
        // (1) override_stack_size: 0 on stack inserter (capacity 16) -> effective 16, calculated 16, still removable
        const zero_hand = readOf(applyEdits(
            setup.base,
            setEntityAdditions([setup.drill], { ore: itemRef('iron-ore') }),
            setBeltAdditions(setup.belt, { lane_1: { item: itemRef('iron-plate') }, lane_2: { item: null } }),
            setValues([setup.inserter_on_assembler], { override_stack_size: 0 }),
        ));
        const stack_ins = zero_hand.entities.find(e => e.entity_number === setup.inserter_on_assembler)!;
        expect(resolvedFieldOf(stack_ins, zero_hand.facts, 'override_stack_size')).toEqual({
            is_stated: true,
            value: 16,
            calculated: { kind: 'calculated', value: 16 },
            state: 'used',
        });
        expect(overridesOf(stack_ins).map(o => o.name)).toContain('override_stack_size');

        // (2) Ground bulk inserter (no row) gets researched hand 12 from read.inserter_hands
        const with_ground_bulk = readOf(applyEdits(
            setup.base,
            placeEntities([at('bulk-inserter', 90.5, 90.5, { direction: 0 })]),
        ));
        const bulk = with_ground_bulk.entities.find(e => e.prototype === 'bulk-inserter')!;
        expect(bulk.row).toBeNull();
        expect(with_ground_bulk.facts.inserter_hands.get('bulk-inserter')).toBe(12);
        expect(resolvedFieldOf(bulk, with_ground_bulk.facts, 'override_stack_size')).toEqual({
            is_stated: false,
            value: 12,
            calculated: { kind: 'calculated', value: 12 },
            state: null,
        });

        // (3) Stored enable_control: { mode: 'AUTO' } is no override anywhere
        const auto_rule = readOf(applyEdits(
            setup.base,
            setEntityAdditions([setup.inserter_on_assembler], { enable_control: { mode: EnableControlMode.AUTO } }),
        ));
        const auto_ins = auto_rule.entities.find(e => e.entity_number === setup.inserter_on_assembler)!;
        expect(overridesOf(auto_ins)).toEqual([]);
        expect(resolvedFieldOf(auto_ins, auto_rule.facts, 'enable_control').is_stated).toBe(false);

        // (4) Reused highest entity number / changed type drops stale row and stated entry
        const changed_machine = applyEdits(zero_hand.build, stateEdit([setup.assembler], { prototype: 'assembling-machine-1' }));
        const stale_form = layoutForm(changed_machine, zero_hand.read);
        const stale_entities = editorEntitiesOf(changed_machine, stale_form, zero_hand.facts.read_entity_type_of);
        const stale_machine = stale_entities.find(e => e.entity_number === setup.assembler)!;
        expect(stale_machine.row).toBeNull();
        expect(resolvedFieldOf(stale_machine, zero_hand.facts, 'crafting_speed')).toEqual({
            is_stated: false,
            value: null,
            calculated: { kind: 'none' },
            state: null,
        });

        // Changing a turbo belt line to express with stack_size: 2 stated drops old calculated 4 and used state
        const turbo_with_stack = readOf(applyEdits(
            setup.base,
            setEntityAdditions([setup.drill], { ore: itemRef('iron-ore') }),
            setBeltAdditions(setup.belt, { lane_1: { item: itemRef('iron-plate'), stack_size: 2 }, lane_2: { item: null } }),
        ));
        const belt_before = turbo_with_stack.entities.find(e => e.entity_number === setup.belt)!;
        expect(resolvedFieldOf(belt_before, turbo_with_stack.facts, 'stack_size', 1)).toEqual({
            is_stated: true,
            value: 2,
            calculated: { kind: 'calculated', value: 4 },
            state: 'used',
        });
        const changed_belt = applyEdits(turbo_with_stack.build, stateEdit([setup.belt], { prototype: 'express-transport-belt' }));
        const stale_belt_form = layoutForm(changed_belt, turbo_with_stack.read);
        const stale_belt_entities = editorEntitiesOf(changed_belt, stale_belt_form, turbo_with_stack.facts.read_entity_type_of);
        const stale_belt = stale_belt_entities.find(e => e.entity_number === setup.belt)!;
        expect(resolvedFieldOf(stale_belt, turbo_with_stack.facts, 'stack_size', 1)).toEqual({
            is_stated: true,
            value: 2,
            calculated: { kind: 'none' },
            state: null,
        });
    });

    it('withOpenEdits keeps exact same row objects with no open edits and after Undo back to the read build, and applies state/change/clear table rules', () => {
        const ready_base = applyEdits(
            setup.base,
            setEntityAdditions([setup.drill], { ore: itemRef('iron-ore') }),
            setBeltAdditions(setup.belt, { lane_1: { item: itemRef('iron-plate'), sharing: 'shared' }, lane_2: { item: null, sharing: 'shared' } }),
            setBeltAdditions(setup.front_belt, { lane_1: { item: itemRef('iron-plate'), sharing: 'shared' }, lane_2: { item: null, sharing: 'shared' } }),
        );
        const ready_2c: LayoutBuild = { ...ready_base, setpoint: { ...ready_base.setpoint, copies: 2, copy_offset: { x: 0, y: 12 } } };
        const base = readOf(ready_2c);

        // No open edits -> exact same array and row object references
        const same = withOpenEdits(base.entities, base.facts);
        expect(same).toBe(base.entities);
        for (let i = 0; i < base.entities.length; i++) {
            expect(same[i]).toBe(base.entities[i]);
            expect(same[i].row).toBe(base.entities[i].row);
        }

        const base_form = layoutForm(base.build, base.read);
        const buildWith = (open: LayoutBuild, read: LayoutBuildRead, form = read === base.read ? base_form : layoutForm(open, read)) => {
            const facts = factsOf(open, read);
            const raw = editorEntitiesOf(open, form, facts.read_entity_type_of);
            return withOpenEdits(raw, facts);
        };
        const find = (entities: readonly EditorEntity[], num: number) => entities.find(e => e.entity_number === num)!;

        // State -> Change -> Undo back to read build for every entity kind and belt lane field
        type RowCase = {
            label: string;
            entity: number;
            state: LayoutBuild;
            change: LayoutBuild;
            get: (row: NonNullable<EditorEntity['row']>) => unknown;
            stated_val: unknown;
            changed_val: unknown;
        };
        const beltLaneAt = (num: number, physical: 1 | 2) => {
            const b = find(base.entities, num);
            return base.facts.beltOf(b)?.lanes[physical - 1].at ?? physical - 1;
        };
        const lane1_at = beltLaneAt(setup.belt, 1);

        const row_cases: RowCase[] = [
            { label: 'machine crafting_speed', entity: setup.assembler,
                state: applyEdits(base.build, setEntityAdditions([setup.assembler], { crafting_speed: 9.5 })),
                change: applyEdits(base.build, setEntityAdditions([setup.assembler], { crafting_speed: 12 })),
                get: r => (r as { crafting_speed: number }).crafting_speed, stated_val: 9.5, changed_val: 12 },
            { label: 'machine productivity', entity: setup.assembler,
                state: applyEdits(base.build, setEntityAdditions([setup.assembler], { productivity: 40 })),
                change: applyEdits(base.build, setEntityAdditions([setup.assembler], { productivity: 60 })),
                get: r => (r as { productivity: number }).productivity, stated_val: 40, changed_val: 60 },
            { label: 'burner energy_consumption_bonus', entity: setup.burner,
                state: applyEdits(base.build, setEntityAdditions([setup.burner], { energy_consumption_bonus: 50 })),
                change: applyEdits(base.build, setEntityAdditions([setup.burner], { energy_consumption_bonus: 25 })),
                get: r => (r as { energy_consumption_bonus?: number }).energy_consumption_bonus, stated_val: 50, changed_val: 25 },
            { label: 'drill speed_bonus', entity: setup.drill,
                state: applyEdits(base.build, setEntityAdditions([setup.drill], { speed_bonus: 0.5 })),
                change: applyEdits(base.build, setEntityAdditions([setup.drill], { speed_bonus: 1 })),
                get: r => (r as { speed_bonus: number }).speed_bonus, stated_val: 0.5, changed_val: 1 },
            { label: 'drill productivity', entity: setup.drill,
                state: applyEdits(base.build, setEntityAdditions([setup.drill], { productivity: 30 })),
                change: applyEdits(base.build, setEntityAdditions([setup.drill], { productivity: 55 })),
                get: r => (r as { productivity: number }).productivity, stated_val: 30, changed_val: 55 },
            { label: 'inserter override_stack_size', entity: setup.inserter_on_assembler,
                state: applyEdits(base.build, setValues([setup.inserter_on_assembler], { override_stack_size: 2 })),
                change: applyEdits(base.build, setValues([setup.inserter_on_assembler], { override_stack_size: 8 })),
                get: r => (r as { stack_size?: number }).stack_size, stated_val: 2, changed_val: 8 },
            { label: 'inserter front_end_supply', entity: setup.front_inserter,
                state: applyEdits(base.build, setEntityAdditions([setup.front_inserter], { front_end_supply: 'moving' })),
                change: applyEdits(base.build, setEntityAdditions([setup.front_inserter], { front_end_supply: 'drained' })),
                get: r => (r as { source: { front_end_supply?: string } }).source.front_end_supply, stated_val: 'moving', changed_val: 'drained' },
            { label: 'silo crafting_speed', entity: setup.silo,
                state: applyEdits(base.build, setEntityAdditions([setup.silo], { crafting_speed: 3 })),
                change: applyEdits(base.build, setEntityAdditions([setup.silo], { crafting_speed: 5 })),
                get: r => (r as { crafting_speed?: number }).crafting_speed, stated_val: 3, changed_val: 5 },
            { label: 'silo productivity', entity: setup.silo,
                state: applyEdits(base.build, setEntityAdditions([setup.silo], { productivity: 20 })),
                change: applyEdits(base.build, setEntityAdditions([setup.silo], { productivity: 40 })),
                get: r => (r as { productivity?: number }).productivity, stated_val: 20, changed_val: 40 },
            { label: 'silo remove_cargo', entity: setup.silo,
                state: applyEdits(base.build, setEntityAdditions([setup.silo], { remove_cargo: true })),
                change: applyEdits(base.build, setEntityAdditions([setup.silo], { remove_cargo: false })),
                get: r => (r as { remove_cargo?: boolean }).remove_cargo, stated_val: true, changed_val: false },
            { label: 'belt flow_direction', entity: setup.belt,
                state: applyEdits(base.build, setBeltAdditions(setup.belt, { flow_direction: 12 })),
                change: applyEdits(base.build, setBeltAdditions(setup.belt, { flow_direction: 8 })),
                get: r => (r as { flow_direction?: number }).flow_direction, stated_val: 12, changed_val: 8 },
            { label: 'belt lane 1 item', entity: setup.belt,
                state: applyEdits(base.build, setBeltAdditions(setup.belt, { lane_1: { item: itemRef('copper-plate') } })),
                change: applyEdits(base.build, setBeltAdditions(setup.belt, { lane_1: { item: itemRef('steel-plate') } })),
                get: r => (r as { lanes: { ingredient: unknown }[] }).lanes[lane1_at].ingredient, stated_val: itemRef('copper-plate'), changed_val: itemRef('steel-plate') },
            { label: 'belt lane 1 stack_size', entity: setup.belt,
                state: applyEdits(base.build, setBeltAdditions(setup.belt, { lane_1: { stack_size: 2 } })),
                change: applyEdits(base.build, setBeltAdditions(setup.belt, { lane_1: { stack_size: 3 } })),
                get: r => (r as { lanes: { stack_size: number }[] }).lanes[lane1_at].stack_size, stated_val: 2, changed_val: 3 },
            { label: 'belt lane 1 supply_rate', entity: setup.belt,
                state: applyEdits(base.build, setBeltAdditions(setup.belt, { lane_1: { supply_rate: 12 } })),
                change: applyEdits(base.build, setBeltAdditions(setup.belt, { lane_1: { supply_rate: 6 } })),
                get: r => (r as { lanes: { supply_rate?: number }[] }).lanes[lane1_at].supply_rate, stated_val: 12, changed_val: 6 },
            { label: 'belt lane 1 lane_end', entity: setup.belt,
                state: applyEdits(base.build, setBeltAdditions(setup.belt, { lane_1: { lane_end: 'infinite' } })),
                change: applyEdits(base.build, setBeltAdditions(setup.belt, { lane_1: { lane_end: 'unknown' } })),
                get: r => (r as { lanes: { lane_end?: { kind: string } }[] }).lanes[lane1_at].lane_end?.kind, stated_val: 'infinite', changed_val: 'unknown' },
            { label: 'belt lane 1 sharing', entity: setup.belt,
                state: applyEdits(base.build, setBeltAdditions(setup.belt, { lane_1: { sharing: 'per_copy' } })),
                change: applyEdits(base.build, setBeltAdditions(setup.belt, { lane_1: { sharing: 'shared' } })),
                get: r => (r as { lanes: { sharing?: string }[] }).lanes[lane1_at].sharing, stated_val: 'per_copy', changed_val: 'shared' },
            { label: 'belt lane 1 secondary_setpoint', entity: setup.belt,
                state: applyEdits(base.build, setBeltAdditions(setup.belt, { lane_1: { export_rate: 5 } })),
                change: applyEdits(base.build, setBeltAdditions(setup.belt, { lane_1: { export_rate: 9 } })),
                get: r => (r as { lanes: { consumption_per_second?: number }[] }).lanes[lane1_at].consumption_per_second, stated_val: 5, changed_val: 9 },
        ];

        const base_entities = buildWith(base.build, base.read);
        for (const c of row_cases) {
            const orig_row = find(base_entities, c.entity).row;
            expect(orig_row, `${c.label} orig_row`).not.toBeNull();
            // State (read held back)
            const s1 = find(buildWith(c.state, base.read), c.entity).row!;
            expect(c.get(s1), `${c.label} stated`).toEqual(c.stated_val);
            // Change (read still held back on base.read, AND also when read answered the first edit)
            const s2 = find(buildWith(c.change, base.read), c.entity).row!;
            expect(c.get(s2), `${c.label} changed (vs base read)`).toEqual(c.changed_val);
            const first_read = engine.readLayoutBuild(c.state, factorio_data);
            if (first_read.kind === 'read') {
                const s2_older = find(buildWith(c.change, first_read), c.entity).row!;
                expect(c.get(s2_older), `${c.label} changed (vs older edit read)`).toEqual(c.changed_val);
            }
            // Undo back to read build -> exact same raw row object
            const undone = find(buildWith(base.build, base.read), c.entity).row!;
            expect(undone, `${c.label} undone`).toBe(orig_row);
        }
    });
});
