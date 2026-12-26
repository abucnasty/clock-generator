import { itemRef, researchTemplateOf } from 'clock-generator/light';
import factorio_data from 'clock-generator/resources/data-filtered.json?raw';
import { beforeAll, describe, expect, it } from 'vitest';
import { applyResearch, ConfigSchema, FactorioDataService, planRepeatedUnitConversion, researchDifferences, type Config, type ResearchBase } from 'clock-generator/browser';
import { fluidRateHandConfig } from 'clock-generator/test-data';
import { configToFormData, formDataToConfig } from './configMapping';
import type { ConfigFormData, EntityKind } from './formData';
import { applyRepeatedUnitConversion } from './repeatedUnitConversion';
import { removeEntity, reorderEntity } from './rowEdits';

const data = JSON.parse(factorio_data);
const template = researchTemplateOf('all-finite-research')!;
const choice = { profile: template.name, template: template.id, bonuses: template.bonuses };
type Lines = NonNullable<Config['output_lines']>;

const gear = { name: 'iron-gear-wheel', quality: 'normal' as const };
const lane = (name: string) => ({ ingredient: itemRef(name), stack_size: 1 });

/** Assemblers that take plates from belt 1 and drop gears on belt 2, each row with the number of its entity */
function gears(count: number): Config {
    return {
        setpoint: { item: itemRef('iron-gear-wheel'), items_per_second: count / 2, copies: 1 },
        machines: Array.from({ length: count }, (_, i) => ({ id: i + 1, recipe: gear, crafting_speed: 1, productivity: 0, entity_number: 100 + i })),
        inserters: Array.from({ length: count }, (_, i) => [
            { id: 2 * i + 1, source: { type: 'belt' as const, id: 1, near_lane: 1 as const }, sink: { type: 'machine' as const, id: i + 1 },
                stack_size: 1, filters: [itemRef('iron-plate')], entity_number: 2 * i + 1 },
            { id: 2 * i + 2, source: { type: 'machine' as const, id: i + 1 }, sink: { type: 'belt' as const, id: 2 },
                stack_size: 1, filters: [itemRef('iron-gear-wheel')], entity_number: 2 * i + 2 },
        ]).flat(),
        belts: [
            { id: 1, type: 'transport-belt', lanes: [lane('iron-plate'), lane('iron-plate')], entity_number: 201 },
            { id: 2, type: 'transport-belt', lanes: [lane('iron-gear-wheel'), lane('iron-gear-wheel')], entity_number: 202 },
        ],
        chests: [],
    };
}

const fallback = (inserter: number) => ({ inserter, copy: 1, entity: inserter, rule: 'drop-no-rule' as const, reason: 'x' });
const fallbacks: Lines = { fallbacks: [2, 4, 6, 8].map(fallback) };
/** Inserters 2 and 4 drop on a line that ends on belt 2 */
const graph: Lines = {
    lines: [{ id: '50/1', length: 256, end: 'loader' }], side_loads: [], splitters: [], copies: 1,
    drops: [2, 4].map(inserter => ({ inserter, copy: 1, entity: inserter, line: '50/1', spot: 128 })),
    terminal_lanes: [{ line: '50/1', belt: 2, lane: 1, physical: 1 }],
    fallbacks: [6, 8].map(fallback),
};

function converted(form: ConfigFormData) {
    const plan = planRepeatedUnitConversion(formDataToConfig(form));
    if (plan.kind !== 'available') throw new Error(plan.reason.message);
    return { plan, next: applyRepeatedUnitConversion(form, plan) };
}

