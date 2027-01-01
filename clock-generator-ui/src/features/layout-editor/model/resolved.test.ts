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
import { withBurnerFuels } from '@/worker/burnerFuels';
import type { CraftingMachineData } from '@/worker/types';
import { editorEntitiesOf, type EditorEntity } from './entities';
import { slotCounts } from '@/utils/containerSlotFilters';
import { shownBeltOf, shownChestOf, shownDrillOf, shownInserterOf, shownMachineOf } from './entityShown';
import { chooseSectionEdit, factsOf, type BuildFacts } from './facts';
import { calculatedValueOf, calculatedValueOr, entityRowOf, inserterFiltersOriginOf, resolvedFieldOf, type ResolvedEntityField, type ResolvedFieldValue, type ResolvedLaneField } from './resolved';
import { overridesOf } from './overrides';
import { stateEdit } from './statements';

const factorio_data = JSON.parse(dataJson) as FactorioData;
const crafting_machines: CraftingMachineData = {
    machines: withBurnerFuels(Object.values(factorio_data.crafting_machine), factorio_data.item_prototype),
    recipeCategories: Object.fromEntries(Object.values(factorio_data.recipe).map(recipe => [recipe.name, recipe.categories])),
};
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

    it('entityRowOf returns unedited read rows, uses held-back/whole fallbacks, and drops stale types', () => {
        const base = readOf(setup.base);
        for (const entity of base.entities) {
            if (entity.row !== null) {
                expect(entityRowOf(entity, base.facts)).toBe(entity.row);
            }
        }
        const base_form = layoutForm(base.build, base.read);
        const base_entities = editorEntitiesOf(base.build, base_form, base.facts.read_entity_type_of);
        const edited = applyEdits(base.build, setEntityAdditions([setup.assembler], { crafting_speed: 9.5 }));
        const pending_entities = editorEntitiesOf(edited, base_form, base.facts.read_entity_type_of);
        const pending_assembler = pending_entities.find(e => e.entity_number === setup.assembler)!;
        const base_assembler = base_entities.find(e => e.entity_number === setup.assembler)!;
        // Row stays the last complete read while settings see the live statement.
        expect(entityRowOf(pending_assembler, base.facts)).toBe(base_assembler.row);
        expect(resolvedFieldOf(pending_assembler, base.facts, 'crafting_speed')).toMatchObject({
            value: 9.5,
            is_stated: true,
            calculated: { kind: 'calculated', value: (base_assembler.row as { crafting_speed: number }).crafting_speed },
        });
    });

    it('inserterFiltersOriginOf reads origin from entity.stated even when row.filters is auto-populated', () => {
        const iron = itemRef('iron-plate');
        const copper = itemRef('copper-plate');
        const base = {
            key: 'entity:1', label: 'Inserter 1', id: 1, kind: 'inserter', prototype: 'stack-inserter',
            placed: { entity_number: 1, name: 'stack-inserter', position: { x: 0.5, y: 0.5 } },
            row: { id: 1, _uuid: 'u1', source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, filters: [iron] },
            stated: {},
        } as unknown as Extract<EditorEntity, { kind: 'inserter' }>;

        expect(inserterFiltersOriginOf(base, base.row, [iron])).toEqual({ items: [iron], origin: 'automatic', label: 'Automatic', empty_label: 'Automatic · No items inferred' });
        expect(inserterFiltersOriginOf(base, base.row, [])).toEqual({ items: [iron], origin: 'automatic', label: 'Automatic', empty_label: 'Automatic · No items inferred' });

        const with_filter = { ...base, stated: { filters: [copper] } } as typeof base;
        expect(inserterFiltersOriginOf(with_filter, base.row, [iron])).toEqual({ items: [copper], origin: 'set', label: 'Set', empty_label: 'Set' });

        const with_block = { ...base, stated: { filters: [copper], filter_mode: 'blacklist' as const } } as typeof base;
        expect(inserterFiltersOriginOf(with_block, base.row, [iron, copper])).toEqual({ items: [iron], origin: 'blacklist', label: 'Block list', empty_label: 'None (Block list)' });
        // blocking the sole available item leaves items empty while keeping the Block list origin visible
        expect(inserterFiltersOriginOf(with_block, base.row, [copper])).toEqual({ items: [], origin: 'blacklist', label: 'Block list', empty_label: 'None (Block list)' });

        expect(inserterFiltersOriginOf(base, base.row, [iron])).toEqual({ items: [iron], origin: 'automatic', label: 'Automatic', empty_label: 'Automatic · No items inferred' });
    });

    it.each([
        ['inserter filters (allow list)', 'in', 'set'],
        ['inserter filters (allow list)', 'left-out', 'set'],
        ['inserter filters (block list)', 'in', 'blacklist'],
        ['inserter filters (block list)', 'left-out', 'blacklist'],
        ['inserter filters (cleared)', 'in', 'set-empty'],
        ['inserter filters (cleared)', 'left-out', 'set-empty'],
        ['inserter filters (automatic)', 'in', 'automatic'],
        ['inserter filters (automatic)', 'left-out', 'automatic'],
        ['inserter override_stack_size', 'in', 'stated'],
        ['inserter override_stack_size', 'left-out', 'stated'],
        ['inserter front_end_supply', 'in', 'stated'],
        ['inserter front_end_supply', 'left-out', 'stated'],
        ['inserter enable_control', 'in', 'stated'],
        ['inserter enable_control', 'left-out', 'stated'],
        ['machine crafting_speed', 'in', 'stated'],
        ['machine crafting_speed', 'left-out', 'stated'],
        ['machine productivity', 'in', 'stated'],
        ['machine productivity', 'left-out', 'stated'],
        ['machine fuel', 'in', 'stated'],
        ['machine fuel', 'left-out', 'stated'],
        ['machine energy_consumption_bonus', 'in', 'stated'],
        ['machine energy_consumption_bonus', 'left-out', 'stated'],
        ['drill ore', 'in', 'stated'],
        ['drill ore', 'left-out', 'stated'],
        ['drill speed_bonus', 'in', 'stated'],
        ['drill speed_bonus', 'left-out', 'stated'],
        ['drill productivity', 'in', 'stated'],
        ['drill productivity', 'left-out', 'stated'],
        ['belt flow_direction', 'in', 'stated'],
        ['belt flow_direction', 'left-out', 'stated'],
        ['belt lane item', 'in', 'stated'],
        ['belt lane item', 'left-out', 'stated'],
        ['belt lane stack_size', 'in', 'stated'],
        ['belt lane stack_size', 'left-out', 'stated'],
        ['rocket-silo crafting_speed', 'in', 'stated'],
        ['rocket-silo crafting_speed', 'left-out', 'stated'],
    ] as const)('reports origin from the entity whether in the clock or left out: %s (%s)', (setting, presence, expected) => {
        const iron = itemRef('iron-plate');
        const coal = itemRef('coal');
        const ore = itemRef('iron-ore');
        const empty_facts = {
            stated_map: new Map(),
            belt_line_of: new Map(),
            inserter_hands: new Map(),
            read_entity_type_of: new Map(),
            whole_rows: null,
            whole_row_index: null,
            held_back_rows: null,
            held_back_belts: new Map(),
            beltOf: () => ({
                line: 1, tiles: [1],
                flow_direction: [{ value: 4 as const, tiles: [1] }],
                lanes: [
                    { lane: 1 as const, at: 0 as const, stated: { item: [{ value: iron, tiles: [1] }], stack_size: [{ value: 2, tiles: [1] }] } },
                    { lane: 2 as const, at: 1 as const, stated: {} },
                ] as const,
            }),
        };
        const withRow = <T extends Record<string, unknown>>(row: T): T | null => presence === 'in' ? row : null;

        if (setting.startsWith('inserter filters')) {
            const stated = expected === 'set' ? { filters: [iron] }
                : expected === 'blacklist' ? { filters: [iron], filter_mode: 'blacklist' as const }
                    : expected === 'set-empty' ? { filters: [] }
                        : {};
            const row = withRow({ id: 1, _uuid: 'u1', source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, filters: [iron] });
            const entity = {
                key: 'entity:1', label: 'Inserter 1', id: 1, kind: 'inserter', prototype: 'stack-inserter',
                placed: { entity_number: 1, name: 'stack-inserter', position: { x: 0.5, y: 0.5 } },
                row, stated,
            } as unknown as Extract<EditorEntity, { kind: 'inserter' }>;
            const origin = inserterFiltersOriginOf(entity, entity.row, presence === 'in' ? [iron] : []);
            expect(origin.origin).toBe(expected);
            if (expected === 'blacklist') expect(origin.empty_label).toBe('None (Block list)');
            if (expected === 'set-empty') expect(origin.empty_label).toBe('No filter (set by hand)');
            if (expected === 'automatic') expect(origin.empty_label).toBe('Automatic · No items inferred');
            return;
        }
        if (setting.startsWith('inserter ')) {
            const field = setting.slice('inserter '.length) as 'override_stack_size' | 'front_end_supply' | 'enable_control';
            const value = field === 'override_stack_size' ? 4 : field === 'front_end_supply' ? 'continuous' : { mode: 'always' as const };
            const entity = {
                key: 'entity:1', label: 'Inserter 1', id: 1, kind: 'inserter', prototype: 'stack-inserter',
                placed: { entity_number: 1, name: 'stack-inserter', position: { x: 0.5, y: 0.5 } },
                row: withRow({ id: 1, _uuid: 'u1', source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 }, stack_size: 4 }),
                stated: { [field]: value },
            } as unknown as EditorEntity;
            expect(resolvedFieldOf(entity, empty_facts, field)).toMatchObject({ is_stated: true, value });
            return;
        }
        if (setting.startsWith('machine ')) {
            const field = setting.slice('machine '.length) as 'crafting_speed' | 'productivity' | 'fuel' | 'energy_consumption_bonus';
            const value = field === 'crafting_speed' ? 5 : field === 'productivity' ? 40 : field === 'fuel' ? coal : 25;
            const entity = {
                key: 'entity:2', label: 'Machine 1', id: 1, kind: 'machine', prototype: 'stone-furnace',
                placed: { entity_number: 2, name: 'stone-furnace', position: { x: 0.5, y: 0.5 } },
                row: withRow({ id: 1, _uuid: 'u2', prototype: 'stone-furnace', recipe: { name: 'iron-plate', quality: 'normal' }, crafting_speed: 5, productivity: 40, fuel: coal, energy_consumption_bonus: 25 }),
                stated: { [field]: value },
            } as unknown as EditorEntity;
            expect(resolvedFieldOf(entity, empty_facts, field)).toMatchObject({ is_stated: true, value });
            return;
        }
        if (setting.startsWith('drill ')) {
            const field = setting.slice('drill '.length) as 'ore' | 'speed_bonus' | 'productivity';
            const value = field === 'ore' ? ore : field === 'speed_bonus' ? 1.5 : 50;
            const entity = {
                key: 'entity:3', label: 'Drill 1', id: 1, kind: 'drill', prototype: 'electric-mining-drill',
                placed: { entity_number: 3, name: 'electric-mining-drill', position: { x: 0.5, y: 0.5 } },
                row: withRow({ id: 1, _uuid: 'u3', mined_item_name: ore, speed_bonus: 1.5, productivity: 50 }),
                stated: { [field]: value },
            } as unknown as EditorEntity;
            expect(resolvedFieldOf(entity, empty_facts, field)).toMatchObject({ is_stated: true, value });
            return;
        }
        if (setting.startsWith('belt ')) {
            const entity = {
                key: 'entity:4', label: 'Belt 1', id: 1, kind: 'belt', prototype: 'turbo-transport-belt',
                placed: { entity_number: 4, name: 'turbo-transport-belt', position: { x: 0.5, y: 0.5 } },
                row: withRow({ id: 1, _uuid: 'u4', flow_direction: 4, lanes: [{ ingredient: iron, stack_size: 2 }, { ingredient: null, stack_size: 1 }] }),
                stated: {},
            } as unknown as EditorEntity;
            if (setting === 'belt flow_direction') expect(resolvedFieldOf(entity, empty_facts, 'flow_direction')).toMatchObject({ is_stated: true, value: 4 });
            else if (setting === 'belt lane item') expect(resolvedFieldOf(entity, empty_facts, 'item', 1)).toMatchObject({ is_stated: true, value: iron });
            else expect(resolvedFieldOf(entity, empty_facts, 'stack_size', 1)).toMatchObject({ is_stated: true, value: 2 });
            return;
        }
        const silo = {
            key: 'entity:5', label: 'Rocket silo 1', id: 1, kind: 'chest', prototype: 'rocket-silo',
            placed: { entity_number: 5, name: 'rocket-silo', position: { x: 0.5, y: 0.5 } },
            row: withRow({ id: 1, _uuid: 'u5', type: 'rocket-silo', crafting_speed: 3 }),
            stated: { crafting_speed: 3 },
        } as unknown as EditorEntity;
        expect(resolvedFieldOf(silo, empty_facts, 'crafting_speed')).toMatchObject({ is_stated: true, value: 3 });
    });

    it('entityShown helpers always prefer user-stated values over a stale read row (while reading or after a failed read)', () => {
        const empty_facts: BuildFacts = {
            ...factsOf(emptyLayoutForm(inputs.research)._layout!.build, null),
            read_state: 'failed',
        };
        const drill = {
            kind: 'drill', entity_number: 1, key: 'entity:1', id: 1, label: 'Drill 1',
            prototype: 'electric-mining-drill', quality: 'normal',
            placed: { entity_number: 1, name: 'electric-mining-drill', position: { x: 0, y: 0 } },
            stated: { ore: itemRef('copper-ore'), speed_bonus: 5, productivity: 40, enable_control: { mode: EnableControlMode.ALWAYS } },
            row: { id: 1, _uuid: 'd1', prototype: 'electric-mining-drill', mined_item_name: itemRef('iron-ore'), speed_bonus: 1, productivity: 10, target: { type: 'chest', id: 1 } },
        } as unknown as Extract<EditorEntity, { kind: 'drill' }>;
        const shown_drill = shownDrillOf(drill, empty_facts);
        expect(shown_drill.ore).toEqual(itemRef('copper-ore'));
        expect(shown_drill.speed_bonus).toBe(5);
        expect(shown_drill.productivity).toBe(40);
        expect(shown_drill.enabled_text).toBe('Always on');

        const machine = {
            kind: 'machine', entity_number: 2, key: 'entity:2', id: 1, label: 'Machine 1',
            prototype: 'assembling-machine-3', quality: 'normal',
            placed: { entity_number: 2, name: 'assembling-machine-3', position: { x: 5, y: 0 } },
            stated: { crafting_speed: 8.5, productivity: 35, energy_consumption_bonus: -20 },
            row: { id: 1, _uuid: 'm1', prototype: 'assembling-machine-3', quality: 'normal', recipe: null, crafting_speed: 1.25, productivity: 0, energy_consumption_bonus: 0 },
        } as unknown as Extract<EditorEntity, { kind: 'machine' }>;
        const shown_machine = shownMachineOf(machine, empty_facts, { machines: [], fuels: [] } as never);
        expect(shown_machine.speed).toBe(8.5);
        expect(shown_machine.productivity).toBe(35);
        expect(shown_machine.energy).toBe(-20);

        const inserter = {
            kind: 'inserter', entity_number: 3, key: 'entity:3', id: 1, label: 'Inserter 1',
            prototype: 'stack-inserter', quality: 'normal',
            placed: { entity_number: 3, name: 'stack-inserter', position: { x: 10, y: 0 } },
            stated: { enable_control: { mode: EnableControlMode.ALWAYS } },
            row: { id: 1, _uuid: 'i1', prototype: 'stack-inserter', source: { type: 'chest', id: 1 }, sink: { type: 'machine', id: 1 } },
        } as unknown as Extract<EditorEntity, { kind: 'inserter' }>;
        const shown_inserter = shownInserterOf(inserter, [inserter], empty_facts, () => null, { machines: [], fuels: [] } as never);
        expect(shown_inserter.enabled_text).toBe('Always on');
        expect(shown_inserter.enable_control).toEqual({ mode: EnableControlMode.ALWAYS });
        // Resetting enable_control to Automatic while read is held back updates enable_control and enabled_text immediately
        const reset_inserter = {
            ...inserter,
            stated: {},
            row: { ...inserter.row!, overrides: { enable_control: { mode: EnableControlMode.ALWAYS } } },
        } as unknown as Extract<EditorEntity, { kind: 'inserter' }>;
        const reset_facts: BuildFacts = {
            ...empty_facts,
            stated_map: new Map([['entity:3:enable_control', { entity_number: 3, field: 'enable_control', value: { mode: EnableControlMode.ALWAYS }, state: 'used' as const, calculated: { kind: 'calculated' as const, value: null } } as unknown as BuildFacts['stated_map'] extends ReadonlyMap<string, infer V> ? V : never]]),
        };
        const shown_reset_inserter = shownInserterOf(reset_inserter, [reset_inserter], reset_facts, () => null, { machines: [], fuels: [] } as never);
        expect(shown_reset_inserter.enable_control).toBeUndefined();
        expect(shown_reset_inserter.enabled_text).toBe('Automatic');

        // Inserter hand size in shownInserterOf uses resolvedFieldOf (settledValueOf), never above capacity,
        // and falls back to readHandOf only when nothing is calculated.
        const handEntry = (value: number, calculated: { kind: 'calculated'; value: number } | { kind: 'none' }) => ({
            entity_number: 3, field: 'override_stack_size', value, state: 'used' as const, calculated,
        }) as unknown as BuildFacts['stated_map'] extends ReadonlyMap<string, infer V> ? V : never;
        const hand_facts: BuildFacts = {
            ...empty_facts,
            stated_map: new Map([['entity:3:override_stack_size', handEntry(4, { kind: 'calculated', value: 16 })]]),
        };
        const row_with_hand = { ...inserter.row!, stack_size: 4 };
        expect(shownInserterOf({ ...inserter, stated: {}, row: row_with_hand }, [inserter], hand_facts, () => null, { machines: [], fuels: [] } as never).hand).toBe(16);
        expect(shownInserterOf({ ...inserter, stated: { override_stack_size: 3 }, row: row_with_hand }, [inserter], hand_facts, () => null, { machines: [], fuels: [] } as never).hand).toBe(3);
        expect(shownInserterOf({ ...inserter, stated: { override_stack_size: 20 }, row: row_with_hand }, [inserter], hand_facts, () => null, { machines: [], fuels: [] } as never).hand).toBe(16);
        expect(shownInserterOf({ ...inserter, stated: { override_stack_size: 0 }, row: row_with_hand }, [inserter], hand_facts, () => null, { machines: [], fuels: [] } as never).hand).toBe(16);
        // When nothing is calculated yet (ground inserter with unknown type capacity), clearing falls back to readHandOf.
        const uncalculated_facts: BuildFacts = {
            ...empty_facts,
            stated_map: new Map([['entity:3:override_stack_size', handEntry(4, { kind: 'none' })]]),
        };
        const ground_inserter = { ...inserter, stated: {}, row: null };
        expect(shownInserterOf(ground_inserter, [ground_inserter], uncalculated_facts, () => null, { machines: [], fuels: [] } as never).hand).toBe(4);
        // Stale read type shows null hand size.
        const stale_hand_facts: BuildFacts = {
            ...hand_facts,
            read_entity_type_of: new Map([[3, 'fast-inserter']]),
        };
        expect(shownInserterOf({ ...inserter, stated: {}, row: row_with_hand }, [inserter], stale_hand_facts, () => null, { machines: [], fuels: [] } as never).hand).toBeNull();

        const belt_facts: BuildFacts = {
            ...empty_facts,
            beltOf: () => ({
                line: 4,
                tiles: [4],
                flow_direction: [],
                lanes: [
                    { lane: 1 as const, at: 0, stated: { item: [{ value: null, tiles: [4] }], stack_size: [{ value: 2, tiles: [4] }] } },
                    { lane: 2 as const, at: 1, stated: { item: [{ value: itemRef('copper-plate'), tiles: [4] }] } },
                ],
            }),
        };
        const belt = {
            kind: 'belt', entity_number: 4, key: 'entity:4', id: 1, label: 'Belt 1',
            prototype: 'turbo-transport-belt', quality: 'normal',
            placed: { entity_number: 4, name: 'turbo-transport-belt', position: { x: 15, y: 0 } },
            stated: {},
            row: {
                id: 1, _uuid: 'b1', type: 'turbo-transport-belt',
                lanes: [
                    { ingredient: itemRef('iron-plate'), stack_size: 4 },
                    { ingredient: itemRef('iron-ore'), stack_size: 4 },
                ],
            },
        } as unknown as Extract<EditorEntity, { kind: 'belt' }>;
        const shown_belt = shownBeltOf(belt, belt_facts);
        expect(shown_belt.lanes[0].item).toBeNull();
        expect(shown_belt.lanes[0].stack_size).toBe(2);
        expect(shown_belt.lanes[1].item).toEqual(itemRef('copper-plate'));

        // Cleared infinity chest filter does not fall back to stale row.item_filter
        const cleared_build = emptyLayoutForm(inputs.research)._layout!.build;
        const chest = {
            kind: 'chest', entity_number: 5, key: 'entity:5', id: 1, label: 'Chest 1',
            prototype: 'infinity-chest', quality: 'normal',
            placed: { entity_number: 5, name: 'infinity-chest', position: { x: 20, y: 0 } },
            stated: {},
            row: { id: 1, _uuid: 'c1', type: 'infinity-chest', item_filter: [{ item_name: itemRef('iron-plate'), request_count: 100 }], remove_unfiltered_items: false },
        } as unknown as Extract<EditorEntity, { kind: 'chest' }>;
        const shown_chest = shownChestOf(chest, cleared_build, empty_facts);
        expect(shown_chest.named_items).toEqual([]);
        expect(shown_chest.details_lists[0].lines).toEqual([]);

        // Cargo wagon: adding 25 iron ore updates container_summary and details; clearing last slot filter does not revive stale row.slot_filters
        const wagon_build = {
            ...cleared_build,
            entities: [{ entity_number: 6, kind: 'chest' as const, prototype: 'cargo-wagon', position: { x: 25, y: 0 }, inventory: { filters: [] } }],
        };
        const wagon = {
            kind: 'chest', entity_number: 6, key: 'entity:6', id: 2, label: 'Chest 2',
            prototype: 'cargo-wagon', quality: 'normal',
            placed: { entity_number: 6, name: 'cargo-wagon', position: { x: 25, y: 0 } },
            stated: { contents: [{ slot: 1, item: itemRef('iron-ore'), count: 25 }] },
            row: {
                id: 2, _uuid: 'c2', type: 'cargo-wagon', quality: 'normal',
                slot_filters: [{ slot: 1, item: itemRef('copper-plate') }],
                contents: [],
            },
        } as unknown as Extract<EditorEntity, { kind: 'chest' }>;
        const shown_wagon = shownChestOf(wagon, wagon_build, empty_facts);
        expect(shown_wagon.details_lists.find(list => list.name === 'Slot filters')?.lines).toEqual([]);
        expect(shown_wagon.details_lists.find(list => list.name === 'Starts with')?.lines).toEqual([{ item: itemRef('iron-ore'), text: '25 in slot 1' }]);
        expect(shown_wagon.container_summary?.contents).toEqual([{ slot: 1, item: itemRef('iron-ore'), count: 25 }]);
        expect(shown_wagon.container_summary && 'slot_filters' in shown_wagon.container_summary ? shown_wagon.container_summary.slot_filters : null).toEqual([]);

        // Legendary wagon with slot_limit 10 and saved filter in slot 12: effective summary counts 0 filtered and 90 blocked, while details keeps the saved filter
        const bar_wagon_build = {
            ...cleared_build,
            entities: [{ entity_number: 7, kind: 'chest' as const, prototype: 'cargo-wagon', quality: 'legendary' as const, position: { x: 30, y: 0 }, inventory: { bar: 10, filters: [{ index: 12, name: 'iron-ore', quality: 'normal', comparator: '=' }] } }],
        };
        const bar_wagon = {
            kind: 'chest', entity_number: 7, key: 'entity:7', id: 3, label: 'Chest 3',
            prototype: 'cargo-wagon', quality: 'legendary',
            placed: { entity_number: 7, name: 'cargo-wagon', quality: 'legendary', position: { x: 30, y: 0 } },
            stated: { slot_limit: 10, slot_filters: [{ slot: 12, item: itemRef('iron-ore') }] },
            row: { id: 3, _uuid: 'c3', type: 'cargo-wagon', quality: 'legendary', slot_filters: [], contents: [] },
        } as unknown as Extract<EditorEntity, { kind: 'chest' }>;
        const shown_bar_wagon = shownChestOf(bar_wagon, bar_wagon_build, empty_facts);
        const bar_filters = shown_bar_wagon.container_summary && 'slot_filters' in shown_bar_wagon.container_summary ? shown_bar_wagon.container_summary.slot_filters ?? [] : [];
        expect(slotCounts(bar_filters, 100)).toEqual({ filtered: 0, blocked: 90, free: 10 });
        expect(shown_bar_wagon.details_lists.find(list => list.name === 'Slot filters')?.lines).toEqual([{ item: itemRef('iron-ore'), text: 'slot 12' }]);
    });

    it('does not revive a stale row flow_direction when a belt direction is cleared while the read runs or fails', () => {
        // Output belt fed by an inserter with no pickup inserters has calculated flow_direction null.
        const with_output_belt = applyEdits(
            emptyBuild(),
            placeEntities([
                at('infinity-chest', 0.5, 4.5),
                at('stack-inserter', 0.5, 3.5, { direction: 8 }),
                at('assembling-machine-3', 0.5, 1.5, { recipe: 'iron-gear-wheel' }),
                at('stack-inserter', 0.5, -0.5, { direction: 8 }),
                at('turbo-transport-belt', 0.5, -1.5, { direction: 4 }),
            ]),
        );
        const inf = with_output_belt.entities.find(e => e.prototype === 'infinity-chest')!.entity_number;
        const output_belt = with_output_belt.entities.find(e => e.prototype === 'turbo-transport-belt')!.entity_number;
        const base = {
            ...applyEdits(
                with_output_belt,
                setValues([inf], {
                    infinity_settings: { filters: [{ name: 'iron-plate', count: 100, mode: 'exactly', index: 1 }], remove_unfiltered_items: false },
                }),
            ),
            setpoint: { ...with_output_belt.setpoint, item: itemRef('iron-gear-wheel') },
        };

        const stated = readOf(applyEdits(base, setBeltAdditions(output_belt, { flow_direction: 12 })));
        const stated_belt = stated.entities.find((e): e is Extract<EditorEntity, { kind: 'belt' }> => e.entity_number === output_belt && e.kind === 'belt')!;
        expect(stated_belt.row?.flow_direction).toBe(12);
        expect(resolvedFieldOf(stated_belt, stated.facts, 'flow_direction')).toEqual({
            value: 12,
            calculated: { kind: 'calculated', value: null },
            is_stated: true,
            state: 'used',
        });
        expect(shownBeltOf(stated_belt, stated.facts).flow_direction).toBe(12);

        // Clear flow_direction while the build still holds the previous read (read running or failed).
        const cleared_build = applyEdits(stated.build, setBeltAdditions(output_belt, { flow_direction: undefined }));
        const pending_form = layoutForm(cleared_build, stated.read);
        const pending_entities = editorEntitiesOf(cleared_build, pending_form, stated.facts.read_entity_type_of);
        const pending_facts = factsOf(cleared_build, stated.read);
        const pending_belt = pending_entities.find((e): e is Extract<EditorEntity, { kind: 'belt' }> => e.entity_number === output_belt && e.kind === 'belt')!;
        expect(pending_belt.row?.flow_direction).toBe(12);

        const shown_reading = shownBeltOf(pending_belt, { ...pending_facts, read_state: 'reading' });
        expect(shown_reading.flow_field).toEqual({
            value: null,
            calculated: { kind: 'calculated', value: null },
            is_stated: false,
            state: null,
        });
        expect(shown_reading.flow_direction).toBeNull();
        expect(shownBeltOf(pending_belt, { ...pending_facts, read_state: 'failed' }).flow_direction).toBeNull();

        const after_read = readOf(cleared_build);
        const after_belt = after_read.entities.find((e): e is Extract<EditorEntity, { kind: 'belt' }> => e.entity_number === output_belt && e.kind === 'belt')!;
        expect(shownBeltOf(after_belt, after_read.facts).flow_direction).toBeNull();

        // Stale type drops the direction even when the previous read had one
        const stale_belt_build = applyEdits(stated.build, stateEdit([output_belt], { prototype: 'express-transport-belt' }));
        const stale_belt_form = layoutForm(stale_belt_build, stated.read);
        const stale_belt_entities = editorEntitiesOf(stale_belt_build, stale_belt_form, stated.facts.read_entity_type_of);
        const stale_belt = stale_belt_entities.find((e): e is Extract<EditorEntity, { kind: 'belt' }> => e.entity_number === output_belt && e.kind === 'belt')!;
        expect(shownBeltOf(stale_belt, factsOf(stale_belt_build, stated.read)).flow_direction).toBeNull();
    });

    it('preserves the row direction when joined belt tiles state conflicting directions', () => {
        const separate = applyEdits(
            emptyBuild(),
            placeEntities([
                at('turbo-transport-belt', 20.5, 1.5, { direction: 4 }),
                at('turbo-transport-belt', 22.5, 1.5, { direction: 4 }),
                at('stack-inserter', 23.5, 1.5, { direction: 12 }),
                at('steel-chest', 24.5, 1.5),
            ]),
        );
        const first_belt = separate.entities.find(e => e.prototype === 'turbo-transport-belt' && e.position.x === 20.5)!.entity_number;
        const second_belt = separate.entities.find(e => e.prototype === 'turbo-transport-belt' && e.position.x === 22.5)!.entity_number;
        const joined = applyEdits(
            separate,
            setBeltAdditions(first_belt, { flow_direction: 8, lane_1: { item: itemRef('iron-plate') }, lane_2: { item: null } }),
            setBeltAdditions(second_belt, { flow_direction: 12 }),
            placeEntities([at('turbo-transport-belt', 21.5, 1.5, { direction: 4 })]),
        );
        const state = readOf(joined);
        const belt = state.entities.find((e): e is Extract<EditorEntity, { kind: 'belt' }> => e.entity_number === first_belt && e.kind === 'belt')!;
        expect(belt.row?.flow_direction).toBe(4);
        expect(resolvedFieldOf(belt, state.facts, 'flow_direction')).toEqual({
            value: null,
            calculated: { kind: 'none' },
            is_stated: true,
            state: 'waiting',
        });
        expect(shownBeltOf(belt, state.facts).flow_direction).toBe(4);
    });

    it('clears a drill ore across pending, failed, and completed reads and respects a calculated empty ore', () => {
        const unstated = readOf(held_drill_build);
        const unstated_drill = unstated.entities.find((e): e is Extract<EditorEntity, { kind: 'drill' }> => e.entity_number === held_drill_num && e.kind === 'drill')!;
        expect(shownDrillOf(unstated_drill, unstated.facts).ore).toBeNull();

        const stated = readOf(applyEdits(held_drill_build, setEntityAdditions([held_drill_num], { ore: itemRef('stone') })));
        const stated_drill = stated.entities.find((e): e is Extract<EditorEntity, { kind: 'drill' }> => e.entity_number === held_drill_num && e.kind === 'drill')!;
        expect(shownDrillOf(stated_drill, stated.facts).ore).toEqual(itemRef('stone'));
        expect(resolvedFieldOf(stated_drill, stated.facts, 'ore').calculated).toEqual({ kind: 'none' });

        // Flow-derived ore has calculated: none in read.stated, so clearing while reading/failed keeps the last row until the next read finishes.
        const cleared_build = applyEdits(stated.build, setEntityAdditions([held_drill_num], { ore: undefined }));
        const pending_form = layoutForm(cleared_build, stated.read);
        const pending_entities = editorEntitiesOf(cleared_build, pending_form, stated.facts.read_entity_type_of);
        const pending_facts = factsOf(cleared_build, stated.read);
        const pending_drill = pending_entities.find((e): e is Extract<EditorEntity, { kind: 'drill' }> => e.entity_number === held_drill_num && e.kind === 'drill')!;
        expect(shownDrillOf(pending_drill, { ...pending_facts, read_state: 'reading' }).ore).toEqual(itemRef('stone'));
        expect(shownDrillOf(pending_drill, { ...pending_facts, read_state: 'failed' }).ore).toEqual(itemRef('stone'));

        // If calculated were explicitly empty ({ kind: 'calculated', value: null }), shownDrillOf does not revive row.mined_item_name.
        const calc_empty_map = new Map(pending_facts.stated_map);
        calc_empty_map.set(`entity:${held_drill_num}:ore`, {
            entity_number: held_drill_num,
            field: 'ore',
            value: itemRef('stone'),
            state: 'used',
            calculated: { kind: 'calculated', value: null },
        });
        expect(shownDrillOf(pending_drill, { ...pending_facts, stated_map: calc_empty_map }).ore).toBeNull();

        const after_read = readOf(cleared_build);
        const after_drill = after_read.entities.find((e): e is Extract<EditorEntity, { kind: 'drill' }> => e.entity_number === held_drill_num && e.kind === 'drill')!;
        expect(shownDrillOf(after_drill, after_read.facts).ore).toBeNull();

        const stale_build = applyEdits(stated.build, stateEdit([held_drill_num], { prototype: 'electric-mining-drill' }));
        const stale_form = layoutForm(stale_build, stated.read);
        const stale_entities = editorEntitiesOf(stale_build, stale_form, stated.facts.read_entity_type_of);
        const stale_drill = stale_entities.find((e): e is Extract<EditorEntity, { kind: 'drill' }> => e.entity_number === held_drill_num && e.kind === 'drill')!;
        expect(shownDrillOf(stale_drill, factsOf(stale_build, stated.read)).stale_type).toBe(true);
        expect(shownDrillOf(stale_drill, factsOf(stale_build, stated.read)).ore).toBeNull();
    });

    it('uses one settled-value rule for rocket silo, machine, drill, inserter, and belt lane fields across read states', () => {
        const pendingOf = (edited: LayoutBuild, prev: ReturnType<typeof readOf>) => {
            const form = layoutForm(edited, prev.read);
            return {
                entities: editorEntitiesOf(edited, form, prev.facts.read_entity_type_of),
                facts: factsOf(edited, prev.read),
            };
        };

        // --- Rocket silo: speed, productivity, remove_cargo ---
        const no_silo_research_base: LayoutBuild = {
            ...ready_base,
            research: {
                ...ready_base.research,
                bonuses: { ...ready_base.research.bonuses, recipes: {} },
            },
        };
        const silo_base = readOf(no_silo_research_base);
        const silo_unstated = silo_base.entities.find((e): e is Extract<EditorEntity, { kind: 'chest' }> => e.entity_number === setup.silo && e.kind === 'chest')!;
        const shown_silo_base = shownChestOf(silo_unstated, silo_base.build, silo_base.facts);
        expect(shown_silo_base.speed_value).toBe(1);
        expect(shown_silo_base.productivity_value).toBe(0);
        expect(shown_silo_base.container_summary && 'remove_cargo' in shown_silo_base.container_summary ? shown_silo_base.container_summary.remove_cargo : null).toBe(false);

        const silo_stated_read = readOf(applyEdits(no_silo_research_base, setEntityAdditions([setup.silo], { crafting_speed: 3, productivity: 20, remove_cargo: true })));
        const silo_cleared_build = applyEdits(silo_stated_read.build, setEntityAdditions([setup.silo], { crafting_speed: undefined, productivity: undefined, remove_cargo: undefined }));
        const silo_pending = pendingOf(silo_cleared_build, silo_stated_read);
        const silo_pending_ent = silo_pending.entities.find((e): e is Extract<EditorEntity, { kind: 'chest' }> => e.entity_number === setup.silo && e.kind === 'chest')!;
        const shown_silo_pending = shownChestOf(silo_pending_ent, silo_cleared_build, { ...silo_pending.facts, read_state: 'reading' });
        expect(shown_silo_pending.speed_value).toBe(1);
        expect(shown_silo_pending.productivity_value).toBe(0);
        expect(shown_silo_pending.container_summary && 'crafting_speed' in shown_silo_pending.container_summary ? shown_silo_pending.container_summary.crafting_speed : null).toBe(1);
        expect(shown_silo_pending.container_summary && 'productivity' in shown_silo_pending.container_summary ? shown_silo_pending.container_summary.productivity : null).toBe(0);
        expect(shown_silo_pending.container_summary && 'remove_cargo' in shown_silo_pending.container_summary ? shown_silo_pending.container_summary.remove_cargo : null).toBe(false);
        expect(shownChestOf(silo_pending_ent, silo_cleared_build, { ...silo_pending.facts, read_state: 'failed' }).speed_value).toBe(1);

        // When rocket silo speed/productivity has calculated: { kind: 'calculated', value: null }, speed_value, productivity_value, and container_summary fall back to silo defaults (1 and 0) rather than reviving stale row overrides (3 and 20).
        const silo_null_map = new Map(silo_pending.facts.stated_map);
        silo_null_map.set(`entity:${setup.silo}:crafting_speed`, {
            entity_number: setup.silo, field: 'crafting_speed', value: 3, state: 'used', calculated: { kind: 'calculated', value: null },
        });
        silo_null_map.set(`entity:${setup.silo}:productivity`, {
            entity_number: setup.silo, field: 'productivity', value: 20, state: 'used', calculated: { kind: 'calculated', value: null },
        });
        const shown_silo_calc_null = shownChestOf(silo_pending_ent, silo_cleared_build, { ...silo_pending.facts, stated_map: silo_null_map });
        expect(shown_silo_calc_null.speed_value).toBe(1);
        expect(shown_silo_calc_null.productivity_value).toBe(0);
        expect(shown_silo_calc_null.container_summary && 'crafting_speed' in shown_silo_calc_null.container_summary ? shown_silo_calc_null.container_summary.crafting_speed : null).toBe(1);
        expect(shown_silo_calc_null.container_summary && 'productivity' in shown_silo_calc_null.container_summary ? shown_silo_calc_null.container_summary.productivity : null).toBe(0);

        // Reused entity number with a different prototype in the previous read drops stale silo values.
        const silo_stale_types = new Map(silo_stated_read.facts.read_entity_type_of);
        silo_stale_types.set(setup.silo, 'steel-chest');
        const silo_stale_ent = silo_stated_read.entities.find((e): e is Extract<EditorEntity, { kind: 'chest' }> => e.entity_number === setup.silo && e.kind === 'chest')!;
        const shown_silo_stale = shownChestOf(silo_stale_ent, silo_stated_read.build, { ...silo_stated_read.facts, read_entity_type_of: silo_stale_types });
        expect(shown_silo_stale.stale_type).toBe(true);
        expect(shown_silo_stale.speed_value).toBeNull();
        expect(shown_silo_stale.productivity_value).toBeNull();
        expect(shown_silo_stale.container_summary).toBeNull();

        // --- Machine (burner & electric): speed, productivity, energy ---
        const before_read_entities = editorEntitiesOf(ready_base, layoutForm(ready_base, null));
        const before_read_burner = before_read_entities.find((e): e is Extract<EditorEntity, { kind: 'machine' }> => e.entity_number === setup.burner && e.kind === 'machine')!;
        expect(shownMachineOf(before_read_burner, factsOf(ready_base, null), crafting_machines).energy).toBeNull();

        const burner_base_ent = silo_base.entities.find((e): e is Extract<EditorEntity, { kind: 'machine' }> => e.entity_number === setup.burner && e.kind === 'machine')!;
        const assembler_base_ent = silo_base.entities.find((e): e is Extract<EditorEntity, { kind: 'machine' }> => e.entity_number === setup.assembler && e.kind === 'machine')!;
        const base_burner_shown = shownMachineOf(burner_base_ent, silo_base.facts, crafting_machines);
        expect(base_burner_shown.energy).toBe(0);
        expect(shownMachineOf(assembler_base_ent, silo_base.facts, crafting_machines).energy).toBeNull();

        const machine_stated = readOf(applyEdits(ready_base, setEntityAdditions([setup.burner], { crafting_speed: 9.5, productivity: 40, energy_consumption_bonus: 50 })));
        const machine_cleared_build = applyEdits(machine_stated.build, setEntityAdditions([setup.burner], { crafting_speed: undefined, productivity: undefined, energy_consumption_bonus: undefined }));
        const machine_pending = pendingOf(machine_cleared_build, machine_stated);
        const burner_pending = machine_pending.entities.find((e): e is Extract<EditorEntity, { kind: 'machine' }> => e.entity_number === setup.burner && e.kind === 'machine')!;
        const shown_burner_pending = shownMachineOf(burner_pending, { ...machine_pending.facts, read_state: 'reading' }, crafting_machines);
        expect(shown_burner_pending.speed).toBe(base_burner_shown.speed);
        expect(shown_burner_pending.productivity).toBe(base_burner_shown.productivity);
        expect(shown_burner_pending.energy).toBe(0);
        expect(shownMachineOf(burner_pending, { ...machine_pending.facts, read_state: 'failed' }, crafting_machines).energy).toBe(0);

        const machine_stale_build = applyEdits(machine_stated.build, stateEdit([setup.burner], { prototype: 'stone-furnace' }));
        const machine_stale = pendingOf(machine_stale_build, machine_stated);
        const burner_stale = machine_stale.entities.find((e): e is Extract<EditorEntity, { kind: 'machine' }> => e.entity_number === setup.burner && e.kind === 'machine')!;
        const shown_burner_stale = shownMachineOf(burner_stale, machine_stale.facts, crafting_machines);
        expect(shown_burner_stale.speed).toBeNull();
        expect(shown_burner_stale.productivity).toBeNull();
        expect(shown_burner_stale.energy).toBeNull();

        // --- Drill: speed_bonus, productivity, enable_control ---
        const drill_base_ent = silo_base.entities.find((e): e is Extract<EditorEntity, { kind: 'drill' }> => e.entity_number === setup.drill && e.kind === 'drill')!;
        const drill_base_shown = shownDrillOf(drill_base_ent, silo_base.facts);
        const drill_stated = readOf(applyEdits(ready_base, setEntityAdditions([setup.drill], {
            speed_bonus: 0.5, productivity: 30, enable_control: { mode: EnableControlMode.ALWAYS },
        })));
        const drill_cleared_build = applyEdits(drill_stated.build, setEntityAdditions([setup.drill], {
            speed_bonus: undefined, productivity: undefined, enable_control: undefined,
        }));
        const drill_pending = pendingOf(drill_cleared_build, drill_stated);
        const drill_pending_ent = drill_pending.entities.find((e): e is Extract<EditorEntity, { kind: 'drill' }> => e.entity_number === setup.drill && e.kind === 'drill')!;
        const shown_drill_pending = shownDrillOf(drill_pending_ent, { ...drill_pending.facts, read_state: 'reading' });
        expect(shown_drill_pending.speed_bonus).toBe(drill_base_shown.speed_bonus);
        expect(shown_drill_pending.productivity).toBe(drill_base_shown.productivity);
        expect(shown_drill_pending.enable_control).toBeUndefined();
        expect(shown_drill_pending.enabled_text).toBe('Automatic');

        // --- Belt lane: supply_rate cleared while reading does not revive stale row supply_rate ---
        const belt_stated = readOf(applyEdits(ready_base, setBeltAdditions(setup.belt, { lane_1: { supply_rate: 15 } })));
        const belt_cleared_build = applyEdits(belt_stated.build, setBeltAdditions(setup.belt, { lane_1: { supply_rate: undefined } }));
        const belt_pending = pendingOf(belt_cleared_build, belt_stated);
        const belt_pending_ent = belt_pending.entities.find((e): e is Extract<EditorEntity, { kind: 'belt' }> => e.entity_number === setup.belt && e.kind === 'belt')!;
        expect(shownBeltOf(belt_pending_ent, { ...belt_pending.facts, read_state: 'reading' }).lanes[0].supply_rate).toBeUndefined();
    });

    it('clears buffer chest slot_limit back to prototype slots via edit_data while pending or failed and preserves explicit zero', () => {
        const chest_build = applyEdits(
            emptyBuild(),
            placeEntities([
                at('infinity-chest', 0.5, 2.5),
                at('stack-inserter', 0.5, 1.5, { direction: 8 }),
                at('steel-chest', 0.5, 0.5),
            ]),
        );
        const inf = chest_build.entities.find(e => e.prototype === 'infinity-chest')!.entity_number;
        const steel = chest_build.entities.find(e => e.prototype === 'steel-chest')!.entity_number;
        const stated = readOf(applyEdits(
            chest_build,
            setValues([inf], { infinity_settings: { filters: [{ name: 'iron-plate', count: 100, mode: 'at-least', index: 1 }], remove_unfiltered_items: false } }),
            setValues([steel], { bar: 10 }),
        ));
        const stated_chest = stated.entities.find((e): e is Extract<EditorEntity, { kind: 'chest' }> => e.entity_number === steel && e.kind === 'chest')!;
        expect(shownChestOf(stated_chest, stated.build, stated.facts, undefined, edit_data).buffer_storage_size).toBe(10);

        const cleared_build = applyEdits(stated.build, setValues([steel], { bar: undefined }));
        const pending_entities = editorEntitiesOf(cleared_build, layoutForm(cleared_build, stated.read), stated.facts.read_entity_type_of);
        const pending_facts = factsOf(cleared_build, stated.read);
        const pending_chest = pending_entities.find((e): e is Extract<EditorEntity, { kind: 'chest' }> => e.entity_number === steel && e.kind === 'chest')!;
        expect(shownChestOf(pending_chest, cleared_build, { ...pending_facts, read_state: 'reading' }, undefined, edit_data).buffer_storage_size).toBe(48);
        expect(shownChestOf(pending_chest, cleared_build, { ...pending_facts, read_state: 'failed' }, undefined, edit_data).buffer_storage_size).toBe(48);
        // Without edit_data, falls back to the last read's row storage_size
        expect(shownChestOf(pending_chest, cleared_build, { ...pending_facts, read_state: 'reading' }).buffer_storage_size).toBe(10);

        // Explicit zero stays 0 rather than falling back to 48
        const zero_build = applyEdits(stated.build, setValues([steel], { bar: 0 }));
        const zero_entities = editorEntitiesOf(zero_build, layoutForm(zero_build, stated.read), stated.facts.read_entity_type_of);
        const zero_chest = zero_entities.find((e): e is Extract<EditorEntity, { kind: 'chest' }> => e.entity_number === steel && e.kind === 'chest')!;
        expect(shownChestOf(zero_chest, zero_build, { ...factsOf(zero_build, stated.read), read_state: 'reading' }, undefined, edit_data).buffer_storage_size).toBe(0);
    });
});
