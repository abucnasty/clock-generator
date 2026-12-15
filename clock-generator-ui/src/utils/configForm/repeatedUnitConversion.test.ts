import { itemRef as fixtureItem } from 'clock-generator/light';
import { expect, it } from 'vitest';
import { planRepeatedUnitConversion, type Config } from 'clock-generator/browser';
import { configToFormData, formDataToConfig } from './configMapping';
import { applyRepeatedUnitConversion } from './repeatedUnitConversion';

it('remaps ground inserter notes from the retained copy and removes notes from collapsed copies', () => {
    const machines = [4, 5].map(id => ({ id, recipe: { name: 'iron-gear-wheel', quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }));
    const lane = (name: string) => ({ ingredient: fixtureItem(name), stack_size: 1 });
    const config: Config = {
        setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 4, copies: 1 },
        machines,
        belts: [
            { id: 1, type: 'transport-belt', lanes: [lane('iron-plate'), lane('iron-plate')] },
            { id: 2, type: 'transport-belt', lanes: [lane('iron-gear-wheel'), lane('iron-gear-wheel')] },
        ],
        inserters: machines.flatMap(({ id }) => [
            { source: { type: 'belt', id: 1, near_lane: 1 }, sink: { type: 'machine', id } },
            { source: { type: 'machine', id }, sink: { type: 'belt', id: 2 } },
        ]),
    };
    const drop = {
        entity_number: 8, name: 'stack-inserter', end: 'drop', chained: false,
        position: { x: 2.5, y: -0.5 }, pickup: { x: 1.5, y: -0.5 }, drop: { x: 3.7, y: -0.5 },
    } as const;
    const unconnected = { entity_number: 10, name: 'stack-inserter', end: 'drop', chained: false } as const;
    const form = { ...configToFormData(config), _ground_inserters: [
        { ...drop, connected: { list: 'machines', id: 4 } as const },
        { ...drop, entity_number: 9, connected: { list: 'machines', id: 5 } as const },
        unconnected,
    ] };
    const plan = planRepeatedUnitConversion(formDataToConfig(form));
    if (plan.kind !== 'available') throw new Error(plan.kind);
    expect(applyRepeatedUnitConversion(form, plan)?._ground_inserters).toEqual([
        { ...drop, connected: { list: 'machines', id: 1 } },
        unconnected,
    ]);
});