describe('output lines', () => {
    const built = (output_lines: Lines) => configToFormData({ ...gears(4), output_lines });
    /** The entities that the drops and the fallbacks name by the inserter's number, each checked against the entity they state */
    function namedEntities(form: ConfigFormData) {
        const { output_lines, inserters, belts } = form;
        if (output_lines === undefined) return undefined;
        expect(ConfigSchema.safeParse(formDataToConfig(form)).error?.issues ?? []).toEqual([]);
        const rows = [...('drops' in output_lines ? output_lines.drops : []), ...output_lines.fallbacks];
        expect(rows.map(row => inserters.find(({ id }) => id === row.inserter)?.entity_number)).toEqual(rows.map(row => row.entity));
        if ('drops' in output_lines) expect(output_lines.terminal_lanes.map(end => belts.find(({ id }) => id === end.belt)?.entity_number)).toEqual([202]);
        return rows.map(row => row.entity);
    }

    it.each([['a graph', graph], ['fallbacks alone', fallbacks]])('of %s stay on their inserters and belts when a row is removed or moved', (_name, section) => {
        const before = built(section);
        expect(namedEntities(before)).toEqual([2, 4, 6, 8]);
        expect(namedEntities(removeEntity(before, 'inserters', 0))).toEqual([2, 4, 6, 8]);
        expect(namedEntities(removeEntity(before, 'inserters', 1))).toEqual([4, 6, 8]);
        expect(namedEntities(removeEntity(before, 'inserters', 5))).toEqual([2, 4, 8]);
        expect(namedEntities(reorderEntity(before, 'inserters', 1, 6))).toEqual([2, 4, 6, 8]);
        expect(namedEntities(reorderEntity(before, 'belts', 1, 0))).toEqual([2, 4, 6, 8]);
    });

    it('go with the belt that a line ends on, while fallbacks alone name no belt and stay', () => {
        expect(removeEntity(built(graph), 'belts', 1)).not.toHaveProperty('output_lines');
        expect(removeEntity(built(fallbacks), 'belts', 1).output_lines).toEqual(fallbacks);
        const kept = removeEntity(built(graph), 'belts', 0);
        expect(kept.output_lines).toEqual({ ...graph, terminal_lanes: [{ line: '50/1', belt: 1, lane: 1, physical: 1 }] });
    });

    it.each([['a graph', { ...graph, fallbacks: [] }], ['fallbacks alone', { fallbacks: [2, 4].map(fallback) }]])(
        'of %s are left out once their last inserter is removed', (_name, section) => {
            const one_left = removeEntity(built(section), 'inserters', 3);
            expect(namedEntities(one_left)).toEqual([2]);
            expect(removeEntity(one_left, 'inserters', 1)).not.toHaveProperty('output_lines');
        });

    it('name the kept inserter and its copies after a conversion, and the form equals the plan', () => {
        const { plan, next } = converted(built(fallbacks));
        expect(next?.output_lines).toEqual({ fallbacks: [1, 2, 3, 4].map(copy => ({ ...fallback(2), copy, entity: 2 * copy })) });
        expect(next?.inserters.map(row => row.entity_number)).toEqual([1, 2]);
        expect(formDataToConfig(next!)).toEqual(plan.candidate);
    });
});

describe('the research base', () => {
    /** The build with the research put on the base, as a paste gives it */
    const researched = (config: Config, base: ResearchBase): ConfigFormData => {
        const { build, block } = applyResearch(config, base, choice, data);
        return configToFormData({ ...build, research: block });
    };
    const baseIds = ({ research }: ConfigFormData) => Object.fromEntries(Object.entries(research!.base).map(([kind, rows]) => [kind, rows.map(row => row.id).sort()]));
    /** The research panel finds no difference, and choosing the same research again changes no row */
    function expectSameResearch(form: ConfigFormData) {
        const config = formDataToConfig(form);
        expect(researchDifferences(config, data)).toEqual({ recorded: true, edited: [], outside: [] });
        expect(applyResearch(config, config.research!.base, choice, data).build).toEqual(config);
    }

    it('names the kept rows after a conversion that leaves out inserter 1, and the form equals the plan', () => {
        const source = gears(2);
        // inserter 1 fills belt 1 from a chest, which is supply from outside the copies
        source.chests = [{ id: 1, type: 'infinity-chest', item_filter: [{ item_name: itemRef('iron-plate'), request_count: 100 }] }];
        source.inserters = [
            { id: 1, prototype: 'bulk-inserter', source: { type: 'chest', id: 1 }, sink: { type: 'belt', id: 1 }, stack_size: 12, entity_number: 9 },
            ...source.inserters.map(row => ({ ...row, id: row.id! + 1 })),
        ];
        const form = researched(source, {
            machines: source.machines.map(({ id }) => ({ id, recipe: 'iron-gear-wheel', productivity: 0 })), drills: [], silos: [],
            inserters: source.inserters.map(row => ({ id: row.id!, stack_size: row.stack_size })), belts: source.belts.map(({ id }) => ({ id })),
        });
        expectSameResearch(form);
        const { plan, next } = converted(form);
        expect(next?.inserters.map(row => row.stack_size)).toEqual([1, 1]);
        expect(next?.research?.base.inserters).toEqual([{ id: 1, stack_size: 1 }, { id: 2, stack_size: 1 }]);
        expect(next?.research?.base.machines.map(row => row.id)).toEqual([1]);
        expectSameResearch(next!);
        expect(formDataToConfig(next!)).toEqual(plan.candidate);
    });

    it('stays on the same machines, inserters, belts, silos and drills when a row is removed or moved', () => {
        const silo = (id: number) => ({ id, type: 'rocket-silo' as const, recipe_quality: 'normal' as const, crafting_speed: 1, productivity: 0 });
        const drill = (id: number) => ({ id, type: 'electric-mining-drill' as const, mined_item_name: itemRef('iron-ore'), speed_bonus: 0, productivity: 0,
            target: { type: 'machine' as const, id } });
        const source = { ...gears(3), chests: [1, 2, 3].map(silo), drills: { configs: [1, 2, 3].map(drill) } } as Config;
        source.belts = [...source.belts, { ...source.belts[0], id: 3, entity_number: 203 }];
        // each row differs from the others of its kind, so an entry on another row shows
        const before = researched(source, {
            machines: [1, 2, 3].map(id => ({ id, recipe: 'iron-gear-wheel', productivity: 10 * id })),
            drills: [1, 2, 3].map(id => ({ id, productivity: 10 * id })),
            silos: [1, 2, 3].map(id => ({ id, recipe: 'rocket-part', productivity: 10 * id })),
            inserters: source.inserters.map(row => ({ id: row.id!, stack_size: row.id! })),
            belts: [{ id: 1, single_item_lanes: [1] }, { id: 2, single_item_lanes: [2] }, { id: 3 }],
        });
        expectSameResearch(before);
        const all = baseIds(before);
        const kinds: [EntityKind, string][] = [['machines', 'machines'], ['inserters', 'inserters'], ['belts', 'belts'], ['chests', 'silos'], ['drills', 'drills']];
        for (const [kind, base_kind] of kinds) {
            const removed = removeEntity(before, kind, 0);
            expectSameResearch(removed);
            expect(baseIds(removed)).toEqual({ ...all, [base_kind]: all[base_kind].slice(0, -1) });
            const moved = reorderEntity(before, kind, 0, 2);
            expectSameResearch(moved);
            expect(baseIds(moved)).toEqual(all);
        }
    });
});

describe('fluid connections', () => {
    /** A machine without fluids before a melter and a caster that share a pipe */
    function fluidBuild(): ConfigFormData {
        const placed = [
            { recipe: 'iron-gear-wheel', prototype: 'assembling-machine-3' },
            { recipe: 'iron-ore-melting', prototype: 'foundry' },
            { recipe: 'casting-iron', prototype: 'foundry' },
        ].map((row, i) => ({ ...row, id: i + 1, position: { x: 10 * i, y: 0 }, entity_number: 10 * (i + 1) }));
        return configToFormData({
            ...gears(1),
            machines: placed.map(({ recipe, ...row }) => ({ ...row, recipe: { name: recipe, quality: 'normal' }, crafting_speed: 1, productivity: 0 })),
            fluid_topology: {
                prototype_version: '2.1.24', prototype_build: 87808, blueprint_version: '2.1.24.0',
                machines: placed.slice(1).map(({ id, ...row }) => ({ ...row, machine_id: id, quality: 'normal', recipe_quality: 'normal',
                    crafting_speed: 1, productivity: 0, direction: 0, mirror: false, boxes: [] })),
                systems: [], segments: [], connections: [], pumps: [], boundaries: [], diagnostics: [],
            },
        });
    }
    const named = (form: ConfigFormData) => formDataToConfig(form).fluid_topology?.machines.map(profile =>
        [profile.entity_number, form.machines.find(({ id }) => id === profile.machine_id)?.entity_number]);
    const same = [[20, 20], [30, 30]];

    it('follow their machines when another machine is removed or a row is moved', () => {
        const before = fluidBuild();
        expect(named(before)).toEqual(same);
        expect(named(removeEntity(before, 'machines', 0))).toEqual(same);
        expect(named(reorderEntity(before, 'machines', 2, 0))).toEqual(same);
        expect(named(removeEntity(before, 'inserters', 0))).toEqual(same);
    });

    it('go as a whole with a machine that they name, and stay away after the next edit', () => {
        const removed = removeEntity(fluidBuild(), 'machines', 1);
        for (const form of [removed, reorderEntity(removed, 'machines', 1, 0)]) {
            // the page shows its notice where the form has connections that the config does not
            expect(form.fluid_topology).toBeDefined();
            expect(formDataToConfig(form)).not.toHaveProperty('fluid_topology');
        }
    });
});

describe('fluid connections of copies', () => {
    beforeAll(() => FactorioDataService.initialize(data));
    /**
     * Two casters of iron, 10 tiles apart, that take molten iron by their pipes and drop iron plates on belt 1. Each caster has its
     * own pool, or both share one pool (a pipe that joins them)
     */
    function copiedFluidBuild(shared = false): ConfigFormData {
        const iron_plate = itemRef('iron-plate');
        const placed = [[1, 30], [2, 130]] as const;
        const position = (id: number) => ({ x: 10 * (id - 1), y: 0 });
        const caster = fluidRateHandConfig('iron', 1).fluid_topology.machines[1];
        const pool = (k: number) => shared ? 'system:10:1' : `system:${10 + 100 * k}:1`;
        const segment = (k: number) => shared ? 'segment:20:1' : `segment:${20 + 100 * k}:1`;
        const profile = placed.map(([id, entity_number], k) => ({ ...caster, entity_number, machine_id: id, position: position(id),
            boxes: caster.boxes.map(box => ({ ...box, id: `${entity_number}:1`, system: pool(k), segments: [segment(k)],
                ports: box.ports.map((port, i) => ({ ...port, id: `${entity_number}:1:${i + 1}:1` })) })) }));
        const segments = placed.map((_, k) => ({ id: segment(k), system: pool(k), fluid: 'molten-iron', boxes: [`${placed[k][1]}:1`], storage: [],
            capacity: { kind: 'known' as const, source: 'prototype' as const, volume: 100 } }))
            .filter((row, k, all) => all.findIndex(other => other.id === row.id) === k)
            .map(row => shared ? { ...row, boxes: placed.map(([, entity]) => `${entity}:1`) } : row);
        return configToFormData({
            setpoint: { item: iron_plate, items_per_second: 1, copies: 1 },
            machines: placed.map(([id, entity_number]) => ({ id, prototype: 'foundry', recipe: { name: 'casting-iron', quality: 'normal' as const },
                crafting_speed: 4, productivity: 0, entity_number, position: position(id) })),
            inserters: placed.map(([id, , ], i) => ({ id: i + 1, source: { type: 'machine' as const, id }, sink: { type: 'belt' as const, id: 1 },
                stack_size: 1, filters: [iron_plate], entity_number: i ? 131 : 31 })),
            belts: [{ id: 1, type: 'transport-belt', lanes: [lane('iron-plate'), lane('iron-plate')], entity_number: 201 }],
            chests: [],
            fluid_topology: {
                prototype_version: '2.1.24', prototype_build: 87808, blueprint_version: '2.1.24.0',
                machines: profile.map(row => ({ ...row, prototype: 'foundry', recipe: 'casting-iron', quality: 'normal', recipe_quality: 'normal',
                    crafting_speed: 4, productivity: 0, direction: 0, mirror: false })),
                systems: [...new Set(profile.flatMap(row => row.boxes.map(box => box.system)))].map(id => ({ id, fluid: 'molten-iron', segments: segments.filter(row => row.system === id).map(row => row.id) })),
                segments, connections: [], pumps: [], boundaries: [], diagnostics: [],
            },
        } as unknown as Config);
    }

    it('keep the connections of the copy that stays, and the form equals the plan with them', () => {
        const form = copiedFluidBuild();
        const plan = planRepeatedUnitConversion(formDataToConfig(form));
        expect(plan.kind).toBe('available');
        if (plan.kind !== 'available') return;
        expect(plan.candidate.fluid_topology?.machines.map(row => row.machine_id)).toEqual([1]);
        const next = applyRepeatedUnitConversion(form, plan);
        expect(next).not.toBeNull();
        expect(formDataToConfig(next!)).toEqual(plan.candidate);
    });

    it('drop the connections of two copies on one shared pool, and the form keeps them for the notice', () => {
        const form = copiedFluidBuild(true);
        const plan = planRepeatedUnitConversion(formDataToConfig(form));
        expect(plan.kind).toBe('available');
        if (plan.kind !== 'available') return;
        expect(plan.candidate).not.toHaveProperty('fluid_topology');
        const next = applyRepeatedUnitConversion(form, plan);
        expect(next).not.toBeNull();
        expect(next?.fluid_topology).toBeDefined();
        expect(formDataToConfig(next!)).not.toHaveProperty('fluid_topology');
        expect(formDataToConfig(next!)).toEqual(plan.candidate);
    });

    it('keep their connections in a plan that keeps every copy, naming both machines', () => {
        const plan = planRepeatedUnitConversion(formDataToConfig(copiedFluidBuild()), { split: 1 });
        expect(plan.kind).toBe('available');
        if (plan.kind !== 'available') return;
        // nothing is removed on a split of 1: the candidate keeps every copy and names both machines
        expect(plan.candidate.fluid_topology?.machines.map(row => row.machine_id)).toEqual([1, 2]);
    });

    it('name no machine that the candidate lacks, in any available plan', () => {
        const form = copiedFluidBuild();
        for (const options of [undefined, { split: 1 }]) {
            const plan = planRepeatedUnitConversion(formDataToConfig(form), options);
            if (plan.kind !== 'available') continue;
            const kept = new Set(plan.candidate.machines.map(row => row.id));
            expect(plan.candidate.fluid_topology?.machines.filter(row => !kept.has(row.machine_id)) ?? []).toEqual([]);
        }
    });
});
